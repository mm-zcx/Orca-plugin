/**
 * AppShell.tsx —— the panel's chrome: top bar (workspace, follow mode, sync status, preferences), tab bar,
 * status capsules, Quick Dispatch + Confirm Dispatch inline drawer, top-level `#dropdown-layer`, and disciplined
 * bottom ToastBar around the five feature tabs.
 *
 * Never import *.css here (styles are imported once by main.tsx), so Node tests can load this module bare.
 */

import * as React from 'react'

import type {
  AgentCatalogData,
  DeliverSendResult,
  OnboardingStateData,
  WorkRouteState,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  parseWorkspaceDispatchOverride,
  serializeWorkspaceDispatchOverride,
} from '../../shared/dispatch-override.js'
import { dispatchOverridePrefKey } from '../../shared/pref-keys.js'
import { Icon } from '../shared/icons.js'
import { CardMoreMenu } from '../shared/CardMoreMenu.js'
import { classifyPrompt } from '../../shared/prompt-classifier.js'
import { ONBOARDING_STEPS } from '../../shared/tracker/guide-steps.js'
import type { DeckApiClient } from '../rpc/DeckApiClient.js'
import {
  PANE_BAR_POS,
  PREF_KEY_LOCALE,
  type LocaleCode,
} from '../state/shared-prefs.js'
import {
  canonicalizeWorkspaceCwd,
  useClientStore,
  type AppTabId,
  type WebClientStore,
} from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { DeliverPromptOptions, DeliverWorktreeMeta, FeatureTabProps, PromptDeliveryOutcome, TicketWorktreeActionInput } from './feature-props.js'
import { renderPrompt, tr } from './i18n.js'
import {
  TabErrorBoundary,
  isEditableElement,
} from './shell-parts.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import type { OrcaRpcClient } from '../rpc/OrcaRpcClient.js'
import BoardFeature from '../features/board/index.js'
import ChecksFeature from '../features/checks/index.js'
import MapV2Feature from '../features/map-v2/index.js'
import SettingsFeature from '../features/settings/index.js'
import SkillsFeature from '../features/skills/index.js'
import WorkRouteFeature from '../features/workroute/index.js'
import { SkillInstallBar } from '../features/skills/skill-install.js'
import { DeliveryModal, type DeliveryRequest } from './delivery-modal.js'
import { deliveryFailureText, deliveryOutcomeOf, failureText, focusOutcomeMessage } from './delivery-outcome.js'
import { dispatchDraftStore } from './dispatch-drafts.js'
import { OnboardingCard } from './OnboardingCard.js'
import { QuickSkillFloat } from './QuickSkillFloat.js'
import { createToastHub, ToastBar, type DeckToastAction, type DeckToastTone, type ToastHub } from './ToastBar.js'

const QUICK_DISPATCH_TIMEOUT_MS = 60_000
const WORKTREE_DISPATCH_TIMEOUT_MS = 120_000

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
  /** 可选外部 ToastHub（main.tsx 注入带 W-28 宿主警告去重的协调实例）；未传时内部自建。 */
  readonly toastHub?: ToastHub
}

