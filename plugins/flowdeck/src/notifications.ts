/**
 * plugins/flowdeck/src/notifications.ts — Single unified `NotificationController` (spec §4.4).
 *
 * Discipline:
 *   - Controlled by host setting `orca.settings.notificationsEnabled`.
 *   - Hard throttle: `30s / (kind, key)` + global sliding window `60s <= 3` burst cap.
 *   - Covers 8 explicit high-signal event classes:
 *       orchestration_completed, orchestration_failed, orchestration_gate,
 *       orchestration_waiting, orchestration_worker_exited,
 *       ticket_blocked (45s dwell), ticket_waiting (90s dwell),
 *       routing_failover_switched (ONLY when hopIndex > 0, 1 notification).
 *   - Anti-double-popup: suppresses single-ticket dwell notifications when already covered by an
 *     active orchestration run (`isTicketCoveredByOrchestration`).
 *   - Passive cooldown probes NEVER emit desktop notifications.
 *   - Strictly zero `node:child_process` imports.
 */
import type { OrcaWorkerApi } from 'orca/worker'
import type { FailoverDisclosure, OrchestrationSnapshotData } from './orca-types.ts'

export const NOTIFICATION_KEY_COOLDOWN_MS = 30_000
export const NOTIFICATION_BURST_WINDOW_MS = 60_000
export const NOTIFICATION_BURST_MAX = 3
export const TICKET_BLOCKED_DWELL_MS = 45_000
export const TICKET_WAITING_DWELL_MS = 90_000

const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:'
const RAW_SESSION_ID_RE = /\b(?:orca_session_id|orca-term|orca-mcp|structworker|structured-agent-session-):?[A-Za-z0-9._-]{4,}/gi

export type FlowDeckNotificationKind =
  | 'orchestration_completed'
  | 'orchestration_failed'
  | 'orchestration_gate'
  | 'orchestration_waiting'
  | 'orchestration_worker_exited'
  | 'ticket_blocked'
  | 'ticket_waiting'
  | 'routing_failover_switched'
  | 'coordinator_succeeded'
  | 'coordinator_failover_attention'

export function formatWorkerStateLabel(state: string): string {
  if (state === 'failed') return '已失败'
  if (state === 'lost') return '已失联'
  return state
}

function taskBodyLabel(worker: { readonly taskTitle?: string; readonly dispatchId: string }): string {
  const title = worker.taskTitle && worker.taskTitle.trim() !== '' ? worker.taskTitle : '未命名任务'
  return worker.dispatchId ? `${title}（${worker.dispatchId}）` : title
}

function normalizeTicketKeyForDedup(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^#+/, '').trim().toLowerCase()
}

function sanitizeNotificationText(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  return raw.replace(RAW_SESSION_ID_RE, '').replace(/\s+/g, ' ').trim()
}

function sanitizeTicketTitleForNotification(rawTitle: string | undefined, ticketKey: string): string {
  const cleaned = sanitizeNotificationText(rawTitle)
  if (!cleaned || cleaned === `#${ticketKey}` || cleaned === ticketKey) return ''
  return cleaned.slice(0, 64)
}

