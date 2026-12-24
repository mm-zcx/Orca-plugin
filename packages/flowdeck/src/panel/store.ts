/**
 * packages/flowdeck/src/panel/store.ts
 *
 * 6-slice partitioned readonly state store for Orca FlowDeck narrow-sidebar panel:
 *   1. `workspace` — active workspace, backend, host kind, coexistence, onboarding, skills, preset
 *   2. `board`     — tickets, search query, triage filter
 *   3. `map`       — map info, child tickets, per-ticket overrides, server precomputed plan
 *   4. `workroute` — active tickets, orchestration runs, gates, filter, strip expanded, worker preview
 *   5. `routing`   — config.json v1, catalog, concurrency, dual-granularity cooldowns, role roster, break form
 *   6. `ui`        — theme, locale, activeTab, subview, popover, demand/confirm drafts, banner, toasts, now
 *
 * Zero React, zero browser storage APIs, zero Node built-ins.
 */
import type {
  AgentConcurrencyStats,
  CodeHygieneSnapshot,
  CooldownEntry,
  DemandPlanResult,
  DepartmentIndex,
  ExternalPonytailCoexistenceStatus,
  FlowDeckBootstrapData,
  FlowDeckConfigV1,
  FlowDeckHygieneChangedEvent,
  HostKind,
  HygieneGetResult,
  LeanCodingLevel,
  LeanCodingRulesStatusResult,
  LegacyCoexistenceStatus,
  LocalOrcaWorkspace,
  MemberSkillSummary,
  NavigationIntent,
  OnboardingStateData,
  OrcaAgentCatalog,
  OrchestrationSnapshotData,
  OrchestrationWorkerReadResult,
  PlanPrincipleChecklistResult,
  RosterSearchResult,
  RoutingHealthResult,
  RulesOptInResult,
  TrackId,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
  WorkRouteSnapshotData,
} from '../../../../plugins/flowdeck/src/orca-types.ts'
import type {
  SnapshotReadData,
  TicketsDetailData,
  TicketsMapDetailData,
} from '../shared/api-contract/index.ts'
import {
  EMPTY_DEPARTMENT_INDEX,
  getEffectiveSmartRouting,
  listMemberSkillsWithDepartment,
  mapRosterSearchToPanelItems,
  type PanelGateItem,
  type PanelRoleItem,
  type PanelRunItem,
  type PanelTicket,
  type PanelWorkRouteItem,
  type RoutingPreviewContext,
} from './domain/routing-preview.ts'
import {
  normalizeScopePath,
  shouldAcceptWorkRouteScope,
} from './domain/work-route-takeover.ts'

export type ThemeMode = 'dark' | 'light'
export type LocaleMode = 'zh' | 'en'
export type PrimaryTabId = 'board' | 'map-v2' | 'workroute'
export type EnvSectionId = 'env' | 'routing' | 'skills' | 'settings'
export type PopoverId = 'workspace' | 'preset' | 'skills' | null
export type WorkRouteFilterId = 'all' | 'attention' | 'orchestration'
export type BoardStateFilter = 'all' | 'open' | 'closed'
export type MapArchiveMode = 'active' | 'archived'
export type MapTicketStatusFilter = 'all' | 'ready' | 'blocked' | 'done'

export type PanelSubviewItem =
  | { readonly kind: 'env-settings'; readonly section: EnvSectionId; readonly sourceTab?: PrimaryTabId }
  | { readonly kind: 'new-demand'; readonly sourceTab?: PrimaryTabId }
  | { readonly kind: 'confirm-dispatch'; readonly ticketKey: string; readonly sourceTab?: PrimaryTabId }
  | { readonly kind: 'map-orchestration'; readonly sourceTab?: PrimaryTabId }
  | { readonly kind: 'ticket-detail'; readonly ticketKey: string; readonly sourceTab?: PrimaryTabId }

export type PanelSubview = null | PanelSubviewItem

export const MAX_TICKET_DETAIL_DEPTH = 3

export function pushTicketDetailToStack(
  stack: readonly PanelSubviewItem[],
  ticketKey: string,
  sourceTab: PrimaryTabId,
): {
  readonly stack: readonly PanelSubviewItem[]
  readonly truncated: boolean
  readonly replacedTop: boolean
} {
  const existingIdx = stack.findIndex((item) => item.kind === 'ticket-detail' && item.ticketKey === ticketKey)
  if (existingIdx !== -1) {
    return {
      stack: stack.slice(0, existingIdx + 1),
      truncated: true,
      replacedTop: false,
    }
  }
  const detailCount = stack.filter((item) => item.kind === 'ticket-detail').length
  const nextItem: PanelSubviewItem = { kind: 'ticket-detail', ticketKey, sourceTab }
  if (detailCount >= MAX_TICKET_DETAIL_DEPTH && stack.length > 0 && stack[stack.length - 1]!.kind === 'ticket-detail') {
    return {
      stack: [...stack.slice(0, -1), nextItem],
      truncated: false,
      replacedTop: true,
    }
  }
  return {
    stack: [...stack, nextItem],
    truncated: false,
    replacedTop: false,
  }
}

export interface PanelMapContainer {
  readonly id: string
  readonly key: string
  readonly effortId?: string
  readonly kind: 'map' | 'spec'
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly url?: string
  readonly labels: readonly string[]
}

export interface TicketDetailBlocker {
  readonly key: string
  readonly title?: string
  readonly state?: string
}

export interface TicketDetailState {
  readonly ticketKey: string
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly body: string
  readonly url?: string
  readonly labels: readonly string[]
  readonly blockedBy: readonly TicketDetailBlocker[]
  readonly commentsCount: number
  readonly loading: boolean
  readonly error: string | null
  readonly sourceTab: 'board' | 'map-v2'
}

export interface QuickSkillEntry {
  readonly name: string
  readonly desc: string
  readonly tone: 'info' | 'warning' | 'purple' | 'success'
}

export interface DispatchRetryPayload {
  readonly ticketKey: string
  readonly title: string
  readonly body: string
  readonly track?: TrackId
  readonly roleKey?: string
  readonly isolation?: WorkspaceIsolation
}

export interface DispatchBannerState {
  readonly tone: 'info' | 'warning' | 'danger' | 'success'
  readonly kind: 'failover' | 'manual' | 'all_cooled' | 'uncertain' | 'dispatched' | 'created_undispatched' | 'info'
  readonly title: string
  readonly detail: string
  readonly ticketKey?: string
  readonly showWorkRouteAction?: boolean
  readonly retryPayload?: DispatchRetryPayload
}

export interface PanelToast {
  readonly id: string
  readonly message: string
  readonly tone: 'info' | 'warning' | 'danger' | 'success'
}

export interface SkillDocPreviewState {
  readonly skillName: string
  readonly lang: 'zh' | 'en'
  readonly zh?: string
  readonly en?: string
  readonly loading?: boolean
}

export interface WorkspaceSlice {
  readonly name: string
  readonly path: string
  readonly hostFocusedCwd?: string | null
  readonly workspaces: readonly LocalOrcaWorkspace[]
  readonly pinned: boolean
  readonly isGit: boolean
  readonly hostKind: HostKind
  readonly backendId: string
  readonly omittedHostIds: readonly string[]
  readonly preset: Partial<WorkspaceDispatchPresetV1>
  readonly coexistence: LegacyCoexistenceStatus
  readonly coexistenceDismissed: boolean
  readonly needsPostMigrationConfirmation: boolean
  readonly onboardingDismissed: boolean
  readonly onboarding: OnboardingStateData | null
  readonly rulesStatus: RulesOptInResult | null
  readonly leanRulesStatus: LeanCodingRulesStatusResult | null
  readonly externalPonytailCoexistence: ExternalPonytailCoexistenceStatus | null
  readonly bandDirDetected: boolean
  readonly skillLang: 'zh' | 'en'
  readonly skills: readonly QuickSkillEntry[]
  readonly quickSkillQuery: string
  readonly skillDocPreview: SkillDocPreviewState | null
  readonly checksSummary: { readonly status: 'ok' | 'warn' | 'fail'; readonly passed: number; readonly total: number; readonly detail: string }
}

export interface BoardSlice {
  readonly tickets: readonly PanelTicket[]
  readonly query: string
  readonly stateFilter: BoardStateFilter
  readonly loading: boolean
  readonly refreshing?: boolean
  readonly rev: number
  readonly error: string | null
}

export interface MapRedispatchFeedback {
  readonly ticketKey: string
  readonly mode: 'redispatch_new_task' | 'skill_followup_same_worker'
  readonly ok: boolean
  readonly message: string
  readonly roleKey?: string
  readonly cancelledTaskId?: string
  readonly stoppedDispatchId?: string
  readonly followUpCommand?: string
  readonly principleChecklist?: PlanPrincipleChecklistResult
}

