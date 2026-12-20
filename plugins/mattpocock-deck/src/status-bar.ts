import type { OrcaWorkerApi } from 'orca/worker';
import type {
  OrchestrationSnapshotData,
  StatusBarCountsSnapshot,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorkRouteState,
} from './orca-types.ts';

/**
 * Mirrors `packages/mattpocock-deck/src/shared/workroute-urgency.ts` (`normalizeTicketKey` +
 * `computeWorkRouteUrgencyCounts`, FS-20) so `plugins/mattpocock-deck/` remains self-contained when installed standalone.
 */
export interface WorkRouteUrgencyCounts {
  pendingGates: number;
  blocked: number;
  waiting: number;
  working: number;
  totalAttention: number;
  totalActive: number;
}

const ACTIVE_SEVERITY_RANK: Readonly<Record<'blocked' | 'waiting' | 'working', number>> = Object.freeze({
  blocked: 3,
  waiting: 2,
  working: 1,
});

const PENDING_COORDINATOR_PREFIX = 'pending-coordinator:';

function normalizeTicketKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^#+/, '').trim().toLowerCase();
}

function maxActiveSeverity(
  a: 'blocked' | 'waiting' | 'working' | undefined,
  b: 'blocked' | 'waiting' | 'working',
): 'blocked' | 'waiting' | 'working' {
  if (!a) return b;
  return ACTIVE_SEVERITY_RANK[b] > ACTIVE_SEVERITY_RANK[a] ? b : a;
}

export function computeWorkRouteUrgencyCounts(
  workRoute: Pick<WorkRouteSnapshotData, 'tickets'> | null | undefined,
  orchestration: Pick<OrchestrationSnapshotData, 'available' | 'runs'> | null | undefined,
): WorkRouteUrgencyCounts {
  const byTicketKey = new Map<string, 'blocked' | 'waiting' | 'working'>();
  let keylessBlocked = 0;
  let keylessWaiting = 0;
  let keylessWorking = 0;
  let pendingGates = 0;

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : [];
  for (const ticket of tickets) {
    if (!ticket || ticket.live !== true) continue;
    const state = ticket.state;
    if (state !== 'blocked' && state !== 'waiting' && state !== 'working') continue;
    const key = normalizeTicketKey(ticket.ticketKey);
    if (key) {
      byTicketKey.set(key, maxActiveSeverity(byTicketKey.get(key), state));
    } else if (state === 'blocked') {
      keylessBlocked += 1;
    } else if (state === 'waiting') {
      keylessWaiting += 1;
    } else {
      keylessWorking += 1;
    }
  }

  const runs = orchestration && orchestration.available !== false && Array.isArray(orchestration.runs)
    ? orchestration.runs
    : [];
  for (const run of runs) {
    if (!run || run.legacy === true || run.runId.startsWith(PENDING_COORDINATOR_PREFIX)) continue;
    for (const gate of run.gates ?? []) {
      if (gate && gate.status === 'pending') pendingGates += 1;
    }
    for (const worker of run.workers ?? []) {
      if (!worker) continue;
      const st = worker.state.trim().toLowerCase();
      const live = worker.liveness.trim().toLowerCase();
      const term = worker.terminalState.trim().toLowerCase();
      const wait = (worker.waitingOnHuman ?? '').trim().toLowerCase();
      let sev: 'blocked' | 'waiting' | 'working' | null = null;
      if ((st === 'failed' || st === 'lost') && term !== 'released') sev = 'blocked';
      else if (wait === 'blocked') sev = 'blocked';
      else if (wait === 'waiting') sev = 'waiting';
      else if (live === 'live' || (st !== 'succeeded' && st !== 'failed' && st !== 'lost' && st !== 'done' && term === 'active')) sev = 'working';
      if (!sev) continue;
      const key = normalizeTicketKey(worker.ticketKey);
      if (key) {
        byTicketKey.set(key, maxActiveSeverity(byTicketKey.get(key), sev));
      } else if (sev === 'blocked') {
        keylessBlocked += 1;
      } else if (sev === 'waiting') {
        keylessWaiting += 1;
      } else {
        keylessWorking += 1;
      }
    }
  }

  let blocked = keylessBlocked;
  let waiting = keylessWaiting;
  let working = keylessWorking;
  for (const sev of byTicketKey.values()) {
    if (sev === 'blocked') blocked += 1;
    else if (sev === 'waiting') waiting += 1;
    else working += 1;
  }
  const totalAttention = pendingGates + blocked + waiting;
  return {
    pendingGates,
    blocked,
    waiting,
    working,
    totalAttention,
    totalActive: totalAttention + working,
  };
}

