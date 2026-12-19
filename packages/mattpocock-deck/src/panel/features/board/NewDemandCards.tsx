/**
 * src/panel/features/board/NewDemandCards.tsx —— 新建需求内联双卡（Spec §7.5 #2 & #7 / §7.7）
 *
 * 硬约束：
 *   - 全部模板正文均动态来自生成的 `prompt-data.ts`（经 `renderPrompt`：`newWayfinder` / `newSpec` / `newBugWayfinder`），零硬编码提示词副本；
 *   - 标题行（`.ms-demand-name`，12px / 600）只放标题、绝不放命令徽章；首步命令由 `.ms-chain-token.is-lead`（`var(--ms-link-fg)`）承载；
 *   - 链路按 `.ms-chain-step`（`display: inline-block; white-space: nowrap`）不可切断渲染，换行只发生在箭头边界，绝不词内折断；
 *   - `@container ms-shell (max-width: 359px)` 单列堆叠（卡高 ≤ 78px），`>= 360px` 双列并排；
 *   - 文本框自动增高（`resize: none; overflow: hidden`），零嵌套纵向滚动；
 *   - 底栏主按钮 + 下拉菜单（Portal 至 `#dropdown-layer`，6px 钳制与 Esc 归还焦点）。
 */

import * as React from 'react'
import { createPortal } from 'react-dom'

import type { LocaleCode } from '../../state/shared-prefs.js'
import type { DeliverPromptOptions, DeliverWorktreeMeta, PromptDeliveryOutcome } from '../../shell/feature-props.js'
import type { PromptTemplateId, RenderPromptFn } from '../../shell/i18n.js'
import { clampDropdownPosition, DROPDOWN_MAX_HEIGHT, type DropdownCoords } from '../../shared/SplitDispatchButton.js'
import { Icon } from '../../shared/icons.js'

export type DemandFlowId = 'explore' | 'implement' | 'bug'
export type DualCardFlowId = 'explore' | 'implement'

export interface DemandCardDef {
  readonly id: DualCardFlowId
  readonly templateId: PromptTemplateId
  readonly nameZh: string
  readonly nameEn: string
  readonly descZh: string
  readonly descEn: string
  readonly chainZh: readonly string[]
  readonly chainEn: readonly string[]
}

export const DEMAND_TEMPLATE_IDS: Readonly<Record<DemandFlowId, PromptTemplateId>> = Object.freeze({
  explore: 'newWayfinder',
  implement: 'newSpec',
  bug: 'newBugWayfinder',
})

export const DEMAND_CARDS: readonly DemandCardDef[] = Object.freeze([
  Object.freeze({
    id: 'explore',
    templateId: 'newWayfinder',
    nameZh: '探索流程',
    nameEn: 'Explore Flow',
    descZh: '模糊想法先画决策地图，拆解调研/原型/追问',
    descEn: 'Map fuzzy ideas: research, prototype & questions',
    chainZh: Object.freeze(['/wayfinder', '调研/原型', '/to-spec']),
    chainEn: Object.freeze(['/wayfinder', 'Research/Proto', '/to-spec']),
  }),
  Object.freeze({
    id: 'implement',
    templateId: 'newSpec',
    nameZh: '实施流程',
    nameEn: 'Implement Flow',
    descZh: '明确需求直接出计划、验收规格与工单',
    descEn: 'Clear scope: align, write spec & split tickets',
    chainZh: Object.freeze(['/grill-with-docs', '/to-spec', '/to-tickets']),
    chainEn: Object.freeze(['/grill-with-docs', '/to-spec', '/to-tickets']),
  }),
])

export const DEMAND_SECTION_HEADING = '## 需求描述'

/** Spec §3.11 AUD-17：仓库路径/标识包反引号，防止正文出现裸 @owner/repo 误触 team-agent-router。 */
export function formatRepoForPrompt(repo: string): string {
  const clean = String(repo || '').trim()
  if (!clean) return ''
  return clean.startsWith('`') && clean.endsWith('`') ? clean : `\`${clean}\``
}

/**
 * 动态从生成的 `prompt-data.ts`（经 `renderPrompt`）组装新建需求提示词，并将用户输入追加至 `## 需求描述` 节。
 * 描述为空时附带 `【…】` 占位符，确保 Step 0 分类器与 Confirm Dispatch 准确选中待填区间。
 */