export interface MapSlice {
  readonly containers: readonly PanelMapContainer[]
  readonly archiveMode: MapArchiveMode
  readonly selectedContainerId: string
  readonly mapKey: string
  readonly mapTitle: string
  readonly mapKind: 'map' | 'spec'
  readonly mapState: 'open' | 'closed'
  readonly mapUrl: string | null
  readonly tickets: readonly PanelTicket[]
  readonly statusFilter: MapTicketStatusFilter
  readonly loading: boolean
  readonly syncingLive: boolean
  readonly feedSource: string | null
  readonly error: string | null
  readonly overrides: Readonly<
    Record<
      string,
      {
        readonly agent?: string
        readonly track?: TrackId
        readonly roleKey?: string
      }
    >
  >
  readonly serverPlan: DemandPlanResult | null
  readonly redispatchBusyTicket?: string | null
  readonly redispatchFeedback?: MapRedispatchFeedback | null
  readonly skillFollowUpTicket?: string | null
  readonly skillFollowUpDraft?: {
    readonly skillKey: string
    readonly text: string
  }
}

export type WorkRouteRuntimeStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface GateConfirmationState {
  readonly status: 'sending' | 'awaiting_confirm' | 'unconfirmed'
  readonly optionText: string
  readonly sentAt: number
}

export interface PendingDangerConfirmState {
  readonly kind: 'stop-worker' | 'dismiss-ticket'
  readonly targetId: string
  readonly title: string
  readonly detail: string
}

export interface LocatedTargetState {
  readonly kind: 'ticket' | 'gate' | 'run'
  readonly key: string
  readonly locatedAt: number
}

export interface WorkRouteSlice {
  readonly tickets: readonly PanelWorkRouteItem[]
  readonly runs: readonly PanelRunItem[]
  readonly gates: readonly PanelGateItem[]
  readonly filter: WorkRouteFilterId
  readonly stripExpanded: boolean
  readonly workerReadPreview: OrchestrationWorkerReadResult | null
  readonly hygieneSnapshot: CodeHygieneSnapshot | null
  readonly hygieneExpanded: boolean
  readonly hygieneLoading: boolean
  readonly runtimeStatus: WorkRouteRuntimeStatus
  readonly runtimeError: string | null
  readonly syncedAt: number | null
  readonly orchestrationAt: number
  readonly liveStatusAvailable: boolean
  readonly orchestrationAvailable: boolean
  readonly orchestrationDetail: string | null
  readonly pendingActions: Readonly<Record<string, string>>
  readonly gateConfirmations: Readonly<Record<string, GateConfirmationState>>
  readonly locatedTarget: LocatedTargetState | null
  readonly openMenuKey: string | null
  readonly confirmDanger: PendingDangerConfirmState | null
  readonly finishedExpanded: boolean
  readonly legacyRunsExpanded: boolean
}

export interface ManualBreakFormState {
  readonly agent: string
  readonly scope: 'agent' | 'model'
  readonly model: string
  readonly durationMin: number
}

export interface DepartmentScopeDraftState {
  readonly deptId: string | null
  readonly zh: string
  readonly en: string
}

export interface RoutingSlice {
  readonly config: FlowDeckConfigV1
  readonly catalog: OrcaAgentCatalog | null
  readonly concurrency: Readonly<Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>>>
  readonly cooldowns: readonly CooldownEntry[]
  readonly rosterExtra: readonly PanelRoleItem[]
  readonly rosterLive: readonly PanelRoleItem[] | null
  readonly departmentIndex: DepartmentIndex
  readonly memberSkills: readonly MemberSkillSummary[]
  readonly rosterLoading: boolean
  readonly manualBreakOpen: boolean
  readonly manualBreakForm: ManualBreakFormState
  readonly trackEdit: TrackId | null
  readonly capsExpanded: boolean
  readonly fidelityBannerExpanded: boolean
  readonly rosterExpanded: boolean
  readonly rosterQuery: string
  readonly scopeDraft: DepartmentScopeDraftState
}

export interface DemandFormState {
  readonly title: string
  readonly body: string
  readonly trackOverride: TrackId | ''
  readonly roleOverride: string
  readonly isolationOverride: WorkspaceIsolation | ''
}

export interface ConfirmDraftState {
  readonly ticketKey: string
  readonly ticketTitle?: string
  readonly ticketBody?: string
  readonly hopIndex: number | null
  readonly agentOverride: string
  readonly surface: 'auto' | 'chat' | 'terminal'
  readonly isolation: WorkspaceIsolation
  readonly roleKey: string
  readonly leanCodingLevel: LeanCodingLevel | ''
}

export interface UiSlice {
  readonly theme: ThemeMode
  readonly locale: LocaleMode
  readonly activeTab: PrimaryTabId
  readonly subview: PanelSubview
  readonly subviewStack: readonly PanelSubviewItem[]
  readonly popover: PopoverId
  readonly demandForm: DemandFormState
  readonly demandFormError: string | null
  /** W2-6 (#180)：智谱用量 API Key 是否已配置（worker 侧 usage-key.json）；null = 尚未查询。密钥明文永不进入面板状态。 */
  readonly usageKeySet: boolean | null
  readonly confirmDraft: ConfirmDraftState
  readonly ticketDetail: TicketDetailState | null
  readonly ticketDetailCache: Readonly<Record<string, TicketDetailState>>
  readonly dispatchBanner: DispatchBannerState | null
  readonly dispatchBusyTickets: Readonly<Record<string, boolean>>
  readonly presetSaving: boolean
  readonly toasts: readonly PanelToast[]
  readonly now: number
  readonly booted: boolean
  readonly busyAction: string | null
  readonly compactPresetLabel: boolean
}

export interface FlowDeckPanelState {
  readonly workspace: WorkspaceSlice
  readonly board: BoardSlice
  readonly map: MapSlice
  readonly workroute: WorkRouteSlice
  readonly routing: RoutingSlice
  readonly ui: UiSlice
}

export type PanelSliceName = keyof FlowDeckPanelState

export type DemoPresetId =
  | 'pure_off'
  | 'routing_normal'
  | 'failover_spillover'
  | 'role_roster_open'
  | 'lean_off'
  | 'lean_observed'
  | 'lean_partial_drift'
  | 'lean_band_bridge'

export function createDefaultConfig(): FlowDeckConfigV1 {
  return {
    version: 1,
    modules: { smartRouting: true, leanCoding: false },
    leanCoding: { defaultLevel: 'full', bandBridge: false },
    dispatch: {
      agent: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      launchSurface: 'auto',
      deliveryMode: 'auto',
      workspaceIsolation: 'current',
    },
    routing: {
      autoInitialized: true,
      tracks: {
        deep: {
          agent: 'claude',
          model: 'claude-opus-4-6',
          effort: 'high',
          workspaceIsolation: 'new-child',
          fallbacks: [
            { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
            { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
            { agent: 'dsh', model: 'deepseek-r1', effort: 'high' },
          ],
        },
        balanced: {
          agent: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'high',
          workspaceIsolation: 'current',
          fallbacks: [
            { agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' },
            { agent: 'dsh', model: 'deepseek-v3', effort: 'medium' },
            { agent: 'opencode', model: 'claude-sonnet-4-6', effort: 'medium' },
          ],
        },
        execution: {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'medium',
          workspaceIsolation: 'new-child',
          fallbacks: [
            { agent: 'antigravity', model: 'gemini-helium', effort: 'medium' },
            { agent: 'claude', model: 'claude-haiku-4-5', effort: 'medium' },
            { agent: 'opencode', model: 'gpt-5.4', effort: 'medium' },
          ],
        },
      },
      divisions: {},
      agents: {},
      agentPolicies: {
        claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }] },
        antigravity: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'dsh', model: 'deepseek-v3', effort: 'medium' }] },
        codex: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'antigravity', model: 'gemini-helium', effort: 'medium' }] },
        dsh: { maxConcurrent: 3, overflowPolicy: 'spillover', fallbacks: [] },
        opencode: { maxConcurrent: 2, overflowPolicy: 'serial', fallbacks: [] },
      },
      concurrency: {
        overflowPolicy: 'spillover',
        countWaitingAsActive: false,
      },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources: [
        { id: 'pack-agency', label: 'agency-agents', mode: 'snapshot', enabled: false },
      ],
    },
  }
}

const DEFAULT_SKILLS: readonly QuickSkillEntry[] = Object.freeze([
  { name: 'prototype', desc: '低保真交互原型快速验证', tone: 'info' },
  { name: 'grilling', desc: '决策追问与边界压力测试', tone: 'warning' },
  { name: 'domain-modeling', desc: '术语表与 ADR 架构决策', tone: 'purple' },
  { name: 'orchestration', desc: 'Orca 原生多 Worker 编排指南', tone: 'success' },
])

