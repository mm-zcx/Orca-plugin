import fs from 'node:fs/promises';
import path from 'node:path';
import type { PluginRequests } from 'orca';
import type { Disposable, OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import type {
  ApiErr,
  ApiMeta,
  ApiResult,
  ChecksRequest,
  LogsBatchRequest,
  LogsClearRequest,
  LogsExportRequest,
  LogsSwitchSetRequest,
  NotificationsAckRequest,
  NotificationsListRequest,
  PrefsRemoveRequest,
  PrefsSetRequest,
  SettingsSetRequest,
  SkillsReadDocRequest,
  SnapshotChangesRequest,
  SnapshotReadRequest,
  SnapshotRefreshRequest,
  TicketsCommentsRequest,
  TicketsCreateRequest,
  TicketsDetailRequest,
  TicketsHandoverRequest,
  TicketsMapDetailRequest,
  TicketsPatchRequest,
  TicketsWorkRouteRequest,
  WorkspaceAttentionRequest,
  WorkspaceDetectRequest,
  WorkspaceLabelColorsSaveRequest,
  WorkspaceScopedRequest,
  WorkspaceSelectBackendRequest,
} from './deck-contract.d.ts';
import type {
  AgentCatalogData,
  AgentCatalogRequest,
  AgentEffectiveSource,
  AgentSetDefaultRequest,
  AgentSetDefaultResult,
  AgentSkillReadinessData,
  AgentSkillReadinessRequest,
  ChangedDomain,
  ChatSendRequest,
  ChatSendResult,
  DeckBootstrapData,
  DeliverFocusRequest,
  DeliverSendRequest,
  EffortLevel,
  LaunchSurfaceSetting,
  MaybeChunkedInput,
  MaybeChunkedOutput,
  NavigationIntentAckResult,
  OnboardingDismissRequest,
  OnboardingStateRequest,
  OpenChecksRequest,
  OpenChecksResult,
  OrchestrationLaunchRequest,
  OrchestrationLaunchResult,
  OrchestrationSnapshotData,
  OrchestrationSnapshotRequest,
  OrchestrationSteerRequest,
  OrchestrationSteerResult,
  OrchestrationWorkerActionResult,
  OrchestrationWorkerReadRequest,
  OrchestrationWorkerReadResult,
  ReferenceAttachRequest,
  ReferenceAttachResult,
  SkillLang,
  SkillTargetId,
  SkillsInstallRequest,
  VmEnvDoctorRequest,
  VmEnvDoctorResult,
  WorkRouteDismissResult,
  WorkRouteFocusRequest,
  WorkRouteFocusResult,
  WorkRouteReleaseResult,
  WorkRouteReopenRequest,
  WorkRouteReopenResult,
  WorkRouteResumeRequest,
  WorkRouteResumeResult,
  WorkRouteSnapshotData,
  WorktreeCreateRequest,
  WorktreeOpenRequest,
} from './orca-types.ts';
import type { ChatRegistry } from './chat-registry.ts';
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts';
import { openFileInEditor, openOrcaChecksPanel } from './desktop-actions.ts';
import type { DeliveryOptions, DeliveryTracker } from './delivery.ts';
import {
  DISPATCH_OVERRIDE_PREF_PREFIX,
  DeliveryError,
  executeChatSend,
  executeDelivery,
  focusTerminal,
  parseWorkspaceDispatchOverride,
  readWorkspaceDispatchOverride,
  resolveDeliveryTargets,
} from './delivery.ts';
import { DEFAULT_AGENT_SETTING_KEY, writeDefaultAgentSetting } from './delivery-options.ts';
import type { NavigationIntentController } from './navigation-intent.ts';
import {
  attachReferenceViaCli,
  isLocalHostId,
  listAgentModelsViaCli,
  listInstalledAgentsViaCli,
  runVmEnvDoctorViaCli,
  summarizeVmEnvDoctor,
} from './orca-cli.ts';
import type { SendTerminalPromptDeps } from './orca-cli.ts';
import type { OrchestrationService } from './orchestration.ts';
import type { OnboardingDeps, OnboardingFileWatcher } from './onboarding.ts';
import { evaluateOnboardingState, setOnboardingDismissed } from './onboarding.ts';
import type { RpcChunkStore } from './rpc-chunk.ts';
import { DeckChunkError, resolveChunkedInput } from './rpc-chunk.ts';
import {
  SkillInstallerError,
  canonicalSkillRootFor,
  ensureAgentSkillProjection,
  inspectAgentSkillReadiness,
  installSkills,
  isSkillTargetId,
  listSkillStatuses,
  listSkillTargets,
  readManagedManifest,
  resolveEffectiveSkillLang,
} from './skill-installer.ts';
import type { StatusBarLocale } from './status-bar.ts';
import type { WorkRouteRuntime } from './work-route-runtime.ts';
import { createTicketWorktree, openTicketWorktree } from './worktree.ts';
import type { RemoteOrcaWorkspaceMeta, WorkspaceSyncController } from './workspace-sync.ts';

export const LOCALE_PREF_KEY = 'matt-deck:locale';
/** All 35 WEB_ROUTES from the deck contract + 33 Orca additions (v0.2 19 + v0.3 12 + agent-skills 2). */
export const DECK_RPC_HANDLER_COUNT = 68;

/** Counts the worker's own work that touches the core, so shutdown can wait for it. */
export interface InFlightTracker {
  track<T>(work: () => Promise<T>): Promise<T>;
  whenIdle(timeoutMs: number): Promise<boolean>;
}

export function createInFlightTracker(): InFlightTracker {
  let running = 0;
  let idleWaiters: Array<() => void> = [];
  return {
    track<T>(work: () => Promise<T>): Promise<T> {
      running += 1;
      return work().finally(() => {
        running -= 1;
        if (running === 0) {
          const waiters = idleWaiters;
          idleWaiters = [];
          for (const waiter of waiters) waiter();
        }
      });
    },
    whenIdle(timeoutMs: number): Promise<boolean> {
      return new Promise<boolean>((resolve) => {
        if (running === 0) {
          resolve(true);
          return;
        }
        let timer: NodeJS.Timeout | undefined;
        const settle = (idle: boolean): void => {
          clearTimeout(timer);
          idleWaiters = idleWaiters.filter((waiter) => waiter !== wake);
          resolve(idle);
        };
        const wake = (): void => settle(true);
        timer = setTimeout(() => settle(false), timeoutMs);
        idleWaiters.push(wake);
      });
    },
  };
}

export interface RpcRouterDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'> & {
    readonly settings?: Pick<OrcaWorkerApi, 'settings'>['settings'];
    readonly grantedCapabilities?: readonly string[];
  };
  readonly inFlight: InFlightTracker;
  readonly core: DeckCoreModule;
  readonly runtime: DeckCoreRuntime;
  readonly workspaceSync: WorkspaceSyncController;
  readonly workRouteRuntime?: WorkRouteRuntime;
  readonly deliveryTracker?: DeliveryTracker;
  readonly navigationIntent?: NavigationIntentController;
  readonly chunkStore: RpcChunkStore;
  readonly pluginRoot: string;
  readonly pluginVersion: string;
  readonly coreVersion: string;
  readonly realHomeDir: string;
  readonly log: (message: string) => void;
  readonly readDeliveryOptions: () => Promise<DeliveryOptions>;
  readonly refreshStatusBar: () => Promise<void>;
  readonly cliDeps?: SendTerminalPromptDeps;
  readonly enableCliLaunch?: boolean;
  readonly chatRegistry?: ChatRegistry;
  readonly orchestration?: OrchestrationService;
  readonly onboardingWatcher?: OnboardingFileWatcher;
  readonly onHostLocale?: (locale: StatusBarLocale) => void;
  readonly onboardingOverrides?: Partial<Pick<OnboardingDeps, 'isIpcReady' | 'isSqliteAvailable' | 'probeBackendCli' | 'now'>>;
}

export function normalizeHostLocale(raw: unknown): StatusBarLocale | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) return 'en';
  if (trimmed === 'zh' || trimmed.startsWith('zh-') || trimmed.startsWith('zh_')) return 'zh';
  return 'en';
}

