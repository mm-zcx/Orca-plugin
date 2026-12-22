/**
 * packages/flowdeck/src/panel/views/WorkRouteView.ts
 *
 * Primary Tab 3: WorkRoute live console with:
 *   - Segmented filter (`全部` | `需处理` | `编排`)
 *   - Collapsible single-line routing health strip (`冷却 N · 并发 X/Y` + `熔断/水位`, hidden when smartRouting=false)
 *   - 4-tier single stream:
 *       1. Pending Decision Gates (P0a highest priority, steer via Coordinator)
 *       2. Blocked / Waiting tickets (focus / agent.resume)
 *       3. Active Working tickets (focus / PR Checks)
 *       4. Orchestration Runs (workerRead preview / safe stop / release)
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getEffectiveSmartRouting, type StatusBarSummary } from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'
import { DispatchBanner } from '../components/Banners.ts'
import { WaterlineCooldownPanel } from '../components/WaterlineCooldownPanel.ts'
import { CodeHygieneStrip } from '../components/CodeHygieneStrip.ts'

export function WorkRouteView(props: {
  readonly state: FlowDeckPanelState
  readonly summary: StatusBarSummary
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, summary, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const now = state.ui.now
  const pendingGates = state.workroute.gates.filter((g) => g.status === 'pending')
  const activeCooldowns = state.routing.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now)
  const totalWorking = Object.values(state.routing.concurrency).reduce((s, v) => s + v.working + v.starting, 0)
  const totalCap = Object.values(state.routing.config.routing.agentPolicies).reduce(
    (s, p) => s + (p.maxConcurrent || 0),
    0,
  )

  const filter = state.workroute.filter
  const showGates = filter !== 'orchestration'
  const showTickets = filter === 'all' || filter === 'attention'
  const showRuns = filter === 'all' || filter === 'orchestration'

  const attentionCount = pendingGates.length + summary.counts.blocked + summary.counts.waiting
  const visibleTickets = filter === 'attention'
    ? state.workroute.tickets.filter((t) => t.state === 'blocked' || t.state === 'waiting')
    : state.workroute.tickets

  const blockedTickets = visibleTickets.filter((t) => t.live !== false && (t.state === 'blocked' || t.state === 'waiting'))
  const workingTickets = visibleTickets.filter((t) => t.live !== false && t.state === 'working')
  const finishedTickets = visibleTickets.filter(
    (t) => t.live === false || (t.state !== 'blocked' && t.state !== 'waiting' && t.state !== 'working'),
  )
  const orderedTickets = [...blockedTickets, ...workingTickets, ...finishedTickets]

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-row-between' },
      h(
        'div',
        { className: 'fd-segbar fd-flex-1', 'data-testid': 'workroute-filter-bar' },
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'all' ? 'is-active' : ''}`,
            onClick: () => actions.setWorkRouteFilter('all'),
          },
          '全部',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'attention' ? 'is-active' : ''}`,
            onClick: () => actions.setWorkRouteFilter('attention'),
          },
          attentionCount > 0 ? `需处理 ${attentionCount}` : '需处理',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'orchestration' ? 'is-active' : ''}`,
            onClick: () => actions.setWorkRouteFilter('orchestration'),
          },
          state.workroute.runs.length > 0 ? `编排 ${state.workroute.runs.length}` : '编排',
        ),
      ),
    ),
    smart
      ? h(
          'div',
          { className: 'fd-card', 'data-testid': 'wr-routing-health-strip' },
          h(
            'div',
            { className: 'fd-row-between' },
            h(
              'div',
              { className: 'fd-wrap' },
              h(
                'span',
                { className: `fd-pill is-${activeCooldowns.length > 0 ? 'danger' : 'success'}` },
                h('span', { className: `fd-status-dot is-${activeCooldowns.length > 0 ? 'danger' : 'success'}` }),
                activeCooldowns.length > 0 ? `冷却 ${activeCooldowns.length}` : '路由健康',
              ),
              h('span', { className: 'fd-pill is-info' }, `并发 ${totalWorking}/${totalCap || '∞'}`),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-ghost',
                'data-testid': 'toggle-wr-strip-btn',
                onClick: () => actions.toggleWorkRouteStrip(),
              },
              state.workroute.stripExpanded ? '收起态势 ' : '熔断/水位 ',
              h(Icon, { name: 'chevronDown', size: 'sm' }),
            ),
          ),
          state.workroute.stripExpanded
            ? h(WaterlineCooldownPanel, { prefix: 'wr', state, actions })
            : null,
        )
      : null,
    h(CodeHygieneStrip, { state, actions }),
    h(DispatchBanner, { state, actions }),
    showGates && pendingGates.length > 0
      ? pendingGates.map((g) =>
          h(
            'section',
            { key: g.id, className: 'fd-callout is-danger', 'data-testid': `gate-card-${g.id}` },
            h(
              'div',
              { className: 'fd-callout-head' },
              h('span', null, `待裁决 Gate · #${g.ticketKey}`),
              h('span', { className: 'fd-pill is-danger' }, 'P0a 最高优'),
            ),
            h('div', null, h('strong', null, g.title)),
            h('div', null, g.detail),
            h(
              'div',
              { className: 'fd-wrap' },
              g.options.map((opt, idx) =>
                h(
                  'button',
                  {
                    key: `${g.id}-${idx}`,
                    type: 'button',
                    className: `fd-btn is-sm ${idx === 0 ? 'is-primary' : ''}`,
                    'data-testid': `resolve-gate-${g.id}-${idx}`,
                    onClick: () => actions.resolveGate(g.id, g.runId, opt),
                  },
                  opt,
                ),
              ),
            ),
          ),
        )
      : null,
    showTickets
      ? orderedTickets.map((t) => {
          const tone =
            t.state === 'blocked'
              ? 'danger'
              : (t.state === 'waiting'
                  ? 'warning'
                  : (t.state === 'working' && t.live !== false ? 'info' : 'muted'))
          const stateLabel =
            t.state === 'blocked'
              ? '阻塞'
              : (t.state === 'waiting'
                  ? '待输入'
                  : (t.state === 'working' && t.live !== false
                      ? '运行中'
                      : (t.state === 'stale' ? '已过期' : '已结束')))
          return h(
            'article',
            { key: t.key, className: 'fd-card', 'data-testid': `wr-ticket-${t.key}` },
            h(
              'div',
              { className: 'fd-row-between' },
              h(
                'div',
                { className: 'fd-row fd-flex-1' },
                h('span', { className: 'fd-key' }, `#${t.key}`),
                h('span', { className: 'fd-card-title' }, t.title),
              ),
              h(
                'span',
                { className: `fd-pill is-${tone}` },
                h('span', {
                  className: `fd-status-dot is-${tone}`,
                }),
                stateLabel,
              ),
            ),
            h(
              'div',
              { className: 'fd-card-sub' },
              `${t.agent} · ${t.surface} · ${t.branch}${t.pr ? ` · ${t.pr}` : ''} · ${t.updated}`,
            ),
            h(
              'div',
              { className: 'fd-wrap' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  onClick: () => actions.focusTicketSession(t.key, t.terminalId, t.workspaceId),
                },
                '聚焦会话',
              ),
              t.resumable || t.presence === 'exited'
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-sm',
                      'data-testid': `wr-resume-${t.key}`,
                      onClick: () => actions.resumeTicketSession(t.key, t.workspaceId),
                    },
                    '恢复会话',
                  )
                : null,
              t.pr
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-sm',
                      'data-testid': `wr-checks-${t.key}`,
                      onClick: () => actions.openPrChecks(t.workspaceId),
                    },
                    'PR Checks',
                  )
                : null,
            ),
          )
        })
      : null,
    showRuns && state.workroute.runs.length > 0
      ? state.workroute.runs.map((r) =>
          h(
            'article',
            { key: r.id, className: 'fd-card', 'data-testid': `wr-run-${r.id}` },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, h(Icon, { name: 'layers', size: 'sm' }), ' ', r.title),
              h('span', { className: 'fd-pill is-info' }, r.wavesDone),
            ),
            h('div', { className: 'fd-card-sub' }, `领队：${r.coordinator} · 活跃 Worker ${r.activeWorkers}`),
            r.workers && r.workers.length > 0
              ? h(
                  'div',
                  { className: 'fd-hop-list' },
                  r.workers.map((w) =>
                    h(
                      'div',
                      { key: w.dispatchId, className: 'fd-row-between' },
                      h(
                        'span',
                        { className: 'fd-muted fd-ellipsis' },
                        `${w.ticketKey ? `#${w.ticketKey} · ` : ''}${w.state} (${w.liveness})`,
                      ),
                      h(
                        'div',
                        { className: 'fd-row fd-no-shrink' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'fd-btn is-sm',
                            onClick: () => actions.readOrchestrationWorker(w.dispatchId),
                          },
                          '预览',
                        ),
                        w.liveness === 'live'
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'fd-btn is-sm is-danger-outline',
                                onClick: () => actions.stopOrchestrationWorker(w.dispatchId),
                              },
                              '停机',
                            )
                          : h(
                              'button',
                              {
                                type: 'button',
                                className: 'fd-btn is-sm',
                                onClick: () => actions.releaseOrchestrationWorker(w.dispatchId),
                              },
                              '释放',
                            ),
                      ),
                    ),
                  ),
                )
              : null,
          ),
        )
      : null,
    state.workroute.workerReadPreview
      ? h(
          'section',
          { className: 'fd-card', 'data-testid': 'worker-read-preview' },
          h(
            'div',
            { className: 'fd-row-between' },
            h('span', { className: 'fd-card-title' }, `Worker 输出 · ${state.workroute.workerReadPreview.dispatchId}`),
            h(
              'button',
              { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closeWorkerPreview() },
              h(Icon, { name: 'x', size: 'sm' }),
            ),
          ),
          state.workroute.workerReadPreview.messages.slice(-4).map((m) =>
            h('div', { key: m.id, className: 'fd-card-sub' }, `[${m.role}] ${m.text}`),
          ),
        )
      : null,
  )
}
