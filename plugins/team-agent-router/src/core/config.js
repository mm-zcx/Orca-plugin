import crypto from 'node:crypto';
import path from 'node:path';
import {
  atomicWriteJson,
  readTextWithRetry,
} from './atomic-fs.js';
import {
  DEFAULT_TRACK_PROFILES,
  RESPONSIBILITY_TRACKS,
  normalizeEffort,
  normalizeModelId,
  normalizeOrcaAgent,
  normalizeTrack,
  normalizeWorktreeMode,
} from './routing.js';

export const CONFIG_VERSION = 4;
export const PROMPT_FALLBACK_MODES = Object.freeze(['always-include']);
export const PROMPT_SOURCE_MODES = Object.freeze(['snapshot', 'link']);
export const WORKSPACE_ISOLATION_MODES = Object.freeze(['current', 'new-child']);
export const DEFAULT_WORKSPACE_ISOLATION = 'current';
export const BUILTIN_DEFAULT_AGENT = 'builtin/implementer';

export const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  defaultWorkspaceIsolation: DEFAULT_WORKSPACE_ISOLATION,
  prompts: Object.freeze({
    fallbackMode: 'always-include',
    sources: Object.freeze([]),
  }),
  routing: Object.freeze({
    autoInitialized: false,
    defaultAgent: 'claude',
    tracks: DEFAULT_TRACK_PROFILES,
    divisions: Object.freeze({}),
    agents: Object.freeze({}),
  }),
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Normalize workspace isolation values, including v0.3 legacy `defaultDispatchMode` aliases
 * (`"launch" -> "current"`, `"worktree" -> "new-child"`).
 */
export function normalizeWorkspaceIsolation(raw) {
  return normalizeWorktreeMode(raw);
}

// Members under this namespace ship with the plugin; a source that claims it would replace them
export const RESERVED_SOURCE_NAMESPACES = Object.freeze(['builtin']);

export function isReservedSourceNamespace(namespace) {
  return typeof namespace === 'string'
    && RESERVED_SOURCE_NAMESPACES.includes(namespace.trim().toLowerCase());
}

function cloneSource(s) {
  if (isReservedSourceNamespace(s?.namespace)) {
    throw new Error(
      `Namespace "${String(s.namespace).trim()}" is reserved for the built-in members; a prompt source may not use it`,
    );
  }
  return {
    id: isNonEmptyString(s?.id) ? s.id.trim() : crypto.randomUUID().slice(0, 8),
    mode: PROMPT_SOURCE_MODES.includes(s?.mode) ? s.mode : 'link',
    enabled: s?.enabled !== false,
    ...(isNonEmptyString(s?.path) ? { path: s.path.trim() } : {}),
    ...(isNonEmptyString(s?.snapshotDir) ? { snapshotDir: s.snapshotDir.trim() } : {}),
    ...(isNonEmptyString(s?.label) ? { label: s.label.trim() } : {}),
    ...(isNonEmptyString(s?.namespace) ? { namespace: s.namespace.trim() } : {}),
  };
}

function normalizeTracks(rawTracks) {
  const src = isPlainObject(rawTracks) ? rawTracks : {};
  const out = {};
  for (const track of RESPONSIBILITY_TRACKS) {
    const row = isPlainObject(src[track]) ? src[track] : {};
    const def = DEFAULT_TRACK_PROFILES[track];
    const agent = normalizeOrcaAgent(row.agent)
      || (row.backend === 'claude-code' ? 'claude' : null)
      || def.agent;
    const model = row.model !== undefined ? normalizeModelId(row.model) : def.model;
    const effort = row.effort !== undefined ? normalizeEffort(row.effort) : def.effort;
    const worktreeMode = normalizeWorktreeMode(
      row.workspaceIsolation || row.worktreeMode || row.workspaceStrategy,
    ) || def.worktreeMode;
    out[track] = { agent, model, effort, worktreeMode };
  }
  return out;
}

