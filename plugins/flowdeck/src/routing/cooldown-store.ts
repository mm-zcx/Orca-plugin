/**
 * Persistent dual-granularity CooldownStore backed by `<dataDir>/cooldowns.json` (`0600`).
 * Supports `agent:<id>` and `model:<id>:<model>` keys, `resetsAt+30s` priority,
 * bounded tiered backoff, `dispatchId` / `orcaSessionId` 15s idempotency, catalog self-heal,
 * and 1-click recovery (ADR-0006 §4, ADR-0009 §4.1).
 */
import path from 'node:path'
import type {
  CooldownEntry,
  CooldownReasonKind,
  CooldownsSummary,
  OrcaAgentCatalog,
} from '../orca-types.ts'
import { atomicWriteJson, enqueueFileTx, readTextWithRetry } from './atomic-fs.ts'
import {
  BILLING_EXHAUSTED_RE,
  COOLDOWN_REASON_KINDS,
  classifyFailureForCooldown,
  parseResetsAtMs,
  sanitizeCooldownMessage,
  type FailureSignalInput,
} from './failover-classifier.ts'

export const COOLDOWN_SCHEMA_VERSION = 1 as const
export const COOLDOWN_FILE_NAME = 'cooldowns.json'

export const PROVIDER_RESETS_AT_JITTER_MS = 30 * 1000
export const MAX_COOLDOWN_TTL_MS = 24 * 60 * 60 * 1000
// usage_limit (1310) 周期限额的重置时间可能在几天以后，provider 重置冷却放宽到 31 天封顶
export const MAX_PROVIDER_RESET_COOLDOWN_TTL_MS = 31 * MAX_COOLDOWN_TTL_MS
export const MIN_EXPLICIT_TTL_MS = 60 * 1000
export const IDEMPOTENT_DEDUP_WINDOW_MS = 15 * 1000
export const MIN_QUIET_WINDOW_MS = 30 * 60 * 1000
const RECENT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000
const RECENT_DEDUP_MAX_KEYS = 256

const MINUTE_MS = 60 * 1000

export const USAGE_LIMIT_FALLBACK_TTL_MS = 60 * MINUTE_MS

export const BACKOFF_LADDERS_MS: Readonly<Record<'rate_limit_429' | 'usage_limit', readonly number[]>> =
  Object.freeze({
    rate_limit_429: Object.freeze([2 * MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS]),
    usage_limit: Object.freeze([USAGE_LIMIT_FALLBACK_TTL_MS]),
  })

export const FIXED_COOLDOWN_TTL_MS: Readonly<Record<string, number | null>> = Object.freeze({
  model_unavailable: 30 * MINUTE_MS,
  auth_or_billing: null,
  cli_missing: 60 * MINUTE_MS,
})

export const MANUAL_COOLDOWN_PRESETS_MS: Readonly<Record<string, number | null>> = Object.freeze({
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '60m': 60 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  manual: null,
})

export interface CooldownEvidence {
  failureKind?: string
  httpStatus?: number
  dispatchId?: string
  orcaSessionId?: string
  planId?: string
  isBillingExhaustion?: boolean
}

export interface StoredCooldownEntry extends CooldownEntry {
  createdAt: number
  updatedAt: number
  consecutiveHits: number
  lastTtlMs: number | null
  evidence?: CooldownEvidence
}

export interface BackoffHistoryRecord {
  consecutiveHits: number
  lastExpiredAt: number
  lastTtlMs: number
}

export interface RecentDedupRecord {
  key: string
  recordedAt: number
}

export interface CooldownStoreFile {
  schemaVersion: 1
  updatedAt: number
  entries: Record<string, StoredCooldownEntry>
  backoffHistory: Record<string, BackoffHistoryRecord>
  recentDedup: Record<string, RecentDedupRecord>
}

export interface CooldownSnapshot extends CooldownsSummary {
  schemaVersion: 1
  updatedAt: number
  entries: StoredCooldownEntry[]
}

export interface HopCooldownCheckResult {
  cooled: boolean
  status: 'eligible' | 'cooled_agent' | 'cooled_model'
  entry: StoredCooldownEntry | null
  remainingMs: number | null
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function normalizeAgentId(raw: unknown): string | null {
  if (!isNonEmptyString(raw)) return null
  const key = raw.trim().toLowerCase()
  if (key === 'claude-code') return 'claude'
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) ? key : null
}

function normalizeModelToken(raw: unknown): string {
  if (!isNonEmptyString(raw)) return 'auto'
  const trimmed = raw.trim()
  const low = trimmed.toLowerCase()
  if (low === 'auto' || low === 'default' || low === 'inherit') return 'auto'
  return trimmed
}

