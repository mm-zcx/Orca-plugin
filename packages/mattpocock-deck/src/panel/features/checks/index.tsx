/**
 * src/panel/features/checks/index.tsx —— 原生环境检查与多追踪器后端选择页签入口
 *
 * 阶段二票 #06 正式交付（替换 #04 预留占位插槽）：
 *   1. 多追踪器后端探测（/api/v1/workspace.detect）与一键切换（/api/v1/workspace.selectBackend）；
 *   2. 分步环境检查链展示（/api/v1/checks.list）、强制重跑（/api/v1/checks.run）与写入双层状态库；
 *   3. 未通过项或未绑定后端时一键通过 deliverPrompt 将检查异常上下文发往对话协助修复。
 */

import * as React from 'react'

import type { AgentSkillReadinessData, VmEnvDoctorCheckItem } from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { WorkspaceDetectData } from '../../../shared/api-contract/index.js'
import { ONBOARDING_STEPS } from '../../../shared/tracker/guide-steps.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { AgentReadinessCard } from './AgentReadinessCard.js'
import { BackendSelectorSection } from './BackendSelectorSection.js'
import { CheckChainSection } from './CheckChainSection.js'
import {
  buildCandidateViews,
  buildRepairPrompt,
  buildSingleStepRepairPrompt,
  formatBackendLabel,
  formatStepDiagnosticText,
  isStaleOrAborted,
  normalizeCheckItems,
  trSafe,
  type CheckStepView,
} from './checks-model.js'