export function formatTicketDwellNotification(input: {
  readonly ticketKey: string
  readonly state: 'blocked' | 'waiting'
  readonly title?: string
}): { readonly kind: 'ticket_blocked' | 'ticket_waiting'; readonly title: string; readonly body: string } {
  const cleanKey = input.ticketKey.trim().replace(/^#+/, '')
  const safeTitle = sanitizeTicketTitleForNotification(input.title, cleanKey)
  const label = safeTitle ? `#${cleanKey} ${safeTitle}` : `工单 #${cleanKey}`
  if (input.state === 'blocked') {
    return {
      kind: 'ticket_blocked',
      title: `工单 #${cleanKey} 阻塞中`,
      body: `${label} 已阻塞，需要人工处理`,
    }
  }
  return {
    kind: 'ticket_waiting',
    title: `工单 #${cleanKey} 等待输入`,
    body: `${label} 正等待你的回复`,
  }
}

export function formatFailoverSwitchedNotification(input: {
  readonly disclosure: FailoverDisclosure
  readonly scopeLabel?: string
}): { readonly kind: 'routing_failover_switched'; readonly title: string; readonly body: string } {
  const { disclosure } = input
  const fromLabel = disclosure.from.model && disclosure.from.model !== 'auto'
    ? `${disclosure.from.agent}/${disclosure.from.model}`
    : disclosure.from.agent
  const toLabel = disclosure.to.model && disclosure.to.model !== 'auto'
    ? `${disclosure.to.agent}/${disclosure.to.model}`
    : disclosure.to.agent
  const scopePrefix = input.scopeLabel ? `${sanitizeNotificationText(input.scopeLabel)}：` : ''
  const reason = sanitizeNotificationText(disclosure.reasonSummary) || disclosure.reasonCode
  return {
    kind: 'routing_failover_switched',
    title: `已切至备用路由（跳 #${disclosure.to.hopIndex}）`,
    body: `${scopePrefix}${fromLabel} → ${toLabel}（${reason}）`.slice(0, 240),
  }
}

export function formatCoordinatorSucceededNotification(input: {
  readonly runId: string
  readonly generation: number
  readonly fromAgent: string
  readonly toAgent: string
  readonly reasonCode: string
  readonly objective?: string
}): { readonly kind: 'coordinator_succeeded'; readonly title: string; readonly body: string } {
  const scopePrefix = input.objective ? `${sanitizeNotificationText(input.objective).slice(0, 40)}：` : ''
  const reason = sanitizeNotificationText(input.reasonCode) || 'failover'
  return {
    kind: 'coordinator_succeeded',
    title: `协调者已故障转移（第 ${input.generation} 代）`,
    body: `${scopePrefix}${input.fromAgent} → ${input.toAgent}（${reason}），新对话已启动并接续同一运行`.slice(0, 240),
  }
}

export function formatCoordinatorFailoverAttentionNotification(input: {
  readonly kind: 'uncertain' | 'chain_exhausted' | 'pinned_blocked'
  readonly agent: string
  readonly reasonCode?: string | null
  readonly detail?: string | null
  readonly objective?: string
}): { readonly kind: 'coordinator_failover_attention'; readonly title: string; readonly body: string } {
  const scopePrefix = input.objective ? `${sanitizeNotificationText(input.objective).slice(0, 40)}：` : ''
  const detail = sanitizeNotificationText(input.detail ?? '') || sanitizeNotificationText(input.reasonCode ?? '')
  if (input.kind === 'chain_exhausted') {
    return {
      kind: 'coordinator_failover_attention',
      title: '协调者备用链已用尽',
      body: `${scopePrefix}${input.agent} 不可用且无可用备用引擎，运行保持原样，请在面板「运行态」选一个引擎接替`.slice(0, 240),
    }
  }
  if (input.kind === 'pinned_blocked') {
    return {
      kind: 'coordinator_failover_attention',
      title: '协调者引擎已钉住，未自动接替',
      body: `${scopePrefix}${input.agent} 触发 ${detail || '额度/不可用'}，可在面板「运行态」点击「立即接替」`.slice(0, 240),
    }
  }
  return {
    kind: 'coordinator_failover_attention',
    title: '协调者上一轮异常（未自动转移）',
    body: `${scopePrefix}${input.agent} 原因未确认（${detail || 'uncertain'}），如需切换请在面板「运行态」点击「立即接替」`.slice(0, 240),
  }
}

export function isTicketCoveredByOrchestration(
  ticketKey: string,
  orchestration: OrchestrationSnapshotData | null | undefined,
): boolean {
  const norm = normalizeTicketKeyForDedup(ticketKey)
  if (!norm || !orchestration || !orchestration.available || !Array.isArray(orchestration.runs)) {
    return false
  }
  for (const run of orchestration.runs) {
    if (!run || run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue
    const taskKeyById = new Map<string, string>()
    for (const task of run.tasks ?? []) {
      if (task?.id && task.ticketKey) {
        taskKeyById.set(task.id, normalizeTicketKeyForDedup(task.ticketKey))
      }
    }
    for (const gate of run.gates ?? []) {
      if (gate?.status !== 'pending') continue
      const gateTicket = gate.taskId ? taskKeyById.get(gate.taskId) : ''
      if (gateTicket === norm) return true
    }
    for (const worker of run.workers ?? []) {
      const workerKey = normalizeTicketKeyForDedup(worker?.ticketKey ?? (worker?.taskId ? taskKeyById.get(worker.taskId) : ''))
      if (workerKey !== norm) continue
      if (
        worker.waitingOnHuman === 'blocked'
        || worker.waitingOnHuman === 'waiting'
        || worker.state === 'failed'
        || worker.state === 'lost'
      ) {
        return true
      }
    }
  }
  return false
}

export interface SendNotificationInput {
  readonly kind: FlowDeckNotificationKind
  readonly key: string
  readonly title: string
  readonly body?: string
}

export interface SendNotificationResult {
  readonly delivered: boolean
  readonly suppressed?: 'disabled' | 'cooldown' | 'burst_limit' | 'unavailable' | 'not_switched'
}

export interface NotificationControllerDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] }
  readonly isEnabled: () => boolean | Promise<boolean>
  readonly now?: () => number
}

