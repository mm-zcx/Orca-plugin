/**
 * plugins/flowdeck/src/worker.ts — Single Persistent Trusted Worker Entrypoint for Orca FlowDeck v1.0.
 *
 * Unifies the former Deck + TAR workers into one runtime:
 *   - Single `agent.status.changed` dispatcher sharing one `<= 2s` single-flight CLI snapshot
 *     between WorkRoute and ConcurrencyTracker; completely skips concurrency & passive cooldown
 *     probe branches when `smartRouting === false`.
 *   - Single observe-only `agent.tool.after` Hook (`onError: "pass"`, synchronous `< 5ms`,
 *     normalizing both `flowdeck_*` and legacy `deck_*` tools).
 *   - Unified 87-handler `flowdeck.*` RPC router + bidirectional chunking + 15s/300ms navigation intent.
 *   - Dual status bars: `flowdeck-work` (`P0a Gate > P0b Cooldown > P1 > P2 > P3`) + `flowdeck-env`.
 *   - Single `NotificationController` (`30s/key`, `60s <= 3`, orchestration suppression, failover notice).
 *   - Cooldown earliest-expiry `.unref()` self-heal timer (`cooldown_auto_healed` log + P0b clear).
 *   - 8 registered commands matching `orca-plugin.json`, 4 host events, 4 host settings.
 *   - Zero-loss idempotent dual-legacy migration + non-blocking coexistence detection.
 *   - Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { createChatRegistry, type ChatRegistry } from './chat-registry.ts'
import {
  loadFlowDeckCoreModule,
  loadFlowDeckCoreRuntime,
  type CreateDeckCoreOptions,
  type DeckCoreModule,
  type DeckCoreRuntime,
} from './core-facade.ts'
import {
  dataDirPointerPath,
  defaultDataDir,
  resolveDataDir,
  resolveRealHomeDir,
  syncDataDirPointer,
} from './data-dir.ts'
import {
  cleanupOldPromptFiles,
  createDeliveryTracker,
  executeDelivery,
  readWorkspaceDispatchPreset,
  type DeliveryOptions,
  type DeliveryTracker,
} from './delivery.ts'
import { appendFlowDeckEvent } from './flowdeck-log.ts'
import {
  createHygieneService,
  createTestStateTracker,
  type HygieneService,
  type TestStateTracker,
} from './hygiene/index.ts'
import { createRoutingIpcBridge, syncMcpServerBundle } from './mcp-sync.ts'
import {
  canonicalSkillRootFor,
  detectLegacyCoexistence,
  installSkills,
  listBundledSkillNames,
  readFlowDeckSkillsManifest,
  resolveEffectiveSkillLang,
  runLegacyMigration,
  withSkillsWriteLock,
} from './migration/index.ts'
import { createNavigationIntentController, type NavigationIntentController } from './navigation-intent.ts'
import { createNotificationController, type NotificationController } from './notifications.ts'
import { createOnboardingFileWatcher, type OnboardingFileWatcher } from './onboarding.ts'
import {
  getAgentCatalog,
  getConcurrencySnapshot,
} from './orca-compat/catalog-and-concurrency.ts'
import type {
  FlowDeckConfigV1,
  FlowDeckNoticeEvent,
  LegacyCoexistenceStatus,
  OrchestrationSnapshotData,
} from './orca-types.ts'
import { createOrchestrationService, type OrchestrationService } from './orchestration.ts'
import { createUsageQuotaPoller, type UsageQuotaPoller } from './usage-quota.ts'
import {
  createPassiveCooldownProbeController,
  type PassiveCooldownProbeController,
} from './passive-cooldown-probe.ts'
import './protocol.ts'
import {
  createConfigStore,
  createCooldownStore,
  createPromptRegistry,
  createRoleClassificationController,
  createWorkspaceManifestCache,
  gcOldPlans,
  resolveEffectiveLeanCoding,
  resolveEffectiveLeanCodingLevel,
  resolveEffectiveSmartRouting,
  type CooldownStore,
  type FlowDeckConfigStore,
  type PromptRegistry,
  type RoleClassificationController,
  type WorkspaceManifestCache,
} from './routing/index.ts'
import { createRpcChunkStore, type RpcChunkStore } from './rpc-chunk.ts'
import {
  createInFlightTracker,
  LEGACY_LOCALE_PREF_KEY,
  LOCALE_PREF_KEY,
  registerFlowDeckRpcHandlers,
  type InFlightTracker,
} from './rpc-router.ts'
import {
  computeStatusBarTarget,
  createEnvHintController,
  syncStatusBar,
  type EnvHintController,
  type StatusBarCountsSnapshot,
  type StatusBarLocale,
} from './status-bar.ts'
import { createWorkRouteRuntime, type WorkRouteRuntime } from './work-route-runtime.ts'
import { createWorkspaceSync, type WorkspaceSyncController } from './workspace-sync.ts'

export const SETTING_DATA_DIR = 'dataDir'
export const SETTING_NOTIFICATIONS_ENABLED = 'notificationsEnabled'
export const SETTING_DISPATCH_AUTO_FOCUS = 'dispatchAutoFocus'
export const SETTING_DELIVERY_AUTO_ENTER = 'deliveryAutoEnter'

export const ORCHESTRATION_BG_WATCH_INTERVAL_MS = 15_000
export const ORCHESTRATION_BG_IDLE_LIMIT = 2
const FALLBACK_VERSION = '1.0.0'
const NO_FOCUS_ZH = 'FlowDeck：当前没有聚焦的本地工作区'
const NO_FOCUS_EN = 'FlowDeck: no local workspace is focused'
const SETTLE_BUDGET_MS = 400
const STARTUP_STATUS_BUDGET_MS = 1_000
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647

export interface OrchestrationBackgroundWatcherDeps {
  readonly orchestration: Pick<OrchestrationService, 'snapshot' | 'hasBackgroundWatchNeed'> & {
    readonly getCachedSnapshot?: () => OrchestrationSnapshotData | null
  }
  readonly isEnabled: () => boolean | Promise<boolean>
  readonly onSignatureChanged?: (snapshot: OrchestrationSnapshotData) => void
  readonly intervalMs?: number
  readonly idleSleepLimit?: number
}

export interface OrchestrationBackgroundWatcher {
  wake(options?: { readonly force?: boolean }): void
  recordSnapshot(snapshot: OrchestrationSnapshotData | null): void
  stop(): void
  probeOnce(): Promise<void>
  tick(): Promise<void>
  isWatching(): boolean
  dispose(): void
}

/** Deterministic state signature of an orchestration snapshot (excludes monotonic timestamp `at`). */
export function computeOrchestrationSignature(
  snap: OrchestrationSnapshotData | null | undefined,
): string {
  if (!snap) return 'none'
  const runs = Array.isArray(snap.runs)
    ? [...snap.runs].sort((a, b) => a.runId.localeCompare(b.runId))
    : []
  const runSigs = runs.map((run) => {
    const gates = [...(run.gates ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((g) => `${g.id}:${g.status}:${g.taskId}`)
      .join(',')
    const workers = [...(run.workers ?? [])]
      .sort((a, b) => a.dispatchId.localeCompare(b.dispatchId))
      .map((w) => `${w.dispatchId}:${w.taskId}:${w.ticketKey ?? ''}:${w.state}:${w.liveness}:${w.terminalState}:${w.waitingOnHuman ?? ''}`)
      .join(',')
    const c = run.counts
    const cf = run.coordinatorFailover
    const cfSig = cf
      ? `${cf.state}:${cf.generation}:${cf.reasonCode ?? ''}:${cf.resendCount ?? ''}:${cf.pinned ? 1 : 0}`
      : ''
    const pinnedSig = run.coordinatorPinned === true ? 'P' : 'U'
    return `${run.runId}|${run.legacy ? 'L' : 'A'}|${run.coordinatorState ?? ''}|${pinnedSig}|CF[${cfSig}]|${c.totalTasks}/${c.completedTasks}/${c.failedTasks}/${c.activeWorkers}/${c.pendingGates}|G[${gates}]|W[${workers}]`
  })
  return `${snap.available ? '1' : '0'}|${runSigs.join(';')}`
}

export function createOrchestrationBackgroundWatcher(
  deps: OrchestrationBackgroundWatcherDeps,
): OrchestrationBackgroundWatcher {
  const intervalMs =
    typeof deps.intervalMs === 'number' && Number.isFinite(deps.intervalMs) && deps.intervalMs > 0
      ? Math.floor(deps.intervalMs)
      : ORCHESTRATION_BG_WATCH_INTERVAL_MS
  const idleSleepLimit =
    typeof deps.idleSleepLimit === 'number' && Number.isFinite(deps.idleSleepLimit) && deps.idleSleepLimit > 0
      ? Math.floor(deps.idleSleepLimit)
      : ORCHESTRATION_BG_IDLE_LIMIT

  let timer: ReturnType<typeof setInterval> | null = null
  let consecutiveIdle = 0
  let forcedUntilIdle = false
  let lastSignature: string | null = null
  let inFlight = false
  let disposed = false

  function observeSignature(snap: OrchestrationSnapshotData | null): void {
    if (!snap || disposed) return
    const sig = computeOrchestrationSignature(snap)
    if (lastSignature === null) {
      lastSignature = sig
      if (snap.available && Array.isArray(snap.runs) && snap.runs.length > 0) {
        deps.onSignatureChanged?.(snap)
      }
      return
    }
    if (sig !== lastSignature) {
      lastSignature = sig
      deps.onSignatureChanged?.(snap)
    }
  }

  function recordSnapshot(snap: OrchestrationSnapshotData | null): void {
    if (disposed || !snap) return
    lastSignature = computeOrchestrationSignature(snap)
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  function startTimer(): void {
    if (disposed || timer !== null) return
    timer = setInterval(() => {
      void tick()
    }, intervalMs)
    timer.unref?.()
  }

  async function tick(): Promise<void> {
    if (disposed || inFlight) return
    inFlight = true
    try {
      const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false)
      if (disposed || !enabled) {
        consecutiveIdle = 0
        forcedUntilIdle = false
        stopTimer()
        return
      }
      if (!deps.orchestration.hasBackgroundWatchNeed() && !forcedUntilIdle && timer === null && consecutiveIdle === 0) {
        return
      }
      const snap = await deps.orchestration.snapshot().catch(() => null)
      if (disposed) {
        stopTimer()
        return
      }
      observeSignature(snap)
      if (snap?.available && deps.orchestration.hasBackgroundWatchNeed()) {
        consecutiveIdle = 0
        forcedUntilIdle = false
      } else {
        consecutiveIdle += 1
        if (consecutiveIdle >= idleSleepLimit) {
          forcedUntilIdle = false
          stopTimer()
        }
      }
    } finally {
      inFlight = false
    }
  }

  async function probeOnce(): Promise<void> {
    if (disposed || inFlight) return
    inFlight = true
    try {
      const enabled = await Promise.resolve(deps.isEnabled()).catch(() => false)
      if (disposed || !enabled) return
      const snap = await deps.orchestration.snapshot().catch(() => null)
      if (disposed || !snap?.available) return
      observeSignature(snap)
      if (deps.orchestration.hasBackgroundWatchNeed()) {
        consecutiveIdle = 0
        forcedUntilIdle = false
        startTimer()
      }
    } finally {
      inFlight = false
    }
  }

  function wake(options?: { readonly force?: boolean }): void {
    if (disposed) return
    const force = options?.force === true
    consecutiveIdle = 0
    if (force) {
      forcedUntilIdle = true
    } else if (!deps.orchestration.hasBackgroundWatchNeed()) {
      return
    }
    const maybe = deps.isEnabled()
    if (maybe === true) {
      startTimer()
      return
    }
    if (maybe && typeof (maybe as Promise<boolean>).then === 'function') {
      void (maybe as Promise<boolean>)
        .then((enabled) => {
          if (!disposed && enabled && (forcedUntilIdle || deps.orchestration.hasBackgroundWatchNeed())) startTimer()
        })
        .catch(() => {})
    }
  }

  return {
    wake,
    recordSnapshot,
    stop(): void {
      consecutiveIdle = 0
      forcedUntilIdle = false
      stopTimer()
    },
    probeOnce,
    tick,
    isWatching: () => timer !== null,
    dispose(): void {
      disposed = true
      consecutiveIdle = 0
      forcedUntilIdle = false
      stopTimer()
    },
  }
}

interface WorkerState {
  readonly orca: OrcaWorkerApi
  readonly runtime: DeckCoreRuntime
  readonly configStore: FlowDeckConfigStore
  readonly cooldownStore: CooldownStore
  readonly promptRegistry: PromptRegistry
  readonly roleClassification: RoleClassificationController
  readonly manifestCache: WorkspaceManifestCache
  readonly workspaceSync: WorkspaceSyncController
  readonly workRouteRuntime: WorkRouteRuntime
  readonly testStateTracker: TestStateTracker
  readonly hygieneService: HygieneService
  readonly passiveCooldownProbe: PassiveCooldownProbeController
  readonly deliveryTracker: DeliveryTracker
  readonly chatRegistry: ChatRegistry
  readonly notifications: NotificationController
  readonly orchestration: OrchestrationService
  readonly orchestrationWatcher: OrchestrationBackgroundWatcher
  readonly usageQuotaPoller: UsageQuotaPoller
  readonly onboardingWatcher: OnboardingFileWatcher
  readonly navigationIntent: NavigationIntentController
  readonly envHint: EnvHintController
  readonly chunkStore: RpcChunkStore
  readonly inFlight: InFlightTracker
  readonly disposables: Disposable[]
  clearCooldownTimer: () => void
  refreshStatusBar: () => Promise<void>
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
})

let state: WorkerState | null = null

/** Exposes the active L4 `HygieneService` handle cleanly for P5 `rpc-router.ts` wiring. */
export function getActiveHygieneService(): HygieneService | null {
  return state?.hygieneService ?? null
}

/** Exposes the active L4 `TestStateTracker` handle cleanly for P5 `rpc-router.ts` / orchestration wiring. */
export function getActiveTestStateTracker(): TestStateTracker | null {
  return state?.testStateTracker ?? null
}

export function resolvePluginRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

async function readPluginVersion(pluginRoot: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(pluginRoot, 'orca-plugin.json'), 'utf8')
    const version = (JSON.parse(raw) as { version?: unknown }).version
    return typeof version === 'string' && version !== '' ? version : FALLBACK_VERSION
  } catch {
    return FALLBACK_VERSION
  }
}

