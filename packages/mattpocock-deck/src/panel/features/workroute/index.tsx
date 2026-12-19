/**
 * src/panel/features/workroute/index.tsx —— WorkRoute 页签容器（对接 5 条 deck.workroute.* RPC 与实时推送）
 */
import * as React from 'react'

import type {
  OrchestrationSnapshotData,
  WorkRouteSnapshotTicket,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { projectBoardItems } from '../board/board-model.js'
import { countActiveOrchestrationRuns, OrchestrationConsole } from './OrchestrationConsole.js'
import { WorkRouteView } from './WorkRouteView.js'

function normalizeKey(raw: string): string {
  const trimmed = raw.trim().replace(/^#/, '')
  return /^\d+$/.test(trimmed) ? String(Number(trimmed)) : trimmed.toLowerCase()
}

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
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))

  const [loading, setLoading] = React.useState(false)
  // 3-27c：读取失败串留在页面内（Callout + 重试），toast 只负责提醒
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [busyTicketKey, setBusyTicketKey] = React.useState<string | null>(null)
  const [preemptedTicketKey, setPreemptedTicketKey] = React.useState<string | null>(null)
  const [failedResume, setFailedResume] = React.useState<{ readonly ticketKey: string; readonly message: string } | null>(null)
  const [subTab, setSubTab] = React.useState<'tickets' | 'orchestration'>(() => {
    const g = globalThis as Record<string, unknown>
    if (g.__msDeckPendingWorkRouteSubTab === 'orchestration') {
      delete g.__msDeckPendingWorkRouteSubTab
      return 'orchestration'
    }
    return 'tickets'
  })
  const [orchSnapshot, setOrchSnapshot] = React.useState<OrchestrationSnapshotData | null>(null)
  const [orchLoading, setOrchLoading] = React.useState(false)

  const boardProjection = React.useMemo(() => projectBoardItems(bucket), [bucket])
  const ticketTitles = React.useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of boardProjection.items) {
      if (item.title) {
        map[item.key] = item.title
        map[normalizeKey(item.key)] = item.title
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
        map[normalizeKey(item.key)] = clean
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
      flashToast(isZh ? `读取 WorkRoute 失败：${msg}` : `Failed to load WorkRoute: ${msg}`, 'danger')
    } finally {
      setLoading(false)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const loadOrchestration = React.useCallback(async () => {
    setOrchLoading(true)
    try {
      const next = await rpc.invoke('deck.orchestration.snapshot', { ...(activeCwd ? { cwd: activeCwd } : {}) })
      setOrchSnapshot(next)
    } catch {
      // keep previous snapshot on transient error
    } finally {
      setOrchLoading(false)
    }
  }, [activeCwd, rpc])

  React.useEffect(() => {
    setPreemptedTicketKey(null)
    setFailedResume(null)
    void loadSnapshot()
    void loadOrchestration()
  }, [loadOrchestration, loadSnapshot])

  // O4 协作钩子：接收 Map V2 等入口发起编排后切到「编排运行」子页签的事件。
  React.useEffect(() => {
    const onOpenOrchestration = () => {
      const g = globalThis as Record<string, unknown>
      if (g.__msDeckPendingWorkRouteSubTab === 'orchestration') {
        delete g.__msDeckPendingWorkRouteSubTab
      }
      setSubTab('orchestration')
      void loadOrchestration()
    }
    globalThis.addEventListener?.('ms-deck:open-orchestration', onOpenOrchestration)
    return () => {
      globalThis.removeEventListener?.('ms-deck:open-orchestration', onOpenOrchestration)
    }
  }, [loadOrchestration])

  React.useEffect(() => {
    const timer = globalThis.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (subTab === 'orchestration') void loadOrchestration()
    }, 6_000)
    return () => globalThis.clearInterval(timer)
  }, [loadOrchestration, subTab])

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
        flashToast(isZh ? `已打开 #${ticket.ticketKey} 工作区${chatHint}` : `Opened workspace for #${ticket.ticketKey}${chatHint}`)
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

  const handleViewTicket = React.useCallback((ticket: WorkRouteSnapshotTicket) => {
    const normalized = normalizeKey(ticket.ticketKey)
    const matched = boardProjection.items.find(
      (item) => item.key === ticket.ticketKey || item.id === ticket.ticketKey || normalizeKey(item.key) === normalized,
    )
    if (activeCwd) {
      store.updateWorkspaceDraft(activeCwd, { selectedTicketKey: matched ? matched.id : ticket.ticketKey })
    }
    navigateTab('board')
  }, [activeCwd, boardProjection.items, navigateTab, store])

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
      || ticketRemoteUrls[normalizeKey(ticket.ticketKey)]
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
        // R3: 恢复失败（session_not_found / unavailable / failed）时在行内展示明确警告与一键回落操作，不弹绿边短命 Toast。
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
      flashToast(res.message || (res.ok ? (isZh ? '已切换 Orca PR Checks 面板' : 'Toggled Orca PR Checks') : (isZh ? '打开 PR Checks 失败' : 'Failed to open PR Checks')), res.ok ? 'success' : 'danger')
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc])

  const effectiveConcurrentWorktrees = Math.max(
    snapshot?.concurrentWorktrees ?? 0,
    worktreeMeta?.concurrentWorktrees ?? 0,
  )

  const orchRunsCount = countActiveOrchestrationRuns(orchSnapshot)
  const orchAlertCount = (orchSnapshot?.totalPendingGates ?? 0) + (orchSnapshot?.totalActiveWorkers ?? 0)

  const subTabsBar = (
    // 3-22a：子页签改分段控件（2-11c 的 .ms-segmented-group / .ms-seg-btn），激活项是灰底里的白块；
    // 计数走 .ms-tab-count（16 px 中性徽章，WorkRoute 页签是 C2 之后唯一保留计数的例外），不再带括号
    <div className="ms-wr-subtabs ms-segmented-group" role="tablist" aria-label={isZh ? 'WorkRoute 分区' : 'WorkRoute sections'} data-testid="workroute-subtabs">
      <button
        type="button"
        role="tab"
        aria-selected={subTab === 'tickets'}
        className={`ms-seg-btn${subTab === 'tickets' ? ' is-active' : ''}`}
        data-testid="workroute-tab-tickets"
        onClick={() => setSubTab('tickets')}
      >
        {isZh ? '工单会话' : 'Tickets'}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={subTab === 'orchestration'}
        className={`ms-seg-btn${subTab === 'orchestration' ? ' is-active' : ''}`}
        data-testid="workroute-tab-orchestration"
        onClick={() => {
          setSubTab('orchestration')
          void loadOrchestration()
        }}
      >
        {isZh ? '编排运行' : 'Orchestration'}
        {orchRunsCount > 0 && <span className="ms-tab-count">{orchRunsCount}</span>}
        {orchAlertCount > 0 && <span className="ms-wr-dot" aria-hidden="true" />}
      </button>
    </div>
  )

  if (subTab === 'orchestration') {
    return (
      <section className="ms-wr-root" data-feature-tab="workroute" data-testid="workroute-root">
        {subTabsBar}
        <OrchestrationConsole
          rpc={rpc}
          snapshot={orchSnapshot}
          loading={orchLoading}
          locale={locale}
          onRefresh={() => void loadOrchestration()}
          flashToast={flashToast}
          onGoMap={() => navigateTab('map-v2')}
          tr={tr}
        />
      </section>
    )
  }

  return (
    <WorkRouteView
      snapshot={snapshot}
      loading={loading}
      loadError={loadError}
      locale={locale}
      tr={tr}
      ticketTitles={ticketTitles}
      busyTicketKey={busyTicketKey}
      preemptedTicketKey={preemptedTicketKey}
      failedResumeTicketKey={failedResume?.ticketKey ?? null}
      failedResumeMessage={failedResume?.message ?? null}
      concurrentWorktrees={effectiveConcurrentWorktrees}
      isGitProject={worktreeMeta ? worktreeMeta.isGitProject : true}
      headerSlot={subTabsBar}
      onRefresh={() => {
        setFailedResume(null)
        void loadSnapshot()
        void loadOrchestration()
      }}
      onGoDispatch={() => {
        // 3-22h：「去派发」接现有的 Quick Dispatch 入口 —— 列表页的「新建需求」卡（每张卡的 ▾ 即 Quick Dispatch）
        store.setNewDemandOpen(true)
        navigateTab('board')
      }}
      onFocusTerminal={(ticket) => void handleFocusTerminal(ticket)}
      onOpenWorkspace={(ticket) => void handleOpenWorkspace(ticket)}
      onNewSession={(ticket) => void handleNewSession(ticket)}
      onRebuildWorktree={(ticket) => void handleRebuildWorktree(ticket)}
      onViewTicket={handleViewTicket}
      onRelease={(ticket) => void handleRelease(ticket)}
      onDismiss={(ticket) => void handleDismiss(ticket)}
      onSendChat={handleSendChat}
      onResumeSession={(ticket) => void handleResumeSession(ticket)}
      onOpenChecks={(ticket) => void handleOpenChecks(ticket)}
    />
  )
}

export default WorkRouteFeature
