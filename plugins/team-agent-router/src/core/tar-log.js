import fs from 'node:fs/promises';
import path from 'node:path';
import {
  enqueueFileTx,
  renameWithRetry,
} from './atomic-fs.js';

export const MAX_LOG_BYTES = 2 * 1024 * 1024;
export const MAX_ARCHIVES = 3;
export const TAIL_CHUNK_BYTES = 16 * 1024;

/**
 * Slimmed v0.5 audit event allowlist (8 low-volume troubleshooting & failover event classes;
 * noisy `tool_after`, `agent_status`, `resolve_member`, and `tar/*` events are excluded).
 */
export const TAR_AUDIT_EVENT_TYPES = Object.freeze(new Set([
  'plan_created',
  'quick_dispatch',
  'quick_dispatch_failed',
  'failover_switched',
  'cooldown_set',
  'cooldown_cleared',
  'cooldown_auto_healed',
  'config_update',
  'config_auto_recommend',
]));

const ARCHIVE_NAME_RE = /^tar\.archive\.(\d+)(?:-(\d+))?\.ndjson$/;
const TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const ensuredDirs = new Set();

function normalizeDirKey(dataDir) {
  const resolved = path.resolve(dataDir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function ensureDataDir(dataDir, force = false) {
  const key = normalizeDirKey(dataDir);
  if (!force && ensuredDirs.has(key)) return;
  await fs.mkdir(dataDir, { recursive: true });
  ensuredDirs.add(key);
}

export function getTarLogPath(dataDir) {
  return path.join(dataDir, 'tar.ndjson');
}

export function isAllowedTarAuditEvent(eventType) {
  return typeof eventType === 'string' && TAR_AUDIT_EVENT_TYPES.has(eventType);
}

function parseArchiveName(name) {
  const m = ARCHIVE_NAME_RE.exec(name);
  if (!m) return null;
  return {
    name,
    epochMs: Number(m[1]),
    seq: m[2] ? Number(m[2]) : 0,
  };
}

async function listArchivesNewestFirst(dataDir) {
  let names;
  try {
    names = await fs.readdir(dataDir);
  } catch {
    return [];
  }
  const parsed = [];
  for (const name of names) {
    const info = parseArchiveName(name);
    if (info) parsed.push(info);
  }
  parsed.sort((a, b) => (b.epochMs - a.epochMs) || (b.seq - a.seq));
  return parsed;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function pickArchivePath(dataDir) {
  const epochMs = Date.now();
  const base = path.join(dataDir, `tar.archive.${epochMs}.ndjson`);
  if (!(await fileExists(base))) return base;
  for (let seq = 1; seq <= 1000; seq += 1) {
    const candidate = path.join(dataDir, `tar.archive.${epochMs}-${seq}.ndjson`);
    if (!(await fileExists(candidate))) return candidate;
  }
  return path.join(dataDir, `tar.archive.${epochMs}-${process.hrtime.bigint()}.ndjson`);
}

async function pruneOldArchives(dataDir, maxArchives) {
  if (!Number.isInteger(maxArchives) || maxArchives < 0) return;
  const archives = await listArchivesNewestFirst(dataDir);
  if (archives.length <= maxArchives) return;
  const stale = archives.slice(maxArchives);
  await Promise.all(
    stale.map((item) => fs.rm(path.join(dataDir, item.name), { force: true }).catch(() => {})),
  );
}

async function appendLineSafe(dataDir, logPath, line) {
  const delays = [10, 20, 30];
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await fs.appendFile(logPath, line, 'utf8');
      return;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        ensuredDirs.delete(normalizeDirKey(dataDir));
        await ensureDataDir(dataDir, true);
        continue;
      }
      if (TRANSIENT_CODES.has(err?.code) && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw err;
    }
  }
}

export async function appendTarEvent(
  dataDir,
  event,
  {
    maxLogBytes = MAX_LOG_BYTES,
    maxArchives = MAX_ARCHIVES,
    rotate = true,
  } = {},
) {
  if (!dataDir || !event || typeof event !== 'object') return false;
  const eventType = typeof event.event === 'string' ? event.event.trim() : '';
  if (!isAllowedTarAuditEvent(eventType)) {
    return false;
  }

  // Read `t` off the event: a caller that spreads an object holding `t: undefined` must not blank the stamp
  const { t, ...fields } = event;
  const record = {
    t: typeof t === 'string' && t ? t : new Date().toISOString(),
    ...fields,
    event: eventType,
  };
  const line = JSON.stringify(record) + '\n';
  const lineBytes = Buffer.byteLength(line, 'utf8');
  const logPath = getTarLogPath(dataDir);

  await ensureDataDir(dataDir);

  await enqueueFileTx(logPath, async () => {
    if (rotate && Number.isFinite(maxLogBytes) && maxLogBytes >= 0) {
      try {
        const st = await fs.stat(logPath);
        if (st.size > 0 && (st.size >= maxLogBytes || st.size + lineBytes > maxLogBytes)) {
          const archivePath = await pickArchivePath(dataDir);
          await renameWithRetry(logPath, archivePath);
          await pruneOldArchives(dataDir, maxArchives).catch(() => {});
        }
      } catch {
        // Fail-open: on ENOENT / EBUSY / transient contention, skip rotation and append directly
      }
    }

    await appendLineSafe(dataDir, logPath, line);
  });

  return true;
}

function tryParseJsonLine(lineBuf) {
  if (!lineBuf || lineBuf.length === 0) return null;
  const text = lineBuf.toString('utf8').trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return obj;
    }
  } catch {
    // Ignore malformed lines
  }
  return null;
}

