/**
 * Internal atomic filesystem helpers for `plugins/flowdeck/src/migration/`.
 * Strictly pure Node (`node:fs/promises`, `node:path`, `node:crypto`) — zero `child_process`.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const WINDOWS_RETRY_DELAYS_MS: readonly number[] = Object.freeze([20, 30, 40, 50, 50])
const READ_RETRY_DELAYS_MS: readonly number[] = Object.freeze([10, 20, 30])
export const DEFAULT_DIR_MODE = 0o700
export const DEFAULT_FILE_MODE = 0o600

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const fileTxQueues = new Map<string, Promise<void>>()
const activeFileTxKeys = new AsyncLocalStorage<Set<string>>()

export interface AtomicWriteOptions {
  dirMode?: number
  fileMode?: number
}

export interface AtomicWriteJsonOptions extends AtomicWriteOptions {
  spaces?: number
}

export interface RenameRetryOptions {
  delays?: readonly number[]
  renameImpl?: (fromPath: string, toPath: string) => Promise<void>
}

export function normalizeFsKey(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isValidMode(mode: number | undefined): mode is number {
  return typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 0o777
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function getErrnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null | undefined)?.code
}

export function isENOENT(err: unknown): boolean {
  return getErrnoCode(err) === 'ENOENT'
}

export function enqueueFileTx<T>(targetPath: string, txFn: () => Promise<T>): Promise<T> {
  const key = normalizeFsKey(targetPath)
  const held = activeFileTxKeys.getStore()
  if (held?.has(key)) {
    // Re-entrant call on the same file within an active transaction: run directly to avoid self-deadlock.
    return txFn()
  }

  const prev = fileTxQueues.get(key) ?? Promise.resolve()
  const runScoped = (): Promise<T> => {
    const nextHeld = new Set(held ?? [])
    nextHeld.add(key)
    return activeFileTxKeys.run(nextHeld, txFn)
  }
  const next = prev.then(runScoped, runScoped)
  const tail = next
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (fileTxQueues.get(key) === tail) {
        fileTxQueues.delete(key)
      }
    })
  fileTxQueues.set(key, tail)
  return next
}

export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  opts: RenameRetryOptions = {},
): Promise<void> {
  const renameImpl = opts.renameImpl ?? fs.rename
  const delays = opts.delays ?? WINDOWS_RETRY_DELAYS_MS

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await renameImpl(fromPath, toPath)
      return
    } catch (err) {
      if (TRANSIENT_FS_CODES.has(getErrnoCode(err) ?? '') && attempt < delays.length) {
        await sleep(delays[attempt] ?? 0)
        continue
      }
      throw err
    }
  }
}

export async function ensureDir(dirPath: string, mode?: number): Promise<void> {
  const applyMode = process.platform !== 'win32' && isValidMode(mode) ? mode : null
  await fs.mkdir(dirPath, { recursive: true, mode: applyMode ?? 0o777 })
  if (applyMode !== null) {
    await fs.chmod(dirPath, applyMode).catch(() => {})
  }
}

async function atomicWriteRaw(
  targetPath: string,
  content: string | Buffer,
  opts: AtomicWriteOptions,
): Promise<void> {
  const dirMode = isValidMode(opts.dirMode) ? opts.dirMode : DEFAULT_DIR_MODE
  const fileMode = process.platform !== 'win32' && isValidMode(opts.fileMode) ? opts.fileMode : null
  await ensureDir(path.dirname(targetPath), dirMode)

  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
  try {
    if (typeof content === 'string') {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: fileMode ?? DEFAULT_FILE_MODE })
    } else {
      await fs.writeFile(tmpPath, content, { mode: fileMode ?? DEFAULT_FILE_MODE })
    }
    if (fileMode !== null) {
      await fs.chmod(tmpPath, fileMode)
    }
    await renameWithRetry(tmpPath, targetPath)
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
  }
}

export function atomicWriteText(
  filePath: string,
  content: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  return enqueueFileTx(filePath, () => atomicWriteRaw(filePath, content, opts))
}

export function atomicWriteBuffer(
  filePath: string,
  content: Buffer,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  return enqueueFileTx(filePath, () => atomicWriteRaw(filePath, content, opts))
}

export async function atomicWriteJson(
  filePath: string,
  data: unknown,
  opts: AtomicWriteJsonOptions = {},
): Promise<void> {
  const content = JSON.stringify(data, null, opts.spaces ?? 2)
  if (content === undefined) {
    throw new TypeError(`atomicWriteJson: ${filePath} is not JSON-serializable`)
  }
  await atomicWriteText(filePath, `${content}\n`, opts)
}

export async function readTextWithRetry(filePath: string): Promise<string> {
  for (let attempt = 0; attempt <= READ_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await fs.readFile(filePath, 'utf8')
    } catch (err) {
      const code = getErrnoCode(err) ?? ''
      if (code !== 'ENOENT' && TRANSIENT_FS_CODES.has(code) && attempt < READ_RETRY_DELAYS_MS.length) {
        await sleep(READ_RETRY_DELAYS_MS[attempt] ?? 0)
        continue
      }
      throw err
    }
  }
  return await fs.readFile(filePath, 'utf8')
}

/**
 * Strictly read-only copy of a single file into `destPath` using atomic temp-write + rename.
 * Never mutates or deletes `srcPath`.
 */
export async function copyFileAtomic(
  srcPath: string,
  destPath: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  const bytes = await fs.readFile(srcPath)
  await atomicWriteBuffer(destPath, bytes, opts)
}
