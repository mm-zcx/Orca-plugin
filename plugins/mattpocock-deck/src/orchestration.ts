/**
 * orchestration.ts —— v0.3 Orca 原生编排（发起 Coordinator Chat + 只读控制台 + 安全干预）
 *
 * 严格遵循实测边界（Spec §0 / §4）：
 *   1. 插件 Worker 绝不伪造 `--from` 调用 `orchestration run-create/task-create/worker-start/send/gate-resolve`；
 *   2. 发起编排：校验工单 DAG（含环检测）→ 原子落盘 `0600` 编排简报 → `orca agent launch --surface chat --focus`
 *      拉起真实 Coordinator Chat 并 `orca chat rename` 命名，由领队按标准 `orca orchestration` 协议调度；
 *   3. 观测与回收：全部走纯净只读 CLI（`run-list` / `run-show` / `task-list` / `worker-list` / `gate-list --run`
 *      / `worker-read`）及无需 `--from` 的 `worker-stop` / `worker-release`；
 *   4. Gate 裁决 / 中途纠偏：经 `orca agent send <coordinatorSessionId>` 投递结构化指示给 Coordinator Chat 执行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteText } from './atomic-fs.ts';
import type { ChatRegistry, RegisteredChatRecord } from './chat-registry.ts';
import type { NotificationController } from './notifications.ts';
import {
  isLocalHostId,
  launchAgentViaCli,
  listLiveAgentsViaCli,
  listOrchestrationGatesViaCli,
  listOrchestrationRunsViaCli,
  listOrchestrationTasksViaCli,
  listOrchestrationWorkersViaCli,
  readOrchestrationWorkerViaCli,
  releaseOrchestrationWorkerViaCli,
  renameChatTabViaCli,
  sendChatMessageViaCli,
  showOrchestrationRunViaCli,
  stopOrchestrationWorkerViaCli,
  stripOrcaSessionPrefix,
} from './orca-cli.ts';
import type { SendTerminalPromptDeps } from './orca-cli.ts';
import type {
  LocalOrcaWorkspace,
  OrchestrationGateSummary,
  OrchestrationLaunchRequest,
  OrchestrationLaunchResult,
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationSnapshotRequest,
  OrchestrationSteerRequest,
  OrchestrationSteerResult,
  OrchestrationTaskSummary,
  OrchestrationTicketNode,
  OrchestrationWorkerActionResult,
  OrchestrationWorkerReadMessage,
  OrchestrationWorkerReadRequest,
  OrchestrationWorkerReadResult,
  OrchestrationWorkerSummary,
} from './orca-types.ts';

export const ORCHESTRATION_BRIEFS_SUBDIR = 'orchestration-briefs';
export const ORCHESTRATION_BRIEF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:';
export const PENDING_COORDINATOR_TTL_MS = 15 * 60 * 1000;
export const SETTLED_RUN_STALE_MS = 10 * 60 * 1000;
const MAX_ACTIVE_RUNS_TO_EXPAND = 8;
const MAX_PENDING_LAUNCHES = 16;

const TICKET_KEY_IN_TITLE_RE = /(?:^|[\s[\]()#])#?([a-z]{0,4}\d{1,6})(?:[\s[\]():,.-]|$)/i;

export interface DagPlanResult {
  readonly ok: true;
  readonly waves: string[][];
  readonly normalized: OrchestrationTicketNode[];
}

export interface DagCycleResult {
  readonly ok: false;
  readonly cycleNodes: string[];
  readonly message: string;
}

function normalizeKey(raw: string): string {
  return raw.trim().replace(/^#/, '');
}

/** Kahn 拓扑分层算法：检测环依赖并按波次（Wave 1, Wave 2, ...）切分可并行工单。 */
export function planOrchestrationWaves(tickets: readonly OrchestrationTicketNode[]): DagPlanResult | DagCycleResult {
  const byKey = new Map<string, OrchestrationTicketNode>();
  const order: string[] = [];
  for (const item of tickets) {
    if (!item || typeof item.ticketKey !== 'string') continue;
    const key = normalizeKey(item.ticketKey);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, {
      ticketKey: key,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `#${key}`,
      deps: Array.isArray(item.deps)
        ? [...new Set(item.deps.map((d) => normalizeKey(String(d))).filter((d) => d !== '' && d !== key))]
        : [],
      ...(typeof item.url === 'string' && item.url.trim() ? { url: item.url.trim() } : {}),
      ...(typeof item.summary === 'string' && item.summary.trim() ? { summary: item.summary.trim() } : {}),
      ...(typeof item.agent === 'string' && item.agent.trim() ? { agent: item.agent.trim() } : {}),
    });
    order.push(key);
  }

  // Only keep dependencies that exist within the selected subgraph; external deps are noted in the brief.
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const key of order) {
    inDegree.set(key, 0);
    dependents.set(key, []);
  }
  for (const key of order) {
    const node = byKey.get(key)!;
    for (const dep of node.deps ?? []) {
      if (!byKey.has(dep)) continue;
      inDegree.set(key, (inDegree.get(key) ?? 0) + 1);
      dependents.get(dep)!.push(key);
    }
  }

  const waves: string[][] = [];
  let remaining = order.filter((k) => (inDegree.get(k) ?? 0) === 0);
  const visited = new Set<string>();

  while (remaining.length > 0) {
    const wave = [...remaining];
    waves.push(wave);
    const nextReady: string[] = [];
    for (const k of wave) {
      visited.add(k);
      for (const child of dependents.get(k) ?? []) {
        const nextDeg = (inDegree.get(child) ?? 0) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) nextReady.push(child);
      }
    }
    remaining = order.filter((k) => nextReady.includes(k));
  }

  if (visited.size < order.length) {
    const cycleNodes = order.filter((k) => !visited.has(k));
    return {
      ok: false,
      cycleNodes,
      message: `检测到工单循环依赖（${cycleNodes.map((k) => `#${k}`).join(' ↔ ')}），请先在地图中解除环依赖后再发起编排`,
    };
  }

  return {
    ok: true,
    waves,
    normalized: order.map((k) => byKey.get(k)!),
  };
}

