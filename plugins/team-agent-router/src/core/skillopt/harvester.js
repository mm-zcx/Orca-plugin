import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJson, readTextWithRetry } from '../atomic-fs.js';
import { readTarEvents } from '../tar-log.js';
import {
  DEFAULT_MAX_TARGETS,
  DEFAULT_MIN_TRIGGERS,
  runSkillLensDiagnostics,
} from '../skilllens/diagnostics.js';
import { isInfraNoise, redactAndWrapExcerpt } from './noise-filter.js';

export const WATERMARK_SCHEMA_VERSION = 1;
export const HARVEST_SUMMARY_SCHEMA_VERSION = 1;
export const POST_ADOPT_REGRESSION_MIN_TRIGGERS = 3;
export const POST_ADOPT_REGRESSION_HEALTH_DROP = 0.15;

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function getWatermarkPath(dataDir) {
  return path.join(dataDir, 'skillopt', 'watermark.json');
}

export function getHarvestSummaryPath(dataDir) {
  return path.join(dataDir, 'skillopt', 'harvest-summary.json');
}

function round4(value) {
  return Number(value.toFixed(4));
}

function healthScoreOf(failureCount, triggers) {
  return triggers > 0 ? round4(1 - failureCount / triggers) : 1;
}

async function readWatermark(dataDir) {
  try {
    const raw = await readTextWithRetry(getWatermarkPath(dataDir));
    const parsed = JSON.parse(raw.replace(/^﻿/, ''));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Missing or corrupt watermark starts fresh
  }
  return {
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    lastRunAt: null,
    lastEventCount: 0,
  };
}

async function collectOriginBaselines(dataDir, globalSkillsDir) {
  const baselines = new Map();
  const scanDirs = [
    path.join(dataDir, 'skillopt', 'origins'),
    path.join(dataDir, 'prompts', 'overrides'),
    globalSkillsDir || path.join(os.homedir(), '.agents', 'skills'),
  ];

  async function walk(dir, depth = 0) {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && (ent.name === 'origin.json' || ent.name === '.tar-origin.json')) {
        try {
          const text = await fs.readFile(full, 'utf8');
          const parsed = JSON.parse(text.replace(/^﻿/, ''));
          if (parsed?.targetKey && parsed?.postAdoptBaseline && parsed.active !== false) {
            const candidate = {
              ...parsed.postAdoptBaseline,
              adoptedAt: parsed.adoptedAt || null,
              originPath: full,
              proposalId: parsed.proposalId || null,
              runId: parsed.runId || null,
            };
            const existing = baselines.get(parsed.targetKey);
            if (!existing || String(candidate.adoptedAt).localeCompare(String(existing.adoptedAt)) > 0) {
              baselines.set(parsed.targetKey, candidate);
            }
          }
        } catch {
          // Ignore malformed origin.json
        }
      }
    }
  }

  for (const dir of scanDirs) {
    await walk(dir, 0);
  }
  return baselines;
}

function mapEventToTargetKey(ev) {
  if (typeof ev.memberKey === 'string' && ev.memberKey.trim()) {
    return `prompt:${ev.memberKey.trim()}`;
  }
  if (typeof ev.targetKey === 'string' && ev.targetKey.trim()) {
    return ev.targetKey.trim();
  }
  if (typeof ev.skillName === 'string' && ev.skillName.trim()) {
    return `skill:${ev.skillName.trim()}`;
  }
  return null;
}