export type StatusBarHost = Pick<OrcaWorkerApi, 'host'>;
export type StatusBarLocale = 'zh' | 'en';
export type StatusBarItemId = 'deck-workroute' | 'deck-env';
/** Spec §7.1 合法图标白名单（Host API 1.10 IconName 子集）。 */
export type StatusBarIcon = 'layers' | 'error' | 'warning' | 'activity' | 'check' | 'refresh';
/** Spec §7.1 合法色调白名单（无 info）。 */
export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export const STATUS_BAR_TEXT_MAX_LENGTH = 64;
export const STATUS_BAR_TOOLTIP_MAX_LENGTH = 256;
export const ENV_HINT_TTL_MS = 15_000;
const COUNT_PLAIN_LIMIT = 1e12;

export interface StatusBarItemSpec {
  id: StatusBarItemId;
  text: string;
  icon: StatusBarIcon;
  tone: StatusBarTone;
  tooltip: string;
}

export interface StatusBarEnvHint {
  reason: string;
}

export interface StatusBarWorkRouteHint {
  label: string;
  view?: string;
}

export interface StatusBarFormatOptions {
  workRoute?: WorkRouteSnapshotData | null;
  orchestration?: OrchestrationSnapshotData | null;
  focusedWorkspaceId?: string | null;
  refreshing?: boolean;
  envHint?: StatusBarEnvHint | null;
  workRouteHint?: StatusBarWorkRouteHint | null;
}

export type UrgentWorkRouteTicket = Pick<
  WorkRouteSnapshotTicket,
  'ticketKey' | 'state' | 'live' | 'workspaceIds' | 'terminalIds' | 'lastActivityAt'
>;

const URGENT_STATE_RANK: Readonly<Record<WorkRouteState, number>> = {
  blocked: 5,
  waiting: 4,
  working: 3,
  done: 2,
  stale: 1,
};

const BACKEND_LABELS: Readonly<Record<string, string>> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  gitea: 'Gitea',
  markdown: 'Markdown',
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function formatCount(value: number): string {
  if (value === 0) return '0';
  return value < COUNT_PLAIN_LIMIT ? String(value) : '∞';
}

