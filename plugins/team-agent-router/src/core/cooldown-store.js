import path from 'node:path';
import {
  atomicWriteJson,
  enqueueFileTx,
  readTextWithRetry,
} from './atomic-fs.js';
import {
  BILLING_EXHAUSTED_RE,
  COOLDOWN_REASON_KINDS,
  classifyFailureForCooldown,
  parseResetsAtMs,
  sanitizeCooldownMessage,
} from './failover-classifier.js';
import { normalizeModelId, normalizeOrcaAgent } from './routing.js';

export const COOLDOWN_SCHEMA_VERSION = 1;
export const COOLDOWN_FILE_NAME = 'cooldowns.json';

export const PROVIDER_RESETS_AT_JITTER_MS = 30 * 1000;
export const MAX_COOLDOWN_TTL_MS = 24 * 60 * 60 * 1000;
export const MIN_EXPLICIT_TTL_MS = 60 * 1000;
export const IDEMPOTENT_DEDUP_WINDOW_MS = 15 * 1000;
export const MIN_QUIET_WINDOW_MS = 30 * 60 * 1000;
const RECENT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const RECENT_DEDUP_MAX_KEYS = 256;

const MINUTE_MS = 60 * 1000;

export const BACKOFF_LADDERS_MS = Object.freeze({
  rate_limit_429: Object.freeze([2 * MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS]),
  usage_limit: Object.freeze([15 * MINUTE_MS, 30 * MINUTE_MS, 60 * MINUTE_MS]),
});

export const FIXED_COOLDOWN_TTL_MS = Object.freeze({
  model_unavailable: 30 * MINUTE_MS,
  auth_or_billing: 60 * MINUTE_MS,
  cli_missing: 60 * MINUTE_MS,
});

export const MANUAL_COOLDOWN_PRESETS_MS = Object.freeze({
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '60m': 60 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  manual: null,
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

export function getCooldownStorePath(dataDir) {
  return path.join(dataDir, COOLDOWN_FILE_NAME);
}

export function makeAgentCooldownKey(agent) {
  const norm = normalizeOrcaAgent(agent);
  return norm ? `agent:${norm}` : null;
}

export function makeModelCooldownKey(agent, model) {
  const normAgent = normalizeOrcaAgent(agent);
  const normModel = isNonEmptyString(model) ? normalizeModelId(model) : 'auto';
  if (!normAgent || normModel === 'auto') return null;
  return `model:${normAgent}:${normModel}`;
}

export function createEmptyCooldownStore() {
  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: 0,
    entries: {},
    backoffHistory: {},
    recentDedup: {},
  };
}

function normalizeStoreShape(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const entries = {};
  if (isPlainObject(src.entries)) {
    for (const [k, v] of Object.entries(src.entries)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue;
      entries[k] = { ...v, key: k };
    }
  }
  const backoffHistory = {};
  if (isPlainObject(src.backoffHistory)) {
    for (const [k, v] of Object.entries(src.backoffHistory)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue;
      const hits = Number.isInteger(v.consecutiveHits) && v.consecutiveHits >= 1 ? v.consecutiveHits : 1;
      const lastExpiredAt = Number.isFinite(v.lastExpiredAt) ? v.lastExpiredAt : 0;
      const lastTtlMs = Number.isFinite(v.lastTtlMs) && v.lastTtlMs > 0 ? v.lastTtlMs : MIN_QUIET_WINDOW_MS;
      backoffHistory[k] = { consecutiveHits: hits, lastExpiredAt, lastTtlMs };
    }
  }
  const recentDedup = {};
  if (isPlainObject(src.recentDedup)) {
    for (const [k, v] of Object.entries(src.recentDedup)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue;
      if (isNonEmptyString(v.key) && Number.isFinite(v.recordedAt)) {
        recentDedup[k] = { key: v.key, recordedAt: v.recordedAt };
      }
    }
  }
  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: Number.isFinite(src.updatedAt) ? src.updatedAt : 0,
    entries,
    backoffHistory,
    recentDedup,
  };
}

/**
 * Lazily prune expired cooldown entries into `backoffHistory` and clear `backoffHistory`
 * entries whose quiet window `max(2 * lastTtlMs, 30m)` has elapsed.
 * Mutates `store` in place and returns `{ changed, expiredEntries }`.
 */