function normalizeAgentOverrides(rawAgents) {
  const out = {};
  if (!isPlainObject(rawAgents)) return out;
  for (const [key, value] of Object.entries(rawAgents)) {
    if (!isNonEmptyString(key)) continue;
    if (typeof value === 'string') {
      const agent = normalizeOrcaAgent(value);
      if (agent) out[key] = { agent };
    } else if (isPlainObject(value)) {
      const row = {};
      const track = normalizeTrack(value.track);
      const agent = normalizeOrcaAgent(value.agent);
      const model = value.model !== undefined && value.model !== 'auto' ? normalizeModelId(value.model) : null;
      const effort = value.effort !== undefined && value.effort !== 'auto' ? normalizeEffort(value.effort) : null;
      const worktreeMode = normalizeWorktreeMode(
        value.workspaceIsolation || value.worktreeMode || value.workspaceStrategy,
      );
      if (track) row.track = track;
      if (agent) row.agent = agent;
      if (model && model !== 'auto') row.model = model;
      if (effort && effort !== 'auto') row.effort = effort;
      if (worktreeMode) row.worktreeMode = worktreeMode;
      if (Object.keys(row).length > 0) out[key] = row;
    }
  }
  return out;
}

function normalizeDivisions(rawDivisions) {
  const out = {};
  if (!isPlainObject(rawDivisions)) return out;
  for (const [division, value] of Object.entries(rawDivisions)) {
    if (!isNonEmptyString(division)) continue;
    const agent = normalizeOrcaAgent(value);
    if (agent) out[division.trim()] = agent;
  }
  return out;
}

export function normalizeConfig(raw = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const rawPrompts = isPlainObject(src.prompts) ? src.prompts : {};
  const rawRouting = isPlainObject(src.routing) ? src.routing : {};

  // A stored source under the reserved namespace, from before it was rejected, is dropped rather than loaded
  const sources = Array.isArray(rawPrompts.sources)
    ? rawPrompts.sources
      .filter((s) => isPlainObject(s) && !isReservedSourceNamespace(s.namespace))
      .map(cloneSource)
    : [];

  // Compat: accept v0.4 defaultWorkspaceIsolation or v0.3 defaultDispatchMode (top-level or under routing)
  const defaultWorkspaceIsolation = normalizeWorkspaceIsolation(
    src.defaultWorkspaceIsolation
      ?? rawRouting.defaultWorkspaceIsolation
      ?? src.defaultDispatchMode
      ?? rawRouting.defaultDispatchMode,
  ) || DEFAULT_WORKSPACE_ISOLATION;

  return {
    version: CONFIG_VERSION,
    defaultWorkspaceIsolation,
    prompts: {
      fallbackMode: 'always-include',
      sources,
    },
    routing: {
      autoInitialized: Boolean(rawRouting.autoInitialized),
      defaultAgent: normalizeOrcaAgent(rawRouting.defaultAgent) || 'claude',
      tracks: normalizeTracks(rawRouting.tracks),
      divisions: normalizeDivisions(rawRouting.divisions),
      agents: normalizeAgentOverrides(rawRouting.agents),
    },
  };
}

export function validateConfig(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Config must be a plain JSON object'] };
  }
  const errors = [];
  if (raw.routing !== undefined && !isPlainObject(raw.routing)) {
    errors.push('routing must be an object');
  }
  if (
    raw.defaultWorkspaceIsolation !== undefined
    && normalizeWorkspaceIsolation(raw.defaultWorkspaceIsolation) === null
  ) {
    errors.push('defaultWorkspaceIsolation must be "current" or "new-child"');
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, config: normalizeConfig(raw), errors: [] };
}

