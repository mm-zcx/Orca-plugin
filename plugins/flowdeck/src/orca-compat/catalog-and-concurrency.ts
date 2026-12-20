/**
 * catalog-and-concurrency.ts — Agent/model catalog cache (5 min TTL single-flight) and
 * cross-workspace local active concurrency snapshot (<= 2s TTL single-flight, zero WSL wakeup).
 *
 * All CLI calls flow strictly through `./cli-transport.ts` (zero direct `node:child_process`).
 */
import type {
  AgentConcurrencyStats,
  ConcurrencyReport,
  OrcaAgentCatalog,
  OrcaAgentInfo,
  OrcaModelInfo,
} from '../orca-types.ts'
import {
  ORCA_CLI_TIMEOUT_QUERY_MS,
  ORCA_CLI_TIMEOUT_READ_MS,
  classifyHostKind,
  isLocalHostId,
  runOrcaCliJson,
  type OrcaCliTransportDeps,
  type RelayFailureReason,
  type RunOrcaCliJsonResult,
} from './cli-transport.ts'

export const AGENT_CATALOG_TTL_MS = 5 * 60 * 1000
export const CONCURRENCY_SNAPSHOT_TTL_MS = 2_000
const MAX_WORKER_LIST_PAGES = 20

export const SKIP_META_AGENTS: ReadonlySet<string> = Object.freeze(new Set(['claude-agent-teams']))

export const PREFERRED_AGENT_ORDER: readonly string[] = Object.freeze([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'dsh',
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'cursor',
  'copilot',
  'hermes',
  'kimi',
  'zcode',
])

const WORKTREE_FLAG_ERROR_CODES: ReadonlySet<string> = Object.freeze(new Set([
  'selector_not_found',
  'selector_ambiguous',
  'invalid_argument',
  'invalid_environment',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'worktree_execution_host_unresolved',
  'not_found',
]))

const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/

export interface AgentCatalogProbeResult extends OrcaAgentCatalog {
  readonly workspacePath: string | null
  readonly modelsDifferByWorkspace: boolean
}

export interface GetAgentCatalogParams {
  readonly workspacePath?: string | null
  readonly hostId?: string | null
  readonly forceRefresh?: boolean
  readonly ttlMs?: number
}

export interface LiveLocalAgentEntry {
  readonly orcaSessionId: string
  readonly kind: 'chat' | 'terminal'
  readonly agent: string | null
  readonly state: 'working' | 'blocked' | 'waiting' | 'done'
  readonly worktreeId: string
  readonly workspace: string
  readonly repo?: string
  readonly hostId: string
  readonly paneKey?: string
  readonly title: string
  readonly updatedAt: number
}

export interface ListLiveLocalAgentsResult {
  readonly ok: boolean
  readonly agents: LiveLocalAgentEntry[]
  readonly omittedHostIds: string[]
  readonly reason?: RelayFailureReason
  readonly message?: string
}

export interface RawConcurrencySnapshot {
  readonly probedAt: number
  readonly workingByAgent: Record<string, number>
  readonly startingByAgent: Record<string, number>
  readonly waitingByAgent: Record<string, number>
  readonly omittedHostIds: string[]
  readonly sourceErrors: Array<{ source: string; error: string }>
}

export interface BuildConcurrencyReportConfig {
  readonly routing?: {
    readonly concurrency?: {
      readonly countWaitingAsActive?: boolean
    }
    readonly agentPolicies?: Record<string, { readonly maxConcurrent?: number | null }>
  }
}

export interface GetConcurrencySnapshotParams {
  readonly forceRefresh?: boolean
  readonly config?: BuildConcurrencyReportConfig
  readonly ttlMs?: number
  readonly hostId?: string | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

function normalizeAgentKey(raw: unknown): string | null {
  const clean = nonEmptyString(raw).toLowerCase()
  if (!clean) return null
  if (clean === 'claude-code') return 'claude'
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(clean) ? clean : null
}

function normalizeEffortList(raw: unknown): Array<{ value: string; label: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ value: string; label: string }> = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const value = nonEmptyString(item.value)
    if (!value) continue
    out.push({
      value,
      label: nonEmptyString(item.label) || value,
    })
  }
  return out
}

