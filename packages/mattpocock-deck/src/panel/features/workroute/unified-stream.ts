/**
 * src/panel/features/workroute/unified-stream.ts —— 运行态 WorkRoute 4 档单流归并、去重与过滤纯函数（FS-19）
 *
 * 职责：
 *   1. 按 `normalizeTicketKey` 将同时命中 `workRoute.tickets` 与活跃编排 Worker 的工单合并为单张 `UnifiedTicketItem`
 *      （高危并集状态 + 合并动作上下文，彻底杜绝同票双卡）；
 *   2. 严格按 4 档紧急度与确定性键排序：`rank(desc) → isInFocusedWorkspace(desc) → lastActivityAt(desc) → id(asc)`：
 *      - Tier 1 (Rank 5): 全部 pending Decision Gate 独立顶置；
 *      - Tier 2 (Rank 4/3): blocked / Worker failed|lost 未释放 (4) > waiting / waitingOnHuman (3)；
 *      - Tier 3 (Rank 2): working 单票 + 活跃编排 Run 轻量摘要条（含 pending-coordinator: 占位）+ 独立活跃 Worker；
 *      - Tier 4 (Rank 1/0): 活跃区 done（Tier 1–3 非空且 done > 3 时折入「已完成」）+ 底部唯一折叠区「历史与陈旧」
 *        （合并 stale 单票与已完结编排 Run）；
 *   3. 支持 `all | attention | orchestration` 三段过滤，并复用 `computeWorkRouteUrgencyCounts` 输出一致的「需处理」计数。
 */

