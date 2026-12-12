export const TAR_PROMPT_MARKER = '[Team Agent Router]';
export const SUBAGENT_IDENTITY_MARKER = '# 团队成员身份：';

export const LEAD_ACTIVATION_MESSAGE =
  '[Team Agent Router] 团队模式已开启：请作为领队先用 tar_catalog_search / tar_resolve_member(tasks[]) 规划波次与写冲突，再按三轨路由通过 tar_dispatch（Orca agent.launch / workspace.create）并行派发专业成员，主会话专注拆解、核对与汇总。';

const MENTION_RE = /(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)(?![\w/:@-]|\.\w)/gi;

export function extractDirectMentions(rawInput, { maxMentions = 4 } = {}) {
  if (typeof rawInput !== 'string' || !rawInput.includes('@') || !rawInput.includes('/')) {
    return [];
  }
  const stripped = rawInput.replace(/```[\s\S]*?```|(`+)[^`\n]*\1/g, ' ');
  const seen = new Set();
  for (const match of stripped.matchAll(MENTION_RE)) {
    seen.add(`@${match[1].toLowerCase()}`);
    if (seen.size >= maxMentions) break;
  }
  return [...seen];
}

export const PROMPT_INPUT_KIND_ORCHESTRATION = 'orchestration';

function normalizeInputKind(inputKind) {
  return typeof inputKind === 'string' ? inputKind.trim().toLowerCase() : '';
}

/**
 * Pure pre-check: decide from the prompt alone whether the gate can be skipped
 * before any host call (status lookup, workspace resolution) is made.
 */
export function shouldBypassPromptGate(prompt, { inputKind } = {}) {
  if (typeof prompt === 'string'
    && (prompt.includes(TAR_PROMPT_MARKER) || prompt.includes(SUBAGENT_IDENTITY_MARKER))) {
    return { bypass: true, reason: 'already_stamped' };
  }
  if (normalizeInputKind(inputKind) === PROMPT_INPUT_KIND_ORCHESTRATION) {
    return { bypass: true, reason: 'orchestration_worker' };
  }
  return { bypass: false, reason: 'not_stamped' };
}

export function evaluatePromptGate({
  prompt = '',
  teamModeEnabled = false,
  inputKind = '',
} = {}) {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return { injected: false, prompt, mentions: [], reason: 'empty' };
  }
  const precheck = shouldBypassPromptGate(prompt, { inputKind });
  if (precheck.reason === 'already_stamped') {
    return { injected: false, prompt, mentions: [], reason: 'already-marked' };
  }
  if (precheck.reason === 'orchestration_worker') {
    return { injected: false, prompt, mentions: [], reason: precheck.reason };
  }

  if (teamModeEnabled) {
    return {
      injected: true,
      prompt: `${LEAD_ACTIVATION_MESSAGE}\n\n${prompt}`,
      mentions: [],
      reason: 'team-mode',
    };
  }

  const mentions = extractDirectMentions(prompt);
  if (mentions.length > 0) {
    const header = `${TAR_PROMPT_MARKER} 单轮点名 ${mentions.join(' ')}：若为角色调度请先用 tar_resolve_member 查配并用 tar_dispatch 按轨派发；若非角色调度请忽略正常作答。`;
    return {
      injected: true,
      prompt: `${header}\n\n${prompt}`,
      mentions,
      reason: 'direct-mention',
    };
  }

  return { injected: false, prompt, mentions: [], reason: 'inactive' };
}
