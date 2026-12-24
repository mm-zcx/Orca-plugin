// Unified TypeScript contract types for Orca FlowDeck v1.0 (Workbench + Smart Routing + Migration + Orchestration).
import type { SkillInstallStatus, SkillLang, SkillListEntry } from './flowdeck-contract.d.ts'
export type { SkillInstallStatus, SkillLang, SkillListEntry }

// ---------------------------------------------------------------------------
// 1. Unified Config v1 & 5-Level Resolution Types (ADR-0008 §3.2)
// ---------------------------------------------------------------------------

export type TrackId = 'deep' | 'balanced' | 'execution'
export type TrackKey = TrackId
export type LaunchSurface = 'auto' | 'chat' | 'terminal'
export type LaunchSurfaceSetting = LaunchSurface
export type DeliveryMode = 'auto' | 'new-terminal' | 'ticket-worktree'
export type DeliveryModeSetting = DeliveryMode
export type WorkspaceIsolation = 'current' | 'new-child'
export type WorktreeMode = WorkspaceIsolation
export type OverflowPolicy = 'spillover' | 'serial'
export type EffortLevel = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type LeanCodingLevel = 'off' | 'lite' | 'full' | 'ultra'
export type ActiveLeanCodingLevel = 'lite' | 'full' | 'ultra'

export interface FlowDeckLeanCodingConfig {
  defaultLevel?: LeanCodingLevel
  bandBridge?: boolean
}

export type ObservationCoverageState = 'observed' | 'partial' | 'unobserved'

export type ObservationCoverageReason =
  | 'local_git_and_hook'
  | 'git_only_no_test_hook'
  | 'diff_truncated'
  | 'non_git_workspace'
  | 'remote_host_skipped'
  | 'module_disabled'
  | 'external_claude_band_only'

export type CodeHygieneTestState = 'none' | 'pass' | 'fail' | 'stale'

export interface CodeHygieneDanglingCaller {
  symbol: string
  file: string
  line: number
}

export interface ExternalBandSummary {
  sourceLabel: 'External Ponytail Ledger (Claude Code only)'
  projectKey: string
  costUsd: number | null
  tokensTotal: number | null
  tokensOutput: number | null
  agentMinutes: number | null
  twelveWeekSummary: {
    sessions: number
    activeWeeks: number
  }
  boardHtmlPath: string | null
}

export interface CodeHygieneSnapshot {
  workspacePath: string
  computedAt: number
  level: LeanCodingLevel
  coverage: {
    state: ObservationCoverageState
    reasons: ObservationCoverageReason[]
    gitObserved: boolean
    testsObserved: boolean
    externalBandObserved: boolean
  }
  reuse: {
    reusePct: number | null
    reused: number | null
    created: number | null
  }
  callers: {
    openCount: number | null
    locations: CodeHygieneDanglingCaller[]
  }
  tests: {
    state: CodeHygieneTestState | null
    passed?: number
    failed?: number
    updatedAt?: number
  }
  debt: {
    shortcutCount: number | null
    noTriggerCount: number | null
  }
  externalBand?: ExternalBandSummary | null
}

export interface ExternalPonytailCoexistenceStatus {
  detected: boolean
  unmanagedSkills: string[]
  claudeHooksDetected: boolean
  bandDirDetected: boolean
  bandDirPath: string | null
  checkedAt: number
}

export type LeanCodingRulesStatus =
  | 'present'
  | 'absent'
  | 'outdated'
  | 'stale_disabled'
  | 'malformed'

export interface FallbackHop {
  agent: string
  model: string
  effort: string
}

export interface TrackProfile {
  agent: string | 'inherit'
  model: string | 'auto' | 'inherit'
  effort: string | 'auto' | 'inherit'
  workspaceIsolation: WorkspaceIsolation | 'inherit'
  fallbacks: FallbackHop[]
}

export interface RoleOverride {
  track?: TrackId
  agent?: string
  model?: string
  effort?: string
  workspaceIsolation?: WorkspaceIsolation
  fallbacks?: FallbackHop[]
}

export interface AgentPolicy {
  fallbacks: FallbackHop[]
  maxConcurrent: number | null
  overflowPolicy?: OverflowPolicy
}

export interface PromptSource {
  id: string
  mode: 'snapshot' | 'link'
  enabled: boolean
  path?: string
  snapshotDir?: string
  label?: string
  namespace?: string
}

export interface FlowDeckConfigV1 {
  version: 1
  modules: {
    smartRouting: boolean
    leanCoding?: boolean
  }
  leanCoding?: FlowDeckLeanCodingConfig
  dispatch: {
    agent: string
    model: string
    effort: string
    launchSurface: LaunchSurface
    deliveryMode: DeliveryMode
    workspaceIsolation: WorkspaceIsolation
  }
  routing: {
    autoInitialized: boolean
    tracks: Record<TrackId, TrackProfile>
    divisions: Record<string, TrackId>
    agents: Record<string, RoleOverride>
    agentPolicies: Record<string, AgentPolicy>
    concurrency: {
      overflowPolicy: OverflowPolicy
      countWaitingAsActive: boolean
    }
  }
  prompts: {
    fallbackMode: 'always-include'
    sources: PromptSource[]
  }
}

export interface WorkspaceDispatchPresetV1 {
  workspacePath: string
  smartRouting?: boolean
  leanCoding?: boolean
  leanCodingLevel?: LeanCodingLevel
  agent?: string
  model?: string
  effort?: string
  launchSurface?: LaunchSurface
  deliveryMode?: DeliveryMode
  defaultMode?: DeliveryMode
  workspaceIsolation?: WorkspaceIsolation
  autoFocus?: boolean
  baseBranch?: string
  updatedAt: number
}

export type WorkspaceDispatchOverride = WorkspaceDispatchPresetV1

export interface WorkspaceDispatchPresetPatch {
  smartRouting?: boolean | null
  leanCoding?: boolean | null
  leanCodingLevel?: LeanCodingLevel | null | ''
  agent?: string | null
  model?: string | null
  effort?: EffortLevel | null
  launchSurface?: LaunchSurface | null | ''
  deliveryMode?: DeliveryMode | null | ''
  defaultMode?: DeliveryMode | null | ''
  workspaceIsolation?: WorkspaceIsolation | null | ''
  autoFocus?: boolean | null
  baseBranch?: string | null
}

export interface WorkspacePresetEffectiveValues {
  smartRouting: boolean
  smartRoutingSource: 'workspace' | 'global'
  leanCoding: boolean
  leanCodingSource: 'workspace' | 'global'
  leanCodingLevel: LeanCodingLevel
  leanCodingLevelSource: 'workspace' | 'global' | 'disabled'
  agent: string
  agentSource: AgentEffectiveSource
  model: string
  effort: string
  launchSurface: LaunchSurface
  deliveryMode: DeliveryMode
  workspaceIsolation: WorkspaceIsolation
}

export interface WorkspacePresetGetRequest {
  cwd?: string
  workspaceId?: string
}

export interface WorkspacePresetGetResult {
  ok: boolean
  cwd: string
  prefKey: string
  preset: WorkspaceDispatchPresetV1 | null
  effective: WorkspacePresetEffectiveValues
  error?: string
}

export interface WorkspacePresetSetRequest {
  cwd?: string
  workspaceId?: string
  patch: WorkspaceDispatchPresetPatch
}

export interface WorkspacePresetSetResult {
  ok: boolean
  cwd: string
  prefKey: string
  preset: WorkspaceDispatchPresetV1 | null
  deleted: boolean
  effective: WorkspacePresetEffectiveValues
  error?: string
}

// ---------------------------------------------------------------------------
// 2. Host Classification, Runtime Capabilities & Cross-Hop Fidelity (ADR-0009)
// ---------------------------------------------------------------------------

/** Five-level host classification (fixing Orca 1.4.315 `relayed-wsl:` gap). */
export type HostKind = 'local' | 'relayed-wsl' | 'wsl' | 'paired-server' | 'ssh'

