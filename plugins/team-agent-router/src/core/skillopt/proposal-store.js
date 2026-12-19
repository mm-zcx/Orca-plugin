import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  atomicWriteJson,
  atomicWriteText,
  enqueueFileTx,
  readTextWithRetry,
} from '../atomic-fs.js';
import { parseFrontmatter } from '../prompt-registry.js';
import {
  ORCA_RESERVED_SKILL_NAMES,
  getReservedSkillNames,
} from '../skill-projection.js';
import { evaluateProposalGates } from './gate-evaluator.js';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,128}$/;
const ALLOWED_STATUSES = new Set(['staged', 'adopted', 'rejected', 'rolled_back']);
const ALLOWED_PROPOSAL_KINDS = new Set(['refinement', 'incubation']);

function assertSafeSegment(value, label) {
  if (typeof value !== 'string' || !SAFE_SEGMENT_RE.test(value) || value === '.' || value === '..') {
    throw new Error(`Invalid ${label} "${String(value)}": must match ${SAFE_SEGMENT_RE}`);
  }
  return value;
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function getProposalsRoot(dataDir) {
  return path.join(dataDir, 'skillopt', 'proposals');
}

function makeDefaultRunId(now = new Date()) {
  const iso = now.toISOString().replace(/[-:]/g, '').slice(0, 15);
  return `run-${iso}-${crypto.randomBytes(3).toString('hex')}`;
}

function makeDefaultProposalId(targetName, memberKey) {
  const raw = (memberKey || targetName || 'proposal')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'proposal';
  return `prop-${raw}-${crypto.randomBytes(3).toString('hex')}`;
}

async function readJsonFile(filePath, fallback = null) {
  try {
    const raw = await readTextWithRetry(filePath);
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function renderRunReportMarkdown(report) {
  const lines = [
    `# SkillOpt Proposal Run: ${report.runId}`,
    '',
    `- Updated: ${report.updatedAt}`,
    `- Proposals: ${report.proposals.length}`,
    '',
    '| Proposal ID | Target | Type | Tier | Status | Base -> Candidate | Diff |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const p of report.proposals) {
    const target = p.memberKey || p.targetName || '-';
    const baseScore = p.gate3Details?.baseScore ?? p.regressionEvidence?.baseScore ?? '-';
    const candScore = p.gate3Details?.candidateScore ?? p.regressionEvidence?.candidateScore ?? '-';
    const diffSummary = p.boundedEdit ? `+${p.boundedEdit.added}/-${p.boundedEdit.removed}` : '-';
    lines.push(`| ${p.proposalId} | ${target} | ${p.targetType} | ${p.assetClass || '-'} | ${p.status} | ${baseScore} -> ${candScore} | ${diffSummary} |`);
  }
  return lines.join('\n') + '\n';
}

async function rebuildRunReports(runDir, runId) {
  const entries = await fs.readdir(runDir, { withFileTypes: true }).catch(() => []);
  const proposals = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const meta = await readJsonFile(path.join(runDir, entry.name, 'meta.json'));
    if (meta && meta.proposalId) {
      proposals.push(meta);
    }
  }
  proposals.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const report = {
    schemaVersion: 1,
    runId,
    updatedAt: new Date().toISOString(),
    proposals,
  };
  await atomicWriteJson(path.join(runDir, 'report.json'), report, { spaces: 2 });
  await atomicWriteText(path.join(runDir, 'report.md'), renderRunReportMarkdown(report));
}

/**
 * Evaluate all three Validation Gates and atomically stage a Staged Proposal if all pass.
 */
export async function stageProposal({
  dataDir,
  runId = '',
  proposalId = '',
  targetType,
  assetClass = '',
  targetName = '',
  memberKey = '',
  baseContent = '',
  candidateContent = '',
  regressionEvidence = null,
  evalJudge = null,
  availableSuccessCount = undefined,
  proposalKind = 'refinement',
  sourcePath = '',
  notes = '',
  reservedSkillNames = null,
  skipDynamicReserved = false,
  execFileImpl = undefined,
} = {}) {
  if (!dataDir) {
    throw new Error('stageProposal requires dataDir');
  }

  const resolvedProposalKind = typeof proposalKind === 'string' && proposalKind.trim()
    ? proposalKind.trim()
    : 'refinement';
  if (!ALLOWED_PROPOSAL_KINDS.has(resolvedProposalKind)) {
    return {
      ok: false,
      staged: false,
      error: `Invalid proposalKind "${String(proposalKind)}"; expected "refinement" | "incubation"`,
      gate: null,
    };
  }

  // Q1=B early hard reject: never stage proposals targeting Orca's 11+ reserved built-in skills
  let effectiveReserved = null;
  if (targetType === 'skill') {
    effectiveReserved = new Set(ORCA_RESERVED_SKILL_NAMES);
    if (reservedSkillNames) {
      for (const n of reservedSkillNames) {
        if (typeof n === 'string' && n.trim()) effectiveReserved.add(n.trim().toLowerCase());
      }
    } else if (!skipDynamicReserved && process.env.ORCA_TAR_DISABLE_CLI_PROBE !== '1') {
      const dynamicSet = await getReservedSkillNames({ execFileImpl }).catch(() => ORCA_RESERVED_SKILL_NAMES);
      for (const n of dynamicSet) effectiveReserved.add(String(n).toLowerCase());
    }

    const candFm = typeof candidateContent === 'string' && candidateContent.trim()
      ? parseFrontmatter(candidateContent)
      : null;
    const candidateNames = [
      String(targetName ?? '').trim(),
      typeof candFm?.data?.name === 'string' ? candFm.data.name.trim() : '',
    ].filter(Boolean);

    for (const name of candidateNames) {
      if (effectiveReserved.has(name.toLowerCase())) {
        return {
          ok: false,
          staged: false,
          code: 'RESERVED_ORCA_SKILL_NAME',
          error: `RESERVED_ORCA_SKILL_NAME: skill "${name}" is a reserved Orca built-in skill and is hard-rejected at stage_proposal`,
          gate: null,
        };
      }
    }
  }

  const gate = evaluateProposalGates({
    targetType,
    assetClass,
    targetName,
    memberKey,
    baseContent,
    candidateContent,
    regressionEvidence,
    evalJudge,
    availableSuccessCount,
    reservedSkillNames: effectiveReserved,
  });

  if (!gate.passed) {
    return {
      ok: false,
      staged: false,
      error: `Validation Gate failed: ${gate.reasons.join('; ')}`,
      gate,
    };
  }

  const resolvedRunId = runId ? assertSafeSegment(runId, 'runId') : makeDefaultRunId();
  const resolvedProposalId = proposalId
    ? assertSafeSegment(proposalId, 'proposalId')
    : makeDefaultProposalId(targetName, memberKey);

  const runDir = path.join(getProposalsRoot(dataDir), resolvedRunId);
  const propDir = path.join(runDir, resolvedProposalId);
  const nowIso = new Date().toISOString();

  const gate3Metrics = gate.gates.regressionComparison.metrics;
  const persistedEvalJudge = {
    rubricVersion: gate3Metrics.rubricVersion,
    baselineScores: gate3Metrics.baselineScores,
    candidateScores: gate3Metrics.candidateScores,
    independentJudge: gate3Metrics.independentJudge,
    abOrderWinner: gate3Metrics.abOrderWinner,
    baOrderWinner: gate3Metrics.baOrderWinner,
    addressedFailureIds: gate3Metrics.addressedFailureIds,
    preservedSuccessIds: gate3Metrics.preservedSuccessIds,
    regressionRisk: gate3Metrics.regressionRisk,
    ...(gate3Metrics.availableSuccessCount !== null
      ? { availableSuccessCount: gate3Metrics.availableSuccessCount }
      : {}),
    ...(gate3Metrics.pureFailurePoolWarning ? { pureFailurePoolWarning: true } : {}),
    ...(gate3Metrics.summary ? { summary: gate3Metrics.summary } : {}),
  };

  const persistedRegressionEvidence = {
    ...(regressionEvidence && typeof regressionEvidence === 'object' && !Array.isArray(regressionEvidence)
      ? regressionEvidence
      : {}),
    ...persistedEvalJudge,
    baseScore: gate3Metrics.baseScore,
    candidateScore: gate3Metrics.candidateScore,
  };

  const meta = {
    schemaVersion: 1,
    proposalKind: resolvedProposalKind,
    proposalId: resolvedProposalId,
    runId: resolvedRunId,
    status: 'staged',
    createdAt: nowIso,
    updatedAt: nowIso,
    targetType,
    assetClass,
    targetName,
    memberKey,
    sourcePath,
    notes,
    baseSha256: sha256Hex(baseContent),
    candidateSha256: sha256Hex(candidateContent),
    boundedEdit: gate.gates.boundedEdit.metrics,
    evalJudge: persistedEvalJudge,
    gate3Details: gate3Metrics,
    regressionEvidence: persistedRegressionEvidence,
    gatePassed: true,
  };

  const gateRecord = {
    passed: gate.passed,
    gates: gate.gates,
    reasons: gate.reasons,
  };

  await enqueueFileTx(path.join(runDir, 'report.json'), async () => {
    await atomicWriteJson(path.join(propDir, 'meta.json'), meta, { spaces: 2 });
    await atomicWriteText(path.join(propDir, 'candidate.md'), candidateContent);
    await atomicWriteText(path.join(propDir, 'diff.patch'), gate.diff);
    await atomicWriteJson(path.join(propDir, 'gate.json'), gateRecord, { spaces: 2 });
    await rebuildRunReports(runDir, resolvedRunId);
  });

  return {
    ok: true,
    staged: true,
    runId: resolvedRunId,
    proposalId: resolvedProposalId,
    meta,
    gate,
    paths: {
      dir: propDir,
      metaPath: path.join(propDir, 'meta.json'),
      candidatePath: path.join(propDir, 'candidate.md'),
      patchPath: path.join(propDir, 'diff.patch'),
      gatePath: path.join(propDir, 'gate.json'),
      reportJsonPath: path.join(runDir, 'report.json'),
      reportMdPath: path.join(runDir, 'report.md'),
    },
  };
}

/**
 * List staged/adopted/rejected proposals across runs or for a specific runId/status.
 */
export async function listProposals({
  dataDir,
  runId = '',
  status = '',
} = {}) {
  if (!dataDir) {
    throw new Error('listProposals requires dataDir');
  }

  const root = getProposalsRoot(dataDir);
  const runDirs = [];
  if (runId) {
    assertSafeSegment(runId, 'runId');
    runDirs.push(runId);
  } else {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) runDirs.push(entry.name);
    }
  }

  const proposals = [];
  for (const rId of runDirs) {
    const rDir = path.join(root, rId);
    const propEntries = await fs.readdir(rDir, { withFileTypes: true }).catch(() => []);
    for (const pEntry of propEntries) {
      if (!pEntry.isDirectory()) continue;
      const meta = await readJsonFile(path.join(rDir, pEntry.name, 'meta.json'));
      if (!meta || !meta.proposalId) continue;
      if (status && meta.status !== status) continue;
      proposals.push({
        proposalKind: meta.proposalKind || 'refinement',
        ...meta,
      });
    }
  }

  proposals.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return {
    ok: true,
    total: proposals.length,
    proposals,
  };
}

