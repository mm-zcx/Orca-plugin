export const ACTIVE_SKILL_WINDOW_STEPS = 15;
export const DEFAULT_IN_FLIGHT_THRESHOLD_MS = 90_000;
export const DEFAULT_MIN_EFFECTIVE_TURNS = 2;
export const DEFAULT_MIN_VALID_SESSIONS = 2;
export const DEFAULT_MIN_TRIGGERS = 3;
export const DEFAULT_MAX_TARGETS = 2;
export const POST_ADOPT_WINDOW_DAYS = 30;
export const POST_ADOPT_MIN_SESSIONS_PER_SIDE = 3;
export const READONLY_ENOENT_DOWNGRADE_RATIO = 0.80;

export const SESSION_OUTCOME_TIERS = Object.freeze([
  'in_flight',
  'infra_aborted',
  'unresolved_failure',
  'recovered_success',
  'clean_success',
]);

export const VALID_OUTCOME_TIERS = new Set([
  'unresolved_failure',
  'recovered_success',
  'clean_success',
]);

const RUNTIME_DISCOVERY_PATTERNS = [
  {
    re: /(?:^|\/)\.gemini\/config\/plugins\/[^/]+\/skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'plugin_discovery_root',
  },
  {
    re: /(?:^|\/)\.gemini\/config\/skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'global_skills_root',
  },
  {
    re: /(?:^|\/)\.gemini\/antigravity\/(?:builtin\/)?skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'builtin_skills_root',
  },
  {
    re: /(?:^|\/)\.agents\/skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'workspace_agents_skills_root',
  },
  {
    re: /(?:^|\/)\.claude\/skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'claude_skills_root',
  },
  {
    re: /(?:^|\/)\.agent\/skills\/(?:[^/]+\/)*[^/]+\/skill\.md$/i,
    reason: 'workspace_agent_skills_root',
  },
];

const TOP_LEVEL_SKILLS_ROOT_RE = /^(?:[a-z]:)?\/skills\/[^/]+\/skill\.md$/i;
const SKILL_MD_SUFFIX_RE = /(?:^|\/)skill\.md$/i;

function round4(value) {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(4));
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Unwrap optional JSON-serialized string values found in Antigravity transcript tool_calls args.
 */
export function unwrapArgString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim();
    } catch {
      // keep raw trimmed string
    }
  }
  return trimmed;
}

/**
 * Normalize file paths or file:// URIs to forward-slash form for deterministic cross-platform comparison.
 */
export function normalizeFilePath(rawPath) {
  let str = unwrapArgString(rawPath);
  if (!str) return '';
  if (/^file:\/\//i.test(str)) {
    str = str.replace(/^file:\/\//i, '');
    try {
      str = decodeURIComponent(str);
    } catch {
      // keep partially decoded path
    }
    if (/^\/[A-Za-z]:\//.test(str)) {
      str = str.slice(1);
    }
  }
  str = str.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (str.length > 1 && str.endsWith('/')) {
    str = str.slice(0, -1);
  }
  return str;
}

/**
 * Parse workspace_uris (JSON array string or array) into normalized workspace directory paths.
 */
export function parseWorkspaceUris(raw) {
  if (!raw) return [];
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [trimmed];
      }
    } else {
      items = [trimmed];
    }
  }
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const norm = normalizeFilePath(item);
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

function isPathInsideDir(normalizedPath, normalizedDir) {
  if (!normalizedPath || !normalizedDir) return false;
  const p = normalizedPath.toLowerCase();
  const d = normalizedDir.toLowerCase();
  return p === d || p.startsWith(`${d}/`);
}

function extractSkillNameFromNormalizedPath(normalizedPath) {
  const parts = normalizedPath.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return parts[parts.length - 2];
  }
  return 'unknown-skill';
}

/**
 * Classify whether a SKILL.md read or trigger is a genuine runtime load or a passive
 * repository source audit (repo_source_audit must never pollute triggers, active stacks, or defects).
 */
export function classifySkillRead(filePath = '', options = {}) {
  const source = options?.source ?? 'read_file';
  if (source === 'slash_command' || source === 'system_injection') {
    const skillName = String(options?.skillName ?? '').trim();
    return {
      kind: 'runtime_load',
      isRuntimeLoad: true,
      isRepoSourceAudit: false,
      skillName,
      reason: source,
      normalizedPath: normalizeFilePath(filePath),
    };
  }

  const normalizedPath = normalizeFilePath(filePath);
  if (!normalizedPath || !SKILL_MD_SUFFIX_RE.test(normalizedPath)) {
    return {
      kind: 'not_skill',
      isRuntimeLoad: false,
      isRepoSourceAudit: false,
      skillName: '',
      reason: 'not_skill_md',
      normalizedPath,
    };
  }

  const skillName = extractSkillNameFromNormalizedPath(normalizedPath);

  // 1. Canonical Antigravity runtime discovery roots always classify as runtime_load
  for (const { re, reason } of RUNTIME_DISCOVERY_PATTERNS) {
    if (re.test(normalizedPath)) {
      return {
        kind: 'runtime_load',
        isRuntimeLoad: true,
        isRepoSourceAudit: false,
        skillName,
        reason,
        normalizedPath,
      };
    }
  }

  // 2. Paths inside any known workspace source tree (outside .agents/skills) are repo_source_audit
  const workspaceDirs = Array.isArray(options?.workspaceDirs)
    ? options.workspaceDirs.map((d) => normalizeFilePath(d)).filter(Boolean)
    : [];
  for (const wsDir of workspaceDirs) {
    if (isPathInsideDir(normalizedPath, wsDir)) {
      return {
        kind: 'repo_source_audit',
        isRuntimeLoad: false,
        isRepoSourceAudit: true,
        skillName,
        reason: 'workspace_source_tree',
        normalizedPath,
      };
    }
  }

  // 3. Standalone top-level /skills/<name>/SKILL.md root (used in isolated fixtures)
  if (TOP_LEVEL_SKILLS_ROOT_RE.test(normalizedPath)) {
    return {
      kind: 'runtime_load',
      isRuntimeLoad: true,
      isRepoSourceAudit: false,
      skillName,
      reason: 'top_level_skills_root',
      normalizedPath,
    };
  }

  // 4. All other SKILL.md reads in arbitrary repository/worktree directories are repo_source_audit
  return {
    kind: 'repo_source_audit',
    isRuntimeLoad: false,
    isRepoSourceAudit: true,
    skillName,
    reason: 'non_discovery_source_path',
    normalizedPath,
  };
}

