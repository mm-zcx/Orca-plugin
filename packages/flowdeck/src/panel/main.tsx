/**
 * packages/flowdeck/src/panel/main.tsx
 *
 * Classic IIFE browser entry point for Orca FlowDeck zero-React lightweight `h()` TSX panel.
 * Bundled by `packages/flowdeck/scripts/build-panel.mjs` into `plugins/flowdeck/panel/{app.js,app.css}`.
 */
import './styles/panel.css'
import { createRenderScheduler, h, renderToDom } from './ui-runtime.ts'
import {
  createEmptyLiveState,
  createFlowDeckStore,
  createPresetState,
  type DemoPresetId,
  type FlowDeckStore,
  type ThemeMode,
} from './store.ts'
import { createFlowDeckRpcClient, type OrcaWindowBridgeLike } from './rpc/client.ts'
import { createPanelActions, FlowDeckApp } from './App.ts'
import type { FlowDeckPanelActions } from './actions.ts'
import { normalizeScopePath } from './domain/work-route-takeover.ts'
import type {
  CodeHygieneTestState,
  FlowDeckBootstrapData,
  HygieneGetResult,
  LeanCodingRulesStatusResult,
  RosterSearchResult,
  RoutingHealthResult,
  WorkspacePresetGetResult,
} from '../../../../plugins/flowdeck/src/orca-types.ts'
import type { SnapshotReadData, TicketsMapDetailData } from '../shared/api-contract/index.ts'

declare global {
  interface Window {
    orca?: OrcaWindowBridgeLike
    __FD_BOOTED__?: boolean
    __FLOWDECK_HARNESS_OPTIONS__?: {
      readonly preset?: DemoPresetId
      readonly showSimulatedStatusBar?: boolean
    }
    __FLOWDECK_PANEL__?: {
      readonly store: FlowDeckStore
      readonly actions: FlowDeckPanelActions
      loadPreset(preset: DemoPresetId): void
      setTheme(theme: ThemeMode): void
      simulateAllCooled(): void
      simulateUncertain(): void
      simulateRemoteHost(remote: boolean): void
      setHygieneTestState(testState: CodeHygieneTestState | null): void
      flush(): void
    }
  }
}

function readHostTheme(doc: Document): ThemeMode {
  const root = doc.documentElement
  if (root.dataset.theme === 'dark' || root.classList.contains('dark')) return 'dark'
  if (root.dataset.theme === 'light' || root.classList.contains('light')) return 'light'
  return 'dark'
}

function applyHostTheme(mode: ThemeMode, store: FlowDeckStore, doc: Document): void {
  doc.documentElement.dataset.theme = mode
  store.setSlice('ui', { theme: mode })
}

async function hydrateSelectedMapDetail(
  store: FlowDeckStore,
  rpc: ReturnType<typeof createFlowDeckRpcClient>,
  cwd: string,
): Promise<void> {
  if (!rpc.isConnected || !cwd) return
  const st = store.getState().map
  const container =
    st.containers.find((c) => c.id === st.selectedContainerId)
    || st.containers.find((c) => c.key === st.mapKey)
    || null
  const key = container?.key || st.mapKey
  const containerId = container?.id || st.selectedContainerId || key
  if (!key) return
  const scope = {
    cwd,
    key,
    ...(container?.effortId ? { effort: container.effortId } : {}),
  }
  store.setSlice('map', (prev) => ({
    ...prev,
    loading: prev.tickets.length === 0,
    syncingLive: true,
    error: null,
  }))
  const proj = await rpc.request<TicketsMapDetailData>('flowdeck.tickets.mapDetail', {
    ...scope,
    mode: 'projection',
  }).catch(() => null)
  if (proj?.ok && proj.data) {
    store.applyMapDetail(containerId, proj.data, { live: false })
  }
  const live = await rpc.request<TicketsMapDetailData>('flowdeck.tickets.mapDetail', {
    ...scope,
    mode: 'live',
  }).catch(() => null)
  if (live?.ok && live.data) {
    store.applyMapDetail(containerId, live.data, { live: true })
  } else if (live && !live.ok) {
    if (proj?.ok) store.setSlice('map', { syncingLive: false })
    else store.applyMapDetailError(containerId, live.error.message)
  } else {
    store.setSlice('map', { loading: false, syncingLive: false })
  }
}