export function getCooldownStorePath(dataDir: string): string {
  return path.join(dataDir, COOLDOWN_FILE_NAME)
}

export function makeAgentCooldownKey(agent: unknown): string | null {
  const norm = normalizeAgentId(agent)
  return norm ? `agent:${norm}` : null
}

export function makeModelCooldownKey(agent: unknown, model: unknown): string | null {
  const normAgent = normalizeAgentId(agent)
  const normModel = normalizeModelToken(model)
  if (!normAgent || normModel === 'auto') return null
  return `model:${normAgent}:${normModel}`
}

export function createEmptyCooldownStore(): CooldownStoreFile {
  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: 0,
    entries: {},
    backoffHistory: {},
    recentDedup: {},
  }
}

function normalizeStoreShape(raw: unknown): CooldownStoreFile {
  const src = isPlainObject(raw) ? raw : {}
  const entries: Record<string, StoredCooldownEntry> = {}
  if (isPlainObject(src.entries)) {
    for (const [k, v] of Object.entries(src.entries)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue
      const entry = v as unknown as StoredCooldownEntry
      entries[k] = {
        ...entry,
        key: k,
        consecutiveHits:
          typeof entry.consecutiveHits === 'number' && Number.isInteger(entry.consecutiveHits) && entry.consecutiveHits >= 1
            ? entry.consecutiveHits
            : 1,
        createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        lastTtlMs: typeof entry.lastTtlMs === 'number' && Number.isFinite(entry.lastTtlMs) ? entry.lastTtlMs : null,
      }
    }
  }
  const backoffHistory: Record<string, BackoffHistoryRecord> = {}
  if (isPlainObject(src.backoffHistory)) {
    for (const [k, v] of Object.entries(src.backoffHistory)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue
      const hits =
        typeof v.consecutiveHits === 'number' && Number.isInteger(v.consecutiveHits) && v.consecutiveHits >= 1
          ? v.consecutiveHits
          : 1
      const lastExpiredAt =
        typeof v.lastExpiredAt === 'number' && Number.isFinite(v.lastExpiredAt) ? v.lastExpiredAt : 0
      const lastTtlMs =
        typeof v.lastTtlMs === 'number' && Number.isFinite(v.lastTtlMs) && v.lastTtlMs > 0
          ? v.lastTtlMs
          : MIN_QUIET_WINDOW_MS
      backoffHistory[k] = { consecutiveHits: hits, lastExpiredAt, lastTtlMs }
    }
  }
  const recentDedup: Record<string, RecentDedupRecord> = {}
  if (isPlainObject(src.recentDedup)) {
    for (const [k, v] of Object.entries(src.recentDedup)) {
      if (!isNonEmptyString(k) || !isPlainObject(v)) continue
      if (isNonEmptyString(v.key) && typeof v.recordedAt === 'number' && Number.isFinite(v.recordedAt)) {
        recentDedup[k] = { key: v.key, recordedAt: v.recordedAt }
      }
    }
  }
  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) ? src.updatedAt : 0,
    entries,
    backoffHistory,
    recentDedup,
  }
}

export function pruneExpiredCooldowns(
  store: CooldownStoreFile,
  currentNow: number = Date.now(),
): { changed: boolean; expiredEntries: StoredCooldownEntry[] } {
  let changed = false
  const expiredEntries: StoredCooldownEntry[] = []

  for (const [key, entry] of Object.entries(store.entries)) {
    if (entry.expiresAt !== null && Number.isFinite(entry.expiresAt) && entry.expiresAt <= currentNow) {
      expiredEntries.push(entry)
      const hits = Number.isInteger(entry.consecutiveHits) && entry.consecutiveHits >= 1 ? entry.consecutiveHits : 1
      const ttl =
        entry.lastTtlMs !== null && Number.isFinite(entry.lastTtlMs) && entry.lastTtlMs > 0
          ? entry.lastTtlMs
          : Math.max(entry.expiresAt - (entry.updatedAt || entry.createdAt || 0), MIN_QUIET_WINDOW_MS)
      store.backoffHistory[key] = {
        consecutiveHits: hits,
        lastExpiredAt: entry.expiresAt,
        lastTtlMs: ttl,
      }
      delete store.entries[key]
      changed = true
    }
  }

  for (const [key, hist] of Object.entries(store.backoffHistory)) {
    const quietWindow = Math.max(2 * (hist.lastTtlMs || 0), MIN_QUIET_WINDOW_MS)
    if (currentNow - hist.lastExpiredAt >= quietWindow) {
      delete store.backoffHistory[key]
      changed = true
    }
  }

  for (const [dk, rec] of Object.entries(store.recentDedup)) {
    if (currentNow - rec.recordedAt > RECENT_DEDUP_TTL_MS) {
      delete store.recentDedup[dk]
      changed = true
    }
  }
  const remainingDedup = Object.entries(store.recentDedup)
  if (remainingDedup.length > RECENT_DEDUP_MAX_KEYS) {
    remainingDedup.sort((a, b) => a[1].recordedAt - b[1].recordedAt)
    const excess = remainingDedup.length - RECENT_DEDUP_MAX_KEYS
    for (let i = 0; i < excess; i += 1) {
      delete store.recentDedup[remainingDedup[i][0]]
    }
    changed = true
  }

  return { changed, expiredEntries }
}

