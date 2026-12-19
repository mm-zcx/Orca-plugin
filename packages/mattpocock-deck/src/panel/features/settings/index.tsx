/**
 * src/panel/features/settings/index.tsx —— 「环境与设置 · 设置」分区（FS-08 / FS-09）
 *
 * 彻底取消原 Settings 4 子 Tab 与冗余「全部」（C9）、删除 `LocalSettingsCard` 与 3 枚重复刷新钮，
 * 收敛为 3 大紧凑分组（间距 8px）：
 *   1. 界面语言与全局派发默认（默认展开）
 *   2. 动作提示词模板（默认折叠，深链 `filter='templates'` 自动展开）
 *   3. 诊断与日志（深链 `filter='logs'` 自动展开；零权限 `orca.files.saveAs` 一步保存）
 */

import * as React from 'react'

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { LogsSection } from './LogsSection.js'
import { PrefsSection } from './PrefsSection.js'
import { TemplatesSection } from './TemplatesSection.js'
import { useSettingsController } from './useSettingsController.js'

export function SettingsFeature(props: FeatureTabProps) {
  const { store, locale, tr } = props
  const prefs = useClientStore(store, (s) => s.view.prefs)
  const prefsEntries = useClientStore(store, (s) => s.view.prefsEntries)
  const hostLocale = useClientStore(store, (s) => s.view.hostLocale)
  const anchor = useClientStore(store, (s) => s.view.envSettingsAnchor)

  const ctrl = useSettingsController(props)

  return (
    <section
      className="ms-settings-root"
      data-feature-tab="settings"
      aria-label={tr('cfg.status')}
    >
      {/* 分组 1：界面语言与全局派发默认（默认展开） */}
      <PrefsSection
        locale={locale}
        tr={tr}
        prefs={prefs}
        prefsEntries={prefsEntries}
        hostLocale={hostLocale}
        busyKey={ctrl.busyPrefKey}
        error={ctrl.prefsError}
        agentCatalog={props.agentCatalog}
        onSetDefaultAgent={props.onSetDefaultAgent}
        hostSettings={ctrl.hostSettings}
        hostSettingsEditable={ctrl.hostSettingsEditable}
        busyHostSettingKey={ctrl.busyHostSettingKey}
        onSetHostSetting={ctrl.handleSetHostSetting}
        workspaceOverride={props.workspaceOverride}
        onOpenWorkspacePreset={props.onOpenWorkspacePreset}
        onResetWorkspaceOverride={props.onResetWorkspaceOverride}
        onUpdatePref={ctrl.handleUpdatePref}
        onRemovePref={ctrl.handleRemovePref}
      />

      {/* 分组 2：动作提示词模板（默认折叠，36px 折叠头，深链 filter='templates' 自动展开） */}
      <TemplatesSection
        locale={locale}
        tr={tr}
        settings={ctrl.settings}
        savingId={ctrl.savingTplId}
        defaultOpen={anchor === 'templates'}
        onSaveTemplate={ctrl.handleSaveTemplate}
        onResetTemplate={ctrl.handleResetTemplate}
      />

      {/* 分组 3：诊断与日志（深链 filter='logs' 自动展开） */}
      <LogsSection
        locale={locale}
        tr={tr}
        status={ctrl.logsStatus}
        loading={ctrl.logsLoading}
        error={ctrl.logsError}
        exportResult={ctrl.exportResult}
        pendingSave={ctrl.pendingSave}
        copyFallbackVisible={ctrl.copyFallbackVisible}
        busyAction={ctrl.logsBusyAction}
        collapsible={true}
        defaultOpen={anchor === 'logs'}
        onRefreshStatus={ctrl.loadLogsStatus}
        onToggleSwitch={ctrl.handleToggleLogsSwitch}
        onExportLogs={ctrl.handleExportLogs}
        onSavePendingLogs={ctrl.handleSavePendingLogs}
        onOpenDir={ctrl.handleOpenLogsDir}
        onClearLogs={ctrl.handleClearLogs}
        onCopyExportPath={ctrl.handleCopyExportPath}
      />
    </section>
  )
}

export default SettingsFeature
