export {}

export type TrackKey = 'deep' | 'balanced' | 'execution'
export type WorktreeMode = 'current' | 'new-child'
export type WorkspaceIsolation = WorktreeMode

export type OrcaModelInfo = {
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

export type HostKind = 'local' | 'paired-server' | 'ssh' | 'wsl'

export type EnvironmentCapability = {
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

export type FidelityAdjustment = {
  taskId?: string
  hopIndex?: number
  agent?: string
  field: string
  requested: string
  effective: string
  reason: string
  actionHint: string
}

export type FallbackHop = {
  agent: string
  model: string
  effort: string
}

export type OverflowPolicy = 'spillover' | 'serial'

export type AgentPolicyConfig = {
  fallbacks: FallbackHop[]
  maxConcurrent: number | null
  overflowPolicy?: OverflowPolicy
}

export type ConcurrencyConfig = {
  overflowPolicy: OverflowPolicy
  countWaitingAsActive: boolean
}

export type RoutingDecision =
  | 'primary'
  | 'spilled_over'
  | 'failover_prelaunch'
  | 'serialized_policy'
  | 'serialized_all_full'
  | 'degraded_all_cooled'
  | 'unavailable_all'

export type HopSkipReason = {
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

export type CooldownEntry = {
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

export type CooldownsSummary = {
  activeCount: number
  earliestExpiresAt: number | null
  entries: CooldownEntry[]
}

export type AgentConcurrencyStats = {
  working: number
  starting: number
  waiting: number
  active: number
  cap: number | null
  remaining: number | null
}

export type ConcurrencyReport = {
  probedAt: number
  countWaitingAsActive: boolean
  byAgent: Record<string, AgentConcurrencyStats>
  omittedHostIds: string[]
  sourceErrors?: Array<{ source: string; error: string }>
  remoteConcurrencyUncounted?: boolean
}

export type AvailableAgentHealth = {
  id: string
  available: boolean
  health: 'ready' | 'cap_full' | 'cooled' | 'partially_cooled' | 'unavailable'
}

export type CandidateHopStatus = {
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

export type FailoverDisclosure = {
  switched: true
  stage: 'preflight' | 'prelaunch'
  from: { agent: string; model: string; effort: string }
  to: { agent: string; model: string; effort: string; hopIndex: number; surface: string | null }
  reasonCode: 'cooled_agent' | 'cooled_model' | 'cap_full' | 'unavailable' | 'prelaunch_refused'
  reasonSummary: string
  skippedHops: HopSkipReason[]
  cooldownKey?: string | null
}

export type QuickDispatchAttempt = {
  hopIndex: number
  agent: string
  model: string
  ok: boolean
  code: string | null
  errorClass: string | null
}

export type OrcaAgentInfo = {
  id: string
  name: string
  isDefault: boolean
  available: boolean
  unavailableReason: string | null
  supportsModel: boolean
  models: OrcaModelInfo[]
}

export type OrcaAgentCatalog = {
  probedAt: number
  source: string
  agents: OrcaAgentInfo[]
}

export type MemberSummary = {
  key: string
  roleKey?: string
  slug: string
  name: string
  division: string
  description: string
  origin: string
  layer?: 'L0' | 'L1' | 'L2' | 'L3' | string
  implementation: boolean
  recommendedTrack: TrackKey
  recommendedAgent: string
  recommendedModel: string
  recommendedEffort: string
  workspaceIsolation?: WorkspaceIsolation
  worktreeMode: WorktreeMode
  workspaceStrategy: 'inherit' | 'worktree'
  writeTools: boolean
  availabilityWarning?: string | null
}

export type DivisionSummary = {
  name: string
  label: string
  labelEn: string | null
  tagline: string | null
  count: number
}

export type TrackConfig = {
  agent: string
  model: string
  effort: string
  worktreeMode: WorktreeMode
  fallbacks?: FallbackHop[]
}

export type MemberRouteOverride = {
  track?: TrackKey
  agent?: string
  model?: string
  effort?: string
  worktreeMode?: WorktreeMode
  fallbacks?: FallbackHop[]
}

export type RouterConfigData = {
  version: number
  defaultWorkspaceIsolation: WorkspaceIsolation
  prompts: {
    fallbackMode: string
    sources: Array<{
      id: string
      mode: string
      enabled: boolean
      path?: string
      label?: string
      namespace?: string
      snapshotDir?: string
    }>
  }
  routing: {
    autoInitialized: boolean
    defaultAgent: string
    tracks: Record<TrackKey, TrackConfig>
    divisions: Record<string, string>
    agents: Record<string, MemberRouteOverride>
    agentPolicies?: Record<string, AgentPolicyConfig>
    concurrency?: ConcurrencyConfig
  }
}

export type MigrationState = {
  schemaVersion: number
  fromVersion?: string
  toVersion?: string
  completedAt?: string
  status?: string
  upgradedFromV03?: boolean
  showLegacyWeeklyAutomationNotice?: boolean
  legacyWeeklyAutomationNoticeDismissedAt?: string | null
  steps?: Record<string, unknown>
  auditLog?: Array<{ at: string; step: string; action: string; detail: string }>
}

export type FocusedWorkspaceInfo = {
  workspaceId: string | null
  projectId: string | null
  hostId: string | null
  kind?: string | null
  name: string
  branch: string | null
  path: string
}

export type WorkspaceManifestSummary = {
  injected?: boolean
  fileCount?: number
  truncated?: boolean
  source?: string
  reason?: string
}

export type DispatchRecord = {
  id: string
  dispatchedAt: number
  memberKey: string
  memberName: string
  track: TrackKey
  agent: string
  model?: string
  effort?: string
  hopIndex?: number
  routingDecision?: RoutingDecision
  mode: string
  workspaceId: string | null
  terminalId: string | null
  taskSummary: string
  status: string
  liveState?: string
  dispatchId?: string | null
  surfaceKind?: string | null
  sessionHandle?: string | null
  promptDelivered?: boolean | null
  promptWarning?: string | null
  uncertain?: boolean
  readOnlyEnforced?: boolean
  remoteHost?: string | null
  workspacePath?: string | null
}

export type TrackedDispatch = DispatchRecord & { liveState: string }

export type LiveAgentInfo = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt: number
  sessionId?: string | null
  task?: { title: string } | null
}

export type StatusBarPriority = 'P0' | 'P1' | 'P2' | 'P3'

export type NavigationIntent = {
  id: string
  view: 'roster' | 'routing' | 'skills' | 'status' | string
  filter?: string
  createdAt: number
  expiresAt: number
}

export type RouterStatusSnapshot = {
  ok: boolean
  view?: 'full' | 'routing_health'
  probedAt?: number
  hostKind?: HostKind
  pluginVersion: string
  dataDir: string
  ipcPort: number | null
  focusedWorkspace: FocusedWorkspaceInfo | null
  environmentCapability?: EnvironmentCapability
  defaultWorkspaceIsolation: WorkspaceIsolation
  migrationState?: MigrationState | null
  catalogSummary: {
    totalMembers: number
    divisions: DivisionSummary[]
    sourceCount: number
  }
  skillProjection?: {
    status: string
    readyCount: number
    totalBundledCount: number
    issueCount: number
    installedAgents: string[]
    retiredSkillCount: number
    dshShadowedCount: number
  }
  orchestration?: {
    runsOk: boolean
    workersOk: boolean
    runCount: number
    workerCount: number
    runs: unknown[]
    workers: unknown[]
  }
  routing: RouterConfigData['routing']
  concurrency?: ConcurrencyReport
  cooldowns?: CooldownsSummary
  availableAgents?: AvailableAgentHealth[]
  agentCatalog?: OrcaAgentCatalog
  manifestCacheSize: number
  recentStats: Record<string, unknown>
  liveAgents: LiveAgentInfo[]
  dispatches?: TrackedDispatch[]
}

declare module 'orca' {
  interface PluginRequests {
    'router.bootstrap': {
      input: {
        query?: string
        division?: string
        limit?: number
        forceReload?: boolean
        forceProbe?: boolean
      }
      output: {
        ok: boolean
        status: RouterStatusSnapshot
        catalog: {
          ok: boolean
          query: string
          division: string | null
          activeMode?: string
          totalCatalogMembers: number
          divisions: DivisionSummary[]
          members: MemberSummary[]
        }
        config: RouterConfigData
        agentCatalog: OrcaAgentCatalog
        pendingNavigationIntent?: NavigationIntent | null
        skillProjection?: Record<string, unknown> | null
        rulesOptIn?: Record<string, unknown> | null
      }
    }
    'router.intent.ack': {
      input: { id: string }
      output: { ok: boolean; acknowledged: boolean }
    }
    'router.roster.search': {
      input: {
        query?: string
        division?: string
        limit?: number
        forceReload?: boolean
      }
      output: {
        ok: boolean
        query: string
        division: string | null
        activeMode?: string
        totalCatalogMembers: number
        divisions: DivisionSummary[]
        members: MemberSummary[]
      }
    }
    'router.roster.detail': {
      input: { agentKey: string }
      output: {
        ok: boolean
        member?: MemberSummary
        personaMarkdown?: string
        error?: string
      }
    }
    'router.roster.manage': {
      input: {
        action: 'list' | 'import' | 'toggle' | 'remove' | 'reload' | 'export_override'
        path?: string
        mode?: 'link' | 'snapshot'
        namespace?: string
        label?: string
        sourceId?: string
        enabled?: boolean
        agentKey?: string
        content?: string
      }
      output: {
        ok: boolean
        sources?: RouterConfigData['prompts']['sources']
        totalMembers?: number
        error?: string
      }
    }
    'router.roster.reload': {
      input: Record<string, never>
      output: {
        ok: boolean
        reloaded?: boolean
        totalMembers?: number
        error?: string
      }
    }
    'router.routing.get': {
      input: { forceRefresh?: boolean }
      output: {
        ok: boolean
        config: RouterConfigData
        agentCatalog: OrcaAgentCatalog
      }
    }
    'router.routing.set': {
      input: { patch: Record<string, unknown> }
      output: { ok: boolean; config?: RouterConfigData; error?: string }
    }
    'router.routing.probe': {
      input: { forceRefresh?: boolean }
      output: {
        ok: boolean
        agentCatalog: OrcaAgentCatalog
        recommendedTracks?: Record<string, unknown>
      }
    }
    'router.routing.autoRecommend': {
      input: { forceRefresh?: boolean }
      output: { ok: boolean; config?: RouterConfigData; agentCatalog?: OrcaAgentCatalog; error?: string }
    }
    'router.cooldown.set': {
      input: {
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
      }
      output: {
        ok: boolean
        applied: boolean
        deduplicated?: boolean
        skippedReason?: string | null
        entry: CooldownEntry | null
        activeCooldownCount: number
        error?: string
      }
    }
    'router.cooldown.clear': {
      input: {
        key?: string
        agent?: string
        model?: string
        includeModels?: boolean
        all?: boolean
      }
      output: {
        ok: boolean
        clearedKeys: string[]
        remainingCount: number
        error?: string
      }
    }
    'router.quickDispatch': {
      input: {
        roleKey?: string
        agentKey?: string
        taskTitle?: string
        taskDescription: string
        track?: TrackKey
        agent?: string
        model?: string
        effort?: string
        surface?: 'chat' | 'terminal'
        workspaceIsolation?: WorkspaceIsolation
        worktreeMode?: WorktreeMode
        files?: string[]
        bypassAutoFailover?: boolean
        forceBypassConcurrency?: boolean
        clearCooldownBeforeLaunch?: boolean
      }
      output: {
        ok: boolean
        dispatch?: DispatchRecord & { focusHint?: string | null; surface?: string | null }
        failoverDisclosure?: FailoverDisclosure | null
        requiresConfirmation?: boolean
        routingDecision?: RoutingDecision
        earliestExpiresAt?: number | null
        remainingMs?: number | null
        candidatesStatus?: CandidateHopStatus[]
        skipReasons?: HopSkipReason[]
        attemptedHops?: QuickDispatchAttempt[]
        errorClass?: string | null
        fidelityAdjustments?: FidelityAdjustment[]
        resolved?: {
          member?: MemberSummary
          route?: {
            track?: TrackKey
            agent?: string
            model?: string
            effort?: string
            effectiveCliModel?: string
            effectiveCliEffort?: string
            workspaceIsolation?: WorkspaceIsolation
            worktreeMode?: WorktreeMode
            availabilityWarning?: string | null
            hopIndex?: number
          }
          workspaceManifest?: WorkspaceManifestSummary | null
        }
        code?: string
        error?: string
        uncertain?: boolean
      }
    }
    'router.focusSession': {
      input: {
        terminalId?: string | null
        workspaceId?: string | null
      }
      output: {
        ok: boolean
        focused: boolean
        mode: 'terminal' | 'workspace' | 'none'
        hint?: string
        error?: string
      }
    }
    'router.skillsSync': {
      input: {
        action?: 'inspect' | 'sync' | 'adoptOwnership'
        overwriteConflicts?: boolean
        skillName?: string
      }
      output: Record<string, unknown>
    }
    'router.rulesOptIn': {
      input: {
        action: 'status' | 'write' | 'remove'
        workspacePath?: string
      }
      output: Record<string, unknown>
    }
    'router.statusRefresh': {
      input: { workspace?: string; view?: 'full' | 'routing_health'; forceRefresh?: boolean }
      output: RouterStatusSnapshot
    }
    'router.status': {
      input: { workspace?: string; view?: 'full' | 'routing_health'; forceRefresh?: boolean }
      output: RouterStatusSnapshot
    }
    'router.catalogSearch': {
      input: {
        query?: string
        division?: string
        limit?: number
        forceReload?: boolean
      }
      output: {
        ok: boolean
        query: string
        division: string | null
        activeMode?: string
        totalCatalogMembers: number
        divisions: DivisionSummary[]
        members: MemberSummary[]
      }
    }
    'router.persona': {
      input: { agentKey: string }
      output: {
        ok: boolean
        member?: MemberSummary
        personaMarkdown?: string
        error?: string
      }
    }
    'router.dispatch': {
      input: {
        roleKey?: string
        agentKey?: string
        taskTitle?: string
        taskDescription: string
        track?: TrackKey
        agent?: string
        model?: string
        effort?: string
        surface?: 'chat' | 'terminal'
        worktreeMode?: WorktreeMode
        workspaceIsolation?: WorkspaceIsolation
        supervised?: boolean
        files?: string[]
        bypassAutoFailover?: boolean
        forceBypassConcurrency?: boolean
        clearCooldownBeforeLaunch?: boolean
      }
      output: {
        ok: boolean
        dispatch?: DispatchRecord
        failoverDisclosure?: FailoverDisclosure | null
        requiresConfirmation?: boolean
        routingDecision?: RoutingDecision
        earliestExpiresAt?: number | null
        remainingMs?: number | null
        candidatesStatus?: CandidateHopStatus[]
        skipReasons?: HopSkipReason[]
        attemptedHops?: QuickDispatchAttempt[]
        errorClass?: string | null
        fidelityAdjustments?: FidelityAdjustment[]
        resolved?: {
          member?: MemberSummary
          route?: {
            track?: TrackKey
            agent?: string
            model?: string
            effort?: string
            effectiveCliModel?: string
            effectiveCliEffort?: string
            workspaceIsolation?: WorkspaceIsolation
            worktreeMode?: WorktreeMode
            availabilityWarning?: string | null
            hopIndex?: number
          }
          workspaceManifest?: WorkspaceManifestSummary | null
        }
        code?: string
        error?: string
        uncertain?: boolean
      }
    }
    'router.promptManage': {
      input: {
        action: 'list' | 'import' | 'toggle' | 'remove' | 'reload' | 'export_override'
        path?: string
        mode?: 'link' | 'snapshot'
        namespace?: string
        label?: string
        sourceId?: string
        enabled?: boolean
        agentKey?: string
        content?: string
      }
      output: {
        ok: boolean
        sources?: RouterConfigData['prompts']['sources']
        totalMembers?: number
        error?: string
      }
    }
    'router.configGet': {
      input: { forceRefresh?: boolean }
      output: {
        ok: boolean
        config: RouterConfigData
        agentCatalog: OrcaAgentCatalog
      }
    }
    'router.configSet': {
      input: { patch: Record<string, unknown> }
      output: { ok: boolean; config?: RouterConfigData; error?: string }
    }
    'router.configAutoRecommend': {
      input: { forceRefresh?: boolean }
      output: { ok: boolean; config?: RouterConfigData; agentCatalog?: OrcaAgentCatalog; error?: string }
    }
    'router.dismissMigrationNotice': {
      input: Record<string, never>
      output: { ok: boolean; migrationState: MigrationState }
    }
    'router.focusTerminal': {
      input: { terminalId: string }
      output: { ok: boolean; focused: boolean; error?: string }
    }
  }

  interface PluginPanelEvents {
    'router.updated': {
      reason: string
      workspaceName: string | null
    }
    'router.navigate': {
      id: string
      view: string
      filter?: string
      createdAt: number
      expiresAt: number
    }
  }
}
