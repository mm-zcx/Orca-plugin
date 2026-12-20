/**
 * src/panel/features/settings/PrefsSection.tsx —— 「设置 · 分组 1：界面语言与全局派发默认」（FS-08）
 *
 * 严格遵循 FS-08：
 *   1. 三态界面语言分段：`跟随 Orca | 中文 | English`（选跟随即删除 `matt-deck:locale` 跟随宿主 `orca.locale`）；
 *   2. 直接读写 5 项高频 `orca.settings`：
 *      - `defaultAgent`（走 `deck.agents.setDefault`）
 *      - `launchSurface` / `defaultDeliveryMode` / `dispatchAutoFocus` / `notificationsEnabled`（走 `bridge.settings.set`，无桥接时只读回显）
 *   3. 仅当存在本工作区覆写时渲染单条只读 Callout（含「打开预设」/「恢复跟随全局」，删除重复复位钮与重复引导入口）；
 *   4. 底部 1 行 muted 只读宿主高级设置摘要（`dataDir`/`defaultModel`/`defaultEffort`/`deliveryAutoEnter` + 路径指引）。
 */

import * as React from 'react'

import type {
  AgentCatalogData,
  DeliveryModeSetting,
  LaunchSurfaceSetting,
  WorkspaceDispatchOverride,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { hasManagedDispatchOverrideFields } from '../../../shared/dispatch-override.js'
import { AgentSelector } from '../../shared/AgentSelector.js'
import { Callout } from '../../shared/Callout.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { modeHonestLabel, surfaceShortLabel } from '../../shell/WorkspaceDispatchPresetPopover.js'
import {
  hasExplicitLocalePref,
  PREF_KEY_LOCALE,
  type LocaleCode,
  type SharedPrefsSnapshot,
} from '../../state/shared-prefs.js'
import {
  DEFAULT_HOST_PLUGIN_SETTINGS,
  type EditableHostSettingKey,
  type HostPluginSettingsSnapshot,
} from './settings-utils.js'

export interface PrefsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly prefs: SharedPrefsSnapshot
  /** `store.view.prefsEntries`；缺省（如旧 SSR 夹具）视为已显式固定 `prefs.locale`。 */
  readonly prefsEntries?: Record<string, string>
  readonly hostLocale?: LocaleCode
  readonly busyKey: string | null
  readonly error?: string | null
  readonly agentCatalog?: AgentCatalogData | null
  readonly onSetDefaultAgent?: (agent: string) => Promise<boolean>
  readonly hostSettings?: HostPluginSettingsSnapshot
  readonly hostSettingsEditable?: boolean
  readonly busyHostSettingKey?: EditableHostSettingKey | null
  readonly onSetHostSetting?: <K extends EditableHostSettingKey>(
    key: K,
    value: HostPluginSettingsSnapshot[K],
  ) => Promise<boolean>
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly onOpenWorkspacePreset?: () => void
  readonly onResetWorkspaceOverride?: () => Promise<void>
  readonly onUpdatePref: (key: string, value: string) => Promise<void>
  readonly onRemovePref?: (key: string) => Promise<void>
}