export interface EnvironmentCapability {
  hostKind: HostKind
  hostId: string
  serverName?: string | null
  workspacePath: string | null
  isGitRepo: boolean
  quickDispatchAllowed: boolean
  canScanLocalManifest: boolean
  canScanLocalL3Prompts: boolean
  manifestUnavailableReason: string | null
  degradedCapabilities: string[]
  prohibitedClaims: string[]
}

export interface OrcaRuntimeCapabilities {
  orcaVersion: string | null
  hostApiVersion: string | null
  probedAt: number
  probeSucceeded: boolean
  capabilities: ReadonlySet<string>
  features: {
    orchestrationContractV1: boolean
    workerLaunchPrefsV1: boolean
    workerAutoReleaseV1: boolean
    chatLineageV1: boolean
    agentLaunchSurfaceV1: boolean
    dshModelV1: boolean
    opencode2ResumeV1: boolean
    hostChatLaunchApi: boolean
    hostOrchestrationApi: boolean
  }
}

export interface FidelityAdjustment {
  taskId?: string
  hopIndex?: number
  agent?: string
  field: string
  requested: string
  effective: string
  reason: string
  actionHint: string
}

// ---------------------------------------------------------------------------
// 3. Smart Routing, Concurrency, Cooldowns & Role Roster Types
// ---------------------------------------------------------------------------

export type RoutingDecision =
  | 'primary'
  | 'spilled_over'
  | 'failover_prelaunch'
  | 'serialized_policy'
  | 'serialized_all_full'
  | 'degraded_all_cooled'
  | 'unavailable_all'

export interface HopSkipReason {
  hopIndex: number
  agent: string
  model: string
  effort: string
  reason: 'unavailable' | 'cooled_agent' | 'cooled_model' | 'cap_full' | 'prelaunch_refused'
  detail: string
  cooldownRemainingMs?: number | null
}

export type CooldownReasonKind =
  | 'usage_limit'
  | 'rate_limit_429'
  | 'model_unavailable'
  | 'auth_or_billing'
  | 'cli_missing'
  | 'manual'

export interface CooldownEntry {
  key: string
  scope: 'agent' | 'model'
  agent: string
  model: string | null
  reasonKind: CooldownReasonKind
  source: 'auto_structured' | 'auto_prelaunch' | 'manual'
  expiresAt: number | null
  remainingMs: number | null
  consecutiveHits?: number
  resetsAtSource?: 'provider' | 'backoff' | 'fixed' | 'manual' | null
  message: string
}

export interface CooldownsSummary {
  activeCount: number
  earliestExpiresAt: number | null
  entries: CooldownEntry[]
}

export interface AgentConcurrencyStats {
  working: number
  starting: number
  waiting: number
  active: number
  cap: number | null
  remaining: number | null
}

export interface ConcurrencyReport {
  probedAt: number
  countWaitingAsActive: boolean
  byAgent: Record<string, AgentConcurrencyStats>
  omittedHostIds: string[]
  sourceErrors?: Array<{ source: string; error: string }>
  remoteConcurrencyUncounted?: boolean
}

export interface AvailableAgentHealth {
  id: string
  available: boolean
  health: 'ready' | 'cap_full' | 'cooled' | 'partially_cooled' | 'unavailable'
}

export interface CandidateHopStatus {
  hopIndex: number
  sourceLayer: 'primary' | 'role-override' | 'track' | 'agent-policy' | string
  agent: string
  model: string
  effort: string
  effectiveCliModel: string | null
  effectiveCliEffort: string | null
  surface: string | null
  status: 'eligible' | 'unavailable' | 'cooled_agent' | 'cooled_model' | 'cap_full'
  cap: number | null
  usedAtCheck: number
  cooldownRemainingMs: number | null
  cooldownKey: string | null
  cooldownExpiresAt: number | null
  availabilityWarning?: string | null
  fidelityAdjustments?: FidelityAdjustment[]
}

export interface FailoverDisclosure {
  switched: true
  stage: 'preflight' | 'prelaunch'
  from: { agent: string; model: string; effort: string }
  to: { agent: string; model: string; effort: string; hopIndex: number; surface: string | null }
  reasonCode: 'cooled_agent' | 'cooled_model' | 'cap_full' | 'unavailable' | 'prelaunch_refused'
  reasonSummary: string
  skippedHops: HopSkipReason[]
  cooldownKey?: string | null
}

export interface QuickDispatchAttempt {
  hopIndex: number
  agent: string
  model: string
  ok: boolean
  code: string | null
  errorClass: string | null
}

export interface OrcaModelInfo {
  id: string
  resolvedModel: string
  label: string
  description: string
  isDefault: boolean
  defaultEffort: string | null
  efforts: Array<{ value: string; label: string }>
  chatEfforts?: Array<{ value: string; label: string }>
  effortsKnown?: boolean
}

export interface OrcaAgentInfo {
  id: string
  name: string
  isDefault: boolean
  available: boolean
  unavailableReason: string | null
  supportsModel: boolean
  models: OrcaModelInfo[]
}

export interface OrcaAgentCatalog {
  probedAt: number
  source: string
  agents: OrcaAgentInfo[]
}

export interface MemberSummary {
  key: string
  roleKey?: string
  slug: string
  name: string
  division: string
  description: string
  whenToUse?: string
  origin: string
  layer?: 'L0' | 'L1' | 'L2' | 'L3' | string
  implementation: boolean
  recommendedTrack: TrackId
  recommendedAgent: string
  recommendedModel: string
  recommendedEffort: string
  workspaceIsolation: WorkspaceIsolation
  writeTools: boolean
  personaBytes?: number
  availabilityWarning?: string | null
}

export interface DivisionSummary {
  name: string
  label: string
  labelEn: string | null
  tagline: string | null
  count: number
}

export type TicketAssignmentKind = 'default' | 'department' | 'member_skill'
export type TicketAssignmentSource = 'explicit' | 'department_scope' | 'default'

export interface DepartmentMemberEntry {
  key: string
  name: string
  scope?: string
  path?: string
}

export interface DepartmentDefinition {
  id: string
  roleKey: string
  name: string
  scopeTerms: readonly string[]
  /** English scope terms matched in addition to `scopeTerms` (either group hitting counts as a hit). */
  scopeTermsEn?: readonly string[]
  members: readonly DepartmentMemberEntry[]
}

export interface DepartmentIndex {
  schemaVersion: 1
  departments: readonly DepartmentDefinition[]
  other: readonly DepartmentMemberEntry[]
}

export interface MemberSkillSummary {
  key: string
  name: string
  departmentId: string | null
  departmentName: string
  scope: string
  path: string
  origin: string
  personaBytes: number
}

export interface WorkspaceManifestSummary {
  injected?: boolean
  fileCount?: number
  truncated?: boolean
  source?: string
  reason?: string
}

export type PlanPrincipleId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8'
export type PlanPrincipleSeverity = 'blocking' | 'warning'
export type PlanPrincipleStatus = 'pass' | 'warning' | 'blocking'

export interface PlanPrincipleItem {
  readonly id: PlanPrincipleId
  readonly name: string
  readonly severity: PlanPrincipleSeverity
  readonly status: PlanPrincipleStatus
  readonly summary: string
  readonly details: readonly string[]
  readonly ticketKeys: readonly string[]
  readonly quickFixHint?: string | null
}

export interface PlanPrincipleChecklistResult {
  readonly passed: boolean
  readonly hasBlocking: boolean
  readonly blockingCount: number
  readonly warningCount: number
  readonly passedCount: number
  readonly summaryLine: string
  readonly items: readonly PlanPrincipleItem[]
}

export type DependencyEdgeKind = 'artifact_dependency' | 'avoid_same_file_conflict'

export interface PlanDependencyEdge {
  readonly from: string
  readonly to: string
  readonly kind: DependencyEdgeKind
  readonly label: '要它的成果' | '避免同时改同一处'
  readonly reason?: string
}

