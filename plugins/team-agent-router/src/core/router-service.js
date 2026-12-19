import crypto from 'node:crypto';
import path from 'node:path';
import {
  buildOrcaDispatchSpec,
  recommendWorkspace,
  recommendWriteTools,
  suggestSubagentTypeName,
} from './brief-builder.js';
import { listDivisions } from './catalog.js';
import {
  loadConfig,
  mergeConfigPatch,
  saveConfig,
} from './config.js';
import {
  MAX_TASKS_PER_BATCH,
  planTaskDag,
} from './dag-planner.js';
import {
  createOrcaCatalogCache,
  probeOrcaAgentCatalog,
  suggestDefaultTracksFromCatalog,
} from './orca-catalog.js';
import { createPromptRegistry } from './prompt-registry.js';
import {
  ORCA_AGENT_OPTIONS,
  RESPONSIBILITY_TRACKS,
  TRACK_META,
  normalizeWorktreeMode,
  resolveOrcaRoute,
} from './routing.js';
import { readMigrationState } from './migration.js';
import { adoptSkillOwnership } from './skill-projection.js';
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
import { upsertSessionIndexEntry } from './skillopt/session-index.js';
import {
  appendTarEvent,
  readTarEvents,
  summarizeTarStats,
} from './tar-log.js';
import {
  createWorkspaceManifestCache,
  normalizeManifestMode,
} from './workspace-manifest.js';

const MAX_TRACKED_DISPATCHES = 50;
const LOCAL_HOST_ID = 'local';

function compactMember(member, config, agentCatalog = null) {
  const route = resolveOrcaRoute({ member, config, agentCatalog });
  return {
    key: member.key,
    slug: member.slug,
    name: member.name,
    division: member.division,
    description: member.description || member.whenToUse || '',
    origin: member.origin || 'builtin',
    implementation: Boolean(member.implementation),
    recommendedTrack: route.track,
    recommendedAgent: route.agent,
    recommendedModel: route.model,
    recommendedEffort: route.effort,
    worktreeMode: route.worktreeMode,
    workspaceStrategy: route.workspaceStrategy,
    writeTools: recommendWriteTools(member),
    availabilityWarning: route.availabilityWarning || null,
  };
}

