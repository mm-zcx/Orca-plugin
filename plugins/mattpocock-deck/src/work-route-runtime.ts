/**
 * plugins/mattpocock-deck/src/work-route-runtime.ts —— Runtime Coordination 与实时 WorkRoute 协调层
 *
 * 规格 §3.5 / §6.1–§6.6 / §7.1：
 *   - 包装引擎内的 `runtime.workRoute`，把 4 个信号源汇入同一实时真源：
 *       (a) MCP 写账本 + 派发回执（JSONL v4）
 *       (b) `agents.list({ workspaceId })` 对账（fail-closed）+ `agent.status.changed`
 *       (c) `agent.tool.after` 只观测 Hook（严格 M7 纯度：同步栈内仅 O(1) 解析与内存入队，零桥接/磁盘/RPC/日志）
 *       (d) Ticket Worktree 命名关联（`^ticket-([a-z0-9]{1,12})-`）
 *   - 单源多路分发：
 *       1. 面板：`deck.workroute.changed`（状态变更 250 ms、Hook 500 ms 去抖合并）
 *       2. 派发层（#16）：`getTicketLiveBinding(workspaceId, ticketKey)` 与 `listIdleAgentTerminals(workspaceId)`
 *       3. 状态栏与命令：`focusActiveTicket()` 与 `deck-workroute` 共用 `pickMostUrgentTicket` 纯函数
 */
import fsSync from 'node:fs';
import path from 'node:path';
import type { HookContinue, OrcaWorkerApi, PluginEvents, PluginHooks } from 'orca/worker';
import { resumableSessionsPathForDataDir } from './chat-registry.ts';
import type { ChatRegistry } from './chat-registry.ts';
import type { DeckWorkRouteEngine } from './core-facade.ts';
import type { NavigationIntentController } from './navigation-intent.ts';
import type { NotificationController } from './notifications.ts';
import {
  formatTicketDwellNotification,
  isTicketCoveredByOrchestration,
  NOTIFICATION_KEY_COOLDOWN_MS,
  TICKET_BLOCKED_DWELL_MS,
  TICKET_WAITING_DWELL_MS,
} from './notifications.ts';
import { listLiveAgentsViaCli, listWorktreePsViaCli, stripOrcaSessionPrefix } from './orca-cli.ts';
import type { CliWorktreePsEntry, SendTerminalPromptDeps } from './orca-cli.ts';
import type {
  OrchestrationSnapshotData,
  TicketLiveBinding,
  WorkRouteDismissResult,
  WorkRouteFocusRequest,
  WorkRouteFocusResult,
  WorkRouteIdleTerminal,
  WorkRouteReleaseResult,
  WorkRouteReopenRequest,
  WorkRouteReopenResult,
  WorkRouteResumeRequest,
  WorkRouteResumeResult,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorktreeLinkedRef,
} from './orca-types.ts';
import { pickMostUrgentTicket } from './status-bar.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';
import { extractTicketKeyFromWorktree } from './worktree.ts';

export const WORK_ROUTE_STATUS_DEBOUNCE_MS = 250;
export const WORK_ROUTE_HOOK_DEBOUNCE_MS = 500;
const HOOK_QUEUE_MAX = 500;

/** 5 个写入 WorkRoute 的 `deck_*` 工具（4 个远端写 + `deck_issue_report`）。 */
const DECK_WRITE_HOOK_TOOLS: ReadonlySet<string> = new Set([
  'deck_issue_report',
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_map_link',
  'deck_issue_patch',
]);

/** 规范化工具名：O(1) 剥离可选 `mcp__<server>__` 前缀。 */
export function normalizeHookToolName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('mcp__')) {
    const sep = trimmed.indexOf('__', 5);
    if (sep > 5) return trimmed.slice(sep + 2);
  }
  return trimmed;
}

export interface WorkRouteRuntimeDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'> & { readonly grantedCapabilities?: readonly string[] };
  readonly engine: DeckWorkRouteEngine;
  readonly workspaceSync: WorkspaceSyncController;
  readonly refreshStatusBar: () => Promise<void>;
  readonly setEnvHint: (reason: { zh: string; en: string }, durationMs?: number) => void;
  readonly now?: () => number;
  readonly statusDebounceMs?: number;
  readonly hookDebounceMs?: number;
  /** v0.3 Worker 私有 Chat/Resumable 会话注册表。 */
  readonly chatRegistry?: ChatRegistry;
  /** v0.3 本地 CLI 融合依赖（用于 `agent list` 与 `worktree ps` 第 5 数据源）。 */
  readonly cliDeps?: SendTerminalPromptDeps;
  /** 是否允许在 reconcileScope / getSnapshot 时执行本机 CLI 第 5 数据源融合（测试默认关闭，生产开启）。 */
  readonly cliPollEnabled?: boolean;
  /** 可选数据目录，用于 `<dataDir>/work-route/resumable-sessions.json` 持久化（缺省时从 `workspaceSync.filePath` 推导）。 */
  readonly dataDir?: string;
  /** FS-21：单票阻塞/待输入驻留桌面通知控制器。 */
  readonly notifications?: NotificationController;
  /** FS-21 / FS-22：只读读取缓存的编排快照（用于同票去重与 Gate 优先聚焦，零额外 CLI 轮询）。 */
  readonly getOrchestrationSnapshot?: () => OrchestrationSnapshotData | null;
  /** FS-21：实时判定桌面通知是否启用（供 `orca.settings.onDidChange` 启停驻留定时器）。 */
  readonly isNotificationsEnabled?: () => boolean | Promise<boolean>;
  /** FS-21：测试可覆写的阻塞驻留阈值（默认 45,000 ms）。 */
  readonly blockedDwellMs?: number;
  /** FS-21：测试可覆写的待输入驻留阈值（默认 90,000 ms）。 */
  readonly waitingDwellMs?: number;
  /** FS-22：用于将 Pending Gate 与 Chat 会话路由至 WorkRoute 面板行内接管。 */
  readonly navigationIntent?: NavigationIntentController;
}

export type UrgentRuntimeTarget =
  | {
      readonly kind: 'gate';
      readonly runId: string;
      readonly gateId: string;
      readonly ticketKey?: string;
      readonly workspaceId?: string;
      readonly question: string;
    }
  | {
      readonly kind: 'terminal';
      readonly ticketKey: string;
      readonly terminalId: string;
      readonly workspaceId?: string;
      readonly state: 'blocked' | 'waiting' | 'working';
    }
  | {
      readonly kind: 'chat';
      readonly ticketKey?: string;
      readonly workspaceId?: string;
      readonly chatRef?: string;
      readonly chatTitle?: string;
      readonly runId?: string;
      readonly state: 'blocked' | 'waiting' | 'working';
    };

export interface FocusActiveTicketResult {
  focused: boolean;
  terminalId?: string;
  ticketKey?: string;
  reason?: string;
  /** FS-22 增量可选字段：命中目标类型、所属工作区与编排 Run/Gate ID。 */
  targetKind?: 'gate' | 'terminal' | 'chat' | 'none';
  workspaceId?: string;
  runId?: string;
  gateId?: string;
}

/**
 * FS-22 升级版多目标紧急度挑选纯函数（保留 `pickMostUrgentTicket` 导出防回归）：
 *   Tier 1：活跃编排 Pending Decision Gate（优先当前聚焦工作区）
 *   Tier 2：`blocked` > `waiting` 存活会话（Terminal 或 Chat）或待人工介入/失败未释放编排 Worker
 *   Tier 3：`working` 存活会话（Terminal 或 Chat）或活跃编排 Worker
 */
