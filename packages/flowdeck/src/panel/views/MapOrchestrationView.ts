/**
 * packages/flowdeck/src/panel/views/MapOrchestrationView.ts
 *
 * Subview: Map one-click auto-dispatch deterministic precomputation preview:
 *   - Token savings evidence (`0 路由 MCP`, `领队载荷 34.9k -> 4.9k 字 (-85.9%)`, `~8.5k tok`)
 *   - Coordinator failover disclosure (Q4=A when balanced primary unavailable)
 *   - Vertically stacked wave cards with track/role/hop/WT write-conflict escalation/spillover/read-only manifest (<=80 files)
 *   - Per-ticket manual Agent override + one-click Coordinator launch
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getAgentDescriptors,
  listMemberSkillsWithDepartment,
  precomputeMapOrchestration,
  TRACK_META,
  type PlanPrincipleChecklistResult,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'

export interface RenderPlanPrincipleChecklistOptions {
  readonly testId?: string
  readonly onFixP4ToDefault?: (ticketKey: string) => void
}

/**
 * Reusable Plan Principle Checklist renderer (Spec §4.1 & §4.2; shared for T6 & T8):
 * - All pass -> single green line with the dynamic `N/N 通过` pill.
 * - Warnings only -> yellow callout with reasons and one-click P4 fix to default.
 * - Any blocking item -> red danger callout listing missing requirements.
 */
export function renderPlanPrincipleChecklist(
  checklist: PlanPrincipleChecklistResult,
  options: RenderPlanPrincipleChecklistOptions = {},
): VNode {
  const testId = options.testId || 'plan-principles-checklist'

  if (!checklist.hasBlocking && checklist.warningCount === 0) {
    return h(
      'section',
      {
        className: 'fd-card',
        'data-testid': testId,
        'data-status': 'pass',
      },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, checklist.summaryLine),
        h('span', { className: 'fd-pill is-success' }, `${checklist.passedCount}/${checklist.items.length} 通过`),
      ),
    )
  }

  const toneClass = checklist.hasBlocking ? 'is-danger' : 'is-warning'
  const statusAttr = checklist.hasBlocking ? 'blocking' : 'warning'
  const flaggedItems = checklist.items.filter((i) => i.status !== 'pass')

  return h(
    'div',
    {
      className: `fd-callout ${toneClass}`,
      'data-testid': testId,
      'data-status': statusAttr,
    },
    h(
      'div',
      { className: 'fd-callout-head' },
      h('span', null, checklist.summaryLine),
      h(
        'span',
        { className: `fd-pill ${checklist.hasBlocking ? 'is-danger' : 'is-warning'}` },
        checklist.hasBlocking
          ? `${checklist.blockingCount} 项阻止`
          : `${checklist.warningCount} 项提示`,
      ),
    ),
    flaggedItems.map((item) =>
      h(
        'div',
        {
          key: item.id,
          className: 'fd-row-between fd-wrap',
          'data-testid': `plan-principle-item-${item.id.toLowerCase()}`,
        },
        h(
          'div',
          { className: 'fd-flex-1' },
          h(
            'strong',
            null,
            `${item.id} [${item.status === 'blocking' ? '阻止' : '提示'}] ${item.name}：`,
          ),
          item.details.length > 0 ? item.details.join('；') : item.summary,
          item.quickFixHint
            ? h('div', { className: 'fd-muted' }, `建议：${item.quickFixHint}`)
            : null,
        ),
        item.id === 'P4' && item.status === 'warning' && options.onFixP4ToDefault && item.ticketKeys.length > 0
          ? h(
              'div',
              { className: 'fd-wrap' },
              item.ticketKeys.map((tk) =>
                h(
                  'button',
                  {
                    key: tk,
                    type: 'button',
                    className: 'fd-btn is-sm',
                    'data-testid': `plan-principle-fix-p4-${tk}`,
                    onClick: () => options.onFixP4ToDefault?.(tk),
                  },
                  `一键改默认 (#${tk})`,
                ),
              ),
            )
          : null,
      ),
    ),
  )
}

