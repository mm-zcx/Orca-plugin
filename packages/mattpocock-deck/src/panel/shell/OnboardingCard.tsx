/**
 * OnboardingCard.tsx —— 四阶段冷启动首次上手引导卡（FS-16 / FS-17 / FS-18）
 *
 * 严格遵循：
 *   1. 单一真相源 `ONBOARDING_STEPS`（Order 1 技能 → Order 2 选后端 → Order 3 核心自检 → Order 4 初始化）；
 *   2. 彻底移除安装后阻断确认页：安装无失败项弹单条轻 Toast + `[新开智能体会话]` action 并自动推进，`allPassed` 直接卸载（0px）；
 *   3. Stage 1 共享 `PREF_KEY_SKILL_LANG`（与 `SkillInstallBar`/Checks 同真源）并支持 Hermes 未配置紧凑指引条
 *      （复制片段 / 重新检测 /「已自行配置」逃生钮）；
 *   4. Stage 2 命中 `recommendedBackendId` 时默认呈双行紧凑引导条（≤88px，`使用 <Backend>` 单击确认 + `更换后端`
 *      展开 2×2 网格），支持 `'installed'` 中性徽章，绝不自动写盘 `workspace.yaml`；
 *   5. Stage 3 前置核心自检展示 ≤3 条失败项 + 精准修复钮 + 远端后端轻入口「改用本地 Markdown」；
 *   6. Stage 4 初始化派发后呈等待态 + 层 3 可见态低频退避探针（3s→10s，10min 硬停）与 `visibilitychange`/`focus` 自动刷新。
 */

import * as React from 'react'

import type {
  OnboardingCoreCheckItem,
  OnboardingStageId,
  OnboardingStateData,
  SkillLang,
  SkillTargetId,
  SkillsTargetsData,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  ONBOARDING_STEPS,
  onboardingStageOrder,
} from '../../shared/tracker/guide-steps.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import type { DeckApiClient } from '../rpc/DeckApiClient.js'
import type { OrcaRpcClient } from '../rpc/OrcaRpcClient.js'
import { Callout } from '../shared/Callout.js'
import { Icon } from '../shared/icons.js'
import {
  PREF_KEY_SKILL_LANG,
  parseSkillLangPref,
  type LocaleCode,
} from '../state/shared-prefs.js'
import type { WebClientStore } from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { DeliverPromptOptions, PromptDeliveryOutcome } from './feature-props.js'
import type { RenderPromptFn, TranslateFn } from './i18n.js'
import type { DeckToastAction, DeckToastInput, DeckToastTone } from './ToastBar.js'

const INSTALL_TIMEOUT_MS = 60_000
const INIT_FAST_PROBE_MS = 3_000
const INIT_SLOW_PROBE_MS = 10_000
const INIT_FAST_WINDOW_MS = 60_000
const INIT_HARD_STOP_MS = 10 * 60_000
const FOCUS_DEBOUNCE_MS = 300
const STAGE3_CLI_THROTTLE_MS = 3_000

/** 与 Worker `plugins/mattpocock-deck/src/onboarding.ts` 中 `HERMES_MANUAL_CONFIG_ACCEPT_TOKEN` 完全一致。 */
export const HERMES_MANUAL_CONFIG_ACCEPT_TOKEN = '__hermes_manual_config__'

export const HERMES_CONFIG_SNIPPET = `skills:\n  external_dirs:\n    - ~/.agents/skills`

export interface OnboardingCardProps {
  readonly state: OnboardingStateData | null
  readonly loading: boolean
  readonly error: string | null
  readonly activeCwd: string
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly rpc: OrcaRpcClient
  readonly api: DeckApiClient
  readonly host: PanelHost
  readonly sync: SyncController
  readonly store?: WebClientStore
  readonly flashToast: (message: string, tone?: DeckToastTone, actions?: readonly DeckToastAction[]) => void
  readonly onPushToast?: (input: DeckToastInput) => void
  readonly deliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly onRefresh: (force?: boolean) => Promise<void>
  readonly onDismiss: () => Promise<void>
  readonly onAcceptConflict: (skillNames: readonly string[]) => void
  readonly onSkillsInstalled?: () => void
}

function stageShortTitle(id: OnboardingStageId, isZh: boolean): string {
  switch (id) {
    case 'skills:installed':
      return isZh ? '安装本地技能' : 'Install Skills'
    case 'selection:backendSelected':
      return isZh ? '选择工单后端' : 'Choose Backend'
    case 'checks:coreReady':
      return isZh ? '核心自检' : 'Core Checks'
    case 'tracker:initialized':
      return isZh ? '初始化工作区' : 'Init Workspace'
  }
}

function backendLabel(id: string, isZh: boolean): string {
  switch (id) {
    case 'github':
      return 'GitHub'
    case 'gitlab':
      return 'GitLab'
    case 'gitea':
      return 'Gitea'
    case 'markdown':
      return isZh ? '本地 Markdown' : 'Local Markdown'
    default:
      return id
  }
}

export function cliBadgeInfo(
  cliStatus: 'ready' | 'installed' | 'needs-login' | 'not-installed' | 'local',
  isZh: boolean,
): { label: string; tone: string } {
  switch (cliStatus) {
    case 'ready':
      return { label: isZh ? '已就绪' : 'Ready', tone: 'is-success' }
    case 'installed':
      return { label: isZh ? '已安装' : 'Installed', tone: 'is-muted' }
    case 'needs-login':
      return { label: isZh ? '需登录' : 'Needs login', tone: 'is-warning' }
    case 'not-installed':
      return { label: isZh ? '未安装' : 'Not installed', tone: 'is-muted' }
    case 'local':
      return { label: isZh ? '无需远程' : 'Local', tone: 'is-muted' }
  }
}