export function pruneExpiredCooldowns(store, currentNow = Date.now()) {
  let changed = false;
  const expiredEntries = [];

  for (const [key, entry] of Object.entries(store.entries)) {
    if (entry.expiresAt !== null && Number.isFinite(entry.expiresAt) && entry.expiresAt <= currentNow) {
      expiredEntries.push(entry);
      const hits = Number.isInteger(entry.consecutiveHits) && entry.consecutiveHits >= 1 ? entry.consecutiveHits : 1;
      const ttl = Number.isFinite(entry.lastTtlMs) && entry.lastTtlMs > 0
        ? entry.lastTtlMs
        : Math.max(entry.expiresAt - (entry.updatedAt || entry.createdAt || 0), MIN_QUIET_WINDOW_MS);
      store.backoffHistory[key] = {
        consecutiveHits: hits,
        lastExpiredAt: entry.expiresAt,
        lastTtlMs: ttl,
      };
      delete store.entries[key];
      changed = true;
    }
  }

  for (const [key, hist] of Object.entries(store.backoffHistory)) {
    const quietWindow = Math.max(2 * (hist.lastTtlMs || 0), MIN_QUIET_WINDOW_MS);
    if ((currentNow - hist.lastExpiredAt) >= quietWindow) {
      delete store.backoffHistory[key];
      changed = true;
    }
  }

  // Prune stale recentDedup records
  const dedupKeys = Object.entries(store.recentDedup);
  for (const [dk, rec] of dedupKeys) {
    if ((currentNow - rec.recordedAt) > RECENT_DEDUP_TTL_MS) {
      delete store.recentDedup[dk];
      changed = true;
    }
  }
  const remainingDedup = Object.entries(store.recentDedup);
  if (remainingDedup.length > RECENT_DEDUP_MAX_KEYS) {
    remainingDedup.sort((a, b) => a[1].recordedAt - b[1].recordedAt);
    const excess = remainingDedup.length - RECENT_DEDUP_MAX_KEYS;
    for (let i = 0; i < excess; i += 1) {
      delete store.recentDedup[remainingDedup[i][0]];
    }
    changed = true;
  }

  return { changed, expiredEntries };
}

function isEntryActive(entry, currentNow) {
  if (!entry) return false;
  return entry.expiresAt === null || (Number.isFinite(entry.expiresAt) && entry.expiresAt > currentNow);
}

/**
 * Check whether `(agent, model)` is currently cooled in a store or snapshot.
 * Precedence: `agent:<id>` ALWAYS supersedes `model:<id>:<model>`.
 */
export function checkHopCooldownFromSnapshot(storeOrSnapshot, { agent, model = 'auto' } = {}, currentNow = Date.now()) {
  const normAgent = normalizeOrcaAgent(agent);
  if (!normAgent) {
    return { cooled: false, status: 'eligible', entry: null, remainingMs: null };
  }

  let entryMap = null;
  if (storeOrSnapshot && isPlainObject(storeOrSnapshot.entries)) {
    entryMap = storeOrSnapshot.entries;
  } else if (storeOrSnapshot && Array.isArray(storeOrSnapshot.entries)) {
    entryMap = {};
    for (const e of storeOrSnapshot.entries) {
      if (e && isNonEmptyString(e.key)) entryMap[e.key] = e;
    }
  }

  if (!entryMap) {
    return { cooled: false, status: 'eligible', entry: null, remainingMs: null };
  }

  // 1. Agent-level cooldown supersedes all models under that Agent
  const agentEntry = entryMap[`agent:${normAgent}`];
  if (isEntryActive(agentEntry, currentNow)) {
    return {
      cooled: true,
      status: 'cooled_agent',
      entry: agentEntry,
      remainingMs: agentEntry.expiresAt === null ? null : Math.max(0, agentEntry.expiresAt - currentNow),
    };
  }

  // 2. Model-level cooldown (only when concrete model is specified)
  const normModel = isNonEmptyString(model) ? normalizeModelId(model) : 'auto';
  if (normModel !== 'auto') {
    const modelEntry = entryMap[`model:${normAgent}:${normModel}`];
    if (isEntryActive(modelEntry, currentNow)) {
      return {
        cooled: true,
        status: 'cooled_model',
        entry: modelEntry,
        remainingMs: modelEntry.expiresAt === null ? null : Math.max(0, modelEntry.expiresAt - currentNow),
      };
    }
  }

  return { cooled: false, status: 'eligible', entry: null, remainingMs: null };
}

