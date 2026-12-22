/**
 * packages/flowdeck/src/panel/App.ts
 *
 * Root FlowDeck narrow-sidebar shell (`FlowDeckApp`) + action controller (`createPanelActions`)
 * binding all UI events cleanly to the 6-slice store and `FlowDeckRpcClient`.
 */
import { h, type VNode } from './ui-runtime.ts'
import {
  previewContextFromState,
  type EnvSectionId,
  type FlowDeckPanelState,
  type FlowDeckStore,
  type PopoverId,
  type PrimaryTabId,
  type WorkRouteFilterId,
} from './store.ts'
import type { FlowDeckPanelActions } from './actions.ts'
import type { FlowDeckRpcClient } from './rpc/client.ts'
import {
  computeStatusBarSummary,
  getAgentDescriptors,
  getEffectiveSmartRouting,
  precomputeMapOrchestration,
  resolveSingleTicketDispatch,
  TRACK_META,
} from './domain/routing-preview.ts'
import { TopBar } from './components/TopBar.ts'
import { PrimaryTabs } from './components/PrimaryTabs.ts'
import { Popovers } from './components/Popovers.ts'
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
  OrchestrationLaunchResult,
  OrchestrationSnapshotData,
  OrchestrationWorkerReadResult,
  RosterSearchResult,
  RoutingAutoRecommendResult,
  RoutingHealthResult,
  TrackId,
  WorkspaceIsolation,
} from '../../../../plugins/flowdeck/src/orca-types.ts'
import type {
  SkillsReadDocData,
  SnapshotReadData,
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
    if (typeof setTimeout === 'function') {
      const t = setTimeout(() => store.removeToast(id), 3200)
      if (typeof t === 'object' && t && 'unref' in t && typeof (t as { unref?: () => void }).unref === 'function') {
        ;(t as { unref: () => void }).unref()
      }
    }
  }

  const persistConfigPatch = (patch: Record<string, unknown>): void => {
    if (!rpc?.isConnected) return
    void rpc.invoke('flowdeck.config.set', { patch }).catch(() => {})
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
    store.setSlice('board', { loading: true, error: null })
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
        store.setSlice('board', { loading: false })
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

  const actions: FlowDeckPanelActions = {
    switchTab(tab: PrimaryTabId) {
      store.setSlice('ui', { activeTab: tab, subview: null, popover: null })
      const st = store.getState()
      if (tab === 'map-v2') {
        if (rpc?.isConnected && st.map.containers.length > 0 && st.map.tickets.length === 0 && !st.map.loading) {
          loadSelectedMapDetail()
        }
      } else if (tab === 'workroute' && rpc?.isConnected && st.workspace.path) {
        void rpc.invoke<OrchestrationSnapshotData>('flowdeck.orchestration.snapshot', { cwd: st.workspace.path })
          .then((snap) => { if (snap) store.applyOrchestrationSnapshot(snap) })
          .catch(() => {})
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
        store.setSlice('ui', { subview: null, popover: null })
        return
      }
      const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset)
      const hasCd = st.routing.cooldowns.some((c) => c.expiresAt === null || c.expiresAt > st.ui.now)
      store.setSlice('ui', {
        popover: null,
        subview: { kind: 'env-settings', section: smart && hasCd ? 'routing' : 'env' },
      })
    },

    openEnvSection(section: EnvSectionId) {
      const st = store.getState()
      const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset)
      store.setSlice('ui', {
        popover: null,
        subview: { kind: 'env-settings', section: (!smart && section === 'routing') ? 'settings' : section },
      })
    },

    closeSubview() {
      store.setSlice('ui', { subview: null })
    },

    openNewDemand() {
      store.setSlice('ui', { popover: null, subview: { kind: 'new-demand' } })
    },

    openConfirmDispatch(ticketKey: string) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        popover: null,
        confirmDraft: {
          ticketKey,
          hopIndex: null,
          agentOverride: '',
          surface: 'auto',
          isolation: 'current',
          roleKey: '',
          leanCodingLevel: '',
        },
        subview: { kind: 'confirm-dispatch', ticketKey },
      }))
    },

    openMapOrchestration() {
      store.setSlice('ui', { popover: null, subview: { kind: 'map-orchestration' } })
    },

    openStatusTarget(target) {
      store.setSlice('ui', { popover: null })
      if (target === 'workroute#gates') {
        store.setSlice('ui', { subview: null, activeTab: 'workroute' })
        store.setSlice('workroute', { filter: 'attention' })
      } else if (target === 'workroute#active') {
        store.setSlice('ui', { subview: null, activeTab: 'workroute' })
        store.setSlice('workroute', { filter: 'all' })
      } else if (target === 'routing#cooldowns') {
        actions.openEnvSection('routing')
      } else {
        store.setSlice('ui', { subview: null, activeTab: 'board' })
      }
    },

    toggleWorkspacePin() {
      const pinned = !store.getState().workspace.pinned
      store.setSlice('workspace', { pinned })
      store.setSlice('ui', { popover: null })
      pushAutoToast(pinned ? '已固定当前工作区' : '已恢复跟随 Orca 宿主')
    },

    selectWorkspace(cwd: string) {
      const ws = store.getState().workspace.workspaces.find((w) => w.path === cwd)
      store.setSlice('workspace', {
        path: cwd,
        name: ws?.name || cwd.split('/').filter(Boolean).pop() || cwd,
        pinned: true,
      })
      store.setSlice('ui', { popover: null })
      syncBoardSnapshotFromWorker(cwd, { backgroundRefresh: true })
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
      syncBoardSnapshotFromWorker(cwd, { refreshFirst: true, notify: true })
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
      const nextVal = value === 'inherit' ? undefined : (value === 'true')
      store.setSlice('workspace', (prev) => ({
        ...prev,
        preset: { ...prev.preset, smartRouting: nextVal },
      }))
      if (rpc?.isConnected) {
        void rpc.request('flowdeck.prefs.set', {
          key: `flowdeck:ws:${store.getState().workspace.name}`,
          value: { ...store.getState().workspace.preset, smartRouting: nextVal },
        }).catch(() => {})
      }
    },

    updateWorkspaceAgent(agent: string) {
      store.setSlice('workspace', (prev) => ({
        ...prev,
        preset: { ...prev.preset, agent },
      }))
    },

    updateWorkspaceLeanCoding(value) {
      const nextVal = value === 'inherit' ? undefined : (value === 'true')
      store.setSlice('workspace', (prev) => ({
        ...prev,
        preset: { ...prev.preset, leanCoding: nextVal },
      }))
      recomputeLocalLeanRulesDrift()
      if (rpc?.isConnected) {
        void rpc.request('flowdeck.prefs.set', {
          key: `flowdeck:ws:${store.getState().workspace.name}`,
          value: JSON.stringify({ ...store.getState().workspace.preset, leanCoding: nextVal }),
        }).catch(() => {})
        syncLeanStatusFromWorker()
      }
    },

    updateWorkspaceLeanCodingLevel(value) {
      const nextVal: LeanCodingLevel | undefined = value === 'inherit' ? undefined : value
      store.setSlice('workspace', (prev) => ({
        ...prev,
        preset: { ...prev.preset, leanCodingLevel: nextVal },
      }))
      recomputeLocalLeanRulesDrift()
      if (rpc?.isConnected) {
        void rpc.request('flowdeck.prefs.set', {
          key: `flowdeck:ws:${store.getState().workspace.name}`,
          value: JSON.stringify({ ...store.getState().workspace.preset, leanCodingLevel: nextVal }),
        }).catch(() => {})
        syncLeanStatusFromWorker()
      }
    },

    setBoardQuery(query: string) {
      store.setSlice('board', { query })
    },

    setBoardStateFilter(filter) {
      store.setSlice('board', { stateFilter: filter })
    },

    quickDispatch(ticketKey: string) {
      const st = store.getState()
      const ticket = findTicketByKey(ticketKey)
      if (!ticket) return
      const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket)
      if (plan.decision === 'degraded_all_cooled') {
        store.setSlice('ui', {
          dispatchBanner: {
            tone: 'danger',
            kind: 'all_cooled',
            title: '全部备用跳均在冷却 · 严禁自动盲派',
            detail: `#${ticketKey} 的 4 跳候选全部处于冷却，请手动恢复冷却或在确认派发中选择其他 Agent。`,
          },
        })
        return
      }

      if (rpc?.isConnected) {
        void rpc.invoke<DemandDispatchResult>('flowdeck.demand.dispatch', {
          cwd: st.workspace.path,
          objective: ticket.title,
          tickets: [{ ticketKey: ticket.key, title: ticket.title, body: ticket.body, labels: [...(ticket.labels || [])] }],
          autoFocus: true,
        }).then((res) => {
          if (res?.uncertain || res?.status === 'uncertain_halted') {
            store.setSlice('ui', {
              dispatchBanner: {
                tone: 'danger',
                kind: 'uncertain',
                title: 'uncertain 硬停 · 禁止自动切备用且禁止写入冷却',
                detail: res.message || '收到 outcome_unknown，请先核查活跃会话再决定是否重试。',
              },
            })
          }
        }).catch(() => {})
      }

      store.batch(() => {
        store.setSlice('workroute', (prev) => ({
          ...prev,
          tickets: [
            {
              key: ticket.key,
              title: ticket.title,
              state: 'working',
              live: true,
              agent: plan.selectedAgent,
              surface: plan.surface === 'terminal' ? 'Terminal' : 'Chat',
              branch: plan.isolation === 'new-child' ? `ticket-${ticket.key}-auto` : 'current',
              pr: null,
              updated: '刚刚',
            },
            ...prev.tickets.filter((w) => w.key !== ticket.key),
          ],
        }))
        store.setSlice('routing', (prev) => {
          const cur = prev.concurrency[plan.selectedAgent]
          if (!cur) return prev
          return {
            ...prev,
            concurrency: {
              ...prev.concurrency,
              [plan.selectedAgent]: { ...cur, working: cur.working + 1 },
            },
          }
        })
        if (plan.hopIndex > 0 && plan.chain) {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'warning',
              kind: 'failover',
              title: `已自动切换备用：${plan.chain.hops[0]!.agent} → ${plan.selectedAgent} (备${plan.hopIndex})`,
              detail: `#${ticketKey} 派发原因：${plan.reason}${plan.autoEscalateWT ? `；检测到 #${plan.collisionTicket} 运行中，已自动升格 Ticket Worktree。` : ''}`,
            },
          })
          pushAutoToast(`FlowDeck · 已切换备用路由 (${plan.selectedAgent})`, 'warning')
        } else {
          store.setSlice('ui', {
            dispatchBanner: {
              tone: 'success',
              kind: 'dispatched',
              title: `已派发 #${ticketKey} → ${plan.selectedAgent}`,
              detail: `${plan.smart && plan.roleMatch && plan.trackInfo ? `角色 ${plan.roleMatch.role.name} · 轨道 ${TRACK_META[plan.trackInfo.track].short}` : '纯净单 Agent'}${plan.autoEscalateWT ? ' · 已自动升格 Ticket Worktree 避撞' : ''}`,
            },
          })
          pushAutoToast(`已派发 #${ticketKey} 至 ${plan.selectedAgent}`, 'success')
        }
      })
    },

    setDemandField(field, value) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        demandForm: { ...prev.demandForm, [field]: value },
      }))
    },

    submitDemand() {
      const st = store.getState()
      const form = st.ui.demandForm
      const title = form.title.trim() || '新建自动化需求'
      const newKey = String(115 + st.board.tickets.length)
      const newTicket = {
        key: newKey,
        title,
        body: form.body,
        labels: [] as string[],
        wave: 1,
        writeTargets: [] as string[],
        readOnly: false,
      }
      const plan = resolveSingleTicketDispatch(previewContextFromState(st), newTicket, {
        track: form.trackOverride || undefined,
        roleKey: form.roleOverride || undefined,
        isolation: form.isolationOverride || undefined,
      })
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.demand.dispatch', {
          cwd: st.workspace.path,
          objective: title,
          tickets: [{
            ticketKey: newKey,
            title,
            body: form.body,
            track: form.trackOverride || undefined,
            roleKey: form.roleOverride || undefined,
          }],
        }).catch(() => {})
      }
      store.batch(() => {
        store.setSlice('board', (prev) => ({ ...prev, tickets: [newTicket, ...prev.tickets] }))
        store.setSlice('workroute', (prev) => ({
          ...prev,
          tickets: [
            {
              key: newKey,
              title,
              state: 'working',
              live: true,
              agent: plan.selectedAgent,
              surface: 'Chat',
              branch: plan.isolation === 'new-child' ? `ticket-${newKey}-demand` : 'current',
              pr: null,
              updated: '刚刚',
            },
            ...prev.tickets,
          ],
        }))
        store.setSlice('ui', {
          subview: null,
          activeTab: 'board',
          dispatchBanner: {
            tone: plan.hopIndex > 0 ? 'warning' : 'success',
            kind: plan.hopIndex > 0 ? 'failover' : 'dispatched',
            title: plan.hopIndex > 0
              ? `需求 #${newKey} 已自动切备用 → ${plan.selectedAgent}`
              : `需求 #${newKey} 已自动分配 → ${plan.selectedAgent}`,
            detail: `${plan.smart && plan.trackInfo && plan.roleMatch ? `轨道 ${TRACK_META[plan.trackInfo.track].label} · 角色 ${plan.roleMatch.role.name}` : '纯净直跑'}${plan.autoEscalateWT ? ' · 已自动升格独立 Ticket Worktree' : ''}`,
          },
        })
      })
      pushAutoToast(`需求 #${newKey} 已自动分配给 ${plan.selectedAgent}`, plan.hopIndex > 0 ? 'warning' : 'success')
    },

    pickConfirmHop(hopIndex: number) {
      store.setSlice('ui', (prev) => ({
        ...prev,
        confirmDraft: { ...prev.confirmDraft, hopIndex },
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
      const draft = st.ui.confirmDraft
      const ticket = findTicketByKey(draft.ticketKey) || st.board.tickets[0] || st.map.tickets[0]
      if (!ticket) return
      const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket, {
        hopIndex: draft.hopIndex !== null ? draft.hopIndex : undefined,
        surface: draft.surface !== 'auto' ? draft.surface : undefined,
        isolation: draft.isolation,
        roleKey: draft.roleKey || undefined,
      })
      const effectiveLean = getEffectiveLeanCoding(st.routing.config, st.workspace.preset)
      const resolvedLean = effectiveLean
        ? resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset, draft.leanCodingLevel || null)
        : null
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.deliver.send', {
          cwd: st.workspace.path,
          ticketKey: ticket.key,
          text: ticket.title,
          agent: plan.selectedAgent,
          model: plan.selectedModel,
          surface: plan.surface,
          roleKey: draft.roleKey || plan.roleMatch?.role.roleKey,
          ...(effectiveLean && draft.leanCodingLevel ? { leanCodingLevel: draft.leanCodingLevel } : {}),
          bypassAutoFailover: true,
          strategy: plan.isolation === 'new-child' ? 'ticket-worktree' : 'confirm',
        }).catch(() => {})
      }
      store.setSlice('ui', {
        subview: null,
        activeTab: 'board',
        dispatchBanner: {
          tone: 'info',
          kind: 'manual',
          title: `已按手动确认派发 #${ticket.key} → ${plan.selectedAgent}`,
          detail: `bypassAutoFailover: true · ${plan.isolation === 'new-child' ? '独立 Ticket Worktree' : '当前工作区'} · ${plan.surface}${resolvedLean ? ` · leanLevel=${resolvedLean.level}` : ''}`,
        },
      })
      pushAutoToast(`已手动派发 #${ticket.key} (${plan.selectedAgent})`, 'success')
    },

    dismissDispatchBanner() {
      store.setSlice('ui', { dispatchBanner: null })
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
      const known = findTicketByKey(ticketKey)
      const container = st.map.containers.find((c) => c.key === ticketKey) || null
      const tab = sourceTab || (st.ui.activeTab === 'board' ? 'board' : 'map-v2')
      const initBlockers = (known?.deps || []).map((depKey) => {
        const depKnown = findTicketByKey(depKey)
        return { key: depKey, title: depKnown?.title, state: depKnown?.state }
      })
      store.setSlice('ui', {
        popover: null,
        subview: { kind: 'ticket-detail', ticketKey },
        ticketDetail: {
          ticketKey,
          title: known?.title || container?.title || `#${ticketKey}`,
          state: (known?.state || container?.state) === 'closed' ? 'closed' : 'open',
          body: known?.body || '',
          url: known?.url || container?.url,
          labels: known?.labels || container?.labels || [],
          blockedBy: initBlockers,
          commentsCount: 0,
          loading: Boolean(rpc?.isConnected),
          error: null,
          sourceTab: tab,
        },
      })
      const cwd = st.workspace.path
      if (rpc?.isConnected && cwd) {
        const seq = ++ticketDetailReqSeq
        void rpc.request<TicketsDetailData>('flowdeck.tickets.detail', { cwd, key: ticketKey })
          .then((res) => {
            if (seq !== ticketDetailReqSeq) return
            if (res?.ok && res.data) {
              store.applyTicketDetail(res.data)
            } else if (res && !res.ok) {
              store.applyTicketDetailError(res.error.message)
            }
          })
          .catch(() => {
            if (seq === ticketDetailReqSeq) {
              store.applyTicketDetailError('读取工单详情失败，请稍后重试')
            }
          })
      }
    },

    setMapTicketAgent(ticketKey: string, agent: string) {
      store.setSlice('map', (prev) => {
        const next = { ...prev.overrides }
        if (!agent) delete next[ticketKey]
        else next[ticketKey] = { ...(next[ticketKey] || {}), agent }
        return { ...prev, overrides: next }
      })
    },

    launchMapCoordinator() {
      const st = store.getState()
      const mapTickets = st.map.containers.length > 0
        ? st.map.tickets
        : (st.map.tickets.length > 0 ? st.map.tickets : st.board.tickets)
      const openMapTickets = mapTickets.filter((t) => t.state !== 'closed')
      const targetTickets = openMapTickets.length > 0 ? openMapTickets : mapTickets
      if (targetTickets.length === 0) {
        pushAutoToast('当前地图没有可编排的工单', 'warning')
        return
      }
      const preview = precomputeMapOrchestration(previewContextFromState(st), targetTickets, st.map.overrides)

      if (rpc?.isConnected) {
        if (st.ui.busyAction === 'launch-coordinator') return
        const cwd = st.workspace.path
        if (!cwd) {
          pushAutoToast('当前未选中本地工作区，无法启动编排领队', 'warning')
          return
        }
        store.setSlice('ui', { busyAction: 'launch-coordinator' })
        pushAutoToast(`正在启动编排领队（${targetTickets.length} 张工单）…`, 'info')
        const targetKeySet = new Set(targetTickets.map((t) => t.key))
        const payload = {
          cwd,
          objective: st.map.mapTitle || `Map #${st.map.mapKey}`,
          tickets: targetTickets.map((t) => {
            const overrideAgent = st.map.overrides[t.key]?.agent
            return {
              ticketKey: t.key,
              title: t.title,
              deps: (t.deps || []).filter((dep) => targetKeySet.has(dep)),
              ...(overrideAgent ? { agent: overrideAgent } : {}),
            }
          }),
        }
        void rpc.invoke<OrchestrationLaunchResult>('flowdeck.orchestration.launch', payload)
          .then(async (res) => {
            store.setSlice('ui', { busyAction: null })
            if (!res || !res.ok) {
              const reason = res?.message || '启动编排领队失败，请查看 FlowDeck 日志'
              const bannerKind = res?.uncertain || res?.status === 'uncertain_halted'
                ? 'uncertain'
                : (res?.requiresConfirmation || res?.status === 'requires_confirmation' ? 'all_cooled' : 'info')
              store.setSlice('ui', {
                dispatchBanner: {
                  tone: 'danger',
                  kind: bannerKind,
                  title: '启动编排领队失败',
                  detail: reason,
                },
              })
              pushAutoToast(`启动编排领队失败：${reason}`, 'danger')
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
                kind: 'info',
                title: '启动编排领队失败',
                detail: msg,
              },
            })
            pushAutoToast(`启动编排领队失败：${msg}`, 'danger')
          })
        return
      }

      store.batch(() => {
        store.setSlice('workroute', (prev) => ({
          ...prev,
          runs: [
            {
              id: `run_${st.map.mapKey || 'map'}_${String(st.ui.now).slice(-3)}`,
              title: `Map #${st.map.mapKey || '105'} 自动编排 (${preview.metrics.ticketCount} 票)`,
              status: 'running',
              coordinator: preview.coordinator.switched
                ? `${preview.coordinator.hop.agent} (Q4=A 从 claude 切备用)`
                : preview.coordinator.hop.agent,
              wavesDone: `0/${preview.metrics.waveCount}`,
              activeWorkers: preview.waves[0]?.items.length || 1,
            },
            ...prev.runs,
          ],
        }))
        store.setSlice('ui', {
          subview: null,
          activeTab: 'workroute',
          dispatchBanner: preview.coordinator.switched
            ? {
                tone: 'warning',
                kind: 'failover',
                title: `编排领队已从 claude 切至 ${preview.coordinator.hop.agent} (Q4=A)`,
                detail: `0 路由 MCP 往返 · 省 ${preview.metrics.savedPct}% 领队上下文；原因：${preview.coordinator.reason}`,
              }
            : {
                tone: 'success',
                kind: 'dispatched',
                title: `已启动编排领队 (${preview.coordinator.hop.agent})`,
                detail: `已加载离线 coordinator-pack.md（${preview.metrics.waveCount} 波次 / ${preview.metrics.ticketCount} 张票 / 0 路由 MCP 往返）。`,
              },
        })
      })
      pushAutoToast('Coordinator Chat 已启动，进入运行态观测', preview.coordinator.switched ? 'warning' : 'success')
    },

    setWorkRouteFilter(filter: WorkRouteFilterId) {
      store.setSlice('workroute', { filter })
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
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.orchestration.steer', {
          runId,
          kind: 'gate_resolution',
          gateId,
          text: optionText,
        }).catch(() => {})
      }
      store.setSlice('workroute', (prev) => ({
        ...prev,
        gates: prev.gates.map((g) => (g.id === gateId ? { ...g, status: 'resolved' } : g)),
      }))
      pushAutoToast(`已裁决：${optionText}`, 'success')
    },

    focusTicketSession(ticketKey, terminalId, workspaceId) {
      if (rpc?.isConnected && terminalId) {
        void rpc.invoke('flowdeck.workroute.focus', { terminalId, ticketKey, workspaceId }).catch(() => {})
      }
      pushAutoToast(`已定位 #${ticketKey} 会话`, 'info')
    },

    resumeTicketSession(ticketKey, workspaceId) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.workroute.resume', {
          ticketKey,
          cwd: store.getState().workspace.path,
          workspaceId,
        }).catch(() => {})
      }
      pushAutoToast(`已触发 #${ticketKey} 会话恢复`, 'success')
    },

    openPrChecks(workspaceId) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.desktop.openChecks', {
          cwd: store.getState().workspace.path,
          workspaceId,
        }).catch(() => {})
      }
      pushAutoToast('已打开 Orca PR Checks 面板', 'info')
    },

    readOrchestrationWorker(dispatchId) {
      if (rpc?.isConnected) {
        void rpc.invoke<OrchestrationWorkerReadResult>('flowdeck.orchestration.workerRead', {
          dispatchId,
          limit: 6,
        }).then((res) => {
          if (res?.ok) store.setSlice('workroute', { workerReadPreview: res })
        }).catch(() => {})
      }
    },

    stopOrchestrationWorker(dispatchId) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.orchestration.workerStop', { dispatchId }).catch(() => {})
      }
      pushAutoToast(`已请求安全停机 ${dispatchId}`, 'warning')
    },

    releaseOrchestrationWorker(dispatchId) {
      if (rpc?.isConnected) {
        void rpc.invoke('flowdeck.orchestration.workerRelease', { dispatchId }).catch(() => {})
      }
      pushAutoToast(`已释放 Worker ${dispatchId}`, 'info')
    },

    closeWorkerPreview() {
      store.setSlice('workroute', { workerReadPreview: null })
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

  const subview = state.ui.subview
  let body: VNode[]
  if (subview?.kind === 'env-settings') {
    body = [h(EnvSettingsView, { key: 'env-settings', state, actions })]
  } else if (subview?.kind === 'new-demand') {
    body = [h(NewDemandView, { key: 'new-demand', state, actions })]
  } else if (subview?.kind === 'confirm-dispatch') {
    body = [h(ConfirmDispatchView, { key: 'confirm-dispatch', state, actions })]
  } else if (subview?.kind === 'map-orchestration') {
    body = [h(MapOrchestrationView, { key: 'map-orchestration', state, actions })]
  } else if (subview?.kind === 'ticket-detail') {
    body = [h(TicketDetailView, { key: 'ticket-detail', state, actions })]
  } else {
    const mainView = state.ui.activeTab === 'board'
      ? h(BoardView, { key: 'board', state, actions })
      : (state.ui.activeTab === 'map-v2'
        ? h(MapView, { key: 'map', state, actions })
        : h(WorkRouteView, { key: 'workroute', state, summary, actions }))
    body = [
      h(PrimaryTabs, { key: 'tabs', state, summary, actions }),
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
            h('div', { key: t.id, className: `fd-toast is-${t.tone}` }, h('span', null, t.message)),
          ),
        )
      : null,
  )
}
