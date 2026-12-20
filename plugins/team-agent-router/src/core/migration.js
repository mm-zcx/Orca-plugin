import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  atomicWriteJson,
  readTextWithRetry,
  renameWithRetry,
} from './atomic-fs.js';
import {
  DEFAULT_WORKSPACE_ISOLATION,
  getConfigPath,
  isReservedSourceNamespace,
  normalizeConfig,
  normalizeWorkspaceIsolation,
} from './config.js';
import { resolveRealHomeDir } from './ipc-server.js';
import {
  DEFAULT_TRACK_PROFILES,
  RESPONSIBILITY_TRACKS,
} from './routing.js';

export const MIGRATION_SCHEMA_VERSION = 5;
export const MIGRATION_STATE_FILE_NAME = 'migration-state.json';
export const TAR_SKILLS_MANIFEST_FILE_NAME = '.tar-skills.json';
export const TAR_BUNDLED_SKILL_NAMES = Object.freeze([
  'team-router',
  'team-role',
]);

const LEGACY_SKILLOPT_DIR_NAME = 'skillopt';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

export function getMigrationStatePath(dataDir) {
  return path.join(dataDir, MIGRATION_STATE_FILE_NAME);
}

async function exists(targetPath) {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile(filePath) {
  try {
    const raw = await readTextWithRetry(filePath);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!isPlainObject(parsed)) {
      return { exists: true, ok: false, error: 'Root JSON value must be an object', data: null };
    }
    return { exists: true, ok: true, error: null, data: parsed };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, ok: true, error: null, data: null };
    }
    return { exists: true, ok: false, error: err?.message || String(err), data: null };
  }
}

