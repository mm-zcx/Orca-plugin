/**
 * packages/flowdeck/src/panel/components/CoordinatorAttentionCards.ts
 *
 * Prominent attention cards rendered on both BoardView and WorkRouteView for
 * non-legacy, non-placeholder orchestration runs whose coordinator failover state
 * requires human intervention (`uncertain_attention`, `chain_exhausted`,
 * `pinned_blocked`, `successor_start_failed`).
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import type { PanelRunItem } from '../domain/routing-preview.ts'
import { formatCoordinatorFailoverHeading } from '../domain/work-route-takeover.ts'
import { isCoordinatorFailoverAttentionState } from '../../shared/work-route-urgency.ts'

/** Canonical filter for runs needing human coordinator intervention. */
export function selectCoordinatorAttentionRuns(runs: readonly PanelRunItem[]): PanelRunItem[] {
  return runs.filter(
    (r) =>
      r
      && r.legacy !== true
      && !r.id.startsWith('pending-coordinator:')
      && isCoordinatorFailoverAttentionState(r.coordinatorFailover?.state),
  )
}

export function CoordinatorAttentionCards(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const attentionRuns = selectCoordinatorAttentionRuns(state.workroute.runs)
  if (attentionRuns.length === 0) return null

  return h(
    Fragment,
    null,
    attentionRuns.map((r) => {
      const cf = r.coordinatorFailover!
      const isDanger = cf.state === 'chain_exhausted' || cf.state === 'successor_start_failed'
      const pillLabel =
        cf.state === 'chain_exhausted'
          ? '备用耗尽'
          : cf.state === 'successor_start_failed'
            ? '启动失败'
            : cf.state === 'pinned_blocked'
              ? '已钉住'
              : '未确认'
      return h(
        'section',
        {
          key: `coord-attn-${r.id}`,
          className: `fd-callout ${isDanger ? 'is-danger' : 'is-warning'}`,
          'data-testid': `coord-attention-card-${r.id}`,
          'data-failover-state': cf.state,
        },
        h(
          'div',
          { className: 'fd-callout-head' },
          h('span', null, '协调者需要处理'),
          h('span', { className: `fd-pill ${isDanger ? 'is-danger' : 'is-warning'}` }, pillLabel),
        ),
        h('div', null, h('strong', null, r.title)),
        h('div', null, formatCoordinatorFailoverHeading(cf)),
        h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm is-primary',
              'data-testid': `coord-attention-view-${r.id}`,
              onClick: () => actions.locateCoordinatorRun(r.id),
            },
            '查看',
          ),
        ),
      )
    }),
  )
}
