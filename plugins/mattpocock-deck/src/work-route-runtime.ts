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
import type { HookContinue, OrcaWorkerApi, PluginEvents, PluginHooks } from 'orca/worker';
import type { DeckWorkRouteEngine } from './core-facade.ts';
import type {
  TicketLiveBinding,
  WorkRouteDismissResult,
  WorkRouteFocusRequest,
  WorkRouteFocusResult,
  WorkRouteIdleTerminal,
  WorkRouteReleaseResult,
  WorkRouteReopenRequest,
  WorkRouteReopenResult,
  WorkRouteSnapshotData,
} from './orca-types.ts';
import { pickMostUrgentTicket } from './status-bar.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';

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
}

export interface FocusActiveTicketResult {
  focused: boolean;
  terminalId?: string;
  ticketKey?: string;
  reason?: string;
}

export interface WorkRouteRuntime {
  syncAndReconcile(): Promise<void>;
  reconcileAgents(workspaceIds?: readonly string[]): Promise<void>;
  reconcileScope(cwdOverride?: string | null): Promise<void>;
  handleWorkspaceRemoved(payload: PluginEvents['workspace.removed']): void;
  handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void;
  handleWorkRouteMutated(info: { cwd: string; tool: string }): void;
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

export function createWorkRouteRuntime(deps: WorkRouteRuntimeDeps): WorkRouteRuntime {
  const { orca, engine, workspaceSync, refreshStatusBar, setEnvHint } = deps;
  const now = deps.now ?? (() => Date.now());
  const statusDebounceMs = deps.statusDebounceMs ?? WORK_ROUTE_STATUS_DEBOUNCE_MS;
  const hookDebounceMs = deps.hookDebounceMs ?? WORK_ROUTE_HOOK_DEBOUNCE_MS;

  const hookQueue: QueuedHookItem[] = [];
  let drainScheduled = false;
  let pushTimer: NodeJS.Timeout | undefined;
  let pushDueAt = 0;
  let disposed = false;

  function clearPushTimer(): void {
    if (pushTimer !== undefined) {
      clearTimeout(pushTimer);
      pushTimer = undefined;
      pushDueAt = 0;
    }
  }

  async function emitSnapshot(): Promise<void> {
    if (disposed) return;
    try {
      const snapshot = await getSnapshot();
      if (disposed) return;
      orca.panels.post('deck.workroute.changed', snapshot);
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
      ? workspaces.find((ws) => ws.path === targetCwd) ?? null
      : workspaces.find((ws) => ws.id === workspaceSync.getFocusedWorkspaceId()) ?? null;
    if (!targetWs) {
      await reconcileAgents(workspaces.map((ws) => ws.id));
      return;
    }
    const scopedIds = targetWs.projectId
      ? workspaces.filter((ws) => ws.projectId === targetWs.projectId || ws.id === targetWs.id).map((ws) => ws.id)
      : [targetWs.id];
    await reconcileAgents(scopedIds);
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
    return engine.snapshot({ cwd, focusedWorkspaceId });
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
    schedulePush(statusDebounceMs);
  }

  function handleWorkRouteMutated(_info: { cwd: string; tool: string }): void {
    if (disposed) return;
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
    if (disposed) return { focused: false, reason: 'disposed' };
    const focusedWorkspaceId = workspaceSync.getFocusedWorkspaceId();
    const snapshot = await getSnapshot();
    const target = pickMostUrgentTicket(snapshot.tickets, focusedWorkspaceId, { requireTerminal: true });
    if (!target || target.terminalIds.length === 0) {
      setEnvHint({ zh: '无存活终端', en: 'No live terminal' });
      await refreshStatusBar().catch(() => {});
      return { focused: false, reason: 'no_live_terminal' };
    }
    const terminalId = target.terminalIds[0];
    if (
      !orca.host.has('terminal.focus')
      || (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('workspace:write'))
    ) {
      setEnvHint({ zh: '当前不支持切焦', en: 'Focus unavailable' });
      await refreshStatusBar().catch(() => {});
      return { focused: false, terminalId, ticketKey: target.ticketKey, reason: 'unavailable' };
    }
    try {
      const res = await orca.host.call('terminal.focus', { terminalId });
      if (res?.focused === true) {
        return { focused: true, terminalId, ticketKey: target.ticketKey };
      }
      setEnvHint({ zh: '焦点未切换', en: 'Focus preempted' });
      await refreshStatusBar().catch(() => {});
      return { focused: false, terminalId, ticketKey: target.ticketKey, reason: 'preempted' };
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
      return { focused: false, terminalId, ticketKey: target.ticketKey, reason: code ?? 'failed' };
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
    dismissTicket,
    releaseTicket,
    dispose(): void {
      disposed = true;
      clearPushTimer();
      hookQueue.length = 0;
    },
  };
}