export function MapOrchestrationView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const ctx = previewContextFromState(state)
  const mapTickets = state.map.containers.length > 0
    ? state.map.tickets
    : (state.map.tickets.length > 0 ? state.map.tickets : state.board.tickets)
  // B7: strictly filter open tickets; never fall back to closed tickets
  const openMapTickets = mapTickets.filter((t) => t.state !== 'closed')
  const closedCount = mapTickets.length - openMapTickets.length
  const isArchived = state.map.mapState === 'closed'
  const canLaunch = !isArchived && openMapTickets.length > 0
  const disabledReason = isArchived
    ? '当前容器已归档，无法启动编排领队。'
    : (openMapTickets.length === 0
        ? (closedCount > 0
            ? `已排除 ${closedCount} 张已关闭子票，当前无未关闭子票可编排。`
            : '当前容器暂无可编排子票。')
        : null)
  const preview = precomputeMapOrchestration(ctx, openMapTickets, state.map.overrides)
  const agents = Object.values(getAgentDescriptors(state.routing.catalog))
  const departments = state.routing.departmentIndex.departments
  const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills)
  const m = preview.metrics
  const isLaunching = state.ui.busyAction === 'launch-coordinator'
  const blockedByPrinciples = canLaunch && preview.checklist.hasBlocking
  const effectiveDisabledReason = blockedByPrinciples
    ? preview.checklist.summaryLine
    : disabledReason

  // Resolve active orchestration task / worker per ticket from live non-legacy runs (Spec §4.3)
  const settledStatuses = new Set(['completed', 'failed', 'cancelled', 'canceled'])
  const activeRunTargetByTicket = new Map<
    string,
    { readonly runId: string; readonly taskId?: string; readonly dispatchId?: string; readonly state: string }
  >()
  for (const run of state.workroute.runs) {
    if (run.legacy === true || run.id.startsWith('pending-coordinator:')) continue
    const workersByTask = new Map<string, { dispatchId: string; state: string; liveness: string }>()
    for (const w of run.workers ?? []) {
      if (w.taskId && !workersByTask.has(w.taskId)) {
        workersByTask.set(w.taskId, { dispatchId: w.dispatchId, state: w.state, liveness: w.liveness })
      }
      if (w.ticketKey && !activeRunTargetByTicket.has(w.ticketKey)) {
        const activeTask = (run.tasks ?? []).find(
          (t) => t.id === w.taskId || (t.ticketKey === w.ticketKey && !settledStatuses.has(t.status.toLowerCase())),
        )
        if (w.liveness === 'live' || w.terminalState === 'retained' || activeTask) {
          activeRunTargetByTicket.set(w.ticketKey, {
            runId: run.id,
            taskId: activeTask?.id ?? w.taskId,
            dispatchId: w.dispatchId,
            state: activeTask?.status || w.state,
          })
        }
      }
    }
    for (const t of run.tasks ?? []) {
      if (!t.ticketKey || t.title.trim() === '等待裁决') continue
      if (settledStatuses.has(t.status.toLowerCase())) continue
      if (!activeRunTargetByTicket.has(t.ticketKey)) {
        const w = workersByTask.get(t.id)
        activeRunTargetByTicket.set(t.ticketKey, {
          runId: run.id,
          taskId: t.id,
          dispatchId: w?.dispatchId,
          state: t.status,
        })
      }
    }
  }
  const redispatchFeedback = state.map.redispatchFeedback ?? null
  const redispatchBusyTicket = state.map.redispatchBusyTicket ?? null
  const skillFollowUpTicket = state.map.skillFollowUpTicket ?? null
  const skillFollowUpDraft = state.map.skillFollowUpDraft ?? { skillKey: '', text: '' }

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
          disabled: isLaunching,
          onClick: () => actions.closeSubview(),
        },
        h(Icon, { name: 'arrowLeft' }),
      ),
      h(
        'span',
        { className: 'fd-subview-title' },
        `${state.map.mapKey ? `Map #${state.map.mapKey}` : 'Map'} · 一键自动分配编排预览`,
      ),
    ),
    h(
      'div',
      { className: 'fd-main', 'data-testid': 'fd-main' },
      !canLaunch && disabledReason
        ? h(
            'div',
            { className: 'fd-callout is-warning', 'data-testid': 'map-orch-disabled-callout' },
            h('div', { className: 'fd-callout-head' }, h('span', null, '编排入口已禁用')),
            h('div', null, disabledReason),
          )
        : null,
      canLaunch
        ? renderPlanPrincipleChecklist(preview.checklist, {
            onFixP4ToDefault: (ticketKey) => actions.setMapTicketAssignment(ticketKey, 'default'),
          })
        : null,
      redispatchFeedback
        ? h(
            Fragment,
            null,
            h(
              'div',
              {
                className: `fd-callout ${redispatchFeedback.ok ? 'is-info' : 'is-danger'}`,
                'data-testid': 'map-redispatch-feedback',
                'data-mode': redispatchFeedback.mode,
              },
              h(
                'div',
                { className: 'fd-callout-head' },
                h(
                  'span',
                  null,
                  redispatchFeedback.mode === 'redispatch_new_task'
                    ? `#${redispatchFeedback.ticketKey} 改归属重派`
                    : `#${redispatchFeedback.ticketKey} 同 Worker skill 补充`,
                ),
                h(
                  'span',
                  { className: `fd-pill ${redispatchFeedback.ok ? 'is-success' : 'is-danger'}` },
                  redispatchFeedback.ok ? '已发送' : '已阻止/失败',
                ),
              ),
              h('div', null, redispatchFeedback.message),
              redispatchFeedback.followUpCommand
                ? h('div', { className: 'fd-muted' }, `命令：${redispatchFeedback.followUpCommand}`)
                : null,
            ),
            redispatchFeedback.principleChecklist
              ? renderPlanPrincipleChecklist(redispatchFeedback.principleChecklist, {
                  testId: 'redispatch-principles-checklist',
                  onFixP4ToDefault: (ticketKey) => actions.setMapTicketAssignment(ticketKey, 'default'),
                })
              : null,
          )
        : null,
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'map-precompute-summary' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, h(Icon, { name: 'zap', size: 'sm' }), ' Worker 确定性预计算完成'),
          h('span', { className: 'fd-pill is-success' }, '0 路由 MCP'),
        ),
        h(
          'div',
          { className: 'fd-pills' },
          h('span', { className: 'fd-pill is-info' }, `领队载荷 34.9k → ${(m.unifiedChars / 1000).toFixed(1)}k 字 (-${m.savedPct}%)`),
          h('span', { className: 'fd-pill is-muted' }, `约省 ~${(m.savedTokens / 1000).toFixed(1)}k tok`),
          closedCount > 0
            ? h('span', { className: 'fd-pill is-muted', 'data-testid': 'map-orch-excluded-closed' }, `已排除 ${closedCount} 张已关闭子票`)
            : null,
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '已离线落盘 ',
          h('span', { className: 'fd-code-chip' }, 'specs/*.md'),
          ' + ',
          h('span', { className: 'fd-code-chip' }, 'plan.json (4跳)'),
          ' + ',
          h('span', { className: 'fd-code-chip' }, 'coordinator-pack.md'),
          '（仅内联 ',
          h('span', { className: 'fd-code-chip' }, 'retry-1'),
          '；3 次失败触发人工硬门控 Q3=A）。',
        ),
      ),
      preview.coordinator.switched
        ? h(
            'div',
            { className: 'fd-callout is-warning', 'data-testid': 'coordinator-failover-preview' },
            h('div', { className: 'fd-callout-head' }, h('span', null, '领队路由自动避险 (Q4=A 诚实披露)')),
            h(
              'div',
              null,
              'Balanced 主跳 ',
              h('strong', null, 'claude'),
              ' 不可用，启动 Coordinator Chat 时将自动切换至 ',
              h('strong', null, preview.coordinator.hop.agent),
              `（${preview.coordinator.reason}）。`,
            ),
          )
        : h(
            'div',
            { className: 'fd-card' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, 'Coordinator 领队路由 (Balanced)'),
              h('span', { className: 'fd-pill is-success' }, `${preview.coordinator.hop.agent} · 就绪`),
            ),
          ),
      preview.waves.map((w) =>
        h(
          'section',
          { key: w.waveNum, className: 'fd-wave-box', 'data-testid': `map-wave-${w.waveNum}` },
          h(
            'div',
            { className: 'fd-row-between' },
            h('span', { className: 'fd-card-title' }, `波次 ${w.waveNum} (${w.items.length} 票并行)`),
            h('span', { className: 'fd-muted fd-nowrap' }, 'Deep > Bal > Exec'),
          ),
          w.items.map((it) =>
            h(
              'div',
              { key: it.ticket.key, className: 'fd-wave-item', 'data-testid': `map-wave-ticket-${it.ticket.key}` },
              h(
                'div',
                { className: 'fd-row-between' },
                h(
                  'div',
                  { className: 'fd-row fd-flex-1' },
                  h('span', { className: 'fd-key' }, `#${it.ticket.key}`),
                  h('span', { className: 'fd-card-title' }, it.ticket.title),
                ),
              ),
              h(
                'div',
                { className: 'fd-wrap' },
                preview.smart
                  ? h('span', { className: `fd-pill is-${TRACK_META[it.trackInfo.track].tone}` }, TRACK_META[it.trackInfo.track].short)
                  : null,
                it.assignment
                  ? h(
                      'span',
                      {
                        className: `fd-pill is-${it.assignment.kind === 'department' ? 'purple' : (it.assignment.kind === 'member_skill' ? 'info' : 'muted')}`,
                        'data-testid': `map-assignment-pill-${it.ticket.key}`,
                      },
                      it.assignment.kind === 'department'
                        ? `部门: ${it.assignment.departmentName || it.assignment.roleName}`
                        : (it.assignment.kind === 'member_skill'
                            ? `成员: ${it.assignment.roleName}`
                            : `默认 (${it.assignment.roleName})`),
                    )
                  : null,
                h(
                  'span',
                  { className: `fd-pill is-${it.hopIndex > 0 ? 'warning' : 'info'}` },
                  `${it.selectedAgent}${it.hopIndex > 0 ? ` (备${it.hopIndex})` : ''}`,
                ),
                h(
                  'span',
                  { className: `fd-pill is-${it.isolation === 'new-child' ? 'purple' : 'muted'}` },
                  it.isolation === 'new-child' ? 'Ticket Worktree' : '当前工作区',
                ),
                it.writeTools
                  ? h('span', { className: 'fd-pill is-muted', 'data-testid': `map-perm-${it.ticket.key}` }, '可写')
                  : h('span', { className: 'fd-pill is-success', 'data-testid': `map-perm-${it.ticket.key}` }, '只读清单 ≤80 文件'),
              ),
              it.assignment
                ? h(
                    'div',
                    { className: 'fd-muted', 'data-testid': `map-assignment-reason-${it.ticket.key}` },
                    `归属依据：${it.assignment.reason}`,
                  )
                : null,
              it.writeConflictNote
                ? h('div', { className: 'fd-muted fd-text-purple' }, it.writeConflictNote)
                : null,
              it.concEdgeNote
                ? h('div', { className: 'fd-muted fd-text-warning' }, it.concEdgeNote)
                : null,
              it.fidelityNotes.length > 0
                ? h('div', { className: 'fd-muted' }, it.fidelityNotes[0])
                : null,
              h(
                'div',
                { className: 'fd-row-between fd-wrap' },
                preview.smart
                  ? h(
                      'select',
                      {
                        className: 'fd-select fd-select-compact',
                        'data-testid': `map-assignment-${it.ticket.key}`,
                        value: state.map.overrides[it.ticket.key]?.roleKey || '',
                        onChange: (ev: Event) =>
                          actions.setMapTicketAssignment(it.ticket.key, (ev.target as HTMLSelectElement).value),
                      },
                      h(
                        'option',
                        { value: '' },
                        `归属: 自动 (${it.assignment?.kind === 'department' ? it.assignment.departmentName : '默认'})`,
                      ),
                      h('option', { value: 'default' }, `指定: 默认 (${TRACK_META[it.trackInfo.track].short})`),
                      departments.map((d) =>
                        h('option', { key: d.roleKey, value: d.roleKey }, `指定部门: ${d.name}`),
                      ),
                      memberSkills.map((s) =>
                        h('option', { key: s.key, value: s.key }, `指定成员: ${s.name} (${s.departmentName})`),
                      ),
                    )
                  : h(
                      'span',
                      { className: 'fd-muted fd-ellipsis' },
                      it.retry1 ? `内联 retry-1: ${it.retry1.agent}` : '无次级备用',
                    ),
                h(
                  'select',
                  {
                    className: 'fd-select fd-select-compact',
                    'data-testid': `map-override-${it.ticket.key}`,
                    value: state.map.overrides[it.ticket.key]?.agent || '',
                    onChange: (ev: Event) =>
                      actions.setMapTicketAgent(it.ticket.key, (ev.target as HTMLSelectElement).value),
                  },
                  h('option', { value: '' }, `自动 (${it.selectedAgent})`),
                  agents.map((a) => h('option', { key: a.id, value: a.id }, `手动: ${a.name}`)),
                ),
              ),
              (() => {
                const activeTarget = activeRunTargetByTicket.get(it.ticket.key)
                if (!activeTarget) return null
                const busyThis = redispatchBusyTicket === it.ticket.key
                const followUpOpen = skillFollowUpTicket === it.ticket.key
                return h(
                  'div',
                  { className: 'fd-field', 'data-testid': `map-active-task-${it.ticket.key}` },
                  h(
                    'div',
                    { className: 'fd-row-between fd-wrap' },
                    h(
                      'span',
                      { className: 'fd-muted' },
                      `活动任务：${activeTarget.taskId || activeTarget.runId}${activeTarget.dispatchId ? ` · ${activeTarget.dispatchId}` : ''}（换归属=取消旧任务并新建，不放宽写权限）`,
                    ),
                    h(
                      'div',
                      { className: 'fd-row fd-wrap' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-sm is-primary',
                          disabled: Boolean(redispatchBusyTicket),
                          'data-testid': `map-redispatch-${it.ticket.key}`,
                          onClick: () =>
                            actions.redispatchMapTicket(it.ticket.key, {
                              runId: activeTarget.runId,
                              taskId: activeTarget.taskId,
                              dispatchId: activeTarget.dispatchId,
                            }),
                        },
                        busyThis ? '重派中…' : '改归属并重派',
                      ),
                      activeTarget.dispatchId
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'fd-btn is-sm',
                              disabled: Boolean(redispatchBusyTicket),
                              'data-testid': `map-skill-followup-toggle-${it.ticket.key}`,
                              onClick: () => actions.toggleMapSkillFollowUp(it.ticket.key),
                            },
                            followUpOpen ? '收起 skill 补充' : 'skill 补一句',
                          )
                        : null,
                    ),
                  ),
                  followUpOpen && activeTarget.dispatchId
                    ? h(
                        'div',
                        {
                          className: 'fd-callout is-info',
                          'data-testid': `map-skill-followup-form-${it.ticket.key}`,
                        },
                        h(
                          'div',
                          { className: 'fd-muted' },
                          `skill 加载不对时仅给同一 Worker（dispatch:${activeTarget.dispatchId}）补一句话，不新建任务。`,
                        ),
                        h(
                          'div',
                          { className: 'fd-row fd-wrap' },
                          h(
                            'select',
                            {
                              className: 'fd-select fd-select-compact',
                              'data-testid': `map-skill-followup-skill-${it.ticket.key}`,
                              value: skillFollowUpDraft.skillKey,
                              onChange: (ev: Event) =>
                                actions.setMapSkillFollowUpDraft({
                                  skillKey: (ev.target as HTMLSelectElement).value,
                                }),
                            },
                            h('option', { value: '' }, '选择成员 skill（可选）'),
                            memberSkills.map((s) =>
                              h('option', { key: s.key, value: s.key }, `${s.name} (${s.departmentName})`),
                            ),
                          ),
                          h('input', {
                            type: 'text',
                            className: 'fd-input fd-flex-1',
                            placeholder: '补充一句要加载或更正的 skill 说明',
                            'data-testid': `map-skill-followup-input-${it.ticket.key}`,
                            value: skillFollowUpDraft.text,
                            onInput: (ev: Event) =>
                              actions.setMapSkillFollowUpDraft({
                                text: (ev.target as HTMLInputElement).value,
                              }),
                          }),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'fd-btn is-sm is-primary',
                              disabled: Boolean(redispatchBusyTicket),
                              'data-testid': `map-skill-followup-send-${it.ticket.key}`,
                              onClick: () =>
                                actions.sendMapWorkerSkillFollowUp(it.ticket.key, {
                                  runId: activeTarget.runId,
                                  dispatchId: activeTarget.dispatchId!,
                                }),
                            },
                            '发给同 Worker',
                          ),
                        ),
                      )
                    : null,
                )
              })(),
            ),
          ),
        ),
      ),
    ),
    h(
      'div',
      { className: 'fd-sticky-actions' },
      h(
        'button',
        { type: 'button', className: 'fd-btn is-lg', disabled: isLaunching, onClick: () => actions.closeSubview() },
        '取消',
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-primary is-lg is-flex',
          'data-testid': 'launch-coordinator-btn',
          disabled: isLaunching || !canLaunch || blockedByPrinciples,
          title: effectiveDisabledReason || undefined,
          onClick: () => actions.launchMapCoordinator(),
        },
        h(Icon, { name: 'play', size: 'sm' }),
        isLaunching ? ' 正在启动编排领队…' : ` 启动编排领队 (${m.ticketCount} 张)`,
      ),
    ),
  )
}
