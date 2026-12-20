/**
 * src/panel/features/workroute/index.tsx —— 运行态 WorkRoute 统一单流容器（FS-14 / FS-19 / FS-22）
 *
 * 严格遵循规格：
 *   - 单流容器，无二级子页签与全局事件透传；
 *   - 直接消费 `store.view.workRoute`、`store.view.orchestration`、`store.view.workRouteFilter` 与 `store.view.workRouteFocusTicketKey`；
 *   - `workroute` 与 `orchestration` 独立报错互不遮蔽（W-27）；
 *   - WorkRoute 空态按看板存量分流：`boardOpenCount > 0` → 去看板派发（`setNewDemandOpen(false)`）；`=== 0` → 发起新需求（`setNewDemandOpen(true)`）。
 */

import * as React from 'react'

import type {
  OrchestrationRunSummary,
  OrchestrationSteerRequest,
  OrchestrationWorkerReadResult,
  WorkRouteSnapshotTicket,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore, type WorkRouteFilterId } from '../../state/store.js'
import { computeQuickCounts, projectBoardItems } from '../board/board-model.js'
import { normalizeTicketKey } from './unified-stream.js'
import { WORKER_READ_PAGE_SIZE, WorkRouteView } from './WorkRouteView.js'

export function WorkRouteFeature({
  store,
  rpc,
  locale,
  tr,
  activeCwd,
  flashToast,
  navigateTab,
  worktreeMeta,
  onTicketWorktree,
}: FeatureTabProps) {
  const isZh = locale !== 'en'
  const snapshot = useClientStore(store, (s) => s.view.workRoute)
  const orchSnapshot = useClientStore(store, (s) => s.view.orchestration)
  const workRouteFilter = useClientStore(store, (s) => s.view.workRouteFilter)
  const focusTicketKey = useClientStore(store, (s) => s.view.workRouteFocusTicketKey)
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))

  const [loading, setLoading] = React.useState(false)
  const [orchLoading, setOrchLoading] = React.useState(false)
  // W-27：workroute 与 orchestration 独立报错，互不遮蔽
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [orchLoadError, setOrchLoadError] = React.useState<string | null>(null)
  const [busyTicketKey, setBusyTicketKey] = React.useState<string | null>(null)
  const [busyActionId, setBusyActionId] = React.useState<string | null>(null)
  const [preemptedTicketKey, setPreemptedTicketKey] = React.useState<string | null>(null)
  const [failedResume, setFailedResume] = React.useState<{ readonly ticketKey: string; readonly message: string } | null>(null)

  const boardProjection = React.useMemo(() => projectBoardItems(bucket), [bucket])
  const boardOpenCount = React.useMemo(
    () => computeQuickCounts(boardProjection.items, 'open').open,
    [boardProjection.items],
  )
  const ticketTitles = React.useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of boardProjection.items) {
      if (item.title) {
        map[item.key] = item.title
        map[normalizeTicketKey(item.key)] = item.title
      }
    }
    return map
  }, [boardProjection.items])
  const ticketRemoteUrls = React.useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of boardProjection.items) {
      if (typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim())) {
        const clean = item.url.trim()
        map[item.key] = clean
        map[normalizeTicketKey(item.key)] = clean
      }
    }
    return map
  }, [boardProjection.items])

  const loadSnapshot = React.useCallback(async () => {
    if (!activeCwd) return
    setLoading(true)
    try {
      const next = await rpc.invoke('deck.workroute.snapshot', { cwd: activeCwd, reconcile: true })
      store.setWorkRoute(next)
      setLoadError(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setLoadError(msg)
      flashToast(isZh ? `读取运行态失败：${msg}` : `Failed to load WorkRoute: ${msg}`, 'danger')
    } finally {
      setLoading(false)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const loadOrchestration = React.useCallback(async () => {
    if (!activeCwd) return
    setOrchLoading(true)
    try {
      const next = await rpc.invoke('deck.orchestration.snapshot', { cwd: activeCwd })
      store.setOrchestration(next)
      setOrchLoadError(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setOrchLoadError(msg)
    } finally {
      setOrchLoading(false)
    }
  }, [activeCwd, rpc, store])

  React.useEffect(() => {
    setPreemptedTicketKey(null)
    setFailedResume(null)
    setLoadError(null)
    setOrchLoadError(null)
    void loadSnapshot()
    void loadOrchestration()
  }, [loadOrchestration, loadSnapshot])

  const handleFilterChange = React.useCallback((next: WorkRouteFilterId) => {
    store.setWorkRouteFilter(next)
    if (focusTicketKey) {
      store.setWorkRouteFocusTicketKey(null)
    }
  }, [focusTicketKey, store])

  const handleFocusTerminal = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    const terminalId = ticket.terminalIds[0]
    if (!terminalId) return
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.workroute.focus', {
        terminalId,
        ticketKey: ticket.ticketKey,
        ...(ticket.workspaceIds[0] ? { workspaceId: ticket.workspaceIds[0] } : {}),
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.status === 'focused') {
        setPreemptedTicketKey((cur) => (cur === ticket.ticketKey ? null : cur))
        flashToast(isZh ? `已切到 #${ticket.ticketKey} 终端` : `Focused #${ticket.ticketKey} terminal`)
      } else if (res.status === 'preempted') {
        setPreemptedTicketKey(ticket.ticketKey)
        flashToast(isZh ? '焦点被其他操作接管，可重试聚焦' : 'Focus preempted; you can retry', 'warning')
      } else if (res.status === 'exited') {
        setPreemptedTicketKey((cur) => (cur === ticket.ticketKey ? null : cur))
        flashToast(isZh ? `#${ticket.ticketKey} 终端已退出，可打开工作区或新开会话` : `#${ticket.ticketKey} terminal exited`, 'warning')
      } else if (res.status === 'unavailable') {
        flashToast(isZh ? '仅桌面端支持切焦' : 'Terminal focus is only available in desktop Orca', 'info')
      } else {
        flashToast(res.message || (isZh ? '切换终端失败' : 'Failed to focus terminal'), 'danger')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `切换终端失败：${msg}` : `Failed to focus terminal: ${msg}`, 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [flashToast, isZh, rpc, store])

  const handleOpenWorkspace = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.workroute.reopen', {
        action: 'openWorkspace',
        ticketKey: ticket.ticketKey,
        ...(ticket.workspaceIds[0] ? { workspaceId: ticket.workspaceIds[0] } : {}),
        cwd: activeCwd,
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.status === 'opened') {
        setFailedResume((cur) => (cur?.ticketKey === ticket.ticketKey ? null : cur))
        const chatHint = ticket.sessionKind === 'chat' && ticket.chatTitle
          ? (isZh ? `（Chat 页签：${ticket.chatTitle}）` : ` (Chat tab: ${ticket.chatTitle})`)
          : ''
        flashToast(
          isZh ? `已打开 #${ticket.ticketKey} 工作区${chatHint}` : `Opened workspace for #${ticket.ticketKey}${chatHint}`,
          ticket.sessionKind === 'chat' ? 'info' : 'success',
        )
      } else if (res.status === 'worktree-deleted') {
        flashToast(isZh ? `#${ticket.ticketKey} 工作树已删除` : `Worktree for #${ticket.ticketKey} was deleted`, 'warning')
      } else {
        flashToast(res.message || (isZh ? '打开工作区失败' : 'Failed to open workspace'), 'danger')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `打开工作区失败：${msg}` : `Failed to open workspace: ${msg}`, 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const handleNewSession = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const title = ticket.title || ticketTitles[ticket.ticketKey]
      const res = await rpc.invoke('deck.workroute.reopen', {
        action: 'newSession',
        ticketKey: ticket.ticketKey,
        ...(ticket.workspaceIds[0] ? { workspaceId: ticket.workspaceIds[0] } : {}),
        cwd: activeCwd,
        ...(title ? { title } : {}),
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.status === 'launched') {
        setFailedResume((cur) => (cur?.ticketKey === ticket.ticketKey ? null : cur))
        flashToast(isZh ? `已为 #${ticket.ticketKey} 新开智能体会话` : `Started new session for #${ticket.ticketKey}`)
      } else if (res.status === 'worktree-deleted') {
        flashToast(isZh ? `#${ticket.ticketKey} 工作树已删除` : `Worktree for #${ticket.ticketKey} was deleted`, 'warning')
      } else {
        flashToast(res.message || (isZh ? '新开会话失败' : 'Failed to launch new session'), 'danger')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `新开会话失败：${msg}` : `Failed to launch new session: ${msg}`, 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store, ticketTitles])

  const handleViewTicketKey = React.useCallback((rawKey: string) => {
    const normalized = normalizeTicketKey(rawKey)
    const matched = boardProjection.items.find(
      (item) => item.key === rawKey || item.id === rawKey || normalizeTicketKey(item.key) === normalized,
    )
    if (activeCwd) {
      store.updateWorkspaceDraft(activeCwd, { selectedTicketKey: matched ? matched.id : rawKey })
    }
    navigateTab('board')
  }, [activeCwd, boardProjection.items, navigateTab, store])

  const handleViewTicket = React.useCallback((ticket: WorkRouteSnapshotTicket) => {
    handleViewTicketKey(ticket.ticketKey)
  }, [handleViewTicketKey])

  const handleRelease = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.workroute.release', {
        ticketKey: ticket.ticketKey,
        cwd: activeCwd,
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.released) {
        flashToast(isZh ? `已释放 #${ticket.ticketKey} 误报记录` : `Released #${ticket.ticketKey}`)
      } else if (res.blocked === 'has-work') {
        flashToast(res.message || (isZh ? '该工单已有实际改动记录，不可释放' : 'Ticket has recorded work and cannot be released'), 'warning')
      } else {
        flashToast(res.message || (isZh ? '无可释放记录' : 'Nothing to release'), 'info')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `释放失败：${msg}` : `Release failed: ${msg}`, 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const handleDismiss = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.workroute.dismiss', {
        ticketKey: ticket.ticketKey,
        cwd: activeCwd,
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.dismissed) {
        flashToast(isZh ? `已清理 #${ticket.ticketKey} 记录` : `Dismissed #${ticket.ticketKey}`)
      } else {
        flashToast(res.message || (isZh ? '清理记录失败' : 'Dismiss failed'), 'danger')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `清理记录失败：${msg}` : `Dismiss failed: ${msg}`, 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const handleRebuildWorktree = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    const title = ticket.title || ticketTitles[ticket.ticketKey]
    const rawIssueUrl =
      (ticket.linkedIssue?.url && /^https?:\/\//i.test(ticket.linkedIssue.url.trim()) ? ticket.linkedIssue.url.trim() : '')
      || ticketRemoteUrls[ticket.ticketKey]
      || ticketRemoteUrls[normalizeTicketKey(ticket.ticketKey)]
      || ''
    const heading = title ? `#${ticket.ticketKey} (${title})` : `#${ticket.ticketKey}`
    const prompt = [
      `继续处理工单 ${heading}。`,
      '请先调用 `deck_issue_get` 查看该工单最新上下文，开始推进或变更进度时调用 `deck_issue_report` 更新 WorkRoute。',
    ].join('\n')
    setBusyTicketKey(ticket.ticketKey)
    try {
      if (onTicketWorktree) {
        await onTicketWorktree({
          ticketKey: ticket.ticketKey,
          ...(title ? { title } : {}),
          prompt,
          cwd: activeCwd,
          actionKey: `workroute:rebuild:${ticket.ticketKey}`,
          ...(rawIssueUrl ? { issueUrl: rawIssueUrl } : {}),
        })
      } else {
        await rpc.invoke('deck.worktree.create', {
          cwd: activeCwd,
          ticketKey: ticket.ticketKey,
          ...(title ? { title } : {}),
          prompt,
          ...(rawIssueUrl ? { issueUrl: rawIssueUrl } : {}),
        }, { timeoutMs: 120_000 })
      }
      await loadSnapshot()
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, loadSnapshot, onTicketWorktree, rpc, ticketRemoteUrls, ticketTitles])

  const handleSendChat = React.useCallback(async (ticket: WorkRouteSnapshotTicket, text: string, now: boolean): Promise<boolean> => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.chat.send', {
        ...(ticket.chatRef ? { chatRef: ticket.chatRef } : {}),
        ticketKey: ticket.ticketKey,
        cwd: activeCwd,
        text,
        now,
      })
      if (res.ok) {
        flashToast(isZh ? `已发送到 Chat：${res.chatTitle || `#${ticket.ticketKey}`}` : `Sent to chat: ${res.chatTitle || `#${ticket.ticketKey}`}`)
        void loadSnapshot()
        return true
      }
      flashToast(res.message || (isZh ? 'Chat 发送失败' : 'Failed to send chat message'), 'danger')
      return false
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, loadSnapshot, rpc])

  const handleResumeSession = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.workroute.resume', {
        ticketKey: ticket.ticketKey,
        cwd: activeCwd,
        ...(ticket.workspaceIds[0] ? { workspaceId: ticket.workspaceIds[0] } : {}),
      })
      if (res.snapshot) store.setWorkRoute(res.snapshot)
      if (res.ok) {
        setFailedResume((cur) => (cur?.ticketKey === ticket.ticketKey ? null : cur))
        flashToast(isZh ? `已恢复 #${ticket.ticketKey} 会话` : `Resumed session for #${ticket.ticketKey}`)
      } else {
        const fallbackMsg = res.message
          || (isZh
            ? '原会话已不可恢复，请在同工作区新开会话或打开工作区。'
            : 'Original session can no longer be resumed. Start a new session or open the workspace.')
        setFailedResume({ ticketKey: ticket.ticketKey, message: fallbackMsg })
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      setFailedResume({
        ticketKey: ticket.ticketKey,
        message: isZh
          ? `原会话已不可恢复：${raw}`
          : `Original session can no longer be resumed: ${raw}`,
      })
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const handleOpenChecks = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    setBusyTicketKey(ticket.ticketKey)
    try {
      const res = await rpc.invoke('deck.desktop.openChecks', {
        cwd: activeCwd,
        ...(ticket.workspaceIds[0] ? { workspaceId: ticket.workspaceIds[0] } : {}),
      })
      flashToast(
        res.message || (res.ok
          ? (isZh ? '已打开 Orca Checks 面板' : 'Opened Orca Checks')
          : (isZh ? '打开 Orca Checks 失败' : 'Failed to open Orca Checks')),
        res.ok ? 'success' : 'danger',
      )
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc])

  const handleOpenCoordinatorWorkspace = React.useCallback(async (
    workspaceId: string,
    run: OrchestrationRunSummary,
  ) => {
    setBusyActionId(run.runId)
    try {
      const res = await rpc.invoke('deck.worktree.open', { workspaceId })
      if (res.ok) {
        const hint = run.coordinatorTitle
          ? (isZh ? `（Chat 页签：${run.coordinatorTitle}）` : ` (Chat tab: ${run.coordinatorTitle})`)
          : ''
        flashToast(
          isZh ? `已打开领队工作区${hint}` : `Opened coordinator workspace${hint}`,
          'info',
        )
      } else {
        flashToast(res.message || (isZh ? '打开领队工作区失败' : 'Failed to open coordinator workspace'), 'danger')
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, isZh, rpc])

  const handleSteerOrchestration = React.useCallback(async (req: OrchestrationSteerRequest): Promise<boolean> => {
    setBusyActionId(req.gateId || req.dispatchId || req.runId)
    try {
      const res = await rpc.invoke('deck.orchestration.steer', req)
      if (res.ok) {
        flashToast(res.message || (isZh ? '已发送给编排领队 Chat' : 'Sent to coordinator chat'))
        void loadOrchestration()
        return true
      }
      flashToast(res.message || (isZh ? '发送失败' : 'Failed to send'), 'danger')
      return false
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, isZh, loadOrchestration, rpc])

  const handleWorkerRead = React.useCallback(async (
    dispatchId: string,
    opts?: { readonly limit?: number; readonly cursor?: string },
  ): Promise<OrchestrationWorkerReadResult | null> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRead', {
        dispatchId,
        limit: opts?.limit ?? WORKER_READ_PAGE_SIZE,
        ...(opts?.cursor ? { cursor: opts.cursor } : {}),
      })
      if (!res.ok) {
        flashToast(res.message || (isZh ? '读取 Worker 输出失败' : 'Failed to read worker output'), 'danger')
      }
      return res
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return null
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, isZh, rpc])

  const handleWorkerStop = React.useCallback(async (dispatchId: string): Promise<boolean> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerStop', { dispatchId })
      flashToast(
        res.message || (res.ok ? (isZh ? '已停机' : 'Stopped') : (isZh ? '停机失败' : 'Stop failed')),
        res.ok ? 'success' : 'danger',
      )
      void loadOrchestration()
      return res.ok
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, isZh, loadOrchestration, rpc])

  const handleWorkerRelease = React.useCallback(async (dispatchId: string): Promise<boolean> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRelease', { dispatchId })
      flashToast(
        res.message || (res.ok ? (isZh ? '已释放' : 'Released') : (isZh ? '释放失败' : 'Release failed')),
        res.ok ? 'success' : 'danger',
      )
      void loadOrchestration()
      return res.ok
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, isZh, loadOrchestration, rpc])

  const effectiveConcurrentWorktrees = Math.max(
    snapshot?.concurrentWorktrees ?? 0,
    worktreeMeta?.concurrentWorktrees ?? 0,
  )

  return (
    <WorkRouteView
      snapshot={snapshot}
      orchestration={orchSnapshot}
      loading={loading}
      orchLoading={orchLoading}
      loadError={loadError}
      orchLoadError={orchLoadError}
      locale={locale}
      tr={tr}
      filter={workRouteFilter}
      onFilterChange={handleFilterChange}
      focusTicketKey={focusTicketKey}
      boardOpenCount={boardOpenCount}
      ticketTitles={ticketTitles}
      busyTicketKey={busyTicketKey}
      busyActionId={busyActionId}
      preemptedTicketKey={preemptedTicketKey}
      failedResumeTicketKey={failedResume?.ticketKey ?? null}
      failedResumeMessage={failedResume?.message ?? null}
      concurrentWorktrees={effectiveConcurrentWorktrees}
      isGitProject={worktreeMeta ? worktreeMeta.isGitProject : true}
      onRefresh={() => {
        setFailedResume(null)
        void Promise.all([loadSnapshot(), loadOrchestration()])
      }}
      onRetryWorkRoute={() => void loadSnapshot()}
      onRetryOrchestration={() => void loadOrchestration()}
      onGoBoardDispatch={() => {
        store.setNewDemandOpen(false)
        navigateTab('board')
      }}
      onStartNewDemand={() => {
        store.setNewDemandOpen(true)
        navigateTab('board')
      }}
      onGoMap={() => navigateTab('map-v2')}
      onFocusTerminal={(ticket) => void handleFocusTerminal(ticket)}
      onOpenWorkspace={(ticket) => void handleOpenWorkspace(ticket)}
      onNewSession={(ticket) => void handleNewSession(ticket)}
      onRebuildWorktree={(ticket) => void handleRebuildWorktree(ticket)}
      onViewTicket={handleViewTicket}
      onViewTicketKey={handleViewTicketKey}
      onRelease={(ticket) => void handleRelease(ticket)}
      onDismiss={(ticket) => void handleDismiss(ticket)}
      onSendChat={handleSendChat}
      onResumeSession={(ticket) => void handleResumeSession(ticket)}
      onOpenChecks={(ticket) => void handleOpenChecks(ticket)}
      onOpenCoordinatorWorkspace={(wsId, run) => void handleOpenCoordinatorWorkspace(wsId, run)}
      onSteerOrchestration={handleSteerOrchestration}
      onWorkerRead={handleWorkerRead}
      onWorkerStop={handleWorkerStop}
      onWorkerRelease={handleWorkerRelease}
    />
  )
}

export default WorkRouteFeature