export function pickMostUrgentRuntimeTarget(
  workRoute: WorkRouteSnapshotData | null | undefined,
  orchestration: OrchestrationSnapshotData | null | undefined,
  focusedWorkspaceId: string | null,
): UrgentRuntimeTarget | null {
  const activeRuns = orchestration && orchestration.available && Array.isArray(orchestration.runs)
    ? orchestration.runs.filter((r) => r && !r.legacy && !r.runId.startsWith('pending-coordinator:'))
    : [];

  // Tier 1: Pending Decision Gates (prefer focused workspace coordinator first)
  let bestGate: Extract<UrgentRuntimeTarget, { kind: 'gate' }> | null = null;
  let bestGateFocused = -1;
  for (const run of activeRuns) {
    const taskKeyById = new Map<string, string>();
    for (const task of run.tasks ?? []) {
      if (task?.id && task.ticketKey) taskKeyById.set(task.id, task.ticketKey);
    }
    const focused = focusedWorkspaceId !== null && run.coordinatorWorkspaceId === focusedWorkspaceId ? 1 : 0;
    for (const gate of run.gates ?? []) {
      if (gate?.status !== 'pending') continue;
      if (bestGate === null || focused > bestGateFocused) {
        const ticketKey = gate.taskId ? taskKeyById.get(gate.taskId) : undefined;
        bestGate = {
          kind: 'gate',
          runId: run.runId,
          gateId: gate.id,
          ...(ticketKey ? { ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          question: gate.question,
        };
        bestGateFocused = focused;
      }
    }
  }
  if (bestGate) return bestGate;

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : [];
  const toTicketTarget = (
    ticket: WorkRouteSnapshotTicket,
  ): Extract<UrgentRuntimeTarget, { kind: 'terminal' | 'chat' }> => {
    const state = ticket.state as 'blocked' | 'waiting' | 'working';
    const workspaceId = ticket.workspaceIds[0];
    if (ticket.terminalIds.length > 0 && ticket.sessionKind !== 'chat') {
      return {
        kind: 'terminal',
        ticketKey: ticket.ticketKey,
        terminalId: ticket.terminalIds[0]!,
        ...(workspaceId ? { workspaceId } : {}),
        state,
      };
    }
    if (ticket.terminalIds.length > 0 && !ticket.chatRef) {
      return {
        kind: 'terminal',
        ticketKey: ticket.ticketKey,
        terminalId: ticket.terminalIds[0]!,
        ...(workspaceId ? { workspaceId } : {}),
        state,
      };
    }
    return {
      kind: 'chat',
      ticketKey: ticket.ticketKey,
      ...(workspaceId ? { workspaceId } : {}),
      ...(ticket.chatRef ? { chatRef: ticket.chatRef } : {}),
      ...(ticket.chatTitle ? { chatTitle: ticket.chatTitle } : {}),
      state,
    };
  };

  // Tier 2: blocked > waiting (without requireTerminal: true)
  const attentionTickets = tickets.filter((t) => t.live && (t.state === 'blocked' || t.state === 'waiting'));
  const urgentAttention = pickMostUrgentTicket(attentionTickets, focusedWorkspaceId);
  if (urgentAttention) return toTicketTarget(urgentAttention);

  // Tier 2 fallback: blocked/waiting/failed orchestration workers not represented in WorkRoute tickets
  let bestOrchAttention: Extract<UrgentRuntimeTarget, { kind: 'chat' }> | null = null;
  let bestOrchRank = -1;
  for (const run of activeRuns) {
    for (const worker of run.workers ?? []) {
      const isBlocked =
        worker.waitingOnHuman === 'blocked'
        || ((worker.state === 'failed' || worker.state === 'lost') && worker.terminalState !== 'released');
      const isWaiting = worker.waitingOnHuman === 'waiting';
      if (!isBlocked && !isWaiting) continue;
      const rank = isBlocked ? 2 : 1;
      if (bestOrchAttention === null || rank > bestOrchRank) {
        bestOrchAttention = {
          kind: 'chat',
          ...(worker.ticketKey ? { ticketKey: worker.ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          ...(run.coordinatorChatRef ? { chatRef: run.coordinatorChatRef } : {}),
          ...(run.coordinatorTitle ? { chatTitle: run.coordinatorTitle } : {}),
          runId: run.runId,
          state: isBlocked ? 'blocked' : 'waiting',
        };
        bestOrchRank = rank;
      }
    }
  }
  if (bestOrchAttention) return bestOrchAttention;

  // Tier 3: working live tickets (Terminal or Chat)
  const workingTickets = tickets.filter((t) => t.live && t.state === 'working');
  const urgentWorking = pickMostUrgentTicket(workingTickets, focusedWorkspaceId);
  if (urgentWorking) return toTicketTarget(urgentWorking);

  // Tier 3 fallback: any active orchestration worker
  for (const run of activeRuns) {
    for (const worker of run.workers ?? []) {
      if (worker.liveness === 'live' || worker.terminalState === 'active') {
        return {
          kind: 'chat',
          ...(worker.ticketKey ? { ticketKey: worker.ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          ...(run.coordinatorChatRef ? { chatRef: run.coordinatorChatRef } : {}),
          ...(run.coordinatorTitle ? { chatTitle: run.coordinatorTitle } : {}),
          runId: run.runId,
          state: 'working',
        };
      }
    }
  }

  return null;
}

export interface WorkRouteRuntime {
  syncAndReconcile(): Promise<void>;
  reconcileAgents(workspaceIds?: readonly string[]): Promise<void>;
  reconcileScope(cwdOverride?: string | null): Promise<void>;
  handleWorkspaceRemoved(payload: PluginEvents['workspace.removed']): void;
  handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void;
  handleWorkRouteMutated(info: { cwd: string; tool: string; terminalId?: string; agent?: string }): void;
  /** `agent.tool.after` 钩子处理器（onError: "pass"，observe-only，严守 M7 纯度契约）。 */
  handleToolAfterHook(
    event: PluginHooks['agent.tool.after']['event'],
    next: (event?: PluginHooks['agent.tool.after']['event']) => HookContinue,
  ): HookContinue;
  getSnapshot(cwdOverride?: string | null): Promise<WorkRouteSnapshotData>;
  getTicketLiveBinding(workspaceId: string | null, ticketKey: string): Promise<TicketLiveBinding | null>;
  listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[];
  focusActiveTicket(): Promise<FocusActiveTicketResult>;
  focusTerminal(req: WorkRouteFocusRequest): Promise<WorkRouteFocusResult>;
  reopenTicket(
    req: WorkRouteReopenRequest,
    opts?: { defaultAgent?: string; autoFocus?: boolean },
  ): Promise<WorkRouteReopenResult>;
  resumeTicket(
    req: WorkRouteResumeRequest,
    opts?: { autoFocus?: boolean },
  ): Promise<WorkRouteResumeResult>;
  syncCliSources(): Promise<void>;
  /** FS-21：重新评估或停止单票阻塞/待输入驻留定时器（例如 `notificationsEnabled` 变更后）。 */
  refreshDwellNotifications(): Promise<void>;
  /** 测试辅助：判断当前是否挂有活跃的单票驻留定时器（无阻塞/待输入票时必须为 false）。 */
  hasActiveDwellTimer(): boolean;
  dismissTicket(ticketKey: string, cwd?: string): Promise<WorkRouteDismissResult>;
  releaseTicket(ticketKey: string, cwd?: string): Promise<WorkRouteReleaseResult>;
  dispose(): void;
}

interface QueuedHookItem {
  tool: string;
  input: unknown;
  output: unknown;
  terminalId: string | null;
  workspaceId: string | null;
  agent: string | null;
  at: number;
}

const EMPTY_SNAPSHOT_BASE = Object.freeze({
  workspaceId: null,
  workspaceName: '',
  rootKey: '',
  liveStatusAvailable: false,
  tickets: [] as WorkRouteSnapshotData['tickets'],
  counts: Object.freeze({
    blocked: 0,
    waiting: 0,
    working: 0,
    done: 0,
    stale: 0,
    activeSessions: 0,
    idleTerminals: 0,
  }),
  idleTerminals: [] as WorkRouteIdleTerminal[],
});

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
}

function hostErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim();
    if (msg) return msg;
  }
  return String(err);
}

function hasCapability(
  orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] },
  cap: string,
): boolean {
  return !Array.isArray(orca.grantedCapabilities) || orca.grantedCapabilities.includes(cap);
}

function buildTicketReopenPrompt(ticketKey: string, title?: string): string {
  const safeTitle = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
  const heading = safeTitle ? `#${ticketKey} (${safeTitle})` : `#${ticketKey}`;
  return [
    `继续处理工单 ${heading}。`,
    '请先调用 `deck_issue_get` 查看该工单最新上下文，开始推进或变更进度时调用 `deck_issue_report` 更新 WorkRoute。',
  ].join('\n');
}

const RESUMABLE_AGENTS: ReadonlySet<string> = new Set([
  'claude', 'codebuddy', 'codex', 'qoder', 'qoder-cn', 'qwen-code', 'gemini', 'antigravity',
  'opencode', 'opencode2', 'pi', 'mimo-code', 'droid', 'grok', 'devin', 'omp', 'prime-agent',
  'copilot', 'cursor', 'kimi', 'muse', 'zcode', 'dsh', 'jcode', 'kiro', 'hermes',
]);

function extractTicketKeyFromChatTitle(title: string): string | undefined {
  if (!title) return undefined;
  const m = /#([a-z]{0,4}\d{1,6})\b/i.exec(title);
  return m?.[1]?.toLowerCase();
}

/** 规范化路径（`path.resolve` + `fs.realpathSync`，不存在时向祖先逐级解析符号链接以兼容 macOS `/tmp` ↔ `/private/tmp`）。 */
export function canonicalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  const resolved = path.resolve(trimmed);
  try {
    return fsSync.realpathSync(resolved);
  } catch {
    let cur = resolved;
    const suffix: string[] = [];
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      suffix.unshift(path.basename(cur));
      cur = parent;
      try {
        const realAncestor = fsSync.realpathSync(cur);
        return path.join(realAncestor, ...suffix);
      } catch {
        // continue walking up
      }
    }
  }
}

/** 从 Orca CLI `worktreeId`（真机格式 `<repo-uuid>::<path>`）中提取路径段。 */
export function extractPathFromCliWorktreeId(rawWorktreeId: string | null | undefined): string {
  if (typeof rawWorktreeId !== 'string') return '';
  const trimmed = rawWorktreeId.trim();
  if (!trimmed) return '';
  const sep = trimmed.indexOf('::');
  if (sep >= 0) {
    const candidate = trimmed.slice(sep + 2).trim();
    if (candidate) return candidate;
  }
  return '';
}

