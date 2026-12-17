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
  ChangedDomain,
  DeckBootstrapData,
  DeliverFocusRequest,
  DeliverSendRequest,
  MaybeChunkedInput,
  MaybeChunkedOutput,
  NavigationIntentAckResult,
  OnboardingDismissRequest,
  OnboardingStateRequest,
  SkillLang,
  SkillsInstallRequest,
  WorkRouteDismissResult,
  WorkRouteFocusRequest,
  WorkRouteFocusResult,
  WorkRouteReleaseResult,
  WorkRouteReopenRequest,
  WorkRouteReopenResult,
  WorkRouteSnapshotData,
  WorktreeCreateRequest,
  WorktreeOpenRequest,
} from './orca-types.ts';
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts';
import { openFileInEditor } from './desktop-actions.ts';
import type { DeliveryOptions, DeliveryTracker } from './delivery.ts';
import { DeliveryError, executeDelivery, focusTerminal, resolveDeliveryTargets } from './delivery.ts';
import type { NavigationIntentController } from './navigation-intent.ts';
import type { SendTerminalPromptDeps } from './orca-cli.ts';
import type { OnboardingDeps } from './onboarding.ts';
import { evaluateOnboardingState, setOnboardingDismissed } from './onboarding.ts';
import type { RpcChunkStore } from './rpc-chunk.ts';
import { DeckChunkError, resolveChunkedInput } from './rpc-chunk.ts';
import { SkillInstallerError, installSkills, listSkillStatuses, listSkillTargets } from './skill-installer.ts';
import type { WorkRouteRuntime } from './work-route-runtime.ts';
import { createTicketWorktree, openTicketWorktree } from './worktree.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';

export const LOCALE_PREF_KEY = 'matt-deck:locale';
/** All 35 WEB_ROUTES from the deck contract + 19 Orca additions (v0.2 §6.7: +deliver.focus, +worktree.{create,open}, +WorkRoute & nav intent, +onboarding). */
export const DECK_RPC_HANDLER_COUNT = 54;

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
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'> & { readonly grantedCapabilities?: readonly string[] };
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
  readonly onboardingOverrides?: Partial<Pick<OnboardingDeps, 'isIpcReady' | 'isSqliteAvailable' | 'probeBackendCli' | 'now'>>;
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

  on('deck.skills.list', async (input) => {
    try {
      const record = asRecord(inputOf(chunkStore, input));
      const scoped = await requireExistingCwd(record?.cwd);
      if (!scoped.ok) return scoped.err;
      // `lang` is the installer's skill language only; the panel UI locale never reaches this call.
      const listed = await listSkillStatuses({
        cwd: scoped.cwd,
        lang: record?.lang as SkillLang | undefined,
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
    (req) => {
      if (req.key === LOCALE_PREF_KEY) refreshStatusBar();
    },
  );

  passthrough('deck.prefs.remove', (req: PrefsRemoveRequest) => services.settingsLogs.removePrefs(req));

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

  const readPrefsMap = async (): Promise<Record<string, string>> => {
    try {
      const res = await services.settingsLogs.getPrefs();
      return res.ok ? res.data.prefs : {};
    } catch {
      return {};
    }
  };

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
      onT1Unconfirmed: () => {
        orca.panels.post('deck.notice', {
          level: 'warning',
          message: '新终端已打开，但提示词可能未送达，请查看终端或重发。',
        });
      },
    };
  };

  on('deck.bootstrap', async (input) => {
    optionalString(asRecord(input), 'locale');
    const snapshot = workspaceSync.getSnapshot();
    const workspaces = [...snapshot.workspaces];
    const deliveryOpts = await buildDeliveryOptions(workspaces);
    const pendingNavigationIntent = deps.navigationIntent?.consumeForBootstrap() ?? null;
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
    const deliveryOpts = await buildDeliveryOptions(snapshot.workspaces);
    return executeDelivery(orca, inputOf(chunkStore, input) as DeliverSendRequest, deliveryOpts);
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
    if (record.createCopy !== undefined && typeof record.createCopy !== 'boolean') {
      throw new DeckInvalidParamsError('createCopy must be a boolean');
    }
    if (record.autoFocus !== undefined && typeof record.autoFocus !== 'boolean') {
      throw new DeckInvalidParamsError('autoFocus must be a boolean');
    }
    if (record.setup !== undefined && record.setup !== 'skip') {
      throw new DeckInvalidParamsError('setup must be "skip"');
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
      ...(record.createCopy === true ? { createCopy: true } : {}),
      ...(record.setup === 'skip' ? { setup: 'skip' as const } : {}),
      ...(typeof record.autoFocus === 'boolean' ? { autoFocus: record.autoFocus } : {}),
    };
    return createTicketWorktree(orca, req, deliveryOpts);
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
    return listSkillTargets({
      cwd: rawCwd?.trim() ? path.resolve(rawCwd) : workspaceSync.getFocusedCwd(),
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      defaultAgent: (await deps.readDeliveryOptions()).defaultAgent,
    });
  });

  on('deck.skills.install', async (input) => {
    const record = asRecord(input);
    const result = await installSkills(record as unknown as SkillsInstallRequest, {
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      pluginVersion: deps.pluginVersion,
    });
    if (result.copiedSkills.length + result.updatedSkills.length + result.overwrittenSkills.length > 0) {
      const installedCwd =
        result.targetId.startsWith('workspace-') && typeof record.cwd === 'string' && record.cwd.trim() !== ''
          ? path.resolve(record.cwd)
          : undefined;
      assembly.skills.invalidate(installedCwd);
      workspaceSync.notifyChanged(installedCwd ?? workspaceSync.getFocusedCwd() ?? '', 0, ['skills']);
    }
    return result;
  });

  // ---- v0.2 §5.1–§5.3 / §6.7: Onboarding Card state & dismiss RPCs ----

  const buildOnboardingDeps = (): OnboardingDeps => ({
    core,
    runtime,
    workspaceSync,
    realHomeDir: deps.realHomeDir,
    pluginRoot: deps.pluginRoot,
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
    return setOnboardingDismissed(buildOnboardingDeps(), req);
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
