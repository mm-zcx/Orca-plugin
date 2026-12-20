/**
 * Reactive panel state store & Worker RPC controller for Team Agent Router v0.5.0.
 *
 * Aligns 1:1 with the Worker internal RPC contract in `src/worker.ts` & `src/protocol.ts`:
 * - `router.bootstrap` (with one-shot 15s `pendingNavigationIntent` + anchor consumption)
 * - `router.intent.ack` (300ms liveness ACK on live `router.navigate`)
 * - `router.roster.*` (`search`, `detail`, `manage`, `reload`)
 * - `router.routing.*` (`get`, `set`, `probe`, `autoRecommend`)
 * - `router.cooldown.set`, `router.cooldown.clear`
 * - `router.quickDispatch` (Quick Dispatch failover/confirmation/uncertain + Confirm Dispatch `bypassAutoFailover: true`)
 * - `router.focusSession`, `router.skillsSync`, `router.rulesOptIn`, `router.statusRefresh`, `router.dismissMigrationNotice`
 */

import type {
  AgentPolicyConfig,
  CandidateHopStatus,
  ConcurrencyConfig,
  DivisionSummary,
  FailoverDisclosure,
  FallbackHop,
  FidelityAdjustment,
  HopSkipReason,
  MemberRouteOverride,
  MemberSummary,
  NavigationIntent,
  OrcaAgentCatalog,
  OverflowPolicy,
  RouterConfigData,
  RouterStatusSnapshot,
  RoutingDecision,
  TrackConfig,
  TrackKey,
  WorkspaceIsolation,
} from '../protocol'
import {
  isPanelVisibleForNavigation,
  isValidNavigationIntent,
  parseNavigationTarget,
  type Disposable,
  type TarRpcClient,
  type TarViewId,
  type ThemeMode,
} from './bridge'
import {
  defaultHopForAgent,
  findAgentInfo,
  getKnownAgents,
  hopKey,
  isChatOnlySelection,
  resolveEffectiveRoutePreview,
} from './failover-ui'

export interface PanelNotice {
  readonly level: 'info' | 'success' | 'warning' | 'error'
  readonly text: string
  readonly detail?: string
  readonly copyText?: string
  readonly copyLabel?: string
}

export type CooldownPresetId = '15m' | '30m' | '60m' | 'manual'

export type DispatchFeedbackState =
  | {
      readonly kind: 'failover'
      readonly roleName: string
      readonly memberKey: string
      readonly disclosure: FailoverDisclosure
      readonly fidelityAdjustments: FidelityAdjustment[]
      readonly focusHint?: string | null
    }
  | {
      readonly kind: 'all_full'
      readonly roleName: string
      readonly member: MemberSummary
      readonly taskDescription: string
      readonly routingDecision: RoutingDecision
      readonly error: string
      readonly skipReasons: HopSkipReason[]
      readonly candidatesStatus: CandidateHopStatus[]
    }
  | {
      readonly kind: 'all_cooled'
      readonly roleName: string
      readonly member: MemberSummary
      readonly taskDescription: string
      readonly earliestExpiresAt: number | null
      readonly remainingMs: number | null
      readonly error: string
      readonly skipReasons: HopSkipReason[]
      readonly candidatesStatus: CandidateHopStatus[]
    }
  | {
      readonly kind: 'uncertain'
      readonly roleName: string
      readonly member: MemberSummary | null
      readonly agent: string
      readonly model: string
      readonly code: string
      readonly error: string
    }
  | {
      readonly kind: 'unavailable'
      readonly roleName: string
      readonly error: string
      readonly skipReasons: HopSkipReason[]
    }
  | {
      readonly kind: 'success'
      readonly roleName: string
      readonly agent: string
      readonly model: string
      readonly effort: string
      readonly forced: boolean
      readonly focusHint?: string | null
      readonly fidelityAdjustments: FidelityAdjustment[]
    }

export interface ConfirmDispatchDraft {
  readonly open: boolean
  readonly roleKey: string
  readonly roleName: string
  readonly taskTitle: string
  readonly taskDescription: string
  readonly track: TrackKey
  readonly selectedHopIndex: number | null
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly surface: 'auto' | 'chat' | 'terminal'
  readonly workspaceIsolation: WorkspaceIsolation
  readonly forceBypassConcurrency: boolean
  readonly clearCooldownBeforeLaunch: boolean
  readonly submitting: boolean
  readonly error: string | null
  readonly fidelityAdjustments: FidelityAdjustment[]
  readonly manualCooldownOpen: boolean
  readonly manualCooldownAgent: string
  readonly manualCooldownScope: 'agent' | 'model'
  readonly manualCooldownModel: string
  readonly manualCooldownPreset: CooldownPresetId
  readonly manualCooldownBusy: boolean
  readonly manualCooldownFeedback: string | null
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
  readonly navigationAnchor: { readonly target: string; readonly seq: number } | null
  readonly nowMs: number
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
  readonly skillProjection: SkillProjectionSnapshotData | null
  readonly rulesOptIn: RulesOptInStateData | null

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
  readonly dispatchFeedback: DispatchFeedbackState | null
  readonly confirmDrawer: ConfirmDispatchDraft
  readonly sourceImportOpen: boolean
  readonly sourceImportPath: string
  readonly sourceImportMode: 'link' | 'snapshot'
  readonly sourceImportNamespace: string
  readonly sourceImportLabel: string
  readonly sourceBusy: boolean

