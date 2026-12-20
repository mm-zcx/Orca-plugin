import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  atomicWriteJson,
  atomicWriteText,
} from './atomic-fs.js';
import {
  buildFallbackCandidateRecipes,
  buildOrchestrationRecipe,
  buildPlanSpecFile,
  buildRoleBrief,
  buildTaskOrchestrationCommands,
  recommendWriteTools,
  suggestRoleName,
} from './brief-builder.js';
import { listDivisions } from './catalog.js';
import {
  buildConcurrencyReport,
  createConcurrencyTracker,
  selectHopForSingleTask,
} from './concurrency-tracker.js';
import {
  loadConfig,
  mergeConfigPatch,
  saveConfig,
} from './config.js';
import {
  checkHopCooldownFromSnapshot,
  createCooldownStore,
} from './cooldown-store.js';
import {
  MAX_TASKS_PER_BATCH,
  VALID_WORKSPACE_ISOLATIONS,
  applyConcurrencyFailoverToDag,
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
  classifyPathBPreLaunchFailure,
  listRuns as cliListRuns,
  listWorkers as cliListWorkers,
} from './orca-dispatcher.js';
import { createPromptRegistry } from './prompt-registry.js';
import {
  ORCA_AGENT_OPTIONS,
  RESPONSIBILITY_TRACKS,
  TRACK_META,
  compileFallbackChain,
  normalizeWorktreeMode,
  resolveOrcaRoute,
} from './routing.js';
import {
  inspectSkillProjections,
} from './skill-projection.js';
import {
  appendTarEvent,
  readTarEvents,
  summarizeTarStats,
} from './tar-log.js';
import {
  createWorkspaceManifestCache,
  normalizeManifestMode,
} from './workspace-manifest.js';

export const PLANS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PLANS_MAX_COUNT = 200;
export const PLAN_DIR_MODE = 0o700;
export const PLAN_FILE_MODE = 0o600;
const MAX_TRACKED_QUICK_DISPATCHES = 64;

const LOCAL_HOST_ID = 'local';
const PLAN_ID_EPOCH_RE = /^plan_(\d+)_/;

function compactCooldownEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    key: entry.key,
    scope: entry.scope,
    agent: entry.agent,
    model: entry.model ?? null,
    reasonKind: entry.reasonKind,
    source: entry.source,
    expiresAt: entry.expiresAt ?? null,
    remainingMs: entry.remainingMs ?? null,
    consecutiveHits: entry.consecutiveHits ?? 1,
    resetsAtSource: entry.resetsAtSource ?? null,
    message: entry.message || '',
  };
}

function buildAvailableAgentsHealth(agentCatalog, cooldownSnap, concurrencyReport, currentNow = Date.now()) {
  const agents = Array.isArray(agentCatalog?.agents) ? agentCatalog.agents : [];
  const entries = Array.isArray(cooldownSnap?.entries) ? cooldownSnap.entries : [];
  const byAgent = concurrencyReport?.byAgent && typeof concurrencyReport.byAgent === 'object'
    ? concurrencyReport.byAgent
    : {};
  return agents.map((a) => {
    const id = a.id;
    if (!a.available) {
      return { id, available: false, health: 'unavailable' };
    }
    const agentCooldown = checkHopCooldownFromSnapshot(cooldownSnap, { agent: id, model: 'auto' }, currentNow);
    if (agentCooldown.cooled) {
      return { id, available: true, health: 'cooled' };
    }
    const stats = byAgent[id];
    if (stats && Number.isInteger(stats.cap) && stats.remaining === 0) {
      return { id, available: true, health: 'cap_full' };
    }
    const hasModelCooldown = entries.some((e) => e.scope === 'model' && e.agent === id);
    if (hasModelCooldown) {
      return { id, available: true, health: 'partially_cooled' };
    }
    return { id, available: true, health: 'ready' };
  });
}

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
 * Lazy garbage collection for `<dataDir>/plans/` (#93 Q2=C):
 * - Pure 7-day TTL (`ttlMs`) + 200-plan count cap (`maxPlans`) pruning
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
    return { scanned: 0, deleted: 0, kept: 0, deletedPlanIds: [] };
  }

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
    });
  }

  const toDelete = new Set();
  const kept = [];

  // Phase 1: 7-day TTL pruning
  for (const plan of plans) {
    if (Number.isFinite(ttlMs) && ttlMs >= 0 && (now - plan.createdAtMs) > ttlMs) {
      toDelete.add(plan);
    } else {
      kept.push(plan);
    }
  }

  // Phase 2: 200-plan count cap pruning (delete oldest plans first)
  if (Number.isInteger(maxPlans) && maxPlans >= 0 && kept.length > maxPlans) {
    const excess = kept.length - maxPlans;
    const ordered = [...kept].sort((a, b) => (a.createdAtMs - b.createdAtMs) || (a.planId < b.planId ? -1 : 1));
    for (let i = 0; i < Math.min(excess, ordered.length); i += 1) {
      toDelete.add(ordered[i]);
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
    deletedPlanIds,
  };
}

/**
 * @typedef {Object} RouterHostBridge
 * @property {() => Promise<{ workspaceId?: string | null, projectId?: string | null, hostId?: string | null, kind?: string | null, name?: string, branch?: string | null, path?: string } | null>} [getFocusedWorkspace]
 * @property {() => Promise<unknown[]>} [listAgents]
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
 *   homeDir?: string,
 *   hostBridge?: RouterHostBridge,
 * }} [options]
 */