function parseLinkedRef(raw: unknown, fallbackKind: 'pr' | 'mr' | 'issue'): WorktreeLinkedRef | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#';
    return { kind: fallbackKind, number: raw, label: `${prefix}${raw}` };
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const clean = raw.trim();
    const isUrl = /^https?:\/\//i.test(clean);
    const numMatch = /(?:pull|issues|merge_requests)\/(\d+)/i.exec(clean) ?? /^#?!(\d+)$/.exec(clean);
    const num = numMatch?.[1] ? Number(numMatch[1]) : undefined;
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#';
    return {
      kind: fallbackKind,
      ...(num !== undefined ? { number: num } : {}),
      ...(isUrl ? { url: clean } : {}),
      label: num !== undefined ? `${prefix}${num}` : clean.slice(0, 32),
    };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const num = typeof rec.number === 'number' ? rec.number : typeof rec.iid === 'number' ? rec.iid : undefined;
    const url = typeof rec.url === 'string' ? rec.url : typeof rec.webUrl === 'string' ? rec.webUrl : undefined;
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#';
    const label =
      typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim()
        : num !== undefined
          ? `${prefix}${num}`
          : url
            ? url.slice(0, 32)
            : '';
    if (!label) return null;
    return {
      kind: fallbackKind,
      ...(num !== undefined ? { number: num } : {}),
      ...(url ? { url } : {}),
      label,
    };
  }
  return null;
}

