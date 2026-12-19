/**
 * src/panel/features/checks/CheckChainSection.tsx —— 分步环境检查链展示、分组折叠与单条修复区块
 */

import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { Callout } from '../../shared/Callout.js'
import { Icon } from '../../shared/icons.js'
import { trSafe, type CheckStepTone, type CheckStepView } from './checks-model.js'

export interface CheckChainSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly activeBackendId: string | null
  readonly steps: ReadonlyArray<CheckStepView>
  readonly passed: number
  readonly total: number
  readonly loading: boolean
  readonly running: boolean
  readonly assisting: boolean
  readonly error: string | null
  readonly onRecheck: () => void
  readonly onAssistFix: () => void
  readonly onCopyStep: (step: CheckStepView) => void
  readonly onAssistStepFix: (step: CheckStepView) => void
}

function toneChipClass(tone: CheckStepTone): string {
  if (tone === 'pass') return 'is-ready'
  if (tone === 'fail') return 'is-bug'
  return 'is-triage'
}

/** 3-24f：状态 chip 中性，语义只落在 6 px 圆点（通过绿 / 失败红 / 待定橙）。 */
function toneDotClass(tone: CheckStepTone): string {
  if (tone === 'pass') return 'is-ready'
  if (tone === 'fail') return 'is-bug'
  return 'is-pending'
}

function toneStatusLabel(tone: CheckStepTone, tr: TranslateFn, locale: LocaleCode): string {
  if (tone === 'pass') return trSafe(tr, locale, 'env.ready', '通过', 'Pass')
  if (tone === 'fail') return trSafe(tr, locale, 'env.missing', '异常', 'Fail')
  return trSafe(tr, locale, 'env.pending', '待处理', 'Pending')
}