export class DeckInvalidParamsError extends Error {
  code: 'invalid_params';
  retryable: false;

  constructor(message: string) {
    super(message);
    this.name = 'DeckInvalidParamsError';
    this.code = 'invalid_params';
    this.retryable = false;
  }
}

type LooseHandler = (input: unknown, context: PanelRequestContext) => Promise<unknown>;
type LooseHandle = (name: string, handler: LooseHandler) => Disposable;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new DeckInvalidParamsError(`${key} must be a string`);
  return value;
}

function isDirectory(target: string): Promise<boolean> {
  return fs.stat(target).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
}

export function registerDeckRpcHandlers(deps: RpcRouterDeps): Disposable[] {
  const { orca, core, runtime, workspaceSync, chunkStore, log } = deps;
  const { services, assembly } = runtime;
  const handle = orca.panels.handle as unknown as LooseHandle;
  const disposables: Disposable[] = [];

  function on(name: Extract<keyof PluginRequests, string>, handler: LooseHandler): void {
    disposables.push(handle(name, (input, context) => deps.inFlight.track(() => handler(input, context))));
  }

  function apiFailure(err: unknown): ApiErr {
    if (err instanceof DeckChunkError || err instanceof DeckInvalidParamsError || err instanceof SkillInstallerError || err instanceof SyntaxError) {
      return core.apiErr('invalid_input', describeError(err));
    }
    log(`[rpc] ${describeError(err)}`);
    return core.apiErr('internal', `deck worker: ${describeError(err)}`);
  }

  function pack<T>(value: ApiResult<T>): MaybeChunkedOutput<ApiResult<T>> {
    try {
      return chunkStore.packResponse(value);
    } catch (err) {
      if (err instanceof DeckChunkError) return core.apiErr('invalid_input', err.message);
      throw err;
    }
  }

  function inputOf(chunkStore: RpcChunkStore, raw: unknown): unknown {
    if (raw === undefined || raw === null) return undefined;
    try {
      return resolveChunkedInput(chunkStore, raw as MaybeChunkedInput<unknown>);
    } catch (err) {
      if (err instanceof SyntaxError) throw new DeckInvalidParamsError(`chunked input is not valid JSON: ${err.message}`);
      throw err;
    }
  }

  function passthrough<T = unknown, D = unknown>(
    name: keyof PluginRequests,
    call: (req: T) => Promise<ApiResult<D>>,
    onOk?: (req: T, data: D, meta: ApiMeta | undefined) => void | Promise<void>,
  ): void {
    on(name, async (input) => {
      let req: T;
      try {
        req = inputOf(chunkStore, input) as T;
      } catch (err) {
        return apiFailure(err);
      }
      let result: ApiResult<D>;
      try {
        result = await call(req);
      } catch (err) {
        return apiFailure(err);
      }
      if (result.ok && onOk) {
        try {
          await onOk(req, result.data, result.meta);
        } catch (err) {
          log(`[rpc] ${String(name)} follow-up failed: ${describeError(err)}`);
        }
      }
      return pack(result);
    });
  }

  async function requireExistingCwd(raw: unknown): Promise<{ ok: true; cwd: string } | { ok: false; err: ApiErr }> {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return { ok: false, err: core.apiErr('invalid_input', '缺少必填的工作区目录（cwd）') };
    }
    const trimmed = raw.trim();
    if (trimmed.includes('\0')) return { ok: false, err: core.apiErr('invalid_input', '工作区目录（cwd）包含非法空字节') };
    if (!path.isAbsolute(trimmed)) return { ok: false, err: core.apiErr('invalid_input', '工作区目录（cwd）必须是绝对路径') };
    const absPath = path.resolve(trimmed);
    if (!(await isDirectory(absPath))) {
      return { ok: false, err: core.apiErr('workspace_not_found', `工作区目录不存在或不是有效目录：${absPath}`) };
    }
    return { ok: true, cwd: await assembly.canonicalKey(absPath).catch(() => absPath) };
  }

  const refreshStatusBar = (): void => {
    deps.refreshStatusBar().catch(() => {});
  };
  const announceChange = (cwd: string | null | undefined, rev: number, domains: readonly ChangedDomain[]): void => {
    if (typeof cwd === 'string' && cwd !== '') workspaceSync.notifyChanged(cwd, rev, domains);
  };

  // ---- upstream routes: 33 pass-through (some with follow-ups) + 3 adapters ----

  passthrough('deck.health', () => services.health.getHealth());

  on('deck.workspace.list', async (input) => {
    try {
      const record = asRecord(inputOf(chunkStore, input));
      const requested: string[] = [];
      for (const uri of Array.isArray(record.workspaceUris) ? record.workspaceUris : []) {
        if (typeof uri === 'string' && uri.trim() !== '') requested.push(uri);
      }
      const snapshot = workspaceSync.getSnapshot();
      const workspaceUris = [
        ...(snapshot.focusedCwd ? [snapshot.focusedCwd] : []),
        ...requested,
        ...snapshot.workspaces.map((workspace) => workspace.path),
      ];
      return pack(await services.workspace.list({ workspaceUris }));
    } catch (err) {
      return apiFailure(err);
    }
  });

  passthrough('deck.workspace.detect', (req: WorkspaceDetectRequest) => services.workspace.detect(req));

  passthrough(
    'deck.workspace.selectBackend',
    (req: WorkspaceSelectBackendRequest) => services.workspace.selectBackend(req),
    (req, data, meta) => {
      announceChange(data.cwd || req.cwd, meta?.rev ?? 0, ['snapshot', 'checks']);
      refreshStatusBar();
    },
  );

  passthrough('deck.workspace.labelColors.list', (req: WorkspaceScopedRequest) => services.workspace.listLabelColors(req));

  passthrough(
    'deck.workspace.labelColors.save',
    (req: WorkspaceLabelColorsSaveRequest) => services.workspace.saveLabelColors(req),
    (req) => {
      announceChange(req.cwd, 0, ['labelColors']);
    },
  );

  passthrough('deck.workspace.attention', (req: WorkspaceAttentionRequest) => services.workspace.reportAttention(req));

  passthrough('deck.snapshot.read', (req: SnapshotReadRequest) => services.snapshot.read(req));

  on('deck.snapshot.changes', async (input) => {
    try {
      const { _backgroundPoll, ...cleanReq } = asRecord(inputOf(chunkStore, input));
      return pack(await services.snapshot.changes(cleanReq as unknown as SnapshotChangesRequest, { backgroundPoll: _backgroundPoll === true }));
    } catch (err) {
      return apiFailure(err);
    }
  });

  passthrough(
    'deck.snapshot.refresh',
    (req: SnapshotRefreshRequest) => services.snapshot.refresh(req),
    () => {
      refreshStatusBar();
    },
  );

  passthrough('deck.notifications.list', (req: NotificationsListRequest) => services.snapshot.listNotifications(req));

  passthrough('deck.notifications.ack', (req: NotificationsAckRequest) => services.snapshot.ackNotifications(req));

  passthrough('deck.tickets.detail', (req: TicketsDetailRequest) => services.tickets.detail(req));

  passthrough(
    'deck.tickets.create',
    (req: TicketsCreateRequest) => services.tickets.create(req),
    (req, _data, meta) => {
      announceChange(req.cwd, meta?.rev ?? 0, ['snapshot']);
      refreshStatusBar();
    },
  );

  passthrough(
    'deck.tickets.patch',
    (req: TicketsPatchRequest) => services.tickets.patch(req),
    (req) => {
      announceChange(req.cwd, 0, ['snapshot']);
      refreshStatusBar();
    },
  );

  passthrough(
    'deck.tickets.comments',
    (req: TicketsCommentsRequest) => services.tickets.comments(req),
    (req) => {
      if (req.action === 'add') announceChange(req.cwd, 0, ['snapshot']);
    },
  );

  passthrough('deck.tickets.mapDetail', (req: TicketsMapDetailRequest) => services.tickets.mapDetail(req));

  passthrough('deck.tickets.handover', (req: TicketsHandoverRequest) => services.tickets.handover(req));

  passthrough('deck.tickets.workRoute', (req: TicketsWorkRouteRequest) => services.tickets.workRoute(req));

  passthrough('deck.checks.list', (req: ChecksRequest) => services.checksSkills.listChecks(req));

  passthrough(
    'deck.checks.run',
    (req: ChecksRequest) => services.checksSkills.runChecks(req),
    () => {
      refreshStatusBar();
    },
  );

  const readPrefsMap = async (): Promise<Record<string, string>> => {
    try {
      const res = await services.settingsLogs.getPrefs();
      return res.ok ? res.data.prefs : {};
    } catch {
      return {};
    }
  };

  interface EffectiveAgentState {
    defaultAgent: string;
    workspaceOverrideAgent: string | null;
    effectiveAgent: string;
    effectiveSource: AgentEffectiveSource;
  }

  const resolveEffectiveAgentState = async (
    cwd: string | null | undefined,
    explicitDefaultAgent?: string,
  ): Promise<EffectiveAgentState> => {
    let defaultAgent = explicitDefaultAgent?.trim() || '';
    let isExplicitGlobal = Boolean(defaultAgent);
    if (!defaultAgent) {
      const [delivery, rawSettings] = await Promise.all([
        deps.readDeliveryOptions().catch(() => null),
        orca.settings?.get ? orca.settings.get().catch(() => null) : Promise.resolve(null),
      ]);
      const settingVal = rawSettings && typeof rawSettings === 'object'
        ? (rawSettings as Record<string, unknown>)[DEFAULT_AGENT_SETTING_KEY]
        : undefined;
      if (typeof settingVal === 'string' && settingVal.trim() !== '') {
        defaultAgent = settingVal.trim();
        isExplicitGlobal = true;
      } else {
        defaultAgent = delivery?.defaultAgent?.trim() || 'claude';
        isExplicitGlobal = Boolean(delivery?.defaultAgent && delivery.defaultAgent.trim() !== '' && delivery.defaultAgent.trim() !== 'claude');
      }
    }
    const prefs = await readPrefsMap();
    const override = readWorkspaceDispatchOverride(prefs, cwd);
    const workspaceOverrideAgent = override?.agent?.trim() || null;
    if (workspaceOverrideAgent) {
      return {
        defaultAgent,
        workspaceOverrideAgent,
        effectiveAgent: workspaceOverrideAgent,
        effectiveSource: 'workspace-override',
      };
    }
    return {
      defaultAgent,
      workspaceOverrideAgent: null,
      effectiveAgent: defaultAgent,
      effectiveSource: isExplicitGlobal ? 'global-default' : 'fallback',
    };
  };

  const detectInstalledAgentIds = async (cwd: string | null | undefined): Promise<string[] | undefined> => {
    const canProbeCli = Boolean(deps.cliDeps) || (deps.enableCliLaunch !== false && process.env.ORCA_MPD_DISABLE_OS_OPEN !== '1');
    if (!canProbeCli) return undefined;
    const snapshot = workspaceSync.getSnapshot();
    const targetCwd = cwd?.trim() || snapshot.focusedCwd;
    const targetWs = targetCwd
      ? snapshot.workspaces.find((w) => path.resolve(w.path) === path.resolve(targetCwd))
      : undefined;
    if (targetWs && !isLocalHostId(targetWs.hostId)) return undefined;
    if (!targetWs && findRemoteWorkspace({ cwd: targetCwd ?? undefined })) return undefined;
    const installed = await listInstalledAgentsViaCli({ worktreePath: targetCwd }, deps.cliDeps).catch(() => null);
    if (!installed || !installed.ok || installed.agents.length === 0) return undefined;
    return installed.agents.map((a) => a.id);
  };

  const resolveEvaluationSkillLang = async (explicitLang?: unknown): Promise<SkillLang | undefined> => {
    const [prefs, canonicalManifest] = await Promise.all([
      readPrefsMap(),
      readManagedManifest(canonicalSkillRootFor(deps.realHomeDir)).catch(() => null),
    ]);
    return resolveEffectiveSkillLang({
      explicitLang,
      prefs,
      manifestLang: canonicalManifest?.lang,
    }).evaluationLang;
  };

  const isTargetWorkspaceRemote = (query: { readonly workspaceId?: string; readonly cwd?: string | null }): boolean => {
    const snapshot = workspaceSync.getSnapshot();
    const wsId = query.workspaceId?.trim();
    const cwd = query.cwd?.trim();
    if (wsId) {
      const hit = snapshot.workspaces.find((w) => w.id === wsId);
      if (hit) return !isLocalHostId(hit.hostId);
      return Boolean(findRemoteWorkspace({ workspaceId: wsId }));
    }
    if (cwd) {
      const resolved = path.resolve(cwd);
      const hit = snapshot.workspaces.find((w) => path.resolve(w.path) === resolved);
      if (hit) return !isLocalHostId(hit.hostId);
      return Boolean(findRemoteWorkspace({ cwd }));
    }
    return Boolean(workspaceSync.getFocusedRemoteWorkspace?.());
  };

  on('deck.skills.list', async (input) => {
    try {
      const record = asRecord(inputOf(chunkStore, input));
      const scoped = await requireExistingCwd(record?.cwd);
      if (!scoped.ok) return scoped.err;
      const rawTargetId = optionalString(record, 'targetId')?.trim();
      const rawAgent = optionalString(record, 'agent')?.trim();
      if (rawTargetId !== undefined && rawTargetId !== '' && !isSkillTargetId(rawTargetId)) {
        throw new DeckInvalidParamsError(`unknown skill target: ${JSON.stringify(rawTargetId)}`);
      }
      const targetId = rawTargetId ? (rawTargetId as SkillTargetId) : undefined;
      const installedAgents = targetId === 'global-shared'
        ? (await detectInstalledAgentIds(scoped.cwd)) ?? [(await resolveEffectiveAgentState(scoped.cwd)).effectiveAgent]
        : undefined;
      if (record?.lang !== undefined && record.lang !== 'en' && record.lang !== 'zh') {
        throw new SkillInstallerError('lang must be "en" or "zh"');
      }
      const evaluationLang = await resolveEvaluationSkillLang(record?.lang);
      // `lang` is the installer's skill language only; the panel UI locale never reaches this call.
      const listed = await listSkillStatuses({
        cwd: scoped.cwd,
        lang: evaluationLang,
        ...(targetId ? { targetId } : {}),
        ...(rawAgent ? { agent: rawAgent } : {}),
        ...(installedAgents ? { installedAgents } : {}),
        realHomeDir: deps.realHomeDir,
        pluginRoot: deps.pluginRoot,
      });
      return pack(core.apiOk(listed));
    } catch (err) {
      return apiFailure(err);
    }
  });

  passthrough('deck.skills.readDoc', (req: SkillsReadDocRequest) => services.checksSkills.readSkillDoc(req));

  passthrough('deck.settings.get', () => services.settingsLogs.getSettings());

  passthrough('deck.settings.set', (req: SettingsSetRequest) => services.settingsLogs.setSettings(req));

  passthrough('deck.prefs.get', () => services.settingsLogs.getPrefs());

  passthrough(
    'deck.prefs.set',
    (req: PrefsSetRequest) => services.settingsLogs.setPrefs(req),
    async (req) => {
      if (req.key === LOCALE_PREF_KEY) {
        refreshStatusBar();
        return;
      }
      if (typeof req.key === 'string' && req.key.startsWith(DISPATCH_OVERRIDE_PREF_PREFIX)) {
        const parsed = parseWorkspaceDispatchOverride(req.value);
        const targetCwd = parsed?.workspacePath || workspaceSync.getFocusedCwd();
        const effective = await resolveEffectiveAgentState(targetCwd);
        if (!isTargetWorkspaceRemote({ cwd: targetCwd })) {
          await ensureAgentSkillProjection({
            agent: effective.effectiveAgent,
            cwd: targetCwd,
            realHomeDir: deps.realHomeDir,
            pluginRoot: deps.pluginRoot,
            pluginVersion: deps.pluginVersion,
            isRemoteWorkspace: false,
          }).catch(() => {});
        }
        announceChange(targetCwd, 0, ['checks', 'skills']);
      }
    },
  );

  passthrough(
    'deck.prefs.remove',
    (req: PrefsRemoveRequest) => services.settingsLogs.removePrefs(req),
    async (req) => {
      if (req.key === LOCALE_PREF_KEY) {
        refreshStatusBar();
        return;
      }
      if (typeof req.key === 'string' && req.key.startsWith(DISPATCH_OVERRIDE_PREF_PREFIX)) {
        const targetCwd = workspaceSync.getFocusedCwd();
        const effective = await resolveEffectiveAgentState(targetCwd);
        if (!isTargetWorkspaceRemote({ cwd: targetCwd })) {
          await ensureAgentSkillProjection({
            agent: effective.effectiveAgent,
            cwd: targetCwd,
            realHomeDir: deps.realHomeDir,
            pluginRoot: deps.pluginRoot,
            pluginVersion: deps.pluginVersion,
            isRemoteWorkspace: false,
          }).catch(() => {});
        }
        announceChange(targetCwd, 0, ['checks', 'skills']);
      }
    },
  );

  passthrough('deck.logs.status', () => services.settingsLogs.logsStatus());

  passthrough('deck.logs.export', (req: LogsExportRequest) => services.settingsLogs.logsExport(req));

  passthrough('deck.logs.openDir', () => services.settingsLogs.logsOpenDir());

  passthrough('deck.logs.switch.set', (req: LogsSwitchSetRequest) => services.settingsLogs.logsSwitchSet(req));

  passthrough('deck.logs.clear', (req: LogsClearRequest) => services.settingsLogs.logsClear(req));

  passthrough('deck.logs.batch', (req: LogsBatchRequest) => services.settingsLogs.logsBatch(req));

  // v0.2 §7.4：打开文件不再静默调起系统 `open`（旧的 shell 域 openPath 路由已撤销），而是由 desktop-actions 以
  // `editor.open` 白名单承接；`cwd` 规范化沿用引擎的 canonicalKey，与 requireExistingCwd 同一口径。
  on('deck.desktop.openFile', (req: unknown) =>
    openFileInEditor(
      { orca: deps.orca, apiOk: deps.core.apiOk, apiErr: deps.core.apiErr, canonicalKey: deps.runtime.assembly.canonicalKey },
      req,
    ),
  );

  // ---- Orca additions: bootstrap, T4 delivery, skill install, bidirectional chunking ----

  const buildDeliveryOptions = async (workspaces: ReturnType<WorkspaceSyncController['getSnapshot']>['workspaces']): Promise<DeliveryOptions> => {
    const [base, prefs] = await Promise.all([deps.readDeliveryOptions(), readPrefsMap()]);
    const workRouteSource = deps.workRouteRuntime ?? runtime.workRoute;
    return {
      ...base,
      workspaces: [...workspaces],
      focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
      dataDir: runtime.dataDir,
      prefs,
      ...(workRouteSource
        ? {
            getTicketLiveBinding: (workspaceId, ticketKey) => workRouteSource.getTicketLiveBinding(workspaceId, ticketKey),
            listIdleAgentTerminals: (workspaceId) => workRouteSource.listIdleAgentTerminals(workspaceId),
          }
        : {}),
      recordDispatch: async (entry) => {
        if (runtime.workRoute && typeof runtime.workRoute.recordDispatch === 'function') {
          await runtime.workRoute.recordDispatch({
            cwd: entry.cwd,
            workspaceId: entry.workspaceId,
            terminalId: entry.terminalId,
            ...(entry.ticketKey ? { ticketKey: entry.ticketKey } : {}),
            ...(entry.agent ? { agent: entry.agent } : {}),
            ...(entry.title ? { title: entry.title } : {}),
            ...(entry.action ? { action: entry.action } : {}),
          });
        }
        deps.workRouteRuntime?.handleWorkRouteMutated({
          cwd: entry.cwd,
          tool: entry.action === 'worktree' ? 'deck_worktree' : 'deck_dispatch',
          ...(entry.terminalId ? { terminalId: entry.terminalId } : {}),
          ...(entry.agent ? { agent: entry.agent } : {}),
        });
      },
      refreshWorkspaces: async () => {
        const refreshed = await workspaceSync.refreshFromHost().catch(() => null);
        await deps.workRouteRuntime?.syncAndReconcile().catch(() => {});
        refreshStatusBar();
        return refreshed ? [...refreshed.workspaces] : workspaceSync.getWorkspaces();
      },
      onTerminalExited: (_terminalId, workspaceId) => {
        if (workspaceId && deps.workRouteRuntime) {
          void deps.workRouteRuntime.reconcileAgents([workspaceId]).catch(() => {});
        }
      },
      ...(deps.deliveryTracker ? { tracker: deps.deliveryTracker } : {}),
      ...(deps.cliDeps ? { cliDeps: deps.cliDeps } : {}),
      ...(deps.enableCliLaunch ? { enableCliLaunch: true } : {}),
      ...(deps.chatRegistry ? { chatRegistry: deps.chatRegistry } : {}),
      onT1Unconfirmed: () => {
        orca.panels.post('deck.notice', {
          level: 'warning',
          message: '新终端已打开，但提示词可能未送达，请查看终端或重发。',
        });
      },
    };
  };

  on('deck.bootstrap', async (input) => {
    const rawHostLocale = optionalString(asRecord(input), 'locale');
    const normalizedHostLocale = normalizeHostLocale(rawHostLocale);
    if (normalizedHostLocale) {
      deps.onHostLocale?.(normalizedHostLocale);
    }
    const snapshot = workspaceSync.getSnapshot();
    const workspaces = [...snapshot.workspaces];
    const deliveryOpts = await buildDeliveryOptions(workspaces);
    const pendingNavigationIntent = deps.navigationIntent?.consumeForBootstrap() ?? null;
    const evaluationLang = await resolveEvaluationSkillLang();
    const bootstrap: DeckBootstrapData = {
      pluginVersion: deps.pluginVersion,
      coreVersion: deps.coreVersion,
      ipcReady: runtime.ipcServer !== null,
      sqliteAvailable: runtime.assembly.runtime.sqliteAvailable === true,
      dataDir: runtime.dataDir,
      workspaces,
      focusedCwd: snapshot.focusedCwd,
      delivery: await resolveDeliveryTargets(orca, {
        ...deliveryOpts,
        cwd: snapshot.focusedCwd,
      }),
      skills: await listSkillTargets({
        cwd: snapshot.focusedCwd,
        realHomeDir: deps.realHomeDir,
        pluginRoot: deps.pluginRoot,
        defaultAgent: deliveryOpts.defaultAgent,
        installedAgents: await detectInstalledAgentIds(snapshot.focusedCwd),
        lang: evaluationLang,
      }),
      ...(pendingNavigationIntent ? { pendingNavigationIntent } : {}),
    };
    return bootstrap;
  });

  on('deck.deliver.targets', async (input) => {
    const rawCwd = optionalString(asRecord(input), 'cwd');
    const snapshot = workspaceSync.getSnapshot();
    const deliveryOpts = await buildDeliveryOptions(snapshot.workspaces);
    return resolveDeliveryTargets(orca, {
      ...deliveryOpts,
      cwd: rawCwd?.trim() ? rawCwd : snapshot.focusedCwd,
    });
  });

  on('deck.deliver.send', async (input) => {
    const snapshot = workspaceSync.getSnapshot();
    const req = inputOf(chunkStore, input) as DeliverSendRequest;
    const explicitAgent = typeof req?.agent === 'string' ? req.agent.trim() : '';
    if (explicitAgent) {
      const targetCwd = req.cwd?.trim() || snapshot.focusedCwd;
      if (!isTargetWorkspaceRemote({ workspaceId: req.workspaceId, cwd: targetCwd })) {
        await ensureAgentSkillProjection({
          agent: explicitAgent,
          cwd: targetCwd,
          realHomeDir: deps.realHomeDir,
          pluginRoot: deps.pluginRoot,
          pluginVersion: deps.pluginVersion,
          isRemoteWorkspace: false,
        }).catch(() => {});
      }
    }
    const deliveryOpts = await buildDeliveryOptions(snapshot.workspaces);
    return executeDelivery(orca, req, deliveryOpts);
  });

  on('deck.deliver.focus', async (input) => {
    const record = asRecord(input) as unknown as DeliverFocusRequest;
    const terminalId = typeof record.terminalId === 'string' ? record.terminalId.trim() : '';
    if (!terminalId) throw new DeliveryError('terminalId must be a non-empty string');
    const workspaceId = typeof record.workspaceId === 'string' && record.workspaceId.trim() !== ''
      ? record.workspaceId.trim()
      : workspaceSync.getFocusedWorkspaceId();
    return focusTerminal(orca, terminalId, {
      workspaceId,
      onTerminalExited: (_tid, wsId) => {
        if (wsId && deps.workRouteRuntime) {
          void deps.workRouteRuntime.reconcileAgents([wsId]).catch(() => {});
        }
      },
    });
  });

  function findRemoteWorkspace(
    query: { readonly workspaceId?: string; readonly cwd?: string },
  ): RemoteOrcaWorkspaceMeta | null {
    const key = query.workspaceId?.trim() || query.cwd?.trim() || '';
    if (key) {
      const viaController = workspaceSync.findRemoteWorkspace?.(key);
      if (viaController) return viaController;
      const remotes = workspaceSync.getRemoteWorkspaces?.() ?? [];
      const resolved = path.resolve(key);
      const posixNorm = path.posix.normalize(key);
      return remotes.find(
        (r) =>
          r.id === key
          || (r.path !== '' && (r.path === key || path.resolve(r.path) === resolved || path.posix.normalize(r.path) === posixNorm)),
      ) ?? null;
    }
    return workspaceSync.getFocusedRemoteWorkspace?.() ?? null;
  }

  // ---- v0.2 §4.10 / §6.7: Ticket Worktree RPCs ----

  on('deck.worktree.create', async (input) => {
    const record = asRecord(inputOf(chunkStore, input));
    const ticketKey = optionalString(record, 'ticketKey')?.trim() ?? '';
    if (!ticketKey) throw new DeckInvalidParamsError('ticketKey must be a non-empty string');
    const cwd = optionalString(record, 'cwd');
    const workspaceId = optionalString(record, 'workspaceId');
    const title = optionalString(record, 'title');
    const prompt = optionalString(record, 'prompt');
    const agent = optionalString(record, 'agent');
    const baseBranch = optionalString(record, 'baseBranch');
    const surface = optionalString(record, 'surface');
    const model = optionalString(record, 'model');
    const effort = optionalString(record, 'effort');
    const issueUrl = optionalString(record, 'issueUrl');
    if (record.createCopy !== undefined && typeof record.createCopy !== 'boolean') {
      throw new DeckInvalidParamsError('createCopy must be a boolean');
    }
    if (record.autoFocus !== undefined && typeof record.autoFocus !== 'boolean') {
      throw new DeckInvalidParamsError('autoFocus must be a boolean');
    }
    if (record.setup !== undefined && record.setup !== 'skip') {
      throw new DeckInvalidParamsError('setup must be "skip"');
    }
    if (surface !== undefined && surface !== 'auto' && surface !== 'chat' && surface !== 'terminal') {
      throw new DeckInvalidParamsError('surface must be "auto", "chat", or "terminal"');
    }
    const snapshot = workspaceSync.getSnapshot();
    const deliveryOpts = await buildDeliveryOptions(snapshot.workspaces);
    const req: WorktreeCreateRequest = {
      ticketKey,
      ...(cwd?.trim() ? { cwd: cwd.trim() } : (!workspaceId?.trim() && snapshot.focusedCwd ? { cwd: snapshot.focusedCwd } : {})),
      ...(workspaceId?.trim() ? { workspaceId: workspaceId.trim() } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(agent !== undefined ? { agent } : {}),
      ...(baseBranch !== undefined ? { baseBranch } : {}),
      ...(surface !== undefined ? { surface: surface as LaunchSurfaceSetting } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort: effort as EffortLevel } : {}),
      ...(issueUrl !== undefined ? { issueUrl } : {}),
      ...(record.createCopy === true ? { createCopy: true } : {}),
      ...(record.setup === 'skip' ? { setup: 'skip' as const } : {}),
      ...(typeof record.autoFocus === 'boolean' ? { autoFocus: record.autoFocus } : {}),
    };
    const explicitAgent = typeof req.agent === 'string' ? req.agent.trim() : '';
    if (explicitAgent && !isTargetWorkspaceRemote({ workspaceId: req.workspaceId, cwd: req.cwd ?? snapshot.focusedCwd })) {
      await ensureAgentSkillProjection({
        agent: explicitAgent,
        cwd: req.cwd ?? snapshot.focusedCwd,
        realHomeDir: deps.realHomeDir,
        pluginRoot: deps.pluginRoot,
        pluginVersion: deps.pluginVersion,
        isRemoteWorkspace: false,
      }).catch(() => {});
    }
    const remoteWorkspaces = workspaceSync.getRemoteWorkspaces?.();
    return createTicketWorktree(orca, req, {
      ...deliveryOpts,
      ...(remoteWorkspaces && remoteWorkspaces.length > 0 ? { remoteWorkspaces } : {}),
    });
  });

  on('deck.worktree.open', async (input) => {
    const record = asRecord(inputOf(chunkStore, input));
    const workspaceId = optionalString(record, 'workspaceId')?.trim() ?? '';
    if (!workspaceId) throw new DeckInvalidParamsError('workspaceId must be a non-empty string');
    const ticketKey = optionalString(record, 'ticketKey');
    const prompt = optionalString(record, 'prompt');
    const agent = optionalString(record, 'agent');
    const title = optionalString(record, 'title');
    if (record.autoFocus !== undefined && typeof record.autoFocus !== 'boolean') {
      throw new DeckInvalidParamsError('autoFocus must be a boolean');
    }
    if (record.launchIfNoTerminal !== undefined && typeof record.launchIfNoTerminal !== 'boolean') {
      throw new DeckInvalidParamsError('launchIfNoTerminal must be a boolean');
    }
    const snapshot = workspaceSync.getSnapshot();
    const deliveryOpts = await buildDeliveryOptions(snapshot.workspaces);
    const req: WorktreeOpenRequest = {
      workspaceId,
      ...(ticketKey !== undefined ? { ticketKey } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(agent !== undefined ? { agent } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(typeof record.autoFocus === 'boolean' ? { autoFocus: record.autoFocus } : {}),
      ...(typeof record.launchIfNoTerminal === 'boolean' ? { launchIfNoTerminal: record.launchIfNoTerminal } : {}),
    };
    return openTicketWorktree(orca, req, deliveryOpts);
  });

  on('deck.skills.targets', async (input) => {
    const rawCwd = optionalString(asRecord(input), 'cwd');
    const resolvedCwd = rawCwd?.trim() ? path.resolve(rawCwd) : workspaceSync.getFocusedCwd();
    const evaluationLang = await resolveEvaluationSkillLang();
    return listSkillTargets({
      cwd: resolvedCwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      defaultAgent: (await deps.readDeliveryOptions()).defaultAgent,
      installedAgents: await detectInstalledAgentIds(resolvedCwd),
      lang: evaluationLang,
    });
  });

  on('deck.skills.install', async (input) => {
    const record = asRecord(input);
    const rawCwd = optionalString(record, 'cwd');
    const resolvedCwd = rawCwd?.trim() ? path.resolve(rawCwd) : workspaceSync.getFocusedCwd();
    const installedAgents = record.targetId === 'global-shared'
      ? (await detectInstalledAgentIds(resolvedCwd)) ?? [(await resolveEffectiveAgentState(resolvedCwd)).effectiveAgent]
      : undefined;
    const result = await installSkills(record as unknown as SkillsInstallRequest, {
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      pluginVersion: deps.pluginVersion,
      ...(installedAgents ? { installedAgents } : {}),
    });
    const projectionChanged = (result.syncedAgents ?? []).some(
      (item) => item.linkedSkills.length + item.migratedSkills.length > 0,
    );
    if (
      result.copiedSkills.length + result.updatedSkills.length + result.overwrittenSkills.length > 0
      || projectionChanged
    ) {
      const installedCwd =
        result.targetId.startsWith('workspace-') && typeof record.cwd === 'string' && record.cwd.trim() !== ''
          ? path.resolve(record.cwd)
          : undefined;
      assembly.skills.invalidate(installedCwd);
      workspaceSync.notifyChanged(installedCwd ?? workspaceSync.getFocusedCwd() ?? '', 0, ['skills']);
    }
    return result;
  });

  on('deck.skills.agentReadiness', async (input): Promise<AgentSkillReadinessData> => {
    const record = asRecord(inputOf(chunkStore, input)) as unknown as AgentSkillReadinessRequest;
    const rawCwd = optionalString(record as Record<string, unknown>, 'cwd');
    const rawAgent = optionalString(record as Record<string, unknown>, 'agent')?.trim();
    const resolvedCwd = rawCwd?.trim() ? path.resolve(rawCwd) : workspaceSync.getFocusedCwd();
    const [effective, evaluationLang] = await Promise.all([
      resolveEffectiveAgentState(resolvedCwd),
      resolveEvaluationSkillLang(),
    ]);
    const agent = rawAgent || effective.effectiveAgent;
    return inspectAgentSkillReadiness({
      agent,
      cwd: resolvedCwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      defaultAgent: effective.defaultAgent,
      workspaceOverrideAgent: effective.workspaceOverrideAgent,
      effectiveAgent: effective.effectiveAgent,
      effectiveSource: effective.effectiveSource,
      lang: evaluationLang,
    });
  });

  // ---- v0.2 §5.1–§5.3 / §6.7: Onboarding Card state & dismiss RPCs ----

  const buildOnboardingDeps = (): OnboardingDeps => ({
    core,
    runtime,
    workspaceSync,
    realHomeDir: deps.realHomeDir,
    pluginRoot: deps.pluginRoot,
    resolveEffectiveAgent: async (cwd) => (await resolveEffectiveAgentState(cwd)).effectiveAgent,
    ...(deps.onboardingOverrides ?? {}),
  });

  on('deck.onboarding.state', async (input) => {
    const record = asRecord(inputOf(chunkStore, input));
    const rawCwd = optionalString(record, 'cwd');
    const rawLang = optionalString(record, 'lang');
    const rawProjectId = record.projectId === null
      ? null
      : (record.projectId === undefined ? undefined : optionalString(record, 'projectId'));
    const force = record.force === true;
    const acceptedConflicts = Array.isArray(record.acceptedConflicts)
      ? record.acceptedConflicts.filter((item): item is string => typeof item === 'string')
      : undefined;
    const req: OnboardingStateRequest = {
      ...(rawCwd?.trim() ? { cwd: rawCwd.trim() } : {}),
      ...(rawProjectId !== undefined ? { projectId: rawProjectId } : {}),
      ...(force ? { force: true } : {}),
      ...(acceptedConflicts ? { acceptedConflicts } : {}),
      ...(rawLang === 'en' || rawLang === 'zh' ? { lang: rawLang } : {}),
    };
    const state = await evaluateOnboardingState(buildOnboardingDeps(), req);
    if (deps.onboardingWatcher) {
      const focusedCwd = workspaceSync.getFocusedCwd();
      const isFocusedTarget =
        !focusedCwd
        || !state.cwd
        || path.resolve(focusedCwd) === path.resolve(state.cwd);
      if (isFocusedTarget) {
        await deps.onboardingWatcher
          .syncWithOnboardingState(state, { isRemote: isTargetWorkspaceRemote({ cwd: state.cwd }) })
          .catch(() => {});
      }
    }
    return chunkStore.packResponse(state);
  });

  on('deck.onboarding.dismiss', async (input) => {
    const record = asRecord(inputOf(chunkStore, input));
    if (typeof record.dismiss !== 'boolean') {
      throw new DeckInvalidParamsError('dismiss must be a boolean');
    }
    const rawCwd = optionalString(record, 'cwd');
    const rawProjectId = record.projectId === null
      ? null
      : (record.projectId === undefined ? undefined : optionalString(record, 'projectId'));
    const stageHash = optionalString(record, 'stageHash');
    const req: OnboardingDismissRequest = {
      ...(rawCwd?.trim() ? { cwd: rawCwd.trim() } : {}),
      ...(rawProjectId !== undefined ? { projectId: rawProjectId } : {}),
      dismiss: record.dismiss,
      ...(stageHash !== undefined ? { stageHash } : {}),
    };
    const result = await setOnboardingDismissed(buildOnboardingDeps(), req);
    if (req.dismiss === true && result.ok) {
      deps.onboardingWatcher?.handleDismissed(rawCwd ?? workspaceSync.getFocusedCwd());
    }
    return result;
  });

  // ---- v0.2 §6.7: WorkRoute RPCs + Navigation Intent Ack ----

  on('deck.workroute.snapshot', async (input) => {
    const record = asRecord(inputOf(chunkStore, input));
    const rawCwd = optionalString(record, 'cwd');
    const cwd = rawCwd?.trim() ? rawCwd.trim() : undefined;
    const reconcile = record.reconcile !== false;
    let snapshot: WorkRouteSnapshotData;
    if (deps.workRouteRuntime) {
      if (reconcile) await deps.workRouteRuntime.reconcileScope(cwd);
      snapshot = await deps.workRouteRuntime.getSnapshot(cwd);
    } else if (runtime.workRoute) {
      const effectiveCwd = cwd ?? workspaceSync.getFocusedCwd();
      const focusedWorkspaceId = cwd === undefined ? workspaceSync.getFocusedWorkspaceId() : null;
      snapshot = await runtime.workRoute.snapshot({ cwd: effectiveCwd, focusedWorkspaceId });
    } else {
      snapshot = {
        at: Date.now(),
        workspaceId: workspaceSync.getFocusedWorkspaceId?.() ?? null,
        workspaceName: '',
        rootKey: '',
        liveStatusAvailable: false,
        tickets: [],
        counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
        idleTerminals: [],
      };
    }
    return chunkStore.packResponse(snapshot);
  });

  on('deck.workroute.focus', async (input): Promise<WorkRouteFocusResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const terminalId = optionalString(record, 'terminalId')?.trim() ?? '';
    if (!terminalId) throw new DeckInvalidParamsError('terminalId must be a non-empty string');
    const ticketKey = optionalString(record, 'ticketKey');
    const workspaceId = optionalString(record, 'workspaceId');
    if (!deps.workRouteRuntime) {
      return { ok: false, focused: false, terminalId, status: 'unavailable', message: 'WorkRoute runtime is unavailable' };
    }
    const req: WorkRouteFocusRequest = {
      terminalId,
      ...(ticketKey ? { ticketKey } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
    return deps.workRouteRuntime.focusTerminal(req);
  });

  on('deck.workroute.reopen', async (input): Promise<WorkRouteReopenResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const action = optionalString(record, 'action');
    if (action !== 'openWorkspace' && action !== 'newSession') {
      throw new DeckInvalidParamsError("action must be 'openWorkspace' or 'newSession'");
    }
    const ticketKey = optionalString(record, 'ticketKey')?.trim() ?? '';
    if (!ticketKey) throw new DeckInvalidParamsError('ticketKey must be a non-empty string');
    const workspaceId = optionalString(record, 'workspaceId');
    const cwd = optionalString(record, 'cwd');
    const title = optionalString(record, 'title');
    const agent = optionalString(record, 'agent');
    const prompt = optionalString(record, 'prompt');
    if (!deps.workRouteRuntime) {
      return { ok: false, action, ticketKey, status: 'unavailable', message: 'WorkRoute runtime is unavailable' };
    }
    const delivery = await deps.readDeliveryOptions().catch(() => null);
    const req: WorkRouteReopenRequest = {
      action,
      ticketKey,
      ...(workspaceId ? { workspaceId } : {}),
      ...(cwd ? { cwd } : {}),
      ...(title ? { title } : {}),
      ...(agent ? { agent } : {}),
      ...(prompt ? { prompt } : {}),
    };
    return deps.workRouteRuntime.reopenTicket(req, {
      defaultAgent: delivery?.defaultAgent,
      autoFocus: true,
    });
  });

  on('deck.workroute.dismiss', async (input): Promise<WorkRouteDismissResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const ticketKey = optionalString(record, 'ticketKey')?.trim() ?? '';
    if (!ticketKey) throw new DeckInvalidParamsError('ticketKey must be a non-empty string');
    const cwd = optionalString(record, 'cwd');
    if (!deps.workRouteRuntime) {
      return { ok: false, ticketKey, dismissed: false, message: 'WorkRoute runtime is unavailable' };
    }
    return deps.workRouteRuntime.dismissTicket(ticketKey, cwd);
  });

  on('deck.workroute.release', async (input): Promise<WorkRouteReleaseResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const ticketKey = optionalString(record, 'ticketKey')?.trim() ?? '';
    if (!ticketKey) throw new DeckInvalidParamsError('ticketKey must be a non-empty string');
    const cwd = optionalString(record, 'cwd');
    if (!deps.workRouteRuntime) {
      return { ok: false, ticketKey, released: false, message: 'WorkRoute runtime is unavailable' };
    }
    return deps.workRouteRuntime.releaseTicket(ticketKey, cwd);
  });

  on('deck.workroute.resume', async (input): Promise<WorkRouteResumeResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const ticketKey = optionalString(record, 'ticketKey')?.trim() ?? '';
    if (!ticketKey) throw new DeckInvalidParamsError('ticketKey must be a non-empty string');
    const cwd = optionalString(record, 'cwd');
    const workspaceId = optionalString(record, 'workspaceId');
    if (!deps.workRouteRuntime) {
      return { ok: false, ticketKey, status: 'unavailable', message: 'WorkRoute runtime is unavailable' };
    }
    const delivery = await deps.readDeliveryOptions().catch(() => null);
    const req: WorkRouteResumeRequest = {
      ticketKey,
      ...(cwd ? { cwd } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
    return deps.workRouteRuntime.resumeTicket(req, {
      autoFocus: delivery?.dispatchAutoFocus !== false,
    });
  });

  // ---- v0.3: Agent Catalog, Chat T3c, Orchestration Console, Reference & Checks ----

  on('deck.agents.catalog', async (input): Promise<AgentCatalogData> => {
    const record = asRecord(inputOf(chunkStore, input)) as unknown as AgentCatalogRequest;
    const rawCwd = optionalString(record as Record<string, unknown>, 'cwd');
    const requestedAgent = optionalString(record as Record<string, unknown>, 'agent')?.trim() ?? '';
    const includeModels = record.includeModels !== false;
    const snapshot = workspaceSync.getSnapshot();
    const targetCwd = rawCwd?.trim() || snapshot.focusedCwd;
    const effective = await resolveEffectiveAgentState(targetCwd);
    const targetWs = targetCwd
      ? snapshot.workspaces.find((w) => path.resolve(w.path) === path.resolve(targetCwd))
      : undefined;

    const remoteTarget = !targetWs ? findRemoteWorkspace({ cwd: rawCwd?.trim() }) : null;
    const remoteHostId = targetWs && !isLocalHostId(targetWs.hostId)
      ? String(targetWs.hostId)
      : remoteTarget?.hostId ?? null;
    if (remoteHostId) {
      const selected = requestedAgent || effective.effectiveAgent;
      return {
        available: false,
        agents: [],
        selectedAgent: selected,
        models: [],
        defaultAgent: effective.defaultAgent,
        workspaceOverrideAgent: effective.workspaceOverrideAgent,
        effectiveAgent: effective.effectiveAgent,
        effectiveSource: effective.effectiveSource,
        detail: `远端工作区（${remoteHostId}）暂不支持本机 CLI 探测已安装 Agent`,
      };
    }

    const installed = await listInstalledAgentsViaCli({ worktreePath: targetCwd }, deps.cliDeps);
    if (!installed.ok) {
      const selected = requestedAgent || effective.effectiveAgent;
      return {
        available: false,
        agents: [],
        selectedAgent: selected,
        models: [],
        defaultAgent: effective.defaultAgent,
        workspaceOverrideAgent: effective.workspaceOverrideAgent,
        effectiveAgent: effective.effectiveAgent,
        effectiveSource: effective.effectiveSource,
        detail: installed.message,
      };
    }

    const defaultInstalled = installed.agents.find((a) => a.isDefault)?.id ?? installed.agents[0]?.id ?? 'claude';
    const selectedAgent = requestedAgent || effective.effectiveAgent || defaultInstalled;
    let models: AgentCatalogData['models'] = [];
    let origin: string | undefined;
    if (includeModels && selectedAgent) {
      const modelRes = await listAgentModelsViaCli({ agent: selectedAgent, worktreePath: targetCwd }, deps.cliDeps);
      if (modelRes.ok) {
        models = modelRes.models;
        origin = modelRes.origin;
      }
    }
    return {
      available: true,
      agents: installed.agents,
      selectedAgent,
      models,
      defaultAgent: effective.defaultAgent,
      workspaceOverrideAgent: effective.workspaceOverrideAgent,
      effectiveAgent: effective.effectiveAgent,
      effectiveSource: effective.effectiveSource,
      ...(origin ? { origin } : {}),
    };
  });

  on('deck.agents.setDefault', async (input): Promise<AgentSetDefaultResult> => {
    const record = asRecord(inputOf(chunkStore, input)) as unknown as AgentSetDefaultRequest;
    const rawAgent = optionalString(record as Record<string, unknown>, 'agent');
    const agent = typeof rawAgent === 'string' ? rawAgent.trim() : '';
    if (!agent || agent.length > 64 || /[\x00-\x1f\x7f\s]/.test(agent)) {
      throw new DeckInvalidParamsError('agent must be a non-empty identifier without whitespace or control characters');
    }
    const rawCwd = optionalString(record as Record<string, unknown>, 'cwd');
    const targetCwd = rawCwd?.trim() || workspaceSync.getFocusedCwd();
    if (!orca.settings?.set) {
      return {
        ok: false,
        defaultAgent: agent,
        effectiveAgent: agent,
        effectiveSource: 'fallback',
        workspaceOverrideAgent: null,
        message: 'Orca host settings API is unavailable',
      };
    }
    const saved = await writeDefaultAgentSetting(orca as Pick<OrcaWorkerApi, 'settings'>, agent);
    const effective = await resolveEffectiveAgentState(targetCwd, saved);
    const isRemote = isTargetWorkspaceRemote({ cwd: targetCwd });
    const autoProjection = await ensureAgentSkillProjection({
      agent: effective.effectiveAgent,
      cwd: targetCwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      pluginVersion: deps.pluginVersion,
      isRemoteWorkspace: isRemote,
    });
    if (targetCwd) {
      workspaceSync.notifyChanged(targetCwd, 0, ['checks', 'skills']);
    }
    return {
      ok: true,
      defaultAgent: saved,
      effectiveAgent: effective.effectiveAgent,
      effectiveSource: effective.effectiveSource,
      workspaceOverrideAgent: effective.workspaceOverrideAgent,
      autoProjection,
    };
  });

  on('deck.chat.send', async (input): Promise<ChatSendResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as ChatSendRequest;
    if (!deps.chatRegistry) {
      return { ok: false, status: 'not_found', message: 'Chat registry is unavailable' };
    }
    const snapshot = workspaceSync.getSnapshot();
    return executeChatSend(req, {
      workspaces: snapshot.workspaces,
      chatRegistry: deps.chatRegistry,
      dataDir: runtime.dataDir,
      cliDeps: deps.cliDeps,
      recordDispatch: async (rec) => {
        if (!runtime.workRoute) return;
        runtime.workRoute.recordDispatch(rec);
        await runtime.workRoute.flushBindings().catch(() => {});
      },
    });
  });

  on('deck.orchestration.launch', async (input): Promise<OrchestrationLaunchResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as OrchestrationLaunchRequest;
    if (!deps.orchestration) {
      return { ok: false, status: 'relay_failed', message: 'Orchestration service is unavailable' };
    }
    return deps.orchestration.launch(req);
  });

  on('deck.orchestration.snapshot', async (input) => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as OrchestrationSnapshotRequest;
    const data: OrchestrationSnapshotData = deps.orchestration
      ? await deps.orchestration.snapshot(req)
      : { at: Date.now(), available: false, runs: [], totalActiveWorkers: 0, totalPendingGates: 0, tarDetected: false, detail: 'Orchestration service is unavailable' };
    return chunkStore.packResponse(data);
  });

  on('deck.orchestration.workerRead', async (input) => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as OrchestrationWorkerReadRequest;
    const data: OrchestrationWorkerReadResult = deps.orchestration
      ? await deps.orchestration.workerRead(req)
      : { ok: false, dispatchId: String(req?.dispatchId ?? ''), messages: [], message: 'Orchestration service is unavailable' };
    return chunkStore.packResponse(data);
  });

  on('deck.orchestration.workerStop', async (input): Promise<OrchestrationWorkerActionResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const dispatchId = optionalString(record, 'dispatchId')?.trim() ?? '';
    if (!dispatchId) throw new DeckInvalidParamsError('dispatchId must be a non-empty string');
    if (!deps.orchestration) {
      return { ok: false, dispatchId, action: 'stop', status: 'unavailable', message: 'Orchestration service is unavailable' };
    }
    return deps.orchestration.workerStop(dispatchId);
  });

  on('deck.orchestration.workerRelease', async (input): Promise<OrchestrationWorkerActionResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const dispatchId = optionalString(record, 'dispatchId')?.trim() ?? '';
    if (!dispatchId) throw new DeckInvalidParamsError('dispatchId must be a non-empty string');
    if (!deps.orchestration) {
      return { ok: false, dispatchId, action: 'release', status: 'unavailable', message: 'Orchestration service is unavailable' };
    }
    return deps.orchestration.workerRelease(dispatchId);
  });

  on('deck.orchestration.steer', async (input): Promise<OrchestrationSteerResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as OrchestrationSteerRequest;
    if (!deps.orchestration) {
      return { ok: false, status: 'relay_failed', runId: String(req?.runId ?? ''), message: 'Orchestration service is unavailable' };
    }
    return deps.orchestration.steer(req);
  });

  on('deck.reference.attach', async (input): Promise<ReferenceAttachResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as ReferenceAttachRequest;
    const url = optionalString(req as unknown as Record<string, unknown>, 'url')?.trim() ?? '';
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, status: 'invalid_url', url, message: '仅支持 http(s) Issue 或 PR/MR 链接' };
    }
    const snapshot = workspaceSync.getSnapshot();
    const rawWsId = optionalString(req as unknown as Record<string, unknown>, 'workspaceId')?.trim();
    const rawCwd = optionalString(req as unknown as Record<string, unknown>, 'cwd')?.trim();
    const ws = rawWsId
      ? snapshot.workspaces.find((w) => w.id === rawWsId)
      : rawCwd
        ? snapshot.workspaces.find((w) => path.resolve(w.path) === path.resolve(rawCwd))
        : snapshot.workspaces.find((w) => w.id === workspaceSync.getFocusedWorkspaceId());
    if (!ws) {
      const remoteWs = findRemoteWorkspace({ workspaceId: rawWsId, cwd: rawCwd });
      if (remoteWs) {
        return {
          ok: false,
          status: 'remote_host',
          url,
          message: `远端工作区（${remoteWs.hostId}）暂不支持本地 CLI 挂接引用`,
        };
      }
      return { ok: false, status: 'relay_failed', url, message: '未找到目标 Orca 工作区' };
    }
    if (!isLocalHostId(ws.hostId)) {
      return { ok: false, status: 'remote_host', url, message: `远端工作区（${String(ws.hostId)}）暂不支持本地 CLI 挂接引用` };
    }
    const res = await attachReferenceViaCli({ worktreeSelector: `path:${ws.path}`, url, hostId: ws.hostId }, deps.cliDeps);
    if (!res.ok) {
      return { ok: false, status: 'relay_failed', url, message: res.message };
    }
    if (deps.workRouteRuntime) {
      void deps.workRouteRuntime.syncCliSources().catch(() => {});
    }
    return { ok: true, status: 'attached', url, message: '已挂接到 Orca 工作区，PR/Issue 关联与 Checks 面板将同步刷新' };
  });

  on('deck.desktop.openChecks', async (input): Promise<OpenChecksResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as OpenChecksRequest;
    const snapshot = workspaceSync.getSnapshot();
    return openOrcaChecksPanel(
      {
        orca,
        workspaces: snapshot.workspaces,
        focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
      },
      req,
    );
  });

  on('deck.checks.vmDoctor', async (input): Promise<VmEnvDoctorResult> => {
    const req = asRecord(inputOf(chunkStore, input)) as unknown as VmEnvDoctorRequest;
    const snapshot = workspaceSync.getSnapshot();
    const rawCwd = optionalString(req as unknown as Record<string, unknown>, 'cwd')?.trim();
    const ws = rawCwd
      ? snapshot.workspaces.find((w) => path.resolve(w.path) === path.resolve(rawCwd))
      : snapshot.workspaces.find((w) => w.id === workspaceSync.getFocusedWorkspaceId());
    const remoteWs = !ws ? findRemoteWorkspace({ cwd: rawCwd }) : null;
    const remoteHostId = ws && !isLocalHostId(ws.hostId)
      ? String(ws.hostId)
      : remoteWs?.hostId ?? null;
    if (remoteHostId) {
      return {
        ok: false,
        status: 'unavailable',
        summary: `远端工作区（${remoteHostId}）暂不支持在本机运行 orca vm env doctor，请在该宿主机直接执行`,
      };
    }
    const targetCwd = ws?.path ?? rawCwd ?? snapshot.focusedCwd ?? undefined;
    const res = await runVmEnvDoctorViaCli({ cwd: targetCwd, hostId: ws?.hostId }, deps.cliDeps);
    if (!res.ok) {
      return { ok: false, status: 'unavailable', summary: res.message };
    }
    const summarized = summarizeVmEnvDoctor(res.result);
    return {
      ok: true,
      status: summarized.status,
      summary: summarized.summary,
      checks: summarized.checks,
      raw: res.result,
    };
  });

  on('deck.intent.ack', async (input): Promise<NavigationIntentAckResult> => {
    const record = asRecord(inputOf(chunkStore, input));
    const id = optionalString(record, 'id')?.trim() ?? '';
    if (!id) throw new DeckInvalidParamsError('id must be a non-empty string');
    const acked = deps.navigationIntent ? deps.navigationIntent.ack(id) : false;
    return { acked, id };
  });

  on('deck.chunk.read', async (input) => {
    const record = asRecord(input);
    if (typeof record.id !== 'string' || record.id === '') throw new DeckInvalidParamsError('id must be a non-empty string');
    if (!Number.isInteger(record.index) || (record.index as number) < 0) {
      throw new DeckInvalidParamsError('index must be a non-negative integer');
    }
    try {
      return chunkStore.readChunk({ id: record.id, index: record.index as number });
    } catch (err) {
      if (err instanceof DeckChunkError) return null;
      throw err;
    }
  });

  on('deck.chunk.begin', async (input) => {
    const record = asRecord(input);
    if (!Number.isInteger(record.bytes) || (record.bytes as number) <= 0) {
      throw new DeckInvalidParamsError('bytes must be a positive integer');
    }
    return chunkStore.beginInput({ bytes: record.bytes as number });
  });

  on('deck.chunk.append', async (input) => {
    const record = asRecord(input);
    if (typeof record.id !== 'string' || record.id === '') throw new DeckInvalidParamsError('id must be a non-empty string');
    if (!Number.isInteger(record.index) || (record.index as number) < 0) throw new DeckInvalidParamsError('index must be a non-negative integer');
    if (typeof record.text !== 'string') throw new DeckInvalidParamsError('text must be a string');
    return chunkStore.appendInput({ id: record.id, index: record.index as number, text: record.text });
  });

  if (disposables.length !== DECK_RPC_HANDLER_COUNT) {
    throw new Error(`deck RPC router registered ${disposables.length} handlers, expected ${DECK_RPC_HANDLER_COUNT}`);
  }
  return disposables;
}
