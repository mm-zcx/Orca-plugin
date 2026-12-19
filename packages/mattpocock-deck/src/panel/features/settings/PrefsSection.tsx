/**
 * src/panel/features/settings/PrefsSection.tsx —— 双语切换与共享持久化偏好分区
 *
 * 偏好经 `deck.prefs.get` / `deck.prefs.set` 路由读写插件数据目录下的 `ui-prefs.json`，
 * 严禁使用 localStorage。
 *
 * v0.2（规格 §3.12 / §8.2）：v0.1 的三个旧宿主内联状态条偏好（发送模式、状态条位置、自动中间条）
 * 已停止读写——这里不再有它们的行，`ui-prefs.json` 里残留的旧值静默忽略、零报错、不迁移。
 */

import * as React from 'react'
import type { AgentCatalogData, WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { AgentSelector } from '../../shared/AgentSelector.js'
import {
  PREF_KEY_LOCALE,
  type LocaleCode,
  type SharedPrefsSnapshot,
} from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'

export interface PrefsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly prefs: SharedPrefsSnapshot
  readonly busyKey: string | null
  readonly refreshing: boolean
  readonly agentCatalog?: AgentCatalogData | null
  readonly onSetDefaultAgent?: (agent: string) => Promise<boolean>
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
  agentCatalog = null,
  onSetDefaultAgent,
  workspaceOverride = null,
  onResetWorkspaceOverride,
  onReopenOnboarding,
  onManageSkills,
  bundledSkillsVersion = 'v1.3.2',
  onUpdatePref,
  onRefreshPrefs,
}: PrefsSectionProps) {
  const isZh = locale === 'zh'
  const [savingAgent, setSavingAgent] = React.useState(false)
  const globalDefaultAgent = agentCatalog?.defaultAgent || 'claude'
  const [draftAgent, setDraftAgent] = React.useState(globalDefaultAgent)

  React.useEffect(() => {
    setDraftAgent(globalDefaultAgent)
  }, [globalDefaultAgent])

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
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-spec">{tr('cfg.tabPrefs')}</span>
        <button
          type="button"
          className="ms-btn"
          data-testid="prefs-refresh-btn"
          disabled={refreshing || busyKey !== null}
          onClick={() => void onRefreshPrefs()}
        >
          {refreshing ? tr('cfg.prefsSyncing') : tr('cfg.prefsReload')}
        </button>
      </div>

      <p className="ms-muted-text ms-settings-desc">{tr('cfg.prefsDesc')}</p>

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

      <div className="ms-pref-row" data-testid="pref-default-agent-row">
        <div className="ms-pref-row-head">
          <label className="ms-pref-label" htmlFor="ms-pref-default-agent">
            {isZh ? '默认启动 Agent' : 'Default Launch Agent'}
          </label>
          <span className="ms-muted-text">
            {isZh ? '全局默认（Orca 插件设置）' : 'Global default (Orca plugin setting)'}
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
        <span className="ms-muted-text ms-pref-hint">
          {isZh
            ? '仅影响之后新发起的派发与会话，不打断运行中会话。'
            : 'Applies only to new dispatches and sessions; running sessions are not interrupted.'}
        </span>

        {workspaceOverride?.agent && (
          <div
            className="ms-callout is-warning"
            role="status"
            data-testid="pref-agent-override-callout"
          >
            <div className="ms-callout-body">
              <span className="ms-callout-text">
                {isZh
                  ? `当前工作区覆写为 ${workspaceOverride.agent}（优先于全局默认 ${globalDefaultAgent}）`
                  : `This workspace overrides Agent to ${workspaceOverride.agent} (takes precedence over global default ${globalDefaultAgent})`}
              </span>
              {onResetWorkspaceOverride && (
                <button
                  type="button"
                  className="ms-btn ms-btn-sm"
                  data-testid="pref-agent-override-reset"
                  onClick={() => void onResetWorkspaceOverride()}
                >
                  {isZh ? '恢复跟随全局' : 'Follow global'}
                </button>
              )}
            </div>
          </div>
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