function cliBinaryForCheck(checkId: string): string {
  if (checkId.startsWith('gh:')) return 'gh'
  if (checkId.startsWith('glab:')) return 'glab'
  if (checkId.startsWith('tea:')) return 'tea'
  return 'cli'
}

function fixButtonLabel(item: OnboardingCoreCheckItem, isZh: boolean): string {
  const bin = cliBinaryForCheck(item.id)
  if (item.fixKind === 'cli-login') return isZh ? `去登录 ${bin}` : `Log in ${bin}`
  if (item.fixKind === 'cli-install') return isZh ? `安装 ${bin}` : `Install ${bin}`
  if (item.fixKind === 'remote-fix') return isZh ? '修复远端' : 'Fix remote'
  return isZh ? '重新检测' : 'Re-check'
}

function buildCoreCheckFixPrompt(
  item: OnboardingCoreCheckItem,
  backendId: string | null,
  cwd: string,
  isZh: boolean,
): string {
  const bin = cliBinaryForCheck(item.id)
  if (item.fixKind === 'cli-login') {
    const cmd = bin === 'gh' ? 'gh auth login' : bin === 'glab' ? 'glab auth login' : 'tea login add'
    return isZh
      ? `请协助完成当前工作区的 ${bin} 登录认证（可执行 \`${cmd}\`），完成后告诉我以便重新检测环境检查。工作区：\`${cwd}\``
      : `Please help authenticate \`${bin}\` (e.g. \`${cmd}\`) for workspace \`${cwd}\`, then let me know so I can re-run checks.`
  }
  if (item.fixKind === 'cli-install') {
    return isZh
      ? `请协助在当前环境安装 \`${bin}\` 命令行工具，完成后告诉我以便重新检测。工作区：\`${cwd}\``
      : `Please help install the \`${bin}\` CLI in this environment for workspace \`${cwd}\`, then let me know so I can re-run checks.`
  }
  return isZh
    ? `请协助修复工作区 \`${cwd}\`（后端：${backendId ?? 'unknown'}）的核心检查未通过项：${item.title} (${item.id})。${item.detail ? `详情：${item.detail}` : ''}`
    : `Please help fix the failing core check for workspace \`${cwd}\` (backend: ${backendId ?? 'unknown'}): ${item.title} (${item.id}).${item.detail ? ` Detail: ${item.detail}` : ''}`
}