async function readCoreVersion(pluginRoot: string): Promise<string> {
  try {
    const bundle = await fs.readFile(path.join(pluginRoot, 'bundle', 'core.mjs'))
    return `sha256-${crypto.createHash('sha256').update(bundle).digest('hex').slice(0, 12)}`
  } catch {
    return 'sha256-unknown'
  }
}

async function readHostBoolSetting(
  orca: Pick<OrcaWorkerApi, 'settings'>,
  key: string,
  fallback: boolean,
): Promise<boolean> {
  try {
    const val = await orca.settings.get(key)
    if (typeof val === 'boolean') return val
  } catch {
    // ignore missing capability
  }
  return fallback
}

async function readLocale(
  runtime: DeckCoreRuntime,
  cachedHostLocale: StatusBarLocale | null = null,
): Promise<StatusBarLocale> {
  try {
    const res = await runtime.services.settingsLogs.getPrefs()
    if (res.ok) {
      const pref = res.data.prefs[LOCALE_PREF_KEY] ?? res.data.prefs[LEGACY_LOCALE_PREF_KEY]
      if (pref === 'en') return 'en'
      if (pref === 'zh') return 'zh'
    }
  } catch {
    // ignore
  }
  return cachedHostLocale ?? 'zh'
}

async function readCounts(runtime: DeckCoreRuntime, cwd: string | null): Promise<StatusBarCountsSnapshot> {
  if (!cwd) return EMPTY_COUNTS
  try {
    const res = await runtime.readStatusBar({ cwd })
    if (!res.ok) return { ...EMPTY_COUNTS, cwd, degraded: true }
    const counts = res.data.counts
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
    }
  } catch {
    return { ...EMPTY_COUNTS, cwd, degraded: true }
  }
}