/** The six tabs, imported statically: the panel ships as one script, there are no lazily loaded chunks. */
const FEATURES: Readonly<Record<AppTabId, React.ComponentType<FeatureTabProps>>> = {
  board: BoardFeature,
  'map-v2': MapV2Feature,
  workroute: WorkRouteFeature,
  skills: SkillsFeature,
  checks: ChecksFeature,
  settings: SettingsFeature,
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
  const activeCwd = view.activeCwd
  const activeCanon = canonicalizeWorkspaceCwd(activeCwd)

  const toastHub = React.useMemo(() => providedToastHub ?? createToastHub(), [providedToastHub])
  const [prefsOpen, setPrefsOpen] = React.useState<boolean>(false)
  // Confirm Dispatch subview: the active tab stays mounted (hidden underneath), preserving scroll & state.
  const [delivery, setDelivery] = React.useState<DeliveryRequest | null>(null)
  // Bumped after a skill install, which remounts the skills tab so its list reloads.
  const [listEpoch, setListEpoch] = React.useState(0)
  // Live WorkRoute ticket states derived from `view.workRoute.tickets` (populated by `deck.workroute.changed` & snapshot).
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
  // Onboarding Card state (spec §5.1–§5.3): evaluated via `deck.onboarding.state`, dismissed per project/workspace.
  const [onboardingState, setOnboardingState] = React.useState<OnboardingStateData | null>(null)
  const [onboardingLoading, setOnboardingLoading] = React.useState<boolean>(false)
  const [onboardingError, setOnboardingError] = React.useState<string | null>(null)
  const [acceptedConflicts, setAcceptedConflicts] = React.useState<readonly string[]>([])
  const onboardingSeqRef = React.useRef<number>(0)
  const acceptedConflictsRef = React.useRef<readonly string[]>([])
  acceptedConflictsRef.current = acceptedConflicts
  const wasNotGraduatedByCwdRef = React.useRef<Map<string, boolean>>(new Map())
  // Ticket Worktree metadata for active workspace (isGitProject, concurrentWorktrees, worktreesByTicket).
  const [worktreeMeta, setWorktreeMeta] = React.useState<DeliverWorktreeMeta | null>(null)
  const worktreeMetaSeqRef = React.useRef<number>(0)
  // Installed agents catalog & effective Agent source (AG-02 / AG-04).
  const [agentCatalog, setAgentCatalog] = React.useState<AgentCatalogData | null>(null)
  const agentCatalogSeqRef = React.useRef<number>(0)
  // Unresolved setup script inline alertdialog state (Spec §4.10; NEVER window.confirm).
  const [pendingSetupDecision, setPendingSetupDecision] = React.useState<PendingWorktreeSetupDecision | null>(null)
  const [setupRetrying, setSetupRetrying] = React.useState<boolean>(false)
  // Subscribe to dispatchDraftStore version so unsent-draft dots update reactively.
  const draftVersion = React.useSyncExternalStore(
    dispatchDraftStore.subscribe,
    dispatchDraftStore.getVersion,
    dispatchDraftStore.getVersion,
  )

  const shellRootRef = React.useRef<HTMLDivElement | null>(null)
  const tabHostRef = React.useRef<HTMLDivElement | null>(null)
  const prefsAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const prefsBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const tabbarRef = React.useRef<HTMLElement | null>(null)
  const deliverySettleRef = React.useRef<((outcome: PromptDeliveryOutcome) => void) | null>(null)
  const deliveryQueueRef = React.useRef<Promise<unknown>>(Promise.resolve())
  const deliveryRestoreRef = React.useRef<{ readonly scrollTop: number; readonly focus: Element | null } | null>(null)
  const quickSkillRestoreRef = React.useRef<{ readonly scrollTop: number; readonly focus: Element | null } | null>(null)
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
        const isZh = localeRef.current !== 'en'
        toastHub.push({
          tone: 'success',
          message: isZh ? '工作区已就绪，可以开始派发工单' : 'Workspace is ready — you can start dispatching tickets',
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
      return next
    } catch {
      return null
    }
  }, [rpc])

  React.useEffect(() => {
    void loadAgentCatalog()
  }, [activeCwd, workspaceOverride?.agent, loadAgentCatalog])

  const handleSetDefaultAgent = React.useCallback(async (nextAgent: string): Promise<boolean> => {
    const trimmed = nextAgent.trim()
    if (!trimmed) return false
    const cwd = activeCwdRef.current
    const isZh = localeRef.current !== 'en'
    try {
      const res = await rpc.invoke('deck.agents.setDefault', {
        agent: trimmed,
        ...(cwd ? { cwd } : {}),
      })
      if (!res.ok) {
        toastHub.push({
          tone: 'danger',
          message: res.message || (isZh ? '保存默认 Agent 失败' : 'Failed to save default Agent'),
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
      void loadOnboardingState(false)
      toastHub.push({
        tone: 'success',
        message: res.workspaceOverrideAgent
          ? (isZh
              ? `已更新全局默认 Agent 为 ${res.defaultAgent}（当前工作区仍覆写为 ${res.workspaceOverrideAgent}）`
              : `Updated global default Agent to ${res.defaultAgent} (workspace still overrides to ${res.workspaceOverrideAgent})`)
          : (isZh
              ? `已将默认 Agent 设为 ${res.defaultAgent}`
              : `Default Agent set to ${res.defaultAgent}`),
      })
      return true
    } catch (err) {
      toastHub.push({
        tone: 'danger',
        message: `${isZh ? '保存默认 Agent 失败：' : 'Failed to save default Agent: '}${failureText(err)}`,
      })
      return false
    }
  }, [loadOnboardingState, rpc, toastHub])

  // Refresh onboarding state & worktree metadata when workspace files/skills/checks/worktrees change.
  React.useEffect(() => {
    if (typeof window === 'undefined') return
    const pluginBridge = (window as Window & {
      orca?: { plugin?: { on?: (event: string, handler: (payload: unknown) => void) => { dispose(): void } } }
    }).orca?.plugin
    if (typeof pluginBridge?.on !== 'function') return
    const subs: Array<{ dispose(): void }> = []
    try {
      subs.push(pluginBridge.on('deck.changed', () => {
        if (activeCwdRef.current) {
          void loadOnboardingState(false)
          void loadWorktreeMeta()
          void loadAgentCatalog()
        }
      }))
      subs.push(pluginBridge.on('deck.focus.changed', () => {
        if (activeCwdRef.current) {
          void loadOnboardingState(false)
          void loadWorktreeMeta()
          void loadAgentCatalog()
        }
      }))
      subs.push(pluginBridge.on('deck.workroute.changed', () => {
        if (activeCwdRef.current) void loadWorktreeMeta()
      }))
    } catch {}
    return () => {
      for (const sub of subs) {
        try { sub.dispose() } catch {}
      }
    }
  }, [loadOnboardingState, loadWorktreeMeta])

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
    } catch {
      // ignore dismiss error silently
    }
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
      const isZh = localeRef.current !== 'en'
      toastHub.push({
        tone: 'success',
        message: isZh ? '工作区已通过全部 4 项引导检查' : 'All 4 onboarding checks are already passing',
      })
      return
    }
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

  // Hydrate WorkRoute snapshot on workspace switch so Board / Map V2 live buttons & WorkRoute badge reflect current state immediately.
  React.useEffect(() => {
    if (!activeCwd) return
    let cancelled = false
    void rpc.invoke('deck.workroute.snapshot', { cwd: activeCwd, reconcile: false }).then(
      (snapshot) => {
        if (!cancelled && snapshot && Array.isArray(snapshot.tickets)) {
          store.setWorkRoute(snapshot)
        }
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [activeCwd, rpc, store])

  // Spec §4.8：切换工作区（canonicalWorkspaceKey 变化）时立即关闭未提交的 Confirm Dispatch 抽屉，严格隔离旧仓草稿。
  React.useEffect(() => {
    const prev = prevActiveCanonRef.current
    prevActiveCanonRef.current = activeCanon
    if (prev && activeCanon && prev !== activeCanon) {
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

  React.useEffect(() => {
    if (!prefsOpen || typeof document === 'undefined') return
    const handlePointerDown = (ev: Event) => {
      const target = ev.target as Node | null
      if (prefsAnchorRef.current && target && prefsAnchorRef.current.contains(target)) {
        return
      }
      setPrefsOpen(false)
    }
    const handleDocKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        ev.preventDefault()
        setPrefsOpen(false)
        prefsBtnRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleDocKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleDocKeyDown)
    }
  }, [prefsOpen])

  React.useEffect(() => () => {
    // An unmount while the confirmation is open answers the caller instead of leaving its promise pending.
    deliverySettleRef.current?.({ ok: false, via: 'empty' })
    deliverySettleRef.current = null
  }, [])

  // The confirmation is a full-height sub-view: the pane scrolls to its top while it is open and returns
  // to where the tab was, focus included, once it closes.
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

  // Scroll & focus restoration for QuickSkillFloat (single-scroller subview in .ms-main).
  React.useLayoutEffect(() => {
    const main = tabHostRef.current?.closest('.ms-main')
    if (view.quickSkillOpen && delivery === null) {
      if (!quickSkillRestoreRef.current) {
        quickSkillRestoreRef.current = {
          scrollTop: main ? main.scrollTop : 0,
          focus: typeof document !== 'undefined' && document.activeElement instanceof Element ? document.activeElement : null,
        }
      }
      if (main) main.scrollTop = 0
      return
    }
    if (!view.quickSkillOpen && quickSkillRestoreRef.current) {
      const restore = quickSkillRestoreRef.current
      quickSkillRestoreRef.current = null
      if (main) main.scrollTop = restore.scrollTop
      ;(restore.focus as HTMLElement | null)?.focus?.()
    }
  }, [delivery, view.quickSkillOpen])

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
          const isZh = localeRef.current !== 'en'
          if (res.outcome === 'terminal_exited') {
            toastHub.push({ tone: 'danger', persist: true, message: isZh ? '终端已退出，请重新派发' : 'Terminal exited; please dispatch again' })
          } else if (res.outcome === 'preempted') {
            toastHub.push({ tone: 'warning', message: isZh ? '焦点被其他操作接管' : 'Focus was preempted' })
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
    const isZh = localeRef.current !== 'en'
    const focusMsg = focusOutcomeMessage(outcome.focusOutcome, isZh)
    if (outcome.focusOutcome === 'terminal_exited') {
      toastHub.push({
        tone: 'danger',
        persist: true,
        message: focusMsg ?? (isZh ? '终端已退出，请重新派发' : 'Terminal exited; please dispatch again'),
      })
      return
    }
    if (outcome.focusOutcome === 'preempted') {
      toastHub.push({
        tone: 'warning',
        message: focusMsg ?? (isZh ? '已派发，但焦点被其他操作接管' : 'Dispatched, but focus was preempted'),
        actions: outcome.id ? [focusTerminalAction(outcome.id, isZh ? '查看' : 'View')] : [],
      })
      return
    }
    const actions: DeckToastAction[] = outcome.id && outcome.focused !== true
      ? [focusTerminalAction(outcome.id, isZh ? '查看' : 'View')]
      : []
    toastHub.push({
      tone: 'success',
      message: isZh ? defaultLabel.zh : defaultLabel.en,
      actions,
    })
  }, [focusTerminalAction, toastHub])

  const presentOrphanWorktreeToast = React.useCallback((info: {
    readonly workspaceId: string
    readonly worktreeName?: string
    readonly message?: string
    readonly ticketKey?: string
  }) => {
    const isZh = localeRef.current !== 'en'
    const label = info.worktreeName ? ` (${info.worktreeName})` : ''
    toastHub.push({
      tone: 'danger',
      persist: true,
      message: isZh
        ? `Worktree${label} 已创建，但智能体启动失败${info.message ? `：${info.message}` : ''}`
        : `Worktree${label} created, but agent launch failed${info.message ? `: ${info.message}` : ''}`,
      actions: [
        {
          id: 'open-orphan-worktree',
          label: isZh ? '打开已创建的 Worktree' : 'Open created Worktree',
          primary: true,
          testId: 'toast-action-open-orphan-worktree',
          onClick: () => {
            void rpc.invoke('deck.worktree.open', {
              workspaceId: info.workspaceId,
              ...(info.ticketKey ? { ticketKey: info.ticketKey } : {}),
            }).then(
              (openRes) => {
                const zh = localeRef.current !== 'en'
                if (openRes.ok) {
                  toastHub.push({
                    tone: 'success',
                    message: zh ? '已打开已创建的 Worktree' : 'Opened created Worktree',
                  })
                } else {
                  toastHub.push({
                    tone: 'danger',
                    persist: true,
                    message: openRes.message || (zh ? '打开 Worktree 失败' : 'Failed to open Worktree'),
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
    const isZh = localeRef.current !== 'en'
    const targetCwd = input.cwd || activeCwdRef.current || undefined
    try {
      const remoteIssueUrl = typeof input.issueUrl === 'string' && /^https?:\/\//i.test(input.issueUrl.trim())
        ? input.issueUrl.trim()
        : undefined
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
      const msg = res.message || (isZh ? 'Ticket Worktree 创建失败' : 'Failed to create Ticket Worktree')
      toastHub.push({ tone: 'danger', persist: true, message: msg })
      return { ok: false, via: 'failed', error: msg }
    } catch (err) {
      const msg = failureText(err)
      toastHub.push({ tone: 'danger', persist: true, message: `${isZh ? 'Ticket Worktree 失败：' : 'Ticket Worktree failed: '}${msg}` })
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
        const isZh = localeRef.current !== 'en'

        const remoteIssueUrl = typeof opts?.issueUrl === 'string' && /^https?:\/\//i.test(opts.issueUrl.trim())
          ? opts.issueUrl.trim()
          : undefined

        // 1. Explicit Confirm Dispatch (Shift+Click, right-click, caret menu "Edit / choose target")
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

        // 2. Step 0 Client pre-flight: needsInput (【…】 / [在此填写 / trailing colon) → Confirm Dispatch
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

        // 3. Quick Dispatch (zero modal when ready!)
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
            message: `${isZh ? '派发失败：' : 'Dispatch failed: '}${reason}`,
            actions: [
              {
                id: 'retry',
                label: isZh ? '重试' : 'Retry',
                primary: true,
                testId: 'toast-action-retry',
                onClick: () => { void deliverPromptRef.current(text, opts) },
              },
              {
                id: 'edit',
                label: isZh ? '编辑后再发' : 'Edit & send',
                testId: 'toast-action-edit',
                onClick: () => { void deliverPromptRef.current(text, { ...opts, forceConfirm: true }) },
              },
              {
                id: 'copy',
                label: isZh ? '复制提示词' : 'Copy prompt',
                testId: 'toast-action-copy',
                onClick: () => { void host.copyText?.(text) },
              },
            ],
          })
          return { ok: false, via: 'failed', error: reason }
        }

        // 4. Worker requested Confirm Dispatch (e.g. T3b relay_failed / remote >4096 / needsInput)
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

        // 4b. Unresolved setup script during T2 Ticket Worktree → inline alertdialog (Spec §4.10; NEVER window.confirm)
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

        // 4c. Half-success orphan Ticket Worktree → persistent toast offering [打开已创建的 Worktree]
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

        // 5. Busy live terminal (working / blocked) → jumped without sending (M12) + persistent toast (Spec §4.4 / §7.5 #5)
        if (result.jumpedBusy === true) {
          const keyLabel = result.busyTicketKey || opts?.ticketKey || ''
          toastHub.push({
            tone: 'warning',
            persist: true,
            message: isZh
              ? `${keyLabel ? `#${keyLabel} ` : ''}正在终端处理中，已跳转未派发`
              : `${keyLabel ? `#${keyLabel} ` : ''}is busy in a terminal; focused without sending`,
            actions: [
              {
                id: 'launch-separate',
                label: isZh ? '另开终端派发' : 'Dispatch in new terminal',
                primary: true,
                testId: 'toast-action-force-new',
                onClick: () => {
                  void deliverPromptRef.current(text, { ...opts, forceNewTerminal: true })
                },
              },
              {
                id: 'new-ticket-worktree',
                label: isZh ? '新建 Ticket Worktree' : 'New Ticket Worktree',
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

        // 6. Dispatch succeeded!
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

        // 7. Dispatch failed → persistent toast with retry / edit / copy
        const reason = deliveryFailureText(result, isZh ? '送达失败' : 'Delivery failed') ?? (isZh ? '送达失败' : 'Delivery failed')
        toastHub.push({
          tone: 'danger',
          persist: true,
          message: `${isZh ? '未送达：' : 'Not delivered: '}${reason}`,
          actions: [
            {
              id: 'retry',
              label: isZh ? '重试' : 'Retry',
              primary: true,
              testId: 'toast-action-retry',
              onClick: () => { void deliverPromptRef.current(text, opts) },
            },
            {
              id: 'edit',
              label: isZh ? '编辑后再发' : 'Edit & send',
              testId: 'toast-action-edit',
              onClick: () => { void deliverPromptRef.current(text, { ...opts, forceConfirm: true }) },
            },
            {
              id: 'copy',
              label: isZh ? '复制提示词' : 'Copy prompt',
              testId: 'toast-action-copy',
              onClick: () => { void host.copyText?.(text) },
            },
          ],
        })
        return { ok: false, via: 'failed', error: reason }
      }

      // Single-workspace serial queue (prevents double-click duplicate dispatches).
      const next = deliveryQueueRef.current.then(run, run)
      deliveryQueueRef.current = next.then(() => undefined, () => undefined)
      return next as Promise<PromptDeliveryOutcome>
    },
    [host, loadWorktreeMeta, openConfirmSheet, presentOrphanWorktreeToast, presentSuccessToast, rpc, toastHub],
  )
  deliverPromptRef.current = deliverPrompt

  const handleDeliveryDone = (outcome: PromptDeliveryOutcome): void => {
    const isZh = locale !== 'en'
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

  const handleSaveWorkspaceOverride = React.useCallback(async (patch: Partial<WorkspaceDispatchOverride>): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const key = dispatchOverridePrefKey(cwd)
    if (!key) return
    const prev = parseWorkspaceDispatchOverride(store.getState().view.prefsEntries[key])
    const merged: WorkspaceDispatchOverride = {
      workspacePath: cwd,
      ...(prev?.defaultMode ? { defaultMode: prev.defaultMode } : {}),
      ...(prev?.agent ? { agent: prev.agent } : {}),
      ...(prev?.autoFocus !== undefined ? { autoFocus: prev.autoFocus } : {}),
      ...(prev?.baseBranch ? { baseBranch: prev.baseBranch } : {}),
      ...patch,
      updatedAt: Date.now(),
    }
    const serialized = serializeWorkspaceDispatchOverride(merged)
    await sync.updatePref(key, serialized)
    const isZh = localeRef.current !== 'en'
    toastHub.push({
      tone: 'success',
      message: isZh ? '已保存本工作区派发偏好' : 'Saved workspace dispatch preference',
    })
  }, [store, sync, toastHub])

  const handleResetWorkspaceOverride = React.useCallback(async (): Promise<void> => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const key = dispatchOverridePrefKey(cwd)
    if (!key) return
    const res = await api.call('deck.prefs.remove', { key }, { workspaceScoped: false, domain: 'prefs-remove' })
    if (res.ok) {
      store.applyPrefsEntries(res.data.prefs)
    } else {
      const next = { ...store.getState().view.prefsEntries }
      delete next[key]
      store.applyPrefsEntries(next)
    }
    const isZh = localeRef.current !== 'en'
    toastHub.push({
      tone: 'success',
      message: isZh ? '已恢复跟随全局派发设置' : 'Reset to global dispatch defaults',
    })
  }, [api, store, toastHub])

  const hasDispatchDraft = React.useCallback(
    (actionKey: string): boolean => {
      void draftVersion
      return activeCwd ? dispatchDraftStore.has(activeCwd, actionKey) : false
    },
    [activeCwd, draftVersion],
  )

  const handleQuickSkillSelect = React.useCallback((skillName: string) => {
    store.setQuickSkillOpen(false)
    const cmd = `/${skillName}`
    void deliverPromptRef.current(cmd, {
      label: cmd,
      title: cmd,
      actionKey: `skill:${skillName}`,
    })
  }, [store])

  const handleToggleLocale = async () => {
    const next: LocaleCode = locale === 'zh' ? 'en' : 'zh'
    await sync.updatePref(PREF_KEY_LOCALE, next)
  }

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey || e.altKey) && !isEditableElement(e.target)) {
      return
    }
    if (prefsOpen && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      setPrefsOpen(false)
      prefsBtnRef.current?.focus()
    }
  }

  const syncStatusLabel = view.connectionStatus === 'reconnecting' || activeBucket?.syncState === 'reconnecting'
    ? (locale === 'zh' ? '重连中…' : 'Reconnecting…')
    : view.connectionStatus === 'disconnected'
      ? (locale === 'zh' ? '已断开' : 'Disconnected')
      : activeBucket?.syncState === 'loading'
        ? tr(locale, 'list.refreshing')
        : activeBucket?.syncState === 'degraded'
          ? tr(locale, 'list.fallbackMark')
          : (locale === 'zh' ? '已同步' : 'Synced')

  // 面板内状态条位置：v0.2 不再读旧宿主的状态条位置偏好键（规格 §3.12），固定在 v0.1 默认的底部。
  const paneBarPos = PANE_BAR_POS
  const hasActiveInList = view.workspaces.some((w) => canonicalizeWorkspaceCwd(w.cwd) === activeCanon)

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
    navigateTab: (tab) => store.setActiveTab(tab),
    liveTicketStates,
    hasDispatchDraft,
    workspaceOverride,
    onSaveWorkspaceOverride: handleSaveWorkspaceOverride,
    onResetWorkspaceOverride: handleResetWorkspaceOverride,
    onboardingState,
    onReopenOnboarding: handleReopenOnboarding,
    worktreeMeta,
    onTicketWorktree: handleTicketWorktree,
    agentCatalog,
    onSetDefaultAgent: handleSetDefaultAgent,
    onRefreshAgentCatalog: loadAgentCatalog,
  }

  const ActiveFeature = FEATURES[view.activeTab]
  const workRouteActiveCount = view.workRoute
    ? view.workRoute.counts.blocked + view.workRoute.counts.waiting + view.workRoute.counts.working
    : 0

  const tabs: ReadonlyArray<{ readonly id: AppTabId; readonly label: string; readonly count?: number }> = [
    { id: 'board', label: tr(locale, 'panel.tabList') },
    { id: 'map-v2', label: `${tr(locale, 'type.map')} V2` },
    { id: 'workroute', label: 'WorkRoute', count: workRouteActiveCount },
    { id: 'skills', label: tr(locale, 'panel.tabSkills') },
    { id: 'checks', label: tr(locale, 'panel.tabChecks') },
    { id: 'settings', label: tr(locale, 'cfg.status') },
  ]

  return (
    <div
      ref={shellRootRef}
      className="ms-shell-root ms-shell"
      data-pane-bar-pos={paneBarPos}
      data-connection-status={view.connectionStatus}
      data-switch-epoch={view.switchEpoch}
      onKeyDown={handleRootKeyDown}
    >
      <header className="ms-topbar">
        <select
          className="ms-ws-select"
          aria-label={locale === 'zh' ? '工作区' : 'Workspace'}
          title={activeCwd || undefined}
          value={activeCwd}
          onChange={(e) => void sync.switchWorkspace(e.target.value)}
        >
          {view.workspaces.length === 0 && !activeCwd && (
            <option value="">{locale === 'zh' ? '未选择工作区…' : 'Select workspace…'}</option>
          )}
          {activeCwd && !hasActiveInList && <option value={activeCwd}>{activeCwd}</option>}
          {view.workspaces.map((ws) => (
            <option key={ws.cwd} value={ws.cwd} title={ws.cwd}>{ws.name || ws.cwd}</option>
          ))}
        </select>

        <button type="button" className={`ms-btn ${view.mode === 'pinned' ? 'is-pinned' : 'is-follow'}`} data-testid="follow-toggle" onClick={() => void sync.syncToHostWorkspace()}>
          {view.mode === 'pinned'
            ? <Icon name="lock" />
            : <span className="ms-follow-dot" aria-hidden="true" />}
          {view.mode === 'pinned' ? (locale === 'zh' ? '已固定 · 恢复跟随' : 'Pinned · Follow') : (locale === 'zh' ? '跟随当前' : 'Following')}
        </button>
        {onboardingState && onboardingState.dismissed && !onboardingState.allPassed && (
          <button
            type="button"
            className={`ms-guide-pill${onboardingState.regressed ? ' is-regressed' : ''}`}
            data-testid="onboarding-guide-pill"
            data-regressed={onboardingState.regressed ? 'true' : 'false'}
            title={onboardingState.regressed
              ? (locale === 'zh' ? '工作区环境发生回退，点击重开新手引导' : 'Workspace environment regressed — click to reopen guide')
              : (locale === 'zh' ? '点击重新打开新手引导' : 'Click to reopen onboarding guide')}
            onClick={() => void handleReopenOnboarding()}
          >
            <span className="ms-guide-steps" aria-hidden="true">
              {ONBOARDING_STEPS.map((step, index) => (
                <span key={step.id} className={`ms-guide-seg${index < onboardingState.passedCount ? ' is-done' : ''}`} />
              ))}
            </span>
            <span>
              {locale === 'zh'
                ? `引导 ${onboardingState.currentStepOrder}/${ONBOARDING_STEPS.length}`
                : `Guide ${onboardingState.currentStepOrder}/${ONBOARDING_STEPS.length}`}
            </span>
          </button>
        )}
        <span
          className={`ms-sync-badge is-${view.connectionStatus !== 'connected' ? view.connectionStatus : (activeBucket?.syncState ?? 'idle')}`}
          data-testid="sync-status-badge"
          data-sync-state={activeBucket?.syncState ?? 'idle'}
          title={syncStatusLabel}
        >
          <span className="ms-sync-dot" aria-hidden="true" />
          <span className="ms-sync-label">{syncStatusLabel}</span>
        </span>
        <button type="button" className="ms-btn ms-refresh-btn" data-testid="refresh-btn" aria-label={tr(locale, 'nav.refresh')} onClick={() => void sync.refreshCurrent(true)}>
          <Icon name="refresh-cw" />
          <span className="ms-refresh-label">{tr(locale, 'nav.refresh')}</span>
        </button>

        <button
          type="button"
          className={`ms-btn is-icon ms-quick-skill-trigger${view.quickSkillOpen ? ' is-active' : ''}`}
          data-testid="quick-skill-trigger-btn"
          aria-expanded={view.quickSkillOpen}
          aria-label={locale === 'zh' ? '运行技能 (Quick Skill)' : 'Run Skill Quick-Pick'}
          title={locale === 'zh' ? '运行技能 (Quick Skill)' : 'Run Skill Quick-Pick'}
          onClick={() => store.setQuickSkillOpen(!view.quickSkillOpen)}
        >
          <Icon name="sparkles" />
        </button>

        {/* 2-10：<360 px 时引导胶囊与 QuickSkill 钮收进这颗「···」（narrow-pane.css 控制显隐） */}
        <div className="ms-topbar-more">
          <CardMoreMenu
            testId="topbar-more-trigger"
            ariaLabel={locale === 'zh' ? '更多' : 'More'}
            items={[
              ...(onboardingState && onboardingState.dismissed && !onboardingState.allPassed
                ? [{
                    id: 'onboarding-guide',
                    label: locale === 'zh'
                      ? `引导 ${onboardingState.currentStepOrder}/${ONBOARDING_STEPS.length}`
                      : `Guide ${onboardingState.currentStepOrder}/${ONBOARDING_STEPS.length}`,
                    testId: 'topbar-more-onboarding',
                    onClick: () => void handleReopenOnboarding(),
                  }]
                : []),
              {
                id: 'quick-skill',
                label: locale === 'zh' ? '快捷技能' : 'Quick Skill',
                testId: 'topbar-more-quick-skill',
                onClick: () => store.setQuickSkillOpen(true),
              },
            ]}
          />
        </div>

        <div className="ms-prefs-anchor" ref={prefsAnchorRef}>
          <button
            ref={prefsBtnRef}
            type="button"
            className={`ms-btn is-icon ${prefsOpen ? 'is-active' : ''}`}
            data-testid="prefs-popover-btn"
            aria-expanded={prefsOpen}
            aria-haspopup="dialog"
            aria-label={tr(locale, 'shell.prefsOpen')}
            title={tr(locale, 'shell.prefsOpen')}
            onClick={() => setPrefsOpen((prev) => !prev)}
          >
            <Icon name="sliders-horizontal" />
          </button>

          <div
            className="ms-prefs-popover"
            role="dialog"
            aria-label={tr(locale, 'shell.prefsTitle')}
            hidden={!prefsOpen}
            aria-hidden={!prefsOpen}
            data-testid="prefs-popover"
          >
            <div className="ms-prefs-popover-title">{tr(locale, 'shell.prefsTitle')}</div>
            <div className="ms-prefs-popover-list">
              <button type="button" className="ms-btn" data-testid="locale-toggle-btn" onClick={() => void handleToggleLocale()}>
                {locale === 'zh' ? '中' : 'EN'}
              </button>
            </div>
            <div className="ms-prefs-popover-divider" />
            <div className="ms-prefs-popover-footer">
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid="prefs-open-settings-btn"
                onClick={() => {
                  store.setActiveTab('settings')
                  setPrefsOpen(false)
                }}
              >
                {tr(locale, 'shell.prefsMoreSettings')}
              </button>
            </div>
          </div>
        </div>
      </header>

      <nav
        ref={tabbarRef}
        className="ms-tabbar"
        role="tablist"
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
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view.activeTab === tab.id}
            className={`ms-tab ${view.activeTab === tab.id ? 'is-active' : ''}`}
            data-tab-id={tab.id}
            onClick={() => {
              store.setQuickSkillOpen(false)
              store.setActiveTab(tab.id)
            }}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && tab.count > 0 && (
              <span className="ms-tab-count ms-pixel-num" data-testid={`tab-count-${tab.id}`}>{tab.count}</span>
            )}
          </button>
        ))}
      </nav>

      <main className={`ms-main${delivery !== null ? ' has-subview' : ''}`}>
        {!activeCwd ? (
          <div className="ms-empty-state" data-testid="empty-workspace">
            <h3>{locale === 'zh' ? 'Orca MattPocock Deck 已就绪' : 'Orca MattPocock Deck Ready'}</h3>
            <p className="ms-muted-text">{locale === 'zh' ? '请选择或打开一个工作区目录以加载任务板与环境检查。' : 'Select or open a workspace folder to load the board and environment checks.'}</p>
          </div>
        ) : (
          <TabErrorBoundary resetKey={`${activeCwd}:${view.activeTab}`} title={tr(locale, 'panel.snapErr')} retryLabel={tr(locale, 'pr.retry')}>
            <div ref={tabHostRef} className="orca-tab-host" hidden={delivery !== null || view.quickSkillOpen}>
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
                    {locale === 'zh' ? '该项目的 setup 脚本需要确认' : 'Project setup script needs a decision'}
                  </div>
                  <p className="orca-confirm-desc">
                    {locale === 'zh'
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
                        ? (locale === 'zh' ? '创建中…' : 'Creating…')
                        : (locale === 'zh' ? '跳过 setup 脚本创建' : 'Skip setup & create')}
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
                          message: locale === 'zh'
                            ? '请在 Orca 中处理该项目的 setup 脚本决策后再创建工作树'
                            : 'Please resolve the project setup script decision in Orca',
                        })
                      }}
                    >
                      {locale === 'zh' ? '在 Orca 中处理' : 'Handle in Orca'}
                    </button>
                  </div>
                </div>
              )}
              {(view.activeTab === 'board' || view.activeTab === 'map-v2') && (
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
                  }}
                />
              )}
              {view.activeTab === 'skills' ? (
                // The install bar sits above the skills tab; a finished install remounts the tab so its list reloads.
                <div className="orca-skills-wrap">
                  <SkillInstallBar
                    rpc={rpc}
                    api={api}
                    store={store}
                    activeCwd={activeCwd}
                    locale={locale}
                    flashToast={flashToast}
                    onInstalled={() => {
                      setListEpoch((epoch) => epoch + 1)
                      void loadOnboardingState(false)
                    }}
                  />
                  <SkillsFeature key={listEpoch} {...featureProps} />
                </div>
              ) : (
                <ActiveFeature {...featureProps} />
              )}
            </div>
            {delivery === null && view.quickSkillOpen && (
              <QuickSkillFloat
                locale={locale}
                tr={trFn}
                onSelectSkill={handleQuickSkillSelect}
                onClose={() => store.setQuickSkillOpen(false)}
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

      <ToastBar hub={toastHub} locale={locale} tr={trFn} />
      <div id="dropdown-layer" className="ms-dropdown-layer" />
    </div>
  )
}
