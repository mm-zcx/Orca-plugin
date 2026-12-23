/**
 * packages/flowdeck/src/panel/views/NewDemandView.ts
 *
 * Subview: New Demand submission with live 0-Token deterministic auto-dispatch preview:
 *   - 3-tier track classification + manual track override
 *   - Unconditional Top-1 Role Persona selector (Q1=B)
 *   - Collision-safe Ticket Worktree auto-escalation callout (Q2=A)
 *   - Live 4-hop fallback chain health capsules + cross-hop fidelity notes
 *   - Clean degradation to pure single-Agent card when `smartRouting === false`
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getActiveRoster,
  getEffectiveSmartRouting,
  resolveSingleTicketDispatch,
  TRACK_META,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'

export function NewDemandView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive)
  const ctx = previewContextFromState(state)
  const form = state.ui.demandForm
  const formError = state.ui.demandFormError
  const isSubmitting = state.ui.busyAction === 'submit-demand'
  const fakeTicket = {
    key: 'NEW',
    title: form.title || '未命名需求',
    body: form.body || '',
    labels: [],
  }
  const plan = resolveSingleTicketDispatch(ctx, fakeTicket, {
    track: form.trackOverride || undefined,
    roleKey: form.roleOverride || undefined,
    isolation: form.isolationOverride || undefined,
  })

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
          disabled: isSubmitting,
          onClick: () => actions.closeSubview(),
        },
        h(Icon, { name: 'arrowLeft' }),
      ),
      h('span', { className: 'fd-subview-title' }, `新建需求 · ${smart ? '自动分配预览' : '单 Agent 派发'}`),
    ),
    h(
      'div',
      { className: 'fd-main', 'data-testid': 'fd-main' },
      formError
        ? h(
            'div',
            { className: 'fd-callout is-danger', 'data-testid': 'demand-form-error' },
            h('div', { className: 'fd-callout-head' }, h('span', null, '创建工单失败')),
            h('div', null, formError),
          )
        : null,
      h(
        'div',
        { className: 'fd-field' },
        h('label', { className: 'fd-label' }, '需求标题（实时触发 0-Token 分轨与角色匹配）'),
        h('input', {
          className: 'fd-input',
          type: 'text',
          'data-testid': 'demand-title-input',
          disabled: isSubmitting,
          value: form.title,
          onInput: (ev: Event) => actions.setDemandField('title', (ev.target as HTMLInputElement).value),
        }),
      ),
      h(
        'div',
        { className: 'fd-field' },
        h('label', { className: 'fd-label' }, '需求说明'),
        h('textarea', {
          className: 'fd-textarea',
          'data-testid': 'demand-body-input',
          disabled: isSubmitting,
          value: form.body,
          onInput: (ev: Event) => actions.setDemandField('body', (ev.target as HTMLTextAreaElement).value),
        }),
      ),
      smart && plan.trackInfo && plan.roleMatch && plan.chain
        ? h(
            'section',
            { className: 'fd-card', 'data-testid': 'demand-auto-preview' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, h(Icon, { name: 'zap', size: 'sm' }), ' 自动分配预判 (0 LLM Token)'),
              h('span', { className: `fd-pill is-${TRACK_META[plan.trackInfo.track].tone}` }, TRACK_META[plan.trackInfo.track].label),
            ),
            h('div', { className: 'fd-card-sub' }, `${plan.trackInfo.tier} · ${plan.trackInfo.reason}`),
            h(
              'div',
              { className: 'fd-grid-2' },
              h(
                'div',
                { className: 'fd-field' },
                h('label', { className: 'fd-label' }, '轨道覆盖'),
                h(
                  'select',
                  {
                    className: 'fd-select',
                    'data-testid': 'demand-track-select',
                    value: form.trackOverride,
                    onChange: (ev: Event) => actions.setDemandField('trackOverride', (ev.target as HTMLSelectElement).value),
                  },
                  h('option', { value: '' }, `自动 (${TRACK_META[plan.trackInfo.track].short})`),
                  h('option', { value: 'deep' }, 'Deep (深度)'),
                  h('option', { value: 'balanced' }, 'Balanced (均衡)'),
                  h('option', { value: 'execution' }, 'Exec (执行)'),
                ),
              ),
              h(
                'div',
                { className: 'fd-field' },
                h('label', { className: 'fd-label' }, '归属角色（默认优先）'),
                h(
                  'select',
                  {
                    className: 'fd-select',
                    'data-testid': 'demand-role-select',
                    value: form.roleOverride,
                    onChange: (ev: Event) => actions.setDemandField('roleOverride', (ev.target as HTMLSelectElement).value),
                  },
                  h('option', { value: '' }, `自动：${plan.roleMatch.role.name}`),
                  state.routing.departmentIndex.departments.map((d) =>
                    h('option', { key: d.roleKey, value: d.roleKey }, `部门: ${d.name}`),
                  ),
                  roster.map((r) => h('option', { key: r.roleKey, value: r.roleKey }, `${r.name} (${r.layer})`)),
                ),
              ),
            ),
            plan.autoEscalateWT
              ? h(
                  'div',
                  { className: 'fd-callout is-warning', 'data-testid': 'demand-worktree-collision-callout' },
                  h(
                    'div',
                    null,
                    h('strong', null, h(Icon, { name: 'gitBranch', size: 'sm' }), ' 碰撞避险 (Q2=A)'),
                    `：检测到 #${plan.collisionTicket} 正在本仓运行，已自动升格为独立 `,
                    h('strong', null, 'Ticket Worktree'),
                    ' 避撞。',
                  ),
                )
              : null,
            h('div', { className: 'fd-label' }, '实时 4 跳备用链（主跳故障自动顺延）'),
            h(
              'div',
              { className: 'fd-hop-list' },
              plan.chain.hops.map((hop) => {
                const isSelected = Boolean(plan.chain?.selected && plan.chain.selected.hopIndex === hop.hopIndex)
                const cls = isSelected
                  ? 'is-selected'
                  : (hop.health.includes('cooled') ? 'is-cooled' : (hop.health === 'cap_full' ? 'is-full' : ''))
                return h(
                  'div',
                  { key: `${hop.hopIndex}-${hop.agent}-${hop.model}`, className: `fd-hop-row ${cls}` },
                  h(
                    'div',
                    { className: 'fd-row-between' },
                    h(
                      'span',
                      { className: 'fd-row fd-gap-4 fd-flex-1' },
                      h('span', { className: 'fd-hop-rank' }, hop.hopIndex === 0 ? '主' : `备${hop.hopIndex}`),
                      h('strong', { className: 'fd-mono' }, hop.agent),
                      h('span', { className: 'fd-muted fd-ellipsis' }, hop.model),
                    ),
                    h(
                      'span',
                      {
                        className: `fd-pill is-${isSelected ? 'info' : (hop.health.includes('cooled') ? 'danger' : (hop.health === 'cap_full' ? 'warning' : 'muted'))}`,
                      },
                      isSelected ? '生效' : hop.healthLabel,
                    ),
                  ),
                  hop.fidelity.notes.length > 0
                    ? h('div', { className: 'fd-muted' }, hop.fidelity.notes[0])
                    : null,
                )
              }),
            ),
          )
        : h(
            'section',
            { className: 'fd-card' },
            h('div', { className: 'fd-card-title' }, '纯净单 Agent 派发'),
            h(
              'div',
              { className: 'fd-card-sub' },
              '智能路由已关闭：将直接提交工单并用 ',
              h('span', { className: 'fd-code-chip' }, plan.selectedAgent),
              ' 开启新会话。',
            ),
          ),
    ),
    h(
      'div',
      { className: 'fd-sticky-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-lg',
          'data-testid': 'demand-cancel-btn',
          disabled: isSubmitting,
          onClick: () => actions.closeSubview(),
        },
        '取消',
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-primary is-lg is-flex',
          'data-testid': 'submit-demand-btn',
          disabled: isSubmitting,
          onClick: () => actions.submitDemand(),
        },
        h(Icon, { name: 'play', size: 'sm' }),
        isSubmitting ? ' 正在创建并派发…' : (smart ? ' 创建并自动分配' : ' 创建并派发'),
      ),
    ),
  )
}
