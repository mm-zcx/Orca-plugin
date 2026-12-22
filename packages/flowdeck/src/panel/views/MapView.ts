/**
 * packages/flowdeck/src/panel/views/MapView.ts
 *
 * Primary Tab 2: Restored Map V2 narrow-sidebar view:
 *   - Container selector bar: `进行中 / 已完成归档` segmented switch + container dropdown + refresh
 *   - Compact Profile Header: kind/key badge, completion progress bar, status filter pills,
 *     0-Token precompute savings, orchestration CTA, view container archive & copy URL
 *   - Wave-grouped child ticket wall: real topological DAG waves (`W1..Wn`), blocker chips
 *     (clickable to jump to blocker detail), labels, WorkRoute live pill, detail & dispatch actions
 */
import { Fragment, h, type VNode } from '../ui-runtime.ts'
import {
  previewContextFromState,
  type FlowDeckPanelState,
  type MapTicketStatusFilter,
} from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  getEffectiveSmartRouting,
  isActiveWorkRouteTicket,
  precomputeMapOrchestration,
  resolveSingleTicketDispatch,
  TRACK_META,
  type PanelTicket,
} from '../domain/routing-preview.ts'
import { Icon } from '../components/Icons.ts'

type TicketStatusKind = 'done' | 'blocked' | 'ready'

function classifyChildStatus(
  ticket: PanelTicket,
  siblingStateByKey: ReadonlyMap<string, string>,
): { readonly kind: TicketStatusKind; readonly openBlockers: readonly string[]; readonly allBlockers: readonly string[] } {
  const allBlockers = (ticket.deps || []).filter((d) => d && d !== ticket.key)
  if (ticket.state === 'closed') {
    return { kind: 'done', openBlockers: [], allBlockers }
  }
  const openBlockers = allBlockers.filter((depKey) => siblingStateByKey.get(depKey) !== 'closed')
  if (openBlockers.length > 0) {
    return { kind: 'blocked', openBlockers, allBlockers }
  }
  return { kind: 'ready', openBlockers: [], allBlockers }
}

