/**
 * plugins/mattpocock-deck/src/worktree.ts —— Ticket Worktree 确定性命名、识别、T2 建仓与并发软提醒（Spec §4.10）
 *
 * 与 `packages/mattpocock-deck/src/shared/ticket-worktree.ts` 保持 1:1 命名与识别语义：
 *   - 唯一识别正则：`^ticket-([a-z0-9]{1,12})-`（检查同 `projectId` 全部工作区的 `name` 与 `branch`，杀 M6）；
 *   - 同票已有 Worktree 且 `createCopy !== true`：绝不重复建仓，直接 `workspace.open` + 优先绑定终端 / 存活智能体终端 `terminal.focus`，无存活终端且带提示词时 T1 补起；
 *   - `workspace.create` 严格传 `{ projectId, name, ...(baseBranch ? { baseBranch } : {}), agent, prompt, ...(setup ? { setup } : {}), open: autoFocus }`，`open: true` 时由 Orca 原生原子切焦，绝不重复调 `workspace.open` / `terminal.focus`；
 *   - 未决 setup 脚本报错（含 `"setup script needs a decision"`）：返回结构化 `setup_decision_needed` 供前端 inline alertdialog 确认，绝不静默传 `setup: "skip"`；
 *   - 半成功孤儿（Worktree 已建但 agent 启动失败）：提取或刷新 `workspace.list` 识别孤儿 ID 并返回 `orphan_worktree`，供前端 Toast `[打开已创建的 Worktree]` 恢复；
 *   - 并发软提醒（`N >= 4` / `N >= 8`）：永远只提醒不阻断；非 Git 文件夹（`kind === 'folder'` 或 `projectId == null`）明确拒绝。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DeliveryHost, DeliveryOptions } from './delivery.ts';
import {
  PROMPT_HOST_CAP,
  focusTerminal,
  readWorkspaceDispatchOverride,
  writeOverflowPrompt,
} from './delivery.ts';
import {
  checkCliTextGuard,
  createWorktreeViaCli,
  renameChatTabViaCli,
} from './orca-cli.ts';
import type {
  FocusOutcome,
  LaunchSurfaceSetting,
  LocalOrcaWorkspace,
  TicketWorktreeEntry,
  WorktreeConcurrencyLevel,
  WorktreeCreateRequest,
  WorktreeCreateResult,
  WorktreeOpenRequest,
  WorktreeOpenResult,
} from './orca-types.ts';
import type { RemoteOrcaWorkspaceMeta } from './workspace-sync.ts';

export const TICKET_WORKTREE_RE = /^ticket-([a-z0-9]{1,12})-/;
export const TICKET_WORKTREE_MAX_LENGTH = 40;
export const TICKET_WORKTREE_MAX_NUMBER_LENGTH = 12;
export const TICKET_WORKTREE_MAX_SLUG_LENGTH = 24;
export const TICKET_WORKTREE_WARN_THRESHOLD = 4;
export const TICKET_WORKTREE_HIGH_THRESHOLD = 8;

const TRAILING_COPY_SUFFIX_RE = /-c\d+$/;
const BRANCH_WHITESPACE_RE = /\s/;
const BRANCH_CONTROL_RE = /[\x00-\x1f\x7f]/;
const SETUP_DECISION_RE = /setup script needs a decision/i;

export interface ProjectWorktreeSummary {
  readonly isGitProject: boolean;
  readonly projectId: string | null;
  readonly concurrentWorktrees: number;
  readonly concurrencyLevel: WorktreeConcurrencyLevel;
  readonly worktreesByTicket: Record<string, TicketWorktreeEntry>;
  readonly existingNames: string[];
}

export interface BaseBranchValidation {
  readonly ok: boolean;
  readonly value?: string;
  readonly reason?: string;
}

export interface WorktreeExecutionOptions extends DeliveryOptions {
  /** 建仓成功或疑似孤儿后刷新宿主工作区列表（如 `workspaceSync.refreshFromHost` + `workRouteRuntime.syncAndReconcile`）。 */
  refreshWorkspaces?: () => Promise<readonly LocalOrcaWorkspace[] | void>;
  /** F4：宿主回报的远端工作区元数据，用于避免远端工作区误报非 Git 仓库或在本机误跑。 */
  readonly remoteWorkspaces?: readonly RemoteOrcaWorkspaceMeta[];
}

function hasCapability(orca: DeliveryHost, cap: string): boolean {
  return !Array.isArray(orca.grantedCapabilities) || orca.grantedCapabilities.includes(cap);
}

function isLocalWorkspace(workspace: LocalOrcaWorkspace): boolean {
  return workspace.hostId === undefined || workspace.hostId === null || workspace.hostId === 'local';
}

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim();
    if (msg) return msg;
  }
  return String(err);
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