function normalizeId(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function readEventTimeMs(ev, fallbackMs) {
  const raw = ev?.t || ev?.ts || ev?.timestamp;
  const parsed = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

function buildSyntheticSessionsFromEvents(events, { cutoffMs, nowMs }) {
  const bySession = new Map();
  const linkByTerminal = new Map();
  const linkByDispatch = new Map();
  const linkBySession = new Map();

  const findLink = (terminalId, dispatchId, sessionId) => (
    (terminalId && linkByTerminal.get(terminalId))
    || (dispatchId && linkByDispatch.get(dispatchId))
    || (sessionId && linkBySession.get(sessionId))
    || null
  );

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    const ts = readEventTimeMs(ev, nowMs);
    if (ts < cutoffMs) continue;

    const terminalId = normalizeId(ev.terminalId);
    const dispatchId = normalizeId(ev.dispatchId);
    const sessionIdRaw = normalizeId(ev.sessionId);
    const explicitMemberKey = normalizeId(ev.memberKey);
    let link = findLink(terminalId, dispatchId, sessionIdRaw);

    if (
      explicitMemberKey
      && (dispatchId || terminalId)
      && (!link || link.memberKey !== explicitMemberKey || (dispatchId && link.dispatchId !== dispatchId))
    ) {
      link = {
        memberKey: explicitMemberKey,
        dispatchId: dispatchId || link?.dispatchId || '',
        sessionKey: dispatchId || terminalId,
      };
    }
    if (link) {
      if (dispatchId) linkByDispatch.set(dispatchId, link);
      if (terminalId) linkByTerminal.set(terminalId, link);
      if (sessionIdRaw) linkBySession.set(sessionIdRaw, link);
    }

    const attributed = link?.memberKey ? { ...ev, memberKey: link.memberKey } : ev;
    const sessionId = String(
      link?.sessionKey
      || sessionIdRaw
      || terminalId
      || dispatchId
      || (ev.event === 'dispatch' ? `dispatch-${i}` : `orca-session-${Math.floor(ts / 600_000)}`),
    );

    let session = bySession.get(sessionId);
    if (!session) {
      session = {
        conversationId: sessionId,
        model: String(ev.agent || ev.model || 'claude'),
        startedAtMs: ts,
        lastEventAtMs: ts,
        updatedAtMs: ts,
        turnCount: 0,
        steps: [],
        activatedTargets: new Map(),
        hasError: false,
        hasInfraAbort: false,
        finalOutcome: null,
        excerpts: [],
      };
      bySession.set(sessionId, session);
    }

    if (ts > session.lastEventAtMs) {
      session.lastEventAtMs = ts;
      session.updatedAtMs = ts;
    }
    if (ev.agent && session.model === 'claude') {
      session.model = String(ev.agent);
    }

    const targetKey = mapEventToTargetKey(attributed);
    const stepIndex = session.steps.length;

    if (targetKey) {
      session.activatedTargets.set(targetKey, {
        targetKey,
        stepIndex,
        readKind: 'runtime_skill_use',
        assetSha256: ev.assetSha256 || sha256Text(targetKey).slice(0, 16),
      });
    }

    const errorText = typeof ev.error === 'string' ? ev.error : '';
    const infra = errorText ? isInfraNoise(errorText) : false;
    if (infra) session.hasInfraAbort = true;

    const isFailure = ev.outcome === 'failure'
      || ev.ok === false
      || (Boolean(errorText) && !infra);
    if (isFailure) session.hasError = true;

    if (ev.outcome === 'success' || ev.outcome === 'failure' || ev.outcome === 'cancellation') {
      session.finalOutcome = ev.outcome;
    }

    session.turnCount += 1;
    session.steps.push({
      stepIndex,
      atMs: ts,
      type: ev.event || 'tool_call',
      tool: ev.tool || ev.event || 'tar',
      ok: !isFailure,
      error: errorText || undefined,
      targetKey: targetKey || undefined,
    });

    if (errorText || ev.taskSummary || ev.summary) {
      const snippet = [
        `[${ev.event || 'event'}]`,
        targetKey ? `target=${targetKey}` : '',
        ev.tool ? `tool=${ev.tool}` : '',
        ev.outcome ? `outcome=${ev.outcome}` : '',
        errorText ? `error=${errorText}` : '',
        ev.taskSummary ? `task=${ev.taskSummary}` : '',
      ].filter(Boolean).join(' ');
      if (snippet) {
        session.excerpts.push(redactAndWrapExcerpt(snippet, 512));
      }
    }
  }

  return [...bySession.values()].map((s) => {
    let outcomeTier = 'clean_success';
    if (s.hasInfraAbort) outcomeTier = 'infra_aborted';
    else if (s.finalOutcome === 'failure' || s.hasError) outcomeTier = 'unresolved_failure';
    else if (s.finalOutcome === 'cancellation') outcomeTier = 'infra_aborted';
    else if (s.turnCount < 1) outcomeTier = 'in_flight';

    return {
      conversationId: s.conversationId,
      model: s.model,
      outcomeTier,
      effectiveTurns: Math.max(2, s.turnCount),
      lastEventAtMs: s.lastEventAtMs,
      steps: s.steps,
      activations: [...s.activatedTargets.values()],
      excerpts: s.excerpts,
      failures: s.steps
        .filter((st) => st.ok === false)
        .map((st) => ({
          stepIndex: st.stepIndex,
          tool: st.tool,
          error: st.error || 'execution failure',
          readonlyEnoent: /enoent/i.test(st.error || ''),
          excerpt: redactAndWrapExcerpt(`${st.tool}: ${st.error || 'failed'}`, 512),
        })),
    };
  });
}

export async function harvestOrcaObservations({
  dataDir,
  globalSkillsDir = '',
  orcaSessions = [],
  windowDays = 7,
  minTriggers = DEFAULT_MIN_TRIGGERS,
  maxTargets = DEFAULT_MAX_TARGETS,
  now = Date.now,
} = {}) {
  if (!dataDir) throw new Error('harvestOrcaObservations requires dataDir');

  const nowMs = typeof now === 'function' ? now() : Date.now();
  const safeWindowDays = Math.max(1, Math.min(30, Number(windowDays) || 7));
  const cutoffMs = nowMs - safeWindowDays * 24 * 60 * 60 * 1000;

  const prevWatermark = await readWatermark(dataDir);
  const events = await readTarEvents(dataDir, { limit: 2000 }).catch(() => []);
  const sessions = buildSyntheticSessionsFromEvents(events, { cutoffMs, nowMs });
  const originBaselines = await collectOriginBaselines(dataDir, globalSkillsDir);

  let diagnostics;
  try {
    diagnostics = runSkillLensDiagnostics({
      sessions,
      activeOrigins: originBaselines,
      minTriggers,
      maxTargets,
      nowMs,
    });
  } catch {
    diagnostics = null;
  }

  // Fallback compact summary if runSkillLensDiagnostics expects richer transcript shape
  const targetMap = new Map();
  const createTally = (targetKey) => ({
    targetKey,
    triggers: 0,
    successCount: 0,
    failureCount: 0,
    models: {},
    failureExcerpts: [],
    successExcerpts: [],
  });
  const recordTally = (tally, session) => {
    tally.triggers += 1;
    const m = session.model || 'claude';
    if (!tally.models[m]) tally.models[m] = { triggers: 0, failures: 0 };
    tally.models[m].triggers += 1;

    if (session.outcomeTier === 'unresolved_failure') {
      tally.failureCount += 1;
      tally.models[m].failures += 1;
      if (tally.failureExcerpts.length < 5) {
        tally.failureExcerpts.push(...session.excerpts.slice(0, 2));
      }
    } else {
      tally.successCount += 1;
      if (tally.successExcerpts.length < 5) {
        tally.successExcerpts.push(...session.excerpts.slice(0, 2));
      }
    }
  };

  for (const s of sessions) {
    if (s.outcomeTier === 'infra_aborted' || s.outcomeTier === 'in_flight') continue;
    for (const act of s.activations) {
      if (!targetMap.has(act.targetKey)) {
        targetMap.set(act.targetKey, createTally(act.targetKey));
      }
      const row = targetMap.get(act.targetKey);
      recordTally(row, s);

      const adoptedAtMs = Date.parse(originBaselines.get(act.targetKey)?.adoptedAt ?? '');
      if (Number.isFinite(adoptedAtMs)) {
        row.postAdopt = row.postAdopt || createTally(act.targetKey);
        if ((s.steps[act.stepIndex]?.atMs ?? s.lastEventAtMs) >= adoptedAtMs) {
          recordTally(row.postAdopt, s);
        }
      }
    }
  }

  const triageDecisions = [];
  const regressionAlerts = [];
  const modelMismatchSuggestions = [];
  const defectTargets = [];

  for (const row of targetMap.values()) {
    const failureRate = row.triggers > 0 ? row.failureCount / row.triggers : 0;
    const healthScore = healthScoreOf(row.failureCount, row.triggers);
    const baseline = originBaselines.get(row.targetKey);

    if (baseline) {
      const observed = row.postAdopt?.triggers > 0 ? row.postAdopt : row;
      const observedHealth = healthScoreOf(observed.failureCount, observed.triggers);
      const minTriggersForRegression = POST_ADOPT_REGRESSION_MIN_TRIGGERS;
      const drop = POST_ADOPT_REGRESSION_HEALTH_DROP;
      const targetRegressed = observed.triggers >= minTriggersForRegression
        && typeof baseline.healthScore === 'number'
        && observedHealth < baseline.healthScore - drop;
      const regressedModels = [];
      for (const [model, st] of Object.entries(observed.models)) {
        const baseModel = baseline.byModel?.[model];
        if (st.triggers >= minTriggersForRegression && typeof baseModel?.healthScore === 'number'
          && healthScoreOf(st.failures, st.triggers) < baseModel.healthScore - drop) {
          regressedModels.push(model);
        }
      }

      if (targetRegressed || regressedModels.length > 0) {
        const alert = {
          priority: 'P1',
          code: 'POST_ADOPT_REGRESSION',
          targetKey: row.targetKey,
          runId: baseline.runId,
          proposalId: baseline.proposalId,
          model: !targetRegressed && regressedModels.length === 1 ? regressedModels[0] : null,
          regressedModels,
          triggers: observed.triggers,
          baselineHealth: baseline.healthScore ?? null,
          currentHealth: targetRegressed ? observedHealth : healthScore,
          failureRate: Number(failureRate.toFixed(4)),
          recommendation: '采纳后观测健康度下降，请勿继续改写，建议人工一键无损回滚。',
        };
        regressionAlerts.push(alert);
        triageDecisions.push(alert);
        continue;
      }
    }

    if (row.triggers < minTriggers || row.failureCount === 0) {
      triageDecisions.push({
        priority: 'P0',
        code: 'no_op',
        targetKey: row.targetKey,
        triggers: row.triggers,
        healthScore,
        reason: row.failureCount === 0 ? 'zero_defects' : 'below_min_triggers',
      });
      continue;
    }

    // Check model mismatch (e.g. codex/execution model failing while claude succeeds)
    const modelStats = Object.entries(row.models);
    const hasHealthyModel = modelStats.some(([, st]) => st.triggers >= 2 && st.failures === 0);
    const hasFailingModel = modelStats.some(([, st]) => st.triggers >= 2 && st.failures / st.triggers >= 0.5);
    if (hasHealthyModel && hasFailingModel) {
      const suggestion = {
        priority: 'P2',
        code: 'TARGET_MODEL_MISMATCH',
        targetKey: row.targetKey,
        recommendedTrack: 'balanced',
        recommendedAgent: 'claude',
        triggers: row.triggers,
        healthScore,
        recommendation: '问题集中在轻量执行模型，高轨模型表现健康；建议将此成员升轨至 balanced / deep，暂不改写文本。',
      };
      modelMismatchSuggestions.push(suggestion);
      triageDecisions.push(suggestion);
      continue;
    }

    const defect = {
      priority: 'P3',
      code: 'SKILL_CONTENT_DEFECT',
      targetKey: row.targetKey,
      triggers: row.triggers,
      successCount: row.successCount,
      failureCount: row.failureCount,
      availableSuccessCount: row.successCount,
      healthScore,
      failureExcerpts: row.failureExcerpts,
      successExcerpts: row.successExcerpts,
    };
    defectTargets.push(defect);
    triageDecisions.push(defect);
  }

  defectTargets.sort((a, b) => b.failureCount - a.failureCount || b.triggers - a.triggers);
  const selectedTargets = defectTargets.slice(0, maxTargets);

  const nextWatermark = {
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    lastRunAt: new Date(nowMs).toISOString(),
    lastEventCount: events.length,
    windowDays: safeWindowDays,
  };
  await atomicWriteJson(getWatermarkPath(dataDir), nextWatermark).catch(() => {});

  const recordedAt = new Date(nowMs).toISOString();
  const status = regressionAlerts.length > 0
    ? 'regression_detected'
    : (selectedTargets.length > 0
        ? 'candidates_ready'
        : (modelMismatchSuggestions.length > 0 ? 'routing_recommendations' : 'no_op'));

  const skillLensBuckets = Array.isArray(diagnostics?.buckets) ? diagnostics.buckets : [];
  const validSessionCount = sessions.filter((s) => s.outcomeTier !== 'infra_aborted' && s.outcomeTier !== 'in_flight').length;
  const byTarget = {};
  for (const row of targetMap.values()) {
    const byModel = {};
    for (const [model, st] of Object.entries(row.models)) {
      const bucket = skillLensBuckets.find((b) => b?.targetKey === row.targetKey && b?.model === model);
      byModel[model] = {
        sessionCount: st.triggers,
        validSessionCount: st.triggers,
        triggers: st.triggers,
        failures: st.failures,
        failureRate: Number((st.triggers > 0 ? st.failures / st.triggers : 0).toFixed(4)),
        healthScore: healthScoreOf(st.failures, st.triggers),
        ...(Number.isFinite(bucket?.sObs) ? { sObs: bucket.sObs } : {}),
        ...(Number.isFinite(bucket?.nonNoiseErrorRate) ? { nonNoiseErrorRate: bucket.nonNoiseErrorRate } : {}),
        ...(Number.isFinite(bucket?.avgMarginalTokens) ? { avgMarginalTokens: bucket.avgMarginalTokens } : {}),
        ...(bucket?.assetSha256 ? { assetSha256: bucket.assetSha256 } : {}),
      };
    }
    byTarget[row.targetKey] = {
      targetKey: row.targetKey,
      recordedAt,
      triggers: row.triggers,
      successCount: row.successCount,
      failures: row.failureCount,
      failureCount: row.failureCount,
      failureRate: Number((row.triggers > 0 ? row.failureCount / row.triggers : 0).toFixed(4)),
      healthScore: healthScoreOf(row.failureCount, row.triggers),
      validSessionCount: row.triggers,
      sessionCount: row.triggers,
      byModel,
    };
  }

  const harvestSummary = {
    schemaVersion: HARVEST_SUMMARY_SCHEMA_VERSION,
    recordedAt,
    status,
    windowDays: safeWindowDays,
    scannedEvents: events.length,
    validSessions: validSessionCount,
    byTarget,
    diagnostics: {
      buckets: skillLensBuckets,
      triageDecisions,
      regressionAlerts,
      modelMismatchSuggestions,
      selectedTargets,
    },
  };
  await atomicWriteJson(getHarvestSummaryPath(dataDir), harvestSummary, {
    spaces: 2,
    mode: 0o600,
    dirMode: 0o700,
  }).catch(() => {});

  return {
    ok: true,
    status,
    source: 'orca-observations',
    windowDays: safeWindowDays,
    scannedEvents: events.length,
    scannedOrcaSessions: Array.isArray(orcaSessions) ? orcaSessions.length : 0,
    validSessions: validSessionCount,
    previousWatermark: prevWatermark.lastRunAt,
    watermark: nextWatermark,
    summaryPath: getHarvestSummaryPath(dataDir),
    budgetPolicy: {
      maxTargets,
      maxWeeklyLlmCalls: 10,
      privilegeIsolation: 'tar_skillopt_apply_forbidden_in_automation',
    },
    diagnostics: {
      triageDecisions,
      regressionAlerts,
      modelMismatchSuggestions,
      selectedTargets,
      skillLensRaw: diagnostics ? { summary: diagnostics.summary || null } : null,
    },
  };
}
