/**
 * Reactive panel state store & Worker RPC controller for Team Agent Router v0.4.0.
 *
 * Aligns 1:1 with the Worker internal RPC contract in `src/worker.ts` & `src/protocol.ts`:
 * - `router.bootstrap` (with one-shot 15s `pendingNavigationIntent` consumption)
 * - `router.intent.ack` (300ms liveness ACK on live `router.navigate`)
 * - `router.roster.*` (`search`, `detail`, `manage`, `reload`)
 * - `router.routing.*` (`get`, `set`, `probe`, `autoRecommend`)
 * - `router.quickDispatch`, `router.focusSession`
 * - `router.skillopt`, `router.skilloptHarvest`, `router.skilloptApply`
 * - `router.skillsSync`, `router.rulesOptIn`
 * - `router.statusRefresh`, `router.dismissMigrationNotice`
 */

import type {
  DivisionSummary,
  FidelityAdjustment,
  MemberRouteOverride,
  MemberSummary,
  NavigationIntent,
  OrcaAgentCatalog,
  RouterConfigData,
  RouterStatusSnapshot,
  SkillOptAttentionSnapshot,
  SkillOptDriftItem,
  SkillOptHarvestReport,
  SkillOptProposalDetail,
  SkillOptProposalSummary,
  TrackKey,
  WorkspaceIsolation,
} from '../protocol'
import {
  isPanelVisibleForNavigation,
  isValidNavigationIntent,
  normalizeSkillOptFilter,
  normalizeTarView,
  type Disposable,
  type SkillOptFilterId,
  type TarRpcClient,
  type TarViewId,
  type ThemeMode,
} from './bridge'

export interface PanelNotice {
  readonly level: 'info' | 'success' | 'warning' | 'error'
  readonly text: string
  readonly detail?: string
  readonly copyText?: string
  readonly copyLabel?: string
}

export interface ConfirmDispatchDraft {
  readonly open: boolean
  readonly roleKey: string
  readonly roleName: string
  readonly taskTitle: string
  readonly taskDescription: string
  readonly track: TrackKey
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly surface: 'auto' | 'chat' | 'terminal'
  readonly workspaceIsolation: WorkspaceIsolation
  readonly submitting: boolean
  readonly error: string | null
  readonly fidelityAdjustments: FidelityAdjustment[]
}

export interface ForceRollbackPrompt {
  readonly runId: string
  readonly proposalId: string
  readonly targetPath: string
  readonly expectedSha256?: string
  readonly actualSha256?: string | null
  readonly diff: string
  readonly reason: string
}

export interface RoutingOverrideDraft {
  readonly memberKey: string
  readonly track: TrackKey | ''
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly worktreeMode: WorkspaceIsolation | ''
}

export interface SkillProjectionAgentStatus {
  readonly agentId: string
  readonly groupKey?: string
  readonly strategy: string
  readonly targetDir?: string
  readonly status: string
  readonly configHint?: string
  readonly configSnippet?: string
}

export interface SkillProjectionItem {
  readonly name: string
  readonly ownership: string
  readonly evolved: boolean
  readonly canonicalStatus: string
  readonly treeSha256?: string | null
  readonly agents: SkillProjectionAgentStatus[]
}

export interface SkillProjectionSnapshotData {
  readonly canonicalRoot?: string
  readonly installedAgents?: string[]
  readonly bundledSkills?: SkillProjectionItem[]
  readonly managedSkills?: SkillProjectionItem[]
  readonly retiredSkills?: Array<{ name: string; status: string; path?: string; agentId?: string }>
  readonly agentSummaries?: Array<{
    agentId: string
    groupKey?: string
    strategy: string
    targetDir?: string
    dirExists?: boolean
    shadowedPaths?: string[]
    shadowedSkills?: string[]
    configHint?: string
    configSnippet?: string
  }>
  readonly dshShadowedPaths?: string[]
  readonly dshShadowedSkills?: string[]
  readonly hermesConfig?: { targetDir?: string; configHint?: string; configSnippet?: string } | null
  readonly readyCount?: number
  readonly totalBundledCount?: number
  readonly issueCount?: number
  readonly status?: string
}

export interface RulesOptInStateData {
  readonly ok?: boolean
  readonly remoteReadOnly?: boolean
  readonly state?: string
  readonly hostId?: string | null
  readonly filePath?: string | null
  readonly workspacePath?: string
  readonly version?: number | null
  readonly errorCode?: string
  readonly error?: string
  readonly snippet?: string
}

export interface TarPanelState {
  readonly theme: ThemeMode
  readonly activeView: TarViewId
  readonly skillOptFilter: SkillOptFilterId
  readonly loading: boolean
  readonly refreshing: boolean
  readonly bootstrapError: string | null
  readonly notice: PanelNotice | null

  // Snapshot data
  readonly status: RouterStatusSnapshot | null
  readonly config: RouterConfigData | null
  readonly agentCatalog: OrcaAgentCatalog | null
  readonly divisions: DivisionSummary[]
  readonly members: MemberSummary[]
  readonly totalCatalogMembers: number
  readonly proposals: SkillOptProposalSummary[]
  readonly selectedProposalId: string
  readonly activeProposalDetail: SkillOptProposalDetail | null
  readonly proposalDetailLoading: boolean
  readonly proposalDetailError: string | null
  readonly attentionSnapshot: SkillOptAttentionSnapshot | null
  readonly skillProjection: SkillProjectionSnapshotData | null
  readonly rulesOptIn: RulesOptInStateData | null
  readonly lastHarvestReport: SkillOptHarvestReport | null
  readonly drifts: SkillOptDriftItem[]

  // Roster UI state
  readonly rosterQuery: string
  readonly rosterLayerFilter: 'all' | 'L0' | 'L1' | 'L2' | 'L3'
  readonly rosterDivisionFilter: string
  readonly rosterSearching: boolean
  readonly rosterError: string | null
  readonly selectedRoleKey: string
  readonly personaMarkdown: string | null
  readonly personaLoading: boolean
  readonly personaError: string | null
  readonly quickTaskInput: string
  readonly quickDispatching: boolean
  readonly confirmDrawer: ConfirmDispatchDraft
  readonly sourceImportOpen: boolean
  readonly sourceImportPath: string
  readonly sourceImportMode: 'link' | 'snapshot'
  readonly sourceImportNamespace: string
  readonly sourceImportLabel: string
  readonly sourceBusy: boolean

  // Routing UI state
  readonly routingTracksDraft: RouterConfigData['routing']['tracks'] | null
  readonly divisionDraftName: string
  readonly divisionDraftTrack: TrackKey
  readonly overrideDraft: RoutingOverrideDraft
  readonly routingBusy: boolean

