/**
 * src/panel/features/settings/PrefsSection.tsx —— 双语切换与共享持久化偏好分区
 *
 * 偏好经 `deck.prefs.get` / `deck.prefs.set` 路由读写插件数据目录下的 `ui-prefs.json`，
 * 严禁使用 localStorage。
 *
 * v0.2（规格 §3.12 / §8.2）：v0.1 的三个旧宿主内联状态条偏好（发送模式、状态条位置、自动中间条）
 * 已停止读写——这里不再有它们的行，`ui-prefs.json` 里残留的旧值静默忽略、零报错、不迁移。
 */

import type { WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  PREF_KEY_LOCALE,
  type LocaleCode,
  type SharedPrefsSnapshot,
} from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { Callout } from '../../shared/Callout.js'

export interface PrefsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly prefs: SharedPrefsSnapshot
  readonly busyKey: string | null
  readonly refreshing: boolean
  /** 3-27f：共享偏好读取失败串；有值时页面内画 Callout + 重试，表单值标「未同步」 */
  readonly error?: string | null
  /** 3-25b：「全部」页只留一枚刷新 —— 为 true 时不画本卡的刷新钮 */
  readonly hideRefresh?: boolean
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly onResetWorkspaceOverride?: () => Promise<void>
  readonly onReopenOnboarding?: () => Promise<void>
  readonly onManageSkills?: () => void
  readonly bundledSkillsVersion?: string
  readonly onUpdatePref: (key: string, value: string) => Promise<void>
  readonly onRefreshPrefs: () => Promise<void>
}

export function PrefsSection({
  locale,
  tr,
  prefs,
  busyKey,
  refreshing,
  error = null,
  hideRefresh = false,
  workspaceOverride = null,
  onResetWorkspaceOverride,
  onReopenOnboarding,
  onManageSkills,
  bundledSkillsVersion = 'v1.3.2',
  onUpdatePref,
  onRefreshPrefs,
}: PrefsSectionProps) {
  const isZh = locale === 'zh'

  const renderSegment = <T extends string>(
    groupLabel: string,
    prefKey: string,
    currentVal: T,
    options: ReadonlyArray<{ readonly value: T; readonly label: string; readonly testId: string }>,
  ) => (
    <div className="ms-segmented-group ms-pref-segment" role="group" aria-label={groupLabel}>
      {options.map((opt) => {
        const active = currentVal === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            className={`ms-seg-btn ${active ? 'is-active' : ''}`}
            data-testid={opt.testId}
            aria-pressed={active}
            disabled={busyKey === prefKey}
            onClick={() => void onUpdatePref(prefKey, opt.value)}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.prefsTitle')}
      data-testid="prefs-section"
    >
      {/* 3-25b：卡头改文字标题 14/600；徽章只留状态（未同步） */}
      <div className="ms-pixel-card-hd">
        <span className="ms-settings-card-title">{tr('cfg.tabPrefs')}</span>
        {error && (
          <span className="ms-pixel-badge is-unsynced" data-testid="prefs-unsynced-badge">
            {tr('cfg.unsynced')}
          </span>
        )}
        {/* 3-25i：刷新用按钮内 Spinner，「同步中…」保留为 aria-label */}
        {!hideRefresh && (
          <button
            type="button"
            className="ms-btn"
            data-testid="prefs-refresh-btn"
            aria-label={refreshing ? tr('cfg.prefsSyncing') : undefined}
            disabled={refreshing || busyKey !== null}
            onClick={() => void onRefreshPrefs()}
          >
            {refreshing ? <span className="ms-spinner" aria-hidden="true" /> : tr('cfg.prefsReload')}
          </button>
        )}
      </div>

      <p className="ms-muted-text ms-settings-desc">{tr('cfg.prefsDesc')}</p>

      {error && (
        <Callout
          tone="danger"
          title={tr('cfg.loadErrorTitle')}
          className="ms-settings-error"
          testId="prefs-error"
          action={{ label: tr('cfg.retry'), onAction: () => void onRefreshPrefs(), testId: 'prefs-retry-btn' }}
        >
          <details className="ms-settings-error-details" data-testid="prefs-error-details">
            <summary>{tr('cfg.errorDetails')}</summary>
            <span className="ms-settings-error-text">{error}</span>
          </details>
        </Callout>
      )}

      <div className="ms-pref-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '界面与模板语言' : 'Interface & Prompt Language'}</span>
        </div>
        {renderSegment<LocaleCode>(
          isZh ? '语言选择' : 'Language',
          PREF_KEY_LOCALE,
          prefs.locale,
          [
            { value: 'zh', label: '简体中文 (ZH)', testId: 'pref-locale-zh' },
            { value: 'en', label: 'English (EN)', testId: 'pref-locale-en' },
          ],
        )}
      </div>

      {workspaceOverride && onResetWorkspaceOverride && (
        <div className="ms-pref-row" data-testid="pref-dispatch-override-row">
          <div className="ms-pref-row-head">
            <span className="ms-pref-label">{isZh ? '当前工作区派发覆写' : 'Workspace Dispatch Override'}</span>
            <span className="ms-muted-text">
              {[
                workspaceOverride.defaultMode ? (isZh ? `模式: ${workspaceOverride.defaultMode}` : `Mode: ${workspaceOverride.defaultMode}`) : null,
                workspaceOverride.agent ? `Agent: ${workspaceOverride.agent}` : null,
                workspaceOverride.autoFocus !== undefined
                  ? (isZh ? `自动切焦: ${workspaceOverride.autoFocus ? '开' : '关'}` : `Auto-focus: ${workspaceOverride.autoFocus ? 'on' : 'off'}`)
                  : null,
              ].filter(Boolean).join(' · ')}
            </span>
          </div>
          <button
            type="button"
            className="ms-btn"
            data-testid="pref-dispatch-override-reset"
            onClick={() => void onResetWorkspaceOverride()}
          >
            {isZh ? '恢复跟随全局默认' : 'Reset to global defaults'}
          </button>
        </div>
      )}

      <div className="ms-pref-row" data-testid="pref-onboarding-reentry-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '首次上手引导与本地技能' : 'Onboarding & Local Skills'}</span>
        </div>
        <div className="ms-onb-reentry-actions">
          <button
            type="button"
            className="ms-btn"
            data-testid="settings-reopen-onboarding-btn"
            onClick={() => void onReopenOnboarding?.()}
          >
            {isZh ? '重新打开新手引导' : 'Reopen Onboarding Guide'}
          </button>
          {onManageSkills && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="settings-manage-skills-btn"
              onClick={() => onManageSkills()}
            >
              {isZh
                ? `管理本地技能（27 个 · ${bundledSkillsVersion}）`
                : `Manage local skills (27 · ${bundledSkillsVersion})`}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