  // Routing UI state
  readonly routingTracksDraft: RouterConfigData['routing']['tracks'] | null
  readonly surfaceDisclosureOpen: boolean
  readonly editingPrimaryTrack: TrackKey | null
  readonly editingHop: { readonly trackKey: TrackKey; readonly hopIndex: number } | null
  readonly addingHopTrack: TrackKey | null
  readonly hopDraft: FallbackHop
  readonly policiesOpen: boolean
  readonly expandedPolicyAgent: string | null
  readonly addingPolicyHopAgent: string | null
  readonly policyHopDraft: FallbackHop
  readonly divisionsOpen: boolean
  readonly divisionDraftName: string
  readonly divisionDraftTrack: TrackKey
  readonly roleOverridesOpen: boolean
  readonly overrideDraft: RoutingOverrideDraft
  readonly routingBusy: boolean

  // Skills UI state
  readonly skillsBusy: boolean
  readonly confirmOverwriteConflicts: boolean
  readonly adoptSkillInput: string
  readonly rulesBusy: boolean

  // Status & Cooldown UI state
  readonly statusBusy: boolean
  readonly cooldownBusy: boolean
  readonly manualBreakOpen: boolean
  readonly manualBreakAgent: string
  readonly manualBreakScope: 'agent' | 'model'
  readonly manualBreakModel: string
  readonly manualBreakPreset: CooldownPresetId
  readonly manualBreakMessage: string
  readonly confirmClearAllCooldowns: boolean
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
    selectedHopIndex: 0,
    agent: 'claude',
    model: 'auto',
    effort: 'auto',
    surface: 'auto',
    workspaceIsolation: 'current',
    forceBypassConcurrency: false,
    clearCooldownBeforeLaunch: false,
    submitting: false,
    error: null,
    fidelityAdjustments: [],
    manualCooldownOpen: false,
    manualCooldownAgent: 'claude',
    manualCooldownScope: 'agent',
    manualCooldownModel: 'auto',
    manualCooldownPreset: '30m',
    manualCooldownBusy: false,
    manualCooldownFeedback: null,
  }
}