function normalizeModelEntry(raw: unknown): OrcaModelInfo | null {
  if (!isPlainObject(raw)) return null
  const id = nonEmptyString(raw.id)
  if (!id) return null
  const efforts = normalizeEffortList(raw.efforts)
  const chatEfforts = normalizeEffortList(raw.chatEfforts)
  const effortsKnown = typeof raw.effortsKnown === 'boolean' ? raw.effortsKnown : true
  return {
    id,
    resolvedModel: nonEmptyString(raw.resolvedModel) || id,
    label: nonEmptyString(raw.label) || id,
    description: nonEmptyString(raw.description),
    isDefault: Boolean(raw.isDefault),
    defaultEffort: nonEmptyString(raw.defaultEffort) || null,
    efforts,
    chatEfforts,
    effortsKnown,
  }
}

function dedupeModels(models: readonly (OrcaModelInfo | null)[]): OrcaModelInfo[] {
  const out: OrcaModelInfo[] = []
  const seen = new Set<string>()
  for (const m of models) {
    if (!m || seen.has(m.id)) continue
    seen.add(m.id)
    out.push(m)
  }
  return out
}

function refusedWorktreeFlag(res: RunOrcaCliJsonResult): boolean {
  if (res.ok) return false
  if (res.errorCode && WORKTREE_FLAG_ERROR_CODES.has(res.errorCode)) return true
  const parsedErr =
    res.parsed && isPlainObject(res.parsed.error) ? res.parsed.error : null
  const parsedCode = nonEmptyString(parsedErr?.code)
  if (parsedCode && WORKTREE_FLAG_ERROR_CODES.has(parsedCode)) return true
  return /unknown flag/i.test(res.message)
}

async function runForWorkspaceWithFallback(
  args: readonly string[],
  timeoutMs: number,
  workspacePath: string,
  deps: OrcaCliTransportDeps,
): Promise<RunOrcaCliJsonResult> {
  if (!workspacePath) {
    return runOrcaCliJson({ args, timeoutMs }, deps)
  }
  const scopedArgs = [...args.slice(0, -1), '--worktree', `path:${workspacePath}`, args[args.length - 1]!]
  const scoped = await runOrcaCliJson({ args: scopedArgs, timeoutMs }, deps)
  if (!refusedWorktreeFlag(scoped)) return scoped
  return runOrcaCliJson({ args, timeoutMs }, deps)
}

function buildFallbackCatalog(probedAt: number, workspacePath: string | null, source: string): AgentCatalogProbeResult {
  return {
    probedAt,
    source,
    workspacePath,
    modelsDifferByWorkspace: false,
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [],
      },
    ],
  }
}

/**
 * Probe local Orca installed agents and their model/effort catalogs.
 * - Filters out meta-agent `claude-agent-teams`.
 * - Falls back from `--worktree path:<ws>` to host-wide query when `--worktree` is refused.
 * - Zero WSL wakeup: refuses to probe for `relayed-wsl` / `wsl` / `ssh` hosts without spawning CLI.
 *   For `paired-server`, runs local probe only (strips remote `--worktree` path).
 */
