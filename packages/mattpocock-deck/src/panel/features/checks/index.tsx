/**
 * src/panel/features/checks/index.tsx —— 「环境与设置 · 环境」分区（FS-03 / FS-18）
 *
 * 严格遵循 FS-03 / C8：
 *   1. `BackendSelectorSection`（默认折叠单行「当前后端 + 切换」）+ `CheckChainSection`（单卡汇总/失败项/折叠已通过）；
 *   2. 精简宿主联动：保留 Orca 环境体检（`vmDoctor`），移出易与 Deck Checks 混淆的「切换 Orca PR Checks」；
 *   3. 落地全界面唯一「重开引导」轻量行（`data-testid="env-onboarding-reentry"`）：
 *      常规位于底部，`onboardingState.regressed === true` 时上浮至顶部作 `Callout(tone="warning")`；
 *   4. 所有 `flashToast` 显式传入语义 `tone`（修复 P-72），Agent 就绪卡已整体迁入 `skills` 分区。
 */

import * as React from 'react'

import type { VmEnvDoctorCheckItem } from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { WorkspaceDetectData } from '../../../shared/api-contract/index.js'
import { ONBOARDING_STEPS } from '../../../shared/tracker/guide-steps.js'
import { Callout } from '../../shared/Callout.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { PREF_KEY_SKILL_LANG, parseSkillLangPref } from '../../state/shared-prefs.js'
import { useClientStore } from '../../state/store.js'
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
  onboardingState,
  onReopenOnboarding,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const skillLangPref = useClientStore(store, (s) => parseSkillLangPref(s.view.prefsEntries[PREF_KEY_SKILL_LANG]))
  const isZh = locale !== 'en'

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
  const [checksOkAt, setChecksOkAt] = React.useState<number | null>(null)
  const [assisting, setAssisting] = React.useState<boolean>(false)
  const [vmDoctorRunning, setVmDoctorRunning] = React.useState<boolean>(false)
  const [vmDoctorSummary, setVmDoctorSummary] = React.useState<string | null>(null)
  const [vmDoctorChecks, setVmDoctorChecks] = React.useState<VmEnvDoctorCheckItem[]>([])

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
      { cwd: reqCwd, lang: locale, ...(skillLangPref ? { skillLang: skillLangPref } : {}) } as { cwd: string; lang: 'zh' | 'en' },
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
  }, [activeCwd, api, locale, skillLangPref, store])

  React.useEffect(() => {
    setDetectState({ cwd: activeCwd, data: null })
    setDetectError(null)
    setChecksError(null)
    setSwitchingBackendId(null)
    if (!activeCwd) return
    void loadDetect(false)
    void loadChecksList()
  }, [activeCwd, loadChecksList, loadDetect])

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
        'success',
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
      { cwd: reqCwd, lang: locale, force: true, ...(skillLangPref ? { skillLang: skillLangPref } : {}) } as { cwd: string; lang: 'zh' | 'en'; force: boolean },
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
    setChecksOkAt(Date.now())
    if (res.data.total > 0 && res.data.passed >= res.data.total) {
      flashToast(trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed'), 'success')
    } else {
      flashToast(trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial'), 'warning')
    }
  }, [activeCwd, api, checksRunning, flashToast, locale, skillLangPref, store, tr])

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
  const onboardingRegressed = onboardingState?.regressed === true

  const onboardingReentry = onboardingRegressed ? (
    <Callout
      tone="warning"
      testId="env-onboarding-reentry"
      className="ms-env-onb-regressed"
      title={(
        <span className="ms-onb-reentry-label">
          {isZh ? '新手引导出现退步' : 'Onboarding regressed'}
          <span className="ms-tab-count">{`${passedStagesCount}/${ONBOARDING_STEPS.length}`}</span>
        </span>
      )}
      actions={(
        <button
          type="button"
          className="ms-btn is-outline ms-onb-sm"
          data-testid="env-reopen-onboarding-btn"
          onClick={() => void onReopenOnboarding?.()}
        >
          {isZh ? '重新打开新手引导' : 'Reopen Onboarding Guide'}
        </button>
      )}
    >
      {isZh
        ? '检测到部分环境前提不再满足，可重新打开引导卡逐步排查。'
        : 'Some prerequisites are no longer met. Reopen the guide to resolve them.'}
    </Callout>
  ) : (
    <div
      className="ms-env-onboarding-row"
      data-testid="env-onboarding-reentry"
      data-regressed="false"
    >
      <span className="ms-onb-reentry-label">
        {isZh ? '新手引导' : 'Onboarding'}
        <span className="ms-tab-count">{`${passedStagesCount}/${ONBOARDING_STEPS.length}`}</span>
      </span>
      <button
        type="button"
        className="ms-btn is-ghost ms-onb-sm"
        data-testid="env-reopen-onboarding-btn"
        onClick={() => void onReopenOnboarding?.()}
      >
        {isZh ? '重新打开新手引导' : 'Reopen Onboarding Guide'}
      </button>
    </div>
  )

  return (
    <section className="ms-checks-tab" data-feature-tab="checks" data-skill-lang={skillLangPref ?? undefined}>
      {/* FS-03：regressed === true 时上浮顶部作 warning Callout */}
      {onboardingRegressed && onboardingReentry}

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

      {/* FS-03：精简宿主联动动作 —— 保留 Orca 环境体检（vmDoctor），移出易混淆的「切换 Orca PR Checks」 */}
      <div className="ms-pixel-card ms-orca-checks-card" data-testid="checks-orca-linkage">
        <div className="ms-onb-reentry-row">
          <span className="ms-checks-card-heading">
            <span className="ms-checks-card-title">
              {isZh ? 'Orca 环境体检' : 'Orca Env Doctor'}
            </span>
            <span className="ms-muted-text ms-checks-card-desc">
              {isZh ? '检查宿主运行时与当前工作区环境健康度' : 'Check host runtime & workspace environment health'}
            </span>
          </span>
          <div className="ms-onb-reentry-actions">
            <button
              type="button"
              className="ms-btn is-outline ms-onb-sm"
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
                  const hasFail = parsedChecks.some((c) => c.status === 'fail' || c.status === 'error') || /失败|fail/i.test(res.summary)
                  const summary =
                    parsedChecks.length > 0 && res.summary === 'Orca 运行环境检查通过' && warnOrFail.length > 0
                      ? (isZh
                          ? `Orca 运行环境检查通过，含 ${warnOrFail.length} 项提醒（${parsedChecks.length - warnOrFail.length}/${parsedChecks.length} 通过）`
                          : `Orca env doctor passed with ${warnOrFail.length} warning(s)`)
                      : res.summary
                  setVmDoctorSummary(summary)
                  setVmDoctorChecks(parsedChecks)
                  flashToast(summary, hasFail ? 'danger' : warnOrFail.length > 0 ? 'warning' : 'success')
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
                ? (isZh ? '体检中…' : 'Running…')
                : (isZh ? '运行 Orca 环境体检' : 'Run Orca Env Doctor')}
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

      {/* FS-03：全界面唯一「重开引导」轻量行（常态位于 env 底部） */}
      {!onboardingRegressed && onboardingReentry}
    </section>
  )
}

export default ChecksFeature
