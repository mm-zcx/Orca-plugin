/**
 * packages/flowdeck/src/panel/views/MapView.ts
 *
 * Primary Tab 2: Map profile overview with deterministic precomputation savings
 * summary and one-click entry to MapOrchestrationView.
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getEffectiveSmartRouting,
  precomputeMapOrchestration,
  resolveSingleTicketDispatch,
  TRACK_META,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'

export function MapView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const ctx = previewContextFromState(state)
  const mapTickets = state.map.tickets.length > 0 ? state.map.tickets : state.board.tickets
  const preview = precomputeMapOrchestration(ctx, mapTickets, state.map.overrides)

  return h(
    Fragment,
    null,
    h(
      'section',
      { className: 'fd-card', 'data-testid': 'map-profile-header' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-key' }, state.map.mapKey ? `Map #${state.map.mapKey}` : 'Map 规划'),
        h('span', { className: 'fd-pill is-info' }, `${mapTickets.length} 张子票 · ${preview.metrics.waveCount} 波次`),
      ),
      h('div', { className: 'fd-card-title fd-ws-normal' }, state.map.mapTitle || '当前工作区规划地图'),
      smart
        ? h(
            'div',
            { className: 'fd-wrap' },
            h('span', { className: 'fd-pill is-success' }, `0 路由 MCP · 省 ${preview.metrics.savedPct}% 领队 Token`),
            preview.metrics.cooldownAvoidCount > 0
              ? h('span', { className: 'fd-pill is-warning' }, `冷却避险 ${preview.metrics.cooldownAvoidCount}`)
              : null,
            preview.metrics.spilloverCount > 0
              ? h('span', { className: 'fd-pill is-warning' }, `并发溢出 ${preview.metrics.spilloverCount}`)
              : null,
            preview.metrics.conflictEscalateCount > 0
              ? h('span', { className: 'fd-pill is-purple' }, `写冲突升格 WT ${preview.metrics.conflictEscalateCount}`)
              : null,
          )
        : h('div', { className: 'fd-card-sub' }, '智能路由已关闭：将以单 Agent 默认配置发起标准 Map 编排。'),
      h(
        'div',
        { className: 'fd-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-primary is-flex is-lg',
            'data-testid': 'open-map-orch-btn',
            onClick: () => actions.openMapOrchestration(),
          },
          h(Icon, { name: 'zap', size: 'sm' }),
          smart ? ' 一键自动分配编排预览' : ' 发起 Map 编排',
        ),
      ),
    ),
    mapTickets.map((t) => {
      const plan = resolveSingleTicketDispatch(ctx, t)
      const subText = smart && plan.trackInfo && plan.roleMatch
        ? `${TRACK_META[plan.trackInfo.track].short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}`
        : `默认 · ${plan.selectedAgent}`
      return h(
        'div',
        { key: t.key, className: 'fd-card', 'data-testid': `map-ticket-${t.key}` },
        h(
          'div',
          { className: 'fd-row-between' },
          h(
            'div',
            { className: 'fd-row fd-flex-1' },
            h('span', { className: 'fd-key' }, `#${t.key}`),
            h('span', { className: 'fd-card-title' }, t.title),
          ),
          h('span', { className: 'fd-pill is-muted' }, `W${t.wave || 1}`),
        ),
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-muted fd-ellipsis' }, subText),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              onClick: () => actions.openConfirmDispatch(t.key),
            },
            '单票派发',
          ),
        ),
      )
    }),
  )
}