async function tailReadNdjsonFile(filePath, targetLimit) {
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
  } catch {
    return [];
  }

  try {
    const st = await fh.stat();
    if (st.size <= 0) return [];

    let position = st.size;
    let carry = Buffer.alloc(0);
    const collectedReverse = [];

    while (position > 0 && collectedReverse.length < targetLimit) {
      const readSize = Math.min(TAIL_CHUNK_BYTES, position);
      position -= readSize;
      const chunkBuf = Buffer.allocUnsafe(readSize);
      const { bytesRead } = await fh.read(chunkBuf, 0, readSize, position);
      const chunk = bytesRead === readSize ? chunkBuf : chunkBuf.subarray(0, bytesRead);
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;

      let nextCarry = Buffer.alloc(0);
      let end = combined.length;
      while (end > 0 && collectedReverse.length < targetLimit) {
        const nlIdx = combined.lastIndexOf(0x0a, end - 1);
        if (nlIdx === -1) {
          nextCarry = Buffer.from(combined.subarray(0, end));
          break;
        }
        const lineBuf = combined.subarray(nlIdx + 1, end);
        const parsed = tryParseJsonLine(lineBuf);
        if (parsed) {
          collectedReverse.push(parsed);
        }
        end = nlIdx;
      }
      carry = nextCarry;
    }

    if (position === 0 && carry.length > 0 && collectedReverse.length < targetLimit) {
      const parsed = tryParseJsonLine(carry);
      if (parsed) {
        collectedReverse.push(parsed);
      }
    }

    collectedReverse.reverse();
    return collectedReverse;
  } finally {
    await fh.close().catch(() => {});
  }
}

export async function readTarLogMeta(dataDir) {
  const logPath = getTarLogPath(dataDir);
  try {
    const st = await fs.stat(logPath);
    return {
      exists: true,
      size: st.size,
      inode: typeof st.ino === 'number' ? st.ino : null,
      mtimeMs: st.mtimeMs,
    };
  } catch {
    return {
      exists: false,
      size: 0,
      inode: null,
      mtimeMs: 0,
    };
  }
}

export async function readTarEvents(dataDir, { limit = 50 } = {}) {
  const targetLimit = Number.isInteger(limit) && limit > 0 ? limit : Infinity;
  const activeEvents = await tailReadNdjsonFile(getTarLogPath(dataDir), targetLimit);

  if (activeEvents.length >= targetLimit) {
    return activeEvents;
  }

  const archives = await listArchivesNewestFirst(dataDir);
  if (archives.length === 0) {
    return activeEvents;
  }

  let remaining = Number.isFinite(targetLimit) ? targetLimit - activeEvents.length : Infinity;
  const olderChunks = [];

  for (const archive of archives) {
    if (remaining <= 0) break;
    const chunk = await tailReadNdjsonFile(path.join(dataDir, archive.name), remaining);
    if (chunk.length > 0) {
      olderChunks.unshift(chunk);
      if (Number.isFinite(remaining)) {
        remaining -= chunk.length;
      }
    }
  }

  if (olderChunks.length === 0) return activeEvents;
  return [...olderChunks.flat(), ...activeEvents];
}

export function summarizeTarStats(events = []) {
  const list = Array.isArray(events) ? events : [];
  let planCreatedCount = 0;
  let quickDispatchCount = 0;
  let quickDispatchFailedCount = 0;
  let failoverSwitchedCount = 0;
  let cooldownSetCount = 0;
  let cooldownClearedCount = 0;
  let cooldownAutoHealedCount = 0;
  let configUpdateCount = 0;

  for (const ev of list) {
    if (!ev || typeof ev !== 'object') continue;
    const type = typeof ev.event === 'string' && ev.event ? ev.event : ev.ev;
    if (!isAllowedTarAuditEvent(type)) continue;

    if (type === 'plan_created') {
      planCreatedCount += 1;
    } else if (type === 'quick_dispatch') {
      quickDispatchCount += 1;
    } else if (type === 'quick_dispatch_failed') {
      quickDispatchFailedCount += 1;
    } else if (type === 'failover_switched') {
      failoverSwitchedCount += 1;
    } else if (type === 'cooldown_set') {
      cooldownSetCount += 1;
    } else if (type === 'cooldown_cleared') {
      cooldownClearedCount += 1;
    } else if (type === 'cooldown_auto_healed') {
      cooldownAutoHealedCount += 1;
    } else if (type === 'config_update' || type === 'config_auto_recommend') {
      configUpdateCount += 1;
    }
  }

  return {
    planCreatedCount,
    quickDispatchCount,
    quickDispatchFailedCount,
    failoverSwitchedCount,
    cooldownSetCount,
    cooldownClearedCount,
    cooldownAutoHealedCount,
    configUpdateCount,
    recentEvents: list,
  };
}

export const summarizeRecentEvents = summarizeTarStats;