function announce(
  current: WorkerState,
  level: FlowDeckNoticeEvent['level'],
  message: string,
  action?: FlowDeckNoticeEvent['action'],
): string {
  const notice: FlowDeckNoticeEvent = { level, message, ...(action ? { action } : {}) }
  current.orca.panels.post('flowdeck.notice', notice)
  return message
}

function within(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let timer: NodeJS.Timeout | undefined
    const done = (inTime: boolean): void => {
      clearTimeout(timer)
      resolve(inTime)
    }
    timer = setTimeout(() => done(false), Math.max(0, timeoutMs))
    timer.unref?.()
    promise.then(() => done(true), () => done(true))
  })
}

function dropHandlers(current: WorkerState): void {
  for (const disposable of current.disposables) {
    try {
      disposable.dispose()
    } catch {
      // never block shutdown
    }
  }
  current.disposables.length = 0
}

async function teardown(current: WorkerState): Promise<void> {
  current.clearCooldownTimer()
  current.roleClassification.dispose()
  current.passiveCooldownProbe.dispose()
  current.onboardingWatcher.dispose()
  current.orchestrationWatcher.dispose()
  current.usageQuotaPoller.stop()
  current.navigationIntent.dispose()
  current.envHint.dispose()
  current.deliveryTracker.dispose()
  current.chatRegistry.clear()
  current.notifications.reset()
  current.hygieneService.dispose()
  current.testStateTracker.clearAll()
  current.workRouteRuntime.dispose()
  current.workspaceSync.dispose()
  current.chunkStore.dispose()
  await current.runtime.dispose()
}

export async function deactivate(): Promise<void> {
  const current = state
  if (!current) return
  state = null
  dropHandlers(current)
  current.clearCooldownTimer()
  current.roleClassification.dispose()
  current.passiveCooldownProbe.dispose()
  current.onboardingWatcher.dispose()
  current.orchestrationWatcher.dispose()
  current.usageQuotaPoller.stop()
  current.navigationIntent.dispose()
  current.envHint.dispose()
  current.deliveryTracker.dispose()
  current.chatRegistry.clear()
  current.notifications.reset()
  current.hygieneService.dispose()
  current.testStateTracker.clearAll()
  current.workRouteRuntime.dispose()
  const deadline = Date.now() + SETTLE_BUDGET_MS
  await within(current.refreshStatusBar(), deadline - Date.now())
  await current.inFlight.whenIdle(deadline - Date.now())
  await teardown(current)
}