/**
 * Deterministic 5-state Session Outcome Tier classifier.
 * Excludes in_flight (<90s) and infra_aborted (infra noise abort or <2 effective turns).
 */
export function classifySessionOutcome(session = {}, options = {}) {
  const nowMs = Number.isFinite(options?.nowMs) ? options.nowMs : Date.now();
  const inFlightThresholdMs = Number.isFinite(options?.inFlightThresholdMs) && options.inFlightThresholdMs >= 0
    ? options.inFlightThresholdMs
    : DEFAULT_IN_FLIGHT_THRESHOLD_MS;
  const minEffectiveTurns = Number.isInteger(options?.minEffectiveTurns) && options.minEffectiveTurns >= 1
    ? options.minEffectiveTurns
    : DEFAULT_MIN_EFFECTIVE_TURNS;

  const lastActivityMs = Number.isFinite(session?.lastActivityMs) ? session.lastActivityMs : NaN;
  if (Number.isFinite(lastActivityMs) && (nowMs - lastActivityMs) < inFlightThresholdMs) {
    return {
      tier: 'in_flight',
      excluded: true,
      isSuccess: false,
      isFailure: false,
      reason: 'recent_activity_within_threshold',
    };
  }

  const effectiveTurns = Number.isFinite(session?.effectiveTurns)
    ? session.effectiveTurns
    : Math.max(
        Number(session?.plannerResponseCount ?? 0),
        Number(session?.userInputCount ?? 0),
      );
  if (effectiveTurns < minEffectiveTurns) {
    return {
      tier: 'infra_aborted',
      excluded: true,
      isSuccess: false,
      isFailure: false,
      reason: 'insufficient_effective_turns',
    };
  }

  const infraNoiseCount = Number(session?.infraNoiseCount ?? 0);
  const nonNoiseErrorCount = Number(session?.nonNoiseErrorCount ?? 0);
  const retryBurstCount = Number(session?.retryBurstCount ?? 0);
  const lastStepIsInfraNoise = session?.lastStepIsInfraNoise === true;
  const terminalError = session?.terminalError === true;
  const hasSuccessfulCompletion = session?.hasSuccessfulCompletion !== false && !terminalError;

  if (lastStepIsInfraNoise || (infraNoiseCount > 0 && !hasSuccessfulCompletion && nonNoiseErrorCount === 0)) {
    return {
      tier: 'infra_aborted',
      excluded: true,
      isSuccess: false,
      isFailure: false,
      reason: 'infra_noise_abort',
    };
  }

  const totalToolCalls = Number(session?.toolCallCount ?? 0);
  const unresolvedErrorRatio = nonNoiseErrorCount / Math.max(totalToolCalls, 1);
  if (
    terminalError
    || (nonNoiseErrorCount > 0 && !hasSuccessfulCompletion)
    || (nonNoiseErrorCount >= 3 && unresolvedErrorRatio >= 0.5 && session?.recoveredAfterLastError !== true)
  ) {
    return {
      tier: 'unresolved_failure',
      excluded: false,
      isSuccess: false,
      isFailure: true,
      reason: terminalError ? 'terminal_error' : 'unrecovered_errors',
    };
  }

  if (nonNoiseErrorCount > 0 || retryBurstCount > 0) {
    return {
      tier: 'recovered_success',
      excluded: false,
      isSuccess: true,
      isFailure: false,
      reason: 'recovered_after_friction',
    };
  }

  return {
    tier: 'clean_success',
    excluded: false,
    isSuccess: true,
    isFailure: false,
    reason: 'clean_completion',
  };
}

/**
 * 15-step linear decay attribution weight.
 * Returns weight in (0, 1] for 0 <= stepDelta <= windowSteps, and 0 outside the window.
 */
export function computeLinearDecayWeight(
  stepDelta,
  turnDecayFactor = 1.0,
  windowSteps = ACTIVE_SKILL_WINDOW_STEPS,
) {
  if (!Number.isFinite(stepDelta) || stepDelta < 0 || stepDelta > windowSteps) {
    return 0;
  }
  const decay = Number.isFinite(turnDecayFactor) && turnDecayFactor > 0 ? Math.min(1, turnDecayFactor) : 0;
  if (decay <= 0) return 0;
  const linear = (windowSteps + 1 - stepDelta) / (windowSteps + 1);
  return round4(linear * decay);
}

/**
 * Map observed model identifiers into comparable responsibility-track ranks for P2 mismatch detection.
 */
export function classifyModelTier(modelName = '') {
  const norm = String(modelName ?? '').trim().toLowerCase();
  if (!norm || norm === 'unknown') {
    return { rank: 0, track: 'unknown' };
  }
  if (/carbon|\bpro\b|gemini-[0-9.]+-pro|opus|\bdeep\b/i.test(norm)) {
    return { rank: 3, track: 'deep' };
  }
  if (/neon|sonnet|\binherit\b|balanced|planning/i.test(norm)) {
    return { rank: 2, track: 'balanced' };
  }
  if (/hydrogen|flash|lite|mini|haiku|execution/i.test(norm)) {
    return { rank: 1, track: 'execution' };
  }
  return { rank: 0, track: 'unknown' };
}