export function extractTicketKeyFromTaskTitle(title: string): string | undefined {
  if (!title) return undefined;
  const bracketMatch = /\[#([a-z0-9_-]{1,16})\]/i.exec(title);
  if (bracketMatch?.[1]) return bracketMatch[1];
  const hashMatch = /#([a-z]{0,4}\d{1,6})\b/i.exec(title);
  if (hashMatch?.[1]) return hashMatch[1];
  const loose = TICKET_KEY_IN_TITLE_RE.exec(title);
  return loose?.[1];
}

export function buildOrchestrationBriefMarkdown(input: {
  readonly objective: string;
  readonly workspacePath: string;
  readonly worktreeMode: 'new-child' | 'current';
  readonly agent: string;
  readonly model?: string;
  readonly effort?: string;
  readonly includeTarHint?: boolean;
  readonly waves: readonly (readonly string[])[];
  readonly tickets: readonly OrchestrationTicketNode[];
}): string {
  const byKey = new Map(input.tickets.map((t) => [t.ticketKey, t]));
  const lines: string[] = [
    `# Orca 编排领队简报：${input.objective}`,
    '',
    `- **工作区路径**：\`${input.workspacePath}\``,
    `- **默认 Worker 隔离方式**：\`--worktree ${input.worktreeMode}\``,
    `- **建议 Worker 引擎**：\`${input.agent}\`${input.model ? `（模型 \`${input.model}\`${input.effort ? ` / 思考强度 \`${input.effort}\`` : ''}）` : ''}`,
    '',
    '## 1. 工单 DAG 拓扑波次',
    '',
  ];

  input.waves.forEach((wave, idx) => {
    lines.push(`### Wave ${idx + 1}（可并发，每批不超过 4 路）`);
    for (const key of wave) {
      const node = byKey.get(key);
      if (!node) continue;
      const agentText = node.agent ? ` · 指定 Worker Agent：\`${node.agent}\`` : '';
      const depsText = node.deps && node.deps.length > 0
        ? ` · 依赖：${node.deps.map((d) => `#${d}`).join(', ')}`
        : ' · 无前置依赖';
      const urlText = node.url ? ` · ${node.url}` : '';
      lines.push(`- **[#${node.ticketKey}] ${node.title}**${agentText}${depsText}${urlText}`);
      if (node.summary) {
        lines.push(`  - 摘要：${node.summary.replace(/\s+/g, ' ').slice(0, 400)}`);
      }
    }
    lines.push('');
  });

  lines.push(
    '## 2. Orca 原生编排执行纪律（严格遵守）',
    '',
    '1. 先运行 `orca skills get orchestration` 核对当前版本的最新命令约束。',
    `2. 创建编排 Run：\`orca orchestration run-create --environment local --objective "${input.objective.replace(/"/g, '\\"')}" --json\``,
    '3. 按上方拓扑顺序为每张工单创建 Task（标题务必保留 `[#<ticketKey>]` 前缀，便于 Deck WorkRoute 实时关联；有依赖的票传 `--deps \'["<upstream_task_id>"]\'`）：',
    '   `orca orchestration task-create --environment local --task-title "[#<key>] <标题>" --spec-file <spec.md> [--deps ...] --json`',
    `4. 每次通过 \`orca orchestration task-list --environment local --ready --brief\` 查看就绪任务，并发（每批 ≤ 4）启动 Worker（\`--worktree ${input.worktreeMode}\`；若某张工单标注了「指定 Worker Agent」，启动该 Worker 时务必传入 \`--agent <指定值>\`，未标注则沿用领队引擎 \`${input.agent}\`）；启动后立即结束本轮发言，等待 Orca 自动唤醒（严禁轮询 \`check\`）。`,
    '5. 每个 Worker 的 spec 中需明确要求：开工与结单时调用 `deck_issue_get` / `deck_issue_report` 同步工单状态，并在完成时回报 `orca orchestration send --type worker_done --outcome succeeded|failed ...`。',
    '6. 收到 `question` / `decision_gate` 时，能由上下文决定的直接 `reply` / `gate-resolve`；需要人工拍板的直接向用户提问并保持 Worker 等待。',
  );

  if (input.includeTarHint) {
    lines.push(
      '7. 如本机已启用团队角色路由 MCP 工具：针对跨前后端/测试/架构的工单，可先通过角色路由规划专业成员，再按推荐的 `(agent, model, effort)` 启动对应 Worker。',
    );
  }

  lines.push('');
  return lines.join('\n');
}

export async function cleanupOldOrchestrationBriefs(
  dataDir: string,
  now: number = Date.now(),
  maxAgeMs: number = ORCHESTRATION_BRIEF_MAX_AGE_MS,
): Promise<number> {
  const dir = path.join(dataDir, ORCHESTRATION_BRIEFS_SUBDIR);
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
      // ignore concurrent unlink
    }
  }
  return removed;
}

export interface OrchestrationServiceDeps {
  readonly dataDir: string;
  readonly getWorkspaces: () => readonly LocalOrcaWorkspace[];
  readonly getFocusedCwd: () => string | null;
  readonly chatRegistry: ChatRegistry;
  readonly notifications?: NotificationController;
  readonly cliDeps?: SendTerminalPromptDeps;
  readonly isTarDetected?: () => Promise<boolean>;
  readonly defaultAgent?: () => Promise<string>;
  readonly defaultModel?: () => Promise<string>;
  readonly defaultEffort?: () => Promise<string>;
  readonly onLaunched?: () => void;
  readonly onActiveSnapshot?: () => void;
  readonly onSnapshotChanged?: (snapshot: OrchestrationSnapshotData) => void;
  readonly now?: () => number;
}