export function createWorkRouteRuntime(deps: WorkRouteRuntimeDeps): WorkRouteRuntime {
  const { orca, engine, workspaceSync, refreshStatusBar, setEnvHint } = deps;
  const now = deps.now ?? (() => Date.now());
  const statusDebounceMs = deps.statusDebounceMs ?? WORK_ROUTE_STATUS_DEBOUNCE_MS;
  const hookDebounceMs = deps.hookDebounceMs ?? WORK_ROUTE_HOOK_DEBOUNCE_MS;
  const chatRegistry = deps.chatRegistry;
  const effectiveDataDir =
    (typeof deps.dataDir === 'string' && deps.dataDir.trim() !== '' ? deps.dataDir.trim() : '')
    || (typeof workspaceSync?.filePath === 'string' && workspaceSync.filePath.trim() !== ''
      ? path.dirname(workspaceSync.filePath)
      : '');
  if (chatRegistry && effectiveDataDir) {
    chatRegistry.attachPersistence?.(resumableSessionsPathForDataDir(effectiveDataDir));
  }

  const hookQueue: QueuedHookItem[] = [];
  let drainScheduled = false;
  let pushTimer: NodeJS.Timeout | undefined;
  let pushDueAt = 0;
  let disposed = false;

  // FS-21：单票 blocked (45s) / waiting (90s) 驻留通知状态机与唯一 .unref() 定时器
  interface DwellEpisode {
    ticketKey: string;
    state: 'blocked' | 'waiting';
    enteredAt: number;
    title?: string;
    notified: boolean;
    nextRetryAt?: number;
  }
  const blockedDwellMs =
    typeof deps.blockedDwellMs === 'number' && Number.isFinite(deps.blockedDwellMs) && deps.blockedDwellMs >= 0
      ? Math.floor(deps.blockedDwellMs)
      : TICKET_BLOCKED_DWELL_MS;
  const waitingDwellMs =
    typeof deps.waitingDwellMs === 'number' && Number.isFinite(deps.waitingDwellMs) && deps.waitingDwellMs >= 0
      ? Math.floor(deps.waitingDwellMs)
      : TICKET_WAITING_DWELL_MS;
  const dwellEpisodes = new Map<string, DwellEpisode>();
  let hasObservedDwellBaseline = false;
  let dwellTimer: NodeJS.Timeout | undefined;
  let dwellTickInFlight = false;

  // v0.3 第 5 数据源缓存：按 Host workspaceId 与规范化路径双索引的 worktree ps 元数据（linkedPR / linkedIssue）。
  const linkedByWorkspace = new Map<string, { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string }>();
  const linkedByCanonicalPath = new Map<string, { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string }>();
  // 终端 → 观测到的 (sessionId, agent, workspaceId)，用于 `agent.resume`。
  const terminalSessionInfo = new Map<string, { sessionId: string; agent: string; workspaceId: string; updatedAt: number }>();
  // 已知终端对应的真实 agent（来自 agents.list / hook / reopen / resume / dispatch），用于 R6 避免硬编码 'claude'。
  const knownAgentByTerminal = new Map<string, string>();
  // 记录通过 `agent list` 观测过的 chatRef，用于 D2/R5 检测结束后自动回落 done。
  const seenAgentListChatRefs = new Set<string>();
  let cliSyncInFlight: Promise<void> | null = null;
  let lastCliSyncAt = 0;
  const CLI_SYNC_MIN_INTERVAL_MS = 3_000;

  interface WorkspaceAlignment {
    readonly idSet: Set<string>;
    readonly idByCanonPath: Map<string, string>;
    readonly idByResolvedPath: Map<string, string>;
    readonly canonPathById: Map<string, string>;
  }

  function buildWorkspaceAlignment(): WorkspaceAlignment {
    const idSet = new Set<string>();
    const idByCanonPath = new Map<string, string>();
    const idByResolvedPath = new Map<string, string>();
    const canonPathById = new Map<string, string>();
    for (const ws of workspaceSync.getWorkspaces()) {
      if (!ws?.id) continue;
      idSet.add(ws.id);
      if (typeof ws.path === 'string' && ws.path.trim() !== '') {
        const resolved = path.resolve(ws.path.trim());
        const canon = canonicalizeWorkspacePath(resolved);
        idByResolvedPath.set(resolved, ws.id);
        if (canon) {
          idByCanonPath.set(canon, ws.id);
          canonPathById.set(ws.id, canon);
        }
      }
    }
    return { idSet, idByCanonPath, idByResolvedPath, canonPathById };
  }

  function alignWorkspaceId(
    rawWorktreeId?: string | null,
    rawPath?: string | null,
    alignment: WorkspaceAlignment = buildWorkspaceAlignment(),
  ): string {
    const trimmedId = typeof rawWorktreeId === 'string' ? rawWorktreeId.trim() : '';
    if (trimmedId && alignment.idSet.has(trimmedId)) {
      return trimmedId;
    }
    const candidates: string[] = [];
    if (typeof rawPath === 'string' && rawPath.trim() !== '') {
      candidates.push(rawPath.trim());
    }
    const extracted = extractPathFromCliWorktreeId(trimmedId);
    if (extracted) candidates.push(extracted);
    if (trimmedId && path.isAbsolute(trimmedId)) candidates.push(trimmedId);
    for (const candidate of candidates) {
      const resolved = path.resolve(candidate);
      const canon = canonicalizeWorkspacePath(resolved);
      const hit = (canon ? alignment.idByCanonPath.get(canon) : undefined) ?? alignment.idByResolvedPath.get(resolved);
      if (hit) return hit;
    }
    return trimmedId;
  }

  function matchWorkspaceByCwd(
    workspaces: ReturnType<WorkspaceSyncController['getWorkspaces']>,
    cwd: string,
  ) {
    const direct = workspaces.find((ws) => ws.path === cwd);
    if (direct) return direct;
    const resolved = path.resolve(cwd);
    const byResolved = workspaces.find((ws) => path.resolve(ws.path) === resolved);
    if (byResolved) return byResolved;
    const canon = canonicalizeWorkspacePath(resolved);
    if (!canon) return undefined;
    return workspaces.find((ws) => canonicalizeWorkspacePath(ws.path) === canon);
  }

  function lookupLinkedMeta(
    workspaceId: string,
    alignment: WorkspaceAlignment,
  ): { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string } | undefined {
    const direct = linkedByWorkspace.get(workspaceId);
    if (direct) return direct;
    const aligned = alignWorkspaceId(workspaceId, undefined, alignment);
    if (aligned && aligned !== workspaceId) {
      const byAligned = linkedByWorkspace.get(aligned);
      if (byAligned) return byAligned;
    }
    const canon = alignment.canonPathById.get(aligned || workspaceId);
    if (canon) return linkedByCanonicalPath.get(canon);
    return undefined;
  }

  function purgeTerminalSessionBySessionId(sessionId: string): void {
    const clean = sessionId.trim();
    if (!clean) return;
    for (const [tid, info] of terminalSessionInfo) {
      if (info.sessionId === clean) {
        terminalSessionInfo.delete(tid);
      }
    }
  }

  function sanitizeResumeMessage(message: string, sessionId: string): string {
    if (!sessionId || !message.includes(sessionId)) return message;
    return message.split(sessionId).join('[session]');
  }

  function clearPushTimer(): void {
    if (pushTimer !== undefined) {
      clearTimeout(pushTimer);
      pushTimer = undefined;
      pushDueAt = 0;
    }
  }

  function clearDwellTimer(): void {
    if (dwellTimer !== undefined) {
      clearTimeout(dwellTimer);
      dwellTimer = undefined;
    }
  }

  function thresholdForDwellState(state: 'blocked' | 'waiting'): number {
    return state === 'blocked' ? blockedDwellMs : waitingDwellMs;
  }

  function scheduleNextDwellTick(): void {
    clearDwellTimer();
    if (disposed || !deps.notifications) return;
    const ts = now();
    let earliestDueAt = Number.POSITIVE_INFINITY;
    for (const ep of dwellEpisodes.values()) {
      if (ep.notified) continue;
      const baseDue = ep.enteredAt + thresholdForDwellState(ep.state);
      const dueAt = ep.nextRetryAt !== undefined ? Math.max(baseDue, ep.nextRetryAt) : baseDue;
      if (dueAt < earliestDueAt) earliestDueAt = dueAt;
    }
    if (!Number.isFinite(earliestDueAt)) return;
    const delay = Math.max(0, earliestDueAt - ts);
    dwellTimer = setTimeout(() => {
      dwellTimer = undefined;
      void runDwellCheck();
    }, delay);
    dwellTimer.unref?.();
  }

  async function evaluateDwellFromSnapshot(snapshot: WorkRouteSnapshotData): Promise<void> {
    if (disposed || !deps.notifications) {
      clearDwellTimer();
      return;
    }
    if (deps.isNotificationsEnabled) {
      const enabled = await Promise.resolve(deps.isNotificationsEnabled()).catch(() => false);
      if (disposed || !enabled) {
        clearDwellTimer();
        return;
      }
    }

    const ts = now();
    const liveAttentionKeys = new Set<string>();

    // Guardrail 1: first observation after activation seeds baseline silently so existing blocked/waiting tickets do not spam on startup.
    if (!hasObservedDwellBaseline) {
      hasObservedDwellBaseline = true;
      for (const ticket of snapshot.tickets) {
        if (!ticket.live || (ticket.state !== 'blocked' && ticket.state !== 'waiting')) continue;
        const normKey = ticket.ticketKey.trim().replace(/^#+/, '').toLowerCase();
        if (!normKey) continue;
        dwellEpisodes.set(normKey, {
          ticketKey: ticket.ticketKey,
          state: ticket.state,
          enteredAt: ts,
          ...(ticket.title ? { title: ticket.title } : {}),
          notified: true,
        });
      }
      clearDwellTimer();
      return;
    }

    for (const ticket of snapshot.tickets) {
      if (!ticket.live || (ticket.state !== 'blocked' && ticket.state !== 'waiting')) continue;
      const normKey = ticket.ticketKey.trim().replace(/^#+/, '').toLowerCase();
      if (!normKey) continue;
      liveAttentionKeys.add(normKey);
      const existing = dwellEpisodes.get(normKey);
      if (!existing || existing.state !== ticket.state) {
        dwellEpisodes.set(normKey, {
          ticketKey: ticket.ticketKey,
          state: ticket.state,
          enteredAt: ts,
          ...(ticket.title ? { title: ticket.title } : {}),
          notified: false,
        });
      } else if (ticket.title && !existing.title) {
        existing.title = ticket.title;
      }
    }

    // Remove tickets that left blocked/waiting (new future block/wait will start a fresh episode).
    for (const key of dwellEpisodes.keys()) {
      if (!liveAttentionKeys.has(key)) {
        dwellEpisodes.delete(key);
      }
    }

    if (dwellEpisodes.size === 0) {
      clearDwellTimer();
      return;
    }

    const orchestrationSnap = deps.getOrchestrationSnapshot?.() ?? null;
    for (const [normKey, ep] of dwellEpisodes) {
      if (ep.notified) continue;
      const dueAt = ep.enteredAt + thresholdForDwellState(ep.state);
      const readyAt = ep.nextRetryAt !== undefined ? Math.max(dueAt, ep.nextRetryAt) : dueAt;
      if (ts < readyAt) continue;

      // Guardrail 3: suppress if ticket is already covered by an active orchestration Pending Gate or waiting/failed Worker.
      if (isTicketCoveredByOrchestration(ep.ticketKey, orchestrationSnap)) {
        ep.notified = true;
        continue;
      }

      // Guardrail 2 + Guardrail 4: once per episode, throttled by shared 30s cooldown & 60s/3 burst limit.
      const formatted = formatTicketDwellNotification({
        ticketKey: ep.ticketKey,
        state: ep.state,
        title: ep.title,
      });
      const res = await deps.notifications.notify({
        kind: formatted.kind,
        key: normKey,
        title: formatted.title,
        body: formatted.body,
      });
      if (disposed) return;
      if (res.delivered || res.suppressed === 'disabled' || res.suppressed === 'unavailable') {
        ep.notified = true;
      } else if (res.suppressed === 'cooldown' || res.suppressed === 'burst_limit') {
        ep.nextRetryAt = ts + NOTIFICATION_KEY_COOLDOWN_MS;
      }
    }

    scheduleNextDwellTick();
  }

  async function runDwellCheck(): Promise<void> {
    if (disposed || dwellTickInFlight || !deps.notifications) return;
    dwellTickInFlight = true;
    try {
      const snapshot = await getSnapshot();
      if (!disposed) {
        await evaluateDwellFromSnapshot(snapshot);
      }
    } catch {
      // ignore transient errors; next state update retries
    } finally {
      dwellTickInFlight = false;
    }
  }

  async function refreshDwellNotifications(): Promise<void> {
    if (disposed || !deps.notifications) {
      clearDwellTimer();
      return;
    }
    if (deps.isNotificationsEnabled) {
      const enabled = await Promise.resolve(deps.isNotificationsEnabled()).catch(() => false);
      if (disposed || !enabled) {
        clearDwellTimer();
        return;
      }
    }
    await runDwellCheck();
  }

  async function emitSnapshot(): Promise<void> {
    if (disposed) return;
    try {
      const snapshot = await getSnapshot();
      if (disposed) return;
      orca.panels.post('deck.workroute.changed', snapshot);
      await evaluateDwellFromSnapshot(snapshot).catch(() => {});
    } catch {
      // 面板推送失败不影响后续更新
    }
    if (!disposed) {
      await refreshStatusBar().catch(() => {});
    }
  }

  function schedulePush(delayMs: number): void {
    if (disposed) return;
    const wait = Math.max(0, delayMs);
    const targetAt = now() + wait;
    if (pushTimer !== undefined) {
      // 若已有更早到期的定时则保留；若新事件更紧急（如状态变化 250ms 遇到 hook 500ms）则提前。
      if (pushDueAt <= targetAt) return;
      clearTimeout(pushTimer);
    }
    pushDueAt = targetAt;
    pushTimer = setTimeout(() => {
      pushTimer = undefined;
      pushDueAt = 0;
      void emitSnapshot();
    }, wait);
    pushTimer.unref?.();
  }

  function drainHookQueue(): void {
    drainScheduled = false;
    if (disposed || hookQueue.length === 0) {
      hookQueue.length = 0;
      return;
    }
    const batch = hookQueue.splice(0, hookQueue.length);
    let wrote = false;
    for (const item of batch) {
      if (item.terminalId && item.agent) {
        knownAgentByTerminal.set(item.terminalId, item.agent);
      }
      engine.touchDeck(item.terminalId, item.at);
      if (DECK_WRITE_HOOK_TOOLS.has(item.tool)) {
        engine.bindFromToolOutput({
          tool: item.tool,
          input: item.input,
          output: item.output,
          terminalId: item.terminalId,
          workspaceId: item.workspaceId,
          agent: item.agent,
          at: item.at,
        });
        wrote = true;
      }
    }
    if (wrote) {
      void engine.flushBindings().catch(() => {});
      schedulePush(hookDebounceMs);
    }
  }

  async function reconcileWorkspaceAgents(workspaceId: string): Promise<void> {
    if (disposed || !workspaceId) return;
    if (
      !orca.host.has('agents.list')
      || (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('agent:read'))
    ) {
      engine.observeAgents(workspaceId, null);
      return;
    }
    try {
      const res = await orca.host.call('agents.list', { workspaceId });
      if (disposed) return;
      const list = Array.isArray(res?.agents) ? res.agents : [];
      engine.observeAgents(workspaceId, list);
      for (const item of list) {
        if (item && typeof item.terminalId === 'string' && item.terminalId && typeof item.agent === 'string' && item.agent.trim()) {
          knownAgentByTerminal.set(item.terminalId, item.agent.trim());
        }
        if (
          chatRegistry
          && item
          && typeof item.terminalId === 'string' && item.terminalId
          && typeof item.sessionId === 'string' && item.sessionId
          && typeof item.agent === 'string' && RESUMABLE_AGENTS.has(item.agent)
        ) {
          terminalSessionInfo.set(item.terminalId, {
            sessionId: item.sessionId,
            agent: item.agent,
            workspaceId,
            updatedAt: now(),
          });
        }
      }
    } catch {
      // Fail-closed：对账失败或远端离线时标记 liveStatusAvailable: false，绝不谎报「无人运行」。
      if (!disposed) engine.observeAgents(workspaceId, null);
    }
  }

  async function reconcileAgents(workspaceIds?: readonly string[]): Promise<void> {
    if (disposed) return;
    const ids = workspaceIds
      ? [...new Set(workspaceIds.filter((id) => typeof id === 'string' && id !== ''))]
      : workspaceSync.getWorkspaces().map((ws) => ws.id);
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => reconcileWorkspaceAgents(id)));
  }

  async function reconcileScope(cwdOverride?: string | null): Promise<void> {
    if (disposed) return;
    const workspaces = workspaceSync.getWorkspaces();
    if (workspaces.length === 0) return;
    const targetCwd = cwdOverride !== undefined ? cwdOverride : workspaceSync.getFocusedCwd();
    const targetWs = targetCwd
      ? matchWorkspaceByCwd(workspaces, targetCwd) ?? null
      : workspaces.find((ws) => ws.id === workspaceSync.getFocusedWorkspaceId()) ?? null;
    if (!targetWs) {
      await reconcileAgents(workspaces.map((ws) => ws.id));
      return;
    }
    const scopedIds = targetWs.projectId
      ? workspaces.filter((ws) => ws.projectId === targetWs.projectId || ws.id === targetWs.id).map((ws) => ws.id)
      : [targetWs.id];
    await reconcileAgents(scopedIds);
    if (deps.cliPollEnabled) {
      await syncCliSources();
    }
  }

  function ingestWorktreePs(entries: readonly CliWorktreePsEntry[]): void {
    const alignment = buildWorkspaceAlignment();
    for (const entry of entries) {
      const alignedWsId = alignWorkspaceId(entry.worktreeId, entry.path, alignment);
      const entryPath = (typeof entry.path === 'string' && entry.path.trim() !== '' ? entry.path.trim() : '')
        || extractPathFromCliWorktreeId(entry.worktreeId);
      const canonPath = entryPath ? canonicalizeWorkspacePath(entryPath) : '';
      if (!alignedWsId && !canonPath) continue;
      const pr =
        parseLinkedRef(entry.linkedPR, 'pr')
        ?? parseLinkedRef(entry.linkedGitLabMR, 'mr');
      const issue =
        parseLinkedRef(entry.linkedIssue, 'issue')
        ?? parseLinkedRef(entry.linkedGitLabIssue, 'issue');
      const ticketKey =
        (issue?.number !== undefined ? String(issue.number) : undefined)
        ?? (extractTicketKeyFromWorktree(entry.displayName, entry.branch) || undefined);
      const meta = { pr, issue, ticketKey };
      if (alignedWsId) linkedByWorkspace.set(alignedWsId, meta);
      if (entry.worktreeId && entry.worktreeId !== alignedWsId) {
        linkedByWorkspace.set(entry.worktreeId, meta);
      }
      if (canonPath) linkedByCanonicalPath.set(canonPath, meta);
    }
  }

  async function syncCliSources(): Promise<void> {
    if (disposed) return;
    if (cliSyncInFlight) return cliSyncInFlight;
    const ts = now();
    if (ts - lastCliSyncAt < CLI_SYNC_MIN_INTERVAL_MS) return;
    lastCliSyncAt = ts;

    cliSyncInFlight = (async () => {
      try {
        const [agentsRes, psRes] = await Promise.all([
          listLiveAgentsViaCli({}, deps.cliDeps),
          listWorktreePsViaCli({ limit: 50 }, deps.cliDeps),
        ]);
        if (disposed) return;
        if (psRes.ok) {
          ingestWorktreePs(psRes.worktrees);
        }
        if (agentsRes.ok && chatRegistry) {
          const alignment = buildWorkspaceAlignment();
          const seenThisSync = new Set<string>();
          for (const a of agentsRes.agents) {
            if (a.kind !== 'chat') continue;
            const alignedWsId = alignWorkspaceId(a.worktreeId, undefined, alignment);
            const wtLinked =
              (alignedWsId ? lookupLinkedMeta(alignedWsId, alignment) : undefined)
              ?? (a.worktreeId ? lookupLinkedMeta(a.worktreeId, alignment) : undefined);
            const inferredTicket =
              extractTicketKeyFromChatTitle(a.title)
              ?? wtLinked?.ticketKey;
            const reg = chatRegistry.registerChat({
              orcaSessionId: stripOrcaSessionPrefix(a.orcaSessionId),
              title: a.title,
              agent: a.agent,
              state: a.state,
              workspaceId: alignedWsId,
              workspaceName: a.workspace,
              paneKey: a.paneKey,
              ...(inferredTicket ? { ticketKey: inferredTicket } : {}),
              updatedAt: a.updatedAt,
            });
            seenThisSync.add(reg.chatRef);
            seenAgentListChatRefs.add(reg.chatRef);
          }
          // D2/R5: Chats previously seen as live in `agent list` that are no longer listed fall back to `done`.
          for (const chat of chatRegistry.listAllChats()) {
            if (
              seenAgentListChatRefs.has(chat.chatRef)
              && !seenThisSync.has(chat.chatRef)
              && (chat.state === 'working' || chat.state === 'blocked' || chat.state === 'waiting')
            ) {
              chatRegistry.registerChat({
                orcaSessionId: chat.orcaSessionId,
                state: 'done',
                updatedAt: now(),
              });
            }
          }
        }
      } catch {
        // CLI 第 5 数据源失败时静默保持既有 4 源结果
      } finally {
        cliSyncInFlight = null;
      }
    })();

    return cliSyncInFlight;
  }

  async function syncAndReconcile(): Promise<void> {
    if (disposed) return;
    const workspaces = workspaceSync.getWorkspaces();
    await engine.syncWorkspaces(
      workspaces.map((ws) => ({
        id: ws.id,
        kind: ws.kind,
        name: ws.name,
        projectId: ws.projectId,
        path: ws.path,
        branch: ws.branch,
        hostId: 'local',
      })),
    );
    await reconcileAgents(workspaces.map((ws) => ws.id));
    if (!disposed && deps.notifications) {
      const snap = await getSnapshot().catch(() => null);
      if (snap && !disposed) {
        await evaluateDwellFromSnapshot(snap).catch(() => {});
      }
    }
  }

  async function getSnapshot(cwdOverride?: string | null): Promise<WorkRouteSnapshotData> {
    const cwd = cwdOverride !== undefined ? cwdOverride : workspaceSync.getFocusedCwd();
    const focusedWorkspaceId = cwdOverride === undefined ? workspaceSync.getFocusedWorkspaceId() : null;
    if (!cwd && !focusedWorkspaceId) {
      return {
        ...EMPTY_SNAPSHOT_BASE,
        at: now(),
        tickets: [],
        counts: { ...EMPTY_SNAPSHOT_BASE.counts },
        idleTerminals: [],
      };
    }
    const base = await engine.snapshot({ cwd, focusedWorkspaceId });
    if (!chatRegistry && linkedByWorkspace.size === 0 && linkedByCanonicalPath.size === 0) return base;

    const workspaces = workspaceSync.getWorkspaces();
    const alignment = buildWorkspaceAlignment();
    const activeWs = cwd
      ? matchWorkspaceByCwd(workspaces, cwd)
      : focusedWorkspaceId
        ? workspaces.find((w) => w.id === focusedWorkspaceId)
        : undefined;
    const scopedWorkspaceIds = new Set<string>();
    if (activeWs) {
      scopedWorkspaceIds.add(activeWs.id);
      if (activeWs.projectId) {
        for (const ws of workspaces) {
          if (ws.projectId === activeWs.projectId) scopedWorkspaceIds.add(ws.id);
        }
      }
    }

    const enrichedTickets: WorkRouteSnapshotTicket[] = base.tickets.map((ticket) => {
      const next: WorkRouteSnapshotTicket = { ...ticket };
      // 记录终端可恢复会话（严禁外泄 sessionId；已标不可恢复的墓碑会话绝不复活）
      if (chatRegistry) {
        for (const tid of ticket.terminalIds) {
          const info = terminalSessionInfo.get(tid);
          if (info && !chatRegistry.isSessionUnresumable?.(ticket.ticketKey, info.sessionId)) {
            chatRegistry.recordResumableSession({
              ticketKey: ticket.ticketKey,
              sessionId: info.sessionId,
              agent: info.agent,
              workspaceId: info.workspaceId,
              updatedAt: info.updatedAt,
            });
          }
        }
      }
      // 关联第 5 数据源（Orca 原生 linkedPR / linkedIssue，支持规范化路径跨源对齐）
      for (const wsId of ticket.workspaceIds) {
        const linked = lookupLinkedMeta(wsId, alignment);
        if (!linked) continue;
        if (linked.pr && !next.linkedPR) next.linkedPR = linked.pr;
        if (linked.issue && !next.linkedIssue) next.linkedIssue = linked.issue;
      }
      // 关联活跃或已完结的 Chat 会话（F1 路径对齐 + D2/R5 状态回落）
      const chat = chatRegistry?.resolveChatByTicket(ticket.ticketKey) ?? null;
      const alignedChatWsId = chat ? alignWorkspaceId(chat.workspaceId, undefined, alignment) : '';
      if (chat && (scopedWorkspaceIds.size === 0 || !alignedChatWsId || scopedWorkspaceIds.has(alignedChatWsId))) {
        next.sessionKind = 'chat';
        next.chatRef = chat.chatRef;
        next.chatTitle = chat.title;
        if (alignedChatWsId && !next.workspaceIds.includes(alignedChatWsId)) {
          next.workspaceIds = [...next.workspaceIds, alignedChatWsId];
        }
        if (alignedChatWsId) {
          const chatLinked = lookupLinkedMeta(alignedChatWsId, alignment);
          if (chatLinked?.pr && !next.linkedPR) next.linkedPR = chatLinked.pr;
          if (chatLinked?.issue && !next.linkedIssue) next.linkedIssue = chatLinked.issue;
        }
        if (chat.state === 'working' || chat.state === 'blocked' || chat.state === 'waiting') {
          if (!next.live) {
            next.live = true;
            next.presence = 'live';
            next.state = chat.state;
          }
        } else if (chat.state === 'done' && ticket.terminalIds.length === 0) {
          // D2/R5: Chat 完结后允许状态从 working 回落为 done，不再永停「运行中」
          next.live = false;
          if (next.state === 'working' || next.state === 'blocked' || next.state === 'waiting') {
            next.state = 'done';
          }
        }
        if (!next.sources.includes('orca-chat-cli')) {
          next.sources = [...next.sources, 'orca-chat-cli'];
        }
      } else if (ticket.terminalIds.length > 0 && !next.sessionKind) {
        next.sessionKind = 'terminal';
      }
      // 标记已退出终端是否可恢复（agent.resume）
      if (!next.live && next.sessionKind !== 'chat' && chatRegistry?.getResumableSession(ticket.ticketKey)) {
        next.resumable = true;
      }
      return next;
    });

    // 把尚未出现在账本、但已通过 Chat 标题或 Orca linkedIssue 绑定工单号的活跃 Chat 补进快照
    const seenKeys = new Set(enrichedTickets.map((t) => t.ticketKey.toLowerCase()));
    if (chatRegistry) {
      for (const chat of chatRegistry.listAllChats()) {
        if (!chat.ticketKey) continue;
        const alignedChatWsId = alignWorkspaceId(chat.workspaceId, undefined, alignment);
        if (scopedWorkspaceIds.size > 0 && alignedChatWsId && !scopedWorkspaceIds.has(alignedChatWsId)) continue;
        if (seenKeys.has(chat.ticketKey.toLowerCase())) continue;
        seenKeys.add(chat.ticketKey.toLowerCase());
        const linked = alignedChatWsId ? lookupLinkedMeta(alignedChatWsId, alignment) : undefined;
        enrichedTickets.push({
          ticketKey: chat.ticketKey,
          state: chat.state,
          presence: 'live',
          live: chat.state !== 'done',
          lastActivityAt: chat.updatedAt,
          title: chat.title || `#${chat.ticketKey}`,
          workspaceIds: alignedChatWsId ? [alignedChatWsId] : [],
          terminalIds: [],
          sessionLabels: [chat.title || 'Chat'],
          sources: ['orca-chat-cli'],
          correlated: true,
          sessionKind: 'chat',
          chatRef: chat.chatRef,
          chatTitle: chat.title,
          ...(linked?.pr ? { linkedPR: linked.pr } : {}),
          ...(linked?.issue ? { linkedIssue: linked.issue } : {}),
        });
      }
    }

    // 重算汇总计数（含新增 Chat 行）
    const counts = {
      blocked: 0,
      waiting: 0,
      working: 0,
      done: 0,
      stale: 0,
      activeSessions: 0,
      idleTerminals: base.counts.idleTerminals,
    };
    for (const t of enrichedTickets) {
      counts[t.state] += 1;
      if (t.live) counts.activeSessions += 1;
    }

    return {
      ...base,
      tickets: enrichedTickets,
      counts,
    };
  }

  function handleWorkspaceRemoved(payload: PluginEvents['workspace.removed']): void {
    if (disposed) return;
    const id = (typeof payload?.workspaceListId === 'string' && payload.workspaceListId)
      || (typeof payload?.workspaceId === 'string' && payload.workspaceId)
      || '';
    if (!id) return;
    engine.removeWorkspace(id);
    schedulePush(statusDebounceMs);
  }

  function handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void {
    if (disposed || !payload) return;
    const workspaceId = (typeof payload.workspaceListId === 'string' && payload.workspaceListId)
      || (typeof payload.workspaceId === 'string' && payload.workspaceId)
      || null;
    engine.agentEvent({
      workspaceId,
      workspaceListId: payload.workspaceListId,
      paneKey: payload.paneKey,
      terminalId: payload.terminalId ?? null,
      title: payload.title ?? null,
      state: payload.state,
      receivedAt: payload.receivedAt,
      sessionId: payload.sessionId ?? null,
      mainAgent: payload.mainAgent ?? null,
    });
    if (
      chatRegistry
      && typeof payload.terminalId === 'string' && payload.terminalId
      && typeof payload.sessionId === 'string' && payload.sessionId
      && workspaceId
    ) {
      // R6: agent.status.changed 早于 agents.list 到达时，优先继承已有会话/账本中的真实 agent，仅在完全未知时兜底 'claude'。
      const rawPayloadAgent = (payload as { agent?: unknown }).agent;
      const payloadAgent = typeof rawPayloadAgent === 'string' && rawPayloadAgent.trim() !== ''
        ? rawPayloadAgent.trim()
        : '';
      const fromKnown = knownAgentByTerminal.get(payload.terminalId) ?? '';
      const prev = terminalSessionInfo.get(payload.terminalId);
      let fromEngine = '';
      if (!payloadAgent && !fromKnown && typeof engine.agentsOf === 'function') {
        const rows = engine.agentsOf(workspaceId);
        const matched = rows.find(
          (r) =>
            r
            && (r.terminalId === payload.terminalId || r.sessionId === payload.sessionId)
            && typeof r.agent === 'string'
            && r.agent.trim() !== '',
        );
        if (matched && typeof matched.agent === 'string') {
          fromEngine = matched.agent.trim();
        }
      }
      const fromRegistry =
        (!payloadAgent && !fromKnown && !fromEngine)
          ? (chatRegistry.findResumableSessionBySessionId?.(payload.sessionId)?.agent ?? '')
          : '';
      let fromOtherTerm = '';
      if (!payloadAgent && !fromKnown && !fromEngine && !fromRegistry) {
        for (const info of terminalSessionInfo.values()) {
          if (info.sessionId === payload.sessionId && info.agent) {
            fromOtherTerm = info.agent;
            break;
          }
        }
      }
      const resolvedRealAgent = payloadAgent || fromKnown || fromEngine || fromRegistry || fromOtherTerm;
      if (resolvedRealAgent) {
        knownAgentByTerminal.set(payload.terminalId, resolvedRealAgent);
      }
      terminalSessionInfo.set(payload.terminalId, {
        sessionId: payload.sessionId,
        agent: resolvedRealAgent || prev?.agent || 'claude',
        workspaceId,
        updatedAt: payload.receivedAt || now(),
      });
    }
    schedulePush(statusDebounceMs);
  }

  function handleWorkRouteMutated(info: { cwd: string; tool: string; terminalId?: string; agent?: string }): void {
    if (disposed) return;
    if (typeof info?.terminalId === 'string' && info.terminalId && typeof info.agent === 'string' && info.agent.trim()) {
      knownAgentByTerminal.set(info.terminalId, info.agent.trim());
    }
    schedulePush(statusDebounceMs);
    void refreshStatusBar().catch(() => {});
  }

  function handleToolAfterHook(
    event: PluginHooks['agent.tool.after']['event'],
    next: (event?: PluginHooks['agent.tool.after']['event']) => HookContinue,
  ): HookContinue {
    // 严格遵守 Spec §3.5 / AUD-05 / M7 纯度契约：
    // 同步回调内只做 O(1) 字符串前缀剥离与纯内存入队，严禁任何磁盘、网络、Host RPC、panels.post 或 orca.log！
    if (!disposed && event && typeof event.tool === 'string') {
      const normalized = normalizeHookToolName(event.tool);
      if (normalized.startsWith('deck_')) {
        if (hookQueue.length >= HOOK_QUEUE_MAX) hookQueue.shift();
        hookQueue.push({
          tool: normalized,
          input: event.input,
          output: event.output,
          terminalId: typeof event.terminalId === 'string' && event.terminalId !== '' ? event.terminalId : null,
          workspaceId: typeof event.workspaceId === 'string' && event.workspaceId !== '' ? event.workspaceId : null,
          agent: typeof event.agent === 'string' && event.agent !== '' ? event.agent : null,
          at: now(),
        });
        if (!drainScheduled) {
          drainScheduled = true;
          queueMicrotask(drainHookQueue);
        }
      }
    }
    return next(event);
  }

  async function focusActiveTicket(): Promise<FocusActiveTicketResult> {
    if (disposed) return { focused: false, targetKind: 'none', reason: 'disposed' };
    const focusedWorkspaceId = workspaceSync.getFocusedWorkspaceId();
    const snapshot = await getSnapshot();
    const orchestrationSnap = deps.getOrchestrationSnapshot?.() ?? null;
    const target = pickMostUrgentRuntimeTarget(snapshot, orchestrationSnap, focusedWorkspaceId);
    if (!target) {
      setEnvHint({ zh: '无活跃在办会话', en: 'No active session' });
      await refreshStatusBar().catch(() => {});
      return { focused: false, targetKind: 'none', reason: 'no_active_session' };
    }

    if (target.kind === 'gate') {
      if (target.workspaceId && orca.host.has('workspace.open') && hasCapability(orca, 'workspace:write')) {
        await orca.host.call('workspace.open', { workspaceId: target.workspaceId }).catch(() => {});
      }
      deps.navigationIntent?.dispatch({
        view: 'workroute',
        filter: 'attention',
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        showWorkRouteHint: true,
      });
      const gateLabel = target.ticketKey ? `#${target.ticketKey} ` : '';
      try {
        orca.panels.post('deck.notice', {
          level: 'info',
          message: `已定位待裁决项 ${gateLabel}，请在 WorkRoute 中直接裁决`,
          action: { kind: 'switchTab', tab: 'workroute' },
        });
      } catch {
        // ignore
      }
      return {
        focused: true,
        targetKind: 'gate',
        runId: target.runId,
        gateId: target.gateId,
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
      };
    }

    if (target.kind === 'chat') {
      if (target.workspaceId && orca.host.has('workspace.open') && hasCapability(orca, 'workspace:write')) {
        await orca.host.call('workspace.open', { workspaceId: target.workspaceId }).catch(() => {});
      }
      deps.navigationIntent?.dispatch({
        view: 'workroute',
        ...(target.state !== 'working' ? { filter: 'attention' } : {}),
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        showWorkRouteHint: true,
      });
      const chatLabel = target.chatTitle
        ? `「${target.chatTitle}」`
        : target.ticketKey
          ? `工单 #${target.ticketKey} 的 Chat 会话`
          : '对应 Chat 会话';
      try {
        orca.panels.post('deck.notice', {
          level: 'info',
          message: `已切换到工作区并在 WorkRoute 定位 ${chatLabel}（可直接行内回复或打开 Chat 页签）`,
          action: { kind: 'switchTab', tab: 'workroute' },
        });
      } catch {
        // ignore
      }
      return {
        focused: true,
        targetKind: 'chat',
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        ...(target.runId ? { runId: target.runId } : {}),
      };
    }

    // target.kind === 'terminal'
    const terminalId = target.terminalId;
    if (
      !orca.host.has('terminal.focus')
      || (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('workspace:write'))
    ) {
      setEnvHint({ zh: '当前不支持切焦', en: 'Focus unavailable' });
      await refreshStatusBar().catch(() => {});
      return {
        focused: false,
        targetKind: 'terminal',
        terminalId,
        ticketKey: target.ticketKey,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        reason: 'unavailable',
      };
    }
    try {
      const res = await orca.host.call('terminal.focus', { terminalId });
      if (res?.focused === true) {
        return {
          focused: true,
          targetKind: 'terminal',
          terminalId,
          ticketKey: target.ticketKey,
          ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        };
      }
      setEnvHint({ zh: '焦点未切换', en: 'Focus preempted' });
      await refreshStatusBar().catch(() => {});
      return {
        focused: false,
        targetKind: 'terminal',
        terminalId,
        ticketKey: target.ticketKey,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        reason: 'preempted',
      };
    } catch (err) {
      const code = hostErrorCode(err);
      if (code === 'action_failed') {
        // 终端已退出：立即摘除存活态并广播降级（Spec §4.7 / §6.4 / §7.1）。
        engine.markTerminalExited(terminalId, now());
        void emitSnapshot().catch(() => {});
        setEnvHint({ zh: '终端已退出', en: 'Terminal exited' });
      } else if (code === 'unavailable') {
        setEnvHint({ zh: '当前不支持切焦', en: 'Focus unavailable' });
      } else {
        setEnvHint({ zh: '切焦失败', en: 'Focus failed' });
      }
      await refreshStatusBar().catch(() => {});
      return {
        focused: false,
        targetKind: 'terminal',
        terminalId,
        ticketKey: target.ticketKey,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        reason: code ?? 'failed',
      };
    }
  }

  async function emitAndReturnSnapshot(cwd?: string | null): Promise<WorkRouteSnapshotData> {
    const snapshot = await getSnapshot(cwd);
    if (!disposed) {
      try {
        orca.panels.post('deck.workroute.changed', snapshot);
      } catch {
        // 面板推送失败不影响调用方回执
      }
      await refreshStatusBar().catch(() => {});
    }
    return snapshot;
  }

  async function focusTerminal(req: WorkRouteFocusRequest): Promise<WorkRouteFocusResult> {
    const terminalId = typeof req?.terminalId === 'string' ? req.terminalId.trim() : '';
    if (!terminalId) {
      return { ok: false, focused: false, terminalId: '', status: 'failed', message: 'terminalId is required' };
    }
    if (!orca.host.has('terminal.focus') || !hasCapability(orca, 'workspace:write')) {
      return {
        ok: false,
        focused: false,
        terminalId,
        status: 'unavailable',
        message: '仅桌面端支持切焦（terminal.focus 不可用）',
      };
    }
    try {
      const res = await orca.host.call('terminal.focus', { terminalId });
      if (res?.focused === true) {
        return { ok: true, focused: true, terminalId, status: 'focused' };
      }
      return {
        ok: true,
        focused: false,
        terminalId,
        status: 'preempted',
        message: '焦点被其他操作接管',
      };
    } catch (err) {
      const code = hostErrorCode(err);
      if (code === 'action_failed') {
        // Spec §4.7 / §6.4：terminal_exited / terminal_not_found 立即摘除存活态并降级为 exited。
        engine.markTerminalExited(terminalId, now());
        const snapshot = await emitAndReturnSnapshot();
        return {
          ok: false,
          focused: false,
          terminalId,
          status: 'exited',
          message: '终端已退出，已切换为已退出状态',
          snapshot,
        };
      }
      if (code === 'unavailable') {
        return {
          ok: false,
          focused: false,
          terminalId,
          status: 'unavailable',
          message: '仅桌面端支持切焦',
        };
      }
      return {
        ok: false,
        focused: false,
        terminalId,
        status: 'failed',
        message: hostErrorMessage(err),
      };
    }
  }

  async function resolveWorkspacePresence(workspaceId: string): Promise<'present' | 'missing' | 'unknown'> {
    if (!orca.host.has('workspace.list') || !hasCapability(orca, 'workspace:read')) return 'unknown';
    try {
      const res = await orca.host.call('workspace.list');
      const rows = Array.isArray(res?.workspaces) ? res.workspaces : [];
      if (rows.some((row) => row && typeof row.id === 'string' && row.id === workspaceId)) return 'present';
      // 列表被截断时无法确认已删除；非截断列表缺席即确认工作树已移除。
      return res?.truncated === true ? 'unknown' : 'missing';
    } catch {
      return 'unknown';
    }
  }

  async function reopenTicket(
    req: WorkRouteReopenRequest,
    opts?: { defaultAgent?: string; autoFocus?: boolean },
  ): Promise<WorkRouteReopenResult> {
    const action = req?.action;
    const ticketKey = typeof req?.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : '';
    if (!ticketKey || (action !== 'openWorkspace' && action !== 'newSession')) {
      return {
        ok: false,
        action: action === 'newSession' ? 'newSession' : 'openWorkspace',
        ticketKey,
        status: 'failed',
        message: 'invalid reopen request',
      };
    }
    let workspaceId = typeof req.workspaceId === 'string' && req.workspaceId.trim() !== '' ? req.workspaceId.trim() : '';
    if (!workspaceId) {
      const snap = await getSnapshot(req.cwd);
      const row = snap.tickets.find((t) => t.ticketKey === ticketKey);
      workspaceId = row?.workspaceIds[0] ?? workspaceSync.getFocusedWorkspaceId() ?? '';
    }
    if (!workspaceId) {
      return {
        ok: false,
        action,
        ticketKey,
        status: 'failed',
        message: '未找到对应的 Orca 工作区',
      };
    }

    const presence = await resolveWorkspacePresence(workspaceId);
    if (presence === 'missing') {
      engine.removeWorkspace(workspaceId);
      const snapshot = await emitAndReturnSnapshot(req.cwd);
      return {
        ok: false,
        action,
        ticketKey,
        workspaceId,
        status: 'worktree-deleted',
        message: '工作区已从 Orca 中移除',
        snapshot,
      };
    }

    if (action === 'openWorkspace') {
      if (!orca.host.has('workspace.open') || !hasCapability(orca, 'workspace:write')) {
        return {
          ok: false,
          action,
          ticketKey,
          workspaceId,
          status: 'unavailable',
          message: '当前宿主不支持打开工作区（workspace.open 不可用）',
        };
      }
      try {
        await orca.host.call('workspace.open', { workspaceId });
        return { ok: true, action, ticketKey, workspaceId, status: 'opened' };
      } catch (err) {
        const code = hostErrorCode(err);
        if (code === 'action_failed') {
          const checkAgain = await resolveWorkspacePresence(workspaceId);
          if (checkAgain === 'missing' || /not[_\s-]?found|missing|removed/i.test(hostErrorMessage(err))) {
            engine.removeWorkspace(workspaceId);
            const snapshot = await emitAndReturnSnapshot(req.cwd);
            return {
              ok: false,
              action,
              ticketKey,
              workspaceId,
              status: 'worktree-deleted',
              message: '工作区已删除',
              snapshot,
            };
          }
        }
        if (code === 'unavailable') {
          return {
            ok: false,
            action,
            ticketKey,
            workspaceId,
            status: 'unavailable',
            message: '仅桌面端支持切换工作区',
          };
        }
        return { ok: false, action, ticketKey, workspaceId, status: 'failed', message: hostErrorMessage(err) };
      }
    }

    // action === 'newSession': T1 agent.launch + optional terminal.focus (Spec §6.4; session resume withdrawn in v0.2).
    if (!orca.host.has('agent.launch') || !hasCapability(orca, 'agent:launch')) {
      return {
        ok: false,
        action,
        ticketKey,
        workspaceId,
        status: 'unavailable',
        message: '当前宿主不支持启动新会话（agent.launch 不可用）',
      };
    }
    const agent = (typeof req.agent === 'string' && req.agent.trim() !== '' ? req.agent.trim() : opts?.defaultAgent) || 'claude';
    const prompt = typeof req.prompt === 'string' && req.prompt.trim() !== ''
      ? req.prompt.trim()
      : buildTicketReopenPrompt(ticketKey, req.title);
    try {
      const launched = await orca.host.call('agent.launch', { workspaceId, agent, prompt });
      const terminalId = typeof launched?.terminalId === 'string' && launched.terminalId !== '' ? launched.terminalId : undefined;
      if (terminalId) {
        knownAgentByTerminal.set(terminalId, agent);
        engine.bind({
          ticketKey,
          terminalId,
          workspaceId,
          agent,
          title: req.title ?? null,
          source: 'runtime-bind',
          at: now(),
        });
        await engine.flushBindings().catch(() => {});
      }
      let focused = false;
      const autoFocus = opts?.autoFocus !== false;
      if (terminalId && autoFocus && orca.host.has('terminal.focus') && hasCapability(orca, 'workspace:write')) {
        try {
          const focusRes = await orca.host.call('terminal.focus', { terminalId });
          focused = focusRes?.focused === true;
        } catch {
          focused = false;
        }
      }
      const snapshot = await emitAndReturnSnapshot(req.cwd);
      return {
        ok: true,
        action,
        ticketKey,
        workspaceId,
        terminalId,
        focused,
        status: 'launched',
        snapshot,
      };
    } catch (err) {
      const code = hostErrorCode(err);
      if (code === 'unavailable') {
        return {
          ok: false,
          action,
          ticketKey,
          workspaceId,
          status: 'unavailable',
          message: '当前宿主不支持启动智能体会话',
        };
      }
      return { ok: false, action, ticketKey, workspaceId, status: 'failed', message: hostErrorMessage(err) };
    }
  }

  /**
   * v0.3 M4：通过既有 `agent:launch` 权限调用 Host API `agent.resume` 恢复已退出的终端会话并自动切焦。
   * 原始 `sessionId` 仅由 Worker 内部 `chatRegistry` 查表，绝不从面板入参接收也不外泄。
   */
  async function resumeTicket(
    req: WorkRouteResumeRequest,
    opts?: { autoFocus?: boolean },
  ): Promise<WorkRouteResumeResult> {
    const ticketKey = typeof req?.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : '';
    if (!ticketKey) {
      return { ok: false, ticketKey: '', status: 'failed', message: 'ticketKey is required' };
    }
    if (!orca.host.has('agent.resume') || !hasCapability(orca, 'agent:launch')) {
      const existing = chatRegistry?.getResumableSession(ticketKey) ?? null;
      if (existing) {
        chatRegistry?.markSessionUnresumable(ticketKey, existing.sessionId);
        purgeTerminalSessionBySessionId(existing.sessionId);
      }
      const snapshot = existing ? await emitAndReturnSnapshot(req.cwd) : undefined;
      return {
        ok: false,
        ticketKey,
        status: 'unavailable',
        message: '当前宿主不支持恢复会话（agent.resume 不可用），请改用「在同工作区新开会话」或「打开工作区」',
        ...(snapshot ? { snapshot } : {}),
      };
    }

    const record = chatRegistry?.getResumableSession(ticketKey) ?? null;
    if (!record) {
      return {
        ok: false,
        ticketKey,
        status: 'unresumable',
        message: '该工单没有可恢复的本机会话记录，请改用「在同工作区新开会话」或「打开工作区」',
      };
    }

    const targetWorkspaceId = (typeof req.workspaceId === 'string' && req.workspaceId.trim()) || record.workspaceId;
    try {
      const res = await orca.host.call('agent.resume', {
        workspaceId: targetWorkspaceId,
        agent: record.agent as Parameters<OrcaWorkerApi['host']['call']>[1] extends never ? never : never,
        sessionId: record.sessionId,
      } as never) as { terminalId?: string; started?: boolean };
      const terminalId = typeof res?.terminalId === 'string' && res.terminalId !== '' ? res.terminalId : undefined;
      if (terminalId) {
        knownAgentByTerminal.set(terminalId, record.agent);
        terminalSessionInfo.set(terminalId, {
          sessionId: record.sessionId,
          agent: record.agent,
          workspaceId: targetWorkspaceId,
          updatedAt: now(),
        });
        engine.bind({
          ticketKey,
          terminalId,
          workspaceId: targetWorkspaceId,
          agent: record.agent,
          title: null,
          source: 'runtime-bind',
          at: now(),
        });
        await engine.flushBindings().catch(() => {});
      }
      // R4: 恢复成功后立即触发 reconcileAgents 并确保新 terminalId 即时进入存活态。
      await reconcileAgents([targetWorkspaceId]).catch(() => {});
      if (terminalId) {
        const liveAgents = typeof engine.agentsOf === 'function' ? engine.agentsOf(targetWorkspaceId) : [];
        const alreadyObserved = Array.isArray(liveAgents)
          && liveAgents.some((a) => a && a.terminalId === terminalId);
        if (!alreadyObserved) {
          engine.agentEvent({
            workspaceId: targetWorkspaceId,
            terminalId,
            state: 'working',
            receivedAt: now(),
            sessionId: record.sessionId,
          }, now());
        }
      }
      let focused = false;
      if (terminalId && opts?.autoFocus !== false && orca.host.has('terminal.focus') && hasCapability(orca, 'workspace:write')) {
        try {
          const f = await orca.host.call('terminal.focus', { terminalId });
          focused = f?.focused === true;
        } catch {
          focused = false;
        }
      }
      const snapshot = await emitAndReturnSnapshot(req.cwd);
      return {
        ok: true,
        ticketKey,
        status: res?.started === false ? 'already_running' : 'resumed',
        ...(terminalId ? { terminalId } : {}),
        workspaceId: targetWorkspaceId,
        focused,
        snapshot,
      };
    } catch (err) {
      const code = hostErrorCode(err);
      const rawMsg = hostErrorMessage(err);
      const safeMsg = sanitizeResumeMessage(rawMsg, record.sessionId);
      if (code === 'unavailable') {
        chatRegistry?.markSessionUnresumable(ticketKey, record.sessionId);
        purgeTerminalSessionBySessionId(record.sessionId);
        const snapshot = await emitAndReturnSnapshot(req.cwd);
        return {
          ok: false,
          ticketKey,
          status: 'unavailable',
          workspaceId: targetWorkspaceId,
          message: '当前宿主不支持恢复会话，请改用「在同工作区新开会话」或「打开工作区」',
          snapshot,
        };
      }
      // R1: session_not_found / 转录已清理 → 标不可恢复墓碑并同步清除 terminalSessionInfo，确保绝不复活
      if (/not[_\s-]?found|expired|missing|cannot resume|unresumable/i.test(rawMsg) || code === 'action_failed') {
        chatRegistry?.markSessionUnresumable(ticketKey, record.sessionId);
        purgeTerminalSessionBySessionId(record.sessionId);
        const snapshot = await emitAndReturnSnapshot(req.cwd);
        return {
          ok: false,
          ticketKey,
          status: 'unresumable',
          workspaceId: targetWorkspaceId,
          message: `原会话已不可恢复（${safeMsg}），请改用「在同工作区新开会话」或「打开工作区」`,
          snapshot,
        };
      }
      return { ok: false, ticketKey, status: 'failed', workspaceId: targetWorkspaceId, message: safeMsg };
    }
  }

  async function dismissTicket(rawTicketKey: string, cwd?: string): Promise<WorkRouteDismissResult> {
    const ticketKey = typeof rawTicketKey === 'string' ? rawTicketKey.trim().replace(/^#/, '') : '';
    if (!ticketKey) {
      return { ok: false, ticketKey: '', dismissed: false, message: 'ticketKey is required' };
    }
    const targetCwd = cwd ?? workspaceSync.getFocusedCwd();
    const focusedWorkspaceId = cwd === undefined ? workspaceSync.getFocusedWorkspaceId() : null;
    const res = await engine.dismiss({ cwd: targetCwd, focusedWorkspaceId, ticketKey });
    if (!res.ok) {
      return { ok: false, ticketKey: res.ticketKey || ticketKey, dismissed: false, message: res.reason ?? 'dismiss failed' };
    }
    const snapshot = await emitAndReturnSnapshot(cwd);
    return { ok: true, ticketKey: res.ticketKey, dismissed: res.dismissed, snapshot };
  }

  async function releaseTicket(rawTicketKey: string, cwd?: string): Promise<WorkRouteReleaseResult> {
    const ticketKey = typeof rawTicketKey === 'string' ? rawTicketKey.trim().replace(/^#/, '') : '';
    if (!ticketKey) {
      return { ok: false, ticketKey: '', released: false, message: 'ticketKey is required' };
    }
    const targetCwd = cwd ?? workspaceSync.getFocusedCwd();
    const focusedWorkspaceId = cwd === undefined ? workspaceSync.getFocusedWorkspaceId() : null;
    const res = await engine.releaseTicket({ cwd: targetCwd, focusedWorkspaceId, ticketKey });
    if (!res.ok) {
      return { ok: false, ticketKey: res.ticketKey || ticketKey, released: false, message: res.reason ?? 'release failed' };
    }
    if (res.blocked === 'has-work') {
      return {
        ok: true,
        ticketKey: res.ticketKey,
        released: false,
        blocked: 'has-work',
        message: '该工单已有实际改动记录，不能作为误报释放',
      };
    }
    const snapshot = res.released ? await emitAndReturnSnapshot(cwd) : await getSnapshot(cwd);
    return { ok: true, ticketKey: res.ticketKey, released: res.released, snapshot };
  }

  return {
    syncAndReconcile,
    reconcileAgents,
    reconcileScope,
    handleWorkspaceRemoved,
    handleAgentStatusChanged,
    handleWorkRouteMutated,
    handleToolAfterHook,
    getSnapshot,
    getTicketLiveBinding: (workspaceId, ticketKey) => engine.getTicketLiveBinding(workspaceId, ticketKey),
    listIdleAgentTerminals: (workspaceId) => engine.listIdleAgentTerminals(workspaceId),
    focusActiveTicket,
    focusTerminal,
    reopenTicket,
    resumeTicket,
    syncCliSources,
    refreshDwellNotifications,
    hasActiveDwellTimer: () => dwellTimer !== undefined,
    dismissTicket,
    releaseTicket,
    dispose(): void {
      disposed = true;
      clearPushTimer();
      clearDwellTimer();
      dwellEpisodes.clear();
      hasObservedDwellBaseline = false;
      hookQueue.length = 0;
      linkedByWorkspace.clear();
      linkedByCanonicalPath.clear();
      terminalSessionInfo.clear();
      knownAgentByTerminal.clear();
      seenAgentListChatRefs.clear();
    },
  };
}