function findRemoteWorkspaceMeta(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  remoteWorkspaces: readonly RemoteOrcaWorkspaceMeta[] | undefined,
): RemoteOrcaWorkspaceMeta | null {
  if (!Array.isArray(remoteWorkspaces) || remoteWorkspaces.length === 0) return null;
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null;
  if (id) {
    const byId = remoteWorkspaces.find((ws) => ws.id === id);
    if (byId) return byId;
  }
  if (!cwd || cwd.trim() === '') return null;
  const clean = cwd.trim();
  const resolved = path.resolve(clean);
  const posixNorm = path.posix.normalize(clean);
  return remoteWorkspaces.find(
    (ws) =>
      ws.path !== ''
      && (ws.path === clean || path.resolve(ws.path) === resolved || path.posix.normalize(ws.path) === posixNorm),
  ) ?? null;
}

async function findWorkspace(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  workspaces: readonly LocalOrcaWorkspace[],
): Promise<LocalOrcaWorkspace | null> {
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null;
  if (id) {
    return workspaces.find((ws) => ws.id === id) ?? null;
  }
  if (!cwd || cwd.trim() === '') return null;
  const target = path.resolve(cwd);
  const exact = workspaces.find((ws) => path.resolve(ws.path) === target);
  if (exact) return exact;
  const targetReal = await realpathOrNull(target);
  if (!targetReal) return null;
  for (const ws of workspaces) {
    if ((await realpathOrNull(path.resolve(ws.path))) === targetReal) return ws;
  }
  return null;
}

/** 归一工单编号段 `<number>`（严格 `[a-z0-9]{1,12}`，不含连字符；`md-04` → `md04`）。 */
export function normalizeTicketWorktreeNumber(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.trunc(raw);
    if (n <= 0) return '';
    return String(n).slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH);
  }
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^#/, '');
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) {
    const stripped = trimmed.replace(/^0+/, '') || '0';
    return stripped.slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH);
  }
  return trimmed.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH);
}

function stripTrailingCopySuffix(rawSlug: string): string {
  let out = rawSlug.replace(/^-+|-+$/g, '');
  while (TRAILING_COPY_SUFFIX_RE.test(out)) {
    out = out.replace(TRAILING_COPY_SUFFIX_RE, '').replace(/-+$/g, '');
  }
  return out;
}

function titleHash6(title: string): string {
  return crypto.createHash('sha256').update(title, 'utf8').digest('hex').slice(0, 6);
}

/**
 * 确定性 `<slug>` 生成（Spec §4.10）：
 *   NFD 去音标 → 小写 → 非 `[a-z0-9]` 合为单 `-` → 去首尾 `-` → 禁以 `-c\d+` 结尾 → 截断 `<= maxLen`（≤24）；
 *   ASCII 字母数字剩余 `<3` 个时取标题 UTF-8 SHA-256 前 6 位小写十六进制。
 */
export function buildTicketWorktreeSlug(title: string | null | undefined, maxLen: number = TICKET_WORKTREE_MAX_SLUG_LENGTH): string {
  const rawTitle = typeof title === 'string' ? title : '';
  const limit = Math.max(6, Math.min(TICKET_WORKTREE_MAX_SLUG_LENGTH, Math.floor(maxLen)));
  const nfd = rawTitle.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let slug = nfd
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  slug = stripTrailingCopySuffix(slug);
  if (slug.length > limit) {
    slug = slug.slice(0, limit).replace(/-+$/g, '');
    slug = stripTrailingCopySuffix(slug);
  }
  const asciiCount = slug.replace(/[^a-z0-9]/g, '').length;
  if (asciiCount < 3) {
    return titleHash6(rawTitle);
  }
  return slug;
}

export interface BuildTicketWorktreeNameInput {
  readonly ticketKey: string | number;
  readonly title?: string | null;
  readonly createCopy?: boolean;
  readonly existingNames?: Iterable<string>;
}

