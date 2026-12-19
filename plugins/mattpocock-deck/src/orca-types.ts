export type ChangedDomain = 'snapshot' | 'checks' | 'labelColors' | 'notifications' | 'skills'

export type DeliverMode = 'launch' | 'type'

/** v0.2 设置 `defaultDeliveryMode` 的枚举（v0.1 的 `launch` / `type` 读取时已迁移）。 */
export type DeliveryModeSetting = 'auto' | 'new-terminal' | 'ticket-worktree'

/** v0.3 设置 `launchSurface` 的枚举（默认 `auto` 跟随 Orca 自身 Chat | CLI 选择）。 */
export type LaunchSurfaceSetting = 'auto' | 'chat' | 'terminal'

/** v0.3 设置 `defaultEffort` 的枚举（空字符串表示遵循 Agent/模型默认）。 */
export type EffortLevel = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** 派发策略：Quick Dispatch（按 DTR 决策）或 Confirm Dispatch（显式目标）。 */
export type DeliverStrategy = 'quick' | 'confirm' | 'auto' | 'new-terminal' | 'ticket-worktree'

/** 实际落地的五路传输通道（v0.2 T1–T3b + v0.3 T3c Chat 续写）。 */
export type DeliverTransport = 'T1' | 'T2' | 'T3a' | 'T3b' | 'T3c'

/** `terminal.focus` 返回值归一（Spec §4.7）。 */
export type FocusOutcome = 'focused' | 'preempted' | 'unavailable' | 'terminal_exited' | 'failed'

/** 触发 Confirm Dispatch 闸门的结构化原因（Spec §4.4 / §4.5）。 */
export type ConfirmRequiredReason =
  | 'needs_input'
  | 'multiline_relay_unavailable'
  | 'relay_failed'
  | 'remote_over_cap'
  | 'busy_terminal'
  | 'no_target'

/** 单工作区派发覆写（`ui-prefs.json` 键 `matt-deck:dispatch:ws:<wsHash16>`，Spec §8.1）。 */
export interface WorkspaceDispatchOverride {
  workspacePath: string
  defaultMode?: DeliveryModeSetting
  agent?: string
  autoFocus?: boolean
  baseBranch?: string
  launchSurface?: LaunchSurfaceSetting
  model?: string
  effort?: EffortLevel
  updatedAt: number
}