  // SkillOpt UI state
  readonly skillOptBusy: boolean
  readonly forceRollback: ForceRollbackPrompt | null
  readonly unmanagedAdoptHintSkill: string | null

  // Skills UI state
  readonly skillsBusy: boolean
  readonly confirmOverwriteConflicts: boolean
  readonly adoptSkillInput: string
  readonly rulesBusy: boolean

  // Status UI state
  readonly statusBusy: boolean
  readonly lastFocusHint: string | null
}

function defaultConfirmDrawer(): ConfirmDispatchDraft {
  return {
    open: false,
    roleKey: '',
    roleName: '',
    taskTitle: '',
    taskDescription: '',
    track: 'balanced',
    agent: 'claude',
    model: 'auto',
    effort: 'auto',
    surface: 'auto',
    workspaceIsolation: 'current',
    submitting: false,
    error: null,
    fidelityAdjustments: [],
  }
}

export function createInitialState(initialTheme: ThemeMode = 'light'): TarPanelState {
  return {
    theme: initialTheme,
    activeView: 'roster',
    skillOptFilter: 'all',
    loading: true,
    refreshing: false,
    bootstrapError: null,
    notice: null,

    status: null,
    config: null,
    agentCatalog: null,
    divisions: [],
    members: [],
    totalCatalogMembers: 0,
    proposals: [],
    selectedProposalId: '',
    activeProposalDetail: null,
    proposalDetailLoading: false,
    proposalDetailError: null,
    attentionSnapshot: null,
    skillProjection: null,
    rulesOptIn: null,
    lastHarvestReport: null,
    drifts: [],

    rosterQuery: '',
    rosterLayerFilter: 'all',
    rosterDivisionFilter: 'all',
    rosterSearching: false,
    rosterError: null,
    selectedRoleKey: '',
    personaMarkdown: null,
    personaLoading: false,
    personaError: null,
    quickTaskInput: '',
    quickDispatching: false,
    confirmDrawer: defaultConfirmDrawer(),
    sourceImportOpen: false,
    sourceImportPath: '',
    sourceImportMode: 'link',
    sourceImportNamespace: '',
    sourceImportLabel: '',
    sourceBusy: false,

    routingTracksDraft: null,
    divisionDraftName: '',
    divisionDraftTrack: 'balanced',
    overrideDraft: {
      memberKey: '',
      track: '',
      agent: '',
      model: '',
      effort: '',
      worktreeMode: '',
    },
    routingBusy: false,

    skillOptBusy: false,
    forceRollback: null,
    unmanagedAdoptHintSkill: null,

    skillsBusy: false,
    confirmOverwriteConflicts: false,
    adoptSkillInput: '',
    rulesBusy: false,

    statusBusy: false,
    lastFocusHint: null,
  }
}

export function isLocalWorkspace(status: RouterStatusSnapshot | null): boolean {
  const hostKind = status?.environmentCapability?.hostKind
  if (hostKind) return hostKind === 'local'
  const hostId = status?.focusedWorkspace?.hostId
  return !hostId || hostId === 'local'
}

export function isQuickDispatchAllowed(status: RouterStatusSnapshot | null): boolean {
  if (!status) return false
  if (status.environmentCapability) {
    return status.environmentCapability.quickDispatchAllowed && status.environmentCapability.hostKind === 'local'
  }
  return isLocalWorkspace(status)
}

export function inferMemberLayer(member: MemberSummary): 'L0' | 'L1' | 'L2' | 'L3' {
  const raw = String(member.layer || member.origin || 'builtin').toLowerCase()
  if (raw === 'l3' || raw === 'workspace-override') return 'L3'
  if (raw === 'l2' || raw === 'override' || raw === 'global-override') return 'L2'
  if (raw === 'l0' || raw === 'builtin') return 'L0'
  return 'L1'
}

function errorMessageOf(err: unknown): string {
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim()
    if (msg) return msg
  }
  return String(err || '未知错误')
}

export interface TarPanelController {
  getState(): TarPanelState
  subscribe(listener: () => void): () => void
  setState(patch: Partial<TarPanelState> | ((prev: TarPanelState) => Partial<TarPanelState>)): void
  setTheme(mode: ThemeMode): void
  setView(view: TarViewId, filter?: SkillOptFilterId): void
  dismissNotice(): void
  copyText(text: string, label?: string): Promise<void>

  // Lifecycle & Navigation
  bootstrap(opts?: { forceReload?: boolean; forceProbe?: boolean }): Promise<void>
  attachHostEvents(options?: {
    isVisible?: () => boolean
    refreshCoalesceMs?: number
  }): Disposable
  handleNavigationIntent(intent: NavigationIntent, options?: { isVisible?: () => boolean }): Promise<boolean>

  // Roster actions
  searchRoster(query?: string, division?: string, forceReload?: boolean): Promise<void>
  selectRole(agentKey: string): Promise<void>
  openConfirmDrawer(member?: MemberSummary | null): void
  closeConfirmDrawer(): void
  updateConfirmDrawer(patch: Partial<ConfirmDispatchDraft>): void
  runQuickDispatch(member: MemberSummary, taskDescription?: string): Promise<void>
  submitConfirmDispatch(): Promise<void>
  importPromptSource(): Promise<void>
  togglePromptSource(sourceId: string, enabled: boolean): Promise<void>
  removePromptSource(sourceId: string): Promise<void>
  reloadRoster(): Promise<void>

  // Routing actions
  probeAgents(): Promise<void>
  autoRecommendTracks(): Promise<void>
  updateTrackDraft(track: TrackKey, patch: Partial<RouterConfigData['routing']['tracks'][TrackKey]>): void
  saveTracks(): Promise<void>
  saveDivisionOverride(): Promise<void>
  removeDivisionOverride(division: string): Promise<void>
  prefillRoleOverride(memberKey: string, suggestion?: { track?: TrackKey; agent?: string | null; model?: string | null }): void
  saveRoleOverride(): Promise<void>
  removeRoleOverride(memberKey: string): Promise<void>

  // SkillOpt actions
  runSkillOptHarvest(): Promise<void>
  selectProposal(proposalId: string, runId?: string): Promise<void>
  adoptProposal(proposalId: string, runId?: string, scope?: string): Promise<void>
  rejectProposal(proposalId: string, runId?: string): Promise<void>
  rollbackProposal(proposalId: string, runId?: string, force?: boolean): Promise<void>
  cancelForceRollback(): void
  checkDrift(): Promise<void>
  launchSkillOptReview(targetKey?: string): Promise<void>
  dismissMigrationNotice(): Promise<void>

