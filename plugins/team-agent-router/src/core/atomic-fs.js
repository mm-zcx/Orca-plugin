import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const WINDOWS_RETRY_DELAYS_MS = Object.freeze([20, 30, 40, 50, 50]);
const READ_RETRY_DELAYS_MS = Object.freeze([10, 20, 30]);
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

const fileTxQueues = new Map();

function normalizeQueueKey(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function enqueueFileTx(targetPath, txFn) {
  const key = normalizeQueueKey(targetPath);
  const prev = fileTxQueues.get(key) ?? Promise.resolve();
  const next = prev.then(() => txFn(), () => txFn());
  const tail = next.catch(() => {}).finally(() => {
    if (fileTxQueues.get(key) === tail) {
      fileTxQueues.delete(key);
    }
  });
  fileTxQueues.set(key, tail);
  return next;
}

export async function renameWithRetry(fromPath, toPath, opts = {}) {
  const {
    renameImpl = fs.rename,
    delays = WINDOWS_RETRY_DELAYS_MS,
  } = opts;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await renameImpl(fromPath, toPath);
      return;
    } catch (err) {
      if (TRANSIENT_FS_CODES.has(err?.code) && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw err;
    }
  }
}

function isValidFileMode(mode) {
  return Number.isInteger(mode) && mode >= 0o100 && mode <= 0o777;
}

async function atomicWriteRaw(targetPath, content, encoding, opts = {}) {
  const {
    mkdirImpl = fs.mkdir,
    writeFileImpl = fs.writeFile,
    rmImpl = fs.rm,
    renameImpl = fs.rename,
    chmodImpl = fs.chmod,
    delays = WINDOWS_RETRY_DELAYS_MS,
    mode,
    dirMode,
  } = opts;

  const applyMode = process.platform !== 'win32' && isValidFileMode(mode) ? mode : null;
  const dir = path.dirname(targetPath);
  if (Number.isInteger(dirMode) && process.platform !== 'win32') {
    await mkdirImpl(dir, { recursive: true, mode: dirMode });
  } else {
    await mkdirImpl(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;

  try {
    if (applyMode !== null) {
      await writeFileImpl(tmpPath, content, { encoding: encoding || undefined, mode: applyMode });
      await chmodImpl(tmpPath, applyMode);
    } else if (encoding) {
      await writeFileImpl(tmpPath, content, encoding);
    } else {
      await writeFileImpl(tmpPath, content);
    }
    await renameWithRetry(tmpPath, targetPath, { renameImpl, delays });
  } finally {
    await rmImpl(tmpPath, { force: true }).catch(() => {});
  }
}

export async function atomicWriteText(targetPath, content, opts = {}) {
  return atomicWriteRaw(targetPath, content, 'utf8', opts);
}

export async function atomicWriteBuffer(targetPath, buffer, opts = {}) {
  return atomicWriteRaw(targetPath, buffer, null, opts);
}

export async function atomicWriteJson(targetPath, data, opts = {}) {
  const { spaces = 0, ...rest } = opts;
  const content = JSON.stringify(data, null, spaces) + '\n';
  return atomicWriteText(targetPath, content, rest);
}

export async function readTextWithRetry(targetPath, opts = {}) {
  const {
    readFileImpl = fs.readFile,
    delays = READ_RETRY_DELAYS_MS,
    encoding = 'utf8',
  } = opts;

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await readFileImpl(targetPath, encoding);
    } catch (err) {
      if (err?.code !== 'ENOENT' && TRANSIENT_FS_CODES.has(err?.code) && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      throw err;
    }
  }
}
