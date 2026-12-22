/**
 * packages/flowdeck/src/panel/views/TicketDetailView.ts
 *
 * Full-page replacement ticket detail drawer (Map V2 & Board parity):
 *   - Header with back arrow, #key, open/closed pill, copy URL button
 *   - Labels & clickable prerequisite blockers (`blockedBy`)
 *   - Safe pre-wrap Markdown body readout (`flowdeck.tickets.detail`)
 *   - Sticky bottom dispatch actions (Quick Dispatch / Confirm Override / Copy #key)
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getEffectiveSmartRouting, isActiveWorkRouteTicket } from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'

export function TicketDetailView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const detail = state.ui.ticketDetail
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)

  if (!detail) {
    return h(
      Fragment,
      null,
      h(
        'div',
        { className: 'fd-subview-header' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-icon-btn',
            'data-testid': 'subview-back-btn',
            onClick: () => actions.closeSubview(),
          },
          h(Icon, { name: 'arrowLeft' }),
        ),
        h('span', { className: 'fd-subview-title' }, '工单详情'),
      ),
      h(
        'div',
        { className: 'fd-main', 'data-testid': 'fd-main' },
        h('div', { className: 'fd-card' }, h('div', { className: 'fd-muted' }, '未选择工单')),
      ),
    )
  }

  const live = detail.state === 'closed'
    ? undefined
    : state.workroute.tickets.find((w) => w.key === detail.ticketKey && isActiveWorkRouteTicket(w))
  const isClosed = detail.state === 'closed'

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-subview-header', 'data-testid': 'ticket-detail-header' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-icon-btn',
          'data-testid': 'subview-back-btn',
          onClick: () => actions.closeSubview(),
        },
        h(Icon, { name: 'arrowLeft' }),
      ),
      h('span', { className: 'fd-subview-title' }, `#${detail.ticketKey} · 工单详情`),
      detail.url
        ? h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-xs is-ghost fd-no-shrink',
              'data-testid': 'ticket-detail-copy-url-btn',
              title: detail.url,
              onClick: () => actions.copyText(detail.url!, '工单链接'),
            },
            h(Icon, { name: 'externalLink', size: 'sm' }),
            ' 复制链接',
          )
        : null,
    ),
    h(
      'div',
      { className: 'fd-main', 'data-testid': 'ticket-detail-view' },
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-key' }, `#${detail.ticketKey}`),
          h(
            'div',
            { className: 'fd-row' },
            live
              ? h('span', { className: 'fd-pill is-info' }, '运行中')
              : null,
            h(
              'span',
              { className: `fd-pill is-${isClosed ? 'muted' : 'success'}` },
              isClosed ? '已关闭' : '进行中',
            ),
          ),
        ),
        h('div', { className: 'fd-card-title fd-ws-normal' }, detail.title),
        detail.labels.length > 0
          ? h(
              'div',
              { className: 'fd-wrap' },
              detail.labels.map((lbl) =>
                h('span', { key: lbl, className: 'fd-pill is-muted' }, lbl),
              ),
            )
          : null,
        detail.blockedBy.length > 0
          ? h(
              'div',
              { className: 'fd-wrap', 'data-testid': 'ticket-detail-blockers' },
              h('span', { className: 'fd-muted' }, '前置依赖：'),
              detail.blockedBy.map((b) =>
                h(
                  'button',
                  {
                    key: b.key,
                    type: 'button',
                    className: `fd-btn is-xs ${b.state === 'closed' ? 'is-ghost' : ''}`,
                    title: b.title || `查看 #${b.key}`,
                    onClick: () => actions.openTicketDetail(b.key, detail.sourceTab),
                  },
                  `#${b.key}${b.state === 'closed' ? ' (已完成)' : ''}`,
                ),
              ),
            )
          : null,
        detail.commentsCount > 0
          ? h('div', { className: 'fd-muted' }, `评论数：${detail.commentsCount}`)
          : null,
      ),
      detail.error
        ? h(
            'div',
            { className: 'fd-callout is-warning', 'data-testid': 'ticket-detail-error' },
            h('div', { className: 'fd-callout-head' }, h('span', null, '读取正文失败')),
            h('div', null, detail.error),
          )
        : null,
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '正文与规格描述'),
          detail.loading ? h('span', { className: 'fd-muted' }, '加载中…') : null,
        ),
        h(
          'pre',
          { className: 'fd-detail-body', 'data-testid': 'ticket-detail-body' },
          detail.loading && !detail.body
            ? '正在拉取工单正文…'
            : (detail.body.trim() || '（暂无正文内容）'),
        ),
      ),
    ),
    h(
      'div',
      { className: 'fd-sticky-actions' },
      live
        ? h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-primary is-flex',
              onClick: () => {
                actions.closeSubview()
                actions.switchTab('workroute')
              },
            },
            '前往运行态接管',
          )
        : [
            h(
              'button',
              {
                key: 'quick',
                type: 'button',
                className: 'fd-btn is-primary is-flex',
                'data-testid': 'ticket-detail-dispatch-btn',
                onClick: () => actions.quickDispatch(detail.ticketKey),
              },
              h(Icon, { name: 'play', size: 'sm' }),
              smart ? ' 自动派发' : ' 派发',
            ),
            h(
              'button',
              {
                key: 'confirm',
                type: 'button',
                className: 'fd-btn',
                onClick: () => actions.openConfirmDispatch(detail.ticketKey),
              },
              '覆盖参数',
            ),
          ],
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost',
          onClick: () => actions.copyText(`#${detail.ticketKey}`, '工单编号'),
        },
        h(Icon, { name: 'copy', size: 'sm' }),
      ),
    ),
  )
}
