import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson, readTextWithRetry } from '../atomic-fs.js';
import { execOrcaCliCommand } from '../orca-catalog.js';
import {
  DEFAULT_MAX_TARGETS,
  DEFAULT_MIN_TRIGGERS,
  classifySkillRead,
  computeLinearDecayWeight,
  runSkillLensDiagnostics,
} from '../skilllens/diagnostics.js';
import { readTarEvents, readTarLogMeta } from '../tar-log.js';
import { isInfraNoise, redactAndWrapExcerpt } from './noise-filter.js';
import { loadSessionIndex, lookupSessionIndexEntry } from './session-index.js';

export const WATERMARK_SCHEMA_VERSION = 2;
export const HARVEST_SUMMARY_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_DISPATCHES_PER_TICK = 20;
export const POST_ADOPT_REGRESSION_MIN_TRIGGERS = 3;
export const POST_ADOPT_REGRESSION_HEALTH_DROP = 0.15;

const TAR_META_RE = /<!--\s*TAR-META:\s*(\{[^\r\n]{2,2048}\})\s*-->/;
const READ_TOOL_RE = /^(?:read|read_file|view_file|readfile|cat|open_file)$/i;
const EDIT_TOOL_RE = /^(?:edit|edit_file|write|write_file|replace_file_content|multi_replace_file_content|apply_patch|patch)$/i;
const VERIFY_TOOL_RE = /^(?:bash|shell|run_command|execute|terminal|test|run_tests)$/i;
const SKILL_TOOL_RE = /^(?:skill|load_skill|use_skill)$/i;
const PLANNING_TOOLS = new Set([
  'tar_plan_team',
  'tar_resolve_member',
  'tar_catalog_search',
  'tar_status',
  'tar_config',
]);
const PLANNING_EVENTS = new Set([
  'plan_created',
  'resolve_member',
  'resolve_batch',
  'tar/member-resolved',
  'tar/complexity-missing',
  'tar/host-model-drift',
  'tar/subagent-observed',
  'tar/swarm-observed',
  'prompt_gate',
  'config_update',
  'config_auto_recommend',
  'skillopt_harvest',
  'skillopt_stage',
  'skillopt_reject',
  'skillopt_adopt',
  'skillopt_rollback',
]);
const BUNDLED_ASSET_REF_RE = /(?:^|\/)(?:scripts|references|examples)\/[^/\s]+/i;
const VERIFY_CMD_RE = /\b(?:npm|pnpm|yarn|bun|node|pytest|vitest|jest|cargo|go|make|orca\s+plugin\s+(?:test|check))\b/i;

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function round4(value) {
  return Number.isFinite(value) ? Number(value.toFixed(4)) : 0;
}

function cleanStr(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function normalizeModelValue(raw) {
  const s = cleanStr(raw);
  if (!s || s.toLowerCase() === 'auto' || s.toLowerCase() === 'default') return 'unknown';
  return s;
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const startObj = trimmed.indexOf('{');
    const startArr = trimmed.indexOf('[');
    let start = -1;
    let end = -1;
    if (startObj >= 0 && (startArr < 0 || startObj < startArr)) {
      start = startObj;
      end = trimmed.lastIndexOf('}');
    } else if (startArr >= 0) {
      start = startArr;
      end = trimmed.lastIndexOf(']');
    }
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function getWatermarkPath(dataDir) {
  return path.join(dataDir, 'skillopt', 'watermark.json');
}

export function getHarvestSummaryPath(dataDir) {
  return path.join(dataDir, 'skillopt', 'harvest-summary.json');
}

function createEmptyWatermark() {
  return {
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    lastRunAt: null,
    lastEventCount: 0,
    windowDays: 7,
    tarLogOffset: 0,
    tarLogInode: null,
    orchestrationCursors: {},
    referencedPlanIds: [],
    notifiedKeys: {
      regressions: {},
      proposals: {},
    },
  };
}

function normalizeWatermark(raw) {
  const base = createEmptyWatermark();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  return {
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null,
    lastEventCount: Number.isFinite(raw.lastEventCount) ? Number(raw.lastEventCount) : 0,
    windowDays: Number.isFinite(raw.windowDays) ? Number(raw.windowDays) : 7,
    tarLogOffset: Number.isFinite(raw.tarLogOffset) ? Number(raw.tarLogOffset) : 0,
    tarLogInode: Number.isFinite(raw.tarLogInode) ? Number(raw.tarLogInode) : null,
    orchestrationCursors: raw.orchestrationCursors && typeof raw.orchestrationCursors === 'object' && !Array.isArray(raw.orchestrationCursors)
      ? { ...raw.orchestrationCursors }
      : {},
    referencedPlanIds: Array.isArray(raw.referencedPlanIds)
      ? [...new Set(raw.referencedPlanIds.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))]
      : [],
    notifiedKeys: {
      regressions: raw.notifiedKeys?.regressions && typeof raw.notifiedKeys.regressions === 'object' && !Array.isArray(raw.notifiedKeys.regressions)
        ? { ...raw.notifiedKeys.regressions }
        : {},
      proposals: raw.notifiedKeys?.proposals && typeof raw.notifiedKeys.proposals === 'object' && !Array.isArray(raw.notifiedKeys.proposals)
        ? { ...raw.notifiedKeys.proposals }
        : {},
    },
  };
}

export async function readWatermark(dataDir) {
  try {
    const raw = await readTextWithRetry(getWatermarkPath(dataDir));
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return normalizeWatermark(parsed);
  } catch {
    return createEmptyWatermark();
  }
}

export async function updateWatermarkNotifiedKeys(
  dataDir,
  {
    regressions = {},
    proposals = {},
    nowMs = Date.now(),
  } = {},
) {
  if (!dataDir) return null;
  const current = await readWatermark(dataDir);
  const next = {
    ...current,
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    notifiedKeys: {
      regressions: {
        ...current.notifiedKeys.regressions,
        ...(regressions && typeof regressions === 'object' ? regressions : {}),
      },
      proposals: {
        ...current.notifiedKeys.proposals,
        ...(proposals && typeof proposals === 'object' ? proposals : {}),
      },
    },
  };
  // Bound notifiedKeys maps to 200 newest entries each so watermark stays compact
  const pruneMap = (record) => {
    const entries = Object.entries(record).filter(([k, v]) => k && typeof v === 'string');
    entries.sort((a, b) => String(b[1]).localeCompare(String(a[1])));
    return Object.fromEntries(entries.slice(0, 200));
  };
  next.notifiedKeys.regressions = pruneMap(next.notifiedKeys.regressions);
  next.notifiedKeys.proposals = pruneMap(next.notifiedKeys.proposals);
  if (!next.lastRunAt) {
    next.lastRunAt = new Date(nowMs).toISOString();
  }
  await atomicWriteJson(getWatermarkPath(dataDir), next, {
    spaces: 2,
    mode: 0o600,
    dirMode: 0o700,
  });
  return next;
}

export function readEventTimeMs(ev, fallbackMs) {
  const raw = ev?.t ?? ev?.ts ?? ev?.timestamp ?? ev?.updatedAt ?? ev?.createdAt ?? ev?.endedAt ?? ev?.startedAt;
  const parsed = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * Parse line-2 (or header) `<!-- TAR-META: {...} -->` comment from an Orca Task spec or brief.
 */
export function parseTarMetaFromSpec(specText) {
  if (typeof specText !== 'string' || !specText) return null;
  // Inspect top 12 lines to keep parsing O(1) and resilient to minor preamble wrapping
  const head = specText.split(/\r?\n/, 12).join('\n');
  const match = TAR_META_RE.exec(head) || TAR_META_RE.exec(specText.slice(0, 4096));
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      v: Number(parsed.v ?? 1),
      planId: cleanStr(parsed.planId) || null,
      planTaskId: cleanStr(parsed.planTaskId) || null,
      roleKey: cleanStr(parsed.roleKey) || null,
      track: cleanStr(parsed.track) || null,
      personaSha256: cleanStr(parsed.personaSha256) || null,
      isolation: cleanStr(parsed.isolation) || null,
      writeTools: typeof parsed.writeTools === 'boolean' ? parsed.writeTools : null,
      plannedAgent: cleanStr(parsed.plannedAgent) || null,
      plannedModel: cleanStr(parsed.plannedModel) || null,
      plannedEffort: cleanStr(parsed.plannedEffort) || null,
    };
  } catch {
    return null;
  }
}

function extractFilePathFromInput(input) {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  if (typeof input !== 'object') return '';
  for (const key of ['Path', 'path', 'file_path', 'filePath', 'AbsolutePath', 'absolute_path', 'targetFile', 'file']) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return input[key].trim();
    }
  }
  return '';
}

function extractCommandFromInput(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['CommandLine', 'command', 'cmd', 'script']) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return input[key].trim();
    }
  }
  return '';
}

function extractSkillNameFromInput(input) {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  if (typeof input !== 'object') return '';
  for (const key of ['skill', 'skillName', 'name', 'id']) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return input[key].trim().replace(/^\//, '');
    }
  }
  return '';
}

