/**
 * packages/flowdeck/src/panel/views/WorkRouteView.ts
 *
 * Primary Tab 3: WorkRoute live console (U4):
 *   - 3-segment filter (`全部` | `需处理 N` (= totalAttention) | `编排 N` (includes Gates + Runs))
 *   - Freshness header (`更新于 N 秒前` + refresh button)
 *   - Distinct loading skeleton, error danger Callout + retry, 3 empty states,
 *     `liveStatusAvailable === false` warning, `orchestration.available === false` subtle warning
 *   - Honest card action rows: max 2 explicit buttons + `···` overflow menu (zero wrapping)
 *   - Inline `role="alertdialog"` confirmation for destructive Stop & Dismiss (zero native confirm dialogs)
 *   - Gate `sent` -> "待 Coordinator Chat 确认" / 15s "未确认" with retry + refresh
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState, PendingDangerConfirmState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getEffectiveSmartRouting,
  isActiveWorkRouteTicket,
  type PanelGateItem,
  type PanelRunItem,
  type PanelWorkRouteItem,
  type StatusBarSummary,
} from '../domain/routing-preview.ts'
import {
  formatCoordinatorFailoverHeading,
  formatSyncedAgo,
  getRuntimeVisualState,
  isNonLegacyPendingGate,
  selectAttentionWorkers,
} from '../domain/work-route-takeover.ts'
import { normalizeTicketKey } from '../../shared/work-route-urgency.ts'
import { Icon } from '../components/Icons.ts'
import { WaterlineCooldownPanel } from '../components/WaterlineCooldownPanel.ts'
import { CodeHygieneStrip } from '../components/CodeHygieneStrip.ts'
import {
  CoordinatorAttentionCards,
  selectCoordinatorAttentionRuns,
} from '../components/CoordinatorAttentionCards.ts'

function renderSkeletonCards(): VNode {
  return h(
    'div',
    { className: 'fd-card-grid', 'aria-busy': 'true', 'data-testid': 'wr-loading-skeleton' },
    [0, 1, 2].map((idx) =>
      h(
        'div',
        { key: `wr-skel-${idx}`, className: 'fd-skeleton-card' },
        h('span', { className: 'fd-skeleton-line', style: { width: '38%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '86%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '58%' } }),
      ),
    ),
  )
}

function renderInlineDangerConfirm(
  req: PendingDangerConfirmState,
  busy: boolean,
  actions: FlowDeckPanelActions,
): VNode {
  const confirmLabel = req.kind === 'stop-worker' ? '确认停机' : '确认清理'
  return h(
    'div',
    {
      className: 'fd-callout is-danger',
      role: 'alertdialog',
      'aria-label': req.title,
      'data-testid': 'wr-confirm-danger-dialog',
    },
    h('div', { className: 'fd-callout-head' }, h('span', null, req.title)),
    h('div', null, req.detail),
    h(
      'div',
      { className: 'fd-row' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-sm is-ghost',
          disabled: busy,
          'data-testid': 'wr-confirm-danger-cancel',
          onClick: () => actions.cancelConfirmDanger(),
        },
        '取消',
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-sm is-danger',
          disabled: busy,
          'data-testid': 'wr-confirm-danger-submit',
          onClick: () => actions.confirmPendingDanger(),
        },
        busy ? '处理中…' : confirmLabel,
      ),
    ),
  )
}

export function WorkRouteView(props: {
  readonly state: FlowDeckPanelState
  readonly summary: StatusBarSummary
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, summary, actions } = props
  const wr = state.workroute
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const now = state.ui.now
  const activeCooldowns = state.routing.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now)
  const totalWorking = Object.values(state.routing.concurrency).reduce((s, v) => s + v.working + v.starting, 0)
  const totalCap = Object.values(state.routing.config.routing.agentPolicies).reduce(
    (s, p) => s + (p.maxConcurrent || 0),
    0,
  )

  const pendingGates = wr.gates.filter((g) => isNonLegacyPendingGate(g, wr.runs))
  const coordAttentionRuns = selectCoordinatorAttentionRuns(wr.runs)
  const nonLegacyRuns = wr.runs.filter((r) => r.legacy !== true)
  const legacyRuns = wr.runs.filter((r) => r.legacy === true)

  const filter = wr.filter
  const attentionCount = summary.counts.totalAttention

  // Active live workers indexed by normalized ticket key for `··· -> 停机`
  const liveWorkerByTicket = new Map<string, string>()
  for (const run of nonLegacyRuns) {
    for (const w of run.workers || []) {
      if (w.liveness === 'live' && w.ticketKey) {
        const norm = normalizeTicketKey(w.ticketKey)
        if (norm && !liveWorkerByTicket.has(norm)) {
          liveWorkerByTicket.set(norm, w.dispatchId)
        }
      }
    }
  }

  // Classify WorkRoute tickets strictly via canonical `isActiveWorkRouteTicket`
  const activeBlocked = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === 'blocked')
  const activeWaiting = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === 'waiting')
  const activeWorking = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === 'working')
  const activeTickets = [...activeBlocked, ...activeWaiting, ...activeWorking]
  const finishedTickets = wr.tickets.filter((t) => !isActiveWorkRouteTicket(t))

  // Attention stream: pending Gates + active blocked/waiting tickets + deduped attention workers
  const attentionTickets = [...activeBlocked, ...activeWaiting]
  const attentionShownKeys = new Set(attentionTickets.map((t) => normalizeTicketKey(t.key)).filter(Boolean))
  const attentionWorkers = selectAttentionWorkers(wr.runs, attentionShownKeys)

  // Orchestration stream: pending Gates + non-legacy Runs + orchestration-linked tickets + collapsible legacy Runs
  const orchestrationTickets = wr.tickets.filter((t) => Boolean(t.orchestrationRunId))

  const collapseFinished =
    (pendingGates.length > 0 || activeTickets.length > 0)
    && finishedTickets.length > 3
    && !wr.finishedExpanded

  const renderGateCard = (g: PanelGateItem): VNode => {
    const conf = wr.gateConfirmations[g.id]
    const isLocated = wr.locatedTarget?.kind === 'gate' && wr.locatedTarget.key === g.id
    const isLocked = conf?.status === 'sending' || conf?.status === 'awaiting_confirm'
    const isUnconfirmed = conf?.status === 'unconfirmed'
    const gateVisual = getRuntimeVisualState('gate')

    return h(
      'section',
      {
        key: g.id,
        className: `fd-callout is-danger${isLocated ? ' fd-is-located is-located' : ''}`,
        'data-testid': `gate-card-${g.id}`,
      },
      h(
        'div',
        { className: 'fd-callout-head' },
        h(
          'span',
          { className: 'fd-row' },
          h('span', { className: `fd-status-dot is-${gateVisual.tone}${gateVisual.pulse ? ' is-pulse' : ''}` }),
          `${gateVisual.label} Gate · #${g.ticketKey}`,
        ),
        h('span', { className: 'fd-pill is-danger' }, 'P0a 最高优'),
      ),
      h('div', null, h('strong', null, g.title)),
      h('div', null, g.detail),
      conf?.status === 'sending'
        ? h('div', { className: 'fd-muted', 'data-testid': `gate-status-${g.id}` }, `正在发送「${conf.optionText}」至 Coordinator Chat…`)
        : null,
      conf?.status === 'awaiting_confirm'
        ? h(
            'div',
            { className: 'fd-muted', 'data-testid': `gate-status-${g.id}` },
            `已发送「${conf.optionText}」，待 Coordinator Chat 确认`,
          )
        : null,
      isUnconfirmed && conf
        ? h(
            'div',
            { className: 'fd-row-between', 'data-testid': `gate-status-${g.id}` },
            h('span', { className: 'fd-text-warning' }, `「${conf.optionText}」未确认（超过 15 秒无响应）`),
            h(
              'div',
              { className: 'fd-row fd-no-shrink' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-xs',
                  'data-testid': `gate-retry-${g.id}`,
                  onClick: () => actions.resolveGate(g.id, g.runId, conf.optionText),
                },
                '重试',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-xs is-ghost',
                  'data-testid': `gate-refresh-${g.id}`,
                  onClick: () => actions.retryWorkRouteSync(),
                },
                '刷新',
              ),
            ),
          )
        : null,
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
              disabled: isLocked,
              'data-testid': `resolve-gate-${g.id}-${idx}`,
              onClick: () => actions.resolveGate(g.id, g.runId, opt),
            },
            opt,
          ),
        ),
      ),
    )
  }

  const renderTicketCard = (t: PanelWorkRouteItem): VNode => {
    const active = isActiveWorkRouteTicket(t)
    const visualKind = active ? t.state : (t.state === 'stale' ? 'stale' : 'done')
    const visual = getRuntimeVisualState(visualKind, { surface: t.surface })
    const isLocated = wr.locatedTarget?.kind === 'ticket' && normalizeTicketKey(wr.locatedTarget.key) === normalizeTicketKey(t.key)
    const pendingLabel = wr.pendingActions[`ticket:${t.key}`] || null
    const menuKey = `ticket:${t.key}`
    const menuOpen = wr.openMenuKey === menuKey
    const showDismissConfirm = wr.confirmDanger?.kind === 'dismiss-ticket' && wr.confirmDanger.targetId === t.key
    const liveDispatchId = liveWorkerByTicket.get(normalizeTicketKey(t.key))
    const showStopConfirm = Boolean(liveDispatchId && wr.confirmDanger?.kind === 'stop-worker' && wr.confirmDanger.targetId === liveDispatchId)

    // Explicit buttons (strictly <= 2) + `···` overflow menu (#139 §4.1)
    const explicitButtons: VNode[] = []
    const menuItems: VNode[] = []

    if (active && t.surface === 'Terminal' && t.terminalId) {
      explicitButtons.push(
        h(
          'button',
          {
            key: 'primary',
            type: 'button',
            className: 'fd-btn is-sm is-flex',
            disabled: Boolean(pendingLabel),
            'data-testid': `wr-focus-${t.key}`,
            onClick: () => actions.focusTicketSession(t.key, t.terminalId, t.workspaceId),
          },
          pendingLabel || visual.takeoverVerb || '切到终端',
        ),
        h(
          'button',
          {
            key: 'detail',
            type: 'button',
            className: 'fd-btn is-sm is-ghost fd-no-shrink',
            'data-testid': `wr-detail-${t.key}`,
            onClick: () => actions.openTicketDetail(t.key, 'board'),
          },
          '查看工单',
        ),
      )
      menuItems.push(
        h(
          'button',
          {
            key: 'open-ws',
            type: 'button',
            className: 'fd-skill-row',
            'data-testid': `wr-menu-open-ws-${t.key}`,
            onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId),
          },
          '打开工作区',
        ),
      )
      if (t.pr) {
        menuItems.push(
          h(
            'button',
            {
              key: 'checks',
              type: 'button',
              className: 'fd-skill-row',
              'data-testid': `wr-checks-${t.key}`,
              onClick: () => actions.openPrChecks(t.workspaceId),
            },
            'Orca Checks',
          ),
        )
      }
      if (liveDispatchId) {
        menuItems.push(
          h(
            'button',
            {
              key: 'stop',
              type: 'button',
              className: 'fd-skill-row fd-text-danger',
              'data-testid': `wr-menu-stop-${t.key}`,
              onClick: () => actions.requestConfirmDanger({
                kind: 'stop-worker',
                targetId: liveDispatchId,
                title: `确认停机 #${t.key} Worker？`,
                detail: `停机将向 Worker ${liveDispatchId} 发送终止信号，操作不可撤销。`,
              }),
            },
            '停机',
          ),
        )
      }
    } else if (active) {
      // Active Chat Session
      explicitButtons.push(
        h(
          'button',
          {
            key: 'primary',
            type: 'button',
            className: 'fd-btn is-sm is-flex',
            disabled: Boolean(pendingLabel),
            'data-testid': `wr-open-chat-${t.key}`,
            onClick: () => actions.takeOverTicket(t.key, 'workroute'),
          },
          pendingLabel || visual.takeoverVerb || '打开会话',
        ),
        h(
          'button',
          {
            key: 'detail',
            type: 'button',
            className: 'fd-btn is-sm is-ghost fd-no-shrink',
            'data-testid': `wr-detail-${t.key}`,
            onClick: () => actions.openTicketDetail(t.key, 'board'),
          },
          '查看工单',
        ),
      )
      menuItems.push(
        h(
          'button',
          {
            key: 'open-ws',
            type: 'button',
            className: 'fd-skill-row',
            'data-testid': `wr-menu-open-ws-${t.key}`,
            onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId),
          },
          '打开工作区',
        ),
      )
      if (t.pr) {
        menuItems.push(
          h(
            'button',
            {
              key: 'checks',
              type: 'button',
              className: 'fd-skill-row',
              'data-testid': `wr-checks-${t.key}`,
              onClick: () => actions.openPrChecks(t.workspaceId),
            },
            'Orca Checks',
          ),
        )
      }
    } else if (t.resumable === true) {
      // Exited & Resumable: `恢复会话` strictly gated on `resumable === true && !active`
      explicitButtons.push(
        h(
          'button',
          {
            key: 'resume',
            type: 'button',
            className: 'fd-btn is-sm is-flex',
            disabled: Boolean(pendingLabel),
            'data-testid': `wr-resume-${t.key}`,
            onClick: () => actions.resumeTicketSession(t.key, t.workspaceId),
          },
          pendingLabel || '恢复会话',
        ),
        h(
          'button',
          {
            key: 'open-ws',
            type: 'button',
            className: 'fd-btn is-sm fd-no-shrink',
            disabled: Boolean(pendingLabel),
            'data-testid': `wr-open-ws-${t.key}`,
            onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId),
          },
          '打开工作区',
        ),
      )
      menuItems.push(
        h(
          'button',
          {
            key: 'new-session',
            type: 'button',
            className: 'fd-skill-row',
            'data-testid': `wr-menu-new-session-${t.key}`,
            onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId),
          },
          '新开会话',
        ),
        h(
          'button',
          {
            key: 'dismiss',
            type: 'button',
            className: 'fd-skill-row fd-text-danger',
            'data-testid': `wr-menu-dismiss-${t.key}`,
            onClick: () => actions.requestConfirmDanger({
              kind: 'dismiss-ticket',
              targetId: t.key,
              title: `确认清理 #${t.key} 的运行记录？`,
              detail: '清理后该记录将从运行态列表移除，不可撤销。',
            }),
          },
          '清理记录',
        ),
      )
      if (t.releasable) {
        menuItems.push(
          h(
            'button',
            {
              key: 'release',
              type: 'button',
              className: 'fd-skill-row',
              'data-testid': `wr-menu-release-${t.key}`,
              onClick: () => actions.releaseTicketRecord(t.key),
            },
            '释放误报',
          ),
        )
      }
      menuItems.push(
        h(
          'button',
          {
            key: 'detail',
            type: 'button',
            className: 'fd-skill-row',
            onClick: () => actions.openTicketDetail(t.key, 'board'),
          },
          '查看工单',
        ),
      )
    } else {
      // Finished / Stale / Non-resumable
      if (t.presence !== 'worktree-deleted') {
        explicitButtons.push(
          h(
            'button',
            {
              key: 'open-ws',
              type: 'button',
              className: 'fd-btn is-sm is-flex',
              disabled: Boolean(pendingLabel),
              'data-testid': `wr-open-ws-${t.key}`,
              onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId),
            },
            pendingLabel || '打开工作区',
          ),
        )
      } else {
        explicitButtons.push(
          h(
            'button',
            {
              key: 'new-session',
              type: 'button',
              className: 'fd-btn is-sm is-flex',
              disabled: Boolean(pendingLabel),
              'data-testid': `wr-new-session-${t.key}`,
              onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId),
            },
            pendingLabel || '新开会话',
          ),
        )
      }
      menuItems.push(
        h(
          'button',
          {
            key: 'new-session',
            type: 'button',
            className: 'fd-skill-row',
            'data-testid': `wr-menu-new-session-${t.key}`,
            onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId),
          },
          '新开会话',
        ),
        h(
          'button',
          {
            key: 'dismiss',
            type: 'button',
            className: 'fd-skill-row fd-text-danger',
            'data-testid': `wr-menu-dismiss-${t.key}`,
            onClick: () => actions.requestConfirmDanger({
              kind: 'dismiss-ticket',
              targetId: t.key,
              title: `确认清理 #${t.key} 的运行记录？`,
              detail: '清理后该记录将从运行态列表移除，不可撤销。',
            }),
          },
          '清理记录',
        ),
      )
      if (t.releasable) {
        menuItems.push(
          h(
            'button',
            {
              key: 'release',
              type: 'button',
              className: 'fd-skill-row',
              'data-testid': `wr-menu-release-${t.key}`,
              onClick: () => actions.releaseTicketRecord(t.key),
            },
            '释放误报',
          ),
        )
      }
      menuItems.push(
        h(
          'button',
          {
            key: 'detail',
            type: 'button',
            className: 'fd-skill-row',
            onClick: () => actions.openTicketDetail(t.key, 'board'),
          },
          '查看工单',
        ),
      )
    }

    return h(
      'article',
      {
        key: t.key,
        className: `fd-card${isLocated ? ' fd-is-located is-located' : ''}`,
        'data-testid': `wr-ticket-${t.key}`,
        'data-workroute-ticket': t.key,
      },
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
          { className: `fd-pill is-${visual.tone}` },
          h('span', {
            className: `fd-status-dot is-${visual.tone}${visual.pulse ? ' is-pulse' : ''}`,
          }),
          visual.label,
        ),
      ),
      h(
        'div',
        { className: 'fd-card-sub' },
        `${t.agent} · ${t.surface} · ${t.branch}${t.pr ? ` · ${t.pr}` : ''} · ${t.updated}`,
      ),
      h(
        'div',
        { className: 'fd-card-actions', 'data-testid': `wr-actions-${t.key}` },
        ...explicitButtons.slice(0, 2),
        h(
          'div',
          { className: 'fd-card-menu-anchor' },
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm is-ghost fd-no-shrink',
              'aria-haspopup': 'menu',
              'aria-expanded': menuOpen ? 'true' : 'false',
              'aria-label': `更多操作 #${t.key}`,
              'data-testid': `wr-more-${t.key}`,
              onClick: () => actions.toggleWorkRouteMenu(menuKey),
            },
            '···',
          ),
          menuOpen
            ? h(
                'div',
                { className: 'fd-menu fd-card-menu', role: 'menu', 'data-testid': `wr-menu-${t.key}` },
                ...menuItems,
              )
            : null,
        ),
      ),
      showDismissConfirm && wr.confirmDanger
        ? renderInlineDangerConfirm(wr.confirmDanger, Boolean(pendingLabel), actions)
        : null,
      showStopConfirm && wr.confirmDanger
        ? renderInlineDangerConfirm(
            wr.confirmDanger,
            Boolean(wr.pendingActions[`worker:${liveDispatchId}`]),
            actions,
          )
        : null,
    )
  }

  const renderCoordinatorFailoverBanner = (r: PanelRunItem): VNode | null => {
    const cf = r.coordinatorFailover
    if (!cf || cf.state === 'active') return null
    const coordBusy = Boolean(wr.pendingActions[`coord:${r.id}`])
    const toneClass =
      cf.state === 'succeeded'
        ? 'is-info'
        : cf.state === 'chain_exhausted' || cf.state === 'successor_start_failed'
          ? 'is-danger'
          : 'is-warning'
    const heading = formatCoordinatorFailoverHeading(cf)
    const detail =
      cf.message
      || (cf.state === 'succeeded'
        ? `原协调者已标为「已故障转移」，新对话已启动并接续运行${cf.reasonCode ? `（${cf.reasonCode}）` : ''}。`
        : cf.state === 'chain_exhausted'
          ? '备用链无可用引擎，运行保持原样（Worker 照常运行，结果排在邮箱中），请选一个引擎接替。'
          : cf.state === 'successor_start_failed'
            ? `接替协调者 ${cf.coordinatorAgent} 头一轮未能启动且已停止自动补发，可点击「补发交接提示词」重试或点击「立即接替」。`
            : cf.state === 'pinned_blocked'
              ? `当前引擎 ${cf.coordinatorAgent} 已钉住，如需切换请点击「立即接替」。`
              : `未能确认错误类别${cf.reasonCode ? `（${cf.reasonCode}）` : ''}，如需切换请点击「立即接替」。`)
    const engines = cf.availableEngines ?? []
    return h(
      'div',
      {
        className: `fd-callout ${toneClass}`,
        'data-testid': `wr-run-failover-banner-${r.id}`,
        'data-failover-state': cf.state,
      },
      h(
        'div',
        { className: 'fd-callout-head' },
        h('span', null, heading),
        cf.reasonCode ? h('span', { className: 'fd-pill is-muted' }, cf.reasonCode) : null,
      ),
      h('div', null, detail),
      cf.state === 'successor_start_failed'
        ? h(
            'div',
            { className: 'fd-row fd-wrap fd-mt-2', 'data-testid': `wr-run-resend-actions-${r.id}` },
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs is-primary',
                disabled: coordBusy,
                'data-testid': `wr-coord-resend-handoff-${r.id}`,
                onClick: () => actions.resendCoordinatorHandoff(r.id),
              },
              '补发交接提示词',
            ),
          )
        : null,
      cf.state === 'chain_exhausted' && engines.length > 0
        ? h(
            'div',
            { className: 'fd-row fd-wrap fd-mt-2', 'data-testid': `wr-run-engine-pick-${r.id}` },
            h('span', { className: 'fd-muted' }, '选一个引擎接替：'),
            ...engines.map((eng) =>
              h(
                'button',
                {
                  key: eng,
                  type: 'button',
                  className: 'fd-btn is-xs',
                  disabled: coordBusy,
                  'data-testid': `wr-coord-handover-engine-${r.id}-${eng}`,
                  onClick: () => actions.handoverCoordinatorNow(r.id, eng),
                },
                `用 ${eng} 接替`,
              ),
            ),
          )
        : null,
    )
  }

  const renderRunCard = (r: PanelRunItem): VNode => {
    const isPendingPlaceholder = r.id.startsWith('pending-coordinator:')
    const coordPinned = r.coordinatorPinned === true || r.coordinatorFailover?.pinned === true
    const coordBusy = Boolean(wr.pendingActions[`coord:${r.id}`])
    const failedOverChats = r.coordinatorFailover?.failedOverChats ?? []
    const agentLabel = r.coordinatorAgent || r.coordinatorFailover?.coordinatorAgent
    const gen = r.coordinatorGeneration ?? r.coordinatorFailover?.generation
    const showCoordControls = !r.legacy && !isPendingPlaceholder && (r.status === 'running' || Boolean(r.coordinatorFailover))
    const isLocated = wr.locatedTarget?.kind === 'run' && wr.locatedTarget.key === r.id

    return h(
      'article',
      {
        key: r.id,
        className: `fd-card${isLocated ? ' fd-is-located is-located' : ''}`,
        'data-testid': `wr-run-${r.id}`,
        'data-located': isLocated ? 'true' : undefined,
      },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, h(Icon, { name: 'layers', size: 'sm' }), ' ', r.title),
        h('span', { className: `fd-pill is-${r.legacy ? 'muted' : 'info'}` }, r.legacy ? '历史' : r.wavesDone),
      ),
      h(
        'div',
        { className: 'fd-card-sub' },
        `领队：${r.coordinator}${agentLabel ? ` (${agentLabel})` : ''}${gen && gen > 1 ? ` · 第 ${gen} 代` : ''} · 活跃 Worker ${r.activeWorkers}`,
      ),
      renderCoordinatorFailoverBanner(r),
      failedOverChats.length > 0
        ? h(
            'div',
            { className: 'fd-hop-list', 'data-testid': `wr-run-failed-over-chats-${r.id}` },
            failedOverChats.map((oldChat) =>
              h(
                'div',
                {
                  key: oldChat.chatRef,
                  className: 'fd-row-between',
                  'data-testid': `wr-run-old-coord-${oldChat.chatRef}`,
                },
                h(
                  'span',
                  { className: 'fd-muted fd-ellipsis' },
                  `${oldChat.title}${oldChat.agent ? ` (${oldChat.agent})` : ''}`,
                ),
                h('span', { className: 'fd-pill is-muted' }, oldChat.statusLabel || '已故障转移'),
              ),
            ),
          )
        : null,
      showCoordControls
        ? h(
            'div',
            { className: 'fd-card-actions', 'data-testid': `wr-run-coord-actions-${r.id}` },
            h(
              'button',
              {
                type: 'button',
                className: `fd-btn is-sm${coordPinned ? ' is-primary' : ''}`,
                disabled: coordBusy,
                'aria-pressed': coordPinned ? 'true' : 'false',
                'data-testid': `wr-coord-pin-${r.id}`,
                onClick: () => actions.pinCoordinatorEngine(r.id, !coordPinned),
              },
              coordPinned ? '已钉住当前引擎' : '钉住当前引擎',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm',
                disabled: coordBusy,
                'data-testid': `wr-coord-handover-${r.id}`,
                onClick: () => actions.handoverCoordinatorNow(r.id),
              },
              '立即接替',
            ),
          )
        : null,
      r.workers && r.workers.length > 0
        ? h(
            'div',
            { className: 'fd-hop-list' },
            r.workers.map((w) => {
              const workerBusy = Boolean(wr.pendingActions[`worker:${w.dispatchId}`])
              const showStopDialog =
                wr.confirmDanger?.kind === 'stop-worker' && wr.confirmDanger.targetId === w.dispatchId
              return h(
                'div',
                { key: w.dispatchId, className: 'fd-field' },
                h(
                  'div',
                  { className: 'fd-row-between' },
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
                        disabled: workerBusy,
                        'data-testid': `wr-worker-read-${w.dispatchId}`,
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
                            disabled: workerBusy,
                            'data-testid': `wr-worker-stop-${w.dispatchId}`,
                            onClick: () => actions.requestConfirmDanger({
                              kind: 'stop-worker',
                              targetId: w.dispatchId,
                              title: `确认停机 Worker ${w.ticketKey ? `#${w.ticketKey}` : w.dispatchId}？`,
                              detail: `停机将终止 Worker ${w.dispatchId} 的运行进程，操作不可撤销。`,
                            }),
                          },
                          '停机',
                        )
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'fd-btn is-sm',
                            disabled: workerBusy,
                            'data-testid': `wr-worker-release-${w.dispatchId}`,
                            onClick: () => actions.releaseOrchestrationWorker(w.dispatchId),
                          },
                          '释放',
                        ),
                  ),
                ),
                showStopDialog && wr.confirmDanger
                  ? renderInlineDangerConfirm(wr.confirmDanger, workerBusy, actions)
                  : null,
              )
            }),
          )
        : null,
    )
  }

  const renderMainStream = (): VNode[] => {
    if (wr.runtimeStatus === 'loading' && wr.tickets.length === 0 && wr.runs.length === 0 && wr.gates.length === 0) {
      return [renderSkeletonCards()]
    }

    if (wr.runtimeStatus === 'error') {
      return [
        h(
          'section',
          { key: 'wr-err', className: 'fd-callout is-danger', 'data-testid': 'wr-error-callout' },
          h(
            'div',
            { className: 'fd-callout-head' },
            h('span', null, '读取运行态失败'),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs',
                'data-testid': 'wr-retry-btn',
                onClick: () => actions.retryWorkRouteSync(),
              },
              '重试',
            ),
          ),
          h('div', null, wr.runtimeError || '无法获取运行态快照，请稍后重试'),
        ),
      ]
    }

    const nodes: VNode[] = []

    if (!wr.liveStatusAvailable) {
      nodes.push(
        h(
          'section',
          { key: 'wr-live-unavail', className: 'fd-callout is-warning', 'data-testid': 'wr-live-unavailable-callout' },
          h(
            'div',
            { className: 'fd-callout-head' },
            h('span', null, '实时会话状态可能不完整'),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs',
                onClick: () => actions.retryWorkRouteSync(),
              },
              '重试',
            ),
          ),
          h('div', null, '当前宿主未返回完整实时状态，部分运行态条目可能延迟或缺失。'),
        ),
      )
    }

    if (!wr.orchestrationAvailable && (filter === 'orchestration' || filter === 'attention')) {
      nodes.push(
        h(
          'section',
          { key: 'wr-orch-unavail', className: 'fd-callout is-warning', 'data-testid': 'wr-orch-unavailable-callout' },
          h('div', { className: 'fd-callout-head' }, h('span', null, '编排状态不可用')),
          h('div', null, wr.orchestrationDetail || '当前无法读取 Orchestration Run 与 Decision Gate 状态。'),
        ),
      )
    }

    if (filter === 'all') {
      const hasAny =
        pendingGates.length > 0
        || coordAttentionRuns.length > 0
        || activeTickets.length > 0
        || finishedTickets.length > 0
        || nonLegacyRuns.length > 0
        || legacyRuns.length > 0
      if (!hasAny) {
        nodes.push(
          h(
            'section',
            { key: 'wr-empty-all', className: 'fd-card fd-empty-state', 'data-testid': 'wr-empty-all' },
            h(Icon, { name: 'activity' }),
            h('div', { className: 'fd-card-title' }, '当前没有在办会话'),
            h('div', { className: 'fd-card-sub' }, '派发工单或启动编排后，实时会话与裁决将在此同步呈现。'),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm fd-mt-4',
                'data-testid': 'wr-empty-go-board-btn',
                onClick: () => actions.switchTab('board'),
              },
              '去看板',
            ),
          ),
        )
        return nodes
      }

      if (coordAttentionRuns.length > 0) {
        nodes.push(h(CoordinatorAttentionCards, { key: 'wr-coord-attention-all', state, actions }))
      }
      for (const g of pendingGates) nodes.push(renderGateCard(g))
      for (const t of activeTickets) nodes.push(renderTicketCard(t))
      for (const r of nonLegacyRuns) nodes.push(renderRunCard(r))

      if (finishedTickets.length > 0) {
        if (collapseFinished) {
          nodes.push(
            h(
              'button',
              {
                key: 'wr-finished-toggle',
                type: 'button',
                className: 'fd-btn is-sm is-ghost',
                'data-testid': 'wr-toggle-finished-btn',
                onClick: () => actions.toggleFinishedTickets(),
              },
              `展开已结束记录 (${finishedTickets.length}) `,
              h(Icon, { name: 'chevronDown', size: 'sm' }),
            ),
          )
        } else {
          if (pendingGates.length > 0 || activeTickets.length > 0) {
            nodes.push(
              h(
                'div',
                { key: 'wr-finished-head', className: 'fd-wave-heading' },
                h('span', null, `已结束 / 历史记录 (${finishedTickets.length})`),
                finishedTickets.length > 3
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'fd-btn is-xs is-ghost',
                        'data-testid': 'wr-toggle-finished-btn',
                        onClick: () => actions.toggleFinishedTickets(),
                      },
                      '收起',
                    )
                  : null,
              ),
            )
          }
          for (const t of finishedTickets) nodes.push(renderTicketCard(t))
        }
      }

      if (legacyRuns.length > 0) {
        nodes.push(
          h(
            'button',
            {
              key: 'wr-legacy-toggle',
              type: 'button',
              className: 'fd-btn is-sm is-ghost',
              'data-testid': 'wr-toggle-legacy-runs-btn',
              onClick: () => actions.toggleLegacyRuns(),
            },
            wr.legacyRunsExpanded
              ? `收起历史编排 (${legacyRuns.length})`
              : `展开历史编排 (${legacyRuns.length})`,
          ),
        )
        if (wr.legacyRunsExpanded) {
          for (const r of legacyRuns) nodes.push(renderRunCard(r))
        }
      }
      return nodes
    }

    if (filter === 'attention') {
      const hasAttention =
        pendingGates.length > 0
        || coordAttentionRuns.length > 0
        || attentionTickets.length > 0
        || attentionWorkers.length > 0
      if (!hasAttention) {
        nodes.push(
          h(
            'section',
            { key: 'wr-empty-attention', className: 'fd-card fd-empty-state', 'data-testid': 'wr-empty-attention' },
            h(Icon, { name: 'check' }),
            h('div', { className: 'fd-card-title' }, '没有需要你处理的事项'),
            h('div', { className: 'fd-card-sub' }, '所有待裁决 Gate、阻塞或待输入会话都已清空。'),
          ),
        )
        return nodes
      }

      if (coordAttentionRuns.length > 0) {
        nodes.push(h(CoordinatorAttentionCards, { key: 'wr-coord-attention-att', state, actions }))
      }
      for (const g of pendingGates) nodes.push(renderGateCard(g))
      for (const t of attentionTickets) nodes.push(renderTicketCard(t))
      for (const aw of attentionWorkers) {
        const visual = getRuntimeVisualState(aw.severity)
        const workerBusy = Boolean(wr.pendingActions[`worker:${aw.dispatchId}`])
        const showStopDialog =
          wr.confirmDanger?.kind === 'stop-worker' && wr.confirmDanger.targetId === aw.dispatchId
        nodes.push(
          h(
            'article',
            { key: `aw-${aw.dispatchId}`, className: 'fd-card', 'data-testid': `wr-attention-worker-${aw.dispatchId}` },
            h(
              'div',
              { className: 'fd-row-between' },
              h(
                'div',
                { className: 'fd-row fd-flex-1' },
                aw.ticketKey ? h('span', { className: 'fd-key' }, `#${aw.ticketKey}`) : null,
                h('span', { className: 'fd-card-title' }, aw.runTitle),
              ),
              h(
                'span',
                { className: `fd-pill is-${visual.tone}` },
                h('span', { className: `fd-status-dot is-${visual.tone}` }),
                visual.label,
              ),
            ),
            h('div', { className: 'fd-card-sub' }, `Worker ${aw.dispatchId} · ${aw.state} (${aw.liveness})`),
            h(
              'div',
              { className: 'fd-card-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm is-flex',
                  disabled: workerBusy,
                  onClick: () => actions.readOrchestrationWorker(aw.dispatchId),
                },
                '预览输出',
              ),
              aw.liveness === 'live'
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-sm is-danger-outline fd-no-shrink',
                      disabled: workerBusy,
                      'data-testid': `wr-worker-stop-${aw.dispatchId}`,
                      onClick: () => actions.requestConfirmDanger({
                        kind: 'stop-worker',
                        targetId: aw.dispatchId,
                        title: `确认停机 Worker ${aw.ticketKey ? `#${aw.ticketKey}` : aw.dispatchId}？`,
                        detail: `停机将终止 Worker ${aw.dispatchId} 的运行进程，操作不可撤销。`,
                      }),
                    },
                    '停机',
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-sm fd-no-shrink',
                      disabled: workerBusy,
                      onClick: () => actions.releaseOrchestrationWorker(aw.dispatchId),
                    },
                    '释放',
                  ),
            ),
            showStopDialog && wr.confirmDanger
              ? renderInlineDangerConfirm(wr.confirmDanger, workerBusy, actions)
              : null,
          ),
        )
      }
      return nodes
    }

    // filter === 'orchestration': includes pending Gates + Runs + orchestration-linked tickets + collapsible legacy Runs
    const hasOrch =
      pendingGates.length > 0
      || coordAttentionRuns.length > 0
      || nonLegacyRuns.length > 0
      || orchestrationTickets.length > 0
      || legacyRuns.length > 0
    if (!hasOrch) {
      nodes.push(
        h(
          'section',
          { key: 'wr-empty-orch', className: 'fd-card fd-empty-state', 'data-testid': 'wr-empty-orchestration' },
          h(Icon, { name: 'layers' }),
          h('div', { className: 'fd-card-title' }, '暂无 Orchestration Run'),
          h('div', { className: 'fd-card-sub' }, '前往 Map V2 选择规划地图即可预览并启动多 Worker 编排。'),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm fd-mt-4',
              'data-testid': 'wr-empty-go-map-btn',
              onClick: () => actions.switchTab('map-v2'),
            },
            '去 Map V2',
          ),
        ),
      )
      return nodes
    }

    if (coordAttentionRuns.length > 0) {
      nodes.push(h(CoordinatorAttentionCards, { key: 'wr-coord-attention-orch', state, actions }))
    }
    for (const g of pendingGates) nodes.push(renderGateCard(g))
    for (const r of nonLegacyRuns) nodes.push(renderRunCard(r))
    for (const t of orchestrationTickets) nodes.push(renderTicketCard(t))
    if (legacyRuns.length > 0) {
      nodes.push(
        h(
          'button',
          {
            key: 'wr-legacy-toggle-orch',
            type: 'button',
            className: 'fd-btn is-sm is-ghost',
            'data-testid': 'wr-toggle-legacy-runs-btn',
            onClick: () => actions.toggleLegacyRuns(),
          },
          wr.legacyRunsExpanded
            ? `收起历史编排 (${legacyRuns.length})`
            : `展开历史编排 (${legacyRuns.length})`,
        ),
      )
      if (wr.legacyRunsExpanded) {
        for (const r of legacyRuns) nodes.push(renderRunCard(r))
      }
    }
    return nodes
  }

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-row-between' },
      h(
        'div',
        { className: 'fd-segbar fd-flex-1', 'data-testid': 'workroute-filter-bar', role: 'group', 'aria-label': '运行态筛选' },
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'all' ? 'is-active' : ''}`,
            'data-testid': 'wr-filter-all',
            onClick: () => actions.setWorkRouteFilter('all'),
          },
          '全部',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'attention' ? 'is-active' : ''}`,
            'data-testid': 'wr-filter-attention',
            onClick: () => actions.setWorkRouteFilter('attention'),
          },
          attentionCount > 0 ? `需处理 ${attentionCount}` : '需处理',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `fd-seg ${filter === 'orchestration' ? 'is-active' : ''}`,
            'data-testid': 'wr-filter-orchestration',
            onClick: () => actions.setWorkRouteFilter('orchestration'),
          },
          nonLegacyRuns.length > 0 ? `编排 ${nonLegacyRuns.length}` : '编排',
        ),
      ),
    ),
    h(
      'div',
      { className: 'fd-row-between fd-wr-sync-bar', 'data-testid': 'wr-sync-header' },
      h('span', { className: 'fd-muted fd-num' }, formatSyncedAgo(wr.syncedAt, now)),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-xs is-ghost fd-no-shrink',
          disabled: wr.runtimeStatus === 'loading',
          'data-testid': 'wr-refresh-btn',
          onClick: () => actions.retryWorkRouteSync(),
        },
        h(Icon, { name: 'refresh', size: 'sm' }),
        wr.runtimeStatus === 'loading' ? ' 同步中' : ' 刷新',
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
              wr.stripExpanded ? '收起态势 ' : '熔断/水位 ',
              h(Icon, { name: 'chevronDown', size: 'sm' }),
            ),
          ),
          wr.stripExpanded
            ? h(WaterlineCooldownPanel, { prefix: 'wr', state, actions })
            : null,
        )
      : null,
    h(CodeHygieneStrip, { state, actions }),
    ...renderMainStream(),
    wr.workerReadPreview
      ? h(
          'section',
          { className: 'fd-card', 'data-testid': 'worker-read-preview' },
          h(
            'div',
            { className: 'fd-row-between' },
            h('span', { className: 'fd-card-title' }, `Worker 输出 · ${wr.workerReadPreview.dispatchId}`),
            h(
              'button',
              { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closeWorkerPreview() },
              h(Icon, { name: 'x', size: 'sm' }),
            ),
          ),
          wr.workerReadPreview.messages.slice(-4).map((m) =>
            h('div', { key: m.id, className: 'fd-card-sub' }, `[${m.role}] ${m.text}`),
          ),
        )
      : null,
  )
}
