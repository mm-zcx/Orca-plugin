import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import { atomicWriteText } from './atomic-fs.ts';
import type { ChatRegistry } from './chat-registry.ts';
import {
  checkCliTextGuard,
  launchAgentViaCli,
  renameChatTabViaCli,
  sendChatMessageViaCli,
  sendTerminalPromptViaCli,
} from './orca-cli.ts';
import type { SendTerminalPromptDeps } from './orca-cli.ts';
import { createTicketWorktree, inspectProjectWorktrees, isGitWorktreeWorkspace } from './worktree.ts';
import type {
  ChatSendRequest,
  ChatSendResult,
  ConfirmRequiredReason,
  DeliverFocusResult,
  DeliverMode,
  DeliverSendRequest,
  DeliverSendResult,
  DeliverStrategy,
  DeliverTargetsData,
  DeliveryModeSetting,
  EffortLevel,
  FocusOutcome,
  LaunchSurfaceSetting,
  LocalOrcaWorkspace,
  TicketLiveBinding,
  WorkRouteIdleTerminal,
  WorkspaceDispatchOverride,
} from './orca-types.ts';

export type DeliveryHost = Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] };

export const SEND_TEXT_SAFE_MAX_LENGTH = 2_048;
export const PROMPT_HOST_CAP = 4_096;
export const PROMPTS_SUBDIR = 'prompts';
export const PROMPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DISPATCH_OVERRIDE_PREF_PREFIX = 'matt-deck:dispatch:ws:';
export const T1_VERIFY_INTERVAL_MS = 2_000;
export const T1_VERIFY_MAX_MS = 8_000;

const NEWLINE_RE = /[\r\n]/;
const PLACEHOLDER_BRACKET_RE = /【[^【】\n]*】/;
const PLACEHOLDER_FILL_RE = /\[在此填写/;
const TRAILING_COLON_RE = /[：:]\s*$/;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/** Spec §4.1 提示词分类器输出。 */
export interface PromptClassification {
  singleLine: boolean;
  length: number;
  hasPlaceholder: boolean;
  needsInput: boolean;
  hasControlChars: boolean;
  overHostCap: boolean;
  safeForSendText: boolean;
}

/** 纯函数提示词分类器（Spec §4.1，杀死 M1 / M2）。 */
export function classifyPrompt(text: string): PromptClassification {
  const value = typeof text === 'string' ? text : '';
  const singleLine = !NEWLINE_RE.test(value);
  const length = value.length;
  const hasPlaceholder = PLACEHOLDER_BRACKET_RE.test(value) || PLACEHOLDER_FILL_RE.test(value);
  const needsInput = hasPlaceholder || TRAILING_COLON_RE.test(value.trimEnd());
  const hasControlChars = CONTROL_CHAR_RE.test(value);
  const overHostCap = length > PROMPT_HOST_CAP;
  const safeForSendText = singleLine && length <= SEND_TEXT_SAFE_MAX_LENGTH && !hasControlChars && !hasPlaceholder;
  return {
    singleLine,
    length,
    hasPlaceholder,
    needsInput,
    hasControlChars,
    overHostCap,
    safeForSendText,
  };
}

/** 与 `packages/mattpocock-deck/src/shared/workspaceKey.ts` 的 `keyOf` 同口径规范化，保证偏好键哈希一致。 */
function canonicalWorkspaceKeyForPref(raw: unknown, platform: string = process.platform): string {
  if (raw == null) return '';
  let s = String(raw).trim();
  if (!s) return '';
  const isWin = platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(s) || s.includes('\\');
  if (isWin) {
    s = s.replace(/\\/g, '/');
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/');
    } else {
      s = s.replace(/\/+/g, '/');
    }
    s = s.toLowerCase();
    const keep = /^[a-z]:\/$/.test(s) || s === '/';
    if (!keep) {
      while (s.length > 1 && s.endsWith('/')) {
        if (s === '//') break;
        s = s.slice(0, -1);
      }
    }
    return s;
  }
  s = s.replace(/\/+/g, '/');
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (s.startsWith('//')) {
    s = '/' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/');
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  }
  return s;
}

/** 计算单工作区派发覆写偏好键 `matt-deck:dispatch:ws:<wsHash16>`（Spec §8.1）。 */
export function dispatchOverridePrefKeyForPath(workspacePath: unknown, platform: string = process.platform): string {
  const key = canonicalWorkspaceKeyForPref(workspacePath, platform);
  if (!key) return '';
  const hash16 = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16);
  return `${DISPATCH_OVERRIDE_PREF_PREFIX}${hash16}`;
}

/** 解析单工作区派发覆写 JSON 字符串或对象。 */
export function parseWorkspaceDispatchOverride(raw: unknown): WorkspaceDispatchOverride | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const workspacePath = typeof rec.workspacePath === 'string' ? rec.workspacePath.trim() : '';
  if (!workspacePath) return null;
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt >= 0
    ? Math.floor(rec.updatedAt)
    : 0;
  const out: WorkspaceDispatchOverride = { workspacePath, updatedAt };
  if (rec.defaultMode === 'auto' || rec.defaultMode === 'new-terminal' || rec.defaultMode === 'ticket-worktree') {
    out.defaultMode = rec.defaultMode;
  }
  if (typeof rec.agent === 'string' && rec.agent.trim() !== '') out.agent = rec.agent.trim();
  if (typeof rec.autoFocus === 'boolean') out.autoFocus = rec.autoFocus;
  if (typeof rec.baseBranch === 'string' && rec.baseBranch.trim() !== '') out.baseBranch = rec.baseBranch.trim();
  if (rec.launchSurface === 'auto' || rec.launchSurface === 'chat' || rec.launchSurface === 'terminal') {
    out.launchSurface = rec.launchSurface;
  }
  if (typeof rec.model === 'string' && rec.model.trim() !== '') out.model = rec.model.trim();
  if (
    rec.effort === ''
    || rec.effort === 'low'
    || rec.effort === 'medium'
    || rec.effort === 'high'
    || rec.effort === 'xhigh'
    || rec.effort === 'max'
  ) {
    out.effort = rec.effort;
  }
  return out;
}

export function readWorkspaceDispatchOverride(
  prefs: Readonly<Record<string, string>> | null | undefined,
  workspacePath: string | null | undefined,
): WorkspaceDispatchOverride | null {
  if (!prefs || !workspacePath) return null;
  const key = dispatchOverridePrefKeyForPath(workspacePath);
  if (!key) return null;
  return parseWorkspaceDispatchOverride(prefs[key]);
}

export interface OverflowPromptFile {
  readonly filePath: string;
  readonly guidance: string;
}

/** Spec §4.2：本地超 4,096 字提示词原子落盘 `<dataDir>/prompts/<ts>-<rand8>.md`（`0o600`）并产出短指引。 */
export async function writeOverflowPrompt(dataDir: string, text: string, now: number = Date.now()): Promise<OverflowPromptFile> {
  const dir = path.join(dataDir, PROMPTS_SUBDIR);
  const rand8 = crypto.randomBytes(4).toString('hex');
  const filePath = path.join(dir, `${Math.floor(now)}-${rand8}.md`);
  await atomicWriteText(filePath, text, { dirMode: 0o700, fileMode: 0o600 });
  const guidance = `请先完整阅读 ${filePath} 中的任务说明，并严格按其中要求执行。`;
  return { filePath, guidance };
}