export interface PlanRunRecord {
  readonly schemaVersion: 1
  readonly runId: string | null
  readonly planId: string
  readonly coordinatorSessionId: string | null
  readonly coordinatorChatRef?: string | null
  readonly coordinatorAgent: string
  readonly hopIndex: number
  readonly generation: number
  readonly integrationBranch: string
  readonly baseCommit: string | null
  readonly decisionTaskTitle: string
  readonly startedAt: string
  readonly pinned?: boolean
  readonly pinnedAgent?: string | null
  readonly lastFailoverAt?: string | null
}

export interface CoordinatorHandoffTaskSummary {
  readonly total: number
  readonly completed: number
  readonly failed: number
  readonly open: number
}

export interface CoordinatorHandoffOpenGate {
  readonly id: string
  readonly taskId: string
  readonly question: string
  readonly options?: readonly string[]
}

export interface CoordinatorHandoffRecord {
  readonly runId: string
  readonly planId: string
  readonly generation: number
  readonly fromChat: string
  readonly toChat: string
  readonly fromAgent?: string
  readonly toAgent?: string
  readonly fromHopIndex?: number
  readonly toHopIndex?: number
  readonly reasonCode: string
  readonly resetsAt: string | null
  readonly at: string
  readonly tasksSummary: CoordinatorHandoffTaskSummary
  readonly openGates: readonly CoordinatorHandoffOpenGate[]
  readonly trigger?: 'auto' | 'manual' | 'resend'
  readonly resendAttempt?: number
  readonly errorDetail?: string | null
}

export interface CoordinatorHandoffFile {
  readonly schemaVersion: 1
  readonly runId: string
  readonly planId: string
  readonly handoffs: readonly CoordinatorHandoffRecord[]
}

export type CoordinatorFailoverState =
  | 'active'
  | 'succeeded'
  | 'uncertain_attention'
  | 'chain_exhausted'
  | 'pinned_blocked'
  | 'successor_start_failed'

export interface CoordinatorFailedOverChatSummary {
  readonly chatRef: string
  readonly agent: string | null
  readonly title: string
  readonly failedOverAt?: number
  readonly statusLabel: '已故障转移'
}

export interface CoordinatorFailoverSummary {
  readonly state: CoordinatorFailoverState
  readonly generation: number
  readonly coordinatorAgent: string
  readonly hopIndex: number
  readonly pinned: boolean
  readonly reasonCode?: string | null
  readonly resetsAt?: string | null
  readonly message?: string | null
  readonly fromAgent?: string | null
  readonly toAgent?: string | null
  readonly fromChatRef?: string | null
  readonly toChatRef?: string | null
  readonly updatedAt?: string | null
  readonly resendCount?: number
  readonly availableEngines?: readonly string[]
  readonly failedOverChats?: readonly CoordinatorFailedOverChatSummary[]
}

// ---------------------------------------------------------------------------
// 4. Demand Auto-Dispatch & Pre-Computed Plan Types (ADR-0009 §2-§3)
// ---------------------------------------------------------------------------

export interface DemandTicketInput {
  ticketKey: string
  title: string
  body?: string
  labels?: string[]
  parentKey?: string | null
  blockedBy?: string[]
  deps?: string[]
  url?: string
  files?: string[]
  declaredChecks?: string | readonly string[]
  installDepsCommand?: string
  activeTaskCount?: number
  track?: TrackId
  roleKey?: string
  ticketKind?: 'spec' | 'map'
  agent?: string
  model?: string
  effort?: string
  workspaceIsolation?: WorkspaceIsolation
  enableWriteTools?: boolean
}

export interface DemandPlanRequest {
  cwd?: string
  workspaceId?: string
  objective: string
  tickets: DemandTicketInput[]
  forceOrchestration?: boolean
  workspaceIsolation?: WorkspaceIsolation
  integrationBranch?: string
  baseCommit?: string
  concurrencyCeiling?: number
  installDepsCommand?: string
  activeTasksByTicket?: Readonly<Record<string, number>>
  coordinatorAgent?: string
  coordinatorModel?: string
  coordinatorEffort?: string
  leanCodingLevel?: LeanCodingLevel
}

export interface DemandPlannedTaskSummary {
  ticketKey: string
  title: string
  wave: number
  track: TrackId
  trackSource: 'explicit' | 'label' | 'keyword' | 'context_default'
  roleKey: string
  roleName: string
  roleMatchSource: 'explicit' | 'department_scope' | 'default' | 'bm25f_top1' | 'track_default_fallback'
  assignmentKind?: TicketAssignmentKind
  assignmentSource?: TicketAssignmentSource
  assignmentReason?: string
  departmentId?: string | null
  departmentName?: string | null
  matchedScopeTerms?: string[]
  writeTools?: boolean
  workspaceIsolation: WorkspaceIsolation
  escalatedWorktreeCollision?: boolean
  escalatedWriteConflict?: boolean
  selectedAgent: string
  selectedModel: string
  selectedEffort: string
  hopIndex: number
  routingDecision: RoutingDecision
  candidatesStatus: CandidateHopStatus[]
  skipReasons: HopSkipReason[]
  fidelityAdjustments: FidelityAdjustment[]
  manifestSummary?: WorkspaceManifestSummary | null
  specPath?: string
}

export interface DemandPlanResult {
  ok: boolean
  status: 'planned' | 'plan_blocked' | 'cycle_detected' | 'fail_closed_remote' | 'invalid_input' | 'failed'
  executionPath: 'path_a' | 'path_b'
  smartRoutingEffective: boolean
  effectiveLeanLevel?: LeanCodingLevel
  hostKind: HostKind
  planId?: string
  planDir?: string
  coordinatorPackPath?: string
  planJsonPath?: string
  coordinatorPrompt?: string
  integrationBranch?: string
  baseCommit?: string | null
  concurrencyCeiling?: number
  decisionTaskTitle?: string
  dependencyEdges?: PlanDependencyEdge[]
  principleChecklist?: PlanPrincipleChecklistResult
  coordinatorCandidate?: {
    agent: string
    model: string
    effort: string
    hopIndex: number
    routingDecision: RoutingDecision
    failoverDisclosure?: FailoverDisclosure | null
    candidatesStatus?: CandidateHopStatus[]
  }
  waves?: string[][]
  tasks?: DemandPlannedTaskSummary[]
  writeConflictSerializationEdges?: Array<{ from: string; to: string; reason: string }>
  concurrencySerializationEdges?: Array<{ from: string; to: string; reason: string }>
  cycleNodes?: string[]
  requiresConfirmation?: boolean
  message?: string
}

export interface DemandDispatchRequest extends DemandPlanRequest {
  planId?: string
  surface?: LaunchSurface
  autoFocus?: boolean
  bypassAutoFailover?: boolean
  forceBypassConcurrency?: boolean
  clearCooldownBeforeLaunch?: boolean
}

export interface DemandDispatchResult {
  ok: boolean
  status:
    | 'dispatched'
    | 'launched'
    | 'plan_blocked'
    | 'requires_confirmation'
    | 'uncertain_halted'
    | 'cycle_detected'
    | 'fail_closed_remote'
    | 'failed'
  executionPath: 'path_a' | 'path_b'
  planId?: string
  coordinatorPackPath?: string
  integrationBranch?: string
  baseCommit?: string | null
  runJsonPath?: string
  principleChecklist?: PlanPrincipleChecklistResult
  chatRef?: string
  chatTitle?: string
  terminalId?: string
  workspaceId?: string
  launchKind?: 'chat' | 'terminal'
  failoverDisclosure?: FailoverDisclosure | null
  escalatedWorktreeNotice?: string | null
  requiresConfirmation?: boolean
  uncertain?: boolean
  attemptedHops?: QuickDispatchAttempt[]
  candidatesStatus?: CandidateHopStatus[]
  message?: string
}

// ---------------------------------------------------------------------------
// 5. Legacy Migration, Coexistence & Explicit Rules Opt-In (ADR-0008 §4)
// ---------------------------------------------------------------------------

export interface LegacySourceMigrationReport {
  detected: boolean
  resolvedDir: string | null
  migratedItems: string[]
  skippedItems: string[]
  warnings: string[]
}

