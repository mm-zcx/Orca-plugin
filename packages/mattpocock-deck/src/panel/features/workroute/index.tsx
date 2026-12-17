/**
 * src/panel/features/workroute/index.tsx —— WorkRoute 页签容器（对接 5 条 deck.workroute.* RPC 与实时推送）
 */
import * as React from 'react'

import type { WorkRouteSnapshotTicket } from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { projectBoardItems } from '../board/board-model.js'
import { WorkRouteView } from './WorkRouteView.js'

function normalizeKey(raw: string): string {
  const trimmed = raw.trim().replace(/^#/, '')
  return /^\d+$/.test(trimmed) ? String(Number(trimmed)) : trimmed.toLowerCase()
}

export function WorkRouteFeature({
  store,
  rpc,
  locale,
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
  const [busyTicketKey, setBusyTicketKey] = React.useState<string | null>(null)
  const [preemptedTicketKey, setPreemptedTicketKey] = React.useState<string | null>(null)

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

  const loadSnapshot = React.useCallback(async () => {
    if (!activeCwd) return
    setLoading(true)
    try {
      const next = await rpc.invoke('deck.workroute.snapshot', { cwd: activeCwd, reconcile: true })
      store.setWorkRoute(next)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `读取 WorkRoute 失败：${msg}` : `Failed to load WorkRoute: ${msg}`)
    } finally {
      setLoading(false)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  React.useEffect(() => {
    setPreemptedTicketKey(null)
    void loadSnapshot()
  }, [loadSnapshot])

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
        flashToast(isZh ? '焦点被其他操作接管，可重试聚焦' : 'Focus preempted; you can retry')
      } else if (res.status === 'exited') {
        setPreemptedTicketKey((cur) => (cur === ticket.ticketKey ? null : cur))
        flashToast(isZh ? `#${ticket.ticketKey} 终端已退出，可打开工作区或新开会话` : `#${ticket.ticketKey} terminal exited`)
      } else if (res.status === 'unavailable') {
        flashToast(isZh ? '仅桌面端支持切焦' : 'Terminal focus is only available in desktop Orca')
      } else {
        flashToast(res.message || (isZh ? '切换终端失败' : 'Failed to focus terminal'))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `切换终端失败：${msg}` : `Failed to focus terminal: ${msg}`)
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
        flashToast(isZh ? `已打开 #${ticket.ticketKey} 工作区` : `Opened workspace for #${ticket.ticketKey}`)
      } else if (res.status === 'worktree-deleted') {
        flashToast(isZh ? `#${ticket.ticketKey} 工作树已删除` : `Worktree for #${ticket.ticketKey} was deleted`)
      } else {
        flashToast(res.message || (isZh ? '打开工作区失败' : 'Failed to open workspace'))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `打开工作区失败：${msg}` : `Failed to open workspace: ${msg}`)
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
        flashToast(isZh ? `已为 #${ticket.ticketKey} 新开智能体会话` : `Started new session for #${ticket.ticketKey}`)
      } else if (res.status === 'worktree-deleted') {
        flashToast(isZh ? `#${ticket.ticketKey} 工作树已删除` : `Worktree for #${ticket.ticketKey} was deleted`)
      } else {
        flashToast(res.message || (isZh ? '新开会话失败' : 'Failed to launch new session'))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `新开会话失败：${msg}` : `Failed to launch new session: ${msg}`)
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
        flashToast(res.message || (isZh ? '该工单已有实际改动记录，不可释放' : 'Ticket has recorded work and cannot be released'))
      } else {
        flashToast(res.message || (isZh ? '无可释放记录' : 'Nothing to release'))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `释放失败：${msg}` : `Release failed: ${msg}`)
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
        flashToast(res.message || (isZh ? '清理记录失败' : 'Dismiss failed'))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(isZh ? `清理记录失败：${msg}` : `Dismiss failed: ${msg}`)
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, flashToast, isZh, rpc, store])

  const handleRebuildWorktree = React.useCallback(async (ticket: WorkRouteSnapshotTicket) => {
    const title = ticket.title || ticketTitles[ticket.ticketKey]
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
        })
      } else {
        await rpc.invoke('deck.worktree.create', {
          cwd: activeCwd,
          ticketKey: ticket.ticketKey,
          ...(title ? { title } : {}),
          prompt,
        }, { timeoutMs: 120_000 })
      }
      await loadSnapshot()
    } finally {
      setBusyTicketKey(null)
    }
  }, [activeCwd, loadSnapshot, onTicketWorktree, rpc, ticketTitles])

  const effectiveConcurrentWorktrees = Math.max(
    snapshot?.concurrentWorktrees ?? 0,
    worktreeMeta?.concurrentWorktrees ?? 0,
  )

  return (
    <WorkRouteView
      snapshot={snapshot}
      loading={loading}
      locale={locale}
      ticketTitles={ticketTitles}
      busyTicketKey={busyTicketKey}
      preemptedTicketKey={preemptedTicketKey}
      concurrentWorktrees={effectiveConcurrentWorktrees}
      isGitProject={worktreeMeta ? worktreeMeta.isGitProject : true}
      onRefresh={() => void loadSnapshot()}
      onFocusTerminal={(ticket) => void handleFocusTerminal(ticket)}
      onOpenWorkspace={(ticket) => void handleOpenWorkspace(ticket)}
      onNewSession={(ticket) => void handleNewSession(ticket)}
      onRebuildWorktree={(ticket) => void handleRebuildWorktree(ticket)}
      onViewTicket={handleViewTicket}
      onRelease={(ticket) => void handleRelease(ticket)}
      onDismiss={(ticket) => void handleDismiss(ticket)}
    />
  )
}

export default WorkRouteFeature
