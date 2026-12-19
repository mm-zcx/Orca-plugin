import crypto from 'node:crypto';
import path from 'node:path';
import {
  atomicWriteJson,
  enqueueFileTx,
  readTextWithRetry,
} from '../atomic-fs.js';

export const SESSION_INDEX_SCHEMA_VERSION = 1;
export const SESSION_INDEX_MAX_ENTRIES = 500;
export const SESSION_INDEX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function getSessionIndexPath(dataDir) {
  return path.join(dataDir, 'skillopt', 'session-index.json');
}

function cleanStr(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function normalizeKeys(raw = {}) {
  return {
    terminalId: cleanStr(raw.terminalId),
    paneKey: cleanStr(raw.paneKey),
    sessionId: cleanStr(raw.sessionId || raw.sessionHandle),
    dispatchId: cleanStr(raw.dispatchId || raw.orcaDispatchId),
    quickDispatchId: cleanStr(raw.quickDispatchId),
  };
}

function keysOverlap(a, b) {
  if (!a || !b) return false;
  if (a.dispatchId && b.dispatchId && a.dispatchId === b.dispatchId) return true;
  if (a.quickDispatchId && b.quickDispatchId && a.quickDispatchId === b.quickDispatchId) return true;
  if (a.terminalId && b.terminalId && a.terminalId === b.terminalId) return true;
  if (a.sessionId && b.sessionId && a.sessionId === b.sessionId) return true;
  if (a.paneKey && b.paneKey && a.paneKey === b.paneKey) return true;
  return false;
}

function normalizeEntry(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const keys = normalizeKeys(raw.keys && typeof raw.keys === 'object' ? { ...raw, ...raw.keys } : raw);
  const startedAtMs = Number.isFinite(raw.startedAtMs) ? Number(raw.startedAtMs) : nowMs;
  const updatedAtMs = Number.isFinite(raw.updatedAtMs) ? Number(raw.updatedAtMs) : startedAtMs;
  return {
    id: cleanStr(raw.id) || keys.quickDispatchId || keys.dispatchId || keys.sessionId || keys.terminalId || crypto.randomUUID().slice(0, 12),
    origin: cleanStr(raw.origin) || 'quick_dispatch',
    keys,
    roleKey: cleanStr(raw.roleKey || raw.memberKey) || null,
    planId: cleanStr(raw.planId) || null,
    planTaskId: cleanStr(raw.planTaskId) || null,
    personaSha256: cleanStr(raw.personaSha256 || raw.assetSha256) || null,
    track: cleanStr(raw.track) || null,
    agent: cleanStr(raw.agent) || null,
    model: cleanStr(raw.model) || null,
    effort: cleanStr(raw.effort) || null,
    surface: cleanStr(raw.surface || raw.surfaceKind) || null,
    workspaceId: cleanStr(raw.workspaceId) || null,
    workspacePath: cleanStr(raw.workspacePath) || null,
    lastState: cleanStr(raw.lastState || raw.state) || null,
    outcome: cleanStr(raw.outcome) || null,
    startedAtMs,
    updatedAtMs,
  };
}

/**
 * Pure LRU + TTL pruner for session-index entries (500 entries max, 30-day TTL).
 */
export function pruneSessionIndexEntries(
  entries = [],
  {
    nowMs = Date.now(),
    maxEntries = SESSION_INDEX_MAX_ENTRIES,
    ttlMs = SESSION_INDEX_TTL_MS,
  } = {},
) {
  const cutoffMs = nowMs - ttlMs;
  const valid = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = normalizeEntry(raw, nowMs);
    if (!entry) continue;
    if (entry.updatedAtMs < cutoffMs) continue;
    valid.push(entry);
  }
  valid.sort((a, b) => (b.updatedAtMs - a.updatedAtMs) || (b.startedAtMs - a.startedAtMs));
  return valid.slice(0, Math.max(1, maxEntries));
}

export async function loadSessionIndex(
  dataDir,
  {
    nowMs = Date.now(),
    maxEntries = SESSION_INDEX_MAX_ENTRIES,
    ttlMs = SESSION_INDEX_TTL_MS,
  } = {},
) {
  if (!dataDir) {
    return { schemaVersion: SESSION_INDEX_SCHEMA_VERSION, updatedAt: new Date(nowMs).toISOString(), entries: [] };
  }
  const indexPath = getSessionIndexPath(dataDir);
  try {
    const raw = await readTextWithRetry(indexPath);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const entries = pruneSessionIndexEntries(parsed?.entries || [], { nowMs, maxEntries, ttlMs });
    return {
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : new Date(nowMs).toISOString(),
      entries,
    };
  } catch {
    return {
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
      updatedAt: new Date(nowMs).toISOString(),
      entries: [],
    };
  }
}

