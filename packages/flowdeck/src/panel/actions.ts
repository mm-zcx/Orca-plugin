/**
 * packages/flowdeck/src/panel/actions.ts
 *
 * Typed action contract binding pure VNode views/components to Store + FlowDeckRpcClient.
 */
import type {
  BoardStateFilter,
  EnvSectionId,
  MapArchiveMode,
  MapTicketStatusFilter,
  PopoverId,
  PrimaryTabId,
  WorkRouteFilterId,
} from './store.ts'
import type {
  LeanCodingLevel,
  TrackId,
  WorkspaceIsolation,
} from '../../../../plugins/flowdeck/src/orca-types.ts'

export interface FlowDeckPanelActions {
  // Navigation & shell
  switchTab(tab: PrimaryTabId): void
  togglePopover(popover: Exclude<PopoverId, null>): void
  closePopover(): void
  toggleEnvSettings(): void
  openEnvSection(section: EnvSectionId): void
  closeSubview(): void
  openNewDemand(): void
  openConfirmDispatch(ticketKey: string): void
  openMapOrchestration(): void
  openStatusTarget(target: 'workroute#gates' | 'routing#cooldowns' | 'workroute#active' | 'board'): void

  // Workspace & onboarding & coexistence
  toggleWorkspacePin(): void
  selectWorkspace(cwd: string): void
  refreshSnapshot(): void
  dismissCoexistence(): void
  confirmPostMigration(): void
  dismissOnboarding(): void
  updateWorkspaceSmartRouting(value: 'inherit' | 'true' | 'false'): void
  updateWorkspaceAgent(agent: string): void
  updateWorkspaceLeanCoding(value: 'inherit' | 'true' | 'false'): void
  updateWorkspaceLeanCodingLevel(value: 'inherit' | LeanCodingLevel): void

  // Board & Demand & Confirm Dispatch
  setBoardQuery(query: string): void
  setBoardStateFilter(filter: BoardStateFilter): void
  quickDispatch(ticketKey: string): void
  setDemandField(field: 'title' | 'body' | 'trackOverride' | 'roleOverride' | 'isolationOverride', value: string): void
  submitDemand(): void
  retryCreatedDemandDispatch(ticketKey: string): void
  pickConfirmHop(hopIndex: number): void
  setConfirmDraft(patch: {
    surface?: 'auto' | 'chat' | 'terminal'
    isolation?: WorkspaceIsolation
    roleKey?: string
    agentOverride?: string
    leanCodingLevel?: LeanCodingLevel | ''
  }): void
  submitConfirmDispatch(): void
  dismissDispatchBanner(): void
  dismissToast(id: string): void

  // Map V2 & orchestration & ticket detail
  setMapArchiveMode(mode: MapArchiveMode): void
  selectMapContainer(containerId: string): void
  setMapStatusFilter(filter: MapTicketStatusFilter): void
  refreshMapDetail(): void
  openTicketDetail(ticketKey: string, sourceTab?: 'board' | 'map-v2'): void
  refreshTicketDetail(): void
  setMapTicketAgent(ticketKey: string, agent: string): void
  setMapTicketAssignment(ticketKey: string, assignmentValue: string): void
  launchMapCoordinator(): void
  redispatchMapTicket(
    ticketKey: string,
    target: { readonly runId: string; readonly taskId?: string; readonly dispatchId?: string },
  ): void
  toggleMapSkillFollowUp(ticketKey: string | null): void
  setMapSkillFollowUpDraft(patch: { readonly skillKey?: string; readonly text?: string }): void
  sendMapWorkerSkillFollowUp(
    ticketKey: string,
    target: { readonly runId: string; readonly dispatchId: string },
  ): void