export function MapView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const ctx = previewContextFromState(state)
  const mapState = state.map

  const activeContainers = mapState.containers.filter((c) => c.state !== 'closed')
  const archivedContainers = mapState.containers.filter((c) => c.state === 'closed')
  const visibleContainers = mapState.archiveMode === 'archived' ? archivedContainers : activeContainers
  const selectedContainer =
    visibleContainers.find((c) => c.id === mapState.selectedContainerId)
    || visibleContainers[0]
    || null
  const noContainerInCurrentTab = mapState.containers.length > 0 && visibleContainers.length === 0

  // Critical: never fall back to board.tickets when real map containers exist;
  // only fall back for legacy offline demo presets without container metadata.
  const mapTickets: readonly PanelTicket[] =
    mapState.containers.length > 0
      ? mapState.tickets
      : (mapState.tickets.length > 0 ? mapState.tickets : state.board.tickets)

  const siblingStateByKey = new Map<string, string>()
  for (const t of mapTickets) siblingStateByKey.set(t.key, t.state || 'open')
  for (const t of state.board.tickets) {
    if (!siblingStateByKey.has(t.key)) siblingStateByKey.set(t.key, t.state || 'open')
  }

  const liveMap = new Map(
    state.workroute.tickets.filter(isActiveWorkRouteTicket).map((w) => [w.key, w]),
  )

  let readyCount = 0
  let blockedCount = 0
  let doneCount = 0
  const statusByKey = new Map<string, ReturnType<typeof classifyChildStatus>>()
  for (const t of mapTickets) {
    const info = classifyChildStatus(t, siblingStateByKey)
    statusByKey.set(t.key, info)
    if (info.kind === 'done') doneCount += 1
    else if (info.kind === 'blocked') blockedCount += 1
    else readyCount += 1
  }

  const openTickets = mapTickets.filter((t) => t.state !== 'closed')
  const previewSource = openTickets.length > 0 ? openTickets : mapTickets
  const preview = precomputeMapOrchestration(ctx, previewSource, mapState.overrides)

  const statusFilter: MapTicketStatusFilter = mapState.statusFilter || 'all'
  const filteredTickets = mapTickets.filter((t) => {
    if (statusFilter === 'all') return true
    const st = statusByKey.get(t.key)
    return st?.kind === statusFilter
  })

  // Group filtered tickets by wave (W1, W2, ...)
  const waveNumbers = Array.from(new Set(filteredTickets.map((t) => t.wave || 1))).sort((a, b) => a - b)
  const totalWaves = Math.max(
    1,
    new Set(mapTickets.map((t) => t.wave || 1)).size || preview.metrics.waveCount || 1,
  )
  const donePct = mapTickets.length > 0 ? Math.round((doneCount / mapTickets.length) * 100) : 0
  const isSpec = mapState.mapKind === 'spec'
  const isArchived = mapState.mapState === 'closed'
  const kindLabel = isSpec ? '规格' : 'Map'

  const renderTicketCard = (t: PanelTicket): VNode => {
    const plan = resolveSingleTicketDispatch(ctx, t)
    const live = t.state === 'closed' ? undefined : liveMap.get(t.key)
    const stInfo = statusByKey.get(t.key) || { kind: 'ready' as const, openBlockers: [], allBlockers: [] }
    const subText = smart && plan.trackInfo && plan.roleMatch
      ? `${TRACK_META[plan.trackInfo.track].short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}`
      : `默认 · ${plan.selectedAgent}`

    const statusBadge = live
      ? h(
          'span',
          { className: `fd-pill is-${live.state === 'blocked' ? 'danger' : 'info'}` },
          live.state === 'blocked' ? '阻塞' : '运行中',
        )
      : (stInfo.kind === 'done'
          ? h('span', { className: 'fd-pill is-muted' }, '已完成')
          : (stInfo.kind === 'blocked'
              ? h('span', { className: 'fd-pill is-warning' }, '已阻塞')
              : h('span', { className: 'fd-pill is-success' }, '可开始')))

    const visibleLabels = (t.labels || []).slice(0, 3)

    return h(
      'div',
      { key: t.key, className: 'fd-card', 'data-testid': `map-ticket-${t.key}` },
      h(
        'div',
        { className: 'fd-row-between' },
        h(
          'div',
          { className: 'fd-row fd-flex-1' },
          h('span', { className: 'fd-key' }, `#${t.key}`),
          h(
            'button',
            {
              type: 'button',
              className: 'fd-link-title',
              title: t.title,
              'data-testid': `map-ticket-title-${t.key}`,
              onClick: () => actions.openTicketDetail(t.key, 'map-v2'),
            },
            t.title,
          ),
        ),
        h(
          'div',
          { className: 'fd-row fd-no-shrink' },
          statusBadge,
          h('span', { className: 'fd-pill is-muted' }, `W${t.wave || 1}`),
        ),
      ),
      visibleLabels.length > 0 || stInfo.allBlockers.length > 0
        ? h(
            'div',
            { className: 'fd-wrap' },
            ...visibleLabels.map((lbl) => h('span', { key: `lbl-${lbl}`, className: 'fd-pill is-muted' }, lbl)),
            ...stInfo.allBlockers.map((depKey) => {
              const depClosed = siblingStateByKey.get(depKey) === 'closed'
              return h(
                'button',
                {
                  key: `dep-${depKey}`,
                  type: 'button',
                  className: `fd-btn is-xs ${depClosed ? 'is-ghost' : ''}`,
                  'data-testid': `map-blocker-${t.key}-${depKey}`,
                  title: depClosed ? `前置 #${depKey} 已完成，点击查看` : `被 #${depKey} 阻塞，点击查看`,
                  onClick: () => actions.openTicketDetail(depKey, 'map-v2'),
                },
                depClosed ? `前置 #${depKey} ✓` : `阻塞于 #${depKey}`,
              )
            }),
          )
        : null,
      h(
        'div',
        { className: 'fd-row-between' },
        h('span', { className: 'fd-muted fd-ellipsis' }, subText),
        h(
          'div',
          { className: 'fd-row fd-no-shrink' },
          h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-xs is-ghost',
              'data-testid': `map-ticket-detail-${t.key}`,
              onClick: () => actions.openTicketDetail(t.key, 'map-v2'),
            },
            '详情',
          ),
          live
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  onClick: () => actions.switchTab('workroute'),
                },
                '接管',
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-sm',
                  onClick: () => actions.openConfirmDispatch(t.key),
                },
                '单票派发',
              ),
        ),
      ),
    )
  }

  return h(
    Fragment,
    null,
    mapState.containers.length > 0
      ? h(
          'section',
          { className: 'fd-card', 'data-testid': 'map-v2-selector-bar' },
          h(
            'div',
            { className: 'fd-row-between' },
            h(
              'div',
              { className: 'fd-segbar fd-flex-1', role: 'group', 'aria-label': '容器归档视图切换' },
              h(
                'button',
                {
                  type: 'button',
                  className: `fd-seg ${mapState.archiveMode === 'active' ? 'is-active' : ''}`,
                  'data-testid': 'map-v2-tab-active',
                  onClick: () => actions.setMapArchiveMode('active'),
                },
                `进行中 (${activeContainers.length})`,
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `fd-seg ${mapState.archiveMode === 'archived' ? 'is-active' : ''}`,
                  'data-testid': 'map-v2-tab-archived',
                  onClick: () => actions.setMapArchiveMode('archived'),
                },
                `已归档 (${archivedContainers.length})`,
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-ghost fd-no-shrink',
                'data-testid': 'map-refresh-btn',
                disabled: mapState.loading || mapState.syncingLive,
                title: '重新拉取当前地图/规格的实时子票',
                onClick: () => actions.refreshMapDetail(),
              },
              h(Icon, { name: 'refresh', size: 'sm' }),
              mapState.loading || mapState.syncingLive ? ' 同步中' : ' 刷新',
            ),
          ),
          h(
            'select',
            {
              className: 'fd-select',
              'data-testid': 'map-v2-selector',
              'aria-label': '选择探索地图或规格容器',
              value: selectedContainer?.id || '',
              disabled: visibleContainers.length === 0,
              onChange: (ev: Event) => actions.selectMapContainer((ev.target as HTMLSelectElement).value),
            },
            visibleContainers.length === 0
              ? h(
                  'option',
                  { value: '' },
                  mapState.archiveMode === 'archived' ? '暂无已归档的地图/规格' : '暂无进行中的地图/规格',
                )
              : visibleContainers.map((c) => {
                  const tag = c.kind === 'spec' ? '规格' : '地图'
                  const ref = c.effortId ? `#${c.effortId}/${c.key}` : `#${c.key}`
                  return h('option', { key: c.id, value: c.id }, `[${tag}] ${ref} ${c.title}`)
                }),
          ),
        )
      : null,
    noContainerInCurrentTab
      ? h(
          'section',
          { className: 'fd-card', 'data-testid': 'map-empty-state' },
          h(
            'div',
            { className: 'fd-card-title' },
            mapState.archiveMode === 'active' ? '暂无进行中的地图 / 规格' : '暂无已归档的地图 / 规格',
          ),
          h(
            'div',
            { className: 'fd-card-sub' },
            mapState.archiveMode === 'active' && archivedContainers.length > 0
              ? `当前工作区的 ${archivedContainers.length} 个地图/规格均已归档，可切到「已归档」查看历史规划，或新建需求开启新地图。`
              : '可在上方切换视图或点击「新建需求」开始规划。',
          ),
          h(
            'div',
            { className: 'fd-wrap' },
            mapState.archiveMode === 'active' && archivedContainers.length > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'fd-btn is-sm',
                    'data-testid': 'map-view-archived-btn',
                    onClick: () => actions.setMapArchiveMode('archived'),
                  },
                  `查看已归档 (${archivedContainers.length})`,
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-primary',
                onClick: () => actions.openNewDemand(),
              },
              h(Icon, { name: 'plus', size: 'sm' }),
              ' 新建需求',
            ),
          ),
        )
      : [
          h(
            'section',
            { key: 'map-profile-header', className: 'fd-card', 'data-testid': 'map-profile-header' },
            h(
              'div',
              { className: 'fd-row-between' },
              h(
                'div',
                { className: 'fd-row' },
                h(
                  'span',
                  { className: `fd-pill is-${isSpec ? 'purple' : 'info'}` },
                  mapState.mapKey ? `${kindLabel} #${mapState.mapKey}` : 'Map 规划',
                ),
                isArchived ? h('span', { className: 'fd-pill is-muted' }, '已归档') : null,
                mapState.syncingLive ? h('span', { className: 'fd-muted' }, '同步实时子票…') : null,
              ),
              h(
                'span',
                { className: 'fd-pill is-info' },
                `${mapTickets.length} 张子票 · ${totalWaves} 波次`,
              ),
            ),
            h('div', { className: 'fd-card-title fd-ws-normal' }, mapState.mapTitle || '当前工作区规划地图'),
            mapTickets.length > 0
              ? h(
                  Fragment,
                  null,
                  h(
                    'div',
                    { className: 'fd-progress-track', title: `完成进度 ${doneCount}/${mapTickets.length} (${donePct}%)` },
                    h('div', { className: 'fd-progress-fill', style: { width: `${donePct}%` } }),
                  ),
                  h(
                    'div',
                    { className: 'fd-wrap', 'data-testid': 'map-status-filters' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-btn is-xs ${statusFilter === 'all' ? 'is-primary' : 'is-ghost'}`,
                        'data-testid': 'map-filter-all',
                        onClick: () => actions.setMapStatusFilter('all'),
                      },
                      `全部 (${mapTickets.length})`,
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-btn is-xs ${statusFilter === 'ready' ? 'is-primary' : 'is-ghost'}`,
                        'data-testid': 'map-filter-ready',
                        onClick: () => actions.setMapStatusFilter('ready'),
                      },
                      `可开始 (${readyCount})`,
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-btn is-xs ${statusFilter === 'blocked' ? 'is-primary' : 'is-ghost'}`,
                        'data-testid': 'map-filter-blocked',
                        onClick: () => actions.setMapStatusFilter('blocked'),
                      },
                      `已阻塞 (${blockedCount})`,
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-btn is-xs ${statusFilter === 'done' ? 'is-primary' : 'is-ghost'}`,
                        'data-testid': 'map-filter-done',
                        onClick: () => actions.setMapStatusFilter('done'),
                      },
                      `已完成 (${doneCount})`,
                    ),
                  ),
                )
              : null,
            smart && previewSource.length > 0
              ? h(
                  'div',
                  { className: 'fd-wrap' },
                  h('span', { className: 'fd-pill is-success' }, `0 路由 MCP · 省 ${preview.metrics.savedPct}% 领队 Token`),
                  preview.metrics.cooldownAvoidCount > 0
                    ? h('span', { className: 'fd-pill is-warning' }, `冷却避险 ${preview.metrics.cooldownAvoidCount}`)
                    : null,
                  preview.metrics.spilloverCount > 0
                    ? h('span', { className: 'fd-pill is-warning' }, `并发溢出 ${preview.metrics.spilloverCount}`)
                    : null,
                  preview.metrics.conflictEscalateCount > 0
                    ? h('span', { className: 'fd-pill is-purple' }, `写冲突升格 WT ${preview.metrics.conflictEscalateCount}`)
                    : null,
                )
              : (!smart ? h('div', { className: 'fd-card-sub' }, '智能路由已关闭：将以单 Agent 默认配置发起标准 Map 编排。') : null),
            h(
              'div',
              { className: 'fd-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-primary is-flex is-lg',
                  'data-testid': 'open-map-orch-btn',
                  disabled: mapTickets.length === 0,
                  onClick: () => actions.openMapOrchestration(),
                },
                h(Icon, { name: 'zap', size: 'sm' }),
                smart ? ' 一键自动分配编排预览' : ' 发起 Map 编排',
              ),
              mapState.mapKey
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-lg fd-no-shrink',
                      'data-testid': 'map-v2-open-archive-btn',
                      onClick: () => actions.openTicketDetail(mapState.mapKey, 'map-v2'),
                    },
                    '档案',
                  )
                : null,
              mapState.mapUrl
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-lg is-ghost fd-no-shrink',
                      'data-testid': 'map-v2-copy-url-btn',
                      title: mapState.mapUrl,
                      onClick: () => actions.copyText(mapState.mapUrl!, '地图链接'),
                    },
                    h(Icon, { name: 'externalLink', size: 'sm' }),
                  )
                : null,
            ),
          ),
          mapState.error
            ? h(
                'div',
                { key: 'map-error', className: 'fd-callout is-warning', 'data-testid': 'map-v2-error' },
                h(
                  'div',
                  { className: 'fd-row-between' },
                  h('span', null, `子票同步异常：${mapState.error}`),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-xs',
                      'data-testid': 'map-v2-retry-btn',
                      onClick: () => actions.refreshMapDetail(),
                    },
                    '重试',
                  ),
                ),
              )
            : null,
          mapState.loading && mapTickets.length === 0
            ? h(
                'div',
                { key: 'map-loading', className: 'fd-card', 'data-testid': 'map-loading-card' },
                h('div', { className: 'fd-card-title' }, '正在加载该容器的子票与依赖波次…'),
              )
            : (filteredTickets.length === 0
                ? h(
                    'div',
                    { key: 'map-empty', className: 'fd-card', 'data-testid': 'map-empty-state' },
                    h(
                      'div',
                      { className: 'fd-row-between' },
                      h(
                        'div',
                        { className: 'fd-card-title' },
                        mapTickets.length === 0 ? '该容器暂无关联子票' : '当前筛选条件下无匹配子票',
                      ),
                      mapState.containers.length === 0
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'fd-btn is-sm is-ghost',
                              'data-testid': 'map-refresh-btn',
                              disabled: mapState.loading || mapState.syncingLive,
                              onClick: () => actions.refreshMapDetail(),
                            },
                            h(Icon, { name: 'refresh', size: 'sm' }),
                            mapState.loading || mapState.syncingLive ? ' 同步中' : ' 刷新',
                          )
                        : null,
                    ),
                    h(
                      'div',
                      { className: 'fd-card-sub' },
                      mapTickets.length === 0
                        ? '可在上方下拉框切换其他地图/规格，或点击「刷新」从远端同步子票。'
                        : '可切回「全部」查看该容器的完整子票列表。',
                    ),
                  )
                : (waveNumbers.length > 1
                    ? waveNumbers.map((wn) => {
                        const waveItems = filteredTickets.filter((t) => (t.wave || 1) === wn)
                        return h(
                          'section',
                          { key: `wave-${wn}`, className: 'fd-wave-box', 'data-testid': `map-wave-group-${wn}` },
                          h(
                            'div',
                            { className: 'fd-row-between' },
                            h('span', { className: 'fd-card-title' }, `波次 W${wn}`),
                            h('span', { className: 'fd-muted' }, `${waveItems.length} 张子票`),
                          ),
                          ...waveItems.map(renderTicketCard),
                        )
                      })
                    : filteredTickets.map(renderTicketCard))),
        ],
  )
}