export interface LocalOrcaWorkspace {
  id: string
  name: string
  path: string
  branch: string | null
  kind: 'worktree' | 'folder'
  projectId: string | null
  /** 宿主标识；缺省或 `'local'` / `null` 视为本机工作区，其余为远端（如 `'ssh-1'`）。 */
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
  modes: DeliverMode[]
  defaultMode: DeliverMode
  /** 迁移后的设置 `defaultDeliveryMode`（v0.2 三值）；面板送达仍按 `defaultMode` 工作。 */
  deliveryMode: DeliveryModeSetting
  defaultAgent: string
  defaultAutoEnter: boolean
  /** v0.3 启动形态（工作区覆写 → 全局 `launchSurface`，默认 `auto`）。 */
  launchSurface?: LaunchSurfaceSetting
  /** v0.3 默认模型与思考强度（可为空）。 */
  defaultModel?: string
  defaultEffort?: EffortLevel
  /** v0.3 桌面通知开关。 */
  notificationsEnabled?: boolean
  /** 生效的自动切焦开关（工作区覆写 → 全局 `dispatchAutoFocus`，默认 `true`）。 */
  autoFocus?: boolean
  /** 当前工作区保存的派发覆写（若有）。 */
  workspaceOverride?: WorkspaceDispatchOverride | null
  /** 当前工作区实时空闲智能体终端（来自 WorkRoute 内存态，不额外发起宿主查询）。 */
  idleTerminals?: WorkRouteIdleTerminal[]
  /** v0.3 当前工作区实时 Chat 会话摘要（不暴露原始 `orcaSessionId`，仅透出 Worker 内部 `chatRef`）。 */
  liveChats?: WorkRouteLiveChat[]
  /** 当前工作区是否为 Git 仓库（`kind === 'worktree' && projectId != null`）。 */
  isGitProject?: boolean
  /** 当前 Git 项目 ID（非 Git 文件夹为 `null`）。 */
  projectId?: string | null
  /** 同 `projectId` 下当前并行的 Ticket Worktree 数量 `N`（Spec §4.10）。 */
  concurrentWorktrees?: number
  /** 同 `projectId` 下按归一票号索引的已有 Ticket Worktree 映射。 */
  worktreesByTicket?: Record<string, TicketWorktreeEntry>
  /** 同 `projectId` 下已存在的工作区名 / 分支名（供 `-c2`/`-c3` 副本后缀推导）。 */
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
  /** 仅新开空白智能体会话（§5.8 技能安装后快捷入口），不传 `prompt`。 */
  emptySession?: boolean
  title?: string
  ticketKey?: string
  enter?: boolean
  autoFocus?: boolean
  forceNewTerminal?: boolean
  confirmBypass?: boolean
  /** Ticket Worktree 基线分支（留空省略，走项目默认分支）。 */
  baseBranch?: string
  /** 同票已有 Worktree 时显式另建 `-c2`/`-c3` 副本。 */
  createCopy?: boolean
  /** 用户在 inline alertdialog 显式确认跳过未决 setup 脚本后传入 `'skip'`。 */
  setup?: 'skip'
  /** v0.3 启动形态覆写（缺省取设置 `launchSurface`）。 */
  surface?: LaunchSurfaceSetting
  /** v0.3 模型与思考强度覆写。 */
  model?: string
  effort?: EffortLevel
  /** v0.3 T3c 目标 Chat 句柄引用（Worker 内部映射至 `orcaSessionId`）。 */
  chatRef?: string
  /** v0.3 T3c 对忙碌 Chat 是否使用 `--now` 立即插队转向。 */
  now?: boolean
  /** v0.3 远程工单 URL（用于 T2 建仓时顺手 `--reference` 挂接）。 */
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
  /** v0.3 实际启动的交互形态（Chat 或 Terminal）。 */
  launchKind?: 'chat' | 'terminal'
  /** v0.3 若启动了 Chat，返回 Worker 内部引用及页签标题（绝不返回原始 `orcaSessionId`）。 */
  chatRef?: string
  chatTitle?: string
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
  /** v0.3 启动形态、模型、思考强度与远程工单 URL（自动挂接 `--reference`）。 */
  surface?: LaunchSurfaceSetting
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
  /** v0.3 实际启动形态与 Chat 页签摘要。 */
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
export type AgentEffectiveSource = 'workspace-override' | 'global-default' | 'fallback'
/** FS-18：Hermes 只读配置探测状态（Onboarding / Skills / Checks 三处唯一口径）。 */
export type HermesConfigState = 'configured' | 'not-configured' | 'unreadable'

// `SkillLang` (bundled tree language, independent of the panel UI locale) and `SkillInstallStatus`
// (the five states of spec §5.5) are declared once in the RPC contract and re-exported here.
import type { SkillInstallStatus, SkillLang, SkillListEntry } from './deck-contract.d.ts'
export type { SkillInstallStatus, SkillLang, SkillListEntry }

/** Probe level that first exposed an installed skill; the write targets share their ids with it. */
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
  /** `<targetDir>/.matt-deck-skills.json` is present. */
  hasManifest: boolean
  /** Populated on `global-shared`: per-agent sync status for detected installed agents. */
  agentStatuses?: AgentSyncSummary[]
  /** Number of bundled skills requiring install, update, migration, or symlink sync for this target. */
  pendingCount?: number
}

export interface SkillsTargetsData {
  cwd: string | null
  targets: SkillsTargetInfo[]
  /** Resolved default target (`global-shared` by default; workspace manifest wins when present). */
  defaultTargetId: SkillTargetId
}

export interface ManagedSkillEntry {
  treeSha256: string
  fileCount: number
}

export interface ManagedSkillProjectionEntry {
  dir: string
  mode: SkillProjectionMode
  skills: string[]
  updatedAt: string
}