export function createPresetState(preset: DemoPresetId = 'routing_normal', now = Date.now()): FlowDeckPanelState {
  const config = createDefaultConfig()
  const tickets: PanelTicket[] = [
    {
      key: '108',
      title: '窄侧栏合并信息架构与需求自动分配交互原型',
      labels: ['wayfinder:prototype', 'ui'],
      body: '在 Orca 280-380px 窄侧栏验证模块开关、需求自动分配、并发水位与双粒度冷却落位。',
      parentKey: '105',
      wave: 2,
      writeTargets: ['docs/prototype/unified-narrow-pane/'],
      readOnly: false,
    },
    {
      key: '109',
      title: 'MCP 工具面收敛与最小上下文 Token 预算',
      labels: ['wayfinder:research', 'mcp'],
      body: '收拢双插件 16 个 MCP 工具至统一精简面并锁定 ROLE_BRIEF_MAX_PERSONA_BYTES 上限。',
      parentKey: '105',
      wave: 2,
      writeTargets: ['docs/adr/0010-mcp-token-budget.md'],
      readOnly: false,
    },
    {
      key: '112',
      title: '实现单一 Orca 兼容层 cli-transport 与 relayed-wsl 分类',
      labels: ['wayfinder:impl', 'compat'],
      body: '合并双 CLI 包装层，补齐 ORCA_* 环境变量剥离与 relayed-wsl 路由防护。',
      parentKey: '105',
      wave: 1,
      writeTargets: ['plugins/flowdeck/src/orca-compat/'],
      readOnly: false,
    },
    {
      key: '113',
      title: '补齐 orca-compat 静态边界审计与单测套件',
      labels: ['wayfinder:impl', 'test'],
      body: '扫描全仓禁止 orca-compat 之外导入 node:child_process，覆盖 5 级宿主分类。',
      parentKey: '105',
      wave: 1,
      writeTargets: ['plugins/flowdeck/src/orca-compat/'],
      readOnly: false,
    },
    {
      key: '114',
      title: '只读核查双旧插件迁移清单与残留技能哈希',
      labels: ['wayfinder:research'],
      body: '只读核查 .matt-deck-skills.json 与 .tar-skills.json 合并规则。',
      parentKey: '105',
      wave: 3,
      deps: ['112', '113'],
      writeTargets: [],
      readOnly: true,
    },
  ]

  let concurrency: Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>> = {
    claude: { working: 1, starting: 0, waiting: 1 },
    antigravity: { working: 0, starting: 0, waiting: 0 },
    codex: { working: 0, starting: 0, waiting: 0 },
    dsh: { working: 0, starting: 0, waiting: 0 },
    opencode: { working: 0, starting: 0, waiting: 0 },
  }
  let cooldowns: CooldownEntry[] = []
  let gates: PanelGateItem[] = []
  let runs: PanelRunItem[] = []
  let workRouteTickets: PanelWorkRouteItem[] = [
    {
      key: '109',
      title: 'MCP 工具面收敛与最小上下文 Token 预算',
      state: 'working',
      live: true,
      agent: 'claude',
      surface: 'Chat',
      branch: 'ticket-109-mcp-token-budget',
      pr: null,
      updated: '2 分钟前',
    },
  ]
  let coexistenceDetected = false
  let activeTab: PrimaryTabId = 'board'
  let subview: PanelSubview = null
  let stripExpanded = false
  let rosterExpanded = false
  let dispatchBanner: DispatchBannerState | null = null
  let needsPostMigrationConfirmation = false
  let workspacePreset: Partial<WorkspaceDispatchPresetV1> = {}
  let hygieneSnapshot: CodeHygieneSnapshot | null = null
  let hygieneExpanded = false
  let leanRulesStatus: LeanCodingRulesStatusResult | null = null
  let externalPonytailCoexistence: ExternalPonytailCoexistenceStatus | null = null
  let bandDirDetected = false

  if (preset === 'pure_off') {
    config.modules.smartRouting = false
  } else if (preset === 'routing_normal') {
    config.modules.smartRouting = true
    runs = [
      {
        id: 'run_105_w3',
        title: 'Map #105 Wave 3 调研与原型',
        status: 'running',
        coordinator: 'antigravity',
        wavesDone: '1/3',
        activeWorkers: 1,
      },
    ]
  } else if (preset === 'failover_spillover') {
    config.modules.smartRouting = true
    coexistenceDetected = true
    needsPostMigrationConfirmation = true
    concurrency = {
      claude: { working: 1, starting: 0, waiting: 1 },
      antigravity: { working: 2, starting: 0, waiting: 0 },
      codex: { working: 1, starting: 0, waiting: 0 },
      dsh: { working: 0, starting: 0, waiting: 0 },
      opencode: { working: 0, starting: 0, waiting: 0 },
    }
    cooldowns = [
      {
        key: 'agent:claude',
        scope: 'agent',
        agent: 'claude',
        model: null,
        reasonKind: 'usage_limit',
        source: 'auto_structured',
        expiresAt: now + 12 * 60 * 1000 + 18 * 1000,
        remainingMs: 12 * 60 * 1000 + 18 * 1000,
        message: '429 / 5h 额度触顶 (被动探针 auto_structured)',
      },
      {
        key: 'model:codex:gpt-5.4',
        scope: 'model',
        agent: 'codex',
        model: 'gpt-5.4',
        reasonKind: 'rate_limit_429',
        source: 'auto_structured',
        expiresAt: now + 8 * 60 * 1000 + 42 * 1000,
        remainingMs: 8 * 60 * 1000 + 42 * 1000,
        message: '单模型限流 (其他模型仍可用)',
      },
    ]
    gates = [
      {
        id: 'gate_112',
        ticketKey: '112',
        runId: 'run_105_w3',
        title: 'Worker 切备用前确认：#112 三次尝试后需人工裁决',
        detail: 'claude 整冷却、antigravity 满并发(2/2)；按 Q3=A 硬门控，请裁决继续切 dsh 或暂停等待。',
        options: ['批准切 dsh 继续', '等待 claude 解锁', '暂缓此票'],
        status: 'pending',
      },
    ]
    runs = [
      {
        id: 'run_105_w3',
        title: 'Map #105 合并架构 Wave 3',
        status: 'running',
        coordinator: 'dsh (从 claude 切备用)',
        wavesDone: '1/3',
        activeWorkers: 2,
      },
    ]
    workRouteTickets = [
      {
        key: '109',
        title: 'MCP 工具面收敛与最小上下文 Token 预算',
        state: 'working',
        live: true,
        agent: 'antigravity',
        surface: 'Chat',
        branch: 'ticket-109-mcp-token-budget',
        pr: 'PR #118',
        updated: '刚刚',
      },
      {
        key: '112',
        title: '实现单一 Orca 兼容层 cli-transport',
        state: 'blocked',
        live: true,
        agent: 'codex',
        surface: 'Terminal',
        branch: 'ticket-112-orca-compat',
        pr: null,
        updated: '2 分钟前',
        resumable: true,
        presence: 'exited',
      },
    ]
    stripExpanded = true
    activeTab = 'workroute'
    dispatchBanner = {
      tone: 'warning',
      kind: 'failover',
      title: '已自动切换备用路由（诚实披露）',
      detail: '领队路由 claude → dsh（claude 整 Agent 冷却剩余 12m，antigravity 满并发 2/2 溢出）。已发 1 条节流桌面提醒。',
    }
  } else if (preset === 'role_roster_open') {
    config.modules.smartRouting = true
    config.prompts.sources[0]!.enabled = true
    config.routing.agents['ws/orca-compat-guardian'] = { track: 'deep' }
    rosterExpanded = true
    subview = { kind: 'env-settings', section: 'routing' }
  } else if (preset === 'lean_off') {
    config.modules.smartRouting = true
    config.modules.leanCoding = false
    config.leanCoding = { defaultLevel: 'full', bandBridge: false }
    activeTab = 'workroute'
    hygieneExpanded = false
    hygieneSnapshot = null
    leanRulesStatus = {
      ok: true,
      status: 'absent',
      blockLevel: null,
      effectiveLevel: 'off',
      effectiveEnabled: false,
    }
  } else if (preset === 'lean_observed') {
    config.modules.smartRouting = true
    config.modules.leanCoding = true
    config.leanCoding = { defaultLevel: 'full', bandBridge: false }
    activeTab = 'workroute'
    hygieneExpanded = false
    bandDirDetected = true
    leanRulesStatus = {
      ok: true,
      status: 'present',
      filePath: '/workspace/Orca-plugin/AGENTS.md',
      blockLevel: 'full',
      effectiveLevel: 'full',
      effectiveEnabled: true,
    }
    hygieneSnapshot = {
      workspacePath: '/workspace/Orca-plugin',
      computedAt: now,
      level: 'full',
      coverage: {
        state: 'observed',
        reasons: ['local_git_and_hook'],
        gitObserved: true,
        testsObserved: true,
        externalBandObserved: false,
      },
      reuse: { reusePct: 74, reused: 14, created: 5 },
      callers: {
        openCount: 2,
        locations: [
          { symbol: 'classifyTrack', file: 'src/routing/classifier.ts', line: 142 },
          { symbol: 'buildWorkerSpec', file: 'src/delivery.ts', line: 88 },
        ],
      },
      tests: { state: 'pass', passed: 18, failed: 0, updatedAt: now },
      debt: { shortcutCount: 3, noTriggerCount: 1 },
      externalBand: null,
    }
  } else if (preset === 'lean_partial_drift') {
    config.modules.smartRouting = true
    config.modules.leanCoding = true
    config.leanCoding = { defaultLevel: 'full', bandBridge: false }
    workspacePreset = { leanCodingLevel: 'ultra' }
    activeTab = 'workroute'
    hygieneExpanded = true
    bandDirDetected = true
    leanRulesStatus = {
      ok: true,
      status: 'outdated',
      filePath: '/workspace/Orca-plugin/AGENTS.md',
      blockLevel: 'lite',
      effectiveLevel: 'ultra',
      effectiveEnabled: true,
      message: 'AGENTS.md block is lite, workspace effective level is ultra',
    }
    externalPonytailCoexistence = {
      detected: true,
      unmanagedSkills: ['ponytail'],
      claudeHooksDetected: true,
      bandDirDetected: true,
      bandDirPath: '~/.config/ponytail/band',
      checkedAt: now,
    }
    hygieneSnapshot = {
      workspacePath: '/workspace/Orca-plugin',
      computedAt: now,
      level: 'ultra',
      coverage: {
        state: 'partial',
        reasons: ['git_only_no_test_hook'],
        gitObserved: true,
        testsObserved: false,
        externalBandObserved: false,
      },
      reuse: { reusePct: null, reused: 1, created: 1 },
      callers: { openCount: 0, locations: [] },
      tests: { state: null },
      debt: { shortcutCount: 2, noTriggerCount: 1 },
      externalBand: null,
    }
  } else if (preset === 'lean_band_bridge') {
    config.modules.smartRouting = true
    config.modules.leanCoding = true
    config.leanCoding = { defaultLevel: 'full', bandBridge: true }
    activeTab = 'workroute'
    hygieneExpanded = true
    bandDirDetected = true
    leanRulesStatus = {
      ok: true,
      status: 'present',
      filePath: '/workspace/Orca-plugin/AGENTS.md',
      blockLevel: 'full',
      effectiveLevel: 'full',
      effectiveEnabled: true,
    }
    hygieneSnapshot = {
      workspacePath: '/workspace/Orca-plugin',
      computedAt: now,
      level: 'full',
      coverage: {
        state: 'observed',
        reasons: ['local_git_and_hook', 'external_claude_band_only'],
        gitObserved: true,
        testsObserved: true,
        externalBandObserved: true,
      },
      reuse: { reusePct: 74, reused: 14, created: 5 },
      callers: {
        openCount: 2,
        locations: [
          { symbol: 'classifyTrack', file: 'src/routing/classifier.ts', line: 142 },
          { symbol: 'buildWorkerSpec', file: 'src/delivery.ts', line: 88 },
        ],
      },
      tests: { state: 'pass', passed: 18, failed: 0, updatedAt: now },
      debt: { shortcutCount: 3, noTriggerCount: 1 },
      externalBand: {
        sourceLabel: 'External Ponytail Ledger (Claude Code only)',
        projectKey: 'Orca-plugin',
        costUsd: 12.4,
        tokensTotal: 1_800_000,
        tokensOutput: 410_000,
        agentMinutes: 42,
        twelveWeekSummary: { sessions: 19, activeWeeks: 6 },
        boardHtmlPath: '~/.config/ponytail/band/board.html',
      },
    }
  }

  return {
    workspace: {
      name: 'Orca-plugin',
      path: '/workspace/Orca-plugin',
      workspaces: [],
      pinned: false,
      isGit: true,
      hostKind: 'local',
      backendId: 'GitHub (mm-zcx/Orca-plugin)',
      omittedHostIds: ['relayed-wsl:Ubuntu'],
      preset: workspacePreset,
      coexistence: {
        legacyDeckInstalled: coexistenceDetected,
        legacyTarInstalled: coexistenceDetected,
        detectedPlugins: coexistenceDetected
          ? [
              { id: 'mattpocock-deck', source: 'plugins-lock' },
              { id: 'team-agent-router', source: 'plugins-lock' },
            ]
          : [],
        uninstallCommands: coexistenceDetected
          ? ['orca plugin uninstall mattpocock-deck', 'orca plugin uninstall team-agent-router']
          : [],
        dismissedForSession: false,
        canCleanLegacySkillManifests: !coexistenceDetected,
        legacySkillManifestPaths: [],
      },
      coexistenceDismissed: false,
      needsPostMigrationConfirmation,
      onboardingDismissed: false,
      onboarding: null,
      rulesStatus: null,
      leanRulesStatus,
      externalPonytailCoexistence,
      bandDirDetected,
      skillLang: 'zh',
      skills: DEFAULT_SKILLS,
      quickSkillQuery: '',
      skillDocPreview: null,
      checksSummary: { status: 'ok', passed: 6, total: 6, detail: '全部通过' },
    },
    board: {
      tickets,
      query: '',
      stateFilter: 'open',
      loading: false,
      rev: 1,
      error: null,
    },
    map: {
      containers: [
        {
          id: '105',
          key: '105',
          kind: 'map',
          title: 'Orca 统一插件合并与编排并发降本规划地图',
          state: 'open',
          labels: ['wayfinder:map'],
        },
      ],
      archiveMode: 'active',
      selectedContainerId: '105',
      mapKey: '105',
      mapTitle: 'Orca 统一插件合并与编排并发降本规划地图',
      mapKind: 'map',
      mapState: 'open',
      mapUrl: null,
      tickets,
      statusFilter: 'all',
      loading: false,
      syncingLive: false,
      feedSource: null,
      error: null,
      overrides: {},
      serverPlan: null,
    },
    workroute: {
      tickets: workRouteTickets,
      runs,
      gates,
      filter: 'all',
      stripExpanded,
      workerReadPreview: null,
      hygieneSnapshot,
      hygieneExpanded,
      hygieneLoading: false,
      runtimeStatus: 'ready',
      runtimeError: null,
      syncedAt: now,
      orchestrationAt: now,
      liveStatusAvailable: true,
      orchestrationAvailable: true,
      orchestrationDetail: null,
      pendingActions: {},
      gateConfirmations: {},
      locatedTarget: null,
      openMenuKey: null,
      confirmDanger: null,
      finishedExpanded: false,
      legacyRunsExpanded: false,
    },
    routing: {
      config,
      catalog: null,
      concurrency,
      cooldowns,
      rosterExtra: [],
      rosterLive: null,
      departmentIndex: EMPTY_DEPARTMENT_INDEX,
      memberSkills: [],
      rosterLoading: false,
      manualBreakOpen: false,
      manualBreakForm: {
        agent: 'claude',
        scope: 'agent',
        model: 'claude-sonnet-4-6',
        durationMin: 30,
      },
      trackEdit: null,
      capsExpanded: false,
      fidelityBannerExpanded: false,
      rosterExpanded,
      rosterQuery: '',
      scopeDraft: { deptId: null, zh: '', en: '' },
    },
    ui: {
      theme: 'dark',
      locale: 'zh',
      activeTab,
      subview,
      subviewStack: subview ? [{ ...subview, sourceTab: activeTab }] : [],
      popover: null,
      demandForm: {
        title: '新增统一插件双粒度冷却防误触熔断条',
        body: '需要在窄侧栏运行态与路由设置中展示并发水位、双粒度冷却倒计时与两步防误触熔断确认。',
        trackOverride: '',
        roleOverride: '',
        isolationOverride: '',
      },
      demandFormError: null,
      usageKeySet: null,
      confirmDraft: {
        ticketKey: '108',
        hopIndex: null,
        agentOverride: '',
        surface: 'auto',
        isolation: 'current',
        roleKey: '',
        leanCodingLevel: '',
      },
      ticketDetail: null,
      ticketDetailCache: {},
      dispatchBanner,
      dispatchBusyTickets: {},
      presetSaving: false,
      toasts: [],
      now,
      booted: true,
      busyAction: null,
      compactPresetLabel: false,
    },
  }
}