export interface FlowDeckMigrationState {
  schemaVersion: 1
  completedAt: string
  sources: {
    mattpocockDeck: LegacySourceMigrationReport
    teamAgentRouter: LegacySourceMigrationReport
    skillsManifest: {
      mergedFromDeck: boolean
      mergedFromTar: boolean
      preservedUserEdits: string[]
    }
  }
}

export interface LegacyCoexistenceStatus {
  legacyDeckInstalled: boolean
  legacyTarInstalled: boolean
  detectedPlugins: Array<{ id: 'mattpocock-deck' | 'team-agent-router'; source: 'plugins-lock' | 'ipc-probe' }>
  uninstallCommands: string[]
  dismissedForSession: boolean
  canCleanLegacySkillManifests: boolean
  legacySkillManifestPaths: string[]
}

export interface FlowDeckMigrationStatusData {
  migrationState: FlowDeckMigrationState | null
  coexistence: LegacyCoexistenceStatus
  needsPostMigrationConfirmation: boolean
}

export interface MigrationDismissCoexistenceResult {
  ok: boolean
  dismissedForSession: boolean
}

export interface CleanLegacySkillManifestsResult {
  ok: boolean
  removedPaths: string[]
  skippedReasons: string[]
}

export interface RulesOptInRequest {
  action: 'status' | 'write' | 'remove' | 'migrate_legacy'
  cwd?: string
  workspacePath?: string
}

export interface RulesOptInResult {
  ok: boolean
  status: 'present' | 'absent' | 'legacy_tar_present' | 'outdated_smart_routing' | 'malformed' | 'written' | 'removed' | 'error'
  filePath?: string
  smartRoutingMode?: boolean
  hasLegacyTarBlock?: boolean
  message?: string
}

// ---------------------------------------------------------------------------
// 6. Workbench, Delivery, Worktree, Skills, Onboarding, WorkRoute & Orchestration
// ---------------------------------------------------------------------------

export type ChangedDomain = 'snapshot' | 'checks' | 'labelColors' | 'notifications' | 'skills' | 'routing' | 'config'
export type DeliverMode = 'launch' | 'type'
export type DeliverStrategy = 'quick' | 'confirm' | 'auto' | 'new-terminal' | 'ticket-worktree'
export type DeliverTransport = 'T1' | 'T2' | 'T3a' | 'T3b' | 'T3c'
export type FocusOutcome = 'focused' | 'preempted' | 'unavailable' | 'terminal_exited' | 'failed'
export type ConfirmRequiredReason =
  | 'needs_input'
  | 'multiline_relay_unavailable'
  | 'relay_failed'
  | 'remote_over_cap'
  | 'busy_terminal'
  | 'no_target'
  | 'all_hops_cooled'
  | 'all_hops_full'

export interface LocalOrcaWorkspace {
  id: string
  name: string
  path: string
  branch: string | null
  kind: 'worktree' | 'folder'
  projectId: string | null
  hostId?: string | null
}

export interface DeliverTerminalItem {
  id: string
  title: string
}

export type WorktreeConcurrencyLevel = 'none' | 'warn' | 'high'

export interface TicketWorktreeEntry {
  workspaceId: string
  name: string
  branch: string
  path?: string
}

export interface DeliverTargetsData {
  cwd: string | null
  workspaceId: string | null
  hostKind?: HostKind
  modes: DeliverMode[]
  defaultMode: DeliverMode
  deliveryMode: DeliveryMode
  defaultAgent: string
  defaultAutoEnter: boolean
  launchSurface?: LaunchSurface
  defaultModel?: string
  defaultEffort?: EffortLevel
  workspaceIsolation?: WorkspaceIsolation
  smartRoutingEffective?: boolean
  notificationsEnabled?: boolean
  autoFocus?: boolean
  workspaceOverride?: WorkspaceDispatchPresetV1 | null
  idleTerminals?: WorkRouteIdleTerminal[]
  liveChats?: WorkRouteLiveChat[]
  isGitProject?: boolean
  projectId?: string | null
  concurrentWorktrees?: number
  worktreesByTicket?: Record<string, TicketWorktreeEntry>
  existingWorktreeNames?: string[]
  terminals: DeliverTerminalItem[]
}

export interface DeliverSendRequest {
  mode?: DeliverMode
  strategy?: DeliverStrategy
  cwd?: string
  workspaceId?: string
  agent?: string
  terminalId?: string
  text: string
  emptySession?: boolean
  title?: string
  ticketKey?: string
  enter?: boolean
  autoFocus?: boolean
  forceNewTerminal?: boolean
  confirmBypass?: boolean
  bypassAutoFailover?: boolean
  forceBypassConcurrency?: boolean
  clearCooldownBeforeLaunch?: boolean
  baseBranch?: string
  createCopy?: boolean
  setup?: 'skip'
  surface?: LaunchSurface
  model?: string
  effort?: EffortLevel
  track?: TrackId
  roleKey?: string
  workspaceIsolation?: WorkspaceIsolation
  leanCodingLevel?: LeanCodingLevel
  chatRef?: string
  now?: boolean
  issueUrl?: string
}

export interface DeliverSendResult {
  ok: boolean
  status:
    | 'sent'
    | 'typed'
    | 'failed'
    | 'jumped_busy'
    | 'jumped_worktree'
    | 'confirm_required'
    | 'relay_failed'
    | 'setup_decision_needed'
    | 'orphan_worktree'
    | 'uncertain_halted'
  mode: DeliverMode
  transport?: DeliverTransport
  terminalId?: string
  workspaceId?: string
  detail?: string
  focused?: boolean
  focusOutcome?: FocusOutcome
  jumpedBusy?: boolean
  busyTicketKey?: string
  busyState?: 'working' | 'blocked'
  jumpedWorktree?: boolean
  worktreeName?: string
  worktreeBranch?: string
  setupDecisionNeeded?: boolean
  orphanWorkspaceId?: string
  concurrentWorktrees?: number
  concurrencyLevel?: WorktreeConcurrencyLevel
  concurrencyWarning?: string
  confirmRequired?: boolean
  confirmReason?: ConfirmRequiredReason
  relayFailed?: boolean
  errorCode?: 'relay_failed'
  promptFile?: string
  verification?: 'pending' | 'confirmed' | 'unconfirmed' | 'skipped'
  launchKind?: 'chat' | 'terminal'
  chatRef?: string
  chatTitle?: string
  failoverDisclosure?: FailoverDisclosure | null
  escalatedWorktreeNotice?: string | null
  candidatesStatus?: CandidateHopStatus[]
  attemptedHops?: QuickDispatchAttempt[]
  uncertain?: boolean
}

export interface WorktreeCreateRequest {
  cwd?: string
  workspaceId?: string
  ticketKey: string
  title?: string
  prompt?: string
  agent?: string
  baseBranch?: string
  createCopy?: boolean
  setup?: 'skip'
  autoFocus?: boolean
  surface?: LaunchSurface
  model?: string
  effort?: EffortLevel
  issueUrl?: string
}

export interface WorktreeCreateResult {
  ok: boolean
  status: 'created' | 'jumped_existing' | 'setup_decision_needed' | 'orphan_worktree' | 'non_git' | 'failed'
  workspaceId?: string
  terminalId?: string
  name?: string
  branch?: string
  baseBranch?: string
  focused?: boolean
  focusOutcome?: FocusOutcome
  jumpedExisting?: boolean
  setupDecisionNeeded?: boolean
  orphanWorkspaceId?: string
  promptFile?: string
  concurrentWorktrees: number
  concurrencyLevel: WorktreeConcurrencyLevel
  concurrencyWarning?: string
  message?: string
  launchKind?: 'chat' | 'terminal'
  chatRef?: string
  chatTitle?: string
  referenceAttached?: boolean
}

export interface WorktreeOpenRequest {
  workspaceId: string
  ticketKey?: string
  prompt?: string
  agent?: string
  title?: string
  autoFocus?: boolean
  launchIfNoTerminal?: boolean
}

export interface WorktreeOpenResult {
  ok: boolean
  status: 'opened' | 'focused' | 'launched' | 'unavailable' | 'failed'
  workspaceId: string
  terminalId?: string
  focused?: boolean
  focusOutcome?: FocusOutcome
  message?: string
}

