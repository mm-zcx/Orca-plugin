/**
 * src/panel/features/board/BoardFilters.tsx —— 任务板筛选栏（C1：搜索行 / 分段行 / chip 行，共三行）
 *
 * 三行（#50 3-20a）：
 *   1. 搜索行：搜索框 + 右端拆分钮「+ 新建需求 ▾」（主段打开两张新建卡，▾ 直达新建工单）
 *   2. 分段行：开放 / 已关闭 / 全部（计数走 .ms-tab-count）
 *   3. chip 行：快捷筛选 + 标签（放不下的收进「+N」，不换行、不横向滚动）+ 行尾「标签配色」图标钮
 */

import * as React from 'react'

import { Icon } from '../../shared/icons.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type {
  QuickFilterKind,
  TicketFilterState,
  WorkspaceDraftState,
} from '../../state/store.js'
import type { BoardQuickCounts } from './board-model.js'

export interface BoardFiltersProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly backendId: string | null
  readonly rev: number
  /** 顶栏已有全局刷新；工具栏里不再放「更新」钮（3-20a），保留 prop 供调用方不改签名 */
  readonly refreshing: boolean
  readonly draft: WorkspaceDraftState
  readonly counts: BoardQuickCounts
  readonly availableLabels: readonly string[]
  readonly colorByLabelLower: Readonly<Record<string, string>>
  readonly onUpdateDraft: (patch: Partial<WorkspaceDraftState>) => void
  readonly onRefresh: () => void
  readonly onOpenCreate: () => void
  readonly onOpenLabelColors: () => void
  readonly newDemandOpen?: boolean
  readonly onToggleNewDemand?: () => void
}

/** chip 轨里两组之间的间距（px），与 board.css `.ms-board-chip-track { gap }` 一致 */
const TRACK_GAP = 6
/** 标签 chip 之间的间距（px），与 board.css `.ms-board-label-group { gap }` 一致 */
const LABEL_GAP = 4

