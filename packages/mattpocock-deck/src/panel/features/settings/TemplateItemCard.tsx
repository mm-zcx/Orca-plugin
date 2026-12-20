/**
 * src/panel/features/settings/TemplateItemCard.tsx —— 单行 36–40px 紧凑动作提示词模板项与展开预览/编辑器（FS-09）
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import { getTemplateDisplayMeta } from './settings-utils.js'

export interface TemplateItemCardProps {
  readonly id: PromptTemplateId
  readonly locale: LocaleCode
  readonly overrideText: string | null
  readonly isExpanded: boolean
  readonly isEditing: boolean
  readonly isSaving: boolean
  readonly draftText: string
  readonly onToggleExpand: () => void
  readonly onStartEdit: () => void
  readonly onCancelEdit: () => void
  readonly onDraftChange: (text: string) => void
  readonly onSave: () => Promise<void>
  readonly onReset: () => Promise<void>
}

export function TemplateItemCard({
  id,
  locale,
  overrideText,
  isExpanded,
  isEditing,
  isSaving,
  draftText,
  onToggleExpand,
  onStartEdit,
  onCancelEdit,
  onDraftChange,
  onSave,
  onReset,
}: TemplateItemCardProps) {
  const isZh = locale === 'zh'
  const [showDefaultOnly, setShowDefaultOnly] = React.useState(false)
  const entry = PROMPT_TEMPLATE_DATA[id]
  const meta = getTemplateDisplayMeta(id, locale)
  const defaultText = isZh ? entry.zh : entry.en
  const detailsVisible = isExpanded || isEditing

  return (
    <article
      className={`ms-tpl-card ms-tpl-compact-row${detailsVisible ? ' is-open' : ''}`}
      data-testid={`tpl-item-${id}`}
    >
      <div className="ms-tpl-row-head">
        <div className="ms-tpl-row-identity">
          <span
            className={`ms-badge-dot ${overrideText ? 'is-pending' : 'is-ready'}`}
            title={overrideText ? (isZh ? '已覆盖' : 'Custom') : (isZh ? '默认' : 'Default')}
            aria-label={overrideText ? (isZh ? '已覆盖' : 'Custom') : (isZh ? '默认' : 'Default')}
            data-testid={`tpl-state-${id}`}
          />
          <span className="ms-tpl-title" title={`${meta.title} (${id})`}>
            {meta.title}
          </span>
          {overrideText && (
            <span className="ms-tpl-custom-tag">{isZh ? '已覆盖' : 'Custom'}</span>
          )}
        </div>

        <div className="ms-tpl-actions">
          <button
            type="button"
            className="ms-btn is-ghost"
            aria-expanded={isExpanded}
            data-testid={`tpl-preview-${id}`}
            onClick={() => {
              setShowDefaultOnly(false)
              onToggleExpand()
            }}
          >
            {isExpanded && !isEditing ? (isZh ? '收起' : 'Hide') : (isZh ? '查看' : 'View')}
          </button>
          <button
            type="button"
            className="ms-btn is-ghost"
            data-testid={`tpl-edit-${id}`}
            onClick={onStartEdit}
          >
            {isZh ? '编辑' : 'Edit'}
          </button>
          {overrideText && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid={`tpl-reset-${id}`}
              onClick={() => void onReset()}
            >
              {isZh ? '恢复' : 'Reset'}
            </button>
          )}
        </div>
      </div>

      {/* FS-09：技术 ID / 版本与 {var} 占位符移入展开预览或编辑器内，收起态保持单行 36–40px */}
      {detailsVisible && (
        <div className="ms-tpl-expanded-meta" data-testid={`tpl-meta-${id}`}>
          <span className="ms-tpl-meta">{id} · v{entry.version}</span>
          {entry.placeholders.length > 0 && (
            <span className="ms-tpl-vars">
              {isZh ? '占位符：' : 'Vars: '}
              {entry.placeholders.map((p) => `{${p}}`).join(', ')}
            </span>
          )}
        </div>
      )}

      {isExpanded && !isEditing && (
        <div className="ms-tpl-preview-wrap">
          {overrideText && (
            <div className="ms-action-row">
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid={`tpl-toggle-default-${id}`}
                onClick={() => setShowDefaultOnly((prev) => !prev)}
              >
                {showDefaultOnly
                  ? (isZh ? '查看已保存覆盖' : 'Show Saved Override')
                  : (isZh ? `查看${locale.toUpperCase()}默认文案` : `Show ${locale.toUpperCase()} Default`)}
              </button>
            </div>
          )}
          <pre className="ms-tpl-preview" data-testid={`tpl-preview-body-${id}`}>
            {overrideText && !showDefaultOnly ? overrideText : defaultText}
          </pre>
        </div>
      )}

      {isEditing && (
        <div className="ms-tpl-editor">
          <textarea
            className="ms-textarea ms-tpl-textarea"
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            aria-label={isZh ? `编辑 ${id} 模板` : `Edit ${id} template`}
            data-testid={`tpl-textarea-${id}`}
          />
          <div className="ms-action-row ms-tpl-editor-actions">
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid={`tpl-save-${id}`}
              disabled={isSaving}
              onClick={() => void onSave()}
            >
              {isSaving ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存覆盖' : 'Save Override')}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid={`tpl-fill-default-${id}`}
              disabled={isSaving}
              onClick={() => onDraftChange(defaultText)}
            >
              {isZh ? '填入默认文案' : 'Fill Default'}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid={`tpl-cancel-${id}`}
              disabled={isSaving}
              onClick={onCancelEdit}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </article>
  )
}
