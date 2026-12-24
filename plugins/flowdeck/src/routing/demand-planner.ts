/**
 * 7-Stage 0-Token Deterministic Demand Pre-Computation Engine, Path A/B Decision,
 * `Q2=A` Active-Workspace Collision Auto-Escalation, and `Q4=A` Coordinator Failover Selection
 * (ADR-0009 §2–§3, ADR-0010 §4).
 *
 * Strictly ZERO `node:child_process` imports and ZERO LLM calls.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  DemandPlanRequest,
  DemandPlanResult,
  DemandPlannedTaskSummary,
  DemandTicketInput,
  DepartmentIndex,
  FailoverDisclosure,
  FlowDeckConfigV1,
  HostKind,
  OrcaAgentCatalog,
  PlanDependencyEdge,
  PlanPrincipleChecklistResult,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import {
  PLAN_SCHEMA_VERSION,
  buildCoordinatorPack,
  buildCoordinatorPrompt,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  compileRetryRecipesForTask,
  createDefaultCommandBuilders,
  generatePlanId,
  materializePlanArtifacts,
  sanitizeSpecFilename,
  type BuiltPathBRoleBrief,
  type CommandTemplateBuilders,
  type CoordinatorPackTaskEntry,
} from './brief-builder.ts'
import { classifyDemandTrack, matchDemandRole } from './classifier.ts'
import {
  buildDepartmentRolePrompt,
  inferTicketWriteTools as inferTicketWriteToolsByRule,
} from './department-assignment.ts'
import {
  DECISION_WAIT_TASK_TITLE,
  EDGE_LABEL_ARTIFACT,
  EDGE_LABEL_CONFLICT,
  buildDefaultIntegrationBranch,
  evaluatePlanPrinciples,
  type PlanPrincipleTicketEntry,
} from './plan-principles.ts'
import {
  allocateWaveConcurrencyAndFailover,
  type ConcurrencySnapshotInput,
  type TaskAllocationDecision,
} from './concurrency-tracker.ts'
import {
  normalizeFlowDeckConfigV1,
  resolveDispatchConfig,
  resolveEffectiveLeanCodingLevel,
  resolveEffectiveSmartRouting,
} from './config-store.ts'
import type { CooldownSnapshotLike } from './cooldown-store.ts'
import { applyConcurrencyFailoverToDag, planTaskDag } from './dag-planner.ts'
import { compileFallbackChain } from './fallback-router.ts'
import {
  createPromptRegistry,
  type PromptRegistry,
  type RosterMemberRecord,
} from './prompt-registry.ts'
import {
  collectWorkspaceManifest,
  createWorkspaceManifestCache,
  type WorkspaceManifestCache,
  type WorkspaceManifestResult,
} from './workspace-manifest.ts'

// ---------------------------------------------------------------------------
// 1. Path A vs Path B Decision & `Q2=A` Active-Workspace Collision Escalation
// ---------------------------------------------------------------------------

export interface ExecutionPathDecisionInput {
  tickets: readonly DemandTicketInput[]
  hostKind: HostKind
  forceOrchestration?: boolean
  openChildCount?: number
}

export interface ExecutionPathDecision {
  executionPath: 'path_a' | 'path_b'
  failClosedRemote: boolean
  reason: string
}

function hasMapLabel(tickets: readonly DemandTicketInput[]): boolean {
  return tickets.some(
    (t) =>
      Array.isArray(t.labels) &&
      t.labels.some((l) => typeof l === 'string' && l.trim().toLowerCase() === 'wayfinder:map'),
  )
}

/**
 * Deterministic Path B vs Path A decision (ADR-0009 §2.3):
 * - `ssh` / `wsl` / `relayed-wsl` -> `failClosedRemote: true`
 * - `paired-server` -> `path_a`
 * - `local` + single standalone ticket (not `wayfinder:map`, `openChildCount < 2`, not forced) -> `path_b`
 * - Otherwise -> `path_a`
 */
export function decideExecutionPath(input: ExecutionPathDecisionInput): ExecutionPathDecision {
  if (input.hostKind === 'ssh' || input.hostKind === 'wsl' || input.hostKind === 'relayed-wsl') {
    return {
      executionPath: 'path_a',
      failClosedRemote: true,
      reason: `hostKind="${input.hostKind}" is fail-closed (no remote auto-dispatch or WSL wakeup)`,
    }
  }
  if (input.hostKind === 'paired-server') {
    return {
      executionPath: 'path_a',
      failClosedRemote: false,
      reason: 'paired-server executes via Path A (--on <server>, new-child worktree)',
    }
  }
  if (input.forceOrchestration) {
    return {
      executionPath: 'path_a',
      failClosedRemote: false,
      reason: 'explicit_orchestration_requested',
    }
  }
  if (input.tickets.length >= 2) {
    return {
      executionPath: 'path_a',
      failClosedRemote: false,
      reason: 'multi_ticket_batch',
    }
  }
  if (hasMapLabel(input.tickets) || (input.openChildCount ?? 0) >= 2) {
    return {
      executionPath: 'path_a',
      failClosedRemote: false,
      reason: 'map_or_multi_child_parent',
    }
  }
  return {
    executionPath: 'path_b',
    failClosedRemote: false,
    reason: 'local_single_standalone_ticket',
  }
}

export interface WorktreeCollisionInput {
  ticketKey: string
  activeTicketKeysInWorkspace: readonly string[]
  workspaceIsolation: WorkspaceIsolation
  hostKind: HostKind
  isGitRepo: boolean
}

export interface WorktreeCollisionResult {
  escalated: boolean
  workspaceIsolation: WorkspaceIsolation
  collidingTicketKey: string | null
  notice: string | null
  nonGitWarning: string | null
}

/**
 * `Q2=A` Active-Workspace Collision Auto-Escalation (ADR-0009 §2.3):
 * When another distinct ticket is `working` in the same workspace and isolation resolved to `current`:
 * - On verified local Git repo -> escalate to `new-child` (Ticket Worktree) + inline disclosure.
 * - On non-Git folder -> retain `current` + non-blocking warning.
 */
export function evaluateWorktreeCollision(input: WorktreeCollisionInput): WorktreeCollisionResult {
  const selfKey = input.ticketKey.trim()
  const other = input.activeTicketKeysInWorkspace.find(
    (k) => typeof k === 'string' && k.trim().length > 0 && k.trim() !== selfKey,
  )
  if (!other || input.workspaceIsolation !== 'current') {
    return {
      escalated: false,
      workspaceIsolation: input.workspaceIsolation,
      collidingTicketKey: null,
      notice: null,
      nonGitWarning: null,
    }
  }

  if (input.hostKind === 'local' && input.isGitRepo) {
    return {
      escalated: true,
      workspaceIsolation: 'new-child',
      collidingTicketKey: other.trim(),
      notice: `检测到 #${other.trim()} 正在当前工作区运行，已自动为 #${selfKey} 创建独立 Ticket Worktree 避撞。`,
      nonGitWarning: null,
    }
  }

  return {
    escalated: false,
    workspaceIsolation: 'current',
    collidingTicketKey: other.trim(),
    notice: null,
    nonGitWarning: `检测到 #${other.trim()} 正在当前非 Git 目录运行，无法创建 Ticket Worktree，已维持 current 目录执行。`,
  }
}

