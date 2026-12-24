/**
 * packages/flowdeck/src/panel/views/BoardView.ts
 *
 * Primary Tab 1: Responsive Card-Wall Ticket Board with:
 *   - Search toolbar + single solid primary CTA (`新建需求`)
 *   - Always-mounted Tier 3 recessed segmented filter (`FD-SC3`, `<340px` parenless counts, `<300px` `待派` compact label) + busy-aware Refresh button
 *   - Strictly separated loading skeleton (3 `.fd-skeleton-card`, 0px top shift), error danger Callout, empty state (`FD-SC6`)
 *   - Independent primary cards in `.fd-card-grid` with `FD-SC8` single-line meta + max 2 anomaly pills (+N overflow) and per-ticket dispatch busy guards
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getEffectiveSmartRouting,
  resolveSingleTicketDispatch,
  TRACK_META,
} from '../domain/routing-preview.ts'
import {
  getTicketRuntimeVisual,
  resolveTakeoverTarget,
} from '../domain/work-route-takeover.ts'
import { Icon } from '../components/Icons.ts'
import { CoexistenceBanner, OnboardingCard } from '../components/Banners.ts'
import { CoordinatorAttentionCards } from '../components/CoordinatorAttentionCards.ts'

interface AnomalyPill {
  readonly key: string
  readonly tone: 'danger' | 'warning'
  readonly text: string
  readonly title?: string
}

function renderSegCount(count: number): VNode {
  return h(
    'span',
    { className: 'fd-seg-count' },
    h('span', { className: 'fd-seg-paren' }, '('),
    String(count),
    h('span', { className: 'fd-seg-paren' }, ')'),
  )
}

function renderSkeletonCards(): VNode {
  return h(
    'div',
    { className: 'fd-card-grid', 'aria-busy': 'true', 'data-testid': 'board-loading-skeleton' },
    [0, 1, 2].map((idx) =>
      h(
        'div',
        { key: `board-skel-${idx}`, className: 'fd-skeleton-card', 'data-testid': `board-skeleton-card-${idx}` },
        h('span', { className: 'fd-skeleton-line', style: { width: '36%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '88%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '64%' } }),
      ),
    ),
  )
}

export function BoardView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const ctx = previewContextFromState(state)
  const q = state.board.query.trim().toLowerCase()
  const stateFilter = state.board.stateFilter || 'open'
  const allTickets = state.board.tickets
  const openCount = allTickets.filter((t) => t.state !== 'closed').length
  const closedCount = allTickets.length - openCount
  const list = allTickets.filter((t) => {
    if (stateFilter === 'open' && t.state === 'closed') return false
    if (stateFilter === 'closed' && t.state !== 'closed') return false
    if (!q) return true
    return (
      t.title.toLowerCase().includes(q)
      || t.key.toLowerCase().includes(q)
      || (t.labels || []).some((l) => l.toLowerCase().includes(q))
    )
  })
  const isRefreshing = Boolean(state.board.refreshing)

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-toolbar' },
      h(
        'div',
        { className: 'fd-search-wrap' },
        h('span', { className: 'fd-search-icon' }, h(Icon, { name: 'search', size: 'sm' })),
        h('input', {
          className: 'fd-input',
          type: 'text',
          placeholder: '筛选工单…',
          'data-testid': 'board-search-input',
          value: state.board.query,
          onInput: (ev: Event) => actions.setBoardQuery((ev.target as HTMLInputElement).value),
        }),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-primary',
          'data-testid': 'new-demand-btn',
          onClick: () => actions.openNewDemand(),
        },
        h(Icon, { name: 'plus', size: 'sm' }),
        ' 新建需求',
      ),
    ),
    h(
      'div',
      { className: 'fd-row-between', 'data-testid': 'board-filter-bar' },
      h(
        'div',
        { className: 'fd-segbar fd-flex-1', role: 'group', 'aria-label': '工单状态筛选' },
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${stateFilter === 'open' ? 'is-active' : ''}`,
            'data-testid': 'board-filter-open',
            onClick: () => actions.setBoardStateFilter('open'),
          },
          h('span', { className: 'fd-seg-full' }, '待派发'),
          h('span', { className: 'fd-seg-short' }, '待派'),
          ' ',
          renderSegCount(openCount),
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${stateFilter === 'closed' ? 'is-active' : ''}`,
            'data-testid': 'board-filter-closed',
            onClick: () => actions.setBoardStateFilter('closed'),
          },
          h('span', { className: 'fd-seg-full' }, '已关闭'),
          h('span', { className: 'fd-seg-short' }, '已关'),
          ' ',
          renderSegCount(closedCount),
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${stateFilter === 'all' ? 'is-active' : ''}`,
            'data-testid': 'board-filter-all',
            onClick: () => actions.setBoardStateFilter('all'),
          },
          '全部 ',
          renderSegCount(allTickets.length),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-sm is-ghost fd-no-shrink',
          'data-testid': 'board-refresh-btn',
          disabled: isRefreshing,
          title: '强制刷新当前工作区工单快照',
          onClick: () => actions.refreshSnapshot(),
        },
        h(Icon, { name: 'refresh', size: 'sm' }),
        isRefreshing ? ' 刷新中' : ' 刷新',
      ),
    ),
    h(CoexistenceBanner, { state, actions }),
    h(OnboardingCard, { state, actions }),
    state.board.error
      ? h(
          'div',
          { className: 'fd-callout is-danger', 'data-testid': 'board-error-callout' },
          h(
            'div',
            { className: 'fd-callout-head' },
            h('span', null, '工单快照加载异常'),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs',
                'data-testid': 'board-retry-btn',
                disabled: isRefreshing,
                onClick: () => actions.refreshSnapshot(),
              },
              '重试',
            ),
          ),
          h('div', null, state.board.error),
        )
      : null,
    h(CoordinatorAttentionCards, { state, actions }),
    state.board.loading && allTickets.length === 0
      ? renderSkeletonCards()
      : (list.length === 0
          ? (!state.board.error
              ? h(
                  'section',
                  { className: 'fd-card fd-empty-state', 'data-testid': 'board-empty-state' },
                  h(Icon, { name: q ? 'search' : 'layers' }),
                  h(
                    'div',
                    { className: 'fd-card-title' },
                    stateFilter === 'open' && !q && closedCount > 0 ? '暂无未关闭工单' : '暂无匹配工单',
                  ),
                  h(
                    'div',
                    { className: 'fd-card-sub' },
                    stateFilter === 'open' && !q && closedCount > 0
                      ? `当前工作区的 ${closedCount} 张工单均已关闭，可切到「已关闭」查看历史记录或新建需求。`
                      : '点击右上角「新建需求」即可创建工单并派发解决。',
                  ),
                  stateFilter === 'open' && !q && closedCount > 0
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-sm fd-mt-4',
                          'data-testid': 'board-view-closed-btn',
                          onClick: () => actions.setBoardStateFilter('closed'),
                        },
                        `查看已关闭 (${closedCount})`,
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-sm fd-mt-4',
                          onClick: () => actions.refreshSnapshot(),
                        },
                        h(Icon, { name: 'refresh', size: 'sm' }),
                        ' 刷新快照',
                      ),
                )
              : null)
          : h(
              'div',
              { className: 'fd-card-grid', 'data-testid': 'board-card-grid' },
              list.map((t) => {
                const plan = resolveSingleTicketDispatch(ctx, t)
                const runtimeVisual = t.state === 'closed' ? null : getTicketRuntimeVisual(t.key, state.workroute)
                const takeover = t.state === 'closed' ? null : resolveTakeoverTarget(t.key, state.workroute)
                const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null
                const isBusy = Boolean(state.ui.dispatchBusyTickets[t.key])

                const anomalies: AnomalyPill[] = []
                if (smart) {
                  if (plan.decision === 'degraded_all_cooled') {
                    anomalies.push({ key: 'cooled', tone: 'danger', text: '全冷却拦截' })
                  } else if (plan.hopIndex > 0) {
                    anomalies.push({ key: 'hop', tone: 'warning', text: `切备${plan.hopIndex} · ${plan.selectedAgent}` })
                  }
                  if (plan.autoEscalateWT) {
                    anomalies.push({
                      key: 'wt',
                      tone: 'warning',
                      text: 'WT 避撞',
                      title: `检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞`,
                    })
                  }
                }
                const shownAnomalies = anomalies.slice(0, 2)
                const overflowCount = anomalies.length - shownAnomalies.length

                return h(
                  'article',
                  { key: t.key, className: 'fd-card', 'data-testid': `ticket-card-${t.key}` },
                  h(
                    'div',
                    { className: 'fd-card-head' },
                    h('span', { className: 'fd-key' }, `#${t.key}`),
                    runtimeVisual
                      ? h(
                          'span',
                          { className: `fd-pill is-${runtimeVisual.tone}` },
                          h('span', { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? ' is-pulse' : ''}` }),
                          runtimeVisual.label,
                        )
                      : (t.state === 'closed'
                          ? h('span', { className: 'fd-pill is-muted' }, '已关闭')
                          : null),
                  ),
                  smart && trackMeta && plan.roleMatch
                    ? h(
                        'div',
                        { className: 'fd-card-meta', 'data-testid': `ticket-smart-meta-${t.key}` },
                        h('span', { className: `fd-status-dot is-${trackMeta.tone}` }),
                        h(
                          'span',
                          { className: 'fd-card-meta-text', title: `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}` },
                          `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}`,
                        ),
                      )
                    : h(
                        'div',
                        { className: 'fd-card-meta' },
                        h('span', { className: 'fd-status-dot is-info' }),
                        h('span', { className: 'fd-card-meta-text' }, `纯净直跑 · ${plan.selectedAgent}`),
                      ),
                  shownAnomalies.length > 0
                    ? h(
                        'div',
                        { className: 'fd-pills', 'data-testid': `ticket-anomalies-${t.key}` },
                        ...shownAnomalies.map((a) =>
                          h('span', { key: a.key, className: `fd-pill is-${a.tone}`, title: a.title }, a.text),
                        ),
                        overflowCount > 0
                          ? h('span', { className: 'fd-pill is-muted' }, `+${overflowCount}`)
                          : null,
                      )
                    : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-link-title is-card-title',
                      title: t.title,
                      'data-testid': `ticket-title-${t.key}`,
                      onClick: () => actions.openTicketDetail(t.key, 'board'),
                    },
                    t.title,
                  ),
                  h(
                    'div',
                    { className: 'fd-card-actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'fd-btn is-sm is-ghost',
                        'data-testid': `ticket-detail-${t.key}`,
                        onClick: () => actions.openTicketDetail(t.key, 'board'),
                      },
                      '详情',
                    ),
                    takeover
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'fd-btn is-sm is-flex',
                            'data-testid': `board-takeover-${t.key}`,
                            onClick: () => actions.takeOverTicket(t.key, 'board'),
                          },
                          takeover.verb,
                        )
                      : [
                          h(
                            'button',
                            {
                              key: 'quick',
                              type: 'button',
                              className: 'fd-btn is-sm is-flex',
                              disabled: isBusy,
                              'data-testid': `quick-dispatch-${t.key}`,
                              onClick: () => actions.quickDispatch(t.key),
                            },
                            h(Icon, { name: 'play', size: 'sm' }),
                            isBusy ? ' 派发中…' : (smart ? ' 自动派发' : ' 派发'),
                          ),
                          h(
                            'button',
                            {
                              key: 'confirm',
                              type: 'button',
                              className: 'fd-btn is-sm fd-no-shrink',
                              disabled: isBusy,
                              'data-testid': `confirm-dispatch-${t.key}`,
                              onClick: () => actions.openConfirmDispatch(t.key),
                            },
                            '覆盖',
                          ),
                        ],
                  ),
                )
              }),
            )),
  )
}
