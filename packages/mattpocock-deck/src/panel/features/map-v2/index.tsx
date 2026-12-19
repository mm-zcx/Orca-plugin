/**
 * src/panel/features/map-v2/index.tsx —— 原生探索地图卡片墙页签入口（FS-11 / FS-14 / FS-22）
 *
 * 组装：
 *   1. 容器选择器（MapContainerSelector）：随顶栏刷新引起的 `bucket.rev` 变化自动重拉 `live` 详情；
 *   2. 两阶段取数流水线：先 `mode: 'projection'` 立即可绘，再 `mode: 'live'` 补齐最新子票；
 *   3. 紧凑档案头（`MapProfileHeader` C5 ≤160px）、纯 CSS Grid 卡片墙（`TicketCardWall` 4 运行态轻接管）、
 *      全页替换式详情视图（`MapTicketDetailDrawer` 吸底 32px SplitDispatchButton + 全量 5 类元数据透传）
 *      及 `DetailShell` 编排子视图（`MapOrchestrationSheet`）。
 */

import * as React from 'react'

import type { OrchestrationTicketNode } from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { TicketsMapDetailData } from '../../../shared/api-contract/index.js'
import { normalizeTicketKey } from '../../../shared/workroute-urgency.js'
import { isStaleOrAbortedResult } from '../../rpc/DeckApiClient.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { remoteIssueUrlOf } from '../../shell/uri-utils.js'
import { canonicalizeWorkspaceCwd, useClientStore } from '../../state/store.js'
import { MapContainerSelector } from './MapContainerSelector.js'
import { MapOrchestrationSheet } from './MapOrchestrationSheet.js'
import { MapProfileHeader } from './MapProfileHeader.js'
import { MapTicketDetailDrawer, type DrawerBlockerRef } from './MapTicketDetailDrawer.js'
import { TicketCardWall } from './TicketCardWall.js'
import {
  buildColorMapForModel,
  buildContainerPromptPayload,
  buildMapDetailPageModel,
  buildTicketPromptPayload,
  cardRowKeyOfRow,
  extractContainersFromBucket,
  findContainerByDraftKey,
  isClosedContainerState,
  partitionContainersByArchiveState,
  readDraftContainerKey,
  resolveSelectedContainerId,
  rowUrlOf,
  scopeForContainer,
  type MapArchiveViewMode,
  type MapContainerOption,
  type MapFeedErrorInfo,
  type MapFeedLoadStatus,
} from './map-v2-controller.js'
import type { ContainerKind, MapTicketRow, TicketCardFacts } from './model/index.js'

interface MapDetailFetchState {
  readonly cwd: string
  readonly containerId: string
  readonly detailData: TicketsMapDetailData | null
  readonly loadStatus: MapFeedLoadStatus
  readonly liveSyncing: boolean
  readonly errorInfo: MapFeedErrorInfo | null
}

interface DrawerTarget {
  readonly cwd: string
  readonly ticketKey: string
  readonly fallbackTitle: string
  readonly fallbackUrl: string
  readonly promptText: string
  readonly actionId: string
  readonly actionLabel: string
  readonly actionDisabled: boolean
  readonly scope: { readonly effort?: string; readonly feature?: string }
  readonly containerKind: ContainerKind
  readonly isContainerSelf: boolean
  readonly initialBlockedBy: readonly DrawerBlockerRef[]
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 回落 execCommand 复制通道
  }
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
      document.body.removeChild(ta)
      return Boolean(ok)
    }
  } catch {
    return false
  }
  return false
}

function extractInitialBlockers(facts: TicketCardFacts, row: MapTicketRow | undefined): DrawerBlockerRef[] {
  const out: DrawerBlockerRef[] = []
  const seen = new Set<string>()
  if (facts.blockedBy && facts.blockedBy.no) {
    const key = String(facts.blockedBy.no).trim()
    if (key) {
      seen.add(key)
      out.push({ key, title: facts.blockedBy.title || '', state: 'open' })
    }
  }
  const rawBlocked = (row as (MapTicketRow & { blockedBy?: unknown }) | undefined)?.blockedBy
  if (Array.isArray(rawBlocked)) {
    for (const b of rawBlocked) {
      if (typeof b === 'string' || typeof b === 'number') {
        const key = String(b).trim()
        if (key && !seen.has(key)) {
          seen.add(key)
          out.push({ key, title: '', state: 'open' })
        }
      } else if (b && typeof b === 'object') {
        const rec = b as Record<string, unknown>
        const key = String(rec.key ?? rec.number ?? '').trim()
        if (key && !seen.has(key)) {
          seen.add(key)
          const title = typeof rec.title === 'string' ? rec.title.trim() : ''
          const stateRaw = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : 'open'
          out.push({ key, title, state: stateRaw === 'closed' || stateRaw === 'merged' ? 'closed' : 'open' })
        }
      }
    }
  }
  return out
}

