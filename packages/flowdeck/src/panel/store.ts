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
  NavigationIntent,
  OnboardingStateData,
  OrcaAgentCatalog,
  OrchestrationSnapshotData,
  OrchestrationWorkerReadResult,
  RoutingHealthResult,
  RulesOptInResult,
  TrackId,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
  WorkRouteSnapshotData,
} from '../../../../plugins/flowdeck/src/orca-types.ts'
import {
  getEffectiveSmartRouting,
  type PanelGateItem,
  type PanelRoleItem,
  type PanelRunItem,
  type PanelTicket,
  type PanelWorkRouteItem,
  type RoutingPreviewContext,
} from './domain/routing-preview.ts'

export type ThemeMode = 'dark' | 'light'
export type LocaleMode = 'zh' | 'en'
export type PrimaryTabId = 'board' | 'map-v2' | 'workroute'
export type EnvSectionId = 'env' | 'routing' | 'skills' | 'settings'
export type PopoverId = 'workspace' | 'preset' | 'skills' | null
export type WorkRouteFilterId = 'all' | 'attention' | 'orchestration'

export type PanelSubview =
  | null
  | { readonly kind: 'env-settings'; readonly section: EnvSectionId }
  | { readonly kind: 'new-demand' }
  | { readonly kind: 'confirm-dispatch'; readonly ticketKey: string }
  | { readonly kind: 'map-orchestration' }

export interface QuickSkillEntry {
  readonly name: string
  readonly desc: string
  readonly tone: 'info' | 'warning' | 'purple' | 'success'
}

export interface DispatchBannerState {
  readonly tone: 'info' | 'warning' | 'danger' | 'success'
  readonly kind: 'failover' | 'manual' | 'all_cooled' | 'uncertain' | 'dispatched' | 'info'
  readonly title: string
  readonly detail: string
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
  readonly loading: boolean
  readonly rev: number
}

export interface MapSlice {
  readonly mapKey: string
  readonly mapTitle: string
  readonly tickets: readonly PanelTicket[]
  readonly overrides: Readonly<Record<string, { readonly agent?: string; readonly track?: TrackId; readonly roleKey?: string }>>
  readonly serverPlan: DemandPlanResult | null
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
}

export interface ManualBreakFormState {
  readonly agent: string
  readonly scope: 'agent' | 'model'
  readonly model: string
  readonly durationMin: number
}