export interface OrchestrationService {
  launch(req: OrchestrationLaunchRequest): Promise<OrchestrationLaunchResult>;
  snapshot(req?: OrchestrationSnapshotRequest & { readonly forceRefresh?: boolean }): Promise<OrchestrationSnapshotData>;
  getCachedSnapshot(): OrchestrationSnapshotData | null;
  workerRead(req: OrchestrationWorkerReadRequest): Promise<OrchestrationWorkerReadResult>;
  workerStop(dispatchId: string): Promise<OrchestrationWorkerActionResult>;
  workerRelease(dispatchId: string): Promise<OrchestrationWorkerActionResult>;
  steer(req: OrchestrationSteerRequest): Promise<OrchestrationSteerResult>;
  hasBackgroundWatchNeed(): boolean;
}

interface PendingCoordinatorLaunch {
  readonly id: string;
  readonly objective: string;
  readonly chatRef?: string;
  readonly orcaSessionId?: string;
  readonly chatTitle?: string;
  readonly workspaceId: string;
  readonly ticketKeys: readonly string[];
  readonly launchedAt: number;
}

function parseWorkerMessages(raw: Record<string, unknown>): OrchestrationWorkerReadMessage[] {
  const out: OrchestrationWorkerReadMessage[] = [];
  const transcript =
    raw.transcript && typeof raw.transcript === 'object' && !Array.isArray(raw.transcript)
      ? (raw.transcript as Record<string, unknown>)
      : null;
  const msgs = Array.isArray(transcript?.messages) ? transcript.messages : [];
  for (const item of msgs) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : `msg_${out.length}`;
    const role = typeof rec.role === 'string' ? rec.role : 'assistant';
    const timestamp = typeof rec.timestamp === 'number' ? rec.timestamp : undefined;
    const blocks = Array.isArray(rec.blocks) ? rec.blocks : [];
    const textParts: string[] = [];
    const tools: string[] = [];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (typeof b.text === 'string' && b.text.trim()) {
        textParts.push(b.text.trim());
      } else if (b.type === 'tool-call' && typeof b.name === 'string') {
        tools.push(b.name);
      } else if (typeof b.content === 'string' && b.content.trim()) {
        textParts.push(b.content.trim());
      }
    }
    if (textParts.length === 0 && typeof rec.text === 'string' && rec.text.trim()) {
      textParts.push(rec.text.trim());
    }
    const text = textParts.join('\n').slice(0, 1200) || (tools.length > 0 ? `[工具调用] ${tools.join(', ')}` : '');
    if (!text) continue;
    out.push({
      id,
      role,
      ...(timestamp !== undefined ? { timestamp } : {}),
      text,
      ...(tools.length > 0 ? { tools } : {}),
    });
  }
  if (out.length === 0 && Array.isArray(raw.lines)) {
    const joined = raw.lines
      .filter((l): l is string => typeof l === 'string')
      .slice(-40)
      .join('\n')
      .trim();
    if (joined) {
      out.push({ id: 'terminal_tail', role: 'terminal', text: joined.slice(0, 2000) });
    }
  }
  return out;
}

