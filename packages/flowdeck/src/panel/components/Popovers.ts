/**
 * packages/flowdeck/src/panel/components/Popovers.ts
 *
 * Non-blocking floating popovers (z-index 50):
 *   - `workspace-popover`: Pin workspace, switch open workspaces, view host classification & refresh
 *   - `preset-popover`: Per-workspace `smartRouting`, `leanCoding`, `leanCodingLevel`, & agent preset (`flowdeck:ws:<hash>`)
 *   - `quick-skill-float`: Quick skill launcher with search, bilingual doc view, 27 core skills,
 *     and isolated `可选技能包 · Ponytail` (4 user-only `/ponytail*` skills ONLY when `effectiveLeanCoding === true`; 0 when false)
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getAgentDescriptors, getEffectiveSmartRouting } from '../domain/routing-preview.ts'
import {
  DEFAULT_LEAN_CODING_LEVEL,
  getEffectiveLeanCoding,
  getQuickSkillsCatalog,
  LEAN_CODING_LEVELS,
  type QuickSkillCatalogItem,
} from '../domain/lean-coding-preview.ts'
import type { LeanCodingLevel } from '../../../../../plugins/flowdeck/src/orca-types.ts'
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
    const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
    const wsSmartVal = typeof state.workspace.preset.smartRouting === 'boolean'
      ? String(state.workspace.preset.smartRouting)
      : 'inherit'
    const wsLeanVal = typeof state.workspace.preset.leanCoding === 'boolean'
      ? String(state.workspace.preset.leanCoding)
      : 'inherit'
    const wsLeanLevelVal = state.workspace.preset.leanCodingLevel || 'inherit'
    const globalLeanLevel = state.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL
    const agents = Object.values(getAgentDescriptors(state.routing.catalog))
    const saving = state.ui.presetSaving
    return h(
      'div',
      { className: 'fd-popover', role: 'dialog', 'data-testid': 'preset-popover' },
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-card-title' }, `本仓派发预设 · ${state.workspace.name}`),
        h(
          'div',
          { className: 'fd-row fd-no-shrink' },
          saving ? h('span', { className: 'fd-muted', 'data-testid': 'preset-saving-indicator' }, '保存中…') : null,
          h(
            'button',
            { type: 'button', className: 'fd-btn is-ghost is-sm', onClick: () => actions.closePopover() },
            h(Icon, { name: 'x', size: 'sm' }),
          ),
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
            disabled: saving,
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
            disabled: saving,
            onChange: (ev: Event) => actions.updateWorkspaceAgent((ev.target as HTMLSelectElement).value),
          },
          h('option', { value: '' }, `跟随全局 (${state.routing.config.dispatch.agent || 'claude'})`),
          agents.map((a) => h('option', { key: a.id, value: a.id }, a.name)),
        ),
      ),
      h('div', { className: 'fd-divider' }),
      h(
        'div',
        { className: 'fd-field' },
        h('label', { className: 'fd-label' }, '精简编码模块 (Lean Coding)'),
        h(
          'select',
          {
            className: 'fd-select',
            'data-testid': 'ws-preset-lean-select',
            value: wsLeanVal,
            disabled: saving,
            onChange: (ev: Event) =>
              actions.updateWorkspaceLeanCoding((ev.target as HTMLSelectElement).value as 'inherit' | 'true' | 'false'),
          },
          h('option', { value: 'inherit' }, `跟随全局 (${state.routing.config.modules.leanCoding ? '开启' : '关闭'})`),
          h('option', { value: 'true' }, '开启'),
          h('option', { value: 'false' }, '关闭'),
        ),
      ),
      effectiveLean
        ? h(
            'div',
            { className: 'fd-field', 'data-testid': 'ws-preset-lean-level-field' },
            h('label', { className: 'fd-label' }, '精简编码档位 (leanCodingLevel)'),
            h(
              'select',
              {
                className: 'fd-select',
                'data-testid': 'ws-preset-lean-level-select',
                value: wsLeanLevelVal,
                disabled: saving,
                onChange: (ev: Event) =>
                  actions.updateWorkspaceLeanCodingLevel(
                    (ev.target as HTMLSelectElement).value as 'inherit' | LeanCodingLevel,
                  ),
              },
              h('option', { value: 'inherit' }, `跟随全局 (${globalLeanLevel})`),
              LEAN_CODING_LEVELS.map((lv) => h('option', { key: lv, value: lv }, lv)),
            ),
          )
        : null,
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

  // Quick Skill Float
  const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
  const catalog = getQuickSkillsCatalog()
  const lang = state.workspace.skillLang
  const query = state.workspace.quickSkillQuery.trim().toLowerCase()
  const matchesQuery = (s: QuickSkillCatalogItem): boolean =>
    !query
    || s.name.toLowerCase().includes(query)
    || s.descZh.toLowerCase().includes(query)
    || s.descEn.toLowerCase().includes(query)

  const filteredCore = catalog.core.filter(matchesQuery)
  const filteredPonytail = effectiveLean ? catalog.ponytail.filter(matchesQuery) : []
  const docPreview = state.workspace.skillDocPreview

  const renderSkillRow = (s: QuickSkillCatalogItem) => {
    const desc = lang === 'en' ? s.descEn : s.descZh
    return h(
      'div',
      {
        key: s.name,
        className: 'fd-skill-item',
        'data-ponytail-skill': s.pack === 'ponytail' ? 'true' : undefined,
      },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-skill-row fd-flex-1',
          'data-testid': `quick-skill-${s.name}`,
          title: `/${s.name} — ${desc}`,
          onClick: () => actions.runQuickSkill(s.name),
        },
        h('span', { className: `fd-status-dot is-${s.tone}` }),
        h('span', { className: 'fd-key' }, `/${s.name}`),
        h('span', { className: 'fd-muted fd-ellipsis' }, desc),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-xs is-ghost fd-no-shrink',
          'data-testid': `quick-skill-doc-${s.name}`,
          title: `查看 /${s.name} 双语文档`,
          onClick: () => actions.openQuickSkillDoc(s.name),
        },
        h(Icon, { name: 'bookOpen', size: 'sm' }),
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
    docPreview
      ? h(
          'div',
          { className: 'fd-doc-preview', 'data-testid': 'quick-skill-doc-preview' },
          h(
            'div',
            { className: 'fd-row-between' },
            h('span', { className: 'fd-key' }, `/${docPreview.skillName}`),
            h(
              'div',
              { className: 'fd-row fd-gap-4' },
              h(
                'button',
                {
                  type: 'button',
                  className: `fd-btn is-xs ${docPreview.lang === 'zh' ? 'is-primary' : ''}`,
                  'data-testid': 'quick-skill-doc-lang-zh',
                  onClick: () => actions.setQuickSkillDocLang('zh'),
                },
                '中文',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `fd-btn is-xs ${docPreview.lang === 'en' ? 'is-primary' : ''}`,
                  'data-testid': 'quick-skill-doc-lang-en',
                  onClick: () => actions.setQuickSkillDocLang('en'),
                },
                'EN',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-xs is-ghost',
                  'data-testid': 'quick-skill-doc-close',
                  onClick: () => actions.closeQuickSkillDoc(),
                },
                h(Icon, { name: 'x', size: 'sm' }),
              ),
            ),
          ),
          h(
            'div',
            { className: 'fd-doc-body', 'data-testid': 'quick-skill-doc-body' },
            docPreview.loading
              ? '正在加载双语技能文档…'
              : (docPreview.lang === 'en'
                  ? (docPreview.en || docPreview.zh || 'No English doc available.')
                  : (docPreview.zh || docPreview.en || '暂无中文文档。')),
          ),
          h(
            'div',
            { className: 'fd-row-between' },
            h('span', { className: 'fd-muted' }, '双语文档预览'),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs is-primary',
                'data-testid': 'quick-skill-doc-dispatch',
                onClick: () => actions.runQuickSkill(docPreview.skillName),
              },
              h(Icon, { name: 'play', size: 'sm' }),
              ` 快捷派发 /${docPreview.skillName}`,
            ),
          ),
        )
      : null,
    h(
      'div',
      { className: 'fd-search-wrap' },
      h('span', { className: 'fd-search-icon' }, h(Icon, { name: 'search', size: 'sm' })),
      h('input', {
        className: 'fd-input',
        type: 'text',
        placeholder: effectiveLean ? '搜索核心 27 项或 Ponytail 技能…' : '搜索核心 27 项技能…',
        'data-testid': 'quick-skill-search-input',
        value: state.workspace.quickSkillQuery,
        onInput: (ev: Event) => actions.setQuickSkillQuery((ev.target as HTMLInputElement).value),
      }),
    ),
    h(
      'div',
      { className: 'fd-skill-list' },
      h(
        'div',
        { className: 'fd-skill-group-label' },
        h('span', null, `核心技能 (${filteredCore.length}/${catalog.core.length})`),
        h('span', { className: 'fd-mono' }, '11 visible'),
      ),
      filteredCore.length > 0
        ? filteredCore.map(renderSkillRow)
        : h('div', { className: 'fd-muted' }, '无匹配的核心技能'),
      effectiveLean
        ? [
            h('div', { key: 'pt-div', className: 'fd-divider' }),
            h(
              'div',
              {
                key: 'pt-head',
                className: 'fd-skill-group-label',
                'data-testid': 'quick-skill-ponytail-section',
              },
              h('span', null, '可选技能包 · Ponytail'),
              h('span', { className: 'fd-pill is-purple' }, 'user-only · +0 tok'),
            ),
            ...(filteredPonytail.length > 0
              ? filteredPonytail.map(renderSkillRow)
              : [h('div', { key: 'pt-empty', className: 'fd-muted' }, '无匹配的 Ponytail 技能')]),
          ]
        : null,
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