/** 构造确定性 Ticket Worktree 名（总长 ≤40，支持 `-c2`/`-c3` 跳过已存在工作树/分支）。 */
export function buildTicketWorktreeName(input: BuildTicketWorktreeNameInput): string {
  const number = normalizeTicketWorktreeNumber(input.ticketKey);
  if (!number) {
    throw new Error('ticketKey must contain at least one ASCII letter or digit');
  }
  const prefix = `ticket-${number}-`;
  const maxBaseSlugLen = Math.min(TICKET_WORKTREE_MAX_SLUG_LENGTH, TICKET_WORKTREE_MAX_LENGTH - prefix.length);
  const baseSlug = buildTicketWorktreeSlug(input.title, maxBaseSlugLen);

  if (!input.createCopy) {
    return `${prefix}${baseSlug}`;
  }

  const taken = new Set<string>();
  if (input.existingNames) {
    for (const item of input.existingNames) {
      if (typeof item === 'string' && item.trim() !== '') {
        taken.add(item.trim().toLowerCase());
      }
    }
  }

  for (let k = 2; k < 10_000; k += 1) {
    const suffix = `-c${k}`;
    const maxCopySlugLen = Math.min(
      TICKET_WORKTREE_MAX_SLUG_LENGTH,
      TICKET_WORKTREE_MAX_LENGTH - prefix.length - suffix.length,
    );
    const copySlug = buildTicketWorktreeSlug(input.title, maxCopySlugLen);
    const candidate = `${prefix}${copySlug}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${prefix}${titleHash6(`${input.title ?? ''}:${Date.now()}`)}-c2`;
}

/** 用唯一识别正则 `^ticket-([a-z0-9]{1,12})-` 同时检查工作区 `name` 与 `branch`（AUD-10 / M6）。 */
export function extractTicketKeyFromWorktree(
  name: string | null | undefined,
  branch: string | null | undefined,
): string {
  for (const candidate of [name, branch]) {
    if (typeof candidate !== 'string') continue;
    const match = TICKET_WORKTREE_RE.exec(candidate.trim());
    if (match) {
      const key = normalizeTicketWorktreeNumber(match[1]);
      if (key) return key;
    }
  }
  return '';
}

export function isGitWorktreeWorkspace(workspace: LocalOrcaWorkspace | null | undefined): boolean {
  return Boolean(
    workspace
    && workspace.kind === 'worktree'
    && typeof workspace.projectId === 'string'
    && workspace.projectId.trim() !== '',
  );
}

export function worktreeConcurrencyLevel(count: number): WorktreeConcurrencyLevel {
  if (count >= TICKET_WORKTREE_HIGH_THRESHOLD) return 'high';
  if (count >= TICKET_WORKTREE_WARN_THRESHOLD) return 'warn';
  return 'none';
}

export function formatConcurrencyWarning(count: number): string | undefined {
  if (count >= TICKET_WORKTREE_HIGH_THRESHOLD) {
    return `并行工作树较多（${count} 个），建议先清理已完成分支`;
  }
  if (count >= TICKET_WORKTREE_WARN_THRESHOLD) {
    return `当前已有 ${count} 个 Ticket Worktree 在办`;
  }
  return undefined;
}

/** 汇总同 `projectId` 下的全部 Ticket Worktree 映射与并发数。 */
export function inspectProjectWorktrees(
  workspaces: readonly LocalOrcaWorkspace[],
  activeWorkspace: LocalOrcaWorkspace | null | undefined,
): ProjectWorktreeSummary {
  if (!isGitWorktreeWorkspace(activeWorkspace)) {
    return {
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      worktreesByTicket: {},
      existingNames: [],
    };
  }
  const projectId = activeWorkspace!.projectId!.trim();
  const worktreesByTicket: Record<string, TicketWorktreeEntry> = {};
  const existingNames: string[] = [];
  let concurrentWorktrees = 0;

  for (const ws of workspaces) {
    if (!ws || ws.projectId !== projectId) continue;
    if (typeof ws.name === 'string' && ws.name.trim() !== '') existingNames.push(ws.name.trim());
    if (typeof ws.branch === 'string' && ws.branch.trim() !== '') existingNames.push(ws.branch.trim());
    const key = extractTicketKeyFromWorktree(ws.name, ws.branch);
    if (!key) continue;
    concurrentWorktrees += 1;
    const entry: TicketWorktreeEntry = {
      workspaceId: ws.id,
      name: ws.name,
      branch: (typeof ws.branch === 'string' && ws.branch.trim() !== '' ? ws.branch.trim() : ws.name),
      path: ws.path,
    };
    const existing = worktreesByTicket[key];
    if (!existing) {
      worktreesByTicket[key] = entry;
    } else if (TRAILING_COPY_SUFFIX_RE.test(existing.name) && !TRAILING_COPY_SUFFIX_RE.test(entry.name)) {
      worktreesByTicket[key] = entry;
    }
  }

  return {
    isGitProject: true,
    projectId,
    concurrentWorktrees,
    concurrencyLevel: worktreeConcurrencyLevel(concurrentWorktrees),
    worktreesByTicket,
    existingNames,
  };
}

/** 基线分支校验（Spec §4.10）：留空省略；非空禁前导 `-`、空白与控制字符。 */
export function validateBaseBranch(raw: unknown): BaseBranchValidation {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== 'string') return { ok: false, reason: 'baseBranch must be a string' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (trimmed.startsWith('-')) {
    return { ok: false, reason: '基线分支名不能以 "-" 开头' };
  }
  if (BRANCH_WHITESPACE_RE.test(trimmed)) {
    return { ok: false, reason: '基线分支名不能包含空白字符' };
  }
  if (BRANCH_CONTROL_RE.test(trimmed)) {
    return { ok: false, reason: '基线分支名包含非法控制字符' };
  }
  if (trimmed.length > 255) {
    return { ok: false, reason: '基线分支名过长（最多 255 字符）' };
  }
  return { ok: true, value: trimmed };
}

/** 从半成功孤儿错误对象或错误文本中抽取已创建的 `workspaceId`。 */
export function extractOrphanWorkspaceId(err: unknown): string | undefined {
  if (err && typeof err === 'object') {
    const rec = err as { workspaceId?: unknown; detail?: { workspaceId?: unknown } };
    if (typeof rec.workspaceId === 'string' && rec.workspaceId.trim() !== '') {
      return rec.workspaceId.trim();
    }
    if (typeof rec.detail?.workspaceId === 'string' && rec.detail.workspaceId.trim() !== '') {
      return rec.detail.workspaceId.trim();
    }
  }
  const msg = errorMessage(err);
  const identityMatch = /\b(identity:[^\s'",;)}\]]+)/.exec(msg);
  if (identityMatch?.[1]) return identityMatch[1];
  const labeledMatch = /\bworkspaceId\s*[:=]\s*['"]?([A-Za-z0-9_.:/-]+)['"]?/i.exec(msg);
  if (labeledMatch?.[1]) return labeledMatch[1];
  const createdWsMatch = /\bworkspace\s+(?:id\s+)?['"]([A-Za-z0-9_.:/-]+)['"]/i.exec(msg);
  if (createdWsMatch?.[1]) return createdWsMatch[1];
  const createdPlainMatch = /\bcreated\s+workspace\s+([A-Za-z0-9_.:/-]+)/i.exec(msg);
  if (createdPlainMatch?.[1]) return createdPlainMatch[1];
  return undefined;
}

const AGENT_STATE_PRIORITY: Readonly<Record<string, number>> = {
  blocked: 4,
  waiting: 3,
  working: 2,
  done: 1,
};

/**
 * 打开已有 Ticket Worktree（`deck.worktree.open` 与同票已存在跳转共用，Spec §4.10）：
 *   1. `workspace.open({ workspaceId })`；
 *   2. 查 WorkRoute 绑定终端 → `agents.list` 存活智能体终端 → `terminal.list`（仅当无提示词补起需求时）→ `terminal.focus`；
 *   3. 无存活终端且携带提示词（`launchIfNoTerminal !== false`）→ 在该工作区按 T1 `agent.launch` + `terminal.focus` 补起。
 */
export async function openTicketWorktree(
  orca: DeliveryHost,
  req: WorktreeOpenRequest,
  opts: WorktreeExecutionOptions,
): Promise<WorktreeOpenResult> {
  const workspaceId = typeof req?.workspaceId === 'string' ? req.workspaceId.trim() : '';
  if (!workspaceId) {
    return { ok: false, status: 'failed', workspaceId: '', message: 'workspaceId is required' };
  }
  if (!orca.host.has('workspace.open') || !hasCapability(orca, 'workspace:write')) {
    return {
      ok: false,
      status: 'unavailable',
      workspaceId,
      message: '当前宿主不支持打开工作区（workspace.open 不可用）',
    };
  }

  try {
    await orca.host.call('workspace.open', { workspaceId });
  } catch (err) {
    const code = hostErrorCode(err);
    return {
      ok: false,
      status: code === 'unavailable' ? 'unavailable' : 'failed',
      workspaceId,
      message: errorMessage(err),
    };
  }

  const autoFocus = req.autoFocus !== false;
  const ticketKey = typeof req.ticketKey === 'string' && req.ticketKey.trim() !== '' ? req.ticketKey.trim() : undefined;
  const prompt = typeof req.prompt === 'string' && req.prompt.trim() !== '' ? req.prompt.trim() : undefined;
  const workspace = (opts.workspaces ?? []).find((ws) => ws.id === workspaceId) ?? null;

  // 1. 优先 WorkRoute 绑定存活终端
  let chosenTerminalId: string | null = null;
  if (ticketKey && opts.getTicketLiveBinding) {
    const bound = await opts.getTicketLiveBinding(workspaceId, ticketKey).catch(() => null);
    if (bound && bound.terminalId && (!bound.workspaceId || bound.workspaceId === workspaceId)) {
      chosenTerminalId = bound.terminalId;
    }
  }

  // 2. 查询该工作区存活智能体终端与终端列表
  let listedTerminals: Array<{ id: string; title?: string }> | null = null;
  if (orca.host.has('terminal.list') && hasCapability(orca, 'workspace:read')) {
    try {
      const res = await orca.host.call('terminal.list', { workspaceId });
      listedTerminals = Array.isArray(res?.terminals) ? res.terminals : [];
    } catch {
      listedTerminals = null;
    }
  }

  if (!chosenTerminalId && orca.host.has('agents.list') && hasCapability(orca, 'agent:read')) {
    try {
      const res = await orca.host.call('agents.list', { workspaceId });
      const agents = Array.isArray(res?.agents) ? res.agents : [];
      const withTerm = agents
        .filter((a) => a && typeof a.terminalId === 'string' && a.terminalId.trim() !== '')
        .sort((a, b) => (AGENT_STATE_PRIORITY[String(b.state)] ?? 0) - (AGENT_STATE_PRIORITY[String(a.state)] ?? 0));
      if (withTerm.length > 0) {
        chosenTerminalId = withTerm[0]!.terminalId!.trim();
      }
    } catch {
      // ignore agents.list error; fall through
    }
  }

  // 若未检测到智能体且无补起提示词，但终端列表存在可用终端，则尝试切焦首个终端。
  if (!chosenTerminalId && !prompt && listedTerminals && listedTerminals.length > 0) {
    chosenTerminalId = listedTerminals[0]!.id;
  }

  if (chosenTerminalId) {
    if (!autoFocus) {
      return {
        ok: true,
        status: 'opened',
        workspaceId,
        terminalId: chosenTerminalId,
        focused: false,
      };
    }
    const focusRes = await focusTerminal(orca, chosenTerminalId, {
      workspaceId,
      onTerminalExited: opts.onTerminalExited,
    });
    if (focusRes.outcome !== 'terminal_exited') {
      return {
        ok: true,
        status: focusRes.focused ? 'focused' : 'opened',
        workspaceId,
        terminalId: chosenTerminalId,
        focused: focusRes.focused,
        focusOutcome: focusRes.outcome,
        ...(focusRes.detail ? { message: focusRes.detail } : {}),
      };
    }
    // 绑定终端刚退出 → 尝试按 T1 补起（若带提示词）
  }

  // 3. 无存活终端且动作带提示词 → 切入后按 T1 补起（Spec §4.10）
  if (prompt && req.launchIfNoTerminal !== false && orca.host.has('agent.launch') && hasCapability(orca, 'agent:launch')) {
    const override = opts.workspaceOverride !== undefined
      ? opts.workspaceOverride
      : readWorkspaceDispatchOverride(opts.prefs, workspace?.path);
    const agent = (typeof req.agent === 'string' && req.agent.trim() !== '' ? req.agent.trim() : '')
      || override?.agent
      || (typeof opts.defaultAgent === 'string' && opts.defaultAgent.trim() !== '' ? opts.defaultAgent.trim() : '')
      || 'claude';

    let finalPrompt = prompt;
    if (finalPrompt.length > PROMPT_HOST_CAP) {
      if (workspace && !isLocalWorkspace(workspace)) {
        return {
          ok: false,
          status: 'failed',
          workspaceId,
          message: `远端工作区提示词长度（${finalPrompt.length}）超过 4,096 字符上限，请精简后再发送`,
        };
      }
      if (opts.dataDir) {
        const overflow = await writeOverflowPrompt(opts.dataDir, finalPrompt);
        finalPrompt = overflow.guidance;
      }
    }

    try {
      const launched = await orca.host.call('agent.launch', { workspaceId, agent, prompt: finalPrompt });
      const terminalId = launched.terminalId;
      let focused = false;
      let focusOutcome: FocusOutcome | undefined;
      if (autoFocus && terminalId) {
        const focusRes = await focusTerminal(orca, terminalId, {
          workspaceId,
          onTerminalExited: opts.onTerminalExited,
        });
        focused = focusRes.focused;
        focusOutcome = focusRes.outcome;
      }
      if (terminalId) {
        opts.tracker?.recordTerminal(workspaceId, terminalId);
        if (opts.recordDispatch) {
          await opts.recordDispatch({
            cwd: workspace?.path ?? '',
            workspaceId,
            terminalId,
            ...(ticketKey ? { ticketKey } : {}),
            agent,
            ...(req.title ? { title: req.title } : {}),
            transport: 'T1',
            action: 'dispatch',
          }).catch(() => {});
        }
      }
      return {
        ok: true,
        status: 'launched',
        workspaceId,
        terminalId,
        focused,
        ...(focusOutcome ? { focusOutcome } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        workspaceId,
        message: errorMessage(err),
      };
    }
  }

  return {
    ok: true,
    status: 'opened',
    workspaceId,
    focused: false,
  };
}

/**
 * T2 创建或跳转 Ticket Worktree（`deck.worktree.create` 与 `delivery.ts` T2 共用，Spec §4.10）。
 */
export async function createTicketWorktree(
  orca: DeliveryHost,
  req: WorktreeCreateRequest,
  opts: WorktreeExecutionOptions,
): Promise<WorktreeCreateResult> {
  const normalizedKey = normalizeTicketWorktreeNumber(req?.ticketKey);
  if (!normalizedKey) {
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      message: 'ticketKey 必须包含至少一个 ASCII 字母或数字',
    };
  }

  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : [];
  const workspace = await findWorkspace(req.cwd, req.workspaceId, workspaces);
  if (!workspace) {
    const remoteMatch = findRemoteWorkspaceMeta(req.cwd, req.workspaceId, opts.remoteWorkspaces);
    if (remoteMatch) {
      return {
        ok: false,
        status: 'failed',
        concurrentWorktrees: 0,
        concurrencyLevel: 'none',
        message: `远端工作区（${remoteMatch.hostId}）暂不支持在本机创建 Ticket Worktree，请在该宿主机直接操作`,
      };
    }
  }
  const summary = inspectProjectWorktrees(workspaces, workspace);

  if (!summary.isGitProject || !workspace || !summary.projectId) {
    return {
      ok: false,
      status: 'non_git',
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      message: '仅 Git 仓库支持 Ticket Worktree',
    };
  }

  const override = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchOverride(opts.prefs, workspace.path);

  const rawBaseBranch = req.baseBranch !== undefined ? req.baseBranch : override?.baseBranch;
  const branchCheck = validateBaseBranch(rawBaseBranch);
  if (!branchCheck.ok) {
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(formatConcurrencyWarning(summary.concurrentWorktrees)
        ? { concurrencyWarning: formatConcurrencyWarning(summary.concurrentWorktrees) }
        : {}),
      message: branchCheck.reason ?? '无效的基线分支名',
    };
  }
  const validBaseBranch = branchCheck.value;

  const autoFocus = typeof req.autoFocus === 'boolean'
    ? req.autoFocus
    : typeof override?.autoFocus === 'boolean'
      ? override.autoFocus
      : opts.dispatchAutoFocus !== false;

  const agent = (typeof req.agent === 'string' && req.agent.trim() !== '' ? req.agent.trim() : '')
    || override?.agent
    || (typeof opts.defaultAgent === 'string' && opts.defaultAgent.trim() !== '' ? opts.defaultAgent.trim() : '')
    || 'claude';

  // 同票已有 Worktree 且未要求另建副本 → 直接跳转，绝不重复调用 workspace.create（Spec §4.10）
  const existing = summary.worktreesByTicket[normalizedKey];
  if (existing && req.createCopy !== true) {
    const opened = await openTicketWorktree(
      orca,
      {
        workspaceId: existing.workspaceId,
        ticketKey: req.ticketKey,
        ...(req.prompt ? { prompt: req.prompt } : {}),
        agent,
        ...(req.title ? { title: req.title } : {}),
        autoFocus,
        launchIfNoTerminal: Boolean(req.prompt && req.prompt.trim() !== ''),
      },
      opts,
    );
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
    return {
      ok: opened.ok,
      status: opened.ok ? 'jumped_existing' : 'failed',
      workspaceId: existing.workspaceId,
      ...(opened.terminalId ? { terminalId: opened.terminalId } : {}),
      name: existing.name,
      branch: existing.branch,
      ...(opened.focused !== undefined ? { focused: opened.focused } : {}),
      ...(opened.focusOutcome ? { focusOutcome: opened.focusOutcome } : {}),
      jumpedExisting: true,
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      ...(opened.message ? { message: opened.message } : {}),
    };
  }

  if (!orca.host.has('workspace.create') || !hasCapability(orca, 'workspace:create')) {
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      message: '当前宿主不支持创建 Ticket Worktree（workspace.create 不可用）',
    };
  }

  const worktreeName = buildTicketWorktreeName({
    ticketKey: req.ticketKey,
    title: req.title,
    createCopy: req.createCopy === true,
    existingNames: summary.existingNames,
  });

  // 超 4,096 字溢出落盘策略（与 T1 同口径，Spec §4.2）
  let finalPrompt = typeof req.prompt === 'string' && req.prompt.trim() !== '' ? req.prompt : undefined;
  let promptFile: string | undefined;
  if (finalPrompt !== undefined && finalPrompt.length > PROMPT_HOST_CAP) {
    if (!isLocalWorkspace(workspace)) {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
      return {
        ok: false,
        status: 'failed',
        name: worktreeName,
        branch: worktreeName,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: `远端工作区提示词长度（${finalPrompt.length}）超过 4,096 字符上限，请精简后再发送（不自动截断）`,
      };
    }
    if (!opts.dataDir) {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
      return {
        ok: false,
        status: 'failed',
        name: worktreeName,
        branch: worktreeName,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: `提示词长度（${finalPrompt.length}）超过 4,096 字符上限且未配置落盘目录`,
      };
    }
    const overflow = await writeOverflowPrompt(opts.dataDir, finalPrompt);
    promptFile = overflow.filePath;
    finalPrompt = overflow.guidance;
  }

  // v0.3 T2-CLI：本机 Git 仓库走 `orca worktree create`（支持 Chat 形态、模型/思考强度与 `--reference <issueUrl>`）。
  const effectiveSurface: LaunchSurfaceSetting =
    req.surface === 'auto' || req.surface === 'chat' || req.surface === 'terminal'
      ? req.surface
      : (override?.launchSurface ?? opts.launchSurface ?? 'auto');
  const effectiveModel =
    (typeof req.model === 'string' && req.model.trim() !== '' ? req.model.trim() : '')
    || override?.model
    || opts.defaultModel
    || undefined;
  const effectiveEffort =
    (typeof req.effort === 'string' && req.effort.trim() !== '' ? req.effort.trim() : '')
    || override?.effort
    || opts.defaultEffort
    || undefined;
  const issueUrl = typeof req.issueUrl === 'string' && /^https?:\/\//i.test(req.issueUrl.trim())
    ? req.issueUrl.trim()
    : undefined;

  const tryCliWorktree = isLocalWorkspace(workspace) && (opts.enableCliLaunch === true || effectiveSurface === 'chat');
  if (tryCliWorktree) {
    let cliPrompt = finalPrompt;
    if (cliPrompt !== undefined) {
      const platform = opts.cliDeps?.platform ?? process.platform;
      const guard = checkCliTextGuard(cliPrompt, { platform });
      if (!guard.ok && opts.dataDir) {
        const overflow = await writeOverflowPrompt(opts.dataDir, cliPrompt);
        promptFile = overflow.filePath;
        cliPrompt = overflow.guidance;
      }
    }

    const cliRes = await createWorktreeViaCli(
      {
        name: worktreeName,
        repoSelector: `path:${workspace.path}`,
        agent,
        ...(cliPrompt !== undefined ? { prompt: cliPrompt } : {}),
        surface: effectiveSurface,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        ...(req.setup === 'skip' ? { setup: 'skip' as const } : {}),
        activate: autoFocus,
        ...(issueUrl ? { references: [issueUrl] } : {}),
        hostId: workspace.hostId,
      },
      opts.cliDeps,
    );

    if (cliRes.ok) {
      const wt = cliRes.worktree;
      const createdWorkspaceId = wt.worktreeId;
      const launch = wt.launch;
      const createdTerminalId = launch?.kind === 'terminal' ? launch.terminalId : undefined;
      let chatRef: string | undefined;
      let chatTitle: string | undefined;

      if (launch?.kind === 'chat' && launch.orcaSessionId) {
        const desiredTitle = `#${normalizedKey}${req.title ? ` ${req.title}` : ''}`.slice(0, 48);
        const renamed = await renameChatTabViaCli(
          { orcaSessionId: launch.orcaSessionId, title: desiredTitle, hostId: workspace.hostId },
          opts.cliDeps,
        ).catch(() => ({ ok: false as const }));
        chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle;
        const registered = opts.chatRegistry?.registerChat({
          orcaSessionId: launch.orcaSessionId,
          title: chatTitle,
          agent,
          state: 'working',
          workspaceId: createdWorkspaceId,
          workspaceName: wt.name ?? worktreeName,
          ticketKey: req.ticketKey,
        });
        chatRef = registered?.chatRef;
      }

      let refreshedList: readonly LocalOrcaWorkspace[] | undefined;
      if (opts.refreshWorkspaces) {
        const res = await opts.refreshWorkspaces().catch(() => undefined);
        if (Array.isArray(res)) refreshedList = res;
      }

      // F1: 若刷新后的 Host 工作区列表已包含新建 worktree 路径，则对齐为 Host workspaceId。
      let alignedWorkspaceId = createdWorkspaceId;
      if (refreshedList && wt.path) {
        const matched = await findWorkspace(wt.path, undefined, refreshedList);
        if (matched?.id) {
          alignedWorkspaceId = matched.id;
          if (launch?.kind === 'chat' && launch.orcaSessionId && opts.chatRegistry) {
            opts.chatRegistry.registerChat({
              orcaSessionId: launch.orcaSessionId,
              workspaceId: alignedWorkspaceId,
            });
          }
        }
      }

      if (createdTerminalId) {
        opts.tracker?.recordTerminal(alignedWorkspaceId, createdTerminalId);
      }
      if (opts.recordDispatch) {
        await opts.recordDispatch({
          cwd: wt.path ?? workspace.path,
          workspaceId: alignedWorkspaceId,
          terminalId: createdTerminalId ?? '',
          ticketKey: req.ticketKey,
          agent,
          ...(req.title ? { title: req.title } : {}),
          transport: 'T2',
          action: 'worktree',
        }).catch(() => {});
      }

      const nextCount = refreshedList
        ? Math.max(summary.concurrentWorktrees + 1, inspectProjectWorktrees(refreshedList, workspace).concurrentWorktrees)
        : summary.concurrentWorktrees + 1;
      const nextLevel = worktreeConcurrencyLevel(nextCount);
      const nextWarning = formatConcurrencyWarning(nextCount);

      return {
        ok: true,
        status: 'created',
        workspaceId: alignedWorkspaceId,
        ...(createdTerminalId ? { terminalId: createdTerminalId } : {}),
        name: wt.name ?? worktreeName,
        branch: wt.branch ?? worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        focused: autoFocus,
        ...(autoFocus ? { focusOutcome: 'focused' as const } : {}),
        ...(promptFile ? { promptFile } : {}),
        ...(launch ? { launchKind: launch.kind } : {}),
        ...(chatRef ? { chatRef } : {}),
        ...(chatTitle ? { chatTitle } : {}),
        ...(issueUrl ? { referenceAttached: true } : {}),
        concurrentWorktrees: nextCount,
        concurrencyLevel: nextLevel,
        ...(nextWarning ? { concurrencyWarning: nextWarning } : {}),
      };
    }

    if (SETUP_DECISION_RE.test(cliRes.message)) {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
      return {
        ok: false,
        status: 'setup_decision_needed',
        setupDecisionNeeded: true,
        name: worktreeName,
        branch: worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: cliRes.message,
      };
    }

    if (effectiveSurface === 'chat') {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees);
      return {
        ok: false,
        status: 'failed',
        name: worktreeName,
        branch: worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: `无法以 Chat 形态创建 Ticket Worktree：${cliRes.message}`,
      };
    }
  }

  // 严格按照 Spec §4.2 / §4.10 构造 workspace.create 入参：
  //   - baseBranch 留空时省略；
  //   - setup 仅在用户显式确认后传 "skip"；
  //   - open: autoFocus（true 时 Orca 原生原子切焦，绝不重复调 workspace.open / terminal.focus）。
  const createParams: {
    projectId: string;
    name: string;
    baseBranch?: string;
    agent?: string;
    prompt?: string;
    setup?: 'skip';
    open: boolean;
  } = {
    projectId: summary.projectId,
    name: worktreeName,
    ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
    ...(agent ? { agent } : {}),
    ...(finalPrompt !== undefined ? { prompt: finalPrompt } : {}),
    ...(req.setup === 'skip' ? { setup: 'skip' as const } : {}),
    open: autoFocus,
  };

  try {
    const created = await orca.host.call('workspace.create', createParams);
    const createdWorkspaceId = created.workspaceId;
    const createdTerminalId = typeof created.terminalId === 'string' && created.terminalId.trim() !== ''
      ? created.terminalId.trim()
      : undefined;

    let refreshedList: readonly LocalOrcaWorkspace[] | undefined;
    if (opts.refreshWorkspaces) {
      const res = await opts.refreshWorkspaces().catch(() => undefined);
      if (Array.isArray(res)) refreshedList = res;
    }

    if (createdTerminalId) {
      opts.tracker?.recordTerminal(createdWorkspaceId, createdTerminalId);
    }
    if (opts.recordDispatch) {
      await opts.recordDispatch({
        cwd: workspace.path,
        workspaceId: createdWorkspaceId,
        terminalId: createdTerminalId ?? '',
        ticketKey: req.ticketKey,
        agent,
        ...(req.title ? { title: req.title } : {}),
        transport: 'T2',
        action: 'worktree',
      }).catch(() => {});
    }

    const nextCount = refreshedList
      ? Math.max(summary.concurrentWorktrees + 1, inspectProjectWorktrees(refreshedList, workspace).concurrentWorktrees)
      : summary.concurrentWorktrees + 1;
    const nextLevel = worktreeConcurrencyLevel(nextCount);
    const nextWarning = formatConcurrencyWarning(nextCount);

    return {
      ok: true,
      status: 'created',
      workspaceId: createdWorkspaceId,
      ...(createdTerminalId ? { terminalId: createdTerminalId } : {}),
      name: worktreeName,
      branch: worktreeName,
      ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
      focused: autoFocus,
      ...(autoFocus ? { focusOutcome: 'focused' as const } : {}),
      ...(promptFile ? { promptFile } : {}),
      concurrentWorktrees: nextCount,
      concurrencyLevel: nextLevel,
      ...(nextWarning ? { concurrencyWarning: nextWarning } : {}),
    };
  } catch (err) {
    const msg = errorMessage(err);
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees);

    // 1. 未决 setup 脚本：返回结构化决策需求，绝不静默重试 setup: "skip"（Spec §4.10）
    if (SETUP_DECISION_RE.test(msg)) {
      return {
        ok: false,
        status: 'setup_decision_needed',
        setupDecisionNeeded: true,
        name: worktreeName,
        branch: worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: msg,
      };
    }

    // 2. 半成功孤儿（Worktree 已建但 agent 启动失败）：提取孤儿 workspaceId 并刷新 workspace.list（Spec §4.10）
    let orphanWorkspaceId = extractOrphanWorkspaceId(err);
    let refreshedWorkspaces: readonly LocalOrcaWorkspace[] | undefined;
    if (orphanWorkspaceId || orca.host.has('workspace.list')) {
      if (opts.refreshWorkspaces) {
        const res = await opts.refreshWorkspaces().catch(() => undefined);
        if (Array.isArray(res)) refreshedWorkspaces = res;
      } else if (orca.host.has('workspace.list') && hasCapability(orca, 'workspace:read')) {
        try {
          const listed = await orca.host.call('workspace.list');
          const rows = Array.isArray(listed?.workspaces) ? listed.workspaces : [];
          refreshedWorkspaces = rows.map((row) => ({
            id: row.id,
            name: row.name,
            path: row.path,
            branch: row.branch ?? null,
            kind: row.kind === 'folder' ? 'folder' : 'worktree',
            projectId: row.projectId ?? null,
            hostId: row.hostId ?? null,
          }));
        } catch {
          // ignore refresh failure
        }
      }
      if (!orphanWorkspaceId && refreshedWorkspaces) {
        const prevIds = new Set(workspaces.map((ws) => ws.id));
        const found = refreshedWorkspaces.find(
          (ws) =>
            ws.projectId === summary.projectId
            && !prevIds.has(ws.id)
            && (ws.name === worktreeName || ws.branch === worktreeName),
        );
        if (found) orphanWorkspaceId = found.id;
      }
    }

    if (orphanWorkspaceId) {
      const nextCount = summary.concurrentWorktrees + 1;
      const nextWarning = formatConcurrencyWarning(nextCount);
      return {
        ok: false,
        status: 'orphan_worktree',
        orphanWorkspaceId,
        workspaceId: orphanWorkspaceId,
        name: worktreeName,
        branch: worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        concurrentWorktrees: nextCount,
        concurrencyLevel: worktreeConcurrencyLevel(nextCount),
        ...(nextWarning ? { concurrencyWarning: nextWarning } : {}),
        message: msg,
      };
    }

    return {
      ok: false,
      status: 'failed',
      name: worktreeName,
      branch: worktreeName,
      ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      message: msg,
    };
  }
}