export async function probeAgentCatalog(
  params: { readonly workspacePath?: string | null; readonly hostId?: string | null } = {},
  deps: OrcaCliTransportDeps = {},
): Promise<AgentCatalogProbeResult> {
  const now = deps.now ?? Date.now
  const hostKind = classifyHostKind(params.hostId, { workspacePath: params.workspacePath })

  // ADR-0009 §1.4: relayed-wsl, wsl, ssh MUST NOT run local model/agent probe or wake WSL
  if (hostKind === 'relayed-wsl' || hostKind === 'wsl' || hostKind === 'ssh') {
    return {
      probedAt: now(),
      source: `forbidden:${hostKind}`,
      workspacePath: nonEmptyString(params.workspacePath) || null,
      modelsDifferByWorkspace: false,
      agents: [],
    }
  }

  // Paired-server only probes local host catalog (never passes remote workspace path to `--worktree`)
  const effectiveWorkspacePath = hostKind === 'local' ? nonEmptyString(params.workspacePath) : ''

  const installedRes = await runForWorkspaceWithFallback(
    ['agent', 'installed', '--json'],
    deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    effectiveWorkspacePath,
    deps,
  )

  const rawInstalled =
    installedRes.ok && Array.isArray(installedRes.result.agents)
      ? installedRes.result.agents
      : []

  if (rawInstalled.length === 0) {
    return buildFallbackCatalog(now(), effectiveWorkspacePath || null, 'fallback')
  }

  const filtered = rawInstalled.filter((item): item is Record<string, unknown> => {
    if (!isPlainObject(item)) return false
    const id = nonEmptyString(item.id)
    return Boolean(id) && !SKIP_META_AGENTS.has(id)
  })

  let modelsDifferByWorkspace = false
  const probedAgents: OrcaAgentInfo[] = await Promise.all(
    filtered.map(async (item) => {
      const id = nonEmptyString(item.id)
      const name = nonEmptyString(item.name) || id
      const modelRes = await runForWorkspaceWithFallback(
        ['agent', 'models', '--agent', id, '--json'],
        deps.timeoutMs ?? ORCA_CLI_TIMEOUT_READ_MS,
        effectiveWorkspacePath,
        deps,
      )

      if (modelRes.ok) {
        if (modelRes.result.modelsDifferByWorkspace === true) {
          modelsDifferByWorkspace = true
        }
        if (Array.isArray(modelRes.result.models)) {
          const models = dedupeModels(modelRes.result.models.map(normalizeModelEntry))
          return {
            id,
            name,
            isDefault: Boolean(item.default),
            available: true,
            unavailableReason: null,
            supportsModel: models.length > 0,
            models,
          }
        }
      }

      const parsedErr =
        !modelRes.ok && modelRes.parsed && isPlainObject(modelRes.parsed.error)
          ? modelRes.parsed.error
          : null
      const errCode = (!modelRes.ok && modelRes.errorCode) || nonEmptyString(parsedErr?.code)
      const errData = parsedErr && isPlainObject(parsedErr.data) ? parsedErr.data : {}
      const unavailableObj = isPlainObject(errData.unavailable) ? errData.unavailable : null
      const reason =
        nonEmptyString(unavailableObj?.reason)
        || errCode
        || (!modelRes.ok ? modelRes.message : '')
        || 'unavailable'
      const fallbackModels = Array.isArray(errData.models)
        ? dedupeModels(errData.models.map(normalizeModelEntry))
        : []

      const capabilityUnsupported = errCode === 'capability_unsupported'
      return {
        id,
        name,
        isDefault: Boolean(item.default),
        available: capabilityUnsupported,
        unavailableReason: capabilityUnsupported ? 'model_flag_unsupported' : String(reason),
        supportsModel: !capabilityUnsupported && fallbackModels.length > 0,
        models: fallbackModels,
      }
    }),
  )

  probedAgents.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1
    const ia = PREFERRED_AGENT_ORDER.indexOf(a.id)
    const ib = PREFERRED_AGENT_ORDER.indexOf(b.id)
    const ra = ia === -1 ? 999 : ia
    const rb = ib === -1 ? 999 : ib
    if (ra !== rb) return ra - rb
    return a.id.localeCompare(b.id)
  })

  return {
    probedAt: now(),
    source: 'orca-cli',
    workspacePath: effectiveWorkspacePath || null,
    modelsDifferByWorkspace,
    agents: probedAgents,
  }
}

// ---------------------------------------------------------------------------
// 5-Minute Single-Flight Agent Catalog Cache
// ---------------------------------------------------------------------------

interface CatalogCacheEntry {
  readonly value: AgentCatalogProbeResult
  readonly probedAt: number
}

const catalogCacheByKey = new Map<string, CatalogCacheEntry>()
const catalogInFlightByKey = new Map<string, Promise<AgentCatalogProbeResult>>()

function catalogCacheKey(workspacePath?: string | null, hostId?: string | null): string {
  const hostKind = classifyHostKind(hostId, { workspacePath })
  const ws = hostKind === 'local' ? nonEmptyString(workspacePath) : ''
  return `${hostKind}::${ws}`
}

/**
 * Retrieve cached Orca agent/model catalog (5-minute TTL, single-flight coalescing per key).
 */
export async function getAgentCatalog(
  params: GetAgentCatalogParams = {},
  deps: OrcaCliTransportDeps = {},
): Promise<AgentCatalogProbeResult> {
  const now = deps.now ?? Date.now
  const ttlMs = typeof params.ttlMs === 'number' && params.ttlMs >= 0 ? params.ttlMs : AGENT_CATALOG_TTL_MS
  const key = catalogCacheKey(params.workspacePath, params.hostId)
  const existing = catalogCacheByKey.get(key)
  const currentMs = now()

  if (!params.forceRefresh && existing && currentMs - existing.probedAt < ttlMs) {
    return existing.value
  }

  const inflight = catalogInFlightByKey.get(key)
  if (inflight) {
    return inflight
  }

  const pending = probeAgentCatalog(
    { workspacePath: params.workspacePath, hostId: params.hostId },
    deps,
  )
    .then((res) => {
      catalogCacheByKey.set(key, { value: res, probedAt: now() })
      return res
    })
    .finally(() => {
      if (catalogInFlightByKey.get(key) === pending) {
        catalogInFlightByKey.delete(key)
      }
    })

  catalogInFlightByKey.set(key, pending)
  return pending
}

