/**
 * plugins/flowdeck/src/work-route-urgency.ts — Shared pure WorkRoute & Orchestration urgency counter.
 *
 * Single source of truth consumed by Worker (`status-bar.ts`) and Panel (`shared/work-route-urgency.ts`
 * -> `panel/domain/routing-preview.ts`):
 *   - Strictly zero Node built-ins and zero Orca runtime dependencies.
 *   - Active ticket predicate: `live === true && state ∈ { blocked, waiting, working }`.
 *   - Deduplicates tickets overlapping WorkRoute and active orchestration Workers by `normalizeTicketKey`
 *     keeping highest severity (`blocked > waiting > working`).
 *   - Every `status === 'pending'` Decision Gate in non-legacy, non-pending-coordinator runs is counted
 *     independently in `pendingGates`.
 *   - Every non-legacy, non-pending-coordinator run whose `coordinatorFailover.state` is in
 *     `COORDINATOR_ATTENTION_STATES` is counted in `coordinatorAttention`.
 *   - `totalAttention = pendingGates + coordinatorAttention + blocked + waiting`; `totalActive = totalAttention + working`.
 */

export const COORDINATOR_ATTENTION_STATES = Object.freeze([
  'uncertain_attention',
  'chain_exhausted',
  'pinned_blocked',
  'successor_start_failed',
] as const)

export type CoordinatorAttentionState = (typeof COORDINATOR_ATTENTION_STATES)[number]

const COORDINATOR_ATTENTION_STATE_SET: ReadonlySet<string> = new Set(COORDINATOR_ATTENTION_STATES)

/** Returns true strictly for the 4 coordinator failover states requiring human intervention. */
export function isCoordinatorFailoverAttentionState(state: unknown): state is CoordinatorAttentionState {
  return typeof state === 'string' && COORDINATOR_ATTENTION_STATE_SET.has(state)
}

export type ActiveWorkRouteSeverity = 'blocked' | 'waiting' | 'working'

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
  readonly coordinatorFailover?: { readonly state?: string | null } | null
  readonly gates?: ReadonlyArray<OrchestrationUrgencyGateLike> | null
  readonly workers?: ReadonlyArray<OrchestrationUrgencyWorkerLike> | null
}

export interface OrchestrationUrgencySnapshotLike {
  readonly available?: boolean
  readonly runs?: ReadonlyArray<OrchestrationUrgencyRunLike> | null
}

export interface WorkRouteUrgencyCounts {
  pendingGates: number
  coordinatorAttention: number
  blocked: number
  waiting: number
  working: number
  totalAttention: number
  totalActive: number
}

const SEVERITY_RANK: Readonly<Record<ActiveWorkRouteSeverity, number>> = Object.freeze({
  blocked: 3,
  waiting: 2,
  working: 1,
})

const PENDING_COORDINATOR_PREFIX = 'pending-coordinator:'

/** Normalizes a ticket key for cross-WorkRoute / Worker deduplication. */
export function normalizeTicketKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^#+/, '').trim().toLowerCase()
}

function normalizeActiveState(raw: unknown): ActiveWorkRouteSeverity | null {
  if (typeof raw !== 'string') return null
  const state = raw.trim().toLowerCase()
  if (state === 'blocked' || state === 'waiting' || state === 'working') return state
  return null
}

/** Single canonical active-ticket predicate: `live === true && state ∈ { blocked, waiting, working }`. */
export function isActiveWorkRouteTicket(
  ticket: WorkRouteUrgencyTicketLike | null | undefined,
): boolean {
  if (!ticket || ticket.live !== true) return false
  return normalizeActiveState(ticket.state) !== null
}

function maxSeverity(
  a: ActiveWorkRouteSeverity | undefined,
  b: ActiveWorkRouteSeverity,
): ActiveWorkRouteSeverity {
  if (!a) return b
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a
}

function classifyWorkerSeverity(
  worker: OrchestrationUrgencyWorkerLike | null | undefined,
): ActiveWorkRouteSeverity | null {
  if (!worker) return null
  const state = typeof worker.state === 'string' ? worker.state.trim().toLowerCase() : ''
  const liveness = typeof worker.liveness === 'string' ? worker.liveness.trim().toLowerCase() : ''
  const terminalState = typeof worker.terminalState === 'string' ? worker.terminalState.trim().toLowerCase() : ''
  const waiting = typeof worker.waitingOnHuman === 'string' ? worker.waitingOnHuman.trim().toLowerCase() : ''

  if ((state === 'failed' || state === 'lost') && terminalState !== 'released') {
    return 'blocked'
  }
  if (waiting === 'blocked') return 'blocked'
  if (waiting === 'waiting') return 'waiting'
  if (
    liveness === 'live'
    || (state !== 'succeeded' && state !== 'failed' && state !== 'lost' && state !== 'done' && terminalState === 'active')
  ) {
    return 'working'
  }
  return null
}

export function computeWorkRouteUrgencyCounts(
  workRoute: WorkRouteUrgencySnapshotLike | null | undefined,
  orchestration: OrchestrationUrgencySnapshotLike | null | undefined,
): WorkRouteUrgencyCounts {
  const byTicketKey = new Map<string, ActiveWorkRouteSeverity>()
  let keylessBlocked = 0
  let keylessWaiting = 0
  let keylessWorking = 0
  let pendingGates = 0
  let coordinatorAttention = 0

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : []
  for (const ticket of tickets) {
    if (!isActiveWorkRouteTicket(ticket)) continue
    const state = normalizeActiveState(ticket?.state)
    if (!state) continue
    const key = normalizeTicketKey(ticket?.ticketKey)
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

    if (isCoordinatorFailoverAttentionState(run.coordinatorFailover?.state)) {
      coordinatorAttention += 1
    }

    const gates = Array.isArray(run.gates) ? run.gates : []
    for (const gate of gates) {
      if (gate && gate.status === 'pending') pendingGates += 1
    }

    const workers = Array.isArray(run.workers) ? run.workers : []
    for (const worker of workers) {
      const severity = classifyWorkerSeverity(worker)
      if (!severity) continue
      const key = normalizeTicketKey(worker?.ticketKey)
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

  const totalAttention = pendingGates + coordinatorAttention + blocked + waiting
  return {
    pendingGates,
    coordinatorAttention,
    blocked,
    waiting,
    working,
    totalAttention,
    totalActive: totalAttention + working,
  }
}