function computeProviderExpiresAt(resetsAtMs, currentNow) {
  if (!Number.isFinite(resetsAtMs) || resetsAtMs <= currentNow) return null;
  return Math.min(resetsAtMs + PROVIDER_RESETS_AT_JITTER_MS, currentNow + MAX_COOLDOWN_TTL_MS);
}

function clampExplicitTtl(ttlMs) {
  return Math.min(Math.max(Math.round(ttlMs), MIN_EXPLICIT_TTL_MS), MAX_COOLDOWN_TTL_MS);
}

function computeCooldownWindow({ reasonKind, consecutiveHits, resetsAtMs, preset, ttlMs, currentNow }) {
  // 1. Provider-authoritative resetsAt (+30s jitter, cap 24h) ALWAYS takes precedence when valid & in future
  const providerExpiresAt = computeProviderExpiresAt(resetsAtMs, currentNow);
  if (providerExpiresAt !== null) {
    return {
      expiresAt: providerExpiresAt,
      lastTtlMs: providerExpiresAt - currentNow,
      resetsAtSource: 'provider',
    };
  }

  // 2. Manual circuit-break presets (default 30m; 'manual' => sticky expiresAt: null)
  if (reasonKind === 'manual') {
    if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
      const clamped = clampExplicitTtl(ttlMs);
      return {
        expiresAt: currentNow + clamped,
        lastTtlMs: clamped,
        resetsAtSource: 'manual',
      };
    }
    const presetKey = isNonEmptyString(preset) ? preset.trim().toLowerCase() : '30m';
    if (Object.prototype.hasOwnProperty.call(MANUAL_COOLDOWN_PRESETS_MS, presetKey)) {
      const presetMs = MANUAL_COOLDOWN_PRESETS_MS[presetKey];
      if (presetMs === null) {
        return { expiresAt: null, lastTtlMs: null, resetsAtSource: 'manual' };
      }
      return {
        expiresAt: currentNow + presetMs,
        lastTtlMs: presetMs,
        resetsAtSource: 'manual',
      };
    }
    const defMs = MANUAL_COOLDOWN_PRESETS_MS['30m'];
    return { expiresAt: currentNow + defMs, lastTtlMs: defMs, resetsAtSource: 'manual' };
  }

  // 3. Explicit TTL override (e.g. manual/admin override on non-manual reason)
  if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
    const clamped = clampExplicitTtl(ttlMs);
    return {
      expiresAt: currentNow + clamped,
      lastTtlMs: clamped,
      resetsAtSource: 'fixed',
    };
  }

  // 4. Tiered bounded backoff ladders (429: 2m->5m->15m; usage_limit: 15m->30m->60m)
  if (Object.prototype.hasOwnProperty.call(BACKOFF_LADDERS_MS, reasonKind)) {
    const ladder = BACKOFF_LADDERS_MS[reasonKind];
    const idx = Math.min(Math.max(consecutiveHits - 1, 0), ladder.length - 1);
    const windowMs = ladder[idx];
    return {
      expiresAt: currentNow + windowMs,
      lastTtlMs: windowMs,
      resetsAtSource: 'backoff',
    };
  }

  // 5. Fixed windows (model_unavailable: 30m; auth_or_billing / cli_missing: 60m)
  const fixedMs = FIXED_COOLDOWN_TTL_MS[reasonKind] || FIXED_COOLDOWN_TTL_MS.model_unavailable;
  return {
    expiresAt: currentNow + fixedMs,
    lastTtlMs: fixedMs,
    resetsAtSource: 'fixed',
  };
}

function buildSnapshotObject(store, currentNow) {
  const entries = Object.values(store.entries)
    .filter((e) => isEntryActive(e, currentNow))
    .sort((a, b) => {
      if (a.expiresAt === null && b.expiresAt !== null) return 1;
      if (a.expiresAt !== null && b.expiresAt === null) return -1;
      if (a.expiresAt !== null && b.expiresAt !== null && a.expiresAt !== b.expiresAt) {
        return a.expiresAt - b.expiresAt;
      }
      return String(a.key).localeCompare(String(b.key));
    })
    .map((e) => ({
      ...e,
      remainingMs: e.expiresAt === null ? null : Math.max(0, e.expiresAt - currentNow),
    }));

  let earliestExpiresAt = null;
  for (const e of entries) {
    if (e.expiresAt !== null && (earliestExpiresAt === null || e.expiresAt < earliestExpiresAt)) {
      earliestExpiresAt = e.expiresAt;
    }
  }

  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: store.updatedAt,
    activeCount: entries.length,
    earliestExpiresAt,
    entries,
  };
}