import type {
  OrchestrationGateSummary,
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationWorkerSummary,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorkRouteState,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import {
  computeWorkRouteUrgencyCounts,
  normalizeTicketKey,
  type WorkRouteUrgencyCounts,
} from '../../../shared/workroute-urgency.js'
import type { WorkRouteFilterId } from '../../state/store.js'

export { normalizeTicketKey }

export const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:'
export const DONE_OVERFLOW_FOLD_THRESHOLD = 3

export type UnifiedTier = 1 | 2 | 3 | 4
export type UnifiedRank = 0 | 1 | 2 | 3 | 4 | 5

export interface UnifiedGateItem {
  readonly kind: 'gate'
  readonly id: string
  readonly tier: 1
  readonly rank: 5
  readonly isInFocusedWorkspace: boolean
  readonly lastActivityAt: number
  readonly isOrchestration: true
  readonly isAttention: true
  readonly gate: OrchestrationGateSummary
  readonly run: OrchestrationRunSummary
  readonly ticketKey: string | null
  readonly normalizedTicketKey: string
}

export interface UnifiedTicketItem {
  readonly kind: 'ticket'
  readonly id: string
  readonly tier: 2 | 3 | 4
  readonly rank: 0 | 1 | 2 | 3 | 4
  readonly isInFocusedWorkspace: boolean
  readonly lastActivityAt: number
  readonly isOrchestration: boolean
  readonly isAttention: boolean
  readonly effectiveState: WorkRouteState
  readonly ticket: WorkRouteSnapshotTicket
  readonly normalizedTicketKey: string
  /** 若同票命中活跃/未释放编排 Worker，归并其最高危 Worker 与所属 Run（杜绝同票双卡）。 */
  readonly mergedWorker: OrchestrationWorkerSummary | null
  readonly mergedWorkers: readonly OrchestrationWorkerSummary[]
  readonly mergedRun: OrchestrationRunSummary | null
}

export interface UnifiedRunSummaryItem {
  readonly kind: 'run'
  readonly id: string
  readonly tier: 3
  readonly rank: 2
  readonly isInFocusedWorkspace: boolean
  readonly lastActivityAt: number
  readonly isOrchestration: true
  readonly isAttention: false
  readonly run: OrchestrationRunSummary
  readonly isPendingCoordinator: boolean
}

export interface UnifiedWorkerItem {
  readonly kind: 'worker'
  readonly id: string
  readonly tier: 2 | 3 | 4
  readonly rank: 1 | 2 | 3 | 4
  readonly isInFocusedWorkspace: boolean
  readonly lastActivityAt: number
  readonly isOrchestration: true
  readonly isAttention: boolean
  readonly effectiveState: Exclude<WorkRouteState, 'stale'>
  readonly worker: OrchestrationWorkerSummary
  readonly run: OrchestrationRunSummary
  readonly normalizedTicketKey: string
}

export interface UnifiedHistoryRunItem {
  readonly kind: 'history-run'
  readonly id: string
  readonly tier: 4
  readonly rank: 0
  readonly isInFocusedWorkspace: boolean
  readonly lastActivityAt: number
  readonly isOrchestration: true
  readonly isAttention: false
  readonly run: OrchestrationRunSummary
}

export type UnifiedActiveItem =
  | UnifiedGateItem
  | UnifiedTicketItem
  | UnifiedRunSummaryItem
  | UnifiedWorkerItem

export type UnifiedHistoryItem = UnifiedTicketItem | UnifiedHistoryRunItem

export type UnifiedStreamItem = UnifiedActiveItem | UnifiedHistoryItem

export interface BuildUnifiedStreamInput {
  readonly workRoute: WorkRouteSnapshotData | null
  readonly orchestration: OrchestrationSnapshotData | null
  readonly filter?: WorkRouteFilterId
  readonly focusedWorkspaceId?: string | null
}

export interface UnifiedStreamResult {
  readonly filter: WorkRouteFilterId
  readonly urgency: WorkRouteUrgencyCounts
  /** Tier 1–3 主区条目（rank >= 2），已按确定性排序。 */
  readonly primaryItems: readonly UnifiedActiveItem[]
  /** Tier 4 活跃已完成条目（rank === 1），已按确定性排序。 */
  readonly doneItems: readonly UnifiedActiveItem[]
  /** Tier 1–3 非空且 done > 3 时默认折入「已完成 (N)」。 */
  readonly collapseDone: boolean
  /** Tier 4 底部唯一折叠区「历史与陈旧 (N)」（合并 stale 单票与已完结编排 Run）。 */
  readonly historyItems: readonly UnifiedHistoryItem[]
  /** 未过滤的全量活跃与历史统计，供空态分流与编排意图判断使用。 */
  readonly totalUnfilteredItems: number
  readonly hasOrchestrationIntent: boolean
}

export function isPendingCoordinatorRun(run: OrchestrationRunSummary): boolean {
  return typeof run.runId === 'string' && run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)
}

/**
 * 区分「活跃 Run」与「历史已完结且已释放 Run（默认收纳进历史与陈旧折叠区）」。
 * 活跃条件：待启动领队占位、有活跃 Worker、有待决 Gate、或仍有未退出/未释放 Worker。
 */
export function isSettledHistoryRun(run: OrchestrationRunSummary): boolean {
  if (isPendingCoordinatorRun(run)) return false
  if ((run.counts?.activeWorkers ?? 0) > 0 || (run.counts?.pendingGates ?? 0) > 0) return false
  if (Array.isArray(run.gates) && run.gates.some((g) => g.status === 'pending')) return false
  const workers = Array.isArray(run.workers) ? run.workers : []
  const hasUnreleasedWorker = workers.some(
    (w) => w.liveness !== 'exited' || w.terminalState !== 'released',
  )
  if (hasUnreleasedWorker) return false
  const totalTasks = run.counts?.totalTasks ?? 0
  const completedTasks = run.counts?.completedTasks ?? 0
  const failedTasks = run.counts?.failedTasks ?? 0
  const allTasksSettled = totalTasks > 0 && completedTasks + failedTasks >= totalTasks
  return allTasksSettled || workers.length > 0 || run.legacy === true
}

