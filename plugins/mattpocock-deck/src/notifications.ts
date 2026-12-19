/**
 * notifications.ts —— v0.3 克制桌面通知节流器（Spec §6.2 / v0.2 附录 C.3）
 *
 * 纪律：
 *   - 仅高价值后台事件：编排 Run 完成/失败、新 Pending Gate / waitingOnHuman 阻塞、Worker 异常退出；
 *   - 同一 `(eventKind, key)` 30 s 冷却；
 *   - 全局 60 s 滑动窗口最多 3 条；
 *   - 受 `notificationsEnabled` 设置控制，headless / 无权限时静默降级返回 `{ delivered: false }`。
 */
import type { OrcaWorkerApi } from 'orca/worker';
import type { OrchestrationSnapshotData } from './orca-types.ts';

export const NOTIFICATION_KEY_COOLDOWN_MS = 30_000;
export const NOTIFICATION_BURST_WINDOW_MS = 60_000;
export const NOTIFICATION_BURST_MAX = 3;
/** FS-21：单票 `blocked` 驻留桌面通知阈值（45 秒）。 */
export const TICKET_BLOCKED_DWELL_MS = 45_000;
/** FS-21：单票 `waiting` 驻留桌面通知阈值（90 秒）。 */
export const TICKET_WAITING_DWELL_MS = 90_000;
const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:';
const RAW_SESSION_ID_RE = /\b(?:orca_session_id|orca-term|orca-mcp|structworker):?[A-Za-z0-9._-]{4,}/gi;

/** Worker 状态码 → 通知正文用的中文；未列出的状态原值返回。 */
export function formatWorkerStateLabel(state: string): string {
  if (state === 'failed') return '已失败';
  if (state === 'lost') return '已失联';
  return state;
}

/** 通知正文里的任务名：无标题时用「未命名任务」，dispatchId 另放进括号。 */
function taskBodyLabel(worker: { readonly taskTitle?: string; readonly dispatchId: string }): string {
  const title = worker.taskTitle && worker.taskTitle.trim() !== '' ? worker.taskTitle : '未命名任务';
  return worker.dispatchId ? `${title}（${worker.dispatchId}）` : title;
}

export type DeckNotificationKind =
  | 'orchestration_completed'
  | 'orchestration_failed'
  | 'orchestration_gate'
  | 'orchestration_waiting'
  | 'orchestration_worker_exited'
  | 'ticket_blocked'
  | 'ticket_waiting';

function normalizeTicketKeyForDedup(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^#+/, '').trim().toLowerCase();
}

function sanitizeTicketTitleForNotification(rawTitle: string | undefined, ticketKey: string): string {
  if (!rawTitle || typeof rawTitle !== 'string') return '';
  const cleaned = rawTitle
    .replace(RAW_SESSION_ID_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === `#${ticketKey}` || cleaned === ticketKey) return '';
  return cleaned.slice(0, 64);
}

/**
 * FS-21 / W-19：格式化单票驻留桌面通知文案（零 `MattPocock Deck · ` 前缀、零英文状态码、零原始 `sessionId`）。
 */