function isEntryActive(entry: StoredCooldownEntry | undefined | null, currentNow: number): entry is StoredCooldownEntry {
  if (!entry) return false
  return entry.expiresAt === null || (Number.isFinite(entry.expiresAt) && entry.expiresAt > currentNow)
}

export type CooldownSnapshotLike =
  | CooldownStoreFile
  | CooldownSnapshot
  | CooldownsSummary
  | null
  | undefined

export function checkHopCooldownFromSnapshot(
  storeOrSnapshot: CooldownSnapshotLike,
  hop: { agent?: string; model?: string } = {},
  currentNow: number = Date.now(),
): HopCooldownCheckResult {
  const normAgent = normalizeAgentId(hop.agent)
  if (!normAgent) {
    return { cooled: false, status: 'eligible', entry: null, remainingMs: null }
  }

  let entryMap: Record<string, StoredCooldownEntry> | null = null
  if (storeOrSnapshot && typeof storeOrSnapshot === 'object') {
    if (Array.isArray(storeOrSnapshot.entries)) {
      entryMap = {}
      for (const e of storeOrSnapshot.entries) {
        if (e && isNonEmptyString(e.key)) {
          entryMap[e.key] = e as StoredCooldownEntry
        }
      }
    } else if (isPlainObject(storeOrSnapshot.entries)) {
      entryMap = storeOrSnapshot.entries as Record<string, StoredCooldownEntry>
    }
  }

  if (!entryMap) {
    return { cooled: false, status: 'eligible', entry: null, remainingMs: null }
  }

  // 1. Agent-level cooldown ALWAYS supersedes model-level cooldowns under that Agent
  const agentEntry = entryMap[`agent:${normAgent}`]
  if (isEntryActive(agentEntry, currentNow)) {
    return {
      cooled: true,
      status: 'cooled_agent',
      entry: agentEntry,
      remainingMs: agentEntry.expiresAt === null ? null : Math.max(0, agentEntry.expiresAt - currentNow),
    }
  }

  // 2. Model-level cooldown (only for concrete non-"auto" model)
  const normModel = normalizeModelToken(hop.model)
  if (normModel !== 'auto') {
    const modelEntry = entryMap[`model:${normAgent}:${normModel}`]
    if (isEntryActive(modelEntry, currentNow)) {
      return {
        cooled: true,
        status: 'cooled_model',
        entry: modelEntry,
        remainingMs: modelEntry.expiresAt === null ? null : Math.max(0, modelEntry.expiresAt - currentNow),
      }
    }
  }

  return { cooled: false, status: 'eligible', entry: null, remainingMs: null }
}

function computeProviderExpiresAt(
  resetsAtMs: number | null,
  currentNow: number,
  reasonKind: CooldownReasonKind | string,
): number | null {
  if (resetsAtMs === null || !Number.isFinite(resetsAtMs) || resetsAtMs <= currentNow) return null
  const maxTtlMs = reasonKind === 'usage_limit' ? MAX_PROVIDER_RESET_COOLDOWN_TTL_MS : MAX_COOLDOWN_TTL_MS
  return Math.min(resetsAtMs + PROVIDER_RESETS_AT_JITTER_MS, currentNow + maxTtlMs)
}

function clampExplicitTtl(ttlMs: number): number {
  return Math.min(Math.max(Math.round(ttlMs), MIN_EXPLICIT_TTL_MS), MAX_COOLDOWN_TTL_MS)
}