export function buildDemandPrompt(options: {
  readonly flow: DemandFlowId
  readonly locale: LocaleCode
  readonly renderPrompt: RenderPromptFn
  readonly repo: string
  readonly description: string
}): string {
  const templateId = DEMAND_TEMPLATE_IDS[options.flow]
  const base = options.renderPrompt(templateId, { repo: formatRepoForPrompt(options.repo) }).trimEnd()
  const desc = options.description.trim()
  if (!desc) {
    const placeholder = options.locale === 'en'
      ? '【Describe the requirement or bug here】'
      : '【请在此描述想解决的问题或目标】'
    return `${base}\n\n${DEMAND_SECTION_HEADING}\n${placeholder}`
  }
  return `${base}\n\n${DEMAND_SECTION_HEADING}\n${desc}`
}

export function demandPrimaryLabel(flow: DemandFlowId, locale: LocaleCode): string {
  const isZh = locale !== 'en'
  if (flow === 'implement') return isZh ? '开始实施' : 'Start Implement'
  if (flow === 'bug') return isZh ? '报告缺陷' : 'Report Bug'
  return isZh ? '开始探索' : 'Start Explore'
}

export interface NewDemandCardsProps {
  readonly locale: LocaleCode
  readonly activeCwd: string
  readonly renderPrompt: RenderPromptFn
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly onClose: () => void
  readonly onOpenCreate?: () => void
  readonly defaultFlow?: DemandFlowId | null
  readonly worktreeMeta?: DeliverWorktreeMeta | null
}

const TEXTAREA_MIN_HEIGHT_PX = 66

function resizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  const next = Math.max(TEXTAREA_MIN_HEIGHT_PX, el.scrollHeight)
  el.style.height = `${next}px`
}