/** Spec §4.2 / §8.1：Worker 启动时清理 `<dataDir>/prompts/` 下超过 7 天的过期提示词文件。 */
export async function cleanupOldPromptFiles(
  dataDir: string,
  now: number = Date.now(),
  maxAgeMs: number = PROMPT_MAX_AGE_MS,
): Promise<number> {
  const dir = path.join(dataDir, PROMPTS_SUBDIR);
  let entries: Array<{ name: string; isFile(): boolean }>;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = now - Math.max(0, maxAgeMs);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const filePath = path.join(dir, entry.name);
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs < cutoff) {
        await fs.unlink(filePath);
        removed += 1;
      }
    } catch {
      // 文件可能已被并发移除
    }
  }
  return removed;
}

export interface DispatchLedgerRecordInput {
  cwd: string;
  workspaceId: string;
  terminalId: string;
  ticketKey?: string;
  agent?: string;
  title?: string;
  transport: 'T1' | 'T2' | 'T3a' | 'T3b' | 'T3c';
  action?: 'dispatch' | 'worktree';
}

export interface DeliveryTracker {
  getLastTerminal(workspaceId: string): string | null;
  recordTerminal(workspaceId: string, terminalId: string): void;
  scheduleT1Verify(params: {
    orca: DeliveryHost;
    workspaceId: string;
    terminalId: string;
    onUnconfirmed?: (info: { workspaceId: string; terminalId: string }) => void;
    intervalMs?: number;
    maxMs?: number;
  }): void;
  dispose(): void;
}

