/**
 * packages/flowdeck/src/panel/views/BoardView.ts
 *
 * Primary Tab 1: Ticket Board with search, New Demand CTA, CoexistenceBanner,
 * OnboardingCard, DispatchBanner, and keyed ticket cards showing 0-Token track/role/hop/WT collision badges
 * (degrading cleanly to pure single-agent cards when `smartRouting === false`).
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getEffectiveSmartRouting,
  isActiveWorkRouteTicket,
  resolveSingleTicketDispatch,
  TRACK_META,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'
import { CoexistenceBanner, DispatchBanner, OnboardingCard } from '../components/Banners.ts'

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
  const liveMap = new Map(
    state.workroute.tickets.filter(isActiveWorkRouteTicket).map((w) => [w.key, w]),
  )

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
    allTickets.length > 0
      ? h(
          'div',
          { className: 'fd-row-between', 'data-testid': 'board-filter-bar' },
          closedCount > 0
            ? h(
                'div',
                { className: 'fd-wrap' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: `fd-btn is-xs ${stateFilter === 'open' ? 'is-primary' : 'is-ghost'}`,
                    'data-testid': 'board-filter-open',
                    onClick: () => actions.setBoardStateFilter('open'),
                  },
                  `未关闭 (${openCount})`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: `fd-btn is-xs ${stateFilter === 'closed' ? 'is-primary' : 'is-ghost'}`,
                    'data-testid': 'board-filter-closed',
                    onClick: () => actions.setBoardStateFilter('closed'),
                  },
                  `已关闭 (${closedCount})`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: `fd-btn is-xs ${stateFilter === 'all' ? 'is-primary' : 'is-ghost'}`,
                    'data-testid': 'board-filter-all',
                    onClick: () => actions.setBoardStateFilter('all'),
                  },
                  `全部 (${allTickets.length})`,
                ),
              )
            : h('span', { className: 'fd-muted' }, `未关闭 (${openCount})`),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-xs is-ghost fd-no-shrink',
              'data-testid': 'board-refresh-btn',
              title: '强制刷新当前工作区工单快照',
              onClick: () => actions.refreshSnapshot(),
            },
            h(Icon, { name: 'refresh', size: 'sm' }),
            ' 刷新',
          ),
        )
      : null,
    h(CoexistenceBanner, { state, actions }),
    h(OnboardingCard, { state, actions }),
    h(DispatchBanner, { state, actions }),
    list.length === 0
      ? h(
          'div',
          { className: 'fd-card', 'data-testid': 'board-empty-state' },
          h(
            'div',
            { className: 'fd-row-between' },
            h(
              'div',
              { className: 'fd-card-title' },
              state.board.loading
                ? '正在加载工单…'
                : (state.board.error
                    ? '工单快照加载异常'
                    : (stateFilter === 'open' && !q && closedCount > 0 ? '暂无未关闭工单' : '暂无匹配工单')),
            ),
            !state.board.loading
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'fd-btn is-sm is-ghost',
                    'data-testid': 'board-refresh-btn',
                    onClick: () => actions.refreshSnapshot(),
                  },
                  h(Icon, { name: 'refresh', size: 'sm' }),
                  ' 刷新',
                )
              : null,
          ),
          h(
            'div',
            { className: 'fd-card-sub' },
            state.board.error
              ? state.board.error
              : (stateFilter === 'open' && !q && closedCount > 0
                  ? `当前工作区的 ${closedCount} 张工单均已关闭，可切到「已关闭」查看历史记录或新建需求。`
                  : '点击右上角「新建需求」即可提交并自动分配解决。'),
          ),
          stateFilter === 'open' && !q && closedCount > 0 && !state.board.loading && !state.board.error
            ? h(
                'div',
                { className: 'fd-wrap' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'fd-btn is-sm',
                    'data-testid': 'board-view-closed-btn',
                    onClick: () => actions.setBoardStateFilter('closed'),
                  },
                  `查看已关闭 (${closedCount})`,
                ),
              )
            : null,
        )
      : list.map((t) => {
          const plan = resolveSingleTicketDispatch(ctx, t)
          const live = t.state === 'closed' ? undefined : liveMap.get(t.key)
          const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null
          const liveTone = live?.state === 'blocked' ? 'danger' : (live?.state === 'waiting' ? 'warning' : 'info')
          const liveLabel = live?.state === 'blocked' ? '阻塞' : (live?.state === 'waiting' ? '待输入' : '运行中')
          return h(
            'article',
            { key: t.key, className: 'fd-card', 'data-testid': `ticket-card-${t.key}` },
            h(
              'div',
              { className: 'fd-row-between' },
              h(
                'div',
                { className: 'fd-row fd-flex-1' },
                h('span', { className: 'fd-key' }, `#${t.key}`),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'fd-link-title',
                    title: t.title,
                    onClick: () => actions.openTicketDetail(t.key, 'board'),
                  },
                  t.title,
                ),
              ),
              live
                ? h(
                    'span',
                    { className: `fd-pill is-${liveTone}` },
                    h('span', { className: `fd-status-dot is-${liveTone}` }),
                    liveLabel,
                  )
                : (t.state === 'closed'
                    ? h('span', { className: 'fd-pill is-muted' }, '已关闭')
                    : null),
            ),
            smart && trackMeta && plan.roleMatch
              ? h(
                  'div',
                  { className: 'fd-wrap', 'data-testid': `ticket-smart-meta-${t.key}` },
                  h('span', { className: `fd-pill is-${trackMeta.tone}` }, trackMeta.short),
                  h('span', { className: 'fd-pill is-muted', title: plan.roleMatch.matchSource }, plan.roleMatch.role.name),
                  h(
                    'span',
                    {
                      className: `fd-pill is-${plan.decision === 'degraded_all_cooled' ? 'danger' : (plan.hopIndex > 0 ? 'warning' : 'info')}`,
                    },
                    plan.decision === 'degraded_all_cooled'
                      ? '全冷却拦截'
                      : (plan.hopIndex > 0 ? `切备${plan.hopIndex} · ${plan.selectedAgent}` : plan.selectedAgent),
                  ),
                  plan.autoEscalateWT
                    ? h(
                        'span',
                        {
                          className: 'fd-pill is-warning',
                          title: `检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞`,
                        },
                        'WT 避撞',
                      )
                    : null,
                )
              : h(
                  'div',
                  { className: 'fd-card-sub' },
                  '纯净直跑 · 默认 Agent: ',
                  h('span', { className: 'fd-code-chip' }, plan.selectedAgent),
                ),
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-muted fd-ellipsis' }, smart ? plan.pathLabel : '单 Agent 工作流'),
              h(
                'div',
                { className: 'fd-row fd-no-shrink' },
                live
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'fd-btn is-sm',
                        onClick: () => actions.switchTab('workroute'),
                      },
                      '接管',
                    )
                  : [
                      h(
                        'button',
                        {
                          key: 'quick',
                          type: 'button',
                          className: 'fd-btn is-sm is-primary',
                          'data-testid': `quick-dispatch-${t.key}`,
                          onClick: () => actions.quickDispatch(t.key),
                        },
                        h(Icon, { name: 'play', size: 'sm' }),
                        smart ? ' 自动派发' : ' 派发',
                      ),
                      h(
                        'button',
                        {
                          key: 'confirm',
                          type: 'button',
                          className: 'fd-btn is-sm',
                          'data-testid': `confirm-dispatch-${t.key}`,
                          onClick: () => actions.openConfirmDispatch(t.key),
                        },
                        '覆盖',
                      ),
                    ],
              ),
            ),
          )
        }),
  )
}