/** Invalidate all cached agent catalogs (or a single workspace/host cache entry). */
export function invalidateAgentCatalog(workspacePath?: string | null, hostId?: string | null): void {
  if (workspacePath === undefined && hostId === undefined) {
    catalogCacheByKey.clear()
    return
  }
  catalogCacheByKey.delete(catalogCacheKey(workspacePath, hostId))
}

/** Synchronously inspect the cached agent catalog without triggering a probe. */
export function peekAgentCatalog(
  workspacePath?: string | null,
  hostId?: string | null,
): AgentCatalogProbeResult | null {
  if (workspacePath !== undefined || hostId !== undefined) {
    return catalogCacheByKey.get(catalogCacheKey(workspacePath, hostId))?.value ?? null
  }
  let latest: CatalogCacheEntry | null = null
  for (const entry of catalogCacheByKey.values()) {
    if (!latest || entry.probedAt > latest.probedAt) latest = entry
  }
  return latest?.value ?? null
}

// ---------------------------------------------------------------------------
// Live Local Agent List & Cross-Workspace Concurrency Snapshot (<= 2s Single-Flight)
// ---------------------------------------------------------------------------

function extractSessionIdFromPaneKey(paneKey: string): string | null {
  const match = STRUCTURED_PANE_KEY_RE.exec(paneKey.trim())
  return match?.[1] ?? null
}

function extractEndpointStructuredSessionId(row: Record<string, unknown>): string | null {
  const resource = isPlainObject(row.resource) ? row.resource : null
  const inc = nonEmptyString(resource?.endpointIncarnation ?? row.endpointIncarnation)
  if (inc.startsWith('structured:')) {
    const sid = inc.slice('structured:'.length).trim()
    if (sid) return sid
  }
  const direct = nonEmptyString(row.orcaSessionId ?? row.sessionId ?? resource?.orcaSessionId)
  return direct || null
}

function incrementMap(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1
}

function extractOmittedHostIds(receipt: Record<string, unknown>, result: Record<string, unknown>): string[] {
  const resultHostScope = isPlainObject(result.hostScope) ? result.hostScope : null
  const receiptHostScope = isPlainObject(receipt.hostScope) ? receipt.hostScope : null
  const raw = resultHostScope?.omittedHostIds ?? receiptHostScope?.omittedHostIds
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map((x) => nonEmptyString(x)).filter(Boolean))]
}

/**
 * Read-only local active agent list via `orca agent list --environment local --json`.
 * Never touches host session-history APIs and never wakes stopped WSL distros.
 */
export async function listLiveLocalAgents(
  params: { readonly worktreeSelector?: string | null; readonly hostId?: string | null } = {},
  deps: OrcaCliTransportDeps = {},
): Promise<ListLiveLocalAgentsResult> {
  const hostKind = classifyHostKind(params.hostId)
  if (hostKind !== 'local') {
    return {
      ok: false,
      agents: [],
      omittedHostIds: [],
      reason: 'remote_host',
      message: `非本机宿主（${hostKind}）不支持本地 agent list 探测`,
    }
  }

  const args = ['agent', 'list']
  if (nonEmptyString(params.worktreeSelector)) {
    args.push('--worktree', nonEmptyString(params.worktreeSelector))
  }
  args.push('--json')

  const res = await runOrcaCliJson(
    { args, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS },
    deps,
  )
  if (!res.ok) {
    return { ok: false, agents: [], omittedHostIds: [], reason: res.reason, message: res.message }
  }

  const rawRows = Array.isArray(res.result.agents)
    ? res.result.agents
    : Array.isArray(res.result.items)
      ? res.result.items
      : []

  const omittedHostIds = extractOmittedHostIds(res.receipt, res.result)
  const agents: LiveLocalAgentEntry[] = []
  for (const item of rawRows) {
    if (!isPlainObject(item)) continue
    const rowHostId = nonEmptyString(item.hostId)
    if (rowHostId && !isLocalHostId(rowHostId)) continue
    const orcaSessionId = nonEmptyString(item.orcaSessionId ?? item.sessionId)
    const kind = item.kind === 'chat' ? 'chat' : item.kind === 'terminal' ? 'terminal' : null
    const rawState = nonEmptyString(item.state ?? item.status).toLowerCase()
    const state =
      rawState === 'working' || rawState === 'blocked' || rawState === 'waiting' || rawState === 'done'
        ? rawState
        : null
    if (!orcaSessionId || !kind || !state) continue
    const providerObj = isPlainObject(item.provider) ? item.provider : null
    agents.push({
      orcaSessionId,
      kind,
      agent: nonEmptyString(item.agent ?? item.agentId ?? providerObj?.id) || null,
      state,
      worktreeId: nonEmptyString(item.worktreeId),
      workspace: nonEmptyString(item.workspace),
      ...(nonEmptyString(item.repo) ? { repo: nonEmptyString(item.repo) } : {}),
      hostId: rowHostId || 'local',
      ...(nonEmptyString(item.paneKey) ? { paneKey: nonEmptyString(item.paneKey) } : {}),
      title: nonEmptyString(item.title),
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
    })
  }

  return { ok: true, agents, omittedHostIds }
}

