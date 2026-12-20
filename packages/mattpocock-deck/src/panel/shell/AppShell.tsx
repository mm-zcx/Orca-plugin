/**
 * AppShell.tsx —— 面板壳层骨架（FS-01 / FS-02 / FS-03 / FS-05 / FS-06 / FS-07 / FS-10 / FS-20）
 *
 * 结构：
 *   1. 36px 4 件顶栏：工作区触发钮（含状态点/固定锁 + 按需切仓/刷新浮层）、工作区派发预设胶囊 + 浮层、
 *      ✨ 真轻 QuickSkillFloat 钮、⚙ 环境与设置钮（红 > 琥珀黄 > 蓝状态点）；
 *   2. 36px 3-Tab 工作台导航（看板 / 地图 / 运行态，3 阶语义色唯一徽章），进入「环境与设置」时由 36px 返回头替换；
 *   3. `.ms-main` 单滚动流承载 `.orca-tab-host`（仅 `delivery !== null || envSettingsSection !== null` 时 `hidden`，
 *      打开 `QuickSkillFloat` 绝不隐藏底页）、`EnvSettingsView`、`DeliveryModal`；
 *   4. `.ms-shell` 顶层浮层位挂载真轻 `QuickSkillFloat`（`z-index: 50`）、唯一底部 `ToastBar`（`z-index: 65`）
 *      与顶层 `#dropdown-layer`（`z-index: 70`）。
 *
 * Never import *.css here (styles are imported once by main.tsx), so Node tests can load this module bare.
 */

import * as React from 'react'

import type {
  AgentCatalogData,
  AgentSkillReadinessData,
  DeliverSendResult,
  DeliveryModeSetting,
  LaunchSurfaceSetting,
  OnboardingStateData,
  OrchestrationSnapshotData,
  WorkRouteSnapshotData,
  WorkRouteState,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  hasManagedDispatchOverrideFields,
  mergeWorkspaceDispatchOverride,
  parseWorkspaceDispatchOverride,
  serializeWorkspaceDispatchOverride,
  type WorkspaceDispatchOverridePatch,
} from '../../shared/dispatch-override.js'
import { dispatchOverridePrefKey } from '../../shared/pref-keys.js'
import { classifyPrompt } from '../../shared/prompt-classifier.js'
import {
  computeWorkRouteUrgencyCounts,
  normalizeTicketKey,
  type WorkRouteUrgencyCounts,
} from '../../shared/workroute-urgency.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import BoardFeature from '../features/board/index.js'
import MapV2Feature from '../features/map-v2/index.js'
import WorkRouteFeature from '../features/workroute/index.js'
import type { ConnectionStatus, DeckApiClient } from '../rpc/DeckApiClient.js'
import type { OrcaRpcClient } from '../rpc/OrcaRpcClient.js'
import { Icon } from '../shared/icons.js'
import type { LocaleCode } from '../state/shared-prefs.js'
import {
  applyNavigationTarget,
  canonicalizeWorkspaceCwd,
  useClientStore,
  type EnvSettingsSection,
  type SyncState,
  type WebClientStore,
  type WorkbenchTabId,
  type WorkspaceChecksState,
} from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import { DeliveryModal, type DeliveryRequest } from './delivery-modal.js'
import { deliveryFailureText, deliveryOutcomeOf, failureText, focusOutcomeMessage } from './delivery-outcome.js'
import { dispatchDraftStore } from './dispatch-drafts.js'
import { EnvSettingsView } from './EnvSettingsView.js'
import type {
  CardRuntimeInfo,
  CardRuntimeState,
  DeliverPromptOptions,
  DeliverWorktreeMeta,
  FeatureTabProps,
  NavigateTabTarget,
  PromptDeliveryOutcome,
  TicketWorktreeActionInput,
} from './feature-props.js'
import { renderPrompt, tr } from './i18n.js'
import { OnboardingCard } from './OnboardingCard.js'
import { QuickSkillFloat, type QuickSkillSelectOptions } from './QuickSkillFloat.js'
import { isEditableElement, TabErrorBoundary } from './shell-parts.js'
import { createToastHub, ToastBar, type DeckToastAction, type DeckToastTone, type ToastHub } from './ToastBar.js'
import { remoteIssueUrlOf } from './uri-utils.js'
import {
  WorkspaceDispatchPresetPopover,
  type WorkspaceDispatchPresetGlobalDefaults,
} from './WorkspaceDispatchPresetPopover.js'

const QUICK_DISPATCH_TIMEOUT_MS = 60_000
const WORKTREE_DISPATCH_TIMEOUT_MS = 120_000
const ORCHESTRATION_SYNC_INTERVAL_MS = 6_000

const RUNTIME_RANK: Readonly<Record<CardRuntimeState, number>> = {
  gate: 4,
  blocked: 3,
  waiting: 2,
  working: 1,
}

export type GearDotTone = 'danger' | 'warning' | 'info' | null

export interface GearDotStatus {
  readonly tone: GearDotTone
  readonly defaultSection: EnvSettingsSection
}

/**
 * FS-03：顶栏齿轮 6×6px 状态点优先级计算（红 > 琥珀黄 > 蓝 > 无；冷启动加载期无旧错时不亮防闪烁）。
 */
export function computeGearDotStatus(input: {
  readonly connectionStatus: ConnectionStatus
  readonly syncState: SyncState
  readonly checks: WorkspaceChecksState | null
  readonly onboardingState: OnboardingStateData | null
  readonly agentSkillReadiness: AgentSkillReadinessData | null
}): GearDotStatus {
  const { connectionStatus, syncState, checks, onboardingState, agentSkillReadiness } = input

  const checksHasExplicitFail = Boolean(
    checks?.items?.some((item) => {
      const status = typeof item?.status === 'string' ? item.status.trim().toLowerCase() : ''
      return status === 'fail' || status === 'failed' || status === 'error'
    }),
  )
  const checksIncomplete = Boolean(checks && checks.total > 0 && checks.passed < checks.total)
  const onboardingNeedsAttention = Boolean(
    onboardingState && onboardingState.dismissed && !onboardingState.allPassed,
  )
  const skillsWarning = Boolean(
    agentSkillReadiness
    && (agentSkillReadiness.status === 'needs-sync'
      || agentSkillReadiness.status === 'dir-missing'
      || agentSkillReadiness.status === 'shadowed'),
  )
  const skillsInfo = Boolean(agentSkillReadiness && agentSkillReadiness.status === 'manual-config')

  const hasDanger =
    connectionStatus === 'disconnected'
    || syncState === 'degraded'
    || checksHasExplicitFail
    || Boolean(onboardingState?.probeError)

  if (hasDanger) {
    return { tone: 'danger', defaultSection: 'env' }
  }

  const hasEnvWarning =
    connectionStatus === 'reconnecting'
    || onboardingNeedsAttention
    || checksIncomplete

  if (hasEnvWarning) {
    return { tone: 'warning', defaultSection: 'env' }
  }

  if (skillsWarning) {
    return { tone: 'warning', defaultSection: 'skills' }
  }

  if (skillsInfo) {
    return { tone: 'info', defaultSection: 'skills' }
  }

  return { tone: null, defaultSection: 'env' }
}

/**
 * FS-22：融合 WorkRoute 与 Orchestration 快照生成 Board / Map 卡片行内 4 态运行信息表（gate > blocked > waiting > working）。
 */