function failureText(err: unknown): string {
  if (err && typeof err === 'object') {
    const msg = (err as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return String(err)
}

function useSharedSkillLangPref(store: WebClientStore | undefined): SkillLang | null {
  const subscribe = React.useCallback(
    (onChange: () => void): (() => void) => (store ? store.subscribe(onChange) : () => {}),
    [store],
  )
  const getSnapshot = React.useCallback(
    (): SkillLang | null => (store ? parseSkillLangPref(store.getState().view.prefsEntries[PREF_KEY_SKILL_LANG]) : null),
    [store],
  )
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function OnboardingCard({
  state,
  loading,
  error,
  activeCwd,
  locale,
  tr,
  renderPrompt,
  rpc,
  api,
  host,
  sync,
  store,
  flashToast,
  onPushToast,
  deliverPrompt,
  onRefresh,
  onDismiss,
  onAcceptConflict,
  onSkillsInstalled,
}: OnboardingCardProps) {
  const isZh = locale !== 'en'

  const storeSkillLang = useSharedSkillLangPref(store)
  const [fetchedSkillLang, setFetchedSkillLang] = React.useState<SkillLang | null>(null)
  const [optsOpen, setOptsOpen] = React.useState(false)
  const [conflictOpen, setConflictOpen] = React.useState(false)
  const [targetsData, setTargetsData] = React.useState<SkillsTargetsData | null>(null)
  const [targetId, setTargetId] = React.useState<SkillTargetId | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [pickedBackend, setPickedBackend] = React.useState<string | null>(null)
  const [backendGridOpen, setBackendGridOpen] = React.useState(false)
  const [initDispatched, setInitDispatched] = React.useState(false)
  const [initDispatchedAt, setInitDispatchedAt] = React.useState<number | null>(null)
  const [actionError, setActionError] = React.useState<string | null>(null)
  const conflictToggleRef = React.useRef<HTMLButtonElement | null>(null)
  const lastStage3RefreshRef = React.useRef<number>(0)
  const onRefreshRef = React.useRef(onRefresh)
  onRefreshRef.current = onRefresh

  // Reset transient card state when switching workspace
  React.useEffect(() => {
    setOptsOpen(false)
    setConflictOpen(false)
    setPickedBackend(null)
    setBackendGridOpen(false)
    setInitDispatched(false)
    setInitDispatchedAt(null)
    setActionError(null)
  }, [activeCwd])

  const isActiveCard = Boolean(state && !state.dismissed && !state.allPassed && !state.probeError)
  const stageStatusById = React.useMemo(
    () => new Map((state?.stages ?? []).map((s) => [s.id, s.status])),
    [state?.stages],
  )
  const activeStep = React.useMemo(
    () => ONBOARDING_STEPS.find((step) => stageStatusById.get(step.id) !== 'passed') ?? ONBOARDING_STEPS[0],
    [stageStatusById],
  )
  const activeStageId: OnboardingStageId = activeStep.id

  // Load skill targets & shared PREF_KEY_SKILL_LANG lazily when in Stage 1
  const isStage1 = isActiveCard && activeStageId === 'skills:installed'
  React.useEffect(() => {
    if (!isStage1 || !activeCwd) return
    let cancelled = false
    rpc.invoke('deck.skills.targets', { cwd: activeCwd }).then(
      (data) => {
        if (cancelled || !data) return
        setTargetsData(data)
        setTargetId((prev) => {
          if (prev && data.targets.some((t) => t.id === prev)) return prev
          return data.defaultTargetId ?? data.targets[0]?.id ?? null
        })
      },
      () => {},
    )
    if (!store) {
      void api.call('deck.prefs.get', undefined, { workspaceScoped: false, domain: 'onb-prefs-get' }).then((res) => {
        if (cancelled || !res.ok) return
        const parsed = parseSkillLangPref(res.data.prefs[PREF_KEY_SKILL_LANG])
        setFetchedSkillLang(parsed)
      }, () => {})
    }
    return () => {
      cancelled = true
    }
  }, [activeCwd, api, isStage1, rpc, store])

  // FS-17 层 3（面板可见态低频退避探针）：Stage 4 initDispatched 后前 60s 每 3s、后每 10s、满 10min 硬停
  const shouldBackoffProbe = isActiveCard && activeStageId === 'tracker:initialized' && initDispatched && initDispatchedAt !== null
  React.useEffect(() => {
    if (!shouldBackoffProbe || initDispatchedAt === null) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const scheduleNext = (): void => {
      if (cancelled) return
      const elapsed = Date.now() - initDispatchedAt
      if (elapsed >= INIT_HARD_STOP_MS) return
      const delay = elapsed < INIT_FAST_WINDOW_MS ? INIT_FAST_PROBE_MS : INIT_SLOW_PROBE_MS
      timer = globalThis.setTimeout(() => {
        timer = null
        if (cancelled) return
        const isHidden = typeof document !== 'undefined' && document.hidden === true
        if (!isHidden) {
          void onRefreshRef.current(false).finally(() => {
            if (!cancelled) scheduleNext()
          })
        } else {
          scheduleNext()
        }
      }, delay)
    }

    scheduleNext()
    return () => {
      cancelled = true
      if (timer !== null) globalThis.clearTimeout(timer)
    }
  }, [initDispatchedAt, shouldBackoffProbe])

  // FS-17 层 3（焦点恢复）：Stage 3 / Stage 4 下监听 visibilitychange & window.focus（300ms 防抖，Stage 3 CLI 检查间隔 ≥3s）
  const shouldWatchFocus = isActiveCard && (activeStageId === 'checks:coreReady' || activeStageId === 'tracker:initialized')
  React.useEffect(() => {
    if (!shouldWatchFocus || typeof window === 'undefined' || typeof document === 'undefined') return
    let debounceTimer: ReturnType<typeof setTimeout> | null = null

    const triggerRefresh = (): void => {
      if (document.hidden) return
      if (debounceTimer !== null) globalThis.clearTimeout(debounceTimer)
      debounceTimer = globalThis.setTimeout(() => {
        debounceTimer = null
        if (document.hidden) return
        if (activeStageId === 'checks:coreReady') {
          const now = Date.now()
          if (now - lastStage3RefreshRef.current < STAGE3_CLI_THROTTLE_MS) return
          lastStage3RefreshRef.current = now
          void onRefreshRef.current(true)
        } else {
          void onRefreshRef.current(false)
        }
      }, FOCUS_DEBOUNCE_MS)
    }

    const onVisChange = (): void => {
      if (!document.hidden) triggerRefresh()
    }

    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('focus', triggerRefresh)
    return () => {
      if (debounceTimer !== null) globalThis.clearTimeout(debounceTimer)
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('focus', triggerRefresh)
    }
  }, [activeStageId, shouldWatchFocus])

  // 1. Neutral probing state (never falsely reports missing skills / uninitialized workspace)
  if (loading && !state) {
    return (
      <section
        className="ms-onboarding is-neutral"
        role="status"
        aria-live="polite"
        data-testid="onboarding-probing"
      >
        <div className="ms-onb-neutral-row">
          <span className="ms-onb-neutral-text">
            {isZh ? '正在检测工作区环境…' : 'Checking workspace environment…'}
          </span>
        </div>
      </section>
    )
  }

  // 2. Neutral probe error state
  const probeErrText = error || state?.probeError || null
  if (probeErrText && (!state || state.probeError)) {
    return (
      <section
        className="ms-onboarding is-neutral"
        role="status"
        aria-live="polite"
        data-testid="onboarding-probe-error"
      >
        <div className="ms-onb-neutral-row">
          <span className="ms-onb-neutral-text">
            {isZh ? '环境探测暂不可读' : 'Environment probe unavailable'}
          </span>
          <button
            type="button"
            className="ms-btn ms-onb-sm"
            data-testid="onb-retry-probe-btn"
            disabled={loading}
            onClick={() => void onRefresh(true)}
          >
            {isZh ? '重新检测' : 'Re-check'}
          </button>
        </div>
      </section>
    )
  }

  // 3. Graduated or dismissed → unmount completely (0px), ZERO postInstall blocking page (FS-16)
  if (!state || state.dismissed || state.allPassed) {
    return null
  }

  const activeOrder = onboardingStageOrder(activeStageId)
  const selectedTarget = targetsData?.targets.find((t) => t.id === targetId) ?? targetsData?.targets[0] ?? null
  const effectiveLang: SkillLang = storeSkillLang ?? fetchedSkillLang ?? state.skills.installedLang ?? 'en'
  const isHermesUnconfigured =
    state.skills.strategy === 'manual-config' && state.skills.hermesConfigState !== 'configured'

  const pushToastWithActions = (message: string, tone: DeckToastTone, actions?: readonly DeckToastAction[]): void => {
    if (onPushToast) {
      onPushToast({ tone, message, ...(actions && actions.length > 0 ? { actions } : {}) })
      return
    }
    flashToast(message, tone, actions)
  }

  const handleLaunchNewSession = async (): Promise<void> => {
    try {
      await rpc.invoke('deck.deliver.send', {
        text: '',
        emptySession: true,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      flashToast(isZh ? '已新开智能体会话并切焦' : 'Started a new agent session', 'success')
    } catch (err) {
      flashToast(failureText(err), 'danger')
    }
  }

  // ---- Stage 1 shared SkillLang handler (FS-18: PREF_KEY_SKILL_LANG, zero isolated useState) ----
  const handleSelectSkillLang = async (nextLang: SkillLang): Promise<void> => {
    if (nextLang === effectiveLang || busy) return
    setFetchedSkillLang(nextLang)
    if (typeof sync.updatePref === 'function') {
      await sync.updatePref(PREF_KEY_SKILL_LANG, nextLang)
    } else {
      if (store) {
        store.applyPrefsEntries({ ...store.getState().view.prefsEntries, [PREF_KEY_SKILL_LANG]: nextLang })
      }
      await api.call('deck.prefs.set', { key: PREF_KEY_SKILL_LANG, value: nextLang }, { workspaceScoped: false, domain: 'prefs-set' })
    }
    onSkillsInstalled?.()
    await onRefresh(false)
  }

  // ---- Stage 1 install handler (FS-16: NO postInstall blocking page; Toast + auto-advance) ----
  const handleInstallAll = async (): Promise<void> => {
    if (busy) return
    const toInstall = [...state.skills.missingNames, ...state.skills.outdatedNames]
    if (toInstall.length === 0) {
      if (state.skills.conflictItems.length > 0) {
        setConflictOpen(true)
      }
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      let resolvedTargetId: SkillTargetId = selectedTarget?.id ?? 'global-shared'
      if (!selectedTarget) {
        const fetched = await rpc.invoke('deck.skills.targets', activeCwd ? { cwd: activeCwd } : {}).catch(() => null)
        if (fetched?.defaultTargetId) resolvedTargetId = fetched.defaultTargetId
      }
      const res = await rpc.invoke(
        'deck.skills.install',
        {
          skills: toInstall,
          targetId: resolvedTargetId,
          ...(activeCwd ? { cwd: activeCwd } : {}),
          lang: effectiveLang,
          overwrite: false,
          updateOutdated: true,
        },
        { timeoutMs: INSTALL_TIMEOUT_MS },
      )
      const written = res.copiedSkills.length + res.updatedSkills.length + res.overwrittenSkills.length
      const hasFailed = res.failed.length > 0
      const hasConflicts = res.conflictSkills.length > 0
      const hasBlocked = res.symlinkBlockedSkills.length > 0

      if (hasFailed) {
        setActionError(
          isZh
            ? `部分技能安装失败（${res.failed.length} 项）：${res.failed[0]?.reason ?? ''}`
            : `Some skills failed to install (${res.failed.length}): ${res.failed[0]?.reason ?? ''}`,
        )
      }
      if (hasConflicts) {
        setConflictOpen(true)
      }
      if (written > 0 && !hasFailed) {
        const toastMsg = isZh
          ? `已安装 ${res.copiedSkills.length} 个技能${res.updatedSkills.length > 0 ? `（更新 ${res.updatedSkills.length} 个）` : ''}`
          : `Installed ${res.copiedSkills.length} skills${res.updatedSkills.length > 0 ? ` (${res.updatedSkills.length} updated)` : ''}`
        const newSessionAction: DeckToastAction = {
          id: 'onb-new-session',
          label: isZh ? '新开智能体会话' : 'New agent session',
          testId: 'onb-toast-new-session-btn',
          onClick: () => { void handleLaunchNewSession() },
        }
        pushToastWithActions(toastMsg, hasConflicts || hasBlocked ? 'warning' : 'success', [newSessionAction])
        onSkillsInstalled?.()
      }
      await onRefresh(false)
    } catch (err) {
      setActionError(failureText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleOverwriteConflicts = async (): Promise<void> => {
    if (busy || state.skills.conflictItems.length === 0) return
    setBusy(true)
    setActionError(null)
    try {
      const resolvedTargetId: SkillTargetId = selectedTarget?.id ?? 'global-shared'
      const names = state.skills.conflictItems.map((c) => c.name)
      const res = await rpc.invoke(
        'deck.skills.install',
        {
          skills: names,
          targetId: resolvedTargetId,
          ...(activeCwd ? { cwd: activeCwd } : {}),
          lang: effectiveLang,
          overwrite: true,
          updateOutdated: true,
        },
        { timeoutMs: INSTALL_TIMEOUT_MS },
      )
      setConflictOpen(false)
      if (res.failed.length === 0) {
        pushToastWithActions(
          isZh ? `已覆盖 ${res.overwrittenSkills.length} 个本地技能` : `Overwrote ${res.overwrittenSkills.length} local skills`,
          'success',
          [{
            id: 'onb-new-session',
            label: isZh ? '新开智能体会话' : 'New agent session',
            testId: 'onb-toast-new-session-btn',
            onClick: () => { void handleLaunchNewSession() },
          }],
        )
      } else {
        setActionError(res.failed[0]?.reason || (isZh ? '覆盖冲突失败' : 'Failed to overwrite conflicts'))
      }
      onSkillsInstalled?.()
      await onRefresh(false)
    } catch (err) {
      setActionError(failureText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCopyHermesSnippet = async (): Promise<void> => {
    let copied = false
    if (host.copyText) {
      copied = await host.copyText(HERMES_CONFIG_SNIPPET)
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(HERMES_CONFIG_SNIPPET)
        copied = true
      } catch {
        copied = false
      }
    }
    flashToast(
      copied
        ? (isZh ? '已复制 Hermes 配置片段' : 'Copied Hermes config snippet')
        : (isZh ? '复制失败，请手动复制 external_dirs 片段' : 'Copy failed — please copy external_dirs snippet manually'),
      copied ? 'success' : 'warning',
    )
  }

  // ---- Stage 2 / Stage 3 backend confirm handler (explicit click ONLY — never auto-writes workspace.yaml) ----
  const handleConfirmBackend = async (targetBackendId: string | null): Promise<void> => {
    if (busy || !targetBackendId || !activeCwd) return
    setBusy(true)
    setActionError(null)
    try {
      const res = await api.call(
        'deck.workspace.selectBackend',
        { cwd: activeCwd, backendId: targetBackendId },
        { workspaceScoped: true, domain: 'onboarding-select-backend', abortPreviousInDomain: true },
      )
      if (!res.ok) {
        setActionError(res.error.message)
        return
      }
      setBackendGridOpen(false)
      flashToast(
        isZh
          ? `已选择后端：${backendLabel(targetBackendId, true)}`
          : `Selected backend: ${backendLabel(targetBackendId, false)}`,
        'success',
      )
      await sync.refreshCurrent(true).catch(() => {})
      await onRefresh(false)
    } finally {
      setBusy(false)
    }
  }

  // ---- Stage 3 handler (pre-init core checks) ----
  const handleCoreCheckFix = async (item: OnboardingCoreCheckItem): Promise<void> => {
    if (busy) return
    if (item.fixKind === 'recheck') {
      await onRefresh(true)
      return
    }
    const prompt = buildCoreCheckFixPrompt(item, state.backend.selectedBackendId, activeCwd, isZh)
    await deliverPrompt(prompt, {
      cwd: activeCwd,
      label: item.title,
      actionKey: `onboarding:fix:${item.id}`,
    })
  }

  // ---- Stage 4 handler (final init step — Quick Dispatch setupRun / switchAlign, NEVER writes AGENTS.md) ----
  const handleDispatchInit = async (): Promise<void> => {
    if (busy || !activeCwd) return
    setBusy(true)
    setActionError(null)
    try {
      const backend = state.backend.selectedBackendId ?? 'default'
      const setupKey = backend === 'markdown' || backend === 'github' || backend === 'gitlab' || backend === 'gitea'
        ? backend
        : 'default'
      const vars = {
        trackerLine: tr(`setup.${setupKey}.trackerLine`),
        trackerChoice: tr(`setup.${setupKey}.trackerChoice`),
        backendNote: tr(`setup.${setupKey}.backendNote`),
        labelReqs: tr(`setup.${setupKey}.labelReqs`),
        contextLayout: '',
      }
      const promptText = state.tracker.partial
        ? renderPrompt('switchAlign', {
            ...vars,
            from: backendLabel(backend, isZh),
            to: backendLabel(backend, isZh),
          })
        : renderPrompt('setupRun', vars)

      const fallbackText = '/setup-matt-pocock-skills'
      const outcome = await deliverPrompt(promptText.trim() || fallbackText, {
        cwd: activeCwd,
        label: isZh ? '初始化工作区' : 'Initialize workspace',
        actionKey: 'onboarding:init',
      })
      if (outcome.ok) {
        setInitDispatched(true)
        setInitDispatchedAt(Date.now())
      }
    } finally {
      setBusy(false)
    }
  }

  // Build concise Stage 1 summary
  const skillSummaryParts: string[] = []
  if (state.skills.missingCount > 0) {
    skillSummaryParts.push(isZh ? `缺少 ${state.skills.missingCount} 个` : `${state.skills.missingCount} missing`)
  }
  if (state.skills.outdatedCount > 0) {
    skillSummaryParts.push(isZh ? `有 ${state.skills.outdatedCount} 个可更新` : `${state.skills.outdatedCount} outdated`)
  }
  if (state.skills.conflictCount > 0) {
    skillSummaryParts.push(isZh ? `${state.skills.conflictCount} 个本地修改` : `${state.skills.conflictCount} modified`)
  }
  if (state.skills.symlinkBlockedCount > 0) {
    skillSummaryParts.push(isZh ? `${state.skills.symlinkBlockedCount} 个符号链接已跳过` : `${state.skills.symlinkBlockedCount} symlink-blocked`)
  }
  const skillSummary = skillSummaryParts.length > 0
    ? skillSummaryParts.join(' · ')
    : isHermesUnconfigured
      ? (isZh ? 'Hermes 需手动配置 external_dirs 指向共享目录' : 'Hermes needs manual external_dirs config')
      : (isZh ? `内置 ${state.skills.total} 个技能 (${state.skills.bundledVersion})` : `${state.skills.total} bundled skills (${state.skills.bundledVersion})`)

  const actionableSkillCount = state.skills.missingCount + state.skills.outdatedCount
  const primarySkillBtnLabel = actionableSkillCount > 0
    ? (state.skills.missingCount > 0
        ? (isZh ? `一键安装 ${actionableSkillCount} 个技能` : `Install ${actionableSkillCount} skills`)
        : (isZh ? `一键更新 ${state.skills.outdatedCount} 个技能` : `Update ${state.skills.outdatedCount} skills`))
    : (isZh ? '查看本地修改' : 'Review modified')

  // Stage 2 recommendation bar state
  const recommendedBackendId = state.backend.recommendedBackendId ?? null
  const recommendedCand = recommendedBackendId
    ? (state.backend.candidates.find((c) => c.id === recommendedBackendId) ?? null)
    : null
  const showRecommendedBar = Boolean(recommendedBackendId && !backendGridOpen)
  const effectivePickedBackend = pickedBackend ?? recommendedBackendId
  const isRemoteSelected = Boolean(
    state.backend.selectedBackendId && state.backend.selectedBackendId !== 'markdown',
  )

  return (
    <section
      className="ms-onboarding"
      aria-label={isZh ? '新手引导' : 'Onboarding Guide'}
      data-testid="onboarding-card"
      data-stage={String(activeOrder)}
      data-stage-id={activeStageId}
    >
      <div className="ms-onb-head">
        <h2 className="ms-onb-title" data-testid="onb-title">
          {isZh
            ? `新手引导 · 第 ${activeOrder}/${ONBOARDING_STEPS.length} 步 · ${stageShortTitle(activeStageId, true)}`
            : `Guide · Step ${activeOrder}/${ONBOARDING_STEPS.length} · ${stageShortTitle(activeStageId, false)}`}
        </h2>
        <button
          type="button"
          className="ms-btn is-ghost ms-onb-sm"
          data-testid="onb-dismiss-btn"
          disabled={busy}
          onClick={() => void onDismiss()}
        >
          {isZh ? '稍后引导' : 'Later'}
        </button>
      </div>

      <div
        className="ms-onb-progress"
        role="progressbar"
        aria-label={isZh ? '引导阶段进度' : 'Onboarding progress'}
        aria-valuemin={0}
        aria-valuemax={ONBOARDING_STEPS.length}
        aria-valuenow={state.passedCount}
      >
        {ONBOARDING_STEPS.map((step) => {
          const st = stageStatusById.get(step.id) ?? 'pending'
          const cls = st === 'passed' ? 'is-done' : step.id === activeStageId ? 'is-current' : ''
          return (
            <span
              key={step.id}
              className={`ms-onb-seg ${cls}`}
              data-testid={`onb-seg-${step.order}`}
              data-stage-id={step.id}
              data-status={st}
            />
          )
        })}
      </div>

      {actionError && (
        <div className="ms-onb-err" role="alert" data-testid="onb-action-error">
          {actionError}
        </div>
      )}

      {/* Stage 1: skills:installed */}
      {activeStageId === 'skills:installed' && (
        <div className="ms-onb-body" data-testid="onb-stage-1">
          <div className="ms-onb-meta-row">
            <span className="ms-onb-desc" data-testid="onb-skills-summary">{skillSummary}</span>
            <button
              type="button"
              className="ms-btn is-ghost ms-onb-sm"
              data-testid="onb-skills-opts-toggle"
              aria-expanded={optsOpen}
              onClick={() => setOptsOpen((prev) => !prev)}
            >
              {isZh ? '位置与语言' : 'Target & lang'}
              <Icon name={optsOpen ? 'chevron-up' : 'chevron-down'} size={12} className="ms-onb-caret" />
            </button>
          </div>

          {optsOpen && (
            <div className="ms-onb-opts" data-testid="onb-skills-opts">
              <select
                className="ms-onb-select"
                aria-label={isZh ? '技能安装位置' : 'Skill install target'}
                data-testid="onb-target-select"
                value={selectedTarget?.id ?? 'global-shared'}
                onChange={(e) => setTargetId(e.target.value as SkillTargetId)}
              >
                {(targetsData?.targets ?? [
                  { id: 'global-shared', label: isZh ? '共享目录 + 同步已安装 Agent' : 'Shared root + sync installed agents' },
                  { id: 'workspace-agents', label: '<cwd>/.agents/skills' },
                  { id: 'workspace-claude', label: '<cwd>/.claude/skills' },
                ]).map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
              <div className="ms-onb-lang-seg" role="group" aria-label={isZh ? '技能语言' : 'Skill language'}>
                <button
                  type="button"
                  className={`ms-onb-lang-btn ${effectiveLang === 'zh' ? 'is-active' : ''}`}
                  data-testid="onb-skill-lang-zh"
                  aria-pressed={effectiveLang === 'zh'}
                  onClick={() => void handleSelectSkillLang('zh')}
                >
                  中文
                </button>
                <button
                  type="button"
                  className={`ms-onb-lang-btn ${effectiveLang === 'en' ? 'is-active' : ''}`}
                  data-testid="onb-skill-lang-en"
                  aria-pressed={effectiveLang === 'en'}
                  onClick={() => void handleSelectSkillLang('en')}
                >
                  EN
                </button>
              </div>
            </div>
          )}

          {/* FS-18：Hermes 未配置紧凑指引条（复制片段 / 重新检测 /「已自行配置」逃生钮） */}
          {isHermesUnconfigured && (
            <div
              className="ms-onb-hermes-guide"
              role="status"
              data-testid="onb-hermes-guide"
              data-hermes-config-state={state.skills.hermesConfigState ?? 'not-configured'}
            >
              <div className="ms-onb-desc">
                {isZh
                  ? 'Hermes 需在 ~/.hermes/config.yaml 配置 external_dirs 指向 ~/.agents/skills。'
                  : 'Add ~/.agents/skills to skills.external_dirs in ~/.hermes/config.yaml.'}
              </div>
              <div className="ms-onb-actions">
                <button
                  type="button"
                  className="ms-btn is-outline ms-onb-sm"
                  data-testid="onb-hermes-copy-btn"
                  onClick={() => void handleCopyHermesSnippet()}
                >
                  {isZh ? '复制片段' : 'Copy snippet'}
                </button>
                <button
                  type="button"
                  className="ms-btn is-ghost ms-onb-sm"
                  data-testid="onb-hermes-recheck-btn"
                  disabled={busy || loading}
                  onClick={() => void onRefresh(true)}
                >
                  {isZh ? '重新检测' : 'Re-check'}
                </button>
                <button
                  type="button"
                  className="ms-btn is-ghost ms-onb-sm"
                  data-testid="onb-hermes-escape-btn"
                  disabled={busy}
                  onClick={() => onAcceptConflict([HERMES_MANUAL_CONFIG_ACCEPT_TOKEN])}
                >
                  {isZh ? '已自行配置' : 'Already configured'}
                </button>
              </div>
            </div>
          )}

          {(actionableSkillCount > 0 || state.skills.conflictCount > 0 || state.skills.symlinkBlockedCount > 0) && (
            <div className="ms-onb-actions">
              {(actionableSkillCount > 0 || state.skills.conflictCount > 0) && (
                <button
                  type="button"
                  className="ms-btn is-primary ms-onb-sm"
                  data-testid="onb-install-all-btn"
                  disabled={busy}
                  onClick={() => void handleInstallAll()}
                >
                  {busy ? (isZh ? '安装中…' : 'Installing…') : primarySkillBtnLabel}
                </button>
              )}
              {state.skills.conflictCount > 0 && (
                <button
                  ref={conflictToggleRef}
                  type="button"
                  className="ms-btn ms-onb-sm"
                  data-testid="onb-toggle-conflict-btn"
                  onClick={() => setConflictOpen((prev) => !prev)}
                >
                  {isZh
                    ? (conflictOpen ? '收起冲突' : `查看 ${state.skills.conflictCount} 项冲突`)
                    : (conflictOpen ? 'Hide conflicts' : `Conflicts (${state.skills.conflictCount})`)}
                </button>
              )}
              {state.skills.symlinkBlockedCount > 0 && selectedTarget?.path && (
                <button
                  type="button"
                  className="ms-btn ms-onb-sm"
                  data-testid="onb-copy-dir-btn"
                  onClick={() => {
                    void host.copyText?.(selectedTarget.path)
                    flashToast(isZh ? '已复制技能目录路径' : 'Copied skills directory path', 'success')
                  }}
                >
                  {isZh ? '复制目录路径' : 'Copy dir path'}
                </button>
              )}
            </div>
          )}

          {conflictOpen && state.skills.conflictItems.length > 0 && (
            <div
              className="orca-confirm-strip ms-onb-conflict"
              role="alertdialog"
              aria-label={isZh ? '本地技能冲突确认' : 'Local skill conflict confirmation'}
              data-testid="onb-conflict-dialog"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !busy) {
                  e.preventDefault()
                  e.stopPropagation()
                  setConflictOpen(false)
                  conflictToggleRef.current?.focus()
                }
              }}
            >
              <div className="ms-onb-desc">
                {isZh
                  ? `检测到 ${state.skills.conflictItems.length} 个本地修改技能（覆盖不可撤销）：`
                  : `${state.skills.conflictItems.length} locally modified skills (overwrite cannot be undone):`}
              </div>
              <ul className="ms-onb-diff-list">
                {state.skills.conflictItems.slice(0, 5).map((item) => (
                  <li key={item.name}>
                    {item.name}
                    {item.diffFiles.length > 0 ? ` (${item.diffFiles.slice(0, 2).join(', ')})` : ''}
                  </li>
                ))}
              </ul>
              <div className="ms-onb-actions">
                <button
                  type="button"
                  className="ms-btn ms-onb-sm"
                  data-testid="onb-keep-local-btn"
                  onClick={() => {
                    setConflictOpen(false)
                    onAcceptConflict(state.skills.conflictItems.map((c) => c.name))
                  }}
                >
                  {isZh ? '保留本地' : 'Keep local'}
                </button>
                <button
                  type="button"
                  className="ms-btn is-primary ms-onb-sm"
                  data-testid="onb-overwrite-btn"
                  disabled={busy}
                  onClick={() => void handleOverwriteConflicts()}
                >
                  {isZh ? `确认覆盖 (${state.skills.conflictItems.length})` : `Overwrite (${state.skills.conflictItems.length})`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stage 2: selection:backendSelected (FS-16: 命中推荐默认呈双行紧凑条 ≤88px，点「更换后端」展开 2×2 网格) */}
      {activeStageId === 'selection:backendSelected' && (
        <div className="ms-onb-body" data-testid="onb-stage-2">
          {showRecommendedBar && recommendedBackendId ? (
            <div className="ms-onb-rec-bar" data-testid="onb-backend-recommended" data-recommended-id={recommendedBackendId}>
              <div className="ms-onb-rec-info">
                <span className="ms-onb-rec-label">
                  {isZh
                    ? `推荐后端：${backendLabel(recommendedBackendId, true)}`
                    : `Recommended: ${backendLabel(recommendedBackendId, false)}`}
                  {state.backend.remoteHostHint ? ` (${state.backend.remoteHostHint})` : ''}
                </span>
                {recommendedCand && (
                  <span
                    className={`ms-onb-badge ${cliBadgeInfo(recommendedCand.cliStatus, isZh).tone}`}
                    data-testid={`onb-rec-badge-${recommendedBackendId}`}
                  >
                    {cliBadgeInfo(recommendedCand.cliStatus, isZh).label}
                  </span>
                )}
              </div>
              <div className="ms-onb-actions">
                <button
                  type="button"
                  className="ms-btn is-primary ms-onb-sm"
                  data-testid="onb-confirm-recommended-btn"
                  disabled={busy}
                  onClick={() => void handleConfirmBackend(recommendedBackendId)}
                >
                  {busy
                    ? (isZh ? '确认中…' : 'Confirming…')
                    : (isZh
                        ? `使用 ${backendLabel(recommendedBackendId, true)}`
                        : `Use ${backendLabel(recommendedBackendId, false)}`)}
                </button>
                <button
                  type="button"
                  className="ms-btn is-ghost ms-onb-sm"
                  data-testid="onb-change-backend-btn"
                  disabled={busy}
                  onClick={() => {
                    setPickedBackend(recommendedBackendId)
                    setBackendGridOpen(true)
                  }}
                >
                  {isZh ? '更换后端' : 'Change backend'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div
                className="ms-backend-grid"
                role="radiogroup"
                aria-label={isZh ? '选择工单后端' : 'Select issue backend'}
                onKeyDown={(e) => {
                  if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
                  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
                  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
                  if (idx < 0 || buttons.length === 0) return
                  e.preventDefault()
                  const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
                  const nextIdx = (idx + delta + buttons.length) % buttons.length
                  const nextCand = state.backend.candidates[nextIdx]
                  if (nextCand) {
                    setPickedBackend(nextCand.id)
                    buttons[nextIdx]?.focus()
                  }
                }}
              >
                {state.backend.candidates.map((cand) => {
                  const badge = cliBadgeInfo(cand.cliStatus, isZh)
                  const selected = effectivePickedBackend === cand.id
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`ms-backend-card ${selected ? 'is-selected' : ''}`}
                      data-testid={`onb-backend-${cand.id}`}
                      title={cand.id === 'markdown'
                        ? (isZh ? '工单存于 .scratch/<feature>/，无需远程账号' : 'Tickets live in .scratch/<feature>/, no remote account needed')
                        : undefined}
                      onClick={() => setPickedBackend(cand.id)}
                    >
                      <span className="ms-backend-name">{backendLabel(cand.id, isZh)}</span>
                      <span className={`ms-onb-badge ${badge.tone}`}>{badge.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="ms-onb-meta-row">
                <span className="ms-onb-hint">
                  {isZh ? '点击确认后写入 workspace.yaml' : 'Writes workspace.yaml on confirm'}
                </span>
                <button
                  type="button"
                  className="ms-btn is-primary ms-onb-sm"
                  data-testid="onb-confirm-backend-btn"
                  disabled={!effectivePickedBackend || busy}
                  onClick={() => void handleConfirmBackend(effectivePickedBackend)}
                >
                  {effectivePickedBackend
                    ? (isZh ? `使用 ${backendLabel(effectivePickedBackend, true)}` : `Use ${backendLabel(effectivePickedBackend, false)}`)
                    : (isZh ? '请选择后端' : 'Pick backend')}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Stage 3: checks:coreReady (FS-16: 新前置核心自检，展示 ≤3 条失败项 + 精准修复钮 + 远端轻入口「改用本地 Markdown」) */}
      {activeStageId === 'checks:coreReady' && (
        <div className="ms-onb-body" data-testid="onb-stage-3">
          <div className="ms-onb-check-list">
            {state.checks.failingItems.slice(0, 3).map((item) => (
              <Callout
                key={item.id}
                tone="danger"
                className="ms-onb-check-row"
                testId={`onb-check-${item.id}`}
                title={<span className="ms-onb-check-title" title={item.detail || item.title}>{item.title}</span>}
                actions={(
                  <button
                    type="button"
                    className="ms-btn is-outline ms-onb-sm"
                    data-testid={`onb-check-fix-${item.id}`}
                    disabled={busy}
                    onClick={() => void handleCoreCheckFix(item)}
                  >
                    {fixButtonLabel(item, isZh)}
                  </button>
                )}
              />
            ))}
          </div>
          <div className="ms-onb-meta-row">
            <span className="ms-onb-hint">
              {isZh
                ? `仅展示 ${Math.min(3, state.checks.failingItems.length)} 项失败核心项`
                : `Showing ${Math.min(3, state.checks.failingItems.length)} failing core checks`}
            </span>
            <div className="ms-onb-actions">
              {isRemoteSelected && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-onb-sm"
                  data-testid="onb-switch-markdown-btn"
                  disabled={busy}
                  onClick={() => void handleConfirmBackend('markdown')}
                >
                  {isZh ? '改用本地 Markdown' : 'Use Local Markdown'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn ms-onb-sm"
                data-testid="onb-recheck-core-btn"
                disabled={busy || loading}
                onClick={() => void onRefresh(true)}
              >
                {isZh ? '重新检测' : 'Re-check'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stage 4: tracker:initialized (FS-16 / FS-17: 新末步初始化，派发后呈等待态 + 自动刷新毕业) */}
      {activeStageId === 'tracker:initialized' && (
        <div className="ms-onb-body" data-testid="onb-stage-4">
          {initDispatched ? (
            <div className="ms-onb-meta-row" data-testid="onb-init-waiting">
              <span className="ms-onb-desc">
                {isZh ? '等待生成 docs/agents/issue-tracker.md…' : 'Waiting for docs/agents/issue-tracker.md…'}
              </span>
              <button
                type="button"
                className="ms-btn is-ghost ms-onb-sm"
                data-testid="onb-recheck-init-btn"
                disabled={busy || loading}
                onClick={() => void onRefresh(true)}
              >
                {isZh ? '立即检测' : 'Check now'}
              </button>
            </div>
          ) : (
            <>
              <div className="ms-onb-desc" data-testid="onb-init-desc">
                {state.tracker.partial
                  ? (isZh ? '检测到部分配置，可一键补齐缺失文档（不覆盖已有修改）。' : 'Partial setup detected; fill missing docs without overwriting edits.')
                  : (isZh ? '派发 /setup-matt-pocock-skills 生成 docs/agents/issue-tracker.md。Deck 绝不写 AGENTS.md。' : 'Dispatch /setup-matt-pocock-skills to create docs/agents/issue-tracker.md. Deck never writes AGENTS.md.')}
              </div>
              <div className="ms-onb-actions">
                <button
                  type="button"
                  className="ms-btn is-primary ms-onb-sm"
                  data-testid="onb-init-btn"
                  disabled={busy}
                  onClick={() => void handleDispatchInit()}
                >
                  <Icon name="play" />
                  <span className="ms-onb-long-cta">
                    {state.tracker.partial
                      ? (isZh ? '补齐工作区配置' : 'Complete workspace config')
                      : (isZh ? '一键初始化工作区' : 'Initialize workspace')}
                  </span>
                  <span className="ms-onb-short-cta">
                    {state.tracker.partial
                      ? (isZh ? '补齐配置' : 'Complete')
                      : (isZh ? '一键初始化' : 'Init')}
                  </span>
                </button>
                <button
                  type="button"
                  className="ms-btn ms-onb-sm"
                  data-testid="onb-recheck-init-btn"
                  disabled={busy || loading}
                  onClick={() => void onRefresh(true)}
                >
                  <span className="ms-onb-long-cta">{isZh ? '我已完成，重新检测' : 'Done, re-check'}</span>
                  <span className="ms-onb-short-cta">{isZh ? '重新检测' : 'Re-check'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
