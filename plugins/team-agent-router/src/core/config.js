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

export const CONFIG_VERSION = 5;
export const PROMPT_FALLBACK_MODES = Object.freeze(['always-include']);
export const PROMPT_SOURCE_MODES = Object.freeze(['snapshot', 'link']);
export const WORKSPACE_ISOLATION_MODES = Object.freeze(['current', 'new-child']);
export const DEFAULT_WORKSPACE_ISOLATION = 'current';
export const BUILTIN_DEFAULT_AGENT = 'builtin/implementer';
export const OVERFLOW_POLICIES = Object.freeze(['spillover', 'serial']);
export const DEFAULT_OVERFLOW_POLICY = 'spillover';
export const MAX_CONFIGURED_FALLBACKS_PER_LAYER = 3;
export const DEFAULT_CONCURRENCY_CONFIG = Object.freeze({
  overflowPolicy: DEFAULT_OVERFLOW_POLICY,
  countWaitingAsActive: false,
});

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
    agentPolicies: Object.freeze({}),
    concurrency: DEFAULT_CONCURRENCY_CONFIG,
  }),
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Normalize overflowPolicy (`"spillover"` | `"serial"`). Returns null for invalid/empty input.
 */
export function normalizeOverflowPolicy(raw) {
  if (!isNonEmptyString(raw)) return null;
  const key = raw.trim().toLowerCase();
  return OVERFLOW_POLICIES.includes(key) ? key : null;
}

/**
 * Canonical dedup key for a normalized FallbackHop triple.
 */
export function fallbackHopKey(hop) {
  return `${hop.agent}::${hop.model}::${hop.effort}`;
}

/**
 * Normalize a single FallbackHop entry.
 * Accepts `{ agent, model?, effort? }` or shorthand string `"<agent>"`.
 */
export function normalizeFallbackHop(raw) {
  if (typeof raw === 'string') {
    const agent = normalizeOrcaAgent(raw);
    if (!agent) return null;
    return { agent, model: 'auto', effort: 'auto' };
  }
  if (!isPlainObject(raw)) return null;
  const agent = normalizeOrcaAgent(raw.agent);
  if (!agent) return null;
  const model = raw.model !== undefined ? normalizeModelId(raw.model) : 'auto';
  const effort = raw.effort !== undefined ? normalizeEffort(raw.effort) : 'auto';
  return { agent, model, effort };
}

function collectRawFallbackInputs(fallbacks, singularFallback) {
  const combined = [];
  if (Array.isArray(fallbacks)) {
    combined.push(...fallbacks);
  }
  if (singularFallback !== undefined && singularFallback !== null) {
    if (Array.isArray(singularFallback)) {
      combined.push(...singularFallback);
    } else {
      combined.push(singularFallback);
    }
  }
  return combined;
}

/**
 * Normalize an ordered list of FallbackHops:
 * - Supports object & string shorthand
 * - Deduplicates by `${agent}::${model}::${effort}` (first occurrence wins)
 * - Drops entries matching `primaryHop`
 * - Drops same-Agent `model: "auto"` self-loops when `policyAgent` is set
 * - Caps at `maxEntries` (default 3)
 */
export function normalizeFallbackList(
  rawList,
  {
    primaryHop = null,
    policyAgent = null,
    maxEntries = MAX_CONFIGURED_FALLBACKS_PER_LAYER,
  } = {},
) {
  const items = Array.isArray(rawList) ? rawList : [];
  const primaryKey = primaryHop ? fallbackHopKey(primaryHop) : null;
  const seen = new Set();
  const out = [];

  for (const item of items) {
    const hop = normalizeFallbackHop(item);
    if (!hop) continue;
    if (policyAgent && hop.agent === policyAgent && hop.model === 'auto') continue;
    const key = fallbackHopKey(hop);
    if (primaryKey && key === primaryKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hop);
    if (out.length >= maxEntries) break;
  }

  return out;
}

function normalizeMaxConcurrent(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw;
  return null;
}

