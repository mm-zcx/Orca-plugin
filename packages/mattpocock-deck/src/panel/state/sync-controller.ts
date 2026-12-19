/**
 * sync-controller.ts —— keeps the store in step with the panel worker: workspace adoption, periodic
 * polling and attention heartbeats while the pane is on screen, preference writes.
 */

import type { WorkspaceSummaryItem } from '../../shared/api-contract/index.js'
import { ATTENTION_HEARTBEAT_MS, SYNC_POLL_GRID_MS } from '../../shared/time-config/src/values.js'
import { isStaleOrAbortedResult, type DeckApiClient } from '../rpc/DeckApiClient.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import {
  canonicalizeWorkspaceCwd,
  type WebClientStore,
  type WorkspaceFollowMode,
} from './store.js'
import {
  createVisibilityWatcher,
  isPaneVisible,
  type VisibilityDocumentLike,
  type VisibilityWatchHandle,
  type VisibilityWindowLike,
} from './visibility.js'

function projectNameFromCwd(cwd: string): string | null {
  const clean = String(cwd || '').trim().replace(/[\\/]+$/, '')
  if (!clean) return null
  const parts = clean.split(/[\\/]/)
  return parts[parts.length - 1] || clean
}

function makeWindowId(): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { randomUUID?: () => string } }) : undefined
  if (g?.crypto && typeof g.crypto.randomUUID === 'function') {
    return `orca-pane-${g.crypto.randomUUID()}`
  }
  return `orca-pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export interface SyncControllerOptions {
  readonly api: DeckApiClient
  readonly store: WebClientStore
  readonly host: PanelHost
  readonly windowId?: string
  readonly pollIntervalMs?: number
  readonly attentionIntervalMs?: number
  readonly windowObj?: VisibilityWindowLike | null
  readonly documentObj?: VisibilityDocumentLike | null
  readonly ResizeObserverCtor?: typeof ResizeObserver | null
  readonly setIntervalImpl?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>
  readonly clearIntervalImpl?: (id: ReturnType<typeof setInterval>) => void
}

export interface SyncController {
  start(): Promise<void>
  stop(): void
  isVisible(): boolean
  /** True while the pane is on screen and shows the host's workspace (or the host named none). */
  isActive(): boolean
  recheckVisibility(): boolean
  setContainerElement(el: Element | null): void
  switchWorkspace(cwd: string, explicitMode?: WorkspaceFollowMode): Promise<void>
  syncToHostWorkspace(): Promise<void>
  refreshCurrent(force?: boolean): Promise<void>
  applyWriteRev(cwd?: string): Promise<void>
  pollOnce(): Promise<void>
  updatePref(key: string, value: string): Promise<boolean>
  removePref(key: string): Promise<boolean>
  addManualWorkspace(cwd: string): Promise<void>
}

export function createSyncController(options: SyncControllerOptions): SyncController {
  const { api, store, host } = options
  const windowId = options.windowId || makeWindowId()
  const pollIntervalMs = options.pollIntervalMs ?? SYNC_POLL_GRID_MS
  const attentionIntervalMs = options.attentionIntervalMs ?? ATTENTION_HEARTBEAT_MS
  const win = options.windowObj !== undefined ? options.windowObj : (typeof window !== 'undefined' ? window : null)
  const doc = options.documentObj !== undefined ? options.documentObj : (typeof document !== 'undefined' ? document : null)
  const setInt = options.setIntervalImpl ?? ((fn, ms) => globalThis.setInterval(fn, ms))
  const clearInt = options.clearIntervalImpl ?? ((id) => globalThis.clearInterval(id))

  let started = false
  let stopped = false
  let visible = isPaneVisible(win, doc)
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let attentionTimer: ReturnType<typeof setInterval> | null = null
  let watcher: VisibilityWatchHandle | null = null
  let latestHostUris: string[] = []
  let pollInFlight = false
  let refreshInFlight = false
  let refreshEpochInFlight = 0
  let prefWriteQueue: Promise<unknown> = Promise.resolve()
  const pendingPrefs: Record<string, string | null> = {}

  const applyPendingPrefsOverlay = (base: Readonly<Record<string, string>>): Record<string, string> => {
    const merged: Record<string, string> = { ...base }
    for (const [k, v] of Object.entries(pendingPrefs)) {
      if (v === null) delete merged[k]
      else merged[k] = v
    }
    return merged
  }

  let offHostWorkspaces: () => void = () => {}
  let offApiConn: () => void = () => {}
  let offApiRecovered: () => void = () => {}

  const stopTimers = (): void => {
    if (pollTimer !== null) { clearInt(pollTimer); pollTimer = null }
    if (attentionTimer !== null) { clearInt(attentionTimer); attentionTimer = null }
  }

  const isActive = (): boolean => {
    if (!visible) return false
    const view = store.getState().view
    if (!view.activeCwd) return false
    if (view.hostCwd) {
      return canonicalizeWorkspaceCwd(view.hostCwd) === canonicalizeWorkspaceCwd(view.activeCwd)
    }
    return true
  }

  const reportAttention = async (): Promise<void> => {
    if (stopped || !isActive()) return
    await api.call(
      'deck.workspace.attention',
      { windowId, cwd: store.getState().view.activeCwd || null, visible: true },
      { workspaceScoped: false, domain: 'attention', abortPreviousInDomain: true },
    )
  }

  const readFullWorkspace = async (cwd: string, epoch: number): Promise<void> => {
    if (!cwd || stopped || epoch !== api.getSwitchEpoch()) return
    store.setWorkspaceSyncState(cwd, 'loading')
    const locale = store.getState().view.prefs.locale
    const [snapRes, checksRes, colorsRes] = await Promise.all([
      api.call('deck.snapshot.read', { cwd, view: 'board' }, { epoch, workspaceScoped: true, domain: 'snapshot-read', abortPreviousInDomain: true }),
      api.call('deck.checks.list', { cwd, lang: locale }, { epoch, workspaceScoped: true, domain: 'checks', abortPreviousInDomain: true }),
      api.call('deck.workspace.labelColors.list', { cwd }, { epoch, workspaceScoped: true, domain: 'label-colors', abortPreviousInDomain: true }),
    ])
    if (stopped || epoch !== api.getSwitchEpoch()) return

    if (snapRes.ok) {
      store.applySnapshotRead(cwd, snapRes.data, { degraded: Boolean(snapRes.meta?.degraded) })
    } else if (!isStaleOrAbortedResult(snapRes)) {
      store.setWorkspaceSyncState(cwd, 'degraded', snapRes.error.message)
    }
    if (checksRes.ok && !isStaleOrAbortedResult(checksRes)) store.applyChecks(cwd, checksRes.data)
    if (colorsRes.ok && !isStaleOrAbortedResult(colorsRes)) store.applyLabelColors(cwd, colorsRes.data.rows)
  }

  const refreshCurrent = async (force = true): Promise<void> => {
    const activeCwd = store.getState().view.activeCwd
    if (!activeCwd || stopped) return
    const epoch = api.getSwitchEpoch()
    if (refreshInFlight && refreshEpochInFlight === epoch) return
    refreshInFlight = true
    refreshEpochInFlight = epoch
    try {
      store.setWorkspaceSyncState(activeCwd, 'loading')
      await api.call('deck.snapshot.refresh', { cwd: activeCwd, reason: 'manual', force }, { epoch, workspaceScoped: true, domain: 'snapshot-refresh', abortPreviousInDomain: true })
      if (stopped || epoch !== api.getSwitchEpoch()) return
      await readFullWorkspace(activeCwd, epoch)
    } finally {
      if (refreshEpochInFlight === epoch) {
        refreshInFlight = false
      }
    }
  }

  const pollOnce = async (): Promise<void> => {
    if (stopped || !isActive() || pollInFlight) return
    const activeCwd = store.getState().view.activeCwd
    if (!activeCwd) return
    const epoch = api.getSwitchEpoch()
    const bucket = store.getWorkspaceBucket(activeCwd)
    if (!bucket || bucket.snapshot === null) {
      await readFullWorkspace(activeCwd, epoch)
      return
    }

    pollInFlight = true
    try {
      const res = await api.snapshotChanges(
        { cwd: activeCwd, sinceRev: bucket.rev, ...(bucket.etag ? { etag: bucket.etag } : {}) },
        { epoch, backgroundPoll: true },
      )
      if (stopped || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        store.setWorkspaceSyncState(activeCwd, 'degraded', res.error.message)
        return
      }
      const { needsFullRead } = store.applySnapshotChanges(activeCwd, res.data)
      if (needsFullRead && !stopped && epoch === api.getSwitchEpoch()) {
        await readFullWorkspace(activeCwd, epoch)
      }
    } finally {
      pollInFlight = false
    }
  }

  const reconcileSyncTimers = (): void => {
    if (stopped || !isActive()) {
      stopTimers()
      return
    }
    if (pollTimer === null) {
      pollTimer = setInt(() => { void pollOnce() }, pollIntervalMs)
    }
    if (attentionTimer === null) {
      attentionTimer = setInt(() => { void reportAttention() }, attentionIntervalMs)
    }
  }

  const switchWorkspace = async (cwd: string, explicitMode?: WorkspaceFollowMode): Promise<void> => {
    const clean = String(cwd || '').trim()
    if (!clean || stopped) return
    const hostCwd = store.getState().view.hostCwd
    const isHost = Boolean(hostCwd && canonicalizeWorkspaceCwd(hostCwd) === canonicalizeWorkspaceCwd(clean))
    const nextMode: WorkspaceFollowMode = explicitMode ?? (isHost ? 'follow' : 'pinned')
    const nextEpoch = api.advanceSwitchEpoch()
    store.setActiveWorkspace(clean, nextMode, nextEpoch)
    reconcileSyncTimers()
    if (!visible) return
    void reportAttention()
    await readFullWorkspace(clean, nextEpoch)
  }

  const resolveHostWorkspaces = async (rawUris: string[], adoptIfFollow: boolean): Promise<void> => {
    if (stopped) return
    latestHostUris = [...rawUris]
    const listRes = await api.call(
      'deck.workspace.list',
      { ...(rawUris.length > 0 ? { workspaceUris: rawUris } : {}) },
      { workspaceScoped: false, domain: 'workspace-list', abortPreviousInDomain: true },
    )
    if (stopped || !listRes.ok) return

    const wasActive = isActive()
    const hostResolved = listRes.data.resolvedCwd || ''
    store.setWorkspaces(listRes.data.workspaces, hostResolved)

    const view = store.getState().view
    let switched = false
    if (hostResolved && ((adoptIfFollow && view.mode === 'follow') || !view.activeCwd)) {
      const same = view.activeCwd && canonicalizeWorkspaceCwd(view.activeCwd) === canonicalizeWorkspaceCwd(hostResolved)
      if (!same) {
        switched = true
        await switchWorkspace(hostResolved, 'follow')
      }
    }
    if (started && !stopped) {
      reconcileSyncTimers()
      if (!switched && !wasActive && isActive()) {
        void reportAttention()
        void pollOnce()
      }
    }
  }

  const handleVisibilityChange = (): boolean => {
    const wasActive = isActive()
    const nextVisible = isPaneVisible(win, doc)
    visible = nextVisible
    store.setPaneVisible(nextVisible)
    reconcileSyncTimers()
    if (started && !stopped && !wasActive && isActive()) {
      void reportAttention()
      void pollOnce()
    }
    return nextVisible
  }

  return {
    async start() {
      if (started || stopped) return
      started = true
      visible = isPaneVisible(win, doc)
      store.setPaneVisible(visible)
      watcher = createVisibilityWatcher({ win, doc, ResizeObserverCtor: options.ResizeObserverCtor, onChange: () => { handleVisibilityChange() } })
      offApiConn = api.subscribeConnection((status) => store.setConnectionStatus(status))
      offApiRecovered = api.subscribeRecovered(() => {
        const activeCwd = store.getState().view.activeCwd
        if (isActive() && activeCwd && !stopped) {
          void reportAttention()
          void readFullWorkspace(activeCwd, api.getSwitchEpoch())
        }
      })
      offHostWorkspaces = host.subscribeWorkspaceChanges((rawUris) => {
        void resolveHostWorkspaces(rawUris, true)
      })

      const prefsRes = await api.call('deck.prefs.get', undefined, { workspaceScoped: false, domain: 'prefs' })
      if (prefsRes.ok && !stopped) store.applyPrefsEntries(prefsRes.data.prefs)

      const initialPaths = await host.initWorkspaces()
      await resolveHostWorkspaces(initialPaths.length > 0 ? initialPaths : latestHostUris, true)

      if (!stopped) {
        reconcileSyncTimers()
        if (isActive()) void reportAttention()
      }
    },
    stop() {
      stopped = true
      stopTimers()
      watcher?.dispose()
      watcher = null
      offHostWorkspaces()
      offApiConn()
      offApiRecovered()
    },
    isVisible: () => visible,
    isActive,
    recheckVisibility: handleVisibilityChange,
    setContainerElement: (el) => { watcher?.setElement(el) },
    switchWorkspace,
    async syncToHostWorkspace() {
      await resolveHostWorkspaces(latestHostUris, true)
      const hostCwd = store.getState().view.hostCwd
      if (hostCwd) await switchWorkspace(hostCwd, 'follow')
    },
    refreshCurrent,
    async applyWriteRev(cwd) {
      const targetCwd = cwd || store.getState().view.activeCwd
      if (!targetCwd || stopped) return
      const epoch = api.getSwitchEpoch()
      await api.call('deck.snapshot.refresh', { cwd: targetCwd, reason: 'write', force: true }, { epoch, workspaceScoped: true, domain: 'snapshot-refresh', abortPreviousInDomain: true })
      await readFullWorkspace(targetCwd, epoch)
    },
    pollOnce,
    async updatePref(key, value) {
      pendingPrefs[key] = value
      store.applyPrefsEntries(applyPendingPrefsOverlay(store.getState().view.prefsEntries))
      const runWrite = async (): Promise<boolean> => {
        const res = await api.call('deck.prefs.set', { key, value }, { workspaceScoped: false, domain: 'prefs-set' })
        if (pendingPrefs[key] === value) delete pendingPrefs[key]
        if (res.ok && !stopped) {
          store.applyPrefsEntries(applyPendingPrefsOverlay(res.data.prefs))
          return true
        }
        return false
      }
      const task = prefWriteQueue.then(runWrite, runWrite)
      prefWriteQueue = task.then(() => {}, () => {})
      return task
    },
    async removePref(key) {
      pendingPrefs[key] = null
      store.applyPrefsEntries(applyPendingPrefsOverlay(store.getState().view.prefsEntries))
      const runRemove = async (): Promise<boolean> => {
        const res = await api.call('deck.prefs.remove', { key }, { workspaceScoped: false, domain: 'prefs-remove' })
        if (pendingPrefs[key] === null) delete pendingPrefs[key]
        if (res.ok && !stopped) {
          store.applyPrefsEntries(applyPendingPrefsOverlay(res.data.prefs))
          return true
        }
        return false
      }
      const task = prefWriteQueue.then(runRemove, runRemove)
      prefWriteQueue = task.then(() => {}, () => {})
      return task
    },
    async addManualWorkspace(cwd) {
      const clean = String(cwd || '').trim()
      if (!clean) return
      const curList = store.getState().view.workspaces
      if (!curList.some((w) => canonicalizeWorkspaceCwd(w.cwd) === canonicalizeWorkspaceCwd(clean))) {
        const nextItem: WorkspaceSummaryItem = { cwd: clean, name: projectNameFromCwd(clean) || clean, backendId: null, active: true }
        store.setWorkspaces([nextItem, ...curList])
      }
      await switchWorkspace(clean)
    },
  }
}