export function mergeConfigPatch(base, patch = {}) {
  const current = normalizeConfig(base);
  if (!isPlainObject(patch)) return current;
  const next = structuredClone(current);

  const patchedIsolation = normalizeWorkspaceIsolation(
    patch.defaultWorkspaceIsolation
      ?? patch.routing?.defaultWorkspaceIsolation
      ?? patch.defaultDispatchMode
      ?? patch.routing?.defaultDispatchMode,
  );
  if (patchedIsolation) {
    next.defaultWorkspaceIsolation = patchedIsolation;
  }

  if (isPlainObject(patch.prompts) && Array.isArray(patch.prompts.sources)) {
    next.prompts.sources = patch.prompts.sources.filter(isPlainObject).map(cloneSource);
  }

  if (isPlainObject(patch.routing)) {
    const r = patch.routing;
    if (typeof r.autoInitialized === 'boolean') next.routing.autoInitialized = r.autoInitialized;
    const defAgent = normalizeOrcaAgent(r.defaultAgent);
    if (defAgent) next.routing.defaultAgent = defAgent;

    if (isPlainObject(r.tracks)) {
      for (const track of RESPONSIBILITY_TRACKS) {
        if (!isPlainObject(r.tracks[track])) continue;
        const row = r.tracks[track];
        const a = normalizeOrcaAgent(row.agent);
        if (a) next.routing.tracks[track].agent = a;
        if (row.model !== undefined) next.routing.tracks[track].model = normalizeModelId(row.model);
        if (row.effort !== undefined) next.routing.tracks[track].effort = normalizeEffort(row.effort);
        const wm = normalizeWorktreeMode(
          row.workspaceIsolation || row.worktreeMode || row.workspaceStrategy,
        );
        if (wm) next.routing.tracks[track].worktreeMode = wm;
      }
      next.routing.autoInitialized = true;
    }

    if (isPlainObject(r.divisions)) {
      for (const [division, val] of Object.entries(r.divisions)) {
        if (val === null || val === '') delete next.routing.divisions[division];
        else {
          const a = normalizeOrcaAgent(val);
          if (a) next.routing.divisions[division] = a;
        }
      }
    }

    if (isPlainObject(r.agents)) {
      for (const [memberKey, val] of Object.entries(r.agents)) {
        if (val === null || val === '') {
          delete next.routing.agents[memberKey];
        } else if (typeof val === 'string') {
          const a = normalizeOrcaAgent(val);
          if (a) next.routing.agents[memberKey] = { agent: a };
        } else if (isPlainObject(val)) {
          const merged = { ...(next.routing.agents[memberKey] || {}) };
          if (val.track === null || val.track === '') delete merged.track;
          else if (normalizeTrack(val.track)) merged.track = normalizeTrack(val.track);

          if (val.agent === null || val.agent === '') delete merged.agent;
          else if (normalizeOrcaAgent(val.agent)) merged.agent = normalizeOrcaAgent(val.agent);

          if (val.model === null || val.model === '' || val.model === 'auto') delete merged.model;
          else if (isNonEmptyString(val.model)) merged.model = normalizeModelId(val.model);

          if (val.effort === null || val.effort === '' || val.effort === 'auto') delete merged.effort;
          else if (isNonEmptyString(val.effort)) merged.effort = normalizeEffort(val.effort);

          if (
            val.workspaceIsolation === null
            || val.workspaceIsolation === ''
            || val.worktreeMode === null
            || val.worktreeMode === ''
            || val.workspaceStrategy === null
          ) {
            delete merged.worktreeMode;
          } else {
            const wm = normalizeWorktreeMode(
              val.workspaceIsolation || val.worktreeMode || val.workspaceStrategy,
            );
            if (wm) merged.worktreeMode = wm;
          }

          if (Object.keys(merged).length === 0) delete next.routing.agents[memberKey];
          else next.routing.agents[memberKey] = merged;
        }
      }
    }
  }

  return normalizeConfig(next);
}

export function getConfigPath(dataDir) {
  return path.join(dataDir, 'config.json');
}

export async function loadConfig(dataDir) {
  const filePath = getConfigPath(dataDir);
  try {
    const raw = await readTextWithRetry(filePath);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return normalizeConfig(parsed);
  } catch {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

export async function saveConfig(dataDir, config) {
  const normalized = normalizeConfig(config);
  await atomicWriteJson(getConfigPath(dataDir), normalized);
  return normalized;
}
