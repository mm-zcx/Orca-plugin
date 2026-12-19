/**
 * src/panel/features/settings/TemplatesSection.tsx —— 「设置 · 分组 2：动作提示词模板」（FS-09）
 *
 * 约定（FS-09）：
 *   - 默认折叠为 36px 折叠头（`默认 27 项` / `已覆盖 K/27`），深链 `filter='templates'` 自动展开；
 *   - 展开后提供 `已覆盖(K) | 核心动作 | 全部` + 搜索框 + 36–40px 单行紧凑模板项；
 *   - 全局手风琴互斥（同时最多展开/编辑 1 条模板）。
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import { Icon } from '../../shared/icons.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import {
  extractTemplatesMap,
  getOrderedTemplateIds,
  getTemplateDisplayMeta,
  resolveTemplateOverride,
  type TemplateFamilyFilter,
} from './settings-utils.js'
import { TemplateItemCard } from './TemplateItemCard.js'

export interface TemplatesSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly settings: Record<string, unknown> | null
  readonly savingId: string | null
  /** 默认折叠（FS-09）；深链 `filter='templates'` 时传 `true`。 */
  readonly defaultOpen?: boolean
  readonly onSaveTemplate: (id: PromptTemplateId, nextText: string) => Promise<boolean>
  readonly onResetTemplate: (id: PromptTemplateId) => Promise<boolean>
}

