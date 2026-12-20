import crypto from 'node:crypto';
import {
  buildOrchestrationRetryCommand,
  buildOrchestrationRunCreateCommand,
  buildOrchestrationTaskCreateCommand,
  buildOrchestrationWorkerStartCommand,
} from './orca-dispatcher.js';
import { resolveOrcaCliCommand } from './orca-catalog.js';
import { evaluateRouteFidelity } from './routing.js';

export const TAR_META_VERSION = 2;
export const SUPPORTED_TAR_META_VERSIONS = Object.freeze([1, 2]);
export const TAR_META_MAX_BYTES = 1024;
export const TAR_META_LINE_RE = /^<!-- TAR-META: (\{.*\}) -->$/;

export const FAILOVER_PLAYBOOK_LINES = Object.freeze([
  '1. 失败取证：先执行 orca orchestration worker-show --dispatch <id> --json --full 与 worker-read --dispatch <id> --json --limit 10（或查 Run Mailbox escalation），提取结构化 blocks[].failure。',
  '2. uncertain 禁盲重：starting / start_unknown / outcome_unknown / unverifiable / providerRetrying / modelWait 严禁执行 --retry-of 或上报冷却。',
  '3. 先报冷却再重试：确认额度/429/模型不可用/认证余额异常后先调 tar_config(action="cooldown_set", ...)，再执行 fallbackCandidates[].retryCommand（仅报 worker_workspace_gone 才改用 retryRecreateWorktreeCommand）。',
  '4. 终端清理：自然 failed 且 owned 终端由 Orca U0/W0 异步释放；若经 worker-abandon、放弃重试或回执提示残留，须显式执行 orca orchestration worker-release --dispatch <id>。',
  '5. 3 次熔断止损：failure_count >= 3（circuit_broken）按 Task 跨 Agent 累加，触发后严禁自动 task-create 绕过，须向用户升级或发起 Decision Gate；下波前先查 tar_status(view="routing_health")。',
]);

export const READONLY_GUARDRAIL_LINE =
  '- 只读护栏（提示词级守则，非宿主强制禁写）：严格按 Readonly Workspace Manifest 真实路径读取文件，禁止盲猜路径或修改代码；缺路径立即回报。';

const BARE_SAFE_ARG_RE = /^[A-Za-z0-9_.\/:@+=,-]+$/;

export function shellQuoteArg(arg) {
  const text = String(arg ?? '');
  if (text && BARE_SAFE_ARG_RE.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export function formatShellCommand(command, args = []) {
  return [command, ...args].map(shellQuoteArg).join(' ');
}

const IMPLEMENTATION_DIVISIONS = new Set([
  'engineering',
  'game-development',
  'spatial-computing',
]);

const READONLY_SLUG_PATTERNS = [
  /review/i,
  /audit/i,
  /analyst/i,
  /research/i,
  /planner/i,
  /strateg/i,
  /architect/i,
  /advisor/i,
  /critic/i,
  /checker/i,
  /orchestrator/i,
];

function parseOptionalBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
  }
  return null;
}

function sanitizeSingleLine(raw, maxLen = 120) {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<!--|-->/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : cleaned;
}