function formatBackendLabel(backendId: unknown): string {
  if (typeof backendId !== 'string') return '';
  const trimmed = backendId.trim();
  if (!trimmed) return '';
  return BACKEND_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

export function truncateStatusBarText(text: string, maxLength: number = STATUS_BAR_TEXT_MAX_LENGTH): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return '…'.slice(0, Math.max(0, maxLength));
  let end = maxLength - 1;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/**
 * 共享高优目标挑选纯函数（Spec §3.8 AUD-06 / §3.9 / §6.5 / §7.1）：
 * `deck-workroute` 状态栏摘要与命令 `mattpocock-deck.focus-active-ticket` 共用此函数。
 * 严格按 `blocked > waiting > working`、优先当前聚焦工作区、再按 `lastActivityAt` 降序挑选存活活跃票；
 * 仅在存活终端中挑选（绝不挑选 `done`、`stale` 或已退出会话）。
 */
export function pickMostUrgentTicket<T extends UrgentWorkRouteTicket>(
  tickets: readonly T[],
  focusedWorkspaceId: string | null,
  opts?: { requireTerminal?: boolean },
): T | null {
  const requireTerminal = opts?.requireTerminal === true;
  let best: T | null = null;
  let bestRank = -1;
  let bestFocused = -1;
  for (const ticket of tickets) {
    if (!ticket.live) continue;
    if (ticket.state !== 'blocked' && ticket.state !== 'waiting' && ticket.state !== 'working') continue;
    if (requireTerminal && ticket.terminalIds.length === 0) continue;
    const rank = URGENT_STATE_RANK[ticket.state];
    const focused = focusedWorkspaceId !== null && ticket.workspaceIds.includes(focusedWorkspaceId) ? 1 : 0;
    if (
      best === null
      || rank > bestRank
      || (rank === bestRank && focused > bestFocused)
      || (rank === bestRank && focused === bestFocused && ticket.lastActivityAt > best.lastActivityAt)
      || (rank === bestRank && focused === bestFocused && ticket.lastActivityAt === best.lastActivityAt && ticket.ticketKey < best.ticketKey)
    ) {
      best = ticket;
      bestRank = rank;
      bestFocused = focused;
    }
  }
  return best;
}

function buildWorkRouteTooltip(
  zh: boolean,
  hasWorkspace: boolean,
  workspaceName: string,
  ready: number,
  bugs: number,
  diagnostics: number,
  workRoute: WorkRouteSnapshotData | null,
  urgent: UrgentWorkRouteTicket | null,
  urgency: ReturnType<typeof computeWorkRouteUrgencyCounts>,
): string {
  if (!hasWorkspace) {
    return zh
      ? 'Orca MattPocock Deck — 点击查看 WorkRoute 与当前在办工单'
      : 'Orca MattPocock Deck — Click to inspect WorkRoute and active tickets';
  }
  const parts: string[] = [workspaceName || 'Deck'];
  if (urgency.pendingGates > 0) {
    parts.push(zh ? `待裁决 ${formatCount(urgency.pendingGates)}` : `Pending gates ${formatCount(urgency.pendingGates)}`);
  }
  if (workRoute) {
    if (!workRoute.liveStatusAvailable) {
      parts.push(zh ? '实时状态未知' : 'Live status unavailable');
    } else if (urgent) {
      const stateLabel = zh
        ? urgent.state === 'blocked'
          ? '阻塞'
          : urgent.state === 'waiting'
            ? '待输入'
            : '运行中'
        : urgent.state;
      parts.push(zh ? `当前 #${urgent.ticketKey} ${stateLabel}` : `Active #${urgent.ticketKey} ${stateLabel}`);
    }
  }
  if (urgency.blocked > 0 || urgency.waiting > 0 || urgency.working > 0) {
    parts.push(
      zh
        ? `阻塞 ${formatCount(urgency.blocked)} · 待输入 ${formatCount(urgency.waiting)} · 运行中 ${formatCount(urgency.working)}`
        : `blocked ${formatCount(urgency.blocked)} · waiting ${formatCount(urgency.waiting)} · working ${formatCount(urgency.working)}`,
    );
  }
  parts.push(
    zh
      ? `可接 ${formatCount(ready)} · 故障 ${formatCount(bugs)} · 诊断 ${formatCount(diagnostics)}`
      : `Ready ${formatCount(ready)} · Bug ${formatCount(bugs)} · Triage ${formatCount(diagnostics)}`,
  );
  return truncateStatusBarText(parts.join(' | '), STATUS_BAR_TOOLTIP_MAX_LENGTH);
}

function buildEnvTooltip(
  zh: boolean,
  hasWorkspace: boolean,
  backendLabel: string,
  checksPassed: number,
  checksTotal: number,
  degraded: boolean,
  refreshing: boolean,
  envHint: StatusBarEnvHint | null,
): string {
  if (refreshing) {
    return zh
      ? 'Orca MattPocock Deck — 正在刷新快照与环境检查…'
      : 'Orca MattPocock Deck — Refreshing snapshot and environment checks…';
  }
  if (envHint) {
    return truncateStatusBarText(
      zh
        ? `Orca MattPocock Deck — 命令失败：${envHint.reason}`
        : `Orca MattPocock Deck — Command failed: ${envHint.reason}`,
      STATUS_BAR_TOOLTIP_MAX_LENGTH,
    );
  }
  if (!hasWorkspace) {
    return zh
      ? 'Orca MattPocock Deck — 后端健康状态，点击强制刷新快照与环境检查'
      : 'Orca MattPocock Deck — Backend health status, click to refresh snapshot and checks';
  }
  if (degraded) {
    return zh
      ? 'Orca MattPocock Deck — 快照降级或环境异常，点击重试刷新'
      : 'Orca MattPocock Deck — Snapshot degraded or auth failed, click to refresh';
  }
  const backendPart = backendLabel ? `${backendLabel} · ` : '';
  const checkPart = checksTotal > 0
    ? (zh ? `检查 ${formatCount(checksPassed)}/${formatCount(checksTotal)}` : `Checks ${formatCount(checksPassed)}/${formatCount(checksTotal)}`)
    : (zh ? '尚未运行检查' : 'Checks not run');
  return truncateStatusBarText(`Orca MattPocock Deck — ${backendPart}${checkPart}`, STATUS_BAR_TOOLTIP_MAX_LENGTH);
}

export function formatStatusBarItems(
  snapshot: StatusBarCountsSnapshot,
  locale: StatusBarLocale,
  options: StatusBarFormatOptions = {},
): StatusBarItemSpec[] {
  const source = asRecord(snapshot);
  const zh = locale !== 'en';
  const ready = toCount(source.ready);
  const bugs = toCount(source.bugs);
  const diagnostics = toCount(source.diagnostics);
  const checksPassed = toCount(source.checksPassed);
  const checksTotal = toCount(source.checksTotal);
  const hasWorkspace = typeof source.cwd === 'string' && source.cwd.trim() !== '';
  const workspaceName = typeof source.workspaceName === 'string' && source.workspaceName.trim() !== ''
    ? source.workspaceName.trim()
    : '';
  const backendLabel = formatBackendLabel(source.backendId);
  const degraded = source.degraded === true;

  const workRoute = options.workRoute ?? null;
  const orchestration = options.orchestration ?? null;
  const focusedWorkspaceId = options.focusedWorkspaceId ?? workRoute?.workspaceId ?? null;
  const refreshing = options.refreshing === true;
  const envHint = options.envHint ?? null;
  const workRouteHint = options.workRouteHint ?? null;

  // ---- deck-workroute（FS-20：P0 挂起提示 → P1 Pending Gate → P2 blocked → P3 waiting → P4 working → P5 静态计数 → P6 无聚焦仓） ----
  let wrText = 'Deck: --';
  let wrIcon: StatusBarIcon = 'layers';
  let wrTone: StatusBarTone = 'neutral';
  let wrTooltip: string;

  const urgent = hasWorkspace && workRoute ? pickMostUrgentTicket(workRoute.tickets, focusedWorkspaceId) : null;
  const urgency = hasWorkspace
    ? computeWorkRouteUrgencyCounts(workRoute, orchestration)
    : { pendingGates: 0, blocked: 0, waiting: 0, working: 0, totalAttention: 0, totalActive: 0 };

  if (workRouteHint) {
    // P0: 挂起导航提示态
    wrIcon = 'layers';
    wrTone = 'accent';
    wrText = zh ? `点击打开 Deck · ${workRouteHint.label}` : `Open Deck · ${workRouteHint.label}`;
    wrTooltip = truncateStatusBarText(
      zh
        ? `Orca MattPocock Deck — 面板未响应，点击打开并跳转到${workRouteHint.view ?? workRouteHint.label}`
        : `Orca MattPocock Deck — Panel did not respond, click to open ${workRouteHint.view ?? workRouteHint.label}`,
      STATUS_BAR_TOOLTIP_MAX_LENGTH,
    );
  } else if (hasWorkspace && urgency.pendingGates > 0) {
    // P1: Pending Decision Gates
    wrIcon = 'warning';
    wrTone = 'danger';
    const extraActive = urgency.totalActive - urgency.pendingGates;
    wrText = zh
      ? (extraActive > 0
          ? `Deck ${formatCount(urgency.pendingGates)} 待裁决 · ${formatCount(urgency.totalActive)}活跃`
          : `Deck ${formatCount(urgency.pendingGates)} 待裁决`)
      : (extraActive > 0
          ? `Deck ${formatCount(urgency.pendingGates)} ${urgency.pendingGates === 1 ? 'gate' : 'gates'} · ${formatCount(urgency.totalActive)} active`
          : `Deck ${formatCount(urgency.pendingGates)} ${urgency.pendingGates === 1 ? 'gate' : 'gates'}`);
    wrTooltip = buildWorkRouteTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency);
  } else if (hasWorkspace && urgency.blocked > 0) {
    // P2: blocked
    wrIcon = 'error';
    wrTone = 'danger';
    const activeCount = Math.max(1, urgency.totalActive, workRoute?.counts.activeSessions ?? 0);
    if (urgent?.state === 'blocked') {
      wrText = zh
        ? `Deck #${urgent.ticketKey} 阻塞 · ${formatCount(activeCount)}运行`
        : `Deck #${urgent.ticketKey} blocked · ${formatCount(activeCount)} active`;
    } else {
      wrText = zh
        ? `Deck ${formatCount(urgency.blocked)} 阻塞 · ${formatCount(activeCount)}运行`
        : `Deck ${formatCount(urgency.blocked)} blocked · ${formatCount(activeCount)} active`;
    }
    wrTooltip = buildWorkRouteTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency);
  } else if (hasWorkspace && urgency.waiting > 0) {
    // P3: waiting
    wrIcon = 'warning';
    wrTone = 'warning';
    const activeCount = Math.max(1, urgency.totalActive, workRoute?.counts.activeSessions ?? 0);
    if (urgent?.state === 'waiting') {
      wrText = zh
        ? `Deck #${urgent.ticketKey} 待输入 · ${formatCount(activeCount)}运行`
        : `Deck #${urgent.ticketKey} waiting · ${formatCount(activeCount)} active`;
    } else {
      wrText = zh
        ? `Deck ${formatCount(urgency.waiting)} 待输入 · ${formatCount(activeCount)}运行`
        : `Deck ${formatCount(urgency.waiting)} waiting · ${formatCount(activeCount)} active`;
    }
    wrTooltip = buildWorkRouteTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency);
  } else if (hasWorkspace && urgency.working > 0) {
    // P4: working
    wrIcon = 'activity';
    wrTone = 'accent';
    if (urgent?.state === 'working') {
      wrText = zh
        ? `Deck #${urgent.ticketKey} 运行中 · 可接 ${formatCount(ready)}`
        : `Deck #${urgent.ticketKey} working · ${formatCount(ready)} ready`;
    } else {
      wrText = zh
        ? `Deck ${formatCount(urgency.working)} 运行中 · 可接 ${formatCount(ready)}`
        : `Deck ${formatCount(urgency.working)} working · ${formatCount(ready)} ready`;
    }
    wrTooltip = buildWorkRouteTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency);
  } else if (hasWorkspace) {
    // P5: 活跃为 0，展示看板静态计数
    wrIcon = 'layers';
    wrTone = bugs > 0 ? 'danger' : diagnostics > 0 ? 'warning' : 'neutral';
    wrText = zh
      ? `可接 ${formatCount(ready)} · 故障 ${formatCount(bugs)} · 诊断 ${formatCount(diagnostics)}`
      : `Ready ${formatCount(ready)} · Bug ${formatCount(bugs)} · Triage ${formatCount(diagnostics)}`;
    wrTooltip = buildWorkRouteTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, null, urgency);
  } else {
    // P6: 无聚焦工作区
    wrTooltip = buildWorkRouteTooltip(zh, false, '', 0, 0, 0, null, null, urgency);
  }

  // ---- deck-env（Spec §7.1 优先级：刷新中 / 提示态 / 无工作区 / 降级 / 后端就绪 / 部分通过） ----
  let envText = zh ? '环境 --' : 'Env --';
  let envIcon: StatusBarIcon = 'check';
  let envTone: StatusBarTone = 'neutral';

  if (refreshing) {
    envIcon = 'refresh';
    envTone = 'neutral';
    envText = zh ? '刷新中…' : 'Refreshing…';
  } else if (envHint) {
    envIcon = 'error';
    envTone = 'danger';
    envText = zh ? `命令失败 · ${envHint.reason}` : `Command failed · ${envHint.reason}`;
  } else if (!hasWorkspace) {
    envIcon = 'check';
    envTone = 'neutral';
    envText = zh ? '环境 --' : 'Env --';
  } else if (degraded) {
    envIcon = 'error';
    envTone = 'danger';
    envText = zh ? 'Deck 降级' : 'Deck degraded';
  } else if (checksTotal > 0 && checksPassed >= checksTotal) {
    envIcon = 'check';
    envTone = 'neutral';
    envText = backendLabel
      ? backendLabel
      : (zh ? `环境 ${formatCount(checksPassed)}/${formatCount(checksTotal)}` : `Env ${formatCount(checksPassed)}/${formatCount(checksTotal)}`);
  } else if (checksTotal > 0) {
    envIcon = 'warning';
    envTone = 'warning';
    envText = zh
      ? `环境 ${formatCount(checksPassed)}/${formatCount(checksTotal)}`
      : `Env ${formatCount(checksPassed)}/${formatCount(checksTotal)}`;
  }

  const envTooltip = buildEnvTooltip(zh, hasWorkspace, backendLabel, checksPassed, checksTotal, degraded, refreshing, envHint);

  return [
    {
      id: 'deck-workroute',
      text: truncateStatusBarText(wrText, STATUS_BAR_TEXT_MAX_LENGTH),
      icon: wrIcon,
      tone: wrTone,
      tooltip: truncateStatusBarText(wrTooltip, STATUS_BAR_TOOLTIP_MAX_LENGTH),
    },
    {
      id: 'deck-env',
      text: truncateStatusBarText(envText, STATUS_BAR_TEXT_MAX_LENGTH),
      icon: envIcon,
      tone: envTone,
      tooltip: truncateStatusBarText(envTooltip, STATUS_BAR_TOOLTIP_MAX_LENGTH),
    },
  ];
}