export async function upsertSessionIndexEntry(
  dataDir,
  patch,
  {
    nowMs = Date.now(),
    maxEntries = SESSION_INDEX_MAX_ENTRIES,
    ttlMs = SESSION_INDEX_TTL_MS,
  } = {},
) {
  if (!dataDir || !patch || typeof patch !== 'object') return null;
  const indexPath = getSessionIndexPath(dataDir);

  return enqueueFileTx(indexPath, async () => {
    const current = await loadSessionIndex(dataDir, { nowMs, maxEntries, ttlMs });
    const incoming = normalizeEntry(patch, nowMs);
    if (!incoming) return null;

    const existingIdx = current.entries.findIndex((item) => (
      (incoming.id && item.id === incoming.id) || keysOverlap(item.keys, incoming.keys)
    ));

    let merged;
    if (existingIdx >= 0) {
      const prev = current.entries[existingIdx];
      merged = {
        ...prev,
        id: prev.id || incoming.id,
        origin: incoming.origin || prev.origin,
        keys: {
          terminalId: incoming.keys.terminalId || prev.keys.terminalId,
          paneKey: incoming.keys.paneKey || prev.keys.paneKey,
          sessionId: incoming.keys.sessionId || prev.keys.sessionId,
          dispatchId: incoming.keys.dispatchId || prev.keys.dispatchId,
          quickDispatchId: incoming.keys.quickDispatchId || prev.keys.quickDispatchId,
        },
        roleKey: incoming.roleKey || prev.roleKey,
        planId: incoming.planId || prev.planId,
        planTaskId: incoming.planTaskId || prev.planTaskId,
        personaSha256: incoming.personaSha256 || prev.personaSha256,
        track: incoming.track || prev.track,
        agent: incoming.agent || prev.agent,
        model: incoming.model || prev.model,
        effort: incoming.effort || prev.effort,
        surface: incoming.surface || prev.surface,
        workspaceId: incoming.workspaceId || prev.workspaceId,
        workspacePath: incoming.workspacePath || prev.workspacePath,
        lastState: incoming.lastState || prev.lastState,
        outcome: incoming.outcome || prev.outcome,
        startedAtMs: Math.min(prev.startedAtMs, incoming.startedAtMs),
        updatedAtMs: Math.max(prev.updatedAtMs, incoming.updatedAtMs, nowMs),
      };
      current.entries.splice(existingIdx, 1);
    } else {
      merged = incoming;
    }

    const nextEntries = pruneSessionIndexEntries([merged, ...current.entries], { nowMs, maxEntries, ttlMs });
    const doc = {
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
      updatedAt: new Date(nowMs).toISOString(),
      entries: nextEntries,
    };
    await atomicWriteJson(indexPath, doc, { spaces: 2, mode: 0o600, dirMode: 0o700 });
    return merged;
  });
}

export function lookupSessionIndexEntry(
  index,
  {
    dispatchId = '',
    quickDispatchId = '',
    terminalId = '',
    sessionId = '',
    paneKey = '',
    workspaceId = '',
    workspacePath = '',
  } = {},
) {
  const entries = Array.isArray(index?.entries) ? index.entries : (Array.isArray(index) ? index : []);
  if (entries.length === 0) return null;

  const dId = cleanStr(dispatchId);
  const qdId = cleanStr(quickDispatchId);
  const term = cleanStr(terminalId);
  const sess = cleanStr(sessionId);
  const pane = cleanStr(paneKey);
  const wsId = cleanStr(workspaceId);
  const wsPath = cleanStr(workspacePath);

  if (dId) {
    const hit = entries.find((e) => e?.keys?.dispatchId === dId || e?.id === dId);
    if (hit) return hit;
  }
  if (qdId) {
    const hit = entries.find((e) => e?.keys?.quickDispatchId === qdId || e?.id === qdId);
    if (hit) return hit;
  }
  if (term) {
    const hit = entries.find((e) => e?.keys?.terminalId === term);
    if (hit) return hit;
  }
  if (sess) {
    const hit = entries.find((e) => e?.keys?.sessionId === sess || e?.keys?.terminalId === sess);
    if (hit) return hit;
  }
  if (pane) {
    const hit = entries.find((e) => e?.keys?.paneKey === pane);
    if (hit) return hit;
  }
  // Only match terminal-less workspace entries when the lookup has no terminalId
  if (!term && (wsPath || wsId)) {
    const hit = entries.find((e) => (
      !e?.keys?.terminalId
      && !e?.outcome
      && ((wsPath && e?.workspacePath === wsPath) || (wsId && e?.workspaceId === wsId))
    ));
    if (hit) return hit;
  }
  return null;
}