/** Content of `<targetDir>/.matt-deck-skills.json` (spec §5.4 + AS-01 projections). */
export interface ManagedSkillsManifest {
  schemaVersion: 1
  pluginVersion: string
  skillsVersion: string
  lang: SkillLang
  updatedAt: string
  skills: Record<string, ManagedSkillEntry>
  /** Per-agent symlink/copy projection anchor recorded on `global-shared` canonical root. */
  projections?: Record<string, ManagedSkillProjectionEntry>
}

export interface SkillsInstallRequest {
  skills: string[]
  targetId: SkillTargetId
  cwd?: string
  /** Bundled tree to install from. Defaults to the target manifest's language, else `en`. */
  lang?: SkillLang
  /** Force-replace skills in the `conflict` state. Never overrides `symlink-blocked`. */
  overwrite?: boolean
  /** Replace `outdated` skills (default `true`). `false` reports them in `skippedSkills` untouched. */
  updateOutdated?: boolean
  /** Optional explicit agent IDs to project when `targetId === 'global-shared'`. */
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
  /** `missing` skills that were copied. */
  copiedSkills: string[]
  /** `outdated` skills that were replaced. */
  updatedSkills: string[]
  /** `conflict` skills replaced after an explicit `overwrite: true`. */
  overwrittenSkills: string[]
  /** `ready` (or `outdated` with `updateOutdated: false`) skills left untouched. */
  skippedSkills: string[]
  /** Locally modified skills that were kept as-is. */
  conflictSkills: string[]
  /** Skills refused because the target holds a symlink or non-directory. */
  symlinkBlockedSkills: string[]
  copiedFiles: number
  failed: Array<{ skill: string; reason: string }>
  /** Per-agent projection summary when installing into `global-shared`. */
  syncedAgents?: AgentSyncReportItem[]
  /** Backup directory created under `<realHome>/.agents/.matt-deck-backups/<ts>/` when legacy dirs were migrated. */
  backupDir?: string | null
}

export interface DeckBootstrapData {
  pluginVersion: string
  coreVersion: string
  ipcReady: boolean
  sqliteAvailable: boolean
  dataDir: string
  workspaces: LocalOrcaWorkspace[]
  focusedCwd: string | null
  delivery: DeliverTargetsData
  skills: SkillsTargetsData
  /** Spec §7.2: unexpired navigation intent consumed once on cold start (never re-triggered on refresh). */
  pendingNavigationIntent?: NavigationIntent | null
}

export interface DeckChunkedEnvelope {
  __deckChunked: true
  id: string
  chunks: number
  bytes: number
}

export interface DeckChunkedInputMarker {
  __deckChunkedInput: string
}

export type MaybeChunkedOutput<T> = T | DeckChunkedEnvelope
export type MaybeChunkedInput<T> = T | DeckChunkedInputMarker

export interface DeckChunkReadRequest {
  id: string
  index: number
}

export interface DeckChunkReadData {
  index: number
  text: string
}

export interface DeckChunkBeginRequest {
  bytes: number
}

export interface DeckChunkBeginData {
  id: string
}

export interface DeckChunkAppendRequest {
  id: string
  index: number
  text: string
}

export interface DeckChunkAppendData {
  received: number
  complete: boolean
}

export interface StatusBarCountsSnapshot {
  cwd: string | null
  workspaceName: string
  backendId: string | null
  ready: number
  bugs: number
  diagnostics: number
  checksPassed: number
  checksTotal: number
  degraded: boolean
}

export interface DeckChangedEvent {
  cwd: string
  rev: number
  changed: ChangedDomain[]
  at: number
}

export interface DeckFocusChangedEvent {
  cwd: string | null
  workspaces: string[]
  source: 'workspace' | 'user'
}

export interface DeckNoticeEvent {
  level: 'info' | 'warning' | 'error'
  message: string
  action?: { kind: 'switchTab'; tab: 'board' | 'map-v2' | 'workroute' | 'skills' | 'checks' | 'settings' }
}

/** Spec §7.2: 15 s in-memory navigation intent broadcast via `deck.navigate` and consumed once by `deck.bootstrap`. */
export type NavigationIntentView =
  | 'workroute'
  | 'checks'
  | 'board'
  | 'map-v2'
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