export function createEmptyLiveState(now = Date.now()): FlowDeckPanelState {
  const base = createPresetState('routing_normal', now)
  return {
    ...base,
    board: { tickets: [], query: '', stateFilter: 'open', loading: true, rev: 0, error: null },
    map: {
      containers: [],
      archiveMode: 'active',
      selectedContainerId: '',
      mapKey: '',
      mapTitle: '',
      mapKind: 'map',
      mapState: 'open',
      mapUrl: null,
      tickets: [],
      statusFilter: 'all',
      loading: false,
      syncingLive: false,
      feedSource: null,
      error: null,
      overrides: {},
      serverPlan: null,
    },
    workroute: {
      tickets: [],
      runs: [],
      gates: [],
      filter: 'all',
      stripExpanded: false,
      workerReadPreview: null,
      hygieneSnapshot: null,
      hygieneExpanded: false,
      hygieneLoading: false,
      runtimeStatus: 'loading',
      runtimeError: null,
      syncedAt: null,
      orchestrationAt: 0,
      liveStatusAvailable: true,
      orchestrationAvailable: true,
      orchestrationDetail: null,
      pendingActions: {},
      gateConfirmations: {},
      locatedTarget: null,
      openMenuKey: null,
      confirmDanger: null,
      finishedExpanded: false,
      legacyRunsExpanded: false,
    },
    routing: {
      ...base.routing,
      config: {
        ...base.routing.config,
        routing: {
          ...base.routing.config.routing,
          agentPolicies: {},
        },
      },
      concurrency: {},
      cooldowns: [],
      departmentIndex: EMPTY_DEPARTMENT_INDEX,
      memberSkills: [],
    },
    ui: { ...base.ui, booted: false },
  }
}