  // WorkRoute & Orchestration & L4 Code Hygiene
  syncRuntimeFromWorker(
    cwd?: string,
    opts?: {
      readonly orchestration?: boolean
      readonly reconcile?: boolean
      readonly clearFirst?: boolean
      readonly reason?: string
    },
  ): Promise<void>
  retryWorkRouteSync(): void
  takeOverTicket(ticketKey: string, origin: 'board' | 'map-v2' | 'detail' | 'workroute'): void
  setWorkRouteFilter(filter: WorkRouteFilterId): void
  toggleWorkRouteStrip(): void
  toggleHygieneStrip(): void
  refreshHygiene(): void
  resolveGate(gateId: string, runId: string, optionText: string): void
  focusTicketSession(ticketKey: string, terminalId?: string, workspaceId?: string): void
  resumeTicketSession(ticketKey: string, workspaceId?: string): void
  reopenTicketWorkspace(ticketKey: string, workspaceId?: string): void
  reopenTicketNewSession(ticketKey: string, workspaceId?: string): void
  dismissTicketRecord(ticketKey: string): void
  releaseTicketRecord(ticketKey: string): void
  openPrChecks(workspaceId?: string): void
  readOrchestrationWorker(dispatchId: string): void
  stopOrchestrationWorker(dispatchId: string): void
  releaseOrchestrationWorker(dispatchId: string): void
  pinCoordinatorEngine(runId: string, pinned: boolean): void
  handoverCoordinatorNow(runId: string, targetAgent?: string): void
  resendCoordinatorHandoff(runId: string): void
  closeWorkerPreview(): void
  toggleWorkRouteMenu(key: string): void
  closeWorkRouteMenu(): void
  requestConfirmDanger(req: {
    readonly kind: 'stop-worker' | 'dismiss-ticket'
    readonly targetId: string
    readonly title: string
    readonly detail: string
  }): void
  cancelConfirmDanger(): void
  confirmPendingDanger(): void
  toggleFinishedTickets(): void
  toggleLegacyRuns(): void
  locateCoordinatorRun(runId: string): void
  clearLocatedTarget(): void

  // Routing, Cooldowns, Concurrency & Role Roster
  toggleMasterSmartRouting(): void
  autoRecommendTracks(): void
  toggleFidelityBanner(): void
  adjustConcurrencyPreview(agentId: string, delta: number): void
  toggleManualBreak(): void
  setManualBreakField(field: 'agent' | 'scope' | 'model' | 'durationMin', value: string | number): void
  confirmManualBreak(): void
  recoverCooldown(key: string): void
  toggleTrackEdit(track: TrackId): void
  setTrackPrimaryAgent(track: TrackId, agent: string): void
  setTrackHop(track: TrackId, hopIndex: number, patch: { agent?: string; model?: string; effort?: string }): void
  toggleCapsCard(): void
  setOverflowPolicy(policy: 'spillover' | 'serial'): void
  setAgentMaxConcurrent(agentId: string, cap: number | null): void
  toggleRoster(): void
  refreshRoster(): void
  togglePackSource(sourceId: string): void
  setRosterQuery(query: string): void
  setRoleTrack(roleKey: string, track: TrackId): void
  renameDepartment(departmentId: string, name: string): void
  setDepartmentScope(departmentId: string, scopeTerms: string[], scopeTermsEn: string[]): void
  openDepartmentScopeEditor(departmentId: string): void
  updateDepartmentScopeDraft(patch: { zh?: string; en?: string }): void
  closeDepartmentScopeEditor(): void
  dissolveDepartment(departmentId: string): void
  moveMemberSkill(memberKey: string, targetDepartmentId: string | null): void

  // Skills, Env & Settings & Lean Coding Module
  runQuickSkill(skillName: string): void
  setQuickSkillQuery(query: string): void
  openQuickSkillDoc(skillName: string): void
  setQuickSkillDocLang(lang: 'zh' | 'en'): void
  closeQuickSkillDoc(): void
  syncSkills(): void
  setSkillLang(lang: 'zh' | 'en'): void
  cleanLegacySkillManifests(): void
  runChecks(): void
  applyRulesOptIn(action: 'write' | 'remove' | 'migrate_legacy'): void
  toggleLeanCodingModule(): void
  setGlobalLeanCodingLevel(level: LeanCodingLevel): void
  toggleBandBridge(): void
  syncLeanCodingRules(): void
  removeLeanCodingRules(): void
  setGlobalDispatch(patch: {
    agent?: string
    launchSurface?: 'auto' | 'chat' | 'terminal'
    workspaceIsolation?: WorkspaceIsolation
  }): void
  refreshUsageKeyStatus(): void
  saveUsageKey(key: string | null): void
  copyText(text: string, label?: string): void
  simulateUninstallLegacy(): void
}