/**
 * Compute deterministic observational health score S_obs in [0, 1].
 */
export function computeHealthScore({
  cleanSuccess = 0,
  recoveredSuccess = 0,
  unresolvedFailure = 0,
  nonNoiseErrorRate = 0,
  retryBurstRate = 0,
} = {}) {
  const total = cleanSuccess + recoveredSuccess + unresolvedFailure;
  const outcomeScore = total > 0
    ? (cleanSuccess * 1.0 + recoveredSuccess * 0.75) / total
    : 0;
  const errPenalty = clamp01(nonNoiseErrorRate);
  const burstPenalty = clamp01(retryBurstRate);
  const raw = (0.55 * outcomeScore) + (0.30 * (1 - errPenalty)) + (0.15 * (1 - burstPenalty));
  return round4(clamp01(raw));
}

function extractBaselineForModel(postAdoptBaseline, model) {
  if (!postAdoptBaseline || typeof postAdoptBaseline !== 'object') return null;
  if (postAdoptBaseline.byModel && typeof postAdoptBaseline.byModel === 'object') {
    const exact = postAdoptBaseline.byModel[model];
    if (exact && typeof exact === 'object') return exact;
    const lower = String(model ?? '').toLowerCase();
    for (const [k, v] of Object.entries(postAdoptBaseline.byModel)) {
      if (k.toLowerCase() === lower && v && typeof v === 'object') {
        return v;
      }
    }
  }
  if (
    typeof postAdoptBaseline.model === 'string'
    && postAdoptBaseline.model.toLowerCase() === String(model ?? '').toLowerCase()
  ) {
    return postAdoptBaseline;
  }
  return null;
}

/**
 * Evaluate post-adopt regression against an active origin.json's postAdoptBaseline.
 * Legacy origin.json files without postAdoptBaseline degrade smoothly to { status: "insufficient_data" }.
 */
export function evaluatePostAdoptRegression({
  origin,
  postAdoptBuckets = [],
  nowMs = Date.now(),
  windowDays = POST_ADOPT_WINDOW_DAYS,
  minSessionsPerSide = POST_ADOPT_MIN_SESSIONS_PER_SIDE,
} = {}) {
  if (!origin || typeof origin !== 'object' || origin.active === false) {
    return { status: 'no_active_origin' };
  }

  const baseMeta = {
    runId: origin.runId ?? null,
    proposalId: origin.proposalId ?? null,
    adoptedAt: origin.adoptedAt ?? null,
  };

  if (!origin.postAdoptBaseline || typeof origin.postAdoptBaseline !== 'object') {
    return {
      status: 'insufficient_data',
      reason: 'missing_post_adopt_baseline',
      ...baseMeta,
    };
  }

  const adoptedAtMs = Date.parse(origin.adoptedAt ?? '');
  if (!Number.isFinite(adoptedAtMs)) {
    return {
      status: 'insufficient_data',
      reason: 'invalid_adopted_at',
      ...baseMeta,
    };
  }

  const ageMs = nowMs - adoptedAtMs;
  if (ageMs < 0 || ageMs > windowDays * 86400_000) {
    return {
      status: 'outside_window',
      reason: 'adopted_outside_30d_window',
      ...baseMeta,
    };
  }

  let worstRegression = null;
  let bestImprovement = null;
  let hadComparablePair = false;

  for (const post of postAdoptBuckets) {
    const model = post?.model || 'unknown';
    const pre = extractBaselineForModel(origin.postAdoptBaseline, model);
    if (!pre) continue;

    const preSessions = Number(pre.validSessionCount ?? pre.sessionCount ?? 0);
    const postSessions = Number(post.validSessionCount ?? 0);
    if (preSessions < minSessionsPerSide || postSessions < minSessionsPerSide) {
      continue;
    }

    hadComparablePair = true;
    const preSObs = Number(pre.sObs ?? 0);
    const postSObs = Number(post.sObs ?? 0);
    const preFail = Number(pre.failureRate ?? 0);
    const postFail = Number(post.failureRate ?? 0);
    const preErr = Number(pre.nonNoiseErrorRate ?? 0);
    const postErr = Number(post.nonNoiseErrorRate ?? 0);
    const preTokens = Number(pre.avgMarginalTokens ?? 0);
    const postTokens = Number(post.avgMarginalTokens ?? 0);

    const deltaObs = round4(postSObs - preSObs);
    const deltaFailureRate = round4(postFail - preFail);
    const deltaErrorRate = round4(postErr - preErr);
    const tokenGrowthRatio = preTokens > 0
      ? round4((postTokens - preTokens) / preTokens)
      : 0;

    const isRegressed = (
      deltaObs <= -0.15
      || deltaFailureRate >= 0.20
      || (deltaErrorRate >= 0.15 && tokenGrowthRatio >= 0.25)
    );

    const comparison = {
      ...baseMeta,
      model,
      preValidSessions: preSessions,
      postValidSessions: postSessions,
      preSObs: round4(preSObs),
      postSObs: round4(postSObs),
      deltaObs,
      deltaFailureRate,
      deltaErrorRate,
      tokenGrowthRatio,
    };

    if (isRegressed) {
      if (!worstRegression || deltaObs < worstRegression.deltaObs) {
        worstRegression = { status: 'regressed', reason: 'post_adopt_metric_degradation', ...comparison };
      }
    } else if (deltaObs >= 0.10 && deltaFailureRate <= 0) {
      if (!bestImprovement || deltaObs > bestImprovement.deltaObs) {
        bestImprovement = { status: 'improved', reason: 'post_adopt_metric_improvement', ...comparison };
      }
    }
  }

  if (worstRegression) return worstRegression;
  if (bestImprovement) return bestImprovement;
  if (hadComparablePair) {
    return { status: 'neutral', reason: 'within_stability_band', ...baseMeta };
  }
  return {
    status: 'insufficient_data',
    reason: 'insufficient_matched_model_sessions',
    ...baseMeta,
  };
}