function sanitizeErrorHead(rawError, maxChars = 256) {
  const text = cleanStr(rawError);
  if (!text) return '';
  const wrapped = redactAndWrapExcerpt(text, Math.max(maxChars * 2, 512));
  const inner = wrapped
    .replace(/^<untrusted_transcript_excerpt>\n/, '')
    .replace(/\n<\/untrusted_transcript_excerpt>$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return inner.length > maxChars ? `${inner.slice(0, maxChars - 3)}...` : inner;
}

/**
 * O(1) observe-only sanitizer for broadened `agent.tool.after` hook events.
 * Captures: tar_* calls, SKILL.md reads (classified via classifySkillRead), Skill tool invocations,
 * and tool error heads (<=256 chars redacted). Returns null for routine non-error noise.
 */
export function buildSanitizedToolAfterEvent(event, { workspaceDirs = [] } = {}) {
  if (!event || typeof event !== 'object') return null;
  const tool = cleanStr(event.tool || event.name);
  if (!tool) return null;

  const isTarTool = tool.includes('tar_');
  const isPlanningTool = PLANNING_TOOLS.has(tool);
  const input = event.input && typeof event.input === 'object' ? event.input : null;
  const filePath = extractFilePathFromInput(input);
  const isReadTool = READ_TOOL_RE.test(tool);
  const isSkillTool = SKILL_TOOL_RE.test(tool);

  let skillReadKind = null;
  let skillName = '';
  let skillInvoke = false;
  if (isSkillTool) {
    skillName = extractSkillNameFromInput(input);
    if (skillName) {
      skillInvoke = true;
      skillReadKind = 'runtime_load';
    }
  } else if (isReadTool && filePath && /skill\.md$/i.test(filePath)) {
    const cls = classifySkillRead(filePath, { workspaceDirs, source: 'read_file' });
    if (cls.kind === 'runtime_load' || cls.kind === 'repo_source_audit') {
      skillReadKind = cls.kind;
      skillName = cls.skillName;
    }
  }

  const rawError = cleanStr(
    event.error
    || (event.isError ? (event.output || event.result || 'tool_error') : '')
    || (typeof event.exitCode === 'number' && event.exitCode !== 0 ? `exitCode=${event.exitCode}` : ''),
  );
  const isError = Boolean(
    event.isError === true
    || event.ok === false
    || (typeof event.exitCode === 'number' && event.exitCode !== 0)
    || Boolean(rawError),
  );

  // Drop routine non-error, non-tar, non-skill tool calls to keep tar.ndjson O(1) & low-noise
  if (!isTarTool && !skillReadKind && !skillInvoke && !isError) {
    return null;
  }

  const errorHead = isError ? sanitizeErrorHead(rawError || `${tool} failed`, 256) : '';
  const infraNoise = isError ? isInfraNoise(errorHead) : false;
  const readOnlyEnoent = Boolean(isError && isReadTool && /enoent|no such file|not found/i.test(errorHead));

  return {
    event: 'tool_after',
    tool,
    ...(isTarTool ? { isTarTool: true } : {}),
    ...(isPlanningTool ? { isPlanningTool: true } : {}),
    agent: cleanStr(event.agent) || undefined,
    model: normalizeModelValue(event.model) !== 'unknown' ? normalizeModelValue(event.model) : undefined,
    workspaceId: cleanStr(event.workspaceId) || undefined,
    terminalId: cleanStr(event.terminalId) || undefined,
    sessionId: cleanStr(event.sessionId) || undefined,
    paneKey: cleanStr(event.paneKey) || undefined,
    ...(skillReadKind ? { skillReadKind } : {}),
    ...(skillName ? { skillName } : {}),
    ...(skillInvoke ? { skillInvoke: true } : {}),
    ...(isError ? { isError: true, errorHead, infraNoise } : {}),
    ...(readOnlyEnoent ? { readOnlyEnoent: true } : {}),
  };
}

/**
 * Strictly read active origin.json baselines from plugin-private `<dataDir>/skillopt/origins/` ONLY.
 * Never scans ~/.agents/skills/ or writes .tar-origin.json sidecars.
 */
async function collectOriginBaselines(dataDir) {
  const originsMap = new Map();
  const originsRoot = path.join(dataDir, 'skillopt', 'origins');

  async function walk(dir, depth = 0) {
    if (depth > 3) return;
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
      } else if (ent.isFile() && ent.name === 'origin.json') {
        try {
          const text = await fs.readFile(full, 'utf8');
          const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
          if (parsed?.targetKey && parsed.active !== false) {
            const existing = originsMap.get(parsed.targetKey);
            if (!existing || String(parsed.adoptedAt).localeCompare(String(existing.adoptedAt)) > 0) {
              originsMap.set(parsed.targetKey, {
                ...parsed,
                originPath: full,
              });
            }
          }
        } catch {
          // Ignore malformed origin.json
        }
      }
    }
  }

  await walk(originsRoot, 0);
  return originsMap;
}

