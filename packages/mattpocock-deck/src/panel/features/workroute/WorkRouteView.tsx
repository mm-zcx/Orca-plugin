/**
 * src/panel/features/workroute/WorkRouteView.tsx —— 实时 WorkRoute 视图（Spec §6.3 / §6.4 / §7.5）
 *
 * 严格按 blocked > waiting > working > done > stale 优先级渲染：
 *   - 左侧 3px 状态色条 + 票号 / 标题 + 状态胶囊 + 失败子标（outcome === 'failure'）+ 存在性标签 + 会话标签
 *   - stale 条目默认折叠于「展开陈旧 (N)」按钮之后
 *   - liveStatusAvailable === false 时显示诚实降级横幅，绝不谎称无人运行
 *   - 严格遵循 Revision 1（无撞单徽章、无 agent.resume 恢复按钮）
 */
import * as React from 'react'

import type {
  TerminalPresence,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorkRouteState,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import { formatConcurrencyWarning, worktreeConcurrencyLevel } from '../../../shared/ticket-worktree.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { Callout } from '../../shared/Callout.js'
import { Icon } from '../../shared/icons.js'

export interface WorkRouteViewProps {
  readonly snapshot: WorkRouteSnapshotData | null
  readonly loading?: boolean
  /** 3-27c：读取失败串；有值且没有快照时页面内画 Callout + 重试，不画空态 */
  readonly loadError?: string | null
  readonly locale: LocaleCode
  /** 文案函数；测试直渲染组件时不传，退回内联中英文 */
  readonly tr?: TranslateFn
  /** 3-22h：空态主按钮「去派发」——接 Quick Dispatch（列表页新建需求卡）。 */
  readonly onGoDispatch?: () => void
  readonly ticketTitles?: Readonly<Record<string, string>>
  readonly busyTicketKey?: string | null
  readonly preemptedTicketKey?: string | null
  readonly failedResumeTicketKey?: string | null
  readonly failedResumeMessage?: string | null
  readonly concurrentWorktrees?: number
  readonly isGitProject?: boolean
  readonly onRefresh?: () => void
  readonly onFocusTerminal?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onOpenWorkspace?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onNewSession?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onRebuildWorktree?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onViewTicket?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onRelease?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onDismiss?: (ticket: WorkRouteSnapshotTicket) => void
  /** v0.3: Chat T3c inline reply, agent.resume & Orca PR Checks linkage */
  readonly onSendChat?: (ticket: WorkRouteSnapshotTicket, text: string, now: boolean) => Promise<boolean>
  readonly onResumeSession?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onOpenChecks?: (ticket: WorkRouteSnapshotTicket) => void
  /** v0.3: optional top sub-tab header slot (e.g., 工单会话 | 编排运行) */
  readonly headerSlot?: React.ReactNode
}

const STATE_RANK: Readonly<Record<WorkRouteState, number>> = {
  blocked: 5,
  waiting: 4,
  working: 3,
  done: 2,
  stale: 1,
}

function stateLabel(state: WorkRouteState, isZh: boolean): string {
  switch (state) {
    case 'blocked': return isZh ? '阻塞' : 'Blocked'
    case 'waiting': return isZh ? '待输入' : 'Waiting'
    case 'working': return isZh ? '运行中' : 'Working'
    case 'done': return isZh ? '已完成' : 'Done'
    case 'stale': return isZh ? '陈旧' : 'Stale'
  }
}

function stateToneClass(state: WorkRouteState): string {
  switch (state) {
    case 'blocked': return 'is-danger'
    case 'waiting': return 'is-warning'
    case 'working': return 'is-working'
    case 'done': return 'is-success'
    case 'stale': return 'is-muted'
  }
}

function presenceLabel(presence: TerminalPresence, isZh: boolean): string {
  switch (presence) {
    case 'live': return isZh ? '存活' : 'Live'
    case 'exited': return isZh ? '已退出' : 'Exited'
    case 'worktree-only': return isZh ? '仅 worktree' : 'Worktree only'
    case 'worktree-deleted': return isZh ? 'worktree 已删除' : 'Worktree deleted'
  }
}

function sortTicketsForView(tickets: readonly WorkRouteSnapshotTicket[]): WorkRouteSnapshotTicket[] {
  return tickets.slice().sort((a, b) => {
    const rank = STATE_RANK[b.state] - STATE_RANK[a.state]
    if (rank !== 0) return rank
    return b.lastActivityAt - a.lastActivityAt || (a.ticketKey < b.ticketKey ? -1 : a.ticketKey > b.ticketKey ? 1 : 0)
  })
}

export function WorkRouteView({
  snapshot,
  loading = false,
  loadError = null,
  locale,
  tr,
  onGoDispatch,
  ticketTitles,
  busyTicketKey = null,
  preemptedTicketKey = null,
  failedResumeTicketKey = null,
  failedResumeMessage = null,
  concurrentWorktrees,
  isGitProject = true,
  onRefresh,
  onFocusTerminal,
  onOpenWorkspace,
  onNewSession,
  onRebuildWorktree,
  onViewTicket,
  onRelease,
  onDismiss,
  onSendChat,
  onResumeSession,
  onOpenChecks,
  headerSlot,
}: WorkRouteViewProps) {
  const isZh = locale !== 'en'
  const t = React.useCallback(
    (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en),
    [isZh, tr],
  )
  const [staleExpanded, setStaleExpanded] = React.useState(false)
  const [replyTicketKey, setReplyTicketKey] = React.useState<string | null>(null)
  const [replyText, setReplyText] = React.useState('')
  const [sendingReply, setSendingReply] = React.useState(false)
  const effectiveConcurrent = typeof concurrentWorktrees === 'number'
    ? concurrentWorktrees
    : (snapshot?.concurrentWorktrees ?? 0)
  const concurrencyLevel = worktreeConcurrencyLevel(effectiveConcurrent)
  const concurrencyMessage = formatConcurrencyWarning(effectiveConcurrent, isZh ? 'zh' : 'en')

  const tickets = React.useMemo(
    () => (snapshot ? sortTicketsForView(snapshot.tickets) : []),
    [snapshot],
  )
  const activeTickets = React.useMemo(
    () => tickets.filter((t) => t.state !== 'stale'),
    [tickets],
  )
  const staleTickets = React.useMemo(
    () => tickets.filter((t) => t.state === 'stale'),
    [tickets],
  )

  const counts = snapshot?.counts ?? {
    blocked: 0,
    waiting: 0,
    working: 0,
    done: 0,
    stale: 0,
    activeSessions: 0,
    idleTerminals: 0,
  }

  const renderRow = (ticket: WorkRouteSnapshotTicket) => {
    const key = ticket.ticketKey
    const displayTitle = ticket.title || ticketTitles?.[key] || ''
    const isLive = ticket.presence === 'live'
    const canFocus = isLive && ticket.terminalIds.length > 0
    const isBusy = busyTicketKey === key
    const isPreempted = preemptedTicketKey === key
    const isResumeFailed = failedResumeTicketKey === key
    const canReplyChat = ticket.sessionKind === 'chat' && Boolean(ticket.chatRef) && Boolean(onSendChat)
    const sessionText = ticket.sessionLabels.length > 0 ? ticket.sessionLabels.join(' · ') : ''

    const handleRowFocus = () => {
      if (canFocus && !isBusy) onFocusTerminal?.(ticket)
    }

    return (
      <article
        key={key}
        className={`ms-wr-row${canFocus ? ' is-clickable' : ''}`}
        data-testid={`wr-row-${key}`}
        data-state={ticket.state}
        data-presence={ticket.presence}
        tabIndex={canFocus ? 0 : undefined}
        onClick={canFocus ? handleRowFocus : undefined}
        onKeyDown={canFocus
          ? (e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                handleRowFocus()
              }
            }
          : undefined}
      >
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            <span className="ms-wr-key ms-pixel-num" data-testid={`wr-key-${key}`}>#{key}</span>
            {displayTitle && <span className="ms-wr-title" title={displayTitle}>{displayTitle}</span>}
          </div>
          <div className="ms-wr-badges">
            {ticket.sessionKind === 'chat' && (
              <span className="ms-wr-pill is-working" data-testid={`wr-chat-badge-${key}`} title={ticket.chatTitle || 'Orca Chat'}>
                Chat
              </span>
            )}
            {ticket.linkedPR && (
              <span className="ms-wr-pill is-muted" data-testid={`wr-pr-badge-${key}`} title={ticket.linkedPR.url || ticket.linkedPR.label}>
                {ticket.linkedPR.label}
              </span>
            )}
            <span className={`ms-wr-pill ${stateToneClass(ticket.state)}`} data-testid={`wr-state-${key}`}>
              {stateLabel(ticket.state, isZh)}
            </span>
            {ticket.outcome === 'failure' && (
              <span className="ms-wr-pill is-danger" data-testid={`wr-failure-${key}`}>
                {isZh ? '失败' : 'Failed'}
              </span>
            )}
          </div>
        </div>

        <div className="ms-wr-meta">
          <span className="ms-wr-presence" data-testid={`wr-presence-${key}`}>
            {presenceLabel(ticket.presence, isZh)}
          </span>
          {sessionText && (
            <span className="ms-wr-sessions" data-testid={`wr-sessions-${key}`} title={sessionText}>
              {sessionText}
            </span>
          )}
        </div>

        {isPreempted && (
          <div className="ms-wr-preempted" role="status" data-testid={`wr-preempted-${key}`}>
            <span>{isZh ? '焦点被其他操作接管' : 'Focus was preempted by another action'}</span>
            <button
              type="button"
              className="ms-btn ms-wr-btn"
              data-testid={`wr-retry-focus-${key}`}
              disabled={isBusy}
              onClick={(e) => {
                e.stopPropagation()
                onFocusTerminal?.(ticket)
              }}
            >
              {isZh ? '重试聚焦' : 'Retry Focus'}
            </button>
          </div>
        )}

        {isResumeFailed && (
          <div className="ms-wr-preempted is-warning" role="alert" data-testid={`wr-resume-failed-${key}`}>
            <span>
              {failedResumeMessage || (isZh
                ? '原会话已不可恢复，请在同工作区新开会话或打开工作区。'
                : 'Original session can no longer be resumed. Start a new session or open the workspace.')}
            </span>
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`wr-resume-fallback-new-session-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onNewSession?.(ticket)
                }}
              >
                {isZh ? '在同工作区新开会话' : 'New Session Here'}
              </button>
              <button
                type="button"
                className="ms-btn ms-wr-btn"
                data-testid={`wr-resume-fallback-open-ws-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenWorkspace?.(ticket)
                }}
              >
                {isZh ? '打开工作区' : 'Open Workspace'}
              </button>
            </div>
          </div>
        )}

        <div className="ms-wr-actions">
          {ticket.presence === 'live' && (
            <>
              {canReplyChat && (
                <button
                  type="button"
                  className="ms-btn is-outline ms-wr-btn"
                  data-testid={`wr-chat-reply-toggle-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    setReplyTicketKey((cur) => (cur === key ? null : key))
                    setReplyText('')
                  }}
                >
                  {isZh ? '继续对话' : 'Reply Chat'}
                </button>
              )}
              {canFocus && (
                <button
                  type="button"
                  className="ms-btn is-outline ms-wr-btn"
                  data-testid={`wr-focus-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    onFocusTerminal?.(ticket)
                  }}
                >
                  {isZh ? '切到终端' : 'Focus Terminal'}
                </button>
              )}
              {ticket.workspaceIds.length > 0 && (
                <button
                  type="button"
                  className="ms-btn ms-wr-btn"
                  data-testid={`wr-open-ws-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenWorkspace?.(ticket)
                  }}
                >
                  {isZh ? '打开工作区' : 'Open Workspace'}
                </button>
              )}
              {ticket.linkedPR && onOpenChecks && (
                <button
                  type="button"
                  className="ms-btn ms-wr-btn"
                  data-testid={`wr-open-checks-${key}`}
                  disabled={isBusy}
                  title={isZh ? '切换 Orca 右侧栏 PR Checks 面板' : 'Toggle Orca PR Checks sidebar'}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenChecks(ticket)
                  }}
                >
                  {isZh ? 'PR Checks' : 'PR Checks'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                data-testid={`wr-view-ticket-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onViewTicket?.(ticket)
                }}
              >
                {isZh ? '查看工单' : 'View Ticket'}
              </button>
            </>
          )}

          {(ticket.presence === 'exited' || ticket.presence === 'worktree-only') && (
            <>
              {canReplyChat && (
                <button
                  type="button"
                  className="ms-btn is-outline ms-wr-btn"
                  data-testid={`wr-chat-reply-toggle-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    setReplyTicketKey((cur) => (cur === key ? null : key))
                    setReplyText('')
                  }}
                >
                  {isZh ? '继续对话' : 'Reply Chat'}
                </button>
              )}
              {ticket.resumable === true && onResumeSession && (
                <button
                  type="button"
                  className="ms-btn is-outline ms-wr-btn"
                  data-testid={`wr-resume-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    onResumeSession(ticket)
                  }}
                >
                  {isZh ? '恢复会话' : 'Resume Session'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`wr-open-ws-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenWorkspace?.(ticket)
                }}
              >
                {isZh ? '打开工作区' : 'Open Workspace'}
              </button>
              <button
                type="button"
                className="ms-btn ms-wr-btn"
                data-testid={`wr-new-session-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onNewSession?.(ticket)
                }}
              >
                {isZh ? '新开会话' : 'New Session'}
              </button>
              {ticket.linkedPR && onOpenChecks && (
                <button
                  type="button"
                  className="ms-btn ms-wr-btn"
                  data-testid={`wr-open-checks-${key}`}
                  disabled={isBusy}
                  title={isZh ? '切换 Orca 右侧栏 PR Checks 面板' : 'Toggle Orca PR Checks sidebar'}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenChecks(ticket)
                  }}
                >
                  {isZh ? 'PR Checks' : 'PR Checks'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                data-testid={`wr-view-ticket-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onViewTicket?.(ticket)
                }}
              >
                {isZh ? '查看工单' : 'View Ticket'}
              </button>
              {ticket.releasable === true && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-wr-btn"
                  data-testid={`wr-release-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    onRelease?.(ticket)
                  }}
                >
                  {isZh ? '释放误报' : 'Release'}
                </button>
              )}
              {ticket.state === 'stale' && (
                <button
                  type="button"
                  className="ms-btn is-outline ms-wr-btn"
                  data-testid={`wr-dismiss-${key}`}
                  disabled={isBusy}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDismiss?.(ticket)
                  }}
                >
                  {isZh ? '清理记录' : 'Dismiss'}
                </button>
              )}
            </>
          )}

          {ticket.presence === 'worktree-deleted' && (
            <>
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`wr-dismiss-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onDismiss?.(ticket)
                }}
              >
                {isZh ? '清理记录' : 'Dismiss'}
              </button>
              {onRebuildWorktree && (
                <button
                  type="button"
                  className="ms-btn ms-wr-btn"
                  data-testid={`wr-rebuild-worktree-${key}`}
                  disabled={isBusy || !isGitProject}
                  aria-disabled={isBusy || !isGitProject ? 'true' : undefined}
                  title={!isGitProject
                    ? (isZh ? '仅 Git 仓库支持 Ticket Worktree' : 'Ticket Worktree requires a Git repository')
                    : undefined}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!isGitProject) return
                    onRebuildWorktree(ticket)
                  }}
                >
                  {isZh ? '新建 Ticket Worktree' : 'New Ticket Worktree'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                data-testid={`wr-view-ticket-${key}`}
                disabled={isBusy}
                onClick={(e) => {
                  e.stopPropagation()
                  onViewTicket?.(ticket)
                }}
              >
                {isZh ? '查看工单' : 'View Ticket'}
              </button>
            </>
          )}
        </div>

        {replyTicketKey === key && ticket.chatRef && onSendChat && (
          <div className="ms-chat-reply-box" onClick={(e) => e.stopPropagation()} data-testid={`wr-chat-reply-box-${key}`}>
            <textarea
              className="orca-input ms-orch-textarea"
              rows={2}
              value={replyText}
              disabled={sendingReply}
              placeholder={isZh ? `向 Chat「${ticket.chatTitle || `#${key}`}」续写消息…` : `Send follow-up to chat…`}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                disabled={sendingReply || !replyText.trim()}
                onClick={async () => {
                  setSendingReply(true)
                  try {
                    const ok = await onSendChat(ticket, replyText.trim(), false)
                    if (ok) {
                      setReplyTicketKey(null)
                      setReplyText('')
                    }
                  } finally {
                    setSendingReply(false)
                  }
                }}
              >
                {ticket.state === 'working' ? (isZh ? '排队发送' : 'Queue') : (isZh ? '发送' : 'Send')}
              </button>
              {ticket.state === 'working' && (
                <button
                  type="button"
                  className="ms-btn ms-wr-btn"
                  disabled={sendingReply || !replyText.trim()}
                  onClick={async () => {
                    setSendingReply(true)
                    try {
                      const ok = await onSendChat(ticket, replyText.trim(), true)
                      if (ok) {
                        setReplyTicketKey(null)
                        setReplyText('')
                      }
                    } finally {
                      setSendingReply(false)
                    }
                  }}
                >
                  {isZh ? '立即插队' : 'Steer Now'}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                disabled={sendingReply}
                onClick={() => setReplyTicketKey(null)}
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }

  return (
    <section className="ms-wr-root" data-feature-tab="workroute" data-testid="workroute-root">
      {headerSlot}
      <div className="ms-wr-summary" data-testid="workroute-summary">
        <div className="ms-wr-counts">
          <span className="ms-wr-pill is-danger">{isZh ? '阻塞' : 'Blocked'} <strong className="ms-pixel-num">{counts.blocked}</strong></span>
          <span className="ms-wr-pill is-warning">{isZh ? '待输入' : 'Waiting'} <strong className="ms-pixel-num">{counts.waiting}</strong></span>
          <span className="ms-wr-pill is-working">{isZh ? '运行中' : 'Working'} <strong className="ms-pixel-num">{counts.working}</strong></span>
          <span className="ms-wr-pill is-success">{isZh ? '已完成' : 'Done'} <strong className="ms-pixel-num">{counts.done}</strong></span>
          <span className="ms-wr-pill is-muted">{isZh ? '陈旧' : 'Stale'} <strong className="ms-pixel-num">{counts.stale}</strong></span>
        </div>
        {onRefresh && (
          <button
            type="button"
            className="ms-btn is-icon ms-wr-btn"
            data-testid="workroute-refresh-btn"
            aria-label={t('wr.refresh', '刷新', 'Refresh')}
            title={t('wr.refresh', '刷新', 'Refresh')}
            aria-busy={loading}
            disabled={loading}
            onClick={onRefresh}
          >
            {loading ? <span className="ms-spinner" aria-hidden="true" /> : <Icon name="refresh-cw" size={16} />}
          </button>
        )}
      </div>

      {concurrencyMessage && (
        <div
          className="ms-wr-banner-host"
          data-concurrency-level={concurrencyLevel}
          data-concurrent-count={String(effectiveConcurrent)}
        >
          <Callout tone="warning" compact testId="workroute-concurrency-banner">
            {concurrencyMessage}
          </Callout>
        </div>
      )}

      {loadError && (
        <Callout
          tone="danger"
          title={t('wr.loadErrorTitle', '读取失败', 'Failed to load')}
          testId="workroute-error"
          action={{
            label: t('wr.retry', '重试', 'Retry'),
            onAction: () => onRefresh?.(),
            testId: 'workroute-retry-btn',
          }}
        >
          {loadError}
        </Callout>
      )}

      {snapshot && snapshot.liveStatusAvailable === false && (
        <div
          className="ms-wr-banner-host"
          title={isZh ? 'agents.list 未就绪或离线' : 'agents.list offline or failed'}
        >
          <Callout
            tone="warning"
            variant="bar"
            testId="workroute-live-unavailable"
            title={t('wr.liveUnavailableTitle', '实时会话状态暂不可用', 'Live session status unavailable')}
          >
            {t(
              'wr.liveUnavailableDesc',
              '当前仅展示账本与 Worktree 记录，不代表无人运行。',
              'Showing ledger and worktree records only; this does not mean nothing is running.',
            )}
          </Callout>
        </div>
      )}

      {!snapshot && loading ? (
        // 3-22j：三条骨架行（外形同 .ms-skeleton），不再显示虚线文字框；刷新钮内同步转圈
        <div
          className="ms-wr-list"
          role="status"
          aria-label={t('wr.loading', '正在读取 WorkRoute 实时状态…', 'Loading live WorkRoute status…')}
          data-testid="workroute-loading"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} className="ms-skeleton ms-wr-skeleton-row" aria-hidden="true">
              <span className="ms-skeleton-line is-w25" />
              <span className="ms-skeleton-line is-title is-w50" />
              <span className="ms-skeleton-line is-w75" />
            </div>
          ))}
        </div>
      ) : loadError && !snapshot ? null : tickets.length === 0 ? (
        // 3-22h：空态 = 14/600 标题 + 12 说明 + 主按钮「去派发」（接 Quick Dispatch）；文案不再出现 deck_issue_report
        <div className="ms-wr-empty" data-testid="workroute-empty">
          <strong className="ms-wr-empty-title">
            {t('wr.emptyTitle', '还没有在办的工单', 'No WorkRoute tickets yet')}
          </strong>
          <p className="ms-muted-text ms-wr-empty-text">
            {t(
              'wr.emptyDesc',
              '派发工单后，会话、Worktree 与检查状态会在这里实时显示。',
              'Dispatch a ticket and its session, worktree and checks appear here in real time.',
            )}
          </p>
          {onGoDispatch && (
            <div className="ms-action-row">
              <button
                type="button"
                className="ms-btn is-primary"
                data-testid="workroute-go-dispatch-btn"
                onClick={onGoDispatch}
              >
                {t('wr.goDispatch', '去派发', 'Go to Dispatch')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {activeTickets.length > 0 && (
            <div className="ms-wr-list" data-testid="workroute-list">
              {activeTickets.map(renderRow)}
            </div>
          )}

          {staleTickets.length > 0 && (
            <div className="ms-wr-stale-section" data-testid="workroute-stale-section">
              <button
                type="button"
                className="ms-btn ms-wr-btn ms-wr-stale-toggle"
                data-testid="workroute-stale-toggle"
                aria-expanded={staleExpanded}
                onClick={() => setStaleExpanded((prev) => !prev)}
              >
                <Icon name={staleExpanded ? 'chevron-down' : 'chevron-right'} size={16} />
                <span>
                  {staleExpanded
                    ? t('wr.staleHide', '收起陈旧', 'Hide stale')
                    : t('wr.staleShow', '展开陈旧', 'Show stale')}
                </span>
                <span className="ms-tab-count">{staleTickets.length}</span>
              </button>
              {staleExpanded && (
                <div className="ms-wr-list ms-wr-stale-list" data-testid="workroute-stale-list">
                  {staleTickets.map(renderRow)}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
