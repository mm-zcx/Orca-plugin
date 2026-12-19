export const RESPONSIBILITY_TRACKS = Object.freeze(['deep', 'balanced', 'execution']);

export const TRACK_ALIASES = Object.freeze({
  planning: 'balanced',
  main: 'balanced',
  standard: 'balanced',
  carbon: 'deep',
  neon: 'balanced',
  hydrogen: 'execution',
  fast: 'execution',
  heavy: 'deep',
  light: 'execution',
});

export const ORCA_AGENT_OPTIONS = Object.freeze([
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'dsh', label: 'DeepSeek Harness' },
  { value: 'gemini', label: 'Gemini CLI' },
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'pi', label: 'Pi Agent' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'copilot', label: 'GitHub Copilot' },
  { value: 'hermes', label: 'Hermes' },
  { value: 'kimi', label: 'Kimi' },
  { value: 'zcode', label: 'ZCode' },
]);

export const WORKTREE_MODES = Object.freeze(['current', 'new-child']);
export const WORKSPACE_ISOLATION_MODES = WORKTREE_MODES;
export const PI_MODEL_FORMAT_RE = /^[^/\s]+\/[^/\s]+$/;

export const DEFAULT_TRACK_PROFILES = Object.freeze({
  deep: Object.freeze({ agent: 'claude', model: 'auto', effort: 'high', worktreeMode: 'current' }),
  balanced: Object.freeze({ agent: 'claude', model: 'auto', effort: 'medium', worktreeMode: 'current' }),
  execution: Object.freeze({ agent: 'claude', model: 'auto', effort: 'low', worktreeMode: 'new-child' }),
});

export const TRACK_META = Object.freeze({
  deep: {
    label: '深度推理 (deep)',
    hint: '架构设计、大型重构、深层排障、安全审计、算法与复杂诊断',
    defaultWorktreeMode: 'current',
  },
  balanced: {
    label: '平衡主力 (balanced)',
    hint: '代码评审、方案规划、调研取证、复杂功能研发与数据分析',
    defaultWorktreeMode: 'current',
  },
  execution: {
    label: '高速执行 (execution)',
    hint: '功能实现、单测补齐、文档撰写、批量修改与并行子任务',
    defaultWorktreeMode: 'new-child',
  },
});

export const DEEP_PATTERNS = Object.freeze([
  /\barchitect(?:ure)?\b/i,
  /\bdebug(?:ger|ging)?\b/i,
  /\bdiagnos(?:is|tic|e)\b/i,
  /\baudit(?:or|ing)?\b/i,
  /\bsecurity\b/i,
  /\bmath(?:ematic(?:s|al|ian)?)?\b/i,
  /\bscien(?:ce|tific|tist)\b/i,
  /\balgorithm(?:ic|s)?\b/i,
  /\bcryptograph(?:y|ic|er)\b/i,
  /\bformal[-_ ]?verif(?:y|ication)\b/i,
  /\bmajor[-_ ]?refactor(?:ing)?\b/i,
  /架构/,
  /大型重构|架构重构|深度重构/,
  /安全审计|离线安全|安全漏洞|安全工程师/,
  /诊断|排障|排查|调试/,
  /科研|数学|算法|密码学|形式化验证/,
]);

export const BALANCED_PATTERNS = Object.freeze([
  /\breview(?:er|ing)?\b/i,
  /\bplan(?:ner|ning)?\b/i,
  /\bstrateg(?:y|ist|ic)\b/i,
  /\bcritic\b/i,
  /\badvis(?:or|er)\b/i,
  /\bevaluat(?:or|ion|e)\b/i,
  /\btriage\b/i,
  /\borchestrator\b/i,
  /\b(?:system[-_ ]design|tech[-_ ]spec|adr|rfc)\b/i,
  /\bdata[-_ ]?analy(?:sis|st|tics)\b/i,
  /\banalyst\b/i,
  /\bresearch(?:er|ing)?\b/i,
  /\bdeep[-_ ]?research\b/i,
  /审查|评审|审核|裁决|顾问/,
  /规划|策略|战略|方案设计|系统设计|技术选型|决策/,
  /数据分析|商业分析/,
  /文档深研|深研|调研|取证/,
  /复杂代码/,
]);

