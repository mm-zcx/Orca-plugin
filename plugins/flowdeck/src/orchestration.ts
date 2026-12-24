/**
 * plugins/flowdeck/src/orchestration.ts — Path A Orchestration Launch (7-Stage Pre-Computation
 * + `Q4=A` Balanced 4-Hop Coordinator Failover), Read-Only Snapshot, Worker Inspection & Steering.
 *
 * IRON RED LINES (ADR-0009):
 *   - ZERO `--from` spoofing; Worker NEVER calls `run-create`, `task-create`, `worker-start`,
 *     `send`, `gate-resolve`, or `deny`.
 *   - Integrates `planDemandExecution` (7-stage 0-Token pre-computation -> `<dataDir>/plans/<planId>/`).
 *   - `Q4=A`: Coordinator Chat uses `balanced` track 4-hop chain with `surface: 'chat'` fidelity,
 *     pre-flight + pre-launch failover, `uncertain` hard halt, honest `failoverDisclosure`,
 *     and 1 throttled `routing_failover_switched` desktop notification when `hopIndex > 0`.
 *   - Registers Coordinator Chat in `ChatRegistry` (opaque `chatRef`, never exposes `orcaSessionId`)
 *     and tracks 15 min TTL `pendingLaunches`.
 *   - Uses shared `<= 2s` single-flight CLI snapshot (`getRawConcurrencySnapshot`) for live agents.
 *   - Strictly zero `node:child_process` imports.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ChatRegistry, RegisteredChatRecord } from './chat-registry.ts'
import { appendFlowDeckEvent } from './flowdeck-log.ts'
import type { NotificationController } from './notifications.ts'
import type { LiveLocalAgentEntry } from './orca-compat/catalog-and-concurrency.ts'
import { getSharedLiveLocalAgents } from './work-route-runtime.ts'
import { classifyHostKind, type OrcaCliTransportDeps } from './orca-compat/cli-transport.ts'
import {
  listGates,
  listRuns,
  listTasks,
  listWorkers,
  readStructuredAgentSession,
  readWorker,
  releaseWorker,
  showRun,
  stopWorker,
  type OrchestrationObserverDeps,
} from './orca-compat/orchestration-observer.ts'
import {
  launchAgent,
  renameChatTab,
  sendAndWaitChatMessage,
  sendChatMessage,
  stripOrcaSessionPrefix,
  type SendAndWaitChatMessageResult,
  type SessionActionDeps,
} from './orca-compat/session-actions.ts'
import type { UsageQuotaWatchRun } from './usage-quota.ts'
import type {
  CandidateHopStatus,
  ConcurrencyReport,
  CoordinatorFailedOverChatSummary,
  CoordinatorFailoverSummary,
  CoordinatorHandoffOpenGate,
  CoordinatorHandoffRecord,
  CoordinatorHandoffTaskSummary,
  DemandPlanRequest,
  DemandTicketInput,
  FailoverDisclosure,
  FlowDeckConfigV1,
  HopSkipReason,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  OrchestrationGateSummary,
  OrchestrationLaunchRequest,
  OrchestrationLaunchResult,
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationSnapshotRequest,
  OrchestrationSteerRequest,
  OrchestrationSteerResult,
  OrchestrationTaskSummary,
  OrchestrationWorkerActionResult,
  OrchestrationWorkerReadMessage,
  OrchestrationWorkerReadRequest,
  OrchestrationWorkerReadResult,
  OrchestrationWorkerSummary,
  PlanRunRecord,
  WorkspaceDispatchPresetV1,
} from './orca-types.ts'
import {
  extractTrailingErrorTextFromTranscript,
  hasAssistantTranscriptMessage,
  type PassiveProbeEventPayload,
  type PassiveProbeResult,
} from './passive-cooldown-probe.ts'
import {
  appendPlanHandoffJson,
  buildCancelTaskCommand,
  buildCoordinatorHandoffPrompt,
  buildPlanSpecFile,
  buildSkillFollowUpCommand,
  createDefaultCommandBuilders,
  generatePlanId,
  readPlanHandoffJson,
  readPlanRunJson,
  sanitizeSpecFilename,
  writePlanRunJson,
} from './routing/brief-builder.ts'
import { atomicWriteText } from './routing/atomic-fs.ts'
import { classifyDemandTrack, matchDemandRole } from './routing/classifier.ts'
import {
  createDefaultFlowDeckConfigV1,
  resolveEffectiveLeanCodingLevel,
  resolveEffectiveSmartRouting,
} from './routing/config-store.ts'
import { checkHopCooldownFromSnapshot, type CooldownStore } from './routing/cooldown-store.ts'
import {
  planDemandExecution,
  resolveGitHeadCommit,
  type DemandPlanOutput,
} from './routing/demand-planner.ts'
import {
  buildDepartmentRolePrompt,
  inferTicketWriteTools,
} from './routing/department-assignment.ts'
import {
  classifyCoordinatorFailoverDecision,
  parseGlmQuotaSignal,
} from './routing/failover-classifier.ts'
import { compileFallbackChain, type CompiledFallbackHop } from './routing/fallback-router.ts'
import {
  DECISION_WAIT_TASK_TITLE,
  buildDefaultIntegrationBranch,
  evaluatePlanPrinciples,
} from './routing/plan-principles.ts'
import { createPromptRegistry, type PromptRegistry } from './routing/prompt-registry.ts'
import {
  createWorkspaceManifestCache,
  type WorkspaceManifestCache,
} from './routing/workspace-manifest.ts'

export const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:'
export const PENDING_COORDINATOR_TTL_MS = 15 * 60 * 1000
export const SETTLED_RUN_STALE_MS = 10 * 60 * 1000
export const MAX_SUCCESSOR_HANDOFF_RESENDS = 2
export const HANDOFF_PROMPT_FILENAME = 'handoff-prompt.md'
const MAX_ACTIVE_RUNS_TO_EXPAND = 8
const MAX_PENDING_LAUNCHES = 16
const TICKET_KEY_IN_TITLE_RE = /(?:^|[\s[\]()#])#?([a-z]{0,4}\d{1,6})(?:[\s[\]():,.-]|$)/i

export function extractTicketKeyFromTaskTitle(title: string): string | undefined {
  if (!title) return undefined
  const bracketMatch = /\[#([a-z0-9_-]{1,16})\]/i.exec(title)
  if (bracketMatch?.[1]) return bracketMatch[1]
  const hashMatch = /#([a-z]{0,4}\d{1,6})\b/i.exec(title)
  if (hashMatch?.[1]) return hashMatch[1]
  const loose = TICKET_KEY_IN_TITLE_RE.exec(title)
  return loose?.[1]
}

export function parseGateOptions(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    return raw.map(String)
  }
  if (typeof raw !== 'string') {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) {
    return undefined
  }
  const normalized: string[] = []
  for (const item of parsed) {
    if (typeof item !== 'string') {
      return undefined
    }
    const trimmed = item.trim()
    if (trimmed.length > 0) {
      normalized.push(trimmed)
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

interface PendingCoordinatorLaunch {
  readonly id: string
  readonly objective: string
  readonly chatRef?: string
  readonly orcaSessionId?: string
  readonly chatTitle?: string
  readonly workspaceId: string
  readonly ticketKeys: readonly string[]
  readonly launchedAt: number
  readonly planDir?: string
  readonly runRecord?: PlanRunRecord
}

function extractCoordinatorSessionIdFromLaunch(launch: {
  readonly orcaSessionId?: string
  readonly raw?: Record<string, unknown>
}): string | undefined {
  const raw = launch.raw
  const asObj = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

  const rootOutcome = asObj(raw?.outcome)
  const nestedLaunch = asObj(raw?.launch)
  const nestedOutcome = asObj(nestedLaunch?.outcome)
  const directSessionId =
    (typeof rootOutcome?.sessionId === 'string' && rootOutcome.sessionId.trim()) ||
    (typeof nestedOutcome?.sessionId === 'string' && nestedOutcome.sessionId.trim()) ||
    ''
  if (directSessionId) {
    return stripOrcaSessionPrefix(directSessionId) || directSessionId
  }
  if (launch.orcaSessionId && launch.orcaSessionId.trim()) {
    return stripOrcaSessionPrefix(launch.orcaSessionId) || launch.orcaSessionId.trim()
  }
  return undefined
}

const SETTLED_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled'])

function collectActiveTasksByTicketFromSnapshot(
  snap: OrchestrationSnapshotData | null,
): Record<string, number> {
  const counts: Record<string, number> = {}
  if (!snap || !snap.available) return counts
  for (const run of snap.runs) {
    if (run.legacy === true || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue
    for (const task of run.tasks) {
      if (!task.ticketKey) continue
      if (task.title.trim() === DECISION_WAIT_TASK_TITLE) continue
      const status = String(task.status ?? '').trim().toLowerCase()
      if (SETTLED_TASK_STATUSES.has(status)) continue
      counts[task.ticketKey] = (counts[task.ticketKey] ?? 0) + 1
    }
  }
  return counts
}

export interface OrchestrationServiceDeps {
  readonly dataDir: string
  readonly getWorkspaces: () => readonly LocalOrcaWorkspace[]
  readonly getFocusedCwd: () => string | null
  readonly chatRegistry: ChatRegistry
  readonly notifications?: NotificationController
  readonly cliDeps?: SessionActionDeps & OrchestrationObserverDeps & OrcaCliTransportDeps
  readonly getConfig?: () => Promise<FlowDeckConfigV1> | FlowDeckConfigV1
  readonly getWorkspacePreset?: (cwd: string) => Promise<WorkspaceDispatchPresetV1 | null> | WorkspaceDispatchPresetV1 | null
  readonly getAgentCatalog?: () => Promise<OrcaAgentCatalog | null>
  readonly getConcurrencyReport?: (config: FlowDeckConfigV1) => Promise<ConcurrencyReport | null>
  readonly cooldownStore?: CooldownStore | null
  readonly promptRegistry?: PromptRegistry | null
  readonly manifestCache?: WorkspaceManifestCache | null
  readonly onLaunched?: () => void
  readonly onActiveSnapshot?: () => void
  readonly onSnapshotChanged?: (snapshot: OrchestrationSnapshotData) => void
  readonly onCooldownMutated?: () => void | Promise<void>
  readonly onCoordinatorFailoverChanged?: (runId: string) => void | Promise<void>
  readonly now?: () => number
}

export interface CoordinatorFailoverHandleResult {
  readonly handled: boolean
  readonly action:
    | 'skipped'
    | 'cooldown_only'
    | 'notify_uncertain'
    | 'pinned_blocked'
    | 'handed_over'
    | 'resent'
    | 'successor_start_failed'
    | 'chain_exhausted'
    | 'uncertain_halted'
    | 'relay_failed'
  readonly runId?: string
  readonly skippedReason?: string
  readonly reasonCode?: string
  readonly generation?: number
  readonly resendAttempt?: number
  readonly fromAgent?: string
  readonly toAgent?: string
  readonly chatRef?: string
  readonly handoffPath?: string
  readonly availableEngines?: readonly string[]
  readonly message?: string
}

export interface OrchestrationService {
  planDemand(
    req: DemandPlanRequest,
    opts?: {
      readonly materialize?: boolean
      readonly blockOnPrincipleViolation?: boolean
      readonly activeTasksByTicket?: Readonly<Record<string, number>>
    },
  ): Promise<DemandPlanOutput>
  launch(req: OrchestrationLaunchRequest): Promise<OrchestrationLaunchResult>
  snapshot(req?: OrchestrationSnapshotRequest & { readonly forceRefresh?: boolean }): Promise<OrchestrationSnapshotData>
  getCachedSnapshot(): OrchestrationSnapshotData | null
  workerRead(req: OrchestrationWorkerReadRequest): Promise<OrchestrationWorkerReadResult>
  workerStop(dispatchId: string): Promise<OrchestrationWorkerActionResult>
  workerRelease(dispatchId: string): Promise<OrchestrationWorkerActionResult>
  steer(req: OrchestrationSteerRequest): Promise<OrchestrationSteerResult>
  handleCoordinatorProbeResult(
    probeResult: PassiveProbeResult,
    payload: PassiveProbeEventPayload,
  ): Promise<CoordinatorFailoverHandleResult>
  handleCoordinatorUncertainOutcome(
    payload: PassiveProbeEventPayload,
  ): Promise<CoordinatorFailoverHandleResult>
  observeCoordinatorTurnSuccess(payload: PassiveProbeEventPayload): void
  listQuotaWatchRuns(): Promise<readonly UsageQuotaWatchRun[]>
  handleQuotaUsageHandoff(params: {
    readonly runId: string
    readonly percentage: number
    readonly resetsAtMs: number | null
  }): Promise<CoordinatorFailoverHandleResult>
  sendCoordinatorInstruction(params: {
    readonly runId: string
    readonly text: string
    readonly wait?: boolean
    readonly waitTimeoutSeconds?: number
    readonly now?: boolean
  }): Promise<SendAndWaitChatMessageResult>
  hasBackgroundWatchNeed(): boolean
}

function parseWorkerMessages(raw: Record<string, unknown>, entries?: readonly Record<string, unknown>[]): OrchestrationWorkerReadMessage[] {
  const out: OrchestrationWorkerReadMessage[] = []
  const transcript =
    raw.transcript && typeof raw.transcript === 'object' && !Array.isArray(raw.transcript)
      ? (raw.transcript as Record<string, unknown>)
      : null
  const msgs = Array.isArray(transcript?.messages)
    ? transcript.messages
    : (Array.isArray(entries) && entries.length > 0 ? entries : [])
  for (const item of msgs) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id : `msg_${out.length}`
    const role = typeof rec.role === 'string' ? rec.role : 'assistant'
    const timestamp = typeof rec.timestamp === 'number' ? rec.timestamp : undefined
    const blocks = Array.isArray(rec.blocks) ? rec.blocks : []
    const textParts: string[] = []
    const tools: string[] = []
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (typeof b.text === 'string' && b.text.trim()) {
        textParts.push(b.text.trim())
      } else if (b.type === 'tool-call' && typeof b.name === 'string') {
        tools.push(b.name)
      } else if (typeof b.content === 'string' && b.content.trim()) {
        textParts.push(b.content.trim())
      }
    }
    if (textParts.length === 0 && typeof rec.text === 'string' && rec.text.trim()) {
      textParts.push(rec.text.trim())
    }
    const text = textParts.join('\n').slice(0, 1200) || (tools.length > 0 ? `[工具调用] ${tools.join(', ')}` : '')
    if (!text) continue
    out.push({
      id,
      role,
      ...(timestamp !== undefined ? { timestamp } : {}),
      text,
      ...(tools.length > 0 ? { tools } : {}),
    })
  }
  if (out.length === 0 && Array.isArray(raw.lines)) {
    const joined = raw.lines
      .filter((l): l is string => typeof l === 'string')
      .slice(-40)
      .join('\n')
      .trim()
    if (joined) {
      out.push({ id: 'terminal_tail', role: 'terminal', text: joined.slice(0, 2000) })
    }
  }
  return out
}

const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/

interface IndexedPlanRun {
  readonly planDir: string
  readonly record: PlanRunRecord
}

export function createOrchestrationService(deps: OrchestrationServiceDeps): OrchestrationService {
  const now = deps.now ?? (() => Date.now())
  const pendingLaunches: PendingCoordinatorLaunch[] = []
  const settledRunCache = new Map<string, OrchestrationRunSummary>()
  const runRecordsByRunId = new Map<string, IndexedPlanRun>()
  const runRecordsBySessionId = new Map<string, IndexedPlanRun>()
  const failoverStateByRunId = new Map<string, CoordinatorFailoverSummary>()
  const inFlightFailovers = new Set<string>()
  const startedSuccessorSessions = new Set<string>()
  let lastSnapshotHadActive = false
  let cachedSnapshot: OrchestrationSnapshotData | null = null

  function syncCachedSnapshotFailover(runId: string, summary: CoordinatorFailoverSummary): void {
    if (!cachedSnapshot) return
    const idx = cachedSnapshot.runs.findIndex((r) => r.runId === runId)
    if (idx === -1) return
    const prevRun = cachedSnapshot.runs[idx]!
    const nextRun: OrchestrationRunSummary = {
      ...prevRun,
      coordinatorPinned: summary.pinned === true,
      coordinatorGeneration: summary.generation,
      coordinatorAgent: summary.coordinatorAgent,
      coordinatorFailover: summary,
    }
    const nextRuns = cachedSnapshot.runs.slice()
    nextRuns[idx] = nextRun
    cachedSnapshot = {
      ...cachedSnapshot,
      at: Math.max(cachedSnapshot.at + 1, now()),
      runs: nextRuns,
    }
  }

  function handoffPromptPathFor(planDir: string): string {
    return path.join(path.resolve(planDir), HANDOFF_PROMPT_FILENAME)
  }

  async function writePlanHandoffPrompt(planDir: string, prompt: string): Promise<string> {
    const filePath = handoffPromptPathFor(planDir)
    await atomicWriteText(filePath, prompt, { mode: 0o600, dirMode: 0o700 })
    return filePath
  }

  async function readPlanHandoffPrompt(planDir: string): Promise<string | null> {
    try {
      const text = await fs.readFile(handoffPromptPathFor(planDir), 'utf8')
      return text.trim().length > 0 ? text : null
    } catch {
      return null
    }
  }

  function observeCoordinatorTurnSuccess(payload: PassiveProbeEventPayload): void {
    const cleanSessionId = extractSessionIdFromPayload(payload)
    if (cleanSessionId) {
      startedSuccessorSessions.add(cleanSessionId)
    }
  }

  function indexRunRecord(planDir: string, record: PlanRunRecord): void {
    const entry: IndexedPlanRun = { planDir: path.resolve(planDir), record }
    if (record.runId) {
      runRecordsByRunId.set(record.runId, entry)
    }
    if (record.coordinatorSessionId) {
      const cleanSid = stripOrcaSessionPrefix(record.coordinatorSessionId)
      if (cleanSid) {
        runRecordsBySessionId.set(cleanSid, entry)
      }
    }
  }

  async function scanPlansForRunRecord(
    predicate: (record: PlanRunRecord) => boolean,
  ): Promise<IndexedPlanRun | null> {
    const plansRoot = path.join(path.resolve(deps.dataDir), 'plans')
    let entries
    try {
      entries = await fs.readdir(plansRoot, { withFileTypes: true })
    } catch {
      return null
    }
    const matches: IndexedPlanRun[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue
      const planDir = path.join(plansRoot, ent.name)
      const record = await readPlanRunJson(planDir)
      if (!record) continue
      indexRunRecord(planDir, record)
      if (predicate(record)) {
        matches.push({ planDir, record })
      }
    }
    if (matches.length === 0) return null
    matches.sort((a, b) => {
      const ta = Date.parse(a.record.startedAt) || 0
      const tb = Date.parse(b.record.startedAt) || 0
      return tb - ta
    })
    return matches[0] ?? null
  }

  async function findRunRecordBySessionId(rawSessionId: string): Promise<IndexedPlanRun | null> {
    const clean = stripOrcaSessionPrefix(rawSessionId)
    if (!clean) return null
    const cached = runRecordsBySessionId.get(clean)
    if (cached) {
      const fresh = await readPlanRunJson(cached.planDir)
      if (fresh) {
        indexRunRecord(cached.planDir, fresh)
        if (fresh.coordinatorSessionId && stripOrcaSessionPrefix(fresh.coordinatorSessionId) === clean) {
          return { planDir: cached.planDir, record: fresh }
        }
        runRecordsBySessionId.delete(clean)
      } else {
        return cached
      }
    }
    return scanPlansForRunRecord(
      (rec) => Boolean(rec.coordinatorSessionId && stripOrcaSessionPrefix(rec.coordinatorSessionId) === clean),
    )
  }

  async function findRunRecordByRunId(runId: string): Promise<IndexedPlanRun | null> {
    const clean = runId.trim()
    if (!clean) return null
    const cached = runRecordsByRunId.get(clean)
    if (cached) {
      const fresh = await readPlanRunJson(cached.planDir)
      if (fresh) {
        indexRunRecord(cached.planDir, fresh)
        if (fresh.runId === clean) {
          return { planDir: cached.planDir, record: fresh }
        }
      } else {
        return cached
      }
    }
    return scanPlansForRunRecord((rec) => rec.runId === clean)
  }

  async function readPlanMetaBestEffort(planDir: string): Promise<{ objective?: string; workspaceDir?: string }> {
    try {
      const raw = await fs.readFile(path.join(path.resolve(planDir), 'plan.json'), 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      return {
        ...(typeof parsed.objective === 'string' && parsed.objective.trim() ? { objective: parsed.objective.trim() } : {}),
        ...(typeof parsed.workspaceDir === 'string' && parsed.workspaceDir.trim()
          ? { workspaceDir: parsed.workspaceDir.trim() }
          : {}),
      }
    } catch {
      return {}
    }
  }

  function extractSessionIdFromPayload(
    payload: PassiveProbeEventPayload,
    probeResult?: PassiveProbeResult,
  ): string {
    const fromProbe = typeof probeResult?.sessionId === 'string' ? stripOrcaSessionPrefix(probeResult.sessionId) : ''
    if (fromProbe) return fromProbe
    const fromSession = typeof payload.sessionId === 'string' ? stripOrcaSessionPrefix(payload.sessionId) : ''
    if (fromSession) return fromSession
    const paneKey = typeof payload.paneKey === 'string' ? payload.paneKey.trim() : ''
    if (paneKey) {
      const m = STRUCTURED_PANE_KEY_RE.exec(paneKey)
      if (m?.[1]) return stripOrcaSessionPrefix(m[1])
      const reg = deps.chatRegistry.resolveChatByHandle(paneKey)
      if (reg?.orcaSessionId) return stripOrcaSessionPrefix(reg.orcaSessionId)
    }
    return ''
  }

  function buildFailedOverChatSummaries(runId: string): CoordinatorFailedOverChatSummary[] {
    return deps.chatRegistry.listFailedOverChatsForRun(runId).map((c) => ({
      chatRef: c.chatRef,
      agent: c.agent,
      title: c.title || '旧协调者',
      ...(c.failedOverAt !== undefined ? { failedOverAt: c.failedOverAt } : {}),
      statusLabel: '已故障转移' as const,
    }))
  }

  async function compileCoordinatorFallbackHops(workspacePath?: string): Promise<{
    readonly hops: CompiledFallbackHop[]
    readonly availableEngines: string[]
    readonly config: FlowDeckConfigV1
  }> {
    const config = deps.getConfig ? await Promise.resolve(deps.getConfig()) : createDefaultFlowDeckConfigV1()
    const workspacePreset = workspacePath && deps.getWorkspacePreset
      ? await Promise.resolve(deps.getWorkspacePreset(workspacePath)).catch(() => null)
      : null
    const agentCatalog = deps.getAgentCatalog ? await deps.getAgentCatalog().catch(() => null) : null
    const compiled = compileFallbackChain({
      track: 'balanced',
      workspaceIsolationOverride: 'current',
      executionPath: 'quick-dispatch',
      createsWorktree: false,
      taskId: 'coordinator',
      config,
      workspacePreset,
      isMultiTicketOrchestration: true,
      agentCatalog,
    })
    const hops: CompiledFallbackHop[] = compiled.hops.length > 0
      ? compiled.hops
      : [{
          hopIndex: 0,
          sourceLayer: 'primary',
          requested: {
            agent: config.dispatch.agent || 'claude',
            model: config.dispatch.model || 'auto',
            effort: config.dispatch.effort || 'auto',
          },
          agent: config.dispatch.agent || 'claude',
          model: config.dispatch.model || 'auto',
          effort: config.dispatch.effort || 'auto',
          effectiveCliModel: config.dispatch.model && config.dispatch.model !== 'auto' ? config.dispatch.model : null,
          effectiveCliEffort: config.dispatch.effort && config.dispatch.effort !== 'auto' ? config.dispatch.effort : null,
          recommendedSurface: 'chat',
          effortSurface: null,
          effortAdjusted: false,
          available: true,
          eligibility: 'eligible',
          createsWorktree: false,
          availabilityWarning: null,
          worktreeReuseHint: null,
          fidelityAdjustments: [],
        }]
    const seen = new Set<string>()
    const availableEngines: string[] = []
    for (const h of hops) {
      const id = h.agent.trim()
      if (id && !seen.has(id)) {
        seen.add(id)
        availableEngines.push(id)
      }
    }
    return { hops, availableEngines, config }
  }

  async function inspectRunOpenWork(runId: string): Promise<{
    readonly ok: boolean
    readonly hasOpenWork: boolean
    readonly tasksSummary: CoordinatorHandoffTaskSummary
    readonly openGates: CoordinatorHandoffOpenGate[]
    readonly activeWorkers: number
  }> {
    const [tasksRes, workersRes, gatesRes] = await Promise.all([
      listTasks(runId, deps.cliDeps),
      listWorkers({ runId, includeRemote: true, limit: 50 }, deps.cliDeps),
      listGates(runId, deps.cliDeps),
    ])
    if (!tasksRes.ok) {
      return {
        ok: false,
        hasOpenWork: false,
        tasksSummary: { total: 0, completed: 0, failed: 0, open: 0 },
        openGates: [],
        activeWorkers: 0,
      }
    }
    const nonDecisionTasks = tasksRes.tasks.filter((t) => {
      const title = typeof t.title === 'string' ? t.title.trim() : ''
      return title !== DECISION_WAIT_TASK_TITLE
    })
    let completed = 0
    let failed = 0
    let open = 0
    for (const t of nonDecisionTasks) {
      const status = typeof t.status === 'string' ? t.status.trim().toLowerCase() : ''
      if (status === 'completed') completed += 1
      else if (status === 'failed' || status === 'cancelled' || status === 'canceled') failed += 1
      else open += 1
    }
    const activeWorkers = (workersRes.ok ? workersRes.workers : []).filter((w) => {
      const liveness = typeof w.liveness === 'string' ? w.liveness : ''
      const state = typeof w.state === 'string' ? w.state : ''
      const terminalState = typeof w.terminalState === 'string' ? w.terminalState : ''
      return liveness === 'live' || (state !== 'succeeded' && state !== 'failed' && terminalState === 'active')
    }).length
    const openGates: CoordinatorHandoffOpenGate[] = (gatesRes.ok ? gatesRes.gates : [])
      .filter((g) => (typeof g.status === 'string' ? g.status : 'pending') === 'pending')
      .map((g) => {
        const options = parseGateOptions(g.options)
        return {
          id: typeof g.id === 'string' ? g.id : '',
          taskId: typeof g.taskId === 'string' ? g.taskId : '',
          question: typeof g.question === 'string' ? g.question : '',
          ...(options ? { options } : {}),
        }
      })
    const tasksSummary: CoordinatorHandoffTaskSummary = {
      total: nonDecisionTasks.length,
      completed,
      failed,
      open,
    }
    const hasOpenWork = open > 0 || activeWorkers > 0 || openGates.length > 0
    return {
      ok: true,
      hasOpenWork,
      tasksSummary,
      openGates,
      activeWorkers,
    }
  }

  function pruneExpiredPendingLaunches(at: number): void {
    for (let i = pendingLaunches.length - 1; i >= 0; i -= 1) {
      if (at - pendingLaunches[i]!.launchedAt > PENDING_COORDINATOR_TTL_MS) {
        pendingLaunches.splice(i, 1)
      }
    }
  }

  function hasBackgroundWatchNeed(): boolean {
    pruneExpiredPendingLaunches(now())
    return pendingLaunches.length > 0 || lastSnapshotHadActive
  }

  function isSettledRunForCache(run: OrchestrationRunSummary, at: number): boolean {
    if (run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) return false
    if (run.counts.activeWorkers !== 0 || run.counts.pendingGates !== 0) return false
    const allWorkersReleased = run.workers.every(
      (w) => w.liveness === 'exited' && w.terminalState === 'released',
    )
    if (!allWorkersReleased) return false
    const allTasksSettled =
      run.counts.totalTasks > 0
      && run.counts.completedTasks + run.counts.failedTasks >= run.counts.totalTasks
    const updatedMs = run.updatedAt ? Date.parse(run.updatedAt) : Number.NaN
    const isStale = Number.isFinite(updatedMs) && at - updatedMs > SETTLED_RUN_STALE_MS
    return allTasksSettled || isStale
  }

  function resolveCoordinatorChat(
    runId: string,
    coordinatorHandle: string,
    objective: string,
  ): RegisteredChatRecord | null {
    const indexed = runRecordsByRunId.get(runId)
    if (indexed?.record.coordinatorSessionId) {
      const byRunRecord = deps.chatRegistry.resolveChatByHandle(indexed.record.coordinatorSessionId)
      if (byRunRecord && !byRunRecord.failedOver) return byRunRecord
    }
    if (indexed?.record.coordinatorChatRef) {
      const byRunRef = deps.chatRegistry.resolveChatByRef(indexed.record.coordinatorChatRef)
      if (byRunRef && !byRunRef.failedOver) return byRunRef
    }

    const byRun = deps.chatRegistry.resolveChatByRun(runId)
    if (byRun && !byRun.failedOver) return byRun

    const cleanUuid = coordinatorHandle ? stripOrcaSessionPrefix(coordinatorHandle) : ''
    if (cleanUuid) {
      const byClean = deps.chatRegistry.resolveChatByHandle(cleanUuid)
      if (byClean && !byClean.failedOver) return byClean
    }
    if (coordinatorHandle) {
      const byRaw = deps.chatRegistry.resolveChatByHandle(coordinatorHandle)
      if (byRaw && !byRaw.failedOver) return byRaw
    }
    if (cleanUuid) {
      const byNormalizedScan = deps.chatRegistry
        .listAllChats()
        .find((c) => !c.failedOver && stripOrcaSessionPrefix(c.orcaSessionId) === cleanUuid)
      if (byNormalizedScan) return byNormalizedScan
    }

    const objNorm = objective.trim().toLowerCase()
    for (const pending of pendingLaunches) {
      if (!pending.chatRef) continue
      const pendingUuid = pending.orcaSessionId ? stripOrcaSessionPrefix(pending.orcaSessionId) : ''
      const uuidMatch = Boolean(cleanUuid && pendingUuid && cleanUuid === pendingUuid)
      const objMatch = Boolean(objNorm && pending.objective.trim().toLowerCase() === objNorm)
      if (uuidMatch || objMatch) {
        const resolved = deps.chatRegistry.resolveChatByRef(pending.chatRef)
        if (resolved && !resolved.failedOver) return resolved
      }
    }

    if (objNorm) {
      const prefix = objNorm.slice(0, 20)
      const byTitle = deps.chatRegistry
        .listAllChats()
        .find((c) => !c.failedOver && c.title.toLowerCase().includes(prefix))
      if (byTitle) return byTitle
    }

    return null
  }

  function invalidateCacheForDispatch(dispatchId: string): void {
    for (const [runId, cached] of settledRunCache.entries()) {
      if (cached.workers.some((w) => w.dispatchId === dispatchId)) {
        settledRunCache.delete(runId)
      }
    }
  }

  function resolveTargetWorkspace(workspaceId?: string, cwd?: string): LocalOrcaWorkspace | null {
    const list = deps.getWorkspaces()
    if (workspaceId && workspaceId.trim()) {
      const hit = list.find((w) => w.id === workspaceId.trim())
      if (hit) return hit
    }
    const targetPath = (cwd && cwd.trim()) || deps.getFocusedCwd()
    if (targetPath) {
      const resolved = path.resolve(targetPath)
      const hit = list.find((w) => path.resolve(w.path) === resolved)
      if (hit) return hit
    }
    return list[0] ?? null
  }

  async function planDemand(
    req: DemandPlanRequest,
    opts?: {
      readonly materialize?: boolean
      readonly blockOnPrincipleViolation?: boolean
      readonly activeTasksByTicket?: Readonly<Record<string, number>>
    },
  ): Promise<DemandPlanOutput> {
    const workspace = resolveTargetWorkspace(req.workspaceId, req.cwd)
    const cwd = req.cwd || workspace?.path || ''
    const hostKind = classifyHostKind(workspace?.hostId ?? 'local')
    const isGitRepo = workspace ? workspace.kind !== 'folder' : true
    const config = deps.getConfig ? await Promise.resolve(deps.getConfig()) : createDefaultFlowDeckConfigV1()
    const workspacePreset = cwd && deps.getWorkspacePreset
      ? await Promise.resolve(deps.getWorkspacePreset(cwd)).catch(() => null)
      : null
    const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(config, workspacePreset)

    const [agentCatalog, concurrencyReport, cooldownSnapshot] = await Promise.all([
      deps.getAgentCatalog ? deps.getAgentCatalog().catch(() => null) : Promise.resolve(null),
      smartRoutingEffective && deps.getConcurrencyReport
        ? deps.getConcurrencyReport(config).catch(() => null)
        : Promise.resolve(null),
      smartRoutingEffective && deps.cooldownStore
        ? deps.cooldownStore.getSnapshot().catch(() => null)
        : Promise.resolve(null),
    ])

    const concurrencySnapshot = concurrencyReport ?? undefined

    const plan = await planDemandExecution(
      {
        ...req,
        ...(cwd ? { cwd } : {}),
        ...(workspace?.id ? { workspaceId: workspace.id } : {}),
      },
      {
        dataDir: deps.dataDir,
        config,
        workspacePreset,
        hostKind,
        isGitRepo,
        canScanLocalManifest: hostKind === 'local',
        agentCatalog,
        concurrencySnapshot,
        cooldownSnapshot: cooldownSnapshot ?? undefined,
        promptRegistry: deps.promptRegistry ?? null,
        manifestCache: deps.manifestCache ?? null,
        activeTasksByTicket: opts?.activeTasksByTicket,
        materialize: opts?.materialize !== false,
        blockOnPrincipleViolation: opts?.blockOnPrincipleViolation === true,
        now,
      },
    )

    if (plan.ok && plan.planId && opts?.materialize !== false) {
      void appendFlowDeckEvent(deps.dataDir, {
        event: 'plan_created',
        planId: plan.planId,
        executionPath: plan.executionPath,
        ticketCount: req.tickets.length,
        waveCount: plan.waves?.length ?? 0,
        smartRouting: plan.smartRoutingEffective,
      }).catch(() => {})
    }

    return plan
  }

  async function launch(req: OrchestrationLaunchRequest): Promise<OrchestrationLaunchResult> {
    const objective = typeof req?.objective === 'string' ? req.objective.trim() : ''
    const rawTickets = Array.isArray(req?.tickets) ? req.tickets : []
    if (!objective) {
      return { ok: false, status: 'invalid_input', message: '编排目标（objective）不能为空' }
    }
    if (rawTickets.length === 0) {
      return { ok: false, status: 'invalid_input', message: '请至少选择一张工单再发起编排' }
    }

    const workspace = resolveTargetWorkspace(req.workspaceId, req.cwd)
    if (!workspace) {
      return { ok: false, status: 'invalid_input', message: '未找到可用的 Orca 工作区' }
    }
    const hostKind = classifyHostKind(workspace.hostId)
    if (hostKind !== 'local') {
      return {
        ok: false,
        status: 'remote_host',
        workspaceId: workspace.id,
        message: `非本机工作区（${hostKind}: ${String(workspace.hostId)}）不支持由本机 CLI 直接拉起领队 Chat`,
      }
    }

    const demandTickets: DemandTicketInput[] = rawTickets.map((t) => {
      const body =
        typeof t.body === 'string' && t.body.trim().length > 0
          ? t.body
          : typeof t.summary === 'string' && t.summary.trim().length > 0
            ? t.summary
            : undefined
      const labels = Array.isArray(t.labels)
        ? t.labels.filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
        : undefined
      const files = Array.isArray(t.files)
        ? t.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : undefined
      return {
        ticketKey: t.ticketKey,
        title: t.title,
        ...(t.deps ? { deps: t.deps } : {}),
        ...(t.url ? { url: t.url } : {}),
        ...(body ? { body } : {}),
        ...(labels && labels.length > 0 ? { labels } : {}),
        ...(files && files.length > 0 ? { files } : {}),
        ...(t.declaredChecks !== undefined ? { declaredChecks: t.declaredChecks } : {}),
        ...(t.installDepsCommand ? { installDepsCommand: t.installDepsCommand } : {}),
        ...(typeof t.activeTaskCount === 'number' ? { activeTaskCount: t.activeTaskCount } : {}),
        ...(t.ticketKind ? { ticketKind: t.ticketKind } : {}),
        ...(t.agent ? { agent: t.agent } : {}),
        ...(t.track ? { track: t.track } : {}),
        ...(t.roleKey ? { roleKey: t.roleKey } : {}),
        ...(typeof t.enableWriteTools === 'boolean' ? { enableWriteTools: t.enableWriteTools } : {}),
      }
    })

    const config = deps.getConfig ? await Promise.resolve(deps.getConfig()) : createDefaultFlowDeckConfigV1()
    const workspacePreset = deps.getWorkspacePreset
      ? await Promise.resolve(deps.getWorkspacePreset(workspace.path)).catch(() => null)
      : null
    const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(config, workspacePreset)

    const mergedActiveTasks: Record<string, number> = {
      ...collectActiveTasksByTicketFromSnapshot(cachedSnapshot),
      ...(req.activeTasksByTicket ?? {}),
    }

    // Run deterministic pre-computation + P1-P7 self-check BEFORE writing coordinator-pack.md (Spec §4.1, §4.2)
    const plan = await planDemand(
      {
        cwd: workspace.path,
        workspaceId: workspace.id,
        objective,
        tickets: demandTickets,
        forceOrchestration: true,
        workspaceIsolation: req.workspaceIsolation ?? (workspace.kind === 'folder' ? 'current' : 'new-child'),
        ...(req.integrationBranch ? { integrationBranch: req.integrationBranch } : {}),
        ...(req.baseCommit ? { baseCommit: req.baseCommit } : {}),
        ...(req.concurrencyCeiling !== undefined ? { concurrencyCeiling: req.concurrencyCeiling } : {}),
        ...(req.installDepsCommand ? { installDepsCommand: req.installDepsCommand } : {}),
        coordinatorAgent: req.agent,
        coordinatorModel: req.model,
        coordinatorEffort: req.effort,
      },
      {
        materialize: true,
        blockOnPrincipleViolation: true,
        activeTasksByTicket: mergedActiveTasks,
      },
    )

    if (!plan.ok) {
      if (plan.status === 'plan_blocked') {
        return {
          ok: false,
          status: 'plan_blocked',
          planId: plan.planId,
          integrationBranch: plan.integrationBranch,
          baseCommit: plan.baseCommit,
          principleChecklist: plan.principleChecklist,
          waves: plan.waves,
          workspaceId: workspace.id,
          message: plan.message || '计划自检未通过，已阻止写包与启动',
        }
      }
      if (plan.status === 'cycle_detected') {
        return {
          ok: false,
          status: 'cycle_detected',
          cycleNodes: plan.cycleNodes,
          message: plan.message,
        }
      }
      if (plan.status === 'fail_closed_remote') {
        return {
          ok: false,
          status: 'remote_host',
          workspaceId: workspace.id,
          message: plan.message,
        }
      }
      return {
        ok: false,
        status: 'invalid_input',
        message: plan.message || '编排预计算失败',
      }
    }

    const bypassAutoFailover = req.bypassAutoFailover === true

    // Q4=A: Coordinator Chat uses `balanced` track 4-hop fallback chain (surface: 'chat')
    const coordCandidate = plan.coordinatorCandidate
    if (smartRoutingEffective && !bypassAutoFailover && plan.requiresConfirmation && coordCandidate) {
      return {
        ok: false,
        status: 'requires_confirmation',
        requiresConfirmation: true,
        planId: plan.planId,
        coordinatorPackPath: plan.coordinatorPackPath,
        briefPath: plan.coordinatorPackPath,
        waves: plan.waves,
        workspaceId: workspace.id,
        message: '领队（balanced 轨道）全部候选跳当前冷却或满载，请手动确认强发或解除冷却',
      }
    }

    const agentCatalog = deps.getAgentCatalog ? await deps.getAgentCatalog().catch(() => null) : null
    const compiledCoordChain = smartRoutingEffective
      ? compileFallbackChain({
          track: 'balanced',
          agentOverride: req.agent,
          modelOverride: req.model,
          effortOverride: req.effort,
          workspaceIsolationOverride: 'current',
          executionPath: 'quick-dispatch',
          createsWorktree: false,
          taskId: 'coordinator',
          config,
          workspacePreset,
          isMultiTicketOrchestration: true,
          agentCatalog,
        })
      : null

    const candidateStatuses: CandidateHopStatus[] = coordCandidate?.candidatesStatus ?? []
    const allChainHops: CompiledFallbackHop[] = compiledCoordChain && compiledCoordChain.hops.length > 0
      ? compiledCoordChain.hops
      : [{
          hopIndex: 0,
          sourceLayer: 'primary',
          requested: {
            agent: coordCandidate?.agent || req.agent || config.dispatch.agent || 'claude',
            model: coordCandidate?.model || req.model || config.dispatch.model || 'auto',
            effort: coordCandidate?.effort || req.effort || config.dispatch.effort || 'auto',
          },
          agent: coordCandidate?.agent || req.agent || config.dispatch.agent || 'claude',
          model: coordCandidate?.model || req.model || config.dispatch.model || 'auto',
          effort: coordCandidate?.effort || req.effort || config.dispatch.effort || 'auto',
          effectiveCliModel: (coordCandidate?.model && coordCandidate.model !== 'auto') ? coordCandidate.model : null,
          effectiveCliEffort: (coordCandidate?.effort && coordCandidate.effort !== 'auto') ? coordCandidate.effort : null,
          recommendedSurface: 'chat',
          effortSurface: null,
          effortAdjusted: false,
          available: true,
          eligibility: 'eligible',
          createsWorktree: false,
          availabilityWarning: null,
          worktreeReuseHint: null,
          fidelityAdjustments: [],
        }]

    const hopsToTry: CompiledFallbackHop[] = bypassAutoFailover || !smartRoutingEffective
      ? [allChainHops[coordCandidate?.hopIndex ?? 0] ?? allChainHops[0]!]
      : allChainHops.filter((hop) => {
          const st = candidateStatuses.find((c) => c.hopIndex === hop.hopIndex)
          return !st || st.status === 'eligible'
        })

    if (hopsToTry.length === 0) {
      return {
        ok: false,
        status: 'requires_confirmation',
        requiresConfirmation: true,
        planId: plan.planId,
        coordinatorPackPath: plan.coordinatorPackPath,
        briefPath: plan.coordinatorPackPath,
        waves: plan.waves,
        workspaceId: workspace.id,
        message: '领队全部候选跳不可用，请手动确认强发',
      }
    }

    const coordinatorPrompt = plan.coordinatorPrompt
      || `你是本次 Orca FlowDeck 编排领队。请阅读 ${plan.coordinatorPackPath ?? ''} 并按波次执行。`
    const primaryHop = allChainHops[0]!
    const preflightSkips: HopSkipReason[] = coordCandidate?.failoverDisclosure?.skippedHops ?? []
    const prelaunchSkips: HopSkipReason[] = []
    let lastFailMessage = '启动编排领队失败'

    for (const hop of hopsToTry) {
      const hopModel = hop.effectiveCliModel || (hop.model && hop.model !== 'auto' ? hop.model : undefined)
      const hopEffort = hop.effectiveCliEffort || (hop.effort && hop.effort !== 'auto' ? hop.effort : undefined)

      const launched = await launchAgent(
        {
          agent: hop.agent,
          worktreeSelector: `path:${workspace.path}`,
          workspacePath: workspace.path,
          prompt: coordinatorPrompt,
          surface: 'chat',
          effortSurface: hop.effortSurface,
          model: hopModel,
          effort: hopEffort,
          focus: req.autoFocus !== false,
          hostId: workspace.hostId,
          workspaceKind: workspace.kind,
          promptSpillDir: path.join(deps.dataDir, 'prompts'),
        },
        deps.cliDeps,
      )

      if (launched.ok) {
        const desiredTitle = `编排: ${objective}`.slice(0, 48)
        let chatRef: string | undefined
        let chatTitle: string | undefined
        // T1 verified: read coordinator session ID directly from `result.outcome.sessionId` (never via `run-show --full`)
        const normalizedSessionId = extractCoordinatorSessionIdFromLaunch(launched.launch)
        if (launched.launch.kind === 'chat' && normalizedSessionId) {
          const renamed = await renameChatTab(
            { orcaSessionId: normalizedSessionId, title: desiredTitle, hostId: workspace.hostId },
            deps.cliDeps,
          ).catch(() => ({ ok: false as const }))
          chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle
          const registered = deps.chatRegistry.registerChat({
            orcaSessionId: normalizedSessionId,
            title: chatTitle,
            agent: hop.agent,
            state: 'working',
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            ticketKey: demandTickets.length === 1 ? demandTickets[0]!.ticketKey : undefined,
            updatedAt: now(),
          })
          chatRef = registered.chatRef
        }

        const launchedAt = now()
        const runRecord: PlanRunRecord = {
          schemaVersion: 1,
          runId: null,
          planId: plan.planId ?? '',
          coordinatorSessionId: normalizedSessionId ?? null,
          coordinatorChatRef: chatRef ?? null,
          coordinatorAgent: hop.agent,
          hopIndex: hop.hopIndex,
          generation: 1,
          integrationBranch: plan.integrationBranch ?? '',
          baseCommit: plan.baseCommit ?? null,
          decisionTaskTitle: plan.decisionTaskTitle ?? DECISION_WAIT_TASK_TITLE,
          startedAt: new Date(launchedAt).toISOString(),
        }
        let runJsonPath: string | undefined
        if (plan.planDir) {
          runJsonPath = await writePlanRunJson(plan.planDir, runRecord).catch(() => undefined)
          indexRunRecord(plan.planDir, runRecord)
        }

        pruneExpiredPendingLaunches(launchedAt)
        const pendingId = chatRef ?? `${Math.floor(launchedAt)}-${plan.planId ?? 'plan'}`
        const existingIdx = pendingLaunches.findIndex((p) => p.id === pendingId)
        if (existingIdx >= 0) pendingLaunches.splice(existingIdx, 1)
        pendingLaunches.push({
          id: pendingId,
          objective,
          ...(chatRef ? { chatRef } : {}),
          ...(normalizedSessionId ? { orcaSessionId: normalizedSessionId } : {}),
          ...(chatTitle ? { chatTitle } : {}),
          workspaceId: workspace.id,
          ticketKeys: demandTickets.map((t) => t.ticketKey),
          launchedAt,
          ...(plan.planDir ? { planDir: plan.planDir, runRecord } : {}),
        })
        if (pendingLaunches.length > MAX_PENDING_LAUNCHES) {
          pendingLaunches.splice(0, pendingLaunches.length - MAX_PENDING_LAUNCHES)
        }

        const allSkips = [...preflightSkips, ...prelaunchSkips]
        let failoverDisclosure: FailoverDisclosure | null = null
        if (hop.hopIndex > 0) {
          const firstSkip = allSkips[0]
          failoverDisclosure = {
            switched: true,
            stage: prelaunchSkips.length > 0 ? 'prelaunch' : 'preflight',
            from: { agent: primaryHop.agent, model: primaryHop.model, effort: primaryHop.effort },
            to: { agent: hop.agent, model: hop.model, effort: hop.effort, hopIndex: hop.hopIndex, surface: 'chat' },
            reasonCode: firstSkip?.reason ?? (prelaunchSkips.length > 0 ? 'prelaunch_refused' : 'unavailable'),
            reasonSummary: firstSkip?.detail || `领队主跳 ${primaryHop.agent} 不可用，已切至 ${hop.agent}`,
            skippedHops: allSkips,
            cooldownKey: candidateStatuses[0]?.cooldownKey ?? null,
          }
          void appendFlowDeckEvent(deps.dataDir, {
            event: 'failover_switched',
            planId: plan.planId,
            scope: 'coordinator',
            fromAgent: failoverDisclosure.from.agent,
            toAgent: failoverDisclosure.to.agent,
            hopIndex: failoverDisclosure.to.hopIndex,
            reasonCode: failoverDisclosure.reasonCode,
          }).catch(() => {})
          if (deps.notifications) {
            await deps.notifications.notifyFailoverSwitched({
              disclosure: failoverDisclosure,
              key: plan.planId ?? pendingId,
              scopeLabel: `编排领队（${objective.slice(0, 24)}）`,
            }).catch(() => {})
          }
        }

        deps.onLaunched?.()

        return {
          ok: true,
          status: 'launched',
          ...(chatRef ? { chatRef } : {}),
          ...(chatTitle ? { chatTitle } : {}),
          launchKind: launched.launch.kind,
          planId: plan.planId,
          briefPath: plan.coordinatorPackPath,
          coordinatorPackPath: plan.coordinatorPackPath,
          integrationBranch: plan.integrationBranch,
          baseCommit: plan.baseCommit,
          ...(runJsonPath ? { runJsonPath } : {}),
          principleChecklist: plan.principleChecklist,
          waves: plan.waves,
          workspaceId: workspace.id,
          failoverDisclosure,
          message: `已拉起编排领队（集成分支 ${plan.integrationBranch ?? ''}，共 ${demandTickets.length} 张工单）`,
        }
      }

      lastFailMessage = launched.message
      if (launched.classification.uncertain || launched.pathBDecision.action === 'halt_uncertain') {
        return {
          ok: false,
          status: 'uncertain_halted',
          uncertain: true,
          planId: plan.planId,
          briefPath: plan.coordinatorPackPath,
          coordinatorPackPath: plan.coordinatorPackPath,
          waves: plan.waves,
          workspaceId: workspace.id,
          message: `编排领队启动结果不确定（已硬停禁止自动重试）：${launched.message}`,
        }
      }

      if (!bypassAutoFailover && launched.pathBDecision.shouldAdvance) {
        if (launched.pathBDecision.writeCooldown && launched.pathBDecision.cooldownFailureKind && deps.cooldownStore) {
          await deps.cooldownStore.setCooldown({
            agent: hop.agent,
            model: hopModel ?? null,
            failureKind: launched.pathBDecision.cooldownFailureKind,
            detailText: launched.message,
            source: 'auto_prelaunch',
          }).catch(() => {})
          await Promise.resolve(deps.onCooldownMutated?.()).catch(() => {})
        }
        prelaunchSkips.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          reason: 'prelaunch_refused',
          detail: launched.message,
        })
        continue
      }

      break
    }

    return {
      ok: false,
      status: 'relay_failed',
      planId: plan.planId,
      briefPath: plan.coordinatorPackPath,
      coordinatorPackPath: plan.coordinatorPackPath,
      waves: plan.waves,
      workspaceId: workspace.id,
      message: lastFailMessage,
    }
  }

  async function snapshot(
    req?: OrchestrationSnapshotRequest & { readonly forceRefresh?: boolean },
  ): Promise<OrchestrationSnapshotData> {
    const at = now()
    pruneExpiredPendingLaunches(at)
    const forceRefresh = req?.forceRefresh === true
    if (forceRefresh) {
      settledRunCache.clear()
    }

    const [runsRes, liveAgentsRes] = await Promise.all([
      listRuns({}, deps.cliDeps),
      getSharedLiveLocalAgents({ forceRefresh }, deps.cliDeps).catch(() => null),
    ])

    const liveAgents: readonly LiveLocalAgentEntry[] = liveAgentsRes?.ok ? liveAgentsRes.agents : []
    for (const a of liveAgents) {
      if (a.kind === 'chat') {
        const cleanId = stripOrcaSessionPrefix(a.orcaSessionId)
        if (!cleanId) continue
        deps.chatRegistry.registerChat({
          orcaSessionId: cleanId,
          title: a.title,
          agent: a.agent,
          state: a.state === 'blocked' || a.state === 'waiting' || a.state === 'working' ? a.state : 'done',
          workspaceId: a.worktreeId,
          workspaceName: a.workspace,
          paneKey: a.paneKey,
          updatedAt: a.updatedAt,
        })
      }
    }

    if (!runsRes.ok) {
      lastSnapshotHadActive = false
      const unavailableData: OrchestrationSnapshotData = {
        at,
        available: false,
        runs: [],
        totalActiveWorkers: 0,
        totalPendingGates: 0,
        detail: runsRes.message,
      }
      cachedSnapshot = unavailableData
      return unavailableData
    }

    const allKnownRunIds = new Set(
      runsRes.runs.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
    )
    for (const cachedId of settledRunCache.keys()) {
      if (!allKnownRunIds.has(cachedId)) {
        settledRunCache.delete(cachedId)
      }
    }

    const includeLegacy = req?.includeLegacy === true
    const filteredRuns = runsRes.runs
      .filter((r) => includeLegacy || r.legacy !== true)
      .slice(0, MAX_ACTIVE_RUNS_TO_EXPAND)

    const expandedEntries = await Promise.all(
      filteredRuns.map(async (rawRun): Promise<OrchestrationRunSummary | null> => {
        const runId = typeof rawRun.id === 'string' ? rawRun.id : ''
        if (!runId) return null
        const objective = typeof rawRun.objective === 'string' ? rawRun.objective : runId
        const rawUpdatedAt =
          typeof rawRun.updated_at === 'string'
            ? rawRun.updated_at
            : typeof rawRun.updatedAt === 'string'
              ? rawRun.updatedAt
              : undefined

        const cached = !forceRefresh ? settledRunCache.get(runId) : undefined
        if (cached && (!rawUpdatedAt || !cached.updatedAt || rawUpdatedAt === cached.updatedAt)) {
          return cached
        }

        const [showRes, tasksRes, workersRes, gatesRes] = await Promise.all([
          showRun(runId, deps.cliDeps),
          listTasks(runId, deps.cliDeps),
          listWorkers({ runId, includeRemote: true, limit: 50 }, deps.cliDeps),
          listGates(runId, deps.cliDeps),
        ])

        const runObj =
          showRes.ok && showRes.result.run && typeof showRes.result.run === 'object'
            ? (showRes.result.run as Record<string, unknown>)
            : null
        const coordinatorHandle = typeof runObj?.coordinator_handle === 'string' ? runObj.coordinator_handle : ''

        const coordChat = resolveCoordinatorChat(runId, coordinatorHandle, objective)
        if (coordChat) {
          deps.chatRegistry.bindChatToRun(coordChat.chatRef, runId)
        }

        const tasks: OrchestrationTaskSummary[] = (tasksRes.ok ? tasksRes.tasks : []).map((t) => {
          const title = typeof t.title === 'string' ? t.title : String(t.id ?? '')
          const ticketKey = extractTicketKeyFromTaskTitle(title)
          return {
            id: typeof t.id === 'string' ? t.id : '',
            title,
            status: typeof t.status === 'string' ? t.status : 'unknown',
            ...(ticketKey ? { ticketKey } : {}),
          }
        })
        const taskById = new Map(tasks.map((t) => [t.id, t]))

        const workers: OrchestrationWorkerSummary[] = (workersRes.ok ? workersRes.workers : []).map((w) => {
          const taskId = typeof w.taskId === 'string' ? w.taskId : ''
          const task = taskById.get(taskId)
          const terminal = typeof w.terminal === 'string' ? w.terminal : ''
          return {
            dispatchId: typeof w.dispatchId === 'string' ? w.dispatchId : '',
            taskId,
            ...(task?.title ? { taskTitle: task.title } : {}),
            ...(task?.ticketKey ? { ticketKey: task.ticketKey } : {}),
            runId,
            state: typeof w.state === 'string' ? w.state : 'unknown',
            liveness: typeof w.liveness === 'string' ? w.liveness : 'unknown',
            terminalState: typeof w.terminalState === 'string' ? w.terminalState : 'unknown',
            isChatWorker: terminal.startsWith('structworker_') || terminal.startsWith('orca_session_id:'),
            ...(typeof w.workspace === 'string' ? { workspace: w.workspace } : {}),
            ...(typeof w.host === 'string' ? { host: w.host } : {}),
            ...(typeof w.waitingOnHuman === 'string' ? { waitingOnHuman: w.waitingOnHuman } : {}),
          }
        })

        const gates: OrchestrationGateSummary[] = (gatesRes.ok ? gatesRes.gates : []).map((g) => {
          const options = parseGateOptions(g.options)
          return {
            id: typeof g.id === 'string' ? g.id : '',
            taskId: typeof g.taskId === 'string' ? g.taskId : '',
            runId,
            status: typeof g.status === 'string' ? g.status : 'pending',
            question: typeof g.question === 'string' ? g.question : '',
            ...(options ? { options } : {}),
          }
        })

        const completedTasks = tasks.filter((t) => t.status === 'completed').length
        const failedTasks = tasks.filter((t) => t.status === 'failed').length
        const activeWorkers = workers.filter(
          (w) => w.liveness === 'live' || (w.state !== 'succeeded' && w.state !== 'failed' && w.terminalState === 'active'),
        ).length
        const pendingGates = gates.filter((g) => g.status === 'pending').length

        const createdAt =
          typeof runObj?.created_at === 'string'
            ? runObj.created_at
            : typeof rawRun.created_at === 'string'
              ? rawRun.created_at
              : undefined
        const updatedAt =
          typeof runObj?.updated_at === 'string'
            ? runObj.updated_at
            : rawUpdatedAt

        const indexedRun = await findRunRecordByRunId(runId)
        const handoffFile = indexedRun ? await readPlanHandoffJson(indexedRun.planDir) : null
        const latestHandoff = handoffFile && handoffFile.handoffs.length > 0
          ? handoffFile.handoffs[handoffFile.handoffs.length - 1]
          : null
        const existingFailover = failoverStateByRunId.get(runId) ?? null
        const failedOverChats = buildFailedOverChatSummaries(runId)

        let coordinatorFailover: CoordinatorFailoverSummary | null = existingFailover
        if (!coordinatorFailover && indexedRun) {
          coordinatorFailover = {
            state: latestHandoff ? 'succeeded' : 'active',
            generation: indexedRun.record.generation,
            coordinatorAgent: indexedRun.record.coordinatorAgent,
            hopIndex: indexedRun.record.hopIndex,
            pinned: indexedRun.record.pinned === true,
            ...(latestHandoff
              ? {
                  reasonCode: latestHandoff.reasonCode,
                  resetsAt: latestHandoff.resetsAt,
                  fromAgent: latestHandoff.fromAgent ?? null,
                  toAgent: latestHandoff.toAgent ?? indexedRun.record.coordinatorAgent,
                  fromChatRef: latestHandoff.fromChat,
                  toChatRef: latestHandoff.toChat,
                  updatedAt: latestHandoff.at,
                }
              : {}),
            ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
          }
        } else if (coordinatorFailover) {
          coordinatorFailover = {
            ...coordinatorFailover,
            pinned: indexedRun ? indexedRun.record.pinned === true : coordinatorFailover.pinned,
            ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
          }
        }

        const summary: OrchestrationRunSummary = {
          runId,
          objective,
          ...(rawRun.legacy === true ? { legacy: true } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(updatedAt ? { updatedAt } : {}),
          ...(coordChat
            ? {
                coordinatorChatRef: coordChat.chatRef,
                coordinatorTitle: coordChat.title,
                coordinatorState: coordChat.state,
                ...(coordChat.workspaceId ? { coordinatorWorkspaceId: coordChat.workspaceId } : {}),
              }
            : {}),
          ...(indexedRun?.record.coordinatorAgent || coordChat?.agent
            ? { coordinatorAgent: indexedRun?.record.coordinatorAgent || coordChat?.agent || undefined }
            : {}),
          ...(indexedRun ? { coordinatorGeneration: indexedRun.record.generation } : {}),
          ...(indexedRun ? { coordinatorPinned: indexedRun.record.pinned === true } : {}),
          ...(coordinatorFailover ? { coordinatorFailover } : {}),
          tasks,
          workers,
          gates,
          counts: {
            totalTasks: tasks.length,
            completedTasks,
            failedTasks,
            activeWorkers,
            pendingGates,
          },
        }

        if (isSettledRunForCache(summary, at)) {
          settledRunCache.set(runId, summary)
        } else {
          settledRunCache.delete(runId)
        }

        return summary
      }),
    )
    const expanded: OrchestrationRunSummary[] = expandedEntries.filter(
      (entry): entry is OrchestrationRunSummary => entry !== null,
    )

    // Reconcile pending coordinator launches against newly appeared real runs
    for (let i = pendingLaunches.length - 1; i >= 0; i -= 1) {
      const p = pendingLaunches[i]!
      const matchedRun = expanded.find(
        (r) =>
          (p.chatRef && r.coordinatorChatRef === p.chatRef)
          || r.objective.trim().toLowerCase() === p.objective.trim().toLowerCase(),
      )
      if (matchedRun) {
        if (p.planDir && p.runRecord) {
          const reconciledRecord: PlanRunRecord = {
            ...p.runRecord,
            runId: matchedRun.runId,
          }
          await writePlanRunJson(p.planDir, reconciledRecord).catch(() => undefined)
          indexRunRecord(p.planDir, reconciledRecord)
          matchedRun.coordinatorAgent = reconciledRecord.coordinatorAgent
          matchedRun.coordinatorGeneration = reconciledRecord.generation
          matchedRun.coordinatorPinned = reconciledRecord.pinned === true
          if (!matchedRun.coordinatorFailover) {
            matchedRun.coordinatorFailover = {
              state: 'active',
              generation: reconciledRecord.generation,
              coordinatorAgent: reconciledRecord.coordinatorAgent,
              hopIndex: reconciledRecord.hopIndex,
              pinned: reconciledRecord.pinned === true,
            }
          }
        }
        pendingLaunches.splice(i, 1)
      }
    }

    // Include remaining pending coordinator launches as visible placeholder cards
    const pendingPlaceholders: OrchestrationRunSummary[] = pendingLaunches.map((p) => {
      const chat = p.chatRef ? deps.chatRegistry.resolveChatByRef(p.chatRef) : null
      return {
        runId: `${PENDING_COORDINATOR_RUN_PREFIX}${p.id}`,
        objective: p.objective,
        createdAt: new Date(p.launchedAt).toISOString(),
        ...(p.chatRef ? { coordinatorChatRef: p.chatRef } : {}),
        ...(chat?.title || p.chatTitle ? { coordinatorTitle: chat?.title || p.chatTitle } : {}),
        coordinatorState: chat?.state ?? 'working',
        coordinatorWorkspaceId: p.workspaceId,
        tasks: p.ticketKeys.map((k) => ({ id: `pending:${k}`, title: `[#${k}] 等待领队建单`, status: 'pending', ticketKey: k })),
        workers: [],
        gates: [],
        counts: {
          totalTasks: p.ticketKeys.length,
          completedTasks: 0,
          failedTasks: 0,
          activeWorkers: 0,
          pendingGates: 0,
        },
      }
    })

    const allRuns = [...pendingPlaceholders, ...expanded]
    let totalActiveWorkers = 0
    let totalPendingGates = 0
    for (const run of expanded) {
      totalActiveWorkers += run.counts.activeWorkers
      totalPendingGates += run.counts.pendingGates
    }

    const result: OrchestrationSnapshotData = {
      at,
      available: true,
      runs: allRuns,
      totalActiveWorkers,
      totalPendingGates,
    }
    cachedSnapshot = result
    lastSnapshotHadActive = totalActiveWorkers > 0 || totalPendingGates > 0 || pendingLaunches.length > 0

    if (lastSnapshotHadActive) {
      deps.onActiveSnapshot?.()
    }
    if (deps.notifications) {
      await deps.notifications.observeOrchestrationSnapshot(result).catch(() => {})
    }
    deps.onSnapshotChanged?.(result)
    return result
  }

  async function workerRead(req: OrchestrationWorkerReadRequest): Promise<OrchestrationWorkerReadResult> {
    const dispatchId = typeof req?.dispatchId === 'string' ? req.dispatchId.trim() : ''
    if (!dispatchId) {
      return { ok: false, dispatchId: '', messages: [], message: 'dispatchId is required' }
    }
    const res = await readWorker(
      {
        dispatchId,
        limit: req.limit ?? 30,
        cursor: req.cursor ?? null,
      },
      deps.cliDeps,
    )
    if (!res.ok) {
      return { ok: false, dispatchId, messages: [], message: res.message }
    }
    const raw = res.result
    return {
      ok: true,
      dispatchId,
      ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
      ...(typeof raw.provider === 'string' || raw.provider === null ? { provider: raw.provider as string | null } : {}),
      ...(typeof raw.workerState === 'string' ? { workerState: raw.workerState } : {}),
      ...(typeof raw.liveness === 'string' ? { liveness: raw.liveness } : {}),
      messages: parseWorkerMessages(raw, res.entries),
      nextCursor: res.nextCursor,
    }
  }

  async function workerStop(dispatchId: string): Promise<OrchestrationWorkerActionResult> {
    const clean = typeof dispatchId === 'string' ? dispatchId.trim() : ''
    if (!clean) {
      return { ok: false, dispatchId: '', action: 'stop', status: 'invalid_input', message: 'dispatchId is required' }
    }
    const res = await stopWorker(clean, deps.cliDeps)
    invalidateCacheForDispatch(clean)
    if (!res.ok) {
      return { ok: false, dispatchId: clean, action: 'stop', status: 'failed', message: res.message }
    }
    return { ok: true, dispatchId: clean, action: 'stop', status: 'stopped' }
  }

  async function workerRelease(dispatchId: string): Promise<OrchestrationWorkerActionResult> {
    const clean = typeof dispatchId === 'string' ? dispatchId.trim() : ''
    if (!clean) {
      return { ok: false, dispatchId: '', action: 'release', status: 'invalid_input', message: 'dispatchId is required' }
    }
    const res = await releaseWorker(clean, deps.cliDeps)
    invalidateCacheForDispatch(clean)
    if (!res.ok) {
      return { ok: false, dispatchId: clean, action: 'release', status: 'failed', message: res.message }
    }
    return { ok: true, dispatchId: clean, action: 'release', status: 'released' }
  }

  async function markSuccessorStartFailed(args: {
    readonly runId: string
    readonly runRecord: PlanRunRecord
    readonly objective: string
    readonly availableEngines: readonly string[]
    readonly resendCount: number
    readonly errorDetail?: string | null
    readonly detailMsg?: string
  }): Promise<CoordinatorFailoverHandleResult> {
    const { runId, runRecord, objective, availableEngines, resendCount, errorDetail } = args
    const failedOverChats = buildFailedOverChatSummaries(runId)
    const msg =
      args.detailMsg
      || `接替者没有启动：${runRecord.coordinatorAgent} 补发 ${resendCount} 次后头一轮仍未启动${errorDetail ? `（${errorDetail}）` : ''}，可点击「补发交接提示词」重试`
    const failoverSummary: CoordinatorFailoverSummary = {
      state: 'successor_start_failed',
      generation: runRecord.generation,
      coordinatorAgent: runRecord.coordinatorAgent,
      hopIndex: runRecord.hopIndex,
      pinned: runRecord.pinned === true,
      reasonCode: 'successor_start_failed',
      resetsAt: null,
      resendCount,
      message: msg,
      availableEngines,
      ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
      updatedAt: new Date(now()).toISOString(),
    }
    failoverStateByRunId.set(runId, failoverSummary)
    syncCachedSnapshotFailover(runId, failoverSummary)
    settledRunCache.delete(runId)
    void appendFlowDeckEvent(deps.dataDir, {
      event: 'coordinator_successor_start_failed',
      runId,
      planId: runRecord.planId,
      generation: runRecord.generation,
      agent: runRecord.coordinatorAgent,
      resendCount,
      ...(errorDetail ? { errorDetail } : {}),
    }).catch(() => {})
    if (deps.notifications) {
      const scopePrefix = objective ? `${objective.slice(0, 40)}：` : ''
      await deps.notifications.notify({
        kind: 'coordinator_failover_attention',
        key: `${runId}:successor_start_failed:gen:${runRecord.generation}`,
        title: '接替者没有启动',
        body: `${scopePrefix}${runRecord.coordinatorAgent} 补发 ${resendCount} 次后头一轮仍未启动且无可用下一跳，已停下等待处理${errorDetail ? `（${errorDetail}）` : ''}`.slice(0, 240),
      }).catch(() => {})
    }
    await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})
    return {
      handled: true,
      action: 'successor_start_failed',
      runId,
      reasonCode: 'successor_start_failed',
      generation: runRecord.generation,
      availableEngines,
      message: msg,
    }
  }

  async function performCoordinatorFailover(args: {
    readonly runId: string
    readonly planDir: string
    readonly runRecord: PlanRunRecord
    readonly reasonCode: string
    readonly resetsAtMs: number | null
    readonly tasksSummary: CoordinatorHandoffTaskSummary
    readonly openGates: readonly CoordinatorHandoffOpenGate[]
    readonly trigger: 'auto' | 'manual'
    readonly targetAgent?: string
    readonly minHopIndex?: number
    readonly errorDetail?: string | null
    readonly resendCount?: number
  }): Promise<CoordinatorFailoverHandleResult> {
    const { runId, planDir, runRecord, reasonCode, resetsAtMs, tasksSummary, openGates, trigger } = args
    if (inFlightFailovers.has(runId)) {
      return {
        handled: false,
        action: 'skipped',
        runId,
        skippedReason: 'failover_in_flight',
      }
    }
    inFlightFailovers.add(runId)
    try {
      const planMeta = await readPlanMetaBestEffort(planDir)
      const oldChat =
        (runRecord.coordinatorChatRef ? deps.chatRegistry.resolveChatByRef(runRecord.coordinatorChatRef) : null)
        || (runRecord.coordinatorSessionId ? deps.chatRegistry.resolveChatByHandle(runRecord.coordinatorSessionId) : null)
        || deps.chatRegistry.resolveChatByRun(runId)
      const cachedRun = cachedSnapshot?.runs.find((r) => r.runId === runId)
      const objective = planMeta.objective || cachedRun?.objective || runRecord.planId || runId

      const workspace = resolveTargetWorkspace(oldChat?.workspaceId, planMeta.workspaceDir)
      if (!workspace) {
        return {
          handled: false,
          action: 'relay_failed',
          runId,
          reasonCode,
          message: '未找到可用的本机工作区，无法启动接替协调者',
        }
      }
      if (classifyHostKind(workspace.hostId) !== 'local') {
        return {
          handled: false,
          action: 'relay_failed',
          runId,
          reasonCode,
          message: `非本机工作区（${String(workspace.hostId)}）不支持自动启动接替协调者`,
        }
      }

      const { hops: allChainHops, availableEngines } = await compileCoordinatorFallbackHops(workspace.path)
      const coolSnap = deps.cooldownStore ? await deps.cooldownStore.getSnapshot().catch(() => null) : null
      const at = now()
      const currentAgent = (runRecord.coordinatorAgent || oldChat?.agent || '').trim().toLowerCase()
      const requestedTarget = typeof args.targetAgent === 'string' ? args.targetAgent.trim().toLowerCase() : ''

      let hopsToTry: CompiledFallbackHop[]
      if (trigger === 'manual' && requestedTarget) {
        hopsToTry = allChainHops.filter((h) => h.agent.trim().toLowerCase() === requestedTarget)
        if (hopsToTry.length === 0) {
          return {
            handled: false,
            action: 'skipped',
            runId,
            reasonCode,
            availableEngines,
            skippedReason: 'unconfigured_target_agent',
            message: `引擎 ${args.targetAgent} 不在协调者备用链配置中，绝不切至未配置引擎`,
          }
        }
      } else {
        const minHop = typeof args.minHopIndex === 'number' ? args.minHopIndex : 0
        hopsToTry = allChainHops.filter((hop) => {
          if (hop.hopIndex < minHop) return false
          const hopAgent = hop.agent.trim().toLowerCase()
          if (hopAgent === currentAgent) return false
          const coolCheck = checkHopCooldownFromSnapshot(
            coolSnap,
            { agent: hop.agent, model: hop.model },
            at,
          )
          return !coolCheck.cooled
        })
      }

      const resetsAtIso =
        typeof resetsAtMs === 'number' && Number.isFinite(resetsAtMs) && resetsAtMs > 0
          ? new Date(resetsAtMs).toISOString()
          : null

      const markChainExhausted = async (detailMsg: string): Promise<CoordinatorFailoverHandleResult> => {
        const failedOverChats = buildFailedOverChatSummaries(runId)
        const failoverSummary: CoordinatorFailoverSummary = {
          state: 'chain_exhausted',
          generation: runRecord.generation,
          coordinatorAgent: runRecord.coordinatorAgent,
          hopIndex: runRecord.hopIndex,
          pinned: runRecord.pinned === true,
          reasonCode,
          resetsAt: resetsAtIso,
          message: detailMsg,
          availableEngines,
          ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
          updatedAt: new Date(now()).toISOString(),
        }
        failoverStateByRunId.set(runId, failoverSummary)
        syncCachedSnapshotFailover(runId, failoverSummary)
        void appendFlowDeckEvent(deps.dataDir, {
          event: 'coordinator_failover_exhausted',
          runId,
          planId: runRecord.planId,
          fromAgent: runRecord.coordinatorAgent,
          reasonCode,
          availableEngines,
        }).catch(() => {})
        if (deps.notifications) {
          await deps.notifications.notifyCoordinatorFailoverAttention({
            runId,
            kind: 'chain_exhausted',
            agent: runRecord.coordinatorAgent,
            reasonCode,
            detail: detailMsg,
            objective,
          }).catch(() => {})
        }
        await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})
        return {
          handled: true,
          action: 'chain_exhausted',
          runId,
          reasonCode,
          availableEngines,
          message: detailMsg,
        }
      }

      if (hopsToTry.length === 0) {
        if (reasonCode === 'successor_start_failed') {
          return markSuccessorStartFailed({
            runId,
            runRecord,
            objective,
            availableEngines,
            resendCount: args.resendCount ?? MAX_SUCCESSOR_HANDOFF_RESENDS,
            errorDetail: args.errorDetail,
          })
        }
        return markChainExhausted('协调者备用链已用尽，运行保持原样，请选一个引擎接替')
      }

      const nextGeneration = (Number.isInteger(runRecord.generation) ? runRecord.generation : 1) + 1
      let lastFailMessage = '启动接替协调者失败'

      for (const hop of hopsToTry) {
        const hopModel = hop.effectiveCliModel || (hop.model && hop.model !== 'auto' ? hop.model : undefined)
        const hopEffort = hop.effectiveCliEffort || (hop.effort && hop.effort !== 'auto' ? hop.effort : undefined)
        const handoffPrompt = buildCoordinatorHandoffPrompt({
          runId,
          planId: runRecord.planId,
          planDir,
          objective,
          generation: nextGeneration,
          fromAgent: runRecord.coordinatorAgent,
          toAgent: hop.agent,
          reasonCode,
          tasksSummary,
          openGates,
        })

        const launched = await launchAgent(
          {
            agent: hop.agent,
            worktreeSelector: `path:${workspace.path}`,
            workspacePath: workspace.path,
            prompt: handoffPrompt,
            surface: 'chat',
            effortSurface: hop.effortSurface,
            model: hopModel,
            effort: hopEffort,
            focus: false,
            hostId: workspace.hostId,
            workspaceKind: workspace.kind,
            promptSpillDir: path.join(deps.dataDir, 'prompts'),
          },
          deps.cliDeps,
        )

        if (launched.ok) {
          const doneAt = now()
          const newSessionId = extractCoordinatorSessionIdFromLaunch(launched.launch)
          if (newSessionId) {
            startedSuccessorSessions.delete(stripOrcaSessionPrefix(newSessionId))
          }
          await writePlanHandoffPrompt(planDir, handoffPrompt)
          const desiredTitle = `编排(接替 #${nextGeneration}): ${objective}`.slice(0, 48)
          let newChatRef: string | undefined
          if (newSessionId) {
            const renamed = await renameChatTab(
              { orcaSessionId: newSessionId, title: desiredTitle, hostId: workspace.hostId },
              deps.cliDeps,
            ).catch(() => ({ ok: false as const }))
            const chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle
            const registered = deps.chatRegistry.registerChat({
              orcaSessionId: newSessionId,
              title: chatTitle,
              agent: hop.agent,
              state: 'working',
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              runId,
              updatedAt: doneAt,
            })
            newChatRef = registered.chatRef
            deps.chatRegistry.bindChatToRun(registered.chatRef, runId)
          }

          // Mark OLD coordinator chat as 「已故障转移」 without stopping or deleting it (Spec §5.4)
          let oldChatRef = oldChat?.chatRef ?? runRecord.coordinatorChatRef ?? undefined
          if (!oldChat && runRecord.coordinatorSessionId) {
            const oldReg = deps.chatRegistry.registerChat({
              orcaSessionId: runRecord.coordinatorSessionId,
              title: `编排: ${objective}`.slice(0, 48),
              agent: runRecord.coordinatorAgent,
              state: 'done',
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              updatedAt: doneAt,
            })
            oldChatRef = oldReg.chatRef
          }
          if (oldChatRef) {
            deps.chatRegistry.markChatFailedOver(oldChatRef, {
              toChatRef: newChatRef,
              runId,
              at: doneAt,
            })
          }

          if (runRecord.coordinatorSessionId) {
            runRecordsBySessionId.delete(stripOrcaSessionPrefix(runRecord.coordinatorSessionId))
          }

          const updatedRunRecord: PlanRunRecord = {
            ...runRecord,
            coordinatorSessionId: newSessionId ?? runRecord.coordinatorSessionId,
            coordinatorChatRef: newChatRef ?? null,
            coordinatorAgent: hop.agent,
            hopIndex: hop.hopIndex,
            generation: nextGeneration,
            pinned: false,
            pinnedAgent: null,
            lastFailoverAt: new Date(doneAt).toISOString(),
          }
          await writePlanRunJson(planDir, updatedRunRecord)
          indexRunRecord(planDir, updatedRunRecord)

          const handoffRecord: CoordinatorHandoffRecord = {
            runId,
            planId: runRecord.planId,
            generation: nextGeneration,
            fromChat: oldChatRef || runRecord.coordinatorSessionId || 'unknown',
            toChat: newChatRef || newSessionId || 'unknown',
            fromAgent: runRecord.coordinatorAgent,
            toAgent: hop.agent,
            fromHopIndex: runRecord.hopIndex,
            toHopIndex: hop.hopIndex,
            reasonCode,
            resetsAt: resetsAtIso,
            at: new Date(doneAt).toISOString(),
            tasksSummary,
            openGates,
            trigger,
          }
          const { handoffPath } = await appendPlanHandoffJson(planDir, handoffRecord)

          settledRunCache.delete(runId)
          const failedOverChats = buildFailedOverChatSummaries(runId)
          const failoverSummary: CoordinatorFailoverSummary = {
            state: 'succeeded',
            generation: nextGeneration,
            coordinatorAgent: hop.agent,
            hopIndex: hop.hopIndex,
            pinned: false,
            reasonCode,
            resetsAt: resetsAtIso,
            fromAgent: runRecord.coordinatorAgent,
            toAgent: hop.agent,
            fromChatRef: oldChatRef ?? null,
            toChatRef: newChatRef ?? null,
            message: `已由 ${runRecord.coordinatorAgent} 故障转移至 ${hop.agent}（第 ${nextGeneration} 代）`,
            availableEngines,
            ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
            updatedAt: new Date(doneAt).toISOString(),
          }
          failoverStateByRunId.set(runId, failoverSummary)
          syncCachedSnapshotFailover(runId, failoverSummary)

          void appendFlowDeckEvent(deps.dataDir, {
            event: 'coordinator_succeeded',
            runId,
            planId: runRecord.planId,
            generation: nextGeneration,
            fromAgent: runRecord.coordinatorAgent,
            toAgent: hop.agent,
            reasonCode,
            trigger,
          }).catch(() => {})

          if (deps.notifications) {
            await deps.notifications.notifyCoordinatorSucceeded({
              runId,
              generation: nextGeneration,
              fromAgent: runRecord.coordinatorAgent,
              toAgent: hop.agent,
              reasonCode,
              objective,
            }).catch(() => {})
          }

          deps.onLaunched?.()
          await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})

          return {
            handled: true,
            action: 'handed_over',
            runId,
            reasonCode,
            generation: nextGeneration,
            fromAgent: runRecord.coordinatorAgent,
            toAgent: hop.agent,
            ...(newChatRef ? { chatRef: newChatRef } : {}),
            handoffPath,
            availableEngines,
            message: `协调者已故障转移：${runRecord.coordinatorAgent} → ${hop.agent}（第 ${nextGeneration} 代）`,
          }
        }

        lastFailMessage = launched.message
        if (launched.classification.uncertain || launched.pathBDecision.action === 'halt_uncertain') {
          const failedOverChats = buildFailedOverChatSummaries(runId)
          const failoverSummary: CoordinatorFailoverSummary = {
            state: 'uncertain_attention',
            generation: runRecord.generation,
            coordinatorAgent: runRecord.coordinatorAgent,
            hopIndex: runRecord.hopIndex,
            pinned: runRecord.pinned === true,
            reasonCode: launched.pathBDecision.reasonCode || 'uncertain',
            message: `启动接替协调者结果不确定（已硬停）：${launched.message}`,
            availableEngines,
            ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
            updatedAt: new Date(now()).toISOString(),
          }
          failoverStateByRunId.set(runId, failoverSummary)
          syncCachedSnapshotFailover(runId, failoverSummary)
          if (deps.notifications) {
            await deps.notifications.notifyCoordinatorFailoverAttention({
              runId,
              kind: 'uncertain',
              agent: hop.agent,
              reasonCode: launched.pathBDecision.reasonCode || 'uncertain',
              detail: launched.message,
              objective,
            }).catch(() => {})
          }
          await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})
          return {
            handled: true,
            action: 'uncertain_halted',
            runId,
            reasonCode,
            availableEngines,
            message: `接替协调者启动结果不确定（已硬停）：${launched.message}`,
          }
        }

        if (launched.pathBDecision.shouldAdvance) {
          if (launched.pathBDecision.writeCooldown && launched.pathBDecision.cooldownFailureKind && deps.cooldownStore) {
            await deps.cooldownStore.setCooldown({
              agent: hop.agent,
              model: hopModel ?? null,
              failureKind: launched.pathBDecision.cooldownFailureKind,
              detailText: launched.message,
              source: 'auto_prelaunch',
            }).catch(() => {})
            await Promise.resolve(deps.onCooldownMutated?.()).catch(() => {})
          }
          continue
        }
        break
      }

      if (reasonCode === 'successor_start_failed') {
        return markSuccessorStartFailed({
          runId,
          runRecord,
          objective,
          availableEngines,
          resendCount: args.resendCount ?? MAX_SUCCESSOR_HANDOFF_RESENDS,
          errorDetail: args.errorDetail ?? lastFailMessage,
        })
      }
      return markChainExhausted(`协调者备用链已用尽：${lastFailMessage}`)
    } finally {
      inFlightFailovers.delete(runId)
    }
  }

  async function handleCoordinatorProbeResult(
    probeResult: PassiveProbeResult,
    payload: PassiveProbeEventPayload,
  ): Promise<CoordinatorFailoverHandleResult> {
    const cleanSessionId = extractSessionIdFromPayload(payload, probeResult)
    if (!cleanSessionId) {
      return { handled: false, action: 'skipped', skippedReason: 'missing_session_id' }
    }

    const indexed = await findRunRecordBySessionId(cleanSessionId)
    if (!indexed) {
      return { handled: false, action: 'skipped', skippedReason: 'not_registered_coordinator' }
    }
    const { planDir, record } = indexed

    // Spec §5.1 + T6 boundary: NEVER trigger failover while `run.json` still has `runId: null`
    if (!record.runId) {
      return { handled: false, action: 'skipped', skippedReason: 'run_id_unreconciled' }
    }

    const existingChat = deps.chatRegistry.resolveChatByHandle(cleanSessionId)
    if (existingChat?.failedOver) {
      return { handled: false, action: 'skipped', runId: record.runId, skippedReason: 'already_failed_over' }
    }

    // Verify run still has open work (Spec §5.1) without ever reading Run inbox/check
    const openCheck = await inspectRunOpenWork(record.runId)
    if (!openCheck.ok) {
      return { handled: false, action: 'skipped', runId: record.runId, skippedReason: 'run_status_unavailable' }
    }
    if (!openCheck.hasOpenWork) {
      return { handled: false, action: 'skipped', runId: record.runId, skippedReason: 'no_open_work' }
    }

    const isFailoverSuccessor = Boolean(record.lastFailoverAt && record.lastFailoverAt.trim().length > 0)
    if (isFailoverSuccessor && payload?.mainAgent?.outcome === 'failure') {
      let hasAssistantMessage: boolean | undefined = startedSuccessorSessions.has(cleanSessionId)
        ? true
        : probeResult.hasAssistantMessage
      let fallbackErrorDetail: string | null = null

      if (hasAssistantMessage === undefined) {
        const directRead = await readStructuredAgentSession(
          { sessionId: cleanSessionId, limit: 5 },
          deps.cliDeps,
        ).catch(() => ({ ok: false as const, sessionId: cleanSessionId, messages: [], entries: [], reason: 'invalid_receipt' as const, message: '' }))
        if (directRead.ok) {
          const msgs = directRead.messages.length > 0 ? directRead.messages : directRead.entries
          hasAssistantMessage = hasAssistantTranscriptMessage(msgs, directRead.result)
          fallbackErrorDetail = extractTrailingErrorTextFromTranscript(msgs)
        }
      }

      if (hasAssistantMessage === true) {
        startedSuccessorSessions.add(cleanSessionId)
      } else if (
        hasAssistantMessage === false
        && !probeResult.applied
        && !probeResult.deduplicated
      ) {
        const planMeta = await readPlanMetaBestEffort(planDir)
        const objective = planMeta.objective || cachedSnapshot?.runs.find((r) => r.runId === record.runId)?.objective || record.planId
        const workspace = resolveTargetWorkspace(existingChat?.workspaceId, planMeta.workspaceDir)
        const { hops: allChainHops, availableEngines } = await compileCoordinatorFallbackHops(workspace?.path)
        const errorDetail = probeResult.detailText || fallbackErrorDetail || null

        const handoffFile = await readPlanHandoffJson(planDir)
        const resendCount = (handoffFile?.handoffs ?? []).filter(
          (h) => h.trigger === 'resend' && h.generation === record.generation,
        ).length

        if (resendCount < MAX_SUCCESSOR_HANDOFF_RESENDS) {
          if (inFlightFailovers.has(record.runId)) {
            return { handled: false, action: 'skipped', runId: record.runId, skippedReason: 'failover_in_flight' }
          }
          inFlightFailovers.add(record.runId)
          try {
            let handoffPrompt = await readPlanHandoffPrompt(planDir)
            if (!handoffPrompt) {
              handoffPrompt = buildCoordinatorHandoffPrompt({
                runId: record.runId,
                planId: record.planId,
                planDir,
                objective,
                generation: record.generation,
                fromAgent: record.coordinatorAgent,
                toAgent: record.coordinatorAgent,
                reasonCode: 'successor_start_failed',
                tasksSummary: openCheck.tasksSummary,
                openGates: openCheck.openGates,
              })
              await writePlanHandoffPrompt(planDir, handoffPrompt)
            }

            const sent = await sendChatMessage(
              {
                orcaSessionId: cleanSessionId,
                text: handoffPrompt,
                hostId: workspace?.hostId,
                promptSpillDir: path.join(deps.dataDir, 'prompts'),
              },
              deps.cliDeps,
            )
            if (!sent.ok) {
              return markSuccessorStartFailed({
                runId: record.runId,
                runRecord: record,
                objective,
                availableEngines,
                resendCount,
                errorDetail: sent.message || errorDetail,
                detailMsg: `接替者没有启动，补发交接提示词失败：${sent.message}`,
              })
            }

            const resendAt = now()
            const attempt = resendCount + 1
            const chatKey = existingChat?.chatRef || record.coordinatorChatRef || cleanSessionId
            const resendRecord: CoordinatorHandoffRecord = {
              runId: record.runId,
              planId: record.planId,
              generation: record.generation,
              fromChat: chatKey,
              toChat: chatKey,
              fromAgent: record.coordinatorAgent,
              toAgent: record.coordinatorAgent,
              fromHopIndex: record.hopIndex,
              toHopIndex: record.hopIndex,
              reasonCode: 'successor_start_failed',
              resetsAt: null,
              at: new Date(resendAt).toISOString(),
              tasksSummary: openCheck.tasksSummary,
              openGates: openCheck.openGates,
              trigger: 'resend',
              resendAttempt: attempt,
              ...(errorDetail ? { errorDetail } : {}),
            }
            const { handoffPath } = await appendPlanHandoffJson(planDir, resendRecord)

            settledRunCache.delete(record.runId)
            const failedOverChats = buildFailedOverChatSummaries(record.runId)
            const prevFailover = failoverStateByRunId.get(record.runId)
            const failoverSummary: CoordinatorFailoverSummary = {
              ...(prevFailover ?? {
                state: 'succeeded' as const,
                generation: record.generation,
                coordinatorAgent: record.coordinatorAgent,
                hopIndex: record.hopIndex,
                pinned: record.pinned === true,
              }),
              state: 'succeeded',
              generation: record.generation,
              coordinatorAgent: record.coordinatorAgent,
              hopIndex: record.hopIndex,
              pinned: record.pinned === true,
              reasonCode: 'successor_start_failed',
              resendCount: attempt,
              message: `接替者没有启动，已补发交接提示词（第 ${attempt} 次）`,
              availableEngines,
              ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
              updatedAt: new Date(resendAt).toISOString(),
            }
            failoverStateByRunId.set(record.runId, failoverSummary)
            syncCachedSnapshotFailover(record.runId, failoverSummary)

            void appendFlowDeckEvent(deps.dataDir, {
              event: 'coordinator_handoff_resent',
              runId: record.runId,
              planId: record.planId,
              generation: record.generation,
              agent: record.coordinatorAgent,
              resendAttempt: attempt,
              ...(errorDetail ? { errorDetail } : {}),
            }).catch(() => {})

            if (deps.notifications) {
              const scopePrefix = objective ? `${objective.slice(0, 40)}：` : ''
              await deps.notifications.notify({
                kind: 'coordinator_failover_attention',
                key: `${record.runId}:successor_resend:gen:${record.generation}:attempt:${attempt}`,
                title: `接替者没有启动，已补发交接提示词（第 ${attempt} 次）`,
                body: `${scopePrefix}${record.coordinatorAgent} 头一轮未启动，已原样补发交接提示词（第 ${attempt}/${MAX_SUCCESSOR_HANDOFF_RESENDS} 次）${errorDetail ? `（${errorDetail}）` : ''}`.slice(0, 240),
              }).catch(() => {})
            }

            await Promise.resolve(deps.onCoordinatorFailoverChanged?.(record.runId)).catch(() => {})
            return {
              handled: true,
              action: 'resent',
              runId: record.runId,
              reasonCode: 'successor_start_failed',
              generation: record.generation,
              resendAttempt: attempt,
              handoffPath,
              availableEngines,
              message: `接替者没有启动，已补发交接提示词（第 ${attempt} 次）`,
            }
          } finally {
            inFlightFailovers.delete(record.runId)
          }
        }

        // Resends exhausted (>= MAX_SUCCESSOR_HANDOFF_RESENDS)
        const existingState = failoverStateByRunId.get(record.runId)
        if (
          existingState?.state === 'successor_start_failed'
          && existingState.generation === record.generation
        ) {
          return {
            handled: false,
            action: 'skipped',
            runId: record.runId,
            skippedReason: 'successor_start_failed_already_stopped',
          }
        }

        if (record.pinned !== true) {
          const coolSnap = deps.cooldownStore ? await deps.cooldownStore.getSnapshot().catch(() => null) : null
          const at = now()
          const currentAgent = record.coordinatorAgent.trim().toLowerCase()
          const hasNextEligibleHop = allChainHops.some((hop) => {
            if (hop.hopIndex <= record.hopIndex) return false
            if (hop.agent.trim().toLowerCase() === currentAgent) return false
            const coolCheck = checkHopCooldownFromSnapshot(
              coolSnap,
              { agent: hop.agent, model: hop.model },
              at,
            )
            return !coolCheck.cooled
          })
          if (hasNextEligibleHop) {
            return performCoordinatorFailover({
              runId: record.runId,
              planDir,
              runRecord: record,
              reasonCode: 'successor_start_failed',
              resetsAtMs: null,
              tasksSummary: openCheck.tasksSummary,
              openGates: openCheck.openGates,
              trigger: 'auto',
              minHopIndex: record.hopIndex + 1,
              errorDetail,
              resendCount,
            })
          }
        }

        return markSuccessorStartFailed({
          runId: record.runId,
          runRecord: record,
          objective,
          availableEngines,
          resendCount,
          errorDetail,
        })
      }
    }

    const decision = classifyCoordinatorFailoverDecision({
      outcome: payload?.mainAgent?.outcome ?? 'failure',
      mainAgentState: payload?.mainAgent?.state ?? null,
      reasonKind: probeResult.reasonKind ?? probeResult.entry?.reasonKind ?? null,
      scope: probeResult.classificationScope ?? probeResult.entry?.scope ?? null,
      glmCode: probeResult.glmCode ?? null,
      resetsAtMs: probeResult.resetsAtMs ?? null,
      detailText: probeResult.detailText ?? probeResult.entry?.message ?? null,
      skippedReason: probeResult.skippedReason,
      applied: probeResult.applied || probeResult.deduplicated === true,
    })

    if (decision.action === 'ignore') {
      return { handled: false, action: 'skipped', runId: record.runId, skippedReason: decision.reasonCode }
    }

    if (decision.action === 'cooldown_only') {
      return {
        handled: true,
        action: 'cooldown_only',
        runId: record.runId,
        reasonCode: decision.reasonCode,
        message: decision.detail,
      }
    }

    const planMeta = await readPlanMetaBestEffort(planDir)
    const objective = planMeta.objective || cachedSnapshot?.runs.find((r) => r.runId === record.runId)?.objective || record.planId
    const workspace = resolveTargetWorkspace(existingChat?.workspaceId, planMeta.workspaceDir)
    const { availableEngines } = await compileCoordinatorFallbackHops(workspace?.path)

    if (decision.action === 'notify_uncertain') {
      const failedOverChats = buildFailedOverChatSummaries(record.runId)
      const failoverSummary: CoordinatorFailoverSummary = {
        state: 'uncertain_attention',
        generation: record.generation,
        coordinatorAgent: record.coordinatorAgent,
        hopIndex: record.hopIndex,
        pinned: record.pinned === true,
        reasonCode: decision.reasonCode,
        message: decision.detail,
        availableEngines,
        ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
        updatedAt: new Date(now()).toISOString(),
      }
      failoverStateByRunId.set(record.runId, failoverSummary)
      syncCachedSnapshotFailover(record.runId, failoverSummary)
      if (deps.notifications) {
        await deps.notifications.notifyCoordinatorFailoverAttention({
          runId: record.runId,
          kind: 'uncertain',
          agent: record.coordinatorAgent,
          reasonCode: decision.reasonCode,
          detail: decision.detail,
          objective,
        }).catch(() => {})
      }
      await Promise.resolve(deps.onCoordinatorFailoverChanged?.(record.runId)).catch(() => {})
      return {
        handled: true,
        action: 'notify_uncertain',
        runId: record.runId,
        reasonCode: decision.reasonCode,
        availableEngines,
        message: decision.detail,
      }
    }

    // Action === 'failover': ensure cooldown is written FIRST before selecting the next hop (Spec §5.1, ADR-0014 #2)
    if (deps.cooldownStore && !probeResult.applied && !probeResult.deduplicated) {
      const glmSig = probeResult.detailText ? parseGlmQuotaSignal(probeResult.detailText) : null
      await deps.cooldownStore.setCooldown({
        agent: probeResult.agent || record.coordinatorAgent,
        failureKind: probeResult.failureKind || 'providerFrame',
        detailText: probeResult.detailText || decision.detail,
        resetsAt: decision.resetsAtMs ?? glmSig?.resetsAtMs ?? null,
        orcaSessionId: cleanSessionId,
        source: 'auto_structured',
      }).catch(() => {})
      await Promise.resolve(deps.onCooldownMutated?.()).catch(() => {})
    }

    if (record.pinned === true) {
      const failedOverChats = buildFailedOverChatSummaries(record.runId)
      const failoverSummary: CoordinatorFailoverSummary = {
        state: 'pinned_blocked',
        generation: record.generation,
        coordinatorAgent: record.coordinatorAgent,
        hopIndex: record.hopIndex,
        pinned: true,
        reasonCode: decision.reasonCode,
        resetsAt: decision.resetsAtMs ? new Date(decision.resetsAtMs).toISOString() : null,
        message: `当前引擎 ${record.coordinatorAgent} 已钉住，未自动故障转移（${decision.reasonCode}）`,
        availableEngines,
        ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
        updatedAt: new Date(now()).toISOString(),
      }
      failoverStateByRunId.set(record.runId, failoverSummary)
      syncCachedSnapshotFailover(record.runId, failoverSummary)
      if (deps.notifications) {
        await deps.notifications.notifyCoordinatorFailoverAttention({
          runId: record.runId,
          kind: 'pinned_blocked',
          agent: record.coordinatorAgent,
          reasonCode: decision.reasonCode,
          detail: decision.detail,
          objective,
        }).catch(() => {})
      }
      await Promise.resolve(deps.onCoordinatorFailoverChanged?.(record.runId)).catch(() => {})
      return {
        handled: true,
        action: 'pinned_blocked',
        runId: record.runId,
        reasonCode: decision.reasonCode,
        availableEngines,
        message: `当前引擎 ${record.coordinatorAgent} 已钉住，未自动故障转移`,
      }
    }

    return performCoordinatorFailover({
      runId: record.runId,
      planDir,
      runRecord: record,
      reasonCode: decision.reasonCode,
      resetsAtMs: decision.resetsAtMs,
      tasksSummary: openCheck.tasksSummary,
      openGates: openCheck.openGates,
      trigger: 'auto',
    })
  }

  async function handleCoordinatorUncertainOutcome(
    payload: PassiveProbeEventPayload,
  ): Promise<CoordinatorFailoverHandleResult> {
    const outcome = typeof payload?.mainAgent?.outcome === 'string' ? payload.mainAgent.outcome.trim().toLowerCase() : ''
    if (outcome !== 'unconfirmed' && outcome !== 'interruption' && outcome !== 'cancellation') {
      return { handled: false, action: 'skipped', skippedReason: 'outcome_not_uncertain' }
    }
    return handleCoordinatorProbeResult(
      {
        probed: false,
        applied: false,
        skippedReason: outcome,
        source: null,
        entry: null,
        sessionId: extractSessionIdFromPayload(payload) || null,
      },
      payload,
    )
  }

  // W2-6 (#180): 用量轮询的观察名单 —— 仅保留协调者在 claude/GLM 上、未钉住、仍有未完成工作的运行。
  // 已切到反重力或其他引擎的运行会因 coordinatorAgent 不再是 'claude' 而自然退出轮询。
  async function listQuotaWatchRuns(): Promise<readonly UsageQuotaWatchRun[]> {
    const snap = await snapshot().catch(() => null)
    if (!snap?.available) return []
    const runs: UsageQuotaWatchRun[] = []
    for (const run of snap.runs) {
      const agent = typeof run.coordinatorAgent === 'string' ? run.coordinatorAgent.trim().toLowerCase() : ''
      if (agent !== 'claude') continue
      if (run.coordinatorPinned === true) continue
      if (!run.runId) continue
      const counts = run.counts
      const openTasks = counts.totalTasks - counts.completedTasks - counts.failedTasks
      if (!(openTasks > 0 || counts.activeWorkers > 0 || counts.pendingGates > 0)) continue
      runs.push({ runId: run.runId, coordinatorAgent: agent })
    }
    return runs
  }

  // W2-6 (#180): 主动用量触发 —— 先写 Agent 级冷却（nextResetTime 优先），再复用 §5.1 的协调者交接流程。
  async function handleQuotaUsageHandoff(params: {
    readonly runId: string
    readonly percentage: number
    readonly resetsAtMs: number | null
  }): Promise<CoordinatorFailoverHandleResult> {
    const runId = typeof params.runId === 'string' ? params.runId.trim() : ''
    if (!runId) return { handled: false, action: 'skipped', skippedReason: 'missing_run_id' }
    const indexed = await findRunRecordByRunId(runId)
    if (!indexed) return { handled: false, action: 'skipped', runId, skippedReason: 'not_registered_coordinator' }
    const { planDir, record } = indexed
    if (!record.runId) {
      return { handled: false, action: 'skipped', runId, skippedReason: 'run_id_unreconciled' }
    }
    const existingChat =
      (record.coordinatorSessionId ? deps.chatRegistry.resolveChatByHandle(record.coordinatorSessionId) : null)
      || deps.chatRegistry.resolveChatByRun(runId)
    if (existingChat?.failedOver) {
      return { handled: false, action: 'skipped', runId, skippedReason: 'already_failed_over' }
    }
    const openCheck = await inspectRunOpenWork(record.runId)
    if (!openCheck.ok) {
      return { handled: false, action: 'skipped', runId, skippedReason: 'run_status_unavailable' }
    }
    if (!openCheck.hasOpenWork) {
      return { handled: false, action: 'skipped', runId, skippedReason: 'no_open_work' }
    }

    const reasonCode = 'glm_quota_80'
    const detailText = `GLM 用量轮询：token 额度达到 ${params.percentage}%（≥80%），提前交接给反重力协调者`

    // 先冷却再交接（Spec §5.1, ADR-0014 #2）；resetsAt 以接口 nextResetTime 为准，缺省交给冷却库默认 TTL。
    // failureKind 用 usageLimitReached：分类矩阵把它直接判为 agent 级 usage_limit，不依赖错误文本匹配。
    if (deps.cooldownStore) {
      await deps.cooldownStore.setCooldown({
        agent: record.coordinatorAgent || 'claude',
        failureKind: 'usageLimitReached',
        detailText,
        resetsAt: params.resetsAtMs ?? null,
        orcaSessionId: record.coordinatorSessionId || undefined,
        source: 'auto_quota_poll',
      }).catch(() => {})
      await Promise.resolve(deps.onCooldownMutated?.()).catch(() => {})
    }

    if (record.pinned === true) {
      const planMeta = await readPlanMetaBestEffort(planDir)
      const workspace = resolveTargetWorkspace(existingChat?.workspaceId, planMeta.workspaceDir)
      const { availableEngines } = await compileCoordinatorFallbackHops(workspace?.path)
      const failedOverChats = buildFailedOverChatSummaries(record.runId)
      const failoverSummary: CoordinatorFailoverSummary = {
        state: 'pinned_blocked',
        generation: record.generation,
        coordinatorAgent: record.coordinatorAgent,
        hopIndex: record.hopIndex,
        pinned: true,
        reasonCode,
        resetsAt: params.resetsAtMs ? new Date(params.resetsAtMs).toISOString() : null,
        message: `当前引擎 ${record.coordinatorAgent} 已钉住，未自动故障转移（${reasonCode}）`,
        availableEngines,
        ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
        updatedAt: new Date(now()).toISOString(),
      }
      failoverStateByRunId.set(record.runId, failoverSummary)
      syncCachedSnapshotFailover(record.runId, failoverSummary)
      if (deps.notifications) {
        await deps.notifications.notifyCoordinatorFailoverAttention({
          runId: record.runId,
          kind: 'pinned_blocked',
          agent: record.coordinatorAgent,
          reasonCode,
          detail: detailText,
          objective: planMeta.objective || record.planId,
        }).catch(() => {})
      }
      await Promise.resolve(deps.onCoordinatorFailoverChanged?.(record.runId)).catch(() => {})
      return {
        handled: true,
        action: 'pinned_blocked',
        runId: record.runId,
        reasonCode,
        availableEngines,
        message: `当前引擎 ${record.coordinatorAgent} 已钉住，未自动故障转移（${reasonCode}）`,
      }
    }

    return performCoordinatorFailover({
      runId: record.runId,
      planDir,
      runRecord: record,
      reasonCode,
      resetsAtMs: params.resetsAtMs ?? null,
      tasksSummary: openCheck.tasksSummary,
      openGates: openCheck.openGates,
      trigger: 'auto',
    })
  }

  async function sendCoordinatorInstruction(params: {
    readonly runId: string
    readonly text: string
    readonly wait?: boolean
    readonly waitTimeoutSeconds?: number
    readonly now?: boolean
  }): Promise<SendAndWaitChatMessageResult> {
    const runId = typeof params.runId === 'string' ? params.runId.trim() : ''
    const text = typeof params.text === 'string' ? params.text.trim() : ''
    if (!runId || !text) {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'invalid_params',
        message: 'runId and non-empty text are required',
      }
    }
    const indexed = await findRunRecordByRunId(runId)
    const coordChat = deps.chatRegistry.resolveChatByRun(runId)
    const targetSessionId = indexed?.record.coordinatorSessionId || coordChat?.orcaSessionId || ''
    if (!targetSessionId) {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'invalid_params',
        message: '未找到该 Run 关联的协调者会话 ID',
      }
    }
    return sendAndWaitChatMessage(
      {
        orcaSessionId: targetSessionId,
        text,
        now: params.now !== false,
        wait: params.wait !== false,
        waitTimeoutSeconds: params.waitTimeoutSeconds,
        promptSpillDir: path.join(deps.dataDir, 'prompts'),
      },
      deps.cliDeps,
    )
  }

  async function steer(req: OrchestrationSteerRequest): Promise<OrchestrationSteerResult> {
    const runId = typeof req?.runId === 'string' ? req.runId.trim() : ''
    const rawText = typeof req?.text === 'string' ? req.text.trim() : ''
    if (!runId) {
      return { ok: false, status: 'invalid_input', runId, message: 'runId 不能为空' }
    }

    // Spec §5.4 & ADR-0014 #8: 「钉住当前引擎」 (zero `--from`, zero CLI calls)
    if (req.kind === 'pin_coordinator_engine') {
      if (runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'pin_coordinator_engine',
          message: '运行尚未对账出真实 runId，请稍后再钉住协调者引擎',
        }
      }
      const indexed = await findRunRecordByRunId(runId)
      const prevState = failoverStateByRunId.get(runId)
      const currentPinned = indexed ? indexed.record.pinned === true : prevState?.pinned === true
      const nextPinned = typeof req.pinned === 'boolean' ? req.pinned : !currentPinned
      const coordAgent =
        indexed?.record.coordinatorAgent
        || prevState?.coordinatorAgent
        || deps.chatRegistry.resolveChatByRun(runId)?.agent
        || 'claude'

      if (indexed) {
        const updatedRecord: PlanRunRecord = {
          ...indexed.record,
          pinned: nextPinned,
          pinnedAgent: nextPinned ? coordAgent : null,
        }
        await writePlanRunJson(indexed.planDir, updatedRecord)
        indexRunRecord(indexed.planDir, updatedRecord)
      }

      const failedOverChats = buildFailedOverChatSummaries(runId)
      const failoverSummary: CoordinatorFailoverSummary = {
        ...(prevState ?? {
          state: 'active',
          generation: indexed?.record.generation ?? 1,
          coordinatorAgent: coordAgent,
          hopIndex: indexed?.record.hopIndex ?? 0,
        }),
        pinned: nextPinned,
        ...(prevState?.state === 'pinned_blocked' && !nextPinned ? { state: 'active' } : {}),
        ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
        updatedAt: new Date(now()).toISOString(),
      }
      failoverStateByRunId.set(runId, failoverSummary)
      syncCachedSnapshotFailover(runId, failoverSummary)
      settledRunCache.delete(runId)
      await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})

      return {
        ok: true,
        status: 'pinned',
        runId,
        mode: 'pin_coordinator_engine',
        pinned: nextPinned,
        message: nextPinned
          ? `已钉住当前协调者引擎（${coordAgent}），不会自动故障转移`
          : `已取消钉住（${coordAgent}），恢复自动故障转移`,
      }
    }

    // Spec §5.1 & §5.4 & ADR-0014 #8: 「立即接替」 / 「选一个引擎接替」 (zero `--from`)
    if (req.kind === 'handover_coordinator_now') {
      if (runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'handover_coordinator_now',
          message: '运行尚未对账出真实 runId，暂不能执行协调者交接',
        }
      }
      const indexed = await findRunRecordByRunId(runId)
      if (!indexed || !indexed.record.runId) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'handover_coordinator_now',
          message: '未找到已绑定 runId 的运行记录（run.json），无法执行协调者交接',
        }
      }

      const openCheck = await inspectRunOpenWork(runId)
      const handover = await performCoordinatorFailover({
        runId,
        planDir: indexed.planDir,
        runRecord: indexed.record,
        reasonCode: (typeof req.reasonCode === 'string' && req.reasonCode.trim()) || 'manual_handover',
        resetsAtMs: null,
        tasksSummary: openCheck.tasksSummary,
        openGates: openCheck.openGates,
        trigger: 'manual',
        targetAgent: typeof req.targetAgent === 'string' && req.targetAgent.trim() ? req.targetAgent.trim() : undefined,
      })

      if (handover.action === 'handed_over') {
        return {
          ok: true,
          status: 'handed_over',
          runId,
          mode: 'handover_coordinator_now',
          ...(handover.chatRef ? { chatRef: handover.chatRef } : {}),
          generation: handover.generation,
          fromAgent: handover.fromAgent,
          toAgent: handover.toAgent,
          handoffPath: handover.handoffPath,
          ...(handover.availableEngines ? { availableEngines: [...handover.availableEngines] } : {}),
          message: handover.message,
        }
      }

      if (handover.action === 'chain_exhausted') {
        return {
          ok: false,
          status: 'chain_exhausted',
          runId,
          mode: 'handover_coordinator_now',
          ...(handover.availableEngines ? { availableEngines: [...handover.availableEngines] } : {}),
          message: handover.message || '协调者备用链已用尽，请选一个已配置引擎接替',
        }
      }

      if (handover.action === 'uncertain_halted') {
        return {
          ok: false,
          status: 'uncertain_halted',
          runId,
          mode: 'handover_coordinator_now',
          ...(handover.availableEngines ? { availableEngines: [...handover.availableEngines] } : {}),
          message: handover.message || '接替协调者启动结果不确定，已硬停',
        }
      }

      if (handover.skippedReason === 'unconfigured_target_agent') {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'handover_coordinator_now',
          ...(handover.availableEngines ? { availableEngines: [...handover.availableEngines] } : {}),
          message: handover.message || '目标引擎不在协调者备用链中',
        }
      }

      return {
        ok: false,
        status: 'relay_failed',
        runId,
        mode: 'handover_coordinator_now',
        message: handover.message || '执行协调者交接失败',
      }
    }

    // T12 (#173): 「补发交接提示词」 — resend verbatim `<planDir>/handoff-prompt.md` via `agent send` (zero `--from`)
    if (req.kind === 'resend_coordinator_handoff') {
      if (runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'resend_coordinator_handoff',
          message: '运行尚未对账出真实 runId，暂不能补发交接提示词',
        }
      }
      const indexed = await findRunRecordByRunId(runId)
      if (!indexed || !indexed.record.runId || !indexed.record.coordinatorSessionId) {
        return {
          ok: false,
          status: 'no_coordinator',
          runId,
          mode: 'resend_coordinator_handoff',
          message: '未找到该运行关联的接替协调者会话，无法补发交接提示词',
        }
      }
      const handoffPrompt = await readPlanHandoffPrompt(indexed.planDir)
      if (!handoffPrompt) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          mode: 'resend_coordinator_handoff',
          message: '未找到已落盘的交接提示词（handoff-prompt.md）',
        }
      }
      const planMeta = await readPlanMetaBestEffort(indexed.planDir)
      const targetChat =
        (indexed.record.coordinatorChatRef ? deps.chatRegistry.resolveChatByRef(indexed.record.coordinatorChatRef) : null)
        || deps.chatRegistry.resolveChatByHandle(indexed.record.coordinatorSessionId)
        || deps.chatRegistry.resolveChatByRun(runId)
      const workspace = resolveTargetWorkspace(targetChat?.workspaceId, planMeta.workspaceDir)
      const sent = await sendChatMessage(
        {
          orcaSessionId: indexed.record.coordinatorSessionId,
          text: handoffPrompt,
          hostId: workspace?.hostId,
          promptSpillDir: path.join(deps.dataDir, 'prompts'),
        },
        deps.cliDeps,
      )
      if (!sent.ok) {
        return {
          ok: false,
          status: 'relay_failed',
          runId,
          mode: 'resend_coordinator_handoff',
          ...(targetChat?.chatRef ? { chatRef: targetChat.chatRef } : {}),
          message: sent.message,
        }
      }

      const openCheck = await inspectRunOpenWork(runId)
      const handoffFile = await readPlanHandoffJson(indexed.planDir)
      const prevResends = (handoffFile?.handoffs ?? []).filter(
        (h) => h.trigger === 'resend' && h.generation === indexed.record.generation,
      ).length
      const attempt = prevResends + 1
      const resendAt = now()
      const chatKey = targetChat?.chatRef || indexed.record.coordinatorChatRef || indexed.record.coordinatorSessionId
      const resendRecord: CoordinatorHandoffRecord = {
        runId,
        planId: indexed.record.planId,
        generation: indexed.record.generation,
        fromChat: chatKey,
        toChat: chatKey,
        fromAgent: indexed.record.coordinatorAgent,
        toAgent: indexed.record.coordinatorAgent,
        fromHopIndex: indexed.record.hopIndex,
        toHopIndex: indexed.record.hopIndex,
        reasonCode: 'successor_start_failed',
        resetsAt: null,
        at: new Date(resendAt).toISOString(),
        tasksSummary: openCheck.tasksSummary,
        openGates: openCheck.openGates,
        trigger: 'resend',
        resendAttempt: attempt,
      }
      const { handoffPath } = await appendPlanHandoffJson(indexed.planDir, resendRecord)

      settledRunCache.delete(runId)
      const prevState = failoverStateByRunId.get(runId)
      const failedOverChats = buildFailedOverChatSummaries(runId)
      const failoverSummary: CoordinatorFailoverSummary = {
        ...(prevState ?? {
          state: 'succeeded' as const,
          generation: indexed.record.generation,
          coordinatorAgent: indexed.record.coordinatorAgent,
          hopIndex: indexed.record.hopIndex,
          pinned: indexed.record.pinned === true,
        }),
        state: 'succeeded',
        generation: indexed.record.generation,
        coordinatorAgent: indexed.record.coordinatorAgent,
        hopIndex: indexed.record.hopIndex,
        pinned: indexed.record.pinned === true,
        reasonCode: 'successor_start_failed',
        resendCount: attempt,
        message: `已手动补发交接提示词（第 ${attempt} 次）`,
        ...(failedOverChats.length > 0 ? { failedOverChats } : {}),
        updatedAt: new Date(resendAt).toISOString(),
      }
      failoverStateByRunId.set(runId, failoverSummary)
      syncCachedSnapshotFailover(runId, failoverSummary)

      void appendFlowDeckEvent(deps.dataDir, {
        event: 'coordinator_handoff_resent',
        runId,
        planId: indexed.record.planId,
        generation: indexed.record.generation,
        agent: indexed.record.coordinatorAgent,
        resendAttempt: attempt,
        manual: true,
      }).catch(() => {})

      await Promise.resolve(deps.onCoordinatorFailoverChanged?.(runId)).catch(() => {})

      return {
        ok: true,
        status: 'sent',
        runId,
        mode: 'resend_coordinator_handoff',
        ...(targetChat?.chatRef ? { chatRef: targetChat.chatRef } : {}),
        ...(sent.requestId ? { requestId: sent.requestId } : {}),
        generation: indexed.record.generation,
        resendAttempt: attempt,
        handoffPath,
        message: `已补发交接提示词（第 ${attempt} 次）`,
      }
    }

    let coordChat = deps.chatRegistry.resolveChatByRun(runId)
    if (!coordChat && runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
      const pendingId = runId.slice(PENDING_COORDINATOR_RUN_PREFIX.length)
      const pending = pendingLaunches.find((p) => p.id === pendingId)
      if (pending?.chatRef) {
        coordChat = deps.chatRegistry.resolveChatByRef(pending.chatRef)
      }
    }
    if (!coordChat) {
      return {
        ok: false,
        status: 'no_coordinator',
        runId,
        message: '未找到该编排 Run 关联的本机 Coordinator Chat 会话',
      }
    }

    // Spec §4.3: Wrong/missing member skill -> send ONE follow-up line to the SAME Worker, NEVER create a new task.
    if (req.kind === 'skill_followup') {
      const dispatchId = typeof req.dispatchId === 'string' ? req.dispatchId.trim() : ''
      const skillKey = typeof req.skillKey === 'string' ? req.skillKey.trim() : ''
      if (!dispatchId) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          message: 'skill 加载补充指令必须指定目标 Worker 的 dispatchId',
        }
      }
      if (!rawText && !skillKey) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          message: '请填写补充说明或选择要加载的成员 skill',
        }
      }
      const ticketKey = typeof req.ticketKey === 'string' ? req.ticketKey.trim() : ''
      const followUpCommand = buildSkillFollowUpCommand({
        dispatchId,
        ticketKey: ticketKey || null,
        skillKey: skillKey || null,
        text: rawText || null,
        environment: 'local',
      })
      const steerPrompt = [
        `[维护者 skill 补充指令 · 不新建任务 · dispatchId=${dispatchId}${ticketKey ? ` · ticket=#${ticketKey}` : ''}]`,
        '仅成员 skill 加载不对：不要取消旧任务，不要新建任务，请直接向同一个 Worker 执行以下补充命令：',
        followUpCommand,
      ].join('\n')

      const res = await sendChatMessage(
        {
          orcaSessionId: coordChat.orcaSessionId,
          text: steerPrompt,
          now: req.now !== false,
          promptSpillDir: path.join(deps.dataDir, 'prompts'),
        },
        deps.cliDeps,
      )
      if (!res.ok) {
        return {
          ok: false,
          status: 'relay_failed',
          runId,
          chatRef: coordChat.chatRef,
          mode: 'skill_followup_same_worker',
          followUpCommand,
          message: res.message,
        }
      }
      return {
        ok: true,
        status: 'sent',
        runId,
        chatRef: coordChat.chatRef,
        ...(res.requestId ? { requestId: res.requestId } : {}),
        mode: 'skill_followup_same_worker',
        followUpCommand,
        message: `已发送同 Worker skill 补充指令（dispatch:${dispatchId}，不新建任务）`,
      }
    }

    // Spec §4.3: Wrong department re-dispatch -> SAME ticket, preserve write permission (never relax),
    // body unchanged except assignment, cancel old task, create NEW task (never `--retry-of`), re-run P1–P7.
    if (req.kind === 'redispatch_assignment') {
      const ticketKey = (
        (typeof req.ticketKey === 'string' ? req.ticketKey.trim() : '') ||
        (typeof req.ticket?.ticketKey === 'string' ? req.ticket.ticketKey.trim() : '')
      )
      if (!ticketKey) {
        return {
          ok: false,
          status: 'invalid_input',
          runId,
          message: '改归属重派必须指定 ticketKey',
        }
      }
      const requestedRoleKey = (
        (typeof req.roleKey === 'string' ? req.roleKey.trim() : '') ||
        (typeof req.ticket?.roleKey === 'string' ? req.ticket.roleKey.trim() : '') ||
        'default'
      )

      const runInSnap = cachedSnapshot?.runs.find((r) => r.runId === runId)
      const activeTasksForTicketInRun = (runInSnap?.tasks ?? []).filter(
        (t) =>
          t.ticketKey === ticketKey &&
          t.title.trim() !== DECISION_WAIT_TASK_TITLE &&
          !SETTLED_TASK_STATUSES.has(String(t.status ?? '').trim().toLowerCase()),
      )
      const oldTaskId =
        (typeof req.taskId === 'string' && req.taskId.trim()) ||
        activeTasksForTicketInRun[0]?.id ||
        ''
      const matchedWorker = (runInSnap?.workers ?? []).find(
        (w) =>
          (oldTaskId && w.taskId === oldTaskId) ||
          (w.ticketKey === ticketKey && w.liveness === 'live'),
      )
      const oldDispatchId =
        (typeof req.dispatchId === 'string' && req.dispatchId.trim()) ||
        matchedWorker?.dispatchId ||
        ''

      const ticketNode = req.ticket ?? {
        ticketKey,
        title: activeTasksForTicketInRun[0]?.title || `Ticket #${ticketKey}`,
      }

      const workspace = resolveTargetWorkspace(undefined, req.cwd)
      const cwd = (typeof req.cwd === 'string' && req.cwd.trim()) || workspace?.path || ''
      const hostKind = classifyHostKind(workspace?.hostId ?? 'local')
      const isGitRepo = workspace ? workspace.kind !== 'folder' : true
      const config = deps.getConfig ? await Promise.resolve(deps.getConfig()) : createDefaultFlowDeckConfigV1()
      const workspacePreset = cwd && deps.getWorkspacePreset
        ? await Promise.resolve(deps.getWorkspacePreset(cwd)).catch(() => null)
        : null
      const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(config, workspacePreset)
      const { level: effectiveLeanLevel } = resolveEffectiveLeanCodingLevel({
        config,
        workspacePreset,
      })

      // Spec §4.3: NEVER relax write permission during assignment re-dispatch.
      // Permission strictly follows the ticket's labels/type (readonly tickets stay readonly).
      const writeTools = inferTicketWriteTools({
        labels: ticketNode.labels,
        ticketKind: ticketNode.ticketKind,
        ...(ticketNode.enableWriteTools === false ? { enableWriteTools: false } : {}),
      })

      const [agentCatalog, roster] = await Promise.all([
        deps.getAgentCatalog ? deps.getAgentCatalog().catch(() => null) : Promise.resolve(null),
        smartRoutingEffective
          ? (deps.promptRegistry ?? createPromptRegistry({ dataDir: deps.dataDir })).loadRoster({
              config,
              workspaceDir: hostKind === 'local' && cwd ? path.resolve(cwd) : null,
              allowWorkspaceOverrides: hostKind === 'local',
            })
          : Promise.resolve(null),
      ])

      const demandTicket: DemandTicketInput = {
        ticketKey,
        title: ticketNode.title,
        ...(ticketNode.body ? { body: ticketNode.body } : {}),
        ...(ticketNode.labels ? { labels: ticketNode.labels } : {}),
        ...(ticketNode.deps ? { deps: ticketNode.deps } : {}),
        ...(ticketNode.url ? { url: ticketNode.url } : {}),
        ...(ticketNode.files ? { files: ticketNode.files } : {}),
        ...(ticketNode.declaredChecks !== undefined ? { declaredChecks: ticketNode.declaredChecks } : {}),
        ...(ticketNode.installDepsCommand ? { installDepsCommand: ticketNode.installDepsCommand } : {}),
        ...(ticketNode.ticketKind ? { ticketKind: ticketNode.ticketKind } : {}),
        ...(ticketNode.agent ? { agent: ticketNode.agent } : {}),
        ...(ticketNode.track ? { track: ticketNode.track } : {}),
        roleKey: requestedRoleKey,
        enableWriteTools: writeTools,
      }

      const trackResult = smartRoutingEffective
        ? classifyDemandTrack(demandTicket)
        : { track: 'balanced' as const, source: 'context_default' as const }
      const roleResult = smartRoutingEffective && roster
        ? matchDemandRole({
            ticket: demandTicket,
            track: trackResult.track,
            members: roster.members,
            index: roster.index,
            departmentIndex: roster.departmentIndex,
            memberSkills: roster.memberSkills,
          })
        : null

      const registry = deps.promptRegistry ?? createPromptRegistry({ dataDir: deps.dataDir })
      let personaMarkdown: string | undefined
      let personaPath: string | undefined
      if (smartRoutingEffective && roleResult) {
        if (roleResult.assignment.kind === 'department' && roleResult.assignment.department) {
          personaMarkdown = buildDepartmentRolePrompt(roleResult.assignment.department)
          personaPath = registry.departmentsIndexPath
        } else {
          const persona = await registry.readPersonaMarkdown(roleResult.member)
          personaMarkdown = persona.markdown
          personaPath = persona.personaPath
        }
      }

      let readonlyManifest = null
      if (!writeTools && hostKind === 'local' && cwd) {
        const manifestCache = deps.manifestCache ?? createWorkspaceManifestCache({ now })
        readonlyManifest = await manifestCache.getOrCollect(path.resolve(cwd), {
          files: ticketNode.files ?? [],
          manifestMode: 'auto',
          title: ticketNode.title,
          body: ticketNode.body,
          labels: ticketNode.labels,
        })
      }

      const redispatchPlanId = generatePlanId(now())
      const integrationBranch =
        (typeof req.integrationBranch === 'string' && req.integrationBranch.trim()) ||
        buildDefaultIntegrationBranch(runId, ticketNode.title)
      const baseCommit =
        (typeof req.baseCommit === 'string' && req.baseCommit.trim()) ||
        (cwd && isGitRepo ? await resolveGitHeadCommit(cwd) : null)
      const isolation = writeTools && isGitRepo ? 'new-child' : 'current'
      const compiledChain = compileFallbackChain({
        track: trackResult.track,
        roleKey: roleResult?.roleKey ?? null,
        agentOverride: ticketNode.agent,
        workspaceIsolationOverride: isolation,
        executionPath: 'worker-start',
        createsWorktree: isolation === 'new-child',
        taskId: ticketKey,
        config,
        workspacePreset,
        isMultiTicketOrchestration: true,
        agentCatalog,
      })
      const chosenHop = compiledChain.hops[0] ?? {
        agent: ticketNode.agent || config.dispatch.agent || 'claude',
        model: config.dispatch.model || 'auto',
        effort: config.dispatch.effort || 'auto',
        effectiveCliModel: null,
        effectiveCliEffort: null,
      }

      const builtSpec = buildPlanSpecFile({
        planId: redispatchPlanId,
        ticketKey,
        title: ticketNode.title,
        body: ticketNode.body,
        url: ticketNode.url,
        files: ticketNode.files,
        declaredChecks: ticketNode.declaredChecks,
        installDepsCommand: ticketNode.installDepsCommand ?? null,
        integrationBranch: writeTools ? integrationBranch : null,
        baseCommit: writeTools ? baseCommit : null,
        smartRoutingEffective,
        leanCodingLevel: effectiveLeanLevel,
        roleKey: roleResult?.roleKey,
        roleName: roleResult?.roleName,
        assignmentKind: roleResult?.assignment.kind,
        departmentName: roleResult?.assignment.departmentName,
        personaMarkdown,
        personaPath,
        track: trackResult.track,
        isolation,
        writeTools,
        plannedPrimary: chosenHop.agent,
        selectedAgent: chosenHop.agent,
        selectedModel: chosenHop.model,
        selectedEffort: chosenHop.effort,
        routingDecision: 'primary',
        hopIndex: 0,
        workspaceManifest: readonlyManifest,
      })

      const newSpecPath = path.join(
        path.resolve(deps.dataDir),
        'plans',
        redispatchPlanId,
        'specs',
        sanitizeSpecFilename(ticketKey),
      )
      const builders = createDefaultCommandBuilders()
      const newTaskPlaceholder = `<new_task_#${ticketKey}>`
      const cancelTaskCommand = oldTaskId
        ? buildCancelTaskCommand({
            taskId: oldTaskId,
            replacedBy: newTaskPlaceholder,
            reason: rawText || `reassigned to ${requestedRoleKey}`,
            environment: 'local',
          })
        : undefined
      const taskCreateCommand = builders
        .buildTaskCreateCommand({
          taskTitle: builtSpec.taskTitle,
          specFile: newSpecPath,
          dependsOn: ticketNode.deps ?? [],
          environment: 'local',
        })
        .replace('--run <run_id>', `--run ${runId}`)
      const workerStartCommand = builders
        .buildWorkerStartCommand({
          agent: chosenHop.agent,
          model: chosenHop.effectiveCliModel,
          effort: chosenHop.effectiveCliEffort,
          workspaceIsolation: isolation,
          baseBranch: isolation === 'new-child' ? integrationBranch : null,
          taskIdPlaceholder: newTaskPlaceholder,
          environment: 'local',
        })
        .replace('--run <run_id>', `--run ${runId}`)

      // P7 single-active-task evaluation: the cancelled oldTaskId will be settled before creating the new task.
      // Any OTHER uncancelled active task for the same ticket still blocks P7.
      const snapshotActiveCount = collectActiveTasksByTicketFromSnapshot(cachedSnapshot)[ticketKey] ?? 0
      const effectiveActiveBefore = Math.max(
        snapshotActiveCount,
        typeof ticketNode.activeTaskCount === 'number' ? ticketNode.activeTaskCount : 0,
      )
      const remainingActiveAfterCancel = oldTaskId
        ? Math.max(0, effectiveActiveBefore - 1)
        : effectiveActiveBefore

      const principleChecklist = evaluatePlanPrinciples({
        tickets: [
          {
            ticketKey,
            title: ticketNode.title,
            body: ticketNode.body,
            labels: ticketNode.labels,
            files: ticketNode.files,
            declaredChecks: ticketNode.declaredChecks,
            ticketKind: ticketNode.ticketKind,
            roleKey: requestedRoleKey,
            track: trackResult.track,
            enableWriteTools: ticketNode.enableWriteTools === false ? false : undefined,
            writeTools,
            workerStartCommand,
            specMarkdown: builtSpec.markdown,
            assignment: roleResult?.assignment ?? null,
            activeTaskCount: remainingActiveAfterCancel,
          },
        ],
        integrationBranch,
        baseCommit,
        skipBaseCommitCheck: !isGitRepo || (!req.baseCommit && !cwd),
        isGitRepo,
        concurrencyCeiling: req.concurrencyCeiling ?? 2,
        departmentIndex: roster?.departmentIndex ?? null,
        activeTasksByTicket: { [ticketKey]: remainingActiveAfterCancel },
      })

      if (principleChecklist.hasBlocking) {
        return {
          ok: false,
          status: 'plan_blocked',
          runId,
          mode: 'redispatch_new_task',
          principleChecklist,
          message: `改归属重派自检未通过：${principleChecklist.summaryLine}`,
        }
      }

      // Stop old live worker via `--from`-free CLI action when present
      let stoppedDispatchId: string | undefined
      if (oldDispatchId) {
        const stopped = await stopWorker(oldDispatchId, deps.cliDeps).catch(() => null)
        invalidateCacheForDispatch(oldDispatchId)
        if (stopped?.ok) {
          stoppedDispatchId = oldDispatchId
        }
      }

      // Materialize new spec file atomically
      await atomicWriteText(newSpecPath, builtSpec.markdown, { mode: 0o600, dirMode: 0o700 })

      const steerLines = [
        `[维护者改归属重派 · ticket=#${ticketKey} · roleKey=${requestedRoleKey}${oldTaskId ? ` · cancel=${oldTaskId}` : ''}]`,
        `按规格 4.3 执行换归属重派（同一张票、正文除归属外不变、不放宽写权限、因角色说明在任务规格里禁止使用 --retry-of）：`,
        ...(cancelTaskCommand ? [`1. 取消旧任务（标明接替者）：${cancelTaskCommand}`] : []),
        `${cancelTaskCommand ? '2' : '1'}. 创建新任务（带新归属规格）：${taskCreateCommand}`,
        `${cancelTaskCommand ? '3' : '2'}. 启动新 Worker：${workerStartCommand}`,
        `新规格文件：${newSpecPath}；重派自检：${principleChecklist.summaryLine}${rawText ? `；备注：${rawText}` : ''}`,
      ]

      const res = await sendChatMessage(
        {
          orcaSessionId: coordChat.orcaSessionId,
          text: steerLines.join('\n'),
          now: req.now !== false,
          promptSpillDir: path.join(deps.dataDir, 'prompts'),
        },
        deps.cliDeps,
      )
      if (!res.ok) {
        return {
          ok: false,
          status: 'relay_failed',
          runId,
          chatRef: coordChat.chatRef,
          mode: 'redispatch_new_task',
          ...(oldTaskId ? { cancelledTaskId: oldTaskId } : {}),
          ...(stoppedDispatchId ? { stoppedDispatchId } : {}),
          newSpecPath,
          newSpecMarkdown: builtSpec.markdown,
          ...(cancelTaskCommand ? { cancelTaskCommand } : {}),
          taskCreateCommand,
          workerStartCommand,
          principleChecklist,
          message: res.message,
        }
      }

      void appendFlowDeckEvent(deps.dataDir, {
        event: 'redispatch_assignment',
        runId,
        ticketKey,
        roleKey: requestedRoleKey,
        cancelledTaskId: oldTaskId || null,
        stoppedDispatchId: stoppedDispatchId || null,
        writeTools,
      }).catch(() => {})

      return {
        ok: true,
        status: 'sent',
        runId,
        chatRef: coordChat.chatRef,
        ...(res.requestId ? { requestId: res.requestId } : {}),
        mode: 'redispatch_new_task',
        ...(oldTaskId ? { cancelledTaskId: oldTaskId } : {}),
        ...(stoppedDispatchId ? { stoppedDispatchId } : {}),
        newSpecPath,
        newSpecMarkdown: builtSpec.markdown,
        ...(cancelTaskCommand ? { cancelTaskCommand } : {}),
        taskCreateCommand,
        workerStartCommand,
        principleChecklist,
        message: `已发起 #${ticketKey} 改归属重派（${requestedRoleKey}；旧任务取消，新建任务，${principleChecklist.summaryLine}）`,
      }
    }

    if (!rawText) {
      return { ok: false, status: 'invalid_input', runId, message: 'runId 和引导文本不能为空' }
    }

    const prefix =
      req.kind === 'gate_resolution' && req.gateId
        ? `[人工 Gate 裁决 · gateId=${req.gateId}] `
        : req.kind === 'worker_guidance' && req.dispatchId
          ? `[Worker 转向指示 · dispatchId=${req.dispatchId}] `
          : '[人工编排指示] '

    const res = await sendChatMessage(
      {
        orcaSessionId: coordChat.orcaSessionId,
        text: `${prefix}${rawText}`,
        now: req.now !== false,
        promptSpillDir: path.join(deps.dataDir, 'prompts'),
      },
      deps.cliDeps,
    )
    if (!res.ok) {
      return {
        ok: false,
        status: 'relay_failed',
        runId,
        chatRef: coordChat.chatRef,
        message: res.message,
      }
    }

    return {
      ok: true,
      status: 'sent',
      runId,
      chatRef: coordChat.chatRef,
      ...(res.requestId ? { requestId: res.requestId } : {}),
    }
  }

  return {
    planDemand,
    launch,
    snapshot,
    getCachedSnapshot: () => cachedSnapshot,
    workerRead,
    workerStop,
    workerRelease,
    steer,
    handleCoordinatorProbeResult,
    handleCoordinatorUncertainOutcome,
    observeCoordinatorTurnSuccess,
    listQuotaWatchRuns,
    handleQuotaUsageHandoff,
    sendCoordinatorInstruction,
    hasBackgroundWatchNeed,
  }
}