export function BoardFilters({
  locale,
  tr,
  backendId,
  rev,
  refreshing: _refreshing,
  draft,
  counts,
  availableLabels,
  colorByLabelLower,
  onUpdateDraft,
  onRefresh: _onRefresh,
  onOpenCreate,
  onOpenLabelColors,
  newDemandOpen = false,
  onToggleNewDemand,
}: BoardFiltersProps) {
  const isZh = locale !== 'en'
  const [showAllLabels, setShowAllLabels] = React.useState(false)
  const [trackWidth, setTrackWidth] = React.useState(0)
  const [visibleLabels, setVisibleLabels] = React.useState(availableLabels.length)
  const [moreCompact, setMoreCompact] = React.useState(false)
  const [railWrap, setRailWrap] = React.useState(false)

  const trackRef = React.useRef<HTMLDivElement | null>(null)
  const quickRef = React.useRef<HTMLDivElement | null>(null)
  const measureRef = React.useRef<HTMLDivElement | null>(null)

  const toggleLabel = (labelName: string) => {
    const lower = labelName.toLowerCase()
    const exists = draft.filterLabels.some((x) => x.toLowerCase() === lower)
    const next = exists
      ? draft.filterLabels.filter((x) => x.toLowerCase() !== lower)
      : [...draft.filterLabels, labelName]
    onUpdateDraft({ filterLabels: next })
  }

  const hasActiveFilters =
    draft.quickFilter !== 'all'
    || draft.filterState !== 'open'
    || draft.filterLabels.length > 0
    || draft.searchQuery.trim().length > 0

  const clearAllFilters = () => {
    onUpdateDraft({
      quickFilter: 'all',
      filterState: 'open',
      filterLabels: [],
      searchQuery: '',
    })
  }

  const quickCapsules: ReadonlyArray<{
    readonly id: QuickFilterKind
    readonly label: string
    readonly count: number
    readonly cls: string
  }> = [
    { id: 'all', label: tr('list.all'), count: counts.all, cls: '' },
    { id: 'ready', label: tr('nav.takeable'), count: counts.ready, cls: 'is-ready' },
    { id: 'bug', label: tr('nav.bug'), count: counts.bug, cls: 'is-bug' },
    { id: 'triage', label: tr('nav.triage'), count: counts.triage, cls: 'is-triage' },
  ]

  const stateOptions: ReadonlyArray<{ readonly id: TicketFilterState; readonly label: string; readonly count: number }> = [
    { id: 'open', label: tr('board.stateOpen'), count: counts.open },
    { id: 'closed', label: tr('list.state.closed'), count: counts.closed },
    { id: 'all', label: tr('list.state.all'), count: counts.total },
  ]

  // 3-20d：轨道宽度随面板变化，用 ResizeObserver 跟踪；首帧同步读一次，避免先溢出再收起。
  React.useLayoutEffect(() => {
    const el = trackRef.current
    if (!el) return
    const update = () => setTrackWidth(Math.floor(el.clientWidth))
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 3-20d：按轨道宽度算能放下几个标签 chip：量每个 chip 的实际宽度（隐藏量尺里的同款 span），
  // 从多到少试，放不下的收进「+N」；「标签配色」钮在轨道之外，不占轨道宽度。
  React.useLayoutEffect(() => {
    const measure = measureRef.current
    if (!measure || trackWidth === 0) return
    const chips = Array.from(measure.querySelectorAll<HTMLElement>('[data-measure-chip]'))
    if (chips.length !== availableLabels.length) return
    const widths = chips.map((el) => el.offsetWidth)
    const moreWidth = measure.querySelector<HTMLElement>('[data-measure-more]')?.offsetWidth ?? 32
    const moreCompactWidth = measure.querySelector<HTMLElement>('[data-measure-more-compact]')?.offsetWidth ?? 24
    const quickWidth = quickRef.current?.offsetWidth ?? 0
    const computedGap = trackRef.current ? Number.parseFloat(getComputedStyle(trackRef.current).columnGap || '') : Number.NaN
    const trackGap = Number.isFinite(computedGap) ? computedGap : TRACK_GAP
    const budget = trackWidth - quickWidth - trackGap
    let fit = 0
    for (let k = widths.length; k >= 0; k -= 1) {
      const chipsWidth = widths.slice(0, k).reduce((sum, w) => sum + w, 0) + Math.max(0, k - 1) * LABEL_GAP
      const moreWidthNeeded = k < widths.length ? (k > 0 ? LABEL_GAP : 0) + moreWidth : 0
      if (chipsWidth + moreWidthNeeded <= budget) {
        fit = k
        break
      }
    }
    // 320 下四个快捷 chip 之后再放不下「+N」：先收紧「+N」的内边距（紧凑态）保住一行；
    // 连紧凑态都放不下时才允许轨道换行（「+N」落到第二行），绝不横向滚动或裁切。
    const compact = fit === 0 && widths.length > 0 && moreWidth > budget
    const wrap = compact && moreCompactWidth > budget
    setMoreCompact(compact)
    setRailWrap(wrap)
    setVisibleLabels(fit)
  }, [trackWidth, availableLabels, locale, counts.all, counts.ready, counts.bug, counts.triage])

  const hiddenCount = Math.max(0, availableLabels.length - visibleLabels)
  const shownLabels = showAllLabels ? availableLabels : availableLabels.slice(0, visibleLabels)

  return (
    <div
      className="ms-pixel-card ms-board-filters"
      data-testid="board-filters"
      data-rev={String(rev)}
      data-backend-id={backendId ?? ''}
      data-labels-visible={String(visibleLabels)}
      data-labels-total={String(availableLabels.length)}
    >
      <span className="ms-sr-only" data-testid="board-rev">
        rev:{rev}
      </span>

      {/* 第 1 行：搜索框 + 右端拆分钮「+ 新建需求 ▾」 */}
      <div className="ms-board-filter-row1">
        <div className="ms-board-search-wrap">
          <input
            type="text"
            className="ms-path-input ms-board-search-input"
            data-testid="board-search-input"
            aria-label={tr('board.searchAria')}
            value={draft.searchQuery}
            onChange={(e) => onUpdateDraft({ searchQuery: e.target.value })}
            placeholder={tr('board.searchPlaceholder')}
          />
          {hasActiveFilters && (
            <button
              type="button"
              className="ms-btn is-ghost ms-board-clear-btn"
              data-testid="board-clear-filters-btn"
              onClick={clearAllFilters}
            >
              {tr('list.filterClear')}
            </button>
          )}
        </div>

        <div className="ms-split-actions ms-board-new-split">
          {onToggleNewDemand && (
            <button
              type="button"
              className={`ms-btn is-primary ms-split-primary${newDemandOpen ? ' is-active' : ''}`}
              data-testid="new-demand-toggle-btn"
              aria-expanded={newDemandOpen}
              onClick={onToggleNewDemand}
            >
              <span className="ms-long-cta">{isZh ? '+ 新建需求' : '+ New Demand'}</span>
              <span className="ms-short-cta">{isZh ? '+ 新建' : '+ New'}</span>
            </button>
          )}
          <button
            type="button"
            className="ms-btn is-primary ms-split-caret"
            data-testid="board-open-create-btn"
            aria-label={`+ ${tr('board.newTicket')}`}
            title={`+ ${tr('board.newTicket')}`}
            onClick={onOpenCreate}
          >
            <Icon name="chevron-down" size={16} />
          </button>
        </div>
      </div>

      {/* 第 2 行：状态分段（计数走 .ms-tab-count，不带括号） */}
      <div className="ms-board-filter-row2">
        <div className="ms-segmented-group" role="group" aria-label={tr('list.filterActive')}>
          {stateOptions.map((opt) => {
            const active = draft.filterState === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                className={`ms-seg-btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                data-testid={`state-filter-${opt.id}`}
                onClick={() => onUpdateDraft({ filterState: opt.id })}
              >
                {opt.label}
                <span className="ms-tab-count">{opt.count}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 第 3 行：快捷筛选 + 标签（放不下的收进「+N」）+ 行尾「标签配色」图标钮 */}
      <div className="ms-board-chip-rail">
        <div
          ref={trackRef}
          className={`ms-board-chip-track${showAllLabels ? ' is-expanded' : ''}${railWrap && !showAllLabels ? ' is-wrap' : ''}`}
          data-testid="board-chip-track"
          data-hidden-labels={String(hiddenCount)}
          data-rail-wrap={railWrap ? 'true' : undefined}
        >
          <div className="ms-board-quick-group" data-testid="board-quick-filters" ref={quickRef}>
            {quickCapsules.map((cap) => {
              const active = draft.quickFilter === cap.id
              return (
                <button
                  key={cap.id}
                  type="button"
                  className={`ms-capsule-chip ${cap.cls}${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  data-testid={`quick-filter-${cap.id}`}
                  onClick={() => onUpdateDraft({ quickFilter: cap.id })}
                >
                  <span>{cap.label}</span>
                  <strong>{cap.count}</strong>
                </button>
              )
            })}
          </div>

          {availableLabels.length > 0 && (
            <div
              className={`ms-board-label-group${showAllLabels ? ' is-expanded' : ''}`}
              data-testid="board-label-filters"
            >
              {shownLabels.map((name) => {
                const selected = draft.filterLabels.some((x) => x.toLowerCase() === name.toLowerCase())
                const hex = colorByLabelLower[name.toLowerCase()]
                return (
                  <button
                    key={name}
                    type="button"
                    className={`ms-pixel-chip ms-board-label-chip ${selected ? 'is-active' : ''}`}
                    aria-pressed={selected}
                    data-testid={`label-filter-${name}`}
                    onClick={() => toggleLabel(name)}
                  >
                    {hex && (
                      <span
                        className="ms-label-dot"
                        aria-hidden="true"
                        style={{ background: `#${hex}` }}
                      />
                    )}
                    <span>{name}</span>
                  </button>
                )
              })}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className={`ms-pixel-chip ms-board-more-labels-btn${moreCompact && !showAllLabels ? ' is-compact' : ''}`}
                  data-testid="board-more-labels-btn"
                  aria-expanded={showAllLabels}
                  aria-label={showAllLabels ? tr('list.collapse') : `+${hiddenCount}`}
                  onClick={() => setShowAllLabels((v) => !v)}
                >
                  {showAllLabels ? tr('list.collapse') : `+${hiddenCount}`}
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="ms-btn is-icon ms-board-palette-btn"
          data-testid="board-open-label-colors-btn"
          onClick={onOpenLabelColors}
          title={tr('lc.entryTip')}
          aria-label={tr('lc.title')}
        >
          <Icon name="palette" size={16} />
        </button>
      </div>

      {/* 量尺：同款 chip 的隐藏副本，只用来量宽，不参与布局、不被读屏 */}
      <div className="ms-board-measure" ref={measureRef} aria-hidden="true">
        {availableLabels.map((name) => {
          const hex = colorByLabelLower[name.toLowerCase()]
          return (
            <span key={name} className="ms-pixel-chip ms-board-label-chip" data-measure-chip="">
              {hex && <span className="ms-label-dot" style={{ background: `#${hex}` }} />}
              <span>{name}</span>
            </span>
          )
        })}
        <span className="ms-pixel-chip ms-board-more-labels-btn" data-measure-more="">
          {`+${Math.max(1, availableLabels.length)}`}
        </span>
        <span className="ms-pixel-chip ms-board-more-labels-btn is-compact" data-measure-more-compact="">
          {`+${Math.max(1, availableLabels.length)}`}
        </span>
      </div>
    </div>
  )
}
