import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const WINDOWS_RETRY_DELAYS_MS: readonly number[] = Object.freeze([20, 30, 40, 50, 50])
const READ_RETRY_DELAYS_MS: readonly number[] = Object.freeze([10, 20, 30])
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

const fileTxQueues = new Map<string, Promise<unknown>>()

function normalizeQueueKey(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function getErrCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code
  }
  return undefined
}

export function enqueueFileTx<T>(targetPath: string, txFn: () => Promise<T>): Promise<T> {
  const key = normalizeQueueKey(targetPath)
  const prev = fileTxQueues.get(key) ?? Promise.resolve()
  const next = prev.then(() => txFn(), () => txFn())
  const tail = next.catch(() => undefined).finally(() => {
    if (fileTxQueues.get(key) === tail) {
      fileTxQueues.delete(key)
    }
  })
  fileTxQueues.set(key, tail)
  return next
}

export interface RenameRetryOptions {
  renameImpl?: (oldPath: string, newPath: string) => Promise<void>
  delays?: readonly number[]
}

export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  opts: RenameRetryOptions = {},
): Promise<void> {
  const { renameImpl = fs.rename, delays = WINDOWS_RETRY_DELAYS_MS } = opts

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await renameImpl(fromPath, toPath)
      return
    } catch (err) {
      const code = getErrCode(err)
      if (code && TRANSIENT_FS_CODES.has(code) && attempt < delays.length) {
        await sleep(delays[attempt])
        continue
      }
      throw err
    }
  }
}

function isValidFileMode(mode: number | undefined): mode is number {
  return typeof mode === 'number' && Number.isInteger(mode) && mode >= 0o100 && mode <= 0o777
}

export interface AtomicWriteOptions {
  mode?: number
  dirMode?: number
  delays?: readonly number[]
}

async function atomicWriteRaw(
  targetPath: string,
  content: string | Uint8Array,
  encoding: BufferEncoding | null,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  const { delays = WINDOWS_RETRY_DELAYS_MS, mode, dirMode } = opts
  const applyMode = process.platform !== 'win32' && isValidFileMode(mode) ? mode : null
  const dir = path.dirname(targetPath)

  if (process.platform !== 'win32' && isValidFileMode(dirMode)) {
    await fs.mkdir(dir, { recursive: true, mode: dirMode })
  } else {
    await fs.mkdir(dir, { recursive: true })
  }

  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`

  try {
    if (applyMode !== null) {
      if (encoding && typeof content === 'string') {
        await fs.writeFile(tmpPath, content, { encoding, mode: applyMode })
      } else {
        await fs.writeFile(tmpPath, content, { mode: applyMode })
      }
      await fs.chmod(tmpPath, applyMode)
    } else if (encoding && typeof content === 'string') {
      await fs.writeFile(tmpPath, content, encoding)
    } else {
      await fs.writeFile(tmpPath, content)
    }
    await renameWithRetry(tmpPath, targetPath, { delays })
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined)
  }
}

export async function atomicWriteText(
  targetPath: string,
  content: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  return atomicWriteRaw(targetPath, content, 'utf8', opts)
}

export async function atomicWriteBuffer(
  targetPath: string,
  buffer: Uint8Array,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  return atomicWriteRaw(targetPath, buffer, null, opts)
}

export interface AtomicWriteJsonOptions extends AtomicWriteOptions {
  spaces?: number
}

export async function atomicWriteJson(
  targetPath: string,
  data: unknown,
  opts: AtomicWriteJsonOptions = {},
): Promise<void> {
  const { spaces = 0, ...rest } = opts
  const content = `${JSON.stringify(data, null, spaces)}\n`
  return atomicWriteText(targetPath, content, rest)
}

export interface ReadRetryOptions {
  delays?: readonly number[]
  encoding?: BufferEncoding
}

export async function readTextWithRetry(
  targetPath: string,
  opts: ReadRetryOptions = {},
): Promise<string> {
  const { delays = READ_RETRY_DELAYS_MS, encoding = 'utf8' } = opts

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await fs.readFile(targetPath, encoding)
    } catch (err) {
      const code = getErrCode(err)
      if (code !== 'ENOENT' && code && TRANSIENT_FS_CODES.has(code) && attempt < delays.length) {
        await sleep(delays[attempt])
        continue
      }
      throw err
    }
  }
  return fs.readFile(targetPath, encoding)
}