export async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (state) await deactivate()

  const pluginRoot = resolvePluginRoot()
  const realHomeDir = resolveRealHomeDir()
  const log = (message: string): void => {
    orca.log(message)
  }
  const [pluginVersion, coreVersion] = await Promise.all([
    readPluginVersion(pluginRoot),
    readCoreVersion(pluginRoot),
  ])

  const dataDirResolution = await resolveDataDir(orca, process.env, realHomeDir)
  const dataDir = dataDirResolution.dataDir
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 }).catch(() => {})
  const pointerState = await syncDataDirPointer(dataDirResolution, realHomeDir)
  if (pointerState === 'failed') {
    log(`[flowdeck] could not update MCP data-dir pointer at ${dataDirPointerPath(realHomeDir)}; MCP may default to ${defaultDataDir(realHomeDir)}`)
  }

  // Zero-loss idempotent dual-legacy migration (read-only on legacy dirs)
  await runLegacyMigration({
    flowdeckDataDir: dataDir,
    homeDir: realHomeDir,
    pluginVersion,
  }).catch((err) => {
    log(`[flowdeck] legacy migration warning: ${err instanceof Error ? err.message : String(err)}`)
  })

  await syncMcpServerBundle(pluginRoot, dataDir, log)
  void cleanupOldPromptFiles(dataDir).catch(() => {})
  void gcOldPlans({ dataDir }).catch(() => {})

  const configStore = createConfigStore({ dataDir })
  const cooldownStore = createCooldownStore({ dataDir })
  const promptRegistry = createPromptRegistry({
    dataDir,
    builtinDir: path.join(pluginRoot, 'prompts', 'default'),
    configStore,
  })
  const manifestCache = createWorkspaceManifestCache()
  const workspaceSync = createWorkspaceSync({ orca, dataDir, log })

  const cliLaunchEnabled = process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN !== '1' && process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH !== '1'
  const cliPollEnabled = process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN !== '1' && process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL !== '1'

  let coexistenceDismissed = false
  let cachedCoexistence: LegacyCoexistenceStatus | null = null
  const getCoexistenceStatus = async (): Promise<LegacyCoexistenceStatus> => {
    cachedCoexistence = await detectLegacyCoexistence({
      homeDir: realHomeDir,
      flowdeckDataDir: dataDir,
      dismissedForSession: coexistenceDismissed,
    })
    return cachedCoexistence
  }
  const dismissCoexistenceForSession = async (): Promise<LegacyCoexistenceStatus> => {
    coexistenceDismissed = true
    return getCoexistenceStatus()
  }

  let refreshStatusBar = async (): Promise<void> => {}
  let onWorkRouteMutatedRef: (info: { cwd: string; tool: string }) => void = () => {}
  let onCooldownChangedRef: (reason: string) => Promise<void> = async () => {}

  const routingIpcBridge = createRoutingIpcBridge({
    dataDir,
    configStore,
    cooldownStore,
    getHostKind: (cwd) => workspaceSync.resolveHostKindForWorkspace(cwd),
    getConcurrencyReport: async (config) => {
      if (!cliPollEnabled) return null
      return getConcurrencySnapshot({ config }).catch(() => null)
    },
    getAgentCatalog: async () => {
      if (!cliPollEnabled) return null
      return getAgentCatalog({ workspacePath: workspaceSync.getFocusedCwd() }).catch(() => null)
    },
    onCooldownMutated: (info) => {
      void appendFlowDeckEvent(dataDir, {
        event: info.action,
        ...(info.key ? { key: info.key } : {}),
        ...(info.clearedKeys ? { clearedKeys: info.clearedKeys } : {}),
        activeCount: info.activeCount,
      }).catch(() => {})
      void onCooldownChangedRef(info.action)
    },
  })

  const headlessOpenLogDir = async (): Promise<{ opened: boolean }> => ({ opened: false })
  const coreOpts: CreateDeckCoreOptions = {
    pluginRoot,
    dataDir,
    realHomeDir,
    pluginVersion,
    disableIpc: process.env.ORCA_FLOWDECK_DISABLE_IPC === '1',
    stderrWrite: (line) => log(`[core] ${line.trimEnd()}`),
    onDeckToolMutated: ({ cwd }) => {
      workspaceSync.notifyChanged(cwd, 0, ['snapshot'])
      // Keep sibling worktree / main-repo snapshot buckets in the same projectId synchronized
      const workspaces = workspaceSync.getWorkspaces()
      const normCwd = path.resolve(cwd)
      const originWs = workspaces.find((w) => w.path === cwd || path.resolve(w.path) === normCwd)
      if (originWs?.projectId) {
        const siblings = workspaces.filter(
          (w) => w.projectId === originWs.projectId && w.path !== originWs.path && path.resolve(w.path) !== normCwd,
        )
        for (const sib of siblings) {
          void runtime.services.snapshot
            .refresh({ cwd: sib.path, force: true, reason: 'write' })
            .then((res) => {
              if (res.ok) {
                workspaceSync.notifyChanged(sib.path, res.data.rev, ['snapshot'])
              } else {
                log(`[flowdeck] sibling snapshot refresh failed (${sib.path}): ${res.error.message}`)
              }
            })
            .catch((err) => {
              log(`[flowdeck] sibling snapshot refresh error (${sib.path}): ${err instanceof Error ? err.message : String(err)}`)
            })
        }
      }
      void refreshStatusBar()
    },
    onWorkRouteMutated: (info) => onWorkRouteMutatedRef(info),
    onRoutingExec: (req) => routingIpcBridge(req),
    ...(process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN === '1' ? { openLogDir: headlessOpenLogDir } : {}),
  }

  let core: DeckCoreModule
  let runtime: DeckCoreRuntime
  try {
    core = await loadFlowDeckCoreModule()
    runtime = await loadFlowDeckCoreRuntime(coreOpts)
  } catch (err) {
    workspaceSync.dispose()
    throw err
  }

  let refreshing = false
  let cachedHostLocale: StatusBarLocale | null = null
  let cooldownExpiryTimer: NodeJS.Timeout | undefined

  const clearCooldownTimer = (): void => {
    if (cooldownExpiryTimer !== undefined) {
      clearTimeout(cooldownExpiryTimer)
      cooldownExpiryTimer = undefined
    }
  }

  const envHint = createEnvHintController(() => {
    void refreshStatusBar()
  })
  const navigationIntent = createNavigationIntentController({
    orca,
    onHintChange: () => {
      void refreshStatusBar()
    },
  })
  const onboardingWatcher = createOnboardingFileWatcher({
    onArtifactChanged: (cwd) => {
      workspaceSync.notifyChanged(cwd, 0, ['checks', 'snapshot'])
      void refreshStatusBar()
    },
  })

  const chatRegistry = createChatRegistry({ dataDir })
  const isNotificationsEnabled = async (): Promise<boolean> =>
    readHostBoolSetting(orca, SETTING_NOTIFICATIONS_ENABLED, true)
  const notifications = createNotificationController({
    orca,
    isEnabled: isNotificationsEnabled,
  })

  const getEffectiveSmartRouting = async (workspaceIdOrCwd?: string | null): Promise<{ config: FlowDeckConfigV1; enabled: boolean }> => {
    const config = await configStore.load()
    const prefsRes = await runtime.services.settingsLogs.getPrefs().catch(() => null)
    const prefs = prefsRes?.ok ? prefsRes.data.prefs : {}
    let cwd: string | null = workspaceSync.getFocusedCwd()
    if (typeof workspaceIdOrCwd === 'string' && workspaceIdOrCwd.trim()) {
      const wsById = workspaceSync.getWorkspaces().find((w) => w.id === workspaceIdOrCwd.trim())
      cwd = wsById ? wsById.path : workspaceIdOrCwd.trim()
    }
    const preset = readWorkspaceDispatchPreset(prefs, cwd)
    const { enabled } = resolveEffectiveSmartRouting(config, preset)
    return { config, enabled }
  }

  let orchestrationWatcherRef: OrchestrationBackgroundWatcher | null = null
  const orchestration = createOrchestrationService({
    dataDir,
    getWorkspaces: () => workspaceSync.getWorkspaces(),
    getFocusedCwd: () => workspaceSync.getFocusedCwd(),
    chatRegistry,
    notifications,
    getConfig: () => configStore.load(),
    getWorkspacePreset: async (cwd) => {
      const prefsRes = await runtime.services.settingsLogs.getPrefs().catch(() => null)
      return prefsRes?.ok ? readWorkspaceDispatchPreset(prefsRes.data.prefs, cwd) : null
    },
    getAgentCatalog: async () => (cliPollEnabled ? getAgentCatalog({ workspacePath: workspaceSync.getFocusedCwd() }).catch(() => null) : null),
    getConcurrencyReport: async (config) => (cliPollEnabled ? getConcurrencySnapshot({ config }).catch(() => null) : null),
    cooldownStore,
    promptRegistry,
    manifestCache,
    onLaunched: () => {
      if (cliLaunchEnabled || cliPollEnabled) {
        orchestrationWatcherRef?.wake()
      }
    },
    onActiveSnapshot: () => {
      if (cliPollEnabled) {
        orchestrationWatcherRef?.wake()
      }
    },
    onSnapshotChanged: () => {
      void refreshStatusBar()
    },
    onCooldownMutated: () => onCooldownChangedRef('orchestration_prelaunch'),
    onCoordinatorFailoverChanged: async () => {
      orchestrationWatcherRef?.recordSnapshot(orchestration.getCachedSnapshot())
      workRouteRuntimeRef?.notifyOrchestrationChanged()
      void refreshStatusBar()
      await onCooldownChangedRef('coordinator_failover')
    },
  })

  let workRouteRuntimeRef: WorkRouteRuntime | null = null
  const orchestrationWatcher = createOrchestrationBackgroundWatcher({
    orchestration,
    isEnabled: () => cliPollEnabled,
    onSignatureChanged: () => {
      workRouteRuntimeRef?.notifyOrchestrationChanged()
    },
  })
  orchestrationWatcherRef = orchestrationWatcher

  // W2-6 (#180): GLM 用量主动轮询 —— 5 分钟一查，80% 即提前交接给反重力协调者。
  // 未配置密钥或没有在 claude/GLM 上且仍有未完成工作的协调者运行时不发请求。
  const usageQuotaPoller = createUsageQuotaPoller({
    dataDir,
    listWatchRuns: () => orchestration.listQuotaWatchRuns(),
    onQuotaExceeded: async (run, { percentage, resetsAtMs }) => {
      await orchestration.handleQuotaUsageHandoff({ runId: run.runId, percentage, resetsAtMs })
    },
    log,
  })
  usageQuotaPoller.start()

  const testStateTracker = createTestStateTracker()
  const hygieneService = createHygieneService({
    resolveEffectiveConfig: async (workspacePath) => {
      const config = await configStore.load()
      const prefsRes = await runtime.services.settingsLogs.getPrefs().catch(() => null)
      const prefs = prefsRes?.ok ? prefsRes.data.prefs : {}
      const preset = readWorkspaceDispatchPreset(prefs, workspacePath)
      const resolved = resolveEffectiveLeanCodingLevel({ config, workspacePreset: preset })
      return {
        enabled: resolved.enabled,
        level: resolved.level,
        bandBridge: resolved.bandBridge,
      }
    },
    resolveHostId: (workspacePath) => workspaceSync.resolveHostIdForWorkspace(workspacePath),
    testStateTracker,
    homeDir: realHomeDir,
  })

  const resolveWorkspacePathFromId = (workspaceId: string | null | undefined): string | null => {
    if (typeof workspaceId === 'string' && workspaceId.trim()) {
      const ws = workspaceSync.getWorkspaces().find((w) => w.id === workspaceId.trim())
      if (ws?.path) return ws.path
      const remote = workspaceSync.findRemoteWorkspace(workspaceId.trim())
      if (remote?.path) return remote.path
    }
    return workspaceSync.getFocusedCwd()
  }

  const workRouteRuntime = createWorkRouteRuntime({
    orca,
    engine: runtime.workRoute,
    workspaceSync,
    refreshStatusBar: () => refreshStatusBar(),
    setEnvHint: (reason, durationMs) => envHint.set(reason, durationMs),
    chatRegistry,
    cliPollEnabled,
    dataDir,
    notifications,
    getOrchestrationSnapshot: () => orchestration.getCachedSnapshot(),
    isNotificationsEnabled,
    navigationIntent,
    onHygieneToolEvent: (ev) => {
      const wsPath = resolveWorkspacePathFromId(ev.workspaceId)
      if (!wsPath) return
      const res = testStateTracker.recordToolEvent({
        workspaceKey: wsPath,
        tool: ev.tool,
        command: ev.command,
        filePath: ev.filePath,
        isError: ev.isError,
        outputTail: ev.outputTail,
        at: ev.at,
      })
      if (res.changed) {
        hygieneService.notifyTestStateChanged(wsPath)
      }
    },
  })
  onWorkRouteMutatedRef = (info) => {
    workRouteRuntime.handleWorkRouteMutated(info)
  }
  workRouteRuntimeRef = workRouteRuntime

  const refreshLeanCodingShutter = async (): Promise<void> => {
    try {
      const [config, prefsRes] = await Promise.all([
        configStore.load(),
        runtime.services.settingsLogs.getPrefs().catch(() => null),
      ])
      const prefs = prefsRes?.ok ? prefsRes.data.prefs : {}
      const enabledKeys: string[] = []
      const workspaces = workspaceSync.getWorkspaces()
      for (const ws of workspaces) {
        const preset = readWorkspaceDispatchPreset(prefs, ws.path)
        if (resolveEffectiveLeanCoding(config, preset).enabled) {
          enabledKeys.push(ws.id, ws.path)
        }
      }
      if (config.modules.leanCoding === true && workspaces.length === 0) {
        enabledKeys.push('*')
      }
      workRouteRuntime.setLeanCodingWorkspaces(enabledKeys)
    } catch {
      workRouteRuntime.setLeanCodingWorkspaces(null)
    }
  }

  const passiveCooldownProbe = createPassiveCooldownProbeController({
    cooldownStore,
    cliPollEnabled,
    isSmartRoutingEffective: async (wsId) => (await getEffectiveSmartRouting(wsId)).enabled,
    resolveHostId: (wsId) => workspaceSync.resolveHostIdForWorkspace(wsId),
    onCooldownApplied: async (res) => {
      await appendFlowDeckEvent(dataDir, {
        event: 'cooldown_set',
        key: res.entry?.key,
        agent: res.entry?.agent,
        reasonKind: res.entry?.reasonKind,
        source: 'auto_structured',
        probeSource: res.source,
      }).catch(() => {})
      // Zero desktop notifications on passive cooldown probe; refresh P0b status bar & panel only.
      await onCooldownChangedRef('passive_probe')
    },
    onProbeCompleted: async (res, payload) => {
      await orchestration.handleCoordinatorProbeResult(res, payload).catch(() => {})
    },
  })

  const deliveryTracker = createDeliveryTracker()
  let readDeliveryOptionsRef: () => Promise<DeliveryOptions> = async () => {
    throw new Error('delivery options unavailable')
  }
  const roleClassification = createRoleClassificationController({
    pluginRoot,
    promptRegistry,
    getConfig: () => configStore.load(),
    getWorkspaceDir: () => workspaceSync.getFocusedCwd(),
    isDispatchEnabled: () => cliLaunchEnabled && workspaceSync.getWorkspaces().length > 0,
    dispatchTask: async (input) => {
      const targetCwd = workspaceSync.getFocusedCwd() || workspaceSync.getWorkspaces()[0]?.path || undefined
      const deliveryOpts = await readDeliveryOptionsRef()
      const res = await executeDelivery(
        orca,
        {
          cwd: targetCwd,
          title: `角色分类（${input.unclassifiedSkills.length} 个新角色）`,
          text: input.prompt,
          strategy: 'auto',
          autoFocus: false,
        },
        deliveryOpts,
      )
      return { ok: res.ok, message: res.detail }
    },
    onDispatchedNotice: ({ message }) => {
      orca.panels.post('flowdeck.notice', { level: 'info', message })
    },
    log,
  })
  const current: WorkerState = {
    orca,
    runtime,
    configStore,
    cooldownStore,
    promptRegistry,
    roleClassification,
    manifestCache,
    workspaceSync,
    workRouteRuntime,
    testStateTracker,
    hygieneService,
    passiveCooldownProbe,
    deliveryTracker,
    chatRegistry,
    notifications,
    orchestration,
    orchestrationWatcher,
    usageQuotaPoller,
    onboardingWatcher,
    navigationIntent,
    envHint,
    chunkStore: createRpcChunkStore(),
    inFlight: createInFlightTracker(),
    disposables: [],
    clearCooldownTimer,
    refreshStatusBar: async () => {},
  }
  state = current

  const scheduleCooldownAutoHeal = async (): Promise<void> => {
    clearCooldownTimer()
    if (state !== current) return
    const snap = await cooldownStore.getSnapshot().catch(() => null)
    if (!snap || snap.earliestExpiresAt === null || state !== current) return
    const delay = Math.min(MAX_TIMEOUT_DELAY_MS, Math.max(50, snap.earliestExpiresAt - Date.now() + 25))
    cooldownExpiryTimer = setTimeout(() => {
      cooldownExpiryTimer = undefined
      if (state !== current) return
      void (async () => {
        const before = snap.activeCount
        const after = await cooldownStore.getSnapshot().catch(() => null)
        if (after && after.activeCount < before) {
          await appendFlowDeckEvent(dataDir, {
            event: 'cooldown_auto_healed',
            remainingCount: after.activeCount,
          }).catch(() => {})
          await onCooldownChangedRef('cooldown_auto_healed')
        } else {
          await scheduleCooldownAutoHeal()
        }
      })()
    }, delay)
    cooldownExpiryTimer.unref?.()
  }

  onCooldownChangedRef = async (reason: string): Promise<void> => {
    if (state !== current) return
    const [config, coolSnap] = await Promise.all([
      configStore.load().catch(() => null),
      cooldownStore.getSnapshot().catch(() => null),
    ])
    orca.panels.post('flowdeck.routing.updated', {
      reason,
      smartRouting: config?.modules.smartRouting ?? true,
      activeCooldownCount: coolSnap?.activeCount ?? 0,
      at: Date.now(),
    })
    hygieneService.invalidate()
    await refreshLeanCodingShutter()
    await scheduleCooldownAutoHeal()
    await refreshStatusBar()
  }

  const readDeliveryOptions = async (): Promise<DeliveryOptions> => {
    const [config, prefsRes, notificationsEnabled, dispatchAutoFocus, deliveryAutoEnter] = await Promise.all([
      configStore.load(),
      runtime.services.settingsLogs.getPrefs().catch(() => null),
      readHostBoolSetting(orca, SETTING_NOTIFICATIONS_ENABLED, true),
      readHostBoolSetting(orca, SETTING_DISPATCH_AUTO_FOCUS, true),
      readHostBoolSetting(orca, SETTING_DELIVERY_AUTO_ENTER, true),
    ])
    return {
      workspaces: [...workspaceSync.getWorkspaces()],
      remoteWorkspaces: workspaceSync.getRemoteWorkspaces(),
      config,
      defaultAgent: config.dispatch.agent || 'claude',
      defaultMode: 'launch',
      deliveryMode: config.dispatch.deliveryMode,
      defaultAutoEnter: deliveryAutoEnter,
      dispatchAutoFocus,
      launchSurface: config.dispatch.launchSurface,
      defaultModel: config.dispatch.model,
      defaultEffort: config.dispatch.effort as DeliveryOptions['defaultEffort'],
      workspaceIsolation: config.dispatch.workspaceIsolation,
      notificationsEnabled,
      enableCliLaunch: cliLaunchEnabled,
      chatRegistry,
      focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
      dataDir,
      prefs: prefsRes?.ok ? prefsRes.data.prefs : {},
      getTicketLiveBinding: (wsId, key) => workRouteRuntime.getTicketLiveBinding(wsId, key),
      listIdleAgentTerminals: (wsId) => workRouteRuntime.listIdleAgentTerminals(wsId),
      getActiveWorkingTicketsInWorkspace: (wsId) => workRouteRuntime.getActiveWorkingTicketsInWorkspace(wsId),
      recordDispatch: async (input) => {
        await runtime.workRoute.recordDispatch({
          cwd: input.cwd,
          workspaceId: input.workspaceId,
          ...(input.terminalId ? { terminalId: input.terminalId } : {}),
          ...(input.orcaSessionId ? { orcaSessionId: input.orcaSessionId } : {}),
          ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
          ticketKey: input.ticketKey,
          agent: input.agent,
          title: input.title,
          action: input.action,
        })
      },
      onTerminalExited: (terminalId) => {
        runtime.workRoute.markTerminalExited(terminalId)
      },
      tracker: deliveryTracker,
      getAgentCatalog: () => (cliPollEnabled ? getAgentCatalog({ workspacePath: workspaceSync.getFocusedCwd() }).catch(() => null) : Promise.resolve(null)),
      getConcurrencyReport: (cfg) => (cliPollEnabled ? getConcurrencySnapshot({ config: cfg }).catch(() => null) : Promise.resolve(null)),
      cooldownStore,
      notifications,
      onCooldownMutated: () => onCooldownChangedRef('delivery_prelaunch'),
    }
  }
  readDeliveryOptionsRef = readDeliveryOptions

  let syncInFlight: Promise<void> | null = null
  let syncAgain = false
  refreshStatusBar = async (): Promise<void> => {
    if (syncInFlight) {
      syncAgain = true
      return syncInFlight
    }
    syncInFlight = (async (): Promise<void> => {
      do {
        syncAgain = false
        if (state !== current) return
        try {
          const focusedCwd = workspaceSync.getFocusedCwd()
          const [snapshot, locale, workRoute, sr, cooldownSnap] = await Promise.all([
            readCounts(runtime, focusedCwd),
            readLocale(runtime, cachedHostLocale),
            workRouteRuntime.getSnapshot().catch(() => null),
            getEffectiveSmartRouting(focusedCwd).catch(() => ({ config: null, enabled: true })),
            cooldownStore.getSnapshot().catch(() => null),
          ])
          if (state === current) {
            await syncStatusBar(orca, snapshot, locale, {
              workRoute,
              orchestration: orchestration.getCachedSnapshot(),
              focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
              smartRoutingEffective: sr.enabled,
              activeCooldownCount: sr.enabled ? (cooldownSnap?.activeCount ?? 0) : 0,
              refreshing,
              envHint: envHint.current(locale),
              workHint: navigationIntent.currentHint(locale),
            })
          }
        } catch {
          // status bar is advisory
        }
      } while (syncAgain && state === current)
    })().finally(() => {
      syncInFlight = null
    })
    return syncInFlight
  }
  current.refreshStatusBar = refreshStatusBar

  // =========================================================================
  // 8 Commands matching `orca-plugin.json`
  // =========================================================================
  const openStatusTargetCommand = async (): Promise<void> => {
    const focusedCwd = workspaceSync.getFocusedCwd()
    const [workRoute, sr, coolSnap] = await Promise.all([
      workRouteRuntime.getSnapshot().catch(() => null),
      getEffectiveSmartRouting(focusedCwd).catch(() => ({ enabled: true })),
      cooldownStore.getSnapshot().catch(() => null),
    ])
    const target = computeStatusBarTarget({
      hasWorkspace: Boolean(focusedCwd),
      workRoute,
      orchestration: orchestration.getCachedSnapshot(),
      smartRoutingEffective: sr.enabled,
      activeCooldownCount: sr.enabled ? (coolSnap?.activeCount ?? 0) : 0,
    })
    navigationIntent.openTargetOrConsumePending(target.view)
  }

  const newDemandCommand = async (): Promise<void> => {
    navigationIntent.dispatch({ view: 'new-demand', showWorkHint: true })
  }

  const refreshStatusCommand = async (): Promise<string> => {
    const inZh = (await readLocale(runtime, cachedHostLocale)) !== 'en'
    const cwd = workspaceSync.getFocusedCwd()
    if (!cwd) {
      envHint.set({ zh: '无聚焦工作区', en: 'No workspace' })
      await refreshStatusBar()
      return announce(current, 'warning', inZh ? NO_FOCUS_ZH : NO_FOCUS_EN)
    }
    refreshing = true
    await refreshStatusBar()
    let refresh: Awaited<ReturnType<typeof runtime.services.snapshot.refresh>>
    try {
      refresh = await runtime.services.snapshot.refresh({ cwd, force: true, reason: 'manual' })
    } catch (err) {
      refreshing = false
      envHint.set({ zh: '刷新失败', en: 'Refresh failed' })
      await refreshStatusBar()
      return announce(current, 'error', err instanceof Error ? err.message : String(err))
    } finally {
      refreshing = false
    }
    if (!refresh.ok) {
      envHint.set({ zh: '刷新失败', en: 'Refresh failed' })
      await refreshStatusBar()
      return announce(current, 'error', refresh.error.message)
    }
    workspaceSync.notifyChanged(cwd, refresh.data.rev, ['snapshot'])
    const counts = await readCounts(runtime, cwd)
    if (counts.degraded) envHint.set({ zh: '快照降级', en: 'Degraded' })
    await refreshStatusBar()
    const name = counts.workspaceName || path.basename(cwd)
    const message = inZh
      ? `FlowDeck ${name}：可接 ${counts.ready} · 故障 ${counts.bugs} · 诊断 ${counts.diagnostics}${counts.degraded ? '（降级）' : ''}`
      : `FlowDeck ${name}: ready ${counts.ready} · bug ${counts.bugs} · triage ${counts.diagnostics}${counts.degraded ? ' (degraded)' : ''}`
    return announce(current, counts.degraded ? 'warning' : 'info', message, { kind: 'switchTab', tab: 'board' })
  }

  const runSkillCommand = async (): Promise<void> => {
    navigationIntent.dispatch({ view: 'skill-quick-pick', showWorkHint: true })
  }

  const runChecksCommand = async (): Promise<string> => {
    const locale = await readLocale(runtime, cachedHostLocale)
    const cwd = workspaceSync.getFocusedCwd()
    if (!cwd) {
      envHint.set({ zh: '无聚焦工作区', en: 'No workspace' })
      await refreshStatusBar()
      return announce(current, 'warning', locale === 'en' ? NO_FOCUS_EN : NO_FOCUS_ZH)
    }
    let checks: Awaited<ReturnType<typeof runtime.services.checksSkills.runChecks>>
    try {
      checks = await runtime.services.checksSkills.runChecks({ cwd, force: true, lang: locale })
    } catch (err) {
      envHint.set({ zh: '检查失败', en: 'Checks failed' })
      await refreshStatusBar()
      return announce(current, 'error', err instanceof Error ? err.message : String(err))
    }
    if (!checks.ok) {
      envHint.set({ zh: '检查失败', en: 'Checks failed' })
      await refreshStatusBar()
      return announce(current, 'error', checks.error.message)
    }
    workspaceSync.notifyChanged(cwd, 0, ['checks'])
    await refreshStatusBar()
    navigationIntent.dispatch({ view: 'checks', showWorkHint: false })
    const message = locale === 'en'
      ? `Environment checks ${checks.data.passed}/${checks.data.total} passed`
      : `环境检查 ${checks.data.passed}/${checks.data.total} 通过`
    const healthy = checks.data.total > 0 && checks.data.passed >= checks.data.total
    return announce(current, healthy ? 'info' : 'warning', message, { kind: 'switchTab', tab: 'settings' })
  }

  const syncSkillsCommand = async (): Promise<string> => {
    const locale = await readLocale(runtime, cachedHostLocale)
    const coexistence = await getCoexistenceStatus()
    const prefsRes = await runtime.services.settingsLogs.getPrefs().catch(() => null)
    const canonicalRoot = canonicalSkillRootFor(realHomeDir)
    const manifest = await readFlowDeckSkillsManifest(canonicalRoot).catch(() => null)
    const langRes = resolveEffectiveSkillLang({
      prefs: prefsRes?.ok ? prefsRes.data.prefs : {},
      manifestLang: manifest?.lang,
    })
    const names = await listBundledSkillNames(pluginRoot, langRes.effectiveLang)
    const res = await withSkillsWriteLock(canonicalRoot, async () =>
      installSkills(
        {
          skills: names,
          targetId: 'global-shared',
          cwd: workspaceSync.getFocusedCwd() ?? undefined,
          lang: langRes.effectiveLang,
          updateOutdated: true,
        },
        {
          pluginRoot,
          realHomeDir,
          pluginVersion,
          coexistence,
        },
      ),
    )
    runtime.assembly.skills.invalidate({ reason: 'flowdeck.sync-skills' })
    workspaceSync.notifyChanged(workspaceSync.getFocusedCwd() ?? '', 0, ['skills', 'checks'])
    await refreshStatusBar()
    const count = res.copiedSkills.length + res.updatedSkills.length
    const message = locale === 'en'
      ? `Synced bundled skills (${count} updated)`
      : `已同步内置技能（更新 ${count} 项）`
    return announce(current, res.ok ? 'info' : 'warning', message)
  }

  const reloadRosterCommand = async (): Promise<string> => {
    const locale = await readLocale(runtime, cachedHostLocale)
    const config = await configStore.load()
    const loaded = await promptRegistry.loadRoster({
      config,
      workspaceDir: workspaceSync.getFocusedCwd(),
      forceReload: true,
    })
    await onCooldownChangedRef('roster_reloaded').catch(() => {})
    const message = locale === 'en'
      ? `Reloaded Role Roster (${loaded.members.length} roles)`
      : `已重载角色名录（共 ${loaded.members.length} 个角色）`
    return announce(current, 'info', message)
  }

  try {
    await workspaceSync.refreshFromHost()
    await refreshLeanCodingShutter()
    await workRouteRuntime.syncAndReconcile().catch(() => {})

    const unsubscribeHygiene = hygieneService.onSnapshotChanged(({ workspacePath, snapshot }) => {
      if (state !== current) return
      if (snapshot.coverage.reasons.includes('module_disabled')) return
      orca.panels.post('flowdeck.hygiene.changed', { workspacePath, snapshot })
    })
    current.disposables.push({ dispose: unsubscribeHygiene })

    current.disposables.push(
      ...registerFlowDeckRpcHandlers({
        orca,
        inFlight: current.inFlight,
        core,
        runtime,
        workspaceSync,
        workRouteRuntime,
        deliveryTracker,
        navigationIntent,
        chunkStore: current.chunkStore,
        configStore,
        cooldownStore,
        promptRegistry,
        roleClassification,
        chatRegistry,
        orchestration,
        onboardingWatcher,
        dataDir,
        pluginRoot,
        pluginVersion,
        coreVersion,
        realHomeDir,
        log,
        readDeliveryOptions,
        refreshStatusBar,
        onRoutingUpdated: (reason) => onCooldownChangedRef(reason),
        onCooldownMutated: (reason) => onCooldownChangedRef(reason),
        onOrchestrationSnapshotRead: (snap) => {
          orchestrationWatcher.recordSnapshot(snap)
          if (cliPollEnabled) {
            orchestrationWatcher.wake({ force: true })
          }
        },
        getCoexistenceStatus,
        dismissCoexistenceForSession,
        enableCliLaunch: cliLaunchEnabled,
        onHostLocale: (nextLocale) => {
          if (cachedHostLocale !== nextLocale) {
            cachedHostLocale = nextLocale
            void refreshStatusBar()
          }
        },
      }),
    )

    current.disposables.push(
      orca.commands.register('flowdeck.open-status-target', () => current.inFlight.track(openStatusTargetCommand)),
      orca.commands.register('flowdeck.new-demand', () => current.inFlight.track(newDemandCommand)),
      orca.commands.register('flowdeck.refresh-status', () => current.inFlight.track(refreshStatusCommand)),
      orca.commands.register('flowdeck.focus-active-ticket', () => current.inFlight.track(() => workRouteRuntime.focusActiveTicket())),
      orca.commands.register('flowdeck.run-skill', () => current.inFlight.track(runSkillCommand)),
      orca.commands.register('flowdeck.run-checks', () => current.inFlight.track(runChecksCommand)),
      orca.commands.register('flowdeck.sync-skills', () => current.inFlight.track(syncSkillsCommand)),
      orca.commands.register('flowdeck.reload-roster', () => current.inFlight.track(reloadRosterCommand)),
    )

    const onWorkspaceEvent = (): void => {
      workspaceSync
        .refreshFromHost()
        .then(async (snapshot) => {
          onboardingWatcher.switchWorkspace(snapshot.focusedCwd)
          await refreshLeanCodingShutter()
          await workRouteRuntime.syncAndReconcile().catch(() => {})
          if (snapshot.changed) {
            workRouteRuntime.notifyOrchestrationChanged()
            await refreshStatusBar()
          }
        })
        .catch(() => {})
    }

    // Single `agent.status.changed` dispatcher sharing `<= 2s` CLI snapshot;
    // skips passive cooldown probe branch when `smartRouting === false`.
    current.disposables.push(
      orca.events.on('workspace.changed', onWorkspaceEvent),
      orca.events.on('workspace.created', onWorkspaceEvent),
      orca.events.on('workspace.removed', (payload) => {
        const removedWsId = typeof (payload as { workspaceId?: unknown })?.workspaceId === 'string'
          ? (payload as { workspaceId: string }).workspaceId.trim()
          : ''
        const removedWsPath = removedWsId ? resolveWorkspacePathFromId(removedWsId) : null
        if (removedWsPath) {
          hygieneService.invalidate(removedWsPath)
          testStateTracker.clearWorkspace(removedWsPath)
        }
        workRouteRuntime.handleWorkspaceRemoved(payload)
        onWorkspaceEvent()
      }),
      orca.events.on('agent.status.changed', (payload) => {
        onboardingWatcher.handleAgentStatusChanged(payload)
        workRouteRuntime.handleAgentStatusChanged(payload)
        // Gate 1 fast-path: only invoke passive probe when outcome === 'failure'
        const rec = payload as unknown as {
          paneKey?: string | null
          terminalId?: string | null
          sessionId?: string | null
          workspaceId?: string | null
          hostId?: string | null
          agent?: string | null
          state?: string | null
          mainAgent?: { state?: string | null; outcome?: string | null } | null
        }
        if (rec?.mainAgent?.outcome === 'failure') {
          passiveCooldownProbe.handleAgentStatusChanged(rec)
        } else if (rec?.mainAgent?.outcome === 'success') {
          orchestration.observeCoordinatorTurnSuccess(rec)
        } else if (
          rec?.mainAgent?.outcome === 'unconfirmed'
          || rec?.mainAgent?.outcome === 'interruption'
          || rec?.mainAgent?.outcome === 'cancellation'
        ) {
          void orchestration.handleCoordinatorUncertainOutcome(rec).catch(() => {})
        }
        const status = typeof rec?.state === 'string'
          ? rec.state
          : (typeof rec?.mainAgent?.state === 'string' ? rec.mainAgent.state : null)
        if (status === 'done' || status === 'waiting') {
          const wsPath = resolveWorkspacePathFromId(rec?.workspaceId)
          if (wsPath) {
            hygieneService.notifyAgentStatusChanged(wsPath, status)
          }
        }
      }),
    )

    // Single observe-only `agent.tool.after` Hook (strictly M7-pure `< 5ms`)
    if (typeof orca.hooks?.on === 'function') {
      current.disposables.push(
        orca.hooks.on('agent.tool.after', (event, next) => {
          onboardingWatcher.markToolAfterDirty()
          return workRouteRuntime.handleToolAfterHook(event, next)
        }),
      )
    }

    if (typeof orca.settings?.onDidChange === 'function') {
      current.disposables.push(
        orca.settings.onDidChange((change) => {
          if (state !== current) return
          const key = typeof change?.key === 'string' ? change.key : ''
          if (key === SETTING_DATA_DIR) {
            void resolveDataDir(orca, process.env, realHomeDir).then((res) => syncDataDirPointer(res, realHomeDir))
            log('[flowdeck] setting dataDir changed; reload the plugin for the new directory to take effect')
            return
          }
          if (key === SETTING_NOTIFICATIONS_ENABLED) {
            void (async () => {
              const enabled = await isNotificationsEnabled().catch(() => false)
              if (enabled && cliPollEnabled) {
                orchestrationWatcher.wake()
                if (!orchestrationWatcher.isWatching()) {
                  void orchestrationWatcher.probeOnce().catch(() => {})
                }
              }
              await workRouteRuntime.refreshDwellNotifications().catch(() => {})
            })()
          }
        }),
      )
    }

    onboardingWatcher.switchWorkspace(workspaceSync.getFocusedCwd())
    void scheduleCooldownAutoHeal().catch(() => {})
    void getCoexistenceStatus().catch(() => {})
    await within(refreshStatusBar(), STARTUP_STATUS_BUDGET_MS)
    if (cliPollEnabled) {
      void orchestrationWatcher.probeOnce().catch(() => {})
    }
    if (cliLaunchEnabled) {
      void roleClassification.checkAndDispatch('startup').catch(() => {})
    }
    roleClassification.startPeriodicCheck()
  } catch (err) {
    await deactivate()
    throw err
  }
}

export default activate