export interface DeliverFocusRequest {
  terminalId: string
  workspaceId?: string
}

export interface DeliverFocusResult {
  ok: boolean
  focused: boolean
  outcome: FocusOutcome
  terminalId: string
  detail?: string
}

export type SkillTargetId = 'global-shared' | 'global-claude' | 'global-agents' | 'workspace-claude' | 'workspace-agents'
export type AgentSyncStrategy = 'symlink' | 'reads-canonical' | 'manual-config'
export type SkillProjectionMode = 'link' | 'copy'
export type AgentEffectiveSource = 'one-off' | 'workspace-override' | 'smart-routing' | 'global-default' | 'fallback'
export type HermesConfigState = 'configured' | 'not-configured' | 'unreadable'

export type SkillProbeSource =
  | 'workspace-claude'
  | 'workspace-agents'
  | 'workspace-agent'
  | 'global-claude'
  | 'global-agents'
  | 'global-gemini'

export interface InstalledSkillLocation {
  name: string
  path: string
  dir: string
  source: SkillProbeSource
}

export interface AgentSyncSummary {
  agentId: string
  strategy: AgentSyncStrategy
  targetDir: string
  dirExists: boolean
  readyCount: number
  missingCount: number
  unmigratedCount: number
  conflictCount: number
  symlinkBlockedCount: number
  totalCount: number
  shadowedCount?: number
  shadowedPaths?: string[]
  configHint?: string
  configSnippet?: string
  hermesConfigState?: HermesConfigState
}

export interface SkillsTargetInfo {
  id: SkillTargetId
  scope: 'global' | 'workspace'
  label: string
  path: string
  exists: boolean
  installedCount: number
  hasManifest: boolean
  agentStatuses?: AgentSyncSummary[]
  pendingCount?: number
}

export interface SkillsTargetsData {
  cwd: string | null
  targets: SkillsTargetInfo[]
  defaultTargetId: SkillTargetId
}

export interface ManagedSkillEntry {
  treeSha256: string
  fileCount: number
  ownership?: 'bundled' | 'user-opted-in'
  version?: string
  lang?: SkillLang
  migratedFrom?: 'deck' | 'tar'
}

export interface ManagedSkillProjectionEntry {
  dir: string
  mode: SkillProjectionMode
  skills: string[]
  updatedAt: string
}

/** Content of `~/.agents/skills/.flowdeck-skills.json` (ADR-0008 §4.3). */
export interface ManagedSkillsManifest {
  schemaVersion: 1
  pluginVersion: string
  skillsVersion: string
  lang: SkillLang
  updatedAt: string
  skills: Record<string, ManagedSkillEntry>
  projections?: Record<string, ManagedSkillProjectionEntry>
}

export interface SkillsInstallRequest {
  skills: string[]
  targetId: SkillTargetId
  cwd?: string
  lang?: SkillLang
  overwrite?: boolean
  updateOutdated?: boolean
  syncAgents?: string[]
}

export interface AgentSyncReportItem {
  agentId: string
  strategy: AgentSyncStrategy
  targetDir: string
  mode?: SkillProjectionMode
  linkedSkills: string[]
  migratedSkills: string[]
  skippedSkills: string[]
  conflictSkills: string[]
  symlinkBlockedSkills: string[]
  failed: Array<{ skill: string; reason: string }>
}

export interface SkillsInstallResult {
  ok: boolean
  targetId: SkillTargetId
  targetDir: string
  lang: SkillLang
  copiedSkills: string[]
  updatedSkills: string[]
  overwrittenSkills: string[]
  skippedSkills: string[]
  conflictSkills: string[]
  symlinkBlockedSkills: string[]
  copiedFiles: number
  failed: Array<{ skill: string; reason: string }>
  syncedAgents?: AgentSyncReportItem[]
  backupDir?: string | null
  retiredCleaned?: string[]
  retiredPreservedUserEdits?: string[]
}

export interface FlowDeckBootstrapData {
  pluginVersion: string
  coreVersion: string
  ipcReady: boolean
  sqliteAvailable: boolean
  dataDir: string
  workspaces: LocalOrcaWorkspace[]
  focusedCwd: string | null
  config: FlowDeckConfigV1
  delivery: DeliverTargetsData
  skills: SkillsTargetsData
  migration: FlowDeckMigrationStatusData
  routingHealth?: RoutingHealthResult | null
  pendingNavigationIntent?: NavigationIntent | null
}

// ---------------------------------------------------------------------------
// 7. Chunking, Navigation Intent & Panel Events
// ---------------------------------------------------------------------------

export interface FlowDeckChunkedEnvelope {
  __flowdeckChunked: true
  id: string
  chunks: number
  bytes: number
}

export interface FlowDeckChunkedInputMarker {
  __flowdeckChunkedInput: string
}

export type MaybeChunkedOutput<T> = T | FlowDeckChunkedEnvelope
export type MaybeChunkedInput<T> = T | FlowDeckChunkedInputMarker

export interface FlowDeckChunkReadRequest {
  id: string
  index: number
}

export interface FlowDeckChunkReadData {
  index: number
  text: string
}

export interface FlowDeckChunkBeginRequest {
  bytes: number
}

export interface FlowDeckChunkBeginData {
  id: string
}

export interface FlowDeckChunkAppendRequest {
  id: string
  index: number
  text: string
}

export interface FlowDeckChunkAppendData {
  received: number
  complete: boolean
}

export interface FlowDeckChangedEvent {
  cwd: string
  rev: number
  changed: ChangedDomain[]
  at: number
}

export interface FlowDeckFocusChangedEvent {
  cwd: string | null
  workspaces: string[]
  source: 'workspace' | 'user'
}

export interface FlowDeckNoticeEvent {
  level: 'info' | 'warning' | 'error'
  message: string
  action?: { kind: 'switchTab'; tab: 'board' | 'map' | 'workroute' | 'settings' }
}

export interface FlowDeckRoutingUpdatedEvent {
  reason: string
  smartRouting: boolean
  activeCooldownCount: number
  at: number
}

export interface FlowDeckMigrationUpdatedEvent {
  coexistence: LegacyCoexistenceStatus
  at: number
}

export interface FlowDeckHygieneChangedEvent {
  workspacePath: string
  snapshot: CodeHygieneSnapshot
}

export interface HygieneGetRequest {
  cwd?: string
  workspaceId?: string
}

export interface HygieneGetResult {
  ok: boolean
  enabled: boolean
  level: LeanCodingLevel
  snapshot: CodeHygieneSnapshot
  coexistence: ExternalPonytailCoexistenceStatus
  bandDirDetected: boolean
}

export interface HygieneRefreshRequest {
  cwd?: string
  workspaceId?: string
}

export type HygieneRefreshResult = HygieneGetResult

export interface LeanCodingRulesStatusRequest {
  cwd?: string
  workspacePath?: string
}

export interface LeanCodingRulesStatusResult {
  ok: boolean
  status: LeanCodingRulesStatus
  filePath?: string
  blockLevel?: ActiveLeanCodingLevel | null
  effectiveLevel: LeanCodingLevel
  effectiveEnabled: boolean
  message?: string
}

export interface LeanCodingRulesSyncRequest {
  cwd?: string
  workspacePath?: string
}

export interface LeanCodingRulesSyncResult {
  ok: boolean
  status: LeanCodingRulesStatus
  filePath?: string
  blockLevel?: ActiveLeanCodingLevel | null
  effectiveLevel: LeanCodingLevel
  effectiveEnabled: boolean
  changed?: boolean
  message?: string
}

export interface LeanCodingRulesRemoveRequest {
  cwd?: string
  workspacePath?: string
}

export interface LeanCodingRulesRemoveResult {
  ok: boolean
  status: LeanCodingRulesStatus
  filePath?: string
  removed?: boolean
  message?: string
}

export type NavigationIntentView =
  | 'board'
  | 'map'
  | 'workroute'
  | 'workroute#gates'
  | 'workroute#active'
  | 'routing'
  | 'routing#cooldowns'
  | 'checks'
  | 'skills'
  | 'settings'
  | 'new-demand'
  | 'skill-quick-pick'