export function createInitialState(initialTheme: ThemeMode = 'light'): TarPanelState {
  return {
    theme: initialTheme,
    activeView: 'roster',
    navigationAnchor: null,
    nowMs: Date.now(),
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
    skillProjection: null,
    rulesOptIn: null,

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
    dispatchFeedback: null,
    confirmDrawer: defaultConfirmDrawer(),
    sourceImportOpen: false,
    sourceImportPath: '',
    sourceImportMode: 'link',
    sourceImportNamespace: '',
    sourceImportLabel: '',
    sourceBusy: false,

    routingTracksDraft: null,
    surfaceDisclosureOpen: false,
    editingPrimaryTrack: null,
    editingHop: null,
    addingHopTrack: null,
    hopDraft: { agent: 'codex', model: 'auto', effort: 'auto' },
    policiesOpen: false,
    expandedPolicyAgent: null,
    addingPolicyHopAgent: null,
    policyHopDraft: { agent: 'codex', model: 'auto', effort: 'auto' },
    divisionsOpen: false,
    divisionDraftName: '',
    divisionDraftTrack: 'balanced',
    roleOverridesOpen: false,
    overrideDraft: {
      memberKey: '',
      track: '',
      agent: '',
      model: '',
      effort: '',
      worktreeMode: '',
    },
    routingBusy: false,

    skillsBusy: false,
    confirmOverwriteConflicts: false,
    adoptSkillInput: '',
    rulesBusy: false,

    statusBusy: false,
    cooldownBusy: false,
    manualBreakOpen: false,
    manualBreakAgent: 'claude',
    manualBreakScope: 'agent',
    manualBreakModel: 'auto',
    manualBreakPreset: '30m',
    manualBreakMessage: '',
    confirmClearAllCooldowns: false,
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

function cloneTracks(tracks: RouterConfigData['routing']['tracks']): RouterConfigData['routing']['tracks'] {
  return {
    deep: { ...tracks.deep, fallbacks: (tracks.deep.fallbacks || []).map((h) => ({ ...h })) },
    balanced: { ...tracks.balanced, fallbacks: (tracks.balanced.fallbacks || []).map((h) => ({ ...h })) },
    execution: { ...tracks.execution, fallbacks: (tracks.execution.fallbacks || []).map((h) => ({ ...h })) },
  }
}

export interface TarPanelController {
  getState(): TarPanelState
  subscribe(listener: () => void): () => void
  setState(patch: Partial<TarPanelState> | ((prev: TarPanelState) => Partial<TarPanelState>)): void
  setTheme(mode: ThemeMode): void
  setView(view: TarViewId, anchor?: string | null): void
  tickNow(nowMs?: number): void
  dismissNotice(): void
  dismissDispatchFeedback(): void
  copyText(text: string, label?: string): Promise<void>

  // Lifecycle & Navigation
  bootstrap(opts?: { forceReload?: boolean; forceProbe?: boolean }): Promise<void>
  attachHostEvents(options?: {
    isVisible?: () => boolean
    refreshCoalesceMs?: number
  }): Disposable
  handleNavigationIntent(intent: NavigationIntent, options?: { isVisible?: () => boolean }): Promise<boolean>

  // Roster & Confirm Drawer actions
  searchRoster(query?: string, division?: string, forceReload?: boolean): Promise<void>
  selectRole(agentKey: string): Promise<void>
  openConfirmDrawer(member?: MemberSummary | null): void
  closeConfirmDrawer(): void
  updateConfirmDrawer(patch: Partial<ConfirmDispatchDraft>): void
  pickConfirmDrawerHop(hopIndex: number): void
  runQuickDispatch(
    member: MemberSummary,
    taskDescription?: string,
    opts?: { forceBypassConcurrency?: boolean },
  ): Promise<void>
  forceQuickDispatchFromFeedback(): Promise<void>
  submitConfirmDispatch(): Promise<void>
  submitDrawerCooldown(): Promise<void>
  importPromptSource(): Promise<void>
  togglePromptSource(sourceId: string, enabled: boolean): Promise<void>
  removePromptSource(sourceId: string): Promise<void>
  reloadRoster(): Promise<void>

  // Routing v5 actions
  probeAgents(): Promise<void>
  autoRecommendTracks(): Promise<void>
  updateTrackDraft(track: TrackKey, patch: Partial<TrackConfig>): void
  saveTracks(): Promise<void>
  startAddTrackFallback(track: TrackKey): void
  startEditTrackFallback(track: TrackKey, hopIndex: number): void
  addTrackFallback(track: TrackKey, hop?: FallbackHop): Promise<boolean>
  updateTrackFallback(track: TrackKey, hopIndex: number, hop?: FallbackHop): Promise<boolean>
  removeTrackFallback(track: TrackKey, hopIndex: number): Promise<void>
  moveTrackFallback(track: TrackKey, hopIndex: number, delta: -1 | 1): Promise<void>
  setGlobalConcurrency(patch: Partial<ConcurrencyConfig>): Promise<void>
  setAgentPolicy(
    agentId: string,
    patch: { maxConcurrent?: number | null; overflowPolicy?: OverflowPolicy | null; fallbacks?: FallbackHop[] },
  ): Promise<void>
  startAddPolicyFallback(agentId: string): void
  addAgentPolicyFallback(agentId: string, hop?: FallbackHop): Promise<boolean>
  removeAgentPolicyFallback(agentId: string, hopIndex: number): Promise<void>
  jumpToAgentPolicy(agentId: string): void
  saveDivisionOverride(): Promise<void>
  removeDivisionOverride(division: string): Promise<void>
  prefillRoleOverride(memberKey: string, suggestion?: { track?: TrackKey; agent?: string | null; model?: string | null }): void
  saveRoleOverride(): Promise<void>
  removeRoleOverride(memberKey: string): Promise<void>
  dismissMigrationNotice(): Promise<void>

  // Skills & AGENTS.md actions
  refreshSkills(): Promise<void>
  syncSkills(overwriteConflicts?: boolean): Promise<void>
  adoptSkillOwnership(skillName?: string): Promise<void>
  writeAgentsRules(): Promise<void>
  removeAgentsRules(): Promise<void>

  // Status & Cooldown actions
  refreshStatus(): Promise<void>
  focusSession(target: { terminalId?: string | null; workspaceId?: string | null }): Promise<void>
  openManualBreakForAgent(agentId: string): void
  setCooldown(input: {
    agent: string
    scope: 'agent' | 'model'
    model?: string
    preset: CooldownPresetId
    message?: string
  }): Promise<boolean>
  clearCooldown(input: {
    key?: string
    agent?: string
    model?: string
    includeModels?: boolean
    all?: boolean
  }): Promise<boolean>
}

export function createTarPanelController(
  rpc: TarRpcClient,
  options: { initialTheme?: ThemeMode } = {},
): TarPanelController {
  let state = createInitialState(options.initialTheme ?? 'light')
  let anchorSeq = 0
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

  const makeAnchor = (target: string | null | undefined): { target: string; seq: number } | null => {
    const clean = typeof target === 'string' ? target.trim() : ''
    if (!clean) return null
    anchorSeq += 1
    return { target: clean, seq: anchorSeq }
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
    const skillProjection = (res.skillProjection as SkillProjectionSnapshotData)
      || (status?.skillProjection as unknown as SkillProjectionSnapshotData)
      || null
    const rulesOptIn = (res.rulesOptIn as RulesOptInStateData) || null
    const members = Array.isArray(catalog.members) ? catalog.members : []
    const nextSelectedRole = state.selectedRoleKey && members.some((m) => m.key === state.selectedRoleKey)
      ? state.selectedRoleKey
      : (members[0]?.key || '')

    let nextView = state.activeView
    let nextAnchor = state.navigationAnchor
    if (consumeIntent && isValidNavigationIntent(res.pendingNavigationIntent)) {
      const parsed = parseNavigationTarget(
        res.pendingNavigationIntent.view,
        res.pendingNavigationIntent.filter,
      )
      nextView = parsed.view
      if (parsed.anchor) {
        nextAnchor = makeAnchor(parsed.anchor)
      }
    }

    const knownAgents = getKnownAgents(agentCatalog, config, status)
    const defaultAgent = knownAgents[0]?.id || 'claude'
    const defaultModel = knownAgents[0]?.models?.[0]?.id || 'auto'

    setState({
      loading: false,
      refreshing: false,
      bootstrapError: null,
      nowMs: Date.now(),
      activeView: nextView,
      navigationAnchor: nextAnchor,
      status,
      config,
      agentCatalog,
      divisions: Array.isArray(catalog.divisions) ? catalog.divisions : [],
      members,
      totalCatalogMembers: Number(catalog.totalCatalogMembers ?? members.length),
      skillProjection,
      rulesOptIn,
      selectedRoleKey: nextSelectedRole,
      routingTracksDraft: config?.routing?.tracks
        ? cloneTracks(config.routing.tracks)
        : state.routingTracksDraft,
      manualBreakAgent: knownAgents.some((a) => a.id === state.manualBreakAgent)
        ? state.manualBreakAgent
        : defaultAgent,
      manualBreakModel: state.manualBreakModel !== 'auto' ? state.manualBreakModel : defaultModel,
    })
  }

  const persistRoutingPatch = async (
    patch: Record<string, unknown>,
    successNotice?: string,
  ): Promise<boolean> => {
    setState({ routingBusy: true })
    try {
      const res = await rpc.call<{ ok: boolean; config?: RouterConfigData; error?: string }>('router.routing.set', {
        patch,
      })
      if (!res?.ok) throw new Error(res?.error || '保存路由配置失败')
      const nextConfig = res.config || state.config
      setState({
        routingBusy: false,
        config: nextConfig,
        routingTracksDraft: nextConfig?.routing?.tracks
          ? cloneTracks(nextConfig.routing.tracks)
          : state.routingTracksDraft,
        ...(successNotice ? { notice: { level: 'success', text: successNotice } } : {}),
      })
      return true
    } catch (err) {
      setState({ routingBusy: false })
      setNotice({ level: 'error', text: `保存失败：${errorMessageOf(err)}` })
      return false
    }
  }

  const refreshStatusQuietly = async (): Promise<void> => {
    try {
      const snap = await rpc.call<RouterStatusSnapshot>('router.statusRefresh', {})
      if (snap && typeof snap === 'object') {
        setState({ status: snap, nowMs: Date.now() })
      }
    } catch {
      // Ignore silent refresh failures
    }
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

    setView(view, anchor) {
      setState({
        activeView: view,
        ...(anchor ? { navigationAnchor: makeAnchor(anchor) } : {}),
      })
    },

    tickNow(nowMs = Date.now()) {
      setState({ nowMs })
    },

    dismissNotice() {
      setNotice(null)
    },

    dismissDispatchFeedback() {
      setState({ dispatchFeedback: null })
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

      const parsed = parseNavigationTarget(intent.view, intent.filter)
      setState({
        activeView: parsed.view,
        ...(parsed.anchor ? { navigationAnchor: makeAnchor(parsed.anchor) } : {}),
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

    // ── Roster & Confirm Dispatch Drawer ───────────────────────────────────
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
      const preview = resolveEffectiveRoutePreview(
        state.status,
        state.config,
        state.agentCatalog,
        target,
        Date.now(),
      )
      const preselected = preview.selected || preview.hops[0]
      const primary = preview.hops[0]
      const needsChat = isChatOnlySelection(
        state.agentCatalog,
        preselected.agent,
        preselected.model,
        preselected.effort,
      )
      const primaryAgInfo = findAgentInfo(state.agentCatalog, primary.agent)
      const primaryDefaultModel = primary.model !== 'auto'
        ? primary.model
        : (primaryAgInfo?.models?.[0]?.id || 'auto')

      setState({
        confirmDrawer: {
          open: true,
          roleKey: target.key,
          roleName: target.name,
          taskTitle: '',
          taskDescription: state.quickTaskInput,
          track: preview.trackKey || target.recommendedTrack || 'balanced',
          selectedHopIndex: preselected.hopIndex,
          agent: preselected.agent,
          model: preselected.model,
          effort: preselected.effort,
          surface: needsChat ? 'chat' : 'auto',
          workspaceIsolation: preview.worktreeMode || target.workspaceIsolation || target.worktreeMode || 'current',
          forceBypassConcurrency: preselected.health.status === 'cap_full',
          clearCooldownBeforeLaunch: false,
          submitting: false,
          error: null,
          fidelityAdjustments: [],
          manualCooldownOpen: false,
          manualCooldownAgent: primary.agent,
          manualCooldownScope: 'agent',
          manualCooldownModel: primaryDefaultModel,
          manualCooldownPreset: '30m',
          manualCooldownBusy: false,
          manualCooldownFeedback: null,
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

    pickConfirmDrawerHop(hopIndex) {
      const draft = state.confirmDrawer
      const member = state.members.find((m) => m.key === draft.roleKey)
      if (!member) return
      const preview = resolveEffectiveRoutePreview(
        state.status,
        state.config,
        state.agentCatalog,
        member,
        Date.now(),
      )
      const hop = preview.hops.find((h) => h.hopIndex === hopIndex)
      if (!hop) return
      const needsChat = isChatOnlySelection(state.agentCatalog, hop.agent, hop.model, hop.effort)
      setState({
        confirmDrawer: {
          ...draft,
          selectedHopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          surface: needsChat ? 'chat' : 'auto',
          forceBypassConcurrency: hop.health.status === 'cap_full',
          clearCooldownBeforeLaunch: false,
          error: null,
        },
      })
    },

    async runQuickDispatch(member, taskDescriptionOverride, opts = {}) {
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
      const forceBypass = Boolean(opts.forceBypassConcurrency)
      setState({ quickDispatching: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          error?: string
          code?: string
          uncertain?: boolean
          requiresConfirmation?: boolean
          routingDecision?: RoutingDecision
          earliestExpiresAt?: number | null
          remainingMs?: number | null
          candidatesStatus?: CandidateHopStatus[]
          skipReasons?: HopSkipReason[]
          failoverDisclosure?: FailoverDisclosure | null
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
          ...(forceBypass ? { bypassAutoFailover: true, forceBypassConcurrency: true } : { bypassAutoFailover: false }),
        })
        setState({ quickDispatching: false, nowMs: Date.now() })

        if (!res?.ok) {
          if (res?.uncertain) {
            setState({
              dispatchFeedback: {
                kind: 'uncertain',
                roleName: member.name,
                member,
                agent: member.recommendedAgent,
                model: member.recommendedModel,
                code: res.code || 'DISPATCH_UNCERTAIN',
                error: res.error || '会话创建状态未知（可能已启动或产生副作用），严禁自动切备用与写入冷却。',
              },
              notice: {
                level: 'warning',
                text: '派发结果不确定，请先核对态势页，勿盲目重复派发。',
                detail: res.error || res.code,
              },
            })
            return
          }

          if (res?.code === 'ALL_CANDIDATES_AT_CONCURRENCY_CAP') {
            setState({
              dispatchFeedback: {
                kind: 'all_full',
                roleName: member.name,
                member,
                taskDescription: desc,
                routingDecision: res.routingDecision || 'serialized_all_full',
                error: res.error || '全部可用候选 Agent 并发已满。',
                skipReasons: res.skipReasons || [],
                candidatesStatus: res.candidatesStatus || [],
              },
            })
            return
          }

          if (res?.code === 'ALL_CANDIDATES_COOLED') {
            setState({
              dispatchFeedback: {
                kind: 'all_cooled',
                roleName: member.name,
                member,
                taskDescription: desc,
                earliestExpiresAt: res.earliestExpiresAt ?? null,
                remainingMs: res.remainingMs ?? null,
                error: res.error || '全部候选 Agent 处于冷却中，严禁自动盲派。',
                skipReasons: res.skipReasons || [],
                candidatesStatus: res.candidatesStatus || [],
              },
            })
            return
          }

          if (res?.code === 'ALL_CANDIDATES_UNAVAILABLE') {
            setState({
              dispatchFeedback: {
                kind: 'unavailable',
                roleName: member.name,
                error: res.error || '全部候选 Agent 均不可用。',
                skipReasons: res.skipReasons || [],
              },
            })
            return
          }

          setNotice({
            level: 'error',
            text: `Quick Dispatch 失败：${res?.error || res?.code || '未知错误'}`,
          })
          return
        }

        const fidelityAdjustments = Array.isArray(res.fidelityAdjustments) ? res.fidelityAdjustments : []
        const adjNote = fidelityAdjustments.length > 0
          ? fidelityAdjustments.map((a) => `${a.field}: ${a.requested}→${a.effective}`).join('；')
          : ''

        if (res.failoverDisclosure?.switched === true) {
          setState({
            quickTaskInput: '',
            dispatchFeedback: {
              kind: 'failover',
              roleName: member.name,
              memberKey: member.key,
              disclosure: res.failoverDisclosure,
              fidelityAdjustments,
              focusHint: res.dispatch?.focusHint || null,
            },
          })
        } else {
          setState({
            quickTaskInput: '',
            dispatchFeedback: {
              kind: 'success',
              roleName: member.name,
              agent: res.dispatch?.agent || member.recommendedAgent,
              model: res.dispatch?.model || member.recommendedModel,
              effort: res.dispatch?.effort || member.recommendedEffort,
              forced: forceBypass,
              focusHint: res.dispatch?.focusHint || null,
              fidelityAdjustments,
            },
            notice: {
              level: 'success',
              text: `已启动独立专业会话：${member.name}（${res.dispatch?.agent || member.recommendedAgent}）`,
              detail: [res.dispatch?.focusHint, adjNote].filter(Boolean).join(' · ') || undefined,
            },
          })
        }
        void refreshStatusQuietly()
      } catch (err) {
        setState({ quickDispatching: false })
        setNotice({ level: 'error', text: `Quick Dispatch 请求异常：${errorMessageOf(err)}` })
      }
    },

    async forceQuickDispatchFromFeedback() {
      const fb = state.dispatchFeedback
      if (!fb || fb.kind !== 'all_full') return
      await controller.runQuickDispatch(fb.member, fb.taskDescription, { forceBypassConcurrency: true })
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
          dispatch?: { focusHint?: string | null; agent?: string; model?: string; effort?: string }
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
          bypassAutoFailover: true,
          ...(draft.forceBypassConcurrency ? { forceBypassConcurrency: true } : {}),
          ...(draft.clearCooldownBeforeLaunch ? { clearCooldownBeforeLaunch: true } : {}),
        })
        if (!res?.ok) {
          const msg = res?.uncertain
            ? `派发结果不确定（uncertain），严禁自动重派或写入冷却，请先核对态势页：${res.error || res.code || ''}`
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
          dispatchFeedback: {
            kind: 'success',
            roleName: draft.roleName,
            agent: res.dispatch?.agent || draft.agent,
            model: res.dispatch?.model || draft.model,
            effort: res.dispatch?.effort || draft.effort,
            forced: draft.forceBypassConcurrency,
            focusHint: res.dispatch?.focusHint || null,
            fidelityAdjustments: res.fidelityAdjustments || [],
          },
          notice: {
            level: 'success',
            text: `Confirm Dispatch 已启动：${draft.roleName}（${res.dispatch?.agent || draft.agent}）`,
            detail: res.dispatch?.focusHint || undefined,
          },
        })
        void refreshStatusQuietly()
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

    async submitDrawerCooldown() {
      const draft = state.confirmDrawer
      if (!draft.manualCooldownAgent) return
      if (draft.manualCooldownScope === 'model' && (!draft.manualCooldownModel || draft.manualCooldownModel === 'auto')) {
        setState({
          confirmDrawer: {
            ...draft,
            manualCooldownFeedback: '单模型熔断请选择具体模型（不可为 auto）。',
          },
        })
        return
      }
      setState({
        confirmDrawer: { ...draft, manualCooldownBusy: true, manualCooldownFeedback: null },
      })
      const ok = await controller.setCooldown({
        agent: draft.manualCooldownAgent,
        scope: draft.manualCooldownScope,
        ...(draft.manualCooldownScope === 'model' ? { model: draft.manualCooldownModel } : {}),
        preset: draft.manualCooldownPreset,
      })
      setState((prev) => ({
        confirmDrawer: {
          ...prev.confirmDrawer,
          manualCooldownBusy: false,
          manualCooldownOpen: ok ? false : prev.confirmDrawer.manualCooldownOpen,
          manualCooldownFeedback: ok
            ? `已上报冷却：${draft.manualCooldownScope === 'model' ? `${draft.manualCooldownAgent}/${draft.manualCooldownModel}` : `${draft.manualCooldownAgent}（整 Agent）`}`
            : '上报冷却失败，请重试。',
        },
      }))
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

    // ── Routing v5 ─────────────────────────────────────────────────────────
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
            ? cloneTracks(res.config.routing.tracks)
            : state.routingTracksDraft,
          editingPrimaryTrack: null,
          editingHop: null,
          addingHopTrack: null,
        })
        setNotice({ level: 'success', text: '已智能推荐三轨主路由与跨 Agent 备用链（保留已有策略与覆写）。' })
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
      const ok = await persistRoutingPatch(
        { routing: { tracks: state.routingTracksDraft } },
        '三轨路由配置已保存。',
      )
      if (ok) {
        setState({ editingPrimaryTrack: null })
      }
    },

    startAddTrackFallback(track) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      const currentTrack = tracks?.[track]
      const known = getKnownAgents(state.agentCatalog, state.config, state.status)
      const existingAgents = new Set([
        currentTrack?.agent,
        ...(currentTrack?.fallbacks || []).map((f) => f.agent),
      ])
      const candidate = known.find((a) => a.available && !existingAgents.has(a.id))
        || known.find((a) => a.id !== currentTrack?.agent)
        || known[0]
      const draft = defaultHopForAgent(state.agentCatalog, candidate?.id || 'codex')
      setState({
        addingHopTrack: track,
        editingHop: null,
        addingPolicyHopAgent: null,
        hopDraft: draft,
      })
    },

    startEditTrackFallback(track, hopIndex) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      const hop = tracks?.[track]?.fallbacks?.[hopIndex]
      if (!hop) return
      setState({
        editingHop: { trackKey: track, hopIndex },
        addingHopTrack: null,
        addingPolicyHopAgent: null,
        hopDraft: { ...hop },
      })
    },

    async addTrackFallback(track, hopOverride) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      if (!tracks) return false
      const current = tracks[track]
      const existing = [...(current.fallbacks || [])]
      if (existing.length >= 3) {
        setNotice({ level: 'warning', text: '每条轨道最多配置 3 项备用路由。' })
        return false
      }
      const nextHop: FallbackHop = {
        agent: (hopOverride || state.hopDraft).agent,
        model: (hopOverride || state.hopDraft).model || 'auto',
        effort: (hopOverride || state.hopDraft).effort || 'auto',
      }
      const k = hopKey(nextHop)
      if (k === hopKey(current)) {
        setNotice({ level: 'warning', text: '备用路由不可与该轨道主路由三元组重复。' })
        return false
      }
      if (existing.some((h) => hopKey(h) === k)) {
        setNotice({ level: 'warning', text: '该轨道已存在相同的备用路由三元组。' })
        return false
      }
      const nextFallbacks = [...existing, nextHop]
      const ok = await persistRoutingPatch(
        { routing: { tracks: { [track]: { fallbacks: nextFallbacks } } } },
        `已为 ${track} 轨道添加备用：${nextHop.agent}/${nextHop.model}`,
      )
      if (ok) {
        setState({ addingHopTrack: null })
      }
      return ok
    },

    async updateTrackFallback(track, hopIndex, hopOverride) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      if (!tracks) return false
      const current = tracks[track]
      const existing = [...(current.fallbacks || [])]
      if (hopIndex < 0 || hopIndex >= existing.length) return false
      const nextHop: FallbackHop = {
        agent: (hopOverride || state.hopDraft).agent,
        model: (hopOverride || state.hopDraft).model || 'auto',
        effort: (hopOverride || state.hopDraft).effort || 'auto',
      }
      const k = hopKey(nextHop)
      if (k === hopKey(current)) {
        setNotice({ level: 'warning', text: '备用路由不可与该轨道主路由三元组重复。' })
        return false
      }
      if (existing.some((h, i) => i !== hopIndex && hopKey(h) === k)) {
        setNotice({ level: 'warning', text: '该轨道已存在相同的备用路由三元组。' })
        return false
      }
      existing[hopIndex] = nextHop
      const ok = await persistRoutingPatch(
        { routing: { tracks: { [track]: { fallbacks: existing } } } },
        `已更新 ${track} 轨道 备${hopIndex + 1}：${nextHop.agent}/${nextHop.model}`,
      )
      if (ok) {
        setState({ editingHop: null })
      }
      return ok
    },

    async removeTrackFallback(track, hopIndex) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      if (!tracks) return
      const existing = [...(tracks[track]?.fallbacks || [])]
      if (hopIndex < 0 || hopIndex >= existing.length) return
      const [removed] = existing.splice(hopIndex, 1)
      const ok = await persistRoutingPatch(
        { routing: { tracks: { [track]: { fallbacks: existing } } } },
        `已移除 ${track} 轨道备用：${removed.agent}/${removed.model}`,
      )
      if (ok) {
        setState({ editingHop: null })
      }
    },

    async moveTrackFallback(track, hopIndex, delta) {
      const tracks = state.routingTracksDraft || state.config?.routing?.tracks
      if (!tracks) return
      const existing = [...(tracks[track]?.fallbacks || [])]
      const targetIdx = hopIndex + delta
      if (hopIndex < 0 || hopIndex >= existing.length || targetIdx < 0 || targetIdx >= existing.length) return
      const tmp = existing[hopIndex]
      existing[hopIndex] = existing[targetIdx]
      existing[targetIdx] = tmp
      await persistRoutingPatch(
        { routing: { tracks: { [track]: { fallbacks: existing } } } },
      )
    },

    async setGlobalConcurrency(patch) {
      await persistRoutingPatch(
        { routing: { concurrency: patch } },
        patch.overflowPolicy
          ? `全局满并发策略已切换为「${patch.overflowPolicy === 'serial' ? '保守串行' : '同波溢出'}」`
          : (typeof patch.countWaitingAsActive === 'boolean'
            ? `waiting/blocked 计入并发已${patch.countWaitingAsActive ? '开启' : '关闭'}`
            : undefined),
      )
    },

    async setAgentPolicy(agentId, patch) {
      const current: AgentPolicyConfig = state.config?.routing?.agentPolicies?.[agentId] || {
        fallbacks: [],
        maxConcurrent: null,
      }
      const nextPatch: Record<string, unknown> = {
        fallbacks: patch.fallbacks !== undefined ? patch.fallbacks : (current.fallbacks || []),
        maxConcurrent: patch.maxConcurrent !== undefined ? patch.maxConcurrent : (current.maxConcurrent ?? null),
      }
      if (patch.overflowPolicy !== undefined) {
        nextPatch.overflowPolicy = patch.overflowPolicy
      } else if (current.overflowPolicy) {
        nextPatch.overflowPolicy = current.overflowPolicy
      }
      await persistRoutingPatch({
        routing: {
          agentPolicies: {
            [agentId]: nextPatch,
          },
        },
      })
    },

    startAddPolicyFallback(agentId) {
      const known = getKnownAgents(state.agentCatalog, state.config, state.status)
      const other = known.find((a) => a.available && a.id !== agentId)
        || known.find((a) => a.id !== agentId)
        || known[0]
      setState({
        addingPolicyHopAgent: agentId,
        addingHopTrack: null,
        editingHop: null,
        policyHopDraft: defaultHopForAgent(state.agentCatalog, other?.id || 'codex'),
      })
    },

    async addAgentPolicyFallback(agentId, hopOverride) {
      const current = state.config?.routing?.agentPolicies?.[agentId] || {
        fallbacks: [],
        maxConcurrent: null,
      }
      const existing = [...(current.fallbacks || [])]
      if (existing.length >= 3) {
        setNotice({ level: 'warning', text: '每个 Agent 最多配置 3 项全局兜底。' })
        return false
      }
      const nextHop: FallbackHop = {
        agent: (hopOverride || state.policyHopDraft).agent,
        model: (hopOverride || state.policyHopDraft).model || 'auto',
        effort: (hopOverride || state.policyHopDraft).effort || 'auto',
      }
      if (nextHop.agent === agentId && nextHop.model === 'auto') {
        setNotice({ level: 'warning', text: '禁止同 Agent 且 model="auto" 的自环兜底，请选择具体模型或其他 Agent。' })
        return false
      }
      if (existing.some((h) => hopKey(h) === hopKey(nextHop))) {
        setNotice({ level: 'warning', text: `${agentId} 已存在相同的全局兜底项。` })
        return false
      }
      const ok = await persistRoutingPatch(
        {
          routing: {
            agentPolicies: {
              [agentId]: {
                fallbacks: [...existing, nextHop],
                maxConcurrent: current.maxConcurrent ?? null,
                ...(current.overflowPolicy ? { overflowPolicy: current.overflowPolicy } : {}),
              },
            },
          },
        },
        `已为 ${agentId} 添加全局兜底：${nextHop.agent}/${nextHop.model}`,
      )
      if (ok) {
        setState({ addingPolicyHopAgent: null })
      }
      return ok
    },

    async removeAgentPolicyFallback(agentId, hopIndex) {
      const current = state.config?.routing?.agentPolicies?.[agentId]
      if (!current) return
      const existing = [...(current.fallbacks || [])]
      if (hopIndex < 0 || hopIndex >= existing.length) return
      existing.splice(hopIndex, 1)
      await persistRoutingPatch({
        routing: {
          agentPolicies: {
            [agentId]: {
              fallbacks: existing,
              maxConcurrent: current.maxConcurrent ?? null,
              ...(current.overflowPolicy ? { overflowPolicy: current.overflowPolicy } : {}),
            },
          },
        },
      })
    },

    jumpToAgentPolicy(agentId) {
      setState({
        policiesOpen: true,
        expandedPolicyAgent: agentId,
        navigationAnchor: makeAnchor(`policy-${agentId}`),
      })
    },

    async saveDivisionOverride() {
      const division = state.divisionDraftName.trim()
      if (!division) {
        setNotice({ level: 'warning', text: '请选择或输入分工名称。' })
        return
      }
      const nextDivisions = {
        ...(state.config?.routing?.divisions || {}),
        [division]: state.divisionDraftTrack,
      }
      const ok = await persistRoutingPatch(
        { routing: { divisions: nextDivisions } },
        `已设置分工 ${division} → ${state.divisionDraftTrack}`,
      )
      if (ok) {
        setState({ divisionDraftName: '' })
      }
    },

    async removeDivisionOverride(division) {
      await persistRoutingPatch(
        { routing: { divisions: { [division]: null } } },
        `已移除分工 ${division} 的轨道覆写。`,
      )
    },

    prefillRoleOverride(memberKey, suggestion) {
      const cleanKey = memberKey.replace(/^prompt:/, '')
      const existing = state.config?.routing?.agents?.[cleanKey]
      setState({
        activeView: 'routing',
        roleOverridesOpen: true,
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

      await persistRoutingPatch(
        { routing: { agents: { [key]: override } } },
        `已保存角色覆写：${key}`,
      )
    },

    async removeRoleOverride(memberKey) {
      await persistRoutingPatch(
        { routing: { agents: { [memberKey]: null } } },
        `已移除角色覆写：${memberKey}`,
      )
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
                ...(state.status.migrationState || { schemaVersion: 5 }),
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
            ? '已完成冲突备份覆写并重新投影 2 个捆绑技能。'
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

    // ── Status & Cooldowns ─────────────────────────────────────────────────
    async refreshStatus() {
      setState({ statusBusy: true })
      try {
        const snap = await rpc.call<RouterStatusSnapshot>('router.statusRefresh', { forceRefresh: true })
        setState({
          statusBusy: false,
          status: snap,
          nowMs: Date.now(),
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

    openManualBreakForAgent(agentId) {
      const ag = findAgentInfo(state.agentCatalog, agentId)
      const firstModel = ag?.models?.[0]?.id || 'auto'
      setState({
        activeView: 'status',
        navigationAnchor: makeAnchor('cooldowns'),
        manualBreakOpen: true,
        manualBreakAgent: agentId,
        manualBreakScope: 'agent',
        manualBreakModel: firstModel,
      })
    },

    async setCooldown(input) {
      if (input.scope === 'model' && (!input.model || input.model === 'auto')) {
        setNotice({ level: 'warning', text: '单模型冷却必须指定具体的非 auto 模型。' })
        return false
      }
      setState({ cooldownBusy: true })
      try {
        const res = await rpc.call<{
          ok: boolean
          applied: boolean
          skippedReason?: string | null
          error?: string
        }>('router.cooldown.set', {
          agent: input.agent,
          scope: input.scope,
          ...(input.scope === 'model' && input.model ? { model: input.model } : {}),
          reasonKind: 'manual',
          preset: input.preset,
          ...(input.message?.trim() ? { message: input.message.trim() } : {}),
        })
        if (!res?.ok || res?.applied === false) {
          throw new Error(res?.error || res?.skippedReason || '写入冷却失败')
        }
        setState({
          cooldownBusy: false,
          manualBreakOpen: false,
          manualBreakMessage: '',
          nowMs: Date.now(),
        })
        setNotice({
          level: 'warning',
          text: input.scope === 'model'
            ? `已手动熔断单模型：${input.agent} / ${input.model}`
            : `已手动熔断整 Agent：${input.agent}`,
        })
        await refreshStatusQuietly()
        return true
      } catch (err) {
        setState({ cooldownBusy: false })
        setNotice({ level: 'error', text: `熔断失败：${errorMessageOf(err)}` })
        return false
      }
    },

    async clearCooldown(input) {
      setState({ cooldownBusy: true, confirmClearAllCooldowns: false })
      try {
        const res = await rpc.call<{
          ok: boolean
          clearedKeys?: string[]
          remainingCount?: number
          error?: string
        }>('router.cooldown.clear', input as Record<string, unknown>)
        if (!res?.ok) throw new Error(res?.error || '恢复冷却失败')
        setState({
          cooldownBusy: false,
          nowMs: Date.now(),
          ...(state.dispatchFeedback?.kind === 'all_cooled' ? { dispatchFeedback: null } : {}),
        })
        const clearedCount = res.clearedKeys?.length ?? 0
        setNotice({
          level: 'success',
          text: input.all
            ? `已全部恢复 ${clearedCount} 项冷却熔断。`
            : `已立即恢复路由冷却${input.key ? `（${input.key}）` : ''}。`,
        })
        await refreshStatusQuietly()
        return true
      } catch (err) {
        setState({ cooldownBusy: false })
        setNotice({ level: 'error', text: `恢复冷却失败：${errorMessageOf(err)}` })
        return false
      }
    },
  }

  return controller
}