export interface RoutingSlice {
  readonly config: FlowDeckConfigV1
  readonly catalog: OrcaAgentCatalog | null
  readonly concurrency: Readonly<Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>>>
  readonly cooldowns: readonly CooldownEntry[]
  readonly rosterExtra: readonly PanelRoleItem[]
  readonly manualBreakOpen: boolean
  readonly manualBreakForm: ManualBreakFormState
  readonly trackEdit: TrackId | null
  readonly capsExpanded: boolean
  readonly fidelityBannerExpanded: boolean
  readonly rosterExpanded: boolean
  readonly rosterQuery: string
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
  readonly popover: PopoverId
  readonly demandForm: DemandFormState
  readonly confirmDraft: ConfirmDraftState
  readonly dispatchBanner: DispatchBannerState | null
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
            { agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'medium' },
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
        codex: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'medium' }] },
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
      loading: false,
      rev: 1,
    },
    map: {
      mapKey: '105',
      mapTitle: 'Orca 统一插件合并与编排并发降本规划地图',
      tickets,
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
    },
    routing: {
      config,
      catalog: null,
      concurrency,
      cooldowns,
      rosterExtra: [],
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
    },
    ui: {
      theme: 'dark',
      locale: 'zh',
      activeTab,
      subview,
      popover: null,
      demandForm: {
        title: '新增统一插件双粒度冷却防误触熔断条',
        body: '需要在窄侧栏运行态与路由设置中展示并发水位、双粒度冷却倒计时与两步防误触熔断确认。',
        trackOverride: '',
        roleOverride: '',
        isolationOverride: '',
      },
      confirmDraft: {
        ticketKey: '108',
        hopIndex: null,
        agentOverride: '',
        surface: 'auto',
        isolation: 'current',
        roleKey: '',
        leanCodingLevel: '',
      },
      dispatchBanner,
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
    board: { tickets: [], query: '', loading: true, rev: 0 },
    map: { mapKey: '', mapTitle: '', tickets: [], overrides: {}, serverPlan: null },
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
    rosterExtra: state.routing.rosterExtra,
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
  applyRoutingHealth(health: RoutingHealthResult): void
  applyWorkRouteSnapshot(snap: WorkRouteSnapshotData): void
  applyOrchestrationSnapshot(snap: OrchestrationSnapshotData): void
  applyHygieneResult(res: HygieneGetResult): void
  applyHygieneChanged(ev: FlowDeckHygieneChangedEvent): void
  applyLeanRulesStatus(res: LeanCodingRulesStatusResult): void
  applyNavigationIntent(intent: NavigationIntent): void
  tickCountdowns(now?: number): boolean
  hasActiveCountdowns(): boolean
  pushToast(message: string, tone?: PanelToast['tone']): string
  removeToast(id: string): void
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
    resumable: t.resumable,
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
      const nextSlice = typeof updater === 'function'
        ? (updater as (p: typeof prev) => typeof prev)(prev)
        : { ...prev, ...updater }
      if (nextSlice === prev) return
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

    applyRoutingHealth(health: RoutingHealthResult) {
      store.batch(() => {
        if (health.concurrency?.omittedHostIds) {
          store.setSlice('workspace', {
            hostKind: health.hostKind || current.workspace.hostKind,
            omittedHostIds: health.concurrency.omittedHostIds,
          })
        }
        store.setSlice('routing', (prev) => {
          const nextConc: Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>> = { ...prev.concurrency }
          if (health.concurrency?.byAgent) {
            for (const [id, st] of Object.entries(health.concurrency.byAgent)) {
              nextConc[id] = { working: st.working, starting: st.starting, waiting: st.waiting }
            }
          }
          return {
            ...prev,
            concurrency: nextConc,
            cooldowns: health.cooldowns?.entries ?? prev.cooldowns,
          }
        })
      })
    },

    applyWorkRouteSnapshot(snap: WorkRouteSnapshotData) {
      store.setSlice('workroute', (prev) => ({
        ...prev,
        tickets: mapWorkRouteTickets(snap),
      }))
    },

    applyOrchestrationSnapshot(snap: OrchestrationSnapshotData) {
      const runs: PanelRunItem[] = []
      const gates: PanelGateItem[] = []
      for (const r of snap.runs || []) {
        runs.push({
          id: r.runId,
          title: r.objective || r.runId,
          status: r.counts.activeWorkers > 0 ? 'running' : (r.counts.failedTasks > 0 ? 'failed' : 'completed'),
          coordinator: r.coordinatorTitle || r.coordinatorChatRef || 'Coordinator',
          wavesDone: `${r.counts.completedTasks}/${r.counts.totalTasks}`,
          activeWorkers: r.counts.activeWorkers,
          workers: r.workers?.map((w) => ({
            dispatchId: w.dispatchId,
            ticketKey: w.ticketKey,
            state: w.state,
            liveness: w.liveness,
            terminalState: w.terminalState,
            waitingOnHuman: w.waitingOnHuman,
          })),
        })
        for (const g of r.gates || []) {
          gates.push({
            id: g.id,
            ticketKey: g.taskId,
            runId: g.runId,
            title: g.question,
            detail: `Run ${g.runId} · Task ${g.taskId}`,
            options: g.options && g.options.length > 0 ? g.options : ['批准继续', '暂缓处理'],
            status: g.status === 'pending' ? 'pending' : 'resolved',
          })
        }
      }
      store.setSlice('workroute', (prev) => ({ ...prev, runs, gates }))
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
      store.batch(() => {
        store.setSlice('ui', { popover: null })
        switch (intent.view) {
          case 'board':
            store.setSlice('ui', { subview: null, activeTab: 'board' })
            break
          case 'map':
            store.setSlice('ui', { subview: null, activeTab: 'map-v2' })
            break
          case 'workroute':
            store.setSlice('ui', { subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'all' })
            break
          case 'workroute#gates':
            store.setSlice('ui', { subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'attention' })
            break
          case 'workroute#active':
            store.setSlice('ui', { subview: null, activeTab: 'workroute' })
            store.setSlice('workroute', { filter: 'all' })
            break
          case 'routing':
          case 'routing#cooldowns':
            store.setSlice('ui', {
              subview: { kind: 'env-settings', section: smart ? 'routing' : 'settings' },
            })
            break
          case 'checks':
            store.setSlice('ui', { subview: { kind: 'env-settings', section: 'env' } })
            break
          case 'skills':
            store.setSlice('ui', { subview: { kind: 'env-settings', section: 'skills' } })
            break
          case 'settings':
            store.setSlice('ui', { subview: { kind: 'env-settings', section: 'settings' } })
            break
          case 'new-demand':
            store.setSlice('ui', { subview: { kind: 'new-demand' } })
            break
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
      store.batch(() => {
        if (expiredAny) {
          store.setSlice('routing', { cooldowns: nextCooldowns })
        }
        store.setSlice('ui', { now })
      })
      return expiredAny
    },

    hasActiveCountdowns(): boolean {
      const smart = getEffectiveSmartRouting(current.routing.config, current.workspace.preset)
      if (!smart) return false
      return current.routing.cooldowns.some((c) => c.expiresAt !== null && c.expiresAt > current.ui.now)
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
