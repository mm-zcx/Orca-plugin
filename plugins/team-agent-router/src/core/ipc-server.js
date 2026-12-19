import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  enqueueFileTx,
  readTextWithRetry,
  renameWithRetry,
} from './atomic-fs.js';

export const IPC_DISCOVERY_SCHEMA_VERSION = 1;
export const IPC_DISCOVERY_FILE_NAME = 'worker-ipc.json';
export const DATA_DIR_POINTER_FILE = 'data-dir.json';
export const DEFAULT_ENDPOINT_DIR = path.join(os.homedir(), '.orca', 'team-agent-router');
export const ENDPOINT_DIR_MODE = 0o700;
export const DISCOVERY_FILE_MODE = 0o600;
export const MAX_IPC_BODY_BYTES = 16 * 1024 * 1024;
export const IPC_REQUEST_TIMEOUT_MS = 300_000;

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i;

function envDir(name, env = process.env) {
  const raw = env?.[name];
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return path.resolve(raw.trim());
}

export function resolveRealHomeDir(env = process.env) {
  const raw = env?.ORCA_TAR_REAL_HOME;
  if (typeof raw === 'string' && raw.trim()) return path.resolve(raw.trim());
  return os.homedir();
}

export function getDefaultDataDir(homeDir = resolveRealHomeDir()) {
  return path.join(homeDir, '.orca', 'team-agent-router');
}

export function getDataDirPointerPath(homeDir = resolveRealHomeDir()) {
  return path.join(getDefaultDataDir(homeDir), DATA_DIR_POINTER_FILE);
}

export function expandDataDirSetting(setting, homeDir = resolveRealHomeDir()) {
  const raw = typeof setting === 'string' ? setting.trim() : '';
  if (!raw) return '';
  if (raw === '~' || raw === '~/' || raw === '~\\') return path.resolve(homeDir);
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.resolve(path.join(homeDir, raw.slice(2)));
  }
  return path.resolve(raw);
}

export function readDataDirPointerSync(homeDir = resolveRealHomeDir()) {
  try {
    const raw = fsSync.readFileSync(getDataDirPointerPath(homeDir), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.dataDir === 'string' && parsed.dataDir.trim()) {
      return path.resolve(parsed.dataDir.trim());
    }
  } catch {
    // Missing or invalid pointer falls back to default dir
  }
  return '';
}