function makeSlugForBranch(memberKey, taskDescription) {
  const base = String(memberKey || 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'agent';
  const suffix = crypto
    .createHash('sha1')
    .update(`${memberKey}:${taskDescription}:${Date.now()}`)
    .digest('hex')
    .slice(0, 5);
  return `tar-${base}-${suffix}`;
}

/**
 * @typedef {import('../protocol').DispatchRecord & { workspacePath?: string | null, sessionId?: string | null, liveState?: string }} TrackedDispatchRecord

/**
 * @typedef {Object} HostDispatchRequest
 * @property {'launch' | 'worktree'} mode
 * @property {'current' | 'new-child'} worktreeMode
 * @property {boolean} supervised
 * @property {string} workspaceId
 * @property {string} workspacePath
 * @property {string} agent
 * @property {string} model
 * @property {string} effort
 * @property {string} prompt
 * @property {string} branchName
 * @property {string} memberKey
 * @property {string} role
 * @property {boolean} enableWriteTools
 * @property {string} fromHandle
 * @property {string} taskTitle
 * @property {string[]} dependsOn
 * @property {string} environment
 */

/**
 * @typedef {Object} HostDispatchSuccess
 * @property {true} ok
 * @property {'launch' | 'worktree' | 'supervised'} mode
 * @property {string | null} workspaceId
 * @property {string | null} workspacePath
 * @property {string | null} terminalId
 * @property {string | null} dispatchId
 * @property {string | null} taskId
 * @property {string | null} runId
 * @property {string | null} surfaceKind
 * @property {string | null} sessionHandle
 * @property {boolean | null} promptDelivered
 * @property {string | null} promptWarning
 * @property {string | null} remoteHost
 */

/**
 * @typedef {Object} HostDispatchFailure
 * @property {false} ok
 * @property {string} code
 * @property {boolean} uncertain
 * @property {string | null} dispatchId
 * @property {string} error
 * @property {string | null} [terminalId]
 * @property {string | null} [workspaceId]
 * @property {string | null} [surfaceKind]
 * @property {string | null} [sessionHandle]
 */

/**
 * @typedef {Object} RouterHostBridge
 * @property {() => Promise<{ path?: string, hostId?: string | null } | null>} [getFocusedWorkspace]
 * @property {() => Promise<unknown[]>} [listAgents]
 * @property {() => Promise<unknown[]>} [listSessions]
 * @property {(options?: object) => Promise<object>} [probeAgentCatalog]
 * @property {() => ('current' | 'new-child' | string)} [getDefaultWorkspaceIsolation]
 * @property {() => ('launch' | 'worktree' | string)} [getDefaultDispatchMode]
 * @property {(request: HostDispatchRequest) => Promise<HostDispatchSuccess | HostDispatchFailure>} [dispatch]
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

  const dispatches = [];
  let lastHarvestReport = null;
  let lastDriftSummary = null;

  // Models can differ per worktree, so the CLI is probed for the focused workspace; only this machine's CLI is reachable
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

  async function resolveWorkspacePath(explicitWorkspace = '') {
    if (typeof explicitWorkspace === 'string' && explicitWorkspace.trim()) {
      return explicitWorkspace.trim();
    }
    if (typeof hostBridge.getFocusedWorkspace === 'function') {
      const focused = await hostBridge.getFocusedWorkspace().catch(() => null);
      if (focused?.path) return focused.path;
    }
    return '';
  }

  /** @returns {Promise<import('orca').PluginRequests['router.catalogSearch']['output']>} */
  async function catalogSearch(args = {}) {
    const { config, agentCatalog } = await loadEffectiveConfig();
    const workspace = await resolveWorkspacePath(args.workspace);
    const roster = await registry.resolveActiveRoster({
      workspace,
      forceRefresh: Boolean(args.forceReload),
    });
    const divisionsInfo = listDivisions(roster);

    if (args.listDivisions === true) {
      const meta = await registry.getRegistryMeta({ workspace });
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
        workspace,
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

  async function resolveSingleTask(task, { config, agentCatalog, roster, defaultWorkspacePath }) {
    let member = null;
    let selectionSource = 'direct';

    const requestedKey = typeof task.agentKey === 'string' ? task.agentKey.trim() : '';
    if (requestedKey) {
      member = roster.agents.get(requestedKey)
        || [...roster.agents.values()].find((e) => e.key === requestedKey || e.slug === requestedKey)
        || null;
    }

    if (!member) {
      member = roster.agents.get('builtin/implementer')
        || [...roster.agents.values()][0]
        || null;
      selectionSource = 'fallback-default';
    }

    if (!member) {
      return {
        ok: false,
        code: 'MEMBER_NOT_FOUND',
        error: `Member not found: ${requestedKey || '(empty)'}`,
      };
    }

    const route = resolveOrcaRoute({
      member,
      track: task.track,
      agentOverride: task.agent || task.agentOverride,
      modelOverride: task.model || task.modelOverride,
      effortOverride: task.effort || task.effortOverride,
      worktreeModeOverride: task.worktreeMode || task.workspaceStrategy,
      config,
      agentCatalog,
    });

    const enableWriteTools = recommendWriteTools(member, {
      enableWriteTools: typeof task.enableWriteTools === 'boolean' ? task.enableWriteTools : undefined,
    });
    const workspaceMode = recommendWorkspace(member, {
      workspaceMode: task.workspaceMode || (route.worktreeMode === 'new-child' && enableWriteTools ? 'branch' : 'inherit'),
    });

    const workspacePath = typeof task.workspace === 'string' && task.workspace.trim()
      ? task.workspace.trim()
      : defaultWorkspacePath;

    const manifestMode = normalizeManifestMode(task.manifestMode || 'auto');
    let workspaceManifest = null;
    const shouldInjectManifest = manifestMode === 'force'
      || (manifestMode === 'auto' && !enableWriteTools && Boolean(workspacePath));
    if (shouldInjectManifest && workspacePath) {
      workspaceManifest = await manifestCache.getOrCollect(workspacePath, {
        files: Array.isArray(task.files) ? task.files : [],
        manifestMode,
      }).catch(() => null);
    }

    const personaRes = await registry.resolvePersona(member.key, { workspace: workspacePath }).catch(() => null);
    const personaMarkdown = personaRes?.personaMarkdown || '';

    const dispatchSpec = buildOrcaDispatchSpec({
      member,
      personaMarkdown,
      taskDescription: task.taskDescription || '',
      orcaAgent: route.agent,
      model: route.effectiveCliModel || 'auto',
      effort: route.effectiveCliEffort || 'auto',
      worktreeMode: route.worktreeMode,
      workspaceMode,
      enableWriteTools,
      files: Array.isArray(task.files) ? task.files : [],
      constraints: Array.isArray(task.constraints) ? task.constraints : [],
      acceptanceCriteria: Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria : [],
      dependencyContext: task.dependencyContext || '',
      workspaceManifest,
      typeName: task.typeName || '',
    });

    return {
      ok: true,
      id: task.id || member.key,
      member: compactMember(member, config, agentCatalog),
      selectionSource,
      route,
      enableWriteTools,
      workspaceMode,
      workspaceManifest: workspaceManifest
        ? {
            injected: Boolean(workspaceManifest.injected),
            fileCount: workspaceManifest.files?.length || 0,
            truncated: Boolean(workspaceManifest.truncated),
            source: workspaceManifest.source || null,
            ...(workspaceManifest.reason ? { reason: workspaceManifest.reason } : {}),
          }
        : null,
      orcaDispatch: {
        agent: route.agent,
        model: route.effectiveCliModel,
        effort: route.effectiveCliEffort,
        worktreeMode: dispatchSpec.recommendedWorktreeMode,
        dispatchMode: dispatchSpec.recommendedDispatchMode,
        typeName: dispatchSpec.typeName,
        role: dispatchSpec.role,
        supervisedCommandHint: dispatchSpec.supervisedCommandHint,
        prompt: dispatchSpec.combinedPrompt,
      },
    };
  }

  async function resolveMember(args = {}) {
    const { config, agentCatalog } = await loadEffectiveConfig();
    const defaultWorkspacePath = await resolveWorkspacePath(args.workspace);
    const roster = await registry.resolveActiveRoster({ workspace: defaultWorkspacePath });

    if (Array.isArray(args.tasks)) {
      if (args.tasks.length < 1 || args.tasks.length > MAX_TASKS_PER_BATCH) {
        return {
          ok: false,
          code: 'INVALID_TASKS_BATCH',
          error: `tasks must contain 1..${MAX_TASKS_PER_BATCH} items`,
        };
      }

      const prelimResolved = [];
      for (let i = 0; i < args.tasks.length; i += 1) {
        const rawTask = args.tasks[i] || {};
        const item = await resolveSingleTask(rawTask, {
          config,
          agentCatalog,
          roster,
          defaultWorkspacePath,
        });
        if (!item.ok) return item;
        prelimResolved.push({
          ...rawTask,
          id: rawTask.id || `task-${i + 1}`,
          agentKey: item.member.key,
          enableWriteTools: item.enableWriteTools,
          workspaceMode: item.workspaceMode,
          resolved: item,
        });
      }

      const permByMember = new Map();
      for (const t of prelimResolved) {
        const entry = permByMember.get(t.agentKey) || { ro: false, rw: false };
        if (t.enableWriteTools) entry.rw = true;
        else entry.ro = true;
        permByMember.set(t.agentKey, entry);
      }
      for (const t of prelimResolved) {
        const perm = permByMember.get(t.agentKey);
        if (perm?.ro && perm?.rw && t.enableWriteTools && !t.resolved.orcaDispatch.typeName.endsWith('-rw')) {
          t.resolved.orcaDispatch.typeName = `${suggestSubagentTypeName(t.agentKey)}-rw`;
        }
      }

      const dag = planTaskDag(
        prelimResolved.map((t) => ({
          id: t.id,
          dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
          files: Array.isArray(t.files) ? t.files : [],
          enableWriteTools: t.enableWriteTools,
          workspaceMode: t.workspaceMode,
          agentKey: t.agentKey,
          backend: t.resolved.route.agent,
        })),
      );
      if (!dag.ok) return dag;

      const tasksOut = prelimResolved.map((t) => {
        const decision = dag.decisions?.[t.id];
        return {
          ...t.resolved,
          wave: decision?.waveIndex ?? 0,
          recommendedWorkspace: decision?.recommendedWorkspace ?? t.workspaceMode,
          dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
          files: Array.isArray(t.files) ? t.files : [],
        };
      });

      await appendTarEvent(dataDir, {
        event: 'resolve_batch',
        taskCount: tasksOut.length,
        waveCount: dag.waves.length,
        conflictCount: dag.writeConflicts.length,
      }).catch(() => {});

      return {
        ok: true,
        mode: 'batch-dag',
        waves: dag.waves,
        writeConflicts: dag.writeConflicts,
        warnings: dag.warnings || [],
        tasks: tasksOut,
      };
    }

    const single = await resolveSingleTask(args, {
      config,
      agentCatalog,
      roster,
      defaultWorkspacePath,
    });
    if (single.ok) {
      await appendTarEvent(dataDir, {
        event: 'resolve_member',
        memberKey: single.member.key,
        track: single.route.track,
        agent: single.route.agent,
        model: single.route.effectiveCliModel,
        effort: single.route.effectiveCliEffort,
      }).catch(() => {});
    }
    return single;
  }

  /**
   * @returns {Promise<
   *   { ok: true, dispatch: import('../protocol').DispatchRecord, resolved?: import('orca').PluginRequests['router.dispatch']['output']['resolved'] }
   *   | { ok: false, code: string, error: string, dispatch?: import('../protocol').DispatchRecord }
   * >}
   */
  async function dispatchMember(args = {}) {
    const resolved = await resolveMember({
      agentKey: args.agentKey,
      taskDescription: args.taskDescription,
      track: args.track,
      agent: args.agent,
      model: args.model,
      effort: args.effort,
      worktreeMode: args.worktreeMode || args.dispatchMode,
      files: args.files,
      constraints: args.constraints,
      acceptanceCriteria: args.acceptanceCriteria,
      dependencyContext: args.dependencyContext,
      workspace: args.workspace,
      workspaceMode: args.workspaceMode,
      enableWriteTools: args.enableWriteTools,
      manifestMode: args.manifestMode,
    });
    if (!resolved.ok) return resolved;

    if (typeof hostBridge.dispatch !== 'function') {
      return {
        ok: false,
        code: 'HOST_DISPATCH_UNAVAILABLE',
        error: 'Orca host dispatch bridge is unavailable in this environment.',
      };
    }

    // Explicit > the track's `new-child` isolation > `defaultWorkspaceIsolation` for writers; read-only
    // members stay put. A track's isolation survives the default 'current', while a `new-child`
    // setting still applies to writers whose track does not isolate.
    const configuredDefaultMode = typeof hostBridge.getDefaultWorkspaceIsolation === 'function'
      ? normalizeWorktreeMode(hostBridge.getDefaultWorkspaceIsolation())
      : (typeof hostBridge.getDefaultDispatchMode === 'function'
          ? normalizeWorktreeMode(hostBridge.getDefaultDispatchMode())
          : null);
    const trackIsolates = resolved.enableWriteTools
      && normalizeWorktreeMode(resolved.route?.worktreeMode) === 'new-child';
    const worktreeMode = normalizeWorktreeMode(args.workspaceIsolation || args.worktreeMode || args.dispatchMode)
      || (trackIsolates ? 'new-child' : null)
      || (resolved.enableWriteTools ? configuredDefaultMode : null)
      || 'current';
    const agent = resolved.orcaDispatch.agent;
    const model = resolved.orcaDispatch.model;
    const effort = resolved.orcaDispatch.effort;
    const prompt = resolved.orcaDispatch.prompt;
    const supervised = Boolean(args.supervised);

    const workspacePath = await resolveWorkspacePath(args.workspace);
    const requestedWorkspaceId = typeof args.workspaceId === 'string' ? args.workspaceId.trim() : '';
    const dispatchRes = await hostBridge.dispatch({
      mode: worktreeMode === 'new-child' ? 'worktree' : 'launch',
      worktreeMode,
      supervised,
      workspaceId: requestedWorkspaceId,
      workspacePath,
      agent,
      model,
      effort,
      prompt,
      branchName: makeSlugForBranch(resolved.member.key, args.taskDescription || ''),
      memberKey: resolved.member.key,
      role: resolved.orcaDispatch.role,
      enableWriteTools: resolved.enableWriteTools,
      fromHandle: typeof args.fromHandle === 'string' ? args.fromHandle.trim() : '',
      taskTitle: String(args.taskTitle || args.taskDescription || '').trim().slice(0, 120),
      dependsOn: Array.isArray(args.dependsOn)
        ? args.dependsOn.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim())
        : [],
      environment: typeof args.environment === 'string' && args.environment.trim() ? args.environment.trim() : 'local',
    });

    const record = {
      id: crypto.randomUUID().slice(0, 8),
      dispatchedAt: Date.now(),
      memberKey: resolved.member.key,
      memberName: resolved.member.name,
      track: resolved.route.track,
      agent,
      model: model || 'auto',
      effort: effort || 'auto',
      mode: dispatchRes.mode || (worktreeMode === 'new-child' ? 'worktree' : (supervised ? 'supervised' : 'launch')),
      workspaceId: dispatchRes.workspaceId || requestedWorkspaceId || null,
      workspacePath: workspacePath || null,
      terminalId: dispatchRes.terminalId || null,
      taskSummary: String(args.taskDescription || '').trim().slice(0, 140),
      status: dispatchRes.ok ? 'launched' : (dispatchRes.uncertain ? 'uncertain' : 'failed'),
      dispatchId: dispatchRes.dispatchId || null,
      surfaceKind: dispatchRes.surfaceKind || null,
      sessionHandle: dispatchRes.sessionHandle || null,
      promptDelivered: typeof dispatchRes.promptDelivered === 'boolean' ? dispatchRes.promptDelivered : null,
      promptWarning: dispatchRes.promptWarning || null,
      // Read-only members are constrained by their prompt alone; nothing enforces it at runtime
      readOnlyEnforced: resolved.enableWriteTools ? null : false,
      remoteHost: dispatchRes.remoteHost || null,
      ...(dispatchRes.uncertain ? { uncertain: true } : {}),
    };
    dispatches.unshift(record);
    if (dispatches.length > MAX_TRACKED_DISPATCHES) {
      dispatches.length = MAX_TRACKED_DISPATCHES;
    }

    const eventBase = {
      dispatchId: record.id,
      memberKey: record.memberKey,
      track: record.track,
      agent: record.agent,
      model: record.model,
      effort: record.effort,
      mode: record.mode,
      terminalId: record.terminalId,
      workspaceId: record.workspaceId,
      taskSummary: record.taskSummary,
      ...(record.dispatchId ? { orcaDispatchId: record.dispatchId } : {}),
      ...(record.sessionHandle ? { sessionId: record.sessionHandle } : {}),
    };

    if (!dispatchRes.ok) {
      // `reason`, not `error`: SkillLens counts an error against the member's prompt, and a launch that did not
      // start says nothing about the prompt. memberKey and dispatchId stay so later state events still link to it.
      await appendTarEvent(dataDir, {
        event: 'dispatch_failed',
        ...eventBase,
        code: dispatchRes.code || 'DISPATCH_FAILED',
        reason: String(dispatchRes.error || 'Orca dispatch failed.'),
        uncertain: Boolean(dispatchRes.uncertain),
      }).catch(() => {});
      return {
        ok: false,
        code: dispatchRes.code || 'DISPATCH_FAILED',
        error: dispatchRes.error || 'Orca dispatch failed.',
        uncertain: Boolean(dispatchRes.uncertain),
        dispatch: record,
      };
    }

    await appendTarEvent(dataDir, { event: 'dispatch', ...eventBase }).catch(() => {});
    await upsertSessionIndexEntry(dataDir, {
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
    }).catch(() => {});

    return {
      ok: true,
      dispatch: record,
      resolved: {
        member: resolved.member,
        route: resolved.route,
        workspaceManifest: resolved.workspaceManifest,
      },
    };
  }

  /**
   * Newest tracked dispatch an agent state event belongs to, by terminal, then session, then (only when the event
   * names no terminal) the latest dispatch of that workspace that has no terminal of its own.
   * @param {{ terminalId?: string | null, sessionId?: string | null, workspaceId?: string | null, workspacePath?: string | null }} [criteria]
   * @returns {TrackedDispatchRecord | null}
   */
  function findTrackedDispatch({ terminalId = '', sessionId = '', workspaceId = '', workspacePath = '' } = {}) {
    const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
    const term = clean(terminalId);
    const sess = clean(sessionId);
    if (term) {
      const byTerminal = dispatches.find((d) => d.terminalId && d.terminalId === term);
      if (byTerminal) return byTerminal;
    }
    if (sess) {
      const bySession = dispatches.find((d) => (d.sessionId || d.sessionHandle || d.terminalId) === sess);
      if (bySession) return bySession;
    }
    const workspaceKey = clean(workspacePath) || clean(workspaceId);
    if (term || !workspaceKey) return null;
    return dispatches.find(
      (d) => d.status === 'launched' && !d.terminalId && (d.workspacePath || d.workspaceId) === workspaceKey,
    ) || null;
  }

  /**
   * @param {string} id
   * @param {{ state?: string, outcome?: string | null, sessionId?: string | null }} [patch]
   */
  function updateTrackedDispatch(id, { state = '', outcome = '', sessionId = '' } = {}) {
    const record = dispatches.find((d) => d.id === id);
    if (!record) return null;
    if (state) record.liveState = state;
    if (sessionId) record.sessionId = sessionId;
    if (outcome === 'success') record.status = 'done';
    else if (outcome === 'failure') record.status = 'failed';
    else if (outcome === 'cancellation') record.status = 'cancelled';
    void upsertSessionIndexEntry(dataDir, {
      id: record.id,
      origin: 'quick_dispatch',
      keys: {
        quickDispatchId: record.id,
        dispatchId: record.dispatchId || '',
        terminalId: record.terminalId || '',
        sessionId: record.sessionId || record.sessionHandle || '',
      },
      roleKey: record.memberKey,
      track: record.track,
      agent: record.agent,
      model: record.model,
      effort: record.effort,
      workspaceId: record.workspaceId || '',
      workspacePath: record.workspacePath || '',
      lastState: state || record.liveState || record.status,
      outcome: outcome || '',
    }).catch(() => {});
    return record;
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
      const key = String(args.agentKey || args.key || '').trim();
      if (!key) return { ok: false, error: 'agentKey is required' };
      const res = await registry.resolvePersona(key, { workspace });
      if (!res) return { ok: false, error: `Member not found: ${key}` };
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

    if (action === 'toggle') {
      const sourceId = String(args.sourceId || '').trim();
      if (!sourceId) return { ok: false, error: 'sourceId is required' };
      return registry.manageSource({
        action: 'toggle',
        sourceId,
        enabled: args.enabled,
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
      const agent = String(args.agentKey || args.agent || '').trim();
      if (!agent) return { ok: false, error: 'agentKey is required' };
      return registry.manageSource({
        action: 'export_override',
        agent,
        content: typeof args.content === 'string' ? args.content : undefined,
        workspace,
      });
    }

    return { ok: false, error: `Unsupported promptManage action: ${action}` };
  }

  /**
   * @returns {Promise<
   *   | { ok: true, config: import('../protocol').RouterConfigData, agentCatalog: import('../protocol').OrcaAgentCatalog, meta?: object }
   *   | { ok: true, config: import('../protocol').RouterConfigData }
   *   | { ok: true, agentCatalog: import('../protocol').OrcaAgentCatalog, recommendedTracks: object }
   *   | { ok: false, error: string }
   * >}
   */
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

  /** @returns {Promise<Record<string, unknown>>} */
  async function skilloptAction(args = {}) {
    const action = String(args.action || 'list_proposals').trim().toLowerCase();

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

    if (action === 'list_proposals' || action === 'list') {
      return listProposals({
        dataDir,
        runId: typeof args.runId === 'string' ? args.runId : '',
        status: typeof args.status === 'string' ? args.status : '',
      });
    }

    if (action === 'get_proposal' || action === 'get') {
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

    if (action === 'reject_proposal' || action === 'reject') {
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

  /** @returns {Promise<{ ok: boolean, error?: string, [key: string]: unknown }>} */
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

  /** @returns {Promise<Omit<import('../protocol').RouterStatusSnapshot, 'ipcPort'>>} */
  async function status(args = {}) {
    const { config, agentCatalog } = await loadEffectiveConfig();
    const focused = typeof hostBridge.getFocusedWorkspace === 'function'
      ? await hostBridge.getFocusedWorkspace().catch(() => null)
      : null;
    const workspacePath = args.workspace || focused?.path || '';
    const roster = await registry.resolveActiveRoster({ workspace: workspacePath });
    const migrationState = await readMigrationState(dataDir).catch(() => null);
    const events = await readTarEvents(dataDir, { limit: 40 }).catch(() => []);
    const stats = summarizeTarStats(events);
    const liveAgents = typeof hostBridge.listAgents === 'function'
      ? await hostBridge.listAgents().catch(() => [])
      : [];
    const proposalList = await listProposals({ dataDir }).catch(() => ({ proposals: [] }));
    const proposals = proposalList.proposals || [];

    const agentByTerminal = new Map(
      liveAgents.filter((a) => a?.terminalId).map((a) => [a.terminalId, a]),
    );
    const trackedDispatches = dispatches.slice(0, 20).map((item) => {
      const live = item.terminalId ? agentByTerminal.get(item.terminalId) : null;
      return {
        ...item,
        // A dispatch without a terminal is only known through the status events attributed to it
        liveState: live?.state || item.liveState || item.status,
      };
    });

    const effectiveIsolation = (typeof hostBridge.getDefaultWorkspaceIsolation === 'function'
      ? normalizeWorktreeMode(hostBridge.getDefaultWorkspaceIsolation())
      : null)
      || config.defaultWorkspaceIsolation
      || 'current';

    return {
      ok: true,
      pluginVersion,
      dataDir,
      focusedWorkspace: focused,
      defaultWorkspaceIsolation: effectiveIsolation,
      migrationState,
      catalogSummary: {
        totalMembers: roster.agents.size,
        divisions: listDivisions(roster).divisions,
        sourceCount: config.prompts?.sources?.length || 0,
      },
      routing: config.routing,
      agentCatalog,
      manifestCacheSize: manifestCache.size,
      recentStats: stats,
      liveAgents,
      dispatches: trackedDispatches,
      skilloptSummary: {
        stagedCount: proposals.filter((p) => p.status === 'staged').length,
        adoptedCount: proposals.filter((p) => p.status === 'adopted').length,
        totalProposals: proposals.length,
        driftCount: Number(lastDriftSummary?.driftCount ?? 0),
        regressionAlerts: lastHarvestReport?.diagnostics?.regressionAlerts || [],
        modelMismatchSuggestions: lastHarvestReport?.diagnostics?.modelMismatchSuggestions || [],
        lastHarvestAt: lastHarvestReport?.watermark?.lastRunAt || null,
        coverageReport: lastHarvestReport?.coverageReport || null,
      },
    };
  }

  async function executeTool(toolName, args = {}) {
    switch (toolName) {
      case 'tar_catalog_search':
        return catalogSearch(args);
      case 'tar_resolve_member':
        return resolveMember(args);
      case 'tar_dispatch':
        return dispatchMember(args);
      case 'tar_prompt_manage':
        return promptManage(args);
      case 'tar_config':
        return configAction(args);
      case 'tar_status':
        return status(args);
      case 'tar_skillopt':
        return skilloptAction(args);
      case 'tar_skillopt_apply':
        return skilloptApplyAction(args);
      default:
        return { ok: false, error: `Unknown tool: ${toolName}` };
    }
  }

  return {
    dataDir,
    pluginRoot,
    registry,
    getAgentCatalog,
    loadEffectiveConfig,
    catalogSearch,
    resolveMember,
    dispatchMember,
    promptManage,
    configAction,
    skilloptAction,
    skilloptApplyAction,
    status,
    executeTool,
    findTrackedDispatch,
    updateTrackedDispatch,
    getAttentionSnapshot,
    getRegressionCount: () => lastHarvestReport?.diagnostics?.regressionAlerts?.length || 0,
    recordToolEvent: (/** @type {Record<string, unknown>} */ payload) => appendTarEvent(dataDir, payload).catch(() => {}),
  };
}
