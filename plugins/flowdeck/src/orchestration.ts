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
  readWorker,
  releaseWorker,
  showRun,
  stopWorker,
  type OrchestrationObserverDeps,
} from './orca-compat/orchestration-observer.ts'
import {
  launchAgent,
  renameChatTab,
  sendChatMessage,
  stripOrcaSessionPrefix,
  type SessionActionDeps,
} from './orca-compat/session-actions.ts'
import type {
  CandidateHopStatus,
  ConcurrencyReport,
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
  buildCancelTaskCommand,
  buildPlanSpecFile,
  buildSkillFollowUpCommand,
  createDefaultCommandBuilders,
  generatePlanId,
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
import type { CooldownStore } from './routing/cooldown-store.ts'
import {
  planDemandExecution,
  resolveGitHeadCommit,
  type DemandPlanOutput,
} from './routing/demand-planner.ts'
import {
  buildDepartmentRolePrompt,
  inferTicketWriteTools,
} from './routing/department-assignment.ts'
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
  readonly now?: () => number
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

export function createOrchestrationService(deps: OrchestrationServiceDeps): OrchestrationService {
  const now = deps.now ?? (() => Date.now())
  const pendingLaunches: PendingCoordinatorLaunch[] = []
  const settledRunCache = new Map<string, OrchestrationRunSummary>()
  let lastSnapshotHadActive = false
  let cachedSnapshot: OrchestrationSnapshotData | null = null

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
    const byRun = deps.chatRegistry.resolveChatByRun(runId)
    if (byRun) return byRun

    const cleanUuid = coordinatorHandle ? stripOrcaSessionPrefix(coordinatorHandle) : ''
    if (cleanUuid) {
      const byClean = deps.chatRegistry.resolveChatByHandle(cleanUuid)
      if (byClean) return byClean
    }
    if (coordinatorHandle) {
      const byRaw = deps.chatRegistry.resolveChatByHandle(coordinatorHandle)
      if (byRaw) return byRaw
    }
    if (cleanUuid) {
      const byNormalizedScan = deps.chatRegistry
        .listAllChats()
        .find((c) => stripOrcaSessionPrefix(c.orcaSessionId) === cleanUuid)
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
        if (resolved) return resolved
      }
    }

    if (objNorm) {
      const prefix = objNorm.slice(0, 20)
      const byTitle = deps.chatRegistry
        .listAllChats()
        .find((c) => c.title.toLowerCase().includes(prefix))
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

    const concurrencySnapshot = concurrencyReport
      ? {
          probedAt: concurrencyReport.probedAt,
          byAgent: concurrencyReport.byAgent,
          omittedHostIds: concurrencyReport.omittedHostIds,
        }
      : undefined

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
          agent: coordCandidate?.agent || req.agent || config.dispatch.agent || 'claude',
          model: coordCandidate?.model || req.model || config.dispatch.model || 'auto',
          effort: coordCandidate?.effort || req.effort || config.dispatch.effort || 'auto',
          effectiveCliModel: (coordCandidate?.model && coordCandidate.model !== 'auto') ? coordCandidate.model : null,
          effectiveCliEffort: (coordCandidate?.effort && coordCandidate.effort !== 'auto') ? coordCandidate.effort : null,
          recommendedSurface: 'chat',
          effortSurface: null,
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

    const expanded: OrchestrationRunSummary[] = []
    await Promise.all(
      filteredRuns.map(async (rawRun) => {
        const runId = typeof rawRun.id === 'string' ? rawRun.id : ''
        if (!runId) return
        const objective = typeof rawRun.objective === 'string' ? rawRun.objective : runId
        const rawUpdatedAt =
          typeof rawRun.updated_at === 'string'
            ? rawRun.updated_at
            : typeof rawRun.updatedAt === 'string'
              ? rawRun.updatedAt
              : undefined

        const cached = !forceRefresh ? settledRunCache.get(runId) : undefined
        if (cached && (!rawUpdatedAt || !cached.updatedAt || rawUpdatedAt === cached.updatedAt)) {
          expanded.push(cached)
          return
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

        const gates: OrchestrationGateSummary[] = (gatesRes.ok ? gatesRes.gates : []).map((g) => ({
          id: typeof g.id === 'string' ? g.id : '',
          taskId: typeof g.taskId === 'string' ? g.taskId : '',
          runId,
          status: typeof g.status === 'string' ? g.status : 'pending',
          question: typeof g.question === 'string' ? g.question : '',
          ...(Array.isArray(g.options) ? { options: g.options.map(String) } : {}),
        }))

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

        expanded.push(summary)
      }),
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
          await writePlanRunJson(p.planDir, {
            ...p.runRecord,
            runId: matchedRun.runId,
          }).catch(() => undefined)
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

  async function steer(req: OrchestrationSteerRequest): Promise<OrchestrationSteerResult> {
    const runId = typeof req?.runId === 'string' ? req.runId.trim() : ''
    const rawText = typeof req?.text === 'string' ? req.text.trim() : ''
    if (!runId) {
      return { ok: false, status: 'invalid_input', runId, message: 'runId 不能为空' }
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
    hasBackgroundWatchNeed,
  }
}