export function NewDemandCards({
  locale,
  activeCwd,
  renderPrompt,
  onDeliverPrompt,
  onClose,
  onOpenCreate,
  defaultFlow = 'explore',
  worktreeMeta = null,
}: NewDemandCardsProps): React.ReactElement {
  const isZh = locale !== 'en'
  const [selectedFlow, setSelectedFlow] = React.useState<DemandFlowId | null>(defaultFlow)
  const [description, setDescription] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [menuCoords, setMenuCoords] = React.useState<DropdownCoords>({ top: -9999, left: -9999, flipped: false, maxHeight: DROPDOWN_MAX_HEIGHT })

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const caretRef = React.useRef<HTMLButtonElement | null>(null)
  const menuRef = React.useRef<HTMLDivElement | null>(null)
  const focusFirstMenuItemRef = React.useRef(false)

  React.useLayoutEffect(() => {
    resizeTextarea(textareaRef.current)
  }, [description, selectedFlow])

  const closeMenu = React.useCallback((restoreFocus: boolean) => {
    setMenuOpen(false)
    if (restoreFocus) {
      caretRef.current?.focus()
    }
  }, [])

  const updateMenuPosition = React.useCallback(() => {
    const anchorEl = caretRef.current
    const menuEl = menuRef.current
    if (!anchorEl || !menuEl || typeof window === 'undefined') return
    const anchorRect = anchorEl.getBoundingClientRect()
    const menuRect = menuEl.getBoundingClientRect()
    const next = clampDropdownPosition(
      anchorRect,
      { width: menuRect.width || 220, height: menuRect.height || 80 },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setMenuCoords(next)
  }, [])

  React.useLayoutEffect(() => {
    if (!menuOpen) return
    updateMenuPosition()
    if (focusFirstMenuItemRef.current) {
      focusFirstMenuItemRef.current = false
      const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      first?.focus()
    }
  }, [menuOpen, updateMenuPosition])

  React.useEffect(() => {
    if (!menuOpen || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (ev: Event) => {
      const target = ev.target as Node | null
      if (target && (menuRef.current?.contains(target) || caretRef.current?.contains(target))) return
      closeMenu(false)
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        closeMenu(true)
      }
    }
    const onScrollOrResize = () => updateMenuPosition()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [closeMenu, menuOpen, updateMenuPosition])

  const dispatchWith = async (mode: 'quick' | 'worktree' | 'confirm'): Promise<void> => {
    if (!selectedFlow || busy) return
    const prompt = buildDemandPrompt({
      flow: selectedFlow,
      locale,
      renderPrompt,
      repo: activeCwd,
      description,
    })
    const emptyDesc = description.trim().length === 0
    const title = demandPrimaryLabel(selectedFlow, locale)
    const opts: DeliverPromptOptions = {
      title,
      label: title,
      cwd: activeCwd || undefined,
      actionKey: `new-demand:${selectedFlow}`,
      ...(mode === 'confirm' || emptyDesc
        ? { forceConfirm: true, mode: 'new-session' }
        : mode === 'worktree'
          ? { strategy: 'ticket-worktree', mode: 'new-session' }
          : { strategy: 'new-terminal', forceNewTerminal: true, mode: 'new-session' }),
    }
    setBusy(true)
    try {
      const outcome = await onDeliverPrompt(prompt, opts)
      if (outcome.ok) {
        setDescription('')
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }

  const handlePrimaryClick = (ev: React.MouseEvent<HTMLButtonElement>) => {
    if (ev.shiftKey) {
      void dispatchWith('confirm')
      return
    }
    void dispatchWith('quick')
  }

  const handlePrimaryContextMenu = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.preventDefault()
    void dispatchWith('confirm')
  }

  const handleCaretKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>) => {
    if (ev.key === 'ArrowDown' || ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      if (!menuOpen) {
        focusFirstMenuItemRef.current = true
        setMenuOpen(true)
      }
    } else if (ev.key === 'Escape' && menuOpen) {
      ev.preventDefault()
      closeMenu(true)
    }
  }

  const handleMenuKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
    if (items.length === 0) return
    const idx = items.findIndex((el) => el === document.activeElement)
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      items[(idx + 1 + items.length) % items.length]?.focus()
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      items[(idx - 1 + items.length) % items.length]?.focus()
    } else if (ev.key === 'Home') {
      ev.preventDefault()
      items[0]?.focus()
    } else if (ev.key === 'End') {
      ev.preventDefault()
      items[items.length - 1]?.focus()
    } else if (ev.key === 'Escape') {
      ev.preventDefault()
      closeMenu(true)
    }
  }

  const dropdownPortalTarget = typeof document !== 'undefined'
    ? (document.getElementById('dropdown-layer') ?? document.body)
    : null

  const primaryLabel = selectedFlow ? demandPrimaryLabel(selectedFlow, locale) : ''

  return (
    <section
      className="ms-demand-panel"
      aria-label={isZh ? '新建需求' : 'New Demand'}
      data-testid="new-demand-panel"
      data-selected-flow={selectedFlow ?? ''}
    >
      <div className="ms-demand-header">
        <span className="ms-demand-heading">
          {isZh ? '新建需求 · 选路直发' : 'New Demand · Pick a Flow'}
        </span>
        <div className="ms-demand-header-actions">
          {onOpenCreate && (
            <button
              type="button"
              className="ms-btn is-ghost is-sm ms-demand-manual-btn"
              data-testid="board-open-create-btn"
              onClick={onOpenCreate}
            >
              {isZh ? '手动建票' : 'Manual ticket'}
            </button>
          )}
          <button
            type="button"
            className="ms-btn is-ghost is-icon is-sm ms-demand-close-btn"
            data-testid="new-demand-close-btn"
            aria-label={isZh ? '收起新建需求' : 'Close New Demand'}
            title={isZh ? '收起新建需求' : 'Close New Demand'}
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      </div>

      <div
        className="ms-demand-grid"
        role="radiogroup"
        aria-label={isZh ? '选择需求流程' : 'Choose demand flow'}
        data-testid="demand-dual-grid"
        onKeyDown={(ev) => {
          if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(ev.key)) return
          const buttons = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
          const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
          if (idx < 0 || buttons.length === 0) return
          ev.preventDefault()
          const delta = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : -1
          const nextIdx = (idx + delta + buttons.length) % buttons.length
          const nextCard = DEMAND_CARDS[nextIdx]
          if (nextCard) {
            setSelectedFlow(nextCard.id)
            buttons[nextIdx]?.focus()
          }
        }}
      >
        {DEMAND_CARDS.map((card) => {
          const selected = selectedFlow === card.id
          const chain = isZh ? card.chainZh : card.chainEn
          return (
            <button
              key={card.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`ms-demand-card${selected ? ' is-selected' : ''}`}
              data-testid={`demand-card-${card.id}`}
              data-template-id={card.templateId}
              onClick={() => setSelectedFlow(card.id)}
            >
              <span className="ms-demand-name">{isZh ? card.nameZh : card.nameEn}</span>
              <span className="ms-demand-desc">{isZh ? card.descZh : card.descEn}</span>
              <span className="ms-demand-chain">
                {chain.map((token, idx) => (
                  <span key={token} className="ms-chain-step">
                    <span className={`ms-chain-token${idx === 0 ? ' is-lead' : ''}`}>{token}</span>
                    {idx < chain.length - 1 && (
                      <span className="ms-chain-arrow" aria-hidden="true">→</span>
                    )}
                  </span>
                ))}
              </span>
            </button>
          )
        })}
      </div>

      <div className="ms-demand-secondary-row">
        <button
          type="button"
          className={`ms-demand-bug-link${selectedFlow === 'bug' ? ' is-selected' : ''}`}
          data-testid="demand-card-bug"
          data-template-id={DEMAND_TEMPLATE_IDS.bug}
          aria-pressed={selectedFlow === 'bug'}
          onClick={() => setSelectedFlow('bug')}
        >
          {isZh ? '或：报告 BUG 缺陷' : 'Or: Report a BUG'}
        </button>
      </div>

      {selectedFlow !== null && (
        <div className="ms-demand-compose" data-testid="new-demand-compose">
          <label className="ms-sr-only" htmlFor="ms-new-demand-textarea">
            {isZh ? '需求描述' : 'Requirement description'}
          </label>
          <textarea
            ref={textareaRef}
            id="ms-new-demand-textarea"
            className="ms-demand-textarea"
            data-testid="new-demand-textarea"
            rows={3}
            value={description}
            placeholder={isZh ? '描述想解决的问题或目标…' : 'Describe the problem or goal to solve…'}
            onChange={(ev) => {
              setDescription(ev.target.value)
              resizeTextarea(ev.target)
            }}
          />

          <div className="ms-demand-footer">
            <div className="ms-split-actions" data-split-control="true">
              <button
                type="button"
                className="ms-btn is-primary ms-split-primary"
                data-testid="demand-dispatch-btn"
                disabled={busy}
                onClick={handlePrimaryClick}
                onContextMenu={handlePrimaryContextMenu}
              >
                <span className="ms-split-icon" aria-hidden="true"><Icon name="play" size={16} /></span>
                <span>{primaryLabel}</span>
              </button>
              <button
                ref={caretRef}
                type="button"
                className="ms-btn ms-split-caret"
                data-testid="demand-dispatch-caret"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={isZh ? '更多派发选项' : 'More dispatch options'}
                disabled={busy}
                onClick={() => setMenuOpen((prev) => !prev)}
                onKeyDown={handleCaretKeyDown}
              >
                <Icon name="chevron-down" size={16} />
              </button>
            </div>
          </div>
        </div>
      )}

      {menuOpen && dropdownPortalTarget && createPortal(
        <div
          ref={menuRef}
          className="ms-dropdown-menu"
          role="menu"
          data-testid="demand-dispatch-menu"
          style={{ top: `${menuCoords.top}px`, left: `${menuCoords.left}px`, maxHeight: `${menuCoords.maxHeight}px` }}
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            className="ms-dropdown-item"
            data-testid="demand-dispatch-worktree"
            disabled={worktreeMeta !== null && worktreeMeta.isGitProject === false}
            aria-disabled={worktreeMeta !== null && worktreeMeta.isGitProject === false ? 'true' : undefined}
            title={worktreeMeta !== null && worktreeMeta.isGitProject === false
              ? (isZh ? '仅 Git 仓库支持 Ticket Worktree' : 'Ticket Worktree requires a Git repository')
              : undefined}
            onClick={() => {
              if (worktreeMeta !== null && worktreeMeta.isGitProject === false) return
              closeMenu(false)
              void dispatchWith('worktree')
            }}
          >
            <span className="ms-dropdown-item-main">
              <span>{isZh ? '在 Ticket Worktree 启动' : 'Start in Ticket Worktree'}</span>
              {worktreeMeta !== null && worktreeMeta.isGitProject === false && (
                <span className="ms-dropdown-sub">
                  {isZh ? '仅 Git 仓库支持 Ticket Worktree' : 'Ticket Worktree requires a Git repository'}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ms-dropdown-item"
            data-testid="demand-dispatch-confirm"
            onClick={() => {
              closeMenu(false)
              void dispatchWith('confirm')
            }}
          >
            <span>{isZh ? '编辑提示词 / 选择目标…' : 'Edit prompt / choose target…'}</span>
          </button>
        </div>,
        dropdownPortalTarget,
      )}
    </section>
  )
}
