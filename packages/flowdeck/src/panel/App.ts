/**
 * packages/flowdeck/src/panel/App.ts
 *
 * Root FlowDeck narrow-sidebar shell (`FlowDeckApp`) + action controller (`createPanelActions`)
 * binding all UI events cleanly to the 6-slice store and `FlowDeckRpcClient`.
 */
import { h, type VNode } from './ui-runtime.ts'
import {
  previewContextFromState,
  pushTicketDetailToStack,
  type DispatchRetryPayload,
  type EnvSectionId,
  type FlowDeckPanelState,
  type FlowDeckStore,
  type PanelSubviewItem,
  type PopoverId,
  type PrimaryTabId,
  type TicketDetailState,
  type WorkRouteFilterId,
} from './store.ts'
import type { FlowDeckPanelActions } from './actions.ts'
import { FlowDeckRpcError, type FlowDeckRpcClient } from './rpc/client.ts'
import {
  computeStatusBarSummary,
  dissolveDepartmentInIndex,
  getAgentDescriptors,
  getEffectiveSmartRouting,
  isActiveWorkRouteTicket,
  listMemberSkillsWithDepartment,
  moveMemberInDepartmentIndex,
  precomputeMapOrchestration,
  renameDepartmentInIndex,
  resolveSingleTicketDispatch,
  setDepartmentScopeInIndex,
  TRACK_META,
} from './domain/routing-preview.ts'
import {
  normalizeScopePath,
  resolveTakeoverTarget,
} from './domain/work-route-takeover.ts'
import { TopBar } from './components/TopBar.ts'
import { PrimaryTabs } from './components/PrimaryTabs.ts'
import { Popovers } from './components/Popovers.ts'
import { DispatchBanner } from './components/Banners.ts'
import { Icon } from './components/Icons.ts'
import { BoardView } from './views/BoardView.ts'
import { MapView } from './views/MapView.ts'
import { WorkRouteView } from './views/WorkRouteView.ts'
import { NewDemandView } from './views/NewDemandView.ts'
import { ConfirmDispatchView } from './views/ConfirmDispatchView.ts'
import { MapOrchestrationView } from './views/MapOrchestrationView.ts'
import { TicketDetailView } from './views/TicketDetailView.ts'
import { EnvSettingsView } from './views/EnvSettingsView.ts'
import type {
  ActiveLeanCodingLevel,
  CooldownEntry,
  DemandDispatchResult,
  HygieneGetResult,
  HygieneRefreshResult,
  LeanCodingLevel,
  LeanCodingRulesRemoveResult,
  LeanCodingRulesStatusResult,
  LeanCodingRulesSyncResult,
  OpenChecksResult,
  OrchestrationLaunchResult,
  OrchestrationSnapshotData,
  OrchestrationSteerResult,
  OrchestrationWorkerActionResult,
  OrchestrationWorkerReadResult,
  RosterManageResult,
  RosterSearchResult,
  RoutingAutoRecommendResult,
  RoutingHealthResult,
  TrackId,
  UsageKeyGetResult,
  UsageKeySetResult,
  WorkRouteDismissResult,
  WorkRouteFocusResult,
  WorkRouteReleaseResult,
  WorkRouteReopenResult,
  WorkRouteResumeResult,
  WorkRouteSnapshotData,
  WorkspaceDispatchPresetPatch,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
  WorkspacePresetGetResult,
  WorkspacePresetSetResult,
} from '../../../../plugins/flowdeck/src/orca-types.ts'
import type {
  SkillsReadDocData,
  SnapshotReadData,
  TicketsCreateData,
  TicketsDetailData,
  TicketsMapDetailData,
} from '../shared/api-contract/index.ts'
import {
  DEFAULT_LEAN_CODING_LEVEL,
  getEffectiveLeanCoding,
  getQuickSkillsCatalog,
  resolveEffectiveLeanCodingLevel,
} from './domain/lean-coding-preview.ts'