export const EXECUTION_PATTERNS = Object.freeze([
  /\bimplement(?:er|ation|ing)?\b/i,
  /\bdevelop(?:er|ment|ing)?\b/i,
  /\bengineer\b/i,
  /\bcod(?:er|ing)\b/i,
  /\bprogram(?:mer|ming)?\b/i,
  /\bbuild(?:er|ing)?\b/i,
  /\btest(?:er|ing)?\b/i,
  /\bqa\b/i,
  /\bwrit(?:er|ing)\b/i,
  /\bdoc(?:s|umentation)?\b/i,
  /\bscout\b/i,
  /\brefactor(?:ing)?\b/i,
  /\bfix(?:er|ing)?\b/i,
  /\bmigrat(?:e|ion|ing)?\b/i,
  /\bdeploy(?:er|ment|ing)?\b/i,
  /\bbatch\b/i,
  /\b(?:frontend|backend|fullstack|devops|sre)\b/i,
  /实现|落地|编码|编程/,
  /开发|工程师/,
  /测试|验证|用例/,
  /文档|撰写|摘要/,
  /检索|搜索/,
  /批处理|高并发|日常辅助|并行执行/,
  /修复|部署|构建|运维/,
  /前端|后端|全栈/,
]);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

export function normalizeTrack(raw) {
  if (!isNonEmptyString(raw)) return null;
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (RESPONSIBILITY_TRACKS.includes(key)) return key;
  if (Object.prototype.hasOwnProperty.call(TRACK_ALIASES, key)) {
    return TRACK_ALIASES[key];
  }
  return null;
}

export function normalizeOrcaAgent(raw) {
  if (!isNonEmptyString(raw)) return null;
  const key = raw.trim().toLowerCase();
  if (key === 'claude-code') return 'claude';
  if (/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key)) return key;
  return null;
}

export function normalizeModelId(raw) {
  if (!isNonEmptyString(raw)) return 'auto';
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === 'auto' || trimmed.toLowerCase() === 'default' || trimmed.toLowerCase() === 'inherit') {
    return 'auto';
  }
  return trimmed;
}

// ultracode is a chat-only effort (chatEfforts) and must survive config loading, which runs before any catalog is known
const KNOWN_EFFORTS = Object.freeze(['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode']);
// Lowest to highest reasoning; values a model lists outside this ladder rank above it
const EFFORT_LADDER = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode']);

function effortRank(value) {
  const index = EFFORT_LADDER.indexOf(String(value ?? '').toLowerCase());
  return index === -1 ? EFFORT_LADDER.length : index;
}

/**
 * Values a model accepts for --effort: terminal efforts plus the chat-only ones (chatEfforts).
 */
export function supportedEfforts(modelInfo) {
  const collect = (list) => (Array.isArray(list) ? list : [])
    .map((e) => (typeof e === 'string' ? e : e?.value))
    .filter(isNonEmptyString)
    .map((e) => e.trim());
  return { efforts: collect(modelInfo?.efforts), chatEfforts: collect(modelInfo?.chatEfforts) };
}

/** The model's own spelling of `effort`, or null when it lists no such effort. */
export function matchSupportedEffort(effort, modelInfo) {
  if (!isNonEmptyString(effort) || !modelInfo) return null;
  const wanted = effort.trim().toLowerCase();
  const { efforts, chatEfforts } = supportedEfforts(modelInfo);
  const value = [...efforts, ...chatEfforts].find((e) => e.toLowerCase() === wanted);
  if (!value) return null;
  return { value, surface: efforts.some((e) => e.toLowerCase() === wanted) ? 'terminal' : 'chat' };
}