async function resolveProposalDir(dataDir, runId, proposalId) {
  assertSafeSegment(proposalId, 'proposalId');
  const root = getProposalsRoot(dataDir);
  if (runId) {
    assertSafeSegment(runId, 'runId');
    return { runId, propDir: path.join(root, runId, proposalId) };
  }

  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(root, entry.name, proposalId);
    const meta = await readJsonFile(path.join(candidate, 'meta.json'));
    if (meta) {
      return { runId: entry.name, propDir: candidate };
    }
  }
  return null;
}

/**
 * Retrieve a single proposal including its meta, candidateContent, diff, and gate output.
 */
export async function getProposal({
  dataDir,
  runId = '',
  proposalId = '',
} = {}) {
  if (!dataDir) throw new Error('getProposal requires dataDir');
  if (!proposalId) return { ok: false, error: 'proposalId is required' };

  const located = await resolveProposalDir(dataDir, runId, proposalId);
  if (!located) {
    return { ok: false, error: `Proposal "${proposalId}" not found` };
  }

  const meta = await readJsonFile(path.join(located.propDir, 'meta.json'));
  if (!meta) {
    return { ok: false, error: `Proposal "${proposalId}" not found` };
  }

  const [candidateContent, diff, gate] = await Promise.all([
    readTextWithRetry(path.join(located.propDir, 'candidate.md')).catch(() => ''),
    readTextWithRetry(path.join(located.propDir, 'diff.patch')).catch(() => ''),
    readJsonFile(path.join(located.propDir, 'gate.json'), null),
  ]);

  return {
    ok: true,
    proposal: {
      proposalKind: meta.proposalKind || 'refinement',
      ...meta,
      candidateContent,
      diff,
      gate,
    },
  };
}

