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
  saveConfig,
} from './config.js';
import { resolveRealHomeDir } from './ipc-server.js';

export const MIGRATION_SCHEMA_VERSION = 4;
export const WATERMARK_V2_SCHEMA_VERSION = 2;
export const MIGRATION_STATE_FILE_NAME = 'migration-state.json';
export const TAR_SKILLS_MANIFEST_FILE_NAME = '.tar-skills.json';
export const TAR_BUNDLED_SKILL_NAMES = Object.freeze([
  'team-router',
  'team-role',
  'skillopt-review',
]);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

export function getMigrationStatePath(dataDir) {
  return path.join(dataDir, MIGRATION_STATE_FILE_NAME);
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath);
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

function sanitizeSegment(raw, fallback) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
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
      // Merge missing fields from registry into config entry without losing config enabled state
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

async function scanLegacySidecars(roots) {
  const found = [];
  const seenRoots = new Set();

  for (const { root, scope } of roots) {
    if (!isNonEmptyString(root)) continue;
    const resolvedRoot = path.resolve(root.trim());
    const key = normalizePathKey(resolvedRoot);
    if (seenRoots.has(key)) continue;
    seenRoots.add(key);

    let rootStat;
    try {
      rootStat = await fs.lstat(resolvedRoot);
    } catch {
      continue;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;

    let entries;
    try {
      entries = await fs.readdir(resolvedRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      const skillDir = path.join(resolvedRoot, ent.name);
      let dirStat;
      try {
        dirStat = await fs.lstat(skillDir);
      } catch {
        continue;
      }
      // Never traverse symlinks (including Managed Symlinks)
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;

      const sidecarPath = path.join(skillDir, '.tar-origin.json');
      let sidecarStat;
      try {
        sidecarStat = await fs.lstat(sidecarPath);
      } catch {
        continue;
      }
      if (sidecarStat.isSymbolicLink() || !sidecarStat.isFile()) continue;

      found.push({
        scope,
        skillsRoot: resolvedRoot,
        skillName: ent.name,
        skillDir,
        sidecarPath,
      });
    }
  }

  return found;
}

async function relocateLegacySidecars({ dataDir, roots, nowIso, auditLog }) {
  const sidecars = await scanLegacySidecars(roots);
  const relocated = [];
  const errors = [];

  for (const item of sidecars) {
    const readRes = await readJsonFile(item.sidecarPath);
    if (!readRes.ok || !readRes.data) {
      const message = `Failed to parse legacy sidecar ${item.sidecarPath}: ${readRes.error || 'invalid JSON'}`;
      errors.push({ sidecarPath: item.sidecarPath, error: message });
      auditLog.push({ at: nowIso, step: 'legacyTarOriginsRelocated', action: 'error', detail: message });
      continue;
    }

    const parsed = readRes.data;
    const hashSuffix = crypto.createHash('sha1').update(item.sidecarPath).digest('hex').slice(0, 12);
    const runId = sanitizeSegment(parsed.runId, 'migrated-v03');
    const proposalId = sanitizeSegment(parsed.proposalId, `migrated-${hashSuffix}`);
    const destPath = path.join(dataDir, 'skillopt', 'origins', runId, proposalId, 'origin.json');

    try {
      const existingCanon = await readJsonFile(destPath);
      const baseRecord = existingCanon.exists && existingCanon.ok && existingCanon.data
        ? { ...parsed, ...existingCanon.data }
        : { ...parsed };

      const canonicalRecord = {
        ...baseRecord,
        schemaVersion: Number.isInteger(baseRecord.schemaVersion) ? baseRecord.schemaVersion : 1,
        runId,
        proposalId,
        targetType: isNonEmptyString(baseRecord.targetType) ? baseRecord.targetType : 'skill',
        targetName: isNonEmptyString(baseRecord.targetName) ? baseRecord.targetName : item.skillName,
        targetKey: isNonEmptyString(baseRecord.targetKey) ? baseRecord.targetKey : `skill:${item.skillName}`,
        targetDir: isNonEmptyString(baseRecord.targetDir) ? baseRecord.targetDir : item.skillDir,
        targetPath: isNonEmptyString(baseRecord.targetPath)
          ? baseRecord.targetPath
          : path.join(item.skillDir, 'SKILL.md'),
        scope: isNonEmptyString(baseRecord.scope) ? baseRecord.scope : item.scope,
        metadataPath: null,
      };

      await atomicWriteJson(destPath, canonicalRecord, { spaces: 2, mode: 0o600, dirMode: 0o700 });

      // Verify durable write before removing the source sidecar
      const verify = await readJsonFile(destPath);
      if (!verify.ok || !verify.data || verify.data.proposalId !== proposalId || verify.data.metadataPath !== null) {
        throw new Error(`Verification failed for relocated origin ${destPath}`);
      }

      await fs.unlink(item.sidecarPath);
      relocated.push({
        from: item.sidecarPath,
        to: destPath,
        runId,
        proposalId,
        skillName: item.skillName,
        scope: item.scope,
      });
      auditLog.push({
        at: nowIso,
        step: 'legacyTarOriginsRelocated',
        action: 'relocated',
        detail: `${item.sidecarPath} -> ${destPath}`,
      });
    } catch (err) {
      const message = `Failed to relocate ${item.sidecarPath}: ${err?.message || String(err)}`;
      errors.push({ sidecarPath: item.sidecarPath, error: message });
      auditLog.push({ at: nowIso, step: 'legacyTarOriginsRelocated', action: 'error', detail: message });
    }
  }

  return { relocated, errors };
}

async function listCanonicalOrigins(dataDir) {
  const originsRoot = path.join(dataDir, 'skillopt', 'origins');
  const results = [];
  const runEntries = await fs.readdir(originsRoot, { withFileTypes: true }).catch(() => []);
  for (const rEnt of runEntries) {
    if (!rEnt.isDirectory()) continue;
    const runDir = path.join(originsRoot, rEnt.name);
    const propEntries = await fs.readdir(runDir, { withFileTypes: true }).catch(() => []);
    for (const pEnt of propEntries) {
      if (!pEnt.isDirectory()) continue;
      const originPath = path.join(runDir, pEnt.name, 'origin.json');
      const res = await readJsonFile(originPath);
      if (res.exists && res.ok && res.data) {
        results.push({
          originPath,
          runId: rEnt.name,
          proposalId: pEnt.name,
          origin: res.data,
        });
      }
    }
  }
  return results;
}

async function markEvolvedBundledSkills({ dataDir, globalSkillsDir, nowIso, auditLog }) {
  const origins = await listCanonicalOrigins(dataDir);
  const bundledSet = new Set(TAR_BUNDLED_SKILL_NAMES);
  const evolvedBySkill = new Map();

  for (const { runId, proposalId, origin } of origins) {
    if (origin.active === false) continue;

    const targetType = String(origin.targetType || '').trim().toLowerCase();
    const targetKey = String(origin.targetKey || '').trim();
    const isSkill = targetType === 'skill' || targetKey.startsWith('skill:');
    if (!isSkill) continue;

    const rawName = isNonEmptyString(origin.targetName)
      ? origin.targetName.trim()
      : targetKey.replace(/^skill:/, '').trim();
    if (!bundledSet.has(rawName)) continue;

    const isWorkspaceOnly = origin.scope === 'workspace'
      && (!isNonEmptyString(origin.targetPath) || !isPathInside(origin.targetPath, globalSkillsDir));
    if (isWorkspaceOnly) continue;

    const candidate = {
      skillName: rawName,
      runId: isNonEmptyString(origin.runId) ? origin.runId.trim() : runId,
      proposalId: isNonEmptyString(origin.proposalId) ? origin.proposalId.trim() : proposalId,
      candidateSha256: isNonEmptyString(origin.candidateSha256) ? origin.candidateSha256.trim() : null,
      adoptedAt: isNonEmptyString(origin.adoptedAt) ? origin.adoptedAt.trim() : '',
    };

    const prev = evolvedBySkill.get(rawName);
    if (!prev || candidate.adoptedAt.localeCompare(prev.adoptedAt) >= 0) {
      evolvedBySkill.set(rawName, candidate);
    }
  }

  if (evolvedBySkill.size === 0) {
    return { marked: [], errors: [] };
  }

  const manifestPath = path.join(globalSkillsDir, TAR_SKILLS_MANIFEST_FILE_NAME);
  try {
    const existingRes = await readJsonFile(manifestPath);
    if (existingRes.exists && !existingRes.ok) {
      throw new Error(`Invalid JSON in ${manifestPath}: ${existingRes.error}`);
    }
    const manifest = existingRes.data ? structuredClone(existingRes.data) : {};
    manifest.schemaVersion = Number.isInteger(manifest.schemaVersion) ? manifest.schemaVersion : 1;
    if (!isPlainObject(manifest.skills)) manifest.skills = {};

    const marked = [];
    for (const [skillName, info] of evolvedBySkill.entries()) {
      const prevSkill = isPlainObject(manifest.skills[skillName]) ? manifest.skills[skillName] : {};
      manifest.skills[skillName] = {
        ...prevSkill,
        ownership: isNonEmptyString(prevSkill.ownership) ? prevSkill.ownership : 'bundled',
        evolved: true,
        ...(info.candidateSha256 ? { evolvedSha256: info.candidateSha256 } : {}),
        originRef: `${info.runId}/${info.proposalId}`,
        updatedAt: nowIso,
      };
      marked.push(skillName);
      auditLog.push({
        at: nowIso,
        step: 'evolvedBundledSkillsMarked',
        action: 'marked',
        detail: `${skillName} -> evolved:true (${info.runId}/${info.proposalId})`,
      });
    }

    await atomicWriteJson(manifestPath, manifest, { spaces: 2 });
    return { marked, manifestPath, errors: [] };
  } catch (err) {
    const message = err?.message || String(err);
    auditLog.push({ at: nowIso, step: 'evolvedBundledSkillsMarked', action: 'error', detail: message });
    return { marked: [], errors: [message] };
  }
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
      fromVersion: '0.3.0',
      toVersion: '0.4.0',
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
 * Idempotent v0.3.0 -> v0.4.0 data migration (P0-P2).
 * Never deletes source files before durable destination verification; records full audit log in
 * `<dataDir>/migration-state.json`.
 */
export async function runV04Migration({
  dataDir,
  realHome = resolveRealHomeDir(),
  globalSkillsDir = '',
  workspacePath = '',
  previousDataDir = '',
  legacyDefaultDispatchMode = '',
  currentDefaultWorkspaceIsolation = '',
  now = () => new Date(),
} = {}) {
  if (!isNonEmptyString(dataDir)) {
    throw new Error('runV04Migration requires dataDir');
  }

  const resolvedDataDir = path.resolve(dataDir);
  const resolvedGlobalSkillsDir = isNonEmptyString(globalSkillsDir)
    ? path.resolve(globalSkillsDir)
    : path.join(path.resolve(realHome), '.agents', 'skills');
  const resolvedWorkspace = isNonEmptyString(workspacePath) ? path.resolve(workspacePath) : '';
  const nowIso = now().toISOString();

  await fs.mkdir(resolvedDataDir, { recursive: true });

  const statePath = getMigrationStatePath(resolvedDataDir);
  const existingStateRes = await readJsonFile(statePath);
  const existingState = existingStateRes.exists && existingStateRes.ok ? existingStateRes.data : null;

  // Fast idempotent re-entry when v4 migration already completed
  if (
    existingState
    && Number(existingState.schemaVersion) >= MIGRATION_SCHEMA_VERSION
    && existingState.status === 'completed'
  ) {
    // Still sweep any newly-opened workspace for stray .tar-origin.json without redoing other steps
    if (resolvedWorkspace) {
      const wsRoots = [{ root: path.join(resolvedWorkspace, '.agents', 'skills'), scope: 'workspace' }];
      const strayWs = await scanLegacySidecars(wsRoots);
      if (strayWs.length > 0) {
        const auditLog = Array.isArray(existingState.auditLog) ? [...existingState.auditLog] : [];
        const wsReloc = await relocateLegacySidecars({
          dataDir: resolvedDataDir,
          roots: wsRoots,
          nowIso,
          auditLog,
        });
        const nextState = {
          ...existingState,
          steps: {
            ...(isPlainObject(existingState.steps) ? existingState.steps : {}),
            legacyTarOriginsRelocated: {
              ...(isPlainObject(existingState.steps?.legacyTarOriginsRelocated)
                ? existingState.steps.legacyTarOriginsRelocated
                : {}),
              status: wsReloc.errors.length > 0 ? 'error' : 'done',
              relocatedCount: Number(existingState.steps?.legacyTarOriginsRelocated?.relocatedCount || 0)
                + wsReloc.relocated.length,
              lastWorkspaceSweepAt: nowIso,
            },
          },
          auditLog,
        };
        await atomicWriteJson(statePath, nextState, { spaces: 2, mode: 0o600, dirMode: 0o700 });
        return {
          ok: wsReloc.errors.length === 0,
          alreadyMigrated: true,
          workspaceSidecarsRelocated: wsReloc.relocated.length,
          state: nextState,
        };
      }
    }
    return {
      ok: true,
      alreadyMigrated: true,
      workspaceSidecarsRelocated: 0,
      state: existingState,
    };
  }

  const auditLog = Array.isArray(existingState?.auditLog) ? [...existingState.auditLog] : [];
  const steps = {};
  let hasError = false;

  const configPath = getConfigPath(resolvedDataDir);
  const registryPath = path.join(resolvedDataDir, 'prompts', 'registry.json');
  const sessionsPath = path.join(resolvedDataDir, 'sessions.json');
  const watermarkPath = path.join(resolvedDataDir, 'skillopt', 'watermark.json');
  const originsDir = path.join(resolvedDataDir, 'skillopt', 'origins');
  const tarLogPath = path.join(resolvedDataDir, 'tar.ndjson');

  const sidecarRoots = [
    { root: resolvedGlobalSkillsDir, scope: 'global' },
    ...(resolvedWorkspace ? [{ root: path.join(resolvedWorkspace, '.agents', 'skills'), scope: 'workspace' }] : []),
  ];

  // Detect whether this dataDir/environment has any prior v0.3 artifacts
  const [
    hasConfig,
    hasRegistry,
    hasSessions,
    hasWatermark,
    hasOriginsDir,
    hasTarLog,
    initialSidecars,
  ] = await Promise.all([
    exists(configPath),
    exists(registryPath),
    exists(sessionsPath),
    exists(watermarkPath),
    exists(originsDir),
    exists(tarLogPath),
    scanLegacySidecars(sidecarRoots),
  ]);

  const upgradedFromV03 = Boolean(
    hasConfig
    || hasRegistry
    || hasSessions
    || hasWatermark
    || hasOriginsDir
    || hasTarLog
    || initialSidecars.length > 0
    || normalizeWorkspaceIsolation(legacyDefaultDispatchMode),
  );

  // -------------------------------------------------------------------------
  // P0.1 + P1.1: Merge prompts/registry.json U config.json, rewrite snapshotDir,
  //              map defaultDispatchMode -> defaultWorkspaceIsolation, drop selection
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
    const configSources = Array.isArray(rawConfig?.prompts?.sources) ? rawConfig.prompts.sources : [];
    const registrySources = Array.isArray(rawRegistry?.sources) ? rawRegistry.sources : [];

    const mergedRawSources = mergeSourceEntries(configSources, registrySources);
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

    // Also keep prompts/registry.json snapshotDir/snapshotIndex consistent if rewritten
    if (registryRes.exists && rewrittenSnapshotCount > 0) {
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
      const nextConfig = normalizeConfig({
        ...rawConfig,
        defaultWorkspaceIsolation: mappedIsolation,
        prompts: {
          ...(isPlainObject(rawConfig.prompts) ? rawConfig.prompts : {}),
          fallbackMode: 'always-include',
          sources: mergedSources,
        },
      });
      await saveConfig(resolvedDataDir, nextConfig);
      auditLog.push({
        at: nowIso,
        step: 'promptSourcesMerged',
        action: 'saved_config',
        detail: `sources=${mergedSources.length}, rewrittenSnapshots=${rewrittenSnapshotCount}, defaultWorkspaceIsolation=${mappedIsolation}, removedSelection=${removedSelection}`,
      });
    }

    steps.promptSourcesMerged = {
      status: shouldWriteConfig ? 'done' : 'skipped',
      configSourceCount: configSources.length,
      registrySourceCount: registrySources.length,
      mergedSourceCount: mergedSources.length,
      rewrittenSnapshotCount,
    };
    steps.configUpgraded = {
      status: shouldWriteConfig ? 'done' : 'skipped',
      defaultWorkspaceIsolation: mappedIsolation,
      removedSelection,
      mappedLegacyDispatchMode,
    };
  } catch (err) {
    hasError = true;
    const message = err?.message || String(err);
    steps.promptSourcesMerged = { status: 'error', error: message };
    steps.configUpgraded = { status: 'error', error: message };
    auditLog.push({ at: nowIso, step: 'configUpgraded', action: 'error', detail: message });
  }

  // -------------------------------------------------------------------------
  // P0.2: Relocate legacy .tar-origin.json sidecars out of skill directories
  // -------------------------------------------------------------------------
  const relocRes = await relocateLegacySidecars({
    dataDir: resolvedDataDir,
    roots: sidecarRoots,
    nowIso,
    auditLog,
  });
  if (relocRes.errors.length > 0) hasError = true;
  steps.legacyTarOriginsRelocated = {
    status: relocRes.errors.length > 0
      ? 'error'
      : (relocRes.relocated.length > 0 ? 'done' : 'skipped'),
    relocatedCount: relocRes.relocated.length,
    relocated: relocRes.relocated,
    ...(relocRes.errors.length > 0 ? { errors: relocRes.errors } : {}),
  };

  // -------------------------------------------------------------------------
  // P0.3: Mark active evolved TAR bundled skills in .tar-skills.json
  // -------------------------------------------------------------------------
  const evolvedRes = await markEvolvedBundledSkills({
    dataDir: resolvedDataDir,
    globalSkillsDir: resolvedGlobalSkillsDir,
    nowIso,
    auditLog,
  });
  if (evolvedRes.errors.length > 0) hasError = true;
  steps.evolvedBundledSkillsMarked = {
    status: evolvedRes.errors.length > 0
      ? 'error'
      : (evolvedRes.marked.length > 0 ? 'done' : 'skipped'),
    markedSkills: evolvedRes.marked,
    ...(evolvedRes.errors.length > 0 ? { errors: evolvedRes.errors } : {}),
  };

  // -------------------------------------------------------------------------
  // P2.1: Archive sessions.json -> sessions.v03.bak.json
  // -------------------------------------------------------------------------
  try {
    if (await exists(sessionsPath)) {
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

  // -------------------------------------------------------------------------
  // P2.2: Upgrade skillopt/watermark.json v1 -> v2
  // -------------------------------------------------------------------------
  try {
    const wmRes = await readJsonFile(watermarkPath);
    if (!wmRes.exists) {
      steps.watermarkUpgraded = { status: 'skipped' };
    } else if (!wmRes.ok || !wmRes.data) {
      throw new Error(`Invalid JSON in ${watermarkPath}: ${wmRes.error}`);
    } else if (Number(wmRes.data.schemaVersion ?? 1) < WATERMARK_V2_SCHEMA_VERSION) {
      const prev = wmRes.data;
      const upgraded = {
        ...prev,
        schemaVersion: WATERMARK_V2_SCHEMA_VERSION,
        lastRunAt: prev.lastRunAt ?? null,
        lastEventCount: Number.isFinite(prev.lastEventCount) ? prev.lastEventCount : 0,
        windowDays: Number.isFinite(prev.windowDays) ? prev.windowDays : 7,
        tarLogOffset: Number.isFinite(prev.tarLogOffset) ? prev.tarLogOffset : 0,
        orchestrationCursors: isPlainObject(prev.orchestrationCursors) ? prev.orchestrationCursors : {},
        referencedPlanIds: Array.isArray(prev.referencedPlanIds) ? prev.referencedPlanIds : [],
        notifiedKeys: {
          regressions: isPlainObject(prev.notifiedKeys?.regressions) ? prev.notifiedKeys.regressions : {},
          proposals: isPlainObject(prev.notifiedKeys?.proposals) ? prev.notifiedKeys.proposals : {},
        },
      };
      await atomicWriteJson(watermarkPath, upgraded, { spaces: 2, mode: 0o600, dirMode: 0o700 });
      steps.watermarkUpgraded = {
        status: 'done',
        fromSchemaVersion: Number(prev.schemaVersion ?? 1),
        toSchemaVersion: WATERMARK_V2_SCHEMA_VERSION,
      };
      auditLog.push({
        at: nowIso,
        step: 'watermarkUpgraded',
        action: 'upgraded',
        detail: `schemaVersion ${prev.schemaVersion ?? 1} -> ${WATERMARK_V2_SCHEMA_VERSION}`,
      });
    } else {
      steps.watermarkUpgraded = {
        status: 'skipped',
        schemaVersion: Number(wmRes.data.schemaVersion),
      };
    }
  } catch (err) {
    hasError = true;
    const message = err?.message || String(err);
    steps.watermarkUpgraded = { status: 'error', error: message };
    auditLog.push({ at: nowIso, step: 'watermarkUpgraded', action: 'error', detail: message });
  }

  const alreadyDismissed = Boolean(existingState?.legacyWeeklyAutomationNoticeDismissedAt);
  const state = {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    fromVersion: '0.3.0',
    toVersion: '0.4.0',
    completedAt: nowIso,
    status: hasError ? 'partial' : 'completed',
    upgradedFromV03,
    showLegacyWeeklyAutomationNotice: alreadyDismissed ? false : upgradedFromV03,
    legacyWeeklyAutomationNoticeDismissedAt: existingState?.legacyWeeklyAutomationNoticeDismissedAt ?? null,
    steps,
    auditLog,
  };

  await atomicWriteJson(statePath, state, { spaces: 2, mode: 0o600, dirMode: 0o700 });

  return {
    ok: !hasError,
    alreadyMigrated: false,
    workspaceSidecarsRelocated: relocRes.relocated.length,
    state,
  };
}
