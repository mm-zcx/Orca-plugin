/**
 * Pure Cross-Workspace Local Concurrency Tracker & Same-Wave Quota Deduction / Spillover Engine
 * (ADR-0006 §3, ADR-0009 §3.1 Stage 4).
 *
 * Strictly ZERO `node:child_process` imports — accepts injected CLI runner or pre-collected
 * concurrency snapshot from `src/orca-compat/` (or test stubs).
 */
import type {
  AgentConcurrencyStats,
  CandidateHopStatus,
  ConcurrencyReport,
  FlowDeckConfigV1,
  HopSkipReason,
  OrcaAgentCatalog,
  OverflowPolicy,
  RoutingDecision,
  TrackId,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { normalizeFlowDeckConfigV1 } from './config-store.ts'
import {
  checkHopCooldownFromSnapshot,
  type CooldownSnapshotLike,
  type HopCooldownCheckResult,
} from './cooldown-store.ts'
import {
  compileFallbackChain,
  normalizeOrcaAgent,
  normalizeTrack,
  type CompiledFallbackChain,
  type CompiledFallbackHop,
} from './fallback-router.ts'

export const DEFAULT_CONCURRENCY_CACHE_TTL_MS = 2_000
export const DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS = 8_000
const MAX_WORKER_LIST_PAGES = 20

export const TRACK_PRIORITY: Readonly<Record<TrackId, number>> = Object.freeze({
  deep: 0,
  balanced: 1,
  execution: 2,
})

const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/

export type ConcurrencyCliRunner = (
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<unknown>

export interface RawConcurrencySnapshot {
  probedAt: number
  workingByAgent: Record<string, number>
  startingByAgent: Record<string, number>
  waitingByAgent: Record<string, number>
  omittedHostIds: string[]
  sourceErrors: Array<{ source: string; error: string }>
}

export interface ConcurrencyTracker {
  readonly ttlMs: number
  getRawSnapshot(opts?: { forceRefresh?: boolean }): Promise<RawConcurrencySnapshot>
  getSnapshot(opts?: { forceRefresh?: boolean; config?: FlowDeckConfigV1 | null }): Promise<ConcurrencyReport>
  invalidate(): void
  peek(config?: FlowDeckConfigV1 | null): ConcurrencyReport | null
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function safeJsonParse(raw: unknown): unknown {
  if (typeof raw !== 'string') return isPlainObject(raw) || Array.isArray(raw) ? raw : null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function isLocalHostId(hostId: unknown): boolean {
  if (!isNonEmptyString(hostId)) return true
  return hostId.trim().toLowerCase() === 'local'
}

function extractSessionIdFromPaneKey(paneKey: unknown): string | null {
  if (!isNonEmptyString(paneKey)) return null
  const match = STRUCTURED_PANE_KEY_RE.exec(paneKey.trim())
  return match ? match[1] : null
}

function extractEndpointStructuredSessionId(row: Record<string, unknown>): string | null {
  const resource = isPlainObject(row.resource) ? row.resource : null
  const inc = resource?.endpointIncarnation ?? row.endpointIncarnation ?? ''
  if (isNonEmptyString(inc) && inc.trim().startsWith('structured:')) {
    const sid = inc.trim().slice('structured:'.length).trim()
    if (sid) return sid
  }
  const direct = row.orcaSessionId ?? row.sessionId ?? resource?.orcaSessionId ?? ''
  return isNonEmptyString(direct) ? direct.trim() : null
}

function incrementMap(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1
}

async function invokeCliJson(
  args: string[],
  execCliImpl: ConcurrencyCliRunner | null | undefined,
  timeoutMs: number,
): Promise<{ ok: boolean; data: unknown; error?: string }> {
  if (!execCliImpl) {
    return { ok: false, data: null, error: 'no_cli_runner_injected' }
  }
  try {
    const res = await execCliImpl(args, { timeoutMs })
    if (isPlainObject(res) && !('stdout' in res)) {
      return { ok: true, data: res }
    }
    const stdout = typeof res === 'string' ? res : isPlainObject(res) ? String(res.stdout ?? '') : ''
    return { ok: true, data: safeJsonParse(stdout) }
  } catch (err) {
    const errObj = err as { stdout?: string; stderr?: string; message?: string }
    const combined = `${errObj?.stdout ?? ''}\n${errObj?.stderr ?? ''}`.trim()
    const parsed = safeJsonParse(combined)
    const parsedErr = isPlainObject(parsed) && isPlainObject(parsed.error) ? parsed.error.message : null
    return {
      ok: false,
      data: parsed,
      error: isNonEmptyString(parsedErr) ? parsedErr : errObj?.message ?? String(err),
    }
  }
}

function extractAgentListPayload(data: unknown): { rows: unknown[]; omittedHostIds: string[] } {
  const root = isPlainObject(data) ? data : {}
  const result = isPlainObject(root.result) ? root.result : root
  const rows = Array.isArray(result.agents)
    ? result.agents
    : Array.isArray(result.items)
      ? result.items
      : Array.isArray(root.agents)
        ? root.agents
        : Array.isArray(data)
          ? data
          : []

  const resultScope = isPlainObject(result.hostScope) ? result.hostScope : null
  const rootScope = isPlainObject(root.hostScope) ? root.hostScope : null
  const rawOmitted = resultScope?.omittedHostIds ?? rootScope?.omittedHostIds ?? []
  const omittedHostIds = Array.isArray(rawOmitted)
    ? [...new Set(rawOmitted.filter(isNonEmptyString).map((s) => s.trim()))]
    : []

  return { rows, omittedHostIds }
}

function extractWorkerListPage(data: unknown): { rows: unknown[]; nextCursor: string | null } {
  const root = isPlainObject(data) ? data : {}
  const result = isPlainObject(root.result) ? root.result : root
  const rows = Array.isArray(result.workers)
    ? result.workers
    : Array.isArray(result.items)
      ? result.items
      : Array.isArray(root.workers)
        ? root.workers
        : Array.isArray(data)
          ? data
          : []
  const nextCursor = isNonEmptyString(result.nextCursor)
    ? result.nextCursor.trim()
    : isNonEmptyString(root.nextCursor)
      ? root.nextCursor.trim()
      : null
  return { rows, nextCursor }
}

/**
 * Collect a raw cross-workspace local active concurrency snapshot via injected CLI runner
 * (zero `node:child_process`, zero WSL wakeup).
 */
export async function collectConcurrencySnapshot(options: {
  execCliImpl?: ConcurrencyCliRunner | null
  timeoutMs?: number
  now?: () => number
} = {}): Promise<RawConcurrencySnapshot> {
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS
  const probedAt = now()
  const workingByAgent: Record<string, number> = {}
  const startingByAgent: Record<string, number> = {}
  const waitingByAgent: Record<string, number> = {}
  const knownPaneKeys = new Set<string>()
  const knownSessionIds = new Set<string>()
  const sourceErrors: Array<{ source: string; error: string }> = []
  let omittedHostIds: string[] = []

  // 1. Primary Source: `orca agent list --json`
  const agentListRes = await invokeCliJson(['agent', 'list', '--json'], options.execCliImpl, timeoutMs)
  if (agentListRes.ok && agentListRes.data) {
    const { rows, omittedHostIds: omitted } = extractAgentListPayload(agentListRes.data)
    omittedHostIds = omitted
    const seenPrimaryPaneKeys = new Set<string>()

    for (const rawRow of rows) {
      if (!isPlainObject(rawRow)) continue
      if (!isLocalHostId(rawRow.hostId)) continue

      const paneKey = isNonEmptyString(rawRow.paneKey) ? rawRow.paneKey.trim() : ''
      if (paneKey) {
        if (seenPrimaryPaneKeys.has(paneKey)) continue
        seenPrimaryPaneKeys.add(paneKey)
        knownPaneKeys.add(paneKey)
        const sidFromPane = extractSessionIdFromPaneKey(paneKey)
        if (sidFromPane) knownSessionIds.add(sidFromPane)
      }

      const directSid = rawRow.orcaSessionId ?? rawRow.sessionId ?? ''
      if (isNonEmptyString(directSid)) {
        knownSessionIds.add(directSid.trim())
      }

      const provider = isPlainObject(rawRow.provider) ? rawRow.provider : null
      const agent = normalizeOrcaAgent(rawRow.agent ?? rawRow.agentId ?? provider?.id)
      if (!agent) continue

      const state = isNonEmptyString(rawRow.state ?? rawRow.status)
        ? String(rawRow.state ?? rawRow.status).trim().toLowerCase()
        : ''
      if (state === 'working') {
        incrementMap(workingByAgent, agent)
      } else if (state === 'waiting' || state === 'blocked') {
        incrementMap(waitingByAgent, agent)
      }
      // `done` (including 2-minute autoReleaseAt grace) is strictly excluded.
    }
  } else {
    sourceErrors.push({
      source: 'agent_list',
      error: agentListRes.error ?? 'agent list probe failed',
    })
  }

  // 2. Blind-Spot Patch (`starting` window): paginated `worker-list --terminal-state active --json --full`
  const seenDispatchIds = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null

  for (let page = 0; page < MAX_WORKER_LIST_PAGES; page += 1) {
    const args = ['orchestration', 'worker-list', '--terminal-state', 'active', '--json', '--full']
    if (cursor) args.push('--cursor', cursor)

    const workerListRes = await invokeCliJson(args, options.execCliImpl, timeoutMs)
    if (!workerListRes.ok || !workerListRes.data) {
      sourceErrors.push({
        source: 'worker_list',
        error: workerListRes.error ?? 'worker-list probe failed',
      })
      break
    }

    const { rows, nextCursor } = extractWorkerListPage(workerListRes.data)
    for (const rawRow of rows) {
      if (!isPlainObject(rawRow)) continue
      const envObj = isPlainObject(rawRow.environment) ? rawRow.environment : null
      const resObj = isPlainObject(rawRow.resource) ? rawRow.resource : null
      const hostId = rawRow.hostId ?? envObj?.hostId ?? resObj?.hostId ?? null
      if (!isLocalHostId(hostId)) continue

      const dispatchId = isNonEmptyString(rawRow.dispatchId ?? rawRow.id)
        ? String(rawRow.dispatchId ?? rawRow.id).trim()
        : null
      if (dispatchId) {
        if (seenDispatchIds.has(dispatchId)) continue
        seenDispatchIds.add(dispatchId)
      }

      const workerState = isNonEmptyString(rawRow.workerState ?? rawRow.state)
        ? String(rawRow.workerState ?? rawRow.state).trim().toLowerCase()
        : ''
      const proj = isPlainObject(rawRow.projection) ? rawRow.projection : null
      const liveness = isPlainObject(proj?.liveness) ? proj.liveness : null
      const stage = isPlainObject(proj?.stage) ? proj.stage : null
      const isLiveWorking = liveness?.verdict === 'live' && stage?.activity === 'working'
      if (workerState !== 'starting' && !isLiveWorking) continue

      const projProv = isPlainObject(proj?.provider) ? proj.provider : null
      const startOpts = isPlainObject(rawRow.startOptions) ? rawRow.startOptions : null
      const prov = isPlainObject(rawRow.provider) ? rawRow.provider : null
      const agent = normalizeOrcaAgent(projProv?.id ?? startOpts?.agent ?? rawRow.agent ?? prov?.id)
      if (!agent) continue

      const structuredSid = extractEndpointStructuredSessionId(rawRow)
      if (structuredSid) {
        if (knownSessionIds.has(structuredSid)) continue
        const panePrefix = `structured-agent-session-${structuredSid}:`
        let matched = false
        for (const pk of knownPaneKeys) {
          if (pk.startsWith(panePrefix)) {
            matched = true
            break
          }
        }
        if (matched) continue
        knownSessionIds.add(structuredSid)
      }

      const workerPaneKey = isNonEmptyString(resObj?.paneKey ?? rawRow.paneKey)
        ? String(resObj?.paneKey ?? rawRow.paneKey).trim()
        : ''
      if (workerPaneKey) {
        if (knownPaneKeys.has(workerPaneKey)) continue
        knownPaneKeys.add(workerPaneKey)
      }

      incrementMap(startingByAgent, agent)
    }

    if (!nextCursor || seenCursors.has(nextCursor)) break
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return {
    probedAt,
    workingByAgent,
    startingByAgent,
    waitingByAgent,
    omittedHostIds,
    sourceErrors,
  }
}

export function buildConcurrencyReport(
  rawSnapshot: Partial<RawConcurrencySnapshot> | null | undefined,
  config?: FlowDeckConfigV1 | null,
): ConcurrencyReport {
  const cfg = normalizeFlowDeckConfigV1(config)
  const snap = rawSnapshot ?? {}
  const workingByAgent = snap.workingByAgent ?? {}
  const startingByAgent = snap.startingByAgent ?? {}
  const waitingByAgent = snap.waitingByAgent ?? {}
  const countWaitingAsActive = cfg.routing.concurrency.countWaitingAsActive
  const policies = cfg.routing.agentPolicies

  const allAgents = new Set<string>([
    ...Object.keys(workingByAgent),
    ...Object.keys(startingByAgent),
    ...Object.keys(waitingByAgent),
    ...Object.keys(policies)
      .map((k) => normalizeOrcaAgent(k))
      .filter((k): k is string => k !== null),
  ])

  const byAgent: Record<string, AgentConcurrencyStats> = {}
  for (const agent of [...allAgents].sort()) {
    const working = Number(workingByAgent[agent] ?? 0)
    const starting = Number(startingByAgent[agent] ?? 0)
    const waiting = Number(waitingByAgent[agent] ?? 0)
    const active = working + starting + (countWaitingAsActive ? waiting : 0)
    const rawCap = policies[agent]?.maxConcurrent
    const cap = typeof rawCap === 'number' && Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : null
    const remaining = cap === null ? null : Math.max(0, cap - active)
    byAgent[agent] = { working, starting, waiting, active, cap, remaining }
  }

  return {
    probedAt: typeof snap.probedAt === 'number' && Number.isFinite(snap.probedAt) ? snap.probedAt : Date.now(),
    countWaitingAsActive,
    byAgent,
    omittedHostIds: Array.isArray(snap.omittedHostIds) ? [...snap.omittedHostIds] : [],
    sourceErrors: Array.isArray(snap.sourceErrors) ? [...snap.sourceErrors] : [],
  }
}

export function createConcurrencyTracker(options: {
  ttlMs?: number
  execCliImpl?: ConcurrencyCliRunner | null
  timeoutMs?: number
  now?: () => number
} = {}): ConcurrencyTracker {
  const now = options.now ?? Date.now
  const effectiveTtlMs = Math.min(
    Math.max(
      0,
      typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs)
        ? options.ttlMs
        : DEFAULT_CONCURRENCY_CACHE_TTL_MS,
    ),
    DEFAULT_CONCURRENCY_CACHE_TTL_MS,
  )

  let cachedRaw: RawConcurrencySnapshot | null = null
  let inFlight: Promise<RawConcurrencySnapshot> | null = null

  async function getRawSnapshot(opts: { forceRefresh?: boolean } = {}): Promise<RawConcurrencySnapshot> {
    const currentNow = now()
    if (!opts.forceRefresh && cachedRaw && currentNow - cachedRaw.probedAt < effectiveTtlMs) {
      return cachedRaw
    }
    if (inFlight) return inFlight

    inFlight = collectConcurrencySnapshot({
      execCliImpl: options.execCliImpl,
      timeoutMs: options.timeoutMs ?? DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS,
      now,
    })
      .then((res) => {
        cachedRaw = res
        return res
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  async function getSnapshot(opts: { forceRefresh?: boolean; config?: FlowDeckConfigV1 | null } = {}): Promise<ConcurrencyReport> {
    const raw = await getRawSnapshot({ forceRefresh: opts.forceRefresh })
    return buildConcurrencyReport(raw, opts.config)
  }

  function invalidate(): void {
    cachedRaw = null
  }

  function peek(config?: FlowDeckConfigV1 | null): ConcurrencyReport | null {
    if (!cachedRaw) return null
    return buildConcurrencyReport(cachedRaw, config)
  }

  return {
    ttlMs: effectiveTtlMs,
    getRawSnapshot,
    getSnapshot,
    invalidate,
    peek,
  }
}

export type ConcurrencySnapshotInput = ConcurrencyReport | RawConcurrencySnapshot | null | undefined

function getLiveActiveByAgent(
  concurrencySnapshot: ConcurrencySnapshotInput,
  countWaitingAsActive: boolean,
): Record<string, number> {
  const out: Record<string, number> = {}
  if (!concurrencySnapshot || typeof concurrencySnapshot !== 'object') return out

  if ('byAgent' in concurrencySnapshot && isPlainObject(concurrencySnapshot.byAgent)) {
    for (const [rawAgent, stats] of Object.entries(concurrencySnapshot.byAgent)) {
      const agent = normalizeOrcaAgent(rawAgent)
      if (!agent || !stats) continue
      const w = Number(stats.working ?? 0)
      const s = Number(stats.starting ?? 0)
      const wait = Number(stats.waiting ?? 0)
      out[agent] = w + s + (countWaitingAsActive ? wait : 0)
    }
    return out
  }

  const raw = concurrencySnapshot as RawConcurrencySnapshot
  const working = raw.workingByAgent ?? {}
  const starting = raw.startingByAgent ?? {}
  const waiting = raw.waitingByAgent ?? {}
  const agents = new Set([...Object.keys(working), ...Object.keys(starting), ...Object.keys(waiting)])
  for (const rawAgent of agents) {
    const agent = normalizeOrcaAgent(rawAgent)
    if (!agent) continue
    out[agent] =
      Number(working[rawAgent] ?? 0) +
      Number(starting[rawAgent] ?? 0) +
      (countWaitingAsActive ? Number(waiting[rawAgent] ?? 0) : 0)
  }
  return out
}

function getAgentCap(config: FlowDeckConfigV1, agent: string): number | null {
  const rawCap = config.routing.agentPolicies[agent]?.maxConcurrent
  return typeof rawCap === 'number' && Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : null
}

function resolveOverflowPolicy(config: FlowDeckConfigV1, primaryAgent: string): OverflowPolicy {
  const perAgent = config.routing.agentPolicies[primaryAgent]?.overflowPolicy
  if (perAgent === 'spillover' || perAgent === 'serial') return perAgent
  return config.routing.concurrency.overflowPolicy
}

export function formatRemainingDuration(remainingMs: number | null): string {
  if (remainingMs === null || !Number.isFinite(remainingMs)) return '手动恢复前'
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000))
  if (totalSec < 60) return `剩余 ${totalSec}s`
  const mins = Math.ceil(totalSec / 60)
  if (mins < 60) return `剩余 ${mins}m`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `剩余 ${hrs}h${remMins}m` : `剩余 ${hrs}h`
}

interface HopEval {
  hop: CompiledFallbackHop
  status: CandidateHopStatus['status']
  cooldown: HopCooldownCheckResult | null
  cap: number | null
  usedAtCheck: number
}

function buildSkipReasonRecord(hopEval: HopEval): HopSkipReason {
  const hop = hopEval.hop
  let detail = ''
  if (hopEval.status === 'unavailable') {
    detail = hop.availabilityWarning || `Agent "${hop.agent}" 当前不可用`
  } else if (hopEval.status === 'cooled_agent') {
    detail = `agent:${hop.agent} 冷却中（${formatRemainingDuration(hopEval.cooldown?.remainingMs ?? null)}）`
  } else if (hopEval.status === 'cooled_model') {
    detail = `model:${hop.agent}:${hop.model} 冷却中（${formatRemainingDuration(hopEval.cooldown?.remainingMs ?? null)}）`
  } else if (hopEval.status === 'cap_full') {
    detail = `${hop.agent} 并发已满 (${hopEval.usedAtCheck}/${hopEval.cap})`
  }
  return {
    hopIndex: hop.hopIndex,
    agent: hop.agent,
    model: hop.model,
    effort: hop.effort,
    reason: hopEval.status === 'eligible' ? 'cap_full' : hopEval.status,
    detail,
    ...(hopEval.cooldown ? { cooldownRemainingMs: hopEval.cooldown.remainingMs } : {}),
  }
}

export interface WaveTaskAllocationInput {
  id?: string
  planTaskId?: string
  inputIndex?: number
  track?: TrackId | null
  roleKey?: string | null
  roleSlug?: string | null
  division?: string | null
  agentOverride?: string | null
  modelOverride?: string | null
  effortOverride?: string | null
  workspaceIsolation?: WorkspaceIsolation | null
  executionPath?: 'worker-start' | 'quick-dispatch'
  createsWorktree?: boolean
  hostKind?: string
  compiledChain?: CompiledFallbackChain
}

export interface ConcurrencySerializationEdge {
  fromTaskId: string
  toTaskId: string
  agent: string
  waveIndex: number
  reason: 'serialized_policy' | 'serialized_all_full'
}

export interface TaskAllocationDecision {
  taskId: string
  waveIndex: number
  track: TrackId
  hostKind: string
  routingDecision: RoutingDecision
  selectedHopIndex: number
  selectedHop: CompiledFallbackHop
  plannedPrimary: { agent: string; model: string; effort: string }
  compiledChain: CompiledFallbackChain
  skipReasons: HopSkipReason[]
  hopStatuses: CandidateHopStatus[]
  fallbackCandidates: Array<{
    hopIndex: number
    sourceLayer: CompiledFallbackHop['sourceLayer']
    agent: string
    model: string
    effort: string
    statusAtPlanTime: CandidateHopStatus['status']
    statusNote: string | null
  }>
  concurrencyDeduction: {
    waveIndex: number
    agent: string
    activeAtPlanTime: number
    waveReservedBefore: number
    cap: number | null
    remainingAfter: number | null
    serializedAfterTaskId?: string
    remoteConcurrencyUncounted?: boolean
  }
  degradedAllCooled: { earliestExpiresAt: number | null; remainingMs: number | null } | null
  warning: string | null
}

export interface WaveAllocationSummary {
  totalTasks: number
  primaryCount: number
  spilloverCount: number
  failoverCount: number
  serializedCount: number
  degradedAllCooledCount: number
  unavailableAllCount: number
}

export interface WaveAllocationResult {
  decisionsByTaskId: Record<string, TaskAllocationDecision>
  orderedAllocations: TaskAllocationDecision[]
  concurrencySerializationEdges: ConcurrencySerializationEdge[]
  summary: WaveAllocationSummary
}

/**
 * Same-wave quota deduction & concurrency spillover engine (ADR-0006 §3.3, ADR-0009 §3.1 Stage 4).
 *
 * Within each topological wave:
 * 1. Sort tasks deterministically by `deep > balanced > execution`, then `inputIndex ASC`.
 * 2. Wave 0 initializes `usedInWave` from live local active concurrency (`working + starting [+ waiting]`);
 *    Wave `k > 0` initializes `usedInWave` to `0`.
 * 3. Evaluates up to 4 hops against availability, dual-granularity cooldown, and cap:
 *    `primary` | `spilled_over` | `failover_prelaunch` | `serialized_policy` |
 *    `serialized_all_full` | `degraded_all_cooled` | `unavailable_all`.
 */
export function allocateWaveConcurrencyAndFailover(options: {
  waves: WaveTaskAllocationInput[][]
  config?: FlowDeckConfigV1 | null
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  isMultiTicketOrchestration?: boolean
  agentCatalog?: OrcaAgentCatalog | null
  concurrencySnapshot?: ConcurrencySnapshotInput
  cooldownSnapshot?: CooldownSnapshotLike
  now?: number
  executionPath?: 'worker-start' | 'quick-dispatch'
}): WaveAllocationResult {
  const cfg = normalizeFlowDeckConfigV1(options.config)
  const currentNow = options.now ?? Date.now()
  const executionPath = options.executionPath ?? 'worker-start'
  const countWaitingAsActive = cfg.routing.concurrency.countWaitingAsActive
  const liveActiveByAgent = getLiveActiveByAgent(options.concurrencySnapshot, countWaitingAsActive)

  const decisionsByTaskId: Record<string, TaskAllocationDecision> = {}
  const orderedAllocations: TaskAllocationDecision[] = []
  const concurrencySerializationEdges: ConcurrencySerializationEdge[] = []

  const summary: WaveAllocationSummary = {
    totalTasks: 0,
    primaryCount: 0,
    spilloverCount: 0,
    failoverCount: 0,
    serializedCount: 0,
    degradedAllCooledCount: 0,
    unavailableAllCount: 0,
  }

  for (let waveIndex = 0; waveIndex < options.waves.length; waveIndex += 1) {
    const rawWave = options.waves[waveIndex] ?? []

    const prepared = rawWave.map((task, idx) => {
      const taskId = String(task.planTaskId ?? task.id ?? `w${waveIndex}_t${idx}`)
      const inputIndex =
        typeof task.inputIndex === 'number' && Number.isInteger(task.inputIndex) ? task.inputIndex : idx
      const compiledChain =
        task.compiledChain ??
        compileFallbackChain({
          track: task.track,
          roleKey: task.roleKey,
          roleSlug: task.roleSlug,
          division: task.division,
          agentOverride: task.agentOverride,
          modelOverride: task.modelOverride,
          effortOverride: task.effortOverride,
          workspaceIsolationOverride: task.workspaceIsolation,
          executionPath: task.executionPath ?? executionPath,
          createsWorktree: task.createsWorktree,
          taskId,
          config: cfg,
          workspacePreset: options.workspacePreset,
          isMultiTicketOrchestration: options.isMultiTicketOrchestration,
          agentCatalog: options.agentCatalog,
        })
      const resolvedTrack = normalizeTrack(task.track) ?? compiledChain.track
      const hostKind = isNonEmptyString(task.hostKind) ? task.hostKind.trim().toLowerCase() : 'local'
      return { task, taskId, inputIndex, track: resolvedTrack, hostKind, compiledChain }
    })

    // Step 1: Deterministic intra-wave priority: deep > balanced > execution, then inputIndex ASC
    prepared.sort((a, b) => {
      const pa = TRACK_PRIORITY[a.track]
      const pb = TRACK_PRIORITY[b.track]
      if (pa !== pb) return pa - pb
      return a.inputIndex - b.inputIndex
    })

    // Step 2: Wave quota ledger
    const usedInWave: Record<string, number> = waveIndex === 0 ? { ...liveActiveByAgent } : {}
    const waveReservedByAgent: Record<string, number> = {}
    const lastSerialTaskByAgent: Record<string, string> = {}

    // Step 3: Allocate each task
    for (const item of prepared) {
      summary.totalTasks += 1
      const { taskId, compiledChain, hostKind } = item
      const isLocalHost = hostKind === 'local'
      const hops = compiledChain.hops
      const h0 = hops[0]

      const hopEvals: HopEval[] = hops.map((hop) => {
        if (!hop.available || hop.eligibility === 'skipped_unavailable') {
          return {
            hop,
            status: 'unavailable',
            cooldown: null,
            cap: getAgentCap(cfg, hop.agent),
            usedAtCheck: usedInWave[hop.agent] ?? 0,
          }
        }

        const cd = checkHopCooldownFromSnapshot(
          options.cooldownSnapshot,
          { agent: hop.agent, model: hop.model },
          currentNow,
        )
        if (cd.cooled) {
          return {
            hop,
            status: cd.status === 'cooled_model' ? 'cooled_model' : 'cooled_agent',
            cooldown: cd,
            cap: getAgentCap(cfg, hop.agent),
            usedAtCheck: usedInWave[hop.agent] ?? 0,
          }
        }

        const cap = isLocalHost ? getAgentCap(cfg, hop.agent) : null
        const used = usedInWave[hop.agent] ?? 0
        if (cap !== null && used >= cap) {
          return {
            hop,
            status: 'cap_full',
            cooldown: null,
            cap,
            usedAtCheck: used,
          }
        }

        return {
          hop,
          status: 'eligible',
          cooldown: null,
          cap,
          usedAtCheck: used,
        }
      })

      const primaryEval = hopEvals[0]
      const policy = resolveOverflowPolicy(cfg, h0.agent)

      let selectedEval = primaryEval
      let routingDecision: RoutingDecision = 'primary'
      let skipReasons: HopSkipReason[] = []
      let serializedAfterTaskId: string | undefined
      let degradedAllCooled: { earliestExpiresAt: number | null; remainingMs: number | null } | null = null
      let warning: string | null = null
      let consumedSlot = false

      if (primaryEval.status === 'eligible') {
        selectedEval = primaryEval
        routingDecision = 'primary'
        consumedSlot = true
        summary.primaryCount += 1
      } else if (primaryEval.status === 'cap_full' && policy === 'serial') {
        selectedEval = primaryEval
        routingDecision = 'serialized_policy'
        const prevTaskId = lastSerialTaskByAgent[h0.agent]
        if (prevTaskId) {
          serializedAfterTaskId = prevTaskId
          concurrencySerializationEdges.push({
            fromTaskId: prevTaskId,
            toTaskId: taskId,
            agent: h0.agent,
            waveIndex,
            reason: 'serialized_policy',
          })
        }
        lastSerialTaskByAgent[h0.agent] = taskId
        summary.serializedCount += 1
      } else {
        const firstEligibleBackup = hopEvals.slice(1).find((e) => e.status === 'eligible') ?? null
        if (firstEligibleBackup) {
          selectedEval = firstEligibleBackup
          routingDecision = primaryEval.status === 'cap_full' ? 'spilled_over' : 'failover_prelaunch'
          skipReasons = hopEvals.slice(0, firstEligibleBackup.hop.hopIndex).map(buildSkipReasonRecord)
          consumedSlot = true
          if (routingDecision === 'spilled_over') summary.spilloverCount += 1
          else summary.failoverCount += 1
        } else {
          const firstCapFull = hopEvals.find((e) => e.status === 'cap_full') ?? null
          const cooledHops = hopEvals.filter(
            (e) => e.status === 'cooled_agent' || e.status === 'cooled_model',
          )

          if (firstCapFull) {
            selectedEval = firstCapFull
            routingDecision = 'serialized_all_full'
            skipReasons = hopEvals
              .filter((e) => e.hop.hopIndex !== firstCapFull.hop.hopIndex)
              .map(buildSkipReasonRecord)
            const prevTaskId = lastSerialTaskByAgent[firstCapFull.hop.agent]
            if (prevTaskId) {
              serializedAfterTaskId = prevTaskId
              concurrencySerializationEdges.push({
                fromTaskId: prevTaskId,
                toTaskId: taskId,
                agent: firstCapFull.hop.agent,
                waveIndex,
                reason: 'serialized_all_full',
              })
            }
            lastSerialTaskByAgent[firstCapFull.hop.agent] = taskId
            warning = `全部候选 Agent 并发已满，任务 "${taskId}" 已按子波串行排队至 ${firstCapFull.hop.agent}。`
            summary.serializedCount += 1
          } else if (cooledHops.length > 0) {
            const sortedCooled = [...cooledHops].sort((a, b) => {
              const ea =
                a.cooldown?.entry?.expiresAt === null || a.cooldown?.entry?.expiresAt === undefined
                  ? Infinity
                  : a.cooldown.entry.expiresAt
              const eb =
                b.cooldown?.entry?.expiresAt === null || b.cooldown?.entry?.expiresAt === undefined
                  ? Infinity
                  : b.cooldown.entry.expiresAt
              if (ea !== eb) return ea - eb
              return a.hop.hopIndex - b.hop.hopIndex
            })
            selectedEval = sortedCooled[0]
            routingDecision = 'degraded_all_cooled'
            skipReasons = hopEvals.map(buildSkipReasonRecord)
            const earliestExpiresAt = selectedEval.cooldown?.entry?.expiresAt ?? null
            const remainingMs = selectedEval.cooldown?.remainingMs ?? null
            degradedAllCooled = { earliestExpiresAt, remainingMs }
            warning = `全部候选 Agent 均处于冷却熔断中，已降级指向最早解锁候选 ${selectedEval.hop.agent}（${formatRemainingDuration(remainingMs)}），请人工确认或手动解除冷却后再执行。`
            summary.degradedAllCooledCount += 1
          } else {
            selectedEval = primaryEval
            routingDecision = 'unavailable_all'
            skipReasons = hopEvals.map(buildSkipReasonRecord)
            warning =
              h0.availabilityWarning ??
              '全部候选 Agent 均不可用，请在 Orca 中安装/登录至少一个可用 Agent 后重试。'
            summary.unavailableAllCount += 1
          }
        }
      }

      const selectedAgent = selectedEval.hop.agent
      const activeAtPlanTime = waveIndex === 0 && isLocalHost ? (liveActiveByAgent[selectedAgent] ?? 0) : 0
      const waveReservedBefore = waveReservedByAgent[selectedAgent] ?? 0
      const selectedCap = isLocalHost ? getAgentCap(cfg, selectedAgent) : null

      if (consumedSlot && isLocalHost) {
        usedInWave[selectedAgent] = (usedInWave[selectedAgent] ?? 0) + 1
        waveReservedByAgent[selectedAgent] = waveReservedBefore + 1
        lastSerialTaskByAgent[selectedAgent] = taskId
      }

      const remainingAfter =
        selectedCap === null ? null : Math.max(0, selectedCap - (usedInWave[selectedAgent] ?? 0))

      const hopStatuses: CandidateHopStatus[] = hopEvals.map((e) => ({
        hopIndex: e.hop.hopIndex,
        sourceLayer: e.hop.sourceLayer,
        agent: e.hop.agent,
        model: e.hop.model,
        effort: e.hop.effort,
        effectiveCliModel: e.hop.effectiveCliModel,
        effectiveCliEffort: e.hop.effectiveCliEffort,
        surface: e.hop.recommendedSurface ?? e.hop.effortSurface,
        status: e.status,
        cap: e.cap,
        usedAtCheck: e.usedAtCheck,
        cooldownRemainingMs: e.cooldown?.remainingMs ?? null,
        cooldownKey: e.cooldown?.entry?.key ?? null,
        cooldownExpiresAt: e.cooldown?.entry?.expiresAt ?? null,
        availabilityWarning: e.hop.availabilityWarning,
        fidelityAdjustments: e.hop.fidelityAdjustments,
      }))

      const fallbackCandidates = hopEvals
        .filter((e) => e.hop.hopIndex > selectedEval.hop.hopIndex)
        .map((e) => ({
          hopIndex: e.hop.hopIndex,
          sourceLayer: e.hop.sourceLayer,
          agent: e.hop.agent,
          model: e.hop.model,
          effort: e.hop.effort,
          statusAtPlanTime: e.status,
          statusNote: e.status === 'eligible' ? null : buildSkipReasonRecord(e).detail,
        }))

      const decision: TaskAllocationDecision = {
        taskId,
        waveIndex,
        track: item.track,
        hostKind,
        routingDecision,
        selectedHopIndex: selectedEval.hop.hopIndex,
        selectedHop: selectedEval.hop,
        plannedPrimary: {
          agent: h0.agent,
          model: h0.model,
          effort: h0.effort,
        },
        compiledChain,
        skipReasons,
        hopStatuses,
        fallbackCandidates,
        concurrencyDeduction: {
          waveIndex,
          agent: selectedAgent,
          activeAtPlanTime,
          waveReservedBefore,
          cap: selectedCap,
          remainingAfter,
          ...(serializedAfterTaskId ? { serializedAfterTaskId } : {}),
          ...(!isLocalHost ? { remoteConcurrencyUncounted: true } : {}),
        },
        degradedAllCooled,
        warning,
      }

      decisionsByTaskId[taskId] = decision
      orderedAllocations.push(decision)
    }
  }

  return {
    decisionsByTaskId,
    orderedAllocations,
    concurrencySerializationEdges,
    summary,
  }
}