export function previewContextFromState(state: FlowDeckPanelState): RoutingPreviewContext {
  return {
    config: state.routing.config,
    workspacePreset: state.workspace.preset,
    isGit: state.workspace.isGit,
    cooldowns: state.routing.cooldowns,
    concurrency: state.routing.concurrency,
    workRouteTickets: state.workroute.tickets,
    runs: state.workroute.runs,
    rosterExtra: state.routing.rosterExtra,
    rosterLive: state.routing.rosterLive,
    departmentIndex: state.routing.departmentIndex,
    memberSkills: state.routing.memberSkills,
    now: state.ui.now,
  }
}

export type StoreListener = (state: FlowDeckPanelState) => void

export interface FlowDeckStore {
  getState(): FlowDeckPanelState
  subscribe(listener: StoreListener): () => void
  setSlice<K extends PanelSliceName>(
    slice: K,
    updater: Partial<FlowDeckPanelState[K]> | ((prev: FlowDeckPanelState[K]) => FlowDeckPanelState[K]),
  ): void
  replaceState(next: FlowDeckPanelState): void
  batch(fn: () => void): void
  applyBootstrap(data: FlowDeckBootstrapData): void
  applySnapshotRead(data: SnapshotReadData): void
  applySnapshotError(message: string): void
  applyMapDetail(containerId: string, data: TicketsMapDetailData, opts?: { live?: boolean }): void
  applyMapDetailError(containerId: string, message: string): void
  applyTicketDetail(data: TicketsDetailData): void
  applyTicketDetailError(message: string): void
  applyRoutingHealth(health: RoutingHealthResult): void
  applyRosterResult(res: RosterSearchResult): void
  resetWorkRouteForScope(): void
  applyWorkRouteSnapshot(snap: WorkRouteSnapshotData, opts?: { readonly fromPush?: boolean; readonly expectedCwd?: string }): boolean
  applyWorkRouteError(message: string): void
  applyOrchestrationSnapshot(snap: OrchestrationSnapshotData, opts?: { readonly fromPush?: boolean }): boolean
  applyHygieneResult(res: HygieneGetResult): void
  applyHygieneChanged(ev: FlowDeckHygieneChangedEvent): void
  applyLeanRulesStatus(res: LeanCodingRulesStatusResult): void
  applyNavigationIntent(intent: NavigationIntent): void
  tickCountdowns(now?: number): boolean
  hasActiveCountdowns(): boolean
  pushToast(message: string, tone?: PanelToast['tone']): string
  removeToast(id: string): void
}

function normalizeSnapshotLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim())
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const name = (item as { name: string }).name.trim()
      if (name) out.push(name)
    }
  }
  return out
}

function normalizeSnapshotDeps(row: Record<string, unknown>): string[] {
  const raw = Array.isArray(row.blockedBy) ? row.blockedBy : (Array.isArray(row.deps) ? row.deps : [])
  const out: string[] = []
  for (const d of raw) {
    if (typeof d === 'string' && d.trim()) out.push(d.trim())
    else if (typeof d === 'number' && Number.isFinite(d)) out.push(String(d))
    else if (d && typeof d === 'object' && (d as { key?: unknown }).key != null) {
      const k = String((d as { key: unknown }).key).trim()
      if (k) out.push(k)
    }
  }
  return out
}

function mapSnapshotRowToTicket(raw: unknown): PanelTicket | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const keyRaw = row.key ?? row.number
  if (keyRaw === null || keyRaw === undefined || String(keyRaw).trim() === '') return null
  const key = String(keyRaw).trim()
  const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : `#${key}`
  const stateStr = typeof row.state === 'string' ? row.state.trim().toLowerCase() : 'open'
  const state = stateStr === 'closed' ? 'closed' : 'open'
  const parentObj = row.parent && typeof row.parent === 'object' ? (row.parent as Record<string, unknown>) : null
  const parentRaw = row.parentKey ?? parentObj?.key ?? parentObj?.number
  const parentKey = parentRaw !== null && parentRaw !== undefined && String(parentRaw).trim()
    ? String(parentRaw).trim()
    : null
  const levelNum = typeof row.level === 'number' && Number.isFinite(row.level)
    ? Math.max(1, Math.floor(row.level) + 1)
    : (typeof row.wave === 'number' && Number.isFinite(row.wave) ? Math.max(1, Math.floor(row.wave)) : undefined)
  return {
    key,
    title,
    body: typeof row.body === 'string' ? row.body : undefined,
    labels: normalizeSnapshotLabels(row.labels),
    state,
    parentKey,
    deps: normalizeSnapshotDeps(row),
    wave: levelNum,
    url: typeof row.url === 'string' ? row.url : undefined,
  }
}

function compareTicketsOpenFirstDesc(a: PanelTicket, b: PanelTicket): number {
  const aClosed = a.state === 'closed' ? 1 : 0
  const bClosed = b.state === 'closed' ? 1 : 0
  if (aClosed !== bClosed) return aClosed - bClosed
  const aNum = Number(a.key)
  const bNum = Number(b.key)
  if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return bNum - aNum
  return b.key.localeCompare(a.key)
}

function detectContainerKind(row: Record<string, unknown>, labels: readonly string[]): 'map' | 'spec' {
  const rawType = typeof row.type === 'string' ? row.type.trim().toLowerCase() : ''
  const urlStr = typeof row.url === 'string' ? row.url.trim().toLowerCase() : ''
  const pathStr = typeof row.path === 'string' ? row.path.trim().toLowerCase() : ''
  const lowLabels = labels.map((l) => l.toLowerCase())
  if (
    rawType === 'spec'
    || urlStr.endsWith('/spec.md')
    || urlStr.endsWith('\\spec.md')
    || pathStr.endsWith('/spec.md')
    || pathStr.endsWith('\\spec.md')
    || lowLabels.includes('spec')
  ) {
    return 'spec'
  }
  return 'map'
}

export function assignTopologicalWaves(tickets: readonly PanelTicket[]): PanelTicket[] {
  const byKey = new Map<string, PanelTicket>()
  for (const t of tickets) byKey.set(t.key, t)
  const memo = new Map<string, number>()

  const computeWave = (key: string, visiting: Set<string>): number => {
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    const t = byKey.get(key)
    if (!t) return 1
    const inMapDeps = (t.deps || []).filter((d) => byKey.has(d) && d !== key)
    if (inMapDeps.length === 0) {
      const base = t.wave && t.wave > 0 ? t.wave : 1
      memo.set(key, base)
      return base
    }
    visiting.add(key)
    let maxParent = 0
    for (const dep of inMapDeps) {
      const w = visiting.has(dep) ? 1 : computeWave(dep, visiting)
      if (w > maxParent) maxParent = w
    }
    visiting.delete(key)
    const wave = maxParent + 1
    memo.set(key, wave)
    return wave
  }

  return tickets
    .map((t) => ({ ...t, wave: computeWave(t.key, new Set<string>()) }))
    .sort((a, b) => {
      const aw = a.wave || 1
      const bw = b.wave || 1
      if (aw !== bw) return aw - bw
      const aNum = Number(a.key)
      const bNum = Number(b.key)
      if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return aNum - bNum
      return a.key.localeCompare(b.key)
    })
}

function compareContainersDesc(a: PanelMapContainer, b: PanelMapContainer): number {
  const aClosed = a.state === 'closed' ? 1 : 0
  const bClosed = b.state === 'closed' ? 1 : 0
  if (aClosed !== bClosed) return aClosed - bClosed
  const aNum = Number(a.key)
  const bNum = Number(b.key)
  if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return bNum - aNum
  return b.key.localeCompare(a.key)
}