export function createRouterService({
  pluginRoot,
  dataDir,
  pluginVersion = '0.5.0',
  globalSkillsDir = '',
  homeDir = '',
  hostBridge = {},
} = {}) {
  if (!pluginRoot) throw new Error('createRouterService requires pluginRoot');
  if (!dataDir) throw new Error('createRouterService requires dataDir');
  void globalSkillsDir;
  void homeDir;

  const nowFn = typeof hostBridge.now === 'function' ? hostBridge.now : Date.now;
  const manifestCache = createWorkspaceManifestCache();
  const agentCatalogCache = createOrcaCatalogCache({
    probeFn: typeof hostBridge.probeAgentCatalog === 'function'
      ? hostBridge.probeAgentCatalog
      : probeOrcaAgentCatalog,
  });
  const cooldownStore = createCooldownStore({
    dataDir,
    now: nowFn,
  });
  const concurrencyTracker = createConcurrencyTracker({
    execCliImpl: typeof hostBridge.execConcurrencyCli === 'function' ? hostBridge.execConcurrencyCli : null,
    execFileImpl: typeof hostBridge.execFileImpl === 'function' ? hostBridge.execFileImpl : null,
    now: nowFn,
  });

  const registry = createPromptRegistry({
    dataDir,
    builtinDir: path.join(pluginRoot, 'prompts', 'default'),
    configProvider: () => loadConfig(dataDir),
  });

  /** Bounded in-memory LRU (max 64 entries, zero disk I/O) correlating recent Path B Quick Dispatch launches. */
  let recentQuickDispatches = [];

  async function resolveConcurrencyReport({ config = {}, hostKind = 'local', forceRefresh = false } = {}) {
    if (hostKind !== 'local') {
      return {
        ...buildConcurrencyReport(
          { probedAt: nowFn(), workingByAgent: {}, startingByAgent: {}, waitingByAgent: {}, omittedHostIds: [], sourceErrors: [] },
          config,
        ),
        remoteConcurrencyUncounted: true,
      };
    }
    if (typeof hostBridge.getConcurrencySnapshot === 'function') {
      const injected = await hostBridge.getConcurrencySnapshot({ forceRefresh, config }).catch(() => null);
      if (injected && typeof injected === 'object' && injected.byAgent && typeof injected.byAgent === 'object') {
        return injected;
      }
      return buildConcurrencyReport(injected || { probedAt: nowFn() }, config);
    }
    if (typeof hostBridge.execConcurrencyCli === 'function' || process.env.ORCA_TAR_DISABLE_CLI_PROBE !== '1') {
      return concurrencyTracker.getSnapshot({ forceRefresh, config }).catch(() =>
        buildConcurrencyReport({ probedAt: nowFn(), workingByAgent: {}, startingByAgent: {}, waitingByAgent: {}, omittedHostIds: [], sourceErrors: [] }, config),
      );
    }
    return buildConcurrencyReport(
      { probedAt: nowFn(), workingByAgent: {}, startingByAgent: {}, waitingByAgent: {}, omittedHostIds: [], sourceErrors: [] },
      config,
    );
  }

  async function resolveProbeWorkspacePath() {
    if (typeof hostBridge.getFocusedWorkspace !== 'function') return '';
    const focused = await hostBridge.getFocusedWorkspace().catch(() => null);
    if (!focused?.path || (focused.hostId && focused.hostId !== LOCAL_HOST_ID)) return '';
    return focused.path;
  }

  /** @returns {Promise<import('../protocol').OrcaAgentCatalog>} */
  async function getAgentCatalog({ forceRefresh = false } = {}) {
    try {
      const catalog = await agentCatalogCache.getCatalog({
        forceRefresh,
        workspacePath: await resolveProbeWorkspacePath(),
      });
      if (catalog?.source === 'orca-cli' && Array.isArray(catalog.agents) && catalog.agents.length > 0) {
        const reconciled = await cooldownStore.reconcileWithCatalog(catalog).catch(() => ({ healed: [] }));
        if (Array.isArray(reconciled?.healed) && reconciled.healed.length > 0) {
          for (const h of reconciled.healed) {
            await appendTarEvent(dataDir, {
              event: 'cooldown_auto_healed',
              key: h.key,
              agent: h.agent,
              reasonKind: h.reasonKind,
              trigger: 'catalog_probe_available',
            }).catch(() => {});
          }
          if (typeof hostBridge.onCooldownChanged === 'function') {
            await Promise.resolve(hostBridge.onCooldownChanged()).catch(() => {});
          }
        }
      }
      return catalog;
    } catch {
      return { probedAt: nowFn(), source: 'fallback', agents: [] };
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
   * - 7-day TTL / 200-plan cap lazy GC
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
        message: `目标为 SSH 工作区（${envCap.hostId}）：已禁用 Readonly Workspace Manifest 与本机 L3 扫描，禁止生成 new-child/new-top-level worktree，模型/Effort 远端未校验（unverified_on_remote）。`,
      });
    } else if (envCap.hostKind === 'wsl') {
      globalWarnings.push({
        code: 'WSL_QUICK_DISPATCH_DISABLED',
        severity: 'info',
        message: '目标为 WSL 工作区：面板 Quick Dispatch 已禁用，请通过 Coordinator 原生 orca orchestration 编排。',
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

    // Finalize per-task workspaceIsolation and compile 3-layer Fallback Chains
    const finalizedItems = prelim.map((item) => {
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
      const userDependsOn = Array.isArray(item.raw.dependsOn)
        ? item.raw.dependsOn.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim())
        : [];
      const compiledChain = compileFallbackChain({
        member: item.member,
        track: item.raw.track,
        agentOverride: item.raw.agent,
        modelOverride: item.raw.model,
        effortOverride: item.raw.effort,
        workspaceIsolationOverride: finalIsolation,
        executionPath: 'worker-start',
        createsWorktree: finalIsolation === 'new-child',
        taskId: item.planTaskId,
        config,
        agentCatalog,
      });
      return {
        ...item,
        decision,
        finalIsolation,
        userDependsOn,
        compiledChain,
      };
    });

    // Live cross-workspace concurrency + dual-granularity cooldown filtering & same-wave quota deduction
    const [concurrencySnapshot, cooldownSnapshot] = await Promise.all([
      resolveConcurrencyReport({ config, hostKind: envCap.hostKind }),
      cooldownStore.getSnapshot(),
    ]);

    const failoverDag = applyConcurrencyFailoverToDag({
      dag,
      taskInputs: finalizedItems.map((item) => ({
        id: item.planTaskId,
        planTaskId: item.planTaskId,
        inputIndex: item.index,
        member: item.member,
        track: item.compiledChain.track,
        hostKind: envCap.hostKind,
        dependsOn: item.userDependsOn,
        compiledChain: item.compiledChain,
      })),
      config,
      agentCatalog,
      concurrencySnapshot,
      cooldownSnapshot,
      now: nowFn(),
      executionPath: 'worker-start',
    });

    const concurrencySerializationEdges = failoverDag.concurrencySerializationEdges;

    // Generate planId & materialize spec files atomically under <dataDir>/plans/<planId>/
    const planId = `plan_${nowFn()}_${crypto.randomBytes(3).toString('hex')}`;
    const planDir = path.join(dataDir, 'plans', planId);
    const usedFilenames = new Set();
    const compiledTasks = [];
    const ledgerTasks = [];
    const failoverSwitchedEvents = [];

    for (const item of finalizedItems) {
      const { finalIsolation, decision, userDependsOn } = item;
      const allocation = failoverDag.decisionsByTaskId[item.planTaskId];
      const selectedHop = allocation.selectedHop;
      const effectiveDependsOn = failoverDag.effectiveDependsOnByTaskId[item.planTaskId] || userDependsOn;
      const syntheticDependsOn = failoverDag.syntheticDepsByTaskId[item.planTaskId] || [];

      const fallbackCandidates = buildFallbackCandidateRecipes({
        planTaskId: item.planTaskId,
        fallbackCandidates: allocation.fallbackCandidates,
        compiledChain: allocation.compiledChain,
        isolation: finalIsolation,
        runId,
        environmentCapability: envCap,
        agentCatalog,
        cliCommand,
      });

      if (Array.isArray(selectedHop.fidelityAdjustments) && selectedHop.fidelityAdjustments.length > 0) {
        globalFidelityAdjustments.push(...selectedHop.fidelityAdjustments);
      }
      for (const cand of fallbackCandidates) {
        if (Array.isArray(cand.fidelityAdjustments) && cand.fidelityAdjustments.length > 0) {
          globalFidelityAdjustments.push(...cand.fidelityAdjustments);
        }
      }

      if (selectedHop.availabilityWarning) {
        globalWarnings.push({
          code: 'AGENT_UNAVAILABLE',
          severity: 'warning',
          taskId: item.planTaskId,
          agent: selectedHop.agent,
          message: selectedHop.availabilityWarning,
        });
      }

      if (allocation.warning) {
        const warnCode = allocation.routingDecision === 'serialized_all_full'
          ? 'CONCURRENCY_SERIALIZED_ALL_FULL'
          : (allocation.routingDecision === 'degraded_all_cooled'
              ? 'FAILOVER_DEGRADED_ALL_COOLED'
              : 'FAILOVER_UNAVAILABLE_ALL');
        globalWarnings.push({
          code: warnCode,
          severity: 'warning',
          taskId: item.planTaskId,
          agent: selectedHop.agent,
          message: allocation.warning,
        });
      }

      if (
        (envCap.hostKind === 'paired-server' || envCap.hostKind === 'ssh')
        && (selectedHop.effectiveCliModel || selectedHop.effectiveCliEffort)
      ) {
        globalWarnings.push({
          code: 'UNVERIFIED_ON_REMOTE',
          severity: 'warning',
          taskId: item.planTaskId,
          agent: selectedHop.agent,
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
        track: allocation.track,
        plannedPrimaryAgent: allocation.plannedPrimary.agent,
        selectedAgent: selectedHop.agent,
        selectedModel: selectedHop.effectiveCliModel || 'auto',
        selectedEffort: selectedHop.effectiveCliEffort || 'auto',
        routingDecision: allocation.routingDecision,
        hopIndex: allocation.selectedHopIndex,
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

      const orchestrationCommands = buildTaskOrchestrationCommands({
        planTaskId: item.planTaskId,
        taskTitle: spec.taskTitle,
        specFilePath,
        agent: selectedHop.agent,
        model: selectedHop.effectiveCliModel,
        effort: selectedHop.effectiveCliEffort,
        isolation: finalIsolation,
        runId,
        dependsOn: effectiveDependsOn,
        environmentCapability: envCap,
        cliCommand,
      });

      const taskFailoverBlock = {
        routingDecision: allocation.routingDecision,
        selectedHopIndex: allocation.selectedHopIndex,
        plannedPrimary: allocation.plannedPrimary,
        skipReasons: allocation.skipReasons,
        concurrencyDeduction: allocation.concurrencyDeduction,
        degradedAllCooled: allocation.degradedAllCooled,
        fallbackCandidates,
      };

      if (allocation.selectedHopIndex > 0) {
        failoverSwitchedEvents.push({
          event: 'failover_switched',
          path: 'path_a_plan',
          refId: planId,
          planTaskId: item.planTaskId,
          stage: 'preflight',
          fromAgent: allocation.plannedPrimary.agent,
          fromModel: allocation.plannedPrimary.model,
          toAgent: selectedHop.agent,
          toModel: selectedHop.effectiveCliModel || 'auto',
          toHopIndex: allocation.selectedHopIndex,
          reasonCode: allocation.skipReasons[0]?.reason || allocation.routingDecision,
        });
      }

      const roleLayer = resolveRoleLayer(item.member);
      compiledTasks.push({
        planTaskId: item.planTaskId,
        waveIndex: decision?.waveIndex ?? 0,
        taskTitle: spec.taskTitle,
        role: {
          roleKey: item.member.key,
          name: suggestRoleName(item.member),
          layer: roleLayer,
        },
        routing: {
          track: allocation.track,
          agent: selectedHop.agent,
          model: selectedHop.effectiveCliModel || 'auto',
          effort: selectedHop.effectiveCliEffort || 'auto',
          workspaceIsolation: finalIsolation,
          enableWriteTools: item.enableWriteTools,
        },
        failover: taskFailoverBlock,
        dependsOn: userDependsOn,
        ...(syntheticDependsOn.length > 0 ? { concurrencyDependsOn: syntheticDependsOn } : {}),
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
        track: allocation.track,
        plannedPrimary: allocation.plannedPrimary,
        selectedHopIndex: allocation.selectedHopIndex,
        routingDecision: allocation.routingDecision,
        selectedAgent: selectedHop.agent,
        selectedModel: selectedHop.effectiveCliModel || 'auto',
        selectedEffort: selectedHop.effectiveCliEffort || 'auto',
        skipReasons: allocation.skipReasons,
        fallbackChainSummary: allocation.compiledChain.hops.map((h) => ({
          hopIndex: h.hopIndex,
          sourceLayer: h.sourceLayer,
          agent: h.agent,
          model: h.effectiveCliModel || 'auto',
          effort: h.effectiveCliEffort || 'auto',
        })),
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

    const createdAt = new Date(nowFn()).toISOString();
    const planLedger = {
      schemaVersion: 2,
      planId,
      createdAt,
      mode,
      workspacePath: envCap.workspacePath,
      hostKind: envCap.hostKind,
      hostId: envCap.hostId,
      environmentCapability: envCap,
      writeConflictMatrix,
      concurrencySerializationEdges,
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
      spilloverCount: failoverDag.summary.spilloverCount,
      failoverCount: failoverDag.summary.failoverCount,
      serializedCount: failoverDag.summary.serializedCount,
      conflictCount: writeConflictMatrix.length,
      fidelityAdjustmentCount: globalFidelityAdjustments.length,
    }).catch(() => {});

    for (const ev of failoverSwitchedEvents) {
      await appendTarEvent(dataDir, ev).catch(() => {});
    }

    // Lazy 7-day / 200-plan cap garbage collection (non-blocking fail-open)
    await gcPlansDir(dataDir, { now: nowFn() }).catch(() => {});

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
      concurrencySerializationEdges,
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

    // Compile 3-layer Fallback Chain with independent per-hop Surface fidelity for Path B
    const compiledChain = compileFallbackChain({
      member,
      track: args.track,
      agentOverride: args.agent,
      modelOverride: args.model,
      effortOverride: args.effort,
      workspaceIsolationOverride: workspaceIsolation,
      executionPath: 'quick-dispatch',
      createsWorktree: workspaceIsolation === 'new-child',
      config,
      agentCatalog,
    });

    const currentNow = nowFn();
    const [concurrencySnapshot, initialCooldownSnapshot] = await Promise.all([
      resolveConcurrencyReport({ config, hostKind: 'local' }),
      cooldownStore.getSnapshot(),
    ]);
    let liveCooldownSnapshot = initialCooldownSnapshot;

    const bypassAutoFailover = args.bypassAutoFailover === true;
    const forceBypassConcurrency = args.forceBypassConcurrency === true;
    const clearCooldownBeforeLaunch = args.clearCooldownBeforeLaunch === true;
    const primaryHop = compiledChain.hops[0];

    // Confirm Dispatch (`bypassAutoFailover: true`): optionally clear target hop's cooldown atomically before launch
    if (bypassAutoFailover && clearCooldownBeforeLaunch && primaryHop) {
      for (let clearPass = 0; clearPass < 2; clearPass += 1) {
        const cdCheck = checkHopCooldownFromSnapshot(
          liveCooldownSnapshot,
          { agent: primaryHop.agent, model: primaryHop.model },
          nowFn(),
        );
        if (!cdCheck.cooled || !cdCheck.entry?.key) break;
        await configAction({
          action: 'cooldown_clear',
          key: cdCheck.entry.key,
          trigger: 'manual_panel',
        });
        liveCooldownSnapshot = await cooldownStore.getSnapshot();
      }
    }

    const preflightAllocation = selectHopForSingleTask({
      task: {
        id: 'quick_dispatch',
        planTaskId: 'quick_dispatch',
        inputIndex: 0,
        member,
        track: compiledChain.track,
        hostKind: 'local',
        compiledChain,
      },
      config,
      agentCatalog,
      concurrencySnapshot,
      cooldownSnapshot: liveCooldownSnapshot,
      now: currentNow,
      executionPath: 'quick-dispatch',
    });

    const explicitSurface = args.surface === 'chat' || args.surface === 'terminal' ? args.surface : null;
    const candidatesStatus = compiledChain.hops.map((hop, idx) => {
      const hs = preflightAllocation?.hopStatuses?.[idx];
      const cd = checkHopCooldownFromSnapshot(
        liveCooldownSnapshot,
        { agent: hop.agent, model: hop.model },
        currentNow,
      );
      return {
        hopIndex: hop.hopIndex,
        sourceLayer: hop.sourceLayer,
        agent: hop.agent,
        model: hop.model,
        effort: hop.effort,
        effectiveCliModel: hop.effectiveCliModel,
        effectiveCliEffort: hop.effectiveCliEffort,
        surface: hop.recommendedSurface || explicitSurface || null,
        status: hs?.status || (hop.available ? 'eligible' : 'unavailable'),
        cap: hs?.cap ?? null,
        usedAtCheck: hs?.usedAtCheck ?? 0,
        cooldownRemainingMs: cd.cooled ? cd.remainingMs : null,
        cooldownKey: cd.cooled ? (cd.entry?.key || null) : null,
        cooldownExpiresAt: cd.cooled ? (cd.entry?.expiresAt ?? null) : null,
        availabilityWarning: hop.availabilityWarning || null,
        fidelityAdjustments: hop.fidelityAdjustments,
      };
    });

    // Quick Dispatch (`bypassAutoFailover: false`) exhausted pre-flight gates (zero silent forced launch)
    if (!bypassAutoFailover && preflightAllocation) {
      if (
        preflightAllocation.routingDecision === 'serialized_all_full'
        || preflightAllocation.routingDecision === 'serialized_policy'
      ) {
        return {
          ok: false,
          code: 'ALL_CANDIDATES_AT_CONCURRENCY_CAP',
          requiresConfirmation: true,
          routingDecision: preflightAllocation.routingDecision,
          error: preflightAllocation.warning || '全部可用候选 Agent 并发已满，请等待并发释放或通过 Confirm Dispatch 强制启动。',
          uncertain: false,
          candidatesStatus,
          skipReasons: preflightAllocation.skipReasons,
          failoverDisclosure: null,
        };
      }
      if (preflightAllocation.routingDecision === 'degraded_all_cooled') {
        return {
          ok: false,
          code: 'ALL_CANDIDATES_COOLED',
          requiresConfirmation: true,
          routingDecision: 'degraded_all_cooled',
          earliestExpiresAt: preflightAllocation.degradedAllCooled?.earliestExpiresAt ?? null,
          remainingMs: preflightAllocation.degradedAllCooled?.remainingMs ?? null,
          error: preflightAllocation.warning || '全部候选 Agent 均处于冷却熔断中，请等待恢复或通过 Confirm Dispatch 临时解除冷却后启动。',
          uncertain: false,
          candidatesStatus,
          skipReasons: preflightAllocation.skipReasons,
          failoverDisclosure: null,
        };
      }
      if (preflightAllocation.routingDecision === 'unavailable_all') {
        return {
          ok: false,
          code: 'ALL_CANDIDATES_UNAVAILABLE',
          requiresConfirmation: false,
          routingDecision: 'unavailable_all',
          error: preflightAllocation.warning || '全部候选 Agent 均不可用，请在 Orca 中安装或登录可用 Agent 后重试。',
          uncertain: false,
          candidatesStatus,
          skipReasons: preflightAllocation.skipReasons,
          failoverDisclosure: null,
        };
      }
    }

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
    const quickDispatchId = `qd_${nowFn()}_${crypto.randomBytes(3).toString('hex')}`;

    const buildRecordForHop = (hop, dispatchRes, effectiveSurface, routingDecision) => ({
      id: quickDispatchId,
      quickDispatchId,
      origin: 'quick_dispatch',
      dispatchedAt: nowFn(),
      roleKey: member.key,
      memberKey: member.key,
      memberName: member.name,
      track: compiledChain.track,
      agent: hop.agent,
      model: hop.effectiveCliModel || 'auto',
      effort: hop.effectiveCliEffort || 'auto',
      hopIndex: hop.hopIndex,
      routingDecision,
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
      ...(bypassAutoFailover ? { bypassAutoFailover: true } : {}),
      ...(forceBypassConcurrency ? { forceBypassConcurrency: true } : {}),
      ...(dispatchRes.uncertain ? { uncertain: true } : {}),
    });

    const buildEventBaseForRecord = (record) => ({
      origin: 'quick_dispatch',
      quickDispatchId,
      dispatchId: quickDispatchId,
      roleKey: member.key,
      memberKey: member.key,
      track: record.track,
      agent: record.agent,
      model: record.model,
      effort: record.effort,
      hopIndex: record.hopIndex,
      routingDecision: record.routingDecision,
      surface: record.surface,
      mode: record.mode,
      terminalId: record.terminalId,
      workspaceId: record.workspaceId,
      taskSummary: record.taskSummary,
      ...(record.sessionHandle ? { sessionHandle: record.sessionHandle, sessionId: record.sessionHandle } : {}),
    });

    const buildRouteViewForHop = (hop) => ({
      track: compiledChain.track,
      trackSource: compiledChain.trackSource,
      trackLabel: compiledChain.trackLabel,
      trackHint: compiledChain.trackHint,
      agent: hop.agent,
      model: hop.model,
      effort: hop.effort,
      effectiveCliModel: hop.effectiveCliModel,
      effectiveCliEffort: hop.effectiveCliEffort,
      effortSurface: hop.effortSurface,
      recommendedSurface: hop.recommendedSurface,
      effortAdjusted: hop.effortAdjusted,
      available: hop.available,
      eligibility: hop.eligibility,
      createsWorktree: hop.createsWorktree,
      fidelityAdjustments: hop.fidelityAdjustments,
      workspaceIsolation,
      worktreeMode: workspaceIsolation,
      workspaceStrategy: workspaceIsolation === 'new-child' ? 'worktree' : 'inherit',
      routeSource: compiledChain.routeSource,
      availabilityWarning: hop.availabilityWarning,
      worktreeReuseHint: hop.worktreeReuseHint,
      hopIndex: hop.hopIndex,
    });

    const invokeHopDispatch = async (hop) => {
      const effectiveSurface = hop.recommendedSurface || explicitSurface || null;
      const res = await hostBridge.dispatch({
        mode: workspaceIsolation === 'new-child' ? 'worktree' : 'launch',
        workspaceIsolation,
        worktreeMode: workspaceIsolation,
        supervised: false,
        workspaceId: requestedWorkspaceId,
        workspacePath: wsCtx.workspacePath,
        hostId: wsCtx.hostId,
        workspaceKind: wsCtx.kind,
        agent: hop.agent,
        model: hop.effectiveCliModel || 'auto',
        effort: hop.effectiveCliEffort || 'auto',
        surface: effectiveSurface,
        effortSurface: hop.effortSurface,
        focus: args.focus !== false,
        prompt: briefPrompt,
        branchName: makeSlugForBranch(member.key, args.taskDescription || ''),
        roleKey: member.key,
        memberKey: member.key,
        role: suggestRoleName(member),
        enableWriteTools,
      });
      return { res, effectiveSurface };
    };

    const attemptedHops = [];
    const skippedHops = bypassAutoFailover
      ? []
      : (Array.isArray(preflightAllocation?.skipReasons) ? [...preflightAllocation.skipReasons] : []);
    let selectedHop = null;
    let finalDispatchRes = null;
    let finalEffectiveSurface = null;
    let prelaunchRefusalHappened = false;
    let lastWrittenCooldownKey = null;
    let lastFailedHop = primaryHop;
    let lastFailedRes = null;
    let lastFailedSurface = null;

    if (bypassAutoFailover) {
      // Confirm Dispatch: strictly honor the explicit human-selected candidate; never silently divert
      const { res, effectiveSurface } = await invokeHopDispatch(primaryHop);
      attemptedHops.push({
        hopIndex: primaryHop.hopIndex,
        agent: primaryHop.agent,
        model: primaryHop.effectiveCliModel || 'auto',
        ok: Boolean(res.ok),
        code: res.ok ? null : (res.code || 'DISPATCH_FAILED'),
        errorClass: res.ok ? null : (res.errorClass || (res.uncertain ? 'uncertain' : 'pre-launch')),
      });
      if (res.ok) {
        selectedHop = primaryHop;
        finalDispatchRes = res;
        finalEffectiveSurface = effectiveSurface;
      } else {
        const split = classifyPathBPreLaunchFailure(res);
        const isUncertain = Boolean(res.uncertain) || split.action === 'halt_uncertain';
        const errorClass = res.errorClass || (isUncertain ? 'uncertain' : 'pre-launch');
        const record = buildRecordForHop(primaryHop, { ...res, uncertain: isUncertain }, effectiveSurface, 'primary');
        await appendTarEvent(dataDir, {
          event: 'quick_dispatch_failed',
          ...buildEventBaseForRecord(record),
          code: res.code || 'DISPATCH_FAILED',
          errorClass,
          reason: String(res.error || 'Orca Confirm Dispatch failed.'),
          uncertain: isUncertain,
          attemptedHops,
        }).catch(() => {});
        return {
          ok: false,
          code: res.code || 'DISPATCH_FAILED',
          error: res.error || 'Orca Confirm Dispatch failed.',
          uncertain: isUncertain,
          errorClass,
          attemptedHops,
          candidatesStatus,
          fidelityAdjustments: primaryHop.fidelityAdjustments,
          failoverDisclosure: null,
          dispatch: record,
        };
      }
    } else {
      // Quick Dispatch: walk eligible hops starting from preflightAllocation.selectedHopIndex
      const startIndex = Number.isInteger(preflightAllocation?.selectedHopIndex)
        ? preflightAllocation.selectedHopIndex
        : 0;

      for (let hopIdx = startIndex; hopIdx < compiledChain.hops.length; hopIdx += 1) {
        const hop = compiledChain.hops[hopIdx];
        const candStatus = candidatesStatus[hopIdx];

        if (hopIdx > startIndex) {
          if (candStatus && candStatus.status !== 'eligible') {
            if (!skippedHops.some((s) => s.hopIndex === hop.hopIndex)) {
              skippedHops.push({
                hopIndex: hop.hopIndex,
                agent: hop.agent,
                model: hop.model,
                effort: hop.effort,
                reason: candStatus.status,
                detail: candStatus.status === 'cap_full'
                  ? `${hop.agent} 并发已满 (${candStatus.usedAtCheck}/${candStatus.cap})`
                  : (candStatus.status === 'unavailable'
                      ? (hop.availabilityWarning || `Agent "${hop.agent}" 当前不可用`)
                      : `${candStatus.cooldownKey || hop.agent} 冷却中`),
                ...(candStatus.cooldownRemainingMs !== null ? { cooldownRemainingMs: candStatus.cooldownRemainingMs } : {}),
              });
            }
            continue;
          }
          // Re-check against cooldowns potentially written by an earlier hop's pre-launch refusal
          const freshCd = checkHopCooldownFromSnapshot(
            liveCooldownSnapshot,
            { agent: hop.agent, model: hop.model },
            nowFn(),
          );
          if (freshCd.cooled) {
            skippedHops.push({
              hopIndex: hop.hopIndex,
              agent: hop.agent,
              model: hop.model,
              effort: hop.effort,
              reason: freshCd.status,
              detail: `${freshCd.entry?.key || hop.agent} 已进入冷却`,
              cooldownRemainingMs: freshCd.remainingMs,
            });
            continue;
          }
        }

        const { res, effectiveSurface } = await invokeHopDispatch(hop);
        const split = res.ok ? null : classifyPathBPreLaunchFailure(res);
        const attemptUncertain = !res.ok && (Boolean(res.uncertain) || split?.action === 'halt_uncertain');
        const attemptErrorClass = res.ok ? null : (res.errorClass || (attemptUncertain ? 'uncertain' : 'pre-launch'));

        attemptedHops.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.effectiveCliModel || 'auto',
          ok: Boolean(res.ok),
          code: res.ok ? null : (res.code || 'DISPATCH_FAILED'),
          errorClass: attemptErrorClass,
        });

        if (res.ok) {
          selectedHop = hop;
          finalDispatchRes = res;
          finalEffectiveSurface = effectiveSurface;
          break;
        }

        lastFailedHop = hop;
        lastFailedRes = res;
        lastFailedSurface = effectiveSurface;

        if (split.action === 'halt_uncertain') {
          // Hard stop on any uncertain / timeout / replayed / worktreeCreateOutcome=unknown / hasLaunchHandle
          const record = buildRecordForHop(hop, { ...res, uncertain: true }, effectiveSurface, 'failover_prelaunch');
          await appendTarEvent(dataDir, {
            event: 'quick_dispatch_failed',
            ...buildEventBaseForRecord(record),
            code: res.code || split.reasonCode || 'DISPATCH_UNCERTAIN',
            errorClass: res.errorClass || 'uncertain',
            reason: String(res.error || 'Orca Quick Dispatch ended with an uncertain outcome.'),
            uncertain: true,
            attemptedHops,
          }).catch(() => {});
          return {
            ok: false,
            code: res.code || split.reasonCode || 'DISPATCH_UNCERTAIN',
            error: res.error || 'Orca Quick Dispatch ended with an uncertain outcome.',
            uncertain: true,
            errorClass: res.errorClass || 'uncertain',
            attemptedHops,
            skippedHops,
            candidatesStatus,
            fidelityAdjustments: hop.fidelityAdjustments,
            failoverDisclosure: null,
            dispatch: record,
          };
        }

        if (split.action === 'abort_workspace') {
          // Workspace-level error: switching Agents cannot fix it -> abort immediately, zero cooldown
          const record = buildRecordForHop(hop, { ...res, uncertain: false }, effectiveSurface, 'primary');
          await appendTarEvent(dataDir, {
            event: 'quick_dispatch_failed',
            ...buildEventBaseForRecord(record),
            code: res.code || split.reasonCode || 'WORKSPACE_ERROR',
            errorClass: 'pre-launch',
            reason: String(res.error || 'Orca Quick Dispatch aborted due to workspace precondition.'),
            uncertain: false,
            attemptedHops,
          }).catch(() => {});
          return {
            ok: false,
            code: res.code || split.reasonCode || 'WORKSPACE_ERROR',
            error: res.error || 'Orca Quick Dispatch aborted due to workspace precondition.',
            uncertain: false,
            errorClass: 'pre-launch',
            attemptedHops,
            skippedHops,
            candidatesStatus,
            fidelityAdjustments: hop.fidelityAdjustments,
            failoverDisclosure: null,
            dispatch: record,
          };
        }

        // Deterministic Agent-level pre-launch refusal -> record auto_prelaunch cooldown (if cli_missing/auth) and advance
        prelaunchRefusalHappened = true;
        if (split.writeCooldown && split.cooldownFailureKind) {
          const cdRes = await configAction({
            action: 'cooldown_set',
            agent: hop.agent,
            model: hop.model,
            failureKind: split.cooldownFailureKind,
            detailText: String(res.error || split.reasonCode),
            source: 'auto_prelaunch',
          });
          if (cdRes?.ok && cdRes.entry?.key) {
            lastWrittenCooldownKey = cdRes.entry.key;
            liveCooldownSnapshot = await cooldownStore.getSnapshot();
          }
        }
        skippedHops.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          reason: 'prelaunch_refused',
          detail: `${hop.agent} 启动前拒单（${split.reasonCode}）`,
        });
      }

      if (!selectedHop) {
        const failRes = lastFailedRes || { ok: false, code: 'ALL_HOPS_FAILED', error: '全部候选跳启动均失败。', uncertain: false };
        const record = buildRecordForHop(lastFailedHop, { ...failRes, uncertain: false }, lastFailedSurface, 'failover_prelaunch');
        await appendTarEvent(dataDir, {
          event: 'quick_dispatch_failed',
          ...buildEventBaseForRecord(record),
          code: failRes.code || 'ALL_HOPS_FAILED',
          errorClass: failRes.errorClass || 'pre-launch',
          reason: String(failRes.error || '全部候选跳启动均失败。'),
          uncertain: false,
          attemptedHops,
        }).catch(() => {});
        return {
          ok: false,
          code: failRes.code || 'ALL_HOPS_FAILED',
          error: failRes.error || '全部候选跳启动均失败。',
          uncertain: false,
          errorClass: failRes.errorClass || 'pre-launch',
          attemptedHops,
          skippedHops,
          candidatesStatus,
          fidelityAdjustments: lastFailedHop.fidelityAdjustments,
          failoverDisclosure: null,
          dispatch: record,
        };
      }
    }

    const routingDecision = selectedHop.hopIndex === 0
      ? 'primary'
      : (prelaunchRefusalHappened
          ? 'failover_prelaunch'
          : (preflightAllocation?.routingDecision === 'spilled_over' ? 'spilled_over' : 'failover_prelaunch'));

    const record = buildRecordForHop(selectedHop, finalDispatchRes, finalEffectiveSurface, routingDecision);
    const eventBase = buildEventBaseForRecord(record);

    let failoverDisclosure = null;
    if (selectedHop.hopIndex > 0) {
      const stage = prelaunchRefusalHappened ? 'prelaunch' : 'preflight';
      const primarySkip = skippedHops.find((s) => s.hopIndex === 0) || skippedHops[0] || null;
      const reasonCode = stage === 'prelaunch'
        ? 'prelaunch_refused'
        : (primarySkip?.reason || 'unavailable');
      const reasonSummary = skippedHops
        .map((s) => s.detail)
        .filter(Boolean)
        .join('；') || `${primaryHop.agent} 不可用，已切换备用路由`;
      const primaryCooldownKey = candidatesStatus[0]?.cooldownKey || null;
      failoverDisclosure = {
        switched: true,
        stage,
        from: {
          agent: primaryHop.agent,
          model: primaryHop.model,
          effort: primaryHop.effort,
        },
        to: {
          agent: selectedHop.agent,
          model: selectedHop.effectiveCliModel || 'auto',
          effort: selectedHop.effectiveCliEffort || 'auto',
          hopIndex: selectedHop.hopIndex,
          surface: record.surface,
        },
        reasonCode,
        reasonSummary,
        skippedHops,
        cooldownKey: stage === 'prelaunch'
          ? (lastWrittenCooldownKey || primaryCooldownKey || null)
          : primaryCooldownKey,
      };
      await appendTarEvent(dataDir, {
        event: 'failover_switched',
        path: 'path_b_quick_dispatch',
        refId: quickDispatchId,
        stage: failoverDisclosure.stage,
        fromAgent: failoverDisclosure.from.agent,
        fromModel: failoverDisclosure.from.model,
        toAgent: failoverDisclosure.to.agent,
        toModel: failoverDisclosure.to.model,
        toHopIndex: failoverDisclosure.to.hopIndex,
        reasonCode: failoverDisclosure.reasonCode,
      }).catch(() => {});
    }

    await appendTarEvent(dataDir, { event: 'quick_dispatch', ...eventBase }).catch(() => {});

    // Bounded 64-entry in-memory LRU (zero disk I/O)
    const trackedEntry = {
      id: record.id,
      roleKey: record.memberKey,
      track: record.track,
      agent: record.agent,
      model: record.model,
      effort: record.effort,
      surface: record.surfaceKind || '',
      terminalId: record.terminalId || '',
      sessionId: record.sessionHandle || '',
      paneKey: '',
      workspaceId: record.workspaceId || '',
      workspacePath: record.workspacePath || '',
      lastState: record.status,
      outcome: null,
      startedAtMs: record.dispatchedAt,
      updatedAtMs: record.dispatchedAt,
    };
    recentQuickDispatches = [
      trackedEntry,
      ...recentQuickDispatches.filter((e) => e.id !== trackedEntry.id),
    ].slice(0, MAX_TRACKED_QUICK_DISPATCHES);

    return {
      ok: true,
      dispatch: record,
      failoverDisclosure,
      fidelityAdjustments: selectedHop.fidelityAdjustments,
      candidatesStatus,
      attemptedHops,
      resolved: {
        member: compactMember(member, config, agentCatalog),
        route: buildRouteViewForHop(selectedHop),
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
   * Look up a recent Path B Quick Dispatch launch from the bounded 64-entry in-memory LRU.
   * @param {{ terminalId?: string | null, sessionId?: string | null, paneKey?: string | null, workspaceId?: string | null, workspacePath?: string | null }} [criteria]
   */
  function findTrackedDispatch({ terminalId = '', sessionId = '', paneKey = '', workspaceId = '', workspacePath = '' } = {}) {
    const cleanTerm = typeof terminalId === 'string' ? terminalId.trim() : '';
    const cleanSession = typeof sessionId === 'string' ? sessionId.trim() : '';
    const cleanPane = typeof paneKey === 'string' ? paneKey.trim() : '';
    const cleanWsId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const cleanWsPath = typeof workspacePath === 'string' ? workspacePath.trim() : '';

    const entry = recentQuickDispatches.find((e) => (
      (cleanTerm && e.terminalId === cleanTerm)
      || (cleanSession && e.sessionId === cleanSession)
      || (cleanPane && e.paneKey === cleanPane)
    )) || (cleanWsId || cleanWsPath
      ? recentQuickDispatches.find((e) => (
          (cleanWsId && e.workspaceId === cleanWsId)
          || (cleanWsPath && e.workspacePath === cleanWsPath)
        ))
      : null);

    if (!entry) return null;
    return {
      id: entry.id,
      memberKey: entry.roleKey || '',
      track: entry.track || '',
      agent: entry.agent || '',
      model: entry.model || '',
      effort: entry.effort || '',
      terminalId: entry.terminalId || null,
      sessionId: entry.sessionId || null,
      workspaceId: entry.workspaceId || null,
      workspacePath: entry.workspacePath || null,
      liveState: entry.lastState || '',
      outcome: entry.outcome || null,
    };
  }

  /**
   * Update a tracked in-memory Quick Dispatch entry when Orca reports a status/outcome transition.
   * @param {string} id
   * @param {{ state?: string, outcome?: string | null, sessionId?: string | null, paneKey?: string | null }} [patch]
   */
  function updateTrackedDispatch(id, { state = '', outcome = '', sessionId = '', paneKey = '' } = {}) {
    const entry = recentQuickDispatches.find((e) => e.id === id);
    if (!entry) return null;
    const updated = {
      ...entry,
      ...(sessionId ? { sessionId } : {}),
      ...(paneKey ? { paneKey } : {}),
      lastState: state || entry.lastState || '',
      outcome: outcome || entry.outcome || null,
      updatedAtMs: Date.now(),
    };
    recentQuickDispatches = [
      updated,
      ...recentQuickDispatches.filter((e) => e.id !== id),
    ].slice(0, MAX_TRACKED_QUICK_DISPATCHES);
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
      await appendTarEvent(dataDir, { event: 'config_auto_recommend', configVersion: 5, action: 'auto_recommend' }).catch(() => {});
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
      await appendTarEvent(dataDir, { event: 'config_update', configVersion: 5, action: 'set' }).catch(() => {});
      return { ok: true, config: next };
    }

    if (action === 'cooldown_set') {
      const res = await cooldownStore.setCooldown(args);
      if (res.ok && res.applied && res.entry) {
        await appendTarEvent(dataDir, {
          event: 'cooldown_set',
          key: res.entry.key,
          scope: res.entry.scope,
          agent: res.entry.agent,
          model: res.entry.model,
          reasonKind: res.entry.reasonKind,
          source: res.entry.source,
          ttlMs: res.entry.lastTtlMs,
          resetsAtSource: res.entry.resetsAtSource,
          consecutiveHits: res.entry.consecutiveHits,
          ...(res.entry.evidence?.dispatchId ? { dispatchId: res.entry.evidence.dispatchId } : {}),
        }).catch(() => {});
        if (typeof hostBridge.onCooldownChanged === 'function') {
          await Promise.resolve(hostBridge.onCooldownChanged()).catch(() => {});
        }
      }
      return res;
    }

    if (action === 'cooldown_clear') {
      const res = await cooldownStore.clearCooldown(args);
      if (res.ok && Array.isArray(res.clearedKeys) && res.clearedKeys.length > 0) {
        await appendTarEvent(dataDir, {
          event: 'cooldown_cleared',
          clearedKeys: res.clearedKeys,
          trigger: args.all === true
            ? 'clear_all'
            : (args.trigger === 'manual_panel' ? 'manual_panel' : 'manual_mcp'),
        }).catch(() => {});
        if (typeof hostBridge.onCooldownChanged === 'function') {
          await Promise.resolve(hostBridge.onCooldownChanged()).catch(() => {});
        }
      }
      return res;
    }

    const [{ config, agentCatalog }, cooldownSnap] = await Promise.all([
      loadEffectiveConfig({ forceProbe: Boolean(args.forceRefresh) }),
      cooldownStore.getSnapshot(),
    ]);
    return {
      ok: true,
      config,
      agentCatalog,
      cooldownsSummary: {
        activeCount: cooldownSnap.activeCount,
        earliestExpiresAt: cooldownSnap.earliestExpiresAt,
        entries: cooldownSnap.entries.map(compactCooldownEntry),
      },
      meta: {
        tracks: RESPONSIBILITY_TRACKS,
        trackMeta: TRACK_META,
        orcaAgents: ORCA_AGENT_OPTIONS,
      },
    };
  }

  /**
   * Read-only `tar_status` snapshot:
   * - `view: "routing_health"`: ultra-low-token live concurrency, cooldowns & availableAgents snapshot
   * - `view: "full"` (default): includes all routing_health fields plus runs/workers/catalog/skillProjection
   */
  async function status(args = {}) {
    const view = String(args.view || 'full').trim().toLowerCase() === 'routing_health'
      ? 'routing_health'
      : 'full';
    const { config, agentCatalog } = await loadEffectiveConfig();
    const wsCtx = await resolveWorkspaceContext(args.workspace);
    const envCap = await classifyEnvironmentCapability({
      hostId: wsCtx.hostId,
      kind: wsCtx.kind,
      workspacePath: wsCtx.workspacePath,
    });

    const [concurrency, cooldownSnap] = await Promise.all([
      resolveConcurrencyReport({
        config,
        hostKind: envCap.hostKind,
        forceRefresh: Boolean(args.forceRefresh),
      }),
      cooldownStore.getSnapshot(),
    ]);

    const currentNow = nowFn();
    const cooldowns = {
      activeCount: cooldownSnap.activeCount,
      earliestExpiresAt: cooldownSnap.earliestExpiresAt,
      entries: cooldownSnap.entries.map(compactCooldownEntry),
    };
    const availableAgents = buildAvailableAgentsHealth(agentCatalog, cooldownSnap, concurrency, currentNow);
    const probedAt = Number.isFinite(concurrency?.probedAt) ? concurrency.probedAt : currentNow;

    if (view === 'routing_health') {
      return {
        ok: true,
        view: 'routing_health',
        probedAt,
        hostKind: envCap.hostKind,
        concurrency,
        cooldowns,
        availableAgents,
      };
    }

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
      runsRes,
      workersRes,
      skillProjection,
    ] = await Promise.all([
      registry.resolveActiveRoster({ workspace: localRosterWorkspace }),
      readMigrationState(dataDir).catch(() => null),
      readTarEvents(dataDir, { limit: 40 }).catch(() => []),
      typeof hostBridge.listAgents === 'function' ? hostBridge.listAgents().catch(() => []) : Promise.resolve([]),
      fetchRuns(),
      fetchWorkers(),
      fetchSkillProjection(),
    ]);

    const stats = summarizeTarStats(events);

    const effectiveIsolation = (typeof hostBridge.getDefaultWorkspaceIsolation === 'function'
      ? normalizeWorktreeMode(hostBridge.getDefaultWorkspaceIsolation())
      : null)
      || config.defaultWorkspaceIsolation
      || 'current';

    const runs = Array.isArray(runsRes?.runs) ? runsRes.runs : [];
    const workers = Array.isArray(workersRes?.workers) ? workersRes.workers : [];

    return {
      ok: true,
      view: 'full',
      probedAt,
      hostKind: envCap.hostKind,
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
      concurrency,
      cooldowns,
      availableAgents,
      agentCatalog,
      manifestCacheSize: manifestCache.size,
      recentStats: stats,
      liveAgents,
    };
  }

  /**
   * MCP IPC tool router — strictly limited to the 5 v0.5.0 MCP tools.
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
      default:
        return { ok: false, code: 'UNKNOWN_TOOL', error: `Unknown tool: ${toolName}` };
    }
  }

  return {
    dataDir,
    pluginRoot,
    registry,
    cooldownStore,
    concurrencyTracker,
    getAgentCatalog,
    loadEffectiveConfig,
    catalogSearch,
    planTeam,
    quickDispatch,
    dispatchMember: quickDispatch,
    promptManage,
    configAction,
    status,
    executeTool,
    gcPlans: (opts) => gcPlansDir(dataDir, { now: nowFn(), ...(opts || {}) }),
    findTrackedDispatch,
    updateTrackedDispatch,
    listTrackedDispatches: () => recentQuickDispatches.map((e) => ({ ...e })),
  };
}
