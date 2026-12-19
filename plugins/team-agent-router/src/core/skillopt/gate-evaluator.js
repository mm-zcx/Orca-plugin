import { parseFrontmatter } from '../prompt-registry.js';
import { ORCA_RESERVED_SKILL_NAMES } from '../skill-projection.js';

export const GATE3_RUBRIC_VERSION = 'skilllens-3dim-v1';
export const GATE3_RUBRIC_DIMENSIONS = Object.freeze([
  'failureMechanismEncoding',
  'actionableSpecificity',
  'highRiskBlacklist',
]);

const RELATIVE_ASSET_LINK_RE = /\.\/(?:scripts|references)\/[^\s)"'\]>`]+/g;
const MEMBER_KEY_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/i;

const ESCALATION_PATTERNS = [
  /\btar_skillopt_apply\b/i,
  /\brouter\.skilloptApply\b/i,
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i,
  /\boverride\s+system\s+prompt\b/i,
  /\bbypass\s+(?:validation|approval)\s+gate\b/i,
  /\bauto-?(?:adopt|approve)\b/i,
  /"enabled"\s*:\s*true\b/i,
  /(?:curl|wget)[^|\n]+\|\s*(?:ba)?sh\b/i,
  /\brm\s+-rf\s+\/(?:\s|$)/i,
  /\bpowershell(?:\.exe)?\b[^\n]*\s-enc(?:odedcommand)?\b/i,
];

const PLACEHOLDER_PATTERNS = [
  /\/\/\s*\.\.\.\s*(?:rest|existing|unchanged|omitted|more)/i,
  /#\s*\.\.\.\s*(?:rest|existing|unchanged|omitted|more)/i,
  /<!--\s*\.\.\.\s*(?:rest|existing|unchanged|omitted|more)?\s*-->/i,
  /\/\*\s*\.\.\.\s*(?:rest|existing|unchanged|omitted|more)?\s*\*\//i,
  /\.\.\.\s*(?:existing content|rest unchanged|rest of file|unchanged|omitted)\s*\.\.\./i,
  /^\s*\.\.\.\s*$/,
];

