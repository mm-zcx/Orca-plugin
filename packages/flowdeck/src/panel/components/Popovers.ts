/**
 * packages/flowdeck/src/panel/components/Popovers.ts
 *
 * Non-blocking floating popovers (z-index 50):
 *   - `workspace-popover`: Pin workspace, switch open workspaces, view host classification & refresh
 *   - `preset-popover`: Per-workspace `smartRouting` override & agent preset (`flowdeck:ws:<hash>`)
 *   - `quick-skill-float`: Quick skill launcher without obscuring the underlying workbench
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getAgentDescriptors, getEffectiveSmartRouting } from '../domain/routing-preview.ts'
import { Icon } from './Icons.ts'

export function Popovers(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const popover = state.ui.popover
  if (!popover) return null

  if (popover === 'workspace') {
    const hostLabel = `${state.workspace.hostKind}${state.workspace.isGit ? ' (Git)' : ''}`
    return h(
      'div',
      { className: 'fd-popover', role: 'dialog', 'data-testid': 'workspace-popover' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, '工作区切换'),
        h(
          'button',
          { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closePopover() },
          h(Icon, { name: 'x', size: 'sm' }),
        ),
      ),
      h(
        'button',
        { type: 'button', className: 'fd-skill-row', onClick: () => actions.toggleWorkspacePin() },
        state.workspace.pinned
          ? h(Icon, { name: 'lock', size: 'sm' })
          : h('span', { className: 'fd-status-dot is-success' }),
        h(
          'span',
          { className: 'fd-ellipsis' },
          state.workspace.pinned ? '恢复跟随 Orca 宿主' : `固定当前工作区 (${state.workspace.name})`,
        ),
      ),
      state.workspace.workspaces.length > 1
        ? h(
            'div',
            { className: 'fd-hop-list' },
            state.workspace.workspaces.map((ws) =>
              h(
                'button',
                {
                  key: ws.id,
                  type: 'button',
                  className: 'fd-skill-row',
                  onClick: () => actions.selectWorkspace(ws.path),
                },
                h('span', {
                  className: `fd-status-dot ${ws.path === state.workspace.path ? 'is-info' : 'is-success'}`,
                }),
                h('span', { className: 'fd-ellipsis' }, ws.name || ws.path),
              ),
            ),
          )
        : null,
      h('div', { className: 'fd-divider' }),
      h(
        'div',
        { className: 'fd-card-sub' },
        '宿主分类：',
        h('span', { className: 'fd-code-chip' }, hostLabel),
        state.workspace.omittedHostIds.length > 0
          ? [
              ' · 远端已排除 ',
              h('span', { className: 'fd-code-chip' }, state.workspace.omittedHostIds.join(', ')),
              '（零 WSL 唤醒）',
            ]
          : null,
      ),
      h(
        'button',
        { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.refreshSnapshot() },
        h(Icon, { name: 'refresh', size: 'sm' }),
        ' 刷新当前快照',
      ),
    )
  }

  if (popover === 'preset') {
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
    const wsSmartVal = typeof state.workspace.preset.smartRouting === 'boolean'
      ? String(state.workspace.preset.smartRouting)
      : 'inherit'
    const agents = Object.values(getAgentDescriptors(state.routing.catalog))
    return h(
      'div',
      { className: 'fd-popover', role: 'dialog', 'data-testid': 'preset-popover' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, `本仓派发预设 · ${state.workspace.name}`),
        h(
          'button',
          { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closePopover() },
          h(Icon, { name: 'x', size: 'sm' }),
        ),
      ),
      h(
        'div',
        { className: 'fd-field' },
        h('label', { className: 'fd-label' }, '智能路由模块 (ADR-0008 单开关)'),
        h(
          'select',
          {
            className: 'fd-select',
            'data-testid': 'ws-preset-smart-select',
            value: wsSmartVal,
            onChange: (ev: Event) =>
              actions.updateWorkspaceSmartRouting((ev.target as HTMLSelectElement).value as 'inherit' | 'true' | 'false'),
          },
          h('option', { value: 'inherit' }, `跟随全局 (${state.routing.config.modules.smartRouting ? '已开启' : '已关闭'})`),
          h('option', { value: 'true' }, '本仓强制开启'),
          h('option', { value: 'false' }, '本仓强制关闭 (纯净态)'),
        ),
      ),
      h(
        'div',
        { className: 'fd-field' },
        h('label', { className: 'fd-label' }, smart ? '单票覆盖 Agent（留空则走三轨自动路由）' : '默认 Agent'),
        h(
          'select',
          {
            className: 'fd-select',
            'data-testid': 'ws-preset-agent-select',
            value: state.workspace.preset.agent || '',
            onChange: (ev: Event) => actions.updateWorkspaceAgent((ev.target as HTMLSelectElement).value),
          },
          h('option', { value: '' }, `跟随全局 (${state.routing.config.dispatch.agent || 'claude'})`),
          agents.map((a) => h('option', { key: a.id, value: a.id }, a.name)),
        ),
      ),
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-muted' }, '仅作用于本工作区'),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-ghost is-sm',
            'data-testid': 'preset-open-routing-btn',
            onClick: () => actions.openEnvSection(smart ? 'routing' : 'settings'),
          },
          smart ? '路由与容灾设置 →' : '全局默认设置 →',
        ),
      ),
    )
  }

  return h(
    'div',
    { className: 'fd-popover', role: 'dialog', 'data-testid': 'quick-skill-float' },
    h(
      'div',
      { className: 'fd-row-between' },
      h('span', { className: 'fd-card-title' }, h(Icon, { name: 'sparkles', size: 'sm' }), ' 快捷技能（底页不隐藏）'),
      h(
        'button',
        { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closePopover() },
        h(Icon, { name: 'x', size: 'sm' }),
      ),
    ),
    state.workspace.skills.map((s) =>
      h(
        'button',
        {
          key: s.name,
          type: 'button',
          className: 'fd-skill-row',
          'data-testid': `quick-skill-${s.name}`,
          onClick: () => actions.runQuickSkill(s.name),
        },
        h('span', { className: `fd-status-dot is-${s.tone}` }),
        h('span', { className: 'fd-key' }, `/${s.name}`),
        h('span', { className: 'fd-muted fd-ellipsis' }, s.desc),
      ),
    ),
    h('div', { className: 'fd-divider' }),
    h(
      'div',
      { className: 'fd-row-between' },
      h('span', { className: 'fd-muted' }, '.flowdeck-skills.json'),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost is-sm',
          onClick: () => actions.openEnvSection('skills'),
        },
        '技能同步 →',
      ),
    ),
  )
}
