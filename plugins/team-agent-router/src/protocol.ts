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
  field: string
  requested: string
  effective: string
  reason: string
  actionHint: string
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
}

export type MemberRouteOverride = {
  track?: TrackKey
  agent?: string
  model?: string
  effort?: string
  worktreeMode?: WorktreeMode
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

export type RegressionAlert = {
  priority: 'P1'
  code: 'POST_ADOPT_REGRESSION'
  targetKey: string
  targetType?: string
  targetName?: string
  runId: string | null
  proposalId: string | null
  adoptedAt?: string | null
  model?: string | null
  preValidSessions?: number
  postValidSessions?: number
  preSObs?: number
  postSObs?: number
  deltaObs?: number
  preFailureRate?: number
  postFailureRate?: number
  deltaFailureRate?: number
  deltaErrorRate?: number
  preAvgMarginalTokens?: number
  postAvgMarginalTokens?: number
  tokenGrowthRatio?: number
  triggers?: number
  baselineHealth: number
  currentHealth: number
  failureRate: number
  recommendation: string
}

export type ModelMismatchSuggestion = {
  priority: 'P2'
  code: 'TARGET_MODEL_MISMATCH'
  targetKey: string
  recommendedTrack: TrackKey
  recommendedModel?: string | null
  recommendedAgent: string | null
  triggers: number
  healthScore: number
  modelComparison?: Record<string, unknown> | null
  recommendation: string
}

export type CoverageReport = {
  orchestrationWorkers: {
    level: 'full' | 'unavailable'
    scannedDispatches: number
    note: string
  }
  localHookedTools: {
    level: 'partial'
    hookedAgents: string[]
    observedEvents?: number
    note: string
  }
  sessionTokenMetadata: {
    level: 'partial'
    scannedSessions: number
    enrichedSessions?: number
    note: string
  }
  freeSessionsSummary: {
    level: 'summary_only'
    scannedSessions?: number
    note: string
  }
  explicitBlindSpots: string[]
}

export type SkillOptAttentionSnapshot = {
  regressionCount: number
  stagedProposalCount: number
  driftCount: number
  activeRegressionKeys: string[]
  stagedProposalIds: string[]
  lastHarvestAt?: string | null
  coverageReport?: CoverageReport | null
}

export type StatusBarPriority = 'P0' | 'P1' | 'P2' | 'P3' | 'P4'

export type NavigationIntent = {
  id: string
  view: 'roster' | 'routing' | 'skillopt' | 'skills' | 'status' | string
  filter?: string
  createdAt: number
  expiresAt: number
}

export type SkillOptProposalSummary = {
  proposalId: string
  runId: string
  status: string
  proposalKind?: string
  targetType?: string
  assetClass?: string
  targetName?: string
  memberKey?: string
  sourcePath?: string
  targetPath?: string
  scope?: string
  mode?: string
  ownershipCategory?: string
  createdAt?: string
  updatedAt?: string
  gatePassed?: boolean
  notes?: string
  evalJudge?: {
    rubricVersion?: string
    baselineScores?: Record<string, number>
    candidateScores?: Record<string, number>
    abOrderWinner?: string
    baOrderWinner?: string
    summary?: string
  } | null
}

export type SkillOptDriftItem = {
  runId: string | null
  proposalId: string | null
  targetKey: string
  targetType: string
  targetName: string
  targetPath: string
  upstreamDrifted: boolean
  targetModifiedSinceAdopt: boolean
  driftKind?: string
  reason?: string
}

export type SkillOptDefectTarget = {
  targetKey: string
  triggers: number
  successCount: number
  failureCount: number
  healthScore: number
  sObs?: number
  failureExcerpts?: string[]
  successExcerpts?: string[]
}

export type SkillOptProposalDetail = SkillOptProposalSummary & {
  candidateContent?: string
  diff?: string
  gate?: {
    passed: boolean
    reasons?: string[]
  } | null
}

export type SkillOptHarvestReport = {
  ok: boolean
  status: string
  source?: string
  windowDays: number
  scannedEvents: number
  scannedDispatches?: number
  scannedOrcaSessions: number
  validSessions: number
  coverageReport?: CoverageReport
  watermark: {
    schemaVersion?: number
    lastRunAt: string | null
    lastEventCount: number
    tarLogOffset?: number
    orchestrationCursors?: Record<string, unknown>
    referencedPlanIds?: string[]
    notifiedKeys?: {
      regressions: Record<string, string>
      proposals: Record<string, string>
    }
  }
  diagnostics: {
    outcomeBreakdown?: Record<string, unknown>
    triageSummary?: Record<string, unknown>
    buckets?: Array<Record<string, unknown>>
    triageDecisions: Array<Record<string, unknown>>
    regressionAlerts: RegressionAlert[]
    modelMismatchSuggestions: ModelMismatchSuggestion[]
    selectedTargets: Array<{
      targetKey: string
      triggers: number
      successCount: number
      failureCount: number
      healthScore: number
      sObs?: number
      failureExcerpts?: string[]
      successExcerpts?: string[]
    }>
  }
}

export type RouterStatusSnapshot = {
  ok: boolean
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
  agentCatalog?: OrcaAgentCatalog
  manifestCacheSize: number
  recentStats: Record<string, unknown>
  liveAgents: LiveAgentInfo[]
  dispatches?: TrackedDispatch[]
  attentionSnapshot?: SkillOptAttentionSnapshot
  skilloptSummary: {
    stagedCount: number
    adoptedCount: number
    totalProposals: number
    driftCount?: number
    drifts?: SkillOptDriftItem[]
    regressionAlerts: RegressionAlert[]
    modelMismatchSuggestions: ModelMismatchSuggestion[]
    selectedTargets?: SkillOptDefectTarget[]
    lastHarvestAt: string | null
    coverageReport?: CoverageReport | null
  }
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
        selectedProposalId?: string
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
        proposals: SkillOptProposalSummary[]
        activeProposalDetail: SkillOptProposalDetail | null
        pendingNavigationIntent?: NavigationIntent | null
        attentionSnapshot?: SkillOptAttentionSnapshot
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
      }
      output: {
        ok: boolean
        dispatch?: DispatchRecord & { focusHint?: string | null; surface?: string | null }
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
    'router.skilloptHarvest': {
      input: {
        windowDays?: number
        minTriggers?: number
        maxTargets?: number
        includeFreeSessions?: boolean
      }
      output: SkillOptHarvestReport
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
      input: { workspace?: string }
      output: RouterStatusSnapshot
    }
    'router.status': {
      input: { workspace?: string }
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
      }
      output: {
        ok: boolean
        dispatch?: DispatchRecord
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
    'router.skillopt': {
      input: {
        action: 'harvest' | 'list' | 'list_proposals' | 'get' | 'get_proposal' | 'stage_proposal' | 'reject' | 'reject_proposal' | 'check_drift'
        windowDays?: number
        minTriggers?: number
        maxTargets?: number
        runId?: string
        proposalId?: string
        status?: string
        reason?: string
        targetType?: 'skill' | 'prompt'
        assetClass?: string
        targetName?: string
        memberKey?: string
        baseContent?: string
        candidateContent?: string
        evalJudge?: Record<string, unknown>
        availableSuccessCount?: number
        proposalKind?: 'refinement' | 'incubation'
        sourcePath?: string
        targetPath?: string
        notes?: string
      }
      output: Record<string, unknown>
    }
    'router.skilloptApply': {
      input: {
        action: 'adopt' | 'rollback' | 'reject' | 'adoptOwnership' | 'check_drift'
        runId?: string
        proposalId?: string
        skillName?: string
        scope?: string
        force?: boolean
        reason?: string
      }
      output: { ok: boolean; error?: string; [key: string]: unknown }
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
      regressionCount: number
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
