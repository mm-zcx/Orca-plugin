import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const WINDOWS_RETRY_DELAYS_MS = Object.freeze([20, 30, 40, 50, 50]);
export const DEFAULT_DIR_MODE = 0o700;
export const DEFAULT_FILE_MODE = 0o600;

export interface AtomicWriteOptions {
  dirMode?: number;
  fileMode?: number;
}

export interface AtomicWriteJsonOptions extends AtomicWriteOptions {
  spaces?: number;
}

export interface RenameRetryOptions {
  delays?: readonly number[];
  renameImpl?: (fromPath: string, toPath: string) => Promise<void>;
}

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const fileTxQueues = new Map<string, Promise<void>>();

function normalizeQueueKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isValidMode(mode: number | undefined): mode is number {
  return typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 0o777;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

export function enqueueFileTx<T>(targetPath: string, txFn: () => Promise<T>): Promise<T> {
  const key = normalizeQueueKey(targetPath);
  const prev = fileTxQueues.get(key) ?? Promise.resolve();
  const next = prev.then(() => txFn(), () => txFn());
  const tail = next
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (fileTxQueues.get(key) === tail) {
        fileTxQueues.delete(key);
      }
    });
  fileTxQueues.set(key, tail);
  return next;
}

export async function renameWithRetry(fromPath: string, toPath: string, opts: RenameRetryOptions = {}): Promise<void> {
  const renameImpl = opts.renameImpl ?? fs.rename;
  const delays = opts.delays ?? WINDOWS_RETRY_DELAYS_MS;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await renameImpl(fromPath, toPath);
      return;
    } catch (err) {
      if (TRANSIENT_FS_CODES.has(errorCode(err) ?? '') && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw err;
    }
  }
}

export async function ensureDir(dirPath: string, mode?: number): Promise<void> {
  const applyMode = process.platform !== 'win32' && isValidMode(mode) ? mode : null;
  await fs.mkdir(dirPath, { recursive: true, mode: applyMode ?? 0o777 });
  if (applyMode !== null) {
    await fs.chmod(dirPath, applyMode);
  }
}

async function atomicWriteRaw(targetPath: string, content: string, opts: AtomicWriteOptions): Promise<void> {
  const dirMode = isValidMode(opts.dirMode) ? opts.dirMode : DEFAULT_DIR_MODE;
  const fileMode = process.platform !== 'win32' && isValidMode(opts.fileMode) ? opts.fileMode : null;
  await ensureDir(path.dirname(targetPath), dirMode);

  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: fileMode ?? DEFAULT_FILE_MODE });
    if (fileMode !== null) {
      await fs.chmod(tmpPath, fileMode);
    }
    await renameWithRetry(tmpPath, targetPath);
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

export function atomicWriteText(filePath: string, content: string, opts: AtomicWriteOptions = {}): Promise<void> {
  return enqueueFileTx(filePath, () => atomicWriteRaw(filePath, content, opts));
}

export async function atomicWriteJson(filePath: string, data: unknown, opts: AtomicWriteJsonOptions = {}): Promise<void> {
  const content = JSON.stringify(data, null, opts.spaces);
  if (content === undefined) {
    throw new TypeError(`atomicWriteJson: ${filePath} is not JSON-serializable`);
  }
  await atomicWriteText(filePath, `${content}\n`, opts);
}