export interface NavigationIntent {
  id: string
  view: NavigationIntentView
  filter?: string
  ticketKey?: string
  expiresAt: number
}

export interface NavigationIntentAckRequest {
  id: string
}

export interface NavigationIntentAckResult {
  acked: boolean
  id: string
}

// ---------------------------------------------------------------------------
// 8. WorkRoute, Onboarding, Agents, Chat, Orchestration & Routing RPC Payloads
// ---------------------------------------------------------------------------

export type WorkRouteState = 'blocked' | 'waiting' | 'working' | 'done' | 'stale'
export type TerminalPresence = 'live' | 'exited' | 'worktree-only' | 'worktree-deleted'
export type WorkRouteAgentOutcome = 'success' | 'failure' | 'cancellation' | 'superseded' | 'interruption' | 'unconfirmed'

export interface WorktreeLinkedRef {
  kind: 'pr' | 'mr' | 'issue'
  label: string
  url?: string
  number?: number
}

export interface WorkRouteSnapshotTicket {
  ticketKey: string
  state: WorkRouteState
  presence: TerminalPresence
  live: boolean
  lastActivityAt: number
  title?: string
  effortId?: string
  workspaceIds: string[]
  terminalIds: string[]
  sessionLabels: string[]
  sources: string[]
  outcome?: WorkRouteAgentOutcome
  correlated: boolean
  releasable?: boolean
  sessionKind?: 'chat' | 'terminal'
  chatRef?: string
  chatTitle?: string
  resumable?: boolean
  linkedPR?: WorktreeLinkedRef | null
  linkedIssue?: WorktreeLinkedRef | null
  orchestrationRunId?: string
}

export interface WorkRouteLiveChat {
  chatRef: string
  title: string
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  workspaceId: string
  workspaceName?: string
  updatedAt: number
  ticketKey?: string
  failedOver?: boolean
  failedOverLabel?: '已故障转移'
}

export interface WorkRouteIdleTerminal {
  terminalId: string
  title: string
  agent: string | null
  state: 'waiting' | 'done'
  since: number
  lastDeckTouchAt: number
}

export interface WorkRouteSnapshotScope {
  cwd: string | null
  workspaceId: string | null
}

export interface WorkRouteSnapshotData {
  at: number
  workspaceId: string | null
  workspaceName: string
  rootKey: string
  liveStatusAvailable: boolean
  tickets: WorkRouteSnapshotTicket[]
  counts: {
    blocked: number
    waiting: number
    working: number
    done: number
    stale: number
    activeSessions: number
    idleTerminals: number
  }
  idleTerminals: WorkRouteIdleTerminal[]
  concurrentWorktrees?: number
  scope?: WorkRouteSnapshotScope
  orchestration?: OrchestrationSnapshotData
}

export interface TicketLiveBinding {
  ticketKey: string
  state: WorkRouteState
  terminalId: string
  workspaceId: string | null
  since: number
}

export interface WorkRouteSnapshotRequest {
  cwd?: string
  reconcile?: boolean
}

export interface WorkRouteFocusRequest {
  terminalId: string
  ticketKey?: string
  workspaceId?: string
}

export interface WorkRouteFocusResult {
  ok: boolean
  focused: boolean
  terminalId: string
  status: 'focused' | 'preempted' | 'exited' | 'unavailable' | 'failed'
  message?: string
  snapshot?: WorkRouteSnapshotData
}

export interface WorkRouteReopenRequest {
  action: 'openWorkspace' | 'newSession'
  ticketKey: string
  workspaceId?: string
  cwd?: string
  title?: string
  agent?: string
  prompt?: string
}

export interface WorkRouteReopenResult {
  ok: boolean
  action: 'openWorkspace' | 'newSession'
  ticketKey: string
  workspaceId?: string
  terminalId?: string
  focused?: boolean
  status: 'opened' | 'launched' | 'worktree-deleted' | 'unavailable' | 'failed'
  message?: string
  snapshot?: WorkRouteSnapshotData
}

export interface WorkRouteDismissRequest {
  ticketKey: string
  cwd?: string
}

export interface WorkRouteDismissResult {
  ok: boolean
  ticketKey: string
  dismissed: boolean
  message?: string
  snapshot?: WorkRouteSnapshotData
}

export interface WorkRouteReleaseRequest {
  ticketKey: string
  cwd?: string
}

export interface WorkRouteReleaseResult {
  ok: boolean
  ticketKey: string
  released: boolean
  blocked?: 'has-work'
  message?: string
  snapshot?: WorkRouteSnapshotData
}

export interface WorkRouteResumeRequest {
  ticketKey: string
  cwd?: string
  workspaceId?: string
}

export interface WorkRouteResumeResult {
  ok: boolean
  ticketKey: string
  status: 'resumed' | 'already_running' | 'unresumable' | 'unavailable' | 'failed'
  terminalId?: string
  workspaceId?: string
  focused?: boolean
  message?: string
  snapshot?: WorkRouteSnapshotData
}

export type OnboardingStageId =
  | 'skills:installed'
  | 'selection:backendSelected'
  | 'tracker:initialized'
  | 'checks:coreReady'

export type OnboardingStageStatus = 'passed' | 'pending' | 'blocked' | 'partial' | 'probing' | 'error'

export interface OnboardingStageInfo {
  id: OnboardingStageId
  order: 1 | 2 | 3 | 4
  scope: 'machine' | 'project'
  status: OnboardingStageStatus
  blocksStages: OnboardingStageId[]
  blockedBy?: OnboardingStageId[]
}

export interface OnboardingBackendCliStatus {
  id: 'github' | 'gitlab' | 'gitea' | 'markdown'
  available: boolean
  cliStatus: 'ready' | 'installed' | 'needs-login' | 'not-installed' | 'local'
  detail?: string
}

export interface OnboardingCoreCheckItem {
  id: string
  title: string
  status: string
  blocking: boolean
  detail?: string
  hint?: string
  fixKind: 'cli-login' | 'cli-install' | 'remote-fix' | 'recheck'
}

export interface OnboardingDismissRecord {
  dismissedAt: number
  dismissedStageHash: string
}

export interface OnboardingStateRequest {
  cwd?: string
  projectId?: string | null
  force?: boolean
  acceptedConflicts?: string[]
  lang?: 'zh' | 'en'
}

export interface OnboardingStateData {
  cwd: string | null
  projectId: string | null
  prefKey: string | null
  probing: boolean
  probeError?: string
  stages: OnboardingStageInfo[]
  currentStage: OnboardingStageId | null
  currentStepOrder: 1 | 2 | 3 | 4
  passedCount: number
  allPassed: boolean
  dismissed: boolean
  dismissRecord: OnboardingDismissRecord | null
  failingStageHash: string
  regressed: boolean
  skills: {
    total: number
    readyCount: number
    missingCount: number
    outdatedCount: number
    conflictCount: number
    symlinkBlockedCount: number
    installedLang: SkillLang
    bundledVersion: string
    conflictItems: Array<{ name: string; diffFiles: string[]; diffCount: number }>
    symlinkBlockedNames: string[]
    missingNames: string[]
    outdatedNames: string[]
    effectiveAgent?: string
    strategy?: AgentSyncStrategy
    targetDir?: string
    hermesConfigState?: HermesConfigState
  }
  backend: {
    selectedBackendId: string | null
    selectionSource: 'workspace-yaml' | 'issue-tracker' | 'none'
    candidates: OnboardingBackendCliStatus[]
    recommendedBackendId?: 'github' | 'gitlab' | 'gitea' | 'markdown' | null
    recommendReason?: 'single-remote' | 'no-remote' | 'ambiguous-remotes' | 'selected'
    remoteHostHint?: string | null
  }
  tracker: {
    issueTrackerExists: boolean
    triageLabelsExists: boolean
    domainDocExists: boolean
    partial: boolean
  }
  checks: {
    ipcReady: boolean
    sqliteAvailable: boolean
    healthOk: boolean
    failingItems: OnboardingCoreCheckItem[]
    passedCount: number
    totalCount: number
  }
}