async function readPlanLedger(dataDir, planId) {
  if (!dataDir || !planId || !/^[A-Za-z0-9._-]{1,128}$/.test(planId)) return null;
  const planPath = path.join(dataDir, 'plans', planId, 'plan.json');
  try {
    const raw = await readTextWithRetry(planPath);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function defaultOrcaCliRunner(args) {
  try {
    const { stdout } = await execOrcaCliCommand(args, {
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout ?? ''), data: safeJsonParse(String(stdout ?? '')) };
  } catch (err) {
    const stdout = String(err?.stdout ?? '');
    return {
      ok: false,
      stdout,
      data: safeJsonParse(stdout),
      error: err?.message || String(err),
    };
  }
}

function unwrapCliResult(data) {
  if (data && typeof data === 'object' && !Array.isArray(data) && data.result && typeof data.result === 'object') {
    return data.result;
  }
  return data;
}

function extractListFromCliPayload(data, candidateKeys) {
  if (Array.isArray(data)) return data;
  const unwrapped = unwrapCliResult(data);
  if (Array.isArray(unwrapped)) return unwrapped;
  if (!unwrapped || typeof unwrapped !== 'object') return [];
  for (const key of candidateKeys) {
    if (Array.isArray(unwrapped[key])) return unwrapped[key];
    if (key === 'transcript' && unwrapped.transcript && typeof unwrapped.transcript === 'object' && Array.isArray(unwrapped.transcript.messages)) {
      return unwrapped.transcript.messages;
    }
  }
  return [];
}

function flattenTranscriptEntries(rawEntries) {
  if (!Array.isArray(rawEntries)) return [];
  const out = [];
  for (const entry of rawEntries) {
    if (!entry || typeof entry !== 'object') continue;
    if (Array.isArray(entry.blocks) && entry.blocks.length > 0) {
      const textParts = [];
      let hasToolBlock = false;
      for (const block of entry.blocks) {
        if (!block || typeof block !== 'object') continue;
        const bType = cleanStr(block.type || block.kind).toLowerCase();
        if (bType === 'tool-call' || bType === 'tool_call' || bType === 'tool_use' || bType === 'tool-result' || bType === 'tool_result') {
          hasToolBlock = true;
        } else if (typeof block.text === 'string' && block.text) {
          textParts.push(block.text);
        }
      }
      if (!hasToolBlock || textParts.length > 0 || entry.usage) {
        out.push({
          ...entry,
          ...(textParts.length > 0 && !entry.text ? { text: textParts.join('\n') } : {}),
        });
      }
      for (const block of entry.blocks) {
        if (!block || typeof block !== 'object') continue;
        const bType = cleanStr(block.type || block.kind).toLowerCase();
        if (bType === 'tool-call' || bType === 'tool_call' || bType === 'tool_use' || bType === 'tool-result' || bType === 'tool_result') {
          out.push({
            ...block,
            ...(block.timestamp === undefined && entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
          });
        }
      }
      continue;
    }
    out.push(entry);
  }
  return out;
}

function createTargetObsAccumulator(targetKey, assetSha256 = '') {
  const colonIdx = targetKey.indexOf(':');
  const targetType = targetKey.startsWith('prompt:') ? 'prompt' : 'skill';
  const targetName = colonIdx >= 0 ? targetKey.slice(colonIdx + 1) : targetKey;
  return {
    targetKey,
    targetType,
    targetName,
    assetSha256: cleanStr(assetSha256) || sha256Text(targetKey).slice(0, 16),
    triggerCount: 0,
    defectCount: 0,
    defectSignalScore: 0,
    readonlyReadFileEnoentCount: 0,
    retryBurstCount: 0,
    toolCallCount: 0,
    nonNoiseErrorCount: 0,
    readFileCallCount: 0,
    bundledAssetRead: false,
    failureExcerpts: [],
    successExcerpts: [],
    lastActivatedStep: 0,
  };
}

function finalizeTargetObservations(obsMap) {
  return [...obsMap.values()].map((o) => ({
    targetKey: o.targetKey,
    targetType: o.targetType,
    targetName: o.targetName,
    assetSha256: o.assetSha256,
    triggerCount: o.triggerCount,
    defectCount: o.defectCount,
    defectSignalScore: Number(o.defectSignalScore.toFixed(4)),
    readonlyReadFileEnoentCount: o.readonlyReadFileEnoentCount,
    retryBurstCount: o.retryBurstCount,
    toolCallCount: o.toolCallCount,
    nonNoiseErrorCount: o.nonNoiseErrorCount,
    readFileCallCount: o.readFileCallCount,
    bundledAssetRead: o.bundledAssetRead,
    failureExcerpts: o.failureExcerpts,
    successExcerpts: o.successExcerpts,
  }));
}

/**
 * Layer 1: High-fidelity official Orca Orchestration observation via
 * `worker-list`, `worker-read --cursor`, `brief`, joined with `TAR-META` & `plan.json`.
 */
async function harvestLayer1Orchestration({
  dataDir,
  cliRunner,
  prevCursors,
  cutoffMs,
  nowMs,
  maxDispatches,
  workspaceDirs,
}) {
  const records = [];
  const nextCursors = { ...(prevCursors || {}) };
  const referencedPlanIds = new Set();
  const coveredDispatchIds = new Set();
  const coveredSessionIds = new Set();

  if (!cliRunner) {
    return {
      available: false,
      scannedDispatches: 0,
      records,
      nextCursors,
      referencedPlanIds,
      coveredDispatchIds,
      coveredSessionIds,
    };
  }

  const listRes = await cliRunner(['orchestration', 'worker-list', '--json']);
  if (!listRes?.ok) {
    return {
      available: false,
      scannedDispatches: 0,
      records,
      nextCursors,
      referencedPlanIds,
      coveredDispatchIds,
      coveredSessionIds,
    };
  }

  const rawWorkers = extractListFromCliPayload(listRes.data, ['workers', 'dispatches', 'items', 'data']);
  // Filter to window (or unsettled) and sort newest first, bounded by maxDispatches
  const candidates = rawWorkers
    .filter((w) => w && typeof w === 'object')
    .map((w) => {
      const dispatchId = cleanStr(w.dispatchId || w.dispatch_id || w.id);
      const updatedMs = readEventTimeMs(
        { t: w.updatedAt || w.endedAt || w.completedAt || w.lastActivityAt || w.startedAt || w.createdAt },
        nowMs,
      );
      const startedMs = readEventTimeMs({ t: w.startedAt || w.createdAt }, updatedMs);
      return { raw: w, dispatchId, updatedMs, startedMs };
    })
    .filter((w) => w.dispatchId && w.updatedMs >= cutoffMs)
    .sort((a, b) => b.updatedMs - a.updatedMs)
    .slice(0, Math.max(1, maxDispatches));

  let scannedDispatches = 0;

  for (const item of candidates) {
    const w = item.raw;
    const dispatchId = item.dispatchId;
    const prevCursorEntry = prevCursors?.[dispatchId] || null;
    const prevCursor = cleanStr(prevCursorEntry?.cursor);
    const readArgs = ['orchestration', 'worker-read', '--dispatch', dispatchId];
    if (prevCursor) {
      readArgs.push('--cursor', prevCursor);
    }
    readArgs.push('--json');

    const readRes = await cliRunner(readArgs);
    scannedDispatches += 1;

    const readData = unwrapCliResult(readRes?.data && typeof readRes.data === 'object' ? readRes.data : {});
    const entries = flattenTranscriptEntries(
      extractListFromCliPayload(readData, ['entries', 'events', 'items', 'messages', 'transcript']),
    );
    const nextCursor = cleanStr(
      readData.transcript?.nextCursor || readData.nextCursor || readData.cursor || readData.next_cursor,
    ) || prevCursor || null;

    // Extract TAR-META from worker-read spec/brief or fallback to `orca orchestration brief --dispatch <id>`
    let specText = cleanStr(readData.brief || readData.spec || w.brief || w.spec);
    let tarMeta = parseTarMetaFromSpec(specText);
    if (!tarMeta) {
      for (const entry of entries.slice(0, 5)) {
        const text = cleanStr(entry?.text || entry?.content || entry?.spec || entry?.brief);
        if (text && text.includes('TAR-META')) {
          tarMeta = parseTarMetaFromSpec(text);
          if (tarMeta) break;
        }
      }
    }
    if (!tarMeta && !prevCursorEntry?.tarMetaChecked) {
      const briefRes = await cliRunner(['orchestration', 'brief', '--dispatch', dispatchId]);
      const briefText = cleanStr(briefRes?.data?.brief || briefRes?.data?.spec || briefRes?.stdout);
      tarMeta = parseTarMetaFromSpec(briefText);
    }

    const planId = tarMeta?.planId || cleanStr(prevCursorEntry?.planId) || null;
    if (planId) referencedPlanIds.add(planId);
    const planLedger = planId ? await readPlanLedger(dataDir, planId) : null;
    const planTask = planLedger && Array.isArray(planLedger.tasks)
      ? planLedger.tasks.find((t) => (
          (tarMeta?.planTaskId && (t.planTaskId === tarMeta.planTaskId || t.id === tarMeta.planTaskId))
          || (tarMeta?.roleKey && t.roleKey === tarMeta.roleKey)
        )) || null
      : null;

    const roleKey = tarMeta?.roleKey || cleanStr(planTask?.roleKey) || null;
    const personaSha256 = tarMeta?.personaSha256 || cleanStr(planTask?.personaSha256) || null;
    const track = tarMeta?.track || cleanStr(planTask?.track) || null;
    const plannedModel = normalizeModelValue(tarMeta?.plannedModel || planTask?.plannedModel);
    const writeTools = tarMeta?.writeTools ?? (typeof planTask?.writeTools === 'boolean' ? planTask.writeTools : null);

    const rawAgentStr = cleanStr(readData.agent || w.agent || tarMeta?.plannedAgent) || 'unknown';
    const agentSlashIdx = rawAgentStr.indexOf('/');
    const actualAgent = agentSlashIdx > 0 ? rawAgentStr.slice(0, agentSlashIdx) : rawAgentStr;
    const rawModelCandidate = readData.model || w.model || w.actualModel || w.resolvedModel
      || (agentSlashIdx > 0 ? rawAgentStr.slice(agentSlashIdx + 1) : '');
    const actualModel = normalizeModelValue(rawModelCandidate);
    const runId = cleanStr(w.runId || w.run_id || readData.runId || prevCursorEntry?.runId) || null;
    const taskId = cleanStr(w.taskId || w.task_id || readData.taskId || prevCursorEntry?.taskId) || null;
    const linkedSessionId = cleanStr(w.sessionId || w.session_id || readData.sessionId) || null;

    const obsMap = new Map();
    const activeStack = [];
    const ensureTarget = (targetKey, assetSha = '') => {
      if (!obsMap.has(targetKey)) {
        obsMap.set(targetKey, createTargetObsAccumulator(targetKey, assetSha));
      }
      return obsMap.get(targetKey);
    };

    if (roleKey) {
      const targetKey = roleKey.startsWith('prompt:') ? roleKey : `prompt:${roleKey}`;
      const acc = ensureTarget(targetKey, personaSha256 || '');
      acc.triggerCount += 1;
      acc.lastActivatedStep = 0;
      activeStack.push({ targetKey, stepIndex: 0 });
    }

    const callById = new Map();
    const readPaths = new Set();
    const failureSignatureSteps = new Map();
    let stepIndex = 0;
    let effectiveTurns = 0;
    let toolCallCount = 0;
    let readFileCallCount = 0;
    let nonNoiseErrorCount = 0;
    let infraNoiseCount = 0;
    let lastStepIsInfraNoise = false;
    let retryBurstCount = 0;
    let editFileCallCount = 0;
    let readBeforeEditCount = 0;
    let hasWriteInSession = false;
    let verifiedAfterWrite = false;
    let lastErrorStep = -1;
    let lastSuccessStep = -1;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    let unsplitTotalTokens = Number.isFinite(w.totalTokens) ? Number(w.totalTokens)
      : (Number.isFinite(readData.totalTokens) ? Number(readData.totalTokens) : 0);

    const recordDefect = ({ step, tool, targetHint, errorText, isReadTool }) => {
      const infra = isInfraNoise(errorText);
      if (infra) {
        infraNoiseCount += 1;
        lastStepIsInfraNoise = true;
        return;
      }
      lastStepIsInfraNoise = false;
      nonNoiseErrorCount += 1;
      lastErrorStep = step;

      const sig = `${tool}:${targetHint}`;
      const prevSteps = failureSignatureSteps.get(sig) || [];
      const recentRepeats = prevSteps.filter((s) => step - s <= 5);
      const isBurst = recentRepeats.length >= 1;
      prevSteps.push(step);
      failureSignatureSteps.set(sig, prevSteps);
      if (isBurst) retryBurstCount += 1;

      const isReadonlyEnoent = Boolean(
        writeTools === false && isReadTool && /enoent|no such file|not found/i.test(errorText),
      );
      const excerpt = redactAndWrapExcerpt(
        `[L1:${dispatchId}] tool=${tool}${targetHint ? ` target=${targetHint}` : ''} error=${errorText}`,
        512,
      );

      for (const active of activeStack) {
        const delta = Math.max(0, step - active.stepIndex);
        const weight = computeLinearDecayWeight(delta);
        if (weight <= 0) continue;
        const acc = obsMap.get(active.targetKey);
        if (!acc) continue;
        acc.defectCount += 1;
        acc.nonNoiseErrorCount += 1;
        acc.defectSignalScore += weight;
        if (isBurst) acc.retryBurstCount += 1;
        if (isReadonlyEnoent) acc.readonlyReadFileEnoentCount += 1;
        if (acc.failureExcerpts.length < 5) acc.failureExcerpts.push(excerpt);
      }
    };

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      stepIndex += 1;
      const kind = cleanStr(entry.kind || entry.type || entry.role).toLowerCase();

      if (entry.usage && typeof entry.usage === 'object') {
        inputTokens += Number(entry.usage.inputTokens ?? entry.usage.input_tokens ?? 0);
        outputTokens += Number(entry.usage.outputTokens ?? entry.usage.output_tokens ?? 0);
        cachedInputTokens += Number(entry.usage.cachedInputTokens ?? entry.usage.cached_input_tokens ?? 0);
        if (!inputTokens && !outputTokens && Number.isFinite(entry.usage.totalTokens)) {
          unsplitTotalTokens += Number(entry.usage.totalTokens);
        }
      }

      if (kind === 'assistant' || kind === 'user' || kind === 'message' || kind === 'turn') {
        effectiveTurns += 1;
        lastStepIsInfraNoise = false;
        continue;
      }

      if (kind === 'tool-call' || kind === 'tool_call' || kind === 'tool_use') {
        const toolName = cleanStr(entry.name || entry.tool);
        if (PLANNING_TOOLS.has(toolName)) {
          // Planning tools never inflate execution triggers or success counts
          continue;
        }
        toolCallCount += 1;
        effectiveTurns += 1;
        const callId = cleanStr(entry.callId || entry.call_id || entry.id);
        const input = entry.input && typeof entry.input === 'object' ? entry.input : {};
        const filePath = extractFilePathFromInput(input);
        const cmd = extractCommandFromInput(input);
        const isRead = READ_TOOL_RE.test(toolName);
        const isEdit = EDIT_TOOL_RE.test(toolName);
        const isSkill = SKILL_TOOL_RE.test(toolName);
        const isVerify = VERIFY_TOOL_RE.test(toolName) && VERIFY_CMD_RE.test(cmd);

        if (callId) {
          callById.set(callId, { toolName, filePath, cmd, isRead, stepIndex });
        }

        if (isRead) {
          readFileCallCount += 1;
          if (filePath) readPaths.add(filePath);
          if (filePath && /skill\.md$/i.test(filePath)) {
            const cls = classifySkillRead(filePath, { workspaceDirs, source: 'read_file' });
            if (cls.isRuntimeLoad && cls.skillName) {
              const skKey = `skill:${cls.skillName}`;
              const acc = ensureTarget(skKey);
              acc.triggerCount += 1;
              acc.lastActivatedStep = stepIndex;
              activeStack.push({ targetKey: skKey, stepIndex });
            }
          } else if (filePath && BUNDLED_ASSET_REF_RE.test(filePath)) {
            for (const active of activeStack) {
              const acc = obsMap.get(active.targetKey);
              if (acc && acc.targetType === 'skill') acc.bundledAssetRead = true;
            }
          }
        } else if (isSkill) {
          const skName = extractSkillNameFromInput(input);
          if (skName) {
            const skKey = `skill:${skName}`;
            const acc = ensureTarget(skKey);
            acc.triggerCount += 1;
            acc.lastActivatedStep = stepIndex;
            activeStack.push({ targetKey: skKey, stepIndex });
          }
        } else if (isEdit) {
          editFileCallCount += 1;
          hasWriteInSession = true;
          if (filePath && readPaths.has(filePath)) {
            readBeforeEditCount += 1;
          }
        } else if (isVerify && hasWriteInSession) {
          verifiedAfterWrite = true;
        }

        for (const active of activeStack) {
          const acc = obsMap.get(active.targetKey);
          if (acc) {
            acc.toolCallCount += 1;
            if (isRead) acc.readFileCallCount += 1;
          }
        }

        const exitCode = typeof entry.exitCode === 'number' ? entry.exitCode : null;
        if (exitCode !== null && exitCode !== 0) {
          recordDefect({
            step: stepIndex,
            tool: toolName,
            targetHint: filePath || cmd.slice(0, 64),
            errorText: cleanStr(entry.error || entry.output) || `exitCode=${exitCode}`,
            isReadTool: isRead,
          });
        } else if (entry.state === 'error' || entry.state === 'failed') {
          recordDefect({
            step: stepIndex,
            tool: toolName,
            targetHint: filePath || cmd.slice(0, 64),
            errorText: cleanStr(entry.error || entry.output) || 'tool_call_failed',
            isReadTool: isRead,
          });
        } else {
          lastSuccessStep = stepIndex;
          lastStepIsInfraNoise = false;
        }
        continue;
      }

      if (kind === 'tool-result' || kind === 'tool_result') {
        const callId = cleanStr(entry.callId || entry.call_id);
        const callInfo = callId ? callById.get(callId) : null;
        const toolName = callInfo?.toolName || cleanStr(entry.name || entry.tool) || 'tool';
        if (PLANNING_TOOLS.has(toolName)) continue;

        const exitCode = typeof entry.exitCode === 'number' ? entry.exitCode : null;
        const isErr = entry.isError === true || (exitCode !== null && exitCode !== 0);
        if (isErr) {
          const errText = cleanStr(entry.error || entry.output || entry.content) || (exitCode !== null ? `exitCode=${exitCode}` : 'tool_result_error');
          recordDefect({
            step: stepIndex,
            tool: toolName,
            targetHint: callInfo?.filePath || callInfo?.cmd?.slice(0, 64) || '',
            errorText: errText,
            isReadTool: Boolean(callInfo?.isRead),
          });
        } else {
          lastSuccessStep = stepIndex;
          lastStepIsInfraNoise = false;
        }
      }
    }

    const rawOutcome = cleanStr(w.outcome || readData.outcome || w.status || w.state).toLowerCase();
    const stopReason = cleanStr(w.stopReason || w.stop_reason || readData.stopReason).toLowerCase();
    const settled = Boolean(
      rawOutcome === 'succeeded'
      || rawOutcome === 'success'
      || rawOutcome === 'failed'
      || rawOutcome === 'failure'
      || rawOutcome === 'cancelled'
      || rawOutcome === 'cancellation'
      || rawOutcome === 'abandoned'
      || stopReason === 'exited'
      || stopReason === 'lost'
      || w.settled === true,
    );
    const cancelled = rawOutcome === 'cancelled' || rawOutcome === 'cancellation' || rawOutcome === 'abandoned' || stopReason === 'lost';
    const terminalError = rawOutcome === 'failed' || rawOutcome === 'failure';
    const hasSuccessfulCompletion = !terminalError && !cancelled && (rawOutcome === 'succeeded' || rawOutcome === 'success' || (settled && nonNoiseErrorCount === 0));
    if (cancelled) {
      infraNoiseCount += 1;
      lastStepIsInfraNoise = true;
    }

    if (terminalError && nonNoiseErrorCount === 0) {
      // Worker ended failed even if no individual tool-result was marked isError
      recordDefect({
        step: stepIndex + 1,
        tool: 'worker_done',
        targetHint: dispatchId,
        errorText: cleanStr(w.error || w.summary || readData.summary) || 'worker_failed',
        isReadTool: false,
      });
    } else if (hasSuccessfulCompletion) {
      const successNote = redactAndWrapExcerpt(
        `[L1:${dispatchId}] agent=${actualAgent} model=${actualModel} outcome=succeeded`,
        256,
      );
      for (const acc of obsMap.values()) {
        if (acc.successExcerpts.length < 5) acc.successExcerpts.push(successNote);
      }
    }

    const effectiveTurnsFinal = settled && entries.length === 0 && obsMap.size > 0
      ? 2
      : Math.max(effectiveTurns, settled && toolCallCount >= 1 ? 2 : effectiveTurns);

    const recoveredAfterLastError = lastErrorStep >= 0 && lastSuccessStep > lastErrorStep && hasSuccessfulCompletion;

    const record = {
      sessionId: `orch:${dispatchId}`,
      sourceLayer: 'L1_orchestration',
      origin: 'orchestration_plan',
      settled,
      correlation: {
        runId,
        taskId,
        dispatchId,
        planId,
        planTaskId: tarMeta?.planTaskId || null,
        roleKey,
        track,
      },
      agent: actualAgent,
      model: actualModel,
      plannedModel: plannedModel !== 'unknown' ? plannedModel : null,
      modelDrift: Boolean(plannedModel !== 'unknown' && actualModel !== 'unknown' && plannedModel !== actualModel),
      totalTokens: unsplitTotalTokens > 0 ? unsplitTotalTokens : null,
      messageCount: entries.length > 0 ? entries.length : null,
      tokens: (inputTokens > 0 || outputTokens > 0 || cachedInputTokens > 0)
        ? { inputTokens, outputTokens, cachedInputTokens }
        : undefined,
      startedAtMs: item.startedMs,
      lastActivityMs: item.updatedMs,
      effectiveTurns: effectiveTurnsFinal,
      toolCallCount,
      readFileCallCount,
      nonNoiseErrorCount,
      infraNoiseCount,
      lastStepIsInfraNoise,
      terminalError,
      hasSuccessfulCompletion,
      recoveredAfterLastError,
      retryBurstCount,
      editFileCallCount,
      readBeforeEditCount,
      hasWriteInSession,
      verifiedAfterWrite,
      readBeforeEditRatio: editFileCallCount > 0 ? round4(readBeforeEditCount / editFileCallCount) : null,
      verifyAfterEditRatio: hasWriteInSession ? (verifiedAfterWrite ? 1 : 0) : null,
      bundledAssetDepth: null,
      targetObservations: finalizeTargetObservations(obsMap),
      _linkSessionId: linkedSessionId,
      _workspaceId: cleanStr(w.workspaceId || readData.workspaceId) || null,
      _branch: cleanStr(w.branch || readData.branch) || null,
    };

    records.push(record);
    coveredDispatchIds.add(dispatchId);
    if (linkedSessionId) coveredSessionIds.add(linkedSessionId);

    nextCursors[dispatchId] = {
      cursor: nextCursor,
      settled,
      lastReadAt: new Date(nowMs).toISOString(),
      tarMetaChecked: true,
      ...(planId ? { planId } : {}),
      ...(runId ? { runId } : {}),
      ...(taskId ? { taskId } : {}),
    };
  }

  return {
    available: true,
    scannedDispatches,
    records,
    nextCursors,
    referencedPlanIds,
    coveredDispatchIds,
    coveredSessionIds,
  };
}

/**
 * Layer 2: Real-time live telemetry from `tar.ndjson` + persistent `session-index.json`
 * (`agent.status.changed`, broadened `agent.tool.after`, `quick_dispatch` / `dispatch`).
 * Strictly excludes planning-only calls (`tar_plan_team`, `tar_catalog_search`, `resolve_member`)
 * and `repo_source_audit` SKILL.md reads.
 */
function buildLayer2Sessions({
  events,
  sessionIndex,
  cutoffMs,
  nowMs,
  coveredDispatchIds,
  coveredSessionIds,
  workspaceDirs,
}) {
  const bySession = new Map();
  const linkByTerminal = new Map();
  const linkByDispatch = new Map();
  const linkBySession = new Map();
  const hookedAgents = new Set();
  const referencedPlanIds = new Set();
  let observedHookEvents = 0;

  const findLink = (terminalId, dispatchId, sessionId, paneKey) => (
    (dispatchId && linkByDispatch.get(dispatchId))
    || (terminalId && linkByTerminal.get(terminalId))
    || (sessionId && linkBySession.get(sessionId))
    || lookupSessionIndexEntry(sessionIndex, { dispatchId, quickDispatchId: dispatchId, terminalId, sessionId, paneKey })
    || null
  );

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    const evType = cleanStr(ev.event || ev.ev);
    const ts = readEventTimeMs(ev, nowMs);
    if (ts < cutoffMs) continue;

    // Record plan_created planIds for GC protection, but NEVER count as execution trigger or clean_success
    if (evType === 'plan_created') {
      const pId = cleanStr(ev.planId);
      if (pId) referencedPlanIds.add(pId);
      continue;
    }

    // Strictly skip planning-only and obsolete events
    if (PLANNING_EVENTS.has(evType)) continue;
    if (evType === 'tool_after' && (ev.isPlanningTool === true || PLANNING_TOOLS.has(cleanStr(ev.tool)))) {
      continue;
    }

    const terminalId = cleanStr(ev.terminalId);
    const dispatchId = cleanStr(ev.dispatchId || ev.quickDispatchId);
    const orcaDispatchId = cleanStr(ev.orcaDispatchId);
    const sessionIdRaw = cleanStr(ev.sessionId || ev.sessionHandle);
    const paneKey = cleanStr(ev.paneKey);

    // Avoid double-counting sessions already harvested with full L1 fidelity
    if (
      (orcaDispatchId && coveredDispatchIds.has(orcaDispatchId))
      || (dispatchId && coveredDispatchIds.has(dispatchId))
      || (sessionIdRaw && coveredSessionIds.has(sessionIdRaw))
    ) {
      continue;
    }

    const explicitRoleKey = cleanStr(ev.roleKey || ev.memberKey);
    let link = findLink(terminalId, dispatchId, sessionIdRaw, paneKey);

    if (
      (evType === 'dispatch' || evType === 'quick_dispatch' || evType === 'dispatch_failed')
      && explicitRoleKey
      && (dispatchId || terminalId || sessionIdRaw)
    ) {
      link = {
        roleKey: explicitRoleKey,
        memberKey: explicitRoleKey,
        dispatchId: dispatchId || link?.dispatchId || '',
        sessionKey: dispatchId || sessionIdRaw || terminalId,
        agent: cleanStr(ev.agent) || link?.agent || '',
        model: normalizeModelValue(ev.model) !== 'unknown' ? normalizeModelValue(ev.model) : (link?.model || 'unknown'),
        track: cleanStr(ev.track) || link?.track || null,
        personaSha256: cleanStr(ev.personaSha256 || ev.assetSha256) || link?.personaSha256 || null,
        planId: cleanStr(ev.planId) || link?.planId || null,
        origin: evType === 'quick_dispatch' ? 'quick_dispatch' : (link?.origin || 'quick_dispatch'),
      };
    }

    if (link) {
      const normalizedLink = {
        roleKey: link.roleKey || link.memberKey || null,
        dispatchId: link.dispatchId || link.keys?.dispatchId || link.keys?.quickDispatchId || dispatchId || '',
        sessionKey: link.sessionKey || link.id || dispatchId || sessionIdRaw || terminalId || paneKey,
        agent: link.agent || cleanStr(ev.agent) || '',
        model: normalizeModelValue(link.model || ev.model),
        track: link.track || cleanStr(ev.track) || null,
        personaSha256: link.personaSha256 || null,
        planId: link.planId || null,
        origin: link.origin || 'quick_dispatch',
      };
      if (dispatchId) linkByDispatch.set(dispatchId, normalizedLink);
      if (terminalId) linkByTerminal.set(terminalId, normalizedLink);
      if (sessionIdRaw) linkBySession.set(sessionIdRaw, normalizedLink);
      link = normalizedLink;
    }

    // Pre-launch dispatch_failed links future events to the member, but is NOT an execution outcome itself
    if (evType === 'dispatch_failed') {
      continue;
    }

    const canonicalKey = link?.sessionKey
      || (dispatchId ? `qd:${dispatchId}` : '')
      || (sessionIdRaw ? `sess:${sessionIdRaw}` : '')
      || (terminalId ? `term:${terminalId}` : '')
      || (paneKey ? `pane:${paneKey}` : '')
      || `l2-${i}`;

    let session = bySession.get(canonicalKey);
    if (!session) {
      session = {
        sessionId: canonicalKey,
        sourceLayer: 'L2_live_hook',
        origin: link?.origin || (evType === 'quick_dispatch' || evType === 'dispatch' ? 'quick_dispatch' : 'free_session'),
        correlation: {
          runId: null,
          taskId: null,
          dispatchId: link?.dispatchId || dispatchId || null,
          planId: link?.planId || cleanStr(ev.planId) || null,
          planTaskId: null,
          roleKey: link?.roleKey || explicitRoleKey || null,
          track: link?.track || cleanStr(ev.track) || null,
        },
        agent: cleanStr(ev.agent) || link?.agent || 'unknown',
        model: normalizeModelValue(ev.model) !== 'unknown'
          ? normalizeModelValue(ev.model)
          : normalizeModelValue(link?.model),
        startedAtMs: ts,
        lastActivityMs: ts,
        hasDispatchEvent: false,
        hasTerminalOutcome: false,
        turnCount: 0,
        toolCallCount: 0,
        readFileCallCount: 0,
        nonNoiseErrorCount: 0,
        infraNoiseCount: 0,
        lastStepIsInfraNoise: false,
        terminalError: false,
        hasSuccessfulCompletion: false,
        lastErrorStep: -1,
        lastSuccessStep: -1,
        retryBurstCount: 0,
        stepIndex: 0,
        obsMap: new Map(),
        activeStack: [],
        failureSignatureSteps: new Map(),
        _linkSessionId: sessionIdRaw || null,
        _workspaceId: cleanStr(ev.workspaceId) || null,
        _branch: cleanStr(ev.branch) || null,
      };
      bySession.set(canonicalKey, session);
    }

    if (ts > session.lastActivityMs) session.lastActivityMs = ts;
    if (ts < session.startedAtMs) session.startedAtMs = ts;
    if (session.agent === 'unknown' && cleanStr(ev.agent)) {
      session.agent = cleanStr(ev.agent);
    }
    const evModel = normalizeModelValue(ev.model);
    if (session.model === 'unknown' && evModel !== 'unknown') {
      session.model = evModel;
    }
    if (!session._linkSessionId && sessionIdRaw) session._linkSessionId = sessionIdRaw;
    if (!session._workspaceId && cleanStr(ev.workspaceId)) session._workspaceId = cleanStr(ev.workspaceId);

    session.stepIndex += 1;
    const ensureObs = (targetKey, assetSha = '') => {
      if (!session.obsMap.has(targetKey)) {
        session.obsMap.set(targetKey, createTargetObsAccumulator(targetKey, assetSha));
      }
      return session.obsMap.get(targetKey);
    };

    const activateTarget = (targetKey, assetSha = '', { countTrigger = true } = {}) => {
      const acc = ensureObs(targetKey, assetSha);
      if (countTrigger) acc.triggerCount += 1;
      acc.lastActivatedStep = session.stepIndex;
      if (!session.activeStack.some((x) => x.targetKey === targetKey)) {
        session.activeStack.push({ targetKey, stepIndex: session.stepIndex });
      }
    };

    const effectiveRoleKey = link?.roleKey || explicitRoleKey;
    if (effectiveRoleKey) {
      const promptKey = effectiveRoleKey.startsWith('prompt:') ? effectiveRoleKey : `prompt:${effectiveRoleKey}`;
      // Only increment triggerCount on the first activation of this prompt in this session
      const alreadyActive = session.obsMap.has(promptKey);
      activateTarget(promptKey, link?.personaSha256 || cleanStr(ev.personaSha256 || ev.assetSha256), {
        countTrigger: !alreadyActive,
      });
    }

    if (evType === 'dispatch' || evType === 'quick_dispatch') {
      session.hasDispatchEvent = true;
      session.turnCount += 1;
      continue;
    }

    if (evType === 'tool_after') {
      observedHookEvents += 1;
      if (cleanStr(ev.agent)) hookedAgents.add(cleanStr(ev.agent));
      session.toolCallCount += 1;
      session.turnCount += 1;

      // Classify SKILL.md read or Skill invocation
      if (ev.skillReadKind === 'repo_source_audit') {
        // Explicitly ignored: never enters targetObservations
      } else if (ev.skillReadKind === 'runtime_load' || ev.skillInvoke === true) {
        const skName = cleanStr(ev.skillName);
        if (skName) {
          activateTarget(`skill:${skName}`, cleanStr(ev.assetSha256));
        }
      } else if (typeof ev.filePath === 'string' && /skill\.md$/i.test(ev.filePath)) {
        const cls = classifySkillRead(ev.filePath, { workspaceDirs, source: 'read_file' });
        if (cls.isRuntimeLoad && cls.skillName) {
          activateTarget(`skill:${cls.skillName}`, cleanStr(ev.assetSha256));
        }
      } else if (typeof ev.skillName === 'string' && ev.skillName.trim() && ev.skillReadKind !== 'repo_source_audit') {
        activateTarget(`skill:${ev.skillName.trim()}`, cleanStr(ev.assetSha256));
      }

      const toolName = cleanStr(ev.tool) || 'tool';
      const isRead = READ_TOOL_RE.test(toolName);
      if (isRead) session.readFileCallCount += 1;
      for (const active of session.activeStack) {
        const acc = session.obsMap.get(active.targetKey);
        if (acc) {
          acc.toolCallCount += 1;
          if (isRead) acc.readFileCallCount += 1;
        }
      }

      const errText = cleanStr(ev.errorHead || ev.error);
      const isErr = ev.isError === true || ev.ok === false || Boolean(errText);
      if (isErr) {
        const infra = ev.infraNoise === true || isInfraNoise(errText);
        if (infra) {
          session.infraNoiseCount += 1;
          session.lastStepIsInfraNoise = true;
        } else {
          session.lastStepIsInfraNoise = false;
          session.nonNoiseErrorCount += 1;
          session.lastErrorStep = session.stepIndex;

          const sig = `${toolName}:${cleanStr(ev.skillName || ev.targetKey || '')}`;
          const prevSteps = session.failureSignatureSteps.get(sig) || [];
          const isBurst = prevSteps.some((s) => session.stepIndex - s <= 5);
          prevSteps.push(session.stepIndex);
          session.failureSignatureSteps.set(sig, prevSteps);
          if (isBurst) session.retryBurstCount += 1;

          const excerpt = redactAndWrapExcerpt(
            `[tool_after] tool=${toolName}${errText ? ` error=${errText}` : ''}`,
            512,
          );
          for (const active of session.activeStack) {
            const delta = Math.max(0, session.stepIndex - active.stepIndex);
            const weight = computeLinearDecayWeight(delta);
            if (weight <= 0) continue;
            const acc = session.obsMap.get(active.targetKey);
            if (!acc) continue;
            acc.defectCount += 1;
            acc.nonNoiseErrorCount += 1;
            acc.defectSignalScore += weight;
            if (isBurst) acc.retryBurstCount += 1;
            if (ev.readOnlyEnoent === true) acc.readonlyReadFileEnoentCount += 1;
            if (acc.failureExcerpts.length < 5) acc.failureExcerpts.push(excerpt);
          }
        }
      } else {
        session.lastSuccessStep = session.stepIndex;
        session.lastStepIsInfraNoise = false;
      }
      continue;
    }

    if (evType === 'agent_status') {
      session.turnCount += 1;
      const outcome = cleanStr(ev.outcome).toLowerCase();
      const errText = cleanStr(ev.error);
      if (outcome === 'cancellation' || (errText && isInfraNoise(errText))) {
        session.hasTerminalOutcome = true;
        session.infraNoiseCount += 1;
        session.lastStepIsInfraNoise = true;
      } else if (outcome === 'failure') {
        session.hasTerminalOutcome = true;
        session.terminalError = true;
        session.hasSuccessfulCompletion = false;
        session.lastStepIsInfraNoise = false;
        session.nonNoiseErrorCount += 1;
        session.lastErrorStep = session.stepIndex;
        const excerpt = redactAndWrapExcerpt(
          `[agent_status] outcome=failure${errText ? ` error=${errText}` : ''}${ev.taskSummary ? ` task=${ev.taskSummary}` : ''}`,
          512,
        );
        for (const active of session.activeStack) {
          const acc = session.obsMap.get(active.targetKey);
          if (!acc) continue;
          acc.defectCount += 1;
          acc.nonNoiseErrorCount += 1;
          acc.defectSignalScore += 1.0;
          if (acc.failureExcerpts.length < 5) acc.failureExcerpts.push(excerpt);
        }
      } else if (outcome === 'success' || ev.state === 'done') {
        session.hasTerminalOutcome = true;
        if (!session.terminalError) {
          session.hasSuccessfulCompletion = true;
        }
        session.lastSuccessStep = session.stepIndex;
        session.lastStepIsInfraNoise = false;
        const excerpt = redactAndWrapExcerpt(
          `[agent_status] outcome=success${ev.taskSummary ? ` task=${ev.taskSummary}` : ''}`,
          256,
        );
        for (const active of session.activeStack) {
          const acc = session.obsMap.get(active.targetKey);
          if (acc && acc.successExcerpts.length < 5) acc.successExcerpts.push(excerpt);
        }
      }
    }
  }

  const records = [];
  for (const s of bySession.values()) {
    // Only consider sessions with actual execution turns or explicit terminal completion
    const settled = Boolean(s.hasTerminalOutcome);
    const hasExplicitOutcome = s.terminalError || s.hasSuccessfulCompletion;
    const effectiveTurns = settled && (s.hasDispatchEvent || hasExplicitOutcome)
      ? Math.max(s.turnCount, 2)
      : s.turnCount;
    const recoveredAfterLastError = s.lastErrorStep >= 0
      && s.lastSuccessStep > s.lastErrorStep
      && s.hasSuccessfulCompletion
      && !s.terminalError;

    records.push({
      sessionId: s.sessionId,
      sourceLayer: 'L2_live_hook',
      origin: s.origin,
      settled,
      correlation: s.correlation,
      agent: s.agent,
      model: s.model,
      plannedModel: null,
      totalTokens: null,
      messageCount: null,
      startedAtMs: s.startedAtMs,
      lastActivityMs: s.lastActivityMs,
      effectiveTurns,
      toolCallCount: s.toolCallCount,
      readFileCallCount: s.readFileCallCount,
      nonNoiseErrorCount: s.nonNoiseErrorCount,
      infraNoiseCount: s.infraNoiseCount,
      lastStepIsInfraNoise: s.lastStepIsInfraNoise,
      terminalError: s.terminalError,
      hasSuccessfulCompletion: s.hasSuccessfulCompletion,
      recoveredAfterLastError,
      retryBurstCount: s.retryBurstCount,
      targetObservations: finalizeTargetObservations(s.obsMap),
      _linkSessionId: s._linkSessionId,
      _workspaceId: s._workspaceId,
      _branch: s._branch,
    });
  }

  return {
    records,
    hookedAgents: [...hookedAgents].sort(),
    observedHookEvents,
    referencedPlanIds,
  };
}

/**
 * Layer 3: Enrich L1/L2 sessions with Host API `agent.listSessions` (`totalTokens`, `messageCount`),
 * and optionally inspect read-only `orca agent list/read --json` summaries without fabricating tool details.
 */
async function enrichAndSupplementLayer3({
  records,
  orcaSessions = [],
  cliRunner,
  includeFreeSessions = false,
  cutoffMs,
  nowMs,
  maxFreeSessions = 10,
}) {
  const safeOrcaSessions = Array.isArray(orcaSessions) ? orcaSessions : [];
  const bySessionId = new Map();
  for (const osess of safeOrcaSessions) {
    const sid = cleanStr(osess?.sessionId || osess?.id);
    if (sid) bySessionId.set(sid, osess);
  }

  let enrichedCount = 0;
  for (const rec of records) {
    let matched = null;
    if (rec._linkSessionId && bySessionId.has(rec._linkSessionId)) {
      matched = bySessionId.get(rec._linkSessionId);
    } else if (rec.sessionId.startsWith('sess:') && bySessionId.has(rec.sessionId.slice(5))) {
      matched = bySessionId.get(rec.sessionId.slice(5));
    } else if (rec._workspaceId) {
      // Unique time-window match on same workspaceId (within 10 minutes)
      const matches = safeOrcaSessions.filter((s) => {
        if (cleanStr(s?.workspaceId) !== rec._workspaceId) return false;
        if (rec._branch && cleanStr(s?.branch) && cleanStr(s.branch) !== rec._branch) return false;
        const ts = readEventTimeMs({ t: s?.updatedAt }, NaN);
        return Number.isFinite(ts) && Math.abs(ts - rec.lastActivityMs) <= 600_000;
      });
      if (matches.length === 1) {
        matched = matches[0];
      }
    }

    if (matched) {
      enrichedCount += 1;
      if (Number.isFinite(matched.totalTokens) && matched.totalTokens > 0 && !rec.totalTokens) {
        rec.totalTokens = Number(matched.totalTokens);
      }
      if (Number.isFinite(matched.messageCount) && matched.messageCount > 0) {
        rec.messageCount = Number(matched.messageCount);
        rec.effectiveTurns = Math.max(rec.effectiveTurns, Number(matched.messageCount));
      }
      if (rec.agent === 'unknown' && cleanStr(matched.agent)) {
        rec.agent = cleanStr(matched.agent);
      }
      const mModel = normalizeModelValue(matched.model);
      if (rec.model === 'unknown' && mModel !== 'unknown') {
        rec.model = mModel;
      }
    }
  }

  let freeSessionsScanned = 0;
  const freeRecords = [];
  if (includeFreeSessions && cliRunner) {
    const listRes = await cliRunner(['agent', 'list', '--json']);
    if (listRes?.ok) {
      const existingIds = new Set(
        records.flatMap((r) => [r.sessionId, r._linkSessionId].filter(Boolean)),
      );
      const agents = extractListFromCliPayload(listRes.data, ['sessions', 'agents', 'items', 'data'])
        .filter((a) => a && typeof a === 'object')
        .filter((a) => {
          const sid = cleanStr(a.sessionId || a.id);
          return sid && !existingIds.has(sid) && !existingIds.has(`sess:${sid}`);
        })
        .slice(0, maxFreeSessions);

      for (const ag of agents) {
        const sid = cleanStr(ag.sessionId || ag.id);
        const ts = readEventTimeMs({ t: ag.updatedAt || ag.lastActivityAt }, nowMs);
        if (ts < cutoffMs) continue;

        const readRes = await cliRunner(['agent', 'read', '--session', sid, '--limit', '50', '--json']);
        freeSessionsScanned += 1;
        const readData = readRes?.data && typeof readRes.data === 'object' ? readRes.data : {};
        const items = extractListFromCliPayload(readData, ['items', 'messages', 'entries']);
        const toolItems = items.filter((it) => it && (it.kind === 'tool' || it.type === 'tool'));
        const failedTools = toolItems.filter((it) => it.state === 'error' || it.state === 'failed');
        const meta = bySessionId.get(sid) || null;

        freeRecords.push({
          sessionId: `sess:${sid}`,
          sourceLayer: 'L3_agent_read',
          origin: 'free_session',
          settled: ag.running === false,
          correlation: {
            runId: null,
            taskId: null,
            dispatchId: null,
            planId: null,
            planTaskId: null,
            roleKey: null,
            track: null,
          },
          agent: cleanStr(ag.agent || meta?.agent) || 'unknown',
          model: normalizeModelValue(ag.model || meta?.model),
          plannedModel: null,
          totalTokens: Number.isFinite(meta?.totalTokens) ? Number(meta.totalTokens) : null,
          messageCount: Number.isFinite(meta?.messageCount) ? Number(meta.messageCount) : items.length,
          startedAtMs: readEventTimeMs({ t: ag.createdAt }, ts),
          lastActivityMs: ts,
          effectiveTurns: Math.max(items.length, Number(meta?.messageCount ?? 0)),
          toolCallCount: toolItems.length,
          nonNoiseErrorCount: failedTools.length,
          infraNoiseCount: 0,
          lastStepIsInfraNoise: false,
          terminalError: false,
          hasSuccessfulCompletion: ag.running === false && failedTools.length === 0,
          recoveredAfterLastError: false,
          retryBurstCount: 0,
          targetObservations: [],
        });
      }
    }
  }

  return {
    scannedOrcaSessions: safeOrcaSessions.length,
    enrichedSessions: enrichedCount,
    freeSessionsScanned,
    freeRecords,
  };
}

function stripInternalFields(session) {
  const { _linkSessionId, _workspaceId, _branch, ...clean } = session;
  return clean;
}

/**
 * Run the 3-layer $0 official-surface SkillLens harvester and feed canonical
 * `SkillLensSessionRecord[]` 1:1 into `runSkillLensDiagnostics`.
 */
export async function harvestOrcaObservations({
  dataDir,
  orcaSessions = [],
  windowDays = 7,
  minTriggers = DEFAULT_MIN_TRIGGERS,
  maxTargets = DEFAULT_MAX_TARGETS,
  maxDispatches = DEFAULT_MAX_DISPATCHES_PER_TICK,
  routingTracks = null,
  agentCatalog = null,
  workspaceDirs = [],
  cliRunner = null,
  disableOrcaCli = false,
  includeFreeSessions = false,
  now = Date.now,
} = {}) {
  if (!dataDir) throw new Error('harvestOrcaObservations requires dataDir');

  const nowMs = typeof now === 'function' ? now() : Date.now();
  const safeWindowDays = Math.max(1, Math.min(30, Number(windowDays) || 7));
  const cutoffMs = nowMs - safeWindowDays * 24 * 60 * 60 * 1000;

  const envDisablesCli = process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1'
    || process.env.ORCA_TAR_DISABLE_HARVEST_CLI === '1';
  const effectiveCliRunner = typeof cliRunner === 'function'
    ? cliRunner
    : (disableOrcaCli || envDisablesCli ? null : defaultOrcaCliRunner);

  const [prevWatermark, tarLogMeta, events, sessionIndex, originBaselines] = await Promise.all([
    readWatermark(dataDir),
    readTarLogMeta(dataDir),
    readTarEvents(dataDir, { limit: 2000 }).catch(() => []),
    loadSessionIndex(dataDir, { nowMs }),
    collectOriginBaselines(dataDir),
  ]);

  // L1: Official Orca Orchestration workers (full fidelity)
  const layer1 = await harvestLayer1Orchestration({
    dataDir,
    cliRunner: effectiveCliRunner,
    prevCursors: prevWatermark.orchestrationCursors,
    cutoffMs,
    nowMs,
    maxDispatches,
    workspaceDirs,
  });

  // L2: Live hooks + tar.ndjson + persistent session-index.json
  const layer2 = buildLayer2Sessions({
    events,
    sessionIndex,
    cutoffMs,
    nowMs,
    coveredDispatchIds: layer1.coveredDispatchIds,
    coveredSessionIds: layer1.coveredSessionIds,
    workspaceDirs,
  });

  const combinedRaw = [...layer1.records, ...layer2.records];

  // L3: Host API agent.listSessions token/message enrichment + optional free-session summary
  const layer3 = await enrichAndSupplementLayer3({
    records: combinedRaw,
    orcaSessions,
    cliRunner: effectiveCliRunner,
    includeFreeSessions,
    cutoffMs,
    nowMs,
  });

  const canonicalSessions = [...combinedRaw, ...layer3.freeRecords].map(stripInternalFields);

  // Single source of truth: feed canonical SkillLensSessionRecord[] 1:1 into runSkillLensDiagnostics
  const diagnostics = runSkillLensDiagnostics({
    sessions: canonicalSessions,
    activeOrigins: originBaselines,
    minTriggers,
    maxTargets,
    routingTracks,
    agentCatalog,
    nowMs,
  });

  const triageDecisions = Array.isArray(diagnostics.triageDecisions) ? diagnostics.triageDecisions : [];
  const regressionAlerts = Array.isArray(diagnostics.regressionAlerts) ? diagnostics.regressionAlerts : [];
  const modelMismatchSuggestions = triageDecisions
    .filter((d) => d.category === 'TARGET_MODEL_MISMATCH')
    .map((d) => ({
      priority: 'P2',
      code: 'TARGET_MODEL_MISMATCH',
      targetKey: d.targetKey,
      recommendedTrack: d.recommendedTrack || d.modelComparison?.recommendedTrack || 'balanced',
      recommendedModel: d.recommendedModel || d.modelComparison?.recommendedModel || null,
      recommendedAgent: d.recommendedAgent || d.modelComparison?.recommendedAgent || null,
      triggers: d.triggerCount,
      healthScore: d.sObs,
      modelComparison: d.modelComparison || null,
      recommendation: d.modelComparison?.highModel
        ? `问题集中在低轨模型 (${d.modelComparison.lowModel})，高轨模型 (${d.modelComparison.highModel}) 表现健康；建议升轨至 ${d.recommendedTrack || 'balanced'}，暂不改写文本。`
        : '问题集中在轻量执行模型，高轨模型表现健康；建议升轨至 balanced / deep，暂不改写文本。',
    }));

  const selectedTargets = triageDecisions
    .filter((d) => d.category === 'SKILL_CONTENT_DEFECT' && d.selectedForReflection === true)
    .map((d) => ({
      priority: 'P3',
      code: 'SKILL_CONTENT_DEFECT',
      targetKey: d.targetKey,
      targetType: d.targetType,
      targetName: d.targetName,
      triggers: d.triggerCount,
      validSessions: d.validSessionCount,
      successCount: (d.outcomeCounts?.clean_success ?? 0) + (d.outcomeCounts?.recovered_success ?? 0),
      failureCount: d.outcomeCounts?.unresolved_failure ?? 0,
      availableSuccessCount: (d.outcomeCounts?.clean_success ?? 0) + (d.outcomeCounts?.recovered_success ?? 0),
      defectCount: d.defectCount,
      defectSignalScore: d.defectSignalScore,
      healthScore: d.sObs,
      sObs: d.sObs,
      pureFailurePoolWarning: Boolean(d.pureFailurePoolWarning),
      failureExcerpts: d.failureExcerpts || [],
      successExcerpts: d.successExcerpts || [],
    }));

  const recordedAt = new Date(nowMs).toISOString();
  const status = regressionAlerts.length > 0
    ? 'regression_detected'
    : (selectedTargets.length > 0
        ? 'candidates_ready'
        : (modelMismatchSuggestions.length > 0 ? 'routing_recommendations' : 'no_op'));

  const skillLensBuckets = Array.isArray(diagnostics.buckets) ? diagnostics.buckets : [];
  const validSessionCount = Number(diagnostics.outcomeBreakdown?.validSessions ?? 0);

  // Build byTarget summary strictly from canonical SkillLens buckets (for postAdoptBaseline & panel)
  const byTarget = {};
  const bucketsByTarget = new Map();
  for (const b of skillLensBuckets) {
    if (!bucketsByTarget.has(b.targetKey)) bucketsByTarget.set(b.targetKey, []);
    bucketsByTarget.get(b.targetKey).push(b);
  }
  for (const [targetKey, tBuckets] of bucketsByTarget.entries()) {
    const byModel = {};
    let totalSessions = 0;
    let totalTriggers = 0;
    let totalSuccess = 0;
    let totalFailures = 0;
    let weightedSObsSum = 0;

    for (const b of tBuckets) {
      totalSessions += b.validSessionCount;
      totalTriggers += b.triggerCount;
      totalSuccess += b.successCount;
      totalFailures += b.failureCount;
      weightedSObsSum += b.sObs * b.validSessionCount;

      const prev = byModel[b.model];
      if (!prev) {
        byModel[b.model] = {
          sessionCount: b.validSessionCount,
          validSessionCount: b.validSessionCount,
          triggers: b.triggerCount,
          failures: b.failureCount,
          failureRate: b.failureRate,
          healthScore: b.sObs,
          sObs: b.sObs,
          nonNoiseErrorRate: b.nonNoiseErrorRate,
          avgMarginalTokens: b.avgMarginalTokens,
          assetSha256: b.assetSha256,
          primaryAgent: b.primaryAgent || null,
        };
      } else {
        const combinedSessions = prev.validSessionCount + b.validSessionCount;
        const combinedFailures = prev.failures + b.failureCount;
        const combinedSObs = round4(
          ((prev.sObs * prev.validSessionCount) + (b.sObs * b.validSessionCount)) / Math.max(combinedSessions, 1),
        );
        byModel[b.model] = {
          ...prev,
          sessionCount: combinedSessions,
          validSessionCount: combinedSessions,
          triggers: prev.triggers + b.triggerCount,
          failures: combinedFailures,
          failureRate: round4(combinedFailures / Math.max(combinedSessions, 1)),
          healthScore: combinedSObs,
          sObs: combinedSObs,
          nonNoiseErrorRate: round4(
            ((prev.nonNoiseErrorRate * prev.validSessionCount) + (b.nonNoiseErrorRate * b.validSessionCount))
            / Math.max(combinedSessions, 1),
          ),
          avgMarginalTokens: Math.round(
            ((prev.avgMarginalTokens * prev.validSessionCount) + (b.avgMarginalTokens * b.validSessionCount))
            / Math.max(combinedSessions, 1),
          ),
        };
      }
    }

    const targetSObs = totalSessions > 0 ? round4(weightedSObsSum / totalSessions) : 1;
    const targetFailureRate = totalSessions > 0 ? round4(totalFailures / totalSessions) : 0;
    byTarget[targetKey] = {
      targetKey,
      recordedAt,
      triggers: totalTriggers,
      successCount: totalSuccess,
      failures: totalFailures,
      failureCount: totalFailures,
      failureRate: targetFailureRate,
      healthScore: targetSObs,
      sObs: targetSObs,
      validSessionCount: totalSessions,
      sessionCount: totalSessions,
      byModel,
    };
  }

  // Merge referenced planIds (keep active watermark references + newly seen + origin planIds)
  const mergedPlanIds = new Set([
    ...prevWatermark.referencedPlanIds,
    ...layer1.referencedPlanIds,
    ...layer2.referencedPlanIds,
  ]);
  for (const origin of originBaselines.values()) {
    if (cleanStr(origin?.planId)) mergedPlanIds.add(cleanStr(origin.planId));
  }

  // Prune orchestrationCursors to 200 most recent dispatches
  const cursorEntries = Object.entries(layer1.nextCursors)
    .sort((a, b) => String(b[1]?.lastReadAt || '').localeCompare(String(a[1]?.lastReadAt || '')))
    .slice(0, 200);

  const nextWatermark = {
    schemaVersion: WATERMARK_SCHEMA_VERSION,
    lastRunAt: recordedAt,
    lastEventCount: events.length,
    windowDays: safeWindowDays,
    tarLogOffset: tarLogMeta.size,
    tarLogInode: tarLogMeta.inode,
    orchestrationCursors: Object.fromEntries(cursorEntries),
    referencedPlanIds: [...mergedPlanIds].sort().slice(-200),
    notifiedKeys: prevWatermark.notifiedKeys,
  };
  await atomicWriteJson(getWatermarkPath(dataDir), nextWatermark, {
    spaces: 2,
    mode: 0o600,
    dirMode: 0o700,
  }).catch(() => {});

  const coverageReport = {
    orchestrationWorkers: {
      level: layer1.available ? 'full' : 'unavailable',
      scannedDispatches: layer1.scannedDispatches,
      note: layer1.available
        ? '完整覆盖受监管 Chat/Terminal Worker（含配对服务器）的工具入参、退出码与结果'
        : '当前运行环境未启用或未连接到 orca orchestration CLI，L1 受监管观测暂不可用',
    },
    localHookedTools: {
      level: 'partial',
      hookedAgents: layer2.hookedAgents,
      observedEvents: layer2.observedHookEvents,
      note: '仅覆盖本机接入 HTTP Hook 的工具调用；不含原生 ACP Chat 直调与未挂钩 Agent',
    },
    sessionTokenMetadata: {
      level: 'partial',
      scannedSessions: layer3.scannedOrcaSessions,
      enrichedSessions: layer3.enrichedSessions,
      note: '来自 agent.listSessions（本机+WSL）；不含 Antigravity IDE、subagent 与 SSH',
    },
    freeSessionsSummary: {
      level: 'summary_only',
      scannedSessions: layer3.freeSessionsScanned,
      note: 'orca agent read 仅含对话摘要与工具名/状态，不含工具入参/输出/退出码',
    },
    explicitBlindSpots: [
      'native_chat_acp_free_sessions_without_hooks',
      'ssh_and_wsl_remote_agent_tool_after_hooks',
      'private_provider_transcript_files_intentionally_unread',
    ],
  };

  const harvestSummary = {
    schemaVersion: HARVEST_SUMMARY_SCHEMA_VERSION,
    recordedAt,
    status,
    windowDays: safeWindowDays,
    scannedEvents: events.length,
    scannedDispatches: layer1.scannedDispatches,
    scannedOrcaSessions: layer3.scannedOrcaSessions,
    validSessions: validSessionCount,
    coverageReport,
    byTarget,
    diagnostics: {
      outcomeBreakdown: diagnostics.outcomeBreakdown,
      triageSummary: diagnostics.triageSummary,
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
    source: 'orca-3layer-official',
    windowDays: safeWindowDays,
    scannedEvents: events.length,
    scannedDispatches: layer1.scannedDispatches,
    scannedOrcaSessions: layer3.scannedOrcaSessions,
    validSessions: validSessionCount,
    previousWatermark: prevWatermark.lastRunAt,
    watermark: nextWatermark,
    summaryPath: getHarvestSummaryPath(dataDir),
    coverageReport,
    budgetPolicy: {
      maxTargets,
      maxDispatchesPerTick: maxDispatches,
      maxLlmCallsPerReview: 10,
      privilegeIsolation: 'panel_rpc_only_adopt_rollback',
    },
    diagnostics: {
      outcomeBreakdown: diagnostics.outcomeBreakdown,
      triageSummary: diagnostics.triageSummary,
      buckets: skillLensBuckets,
      triageDecisions,
      regressionAlerts,
      modelMismatchSuggestions,
      selectedTargets,
      skillLensRaw: {
        schemaVersion: diagnostics.schemaVersion,
        outcomeBreakdown: diagnostics.outcomeBreakdown,
        triageSummary: diagnostics.triageSummary,
      },
    },
  };
}
