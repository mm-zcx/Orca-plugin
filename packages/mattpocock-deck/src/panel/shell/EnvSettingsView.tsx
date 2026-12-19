/**
 * src/panel/shell/EnvSettingsView.tsx —— 「环境与设置」整页次级视图壳层骨架（FS-03）
 *
 * 约定（Flow-2 提供稳定壳层骨架，Flow-4 在此基础上实装三分区业务精简）：
 *   - 保留顶栏 36px，用 36px 固定返回头（`← 返回` + 标题 + 全局刷新）替换 `.ms-tabbar`；
 *   - 内置 3 分区互斥分段控件：`env`（环境 / Checks）、`skills`（技能同步 / Skills）、`settings`（设置 / Settings）；
 *   - 三分区均通过 `hidden` 保活挂载，切换不丢滚动位与表单态；
 *   - 支持 `Esc`（非输入框且无打开内联确认条时）与返回头退出，底层 `.orca-tab-host` 恢复焦点与滚动位。
 */

import * as React from 'react'

import ChecksFeature from '../features/checks/index.js'
import SettingsFeature from '../features/settings/index.js'
import SkillsFeature from '../features/skills/index.js'
import { SkillInstallBar } from '../features/skills/skill-install.js'
import { Icon } from '../shared/icons.js'
import type { EnvSettingsSection } from '../state/store.js'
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
  const { locale, rpc, api, store, activeCwd, flashToast } = featureProps
  const isZh = locale !== 'en'
  const rootRef = React.useRef<HTMLElement | null>(null)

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
          onClick={onRefreshAll}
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
          <div className="orca-skills-wrap">
            <SkillInstallBar
              rpc={rpc}
              api={api}
              store={store}
              activeCwd={activeCwd}
              locale={locale}
              flashToast={flashToast}
              onInstalled={onSkillsInstalled}
            />
            <SkillsFeature key={skillsListEpoch} {...featureProps} />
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