export function PrefsSection({
  locale,
  tr,
  prefs,
  prefsEntries,
  hostLocale,
  busyKey,
  error = null,
  agentCatalog = null,
  onSetDefaultAgent,
  hostSettings = DEFAULT_HOST_PLUGIN_SETTINGS,
  hostSettingsEditable = false,
  busyHostSettingKey = null,
  onSetHostSetting,
  workspaceOverride = null,
  onOpenWorkspacePreset,
  onResetWorkspaceOverride,
  onUpdatePref,
  onRemovePref,
}: PrefsSectionProps) {
  const isZh = locale !== 'en'
  const [savingAgent, setSavingAgent] = React.useState(false)
  const globalDefaultAgent = agentCatalog?.defaultAgent || hostSettings.defaultAgent || 'claude'
  const [draftAgent, setDraftAgent] = React.useState(globalDefaultAgent)

  React.useEffect(() => {
    setDraftAgent(globalDefaultAgent)
  }, [globalDefaultAgent])

  const hasExplicitLocale = prefsEntries === undefined ? true : hasExplicitLocalePref(prefsEntries)
  const activeLocaleMode: 'follow' | 'zh' | 'en' = hasExplicitLocale ? prefs.locale : 'follow'

  const handleAgentChange = async (nextAgent: string) => {
    setDraftAgent(nextAgent)
    const trimmed = nextAgent.trim()
    if (!trimmed || !onSetDefaultAgent) return
    if (agentCatalog?.available) {
      setSavingAgent(true)
      try {
        await onSetDefaultAgent(trimmed)
      } finally {
        setSavingAgent(false)
      }
    }
  }

  const handleManualAgentSave = async () => {
    const trimmed = draftAgent.trim()
    if (!trimmed || !onSetDefaultAgent) return
    setSavingAgent(true)
    try {
      await onSetDefaultAgent(trimmed)
    } finally {
      setSavingAgent(false)
    }
  }

  const hasWsOverride = hasManagedDispatchOverrideFields(workspaceOverride)
  const extraOverrideParts = hasWsOverride && workspaceOverride
    ? [
        workspaceOverride.launchSurface
          ? `${isZh ? '形态' : 'Surface'}: ${surfaceShortLabel(workspaceOverride.launchSurface, isZh)}`
          : null,
        workspaceOverride.defaultMode
          ? `${isZh ? '模式' : 'Mode'}: ${modeHonestLabel(workspaceOverride.defaultMode, isZh)}`
          : null,
        workspaceOverride.autoFocus !== undefined
          ? `${isZh ? '自动切焦' : 'Auto-focus'}: ${workspaceOverride.autoFocus ? (isZh ? '开' : 'On') : (isZh ? '关' : 'Off')}`
          : null,
        workspaceOverride.baseBranch
          ? `${isZh ? '基线分支' : 'Base branch'}: ${workspaceOverride.baseBranch}`
          : null,
      ].filter((part): part is string => Boolean(part))
    : []

  const overrideSummaryText = (() => {
    if (!hasWsOverride || !workspaceOverride) return ''
    if (workspaceOverride.agent) {
      const base = isZh
        ? `当前工作区覆写为 ${workspaceOverride.agent}（优先于全局默认 ${globalDefaultAgent}）`
        : `This workspace overrides Agent to ${workspaceOverride.agent} (takes precedence over global default ${globalDefaultAgent})`
      return extraOverrideParts.length > 0 ? `${base} · ${extraOverrideParts.join(' · ')}` : base
    }
    return isZh
      ? `当前工作区已覆写派发预设：${extraOverrideParts.join(' · ')}`
      : `This workspace overrides dispatch preset: ${extraOverrideParts.join(' · ')}`
  })()

  const hostDisabled = !hostSettingsEditable || !onSetHostSetting

  const advancedParts = [
    `${isZh ? '数据目录' : 'Data dir'} ${hostSettings.dataDir || '~/.orca/mattpocock-deck'}`,
    `${isZh ? '模型' : 'Model'} ${hostSettings.defaultModel || (isZh ? '默认' : 'Default')}`,
    `${isZh ? '强度' : 'Effort'} ${hostSettings.defaultEffort || (isZh ? '默认' : 'Default')}`,
  ]

  return (
    <section
      className="ms-pixel-card ms-settings-group-card"
      aria-label={isZh ? '界面语言与全局派发默认' : 'Interface Language & Global Defaults'}
      data-testid="prefs-section"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-settings-card-title">
          {isZh ? '界面语言与全局派发默认' : 'Interface Language & Global Defaults'}
        </span>
        {error && (
          <span className="ms-pixel-badge is-unsynced" data-testid="prefs-unsynced-badge">
            {tr('cfg.unsynced')}
          </span>
        )}
      </div>

      {error && (
        <Callout
          tone="danger"
          title={tr('cfg.loadErrorTitle')}
          className="ms-settings-error"
          testId="prefs-error"
        >
          <span className="ms-settings-error-text">{error}</span>
        </Callout>
      )}

      {/* 1. 三态界面语言分段：跟随 Orca | 中文 | English */}
      <div className="ms-pref-row" data-testid="pref-locale-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '界面语言' : 'Interface Language'}</span>
          {activeLocaleMode === 'follow' && hostLocale && (
            <span className="ms-muted-text ms-pref-hint">
              {isZh ? `当前宿主：${hostLocale === 'en' ? 'English' : '中文'}` : `Host: ${hostLocale === 'en' ? 'English' : 'ZH'}`}
            </span>
          )}
        </div>
        <div
          className="ms-segmented-group ms-pref-segment"
          role="group"
          aria-label={isZh ? '界面语言' : 'Interface Language'}
        >
          <button
            type="button"
            className={`ms-seg-btn ${activeLocaleMode === 'follow' ? 'is-active' : ''}`}
            data-testid="pref-locale-follow"
            aria-pressed={activeLocaleMode === 'follow'}
            disabled={busyKey === PREF_KEY_LOCALE || !onRemovePref}
            onClick={() => void onRemovePref?.(PREF_KEY_LOCALE)}
          >
            {isZh ? '跟随 Orca' : 'Follow Orca'}
          </button>
          <button
            type="button"
            className={`ms-seg-btn ${activeLocaleMode === 'zh' ? 'is-active' : ''}`}
            data-testid="pref-locale-zh"
            aria-pressed={activeLocaleMode === 'zh'}
            disabled={busyKey === PREF_KEY_LOCALE}
            onClick={() => void onUpdatePref(PREF_KEY_LOCALE, 'zh')}
          >
            中文
          </button>
          <button
            type="button"
            className={`ms-seg-btn ${activeLocaleMode === 'en' ? 'is-active' : ''}`}
            data-testid="pref-locale-en"
            aria-pressed={activeLocaleMode === 'en'}
            disabled={busyKey === PREF_KEY_LOCALE}
            onClick={() => void onUpdatePref(PREF_KEY_LOCALE, 'en')}
          >
            English
          </button>
        </div>
      </div>

      {/* 2. 高频 5 项 orca.settings：① defaultAgent */}
      <div className="ms-pref-row" data-testid="pref-default-agent-row">
        <div className="ms-pref-row-head">
          <label className="ms-pref-label" htmlFor="ms-pref-default-agent">
            {isZh ? '默认启动 Agent' : 'Default Launch Agent'}
          </label>
          <span className="ms-muted-text ms-pref-hint">
            {isZh ? '全局默认' : 'Global default'}
          </span>
        </div>
        <div className="ms-pref-agent-control">
          <AgentSelector
            id="ms-pref-default-agent"
            testId="pref-default-agent-select"
            value={draftAgent}
            agents={agentCatalog?.agents ?? []}
            available={Boolean(agentCatalog?.available)}
            locale={locale}
            disabled={savingAgent || !onSetDefaultAgent}
            fallbackHint={agentCatalog?.detail}
            onChange={(next) => { void handleAgentChange(next) }}
          />
          {!agentCatalog?.available && onSetDefaultAgent && (
            <button
              type="button"
              className="ms-btn ms-btn-sm"
              data-testid="pref-default-agent-save"
              disabled={savingAgent || !draftAgent.trim() || draftAgent.trim() === globalDefaultAgent}
              onClick={() => { void handleManualAgentSave() }}
            >
              {savingAgent ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存' : 'Save')}
            </button>
          )}
        </div>
      </div>

      {/* 高频 5 项 orca.settings：② launchSurface + ③ defaultDeliveryMode */}
      <div className="ms-pref-grid-2">
        <div className="ms-pref-field" data-testid="pref-setting-surface-row">
          <label className="ms-pref-label" htmlFor="ms-pref-launch-surface">
            {isZh ? '默认会话形态' : 'Default Surface'}
          </label>
          <select
            id="ms-pref-launch-surface"
            className="orca-input ms-pref-select"
            data-testid="pref-setting-launchSurface"
            value={hostSettings.launchSurface}
            disabled={hostDisabled || busyHostSettingKey === 'launchSurface'}
            onChange={(e) => {
              const next = e.target.value as LaunchSurfaceSetting
              void onSetHostSetting?.('launchSurface', next)
            }}
          >
            <option value="auto">{surfaceShortLabel('auto', isZh)}</option>
            <option value="chat">{surfaceShortLabel('chat', isZh)}</option>
            <option value="terminal">{surfaceShortLabel('terminal', isZh)}</option>
          </select>
        </div>

        <div className="ms-pref-field" data-testid="pref-setting-mode-row">
          <label className="ms-pref-label" htmlFor="ms-pref-delivery-mode">
            {isZh ? '默认派发模式' : 'Default Dispatch Mode'}
          </label>
          <select
            id="ms-pref-delivery-mode"
            className="orca-input ms-pref-select"
            data-testid="pref-setting-defaultDeliveryMode"
            value={hostSettings.defaultDeliveryMode}
            disabled={hostDisabled || busyHostSettingKey === 'defaultDeliveryMode'}
            onChange={(e) => {
              const next = e.target.value as DeliveryModeSetting
              void onSetHostSetting?.('defaultDeliveryMode', next)
            }}
          >
            <option value="auto">{modeHonestLabel('auto', isZh)}</option>
            <option value="new-terminal">{modeHonestLabel('new-terminal', isZh)}</option>
            <option value="ticket-worktree">{modeHonestLabel('ticket-worktree', isZh)}</option>
          </select>
        </div>
      </div>

      {/* 高频 5 项 orca.settings：④ dispatchAutoFocus + ⑤ notificationsEnabled */}
      <div className="ms-pref-switches">
        <div className="ms-pref-switch-row" data-testid="pref-setting-autofocus-row">
          <span className="ms-pref-switch-label">
            {isZh ? '派发后自动切焦' : 'Auto-focus after dispatch'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={hostSettings.dispatchAutoFocus}
            className={`ms-btn is-sm ms-switch-pill${hostSettings.dispatchAutoFocus ? ' is-active' : ''}`}
            data-testid="pref-setting-dispatchAutoFocus"
            disabled={hostDisabled || busyHostSettingKey === 'dispatchAutoFocus'}
            onClick={() => void onSetHostSetting?.('dispatchAutoFocus', !hostSettings.dispatchAutoFocus)}
          >
            {hostSettings.dispatchAutoFocus ? (isZh ? '开' : 'ON') : (isZh ? '关' : 'OFF')}
          </button>
        </div>

        <div className="ms-pref-switch-row" data-testid="pref-setting-notifications-row">
          <span className="ms-pref-switch-label">
            {isZh ? '桌面通知提醒' : 'Desktop notifications'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={hostSettings.notificationsEnabled}
            className={`ms-btn is-sm ms-switch-pill${hostSettings.notificationsEnabled ? ' is-active' : ''}`}
            data-testid="pref-setting-notificationsEnabled"
            disabled={hostDisabled || busyHostSettingKey === 'notificationsEnabled'}
            onClick={() => void onSetHostSetting?.('notificationsEnabled', !hostSettings.notificationsEnabled)}
          >
            {hostSettings.notificationsEnabled ? (isZh ? '开' : 'ON') : (isZh ? '关' : 'OFF')}
          </button>
        </div>
      </div>

      {!hostSettingsEditable && (
        <p className="ms-muted-text ms-pref-hint" data-testid="pref-host-settings-readonly">
          {isZh
            ? '当前运行环境不支持直写宿主设置（只读回显）。'
            : 'Host settings bridge unavailable in this environment (read-only).'}
        </p>
      )}

      {/* 3. 仅当存在本仓覆写时渲染单条只读 Callout（含「打开预设」/「恢复跟随全局」，删重复复位钮） */}
      {hasWsOverride && (
        <div
          className="ms-callout is-warning"
          role="status"
          data-testid="pref-agent-override-callout"
        >
          <div className="ms-callout-body">
            <span className="ms-callout-text">{overrideSummaryText}</span>
            <div className="ms-callout-actions">
              {onOpenWorkspacePreset && (
                <button
                  type="button"
                  className="ms-btn ms-onb-sm"
                  data-testid="pref-override-open-preset"
                  onClick={onOpenWorkspacePreset}
                >
                  {isZh ? '打开预设' : 'Open preset'}
                </button>
              )}
              {onResetWorkspaceOverride && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-onb-sm"
                  data-testid="pref-agent-override-reset"
                  onClick={() => void onResetWorkspaceOverride()}
                >
                  {isZh ? '恢复跟随全局' : 'Follow global'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. 底部 1 行 muted 只读宿主高级设置摘要（dataDir / defaultModel / defaultEffort + 路径指引） */}
      <p className="ms-muted-text ms-pref-advanced-summary" data-testid="pref-host-advanced-summary">
        {isZh
          ? `高级设置：${advancedParts.join(' · ')}（可在 Orca 设置 → 插件 → Orca MattPocock Deck 调整）`
          : `Advanced: ${advancedParts.join(' · ')} (edit in Orca Settings → Plugins → Orca MattPocock Deck)`}
      </p>
    </section>
  )
}