// ---------------------------------------------------------------------------
// 2. Coordinator `Q4=A` Balanced Failover Candidate Resolution
// ---------------------------------------------------------------------------

function buildFailoverDisclosureFromAllocation(
  decision: TaskAllocationDecision,
): FailoverDisclosure | null {
  if (decision.selectedHopIndex <= 0) return null
  const firstSkip = decision.skipReasons[0]
  const reasonCode: FailoverDisclosure['reasonCode'] =
    firstSkip?.reason === 'cooled_agent' ||
    firstSkip?.reason === 'cooled_model' ||
    firstSkip?.reason === 'cap_full' ||
    firstSkip?.reason === 'unavailable' ||
    firstSkip?.reason === 'prelaunch_refused'
      ? firstSkip.reason
      : 'unavailable'

  return {
    switched: true,
    stage: 'preflight',
    from: {
      agent: decision.plannedPrimary.agent,
      model: decision.plannedPrimary.model,
      effort: decision.plannedPrimary.effort,
    },
    to: {
      agent: decision.selectedHop.agent,
      model: decision.selectedHop.model,
      effort: decision.selectedHop.effort,
      hopIndex: decision.selectedHopIndex,
      surface: decision.selectedHop.recommendedSurface ?? 'chat',
    },
    reasonCode,
    reasonSummary: firstSkip?.detail || `主跳不可用，已自动切至 ${decision.selectedHop.agent}`,
    skippedHops: decision.skipReasons,
    cooldownKey: decision.hopStatuses[0]?.cooldownKey ?? null,
  }
}

function resolveCoordinatorCandidate(params: {
  config: FlowDeckConfigV1
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  smartRoutingEffective: boolean
  coordinatorAgent?: string
  coordinatorModel?: string
  coordinatorEffort?: string
  agentCatalog?: OrcaAgentCatalog | null
  concurrencySnapshot?: ConcurrencySnapshotInput
  cooldownSnapshot?: CooldownSnapshotLike
  now: number
}): {
  candidate: NonNullable<DemandPlanResult['coordinatorCandidate']>
  requiresConfirmation: boolean
} {
  if (!params.smartRoutingEffective) {
    const resolved = resolveDispatchConfig({
      config: params.config,
      workspacePreset: params.workspacePreset,
      oneOff: {
        agent: params.coordinatorAgent,
        model: params.coordinatorModel,
        effort: params.coordinatorEffort,
      },
      agentCatalog: params.agentCatalog,
    })
    return {
      candidate: {
        agent: resolved.agent,
        model: resolved.model || 'auto',
        effort: resolved.effort || 'auto',
        hopIndex: 0,
        routingDecision: 'primary',
        failoverDisclosure: null,
        candidatesStatus: [],
      },
      requiresConfirmation: false,
    }
  }

  // Q4=A: Coordinator Chat uses `balanced` track 4-hop chain with `quick-dispatch` (surface: 'chat') fidelity
  const chain = compileFallbackChain({
    track: 'balanced',
    agentOverride: params.coordinatorAgent,
    modelOverride: params.coordinatorModel,
    effortOverride: params.coordinatorEffort,
    workspaceIsolationOverride: 'current',
    executionPath: 'quick-dispatch',
    createsWorktree: false,
    taskId: 'coordinator',
    config: params.config,
    workspacePreset: params.workspacePreset,
    isMultiTicketOrchestration: true,
    agentCatalog: params.agentCatalog,
  })

  const alloc = allocateWaveConcurrencyAndFailover({
    waves: [[{ id: 'coordinator', track: 'balanced', compiledChain: chain, hostKind: 'local' }]],
    config: params.config,
    workspacePreset: params.workspacePreset,
    isMultiTicketOrchestration: true,
    agentCatalog: params.agentCatalog,
    concurrencySnapshot: params.concurrencySnapshot,
    cooldownSnapshot: params.cooldownSnapshot,
    now: params.now,
    executionPath: 'quick-dispatch',
  })

  const dec = alloc.decisionsByTaskId['coordinator']
  const requiresConfirmation =
    dec.routingDecision === 'serialized_all_full' ||
    dec.routingDecision === 'degraded_all_cooled' ||
    dec.routingDecision === 'unavailable_all'

  return {
    candidate: {
      agent: dec.selectedHop.agent,
      model: dec.selectedHop.model,
      effort: dec.selectedHop.effort,
      hopIndex: dec.selectedHopIndex,
      routingDecision: dec.routingDecision,
      failoverDisclosure: buildFailoverDisclosureFromAllocation(dec),
      candidatesStatus: dec.hopStatuses,
    },
    requiresConfirmation,
  }
}

// ---------------------------------------------------------------------------
// 3. 7-Stage Deterministic Demand Pre-Computation Engine
// ---------------------------------------------------------------------------

export interface DemandPlannerDeps {
  dataDir: string
  config: FlowDeckConfigV1
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  hostKind?: HostKind
  serverName?: string | null
  isGitRepo?: boolean
  canScanLocalManifest?: boolean
  activeTicketKeysInWorkspace?: readonly string[]
  /** Live active task counts per ticket key (for P7 single-active-task check). */
  activeTasksByTicket?: Readonly<Record<string, number>>
  openChildCount?: number
  agentCatalog?: OrcaAgentCatalog | null
  concurrencySnapshot?: ConcurrencySnapshotInput
  cooldownSnapshot?: CooldownSnapshotLike
  promptRegistry?: PromptRegistry | null
  /** Optional explicit department index override (for deterministic replay/tests; falls back to promptRegistry's index). */
  departmentIndex?: DepartmentIndex | null
  manifestCache?: WorkspaceManifestCache | null
  commandBuilders?: CommandTemplateBuilders
  /** When false, skips writing `<dataDir>/plans/<planId>/` (useful for dry-run previews). Default `true`. */
  materialize?: boolean
  /** When true (e.g. `flowdeck.orchestration.launch`), blocking P1–P7 violations abort BEFORE writing any pack or artifacts. */
  blockOnPrincipleViolation?: boolean
  now?: () => number
}

const COMMIT_HEX_RE = /^[0-9a-f]{40}$/i

/**
 * Pure filesystem Git HEAD resolver (ZERO `node:child_process`, ZERO Git CLI execution).
 * Supports both regular `.git/` directories and Git worktree `.git` pointer files (`gitdir: ...` + `commondir` + `packed-refs`).
 */