function createBucketAccumulator(targetKey, targetType, targetName, model, assetSha256) {
  return {
    bucketKey: `${targetKey}|${model}|${assetSha256}`,
    targetKey,
    targetType,
    targetName,
    model,
    assetSha256,
    validSessionCount: 0,
    triggerCount: 0,
    defectCount: 0,
    defectSignalScore: 0,
    outcomeCounts: {
      clean_success: 0,
      recovered_success: 0,
      unresolved_failure: 0,
    },
    toolCallCount: 0,
    nonNoiseErrorCount: 0,
    readFileCallCount: 0,
    readonlyReadFileEnoentCount: 0,
    retryBurstCount: 0,
    checkpointCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    editFileCallCount: 0,
    readBeforeEditCount: 0,
    writeSessionCount: 0,
    verifiedAfterWriteCount: 0,
    skillLoadCount: 0,
    bundledAssetReadCount: 0,
    earliestActivityMs: Infinity,
    latestActivityMs: -Infinity,
  };
}

function finalizeBucket(acc) {
  const valid = acc.validSessionCount;
  const cleanSuccess = acc.outcomeCounts.clean_success;
  const recoveredSuccess = acc.outcomeCounts.recovered_success;
  const unresolvedFailure = acc.outcomeCounts.unresolved_failure;
  const successCount = cleanSuccess + recoveredSuccess;
  const failureCount = unresolvedFailure;
  const successRatio = valid > 0 ? round4(successCount / valid) : null;
  const failureRate = valid > 0 ? round4(failureCount / valid) : 0;
  const pureFailurePoolWarning = failureCount > 0 && successCount === 0;

  const nonNoiseErrorRate = round4(clamp01(acc.nonNoiseErrorCount / Math.max(acc.toolCallCount, 1)));
  const readonlyReadFileEnoentRate = acc.readFileCallCount > 0
    ? round4(clamp01(acc.readonlyReadFileEnoentCount / acc.readFileCallCount))
    : 0;
  const readonlyEnoentShareOfDefects = acc.defectCount > 0
    ? round4(clamp01(acc.readonlyReadFileEnoentCount / acc.defectCount))
    : 0;
  const retryBurstRate = valid > 0
    ? round4(acc.retryBurstCount / valid)
    : 0;
  const checkpointRate = valid > 0
    ? round4(acc.checkpointCount / valid)
    : 0;

  const marginalTokens = acc.inputTokens + acc.outputTokens;
  const avgMarginalTokens = valid > 0 ? Math.round(marginalTokens / valid) : 0;
  const totalTokens = marginalTokens + acc.cachedInputTokens;

  const readBeforeEditRatio = acc.editFileCallCount > 0
    ? round4(acc.readBeforeEditCount / acc.editFileCallCount)
    : null;
  const verifyAfterEditRatio = acc.writeSessionCount > 0
    ? round4(acc.verifiedAfterWriteCount / acc.writeSessionCount)
    : null;
  const bundledAssetDepth = acc.skillLoadCount > 0
    ? round4(acc.bundledAssetReadCount / acc.skillLoadCount)
    : null;

  const sObs = computeHealthScore({
    cleanSuccess,
    recoveredSuccess,
    unresolvedFailure,
    nonNoiseErrorRate,
    retryBurstRate,
  });

  return {
    bucketKey: acc.bucketKey,
    targetKey: acc.targetKey,
    targetType: acc.targetType,
    targetName: acc.targetName,
    model: acc.model,
    modelTrack: classifyModelTier(acc.model).track,
    assetSha256: acc.assetSha256,
    validSessionCount: valid,
    triggerCount: acc.triggerCount,
    defectCount: acc.defectCount,
    defectSignalScore: Number(acc.defectSignalScore.toFixed(2)),
    outcomeCounts: { ...acc.outcomeCounts },
    successCount,
    failureCount,
    successRatio,
    failureRate,
    pureFailurePoolWarning,
    toolCallCount: acc.toolCallCount,
    nonNoiseErrorCount: acc.nonNoiseErrorCount,
    nonNoiseErrorRate,
    readFileCallCount: acc.readFileCallCount,
    readonlyReadFileEnoentCount: acc.readonlyReadFileEnoentCount,
    readonlyReadFileEnoentRate,
    readonlyEnoentShareOfDefects,
    retryBurstCount: acc.retryBurstCount,
    retryBurstRate,
    checkpointCount: acc.checkpointCount,
    checkpointRate,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cachedInputTokens: acc.cachedInputTokens,
    marginalTokens,
    avgMarginalTokens,
    totalTokens,
    readBeforeEditRatio,
    verifyAfterEditRatio,
    bundledAssetDepth,
    sObs,
    deltaObs: null,
    earliestActivityMs: Number.isFinite(acc.earliestActivityMs) ? acc.earliestActivityMs : null,
    latestActivityMs: Number.isFinite(acc.latestActivityMs) ? acc.latestActivityMs : null,
  };
}