export function buildLiveTicketRuntimeMap(
  workRoute: WorkRouteSnapshotData | null,
  orchestration: OrchestrationSnapshotData | null,
): ReadonlyMap<string, CardRuntimeInfo> {
  const byNorm = new Map<string, CardRuntimeInfo>()

  const upsert = (rawKey: string | undefined | null, candidate: CardRuntimeInfo): void => {
    const norm = normalizeTicketKey(rawKey)
    if (!norm) return
    const prev = byNorm.get(norm)
    if (!prev || RUNTIME_RANK[candidate.state] > RUNTIME_RANK[prev.state]) {
      byNorm.set(norm, {
        ...prev,
        ...candidate,
        terminalId: candidate.terminalId ?? prev?.terminalId,
        workspaceId: candidate.workspaceId ?? prev?.workspaceId,
        chatRef: candidate.chatRef ?? prev?.chatRef,
        chatTitle: candidate.chatTitle ?? prev?.chatTitle,
        sessionKind: candidate.sessionKind ?? prev?.sessionKind,
        runId: candidate.runId ?? prev?.runId,
        gateId: candidate.gateId ?? prev?.gateId,
      })
    } else if (prev) {
      byNorm.set(norm, {
        ...prev,
        terminalId: prev.terminalId ?? candidate.terminalId,
        workspaceId: prev.workspaceId ?? candidate.workspaceId,
        chatRef: prev.chatRef ?? candidate.chatRef,
        chatTitle: prev.chatTitle ?? candidate.chatTitle,
        runId: prev.runId ?? candidate.runId,
        gateId: prev.gateId ?? candidate.gateId,
      })
    }
  }

  if (Array.isArray(workRoute?.tickets)) {
    for (const ticket of workRoute.tickets) {
      if (!ticket || !ticket.live || typeof ticket.ticketKey !== 'string') continue
      if (ticket.state !== 'blocked' && ticket.state !== 'waiting' && ticket.state !== 'working') continue
      upsert(ticket.ticketKey, {
        state: ticket.state,
        ticketKey: ticket.ticketKey.trim(),
        sessionKind: ticket.sessionKind ?? (ticket.chatRef ? 'chat' : 'terminal'),
        terminalId: ticket.terminalIds?.[0],
        workspaceId: ticket.workspaceIds?.[0],
        chatRef: ticket.chatRef,
        chatTitle: ticket.chatTitle,
        runId: ticket.orchestrationRunId,
      })
    }
  }

  if (orchestration && orchestration.available !== false && Array.isArray(orchestration.runs)) {
    for (const run of orchestration.runs) {
      if (!run || run.legacy === true || run.runId.startsWith('pending-coordinator:')) continue
      const taskToTicket = new Map<string, string>()
      for (const task of run.tasks ?? []) {
        if (task?.id && task.ticketKey) taskToTicket.set(task.id, task.ticketKey)
      }
      for (const worker of run.workers ?? []) {
        if (worker?.taskId && worker.ticketKey && !taskToTicket.has(worker.taskId)) {
          taskToTicket.set(worker.taskId, worker.ticketKey)
        }
      }
      for (const gate of run.gates ?? []) {
        if (!gate || gate.status !== 'pending') continue
        const tKey = taskToTicket.get(gate.taskId)
        if (!tKey) continue
        upsert(tKey, {
          state: 'gate',
          ticketKey: tKey,
          sessionKind: 'chat',
          workspaceId: run.coordinatorWorkspaceId,
          chatRef: run.coordinatorChatRef,
          chatTitle: run.coordinatorTitle,
          runId: run.runId,
          gateId: gate.id,
        })
      }
      for (const worker of run.workers ?? []) {
        if (!worker?.ticketKey) continue
        const st = String(worker.state || '').trim().toLowerCase()
        const live = String(worker.liveness || '').trim().toLowerCase()
        const termState = String(worker.terminalState || '').trim().toLowerCase()
        const wait = String(worker.waitingOnHuman || '').trim().toLowerCase()
        let runtimeState: CardRuntimeState | null = null
        if (((st === 'failed' || st === 'lost') && termState !== 'released') || wait === 'blocked') {
          runtimeState = 'blocked'
        } else if (wait === 'waiting') {
          runtimeState = 'waiting'
        } else if (live === 'live' || (st !== 'succeeded' && st !== 'failed' && st !== 'lost' && st !== 'done' && termState === 'active')) {
          runtimeState = 'working'
        }
        if (!runtimeState) continue
        upsert(worker.ticketKey, {
          state: runtimeState,
          ticketKey: worker.ticketKey,
          sessionKind: worker.isChatWorker ? 'chat' : 'terminal',
          workspaceId: run.coordinatorWorkspaceId,
          runId: run.runId,
        })
      }
    }
  }

  const out = new Map<string, CardRuntimeInfo>()
  for (const [norm, info] of byNorm.entries()) {
    out.set(norm, info)
    const raw = info.ticketKey.trim()
    if (raw) {
      out.set(raw, info)
      const stripped = raw.replace(/^#+/, '')
      if (stripped) {
        out.set(stripped, info)
        out.set(stripped.toLowerCase(), info)
        if (/^\d+$/.test(stripped)) out.set(String(Number(stripped)), info)
      }
    }
  }
  return out
}

function formatWorkRouteUrgencyTooltip(counts: WorkRouteUrgencyCounts, isZh: boolean): string {
  const parts: string[] = []
  if (counts.pendingGates > 0) {
    parts.push(isZh ? `待裁决 ${counts.pendingGates}` : `${counts.pendingGates} pending gate${counts.pendingGates > 1 ? 's' : ''}`)
  }
  if (counts.blocked > 0) {
    parts.push(isZh ? `阻塞 ${counts.blocked}` : `${counts.blocked} blocked`)
  }
  if (counts.waiting > 0) {
    parts.push(isZh ? `待输入 ${counts.waiting}` : `${counts.waiting} waiting`)
  }
  if (counts.working > 0) {
    parts.push(isZh ? `运行中 ${counts.working}` : `${counts.working} working`)
  }
  return parts.join(' · ')
}

function workspaceBasename(cwd: string): string {
  const clean = String(cwd || '').trim().replace(/[\\/]+$/, '')
  if (!clean) return ''
  const parts = clean.split(/[\\/]/)
  return parts[parts.length - 1] || clean
}

interface PendingWorktreeSetupDecision {
  readonly ticketKey: string
  readonly title?: string
  readonly prompt?: string
  readonly cwd?: string
  readonly actionKey?: string
  readonly createCopy?: boolean
  readonly baseBranch?: string
  readonly autoFocus?: boolean
  readonly issueUrl?: string
  readonly surface?: TicketWorktreeActionInput['surface']
  readonly worktreeName?: string
  readonly message?: string
}

export interface AppShellProps {
  readonly store: WebClientStore
  readonly api: DeckApiClient
  readonly rpc: OrcaRpcClient
  readonly host: PanelHost
  readonly sync: SyncController
  /** 唯一全局 ToastHub（由 main.tsx 注入；未传时内部自建）。 */
  readonly toastHub?: ToastHub
}

/** 3 个高频一级工作台 Tab（FS-01），静态导入零分片。 */
const WORKBENCH_FEATURES: Readonly<Record<WorkbenchTabId, React.ComponentType<FeatureTabProps>>> = {
  board: BoardFeature,
  'map-v2': MapV2Feature,
  workroute: WorkRouteFeature,
}

export function AppShell({
  store,
  api,
  rpc,
  host,
  sync,
  toastHub: providedToastHub,
}: AppShellProps) {
  const view = useClientStore(store, (s) => s.view)
  const activeBucket = useClientStore(
    store,
    (s) => s.byWorkspace[canonicalizeWorkspaceCwd(s.view.activeCwd)] ?? null,
  )
  const locale = view.prefs.locale
  const isZh = locale !== 'en'
  const activeCwd = view.activeCwd
  const activeCanon = canonicalizeWorkspaceCwd(activeCwd)

  const toastHub = React.useMemo(() => providedToastHub ?? createToastHub(), [providedToastHub])
  const [wsMenuOpen, setWsMenuOpen] = React.useState<boolean>(false)
  const [presetOpen, setPresetOpen] = React.useState<boolean>(false)
  const [delivery, setDelivery] = React.useState<DeliveryRequest | null>(null)
  const [listEpoch, setListEpoch] = React.useState(0)

  const liveTicketStates = React.useMemo<ReadonlyMap<string, WorkRouteState>>(() => {
    const next = new Map<string, WorkRouteState>()
    const tickets = view.workRoute?.tickets
    if (!Array.isArray(tickets)) return next
    for (const ticket of tickets) {
      if (!ticket || typeof ticket.ticketKey !== 'string' || !ticket.live) continue
      const raw = ticket.ticketKey.trim()
      if (!raw) continue
      next.set(raw, ticket.state)
      const stripped = raw.replace(/^#/, '')
      if (stripped) {
        next.set(stripped, ticket.state)
        next.set(stripped.toLowerCase(), ticket.state)
        if (/^\d+$/.test(stripped)) next.set(String(Number(stripped)), ticket.state)
      }
    }
    return next
  }, [view.workRoute])

  const liveTicketRuntimeMap = React.useMemo(
    () => buildLiveTicketRuntimeMap(view.workRoute, view.orchestration),
    [view.workRoute, view.orchestration],
  )

  const workRouteUrgency = React.useMemo(
    () => computeWorkRouteUrgencyCounts(view.workRoute, view.orchestration),
    [view.workRoute, view.orchestration],
  )

  const [onboardingState, setOnboardingState] = React.useState<OnboardingStateData | null>(null)
  const [onboardingLoading, setOnboardingLoading] = React.useState<boolean>(false)
  const [onboardingError, setOnboardingError] = React.useState<string | null>(null)
  const [acceptedConflicts, setAcceptedConflicts] = React.useState<readonly string[]>([])
  const onboardingSeqRef = React.useRef<number>(0)
  const acceptedConflictsRef = React.useRef<readonly string[]>([])
  acceptedConflictsRef.current = acceptedConflicts
  const wasNotGraduatedByCwdRef = React.useRef<Map<string, boolean>>(new Map())

  const [worktreeMeta, setWorktreeMeta] = React.useState<DeliverWorktreeMeta | null>(null)
  const [deliverGlobals, setDeliverGlobals] = React.useState<WorkspaceDispatchPresetGlobalDefaults>({
    agent: 'claude',
    launchSurface: 'auto',
    defaultMode: 'auto',
    autoFocus: true,
  })
  const worktreeMetaSeqRef = React.useRef<number>(0)

  const [agentCatalog, setAgentCatalog] = React.useState<AgentCatalogData | null>(null)
  const agentCatalogSeqRef = React.useRef<number>(0)

  const [agentSkillReadiness, setAgentSkillReadiness] = React.useState<AgentSkillReadinessData | null>(null)
  const readinessSeqRef = React.useRef<number>(0)

  const orchestrationSeqRef = React.useRef<number>(0)

  const [pendingSetupDecision, setPendingSetupDecision] = React.useState<PendingWorktreeSetupDecision | null>(null)
  const [setupRetrying, setSetupRetrying] = React.useState<boolean>(false)

  const draftVersion = React.useSyncExternalStore(
    dispatchDraftStore.subscribe,
    dispatchDraftStore.getVersion,
    dispatchDraftStore.getVersion,
  )

  const shellRootRef = React.useRef<HTMLDivElement | null>(null)
  const tabHostRef = React.useRef<HTMLDivElement | null>(null)
  const tabbarRef = React.useRef<HTMLElement | null>(null)
  const wsAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const wsBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const presetAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const presetBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const quickSkillBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const quickSkillWrapRef = React.useRef<HTMLDivElement | null>(null)
  const envSettingsBtnRef = React.useRef<HTMLButtonElement | null>(null)

  const deliverySettleRef = React.useRef<((outcome: PromptDeliveryOutcome) => void) | null>(null)
  const deliveryQueueRef = React.useRef<Promise<unknown>>(Promise.resolve())
  const deliveryRestoreRef = React.useRef<{ readonly scrollTop: number; readonly focus: Element | null } | null>(null)
  const envSettingsRestoreRef = React.useRef<{ readonly scrollTop: number; readonly focus: Element | null } | null>(null)
  const prevActiveCanonRef = React.useRef<string>(activeCanon)
  const localeRef = React.useRef<LocaleCode>(locale)
  localeRef.current = locale
  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd

  const workspaceOverride = React.useMemo<WorkspaceDispatchOverride | null>(() => {
    if (!activeCwd) return null
    const key = dispatchOverridePrefKey(activeCwd)
    return key ? parseWorkspaceDispatchOverride(view.prefsEntries[key]) : null
  }, [activeCwd, view.prefsEntries])

  React.useEffect(() => {
    sync.setContainerElement(shellRootRef.current)
  }, [sync])

  const loadOnboardingState = React.useCallback(async (force = false, overrides?: { acceptedConflicts?: readonly string[] }): Promise<OnboardingStateData | null> => {
    const cwd = activeCwdRef.current
    if (!cwd) {
      setOnboardingState(null)
      setOnboardingLoading(false)
      setOnboardingError(null)
      return null
    }
    const seq = ++onboardingSeqRef.current
    const accepted = overrides?.acceptedConflicts ?? acceptedConflictsRef.current
    setOnboardingLoading(true)
    setOnboardingError(null)
    try {
      const next = await rpc.invoke('deck.onboarding.state', {
        cwd,
        ...(force ? { force: true } : {}),
        ...(accepted.length > 0 ? { acceptedConflicts: [...accepted] } : {}),
        lang: localeRef.current,
      })
      if (seq !== onboardingSeqRef.current || cwd !== activeCwdRef.current) return null
      setOnboardingState(next)
      setOnboardingLoading(false)
      const canon = canonicalizeWorkspaceCwd(cwd)
      if (!next.allPassed && !next.probeError) {
        wasNotGraduatedByCwdRef.current.set(canon, true)
      } else if (next.allPassed && wasNotGraduatedByCwdRef.current.get(canon) === true) {
        wasNotGraduatedByCwdRef.current.set(canon, false)
        const zh = localeRef.current !== 'en'
        toastHub.push({
          tone: 'success',
          message: zh ? '工作区已就绪，可以开始派发工单' : 'Workspace is ready — you can start dispatching tickets',
        })
      }
      return next
    } catch (err) {
      if (seq !== onboardingSeqRef.current || cwd !== activeCwdRef.current) return null
      setOnboardingLoading(false)
      setOnboardingError(failureText(err))
      return null
    }
  }, [rpc, toastHub])

  React.useEffect(() => {
    setOnboardingState(null)
    setOnboardingError(null)
    if (!activeCwd) {
      setOnboardingLoading(false)
      return
    }
    void loadOnboardingState(false)
  }, [activeCwd, loadOnboardingState])

  const loadWorktreeMeta = React.useCallback(async (): Promise<DeliverWorktreeMeta | null> => {
    const cwd = activeCwdRef.current
    if (!cwd) {
      setWorktreeMeta(null)
      return null
    }
    const seq = ++worktreeMetaSeqRef.current
    try {
      const targets = await rpc.invoke('deck.deliver.targets', { cwd })
      if (seq !== worktreeMetaSeqRef.current || cwd !== activeCwdRef.current) return null
      const next: DeliverWorktreeMeta = {
        isGitProject: targets?.isGitProject !== false,
        projectId: targets?.projectId ?? null,
        concurrentWorktrees: targets?.concurrentWorktrees ?? 0,
        worktreesByTicket: targets?.worktreesByTicket ?? {},
        existingWorktreeNames: targets?.existingWorktreeNames ?? [],
      }
      setWorktreeMeta(next)
      if (targets) {
        setDeliverGlobals((prev) => ({
          agent: targets.defaultAgent || prev.agent,
          launchSurface: targets.launchSurface ?? prev.launchSurface,
          defaultMode: targets.deliveryMode ?? prev.defaultMode,
          autoFocus: typeof targets.autoFocus === 'boolean' ? targets.autoFocus : prev.autoFocus,
        }))
      }
      return next
    } catch {
      return null
    }
  }, [rpc])

  React.useEffect(() => {
    setWorktreeMeta(null)
    if (!activeCwd) return
    void loadWorktreeMeta()
  }, [activeCwd, loadWorktreeMeta])

  const loadAgentCatalog = React.useCallback(async (): Promise<AgentCatalogData | null> => {
    const cwd = activeCwdRef.current
    const seq = ++agentCatalogSeqRef.current
    try {
      const next = await rpc.invoke('deck.agents.catalog', {
        ...(cwd ? { cwd } : {}),
        includeModels: false,
      })
      if (seq !== agentCatalogSeqRef.current) return null
      setAgentCatalog(next)
      if (next?.defaultAgent) {
        setDeliverGlobals((prev) => ({ ...prev, agent: next.defaultAgent || prev.agent }))
      }
      return next
    } catch {
      return null
    }
  }, [rpc])

  const loadAgentSkillReadiness = React.useCallback(async (): Promise<AgentSkillReadinessData | null> => {
    const cwd = activeCwdRef.current
    const seq = ++readinessSeqRef.current
    try {
      const next = await rpc.invoke('deck.skills.agentReadiness', cwd ? { cwd } : undefined)
      if (seq !== readinessSeqRef.current) return null
      setAgentSkillReadiness(next)
      return next
    } catch {
      return null
    }
  }, [rpc])

  const loadOrchestrationSnapshot = React.useCallback(async (): Promise<OrchestrationSnapshotData | null> => {
    const cwd = activeCwdRef.current
    if (!cwd) {
      store.setOrchestration(null)
      return null
    }
    const seq = ++orchestrationSeqRef.current
    try {
      const next = await rpc.invoke('deck.orchestration.snapshot', { cwd })
      if (seq !== orchestrationSeqRef.current || cwd !== activeCwdRef.current) return null
      store.setOrchestration(next)
      return next
    } catch {
      return null
    }
  }, [rpc, store])

  React.useEffect(() => {
    void loadAgentCatalog()
    void loadAgentSkillReadiness()
  }, [activeCwd, workspaceOverride?.agent, loadAgentCatalog, loadAgentSkillReadiness])

  const handleSetDefaultAgent = React.useCallback(async (nextAgent: string): Promise<boolean> => {
    const trimmed = nextAgent.trim()
    if (!trimmed) return false
    const cwd = activeCwdRef.current
    const zh = localeRef.current !== 'en'
    try {
      const res = await rpc.invoke('deck.agents.setDefault', {
        agent: trimmed,
        ...(cwd ? { cwd } : {}),
      })
      if (!res.ok) {
        toastHub.push({
          tone: 'danger',
          message: res.message || (zh ? '保存默认 Agent 失败' : 'Failed to save default Agent'),
        })
        return false
      }
      setAgentCatalog((prev) => prev
        ? {
            ...prev,
            defaultAgent: res.defaultAgent,
            workspaceOverrideAgent: res.workspaceOverrideAgent,
            effectiveAgent: res.effectiveAgent,
            effectiveSource: res.effectiveSource,
            selectedAgent: res.effectiveAgent,
          }
        : prev)
      setDeliverGlobals((prev) => ({ ...prev, agent: res.defaultAgent }))
      void loadOnboardingState(false)
      void loadAgentSkillReadiness()

      const proj = res.autoProjection
      const baseMsg = res.workspaceOverrideAgent
        ? (zh
            ? `已更新全局默认 Agent 为 ${res.defaultAgent}（当前工作区仍覆写为 ${res.workspaceOverrideAgent}）`
            : `Updated global default Agent to ${res.defaultAgent} (workspace still overrides to ${res.workspaceOverrideAgent})`)
        : (zh
            ? `已将默认 Agent 设为 ${res.defaultAgent}`
            : `Default Agent set to ${res.defaultAgent}`)

      if (proj && (proj.status === 'conflict' || proj.status === 'symlink-blocked' || proj.status === 'shadowed' || proj.status === 'failed')) {
        toastHub.push({
          tone: 'warning',
          message: zh
            ? `${baseMsg}，但技能自动投影有待处理项，请查看「环境与设置 → 技能同步」`
            : `${baseMsg}, but skill projection needs attention in Environment & Settings → Skills`,
        })
      } else if (proj && proj.status === 'manual-config') {
        toastHub.push({
          tone: 'info',
          message: zh
            ? `${baseMsg}；Hermes 需手动配置 external_dirs，详见「技能同步」`
            : `${baseMsg}; Hermes requires manual external_dirs config in Skills`,
        })
      } else if (proj && proj.status === 'projected' && proj.linkedCount > 0) {
        toastHub.push({
          tone: 'success',
          message: zh
            ? `${baseMsg}，已同步 ${proj.linkedCount} 项技能`
            : `${baseMsg} (${proj.linkedCount} skills projected)`,
        })
      } else {
        toastHub.push({ tone: 'success', message: baseMsg })
      }
      return true
    } catch (err) {
      toastHub.push({
        tone: 'danger',
        message: `${zh ? '保存默认 Agent 失败：' : 'Failed to save default Agent: '}${failureText(err)}`,
      })
      return false
    }
  }, [loadAgentSkillReadiness, loadOnboardingState, rpc, toastHub])

  // Subscribe to worker push events & host `orca.settings.onDidChange` (FS-08 / FS-19).
  React.useEffect(() => {
    const subs: Array<{ dispose(): void }> = []
    const pluginBridge = typeof window !== 'undefined'
      ? (window as Window & {
          orca?: { plugin?: { on?: (event: string, handler: (payload: unknown) => void) => { dispose(): void } } }
        }).orca?.plugin
      : undefined

    if (typeof pluginBridge?.on === 'function') {
      try {
        subs.push(pluginBridge.on('deck.changed', () => {
          if (activeCwdRef.current) {
            void loadOnboardingState(false)
            void loadWorktreeMeta()
            void loadAgentCatalog()
            void loadAgentSkillReadiness()
          }
        }))
        subs.push(pluginBridge.on('deck.focus.changed', () => {
          if (activeCwdRef.current) {
            void loadOnboardingState(false)
            void loadWorktreeMeta()
            void loadAgentCatalog()
            void loadAgentSkillReadiness()
          }
        }))
        subs.push(pluginBridge.on('deck.workroute.changed', () => {
          if (activeCwdRef.current) {
            void loadWorktreeMeta()
            void loadOrchestrationSnapshot()
          }
        }))
      } catch {}
    }

    const settingsBridge = host.settings
      ?? (typeof window !== 'undefined'
        ? (window as Window & { orca?: { settings?: PanelHost['settings'] } }).orca?.settings
        : undefined)
    if (typeof settingsBridge?.onDidChange === 'function') {
      try {
        subs.push(settingsBridge.onDidChange(() => {
          void loadWorktreeMeta()
          void loadAgentCatalog()
          void loadAgentSkillReadiness()
          if (activeCwdRef.current) void loadOnboardingState(false)
        }))
      } catch {}
    }

    return () => {
      for (const sub of subs) {
        try { sub.dispose() } catch {}
      }
    }
  }, [host.settings, loadAgentCatalog, loadAgentSkillReadiness, loadOnboardingState, loadOrchestrationSnapshot, loadWorktreeMeta])

  // Hydrate WorkRoute & Orchestration snapshots on workspace switch (FS-19 / FS-20).
  React.useEffect(() => {
    if (!activeCwd) {
      store.setOrchestration(null)
      return
    }
    let cancelled = false
    void rpc.invoke('deck.workroute.snapshot', { cwd: activeCwd, reconcile: false }).then(
      (snapshot) => {
        if (!cancelled && snapshot && Array.isArray(snapshot.tickets)) {
          store.setWorkRoute(snapshot)
        }
      },
      () => {},
    )
    void loadOrchestrationSnapshot()
    return () => {
      cancelled = true
    }
  }, [activeCwd, loadOrchestrationSnapshot, rpc, store])

  // 6s low-frequency Orchestration sync when visible and active (WorkRoute tab or active runs/tickets).
  const shouldPollOrchestration = view.isPaneVisible
    && Boolean(activeCwd)
    && (view.activeTab === 'workroute' || workRouteUrgency.totalActive > 0)
  React.useEffect(() => {
    if (!shouldPollOrchestration) return
    const timer = globalThis.setInterval(() => {
      void loadOrchestrationSnapshot()
    }, ORCHESTRATION_SYNC_INTERVAL_MS)
    return () => globalThis.clearInterval(timer)
  }, [loadOrchestrationSnapshot, shouldPollOrchestration])

  const handleDismissOnboarding = React.useCallback(async (): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    try {
      const res = await rpc.invoke('deck.onboarding.dismiss', {
        cwd,
        ...(onboardingState?.projectId !== undefined ? { projectId: onboardingState.projectId } : {}),
        dismiss: true,
        ...(onboardingState ? { stageHash: onboardingState.failingStageHash } : {}),
      })
      if (res.ok) {
        setOnboardingState((prev) => prev ? { ...prev, dismissed: true, dismissRecord: res.dismissRecord, regressed: false } : prev)
      }
    } catch {}
  }, [onboardingState, rpc])

  const handleReopenOnboarding = React.useCallback(async (): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    try {
      await rpc.invoke('deck.onboarding.dismiss', {
        cwd,
        ...(onboardingState?.projectId !== undefined ? { projectId: onboardingState.projectId } : {}),
        dismiss: false,
      })
    } catch {}
    const next = await loadOnboardingState(false)
    if (next?.allPassed) {
      const zh = localeRef.current !== 'en'
      toastHub.push({
        tone: 'success',
        message: zh ? '工作区已通过全部 4 项引导检查' : 'All 4 onboarding checks are already passing',
      })
      return
    }
    store.setEnvSettingsSection(null)
    const tab = store.getState().view.activeTab
    if (tab !== 'board' && tab !== 'map-v2') {
      store.setActiveTab('board')
    }
  }, [loadOnboardingState, onboardingState?.projectId, rpc, store, toastHub])

  const handleAcceptSkillConflict = React.useCallback((skillNames: readonly string[]): void => {
    const merged = Array.from(new Set([...acceptedConflictsRef.current, ...skillNames]))
    setAcceptedConflicts(merged)
    acceptedConflictsRef.current = merged
    void loadOnboardingState(false, { acceptedConflicts: merged })
  }, [loadOnboardingState])

  // G5：切换规范工作区（activeCanon 变化）时立即关闭临时浮层/草稿/确认抽屉；若在环境与设置则留驻并重探。
  React.useEffect(() => {
    const prev = prevActiveCanonRef.current
    prevActiveCanonRef.current = activeCanon
    if (prev && activeCanon && prev !== activeCanon) {
      setWsMenuOpen(false)
      setPresetOpen(false)
      store.setNewDemandOpen(false)
      store.setQuickSkillOpen(false)
      setPendingSetupDecision(null)
      if (deliverySettleRef.current) {
        const settle = deliverySettleRef.current
        deliverySettleRef.current = null
        setDelivery(null)
        settle({ ok: false, via: 'empty' })
      }
    }
  }, [activeCanon, store])

  // Outside click / Escape handling for topbar popovers (workspace switcher, preset popover, QuickSkillFloat).
  React.useEffect(() => {
    if ((!wsMenuOpen && !presetOpen && !view.quickSkillOpen) || typeof document === 'undefined') return
    const handlePointerDown = (ev: Event): void => {
      const target = ev.target as Node | null
      if (!target) return
      if (wsMenuOpen && wsAnchorRef.current && !wsAnchorRef.current.contains(target)) {
        setWsMenuOpen(false)
      }
      if (presetOpen && presetAnchorRef.current && !presetAnchorRef.current.contains(target)) {
        setPresetOpen(false)
      }
      if (
        view.quickSkillOpen
        && quickSkillWrapRef.current
        && !quickSkillWrapRef.current.contains(target)
        && (!quickSkillBtnRef.current || !quickSkillBtnRef.current.contains(target))
      ) {
        store.setQuickSkillOpen(false)
      }
    }
    const handleDocKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return
      if (wsMenuOpen) {
        ev.preventDefault()
        setWsMenuOpen(false)
        wsBtnRef.current?.focus()
      } else if (presetOpen) {
        ev.preventDefault()
        setPresetOpen(false)
        presetBtnRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleDocKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleDocKeyDown)
    }
  }, [presetOpen, store, view.quickSkillOpen, wsMenuOpen])

  React.useEffect(() => () => {
    deliverySettleRef.current?.({ ok: false, via: 'empty' })
    deliverySettleRef.current = null
  }, [])

  // Restore scroll & focus when Confirm Dispatch closes.
  React.useLayoutEffect(() => {
    const main = tabHostRef.current?.closest('.ms-main')
    if (delivery !== null) {
      if (main) main.scrollTop = 0
      return
    }
    const restore = deliveryRestoreRef.current
    if (!restore) return
    deliveryRestoreRef.current = null
    if (main) main.scrollTop = restore.scrollTop
    ;(restore.focus as HTMLElement | null)?.focus?.()
  }, [delivery])

  // Restore scroll & focus when EnvSettingsView closes.
  React.useLayoutEffect(() => {
    const main = tabHostRef.current?.closest('.ms-main')
    if (view.envSettingsSection !== null && delivery === null) {
      if (!envSettingsRestoreRef.current) {
        envSettingsRestoreRef.current = {
          scrollTop: main ? main.scrollTop : 0,
          focus: typeof document !== 'undefined' && document.activeElement instanceof Element ? document.activeElement : null,
        }
      }
      if (main) main.scrollTop = 0
      return
    }
    if (view.envSettingsSection === null && envSettingsRestoreRef.current) {
      const restore = envSettingsRestoreRef.current
      envSettingsRestoreRef.current = null
      if (main) main.scrollTop = restore.scrollTop
      ;(restore.focus as HTMLElement | null)?.focus?.()
    }
  }, [delivery, view.envSettingsSection])

  const flashToast = React.useCallback((message: string, tone: DeckToastTone = 'success') => {
    if (!message) return
    toastHub.push({ tone, message })
  }, [toastHub])

  const trFn = React.useCallback(
    (key: Parameters<typeof tr>[1], vars?: Parameters<typeof tr>[2]) => tr(locale, key, vars),
    [locale],
  )

  const renderPromptFn = React.useCallback(
    (id: Parameters<typeof renderPrompt>[1], vars?: Parameters<typeof renderPrompt>[2]) => renderPrompt(locale, id, vars),
    [locale],
  )

  const focusTerminalAction = React.useCallback((terminalId: string, label: string): DeckToastAction => ({
    id: 'focus-terminal',
    label,
    testId: 'toast-action-focus',
    onClick: () => {
      void rpc.invoke('deck.deliver.focus', { terminalId }).then(
        (res) => {
          const zh = localeRef.current !== 'en'
          if (res.outcome === 'terminal_exited') {
            toastHub.push({ tone: 'danger', persist: true, message: zh ? '终端已退出，请重新派发' : 'Terminal exited; please dispatch again' })
          } else if (res.outcome === 'preempted') {
            toastHub.push({ tone: 'warning', message: zh ? '焦点被其他操作接管' : 'Focus was preempted' })
          }
        },
        () => {},
      )
    },
  }), [rpc, toastHub])

  const openConfirmSheet = React.useCallback((req: DeliveryRequest): Promise<PromptDeliveryOutcome> => new Promise((resolve) => {
    const main = tabHostRef.current?.closest('.ms-main')
    deliveryRestoreRef.current = {
      scrollTop: main ? main.scrollTop : 0,
      focus: typeof document !== 'undefined' && document.activeElement instanceof Element ? document.activeElement : null,
    }
    deliverySettleRef.current = resolve
    setDelivery(req)
  }), [])

  const presentSuccessToast = React.useCallback((outcome: PromptDeliveryOutcome, defaultLabel: { zh: string; en: string }) => {
    const zh = localeRef.current !== 'en'
    const focusMsg = focusOutcomeMessage(outcome.focusOutcome, zh)
    if (outcome.focusOutcome === 'terminal_exited') {
      toastHub.push({
        tone: 'danger',
        persist: true,
        message: focusMsg ?? (zh ? '终端已退出，请重新派发' : 'Terminal exited; please dispatch again'),
      })
      return
    }
    if (outcome.focusOutcome === 'preempted') {
      toastHub.push({
        tone: 'warning',
        message: focusMsg ?? (zh ? '已派发，但焦点被其他操作接管' : 'Dispatched, but focus was preempted'),
        actions: outcome.id ? [focusTerminalAction(outcome.id, zh ? '查看' : 'View')] : [],
      })
      return
    }
    const actions: DeckToastAction[] = outcome.id && outcome.focused !== true
      ? [focusTerminalAction(outcome.id, zh ? '查看' : 'View')]
      : []
    toastHub.push({
      tone: 'success',
      message: zh ? defaultLabel.zh : defaultLabel.en,
      actions,
    })
  }, [focusTerminalAction, toastHub])

  const presentOrphanWorktreeToast = React.useCallback((info: {
    readonly workspaceId: string
    readonly worktreeName?: string
    readonly message?: string
    readonly ticketKey?: string
  }) => {
    const zh = localeRef.current !== 'en'
    const label = info.worktreeName ? ` (${info.worktreeName})` : ''
    toastHub.push({
      tone: 'danger',
      persist: true,
      message: zh
        ? `Worktree${label} 已创建，但智能体启动失败${info.message ? `：${info.message}` : ''}`
        : `Worktree${label} created, but agent launch failed${info.message ? `: ${info.message}` : ''}`,
      actions: [
        {
          id: 'open-orphan-worktree',
          label: zh ? '打开已创建的 Worktree' : 'Open created Worktree',
          primary: true,
          testId: 'toast-action-open-orphan-worktree',
          onClick: () => {
            void rpc.invoke('deck.worktree.open', {
              workspaceId: info.workspaceId,
              ...(info.ticketKey ? { ticketKey: info.ticketKey } : {}),
            }).then(
              (openRes) => {
                const curZh = localeRef.current !== 'en'
                if (openRes.ok) {
                  toastHub.push({
                    tone: 'success',
                    message: curZh ? '已打开已创建的 Worktree' : 'Opened created Worktree',
                  })
                } else {
                  toastHub.push({
                    tone: 'danger',
                    persist: true,
                    message: openRes.message || (curZh ? '打开 Worktree 失败' : 'Failed to open Worktree'),
                  })
                }
              },
              (err: unknown) => {
                toastHub.push({ tone: 'danger', persist: true, message: failureText(err) })
              },
            )
          },
        },
      ],
    })
  }, [rpc, toastHub])

  const handleTicketWorktree = React.useCallback(async (
    input: TicketWorktreeActionInput & { readonly setup?: 'skip' },
  ): Promise<PromptDeliveryOutcome> => {
    const zh = localeRef.current !== 'en'
    const targetCwd = input.cwd || activeCwdRef.current || undefined
    try {
      const remoteIssueUrl = remoteIssueUrlOf(input.issueUrl)
      const res = await rpc.invoke(
        'deck.worktree.create',
        {
          ...(targetCwd ? { cwd: targetCwd } : {}),
          ticketKey: input.ticketKey,
          ...(input.title ? { title: input.title } : {}),
          ...(input.prompt ? { prompt: input.prompt } : {}),
          ...(input.createCopy ? { createCopy: true } : {}),
          ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
          ...(typeof input.autoFocus === 'boolean' ? { autoFocus: input.autoFocus } : {}),
          ...(input.setup === 'skip' ? { setup: 'skip' as const } : {}),
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          ...(input.surface ? { surface: input.surface } : {}),
        },
        { timeoutMs: WORKTREE_DISPATCH_TIMEOUT_MS },
      )
      if (res.ok) {
        setPendingSetupDecision(null)
        void loadWorktreeMeta()
        if (targetCwd && input.actionKey) dispatchDraftStore.delete(targetCwd, input.actionKey)
        const outcome: PromptDeliveryOutcome = {
          ok: true,
          via: 'new-session',
          ...(res.terminalId ? { id: res.terminalId } : {}),
          ...(res.focused !== undefined ? { focused: res.focused } : {}),
          ...(res.focusOutcome ? { focusOutcome: res.focusOutcome } : {}),
        }
        const wtTag = res.name || `#${input.ticketKey}`
        if (res.jumpedExisting || res.status === 'jumped_existing') {
          presentSuccessToast(outcome, {
            zh: `已跳转到 Worktree (#${input.ticketKey.replace(/^#/, '')})`,
            en: `Jumped to Worktree (#${input.ticketKey.replace(/^#/, '')})`,
          })
        } else {
          const warnNote = res.concurrencyWarning ? ` · ${res.concurrencyWarning}` : ''
          presentSuccessToast(outcome, {
            zh: `已创建 Ticket Worktree (${wtTag})${warnNote}`,
            en: `Created Ticket Worktree (${wtTag})`,
          })
        }
        return outcome
      }
      if (res.setupDecisionNeeded || res.status === 'setup_decision_needed') {
        setPendingSetupDecision({
          ticketKey: input.ticketKey,
          title: input.title,
          prompt: input.prompt,
          cwd: targetCwd,
          actionKey: input.actionKey,
          createCopy: input.createCopy,
          baseBranch: input.baseBranch,
          autoFocus: input.autoFocus,
          issueUrl: remoteIssueUrl,
          surface: input.surface,
          worktreeName: res.name,
          message: res.message,
        })
        return { ok: false, via: 'empty' }
      }
      if (res.status === 'orphan_worktree' && res.orphanWorkspaceId) {
        setPendingSetupDecision(null)
        void loadWorktreeMeta()
        presentOrphanWorktreeToast({
          workspaceId: res.orphanWorkspaceId,
          worktreeName: res.name,
          message: res.message,
          ticketKey: input.ticketKey,
        })
        return { ok: false, via: 'failed', error: res.message }
      }
      const msg = res.message || (zh ? 'Ticket Worktree 创建失败' : 'Failed to create Ticket Worktree')
      toastHub.push({ tone: 'danger', persist: true, message: msg })
      return { ok: false, via: 'failed', error: msg }
    } catch (err) {
      const msg = failureText(err)
      toastHub.push({ tone: 'danger', persist: true, message: `${zh ? 'Ticket Worktree 失败：' : 'Ticket Worktree failed: '}${msg}` })
      return { ok: false, via: 'failed', error: msg }
    }
  }, [loadWorktreeMeta, presentOrphanWorktreeToast, presentSuccessToast, rpc, toastHub])

  const deliverPromptRef = React.useRef<(text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>>(
    async () => ({ ok: false, via: 'empty' }),
  )

  const deliverPrompt = React.useCallback(
    (rawText: string, opts?: DeliverPromptOptions): Promise<PromptDeliveryOutcome> => {
      const text = String(rawText ?? '')
      const targetCwd = opts?.cwd || activeCwdRef.current || undefined
      const actionKey = opts?.actionKey || (opts?.ticketKey ? `ticket:${opts.ticketKey}` : `prompt:${opts?.label || opts?.title || 'default'}`)

      const run = async (): Promise<PromptDeliveryOutcome> => {
        const zh = localeRef.current !== 'en'
        const remoteIssueUrl = remoteIssueUrlOf(opts?.issueUrl)

        if (opts?.forceConfirm === true) {
          return openConfirmSheet({
            text,
            preferredMode: opts?.mode,
            title: opts?.title || opts?.label,
            cwd: targetCwd,
            ticketKey: opts?.ticketKey,
            actionKey,
            initialAutoFocus: opts?.autoFocus,
            ...(opts?.agent?.trim() ? { initialAgent: opts.agent.trim() } : {}),
            ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          })
        }

        const cls = classifyPrompt(text)
        if (!text.trim() || cls.needsInput) {
          return openConfirmSheet({
            text,
            preferredMode: opts?.mode,
            title: opts?.title || opts?.label,
            cwd: targetCwd,
            ticketKey: opts?.ticketKey,
            actionKey,
            confirmReason: 'needs_input',
            initialAutoFocus: opts?.autoFocus,
            ...(opts?.agent?.trim() ? { initialAgent: opts.agent.trim() } : {}),
            ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          })
        }

        const explicitAgent = opts?.agent?.trim() || ''
        const strategy = opts?.strategy ?? (opts?.forceNewTerminal || opts?.mode === 'new-session' || explicitAgent ? 'new-terminal' : 'quick')
        const timeoutMs = strategy === 'ticket-worktree' ? WORKTREE_DISPATCH_TIMEOUT_MS : QUICK_DISPATCH_TIMEOUT_MS
        let result: DeliverSendResult
        try {
          result = await rpc.invoke(
            'deck.deliver.send',
            {
              strategy,
              text,
              ...(targetCwd ? { cwd: targetCwd } : {}),
              ...(explicitAgent ? { agent: explicitAgent } : {}),
              ...(opts?.title || opts?.label ? { title: opts?.title || opts?.label } : {}),
              ...(opts?.ticketKey ? { ticketKey: opts.ticketKey } : {}),
              ...(opts?.forceNewTerminal || explicitAgent ? { forceNewTerminal: true } : {}),
              ...(typeof opts?.autoFocus === 'boolean' ? { autoFocus: opts.autoFocus } : {}),
              ...(opts?.createCopy ? { createCopy: true } : {}),
              ...(opts?.baseBranch ? { baseBranch: opts.baseBranch } : {}),
              ...(opts?.setup === 'skip' ? { setup: 'skip' as const } : {}),
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            },
            { timeoutMs },
          )
        } catch (err) {
          const reason = failureText(err)
          toastHub.push({
            tone: 'danger',
            persist: true,
            message: `${zh ? '派发失败：' : 'Dispatch failed: '}${reason}`,
            actions: [
              {
                id: 'retry',
                label: zh ? '重试' : 'Retry',
                primary: true,
                testId: 'toast-action-retry',
                onClick: () => { void deliverPromptRef.current(text, opts) },
              },
              {
                id: 'edit',
                label: zh ? '编辑后再发' : 'Edit & send',
                testId: 'toast-action-edit',
                onClick: () => { void deliverPromptRef.current(text, { ...opts, forceConfirm: true }) },
              },
              {
                id: 'copy',
                label: zh ? '复制提示词' : 'Copy prompt',
                testId: 'toast-action-copy',
                onClick: () => { void host.copyText?.(text) },
              },
            ],
          })
          return { ok: false, via: 'failed', error: reason }
        }

        const isRelayFailed = result.relayFailed === true || result.errorCode === 'relay_failed' || result.status === 'relay_failed'
        if (result.confirmRequired === true || isRelayFailed) {
          return openConfirmSheet({
            text,
            preferredMode: opts?.mode,
            title: opts?.title || opts?.label,
            cwd: targetCwd,
            ticketKey: opts?.ticketKey,
            actionKey,
            confirmReason: result.confirmReason ?? (isRelayFailed ? 'relay_failed' : undefined),
            relayFailed: isRelayFailed,
            relayDetail: result.detail,
            suggestedTerminalId: result.terminalId,
            initialAutoFocus: opts?.autoFocus,
            ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          })
        }

        if (result.setupDecisionNeeded === true || result.status === 'setup_decision_needed') {
          setPendingSetupDecision({
            ticketKey: opts?.ticketKey || 'demand',
            title: opts?.title || opts?.label,
            prompt: text,
            cwd: targetCwd,
            actionKey,
            createCopy: opts?.createCopy,
            baseBranch: opts?.baseBranch,
            autoFocus: opts?.autoFocus,
            issueUrl: remoteIssueUrl,
            worktreeName: result.worktreeName,
            message: result.detail,
          })
          return { ok: false, via: 'empty' }
        }

        if (result.status === 'orphan_worktree' && result.orphanWorkspaceId) {
          void loadWorktreeMeta()
          presentOrphanWorktreeToast({
            workspaceId: result.orphanWorkspaceId,
            worktreeName: result.worktreeName,
            message: result.detail,
            ticketKey: opts?.ticketKey,
          })
          return { ok: false, via: 'failed', error: result.detail }
        }

        if (result.jumpedBusy === true) {
          const keyLabel = result.busyTicketKey || opts?.ticketKey || ''
          toastHub.push({
            tone: 'warning',
            persist: true,
            message: zh
              ? `${keyLabel ? `#${keyLabel} ` : ''}正在终端处理中，已跳转未派发`
              : `${keyLabel ? `#${keyLabel} ` : ''}is busy in a terminal; focused without sending`,
            actions: [
              {
                id: 'launch-separate',
                label: zh ? '另开会话派发' : 'Dispatch in new session',
                primary: true,
                testId: 'toast-action-force-new',
                onClick: () => {
                  void deliverPromptRef.current(text, { ...opts, forceNewTerminal: true })
                },
              },
              {
                id: 'new-ticket-worktree',
                label: zh ? '新建 Ticket Worktree' : 'New Ticket Worktree',
                testId: 'toast-action-ticket-worktree',
                onClick: () => {
                  void deliverPromptRef.current(text, { ...opts, strategy: 'ticket-worktree' })
                },
              },
            ],
          })
          return {
            ok: true,
            via: 'message',
            ...(result.terminalId ? { id: result.terminalId } : {}),
            ...(result.focused !== undefined ? { focused: result.focused } : {}),
            ...(result.focusOutcome ? { focusOutcome: result.focusOutcome } : {}),
            jumpedBusy: true,
          }
        }

        const outcome = deliveryOutcomeOf(result, result.mode)
        if (outcome) {
          if (targetCwd) dispatchDraftStore.delete(targetCwd, actionKey)
          if (result.transport === 'T2') {
            void loadWorktreeMeta()
            const wtTag = result.worktreeName || (opts?.ticketKey ? `#${opts.ticketKey}` : 'Worktree')
            if (result.jumpedWorktree || result.status === 'jumped_worktree') {
              presentSuccessToast(outcome, {
                zh: `已跳转到 Worktree (${opts?.ticketKey ? `#${opts.ticketKey.replace(/^#/, '')}` : wtTag})`,
                en: `Jumped to Worktree (${opts?.ticketKey ? `#${opts.ticketKey.replace(/^#/, '')}` : wtTag})`,
              })
            } else {
              const warnNote = result.concurrencyWarning ? ` · ${result.concurrencyWarning}` : ''
              presentSuccessToast(outcome, {
                zh: `已创建 Ticket Worktree (${wtTag})${warnNote}`,
                en: `Created Ticket Worktree (${wtTag})`,
              })
            }
            return outcome
          }
          const isChatLaunch = outcome.launchKind === 'chat'
          presentSuccessToast(outcome, {
            zh: outcome.via === 'new-session'
              ? isChatLaunch
                ? (outcome.focused ? '已在新 Chat 启动并切焦' : '已在新 Chat 启动 agent')
                : (outcome.focused ? '已在新终端启动并切焦' : '已在新终端启动 agent')
              : (outcome.focused ? '已发送到终端并切焦' : '已发送到终端'),
            en: outcome.via === 'new-session'
              ? isChatLaunch
                ? (outcome.focused ? 'Started in new Chat and focused' : 'Agent started in a new Chat')
                : (outcome.focused ? 'Started in new terminal and focused' : 'Agent started in a new terminal')
              : (outcome.focused ? 'Sent to terminal and focused' : 'Sent to terminal'),
          })
          return outcome
        }

        const reason = deliveryFailureText(result, zh ? '送达失败' : 'Delivery failed') ?? (zh ? '送达失败' : 'Delivery failed')
        toastHub.push({
          tone: 'danger',
          persist: true,
          message: `${zh ? '未送达：' : 'Not delivered: '}${reason}`,
          actions: [
            {
              id: 'retry',
              label: zh ? '重试' : 'Retry',
              primary: true,
              testId: 'toast-action-retry',
              onClick: () => { void deliverPromptRef.current(text, opts) },
            },
            {
              id: 'edit',
              label: zh ? '编辑后再发' : 'Edit & send',
              testId: 'toast-action-edit',
              onClick: () => { void deliverPromptRef.current(text, { ...opts, forceConfirm: true }) },
            },
            {
              id: 'copy',
              label: zh ? '复制提示词' : 'Copy prompt',
              testId: 'toast-action-copy',
              onClick: () => { void host.copyText?.(text) },
            },
          ],
        })
        return { ok: false, via: 'failed', error: reason }
      }

      const next = deliveryQueueRef.current.then(run, run)
      deliveryQueueRef.current = next.then(() => undefined, () => undefined)
      return next as Promise<PromptDeliveryOutcome>
    },
    [host, loadWorktreeMeta, openConfirmSheet, presentOrphanWorktreeToast, presentSuccessToast, rpc, toastHub],
  )
  deliverPromptRef.current = deliverPrompt

  const handleDeliveryDone = (outcome: PromptDeliveryOutcome): void => {
    if (outcome.via === 'failed') {
      toastHub.push({
        tone: 'danger',
        persist: true,
        message: `${isZh ? '未送达：' : 'Not delivered: '}${outcome.error ?? ''}`.trim(),
      })
    } else if (outcome.ok) {
      const isChatLaunch = outcome.launchKind === 'chat'
      presentSuccessToast(outcome, {
        zh: outcome.via === 'new-session'
          ? isChatLaunch
            ? (outcome.focused ? '已在新 Chat 启动并切焦' : '已在新 Chat 启动 agent')
            : (outcome.focused ? '已在新终端启动并切焦' : '已在新终端启动 agent')
          : (outcome.focused ? '已发送到终端并切焦' : '已输入到终端'),
        en: outcome.via === 'new-session'
          ? isChatLaunch
            ? (outcome.focused ? 'Started in new Chat and focused' : 'Agent started in a new Chat')
            : (outcome.focused ? 'Started in new terminal and focused' : 'Agent started in a new terminal')
          : (outcome.focused ? 'Sent to terminal and focused' : 'Typed into the terminal'),
      })
    }
    const settle = deliverySettleRef.current
    deliverySettleRef.current = null
    setDelivery(null)
    settle?.(outcome)
  }

  const handleResetWorkspaceOverride = React.useCallback(async (): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const key = dispatchOverridePrefKey(cwd)
    if (!key) return
    const removed = await sync.removePref(key)
    if (!removed) {
      const next = { ...store.getState().view.prefsEntries }
      delete next[key]
      store.applyPrefsEntries(next)
    }
    void loadAgentCatalog()
    void loadAgentSkillReadiness()
    const zh = localeRef.current !== 'en'
    toastHub.push({
      tone: 'success',
      message: zh ? '已恢复跟随全局派发设置' : 'Reset to global dispatch defaults',
    })
  }, [loadAgentCatalog, loadAgentSkillReadiness, store, sync, toastHub])

  /** FS-07：全量 7 字段三态合并写盘；若 7 个受管字段全清空则自动删键，杜绝静默丢 launchSurface 或遗留空壳。 */
  const handleSaveWorkspaceOverride = React.useCallback(async (patch: WorkspaceDispatchOverridePatch): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const key = dispatchOverridePrefKey(cwd)
    if (!key) return
    const prev = parseWorkspaceDispatchOverride(store.getState().view.prefsEntries[key])
    const merged = mergeWorkspaceDispatchOverride(prev, cwd, patch)
    if (merged === null) {
      await handleResetWorkspaceOverride()
      return
    }
    const serialized = serializeWorkspaceDispatchOverride(merged)
    await sync.updatePref(key, serialized)
    void loadAgentCatalog()
    void loadAgentSkillReadiness()
    const zh = localeRef.current !== 'en'
    toastHub.push({
      tone: 'success',
      message: zh ? '已保存本工作区派发偏好' : 'Saved workspace dispatch preference',
    })
  }, [handleResetWorkspaceOverride, loadAgentCatalog, loadAgentSkillReadiness, store, sync, toastHub])

  const hasDispatchDraft = React.useCallback(
    (actionKey: string): boolean => {
      void draftVersion
      return activeCwd ? dispatchDraftStore.has(activeCwd, actionKey) : false
    },
    [activeCwd, draftVersion],
  )

  const handleQuickSkillSelect = React.useCallback((skillName: string, opts?: QuickSkillSelectOptions) => {
    store.setQuickSkillOpen(false)
    const cmd = `/${skillName}`
    void deliverPromptRef.current(cmd, {
      label: cmd,
      title: cmd,
      actionKey: `skill:${skillName}`,
      ...(opts?.forceConfirm ? { forceConfirm: true } : {}),
    })
  }, [store])

  const handleNavigateTab = React.useCallback(
    (tab: NavigateTabTarget, opts?: { readonly filter?: string; readonly ticketKey?: string }) => {
      setWsMenuOpen(false)
      setPresetOpen(false)
      applyNavigationTarget(store, {
        view: tab,
        ...(opts?.filter ? { filter: opts.filter } : {}),
        ...(opts?.ticketKey ? { ticketKey: opts.ticketKey } : {}),
      })
    },
    [store],
  )

  const handleTakeoverTicketRuntime = React.useCallback(async (info: CardRuntimeInfo): Promise<void> => {
    const zh = localeRef.current !== 'en'
    if (info.state === 'gate') {
      applyNavigationTarget(store, { view: 'workroute', filter: 'attention', ticketKey: info.ticketKey })
      return
    }
    if (info.terminalId && info.sessionKind !== 'chat') {
      try {
        const res = await rpc.invoke('deck.workroute.focus', {
          terminalId: info.terminalId,
          ticketKey: info.ticketKey,
          ...(info.workspaceId ? { workspaceId: info.workspaceId } : {}),
        })
        if (res.ok && res.focused) return
        if (res.status === 'preempted') {
          toastHub.push({ tone: 'warning', message: zh ? '焦点被其他操作接管' : 'Focus was preempted' })
          return
        }
      } catch {}
      applyNavigationTarget(store, { view: 'workroute', filter: info.state === 'working' ? 'all' : 'attention', ticketKey: info.ticketKey })
      return
    }
    if (info.state === 'blocked' || info.state === 'waiting') {
      applyNavigationTarget(store, { view: 'workroute', filter: 'attention', ticketKey: info.ticketKey })
      return
    }
    if (info.workspaceId) {
      try {
        await rpc.invoke('deck.worktree.open', {
          workspaceId: info.workspaceId,
          ticketKey: info.ticketKey,
        })
      } catch {}
      const label = info.chatTitle ? `「${info.chatTitle}」` : `#${info.ticketKey}`
      toastHub.push({
        tone: 'info',
        message: zh
          ? `已切到目标工作区，请在 Orca Chat 页签查看 ${label}`
          : `Switched to workspace; open Chat tab ${label} in Orca`,
      })
      return
    }
    applyNavigationTarget(store, { view: 'workroute', filter: 'all', ticketKey: info.ticketKey })
  }, [rpc, store, toastHub])

  const gearDot = React.useMemo(
    () => computeGearDotStatus({
      connectionStatus: view.connectionStatus,
      syncState: activeBucket?.syncState ?? 'idle',
      checks: activeBucket?.checks ?? null,
      onboardingState,
      agentSkillReadiness,
    }),
    [activeBucket?.checks, activeBucket?.syncState, agentSkillReadiness, onboardingState, view.connectionStatus],
  )

  const handleOpenEnvSettings = React.useCallback((section?: EnvSettingsSection, anchor?: string | null) => {
    setWsMenuOpen(false)
    setPresetOpen(false)
    store.setQuickSkillOpen(false)
    store.setEnvSettingsSection(section ?? gearDot.defaultSection, anchor ?? null)
  }, [gearDot.defaultSection, store])

  const handleToggleEnvSettings = React.useCallback(() => {
    setWsMenuOpen(false)
    setPresetOpen(false)
    store.setQuickSkillOpen(false)
    if (view.envSettingsSection !== null) {
      store.setEnvSettingsSection(null)
    } else {
      store.setEnvSettingsSection(gearDot.defaultSection, null)
    }
  }, [gearDot.defaultSection, store, view.envSettingsSection])

  const handleRefreshAll = React.useCallback(() => {
    void sync.refreshCurrent(true)
    void loadOnboardingState(true)
    void loadWorktreeMeta()
    void loadAgentCatalog()
    void loadAgentSkillReadiness()
    void loadOrchestrationSnapshot()
  }, [loadAgentCatalog, loadAgentSkillReadiness, loadOnboardingState, loadOrchestrationSnapshot, loadWorktreeMeta, sync])

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey || e.altKey) && !isEditableElement(e.target)) {
      return
    }
  }

  const syncStatusKind = view.connectionStatus !== 'connected'
    ? view.connectionStatus
    : (activeBucket?.syncState ?? 'idle')

  const syncStatusLabel = view.connectionStatus === 'reconnecting' || activeBucket?.syncState === 'reconnecting'
    ? (isZh ? '重连中…' : 'Reconnecting…')
    : view.connectionStatus === 'disconnected'
      ? (isZh ? '已断开' : 'Disconnected')
      : activeBucket?.syncState === 'loading'
        ? tr(locale, 'list.refreshing')
        : activeBucket?.syncState === 'degraded'
          ? tr(locale, 'list.fallbackMark')
          : (isZh ? '已同步' : 'Synced')

  const activeWsItem = view.workspaces.find((w) => canonicalizeWorkspaceCwd(w.cwd) === activeCanon)
  const activeWsName = activeWsItem?.name || workspaceBasename(activeCwd) || (isZh ? '选择工作区' : 'Workspace')
  const hostWsName = view.workspaces.find((w) => canonicalizeWorkspaceCwd(w.cwd) === canonicalizeWorkspaceCwd(view.hostCwd))?.name
    || workspaceBasename(view.hostCwd)

  const hasPresetOverride = hasManagedDispatchOverrideFields(workspaceOverride)
  const effectiveAgent = agentCatalog?.effectiveAgent || workspaceOverride?.agent || deliverGlobals.agent || 'claude'
  const effectiveSurface: LaunchSurfaceSetting = workspaceOverride?.launchSurface ?? deliverGlobals.launchSurface
  const effectiveMode: DeliveryModeSetting = workspaceOverride?.defaultMode ?? deliverGlobals.defaultMode
  const presetSuffixParts: string[] = []
  if (effectiveSurface === 'chat') presetSuffixParts.push('Chat')
  else if (effectiveSurface === 'terminal') presetSuffixParts.push(isZh ? '终端' : 'CLI')
  if (effectiveMode === 'ticket-worktree') presetSuffixParts.push('WT')
  else if (effectiveMode === 'new-terminal') presetSuffixParts.push(isZh ? '新开' : 'New')
  const presetSuffix = presetSuffixParts.join(' · ')

  const workRouteUrgencyLevel: 'danger' | 'warning' | 'working' | null =
    workRouteUrgency.totalActive === 0
      ? null
      : (workRouteUrgency.pendingGates > 0 || workRouteUrgency.blocked > 0)
        ? 'danger'
        : workRouteUrgency.waiting > 0
          ? 'warning'
          : 'working'
  const workRouteBadgeText = workRouteUrgency.totalActive > 99 ? '99+' : String(workRouteUrgency.totalActive)
  const workRouteBadgeTitle = formatWorkRouteUrgencyTooltip(workRouteUrgency, isZh)

  const featureProps: FeatureTabProps = {
    store,
    api,
    rpc,
    host,
    sync,
    locale,
    tr: trFn,
    renderPrompt: renderPromptFn,
    activeCwd,
    flashToast,
    deliverPrompt,
    navigateTab: handleNavigateTab,
    liveTicketStates,
    liveTicketRuntimeMap,
    onTakeoverTicketRuntime: handleTakeoverTicketRuntime,
    orchestration: view.orchestration,
    onRefreshOrchestration: loadOrchestrationSnapshot,
    onOpenEnvSettings: handleOpenEnvSettings,
    onOpenWorkspacePreset: () => {
      setWsMenuOpen(false)
      store.setQuickSkillOpen(false)
      setPresetOpen(true)
    },
    hasDispatchDraft,
    workspaceOverride,
    onSaveWorkspaceOverride: handleSaveWorkspaceOverride,
    onResetWorkspaceOverride: handleResetWorkspaceOverride,
    onboardingState,
    onReopenOnboarding: handleReopenOnboarding,
    worktreeMeta,
    onTicketWorktree: handleTicketWorktree,
    agentCatalog,
    agentSkillReadiness,
    onRefreshAgentSkillReadiness: loadAgentSkillReadiness,
    onSetDefaultAgent: handleSetDefaultAgent,
    onRefreshAgentCatalog: loadAgentCatalog,
  }

  const ActiveFeature = WORKBENCH_FEATURES[view.activeTab]

  const tabs: ReadonlyArray<{ readonly id: WorkbenchTabId; readonly label: string }> = [
    { id: 'board', label: tr(locale, 'panel.tabBoard') },
    { id: 'map-v2', label: tr(locale, 'panel.tabMap') },
    { id: 'workroute', label: tr(locale, 'panel.tabWorkRoute') },
  ]

  const missingSkillCount = (agentSkillReadiness?.missingCount ?? 0)
    + (agentSkillReadiness?.outdatedCount ?? 0)
    + (agentSkillReadiness?.unmigratedCount ?? 0)

  const inEnvSettings = view.envSettingsSection !== null && delivery === null

  return (
    <div
      ref={shellRootRef}
      className="ms-shell-root ms-shell"
      data-connection-status={view.connectionStatus}
      data-switch-epoch={view.switchEpoch}
      onKeyDown={handleRootKeyDown}
    >
      <header className="ms-topbar" data-testid="shell-topbar">
        {/* 件 1：工作区触发钮（常态 6px 状态点 / 固定态 Lucide lock + 按需切仓与刷新浮层） */}
        <div className="ms-topbar-anchor ms-ws-anchor" ref={wsAnchorRef}>
          <button
            ref={wsBtnRef}
            type="button"
            className={`ms-btn ms-ws-trigger${view.mode === 'pinned' ? ' is-pinned' : ''}`}
            data-testid="workspace-switcher-trigger"
            data-mode={view.mode}
            data-sync-state={syncStatusKind}
            aria-haspopup="menu"
            aria-expanded={wsMenuOpen}
            aria-label={isZh ? `工作区：${activeWsName}（${syncStatusLabel}）` : `Workspace: ${activeWsName} (${syncStatusLabel})`}
            title={activeCwd ? `${activeCwd} · ${syncStatusLabel}` : syncStatusLabel}
            onClick={() => {
              setPresetOpen(false)
              store.setQuickSkillOpen(false)
              setWsMenuOpen((prev) => !prev)
            }}
          >
            {view.mode === 'pinned' ? (
              <span className="ms-ws-lock-icon" aria-hidden="true">
                <Icon name="lock" size={14} />
              </span>
            ) : (
              <span
                className={`ms-ws-sync-dot is-${syncStatusKind}`}
                data-testid="workspace-sync-dot"
                aria-hidden="true"
              />
            )}
            <span className="ms-ws-trigger-name">{activeWsName}</span>
            <span className="ms-ws-trigger-chevron" aria-hidden="true">
              <Icon name="chevron-down" size={14} />
            </span>
          </button>

          {wsMenuOpen && (
            <div
              className="ms-ws-popover"
              role="menu"
              aria-label={isZh ? '切换工作区' : 'Switch workspace'}
              data-testid="workspace-switcher-popover"
            >
              {view.mode === 'pinned' && view.hostCwd && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="ms-dropdown-item ms-ws-restore-item"
                    data-testid="workspace-restore-follow-btn"
                    onClick={() => {
                      setWsMenuOpen(false)
                      void sync.syncToHostWorkspace()
                    }}
                  >
                    <span>
                      {isZh
                        ? `恢复跟随宿主（${hostWsName || view.hostCwd}）`
                        : `Follow host (${hostWsName || view.hostCwd})`}
                    </span>
                  </button>
                  <div className="ms-dropdown-sep" role="separator" />
                </>
              )}

              {view.workspaces.length === 0 ? (
                <div className="ms-ws-popover-empty">
                  {isZh ? '未检测到工作区' : 'No workspaces detected'}
                </div>
              ) : (
                view.workspaces.map((ws) => {
                  const wsCanon = canonicalizeWorkspaceCwd(ws.cwd)
                  const isActive = wsCanon === activeCanon
                  const isHost = Boolean(view.hostCwd && wsCanon === canonicalizeWorkspaceCwd(view.hostCwd))
                  return (
                    <button
                      key={ws.cwd}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      className={`ms-dropdown-item ms-ws-option${isActive ? ' is-selected' : ''}`}
                      data-testid="workspace-switcher-item"
                      title={ws.cwd}
                      onClick={() => {
                        setWsMenuOpen(false)
                        void sync.switchWorkspace(ws.cwd)
                      }}
                    >
                      <span className="ms-ws-option-main">
                        <span className="ms-ws-option-name">{ws.name || workspaceBasename(ws.cwd) || ws.cwd}</span>
                        {isHost && (
                          <span className="ms-ws-host-tag">
                            {isZh ? '宿主' : 'Host'}
                          </span>
                        )}
                      </span>
                      {isActive && (
                        <span className="ms-dropdown-check" aria-hidden="true">
                          <Icon name="check" size={14} />
                        </span>
                      )}
                    </button>
                  )
                })
              )}

              <div className="ms-dropdown-sep" role="separator" />

              <button
                type="button"
                role="menuitem"
                className="ms-dropdown-item ms-ws-refresh-item"
                data-testid="workspace-refresh-btn"
                onClick={() => {
                  setWsMenuOpen(false)
                  handleRefreshAll()
                }}
              >
                <span className="ms-dropdown-label-row">
                  <Icon name="refresh-cw" size={14} />
                  <span>{isZh ? '刷新当前快照' : 'Refresh snapshot'}</span>
                </span>
                <span className="ms-dropdown-sub">{syncStatusLabel}</span>
              </button>
            </div>
          )}
        </div>

        {/* 件 2：工作区派发预设轻入口 + WorkspaceDispatchPresetPopover */}
        <div className="ms-topbar-anchor ms-preset-anchor" ref={presetAnchorRef}>
          <button
            ref={presetBtnRef}
            type="button"
            className={`ms-btn ms-preset-trigger${hasPresetOverride ? ' is-overridden' : ''}${presetOpen ? ' is-active' : ''}`}
            data-testid="workspace-preset-trigger"
            data-has-override={hasPresetOverride ? 'true' : 'false'}
            aria-haspopup="dialog"
            aria-expanded={presetOpen}
            aria-label={isZh ? `工作区派发预设：${effectiveAgent}` : `Workspace dispatch preset: ${effectiveAgent}`}
            title={isZh
              ? `工作区派发预设：${effectiveAgent}${presetSuffix ? ` · ${presetSuffix}` : ''}`
              : `Workspace dispatch preset: ${effectiveAgent}${presetSuffix ? ` · ${presetSuffix}` : ''}`}
            onClick={() => {
              setWsMenuOpen(false)
              store.setQuickSkillOpen(false)
              setPresetOpen((prev) => !prev)
            }}
          >
            {hasPresetOverride && (
              <span className="ms-preset-dot" data-testid="workspace-preset-override-dot" aria-hidden="true" />
            )}
            <span className="ms-preset-agent-label">{effectiveAgent}</span>
            {presetSuffix && (
              <span className="ms-preset-suffix"> · {presetSuffix}</span>
            )}
          </button>

          <WorkspaceDispatchPresetPopover
            open={presetOpen}
            locale={locale}
            workspaceName={activeWsName}
            isGitProject={worktreeMeta?.isGitProject !== false}
            override={workspaceOverride}
            globalDefaults={deliverGlobals}
            agentCatalog={agentCatalog}
            onSaveOverride={handleSaveWorkspaceOverride}
            onResetAll={handleResetWorkspaceOverride}
            onOpenGlobalSettings={() => handleOpenEnvSettings('settings', null)}
            onClose={() => {
              setPresetOpen(false)
              presetBtnRef.current?.focus()
            }}
          />
        </div>

        {/* 件 3：✨ 快捷技能浮层触发钮（320px 常驻不折叠） */}
        <button
          ref={quickSkillBtnRef}
          type="button"
          className={`ms-btn is-icon ms-quick-skill-trigger${view.quickSkillOpen ? ' is-active' : ''}`}
          data-testid="quick-skill-trigger-btn"
          aria-expanded={view.quickSkillOpen}
          aria-haspopup="dialog"
          aria-label={isZh ? '快捷技能浮层' : 'Quick Skill Float'}
          title={isZh ? '快捷技能浮层' : 'Quick Skill Float'}
          onClick={() => {
            setWsMenuOpen(false)
            setPresetOpen(false)
            store.setQuickSkillOpen(!view.quickSkillOpen)
          }}
        >
          <Icon name="sparkles" />
        </button>

        {/* 件 4：⚙ 环境与设置触发钮（含 红 > 琥珀黄 > 蓝 6px 状态点） */}
        <button
          ref={envSettingsBtnRef}
          type="button"
          className={`ms-btn is-icon ms-env-settings-trigger${view.envSettingsSection !== null ? ' is-active' : ''}`}
          data-testid="env-settings-trigger-btn"
          aria-expanded={view.envSettingsSection !== null}
          aria-label={isZh ? '环境与设置' : 'Environment & Settings'}
          title={isZh ? '环境与设置' : 'Environment & Settings'}
          onClick={handleToggleEnvSettings}
        >
          <Icon name="settings" />
          {gearDot.tone !== null && (
            <span
              className={`ms-gear-status-dot is-${gearDot.tone}`}
              data-testid="env-settings-status-dot"
              data-tone={gearDot.tone}
              aria-hidden="true"
            />
          )}
        </button>
      </header>

      {/* 一级 3-Tab 工作台导航（进入「环境与设置」时由 36px 返回头替换） */}
      {!inEnvSettings && (
        <nav
          ref={tabbarRef}
          className="ms-tabbar"
          role="tablist"
          aria-label={isZh ? '工作台视图' : 'Workbench views'}
          onKeyDown={(e) => {
            if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
            const buttons = tabbarRef.current ? Array.from(tabbarRef.current.querySelectorAll<HTMLButtonElement>('[role="tab"]')) : []
            if (buttons.length === 0) return
            const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (idx < 0) return
            e.preventDefault()
            let nextIdx = idx
            if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length
            else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length
            else if (e.key === 'Home') nextIdx = 0
            else if (e.key === 'End') nextIdx = buttons.length - 1
            const nextTab = tabs[nextIdx]
            if (nextTab) {
              store.setQuickSkillOpen(false)
              store.setActiveTab(nextTab.id)
              buttons[nextIdx]?.focus()
            }
          }}
        >
          {tabs.map((tab) => {
            const isWorkRoute = tab.id === 'workroute'
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={view.activeTab === tab.id}
                className={`ms-tab ${view.activeTab === tab.id ? 'is-active' : ''}`}
                data-tab-id={tab.id}
                onClick={() => {
                  setWsMenuOpen(false)
                  setPresetOpen(false)
                  store.setQuickSkillOpen(false)
                  store.setActiveTab(tab.id)
                }}
              >
                <span>{tab.label}</span>
                {isWorkRoute && workRouteUrgencyLevel !== null && (
                  <span
                    className={`ms-tab-count ms-pixel-num is-${workRouteUrgencyLevel}`}
                    data-testid="tab-count-workroute"
                    data-urgency={workRouteUrgencyLevel}
                    title={workRouteBadgeTitle || undefined}
                  >
                    {(workRouteUrgencyLevel === 'danger' || workRouteUrgencyLevel === 'warning') && (
                      <span className="ms-tab-badge-dot" aria-hidden="true" />
                    )}
                    <span>{workRouteBadgeText}</span>
                  </span>
                )}
              </button>
            )
          })}
        </nav>
      )}

      <main className={`ms-main${delivery !== null ? ' has-subview' : ''}${inEnvSettings ? ' has-env-settings' : ''}`}>
        {!activeCwd && !inEnvSettings ? (
          <div className="ms-empty-state" data-testid="empty-workspace">
            <h3>{isZh ? 'Orca MattPocock Deck 已就绪' : 'Orca MattPocock Deck Ready'}</h3>
            <p className="ms-muted-text">{isZh ? '请选择或打开一个工作区目录以加载任务板与环境检查。' : 'Select or open a workspace folder to load the board and environment checks.'}</p>
          </div>
        ) : (
          <TabErrorBoundary resetKey={`${activeCwd}:${view.activeTab}:${view.envSettingsSection ?? 'wb'}`} title={tr(locale, 'panel.snapErr')} retryLabel={tr(locale, 'pr.retry')}>
            {/* FS-05：.orca-tab-host 仅在 Confirm Dispatch 或环境与设置打开时 hidden；打开 QuickSkillFloat 绝不隐藏底页！ */}
            <div ref={tabHostRef} className="orca-tab-host" hidden={delivery !== null || view.envSettingsSection !== null}>
              {pendingSetupDecision && (
                <div
                  className="orca-confirm-strip ms-wt-setup-strip"
                  role="alertdialog"
                  aria-labelledby="shell-wt-setup-title"
                  data-testid="worktree-setup-alertdialog"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !setupRetrying) {
                      e.preventDefault()
                      e.stopPropagation()
                      setPendingSetupDecision(null)
                    }
                  }}
                >
                  <div id="shell-wt-setup-title" className="orca-confirm-title">
                    {isZh ? '该项目的 setup 脚本需要确认' : 'Project setup script needs a decision'}
                  </div>
                  <p className="orca-confirm-desc">
                    {isZh
                      ? `创建 ${pendingSetupDecision.worktreeName || 'Ticket Worktree'} 前，Orca 需要你决定如何处理项目的 setup 脚本（绝不会静默跳过）。`
                      : `Before creating ${pendingSetupDecision.worktreeName || 'Ticket Worktree'}, Orca requires a decision on the project's setup script (never skipped silently).`}
                  </p>
                  <div className="orca-decision-actions">
                    <button
                      type="button"
                      className="ms-btn is-primary is-sm"
                      data-testid="worktree-setup-skip-btn"
                      disabled={setupRetrying}
                      onClick={() => {
                        const pending = pendingSetupDecision
                        setSetupRetrying(true)
                        void handleTicketWorktree({ ...pending, setup: 'skip' }).finally(() => {
                          setSetupRetrying(false)
                        })
                      }}
                    >
                      {setupRetrying
                        ? (isZh ? '创建中…' : 'Creating…')
                        : (isZh ? '跳过 setup 脚本创建' : 'Skip setup & create')}
                    </button>
                    <button
                      type="button"
                      className="ms-btn is-sm"
                      data-testid="worktree-setup-orca-btn"
                      disabled={setupRetrying}
                      onClick={() => {
                        setPendingSetupDecision(null)
                        toastHub.push({
                          tone: 'info',
                          message: isZh
                            ? '请在 Orca 中处理该项目的 setup 脚本决策后再创建工作树'
                            : 'Please resolve the project setup script decision in Orca',
                        })
                      }}
                    >
                      {isZh ? '在 Orca 中处理' : 'Handle in Orca'}
                    </button>
                  </div>
                </div>
              )}
              {(view.activeTab === 'board' || view.activeTab === 'map-v2') && activeCwd && (
                <OnboardingCard
                  state={onboardingState}
                  loading={onboardingLoading}
                  error={onboardingError}
                  activeCwd={activeCwd}
                  locale={locale}
                  tr={trFn}
                  renderPrompt={renderPromptFn}
                  rpc={rpc}
                  api={api}
                  host={host}
                  sync={sync}
                  flashToast={flashToast}
                  deliverPrompt={deliverPrompt}
                  onRefresh={async (force = false) => {
                    await loadOnboardingState(force)
                  }}
                  onDismiss={handleDismissOnboarding}
                  onAcceptConflict={handleAcceptSkillConflict}
                  onSkillsInstalled={() => {
                    setListEpoch((epoch) => epoch + 1)
                    void loadOnboardingState(false)
                    void loadAgentSkillReadiness()
                  }}
                />
              )}
              {activeCwd && <ActiveFeature {...featureProps} />}
            </div>

            {inEnvSettings && view.envSettingsSection && (
              <EnvSettingsView
                section={view.envSettingsSection}
                anchor={view.envSettingsAnchor}
                skillsListEpoch={listEpoch}
                featureProps={featureProps}
                onSelectSection={(nextSection) => store.setEnvSettingsSection(nextSection, null)}
                onBack={() => store.setEnvSettingsSection(null)}
                onRefreshAll={handleRefreshAll}
                onSkillsInstalled={() => {
                  setListEpoch((epoch) => epoch + 1)
                  void loadOnboardingState(false)
                  void loadAgentSkillReadiness()
                }}
              />
            )}

            {delivery !== null && (
              <DeliveryModal
                rpc={rpc}
                request={delivery}
                locale={locale}
                workspaceOverride={workspaceOverride}
                onCopyText={host.copyText?.bind(host)}
                onSaveWorkspaceOverride={handleSaveWorkspaceOverride}
                onResetWorkspaceOverride={handleResetWorkspaceOverride}
                onOrphanWorktree={(info) => {
                  void loadWorktreeMeta()
                  presentOrphanWorktreeToast(info)
                }}
                onDone={(outcome) => {
                  if (outcome.ok) void loadWorktreeMeta()
                  handleDeliveryDone(outcome)
                }}
              />
            )}
          </TabErrorBoundary>
        )}
      </main>

      {/* FS-05：真轻 QuickSkillFloat 挂载在 .ms-shell 顶层浮层位（z-index: 50），与 .ms-main 兄弟，绝不隐藏底页 */}
      {delivery === null && view.quickSkillOpen && (
        <div ref={quickSkillWrapRef} className="ms-quick-skill-overlay">
          <QuickSkillFloat
            locale={locale}
            tr={trFn}
            api={api}
            host={host}
            activeCwd={activeCwd}
            flashToast={flashToast}
            initialQuery={view.quickSkillInitialQuery}
            initialDoc={view.quickSkillInitialDoc}
            missingSkillCount={missingSkillCount}
            onSelectSkill={handleQuickSkillSelect}
            onOpenSkillSync={() => handleOpenEnvSettings('skills', null)}
            onClose={() => {
              store.setQuickSkillOpen(false)
              quickSkillBtnRef.current?.focus()
            }}
          />
        </div>
      )}

      <ToastBar hub={toastHub} locale={locale} tr={trFn} />
      <div id="dropdown-layer" className="ms-dropdown-layer" />
    </div>
  )
}