/**
 * Atomically update proposal status (used by adopt/rollback flows in #21).
 */
export async function updateProposalStatus({
  dataDir,
  runId = '',
  proposalId = '',
  status,
  details = {},
} = {}) {
  if (!dataDir) throw new Error('updateProposalStatus requires dataDir');
  if (!proposalId) return { ok: false, error: 'proposalId is required' };
  if (!ALLOWED_STATUSES.has(status)) {
    return { ok: false, error: `Invalid proposal status "${String(status)}"` };
  }

  const located = await resolveProposalDir(dataDir, runId, proposalId);
  if (!located) {
    return { ok: false, error: `Proposal "${proposalId}" not found` };
  }

  const runDir = path.join(getProposalsRoot(dataDir), located.runId);
  const metaPath = path.join(located.propDir, 'meta.json');

  return enqueueFileTx(path.join(runDir, 'report.json'), async () => {
    const existing = await readJsonFile(metaPath);
    if (!existing) {
      return { ok: false, error: `Proposal "${proposalId}" not found` };
    }
    const nextMeta = {
      ...existing,
      ...(details && typeof details === 'object' ? details : {}),
      proposalId: existing.proposalId,
      runId: existing.runId,
      status,
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(metaPath, nextMeta, { spaces: 2 });
    await rebuildRunReports(runDir, located.runId);
    return { ok: true, meta: nextMeta };
  });
}