/**
 * Collect raw cross-workspace local active concurrency snapshot (ADR-0006 §3.1, ADR-0009 §3.1):
 * 1. Primary source: `orca agent list --environment local --json`
 *    - Counts local `working`; tracks `waiting`/`blocked` separately; strictly excludes `done`.
 *    - Propagates `hostScope.omittedHostIds`; zero WSL wakeup.
 * 2. Blind-spot patch (`starting` window): `orca orchestration worker-list --terminal-state active --environment local --json --full`
 *    - Follows `page.nextCursor` / `nextCursor` up to 20 pages.
 *    - Counts only unmapped local `starting` / live-working workers.
 *    - Deduplicates via `structured:<orcaSessionId>` / `structured-agent-session-<id>:` and `paneKey` and `dispatchId`.
 */
export async function collectConcurrencySnapshot(
  deps: OrcaCliTransportDeps = {},
): Promise<RawConcurrencySnapshot> {
  const now = deps.now ?? Date.now
  const probedAt = now()
  const workingByAgent: Record<string, number> = {}
  const startingByAgent: Record<string, number> = {}
  const waitingByAgent: Record<string, number> = {}
  const knownPaneKeys = new Set<string>()
  const knownSessionIds = new Set<string>()
  const sourceErrors: Array<{ source: string; error: string }> = []
  let omittedHostIds: string[] = []

  // 1. Primary source: `orca agent list --json`
  const agentListRes = await runOrcaCliJson(
    { args: ['agent', 'list', '--json'], timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS },
    deps,
  )

  if (agentListRes.ok) {
    omittedHostIds = extractOmittedHostIds(agentListRes.receipt, agentListRes.result)
    const rows = Array.isArray(agentListRes.result.agents)
      ? agentListRes.result.agents
      : Array.isArray(agentListRes.result.items)
        ? agentListRes.result.items
        : []

    const seenPrimaryPaneKeys = new Set<string>()
    for (const row of rows) {
      if (!isPlainObject(row)) continue
      const rowHostId = nonEmptyString(row.hostId)
      if (rowHostId && !isLocalHostId(rowHostId)) continue

      const paneKey = nonEmptyString(row.paneKey)
      if (paneKey) {
        if (seenPrimaryPaneKeys.has(paneKey)) continue
        seenPrimaryPaneKeys.add(paneKey)
        knownPaneKeys.add(paneKey)
        const sidFromPane = extractSessionIdFromPaneKey(paneKey)
        if (sidFromPane) knownSessionIds.add(sidFromPane)
      }

      const directSid = nonEmptyString(row.orcaSessionId ?? row.sessionId)
      if (directSid) {
        knownSessionIds.add(directSid)
      }

      const providerObj = isPlainObject(row.provider) ? row.provider : null
      const agent = normalizeAgentKey(row.agent ?? row.agentId ?? providerObj?.id)
      if (!agent) continue

      const state = nonEmptyString(row.state ?? row.status).toLowerCase()
      if (state === 'working') {
        incrementMap(workingByAgent, agent)
      } else if (state === 'waiting' || state === 'blocked') {
        incrementMap(waitingByAgent, agent)
      }
      // `done` (including 2-minute reclaimable grace) is strictly excluded.
    }
  } else {
    sourceErrors.push({
      source: 'agent_list',
      error: agentListRes.message || 'agent list probe failed',
    })
  }

  // 2. Blind-spot patch: `orca orchestration worker-list --terminal-state active --json --full`
  const seenDispatchIds = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null

  for (let page = 0; page < MAX_WORKER_LIST_PAGES; page += 1) {
    const args = ['orchestration', 'worker-list', '--terminal-state', 'active', '--json', '--full']
    if (cursor) args.push('--cursor', cursor)

    const workerListRes = await runOrcaCliJson(
      { args, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS },
      deps,
    )

    if (!workerListRes.ok) {
      sourceErrors.push({
        source: 'worker_list',
        error: workerListRes.message || 'worker-list probe failed',
      })
      break
    }

    const rows = Array.isArray(workerListRes.result.workers)
      ? workerListRes.result.workers
      : Array.isArray(workerListRes.result.dispatches)
        ? workerListRes.result.dispatches
        : Array.isArray(workerListRes.result.items)
          ? workerListRes.result.items
          : []

    for (const row of rows) {
      if (!isPlainObject(row)) continue

      const envObj = isPlainObject(row.environment) ? row.environment : null
      const resObj = isPlainObject(row.resource) ? row.resource : null
      const hostId = nonEmptyString(row.hostId ?? envObj?.hostId ?? resObj?.hostId)
      if (hostId && !isLocalHostId(hostId)) continue

      const dispatchId = nonEmptyString(row.dispatchId ?? row.id)
      if (dispatchId) {
        if (seenDispatchIds.has(dispatchId)) continue
        seenDispatchIds.add(dispatchId)
      }

      const workerState = nonEmptyString(row.workerState ?? row.state).toLowerCase()
      const projObj = isPlainObject(row.projection) ? row.projection : null
      const livenessObj = isPlainObject(projObj?.liveness) ? projObj.liveness : null
      const stageObj = isPlainObject(projObj?.stage) ? projObj.stage : null
      const isLiveWorking = livenessObj?.verdict === 'live' && stageObj?.activity === 'working'

      if (workerState !== 'starting' && !isLiveWorking) continue

      const projProvider = isPlainObject(projObj?.provider) ? projObj.provider : null
      const startOptions = isPlainObject(row.startOptions) ? row.startOptions : null
      const rowProvider = isPlainObject(row.provider) ? row.provider : null
      const agent = normalizeAgentKey(
        projProvider?.id ?? startOptions?.agent ?? row.agent ?? rowProvider?.id,
      )
      if (!agent) continue

      // (a) Structured Chat worker deduplication
      const structuredSid = extractEndpointStructuredSessionId(row)
      if (structuredSid) {
        if (knownSessionIds.has(structuredSid)) continue
        const panePrefix = `structured-agent-session-${structuredSid}:`
        let matchedStructuredPane = false
        for (const pk of knownPaneKeys) {
          if (pk.startsWith(panePrefix)) {
            matchedStructuredPane = true
            break
          }
        }
        if (matchedStructuredPane) continue
        knownSessionIds.add(structuredSid)
      }

      // (b) Terminal worker deduplication
      const workerPaneKey = nonEmptyString(resObj?.paneKey ?? row.paneKey)
      if (workerPaneKey) {
        if (knownPaneKeys.has(workerPaneKey)) continue
        knownPaneKeys.add(workerPaneKey)
      }

      incrementMap(startingByAgent, agent)
    }

    const pageObj = isPlainObject(workerListRes.result.page) ? workerListRes.result.page : null
    const nextCursor =
      nonEmptyString(pageObj?.nextCursor)
      || nonEmptyString(workerListRes.result.nextCursor)
      || nonEmptyString(workerListRes.receipt.nextCursor)
      || null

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

/**
 * Project a raw concurrency snapshot against `config.routing` (`agentPolicies.<id>.maxConcurrent`
 * and `concurrency.countWaitingAsActive`).
 */
export function buildConcurrencyReport(
  rawSnapshot: RawConcurrencySnapshot,
  config: BuildConcurrencyReportConfig = {},
): ConcurrencyReport {
  const countWaitingAsActive = Boolean(config.routing?.concurrency?.countWaitingAsActive)
  const policies = config.routing?.agentPolicies ?? {}

  const allAgents = new Set<string>([
    ...Object.keys(rawSnapshot.workingByAgent),
    ...Object.keys(rawSnapshot.startingByAgent),
    ...Object.keys(rawSnapshot.waitingByAgent),
  ])
  for (const key of Object.keys(policies)) {
    const norm = normalizeAgentKey(key)
    if (norm) allAgents.add(norm)
  }

  const byAgent: Record<string, AgentConcurrencyStats> = {}
  for (const agent of [...allAgents].sort()) {
    const working = Number(rawSnapshot.workingByAgent[agent] ?? 0)
    const starting = Number(rawSnapshot.startingByAgent[agent] ?? 0)
    const waiting = Number(rawSnapshot.waitingByAgent[agent] ?? 0)
    const active = working + starting + (countWaitingAsActive ? waiting : 0)
    const rawCap = policies[agent]?.maxConcurrent
    const cap = typeof rawCap === 'number' && Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : null
    const remaining = cap === null ? null : Math.max(0, cap - active)
    byAgent[agent] = {
      working,
      starting,
      waiting,
      active,
      cap,
      remaining,
    }
  }

  return {
    probedAt: rawSnapshot.probedAt,
    countWaitingAsActive,
    byAgent,
    omittedHostIds: [...rawSnapshot.omittedHostIds],
    ...(rawSnapshot.sourceErrors.length > 0 ? { sourceErrors: [...rawSnapshot.sourceErrors] } : {}),
  }
}

// ---------------------------------------------------------------------------
// <= 2s Single-Flight Cross-Workspace Concurrency Cache
// ---------------------------------------------------------------------------

let cachedRawConcurrency: RawConcurrencySnapshot | null = null
let inFlightConcurrency: Promise<RawConcurrencySnapshot> | null = null

/** Retrieve raw concurrency snapshot using <= 2s single-flight cache. */
export async function getRawConcurrencySnapshot(
  params: { readonly forceRefresh?: boolean; readonly ttlMs?: number } = {},
  deps: OrcaCliTransportDeps = {},
): Promise<RawConcurrencySnapshot> {
  const now = deps.now ?? Date.now
  const rawTtl = typeof params.ttlMs === 'number' && Number.isFinite(params.ttlMs)
    ? params.ttlMs
    : CONCURRENCY_SNAPSHOT_TTL_MS
  const effectiveTtlMs = Math.min(Math.max(0, rawTtl), CONCURRENCY_SNAPSHOT_TTL_MS)

  const currentMs = now()
  if (
    !params.forceRefresh
    && cachedRawConcurrency
    && currentMs - cachedRawConcurrency.probedAt < effectiveTtlMs
  ) {
    return cachedRawConcurrency
  }

  if (inFlightConcurrency) {
    return inFlightConcurrency
  }

  const pending = collectConcurrencySnapshot(deps)
    .then((res) => {
      cachedRawConcurrency = res
      return res
    })
    .finally(() => {
      if (inFlightConcurrency === pending) {
        inFlightConcurrency = null
      }
    })

  inFlightConcurrency = pending
  return pending
}

/**
 * Retrieve projected cross-workspace local active concurrency report (<= 2s single-flight cache).
 * Zero WSL wakeup; marks `remoteConcurrencyUncounted: true` when querying for a non-local host.
 */
export async function getConcurrencySnapshot(
  params: GetConcurrencySnapshotParams = {},
  deps: OrcaCliTransportDeps = {},
): Promise<ConcurrencyReport> {
  const raw = await getRawConcurrencySnapshot(
    { forceRefresh: params.forceRefresh, ttlMs: params.ttlMs },
    deps,
  )
  const report = buildConcurrencyReport(raw, params.config)
  const hostKind = classifyHostKind(params.hostId)
  if (hostKind !== 'local') {
    return { ...report, remoteConcurrencyUncounted: true }
  }
  return report
}

/** Invalidate the <= 2s concurrency snapshot cache (e.g. on `agent.status.changed`). */
export function invalidateConcurrencySnapshot(): void {
  cachedRawConcurrency = null
}

/** Synchronously inspect the cached concurrency report without triggering a probe. */
export function peekConcurrencySnapshot(
  config: BuildConcurrencyReportConfig = {},
): ConcurrencyReport | null {
  if (!cachedRawConcurrency) return null
  return buildConcurrencyReport(cachedRawConcurrency, config)
}