export interface OnboardingDismissRequest {
  cwd?: string
  projectId?: string | null
  dismiss: boolean
  stageHash?: string
}

export interface OnboardingDismissResult {
  ok: boolean
  prefKey: string | null
  dismissed: boolean
  dismissRecord: OnboardingDismissRecord | null
}

export interface InstalledAgentInfo {
  id: string
  name: string
  isDefault: boolean
}

export interface AgentEffortOption {
  value: string
  label: string
}

export interface AgentModelInfo {
  id: string
  label: string
  description?: string
  isDefault: boolean
  efforts: AgentEffortOption[]
  chatEfforts?: AgentEffortOption[]
  defaultEffort?: string
}

export interface AgentCatalogRequest {
  cwd?: string
  agent?: string
  includeModels?: boolean
}

export interface AgentCatalogData {
  available: boolean
  agents: InstalledAgentInfo[]
  selectedAgent: string
  models: AgentModelInfo[]
  origin?: string
  detail?: string
  defaultAgent?: string
  workspaceOverrideAgent?: string | null
  effectiveAgent?: string
  effectiveSource?: AgentEffectiveSource
}

export interface AgentSetDefaultRequest {
  agent: string
  cwd?: string
}

export interface AutoSkillProjectionSummary {
  agentId: string
  strategy: AgentSyncStrategy
  status:
    | 'projected'
    | 'up-to-date'
    | 'skipped-remote'
    | 'skipped-empty-canonical'
    | 'conflict'
    | 'symlink-blocked'
    | 'manual-config'
    | 'shadowed'
    | 'failed'
  linkedCount: number
  conflictCount: number
  symlinkBlockedCount: number
  shadowedCount?: number
  hermesConfigState?: HermesConfigState
  detail?: string
}

export interface AgentSetDefaultResult {
  ok: boolean
  defaultAgent: string
  effectiveAgent: string
  effectiveSource: AgentEffectiveSource
  workspaceOverrideAgent: string | null
  message?: string
  autoProjection?: AutoSkillProjectionSummary
}

export interface AgentSkillReadinessRequest {
  agent?: string
  cwd?: string
}

export interface AgentSkillReadinessData {
  agent: string
  defaultAgent: string
  workspaceOverrideAgent: string | null
  effectiveAgent: string
  effectiveSource: AgentEffectiveSource
  strategy: AgentSyncStrategy
  canonicalDir: string
  targetDir: string
  dirExists: boolean
  totalCount: number
  canonicalReadyCount: number
  readyCount: number
  missingCount: number
  outdatedCount: number
  unmigratedCount: number
  conflictCount: number
  symlinkBlockedCount: number
  missingNames: string[]
  outdatedNames: string[]
  unmigratedNames: string[]
  conflictNames: string[]
  symlinkBlockedNames: string[]
  shadowedPaths?: string[]
  configHint?: string
  configSnippet?: string
  hermesConfigState?: HermesConfigState
  needsSync: boolean
  status: 'ready' | 'needs-sync' | 'dir-missing' | 'manual-config' | 'shadowed'
}

export interface ChatSendRequest {
  chatRef?: string
  ticketKey?: string
  cwd?: string
  text: string
  now?: boolean
}

export interface ChatSendResult {
  ok: boolean
  status: 'sent' | 'relay_failed' | 'not_found' | 'remote_host'
  chatRef?: string
  chatTitle?: string
  requestId?: string
  promptFile?: string
  message?: string
}

export interface OrchestrationTicketNode {
  ticketKey: string
  title: string
  body?: string
  labels?: string[]
  deps?: string[]
  url?: string
  files?: string[]
  declaredChecks?: string | readonly string[]
  installDepsCommand?: string
  activeTaskCount?: number
  summary?: string
  ticketKind?: 'spec' | 'map'
  agent?: string
  track?: TrackId
  roleKey?: string
  enableWriteTools?: boolean
}

export interface OrchestrationLaunchRequest {
  cwd?: string
  workspaceId?: string
  objective: string
  tickets: OrchestrationTicketNode[]
  agent?: string
  model?: string
  effort?: EffortLevel
  workspaceIsolation?: WorkspaceIsolation
  integrationBranch?: string
  baseCommit?: string
  concurrencyCeiling?: number
  installDepsCommand?: string
  activeTasksByTicket?: Readonly<Record<string, number>>
  autoFocus?: boolean
  bypassAutoFailover?: boolean
}

export interface OrchestrationLaunchResult {
  ok: boolean
  status:
    | 'launched'
    | 'plan_blocked'
    | 'cycle_detected'
    | 'invalid_input'
    | 'relay_failed'
    | 'remote_host'
    | 'requires_confirmation'
    | 'uncertain_halted'
  chatRef?: string
  chatTitle?: string
  launchKind?: 'chat' | 'terminal'
  briefPath?: string
  coordinatorPackPath?: string
  planId?: string
  integrationBranch?: string
  baseCommit?: string | null
  runJsonPath?: string
  principleChecklist?: PlanPrincipleChecklistResult
  waves?: string[][]
  cycleNodes?: string[]
  workspaceId?: string
  failoverDisclosure?: FailoverDisclosure | null
  requiresConfirmation?: boolean
  uncertain?: boolean
  message?: string
}

export interface OrchestrationTaskSummary {
  id: string
  title: string
  status: string
  ticketKey?: string
}

export interface OrchestrationWorkerSummary {
  dispatchId: string
  taskId: string
  taskTitle?: string
  ticketKey?: string
  runId: string
  state: string
  liveness: string
  terminalState: string
  isChatWorker: boolean
  workspace?: string
  host?: string
  waitingOnHuman?: string
}

export interface OrchestrationGateSummary {
  id: string
  taskId: string
  runId: string
  status: string
  question: string
  options?: string[]
}

export interface OrchestrationRunSummary {
  runId: string
  objective: string
  legacy?: boolean
  createdAt?: string
  updatedAt?: string
  coordinatorChatRef?: string
  coordinatorTitle?: string
  coordinatorState?: string
  coordinatorWorkspaceId?: string
  coordinatorAgent?: string
  coordinatorGeneration?: number
  coordinatorPinned?: boolean
  coordinatorFailover?: CoordinatorFailoverSummary | null
  tasks: OrchestrationTaskSummary[]
  workers: OrchestrationWorkerSummary[]
  gates: OrchestrationGateSummary[]
  counts: {
    totalTasks: number
    completedTasks: number
    failedTasks: number
    activeWorkers: number
    pendingGates: number
  }
}

export interface OrchestrationSnapshotRequest {
  cwd?: string
  includeLegacy?: boolean
}

export interface OrchestrationSnapshotData {
  at: number
  available: boolean
  runs: OrchestrationRunSummary[]
  totalActiveWorkers: number
  totalPendingGates: number
  detail?: string
}

export interface OrchestrationWorkerReadRequest {
  dispatchId: string
  limit?: number
  cursor?: string
}

export interface OrchestrationWorkerReadMessage {
  id: string
  role: string
  timestamp?: number
  text: string
  tools?: string[]
}

export interface OrchestrationWorkerReadResult {
  ok: boolean
  dispatchId: string
  source?: string
  provider?: string | null
  workerState?: string
  liveness?: string
  messages: OrchestrationWorkerReadMessage[]
  nextCursor?: string | null
  message?: string
}

export interface OrchestrationWorkerActionRequest {
  dispatchId: string
}

export interface OrchestrationWorkerActionResult {
  ok: boolean
  dispatchId: string
  action: 'stop' | 'release'
  status: string
  message?: string
}