export function createDeliveryTracker(): DeliveryTracker {
  const lastTerminalByWorkspace = new Map<string, string>();
  const timers = new Set<NodeJS.Timeout>();
  let disposed = false;

  return {
    getLastTerminal(workspaceId: string): string | null {
      return lastTerminalByWorkspace.get(workspaceId) ?? null;
    },
    recordTerminal(workspaceId: string, terminalId: string): void {
      if (workspaceId && terminalId) lastTerminalByWorkspace.set(workspaceId, terminalId);
    },
    scheduleT1Verify(params): void {
      if (disposed) return;
      const { orca, workspaceId, terminalId, onUnconfirmed } = params;
      if (
        !orca.host.has('agents.list')
        || (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('agent:read'))
      ) {
        return;
      }
      const intervalMs = Math.max(10, params.intervalMs ?? T1_VERIFY_INTERVAL_MS);
      const maxMs = Math.max(intervalMs, params.maxMs ?? T1_VERIFY_MAX_MS);
      const startedAt = Date.now();
      let timer: NodeJS.Timeout | undefined;

      const clear = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timers.delete(timer);
          timer = undefined;
        }
      };

      const poll = async (): Promise<void> => {
        if (disposed) {
          clear();
          return;
        }
        try {
          const res = await orca.host.call('agents.list', { workspaceId });
          if (disposed) return;
          const agents = Array.isArray(res?.agents) ? res.agents : [];
          const hit = agents.find((a) => a && a.terminalId === terminalId);
          if (hit && (hit.state === 'working' || hit.state === 'waiting')) {
            clear();
            return;
          }
        } catch {
          // 忽略偶发探测失败，直到超时
        }
        if (disposed) return;
        if (Date.now() - startedAt >= maxMs) {
          clear();
          onUnconfirmed?.({ workspaceId, terminalId });
          return;
        }
        timer = setTimeout(() => {
          if (timer !== undefined) timers.delete(timer);
          void poll();
        }, intervalMs);
        timer.unref?.();
        timers.add(timer);
      };

      timer = setTimeout(() => {
        if (timer !== undefined) timers.delete(timer);
        void poll();
      }, intervalMs);
      timer.unref?.();
      timers.add(timer);
    },
    dispose(): void {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

export interface DeliveryOptions {
  workspaces: LocalOrcaWorkspace[];
  defaultAgent: string;
  defaultMode: DeliverMode;
  /** 迁移后的设置值；省略时由 `defaultMode` 反推（`type` → `auto`，其余 → `new-terminal`）。 */
  deliveryMode?: DeliveryModeSetting;
  defaultAutoEnter: boolean;
  /** 全局自动切焦设置（Spec §3.7 / §4.4 Step 4，默认 `true`）。 */
  dispatchAutoFocus?: boolean;
  /** v0.3 启动形态（`auto` / `chat` / `terminal`，默认 `auto`）。 */
  launchSurface?: LaunchSurfaceSetting;
  /** v0.3 默认模型与思考强度。 */
  defaultModel?: string;
  defaultEffort?: EffortLevel;
  /** v0.3 桌面通知开关。 */
  notificationsEnabled?: boolean;
  /** v0.3 是否允许本机走 `orca agent launch` / `orca worktree create` CLI 通道（测试沙箱可关闭以避免惊动真机 Orca）。 */
  enableCliLaunch?: boolean;
  /** v0.3 Worker 私有 Chat 会话注册表（守卫 M13，不外泄原始 `orcaSessionId`）。 */
  chatRegistry?: ChatRegistry;
  /** 当前宿主聚焦的工作区 ID（T3a 仅限当前聚焦工作区）。 */
  focusedWorkspaceId?: string | null;
  /** 插件私有数据目录（用于 >4,096 字本地落盘 `<dataDir>/prompts/`）。 */
  dataDir?: string;
  /** 共享偏好快照（用于解析单工作区覆写 `matt-deck:dispatch:ws:<wsHash16>`）。 */
  prefs?: Readonly<Record<string, string>>;
  /** 显式注入的工作区覆写（优先于 `prefs`）。 */
  workspaceOverride?: WorkspaceDispatchOverride | null;
  /** WorkRoute 实时查询：某票存活绑定终端（DTR Step 1）。 */
  getTicketLiveBinding?: (workspaceId: string | null, ticketKey: string) => Promise<TicketLiveBinding | null>;
  /** WorkRoute 实时查询：工作区空闲智能体终端（DTR Step 2）。 */
  listIdleAgentTerminals?: (workspaceId: string | null) => WorkRouteIdleTerminal[];
  /** Step 5：派发成功后记入 WorkRoute 账本（`kind: 'dispatch'` / `source: 'deck-dispatch'`）。 */
  recordDispatch?: (input: DispatchLedgerRecordInput) => Promise<void>;
  /** `terminal.focus` 遇 `action_failed`（终端已退出）时触发对账。 */
  onTerminalExited?: (terminalId: string, workspaceId: string | null) => void;
  /** 跟踪上次 Deck 派发终端与 T1 2s/8s 验证定时器。 */
  tracker?: DeliveryTracker;
  /** T1 8s 仍未观察到启动迹象时的非阻断回调。 */
  onT1Unconfirmed?: (info: { workspaceId: string; terminalId: string }) => void;
  /** 单测可关闭后台 T1 轮询。 */
  verifyT1?: boolean;
  /** T3b 本地 CLI 中继依赖注入（测试必须注入 fake execFile，绝不拉起真实 orca 二进制）。 */
  cliDeps?: SendTerminalPromptDeps;
  /** T2 建仓成功或半成功孤儿后刷新工作区列表与 WorkRoute 内存态。 */
  refreshWorkspaces?: () => Promise<readonly LocalOrcaWorkspace[] | void>;
}

export interface ResolveDeliveryTargetsOptions extends DeliveryOptions {
  cwd: string | null;
}

export class DeliveryError extends Error {
  code: 'invalid_params';
  retryable: false;

  constructor(message: string) {
    super(message);
    this.name = 'DeliveryError';
    this.code = 'invalid_params';
    this.retryable = false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function describeError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  const message = err instanceof Error ? err.message : String(err);
  return code ? `${code}: ${message}` : message;
}

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
}

function canCallFocus(orca: DeliveryHost): boolean {
  if (!orca.host.has('terminal.focus')) return false;
  if (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('workspace:write')) return false;
  return true;
}

function isLocalWorkspace(workspace: LocalOrcaWorkspace): boolean {
  return workspace.hostId === undefined || workspace.hostId === null || workspace.hostId === 'local';
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

async function findWorkspace(cwd: string | null, workspaces: LocalOrcaWorkspace[]): Promise<LocalOrcaWorkspace | null> {
  if (!cwd) return null;
  const target = path.resolve(cwd);
  const exact = workspaces.find((workspace) => path.resolve(workspace.path) === target);
  if (exact) return exact;
  const targetReal = await realpathOrNull(target);
  if (!targetReal) return null;
  for (const workspace of workspaces) {
    if ((await realpathOrNull(path.resolve(workspace.path))) === targetReal) return workspace;
  }
  return null;
}

/** Spec §4.7：`terminal.focus` 调用与统一返回值处理（供 `deck.deliver.focus` 与派发自动切焦共用）。 */
export async function focusTerminal(
  orca: DeliveryHost,
  rawTerminalId: unknown,
  opts?: { workspaceId?: string | null; onTerminalExited?: (terminalId: string, workspaceId: string | null) => void },
): Promise<DeliverFocusResult> {
  const terminalId = typeof rawTerminalId === 'string' ? rawTerminalId.trim() : '';
  if (!terminalId) throw new DeliveryError('terminalId must be a non-empty string');
  if (!canCallFocus(orca)) {
    return { ok: true, focused: false, outcome: 'unavailable', terminalId };
  }
  try {
    const res = await orca.host.call('terminal.focus', { terminalId });
    if (res?.focused === true) {
      return { ok: true, focused: true, outcome: 'focused', terminalId };
    }
    return {
      ok: true,
      focused: false,
      outcome: 'preempted',
      terminalId,
      detail: '焦点被其他操作接管',
    };
  } catch (err) {
    const code = hostErrorCode(err);
    if (code === 'unavailable') {
      return { ok: true, focused: false, outcome: 'unavailable', terminalId };
    }
    if (code === 'action_failed') {
      opts?.onTerminalExited?.(terminalId, opts.workspaceId ?? null);
      return {
        ok: false,
        focused: false,
        outcome: 'terminal_exited',
        terminalId,
        detail: '终端已退出，请重新派发',
      };
    }
    return {
      ok: false,
      focused: false,
      outcome: 'failed',
      terminalId,
      detail: describeError(err),
    };
  }
}

export async function resolveDeliveryTargets(
  orca: DeliveryHost,
  opts: ResolveDeliveryTargetsOptions,
): Promise<DeliverTargetsData> {
  const cwd = typeof opts.cwd === 'string' && opts.cwd.trim() !== '' ? path.resolve(opts.cwd) : null;
  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : [];
  const workspace = await findWorkspace(cwd, workspaces);
  const workspaceId = workspace?.id ?? null;

  const modes: DeliverMode[] = [];
  if (workspaceId !== null && orca.host.has('agent.launch')) modes.push('launch');
  if (workspaceId !== null && orca.host.has('terminal.sendText')) modes.push('type');
  const defaultMode: DeliverMode = modes.includes(opts.defaultMode) ? opts.defaultMode : (modes[0] ?? 'launch');

  let terminals: DeliverTargetsData['terminals'] = [];
  if (workspaceId !== null && orca.host.has('terminal.list')) {
    try {
      const result = await orca.host.call('terminal.list', { workspaceId });
      terminals = result.terminals.map((terminal) => ({ id: terminal.id, title: terminal.title ?? '' }));
    } catch {
      terminals = [];
    }
  }

  const workspaceOverride = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchOverride(opts.prefs, workspace?.path ?? cwd);
  const effectiveDeliveryMode: DeliveryModeSetting =
    workspaceOverride?.defaultMode ?? opts.deliveryMode ?? (defaultMode === 'type' ? 'auto' : 'new-terminal');
  const effectiveAgent = workspaceOverride?.agent ?? (typeof opts.defaultAgent === 'string' ? opts.defaultAgent : '');
  const effectiveAutoFocus = typeof workspaceOverride?.autoFocus === 'boolean'
    ? workspaceOverride.autoFocus
    : opts.dispatchAutoFocus !== false;
  const effectiveLaunchSurface: LaunchSurfaceSetting =
    workspaceOverride?.launchSurface ?? opts.launchSurface ?? 'auto';
  const effectiveModel = workspaceOverride?.model ?? opts.defaultModel ?? '';
  const effectiveEffort: EffortLevel = workspaceOverride?.effort ?? opts.defaultEffort ?? '';
  const idleTerminals = workspaceId !== null && opts.listIdleAgentTerminals
    ? opts.listIdleAgentTerminals(workspaceId)
    : undefined;
  const liveChats = workspaceId !== null && opts.chatRegistry
    ? opts.chatRegistry.listLiveChats(workspaceId)
    : undefined;
  const wtSummary = inspectProjectWorktrees(workspaces, workspace);

  return {
    cwd,
    workspaceId,
    modes,
    defaultMode,
    deliveryMode: effectiveDeliveryMode,
    defaultAgent: effectiveAgent,
    defaultAutoEnter: opts.defaultAutoEnter === true,
    ...(opts.launchSurface !== undefined || workspaceOverride?.launchSurface !== undefined ? { launchSurface: effectiveLaunchSurface } : {}),
    ...(effectiveModel ? { defaultModel: effectiveModel } : {}),
    ...(effectiveEffort ? { defaultEffort: effectiveEffort } : {}),
    ...(opts.notificationsEnabled !== undefined ? { notificationsEnabled: opts.notificationsEnabled } : {}),
    ...(opts.dispatchAutoFocus !== undefined || workspaceOverride !== null ? { autoFocus: effectiveAutoFocus } : {}),
    ...(workspaceOverride !== null ? { workspaceOverride } : {}),
    ...(idleTerminals !== undefined ? { idleTerminals } : {}),
    ...(liveChats !== undefined && liveChats.length > 0 ? { liveChats } : {}),
    isGitProject: wtSummary.isGitProject,
    projectId: wtSummary.projectId,
    concurrentWorktrees: wtSummary.concurrentWorktrees,
    worktreesByTicket: wtSummary.worktreesByTicket,
    existingWorktreeNames: wtSummary.existingNames,
    terminals,
  };
}

const VALID_STRATEGIES: ReadonlySet<DeliverStrategy> = new Set([
  'quick',
  'confirm',
  'auto',
  'new-terminal',
  'ticket-worktree',
]);

export async function executeDelivery(
  orca: DeliveryHost,
  req: DeliverSendRequest,
  opts: DeliveryOptions,
): Promise<DeliverSendResult> {
  const record = asRecord(req);
  const rawStrategy = record.strategy;
  if (rawStrategy !== undefined && (typeof rawStrategy !== 'string' || !VALID_STRATEGIES.has(rawStrategy as DeliverStrategy))) {
    throw new DeliveryError('strategy must be one of "quick", "confirm", "auto", "new-terminal", "ticket-worktree"');
  }
  const strategy = rawStrategy as DeliverStrategy | undefined;
  const emptySession = record.emptySession === true;
  if (record.emptySession !== undefined && typeof record.emptySession !== 'boolean') {
    throw new DeliveryError('emptySession must be a boolean');
  }

  const rawMode = record.mode;
  if (strategy === undefined && !emptySession) {
    if (rawMode !== 'launch' && rawMode !== 'type') {
      throw new DeliveryError('mode must be "launch" or "type"');
    }
  } else if (rawMode !== undefined && rawMode !== 'launch' && rawMode !== 'type') {
    throw new DeliveryError('mode must be "launch" or "type"');
  }

  const text = typeof record.text === 'string' ? record.text : '';
  if (!emptySession && (typeof record.text !== 'string' || record.text.trim() === '')) {
    throw new DeliveryError('text must be a non-empty string');
  }

  for (const key of ['cwd', 'workspaceId', 'agent', 'terminalId', 'ticketKey', 'title', 'baseBranch', 'model', 'effort', 'chatRef', 'issueUrl']) {
    if (record[key] !== undefined && typeof record[key] !== 'string') {
      throw new DeliveryError(`${key} must be a string`);
    }
  }
  for (const key of ['enter', 'autoFocus', 'forceNewTerminal', 'confirmBypass', 'createCopy', 'now']) {
    if (record[key] !== undefined && typeof record[key] !== 'boolean') {
      throw new DeliveryError(`${key} must be a boolean`);
    }
  }
  if (
    record.surface !== undefined
    && record.surface !== 'auto'
    && record.surface !== 'chat'
    && record.surface !== 'terminal'
  ) {
    throw new DeliveryError('surface must be "auto", "chat", or "terminal"');
  }
  if (record.setup !== undefined && record.setup !== 'skip') {
    throw new DeliveryError('setup must be "skip"');
  }

  const requestedMode: DeliverMode = rawMode === 'type' ? 'type' : 'launch';
  const failed = (detail: string, mode: DeliverMode = requestedMode): DeliverSendResult => ({ ok: false, status: 'failed', mode, detail });
  const confirmRequired = (
    reason: ConfirmRequiredReason,
    detail: string,
    extra: Partial<DeliverSendResult> = {},
  ): DeliverSendResult => ({
    ok: false,
    status: 'confirm_required',
    mode: extra.mode ?? 'launch',
    confirmRequired: true,
    confirmReason: reason,
    detail,
    ...extra,
  });

  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : [];
  const requestedId = typeof record.workspaceId === 'string' && record.workspaceId.trim() !== '' ? record.workspaceId.trim() : null;
  const requestedCwd = typeof record.cwd === 'string' && record.cwd.trim() !== '' ? record.cwd.trim() : null;
  const ticketKey = typeof record.ticketKey === 'string' && record.ticketKey.trim() !== '' ? record.ticketKey.trim() : undefined;
  const title = typeof record.title === 'string' && record.title.trim() !== '' ? record.title.trim() : undefined;
  const forceNewTerminal = record.forceNewTerminal === true;
  const confirmBypass = record.confirmBypass === true;

  const resolveWorkspace = async (): Promise<LocalOrcaWorkspace | null> => {
    if (requestedId) return workspaces.find((candidate) => candidate.id === requestedId) ?? null;
    return findWorkspace(requestedCwd, workspaces);
  };

  // Helper: resolve effective autoFocus (explicit request → workspace override → global setting default true)
  const resolveAutoFocus = (override: WorkspaceDispatchOverride | null): boolean => {
    if (typeof record.autoFocus === 'boolean') return record.autoFocus;
    if (typeof override?.autoFocus === 'boolean') return override.autoFocus;
    return opts.dispatchAutoFocus !== false;
  };

  const resolveAgent = (override: WorkspaceDispatchOverride | null, allowDefaultFallback: boolean): string => {
    if (typeof record.agent === 'string' && record.agent.trim() !== '') return record.agent.trim();
    if (override?.agent && override.agent.trim() !== '') return override.agent.trim();
    if (typeof opts.defaultAgent === 'string' && opts.defaultAgent.trim() !== '') return opts.defaultAgent.trim();
    return allowDefaultFallback ? 'claude' : '';
  };

  const maybeFocus = async (
    terminalId: string,
    workspaceId: string,
    autoFocus: boolean,
  ): Promise<{ focused?: boolean; focusOutcome?: FocusOutcome }> => {
    if (!autoFocus) return {};
    if (!canCallFocus(orca)) return { focused: false, focusOutcome: 'unavailable' };
    const focus = await focusTerminal(orca, terminalId, {
      workspaceId,
      onTerminalExited: opts.onTerminalExited,
    });
    return { focused: focus.focused, focusOutcome: focus.outcome };
  };

  const recordAfterSuccess = async (
    workspace: LocalOrcaWorkspace,
    terminalId: string,
    transport: 'T1' | 'T3a' | 'T3b',
    agent?: string,
  ): Promise<void> => {
    opts.tracker?.recordTerminal(workspace.id, terminalId);
    if (opts.recordDispatch) {
      await opts.recordDispatch({
        cwd: workspace.path,
        workspaceId: workspace.id,
        terminalId,
        ...(ticketKey ? { ticketKey } : {}),
        ...(agent ? { agent } : {}),
        ...(title ? { title } : {}),
        transport,
      }).catch(() => {});
    }
  };

  const runT1Launch = async (
    workspace: LocalOrcaWorkspace,
    override: WorkspaceDispatchOverride | null,
    promptText: string | null,
    allowAgentFallback: boolean,
  ): Promise<DeliverSendResult> => {
    if (!orca.host.has('agent.launch')) return failed('agent.launch is not available', 'launch');
    const agent = resolveAgent(override, allowAgentFallback);
    if (!agent) return failed('no agent configured for launch', 'launch');

    let finalPrompt = promptText;
    let promptFile: string | undefined;
    if (finalPrompt !== null && finalPrompt.length > PROMPT_HOST_CAP) {
      if (!isLocalWorkspace(workspace)) {
        return confirmRequired(
          'remote_over_cap',
          `远端工作区提示词长度（${finalPrompt.length}）超过 4,096 字符上限，请精简后再发送（不自动截断）`,
          { mode: 'launch', workspaceId: workspace.id },
        );
      }
      if (!opts.dataDir) {
        return confirmRequired(
          'remote_over_cap',
          `提示词长度（${finalPrompt.length}）超过 4,096 字符上限且未配置落盘目录`,
          { mode: 'launch', workspaceId: workspace.id },
        );
      }
      const overflow = await writeOverflowPrompt(opts.dataDir, finalPrompt);
      promptFile = overflow.filePath;
      finalPrompt = overflow.guidance;
    }

    const autoFocus = resolveAutoFocus(override);
    const effectiveSurface: LaunchSurfaceSetting =
      record.surface === 'auto' || record.surface === 'chat' || record.surface === 'terminal'
        ? record.surface
        : (override?.launchSurface ?? opts.launchSurface ?? 'auto');
    const effectiveModel =
      (typeof record.model === 'string' && record.model.trim() !== '' ? record.model.trim() : '')
      || override?.model
      || opts.defaultModel
      || undefined;
    const effectiveEffort =
      (typeof record.effort === 'string' && record.effort.trim() !== '' ? record.effort.trim() : '')
      || override?.effort
      || opts.defaultEffort
      || undefined;

    // v0.3 T1-CLI：本机工作区走 `orca agent launch`（支持 Chat 形态、模型与思考强度、零闪终端）。
    const tryCliLaunch = isLocalWorkspace(workspace) && (opts.enableCliLaunch === true || effectiveSurface === 'chat');
    if (tryCliLaunch) {
      let cliPrompt = finalPrompt;
      if (cliPrompt !== null) {
        const platform = opts.cliDeps?.platform ?? process.platform;
        const guard = checkCliTextGuard(cliPrompt, { platform });
        if (!guard.ok && opts.dataDir) {
          const overflow = await writeOverflowPrompt(opts.dataDir, cliPrompt);
          promptFile = overflow.filePath;
          cliPrompt = overflow.guidance;
        }
      }

      const cliRes = await launchAgentViaCli(
        {
          agent,
          worktreeSelector: `path:${workspace.path}`,
          ...(cliPrompt !== null ? { prompt: cliPrompt } : {}),
          surface: effectiveSurface,
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(effectiveEffort ? { effort: effectiveEffort } : {}),
          focus: autoFocus,
          hostId: workspace.hostId,
        },
        opts.cliDeps,
      );

      if (cliRes.ok) {
        const launch = cliRes.launch;
        if (effectiveSurface === 'chat' && launch.kind !== 'chat') {
          return failed(
            `无法以 Chat 形态启动 ${agent}（Orca 回落为终端，已中止按 Chat 上报）`,
            'launch',
          );
        }
        if (launch.kind === 'chat' && launch.orcaSessionId) {
          const desiredTitle = ticketKey
            ? `#${ticketKey}${title ? ` ${title}` : ''}`.slice(0, 48)
            : title
              ? title.slice(0, 48)
              : undefined;
          let chatTitle = desiredTitle;
          if (desiredTitle) {
            const renamed = await renameChatTabViaCli(
              { orcaSessionId: launch.orcaSessionId, title: desiredTitle, hostId: workspace.hostId },
              opts.cliDeps,
            ).catch(() => ({ ok: false as const }));
            if (renamed.ok && renamed.title) chatTitle = renamed.title;
          }
          const registered = opts.chatRegistry?.registerChat({
            orcaSessionId: launch.orcaSessionId,
            title: chatTitle,
            agent,
            state: 'working',
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            ticketKey,
          });
          await recordAfterSuccess(workspace, '', 'T1', agent);
          return {
            ok: true,
            status: 'sent',
            mode: 'launch',
            transport: 'T1',
            launchKind: 'chat',
            ...(registered ? { chatRef: registered.chatRef } : {}),
            ...(chatTitle ? { chatTitle } : {}),
            workspaceId: workspace.id,
            ...(autoFocus ? { focused: true, focusOutcome: 'focused' as const } : {}),
            ...(promptFile ? { promptFile } : {}),
          };
        }
        if (launch.terminalId) {
          const focusFields = autoFocus
            ? { focused: true, focusOutcome: 'focused' as const }
            : {};
          await recordAfterSuccess(workspace, launch.terminalId, 'T1', agent);
          if (finalPrompt !== null && opts.verifyT1 !== false && opts.tracker) {
            opts.tracker.scheduleT1Verify({
              orca,
              workspaceId: workspace.id,
              terminalId: launch.terminalId,
              onUnconfirmed: opts.onT1Unconfirmed,
            });
          }
          return {
            ok: true,
            status: 'sent',
            mode: 'launch',
            transport: 'T1',
            launchKind: 'terminal',
            terminalId: launch.terminalId,
            workspaceId: workspace.id,
            ...focusFields,
            ...(promptFile ? { promptFile } : {}),
            ...(finalPrompt !== null && opts.verifyT1 !== false && opts.tracker ? { verification: 'pending' as const } : {}),
          };
        }
      } else if (effectiveSurface === 'chat') {
        // 用户显式要求 Chat 且被宿主拒绝时诚实报错，绝不静默开终端（Spec §3.2）。
        return failed(`无法以 Chat 形态启动 ${agent}：${cliRes.message}`, 'launch');
      }
    }

    try {
      const launchParams = finalPrompt === null
        ? { workspaceId: workspace.id, agent }
        : { workspaceId: workspace.id, agent, prompt: finalPrompt };
      const result = await orca.host.call('agent.launch', launchParams);
      const terminalId = result.terminalId;
      // Step 4：agent.launch 返回 terminalId 后立即调 terminal.focus（autoFocus === false 时零调用，杀 M11）。
      const focusFields = await maybeFocus(terminalId, workspace.id, autoFocus);
      // Step 5：记账 + T1 送达验证（非阻断）。
      await recordAfterSuccess(workspace, terminalId, 'T1', agent);
      if (finalPrompt !== null && opts.verifyT1 !== false && opts.tracker) {
        opts.tracker.scheduleT1Verify({
          orca,
          workspaceId: workspace.id,
          terminalId,
          onUnconfirmed: opts.onT1Unconfirmed,
        });
      }
      return {
        ok: true,
        status: 'sent',
        mode: 'launch',
        transport: 'T1',
        ...(opts.enableCliLaunch ? { launchKind: 'terminal' as const } : {}),
        terminalId,
        workspaceId: workspace.id,
        ...focusFields,
        ...(promptFile ? { promptFile } : {}),
        ...(finalPrompt !== null && opts.verifyT1 !== false && opts.tracker ? { verification: 'pending' as const } : {}),
      };
    } catch (err) {
      return failed(describeError(err), 'launch');
    }
  };

  const relayFailedResult = (
    detail: string,
    extra: { terminalId?: string; workspaceId?: string; promptFile?: string } = {},
  ): DeliverSendResult => ({
    ok: false,
    status: 'relay_failed',
    mode: 'launch',
    relayFailed: true,
    errorCode: 'relay_failed',
    confirmRequired: true,
    confirmReason: 'relay_failed',
    detail,
    ...extra,
  });

  const runT3aSend = async (
    workspace: LocalOrcaWorkspace,
    override: WorkspaceDispatchOverride | null,
    terminalId: string,
    promptText: string,
    enter: boolean,
    verifyOwnership: boolean,
    extraResult: { promptFile?: string } = {},
  ): Promise<DeliverSendResult> => {
    if (!orca.host.has('terminal.sendText')) return failed('terminal.sendText is not available', 'type');
    if (verifyOwnership) {
      if (!orca.host.has('terminal.list')) return failed('terminal.list is not available to verify terminal ownership', 'type');
      try {
        const listed = await orca.host.call('terminal.list', { workspaceId: workspace.id });
        if (!Array.isArray(listed.terminals) || !listed.terminals.some((terminal) => terminal.id === terminalId)) {
          return failed('terminalId does not belong to the target Orca workspace', 'type');
        }
      } catch (err) {
        return failed(describeError(err), 'type');
      }
    }
    const autoFocus = resolveAutoFocus(override);
    try {
      const result = await orca.host.call('terminal.sendText', { terminalId, text: promptText, enter });
      if (result.accepted !== true) return failed(`terminal ${terminalId} did not accept the text`, 'type');
      const focusFields = await maybeFocus(terminalId, workspace.id, autoFocus);
      await recordAfterSuccess(workspace, terminalId, 'T3a');
      return {
        ok: true,
        status: 'typed',
        mode: 'type',
        transport: 'T3a',
        terminalId,
        workspaceId: workspace.id,
        ...focusFields,
        ...(extraResult.promptFile ? { promptFile: extraResult.promptFile } : {}),
      };
    } catch (err) {
      return failed(describeError(err), 'type');
    }
  };

  const runT3bRelay = async (
    workspace: LocalOrcaWorkspace,
    override: WorkspaceDispatchOverride | null,
    terminalId: string,
    promptText: string,
    relayOpts: { readonly inFocusedWorkspace: boolean; readonly verifyOwnership: boolean },
  ): Promise<DeliverSendResult> => {
    if (relayOpts.verifyOwnership) {
      if (!orca.host.has('terminal.list')) return failed('terminal.list is not available to verify terminal ownership', 'type');
      try {
        const listed = await orca.host.call('terminal.list', { workspaceId: workspace.id });
        if (!Array.isArray(listed.terminals) || !listed.terminals.some((terminal) => terminal.id === terminalId)) {
          return failed('terminalId does not belong to the target Orca workspace', 'type');
        }
      } catch (err) {
        return failed(describeError(err), 'type');
      }
    }

    // Spec §4.3 / M5：仅允许本机宿主；远端工作区直接跳过 T3b，返回结构化 relay_failed 转 Confirm Dispatch。
    if (!isLocalWorkspace(workspace)) {
      return relayFailedResult(
        `远端工作区（${String(workspace.hostId)}）不支持本地 CLI 多行续写，请改用「新开终端发送」或复制提示词`,
        { terminalId, workspaceId: workspace.id },
      );
    }

    const platform = opts.cliDeps?.platform ?? process.platform;
    const guard = checkCliTextGuard(promptText, { platform });
    let textToRelay = promptText;
    let promptFile: string | undefined;

    if (!guard.ok) {
      // Spec §4.2 / §4.3 / M3：超 argv 字节阈值（64 KiB POSIX / 16 KiB Win）或 Windows cmd 不安全字符 → 原子落盘 0600 并改发短指引。
      if (!opts.dataDir) {
        return relayFailedResult(
          `${guard.message}，且未配置提示词落盘目录`,
          { terminalId, workspaceId: workspace.id },
        );
      }
      const overflow = await writeOverflowPrompt(opts.dataDir, promptText);
      promptFile = overflow.filePath;
      textToRelay = overflow.guidance;
      // 短指引为单行 <200 字：若目标终端位于当前聚焦工作区，直接走 T3a（70 KiB 场景满足 execFile 零调用，杀 M3）。
      if (
        relayOpts.inFocusedWorkspace
        && orca.host.has('terminal.sendText')
        && classifyPrompt(textToRelay).safeForSendText
      ) {
        return runT3aSend(workspace, override, terminalId, textToRelay, true, false, { promptFile });
      }
    }

    const relay = await sendTerminalPromptViaCli(
      { terminalId, text: textToRelay, hostId: workspace.hostId },
      opts.cliDeps,
    );
    if (!relay.ok) {
      // Spec §4.3 / M4：任何 T3b 失败 fail-closed 返回 relay_failed 转 Confirm Dispatch，绝不回退裸 terminal.sendText。
      return relayFailedResult(relay.message, {
        terminalId,
        workspaceId: workspace.id,
        ...(promptFile ? { promptFile } : {}),
      });
    }

    const autoFocus = resolveAutoFocus(override);
    const focusFields = await maybeFocus(terminalId, workspace.id, autoFocus);
    await recordAfterSuccess(workspace, terminalId, 'T3b');
    return {
      ok: true,
      status: 'typed',
      mode: 'type',
      transport: 'T3b',
      terminalId,
      workspaceId: workspace.id,
      ...focusFields,
      ...(promptFile ? { promptFile } : {}),
    };
  };

  // ---- §5.8 空白新会话（无提示词，用于技能安装后快捷入口） ----
  if (emptySession) {
    const workspace = await resolveWorkspace();
    if (!workspace) {
      return failed(requestedId ? 'workspaceId does not match any known Orca workspace' : 'no Orca workspace matches the current cwd', 'launch');
    }
    const override = opts.workspaceOverride !== undefined
      ? opts.workspaceOverride
      : readWorkspaceDispatchOverride(opts.prefs, workspace.path);
    return runT1Launch(workspace, override, null, true);
  }

  // ---- DTR Quick Dispatch（strategy ∈ quick | auto | new-terminal | ticket-worktree） ----
  if (strategy !== undefined && strategy !== 'confirm') {
    const cls = classifyPrompt(text);

    // Step 0 · 提示词安全闸门（含 【…】 / [在此填写 / 冒号结尾待补全 → 转 Confirm Dispatch）
    if (!confirmBypass && cls.needsInput) {
      return confirmRequired(
        'needs_input',
        '提示词含待填占位符或待补全项，请在确认视图中编辑后再派发',
        { mode: 'launch' },
      );
    }

    const workspace = await resolveWorkspace();
    if (!workspace) {
      return failed(requestedId ? 'workspaceId does not match any known Orca workspace' : 'no Orca workspace matches the current cwd', 'launch');
    }
    const override = opts.workspaceOverride !== undefined
      ? opts.workspaceOverride
      : readWorkspaceDispatchOverride(opts.prefs, workspace.path);

    // Step 1 · 票据已绑定的实时 WorkRoute（工单 / 地图动作；显式 new-terminal / ticket-worktree 跳过复用）
    if (ticketKey && !forceNewTerminal && strategy !== 'new-terminal' && strategy !== 'ticket-worktree' && opts.getTicketLiveBinding) {
      const binding = await opts.getTicketLiveBinding(workspace.id, ticketKey).catch(() => null);
      if (binding && (binding.state === 'working' || binding.state === 'blocked')) {
        // 绝不盲注（杀 M12）：只调 terminal.focus，不发任何文本或 agent.launch！
        const focus = await focusTerminal(orca, binding.terminalId, {
          workspaceId: binding.workspaceId ?? workspace.id,
          onTerminalExited: opts.onTerminalExited,
        });
        return {
          ok: true,
          status: 'jumped_busy',
          mode: 'type',
          terminalId: binding.terminalId,
          workspaceId: binding.workspaceId ?? workspace.id,
          jumpedBusy: true,
          busyTicketKey: binding.ticketKey,
          busyState: binding.state,
          focused: focus.focused,
          focusOutcome: focus.outcome,
          detail: `#${binding.ticketKey} 正在终端处理中，已跳转未派发`,
        };
      }
      if (binding && (binding.state === 'waiting' || binding.state === 'done')) {
        const targetWorkspaceId = binding.workspaceId ?? workspace.id;
        const targetWs = workspaces.find((w) => w.id === targetWorkspaceId) ?? workspace;
        const bindingInFocused = opts.focusedWorkspaceId != null && targetWorkspaceId === opts.focusedWorkspaceId;
        if (cls.safeForSendText && bindingInFocused && orca.host.has('terminal.sendText')) {
          return runT3aSend(targetWs, override, binding.terminalId, text, true, false);
        }
        return runT3bRelay(targetWs, override, binding.terminalId, text, {
          inFocusedWorkspace: bindingInFocused,
          verifyOwnership: false,
        });
      }
    }

    // Step 2 · 用户保存的默认派发策略（单工作区覆写 → 全局 defaultDeliveryMode）
    const effectiveMode: DeliveryModeSetting = forceNewTerminal || strategy === 'new-terminal'
      ? 'new-terminal'
      : strategy === 'ticket-worktree'
        ? 'ticket-worktree'
        : (override?.defaultMode ?? opts.deliveryMode ?? 'auto');

    if (effectiveMode === 'auto') {
      const isFocused = opts.focusedWorkspaceId != null && opts.focusedWorkspaceId === workspace.id;
      if (cls.safeForSendText && isFocused && orca.host.has('terminal.sendText') && opts.listIdleAgentTerminals) {
        const idle = opts.listIdleAgentTerminals(workspace.id);
        const lastId = opts.tracker?.getLastTerminal(workspace.id) ?? null;
        const chosen = (lastId ? idle.find((item) => item.terminalId === lastId) : null)
          ?? (idle.length === 1 ? idle[0] : null);
        if (chosen) {
          return runT3aSend(workspace, override, chosen.terminalId, text, true, false);
        }
      }
      return runT1Launch(workspace, override, text, true);
    }

    // Step 2 · 'ticket-worktree'（Spec §4.4 Step 2 / §4.10）：
    //   - 显式 strategy === 'ticket-worktree'：直走 T2（非 Git 返回明确错误，不静默降级）；
    //   - 默认模式 defaultDeliveryMode === 'ticket-worktree'：工单/地图动作且为 Git 项目走 T2，技能/检查/非 Git 自动降级 T1。
    if (effectiveMode === 'ticket-worktree') {
      const explicitWorktree = strategy === 'ticket-worktree';
      if (!explicitWorktree && (!ticketKey || !isGitWorktreeWorkspace(workspace))) {
        return runT1Launch(workspace, override, text, true);
      }
      const wtKey = ticketKey ?? 'demand';
      const wtRes = await createTicketWorktree(
        orca,
        {
          cwd: workspace.path,
          workspaceId: workspace.id,
          ticketKey: wtKey,
          ...(title ? { title } : {}),
          prompt: text,
          ...(typeof record.agent === 'string' && record.agent.trim() !== '' ? { agent: record.agent.trim() } : {}),
          ...(typeof record.baseBranch === 'string' ? { baseBranch: record.baseBranch } : {}),
          ...(record.createCopy === true ? { createCopy: true } : {}),
          ...(record.setup === 'skip' ? { setup: 'skip' as const } : {}),
          ...(typeof record.autoFocus === 'boolean' ? { autoFocus: record.autoFocus } : {}),
          ...(record.surface === 'auto' || record.surface === 'chat' || record.surface === 'terminal' ? { surface: record.surface } : {}),
          ...(typeof record.model === 'string' && record.model.trim() !== '' ? { model: record.model.trim() } : {}),
          ...(typeof record.effort === 'string' && record.effort.trim() !== '' ? { effort: record.effort.trim() as EffortLevel } : {}),
          ...(typeof record.issueUrl === 'string' && record.issueUrl.trim() !== '' ? { issueUrl: record.issueUrl.trim() } : {}),
        },
        opts,
      );
      if (wtRes.status === 'created') {
        return {
          ok: true,
          status: 'sent',
          mode: 'launch',
          transport: 'T2',
          workspaceId: wtRes.workspaceId,
          ...(wtRes.terminalId ? { terminalId: wtRes.terminalId } : {}),
          ...(wtRes.launchKind ? { launchKind: wtRes.launchKind } : {}),
          ...(wtRes.chatRef ? { chatRef: wtRes.chatRef } : {}),
          ...(wtRes.chatTitle ? { chatTitle: wtRes.chatTitle } : {}),
          ...(wtRes.name ? { worktreeName: wtRes.name } : {}),
          ...(wtRes.branch ? { worktreeBranch: wtRes.branch } : {}),
          ...(wtRes.focused !== undefined ? { focused: wtRes.focused } : {}),
          ...(wtRes.focusOutcome ? { focusOutcome: wtRes.focusOutcome } : {}),
          ...(wtRes.promptFile ? { promptFile: wtRes.promptFile } : {}),
          concurrentWorktrees: wtRes.concurrentWorktrees,
          concurrencyLevel: wtRes.concurrencyLevel,
          ...(wtRes.concurrencyWarning ? { concurrencyWarning: wtRes.concurrencyWarning } : {}),
        };
      }
      if (wtRes.status === 'jumped_existing') {
        return {
          ok: true,
          status: 'jumped_worktree',
          mode: 'launch',
          transport: 'T2',
          workspaceId: wtRes.workspaceId,
          ...(wtRes.terminalId ? { terminalId: wtRes.terminalId } : {}),
          ...(wtRes.name ? { worktreeName: wtRes.name } : {}),
          ...(wtRes.branch ? { worktreeBranch: wtRes.branch } : {}),
          jumpedWorktree: true,
          ...(wtRes.focused !== undefined ? { focused: wtRes.focused } : {}),
          ...(wtRes.focusOutcome ? { focusOutcome: wtRes.focusOutcome } : {}),
          concurrentWorktrees: wtRes.concurrentWorktrees,
          concurrencyLevel: wtRes.concurrencyLevel,
          ...(wtRes.concurrencyWarning ? { concurrencyWarning: wtRes.concurrencyWarning } : {}),
        };
      }
      if (wtRes.status === 'setup_decision_needed') {
        return {
          ok: false,
          status: 'setup_decision_needed',
          mode: 'launch',
          transport: 'T2',
          setupDecisionNeeded: true,
          ...(wtRes.name ? { worktreeName: wtRes.name } : {}),
          ...(wtRes.branch ? { worktreeBranch: wtRes.branch } : {}),
          detail: wtRes.message,
          concurrentWorktrees: wtRes.concurrentWorktrees,
          concurrencyLevel: wtRes.concurrencyLevel,
          ...(wtRes.concurrencyWarning ? { concurrencyWarning: wtRes.concurrencyWarning } : {}),
        };
      }
      if (wtRes.status === 'orphan_worktree') {
        return {
          ok: false,
          status: 'orphan_worktree',
          mode: 'launch',
          transport: 'T2',
          orphanWorkspaceId: wtRes.orphanWorkspaceId,
          workspaceId: wtRes.orphanWorkspaceId,
          ...(wtRes.name ? { worktreeName: wtRes.name } : {}),
          ...(wtRes.branch ? { worktreeBranch: wtRes.branch } : {}),
          detail: wtRes.message,
          concurrentWorktrees: wtRes.concurrentWorktrees,
          concurrencyLevel: wtRes.concurrencyLevel,
          ...(wtRes.concurrencyWarning ? { concurrencyWarning: wtRes.concurrencyWarning } : {}),
        };
      }
      return {
        ok: false,
        status: 'failed',
        mode: 'launch',
        transport: 'T2',
        ...(wtRes.name ? { worktreeName: wtRes.name } : {}),
        ...(wtRes.branch ? { worktreeBranch: wtRes.branch } : {}),
        detail: wtRes.message ?? 'Ticket Worktree 创建失败',
        concurrentWorktrees: wtRes.concurrentWorktrees,
        concurrencyLevel: wtRes.concurrencyLevel,
        ...(wtRes.concurrencyWarning ? { concurrencyWarning: wtRes.concurrencyWarning } : {}),
      };
    }

    // 'new-terminal' → 始终 T1
    return runT1Launch(workspace, override, text, true);
  }

  // ---- Confirm Dispatch 或显式 legacy mode ('launch' | 'type') ----
  if (requestedMode === 'launch') {
    if (!orca.host.has('agent.launch')) return failed('agent.launch is not available', 'launch');
    const workspace = await resolveWorkspace();
    if (!workspace) {
      return failed(requestedId ? 'workspaceId does not match any known Orca workspace' : 'no Orca workspace matches the current cwd', 'launch');
    }
    const override = opts.workspaceOverride !== undefined
      ? opts.workspaceOverride
      : readWorkspaceDispatchOverride(opts.prefs, workspace.path);
    return runT1Launch(workspace, override, text, strategy === 'confirm');
  }

  // mode === 'type'
  const cls = classifyPrompt(text);
  const terminalId = typeof record.terminalId === 'string' ? record.terminalId.trim() : '';
  if (!terminalId) throw new DeliveryError('terminalId is required for mode "type"');
  if (cls.safeForSendText && !orca.host.has('terminal.sendText')) {
    return failed('terminal.sendText is not available', 'type');
  }
  if (!orca.host.has('terminal.list')) return failed('terminal.list is not available to verify terminal ownership', 'type');
  const workspace = await resolveWorkspace();
  if (!workspace) return failed('no Orca workspace matches the target terminal', 'type');

  const override = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchOverride(opts.prefs, workspace.path);
  const enter = typeof record.enter === 'boolean' ? record.enter : opts.defaultAutoEnter === true;
  const inFocusedWorkspace = opts.focusedWorkspaceId != null && workspace.id === opts.focusedWorkspaceId;

  // Spec §4.2 / §4.3：严禁用 terminal.sendText 裸写多行 / 超 2,048 字 / 含控制字符 / 占位符；
  // 非 safeForSendText（或 Confirm Dispatch 跨工作区自动提交）一律走受控 T3b 中继。
  if (
    !cls.safeForSendText
    || (strategy === 'confirm' && enter && opts.focusedWorkspaceId != null && !inFocusedWorkspace)
  ) {
    return runT3bRelay(workspace, override, terminalId, text, {
      inFocusedWorkspace,
      verifyOwnership: true,
    });
  }

  return runT3aSend(workspace, override, terminalId, text, enter, true);
}

/**
 * v0.3 T3c：向已绑定 Chat 会话发送多行/续写消息（底层 `orca agent send <orca_session_id:...> <text> [--now] --json`）。
 * 仅接受 Worker 私有 `chatRef` 或 `ticketKey`，绝不暴露原始 `orcaSessionId`。
 */
export async function executeChatSend(
  req: ChatSendRequest,
  opts: {
    readonly workspaces: readonly LocalOrcaWorkspace[];
    readonly chatRegistry: ChatRegistry;
    readonly dataDir?: string;
    readonly cliDeps?: SendTerminalPromptDeps;
    readonly recordDispatch?: (input: DispatchLedgerRecordInput) => Promise<void>;
  },
): Promise<ChatSendResult> {
  const text = typeof req?.text === 'string' ? req.text : '';
  if (text.trim() === '') {
    return { ok: false, status: 'relay_failed', message: '消息内容不能为空' };
  }
  const chatRef = typeof req?.chatRef === 'string' ? req.chatRef.trim() : '';
  const ticketKey = typeof req?.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : '';

  const chat = (chatRef ? opts.chatRegistry.resolveChatByRef(chatRef) : null)
    ?? (ticketKey ? opts.chatRegistry.resolveChatByTicket(ticketKey) : null);
  if (!chat) {
    return {
      ok: false,
      status: 'not_found',
      ...(chatRef ? { chatRef } : {}),
      message: '未找到对应的活跃 Chat 会话（可能已关闭或尚未同步）',
    };
  }

  const workspace = opts.workspaces.find((w) => w.id === chat.workspaceId)
    ?? (req.cwd ? opts.workspaces.find((w) => path.resolve(w.path) === path.resolve(req.cwd!)) : undefined);
  if (workspace && !isLocalWorkspace(workspace)) {
    return {
      ok: false,
      status: 'remote_host',
      chatRef: chat.chatRef,
      chatTitle: chat.title,
      message: `远端工作区（${String(workspace.hostId)}）暂不支持本地 CLI Chat 续写`,
    };
  }

  const platform = opts.cliDeps?.platform ?? process.platform;
  const guard = checkCliTextGuard(text, { platform });
  let textToSend = text;
  let promptFile: string | undefined;
  if (!guard.ok) {
    if (!opts.dataDir) {
      return {
        ok: false,
        status: 'relay_failed',
        chatRef: chat.chatRef,
        chatTitle: chat.title,
        message: `${guard.message}，且未配置落盘目录`,
      };
    }
    const overflow = await writeOverflowPrompt(opts.dataDir, text);
    promptFile = overflow.filePath;
    textToSend = overflow.guidance;
  }

  const sent = await sendChatMessageViaCli(
    {
      orcaSessionId: chat.orcaSessionId,
      text: textToSend,
      now: req.now === true,
      hostId: workspace?.hostId,
    },
    opts.cliDeps,
  );
  if (!sent.ok) {
    return {
      ok: false,
      status: 'relay_failed',
      chatRef: chat.chatRef,
      chatTitle: chat.title,
      ...(promptFile ? { promptFile } : {}),
      message: sent.message,
    };
  }

  if (opts.recordDispatch && workspace) {
    await opts.recordDispatch({
      cwd: workspace.path,
      workspaceId: workspace.id,
      terminalId: '',
      ...(ticketKey || chat.ticketKey ? { ticketKey: ticketKey || chat.ticketKey } : {}),
      ...(chat.agent ? { agent: chat.agent } : {}),
      ...(chat.title ? { title: chat.title } : {}),
      transport: 'T3c',
    }).catch(() => {});
  }

  return {
    ok: true,
    status: 'sent',
    chatRef: chat.chatRef,
    chatTitle: chat.title,
    ...(sent.requestId ? { requestId: sent.requestId } : {}),
    ...(promptFile ? { promptFile } : {}),
  };
}
