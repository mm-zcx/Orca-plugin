/**
 * packages/flowdeck/src/panel/views/EnvSettingsView.ts
 *
 * Secondary full-page Env & Settings view with adaptive 3/4 segmented navigation:
 *   - `smartRouting === true`  -> 4 segments: `环境 | 路由 | 技能 | 设置`
 *   - `smartRouting === false` -> 3 segments: `环境 | 技能 | 设置` (lossless toggle)
 *
 * Includes full RoutingView:
 *   - Master `modules.smartRouting` switch
 *   - Auto-recommend 3 tracks (`flowdeck.routing.autoRecommend`)
 *   - Collapsible Q3=B cross-hop fidelity disclosure
 *   - Shared WaterlineCooldownPanel (`routing-cooldowns-anchor` + 2-step anti-misclick manual break)
 *   - 3-track summary + inline 4-hop editor
 *   - Concurrency caps & overflow policy card
 *   - Collapsible on-demand Role Roster card (`<=3 KiB` persona budget, pack toggle, search, track override)
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import { previewContextFromState, type EnvSectionId, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  compileFallbackChain,
  getActiveRoster,
  getAgentDescriptors,
  getEffectiveSmartRouting,
  TRACK_META,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'
import { WaterlineCooldownPanel } from '../components/WaterlineCooldownPanel.ts'
import type { TrackId, WorkspaceIsolation } from '../../../../../plugins/flowdeck/src/orca-types.ts'

function RoleRosterCard(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra)
  const q = state.routing.rosterQuery.trim().toLowerCase()
  const filtered = roster.filter(
    (r) => !q || r.name.toLowerCase().includes(q) || r.roleKey.toLowerCase().includes(q) || r.keywords.some((k) => k.toLowerCase().includes(q)),
  )
  const primarySource = state.routing.config.prompts.sources[0]
  const packEnabled = Boolean(primarySource?.enabled)

  return h(
    'section',
    { className: 'fd-card', id: 'role-roster-anchor', 'data-testid': 'role-roster-card' },
    h(
      'div',
      { className: 'fd-row-between' },
      h('span', { className: 'fd-card-title' }, h(Icon, { name: 'users', size: 'sm' }), ` 角色名录 (${roster.length})`),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-sm',
          'data-testid': 'toggle-roster-btn',
          onClick: () => actions.toggleRoster(),
        },
        state.routing.rosterExpanded ? '收起' : '展开管理',
      ),
    ),
    h(
      'div',
      { className: 'fd-card-sub' },
      '受 ',
      h('span', { className: 'fd-code-chip' }, 'modules.smartRouting'),
      ' 统一纳管（Q2=C），日常静默生效（Q1=B 必选 Top-1），正文仅写 Worker 离线规格（≤3 KiB · 领队 0 B）。',
    ),
    state.routing.rosterExpanded
      ? [
          primarySource
            ? h(
                'div',
                { key: 'pack-toggle', className: 'fd-row-between' },
                h('span', { className: 'fd-label' }, `挂载外部角色包 (${primarySource.label || primarySource.id})`),
                h('button', {
                  type: 'button',
                  className: 'fd-switch',
                  role: 'switch',
                  'aria-checked': packEnabled ? 'true' : 'false',
                  'data-testid': 'toggle-pack-source-btn',
                  onClick: () => actions.togglePackSource(primarySource.id),
                }),
              )
            : null,
          h(
            'div',
            { key: 'roster-search', className: 'fd-search-wrap' },
            h('span', { className: 'fd-search-icon' }, h(Icon, { name: 'search', size: 'sm' })),
            h('input', {
              className: 'fd-input',
              type: 'text',
              placeholder: '搜索角色名 / 关键词…',
              'data-testid': 'roster-search-input',
              value: state.routing.rosterQuery,
              onInput: (ev: Event) => actions.setRosterQuery((ev.target as HTMLInputElement).value),
            }),
          ),
          ...filtered.map((r) => {
            const safeId = r.roleKey.replace(/\//g, '-')
            return h(
              'div',
              { key: r.roleKey, className: 'fd-hop-row', 'data-testid': `roster-item-${safeId}` },
              h(
                'div',
                { className: 'fd-row-between' },
                h('strong', { className: 'fd-fs-115' }, r.name),
                h(
                  'span',
                  {
                    className: `fd-pill is-${r.layer === 'workspace-override' ? 'purple' : (r.layer === 'user-pack' ? 'info' : 'muted')}`,
                  },
                  r.layer,
                ),
              ),
              h('div', { className: 'fd-muted' }, r.summary),
              h(
                'div',
                { className: 'fd-row-between' },
                h('span', { className: 'fd-mono fd-muted fd-ellipsis', title: r.roleKey }, `${r.roleKey} · ${r.personaBytes} B`),
                h(
                  'select',
                  {
                    className: 'fd-select fd-select-compact',
                    'data-testid': `roster-track-${safeId}`,
                    value: r.track,
                    onChange: (ev: Event) =>
                      actions.setRoleTrack(r.roleKey, (ev.target as HTMLSelectElement).value as TrackId),
                  },
                  h('option', { value: 'deep' }, 'Deep'),
                  h('option', { value: 'balanced' }, 'Balanced'),
                  h('option', { value: 'execution' }, 'Exec'),
                ),
              ),
            )
          }),
        ]
      : null,
  )
}

function RoutingSection(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const ctx = previewContextFromState(state)
  const { config, catalog, trackEdit, capsExpanded, fidelityBannerExpanded } = state.routing
  const rosterCount = getActiveRoster(config, state.routing.rosterExtra).length
  const agents = Object.values(getAgentDescriptors(catalog))
  const trackIds: readonly TrackId[] = ['deep', 'balanced', 'execution']

  return h(
    Fragment,
    null,
    h(
      'section',
      { className: 'fd-card', 'data-testid': 'routing-master-card' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, h(Icon, { name: 'zap', size: 'sm' }), ' 智能路由模块 (总开关)'),
        h('button', {
          type: 'button',
          className: 'fd-switch',
          role: 'switch',
          'aria-checked': config.modules.smartRouting ? 'true' : 'false',
          'data-testid': 'master-smart-routing-switch',
          onClick: () => actions.toggleMasterSmartRouting(),
        }),
      ),
      h(
        'div',
        { className: 'fd-card-sub' },
        '关闭即无损退化为纯净工单/技能工作流；新开启的会话将不再加载 flowdeck_routing 工具，配置与冷却记录保留不删。',
      ),
      h(
        'div',
        { className: 'fd-wrap' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm',
            'data-testid': 'auto-recommend-tracks-btn',
            onClick: () => actions.autoRecommendTracks(),
          },
          '智能推荐三轨',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm',
            onClick: () => {
              if (!state.routing.rosterExpanded) actions.toggleRoster()
            },
          },
          `角色名录 (${rosterCount})`,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-ghost',
            onClick: () => actions.toggleFidelityBanner(),
          },
          fidelityBannerExpanded ? '收起' : 'Q3=B 保真说明',
        ),
      ),
      fidelityBannerExpanded
        ? h(
            'div',
            { className: 'fd-callout is-info' },
            'dsh 在 Path A 自动剥离模型/强度，Path B 锁 Chat；opencode 新建 Worktree 剥离模型，--retry-of 复用保留；claude ultracode 在 Path A 降档 high。',
          )
        : null,
    ),
    h(WaterlineCooldownPanel, { prefix: 'env', state, actions }),
    h(
      'section',
      { className: 'fd-card', 'data-testid': 'tracks-summary-card' },
      h('div', { className: 'fd-card-title' }, '三轨主路由与 4 跳备用链'),
      trackIds.map((tid) => {
        const chain = compileFallbackChain(ctx, tid, null, 'path-b', 'current')
        const isEditing = trackEdit === tid
        const trackCfg = config.routing.tracks[tid]
        return h(
          'div',
          { key: tid, className: 'fd-hop-row', 'data-testid': `track-summary-${tid}` },
          h(
            'div',
            { className: 'fd-row-between' },
            h(
              'span',
              { className: 'fd-wrap' },
              h('span', { className: `fd-pill is-${TRACK_META[tid].tone}` }, TRACK_META[tid].label),
              h('strong', { className: 'fd-mono' }, chain.hops[0]?.agent || trackCfg.agent),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-ghost',
                'data-testid': `track-edit-btn-${tid}`,
                onClick: () => actions.toggleTrackEdit(tid),
              },
              isEditing ? '完成' : '编辑',
            ),
          ),
          h(
            'div',
            { className: 'fd-muted' },
            `备链：${chain.hops
              .slice(1)
              .map((hp) => `${hp.agent}${hp.health !== 'ready' ? `(${hp.health === 'cap_full' ? '满' : '冷'})` : ''}`)
              .join(' → ') || '未配置'}`,
          ),
          isEditing
            ? h(
                'div',
                { className: 'fd-hop-list fd-mt-4', 'data-testid': `track-editor-${tid}` },
                h(
                  'div',
                  { className: 'fd-field' },
                  h('label', { className: 'fd-label' }, '主路由 Agent (跳 0)'),
                  h(
                    'select',
                    {
                      className: 'fd-select',
                      value: trackCfg.agent,
                      onChange: (ev: Event) => actions.setTrackPrimaryAgent(tid, (ev.target as HTMLSelectElement).value),
                    },
                    agents.map((a) => h('option', { key: a.id, value: a.id }, a.name)),
                  ),
                ),
                (trackCfg.fallbacks || []).slice(0, 3).map((fb, idx) =>
                  h(
                    'div',
                    { key: `${tid}-fb-${idx}`, className: 'fd-field' },
                    h('label', { className: 'fd-label' }, `备用跳 ${idx + 1}`),
                    h(
                      'select',
                      {
                        className: 'fd-select',
                        value: fb.agent,
                        onChange: (ev: Event) =>
                          actions.setTrackHop(tid, idx, { agent: (ev.target as HTMLSelectElement).value }),
                      },
                      agents.map((a) => h('option', { key: a.id, value: a.id }, `${a.name} (${a.models[0] || 'auto'})`)),
                    ),
                  ),
                ),
              )
            : null,
        )
      }),
    ),
    h(
      'section',
      { className: 'fd-card', 'data-testid': 'concurrency-policy-card' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, '并发上限与溢出策略'),
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-ghost',
            onClick: () => actions.toggleCapsCard(),
          },
          capsExpanded ? '收起' : '展开',
        ),
      ),
      h(
        'div',
        { className: 'fd-card-sub' },
        '默认策略：',
        h(
          'span',
          { className: 'fd-code-chip' },
          config.routing.concurrency.overflowPolicy === 'spillover' ? '满并发同波溢出分流' : '保守串行排队',
        ),
      ),
      capsExpanded
        ? h(
            'div',
            { className: 'fd-grid-2' },
            h(
              'div',
              { className: 'fd-field' },
              h('label', { className: 'fd-label' }, '溢出策略'),
              h(
                'select',
                {
                  className: 'fd-select',
                  value: config.routing.concurrency.overflowPolicy,
                  onChange: (ev: Event) =>
                    actions.setOverflowPolicy((ev.target as HTMLSelectElement).value as 'spillover' | 'serial'),
                },
                h('option', { value: 'spillover' }, '同波溢出分流 (推荐)'),
                h('option', { value: 'serial' }, '保守串行排队'),
              ),
            ),
            h(
              'div',
              { className: 'fd-field' },
              h('label', { className: 'fd-label' }, 'claude 并发上限'),
              h(
                'select',
                {
                  className: 'fd-select',
                  value: String(config.routing.agentPolicies.claude?.maxConcurrent ?? 0),
                  onChange: (ev: Event) => {
                    const n = Number((ev.target as HTMLSelectElement).value)
                    actions.setAgentMaxConcurrent('claude', n === 0 ? null : n)
                  },
                },
                h('option', { value: '1' }, '1'),
                h('option', { value: '2' }, '2'),
                h('option', { value: '3' }, '3'),
                h('option', { value: '0' }, '不限'),
              ),
            ),
          )
        : null,
    ),
    h(RoleRosterCard, { state, actions }),
  )
}

export function EnvSettingsView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const requestedSec: EnvSectionId = state.ui.subview?.kind === 'env-settings' ? state.ui.subview.section : 'env'
  const segments: readonly { readonly id: EnvSectionId; readonly label: string }[] = smart
    ? [
        { id: 'env', label: '环境' },
        { id: 'routing', label: '路由' },
        { id: 'skills', label: '技能' },
        { id: 'settings', label: '设置' },
      ]
    : [
        { id: 'env', label: '环境' },
        { id: 'skills', label: '技能' },
        { id: 'settings', label: '设置' },
      ]
  const activeSec: EnvSectionId = segments.some((s) => s.id === requestedSec) ? requestedSec : 'env'
  const agents = Object.values(getAgentDescriptors(state.routing.catalog))
  const co = state.workspace.coexistence
  const coexistenceDetected = co.legacyDeckInstalled || co.legacyTarInstalled

  let body: VNode
  if (activeSec === 'routing') {
    body = h(RoutingSection, { state, actions })
  } else if (activeSec === 'env') {
    body = h(
      Fragment,
      null,
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '工单后端与宿主兼容'),
          h(
            'span',
            { className: `fd-pill is-${state.workspace.checksSummary.status === 'ok' ? 'success' : 'warning'}` },
            state.workspace.checksSummary.detail,
          ),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '后端：',
          h('span', { className: 'fd-code-chip' }, state.workspace.backendId),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          'Orca 兼容层：',
          h('span', { className: 'fd-code-chip' }, '1.4.315 · Host API 1.10'),
          ' · 8 权限 / 1 只观测 Hook · 已防护 ',
          h('span', { className: 'fd-code-chip' }, 'relayed-wsl:'),
          ' · 工具前缀 ',
          h('span', { className: 'fd-code-chip' }, 'flowdeck_*'),
        ),
        h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.runChecks() },
            h(Icon, { name: 'refresh', size: 'sm' }),
            ' 运行环境检查',
          ),
          h(
            'button',
            { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.applyRulesOptIn('write') },
            '写入 AGENTS.md 规则',
          ),
        ),
      ),
      coexistenceDetected
        ? h(
            'section',
            { className: 'fd-callout is-warning', 'data-testid': 'env-coexistence-card' },
            h('div', { className: 'fd-callout-head' }, h('span', null, '旧插件共存卸载建议 (ADR-0008 Q4=A)')),
            h(
              'div',
              { className: 'fd-mono fd-fs-105' },
              h('div', null, 'orca plugin uninstall mattpocock-deck'),
              h('div', null, 'orca plugin uninstall team-agent-router'),
            ),
            h(
              'div',
              { className: 'fd-wrap' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  onClick: () =>
                    actions.copyText(
                      'orca plugin uninstall mattpocock-deck && orca plugin uninstall team-agent-router',
                      '卸载命令',
                    ),
                },
                h(Icon, { name: 'copy', size: 'sm' }),
                ' 复制卸载命令',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  onClick: () => actions.simulateUninstallLegacy(),
                },
                '模拟已完成卸载',
              ),
            ),
          )
        : null,
    )
  } else if (activeSec === 'skills') {
    body = h(
      Fragment,
      null,
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '统一技能清单'),
          h('span', { className: 'fd-pill is-success' }, '已同步'),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '真源：',
          h('span', { className: 'fd-code-chip' }, '~/.agents/skills/.flowdeck-skills.json'),
          '（27 项双语技能；已只读合并旧 Deck + TAR 哈希基线，未改动旧清单）。',
        ),
        h(
          'div',
          { className: 'fd-wrap' },
          h(
            'button',
            { type: 'button', className: 'fd-btn is-sm is-primary', onClick: () => actions.syncSkills() },
            h(Icon, { name: 'refresh', size: 'sm' }),
            ' 立即同步技能',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              onClick: () => actions.setSkillLang(state.workspace.skillLang === 'zh' ? 'en' : 'zh'),
            },
            `语言：${state.workspace.skillLang === 'zh' ? '中文' : 'English'}`,
          ),
          co.canCleanLegacySkillManifests
            ? h(
                'button',
                { type: 'button', className: 'fd-btn is-sm', onClick: () => actions.cleanLegacySkillManifests() },
                '清理旧残留清单',
              )
            : null,
        ),
      ),
    )
  } else {
    body = h(
      Fragment,
      null,
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'settings-master-switch-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '智能路由模块 (modules.smartRouting)'),
          h('button', {
            type: 'button',
            className: 'fd-switch',
            role: 'switch',
            'aria-checked': state.routing.config.modules.smartRouting ? 'true' : 'false',
            'data-testid': 'settings-smart-routing-switch',
            onClick: () => actions.toggleMasterSmartRouting(),
          }),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          state.routing.config.modules.smartRouting
            ? '已开启：三轨路由、并发溢出、双粒度冷却与角色名录生效中。'
            : '已关闭：已隐藏所有路由/冷却/角色界面与探针，新开启会话仅加载 10 个核心工单工具，可随时无损开启。',
        ),
      ),
      h(
        'section',
        { className: 'fd-card' },
        h('div', { className: 'fd-card-title' }, '统一配置真源 (config.json · dispatch)'),
        h(
          'div',
          { className: 'fd-grid-2' },
          h(
            'div',
            { className: 'fd-field' },
            h('label', { className: 'fd-label' }, '全局默认 Agent'),
            h(
              'select',
              {
                className: 'fd-select',
                'data-testid': 'settings-global-agent-select',
                value: state.routing.config.dispatch.agent,
                onChange: (ev: Event) =>
                  actions.setGlobalDispatch({ agent: (ev.target as HTMLSelectElement).value }),
              },
              agents.map((a) => h('option', { key: a.id, value: a.id }, a.name)),
            ),
          ),
          h(
            'div',
            { className: 'fd-field' },
            h('label', { className: 'fd-label' }, '默认会话形态'),
            h(
              'select',
              {
                className: 'fd-select',
                'data-testid': 'settings-global-surface-select',
                value: state.routing.config.dispatch.launchSurface,
                onChange: (ev: Event) =>
                  actions.setGlobalDispatch({
                    launchSurface: (ev.target as HTMLSelectElement).value as 'auto' | 'chat' | 'terminal',
                  }),
              },
              h('option', { value: 'auto' }, '跟随 Orca (自动)'),
              h('option', { value: 'chat' }, 'Chat 会话'),
              h('option', { value: 'terminal' }, '终端会话'),
            ),
          ),
        ),
        h(
          'div',
          { className: 'fd-field' },
          h('label', { className: 'fd-label' }, '默认工作区隔离策略'),
          h(
            'select',
            {
              className: 'fd-select',
              value: state.routing.config.dispatch.workspaceIsolation,
              onChange: (ev: Event) =>
                actions.setGlobalDispatch({
                  workspaceIsolation: (ev.target as HTMLSelectElement).value as WorkspaceIsolation,
                }),
            },
            h('option', { value: 'current' }, '当前工作区（并发碰撞自动升格 Ticket Worktree）'),
            h('option', { value: 'new-child' }, '总是创建独立 Ticket Worktree'),
          ),
        ),
        h('div', { className: 'fd-divider' }),
        h(
          'div',
          { className: 'fd-muted' },
          '宿主基础设施设置（仅 4 项，位于 Orca 设置 → 插件 → Orca FlowDeck）：',
          h('span', { className: 'fd-code-chip' }, 'dataDir'),
          ' · ',
          h('span', { className: 'fd-code-chip' }, 'notificationsEnabled'),
          ' · ',
          h('span', { className: 'fd-code-chip' }, 'dispatchAutoFocus'),
          ' · ',
          h('span', { className: 'fd-code-chip' }, 'deliveryAutoEnter'),
        ),
      ),
    )
  }

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-subview-header', 'data-testid': 'env-settings-header' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-icon-btn',
          'data-testid': 'subview-back-btn',
          onClick: () => actions.closeSubview(),
        },
        h(Icon, { name: 'arrowLeft' }),
      ),
      h('span', { className: 'fd-subview-title' }, '环境与设置'),
    ),
    h(
      'div',
      { className: 'fd-tabbar-wrap' },
      h(
        'div',
        { className: 'fd-segbar', 'data-testid': 'env-settings-segbar' },
        segments.map((s) =>
          h(
            'button',
            {
              key: s.id,
              type: 'button',
              className: `fd-seg ${activeSec === s.id ? 'is-active' : ''}`,
              'data-section': s.id,
              'data-testid': `env-seg-${s.id}`,
              onClick: () => actions.openEnvSection(s.id),
            },
            s.label,
          ),
        ),
      ),
    ),
    h('div', { className: 'fd-main', 'data-testid': 'fd-main' }, body),
  )
}
