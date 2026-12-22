/**
 * packages/flowdeck/src/panel/views/MapView.ts
 *
 * Primary Tab 2: Restored Map V2 narrow-sidebar & wide-pane Card-Wall view:
 *   - Container selector bar: `进行中 / 已归档` segmented switch + container dropdown + busy-aware refresh
 *   - Compact Profile Header: kind/key badge, completion progress bar, recessed status filter segbar,
 *     wrapping `.fd-pills` metrics row (never clipped), single solid primary orchestration CTA
 *     (disabled with explicit reason on archived or all-closed containers per B7)
 *   - Independent Card-Style Child-Ticket Wall (`.fd-card-grid`) directly on Tier 1 base:
 *     ZERO outer `.fd-wave-box` nesting frames and ZERO flat list rows; multiple waves separated
 *     only by lightweight `.fd-wave-heading` dividers.
 *   - Strictly separated loading skeleton (3 `.fd-skeleton-card`), error danger Callout, and empty state (`FD-SC6`).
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
  precomputeMapOrchestration,
  resolveSingleTicketDispatch,
  TRACK_META,
  type PanelTicket,
} from '../domain/routing-preview.ts'
import {
  getTicketRuntimeVisual,
  resolveTakeoverTarget,
} from '../domain/work-route-takeover.ts'
import { Icon } from '../components/Icons.ts'

type TicketStatusKind = 'done' | 'blocked' | 'ready'

interface AnomalyPill {
  readonly key: string
  readonly tone: 'danger' | 'warning'
  readonly text: string
  readonly title?: string
}

function renderSegCount(count: number): VNode {
  return h(
    'span',
    { className: 'fd-seg-count' },
    h('span', { className: 'fd-seg-paren' }, '('),
    String(count),
    h('span', { className: 'fd-seg-paren' }, ')'),
  )
}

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

function renderMapSkeletonCards(): VNode {
  return h(
    'div',
    { key: 'map-loading', className: 'fd-card-grid', 'aria-busy': 'true', 'data-testid': 'map-loading-card' },
    [0, 1, 2].map((idx) =>
      h(
        'div',
        { key: `map-skel-${idx}`, className: 'fd-skeleton-card' },
        h('span', { className: 'fd-skeleton-line', style: { width: '40%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '90%' } }),
        h('span', { className: 'fd-skeleton-line', style: { width: '62%' } }),
      ),
    ),
  )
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

  // B7: Orchestration preview strictly considers open tickets only (zero fallback to closed tickets)
  const openTickets = mapTickets.filter((t) => t.state !== 'closed')
  const preview = openTickets.length > 0
    ? precomputeMapOrchestration(ctx, openTickets, mapState.overrides)
    : null

  const statusFilter: MapTicketStatusFilter = mapState.statusFilter || 'all'
  const filteredTickets = mapTickets.filter((t) => {
    if (statusFilter === 'all') return true
    const st = statusByKey.get(t.key)
    return st?.kind === statusFilter
  })

  const waveNumbers = Array.from(new Set(filteredTickets.map((t) => t.wave || 1))).sort((a, b) => a - b)
  const totalWaves = Math.max(
    1,
    new Set(mapTickets.map((t) => t.wave || 1)).size || preview?.metrics.waveCount || 1,
  )
  const donePct = mapTickets.length > 0 ? Math.round((doneCount / mapTickets.length) * 100) : 0
  const isSpec = mapState.mapKind === 'spec'
  const isArchived = mapState.mapState === 'closed'
  const kindLabel = isSpec ? '规格' : 'Map'

  const canOrchestrate = !isArchived && openTickets.length > 0
  const orchDisabledReason = isArchived
    ? '当前容器已归档，无法发起新编排'
    : (mapTickets.length > 0 && openTickets.length === 0
        ? `当前容器全部 ${mapTickets.length} 张子票均已关闭，无可编排工单`
        : (mapTickets.length === 0 ? '暂无可编排子票' : null))

  const renderTicketCard = (t: PanelTicket): VNode => {
    const plan = resolveSingleTicketDispatch(ctx, t)
    const runtimeVisual = t.state === 'closed' ? null : getTicketRuntimeVisual(t.key, state.workroute)
    const takeover = t.state === 'closed' ? null : resolveTakeoverTarget(t.key, state.workroute)
    const stInfo = statusByKey.get(t.key) || { kind: 'ready' as const, openBlockers: [], allBlockers: [] }
    const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null
    const isBusy = Boolean(state.ui.dispatchBusyTickets[t.key])

    const subText = smart && trackMeta && plan.roleMatch
      ? `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}`
      : `默认 · ${plan.selectedAgent}`

    const statusBadge = runtimeVisual
      ? h(
          'span',
          { className: `fd-pill is-${runtimeVisual.tone}` },
          h('span', { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? ' is-pulse' : ''}` }),
          runtimeVisual.label,
        )
      : (stInfo.kind === 'done'
          ? h('span', { className: 'fd-pill is-muted' }, '已完成')
          : (stInfo.kind === 'blocked'
              ? h('span', { className: 'fd-pill is-warning' }, '已阻塞')
              : h('span', { className: 'fd-pill is-success' }, '可开始')))

    const anomalies: AnomalyPill[] = []
    if (smart && t.state !== 'closed') {
      if (plan.decision === 'degraded_all_cooled') {
        anomalies.push({ key: 'cooled', tone: 'danger', text: '全冷却拦截' })
      } else if (plan.hopIndex > 0) {
        anomalies.push({ key: 'hop', tone: 'warning', text: `切备${plan.hopIndex} · ${plan.selectedAgent}` })
      }
      if (plan.autoEscalateWT) {
        anomalies.push({
          key: 'wt',
          tone: 'warning',
          text: 'WT 避撞',
          title: `检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞`,
        })
      }
    }
    const shownAnomalies = anomalies.slice(0, 2)
    const overflowCount = anomalies.length - shownAnomalies.length

    return h(
      'article',
      { key: t.key, className: 'fd-card', 'data-testid': `map-ticket-${t.key}` },
      h(
        'div',
        { className: 'fd-card-head' },
        h('span', { className: 'fd-key' }, `#${t.key}`),
        h(
          'div',
          { className: 'fd-row fd-no-shrink' },
          statusBadge,
          h('span', { className: 'fd-pill is-muted' }, `W${t.wave || 1}`),
        ),
      ),
      h(
        'div',
        { className: 'fd-card-meta' },
        h('span', { className: `fd-status-dot is-${smart && trackMeta ? trackMeta.tone : 'info'}` }),
        h('span', { className: 'fd-card-meta-text', title: subText }, subText),
      ),
      shownAnomalies.length > 0 || stInfo.allBlockers.length > 0
        ? h(
            'div',
            { className: 'fd-pills' },
            ...shownAnomalies.map((a) =>
              h('span', { key: a.key, className: `fd-pill is-${a.tone}`, title: a.title }, a.text),
            ),
            overflowCount > 0 ? h('span', { className: 'fd-pill is-muted' }, `+${overflowCount}`) : null,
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
        'button',
        {
          type: 'button',
          className: 'fd-link-title is-card-title',
          title: t.title,
          'data-testid': `map-ticket-title-${t.key}`,
          onClick: () => actions.openTicketDetail(t.key, 'map-v2'),
        },
        t.title,
      ),
      h(
        'div',
        { className: 'fd-card-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-btn is-sm is-ghost',
            'data-testid': `map-ticket-detail-${t.key}`,
            onClick: () => actions.openTicketDetail(t.key, 'map-v2'),
          },
          '详情',
        ),
        takeover
          ? h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-flex',
                'data-testid': `map-takeover-${t.key}`,
                onClick: () => actions.takeOverTicket(t.key, 'map-v2'),
              },
              takeover.verb,
            )
          : h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-sm is-flex',
                disabled: isBusy,
                'data-testid': `map-dispatch-${t.key}`,
                onClick: () => actions.openConfirmDispatch(t.key),
              },
              isBusy ? '派发中…' : '单票派发',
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
                '进行中 ',
                renderSegCount(activeContainers.length),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `fd-seg ${mapState.archiveMode === 'archived' ? 'is-active' : ''}`,
                  'data-testid': 'map-v2-tab-archived',
                  onClick: () => actions.setMapArchiveMode('archived'),
                },
                '已归档 ',
                renderSegCount(archivedContainers.length),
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
          { className: 'fd-card fd-empty-state', 'data-testid': 'map-empty-state' },
          h(Icon, { name: 'layers' }),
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
            { className: 'fd-wrap fd-mt-4' },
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
                    { className: 'fd-segbar', role: 'group', 'aria-label': '子票状态筛选', 'data-testid': 'map-status-filters' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-seg ${statusFilter === 'all' ? 'is-active' : ''}`,
                        'data-testid': 'map-filter-all',
                        onClick: () => actions.setMapStatusFilter('all'),
                      },
                      '全部 ',
                      renderSegCount(mapTickets.length),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-seg ${statusFilter === 'ready' ? 'is-active' : ''}`,
                        'data-testid': 'map-filter-ready',
                        onClick: () => actions.setMapStatusFilter('ready'),
                      },
                      h('span', { className: 'fd-seg-full' }, '可开始'),
                      h('span', { className: 'fd-seg-short' }, '可开'),
                      ' ',
                      renderSegCount(readyCount),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-seg ${statusFilter === 'blocked' ? 'is-active' : ''}`,
                        'data-testid': 'map-filter-blocked',
                        onClick: () => actions.setMapStatusFilter('blocked'),
                      },
                      h('span', { className: 'fd-seg-full' }, '已阻塞'),
                      h('span', { className: 'fd-seg-short' }, '阻塞'),
                      ' ',
                      renderSegCount(blockedCount),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `fd-seg ${statusFilter === 'done' ? 'is-active' : ''}`,
                        'data-testid': 'map-filter-done',
                        onClick: () => actions.setMapStatusFilter('done'),
                      },
                      h('span', { className: 'fd-seg-full' }, '已完成'),
                      h('span', { className: 'fd-seg-short' }, '完成'),
                      ' ',
                      renderSegCount(doneCount),
                    ),
                  ),
                )
              : null,
            smart && preview
              ? h(
                  'div',
                  { className: 'fd-pills', 'data-testid': 'map-metrics-pills' },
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
                  className: 'fd-btn is-primary is-flex is-md',
                  'data-testid': 'open-map-orch-btn',
                  disabled: !canOrchestrate,
                  title: orchDisabledReason || undefined,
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
                      className: 'fd-btn is-md fd-no-shrink',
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
                      className: 'fd-btn is-md is-ghost fd-no-shrink',
                      'data-testid': 'map-v2-copy-url-btn',
                      title: mapState.mapUrl,
                      onClick: () => actions.copyText(mapState.mapUrl!, '地图链接'),
                    },
                    h(Icon, { name: 'externalLink', size: 'sm' }),
                  )
                : null,
            ),
            !canOrchestrate && orchDisabledReason
              ? h('div', { className: 'fd-muted', 'data-testid': 'map-orch-disabled-reason' }, orchDisabledReason)
              : null,
          ),
          mapState.error
            ? h(
                'div',
                { key: 'map-error', className: 'fd-callout is-danger', 'data-testid': 'map-v2-error' },
                h(
                  'div',
                  { className: 'fd-callout-head' },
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
            ? renderMapSkeletonCards()
            : (filteredTickets.length === 0
                ? (!mapState.error
                    ? h(
                        'section',
                        { key: 'map-empty', className: 'fd-card fd-empty-state', 'data-testid': 'map-empty-state' },
                        h(Icon, { name: 'layers' }),
                        h(
                          'div',
                          { className: 'fd-card-title' },
                          mapTickets.length === 0 ? '该容器暂无关联子票' : '当前筛选条件下无匹配子票',
                        ),
                        h(
                          'div',
                          { className: 'fd-card-sub' },
                          mapTickets.length === 0
                            ? '可在上方下拉框切换其他地图/规格，或点击「刷新」从远端同步子票。'
                            : '可切回「全部」查看该容器的完整子票列表。',
                        ),
                        mapTickets.length > 0 && statusFilter !== 'all'
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'fd-btn is-sm fd-mt-4',
                                onClick: () => actions.setMapStatusFilter('all'),
                              },
                              '查看全部子票',
                            )
                          : (mapState.containers.length === 0
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'fd-btn is-sm fd-mt-4',
                                    'data-testid': 'map-refresh-btn',
                                    disabled: mapState.loading || mapState.syncingLive,
                                    onClick: () => actions.refreshMapDetail(),
                                  },
                                  h(Icon, { name: 'refresh', size: 'sm' }),
                                  mapState.loading || mapState.syncingLive ? ' 同步中' : ' 刷新',
                                )
                              : null),
                      )
                    : null)
                : (waveNumbers.length > 1
                    ? waveNumbers.map((wn) => {
                        const waveItems = filteredTickets.filter((t) => (t.wave || 1) === wn)
                        return h(
                          'section',
                          { key: `wave-${wn}`, className: 'fd-wave-group', 'data-testid': `map-wave-group-${wn}` },
                          h(
                            'div',
                            { className: 'fd-wave-heading' },
                            h('span', null, `波次 W${wn}`),
                            h('span', null, `${waveItems.length} 张子票`),
                          ),
                          h(
                            'div',
                            { className: 'fd-card-grid', 'data-testid': `map-wave-grid-${wn}` },
                            ...waveItems.map(renderTicketCard),
                          ),
                        )
                      })
                    : h(
                        'div',
                        { key: 'map-grid', className: 'fd-card-grid', 'data-testid': 'map-card-grid' },
                        ...filteredTickets.map(renderTicketCard),
                      ))),
        ],
  )
}