function isBillingCooldownEntry(entry) {
  if (!entry || entry.reasonKind !== 'auth_or_billing') return false;
  if (entry.evidence?.isBillingExhaustion === true) return true;
  if (entry.evidence?.httpStatus === 402) return true;
  const fk = String(entry.evidence?.failureKind || '').toLowerCase();
  if (
    fk === 'notsignedin'
    || fk === 'antigravityauthunreachable'
    || fk === 'authentication_required'
    || fk === 'authentication_unconfigured'
    || fk === 'unauthorized'
  ) {
    return false;
  }
  return BILLING_EXHAUSTED_RE.test(String(entry.message || ''));
}

/**
 * Create a persistent dual-granularity CooldownStore backed by `<dataDir>/cooldowns.json` (`0600`).
 * Strictly lazy: does NOT create an empty file on disk until the first cooldown write.
 */
export function createCooldownStore({
  dataDir,
  now = Date.now,
} = {}) {
  const filePath = getCooldownStorePath(dataDir);

  async function readRawFromDisk() {
    try {
      const text = await readTextWithRetry(filePath);
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      return { exists: true, store: normalizeStoreShape(parsed) };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { exists: false, store: createEmptyCooldownStore() };
      }
      return { exists: false, store: createEmptyCooldownStore() };
    }
  }

  async function writeStoreToDisk(store, currentNow) {
    store.updatedAt = currentNow;
    await atomicWriteJson(filePath, store, {
      mode: 0o600,
      dirMode: 0o700,
    });
  }

  async function getSnapshot() {
    const currentNow = now();
    const { exists, store } = await readRawFromDisk();
    const { changed } = pruneExpiredCooldowns(store, currentNow);
    if (changed && exists) {
      await enqueueFileTx(filePath, async () => {
        const latest = await readRawFromDisk();
        if (!latest.exists) return;
        const pruned = pruneExpiredCooldowns(latest.store, now());
        if (pruned.changed) {
          await writeStoreToDisk(latest.store, now());
        }
      });
    }
    return buildSnapshotObject(store, currentNow);
  }

  async function getEarliestExpiresAt() {
    const snap = await getSnapshot();
    return snap.earliestExpiresAt;
  }

  async function checkHop({ agent, model = 'auto' } = {}) {
    const currentNow = now();
    const { store } = await readRawFromDisk();
    pruneExpiredCooldowns(store, currentNow);
    return checkHopCooldownFromSnapshot(store, { agent, model }, currentNow);
  }

  /**
   * Record a cooldown (Mode A: structured failure report classified via `classifyFailureForCooldown`;
   * Mode B: explicit/manual circuit-break).
   */
  async function setCooldown(input = {}) {
    const src = isPlainObject(input) ? input : {};
    const hasFailureSignal = Boolean(
      isNonEmptyString(src.failureKind)
      || isNonEmptyString(src.kind)
      || isNonEmptyString(src.errorCode)
      || isNonEmptyString(src.stopReason)
      || src.uncertain === true
      || src.replayed === true
      || isNonEmptyString(src.workerState)
      || isNonEmptyString(src.receiptState)
      || isNonEmptyString(src.livenessVerdict)
      || isNonEmptyString(src.worktreeCreateOutcome)
      || isNonEmptyString(src.stageActivity)
      || isNonEmptyString(src.observationKind),
    );
    const isExplicitManual = src.reasonKind === 'manual' && !hasFailureSignal;

    let resolvedAgent;
    let resolvedScope;
    let resolvedModel;
    let resolvedKey;
    let resolvedReasonKind;
    let resolvedSource;
    let resolvedMessage;
    let resolvedResetsAtMs;
    let isBillingExhaustion = false;

    if (hasFailureSignal && !isExplicitManual) {
      const classified = classifyFailureForCooldown(src);
      if (!classified.applied) {
        const snap = await getSnapshot();
        return {
          ok: true,
          applied: false,
          deduplicated: false,
          skippedReason: classified.skippedReason,
          entry: null,
          activeCooldownCount: snap.activeCount,
        };
      }
      resolvedAgent = classified.agent;
      resolvedScope = classified.scope;
      resolvedModel = classified.model;
      resolvedKey = classified.key;
      resolvedReasonKind = classified.reasonKind;
      resolvedSource = src.source === 'auto_prelaunch' ? 'auto_prelaunch' : 'auto_structured';
      resolvedMessage = sanitizeCooldownMessage(src.message || classified.message, classified.reasonKind);
      resolvedResetsAtMs = classified.resetsAtMs;
      isBillingExhaustion = classified.isBillingExhaustion;
    } else {
      resolvedAgent = normalizeOrcaAgent(src.agent);
      if (!resolvedAgent) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'invalid_agent',
          error: 'Valid Orca agent id is required for cooldown_set',
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        };
      }
      const rawReason = isNonEmptyString(src.reasonKind) ? src.reasonKind.trim().toLowerCase() : 'manual';
      if (!COOLDOWN_REASON_KINDS.includes(rawReason)) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'invalid_reason_kind',
          error: `Unsupported cooldown reasonKind "${rawReason}"`,
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        };
      }
      resolvedReasonKind = rawReason;
      const concreteModel = isNonEmptyString(src.model) && normalizeModelId(src.model) !== 'auto'
        ? normalizeModelId(src.model)
        : null;
      const requestedScope = isNonEmptyString(src.scope) ? src.scope.trim().toLowerCase() : null;
      if (requestedScope === 'model' && !concreteModel) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'model_required_for_model_scope',
          error: 'Concrete non-"auto" model is required when scope === "model"',
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        };
      }
      resolvedScope = (requestedScope === 'model' || (!requestedScope && concreteModel && rawReason === 'model_unavailable'))
        ? 'model'
        : 'agent';
      resolvedModel = resolvedScope === 'model' ? concreteModel : null;
      resolvedKey = resolvedScope === 'model'
        ? `model:${resolvedAgent}:${resolvedModel}`
        : `agent:${resolvedAgent}`;
      resolvedSource = (src.source === 'auto_structured' || src.source === 'auto_prelaunch' || src.source === 'manual')
        ? src.source
        : (rawReason === 'manual' ? 'manual' : 'auto_structured');
      resolvedMessage = sanitizeCooldownMessage(
        src.message || src.detailText,
        rawReason === 'manual' ? '手动熔断' : rawReason,
      );
      resolvedResetsAtMs = parseResetsAtMs(src.resetsAt);
      isBillingExhaustion = rawReason === 'auth_or_billing' && BILLING_EXHAUSTED_RE.test(resolvedMessage);
    }

    const dispatchId = isNonEmptyString(src.dispatchId) ? src.dispatchId.trim() : null;
    const planId = isNonEmptyString(src.planId) ? src.planId.trim() : null;
    const httpStatus = Number.isInteger(src.httpStatus) ? src.httpStatus : null;
    const failureKind = isNonEmptyString(src.failureKind ?? src.kind ?? src.errorCode)
      ? String(src.failureKind ?? src.kind ?? src.errorCode).trim()
      : undefined;

    return enqueueFileTx(filePath, async () => {
      const currentNow = now();
      const { store } = await readRawFromDisk();
      pruneExpiredCooldowns(store, currentNow);

      const existing = store.entries[resolvedKey] || null;
      const activeExisting = isEntryActive(existing, currentNow) ? existing : null;

      // Idempotency Check 1: dispatchId dedup
      const dispatchDedupKey = dispatchId ? `dispatch:${dispatchId}` : null;
      const matchesDispatch = Boolean(
        dispatchId
        && (
          (activeExisting && activeExisting.evidence?.dispatchId === dispatchId)
          || (dispatchDedupKey && store.recentDedup[dispatchDedupKey]?.key === resolvedKey)
        ),
      );

      // Idempotency Check 2: same (key, reasonKind) within 15s window (non-manual)
      const matchesTimeWindow = Boolean(
        resolvedSource !== 'manual'
        && activeExisting
        && activeExisting.reasonKind === resolvedReasonKind
        && (currentNow - activeExisting.updatedAt) < IDEMPOTENT_DEDUP_WINDOW_MS,
      );

      if (matchesDispatch || matchesTimeWindow) {
        // Refine expiresAt in place if a fresher provider resetsAt arrived without bumping consecutiveHits
        const providerExpiresAt = computeProviderExpiresAt(resolvedResetsAtMs, currentNow);
        if (activeExisting && providerExpiresAt !== null && providerExpiresAt !== activeExisting.expiresAt) {
          activeExisting.expiresAt = providerExpiresAt;
          activeExisting.lastTtlMs = providerExpiresAt - currentNow;
          activeExisting.resetsAtSource = 'provider';
          activeExisting.updatedAt = currentNow;
          await writeStoreToDisk(store, currentNow);
        }
        return {
          ok: true,
          applied: false,
          deduplicated: true,
          skippedReason: matchesDispatch ? 'duplicate_dispatch_id' : 'duplicate_within_window',
          entry: activeExisting || null,
          activeCooldownCount: Object.keys(store.entries).length,
        };
      }

      const prevHist = store.backoffHistory[resolvedKey] || null;
      const consecutiveHits = activeExisting
        ? (activeExisting.consecutiveHits + 1)
        : (prevHist ? prevHist.consecutiveHits + 1 : 1);

      const { expiresAt, lastTtlMs, resetsAtSource } = computeCooldownWindow({
        reasonKind: resolvedReasonKind,
        consecutiveHits,
        resetsAtMs: resolvedResetsAtMs,
        preset: src.preset,
        ttlMs: src.ttlMs,
        currentNow,
      });

      const evidence = {
        ...(failureKind ? { failureKind } : {}),
        ...(httpStatus !== null ? { httpStatus } : {}),
        ...(dispatchId ? { dispatchId } : {}),
        ...(planId ? { planId } : {}),
        ...(isBillingExhaustion ? { isBillingExhaustion: true } : {}),
      };

      const entry = {
        key: resolvedKey,
        scope: resolvedScope,
        agent: resolvedAgent,
        model: resolvedModel,
        reasonKind: resolvedReasonKind,
        source: resolvedSource,
        message: resolvedMessage,
        createdAt: activeExisting ? activeExisting.createdAt : currentNow,
        updatedAt: currentNow,
        expiresAt,
        resetsAtSource,
        consecutiveHits,
        lastTtlMs,
        ...(Object.keys(evidence).length > 0 ? { evidence } : {}),
      };

      store.entries[resolvedKey] = entry;
      delete store.backoffHistory[resolvedKey];
      if (dispatchDedupKey) {
        store.recentDedup[dispatchDedupKey] = { key: resolvedKey, recordedAt: currentNow };
      }

      await writeStoreToDisk(store, currentNow);

      return {
        ok: true,
        applied: true,
        deduplicated: false,
        skippedReason: null,
        entry,
        activeCooldownCount: Object.keys(store.entries).length,
      };
    });
  }

  /**
   * 1-click manual recovery: clears matching entries & their backoffHistory.
   */
  async function clearCooldown({
    key = null,
    agent = null,
    model = null,
    includeModels = false,
    all = false,
  } = {}) {
    return enqueueFileTx(filePath, async () => {
      const currentNow = now();
      const { exists, store } = await readRawFromDisk();
      pruneExpiredCooldowns(store, currentNow);

      const clearedKeys = [];

      if (all === true) {
        for (const k of Object.keys(store.entries)) {
          clearedKeys.push(k);
          delete store.entries[k];
        }
        store.backoffHistory = {};
      } else if (isNonEmptyString(key)) {
        const cleanKey = key.trim();
        if (store.entries[cleanKey]) {
          clearedKeys.push(cleanKey);
          delete store.entries[cleanKey];
        }
        delete store.backoffHistory[cleanKey];
        if (includeModels && cleanKey.startsWith('agent:')) {
          const targetAgent = cleanKey.slice('agent:'.length);
          const prefix = `model:${targetAgent}:`;
          for (const k of Object.keys(store.entries)) {
            if (k.startsWith(prefix)) {
              clearedKeys.push(k);
              delete store.entries[k];
            }
          }
          for (const k of Object.keys(store.backoffHistory)) {
            if (k.startsWith(prefix)) delete store.backoffHistory[k];
          }
        }
      } else {
        const normAgent = normalizeOrcaAgent(agent);
        if (!normAgent) {
          return {
            ok: false,
            error: 'cooldown_clear requires key, agent, or all: true',
            clearedKeys: [],
            remainingCount: Object.keys(store.entries).length,
          };
        }
        const normModel = isNonEmptyString(model) && normalizeModelId(model) !== 'auto'
          ? normalizeModelId(model)
          : null;
        if (normModel) {
          const mKey = `model:${normAgent}:${normModel}`;
          if (store.entries[mKey]) {
            clearedKeys.push(mKey);
            delete store.entries[mKey];
          }
          delete store.backoffHistory[mKey];
        } else {
          const aKey = `agent:${normAgent}`;
          if (store.entries[aKey]) {
            clearedKeys.push(aKey);
            delete store.entries[aKey];
          }
          delete store.backoffHistory[aKey];
          if (includeModels) {
            const prefix = `model:${normAgent}:`;
            for (const k of Object.keys(store.entries)) {
              if (k.startsWith(prefix)) {
                clearedKeys.push(k);
                delete store.entries[k];
              }
            }
            for (const k of Object.keys(store.backoffHistory)) {
              if (k.startsWith(prefix)) delete store.backoffHistory[k];
            }
          }
        }
      }

      if (exists && (clearedKeys.length > 0 || all === true)) {
        await writeStoreToDisk(store, currentNow);
      }

      return {
        ok: true,
        clearedKeys,
        remainingCount: Object.keys(store.entries).length,
      };
    });
  }

  /**
   * Reset backoffHistory upon a verified healthy completion so future failures restart at step 1.
   */
  async function recordHealthyCompletion({ agent, model = null } = {}) {
    const normAgent = normalizeOrcaAgent(agent);
    if (!normAgent) return { ok: false, resetKeys: [] };
    const normModel = isNonEmptyString(model) && normalizeModelId(model) !== 'auto'
      ? normalizeModelId(model)
      : null;

    return enqueueFileTx(filePath, async () => {
      const currentNow = now();
      const { exists, store } = await readRawFromDisk();
      if (!exists) return { ok: true, resetKeys: [] };

      const resetKeys = [];
      const aKey = `agent:${normAgent}`;
      if (store.backoffHistory[aKey]) {
        delete store.backoffHistory[aKey];
        resetKeys.push(aKey);
      }
      if (normModel) {
        const mKey = `model:${normAgent}:${normModel}`;
        if (store.backoffHistory[mKey]) {
          delete store.backoffHistory[mKey];
          resetKeys.push(mKey);
        }
      }
      if (resetKeys.length > 0) {
        await writeStoreToDisk(store, currentNow);
      }
      return { ok: true, resetKeys };
    });
  }

  /**
   * Catalog probe self-heal (ADR-0006 §4.3):
   * When `probeOrcaAgentCatalog()` observes `catAgent.available === true`, automatically clear
   * active auto-cooldowns with `cli_missing` or non-billing `auth_or_billing` (e.g. `notSignedIn`).
   */
  async function reconcileWithCatalog(agentCatalog) {
    const agents = Array.isArray(agentCatalog?.agents) ? agentCatalog.agents : [];
    const availableAgents = new Set(
      agents
        .filter((a) => a && a.available === true)
        .map((a) => normalizeOrcaAgent(a.id))
        .filter(Boolean),
    );
    if (availableAgents.size === 0) {
      const snap = await getSnapshot();
      return { healed: [], activeCount: snap.activeCount };
    }

    return enqueueFileTx(filePath, async () => {
      const currentNow = now();
      const { exists, store } = await readRawFromDisk();
      if (!exists) return { healed: [], activeCount: 0 };

      const { changed: prunedChanged } = pruneExpiredCooldowns(store, currentNow);
      const healed = [];

      for (const [k, entry] of Object.entries(store.entries)) {
        if (!availableAgents.has(entry.agent)) continue;
        if (entry.source === 'manual' || entry.reasonKind === 'manual') continue;

        const canHeal = entry.reasonKind === 'cli_missing'
          || (entry.reasonKind === 'auth_or_billing' && !isBillingCooldownEntry(entry));
        if (!canHeal) continue;

        healed.push(entry);
        delete store.entries[k];
        delete store.backoffHistory[k];
      }

      if (healed.length > 0 || prunedChanged) {
        await writeStoreToDisk(store, currentNow);
      }

      return {
        healed,
        activeCount: Object.keys(store.entries).length,
      };
    });
  }

  return {
    filePath,
    getSnapshot,
    getEarliestExpiresAt,
    checkHop,
    setCooldown,
    clearCooldown,
    recordHealthyCompletion,
    reconcileWithCatalog,
  };
}