function mapSnapshotRowToContainer(raw: unknown): PanelMapContainer | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const ticket = mapSnapshotRowToTicket(row)
  if (!ticket) return null
  const effortId = typeof row.effortId === 'string' && row.effortId.trim()
    ? row.effortId.trim()
    : (typeof row.effort === 'string' && row.effort.trim() ? row.effort.trim() : undefined)
  const id = effortId ? `${effortId}/${ticket.key}` : ticket.key
  const labels = ticket.labels || []
  return {
    id,
    key: ticket.key,
    effortId,
    kind: detectContainerKind(row, labels),
    title: ticket.title,
    state: ticket.state === 'closed' ? 'closed' : 'open',
    url: ticket.url,
    labels,
  }
}

function extractBoardAndMapFromSnapshot(
  data: SnapshotReadData,
  prevMap?: MapSlice,
): {
  readonly tickets: PanelTicket[]
  readonly containers: PanelMapContainer[]
  readonly archiveMode: MapArchiveMode
  readonly selectedContainer: PanelMapContainer | null
  readonly mapTickets: PanelTicket[]
} {
  const snap = (data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null) as Record<string, unknown> | null
  if (!snap) {
    return { tickets: [], containers: [], archiveMode: 'active', selectedContainer: null, mapTickets: [] }
  }

  const rawIssues = Array.isArray(snap.issues) ? snap.issues : []
  const rawThin = Array.isArray(snap.thinTickets) ? snap.thinTickets : []
  const rawMaps = Array.isArray(snap.maps) ? snap.maps : []

  const byKey = new Map<string, PanelTicket>()
  const primaryRows = rawIssues.length > 0 ? rawIssues : rawThin
  for (const r of primaryRows) {
    const t = mapSnapshotRowToTicket(r)
    if (t && !byKey.has(t.key)) byKey.set(t.key, t)
  }
  const containerById = new Map<string, { raw: Record<string, unknown>; container: PanelMapContainer }>()
  for (const m of rawMaps) {
    const mt = mapSnapshotRowToTicket(m)
    if (mt && !byKey.has(mt.key)) byKey.set(mt.key, mt)
    const c = mapSnapshotRowToContainer(m)
    if (c && !containerById.has(c.id)) {
      containerById.set(c.id, { raw: m as Record<string, unknown>, container: c })
    }
    if (m && typeof m === 'object' && Array.isArray((m as Record<string, unknown>).tickets)) {
      for (const child of (m as Record<string, unknown>).tickets as unknown[]) {
        const ct = mapSnapshotRowToTicket(child)
        if (ct && !byKey.has(ct.key)) byKey.set(ct.key, ct)
      }
    }
  }
  const tickets = Array.from(byKey.values()).sort(compareTicketsOpenFirstDesc)
  const containers = Array.from(containerById.values())
    .map((e) => e.container)
    .sort(compareContainersDesc)

  const activeList = containers.filter((c) => c.state !== 'closed')
  const archivedList = containers.filter((c) => c.state === 'closed')

  const archiveMode: MapArchiveMode = prevMap?.archiveMode || 'active'
  const pool = archiveMode === 'archived' ? archivedList : activeList

  const prevSelectedId = prevMap?.selectedContainerId || ''
  const selectedContainer =
    pool.find((c) => c.id === prevSelectedId)
    || pool[0]
    || null

  let mapTickets: PanelTicket[] = []
  if (selectedContainer) {
    const rawEntry = containerById.get(selectedContainer.id)?.raw
    const embedded = rawEntry && Array.isArray(rawEntry.tickets)
      ? rawEntry.tickets.map(mapSnapshotRowToTicket).filter((t): t is PanelTicket => t !== null)
      : []
    const parentLinked = embedded.length > 0
      ? embedded
      : tickets.filter((t) => t.parentKey === selectedContainer.key && t.key !== selectedContainer.key)
    mapTickets = assignTopologicalWaves(parentLinked)
  }

  return {
    tickets,
    containers,
    archiveMode,
    selectedContainer,
    mapTickets,
  }
}

function normalizeTicketDetailBlockers(raw: unknown): TicketDetailBlocker[] {
  if (!Array.isArray(raw)) return []
  const out: TicketDetailBlocker[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') {
      const key = String(item).trim()
      if (key && !seen.has(key)) {
        seen.add(key)
        out.push({ key })
      }
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      const key = String(rec.key ?? rec.number ?? '').trim()
      if (key && !seen.has(key)) {
        seen.add(key)
        out.push({
          key,
          title: typeof rec.title === 'string' ? rec.title.trim() : undefined,
          state: typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : undefined,
        })
      }
    }
  }
  return out
}

function mapWorkRouteTickets(snap: WorkRouteSnapshotData): PanelWorkRouteItem[] {
  return (snap.tickets || []).map((t) => ({
    key: t.ticketKey,
    title: t.title || `工单 #${t.ticketKey}`,
    state: t.state,
    live: t.live,
    agent: t.sessionLabels?.[0] || 'agent',
    surface: t.sessionKind === 'chat' ? 'Chat' : 'Terminal',
    branch: t.workspaceIds?.[0] ? `ticket-${t.ticketKey}` : 'current',
    pr: t.linkedPR ? (t.linkedPR.label || `PR #${t.linkedPR.number || ''}`) : null,
    updated: t.live ? '活跃中' : '已结束',
    terminalId: t.terminalIds?.[0],
    workspaceId: t.workspaceIds?.[0],
    chatRef: t.chatRef,
    chatTitle: t.chatTitle,
    resumable: t.resumable,
    releasable: t.releasable,
    orchestrationRunId: t.orchestrationRunId,
    presence: t.presence,
  }))
}