function normalizePathKey(p) {
  const resolved = path.resolve(String(p || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(childPath, parentDir) {
  if (!isNonEmptyString(childPath) || !isNonEmptyString(parentDir)) return false;
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function extractPacksSuffix(snapshotDir) {
  const normalized = String(snapshotDir || '').replace(/\\/g, '/');
  const marker = '/prompts/packs/';
  const idx = normalized.lastIndexOf(marker);
  if (idx === -1) return '';
  const suffix = normalized.slice(idx + marker.length).replace(/^\/+|\/+$/g, '');
  if (!suffix || suffix.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    return '';
  }
  return suffix;
}

async function rewriteSnapshotDir(rawSnapshotDir, { dataDir, previousDataDir }) {
  if (!isNonEmptyString(rawSnapshotDir)) {
    return { snapshotDir: rawSnapshotDir, rewritten: false };
  }
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedSnapshot = path.resolve(rawSnapshotDir.trim());

  if (isNonEmptyString(previousDataDir)) {
    const resolvedPrev = path.resolve(previousDataDir.trim());
    if (
      normalizePathKey(resolvedPrev) !== normalizePathKey(resolvedDataDir)
      && isPathInside(resolvedSnapshot, resolvedPrev)
    ) {
      const rel = path.relative(resolvedPrev, resolvedSnapshot);
      return {
        snapshotDir: path.join(resolvedDataDir, rel),
        rewritten: true,
      };
    }
  }

  if (!isPathInside(resolvedSnapshot, resolvedDataDir)) {
    const suffix = extractPacksSuffix(rawSnapshotDir);
    if (suffix) {
      const candidate = path.join(resolvedDataDir, 'prompts', 'packs', ...suffix.split('/'));
      if (await exists(candidate)) {
        return {
          snapshotDir: candidate,
          rewritten: true,
        };
      }
    }
  }

  return { snapshotDir: rawSnapshotDir.trim(), rewritten: false };
}

function mergeSourceEntries(configSources, registrySources) {
  const byId = new Map();
  const order = [];
  const fingerprintSet = new Set();

  const fingerprintOf = (src) => [
    src.mode || 'link',
    src.path || '',
    src.snapshotDir || '',
    src.namespace || '',
  ].join('|');

  const upsert = (raw, origin) => {
    if (!isPlainObject(raw) || isReservedSourceNamespace(raw.namespace)) return;
    const id = isNonEmptyString(raw.id) ? raw.id.trim() : '';
    const entry = {
      ...(id ? { id } : {}),
      mode: raw.mode === 'snapshot' ? 'snapshot' : 'link',
      enabled: raw.enabled !== false,
      ...(isNonEmptyString(raw.path) ? { path: raw.path.trim() } : {}),
      ...(isNonEmptyString(raw.snapshotDir) ? { snapshotDir: raw.snapshotDir.trim() } : {}),
      ...(isNonEmptyString(raw.label) ? { label: raw.label.trim() } : {}),
      ...(isNonEmptyString(raw.namespace) ? { namespace: raw.namespace.trim() } : {}),
    };

    if (id && byId.has(id)) {
      const prev = byId.get(id);
      byId.set(id, {
        ...entry,
        ...prev,
        snapshotDir: prev.snapshotDir || entry.snapshotDir,
        path: prev.path || entry.path,
        label: prev.label || entry.label,
        namespace: prev.namespace || entry.namespace,
        enabled: origin === 'config' ? entry.enabled : prev.enabled,
      });
      return;
    }

    const fp = fingerprintOf(entry);
    if (!id && fingerprintSet.has(fp)) return;
    const finalId = id || crypto.createHash('sha1').update(fp).digest('hex').slice(0, 8);
    if (byId.has(finalId)) return;

    const stored = { ...entry, id: finalId };
    byId.set(finalId, stored);
    fingerprintSet.add(fp);
    order.push(finalId);
  };

  for (const s of configSources) upsert(s, 'config');
  for (const s of registrySources) upsert(s, 'registry');

  return order.map((id) => byId.get(id));
}

/**
 * Builds a zero-surprise v5 config object from a raw v3/v4/v5 config JSON:
 * - Preserves 100% of existing prompts.sources, defaultWorkspaceIsolation, defaultAgent,
 *   tracks.<t>.{agent,model,effort,worktreeMode}, divisions, and agents overrides
 * - Initializes additive v5 defaults ONLY when absent (`tracks.<t>.fallbacks = []`,
 *   `agentPolicies = {}`, `concurrency = { overflowPolicy: 'spillover', countWaitingAsActive: false }`)
 * - Never auto-invents or probe-injects fallback hops during migration
 */
function upgradeRawConfigToV5(rawConfig, { mergedSources, mappedIsolation }) {
  const baseNormalized = normalizeConfig({
    ...rawConfig,
    defaultWorkspaceIsolation: mappedIsolation,
    prompts: {
      ...(isPlainObject(rawConfig.prompts) ? rawConfig.prompts : {}),
      fallbackMode: 'always-include',
      sources: mergedSources,
    },
  });

  const rawRouting = isPlainObject(rawConfig.routing) ? rawConfig.routing : {};
  const rawTracks = isPlainObject(rawRouting.tracks) ? rawRouting.tracks : {};
  const rawAgents = isPlainObject(rawRouting.agents) ? rawRouting.agents : {};

  const tracks = {};
  for (const track of RESPONSIBILITY_TRACKS) {
    const normalizedTrack = baseNormalized.routing.tracks[track] || DEFAULT_TRACK_PROFILES[track];
    const rawTrack = isPlainObject(rawTracks[track]) ? rawTracks[track] : {};
    tracks[track] = {
      agent: normalizedTrack.agent,
      model: normalizedTrack.model,
      effort: normalizedTrack.effort,
      worktreeMode: normalizedTrack.worktreeMode,
      fallbacks: Array.isArray(rawTrack.fallbacks) ? structuredClone(rawTrack.fallbacks) : [],
    };
  }

  const agents = {};
  for (const [roleKey, override] of Object.entries(baseNormalized.routing.agents || {})) {
    const rawOverride = isPlainObject(rawAgents[roleKey]) ? rawAgents[roleKey] : null;
    agents[roleKey] = {
      ...override,
      ...(Array.isArray(rawOverride?.fallbacks) ? { fallbacks: structuredClone(rawOverride.fallbacks) } : {}),
    };
  }

  const agentPolicies = isPlainObject(rawRouting.agentPolicies)
    ? structuredClone(rawRouting.agentPolicies)
    : {};

  const rawConcurrency = isPlainObject(rawRouting.concurrency) ? rawRouting.concurrency : {};
  const overflowPolicy = rawConcurrency.overflowPolicy === 'serial' ? 'serial' : 'spillover';
  const countWaitingAsActive = rawConcurrency.countWaitingAsActive === true;

  return {
    version: 5,
    defaultWorkspaceIsolation: baseNormalized.defaultWorkspaceIsolation,
    prompts: {
      fallbackMode: 'always-include',
      sources: baseNormalized.prompts.sources,
    },
    routing: {
      autoInitialized: Boolean(baseNormalized.routing.autoInitialized),
      defaultAgent: baseNormalized.routing.defaultAgent,
      tracks,
      divisions: baseNormalized.routing.divisions,
      agents,
      agentPolicies,
      concurrency: {
        overflowPolicy,
        countWaitingAsActive,
      },
    },
  };
}

export async function readMigrationState(dataDir) {
  if (!isNonEmptyString(dataDir)) return null;
  const res = await readJsonFile(getMigrationStatePath(dataDir));
  return res.exists && res.ok ? res.data : null;
}

export async function dismissLegacyWeeklyAutomationNotice(dataDir, { now = () => new Date() } = {}) {
  if (!isNonEmptyString(dataDir)) {
    throw new Error('dismissLegacyWeeklyAutomationNotice requires dataDir');
  }
  const nowIso = now().toISOString();
  const statePath = getMigrationStatePath(dataDir);
  const existing = await readMigrationState(dataDir);
  const nextState = {
    ...(existing || {
      schemaVersion: MIGRATION_SCHEMA_VERSION,
      fromVersion: '0.4.0',
      toVersion: '0.5.0',
      completedAt: nowIso,
      status: 'completed',
      steps: {},
      auditLog: [],
    }),
    showLegacyWeeklyAutomationNotice: false,
    legacyWeeklyAutomationNoticeDismissedAt: nowIso,
  };
  await atomicWriteJson(statePath, nextState, { spaces: 2, mode: 0o600, dirMode: 0o700 });
  return nextState;
}

/**
 * Idempotent v0.4.0 -> v0.5.0 data migration (chaining v0.3 -> v0.4 steps when needed):
 * 1. Chains v3->v4 steps when migration-state < 4 (prompt source merge, snapshotDir rewrite,
 *    defaultDispatchMode -> defaultWorkspaceIsolation, sessions.json archive).
 * 2. Zero-surprise config.json v4 -> v5 upgrade (preserves all existing sources & routes;
 *    initializes empty tracks.<t>.fallbacks = [], agentPolicies = {}, concurrency defaults;
 *    never auto-invents fallbacks).
 * 3. Recursively removes legacy `<dataDir>/skillopt/` directory (skips cleanly if absent).
 * 4. Keeps `<dataDir>/cooldowns.json` lazy (never pre-creates an empty file).
 * 5. Records durable audit log in `<dataDir>/migration-state.json` (schemaVersion: 5).
 */
export async function runV05Migration({
  dataDir,
  realHome = resolveRealHomeDir(),
  previousDataDir = '',
  legacyDefaultDispatchMode = '',
  currentDefaultWorkspaceIsolation = '',
  now = () => new Date(),
} = {}) {
  if (!isNonEmptyString(dataDir)) {
    throw new Error('runV05Migration requires dataDir');
  }

  const resolvedDataDir = path.resolve(dataDir);
  const nowIso = now().toISOString();
  void realHome;

  await fs.mkdir(resolvedDataDir, { recursive: true });

  const statePath = getMigrationStatePath(resolvedDataDir);
  const existingStateRes = await readJsonFile(statePath);
  const existingState = existingStateRes.exists && existingStateRes.ok ? existingStateRes.data : null;

  if (
    existingState
    && Number(existingState.schemaVersion) >= MIGRATION_SCHEMA_VERSION
    && existingState.status === 'completed'
  ) {
    return {
      ok: true,
      alreadyMigrated: true,
      state: existingState,
    };
  }

  const auditLog = Array.isArray(existingState?.auditLog) ? [...existingState.auditLog] : [];
  const steps = isPlainObject(existingState?.steps) ? structuredClone(existingState.steps) : {};
  let hasError = false;

  const configPath = getConfigPath(resolvedDataDir);
  const registryPath = path.join(resolvedDataDir, 'prompts', 'registry.json');
  const sessionsPath = path.join(resolvedDataDir, 'sessions.json');
  const legacySkilloptDir = path.join(resolvedDataDir, LEGACY_SKILLOPT_DIR_NAME);
  const tarLogPath = path.join(resolvedDataDir, 'tar.ndjson');

  const priorSchemaVersion = Number(existingState?.schemaVersion || 0);
  const needChainedV04 = priorSchemaVersion < 4 || existingState?.status !== 'completed';

  const [
    hasConfig,
    hasRegistry,
    hasSessions,
    hasLegacySkilloptDir,
    hasTarLog,
  ] = await Promise.all([
    exists(configPath),
    exists(registryPath),
    exists(sessionsPath),
    exists(legacySkilloptDir),
    exists(tarLogPath),
  ]);

  let upgradedFromV03 = Boolean(existingState?.upgradedFromV03);
  let upgradedFromV04 = priorSchemaVersion === 4 || Boolean(hasLegacySkilloptDir);

  // -------------------------------------------------------------------------
  // Step 1 & Step 2: Chain v3->v4 prompt/config merge + zero-surprise v4->v5 upgrade
  // -------------------------------------------------------------------------
  try {
    const [configRes, registryRes] = await Promise.all([
      readJsonFile(configPath),
      readJsonFile(registryPath),
    ]);

    if (configRes.exists && !configRes.ok) {
      throw new Error(`Invalid JSON in ${configPath}: ${configRes.error}`);
    }
    if (registryRes.exists && !registryRes.ok) {
      throw new Error(`Invalid JSON in ${registryPath}: ${registryRes.error}`);
    }

    const rawConfig = configRes.data || {};
    const rawRegistry = registryRes.data || {};
    const rawConfigVersion = Number(rawConfig.version || 0);

    if (needChainedV04) {
      if (
        (configRes.exists && rawConfigVersion > 0 && rawConfigVersion < 4)
        || hasRegistry
        || hasSessions
        || Boolean(normalizeWorkspaceIsolation(legacyDefaultDispatchMode))
        || Object.prototype.hasOwnProperty.call(rawConfig, 'selection')
      ) {
        upgradedFromV03 = true;
      }
    }
    if (configRes.exists && rawConfigVersion === 4) {
      upgradedFromV04 = true;
    }

    const configSources = Array.isArray(rawConfig?.prompts?.sources) ? rawConfig.prompts.sources : [];
    const registrySources = needChainedV04 && Array.isArray(rawRegistry?.sources) ? rawRegistry.sources : [];

    const mergedRawSources = needChainedV04
      ? mergeSourceEntries(configSources, registrySources)
      : mergeSourceEntries(configSources, []);

    let rewrittenSnapshotCount = 0;
    const mergedSources = [];
    for (const src of mergedRawSources) {
      if (src.mode === 'snapshot' && isNonEmptyString(src.snapshotDir)) {
        const rw = await rewriteSnapshotDir(src.snapshotDir, {
          dataDir: resolvedDataDir,
          previousDataDir,
        });
        if (rw.rewritten) rewrittenSnapshotCount += 1;
        mergedSources.push({ ...src, snapshotDir: rw.snapshotDir });
      } else {
        mergedSources.push(src);
      }
    }

    if (needChainedV04 && registryRes.exists && rewrittenSnapshotCount > 0) {
      const nextRegistry = structuredClone(rawRegistry);
      if (Array.isArray(nextRegistry.sources)) {
        for (const src of nextRegistry.sources) {
          if (isPlainObject(src) && src.mode === 'snapshot' && isNonEmptyString(src.snapshotDir)) {
            const rw = await rewriteSnapshotDir(src.snapshotDir, {
              dataDir: resolvedDataDir,
              previousDataDir,
            });
            if (rw.rewritten) src.snapshotDir = rw.snapshotDir;
          }
        }
      }
      if (isPlainObject(nextRegistry.snapshotIndex)) {
        for (const [key, val] of Object.entries(nextRegistry.snapshotIndex)) {
          if (isNonEmptyString(val)) {
            const rw = await rewriteSnapshotDir(val, {
              dataDir: resolvedDataDir,
              previousDataDir,
            });
            if (rw.rewritten) nextRegistry.snapshotIndex[key] = rw.snapshotDir;
          }
        }
      }
      await atomicWriteJson(registryPath, nextRegistry, { spaces: 2 });
      auditLog.push({
        at: nowIso,
        step: 'promptSourcesMerged',
        action: 'rewrote_registry_snapshots',
        detail: `Rewrote ${rewrittenSnapshotCount} snapshotDir path(s) for relocated dataDir`,
      });
    }

    const mappedIsolation = normalizeWorkspaceIsolation(rawConfig.defaultWorkspaceIsolation)
      || normalizeWorkspaceIsolation(rawConfig.routing?.defaultWorkspaceIsolation)
      || normalizeWorkspaceIsolation(rawConfig.defaultDispatchMode)
      || normalizeWorkspaceIsolation(rawConfig.routing?.defaultDispatchMode)
      || normalizeWorkspaceIsolation(legacyDefaultDispatchMode)
      || normalizeWorkspaceIsolation(currentDefaultWorkspaceIsolation)
      || DEFAULT_WORKSPACE_ISOLATION;

    const removedSelection = Object.prototype.hasOwnProperty.call(rawConfig, 'selection');
    const mappedLegacyDispatchMode = Boolean(
      rawConfig.defaultDispatchMode
      || rawConfig.routing?.defaultDispatchMode
      || normalizeWorkspaceIsolation(legacyDefaultDispatchMode),
    );

    const shouldWriteConfig = Boolean(
      configRes.exists
      || mergedSources.length > 0
      || mappedLegacyDispatchMode
      || removedSelection,
    );

    if (shouldWriteConfig) {
      const upgradedV5 = upgradeRawConfigToV5(rawConfig, {
        mergedSources,
        mappedIsolation,
      });
      await atomicWriteJson(configPath, upgradedV5, { spaces: 2 });
      auditLog.push({
        at: nowIso,
        step: 'configUpgradedToV5',
        action: 'saved_v5_config',
        detail: `fromVersion=${rawConfigVersion || 'none'}, sources=${mergedSources.length}, rewrittenSnapshots=${rewrittenSnapshotCount}, defaultWorkspaceIsolation=${mappedIsolation}, removedSelection=${removedSelection}`,
      });
    }

    if (needChainedV04) {
      steps.promptSourcesMerged = {
        status: shouldWriteConfig ? 'done' : 'skipped',
        configSourceCount: configSources.length,
        registrySourceCount: registrySources.length,
        mergedSourceCount: mergedSources.length,
        rewrittenSnapshotCount,
      };
    }

    steps.configUpgraded = {
      status: shouldWriteConfig ? 'done' : 'skipped',
      fromConfigVersion: configRes.exists ? (rawConfigVersion || 3) : null,
      toConfigVersion: shouldWriteConfig ? 5 : null,
      defaultWorkspaceIsolation: mappedIsolation,
      removedSelection,
      mappedLegacyDispatchMode,
      zeroSurpriseFallbacksInitialized: shouldWriteConfig,
    };
  } catch (err) {
    hasError = true;
    const message = err?.message || String(err);
    steps.configUpgraded = { status: 'error', error: message };
    auditLog.push({ at: nowIso, step: 'configUpgraded', action: 'error', detail: message });
  }

  // -------------------------------------------------------------------------
  // Chained v3->v4: Archive legacy sessions.json -> sessions.v03.bak.json
  // -------------------------------------------------------------------------
  if (needChainedV04) {
    try {
      if (hasSessions) {
        const defaultBakPath = path.join(resolvedDataDir, 'sessions.v03.bak.json');
        const targetBakPath = (await exists(defaultBakPath))
          ? path.join(resolvedDataDir, `sessions.v03.bak.${Date.now()}.json`)
          : defaultBakPath;
        await renameWithRetry(sessionsPath, targetBakPath);
        steps.sessionsArchived = { status: 'done', archivedTo: targetBakPath };
        auditLog.push({
          at: nowIso,
          step: 'sessionsArchived',
          action: 'archived',
          detail: `${sessionsPath} -> ${targetBakPath}`,
        });
      } else {
        steps.sessionsArchived = { status: 'skipped' };
      }
    } catch (err) {
      hasError = true;
      const message = err?.message || String(err);
      steps.sessionsArchived = { status: 'error', error: message };
      auditLog.push({ at: nowIso, step: 'sessionsArchived', action: 'error', detail: message });
    }
  }

  // -------------------------------------------------------------------------
  // Step 3 (v4 -> v5): Recursively delete `<dataDir>/skillopt/` (#93 Q2=C)
  // -------------------------------------------------------------------------
  try {
    if (hasLegacySkilloptDir) {
      await fs.rm(legacySkilloptDir, { recursive: true, force: true });
      steps.legacySkilloptDirRemoved = {
        status: 'done',
        removedPath: legacySkilloptDir,
      };
      auditLog.push({
        at: nowIso,
        step: 'legacySkilloptDirRemoved',
        action: 'removed',
        detail: `Removed legacy directory ${legacySkilloptDir}`,
      });
    } else {
      steps.legacySkilloptDirRemoved = { status: 'skipped' };
    }
  } catch (err) {
    hasError = true;
    const message = err?.message || String(err);
    steps.legacySkilloptDirRemoved = { status: 'error', error: message };
    auditLog.push({ at: nowIso, step: 'legacySkilloptDirRemoved', action: 'error', detail: message });
  }

  // Detect v0.3 legacy notice strictly for v0.3 upgraders (not fresh v0.5 or pure v0.4 upgraders)
  if (!upgradedFromV03 && !upgradedFromV04 && hasTarLog && !hasConfig) {
    upgradedFromV04 = true;
  }

  const alreadyDismissed = Boolean(existingState?.legacyWeeklyAutomationNoticeDismissedAt);
  const fromVersion = upgradedFromV03 ? '0.3.0' : (upgradedFromV04 ? '0.4.0' : '0.5.0');
  const state = {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    fromVersion,
    toVersion: '0.5.0',
    completedAt: nowIso,
    status: hasError ? 'partial' : 'completed',
    upgradedFromV03,
    upgradedFromV04,
    showLegacyWeeklyAutomationNotice: alreadyDismissed ? false : upgradedFromV03,
    legacyWeeklyAutomationNoticeDismissedAt: existingState?.legacyWeeklyAutomationNoticeDismissedAt ?? null,
    steps,
    auditLog,
  };

  await atomicWriteJson(statePath, state, { spaces: 2, mode: 0o600, dirMode: 0o700 });

  return {
    ok: !hasError,
    alreadyMigrated: false,
    state,
  };
}

/** Backwards-compatible alias delegating to the chained v0.5 migration runner. */
export const runV04Migration = runV05Migration;