const BACKGROUND_REFRESH_COOLDOWN_MS = 10_000
const bgRefreshInFlight = new Set<string>()
const bgRefreshLastAt = new Map<string, number>()

async function triggerBackgroundSnapshotRefresh(
  store: FlowDeckStore,
  rpc: ReturnType<typeof createFlowDeckRpcClient>,
  cwd: string,
  reason: 'startup' | 'focus',
  opts?: { readonly bypassCooldown?: boolean },
): Promise<void> {
  if (!rpc.isConnected || !cwd) return
  const now = Date.now()
  if (bgRefreshInFlight.has(cwd)) return
  if (!opts?.bypassCooldown) {
    const lastAt = bgRefreshLastAt.get(cwd) ?? 0
    if (now - lastAt < BACKGROUND_REFRESH_COOLDOWN_MS) return
  }
  bgRefreshInFlight.add(cwd)
  bgRefreshLastAt.set(cwd, now)
  try {
    const refreshRes = await rpc.request<{ cwd?: string; rev?: number }>('flowdeck.snapshot.refresh', {
      cwd,
      force: true,
      reason,
    }).catch(() => null)
    if (!refreshRes?.ok) return
    if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return
    const readRes = await rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd }).catch(() => null)
    if (!readRes?.ok || !readRes.data) return
    if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return
    store.applySnapshotRead(readRes.data)
    void hydrateSelectedMapDetail(store, rpc, cwd)
  } finally {
    bgRefreshInFlight.delete(cwd)
  }
}

async function hydrateFromWorker(
  store: FlowDeckStore,
  rpc: ReturnType<typeof createFlowDeckRpcClient>,
  actions: FlowDeckPanelActions,
): Promise<void> {
  if (!rpc.isConnected) return
  try {
    const locale = (typeof window !== 'undefined' && typeof window.orca?.locale === 'string' && window.orca.locale.trim())
      ? window.orca.locale.trim()
      : 'zh'
    const boot = await rpc.invoke<FlowDeckBootstrapData>('flowdeck.bootstrap', { locale })
    if (boot) {
      store.applyBootstrap(boot)
      if (boot.pendingNavigationIntent?.id) {
        void rpc.ackNavigationIntent(boot.pendingNavigationIntent.id)
      }
      const cwd = boot.focusedCwd || boot.workspaces?.[0]?.path
      const rosterPromise = rpc.invoke<RosterSearchResult>('flowdeck.roster.search', { limit: 500 }).catch(() => null)
      if (cwd) {
        const runtimePromise = actions.syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'startup' })
        const [snapRes, health, hygieneRes, leanRulesRes, presetRes, rosterRes] = await Promise.all([
          rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd }).catch(() => null),
          rpc.invoke<RoutingHealthResult>('flowdeck.routing.health', { cwd }).catch(() => null),
          rpc.invoke<HygieneGetResult>('flowdeck.hygiene.get', { cwd }).catch(() => null),
          rpc.invoke<LeanCodingRulesStatusResult>('flowdeck.rules.leanCoding.status', { cwd }).catch(() => null),
          rpc.invoke<WorkspacePresetGetResult>('flowdeck.workspace.preset.get', { cwd }).catch(() => null),
          rosterPromise,
        ])
        store.batch(() => {
          if (snapRes?.ok && snapRes.data) store.applySnapshotRead(snapRes.data)
          else if (snapRes && !snapRes.ok) store.applySnapshotError(snapRes.error.message)
          else store.setSlice('board', { loading: false })
          if (health?.ok) store.applyRoutingHealth(health)
          if (hygieneRes?.ok) store.applyHygieneResult(hygieneRes)
          if (leanRulesRes?.ok) store.applyLeanRulesStatus(leanRulesRes)
          if (presetRes?.ok) store.setSlice('workspace', { preset: presetRes.preset ? { ...presetRes.preset } : {} })
          if (rosterRes?.ok) store.applyRosterResult(rosterRes)
        })
        await runtimePromise
        if (snapRes?.ok && snapRes.data) {
          void hydrateSelectedMapDetail(store, rpc, cwd)
        }
        // Stale-while-revalidate: first paint replays local SQLite immediately, then refresh remote in background
        void triggerBackgroundSnapshotRefresh(store, rpc, cwd, 'startup', { bypassCooldown: true })
      } else {
        const rosterRes = await rosterPromise
        store.batch(() => {
          if (rosterRes?.ok) store.applyRosterResult(rosterRes)
          store.setSlice('board', { loading: false })
        })
      }
    }
  } catch {
    store.setSlice('board', { loading: false })
    store.setSlice('ui', { booted: true })
  }
}

