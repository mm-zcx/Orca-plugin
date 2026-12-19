/**
 * OnboardingCard.tsx —— v0.2 四阶段首次上手引导卡（spec §5.1–§5.3 / §7.5 #6 / §7.7）
 *
 * 严格遵循：
 *   1. 单一真相源 `ONBOARDING_STEPS`（packages/mattpocock-deck/src/shared/tracker/guide-steps.ts）；
 *   2. 仅在 `!dismissed && !allPassed` 时渲染在 Board / Map V2 顶部；全部通过后彻底卸载（0px）；
 *   3. 探测未就绪或出错时显示中性占位条，绝不误报「缺少技能」或「未初始化」；
 *   4. 紧凑单步展开（高度预算 ≤220px @ 320/380/460px）；绝不静默写 `workspace.yaml` 或 `AGENTS.md`；
 *   5. 不直接导入 `*.css`，保持 Node SSR 测试无样式依赖加载。
 */

import * as React from 'react'
import { Callout } from '../shared/Callout.js'
import { Icon } from '../shared/icons.js'
import type { DeckToastTone } from './ToastBar.js'

import type {
  OnboardingCoreCheckItem,
  OnboardingStageId,
  OnboardingStateData,
  SkillLang,
  SkillsInstallResult,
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
import type { LocaleCode } from '../state/shared-prefs.js'
import type { SyncController } from '../state/sync-controller.js'
import type { DeliverPromptOptions, PromptDeliveryOutcome } from './feature-props.js'
import type { RenderPromptFn, TranslateFn } from './i18n.js'

const INSTALL_TIMEOUT_MS = 60_000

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
  readonly flashToast: (message: string, tone?: DeckToastTone) => void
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
    case 'tracker:initialized':
      return isZh ? '初始化工作区' : 'Init Workspace'
    case 'checks:coreReady':
      return isZh ? '核心自检' : 'Core Checks'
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

function cliBadgeInfo(
  cliStatus: 'ready' | 'needs-login' | 'not-installed' | 'local',
  isZh: boolean,
): { label: string; tone: string } {
  switch (cliStatus) {
    case 'ready':
      return { label: isZh ? '已就绪' : 'Ready', tone: 'is-success' }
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
  return isZh ? '重启检查' : 'Re-check'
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
  flashToast,
  deliverPrompt,
  onRefresh,
  onDismiss,
  onAcceptConflict,
  onSkillsInstalled,
}: OnboardingCardProps) {
  const isZh = locale !== 'en'

  const [optsOpen, setOptsOpen] = React.useState(false)
  const [conflictOpen, setConflictOpen] = React.useState(false)
  const [targetsData, setTargetsData] = React.useState<SkillsTargetsData | null>(null)
  const [targetId, setTargetId] = React.useState<SkillTargetId | null>(null)
  const [skillLang, setSkillLang] = React.useState<SkillLang | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [postInstall, setPostInstall] = React.useState<SkillsInstallResult | null>(null)
  const [pickedBackend, setPickedBackend] = React.useState<string | null>(null)
  const [initDispatched, setInitDispatched] = React.useState(false)
  const [actionError, setActionError] = React.useState<string | null>(null)
  const conflictToggleRef = React.useRef<HTMLButtonElement | null>(null)

  // Reset transient card state when switching workspace
  React.useEffect(() => {
    setOptsOpen(false)
    setConflictOpen(false)
    setPostInstall(null)
    setPickedBackend(null)
    setInitDispatched(false)
    setActionError(null)
  }, [activeCwd])

  // Load skill targets lazily when in Stage 1 (or when options expanded)
  const isStage1 = Boolean(state && !state.dismissed && !state.allPassed && state.currentStage === 'skills:installed')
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
    return () => {
      cancelled = true
    }
  }, [activeCwd, isStage1, rpc])

  // Sync default skill lang from installedLang without coupling to UI locale
  React.useEffect(() => {
    if (state?.skills.installedLang && skillLang === null) {
      setSkillLang(state.skills.installedLang)
    }
  }, [skillLang, state?.skills.installedLang])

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

  // 3. Graduated or dismissed → unmount completely (0px), unless showing the §5.8 post-install callout
  if (!state || state.dismissed || (state.allPassed && !postInstall)) {
    return null
  }

  // Resolve active stage strictly from ONBOARDING_STEPS order (single source of truth)
  const stageStatusById = new Map(state.stages.map((s) => [s.id, s.status]))
  const activeStep = ONBOARDING_STEPS.find((step) => stageStatusById.get(step.id) !== 'passed')
    ?? ONBOARDING_STEPS[0]
  const activeStageId = activeStep.id
  const activeOrder = onboardingStageOrder(activeStageId)

  const selectedTarget = targetsData?.targets.find((t) => t.id === targetId) ?? targetsData?.targets[0] ?? null
  const effectiveLang: SkillLang = skillLang ?? state.skills.installedLang ?? 'en'

  // ---- Stage 1 handlers ----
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
      let resolvedTargetId: SkillTargetId = selectedTarget?.id ?? 'global-claude'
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
      if (written > 0) {
        setPostInstall(res)
        onSkillsInstalled?.()
        flashToast(
          isZh
            ? `已安装 ${res.copiedSkills.length} 个技能${res.updatedSkills.length > 0 ? `（更新 ${res.updatedSkills.length} 个）` : ''}`
            : `Installed ${res.copiedSkills.length} skills${res.updatedSkills.length > 0 ? ` (${res.updatedSkills.length} updated)` : ''}`,
        )
      } else {
        await onRefresh(false)
      }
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
      const resolvedTargetId: SkillTargetId = selectedTarget?.id ?? 'global-claude'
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
      setPostInstall(res)
      onSkillsInstalled?.()
      await onRefresh(false)
    } catch (err) {
      setActionError(failureText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleLaunchNewSession = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await rpc.invoke('deck.deliver.send', {
        text: '',
        emptySession: true,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      flashToast(isZh ? '已新开智能体会话并切焦' : 'Started a new agent session')
    } catch (err) {
      setActionError(failureText(err))
    } finally {
      setBusy(false)
    }
  }

  // ---- Stage 2 handler (explicit user click ONLY — never auto-writes workspace.yaml) ----
  const handleConfirmBackend = async (): Promise<void> => {
    if (busy || !pickedBackend || !activeCwd) return
    setBusy(true)
    setActionError(null)
    try {
      const res = await api.call(
        'deck.workspace.selectBackend',
        { cwd: activeCwd, backendId: pickedBackend },
        { workspaceScoped: true, domain: 'onboarding-select-backend', abortPreviousInDomain: true },
      )
      if (!res.ok) {
        setActionError(res.error.message)
        return
      }
      flashToast(
        isZh
          ? `已选择后端：${backendLabel(pickedBackend, true)}`
          : `Selected backend: ${backendLabel(pickedBackend, false)}`,
      )
      await sync.refreshCurrent(true).catch(() => {})
      await onRefresh(false)
    } finally {
      setBusy(false)
    }
  }

  // ---- Stage 3 handler (Quick Dispatch setupRun / switchAlign — Deck NEVER writes AGENTS.md) ----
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
      }
    } finally {
      setBusy(false)
    }
  }

  // ---- Stage 4 handler ----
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
    ? skillSummaryParts.join(isZh ? ' · ' : ' · ')
    : (isZh ? `内置 ${state.skills.total} 个技能 (${state.skills.bundledVersion})` : `${state.skills.total} bundled skills (${state.skills.bundledVersion})`)

  const actionableSkillCount = state.skills.missingCount + state.skills.outdatedCount
  const primarySkillBtnLabel = actionableSkillCount > 0
    ? (state.skills.missingCount > 0
        ? (isZh ? `一键安装 ${actionableSkillCount} 个技能` : `Install ${actionableSkillCount} skills`)
        : (isZh ? `一键更新 ${state.skills.outdatedCount} 个技能` : `Update ${state.skills.outdatedCount} skills`))
    : (isZh ? '查看本地修改' : 'Review modified')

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

      {/* §5.8 Post-install callout: stays visible until user clicks "继续下一步" */}
      {postInstall ? (
        <div className="ms-onb-callout-success" role="status" data-testid="onb-post-install">
          <div className="ms-onb-desc">
            {isZh
              ? `已安装 ${postInstall.copiedSkills.length} 个技能${postInstall.updatedSkills.length > 0 ? `（更新 ${postInstall.updatedSkills.length} 个）` : ''}。请新开对话或重启当前智能体会话以加载新技能。`
              : `Installed ${postInstall.copiedSkills.length} skills${postInstall.updatedSkills.length > 0 ? ` (${postInstall.updatedSkills.length} updated)` : ''}. Start a new session to load them.`}
          </div>
          <div className="ms-onb-actions">
            <button
              type="button"
              className="ms-btn is-primary ms-onb-sm"
              data-testid="onb-new-session-btn"
              disabled={busy}
              onClick={() => void handleLaunchNewSession()}
            >
              <Icon name="play" />
              {isZh ? '新开智能体会话' : 'New agent session'}
            </button>
            <button
              type="button"
              className="ms-btn ms-onb-sm"
              data-testid="onb-continue-btn"
              disabled={busy}
              onClick={() => {
                setPostInstall(null)
                void onRefresh(false)
              }}
            >
              {isZh ? '继续下一步' : 'Continue'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Stage 1: skills:installed */}
      {!postInstall && activeStageId === 'skills:installed' && (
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
                  value={selectedTarget?.id ?? 'global-claude'}
                  onChange={(e) => setTargetId(e.target.value as SkillTargetId)}
                >
                  {(targetsData?.targets ?? [
                    { id: 'global-claude', label: '~/.claude/skills' },
                    { id: 'global-agents', label: '~/.agents/skills' },
                    { id: 'workspace-claude', label: '<cwd>/.claude/skills' },
                    { id: 'workspace-agents', label: '<cwd>/.agents/skills' },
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
                    onClick={() => setSkillLang('zh')}
                  >
                    中文
                  </button>
                  <button
                    type="button"
                    className={`ms-onb-lang-btn ${effectiveLang === 'en' ? 'is-active' : ''}`}
                    data-testid="onb-skill-lang-en"
                    aria-pressed={effectiveLang === 'en'}
                    onClick={() => setSkillLang('en')}
                  >
                    EN
                  </button>
                </div>
              </div>
            )}

            <div className="ms-onb-actions">
              <button
                type="button"
                className="ms-btn is-primary ms-onb-sm"
                data-testid="onb-install-all-btn"
                disabled={busy}
                onClick={() => void handleInstallAll()}
              >
                {busy ? (isZh ? '安装中…' : 'Installing…') : primarySkillBtnLabel}
              </button>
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
                    flashToast(isZh ? '已复制技能目录路径' : 'Copied skills directory path')
                  }}
                >
                  {isZh ? '复制目录路径' : 'Copy dir path'}
                </button>
              )}
            </div>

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

      {/* Stage 2: selection:backendSelected (compact 2x2 grid) */}
      {!postInstall && activeStageId === 'selection:backendSelected' && (
        <div className="ms-onb-body" data-testid="onb-stage-2">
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
              const selected = pickedBackend === cand.id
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
              disabled={!pickedBackend || busy}
              onClick={() => void handleConfirmBackend()}
            >
              {pickedBackend
                ? (isZh ? `使用 ${backendLabel(pickedBackend, true)}` : `Use ${backendLabel(pickedBackend, false)}`)
                : (isZh ? '请选择后端' : 'Pick backend')}
            </button>
          </div>
        </div>
      )}

      {/* Stage 3: tracker:initialized */}
      {!postInstall && activeStageId === 'tracker:initialized' && (
        <div className="ms-onb-body" data-testid="onb-stage-3">
          <div className="ms-onb-desc" data-testid={initDispatched ? 'onb-init-waiting' : 'onb-init-desc'}>
            {initDispatched
              ? (isZh ? '等待生成 docs/agents/issue-tracker.md…' : 'Waiting for docs/agents/issue-tracker.md…')
              : state.tracker.partial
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
        </div>
      )}

      {/* Stage 4: checks:coreReady (only failing blocking checks, <= 3 rows) */}
      {!postInstall && activeStageId === 'checks:coreReady' && (
        <div className="ms-onb-body" data-testid="onb-stage-4">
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
      )}
    </section>
  )
}