export function createFlowDeckStore(initial: FlowDeckPanelState = createPresetState('routing_normal')): FlowDeckStore {
  let current = initial
  const listeners = new Set<StoreListener>()
  let batchDepth = 0
  let dirtyInBatch = false
  let toastSeq = 0

  const emit = (): void => {
    if (batchDepth > 0) {
      dirtyInBatch = true
      return
    }
    for (const fn of Array.from(listeners)) {
      fn(current)
    }
  }

  const store: FlowDeckStore = {
    getState: () => current,

    subscribe(listener: StoreListener): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    setSlice(slice, updater) {
      const prev = current[slice]
      let nextSlice = typeof updater === 'function'
        ? (updater as (p: typeof prev) => typeof prev)(prev)
        : { ...prev, ...updater }
      if (nextSlice === prev) return
      if (slice === 'ui') {
        const prevUi = prev as UiSlice
        const uiNext = nextSlice as UiSlice
        const stackChanged = uiNext.subviewStack !== prevUi.subviewStack
        const subviewChanged = uiNext.subview !== prevUi.subview
        if (stackChanged) {
          const top = uiNext.subviewStack[uiNext.subviewStack.length - 1] ?? null
          if (uiNext.subview !== top) {
            nextSlice = { ...uiNext, subview: top } as unknown as typeof nextSlice
          }
        } else if (subviewChanged) {
          const nextStack = uiNext.subview
            ? [{ ...uiNext.subview, sourceTab: uiNext.subview.sourceTab || uiNext.activeTab }]
            : []
          nextSlice = { ...uiNext, subviewStack: nextStack } as unknown as typeof nextSlice
        }
      }
      current = { ...current, [slice]: nextSlice }
      emit()
    },

    replaceState(next: FlowDeckPanelState) {
      current = next
      emit()
    },

    batch(fn: () => void) {
      batchDepth += 1
      try {
        fn()
      } finally {
        batchDepth -= 1
        if (batchDepth === 0 && dirtyInBatch) {
          dirtyInBatch = false
          emit()
        }
      }
    },

    applyBootstrap(data: FlowDeckBootstrapData) {
      store.batch(() => {
        const focused = data.workspaces?.find((w) => w.path === data.focusedCwd) || data.workspaces?.[0]
        store.setSlice('workspace', (prev) => ({
          ...prev,
          name: focused?.name || (data.focusedCwd ? data.focusedCwd.split('/').filter(Boolean).pop() || 'workspace' : prev.name),
          path: data.focusedCwd || focused?.path || prev.path,
          hostFocusedCwd: data.focusedCwd || focused?.path || prev.hostFocusedCwd || null,
          workspaces: data.workspaces || prev.workspaces,
          isGit: data.delivery?.isGitProject ?? prev.isGit,
          hostKind: data.delivery?.hostKind || data.routingHealth?.hostKind || prev.hostKind,
          preset: data.delivery?.workspaceOverride || prev.preset,
          coexistence: data.migration?.coexistence || prev.coexistence,
          coexistenceDismissed: Boolean(data.migration?.coexistence?.dismissedForSession),
          needsPostMigrationConfirmation: Boolean(data.migration?.needsPostMigrationConfirmation),
        }))
        if (data.config) {
          store.setSlice('routing', (prev) => ({ ...prev, config: data.config }))
        }
        if (data.routingHealth) {
          store.applyRoutingHealth(data.routingHealth)
        }
        store.setSlice('ui', { booted: true })
        if (data.pendingNavigationIntent) {
          store.applyNavigationIntent(data.pendingNavigationIntent)
        }
      })
    },

    applySnapshotRead(data: SnapshotReadData) {
      if (!data?.snapshot || typeof data.snapshot !== 'object') {
        store.setSlice('board', { loading: false, refreshing: false })
        return
      }
      const parsed = extractBoardAndMapFromSnapshot(data, current.map)
      store.batch(() => {
        if (typeof data.backendId === 'string' && data.backendId.trim()) {
          store.setSlice('workspace', { backendId: data.backendId.trim() })
        }
        store.setSlice('board', (prev) => ({
          ...prev,
          tickets: parsed.tickets,
          loading: false,
          refreshing: false,
          rev: typeof data.rev === 'number' && Number.isFinite(data.rev) ? data.rev : prev.rev,
          error: null,
        }))
        store.setSlice('map', (prev) => {
          const sel = parsed.selectedContainer
          const sameContainer = Boolean(sel && sel.id === prev.selectedContainerId)
          const nextTickets = parsed.mapTickets.length > 0
            ? parsed.mapTickets
            : (sameContainer ? prev.tickets : [])
          return {
            ...prev,
            containers: parsed.containers,
            archiveMode: parsed.archiveMode,
            selectedContainerId: sel?.id || '',
            mapKey: sel?.key || '',
            mapTitle: sel?.title || '',
            mapKind: sel?.kind || 'map',
            mapState: sel?.state || 'open',
            mapUrl: sel?.url || null,
            tickets: nextTickets,
            error: null,
          }
        })
      })
    },

    applySnapshotError(message: string) {
      store.setSlice('board', (prev) => ({
        ...prev,
        loading: false,
        refreshing: false,
        error: message || '读取工单快照失败',
      }))
    },

    applyMapDetail(containerId: string, data: TicketsMapDetailData, opts?: { live?: boolean }) {
      const st = current.map
      if (st.selectedContainerId && containerId && st.selectedContainerId !== containerId) {
        return
      }
      const mapRaw = (data.map && typeof data.map === 'object' ? data.map : {}) as Record<string, unknown>
      const mapTicket = mapSnapshotRowToTicket(mapRaw)
      const mapLabels = mapTicket?.labels || []
      const hasChildrenField = Array.isArray(data.children)
      const childrenRaw = hasChildrenField ? data.children : []
      const mappedChildren = childrenRaw
        .map(mapSnapshotRowToTicket)
        .filter((t): t is PanelTicket => t !== null && (!mapTicket || t.key !== mapTicket.key))
      const wavedChildren = assignTopologicalWaves(mappedChildren)
      const feedSource = data.feedMeta?.source || (opts?.live ? 'live' : 'projection')

      store.setSlice('map', (prev) => ({
        ...prev,
        mapKey: mapTicket?.key || prev.mapKey,
        mapTitle: mapTicket?.title || prev.mapTitle,
        mapKind: mapTicket ? detectContainerKind(mapRaw, mapLabels) : prev.mapKind,
        mapState: mapTicket ? (mapTicket.state === 'closed' ? 'closed' : 'open') : prev.mapState,
        mapUrl: mapTicket?.url || prev.mapUrl,
        tickets: hasChildrenField ? wavedChildren : prev.tickets,
        loading: false,
        syncingLive: opts?.live ? false : prev.syncingLive,
        feedSource,
        error: null,
      }))
    },

    applyMapDetailError(containerId: string, message: string) {
      if (current.map.selectedContainerId && containerId && current.map.selectedContainerId !== containerId) {
        return
      }
      store.setSlice('map', (prev) => ({
        ...prev,
        loading: false,
        syncingLive: false,
        error: message || '加载地图子票失败',
      }))
    },

    applyTicketDetail(data: TicketsDetailData) {
      const raw = (data.ticket && typeof data.ticket === 'object' ? data.ticket : {}) as Record<string, unknown>
      const mapped = mapSnapshotRowToTicket(raw)
      const prev = current.ui.ticketDetail
      const ticketKey = mapped?.key || prev?.ticketKey || ''
      if (!ticketKey) return
      const cachedPrev = current.ui.ticketDetailCache[ticketKey] || (prev?.ticketKey === ticketKey ? prev : null)
      const commentsRaw = Array.isArray(raw.comments) ? raw.comments : []
      const commentsCount = typeof raw.commentCount === 'number' && Number.isFinite(raw.commentCount)
        ? raw.commentCount
        : commentsRaw.length
      const nextDetail: TicketDetailState = {
        ticketKey,
        title: mapped?.title || cachedPrev?.title || `#${ticketKey}`,
        state: mapped ? (mapped.state === 'closed' ? 'closed' : 'open') : (cachedPrev?.state || 'open'),
        body: typeof raw.body === 'string' ? raw.body : (cachedPrev?.body || ''),
        url: mapped?.url || cachedPrev?.url,
        labels: mapped?.labels?.length ? mapped.labels : (cachedPrev?.labels || []),
        blockedBy: normalizeTicketDetailBlockers(raw.blockedBy ?? raw.deps),
        commentsCount,
        loading: false,
        error: null,
        sourceTab: cachedPrev?.sourceTab || 'map-v2',
      }
      store.setSlice('ui', (uiPrev) => ({
        ...uiPrev,
        ticketDetailCache: { ...uiPrev.ticketDetailCache, [ticketKey]: nextDetail },
        ticketDetail: uiPrev.ticketDetail?.ticketKey === ticketKey ? nextDetail : uiPrev.ticketDetail,
      }))
    },

    applyTicketDetailError(message: string) {
      const prev = current.ui.ticketDetail
      if (!prev) return
      const errDetail: TicketDetailState = {
        ...prev,
        loading: false,
        error: message || '读取工单详情失败',
      }
      store.setSlice('ui', (uiPrev) => ({
        ...uiPrev,
        ticketDetail: errDetail,
      }))
    },

    applyRoutingHealth(health: RoutingHealthResult) {
      store.batch(() => {
        if (health.concurrency?.omittedHostIds) {
          store.setSlice('workspace', {
            hostKind: health.hostKind || current.workspace.hostKind,
            omittedHostIds: health.concurrency.omittedHostIds,
          })
        }
        store.setSlice('routing', (prev) => {
          const nextConc: Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>> = {}
          if (health.concurrency?.byAgent) {
            for (const [id, st] of Object.entries(health.concurrency.byAgent)) {
              nextConc[id] = { working: st.working, starting: st.starting, waiting: st.waiting }
            }
          }
          return {
            ...prev,
            concurrency: health.concurrency?.byAgent ? nextConc : prev.concurrency,
            cooldowns: health.cooldowns?.entries ?? prev.cooldowns,
          }
        })
      })
    },

    applyRosterResult(res: RosterSearchResult) {
      const items = mapRosterSearchToPanelItems(res)
      const nextDeptIndex = res.departmentIndex ?? EMPTY_DEPARTMENT_INDEX
      const nextMemberSkills = Array.isArray(res.memberSkills)
        ? res.memberSkills
        : listMemberSkillsWithDepartment(nextDeptIndex)
      store.setSlice('routing', {
        rosterLive: items,
        departmentIndex: nextDeptIndex,
        memberSkills: nextMemberSkills,
        rosterLoading: false,
      })
    },

    resetWorkRouteForScope() {
      store.setSlice('workroute', (prev) => ({
        ...prev,
        tickets: [],
        runs: [],
        gates: [],
        workerReadPreview: null,
        runtimeStatus: 'loading',
        runtimeError: null,
        syncedAt: null,
        orchestrationAt: 0,
        liveStatusAvailable: true,
        orchestrationAvailable: true,
        orchestrationDetail: null,
        pendingActions: {},
        gateConfirmations: {},
        locatedTarget: null,
        openMenuKey: null,
        confirmDanger: null,
      }))
    },

    applyWorkRouteSnapshot(snap: WorkRouteSnapshotData, opts?: { readonly fromPush?: boolean; readonly expectedCwd?: string }): boolean {
      const activeCwd = current.workspace.path
      if (opts?.expectedCwd && activeCwd && normalizeScopePath(opts.expectedCwd) !== normalizeScopePath(activeCwd)) {
        return false
      }
      if (!shouldAcceptWorkRouteScope(activeCwd, snap.scope)) {
        return false
      }
      const syncedAt = typeof snap.at === 'number' && Number.isFinite(snap.at) && snap.at > 0
        ? snap.at
        : Date.now()
      store.batch(() => {
        store.setSlice('workroute', (prev) => ({
          ...prev,
          tickets: mapWorkRouteTickets(snap),
          runtimeStatus: 'ready',
          runtimeError: null,
          syncedAt,
          liveStatusAvailable: snap.liveStatusAvailable !== false,
        }))
        if (snap.orchestration) {
          store.applyOrchestrationSnapshot(snap.orchestration, { fromPush: opts?.fromPush ?? true })
        }
      })
      return true
    },

    applyWorkRouteError(message: string) {
      store.setSlice('workroute', (prev) => ({
        ...prev,
        runtimeStatus: 'error',
        runtimeError: message || '读取运行态失败，请重试',
      }))
    },

    applyOrchestrationSnapshot(snap: OrchestrationSnapshotData, opts?: { readonly fromPush?: boolean }): boolean {
      const nextAt = typeof snap.at === 'number' && Number.isFinite(snap.at) && snap.at > 0 ? snap.at : 0
      const curAt = current.workroute.orchestrationAt
      if (curAt > 0 && nextAt > 0) {
        if (opts?.fromPush ? nextAt <= curAt : nextAt < curAt) {
          return false
        }
      }

      const runs: PanelRunItem[] = []
      const gates: PanelGateItem[] = []
      for (const r of snap.runs || []) {
        const isRunning =
          r.counts.activeWorkers > 0
          || r.runId.startsWith('pending-coordinator:')
          || r.coordinatorState === 'working'
          || r.coordinatorState === 'starting'
          || (r.counts.totalTasks > 0 && r.counts.completedTasks + r.counts.failedTasks < r.counts.totalTasks)
        runs.push({
          id: r.runId,
          title: r.objective || r.runId,
          status: isRunning ? 'running' : (r.counts.failedTasks > 0 ? 'failed' : 'completed'),
          ...(r.legacy === true ? { legacy: true } : {}),
          coordinator: r.coordinatorTitle || r.coordinatorChatRef || 'Coordinator',
          ...(r.coordinatorAgent ? { coordinatorAgent: r.coordinatorAgent } : {}),
          ...(typeof r.coordinatorGeneration === 'number' ? { coordinatorGeneration: r.coordinatorGeneration } : {}),
          ...(typeof r.coordinatorPinned === 'boolean' ? { coordinatorPinned: r.coordinatorPinned } : {}),
          ...(r.coordinatorFailover ? { coordinatorFailover: r.coordinatorFailover } : {}),
          wavesDone: `${r.counts.completedTasks}/${r.counts.totalTasks}`,
          activeWorkers: r.counts.activeWorkers,
          tasks: r.tasks?.map((t) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            ticketKey: t.ticketKey,
          })),
          workers: r.workers?.map((w) => ({
            dispatchId: w.dispatchId,
            taskId: w.taskId,
            ticketKey: w.ticketKey,
            state: w.state,
            liveness: w.liveness,
            terminalState: w.terminalState,
            waitingOnHuman: w.waitingOnHuman,
          })),
        })
        const taskTicketById = new Map<string, string>()
        for (const task of r.tasks || []) {
          if (task?.id && task.ticketKey) taskTicketById.set(task.id, task.ticketKey)
        }
        for (const g of r.gates || []) {
          const resolvedTicketKey = taskTicketById.get(g.taskId) || g.taskId
          gates.push({
            id: g.id,
            ticketKey: resolvedTicketKey,
            runId: g.runId,
            title: g.question,
            detail: `Run ${g.runId} · Task ${g.taskId}`,
            options: g.options && g.options.length > 0 ? g.options : ['批准继续', '暂缓处理'],
            status: g.status === 'pending' ? 'pending' : 'resolved',
          })
        }
      }
      const stillPendingGateIds = new Set(gates.filter((g) => g.status === 'pending').map((g) => g.id))
      store.setSlice('workroute', (prev) => {
        const nextConfirmations: Record<string, GateConfirmationState> = {}
        for (const [gid, conf] of Object.entries(prev.gateConfirmations)) {
          if (stillPendingGateIds.has(gid)) {
            nextConfirmations[gid] = conf
          }
        }
        return {
          ...prev,
          runs,
          gates,
          orchestrationAt: nextAt > 0 ? Math.max(prev.orchestrationAt, nextAt) : prev.orchestrationAt,
          orchestrationAvailable: snap.available !== false,
          orchestrationDetail: snap.detail ?? null,
          gateConfirmations: nextConfirmations,
        }
      })
      return true
    },

    applyHygieneResult(res: HygieneGetResult) {
      store.batch(() => {
        store.setSlice('workroute', (prev) => ({
          ...prev,
          hygieneSnapshot: res.snapshot ?? prev.hygieneSnapshot,
          hygieneLoading: false,
        }))
        store.setSlice('workspace', (prev) => ({
          ...prev,
          externalPonytailCoexistence: res.coexistence ?? prev.externalPonytailCoexistence,
          bandDirDetected: typeof res.bandDirDetected === 'boolean' ? res.bandDirDetected : prev.bandDirDetected,
        }))
      })
    },

    applyHygieneChanged(ev: FlowDeckHygieneChangedEvent) {
      if (!ev?.snapshot) return
      if (ev.workspacePath && current.workspace.path && ev.workspacePath !== current.workspace.path) {
        return
      }
      store.setSlice('workroute', (prev) => ({
        ...prev,
        hygieneSnapshot: ev.snapshot,
        hygieneLoading: false,
      }))
    },

    applyLeanRulesStatus(res: LeanCodingRulesStatusResult) {
      store.setSlice('workspace', (prev) => ({
        ...prev,
        leanRulesStatus: res,
      }))
    },

    applyNavigationIntent(intent: NavigationIntent) {
      const smart = getEffectiveSmartRouting(current.routing.config, current.workspace.preset)
      const sourceTab = current.ui.activeTab
      store.batch(() => {
        store.setSlice('ui', { popover: null })
        switch (intent.view) {
          case 'board':
            store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'board' })
            break
          case 'map':
            store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'map-v2' })
            break
          case 'workroute':
            store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'all' })
            break
          case 'workroute#gates':
            store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'attention' })
            break
          case 'workroute#active':
            store.setSlice('ui', { subviewStack: [], subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'all' })
            break
          case 'routing':
          case 'routing#cooldowns': {
            const next: PanelSubviewItem = { kind: 'env-settings', section: smart ? 'routing' : 'settings', sourceTab }
            store.setSlice('ui', { subviewStack: [next], subview: next })
            break
          }
          case 'checks': {
            const next: PanelSubviewItem = { kind: 'env-settings', section: 'env', sourceTab }
            store.setSlice('ui', { subviewStack: [next], subview: next })
            break
          }
          case 'skills': {
            const next: PanelSubviewItem = { kind: 'env-settings', section: 'skills', sourceTab }
            store.setSlice('ui', { subviewStack: [next], subview: next })
            break
          }
          case 'settings': {
            const next: PanelSubviewItem = { kind: 'env-settings', section: 'settings', sourceTab }
            store.setSlice('ui', { subviewStack: [next], subview: next })
            break
          }
          case 'new-demand': {
            const next: PanelSubviewItem = { kind: 'new-demand', sourceTab }
            store.setSlice('ui', { subviewStack: [next], subview: next })
            break
          }
          case 'skill-quick-pick':
            store.setSlice('ui', { popover: 'skills' })
            break
        }
      })
    },

    tickCountdowns(now = Date.now()): boolean {
      const activeBefore = current.routing.cooldowns.length
      const nextCooldowns = current.routing.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now)
      const expiredAny = nextCooldowns.length !== activeBefore
      let gateConfirmChanged = false
      const nextGateConfirmations: Record<string, GateConfirmationState> = {}
      for (const [gid, conf] of Object.entries(current.workroute.gateConfirmations)) {
        if (conf.status === 'awaiting_confirm' && now - conf.sentAt >= 15_000) {
          nextGateConfirmations[gid] = { ...conf, status: 'unconfirmed' }
          gateConfirmChanged = true
        } else {
          nextGateConfirmations[gid] = conf
        }
      }
      store.batch(() => {
        if (expiredAny) {
          store.setSlice('routing', { cooldowns: nextCooldowns })
        }
        if (gateConfirmChanged) {
          store.setSlice('workroute', { gateConfirmations: nextGateConfirmations })
        }
        store.setSlice('ui', { now })
      })
      return expiredAny || gateConfirmChanged
    },

    hasActiveCountdowns(): boolean {
      const smart = getEffectiveSmartRouting(current.routing.config, current.workspace.preset)
      if (smart && current.routing.cooldowns.some((c) => c.expiresAt !== null && c.expiresAt > current.ui.now)) {
        return true
      }
      if (Object.values(current.workroute.gateConfirmations).some((c) => c.status === 'awaiting_confirm')) {
        return true
      }
      return current.ui.activeTab === 'workroute' && current.workroute.syncedAt !== null
    },

    pushToast(message: string, tone: PanelToast['tone'] = 'info'): string {
      toastSeq += 1
      const id = `toast-${toastSeq}`
      store.setSlice('ui', (prev) => ({
        ...prev,
        toasts: [...prev.toasts.slice(-3), { id, message, tone }],
      }))
      return id
    },

    removeToast(id: string): void {
      store.setSlice('ui', (prev) => ({
        ...prev,
        toasts: prev.toasts.filter((t) => t.id !== id),
      }))
    },
  }

  return store
}
