/**
 * packages/flowdeck/src/panel/components/Banners.ts
 *
 * Non-blocking coexistence banner, progressive migration onboarding card,
 * and honest failover / manual / all-cooled / uncertain dispatch banners.
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { Icon } from './Icons.ts'

export function CoexistenceBanner(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const co = state.workspace.coexistence
  const detected = co.legacyDeckInstalled || co.legacyTarInstalled
  if (!detected || state.workspace.coexistenceDismissed || co.dismissedForSession) return null

  return h(
    'div',
    { className: 'fd-callout is-warning', 'data-testid': 'coexistence-banner' },
    h(
      'div',
      { className: 'fd-callout-head' },
      h('span', null, '检测到旧插件共存（双 MCP 消耗 Token）'),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost is-sm',
          'data-testid': 'dismiss-coexistence-btn',
          onClick: () => actions.dismissCoexistence(),
        },
        h(Icon, { name: 'x', size: 'sm' }),
      ),
    ),
    h(
      'div',
      null,
      '历史数据已零损只读迁入 FlowDeck，建议卸载旧版 ',
      h('span', { className: 'fd-code-chip' }, 'mattpocock-deck'),
      ' / ',
      h('span', { className: 'fd-code-chip' }, 'team-agent-router'),
      '。',
    ),
    h(
      'div',
      { className: 'fd-wrap' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-sm',
          onClick: () => actions.openEnvSection('env'),
        },
        '查看卸载命令',
      ),
    ),
  )
}

export function OnboardingCard(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const { needsPostMigrationConfirmation, onboarding, onboardingDismissed } = state.workspace

  if (needsPostMigrationConfirmation) {
    return h(
      'section',
      { className: 'fd-callout is-info', 'data-testid': 'onboarding-migration-card' },
      h(
        'div',
        { className: 'fd-callout-head' },
        h('span', null, '已完成双旧插件零损迁移（1 步确认）'),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-ghost is-sm',
            'data-testid': 'onboarding-confirm-btn',
            onClick: () => actions.confirmPostMigration(),
          },
          h(Icon, { name: 'x', size: 'sm' }),
        ),
      ),
      h(
        'div',
        null,
        '已迁移路由配置、冷却记录、工作区预设与技能清单，旧目录零改动。当前全局默认 Agent：',
        h('span', { className: 'fd-code-chip' }, state.routing.config.dispatch.agent || 'claude'),
        '。',
      ),
      h(
        'div',
        { className: 'fd-wrap' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-primary',
            onClick: () => actions.confirmPostMigration(),
          },
          h(Icon, { name: 'check', size: 'sm' }),
          ' 确认默认设置',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm',
            onClick: () => actions.openEnvSection('settings'),
          },
          '调整默认派发',
        ),
      ),
    )
  }

  if (!onboarding || onboarding.allPassed || onboarding.dismissed || onboardingDismissed) {
    return null
  }

  const stageLabel: Record<string, string> = {
    'skills:installed': '1/4 同步捆绑技能 (.flowdeck-skills.json)',
    'selection:backendSelected': '2/4 选择工单后端 (GitHub / GitLab / Gitea / Markdown)',
    'tracker:initialized': '3/4 初始化工单规范文档',
    'checks:coreReady': '4/4 运行环境健康检查',
  }
  const currentLabel = onboarding.currentStage ? (stageLabel[onboarding.currentStage] || onboarding.currentStage) : '完成初始化'

  return h(
    'section',
    { className: 'fd-card', 'data-testid': 'onboarding-card' },
    h(
      'div',
      { className: 'fd-row-between' },
      h('span', { className: 'fd-card-title' }, `快速就绪引导 (${onboarding.passedCount}/4)`),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost is-sm',
          'data-testid': 'onboarding-dismiss-btn',
          onClick: () => actions.dismissOnboarding(),
        },
        h(Icon, { name: 'x', size: 'sm' }),
      ),
    ),
    h('div', { className: 'fd-card-sub' }, `下一步：${currentLabel}`),
    h(
      'div',
      { className: 'fd-wrap' },
      onboarding.currentStage === 'skills:installed'
        ? h('button', { type: 'button', className: 'fd-btn is-sm is-primary', onClick: () => actions.syncSkills() }, '一键同步技能')
        : h('button', { type: 'button', className: 'fd-btn is-sm is-primary', onClick: () => actions.openEnvSection('env') }, '前往环境页完成'),
    ),
  )
}

export function DispatchBanner(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const b = state.ui.dispatchBanner
  if (!b) return null
  const targetTicketKey = b.ticketKey || ''
  const isRetrying = Boolean(targetTicketKey && state.ui.dispatchBusyTickets[targetTicketKey])

  return h(
    'div',
    { className: `fd-callout is-${b.tone}`, 'data-testid': `dispatch-banner-${b.kind}` },
    h(
      'div',
      { className: 'fd-callout-head' },
      h('span', null, b.title),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost is-sm',
          'aria-label': '关闭提示',
          onClick: () => actions.dismissDispatchBanner(),
        },
        h(Icon, { name: 'x', size: 'sm' }),
      ),
    ),
    h('div', null, b.detail),
    b.kind === 'all_cooled'
      ? h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.openEnvSection('routing') },
            '去恢复冷却',
          ),
          targetTicketKey
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  'data-testid': 'dispatch-banner-open-confirm-btn',
                  onClick: () => actions.openConfirmDispatch(targetTicketKey),
                },
                '打开确认派发选路',
              )
            : null,
        )
      : null,
    b.kind === 'uncertain'
      ? h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              'data-testid': 'dispatch-banner-check-active-btn',
              onClick: () => actions.switchTab('workroute'),
            },
            '检查活跃会话',
          ),
          h(
            'button',
            { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.dismissDispatchBanner() },
            '我已人工核查',
          ),
        )
      : null,
    b.kind === 'created_undispatched' && targetTicketKey
      ? h(
          'div',
          { className: 'fd-wrap' },
          b.retryPayload
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  disabled: isRetrying,
                  'data-testid': 'dispatch-banner-retry-dispatch-btn',
                  onClick: () => actions.retryCreatedDemandDispatch(targetTicketKey),
                },
                isRetrying ? '正在重试派发…' : '重试派发',
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm is-ghost',
              'data-testid': 'dispatch-banner-view-ticket-btn',
              onClick: () => actions.openTicketDetail(targetTicketKey, 'board'),
            },
            '查看工单',
          ),
        )
      : null,
    b.showWorkRouteAction && b.kind !== 'uncertain' && b.kind !== 'created_undispatched'
      ? h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              'data-testid': 'dispatch-banner-view-workroute-btn',
              onClick: () => actions.switchTab('workroute'),
            },
            '查看运行态',
          ),
        )
      : null,
  )
}