function accumulateObservationIntoBucket(acc, session, outcomeTier, obs) {
  acc.validSessionCount += 1;
  acc.triggerCount += Number(obs.triggerCount ?? 0);
  acc.defectCount += Number(obs.defectCount ?? 0);
  acc.defectSignalScore += Number(obs.defectSignalScore ?? 0);
  acc.outcomeCounts[outcomeTier] = (acc.outcomeCounts[outcomeTier] ?? 0) + 1;

  acc.toolCallCount += Number(obs.toolCallCount ?? session.toolCallCount ?? 0);
  acc.nonNoiseErrorCount += Number(obs.nonNoiseErrorCount ?? obs.defectCount ?? 0);
  acc.readFileCallCount += Number(obs.readFileCallCount ?? session.readFileCallCount ?? 0);
  acc.readonlyReadFileEnoentCount += Number(obs.readonlyReadFileEnoentCount ?? 0);
  acc.retryBurstCount += Number(obs.retryBurstCount ?? 0);
  acc.checkpointCount += Number(obs.checkpointCount ?? 0);

  const tok = session.tokens ?? {};
  acc.inputTokens += Number(tok.inputTokens ?? 0);
  acc.outputTokens += Number(tok.outputTokens ?? 0);
  acc.cachedInputTokens += Number(tok.cachedInputTokens ?? 0);

  acc.editFileCallCount += Number(session.editFileCallCount ?? 0);
  acc.readBeforeEditCount += Number(session.readBeforeEditCount ?? 0);
  if (session.hasWriteInSession) {
    acc.writeSessionCount += 1;
    if (session.verifiedAfterWrite) {
      acc.verifiedAfterWriteCount += 1;
    }
  }
  if (obs.targetType === 'skill' && Number(obs.triggerCount ?? 0) > 0) {
    acc.skillLoadCount += 1;
    if (obs.bundledAssetRead) {
      acc.bundledAssetReadCount += 1;
    }
  }

  if (Number.isFinite(session.lastActivityMs)) {
    if (session.lastActivityMs < acc.earliestActivityMs) acc.earliestActivityMs = session.lastActivityMs;
    if (session.lastActivityMs > acc.latestActivityMs) acc.latestActivityMs = session.lastActivityMs;
  }
}

function aggregateTargetByModel(buckets) {
  const byModel = new Map();
  for (const b of buckets) {
    if (!byModel.has(b.model)) {
      byModel.set(b.model, createBucketAccumulator(b.targetKey, b.targetType, b.targetName, b.model, 'all'));
    }
    const acc = byModel.get(b.model);
    acc.validSessionCount += b.validSessionCount;
    acc.triggerCount += b.triggerCount;
    acc.defectCount += b.defectCount;
    acc.defectSignalScore += b.defectSignalScore;
    acc.outcomeCounts.clean_success += b.outcomeCounts.clean_success;
    acc.outcomeCounts.recovered_success += b.outcomeCounts.recovered_success;
    acc.outcomeCounts.unresolved_failure += b.outcomeCounts.unresolved_failure;
    acc.toolCallCount += b.toolCallCount;
    acc.nonNoiseErrorCount += b.nonNoiseErrorCount;
    acc.readFileCallCount += b.readFileCallCount;
    acc.readonlyReadFileEnoentCount += b.readonlyReadFileEnoentCount;
    acc.retryBurstCount += b.retryBurstCount;
    acc.checkpointCount += b.checkpointCount;
    acc.inputTokens += b.inputTokens;
    acc.outputTokens += b.outputTokens;
    acc.cachedInputTokens += b.cachedInputTokens;
    if (b.earliestActivityMs !== null && b.earliestActivityMs < acc.earliestActivityMs) {
      acc.earliestActivityMs = b.earliestActivityMs;
    }
    if (b.latestActivityMs !== null && b.latestActivityMs > acc.latestActivityMs) {
      acc.latestActivityMs = b.latestActivityMs;
    }
  }
  return [...byModel.values()].map(finalizeBucket);
}

function detectTargetModelMismatch(modelSummaries, minValidSessions) {
  const qualified = modelSummaries
    .map((m) => ({ ...m, tier: classifyModelTier(m.model) }))
    .filter((m) => m.validSessionCount >= minValidSessions && m.tier.rank > 0);

  if (qualified.length < 2) return null;

  let bestMatch = null;
  for (const low of qualified) {
    for (const high of qualified) {
      if (high.tier.rank <= low.tier.rank) continue;
      const lowStruggling = low.sObs <= 0.65 || low.failureRate >= 0.25;
      const highHealthy = high.sObs >= 0.80 && high.failureRate <= 0.15;
      if (!lowStruggling || !highHealthy) continue;

      const sObsGap = round4(high.sObs - low.sObs);
      const errorRateGap = round4(low.nonNoiseErrorRate - high.nonNoiseErrorRate);
      if (sObsGap < 0.20 && errorRateGap < 0.15) continue;

      if (!bestMatch || sObsGap > bestMatch.sObsGap) {
        bestMatch = {
          lowModel: low.model,
          lowTrack: low.tier.track,
          lowSObs: low.sObs,
          lowErrorRate: low.nonNoiseErrorRate,
          lowValidSessions: low.validSessionCount,
          highModel: high.model,
          highTrack: high.tier.track,
          highSObs: high.sObs,
          highErrorRate: high.nonNoiseErrorRate,
          highValidSessions: high.validSessionCount,
          sObsGap,
          errorRateGap,
          recommendedTrack: high.tier.rank >= 3 ? 'deep' : 'balanced',
        };
      }
    }
  }

  return bestMatch;
}

/**
 * Run the full $0 Token SkillLens deterministic diagnostics pipeline:
 * 1) 5-state session outcome stratification & in_flight / infra_aborted exclusion
 * 2) (targetKey, model, assetSha256) bucketing, behavioral 3-axis proxies, S_obs & deltaObs
 * 3) Active origin.json postAdoptBaseline regression evaluation
 * 4) P0 -> P3 four-way Pre-Optimization Triage with maxTargets cap
 */
