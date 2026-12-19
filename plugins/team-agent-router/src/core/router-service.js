import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  atomicWriteJson,
  atomicWriteText,
} from './atomic-fs.js';
import {
  buildOrchestrationRecipe,
  buildPlanSpecFile,
  buildRoleBrief,
  buildTaskOrchestrationCommands,
  recommendWriteTools,
  suggestRoleName,
} from './brief-builder.js';
import { listDivisions } from './catalog.js';
import {
  loadConfig,
  mergeConfigPatch,
  saveConfig,
} from './config.js';
import {
  MAX_TASKS_PER_BATCH,
  VALID_WORKSPACE_ISOLATIONS,
  planTaskDag,
} from './dag-planner.js';
import { readMigrationState } from './migration.js';
import {
  createOrcaCatalogCache,
  probeOrcaAgentCatalog,
  resolveOrcaCliCommand,
  suggestDefaultTracksFromCatalog,
} from './orca-catalog.js';
import {
  classifyEnvironmentCapability,
  listRuns as cliListRuns,
  listWorkers as cliListWorkers,
} from './orca-dispatcher.js';
import { createPromptRegistry } from './prompt-registry.js';
import {
  ORCA_AGENT_OPTIONS,
  RESPONSIBILITY_TRACKS,
  TRACK_META,
  evaluateRouteFidelity,
  normalizeWorktreeMode,
  resolveOrcaRoute,
} from './routing.js';
import {
  adoptSkillOwnership,
  inspectSkillProjections,
} from './skill-projection.js';
import { harvestOrcaObservations } from './skillopt/harvester.js';
import {
  adoptProposal,
  checkAllActiveDrifts,
  checkUpstreamDrift,
  rollbackProposal,
} from './skillopt/overlay-manager.js';
import {
  getProposal,
  listProposals,
  stageProposal,
  updateProposalStatus,
} from './skillopt/proposal-store.js';
import {
  lookupSessionIndexEntry,
  pruneSessionIndexEntries,
  upsertSessionIndexEntry,
} from './skillopt/session-index.js';
import {
  appendTarEvent,
  readTarEvents,
} from './tar-log.js';
import {
  createWorkspaceManifestCache,
  normalizeManifestMode,
} from './workspace-manifest.js';

export const PLANS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PLANS_MAX_COUNT = 200;
export const PLAN_DIR_MODE = 0o700;
export const PLAN_FILE_MODE = 0o600;

const LOCAL_HOST_ID = 'local';
const PLAN_ID_EPOCH_RE = /^plan_(\d+)_/;

function resolveRoleLayer(member) {
  const origin = String(member?.origin || 'builtin').toLowerCase();
  if (origin === 'workspace-override' || origin === 'l3') return 'L3';
  if (origin === 'override' || origin === 'global-override' || origin === 'l2') return 'L2';
  if (origin === 'builtin' || origin === 'l0') return 'L0';
  return 'L1';
}

function compactMember(member, config, agentCatalog = null) {
  const route = resolveOrcaRoute({
    member,
    config,
    agentCatalog,
    executionPath: 'worker-start',
  });
  return {
    key: member.key,
    roleKey: member.key,
    slug: member.slug,
    name: member.name,
    division: member.division,
    description: member.description || member.whenToUse || '',
    origin: member.origin || 'builtin',
    layer: resolveRoleLayer(member),
    implementation: Boolean(member.implementation),
    recommendedTrack: route.track,
    recommendedAgent: route.agent,
    recommendedModel: route.model,
    recommendedEffort: route.effort,
    workspaceIsolation: route.workspaceIsolation,
    worktreeMode: route.workspaceIsolation,
    workspaceStrategy: route.workspaceStrategy,
    writeTools: recommendWriteTools(member),
    availabilityWarning: route.availabilityWarning || null,
  };
}

