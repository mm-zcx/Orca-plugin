/**
 * packages/flowdeck/src/panel/components/WaterlineCooldownPanel.ts
 *
 * Shared cross-workspace concurrency waterline bars + dual-granularity cooldown cards
 * (`整 Agent 冷却` / `单模型冷却`, 1-click recover) + 2-step anti-misclick manual break form.
 * Mounted both in WorkRoute collapsible strip (`prefix="wr"`) and Env & Settings -> Routing (`prefix="env"`).
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  formatRemaining,
  getAgentDescriptors,
  getAgentLoad,
} from '../domain/routing-preview.ts'

export function WaterlineCooldownPanel(props: {
  readonly prefix: 'wr' | 'env'
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { prefix, state, actions } = props
  const { config, concurrency, cooldowns, manualBreakOpen, manualBreakForm, catalog } = state.routing
  const now = state.ui.now
  const activeCooldowns = cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now)
  const agentsMap = getAgentDescriptors(catalog)
  const agentList = Object.values(agentsMap)
  const waterlineIds = ['claude', 'antigravity', 'codex', 'dsh'].filter((id) => Boolean(agentsMap[id]))

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-card', 'data-testid': `${prefix}-waterline-card` },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, '跨工作区并发水位'),
        h('span', { className: 'fd-muted' }, 'working+starting / cap'),
      ),
      waterlineIds.map((id) => {
        const load = getAgentLoad({ config, concurrency }, id)
        const pct = load.cap ? Math.min(100, Math.round((load.active / load.cap) * 100)) : Math.min(100, load.active * 25)
        const isAgentCooled = activeCooldowns.some((c) => c.key === `agent:${id}`)
        const barClass = isAgentCooled ? 'is-danger' : (load.isFull ? 'is-full' : 'is-success')
        return h(
          'div',
          { key: id, className: 'fd-waterline-row' },
          h(
            'div',
            { className: 'fd-row-between' },
            h(
              'span',
              { className: 'fd-row fd-gap-4' },
              h('strong', { className: 'fd-mono fd-fs-115' }, id),
              isAgentCooled
                ? h('span', { className: 'fd-pill is-danger' }, '整冷却')
                : (load.isFull ? h('span', { className: 'fd-pill is-warning' }, '满载溢出') : null),
            ),
            h(
              'span',
              { className: 'fd-row fd-gap-4' },
              h('span', { className: 'fd-mono fd-fs-11' }, `${load.active}/${load.cap ?? '∞'}`),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  'data-testid': `${prefix}-dec-${id}`,
                  title: '减少活跃',
                  onClick: () => actions.adjustConcurrencyPreview(id, -1),
                },
                '−',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  'data-testid': `${prefix}-inc-${id}`,
                  title: '增加活跃',
                  onClick: () => actions.adjustConcurrencyPreview(id, 1),
                },
                '+',
              ),
            ),
          ),
          h(
            'div',
            { className: 'fd-meter' },
            h('div', { className: `fd-meter-fill ${barClass}`, style: { width: `${pct}%` } }),
          ),
          load.waiting > 0
            ? h(
                'div',
                { className: 'fd-muted' },
                `waiting: ${load.waiting} (${config.routing.concurrency.countWaitingAsActive ? '已计入' : '不计入水位'})`,
              )
            : null,
        )
      }),
      state.workspace.omittedHostIds.length > 0
        ? h(
            'div',
            { className: 'fd-muted' },
            '已排除远端：',
            h('span', { className: 'fd-code-chip' }, state.workspace.omittedHostIds.join(', ')),
            '（零 WSL 唤醒）',
          )
        : null,
    ),
    h(
      'div',
      {
        className: 'fd-card',
        id: prefix === 'env' ? 'routing-cooldowns-anchor' : undefined,
        'data-testid': `${prefix}-cooldown-card`,
      },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, '双粒度冷却与防误触熔断'),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-danger-outline',
            'data-testid': `${prefix}-open-break-btn`,
            onClick: () => actions.toggleManualBreak(),
          },
          manualBreakOpen ? '收起' : '+ 手动熔断',
        ),
      ),
      manualBreakOpen
        ? h(
            'div',
            { className: 'fd-callout is-danger', 'data-testid': `${prefix}-manual-break-form` },
            h('div', { className: 'fd-callout-head' }, h('span', null, '两步防误触熔断确认')),
            h(
              'div',
              { className: 'fd-grid-2' },
              h(
                'div',
                { className: 'fd-field' },
                h('label', { className: 'fd-label' }, '目标 Agent'),
                h(
                  'select',
                  {
                    className: 'fd-select',
                    'data-testid': `${prefix}-break-agent`,
                    value: manualBreakForm.agent,
                    onChange: (ev: Event) => actions.setManualBreakField('agent', (ev.target as HTMLSelectElement).value),
                  },
                  agentList.map((a) => h('option', { key: a.id, value: a.id }, a.name)),
                ),
              ),
              h(
                'div',
                { className: 'fd-field' },
                h('label', { className: 'fd-label' }, '冷却粒度'),
                h(
                  'select',
                  {
                    className: 'fd-select',
                    'data-testid': `${prefix}-break-scope`,
                    value: manualBreakForm.scope,
                    onChange: (ev: Event) => actions.setManualBreakField('scope', (ev.target as HTMLSelectElement).value),
                  },
                  h('option', { value: 'agent' }, '整 Agent (全模型)'),
                  h('option', { value: 'model' }, '单模型 (仅该模型)'),
                ),
              ),
            ),
            manualBreakForm.scope === 'model'
              ? h(
                  'div',
                  { className: 'fd-field' },
                  h('label', { className: 'fd-label' }, '目标模型'),
                  h(
                    'select',
                    {
                      className: 'fd-select',
                      'data-testid': `${prefix}-break-model`,
                      value: manualBreakForm.model,
                      onChange: (ev: Event) => actions.setManualBreakField('model', (ev.target as HTMLSelectElement).value),
                    },
                    (agentsMap[manualBreakForm.agent]?.models || ['auto']).map((m) =>
                      h('option', { key: m, value: m }, m),
                    ),
                  ),
                )
              : null,
            h(
              'div',
              { className: 'fd-field' },
              h('label', { className: 'fd-label' }, '熔断时长'),
              h(
                'select',
                {
                  className: 'fd-select',
                  'data-testid': `${prefix}-break-duration`,
                  value: String(manualBreakForm.durationMin),
                  onChange: (ev: Event) =>
                    actions.setManualBreakField('durationMin', Number((ev.target as HTMLSelectElement).value)),
                },
                h('option', { value: '15' }, '15 分钟'),
                h('option', { value: '30' }, '30 分钟'),
                h('option', { value: '60' }, '60 分钟'),
                h('option', { value: '0' }, '直至手动恢复'),
              ),
            ),
            h(
              'div',
              { className: 'fd-row' },
              h(
                'button',
                { type: 'button', className: 'fd-btn is-sm is-flex', onClick: () => actions.toggleManualBreak() },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm is-danger is-flex',
                  'data-testid': `${prefix}-confirm-break-btn`,
                  onClick: () => actions.confirmManualBreak(),
                },
                '确认熔断',
              ),
            ),
          )
        : null,
      activeCooldowns.length === 0
        ? h(
            'div',
            { className: 'fd-muted' },
            '当前无活跃冷却；被动探针仅在 Structured Chat 确认限流/额度错误时静默记冷却（不弹重复桌面窗）。',
          )
        : activeCooldowns.map((c) =>
            h(
              'div',
              {
                key: c.key,
                className: `fd-callout is-${c.scope === 'agent' ? 'danger' : 'warning'}`,
                'data-testid': `${prefix}-cd-${c.key}`,
              },
              h(
                'div',
                { className: 'fd-row-between' },
                h(
                  'span',
                  { className: 'fd-wrap' },
                  h(
                    'span',
                    { className: `fd-pill is-${c.scope === 'agent' ? 'danger' : 'warning'}` },
                    c.scope === 'agent' ? '整 Agent 冷却' : '单模型冷却',
                  ),
                  h('strong', { className: 'fd-mono' }, c.scope === 'agent' ? c.agent : `${c.agent}/${c.model}`),
                ),
                h(
                  'span',
                  { className: 'fd-mono fd-fw-700', 'data-countdown-key': c.key },
                  formatRemaining(c.expiresAt, now),
                ),
              ),
              h('div', null, c.message || c.reasonKind),
              h(
                'div',
                { className: 'fd-row-between' },
                h('span', { className: 'fd-muted' }, c.scope === 'agent' ? '覆盖全部模型' : '同 Agent 其他模型仍可用'),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'fd-btn is-sm',
                    'data-testid': `${prefix}-recover-${c.key}`,
                    onClick: () => actions.recoverCooldown(c.key),
                  },
                  '立即恢复',
                ),
              ),
            ),
          ),
    ),
  )
}