export async function syncStatusBar(
  orca: StatusBarHost,
  snapshot: StatusBarCountsSnapshot,
  locale: StatusBarLocale,
  options?: StatusBarFormatOptions,
): Promise<boolean> {
  if (!orca.host.has('statusBar.update')) return false;
  let updated = true;
  for (const item of formatStatusBarItems(snapshot, locale, options)) {
    try {
      await orca.host.call('statusBar.update', {
        id: item.id,
        text: item.text,
        icon: item.icon,
        tone: item.tone,
        tooltip: item.tooltip,
      });
    } catch {
      updated = false;
    }
  }
  return updated;
}

export interface EnvHintController {
  set(reason: { zh: string; en: string }, durationMs?: number): void;
  clear(): void;
  current(locale: StatusBarLocale): StatusBarEnvHint | null;
  dispose(): void;
}

/** 管理 `deck-env` 的 15 秒临时 danger 提示态（Spec §7.1 / M19）；到期自动回落正常状态机。 */
export function createEnvHintController(onExpired: () => void, defaultTtlMs: number = ENV_HINT_TTL_MS): EnvHintController {
  let active: { zh: string; en: string } | null = null;
  let timer: NodeJS.Timeout | undefined;
  let disposed = false;

  const cancelTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    set(reason: { zh: string; en: string }, durationMs?: number): void {
      if (disposed) return;
      cancelTimer();
      active = { zh: reason.zh, en: reason.en };
      const ttl = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
        ? durationMs
        : defaultTtlMs;
      timer = setTimeout(() => {
        timer = undefined;
        active = null;
        if (!disposed) onExpired();
      }, ttl);
      timer.unref?.();
    },
    clear(): void {
      cancelTimer();
      active = null;
    },
    current(locale: StatusBarLocale): StatusBarEnvHint | null {
      if (!active) return null;
      return { reason: locale === 'en' ? active.en : active.zh };
    },
    dispose(): void {
      disposed = true;
      cancelTimer();
      active = null;
    },
  };
}