function makeSlugForBranch(roleKey, taskDescription) {
  const base = String(roleKey || 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'agent';
  const suffix = crypto
    .createHash('sha1')
    .update(`${roleKey}:${taskDescription}:${Date.now()}`)
    .digest('hex')
    .slice(0, 5);
  return `tar-${base}-${suffix}`;
}

function sanitizePlanTaskFilename(rawId, fallbackIndex, usedNames) {
  const base = String(rawId || `task-${fallbackIndex + 1}`)
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `task-${fallbackIndex + 1}`;
  let candidate = base;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

async function readJsonOrNull(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Collect plan IDs referenced by `<dataDir>/skillopt/watermark.json` (`referencedPlanIds`)
 * or any active `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` so lazy GC skips them.
 */
export async function collectProtectedPlanIds(dataDir) {
  const protectedIds = new Set();
  if (!dataDir) return protectedIds;

  const watermark = await readJsonOrNull(path.join(dataDir, 'skillopt', 'watermark.json'));
  if (Array.isArray(watermark?.referencedPlanIds)) {
    for (const id of watermark.referencedPlanIds) {
      if (typeof id === 'string' && id.trim()) protectedIds.add(id.trim());
    }
  }

  const originsRoot = path.join(dataDir, 'skillopt', 'origins');
  let runEntries = [];
  try {
    runEntries = await fs.readdir(originsRoot, { withFileTypes: true });
  } catch {
    return protectedIds;
  }

  for (const runEnt of runEntries) {
    if (!runEnt.isDirectory() || runEnt.isSymbolicLink()) continue;
    const runDir = path.join(originsRoot, runEnt.name);
    let propEntries = [];
    try {
      propEntries = await fs.readdir(runDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const propEnt of propEntries) {
      if (!propEnt.isDirectory() || propEnt.isSymbolicLink()) continue;
      const origin = await readJsonOrNull(path.join(runDir, propEnt.name, 'origin.json'));
      if (!origin || origin.active === false) continue;
      for (const field of ['planId', 'sourcePlanId']) {
        if (typeof origin[field] === 'string' && origin[field].trim()) {
          protectedIds.add(origin[field].trim());
        }
      }
      if (Array.isArray(origin.referencedPlanIds)) {
        for (const id of origin.referencedPlanIds) {
          if (typeof id === 'string' && id.trim()) protectedIds.add(id.trim());
        }
      }
    }
  }

  return protectedIds;
}

async function resolvePlanCreatedAtMs(planDir, planId) {
  const planJson = await readJsonOrNull(path.join(planDir, 'plan.json'));
  if (typeof planJson?.createdAt === 'string') {
    const parsed = Date.parse(planJson.createdAt);
    if (Number.isFinite(parsed)) return parsed;
  } else if (typeof planJson?.createdAt === 'number' && Number.isFinite(planJson.createdAt)) {
    return planJson.createdAt;
  }
  const match = PLAN_ID_EPOCH_RE.exec(planId);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  try {
    const st = await fs.lstat(planDir);
    return st.mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Lazy garbage collection for `<dataDir>/plans/` (ADR-0004 §1.2 & §2.3):
 * - Deletes plan directories older than 7 days (`ttlMs`)
 * - Enforces a bounded cap of 200 plan directories (`maxPlans`)
 * - NEVER deletes any plan referenced by `watermark.json.referencedPlanIds` or an active `origin.json`
 */
export async function gcPlansDir(
  dataDir,
  {
    now = Date.now(),
    ttlMs = PLANS_TTL_MS,
    maxPlans = PLANS_MAX_COUNT,
  } = {},
) {
  const plansRoot = path.join(dataDir, 'plans');
  let entries;
  try {
    entries = await fs.readdir(plansRoot, { withFileTypes: true });
  } catch {
    return { scanned: 0, deleted: 0, kept: 0, protectedCount: 0, deletedPlanIds: [] };
  }

  const protectedIds = await collectProtectedPlanIds(dataDir);
  const plans = [];

  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const planId = ent.name;
    const dirPath = path.join(plansRoot, planId);
    const createdAtMs = await resolvePlanCreatedAtMs(dirPath, planId);
    plans.push({
      planId,
      dirPath,
      createdAtMs,
      protected: protectedIds.has(planId),
    });
  }

  const toDelete = new Set();
  const kept = [];

  // Phase 1: 7-day TTL pruning (skipping protected plans)
  for (const plan of plans) {
    if (!plan.protected && Number.isFinite(ttlMs) && ttlMs >= 0 && (now - plan.createdAtMs) > ttlMs) {
      toDelete.add(plan);
    } else {
      kept.push(plan);
    }
  }

  // Phase 2: 200-plan count cap pruning (delete oldest unprotected plans first)
  if (Number.isInteger(maxPlans) && maxPlans >= 0 && kept.length > maxPlans) {
    const excess = kept.length - maxPlans;
    const unprotected = kept
      .filter((p) => !p.protected)
      .sort((a, b) => (a.createdAtMs - b.createdAtMs) || (a.planId < b.planId ? -1 : 1));
    for (let i = 0; i < Math.min(excess, unprotected.length); i += 1) {
      toDelete.add(unprotected[i]);
    }
  }

  const deletedPlanIds = [];
  for (const plan of toDelete) {
    try {
      await fs.rm(plan.dirPath, { recursive: true, force: true });
      deletedPlanIds.push(plan.planId);
    } catch {
      // Fail-open on transient deletion errors
    }
  }

  return {
    scanned: plans.length,
    deleted: deletedPlanIds.length,
    kept: plans.length - deletedPlanIds.length,
    protectedCount: plans.filter((p) => p.protected).length,
    deletedPlanIds,
  };
}

function summarizeV04Events(events = []) {
  const list = Array.isArray(events) ? events : [];
  let planCreatedCount = 0;
  let quickDispatchCount = 0;
  let quickDispatchFailedCount = 0;
  let skilloptEventCount = 0;

  for (const ev of list) {
    if (!ev || typeof ev !== 'object') continue;
    const type = typeof ev.event === 'string' ? ev.event : '';
    if (type === 'plan_created') planCreatedCount += 1;
    else if (type === 'quick_dispatch' || type === 'dispatch') quickDispatchCount += 1;
    else if (type === 'quick_dispatch_failed' || type === 'dispatch_failed') quickDispatchFailedCount += 1;
    else if (type.startsWith('skillopt_')) skilloptEventCount += 1;
  }

  return {
    planCreatedCount,
    quickDispatchCount,
    quickDispatchFailedCount,
    skilloptEventCount,
    recentEvents: list,
  };
}

/**
 * @typedef {Object} RouterHostBridge
 * @property {() => Promise<{ workspaceId?: string | null, projectId?: string | null, hostId?: string | null, kind?: string | null, name?: string, branch?: string | null, path?: string } | null>} [getFocusedWorkspace]
 * @property {() => Promise<unknown[]>} [listAgents]
 * @property {() => Promise<unknown[]>} [listSessions]
 * @property {(options?: object) => Promise<{ ok: boolean, runs: unknown[], error?: string }>} [listRuns]
 * @property {(options?: object) => Promise<{ ok: boolean, workers: unknown[], error?: string }>} [listWorkers]
 * @property {() => Promise<object>} [getSkillProjectionStatus]
 * @property {(options?: object) => Promise<object>} [probeAgentCatalog]
 * @property {() => ('current' | 'new-child' | string)} [getDefaultWorkspaceIsolation]
 * @property {() => ('launch' | 'worktree' | string)} [getDefaultDispatchMode]
 * @property {(request: Record<string, unknown>) => Promise<Record<string, unknown>>} [dispatch]
 */

/**
 * @param {{
 *   pluginRoot?: string,
 *   dataDir?: string,
 *   pluginVersion?: string,
 *   globalSkillsDir?: string,
 *   hostBridge?: RouterHostBridge,
 * }} [options]
 */
export function createRouterService({
  pluginRoot,
  dataDir,
  pluginVersion = '0.4.0',
  globalSkillsDir = '',
  homeDir = '',
  hostBridge = {},
} = {}) {
  if (!pluginRoot) throw new Error('createRouterService requires pluginRoot');
  if (!dataDir) throw new Error('createRouterService requires dataDir');

  const manifestCache = createWorkspaceManifestCache();
  const agentCatalogCache = createOrcaCatalogCache({
    probeFn: typeof hostBridge.probeAgentCatalog === 'function'
      ? hostBridge.probeAgentCatalog
      : probeOrcaAgentCatalog,
  });

  const registry = createPromptRegistry({
    dataDir,
    builtinDir: path.join(pluginRoot, 'prompts', 'default'),
    configProvider: () => loadConfig(dataDir),
  });

  let lastHarvestReport = null;
  let lastDriftSummary = null;
  /** In-memory mirror of persisted session-index.json entries for O(1) hook attribution (never exposed as legacy dispatches[]). */
  let sessionIndexMirror = [];

  async function resolveProbeWorkspacePath() {
    if (typeof hostBridge.getFocusedWorkspace !== 'function') return '';
    const focused = await hostBridge.getFocusedWorkspace().catch(() => null);
    if (!focused?.path || (focused.hostId && focused.hostId !== LOCAL_HOST_ID)) return '';
    return focused.path;
  }

  /** @returns {Promise<import('../protocol').OrcaAgentCatalog>} */
  async function getAgentCatalog({ forceRefresh = false } = {}) {
    try {
      return await agentCatalogCache.getCatalog({
        forceRefresh,
        workspacePath: await resolveProbeWorkspacePath(),
      });
    } catch {
      return { probedAt: Date.now(), source: 'fallback', agents: [] };
    }
  }

  /** @returns {Promise<{ config: import('../protocol').RouterConfigData, agentCatalog: import('../protocol').OrcaAgentCatalog }>} */
  async function loadEffectiveConfig({ forceProbe = false } = {}) {
    let config = await loadConfig(dataDir);
    const agentCatalog = await getAgentCatalog({ forceRefresh: forceProbe });
    if (!config.routing?.autoInitialized && agentCatalog.source === 'orca-cli' && agentCatalog.agents.length > 0) {
      const suggested = suggestDefaultTracksFromCatalog(agentCatalog);
      config = mergeConfigPatch(config, {
        routing: {
          autoInitialized: true,
          defaultAgent: suggested.balanced.agent,
          tracks: suggested,
        },
      });
      await saveConfig(dataDir, config).catch(() => {});
    }
    return { config, agentCatalog };
  }

  async function resolveWorkspaceContext(explicitWorkspace = '') {
    const focused = typeof hostBridge.getFocusedWorkspace === 'function'
      ? await hostBridge.getFocusedWorkspace().catch(() => null)
      : null;
    const explicit = typeof explicitWorkspace === 'string' && explicitWorkspace.trim()
      ? explicitWorkspace.trim()
      : '';
    if (explicit) {
      const matchesFocused = Boolean(focused?.path && path.resolve(focused.path) === path.resolve(explicit));
      return {
        workspacePath: explicit,
        focused,
        hostId: matchesFocused ? (focused?.hostId || null) : null,
        kind: matchesFocused ? (focused?.kind || null) : null,
      };
    }
    return {
      workspacePath: focused?.path || '',
      focused,
      hostId: focused?.hostId || null,
      kind: focused?.kind || null,
    };
  }

  async function resolveWorkspacePath(explicitWorkspace = '') {
    const ctx = await resolveWorkspaceContext(explicitWorkspace);
    return ctx.workspacePath;
  }

  /** @returns {Promise<import('orca').PluginRequests['router.catalogSearch']['output']>} */
  async function catalogSearch(args = {}) {
    const { config, agentCatalog } = await loadEffectiveConfig();
    const wsCtx = await resolveWorkspaceContext(args.workspace);
    const envCap = await classifyEnvironmentCapability({
      hostId: wsCtx.hostId,
      kind: wsCtx.kind,
      workspacePath: wsCtx.workspacePath,
    });
    const localRosterWorkspace = envCap.canScanLocalL3Prompts ? wsCtx.workspacePath : '';
    const roster = await registry.resolveActiveRoster({
      workspace: localRosterWorkspace,
      forceRefresh: Boolean(args.forceReload),
    });
    const divisionsInfo = listDivisions(roster);

    if (args.listDivisions === true) {
      const meta = await registry.getRegistryMeta({ workspace: localRosterWorkspace });
      return {
        ok: true,
        totalMembers: roster.agents.size,
        divisions: divisionsInfo.divisions,
        sources: meta.sources || [],
      };
    }

    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const division = typeof args.division === 'string' ? args.division.trim() : '';
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
    const detail = args.detail === 'full' ? 'full' : 'compact';

    let entries = [];
    if (query) {
      const hitRes = await registry.search({
        query,
        division,
        limit,
        workspace: localRosterWorkspace,
        detail: 'full',
      });
      entries = (hitRes.members || [])
        .map((m) => roster.agents.get(m.key) || m)
        .filter(Boolean);
    } else {
      entries = [...roster.agents.values()]
        .filter((e) => !division || e.division === division)
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .slice(0, limit);
    }

    const members = entries.map((entry) => {
      const base = compactMember(entry, config, agentCatalog);
      if (detail === 'full') {
        return {
          ...base,
          whenToUse: entry.whenToUse || '',
          personaPath: entry.personaPath || null,
        };
      }
      return base;
    });

    return {
      ok: true,
      query,
      division: division || null,
      activeMode: roster.activeMode,
      totalCatalogMembers: roster.agents.size,
      divisions: divisionsInfo.divisions,
      members,
    };
  }

  function findRosterMember(roster, requestedKey) {
    const key = typeof requestedKey === 'string' ? requestedKey.trim() : '';
    if (key) {
      const exact = roster.agents.get(key)
        || [...roster.agents.values()].find((e) => e.key === key || e.slug === key)
        || null;
      if (exact) return { member: exact, selectionSource: 'direct' };
      return { member: null, selectionSource: 'missing' };
    }
    const fallback = roster.agents.get('builtin/implementer')
      || [...roster.agents.values()][0]
      || null;
    return { member: fallback, selectionSource: 'fallback-default' };
  }

  /**
   * Pure Advisor MCP tool `tar_plan_team` (ADR-0004 §1.2, §2.2, §3.2, §4.1):
   * - Single task or batch DAG (`tasks[1..20]`)
   * - Unified `workspaceIsolation: "current" | "new-child"` (no legacy 4 aliases)
   * - Atomic `0600` materialization of `<dataDir>/plans/<planId>/<taskId>.md` + `plan.json` + `tar.ndjson` (`plan_created`)
   * - 7-day TTL / 200-plan cap lazy GC (skipping watermark/active-origin referenced plans)
   * - Q3=B fidelity adjustments & 4-tier `environmentCapability` degradation
   * - NEVER calls `orca orchestration worker-start`
   */
  async function planTeam(args = {}) {
    const isBatch = Array.isArray(args.tasks);
    if (isBatch && (args.tasks.length < 1 || args.tasks.length > MAX_TASKS_PER_BATCH)) {
      return {
        ok: false,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks must contain 1..${MAX_TASKS_PER_BATCH} items`,
      };
    }

    const { config, agentCatalog } = await loadEffectiveConfig();
    const wsCtx = await resolveWorkspaceContext(args.workspace);
    const envCap = await classifyEnvironmentCapability({
      hostId: typeof args.hostId === 'string' && args.hostId.trim() ? args.hostId.trim() : wsCtx.hostId,
      kind: typeof args.workspaceKind === 'string' && args.workspaceKind.trim() ? args.workspaceKind.trim() : wsCtx.kind,
      workspacePath: wsCtx.workspacePath,
      targetServer: typeof args.targetServer === 'string' ? args.targetServer.trim() : '',
    });

    const localRosterWorkspace = envCap.canScanLocalL3Prompts ? wsCtx.workspacePath : '';
    const roster = await registry.resolveActiveRoster({ workspace: localRosterWorkspace });
    const includeInlineBrief = args.includeInlineBrief === true;
    const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
    const cliCommand = resolveOrcaCliCommand();

    const rawTasks = isBatch
      ? args.tasks
      : [{
          id: typeof args.id === 'string' && args.id.trim() ? args.id.trim() : 't1',
          roleKey: args.roleKey,
          taskTitle: args.taskTitle,
          taskDescription: args.taskDescription || '',
          track: args.track,
          agent: args.agent,
          model: args.model,
          effort: args.effort,
          workspaceIsolation: args.workspaceIsolation,
          enableWriteTools: args.enableWriteTools,
          files: args.files,
          constraints: args.constraints,
          acceptanceCriteria: args.acceptanceCriteria,
          dependencyContext: args.dependencyContext,
          manifestMode: args.manifestMode,
          dependsOn: [],
        }];

    const globalFidelityAdjustments = [];
    const globalWarnings = [];
    const prelim = [];

    if (envCap.hostKind === 'paired-server') {
      globalWarnings.push({
        code: 'REMOTE_PAIRED_SERVER_DEGRADED',
        severity: 'info',
        message: `目标为配对服务器（${envCap.serverName || envCap.hostId}）：已禁用 Readonly Workspace Manifest 与本机 L3 扫描，禁止 --worktree current，模型/Effort 可用性在远端未校验（unverified_on_remote）。`,
      });
    } else if (envCap.hostKind === 'ssh') {
      globalWarnings.push({
        code: 'REMOTE_SSH_DEGRADED',
        severity: 'info',
        message: `目标为 SSH 工作区（${envCap.hostId}）：已禁用 Readonly Workspace Manifest 与本机 L3 扫描，禁止生成 new-child/new-top-level worktree，模型/Effort 远端未校验（unverified_on_remote），且本机 agent.tool.after / agent.listSessions 不可观测。`,
      });
    } else if (envCap.hostKind === 'wsl') {
      globalWarnings.push({
        code: 'WSL_HOOK_UNAVAILABLE',
        severity: 'info',
        message: '目标为 WSL 工作区：本机 agent.tool.after Hook 不会在 WSL 中触发，请依赖受监管 worker-read 观测。',
      });
    }

    for (let i = 0; i < rawTasks.length; i += 1) {
      const raw = rawTasks[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, code: 'INVALID_TASKS_BATCH', error: `tasks[${i}] must be an object.` };
      }

      const planTaskId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `t${i + 1}`;
      const requestedRoleKey = typeof raw.roleKey === 'string' ? raw.roleKey.trim() : '';
      const found = findRosterMember(roster, requestedRoleKey);
      if (!found.member) {
        return {
          ok: false,
          code: 'ROLE_NOT_FOUND',
          error: `Role not found in roster: ${requestedRoleKey || '(empty)'}`,
        };
      }
      const member = found.member;

      // Strict unified workspaceIsolation validation (no legacy 4 aliases accepted in tar_plan_team)
      let explicitIsolation = null;
      if (raw.workspaceIsolation !== undefined && raw.workspaceIsolation !== null && raw.workspaceIsolation !== '') {
        const rawIso = String(raw.workspaceIsolation).trim();
        if (envCap.hostKind === 'ssh' && (rawIso === 'new-child' || rawIso === 'new-top-level')) {
          return {
            ok: false,
            code: 'SSH_NEW_WORKTREE_FORBIDDEN',
            error: `Task "${planTaskId}" requested workspaceIsolation="${rawIso}" on SSH target "${envCap.hostId}", which Orca forbids (cannot create new worktrees on SSH). Use "current" or target a paired Orca server.`,
            taskId: planTaskId,
            environmentCapability: envCap,
          };
        }
        if (!VALID_WORKSPACE_ISOLATIONS.includes(rawIso)) {
          return {
            ok: false,
            code: 'INVALID_WORKSPACE_ISOLATION',
            error: `Task "${planTaskId}" has invalid workspaceIsolation "${rawIso}"; expected "current" | "new-child".`,
            taskId: planTaskId,
          };
        }
        explicitIsolation = rawIso;
      }

      const enableWriteTools = recommendWriteTools(member, {
        enableWriteTools: typeof raw.enableWriteTools === 'boolean' ? raw.enableWriteTools : undefined,
      });

      const initialRoute = resolveOrcaRoute({
        member,
        track: raw.track,
        agentOverride: raw.agent,
        modelOverride: raw.model,
        effortOverride: raw.effort,
        workspaceIsolationOverride: explicitIsolation,
        executionPath: 'worker-start',
        taskId: planTaskId,
        config,
        agentCatalog,
      });

      let isolation = explicitIsolation
        || (enableWriteTools ? initialRoute.workspaceIsolation : 'current');

      if (envCap.hostKind === 'paired-server' && isolation === 'current') {
        globalFidelityAdjustments.push({
          taskId: planTaskId,
          field: 'workspaceIsolation',
          requested: 'current',
          effective: 'new-child',
          reason: 'paired_server_forbids_worktree_current',
          actionHint: `配对服务器 --on ${envCap.serverName || envCap.hostId} 禁止 --worktree current，已切换为 --worktree new-child --repo id:<repoId>。`,
        });
        isolation = 'new-child';
      } else if (envCap.hostKind === 'ssh' && isolation === 'new-child') {
        globalFidelityAdjustments.push({
          taskId: planTaskId,
          field: 'workspaceIsolation',
          requested: 'new-child',
          effective: 'current',
          reason: 'ssh_new_worktree_forbidden_downgraded_to_current',
          actionHint: 'SSH 工作区不支持创建 new-child worktree，已自动降级为 current。',
        });
        isolation = 'current';
      }

      prelim.push({
        index: i,
        planTaskId,
        raw,
        member,
        enableWriteTools,
        explicitIsolation,
        isolation,
        initialRoute,
      });
    }

    // DAG validation, Kahn waves & Write Conflict Matrix
    let dag = null;
    if (isBatch) {
      dag = planTaskDag(
        prelim.map((item) => ({
          id: item.planTaskId,
          roleKey: item.member.key,
          dependsOn: Array.isArray(item.raw.dependsOn) ? item.raw.dependsOn : [],
          files: Array.isArray(item.raw.files) ? item.raw.files : [],
          enableWriteTools: item.enableWriteTools,
          workspaceIsolation: item.explicitIsolation || undefined,
          backend: item.initialRoute.agent,
        })),
      );
      if (!dag.ok) return dag;
      if (Array.isArray(dag.warnings)) {
        globalWarnings.push(...dag.warnings);
      }
    }

    // Generate planId & materialize spec files atomically under <dataDir>/plans/<planId>/
    const planId = `plan_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const planDir = path.join(dataDir, 'plans', planId);
    const usedFilenames = new Set();
    const compiledTasks = [];
    const ledgerTasks = [];

    for (const item of prelim) {
      const decision = dag?.decisions?.[item.planTaskId] || null;
      let finalIsolation = item.isolation;
      if (decision && !item.explicitIsolation) {
        if (envCap.hostKind === 'paired-server') {
          finalIsolation = 'new-child';
        } else if (envCap.hostKind === 'ssh') {
          finalIsolation = 'current';
        } else {
          finalIsolation = decision.recommendedIsolation;
        }
      }

      // Re-run fidelity check against the finalized workspaceIsolation (critical for opencode new-child)
      const route = resolveOrcaRoute({
        member: item.member,
        track: item.raw.track,
        agentOverride: item.raw.agent,
        modelOverride: item.raw.model,
        effortOverride: item.raw.effort,
        workspaceIsolationOverride: finalIsolation,
        executionPath: 'worker-start',
        taskId: item.planTaskId,
        config,
        agentCatalog,
      });

      if (Array.isArray(route.fidelityAdjustments) && route.fidelityAdjustments.length > 0) {
        globalFidelityAdjustments.push(...route.fidelityAdjustments);
      }

      if (route.availabilityWarning) {
        globalWarnings.push({
          code: 'AGENT_UNAVAILABLE',
          severity: 'warning',
          taskId: item.planTaskId,
          agent: route.agent,
          message: route.availabilityWarning,
        });
      }

      if (
        (envCap.hostKind === 'paired-server' || envCap.hostKind === 'ssh')
        && (route.effectiveCliModel || route.effectiveCliEffort)
      ) {
        globalWarnings.push({
          code: 'UNVERIFIED_ON_REMOTE',
          severity: 'warning',
          taskId: item.planTaskId,
          agent: route.agent,
          message: `远端环境（${envCap.hostKind}）未实时探测模型/Effort 可用性（unverified_on_remote），执行前请确认远端已配置对应模型。`,
        });
      }

      // Readonly Workspace Manifest (strictly disabled on remote environments!)
      const manifestMode = normalizeManifestMode(item.raw.manifestMode || 'auto');
      let rawManifest = null;
      let manifestSummary;
      if (!envCap.canScanLocalManifest) {
        manifestSummary = {
          injected: false,
          fileCount: 0,
          truncated: false,
          source: null,
          reason: envCap.manifestUnavailableReason || 'remote_environment_unavailable',
        };
      } else {
        const shouldCollect = manifestMode === 'force'
          || (manifestMode === 'auto' && !item.enableWriteTools && Boolean(wsCtx.workspacePath));
        if (shouldCollect && wsCtx.workspacePath) {
          rawManifest = await manifestCache.getOrCollect(wsCtx.workspacePath, {
            files: Array.isArray(item.raw.files) ? item.raw.files : [],
            manifestMode,
          }).catch(() => null);
          manifestSummary = rawManifest
            ? {
                injected: Boolean(rawManifest.injected),
                fileCount: rawManifest.files?.length || 0,
                truncated: Boolean(rawManifest.truncated),
                source: rawManifest.source || null,
                reason: rawManifest.reason || null,
              }
            : {
                injected: false,
                fileCount: 0,
                truncated: false,
                source: 'unavailable',
                reason: 'manifest_collection_failed',
              };
        } else {
          manifestSummary = {
            injected: false,
            fileCount: 0,
            truncated: false,
            source: manifestMode === 'off' ? 'off' : null,
            reason: manifestMode === 'off'
              ? 'manifestMode=off'
              : (item.enableWriteTools ? 'write_task_manifest_skipped' : 'workspace_unavailable'),
          };
        }
      }

      const personaRes = await registry.resolvePersona(item.member.key, {
        workspace: localRosterWorkspace,
      }).catch(() => null);
      const personaMarkdown = personaRes?.personaMarkdown || '';

      const spec = buildPlanSpecFile({
        planId,
        planTaskId: item.planTaskId,
        member: item.member,
        personaMarkdown,
        taskTitle: item.raw.taskTitle || '',
        taskDescription: item.raw.taskDescription || '',
        track: route.track,
        plannedAgent: route.agent,
        plannedModel: route.effectiveCliModel || 'auto',
        plannedEffort: route.effectiveCliEffort || 'auto',
        isolation: finalIsolation,
        writeTools: item.enableWriteTools,
        files: Array.isArray(item.raw.files) ? item.raw.files : [],
        constraints: Array.isArray(item.raw.constraints) ? item.raw.constraints : [],
        acceptanceCriteria: Array.isArray(item.raw.acceptanceCriteria) ? item.raw.acceptanceCriteria : [],
        dependencyContext: typeof item.raw.dependencyContext === 'string' ? item.raw.dependencyContext : '',
        workspaceManifest: rawManifest,
      });

      const safeName = sanitizePlanTaskFilename(item.planTaskId, item.index, usedFilenames);
      const specFilePath = path.join(planDir, `${safeName}.md`);
      await atomicWriteText(specFilePath, spec.markdown, {
        mode: PLAN_FILE_MODE,
        dirMode: PLAN_DIR_MODE,
      });

      const dependsOn = Array.isArray(item.raw.dependsOn)
        ? item.raw.dependsOn.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim())
        : [];

      const orchestrationCommands = buildTaskOrchestrationCommands({
        planTaskId: item.planTaskId,
        taskTitle: spec.taskTitle,
        specFilePath,
        agent: route.agent,
        model: route.effectiveCliModel,
        effort: route.effectiveCliEffort,
        isolation: finalIsolation,
        runId,
        dependsOn,
        environmentCapability: envCap,
        cliCommand,
      });

      const roleLayer = resolveRoleLayer(item.member);
      compiledTasks.push({
        planTaskId: item.planTaskId,
        waveIndex: decision?.waveIndex ?? 0,
        taskTitle: spec.taskTitle,
        role: {
          roleKey: item.member.key,
          name: suggestRoleName(item.member),
          layer: roleLayer,
          personaSha256: spec.personaSha256,
        },
        routing: {
          track: route.track,
          agent: route.agent,
          model: route.effectiveCliModel || 'auto',
          effort: route.effectiveCliEffort || 'auto',
          workspaceIsolation: finalIsolation,
          enableWriteTools: item.enableWriteTools,
        },
        dependsOn,
        workspaceManifest: manifestSummary,
        specFilePath,
        briefSummary: spec.briefSummary,
        ...(includeInlineBrief ? { briefMarkdown: spec.markdown } : {}),
        orchestrationCommands,
      });

      ledgerTasks.push({
        planTaskId: item.planTaskId,
        roleKey: item.member.key,
        roleLayer,
        personaSha256: spec.personaSha256,
        track: route.track,
        plannedAgent: route.agent,
        plannedModel: route.effectiveCliModel || 'auto',
        plannedEffort: route.effectiveCliEffort || 'auto',
        isolation: finalIsolation,
        writeTools: item.enableWriteTools,
        specFilePath,
        specSha256: spec.briefSummary.sha256,
      });
    }

    const mode = isBatch ? 'batch-dag' : 'single';
    const writeConflictMatrix = dag ? dag.writeConflictMatrix : [];
    const waves = dag
      ? dag.waves.map((w) => ({
          waveIndex: w.waveIndex,
          taskIds: w.taskIds,
          parallelCount: w.parallelCount,
          isolatedWriteCount: w.isolatedWriteCount,
        }))
      : [{
          waveIndex: 0,
          taskIds: compiledTasks.map((t) => t.planTaskId),
          parallelCount: compiledTasks.length,
          isolatedWriteCount: compiledTasks.filter((t) => t.routing.enableWriteTools && t.routing.workspaceIsolation === 'new-child').length,
        }];

    const createdAt = new Date().toISOString();
    const planLedger = {
      schemaVersion: 1,
      planId,
      createdAt,
      mode,
      workspacePath: envCap.workspacePath,
      hostKind: envCap.hostKind,
      hostId: envCap.hostId,
      environmentCapability: envCap,
      writeConflictMatrix,
      fidelityAdjustments: globalFidelityAdjustments,
      tasks: ledgerTasks,
    };

    await atomicWriteJson(path.join(planDir, 'plan.json'), planLedger, {
      spaces: 2,
      mode: PLAN_FILE_MODE,
      dirMode: PLAN_DIR_MODE,
    });

    await appendTarEvent(dataDir, {
      event: 'plan_created',
      planId,
      mode,
      hostKind: envCap.hostKind,
      taskCount: ledgerTasks.length,
      conflictCount: writeConflictMatrix.length,
      fidelityAdjustmentCount: globalFidelityAdjustments.length,
      tasks: ledgerTasks.map((t) => ({
        planTaskId: t.planTaskId,
        roleKey: t.roleKey,
        track: t.track,
        personaSha256: t.personaSha256,
        plannedAgent: t.plannedAgent,
        plannedModel: t.plannedModel,
        plannedEffort: t.plannedEffort,
        isolation: t.isolation,
        writeTools: t.writeTools,
      })),
    }).catch(() => {});

    // Lazy 7-day / 200-plan cap garbage collection (non-blocking fail-open)
    await gcPlansDir(dataDir).catch(() => {});

    const objective = isBatch
      ? compiledTasks.map((t) => t.taskTitle).slice(0, 3).join('; ')
      : (compiledTasks[0]?.taskTitle || 'Planned task');

    const orchestrationRecipe = buildOrchestrationRecipe({
      objective,
      mode,
      runId,
      environmentCapability: envCap,
      cliCommand,
    });

    return {
      ok: true,
      planId,
      planDir,
      mode,
      environmentCapability: envCap,
      writeConflictMatrix,
      waves,
      fidelityAdjustments: globalFidelityAdjustments,
      warnings: globalWarnings,
      tasks: compiledTasks,
      orchestrationRecipe,
    };
  }

  /**
   * Panel-only local desktop Quick/Confirm Dispatch (NEVER exposed via MCP `executeTool`).
   * Enforces Q4=B (hard-refuses non-local workspaces) and Q3=B full fidelity (`--surface chat` for `dsh` / `chatEfforts`).
   */
  async function quickDispatch(args = {}) {
    if (args.supervised) {
      return {
        ok: false,
        code: 'SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN',
        uncertain: false,
        error: '受监管 Orchestration Run 禁止由插件代调；请调用 tar_plan_team 并在 Coordinator 中亲自执行 orca orchestration 命令。',
      };
    }

    if (typeof hostBridge.dispatch !== 'function') {
      return {
        ok: false,
        code: 'HOST_DISPATCH_UNAVAILABLE',
        uncertain: false,
        error: 'Orca host dispatch bridge is unavailable in this environment.',
      };
    }

    const { config, agentCatalog } = await loadEffectiveConfig();
    const wsCtx = await resolveWorkspaceContext(args.workspace);
    const envCap = await classifyEnvironmentCapability({
      hostId: typeof args.hostId === 'string' && args.hostId.trim() ? args.hostId.trim() : wsCtx.hostId,
      kind: typeof args.workspaceKind === 'string' && args.workspaceKind.trim() ? args.workspaceKind.trim() : wsCtx.kind,
      workspacePath: wsCtx.workspacePath,
    });

    if (envCap.hostKind !== 'local') {
      return {
        ok: false,
        code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
        uncertain: false,
        environmentCapability: envCap,
        error: `非本机工作区（${envCap.hostKind}: ${envCap.hostId}）硬禁面板 Quick Dispatch（Q4=B），请在本机 Coordinator 使用 tar_plan_team 配合 orca orchestration 编排。`,
      };
    }

    const roster = await registry.resolveActiveRoster({ workspace: wsCtx.workspacePath });
    const requestedRoleKey = typeof args.roleKey === 'string' && args.roleKey.trim()
      ? args.roleKey.trim()
      : (typeof args.agentKey === 'string' ? args.agentKey.trim() : '');
    const found = findRosterMember(roster, requestedRoleKey);
    if (!found.member) {
      return {
        ok: false,
        code: 'ROLE_NOT_FOUND',
        uncertain: false,
        error: `Role not found: ${requestedRoleKey || '(empty)'}`,
      };
    }
    const member = found.member;

    const enableWriteTools = recommendWriteTools(member, {
      enableWriteTools: typeof args.enableWriteTools === 'boolean' ? args.enableWriteTools : undefined,
    });

    const configuredDefaultIsolation = typeof hostBridge.getDefaultWorkspaceIsolation === 'function'
      ? normalizeWorktreeMode(hostBridge.getDefaultWorkspaceIsolation())
      : (typeof hostBridge.getDefaultDispatchMode === 'function'
          ? normalizeWorktreeMode(hostBridge.getDefaultDispatchMode())
          : null);

    const explicitIsolation = normalizeWorktreeMode(args.workspaceIsolation || args.worktreeMode);
    const baseRoute = resolveOrcaRoute({
      member,
      track: args.track,
      agentOverride: args.agent,
      modelOverride: args.model,
      effortOverride: args.effort,
      workspaceIsolationOverride: explicitIsolation,
      executionPath: 'quick-dispatch',
      config,
      agentCatalog,
    });

    const trackIsolates = enableWriteTools && baseRoute.workspaceIsolation === 'new-child';
    const workspaceIsolation = explicitIsolation
      || (trackIsolates ? 'new-child' : null)
      || (enableWriteTools ? configuredDefaultIsolation : null)
      || 'current';

    // Re-evaluate fidelity with finalized isolation (e.g. opencode new-child)
    const route = workspaceIsolation === baseRoute.workspaceIsolation
      ? baseRoute
      : {
          ...baseRoute,
          ...evaluateRouteFidelity({
            agent: baseRoute.agent,
            model: baseRoute.model,
            effort: baseRoute.effort,
            workspaceIsolation,
            executionPath: 'quick-dispatch',
            agentCatalog,
          }),
          workspaceIsolation,
          worktreeMode: workspaceIsolation,
        };

    const manifestMode = normalizeManifestMode(args.manifestMode || 'auto');
    let rawManifest = null;
    if ((manifestMode === 'force' || (manifestMode === 'auto' && !enableWriteTools)) && wsCtx.workspacePath) {
      rawManifest = await manifestCache.getOrCollect(wsCtx.workspacePath, {
        files: Array.isArray(args.files) ? args.files : [],
        manifestMode,
      }).catch(() => null);
    }

    const personaRes = await registry.resolvePersona(member.key, { workspace: wsCtx.workspacePath }).catch(() => null);
    const personaMarkdown = personaRes?.personaMarkdown || '';
    const personaSha256 = crypto
      .createHash('sha256')
      .update(personaMarkdown || `You are acting as ${suggestRoleName(member)} (${member.key}).`, 'utf8')
      .digest('hex');

    const briefPrompt = buildRoleBrief({
      member,
      personaMarkdown,
      taskTitle: args.taskTitle || '',
      taskDescription: args.taskDescription || '',
      writeTools: enableWriteTools,
      files: Array.isArray(args.files) ? args.files : [],
      constraints: Array.isArray(args.constraints) ? args.constraints : [],
      acceptanceCriteria: Array.isArray(args.acceptanceCriteria) ? args.acceptanceCriteria : [],
      dependencyContext: args.dependencyContext || '',
      workspaceManifest: rawManifest,
    });

    const requestedWorkspaceId = typeof args.workspaceId === 'string' ? args.workspaceId.trim() : '';
    const explicitSurface = args.surface === 'chat' || args.surface === 'terminal' ? args.surface : null;
    const effectiveSurface = route.recommendedSurface || explicitSurface || null;

    const dispatchRes = await hostBridge.dispatch({
      mode: workspaceIsolation === 'new-child' ? 'worktree' : 'launch',
      workspaceIsolation,
      worktreeMode: workspaceIsolation,
      supervised: false,
      workspaceId: requestedWorkspaceId,
      workspacePath: wsCtx.workspacePath,
      hostId: wsCtx.hostId,
      workspaceKind: wsCtx.kind,
      agent: route.agent,
      model: route.effectiveCliModel || 'auto',
      effort: route.effectiveCliEffort || 'auto',
      surface: effectiveSurface,
      effortSurface: route.effortSurface,
      focus: args.focus !== false,
      prompt: briefPrompt,
      branchName: makeSlugForBranch(member.key, args.taskDescription || ''),
      roleKey: member.key,
      memberKey: member.key,
      role: suggestRoleName(member),
      enableWriteTools,
    });

    const quickDispatchId = `qd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const record = {
      id: quickDispatchId,
      quickDispatchId,
      origin: 'quick_dispatch',
      dispatchedAt: Date.now(),
      roleKey: member.key,
      memberKey: member.key,
      memberName: member.name,
      personaSha256,
      track: route.track,
      agent: route.agent,
      model: route.effectiveCliModel || 'auto',
      effort: route.effectiveCliEffort || 'auto',
      surface: dispatchRes.surface || effectiveSurface || dispatchRes.surfaceKind || null,
      mode: dispatchRes.mode || (workspaceIsolation === 'new-child' ? 'worktree' : 'launch'),
      workspaceIsolation,
      workspaceId: dispatchRes.workspaceId || requestedWorkspaceId || null,
      workspacePath: dispatchRes.workspacePath || wsCtx.workspacePath || null,
      terminalId: dispatchRes.terminalId || null,
      taskSummary: String(args.taskDescription || '').trim().slice(0, 140),
      status: dispatchRes.ok ? 'launched' : (dispatchRes.uncertain ? 'uncertain' : 'failed'),
      dispatchId: dispatchRes.dispatchId || null,
      surfaceKind: dispatchRes.surfaceKind || null,
      sessionHandle: dispatchRes.sessionHandle || null,
      promptDelivered: typeof dispatchRes.promptDelivered === 'boolean' ? dispatchRes.promptDelivered : null,
      promptWarning: dispatchRes.promptWarning || null,
      focusHint: dispatchRes.focusHint || null,
      readOnlyEnforced: enableWriteTools ? null : false,
      remoteHost: null,
      ...(dispatchRes.uncertain ? { uncertain: true } : {}),
    };

    const eventBase = {
      origin: 'quick_dispatch',
      quickDispatchId,
      dispatchId: quickDispatchId,
      roleKey: member.key,
      memberKey: member.key,
      personaSha256,
      track: route.track,
      agent: route.agent,
      model: record.model,
      effort: record.effort,
      surface: record.surface,
      mode: record.mode,
      terminalId: record.terminalId,
      workspaceId: record.workspaceId,
      taskSummary: record.taskSummary,
      ...(record.sessionHandle ? { sessionHandle: record.sessionHandle, sessionId: record.sessionHandle } : {}),
    };

    if (!dispatchRes.ok) {
      await appendTarEvent(dataDir, {
        event: 'quick_dispatch_failed',
        ...eventBase,
        code: dispatchRes.code || 'DISPATCH_FAILED',
        reason: String(dispatchRes.error || 'Orca Quick Dispatch failed.'),
        uncertain: Boolean(dispatchRes.uncertain),
      }).catch(() => {});
      return {
        ok: false,
        code: dispatchRes.code || 'DISPATCH_FAILED',
        error: dispatchRes.error || 'Orca Quick Dispatch failed.',
        uncertain: Boolean(dispatchRes.uncertain),
        fidelityAdjustments: route.fidelityAdjustments,
        dispatch: record,
      };
    }

    await appendTarEvent(dataDir, { event: 'quick_dispatch', ...eventBase }).catch(() => {});
    const indexPatch = {
      id: record.id,
      origin: 'quick_dispatch',
      keys: {
        quickDispatchId: record.id,
        dispatchId: record.dispatchId || '',
        terminalId: record.terminalId || '',
        sessionId: record.sessionHandle || '',
      },
      roleKey: record.memberKey,
      track: record.track,
      agent: record.agent,
      model: record.model,
      effort: record.effort,
      surface: record.surfaceKind || '',
      workspaceId: record.workspaceId || '',
      workspacePath: record.workspacePath || '',
      lastState: record.status,
      startedAtMs: record.dispatchedAt,
      updatedAtMs: record.dispatchedAt,
    };
    const mergedEntry = await upsertSessionIndexEntry(dataDir, indexPatch).catch(() => null);
    if (mergedEntry) {
      sessionIndexMirror = pruneSessionIndexEntries([
        mergedEntry,
        ...sessionIndexMirror.filter((e) => e.id !== mergedEntry.id),
      ]);
    }

    return {
      ok: true,
      dispatch: record,
      fidelityAdjustments: route.fidelityAdjustments,
      resolved: {
        member: compactMember(member, config, agentCatalog),
        route,
        workspaceManifest: rawManifest
          ? {
              injected: Boolean(rawManifest.injected),
              fileCount: rawManifest.files?.length || 0,
              truncated: Boolean(rawManifest.truncated),
              source: rawManifest.source || null,
              reason: rawManifest.reason || null,
            }
          : null,
      },
    };
  }

  /**
   * Look up the newest persisted quick-dispatch session-index entry for O(1) observe-only hook attribution.
   * @param {{ terminalId?: string | null, sessionId?: string | null, paneKey?: string | null, workspaceId?: string | null, workspacePath?: string | null }} [criteria]
   */
  function findTrackedDispatch({ terminalId = '', sessionId = '', paneKey = '', workspaceId = '', workspacePath = '' } = {}) {
    const entry = lookupSessionIndexEntry(sessionIndexMirror, {
      terminalId: terminalId || '',
      sessionId: sessionId || '',
      paneKey: paneKey || '',
      workspaceId: workspaceId || '',
      workspacePath: workspacePath || '',
    });
    if (!entry) return null;
    return {
      id: entry.id,
      memberKey: entry.roleKey || '',
      track: entry.track || '',
      agent: entry.agent || '',
      model: entry.model || '',
      effort: entry.effort || '',
      terminalId: entry.keys?.terminalId || null,
      sessionId: entry.keys?.sessionId || null,
      workspaceId: entry.workspaceId || null,
      workspacePath: entry.workspacePath || null,
      liveState: entry.lastState || '',
      outcome: entry.outcome || null,
    };
  }

  /**
   * Update a tracked session-index entry when Orca reports a status/outcome transition.
   * @param {string} id
   * @param {{ state?: string, outcome?: string | null, sessionId?: string | null, paneKey?: string | null }} [patch]
   */
  function updateTrackedDispatch(id, { state = '', outcome = '', sessionId = '', paneKey = '' } = {}) {
    const entry = sessionIndexMirror.find((e) => e.id === id);
    if (!entry) return null;
    const updated = {
      ...entry,
      keys: {
        ...entry.keys,
        ...(sessionId ? { sessionId } : {}),
        ...(paneKey ? { paneKey } : {}),
      },
      lastState: state || entry.lastState || '',
      outcome: outcome || entry.outcome || null,
      updatedAtMs: Date.now(),
    };
    sessionIndexMirror = pruneSessionIndexEntries([
      updated,
      ...sessionIndexMirror.filter((e) => e.id !== id),
    ]);
    void upsertSessionIndexEntry(dataDir, updated).catch(() => {});
    return updated;
  }
  /** @returns {Promise<import('orca').PluginRequests['router.promptManage']['output']>} */
  async function promptManage(args = {}) {
    const action = String(args.action || 'list').trim().toLowerCase();
    const workspace = await resolveWorkspacePath(args.workspace);

    if (action === 'list' || action === 'list_sources') {
      const meta = await registry.getRegistryMeta({ workspace });
      const roster = await registry.resolveActiveRoster({ workspace });
      return {
        ok: true,
        sources: meta.sources || [],
        totalMembers: roster.agents.size,
        divisions: listDivisions(roster).divisions,
      };
    }

    if (action === 'reload') {
      const roster = await registry.resolveActiveRoster({ workspace, forceRefresh: true });
      return {
        ok: true,
        reloaded: true,
        totalMembers: roster.agents.size,
        divisions: listDivisions(roster).divisions,
      };
    }

    if (action === 'read_persona') {
      const key = String(args.roleKey || args.key || args.agentKey || '').trim();
      if (!key) return { ok: false, error: 'roleKey is required' };
      const res = await registry.resolvePersona(key, { workspace });
      if (!res) return { ok: false, error: `Role not found: ${key}` };
      const { config, agentCatalog } = await loadEffectiveConfig();
      return {
        ok: true,
        member: compactMember(res.member, config, agentCatalog),
        personaMarkdown: res.personaMarkdown,
      };
    }

    if (action === 'preview' || action === 'import') {
      const sourcePath = String(args.path || '').trim();
      if (!sourcePath) return { ok: false, error: 'path is required' };
      return registry.manageSource({
        action,
        path: sourcePath,
        mode: args.mode === 'snapshot' ? 'snapshot' : 'link',
        namespace: typeof args.namespace === 'string' && args.namespace.trim() ? args.namespace.trim() : undefined,
        label: typeof args.label === 'string' && args.label.trim() ? args.label.trim() : undefined,
        workspace,
      });
    }

    if (action === 'toggle' || action === 'enable' || action === 'disable') {
      const sourceId = String(args.sourceId || '').trim();
      if (!sourceId) return { ok: false, error: 'sourceId is required' };
      const enabled = action === 'enable' ? true : (action === 'disable' ? false : args.enabled);
      return registry.manageSource({
        action: 'toggle',
        sourceId,
        enabled,
        workspace,
      });
    }

    if (action === 'remove') {
      const sourceId = String(args.sourceId || '').trim();
      if (!sourceId) return { ok: false, error: 'sourceId is required' };
      return registry.manageSource({
        action: 'remove',
        sourceId,
        workspace,
      });
    }

    if (action === 'export_override') {
      const agent = String(args.roleKey || args.key || args.agentKey || args.agent || '').trim();
      if (!agent) return { ok: false, error: 'roleKey is required' };
      return registry.manageSource({
        action: 'export_override',
        agent,
        content: typeof args.content === 'string' ? args.content : undefined,
        workspace,
      });
    }

    return { ok: false, error: `Unsupported promptManage action: ${action}` };
  }

  async function configAction(args = {}) {
    const action = String(args.action || 'get').trim().toLowerCase();

    if (action === 'discover') {
      const agentCatalog = await getAgentCatalog({ forceRefresh: true });
      const recommendedTracks = suggestDefaultTracksFromCatalog(agentCatalog);
      return {
        ok: true,
        agentCatalog,
        recommendedTracks,
      };
    }

    if (action === 'auto_recommend') {
      const agentCatalog = await getAgentCatalog({ forceRefresh: Boolean(args.forceRefresh) });
      const suggested = suggestDefaultTracksFromCatalog(agentCatalog);
      const current = await loadConfig(dataDir);
      const next = mergeConfigPatch(current, {
        routing: {
          autoInitialized: true,
          defaultAgent: suggested.balanced.agent,
          tracks: suggested,
        },
      });
      await saveConfig(dataDir, next);
      await appendTarEvent(dataDir, { event: 'config_auto_recommend' }).catch(() => {});
      return { ok: true, config: next, agentCatalog };
    }

    if (action === 'set') {
      const current = await loadConfig(dataDir);
      const patch = args.patch && typeof args.patch === 'object' ? args.patch : {};
      let next;
      try {
        next = mergeConfigPatch(current, patch);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      await saveConfig(dataDir, next);
      await appendTarEvent(dataDir, { event: 'config_update' }).catch(() => {});
      return { ok: true, config: next };
    }

    const { config, agentCatalog } = await loadEffectiveConfig({ forceProbe: Boolean(args.forceRefresh) });
    return {
      ok: true,
      config,
      agentCatalog,
      meta: {
        tracks: RESPONSIBILITY_TRACKS,
        trackMeta: TRACK_META,
        orcaAgents: ORCA_AGENT_OPTIONS,
      },
    };
  }

  /**
   * MCP `tar_skillopt` handler (read-only + stage/reject ONLY; adopt/rollback are Panel-only!).
   * Includes read-only `check_drift` folded in from removed `tar_skillopt_apply`.
   */
  async function skilloptAction(args = {}) {
    const action = String(args.action || 'list').trim().toLowerCase();

    if (action === 'adopt' || action === 'rollback') {
      return {
        ok: false,
        code: 'PANEL_ONLY_OPERATION',
        error: `tar_skillopt 禁止执行 ${action}；所有 SkillOpt 采纳落盘与无损回滚仅限在 Team Agent Router 面板由人工触发。`,
      };
    }

    if (action === 'harvest') {
      const [{ config, agentCatalog }, workspacePath, orcaSessions] = await Promise.all([
        loadEffectiveConfig().catch(() => ({ config: null, agentCatalog: null })),
        resolveWorkspacePath(args.workspace).catch(() => ''),
        typeof hostBridge.listSessions === 'function'
          ? hostBridge.listSessions().catch(() => [])
          : Promise.resolve([]),
      ]);
      const report = await harvestOrcaObservations({
        dataDir,
        orcaSessions,
        windowDays: args.windowDays ?? 7,
        minTriggers: args.minTriggers ?? 3,
        maxTargets: args.maxTargets ?? 2,
        maxDispatches: args.maxDispatches ?? 20,
        routingTracks: config?.routing?.tracks || null,
        agentCatalog: agentCatalog || null,
        workspaceDirs: workspacePath ? [workspacePath] : [],
        cliRunner: typeof args.cliRunner === 'function' ? args.cliRunner : null,
        disableOrcaCli: Boolean(args.disableOrcaCli),
        includeFreeSessions: Boolean(args.includeFreeSessions),
      });
      lastHarvestReport = report;
      lastDriftSummary = await checkAllActiveDrifts({ dataDir, pluginRoot }).catch(() => null);
      await appendTarEvent(dataDir, {
        event: 'skillopt_harvest',
        status: report.status,
        regressions: report.diagnostics.regressionAlerts.length,
        mismatches: report.diagnostics.modelMismatchSuggestions.length,
        defects: report.diagnostics.selectedTargets.length,
      }).catch(() => {});
      return report;
    }

    if (action === 'check_drift') {
      if (args.proposalId || args.targetPath || args.sourcePath) {
        const got = args.proposalId
          ? await getProposal({ dataDir, runId: args.runId || '', proposalId: args.proposalId })
          : null;
        const drift = await checkUpstreamDrift({
          dataDir,
          proposal: got?.proposal || null,
          targetPath: args.targetPath || '',
          sourcePath: args.sourcePath || '',
          pluginRoot,
        });
        return { ok: true, ...drift };
      }
      const summary = await checkAllActiveDrifts({ dataDir, pluginRoot });
      lastDriftSummary = summary;
      return summary;
    }

    if (action === 'list' || action === 'list_proposals') {
      return listProposals({
        dataDir,
        runId: typeof args.runId === 'string' ? args.runId : '',
        status: typeof args.status === 'string' ? args.status : '',
      });
    }

    if (action === 'get' || action === 'get_proposal') {
      return getProposal({
        dataDir,
        runId: typeof args.runId === 'string' ? args.runId : '',
        proposalId: typeof args.proposalId === 'string' ? args.proposalId : '',
      });
    }

    if (action === 'stage_proposal') {
      const res = await stageProposal({
        dataDir,
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        targetType: args.targetType,
        assetClass: args.assetClass || '',
        targetName: args.targetName || '',
        memberKey: args.memberKey || '',
        baseContent: args.baseContent || '',
        candidateContent: args.candidateContent || '',
        regressionEvidence: args.regressionEvidence ?? null,
        evalJudge: args.evalJudge ?? null,
        availableSuccessCount: args.availableSuccessCount,
        proposalKind: args.proposalKind || 'refinement',
        sourcePath: args.sourcePath || '',
        notes: args.notes || '',
        reservedSkillNames: args.reservedSkillNames ?? null,
        skipDynamicReserved: Boolean(args.skipDynamicReserved),
      });
      if (res.ok) {
        await appendTarEvent(dataDir, {
          event: 'skillopt_stage',
          proposalId: res.proposalId,
          runId: res.runId,
          targetType: args.targetType,
        }).catch(() => {});
      }
      return res;
    }

    if (action === 'reject' || action === 'reject_proposal') {
      const res = await updateProposalStatus({
        dataDir,
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        status: 'rejected',
        details: { rejectionReason: typeof args.reason === 'string' ? args.reason : '' },
      });
      if (res.ok) {
        await appendTarEvent(dataDir, {
          event: 'skillopt_reject',
          proposalId: args.proposalId,
        }).catch(() => {});
      }
      return res;
    }

    return { ok: false, error: `Unsupported skillopt action: ${action}` };
  }

  /**
   * Panel-only SkillOpt write handler (NEVER exposed via MCP `executeTool`).
   */
  async function skilloptApplyAction(args = {}) {
    const action = String(args.action || '').trim().toLowerCase();
    const workspace = await resolveWorkspacePath(args.workspace);
    const focused = typeof hostBridge.getFocusedWorkspace === 'function'
      ? await hostBridge.getFocusedWorkspace().catch(() => null)
      : null;
    const isRemote = Boolean(focused?.hostId && focused.hostId !== LOCAL_HOST_ID);

    if (action === 'adopt') {
      const res = await adoptProposal({
        dataDir,
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        scope: args.scope || '',
        workspace,
        globalSkillsDir,
        homeDir,
        pluginRoot,
        pluginVersion,
        isRemote,
        skipProjection: Boolean(args.skipProjection) || process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
        installedAgents: args.installedAgents,
      });
      if (res.ok) {
        await registry.resolveActiveRoster({ workspace, forceRefresh: true }).catch(() => {});
        lastDriftSummary = await checkAllActiveDrifts({ dataDir, pluginRoot }).catch(() => null);
        await appendTarEvent(dataDir, {
          event: 'skillopt_adopt',
          proposalId: args.proposalId,
          runId: args.runId || '',
          mode: res.mode || null,
          ownershipCategory: res.ownershipCategory || null,
        }).catch(() => {});
      }
      return res;
    }

    if (action === 'rollback') {
      const res = await rollbackProposal({
        dataDir,
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        homeDir,
        pluginRoot,
        force: Boolean(args.force),
        skipProjection: Boolean(args.skipProjection) || process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
        installedAgents: args.installedAgents,
      });
      if (res.ok) {
        await registry.resolveActiveRoster({ workspace, forceRefresh: true }).catch(() => {});
        if (lastHarvestReport?.diagnostics?.regressionAlerts) {
          lastHarvestReport.diagnostics.regressionAlerts = lastHarvestReport.diagnostics.regressionAlerts
            .filter((a) => a.proposalId !== args.proposalId);
        }
        lastDriftSummary = await checkAllActiveDrifts({ dataDir, pluginRoot }).catch(() => null);
        await appendTarEvent(dataDir, {
          event: 'skillopt_rollback',
          proposalId: args.proposalId,
          runId: args.runId || '',
        }).catch(() => {});
      }
      return res;
    }

    if (action === 'reject' || action === 'reject_proposal') {
      return skilloptAction({
        action: 'reject_proposal',
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        reason: args.reason || '',
      });
    }

    if (action === 'adoptownership' || action === 'adopt_ownership') {
      const skillName = String(args.skillName || args.targetName || '').trim();
      if (!skillName) {
        return { ok: false, code: 'SKILL_NAME_REQUIRED', error: 'skillName is required for adoptOwnership' };
      }
      try {
        const res = await adoptSkillOwnership(skillName, {
          homeDir: homeDir || undefined,
          canonicalRoot: globalSkillsDir || undefined,
          pluginVersion,
          installedAgents: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1' ? ['dsh'] : args.installedAgents,
          skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
        });
        return { ok: true, ...res };
      } catch (err) {
        return {
          ok: false,
          code: err?.code || 'ADOPT_OWNERSHIP_FAILED',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (action === 'check_drift') {
      return skilloptAction({
        action: 'check_drift',
        runId: args.runId || '',
        proposalId: args.proposalId || '',
        targetPath: args.targetPath || '',
        sourcePath: args.sourcePath || '',
      });
    }

    return { ok: false, error: `Unsupported skilloptApply action: ${action} (expected adopt | rollback | reject | adoptOwnership | check_drift)` };
  }

  async function getAttentionSnapshot() {
    const proposalList = await listProposals({ dataDir }).catch(() => ({ proposals: [] }));
    const proposals = Array.isArray(proposalList?.proposals) ? proposalList.proposals : [];
    const stagedProposals = proposals.filter((p) => p.status === 'staged');
    const regressions = Array.isArray(lastHarvestReport?.diagnostics?.regressionAlerts)
      ? lastHarvestReport.diagnostics.regressionAlerts
      : [];
    const driftCount = Number(lastDriftSummary?.driftCount ?? 0);

    return {
      regressionCount: regressions.length,
      stagedProposalCount: stagedProposals.length,
      driftCount,
      activeRegressionKeys: regressions.map((r) => (
        `regression:${r.runId || 'unknown'}/${r.proposalId || r.targetKey}:${r.model || 'any'}`
      )),
      stagedProposalIds: stagedProposals.map((p) => `${p.runId}/${p.proposalId}`),
      lastHarvestAt: lastHarvestReport?.watermark?.lastRunAt || null,
      coverageReport: lastHarvestReport?.coverageReport || null,
    };
  }

  /**
   * Read-only `tar_status` snapshot backed by Orca native `run-list`/`worker-list`/`agents.list`,
   * Role Roster counts, Skill Projection readiness, and SkillOpt snapshot (no in-memory `dispatches[]`,
   * no deprecated Antigravity counters).
   */
  async function status(args = {}) {
    const { config, agentCatalog } = await loadEffectiveConfig();
    const wsCtx = await resolveWorkspaceContext(args.workspace);
    const envCap = await classifyEnvironmentCapability({
      hostId: wsCtx.hostId,
      kind: wsCtx.kind,
      workspacePath: wsCtx.workspacePath,
    });
    const localRosterWorkspace = envCap.canScanLocalL3Prompts ? wsCtx.workspacePath : '';

    const canQueryLocalOrcaCli = process.env.ORCA_TAR_DISABLE_CLI_PROBE !== '1'
      && process.env.ORCA_TAR_DISABLE_CLI_DISPATCH !== '1'
      && envCap.hostKind === 'local';

    const fetchRuns = async () => {
      if (typeof hostBridge.listRuns === 'function') {
        return hostBridge.listRuns({ workspacePath: wsCtx.workspacePath }).catch((err) => ({
          ok: false,
          runs: [],
          error: err instanceof Error ? err.message : String(err),
        }));
      }
      if (!canQueryLocalOrcaCli) return { ok: true, runs: [], source: 'skipped' };
      return cliListRuns({ workspacePath: wsCtx.workspacePath }).catch((err) => ({
        ok: false,
        runs: [],
        error: err instanceof Error ? err.message : String(err),
      }));
    };

    const fetchWorkers = async () => {
      if (typeof hostBridge.listWorkers === 'function') {
        return hostBridge.listWorkers({ workspacePath: wsCtx.workspacePath }).catch((err) => ({
          ok: false,
          workers: [],
          error: err instanceof Error ? err.message : String(err),
        }));
      }
      if (!canQueryLocalOrcaCli) return { ok: true, workers: [], source: 'skipped' };
      return cliListWorkers({ workspacePath: wsCtx.workspacePath }).catch((err) => ({
        ok: false,
        workers: [],
        error: err instanceof Error ? err.message : String(err),
      }));
    };

    const fetchSkillProjection = async () => {
      try {
        const raw = typeof hostBridge.getSkillProjectionStatus === 'function'
          ? await hostBridge.getSkillProjectionStatus()
          : await inspectSkillProjections({
              pluginSkillsDir: path.join(pluginRoot, 'skills'),
              ...(process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1'
                ? {
                    skipDynamicReservedLookup: true,
                    installedAgents: (agentCatalog?.agents || []).map((a) => a.id),
                  }
                : {}),
            });
        return {
          status: raw?.status || 'ready',
          readyCount: Number(raw?.readyCount ?? 0),
          totalBundledCount: Number(raw?.totalBundledCount ?? 0),
          issueCount: Number(raw?.issueCount ?? 0),
          installedAgents: Array.isArray(raw?.installedAgents) ? raw.installedAgents : [],
          retiredSkillCount: Array.isArray(raw?.retiredSkills) ? raw.retiredSkills.length : 0,
          dshShadowedCount: Array.isArray(raw?.dshShadowedSkills) ? raw.dshShadowedSkills.length : 0,
        };
      } catch {
        return {
          status: 'unavailable',
          readyCount: 0,
          totalBundledCount: 0,
          issueCount: 0,
          installedAgents: [],
          retiredSkillCount: 0,
          dshShadowedCount: 0,
        };
      }
    };

    const [
      roster,
      migrationState,
      events,
      liveAgents,
      proposalList,
      runsRes,
      workersRes,
      skillProjection,
    ] = await Promise.all([
      registry.resolveActiveRoster({ workspace: localRosterWorkspace }),
      readMigrationState(dataDir).catch(() => null),
      readTarEvents(dataDir, { limit: 40 }).catch(() => []),
      typeof hostBridge.listAgents === 'function' ? hostBridge.listAgents().catch(() => []) : Promise.resolve([]),
      listProposals({ dataDir }).catch(() => ({ proposals: [] })),
      fetchRuns(),
      fetchWorkers(),
      fetchSkillProjection(),
    ]);

    const proposals = proposalList.proposals || [];
    const stats = summarizeV04Events(events);

    const effectiveIsolation = (typeof hostBridge.getDefaultWorkspaceIsolation === 'function'
      ? normalizeWorktreeMode(hostBridge.getDefaultWorkspaceIsolation())
      : null)
      || config.defaultWorkspaceIsolation
      || 'current';

    const runs = Array.isArray(runsRes?.runs) ? runsRes.runs : [];
    const workers = Array.isArray(workersRes?.workers) ? workersRes.workers : [];

    return {
      ok: true,
      pluginVersion,
      dataDir,
      focusedWorkspace: wsCtx.focused,
      environmentCapability: envCap,
      defaultWorkspaceIsolation: effectiveIsolation,
      migrationState,
      catalogSummary: {
        totalMembers: roster.agents.size,
        divisions: listDivisions(roster).divisions,
        sourceCount: config.prompts?.sources?.length || 0,
      },
      skillProjection,
      orchestration: {
        runsOk: runsRes?.ok !== false,
        workersOk: workersRes?.ok !== false,
        runCount: runs.length,
        workerCount: workers.length,
        runs,
        workers,
      },
      routing: config.routing,
      agentCatalog,
      manifestCacheSize: manifestCache.size,
      recentStats: stats,
      liveAgents,
      skilloptSummary: {
        stagedCount: proposals.filter((p) => p.status === 'staged').length,
        adoptedCount: proposals.filter((p) => p.status === 'adopted').length,
        totalProposals: proposals.length,
        driftCount: Number(lastDriftSummary?.driftCount ?? 0),
        drifts: Array.isArray(lastDriftSummary?.drifts) ? lastDriftSummary.drifts : [],
        regressionAlerts: lastHarvestReport?.diagnostics?.regressionAlerts || [],
        modelMismatchSuggestions: lastHarvestReport?.diagnostics?.modelMismatchSuggestions || [],
        selectedTargets: lastHarvestReport?.diagnostics?.selectedTargets || [],
        lastHarvestAt: lastHarvestReport?.watermark?.lastRunAt || null,
        coverageReport: lastHarvestReport?.coverageReport || null,
      },
    };
  }

  /**
   * MCP IPC tool router — strictly limited to the 6 v0.4.0 MCP tools.
   * `tar_dispatch`, `tar_session_mode`, `tar_skillopt_apply`, and `tar_resolve_member` are removed.
   */
  async function executeTool(toolName, args = {}) {
    switch (toolName) {
      case 'tar_catalog_search':
        return catalogSearch(args);
      case 'tar_plan_team':
        return planTeam(args);
      case 'tar_prompt_manage':
        return promptManage(args);
      case 'tar_config':
        return configAction(args);
      case 'tar_status':
        return status(args);
      case 'tar_skillopt':
        return skilloptAction(args);
      default:
        return { ok: false, code: 'UNKNOWN_TOOL', error: `Unknown tool: ${toolName}` };
    }
  }

  return {
    dataDir,
    pluginRoot,
    registry,
    getAgentCatalog,
    loadEffectiveConfig,
    catalogSearch,
    planTeam,
    quickDispatch,
    dispatchMember: quickDispatch,
    promptManage,
    configAction,
    skilloptAction,
    skilloptApplyAction,
    status,
    executeTool,
    gcPlans: (opts) => gcPlansDir(dataDir, opts),
    findTrackedDispatch,
    updateTrackedDispatch,
    getAttentionSnapshot,
    getRegressionCount: () => lastHarvestReport?.diagnostics?.regressionAlerts?.length || 0,
    recordToolEvent: (/** @type {Record<string, unknown>} */ payload) => appendTarEvent(dataDir, payload).catch(() => {}),
  };
}