export function suggestRoleName(member) {
  const name = typeof member?.name === 'string' ? sanitizeSingleLine(member.name, 64) : '';
  if (name) return name;

  const slug = String(member?.slug ?? 'specialist')
    .replace(/^[a-z]+-/, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .slice(0, 4)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
  return slug || 'Team Specialist';
}

export function isImplementationMember(member) {
  const explicit = parseOptionalBool(member?.implementation);
  if (explicit !== null) return explicit;
  const division = String(member?.division ?? '').toLowerCase();
  return IMPLEMENTATION_DIVISIONS.has(division);
}

export function recommendWriteTools(member, { enableWriteTools } = {}) {
  if (typeof enableWriteTools === 'boolean') return enableWriteTools;
  const explicitWrite = parseOptionalBool(member?.writeTools);
  if (explicitWrite !== null) return explicitWrite;
  const slug = String(member?.slug ?? '');
  if (READONLY_SLUG_PATTERNS.some((re) => re.test(slug))) return false;
  return isImplementationMember(member);
}

export function recommendWorkspaceIsolation(member, { workspaceIsolation } = {}) {
  if (workspaceIsolation === 'current' || workspaceIsolation === 'new-child') {
    return workspaceIsolation;
  }
  const slug = String(member?.slug ?? '');
  if (READONLY_SLUG_PATTERNS.some((re) => re.test(slug))) {
    return 'current';
  }
  return isImplementationMember(member) ? 'new-child' : 'current';
}

/**
 * Format compact single-line `<!-- TAR-META: {...} -->` comment (strictly <= 1 KiB, v: 2)
 * placed on line 2 of every materialized `--spec-file` (ADR-0007 §5.1).
 * Drops `personaSha256` and carries minimal failover provenance (`plannedPrimaryAgent`,
 * `selectedAgent`, `selectedModel`, `selectedEffort`, `routingDecision`, `hopIndex`).
 */
export function formatTarMetaComment({
  planId = '',
  planTaskId = '',
  roleKey = '',
  track = 'balanced',
  isolation = 'current',
  writeTools = false,
  plannedPrimaryAgent = '',
  selectedAgent = '',
  selectedModel = '',
  selectedEffort = '',
  routingDecision = 'primary',
  hopIndex = 0,
  // Legacy v1 caller convenience fallbacks
  plannedAgent = '',
  plannedModel = '',
  plannedEffort = '',
} = {}) {
  const cleanStr = (v, max = 160) => sanitizeSingleLine(v, max);
  const resolvedSelectedAgent = cleanStr(selectedAgent || plannedAgent || plannedPrimaryAgent, 48) || 'claude';
  const resolvedPrimaryAgent = cleanStr(plannedPrimaryAgent || plannedAgent || resolvedSelectedAgent, 48) || resolvedSelectedAgent;
  const resolvedSelectedModel = cleanStr(selectedModel || plannedModel, 160) || 'auto';
  const resolvedSelectedEffort = cleanStr(selectedEffort || plannedEffort, 32) || 'auto';
  const resolvedDecision = cleanStr(routingDecision, 32) || 'primary';
  const resolvedHopIndex = Number.isInteger(hopIndex) && hopIndex >= 0 ? hopIndex : 0;

  const payload = {
    v: TAR_META_VERSION,
    planId: cleanStr(planId, 80),
    planTaskId: cleanStr(planTaskId, 80),
    roleKey: cleanStr(roleKey, 128),
    track: cleanStr(track, 32) || 'balanced',
    isolation: isolation === 'new-child' ? 'new-child' : 'current',
    writeTools: Boolean(writeTools),
    plannedPrimaryAgent: resolvedPrimaryAgent,
    selectedAgent: resolvedSelectedAgent,
    selectedModel: resolvedSelectedModel,
    selectedEffort: resolvedSelectedEffort,
    routingDecision: resolvedDecision,
    hopIndex: resolvedHopIndex,
  };

  let line = `<!-- TAR-META: ${JSON.stringify(payload)} -->`;
  if (Buffer.byteLength(line, 'utf8') > TAR_META_MAX_BYTES) {
    payload.selectedModel = payload.selectedModel.slice(0, 64);
    payload.roleKey = payload.roleKey.slice(0, 64);
    payload.planTaskId = payload.planTaskId.slice(0, 48);
    payload.planId = payload.planId.slice(0, 48);
    line = `<!-- TAR-META: ${JSON.stringify(payload)} -->`;
  }
  return { payload, line };
}

/**
 * Parse `<!-- TAR-META: {...} -->` from a materialized spec-file or `orca orchestration brief` text.
 * Backward-compatible with `v: 1` (v0.4) and `v: 2` (v0.5).
 */
export function parseTarMetaFromSpec(markdown) {
  if (typeof markdown !== 'string' || !markdown) return null;
  const lines = markdown.split(/\r?\n/);
  // Line 2 (index 1) is the canonical location; check lines 0..5 defensively in case of host prefix
  const limit = Math.min(lines.length, 6);
  for (let i = 0; i < limit; i += 1) {
    const match = TAR_META_LINE_RE.exec(lines[i].trim());
    if (!match) continue;
    try {
      const parsed = JSON.parse(match[1]);
      if (
        parsed
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && SUPPORTED_TAR_META_VERSIONS.includes(parsed.v)
      ) {
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function buildCollaborationGuardrailsSection({ writeTools = false, standalone = false } = {}) {
  const lines = ['## Collaboration Guardrails'];
  if (standalone) {
    lines.push(
      '- 本会话为面板本地独立专业会话（Quick Dispatch），严格限定在指定目标与文件范围内开展工作，不越界改动无关代码。',
      '- 完成后提交精炼结构化结论：1) 核心结论/改动摘要；2) 验证命令与实测证据；3) 遗留风险与待决项。',
    );
  } else {
    lines.push(
      '- 严格遵循宿主注入的 Orchestration Preamble 与本任务范围边界；遇阻塞通过 `orca orchestration ask` 或 `escalation` 如实回报，不臆测绕过。',
      '- 完成后按宿主约定执行 `worker_done`（`--body` 保持三句摘要：做了什么、发现什么、剩余什么），并在正文中给出结构化交付：1) 核心结论/改动摘要；2) 验证命令与实测证据；3) 遗留风险与待决项。',
    );
  }
  if (!writeTools) {
    lines.push(READONLY_GUARDRAIL_LINE);
  } else {
    lines.push('- 涉及代码或配置变更时，必须运行对应验证命令并附实测输出；不越界改动无关模块。');
  }
  return lines.join('\n');
}

function buildTaskScopeSection({
  taskDescription = '',
  files = [],
  constraints = [],
  acceptanceCriteria = [],
  dependencyContext = '',
  workspaceManifest = null,
} = {}) {
  const taskText = String(taskDescription ?? '').trim() || '（请在此明确本次任务的具体目标）';
  const lines = [
    '## Task Scope',
    `- **目标**：${taskText}`,
  ];

  if (Array.isArray(files) && files.length > 0) {
    lines.push(`- **文件范围**：${files.map((f) => `\`${f}\``).join('、')}`);
  }
  if (Array.isArray(constraints) && constraints.length > 0) {
    lines.push(`- **硬约束**：${constraints.join('；')}`);
  }
  const depText = typeof dependencyContext === 'string' ? dependencyContext.trim() : '';
  if (depText) {
    lines.push(`- **前置依赖上下文**：${depText}`);
  }

  if (Array.isArray(acceptanceCriteria) && acceptanceCriteria.length > 0) {
    lines.push('', '## Acceptance Criteria', ...acceptanceCriteria.map((c) => `- ${c}`));
  }

  if (workspaceManifest && workspaceManifest.injected === true) {
    lines.push('', '## Readonly Workspace Manifest');
    if (Array.isArray(workspaceManifest.files) && workspaceManifest.files.length > 0) {
      lines.push(...workspaceManifest.files);
    }
    if (Array.isArray(workspaceManifest.missingHintFiles) && workspaceManifest.missingHintFiles.length > 0) {
      lines.push(`- 未命中或已忽略路径：${workspaceManifest.missingHintFiles.map((f) => `\`${f}\``).join('、')}`);
    }
    if (workspaceManifest.truncated) {
      lines.push(`（清单已截断 [${workspaceManifest.truncatedReason || 'budget'}]，缺路径请直接回报，勿盲猜）`);
    }
  }

  return lines.join('\n');
}

/**
 * Compile canonical v0.5 `--spec-file` markdown (ADR-0007 §5.1):
 * - Line 1: `# [<Role Name>] <Concise Task Title>` (clean single-line title for Orca Task title)
 * - Line 2: `<!-- TAR-META: {...} -->` (compact single-line JSON v2 <= 1 KiB, zero `personaSha256`)
 * - Body: Role Persona, Collaboration Guardrails, Task Scope, Acceptance Criteria, optional Readonly Workspace Manifest.
 */
export function buildPlanSpecFile({
  planId,
  planTaskId,
  member,
  personaMarkdown = '',
  taskTitle = '',
  taskDescription = '',
  track = 'balanced',
  plannedPrimaryAgent = '',
  selectedAgent = '',
  selectedModel = '',
  selectedEffort = '',
  routingDecision = 'primary',
  hopIndex = 0,
  // Legacy v1 caller convenience fallbacks
  plannedAgent = 'claude',
  plannedModel = 'auto',
  plannedEffort = 'auto',
  isolation = 'current',
  writeTools = false,
  files = [],
  constraints = [],
  acceptanceCriteria = [],
  dependencyContext = '',
  workspaceManifest = null,
} = {}) {
  const roleKey = String(member?.key || member?.slug || 'builtin/implementer').trim();
  const roleName = suggestRoleName(member);
  const conciseTitle = sanitizeSingleLine(taskTitle || taskDescription || roleName, 96) || roleName;
  const fullTaskTitle = `[${roleName}] ${conciseTitle}`;
  const titleLine = `# ${fullTaskTitle}`;

  const resolvedPersona = String(personaMarkdown ?? '').trim()
    || `You are acting as ${roleName} (${roleKey}).`;

  const { payload: tarMeta, line: tarMetaLine } = formatTarMetaComment({
    planId,
    planTaskId,
    roleKey,
    track,
    isolation,
    writeTools,
    plannedPrimaryAgent: plannedPrimaryAgent || plannedAgent,
    selectedAgent: selectedAgent || plannedAgent,
    selectedModel: selectedModel || plannedModel,
    selectedEffort: selectedEffort || plannedEffort,
    routingDecision,
    hopIndex,
  });

  const sections = [
    `${titleLine}\n${tarMetaLine}`,
    `## Role Persona (\`${roleKey}\`)\n${resolvedPersona}`,
    buildCollaborationGuardrailsSection({ writeTools, standalone: false }),
    '---',
    buildTaskScopeSection({
      taskDescription,
      files,
      constraints,
      acceptanceCriteria,
      dependencyContext,
      workspaceManifest,
    }),
  ];

  const markdown = `${sections.join('\n\n')}\n`;
  const bytes = Buffer.byteLength(markdown, 'utf8');
  const lines = markdown.split('\n').length - 1;
  const sha256 = crypto.createHash('sha256').update(markdown, 'utf8').digest('hex');

  return {
    titleLine,
    taskTitle: fullTaskTitle,
    tarMeta,
    tarMetaLine,
    markdown,
    briefSummary: { bytes, lines, sha256 },
  };
}

/**
 * Compile standalone Role Brief for local desktop Panel Quick/Confirm Dispatch.
 */
export function buildRoleBrief({
  member,
  personaMarkdown = '',
  taskTitle = '',
  taskDescription = '',
  writeTools = false,
  files = [],
  constraints = [],
  acceptanceCriteria = [],
  dependencyContext = '',
  workspaceManifest = null,
} = {}) {
  const roleKey = String(member?.key || member?.slug || 'builtin/implementer').trim();
  const roleName = suggestRoleName(member);
  const conciseTitle = sanitizeSingleLine(taskTitle || taskDescription || roleName, 96) || roleName;
  const resolvedPersona = String(personaMarkdown ?? '').trim()
    || `You are acting as ${roleName} (${roleKey}).`;

  return [
    `# [${roleName}] ${conciseTitle}`,
    `## Role Persona (\`${roleKey}\`)\n${resolvedPersona}`,
    buildCollaborationGuardrailsSection({ writeTools, standalone: true }),
    '---',
    buildTaskScopeSection({
      taskDescription,
      files,
      constraints,
      acceptanceCriteria,
      dependencyContext,
      workspaceManifest,
    }),
  ].join('\n\n');
}

/**
 * Build ready-to-run Coordinator `orca orchestration` command templates for a planned task,
 * strictly enforcing ADR-0004 §4 `environmentCapability` boundaries.
 */
export function buildTaskOrchestrationCommands({
  planTaskId,
  taskTitle,
  specFilePath,
  agent,
  model = null,
  effort = null,
  isolation = 'current',
  runId = '',
  dependsOn = [],
  environmentCapability = null,
  cliCommand = resolveOrcaCliCommand(),
} = {}) {
  const hostKind = environmentCapability?.hostKind || 'local';
  const serverName = environmentCapability?.serverName || environmentCapability?.hostId || '';
  const hostId = environmentCapability?.hostId || 'local';

  // SSH cannot create new-child / new-top-level worktrees via worker-start
  if (hostKind === 'ssh' && isolation === 'new-child') {
    return {
      taskCreate: null,
      workerStartStandalone: null,
      workerStartFromTask: null,
      refusedReason: 'ssh_new_worktree_forbidden',
      notes: [
        'SSH 工作区禁止生成 `worker-start --worktree new-child` / `new-top-level`（Orca 无法在 SSH 目标上创建新 worktree）；请改用 `workspaceIsolation: "current"` 或改用配对 Orca 服务器 `--on <server>`。',
      ],
    };
  }

  const isPaired = hostKind === 'paired-server';
  const environment = isPaired ? '' : (hostKind === 'local' ? 'local' : hostId);
  const targetServer = isPaired ? serverName : '';
  const effectiveIsolation = isPaired ? 'new-child' : isolation;
  const taskIdPlaceholder = `<task_id_from_${planTaskId}>`;

  const depPlaceholders = Array.isArray(dependsOn) && dependsOn.length > 0
    ? dependsOn.map((dep) => `<task_id_from_${dep}>`)
    : [];

  const taskCreateBuilt = buildOrchestrationTaskCreateCommand({
    taskTitle,
    specFile: specFilePath,
    runId,
    dependsOn: depPlaceholders,
    environment,
    targetServer,
    cliCommand,
  });

  const standaloneBuilt = buildOrchestrationWorkerStartCommand({
    agent,
    model,
    effort,
    workspaceIsolation: effectiveIsolation,
    specFile: specFilePath,
    runId,
    taskTitle,
    dependsOn: depPlaceholders,
    environment,
    targetServer,
    cliCommand,
  });

  const fromTaskBuilt = buildOrchestrationWorkerStartCommand({
    agent,
    model,
    effort,
    workspaceIsolation: effectiveIsolation,
    taskId: taskIdPlaceholder,
    runId,
    environment,
    targetServer,
    cliCommand,
  });

  const notes = [];
  if (isPaired) {
    notes.push(
      `配对服务器禁止 --worktree current，已自动切换为 --on ${serverName} --worktree new-child --repo id:<repoId>；执行前请用 orca project setups --environment ${serverName} --json 确认 <repoId>，且确保规格中不含仅本机存在的路径或未推送提交。`,
    );
  }
  if (hostKind === 'ssh') {
    notes.push('SSH 远端工作区未做本地模型/Effort 校验，且禁止生成 new-child worktree。');
  }
  if (hostKind === 'wsl') {
    notes.push('WSL 工作区禁用面板 Quick Dispatch，请使用 Coordinator 原生 orca orchestration 编排。');
  }

  return {
    taskCreate: formatShellCommand(taskCreateBuilt.command, taskCreateBuilt.args),
    workerStartStandalone: formatShellCommand(standaloneBuilt.command, standaloneBuilt.args),
    workerStartFromTask: formatShellCommand(fromTaskBuilt.command, fromTaskBuilt.args),
    refusedReason: null,
    notes,
  };
}

/**
 * Compile ordered Path A `--retry-of` fallback candidate recipes (<= 3 hops, ADR-0007 §1.1 & §1.2).
 * - Evaluates `retryCommand` with `createsWorktree: false` so same-host reuse preserves `opencode --model`
 *   while `dsh` still strips `--model`/`--effort` and `claude` chatEfforts still step down.
 * - For `new-child` non-SSH tasks, also compiles `retryRecreateWorktreeCommand` evaluated with
 *   `createsWorktree: true` (stripping `opencode --model`/`--effort`), strictly annotated for
 *   `worker_workspace_gone` (`effectsApplied: false`) recovery only.
 */
export function buildFallbackCandidateRecipes({
  planTaskId,
  fallbackCandidates = [],
  compiledChain = null,
  isolation = 'current',
  runId = '',
  environmentCapability = null,
  agentCatalog = null,
  cliCommand = resolveOrcaCliCommand(),
} = {}) {
  const hostKind = environmentCapability?.hostKind || 'local';
  const serverName = environmentCapability?.serverName || environmentCapability?.hostId || '';
  const hostId = environmentCapability?.hostId || 'local';
  const isPaired = hostKind === 'paired-server';
  const environment = isPaired ? '' : (hostKind === 'local' ? 'local' : hostId);
  const targetServer = isPaired ? serverName : '';
  const effectiveIsolation = isPaired ? 'new-child' : (hostKind === 'ssh' ? 'current' : isolation);
  const taskIdPlaceholder = `<task_id_from_${planTaskId}>`;
  const allowRecreateWorktree = effectiveIsolation === 'new-child' && hostKind !== 'ssh';

  const hopsByIndex = new Map();
  if (Array.isArray(compiledChain?.hops)) {
    for (const h of compiledChain.hops) {
      if (h && Number.isInteger(h.hopIndex)) hopsByIndex.set(h.hopIndex, h);
    }
  }

  return (Array.isArray(fallbackCandidates) ? fallbackCandidates : [])
    .slice(0, 3)
    .map((cand) => {
      const chainHop = hopsByIndex.get(cand.hopIndex) || null;
      const requested = chainHop?.requested || {
        agent: cand.agent,
        model: cand.model,
        effort: cand.effort,
      };

      // Reuse-context fidelity (`createsWorktree: false`) for same-host / paired-server `--retry-of`
      const reuseFidelity = evaluateRouteFidelity({
        agent: requested.agent,
        model: requested.model,
        effort: requested.effort,
        workspaceIsolation: effectiveIsolation,
        executionPath: 'worker-start',
        createsWorktree: false,
        agentCatalog,
        taskId: planTaskId,
        hopIndex: cand.hopIndex,
      });

      const retryBuilt = buildOrchestrationRetryCommand({
        agent: reuseFidelity.agent,
        model: reuseFidelity.effectiveCliModel,
        effort: reuseFidelity.effectiveCliEffort,
        taskId: taskIdPlaceholder,
        retryOf: '<failed_dispatch_id>',
        runId,
        environment,
        targetServer,
        recreateWorktree: false,
        cliCommand,
      });

      let retryRecreateWorktreeCommand = null;
      let retryRecreateWorktreeNote = null;
      if (allowRecreateWorktree) {
        const recreateFidelity = evaluateRouteFidelity({
          agent: requested.agent,
          model: requested.model,
          effort: requested.effort,
          workspaceIsolation: 'new-child',
          executionPath: 'worker-start',
          createsWorktree: true,
          agentCatalog,
          taskId: planTaskId,
          hopIndex: cand.hopIndex,
        });
        const recreateBuilt = buildOrchestrationRetryCommand({
          agent: recreateFidelity.agent,
          model: recreateFidelity.effectiveCliModel,
          effort: recreateFidelity.effectiveCliEffort,
          taskId: taskIdPlaceholder,
          retryOf: '<failed_dispatch_id>',
          runId,
          environment,
          targetServer,
          recreateWorktree: true,
          cliCommand,
        });
        retryRecreateWorktreeCommand = formatShellCommand(recreateBuilt.command, recreateBuilt.args);
        retryRecreateWorktreeNote = '仅当 retryCommand 返回 worker_workspace_gone（effectsApplied: false）时使用（按 createsWorktree=true 评估保真）。';
      }

      return {
        hopIndex: cand.hopIndex,
        sourceLayer: cand.sourceLayer,
        agent: reuseFidelity.agent,
        model: reuseFidelity.effectiveCliModel || 'auto',
        effort: reuseFidelity.effectiveCliEffort || 'auto',
        statusAtPlanTime: cand.statusAtPlanTime,
        statusNote: cand.statusNote ?? null,
        retryCommand: formatShellCommand(retryBuilt.command, retryBuilt.args),
        retryRecreateWorktreeCommand,
        ...(retryRecreateWorktreeNote ? { retryRecreateWorktreeNote } : {}),
        fidelityAdjustments: reuseFidelity.fidelityAdjustments,
      };
    });
}

/**
 * Build top-level `orchestrationRecipe` for `tar_plan_team` responses (ADR-0004 §1.2, ADR-0007 §1.3).
 */
export function buildOrchestrationRecipe({
  objective = '',
  mode = 'single',
  runId = '',
  environmentCapability = null,
  cliCommand = resolveOrcaCliCommand(),
} = {}) {
  const hostKind = environmentCapability?.hostKind || 'local';
  const environment = hostKind === 'local' ? 'local' : (hostKind === 'paired-server' ? 'local' : environmentCapability?.hostId || 'local');
  const cleanObjective = sanitizeSingleLine(objective || 'Team Agent Router planned run', 120);

  const runCreateBuilt = buildOrchestrationRunCreateCommand({
    objective: cleanObjective,
    environment,
    cliCommand,
  });
  const readyCheckArgs = ['orchestration', 'task-list'];
  if (environment) readyCheckArgs.push('--environment', environment);
  if (runId) readyCheckArgs.push('--run', runId);
  readyCheckArgs.push('--ready', '--brief');

  const notes = [
    '必须由 Coordinator Chat / Terminal 在自身环境中直接执行，严禁通过 --from 冒充 Chat 身份（session_caller_chat_not_declarable）。',
  ];
  if (mode === 'batch-dag') {
    notes.push(
      '批量依赖任务：先执行 run-create，再按拓扑波次执行 task-create（将上游返回的真实 task_id 填入下游 --deps JSON 数组），每轮唤醒后用 task-list --ready 拉起就绪任务。',
    );
  } else {
    notes.push(
      '单任务可直接执行 workerStartStandalone（或先 run-create / task-create 再用 workerStartFromTask），直接复用已物化的 --spec-file 路径。',
    );
  }
  if (hostKind === 'paired-server') {
    const server = environmentCapability?.serverName || environmentCapability?.hostId || '<server>';
    notes.push(
      `配对服务器提醒：请先执行 orca project setups --environment ${server} --json 获取真实 <repoId> 并替换 --repo id:<repoId>；切勿在 --spec-file 中引用仅本机存在的未推送代码。`,
    );
  }
  if (hostKind === 'ssh') {
    notes.push(
      'SSH 目标限制：不支持 worker-start --worktree new-child/new-top-level，请保持 --worktree current；模型/Effort 可用性在远端未校验。',
    );
  }

  return {
    notes,
    runCreate: formatShellCommand(runCreateBuilt.command, runCreateBuilt.args),
    readyCheck: formatShellCommand(cliCommand, readyCheckArgs),
    failoverPlaybook: [...FAILOVER_PLAYBOOK_LINES],
  };
}
