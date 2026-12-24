/**
 * packages/flowdeck/src/panel/components/PrimaryTabs.ts
 *
 * Constant 3-Tab Workbench bar (`看板` | `地图` | `运行态 [urgency badge]`).
 * Never adds a 4th/5th primary tab on 280-380px narrow sidebars.
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import type { StatusBarSummary } from '../domain/routing-preview.ts'

export function PrimaryTabs(props: {
  readonly state: FlowDeckPanelState
  readonly summary: StatusBarSummary
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, summary, actions } = props
  const { pendingGates, coordinatorAttention, blocked, waiting, working, totalAttention } = summary.counts
  const badgeTone = (pendingGates > 0 || blocked > 0 || coordinatorAttention > 0)
    ? 'is-danger'
    : (waiting > 0 ? 'is-warning' : 'is-working')
  const dotTone = (pendingGates > 0 || blocked > 0 || coordinatorAttention > 0)
    ? 'is-danger'
    : (waiting > 0 ? 'is-warning' : 'is-info')
  const tooltipParts: string[] = []
  if (pendingGates > 0) tooltipParts.push(`待裁决 ${pendingGates}`)
  if (coordinatorAttention > 0) tooltipParts.push(`协调者待处理 ${coordinatorAttention}`)
  if (blocked > 0) tooltipParts.push(`阻塞 ${blocked}`)
  if (waiting > 0) tooltipParts.push(`待输入 ${waiting}`)
  if (working > 0) tooltipParts.push(`运行中 ${working}`)
  const workRouteTitle = tooltipParts.length > 0 ? tooltipParts.join(' · ') : '运行态'

  return h(
    'div',
    { className: 'fd-tabbar-wrap' },
    h(
      'nav',
      { className: 'fd-tabbar', role: 'tablist', 'data-testid': 'fd-tabs' },
      h(
        'button',
        {
          type: 'button',
          className: `fd-tab ${state.ui.activeTab === 'board' ? 'is-active' : ''}`,
          role: 'tab',
          'aria-selected': state.ui.activeTab === 'board' ? 'true' : 'false',
          'data-view': 'board',
          'data-testid': 'tab-board',
          onClick: () => actions.switchTab('board'),
        },
        '看板',
      ),
      h(
        'button',
        {
          type: 'button',
          className: `fd-tab ${state.ui.activeTab === 'map-v2' ? 'is-active' : ''}`,
          role: 'tab',
          'aria-selected': state.ui.activeTab === 'map-v2' ? 'true' : 'false',
          'data-view': 'map-v2',
          'data-testid': 'tab-map-v2',
          onClick: () => actions.switchTab('map-v2'),
        },
        '地图',
      ),
      h(
        'button',
        {
          type: 'button',
          className: `fd-tab ${state.ui.activeTab === 'workroute' ? 'is-active' : ''}`,
          role: 'tab',
          'aria-selected': state.ui.activeTab === 'workroute' ? 'true' : 'false',
          'data-view': 'workroute',
          'data-testid': 'tab-workroute',
          title: workRouteTitle,
          onClick: () => actions.switchTab('workroute'),
        },
        '运行态',
        totalAttention > 0
          ? h(
              'span',
              { className: `fd-tab-badge ${badgeTone}`, 'data-testid': 'workroute-tab-badge' },
              h('span', { className: `fd-status-dot ${dotTone}` }),
              String(totalAttention),
            )
          : null,
      ),
    ),
  )
}