export interface NotificationController {
  notify(input: SendNotificationInput): Promise<SendNotificationResult>
  notifyFailoverSwitched(input: {
    readonly disclosure: FailoverDisclosure | null | undefined
    readonly key: string
    readonly scopeLabel?: string
  }): Promise<SendNotificationResult>
  notifyCoordinatorSucceeded(input: {
    readonly runId: string
    readonly generation: number
    readonly fromAgent: string
    readonly toAgent: string
    readonly reasonCode: string
    readonly objective?: string
  }): Promise<SendNotificationResult>
  notifyCoordinatorFailoverAttention(input: {
    readonly runId: string
    readonly kind: 'uncertain' | 'chain_exhausted' | 'pinned_blocked'
    readonly agent: string
    readonly reasonCode?: string | null
    readonly detail?: string | null
    readonly objective?: string
  }): Promise<SendNotificationResult>
  observeOrchestrationSnapshot(snapshot: OrchestrationSnapshotData): Promise<number>
  reset(): void
}

export function createNotificationController(deps: NotificationControllerDeps): NotificationController {
  const now = deps.now ?? (() => Date.now())
  const lastByKey = new Map<string, number>()
  const recentSentAt: number[] = []

  let hasObservedBaseline = false
  const knownGateIds = new Set<string>()
  const knownWaitingDispatches = new Set<string>()
  const knownSettledRuns = new Map<string, 'completed' | 'failed'>()
  const knownFailedDispatches = new Set<string>()

  function hasCapability(): boolean {
    if (!deps.orca.host.has('notifications.show')) return false
    if (Array.isArray(deps.orca.grantedCapabilities) && !deps.orca.grantedCapabilities.includes('notifications:show')) {
      return false
    }
    return true
  }

  async function notify(input: SendNotificationInput): Promise<SendNotificationResult> {
    const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false)
    if (!enabled) return { delivered: false, suppressed: 'disabled' }
    if (!hasCapability()) return { delivered: false, suppressed: 'unavailable' }

    const ts = now()
    const compositeKey = `${input.kind}:${input.key}`
    const prevAt = lastByKey.get(compositeKey)
    if (prevAt !== undefined && ts - prevAt < NOTIFICATION_KEY_COOLDOWN_MS) {
      return { delivered: false, suppressed: 'cooldown' }
    }

    const windowStart = ts - NOTIFICATION_BURST_WINDOW_MS
    while (recentSentAt.length > 0 && recentSentAt[0]! <= windowStart) {
      recentSentAt.shift()
    }
    if (recentSentAt.length >= NOTIFICATION_BURST_MAX) {
      return { delivered: false, suppressed: 'burst_limit' }
    }

    try {
      const safeTitle = sanitizeNotificationText(input.title).slice(0, 120)
      const safeBody = input.body ? sanitizeNotificationText(input.body).slice(0, 240) : undefined
      const res = await deps.orca.host.call('notifications.show', {
        title: safeTitle,
        ...(safeBody ? { body: safeBody } : {}),
      })
      if (res?.delivered === true) {
        lastByKey.set(compositeKey, ts)
        recentSentAt.push(ts)
        return { delivered: true }
      }
      return { delivered: false, suppressed: 'unavailable' }
    } catch {
      return { delivered: false, suppressed: 'unavailable' }
    }
  }

  async function notifyFailoverSwitched(input: {
    readonly disclosure: FailoverDisclosure | null | undefined
    readonly key: string
    readonly scopeLabel?: string
  }): Promise<SendNotificationResult> {
    if (!input.disclosure || !input.disclosure.switched || input.disclosure.to.hopIndex <= 0) {
      return { delivered: false, suppressed: 'not_switched' }
    }
    const formatted = formatFailoverSwitchedNotification({
      disclosure: input.disclosure,
      scopeLabel: input.scopeLabel,
    })
    return notify({
      kind: formatted.kind,
      key: input.key,
      title: formatted.title,
      body: formatted.body,
    })
  }

  async function notifyCoordinatorSucceeded(input: {
    readonly runId: string
    readonly generation: number
    readonly fromAgent: string
    readonly toAgent: string
    readonly reasonCode: string
    readonly objective?: string
  }): Promise<SendNotificationResult> {
    const formatted = formatCoordinatorSucceededNotification(input)
    return notify({
      kind: formatted.kind,
      key: `${input.runId}:gen:${input.generation}`,
      title: formatted.title,
      body: formatted.body,
    })
  }

  async function notifyCoordinatorFailoverAttention(input: {
    readonly runId: string
    readonly kind: 'uncertain' | 'chain_exhausted' | 'pinned_blocked'
    readonly agent: string
    readonly reasonCode?: string | null
    readonly detail?: string | null
    readonly objective?: string
  }): Promise<SendNotificationResult> {
    const formatted = formatCoordinatorFailoverAttentionNotification(input)
    return notify({
      kind: formatted.kind,
      key: `${input.runId}:${input.kind}:${input.reasonCode || 'default'}`,
      title: formatted.title,
      body: formatted.body,
    })
  }

  function shouldMarkHandled(res: SendNotificationResult): boolean {
    return res.delivered || res.suppressed === 'disabled' || res.suppressed === 'unavailable'
  }

  async function observeOrchestrationSnapshot(snapshot: OrchestrationSnapshotData): Promise<number> {
    if (!snapshot.available) return 0

    if (!hasObservedBaseline) {
      hasObservedBaseline = true
      for (const run of snapshot.runs) {
        if (run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue
        for (const gate of run.gates) {
          if (gate.status === 'pending') knownGateIds.add(gate.id)
        }
        for (const worker of run.workers) {
          if (worker.waitingOnHuman === 'waiting' || worker.waitingOnHuman === 'blocked') {
            knownWaitingDispatches.add(worker.dispatchId)
          }
          if (worker.state === 'failed' || worker.state === 'lost') {
            knownFailedDispatches.add(worker.dispatchId)
          }
        }
        if (run.counts.totalTasks > 0 && run.counts.activeWorkers === 0) {
          if (run.counts.failedTasks > 0) knownSettledRuns.set(run.runId, 'failed')
          else if (run.counts.completedTasks === run.counts.totalTasks) knownSettledRuns.set(run.runId, 'completed')
        }
      }
      return 0
    }

    let sent = 0
    for (const run of snapshot.runs) {
      if (run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue
      const runLabel = run.objective.slice(0, 60) || run.runId

      let runSettledFailedThisRound = false
      if (run.counts.totalTasks > 0 && run.counts.activeWorkers === 0) {
        const nextStatus: 'completed' | 'failed' | null =
          run.counts.failedTasks > 0
            ? 'failed'
            : run.counts.completedTasks === run.counts.totalTasks
              ? 'completed'
              : null
        if (nextStatus && knownSettledRuns.get(run.runId) !== nextStatus) {
          if (nextStatus === 'failed') {
            runSettledFailedThisRound = true
          }
          const res = await notify({
            kind: nextStatus === 'completed' ? 'orchestration_completed' : 'orchestration_failed',
            key: run.runId,
            title: nextStatus === 'completed' ? '编排已完成' : '编排存在失败任务',
            body: nextStatus === 'failed'
              ? `${runLabel}（${run.counts.failedTasks} 项失败，${run.counts.completedTasks}/${run.counts.totalTasks} 完成）`
              : `${runLabel}（${run.counts.completedTasks}/${run.counts.totalTasks} 完成）`,
          })
          if (shouldMarkHandled(res)) {
            knownSettledRuns.set(run.runId, nextStatus)
            if (nextStatus === 'failed') {
              for (const worker of run.workers) {
                if (worker.state === 'failed' || worker.state === 'lost') {
                  knownFailedDispatches.add(worker.dispatchId)
                }
              }
            }
          }
          if (res.delivered) sent += 1
        }
      }

      const pendingGateTaskIds = new Set<string>()
      let runTriggeredNewGateThisRound = false
      let allNewGatesHandledThisRound = true
      for (const gate of run.gates) {
        if (gate.status !== 'pending') continue
        if (gate.taskId) pendingGateTaskIds.add(gate.taskId)
        if (!knownGateIds.has(gate.id)) {
          runTriggeredNewGateThisRound = true
          const res = await notify({
            kind: 'orchestration_gate',
            key: gate.id,
            title: '编排需要裁决',
            body: `${runLabel}：${gate.question.slice(0, 140)}`,
          })
          if (shouldMarkHandled(res)) {
            knownGateIds.add(gate.id)
          } else {
            allNewGatesHandledThisRound = false
          }
          if (res.delivered) sent += 1
        }
      }

      for (const worker of run.workers) {
        if (
          (worker.waitingOnHuman === 'waiting' || worker.waitingOnHuman === 'blocked')
          && !knownWaitingDispatches.has(worker.dispatchId)
        ) {
          const hasPendingGateForTask = worker.taskId !== '' && pendingGateTaskIds.has(worker.taskId)
          if (hasPendingGateForTask || runTriggeredNewGateThisRound) {
            const taskGatesHandled = hasPendingGateForTask
              ? run.gates
                  .filter((g) => g.status === 'pending' && g.taskId === worker.taskId)
                  .every((g) => knownGateIds.has(g.id))
              : allNewGatesHandledThisRound
            if (taskGatesHandled) {
              knownWaitingDispatches.add(worker.dispatchId)
            }
          } else {
            const res = await notify({
              kind: 'orchestration_waiting',
              key: worker.dispatchId,
              title: 'Worker 等待人工输入',
              body: `${runLabel} · ${taskBodyLabel(worker)}`,
            })
            if (shouldMarkHandled(res)) {
              knownWaitingDispatches.add(worker.dispatchId)
            }
            if (res.delivered) sent += 1
          }
        }
        if (
          !runSettledFailedThisRound
          && (worker.state === 'failed' || worker.state === 'lost')
          && !knownFailedDispatches.has(worker.dispatchId)
        ) {
          const res = await notify({
            kind: 'orchestration_worker_exited',
            key: worker.dispatchId,
            title: 'Worker 异常停止',
            body: `${runLabel} · ${taskBodyLabel(worker)}（${formatWorkerStateLabel(worker.state)}）`,
          })
          if (shouldMarkHandled(res)) {
            knownFailedDispatches.add(worker.dispatchId)
          }
          if (res.delivered) sent += 1
        }
      }
    }

    return sent
  }

  return {
    notify,
    notifyFailoverSwitched,
    notifyCoordinatorSucceeded,
    notifyCoordinatorFailoverAttention,
    observeOrchestrationSnapshot,
    reset(): void {
      lastByKey.clear()
      recentSentAt.length = 0
      hasObservedBaseline = false
      knownGateIds.clear()
      knownWaitingDispatches.clear()
      knownSettledRuns.clear()
      knownFailedDispatches.clear()
    },
  }
}