function mountPanel(): void {
  const container = document.getElementById('root')
  if (!container) return

  const orcaBridge = window.orca
  const harnessOpts = window.__FLOWDECK_HARNESS_OPTIONS__
  const rpc = createFlowDeckRpcClient(orcaBridge?.plugin)

  const initialState = harnessOpts?.preset
    ? createPresetState(harnessOpts.preset)
    : (rpc.isConnected ? createEmptyLiveState() : createPresetState('routing_normal'))
  const store = createFlowDeckStore(initialState)
  const actions = createPanelActions(store, rpc)
  if (rpc.isConnected) actions.refreshUsageKeyStatus()
  const showSimulatedStatusBar = Boolean(harnessOpts?.showSimulatedStatusBar)

  applyHostTheme(readHostTheme(document), store, document)

  const paint = (): void => {
    const state = store.getState()
    renderToDom(
      <FlowDeckApp
        state={state}
        actions={actions}
        showSimulatedStatusBar={showSimulatedStatusBar}
      />,
      container,
      document,
    )
    scheduler.syncCountdownLoop(
      () => store.hasActiveCountdowns(),
      () => {
        store.tickCountdowns(Date.now())
      },
    )
  }

  const scheduler = createRenderScheduler(paint, { useRaf: true })
  store.subscribe(() => scheduler.schedule())

  // Wire host theme updates
  if (orcaBridge?.theme && typeof orcaBridge.theme.onChange === 'function') {
    orcaBridge.theme.onChange((ev) => {
      const next: ThemeMode = ev?.colorScheme === 'light' ? 'light' : 'dark'
      applyHostTheme(next, store, document)
    })
  }

  // Wire all 8 PluginPanelEvents + 300ms flowdeck.intent.ack handshake
  rpc.wireNavigationIntents((intent) => {
    store.applyNavigationIntent(intent)
  })
  rpc.on('flowdeck.workroute.changed', (snap) => {
    if (snap) store.applyWorkRouteSnapshot(snap, { fromPush: true })
  })
  rpc.on('flowdeck.hygiene.changed', (ev) => {
    if (ev) store.applyHygieneChanged(ev)
  })
  const rereadWorkspacePreset = (cwd: string): void => {
    if (!cwd) return
    void rpc.invoke<WorkspacePresetGetResult>('flowdeck.workspace.preset.get', { cwd })
      .then((res) => {
        if (!res?.ok) return
        if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return
        store.setSlice('workspace', { preset: res.preset ? { ...res.preset } : {} })
      })
      .catch(() => {})
  }

  rpc.on('flowdeck.routing.updated', () => {
    const cwd = store.getState().workspace.path
    rereadWorkspacePreset(cwd)
    void rpc.invoke<RoutingHealthResult>('flowdeck.routing.health', { cwd }).then((h) => {
      if (h?.ok) store.applyRoutingHealth(h)
    }).catch(() => {})
    void rpc.invoke<HygieneGetResult>('flowdeck.hygiene.get', { cwd }).then((res) => {
      if (res?.ok) store.applyHygieneResult(res)
    }).catch(() => {})
    void rpc.invoke<LeanCodingRulesStatusResult>('flowdeck.rules.leanCoding.status', { cwd }).then((res) => {
      if (res?.ok) store.applyLeanRulesStatus(res)
    }).catch(() => {})
    void rpc.invoke<RosterSearchResult>('flowdeck.roster.search', { limit: 500 }).then((res) => {
      if (res?.ok) store.applyRosterResult(res)
    }).catch(() => {})
  })
  rpc.on('flowdeck.migration.updated', (ev) => {
    if (ev?.coexistence) {
      store.setSlice('workspace', { coexistence: ev.coexistence })
    }
  })
  rpc.on('flowdeck.notice', (ev) => {
    if (ev?.message) {
      store.pushToast(ev.message, ev.level === 'error' ? 'danger' : ev.level)
    }
  })
  rpc.on('flowdeck.focus.changed', (ev) => {
    if (ev?.cwd) {
      const prevPath = store.getState().workspace.path
      const isPinned = store.getState().workspace.pinned
      store.setSlice('workspace', (prev) => ({
        ...prev,
        hostFocusedCwd: ev.cwd!,
        path: prev.pinned ? prev.path : ev.cwd!,
        name: prev.pinned ? prev.name : (ev.cwd!.split('/').filter(Boolean).pop() || prev.name),
      }))
      if (isPinned) return
      const cwd = store.getState().workspace.path
      const scopeChanged = Boolean(prevPath && normalizeScopePath(prevPath) !== normalizeScopePath(cwd))
      if (scopeChanged) {
        store.setSlice('ui', {
          subviewStack: [],
          subview: null,
          ticketDetail: null,
          ticketDetailCache: {},
        })
      }
      void actions.syncRuntimeFromWorker(cwd, {
        orchestration: true,
        clearFirst: scopeChanged,
        reason: 'focus-changed',
      })
      rereadWorkspacePreset(cwd)
      void rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd }).then((res) => {
        if (res?.ok && res.data) {
          store.applySnapshotRead(res.data)
          void hydrateSelectedMapDetail(store, rpc, cwd)
        } else if (res && !res.ok) {
          store.applySnapshotError(res.error.message)
        }
        void triggerBackgroundSnapshotRefresh(store, rpc, cwd, 'focus')
      }).catch(() => {})
      void rpc.invoke<HygieneGetResult>('flowdeck.hygiene.get', { cwd }).then((res) => {
        if (res?.ok) store.applyHygieneResult(res)
      }).catch(() => {})
      void rpc.invoke<LeanCodingRulesStatusResult>('flowdeck.rules.leanCoding.status', { cwd }).then((res) => {
        if (res?.ok) store.applyLeanRulesStatus(res)
      }).catch(() => {})
      void rpc.invoke<RosterSearchResult>('flowdeck.roster.search', { limit: 500 }).then((res) => {
        if (res?.ok) store.applyRosterResult(res)
      }).catch(() => {})
    }
  })
  rpc.on('flowdeck.changed', (ev) => {
    if (ev?.cwd) {
      store.setSlice('board', { rev: ev.rev })
      const activeCwd = store.getState().workspace.path
      if (!activeCwd || ev.cwd === activeCwd) {
        void rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd: ev.cwd }).then((res) => {
          if (res?.ok && res.data) {
            store.applySnapshotRead(res.data)
            void hydrateSelectedMapDetail(store, rpc, ev.cwd!)
          }
        }).catch(() => {})
      }
    }
  })

  // Expose controlled handle for headless verification harness
  window.__FLOWDECK_PANEL__ = {
    store,
    actions,
    loadPreset(preset: DemoPresetId) {
      const theme = store.getState().ui.theme
      const next = createPresetState(preset)
      store.replaceState({ ...next, ui: { ...next.ui, theme } })
      scheduler.flushSync()
    },
    setTheme(theme: ThemeMode) {
      applyHostTheme(theme, store, document)
      scheduler.flushSync()
    },
    simulateAllCooled() {
      const now = Date.now()
      store.batch(() => {
        store.setSlice('routing', (prev) => ({
          ...prev,
          config: { ...prev.config, modules: { smartRouting: true } },
          cooldowns: ['claude', 'antigravity', 'codex', 'dsh', 'opencode'].map((id) => ({
            key: `agent:${id}`,
            scope: 'agent' as const,
            agent: id,
            model: null,
            reasonKind: 'rate_limit_429' as const,
            source: 'manual' as const,
            expiresAt: now + 10 * 60 * 1000,
            remainingMs: 10 * 60 * 1000,
            message: '全员限流测试',
          })),
        }))
        store.setSlice('workspace', (prev) => ({ ...prev, preset: { ...prev.preset, smartRouting: undefined } }))
        store.setSlice('ui', {
          subview: null,
          activeTab: 'board',
          dispatchBanner: {
            tone: 'danger',
            kind: 'all_cooled',
            title: '全部备用跳均在冷却 · 严禁自动盲派',
            detail: '已拦截自动派发，最早解锁约 10m 后；请手动恢复冷却或在确认派发中决策。',
          },
        })
      })
      scheduler.flushSync()
    },
    simulateUncertain() {
      store.setSlice('ui', {
        subview: null,
        activeTab: 'board',
        dispatchBanner: {
          tone: 'danger',
          kind: 'uncertain',
          title: 'uncertain 硬停 · 禁止自动切备用且禁止写入冷却',
          detail: '收到 outcome_unknown / agent_session_operation_unknown：为防止并发双跑，已硬停自动切备用，请先核查活跃会话再决定是否重试。',
        },
      })
      scheduler.flushSync()
    },
    simulateRemoteHost(remote: boolean) {
      const st = store.getState()
      store.batch(() => {
        store.setSlice('workspace', {
          hostKind: remote ? 'relayed-wsl' : 'local',
          omittedHostIds: ['relayed-wsl:Ubuntu'],
        })
        if (remote) {
          store.setSlice('workroute', {
            hygieneExpanded: true,
            hygieneSnapshot: {
              workspacePath: st.workspace.path,
              computedAt: Date.now(),
              level: st.workroute.hygieneSnapshot?.level || 'ultra',
              coverage: {
                state: 'unobserved',
                reasons: ['remote_host_skipped'],
                gitObserved: false,
                testsObserved: false,
                externalBandObserved: false,
              },
              reuse: { reusePct: null, reused: null, created: null },
              callers: { openCount: null, locations: [] },
              tests: { state: null },
              debt: { shortcutCount: null, noTriggerCount: null },
              externalBand: null,
            },
          })
        }
      })
      scheduler.flushSync()
    },
    setHygieneTestState(testState: CodeHygieneTestState | null) {
      store.setSlice('workroute', (prev) => {
        if (!prev.hygieneSnapshot) return prev
        return {
          ...prev,
          hygieneSnapshot: {
            ...prev.hygieneSnapshot,
            tests: {
              ...prev.hygieneSnapshot.tests,
              state: testState,
              passed: testState === 'pass' ? 18 : (testState === 'fail' ? 16 : prev.hygieneSnapshot.tests.passed),
              failed: testState === 'fail' ? 2 : 0,
            },
          },
        }
      })
      scheduler.flushSync()
    },
    flush() {
      scheduler.flushSync()
    },
  }

  // Initial synchronous paint & boot signal
  scheduler.flushSync()
  window.__FD_BOOTED__ = true

  if (rpc.isConnected && !harnessOpts?.preset) {
    void hydrateFromWorker(store, rpc, actions)
  }

  // Visible WorkRoute Tab 6s local-read polling (#139 §2.3)
  const workRoutePollTimer = rpc.isConnected && !harnessOpts?.preset
    ? setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        const st = store.getState()
        if (st.ui.activeTab !== 'workroute' || st.ui.subview !== null || !st.workspace.path) return
        void actions.syncRuntimeFromWorker(st.workspace.path, { orchestration: false, reason: 'poll-6s' })
      }, 6_000)
    : null

  window.addEventListener('beforeunload', () => {
    if (workRoutePollTimer !== null) clearInterval(workRoutePollTimer)
    scheduler.dispose()
    rpc.dispose()
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountPanel, { once: true })
} else {
  mountPanel()
}