export async function syncDataDirPointer(resolution, homeDir = resolveRealHomeDir()) {
  const pointer = getDataDirPointerPath(homeDir);
  const base = getDefaultDataDir(homeDir);
  if (resolution?.source === 'setting' && resolution.dataDir && path.resolve(resolution.dataDir) !== base) {
    try {
      await ensureEndpointDirMode(path.dirname(pointer));
      const tmp = `${pointer}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
      try {
        await fs.writeFile(tmp, `${JSON.stringify({ dataDir: path.resolve(resolution.dataDir) }, null, 2)}\n`, {
          encoding: 'utf8',
          mode: DISCOVERY_FILE_MODE,
          flag: 'wx',
        });
        await renameWithRetry(tmp, pointer);
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
      return 'written';
    } catch {
      return 'failed';
    }
  }
  if (
    resolution?.source === 'default'
    || (resolution?.source === 'setting' && resolution.dataDir && path.resolve(resolution.dataDir) === base)
  ) {
    try {
      await fs.rm(pointer, { force: true });
      return 'removed';
    } catch {
      return 'failed';
    }
  }
  return 'untouched';
}

export function resolveEndpointDir({ dataDir = '', env = process.env, homeDir = resolveRealHomeDir(env) } = {}) {
  const explicitEndpoint = envDir('ORCA_TAR_ENDPOINT_DIR', env);
  if (explicitEndpoint) return explicitEndpoint;
  if (typeof dataDir === 'string' && dataDir.trim()) return path.resolve(dataDir.trim());
  const envData = envDir('ORCA_TAR_DATA_DIR', env);
  if (envData) return envData;
  const pointed = readDataDirPointerSync(homeDir);
  if (pointed) return pointed;
  return getDefaultDataDir(homeDir);
}

export function getDiscoveryFilePath(endpointDir = resolveEndpointDir()) {
  return path.join(endpointDir, IPC_DISCOVERY_FILE_NAME);
}

async function readDiscoveryRecord(discoveryPath) {
  try {
    const text = await readTextWithRetry(discoveryPath);
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Also tightens a directory that existed before this worker, such as a custom ORCA_TAR_ENDPOINT_DIR
async function ensureEndpointDirMode(dir) {
  await fs.mkdir(dir, { recursive: true, mode: ENDPOINT_DIR_MODE });
  await fs.chmod(dir, ENDPOINT_DIR_MODE).catch(() => {});
}

async function writeDiscoveryFile(discoveryPath, record) {
  await ensureEndpointDirMode(path.dirname(discoveryPath));
  const tmpPath = `${discoveryPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    // atomicWriteJson cannot set the mode, which would expose the token under the default umask.
    await fs.writeFile(tmpPath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: 'utf8',
      mode: DISCOVERY_FILE_MODE,
      flag: 'wx',
    });
    await renameWithRetry(tmpPath, discoveryPath);
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

function isAllowedHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  const match = LOOPBACK_HOST_RE.exec(hostHeader.trim());
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function verifyBearerToken(authHeader, expectedToken) {
  if (typeof authHeader !== 'string') return false;
  const match = /^Bearer\s+([0-9a-f]+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const providedBuf = Buffer.from(match[1].toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedToken.toLowerCase(), 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, res, maxBytes = MAX_IPC_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        sendJson(res, 413, { ok: false, error: 'Payload Too Large' });
        req.destroy();
        reject(Object.assign(new Error('Payload Too Large'), { handled: true }));
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        sendJson(res, 413, { ok: false, error: 'Payload Too Large' });
        req.destroy();
        reject(Object.assign(new Error('Payload Too Large'), { handled: true }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Request body must be a JSON object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(Object.assign(new Error(`Invalid JSON body: ${err.message}`), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

export function createIpcServer({
  dataDir,
  endpointDir = resolveEndpointDir(),
  pluginVersion = '0.1.0',
  onExec,
} = {}) {
  if (!dataDir) throw new Error('createIpcServer requires dataDir');
  if (!endpointDir) throw new Error('createIpcServer requires endpointDir');
  if (typeof onExec !== 'function') throw new Error('createIpcServer requires onExec handler');

  const instanceId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const startedAt = Date.now();
  const discoveryPath = getDiscoveryFilePath(endpointDir);

  function buildRecord() {
    return {
      schemaVersion: IPC_DISCOVERY_SCHEMA_VERSION,
      pid: process.pid,
      instanceId,
      startedAt,
      host: '127.0.0.1',
      port: boundPort,
      token,
      pluginVersion,
      dataDir,
    };
  }

  function isOwnRecord(record) {
    return Boolean(record) && record.pid === process.pid && record.instanceId === instanceId;
  }

  function removeDiscoveryFileSync() {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(discoveryPath, 'utf8').replace(/^\uFEFF/, ''));
      if (isOwnRecord(parsed)) fsSync.unlinkSync(discoveryPath);
    } catch {
      // Missing or unreadable discovery file: nothing to clean up
    }
  }

  let server = null;
  let boundPort = null;
  let stopped = false;

  async function handleRequest(req, res) {
    if (!isAllowedHostHeader(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host header' });
      return;
    }
    if (!verifyBearerToken(req.headers.authorization, token)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const method = String(req.method || 'GET').toUpperCase();

    if (url.pathname === '/ipc/v1/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        data: {
          schemaVersion: IPC_DISCOVERY_SCHEMA_VERSION,
          pid: process.pid,
          instanceId,
          startedAt,
          pluginVersion,
          dataDir,
          runtime: 'orca-worker',
        },
      });
      return;
    }

    if (url.pathname === '/ipc/v1/tar.exec') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, res, MAX_IPC_BODY_BYTES);
      } catch (err) {
        if (err?.handled) return;
        sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Bad Request' });
        return;
      }
      if (typeof body.tool !== 'string' || !body.tool.trim()) {
        sendJson(res, 400, { ok: false, error: 'Missing required "tool" string' });
        return;
      }
      try {
        const result = await onExec({
          tool: body.tool.trim(),
          args: body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {},
        });
        sendJson(res, 200, { ok: true, data: result });
      } catch (err) {
        const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
        sendJson(res, statusCode, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  }

  async function start() {
    if (server) {
      return { ...buildRecord(), endpointDir, discoveryPath };
    }

    stopped = false;
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
      });
    });
    server.requestTimeout = IPC_REQUEST_TIMEOUT_MS;

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    server.unref();
    boundPort = server.address().port;

    process.once('exit', removeDiscoveryFileSync);
    const record = buildRecord();
    await enqueueFileTx(discoveryPath, () => writeDiscoveryFile(discoveryPath, record));
    return { ...record, endpointDir, discoveryPath };
  }

  async function ensureDiscoveryFile() {
    if (!server || stopped || !boundPort) return;
    const record = buildRecord();
    await enqueueFileTx(discoveryPath, async () => {
      const current = await readDiscoveryRecord(discoveryPath);
      if (isOwnRecord(current) && current.port === boundPort) return;
      await writeDiscoveryFile(discoveryPath, record);
    }).catch(() => {});
  }

  async function stop() {
    if (stopped) return;
    stopped = true;

    if (server) {
      const srv = server;
      server = null;
      await new Promise((resolve) => {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    process.removeListener('exit', removeDiscoveryFileSync);
    await enqueueFileTx(discoveryPath, async () => {
      if (isOwnRecord(await readDiscoveryRecord(discoveryPath))) {
        await fs.unlink(discoveryPath).catch(() => {});
      }
    }).catch(() => {});
  }

  return {
    instanceId,
    token,
    startedAt,
    endpointDir,
    discoveryPath,
    get port() {
      return boundPort;
    },
    start,
    ensureDiscoveryFile,
    stop,
  };
}