export function formatTicketDwellNotification(input: {
  readonly ticketKey: string;
  readonly state: 'blocked' | 'waiting';
  readonly title?: string;
}): { readonly kind: 'ticket_blocked' | 'ticket_waiting'; readonly title: string; readonly body: string } {
  const cleanKey = input.ticketKey.trim().replace(/^#+/, '');
  const safeTitle = sanitizeTicketTitleForNotification(input.title, cleanKey);
  const label = safeTitle ? `#${cleanKey} ${safeTitle}` : `工单 #${cleanKey}`;
  if (input.state === 'blocked') {
    return {
      kind: 'ticket_blocked',
      title: `工单 #${cleanKey} 阻塞中`,
      body: `${label} 已阻塞，需要人工处理`,
    };
  }
  return {
    kind: 'ticket_waiting',
    title: `工单 #${cleanKey} 等待输入`,
    body: `${label} 正等待你的回复`,
  };
}

/**
 * FS-21 防骚扰护栏 3：判断工单是否已被活跃编排 Pending Gate 或等待/异常 Worker 覆盖，避免同票双弹窗。
 */
export function isTicketCoveredByOrchestration(
  ticketKey: string,
  orchestration: OrchestrationSnapshotData | null | undefined,
): boolean {
  const norm = normalizeTicketKeyForDedup(ticketKey);
  if (!norm || !orchestration || !orchestration.available || !Array.isArray(orchestration.runs)) {
    return false;
  }
  for (const run of orchestration.runs) {
    if (!run || run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue;
    const taskKeyById = new Map<string, string>();
    for (const task of run.tasks ?? []) {
      if (task?.id && task.ticketKey) {
        taskKeyById.set(task.id, normalizeTicketKeyForDedup(task.ticketKey));
      }
    }
    for (const gate of run.gates ?? []) {
      if (gate?.status !== 'pending') continue;
      const gateTicket = gate.taskId ? taskKeyById.get(gate.taskId) : '';
      if (gateTicket === norm) return true;
    }
    for (const worker of run.workers ?? []) {
      const workerKey = normalizeTicketKeyForDedup(worker?.ticketKey ?? (worker?.taskId ? taskKeyById.get(worker.taskId) : ''));
      if (workerKey !== norm) continue;
      if (
        worker.waitingOnHuman === 'blocked'
        || worker.waitingOnHuman === 'waiting'
        || worker.state === 'failed'
        || worker.state === 'lost'
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface SendNotificationInput {
  readonly kind: DeckNotificationKind;
  readonly key: string;
  readonly title: string;
  readonly body?: string;
}

export interface SendNotificationResult {
  readonly delivered: boolean;
  readonly suppressed?: 'disabled' | 'cooldown' | 'burst_limit' | 'unavailable';
}

export interface NotificationControllerDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] };
  readonly isEnabled: () => boolean | Promise<boolean>;
  readonly now?: () => number;
}

export interface NotificationController {
  notify(input: SendNotificationInput): Promise<SendNotificationResult>;
  observeOrchestrationSnapshot(snapshot: OrchestrationSnapshotData): Promise<number>;
  reset(): void;
}

export function createNotificationController(deps: NotificationControllerDeps): NotificationController {
  const now = deps.now ?? (() => Date.now());
  const lastByKey = new Map<string, number>();
  const recentSentAt: number[] = [];

  // Track previously observed orchestration state so we only fire on transitions.
  let hasObservedBaseline = false;
  const knownGateIds = new Set<string>();
  const knownWaitingDispatches = new Set<string>();
  const knownSettledRuns = new Map<string, 'completed' | 'failed'>();
  const knownFailedDispatches = new Set<string>();

  function hasCapability(): boolean {
    if (!deps.orca.host.has('notifications.show')) return false;
    if (Array.isArray(deps.orca.grantedCapabilities) && !deps.orca.grantedCapabilities.includes('notifications:show')) {
      return false;
    }
    return true;
  }

  async function notify(input: SendNotificationInput): Promise<SendNotificationResult> {
    const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false);
    if (!enabled) return { delivered: false, suppressed: 'disabled' };
    if (!hasCapability()) return { delivered: false, suppressed: 'unavailable' };

    const ts = now();
    const compositeKey = `${input.kind}:${input.key}`;
    const prevAt = lastByKey.get(compositeKey);
    if (prevAt !== undefined && ts - prevAt < NOTIFICATION_KEY_COOLDOWN_MS) {
      return { delivered: false, suppressed: 'cooldown' };
    }

    const windowStart = ts - NOTIFICATION_BURST_WINDOW_MS;
    while (recentSentAt.length > 0 && recentSentAt[0]! <= windowStart) {
      recentSentAt.shift();
    }
    if (recentSentAt.length >= NOTIFICATION_BURST_MAX) {
      return { delivered: false, suppressed: 'burst_limit' };
    }

    try {
      const res = await deps.orca.host.call('notifications.show', {
        title: input.title.slice(0, 120),
        ...(input.body ? { body: input.body.slice(0, 240) } : {}),
      });
      if (res?.delivered === true) {
        lastByKey.set(compositeKey, ts);
        recentSentAt.push(ts);
        return { delivered: true };
      }
      return { delivered: false, suppressed: 'unavailable' };
    } catch {
      return { delivered: false, suppressed: 'unavailable' };
    }
  }

  function shouldMarkHandled(res: SendNotificationResult): boolean {
    return res.delivered || res.suppressed === 'disabled' || res.suppressed === 'unavailable';
  }

  async function observeOrchestrationSnapshot(snapshot: OrchestrationSnapshotData): Promise<number> {
    if (!snapshot.available) return 0;

    // Seed initial baseline on first observation so we do not spam notifications for historical runs on startup.
    if (!hasObservedBaseline) {
      hasObservedBaseline = true;
      for (const run of snapshot.runs) {
        if (run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue;
        for (const gate of run.gates) {
          if (gate.status === 'pending') knownGateIds.add(gate.id);
        }
        for (const worker of run.workers) {
          if (worker.waitingOnHuman === 'waiting' || worker.waitingOnHuman === 'blocked') {
            knownWaitingDispatches.add(worker.dispatchId);
          }
          if (worker.state === 'failed' || worker.state === 'lost') {
            knownFailedDispatches.add(worker.dispatchId);
          }
        }
        if (run.counts.totalTasks > 0 && run.counts.activeWorkers === 0) {
          if (run.counts.failedTasks > 0) knownSettledRuns.set(run.runId, 'failed');
          else if (run.counts.completedTasks === run.counts.totalTasks) knownSettledRuns.set(run.runId, 'completed');
        }
      }
      return 0;
    }

    let sent = 0;
    for (const run of snapshot.runs) {
      if (run.legacy || run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) continue;
      const runLabel = run.objective.slice(0, 60) || run.runId;

      // 1. Check Run-level settlement FIRST (Fix-3 N2):
      //    If this run just entered `failed`, send 1 consolidated `orchestration_failed` summary
      //    and skip redundant per-worker `orchestration_worker_exited` popups for this run in the same round.
      let runSettledFailedThisRound = false;
      if (run.counts.totalTasks > 0 && run.counts.activeWorkers === 0) {
        const nextStatus: 'completed' | 'failed' | null =
          run.counts.failedTasks > 0
            ? 'failed'
            : run.counts.completedTasks === run.counts.totalTasks
              ? 'completed'
              : null;
        if (nextStatus && knownSettledRuns.get(run.runId) !== nextStatus) {
          if (nextStatus === 'failed') {
            runSettledFailedThisRound = true;
          }
          const res = await notify({
            kind: nextStatus === 'completed' ? 'orchestration_completed' : 'orchestration_failed',
            key: run.runId,
            title: nextStatus === 'completed' ? '编排已完成' : '编排存在失败任务',
            body: nextStatus === 'failed'
              ? `${runLabel}（${run.counts.failedTasks} 项失败，${run.counts.completedTasks}/${run.counts.totalTasks} 完成）`
              : `${runLabel}（${run.counts.completedTasks}/${run.counts.totalTasks} 完成）`,
          });
          if (shouldMarkHandled(res)) {
            knownSettledRuns.set(run.runId, nextStatus);
            if (nextStatus === 'failed') {
              for (const worker of run.workers) {
                if (worker.state === 'failed' || worker.state === 'lost') {
                  knownFailedDispatches.add(worker.dispatchId);
                }
              }
            }
          }
          if (res.delivered) sent += 1;
        }
      }

      // 2. Pending Decision Gates (takes precedence over waitingOnHuman on the same worker/run in this round).
      const pendingGateTaskIds = new Set<string>();
      let runTriggeredNewGateThisRound = false;
      let allNewGatesHandledThisRound = true;
      for (const gate of run.gates) {
        if (gate.status !== 'pending') continue;
        if (gate.taskId) pendingGateTaskIds.add(gate.taskId);
        if (!knownGateIds.has(gate.id)) {
          runTriggeredNewGateThisRound = true;
          const res = await notify({
            kind: 'orchestration_gate',
            key: gate.id,
            title: '编排需要裁决',
            body: `${runLabel}：${gate.question.slice(0, 140)}`,
          });
          if (shouldMarkHandled(res)) {
            knownGateIds.add(gate.id);
          } else {
            allNewGatesHandledThisRound = false;
          }
          if (res.delivered) sent += 1;
        }
      }

      // 3. Per-worker waiting / abnormal exit transitions (merged with Gate / Run-failed above).
      for (const worker of run.workers) {
        if (
          (worker.waitingOnHuman === 'waiting' || worker.waitingOnHuman === 'blocked')
          && !knownWaitingDispatches.has(worker.dispatchId)
        ) {
          const hasPendingGateForTask = worker.taskId !== '' && pendingGateTaskIds.has(worker.taskId);
          if (hasPendingGateForTask || runTriggeredNewGateThisRound) {
            const taskGatesHandled = hasPendingGateForTask
              ? run.gates
                  .filter((g) => g.status === 'pending' && g.taskId === worker.taskId)
                  .every((g) => knownGateIds.has(g.id))
              : allNewGatesHandledThisRound;
            if (taskGatesHandled) {
              knownWaitingDispatches.add(worker.dispatchId);
            }
          } else {
            const res = await notify({
              kind: 'orchestration_waiting',
              key: worker.dispatchId,
              title: 'Worker 等待人工输入',
              body: `${runLabel} · ${taskBodyLabel(worker)}`,
            });
            if (shouldMarkHandled(res)) {
              knownWaitingDispatches.add(worker.dispatchId);
            }
            if (res.delivered) sent += 1;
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
          });
          if (shouldMarkHandled(res)) {
            knownFailedDispatches.add(worker.dispatchId);
          }
          if (res.delivered) sent += 1;
        }
      }
    }

    return sent;
  }

  return {
    notify,
    observeOrchestrationSnapshot,
    reset(): void {
      lastByKey.clear();
      recentSentAt.length = 0;
      hasObservedBaseline = false;
      knownGateIds.clear();
      knownWaitingDispatches.clear();
      knownSettledRuns.clear();
      knownFailedDispatches.clear();
    },
  };
}
