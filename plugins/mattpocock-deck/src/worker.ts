import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Disposable, OrcaWorkerApi } from 'orca/worker';
import { createChatRegistry } from './chat-registry.ts';
import type { ChatRegistry } from './chat-registry.ts';
import type { CreateDeckCoreOptions, DeckCoreModule, DeckCoreRuntime } from './core-facade.ts';
import { loadDeckCoreModule, loadDeckCoreRuntime } from './core-facade.ts';
import { dataDirPointerPath, defaultDataDir, resolveDataDir, resolveRealHomeDir, syncDataDirPointer } from './data-dir.ts';
import { cleanupOldPromptFiles, createDeliveryTracker, readWorkspaceDispatchOverride } from './delivery.ts';
import type { DeliveryTracker } from './delivery.ts';
import {
  DEFAULT_AGENT_SETTING_KEY,
  DELIVERY_MODE_SETTING_KEY,
  NOTIFICATIONS_ENABLED_SETTING_KEY,
  readDeliveryOptions,
  readDeliverySettings,
  writeBackDeliveryMode,
} from './delivery-options.ts';
import { syncMcpServerBundle } from './mcp-sync.ts';
import type { NavigationIntentController } from './navigation-intent.ts';
import { createNavigationIntentController } from './navigation-intent.ts';
import { createNotificationController } from './notifications.ts';
import type { NotificationController } from './notifications.ts';
import { createOnboardingFileWatcher } from './onboarding.ts';
import type { OnboardingFileWatcher } from './onboarding.ts';
import { cleanupOldOrchestrationBriefs, createOrchestrationService } from './orchestration.ts';
import type { OrchestrationService } from './orchestration.ts';
import { isLocalHostId } from './orca-cli.ts';
import type { DeckNoticeEvent, StatusBarCountsSnapshot } from './orca-types.ts';
import { createRpcChunkStore } from './rpc-chunk.ts';
import type { RpcChunkStore } from './rpc-chunk.ts';
import { createInFlightTracker, LOCALE_PREF_KEY, registerDeckRpcHandlers } from './rpc-router.ts';
import type { InFlightTracker } from './rpc-router.ts';
import { ensureAgentSkillProjection } from './skill-installer.ts';
import type { EnvHintController, StatusBarLocale } from './status-bar.ts';
import { createEnvHintController, syncStatusBar } from './status-bar.ts';
import { createWorkRouteRuntime } from './work-route-runtime.ts';
import type { WorkRouteRuntime } from './work-route-runtime.ts';
import { createWorkspaceSync } from './workspace-sync.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';

interface WorkerState {
  readonly orca: OrcaWorkerApi;
  readonly runtime: DeckCoreRuntime;
  readonly workspaceSync: WorkspaceSyncController;
  readonly workRouteRuntime: WorkRouteRuntime;
  readonly deliveryTracker: DeliveryTracker;
  readonly chatRegistry: ChatRegistry;
  readonly notifications: NotificationController;
  readonly orchestration: OrchestrationService;
  readonly orchestrationWatcher: OrchestrationBackgroundWatcher;
  readonly onboardingWatcher: OnboardingFileWatcher;
  readonly navigationIntent: NavigationIntentController;
  readonly envHint: EnvHintController;
  readonly chunkStore: RpcChunkStore;
  readonly inFlight: InFlightTracker;
  readonly disposables: Disposable[];
  refreshStatusBar: () => Promise<void>;
}

const FALLBACK_VERSION = '0.0.0';
const NO_FOCUS_ZH = 'MattPocock Deck：当前没有聚焦的本地工作区';
const NO_FOCUS_EN = 'MattPocock Deck: no local workspace is focused';
// Orca allows 2 s for deactivate; this is the most it spends waiting for work that is still running.
const SETTLE_BUDGET_MS = 400;
// Orca enforces a 10 s activation timeout; remote gh/glab/tea preflight probes must not block readiness.
const STARTUP_STATUS_BUDGET_MS = 1000;
export const ORCHESTRATION_BG_WATCH_INTERVAL_MS = 15_000;
export const ORCHESTRATION_BG_IDLE_LIMIT = 2;