export function TemplatesSection({
  locale,
  tr,
  settings,
  savingId,
  defaultOpen = false,
  onSaveTemplate,
  onResetTemplate,
}: TemplatesSectionProps) {
  const isZh = locale === 'zh'
  const [groupOpen, setGroupOpen] = React.useState<boolean>(defaultOpen)
  const [familyFilter, setFamilyFilter] = React.useState<TemplateFamilyFilter>('actions')
  const [query, setQuery] = React.useState('')
  const [expandedId, setExpandedId] = React.useState<PromptTemplateId | null>(null)
  const [editingId, setEditingId] = React.useState<PromptTemplateId | null>(null)
  const [draftText, setDraftText] = React.useState('')
  const sectionRef = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    if (defaultOpen) {
      setGroupOpen(true)
      try {
        sectionRef.current?.scrollIntoView?.({ block: 'nearest' })
      } catch {}
    }
  }, [defaultOpen])

  const overrides = React.useMemo(() => extractTemplatesMap(settings), [settings])
  const allIds = React.useMemo(() => getOrderedTemplateIds(), [])
  const overrideCount = React.useMemo(
    () => allIds.filter((id) => resolveTemplateOverride(overrides, id) !== null).length,
    [allIds, overrides],
  )

  const visibleIds = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return allIds.filter((id) => {
      const meta = getTemplateDisplayMeta(id, locale)
      if (familyFilter === 'overridden' && resolveTemplateOverride(overrides, id) === null) return false
      if (familyFilter === 'actions' && meta.family !== 'actions') return false
      if (!q) return true
      return id.toLowerCase().includes(q) || meta.title.toLowerCase().includes(q)
    })
  }, [allIds, familyFilter, locale, overrides, query])

  const openEditor = (id: PromptTemplateId) => {
    const entry = PROMPT_TEMPLATE_DATA[id]
    const currentOverride = resolveTemplateOverride(overrides, id)
    setExpandedId(id)
    setEditingId(id)
    setDraftText(currentOverride ?? (isZh ? entry.zh : entry.en))
  }

  const toggleExpand = (id: PromptTemplateId) => {
    // 全局手风琴互斥：切开任意项预览时关闭其他展开项与编辑态
    setEditingId(null)
    setExpandedId((prev) => (prev === id ? null : id))
  }

  const handleSave = async (id: PromptTemplateId) => {
    if (!draftText.trim()) {
      if (await onResetTemplate(id)) setEditingId(null)
      return
    }
    if (await onSaveTemplate(id, draftText)) setEditingId(null)
  }

  const handleReset = async (id: PromptTemplateId) => {
    if (await onResetTemplate(id)) {
      const entry = PROMPT_TEMPLATE_DATA[id]
      setDraftText(isZh ? entry.zh : entry.en)
      setEditingId(null)
    }
  }

  const headerBadge = overrideCount > 0
    ? (isZh ? `已覆盖 ${overrideCount}/${allIds.length}` : `${overrideCount}/${allIds.length} custom`)
    : (isZh ? `默认 ${allIds.length} 项` : `Default ${allIds.length}`)

  return (
    <section
      ref={sectionRef}
      className="ms-pixel-card ms-settings-group-card ms-settings-collapsible"
      aria-label={tr('cfg.templatesTitle')}
      data-testid="prompt-templates-section"
      data-open={groupOpen ? 'true' : 'false'}
    >
      <button
        type="button"
        className="ms-settings-collapse-head"
        data-testid="templates-group-toggle"
        aria-expanded={groupOpen}
        onClick={() => setGroupOpen((prev) => !prev)}
      >
        <span className="ms-settings-collapse-left">
          <Icon name={groupOpen ? 'chevron-down' : 'chevron-right'} size={16} className="ms-settings-collapse-chevron" />
          <span className="ms-settings-card-title">{tr('cfg.templatesTitle')}</span>
        </span>
        <span className="ms-pixel-badge ms-settings-group-badge" data-testid="templates-group-badge">
          {overrideCount > 0 && <span className="ms-badge-dot is-pending" aria-hidden="true" />}
          <span>{headerBadge}</span>
        </span>
      </button>

      <div className="ms-settings-collapse-body" hidden={!groupOpen}>
        <div className="ms-tpl-toolbar">
          <div className="ms-segmented-group ms-pref-segment" role="group" aria-label={isZh ? '模板分组筛选' : 'Template filter'}>
            <button
              type="button"
              className={`ms-seg-btn ${familyFilter === 'overridden' ? 'is-active' : ''}`}
              data-testid="tpl-filter-overridden"
              aria-pressed={familyFilter === 'overridden'}
              onClick={() => setFamilyFilter('overridden')}
            >
              {isZh ? `已覆盖(${overrideCount})` : `Custom(${overrideCount})`}
            </button>
            <button
              type="button"
              className={`ms-seg-btn ${familyFilter === 'actions' ? 'is-active' : ''}`}
              data-testid="tpl-filter-actions"
              aria-pressed={familyFilter === 'actions'}
              onClick={() => setFamilyFilter('actions')}
            >
              {isZh ? '核心动作' : 'Core'}
            </button>
            <button
              type="button"
              className={`ms-seg-btn ${familyFilter === 'all' ? 'is-active' : ''}`}
              data-testid="tpl-filter-all"
              aria-pressed={familyFilter === 'all'}
              onClick={() => setFamilyFilter('all')}
            >
              {isZh ? '全部' : 'All'}
            </button>
          </div>

          <input
            type="search"
            className="ms-path-input ms-tpl-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isZh ? '搜索模板名称或 ID…' : 'Search templates…'}
            aria-label={isZh ? '搜索模板' : 'Search templates'}
            data-testid="template-filter-input"
          />
        </div>

        <div className="ms-tpl-list">
          {visibleIds.map((id) => (
            <TemplateItemCard
              key={id}
              id={id}
              locale={locale}
              overrideText={resolveTemplateOverride(overrides, id)}
              isExpanded={expandedId === id}
              isEditing={editingId === id}
              isSaving={savingId === id}
              draftText={draftText}
              onToggleExpand={() => toggleExpand(id)}
              onStartEdit={() => openEditor(id)}
              onCancelEdit={() => setEditingId(null)}
              onDraftChange={setDraftText}
              onSave={() => handleSave(id)}
              onReset={() => handleReset(id)}
            />
          ))}
          {visibleIds.length === 0 && (
            <div className="ms-muted-text" data-testid="tpl-empty-filter">
              {familyFilter === 'overridden' && !query.trim()
                ? (isZh ? '当前尚未自定义任何提示词模板。' : 'No custom template overrides yet.')
                : (isZh ? '没有匹配的动作模板。' : 'No matching templates.')}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
