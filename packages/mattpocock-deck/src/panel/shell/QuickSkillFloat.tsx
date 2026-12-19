/**
 * src/panel/shell/QuickSkillFloat.tsx —— 27 技能速选浮层（Spec §3.9 / §7.5 #1）
 *
 * 硬约束：
 *   - 单一真源：从 `src/shared/matt-skills.ts` (`SKILLS`) 列出全部 27 个随包技能，配双语简介 (`tr('skilldesc.<name>')`)；
 *   - 零嵌套纵向滚动：挂载在 `.ms-main` 单滚动流内（顶部筛选框 sticky 吸顶），零额外 `overflow-y: auto`；
 *   - 完整键盘交互：`ArrowUp` / `ArrowDown` / `Home` / `End` / `Enter` 立即快发 `/<skill-name>` / `Esc` 关闭；
 *   - 选中技能即刻经 Quick Dispatch 派发单行 `/<skill-name>`（T3a / T1）。
 */

import * as React from 'react'
import { Icon } from '../shared/icons.js'

import { SKILLS, type MattSkillImportance } from '../../shared/matt-skills.js'
import type { LocaleCode } from '../state/shared-prefs.js'
import type { TranslateFn } from './i18n.js'

export interface QuickSkillEntry {
  readonly name: string
  readonly command: string
  readonly importance: MattSkillImportance
  readonly summary: string
}

/** 从 `SKILLS` 单一真源生成全部 27 条技能速选列表并按关键词过滤。 */
export function filterQuickSkills(query: string, tr: TranslateFn): QuickSkillEntry[] {
  const q = String(query || '').trim().toLowerCase()
  const out: QuickSkillEntry[] = []
  for (const item of SKILLS) {
    const command = `/${item.name}`
    const summary = tr(`skilldesc.${item.name}`)
    if (
      !q
      || item.name.toLowerCase().includes(q)
      || command.toLowerCase().includes(q)
      || summary.toLowerCase().includes(q)
    ) {
      out.push({
        name: item.name,
        command,
        importance: item.importance,
        summary,
      })
    }
  }
  return out
}

export interface QuickSkillFloatProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly onSelectSkill: (skillName: string) => void
  readonly onClose: () => void
}

export function QuickSkillFloat({
  locale,
  tr,
  onSelectSkill,
  onClose,
}: QuickSkillFloatProps): React.ReactElement {
  const isZh = locale !== 'en'
  // 文案走词表（config/copy/uifit.yaml 的 shell.quickSkill.*），没有 tr 时退回中英内置字面量
  const tk = (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en)
  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const listRef = React.useRef<HTMLDivElement | null>(null)

  const filtered = React.useMemo(() => filterQuickSkills(query, tr), [query, tr])

  React.useEffect(() => {
    setActiveIndex(0)
  }, [query])

  React.useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const safeIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1
  const activeItem = safeIndex >= 0 ? filtered[safeIndex] : null

  const scrollActiveIntoView = React.useCallback((index: number) => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-skill-index="${index}"]`)
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' })
    }
  }, [])

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLElement>) => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      onClose()
      return
    }
    if (filtered.length === 0) return
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      const next = (safeIndex + 1) % filtered.length
      setActiveIndex(next)
      scrollActiveIntoView(next)
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      const next = (safeIndex - 1 + filtered.length) % filtered.length
      setActiveIndex(next)
      scrollActiveIntoView(next)
    } else if (ev.key === 'Home') {
      ev.preventDefault()
      setActiveIndex(0)
      scrollActiveIntoView(0)
    } else if (ev.key === 'End') {
      ev.preventDefault()
      const last = filtered.length - 1
      setActiveIndex(last)
      scrollActiveIntoView(last)
    } else if (ev.key === 'Enter' && activeItem) {
      ev.preventDefault()
      onSelectSkill(activeItem.name)
    }
  }

  return (
    <section
      className="ms-quick-skill-float"
      role="dialog"
      aria-label={isZh ? '技能速选' : 'Run Skill Quick-Pick'}
      data-testid="quick-skill-float"
      onKeyDown={handleKeyDown}
    >
      <div className="ms-quick-skill-header">
        <div className="ms-quick-skill-title-row">
          <h2 className="ms-quick-skill-title">
            {isZh ? `技能速选 (${filtered.length}/${SKILLS.length})` : `Run Skill (${filtered.length}/${SKILLS.length})`}
          </h2>
          <button
            type="button"
            className="ms-btn is-ghost is-icon is-sm"
            data-testid="quick-skill-close-btn"
            aria-label={tk('shell.quickSkill.close', '关闭', 'Close')}
            title={tk('shell.quickSkill.closeTitle', '关闭 (Esc)', 'Close (Esc)')}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          className="ms-path-input ms-quick-skill-input"
          data-testid="quick-skill-filter-input"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls="ms-quick-skill-listbox"
          aria-activedescendant={activeItem ? `ms-quick-skill-opt-${activeItem.name}` : undefined}
          aria-label={isZh ? '筛选技能名称或简介' : 'Filter skills by name or summary'}
          placeholder={isZh ? '输入技能名或关键词，↑↓ 选择，Enter 快发…' : 'Type skill name or keyword, ↑↓ move, Enter run…'}
          value={query}
          onChange={(ev) => setQuery(ev.target.value)}
        />
      </div>

      {filtered.length === 0 ? (
        <div className="ms-quick-skill-empty" data-testid="quick-skill-empty">
          <p className="ms-muted-text">{tr('sd.emptyFilter')}</p>
          <button
            type="button"
            className="ms-btn is-sm"
            data-testid="quick-skill-reset-btn"
            onClick={() => setQuery('')}
          >
            {tr('sd.resetFilter')}
          </button>
        </div>
      ) : (
        <div
          ref={listRef}
          id="ms-quick-skill-listbox"
          className="ms-quick-skill-list"
          role="listbox"
          aria-label={isZh ? '内置技能列表' : 'Bundled skills'}
          data-testid="quick-skill-list"
        >
          {filtered.map((item, idx) => {
            const isActive = idx === safeIndex
            return (
              <button
                key={item.name}
                id={`ms-quick-skill-opt-${item.name}`}
                type="button"
                role="option"
                aria-selected={isActive}
                className={`ms-quick-skill-item${isActive ? ' is-active' : ''}`}
                data-testid={`quick-skill-item-${item.name}`}
                data-skill-name={item.name}
                data-skill-index={String(idx)}
                data-importance={item.importance}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => onSelectSkill(item.name)}
              >
                <span className="ms-quick-skill-item-top">
                  <span className="ms-skills-dot" data-importance={item.importance} aria-hidden="true" />
                  <span className="ms-quick-skill-cmd">{item.command}</span>
                </span>
                <span className="ms-quick-skill-desc">{item.summary}</span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