/** 仅统计活跃中的编排 Run（排除已完结历史 Run）。 */
export function countActiveOrchestrationRuns(snapshot: OrchestrationSnapshotData | null): number {
  if (!snapshot || !Array.isArray(snapshot.runs)) return 0
  return snapshot.runs.filter((run) => !isSettledHistoryRun(run)).length
}

export function isWorkerLive(worker: OrchestrationWorkerSummary): boolean {
  const liveness = (worker.liveness ?? '').trim().toLowerCase()
  const terminalState = (worker.terminalState ?? '').trim().toLowerCase()
  return liveness === 'live' || terminalState === 'active'
}

export function canReleaseWorker(worker: OrchestrationWorkerSummary): boolean {
  if (isWorkerLive(worker)) return false
  const terminalState = (worker.terminalState ?? '').trim().toLowerCase()
  return terminalState === 'reclaimable' || terminalState === 'retained'
}

function isWorkerSettledReleased(worker: OrchestrationWorkerSummary): boolean {
  const liveness = (worker.liveness ?? '').trim().toLowerCase()
  const terminalState = (worker.terminalState ?? '').trim().toLowerCase()
  return liveness === 'exited' && terminalState === 'released'
}

function parseTimestamp(raw: string | undefined, fallback: number): number {
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : fallback
}

function ticketStateRank(state: WorkRouteState): 0 | 1 | 2 | 3 | 4 {
  switch (state) {
    case 'blocked': return 4
    case 'waiting': return 3
    case 'working': return 2
    case 'done': return 1
    case 'stale': return 0
  }
}

function rankToEffectiveState(rank: 0 | 1 | 2 | 3 | 4): WorkRouteState {
  switch (rank) {
    case 4: return 'blocked'
    case 3: return 'waiting'
    case 2: return 'working'
    case 1: return 'done'
    case 0: return 'stale'
  }
}

function rankToTier(rank: 0 | 1 | 2 | 3 | 4): 2 | 3 | 4 {
  if (rank >= 3) return 2
  if (rank === 2) return 3
  return 4
}

export function classifyWorkerRank(worker: OrchestrationWorkerSummary): 1 | 2 | 3 | 4 {
  const state = (worker.state ?? '').trim().toLowerCase()
  const liveness = (worker.liveness ?? '').trim().toLowerCase()
  const terminalState = (worker.terminalState ?? '').trim().toLowerCase()
  const waiting = (worker.waitingOnHuman ?? '').trim().toLowerCase()

  if ((state === 'failed' || state === 'lost') && terminalState !== 'released') {
    return 4
  }
  if (waiting === 'blocked') {
    return 4
  }
  if (waiting && waiting !== 'none' && waiting !== 'unknown') {
    return 3
  }
  if (
    liveness === 'live'
    || (state !== 'succeeded' && state !== 'completed' && state !== 'failed' && state !== 'lost' && state !== 'done' && terminalState === 'active')
    || state === 'working'
    || state === 'dispatched'
  ) {
    return 2
  }
  return 1
}