export async function resolveGitHeadCommit(workspaceDir: string): Promise<string | null> {
  if (!workspaceDir) return null
  try {
    const dotGitPath = path.join(workspaceDir, '.git')
    const st = await fs.lstat(dotGitPath)
    let gitDir: string
    if (st.isDirectory()) {
      gitDir = dotGitPath
    } else if (st.isFile()) {
      const content = await fs.readFile(dotGitPath, 'utf8')
      const m = /^gitdir:\s*(.+)$/im.exec(content)
      if (!m?.[1]) return null
      gitDir = path.resolve(workspaceDir, m[1].trim())
    } else {
      return null
    }

    const headRaw = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim()
    if (COMMIT_HEX_RE.test(headRaw)) return headRaw
    const refMatch = /^ref:\s*(.+)$/i.exec(headRaw)
    if (!refMatch?.[1]) return null
    const refRel = refMatch[1].trim()

    // Try direct ref under gitDir first
    try {
      const direct = (await fs.readFile(path.join(gitDir, refRel), 'utf8')).trim()
      if (COMMIT_HEX_RE.test(direct)) return direct
    } catch {
      // fall through to commondir / packed-refs
    }

    let commonDir = gitDir
    try {
      const commonRel = (await fs.readFile(path.join(gitDir, 'commondir'), 'utf8')).trim()
      if (commonRel) commonDir = path.resolve(gitDir, commonRel)
    } catch {
      // not a linked worktree
    }

    if (commonDir !== gitDir) {
      try {
        const fromCommon = (await fs.readFile(path.join(commonDir, refRel), 'utf8')).trim()
        if (COMMIT_HEX_RE.test(fromCommon)) return fromCommon
      } catch {
        // fall through to packed-refs
      }
    }

    try {
      const packed = await fs.readFile(path.join(commonDir, 'packed-refs'), 'utf8')
      for (const line of packed.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('^')) continue
        const parts = trimmed.split(/\s+/)
        if (parts.length >= 2 && parts[1] === refRel && COMMIT_HEX_RE.test(parts[0]!)) {
          return parts[0]!
        }
      }
    } catch {
      // no packed-refs
    }
    return null
  } catch {
    return null
  }
}

async function detectInstallDepsCommand(workspaceDir: string): Promise<string | null> {
  if (!workspaceDir) return null
  const exists = async (rel: string): Promise<boolean> => {
    try {
      await fs.access(path.join(workspaceDir, rel))
      return true
    } catch {
      return false
    }
  }
  const hasRootLock = await exists('package-lock.json')
  if (hasRootLock) return 'npm ci'
  if (await exists('packages/flowdeck/package-lock.json')) {
    return 'cd packages/flowdeck && npm ci'
  }
  return null
}

function computePlanConcurrencyCeiling(params: {
  requestCeiling?: number
  config: FlowDeckConfigV1
  selectedAgents: readonly string[]
  maxWaveParallelism: number
  writeConflictEdgeCount: number
  ticketCount: number
}): number {
  if (params.requestCeiling !== undefined) {
    return params.requestCeiling
  }
  const uniqueAgents = [...new Set(params.selectedAgents.filter(Boolean))]
  const explicitCaps: number[] = []
  for (const agent of uniqueAgents) {
    const cap = params.config.routing.agentPolicies[agent]?.maxConcurrent
    if (typeof cap === 'number' && Number.isInteger(cap) && cap >= 1) {
      explicitCaps.push(cap)
    }
  }
  if (explicitCaps.length > 0 && explicitCaps.length === uniqueAgents.length) {
    const sumCap = explicitCaps.reduce((a, b) => a + b, 0)
    return Math.max(1, Math.min(sumCap, Math.max(1, params.ticketCount)))
  }
  const base = Math.min(4, Math.max(1, params.maxWaveParallelism || params.ticketCount))
  if (params.writeConflictEdgeCount > 0 && base > 1) {
    return Math.max(1, base - 1)
  }
  return base
}

export interface DemandPlanOutput extends DemandPlanResult {
  /** Populated for Path B single-ticket direct dispatch (<= 8,192 B). */
  pathBBrief?: BuiltPathBRoleBrief
  /** Populated when Q2=A escalated Path B isolation or emitted non-Git collision warning. */
  escalatedWorktreeNotice?: string | null
  nonGitCollisionWarning?: string | null
  /** Populated when Path A materialized artifacts (or dry-run computed markdown). */
  coordinatorPackChars?: number
  coordinatorPackMaxChars?: number
  specFilesByTicketKey?: Record<string, { bytes: number; sha256: string; path?: string }>
}