export function runSkillLensDiagnostics({
  sessions = [],
  activeOrigins = new Map(),
  minTriggers = DEFAULT_MIN_TRIGGERS,
  minValidSessions = DEFAULT_MIN_VALID_SESSIONS,
  maxTargets = DEFAULT_MAX_TARGETS,
  inFlightThresholdMs = DEFAULT_IN_FLIGHT_THRESHOLD_MS,
  minEffectiveTurns = DEFAULT_MIN_EFFECTIVE_TURNS,
  nowMs = Date.now(),
} = {}) {
  const originsMap = activeOrigins instanceof Map
    ? activeOrigins
    : new Map(Object.entries(activeOrigins ?? {}));

  const outcomeCounts = {
    in_flight: 0,
    infra_aborted: 0,
    unresolved_failure: 0,
    recovered_success: 0,
    clean_success: 0,
  };

  const sessionOutcomes = new Map();
  const validSessions = [];

  for (const session of sessions) {
    const outcome = classifySessionOutcome(session, {
      nowMs,
      inFlightThresholdMs,
      minEffectiveTurns,
    });
    outcomeCounts[outcome.tier] += 1;
    sessionOutcomes.set(session.sessionId, outcome);
    if (!outcome.excluded) {
      validSessions.push({ session, outcome });
    }
  }

  const validSessionTotal = outcomeCounts.unresolved_failure
    + outcomeCounts.recovered_success
    + outcomeCounts.clean_success;
  const successSessionsTotal = outcomeCounts.clean_success + outcomeCounts.recovered_success;
  const failureSessionsTotal = outcomeCounts.unresolved_failure;
  const overallSuccessRatio = validSessionTotal > 0
    ? round4(successSessionsTotal / validSessionTotal)
    : null;
  const overallPureFailurePoolWarning = failureSessionsTotal > 0 && successSessionsTotal === 0;

  const outcomeBreakdown = {
    ...outcomeCounts,
    validSessions: validSessionTotal,
    totalSessions: sessions.length,
    successSessions: successSessionsTotal,
    failureSessions: failureSessionsTotal,
    successRatio: overallSuccessRatio,
    pureFailurePoolWarning: overallPureFailurePoolWarning,
  };

  // Bucket observations by (targetKey, model, assetSha256) and track post-adopt observations separately
  const bucketAccMap = new Map();
  const targetMetaMap = new Map();
  const postAdoptAccByTargetModel = new Map();

  for (const { session, outcome } of validSessions) {
    const model = String(session.model || 'unknown').trim() || 'unknown';
    const observations = Array.isArray(session.targetObservations) ? session.targetObservations : [];

    for (const obs of observations) {
      if (!obs?.targetKey) continue;
      const targetKey = obs.targetKey;
      const targetType = obs.targetType || (targetKey.startsWith('prompt:') ? 'prompt' : 'skill');
      const targetName = obs.targetName || targetKey.slice(targetKey.indexOf(':') + 1);
      const assetSha256 = String(obs.assetSha256 || 'unknown').trim() || 'unknown';

      const bKey = `${targetKey}|${model}|${assetSha256}`;
      if (!bucketAccMap.has(bKey)) {
        bucketAccMap.set(bKey, createBucketAccumulator(targetKey, targetType, targetName, model, assetSha256));
      }
      accumulateObservationIntoBucket(bucketAccMap.get(bKey), session, outcome.tier, obs);

      if (!targetMetaMap.has(targetKey)) {
        targetMetaMap.set(targetKey, {
          targetKey,
          targetType,
          targetName,
          validSessionIds: new Set(),
          triggerCount: 0,
          defectCount: 0,
          defectSignalScore: 0,
          readonlyReadFileEnoentCount: 0,
          retryBurstCount: 0,
          outcomeCounts: {
            clean_success: 0,
            recovered_success: 0,
            unresolved_failure: 0,
          },
        });
      }
      const tm = targetMetaMap.get(targetKey);
      if (!tm.validSessionIds.has(session.sessionId)) {
        tm.validSessionIds.add(session.sessionId);
        tm.outcomeCounts[outcome.tier] += 1;
      }
      tm.triggerCount += Number(obs.triggerCount ?? 0);
      tm.defectCount += Number(obs.defectCount ?? 0);
      tm.defectSignalScore += Number(obs.defectSignalScore ?? 0);
      tm.readonlyReadFileEnoentCount += Number(obs.readonlyReadFileEnoentCount ?? 0);
      tm.retryBurstCount += Number(obs.retryBurstCount ?? 0);

      // Post-adopt observation slice for P1 evaluation
      const origin = originsMap.get(targetKey);
      if (origin && origin.active !== false && origin.adoptedAt) {
        const adoptedAtMs = Date.parse(origin.adoptedAt);
        if (Number.isFinite(adoptedAtMs) && Number.isFinite(session.lastActivityMs) && session.lastActivityMs >= adoptedAtMs) {
          const paKey = `${targetKey}|${model}`;
          if (!postAdoptAccByTargetModel.has(paKey)) {
            postAdoptAccByTargetModel.set(paKey, createBucketAccumulator(targetKey, targetType, targetName, model, 'post-adopt'));
          }
          accumulateObservationIntoBucket(postAdoptAccByTargetModel.get(paKey), session, outcome.tier, obs);
        }
      }
    }
  }

  const buckets = [...bucketAccMap.values()].map(finalizeBucket);

  // Compute deltaObs per (targetKey, model) across assetSha256 versions or against postAdoptBaseline
  const bucketsByTargetModel = new Map();
  for (const b of buckets) {
    const key = `${b.targetKey}|${b.model}`;
    if (!bucketsByTargetModel.has(key)) bucketsByTargetModel.set(key, []);
    bucketsByTargetModel.get(key).push(b);
  }
  for (const group of bucketsByTargetModel.values()) {
    group.sort((a, b) => (a.earliestActivityMs ?? 0) - (b.earliestActivityMs ?? 0) || a.assetSha256.localeCompare(b.assetSha256));
    const origin = originsMap.get(group[0].targetKey);
    const baseline = origin?.postAdoptBaseline ? extractBaselineForModel(origin.postAdoptBaseline, group[0].model) : null;
    const adoptedAtMs = origin?.adoptedAt ? Date.parse(origin.adoptedAt) : NaN;

    for (let i = 0; i < group.length; i += 1) {
      const cur = group[i];
      if (
        baseline
        && Number.isFinite(baseline.sObs)
        && Number.isFinite(adoptedAtMs)
        && cur.latestActivityMs !== null
        && cur.latestActivityMs >= adoptedAtMs
      ) {
        cur.deltaObs = round4(cur.sObs - baseline.sObs);
      } else if (i > 0) {
        cur.deltaObs = round4(cur.sObs - group[i - 1].sObs);
      } else {
        cur.deltaObs = null;
      }
    }
  }

  buckets.sort((a, b) => a.targetKey.localeCompare(b.targetKey) || a.model.localeCompare(b.model) || a.assetSha256.localeCompare(b.assetSha256));

  // Group finalized buckets by targetKey
  const bucketsByTarget = new Map();
  for (const b of buckets) {
    if (!bucketsByTarget.has(b.targetKey)) bucketsByTarget.set(b.targetKey, []);
    bucketsByTarget.get(b.targetKey).push(b);
  }

  // Group post-adopt model buckets by targetKey
  const postAdoptBucketsByTarget = new Map();
  for (const acc of postAdoptAccByTargetModel.values()) {
    const finalized = finalizeBucket(acc);
    if (!postAdoptBucketsByTarget.has(finalized.targetKey)) {
      postAdoptBucketsByTarget.set(finalized.targetKey, []);
    }
    postAdoptBucketsByTarget.get(finalized.targetKey).push(finalized);
  }

  // Four-way P0 -> P3 Pre-Optimization Triage
  const triageDecisions = [];
  const regressionAlerts = [];
  const p3Candidates = [];

  for (const tm of targetMetaMap.values()) {
    const targetBuckets = bucketsByTarget.get(tm.targetKey) ?? [];
    const modelSummaries = aggregateTargetByModel(targetBuckets);
    const validCount = tm.validSessionIds.size;
    const successCount = tm.outcomeCounts.clean_success + tm.outcomeCounts.recovered_success;
    const failureCount = tm.outcomeCounts.unresolved_failure;
    const successRatio = validCount > 0 ? round4(successCount / validCount) : null;
    const pureFailurePoolWarning = failureCount > 0 && successCount === 0;
    const readonlyEnoentShare = tm.defectCount > 0
      ? round4(tm.readonlyReadFileEnoentCount / tm.defectCount)
      : 0;
    const weightedSObs = targetBuckets.length > 0
      ? round4(
          targetBuckets.reduce((sum, b) => sum + (b.sObs * b.validSessionCount), 0)
          / Math.max(targetBuckets.reduce((sum, b) => sum + b.validSessionCount, 0), 1),
        )
      : 0;

    const origin = originsMap.get(tm.targetKey) ?? null;
    const postAdopt = origin
      ? evaluatePostAdoptRegression({
          origin,
          postAdoptBuckets: postAdoptBucketsByTarget.get(tm.targetKey) ?? [],
          nowMs,
        })
      : null;

    const common = {
      targetKey: tm.targetKey,
      targetType: tm.targetType,
      targetName: tm.targetName,
      validSessionCount: validCount,
      triggerCount: tm.triggerCount,
      defectCount: tm.defectCount,
      defectSignalScore: Number(tm.defectSignalScore.toFixed(2)),
      readonlyReadFileEnoentCount: tm.readonlyReadFileEnoentCount,
      readonlyEnoentShareOfDefects: readonlyEnoentShare,
      outcomeCounts: { ...tm.outcomeCounts },
      successRatio,
      pureFailurePoolWarning,
      sObs: weightedSObs,
      postAdopt,
      bucketCount: targetBuckets.length,
    };

    // P0 (readonly ENOENT >= 80% downgrade)
    if (tm.defectCount > 0 && readonlyEnoentShare >= READONLY_ENOENT_DOWNGRADE_RATIO) {
      triageDecisions.push({
        ...common,
        priority: 'P0',
        category: 'no_op',
        recommendedAction: 'no_op',
        advisory: 'brief_missing_paths_for_readonly',
        reason: 'readonly_read_file_enoent_dominant',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
      });
      continue;
    }

    // P1: POST_ADOPT_REGRESSION (0 LLM -> rollback)
    if (postAdopt && postAdopt.status === 'regressed') {
      const decision = {
        ...common,
        priority: 'P1',
        category: 'POST_ADOPT_REGRESSION',
        recommendedAction: 'rollback',
        advisory: null,
        reason: 'post_adopt_observational_regression',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
      };
      triageDecisions.push(decision);
      regressionAlerts.push({
        targetKey: tm.targetKey,
        targetType: tm.targetType,
        targetName: tm.targetName,
        recommendedAction: 'rollback',
        runId: postAdopt.runId,
        proposalId: postAdopt.proposalId,
        adoptedAt: postAdopt.adoptedAt,
        model: postAdopt.model,
        preSObs: postAdopt.preSObs,
        postSObs: postAdopt.postSObs,
        deltaObs: postAdopt.deltaObs,
        deltaFailureRate: postAdopt.deltaFailureRate,
        deltaErrorRate: postAdopt.deltaErrorRate,
        tokenGrowthRatio: postAdopt.tokenGrowthRatio,
      });
      continue;
    }

    // P0: cold / insufficient valid sessions / zero defects
    if (validCount < minValidSessions) {
      triageDecisions.push({
        ...common,
        priority: 'P0',
        category: 'no_op',
        recommendedAction: 'no_op',
        advisory: null,
        reason: 'insufficient_valid_sessions',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
      });
      continue;
    }
    if (tm.triggerCount < minTriggers) {
      triageDecisions.push({
        ...common,
        priority: 'P0',
        category: 'no_op',
        recommendedAction: 'no_op',
        advisory: null,
        reason: 'cold_asset_below_min_triggers',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
      });
      continue;
    }
    if (tm.defectCount === 0 || tm.defectSignalScore <= 0) {
      triageDecisions.push({
        ...common,
        priority: 'P0',
        category: 'no_op',
        recommendedAction: 'no_op',
        advisory: null,
        reason: 'zero_defects',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
      });
      continue;
    }

    // P2: TARGET_MODEL_MISMATCH (0 LLM -> upgrade_track, forbid skill text edit)
    const mismatch = detectTargetModelMismatch(modelSummaries, minValidSessions);
    if (mismatch) {
      triageDecisions.push({
        ...common,
        priority: 'P2',
        category: 'TARGET_MODEL_MISMATCH',
        recommendedAction: 'upgrade_track',
        recommendedTrack: mismatch.recommendedTrack,
        advisory: null,
        reason: 'low_tier_model_mismatch_high_tier_healthy',
        allowSkillTextEdit: false,
        llmCallsBudgeted: 0,
        selectedForReflection: false,
        modelComparison: mismatch,
      });
      continue;
    }

    // P3: SKILL_CONTENT_DEFECT (eligible for SkillOpt reflection queue)
    const impactScore = round4(tm.defectSignalScore * (1 + (1 - weightedSObs)));
    p3Candidates.push({
      ...common,
      priority: 'P3',
      category: 'SKILL_CONTENT_DEFECT',
      recommendedAction: 'reflect_and_edit',
      advisory: null,
      reason: 'confirmed_skill_content_defect',
      allowSkillTextEdit: true,
      impactScore,
    });
  }

  p3Candidates.sort((a, b) =>
    (b.defectSignalScore - a.defectSignalScore)
    || (b.impactScore - a.impactScore)
    || (b.defectCount - a.defectCount)
    || (b.validSessionCount - a.validSessionCount)
    || a.targetKey.localeCompare(b.targetKey),
  );

  const effectiveMaxTargets = Number.isInteger(maxTargets) && maxTargets >= 0
    ? maxTargets
    : DEFAULT_MAX_TARGETS;

  const reflectionTargetKeys = [];
  for (let idx = 0; idx < p3Candidates.length; idx += 1) {
    const selected = idx < effectiveMaxTargets;
    if (selected) reflectionTargetKeys.push(p3Candidates[idx].targetKey);
    triageDecisions.push({
      ...p3Candidates[idx],
      rank: idx + 1,
      selectedForReflection: selected,
      deferredByBudgetCap: !selected,
      llmCallsBudgeted: selected ? 4 : 0,
    });
  }

  const priorityRank = { P1: 1, P2: 2, P3: 3, P0: 4 };
  triageDecisions.sort((a, b) =>
    (priorityRank[a.priority] - priorityRank[b.priority])
    || ((a.rank ?? 999) - (b.rank ?? 999))
    || (b.defectSignalScore - a.defectSignalScore)
    || a.targetKey.localeCompare(b.targetKey),
  );

  const triageSummary = {
    total: triageDecisions.length,
    P0: triageDecisions.filter((d) => d.priority === 'P0').length,
    P1: triageDecisions.filter((d) => d.priority === 'P1').length,
    P2: triageDecisions.filter((d) => d.priority === 'P2').length,
    P3: triageDecisions.filter((d) => d.priority === 'P3').length,
    noOpCount: triageDecisions.filter((d) => d.category === 'no_op').length,
    rollbackCount: triageDecisions.filter((d) => d.category === 'POST_ADOPT_REGRESSION').length,
    upgradeTrackCount: triageDecisions.filter((d) => d.category === 'TARGET_MODEL_MISMATCH').length,
    contentDefectCount: triageDecisions.filter((d) => d.category === 'SKILL_CONTENT_DEFECT').length,
    selectedForReflectionCount: reflectionTargetKeys.length,
    deferredByBudgetCapCount: triageDecisions.filter((d) => d.deferredByBudgetCap === true).length,
    readonlyEnoentDowngradedCount: triageDecisions.filter((d) => d.advisory === 'brief_missing_paths_for_readonly').length,
    maxTargets: effectiveMaxTargets,
  };

  const anyTargetPureFailure = triageDecisions.some(
    (d) => d.selectedForReflection && d.pureFailurePoolWarning,
  );

  return {
    schemaVersion: 1,
    generatedAt: new Date(nowMs).toISOString(),
    outcomeBreakdown,
    successRatio: overallSuccessRatio,
    pureFailurePoolWarning: overallPureFailurePoolWarning || anyTargetPureFailure,
    buckets,
    triageSummary,
    triageDecisions,
    regressionAlerts,
    reflectionTargetKeys,
    sessionOutcomes: Object.fromEntries(
      [...sessionOutcomes.entries()].map(([id, o]) => [id, o.tier]),
    ),
  };
}