function closestEffort(requested, candidates, { skipOff = false } = {}) {
  const pool = candidates.filter((e) => !skipOff || e.toLowerCase() !== 'off');
  if (pool.length === 0) return null;
  const wantedRank = effortRank(requested);
  let best = null;
  let bestDistance = Infinity;
  // Ties go to the lower rung
  for (const value of [...pool].sort((a, b) => effortRank(a) - effortRank(b))) {
    const distance = Math.abs(effortRank(value) - wantedRank);
    if (distance < bestDistance) {
      best = value;
      bestDistance = distance;
    }
  }
  return best;
}

export function normalizeEffort(raw, { chatEfforts = [] } = {}) {
  if (!isNonEmptyString(raw)) return 'auto';
  const key = raw.trim().toLowerCase();
  if (KNOWN_EFFORTS.includes(key)) return key;
  // A model-specific value such as ultracode is kept in the model's own spelling
  const listed = supportedEfforts({ chatEfforts }).chatEfforts.find((e) => e.toLowerCase() === key);
  return listed || 'auto';
}

export function normalizeWorktreeMode(raw) {
  if (!isNonEmptyString(raw)) return null;
  const key = raw.trim().toLowerCase();
  if (key === 'new-child' || key === 'worktree' || key === 'branch' || key === 'share' || key === 'new-worktree') {
    return 'new-child';
  }
  if (key === 'current' || key === 'inherit' || key === 'launch' || key === 'same-workspace') {
    return 'current';
  }
  return null;
}

function getAgentOverride(member, config) {
  if (!member || !isPlainObject(config?.routing?.agents)) return null;
  const agents = config.routing.agents;
  const candidates = [member.key, member.slug].filter(isNonEmptyString);
  for (const candidate of candidates) {
    if (Object.prototype.hasOwnProperty.call(agents, candidate)) {
      return { key: candidate, value: agents[candidate] };
    }
  }
  return null;
}

export function classifyMemberTrack(member = null, config = {}) {
  const override = getAgentOverride(member, config);
  if (override && isPlainObject(override.value)) {
    const explicitTrack = normalizeTrack(override.value.track);
    if (explicitTrack) {
      return { track: explicitTrack, source: 'config-agent-track', matched: override.key };
    }
  }

  const frontmatterTrack = normalizeTrack(member?.track);
  if (frontmatterTrack) {
    return { track: frontmatterTrack, source: 'frontmatter-track', matched: member.track };
  }

  const haystack = [
    member?.key,
    member?.slug,
    member?.name,
    member?.division,
    member?.description,
    Array.isArray(member?.tags) ? member.tags.join(' ') : '',
  ]
    .filter(isNonEmptyString)
    .join(' ');

  if (haystack) {
    for (const pattern of DEEP_PATTERNS) {
      if (pattern.test(haystack)) return { track: 'deep', source: 'keyword-deep', matched: pattern.source };
    }
    for (const pattern of BALANCED_PATTERNS) {
      if (pattern.test(haystack)) return { track: 'balanced', source: 'keyword-balanced', matched: pattern.source };
    }
    for (const pattern of EXECUTION_PATTERNS) {
      if (pattern.test(haystack)) return { track: 'execution', source: 'keyword-execution', matched: pattern.source };
    }
  }

  if (member?.implementation === true) {
    return { track: 'execution', source: 'implementation-flag', matched: 'implementation=true' };
  }

  return { track: 'balanced', source: 'default-balanced', matched: 'balanced' };
}

function findCatalogAgent(agentCatalog, agentId) {
  if (!agentCatalog || !Array.isArray(agentCatalog.agents)) return null;
  return agentCatalog.agents.find((a) => a.id === agentId) || null;
}

function findCatalogModel(catAgent, modelId) {
  if (!catAgent || !Array.isArray(catAgent.models) || !isNonEmptyString(modelId)) return null;
  return catAgent.models.find((m) => m.id === modelId || m.resolvedModel === modelId) || null;
}

function highestEffort(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return [...candidates].sort((a, b) => effortRank(b) - effortRank(a))[0];
}