export interface OrchestrationBackgroundWatcherDeps {
  readonly orchestration: Pick<OrchestrationService, 'snapshot' | 'hasBackgroundWatchNeed'>;
  readonly isEnabled: () => boolean | Promise<boolean>;
  readonly intervalMs?: number;
  readonly idleSleepLimit?: number;
}

export interface OrchestrationBackgroundWatcher {
  wake(): void;
  stop(): void;
  probeOnce(): Promise<void>;
  tick(): Promise<void>;
  isWatching(): boolean;
  dispose(): void;
}

function resolveOrchestrationWatchIntervalMs(): number {
  const raw = process.env.ORCA_MPD_ORCH_WATCH_INTERVAL_MS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 25) {
      return Math.floor(parsed);
    }
  }
  return ORCHESTRATION_BG_WATCH_INTERVAL_MS;
}

/**
 * Fix-3 N1: Worker-side low-frequency background orchestration watcher.
 * Polls read-only `orchestration.snapshot()` when notifications are enabled and
 * there is an active run or a recent coordinator launch, then auto-sleeps after
 * `idleSleepLimit` (default 2) consecutive idle ticks to avoid burning CLI calls.
 */
export function createOrchestrationBackgroundWatcher(
  deps: OrchestrationBackgroundWatcherDeps,
): OrchestrationBackgroundWatcher {
  const intervalMs =
    typeof deps.intervalMs === 'number' && Number.isFinite(deps.intervalMs) && deps.intervalMs > 0
      ? Math.floor(deps.intervalMs)
      : ORCHESTRATION_BG_WATCH_INTERVAL_MS;
  const idleSleepLimit =
    typeof deps.idleSleepLimit === 'number' && Number.isFinite(deps.idleSleepLimit) && deps.idleSleepLimit > 0
      ? Math.floor(deps.idleSleepLimit)
      : ORCHESTRATION_BG_IDLE_LIMIT;

  let timer: ReturnType<typeof setInterval> | null = null;
  let consecutiveIdle = 0;
  let inFlight = false;
  let disposed = false;

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function startTimer(): void {
    if (disposed || timer !== null) return;
    timer = setInterval(() => {
      void tick();
    }, intervalMs);
    timer.unref?.();
  }

  async function tick(): Promise<void> {
    if (disposed || inFlight) return;
    inFlight = true;
    try {
      const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false);
      if (disposed || !enabled) {
        consecutiveIdle = 0;
        stopTimer();
        return;
      }
      if (!deps.orchestration.hasBackgroundWatchNeed() && consecutiveIdle === 0) {
        stopTimer();
        return;
      }
      const snap = await deps.orchestration.snapshot().catch(() => null);
      if (disposed) {
        stopTimer();
        return;
      }
      if (snap?.available && deps.orchestration.hasBackgroundWatchNeed()) {
        consecutiveIdle = 0;
      } else {
        consecutiveIdle += 1;
        if (consecutiveIdle >= idleSleepLimit) {
          stopTimer();
        }
      }
    } finally {
      inFlight = false;
    }
  }

  async function probeOnce(): Promise<void> {
    if (disposed || inFlight) return;
    inFlight = true;
    try {
      const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false);
      if (disposed || !enabled) return;
      const snap = await deps.orchestration.snapshot().catch(() => null);
      if (disposed || !snap?.available) return;
      if (deps.orchestration.hasBackgroundWatchNeed()) {
        consecutiveIdle = 0;
        startTimer();
      }
    } finally {
      inFlight = false;
    }
  }

  function wake(): void {
    if (disposed) return;
    consecutiveIdle = 0;
    if (!deps.orchestration.hasBackgroundWatchNeed()) return;
    try {
      const maybe = deps.isEnabled();
      if (maybe === true) {
        startTimer();
        return;
      }
      if (maybe && typeof (maybe as Promise<boolean>).then === 'function') {
        void (maybe as Promise<boolean>)
          .then((enabled) => {
            if (!disposed && enabled && deps.orchestration.hasBackgroundWatchNeed()) {
              startTimer();
            }
          })
          .catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  function stop(): void {
    consecutiveIdle = 0;
    stopTimer();
  }

  function dispose(): void {
    disposed = true;
    consecutiveIdle = 0;
    stopTimer();
  }

  return {
    wake,
    stop,
    probeOnce,
    tick,
    isWatching: () => timer !== null,
    dispose,
  };
}
const EMPTY_COUNTS: StatusBarCountsSnapshot = Object.freeze({
  cwd: null,
  workspaceName: '',
  backendId: null,
  ready: 0,
  bugs: 0,
  diagnostics: 0,
  checksPassed: 0,
  checksTotal: 0,
  degraded: false,
});

let state: WorkerState | null = null;

export function resolvePluginRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

async function readPluginVersion(pluginRoot: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(pluginRoot, 'orca-plugin.json'), 'utf8');
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof version === 'string' && version !== '' ? version : FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
}

// The core bundle carries no version string, so its content digest names the running build.
async function readCoreVersion(pluginRoot: string): Promise<string> {
  const bundle = await fs.readFile(path.join(pluginRoot, 'bundle', 'core.mjs'));
  return `sha256-${crypto.createHash('sha256').update(bundle).digest('hex').slice(0, 12)}`;
}

async function readLocale(
  runtime: DeckCoreRuntime,
  cachedHostLocale: StatusBarLocale | null = null,
): Promise<StatusBarLocale> {
  try {
    const res = await runtime.services.settingsLogs.getPrefs();
    if (res.ok) {
      const pref = res.data.prefs[LOCALE_PREF_KEY];
      if (pref === 'en') return 'en';
      if (pref === 'zh') return 'zh';
    }
  } catch {
    // fall through to cachedHostLocale
  }
  return cachedHostLocale ?? 'zh';
}

async function readCounts(runtime: DeckCoreRuntime, cwd: string | null): Promise<StatusBarCountsSnapshot> {
  if (!cwd) return EMPTY_COUNTS;
  try {
    const res = await runtime.readStatusBar({ cwd });
    if (!res.ok) return { ...EMPTY_COUNTS, cwd, degraded: true };
    const counts = res.data.counts;
    return {
      cwd: res.data.cwd || cwd,
      workspaceName: res.data.workspaceName,
      backendId: res.data.backendId,
      ready: counts.ready,
      bugs: counts.bugs,
      diagnostics: counts.diagnostics,
      checksPassed: counts.checksPassed,
      checksTotal: counts.checksTotal,
      degraded: res.data.degraded === true,
    };
  } catch {
    return { ...EMPTY_COUNTS, cwd, degraded: true };
  }
}

function announce(current: WorkerState, level: DeckNoticeEvent['level'], message: string, action?: DeckNoticeEvent['action']): string {
  const notice: DeckNoticeEvent = { level, message, ...(action ? { action } : {}) };
  current.orca.panels.post('deck.notice', notice);
  return message;
}

const headlessOpenLogDir = async (): Promise<{ opened: boolean }> => ({ opened: false });

function coreOptions(
  pluginRoot: string,
  dataDir: string,
  realHomeDir: string,
  pluginVersion: string,
  workspaceSync: WorkspaceSyncController,
  log: (message: string) => void,
  refreshStatusBar: () => Promise<void>,
  onWorkRouteMutated: (info: { cwd: string; tool: string }) => void,
): CreateDeckCoreOptions {
  return {
    pluginRoot,
    dataDir,
    realHomeDir,
    pluginVersion,
    disableIpc: process.env.ORCA_MPD_DISABLE_IPC === '1',
    stderrWrite: (line) => log(`[core] ${line.trimEnd()}`),
    onDeckToolMutated: ({ cwd }) => {
      workspaceSync.notifyChanged(cwd, 0, ['snapshot']);
      void refreshStatusBar();
    },
    onWorkRouteMutated,
    ...(process.env.ORCA_MPD_DISABLE_OS_OPEN === '1' ? { openLogDir: headlessOpenLogDir } : {}),
  };
}

/** Resolves false when `promise` is still pending after `timeoutMs`, true once it settles either way. */
function within(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = (inTime: boolean): void => {
      clearTimeout(timer);
      resolve(inTime);
    };
    timer = setTimeout(() => done(false), Math.max(0, timeoutMs));
    timer.unref?.();
    promise.then(() => done(true), () => done(true));
  });
}

