/**
 * packages/flowdeck/src/panel/actions.ts
 *
 * Typed action contract binding pure VNode views/components to Store + FlowDeckRpcClient.
 */
import type {
  EnvSectionId,
  PopoverId,
  PrimaryTabId,
  WorkRouteFilterId,
} from './store.ts'
import type {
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

  // Board & Demand & Confirm Dispatch
  setBoardQuery(query: string): void
  quickDispatch(ticketKey: string): void
  setDemandField(field: 'title' | 'body' | 'trackOverride' | 'roleOverride' | 'isolationOverride', value: string): void
  submitDemand(): void
  pickConfirmHop(hopIndex: number): void
  setConfirmDraft(patch: {
    surface?: 'auto' | 'chat' | 'terminal'
    isolation?: WorkspaceIsolation
    roleKey?: string
    agentOverride?: string
  }): void
  submitConfirmDispatch(): void
  dismissDispatchBanner(): void

  // Map orchestration
  setMapTicketAgent(ticketKey: string, agent: string): void
  launchMapCoordinator(): void

  // WorkRoute & Orchestration
  setWorkRouteFilter(filter: WorkRouteFilterId): void
  toggleWorkRouteStrip(): void
  resolveGate(gateId: string, runId: string, optionText: string): void
  focusTicketSession(ticketKey: string, terminalId?: string, workspaceId?: string): void
  resumeTicketSession(ticketKey: string, workspaceId?: string): void
  openPrChecks(workspaceId?: string): void
  readOrchestrationWorker(dispatchId: string): void
  stopOrchestrationWorker(dispatchId: string): void
  releaseOrchestrationWorker(dispatchId: string): void
  closeWorkerPreview(): void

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
  togglePackSource(sourceId: string): void
  setRosterQuery(query: string): void
  setRoleTrack(roleKey: string, track: TrackId): void

  // Skills, Env & Settings
  runQuickSkill(skillName: string): void
  syncSkills(): void
  setSkillLang(lang: 'zh' | 'en'): void
  cleanLegacySkillManifests(): void
  runChecks(): void
  applyRulesOptIn(action: 'write' | 'remove' | 'migrate_legacy'): void
  setGlobalDispatch(patch: {
    agent?: string
    launchSurface?: 'auto' | 'chat' | 'terminal'
    workspaceIsolation?: WorkspaceIsolation
  }): void
  copyText(text: string, label?: string): void
  simulateUninstallLegacy(): void
}