function computeCooldownWindow(params: {
  reasonKind: CooldownReasonKind
  consecutiveHits: number
  resetsAtMs: number | null
  preset?: string
  ttlMs?: number
  currentNow: number
}): {
  expiresAt: number | null
  lastTtlMs: number | null
  resetsAtSource: 'provider' | 'backoff' | 'fixed' | 'manual'
} {
  const { reasonKind, consecutiveHits, resetsAtMs, preset, ttlMs, currentNow } = params

  if (reasonKind === 'auth_or_billing') {
    if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
      const clamped = clampExplicitTtl(ttlMs)
      return { expiresAt: currentNow + clamped, lastTtlMs: clamped, resetsAtSource: 'fixed' }
    }
    return { expiresAt: null, lastTtlMs: null, resetsAtSource: 'fixed' }
  }

  const providerExpiresAt = computeProviderExpiresAt(resetsAtMs, currentNow, reasonKind)
  if (providerExpiresAt !== null) {
    return {
      expiresAt: providerExpiresAt,
      lastTtlMs: providerExpiresAt - currentNow,
      resetsAtSource: 'provider',
    }
  }

  if (reasonKind === 'manual') {
    if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
      const clamped = clampExplicitTtl(ttlMs)
      return { expiresAt: currentNow + clamped, lastTtlMs: clamped, resetsAtSource: 'manual' }
    }
    const presetKey = isNonEmptyString(preset) ? preset.trim().toLowerCase() : '30m'
    if (Object.prototype.hasOwnProperty.call(MANUAL_COOLDOWN_PRESETS_MS, presetKey)) {
      const presetMs = MANUAL_COOLDOWN_PRESETS_MS[presetKey]
      if (presetMs === null) {
        return { expiresAt: null, lastTtlMs: null, resetsAtSource: 'manual' }
      }
      return { expiresAt: currentNow + presetMs, lastTtlMs: presetMs, resetsAtSource: 'manual' }
    }
    const defMs = MANUAL_COOLDOWN_PRESETS_MS['30m'] as number
    return { expiresAt: currentNow + defMs, lastTtlMs: defMs, resetsAtSource: 'manual' }
  }

  if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
    const clamped = clampExplicitTtl(ttlMs)
    return { expiresAt: currentNow + clamped, lastTtlMs: clamped, resetsAtSource: 'fixed' }
  }

  if (reasonKind === 'usage_limit') {
    return {
      expiresAt: currentNow + USAGE_LIMIT_FALLBACK_TTL_MS,
      lastTtlMs: USAGE_LIMIT_FALLBACK_TTL_MS,
      resetsAtSource: 'fixed',
    }
  }

  if (reasonKind === 'rate_limit_429') {
    const ladder = BACKOFF_LADDERS_MS.rate_limit_429
    const idx = Math.min(Math.max(consecutiveHits - 1, 0), ladder.length - 1)
    const windowMs = ladder[idx]
    return { expiresAt: currentNow + windowMs, lastTtlMs: windowMs, resetsAtSource: 'backoff' }
  }

  const fixedMs = FIXED_COOLDOWN_TTL_MS[reasonKind] ?? FIXED_COOLDOWN_TTL_MS.model_unavailable ?? 30 * MINUTE_MS
  return { expiresAt: currentNow + fixedMs, lastTtlMs: fixedMs, resetsAtSource: 'fixed' }
}

function buildSnapshotObject(store: CooldownStoreFile, currentNow: number): CooldownSnapshot {
  const entries = Object.values(store.entries)
    .filter((e) => isEntryActive(e, currentNow))
    .sort((a, b) => {
      if (a.expiresAt === null && b.expiresAt !== null) return 1
      if (a.expiresAt !== null && b.expiresAt === null) return -1
      if (a.expiresAt !== null && b.expiresAt !== null && a.expiresAt !== b.expiresAt) {
        return a.expiresAt - b.expiresAt
      }
      return a.key.localeCompare(b.key)
    })
    .map((e) => ({
      ...e,
      remainingMs: e.expiresAt === null ? null : Math.max(0, e.expiresAt - currentNow),
    }))

  let earliestExpiresAt: number | null = null
  for (const e of entries) {
    if (e.expiresAt !== null && (earliestExpiresAt === null || e.expiresAt < earliestExpiresAt)) {
      earliestExpiresAt = e.expiresAt
    }
  }

  return {
    schemaVersion: COOLDOWN_SCHEMA_VERSION,
    updatedAt: store.updatedAt,
    activeCount: entries.length,
    earliestExpiresAt,
    entries,
  }
}

function isBillingCooldownEntry(entry: StoredCooldownEntry): boolean {
  if (entry.reasonKind !== 'auth_or_billing') return false
  if (entry.evidence?.isBillingExhaustion === true) return true
  if (entry.evidence?.httpStatus === 402) return true
  const fk = String(entry.evidence?.failureKind ?? '').toLowerCase()
  if (
    fk === 'notsignedin' ||
    fk === 'antigravityauthunreachable' ||
    fk === 'authentication_required' ||
    fk === 'authentication_unconfigured' ||
    fk === 'unauthorized'
  ) {
    return false
  }
  return BILLING_EXHAUSTED_RE.test(entry.message)
}