  // Skills & AGENTS.md actions
  refreshSkills(): Promise<void>
  syncSkills(overwriteConflicts?: boolean): Promise<void>
  adoptSkillOwnership(skillName?: string): Promise<void>
  writeAgentsRules(): Promise<void>
  removeAgentsRules(): Promise<void>

  // Status actions
  refreshStatus(): Promise<void>
  focusSession(target: { terminalId?: string | null; workspaceId?: string | null }): Promise<void>
}

export function createTarPanelController(
  rpc: TarRpcClient,
  options: { initialTheme?: ThemeMode } = {},
): TarPanelController {
  let state = createInitialState(options.initialTheme ?? 'light')
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const fn of Array.from(listeners)) {
      try {
        fn()
      } catch {
        // Keep other listeners running
      }
    }
  }

  const setState: TarPanelController['setState'] = (patch) => {
    const resolved = typeof patch === 'function' ? patch(state) : patch
    state = { ...state, ...resolved }
    notify()
  }

  const setNotice = (notice: PanelNotice | null): void => {
    setState({ notice })
  }

  const applyBootstrapPayload = (res: Record<string, unknown>, consumeIntent: boolean): void => {
    const status = (res.status as RouterStatusSnapshot) || null
    const catalog = (res.catalog as {
      divisions?: DivisionSummary[]
      members?: MemberSummary[]
      totalCatalogMembers?: number
    }) || {}
    const config = (res.config as RouterConfigData) || null
    const agentCatalog = (res.agentCatalog as OrcaAgentCatalog) || status?.agentCatalog || null
    const proposals = Array.isArray(res.proposals) ? (res.proposals as SkillOptProposalSummary[]) : []
    const activeProposalDetail = (res.activeProposalDetail as SkillOptProposalDetail) || null
    const attentionSnapshot = (res.attentionSnapshot as SkillOptAttentionSnapshot)
      || status?.attentionSnapshot
      || null
    const skillProjection = (res.skillProjection as SkillProjectionSnapshotData)
      || (status?.skillProjection as unknown as SkillProjectionSnapshotData)
      || null
    const rulesOptIn = (res.rulesOptIn as RulesOptInStateData) || null
    const members = Array.isArray(catalog.members) ? catalog.members : []
    const nextSelectedRole = state.selectedRoleKey && members.some((m) => m.key === state.selectedRoleKey)
      ? state.selectedRoleKey
      : (members[0]?.key || '')
    const nextSelectedProposal = activeProposalDetail?.proposalId
      || (state.selectedProposalId && proposals.some((p) => p.proposalId === state.selectedProposalId)
        ? state.selectedProposalId
        : (proposals[0]?.proposalId || ''))

    let nextView = state.activeView
    let nextFilter = state.skillOptFilter
    if (consumeIntent && isValidNavigationIntent(res.pendingNavigationIntent)) {
      nextView = normalizeTarView(res.pendingNavigationIntent.view)
      if (nextView === 'skillopt' && res.pendingNavigationIntent.filter) {
        nextFilter = normalizeSkillOptFilter(res.pendingNavigationIntent.filter)
      }
    }

    const drifts = Array.isArray(status?.skilloptSummary?.drifts)
      ? status!.skilloptSummary.drifts!
      : state.drifts

    setState({
      loading: false,
      refreshing: false,
      bootstrapError: null,
      activeView: nextView,
      skillOptFilter: nextFilter,
      status,
      config,
      agentCatalog,
      divisions: Array.isArray(catalog.divisions) ? catalog.divisions : [],
      members,
      totalCatalogMembers: Number(catalog.totalCatalogMembers ?? members.length),
      proposals,
      selectedProposalId: nextSelectedProposal,
      activeProposalDetail,
      attentionSnapshot,
      skillProjection,
      rulesOptIn,
      drifts,
      selectedRoleKey: nextSelectedRole,
      routingTracksDraft: config?.routing?.tracks
        ? {
            deep: { ...config.routing.tracks.deep },
            balanced: { ...config.routing.tracks.balanced },
            execution: { ...config.routing.tracks.execution },
          }
        : state.routingTracksDraft,
    })
  }

  const controller: TarPanelController = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    setState,

    setTheme(mode) {
      if (state.theme !== mode) {
        setState({ theme: mode })
      }
    },

    setView(view, filter) {
      setState({
        activeView: view,
        ...(filter ? { skillOptFilter: filter } : {}),
      })
    },

    dismissNotice() {
      setNotice(null)
    },

    async copyText(text, label = '已复制到剪贴板') {
      const ok = await rpc.copyText(text)
      if (ok) {
        setNotice({ level: 'success', text: label })
      } else {
        setNotice({ level: 'warning', text: '无法访问剪贴板，请手动选中文本复制。', detail: text })
      }
    },

    async bootstrap(opts = {}) {
      const isInitial = state.status === null
      setState({
        loading: isInitial,
        refreshing: !isInitial,
        bootstrapError: null,
      })
      try {
        const res = await rpc.call<Record<string, unknown>>('router.bootstrap', {
          query: state.rosterQuery || undefined,
          division: state.rosterDivisionFilter !== 'all' ? state.rosterDivisionFilter : undefined,
          limit: 50,
          forceReload: Boolean(opts.forceReload),
          forceProbe: Boolean(opts.forceProbe),
          selectedProposalId: state.selectedProposalId || undefined,
        })
        if (res?.ok === false) {
          throw new Error(String(res.error || 'router.bootstrap 返回失败'))
        }
        applyBootstrapPayload(res, true)
      } catch (err) {
        const msg = errorMessageOf(err)
        setState({
          loading: false,
          refreshing: false,
          bootstrapError: state.status === null ? msg : null,
          notice: state.status !== null ? { level: 'error', text: `刷新失败：${msg}` } : null,
        })
      }
    },

    async handleNavigationIntent(intent, opts = {}) {
      if (!isValidNavigationIntent(intent)) return false
      const visible = opts.isVisible ? opts.isVisible() : isPanelVisibleForNavigation()
      if (!visible) return false

      const nextView = normalizeTarView(intent.view)
      const nextFilter = intent.filter ? normalizeSkillOptFilter(intent.filter) : undefined
      setState({
        activeView: nextView,
        ...(nextView === 'skillopt' && nextFilter ? { skillOptFilter: nextFilter } : {}),
      })
      // 300ms ACK liveness handshake with worker
      await rpc.call('router.intent.ack', { id: intent.id }).catch(() => {})
      return true
    },

    attachHostEvents(opts = {}) {
      const disposables: Disposable[] = []
      const coalesceMs = opts.refreshCoalesceMs ?? 300
      let refreshTimer: ReturnType<typeof setTimeout> | null = null

      disposables.push(
        rpc.subscribe('router.navigate', (payload) => {
          void controller.handleNavigationIntent(payload as NavigationIntent, {
            isVisible: opts.isVisible,
          })
        }),
      )

      disposables.push(
        rpc.subscribe('router.updated', () => {
          if (refreshTimer) clearTimeout(refreshTimer)
          refreshTimer = setTimeout(() => {
            refreshTimer = null
            void controller.bootstrap()
          }, coalesceMs)
        }),
      )

      disposables.push(
        rpc.subscribeTheme((mode) => {
          controller.setTheme(mode)
        }),
      )

      return {
        dispose() {
          if (refreshTimer) {
            clearTimeout(refreshTimer)
            refreshTimer = null
          }
          for (const d of disposables.splice(0).reverse()) {
            try {
              d.dispose()
            } catch {
              // Ignore dispose errors
            }
          }
        },
      }
    },

    // ── Roster ─────────────────────────────────────────────────────────────
    async searchRoster(query, division, forceReload = false) {
      const nextQuery = query !== undefined ? query : state.rosterQuery
      const nextDivision = division !== undefined ? division : state.rosterDivisionFilter
      setState({
        rosterQuery: nextQuery,
        rosterDivisionFilter: nextDivision,
        rosterSearching: true,
        rosterError: null,
      })
      try {
        const res = await rpc.call<{
          ok: boolean
          members?: MemberSummary[]
          divisions?: DivisionSummary[]
          totalCatalogMembers?: number
          error?: string
        }>('router.roster.search', {
          query: nextQuery.trim() || undefined,
          division: nextDivision !== 'all' ? nextDivision : undefined,
          limit: 50,
          forceReload,
        })
        if (res?.ok === false) throw new Error(res.error || '搜索角色失败')
        const members = Array.isArray(res.members) ? res.members : []
        const selectedRoleKey = members.some((m) => m.key === state.selectedRoleKey)
          ? state.selectedRoleKey
          : (members[0]?.key || '')
        setState({
          rosterSearching: false,
          members,
          divisions: Array.isArray(res.divisions) ? res.divisions : state.divisions,
          totalCatalogMembers: Number(res.totalCatalogMembers ?? state.totalCatalogMembers),
          selectedRoleKey,
        })
      } catch (err) {
        setState({
          rosterSearching: false,
          rosterError: errorMessageOf(err),
        })
      }
    },

    async selectRole(agentKey) {
      setState({
        selectedRoleKey: agentKey,
        personaLoading: true,
        personaError: null,
        personaMarkdown: null,
      })
      try {
        const res = await rpc.call<{
          ok: boolean
          personaMarkdown?: string
          error?: string
        }>('router.roster.detail', { agentKey })
        if (!res?.ok) throw new Error(res?.error || `无法加载角色 ${agentKey} 详情`)
        setState({
          personaLoading: false,
          personaMarkdown: res.personaMarkdown || '（该角色暂无额外 Markdown 提示词内容）',
        })
      } catch (err) {
        setState({
          personaLoading: false,
          personaError: errorMessageOf(err),
        })
      }
    },

    openConfirmDrawer(member) {
      const target = member || state.members.find((m) => m.key === state.selectedRoleKey) || state.members[0]
      if (!target) return
      const isDsh = target.recommendedAgent === 'dsh'
      const agentInfo = state.agentCatalog?.agents?.find((a) => a.id === target.recommendedAgent)
      const modelInfo = agentInfo?.models?.find((m) => m.id === target.recommendedModel || m.resolvedModel === target.recommendedModel)
      const isChatEffort = Boolean(modelInfo?.chatEfforts?.some((e) => e.value === target.recommendedEffort))

      setState({
        confirmDrawer: {
          open: true,
          roleKey: target.key,
          roleName: target.name,
          taskTitle: '',
          taskDescription: state.quickTaskInput,
          track: target.recommendedTrack || 'balanced',
          agent: target.recommendedAgent || 'claude',
          model: target.recommendedModel || 'auto',
          effort: target.recommendedEffort || 'auto',
          surface: (isDsh || isChatEffort) ? 'chat' : 'auto',
          workspaceIsolation: target.workspaceIsolation || target.worktreeMode || 'current',
          submitting: false,
          error: null,
          fidelityAdjustments: [],
        },
      })
    },

    closeConfirmDrawer() {
      setState({
        confirmDrawer: { ...state.confirmDrawer, open: false, error: null },
      })
    },

    updateConfirmDrawer(patch) {
      setState({
        confirmDrawer: { ...state.confirmDrawer, ...patch },
      })
    },

    async runQuickDispatch(member, taskDescriptionOverride) {
      if (!isQuickDispatchAllowed(state.status)) {
        setNotice({
          level: 'warning',
          text: '当前工作区为非本机环境（Q4=B），面板 Quick Dispatch 已禁用。请在本机 Coordinator 使用 /team-router 或 tar_plan_team。',
        })
        return
      }
      const desc = (taskDescriptionOverride ?? state.quickTaskInput).trim()
      if (!desc) {
        setNotice({ level: 'warning', text: '请先输入任务描述后再执行 Quick Dispatch。' })
        return
      }
      setState({ quickDispatching: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          error?: string
          code?: string
          uncertain?: boolean
          fidelityAdjustments?: FidelityAdjustment[]
          dispatch?: { focusHint?: string | null; surface?: string | null; agent?: string; model?: string; effort?: string }
        }>('router.quickDispatch', {
          roleKey: member.key,
          agentKey: member.key,
          taskDescription: desc,
          track: member.recommendedTrack,
          agent: member.recommendedAgent,
          model: member.recommendedModel,
          effort: member.recommendedEffort,
          workspaceIsolation: member.workspaceIsolation || member.worktreeMode,
        })
        setState({ quickDispatching: false })
        if (!res?.ok) {
          const uncertainHint = res?.uncertain ? '派发结果不确定，请先核对态势页，勿盲目重复派发。' : ''
          setNotice({
            level: res?.uncertain ? 'warning' : 'error',
            text: uncertainHint || `Quick Dispatch 失败：${res?.error || res?.code || '未知错误'}`,
            detail: uncertainHint ? (res?.error || res?.code) : undefined,
          })
          return
        }
        const adjNote = Array.isArray(res.fidelityAdjustments) && res.fidelityAdjustments.length > 0
          ? res.fidelityAdjustments.map((a) => `${a.field}: ${a.requested}→${a.effective}`).join('；')
          : ''
        setState({ quickTaskInput: '' })
        setNotice({
          level: 'success',
          text: `已启动独立专业会话：${member.name}（${res.dispatch?.agent || member.recommendedAgent}）`,
          detail: [res.dispatch?.focusHint, adjNote].filter(Boolean).join(' · ') || undefined,
        })
      } catch (err) {
        setState({ quickDispatching: false })
        setNotice({ level: 'error', text: `Quick Dispatch 请求异常：${errorMessageOf(err)}` })
      }
    },

    async submitConfirmDispatch() {
      const draft = state.confirmDrawer
      if (!isQuickDispatchAllowed(state.status)) {
        setState({
          confirmDrawer: {
            ...draft,
            error: '非本机工作区禁止 Quick/Confirm Dispatch（Q4=B）。',
          },
        })
        return
      }
      if (!draft.taskDescription.trim()) {
        setState({
          confirmDrawer: { ...draft, error: '请填写任务提示词描述。' },
        })
        return
      }

      setState({
        confirmDrawer: { ...draft, submitting: true, error: null },
      })
      try {
        const res = await rpc.call<{
          ok: boolean
          error?: string
          code?: string
          uncertain?: boolean
          fidelityAdjustments?: FidelityAdjustment[]
          dispatch?: { focusHint?: string | null; agent?: string }
        }>('router.quickDispatch', {
          roleKey: draft.roleKey,
          agentKey: draft.roleKey,
          taskTitle: draft.taskTitle.trim() || undefined,
          taskDescription: draft.taskDescription.trim(),
          track: draft.track,
          agent: draft.agent,
          model: draft.model || 'auto',
          effort: draft.effort || 'auto',
          ...(draft.surface !== 'auto' ? { surface: draft.surface } : {}),
          workspaceIsolation: draft.workspaceIsolation,
        })
        if (!res?.ok) {
          const msg = res?.uncertain
            ? `派发结果不确定，请先核对状态，勿盲目重复派发：${res.error || res.code || ''}`
            : (res?.error || res?.code || '派发失败')
          setState({
            confirmDrawer: {
              ...draft,
              submitting: false,
              error: msg,
              fidelityAdjustments: res?.fidelityAdjustments || [],
            },
          })
          return
        }
        setState({
          quickTaskInput: '',
          confirmDrawer: { ...defaultConfirmDrawer(), open: false },
          notice: {
            level: 'success',
            text: `Confirm Dispatch 已启动：${draft.roleName}（${res.dispatch?.agent || draft.agent}）`,
            detail: res.dispatch?.focusHint || undefined,
          },
        })
      } catch (err) {
        setState({
          confirmDrawer: {
            ...draft,
            submitting: false,
            error: errorMessageOf(err),
          },
        })
      }
    },

    async importPromptSource() {
      const p = state.sourceImportPath.trim()
      if (!p) {
        setNotice({ level: 'warning', text: '请输入要导入的本地提示词目录或 Markdown 文件路径。' })
        return
      }
      setState({ sourceBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; error?: string; totalMembers?: number }>('router.roster.manage', {
          action: 'import',
          path: p,
          mode: state.sourceImportMode,
          namespace: state.sourceImportNamespace.trim() || undefined,
          label: state.sourceImportLabel.trim() || undefined,
        })
        if (!res?.ok) throw new Error(res?.error || '导入提示词源失败')
        setState({
          sourceBusy: false,
          sourceImportPath: '',
          sourceImportNamespace: '',
          sourceImportLabel: '',
          sourceImportOpen: false,
        })
        setNotice({ level: 'success', text: `提示词源导入成功（当前共 ${res.totalMembers ?? state.totalCatalogMembers} 个角色）` })
        await controller.bootstrap({ forceReload: true })
      } catch (err) {
        setState({ sourceBusy: false })
        setNotice({ level: 'error', text: `导入失败：${errorMessageOf(err)}` })
      }
    },

    async togglePromptSource(sourceId, enabled) {
      setState({ sourceBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; error?: string }>('router.roster.manage', {
          action: 'toggle',
          sourceId,
          enabled,
        })
        if (!res?.ok) throw new Error(res?.error || '切换源状态失败')
        setState({ sourceBusy: false })
        setNotice({ level: 'success', text: enabled ? '已启用提示词源' : '已停用提示词源' })
        await controller.bootstrap({ forceReload: true })
      } catch (err) {
        setState({ sourceBusy: false })
        setNotice({ level: 'error', text: `操作失败：${errorMessageOf(err)}` })
      }
    },

    async removePromptSource(sourceId) {
      setState({ sourceBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; error?: string }>('router.roster.manage', {
          action: 'remove',
          sourceId,
        })
        if (!res?.ok) throw new Error(res?.error || '移除提示词源失败')
        setState({ sourceBusy: false })
        setNotice({ level: 'success', text: '已移除提示词源' })
        await controller.bootstrap({ forceReload: true })
      } catch (err) {
        setState({ sourceBusy: false })
        setNotice({ level: 'error', text: `移除失败：${errorMessageOf(err)}` })
      }
    },

    async reloadRoster() {
      setState({ sourceBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; totalMembers?: number; error?: string }>('router.roster.reload', {})
        if (!res?.ok) throw new Error(res?.error || '重载角色名录失败')
        setState({ sourceBusy: false })
        setNotice({ level: 'success', text: `角色名录已重载（共 ${res.totalMembers ?? 0} 位成员）` })
        await controller.bootstrap({ forceReload: true })
      } catch (err) {
        setState({ sourceBusy: false })
        setNotice({ level: 'error', text: `重载失败：${errorMessageOf(err)}` })
      }
    },

    // ── Routing ────────────────────────────────────────────────────────────
    async probeAgents() {
      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; agentCatalog?: OrcaAgentCatalog; error?: string }>(
          'router.routing.probe',
          { forceRefresh: true },
        )
        if (!res?.ok) throw new Error(res?.error || '探测失败')
        setState({
          routingBusy: false,
          agentCatalog: res.agentCatalog || state.agentCatalog,
        })
        setNotice({
          level: 'success',
          text: `实时探针完成：检测到 ${res.agentCatalog?.agents?.length ?? 0} 个 Agent（来源：${res.agentCatalog?.source || 'unknown'}）`,
        })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `探针失败：${errorMessageOf(err)}` })
      }
    },

    async autoRecommendTracks() {
      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          config?: RouterConfigData
          agentCatalog?: OrcaAgentCatalog
          error?: string
        }>('router.routing.autoRecommend', { forceRefresh: true })
        if (!res?.ok) throw new Error(res?.error || '智能推荐失败')
        setState({
          routingBusy: false,
          config: res.config || state.config,
          agentCatalog: res.agentCatalog || state.agentCatalog,
          routingTracksDraft: res.config?.routing?.tracks
            ? {
                deep: { ...res.config.routing.tracks.deep },
                balanced: { ...res.config.routing.tracks.balanced },
                execution: { ...res.config.routing.tracks.execution },
              }
            : state.routingTracksDraft,
        })
        setNotice({ level: 'success', text: '已按本机探测结果自动推荐并保存三轨路由配置。' })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `智能推荐失败：${errorMessageOf(err)}` })
      }
    },

    updateTrackDraft(track, patch) {
      const base = state.routingTracksDraft || state.config?.routing?.tracks
      if (!base) return
      setState({
        routingTracksDraft: {
          ...base,
          [track]: { ...base[track], ...patch },
        },
      })
    },

    async saveTracks() {
      if (!state.routingTracksDraft) return
      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
          patch: {
            routing: {
              tracks: state.routingTracksDraft,
            },
          },
        })
        if (!res?.ok) throw new Error(res?.error || '保存三轨配置失败')
        setState({
          routingBusy: false,
          config: res.config || state.config,
        })
        setNotice({ level: 'success', text: '三轨路由配置已保存。' })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `保存失败：${errorMessageOf(err)}` })
      }
    },

    async saveDivisionOverride() {
      const division = state.divisionDraftName.trim()
      if (!division) {
        setNotice({ level: 'warning', text: '请选择或输入分工名称。' })
        return
      }
      setState({ routingBusy: true })
      try {
        const nextDivisions = {
          ...(state.config?.routing?.divisions || {}),
          [division]: state.divisionDraftTrack,
        }
        const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
          patch: { routing: { divisions: nextDivisions } },
        })
        if (!res?.ok) throw new Error(res?.error || '保存分工覆写失败')
        setState({
          routingBusy: false,
          config: res.config || state.config,
          divisionDraftName: '',
        })
        setNotice({ level: 'success', text: `已设置分工 ${division} → ${state.divisionDraftTrack}` })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `保存失败：${errorMessageOf(err)}` })
      }
    },

    async removeDivisionOverride(division) {
      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
          patch: { routing: { divisions: { [division]: null } } },
        })
        if (!res?.ok) throw new Error(res?.error || '删除分工覆写失败')
        setState({ routingBusy: false, config: res.config || state.config })
        setNotice({ level: 'success', text: `已移除分工 ${division} 的轨道覆写。` })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `删除失败：${errorMessageOf(err)}` })
      }
    },

    prefillRoleOverride(memberKey, suggestion) {
      const cleanKey = memberKey.replace(/^prompt:/, '')
      const existing = state.config?.routing?.agents?.[cleanKey]
      setState({
        activeView: 'routing',
        overrideDraft: {
          memberKey: cleanKey,
          track: suggestion?.track || existing?.track || 'balanced',
          agent: suggestion?.agent || existing?.agent || '',
          model: suggestion?.model || existing?.model || '',
          effort: existing?.effort || '',
          worktreeMode: existing?.worktreeMode || '',
        },
        notice: {
          level: 'info',
          text: `已在路由页预填 ${cleanKey} 升轨覆写（尚未落盘，请确认后点击「保存角色覆写」）。`,
        },
      })
    },

    async saveRoleOverride() {
      const d = state.overrideDraft
      const key = d.memberKey.trim()
      if (!key) {
        setNotice({ level: 'warning', text: '请选择或输入角色 key（如 builtin/implementer）。' })
        return
      }
      const override: MemberRouteOverride = {}
      if (d.track) override.track = d.track
      if (d.agent.trim()) override.agent = d.agent.trim()
      if (d.model.trim()) override.model = d.model.trim()
      if (d.effort.trim()) override.effort = d.effort.trim()
      if (d.worktreeMode) override.worktreeMode = d.worktreeMode

      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
          patch: { routing: { agents: { [key]: override } } },
        })
        if (!res?.ok) throw new Error(res?.error || '保存角色覆写失败')
        setState({ routingBusy: false, config: res.config || state.config })
        setNotice({ level: 'success', text: `已保存角色覆写：${key}` })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `保存角色覆写失败：${errorMessageOf(err)}` })
      }
    },

    async removeRoleOverride(memberKey) {
      setState({ routingBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
          patch: { routing: { agents: { [memberKey]: null } } },
        })
        if (!res?.ok) throw new Error(res?.error || '移除角色覆写失败')
        setState({ routingBusy: false, config: res.config || state.config })
        setNotice({ level: 'success', text: `已移除角色覆写：${memberKey}` })
      } catch (err) {
        setState({ routingBusy: false })
        setNotice({ level: 'error', text: `移除失败：${errorMessageOf(err)}` })
      }
    },

    // ── SkillOpt ───────────────────────────────────────────────────────────
    async runSkillOptHarvest() {
      setState({ skillOptBusy: true })
      try {
        const report = await rpc.call<SkillOptHarvestReport>('router.skilloptHarvest', {
          windowDays: 7,
          minTriggers: 3,
          maxTargets: 3,
        })
        setState({
          skillOptBusy: false,
          lastHarvestReport: report,
        })
        const regCount = report?.diagnostics?.regressionAlerts?.length ?? 0
        const p2Count = report?.diagnostics?.modelMismatchSuggestions?.length ?? 0
        const p3Count = report?.diagnostics?.selectedTargets?.length ?? 0
        setNotice({
          level: regCount > 0 ? 'warning' : 'success',
          text: `$0 诊断完成：有效会话 ${report?.validSessions ?? 0}，P1 回归 ${regCount}，P2 升轨 ${p2Count}，P3 缺陷 ${p3Count}`,
        })
        await controller.bootstrap()
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({ level: 'error', text: `$0 诊断失败：${errorMessageOf(err)}` })
      }
    },

    async selectProposal(proposalId, runId) {
      setState({
        selectedProposalId: proposalId,
        proposalDetailLoading: true,
        proposalDetailError: null,
        unmanagedAdoptHintSkill: null,
      })
      try {
        const target = state.proposals.find((p) => p.proposalId === proposalId)
        const res = await rpc.call<{ ok: boolean; proposal?: SkillOptProposalDetail; error?: string }>('router.skillopt', {
          action: 'get_proposal',
          proposalId,
          runId: runId || target?.runId || '',
        })
        if (!res?.ok || !res.proposal) throw new Error(res?.error || `无法加载提案 ${proposalId}`)
        setState({
          proposalDetailLoading: false,
          activeProposalDetail: res.proposal,
        })
      } catch (err) {
        setState({
          proposalDetailLoading: false,
          proposalDetailError: errorMessageOf(err),
        })
      }
    },

    async adoptProposal(proposalId, runId, scope) {
      setState({ skillOptBusy: true, unmanagedAdoptHintSkill: null })
      try {
        const res = await rpc.call<{
          ok: boolean
          code?: string
          error?: string
          targetPath?: string
          mode?: string
        }>('router.skilloptApply', {
          action: 'adopt',
          proposalId,
          runId: runId || '',
          ...(scope ? { scope } : {}),
        })
        setState({ skillOptBusy: false })
        if (!res?.ok) {
          if (res?.code === 'UNMANAGED_SKILL_GLOBAL_FORBIDDEN') {
            const targetName = state.activeProposalDetail?.targetName || ''
            setState({ unmanagedAdoptHintSkill: targetName || null })
          }
          setNotice({
            level: 'error',
            text: `采纳被护栏阻止（${res?.code || 'ADOPT_FAILED'}）：${res?.error || '未知错误'}`,
          })
          return
        }
        setNotice({
          level: 'success',
          text: `提案已采纳落盘（${res.mode || 'overlay'}）`,
          detail: res.targetPath || undefined,
        })
        await controller.bootstrap()
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({ level: 'error', text: `采纳请求异常：${errorMessageOf(err)}` })
      }
    },

    async rejectProposal(proposalId, runId) {
      setState({ skillOptBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; error?: string }>('router.skilloptApply', {
          action: 'reject',
          proposalId,
          runId: runId || '',
        })
        setState({ skillOptBusy: false })
        if (!res?.ok) throw new Error(res?.error || '驳回提案失败')
        setNotice({ level: 'info', text: `已驳回提案 ${proposalId}` })
        await controller.bootstrap()
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({ level: 'error', text: `驳回失败：${errorMessageOf(err)}` })
      }
    },

    async rollbackProposal(proposalId, runId, force = false) {
      setState({ skillOptBusy: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          rolledBack?: boolean
          code?: string
          error?: string
          targetPath?: string
          expectedSha256?: string
          actualSha256?: string | null
          diff?: string
          runId?: string
          proposalId?: string
        }>('router.skilloptApply', {
          action: 'rollback',
          proposalId,
          runId: runId || '',
          force,
        })
        setState({ skillOptBusy: false })
        if (!res?.ok) {
          if (res?.code === 'TARGET_MODIFIED_SINCE_ADOPT' && !force) {
            setState({
              forceRollback: {
                runId: res.runId || runId || '',
                proposalId: res.proposalId || proposalId,
                targetPath: res.targetPath || '',
                expectedSha256: res.expectedSha256,
                actualSha256: res.actualSha256,
                diff: res.diff || '',
                reason: res.error || '目标文件在采纳后被手工修改，需审阅 Diff 后二次确认强制回滚。',
              },
            })
            setNotice({
              level: 'warning',
              text: '检测到目标文件在采纳后存在手工修改（TARGET_MODIFIED_SINCE_ADOPT），已阻断自动覆盖；请审阅下方 Diff 后决定是否强制回滚。',
            })
            return
          }
          setNotice({
            level: 'error',
            text: `回滚失败（${res?.code || 'ROLLBACK_FAILED'}）：${res?.error || '未知错误'}`,
          })
          return
        }
        setState({ forceRollback: null })
        setNotice({
          level: 'success',
          text: force ? `已强制回滚并恢复基线：${proposalId}` : `已无损回滚并恢复基线：${proposalId}`,
          detail: res.targetPath || undefined,
        })
        await controller.bootstrap()
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({ level: 'error', text: `回滚请求异常：${errorMessageOf(err)}` })
      }
    },

    cancelForceRollback() {
      setState({ forceRollback: null })
    },

    async checkDrift() {
      setState({ skillOptBusy: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          driftCount?: number
          drifts?: SkillOptDriftItem[]
          error?: string
        }>('router.skilloptApply', { action: 'check_drift' })
        setState({
          skillOptBusy: false,
          drifts: Array.isArray(res.drifts) ? res.drifts : [],
        })
        setNotice({
          level: (res.driftCount ?? 0) > 0 ? 'warning' : 'success',
          text: (res.driftCount ?? 0) > 0
            ? `检测到 ${res.driftCount} 项上游或本地漂移`
            : '所有活跃 SkillOpt 覆盖均与基线一致，无漂移。',
        })
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({ level: 'error', text: `漂移检查失败：${errorMessageOf(err)}` })
      }
    },

    async launchSkillOptReview(targetKey) {
      const cmd = targetKey
        ? `/skillopt-review 请优先分析目标 ${targetKey} 的失败证据并生成 Gate 1-3 提案`
        : '/skillopt-review'

      if (!isQuickDispatchAllowed(state.status)) {
        await controller.copyText(cmd, '远端工作区不支持一键启动，已复制 /skillopt-review 命令，请在对话中粘贴执行。')
        return
      }

      setState({ skillOptBusy: true })
      try {
        const defaultTrack = state.config?.routing?.tracks?.deep || state.config?.routing?.tracks?.balanced
        const res = await rpc.call<{ ok: boolean; error?: string; code?: string; dispatch?: { focusHint?: string | null } }>(
          'router.quickDispatch',
          {
            roleKey: 'builtin/reviewer',
            agentKey: 'builtin/reviewer',
            taskTitle: 'SkillOpt 进化审查',
            taskDescription: cmd,
            track: 'deep',
            agent: defaultTrack?.agent || 'claude',
            model: defaultTrack?.model || 'auto',
            effort: defaultTrack?.effort || 'auto',
            workspaceIsolation: 'current',
          },
        )
        setState({ skillOptBusy: false })
        if (!res?.ok) {
          setNotice({
            level: 'error',
            text: `拉起 /skillopt-review 失败：${res?.error || res?.code || '未知错误'}`,
            copyText: cmd,
            copyLabel: '复制命令',
          })
          return
        }
        setNotice({
          level: 'success',
          text: '已在本机拉起 /skillopt-review 审查会话。',
          detail: res.dispatch?.focusHint || undefined,
        })
      } catch (err) {
        setState({ skillOptBusy: false })
        setNotice({
          level: 'error',
          text: `拉起 /skillopt-review 异常：${errorMessageOf(err)}`,
          copyText: cmd,
          copyLabel: '复制命令',
        })
      }
    },

    async dismissMigrationNotice() {
      try {
        const res = await rpc.call<{ ok: boolean; migrationState?: RouterStatusSnapshot['migrationState'] }>(
          'router.dismissMigrationNotice',
          {},
        )
        if (state.status) {
          setState({
            status: {
              ...state.status,
              migrationState: res?.migrationState || {
                ...(state.status.migrationState || { schemaVersion: 4 }),
                showLegacyWeeklyAutomationNotice: false,
              },
            },
          })
        }
      } catch (err) {
        setNotice({ level: 'error', text: `关闭升级提示失败：${errorMessageOf(err)}` })
      }
    },

    // ── Skills & AGENTS.md Opt-in ──────────────────────────────────────────
    async refreshSkills() {
      setState({ skillsBusy: true })
      try {
        const res = await rpc.call<{ ok: boolean; snapshot?: SkillProjectionSnapshotData; error?: string }>(
          'router.skillsSync',
          { action: 'inspect' },
        )
        setState({
          skillsBusy: false,
          skillProjection: res.snapshot || state.skillProjection,
        })
      } catch (err) {
        setState({ skillsBusy: false })
        setNotice({ level: 'error', text: `检测技能投影失败：${errorMessageOf(err)}` })
      }
    },

    async syncSkills(overwriteConflicts = false) {
      setState({ skillsBusy: true, confirmOverwriteConflicts: false })
      try {
        const res = await rpc.call<{ ok: boolean; snapshot?: SkillProjectionSnapshotData; error?: string }>(
          'router.skillsSync',
          { action: 'sync', overwriteConflicts },
        )
        if (!res?.ok) throw new Error(res?.error || '技能同步失败')
        setState({
          skillsBusy: false,
          skillProjection: res.snapshot || state.skillProjection,
        })
        setNotice({
          level: 'success',
          text: overwriteConflicts
            ? '已完成冲突备份覆写并重新投影 3 个捆绑技能。'
            : '已完成技能同步检查与投影更新。',
        })
      } catch (err) {
        setState({ skillsBusy: false })
        setNotice({ level: 'error', text: `技能同步失败：${errorMessageOf(err)}` })
      }
    },

    async adoptSkillOwnership(skillNameOverride) {
      const name = (skillNameOverride ?? state.adoptSkillInput).trim()
      if (!name) {
        setNotice({ level: 'warning', text: '请输入位于 ~/.agents/skills/ 下的实目录技能名称。' })
        return
      }
      setState({ skillsBusy: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          code?: string
          error?: string
          snapshot?: SkillProjectionSnapshotData
        }>('router.skillsSync', {
          action: 'adoptOwnership',
          skillName: name,
        })
        setState({ skillsBusy: false })
        if (!res?.ok) {
          setNotice({
            level: 'error',
            text: `纳入托管被拒绝（${res?.code || 'ADOPT_OWNERSHIP_FAILED'}）：${res?.error || '未知错误'}`,
          })
          return
        }
        setState({
          adoptSkillInput: '',
          unmanagedAdoptHintSkill: null,
          skillProjection: res.snapshot || state.skillProjection,
        })
        setNotice({
          level: 'success',
          text: `已将技能「${name}」纳入 .tar-skills.json 托管并补齐 Agent 投影。`,
        })
      } catch (err) {
        setState({ skillsBusy: false })
        setNotice({ level: 'error', text: `纳入托管异常：${errorMessageOf(err)}` })
      }
    },

    async writeAgentsRules() {
      setState({ rulesBusy: true })
      try {
        const res = await rpc.call<RulesOptInStateData>('router.rulesOptIn', { action: 'write' })
        if (!res?.ok) {
          setState({ rulesBusy: false, rulesOptIn: { ...state.rulesOptIn, ...res } })
          setNotice({ level: 'error', text: res?.error || '写入 AGENTS.md 失败' })
          return
        }
        const refreshed = await rpc.call<RulesOptInStateData>('router.rulesOptIn', { action: 'status' }).catch(() => res)
        setState({ rulesBusy: false, rulesOptIn: refreshed })
        setNotice({ level: 'success', text: '已幂等写入/更新工作区 AGENTS.md 团队规则区块。' })
      } catch (err) {
        setState({ rulesBusy: false })
        setNotice({ level: 'error', text: `写入 AGENTS.md 异常：${errorMessageOf(err)}` })
      }
    },

    async removeAgentsRules() {
      setState({ rulesBusy: true })
      try {
        const res = await rpc.call<RulesOptInStateData>('router.rulesOptIn', { action: 'remove' })
        if (!res?.ok) {
          setState({ rulesBusy: false })
          setNotice({ level: 'error', text: res?.error || '移除 AGENTS.md 规则区块失败' })
          return
        }
        const refreshed = await rpc.call<RulesOptInStateData>('router.rulesOptIn', { action: 'status' }).catch(() => res)
        setState({ rulesBusy: false, rulesOptIn: refreshed })
        setNotice({ level: 'success', text: '已安全移除 AGENTS.md 中的 TAR 规则区块，周围内容保持原样。' })
      } catch (err) {
        setState({ rulesBusy: false })
        setNotice({ level: 'error', text: `移除 AGENTS.md 规则异常：${errorMessageOf(err)}` })
      }
    },

    // ── Status ─────────────────────────────────────────────────────────────
    async refreshStatus() {
      setState({ statusBusy: true })
      try {
        const snap = await rpc.call<RouterStatusSnapshot>('router.statusRefresh', {})
        setState({
          statusBusy: false,
          status: snap,
          attentionSnapshot: snap.attentionSnapshot || state.attentionSnapshot,
          drifts: Array.isArray(snap.skilloptSummary?.drifts) ? snap.skilloptSummary.drifts : state.drifts,
        })
      } catch (err) {
        setState({ statusBusy: false })
        setNotice({ level: 'error', text: `刷新态势失败：${errorMessageOf(err)}` })
      }
    },

    async focusSession(target) {
      try {
        const res = await rpc.call<{
          ok: boolean
          focused: boolean
          mode?: 'terminal' | 'workspace' | 'none'
          hint?: string
          error?: string
        }>('router.focusSession', {
          terminalId: target.terminalId || null,
          workspaceId: target.workspaceId || null,
        })
        if (!res?.ok) {
          setNotice({ level: 'warning', text: res?.error || '无法切换焦点到该会话。' })
          return
        }
        if (res.mode === 'workspace' && res.hint) {
          setState({ lastFocusHint: res.hint })
          setNotice({ level: 'info', text: res.hint })
        } else {
          setState({ lastFocusHint: null })
        }
      } catch (err) {
        setNotice({ level: 'error', text: `切焦失败：${errorMessageOf(err)}` })
      }
    },
  }

  return controller
}
