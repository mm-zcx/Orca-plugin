import crypto from 'node:crypto';
import {
  buildOrchestrationRunCreateCommand,
  buildOrchestrationTaskCreateCommand,
  buildOrchestrationWorkerStartCommand,
} from './orca-dispatcher.js';
import { resolveOrcaCliCommand } from './orca-catalog.js';

export const TAR_META_VERSION = 1;
export const TAR_META_MAX_BYTES = 1024;
export const TAR_META_LINE_RE = /^<!-- TAR-META: (\{.*\}) -->$/;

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
 * Format compact single-line `<!-- TAR-META: {...} -->` comment (strictly <= 1 KiB, v: 1)
 * placed on line 2 of every materialized `--spec-file` (ADR-0004 §2.2 & §2.3).
 */
export function formatTarMetaComment({
  planId = '',
  planTaskId = '',
  roleKey = '',
  track = 'balanced',
  personaSha256 = '',
  isolation = 'current',
  writeTools = false,
  plannedAgent = 'claude',
  plannedModel = 'auto',
  plannedEffort = 'auto',
} = {}) {
  const cleanStr = (v, max = 160) => sanitizeSingleLine(v, max);
  const payload = {
    v: TAR_META_VERSION,
    planId: cleanStr(planId, 80),
    planTaskId: cleanStr(planTaskId, 80),
    roleKey: cleanStr(roleKey, 128),
    track: cleanStr(track, 32) || 'balanced',
    personaSha256: cleanStr(personaSha256, 64),
    isolation: isolation === 'new-child' ? 'new-child' : 'current',
    writeTools: Boolean(writeTools),
    plannedAgent: cleanStr(plannedAgent, 48) || 'claude',
    plannedModel: cleanStr(plannedModel, 160) || 'auto',
    plannedEffort: cleanStr(plannedEffort, 32) || 'auto',
  };

  let line = `<!-- TAR-META: ${JSON.stringify(payload)} -->`;
  if (Buffer.byteLength(line, 'utf8') > TAR_META_MAX_BYTES) {
    payload.plannedModel = payload.plannedModel.slice(0, 64);
    payload.roleKey = payload.roleKey.slice(0, 64);
    payload.planTaskId = payload.planTaskId.slice(0, 48);
    payload.planId = payload.planId.slice(0, 48);
    payload.personaSha256 = payload.personaSha256.slice(0, 16);
    line = `<!-- TAR-META: ${JSON.stringify(payload)} -->`;
  }
  return { payload, line };
}

/**
 * Parse `<!-- TAR-META: {...} -->` from a materialized spec-file or `orca orchestration brief` text.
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.v === TAR_META_VERSION) {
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
 * Compile canonical v0.4 `--spec-file` markdown (ADR-0004 §2.2):
 * - Line 1: `# [<Role Name>] <Concise Task Title>` (clean single-line title for Orca Task title)
 * - Line 2: `<!-- TAR-META: {...} -->` (compact single-line JSON <= 1 KiB)
 * - Body: Role Persona, Collaboration Guardrails, Task Scope, Acceptance Criteria, optional Readonly Workspace Manifest.
 */
export function buildPlanSpecFile({
  planId,
  planTaskId,
  member,
  personaMarkdown = '',
  personaSha256 = '',
  taskTitle = '',
  taskDescription = '',
  track = 'balanced',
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
  const computedPersonaSha = personaSha256
    || crypto.createHash('sha256').update(resolvedPersona, 'utf8').digest('hex');

  const { payload: tarMeta, line: tarMetaLine } = formatTarMetaComment({
    planId,
    planTaskId,
    roleKey,
    track,
    personaSha256: computedPersonaSha,
    isolation,
    writeTools,
    plannedAgent,
    plannedModel,
    plannedEffort,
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
    personaSha256: computedPersonaSha,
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
    notes.push('SSH 远端工作区未做本地模型/Effort 校验，且本机 agent.tool.after 与 agent.listSessions 不可观测。');
  }
  if (hostKind === 'wsl') {
    notes.push('WSL 工作区不触发本机 agent.tool.after Hook，建议依赖受监管 worker-read 获取完整观测。');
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
 * Build top-level `orchestrationRecipe` for `tar_plan_team` responses (ADR-0004 §1.2).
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
  };
}