/**
 * Evaluate Orca 1.4.314 Surface & Agent fidelity constraints (ADR-0004 Q3=B) without silent drops.
 * Every adjustment, step-down, or strip produces a structured record in `fidelityAdjustments[]`.
 *
 * @param {{
 *   agent: string,
 *   model?: string,
 *   effort?: string,
 *   workspaceIsolation?: 'current' | 'new-child',
 *   executionPath?: 'worker-start' | 'quick-dispatch',
 *   agentCatalog?: object | null,
 *   taskId?: string | null,
 * }} options
 */
export function evaluateRouteFidelity({
  agent,
  model = 'auto',
  effort = 'auto',
  workspaceIsolation = 'current',
  executionPath = 'worker-start',
  agentCatalog = null,
  taskId = null,
} = {}) {
  const pathMode = executionPath === 'quick-dispatch' ? 'quick-dispatch' : 'worker-start';
  const normalizedAgent = normalizeOrcaAgent(agent) || 'claude';
  const isolation = normalizeWorktreeMode(workspaceIsolation) || 'current';
  const catAgent = findCatalogAgent(agentCatalog, normalizedAgent);

  let resolvedModel = normalizeModelId(model);
  let resolvedEffort = isNonEmptyString(effort) && effort.trim().toLowerCase() !== 'auto'
    ? effort.trim()
    : 'auto';
  let effortSurface = null;
  let recommendedSurface = null;
  let effortAdjusted = false;
  let availabilityWarning = null;
  const fidelityAdjustments = [];

  const pushAdjustment = (field, requested, effective, reason, actionHint) => {
    fidelityAdjustments.push({
      ...(taskId ? { taskId } : {}),
      field,
      requested,
      effective,
      reason,
      actionHint,
    });
  };

  if (catAgent && !catAgent.available) {
    availabilityWarning = `Agent "${normalizedAgent}" 当前不可用（${catAgent.unavailableReason || 'unavailable'}），请在 Orca 登录或切换到已就绪 Agent。`;
  }

  // 1. Agent does not support --model at all
  if (catAgent && catAgent.available && !catAgent.supportsModel) {
    if (resolvedModel !== 'auto') {
      pushAdjustment(
        'model',
        resolvedModel,
        'auto',
        'agent_no_model_support',
        `Agent "${normalizedAgent}" 不支持 --model 参数，已省略模型参数。`,
      );
      resolvedModel = 'auto';
    }
    if (resolvedEffort !== 'auto') {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'agent_no_model_support',
        `Agent "${normalizedAgent}" 不支持 --model/--effort 参数，已省略 effort 参数。`,
      );
      resolvedEffort = 'auto';
      effortAdjusted = true;
    }
  }

  // 2. dsh Chat-only constraint (Q3=B):
  //    - worker-start has no --surface -> proactively strip BOTH --model and --effort
  //    - quick-dispatch -> full fidelity with automatic --surface chat
  if (normalizedAgent === 'dsh') {
    if (pathMode === 'worker-start') {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'dsh_model_effort_chat_only_stripped_on_worker_start',
          'dsh 仅在 Chat 模式支持 --model/--effort，worker-start 无 --surface 参数已主动剥离；如需指定 dsh 模型请使用本机面板 Quick Dispatch（自动 --surface chat），或确认 Orca Settings 中 dsh 为 Chat 后手动传参。',
        );
        resolvedModel = 'auto';
      }
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'dsh_model_effort_chat_only_stripped_on_worker_start',
          'dsh 仅在 Chat 模式支持 --model/--effort，worker-start 无 --surface 参数已主动剥离；如需指定 effort 请使用本机面板 Quick Dispatch（自动 --surface chat）。',
        );
        resolvedEffort = 'auto';
        effortAdjusted = true;
      }
    } else if (resolvedModel !== 'auto' || resolvedEffort !== 'auto') {
      recommendedSurface = 'chat';
      if (resolvedEffort !== 'auto') effortSurface = 'chat';
    }
  }

  // 3. opencode constraints (both paths):
  //    - new-child forbids --model (and therefore --effort)
  //    - #variant model forbids --effort
  if (normalizedAgent === 'opencode') {
    if (isolation === 'new-child') {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          'opencode 在 new-child / new-top-level 工作树下禁止指定 --model，已剥离模型参数。',
        );
        resolvedModel = 'auto';
      }
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          'opencode 在 new-child 工作树下无法携带 --model，连带剥离 --effort。',
        );
        resolvedEffort = 'auto';
        effortAdjusted = true;
      }
    } else if (resolvedModel !== 'auto' && resolvedModel.includes('#') && resolvedEffort !== 'auto') {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'opencode_effort_incompatible_with_variant',
        `opencode 模型 "${resolvedModel}" 已包含 #variant，不能同时传 --effort，已省略 --effort。`,
      );
      resolvedEffort = 'auto';
      effortAdjusted = true;
    }
  }

  // 4. pi requires provider/id format and valid catalog entry (when probed)
  if (normalizedAgent === 'pi' && resolvedModel !== 'auto') {
    const validFormat = PI_MODEL_FORMAT_RE.test(resolvedModel);
    const catalogHasModels = Boolean(catAgent && Array.isArray(catAgent.models) && catAgent.models.length > 0);
    const inCatalog = !catalogHasModels || Boolean(findCatalogModel(catAgent, resolvedModel));
    if (!validFormat || !inCatalog) {
      const requestedModel = resolvedModel;
      pushAdjustment(
        'model',
        requestedModel,
        'auto',
        'invalid_model_format',
        `pi 要求 provider/id 格式且存在于实时探针目录（收到 "${requestedModel}"），已剥离非法模型参数。`,
      );
      resolvedModel = 'auto';
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'invalid_model_format',
          '因 pi 模型参数被剥离且 --effort 依赖 --model，已连带省略 --effort。',
        );
        resolvedEffort = 'auto';
        effortAdjusted = true;
      }
    }
  }

  // 5. Universal Orca rule: --effort strictly requires --model
  if (resolvedEffort !== 'auto' && resolvedModel === 'auto') {
    const defModel = catAgent?.available && catAgent?.supportsModel !== false && Array.isArray(catAgent.models)
      ? (catAgent.models.find((m) => m.isDefault) || catAgent.models[0] || null)
      : null;
    if (defModel) {
      resolvedModel = defModel.id;
      pushAdjustment(
        'model',
        'auto',
        resolvedModel,
        'default_model_filled_for_effort',
        `Orca 规则要求 --effort 必配 --model，已自动补齐 ${normalizedAgent} 探针默认模型 "${resolvedModel}"。`,
      );
    } else if (catAgent && catAgent.available) {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'effort_requires_model',
        `Orca 规则要求 --effort 必配 --model，当前无可用默认模型，已省略 --effort。`,
      );
      resolvedEffort = 'auto';
      effortAdjusted = true;
    }
  }

  // 6. Model-level effort validation (antigravity effortsKnown: false, Claude chatEfforts, unsupported efforts)
  if (resolvedModel !== 'auto' && resolvedEffort !== 'auto') {
    const modelInfo = findCatalogModel(catAgent, resolvedModel);
    if (modelInfo) {
      const { efforts, chatEfforts } = supportedEfforts(modelInfo);
      if (modelInfo.effortsKnown === false || (normalizedAgent === 'antigravity' && efforts.length === 0 && chatEfforts.length === 0)) {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'model_efforts_unknown',
          `模型 "${resolvedModel}" 未声明已知 effort 档位（effortsKnown: false），已省略 --effort 避免盲猜。`,
        );
        resolvedEffort = 'auto';
        effortSurface = null;
        effortAdjusted = true;
      } else {
        const matched = matchSupportedEffort(resolvedEffort, modelInfo);
        if (matched) {
          if (matched.surface === 'chat') {
            if (pathMode === 'worker-start') {
              const downgraded = highestEffort(efforts) || 'auto';
              pushAdjustment(
                'effort',
                resolvedEffort,
                downgraded,
                'chat_only_effort_downgraded_on_worker_start',
                `effort "${resolvedEffort}" 仅支持 Chat Surface（chatEfforts），worker-start 无 --surface 参数已确定性降档为跨面最高档位 "${downgraded}"；如需完整保留请使用本机面板 Quick Dispatch（自动 --surface chat）。`,
              );
              resolvedEffort = downgraded;
              effortSurface = downgraded !== 'auto' ? 'terminal' : null;
              effortAdjusted = true;
            } else {
              resolvedEffort = matched.value;
              effortSurface = 'chat';
              recommendedSurface = 'chat';
            }
          } else {
            resolvedEffort = matched.value;
            effortSurface = matched.surface;
          }
        } else if (efforts.length + chatEfforts.length > 0) {
          const requestedEff = resolvedEffort;
          const wantsOff = requestedEff.toLowerCase() === 'off';
          const pool = pathMode === 'worker-start' ? efforts : [...efforts, ...chatEfforts];
          const defaultAllowed = modelInfo.defaultEffort
            && pool.some((e) => e.toLowerCase() === modelInfo.defaultEffort.toLowerCase())
            ? modelInfo.defaultEffort
            : null;
          resolvedEffort = defaultAllowed
            || (!wantsOff ? closestEffort(requestedEff, pool, { skipOff: true }) : null)
            || pool[0]
            || 'auto';
          if (resolvedEffort !== 'auto') {
            effortSurface = matchSupportedEffort(resolvedEffort, modelInfo)?.surface || null;
            if (effortSurface === 'chat' && pathMode === 'quick-dispatch') {
              recommendedSurface = 'chat';
            }
          } else {
            effortSurface = null;
          }
          effortAdjusted = true;
          pushAdjustment(
            'effort',
            requestedEff,
            resolvedEffort,
            'unsupported_effort_adjusted',
            `模型 "${resolvedModel}" 不支持 effort "${requestedEff}"，已调整为 "${resolvedEffort}"。`,
          );
        }
      }
    } else if (resolvedEffort.toLowerCase() === 'ultracode') {
      // Even without a live catalog model entry, ultracode is known chat-only
      if (pathMode === 'worker-start') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'max',
          'chat_only_effort_downgraded_on_worker_start',
          'ultracode 仅支持 Chat Surface，worker-start 路径已确定性降档为 max。',
        );
        resolvedEffort = 'max';
        effortSurface = 'terminal';
        effortAdjusted = true;
      } else {
        effortSurface = 'chat';
        recommendedSurface = 'chat';
      }
    }
  }

  const effectiveCliModel = resolvedModel !== 'auto' ? resolvedModel : null;
  const effectiveCliEffort = effectiveCliModel && resolvedEffort !== 'auto' ? resolvedEffort : null;

  return {
    agent: normalizedAgent,
    model: resolvedModel,
    effort: resolvedEffort,
    effectiveCliModel,
    effectiveCliEffort,
    effortSurface,
    recommendedSurface,
    effortAdjusted,
    availabilityWarning,
    fidelityAdjustments,
  };
}

