/**
 * src/panel/features/checks/BackendSelectorSection.tsx —— 多追踪器后端探测与一键切换紧凑卡片组
 *
 * 严格遵循 Design Token 样式契约与 300px–480px 窄侧栏排版，不引入任何 CSS 文件或 Node 内置模块。
 */

import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import {
  formatBackendLabel,
  formatDetectSource,
  trSafe,
  type BackendCandidateView,
} from './checks-model.js'

export interface BackendSelectorSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly activeBackendId: string | null
  readonly detectSource: string | null
  readonly candidates: ReadonlyArray<BackendCandidateView>
  readonly detecting: boolean
  readonly switchingBackendId: string | null
  readonly detectError: string | null
  /** 3-27e：有值时在标题旁标「上次结果 · 时间」（检查链读取失败、列表仍是上一次的结果） */
  readonly lastResultAt?: number | null
  readonly onRedetect: () => void
  readonly onSelectBackend: (backendId: string) => void
}

function formatClock(ts: number, locale: LocaleCode): string {
  try {
    return new Date(ts).toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export function BackendSelectorSection({
  locale,
  tr,
  activeBackendId,
  detectSource,
  candidates,
  detecting,
  switchingBackendId,
  detectError,
  lastResultAt = null,
  onRedetect,
  onSelectBackend,
}: BackendSelectorSectionProps) {
  const activeLabel = activeBackendId
    ? formatBackendLabel(activeBackendId, locale)
    : trSafe(tr, locale, 'switch.unboundTitle', '未绑定后端', 'No backend bound')
  const sourceLabel = detectSource ? formatDetectSource(detectSource, tr, locale) : ''

  return (
    <section
      className="ms-pixel-card"
      data-testid="backend-selector-section"
      aria-label={trSafe(tr, locale, 'switch.chooseBackend', '选择后端', 'Choose backend')}
    >
      <div className="ms-pixel-card-hd">
        <div className="ms-checks-hd-group">
          <span className="ms-pixel-badge is-spec">
            {trSafe(tr, locale, 'switch.chooseBackend', '选择后端', 'Choose backend')}
          </span>
          <span
            className={`ms-pixel-badge ${activeBackendId ? 'is-ready' : ''}`}
            data-testid="active-backend-badge"
            data-backend-id={activeBackendId ?? ''}
          >
            {activeLabel}
          </span>
          {sourceLabel && (
            <span className="ms-pixel-chip" data-testid="detect-source-badge">
              {sourceLabel}
            </span>
          )}
          {lastResultAt !== null && (
            <span className="ms-muted-text ms-checks-stale-label" data-testid="backend-last-result-label">
              {trSafe(tr, locale, 'checks.lastResultAt', '上次结果 · {time}', 'Last result · {time}', { time: formatClock(lastResultAt, locale) })}
            </span>
          )}
        </div>

        <button
          type="button"
          className="ms-btn"
          data-testid="detect-refresh-btn"
          disabled={detecting || switchingBackendId !== null}
          onClick={onRedetect}
        >
          {detecting
            ? trSafe(tr, locale, 'env.detecting', '检测中…', 'Detecting…')
            : trSafe(tr, locale, 'switch.retryProbe', '重试探测', 'Retry detection')}
        </button>
      </div>

      {detectError && (
        <div className="ms-error-card" role="alert" data-testid="detect-error-banner">
          <span className="ms-muted-text ms-checks-error-text">{detectError}</span>
        </div>
      )}

      <div className="ms-backend-list" data-testid="backend-candidates-list">
        {candidates.map((cand) => {
          const isSwitchingThis = switchingBackendId === cand.id
          const isBusy = switchingBackendId !== null
          const isExplicitActive = cand.active && detectSource === 'explicit'
          const disabled = !cand.available || isBusy || isExplicitActive

          return (
            <button
              key={cand.id}
              type="button"
              className={`ms-btn ms-backend-card ${cand.active ? 'is-active' : ''}`}
              data-testid={`backend-card-${cand.id}`}
              data-backend-id={cand.id}
              data-available={cand.available ? 'true' : 'false'}
              data-active={cand.active ? 'true' : 'false'}
              aria-pressed={cand.active}
              disabled={disabled}
              onClick={() => onSelectBackend(cand.id)}
            >
              <div className="ms-backend-card-head">
                <span className="ms-backend-card-name">
                  {cand.label}{' '}
                  <span className="ms-pixel-num">({cand.id})</span>
                </span>
                <span
                  className={`ms-pixel-chip ${cand.active ? 'is-ready' : cand.available ? '' : 'is-bug'}`}
                >
                  {isSwitchingThis
                    ? trSafe(tr, locale, 'switch.confirming', '切换中…', 'Switching…')
                    : cand.active
                      ? trSafe(tr, locale, 'env.backendActive', '当前已选', 'Active')
                      : cand.available
                        ? trSafe(tr, locale, 'env.backendSwitch', '可用 · 点击切换', 'Available · Switch')
                        : trSafe(tr, locale, 'env.missing', '不可用', 'Unavailable')}
                </span>
              </div>

              {!cand.available && cand.reason && (
                <span
                  className="ms-muted-text ms-backend-reason"
                  data-testid={`backend-reason-${cand.id}`}
                  title={cand.reason}
                >
                  {cand.reason}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}
