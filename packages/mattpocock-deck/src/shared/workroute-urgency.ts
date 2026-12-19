/**
 * src/shared/workroute-urgency.ts —— WorkRoute 与编排运行态紧急度统一计数纯函数（FS-20）
 *
 * 零 Node 依赖、零同层导入，供 Worker 状态栏（`status-bar.ts`）与面板（Tab 徽章 / WorkRoute 单流）共用同一真源：
 *   - 按 `normalizeTicketKey` 对同时命中单票 WorkRoute 与活跃编排 Worker 的工单做去重归并（取高危并集）；
 *   - 每条 `status === 'pending'` 的 Decision Gate 始终独立计入 `pendingGates`；
 *   - `totalAttention = pendingGates + blocked + waiting`；`totalActive = totalAttention + working`。
 */

export interface WorkRouteUrgencyTicketLike {
  readonly ticketKey?: string | null
  readonly state?: string | null
  readonly live?: boolean
}

export interface WorkRouteUrgencySnapshotLike {
  readonly tickets?: ReadonlyArray<WorkRouteUrgencyTicketLike> | null
}

export interface OrchestrationUrgencyGateLike {
  readonly status?: string | null
}

export interface OrchestrationUrgencyWorkerLike {
  readonly ticketKey?: string | null
  readonly state?: string | null
  readonly liveness?: string | null
  readonly terminalState?: string | null
  readonly waitingOnHuman?: string | null
}

export interface OrchestrationUrgencyRunLike {
  readonly runId?: string | null
  readonly legacy?: boolean
  readonly gates?: ReadonlyArray<OrchestrationUrgencyGateLike> | null
  readonly workers?: ReadonlyArray<OrchestrationUrgencyWorkerLike> | null
}

export interface OrchestrationUrgencySnapshotLike {
  readonly available?: boolean
  readonly runs?: ReadonlyArray<OrchestrationUrgencyRunLike> | null
}

export interface WorkRouteUrgencyCounts {
  pendingGates: number
  blocked: number
  waiting: number
  working: number
  totalAttention: number
  totalActive: number
}

type ActiveSeverity = 'blocked' | 'waiting' | 'working'

const SEVERITY_RANK: Readonly<Record<ActiveSeverity, number>> = Object.freeze({
  blocked: 3,
  waiting: 2,
  working: 1,
})

const PENDING_COORDINATOR_PREFIX = 'pending-coordinator:'

/** 规范化工单号用于跨 WorkRoute / 编排 Worker / 看板卡片同票去重：去首尾空白、剥前导 `#`、转小写。 */
export function normalizeTicketKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^#+/, '').trim().toLowerCase()
}

function maxSeverity(a: ActiveSeverity | undefined, b: ActiveSeverity): ActiveSeverity {
  if (!a) return b
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a
}

function classifyWorkerSeverity(worker: OrchestrationUrgencyWorkerLike | null | undefined): ActiveSeverity | null {
  if (!worker) return null
  const state = typeof worker.state === 'string' ? worker.state.trim().toLowerCase() : ''
  const liveness = typeof worker.liveness === 'string' ? worker.liveness.trim().toLowerCase() : ''
  const terminalState = typeof worker.terminalState === 'string' ? worker.terminalState.trim().toLowerCase() : ''
  const waiting = typeof worker.waitingOnHuman === 'string' ? worker.waitingOnHuman.trim().toLowerCase() : ''

  if ((state === 'failed' || state === 'lost') && terminalState !== 'released') {
    return 'blocked'
  }
  if (waiting === 'blocked') {
    return 'blocked'
  }
  if (waiting === 'waiting') {
    return 'waiting'
  }
  if (
    liveness === 'live'
    || (state !== 'succeeded' && state !== 'failed' && state !== 'lost' && state !== 'done' && terminalState === 'active')
  ) {
    return 'working'
  }
  return null
}

/**
 * 计算 WorkRoute 与编排运行的统一紧急度计数（FS-20）：
 *   - 同票（`normalizeTicketKey` 相同）仅计 1 次，取 `blocked > waiting > working` 高危并集；
 *   - 无票号的活跃编排 Worker 独立计数；
 *   - 处于 `pending` 态的 `Decision Gate` 全部独立计入 `pendingGates`（不与单票抵扣）。
 */
export function computeWorkRouteUrgencyCounts(
  workRoute: WorkRouteUrgencySnapshotLike | null | undefined,
  orchestration: OrchestrationUrgencySnapshotLike | null | undefined,
): WorkRouteUrgencyCounts {
  const byTicketKey = new Map<string, ActiveSeverity>()
  let keylessBlocked = 0
  let keylessWaiting = 0
  let keylessWorking = 0
  let pendingGates = 0

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : []
  for (const ticket of tickets) {
    if (!ticket || ticket.live !== true) continue
    const state = typeof ticket.state === 'string' ? ticket.state.trim().toLowerCase() : ''
    if (state !== 'blocked' && state !== 'waiting' && state !== 'working') continue
    const key = normalizeTicketKey(ticket.ticketKey)
    if (key) {
      byTicketKey.set(key, maxSeverity(byTicketKey.get(key), state))
    } else if (state === 'blocked') {
      keylessBlocked += 1
    } else if (state === 'waiting') {
      keylessWaiting += 1
    } else {
      keylessWorking += 1
    }
  }

  const runs = orchestration && orchestration.available !== false && Array.isArray(orchestration.runs)
    ? orchestration.runs
    : []
  for (const run of runs) {
    if (!run || run.legacy === true) continue
    const runId = typeof run.runId === 'string' ? run.runId : ''
    if (runId.startsWith(PENDING_COORDINATOR_PREFIX)) continue

    const gates = Array.isArray(run.gates) ? run.gates : []
    for (const gate of gates) {
      if (gate && gate.status === 'pending') {
        pendingGates += 1
      }
    }

    const workers = Array.isArray(run.workers) ? run.workers : []
    for (const worker of workers) {
      const severity = classifyWorkerSeverity(worker)
      if (!severity) continue
      const key = normalizeTicketKey(worker.ticketKey)
      if (key) {
        byTicketKey.set(key, maxSeverity(byTicketKey.get(key), severity))
      } else if (severity === 'blocked') {
        keylessBlocked += 1
      } else if (severity === 'waiting') {
        keylessWaiting += 1
      } else {
        keylessWorking += 1
      }
    }
  }

  let blocked = keylessBlocked
  let waiting = keylessWaiting
  let working = keylessWorking
  for (const severity of byTicketKey.values()) {
    if (severity === 'blocked') blocked += 1
    else if (severity === 'waiting') waiting += 1
    else working += 1
  }

  const totalAttention = pendingGates + blocked + waiting
  const totalActive = totalAttention + working
  return {
    pendingGates,
    blocked,
    waiting,
    working,
    totalAttention,
    totalActive,
  }
}
