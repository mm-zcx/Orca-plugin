/**
 * src/panel/features/settings/index.tsx —— 原生设置、动作模板、共享持久化偏好与诊断日志页签
 *
 * 严格边界：
 *   - 仅经 `deck.prefs.*`、`deck.settings.*`、`deck.logs.*` RPC 路由读写状态；
 *   - 零 `window.localStorage`、零 `<a download>`、零 Node 内置模块与后端直接引用；
 *   - 三个分区容器通过原生 hidden 属性保活 DOM，切换子页签时保留模板编辑草稿。
 */

import * as React from 'react'

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { LocalSettingsCard } from './LocalSettingsCard.js'
import { LogsSection } from './LogsSection.js'
import { PrefsSection } from './PrefsSection.js'
import { TemplatesSection } from './TemplatesSection.js'
import { useSettingsController } from './useSettingsController.js'

type SettingsSectionFilter = 'prefs' | 'local' | 'logs' | 'all'

export function SettingsFeature(props: FeatureTabProps) {
  const { store, locale, tr } = props
  const prefs = useClientStore(store, (s) => s.view.prefs)
  const [section, setSection] = React.useState<SettingsSectionFilter>('prefs')

  const ctrl = useSettingsController(props)

  const filterTabs: ReadonlyArray<{ readonly id: SettingsSectionFilter; readonly label: string }> = [
    { id: 'prefs', label: tr('cfg.tabPrefs') },
    { id: 'local', label: tr('cfg.tabLocal') },
    { id: 'logs', label: tr('cfg.tabLogs') },
    { id: 'all', label: tr('cfg.tabAll') },
  ]

  const showPrefs = section === 'all' || section === 'prefs'
  const showLocal = section === 'all' || section === 'local'
  const showLogs = section === 'all' || section === 'logs'

  return (
    <section
      className="ms-settings-root"
      data-feature-tab="settings"
      aria-label={tr('cfg.status')}
    >
      <nav
        className="ms-subtab-bar ms-segmented-group"
        role="tablist"
        aria-label={tr('cfg.tabNavLabel')}
        data-testid="settings-subtab-bar"
        onKeyDown={(e) => {
          if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
          const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
          if (idx < 0 || buttons.length === 0) return
          e.preventDefault()
          let nextIdx = idx
          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length
          else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length
          else if (e.key === 'Home') nextIdx = 0
          else if (e.key === 'End') nextIdx = buttons.length - 1
          const nextTab = filterTabs[nextIdx]
          if (nextTab) {
            setSection(nextTab.id)
            buttons[nextIdx]?.focus()
          }
        }}
      >
        {filterTabs.map((item) => {
          const selected = section === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`ms-subtab ms-seg-btn ${selected ? 'is-active' : ''}`}
              data-testid={`settings-section-${item.id}`}
              onClick={() => setSection(item.id)}
            >
              {item.label}
            </button>
          )
        })}
      </nav>

      <div
        className="ms-settings-pane"
        role="tabpanel"
        data-settings-pane="prefs"
        data-testid="settings-pane-prefs"
        hidden={!showPrefs}
      >
        {/* 3-25b：「全部」页只留一枚刷新（本机设置卡的那枚），其余两枚在 all 下隐藏 */}
        <PrefsSection
          locale={locale}
          tr={tr}
          hideRefresh={section === 'all'}
          prefs={prefs}
          busyKey={ctrl.busyPrefKey}
          refreshing={ctrl.refreshingPrefs}
          error={ctrl.prefsError}
          agentCatalog={props.agentCatalog}
          onSetDefaultAgent={props.onSetDefaultAgent}
          workspaceOverride={props.workspaceOverride}
          onResetWorkspaceOverride={props.onResetWorkspaceOverride}
          onReopenOnboarding={props.onReopenOnboarding}
          onManageSkills={() => props.navigateTab('skills')}
          bundledSkillsVersion={props.onboardingState?.skills.bundledVersion}
          onUpdatePref={ctrl.handleUpdatePref}
          onRefreshPrefs={ctrl.handleRefreshPrefs}
        />
      </div>

      <div
        className="ms-settings-pane"
        role="tabpanel"
        data-settings-pane="local"
        data-testid="settings-pane-local"
        hidden={!showLocal}
      >
        <LocalSettingsCard
          locale={locale}
          tr={tr}
          settings={ctrl.settings}
          loading={ctrl.settingsLoading}
          error={ctrl.settingsError}
          onRefresh={ctrl.loadSettings}
        />
        <TemplatesSection
          locale={locale}
          tr={tr}
          settings={ctrl.settings}
          savingId={ctrl.savingTplId}
          onSaveTemplate={ctrl.handleSaveTemplate}
          onResetTemplate={ctrl.handleResetTemplate}
        />
      </div>

      <div
        className="ms-settings-pane"
        role="tabpanel"
        data-settings-pane="logs"
        data-testid="settings-pane-logs"
        hidden={!showLogs}
      >
        <LogsSection
          locale={locale}
          tr={tr}
          hideRefresh={section === 'all'}
          status={ctrl.logsStatus}
          loading={ctrl.logsLoading}
          error={ctrl.logsError}
          exportResult={ctrl.exportResult}
          copyFallbackVisible={ctrl.copyFallbackVisible}
          busyAction={ctrl.logsBusyAction}
          onRefreshStatus={ctrl.loadLogsStatus}
          onToggleSwitch={ctrl.handleToggleLogsSwitch}
          onExportLogs={ctrl.handleExportLogs}
          onOpenDir={ctrl.handleOpenLogsDir}
          onClearLogs={ctrl.handleClearLogs}
          onCopyExportPath={ctrl.handleCopyExportPath}
        />
      </div>
    </section>
  )
}

export default SettingsFeature