export function createPanelActions(
  store: FlowDeckStore,
  rpc: FlowDeckRpcClient | null,
): FlowDeckPanelActions {
  const pushAutoToast = (msg: string, tone: 'info' | 'warning' | 'danger' | 'success' = 'info'): void => {
    const id = store.pushToast(msg, tone)
    // Spec §0: success/info auto-dismiss at 3.2s, warning at 6s, danger persists with close button.
    if (tone === 'danger') return
    const ttlMs = tone === 'warning' ? 6000 : 3200
    if (typeof setTimeout === 'function') {
      const t = setTimeout(() => store.removeToast(id), ttlMs)
      if (typeof t === 'object' && t && 'unref' in t && typeof (t as { unref?: () => void }).unref === 'function') {
        ;(t as { unref: () => void }).unref()
      }
    }
  }

  const isTimeoutLikeError = (err: unknown): boolean => {
    if (err instanceof FlowDeckRpcError && err.code === 'timeout') return true
    if (err && typeof err === 'object') {
      const rec = err as { code?: unknown; message?: unknown }
      if (rec.code === 'timeout') return true
      if (typeof rec.message === 'string' && /timeout|timed out|超时/i.test(rec.message)) return true
    }
    return false
  }

  let runtimeSyncSeq = 0
  let inFlightRuntimeSync: {
    readonly normCwd: string
    readonly includeOrchestration: boolean
    readonly promise: Promise<void>
  } | null = null
  let pendingFollowUpSync: {
    readonly cwd: string
    readonly orchestration: boolean
    readonly reconcile: boolean
    readonly reason?: string
  } | null = null

  const setWorkRoutePendingAction = (key: string, label: string | null): void => {
    store.setSlice('workroute', (prev) => {
      const next = { ...prev.pendingActions }
      if (label) next[key] = label
      else delete next[key]
      return { ...prev, pendingActions: next }
    })
  }

  const scrollLocatedIntoView = (testId: string): void => {
    if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-testid="${testId}"]`)
      if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
        ;(el as HTMLElement).scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
    })
  }

  const syncRuntimeFromWorker = (
    cwdOverride?: string,
    opts?: {
      readonly orchestration?: boolean
      readonly reconcile?: boolean
      readonly clearFirst?: boolean
      readonly reason?: string
    },
  ): Promise<void> => {
    const activeCwd = store.getState().workspace.path
    const targetCwd = cwdOverride || activeCwd
    if (!rpc?.isConnected || !targetCwd) return Promise.resolve()

    const normTarget = normalizeScopePath(targetCwd)
    const wantOrch = opts?.orchestration === true
    const wantReconcile = opts?.reconcile === true

    // S3: Scope change immediately clears stale tickets/runs/gates & Tab badge
    const scopeChangedFromInFlight = Boolean(inFlightRuntimeSync && inFlightRuntimeSync.normCwd !== normTarget)
    if (opts?.clearFirst || scopeChangedFromInFlight) {
      store.resetWorkRouteForScope()
      if (scopeChangedFromInFlight) {
        inFlightRuntimeSync = null
        pendingFollowUpSync = null
      }
    }

    // S4: Same-scope single-flight coalescing
    if (inFlightRuntimeSync && inFlightRuntimeSync.normCwd === normTarget && !opts?.clearFirst) {
      if ((wantOrch && !inFlightRuntimeSync.includeOrchestration) || wantReconcile) {
        pendingFollowUpSync = {
          cwd: targetCwd,
          orchestration: Boolean(pendingFollowUpSync?.orchestration || wantOrch),
          reconcile: Boolean(pendingFollowUpSync?.reconcile || wantReconcile),
          reason: opts?.reason,
        }
      }
      return inFlightRuntimeSync.promise
    }

    // S2: Monotonic sequence guard
    const seq = ++runtimeSyncSeq
    if (store.getState().workroute.runtimeStatus === 'error') {
      store.setSlice('workroute', { runtimeStatus: 'loading', runtimeError: null })
    }

    const flightPromise = (async (): Promise<void> => {
      try {
        const wrReq = rpc.invoke<WorkRouteSnapshotData>('flowdeck.workroute.snapshot', {
          cwd: targetCwd,
          ...(wantReconcile ? { reconcile: true } : {}),
        })
        const orchReq = wantOrch
          ? rpc.invoke<OrchestrationSnapshotData>('flowdeck.orchestration.snapshot', { cwd: targetCwd })
          : null

        const [wrOutcome, orchOutcome] = await Promise.allSettled([
          wrReq,
          orchReq ?? Promise.resolve(null),
        ])

        // S2: Discard late or mismatched-scope response
        const curNorm = normalizeScopePath(store.getState().workspace.path)
        if (seq !== runtimeSyncSeq || (curNorm && curNorm !== normTarget)) {
          return
        }

        if (wrOutcome.status === 'rejected' || !wrOutcome.value) {
          const reason = wrOutcome.status === 'rejected'
            ? (wrOutcome.reason instanceof Error && wrOutcome.reason.message
                ? wrOutcome.reason.message
                : '读取运行态快照失败')
            : '运行态快照返回为空'
          store.applyWorkRouteError(reason)
          return
        }

        store.batch(() => {
          store.applyWorkRouteSnapshot(wrOutcome.value, { expectedCwd: targetCwd, fromPush: false })
          if (wantOrch) {
            if (orchOutcome.status === 'fulfilled' && orchOutcome.value) {
              store.applyOrchestrationSnapshot(orchOutcome.value, { fromPush: false })
            } else if (orchOutcome.status === 'rejected') {
              const orchErr = orchOutcome.reason instanceof Error && orchOutcome.reason.message
                ? orchOutcome.reason.message
                : '读取编排状态失败'
              store.setSlice('workroute', {
                orchestrationAvailable: false,
                orchestrationDetail: orchErr,
              })
            }
          }
        })
      } finally {
        if (inFlightRuntimeSync?.promise === flightPromise) {
          inFlightRuntimeSync = null
        }
        const followUp = pendingFollowUpSync
        if (followUp && normalizeScopePath(followUp.cwd) === normalizeScopePath(store.getState().workspace.path)) {
          pendingFollowUpSync = null
          void syncRuntimeFromWorker(followUp.cwd, {
            orchestration: followUp.orchestration,
            reconcile: followUp.reconcile,
            reason: followUp.reason,
          })
        }
      }
    })()

    inFlightRuntimeSync = {
      normCwd: normTarget,
      includeOrchestration: wantOrch,
      promise: flightPromise,
    }
    return flightPromise
  }

  const refreshRuntimeSnapshots = async (cwd: string): Promise<void> => {
    await syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'dispatch-followup' })
  }

  const syncWorkspacePresetFromWorker = (cwd: string): void => {
    if (!rpc?.isConnected || !cwd) return
    void rpc.invoke<WorkspacePresetGetResult>('flowdeck.workspace.preset.get', { cwd })
      .then((res) => {
        if (!res?.ok) return
        if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return
        store.setSlice('workspace', { preset: res.preset ? { ...res.preset } : {} })
        recomputeLocalLeanRulesDrift()
      })
      .catch(() => {})
  }

  const applyLocalPresetPatch = (
    prev: Partial<WorkspaceDispatchPresetV1>,
    patch: WorkspaceDispatchPresetPatch,
  ): Partial<WorkspaceDispatchPresetV1> => {
    const next: Record<string, unknown> = { ...prev }
    if ('smartRouting' in patch) {
      if (patch.smartRouting === null || patch.smartRouting === undefined) delete next.smartRouting
      else next.smartRouting = patch.smartRouting
    }
    if ('agent' in patch) {
      const cleaned = typeof patch.agent === 'string' ? patch.agent.trim() : ''
      if (!cleaned) delete next.agent
      else next.agent = cleaned
    }
    if ('leanCoding' in patch) {
      if (patch.leanCoding === null || patch.leanCoding === undefined) delete next.leanCoding
      else next.leanCoding = patch.leanCoding
    }
    if ('leanCodingLevel' in patch) {
      if (!patch.leanCodingLevel) delete next.leanCodingLevel
      else next.leanCodingLevel = patch.leanCodingLevel
    }
    return next as Partial<WorkspaceDispatchPresetV1>
  }

  const saveWorkspacePresetPatch = (
    patch: WorkspaceDispatchPresetPatch,
    opts?: { readonly syncLean?: boolean },
  ): void => {
    const st = store.getState()
    const cwd = st.workspace.path
    const prevPreset = st.workspace.preset
    const optimisticPreset = applyLocalPresetPatch(prevPreset, patch)

    if (!rpc?.isConnected) {
      store.setSlice('workspace', { preset: optimisticPreset })
      if (opts?.syncLean) recomputeLocalLeanRulesDrift()
      return
    }
    if (!cwd) {
      pushAutoToast('当前未选中工作区，无法保存预设', 'danger')
      return
    }

    store.batch(() => {
      store.setSlice('workspace', { preset: optimisticPreset })
      store.setSlice('ui', { presetSaving: true })
      if (opts?.syncLean) recomputeLocalLeanRulesDrift()
    })

    const run = async (): Promise<void> => {
      try {
        const res = await rpc.invoke<WorkspacePresetSetResult>('flowdeck.workspace.preset.set', {
          cwd,
          patch,
        })
        if (store.getState().workspace.path && store.getState().workspace.path !== cwd) {
          store.setSlice('ui', { presetSaving: false })
          return
        }
        if (res?.ok) {
          store.batch(() => {
            store.setSlice('workspace', { preset: res.preset && !res.deleted ? { ...res.preset } : {} })
            store.setSlice('ui', { presetSaving: false })
            if (opts?.syncLean) recomputeLocalLeanRulesDrift()
          })
          if (opts?.syncLean) syncLeanStatusFromWorker()
        } else {
          const reason = res?.error || '写入工作区预设失败'
          store.batch(() => {
            store.setSlice('workspace', { preset: prevPreset })
            store.setSlice('ui', { presetSaving: false })
            if (opts?.syncLean) recomputeLocalLeanRulesDrift()
          })
          pushAutoToast(`保存工作区预设失败：${reason}`, 'danger')
        }
      } catch (err) {
        const reason = err instanceof Error && err.message ? err.message : '写入工作区预设异常'
        store.batch(() => {
          if (!store.getState().workspace.path || store.getState().workspace.path === cwd) {
            store.setSlice('workspace', { preset: prevPreset })
            if (opts?.syncLean) recomputeLocalLeanRulesDrift()
          }
          store.setSlice('ui', { presetSaving: false })
        })
        pushAutoToast(`保存工作区预设失败：${reason}`, 'danger')
      }
    }
    void run()
  }

  const persistConfigPatch = (patch: Record<string, unknown>): void => {
    if (!rpc?.isConnected) return
    void rpc.invoke('flowdeck.config.set', { patch }).catch(() => {})
  }

  const refreshUsageKeyStatus = (): void => {
    if (!rpc?.isConnected) return
    void rpc.invoke<UsageKeyGetResult>('flowdeck.usageKey.get', {})
      .then((res) => {
        if (res?.ok) store.setSlice('ui', (prev) => ({ ...prev, usageKeySet: res.hasKey }))
      })
      .catch(() => {})
  }

  const syncLeanStatusFromWorker = (): void => {
    if (!rpc?.isConnected) return
    const cwd = store.getState().workspace.path
    void rpc.invoke<HygieneGetResult>('flowdeck.hygiene.get', { cwd })
      .then((res) => { if (res?.ok) store.applyHygieneResult(res) })
      .catch(() => {})
    void rpc.invoke<LeanCodingRulesStatusResult>('flowdeck.rules.leanCoding.status', { cwd })
      .then((res) => { if (res?.ok) store.applyLeanRulesStatus(res) })
      .catch(() => {})
  }

  let mapDetailReqSeq = 0
  let ticketDetailReqSeq = 0

  const findTicketByKey = (ticketKey: string) => {
    const st = store.getState()
    return (
      st.board.tickets.find((t) => t.key === ticketKey)
      || st.map.tickets.find((t) => t.key === ticketKey)
      || null
    )
  }

  const loadSelectedMapDetail = (opts?: { forceLiveOnly?: boolean; notify?: boolean }): void => {
    const st = store.getState()
    const cwd = st.workspace.path
    const container =
      st.map.containers.find((c) => c.id === st.map.selectedContainerId)
      || st.map.containers.find((c) => c.key === st.map.mapKey)
      || null
    const key = container?.key || st.map.mapKey
    const containerId = container?.id || st.map.selectedContainerId || key
    if (!rpc?.isConnected) {
      if (opts?.notify) pushAutoToast('离线预览模式，无需同步远端地图', 'info')
      return
    }
    if (!cwd || !key) {
      store.setSlice('map', { loading: false, syncingLive: false })
      return
    }
    const seq = ++mapDetailReqSeq
    const scopePayload = {
      cwd,
      key,
      ...(container?.effortId ? { effort: container.effortId } : {}),
    }
    store.setSlice('map', (prev) => ({
      ...prev,
      loading: prev.tickets.length === 0 || opts?.forceLiveOnly === true,
      syncingLive: true,
      error: null,
    }))

    const run = async (): Promise<void> => {
      let projectionApplied = false
      if (!opts?.forceLiveOnly) {
        const proj = await rpc.request<TicketsMapDetailData>('flowdeck.tickets.mapDetail', {
          ...scopePayload,
          mode: 'projection',
        }).catch(() => null)
        if (seq !== mapDetailReqSeq) return
        if (proj?.ok && proj.data) {
          projectionApplied = true
          store.applyMapDetail(containerId, proj.data, { live: false })
        }
      }
      const live = await rpc.request<TicketsMapDetailData>('flowdeck.tickets.mapDetail', {
        ...scopePayload,
        mode: 'live',
      }).catch(() => null)
      if (seq !== mapDetailReqSeq) return
      if (live?.ok && live.data) {
        store.applyMapDetail(containerId, live.data, { live: true })
        if (opts?.notify) {
          const count = Array.isArray(live.data.children) ? live.data.children.length : 0
          pushAutoToast(`已同步 #${key} 实时子票（共 ${count} 张）`, 'success')
        }
      } else if (live && !live.ok) {
        if (projectionApplied) {
          store.setSlice('map', { syncingLive: false })
        } else {
          store.applyMapDetailError(containerId, live.error.message)
        }
        if (opts?.notify) pushAutoToast(`同步子票失败：${live.error.message}`, 'warning')
      } else {
        store.setSlice('map', { loading: false, syncingLive: false })
      }
    }
    void run().catch(() => {
      if (seq === mapDetailReqSeq) {
        store.applyMapDetailError(containerId, '拉取地图子票失败，请重试')
      }
    })
  }

  const syncBoardSnapshotFromWorker = (
    cwd: string,
    opts?: { refreshFirst?: boolean; backgroundRefresh?: boolean; notify?: boolean },
  ): void => {
    if (!rpc?.isConnected || !cwd) return
    store.setSlice('board', (prev) => ({
      ...prev,
      loading: prev.tickets.length === 0 || opts?.refreshFirst === true,
      refreshing: opts?.refreshFirst === true ? true : prev.refreshing,
      error: null,
    }))
    const run = async (): Promise<void> => {
      if (opts?.refreshFirst) {
        const refreshRes = await rpc.request('flowdeck.snapshot.refresh', { cwd, force: true, reason: 'manual' })
        if (!refreshRes.ok) {
          const msg = refreshRes.error?.message || '刷新远端工单快照失败'
          store.applySnapshotError(msg)
          if (opts?.notify) pushAutoToast(`刷新快照失败：${msg}`, 'danger')
          return
        }
      }
      const res = await rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd })
      if (res.ok && res.data) {
        store.applySnapshotRead(res.data)
        loadSelectedMapDetail()
        if (opts?.notify) pushAutoToast('已刷新当前工作区与并发快照', 'success')
      } else if (!res.ok) {
        const msg = res.error?.message || '读取工单快照失败'
        store.applySnapshotError(msg)
        if (opts?.notify) pushAutoToast(`读取快照失败：${msg}`, 'danger')
      } else {
        store.setSlice('board', { loading: false, refreshing: false })
        if (opts?.notify) pushAutoToast('读取快照返回空数据，请稍后重试', 'warning')
      }
      if (opts?.backgroundRefresh && !opts?.refreshFirst) {
        const bgRefresh = await rpc.request('flowdeck.snapshot.refresh', { cwd, force: true, reason: 'focus' }).catch(() => null)
        if (bgRefresh?.ok && store.getState().workspace.path === cwd) {
          const fresh = await rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd }).catch(() => null)
          if (fresh?.ok && fresh.data && store.getState().workspace.path === cwd) {
            store.applySnapshotRead(fresh.data)
            loadSelectedMapDetail()
          }
        }
      }
    }
    void run().catch((err) => {
      const msg = err instanceof Error && err.message ? err.message : '读取工单快照失败，请稍后重试'
      store.applySnapshotError(msg)
      if (opts?.notify) pushAutoToast(`刷新快照失败：${msg}`, 'danger')
    })
  }

  const syncRosterFromWorker = (opts?: { forceReload?: boolean; notify?: boolean }): void => {
    if (!rpc?.isConnected) {
      if (opts?.notify) pushAutoToast('已刷新角色名录', 'success')
      return
    }
    store.setSlice('routing', { rosterLoading: true })
    void rpc.invoke<RosterSearchResult>('flowdeck.roster.search', {
      limit: 500,
      forceReload: opts?.forceReload === true,
    })
      .then((res) => {
        if (res?.ok) {
          store.applyRosterResult(res)
          if (opts?.notify) {
            pushAutoToast(`已刷新角色名录（共 ${res.totalCatalogMembers} 个角色）`, 'success')
          }
        } else {
          store.setSlice('routing', { rosterLoading: false })
          if (opts?.notify) pushAutoToast('刷新角色名录失败，请稍后重试', 'warning')
        }
      })
      .catch(() => {
        store.setSlice('routing', { rosterLoading: false })
        if (opts?.notify) pushAutoToast('刷新角色名录失败，请稍后重试', 'warning')
      })
  }

  const recomputeLocalLeanRulesDrift = (): void => {
    const st = store.getState()
    const cur = st.workspace.leanRulesStatus
    if (!cur || cur.status === 'absent' || cur.status === 'malformed') return
    const effectiveEnabled = getEffectiveLeanCoding(st.routing.config, st.workspace.preset)
    const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset)
    let nextStatus: LeanCodingRulesStatusResult['status'] = cur.status
    if (!effectiveEnabled || level === 'off') {
      nextStatus = 'stale_disabled'
    } else if (cur.blockLevel && cur.blockLevel === level) {
      nextStatus = 'present'
    } else {
      nextStatus = 'outdated'
    }
    store.setSlice('workspace', {
      leanRulesStatus: {
        ...cur,
        status: nextStatus,
        effectiveEnabled,
        effectiveLevel: level,
      },
    })
  }

  const buildInitialTicketDetail = (
    ticketKey: string,
    sourceTab: 'board' | 'map-v2',
    loading: boolean,
  ): TicketDetailState => {
    const st = store.getState()
    const known = findTicketByKey(ticketKey)
    const container = st.map.containers.find((c) => c.key === ticketKey) || null
    const initBlockers = (known?.deps || []).map((depKey) => {
      const depKnown = findTicketByKey(depKey)
      return { key: depKey, title: depKnown?.title, state: depKnown?.state }
    })
    return {
      ticketKey,
      title: known?.title || container?.title || `#${ticketKey}`,
      state: (known?.state || container?.state) === 'closed' ? 'closed' : 'open',
      body: known?.body || '',
      url: known?.url || container?.url,
      labels: known?.labels || container?.labels || [],
      blockedBy: initBlockers,
      commentsCount: 0,
      loading,
      error: null,
      sourceTab,
    }
  }

  const fetchTicketDetailFromWorker = (ticketKey: string, opts?: { readonly background?: boolean }): void => {
    const cwd = store.getState().workspace.path
    if (!rpc?.isConnected || !cwd) return
    const seq = ++ticketDetailReqSeq
    void rpc.request<TicketsDetailData>('flowdeck.tickets.detail', { cwd, key: ticketKey })
      .then((res) => {
        if (res?.ok && res.data) {
          store.applyTicketDetail(res.data)
        } else if (seq === ticketDetailReqSeq && res && !res.ok && !opts?.background) {
          store.applyTicketDetailError(res.error.message)
        }
      })
      .catch(() => {
        if (seq === ticketDetailReqSeq && !opts?.background) {
          store.applyTicketDetailError('读取工单详情失败，请稍后重试')
        }
      })
  }

  const createEmptyConfirmDraft = (
    ticketKey = '',
    extra?: { readonly title?: string; readonly body?: string },
  ) => ({
    ticketKey,
    ...(extra?.title ? { ticketTitle: extra.title } : {}),
    ...(extra?.body !== undefined ? { ticketBody: extra.body } : {}),
    hopIndex: null,
    agentOverride: '',
    surface: 'auto' as const,
    isolation: '' as WorkspaceIsolation | '',
    roleKey: '',
    leanCodingLevel: '' as const,
  })

  const pushConfirmDispatchSubview = (
    ticketKey: string,
    extra?: { readonly title?: string; readonly body?: string },
  ): void => {
    const st = store.getState()
    const sourceTab = st.ui.activeTab
    const nextItem: PanelSubviewItem = { kind: 'confirm-dispatch', ticketKey, sourceTab }
    const baseStack = st.ui.subviewStack.length > 0 && st.ui.subviewStack[st.ui.subviewStack.length - 1]!.kind === 'confirm-dispatch'
      ? st.ui.subviewStack.slice(0, -1)
      : st.ui.subviewStack
    const nextStack = [...baseStack, nextItem]
    store.setSlice('ui', (prev) => ({
      ...prev,
      popover: null,
      confirmDraft: createEmptyConfirmDraft(ticketKey, extra),
      subviewStack: nextStack,
      subview: nextItem,
    }))
  }

  const setTicketDispatchBusy = (ticketKey: string, busy: boolean): void => {
    store.setSlice('ui', (prev) => {
      const next = { ...prev.dispatchBusyTickets }
      if (busy) next[ticketKey] = true
      else delete next[ticketKey]
      return { ...prev, dispatchBusyTickets: next }
    })
  }

  const dispatchCreatedDemand = async (
    payload: DispatchRetryPayload,
    opts: { readonly fromNewDemand: boolean },
  ): Promise<void> => {
    const cwd = store.getState().workspace.path
    if (!rpc?.isConnected || !cwd) {
      store.setSlice('ui', {
        busyAction: null,
        dispatchBanner: {
          tone: 'warning',
          kind: 'created_undispatched',
          ticketKey: payload.ticketKey,
          retryPayload: payload,
          title: `工单 #${payload.ticketKey} 已创建未派发`,
          detail: '插件后台未连接，请稍后重试派发或查看工单。',
        },
      })
      return
    }

    setTicketDispatchBusy(payload.ticketKey, true)
    let res: DemandDispatchResult | null = null
    let timedOut = false
    let errMsg = ''
    try {
      res = await rpc.invoke<DemandDispatchResult>('flowdeck.demand.dispatch', {
        cwd,
        objective: payload.title,
        tickets: [{
          ticketKey: payload.ticketKey,
          title: payload.title,
          body: payload.body,
          ...(payload.track ? { track: payload.track } : {}),
          ...(payload.roleKey ? { roleKey: payload.roleKey } : {}),
          ...(payload.isolation ? { workspaceIsolation: payload.isolation } : {}),
        }],
        autoFocus: true,
      })
    } catch (err) {
      timedOut = isTimeoutLikeError(err)
      errMsg = err instanceof Error && err.message ? err.message : '派发请求异常'
    } finally {
      setTicketDispatchBusy(payload.ticketKey, false)
      if (opts.fromNewDemand) {
        store.setSlice('ui', { busyAction: null })
      }
    }

    const status: string = res?.status || ''
    if (res?.ok && (status === 'dispatched' || status === 'launched' || status === 'sent' || status === 'typed')) {
      await refreshRuntimeSnapshots(cwd)
      const isLiveNow = store.getState().workroute.tickets.some(
        (w) => w.key === payload.ticketKey && isActiveWorkRouteTicket(w),
      )
      const switched = Boolean(res.failoverDisclosure?.switched)
      const selectedAgent = res.failoverDisclosure?.to.agent || ''
      store.setSlice('ui', {
        subviewStack: [],
        subview: null,
        activeTab: 'board',
        demandFormError: null,
        dispatchBanner: switched && res.failoverDisclosure
          ? {
              tone: 'warning',
              kind: 'failover',
              ticketKey: payload.ticketKey,
              showWorkRouteAction: true,
              title: `需求 #${payload.ticketKey} 已切备用 (${res.failoverDisclosure.from.agent} → ${selectedAgent}) · ${isLiveNow ? '已启动' : '已受理，等待会话出现'}`,
              detail: res.failoverDisclosure.reasonSummary || res.message || '已切换备用路由受理派发。',
            }
          : {
              tone: isLiveNow ? 'success' : 'info',
              kind: 'dispatched',
              ticketKey: payload.ticketKey,
              showWorkRouteAction: true,
              title: isLiveNow
                ? `需求 #${payload.ticketKey} 已派发`
                : `需求 #${payload.ticketKey} 已受理，等待会话出现`,
              detail: res.message || '已交由 Worker 发起会话，待运行态快照出现后更新。',
            },
      })
      pushAutoToast(
        `需求 #${payload.ticketKey} 已受理`,
        switched ? 'warning' : 'success',
      )
      // Refresh real Board list from backend snapshot (never locally inject fake rows)
      syncBoardSnapshotFromWorker(cwd)
      return
    }

    if (
      res?.requiresConfirmation
      || status === 'requires_confirmation'
      || status === 'confirm_required'
      || status === 'setup_decision_needed'
    ) {
      store.batch(() => {
        store.setSlice('ui', {
          subviewStack: [],
          subview: null,
          activeTab: 'board',
          demandFormError: null,
          dispatchBanner: null,
        })
        pushConfirmDispatchSubview(payload.ticketKey, { title: payload.title, body: payload.body })
      })
      pushAutoToast(res?.message || `工单 #${payload.ticketKey} 已创建，请确认派发参数`, 'info')
      syncBoardSnapshotFromWorker(cwd)
      return
    }

    if (res?.uncertain || status === 'uncertain_halted' || timedOut) {
      store.setSlice('ui', {
        subviewStack: [],
        subview: null,
        activeTab: 'board',
        demandFormError: null,
        dispatchBanner: {
          tone: 'danger',
          kind: 'uncertain',
          ticketKey: payload.ticketKey,
          showWorkRouteAction: true,
          title: `工单 #${payload.ticketKey} 派发结果未知 · 禁止自动切备用`,
          detail: res?.message || errMsg || '收到 outcome_unknown 或 RPC 超时，请前往运行态核实活跃会话后再决定是否重试。',
        },
      })
      pushAutoToast(`#${payload.ticketKey} 派发结果未知，请前往运行态核实`, 'danger')
      void refreshRuntimeSnapshots(cwd)
      syncBoardSnapshotFromWorker(cwd)
      return
    }

    // Ticket created successfully on backend, but dispatch failed -> persistent warning banner with Retry + View Ticket
    const failReason = res?.message || errMsg || '派发未能启动，请检查 Agent 或重试派发'
    store.setSlice('ui', {
      subviewStack: [],
      subview: null,
      activeTab: 'board',
      demandFormError: null,
      dispatchBanner: {
        tone: 'warning',
        kind: 'created_undispatched',
        ticketKey: payload.ticketKey,
        retryPayload: payload,
        title: `工单 #${payload.ticketKey} 已创建未派发`,
        detail: failReason,
      },
    })
    pushAutoToast(`工单 #${payload.ticketKey} 已创建但派发失败：${failReason}`, 'warning')
    syncBoardSnapshotFromWorker(cwd)
  }

  const actions: FlowDeckPanelActions = {
    switchTab(tab: PrimaryTabId) {
      store.batch(() => {
        store.setSlice('ui', {
          activeTab: tab,
          subviewStack: [],
          subview: null,
          popover: null,
          demandFormError: null,
        })
        store.setSlice('workroute', { openMenuKey: null, confirmDanger: null, locatedTarget: null })
      })
      const st = store.getState()
      if (tab === 'map-v2') {
        if (rpc?.isConnected && st.map.containers.length > 0 && st.map.tickets.length === 0 && !st.map.loading) {
          loadSelectedMapDetail()
        }
      } else if (tab === 'workroute' && rpc?.isConnected && st.workspace.path) {
        const stale = st.workroute.syncedAt === null || Date.now() - st.workroute.syncedAt > 5_000
        if (stale || st.workroute.runtimeStatus === 'error') {
          void syncRuntimeFromWorker(st.workspace.path, {
            orchestration: st.workroute.orchestrationAt === 0,
            reason: 'tab-switch',
          })
        }
      }
    },

    togglePopover(popover: Exclude<PopoverId, null>) {
      const cur = store.getState().ui.popover
      store.setSlice('ui', { popover: cur === popover ? null : popover })
    },

    closePopover() {
      store.setSlice('ui', { popover: null })
    },

    toggleEnvSettings() {
      const st = store.getState()
      if (st.ui.subview?.kind === 'env-settings') {
        actions.closeSubview()
        return
      }
      const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset)
      const hasCd = st.routing.cooldowns.some((c) => c.expiresAt === null || c.expiresAt > st.ui.now)
      const next: PanelSubviewItem = {
        kind: 'env-settings',
        section: smart && hasCd ? 'routing' : 'env',
        sourceTab: st.ui.activeTab,
      }
      store.setSlice('ui', {
        popover: null,
        subviewStack: [next],
        subview: next,
      })
    },

    openEnvSection(section: EnvSectionId) {
      const st = store.getState()
      const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset)
      const next: PanelSubviewItem = {
        kind: 'env-settings',
        section: (!smart && section === 'routing') ? 'settings' : section,
        sourceTab: st.ui.activeTab,
      }
      const baseStack = st.ui.subviewStack.length > 0 && st.ui.subviewStack[st.ui.subviewStack.length - 1]!.kind === 'env-settings'
        ? st.ui.subviewStack.slice(0, -1)
        : []
      store.setSlice('ui', {
        popover: null,
        subviewStack: [...baseStack, next],
        subview: next,
      })
    },

    closeSubview() {
      const st = store.getState()
      const top = st.ui.subview
      if (!top) return
      // Disable back/cancel while ConfirmDispatch or NewDemand is actively submitting
      if (top.kind === 'confirm-dispatch' && st.ui.busyAction === 'confirm-dispatch') return
      if (top.kind === 'new-demand' && st.ui.busyAction === 'submit-demand') return

      const nextStack = st.ui.subviewStack.slice(0, -1)
      const nextTop = nextStack[nextStack.length - 1] ?? null

      store.batch(() => {
        store.setSlice('ui', (prev) => ({
          ...prev,
          subviewStack: nextStack,
          subview: nextTop,
          ...(top.kind === 'confirm-dispatch' ? { confirmDraft: createEmptyConfirmDraft() } : {}),
          ...(top.kind === 'new-demand' ? { demandFormError: null } : {}),
        }))
        if (nextTop?.kind === 'ticket-detail') {
          const cached = store.getState().ui.ticketDetailCache[nextTop.ticketKey]
          const fallbackTab: 'board' | 'map-v2' = nextTop.sourceTab === 'board' ? 'board' : 'map-v2'
          if (cached) {
            store.setSlice('ui', { ticketDetail: { ...cached, loading: false, error: null } })
            fetchTicketDetailFromWorker(nextTop.ticketKey, { background: true })
          } else {
            store.setSlice('ui', {
              ticketDetail: buildInitialTicketDetail(nextTop.ticketKey, fallbackTab, Boolean(rpc?.isConnected)),
            })
            fetchTicketDetailFromWorker(nextTop.ticketKey, { background: false })
          }
        }
      })
    },

    openNewDemand() {
      const st = store.getState()
      const next: PanelSubviewItem = { kind: 'new-demand', sourceTab: st.ui.activeTab }
      store.setSlice('ui', {
        popover: null,
        demandFormError: null,
        subviewStack: [next],
        subview: next,
      })
    },

    openConfirmDispatch(ticketKey: string) {
      pushConfirmDispatchSubview(ticketKey)
    },

    openMapOrchestration() {
      const st = store.getState()
      const next: PanelSubviewItem = { kind: 'map-orchestration', sourceTab: st.ui.activeTab }
      store.setSlice('ui', {
        popover: null,
        subviewStack: [next],
        subview: next,
      })
    },

    openStatusTarget(target) {
      store.setSlice('ui', { popover: null })
      if (target === 'workroute#gates') {
        store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'workroute' })
        store.setSlice('workroute', { filter: 'attention' })
      } else if (target === 'workroute#active') {
        store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'workroute' })
        store.setSlice('workroute', { filter: 'all' })
      } else if (target === 'routing#cooldowns') {
        actions.openEnvSection('routing')
      } else {
        store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'board' })
      }
    },

    toggleWorkspacePin() {
      const st = store.getState()
      const pinned = !st.workspace.pinned
      const hostCwd = st.workspace.hostFocusedCwd
      const needsFollowSwitch = !pinned && Boolean(hostCwd) && normalizeScopePath(hostCwd) !== normalizeScopePath(st.workspace.path)
      if (needsFollowSwitch && hostCwd) {
        const ws = st.workspace.workspaces.find((w) => normalizeScopePath(w.path) === normalizeScopePath(hostCwd))
        store.batch(() => {
          store.setSlice('workspace', {
            pinned: false,
            path: hostCwd,
            name: ws?.name || hostCwd.split('/').filter(Boolean).pop() || hostCwd,
          })
          store.setSlice('ui', {
            popover: null,
            subviewStack: [],
            subview: null,
            ticketDetail: null,
            ticketDetailCache: {},
            demandFormError: null,
          })
        })
        syncBoardSnapshotFromWorker(hostCwd, { backgroundRefresh: true })
        syncWorkspacePresetFromWorker(hostCwd)
        void syncRuntimeFromWorker(hostCwd, { orchestration: true, clearFirst: true, reason: 'unpin-follow' })
        pushAutoToast('已恢复跟随 Orca 宿主并同步当前工作区')
        return
      }
      store.setSlice('workspace', { pinned })
      store.setSlice('ui', { popover: null })
      pushAutoToast(pinned ? '已固定当前工作区' : '已恢复跟随 Orca 宿主')
    },

    selectWorkspace(cwd: string) {
      const ws = store.getState().workspace.workspaces.find((w) => w.path === cwd)
      store.batch(() => {
        store.setSlice('workspace', {
          path: cwd,
          name: ws?.name || cwd.split('/').filter(Boolean).pop() || cwd,
          pinned: true,
        })
        store.setSlice('ui', {
          popover: null,
          subviewStack: [],
          subview: null,
          ticketDetail: null,
          ticketDetailCache: {},
          demandFormError: null,
        })
      })
      syncBoardSnapshotFromWorker(cwd, { backgroundRefresh: true })
      syncWorkspacePresetFromWorker(cwd)
      void syncRuntimeFromWorker(cwd, { orchestration: true, clearFirst: true, reason: 'workspace-switch' })
    },

    refreshSnapshot() {
      const cwd = store.getState().workspace.path
      store.setSlice('ui', { popover: null })
      if (!rpc?.isConnected) {
        pushAutoToast('离线预览模式，无法从远端刷新快照', 'info')
        return
      }
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法刷新快照', 'warning')
        return
      }
      if (store.getState().board.refreshing) return
      syncBoardSnapshotFromWorker(cwd, { refreshFirst: true, notify: true })
      void syncRuntimeFromWorker(cwd, { orchestration: true, reconcile: true, reason: 'manual-refresh' })
      void rpc.invoke<RoutingHealthResult>('flowdeck.routing.health', { cwd, forceRefresh: true })
        .then((h) => { if (h?.ok) store.applyRoutingHealth(h) })
        .catch(() => {})
      syncRosterFromWorker({ forceReload: true })
    },

    dismissCoexistence() {
      store.setSlice('workspace', (prev) => ({
        ...prev,
        coexistenceDismissed: true,
        coexistence: { ...prev.coexistence, dismissedForSession: true },
      }))
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.migration.dismissCoexistence', undefined).catch(() => {})
      }
    },

    confirmPostMigration() {
      store.setSlice('workspace', { needsPostMigrationConfirmation: false })
      pushAutoToast('已确认迁移后的默认派发配置', 'success')
    },

    dismissOnboarding() {
      const st = store.getState()
      store.setSlice('workspace', { onboardingDismissed: true })
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.onboarding.dismiss', {
          cwd: st.workspace.path,
          dismiss: true,
          stageHash: st.workspace.onboarding?.failingStageHash,
        }).catch(() => {})
      }
    },

    updateWorkspaceSmartRouting(value) {
      saveWorkspacePresetPatch({ smartRouting: value === 'inherit' ? null : (value === 'true') })
    },

    updateWorkspaceAgent(agent: string) {
      saveWorkspacePresetPatch({ agent: agent.trim() ? agent.trim() : null })
    },

    updateWorkspaceLeanCoding(value) {
      saveWorkspacePresetPatch(
        { leanCoding: value === 'inherit' ? null : (value === 'true') },
        { syncLean: true },
      )
    },

    updateWorkspaceLeanCodingLevel(value) {
      saveWorkspacePresetPatch(
        { leanCodingLevel: value === 'inherit' ? null : value },
        { syncLean: true },
      )
    },

    setBoardQuery(query: string) {
      store.setSlice('board', { query })
    },

    setBoardStateFilter(filter) {
      store.setSlice('board', { stateFilter: filter })
    },

    quickDispatch(ticketKey: string) {
      const st = store.getState()
      if (st.ui.dispatchBusyTickets[ticketKey]) return
      const ticket = findTicketByKey(ticketKey)
      if (!ticket) {
        pushAutoToast(`未找到工单 #${ticketKey}，已中止派发`, 'danger')
        return
      }
      const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket)
      if (plan.decision === 'degraded_all_cooled') {
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'all_cooled',
            ticketKey: ticket.key,
            title: '全部备用跳均在冷却 · 严禁自动盲派',
            detail: `#${ticketKey} 的 4 跳候选全部处于冷却，请手动恢复冷却或在确认派发中选择其他 Agent。`,
          },
        })
        return
      }

      if (!rpc?.isConnected) {
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            ticketKey: ticket.key,
            title: `无法派发 #${ticketKey}：插件后台未连接`,
            detail: '当前处于离线模式，未修改本地运行态。',
          },
        })
        pushAutoToast(`无法派发 #${ticketKey}：插件后台未连接`, 'danger')
        return
      }

      const cwd = st.workspace.path
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法派发', 'danger')
        return
      }

      const cachedDetail = st.ui.ticketDetailCache[ticket.key]
      const ticketBody =
        typeof ticket.body === 'string' && ticket.body.trim().length > 0
          ? ticket.body
          : cachedDetail?.body?.trim()
            ? cachedDetail.body
            : ticket.body
      const ticketLabels =
        Array.isArray(ticket.labels) && ticket.labels.length > 0
          ? [...ticket.labels]
          : Array.isArray(cachedDetail?.labels) && cachedDetail.labels.length > 0
            ? [...cachedDetail.labels]
            : []

      setTicketDispatchBusy(ticketKey, true)
      const run = async (): Promise<void> => {
        let res: DemandDispatchResult | null = null
        let timedOut = false
        let errMsg = ''
        try {
          res = await rpc.invoke<DemandDispatchResult>('flowdeck.demand.dispatch', {
            cwd,
            objective: ticket.title,
            tickets: [{
              ticketKey: ticket.key,
              title: ticket.title,
              body: ticketBody,
              labels: ticketLabels,
              ...(ticket.url || cachedDetail?.url ? { url: ticket.url || cachedDetail?.url } : {}),
              ...(Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0
                ? { files: [...ticket.writeTargets] }
                : {}),
            }],
            autoFocus: true,
          })
        } catch (err) {
          timedOut = isTimeoutLikeError(err)
          errMsg = err instanceof Error && err.message ? err.message : '派发请求异常'
        } finally {
          setTicketDispatchBusy(ticketKey, false)
        }

        const status: string = res?.status || ''
        if (res?.ok && (status === 'dispatched' || status === 'launched' || status === 'sent' || status === 'typed')) {
          await refreshRuntimeSnapshots(cwd)
          const isLiveNow = store.getState().workroute.tickets.some(
            (w) => w.key === ticketKey && isActiveWorkRouteTicket(w),
          )
          const switched = Boolean(res.failoverDisclosure?.switched)
          const selectedAgent = res.failoverDisclosure?.to.agent || plan.selectedAgent
          store.setSlice('ui', {
            dispatchBanner: switched && res.failoverDisclosure
              ? {
                  tone: 'warning',
                  kind: 'failover',
                  ticketKey: ticket.key,
                  showWorkRouteAction: true,
                  title: `已自动切换备用：${res.failoverDisclosure.from.agent} → ${selectedAgent} · ${isLiveNow ? '已启动' : '已受理，等待会话出现'}`,
                  detail: res.failoverDisclosure.reasonSummary || res.message || `#${ticketKey} 已切换备用路由。`,
                }
              : {
                  tone: isLiveNow ? 'success' : 'info',
                  kind: 'dispatched',
                  ticketKey: ticket.key,
                  showWorkRouteAction: true,
                  title: isLiveNow
                    ? `已派发 #${ticketKey} → ${selectedAgent}`
                    : `已受理 #${ticketKey}，等待会话出现`,
                  detail: res.message || `${plan.smart && plan.roleMatch && plan.trackInfo ? `角色 ${plan.roleMatch.role.name} · 轨道 ${TRACK_META[plan.trackInfo.track].short}` : '纯净单 Agent'}${plan.autoEscalateWT ? ' · 已自动升格 Ticket Worktree 避撞' : ''}`,
                },
          })
          pushAutoToast(
            isLiveNow ? `已派发 #${ticketKey} 至 ${selectedAgent}` : `已受理 #${ticketKey}，等待会话出现`,
            switched ? 'warning' : 'success',
          )
          return
        }

        if (
          res?.requiresConfirmation
          || status === 'requires_confirmation'
          || status === 'confirm_required'
          || status === 'setup_decision_needed'
        ) {
          pushConfirmDispatchSubview(ticket.key)
          pushAutoToast(res?.message || `#${ticketKey} 需要确认派发参数`, 'info')
          return
        }

        if (res?.uncertain || status === 'uncertain_halted' || timedOut) {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'danger',
              kind: 'uncertain',
              ticketKey: ticket.key,
              showWorkRouteAction: true,
              title: 'uncertain 硬停 · 禁止自动切备用且禁止写入冷却',
              detail: res?.message || errMsg || '收到 outcome_unknown 或超时，请先前往运行态核实活跃会话再决定是否重试。',
            },
          })
          pushAutoToast(`#${ticketKey} 派发结果未知，请前往运行态核实`, 'danger')
          void refreshRuntimeSnapshots(cwd)
          return
        }

        if (status === 'jumped_busy' || status === 'jumped_worktree' || status === 'orphan_worktree') {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'info',
              kind: 'info',
              ticketKey: ticket.key,
              showWorkRouteAction: true,
              title: `已跳转至 #${ticketKey} 已有会话或工作区`,
              detail: res?.message || '检测到已有进行中会话或独立工作区，已直接定位。',
            },
          })
          pushAutoToast(res?.message || `已跳转至 #${ticketKey} 已有会话`, 'info')
          return
        }

        const reason = res?.message || errMsg || '派发失败，请稍后重试'
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            ticketKey: ticket.key,
            title: `派发 #${ticketKey} 失败`,
            detail: reason,
          },
        })
        pushAutoToast(`派发 #${ticketKey} 失败：${reason}`, 'danger')
      }
      void run()
    },

    setDemandField(field, value) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        demandFormError: field === 'title' ? null : prev.demandFormError,
        demandForm: { ...prev.demandForm, [field]: value },
      }))
    },

    submitDemand() {
      const st = store.getState()
      if (st.ui.busyAction === 'submit-demand') return
      const form = st.ui.demandForm
      const title = form.title.trim()
      if (!title) {
        store.setSlice('ui', { demandFormError: '请输入需求标题后再提交' })
        return
      }
      if (!rpc?.isConnected) {
        store.setSlice('ui', { demandFormError: '插件后台未连接，无法创建真实工单' })
        pushAutoToast('插件后台未连接，无法创建工单', 'danger')
        return
      }
      const cwd = st.workspace.path
      if (!cwd) {
        store.setSlice('ui', { demandFormError: '当前未选中本地工作区，无法创建工单' })
        pushAutoToast('当前未选中本地工作区，无法创建工单', 'danger')
        return
      }

      store.setSlice('ui', { busyAction: 'submit-demand', demandFormError: null })
      const run = async (): Promise<void> => {
        let createRes: { ok: true; data: TicketsCreateData } | { ok: false; error: { message: string } }
        try {
          createRes = await rpc.request<TicketsCreateData>('flowdeck.tickets.create', {
            cwd,
            kind: 'issue',
            title,
            body: form.body,
          })
        } catch (err) {
          const msg = err instanceof Error && err.message ? err.message : '建票请求异常'
          store.setSlice('ui', { busyAction: null, demandFormError: msg })
          pushAutoToast(`创建工单失败：${msg}`, 'danger')
          return
        }

        const realKey = createRes.ok && createRes.data?.key != null
          ? String(createRes.data.key).trim()
          : ''
        if (!createRes.ok || !realKey) {
          const msg = !createRes.ok
            ? (createRes.error?.message || '创建工单失败')
            : '创建工单返回缺少工单号，已中止派发'
          store.setSlice('ui', { busyAction: null, demandFormError: msg })
          pushAutoToast(`创建工单失败：${msg}`, 'danger')
          return
        }

        await dispatchCreatedDemand(
          {
            ticketKey: realKey,
            title,
            body: form.body,
            track: form.trackOverride || undefined,
            roleKey: form.roleOverride || undefined,
            isolation: form.isolationOverride || undefined,
          },
          { fromNewDemand: true },
        )
      }
      void run()
    },

    retryCreatedDemandDispatch(ticketKey: string) {
      const st = store.getState()
      const payload = st.ui.dispatchBanner?.retryPayload
      if (!payload || payload.ticketKey !== ticketKey) return
      if (st.ui.dispatchBusyTickets[ticketKey]) return
      void dispatchCreatedDemand(payload, { fromNewDemand: false })
    },

    pickConfirmHop(hopIndex: number) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        confirmDraft: { ...prev.confirmDraft, hopIndex, agentOverride: '' },
      }))
    },

    setConfirmDraft(patch) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        confirmDraft: { ...prev.confirmDraft, ...patch },
      }))
    },

    submitConfirmDispatch() {
      const st = store.getState()
      if (st.ui.busyAction === 'confirm-dispatch') return
      const draft = st.ui.confirmDraft
      const found = draft.ticketKey ? findTicketByKey(draft.ticketKey) : null
      const ticket = found || (
        draft.ticketKey && draft.ticketTitle
          ? { key: draft.ticketKey, title: draft.ticketTitle, body: draft.ticketBody, labels: [] as string[] }
          : null
      )
      // Strict guard: never fall back to tickets[0] and never send RPC when draft ticket is missing
      if (!draft.ticketKey || !ticket) {
        const msg = draft.ticketKey
          ? `未找到待派发工单 #${draft.ticketKey}，已中止发送`
          : '缺少待派发工单号，已中止发送'
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            title: '确认派发失败：目标工单缺失',
            detail: msg,
          },
        })
        pushAutoToast(msg, 'danger')
        return
      }

      if (!rpc?.isConnected) {
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            ticketKey: ticket.key,
            title: `无法派发 #${ticket.key}：插件后台未连接`,
            detail: '当前处于离线模式，未修改本地运行态。',
          },
        })
        pushAutoToast(`无法派发 #${ticket.key}：插件后台未连接`, 'danger')
        return
      }

      const cwd = st.workspace.path
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法派发', 'danger')
        return
      }

      const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket, {
        hopIndex: draft.hopIndex !== null ? draft.hopIndex : undefined,
        agent: draft.agentOverride || undefined,
        surface: draft.surface !== 'auto' ? draft.surface : undefined,
        isolation: draft.isolation || undefined,
        roleKey: draft.roleKey || undefined,
      })
      const effectiveAgent = draft.agentOverride || plan.selectedAgent
      const effectiveModel = !draft.agentOverride && plan.selectedModel && plan.selectedModel !== 'auto'
        ? plan.selectedModel
        : undefined
      const effectiveEffort = !draft.agentOverride && plan.selectedEffort && plan.selectedEffort !== 'auto'
        ? plan.selectedEffort
        : undefined
      const effectiveLean = getEffectiveLeanCoding(st.routing.config, st.workspace.preset)
      const resolvedLean = effectiveLean
        ? resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset, draft.leanCodingLevel || null)
        : null
      const cachedDetail = st.ui.ticketDetailCache[ticket.key]
      const ticketBody =
        typeof ticket.body === 'string' && ticket.body.trim().length > 0
          ? ticket.body
          : cachedDetail?.body?.trim()
            ? cachedDetail.body
            : ticket.body
      const ticketLabels =
        Array.isArray(ticket.labels) && ticket.labels.length > 0
          ? [...ticket.labels]
          : Array.isArray(cachedDetail?.labels) && cachedDetail.labels.length > 0
            ? [...cachedDetail.labels]
            : []
      const ticketUrl =
        ('url' in ticket && typeof ticket.url === 'string' && ticket.url.trim()
          ? ticket.url
          : undefined)
        || (cachedDetail?.url?.trim() ? cachedDetail.url : undefined)
      const ticketFiles = 'writeTargets' in ticket && Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0
        ? [...ticket.writeTargets]
        : undefined

      store.setSlice('ui', { busyAction: 'confirm-dispatch' })
      setTicketDispatchBusy(ticket.key, true)
      const run = async (): Promise<void> => {
        let res: DemandDispatchResult | null = null
        let timedOut = false
        let errMsg = ''
        try {
          res = await rpc.invoke<DemandDispatchResult>('flowdeck.demand.dispatch', {
            cwd,
            objective: ticket.title,
            tickets: [{
              ticketKey: ticket.key,
              title: ticket.title,
              body: ticketBody,
              labels: ticketLabels,
              ...(ticketUrl ? { url: ticketUrl } : {}),
              ...(ticketFiles ? { files: ticketFiles } : {}),
              ...(draft.roleKey ? { roleKey: draft.roleKey } : {}),
              agent: effectiveAgent,
              ...(effectiveModel ? { model: effectiveModel } : {}),
              ...(effectiveEffort ? { effort: effectiveEffort } : {}),
              ...(draft.isolation ? { workspaceIsolation: draft.isolation } : {}),
            }],
            ...(draft.isolation ? { workspaceIsolation: draft.isolation } : {}),
            ...(draft.surface !== 'auto' ? { surface: draft.surface } : (plan.surface ? { surface: plan.surface } : {})),
            ...(effectiveLean && draft.leanCodingLevel ? { leanCodingLevel: draft.leanCodingLevel } : {}),
            autoFocus: true,
            bypassAutoFailover: true,
          })
        } catch (err) {
          timedOut = isTimeoutLikeError(err)
          errMsg = err instanceof Error && err.message ? err.message : '手动确认派发请求异常'
        } finally {
          setTicketDispatchBusy(ticket.key, false)
          store.setSlice('ui', { busyAction: null })
        }

        const status: string = res?.status || ''
        if (res?.ok && (status === 'sent' || status === 'typed' || status === 'dispatched' || status === 'launched' || !status)) {
          await refreshRuntimeSnapshots(cwd)
          const isLiveNow = store.getState().workroute.tickets.some(
            (w) => w.key === ticket.key && isActiveWorkRouteTicket(w),
          )
          // Pop confirm-dispatch off the stack so Map V2 / TicketDetail / Board stays right where user initiated
          const curStack = store.getState().ui.subviewStack
          const nextStack = curStack.length > 0 && curStack[curStack.length - 1]!.kind === 'confirm-dispatch'
            ? curStack.slice(0, -1)
            : curStack
          const nextTop = nextStack[nextStack.length - 1] ?? null
          store.setSlice('ui', (prev) => ({
            ...prev,
            subviewStack: nextStack,
            subview: nextTop,
            confirmDraft: createEmptyConfirmDraft(),
            dispatchBanner: {
              tone: isLiveNow ? 'success' : 'info',
              kind: 'manual',
              ticketKey: ticket.key,
              showWorkRouteAction: true,
              title: isLiveNow
                ? `已按手动确认派发 #${ticket.key} → ${effectiveAgent}`
                : `已受理手动派发 #${ticket.key} → ${effectiveAgent}，等待会话出现`,
              detail: `bypassAutoFailover: true · ${plan.isolation === 'new-child' ? '独立 Ticket Worktree' : '当前工作区'} · ${plan.surface}${resolvedLean ? ` · leanLevel=${resolvedLean.level}` : ''}`,
            },
          }))
          pushAutoToast(
            isLiveNow ? `已手动派发 #${ticket.key} (${effectiveAgent})` : `已受理 #${ticket.key}，等待会话出现`,
            'success',
          )
          return
        }

        const deliverDetail = res?.message || ''
        if (status === 'confirm_required' || status === 'setup_decision_needed' || status === 'requires_confirmation') {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'warning',
              kind: 'info',
              ticketKey: ticket.key,
              title: `派发 #${ticket.key} 仍需确认`,
              detail: deliverDetail || '请调整会话形态或隔离参数后重试。',
            },
          })
          pushAutoToast(deliverDetail || '请调整参数后确认派发', 'warning')
          return
        }

        if (res?.uncertain || status === 'uncertain_halted' || timedOut) {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'danger',
              kind: 'uncertain',
              ticketKey: ticket.key,
              showWorkRouteAction: true,
              title: `手动派发 #${ticket.key} 结果未知`,
              detail: deliverDetail || errMsg || '收到 uncertain_halted 或 RPC 超时，请前往运行态核实活跃会话。',
            },
          })
          pushAutoToast(`#${ticket.key} 派发结果未知，请前往运行态核实`, 'danger')
          void refreshRuntimeSnapshots(cwd)
          return
        }

        if (status === 'jumped_busy' || status === 'jumped_worktree' || status === 'orphan_worktree') {
          const curStack = store.getState().ui.subviewStack
          const nextStack = curStack.length > 0 && curStack[curStack.length - 1]!.kind === 'confirm-dispatch'
            ? curStack.slice(0, -1)
            : curStack
          const nextTop = nextStack[nextStack.length - 1] ?? null
          store.setSlice('ui', (prev) => ({
            ...prev,
            subviewStack: nextStack,
            subview: nextTop,
            confirmDraft: createEmptyConfirmDraft(),
            dispatchBanner: {
              tone: 'info',
              kind: 'info',
              ticketKey: ticket.key,
              showWorkRouteAction: true,
              title: `已跳转至 #${ticket.key} 已有会话或工作区`,
              detail: deliverDetail || '检测到已有进行中会话或工作区，已直接定位。',
            },
          }))
          pushAutoToast(deliverDetail || `已跳转至 #${ticket.key} 已有会话`, 'info')
          return
        }

        const reason = deliverDetail || errMsg || '手动确认派发失败'
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            ticketKey: ticket.key,
            title: `手动派发 #${ticket.key} 失败`,
            detail: reason,
          },
        })
        pushAutoToast(`派发 #${ticket.key} 失败：${reason}`, 'danger')
      }
      void run()
    },

    dismissDispatchBanner() {
      store.setSlice('ui', { dispatchBanner: null })
    },

    dismissToast(id: string) {
      store.removeToast(id)
    },

    setMapArchiveMode(mode) {
      const st = store.getState()
      const pool = st.map.containers.filter((c) => (mode === 'archived' ? c.state === 'closed' : c.state !== 'closed'))
      const next = pool.find((c) => c.id === st.map.selectedContainerId) || pool[0] || null
      store.setSlice('map', (prev) => ({
        ...prev,
        archiveMode: mode,
        selectedContainerId: next?.id || '',
        mapKey: next?.key || '',
        mapTitle: next?.title || '',
        mapKind: next?.kind || 'map',
        mapState: next?.state || (mode === 'archived' ? 'closed' : 'open'),
        mapUrl: next?.url || null,
        tickets: next && next.id === prev.selectedContainerId ? prev.tickets : [],
        statusFilter: 'all',
        error: null,
      }))
      if (next) {
        loadSelectedMapDetail()
      }
    },

    selectMapContainer(containerId: string) {
      const st = store.getState()
      const next = st.map.containers.find((c) => c.id === containerId) || null
      if (!next) return
      store.setSlice('map', (prev) => ({
        ...prev,
        archiveMode: next.state === 'closed' ? 'archived' : 'active',
        selectedContainerId: next.id,
        mapKey: next.key,
        mapTitle: next.title,
        mapKind: next.kind,
        mapState: next.state,
        mapUrl: next.url || null,
        tickets: next.id === prev.selectedContainerId ? prev.tickets : [],
        statusFilter: 'all',
        error: null,
      }))
      loadSelectedMapDetail()
    },

    setMapStatusFilter(filter) {
      store.setSlice('map', { statusFilter: filter })
    },

    refreshMapDetail() {
      if (!rpc?.isConnected) {
        pushAutoToast('离线预览模式，无需同步远端地图', 'info')
        return
      }
      const cwd = store.getState().workspace.path
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法刷新地图', 'warning')
        return
      }
      store.setSlice('map', (prev) => ({
        ...prev,
        loading: prev.containers.length === 0 || prev.tickets.length === 0,
        syncingLive: true,
        error: null,
      }))
      const run = async (): Promise<void> => {
        const refreshRes = await rpc.request('flowdeck.snapshot.refresh', { cwd, force: true, reason: 'manual' })
        if (!refreshRes.ok) {
          const msg = refreshRes.error?.message || '刷新远端地图列表失败'
          store.setSlice('map', { loading: false, syncingLive: false, error: msg })
          pushAutoToast(`刷新地图失败：${msg}`, 'danger')
          return
        }
        const readRes = await rpc.request<SnapshotReadData>('flowdeck.snapshot.read', { cwd })
        if (!readRes.ok || !readRes.data) {
          const msg = (!readRes.ok && readRes.error?.message) || '读取地图快照失败'
          store.setSlice('map', { loading: false, syncingLive: false, error: msg })
          pushAutoToast(`读取地图快照失败：${msg}`, 'danger')
          return
        }
        store.applySnapshotRead(readRes.data)
        const afterMap = store.getState().map
        if (afterMap.mapKey) {
          loadSelectedMapDetail({ forceLiveOnly: true, notify: true })
          return
        }
        store.setSlice('map', { loading: false, syncingLive: false, error: null })
        const activeCount = afterMap.containers.filter((c) => c.state !== 'closed').length
        const archivedCount = afterMap.containers.length - activeCount
        pushAutoToast(`已同步远端地图列表（进行中 ${activeCount} · 已归档 ${archivedCount}）`, 'success')
      }
      void run().catch((err) => {
        const msg = err instanceof Error && err.message ? err.message : '刷新地图列表失败，请稍后重试'
        store.setSlice('map', { loading: false, syncingLive: false, error: msg })
        pushAutoToast(`刷新地图失败：${msg}`, 'danger')
      })
    },

    openTicketDetail(ticketKey: string, sourceTab) {
      const st = store.getState()
      const tab: 'board' | 'map-v2' = sourceTab || (st.ui.activeTab === 'board' ? 'board' : 'map-v2')
      const { stack: nextStack, replacedTop } = pushTicketDetailToStack(st.ui.subviewStack, ticketKey, tab)
      const cached = st.ui.ticketDetailCache[ticketKey]
      const nextDetail = cached
        ? { ...cached, loading: false, error: null }
        : buildInitialTicketDetail(ticketKey, tab, Boolean(rpc?.isConnected))

      store.setSlice('ui', (prev) => ({
        ...prev,
        popover: null,
        subviewStack: nextStack,
        subview: nextStack[nextStack.length - 1] ?? null,
        ticketDetail: nextDetail,
        ticketDetailCache: cached
          ? prev.ticketDetailCache
          : { ...prev.ticketDetailCache, [ticketKey]: nextDetail },
      }))

      if (replacedTop) {
        pushAutoToast('已达 3 层详情上限，已替换当前页；返回上级可回到上一张', 'info')
      }
      fetchTicketDetailFromWorker(ticketKey, { background: Boolean(cached) })
    },

    refreshTicketDetail() {
      const detail = store.getState().ui.ticketDetail
      if (!detail) return
      store.setSlice('ui', {
        ticketDetail: { ...detail, loading: Boolean(rpc?.isConnected), error: null },
      })
      fetchTicketDetailFromWorker(detail.ticketKey, { background: false })
    },

    setMapTicketAgent(ticketKey: string, agent: string) {
      store.setSlice('map', (prev) => {
        const next = { ...prev.overrides }
        const cur = next[ticketKey] || {}
        const updated = { ...cur, agent: agent || undefined }
        if (!updated.agent && !updated.track && !updated.roleKey) {
          delete next[ticketKey]
        } else {
          next[ticketKey] = updated
        }
        return { ...prev, overrides: next }
      })
    },

    setMapTicketAssignment(ticketKey: string, assignmentValue: string) {
      store.setSlice('map', (prev) => {
        const next = { ...prev.overrides }
        const cur = next[ticketKey] || {}
        const clean = assignmentValue.trim()
        const updated: {
          readonly agent?: string
          readonly track?: TrackId
          readonly roleKey?: string
        } = clean
          ? { agent: cur.agent, track: cur.track, roleKey: clean }
          : { agent: cur.agent, track: cur.track }
        if (!updated.agent && !updated.track && !updated.roleKey) {
          delete next[ticketKey]
        } else {
          next[ticketKey] = updated
        }
        return { ...prev, overrides: next }
      })
    },

    launchMapCoordinator() {
      const st = store.getState()
      if (st.map.mapState === 'closed') {
        pushAutoToast('当前容器已归档，无法启动编排领队', 'warning')
        return
      }
      const mapTickets = st.map.containers.length > 0
        ? st.map.tickets
        : (st.map.tickets.length > 0 ? st.map.tickets : st.board.tickets)
      // B7: strictly filter open tickets; never fall back to closed tickets
      const targetTickets = mapTickets.filter((t) => t.state !== 'closed')
      if (targetTickets.length === 0) {
        pushAutoToast(
          mapTickets.length > 0
            ? '当前容器内所有子票均已关闭，无可编排工单'
            : '当前地图没有可编排的工单',
          'warning',
        )
        return
      }
      const preview = precomputeMapOrchestration(previewContextFromState(st), targetTickets, st.map.overrides)

      if (!rpc?.isConnected) {
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'info',
            title: '无法启动编排领队：插件后台未连接',
            detail: '已移除离线假运行路径，请连接宿主后台后再启动编排。',
          },
        })
        pushAutoToast('插件后台未连接，无法启动编排领队', 'danger')
        return
      }

      if (st.ui.busyAction === 'launch-coordinator') return
      const cwd = st.workspace.path
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法启动编排领队', 'warning')
        return
      }
      store.setSlice('ui', { busyAction: 'launch-coordinator' })
      pushAutoToast(`正在启动编排领队（${targetTickets.length} 张未关闭工单）…`, 'info')
      const targetKeySet = new Set(targetTickets.map((t) => t.key))
      const payload = {
        cwd,
        objective: st.map.mapTitle || `Map #${st.map.mapKey}`,
        tickets: targetTickets.map((t) => {
          const ov = st.map.overrides[t.key]
          const cached = st.ui.ticketDetailCache[t.key]
          const body =
            typeof t.body === 'string' && t.body.trim().length > 0
              ? t.body
              : cached?.body?.trim()
                ? cached.body
                : undefined
          const labels =
            Array.isArray(t.labels) && t.labels.length > 0
              ? [...t.labels]
              : Array.isArray(cached?.labels) && cached.labels.length > 0
                ? [...cached.labels]
                : undefined
          return {
            ticketKey: t.key,
            title: t.title,
            ...(body ? { body } : {}),
            ...(labels ? { labels } : {}),
            ...(Array.isArray(t.writeTargets) && t.writeTargets.length > 0 ? { files: [...t.writeTargets] } : {}),
            ...(t.url ? { url: t.url } : {}),
            deps: (t.deps || []).filter((dep) => targetKeySet.has(dep)),
            ...(ov?.agent ? { agent: ov.agent } : {}),
            ...(ov?.track ? { track: ov.track } : {}),
            ...(ov?.roleKey ? { roleKey: ov.roleKey } : {}),
          }
        }),
      }
      void rpc.invoke<OrchestrationLaunchResult>('flowdeck.orchestration.launch', payload)
        .then(async (res) => {
          store.setSlice('ui', { busyAction: null })
          if (!res || !res.ok) {
            const reason = res?.message || '启动编排领队失败，请查看 FlowDeck 日志'
            const isPlanBlocked = res?.status === 'plan_blocked'
            const bannerKind = res?.uncertain || res?.status === 'uncertain_halted'
              ? 'uncertain'
              : (res?.requiresConfirmation || res?.status === 'requires_confirmation' ? 'all_cooled' : 'info')
            store.setSlice('ui', {
              dispatchBanner: {
                tone: 'danger',
                kind: bannerKind,
                title: isPlanBlocked ? '计划自检未通过，已阻止启动' : '启动编排领队失败',
                detail: reason,
              },
            })
            pushAutoToast(
              isPlanBlocked ? `计划自检阻止启动：${reason}` : `启动编排领队失败：${reason}`,
              'danger',
            )
            return
          }
          const orchSnap = await rpc.invoke<OrchestrationSnapshotData>('flowdeck.orchestration.snapshot', { cwd })
            .catch(() => null)
          store.batch(() => {
            if (orchSnap) {
              store.applyOrchestrationSnapshot(orchSnap)
            }
            const switched = Boolean(res.failoverDisclosure?.switched)
            store.setSlice('ui', {
              subviewStack: [],
              subview: null,
              activeTab: 'workroute',
              dispatchBanner: switched && res.failoverDisclosure
                ? {
                    tone: 'warning',
                    kind: 'failover',
                    title: `编排领队已从 ${res.failoverDisclosure.from.agent} 切至 ${res.failoverDisclosure.to.agent} (Q4=A)`,
                    detail: res.failoverDisclosure.reasonSummary || res.message || '已自动切备用并启动领队会话。',
                  }
                : {
                    tone: 'success',
                    kind: 'dispatched',
                    title: `已启动编排领队${res.chatTitle ? ` · ${res.chatTitle}` : ''}`,
                    detail: res.message || `已加载离线 coordinator-pack.md（${preview.metrics.waveCount} 波次 / ${targetTickets.length} 张票）。`,
                  },
            })
          })
          pushAutoToast(
            res.message || 'Coordinator Chat 已启动，进入运行态观测',
            res.failoverDisclosure?.switched ? 'warning' : 'success',
          )
        })
        .catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : '启动编排领队请求异常'
          store.setSlice('ui', {
            busyAction: null,
            dispatchBanner: {
              tone: 'danger',
              kind: isTimeoutLikeError(err) ? 'uncertain' : 'info',
              title: isTimeoutLikeError(err) ? '启动编排领队超时 · 请核实运行态' : '启动编排领队失败',
              detail: msg,
            },
          })
          pushAutoToast(`启动编排领队失败：${msg}`, 'danger')
          if (isTimeoutLikeError(err)) void refreshRuntimeSnapshots(cwd)
        })
    },

    redispatchMapTicket(ticketKey: string, target) {
      const st = store.getState()
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法发起改归属重派', 'danger')
        return
      }
      if (st.map.redispatchBusyTicket) return
      const mapTickets = st.map.containers.length > 0
        ? st.map.tickets
        : (st.map.tickets.length > 0 ? st.map.tickets : st.board.tickets)
      const ticket = mapTickets.find((t) => t.key === ticketKey)
      if (!ticket) {
        pushAutoToast(`未找到工单 #${ticketKey}，无法重派`, 'warning')
        return
      }
      const ov = st.map.overrides[ticketKey]
      const roleKey = ov?.roleKey?.trim() || 'default'
      const cached = st.ui.ticketDetailCache[ticketKey]
      const body =
        typeof ticket.body === 'string' && ticket.body.trim().length > 0
          ? ticket.body
          : cached?.body?.trim()
            ? cached.body
            : undefined
      const labels =
        Array.isArray(ticket.labels) && ticket.labels.length > 0
          ? [...ticket.labels]
          : Array.isArray(cached?.labels) && cached.labels.length > 0
            ? [...cached.labels]
            : undefined
      const openMapTickets = mapTickets.filter((t) => t.state !== 'closed')
      const preview = precomputeMapOrchestration(previewContextFromState(st), openMapTickets, st.map.overrides)
      const plannedItem = preview.waves.flatMap((w) => w.items).find((it) => it.ticket.key === ticketKey)
      const cwd = st.workspace.path

      store.setSlice('map', {
        redispatchBusyTicket: ticketKey,
        skillFollowUpTicket: null,
      })

      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId: target.runId,
        kind: 'redispatch_assignment',
        ticketKey,
        ...(target.taskId ? { taskId: target.taskId } : {}),
        ...(target.dispatchId ? { dispatchId: target.dispatchId } : {}),
        roleKey,
        cwd: cwd || undefined,
        integrationBranch: preview.integrationBranch,
        concurrencyCeiling: preview.concurrencyCeiling,
        ticket: {
          ticketKey: ticket.key,
          title: ticket.title,
          ...(body ? { body } : {}),
          ...(labels ? { labels } : {}),
          ...(Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0
            ? { files: [...ticket.writeTargets] }
            : {}),
          ...(ticket.url ? { url: ticket.url } : {}),
          ...(ticket.deps ? { deps: [...ticket.deps] } : {}),
          ...(ov?.agent ? { agent: ov.agent } : {}),
          ...(ov?.track ? { track: ov.track } : {}),
          roleKey,
          // Spec §4.3: never relax write permission during assignment re-dispatch
          ...(plannedItem && plannedItem.writeTools === false ? { enableWriteTools: false } : {}),
        },
        text: `改归属为 ${roleKey} 并重派`,
      })
        .then(async (res) => {
          const ok = Boolean(res?.ok)
          const msg =
            res?.message ||
            (ok
              ? `已发起 #${ticketKey} 改归属重派（${roleKey}；旧任务取消，新建任务）`
              : `改归属重派失败：${res?.status || '未知错误'}`)
          store.setSlice('map', {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: 'redispatch_new_task',
              ok,
              message: msg,
              roleKey,
              ...(res?.cancelledTaskId ? { cancelledTaskId: res.cancelledTaskId } : {}),
              ...(res?.stoppedDispatchId ? { stoppedDispatchId: res.stoppedDispatchId } : {}),
              ...(res?.principleChecklist ? { principleChecklist: res.principleChecklist } : {}),
            },
          })
          pushAutoToast(msg, ok ? 'success' : 'danger')
          if (ok && cwd) {
            const orchSnap = await rpc.invoke<OrchestrationSnapshotData>('flowdeck.orchestration.snapshot', { cwd })
              .catch(() => null)
            if (orchSnap) store.applyOrchestrationSnapshot(orchSnap)
          }
        })
        .catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : '改归属重派请求异常'
          store.setSlice('map', {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: 'redispatch_new_task',
              ok: false,
              message: msg,
              roleKey,
            },
          })
          pushAutoToast(`改归属重派失败：${msg}`, 'danger')
        })
    },

    toggleMapSkillFollowUp(ticketKey: string | null) {
      store.setSlice('map', (prev) => ({
        ...prev,
        skillFollowUpTicket: prev.skillFollowUpTicket === ticketKey ? null : ticketKey,
        skillFollowUpDraft: prev.skillFollowUpTicket === ticketKey
          ? prev.skillFollowUpDraft
          : { skillKey: '', text: '' },
      }))
    },

    setMapSkillFollowUpDraft(patch) {
      store.setSlice('map', (prev) => ({
        ...prev,
        skillFollowUpDraft: {
          skillKey: patch.skillKey !== undefined ? patch.skillKey : (prev.skillFollowUpDraft?.skillKey ?? ''),
          text: patch.text !== undefined ? patch.text : (prev.skillFollowUpDraft?.text ?? ''),
        },
      }))
    },

    sendMapWorkerSkillFollowUp(ticketKey: string, target) {
      const st = store.getState()
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法发送 skill 补充指令', 'danger')
        return
      }
      if (st.map.redispatchBusyTicket) return
      const draft = st.map.skillFollowUpDraft ?? { skillKey: '', text: '' }
      const skillKey = draft.skillKey.trim()
      const text = draft.text.trim()
      if (!skillKey && !text) {
        pushAutoToast('请先选择成员 skill 或填写一句补充说明', 'warning')
        return
      }
      store.setSlice('map', { redispatchBusyTicket: ticketKey })
      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId: target.runId,
        kind: 'skill_followup',
        ticketKey,
        dispatchId: target.dispatchId,
        ...(skillKey ? { skillKey } : {}),
        text: text || `请补充加载成员 skill ${skillKey}`,
      })
        .then((res) => {
          const ok = Boolean(res?.ok)
          const msg =
            res?.message ||
            (ok
              ? `已向同 Worker（dispatch:${target.dispatchId}）发送 skill 补充指令，未新建任务`
              : `发送 skill 补充指令失败：${res?.status || '未知错误'}`)
          store.setSlice('map', {
            redispatchBusyTicket: null,
            ...(ok ? { skillFollowUpTicket: null } : {}),
            redispatchFeedback: {
              ticketKey,
              mode: 'skill_followup_same_worker',
              ok,
              message: msg,
              ...(res?.followUpCommand ? { followUpCommand: res.followUpCommand } : {}),
            },
          })
          pushAutoToast(msg, ok ? 'success' : 'danger')
        })
        .catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : '发送 skill 补充指令异常'
          store.setSlice('map', {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: 'skill_followup_same_worker',
              ok: false,
              message: msg,
            },
          })
          pushAutoToast(`发送 skill 补充指令失败：${msg}`, 'danger')
        })
    },

    syncRuntimeFromWorker,

    retryWorkRouteSync() {
      const cwd = store.getState().workspace.path
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法同步运行态', 'danger')
        return
      }
      if (!cwd) {
        pushAutoToast('当前未选中本地工作区，无法同步运行态', 'warning')
        return
      }
      void syncRuntimeFromWorker(cwd, { orchestration: true, reconcile: true, reason: 'retry' })
    },

    takeOverTicket(ticketKey: string, origin) {
      const st = store.getState()
      const target = resolveTakeoverTarget(ticketKey, st.workroute)
      if (!target) return

      const locateInWorkRoute = (kind: 'ticket' | 'gate', key: string, filter: WorkRouteFilterId): void => {
        store.batch(() => {
          store.setSlice('ui', {
            activeTab: 'workroute',
            subviewStack: [],
            subview: null,
            popover: null,
          })
          store.setSlice('workroute', {
            filter,
            openMenuKey: null,
            locatedTarget: { kind, key, locatedAt: Date.now() },
          })
        })
        scrollLocatedIntoView(kind === 'gate' ? `gate-card-${key}` : `wr-ticket-${key}`)
      }

      if (target.kind === 'gate') {
        locateInWorkRoute('gate', target.gate.id, 'attention')
        return
      }

      if (target.kind === 'terminal') {
        if (origin === 'detail') {
          store.setSlice('ui', { subviewStack: [], subview: null })
        }
        actions.focusTicketSession(target.ticketKey, target.terminalId, target.workspaceId)
        return
      }

      if (target.kind === 'resumable') {
        if (origin === 'detail') {
          store.setSlice('ui', { subviewStack: [], subview: null })
        }
        actions.resumeTicketSession(target.ticketKey, target.workspaceId)
        return
      }

      // Chat Session takeover (#139 §3.2): open workspace & locate honestly (never fake terminal.focus)
      const activeWs = st.workspace.workspaces.find(
        (w) => normalizeScopePath(w.path) === normalizeScopePath(st.workspace.path),
      )
      const sameWorkspace = !target.workspaceId || (activeWs && activeWs.id === target.workspaceId)
      const chatLabel = target.chatTitle || target.item.title

      if (sameWorkspace) {
        locateInWorkRoute('ticket', target.ticketKey, 'all')
        pushAutoToast(`已在运行态定位 #${target.ticketKey}，请在顶部页签打开 Chat「${chatLabel}」`, 'info')
        return
      }

      if (!rpc?.isConnected) {
        if (st.workspace.pinned) {
          pushAutoToast(`面板当前固定在「${st.workspace.name}」，取消固定后可在运行态定位`, 'warning')
        } else {
          locateInWorkRoute('ticket', target.ticketKey, 'all')
          pushAutoToast(`请在顶部页签打开 Chat「${chatLabel}」`, 'info')
        }
        return
      }

      const cwd = st.workspace.path
      const actionKey = `ticket:${target.ticketKey}`
      setWorkRoutePendingAction(actionKey, '打开中…')
      void rpc.invoke<WorkRouteReopenResult>('flowdeck.workroute.reopen', {
        action: 'openWorkspace',
        ticketKey: target.ticketKey,
        workspaceId: target.workspaceId,
        cwd,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          const latest = store.getState()
          if (res?.status === 'opened' || (res?.ok && !res?.status)) {
            if (latest.workspace.pinned) {
              pushAutoToast(
                `面板当前固定在「${latest.workspace.name}」，取消固定后可在运行态定位`,
                'warning',
              )
              return
            }
            const targetWs = latest.workspace.workspaces.find((w) => w.id === target.workspaceId)
            const wsName = targetWs?.name || target.workspaceId || latest.workspace.name
            locateInWorkRoute('ticket', target.ticketKey, 'all')
            pushAutoToast(`已切到「${wsName}」，请在顶部页签打开 Chat「${chatLabel}」`, 'info')
            return
          }
          if (res?.status === 'worktree-deleted') {
            pushAutoToast(res.message || '工作区已不存在', 'warning')
            return
          }
          if (!latest.workspace.pinned) {
            locateInWorkRoute('ticket', target.ticketKey, 'all')
          }
          pushAutoToast(`无法打开工作区${res?.message ? `：${res.message}` : ''}`, 'warning')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '打开工作区请求异常'
          if (!store.getState().workspace.pinned) {
            locateInWorkRoute('ticket', target.ticketKey, 'all')
          }
          pushAutoToast(`无法打开工作区：${msg}`, 'warning')
        })
    },

    setWorkRouteFilter(filter: WorkRouteFilterId) {
      store.setSlice('workroute', { filter, openMenuKey: null, locatedTarget: null })
    },

    toggleWorkRouteStrip() {
      store.setSlice('workroute', (prev) => ({ ...prev, stripExpanded: !prev.stripExpanded }))
    },

    toggleHygieneStrip() {
      store.setSlice('workroute', (prev) => ({ ...prev, hygieneExpanded: !prev.hygieneExpanded }))
    },

    refreshHygiene() {
      const cwd = store.getState().workspace.path
      if (rpc?.isConnected) {
        store.setSlice('workroute', { hygieneLoading: true })
        void rpc.invoke<HygieneRefreshResult>('flowdeck.hygiene.refresh', { cwd })
          .then((res) => {
            if (res?.ok) store.applyHygieneResult(res)
            else store.setSlice('workroute', { hygieneLoading: false })
          })
          .catch(() => {
            store.setSlice('workroute', { hygieneLoading: false })
          })
      } else {
        store.setSlice('workroute', (prev) => ({
          ...prev,
          hygieneSnapshot: prev.hygieneSnapshot
            ? { ...prev.hygieneSnapshot, computedAt: Date.now() }
            : prev.hygieneSnapshot,
        }))
      }
      pushAutoToast('已触发代码卫生快照手动刷新', 'success')
    },

    resolveGate(gateId: string, runId: string, optionText: string) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法发送裁决至 Coordinator Chat', 'danger')
        return
      }
      const actionKey = `gate:${gateId}`
      const sentAt = Date.now()
      store.batch(() => {
        setWorkRoutePendingAction(actionKey, '发送中…')
        store.setSlice('workroute', (prev) => ({
          ...prev,
          locatedTarget: null,
          gateConfirmations: {
            ...prev.gateConfirmations,
            [gateId]: { status: 'sending', optionText, sentAt },
          },
        }))
      })
      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId,
        kind: 'gate_resolution',
        gateId,
        text: optionText,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.status === 'sent' || (res?.ok && !res?.status)) {
            // Honest zero-fake-state: DO NOT mark Gate resolved locally! Wait for confirming snapshot.
            store.setSlice('workroute', (prev) => ({
              ...prev,
              gateConfirmations: {
                ...prev.gateConfirmations,
                [gateId]: { status: 'awaiting_confirm', optionText, sentAt: Date.now() },
              },
            }))
            return
          }
          store.setSlice('workroute', (prev) => {
            const next = { ...prev.gateConfirmations }
            delete next[gateId]
            return { ...prev, gateConfirmations: next }
          })
          const reason = res?.message || res?.status || 'Coordinator 未接收裁决'
          pushAutoToast(`裁决发送失败：${reason}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          store.setSlice('workroute', (prev) => {
            const next = { ...prev.gateConfirmations }
            delete next[gateId]
            return { ...prev, gateConfirmations: next }
          })
          const reason = err instanceof Error && err.message ? err.message : '发送裁决请求异常'
          pushAutoToast(`裁决发送失败：${reason}`, 'danger')
        })
    },

    focusTicketSession(ticketKey, terminalId, workspaceId) {
      const st = store.getState()
      const cwd = st.workspace.path
      const locateTicket = (): void => {
        store.batch(() => {
          store.setSlice('ui', {
            activeTab: 'workroute',
            subviewStack: [],
            subview: null,
            popover: null,
          })
          store.setSlice('workroute', {
            filter: 'all',
            openMenuKey: null,
            locatedTarget: { kind: 'ticket', key: ticketKey, locatedAt: Date.now() },
          })
        })
        scrollLocatedIntoView(`wr-ticket-${ticketKey}`)
      }

      if (!terminalId) {
        // Chat or terminal-less session -> never pretend terminal.focus succeeded
        actions.takeOverTicket(ticketKey, 'workroute')
        return
      }
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法聚焦终端', 'danger')
        return
      }

      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '切换中…')
      void rpc.invoke<WorkRouteFocusResult>('flowdeck.workroute.focus', {
        terminalId,
        ticketKey,
        workspaceId,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          const status = res?.status || (res?.focused ? 'focused' : 'failed')
          if (status === 'focused') {
            // Terminal focus itself is the feedback; never emit fake toast or inject prompts (M12)
            return
          }
          if (status === 'preempted') {
            locateTicket()
            pushAutoToast('焦点被宿主抢占，已在运行态定位', 'warning')
            return
          }
          if (status === 'exited') {
            locateTicket()
            pushAutoToast(res?.message || `终端已退出，请检查 #${ticketKey} 是否可恢复会话`, 'warning')
            if (!res?.snapshot && cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: false, reason: 'focus-exited' })
            }
            return
          }
          locateTicket()
          pushAutoToast(`无法聚焦终端${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '聚焦终端请求异常'
          locateTicket()
          pushAutoToast(`无法聚焦终端：${msg}`, 'danger')
        })
    },

    resumeTicketSession(ticketKey, workspaceId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法恢复会话', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '恢复中…')
      store.setSlice('workroute', { openMenuKey: null })
      void rpc.invoke<WorkRouteResumeResult>('flowdeck.workroute.resume', {
        ticketKey,
        cwd,
        workspaceId,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          const status = res?.status
          if (status === 'resumed') {
            pushAutoToast(
              res.focused === false
                ? `#${ticketKey} 会话已恢复，请在工作区查看`
                : `#${ticketKey} 会话已恢复`,
              'success',
            )
            return
          }
          if (status === 'already_running') {
            pushAutoToast(res?.message || '该工单已有运行中的会话，请使用「切到终端」', 'warning')
            return
          }
          if (status === 'unresumable') {
            pushAutoToast(res?.message || '当前 Agent 不支持会话恢复，请使用「新开会话」', 'warning')
            return
          }
          pushAutoToast(`恢复 #${ticketKey} 会话失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '恢复会话请求异常'
          pushAutoToast(`恢复 #${ticketKey} 会话失败：${msg}`, 'danger')
        })
    },

    reopenTicketWorkspace(ticketKey, workspaceId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法打开工作区', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '打开中…')
      store.setSlice('workroute', { openMenuKey: null })
      void rpc.invoke<WorkRouteReopenResult>('flowdeck.workroute.reopen', {
        action: 'openWorkspace',
        ticketKey,
        workspaceId,
        cwd,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          if (res?.status === 'opened' || (res?.ok && !res?.status)) {
            pushAutoToast(res?.message || `已打开 #${ticketKey} 工作区`, 'info')
            return
          }
          if (res?.status === 'worktree-deleted') {
            pushAutoToast(res?.message || '工作区已不存在', 'warning')
            return
          }
          pushAutoToast(`打开工作区失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '打开工作区请求异常'
          pushAutoToast(`打开工作区失败：${msg}`, 'danger')
        })
    },

    reopenTicketNewSession(ticketKey, workspaceId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法新开会话', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '启动中…')
      store.setSlice('workroute', { openMenuKey: null })
      void rpc.invoke<WorkRouteReopenResult>('flowdeck.workroute.reopen', {
        action: 'newSession',
        ticketKey,
        workspaceId,
        cwd,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          if (res?.status === 'launched' || (res?.ok && !res?.status)) {
            pushAutoToast(`已为 #${ticketKey} 新开会话`, 'success')
            return
          }
          if (res?.status === 'worktree-deleted') {
            pushAutoToast(res?.message || '工作区已不存在', 'warning')
            return
          }
          pushAutoToast(`新开会话失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '新开会话请求异常'
          pushAutoToast(`新开会话失败：${msg}`, 'danger')
        })
    },

    dismissTicketRecord(ticketKey) {
      const st = store.getState()
      const existing = st.workroute.tickets.find((t) => t.key === ticketKey)
      if (existing && isActiveWorkRouteTicket(existing)) {
        pushAutoToast(`#${ticketKey} 仍有在办会话，无法清理记录`, 'warning')
        return
      }
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法清理记录', 'danger')
        return
      }
      const cwd = st.workspace.path
      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '清理中…')
      store.setSlice('workroute', { openMenuKey: null, confirmDanger: null })
      void rpc.invoke<WorkRouteDismissResult>('flowdeck.workroute.dismiss', {
        ticketKey,
        cwd,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.dismissed === true) {
            if (res.snapshot) {
              store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
            } else if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: false, reason: 'dismiss-sync' })
            }
            pushAutoToast(`已清理 #${ticketKey} 的运行记录`, 'success')
            return
          }
          pushAutoToast(`清理 #${ticketKey} 记录失败${res?.message ? `：${res.message}` : ''}`, 'warning')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '清理记录请求异常'
          pushAutoToast(`清理 #${ticketKey} 记录失败：${msg}`, 'warning')
        })
    },

    releaseTicketRecord(ticketKey) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法释放误报绑定', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `ticket:${ticketKey}`
      setWorkRoutePendingAction(actionKey, '释放中…')
      store.setSlice('workroute', { openMenuKey: null })
      void rpc.invoke<WorkRouteReleaseResult>('flowdeck.workroute.release', {
        ticketKey,
        cwd,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false })
          }
          if (res?.released === true) {
            pushAutoToast(`已释放 #${ticketKey} 的误报绑定`, 'success')
            return
          }
          if (res?.blocked === 'has-work') {
            pushAutoToast('该工单仍有进行中的会话，未释放', 'warning')
            return
          }
          pushAutoToast(res?.message || '没有可释放的记录', 'warning')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '释放绑定请求异常'
          pushAutoToast(`释放 #${ticketKey} 绑定失败：${msg}`, 'warning')
        })
    },

    openPrChecks(workspaceId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法打开 Orca PR Checks', 'danger')
        return
      }
      store.setSlice('workroute', { openMenuKey: null })
      void rpc.invoke<OpenChecksResult>('flowdeck.desktop.openChecks', {
        cwd: store.getState().workspace.path,
        workspaceId,
      })
        .then((res) => {
          if (res?.ok && (res.status === 'opened' || !res.status)) {
            pushAutoToast('已打开 Orca PR Checks 面板', 'info')
            return
          }
          pushAutoToast(`无法打开 Orca PR Checks${res?.message ? `：${res.message}` : ''}`, 'warning')
        })
        .catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : '打开 PR Checks 异常'
          pushAutoToast(`无法打开 Orca PR Checks：${msg}`, 'danger')
        })
    },

    readOrchestrationWorker(dispatchId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法预览 Worker 输出', 'danger')
        return
      }
      const actionKey = `worker:${dispatchId}`
      setWorkRoutePendingAction(actionKey, '读取中…')
      void rpc.invoke<OrchestrationWorkerReadResult>('flowdeck.orchestration.workerRead', {
        dispatchId,
        limit: 6,
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            store.setSlice('workroute', { workerReadPreview: res })
          } else {
            pushAutoToast(`读取 Worker 输出失败${res?.message ? `：${res.message}` : ''}`, 'warning')
          }
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '读取 Worker 输出异常'
          pushAutoToast(`读取 Worker 输出失败：${msg}`, 'danger')
        })
    },

    stopOrchestrationWorker(dispatchId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法停机 Worker', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `worker:${dispatchId}`
      setWorkRoutePendingAction(actionKey, '停机中…')
      store.setSlice('workroute', { confirmDanger: null, openMenuKey: null })
      void rpc.invoke<OrchestrationWorkerActionResult>('flowdeck.orchestration.workerStop', { dispatchId })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            pushAutoToast(res.message || res.status || `Worker ${dispatchId} 停机已处理`, 'info')
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'worker-stop' })
            }
            return
          }
          pushAutoToast(`停机失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '停机请求异常'
          pushAutoToast(`停机失败：${msg}`, 'danger')
        })
    },

    releaseOrchestrationWorker(dispatchId) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法释放 Worker', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `worker:${dispatchId}`
      setWorkRoutePendingAction(actionKey, '释放中…')
      void rpc.invoke<OrchestrationWorkerActionResult>('flowdeck.orchestration.workerRelease', { dispatchId })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            pushAutoToast(res.message || res.status || `Worker ${dispatchId} 已释放`, 'info')
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'worker-release' })
            }
            return
          }
          pushAutoToast(`释放 Worker 失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '释放 Worker 请求异常'
          pushAutoToast(`释放 Worker 失败：${msg}`, 'danger')
        })
    },

    pinCoordinatorEngine(runId: string, pinned: boolean) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法钉住当前引擎', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `coord:${runId}`
      setWorkRoutePendingAction(actionKey, pinned ? '钉住中…' : '解除中…')
      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId,
        kind: 'pin_coordinator_engine',
        pinned,
        text: '',
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            pushAutoToast(res.message || (res.pinned ? '已钉住当前协调者引擎' : '已取消钉住当前引擎'), 'info')
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'coordinator-pin' })
            }
            return
          }
          pushAutoToast(`钉住当前引擎失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '钉住当前引擎请求异常'
          pushAutoToast(`钉住当前引擎失败：${msg}`, 'danger')
        })
    },

    handoverCoordinatorNow(runId: string, targetAgent?: string) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法执行协调者立即接替', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `coord:${runId}`
      setWorkRoutePendingAction(actionKey, '接替中…')
      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId,
        kind: 'handover_coordinator_now',
        ...(targetAgent ? { targetAgent } : {}),
        text: '',
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            pushAutoToast(
              res.message || `协调者已交接至 ${res.toAgent || '备用引擎'}（第 ${res.generation ?? 2} 代）`,
              'success',
            )
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'coordinator-handover' })
            }
            return
          }
          const tone = res?.status === 'chain_exhausted' ? 'warning' : 'danger'
          pushAutoToast(res?.message || '立即接替失败', tone)
          if (cwd && res?.status === 'chain_exhausted') {
            void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'coordinator-chain-exhausted' })
          }
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '立即接替请求异常'
          pushAutoToast(`立即接替失败：${msg}`, 'danger')
        })
    },

    resendCoordinatorHandoff(runId: string) {
      if (!rpc?.isConnected) {
        pushAutoToast('插件后台未连接，无法补发交接提示词', 'danger')
        return
      }
      const cwd = store.getState().workspace.path
      const actionKey = `coord:${runId}`
      setWorkRoutePendingAction(actionKey, '补发中…')
      void rpc.invoke<OrchestrationSteerResult>('flowdeck.orchestration.steer', {
        runId,
        kind: 'resend_coordinator_handoff',
        text: '',
      })
        .then((res) => {
          setWorkRoutePendingAction(actionKey, null)
          if (res?.ok) {
            pushAutoToast(res.message || '已补发交接提示词', 'success')
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: 'coordinator-resend-handoff' })
            }
            return
          }
          pushAutoToast(`补发交接提示词失败${res?.message ? `：${res.message}` : ''}`, 'danger')
        })
        .catch((err) => {
          setWorkRoutePendingAction(actionKey, null)
          const msg = err instanceof Error && err.message ? err.message : '补发交接提示词请求异常'
          pushAutoToast(`补发交接提示词失败：${msg}`, 'danger')
        })
    },

    closeWorkerPreview() {
      store.setSlice('workroute', { workerReadPreview: null })
    },

    toggleWorkRouteMenu(key: string) {
      store.setSlice('workroute', (prev) => ({
        ...prev,
        locatedTarget: null,
        openMenuKey: prev.openMenuKey === key ? null : key,
      }))
    },

    closeWorkRouteMenu() {
      store.setSlice('workroute', { openMenuKey: null })
    },

    requestConfirmDanger(req) {
      store.setSlice('workroute', {
        openMenuKey: null,
        locatedTarget: null,
        confirmDanger: req,
      })
    },

    cancelConfirmDanger() {
      store.setSlice('workroute', { confirmDanger: null })
    },

    confirmPendingDanger() {
      const req = store.getState().workroute.confirmDanger
      if (!req) return
      if (req.kind === 'stop-worker') {
        actions.stopOrchestrationWorker(req.targetId)
      } else if (req.kind === 'dismiss-ticket') {
        actions.dismissTicketRecord(req.targetId)
      }
    },

    toggleFinishedTickets() {
      store.setSlice('workroute', (prev) => ({ ...prev, finishedExpanded: !prev.finishedExpanded }))
    },

    toggleLegacyRuns() {
      store.setSlice('workroute', (prev) => ({ ...prev, legacyRunsExpanded: !prev.legacyRunsExpanded }))
    },

    locateCoordinatorRun(runId: string) {
      if (!runId) return
      store.batch(() => {
        store.setSlice('ui', {
          activeTab: 'workroute',
          subviewStack: [],
          subview: null,
          popover: null,
        })
        store.setSlice('workroute', {
          filter: 'orchestration',
          openMenuKey: null,
          locatedTarget: { kind: 'run', key: runId, locatedAt: Date.now() },
        })
      })
      scrollLocatedIntoView(`wr-run-${runId}`)
    },

    clearLocatedTarget() {
      if (store.getState().workroute.locatedTarget) {
        store.setSlice('workroute', { locatedTarget: null })
      }
    },

    toggleMasterSmartRouting() {
      const st = store.getState()
      const nextSmart = !st.routing.config.modules.smartRouting
      store.batch(() => {
        store.setSlice('routing', (prev) => ({
          ...prev,
          config: { ...prev.config, modules: { ...prev.config.modules, smartRouting: nextSmart } },
        }))
        store.setSlice('workspace', (prev) => ({
          ...prev,
          preset: { ...prev.preset, smartRouting: undefined },
        }))
        if (!nextSmart && st.ui.subview?.kind === 'env-settings' && st.ui.subview.section === 'routing') {
          store.setSlice('ui', { subview: { kind: 'env-settings', section: 'settings' } })
        }
      })
      persistConfigPatch({ modules: { smartRouting: nextSmart } })
      pushAutoToast(
        nextSmart
          ? '已开启智能路由模块'
          : '已关闭智能路由模块（纯净态；新开启的会话将不再加载路由工具）',
      )
    },

    autoRecommendTracks() {
      if (rpc?.isConnected) {
        void rpc.invoke<RoutingAutoRecommendResult>('flowdeck.routing.autoRecommend', { forceRefresh: true })
          .then((res) => {
            if (res?.ok && res.config) {
              store.setSlice('routing', (prev) => ({ ...prev, config: res.config! }))
            }
          })
          .catch(() => {})
      }
      store.setSlice('routing', (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          routing: {
            ...prev.config.routing,
            tracks: {
              ...prev.config.routing.tracks,
              deep: { ...prev.config.routing.tracks.deep, agent: 'claude' },
              balanced: { ...prev.config.routing.tracks.balanced, agent: 'antigravity' },
              execution: { ...prev.config.routing.tracks.execution, agent: 'codex' },
            },
          },
        },
      }))
      pushAutoToast('已按本机已装 Agent 智能推荐三轨', 'success')
    },

    toggleFidelityBanner() {
      store.setSlice('routing', (prev) => ({ ...prev, fidelityBannerExpanded: !prev.fidelityBannerExpanded }))
    },

    adjustConcurrencyPreview(agentId, delta) {
      store.setSlice('routing', (prev) => {
        const cur = prev.concurrency[agentId] || { working: 0, starting: 0, waiting: 0 }
        return {
          ...prev,
          concurrency: {
            ...prev.concurrency,
            [agentId]: { ...cur, working: Math.max(0, cur.working + delta) },
          },
        }
      })
    },

    toggleManualBreak() {
      store.setSlice('routing', (prev) => ({ ...prev, manualBreakOpen: !prev.manualBreakOpen }))
    },

    setManualBreakField(field, value) {
      store.setSlice('routing', (prev) => {
        const nextForm = { ...prev.manualBreakForm, [field]: value }
        if (field === 'agent') {
          const desc = getAgentDescriptors(prev.catalog)[String(value)]
          nextForm.model = desc?.models[0] || 'auto'
        }
        return { ...prev, manualBreakForm: nextForm }
      })
    },

    confirmManualBreak() {
      const st = store.getState()
      const f = st.routing.manualBreakForm
      const key = f.scope === 'agent' ? `agent:${f.agent}` : `model:${f.agent}:${f.model}`
      const preset = f.durationMin === 15 ? '15m' : (f.durationMin === 30 ? '30m' : (f.durationMin === 60 ? '60m' : 'manual'))
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.cooldown.set', {
          agent: f.agent,
          model: f.scope === 'model' ? f.model : undefined,
          scope: f.scope,
          reasonKind: 'manual',
          preset,
          message: '用户两步手动熔断 (manual)',
          cwd: st.workspace.path,
        }).catch(() => {})
      }
      const entry: CooldownEntry = {
        key,
        scope: f.scope,
        agent: f.agent,
        model: f.scope === 'model' ? f.model : null,
        reasonKind: 'manual',
        source: 'manual',
        expiresAt: f.durationMin > 0 ? st.ui.now + f.durationMin * 60 * 1000 : null,
        remainingMs: f.durationMin > 0 ? f.durationMin * 60 * 1000 : null,
        message: '用户两步手动熔断 (manual)',
      }
      store.setSlice('routing', (prev) => ({
        ...prev,
        manualBreakOpen: false,
        cooldowns: [entry, ...prev.cooldowns.filter((c) => c.key !== key)],
      }))
      pushAutoToast(`已熔断 ${key}`, 'warning')
    },

    recoverCooldown(key: string) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.cooldown.clear', {
          key,
          cwd: store.getState().workspace.path,
        }).catch(() => {})
      }
      store.setSlice('routing', (prev) => ({
        ...prev,
        cooldowns: prev.cooldowns.filter((c) => c.key !== key),
      }))
      pushAutoToast(`已恢复 ${key}`, 'success')
    },

    toggleTrackEdit(track: TrackId) {
      store.setSlice('routing', (prev) => ({ ...prev, trackEdit: prev.trackEdit === track ? null : track }))
    },

    setTrackPrimaryAgent(track: TrackId, agent: string) {
      store.setSlice('routing', (prev) => {
        const nextTracks = {
          ...prev.config.routing.tracks,
          [track]: { ...prev.config.routing.tracks[track], agent },
        }
        return {
          ...prev,
          config: { ...prev.config, routing: { ...prev.config.routing, tracks: nextTracks } },
        }
      })
      persistConfigPatch({ routing: { tracks: { [track]: { agent } } } })
    },

    setTrackHop(track, hopIndex, patch) {
      store.setSlice('routing', (prev) => {
        const existing = [...(prev.config.routing.tracks[track].fallbacks || [])]
        if (!existing[hopIndex]) return prev
        const desc = patch.agent ? getAgentDescriptors(prev.catalog)[patch.agent] : undefined
        existing[hopIndex] = {
          ...existing[hopIndex]!,
          ...patch,
          ...(patch.agent && !patch.model && desc?.models[0] ? { model: desc.models[0] } : {}),
        }
        const nextTracks = {
          ...prev.config.routing.tracks,
          [track]: { ...prev.config.routing.tracks[track], fallbacks: existing },
        }
        return {
          ...prev,
          config: { ...prev.config, routing: { ...prev.config.routing, tracks: nextTracks } },
        }
      })
      const updated = store.getState().routing.config.routing.tracks[track].fallbacks
      persistConfigPatch({ routing: { tracks: { [track]: { fallbacks: updated } } } })
    },

    toggleCapsCard() {
      store.setSlice('routing', (prev) => ({ ...prev, capsExpanded: !prev.capsExpanded }))
    },

    setOverflowPolicy(policy) {
      store.setSlice('routing', (prev) => {
        const nextPolicies = { ...prev.config.routing.agentPolicies }
        for (const k of Object.keys(nextPolicies)) {
          nextPolicies[k] = { ...nextPolicies[k]!, overflowPolicy: policy }
        }
        return {
          ...prev,
          config: {
            ...prev.config,
            routing: {
              ...prev.config.routing,
              concurrency: { ...prev.config.routing.concurrency, overflowPolicy: policy },
              agentPolicies: nextPolicies,
            },
          },
        }
      })
      persistConfigPatch({ routing: { concurrency: { overflowPolicy: policy } } })
    },

    setAgentMaxConcurrent(agentId, cap) {
      store.setSlice('routing', (prev) => {
        const cur = prev.config.routing.agentPolicies[agentId] || { fallbacks: [], maxConcurrent: null }
        return {
          ...prev,
          config: {
            ...prev.config,
            routing: {
              ...prev.config.routing,
              agentPolicies: {
                ...prev.config.routing.agentPolicies,
                [agentId]: { ...cur, maxConcurrent: cap },
              },
            },
          },
        }
      })
      persistConfigPatch({ routing: { agentPolicies: { [agentId]: { maxConcurrent: cap } } } })
    },

    toggleRoster() {
      store.setSlice('routing', (prev) => ({ ...prev, rosterExpanded: !prev.rosterExpanded }))
    },

    refreshRoster() {
      syncRosterFromWorker({ forceReload: true, notify: true })
    },

    togglePackSource(sourceId: string) {
      store.setSlice('routing', (prev) => {
        const nextSources = prev.config.prompts.sources.map((s) =>
          s.id === sourceId ? { ...s, enabled: !s.enabled } : s,
        )
        return {
          ...prev,
          config: { ...prev.config, prompts: { ...prev.config.prompts, sources: nextSources } },
        }
      })
      const target = store.getState().routing.config.prompts.sources.find((s) => s.id === sourceId)
      if (rpc?.isConnected && target) {
        void rpc.invoke('flowdeck.roster.manage', {
          action: 'toggle',
          sourceId,
          enabled: target.enabled,
        })
          .then(() => {
            syncRosterFromWorker({ forceReload: true })
          })
          .catch(() => {})
      }
      pushAutoToast(target?.enabled ? `已挂载 ${target.label || sourceId} 角色包` : '已停用外部角色包，回退内置 3 角色')
    },

    setRosterQuery(query: string) {
      store.setSlice('routing', { rosterQuery: query })
    },

    setRoleTrack(roleKey: string, track: TrackId) {
      store.setSlice('routing', (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          routing: {
            ...prev.config.routing,
            agents: {
              ...prev.config.routing.agents,
              [roleKey]: { ...(prev.config.routing.agents[roleKey] || {}), track },
            },
          },
        },
      }))
      persistConfigPatch({ routing: { agents: { [roleKey]: { track } } } })
      pushAutoToast(`已更新 ${roleKey} 默认轨道 → ${track}`)
    },

    renameDepartment(departmentId: string, name: string) {
      const cleanName = name.trim()
      if (!cleanName) {
        pushAutoToast('部门名称不能为空', 'warning')
        return
      }
      const prevRouting = store.getState().routing
      const mutated = renameDepartmentInIndex(prevRouting.departmentIndex, departmentId, cleanName)
      if (!mutated.ok) {
        pushAutoToast(mutated.error, 'warning')
        return
      }
      store.setSlice('routing', {
        departmentIndex: mutated.index,
        memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills),
      })
      if (rpc?.isConnected) {
        void rpc.invoke<RosterManageResult>('flowdeck.roster.manage', {
          action: 'rename_department',
          departmentId,
          name: cleanName,
        })
          .then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice('routing', {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills)
                  ? res.memberSkills
                  : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills),
              })
              pushAutoToast(`部门已改名为「${cleanName}」`, 'success')
            } else if (res && !res.ok) {
              store.setSlice('routing', {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills,
              })
              pushAutoToast(`部门改名失败：${res.error || '未知错误'}`, 'danger')
            }
          })
          .catch(() => {
            store.setSlice('routing', {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills,
            })
            pushAutoToast('部门改名请求异常', 'danger')
          })
      } else {
        pushAutoToast(`部门已改名为「${cleanName}」`, 'success')
      }
    },

    setDepartmentScope(departmentId: string, scopeTerms: string[], scopeTermsEn: string[]) {
      const cleanZh = scopeTerms.map((t) => t.trim()).filter((t) => t.length > 0)
      const cleanEn = scopeTermsEn.map((t) => t.trim()).filter((t) => t.length > 0)
      const prevRouting = store.getState().routing
      const mutated = setDepartmentScopeInIndex(prevRouting.departmentIndex, departmentId, cleanZh, cleanEn)
      if (!mutated.ok) {
        pushAutoToast(mutated.error, 'warning')
        return
      }
      store.setSlice('routing', {
        departmentIndex: mutated.index,
        memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills),
      })
      const applyServerResult = (res: RosterManageResult | null | undefined) => {
        if (res?.ok && res.departmentIndex) {
          store.setSlice('routing', {
            departmentIndex: res.departmentIndex,
            memberSkills: Array.isArray(res.memberSkills)
              ? res.memberSkills
              : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills),
          })
          pushAutoToast(`部门管辖用词已更新`, 'success')
        } else if (res && !res.ok) {
          store.setSlice('routing', {
            departmentIndex: prevRouting.departmentIndex,
            memberSkills: prevRouting.memberSkills,
          })
          pushAutoToast(`管辖用词保存失败：${res.error || '未知错误'}`, 'danger')
        }
      }
      if (rpc?.isConnected) {
        void rpc.invoke<RosterManageResult>('flowdeck.roster.manage', {
          action: 'set_department_scope',
          departmentId,
          scopeTerms: cleanZh,
          scopeTermsEn: cleanEn,
        })
          .then(applyServerResult)
          .catch(() => {
            store.setSlice('routing', {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills,
            })
            pushAutoToast('管辖用词保存请求异常', 'danger')
          })
      } else {
        pushAutoToast(`部门管辖用词已更新`, 'success')
      }
    },

    openDepartmentScopeEditor(departmentId: string) {
      const prevRouting = store.getState().routing
      const dept = prevRouting.departmentIndex.departments.find((d) => d.id === departmentId)
      if (!dept) return
      store.setSlice('routing', {
        scopeDraft: { deptId, zh: dept.scopeTerms.join('、'), en: (dept.scopeTermsEn ?? []).join(', ') },
      })
    },

    updateDepartmentScopeDraft(patch: { zh?: string; en?: string }) {
      const prevRouting = store.getState().routing
      if (!prevRouting.scopeDraft.deptId) return
      store.setSlice('routing', {
        scopeDraft: { ...prevRouting.scopeDraft, ...patch },
      })
    },

    closeDepartmentScopeEditor() {
      store.setSlice('routing', { scopeDraft: { deptId: null, zh: '', en: '' } })
    },

    dissolveDepartment(departmentId: string) {
      const prevRouting = store.getState().routing
      const target = prevRouting.departmentIndex.departments.find((d) => d.id === departmentId)
      const mutated = dissolveDepartmentInIndex(prevRouting.departmentIndex, departmentId)
      if (!mutated.ok) {
        pushAutoToast(mutated.error, 'warning')
        return
      }
      store.setSlice('routing', {
        departmentIndex: mutated.index,
        memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills),
      })
      if (rpc?.isConnected) {
        void rpc.invoke<RosterManageResult>('flowdeck.roster.manage', {
          action: 'dissolve_department',
          departmentId,
        })
          .then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice('routing', {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills)
                  ? res.memberSkills
                  : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills),
              })
              pushAutoToast(`已解散部门「${target?.name || departmentId}」，成员已移回「其他」`, 'info')
            } else if (res && !res.ok) {
              store.setSlice('routing', {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills,
              })
              pushAutoToast(`解散部门失败：${res.error || '未知错误'}`, 'danger')
            }
          })
          .catch(() => {
            store.setSlice('routing', {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills,
            })
            pushAutoToast('解散部门请求异常', 'danger')
          })
      } else {
        pushAutoToast(`已解散部门「${target?.name || departmentId}」，成员已移回「其他」`, 'info')
      }
    },

    moveMemberSkill(memberKey: string, targetDepartmentId: string | null) {
      const prevRouting = store.getState().routing
      const fallback = prevRouting.memberSkills.find((s) => s.key === memberKey)
      const mutated = moveMemberInDepartmentIndex(
        prevRouting.departmentIndex,
        memberKey,
        targetDepartmentId,
        fallback
          ? {
              key: fallback.key,
              name: fallback.name,
              ...(fallback.scope ? { scope: fallback.scope } : {}),
              ...(fallback.path ? { path: fallback.path } : {}),
            }
          : null,
      )
      if (!mutated.ok) {
        pushAutoToast(mutated.error, 'warning')
        return
      }
      const targetName = targetDepartmentId
        ? prevRouting.departmentIndex.departments.find((d) => d.id === targetDepartmentId)?.name || targetDepartmentId
        : '其他'
      store.setSlice('routing', {
        departmentIndex: mutated.index,
        memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills),
      })
      if (rpc?.isConnected) {
        void rpc.invoke<RosterManageResult>('flowdeck.roster.manage', {
          action: 'move_member',
          memberKey,
          targetDepartmentId,
        })
          .then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice('routing', {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills)
                  ? res.memberSkills
                  : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills),
              })
              pushAutoToast(`已将 ${fallback?.name || memberKey} 移至「${targetName}」`, 'success')
            } else if (res && !res.ok) {
              store.setSlice('routing', {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills,
              })
              pushAutoToast(`挪动成员失败：${res.error || '未知错误'}`, 'danger')
            }
          })
          .catch(() => {
            store.setSlice('routing', {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills,
            })
            pushAutoToast('挪动成员请求异常', 'danger')
          })
      } else {
        pushAutoToast(`已将 ${fallback?.name || memberKey} 移至「${targetName}」`, 'success')
      }
    },

    runQuickSkill(skillName: string) {
      store.setSlice('ui', { popover: null })
      store.setSlice('workspace', { skillDocPreview: null })
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.deliver.send', {
          cwd: store.getState().workspace.path,
          text: `/${skillName}`,
          strategy: 'auto',
        }).catch(() => {})
      }
      pushAutoToast(`已快捷派发 /${skillName}`, 'success')
    },

    setQuickSkillQuery(query: string) {
      store.setSlice('workspace', { quickSkillQuery: query })
    },

    openQuickSkillDoc(skillName: string) {
      const st = store.getState()
      const lang = st.workspace.skillLang
      const cat = getQuickSkillsCatalog()
      const found = [...cat.core, ...cat.ponytail].find((s) => s.name === skillName)
      const fallbackZh = found ? `/${found.name} — ${found.descZh}` : `/${skillName}`
      const fallbackEn = found ? `/${found.name} — ${found.descEn}` : `/${skillName}`
      store.setSlice('workspace', {
        skillDocPreview: {
          skillName,
          lang,
          zh: fallbackZh,
          en: fallbackEn,
          loading: Boolean(rpc?.isConnected),
        },
      })
      if (rpc?.isConnected) {
        void rpc.request<SkillsReadDocData>('flowdeck.skills.readDoc', {
          skillName,
          cwd: st.workspace.path,
          lang: 'both',
        }).then((res) => {
          if (res.ok && res.data) {
            store.setSlice('workspace', (prev) => {
              if (prev.skillDocPreview?.skillName !== skillName) return prev
              return {
                ...prev,
                skillDocPreview: {
                  ...prev.skillDocPreview,
                  zh: res.data.zh || fallbackZh,
                  en: res.data.en || fallbackEn,
                  loading: false,
                },
              }
            })
          } else {
            store.setSlice('workspace', (prev) => (
              prev.skillDocPreview?.skillName === skillName
                ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, loading: false } }
                : prev
            ))
          }
        }).catch(() => {
          store.setSlice('workspace', (prev) => (
            prev.skillDocPreview?.skillName === skillName
              ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, loading: false } }
              : prev
          ))
        })
      }
    },

    setQuickSkillDocLang(lang) {
      store.setSlice('workspace', (prev) => (
        prev.skillDocPreview ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, lang } } : prev
      ))
    },

    closeQuickSkillDoc() {
      store.setSlice('workspace', { skillDocPreview: null })
    },

    toggleLeanCodingModule() {
      const st = store.getState()
      const nextEnabled = !st.routing.config.modules.leanCoding
      const savedLevel = st.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL
      store.batch(() => {
        store.setSlice('routing', (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            modules: { ...prev.config.modules, leanCoding: nextEnabled },
            leanCoding: {
              defaultLevel: prev.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL,
              bandBridge: Boolean(prev.config.leanCoding?.bandBridge),
            },
          },
        }))
        recomputeLocalLeanRulesDrift()
      })
      persistConfigPatch({ modules: { leanCoding: nextEnabled } })
      syncLeanStatusFromWorker()
      pushAutoToast(
        nextEnabled
          ? `已开启精简编码模块（档位 ${savedLevel}）`
          : '已关闭精简编码模块（保留已保存档位与 Band 开关，绝不静默改仓）',
      )
    },

    setGlobalLeanCodingLevel(level: LeanCodingLevel) {
      store.setSlice('routing', (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          leanCoding: {
            ...(prev.config.leanCoding || {}),
            defaultLevel: level,
          },
        },
      }))
      recomputeLocalLeanRulesDrift()
      persistConfigPatch({ leanCoding: { defaultLevel: level } })
      syncLeanStatusFromWorker()
      pushAutoToast(`全局精简编码档位已设为 ${level}（AGENTS.md 绝不静默改写）`)
    },

    toggleBandBridge() {
      const st = store.getState()
      const nextBridge = !st.routing.config.leanCoding?.bandBridge
      store.setSlice('routing', (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          leanCoding: {
            defaultLevel: prev.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL,
            bandBridge: nextBridge,
          },
        },
      }))
      persistConfigPatch({ leanCoding: { bandBridge: nextBridge } })
      syncLeanStatusFromWorker()
      pushAutoToast(
        nextBridge
          ? '已开启 External Band Bridge（只读外部 Claude Code 账本）'
          : '已关闭 External Band Bridge',
      )
    },

    syncLeanCodingRules() {
      const st = store.getState()
      const cwd = st.workspace.path
      const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset)
      if (st.workspace.leanRulesStatus?.status === 'malformed') {
        pushAutoToast('AGENTS.md 标记畸形，已硬拒绝写入，请先手动修复', 'danger')
        return
      }
      if (level === 'off') {
        pushAutoToast('当前档位为 off，无法写入精简编码规则块', 'warning')
        return
      }
      if (rpc?.isConnected) {
        void rpc.invoke<LeanCodingRulesSyncResult>('flowdeck.rules.leanCoding.sync', { cwd })
          .then((res) => {
            if (res && typeof res.status === 'string') {
              store.applyLeanRulesStatus(res)
              pushAutoToast(
                res.ok
                  ? `已写入 / 同步 AGENTS.md flowdeck:lean-coding 块 (${res.blockLevel || level})`
                  : (res.message || '同步 AGENTS.md 失败'),
                res.ok ? 'success' : 'danger',
              )
            }
          })
          .catch(() => {
            pushAutoToast('同步 AGENTS.md 精简编码规则块失败', 'danger')
          })
      } else {
        const targetLevel: ActiveLeanCodingLevel = level
        store.setSlice('workspace', {
          leanRulesStatus: {
            ok: true,
            status: 'present',
            filePath: `${cwd}/AGENTS.md`,
            blockLevel: targetLevel,
            effectiveLevel: targetLevel,
            effectiveEnabled: true,
          },
        })
        pushAutoToast(`已显式同步 AGENTS.md flowdeck:lean-coding 块至 ${targetLevel}（不影响 flowdeck:rules）`, 'success')
      }
    },

    removeLeanCodingRules() {
      const st = store.getState()
      const cwd = st.workspace.path
      if (st.workspace.leanRulesStatus?.status === 'malformed') {
        pushAutoToast('AGENTS.md 标记畸形，已硬拒绝清理，请先手动修复', 'danger')
        return
      }
      if (rpc?.isConnected) {
        void rpc.invoke<LeanCodingRulesRemoveResult>('flowdeck.rules.leanCoding.remove', { cwd })
          .then((res) => {
            if (res && typeof res.status === 'string') {
              const effectiveEnabled = getEffectiveLeanCoding(store.getState().routing.config, store.getState().workspace.preset)
              const { level } = resolveEffectiveLeanCodingLevel(store.getState().routing.config, store.getState().workspace.preset)
              store.applyLeanRulesStatus({
                ok: res.ok,
                status: res.status,
                filePath: res.filePath,
                blockLevel: null,
                effectiveLevel: level,
                effectiveEnabled,
                message: res.message,
              })
              pushAutoToast(
                res.ok
                  ? '已安全清理 AGENTS.md flowdeck:lean-coding 块（flowdeck:rules 保持不变）'
                  : (res.message || '清理 AGENTS.md 失败'),
                res.ok ? 'info' : 'danger',
              )
            }
          })
          .catch(() => {
            pushAutoToast('清理 AGENTS.md 精简编码规则块失败', 'danger')
          })
      } else {
        const effectiveEnabled = getEffectiveLeanCoding(st.routing.config, st.workspace.preset)
        const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset)
        store.setSlice('workspace', {
          leanRulesStatus: {
            ok: true,
            status: 'absent',
            filePath: `${cwd}/AGENTS.md`,
            blockLevel: null,
            effectiveLevel: level,
            effectiveEnabled,
          },
        })
        pushAutoToast('已安全清理 AGENTS.md flowdeck:lean-coding 块（flowdeck:rules 保持不变）', 'info')
      }
    },

    syncSkills() {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.skills.install', {
          skills: [],
          targetId: 'global-shared',
          cwd: store.getState().workspace.path,
          lang: store.getState().workspace.skillLang,
          updateOutdated: true,
        }).catch(() => {})
      }
      pushAutoToast('已触发统一技能同步 (.flowdeck-skills.json)', 'success')
    },

    setSkillLang(lang) {
      store.setSlice('workspace', { skillLang: lang })
      pushAutoToast(`技能语言已切换为 ${lang === 'zh' ? '中文' : 'English'}`)
    },

    cleanLegacySkillManifests() {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.skills.cleanLegacyManifests', undefined).catch(() => {})
      }
      store.setSlice('workspace', (prev) => ({
        ...prev,
        coexistence: { ...prev.coexistence, canCleanLegacySkillManifests: false, legacySkillManifestPaths: [] },
      }))
      pushAutoToast('已清理旧插件残留技能清单', 'success')
    },

    runChecks() {
      if (rpc?.isConnected) {
        void rpc.request('flowdeck.checks.run', { cwd: store.getState().workspace.path }).catch(() => {})
      }
      pushAutoToast('环境健康检查已刷新', 'success')
    },

    applyRulesOptIn(action) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.rules.optIn', { action, cwd: store.getState().workspace.path }).catch(() => {})
      }
      pushAutoToast('已更新工作区 AGENTS.md 规则块', 'success')
    },

    setGlobalDispatch(patch) {
      store.setSlice('routing', (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          dispatch: { ...prev.config.dispatch, ...patch },
        },
      }))
      persistConfigPatch({ dispatch: patch })
    },

    refreshUsageKeyStatus() {
      refreshUsageKeyStatus()
    },

    saveUsageKey(key) {
      if (!rpc?.isConnected) return
      const clean = typeof key === 'string' ? key.trim() : ''
      void rpc.invoke<UsageKeySetResult>('flowdeck.usageKey.set', { key: clean || null })
        .then((res) => {
          if (res?.ok) {
            refreshUsageKeyStatus()
            pushAutoToast(clean ? '智谱用量 API Key 已保存（本机 0600 文件）' : '已清除智谱用量 API Key', 'success')
          } else {
            pushAutoToast(`智谱用量 API Key 保存失败${res?.error ? `：${res.error}` : ''}`, 'warning')
          }
        })
        .catch(() => pushAutoToast('智谱用量 API Key 保存失败', 'warning'))
    },

    copyText(text: string, label = '文本') {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => {})
      }
      pushAutoToast(`已复制${label}`, 'success')
    },

    simulateUninstallLegacy() {
      store.setSlice('workspace', (prev) => ({
        ...prev,
        coexistence: {
          ...prev.coexistence,
          legacyDeckInstalled: false,
          legacyTarInstalled: false,
          detectedPlugins: [],
          uninstallCommands: [],
          canCleanLegacySkillManifests: true,
        },
      }))
      pushAutoToast('已确认卸载旧插件，共存提示已清除', 'success')
    },
  }

  return actions
}

export function FlowDeckApp(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
  readonly showSimulatedStatusBar?: boolean
}): VNode {
  const { state, actions, showSimulatedStatusBar } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const summary = computeStatusBarSummary({
    smart,
    gates: state.workroute.gates,
    cooldowns: state.routing.cooldowns,
    workRouteTickets: state.workroute.tickets,
    runs: state.workroute.runs,
    coexistenceDetected: state.workspace.coexistence.legacyDeckInstalled || state.workspace.coexistence.legacyTarInstalled,
    now: state.ui.now,
  })

  const globalBanner = state.ui.dispatchBanner
    ? h(
        'div',
        { key: 'global-dispatch-banner', className: 'fd-banner-slot', 'data-testid': 'global-dispatch-banner-slot' },
        h(DispatchBanner, { state, actions }),
      )
    : null

  const subview = state.ui.subview
  let body: VNode[]
  if (subview?.kind === 'env-settings') {
    body = [
      ...(globalBanner ? [globalBanner] : []),
      h(EnvSettingsView, { key: 'env-settings', state, actions }),
    ]
  } else if (subview?.kind === 'new-demand') {
    body = [
      ...(globalBanner ? [globalBanner] : []),
      h(NewDemandView, { key: 'new-demand', state, actions }),
    ]
  } else if (subview?.kind === 'confirm-dispatch') {
    body = [
      ...(globalBanner ? [globalBanner] : []),
      h(ConfirmDispatchView, { key: 'confirm-dispatch', state, actions }),
    ]
  } else if (subview?.kind === 'map-orchestration') {
    body = [
      ...(globalBanner ? [globalBanner] : []),
      h(MapOrchestrationView, { key: 'map-orchestration', state, actions }),
    ]
  } else if (subview?.kind === 'ticket-detail') {
    body = [
      ...(globalBanner ? [globalBanner] : []),
      h(TicketDetailView, { key: 'ticket-detail', state, actions }),
    ]
  } else {
    const mainView = state.ui.activeTab === 'board'
      ? h(BoardView, { key: 'board', state, actions })
      : (state.ui.activeTab === 'map-v2'
        ? h(MapView, { key: 'map', state, actions })
        : h(WorkRouteView, { key: 'workroute', state, summary, actions }))
    body = [
      h(PrimaryTabs, { key: 'tabs', state, summary, actions }),
      ...(globalBanner ? [globalBanner] : []),
      h('main', { key: 'main', className: 'fd-main', 'data-testid': 'fd-main' }, mainView),
    ]
  }

  return h(
    'div',
    {
      className: 'fd-shell',
      'data-testid': 'fd-panel-shell',
      'data-active-tab': state.ui.activeTab,
      'data-subview': subview ? subview.kind : '',
      'data-theme': state.ui.theme,
    },
    h(TopBar, { state, summary, actions }),
    ...body,
    h(Popovers, { state, actions }),
    showSimulatedStatusBar
      ? h(
          'footer',
          { className: 'orca-statusbar', 'data-testid': 'orca-statusbar' },
          h(
            'button',
            {
              type: 'button',
              className: `orca-sb-item ${summary.work.tone}`,
              'data-testid': 'sb-flowdeck-work',
              title: summary.work.tooltip,
              onClick: () => actions.openStatusTarget(summary.work.target),
            },
            summary.work.label,
          ),
          h(
            'button',
            {
              type: 'button',
              className: `orca-sb-item ${summary.env.tone}`,
              'data-testid': 'sb-flowdeck-env',
              title: summary.env.tooltip,
              onClick: () => actions.openEnvSection('env'),
            },
            summary.env.label,
          ),
        )
      : null,
    state.ui.toasts.length > 0
      ? h(
          'div',
          { className: 'fd-toast-layer', 'data-testid': 'toast-layer', 'aria-live': 'polite' },
          state.ui.toasts.map((t) =>
            h(
              'div',
              { key: t.id, className: `fd-toast is-${t.tone}` },
              h('span', null, t.message),
              t.tone === 'danger'
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-xs is-ghost fd-no-shrink',
                      'aria-label': '关闭提示',
                      'data-testid': `dismiss-toast-${t.id}`,
                      onClick: () => actions.dismissToast(t.id),
                    },
                    h(Icon, { name: 'x', size: 'sm' }),
                  )
                : null,
            ),
          ),
        )
      : null,
  )
}