export function CheckChainSection({
  locale,
  tr,
  activeBackendId,
  steps,
  passed,
  total,
  loading,
  running,
  assisting,
  error,
  onRecheck,
  onAssistFix,
  onCopyStep,
  onAssistStepFix,
}: CheckChainSectionProps) {
  const unpassedSteps = [
    ...steps.filter((s) => s.tone === 'fail'),
    ...steps.filter((s) => s.tone === 'pending'),
  ]
  const passedSteps = steps.filter((s) => s.tone === 'pass')

  const hasFail = unpassedSteps.some((s) => s.tone === 'fail')
  const allPassed = total > 0 && passed >= total && !hasFail
  const needsRepair = !activeBackendId || hasFail || (total > 0 && passed < total)
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((passed / total) * 100))) : 0

  // 3-24e：汇总徽章中性 + 6 px 点（全过 = 绿、有失败 = 红、其余 = 黄），不再整枚变色
  const summaryDotTone = allPassed ? 'ready' : hasFail ? 'bug' : 'pending'
  const summaryStatusText = allPassed
    ? trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed')
    : hasFail
      ? trSafe(tr, locale, 'env.missing', '存在异常项', 'Issues found')
      : total > 0
        ? trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial')
        : trSafe(tr, locale, 'env.pending', '等待探测', 'Pending')


  const renderStepItem = (step: CheckStepView) => (
    <li
      key={step.id}
      className="ms-check-step"
      data-testid={`check-step-${step.id}`}
      data-step-status={step.status}
      data-step-tone={step.tone}
    >
      <div className="ms-check-step-head">
        {/* 3-24f：「!」与状态 chip 二选一 —— 留 chip 文字，去符号 */}
        <span className="ms-check-step-title">
          <span>{step.title}</span>
        </span>
        <span className={`ms-pixel-chip ${toneChipClass(step.tone)}`}>
          <span className={`ms-badge-dot ${toneDotClass(step.tone)}`} aria-hidden="true" />
          {toneStatusLabel(step.tone, tr, locale)}
        </span>
      </div>

      {step.detail && (
        <p
          className="ms-muted-text ms-check-step-detail"
          data-testid={`check-step-detail-${step.id}`}
        >
          {step.detail}
        </p>
      )}

      {step.hint && (
        <p
          className="ms-muted-text ms-check-step-hint"
          data-testid={`check-step-hint-${step.id}`}
        >
          {step.hint}
        </p>
      )}

      {step.tone === 'fail' && (
        <div className="ms-check-step-actions">
          <button
            type="button"
            className="ms-btn is-ghost ms-check-step-btn"
            data-testid={`check-step-copy-${step.id}`}
            onClick={() => onCopyStep(step)}
          >
            {trSafe(tr, locale, 'env.stepCopy', '复制诊断', 'Copy diagnostic')}
          </button>
          <button
            type="button"
            className="ms-btn is-outline ms-check-step-btn"
            data-testid={`check-step-fix-${step.id}`}
            disabled={assisting}
            onClick={() => onAssistStepFix(step)}
          >
            {trSafe(tr, locale, 'env.stepFix', '修复此项', 'Fix this')}
          </button>
        </div>
      )}
    </li>
  )

  return (
    <section
      className="ms-pixel-card"
      data-testid="check-chain-section"
      aria-label={trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')}
    >
      <div className="ms-pixel-card-hd">
        <div className="ms-checks-hd-group">
          <span className="ms-pixel-badge ms-checks-summary-badge" data-testid="checks-summary-badge">
            <span className={`ms-badge-dot is-${summaryDotTone}`} aria-hidden="true" />
            {summaryStatusText}
          </span>
          <span className="ms-pixel-num" data-testid="checks-summary-count">
            {total > 0 ? `${passed}/${total}` : '--'}
          </span>
        </div>

        <div className="ms-checks-hd-group">
          <button
            type="button"
            className="ms-btn"
            data-testid="checks-recheck-btn"
            disabled={loading || running}
            onClick={onRecheck}
          >
            {running
              ? trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')
              : trSafe(tr, locale, 'env.recheck', '重新检查', 'Re-check')}
          </button>

          {needsRepair && (
            <button
              type="button"
              className="ms-btn is-outline"
              data-testid="checks-assist-fix-btn"
              title={trSafe(tr, locale, 'env.actInjectGuide', '注入修复指引', 'Inject fix guide')}
              disabled={assisting}
              onClick={onAssistFix}
            >
              {trSafe(tr, locale, 'env.assistFixAll', '让智能体协助修复', 'Ask Agent to Fix')}
            </button>
          )}
        </div>
      </div>

      <div
        className="ms-checks-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={Math.max(1, total)}
        aria-valuenow={passed}
      >
        <div className="ms-checks-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      {error && (
        <Callout
          tone="danger"
          title={trSafe(tr, locale, 'checks.loadErrorTitle', '读取失败', 'Failed to load')}
          testId="checks-error-banner"
          action={{ label: trSafe(tr, locale, 'env.recheck', '重新检查', 'Re-check'), onAction: onRecheck, testId: 'checks-error-retry-btn' }}
        >
          {/* 3-27e：原始错误串收进折叠「详情」，正文不露服务层方法名 */}
          <details className="ms-checks-error-details" data-testid="checks-error-details">
            <summary>{trSafe(tr, locale, 'checks.errorDetails', '详情', 'Details')}</summary>
            <span className="ms-checks-error-text">{error}</span>
          </details>
        </Callout>
      )}

      {loading && steps.length === 0 ? (
        // 3-24h：首屏骨架 —— 汇总行 + 两张步骤卡，不再是「检查中…」文字卡
        <div
          className="ms-checks-skeleton"
          role="status"
          aria-label={trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')}
          data-testid="checks-loading"
        >
          <div className="ms-skeleton ms-checks-skeleton-summary" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w50" />
          </div>
          {[0, 1].map((i) => (
            <div key={i} className="ms-skeleton ms-checks-skeleton-step" aria-hidden="true">
              <span className="ms-skeleton-line is-title is-w50" />
              <span className="ms-skeleton-line is-w75" />
            </div>
          ))}
        </div>
      ) : error ? null : steps.length === 0 ? (
        <p className="ms-muted-text" data-testid="checks-empty">
          {trSafe(tr, locale, 'err.chainEmpty', '暂无检查步骤', 'No check steps reported')}
        </p>
      ) : (
        <div className="ms-checks-groups" data-testid="checks-step-list">
          {unpassedSteps.length > 0 && (
            <ul className="ms-checks-list" data-testid="checks-unpassed-list">
              {unpassedSteps.map(renderStepItem)}
            </ul>
          )}

          {passedSteps.length > 0 && (
            <details className="ms-checks-passed-group" data-testid="checks-passed-details">
              <summary className="ms-checks-passed-summary" data-testid="checks-passed-summary">
                {/* 3-24g：折叠标题行 = chevron + 6 px 绿点 + 文字；绿只留在点上 */}
                <Icon name="chevron-right" size={16} className="ms-checks-passed-chevron" />
                <span className="ms-badge-dot is-ready" aria-hidden="true" />
                {trSafe(
                  tr,
                  locale,
                  'env.passedGroup',
                  `已通过 ${passedSteps.length} 项`,
                  `${passedSteps.length} passed`,
                  { n: passedSteps.length },
                )}
              </summary>
              <ul className="ms-checks-list ms-checks-passed-list" data-testid="checks-passed-list">
                {passedSteps.map(renderStepItem)}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
