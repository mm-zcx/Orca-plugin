/**
 * packages/flowdeck/src/panel/components/TopBar.ts
 *
 * Constant 36px narrow-sidebar top bar with exact 4 controls:
 *   1. Workspace switcher (status dot / lock)
 *   2. Workspace dispatch preset / Smart Routing pill (narrows to "Auto" on <=295px)
 *   3. Quick skills floating trigger
 *   4. Env & Settings trigger (with priority status dot)
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getEffectiveSmartRouting, type StatusBarSummary } from '../domain/routing-preview.ts'
import { getEffectiveLeanCoding } from '../domain/lean-coding-preview.ts'
import { Icon } from './Icons.ts'

export function TopBar(props: {
  readonly state: FlowDeckPanelState
  readonly summary: StatusBarSummary
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, summary, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
  const hasWsOverride = Boolean(
    state.workspace.preset.agent
    || typeof state.workspace.preset.smartRouting === 'boolean'
    || typeof state.workspace.preset.leanCoding === 'boolean'
    || state.workspace.preset.leanCodingLevel,
  )
  const coexistenceVisible = (state.workspace.coexistence.legacyDeckInstalled || state.workspace.coexistence.legacyTarInstalled)
  const leanRulesStatus = state.workspace.leanRulesStatus?.status
  const leanDriftOrExtWarn = Boolean(
    leanRulesStatus === 'outdated'
    || leanRulesStatus === 'stale_disabled'
    || leanRulesStatus === 'malformed'
    || (effectiveLean && state.workspace.externalPonytailCoexistence?.detected),
  )
  const gearDotTone = coexistenceVisible || leanDriftOrExtWarn
    ? 'is-warning'
    : (smart && summary.counts.activeCooldowns > 0 ? 'is-danger' : '')

  let presetLabel: string
  let presetDotTone = ''
  if (!smart) {
    presetLabel = state.workspace.preset.agent || state.routing.config.dispatch.agent || 'claude'
    if (hasWsOverride) presetDotTone = 'is-info'
  } else {
    presetLabel = state.ui.compactPresetLabel ? 'Auto' : '智能路由'
    presetDotTone = summary.counts.activeCooldowns > 0
      ? 'is-danger'
      : (hasWsOverride ? 'is-info' : 'is-success')
  }

  return h(
    'div',
    { className: 'fd-topbar', 'data-testid': 'fd-topbar' },
    h(
      'button',
      {
        type: 'button',
        className: `fd-ws-btn ${state.workspace.pinned ? 'is-pinned' : ''} ${state.ui.popover === 'workspace' ? 'is-open' : ''}`,
        'data-testid': 'workspace-switcher-trigger',
        title: state.workspace.path,
        onClick: () => actions.togglePopover('workspace'),
      },
      state.workspace.pinned
        ? h(Icon, { name: 'lock', size: 'sm' })
        : h('span', { className: 'fd-status-dot is-success' }),
      h('span', { className: 'fd-ws-name' }, state.workspace.name),
      h(Icon, { name: 'chevronDown', size: 'sm' }),
    ),
    h(
      'button',
      {
        type: 'button',
        className: `fd-preset-btn ${hasWsOverride || smart ? 'has-border' : ''} ${state.ui.popover === 'preset' ? 'is-open' : ''}`,
        'data-testid': 'workspace-preset-trigger',
        title: '工作区派发预设与智能路由开关',
        onClick: () => actions.togglePopover('preset'),
      },
      presetDotTone ? h('span', { className: `fd-status-dot ${presetDotTone}` }) : null,
      h('span', { className: 'fd-preset-label fd-preset-full' }, presetLabel),
      smart && !state.ui.compactPresetLabel
        ? h('span', { className: 'fd-preset-label fd-preset-compact' }, 'Auto')
        : null,
    ),
    h(
      'button',
      {
        type: 'button',
        className: `fd-icon-btn ${state.ui.popover === 'skills' ? 'is-active' : ''}`,
        'data-testid': 'quick-skill-trigger-btn',
        title: '快捷技能浮层 (不遮蔽底页)',
        onClick: () => actions.togglePopover('skills'),
      },
      h(Icon, { name: 'sparkles' }),
    ),
    h(
      'button',
      {
        type: 'button',
        className: `fd-icon-btn ${state.ui.subview?.kind === 'env-settings' ? 'is-active' : ''}`,
        'data-testid': 'env-settings-trigger-btn',
        title: '环境与设置',
        onClick: () => actions.toggleEnvSettings(),
      },
      h(Icon, { name: 'settings' }),
      gearDotTone
        ? h('span', {
            className: `fd-gear-dot fd-status-dot ${gearDotTone}`,
            'data-testid': 'gear-status-dot',
          })
        : null,
    ),
  )
}