function normalizeTicketDeps(ticket: DemandTicketInput, validKeys: Set<string>): string[] {
  const raw = [...(ticket.deps ?? []), ...(ticket.blockedBy ?? [])]
  const out: string[] = []
  const seen = new Set<string>()
  for (const d of raw) {
    const clean = typeof d === 'string' ? d.trim() : ''
    if (!clean || seen.has(clean)) continue
    // Only include internal batch dependencies (external already-closed/outside deps don't block batch Kahn)
    if (validKeys.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

function inferTicketWriteTools(
  ticket: DemandTicketInput,
  _matchedMember: RosterMemberRecord | null,
  _smartRoutingEffective: boolean,
): boolean {
  // ADR-0016 / Spec §2.5: workspace permission follows the ticket, NEVER inherited from the role's `writeTools`.
  return inferTicketWriteToolsByRule(ticket)
}

/**
 * Runs the full 7-stage 0-Token deterministic pre-computation pipeline (ADR-0009 §3.1):
 * 1. Kahn DAG topological layering + cycle gate (`1..20` tickets)
 * 2. 0-Token 3-tier track classification + `Q1=B` unconditional BM25F Top-1 role matching
 * 3. Write Conflict Matrix (local Git `new-child` auto-escalation or `writeConflictSerializationEdges[]`)
 *    & Path B `Q2=A` active-workspace collision auto-escalation
 * 4. Cross-wave concurrency deduction (`deep > balanced > execution`) + dual-granularity cooldown filtering
 *    + 4-hop fidelity compilation + `Q4=A` Coordinator candidate selection
 * 5. Readonly Workspace Manifest collection (`<= 80` files / `<= 2,048 B`, 15s cache, fail-open)
 * 6. Atomic materialization `<dataDir>/plans/<planId>/` (`specs/<key>.md`, `plan.json` v3, `coordinator-pack.md`)
 *    or Path B standalone Role Brief (`<= 8,192 B`)
 * 7. Ultra-lean Coordinator startup prompt (`<= 512 c / 768 B`)
 */
export async function planDemandExecution(
  request: DemandPlanRequest,
  deps: DemandPlannerDeps,
): Promise<DemandPlanOutput> {
  const now = deps.now ?? Date.now
  const currentNow = now()
  const cfg = normalizeFlowDeckConfigV1(deps.config)
  const hostKind: HostKind = deps.hostKind ?? 'local'
  const isGitRepo = deps.isGitRepo !== false
  const workspaceDir = request.cwd ? path.resolve(request.cwd) : ''
  const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(cfg, deps.workspacePreset)
  const { level: effectiveLeanLevel } = resolveEffectiveLeanCodingLevel({
    config: cfg,
    workspacePreset: deps.workspacePreset,
    oneOffLevel: request.leanCodingLevel,
  })

  if (!Array.isArray(request.tickets) || request.tickets.length === 0) {
    return {
      ok: false,
      status: 'invalid_input',
      executionPath: 'path_b',
      smartRoutingEffective,
      effectiveLeanLevel,
      hostKind,
      message: 'tickets must be a non-empty array',
    }
  }

  // Decide execution path & enforce fail-closed remote boundary (`ssh` / `wsl` / `relayed-wsl`)
  const pathDecision = decideExecutionPath({
    tickets: request.tickets,
    hostKind,
    forceOrchestration: request.forceOrchestration,
    openChildCount: deps.openChildCount,
  })

  if (pathDecision.failClosedRemote) {
    return {
      ok: false,
      status: 'fail_closed_remote',
      executionPath: 'path_a',
      smartRoutingEffective,
      effectiveLeanLevel,
      hostKind,
      message: `远端/受限宿主 "${hostKind}" 严格 fail-closed 拒单，不触发自动派发或 WSL 唤醒，请在本机或配对服务器执行。`,
    }
  }

  const isPathA = pathDecision.executionPath === 'path_a'

  // Load Role Roster only when smartRoutingEffective === true (zero roster work when OFF)
  const registry = deps.promptRegistry ?? createPromptRegistry({ dataDir: deps.dataDir })
  const roster = smartRoutingEffective
    ? await registry.loadRoster({
        config: cfg,
        workspaceDir: hostKind === 'local' ? workspaceDir : null,
        allowWorkspaceOverrides: hostKind === 'local',
        ...(deps.departmentIndex !== undefined ? { departmentIndex: deps.departmentIndex } : {}),
      })
    : null

  // Stage 2 (pre-DAG metadata): 0-Token 3-tier track + Default-First role/department assignment (ADR-0016)
  const ticketKeysSet = new Set(request.tickets.map((t) => t.ticketKey.trim()))
  const classifiedTickets = request.tickets.map((ticket, idx) => {
    const ticketKey = ticket.ticketKey.trim()
    const trackResult = smartRoutingEffective
      ? classifyDemandTrack(ticket)
      : { track: 'balanced' as const, source: 'context_default' as const }
    const roleResult =
      smartRoutingEffective && roster
        ? matchDemandRole({
            ticket,
            track: trackResult.track,
            members: roster.members,
            index: roster.index,
            departmentIndex: roster.departmentIndex,
            memberSkills: roster.memberSkills,
          })
        : null
    const writeTools = inferTicketWriteTools(ticket, roleResult?.member ?? null, smartRoutingEffective)
    const depsInBatch = normalizeTicketDeps(ticket, ticketKeysSet)
    return {
      idx,
      ticket,
      ticketKey,
      trackResult,
      roleResult,
      writeTools,
      depsInBatch,
    }
  })

  // Check for duplicate ticket keys upfront when principle blocking is enabled so P7 reports it cleanly
  if (isPathA && deps.blockOnPrincipleViolation) {
    const seenKeys = new Set<string>()
    let hasDuplicate = false
    for (const ct of classifiedTickets) {
      if (seenKeys.has(ct.ticketKey)) {
        hasDuplicate = true
        break
      }
      seenKeys.add(ct.ticketKey)
    }
    if (hasDuplicate) {
      const planId = generatePlanId(currentNow)
      const integrationBranch =
        (typeof request.integrationBranch === 'string' && request.integrationBranch.trim()) ||
        buildDefaultIntegrationBranch(planId, request.objective)
      const baseCommit =
        (typeof request.baseCommit === 'string' && request.baseCommit.trim()) ||
        (workspaceDir && isGitRepo ? await resolveGitHeadCommit(workspaceDir) : null)
      const mergedActiveTasks: Record<string, number> = {
        ...(deps.activeTasksByTicket ?? {}),
        ...(request.activeTasksByTicket ?? {}),
      }
      const checklist = evaluatePlanPrinciples({
        tickets: classifiedTickets.map((ct) => ({
          ticketKey: ct.ticketKey,
          title: ct.ticket.title,
          body: ct.ticket.body,
          labels: ct.ticket.labels,
          files: ct.ticket.files,
          declaredChecks: ct.ticket.declaredChecks,
          ticketKind: ct.ticket.ticketKind,
          roleKey: ct.ticket.roleKey,
          track: ct.trackResult.track,
          enableWriteTools: ct.ticket.enableWriteTools,
          writeTools: ct.writeTools,
          assignment: ct.roleResult?.assignment ?? null,
          activeTaskCount: ct.ticket.activeTaskCount,
        })),
        integrationBranch,
        baseCommit,
        isGitRepo,
        concurrencyCeiling: request.concurrencyCeiling ?? Math.min(4, Math.max(1, classifiedTickets.length)),
        departmentIndex: roster?.departmentIndex ?? deps.departmentIndex ?? null,
        activeTasksByTicket: mergedActiveTasks,
      })
      const blockingDetails = checklist.items
        .filter((i) => i.status === 'blocking')
        .map((i) => `${i.id}(${i.details.join('；') || i.summary})`)
      return {
        ok: false,
        status: 'plan_blocked',
        executionPath: 'path_a',
        smartRoutingEffective,
        effectiveLeanLevel,
        hostKind,
        planId,
        integrationBranch,
        baseCommit,
        principleChecklist: checklist,
        message: `${checklist.summaryLine}：${blockingDetails.join('；')}`,
      }
    }
  }

  // Stage 1 & 3: Kahn DAG topological layering + cycle gate + Write Conflict Matrix
  const dagResult = planTaskDag(
    classifiedTickets.map((ct) => ({
      id: ct.ticketKey,
      roleKey: ct.roleResult?.roleKey ?? '',
      enableWriteTools: ct.writeTools,
      files: ct.ticket.files ?? [],
      workspaceIsolation: ct.ticket.workspaceIsolation ?? request.workspaceIsolation ?? null,
      dependsOn: ct.depsInBatch,
    })),
    { hostKind, isGitRepo },
  )

  if (!dagResult.ok) {
    return {
      ok: false,
      status: dagResult.code === 'DAG_CYCLE_DETECTED' ? 'cycle_detected' : 'invalid_input',
      executionPath: pathDecision.executionPath,
      smartRoutingEffective,
      effectiveLeanLevel,
      hostKind,
      cycleNodes: dagResult.cycleTaskIds,
      message: dagResult.error,
    }
  }

  // Stage 3b (Path B only): Q2=A Active-Workspace Collision Auto-Escalation
  let escalatedWorktreeNotice: string | null = null
  let nonGitCollisionWarning: string | null = null
  const collisionEscalatedByKey = new Map<string, boolean>()

  if (!isPathA && classifiedTickets.length === 1) {
    const single = classifiedTickets[0]
    const baseIso =
      single.ticket.workspaceIsolation ??
      request.workspaceIsolation ??
      deps.workspacePreset?.workspaceIsolation ??
      (smartRoutingEffective && cfg.routing.tracks[single.trackResult.track].workspaceIsolation !== 'inherit'
        ? (cfg.routing.tracks[single.trackResult.track].workspaceIsolation as WorkspaceIsolation)
        : cfg.dispatch.workspaceIsolation)

    if (baseIso === 'new-child' && isGitRepo) {
      dagResult.decisions[single.ticketKey].recommendedIsolation = 'new-child'
    }

    const collision = evaluateWorktreeCollision({
      ticketKey: single.ticketKey,
      activeTicketKeysInWorkspace: deps.activeTicketKeysInWorkspace ?? [],
      workspaceIsolation: baseIso,
      hostKind,
      isGitRepo,
    })
    if (collision.escalated) {
      dagResult.decisions[single.ticketKey].recommendedIsolation = 'new-child'
      collisionEscalatedByKey.set(single.ticketKey, true)
      escalatedWorktreeNotice = collision.notice
    } else if (collision.nonGitWarning) {
      nonGitCollisionWarning = collision.nonGitWarning
    }
  }

  // Stage 4: Cross-wave concurrency deduction + cooldown filtering + 4-hop fidelity compilation
  const executionPathForFidelity: 'worker-start' | 'quick-dispatch' = isPathA
    ? 'worker-start'
    : 'quick-dispatch'

  const concurrencyApplied = applyConcurrencyFailoverToDag({
    dag: dagResult,
    taskInputs: classifiedTickets.map((ct) => {
      const dagDec = dagResult.decisions[ct.ticketKey]
      return {
        id: ct.ticketKey,
        planTaskId: ct.ticketKey,
        inputIndex: ct.idx,
        track: ct.trackResult.track,
        roleKey: ct.roleResult?.roleKey ?? null,
        roleSlug: ct.roleResult?.member.slug ?? null,
        division: ct.roleResult?.member.division ?? null,
        agentOverride: ct.ticket.agent ?? null,
        modelOverride: ct.ticket.model ?? null,
        effortOverride: ct.ticket.effort ?? null,
        workspaceIsolation: dagDec.recommendedIsolation,
        executionPath: executionPathForFidelity,
        hostKind,
        dependsOn: ct.depsInBatch,
      }
    }),
    config: cfg,
    workspacePreset: deps.workspacePreset,
    isMultiTicketOrchestration: isPathA && classifiedTickets.length >= 2,
    agentCatalog: deps.agentCatalog,
    concurrencySnapshot: deps.concurrencySnapshot,
    cooldownSnapshot: deps.cooldownSnapshot,
    now: currentNow,
    executionPath: executionPathForFidelity,
  })

  // Stage 5: Readonly Workspace Manifest collection (only for readonly tasks on local host)
  const canScanManifest = deps.canScanLocalManifest !== false && hostKind === 'local' && Boolean(workspaceDir)
  const manifestCache = deps.manifestCache ?? createWorkspaceManifestCache({ now })
  const manifestByTicketKey = new Map<string, WorkspaceManifestResult>()

  if (canScanManifest) {
    for (const ct of classifiedTickets) {
      if (ct.writeTools) continue
      const manifest = await manifestCache.getOrCollect(workspaceDir, {
        files: ct.ticket.files ?? [],
        manifestMode: 'auto',
        title: ct.ticket.title,
        body: ct.ticket.body,
        labels: ct.ticket.labels,
      })
      manifestByTicketKey.set(ct.ticketKey, manifest)
    }
  }

  // Load personas lazily for matched assignments (only when smartRoutingEffective === true)
  const personaByTicketKey = new Map<string, { markdown: string; personaPath: string }>()
  if (smartRoutingEffective) {
    for (const ct of classifiedTickets) {
      if (!ct.roleResult) continue
      const assignment = ct.roleResult.assignment
      if (assignment.kind === 'department' && assignment.department) {
        personaByTicketKey.set(ct.ticketKey, {
          markdown: buildDepartmentRolePrompt(assignment.department),
          personaPath: registry.departmentsIndexPath,
        })
      } else {
        const persona = await registry.readPersonaMarkdown(ct.roleResult.member)
        personaByTicketKey.set(ct.ticketKey, persona)
      }
    }
  }

  // Path B fast return (zero Coordinator overhead, standalone Role Brief <= 8,192 B)
  if (!isPathA) {
    const single = classifiedTickets[0]
    const alloc = concurrencyApplied.decisionsByTaskId[single.ticketKey]
    const dagDec = dagResult.decisions[single.ticketKey]
    const persona = personaByTicketKey.get(single.ticketKey)
    const manifest = manifestByTicketKey.get(single.ticketKey) ?? null

    const pathBBrief = buildPathBRoleBrief({
      ticketKey: single.ticketKey,
      title: single.ticket.title,
      body: single.ticket.body,
      url: single.ticket.url,
      files: single.ticket.files,
      smartRoutingEffective,
      leanCodingLevel: effectiveLeanLevel,
      roleKey: single.roleResult?.roleKey,
      roleName: single.roleResult?.roleName,
      personaMarkdown: persona?.markdown,
      personaPath: persona?.personaPath,
      writeTools: single.writeTools,
      workspaceManifest: manifest,
    })

    const taskSummary: DemandPlannedTaskSummary = {
      ticketKey: single.ticketKey,
      title: single.ticket.title,
      wave: 0,
      track: single.trackResult.track,
      trackSource: single.trackResult.source,
      roleKey: single.roleResult?.roleKey ?? '',
      roleName: single.roleResult?.roleName ?? '',
      roleMatchSource: single.roleResult?.matchSource ?? 'default',
      ...(single.roleResult
        ? {
            assignmentKind: single.roleResult.assignment.kind,
            assignmentSource: single.roleResult.assignment.source,
            assignmentReason: single.roleResult.assignment.reason,
            departmentId: single.roleResult.assignment.departmentId,
            departmentName: single.roleResult.assignment.departmentName,
            matchedScopeTerms: [...single.roleResult.assignment.matchedTerms],
          }
        : {}),
      writeTools: single.writeTools,
      workspaceIsolation: dagDec.recommendedIsolation,
      escalatedWorktreeCollision: collisionEscalatedByKey.get(single.ticketKey) === true,
      escalatedWriteConflict: false,
      selectedAgent: alloc.selectedHop.agent,
      selectedModel: alloc.selectedHop.model,
      selectedEffort: alloc.selectedHop.effort,
      hopIndex: alloc.selectedHopIndex,
      routingDecision: alloc.routingDecision,
      candidatesStatus: alloc.hopStatuses,
      skipReasons: alloc.skipReasons,
      fidelityAdjustments: alloc.selectedHop.fidelityAdjustments,
      manifestSummary: manifest
        ? {
            injected: manifest.injected,
            fileCount: manifest.files.length,
            truncated: manifest.truncated,
            source: manifest.source,
            reason: manifest.reason ?? undefined,
          }
        : null,
    }

    const requiresConfirmation =
      alloc.routingDecision === 'serialized_all_full' ||
      alloc.routingDecision === 'degraded_all_cooled' ||
      alloc.routingDecision === 'unavailable_all'

    return {
      ok: true,
      status: 'planned',
      executionPath: 'path_b',
      smartRoutingEffective,
      effectiveLeanLevel,
      hostKind,
      waves: [[single.ticketKey]],
      tasks: [taskSummary],
      writeConflictSerializationEdges: [],
      concurrencySerializationEdges: [],
      requiresConfirmation,
      pathBBrief,
      escalatedWorktreeNotice,
      nonGitCollisionWarning,
    }
  }

  // Stage 6 & 7 (Path A): Integration branch, specs/<key>.md, P1–P7 self-check, plan.json v3, coordinator-pack.md + prompt
  const planId = generatePlanId(currentNow)
  const planDir = path.join(path.resolve(deps.dataDir), 'plans', planId)
  const specsDir = path.join(planDir, 'specs')
  const planJsonPath = path.join(planDir, 'plan.json')
  const runJsonPath = path.join(planDir, 'run.json')
  const coordinatorPackPath = path.join(planDir, 'coordinator-pack.md')

  const integrationBranch =
    (typeof request.integrationBranch === 'string' && request.integrationBranch.trim()) ||
    buildDefaultIntegrationBranch(planId, request.objective)
  const baseCommit =
    (typeof request.baseCommit === 'string' && request.baseCommit.trim()) ||
    (workspaceDir && isGitRepo ? await resolveGitHeadCommit(workspaceDir) : null)
  const detectedInstallDeps =
    (typeof request.installDepsCommand === 'string' && request.installDepsCommand.trim()) ||
    (workspaceDir ? await detectInstallDepsCommand(workspaceDir) : null)

  const commandBuilders = deps.commandBuilders ?? createDefaultCommandBuilders()
  const isPaired = hostKind === 'paired-server'
  const targetServer = isPaired ? (deps.serverName || '<server>') : undefined
  const environment = isPaired ? undefined : 'local'

  const coordinatorRes = resolveCoordinatorCandidate({
    config: cfg,
    workspacePreset: deps.workspacePreset,
    smartRoutingEffective,
    coordinatorAgent: request.coordinatorAgent,
    coordinatorModel: request.coordinatorModel,
    coordinatorEffort: request.coordinatorEffort,
    agentCatalog: deps.agentCatalog,
    concurrencySnapshot: deps.concurrencySnapshot,
    cooldownSnapshot: deps.cooldownSnapshot,
    now: currentNow,
  })

  const disclosures: string[] = []
  if (coordinatorRes.candidate.failoverDisclosure) {
    disclosures.push(
      `领队从 ${coordinatorRes.candidate.failoverDisclosure.from.agent} 切至 ${coordinatorRes.candidate.agent}`,
    )
  }
  if (dagResult.writeConflictSerializationEdges.length > 0) {
    disclosures.push(`写冲突串行边 ${dagResult.writeConflictSerializationEdges.length} 条`)
  }
  if (concurrencyApplied.concurrencySerializationEdges.length > 0) {
    disclosures.push(`并发串行边 ${concurrencyApplied.concurrencySerializationEdges.length} 条`)
  }

  const writeConflictEdgeIndex = new Map<string, string>()
  for (const e of dagResult.writeConflictSerializationEdges) {
    writeConflictEdgeIndex.set(`${e.from}->${e.to}`, e.reason)
  }
  const concurrencyEdgeIndex = new Map<string, string>()
  for (const e of concurrencyApplied.concurrencySerializationEdges) {
    concurrencyEdgeIndex.set(`${e.fromTaskId}->${e.toTaskId}`, `${e.reason}:${e.agent}`)
  }

  const builtSpecs: Array<{ ticketKey: string; markdown: string; bytes: number; sha256: string; path: string }> = []
  const packEntries: CoordinatorPackTaskEntry[] = []
  const plannedTasks: DemandPlannedTaskSummary[] = []
  const planJsonTasks: Array<Record<string, unknown>> = []
  const allDependencyEdges: PlanDependencyEdge[] = []
  const principleTicketEntries: PlanPrincipleTicketEntry[] = []

  let anyTaskRequiresConfirmation = coordinatorRes.requiresConfirmation

  for (const ct of classifiedTickets) {
    const dagDec = dagResult.decisions[ct.ticketKey]
    const alloc = concurrencyApplied.decisionsByTaskId[ct.ticketKey]
    const persona = personaByTicketKey.get(ct.ticketKey)
    const manifest = manifestByTicketKey.get(ct.ticketKey) ?? null
    const specPath = path.join(specsDir, sanitizeSpecFilename(ct.ticketKey))

    // Spec §4.1 P2 & ADR-0015: every implementation ticket starts in a new-child worktree off the Integration Branch
    const effectiveIsolation: WorkspaceIsolation =
      ct.writeTools && isGitRepo !== false && ct.ticket.workspaceIsolation !== 'current'
        ? 'new-child'
        : dagDec.recommendedIsolation
    const taskBaseBranch = effectiveIsolation === 'new-child' ? integrationBranch : null

    if (dagDec.escalatedWriteConflict) {
      disclosures.push(`#${ct.ticketKey} 写冲突升格 new-child`)
    }
    if (alloc.selectedHopIndex > 0) {
      disclosures.push(`#${ct.ticketKey} ${alloc.routingDecision} -> ${alloc.selectedHop.agent}`)
    }
    if (
      alloc.routingDecision === 'degraded_all_cooled' ||
      alloc.routingDecision === 'unavailable_all'
    ) {
      anyTaskRequiresConfirmation = true
    }

    const builtSpec = buildPlanSpecFile({
      planId,
      ticketKey: ct.ticketKey,
      title: ct.ticket.title,
      body: ct.ticket.body,
      url: ct.ticket.url,
      files: ct.ticket.files,
      declaredChecks: ct.ticket.declaredChecks,
      installDepsCommand: ct.ticket.installDepsCommand ?? detectedInstallDeps,
      integrationBranch: ct.writeTools ? integrationBranch : null,
      baseCommit: ct.writeTools ? baseCommit : null,
      smartRoutingEffective,
      leanCodingLevel: effectiveLeanLevel,
      roleKey: ct.roleResult?.roleKey,
      roleName: ct.roleResult?.roleName,
      assignmentKind: ct.roleResult?.assignment.kind,
      departmentName: ct.roleResult?.assignment.departmentName,
      personaMarkdown: persona?.markdown,
      personaPath: persona?.personaPath,
      track: ct.trackResult.track,
      isolation: effectiveIsolation,
      writeTools: ct.writeTools,
      plannedPrimary: alloc.plannedPrimary.agent,
      selectedAgent: alloc.selectedHop.agent,
      selectedModel: alloc.selectedHop.model,
      selectedEffort: alloc.selectedHop.effort,
      routingDecision: alloc.routingDecision,
      hopIndex: alloc.selectedHopIndex,
      workspaceManifest: manifest,
    })

    builtSpecs.push({
      ticketKey: ct.ticketKey,
      markdown: builtSpec.markdown,
      bytes: builtSpec.bytes,
      sha256: builtSpec.sha256,
      path: specPath,
    })

    const effectiveDeps = concurrencyApplied.effectiveDependsOnByTaskId[ct.ticketKey] ?? []
    const explicitDepSet = new Set(ct.depsInBatch)
    const taskDependencyEdges: PlanDependencyEdge[] = effectiveDeps.map((depKey) => {
      const pairKey = `${depKey}->${ct.ticketKey}`
      const isExplicit = explicitDepSet.has(depKey)
      const conflictReason = writeConflictEdgeIndex.get(pairKey) ?? concurrencyEdgeIndex.get(pairKey)
      const edge: PlanDependencyEdge =
        !isExplicit && conflictReason
          ? {
              from: depKey,
              to: ct.ticketKey,
              kind: 'avoid_same_file_conflict',
              label: EDGE_LABEL_CONFLICT,
              reason: conflictReason,
            }
          : {
              from: depKey,
              to: ct.ticketKey,
              kind: 'artifact_dependency',
              label: EDGE_LABEL_ARTIFACT,
              reason: isExplicit ? 'explicit_dependency' : 'default_artifact_dependency',
            }
      allDependencyEdges.push(edge)
      return edge
    })

    const depPlaceholders = effectiveDeps.map((d) => `<id_#${d}>`)
    const taskPlaceholder = `<id_#${ct.ticketKey}>`

    const taskCreateCommand = commandBuilders.buildTaskCreateCommand({
      taskTitle: builtSpec.taskTitle,
      specFile: specPath,
      dependsOn: depPlaceholders,
      environment,
      targetServer,
    })

    const workerStartCommand = commandBuilders.buildWorkerStartCommand({
      agent: alloc.selectedHop.agent,
      model: alloc.selectedHop.effectiveCliModel,
      effort: alloc.selectedHop.effectiveCliEffort,
      workspaceIsolation: effectiveIsolation,
      baseBranch: taskBaseBranch,
      taskIdPlaceholder: taskPlaceholder,
      environment,
      targetServer,
    })

    const retryRecipes = smartRoutingEffective
      ? compileRetryRecipesForTask({
          ticketKey: ct.ticketKey,
          fallbackCandidates: alloc.fallbackCandidates,
          compiledChain: alloc.compiledChain,
          isolation: effectiveIsolation,
          baseBranch: taskBaseBranch,
          hostKind,
          serverName: deps.serverName,
          agentCatalog: deps.agentCatalog,
          commandBuilders,
        })
      : []

    principleTicketEntries.push({
      ticketKey: ct.ticketKey,
      title: ct.ticket.title,
      body: ct.ticket.body,
      labels: ct.ticket.labels,
      files: ct.ticket.files,
      declaredChecks: ct.ticket.declaredChecks,
      ticketKind: ct.ticket.ticketKind,
      roleKey: ct.ticket.roleKey,
      track: ct.trackResult.track,
      enableWriteTools: ct.ticket.enableWriteTools,
      writeTools: ct.writeTools,
      workerStartCommand,
      specMarkdown: builtSpec.markdown,
      assignment: ct.roleResult?.assignment ?? null,
      activeTaskCount: ct.ticket.activeTaskCount,
    })

    packEntries.push({
      ticketKey: ct.ticketKey,
      taskTitle: builtSpec.taskTitle,
      wave: dagDec.waveIndex,
      track: ct.trackResult.track,
      roleKey: ct.roleResult?.roleKey,
      roleName: ct.roleResult?.roleName,
      writeTools: ct.writeTools,
      workspaceIsolation: effectiveIsolation,
      selectedAgent: alloc.selectedHop.agent,
      selectedModel: alloc.selectedHop.model,
      selectedEffort: alloc.selectedHop.effort,
      routingDecision: alloc.routingDecision,
      hopIndex: alloc.selectedHopIndex,
      specFilePath: specPath,
      effectiveDependsOn: effectiveDeps,
      dependencyEdges: taskDependencyEdges,
      taskCreateCommand,
      workerStartCommand,
      retryRecipes,
      note: alloc.warning ?? (dagDec.escalatedWriteConflict ? '同波写冲突已升格 new-child' : null),
    })

    plannedTasks.push({
      ticketKey: ct.ticketKey,
      title: ct.ticket.title,
      wave: dagDec.waveIndex,
      track: ct.trackResult.track,
      trackSource: ct.trackResult.source,
      roleKey: ct.roleResult?.roleKey ?? '',
      roleName: ct.roleResult?.roleName ?? '',
      roleMatchSource: ct.roleResult?.matchSource ?? 'default',
      ...(ct.roleResult
        ? {
            assignmentKind: ct.roleResult.assignment.kind,
            assignmentSource: ct.roleResult.assignment.source,
            assignmentReason: ct.roleResult.assignment.reason,
            departmentId: ct.roleResult.assignment.departmentId,
            departmentName: ct.roleResult.assignment.departmentName,
            matchedScopeTerms: [...ct.roleResult.assignment.matchedTerms],
          }
        : {}),
      writeTools: ct.writeTools,
      workspaceIsolation: effectiveIsolation,
      escalatedWorktreeCollision: false,
      escalatedWriteConflict: dagDec.escalatedWriteConflict,
      selectedAgent: alloc.selectedHop.agent,
      selectedModel: alloc.selectedHop.model,
      selectedEffort: alloc.selectedHop.effort,
      hopIndex: alloc.selectedHopIndex,
      routingDecision: alloc.routingDecision,
      candidatesStatus: alloc.hopStatuses,
      skipReasons: alloc.skipReasons,
      fidelityAdjustments: alloc.selectedHop.fidelityAdjustments,
      manifestSummary: manifest
        ? {
            injected: manifest.injected,
            fileCount: manifest.files.length,
            truncated: manifest.truncated,
            source: manifest.source,
            reason: manifest.reason ?? undefined,
          }
        : null,
      specPath,
    })

    planJsonTasks.push({
      ticketKey: ct.ticketKey,
      title: ct.ticket.title,
      taskTitle: builtSpec.taskTitle,
      wave: dagDec.waveIndex,
      track: ct.trackResult.track,
      trackSource: ct.trackResult.source,
      roleKey: ct.roleResult?.roleKey ?? null,
      roleName: ct.roleResult?.roleName ?? null,
      roleMatchSource: ct.roleResult?.matchSource ?? null,
      assignmentKind: ct.roleResult?.assignment.kind ?? null,
      assignmentSource: ct.roleResult?.assignment.source ?? null,
      assignmentReason: ct.roleResult?.assignment.reason ?? null,
      departmentId: ct.roleResult?.assignment.departmentId ?? null,
      departmentName: ct.roleResult?.assignment.departmentName ?? null,
      matchedScopeTerms: ct.roleResult ? [...ct.roleResult.assignment.matchedTerms] : [],
      isolation: effectiveIsolation,
      baseBranch: taskBaseBranch,
      writeTools: ct.writeTools,
      escalatedWriteConflict: dagDec.escalatedWriteConflict,
      plannedPrimary: alloc.plannedPrimary.agent,
      selectedAgent: alloc.selectedHop.agent,
      selectedModel: alloc.selectedHop.model,
      selectedEffort: alloc.selectedHop.effort,
      routingDecision: alloc.routingDecision,
      hopIndex: alloc.selectedHopIndex,
      specPath,
      specBytes: builtSpec.bytes,
      specSha256: builtSpec.sha256,
      dependsOn: ct.depsInBatch,
      effectiveDependsOn: effectiveDeps,
      blockedBy: effectiveDeps,
      dependencyEdges: taskDependencyEdges,
      taskCreateCommand,
      workerStartCommand,
      retryRecipes,
      candidatesStatus: alloc.hopStatuses,
      skipReasons: alloc.skipReasons,
      fidelityAdjustments: alloc.compiledChain.fidelityAdjustments,
    })
  }

  const concurrencyCeiling = computePlanConcurrencyCeiling({
    requestCeiling: request.concurrencyCeiling,
    config: cfg,
    selectedAgents: plannedTasks.map((t) => t.selectedAgent),
    maxWaveParallelism: dagResult.maxWaveParallelism,
    writeConflictEdgeCount: dagResult.writeConflictSerializationEdges.length,
    ticketCount: classifiedTickets.length,
  })

  const mergedActiveTasks: Record<string, number> = {
    ...(deps.activeTasksByTicket ?? {}),
    ...(request.activeTasksByTicket ?? {}),
  }

  // Built before the gate: P8 needs the real command material to render a probe
  // coordinator pack that is byte-identical to the one launched after the gate.
  const runCreateCommand = commandBuilders.buildRunCreateCommand({
    objective: request.objective,
    environment: 'local',
    targetServer,
  })

  const decisionTaskCreateCommand = (
    commandBuilders.buildDecisionTaskCreateCommand ??
    createDefaultCommandBuilders().buildDecisionTaskCreateCommand!
  )({
    title: DECISION_WAIT_TASK_TITLE,
    environment,
    targetServer,
  })

  const coordinatorPackBase = {
    planId,
    objective: request.objective,
    workspaceDir: workspaceDir || '(workspace)',
    hostKind,
    smartRoutingEffective,
    planJsonPath,
    runJsonPath,
    integrationBranch,
    baseCommit,
    concurrencyCeiling,
    runCreateCommand,
    decisionTaskTitle: DECISION_WAIT_TASK_TITLE,
    decisionTaskCreateCommand,
    dependencyEdges: allDependencyEdges,
    tasks: packEntries,
    disclosures,
    writeConflictEdgeCount: dagResult.writeConflictSerializationEdges.length,
    concurrencyEdgeCount: concurrencyApplied.concurrencySerializationEdges.length,
  }

  // Spec §4.1 & §4.2: Run deterministic principle self-check AFTER plan generation and BEFORE writing pack!
  const principleChecklist: PlanPrincipleChecklistResult = evaluatePlanPrinciples({
    tickets: principleTicketEntries,
    integrationBranch,
    baseCommit,
    isGitRepo,
    concurrencyCeiling,
    departmentIndex: roster?.departmentIndex ?? deps.departmentIndex ?? null,
    activeTasksByTicket: mergedActiveTasks,
    coordinatorPackInput: coordinatorPackBase,
  })

  const writeConflictEdgesOut = dagResult.writeConflictSerializationEdges.map((e) => ({
    from: e.from,
    to: e.to,
    reason: e.reason,
  }))
  const concurrencyEdgesOut = concurrencyApplied.concurrencySerializationEdges.map((e) => ({
    from: e.fromTaskId,
    to: e.toTaskId,
    reason: `${e.reason}:${e.agent}`,
  }))

  // Blocking gate: if any blocking principle failed and enforcement is active, NEVER write pack or artifacts!
  if (deps.blockOnPrincipleViolation && principleChecklist.hasBlocking) {
    const blockingItems = principleChecklist.items.filter((i) => i.status === 'blocking')
    const blockingDetails = blockingItems.map(
      (i) => `${i.id}(${i.details.join('；') || i.summary})`,
    )
    const p8Item = blockingItems.find((i) => i.id === 'P8')
    const p8Hint = p8Item?.quickFixHint ? `（建议：${p8Item.quickFixHint}）` : ''
    return {
      ok: false,
      status: 'plan_blocked',
      executionPath: 'path_a',
      smartRoutingEffective,
      effectiveLeanLevel,
      hostKind,
      planId,
      integrationBranch,
      baseCommit,
      concurrencyCeiling,
      decisionTaskTitle: DECISION_WAIT_TASK_TITLE,
      dependencyEdges: allDependencyEdges,
      principleChecklist,
      coordinatorCandidate: coordinatorRes.candidate,
      waves: dagResult.waves.map((w) => w.taskIds),
      tasks: plannedTasks,
      writeConflictSerializationEdges: writeConflictEdgesOut,
      concurrencySerializationEdges: concurrencyEdgesOut,
      requiresConfirmation: anyTaskRequiresConfirmation,
      message: `${principleChecklist.summaryLine}：${blockingDetails.join('；')}${p8Hint}`,
    }
  }

  const packBuilt = buildCoordinatorPack({
    ...coordinatorPackBase,
    principleChecklist,
  })

  const promptBuilt = buildCoordinatorPrompt({
    objective: request.objective,
    coordinatorPackPath,
    ticketCount: classifiedTickets.length,
    waveCount: dagResult.waveCount,
  })

  const planJsonPayload: Record<string, unknown> = {
    schemaVersion: PLAN_SCHEMA_VERSION,
    planId,
    createdAt: new Date(currentNow).toISOString(),
    objective: request.objective,
    workspaceDir,
    hostKind,
    smartRoutingEffective,
    ...(effectiveLeanLevel !== 'off' ? { effectiveLeanLevel } : {}),
    integrationBranch,
    baseCommit,
    concurrencyCeiling,
    decisionTaskTitle: DECISION_WAIT_TASK_TITLE,
    decisionTaskCreateCommand,
    principleChecklist,
    dependencyEdges: allDependencyEdges,
    waves: dagResult.waves.map((w) => w.taskIds),
    coordinatorCandidate: coordinatorRes.candidate,
    runCreateCommand,
    writeConflictSerializationEdges: writeConflictEdgesOut,
    concurrencySerializationEdges: concurrencyEdgesOut,
    tasks: planJsonTasks,
  }

  if (deps.materialize !== false) {
    await materializePlanArtifacts({
      dataDir: deps.dataDir,
      planId,
      specs: builtSpecs.map((s) => ({ ticketKey: s.ticketKey, markdown: s.markdown })),
      planJson: planJsonPayload,
      coordinatorPackMarkdown: packBuilt.markdown,
      now: currentNow,
    })
  }

  const specFilesByTicketKey: Record<string, { bytes: number; sha256: string; path: string }> = {}
  for (const s of builtSpecs) {
    specFilesByTicketKey[s.ticketKey] = { bytes: s.bytes, sha256: s.sha256, path: s.path }
  }

  return {
    ok: true,
    status: 'planned',
    executionPath: 'path_a',
    smartRoutingEffective,
    effectiveLeanLevel,
    hostKind,
    planId,
    planDir,
    coordinatorPackPath,
    planJsonPath,
    coordinatorPrompt: promptBuilt.prompt,
    integrationBranch,
    baseCommit,
    concurrencyCeiling,
    decisionTaskTitle: DECISION_WAIT_TASK_TITLE,
    dependencyEdges: allDependencyEdges,
    principleChecklist,
    coordinatorCandidate: coordinatorRes.candidate,
    waves: dagResult.waves.map((w) => w.taskIds),
    tasks: plannedTasks,
    writeConflictSerializationEdges: writeConflictEdgesOut,
    concurrencySerializationEdges: concurrencyEdgesOut,
    requiresConfirmation: anyTaskRequiresConfirmation,
    coordinatorPackChars: packBuilt.chars,
    coordinatorPackMaxChars: packBuilt.maxChars,
    specFilesByTicketKey,
  }
}

export { collectWorkspaceManifest }
