/**
 * feature-props.ts —— the props every feature tab receives from the shell.
 *
 * Conventions:
 *   1. each feature entry `features/<tab>/index.tsx` default-exports a component taking `FeatureTabProps`;
 *   2. this file only depends on other modules through `import type`, so features and the shell stay acyclic.
 */

import type {
  AgentCatalogData,
  AgentSkillReadinessData,
  FocusOutcome,
  LaunchSurfaceSetting,
  OnboardingStateData,
  OrchestrationSnapshotData,
  TicketWorktreeEntry,
  WorkRouteState,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import type { WorkspaceDispatchOverridePatch } from '../../shared/dispatch-override.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import type { DeckApiClient } from '../rpc/DeckApiClient.js'
import type { OrcaRpcClient } from '../rpc/OrcaRpcClient.js'
import type { LocaleCode } from '../state/shared-prefs.js'
import type { EnvSettingsSection, WebClientStore, WorkbenchTabId } from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { RenderPromptFn, TranslateFn } from './i18n.js'
import type { DeckToastTone } from './ToastBar.js'

export type DeliverPromptMode = 'auto' | 'send' | 'context' | 'new-session'

/** 兼容目标 Tab：3 个一级工作台 Tab + 3 个旧运维 Tab（经 `applyNavigationTarget` 路由到环境与设置次级视图）。 */
export type NavigateTabTarget = WorkbenchTabId | 'skills' | 'checks' | 'settings'

/** Board / Map V2 卡片行内 4 运行态（FS-22：gate > blocked > waiting > working）。 */
export type CardRuntimeState = 'gate' | 'blocked' | 'waiting' | 'working'

export interface CardRuntimeInfo {
  readonly state: CardRuntimeState
  readonly ticketKey: string
  readonly sessionKind?: 'chat' | 'terminal'
  readonly terminalId?: string
  readonly workspaceId?: string
  readonly chatRef?: string
  readonly chatTitle?: string
  readonly runId?: string
  readonly gateId?: string
}

export interface DeliverWorktreeMeta {
  readonly isGitProject: boolean
  readonly projectId: string | null
  readonly concurrentWorktrees: number
  readonly worktreesByTicket: Readonly<Record<string, TicketWorktreeEntry>>
  readonly existingWorktreeNames: readonly string[]
}

export interface TicketWorktreeActionInput {
  readonly ticketKey: string
  readonly title?: string
  readonly prompt?: string
  readonly cwd?: string
  readonly actionKey?: string
  readonly createCopy?: boolean
  readonly baseBranch?: string
  readonly autoFocus?: boolean
  readonly issueUrl?: string
  readonly surface?: LaunchSurfaceSetting
}

export interface DeliverPromptOptions {
  /** 送达模式：auto 由 DTR 决定；也可显式指定 send / context / new-session。 */
  readonly mode?: DeliverPromptMode
  /** 显式派发策略（如新建需求主按钮用 `new-terminal`，下拉菜单可选 `ticket-worktree`）。 */
  readonly strategy?: 'quick' | 'new-terminal' | 'ticket-worktree'
  /** 上下文胶囊标题或新开会话首行语义标题。 */
  readonly label?: string
  readonly title?: string
  readonly cwd?: string
  readonly commentId?: string
  /** 关联工单号（供 DTR Step 1 实时 WorkRoute 绑定查询与记账）。 */
  readonly ticketKey?: string
  /** 派发草稿隔离键（与 canonicalWorkspaceKey 拼成 `${wsKey}::${actionKey}`）。 */
  readonly actionKey?: string
  /** 跳过 Quick Dispatch，直接打开 Confirm Dispatch（如 Shift+Click / 右键 / 下拉菜单）。 */
  readonly forceConfirm?: boolean
  /** 强制在新终端启动（T1），不复用已有空闲终端。 */
  readonly forceNewTerminal?: boolean
  /** 覆写本次自动切焦行为。 */
  readonly autoFocus?: boolean
  /** 同票已有 Worktree 时显式另建 `-c2` / `-c3` 副本。 */
  readonly createCopy?: boolean
  /** Ticket Worktree 基线分支（留空省略）。 */
  readonly baseBranch?: string
  /** 用户经 inline alertdialog 确认跳过未决 setup 脚本后传入 `'skip'`。 */
  readonly setup?: 'skip'
  /** 单次派发指定 Agent（不修改全局默认或工作区覆写，AG-04b）。 */
  readonly agent?: string
  /** 远程工单 URL（用于 Ticket Worktree 创建时顺手挂接 `--reference`；本地 Markdown 无远程 URL 不传）。 */
  readonly issueUrl?: string
}

/** How a "send this prompt to an agent" request ended; `via: 'empty'` means the person cancelled. */
export interface PromptDeliveryOutcome {
  readonly ok: boolean
  readonly via: 'message' | 'replace-context' | 'add-context' | 'new-session' | 'clipboard' | 'empty' | 'failed'
  readonly launchKind?: 'chat' | 'terminal'
  readonly id?: string
  readonly error?: string
  readonly focused?: boolean
  readonly focusOutcome?: FocusOutcome
  readonly jumpedBusy?: boolean
}

export interface FeatureTabProps {
  readonly store: WebClientStore
  readonly api: DeckApiClient
  /** Direct route calls for the Orca additions that are not `ApiResult` routes (delivery, skill install). */
  readonly rpc: OrcaRpcClient
  readonly host: PanelHost
  readonly sync: SyncController
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly activeCwd: string
  /** 3-26b：语气跟着结果走（成功 / 警告 / 危险 / 信息），默认 success */
  readonly flashToast: (message: string, tone?: DeckToastTone) => void
  readonly deliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly navigateTab: (tab: NavigateTabTarget, opts?: { readonly filter?: string; readonly ticketKey?: string }) => void
  /** 当前工作区实时 WorkRoute 票据态（由 `deck.workroute.changed` 被动更新），供卡片主按钮动态文案使用。 */
  readonly liveTicketStates?: ReadonlyMap<string, WorkRouteState>
  /** FS-22：融合 WorkRoute 与 Orchestration 产出的 4 态运行信息（gate > blocked > waiting > working）。 */
  readonly liveTicketRuntimeMap?: ReadonlyMap<string, CardRuntimeInfo>
  /** FS-22：Board / Map 行内运行态就地轻接管（Terminal 直焦 / Gate 或 Chat 跳 WorkRoute 定位或切仓提示）。 */
  readonly onTakeoverTicketRuntime?: (info: CardRuntimeInfo) => Promise<void>
  /** 当前工作区实时编排运行快照（由 AppShell 提升维护并同步至 store.view.orchestration）。 */
  readonly orchestration?: OrchestrationSnapshotData | null
  readonly onRefreshOrchestration?: () => Promise<OrchestrationSnapshotData | null>
  /** 打开顶栏「环境与设置」整页次级视图并可选落位分区与锚点。 */
  readonly onOpenEnvSettings?: (section?: EnvSettingsSection, anchor?: string | null) => void
  /** 打开顶栏工作区派发预设浮层。 */
  readonly onOpenWorkspacePreset?: () => void
  /** 判断当前工作区下某动作是否有未发 Confirm Dispatch 草稿。 */
  readonly hasDispatchDraft?: (actionKey: string) => boolean
  /** 当前工作区的派发覆写（`matt-deck:dispatch:ws:<wsHash16>`）。 */
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly onSaveWorkspaceOverride?: (patch: WorkspaceDispatchOverridePatch) => Promise<void>
  readonly onResetWorkspaceOverride?: () => Promise<void>
  /** 当前工作区的新手引导状态与重开回调（Spec §5.3 / FS-03）。 */
  readonly onboardingState?: OnboardingStateData | null
  readonly onReopenOnboarding?: () => Promise<void>
  /** 当前工作区的 Git Ticket Worktree 元数据（是否 Git 项目、并发数、按票号索引的已有 Worktree）。 */
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  /** 显式触发 Ticket Worktree（创建、同票直跳、另建副本、setup alertdialog、孤儿 Toast 恢复）。 */
  readonly onTicketWorktree?: (input: TicketWorktreeActionInput) => Promise<PromptDeliveryOutcome>
  /** 本机已安装 Agent 目录与当前生效来源（AG-02 / AG-04）。 */
  readonly agentCatalog?: AgentCatalogData | null
  /** 当前生效 Agent 的技能投影就绪状态（FS-03 / FS-18）。 */
  readonly agentSkillReadiness?: AgentSkillReadinessData | null
  readonly onRefreshAgentSkillReadiness?: () => Promise<AgentSkillReadinessData | null>
  /** 更新 Orca 宿主插件全局默认 Agent（调 `deck.agents.setDefault`）。 */
  readonly onSetDefaultAgent?: (agent: string) => Promise<boolean>
  /** 手动刷新本机 Agent 目录与生效来源。 */
  readonly onRefreshAgentCatalog?: () => Promise<AgentCatalogData | null>
}