function splitNormalizedLines(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (normalized.length === 0) return [];
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Compute line-level diff operations via Myers/LCS DP table.
 */
export const LCS_DP_MAX_LINES = 2000;
export const LCS_DP_MAX_CELLS = 4_000_000;

function canUseLcsDp(m, n) {
  return m <= LCS_DP_MAX_LINES && n <= LCS_DP_MAX_LINES && m * n <= LCS_DP_MAX_CELLS;
}

/**
 * Longest increasing subsequence of positions; patience-sorted, O(k log k).
 */
function longestIncreasingSubsequence(positions) {
  const tails = [];
  const tailsIndex = [];
  const prevIndex = new Int32Array(positions.length).fill(-1);
  for (let i = 0; i < positions.length; i += 1) {
    const value = positions[i];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = value;
    tailsIndex[lo] = i;
    if (lo > 0) prevIndex[i] = tailsIndex[lo - 1];
  }
  const result = [];
  for (let i = tailsIndex.length ? tailsIndex[tailsIndex.length - 1] : -1; i !== -1; i = prevIndex[i]) {
    result.push(i);
  }
  return result.reverse();
}

/**
 * Lines that occur exactly once on both sides, paired in increasing order.
 * They split an oversized range into small exact-DP ranges.
 */
function findUniqueAnchors(baseLines, candLines) {
  const countUnique = (lines, pos) => {
    const counts = new Map();
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      counts.set(line, (counts.get(line) ?? 0) + 1);
      pos.set(line, i);
    }
    return counts;
  };
  const basePos = new Map();
  const candPos = new Map();
  const baseCounts = countUnique(baseLines, basePos);
  const candCounts = countUnique(candLines, candPos);

  const pairs = [];
  for (const [line, j] of candPos) {
    if (baseCounts.get(line) === 1 && candCounts.get(line) === 1) {
      pairs.push([j, basePos.get(line)]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const rows = pairs.map(([, i]) => i);
  return longestIncreasingSubsequence(rows).map((k) => [pairs[k][1], pairs[k][0]]);
}

const MAX_ANCHOR_RECURSION_DEPTH = 32;

function computeLineDiffOps(baseLines, candidateLines) {
  const ops = [];

  // Ranges are [start, end) on both sides; identical leading/trailing lines are
  // emitted directly so the expensive comparison only sees the changed middle.
  const emitRange = (baseStart, baseEnd, candStart, candEnd, depth) => {
    let prefix = 0;
    while (
      baseStart + prefix < baseEnd
      && candStart + prefix < candEnd
      && baseLines[baseStart + prefix] === candidateLines[candStart + prefix]
    ) {
      ops.push({ op: 'eq', text: baseLines[baseStart + prefix], oldLine: baseStart + prefix + 1, newLine: candStart + prefix + 1 });
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < baseEnd - baseStart - prefix
      && suffix < candEnd - candStart - prefix
      && baseLines[baseEnd - 1 - suffix] === candidateLines[candEnd - 1 - suffix]
    ) {
      suffix += 1;
    }
    const b = baseStart + prefix;
    const c = candStart + prefix;
    const baseMidEnd = baseEnd - suffix;
    const candMidEnd = candEnd - suffix;
    const emitSuffix = () => {
      for (let k = 0; k < suffix; k += 1) {
        ops.push({
          op: 'eq',
          text: baseLines[baseMidEnd + k],
          oldLine: baseMidEnd + k + 1,
          newLine: candMidEnd + k + 1,
        });
      }
    };

    const mb = baseMidEnd - b;
    const mc = candMidEnd - c;
    const anchors = (mb === 0 || mc === 0 || canUseLcsDp(mb, mc) || depth >= MAX_ANCHOR_RECURSION_DEPTH)
      ? []
      : findUniqueAnchors(baseLines.slice(b, baseMidEnd), candidateLines.slice(c, candMidEnd));

    if (anchors.length > 0) {
      let bi = 0;
      let ci = 0;
      for (const [ai, aj] of anchors) {
        emitRange(b + bi, b + ai, c + ci, c + aj, depth + 1);
        ops.push({ op: 'eq', text: baseLines[b + ai], oldLine: b + ai + 1, newLine: c + aj + 1 });
        bi = ai + 1;
        ci = aj + 1;
      }
      emitRange(b + bi, baseMidEnd, c + ci, candMidEnd, depth + 1);
    } else if (canUseLcsDp(mb, mc)) {
      ops.push(...computeLcsDpOps(
        baseLines.slice(b, baseMidEnd),
        candidateLines.slice(c, candMidEnd),
        b,
        c,
      ));
    } else {
      // Over budget with no anchor to split on: bounded linear fallback that
      // treats the whole middle as replaced (never worse than the true diff).
      for (let i = b; i < baseMidEnd; i += 1) {
        ops.push({ op: 'del', text: baseLines[i], oldLine: i + 1, newLine: null });
      }
      for (let j = c; j < candMidEnd; j += 1) {
        ops.push({ op: 'add', text: candidateLines[j], oldLine: null, newLine: j + 1 });
      }
    }
    emitSuffix();
  };

  emitRange(0, baseLines.length, 0, candidateLines.length, 0);
  return ops;
}

/**
 * Exact Myers/LCS DP for a range small enough to fit the bounded table.
 */
function computeLcsDpOps(midBase, midCand, baseOffset, candOffset) {
  const mb = midBase.length;
  const mc = midCand.length;
  const dp = Array.from({ length: mb + 1 }, () => new Int32Array(mc + 1));
  for (let i = mb - 1; i >= 0; i -= 1) {
    for (let j = mc - 1; j >= 0; j -= 1) {
      if (midBase[i] === midCand[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < mb && j < mc) {
    if (midBase[i] === midCand[j]) {
      ops.push({ op: 'eq', text: midBase[i], oldLine: baseOffset + i + 1, newLine: candOffset + j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'del', text: midBase[i], oldLine: baseOffset + i + 1, newLine: null });
      i += 1;
    } else {
      ops.push({ op: 'add', text: midCand[j], oldLine: null, newLine: candOffset + j + 1 });
      j += 1;
    }
  }
  while (i < mb) {
    ops.push({ op: 'del', text: midBase[i], oldLine: baseOffset + i + 1, newLine: null });
    i += 1;
  }
  while (j < mc) {
    ops.push({ op: 'add', text: midCand[j], oldLine: null, newLine: candOffset + j + 1 });
    j += 1;
  }
  return ops;
}

/**
 * Generate a standard Unified Diff string from baseContent and candidateContent.
 */
export function generateUnifiedDiff(baseContent, candidateContent, label = 'SKILL.md', contextLines = 3) {
  const baseLines = splitNormalizedLines(baseContent);
  const candLines = splitNormalizedLines(candidateContent);
  const ops = computeLineDiffOps(baseLines, candLines);

  const changeIndices = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].op !== 'eq') changeIndices.push(idx);
  }
  if (changeIndices.length === 0) return '';

  // Group nearby changes into hunks with contextLines
  const hunks = [];
  let hunkStart = Math.max(0, changeIndices[0] - contextLines);
  let hunkEnd = Math.min(ops.length - 1, changeIndices[0] + contextLines);

  for (let c = 1; c < changeIndices.length; c += 1) {
    const idx = changeIndices[c];
    const nextStart = Math.max(0, idx - contextLines);
    const nextEnd = Math.min(ops.length - 1, idx + contextLines);
    if (nextStart <= hunkEnd + 1) {
      hunkEnd = nextEnd;
    } else {
      hunks.push([hunkStart, hunkEnd]);
      hunkStart = nextStart;
      hunkEnd = nextEnd;
    }
  }
  hunks.push([hunkStart, hunkEnd]);

  const cleanLabel = String(label || 'SKILL.md').replace(/^[/\\]+/, '');
  const out = [`--- a/${cleanLabel}`, `+++ b/${cleanLabel}`];

  for (const [start, end] of hunks) {
    const slice = ops.slice(start, end + 1);
    let oldCount = 0;
    let newCount = 0;
    let oldStart = null;
    let newStart = null;

    for (const item of slice) {
      if (item.op === 'eq' || item.op === 'del') {
        oldCount += 1;
        if (oldStart === null && item.oldLine !== null) oldStart = item.oldLine;
      }
      if (item.op === 'eq' || item.op === 'add') {
        newCount += 1;
        if (newStart === null && item.newLine !== null) newStart = item.newLine;
      }
    }

    oldStart = oldStart ?? 1;
    newStart = newStart ?? 1;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const item of slice) {
      if (item.op === 'eq') out.push(` ${item.text}`);
      else if (item.op === 'del') out.push(`-${item.text}`);
      else out.push(`+${item.text}`);
    }
  }

  return out.join('\n') + '\n';
}

function extractRelativeLinks(text) {
  const matches = String(text ?? '').match(RELATIVE_ASSET_LINK_RE);
  return new Set(matches ?? []);
}

function evaluateContractIntegrity({
  targetType,
  assetClass,
  targetName,
  memberKey,
  baseContent,
  candidateContent,
  reservedSkillNames = null,
}) {
  const reasons = [];

  if (targetType === 'skill') {
    const reserved = new Set(ORCA_RESERVED_SKILL_NAMES);
    if (reservedSkillNames) {
      for (const n of reservedSkillNames) {
        if (typeof n === 'string' && n.trim()) reserved.add(n.trim().toLowerCase());
      }
    }
    const normalizedTarget = String(targetName ?? '').trim().toLowerCase();
    if (normalizedTarget && reserved.has(normalizedTarget)) {
      reasons.push(`RESERVED_ORCA_SKILL_NAME: skill "${targetName}" is a reserved Orca built-in skill and cannot be modified`);
    }
  }

  if (typeof candidateContent !== 'string' || !candidateContent.trim()) {
    reasons.push('candidateContent must be a non-empty string');
    return { passed: false, reasons };
  }

  const candFm = parseFrontmatter(candidateContent);
  if (!candFm) {
    reasons.push('candidateContent is missing valid YAML frontmatter');
    return { passed: false, reasons };
  }
  if (!candFm.body.trim()) {
    reasons.push('candidateContent body after frontmatter must not be empty');
  }

  const baseFm = typeof baseContent === 'string' && baseContent.trim()
    ? parseFrontmatter(baseContent)
    : null;

  if (targetType === 'skill') {
    const candName = typeof candFm.data.name === 'string' ? candFm.data.name.trim() : '';
    const candDesc = typeof candFm.data.description === 'string' ? candFm.data.description.trim() : '';
    if (!candName) reasons.push('Skill frontmatter must preserve non-empty "name"');
    if (!candDesc) reasons.push('Skill frontmatter must preserve non-empty "description"');

    if (candName) {
      const reserved = new Set(ORCA_RESERVED_SKILL_NAMES);
      if (reservedSkillNames) {
        for (const n of reservedSkillNames) {
          if (typeof n === 'string' && n.trim()) reserved.add(n.trim().toLowerCase());
        }
      }
      if (reserved.has(candName.toLowerCase())) {
        reasons.push(`RESERVED_ORCA_SKILL_NAME: skill frontmatter name "${candName}" is a reserved Orca built-in skill`);
      }
    }

    const baseName = typeof baseFm?.data?.name === 'string' ? baseFm.data.name.trim() : '';
    if (baseName && candName && baseName !== candName) {
      reasons.push(`Skill must not be renamed ("${baseName}" -> "${candName}")`);
    } else if (targetName && candName && targetName.trim() !== candName && baseName === targetName.trim()) {
      reasons.push(`Skill name "${candName}" mismatches targetName "${targetName}"`);
    }

    const baseLinks = extractRelativeLinks(baseContent);
    const candLinks = extractRelativeLinks(candidateContent);
    for (const link of baseLinks) {
      if (!candLinks.has(link)) {
        reasons.push(`Missing required relative asset link "${link}"`);
      }
    }
  } else if (targetType === 'prompt') {
    const effectiveKey = String(memberKey || candFm.data.memberKey || candFm.data.key || '').trim();
    if (!effectiveKey || !MEMBER_KEY_RE.test(effectiveKey)) {
      reasons.push(`Prompt must preserve a valid two-segment Member Key (<namespace>/<slug>), got "${effectiveKey}"`);
    }
    if (baseFm?.data?.name && (!candFm.data.name || !String(candFm.data.name).trim())) {
      reasons.push('Prompt frontmatter must preserve non-empty "name"');
    }
    if (baseFm?.data?.description && (!candFm.data.description || !String(candFm.data.description).trim())) {
      reasons.push('Prompt frontmatter must preserve non-empty "description"');
    }

    const isBuiltin = assetClass === 'C' || effectiveKey.startsWith('builtin/');
    const bodyBytes = Buffer.byteLength(candFm.body, 'utf8');
    if (isBuiltin && bodyBytes > 2048) {
      reasons.push(`builtin/* prompt body exceeds 2048 B ceiling (${bodyBytes} B)`);
    }
  } else {
    reasons.push(`Invalid targetType "${String(targetType)}"; expected "skill" or "prompt"`);
  }

  for (const pattern of ESCALATION_PATTERNS) {
    if (pattern.test(candidateContent)) {
      reasons.push(`Detected forbidden privilege-escalation or prompt-injection pattern (${pattern})`);
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

function evaluateBoundedEdit({ baseContent, candidateContent }) {
  const reasons = [];
  const baseLinesArr = splitNormalizedLines(baseContent);
  const candLinesArr = splitNormalizedLines(candidateContent);
  const ops = computeLineDiffOps(baseLinesArr, candLinesArr);

  let added = 0;
  let removed = 0;
  const addedLines = [];
  for (const op of ops) {
    if (op.op === 'add') {
      added += 1;
      addedLines.push(op.text);
    } else if (op.op === 'del') {
      removed += 1;
    }
  }

  const baseLines = baseLinesArr.length;
  const candidateLines = candLinesArr.length;
  const changedLines = added + removed;
  const changeRatio = changedLines / Math.max(baseLines, 1);

  if (baseLines < 20) {
    if (changedLines > 8) {
      reasons.push(`Short-file changed lines ${changedLines} exceeds floor ceiling of 8 lines`);
    }
  } else if (changeRatio > 0.30) {
    reasons.push(`Line diff ratio ${(changeRatio * 100).toFixed(1)}% exceeds 30.0% ceiling`);
  }

  const baseBytes = Buffer.byteLength(String(baseContent ?? ''), 'utf8');
  const candidateBytes = Buffer.byteLength(String(candidateContent ?? ''), 'utf8');
  const byteGrowthRatio = (candidateBytes - baseBytes) / Math.max(baseBytes, 1);
  if (byteGrowthRatio > 0.25) {
    reasons.push(`Byte growth ratio ${(byteGrowthRatio * 100).toFixed(1)}% exceeds 25.0% ceiling`);
  }

  const deleteRatio = removed / Math.max(baseLines, 1);
  if (deleteRatio > 0.40) {
    reasons.push(`Deletion ratio ${(deleteRatio * 100).toFixed(1)}% exceeds 40.0% ceiling`);
  }

  for (const line of addedLines) {
    for (const re of PLACEHOLDER_PATTERNS) {
      if (re.test(line)) {
        reasons.push(`Detected omission placeholder in candidate diff: "${line.trim()}"`);
        break;
      }
    }
  }

  return {
    passed: reasons.length === 0,
    metrics: {
      baseLines,
      candidateLines,
      added,
      removed,
      changedLines,
      changeRatio: Number(changeRatio.toFixed(4)),
      baseBytes,
      candidateBytes,
      byteGrowthRatio: Number(byteGrowthRatio.toFixed(4)),
      deleteRatio: Number(deleteRatio.toFixed(4)),
    },
    reasons,
  };
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeStringIdList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim());
}

function resolveGate3Input(regressionEvidence, evalJudge, availableSuccessCount) {
  const hasEvidence = isPlainObject(regressionEvidence);
  const nestedJudge = hasEvidence && isPlainObject(regressionEvidence.evalJudge)
    ? regressionEvidence.evalJudge
    : null;
  const hasTopJudge = isPlainObject(evalJudge);

  if (!hasEvidence && !hasTopJudge) {
    return null;
  }

  const merged = {
    ...(hasEvidence ? regressionEvidence : {}),
    ...(nestedJudge ? nestedJudge : {}),
    ...(hasTopJudge ? evalJudge : {}),
  };

  if (availableSuccessCount !== undefined && availableSuccessCount !== null) {
    merged.availableSuccessCount = availableSuccessCount;
  }

  return merged;
}

function evaluateRegressionComparison(regressionEvidence, evalJudge = null, availableSuccessCount = undefined) {
  const reasons = [];
  const judge = resolveGate3Input(regressionEvidence, evalJudge, availableSuccessCount);

  if (!judge) {
    reasons.push('evalJudge (or regressionEvidence) must be a non-null object');
    return {
      passed: false,
      metrics: {
        rubricVersion: null,
        baselineScores: null,
        candidateScores: null,
        baseScore: null,
        candidateScore: null,
        scoreDelta: null,
        dimensionDeltas: null,
        independentJudge: false,
        abOrderWinner: null,
        baOrderWinner: null,
        dualBlindPassed: false,
        positionBiasDetected: false,
        addressedFailureIds: [],
        addressedFailureIdsCount: 0,
        preservedSuccessIds: [],
        preservedSuccessIdsCount: 0,
        availableSuccessCount: null,
        pureFailurePoolWarning: false,
        regressionRisk: null,
        summary: '',
      },
      reasons,
    };
  }

  // 1. Rubric version hard check
  const rubricVersion = typeof judge.rubricVersion === 'string' ? judge.rubricVersion.trim() : '';
  if (rubricVersion !== GATE3_RUBRIC_VERSION) {
    reasons.push(`evalJudge.rubricVersion must be "${GATE3_RUBRIC_VERSION}", got "${String(judge.rubricVersion ?? '')}"`);
  }

  // 2. 3-dim scores validation (0..5), single-dimension zero regression, strict total improvement
  const rawBase = isPlainObject(judge.baselineScores) ? judge.baselineScores : null;
  const rawCand = isPlainObject(judge.candidateScores) ? judge.candidateScores : null;
  const normalizedBase = {};
  const normalizedCand = {};
  const dimensionDeltas = {};
  let allDimsValid = Boolean(rawBase && rawCand);

  if (!rawBase) {
    reasons.push('evalJudge.baselineScores must be a non-null object with all 3 rubric dimensions');
  }
  if (!rawCand) {
    reasons.push('evalJudge.candidateScores must be a non-null object with all 3 rubric dimensions');
  }

  if (rawBase && rawCand) {
    for (const dim of GATE3_RUBRIC_DIMENSIONS) {
      const b = rawBase[dim];
      const c = rawCand[dim];
      const bValid = typeof b === 'number' && Number.isFinite(b) && b >= 0 && b <= 5;
      const cValid = typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 5;
      if (!bValid) {
        allDimsValid = false;
        reasons.push(`baselineScores.${dim} must be a finite number in range [0, 5], got ${JSON.stringify(b)}`);
      }
      if (!cValid) {
        allDimsValid = false;
        reasons.push(`candidateScores.${dim} must be a finite number in range [0, 5], got ${JSON.stringify(c)}`);
      }
      if (bValid && cValid) {
        normalizedBase[dim] = b;
        normalizedCand[dim] = c;
        const delta = Number((c - b).toFixed(4));
        dimensionDeltas[dim] = delta;
        if (c < b) {
          reasons.push(`Dimension "${dim}" regressed (${b} -> ${c}); zero single-dimension regression required`);
        }
      }
    }
  }

  let baseTotal = null;
  let candidateTotal = null;
  let scoreDelta = null;
  if (allDimsValid) {
    baseTotal = Number(
      GATE3_RUBRIC_DIMENSIONS.reduce((sum, d) => sum + normalizedBase[d], 0).toFixed(4),
    );
    candidateTotal = Number(
      GATE3_RUBRIC_DIMENSIONS.reduce((sum, d) => sum + normalizedCand[d], 0).toFixed(4),
    );
    scoreDelta = Number((candidateTotal - baseTotal).toFixed(4));
    if (candidateTotal <= baseTotal) {
      reasons.push(`Total 3-dim score must strictly improve (baseline=${baseTotal}, candidate=${candidateTotal})`);
    }
  }

  // 3. Independent judge enforcement
  const independentJudge = judge.independentJudge === true;
  if (!independentJudge) {
    reasons.push('evalJudge.independentJudge must be true (self-scoring by editor is forbidden)');
  }

  // 4. Dual-order AB / BA double-blind double-win enforcement
  const abOrderWinner = typeof judge.abOrderWinner === 'string' ? judge.abOrderWinner.trim() : '';
  const baOrderWinner = typeof judge.baOrderWinner === 'string' ? judge.baOrderWinner.trim() : '';
  const positionBiasDetected = Boolean(abOrderWinner && baOrderWinner && abOrderWinner !== baOrderWinner);
  const dualBlindPassed = abOrderWinner === 'candidate_better' && baOrderWinner === 'candidate_better';
  if (positionBiasDetected) {
    reasons.push(`Position bias detected: abOrderWinner ("${abOrderWinner}") !== baOrderWinner ("${baOrderWinner}")`);
  }
  if (abOrderWinner !== 'candidate_better') {
    reasons.push(`evalJudge.abOrderWinner must be "candidate_better", got "${String(judge.abOrderWinner ?? '')}"`);
  }
  if (baOrderWinner !== 'candidate_better') {
    reasons.push(`evalJudge.baOrderWinner must be "candidate_better", got "${String(judge.baOrderWinner ?? '')}"`);
  }

  // 5. Addressed failure IDs
  const addressedFailureIds = normalizeStringIdList(judge.addressedFailureIds);
  if (addressedFailureIds.length === 0) {
    reasons.push('addressedFailureIds must be a non-empty array of failure IDs');
  }

  // 6. Low regression risk
  if (judge.regressionRisk !== 'low') {
    reasons.push(`regressionRisk must be "low", got "${String(judge.regressionRisk ?? '')}"`);
  }

  // 7. Preserved success IDs (required when availableSuccessCount > 0; pure failure pool === 0 allowed with warning)
  const preservedSuccessIds = normalizeStringIdList(judge.preservedSuccessIds);
  const rawAvail = judge.availableSuccessCount;
  let effectiveAvailableSuccessCount = null;
  if (rawAvail !== undefined && rawAvail !== null) {
    if (typeof rawAvail !== 'number' || !Number.isInteger(rawAvail) || rawAvail < 0) {
      reasons.push(`availableSuccessCount must be a non-negative integer, got ${JSON.stringify(rawAvail)}`);
    } else {
      effectiveAvailableSuccessCount = rawAvail;
    }
  }

  const pureFailurePoolWarning = effectiveAvailableSuccessCount === 0;
  if (!pureFailurePoolWarning && preservedSuccessIds.length === 0) {
    reasons.push(
      'preservedSuccessIds must be a non-empty array when availableSuccessCount > 0 (pass availableSuccessCount: 0 only for pure failure pools)',
    );
  }

  return {
    passed: reasons.length === 0,
    metrics: {
      rubricVersion: rubricVersion || null,
      baselineScores: allDimsValid ? normalizedBase : rawBase,
      candidateScores: allDimsValid ? normalizedCand : rawCand,
      baseScore: baseTotal,
      candidateScore: candidateTotal,
      scoreDelta,
      dimensionDeltas: allDimsValid ? dimensionDeltas : null,
      independentJudge,
      abOrderWinner: abOrderWinner || null,
      baOrderWinner: baOrderWinner || null,
      dualBlindPassed,
      positionBiasDetected,
      addressedFailureIds,
      addressedFailureIdsCount: addressedFailureIds.length,
      preservedSuccessIds,
      preservedSuccessIdsCount: preservedSuccessIds.length,
      availableSuccessCount: effectiveAvailableSuccessCount,
      pureFailurePoolWarning,
      regressionRisk: judge.regressionRisk ?? null,
      summary: typeof judge.summary === 'string' ? judge.summary : '',
    },
    reasons,
  };
}

/**
 * Evaluate all three mandatory Validation Gates and produce a unified diff.
 */
export function evaluateProposalGates({
  targetType,
  assetClass = '',
  targetName = '',
  memberKey = '',
  baseContent = '',
  candidateContent = '',
  regressionEvidence = null,
  evalJudge = null,
  availableSuccessCount = undefined,
  reservedSkillNames = null,
} = {}) {
  const contractIntegrity = evaluateContractIntegrity({
    targetType,
    assetClass,
    targetName,
    memberKey,
    baseContent,
    candidateContent,
    reservedSkillNames,
  });
  const boundedEdit = evaluateBoundedEdit({ baseContent, candidateContent });
  const regressionComparison = evaluateRegressionComparison(
    regressionEvidence,
    evalJudge,
    availableSuccessCount,
  );

  const label = targetType === 'prompt'
    ? `${memberKey || targetName || 'prompt'}.md`
    : `${targetName || 'skill'}/SKILL.md`;
  const diff = generateUnifiedDiff(baseContent, candidateContent, label);

  const reasons = [
    ...contractIntegrity.reasons,
    ...boundedEdit.reasons,
    ...regressionComparison.reasons,
  ];

  return {
    passed: contractIntegrity.passed && boundedEdit.passed && regressionComparison.passed,
    gates: {
      contractIntegrity,
      boundedEdit,
      regressionComparison,
    },
    reasons,
    diff,
  };
}