export function ChecksFeature({
  store,
  api,
  rpc,
  host,
  sync,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  flashToast,
  deliverPrompt,
  navigateTab,
  onboardingState,
  onReopenOnboarding,
  workspaceOverride,
  onResetWorkspaceOverride,
  agentCatalog,
  onSetDefaultAgent,
  onRefreshAgentCatalog,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))

  const [detectState, setDetectState] = React.useState<{ cwd: string; data: WorkspaceDetectData | null }>({
    cwd: activeCwd,
    data: null,
  })
  const [detectLoading, setDetectLoading] = React.useState<boolean>(false)
  const [detectError, setDetectError] = React.useState<string | null>(null)
  const [switchingBackendId, setSwitchingBackendId] = React.useState<string | null>(null)

  const [checksLoading, setChecksLoading] = React.useState<boolean>(false)
  const [checksRunning, setChecksRunning] = React.useState<boolean>(false)
  const [checksError, setChecksError] = React.useState<string | null>(null)
  // 3-27e：最近一次读取成功的时刻；读取失败时后端列表标「上次结果 · 时间」
  const [checksOkAt, setChecksOkAt] = React.useState<number | null>(null)
  const [assisting, setAssisting] = React.useState<boolean>(false)
  const [vmDoctorRunning, setVmDoctorRunning] = React.useState<boolean>(false)
  const [vmDoctorSummary, setVmDoctorSummary] = React.useState<string | null>(null)
  const [vmDoctorChecks, setVmDoctorChecks] = React.useState<VmEnvDoctorCheckItem[]>([])
  const [agentReadiness, setAgentReadiness] = React.useState<AgentSkillReadinessData | null>(null)
  const [agentReadinessLoading, setAgentReadinessLoading] = React.useState<boolean>(false)
  const [agentReadinessError, setAgentReadinessError] = React.useState<string | null>(null)
  const [agentSyncing, setAgentSyncing] = React.useState<boolean>(false)
  const readinessSeqRef = React.useRef<number>(0)

  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd
  const detectSeqRef = React.useRef<number>(0)
  const checksSeqRef = React.useRef<number>(0)
  const mountedRef = React.useRef<boolean>(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadDetect = React.useCallback(
    async (force: boolean): Promise<void> => {
      if (!activeCwd) return
      const reqCwd = activeCwd
      const seq = ++detectSeqRef.current
      const epoch = api.getSwitchEpoch()
      setDetectLoading(true)
      setDetectError(null)

      const res = await api.call(
        'deck.workspace.detect',
        { cwd: reqCwd, ...(force ? { force: true } : {}) },
        { epoch, workspaceScoped: true, domain: 'workspace-detect', abortPreviousInDomain: true },
      )

      if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== detectSeqRef.current) return
      setDetectLoading(false)
      if (isStaleOrAborted(res)) return
      if (!res.ok) {
        setDetectError(res.error.message)
        return
      }
      setDetectState({ cwd: reqCwd, data: res.data })
    },
    [activeCwd, api],
  )

  const loadChecksList = React.useCallback(async (): Promise<void> => {
    if (!activeCwd) return
    const reqCwd = activeCwd
    const seq = ++checksSeqRef.current
    const epoch = api.getSwitchEpoch()
    setChecksLoading(true)
    setChecksError(null)

    const res = await api.call(
      'deck.checks.list',
      { cwd: reqCwd, lang: locale },
      { epoch, workspaceScoped: true, domain: 'checks-tab-list', abortPreviousInDomain: true },
    )

    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== checksSeqRef.current) return
    setChecksLoading(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setChecksError(res.error.message)
      return
    }
    store.applyChecks(reqCwd, res.data)
    setChecksOkAt(Date.now())
  }, [activeCwd, api, locale, store])

  const loadAgentReadiness = React.useCallback(async (): Promise<void> => {
    const reqCwd = activeCwdRef.current
    const seq = ++readinessSeqRef.current
    setAgentReadinessLoading(true)
    setAgentReadinessError(null)
    try {
      const data = await rpc.invoke('deck.skills.agentReadiness', reqCwd ? { cwd: reqCwd } : {})
      if (!mountedRef.current || seq !== readinessSeqRef.current) return
      setAgentReadiness(data)
    } catch (err) {
      if (!mountedRef.current || seq !== readinessSeqRef.current) return
      setAgentReadinessError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === readinessSeqRef.current) {
        setAgentReadinessLoading(false)
      }
    }
  }, [rpc])

  React.useEffect(() => {
    setDetectState({ cwd: activeCwd, data: null })
    setDetectError(null)
    setChecksError(null)
    setSwitchingBackendId(null)
    void loadAgentReadiness()
    if (!activeCwd) return
    void loadDetect(false)
    void loadChecksList()
  }, [activeCwd, loadAgentReadiness, loadChecksList, loadDetect])

  React.useEffect(() => {
    void loadAgentReadiness()
  }, [agentCatalog?.effectiveAgent, agentCatalog?.defaultAgent, workspaceOverride?.agent, loadAgentReadiness])

  const handleSyncAgentSkills = React.useCallback(async (skills: readonly string[]): Promise<void> => {
    if (agentSyncing || skills.length === 0) return
    setAgentSyncing(true)
    setAgentReadinessError(null)
    try {
      const res = await rpc.invoke('deck.skills.install', {
        skills: [...skills],
        targetId: 'global-shared',
        ...(activeCwdRef.current ? { cwd: activeCwdRef.current } : {}),
        overwrite: false,
        updateOutdated: true,
      }, { timeoutMs: 60_000 })
      if (!mountedRef.current) return
      await loadAgentReadiness()
      const syncedCount = (res.syncedAgents ?? []).reduce(
        (acc, a) => acc + a.linkedSkills.length + a.migratedSkills.length,
        0,
      )
      if (res.ok) {
        flashToast(
          locale === 'zh'
            ? `已同步共享技能（写入 ${res.copiedSkills.length + res.updatedSkills.length}、建链/迁移 ${syncedCount}）`
            : `Synced shared skills (written ${res.copiedSkills.length + res.updatedSkills.length}, linked/migrated ${syncedCount})`,
        )
      } else {
        flashToast(
          locale === 'zh'
            ? `技能同步完成，含 ${res.failed.length} 项失败`
            : `Skill sync finished with ${res.failed.length} error(s)`,
        )
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setAgentReadinessError(msg)
      flashToast(msg)
    } finally {
      if (mountedRef.current) setAgentSyncing(false)
    }
  }, [agentSyncing, flashToast, loadAgentReadiness, locale, rpc])

  const handleCopyReadinessSnippet = React.useCallback(async (snippet: string): Promise<void> => {
    let copied = false
    if (host.copyText) {
      copied = await host.copyText(snippet)
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(snippet)
        copied = true
      } catch {
        copied = false
      }
    }
    flashToast(
      copied
        ? (locale === 'zh' ? '已复制 Hermes 配置片段' : 'Copied Hermes config snippet')
        : (locale === 'zh' ? '复制失败，请手动选中复制' : 'Copy failed — please copy manually'),
    )
  }, [flashToast, host, locale])

  const handleSelectBackend = React.useCallback(
    async (backendId: string): Promise<void> => {
      if (!activeCwd || switchingBackendId !== null) return
      const reqCwd = activeCwd
      const epoch = api.getSwitchEpoch()
      setSwitchingBackendId(backendId)
      setDetectError(null)

      const res = await api.call(
        'deck.workspace.selectBackend',
        { cwd: reqCwd, backendId },
        { epoch, workspaceScoped: true, domain: 'workspace-select-backend', abortPreviousInDomain: true },
      )

      if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
      if (isStaleOrAborted(res)) {
        setSwitchingBackendId(null)
        return
      }
      if (!res.ok) {
        setSwitchingBackendId(null)
        setDetectError(res.error.message)
        flashToast(
          trSafe(tr, locale, 'switch.bindFail', '切换失败：{err}', 'Switch failed: {err}', {
            err: res.error.message,
          }),
          'danger',
        )
        return
      }

      try {
        await sync.refreshCurrent(true)
        if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
        await Promise.all([loadDetect(false), loadChecksList()])
      } finally {
        if (mountedRef.current && reqCwd === activeCwdRef.current) {
          setSwitchingBackendId(null)
        }
      }

      if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
      flashToast(
        trSafe(
          tr,
          locale,
          'switch.bindOk',
          '已切换到 {label}（旧数据已保留）',
          'Switched to {label} (previous data kept)',
          { label: formatBackendLabel(backendId, locale) },
        ),
      )
    },
    [activeCwd, api, flashToast, loadChecksList, loadDetect, locale, switchingBackendId, sync, tr],
  )

  const handleRecheck = React.useCallback(async (): Promise<void> => {
    if (!activeCwd || checksRunning) return
    const reqCwd = activeCwd
    const seq = ++checksSeqRef.current
    const epoch = api.getSwitchEpoch()
    setChecksRunning(true)
    setChecksError(null)

    const res = await api.call(
      'deck.checks.run',
      { cwd: reqCwd, lang: locale, force: true },
      { epoch, workspaceScoped: true, domain: 'checks-run', abortPreviousInDomain: true },
    )

    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== checksSeqRef.current) return
    setChecksRunning(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setChecksError(res.error.message)
      flashToast(
        trSafe(tr, locale, 'env.failFull', '环境检查失败：{err}', 'Environment check failed: {err}', {
          err: res.error.message,
        }),
        'danger',
      )
      return
    }

    store.applyChecks(reqCwd, res.data)
    if (res.data.total > 0 && res.data.passed >= res.data.total) {
      flashToast(trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed'))
    } else {
      flashToast(trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial'), 'warning')
    }
  }, [activeCwd, api, checksRunning, flashToast, locale, store, tr])

  const detectData = detectState.cwd === activeCwd ? detectState.data : null
  const activeBackendId = detectData?.backendId ?? bucket?.backendId ?? null
  const candidates = React.useMemo(
    () => buildCandidateViews(detectData, activeBackendId, locale),
    [activeBackendId, detectData, locale],
  )

  const checksSummary = bucket?.checks ?? null
  const steps = React.useMemo(
    () => normalizeCheckItems(checksSummary?.items ?? [], tr),
    [checksSummary?.items, tr],
  )
  const passed = checksSummary?.passed ?? 0
  const total = checksSummary?.total ?? steps.length

  const handleAssistFix = React.useCallback(async (): Promise<void> => {
    if (!activeCwd || assisting) return
    setAssisting(true)
    try {
      const promptText = buildRepairPrompt({
        cwd: activeCwd,
        backendId: activeBackendId,
        steps,
        passed,
        total,
        locale,
        tr,
        renderPrompt,
      })
      await deliverPrompt(promptText, {
        cwd: activeCwd,
        label: trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks'),
      })
    } finally {
      if (mountedRef.current) setAssisting(false)
    }
  }, [activeBackendId, activeCwd, assisting, deliverPrompt, locale, passed, renderPrompt, steps, total, tr])

  const handleCopyStep = React.useCallback(
    async (step: CheckStepView): Promise<void> => {
      const diagText = formatStepDiagnosticText({
        cwd: activeCwd,
        backendId: activeBackendId,
        step,
        locale,
      })
      let copied = false
      if (host.copyText) {
        copied = await host.copyText(diagText)
      } else if (
        typeof navigator !== 'undefined'
        && navigator.clipboard
        && typeof navigator.clipboard.writeText === 'function'
      ) {
        try {
          await navigator.clipboard.writeText(diagText)
          copied = true
        } catch {
          copied = false
        }
      }
      flashToast(
        copied
          ? trSafe(tr, locale, 'env.stepCopied', '已复制该项诊断信息', 'Step diagnostic copied')
          : trSafe(tr, locale, 'env.stepCopyFail', '复制失败，请检查剪贴板权限', 'Copy failed — check clipboard permissions'),
        copied ? 'success' : 'danger',
      )
    },
    [activeBackendId, activeCwd, flashToast, host, locale, tr],
  )

  const handleAssistStepFix = React.useCallback(
    async (step: CheckStepView): Promise<void> => {
      if (!activeCwd || assisting) return
      setAssisting(true)
      try {
        const promptText = buildSingleStepRepairPrompt({
          cwd: activeCwd,
          backendId: activeBackendId,
          step,
          locale,
          tr,
          renderPrompt,
        })
        await deliverPrompt(promptText, {
          cwd: activeCwd,
          label: `${trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')} · ${step.title}`,
        })
      } finally {
        if (mountedRef.current) setAssisting(false)
      }
    },
    [activeBackendId, activeCwd, assisting, deliverPrompt, locale, renderPrompt, tr],
  )

  const passedStagesCount = onboardingState?.passedCount ?? 0

  return (
    <section className="ms-checks-tab" data-feature-tab="checks">
      <div className="ms-pixel-card ms-onb-reentry-card" data-testid="checks-onboarding-reentry">
        <div className="ms-onb-reentry-row">
          {/* 3-24b：括号计数改 Badge，文字 12，按钮 28 */}
          <span className="ms-onb-reentry-label">
            {locale === 'zh' ? '新手引导' : 'Onboarding'}
            <span className="ms-tab-count">{`${passedStagesCount}/${ONBOARDING_STEPS.length}`}</span>
          </span>
          <div className="ms-onb-reentry-actions">
            <button
              type="button"
              className="ms-btn ms-onb-sm"
              data-testid="checks-reopen-onboarding-btn"
              onClick={() => void onReopenOnboarding?.()}
            >
              {locale === 'zh' ? '重新打开新手引导' : 'Reopen Onboarding Guide'}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost ms-onb-sm"
              data-testid="checks-manage-skills-btn"
              onClick={() => navigateTab('skills')}
            >
              {locale === 'zh' ? '管理本地技能' : 'Manage skills'}
            </button>
          </div>
        </div>
      </div>

      <AgentReadinessCard
        locale={locale}
        agentCatalog={agentCatalog ?? null}
        readiness={agentReadiness}
        loading={agentReadinessLoading}
        syncing={agentSyncing}
        error={agentReadinessError}
        workspaceOverride={workspaceOverride}
        onChangeDefaultAgent={onSetDefaultAgent
          ? async (nextAgent) => {
              const ok = await onSetDefaultAgent(nextAgent)
              if (ok) await loadAgentReadiness()
              return ok
            }
          : undefined}
        onResetWorkspaceOverride={onResetWorkspaceOverride
          ? async () => {
              await onResetWorkspaceOverride()
              await onRefreshAgentCatalog?.()
              await loadAgentReadiness()
            }
          : undefined}
        onRefresh={() => {
          void onRefreshAgentCatalog?.()
          void loadAgentReadiness()
        }}
        onSyncSkills={handleSyncAgentSkills}
        onCopySnippet={handleCopyReadinessSnippet}
      />

      <BackendSelectorSection
        locale={locale}
        tr={tr}
        activeBackendId={activeBackendId}
        detectSource={detectData?.source ?? null}
        candidates={candidates}
        detecting={detectLoading}
        switchingBackendId={switchingBackendId}
        detectError={detectError}
        lastResultAt={checksError ? checksOkAt : null}
        onRedetect={() => void loadDetect(true)}
        onSelectBackend={(id) => void handleSelectBackend(id)}
      />

      <CheckChainSection
        locale={locale}
        tr={tr}
        activeBackendId={activeBackendId}
        steps={steps}
        passed={passed}
        total={total}
        loading={checksLoading}
        running={checksRunning}
        assisting={assisting}
        error={checksError}
        onRecheck={() => void handleRecheck()}
        onAssistFix={() => void handleAssistFix()}
        onCopyStep={(step) => void handleCopyStep(step)}
        onAssistStepFix={(step) => void handleAssistStepFix(step)}
      />

      <div className="ms-pixel-card ms-orca-checks-card" data-testid="checks-orca-linkage">
        <div className="ms-onb-reentry-row">
          {/* 3-24j：标题 14/600，括号里的英文/说明进描述 */}
          <span className="ms-checks-card-heading">
            <span className="ms-checks-card-title">
              {locale === 'zh' ? 'Orca 宿主联动' : 'Orca host linkage'}
            </span>
            <span className="ms-muted-text ms-checks-card-desc">
              {locale === 'zh' ? 'PR Checks & 环境体检' : 'PR Checks & environment doctor'}
            </span>
          </span>
          <div className="ms-onb-reentry-actions">
            <button
              type="button"
              className="ms-btn ms-onb-sm"
              data-testid="checks-open-orca-pr-checks-btn"
              title={locale === 'zh' ? '切换 Orca 右侧栏 PR Checks 面板' : 'Toggle Orca right sidebar PR Checks panel'}
              onClick={async () => {
                try {
                  const res = await rpc.invoke('deck.desktop.openChecks', { cwd: activeCwd })
                  flashToast(res.message || (res.ok
                    ? (locale === 'zh' ? '已切换 Orca PR Checks 面板' : 'Toggled Orca PR Checks')
                    : (locale === 'zh' ? '无法打开 Orca PR Checks' : 'Could not open Orca PR Checks')), res.ok ? 'success' : 'danger')
                } catch (err) {
                  flashToast(err instanceof Error ? err.message : String(err), 'danger')
                }
              }}
            >
              {locale === 'zh' ? '切换 Orca PR Checks' : 'Toggle Orca PR Checks'}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost ms-onb-sm"
              data-testid="checks-run-vm-doctor-btn"
              disabled={vmDoctorRunning}
              onClick={async () => {
                setVmDoctorRunning(true)
                try {
                  const res = await rpc.invoke('deck.checks.vmDoctor', { cwd: activeCwd })
                  const rawChecks = Array.isArray(res.checks)
                    ? res.checks
                    : Array.isArray(res.raw?.checks)
                      ? (res.raw.checks as VmEnvDoctorCheckItem[])
                      : []
                  const parsedChecks = rawChecks.filter(
                    (c): c is VmEnvDoctorCheckItem => Boolean(c && typeof c === 'object' && typeof c.id === 'string'),
                  )
                  const warnOrFail = parsedChecks.filter((c) => c.status !== 'pass' && c.status !== 'ok')
                  const summary =
                    parsedChecks.length > 0 && res.summary === 'Orca 运行环境检查通过' && warnOrFail.length > 0
                      ? (locale === 'zh'
                          ? `Orca 运行环境检查通过，含 ${warnOrFail.length} 项提醒（${parsedChecks.length - warnOrFail.length}/${parsedChecks.length} 通过）`
                          : `Orca env doctor passed with ${warnOrFail.length} warning(s)`)
                      : res.summary
                  setVmDoctorSummary(summary)
                  setVmDoctorChecks(parsedChecks)
                  flashToast(summary, /失败|fail/i.test(summary) ? 'danger' : undefined) // 摘要是服务层原话，含「失败」才标红
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  setVmDoctorSummary(msg)
                  setVmDoctorChecks([])
                  flashToast(msg, 'danger')
                } finally {
                  setVmDoctorRunning(false)
                }
              }}
            >
              {vmDoctorRunning
                ? (locale === 'zh' ? '体检中…' : 'Running…')
                : (locale === 'zh' ? '运行 Orca 环境体检' : 'Run Orca Env Doctor')}
            </button>
          </div>
        </div>
        {vmDoctorSummary && (
          <p className="ms-muted-text ms-orca-checks-summary" data-testid="checks-vm-doctor-summary">
            {vmDoctorSummary}
          </p>
        )}
        {vmDoctorChecks.some((c) => c.status !== 'pass' && c.status !== 'ok') && (
          <ul className="ms-muted-text ms-orca-checks-details" data-testid="checks-vm-doctor-details">
            {vmDoctorChecks
              .filter((c) => c.status !== 'pass' && c.status !== 'ok')
              .map((item) => (
                <li key={item.id}>
                  <strong>[{item.status}] {item.id}</strong>: {item.message}
                  {item.remediation ? ` — ${item.remediation}` : ''}
                </li>
              ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export default ChecksFeature
