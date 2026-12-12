import crypto from 'node:crypto';
import { buildOrcaDispatchCommand } from './orca-dispatcher.js';
import { resolveOrcaCliCommand } from './orca-catalog.js';

export const VALID_WORKSPACES = Object.freeze(['inherit', 'share', 'branch']);

export const READONLY_GUARDRAIL_LINE =
  '- 只读护栏（提示词级护栏，非 OS/宿主强制禁写）：严格按 Workspace File Manifest 精确路径读取文件，禁止盲猜路径或修改代码；缺路径立即回报。';

// Path a person swaps for the real spec file; it must not read as a shell redirect or glob
export const SPEC_FILE_PLACEHOLDER = './task-spec.md';

const BARE_SAFE_ARG_RE = /^[A-Za-z0-9_.\/:@+=,-]+$/;

export function shellQuoteArg(arg) {
  const text = String(arg ?? '');
  if (text && BARE_SAFE_ARG_RE.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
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

export function suggestSubagentTypeName(keyOrSlug) {
  const raw = String(keyOrSlug ?? '');
  const cleaned = raw
    .toLowerCase()
    .replace(/\//g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  const parts = cleaned.split('-');
  const deduped = parts.length >= 2 && parts[0] === parts[1]
    ? parts.slice(1).join('-')
    : cleaned;

  const hasNonAscii = /[^\x00-\x7F]/.test(raw);
  let base;
  if (hasNonAscii || !deduped) {
    const shortHash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 6);
    base = deduped ? `${deduped}-${shortHash}` : `member-${shortHash}`;
  } else {
    base = deduped;
  }

  return base.startsWith('tar-') ? base : `tar-${base}`;
}

export function suggestSubagentRole(member) {
  const name = typeof member?.name === 'string' ? member.name.trim() : '';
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

export function recommendWorkspace(member, { workspaceMode } = {}) {
  if (typeof workspaceMode === 'string' && VALID_WORKSPACES.includes(workspaceMode)) {
    return workspaceMode;
  }
  const explicitWorkspace = typeof member?.workspace === 'string' ? member.workspace.trim() : '';
  if (VALID_WORKSPACES.includes(explicitWorkspace)) {
    return explicitWorkspace;
  }
  const slug = String(member?.slug ?? '');
  if (READONLY_SLUG_PATTERNS.some((re) => re.test(slug))) {
    return 'inherit';
  }
  if (isImplementationMember(member)) {
    return 'share';
  }
  return 'inherit';
}

export function recommendWriteTools(member, { enableWriteTools } = {}) {
  if (typeof enableWriteTools === 'boolean') return enableWriteTools;
  const explicitWrite = parseOptionalBool(member?.writeTools);
  if (explicitWrite !== null) return explicitWrite;
  const slug = String(member?.slug ?? '');
  if (READONLY_SLUG_PATTERNS.some((re) => re.test(slug))) return false;
  return isImplementationMember(member);
}

export function buildSubagentSystemPrompt({
  member,
  personaMarkdown = '',
  enableWriteTools = true,
} = {}) {
  const title = member?.name ? `${member.name} (${member.key})` : (member?.key ?? 'Team Member');
  const persona = String(personaMarkdown ?? '').trim() || `You are acting as ${title}.`;

  if (enableWriteTools === false) {
    return [
      `# 团队成员身份：${title}`,
      '',
      persona,
      '',
      '## 团队协作守则',
      '- 严格限定在领队分配的目标与文件范围内分析，遇到阻塞立即如实汇报，不臆测绕过。',
      '- 完成后向领队提交精炼结构化回报：1) 核心结论摘要；2) 关键证据；3) 遗留风险或待确认项。',
      READONLY_GUARDRAIL_LINE,
    ].join('\n');
  }

  return [
    `# 团队成员身份：${title}`,
    '',
    persona,
    '',
    '## 团队协作守则',
    '- 严格限定在领队分配的目标与文件范围内开展工作，不越界改动无关代码。',
    '- 涉及代码或配置变更时，必须运行对应验证命令并附实测输出；遇到阻塞立即如实汇报，不臆测绕过。',
    '- 完成后向领队提交精炼结构化回报：1) 产出与改动摘要；2) 验证命令与结果；3) 遗留风险或待确认项。',
  ].join('\n');
}

export function buildSubagentTaskPrompt({
  taskDescription = '',
  files = [],
  constraints = [],
  acceptanceCriteria = [],
  dependencyContext = '',
  workspaceManifest = null,
} = {}) {
  const taskText = String(taskDescription ?? '').trim() || '（请在此明确本次子任务的具体目标）';

  const lines = [
    '## 本次子任务',
    '',
    `- **任务目标**：${taskText}`,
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
    lines.push('', '## 验收标准', ...acceptanceCriteria.map((c) => `- ${c}`));
  }

  if (workspaceManifest && workspaceManifest.injected === true) {
    lines.push('', '## Workspace File Manifest');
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

export function buildOrcaDispatchSpec({
  member,
  personaMarkdown = '',
  taskDescription = '',
  orcaAgent = 'claude',
  model = 'auto',
  effort = 'auto',
  worktreeMode = 'current',
  workspaceMode,
  enableWriteTools,
  files = [],
  constraints = [],
  acceptanceCriteria = [],
  dependencyContext = '',
  workspaceManifest = null,
  typeName: explicitTypeName = '',
  cliCommand = resolveOrcaCliCommand(),
  taskTitle = '',
} = {}) {
  const defaultWriteTools = recommendWriteTools(member);
  const writeTools = recommendWriteTools(member, { enableWriteTools });
  const baseTypeName = suggestSubagentTypeName(member?.key || member?.slug || 'member');
  const typeName = (typeof explicitTypeName === 'string' && explicitTypeName.trim())
    ? explicitTypeName.trim()
    : (defaultWriteTools === false && writeTools === true && !baseTypeName.endsWith('-rw')
        ? `${baseTypeName}-rw`
        : baseTypeName);

  const role = suggestSubagentRole(member);
  const workspace = recommendWorkspace(member, { workspaceMode });
  const resolvedWorktreeMode = worktreeMode === 'new-child' && writeTools
    ? 'new-child'
    : (writeTools && workspace !== 'inherit' ? 'new-child' : 'current');

  const systemPrompt = buildSubagentSystemPrompt({
    member,
    personaMarkdown,
    enableWriteTools: writeTools,
  });
  const taskPrompt = buildSubagentTaskPrompt({
    taskDescription,
    files,
    constraints,
    acceptanceCriteria,
    dependencyContext,
    workspaceManifest,
  });

  const combinedPrompt = `${systemPrompt}\n\n---\n\n${taskPrompt}`;
  const supervisedCli = buildOrcaDispatchCommand({
    agent: orcaAgent,
    model,
    effort,
    worktreeMode: resolvedWorktreeMode,
    supervised: true,
    specFile: SPEC_FILE_PLACEHOLDER,
    taskTitle,
    cliCommand,
  });

  return {
    typeName,
    role,
    recommendedWorkspace: workspace,
    recommendedWorktreeMode: resolvedWorktreeMode,
    recommendedDispatchMode: resolvedWorktreeMode === 'new-child' ? 'worktree' : 'launch',
    enableWriteTools: writeTools,
    orcaAgent,
    model,
    effort,
    supervisedCommandHint: [supervisedCli.command, ...supervisedCli.args].map(shellQuoteArg).join(' '),
    supervisedCommandNotes: [
      `将 ${shellQuoteArg(SPEC_FILE_PLACEHOLDER)} 替换为写入 combinedPrompt 的规格文件路径后执行。`,
      ...supervisedCli.warnings,
    ],
    systemPrompt,
    taskPrompt,
    combinedPrompt,
  };
}
