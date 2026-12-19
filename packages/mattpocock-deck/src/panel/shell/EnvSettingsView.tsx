/**
 * src/panel/shell/EnvSettingsView.tsx —— 「环境与设置」整页次级视图（FS-03 / FS-08 / FS-09 / FS-18）
 *
 * 三分区收口：
 *   - 保留顶栏 36px，用 36px 固定返回头（`← 返回` + 标题 + 全局刷新）替换 `.ms-tabbar`；
 *   - `env`（环境 / Checks）：折叠单行后端 + 检查链单卡 + Orca 环境体检 + 全界面唯一「重开引导」；
 *   - `skills`（技能同步 / Skills）：去重只读 `AgentReadinessCard` + 完整迁入的 `SkillInstallBar`（C7）；
 *   - `settings`（设置 / Settings）：3 紧凑分组（无冗余「全部」Tab、无 `LocalSettingsCard`、无重复刷新钮）；
 *   - 三分区均通过 `hidden` 保活挂载，切换不丢滚动位与表单态；支持 `Esc` 退出并恢复底层焦点。
 */

import * as React from 'react'

import type { AgentSkillReadinessData } from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { AgentReadinessCard } from '../features/checks/AgentReadinessCard.js'
import ChecksFeature from '../features/checks/index.js'
import SettingsFeature from '../features/settings/index.js'
import { SkillInstallBar } from '../features/skills/skill-install.js'
import { Icon } from '../shared/icons.js'
import { PREF_KEY_SKILL_LANG, parseSkillLangPref } from '../state/shared-prefs.js'
import { useClientStore, type EnvSettingsSection } from '../state/store.js'
import type { FeatureTabProps } from './feature-props.js'
import { isEditableElement } from './shell-parts.js'

export interface EnvSettingsViewProps {
  readonly section: EnvSettingsSection
  readonly anchor?: string | null
  readonly skillsListEpoch: number
  readonly featureProps: FeatureTabProps
  readonly onSelectSection: (section: EnvSettingsSection) => void
  readonly onBack: () => void
  readonly onRefreshAll: () => void
  readonly onSkillsInstalled: () => void
}

const SECTIONS: ReadonlyArray<{
  readonly id: EnvSettingsSection
  readonly zh: string
  readonly en: string
}> = [
  { id: 'env', zh: '环境', en: 'Checks' },
  { id: 'skills', zh: '技能同步', en: 'Skills' },
  { id: 'settings', zh: '设置', en: 'Settings' },
]

