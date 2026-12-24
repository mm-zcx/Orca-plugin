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
  listMemberSkillsWithDepartment,
  TRACK_META,
} from '../domain/routing-preview.ts'
import {
  DEFAULT_LEAN_CODING_LEVEL,
  formatCoverageState,
  formatLeanRulesStatusMeta,
  getEffectiveLeanCoding,
  LEAN_CODING_LEVELS,
  LEAN_LEVEL_META,
  resolveEffectiveLeanCodingLevel,
} from '../domain/lean-coding-preview.ts'
import { PONYTAIL_OPTIONAL_SKILL_PACK } from '../../shared/optional-skill-packs.ts'
import { Icon } from '../components/Icons.ts'
import { WaterlineCooldownPanel } from '../components/WaterlineCooldownPanel.ts'
import type { LeanCodingLevel, TrackId, WorkspaceIsolation } from '../../../../../plugins/flowdeck/src/orca-types.ts'

function RoleRosterCard(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive)
  const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills)
  const q = state.routing.rosterQuery.trim().toLowerCase()
  const filtered = roster.filter(
    (r) =>
      !q
      || r.name.toLowerCase().includes(q)
      || r.roleKey.toLowerCase().includes(q)
      || r.summary.toLowerCase().includes(q)
      || r.keywords.some((k) => k.toLowerCase().includes(q)),
  )
  const filteredSkills = memberSkills.filter(
    (s) =>
      !q
      || s.name.toLowerCase().includes(q)
      || s.key.toLowerCase().includes(q)
      || s.departmentName.toLowerCase().includes(q)
      || s.scope.toLowerCase().includes(q),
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
        'div',
        { className: 'fd-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-ghost',
            'data-testid': 'refresh-roster-btn',
            disabled: state.routing.rosterLoading,
            title: '重新扫描内置、外部角色包与自定义覆盖目录',
            onClick: () => actions.refreshRoster(),
          },
          h(Icon, { name: 'refresh', size: 'sm' }),
          state.routing.rosterLoading ? ' 刷新中' : ' 刷新',
        ),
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
    ),
    h(
      'div',
      { className: 'fd-card-sub' },
      '默认优先（3 个轨道默认角色），受 ',
      h('span', { className: 'fd-code-chip' }, 'modules.smartRouting'),
      ' 统一纳管；导入角色作为成员 skill 按部门索引，正文不动（≤3 KiB · 领队 0 B）。',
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
          ...(filtered.length > 0
            ? filtered.map((r) => {
                const safeId = r.roleKey.replace(/\//g, '-')
                const layerTone =
                  r.layer === 'workspace-override'
                    ? 'purple'
                    : (r.layer === 'global-override' ? 'success' : (r.layer === 'user-pack' ? 'info' : 'muted'))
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
                        className: `fd-pill is-${layerTone}`,
                      },
                      r.layer,
                    ),
                  ),
                  h('div', { className: 'fd-muted' }, r.summary),
                  h(
                    'div',
                    { className: 'fd-row-between' },
                    h(
                      'span',
                      { className: 'fd-mono fd-muted fd-ellipsis', title: r.roleKey },
                      r.personaBytes > 0 ? `${r.roleKey} · ${r.personaBytes} B` : r.roleKey,
                    ),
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
              })
            : [
                h(
                  'div',
                  { key: 'roster-empty', className: 'fd-muted' },
                  '未匹配到角色，可调整关键词或点击右上角「刷新」重新扫描。',
                ),
              ]),
          state.routing.departmentIndex.departments.length > 0
            ? h(
                'div',
                { key: 'departments-section', className: 'fd-mt-4', 'data-testid': 'departments-manage-list' },
                h(
                  'div',
                  { className: 'fd-row-between' },
                  h('span', { className: 'fd-label' }, `部门管理 (${state.routing.departmentIndex.departments.length})`),
                  h('span', { className: 'fd-muted' }, '可改名、编辑管辖用词、解散或挪动成员'),
                ),
                ...state.routing.departmentIndex.departments.map((dept) =>
                  h(
                    'div',
                    {
                      key: dept.id,
                      className: 'fd-hop-row',
                      'data-testid': `department-row-${dept.id}`,
                    },
                    h(
                      'div',
                      { className: 'fd-row-between fd-gap-4' },
                      h('input', {
                        type: 'text',
                        className: 'fd-input fd-flex-1',
                        'aria-label': `部门名称 ${dept.name}`,
                        'data-testid': `dept-rename-input-${dept.id}`,
                        value: dept.name,
                        onChange: (ev: Event) => {
                          const nextName = (ev.target as HTMLInputElement).value.trim()
                          if (nextName && nextName !== dept.name) {
                            actions.renameDepartment(dept.id, nextName)
                          }
                        },
                      }),
                      h('span', { className: 'fd-pill is-purple fd-nowrap' }, `${dept.members.length} 成员`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-sm is-ghost',
                          'data-testid': `dept-scope-edit-btn-${dept.id}`,
                          onClick: () =>
                            state.routing.scopeDraft.deptId === dept.id
                              ? actions.closeDepartmentScopeEditor()
                              : actions.openDepartmentScopeEditor(dept.id),
                        },
                        '编辑管辖用词',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-sm is-ghost',
                          'data-testid': `dept-dissolve-btn-${dept.id}`,
                          onClick: () => actions.dissolveDepartment(dept.id),
                        },
                        '解散',
                      ),
                    ),
                    state.routing.scopeDraft.deptId === dept.id
                      ? h(
                          'div',
                          { className: 'fd-mt-2', 'data-testid': `dept-scope-editor-${dept.id}` },
                          h('div', { className: 'fd-label' }, '中文管辖词（用「、」或换行分隔）'),
                          h('textarea', {
                            className: 'fd-input',
                            rows: 2,
                            'aria-label': `中文管辖词 ${dept.name}`,
                            'data-testid': `dept-scope-zh-${dept.id}`,
                            value: state.routing.scopeDraft.zh,
                            onChange: (ev: Event) =>
                              actions.updateDepartmentScopeDraft({ zh: (ev.target as HTMLTextAreaElement).value }),
                          }),
                          h('div', { className: 'fd-label fd-mt-2' }, '英文管辖词（用逗号或换行分隔）'),
                          h('textarea', {
                            className: 'fd-input',
                            rows: 2,
                            'aria-label': `英文管辖词 ${dept.name}`,
                            'data-testid': `dept-scope-en-${dept.id}`,
                            value: state.routing.scopeDraft.en,
                            onChange: (ev: Event) =>
                              actions.updateDepartmentScopeDraft({ en: (ev.target as HTMLTextAreaElement).value }),
                          }),
                          h(
                            'div',
                            { className: 'fd-row fd-gap-4 fd-mt-2' },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'fd-btn is-sm',
                                'data-testid': `dept-scope-save-btn-${dept.id}`,
                                onClick: () => {
                                  const zh = state.routing.scopeDraft.zh
                                    .split(/[、\n,;；]/)
                                    .map((t) => t.trim())
                                    .filter((t) => t.length > 0)
                                  const en = state.routing.scopeDraft.en
                                    .split(/[\n,;；]/)
                                    .map((t) => t.trim())
                                    .filter((t) => t.length > 0)
                                  actions.setDepartmentScope(dept.id, zh, en)
                                  actions.closeDepartmentScopeEditor()
                                },
                              },
                              '保存',
                            ),
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'fd-btn is-sm is-ghost',
                                'data-testid': `dept-scope-cancel-btn-${dept.id}`,
                                onClick: () => actions.closeDepartmentScopeEditor(),
                              },
                              '取消',
                            ),
                          ),
                        )
                      : null,
                    dept.scopeTerms.length > 0
                      ? h('div', { className: 'fd-muted' }, `管辖词：${dept.scopeTerms.join('、')}`)
                      : null,
                    (dept.scopeTermsEn?.length ?? 0) > 0
                      ? h('div', { className: 'fd-muted' }, `管辖词（EN）：${dept.scopeTermsEn?.join(', ')}`)
                      : null,
                  ),
                ),
              )
            : null,
          h(
            'div',
            { key: 'member-skills-section', className: 'fd-mt-4', 'data-testid': 'member-skills-list' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-label' }, `成员 skill (${memberSkills.length})`),
              h('span', { className: 'fd-muted' }, '不直接参与名录匹配，按部门或「其他」归类'),
            ),
            ...(filteredSkills.length > 0
              ? filteredSkills.map((s) => {
                  const safeSkillId = s.key.replace(/\//g, '-')
                  const deptTone = s.departmentId ? 'purple' : 'muted'
                  return h(
                    'div',
                    {
                      key: s.key,
                      className: 'fd-row-between fd-hop-row fd-gap-4',
                      'data-testid': `member-skill-row-${safeSkillId}`,
                    },
                    h(
                      'span',
                      { className: 'fd-ellipsis fd-flex-1' },
                      h('strong', { className: 'fd-fs-115' }, s.name),
                      ' ',
                      h('span', { className: 'fd-mono fd-muted' }, s.key),
                    ),
                    h(
                      'div',
                      { className: 'fd-row fd-gap-4 fd-nowrap' },
                      h(
                        'span',
                        {
                          className: `fd-pill is-${deptTone} fd-nowrap`,
                          'data-testid': `member-skill-dept-${safeSkillId}`,
                        },
                        s.departmentName || '其他',
                      ),
                      state.routing.departmentIndex.departments.length > 0
                        ? h(
                            'select',
                            {
                              className: 'fd-select fd-select-compact',
                              'aria-label': `挪动成员 ${s.name}`,
                              'data-testid': `member-skill-move-${safeSkillId}`,
                              value: s.departmentId || '',
                              onChange: (ev: Event) => {
                                const val = (ev.target as HTMLSelectElement).value.trim()
                                actions.moveMemberSkill(s.key, val || null)
                              },
                            },
                            h('option', { value: '' }, '挪到: 其他'),
                            state.routing.departmentIndex.departments.map((d) =>
                              h('option', { key: d.id, value: d.id }, `挪到: ${d.name}`),
                            ),
                          )
                        : null,
                    ),
                  )
                })
              : [
                  h(
                    'div',
                    { key: 'member-skills-empty', className: 'fd-muted' },
                    memberSkills.length === 0 ? '暂无已导入成员 skill。' : '未匹配到成员 skill。',
                  ),
                ]),
          ),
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
  const rosterCount = getActiveRoster(config, state.routing.rosterExtra, state.routing.rosterLive).length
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
  const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
  const globalLeanEnabled = Boolean(state.routing.config.modules.leanCoding)
  const globalLeanLevel: LeanCodingLevel = state.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL
  const bandBridgeEnabled = Boolean(state.routing.config.leanCoding?.bandBridge)
  const resolvedLean = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset)
  const leanRules = state.workspace.leanRulesStatus
  const leanRulesStatus = leanRules?.status || 'absent'
  const leanRulesMeta = formatLeanRulesStatusMeta(leanRulesStatus, leanRules?.blockLevel, resolvedLean.level)
  const extPonytail = state.workspace.externalPonytailCoexistence
  const extPonytailDetected = Boolean(extPonytail?.detected)
  const showLeanRulesCard = effectiveLean || leanRulesStatus !== 'absent'
  const hygieneSnap = state.workroute.hygieneSnapshot
  const covStateMeta = formatCoverageState(hygieneSnap?.coverage?.state || (effectiveLean ? 'unobserved' : 'unobserved'))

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
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'env-lean-summary-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, 'AGENTS.md 双规则块与精简编码'),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-xs',
              onClick: () => actions.openEnvSection('settings'),
            },
            '前往设置',
          ),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '核心块 ',
          h('span', { className: 'fd-code-chip' }, 'flowdeck:rules'),
          ' 独立运行 · 精简块 ',
          h('span', { className: 'fd-code-chip' }, 'flowdeck:lean-coding'),
          `：${leanRulesMeta.badge}（当前模块：${effectiveLean ? `开启 · ${resolvedLean.level}` : '关闭'}）。`,
        ),
      ),
      extPonytailDetected
        ? h(
            'section',
            { className: 'fd-callout is-warning', 'data-testid': 'env-external-ponytail-callout' },
            h(
              'div',
              { className: 'fd-callout-head' },
              h('span', null, h(Icon, { name: 'alertTriangle', size: 'sm' }), ' 外部 Ponytail 只读共存提醒'),
            ),
            h(
              'div',
              null,
              '检测到本机外部独立 Ponytail 技能或 ~/.claude/settings.json Hook；FlowDeck 仅只读探测，绝不改写外部配置。',
            ),
          )
        : null,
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
          '（27 项核心双语技能；11 项模型可见，Onboarding 严格仅锚定此 27 项）。',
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
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'skills-optional-pack-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, PONYTAIL_OPTIONAL_SKILL_PACK.labelZh),
          h(
            'span',
            { className: `fd-pill is-${effectiveLean ? 'purple' : 'muted'}` },
            effectiveLean ? '已启用 · +0 tok' : '未启用 (0 残留)',
          ),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '物理隔离目录 ',
          h('span', { className: 'fd-code-chip' }, 'skills-packs/ponytail/{en,zh}'),
          ' · 4 项技能全量强制 ',
          h('span', { className: 'fd-code-chip' }, 'disable-model-invocation: true'),
          '（关闭时走 SHA-256 哈希安全回收）。',
        ),
        effectiveLean
          ? h(
              'div',
              { className: 'fd-wrap' },
              PONYTAIL_OPTIONAL_SKILL_PACK.includedSkills.map((name) =>
                h('span', { key: name, className: 'fd-pill is-purple' }, `/${name}`),
              ),
            )
          : null,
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
      // Lean Coding Module (v1.1 ADR-0011 / ADR-0012 / ADR-0013)
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'settings-lean-coding-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h(
            'div',
            { className: 'fd-flex-1' },
            h('div', { className: 'fd-card-title' }, 'Lean Coding Module（精简编码模块）'),
            h(
              'div',
              { className: 'fd-card-sub' },
              'config.json ',
              h('span', { className: 'fd-code-chip' }, 'modules.leanCoding'),
              ' · 默认关闭（显式启用）',
            ),
          ),
          h('button', {
            type: 'button',
            className: 'fd-switch',
            role: 'switch',
            'aria-checked': globalLeanEnabled ? 'true' : 'false',
            'data-testid': 'settings-lean-coding-switch',
            onClick: () => actions.toggleLeanCodingModule(),
          }),
        ),
        !effectiveLean
          ? h(
              'div',
              { className: 'fd-card-sub', 'data-testid': 'settings-lean-off-note' },
              '当前关闭（v1.0 纯净基线）：0 /ponytail* 入口、0 规则注入、0 WorkRoute 卫生扫描；已保存档位与 Band 开关保留不删，再次开启无损恢复。',
            )
          : [
              h('div', { key: 'lc-div', className: 'fd-divider' }),
              h(
                'div',
                { key: 'lc-level', className: 'fd-field' },
                h('label', { className: 'fd-label' }, '全局默认档位 (leanCoding.defaultLevel)'),
                h(
                  'select',
                  {
                    className: 'fd-select',
                    'data-testid': 'settings-lean-level-select',
                    value: globalLeanLevel,
                    onChange: (ev: Event) =>
                      actions.setGlobalLeanCodingLevel((ev.target as HTMLSelectElement).value as LeanCodingLevel),
                  },
                  LEAN_CODING_LEVELS.map((lv) =>
                    h('option', { key: lv, value: lv }, `${lv} — ${LEAN_LEVEL_META[lv].summaryZh}`),
                  ),
                ),
              ),
              h(
                'div',
                { key: 'lc-band', className: 'fd-row-between' },
                h(
                  'div',
                  { className: 'fd-flex-1' },
                  h('div', { className: 'fd-label fd-fw-600' }, 'External Band Bridge (只读外部账本)'),
                  h(
                    'div',
                    { className: 'fd-muted', 'data-testid': 'settings-band-dir-hint' },
                    state.workspace.bandDirDetected
                      ? '检测到本机 ~/.config/ponytail/band/ 目录，可按需开启只读解析（绝不写入 CSV）'
                      : '只读 ~/.config/ponytail/band/*.csv · 仅外部 Claude Code 账本，绝不写入',
                  ),
                ),
                h('button', {
                  type: 'button',
                  className: 'fd-switch',
                  role: 'switch',
                  'aria-checked': bandBridgeEnabled ? 'true' : 'false',
                  'data-testid': 'settings-band-bridge-switch',
                  onClick: () => actions.toggleBandBridge(),
                }),
              ),
            ],
      ),
      showLeanRulesCard
        ? h(
            'section',
            { className: 'fd-card', 'data-testid': 'agents-md-lean-card' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-card-title' }, h(Icon, { name: 'bookOpen', size: 'sm' }), ' AGENTS.md 独立精简编码规则块'),
              h(
                'span',
                { className: `fd-pill is-${leanRulesMeta.tone}`, 'data-testid': 'agents-md-status-pill' },
                `${leanRulesStatus} · ${leanRulesMeta.badge}`,
              ),
            ),
            h(
              'div',
              { className: 'fd-card-sub' },
              '标记：',
              h('span', { className: 'fd-code-chip' }, 'flowdeck:lean-coding'),
              '（上限 900c，与既有 ',
              h('span', { className: 'fd-code-chip' }, 'flowdeck:rules'),
              ' 100% 物理隔离互不干扰）。',
            ),
            h(
              'div',
              {
                className: `fd-callout is-${leanRulesMeta.tone === 'muted' ? 'info' : leanRulesMeta.tone}`,
                'data-testid':
                  leanRulesStatus === 'outdated' || leanRulesStatus === 'stale_disabled'
                    ? 'agents-md-drift-callout'
                    : (leanRulesStatus === 'present'
                        ? 'agents-md-synced-callout'
                        : (leanRulesStatus === 'malformed' ? 'agents-md-malformed-callout' : 'agents-md-absent-callout')),
              },
              h('div', null, leanRules?.message && leanRulesStatus === 'malformed' ? leanRules.message : leanRulesMeta.detail),
              h(
                'div',
                { className: 'fd-wrap' },
                effectiveLean && resolvedLean.level !== 'off'
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'fd-btn is-sm is-primary',
                        'data-testid': 'sync-agents-lean-btn',
                        disabled: leanRulesStatus === 'malformed',
                        onClick: () => actions.syncLeanCodingRules(),
                      },
                      '写入 / 同步精简编码规则块',
                    )
                  : null,
                leanRulesStatus !== 'absent'
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'fd-btn is-sm is-danger-outline',
                        'data-testid': 'remove-agents-lean-btn',
                        disabled: leanRulesStatus === 'malformed',
                        onClick: () => actions.removeLeanCodingRules(),
                      },
                      '清理精简编码规则块',
                    )
                  : null,
              ),
            ),
          )
        : null,
      extPonytailDetected
        ? h(
            'section',
            { className: 'fd-callout is-warning', 'data-testid': 'external-ponytail-callout' },
            h(
              'div',
              { className: 'fd-callout-head' },
              h('span', null, h(Icon, { name: 'alertTriangle', size: 'sm' }), ' 外部 Ponytail 共存提醒 (只读探测)'),
            ),
            h(
              'div',
              null,
              '检测到本机外部独立 Ponytail 技能或 ',
              h('span', { className: 'fd-code-chip' }, '~/.claude/settings.json'),
              ' Hook，开启时可能出现重复指令注入（FlowDeck 仅只读探测，绝不改写外部配置）。',
            ),
          )
        : null,
      effectiveLean
        ? [
            h(
              'section',
              { key: 'dual-ch', className: 'fd-card', 'data-testid': 'dual-channel-coverage-card' },
              h('div', { className: 'fd-card-title' }, h(Icon, { name: 'activity', size: 'sm' }), ' 双通道生效覆盖说明'),
              h(
                'div',
                { className: 'fd-hop-row' },
                h(
                  'div',
                  { className: 'fd-row-between' },
                  h('strong', { className: 'fd-fs-115' }, '派发链: 全 Agent 100%'),
                  h('span', { className: 'fd-pill is-success' }, '确定性注入'),
                ),
                h(
                  'div',
                  { className: 'fd-muted' },
                  '覆盖 Claude / Codex / Antigravity / Gemini / DSH / OpenCode / Hermes；Path A 写离线 --spec-file，Coordinator 0 B。',
                ),
              ),
              h(
                'div',
                { className: 'fd-hop-row' },
                h(
                  'div',
                  { className: 'fd-row-between' },
                  h('strong', { className: 'fd-fs-115' }, '自由对话: AGENTS.md 独立块'),
                  h('span', { className: `fd-pill is-${leanRulesMeta.tone}` }, leanRulesMeta.badge),
                ),
                h(
                  'div',
                  { className: 'fd-muted' },
                  '无外部 Hook 依赖；也可在任意对话用 ',
                  h('span', { className: 'fd-code-chip' }, '/ponytail'),
                  ' 临时切换当前会话档位（零落盘）。',
                ),
              ),
            ),
            h(
              'section',
              { key: 'obs-cov', className: 'fd-card', 'data-testid': 'settings-observation-coverage-card' },
              h(
                'div',
                { className: 'fd-row-between' },
                h('span', { className: 'fd-card-title' }, h(Icon, { name: 'shield', size: 'sm' }), ' 逐信号 Observation Coverage'),
                h('span', { className: `fd-pill is-${covStateMeta.tone}` }, covStateMeta.badge),
              ),
              h(
                'div',
                { className: 'fd-hop-list' },
                h(
                  'div',
                  { className: 'fd-row-between fd-fs-11' },
                  h('span', null, 'Git 符号复用 / 悬空调用 / shortcut:'),
                  h(
                    'span',
                    { className: `fd-pill is-${hygieneSnap?.coverage?.gitObserved ? 'success' : 'muted'}` },
                    hygieneSnap?.coverage?.gitObserved ? 'observed' : 'unobserved',
                  ),
                ),
                h(
                  'div',
                  { className: 'fd-row-between fd-fs-11' },
                  h('span', null, '编辑后测试态 (Hook / worker-read)'),
                  h(
                    'span',
                    { className: `fd-pill is-${hygieneSnap?.coverage?.testsObserved ? 'success' : 'muted'}` },
                    hygieneSnap?.coverage?.testsObserved ? 'observed' : 'unobserved',
                  ),
                ),
                h(
                  'div',
                  { className: 'fd-row-between fd-fs-11' },
                  h('span', null, 'External Band Bridge (仅 Claude Code)'),
                  h(
                    'span',
                    { className: `fd-pill is-${bandBridgeEnabled && hygieneSnap?.coverage?.externalBandObserved ? 'info' : 'muted'}` },
                    bandBridgeEnabled
                      ? (hygieneSnap?.coverage?.externalBandObserved ? 'observed (只读)' : '未匹配 CSV')
                      : '已关闭',
                  ),
                ),
              ),
            ),
          ]
        : null,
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
      h(
        'section',
        { className: 'fd-card', 'data-testid': 'usage-key-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '智谱用量 API Key'),
          h(
            'span',
            {
              className: `fd-pill is-${state.ui.usageKeySet ? 'success' : 'muted'}`,
              'data-testid': 'usage-key-status',
            },
            state.ui.usageKeySet === null ? '查询中…' : state.ui.usageKeySet ? '已配置' : '未配置',
          ),
        ),
        h(
          'div',
          { className: 'fd-card-sub' },
          '用于每 5 分钟查询智谱官方用量接口；5 小时或周额度达到 80% 时提前把协调者交接给反重力备用引擎。密钥只存本机 usage-key.json（0600），绝不写入日志、快照或回显。',
        ),
        h(
          'div',
          { className: 'fd-wrap' },
          h('input', {
            className: 'fd-input fd-flex-1',
            type: 'password',
            placeholder: '粘贴智谱 API Key',
            autocomplete: 'off',
            'data-testid': 'usage-key-input',
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              'data-testid': 'usage-key-save-btn',
              onClick: (ev: Event) => {
                const wrap = (ev.currentTarget as HTMLElement).closest('.fd-wrap')
                const input = wrap?.querySelector('input')
                const value = input instanceof HTMLInputElement ? input.value.trim() : ''
                if (!value) return
                actions.saveUsageKey(value)
              },
            },
            '保存',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-sm',
              'data-testid': 'usage-key-clear-btn',
              onClick: () => actions.saveUsageKey(null),
            },
            '清除',
          ),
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