function lookupKeyed<T>(map: ReadonlyMap<string, T> | undefined, rawKey: string): T | null {
  if (!map || !rawKey) return null
  const direct = map.get(rawKey)
  if (direct !== undefined) return direct
  const norm = normalizeTicketKey(rawKey)
  return norm ? (map.get(norm) ?? null) : null
}

export function MapV2Feature({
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
  const workRoute = useClientStore(store, (s) => s.view.workRoute)

  const rootRef = React.useRef<HTMLElement | null>(null)
  const savedScrollTopRef = React.useRef<number>(0)
  const prevOverlayOpenRef = React.useRef<boolean>(false)
  const prevBucketRevRef = React.useRef<{ readonly cwd: string; readonly rev: number } | null>(null)

  const containers = React.useMemo(() => extractContainersFromBucket(bucket), [bucket])
  const partitioned = React.useMemo(
    () => partitionContainersByArchiveState(containers),
    [containers],
  )
  const colorOf = React.useMemo(() => buildColorMapForModel(bucket), [bucket])

  const canonCwd = canonicalizeWorkspaceCwd(activeCwd) || activeCwd
  const [archiveModeByCwd, setArchiveModeByCwd] = React.useState<Record<string, MapArchiveViewMode>>({})
  const [selectedByCwdAndMode, setSelectedByCwdAndMode] = React.useState<Record<string, string>>({})
  const [refreshNonce, setRefreshNonce] = React.useState(0)
  const [drawerTarget, setDrawerTarget] = React.useState<DrawerTarget | null>(null)
  const [fetchState, setFetchState] = React.useState<MapDetailFetchState | null>(null)
  const [orchSheetOpen, setOrchSheetOpen] = React.useState(false)

  const loadSeqRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  const syncedClosedRef = React.useRef<Set<string>>(new Set())
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadSeqRef.current += 1
      api.abortDomain('map-v2-detail')
    }
  }, [api])

  // FS-14：删掉冗余页内刷新钮后，监听顶栏刷新带来的 `bucket.rev` 变化自动递增 refreshNonce 重拉 live 详情
  const bucketRev = bucket?.rev ?? 0
  React.useEffect(() => {
    if (!activeCwd || bucketRev <= 0) return
    const prev = prevBucketRevRef.current
    if (prev && prev.cwd === activeCwd && prev.rev !== bucketRev) {
      setRefreshNonce((n) => n + 1)
    }
    prevBucketRevRef.current = { cwd: activeCwd, rev: bucketRev }
  }, [activeCwd, bucketRev])

  const draftContainerKey = readDraftContainerKey(draft)
  const draftMatchedContainer = React.useMemo(
    () => findContainerByDraftKey(containers, draftContainerKey),
    [containers, draftContainerKey],
  )

  const archiveMode: MapArchiveViewMode = draftMatchedContainer
    ? (draftMatchedContainer.state === 'closed' ? 'archived' : 'active')
    : (archiveModeByCwd[canonCwd] ?? 'active')

  const visibleContainers = archiveMode === 'archived' ? partitioned.archived : partitioned.active
  const selectionScopeKey = `${canonCwd}:${archiveMode}`
  const localSelectedId = selectedByCwdAndMode[selectionScopeKey] ?? null

  const selectedContainerId = React.useMemo(() => {
    if (draftMatchedContainer && visibleContainers.some((c) => c.id === draftMatchedContainer.id)) {
      return draftMatchedContainer.id
    }
    return resolveSelectedContainerId(visibleContainers, localSelectedId, draftContainerKey)
  }, [draftContainerKey, draftMatchedContainer, localSelectedId, visibleContainers])

  const selectedContainer: MapContainerOption | null = React.useMemo(
    () => visibleContainers.find((c) => c.id === selectedContainerId) ?? null,
    [selectedContainerId, visibleContainers],
  )

  const activeDetail = drawerTarget && drawerTarget.cwd === activeCwd ? drawerTarget : null

  const getMainScrollContainer = React.useCallback((): HTMLElement | null => {
    const root = rootRef.current
    if (!root || typeof root.closest !== 'function') return null
    return root.closest('.ms-main') as HTMLElement | null
  }, [])

  const captureWallScroll = React.useCallback(() => {
    const mainEl = getMainScrollContainer()
    if (mainEl && typeof mainEl.scrollTop === 'number') {
      savedScrollTopRef.current = mainEl.scrollTop
    }
  }, [getMainScrollContainer])

  // 切仓或切换容器时关闭上一容器打开的详情视图与编排子视图
  React.useEffect(() => {
    setDrawerTarget(null)
    setOrchSheetOpen(false)
  }, [activeCwd, selectedContainerId])

  // 从任务板等外部入口通过 draft.selectedContainerKey 直跳时，自动切入对应归档/进行中视图并消费草稿键
  React.useEffect(() => {
    if (!activeCwd || !draftMatchedContainer) return
    const targetMode: MapArchiveViewMode = draftMatchedContainer.state === 'closed' ? 'archived' : 'active'
    const nextScopeKey = `${canonCwd}:${targetMode}`
    setArchiveModeByCwd((prev) => (prev[canonCwd] === targetMode ? prev : { ...prev, [canonCwd]: targetMode }))
    setSelectedByCwdAndMode((prev) => (
      prev[nextScopeKey] === draftMatchedContainer.id ? prev : { ...prev, [nextScopeKey]: draftMatchedContainer.id }
    ))
    if (typeof store.updateWorkspaceDraft === 'function' && readDraftContainerKey(store.getWorkspaceDraft(activeCwd))) {
      store.updateWorkspaceDraft(activeCwd, { selectedContainerKey: '' })
    }
  }, [activeCwd, canonCwd, draftMatchedContainer, store])

  const runTwoPhaseLoad = React.useCallback(async (
    targetCwd: string,
    container: MapContainerOption,
    skipProjection: boolean,
  ) => {
    const seq = ++loadSeqRef.current
    const epoch = api.getSwitchEpoch()
    const scope = scopeForContainer(container)

    const isStillCurrent = (): boolean => (
      mountedRef.current
      && loadSeqRef.current === seq
      && epoch === api.getSwitchEpoch()
    )

    setFetchState((prev) => {
      const sameTarget = prev && prev.cwd === targetCwd && prev.containerId === container.id
      return {
        cwd: targetCwd,
        containerId: container.id,
        detailData: sameTarget ? prev.detailData : null,
        loadStatus: sameTarget && prev.detailData ? 'ready' : 'loading',
        liveSyncing: true,
        errorInfo: null,
      }
    })

    let hasProjection = false

    if (!skipProjection) {
      const projRes = await api.call(
        'deck.tickets.mapDetail',
        { cwd: targetCwd, key: container.key, ...scope, mode: 'projection' },
        { epoch, workspaceScoped: true, domain: 'map-v2-detail', abortPreviousInDomain: true },
      )
      if (!isStillCurrent() || isStaleOrAbortedResult(projRes)) return

      if (projRes.ok) {
        hasProjection = true
        setFetchState({
          cwd: targetCwd,
          containerId: container.id,
          detailData: projRes.data,
          loadStatus: 'ready',
          liveSyncing: true,
          errorInfo: null,
        })
      }
    }

    const liveRes = await api.call(
      'deck.tickets.mapDetail',
      { cwd: targetCwd, key: container.key, ...scope, mode: 'live' },
      { epoch, workspaceScoped: true, domain: 'map-v2-detail', abortPreviousInDomain: true },
    )
    if (!isStillCurrent() || isStaleOrAbortedResult(liveRes)) return

    if (liveRes.ok) {
      setFetchState({
        cwd: targetCwd,
        containerId: container.id,
        detailData: liveRes.data,
        loadStatus: 'ready',
        liveSyncing: false,
        errorInfo: null,
      })
      const liveMapState = liveRes.data?.map?.state ?? liveRes.data?.map?.status
      const syncKey = `${targetCwd}:${container.id}`
      if (container.state === 'open' && isClosedContainerState(liveMapState)) {
        if (!syncedClosedRef.current.has(syncKey)) {
          syncedClosedRef.current.add(syncKey)
          void sync.applyWriteRev(targetCwd)
        }
      } else {
        syncedClosedRef.current.delete(syncKey)
      }
      return
    }

    setFetchState((prev) => {
      const sameTarget = prev && prev.cwd === targetCwd && prev.containerId === container.id
      const preservedData = sameTarget ? prev.detailData : null
      return {
        cwd: targetCwd,
        containerId: container.id,
        detailData: preservedData,
        loadStatus: hasProjection || preservedData ? 'ready' : 'error',
        liveSyncing: false,
        errorInfo: { code: liveRes.error.code, message: liveRes.error.message },
      }
    })
  }, [api, sync])

  React.useEffect(() => {
    if (!activeCwd || !selectedContainer) {
      loadSeqRef.current += 1
      setFetchState(null)
      return
    }
    const skipProjection = refreshNonce > 0
      && fetchState !== null
      && fetchState.cwd === activeCwd
      && fetchState.containerId === selectedContainer.id
      && fetchState.detailData !== null
    void runTwoPhaseLoad(activeCwd, selectedContainer, skipProjection)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在工作区、选中容器或刷新计数变更时发起请求
  }, [activeCwd, selectedContainer?.id, refreshNonce, runTwoPhaseLoad])

  const activeFetchState = (
    fetchState
    && selectedContainer
    && fetchState.cwd === activeCwd
    && fetchState.containerId === selectedContainer.id
  )
    ? fetchState
    : null

  const openTicketDrawer = React.useCallback((
    facts: TicketCardFacts,
    rowByKey: ReadonlyMap<string, MapTicketRow>,
    container: MapContainerOption,
  ) => {
    const row = rowByKey.get(facts.rowKey)
      ?? (facts.number !== null ? rowByKey.get(String(facts.number)) : undefined)
    const payload = buildTicketPromptPayload({
      facts,
      row,
      effortId: container.effortId,
      tr,
      renderPrompt,
    })
    const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
    if (!key) return
    captureWallScroll()
    setOrchSheetOpen(false)
    setDrawerTarget({
      cwd: activeCwd,
      ticketKey: key,
      fallbackTitle: facts.title || facts.noText,
      fallbackUrl: payload.url,
      promptText: payload.prompt,
      actionId: facts.action || 'execute',
      actionLabel: payload.actionLabel,
      actionDisabled: !facts.actionGate.clickable,
      scope: scopeForContainer(container),
      containerKind: container.kind,
      isContainerSelf: false,
      initialBlockedBy: extractInitialBlockers(facts, row),
    })
  }, [activeCwd, captureWallScroll, renderPrompt, tr])

  const adapted = React.useMemo(() => {
    if (!selectedContainer) return null
    return buildMapDetailPageModel({
      cwd: activeCwd,
      container: selectedContainer,
      detailData: activeFetchState?.detailData ?? null,
      loadStatus: activeFetchState?.loadStatus ?? 'loading',
      errorInfo: activeFetchState?.errorInfo ?? null,
      colorOf,
      tr,
      handlersFactory: (rows) => {
        const rowMap = new Map<string, MapTicketRow>()
        for (const r of rows) {
          const k = cardRowKeyOfRow(r)
          if (k && !rowMap.has(k)) rowMap.set(k, r)
          if (typeof r.number === 'number' && Number.isFinite(r.number)) {
            const nk = String(r.number)
            if (!rowMap.has(nk)) rowMap.set(nk, r)
          }
        }
        const findRow = (facts: TicketCardFacts): MapTicketRow | undefined => (
          rowMap.get(facts.rowKey)
          ?? (facts.number !== null ? rowMap.get(String(facts.number)) : undefined)
        )
        return {
          onMain: (facts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
            const remoteIssueUrl = remoteIssueUrlOf(p.url)
            void deliverPrompt(p.prompt, {
              mode: 'auto',
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
              ...(key ? { ticketKey: key } : {}),
              actionKey: `map:${key}:${facts.action}`,
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            })
          },
          onNew: (facts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
            const remoteIssueUrl = remoteIssueUrlOf(p.url)
            void deliverPrompt(p.prompt, {
              mode: 'new-session',
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
              ...(key ? { ticketKey: key } : {}),
              actionKey: `map:${key}:${facts.action}`,
              forceNewTerminal: true,
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            })
          },
          onConfirm: (facts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
            const remoteIssueUrl = remoteIssueUrlOf(p.url)
            void deliverPrompt(p.prompt, {
              mode: 'auto',
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
              ...(key ? { ticketKey: key } : {}),
              actionKey: `map:${key}:${facts.action}`,
              forceConfirm: true,
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            })
          },
          onDispatchWithAgent: (facts, chosenAgent) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
            const remoteIssueUrl = remoteIssueUrlOf(p.url)
            void deliverPrompt(p.prompt, {
              mode: 'new-session',
              strategy: 'new-terminal',
              agent: chosenAgent,
              label: p.shortLabel,
              title: p.semanticTitle,
              cwd: activeCwd,
              ...(key ? { ticketKey: key } : {}),
              actionKey: `map:${key}:${facts.action}`,
              forceNewTerminal: true,
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            })
          },
          onWorktree: (facts, wtOpts) => {
            const p = buildTicketPromptPayload({
              facts,
              row: findRow(facts),
              effortId: selectedContainer.effortId,
              tr,
              renderPrompt,
            })
            const key = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
            if (!key) return
            const remoteIssueUrl = remoteIssueUrlOf(p.url)
            if (onTicketWorktree) {
              void onTicketWorktree({
                ticketKey: key,
                title: facts.title || p.semanticTitle,
                prompt: p.prompt,
                cwd: activeCwd,
                actionKey: `map:${key}:${facts.action}`,
                ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                ...(wtOpts?.createCopy ? { createCopy: true } : {}),
              })
              return
            }
            void deliverPrompt(p.prompt, {
              strategy: 'ticket-worktree',
              mode: 'new-session',
              label: p.shortLabel,
              title: facts.title || p.semanticTitle,
              cwd: activeCwd,
              ticketKey: key,
              actionKey: `map:${key}:${facts.action}`,
              ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
              ...(wtOpts?.createCopy ? { createCopy: true } : {}),
            })
          },
          onCopy: (facts) => {
            const row = findRow(facts)
            const target = rowUrlOf(row) || `${facts.noText || `#${facts.rowKey}`}`
            void copyTextSafe(target).then((ok) => {
              flashToast(ok ? tr('toast.copied') : target, ok ? 'success' : 'warning')
            })
          },
          onOpen: (facts) => {
            const targetUrl = rowUrlOf(findRow(facts))
            if (!targetUrl) {
              flashToast(locale === 'zh' ? '该工单暂无来源路径' : 'No source path for this ticket', 'info')
              return
            }
            if (/^https?:\/\//i.test(targetUrl)) {
              host.openExternal(targetUrl)
            } else {
              host.openFile(targetUrl)
            }
          },
          onCard: (facts) => {
            openTicketDrawer(facts, rowMap, selectedContainer)
          },
        }
      },
    })
  }, [activeCwd, activeFetchState, colorOf, deliverPrompt, flashToast, host, locale, onTicketWorktree, openTicketDrawer, renderPrompt, selectedContainer, tr])

  const containerAction = React.useMemo(() => {
    if (!selectedContainer || !adapted) return null
    return buildContainerPromptPayload({
      container: selectedContainer,
      total: adapted.model.counts.total,
      closed: adapted.model.counts.closed,
      locale,
      renderPrompt,
    })
  }, [adapted, locale, renderPrompt, selectedContainer])

  const handleChangeArchiveMode = React.useCallback((nextMode: MapArchiveViewMode) => {
    setArchiveModeByCwd((prev) => ({ ...prev, [canonCwd]: nextMode }))
  }, [canonCwd])

  const handleSelectContainer = React.useCallback((nextId: string) => {
    if (!nextId) return
    setSelectedByCwdAndMode((prev) => ({ ...prev, [selectionScopeKey]: nextId }))
  }, [selectionScopeKey])

  const handleRetry = React.useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

  const handleTicketMutated = React.useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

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

  const isSnapshotLoading = bucket?.syncState === 'loading'
  const isSelectedArchived = Boolean(
    selectedContainer?.state === 'closed'
    || isClosedContainerState(activeFetchState?.detailData?.map?.state ?? activeFetchState?.detailData?.map?.status),
  )

  const openOrchNodes = React.useMemo<OrchestrationTicketNode[]>(() => {
    if (!orchSheetOpen || isSelectedArchived || !adapted) return []
    const rowByKey = new Map<string, MapTicketRow>()
    for (const row of adapted.model.feed.rows) {
      if (row.key !== null && row.key !== undefined) rowByKey.set(String(row.key), row)
      if (row.number !== null && row.number !== undefined) rowByKey.set(String(row.number), row)
    }
    const nodes: OrchestrationTicketNode[] = []
    for (const facts of adapted.model.board.open) {
      const key = String(facts.rowKey || (facts.number !== null ? facts.number : '')).trim()
      if (!key) continue
      const row = rowByKey.get(key)
        ?? (facts.number !== null ? rowByKey.get(String(facts.number)) : undefined)
      const deps: string[] = []
      if (Array.isArray(row?.blockedBy) && row.blockedBy.length > 0) {
        for (const dep of row.blockedBy) {
          const d = String(dep).replace(/^#/, '').trim()
          if (d && !deps.includes(d)) deps.push(d)
        }
      } else if (facts.blockedBy?.no) {
        const d = String(facts.blockedBy.no).replace(/^#/, '').trim()
        if (d) deps.push(d)
      }
      const rawUrl = row && typeof (row as { url?: unknown }).url === 'string'
        ? (row as { url: string }).url.trim()
        : ''
      nodes.push({
        ticketKey: key,
        title: facts.title || facts.noText || `#${key}`,
        ...(deps.length > 0 ? { deps } : {}),
        ...(rawUrl ? { url: rawUrl } : {}),
      })
    }
    return nodes
  }, [adapted, isSelectedArchived, orchSheetOpen])

  const activeOrchSheet = Boolean(
    !activeDetail && orchSheetOpen && !isSelectedArchived && selectedContainer && adapted && openOrchNodes.length > 0,
  )
  const overlayOpen = Boolean(activeDetail || activeOrchSheet)

  React.useEffect(() => {
    const mainEl = getMainScrollContainer()
    if (overlayOpen && !prevOverlayOpenRef.current) {
      if (mainEl) mainEl.scrollTop = 0
    } else if (!overlayOpen && prevOverlayOpenRef.current) {
      if (mainEl) mainEl.scrollTop = savedScrollTopRef.current
    }
    prevOverlayOpenRef.current = overlayOpen
  }, [getMainScrollContainer, overlayOpen])

  const detailWorkRouteTicket = React.useMemo(() => {
    if (!activeDetail || !Array.isArray(workRoute?.tickets)) return null
    const norm = normalizeTicketKey(activeDetail.ticketKey)
    if (!norm) return null
    return workRoute.tickets.find((t) => normalizeTicketKey(t.ticketKey) === norm) ?? null
  }, [activeDetail, workRoute])

  return (
    <section
      ref={rootRef}
      className={`ms-map-v2-root${overlayOpen ? ' is-detail-open' : ''}`}
      data-feature-tab="map-v2"
      data-testid="map-v2-root"
    >
      <div className="ms-map-wall-pane" hidden={overlayOpen}>
        <MapContainerSelector
          containers={visibleContainers}
          activeCount={partitioned.active.length}
          archivedCount={partitioned.archived.length}
          archiveMode={archiveMode}
          selectedId={selectedContainerId}
          locale={locale}
          tr={tr}
          onChangeArchiveMode={handleChangeArchiveMode}
          onSelectContainer={handleSelectContainer}
        />

        {!bucket || (!bucket.snapshot && isSnapshotLoading) ? (
          <div className="ms-map-skeleton" data-testid="map-v2-loading-snapshot" role="status" aria-label={tr('list.loading')}>
            <div className="ms-skeleton ms-map-skeleton-head" aria-hidden="true">
              <div className="ms-skeleton-row">
                <span className="ms-skeleton-line is-w25" />
                <span className="ms-skeleton-line is-w25" />
              </div>
              <span className="ms-skeleton-line is-title is-w50" />
              <span className="ms-skeleton-line is-w75" />
              <div className="ms-skeleton-row">
                <span className="ms-skeleton-line is-w25" />
                <span className="ms-skeleton-line is-w25" />
                <span className="ms-skeleton-line is-w25" />
              </div>
              <span className="ms-skeleton-line" />
            </div>
            <div className="ms-skeleton ms-map-skeleton-card" aria-hidden="true">
              <div className="ms-skeleton-row">
                <span className="ms-skeleton-line is-w25" />
                <span className="ms-skeleton-line is-w25" />
              </div>
              <span className="ms-skeleton-line is-title is-w75" />
              <span className="ms-skeleton-line is-w50" />
            </div>
            <div className="ms-skeleton ms-map-skeleton-card" aria-hidden="true">
              <div className="ms-skeleton-row">
                <span className="ms-skeleton-line is-w25" />
                <span className="ms-skeleton-line is-w25" />
              </div>
              <span className="ms-skeleton-line is-title is-w50" />
              <span className="ms-skeleton-line is-w75" />
            </div>
          </div>
        ) : containers.length === 0 ? (
          // FS-14：Map 无容器空态统一 —— 主「新建探索地图」（去 V2 且不硬编码他页按钮名）
          <div className="ms-empty-state ms-map-no-containers" data-testid="map-v2-empty-containers">
            <strong className="ms-map-empty-title">{tr('map.emptyTitle')}</strong>
            <p className="ms-muted-text ms-map-empty-text">{tr('map.emptyDesc')}</p>
            <div className="ms-map-empty-action">
              <button
                type="button"
                className="ms-btn is-primary"
                data-testid="map-v2-create-btn"
                onClick={() => {
                  store.setNewDemandOpen(true)
                  navigateTab('board')
                }}
              >
                {tr('map.emptyCreateExplore')}
              </button>
            </div>
          </div>
        ) : visibleContainers.length === 0 ? (
          archiveMode === 'active' ? (
            <div className="ms-empty-state ms-map-empty-active" data-testid="map-v2-empty-active">
              <strong className="ms-map-empty-title">{tr('map.emptyActiveTitle')}</strong>
              <p className="ms-muted-text ms-map-empty-text">
                {locale === 'zh'
                  ? '当前工作区暂无进行中的探索地图或规格容器。'
                  : 'No active exploration maps or spec containers in this workspace.'}
              </p>
              {partitioned.archived.length > 0 && (
                <div className="ms-map-empty-action">
                  <button
                    type="button"
                    className="ms-btn is-primary"
                    data-testid="map-v2-goto-archived-btn"
                    onClick={() => handleChangeArchiveMode('archived')}
                  >
                    {locale === 'zh'
                      ? `查看已完成归档 (${partitioned.archived.length})`
                      : `View Archived (${partitioned.archived.length})`}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="ms-empty-state ms-map-empty-archived" data-testid="map-v2-empty-archived">
              <strong className="ms-map-empty-title">{tr('map.emptyArchivedTitle')}</strong>
              <p className="ms-muted-text ms-map-empty-text">
                {locale === 'zh'
                  ? '当前工作区暂无已完成归档的探索地图或规格容器。'
                  : 'No archived exploration maps or spec containers in this workspace yet.'}
              </p>
              {partitioned.active.length > 0 && (
                <div className="ms-map-empty-action">
                  <button
                    type="button"
                    className="ms-btn"
                    data-testid="map-v2-goto-active-btn"
                    onClick={() => handleChangeArchiveMode('active')}
                  >
                    {locale === 'zh'
                      ? `返回进行中 (${partitioned.active.length})`
                      : `Back to In Progress (${partitioned.active.length})`}
                  </button>
                </div>
              )}
            </div>
          )
        ) : (
          selectedContainer && adapted && (
            <>
              <MapProfileHeader
                profile={adapted.model.profile}
                counts={adapted.model.counts}
                feed={adapted.model.feed}
                locale={locale}
                tr={tr}
                liveSyncing={Boolean(activeFetchState?.liveSyncing)}
                feedErrorMessage={activeFetchState?.errorInfo?.message || adapted.model.feed.failedMessage}
                feedPartial={adapted.partial}
                feedSource={adapted.feedSource}
                containerActionLabel={containerAction?.label || tr('card.execute')}
                hasSourceUrl={Boolean(selectedContainer.url)}
                archived={isSelectedArchived}
                onRetry={handleRetry}
                onOpenContainerArchive={() => {
                  captureWallScroll()
                  setOrchSheetOpen(false)
                  setDrawerTarget({
                    cwd: activeCwd,
                    ticketKey: selectedContainer.key,
                    fallbackTitle: selectedContainer.title,
                    fallbackUrl: selectedContainer.url,
                    promptText: isSelectedArchived ? '' : (containerAction?.prompt || ''),
                    actionId: containerAction?.id || 'map-execute',
                    actionLabel: containerAction?.label || tr('card.execute'),
                    actionDisabled: isSelectedArchived,
                    scope: scopeForContainer(selectedContainer),
                    containerKind: selectedContainer.kind,
                    isContainerSelf: true,
                    initialBlockedBy: [],
                  })
                }}
                onOpenContainerSource={() => {
                  if (!selectedContainer.url) return
                  if (/^https?:\/\//i.test(selectedContainer.url)) host.openExternal(selectedContainer.url)
                  else host.openFile(selectedContainer.url)
                }}
                onTriggerContainerAction={() => {
                  if (!containerAction) return
                  const remoteIssueUrl = remoteIssueUrlOf(selectedContainer.url)
                  void deliverPrompt(containerAction.prompt, {
                    mode: 'auto',
                    label: `[#${selectedContainer.key}] ${containerAction.label}`,
                    title: containerAction.title,
                    cwd: activeCwd,
                    ticketKey: selectedContainer.key,
                    actionKey: `map-container:${selectedContainer.key}:${containerAction.id}`,
                    ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                  })
                }}
                onOrchestrateMap={() => {
                  captureWallScroll()
                  setOrchSheetOpen(true)
                }}
              />

              <TicketCardWall
                model={adapted.model}
                locale={locale}
                tr={tr}
                liveTicketStates={liveTicketStates}
                liveTicketRuntimeMap={liveTicketRuntimeMap}
                onTakeoverTicketRuntime={onTakeoverTicketRuntime}
                hasDispatchDraft={hasDispatchDraft}
                worktreeMeta={worktreeMeta}
                workspaceOverride={workspaceOverride}
                agentCatalog={agentCatalog}
              />
            </>
          )
        )}
      </div>

      {activeOrchSheet && selectedContainer && adapted && (
        <MapOrchestrationSheet
          rpc={rpc}
          activeCwd={activeCwd}
          defaultObjective={adapted.model.profile.title || `#${selectedContainer.key}`}
          tickets={openOrchNodes}
          locale={locale}
          onClose={() => setOrchSheetOpen(false)}
          onLaunched={(msg) => {
            setOrchSheetOpen(false)
            flashToast(msg)
            navigateTab('workroute', { filter: 'orchestration' })
          }}
        />
      )}

      {activeDetail && (
        <MapTicketDetailDrawer
          activeCwd={activeCwd}
          ticketKey={activeDetail.ticketKey}
          fallbackTitle={activeDetail.fallbackTitle}
          fallbackUrl={activeDetail.fallbackUrl}
          scope={activeDetail.scope}
          containerKind={activeDetail.containerKind}
          isContainerSelf={activeDetail.isContainerSelf}
          archived={isSelectedArchived}
          colorOf={colorOf}
          initialBlockedBy={activeDetail.initialBlockedBy}
          api={api}
          sync={sync}
          host={host}
          locale={locale}
          tr={tr}
          promptText={activeDetail.promptText}
          actionId={activeDetail.actionId}
          actionLabel={activeDetail.actionLabel}
          actionDisabled={activeDetail.actionDisabled}
          onClose={() => setDrawerTarget(null)}
          onTicketMutated={handleTicketMutated}
          onDeliverPrompt={deliverPrompt}
          flashToast={flashToast}
          liveState={lookupKeyed(liveTicketStates, activeDetail.ticketKey)}
          runtimeInfo={lookupKeyed(liveTicketRuntimeMap, activeDetail.ticketKey)}
          onTakeoverRuntime={onTakeoverTicketRuntime}
          hasDispatchDraft={hasDispatchDraft}
          worktreeMeta={worktreeMeta}
          onTicketWorktree={onTicketWorktree}
          workspaceOverride={workspaceOverride}
          agentCatalog={agentCatalog}
          linkedPR={detailWorkRouteTicket?.linkedPR ?? null}
          onOpenOrcaChecks={detailWorkRouteTicket?.linkedPR
            ? () => handleOpenOrcaChecks(detailWorkRouteTicket.workspaceIds[0])
            : undefined}
        />
      )}
    </section>
  )
}

export default MapV2Feature