function dropHandlers(current: WorkerState): void {
  for (const disposable of current.disposables) {
    try {
      disposable.dispose();
    } catch {
      // a handler that refuses to drop must not block shutdown
    }
  }
  current.disposables.length = 0;
}

async function teardown(current: WorkerState): Promise<void> {
  current.onboardingWatcher.dispose();
  current.orchestrationWatcher.dispose();
  current.navigationIntent.dispose();
  current.envHint.dispose();
  current.deliveryTracker.dispose();
  current.chatRegistry.clear();
  current.notifications.reset();
  current.workRouteRuntime.dispose();
  current.workspaceSync.dispose();
  current.chunkStore.dispose();
  await current.runtime.dispose();
}

export async function deactivate(): Promise<void> {
  const current = state;
  if (!current) return;
  state = null;
  dropHandlers(current);
  // Stop timers before settling so nothing reschedules during shutdown.
  current.onboardingWatcher.dispose();
  current.orchestrationWatcher.dispose();
  current.navigationIntent.dispose();
  current.envHint.dispose();
  current.deliveryTracker.dispose();
  current.chatRegistry.clear();
  current.notifications.reset();
  current.workRouteRuntime.dispose();
  // The worker's work ends first so reads in flight finish before the core is torn down. The
  // core's data-directory injection (snapshots / plan cursors under <dataDir>) is never withdrawn,
  // so whatever outlives the budget still lands on the plugin's data directory, never in the
  // workspace.
  const deadline = Date.now() + SETTLE_BUDGET_MS;
  await within(current.refreshStatusBar(), deadline - Date.now());
  await current.inFlight.whenIdle(deadline - Date.now());
  await teardown(current);
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (state) await deactivate();

  const pluginRoot = resolvePluginRoot();
  const realHomeDir = resolveRealHomeDir();
  const log = (message: string): void => {
    orca.log(message);
  };
  const [pluginVersion, coreVersion] = await Promise.all([readPluginVersion(pluginRoot), readCoreVersion(pluginRoot)]);

  // One rule for the worker and the MCP launch line (§8.1): env → settings.dataDir → default.
  // The pointer file is synced before the bundle so the launch line never points at a directory
  // that has no mcp-server.mjs yet.
  const dataDirResolution = await resolveDataDir(orca, process.env, realHomeDir);
  const dataDir = dataDirResolution.dataDir;
  const pointerState = await syncDataDirPointer(dataDirResolution, realHomeDir);
  if (pointerState === 'failed') {
    log(`[deck] could not update the MCP data-directory pointer at ${dataDirPointerPath(realHomeDir)}; the MCP server may start in ${defaultDataDir(realHomeDir)}`);
  }
  await writeBackDeliveryMode(orca, await readDeliverySettings(orca), log).catch(() => {});

  await syncMcpServerBundle(pluginRoot, dataDir, log);
  // Spec §4.2 / §8.1：启动时清理 <dataDir>/prompts/ 与 orchestration-briefs/ 下超过 7 天的过期文件（不阻塞激活）。
  void cleanupOldPromptFiles(dataDir).catch(() => {});
  void cleanupOldOrchestrationBriefs(dataDir).catch(() => {});

  const workspaceSync = createWorkspaceSync({ orca, dataDir, log });
  // MCP write tools and `deck_issue_report` may call back as soon as the IPC port is up, so these exist before the core starts.
  let refreshStatusBar = async (): Promise<void> => {};
  let onWorkRouteMutatedRef: (info: { cwd: string; tool: string }) => void = () => {};
  let core: DeckCoreModule;
  let runtime: DeckCoreRuntime;
  try {
    core = await loadDeckCoreModule();
    runtime = await loadDeckCoreRuntime(
      coreOptions(
        pluginRoot,
        dataDir,
        realHomeDir,
        pluginVersion,
        workspaceSync,
        log,
        () => refreshStatusBar(),
        (info) => onWorkRouteMutatedRef(info),
      ),
    );
  } catch (err) {
    workspaceSync.dispose();
    throw err;
  }

  let refreshing = false;
  let cachedHostLocale: StatusBarLocale | null = null;
  const envHint = createEnvHintController(() => {
    void refreshStatusBar();
  });
  const navigationIntent = createNavigationIntentController({
    orca,
    onHintChange: () => {
      void refreshStatusBar();
    },
  });
  const onboardingWatcher = createOnboardingFileWatcher({
    onArtifactChanged: (cwd) => {
      workspaceSync.notifyChanged(cwd, 0, ['checks', 'snapshot']);
      void refreshStatusBar();
    },
  });
  const cliLaunchEnabled = process.env.ORCA_MPD_DISABLE_OS_OPEN !== '1' && process.env.ORCA_MPD_DISABLE_CLI_LAUNCH !== '1';
  const cliPollEnabled = process.env.ORCA_MPD_DISABLE_OS_OPEN !== '1' && process.env.ORCA_MPD_DISABLE_CLI_POLL !== '1';
  const chatRegistry = createChatRegistry();
  const isNotificationsEnabled = async (): Promise<boolean> =>
    (await readDeliveryOptions(orca)).notificationsEnabled !== false;
  const notifications = createNotificationController({
    orca,
    isEnabled: isNotificationsEnabled,
  });
  let orchestrationWatcherRef: OrchestrationBackgroundWatcher | null = null;
  const orchestration = createOrchestrationService({
    dataDir,
    getWorkspaces: () => workspaceSync.getWorkspaces(),
    getFocusedCwd: () => workspaceSync.getFocusedCwd(),
    chatRegistry,
    notifications,
    defaultAgent: async () => (await readDeliveryOptions(orca)).defaultAgent,
    defaultModel: async () => (await readDeliveryOptions(orca)).defaultModel ?? '',
    defaultEffort: async () => (await readDeliveryOptions(orca)).defaultEffort ?? '',
    onLaunched: () => {
      if (cliLaunchEnabled || cliPollEnabled) {
        orchestrationWatcherRef?.wake();
      }
    },
    onActiveSnapshot: () => {
      if (cliPollEnabled) {
        orchestrationWatcherRef?.wake();
      }
    },
    onSnapshotChanged: () => {
      void refreshStatusBar();
    },
  });
  const orchestrationWatcher = createOrchestrationBackgroundWatcher({
    orchestration,
    isEnabled: isNotificationsEnabled,
    intervalMs: resolveOrchestrationWatchIntervalMs(),
  });
  orchestrationWatcherRef = orchestrationWatcher;
  const workRouteRuntime = createWorkRouteRuntime({
    orca,
    engine: runtime.workRoute,
    workspaceSync,
    refreshStatusBar: () => refreshStatusBar(),
    setEnvHint: (reason, durationMs) => envHint.set(reason, durationMs),
    chatRegistry,
    cliPollEnabled,
    notifications,
    getOrchestrationSnapshot: () => orchestration.getCachedSnapshot(),
    isNotificationsEnabled,
    navigationIntent,
  });
  onWorkRouteMutatedRef = (info) => {
    workRouteRuntime.handleWorkRouteMutated(info);
  };

  const deliveryTracker = createDeliveryTracker();
  const noStatusSync = async (): Promise<void> => {};
  const current: WorkerState = {
    orca,
    runtime,
    workspaceSync,
    workRouteRuntime,
    deliveryTracker,
    chatRegistry,
    notifications,
    orchestration,
    orchestrationWatcher,
    onboardingWatcher,
    navigationIntent,
    envHint,
    chunkStore: createRpcChunkStore(),
    inFlight: createInFlightTracker(),
    disposables: [],
    refreshStatusBar: noStatusSync,
  };
  state = current;

  // Triggers that land while the status bar is being read share one more pass.
  let syncInFlight: Promise<void> | null = null;
  let syncAgain = false;
  refreshStatusBar = async (): Promise<void> => {
    if (syncInFlight) {
      syncAgain = true;
      return syncInFlight;
    }
    syncInFlight = (async (): Promise<void> => {
      do {
        syncAgain = false;
        if (state !== current) return;
        try {
          const [snapshot, locale, workRoute] = await Promise.all([
            readCounts(runtime, workspaceSync.getFocusedCwd()),
            readLocale(runtime, cachedHostLocale),
            workRouteRuntime.getSnapshot().catch(() => null),
          ]);
          if (state === current) {
            await syncStatusBar(orca, snapshot, locale, {
              workRoute,
              orchestration: orchestration.getCachedSnapshot(),
              focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
              refreshing,
              envHint: envHint.current(locale),
              workRouteHint: navigationIntent.currentHint(locale),
            });
          }
        } catch {
          // the status bar is advisory; the next trigger retries
        }
      } while (syncAgain && state === current);
    })().finally(() => {
      syncInFlight = null;
    });
    return syncInFlight;
  };
  current.refreshStatusBar = refreshStatusBar;

  const refreshStatusCommand = async (): Promise<string> => {
    const inZh = (await readLocale(runtime, cachedHostLocale)) !== 'en';
    const cwd = workspaceSync.getFocusedCwd();
    if (!cwd) {
      envHint.set({ zh: '无聚焦工作区', en: 'No workspace' });
      await refreshStatusBar();
      return announce(current, 'warning', inZh ? NO_FOCUS_ZH : NO_FOCUS_EN);
    }
    refreshing = true;
    await refreshStatusBar();
    let refresh: Awaited<ReturnType<typeof runtime.services.snapshot.refresh>>;
    try {
      refresh = await runtime.services.snapshot.refresh({ cwd, force: true, reason: 'manual' });
    } catch (err) {
      refreshing = false;
      envHint.set({ zh: '刷新失败', en: 'Refresh failed' });
      await refreshStatusBar();
      return announce(current, 'error', err instanceof Error ? err.message : String(err));
    } finally {
      refreshing = false;
    }
    if (!refresh.ok) {
      envHint.set({ zh: '刷新失败', en: 'Refresh failed' });
      await refreshStatusBar();
      return announce(current, 'error', refresh.error.message);
    }
    workspaceSync.notifyChanged(cwd, refresh.data.rev, ['snapshot']);
    const counts = await readCounts(runtime, cwd);
    if (counts.degraded) {
      envHint.set({ zh: '快照降级', en: 'Degraded' });
    }
    await refreshStatusBar();
    const name = counts.workspaceName || path.basename(cwd);
    const message = inZh
      ? `Deck ${name}：可接 ${counts.ready} · 故障 ${counts.bugs} · 诊断 ${counts.diagnostics}${counts.degraded ? '（降级）' : ''}`
      : `Deck ${name}: ready ${counts.ready} · bug ${counts.bugs} · triage ${counts.diagnostics}${counts.degraded ? ' (degraded)' : ''}`;
    return announce(current, counts.degraded ? 'warning' : 'info', message, { kind: 'switchTab', tab: 'board' });
  };

  const runChecksCommand = async (): Promise<string> => {
    const locale = await readLocale(runtime, cachedHostLocale);
    const cwd = workspaceSync.getFocusedCwd();
    if (!cwd) {
      envHint.set({ zh: '无聚焦工作区', en: 'No workspace' });
      await refreshStatusBar();
      return announce(current, 'warning', locale === 'en' ? NO_FOCUS_EN : NO_FOCUS_ZH);
    }
    let checks: Awaited<ReturnType<typeof runtime.services.checksSkills.runChecks>>;
    try {
      checks = await runtime.services.checksSkills.runChecks({ cwd, force: true, lang: locale });
    } catch (err) {
      envHint.set({ zh: '检查失败', en: 'Checks failed' });
      await refreshStatusBar();
      return announce(current, 'error', err instanceof Error ? err.message : String(err));
    }
    if (!checks.ok) {
      envHint.set({ zh: '检查失败', en: 'Checks failed' });
      await refreshStatusBar();
      return announce(current, 'error', checks.error.message);
    }
    workspaceSync.notifyChanged(cwd, 0, ['checks']);
    await refreshStatusBar();
    // Spec §3.9 / §7.2：runChecks 更新 deck-env 并发出 { view: 'checks' } 导航意图（面板关闭时由 deck-env 呈现结果，不把 deck-workroute 置为提示态）。
    navigationIntent.dispatch({ view: 'checks', showWorkRouteHint: false });
    const message = locale === 'en'
      ? `Environment checks ${checks.data.passed}/${checks.data.total} passed`
      : `环境检查 ${checks.data.passed}/${checks.data.total} 通过`;
    const healthy = checks.data.total > 0 && checks.data.passed >= checks.data.total;
    return announce(current, healthy ? 'info' : 'warning', message, { kind: 'switchTab', tab: 'checks' });
  };

  const openWorkRouteCommand = async (): Promise<void> => {
    navigationIntent.openWorkRouteOrConsumePending();
  };

  const newDemandCommand = async (): Promise<void> => {
    navigationIntent.dispatch({ view: 'new-demand', showWorkRouteHint: true });
  };

  const runSkillCommand = async (): Promise<void> => {
    navigationIntent.dispatch({ view: 'skill-quick-pick', showWorkRouteHint: true });
  };

  try {
    await workspaceSync.refreshFromHost();
    await workRouteRuntime.syncAndReconcile().catch(() => {});
    current.disposables.push(
      ...registerDeckRpcHandlers({
        orca,
        inFlight: current.inFlight,
        core,
        runtime,
        workspaceSync,
        workRouteRuntime,
        deliveryTracker,
        chatRegistry,
        orchestration,
        onboardingWatcher,
        onHostLocale: (nextLocale) => {
          if (cachedHostLocale !== nextLocale) {
            cachedHostLocale = nextLocale;
            void refreshStatusBar();
          }
        },
        enableCliLaunch: cliLaunchEnabled,
        navigationIntent,
        chunkStore: current.chunkStore,
        pluginRoot,
        pluginVersion,
        coreVersion,
        realHomeDir,
        log,
        readDeliveryOptions: () => readDeliveryOptions(orca),
        refreshStatusBar,
      }),
    );
    current.disposables.push(
      orca.commands.register('mattpocock-deck.open-workroute', () => current.inFlight.track(openWorkRouteCommand)),
      orca.commands.register('mattpocock-deck.new-demand', () => current.inFlight.track(newDemandCommand)),
      orca.commands.register('mattpocock-deck.refreshStatus', () => current.inFlight.track(refreshStatusCommand)),
      orca.commands.register('mattpocock-deck.focus-active-ticket', () => current.inFlight.track(() => workRouteRuntime.focusActiveTicket())),
      orca.commands.register('mattpocock-deck.run-skill', () => current.inFlight.track(runSkillCommand)),
      orca.commands.register('mattpocock-deck.runChecks', () => current.inFlight.track(runChecksCommand)),
    );
    const onWorkspaceEvent = (): void => {
      workspaceSync
        .refreshFromHost()
        .then(async (snapshot) => {
          onboardingWatcher.switchWorkspace(snapshot.focusedCwd);
          await workRouteRuntime.syncAndReconcile().catch(() => {});
          if (snapshot.changed) await refreshStatusBar();
        })
        .catch(() => {});
    };
    current.disposables.push(
      orca.events.on('workspace.changed', onWorkspaceEvent),
      orca.events.on('workspace.created', onWorkspaceEvent),
      orca.events.on('workspace.removed', (payload) => {
        workRouteRuntime.handleWorkspaceRemoved(payload);
        onWorkspaceEvent();
      }),
      orca.events.on('agent.status.changed', (payload) => {
        onboardingWatcher.handleAgentStatusChanged(payload);
        workRouteRuntime.handleAgentStatusChanged(payload);
      }),
    );
    if (typeof orca.hooks?.on === 'function') {
      current.disposables.push(
        orca.hooks.on('agent.tool.after', (event, next) => {
          // M7-pure O(1) dirty flag for Layer 2 Onboarding auto-graduation, then WorkRoute hook.
          onboardingWatcher.markToolAfterDirty();
          return workRouteRuntime.handleToolAfterHook(event, next);
        }),
      );
    }
    if (typeof orca.settings?.onDidChange === 'function') {
      current.disposables.push(
        orca.settings.onDidChange((change) => {
          if (state !== current) return;
          const key = typeof change?.key === 'string' ? change.key : '';
          if (key === 'dataDir') {
            log('[deck] setting dataDir changed; reload the plugin for the new directory to take effect');
            return;
          }
          void (async () => {
            try {
              if (key === DELIVERY_MODE_SETTING_KEY) {
                await writeBackDeliveryMode(orca, await readDeliverySettings(orca), log).catch(() => {});
              } else if (key === DEFAULT_AGENT_SETTING_KEY) {
                const focusedCwd = workspaceSync.getFocusedCwd();
                const deliveryOpts = await readDeliveryOptions(orca);
                const prefsRes = await runtime.services.settingsLogs.getPrefs().catch(() => null);
                const wsOverride = prefsRes?.ok ? readWorkspaceDispatchOverride(prefsRes.data.prefs, focusedCwd) : null;
                const effectiveAgent = wsOverride?.agent?.trim() || deliveryOpts.defaultAgent;
                const focusedWs = focusedCwd
                  ? workspaceSync.getWorkspaces().find((w) => path.resolve(w.path) === path.resolve(focusedCwd))
                  : undefined;
                const isRemote = focusedWs
                  ? !isLocalHostId(focusedWs.hostId)
                  : Boolean(workspaceSync.getFocusedRemoteWorkspace?.());
                if (!isRemote) {
                  await ensureAgentSkillProjection({
                    agent: effectiveAgent,
                    cwd: focusedCwd,
                    realHomeDir,
                    pluginRoot,
                    pluginVersion,
                    isRemoteWorkspace: false,
                  }).catch(() => {});
                }
                if (focusedCwd) {
                  workspaceSync.notifyChanged(focusedCwd, 0, ['checks', 'skills']);
                }
              } else if (key === NOTIFICATIONS_ENABLED_SETTING_KEY) {
                const enabled = await isNotificationsEnabled().catch(() => false);
                if (enabled) {
                  orchestrationWatcher.wake();
                  if (cliPollEnabled && !orchestrationWatcher.isWatching()) {
                    void orchestrationWatcher.probeOnce().catch(() => {});
                  }
                } else {
                  orchestrationWatcher.stop();
                }
                await workRouteRuntime.refreshDwellNotifications().catch(() => {});
              }
              if (state === current) {
                await refreshStatusBar();
              }
            } catch {
              // settings hot-sync is best-effort and must never throw unhandled rejections
            }
          })();
        }),
      );
    }
    await within(refreshStatusBar(), STARTUP_STATUS_BUDGET_MS);
    // Fix-3 N1: Non-blocking one-shot probe after activation to attach background watcher if a run is already live.
    if (cliPollEnabled && state === current) {
      void orchestrationWatcher.probeOnce().catch(() => {});
    }
  } catch (err) {
    await deactivate().catch(() => {});
    throw err;
  }

  orca.log(`[deck] ready: plugin ${pluginVersion}, core ${coreVersion}, dataDir ${dataDir}, ipc ${runtime.ipcServer ? `127.0.0.1:${runtime.ipcServer.port}` : 'disabled'}`);
}