function isValidMaxConcurrentInput(raw) {
  if (raw === null || raw === undefined || raw === '') return true;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1;
}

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
    const rawFallbacks = collectRawFallbackInputs(row.fallbacks, row.fallback);
    const fallbacks = normalizeFallbackList(rawFallbacks, {
      primaryHop: { agent, model, effort },
    });
    out[track] = { agent, model, effort, worktreeMode, fallbacks };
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

      const rawFallbacks = collectRawFallbackInputs(value.fallbacks, value.fallback);
      if (rawFallbacks.length > 0) {
        const primaryHop = agent
          ? { agent, model: row.model || 'auto', effort: row.effort || 'auto' }
          : null;
        const fallbacks = normalizeFallbackList(rawFallbacks, { primaryHop });
        if (fallbacks.length > 0) row.fallbacks = fallbacks;
      }

      if (Object.keys(row).length > 0) out[key] = row;
    }
  }
  return out;
}

function normalizeAgentPolicies(rawPolicies) {
  const out = {};
  if (!isPlainObject(rawPolicies)) return out;
  for (const [rawKey, value] of Object.entries(rawPolicies)) {
    const agent = normalizeOrcaAgent(rawKey);
    if (!agent || !isPlainObject(value)) continue;
    const rawFallbacks = collectRawFallbackInputs(value.fallbacks, value.fallback);
    const fallbacks = normalizeFallbackList(rawFallbacks, { policyAgent: agent });
    const maxConcurrent = normalizeMaxConcurrent(value.maxConcurrent);
    const overflowPolicy = normalizeOverflowPolicy(value.overflowPolicy);
    if (fallbacks.length === 0 && maxConcurrent === null && !overflowPolicy) continue;
    out[agent] = {
      fallbacks,
      maxConcurrent,
      ...(overflowPolicy ? { overflowPolicy } : {}),
    };
  }
  return out;
}

function normalizeConcurrencyConfig(rawConcurrency) {
  const src = isPlainObject(rawConcurrency) ? rawConcurrency : {};
  const overflowPolicy = normalizeOverflowPolicy(src.overflowPolicy) || DEFAULT_OVERFLOW_POLICY;
  const countWaitingAsActive = Boolean(src.countWaitingAsActive);
  return { overflowPolicy, countWaitingAsActive };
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
      agentPolicies: normalizeAgentPolicies(rawRouting.agentPolicies),
      concurrency: normalizeConcurrencyConfig(rawRouting.concurrency),
    },
  };
}