export function createOrchestrationService(deps: OrchestrationServiceDeps): OrchestrationService {
  const now = deps.now ?? (() => Date.now());
  const pendingLaunches: PendingCoordinatorLaunch[] = [];
  const settledRunCache = new Map<string, OrchestrationRunSummary>();
  let lastSnapshotHadActive = false;
  let cachedSnapshot: OrchestrationSnapshotData | null = null;

  function pruneExpiredPendingLaunches(at: number): void {
    for (let i = pendingLaunches.length - 1; i >= 0; i -= 1) {
      if (at - pendingLaunches[i]!.launchedAt > PENDING_COORDINATOR_TTL_MS) {
        pendingLaunches.splice(i, 1);
      }
    }
  }

  function hasBackgroundWatchNeed(): boolean {
    pruneExpiredPendingLaunches(now());
    return pendingLaunches.length > 0 || lastSnapshotHadActive;
  }

  function isSettledRunForCache(run: OrchestrationRunSummary, at: number): boolean {
    if (run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) return false;
    if (run.counts.activeWorkers !== 0 || run.counts.pendingGates !== 0) return false;
    const allWorkersReleased = run.workers.every(
      (w) => w.liveness === 'exited' && w.terminalState === 'released',
    );
    if (!allWorkersReleased) return false;
    const allTasksSettled =
      run.counts.totalTasks > 0
      && run.counts.completedTasks + run.counts.failedTasks >= run.counts.totalTasks;
    const updatedMs = run.updatedAt ? Date.parse(run.updatedAt) : Number.NaN;
    const isStale = Number.isFinite(updatedMs) && at - updatedMs > SETTLED_RUN_STALE_MS;
    return allTasksSettled || isStale;
  }

  function resolveCoordinatorChat(
    runId: string,
    coordinatorHandle: string,
    objective: string,
  ): RegisteredChatRecord | null {
    const byRun = deps.chatRegistry.resolveChatByRun(runId);
    if (byRun) return byRun;

    const cleanUuid = coordinatorHandle ? stripOrcaSessionPrefix(coordinatorHandle) : '';
    if (cleanUuid) {
      const byClean = deps.chatRegistry.resolveChatByHandle(cleanUuid);
      if (byClean) return byClean;
    }
    if (coordinatorHandle) {
      const byRaw = deps.chatRegistry.resolveChatByHandle(coordinatorHandle);
      if (byRaw) return byRaw;
    }
    if (cleanUuid) {
      const byNormalizedScan = deps.chatRegistry
        .listAllChats()
        .find((c) => stripOrcaSessionPrefix(c.orcaSessionId) === cleanUuid);
      if (byNormalizedScan) return byNormalizedScan;
    }

    // Check recent pending launches by normalized UUID or exact objective (O1/O4 fallback, independent of rename success).
    const objNorm = objective.trim().toLowerCase();
    for (const pending of pendingLaunches) {
      if (!pending.chatRef) continue;
      const pendingUuid = pending.orcaSessionId ? stripOrcaSessionPrefix(pending.orcaSessionId) : '';
      const uuidMatch = Boolean(cleanUuid && pendingUuid && cleanUuid === pendingUuid);
      const objMatch = Boolean(objNorm && pending.objective.trim().toLowerCase() === objNorm);
      if (uuidMatch || objMatch) {
        const resolved = deps.chatRegistry.resolveChatByRef(pending.chatRef);
        if (resolved) return resolved;
      }
    }

    if (objNorm) {
      const prefix = objNorm.slice(0, 20);
      const byTitle = deps.chatRegistry
        .listAllChats()
        .find((c) => c.title.toLowerCase().includes(prefix));
      if (byTitle) return byTitle;
    }

    return null;
  }

  function invalidateCacheForDispatch(dispatchId: string): void {
    for (const [runId, cached] of settledRunCache.entries()) {
      if (cached.workers.some((w) => w.dispatchId === dispatchId)) {
        settledRunCache.delete(runId);
      }
    }
  }

  function resolveTargetWorkspace(workspaceId?: string, cwd?: string): LocalOrcaWorkspace | null {
    const list = deps.getWorkspaces();
    if (workspaceId && workspaceId.trim()) {
      const hit = list.find((w) => w.id === workspaceId.trim());
      if (hit) return hit;
    }
    const targetPath = (cwd && cwd.trim()) || deps.getFocusedCwd();
    if (targetPath) {
      const resolved = path.resolve(targetPath);
      const hit = list.find((w) => path.resolve(w.path) === resolved);
      if (hit) return hit;
    }
    return list[0] ?? null;
  }

  async function launch(req: OrchestrationLaunchRequest): Promise<OrchestrationLaunchResult> {
    const objective = typeof req?.objective === 'string' ? req.objective.trim() : '';
    const rawTickets = Array.isArray(req?.tickets) ? req.tickets : [];
    if (!objective) {
      return { ok: false, status: 'invalid_input', message: '编排目标（objective）不能为空' };
    }
    if (rawTickets.length === 0) {
      return { ok: false, status: 'invalid_input', message: '请至少选择一张工单再发起编排' };
    }

    const plan = planOrchestrationWaves(rawTickets);
    if (!plan.ok) {
      return {
        ok: false,
        status: 'cycle_detected',
        cycleNodes: plan.cycleNodes,
        message: plan.message,
      };
    }

    const workspace = resolveTargetWorkspace(req.workspaceId, req.cwd);
    if (!workspace) {
      return { ok: false, status: 'invalid_input', message: '未找到可用的 Orca 工作区' };
    }
    if (!isLocalHostId(workspace.hostId)) {
      return {
        ok: false,
        status: 'remote_host',
        workspaceId: workspace.id,
        message: `远端工作区（${String(workspace.hostId)}）暂不支持直接由本机 CLI 拉起编排领队 Chat`,
      };
    }

    const agent = (typeof req.agent === 'string' && req.agent.trim())
      || (deps.defaultAgent ? await deps.defaultAgent().catch(() => 'claude') : 'claude')
      || 'claude';
    const model = (typeof req.model === 'string' && req.model.trim())
      || (deps.defaultModel ? await deps.defaultModel().catch(() => '') : '')
      || undefined;
    const effort = (typeof req.effort === 'string' && req.effort.trim())
      || (deps.defaultEffort ? await deps.defaultEffort().catch(() => '') : '')
      || undefined;
    const worktreeMode: 'new-child' | 'current' =
      req.worktreeMode === 'current' || workspace.kind === 'folder' ? 'current' : 'new-child';

    const briefContent = buildOrchestrationBriefMarkdown({
      objective,
      workspacePath: workspace.path,
      worktreeMode,
      agent,
      model,
      effort,
      includeTarHint: req.includeTarHint === true,
      waves: plan.waves,
      tickets: plan.normalized,
    });

    const dir = path.join(deps.dataDir, ORCHESTRATION_BRIEFS_SUBDIR);
    const rand8 = crypto.randomBytes(4).toString('hex');
    const briefPath = path.join(dir, `${Math.floor(now())}-${rand8}.md`);
    await atomicWriteText(briefPath, briefContent, { dirMode: 0o700, fileMode: 0o600 });

    const coordinatorPrompt = [
      `你是本次 Orca 原生编排的 Coordinator（领队）。`,
      `请先完整阅读编排简报 ${briefPath}，然后按其中的 DAG 波次使用 \`orca orchestration\`（\`run-create\` → \`task-create --deps\` → 并发 \`worker-start\`）推进这 ${plan.normalized.length} 张工单。`,
      `启动就绪 Worker 后立即结束回合等待 Orca 自动唤醒；每票结单时同步 \`deck_issue_report\`。`,
    ].join('\n');

    const launched = await launchAgentViaCli(
      {
        agent,
        worktreeSelector: `path:${workspace.path}`,
        prompt: coordinatorPrompt,
        surface: 'chat',
        model,
        effort,
        focus: req.autoFocus !== false,
        hostId: workspace.hostId,
      },
      deps.cliDeps,
    );

    if (!launched.ok) {
      return {
        ok: false,
        status: 'relay_failed',
        briefPath,
        waves: plan.waves,
        workspaceId: workspace.id,
        message: launched.message,
      };
    }

    const desiredTitle = `编排: ${objective}`.slice(0, 48);
    let chatRef: string | undefined;
    let chatTitle: string | undefined;
    let normalizedSessionId: string | undefined;
    if (launched.launch.kind === 'chat' && launched.launch.orcaSessionId) {
      normalizedSessionId = stripOrcaSessionPrefix(launched.launch.orcaSessionId) || launched.launch.orcaSessionId;
      const renamed = await renameChatTabViaCli(
        { orcaSessionId: normalizedSessionId, title: desiredTitle, hostId: workspace.hostId },
        deps.cliDeps,
      ).catch(() => ({ ok: false as const }));
      chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle;
      const registered = deps.chatRegistry.registerChat({
        orcaSessionId: normalizedSessionId,
        title: chatTitle,
        agent,
        state: 'working',
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        ticketKey: plan.normalized.length === 1 ? plan.normalized[0]!.ticketKey : undefined,
        updatedAt: now(),
      });
      chatRef = registered.chatRef;
    }

    const launchedAt = now();
    pruneExpiredPendingLaunches(launchedAt);
    const pendingId = chatRef ?? `${Math.floor(launchedAt)}-${rand8}`;
    // Replace any existing placeholder with the same chatRef/id so retries don't duplicate cards.
    const existingIdx = pendingLaunches.findIndex((p) => p.id === pendingId);
    if (existingIdx >= 0) pendingLaunches.splice(existingIdx, 1);
    pendingLaunches.push({
      id: pendingId,
      objective,
      ...(chatRef ? { chatRef } : {}),
      ...(normalizedSessionId ? { orcaSessionId: normalizedSessionId } : {}),
      ...(chatTitle ? { chatTitle } : {}),
      workspaceId: workspace.id,
      ticketKeys: plan.normalized.map((t) => t.ticketKey),
      launchedAt,
    });
    if (pendingLaunches.length > MAX_PENDING_LAUNCHES) {
      pendingLaunches.splice(0, pendingLaunches.length - MAX_PENDING_LAUNCHES);
    }

    deps.onLaunched?.();

    return {
      ok: true,
      status: 'launched',
      ...(chatRef ? { chatRef } : {}),
      ...(chatTitle ? { chatTitle } : {}),
      launchKind: launched.launch.kind,
      briefPath,
      waves: plan.waves,
      workspaceId: workspace.id,
      message: `已拉起编排领队（${plan.waves.length} 个波次，共 ${plan.normalized.length} 张工单）`,
    };
  }

  async function snapshot(
    req?: OrchestrationSnapshotRequest & { readonly forceRefresh?: boolean },
  ): Promise<OrchestrationSnapshotData> {
    const at = now();
    pruneExpiredPendingLaunches(at);
    const forceRefresh = req?.forceRefresh === true;
    if (forceRefresh) {
      settledRunCache.clear();
    }
    const tarDetected = deps.isTarDetected ? await deps.isTarDetected().catch(() => false) : false;

    const [runsRes, liveAgentsRes] = await Promise.all([
      listOrchestrationRunsViaCli(deps.cliDeps),
      listLiveAgentsViaCli({}, deps.cliDeps),
    ]);

    if (liveAgentsRes.ok) {
      for (const a of liveAgentsRes.agents) {
        if (a.kind === 'chat') {
          const cleanId = stripOrcaSessionPrefix(a.orcaSessionId) || a.orcaSessionId;
          deps.chatRegistry.registerChat({
            orcaSessionId: cleanId,
            title: a.title,
            agent: a.agent,
            state: a.state,
            workspaceId: a.worktreeId,
            workspaceName: a.workspace,
            paneKey: a.paneKey,
            updatedAt: a.updatedAt,
          });
        }
      }
    }

    if (!runsRes.ok) {
      lastSnapshotHadActive = false;
      const unavailableData: OrchestrationSnapshotData = {
        at,
        available: false,
        runs: [],
        totalActiveWorkers: 0,
        totalPendingGates: 0,
        tarDetected,
        detail: runsRes.message,
      };
      cachedSnapshot = unavailableData;
      return unavailableData;
    }

    const allKnownRunIds = new Set(
      runsRes.runs.map((r) => (typeof r.id === 'string' ? r.id : '')).filter(Boolean),
    );
    for (const cachedId of settledRunCache.keys()) {
      if (!allKnownRunIds.has(cachedId)) {
        settledRunCache.delete(cachedId);
      }
    }

    const includeLegacy = req?.includeLegacy === true;
    const filteredRuns = runsRes.runs
      .filter((r) => includeLegacy || r.legacy !== true)
      .slice(0, MAX_ACTIVE_RUNS_TO_EXPAND);

    const expanded: OrchestrationRunSummary[] = [];
    await Promise.all(
      filteredRuns.map(async (rawRun) => {
        const runId = typeof rawRun.id === 'string' ? rawRun.id : '';
        if (!runId) return;
        const objective = typeof rawRun.objective === 'string' ? rawRun.objective : runId;
        const rawUpdatedAt =
          typeof rawRun.updated_at === 'string'
            ? rawRun.updated_at
            : typeof rawRun.updatedAt === 'string'
              ? rawRun.updatedAt
              : undefined;

        const cached = !forceRefresh ? settledRunCache.get(runId) : undefined;
        if (cached && (!rawUpdatedAt || !cached.updatedAt || rawUpdatedAt === cached.updatedAt)) {
          expanded.push(cached);
          return;
        }

        const [showRes, tasksRes, workersRes, gatesRes] = await Promise.all([
          showOrchestrationRunViaCli(runId, deps.cliDeps),
          listOrchestrationTasksViaCli(runId, deps.cliDeps),
          listOrchestrationWorkersViaCli({ runId, includeRemote: true, limit: 50 }, deps.cliDeps),
          listOrchestrationGatesViaCli(runId, deps.cliDeps),
        ]);

        const runObj =
          showRes.ok && showRes.result.run && typeof showRes.result.run === 'object'
            ? (showRes.result.run as Record<string, unknown>)
            : null;
        const coordinatorHandle = typeof runObj?.coordinator_handle === 'string' ? runObj.coordinator_handle : '';

        const coordChat = resolveCoordinatorChat(runId, coordinatorHandle, objective);
        if (coordChat) {
          deps.chatRegistry.bindChatToRun(coordChat.chatRef, runId);
        }

        const tasks: OrchestrationTaskSummary[] = (tasksRes.ok ? tasksRes.tasks : []).map((t) => {
          const title = typeof t.title === 'string' ? t.title : String(t.id ?? '');
          const ticketKey = extractTicketKeyFromTaskTitle(title);
          return {
            id: typeof t.id === 'string' ? t.id : '',
            title,
            status: typeof t.status === 'string' ? t.status : 'unknown',
            ...(ticketKey ? { ticketKey } : {}),
          };
        });
        const taskById = new Map(tasks.map((t) => [t.id, t]));

        const workers: OrchestrationWorkerSummary[] = (workersRes.ok ? workersRes.workers : []).map((w) => {
          const taskId = typeof w.taskId === 'string' ? w.taskId : '';
          const task = taskById.get(taskId);
          const terminal = typeof w.terminal === 'string' ? w.terminal : '';
          return {
            dispatchId: typeof w.dispatchId === 'string' ? w.dispatchId : '',
            taskId,
            ...(task?.title ? { taskTitle: task.title } : {}),
            ...(task?.ticketKey ? { ticketKey: task.ticketKey } : {}),
            runId,
            state: typeof w.state === 'string' ? w.state : 'unknown',
            liveness: typeof w.liveness === 'string' ? w.liveness : 'unknown',
            terminalState: typeof w.terminalState === 'string' ? w.terminalState : 'unknown',
            isChatWorker: terminal.startsWith('structworker_') || terminal.startsWith('orca_session_id:'),
            ...(typeof w.workspace === 'string' ? { workspace: w.workspace } : {}),
            ...(typeof w.host === 'string' ? { host: w.host } : {}),
            ...(typeof w.waitingOnHuman === 'string' ? { waitingOnHuman: w.waitingOnHuman } : {}),
          };
        });

        const gates: OrchestrationGateSummary[] = (gatesRes.ok ? gatesRes.gates : []).map((g) => ({
          id: typeof g.id === 'string' ? g.id : '',
          taskId: typeof g.taskId === 'string' ? g.taskId : '',
          runId,
          status: typeof g.status === 'string' ? g.status : 'pending',
          question: typeof g.question === 'string' ? g.question : '',
          ...(Array.isArray(g.options) ? { options: g.options.map(String) } : {}),
        }));

        const completedTasks = tasks.filter((t) => t.status === 'completed').length;
        const failedTasks = tasks.filter((t) => t.status === 'failed').length;
        const activeWorkers = workers.filter(
          (w) => w.liveness === 'live' || (w.state !== 'succeeded' && w.state !== 'failed' && w.terminalState === 'active'),
        ).length;
        const pendingGates = gates.filter((g) => g.status === 'pending').length;

        const createdAt =
          typeof runObj?.created_at === 'string'
            ? runObj.created_at
            : typeof rawRun.created_at === 'string'
              ? rawRun.created_at
              : undefined;
        const updatedAt =
          typeof runObj?.updated_at === 'string'
            ? runObj.updated_at
            : rawUpdatedAt;

        const summary: OrchestrationRunSummary = {
          runId,
          objective,
          ...(rawRun.legacy === true ? { legacy: true } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(updatedAt ? { updatedAt } : {}),
          ...(coordChat
            ? {
                coordinatorChatRef: coordChat.chatRef,
                coordinatorTitle: coordChat.title,
                coordinatorState: coordChat.state,
                ...(coordChat.workspaceId ? { coordinatorWorkspaceId: coordChat.workspaceId } : {}),
              }
            : {}),
          tasks,
          workers,
          gates,
          counts: {
            totalTasks: tasks.length,
            completedTasks,
            failedTasks,
            activeWorkers,
            pendingGates,
          },
        };

        if (isSettledRunForCache(summary, at)) {
          settledRunCache.set(runId, summary);
        } else {
          settledRunCache.delete(runId);
        }

        expanded.push(summary);
      }),
    );

    // Reconcile pending coordinator launches against newly appeared real runs (O1/O4).
    const remainingPending: PendingCoordinatorLaunch[] = [];
    for (const pending of pendingLaunches) {
      const pendingObjNorm = pending.objective.trim().toLowerCase();
      const matchedRealRun = expanded.find((r) => {
        const createdMs = r.createdAt ? Date.parse(r.createdAt) : Number.NaN;
        if (Number.isFinite(createdMs) && createdMs < pending.launchedAt - 60_000) {
          return false;
        }
        if (pending.chatRef && r.coordinatorChatRef && pending.chatRef === r.coordinatorChatRef) {
          return true;
        }
        return pendingObjNorm !== '' && r.objective.trim().toLowerCase() === pendingObjNorm;
      });
      if (matchedRealRun) {
        if (!matchedRealRun.coordinatorWorkspaceId && pending.workspaceId) {
          matchedRealRun.coordinatorWorkspaceId = pending.workspaceId;
        }
        if (!matchedRealRun.coordinatorChatRef && pending.chatRef) {
          deps.chatRegistry.bindChatToRun(pending.chatRef, matchedRealRun.runId);
          const resolved = deps.chatRegistry.resolveChatByRef(pending.chatRef);
          matchedRealRun.coordinatorChatRef = pending.chatRef;
          if (resolved?.title || pending.chatTitle) {
            matchedRealRun.coordinatorTitle = resolved?.title || pending.chatTitle;
          }
          if (resolved?.state) {
            matchedRealRun.coordinatorState = resolved.state;
          }
          if (resolved?.workspaceId && !matchedRealRun.coordinatorWorkspaceId) {
            matchedRealRun.coordinatorWorkspaceId = resolved.workspaceId;
          }
        }
      } else {
        remainingPending.push(pending);
      }
    }
    pendingLaunches.length = 0;
    pendingLaunches.push(...remainingPending);

    const placeholders: OrchestrationRunSummary[] = [...pendingLaunches]
      .sort((a, b) => b.launchedAt - a.launchedAt)
      .map((pending) => {
        const resolved = pending.chatRef ? deps.chatRegistry.resolveChatByRef(pending.chatRef) : null;
        return {
          runId: `${PENDING_COORDINATOR_RUN_PREFIX}${pending.id}`,
          objective: `编排领队已启动：${pending.objective}`,
          createdAt: new Date(pending.launchedAt).toISOString(),
          updatedAt: new Date(pending.launchedAt).toISOString(),
          ...(pending.chatRef ? { coordinatorChatRef: pending.chatRef } : {}),
          ...(resolved?.title || pending.chatTitle ? { coordinatorTitle: resolved?.title || pending.chatTitle } : {}),
          coordinatorState: resolved?.state ?? 'working',
          ...(resolved?.workspaceId || pending.workspaceId
            ? { coordinatorWorkspaceId: resolved?.workspaceId || pending.workspaceId }
            : {}),
          tasks: pending.ticketKeys.map((k, idx) => ({
            id: `pending-task-${idx + 1}`,
            title: `[#${k}] 等待领队创建任务`,
            status: 'pending',
            ticketKey: k,
          })),
          workers: [],
          gates: [],
          counts: {
            totalTasks: pending.ticketKeys.length,
            completedTasks: 0,
            failedTasks: 0,
            activeWorkers: 0,
            pendingGates: 0,
          },
        };
      });

    // Keep original run-list order (newest first), surfacing runs with pending gates, active workers,
    // and non-settled runs before settled historical runs.
    const orderIdx = new Map(filteredRuns.map((r, i) => [String(r.id ?? ''), i]));
    expanded.sort((a, b) => {
      if (a.counts.pendingGates !== b.counts.pendingGates) return b.counts.pendingGates - a.counts.pendingGates;
      if (a.counts.activeWorkers !== b.counts.activeWorkers) return b.counts.activeWorkers - a.counts.activeWorkers;
      const aSettled = isSettledRunForCache(a, at) ? 1 : 0;
      const bSettled = isSettledRunForCache(b, at) ? 1 : 0;
      if (aSettled !== bSettled) return aSettled - bSettled;
      return (orderIdx.get(a.runId) ?? 0) - (orderIdx.get(b.runId) ?? 0);
    });

    const runs = [...placeholders, ...expanded];
    const totalActiveWorkers = expanded.reduce((acc, r) => acc + r.counts.activeWorkers, 0);
    const totalPendingGates = expanded.reduce((acc, r) => acc + r.counts.pendingGates, 0);

    const data: OrchestrationSnapshotData = {
      at,
      available: true,
      runs,
      totalActiveWorkers,
      totalPendingGates,
      tarDetected,
    };

    const prevSig = cachedSnapshot
      ? `${cachedSnapshot.totalPendingGates}:${cachedSnapshot.totalActiveWorkers}:${cachedSnapshot.runs.length}`
      : '';
    const nextSig = `${data.totalPendingGates}:${data.totalActiveWorkers}:${data.runs.length}`;
    cachedSnapshot = data;

    lastSnapshotHadActive = totalActiveWorkers > 0 || totalPendingGates > 0;
    if (lastSnapshotHadActive) {
      deps.onActiveSnapshot?.();
    }
    if (prevSig !== nextSig) {
      deps.onSnapshotChanged?.(data);
    }

    if (deps.notifications) {
      await deps.notifications.observeOrchestrationSnapshot(data).catch(() => {});
    }

    return data;
  }

  async function workerRead(req: OrchestrationWorkerReadRequest): Promise<OrchestrationWorkerReadResult> {
    const dispatchId = typeof req?.dispatchId === 'string' ? req.dispatchId.trim() : '';
    if (!dispatchId) {
      return { ok: false, dispatchId: '', messages: [], message: 'dispatchId is required' };
    }
    const res = await readOrchestrationWorkerViaCli(
      { dispatchId, limit: req.limit ?? 20, cursor: req.cursor },
      deps.cliDeps,
    );
    if (!res.ok) {
      return { ok: false, dispatchId, messages: [], message: res.message };
    }
    const statusObj =
      res.result.status && typeof res.result.status === 'object'
        ? (res.result.status as Record<string, unknown>)
        : null;
    const transcriptObj =
      res.result.transcript && typeof res.result.transcript === 'object'
        ? (res.result.transcript as Record<string, unknown>)
        : null;
    const nextCursor =
      typeof transcriptObj?.nextCursor === 'string'
        ? transcriptObj.nextCursor
        : typeof res.result.cursor === 'string'
          ? res.result.cursor
          : null;
    return {
      ok: true,
      dispatchId,
      ...(typeof res.result.source === 'string' ? { source: res.result.source } : {}),
      provider: typeof res.result.provider === 'string' ? res.result.provider : null,
      ...(typeof statusObj?.worker === 'string' ? { workerState: statusObj.worker } : {}),
      ...(typeof statusObj?.liveness === 'string' ? { liveness: statusObj.liveness } : {}),
      messages: parseWorkerMessages(res.result),
      nextCursor,
    };
  }

  async function workerStop(dispatchId: string): Promise<OrchestrationWorkerActionResult> {
    const id = dispatchId.trim();
    if (!id) return { ok: false, dispatchId: '', action: 'stop', status: 'invalid_input', message: 'dispatchId is required' };
    const res = await stopOrchestrationWorkerViaCli(id, deps.cliDeps);
    if (!res.ok) {
      return { ok: false, dispatchId: id, action: 'stop', status: res.errorCode ?? res.reason, message: res.message };
    }
    invalidateCacheForDispatch(id);
    const status = typeof res.result.status === 'string' ? res.result.status : 'stopped';
    return { ok: true, dispatchId: id, action: 'stop', status, message: `已停机（${status}）` };
  }

  async function workerRelease(dispatchId: string): Promise<OrchestrationWorkerActionResult> {
    const id = dispatchId.trim();
    if (!id) return { ok: false, dispatchId: '', action: 'release', status: 'invalid_input', message: 'dispatchId is required' };
    const res = await releaseOrchestrationWorkerViaCli(id, deps.cliDeps);
    if (!res.ok) {
      return { ok: false, dispatchId: id, action: 'release', status: res.errorCode ?? res.reason, message: res.message };
    }
    invalidateCacheForDispatch(id);
    const status = typeof res.result.status === 'string' ? res.result.status : 'released';
    return { ok: true, dispatchId: id, action: 'release', status, message: `已释放（${status}）` };
  }

  async function steer(req: OrchestrationSteerRequest): Promise<OrchestrationSteerResult> {
    const runId = typeof req?.runId === 'string' ? req.runId.trim() : '';
    const text = typeof req?.text === 'string' ? req.text.trim() : '';
    if (!runId || !text) {
      return { ok: false, status: 'invalid_input', runId, message: 'runId and text are required' };
    }
    let coord: RegisteredChatRecord | null = null;
    if (runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
      const pendingId = runId.slice(PENDING_COORDINATOR_RUN_PREFIX.length);
      const pending = pendingLaunches.find((p) => p.id === pendingId);
      if (pending?.chatRef) {
        coord = deps.chatRegistry.resolveChatByRef(pending.chatRef);
      }
    } else {
      coord = deps.chatRegistry.resolveChatByRun(runId);
    }
    if (!coord && !runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)) {
      // Try one quick refresh against live agent list + run-show to resolve coordinator chat.
      const [showRes, agentsRes] = await Promise.all([
        showOrchestrationRunViaCli(runId, deps.cliDeps),
        listLiveAgentsViaCli({}, deps.cliDeps),
      ]);
      if (agentsRes.ok) {
        for (const a of agentsRes.agents) {
          if (a.kind === 'chat') {
            const cleanId = stripOrcaSessionPrefix(a.orcaSessionId) || a.orcaSessionId;
            deps.chatRegistry.registerChat({
              orcaSessionId: cleanId,
              title: a.title,
              agent: a.agent,
              state: a.state,
              workspaceId: a.worktreeId,
              workspaceName: a.workspace,
              paneKey: a.paneKey,
              updatedAt: a.updatedAt,
            });
          }
        }
      }
      const runObj =
        showRes.ok && showRes.result.run && typeof showRes.result.run === 'object'
          ? (showRes.result.run as Record<string, unknown>)
          : null;
      const handle = typeof runObj?.coordinator_handle === 'string' ? runObj.coordinator_handle : '';
      const objective = typeof runObj?.objective === 'string' ? runObj.objective : '';
      coord = resolveCoordinatorChat(runId, handle, objective);
      if (coord) deps.chatRegistry.bindChatToRun(coord.chatRef, runId);
    }

    if (!coord) {
      return {
        ok: false,
        status: 'no_coordinator',
        runId,
        message: '未找到该 Run 对应的活跃领队 Chat（若领队为终端会话或已关闭，请在其所属工作区中直接操作）',
      };
    }

    let messageForCoordinator: string;
    if (req.kind === 'gate_resolution' && req.gateId) {
      messageForCoordinator = [
        `[Deck 人工裁决 · Run ${runId}]`,
        `请立即执行以下命令解除 Decision Gate \`${req.gateId}\` 并继续推进编排：`,
        `\`orca orchestration gate-resolve --id ${req.gateId} --resolution "${text.replace(/"/g, '\\"')}"\``,
      ].join('\n');
    } else if (req.kind === 'worker_guidance' && req.dispatchId) {
      messageForCoordinator = [
        `[Deck 人工引导 · Run ${runId} · Dispatch ${req.dispatchId}]`,
        `请通过 \`orca orchestration send --to dispatch:${req.dispatchId}\` 向该 Worker 转达以下指示：`,
        text,
      ].join('\n');
    } else {
      messageForCoordinator = `[Deck 人工指示 · Run ${runId}]\n${text}`;
    }

    const sent = await sendChatMessageViaCli(
      {
        orcaSessionId: coord.orcaSessionId,
        text: messageForCoordinator,
        now: req.now === true,
      },
      deps.cliDeps,
    );
    if (!sent.ok) {
      return {
        ok: false,
        status: 'relay_failed',
        runId,
        chatRef: coord.chatRef,
        message: sent.message,
      };
    }
    settledRunCache.delete(runId);
    return {
      ok: true,
      status: 'sent',
      runId,
      chatRef: coord.chatRef,
      ...(sent.requestId ? { requestId: sent.requestId } : {}),
      message: '已转达给编排领队 Chat',
    };
  }

  return {
    launch,
    snapshot,
    getCachedSnapshot: () => cachedSnapshot,
    workerRead,
    workerStop,
    workerRelease,
    steer,
    hasBackgroundWatchNeed,
  };
}
