export {}

export type TrackKey = 'deep' | 'balanced' | 'execution'
export type WorktreeMode = 'current' | 'new-child'
export type DispatchMode = 'launch' | 'worktree'

export type OrcaModelInfo = {
  id: string
  resolvedModel: string
  label: string
  description: string
  isDefault: boolean
  defaultEffort: string | null
  efforts: Array<{ value: string; label: string }>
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
  slug: string
  name: string
  division: string
  description: string
  origin: string
  implementation: boolean
  recommendedTrack: TrackKey
  recommendedAgent: string
  recommendedModel: string
  recommendedEffort: string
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
  selection: {
    mode: string
    fallback: string
    defaultAgent: string
    rulesFile: string | null
  }
  routing: {
    autoInitialized: boolean
    defaultAgent: string
    tracks: Record<TrackKey, TrackConfig>
    divisions: Record<string, string>
    agents: Record<string, MemberRouteOverride>
  }
}

export type SessionModeState = {
  enabled: boolean
  scope?: string
  scopeKey?: string
  matchedBy?: string
  workspaceEnabled?: boolean
  workspaceScopeKey?: string | null
  requestedScope?: string
  scopeFallback?: boolean
  scopeFallbackReason?: string
  entry?: {
    enabled: boolean
    updatedAt: string
    updatedBy: string
    workspace?: string
  } | null
  source?: string
}

export type FocusedWorkspaceInfo = {
  workspaceId: string | null
  projectId: string | null
  hostId: string | null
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
  runId: string | null
  proposalId: string | null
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
  recommendedAgent: string
  triggers: number
  healthScore: number
  recommendation: string
}

export type SkillOptProposalSummary = {
  proposalId: string
  runId: string
  status: string
  proposalKind?: string
  targetType?: string
  targetName?: string
  memberKey?: string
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
  windowDays: number
  scannedEvents: number
  scannedOrcaSessions: number
  validSessions: number
  watermark: { lastRunAt: string; lastEventCount: number }
  diagnostics: {
    triageDecisions: Array<Record<string, unknown>>
    regressionAlerts: RegressionAlert[]
    modelMismatchSuggestions: ModelMismatchSuggestion[]
    selectedTargets: Array<{
      targetKey: string
      triggers: number
      successCount: number
      failureCount: number
      healthScore: number
    }>
  }
}

export type RouterStatusSnapshot = {
  ok: boolean
  pluginVersion: string
  dataDir: string
  ipcPort: number | null
  focusedWorkspace: FocusedWorkspaceInfo | null
  mode: SessionModeState
  globalDefaultEnabled: boolean
  catalogSummary: {
    totalMembers: number
    divisions: DivisionSummary[]
    sourceCount: number
  }
  routing: RouterConfigData['routing']
  agentCatalog?: OrcaAgentCatalog
  manifestCacheSize: number
  recentStats: Record<string, unknown>
  liveAgents: LiveAgentInfo[]
  dispatches: TrackedDispatch[]
  skilloptSummary: {
    stagedCount: number
    adoptedCount: number
    totalProposals: number
    regressionAlerts: RegressionAlert[]
    modelMismatchSuggestions: ModelMismatchSuggestion[]
    lastHarvestAt: string | null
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
      }
    }
    'router.status': {
      input: { workspace?: string }
      output: RouterStatusSnapshot
    }
    'router.sessionMode': {
      input: {
        action: 'on' | 'off' | 'status'
        scope?: 'conversation' | 'workspace' | 'global'
        workspace?: string
      }
      output: {
        ok: boolean
        enabled?: boolean
        scope?: string
        scopeKey?: string
        matchedBy?: string
        workspaceEnabled?: boolean
        workspaceScopeKey?: string | null
        code?: string
        error?: string
      }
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
        agentKey: string
        taskDescription: string
        track?: TrackKey
        agent?: string
        model?: string
        effort?: string
        worktreeMode?: WorktreeMode
        dispatchMode?: DispatchMode
        supervised?: boolean
        files?: string[]
      }
      output: {
        ok: boolean
        dispatch?: DispatchRecord
        resolved?: {
          member?: MemberSummary
          route?: {
            track?: TrackKey
            agent?: string
            model?: string
            effort?: string
            effectiveCliModel?: string
            effectiveCliEffort?: string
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
        action: 'harvest' | 'list_proposals' | 'get_proposal' | 'stage_proposal' | 'reject_proposal' | 'automation_template'
        windowDays?: number
        minTriggers?: number
        maxTargets?: number
        runId?: string
        proposalId?: string
        status?: string
        reason?: string
        schedule?: string
        timezone?: string
        agent?: string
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
        notes?: string
      }
      output: Record<string, unknown>
    }
    'router.skilloptApprovalToken': {
      input: { proposalId: string; action: 'adopt' | 'rollback' }
      output: { ok: boolean; token?: string; expiresAt?: number; error?: string }
    }
    'router.skilloptApply': {
      input: {
        action: 'adopt' | 'rollback' | 'check_drift'
        runId?: string
        proposalId: string
        scope?: string
        force?: boolean
      }
      output: { ok: boolean; error?: string; [key: string]: unknown }
    }
    'router.automations': {
      input: {
        action: 'list' | 'create_weekly'
        agent?: string
        schedule?: string
        timezone?: string
      }
      output: {
        ok: boolean
        automations?: Array<{
          id: string
          name: string
          agent: string
          schedule: string | null
          enabled: boolean
          createdByThisPlugin: boolean
        }>
        automationId?: string
        error?: string
      }
    }
    // Needs host method `terminal.focus`; the worker answers `{ ok: false, focused: false }` without it.
    'router.focusTerminal': {
      input: { terminalId: string }
      output: { ok: boolean; focused: boolean }
    }
  }

  interface PluginPanelEvents {
    'router.updated': {
      reason: string
      enabled: boolean
      workspaceName: string | null
      regressionCount: number
    }
  }
}
