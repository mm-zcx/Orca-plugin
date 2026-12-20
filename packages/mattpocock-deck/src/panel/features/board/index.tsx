/**
 * src/panel/features/board/index.tsx —— 原生模块化任务板页签入口
 *
 * 组装多维筛选、快照列表投影、单票详情评论与状态调整、全页新建工单向导、
 * 基于 YAML 真源的智能体动作送达以及全页标签配色子视图，并记忆列表滚动位置。
 */

import * as React from 'react'

import { normalizeTicketKey } from '../../../shared/workroute-urgency.js'
import { Callout } from '../../shared/Callout.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore, type WorkspaceDraftState } from '../../state/store.js'
import { BoardFilters } from './BoardFilters.js'
import { BoardList } from './BoardList.js'
import { CreateTicketForm } from './CreateTicketForm.js'
import { LabelColorsDrawer } from './LabelColorsDrawer.js'
import { NewDemandCards } from './NewDemandCards.js'
import { TicketDetail } from './TicketDetail.js'
import {
  computeQuickCounts,
  filterBoardItems,
  projectBoardItems,
  resolveSelectedItem,
  type BoardItem,
} from './board-model.js'

export function BoardFeature({
  store,
  api,
  rpc,
  host,
  sync,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  flashToast,
  deliverPrompt,
  navigateTab,
  liveTicketStates,
  liveTicketRuntimeMap,
  onTakeoverTicketRuntime,
  hasDispatchDraft,
  workspaceOverride,
  worktreeMeta,
  onTicketWorktree,
  agentCatalog,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const draft = useClientStore(store, (s) => store.getWorkspaceDraft(activeCwd))
  const newDemandOpen = useClientStore(store, (s) => s.view.newDemandOpen)
  const workRoute = useClientStore(store, (s) => s.view.workRoute)

  const rootRef = React.useRef<HTMLElement | null>(null)
  const savedScrollTopRef = React.useRef<number>(0)
  const prevOverlayOpenRef = React.useRef<boolean>(false)

  const [showCreate, setShowCreate] = React.useState(false)
  const [showLabelColors, setShowLabelColors] = React.useState(false)
  const [lastSelected, setLastSelected] = React.useState<{ readonly cwd: string; readonly key: string; readonly item: BoardItem } | null>(null)

  React.useEffect(() => {
    setShowCreate(false)
    setShowLabelColors(false)
    savedScrollTopRef.current = 0
  }, [activeCwd])

  React.useEffect(() => {
    if (newDemandOpen) {
      setShowCreate(false)
      setShowLabelColors(false)
    }
  }, [newDemandOpen])

  const projection = React.useMemo(() => projectBoardItems(bucket), [bucket])
  const counts = React.useMemo(
    () => computeQuickCounts(projection.items, draft.filterState),
    [projection.items, draft.filterState],
  )
  const filteredItems = React.useMemo(
    () => filterBoardItems(projection.items, draft),
    [projection.items, draft],
  )
  const resolvedSelectedItem = React.useMemo(
    () => resolveSelectedItem(projection.items, draft.selectedTicketKey),
    [projection.items, draft.selectedTicketKey],
  )

  React.useEffect(() => {
    if (!draft.selectedTicketKey) {
      setLastSelected(null)
      return
    }
    if (resolvedSelectedItem) {
      setLastSelected({ cwd: activeCwd, key: draft.selectedTicketKey, item: resolvedSelectedItem })
    }
  }, [activeCwd, draft.selectedTicketKey, resolvedSelectedItem])

  // 若用户在详情内关闭普通工单触发 applyWriteRev，open-only 快照会暂时移除该项；保留当前打开对象以便查看闭票状态或重开
  const selectedItem = resolvedSelectedItem ?? (
    lastSelected && lastSelected.cwd === activeCwd && lastSelected.key === draft.selectedTicketKey
      ? lastSelected.item
      : null
  )

  const subViewOpen = showCreate || showLabelColors
  const overlayOpen = subViewOpen || Boolean(selectedItem)

  const getMainScrollContainer = React.useCallback((): HTMLElement | null => {
    const root = rootRef.current
    if (!root || typeof root.closest !== 'function') return null
    return root.closest('.ms-main') as HTMLElement | null
  }, [])

  const captureListScroll = React.useCallback(() => {
    const mainEl = getMainScrollContainer()
    if (mainEl && typeof mainEl.scrollTop === 'number') {
      savedScrollTopRef.current = mainEl.scrollTop
    }
  }, [getMainScrollContainer])

  React.useEffect(() => {
    const mainEl = getMainScrollContainer()
    if (overlayOpen && !prevOverlayOpenRef.current) {
      if (mainEl) mainEl.scrollTop = 0
    } else if (!overlayOpen && prevOverlayOpenRef.current) {
      if (mainEl) mainEl.scrollTop = savedScrollTopRef.current
    }
    prevOverlayOpenRef.current = overlayOpen
  }, [getMainScrollContainer, overlayOpen])

  const updateDraft = React.useCallback(
    (patch: Partial<WorkspaceDraftState>) => {
      if (!activeCwd) return
      store.updateWorkspaceDraft(activeCwd, patch)
    },
    [activeCwd, store],
  )

  const handleSelectTicket = React.useCallback(
    (item: BoardItem) => {
      captureListScroll()
      const sameKeyCount = projection.items.filter((x) => x.key === item.key).length
      updateDraft({ selectedTicketKey: sameKeyCount > 1 ? item.id : item.key })
    },
    [captureListScroll, projection.items, updateDraft],
  )

  const handleClearFilters = React.useCallback(() => {
    updateDraft({
      quickFilter: 'all',
      filterState: 'open',
      filterLabels: [],
      searchQuery: '',
    })
  }, [updateDraft])

  const handleOpenMapV2 = React.useCallback(
    (item: BoardItem) => {
      const containerKey = item.id || (item.effortId ? `${item.effortId}:${item.key}` : item.key)
      if (activeCwd) {
        store.updateWorkspaceDraft(activeCwd, { selectedContainerKey: containerKey })
      }
      navigateTab('map-v2')
    },
    [activeCwd, navigateTab, store],
  )

  const handleOpenCreate = React.useCallback(() => {
    if (!overlayOpen) captureListScroll()
    store.setNewDemandOpen(false)
    setShowLabelColors(false)
    setShowCreate(true)
  }, [captureListScroll, overlayOpen, store])

  const handleOpenLabelColors = React.useCallback(() => {
    if (!overlayOpen) captureListScroll()
    setShowCreate(false)
    setShowLabelColors(true)
  }, [captureListScroll, overlayOpen])

  const selectedWorkRouteTicket = React.useMemo(() => {
    if (!selectedItem || !Array.isArray(workRoute?.tickets)) return null
    const targetNorm = normalizeTicketKey(selectedItem.key)
    if (!targetNorm) return null
    return workRoute.tickets.find((t) => normalizeTicketKey(t.ticketKey) === targetNorm) ?? null
  }, [selectedItem, workRoute])

  const handleOpenOrcaChecks = React.useCallback(async (workspaceId?: string) => {
    try {
      const res = await rpc.invoke('deck.desktop.openChecks', {
        cwd: activeCwd,
        ...(workspaceId ? { workspaceId } : {}),
      })
      const isZh = locale !== 'en'
      flashToast(
        res.message || (res.ok
          ? (isZh ? '已切换 Orca PR Checks 面板' : 'Toggled Orca PR Checks')
          : (isZh ? '打开 Orca Checks 失败' : 'Failed to open Orca Checks')),
        res.ok ? 'success' : 'danger',
      )
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    }
  }, [activeCwd, flashToast, locale, rpc])

  const hasSnapshot = Boolean(bucket && bucket.snapshot)
  const isLoading = bucket?.syncState === 'loading'

  const lookupSelectedKey = <T,>(map: ReadonlyMap<string, T> | undefined, key: string): T | null => {
    if (!map) return null
    const direct = map.get(key)
    if (direct !== undefined) return direct
    const norm = normalizeTicketKey(key)
    return norm ? (map.get(norm) ?? null) : null
  }

  return (
    <section
      ref={rootRef}
      className={`ms-board-root${overlayOpen ? ' is-subview-open' : ''}`}
      data-feature-tab="board"
    >
      {bucket?.lastError && (
        <Callout
          tone="danger"
          title={tr('list.loadErrorTitle')}
          className="ms-board-inline-alert"
          testId="board-inline-alert"
          action={{ label: tr('list.retry'), onAction: () => void sync.refreshCurrent(true), testId: 'board-retry-btn' }}
        >
          {bucket.lastError}
        </Callout>
      )}

      {selectedItem && (
        <TicketDetail
          item={selectedItem}
          activeCwd={activeCwd}
          api={api}
          sync={sync}
          host={host}
          locale={locale}
          tr={tr}
          renderPrompt={renderPrompt}
          commentDraft={draft.commentDraft}
          colorByLabelLower={projection.colorByLabelLower}
          onUpdateCommentDraft={(commentDraft) => updateDraft({ commentDraft })}
          onCloseDetail={() => updateDraft({ selectedTicketKey: null })}
          onDeliverPrompt={deliverPrompt}
          flashToast={flashToast}
          liveState={lookupSelectedKey(liveTicketStates, selectedItem.key)}
          runtimeInfo={lookupSelectedKey(liveTicketRuntimeMap, selectedItem.key)}
          onTakeoverRuntime={onTakeoverTicketRuntime}
          hasDispatchDraft={hasDispatchDraft}
          worktreeMeta={worktreeMeta}
          onTicketWorktree={onTicketWorktree}
          workspaceOverride={workspaceOverride}
          agentCatalog={agentCatalog}
          linkedPR={selectedWorkRouteTicket?.linkedPR ?? null}
          onOpenOrcaChecks={selectedWorkRouteTicket?.linkedPR
            ? () => handleOpenOrcaChecks(selectedWorkRouteTicket.workspaceIds[0])
            : undefined}
        />
      )}

      {!selectedItem && showCreate && (
        <CreateTicketForm
          activeCwd={activeCwd}
          api={api}
          sync={sync}
          locale={locale}
          tr={tr}
          availableLabels={projection.availableLabels}
          containers={projection.containers}
          onCancel={() => setShowCreate(false)}
          onCreated={() => setShowCreate(false)}
          flashToast={flashToast}
        />
      )}

      {!selectedItem && showLabelColors && (
        <LabelColorsDrawer
          activeCwd={activeCwd}
          api={api}
          store={store}
          tr={tr}
          onClose={() => setShowLabelColors(false)}
          flashToast={flashToast}
        />
      )}

      <div className="ms-board-list-stage" hidden={overlayOpen}>
        <BoardFilters
          locale={locale}
          tr={tr}
          backendId={bucket?.backendId ?? null}
          rev={bucket?.rev ?? 0}
          refreshing={isLoading}
          draft={draft}
          counts={counts}
          availableLabels={projection.availableLabels}
          colorByLabelLower={projection.colorByLabelLower}
          onUpdateDraft={updateDraft}
          onRefresh={() => void sync.refreshCurrent(true)}
          onOpenCreate={handleOpenCreate}
          onOpenLabelColors={handleOpenLabelColors}
          newDemandOpen={newDemandOpen}
          onToggleNewDemand={() => store.setNewDemandOpen(!newDemandOpen)}
        />

        {newDemandOpen && (
          <NewDemandCards
            locale={locale}
            activeCwd={activeCwd}
            renderPrompt={renderPrompt}
            onDeliverPrompt={deliverPrompt}
            onClose={() => store.setNewDemandOpen(false)}
            onOpenCreate={handleOpenCreate}
            worktreeMeta={worktreeMeta}
          />
        )}

        {draft.selectedTicketKey && !selectedItem && hasSnapshot && !isLoading && (
          <div className="ms-pixel-card ms-board-not-found">
            <span className="ms-muted-text ms-board-status-line">
              {locale === 'zh'
                ? `未在当前快照中找到工单 #${draft.selectedTicketKey}。`
                : `Ticket #${draft.selectedTicketKey} is not in the current snapshot.`}
            </span>
            <div>
              <button
                type="button"
                className="ms-btn"
                data-testid="detail-back-btn"
                onClick={() => updateDraft({ selectedTicketKey: null })}
              >
                ← {tr('list.back')}
              </button>
            </div>
          </div>
        )}

        <BoardList
          items={filteredItems}
          hasSnapshot={hasSnapshot}
          totalWorkspaceItems={projection.items.length}
          loading={isLoading}
          loadError={bucket?.lastError ?? null}
          locale={locale}
          tr={tr}
          renderPrompt={renderPrompt}
          activeCwd={activeCwd}
          onSelectTicket={handleSelectTicket}
          onDeliverPrompt={deliverPrompt}
          onOpenMapV2={handleOpenMapV2}
          onOpenCreate={handleOpenCreate}
          onStartNewDemand={() => store.setNewDemandOpen(true)}
          onClearFilters={handleClearFilters}
          liveTicketStates={liveTicketStates}
          liveTicketRuntimeMap={liveTicketRuntimeMap}
          onTakeoverTicketRuntime={onTakeoverTicketRuntime}
          hasDispatchDraft={hasDispatchDraft}
          workspaceOverride={workspaceOverride}
          worktreeMeta={worktreeMeta}
          onTicketWorktree={onTicketWorktree}
          agentCatalog={agentCatalog}
        />
      </div>
    </section>
  )
}

export default BoardFeature