export function EnvSettingsView({
  section,
  anchor,
  skillsListEpoch,
  featureProps,
  onSelectSection,
  onBack,
  onRefreshAll,
  onSkillsInstalled,
}: EnvSettingsViewProps): React.ReactElement {
  const {
    locale,
    rpc,
    api,
    host,
    store,
    activeCwd,
    flashToast,
    agentCatalog,
    agentSkillReadiness,
    onRefreshAgentSkillReadiness,
    onRefreshAgentCatalog,
    workspaceOverride,
    onResetWorkspaceOverride,
  } = featureProps
  const isZh = locale !== 'en'
  const rootRef = React.useRef<HTMLElement | null>(null)
  const mountedRef = React.useRef<boolean>(true)
  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd

  const skillLangPref = useClientStore(store, (s) => parseSkillLangPref(s.view.prefsEntries[PREF_KEY_SKILL_LANG]))

  const [localReadiness, setLocalReadiness] = React.useState<AgentSkillReadinessData | null>(null)
  const [readinessLoading, setReadinessLoading] = React.useState<boolean>(false)
  const [readinessError, setReadinessError] = React.useState<string | null>(null)
  const [agentSyncing, setAgentSyncing] = React.useState<boolean>(false)
  const readinessSeqRef = React.useRef<number>(0)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const effectiveReadiness = agentSkillReadiness ?? localReadiness

  const refreshReadiness = React.useCallback(async (): Promise<void> => {
    const seq = ++readinessSeqRef.current
    setReadinessLoading(true)
    setReadinessError(null)
    try {
      const next = onRefreshAgentSkillReadiness
        ? await onRefreshAgentSkillReadiness()
        : await rpc.invoke('deck.skills.agentReadiness', activeCwdRef.current ? { cwd: activeCwdRef.current } : {})
      if (!mountedRef.current || seq !== readinessSeqRef.current) return
      if (next) setLocalReadiness(next)
    } catch (err) {
      if (!mountedRef.current || seq !== readinessSeqRef.current) return
      setReadinessError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === readinessSeqRef.current) {
        setReadinessLoading(false)
      }
    }
  }, [onRefreshAgentSkillReadiness, rpc])

  React.useEffect(() => {
    if (section !== 'skills') return
    void refreshReadiness()
  }, [section, activeCwd, skillLangPref, skillsListEpoch, refreshReadiness])

  const handleSyncAgentSkills = React.useCallback(async (skills: readonly string[]): Promise<void> => {
    if (agentSyncing || skills.length === 0) return
    setAgentSyncing(true)
    setReadinessError(null)
    try {
      const res = await rpc.invoke('deck.skills.install', {
        skills: [...skills],
        targetId: 'global-shared',
        ...(activeCwdRef.current ? { cwd: activeCwdRef.current } : {}),
        ...(skillLangPref ? { lang: skillLangPref } : {}),
        overwrite: false,
        updateOutdated: true,
      }, { timeoutMs: 60_000 })
      if (!mountedRef.current) return
      await refreshReadiness()
      onSkillsInstalled()
      const syncedCount = (res.syncedAgents ?? []).reduce(
        (acc, a) => acc + a.linkedSkills.length + a.migratedSkills.length,
        0,
      )
      if (res.ok && res.failed.length === 0) {
        flashToast(
          isZh
            ? `已同步共享技能（写入 ${res.copiedSkills.length + res.updatedSkills.length}、建链/迁移 ${syncedCount}）`
            : `Synced shared skills (written ${res.copiedSkills.length + res.updatedSkills.length}, linked/migrated ${syncedCount})`,
          'success',
        )
      } else {
        flashToast(
          isZh
            ? `技能同步完成，含 ${res.failed.length} 项失败`
            : `Skill sync finished with ${res.failed.length} error(s)`,
          'warning',
        )
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setReadinessError(msg)
      flashToast(msg, 'danger')
    } finally {
      if (mountedRef.current) setAgentSyncing(false)
    }
  }, [agentSyncing, flashToast, isZh, onSkillsInstalled, refreshReadiness, rpc, skillLangPref])

  const handleCopySnippet = React.useCallback(async (snippet: string): Promise<void> => {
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
        ? (isZh ? '已复制 Hermes 配置片段' : 'Copied Hermes config snippet')
        : (isZh ? '复制失败，请手动选中复制' : 'Copy failed — please copy manually'),
      copied ? 'success' : 'warning',
    )
  }, [flashToast, host, isZh])

  React.useEffect(() => {
    if (typeof document === 'undefined') return
    const handleKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return
      if (isEditableElement(ev.target)) return
      if (rootRef.current?.querySelector('[role="alertdialog"]')) return
      ev.preventDefault()
      onBack()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onBack])

  return (
    <section
      ref={rootRef}
      className="ms-env-settings-view"
      data-testid="env-settings-view"
      data-section={section}
      data-anchor={anchor || undefined}
      aria-label={isZh ? '环境与设置' : 'Environment & Settings'}
    >
      <div className="ms-env-settings-header" data-testid="env-settings-header">
        <button
          type="button"
          className="ms-btn is-ghost is-sm ms-env-settings-back"
          data-testid="env-settings-back-btn"
          onClick={onBack}
        >
          <Icon name="arrow-left" size={16} />
          <span>{isZh ? '返回' : 'Back'}</span>
        </button>

        <h1 className="ms-env-settings-title">
          {isZh ? '环境与设置' : 'Environment & Settings'}
        </h1>

        <button
          type="button"
          className="ms-btn is-ghost is-icon ms-env-settings-refresh"
          data-testid="env-settings-refresh-btn"
          aria-label={isZh ? '刷新环境与设置' : 'Refresh environment & settings'}
          title={isZh ? '刷新环境与设置' : 'Refresh environment & settings'}
          onClick={() => {
            onRefreshAll()
            void refreshReadiness()
          }}
        >
          <Icon name="refresh-cw" size={16} />
        </button>
      </div>

      <div
        className="ms-segmented-group ms-env-settings-tabs"
        role="tablist"
        aria-label={isZh ? '环境与设置分区' : 'Environment & Settings sections'}
        data-testid="env-settings-tabs"
      >
        {SECTIONS.map((item) => {
          const active = section === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`ms-seg-btn ms-env-settings-tab${active ? ' is-active' : ''}`}
              data-testid={`env-settings-tab-${item.id}`}
              data-env-section={item.id}
              onClick={() => onSelectSection(item.id)}
            >
              {isZh ? item.zh : item.en}
            </button>
          )
        })}
      </div>

      <div className="ms-env-settings-body">
        <div
          className="ms-env-settings-pane"
          data-testid="env-settings-pane-env"
          hidden={section !== 'env'}
        >
          <ChecksFeature {...featureProps} />
        </div>

        <div
          className="ms-env-settings-pane"
          data-testid="env-settings-pane-skills"
          hidden={section !== 'skills'}
        >
          <div className="orca-skills-wrap ms-env-skills-pane">
            <AgentReadinessCard
              locale={locale}
              agentCatalog={agentCatalog ?? null}
              readiness={effectiveReadiness}
              loading={readinessLoading}
              syncing={agentSyncing}
              error={readinessError}
              workspaceOverride={workspaceOverride}
              onOpenSettings={() => onSelectSection('settings')}
              onResetWorkspaceOverride={onResetWorkspaceOverride
                ? async () => {
                    await onResetWorkspaceOverride()
                    await onRefreshAgentCatalog?.()
                    await refreshReadiness()
                  }
                : undefined}
              onRefresh={() => {
                void onRefreshAgentCatalog?.()
                void refreshReadiness()
              }}
              onSyncSkills={handleSyncAgentSkills}
              onCopySnippet={handleCopySnippet}
            />
            <SkillInstallBar
              key={skillsListEpoch}
              rpc={rpc}
              api={api}
              store={store}
              activeCwd={activeCwd}
              locale={locale}
              flashToast={flashToast}
              defaultOpen={true}
              onInstalled={() => {
                void refreshReadiness()
                onSkillsInstalled()
              }}
            />
          </div>
        </div>

        <div
          className="ms-env-settings-pane"
          data-testid="env-settings-pane-settings"
          hidden={section !== 'settings'}
        >
          <SettingsFeature {...featureProps} />
        </div>
      </div>
    </section>
  )
}
