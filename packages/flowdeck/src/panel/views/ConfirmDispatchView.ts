/**
 * packages/flowdeck/src/panel/views/ConfirmDispatchView.ts
 *
 * Subview: Confirm Dispatch with clickable 4-hop quick-pick cards (`bypassAutoFailover: true`),
 * zero internal transport codes, WT collision awareness, Surface/Isolation/Role selectors,
 * and effective precedence disclosure.
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getActiveRoster,
  getEffectiveSmartRouting,
  listMemberSkillsWithDepartment,
  resolveSingleTicketDispatch,
  TRACK_META,
} from '../domain/routing-preview.ts'
import {
  getDifferentialRoleBudget,
  getEffectiveLeanCoding,
  LEAN_CODING_LEVELS,
  LEAN_LEVEL_META,
  resolveEffectiveLeanCodingLevel,
} from '../domain/lean-coding-preview.ts'
import { Icon } from '../components/Icons.ts'
import type { LeanCodingLevel, WorkspaceIsolation } from '../../../../../plugins/flowdeck/src/orca-types.ts'

export function ConfirmDispatchView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const draft = state.ui.confirmDraft
  const found = draft.ticketKey
    ? (state.board.tickets.find((t) => t.key === draft.ticketKey)
      || state.map.tickets.find((t) => t.key === draft.ticketKey))
    : undefined
  const ticket = found || (
    draft.ticketKey && draft.ticketTitle
      ? { key: draft.ticketKey, title: draft.ticketTitle, body: draft.ticketBody, labels: [] as string[] }
      : null
  )
  const isSubmitting = state.ui.busyAction === 'confirm-dispatch'

  if (!ticket) {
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
        h('span', { className: 'fd-subview-title' }, '确认派发'),
      ),
      h(
        'div',
        { className: 'fd-main', 'data-testid': 'fd-main' },
        h(
          'div',
          { className: 'fd-callout is-danger', 'data-testid': 'confirm-missing-ticket-callout' },
          h('div', { className: 'fd-callout-head' }, h('span', null, '目标工单缺失')),
          h(
            'div',
            null,
            draft.ticketKey
              ? `未在当前工作区找到工单 #${draft.ticketKey}，已禁用派发以避免误派其他工单。`
              : '未指定待派发工单，请返回列表重新选择。',
          ),
        ),
      ),
      h(
        'div',
        { className: 'fd-sticky-actions' },
        h(
          'button',
          { type: 'button', className: 'fd-btn is-lg is-flex', onClick: () => actions.closeSubview() },
          '返回',
        ),
      ),
    )
  }

  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
  const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive)
  const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills)
  const ctx = previewContextFromState(state)
  const plan = resolveSingleTicketDispatch(ctx, ticket, {
    hopIndex: draft.hopIndex !== null ? draft.hopIndex : undefined,
    agent: draft.agentOverride || undefined,
    surface: draft.surface !== 'auto' ? draft.surface : undefined,
    isolation: draft.isolation || undefined,
    roleKey: draft.roleKey || undefined,
  })
  const selectedAgent = draft.agentOverride || plan.selectedAgent
  const wsLean = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset)
  const effectiveLeanResolved = resolveEffectiveLeanCodingLevel(
    state.routing.config,
    state.workspace.preset,
    draft.leanCodingLevel || null,
  )
  const effectiveRoleKey = draft.roleKey || plan.roleMatch?.role.roleKey || 'builtin/implementer'
  const leanBudget = getDifferentialRoleBudget(effectiveRoleKey, effectiveLeanResolved.level)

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
      h('span', { className: 'fd-subview-title' }, `确认派发 · #${ticket.key} ${ticket.title}`),
    ),
    h(
      'div',
      { className: 'fd-main', 'data-testid': 'fd-main' },
      smart && plan.chain && plan.trackInfo
        ? h(
            'section',
            { className: 'fd-card', 'data-testid': 'confirm-hops-card' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, '4 跳候选快选（手动覆盖不自动跳链）'),
              h('span', { className: `fd-pill is-${TRACK_META[plan.trackInfo.track].tone}` }, TRACK_META[plan.trackInfo.track].short),
            ),
            h(
              'div',
              { className: 'fd-hop-list' },
              plan.chain.hops.map((hop) => {
                const isSelected = draft.hopIndex !== null
                  ? draft.hopIndex === hop.hopIndex
                  : Boolean(plan.chain?.selected && plan.chain.selected.hopIndex === hop.hopIndex)
                const cls = isSelected
                  ? 'is-selected'
                  : (hop.health.includes('cooled') ? 'is-cooled' : (hop.health === 'cap_full' ? 'is-full' : ''))
                return h(
                  'button',
                  {
                    key: `${hop.hopIndex}-${hop.agent}-${hop.model}`,
                    type: 'button',
                    className: `fd-hop-row is-clickable fd-hop-btn ${cls}`,
                    'data-testid': `confirm-hop-${hop.hopIndex}`,
                    onClick: () => actions.pickConfirmHop(hop.hopIndex),
                  },
                  h(
                    'div',
                    { className: 'fd-row-between' },
                    h(
                      'span',
                      { className: 'fd-row fd-gap-4 fd-flex-1' },
                      h('span', { className: 'fd-hop-rank' }, hop.hopIndex === 0 ? '主' : `备${hop.hopIndex}`),
                      h('strong', { className: 'fd-mono' }, hop.agent),
                      h('span', { className: 'fd-muted fd-ellipsis' }, `${hop.model} · ${hop.effort}`),
                    ),
                    h(
                      'span',
                      {
                        className: `fd-pill is-${isSelected ? 'info' : (hop.health.includes('cooled') ? 'danger' : (hop.health === 'cap_full' ? 'warning' : 'muted'))}`,
                      },
                      isSelected ? '已选' : hop.healthLabel,
                    ),
                  ),
                  hop.fidelity.notes.length > 0
                    ? h('div', { className: 'fd-muted' }, hop.fidelity.notes[0])
                    : null,
                )
              }),
            ),
          )
        : null,
      plan.autoEscalateWT
        ? h(
            'div',
            { className: 'fd-callout is-warning', 'data-testid': 'confirm-wt-collision-callout' },
            h(
              'div',
              null,
              h('strong', null, h(Icon, { name: 'gitBranch', size: 'sm' }), ' 碰撞避险 (Q2=A)'),
              `：检测到 #${plan.collisionTicket} 运行中，已自动升格为独立 Ticket Worktree。`,
            ),
          )
        : null,
      h(
        'section',
        { className: 'fd-card' },
        h('div', { className: 'fd-card-title' }, '派发目标与参数'),
        h(
          'div',
          { className: 'fd-grid-2' },
          h(
            'div',
            { className: 'fd-field' },
            h('label', { className: 'fd-label' }, '派发模式'),
            h(
              'select',
              {
                className: 'fd-select',
                'data-testid': 'confirm-isolation-select',
                value: plan.isolation,
                onChange: (ev: Event) =>
                  actions.setConfirmDraft({ isolation: (ev.target as HTMLSelectElement).value as WorkspaceIsolation }),
              },
              h('option', { value: 'current' }, '当前工作区新会话'),
              h('option', { value: 'new-child' }, '独立 Ticket Worktree'),
            ),
          ),
          h(
            'div',
            { className: 'fd-field' },
            h('label', { className: 'fd-label' }, '会话形态 (Surface)'),
            h(
              'select',
              {
                className: 'fd-select',
                'data-testid': 'confirm-surface-select',
                value: draft.surface,
                onChange: (ev: Event) =>
                  actions.setConfirmDraft({
                    surface: (ev.target as HTMLSelectElement).value as 'auto' | 'chat' | 'terminal',
                  }),
              },
              h('option', { value: 'auto' }, '跟随 Orca 设置（自动）'),
              h('option', { value: 'chat' }, 'Chat 会话'),
              h('option', { value: 'terminal' }, '终端会话'),
            ),
          ),
        ),
        (smart && plan.roleMatch) || effectiveLean
          ? h(
              'div',
              { className: 'fd-field' },
              h(
                'div',
                { className: 'fd-row-between' },
                h('label', { className: 'fd-label' }, '归属角色（默认优先 · 仅写入离线规格）'),
                plan.roleMatch
                  ? h(
                      'span',
                      {
                        className: `fd-pill is-${plan.roleMatch.assignment.kind === 'department' ? 'purple' : (plan.roleMatch.assignment.kind === 'member_skill' ? 'info' : 'muted')}`,
                        'data-testid': 'confirm-assignment-pill',
                      },
                      plan.roleMatch.assignment.kind === 'department'
                        ? `部门: ${plan.roleMatch.assignment.departmentName || plan.roleMatch.role.name}`
                        : (plan.roleMatch.assignment.kind === 'member_skill'
                            ? `成员: ${plan.roleMatch.role.name}`
                            : `默认 (${plan.roleMatch.role.name})`),
                    )
                  : null,
              ),
              h(
                'select',
                {
                  className: 'fd-select',
                  'data-testid': 'confirm-role-select',
                  value: draft.roleKey,
                  onChange: (ev: Event) =>
                    actions.setConfirmDraft({ roleKey: (ev.target as HTMLSelectElement).value }),
                },
                h(
                  'option',
                  { value: '' },
                  plan.roleMatch
                    ? `自动：${plan.roleMatch.role.name} (${plan.roleMatch.matchSource})`
                    : '默认：实现工程师 (builtin/implementer)',
                ),
                h('option', { value: 'default' }, '指定：默认角色'),
                state.routing.departmentIndex.departments.map((d) =>
                  h('option', { key: d.roleKey, value: d.roleKey }, `部门: ${d.name}`),
                ),
                roster.map((r) => h('option', { key: r.roleKey, value: r.roleKey }, `${r.name} (${r.roleKey.replace('builtin/', '')} · ${r.personaBytes} B)`)),
                memberSkills.map((s) =>
                  h('option', { key: s.key, value: s.key }, `成员: ${s.name} (${s.departmentName})`),
                ),
              ),
              plan.roleMatch
                ? h(
                    'div',
                    { className: 'fd-muted', 'data-testid': 'confirm-assignment-reason' },
                    `归属依据：${plan.roleMatch.assignment.reason}`,
                  )
                : null,
            )
          : null,
        h('div', { className: 'fd-muted' }, `生效解析：${plan.precedence}`),
      ),
      effectiveLean
        ? h(
            'section',
            { className: 'fd-card', 'data-testid': 'confirm-lean-coding-card' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, h(Icon, { name: 'shield', size: 'sm' }), ' 精简编码单次覆写 (ADR-0012)'),
              h(
                'span',
                { className: `fd-pill is-${LEAN_LEVEL_META[effectiveLeanResolved.level].tone}` },
                effectiveLeanResolved.level,
              ),
            ),
            h(
              'div',
              { className: 'fd-field' },
              h('label', { className: 'fd-label' }, '本次派发档位（仅单次生效，永不回写预设）'),
              h(
                'select',
                {
                  className: 'fd-select',
                  'data-testid': 'confirm-lean-level-select',
                  value: draft.leanCodingLevel,
                  onChange: (ev: Event) =>
                    actions.setConfirmDraft({
                      leanCodingLevel: (ev.target as HTMLSelectElement).value as LeanCodingLevel | '',
                    }),
                },
                h('option', { value: '' }, `跟随当前档位 (${wsLean.level})`),
                LEAN_CODING_LEVELS.map((lv) =>
                  h('option', { key: lv, value: lv }, `${lv} — ${LEAN_LEVEL_META[lv].summaryZh}`),
                ),
              ),
            ),
            h(
              'div',
              { className: `fd-callout is-${leanBudget.tone}`, 'data-testid': 'confirm-lean-budget-indicator' },
              h(
                'div',
                { className: 'fd-row-between' },
                h('strong', null, '差异化角色注入提示'),
                h('span', { className: 'fd-code-chip', 'data-testid': 'confirm-lean-budget-label' }, leanBudget.label),
              ),
              h('div', null, leanBudget.note),
              h(
                'div',
                { className: 'fd-muted' },
                'FLOWDECK-META v3: ',
                h(
                  'span',
                  { className: 'fd-code-chip' },
                  effectiveLeanResolved.level === 'off' ? '省略 leanLevel' : `leanLevel="${effectiveLeanResolved.level}"`,
                ),
                ' · Coordinator 0 B',
              ),
            ),
          )
        : null,
    ),
    h(
      'div',
      { className: 'fd-sticky-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-lg',
          'data-testid': 'confirm-dispatch-cancel-btn',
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
          'data-testid': 'confirm-dispatch-submit-btn',
          disabled: isSubmitting,
          onClick: () => actions.submitConfirmDispatch(),
        },
        h(Icon, { name: 'play', size: 'sm' }),
        isSubmitting ? ' 正在派发…' : ` 确认派发 (${selectedAgent})`,
      ),
    ),
  )
}