export function resolveOrcaRoute({
  member = null,
  track = null,
  agentOverride = null,
  modelOverride = null,
  effortOverride = null,
  workspaceIsolationOverride = null,
  worktreeModeOverride = null,
  executionPath = 'worker-start',
  taskId = null,
  config = {},
  agentCatalog = null,
} = {}) {
  const routing = isPlainObject(config?.routing) ? config.routing : {};
  const tracksCfg = isPlainObject(routing.tracks) ? routing.tracks : {};
  const defaultAgent = normalizeOrcaAgent(routing.defaultAgent) || 'claude';

  const explicitTrack = normalizeTrack(track);
  const classified = explicitTrack
    ? { track: explicitTrack, source: 'explicit-track', matched: track }
    : classifyMemberTrack(member, config);

  const resolvedTrack = classified.track;
  const trackRow = isPlainObject(tracksCfg[resolvedTrack]) ? tracksCfg[resolvedTrack] : {};
  const trackDefault = DEFAULT_TRACK_PROFILES[resolvedTrack] || DEFAULT_TRACK_PROFILES.balanced;

  const override = getAgentOverride(member, config);
  const overrideObj = override && isPlainObject(override.value) ? override.value : null;
  const overrideAgent = override
    ? (typeof override.value === 'string'
        ? normalizeOrcaAgent(override.value)
        : normalizeOrcaAgent(overrideObj?.agent))
    : null;

  const divisionAgent = isNonEmptyString(member?.division) && isPlainObject(routing.divisions)
    ? normalizeOrcaAgent(routing.divisions[member.division])
    : null;

  const explicitAgent = normalizeOrcaAgent(agentOverride);
  let resolvedAgent = normalizeOrcaAgent(trackRow.agent) || trackDefault.agent || defaultAgent;
  let routeSource = `track:${resolvedTrack}`;

  if (explicitAgent) {
    resolvedAgent = explicitAgent;
    routeSource = 'explicit-agent';
  } else if (overrideAgent) {
    resolvedAgent = overrideAgent;
    routeSource = `agent-override:${override.key}`;
  } else if (divisionAgent) {
    resolvedAgent = divisionAgent;
    routeSource = `division-override:${member.division}`;
  }

  // Model & effort resolution (explicit > member override > track config)
  const rawModel = (isNonEmptyString(modelOverride) && modelOverride !== 'auto')
    ? modelOverride.trim()
    : (isNonEmptyString(overrideObj?.model) && overrideObj.model !== 'auto'
        ? overrideObj.model.trim()
        : (isNonEmptyString(trackRow.model) ? trackRow.model.trim() : trackDefault.model));
  const requestedModel = normalizeModelId(rawModel);

  const rawEffort = (isNonEmptyString(effortOverride) && effortOverride !== 'auto')
    ? effortOverride.trim()
    : (isNonEmptyString(overrideObj?.effort) && overrideObj.effort !== 'auto'
        ? overrideObj.effort.trim()
        : (isNonEmptyString(trackRow.effort) ? trackRow.effort.trim() : trackDefault.effort));
  const requestedEffort = normalizeEffort(rawEffort) !== 'auto' ? rawEffort.trim() : 'auto';

  const workspaceIsolation = normalizeWorktreeMode(workspaceIsolationOverride || worktreeModeOverride)
    || normalizeWorktreeMode(overrideObj?.workspaceIsolation || overrideObj?.worktreeMode || overrideObj?.workspaceStrategy)
    || normalizeWorktreeMode(trackRow.workspaceIsolation || trackRow.worktreeMode || trackRow.workspaceStrategy)
    || TRACK_META[resolvedTrack]?.defaultWorktreeMode
    || 'current';

  const fidelity = evaluateRouteFidelity({
    agent: resolvedAgent,
    model: requestedModel,
    effort: requestedEffort,
    workspaceIsolation,
    executionPath,
    agentCatalog,
    taskId,
  });

  return {
    track: resolvedTrack,
    trackSource: classified.source,
    trackLabel: TRACK_META[resolvedTrack]?.label || resolvedTrack,
    trackHint: TRACK_META[resolvedTrack]?.hint || '',
    agent: fidelity.agent,
    model: fidelity.model,
    effort: fidelity.effort,
    effectiveCliModel: fidelity.effectiveCliModel,
    effectiveCliEffort: fidelity.effectiveCliEffort,
    effortSurface: fidelity.effortSurface,
    recommendedSurface: fidelity.recommendedSurface,
    effortAdjusted: fidelity.effortAdjusted,
    fidelityAdjustments: fidelity.fidelityAdjustments,
    workspaceIsolation,
    worktreeMode: workspaceIsolation,
    workspaceStrategy: workspaceIsolation === 'new-child' ? 'worktree' : 'inherit',
    routeSource,
    availabilityWarning: fidelity.availabilityWarning,
  };
}