export function compareUnifiedItems(a: UnifiedStreamItem, b: UnifiedStreamItem): number {
  if (b.rank !== a.rank) return b.rank - a.rank
  const focusDiff = Number(b.isInFocusedWorkspace) - Number(a.isInFocusedWorkspace)
  if (focusDiff !== 0) return focusDiff
  if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function resolveGateTicketKey(run: OrchestrationRunSummary, gate: OrchestrationGateSummary): string | null {
  if (gate.taskId) {
    const taskMatch = Array.isArray(run.tasks)
      ? run.tasks.find((task) => task.id === gate.taskId && task.ticketKey)
      : undefined
    if (taskMatch?.ticketKey) return taskMatch.ticketKey
    const workerMatch = Array.isArray(run.workers)
      ? run.workers.find((worker) => worker.taskId === gate.taskId && worker.ticketKey)
      : undefined
    if (workerMatch?.ticketKey) return workerMatch.ticketKey
  }
  return null
}

function isRunFocused(run: OrchestrationRunSummary, focusedWorkspaceId: string | null): boolean {
  if (!focusedWorkspaceId) return false
  if (run.coordinatorWorkspaceId && run.coordinatorWorkspaceId === focusedWorkspaceId) return true
  return false
}

function isWorkerFocused(
  worker: OrchestrationWorkerSummary,
  run: OrchestrationRunSummary,
  focusedWorkspaceId: string | null,
): boolean {
  if (!focusedWorkspaceId) return false
  if (worker.workspace && worker.workspace === focusedWorkspaceId) return true
  return isRunFocused(run, focusedWorkspaceId)
}

interface IndexedWorkerEntry {
  readonly worker: OrchestrationWorkerSummary
  readonly run: OrchestrationRunSummary
  readonly rank: 1 | 2 | 3 | 4
  readonly updatedAt: number
}

export function buildUnifiedWorkRouteStream(input: BuildUnifiedStreamInput): UnifiedStreamResult {
  const filter: WorkRouteFilterId = input.filter ?? 'all'
  const workRoute = input.workRoute
  const orchestration = input.orchestration
  const focusedWorkspaceId = input.focusedWorkspaceId !== undefined
    ? input.focusedWorkspaceId
    : (workRoute?.workspaceId ?? null)

  const urgency = computeWorkRouteUrgencyCounts(workRoute, orchestration)
  const orchFallbackAt = orchestration?.at ?? 0

  const allRuns = orchestration && orchestration.available !== false && Array.isArray(orchestration.runs)
    ? orchestration.runs
    : []
  const activeRuns = allRuns.filter((run) => !isSettledHistoryRun(run))
  const settledRuns = allRuns.filter((run) => isSettledHistoryRun(run))

  const allTickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : []
  const hasOrchestrationIntent = Boolean(
    filter === 'orchestration'
    || allRuns.length > 0
    || allTickets.some((ticket) => Boolean(ticket.orchestrationRunId)),
  )

  // 1. 收集活跃 Run 的待决 Gate、Run 摘要条、以及按规范化票号索引的活跃/未释放 Worker
  const gateItems: UnifiedGateItem[] = []
  const runSummaryItems: UnifiedRunSummaryItem[] = []
  const workersByNormalizedKey = new Map<string, IndexedWorkerEntry[]>()
  const keylessWorkers: IndexedWorkerEntry[] = []

  for (const run of activeRuns) {
    const runAt = parseTimestamp(run.updatedAt ?? run.createdAt, orchFallbackAt)
    const runFocused = isRunFocused(run, focusedWorkspaceId)

    // Pending Decision Gates -> Tier 1 (Rank 5)
    const gates = Array.isArray(run.gates) ? run.gates : []
    for (const gate of gates) {
      if (!gate || gate.status !== 'pending') continue
      const ticketKey = resolveGateTicketKey(run, gate)
      gateItems.push({
        kind: 'gate',
        id: `gate:${run.runId}:${gate.id}`,
        tier: 1,
        rank: 5,
        isInFocusedWorkspace: runFocused,
        lastActivityAt: runAt,
        isOrchestration: true,
        isAttention: true,
        gate,
        run,
        ticketKey,
        normalizedTicketKey: normalizeTicketKey(ticketKey),
      })
    }

    // Active Run Summary Strip -> Tier 3 (Rank 2)
    runSummaryItems.push({
      kind: 'run',
      id: `run:${run.runId}`,
      tier: 3,
      rank: 2,
      isInFocusedWorkspace: runFocused,
      lastActivityAt: runAt,
      isOrchestration: true,
      isAttention: false,
      run,
      isPendingCoordinator: isPendingCoordinatorRun(run),
    })

    // Active / unreleased workers
    const workers = Array.isArray(run.workers) ? run.workers : []
    for (const worker of workers) {
      if (!worker || isWorkerSettledReleased(worker)) continue
      const entry: IndexedWorkerEntry = {
        worker,
        run,
        rank: classifyWorkerRank(worker),
        updatedAt: runAt,
      }
      const normKey = normalizeTicketKey(worker.ticketKey)
      if (normKey) {
        const list = workersByNormalizedKey.get(normKey)
        if (list) list.push(entry)
        else workersByNormalizedKey.set(normKey, [entry])
      } else {
        keylessWorkers.push(entry)
      }
    }
  }

  // 2. 将 workRoute.tickets 与同票编排 Worker 归并为单张 UnifiedTicketItem（高危并集）
  const consumedWorkerKeys = new Set<string>()
  const ticketActiveItems: UnifiedTicketItem[] = []
  const staleTicketItems: UnifiedTicketItem[] = []

  // 去重防御：若 workRoute.tickets 自身出现同规范键重复，取高危并集保留单张
  const dedupedTickets = new Map<string, WorkRouteSnapshotTicket>()
  const ticketOrder: string[] = []
  for (const ticket of allTickets) {
    if (!ticket) continue
    const norm = normalizeTicketKey(ticket.ticketKey) || ticket.ticketKey
    const existing = dedupedTickets.get(norm)
    if (!existing) {
      dedupedTickets.set(norm, ticket)
      ticketOrder.push(norm)
    } else {
      const nextRank = ticketStateRank(ticket.state)
      const prevRank = ticketStateRank(existing.state)
      if (nextRank > prevRank || (nextRank === prevRank && (ticket.lastActivityAt || 0) > (existing.lastActivityAt || 0))) {
        dedupedTickets.set(norm, ticket)
      }
    }
  }

  for (const normKey of ticketOrder) {
    const ticket = dedupedTickets.get(normKey)!
    const matchedEntries = workersByNormalizedKey.get(normKey) ?? []
    if (matchedEntries.length > 0) {
      consumedWorkerKeys.add(normKey)
    }

    const sortedWorkers = matchedEntries.slice().sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.worker.dispatchId < b.worker.dispatchId ? -1 : a.worker.dispatchId > b.worker.dispatchId ? 1 : 0
    })
    const primaryWorkerEntry = sortedWorkers[0] ?? null

    const tRank = ticketStateRank(ticket.state)
    const wRank = primaryWorkerEntry ? primaryWorkerEntry.rank : 0
    const mergedRank = Math.max(tRank, wRank) as 0 | 1 | 2 | 3 | 4
    const effectiveState = rankToEffectiveState(mergedRank)
    const ticketFocused = Boolean(focusedWorkspaceId && Array.isArray(ticket.workspaceIds) && ticket.workspaceIds.includes(focusedWorkspaceId))
    const workerFocused = primaryWorkerEntry
      ? isWorkerFocused(primaryWorkerEntry.worker, primaryWorkerEntry.run, focusedWorkspaceId)
      : false
    const lastActivityAt = Math.max(
      Number(ticket.lastActivityAt || 0),
      primaryWorkerEntry ? primaryWorkerEntry.updatedAt : 0,
    )

    const unifiedTicket: UnifiedTicketItem = {
      kind: 'ticket',
      id: `ticket:${normKey}`,
      tier: rankToTier(mergedRank),
      rank: mergedRank,
      isInFocusedWorkspace: ticketFocused || workerFocused,
      lastActivityAt,
      isOrchestration: Boolean(primaryWorkerEntry || ticket.orchestrationRunId),
      isAttention: mergedRank >= 3,
      effectiveState,
      ticket,
      normalizedTicketKey: normKey,
      mergedWorker: primaryWorkerEntry ? primaryWorkerEntry.worker : null,
      mergedWorkers: sortedWorkers.map((e) => e.worker),
      mergedRun: primaryWorkerEntry ? primaryWorkerEntry.run : null,
    }

    if (mergedRank === 0) {
      staleTicketItems.push(unifiedTicket)
    } else {
      ticketActiveItems.push(unifiedTicket)
    }
  }

  // 3. 未命中 workRoute.tickets 的独立活跃/未释放 Worker（含带票号与无票号）
  const standaloneWorkerItems: UnifiedWorkerItem[] = []
  for (const [normKey, entries] of workersByNormalizedKey.entries()) {
    if (consumedWorkerKeys.has(normKey)) continue
    // 同票号多 Worker 也收敛为高危主卡，避免同票双卡
    const sorted = entries.slice().sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.worker.dispatchId < b.worker.dispatchId ? -1 : a.worker.dispatchId > b.worker.dispatchId ? 1 : 0
    })
    const best = sorted[0]!
    const eff = rankToEffectiveState(best.rank) as Exclude<WorkRouteState, 'stale'>
    standaloneWorkerItems.push({
      kind: 'worker',
      id: `worker:${best.worker.dispatchId}`,
      tier: rankToTier(best.rank),
      rank: best.rank,
      isInFocusedWorkspace: isWorkerFocused(best.worker, best.run, focusedWorkspaceId),
      lastActivityAt: best.updatedAt,
      isOrchestration: true,
      isAttention: best.rank >= 3,
      effectiveState: eff,
      worker: best.worker,
      run: best.run,
      normalizedTicketKey: normKey,
    })
  }
  for (const entry of keylessWorkers) {
    const eff = rankToEffectiveState(entry.rank) as Exclude<WorkRouteState, 'stale'>
    standaloneWorkerItems.push({
      kind: 'worker',
      id: `worker:${entry.worker.dispatchId}`,
      tier: rankToTier(entry.rank),
      rank: entry.rank,
      isInFocusedWorkspace: isWorkerFocused(entry.worker, entry.run, focusedWorkspaceId),
      lastActivityAt: entry.updatedAt,
      isOrchestration: true,
      isAttention: entry.rank >= 3,
      effectiveState: eff,
      worker: entry.worker,
      run: entry.run,
      normalizedTicketKey: '',
    })
  }

  // 4. 已完结编排 Run -> 底部历史与陈旧区
  const historyRunItems: UnifiedHistoryRunItem[] = settledRuns.map((run) => ({
    kind: 'history-run',
    id: `history-run:${run.runId}`,
    tier: 4,
    rank: 0,
    isInFocusedWorkspace: isRunFocused(run, focusedWorkspaceId),
    lastActivityAt: parseTimestamp(run.updatedAt ?? run.createdAt, orchFallbackAt),
    isOrchestration: true,
    isAttention: false,
    run,
  }))

  const allActiveItems: UnifiedActiveItem[] = [
    ...gateItems,
    ...ticketActiveItems,
    ...runSummaryItems,
    ...standaloneWorkerItems,
  ]
  const allHistoryItems: UnifiedHistoryItem[] = [
    ...staleTicketItems,
    ...historyRunItems,
  ]
  const totalUnfilteredItems = allActiveItems.length + allHistoryItems.length

  // 5. 按过滤段筛选
  const matchesFilter = (item: UnifiedStreamItem): boolean => {
    if (filter === 'all') return true
    if (filter === 'attention') return item.isAttention
    return item.isOrchestration
  }

  const filteredActive = allActiveItems.filter(matchesFilter).sort(compareUnifiedItems)
  const filteredHistory = filter === 'attention'
    ? []
    : allHistoryItems.filter(matchesFilter).sort(compareUnifiedItems)

  const primaryItems = filteredActive.filter((item) => item.rank >= 2)
  const doneItems = filteredActive.filter((item) => item.rank === 1)
  const collapseDone = primaryItems.length > 0 && doneItems.length > DONE_OVERFLOW_FOLD_THRESHOLD

  return {
    filter,
    urgency,
    primaryItems,
    doneItems,
    collapseDone,
    historyItems: filteredHistory,
    totalUnfilteredItems,
    hasOrchestrationIntent,
  }
}