export interface SetCooldownInput extends FailureSignalInput {
  reasonKind?: CooldownReasonKind | string
  scope?: 'agent' | 'model'
  preset?: string
  ttlMs?: number
  dispatchId?: string | null
  orcaSessionId?: string | null
  planId?: string | null
}

export interface SetCooldownResult {
  ok: boolean
  applied: boolean
  deduplicated: boolean
  skippedReason: string | null
  entry: StoredCooldownEntry | null
  activeCooldownCount: number
  error?: string
}

export interface ClearCooldownInput {
  key?: string | null
  agent?: string | null
  model?: string | null
  includeModels?: boolean
  all?: boolean
}

export interface ClearCooldownResult {
  ok: boolean
  clearedKeys: string[]
  remainingCount: number
  error?: string
}

export interface CooldownStore {
  readonly filePath: string
  getSnapshot(): Promise<CooldownSnapshot>
  getEarliestExpiresAt(): Promise<number | null>
  checkHop(hop: { agent?: string; model?: string }): Promise<HopCooldownCheckResult>
  setCooldown(input: SetCooldownInput): Promise<SetCooldownResult>
  clearCooldown(input?: ClearCooldownInput): Promise<ClearCooldownResult>
  recordHealthyCompletion(input: { agent?: string; model?: string | null }): Promise<{ ok: boolean; resetKeys: string[] }>
  reconcileWithCatalog(agentCatalog: OrcaAgentCatalog | null | undefined): Promise<{ healed: string[]; activeCount: number }>
}