function validateFallbackEntries(rawFallbacks, rawSingular, label, { policyAgent = null } = {}, errors = []) {
  if (rawFallbacks !== undefined && rawFallbacks !== null && !Array.isArray(rawFallbacks)) {
    errors.push(`${label}.fallbacks must be an array`);
    return;
  }
  const combined = collectRawFallbackInputs(rawFallbacks, rawSingular);
  if (combined.length > MAX_CONFIGURED_FALLBACKS_PER_LAYER) {
    errors.push(`${label}.fallbacks exceeds maximum of ${MAX_CONFIGURED_FALLBACKS_PER_LAYER} entries (got ${combined.length})`);
  }
  for (let i = 0; i < combined.length; i += 1) {
    const hop = normalizeFallbackHop(combined[i]);
    if (!hop) {
      errors.push(`${label}.fallbacks[${i}] must specify a valid Orca agent`);
      continue;
    }
    if (policyAgent && hop.agent === policyAgent && hop.model === 'auto') {
      errors.push(`${label}.fallbacks[${i}] forbids same-agent self-loop with model "auto" (specify a concrete distinct model or a different agent)`);
    }
  }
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

  if (isPlainObject(raw.routing)) {
    const r = raw.routing;

    if (r.tracks !== undefined) {
      if (!isPlainObject(r.tracks)) {
        errors.push('routing.tracks must be an object');
      } else {
        for (const track of RESPONSIBILITY_TRACKS) {
          if (r.tracks[track] === undefined) continue;
          if (!isPlainObject(r.tracks[track])) {
            errors.push(`routing.tracks.${track} must be an object`);
            continue;
          }
          validateFallbackEntries(
            r.tracks[track].fallbacks,
            r.tracks[track].fallback,
            `routing.tracks.${track}`,
            {},
            errors,
          );
        }
      }
    }

    if (r.agents !== undefined) {
      if (!isPlainObject(r.agents)) {
        errors.push('routing.agents must be an object');
      } else {
        for (const [roleKey, val] of Object.entries(r.agents)) {
          if (val === null || val === undefined || typeof val === 'string') continue;
          if (!isPlainObject(val)) {
            errors.push(`routing.agents.${roleKey} must be an object or agent string`);
            continue;
          }
          validateFallbackEntries(
            val.fallbacks,
            val.fallback,
            `routing.agents.${roleKey}`,
            {},
            errors,
          );
        }
      }
    }

    if (r.agentPolicies !== undefined) {
      if (!isPlainObject(r.agentPolicies)) {
        errors.push('routing.agentPolicies must be an object');
      } else {
        for (const [rawAgent, policy] of Object.entries(r.agentPolicies)) {
          const agentKey = normalizeOrcaAgent(rawAgent);
          if (!agentKey) {
            errors.push(`routing.agentPolicies key "${rawAgent}" is not a valid Orca agent id`);
            continue;
          }
          if (!isPlainObject(policy)) {
            errors.push(`routing.agentPolicies.${rawAgent} must be an object`);
            continue;
          }
          validateFallbackEntries(
            policy.fallbacks,
            policy.fallback,
            `routing.agentPolicies.${agentKey}`,
            { policyAgent: agentKey },
            errors,
          );
          if (!isValidMaxConcurrentInput(policy.maxConcurrent)) {
            errors.push(`routing.agentPolicies.${agentKey}.maxConcurrent must be null or a positive integer >= 1`);
          }
          if (
            policy.overflowPolicy !== undefined
            && policy.overflowPolicy !== null
            && policy.overflowPolicy !== ''
            && normalizeOverflowPolicy(policy.overflowPolicy) === null
          ) {
            errors.push(`routing.agentPolicies.${agentKey}.overflowPolicy must be "spillover" or "serial"`);
          }
        }
      }
    }

    if (r.concurrency !== undefined) {
      if (!isPlainObject(r.concurrency)) {
        errors.push('routing.concurrency must be an object');
      } else {
        if (
          r.concurrency.overflowPolicy !== undefined
          && normalizeOverflowPolicy(r.concurrency.overflowPolicy) === null
        ) {
          errors.push('routing.concurrency.overflowPolicy must be "spillover" or "serial"');
        }
        if (
          r.concurrency.countWaitingAsActive !== undefined
          && typeof r.concurrency.countWaitingAsActive !== 'boolean'
        ) {
          errors.push('routing.concurrency.countWaitingAsActive must be a boolean');
        }
      }
    }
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

        if (row.fallbacks === null && row.fallback === undefined) {
          next.routing.tracks[track].fallbacks = [];
        } else if (row.fallbacks !== undefined || row.fallback !== undefined) {
          const patchErrors = [];
          validateFallbackEntries(row.fallbacks, row.fallback, `routing.tracks.${track}`, {}, patchErrors);
          if (patchErrors.length > 0) throw new Error(patchErrors.join('; '));
          const combined = collectRawFallbackInputs(row.fallbacks, row.fallback);
          next.routing.tracks[track].fallbacks = normalizeFallbackList(combined, {
            primaryHop: {
              agent: next.routing.tracks[track].agent,
              model: next.routing.tracks[track].model,
              effort: next.routing.tracks[track].effort,
            },
          });
        }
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

          if (val.fallbacks === null && val.fallback === undefined) {
            delete merged.fallbacks;
          } else if (val.fallbacks !== undefined || val.fallback !== undefined) {
            const patchErrors = [];
            validateFallbackEntries(val.fallbacks, val.fallback, `routing.agents.${memberKey}`, {}, patchErrors);
            if (patchErrors.length > 0) throw new Error(patchErrors.join('; '));
            const combined = collectRawFallbackInputs(val.fallbacks, val.fallback);
            const primaryHop = merged.agent
              ? { agent: merged.agent, model: merged.model || 'auto', effort: merged.effort || 'auto' }
              : null;
            const norm = normalizeFallbackList(combined, { primaryHop });
            if (norm.length > 0) merged.fallbacks = norm;
            else delete merged.fallbacks;
          }

          if (Object.keys(merged).length === 0) delete next.routing.agents[memberKey];
          else next.routing.agents[memberKey] = merged;
        }
      }
    }

    if (isPlainObject(r.agentPolicies)) {
      for (const [rawAgent, val] of Object.entries(r.agentPolicies)) {
        const agentKey = normalizeOrcaAgent(rawAgent);
        if (!agentKey) {
          throw new Error(`routing.agentPolicies key "${rawAgent}" is not a valid Orca agent id`);
        }
        if (val === null) {
          delete next.routing.agentPolicies[agentKey];
          continue;
        }
        if (!isPlainObject(val)) {
          throw new Error(`routing.agentPolicies.${agentKey} must be an object or null`);
        }
        const merged = {
          fallbacks: Array.isArray(next.routing.agentPolicies[agentKey]?.fallbacks)
            ? [...next.routing.agentPolicies[agentKey].fallbacks]
            : [],
          maxConcurrent: next.routing.agentPolicies[agentKey]?.maxConcurrent ?? null,
          ...(next.routing.agentPolicies[agentKey]?.overflowPolicy
            ? { overflowPolicy: next.routing.agentPolicies[agentKey].overflowPolicy }
            : {}),
        };

        if (val.fallbacks === null && val.fallback === undefined) {
          merged.fallbacks = [];
        } else if (val.fallbacks !== undefined || val.fallback !== undefined) {
          const patchErrors = [];
          validateFallbackEntries(
            val.fallbacks,
            val.fallback,
            `routing.agentPolicies.${agentKey}`,
            { policyAgent: agentKey },
            patchErrors,
          );
          if (patchErrors.length > 0) throw new Error(patchErrors.join('; '));
          const combined = collectRawFallbackInputs(val.fallbacks, val.fallback);
          merged.fallbacks = normalizeFallbackList(combined, { policyAgent: agentKey });
        }

        if (val.maxConcurrent !== undefined) {
          if (!isValidMaxConcurrentInput(val.maxConcurrent)) {
            throw new Error(`routing.agentPolicies.${agentKey}.maxConcurrent must be null or a positive integer >= 1`);
          }
          merged.maxConcurrent = normalizeMaxConcurrent(val.maxConcurrent);
        }

        if (val.overflowPolicy !== undefined) {
          if (val.overflowPolicy === null || val.overflowPolicy === '') {
            delete merged.overflowPolicy;
          } else {
            const normPolicy = normalizeOverflowPolicy(val.overflowPolicy);
            if (!normPolicy) {
              throw new Error(`routing.agentPolicies.${agentKey}.overflowPolicy must be "spillover" or "serial"`);
            }
            merged.overflowPolicy = normPolicy;
          }
        }

        if (merged.fallbacks.length === 0 && merged.maxConcurrent === null && !merged.overflowPolicy) {
          delete next.routing.agentPolicies[agentKey];
        } else {
          next.routing.agentPolicies[agentKey] = merged;
        }
      }
    }

    if (isPlainObject(r.concurrency)) {
      if (r.concurrency.overflowPolicy !== undefined) {
        const normPolicy = normalizeOverflowPolicy(r.concurrency.overflowPolicy);
        if (!normPolicy) {
          throw new Error('routing.concurrency.overflowPolicy must be "spillover" or "serial"');
        }
        next.routing.concurrency.overflowPolicy = normPolicy;
      }
      if (r.concurrency.countWaitingAsActive !== undefined) {
        if (typeof r.concurrency.countWaitingAsActive !== 'boolean') {
          throw new Error('routing.concurrency.countWaitingAsActive must be a boolean');
        }
        next.routing.concurrency.countWaitingAsActive = r.concurrency.countWaitingAsActive;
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