export interface OrchestrationSteerRequest {
  runId: string
  kind:
    | 'gate_resolution'
    | 'worker_guidance'
    | 'coordinator_note'
    | 'redispatch_assignment'
    | 'skill_followup'
    | 'pin_coordinator_engine'
    | 'handover_coordinator_now'
    | 'resend_coordinator_handoff'
  gateId?: string
  dispatchId?: string
  taskId?: string
  ticketKey?: string
  /** Single manual assignment override path (`default`, `dept/<id>`, or member skill key). */
  roleKey?: string
  /** Optional member skill key for `skill_followup`. */
  skillKey?: string
  /** Ticket payload used for offline spec regeneration + P1–P7 self-check on `redispatch_assignment`. */
  ticket?: OrchestrationTicketNode
  /** Integration branch for new task `--base-branch` on `redispatch_assignment`. */
  integrationBranch?: string
  /** Recorded base commit for P2 check on `redispatch_assignment`. */
  baseCommit?: string
  /** Workspace path for resolving config/catalog/git HEAD. */
  cwd?: string
  /** Concurrency ceiling for P6 check on `redispatch_assignment`. */
  concurrencyCeiling?: number
  /** Pin toggle for `pin_coordinator_engine` (defaults to toggling current pin state when omitted). */
  pinned?: boolean
  /** Optional configured fallback-chain agent ID for `handover_coordinator_now`. */
  targetAgent?: string
  /** Optional reason code for `handover_coordinator_now`. */
  reasonCode?: string
  text?: string
  now?: boolean
}

export interface OrchestrationSteerResult {
  ok: boolean
  status:
    | 'sent'
    | 'no_coordinator'
    | 'relay_failed'
    | 'invalid_input'
    | 'plan_blocked'
    | 'pinned'
    | 'handed_over'
    | 'chain_exhausted'
    | 'uncertain_halted'
  runId: string
  chatRef?: string
  requestId?: string
  mode?:
    | 'redispatch_new_task'
    | 'skill_followup_same_worker'
    | 'pin_coordinator_engine'
    | 'handover_coordinator_now'
    | 'resend_coordinator_handoff'
  pinned?: boolean
  generation?: number
  resendAttempt?: number
  fromAgent?: string
  toAgent?: string
  handoffPath?: string
  availableEngines?: string[]
  cancelledTaskId?: string
  stoppedDispatchId?: string
  newSpecPath?: string
  newSpecMarkdown?: string
  cancelTaskCommand?: string
  taskCreateCommand?: string
  workerStartCommand?: string
  followUpCommand?: string
  principleChecklist?: PlanPrincipleChecklistResult
  message?: string
}

export interface ReferenceAttachRequest {
  cwd?: string
  workspaceId?: string
  url: string
}

export interface ReferenceAttachResult {
  ok: boolean
  status: 'attached' | 'invalid_url' | 'remote_host' | 'relay_failed'
  url: string
  message?: string
}

export interface OpenChecksRequest {
  cwd?: string
  workspaceId?: string
}

export interface OpenChecksResult {
  ok: boolean
  status: 'opened' | 'unavailable' | 'failed'
  workspaceId?: string
  message?: string
}

export interface VmEnvDoctorRequest {
  cwd?: string
}

export interface VmEnvDoctorCheckItem {
  id: string
  category?: string
  status: 'pass' | 'warn' | 'fail' | string
  message: string
  remediation?: string
}

export interface VmEnvDoctorResult {
  ok: boolean
  status: 'healthy' | 'issues' | 'unavailable' | 'failed'
  summary: string
  checks?: VmEnvDoctorCheckItem[]
  raw?: Record<string, unknown>
}

// ---------------------------------------------------------------------------
// 9. Config, Routing, Cooldown & Role Roster RPC Payloads
// ---------------------------------------------------------------------------

export interface FlowDeckConfigGetRequest {
  forceRefresh?: boolean
}

export interface FlowDeckConfigGetResult {
  ok: boolean
  config: FlowDeckConfigV1
  agentCatalog: OrcaAgentCatalog
}

export interface FlowDeckConfigSetRequest {
  patch: Record<string, unknown>
}

export interface FlowDeckConfigSetResult {
  ok: boolean
  config?: FlowDeckConfigV1
  smartRoutingToggledOff?: boolean
  error?: string
}

// W2-6 (#180): 智谱用量 API Key 只经专用 RPC 存取，绝不进入 config.get/set 的回显。
export interface UsageKeyGetRequest {
  /** 无参数；仅返回 hasKey 布尔，永不回传密钥明文。 */
}

export interface UsageKeyGetResult {
  ok: boolean
  hasKey: boolean
  error?: string
}

export interface UsageKeySetRequest {
  key: string | null
}

export interface UsageKeySetResult {
  ok: boolean
  hasKey: boolean
  error?: string
}

export interface RoutingProbeRequest {
  forceRefresh?: boolean
}

export interface RoutingProbeResult {
  ok: boolean
  agentCatalog: OrcaAgentCatalog
  recommendedTracks?: Record<TrackId, TrackProfile>
}

export interface RoutingAutoRecommendRequest {
  forceRefresh?: boolean
}

export interface RoutingAutoRecommendResult {
  ok: boolean
  config?: FlowDeckConfigV1
  agentCatalog?: OrcaAgentCatalog
  error?: string
}

export interface RoutingHealthRequest {
  cwd?: string
  forceRefresh?: boolean
}

export interface RoutingHealthResult {
  ok: boolean
  disabled?: boolean
  module?: 'smartRouting'
  scope?: 'global' | 'workspace'
  probedAt: number
  hostKind: HostKind
  smartRoutingEffective: boolean
  concurrency?: ConcurrencyReport
  cooldowns?: CooldownsSummary
  availableAgents?: AvailableAgentHealth[]
  message?: string
}

export interface CooldownSetRequest {
  agent: string
  model?: string
  failureKind?: string
  detailText?: string
  httpStatus?: number
  resetsAt?: string | number
  dispatchId?: string
  planId?: string
  reasonKind?: CooldownReasonKind
  scope?: 'agent' | 'model'
  preset?: '15m' | '30m' | '60m' | '1h' | 'manual'
  ttlMs?: number
  message?: string
  cwd?: string
}

export interface CooldownSetResult {
  ok: boolean
  disabled?: boolean
  module?: 'smartRouting'
  scope?: 'global' | 'workspace'
  applied: boolean
  deduplicated?: boolean
  skippedReason?: string | null
  entry: CooldownEntry | null
  activeCooldownCount: number
  message?: string
  error?: string
}

export interface CooldownClearRequest {
  key?: string
  agent?: string
  model?: string
  includeModels?: boolean
  all?: boolean
  cwd?: string
}

export interface CooldownClearResult {
  ok: boolean
  disabled?: boolean
  module?: 'smartRouting'
  scope?: 'global' | 'workspace'
  clearedKeys: string[]
  remainingCount: number
  message?: string
  error?: string
}

export interface RosterSearchRequest {
  query?: string
  division?: string
  limit?: number
  forceReload?: boolean
}

export interface RosterSearchResult {
  ok: boolean
  query: string
  division: string | null
  totalCatalogMembers: number
  divisions: DivisionSummary[]
  members: MemberSummary[]
  memberSkills?: MemberSkillSummary[]
  departmentIndex?: DepartmentIndex
}

export interface RosterDetailRequest {
  roleKey: string
}

export interface RosterDetailResult {
  ok: boolean
  member?: MemberSummary
  personaMarkdown?: string
  error?: string
}

export interface RosterManageRequest {
  action:
    | 'list'
    | 'import'
    | 'toggle'
    | 'remove'
    | 'reload'
    | 'export_override'
    | 'rename_department'
    | 'dissolve_department'
    | 'move_member'
    | 'set_department_scope'
    | 'classify_roles'
  path?: string
  mode?: 'link' | 'snapshot'
  namespace?: string
  label?: string
  sourceId?: string
  enabled?: boolean
  roleKey?: string
  content?: string
  departmentId?: string
  name?: string
  memberKey?: string
  targetDepartmentId?: string | null
  scopeTerms?: string[]
  scopeTermsEn?: string[]
}

export interface RosterManageResult {
  ok: boolean
  sources?: PromptSource[]
  totalMembers?: number
  departmentIndex?: DepartmentIndex
  memberSkills?: MemberSkillSummary[]
  classificationDispatched?: boolean
  unclassifiedCount?: number
  error?: string
}

export interface RosterReloadResult {
  ok: boolean
  reloaded?: boolean
  totalMembers?: number
  error?: string
}