export function createCooldownStore(options: { dataDir: string; now?: () => number }): CooldownStore {
  const filePath = getCooldownStorePath(options.dataDir)
  const now = options.now ?? Date.now

  async function readRawFromDisk(): Promise<{ exists: boolean; store: CooldownStoreFile }> {
    try {
      const text = await readTextWithRetry(filePath)
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
      return { exists: true, store: normalizeStoreShape(parsed) }
    } catch {
      return { exists: false, store: createEmptyCooldownStore() }
    }
  }

  async function writeStoreToDisk(store: CooldownStoreFile, currentNow: number): Promise<void> {
    store.updatedAt = currentNow
    await atomicWriteJson(filePath, store, {
      mode: 0o600,
      dirMode: 0o700,
    })
  }

  async function getSnapshot(): Promise<CooldownSnapshot> {
    const currentNow = now()
    const { exists, store } = await readRawFromDisk()
    const { changed } = pruneExpiredCooldowns(store, currentNow)
    if (changed && exists) {
      await enqueueFileTx(filePath, async () => {
        const latest = await readRawFromDisk()
        if (!latest.exists) return
        const pruned = pruneExpiredCooldowns(latest.store, now())
        if (pruned.changed) {
          await writeStoreToDisk(latest.store, now())
        }
      })
    }
    return buildSnapshotObject(store, currentNow)
  }

  async function getEarliestExpiresAt(): Promise<number | null> {
    const snap = await getSnapshot()
    return snap.earliestExpiresAt
  }

  async function checkHop(hop: { agent?: string; model?: string } = {}): Promise<HopCooldownCheckResult> {
    const currentNow = now()
    const { store } = await readRawFromDisk()
    pruneExpiredCooldowns(store, currentNow)
    return checkHopCooldownFromSnapshot(store, hop, currentNow)
  }

  async function setCooldown(input: SetCooldownInput = {}): Promise<SetCooldownResult> {
    const src = input && typeof input === 'object' ? input : {}
    const hasFailureSignal = Boolean(
      isNonEmptyString(src.failureKind) ||
        isNonEmptyString(src.kind) ||
        isNonEmptyString(src.errorCode) ||
        isNonEmptyString(src.stopReason) ||
        src.uncertain === true ||
        src.replayed === true ||
        src.hasLaunchHandle === true ||
        src.hasResidualResources === true ||
        isNonEmptyString(src.workerState) ||
        isNonEmptyString(src.receiptState) ||
        isNonEmptyString(src.livenessVerdict) ||
        isNonEmptyString(src.worktreeCreateOutcome) ||
        isNonEmptyString(src.stageActivity) ||
        isNonEmptyString(src.observationKind),
    )
    const isExplicitManual = src.reasonKind === 'manual' && !hasFailureSignal

    let resolvedAgent: string
    let resolvedScope: 'agent' | 'model'
    let resolvedModel: string | null
    let resolvedKey: string
    let resolvedReasonKind: CooldownReasonKind
    let resolvedSource: 'auto_structured' | 'auto_prelaunch' | 'manual'
    let resolvedMessage: string
    let resolvedResetsAtMs: number | null
    let isBillingExhaustion = false

    if (hasFailureSignal && !isExplicitManual) {
      const classified = classifyFailureForCooldown(src)
      if (!classified.applied || !classified.agent || !classified.scope || !classified.key || !classified.reasonKind) {
        const snap = await getSnapshot()
        return {
          ok: true,
          applied: false,
          deduplicated: false,
          skippedReason: classified.skippedReason,
          entry: null,
          activeCooldownCount: snap.activeCount,
        }
      }
      resolvedAgent = classified.agent
      resolvedScope = classified.scope
      resolvedModel = classified.model
      resolvedKey = classified.key
      resolvedReasonKind = classified.reasonKind
      resolvedSource = src.source === 'auto_prelaunch' ? 'auto_prelaunch' : 'auto_structured'
      resolvedMessage = sanitizeCooldownMessage(src.message || classified.message, classified.reasonKind)
      resolvedResetsAtMs = classified.resetsAtMs
      isBillingExhaustion = classified.isBillingExhaustion
    } else {
      const normAgent = normalizeAgentId(src.agent)
      if (!normAgent) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'invalid_agent',
          error: 'Valid Orca agent id is required for cooldown_set',
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        }
      }
      resolvedAgent = normAgent
      const rawReason = isNonEmptyString(src.reasonKind) ? src.reasonKind.trim().toLowerCase() : 'manual'
      if (!COOLDOWN_REASON_KINDS.includes(rawReason as CooldownReasonKind)) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'invalid_reason_kind',
          error: `Unsupported cooldown reasonKind "${rawReason}"`,
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        }
      }
      resolvedReasonKind = rawReason as CooldownReasonKind
      const normModel = normalizeModelToken(src.model)
      const concreteModel = normModel !== 'auto' ? normModel : null
      const requestedScope = isNonEmptyString(src.scope) ? src.scope.trim().toLowerCase() : null
      if (requestedScope === 'model' && !concreteModel) {
        return {
          ok: false,
          applied: false,
          deduplicated: false,
          skippedReason: 'model_required_for_model_scope',
          error: 'Concrete non-"auto" model is required when scope === "model"',
          entry: null,
          activeCooldownCount: (await getSnapshot()).activeCount,
        }
      }
      resolvedScope =
        requestedScope === 'model' || (!requestedScope && concreteModel !== null && resolvedReasonKind === 'model_unavailable')
          ? 'model'
          : 'agent'
      resolvedModel = resolvedScope === 'model' ? concreteModel : null
      resolvedKey =
        resolvedScope === 'model'
          ? `model:${resolvedAgent}:${resolvedModel}`
          : `agent:${resolvedAgent}`
      resolvedSource =
        src.source === 'auto_structured' || src.source === 'auto_prelaunch' || src.source === 'manual'
          ? src.source
          : resolvedReasonKind === 'manual'
            ? 'manual'
            : 'auto_structured'
      resolvedMessage = sanitizeCooldownMessage(
        src.message || src.detailText,
        resolvedReasonKind === 'manual' ? '手动熔断' : resolvedReasonKind,
      )
      resolvedResetsAtMs = parseResetsAtMs(src.resetsAt)
      isBillingExhaustion =
        resolvedReasonKind === 'auth_or_billing' && BILLING_EXHAUSTED_RE.test(resolvedMessage)
    }

    const dispatchId = isNonEmptyString(src.dispatchId) ? src.dispatchId.trim() : null
    const orcaSessionId = isNonEmptyString(src.orcaSessionId) ? src.orcaSessionId.trim() : null
    const planId = isNonEmptyString(src.planId) ? src.planId.trim() : null
    const httpStatus =
      typeof src.httpStatus === 'number' && Number.isInteger(src.httpStatus) ? src.httpStatus : null
    const failureKind = isNonEmptyString(src.failureKind ?? src.kind ?? src.errorCode)
      ? String(src.failureKind ?? src.kind ?? src.errorCode).trim()
      : undefined

    return enqueueFileTx(filePath, async () => {
      const currentNow = now()
      const { store } = await readRawFromDisk()
      pruneExpiredCooldowns(store, currentNow)

      const existing = store.entries[resolvedKey] ?? null
      const activeExisting = isEntryActive(existing, currentNow) ? existing : null

      // Idempotency Check 1: dispatchId or orcaSessionId dedup
      const dispatchDedupKey = dispatchId ? `dispatch:${dispatchId}` : null
      const sessionDedupKey = orcaSessionId ? `session:${orcaSessionId}` : null
      const matchesDispatch = Boolean(
        dispatchId &&
          ((activeExisting && activeExisting.evidence?.dispatchId === dispatchId) ||
            (dispatchDedupKey && store.recentDedup[dispatchDedupKey]?.key === resolvedKey)),
      )
      const matchesSession = Boolean(
        orcaSessionId &&
          ((activeExisting &&
            activeExisting.evidence?.orcaSessionId === orcaSessionId &&
            currentNow - activeExisting.updatedAt < IDEMPOTENT_DEDUP_WINDOW_MS) ||
            (sessionDedupKey &&
              store.recentDedup[sessionDedupKey]?.key === resolvedKey &&
              currentNow - store.recentDedup[sessionDedupKey].recordedAt < IDEMPOTENT_DEDUP_WINDOW_MS)),
      )

      // Idempotency Check 2: same (key, reasonKind) within 15s window (non-manual)
      const matchesTimeWindow = Boolean(
        resolvedSource !== 'manual' &&
          activeExisting &&
          activeExisting.reasonKind === resolvedReasonKind &&
          currentNow - activeExisting.updatedAt < IDEMPOTENT_DEDUP_WINDOW_MS,
      )

      if (matchesDispatch || matchesSession || matchesTimeWindow) {
        const providerExpiresAt =
          resolvedReasonKind === 'auth_or_billing'
            ? null
            : computeProviderExpiresAt(resolvedResetsAtMs, currentNow, resolvedReasonKind)
        if (activeExisting && providerExpiresAt !== null && providerExpiresAt !== activeExisting.expiresAt) {
          activeExisting.expiresAt = providerExpiresAt
          activeExisting.lastTtlMs = providerExpiresAt - currentNow
          activeExisting.resetsAtSource = 'provider'
          activeExisting.updatedAt = currentNow
          await writeStoreToDisk(store, currentNow)
        }
        return {
          ok: true,
          applied: false,
          deduplicated: true,
          skippedReason: matchesDispatch
            ? 'duplicate_dispatch_id'
            : matchesSession
              ? 'duplicate_session_id'
              : 'duplicate_within_window',
          entry: activeExisting,
          activeCooldownCount: Object.keys(store.entries).length,
        }
      }

      const prevHist = store.backoffHistory[resolvedKey] ?? null
      const consecutiveHits = activeExisting
        ? activeExisting.consecutiveHits + 1
        : prevHist
          ? prevHist.consecutiveHits + 1
          : 1

      const { expiresAt, lastTtlMs, resetsAtSource } = computeCooldownWindow({
        reasonKind: resolvedReasonKind,
        consecutiveHits,
        resetsAtMs: resolvedResetsAtMs,
        preset: src.preset,
        ttlMs: src.ttlMs,
        currentNow,
      })

      const evidence: CooldownEvidence = {
        ...(failureKind ? { failureKind } : {}),
        ...(httpStatus !== null ? { httpStatus } : {}),
        ...(dispatchId ? { dispatchId } : {}),
        ...(orcaSessionId ? { orcaSessionId } : {}),
        ...(planId ? { planId } : {}),
        ...(isBillingExhaustion ? { isBillingExhaustion: true } : {}),
      }

      const entry: StoredCooldownEntry = {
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
        remainingMs: expiresAt === null ? null : Math.max(0, expiresAt - currentNow),
        resetsAtSource,
        consecutiveHits,
        lastTtlMs,
        ...(Object.keys(evidence).length > 0 ? { evidence } : {}),
      }

      store.entries[resolvedKey] = entry
      delete store.backoffHistory[resolvedKey]
      if (dispatchDedupKey) {
        store.recentDedup[dispatchDedupKey] = { key: resolvedKey, recordedAt: currentNow }
      }
      if (sessionDedupKey) {
        store.recentDedup[sessionDedupKey] = { key: resolvedKey, recordedAt: currentNow }
      }

      await writeStoreToDisk(store, currentNow)

      return {
        ok: true,
        applied: true,
        deduplicated: false,
        skippedReason: null,
        entry,
        activeCooldownCount: Object.keys(store.entries).length,
      }
    })
  }

  async function clearCooldown(input: ClearCooldownInput = {}): Promise<ClearCooldownResult> {
    const { key = null, agent = null, model = null, includeModels = false, all = false } = input
    return enqueueFileTx(filePath, async () => {
      const currentNow = now()
      const { exists, store } = await readRawFromDisk()
      pruneExpiredCooldowns(store, currentNow)

      const clearedKeys: string[] = []

      if (all === true) {
        for (const k of Object.keys(store.entries)) {
          clearedKeys.push(k)
          delete store.entries[k]
        }
        store.backoffHistory = {}
      } else if (isNonEmptyString(key)) {
        const cleanKey = key.trim()
        if (store.entries[cleanKey]) {
          clearedKeys.push(cleanKey)
          delete store.entries[cleanKey]
        }
        delete store.backoffHistory[cleanKey]
        if (includeModels && cleanKey.startsWith('agent:')) {
          const targetAgent = cleanKey.slice('agent:'.length)
          const prefix = `model:${targetAgent}:`
          for (const k of Object.keys(store.entries)) {
            if (k.startsWith(prefix)) {
              clearedKeys.push(k)
              delete store.entries[k]
            }
          }
          for (const k of Object.keys(store.backoffHistory)) {
            if (k.startsWith(prefix)) delete store.backoffHistory[k]
          }
        }
      } else {
        const normAgent = normalizeAgentId(agent)
        if (!normAgent) {
          return {
            ok: false,
            error: 'cooldown_clear requires key, agent, or all: true',
            clearedKeys: [],
            remainingCount: Object.keys(store.entries).length,
          }
        }
        const normModel = normalizeModelToken(model)
        const concreteModel = normModel !== 'auto' ? normModel : null
        if (concreteModel) {
          const mKey = `model:${normAgent}:${concreteModel}`
          if (store.entries[mKey]) {
            clearedKeys.push(mKey)
            delete store.entries[mKey]
          }
          delete store.backoffHistory[mKey]
        } else {
          const aKey = `agent:${normAgent}`
          if (store.entries[aKey]) {
            clearedKeys.push(aKey)
            delete store.entries[aKey]
          }
          delete store.backoffHistory[aKey]
          if (includeModels) {
            const prefix = `model:${normAgent}:`
            for (const k of Object.keys(store.entries)) {
              if (k.startsWith(prefix)) {
                clearedKeys.push(k)
                delete store.entries[k]
              }
            }
            for (const k of Object.keys(store.backoffHistory)) {
              if (k.startsWith(prefix)) delete store.backoffHistory[k]
            }
          }
        }
      }

      if (exists && (clearedKeys.length > 0 || all === true)) {
        await writeStoreToDisk(store, currentNow)
      }

      return {
        ok: true,
        clearedKeys,
        remainingCount: Object.keys(store.entries).length,
      }
    })
  }

  async function recordHealthyCompletion(input: {
    agent?: string
    model?: string | null
  }): Promise<{ ok: boolean; resetKeys: string[] }> {
    const normAgent = normalizeAgentId(input.agent)
    if (!normAgent) return { ok: false, resetKeys: [] }
    const normModel = normalizeModelToken(input.model)
    const concreteModel = normModel !== 'auto' ? normModel : null

    return enqueueFileTx(filePath, async () => {
      const { exists, store } = await readRawFromDisk()
      if (!exists) return { ok: true, resetKeys: [] }

      const resetKeys: string[] = []
      const aKey = `agent:${normAgent}`
      if (store.backoffHistory[aKey]) {
        delete store.backoffHistory[aKey]
        resetKeys.push(aKey)
      }
      if (concreteModel) {
        const mKey = `model:${normAgent}:${concreteModel}`
        if (store.backoffHistory[mKey]) {
          delete store.backoffHistory[mKey]
          resetKeys.push(mKey)
        }
      }
      if (resetKeys.length > 0) {
        await writeStoreToDisk(store, now())
      }
      return { ok: true, resetKeys }
    })
  }

  async function reconcileWithCatalog(
    agentCatalog: OrcaAgentCatalog | null | undefined,
  ): Promise<{ healed: string[]; activeCount: number }> {
    const agents = Array.isArray(agentCatalog?.agents) ? agentCatalog.agents : []
    const availableAgents = new Set(
      agents
        .filter((a) => a && a.available === true)
        .map((a) => normalizeAgentId(a.id))
        .filter((id): id is string => id !== null),
    )
    if (availableAgents.size === 0) {
      const snap = await getSnapshot()
      return { healed: [], activeCount: snap.activeCount }
    }

    return enqueueFileTx(filePath, async () => {
      const currentNow = now()
      const { exists, store } = await readRawFromDisk()
      if (!exists) return { healed: [], activeCount: 0 }

      const { changed: prunedChanged } = pruneExpiredCooldowns(store, currentNow)
      const healed: string[] = []

      for (const [k, entry] of Object.entries(store.entries)) {
        if (!availableAgents.has(entry.agent)) continue
        if (entry.source === 'manual' || entry.reasonKind === 'manual') continue

        const canHeal =
          entry.reasonKind === 'cli_missing' ||
          (entry.reasonKind === 'auth_or_billing' && !isBillingCooldownEntry(entry))
        if (!canHeal) continue

        healed.push(k)
        delete store.entries[k]
        delete store.backoffHistory[k]
      }

      if (prunedChanged || healed.length > 0) {
        await writeStoreToDisk(store, currentNow)
      }

      return {
        healed,
        activeCount: Object.keys(store.entries).length,
      }
    })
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
  }
}