/** WorkRoute 统一 5 态（spec §6.3）：blocked > waiting > working > done > stale。 */
export type WorkRouteState = 'blocked' | 'waiting' | 'working' | 'done' | 'stale'

/** 终端存在性 4 值（spec §6.3，修订 1 收敛）。 */
export type TerminalPresence = 'live' | 'exited' | 'worktree-only' | 'worktree-deleted'

export type WorkRouteAgentOutcome = 'success' | 'failure' | 'cancellation' | 'superseded' | 'interruption' | 'unconfirmed'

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
  /** v0.3 会话形态与 Chat 摘要（`chatRef` 为 Worker 内部不透明引用，永不透出原始 `orcaSessionId`）。 */
  sessionKind?: 'chat' | 'terminal'
  chatRef?: string
  chatTitle?: string
  /** v0.3 已退出终端会话是否可通过 `agent.resume` 恢复。 */
  resumable?: boolean
  /** v0.3 来自 Orca 原生 `worktree ps` / `reference` 的关联 PR 与 Issue 摘要。 */
  linkedPR?: WorktreeLinkedRef | null
  linkedIssue?: WorktreeLinkedRef | null
  /** v0.3 若该票正处于某个 Orca Orchestration Run 中，关联其 Run ID。 */
  orchestrationRunId?: string
}

export interface WorktreeLinkedRef {
  kind: 'pr' | 'mr' | 'issue'
  label: string
  url?: string
  number?: number
}

export interface WorkRouteLiveChat {
  /** Worker 内部不透明引用（严禁直接暴露原始 `orcaSessionId`）。 */
  chatRef: string
  title: string
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  workspaceId: string
  workspaceName?: string
  updatedAt: number
  ticketKey?: string
}

export interface WorkRouteIdleTerminal {
  terminalId: string
  title: string
  agent: string | null
  state: 'waiting' | 'done'
  since: number
  lastDeckTouchAt: number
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

/** v0.2 §5.1 Onboarding Card four-stage identifiers (mirrors ONBOARDING_STEPS in guide-steps.ts). */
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

// ---------------------------------------------------------------------------
// v0.3 Orca CLI / Chat / Orchestration / Reference / Resume contracts
// ---------------------------------------------------------------------------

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
  /** Global default agent persisted in Orca host plugin settings (`orca.settings`). */
  defaultAgent?: string
  /** Active workspace dispatch override agent (`ui-prefs.json`), if any. */
  workspaceOverrideAgent?: string | null
  /** Effective agent following precedence: workspace override > global default > fallback `'claude'`. */
  effectiveAgent?: string
  /** Where `effectiveAgent` was resolved from. */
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
  deps?: string[]
  url?: string
  summary?: string
  /** Optional per-ticket Worker Agent override (AG-05); omitted means follow Coordinator Agent. */
  agent?: string
}

export interface OrchestrationLaunchRequest {
  cwd?: string
  workspaceId?: string
  objective: string
  tickets: OrchestrationTicketNode[]
  agent?: string
  model?: string
  effort?: EffortLevel
  worktreeMode?: 'new-child' | 'current'
  includeTarHint?: boolean
  autoFocus?: boolean
}

export interface OrchestrationLaunchResult {
  ok: boolean
  status: 'launched' | 'cycle_detected' | 'invalid_input' | 'relay_failed' | 'remote_host'
  chatRef?: string
  chatTitle?: string
  launchKind?: 'chat' | 'terminal'
  briefPath?: string
  waves?: string[][]
  cycleNodes?: string[]
  workspaceId?: string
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
  /** FS-22：编排领队 Chat 所属 Orca 工作区 ID，供「打开领队工作区」与 `focus-active-ticket` 使用。 */
  coordinatorWorkspaceId?: string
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
  tarDetected: boolean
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
  kind: 'gate_resolution' | 'worker_guidance' | 'coordinator_note'
  gateId?: string
  dispatchId?: string
  text: string
  now?: boolean
}

export interface OrchestrationSteerResult {
  ok: boolean
  status: 'sent' | 'no_coordinator' | 'relay_failed' | 'invalid_input'
  runId: string
  chatRef?: string
  requestId?: string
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
