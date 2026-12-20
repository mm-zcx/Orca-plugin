/**
 * src/panel/features/workroute/WorkRouteView.tsx —— 运行态 WorkRoute 统一单流视图（FS-14 / FS-19 / FS-22）
 *
 * 严格遵循规格：
 *   - 28px 单行工具条 `.ms-wr-toolbar`（左分段 `全部 | 需处理 [N] | 编排` + 右 28×28 并行刷新钮），彻底移除 C6 计数卡与二级子页签；
 *   - 4 档紧急度统一单流（Tier 1 待裁决 Gate → Tier 2 blocked/failed/waiting → Tier 3 working/Run 摘要/Worker → Tier 4 done/历史与陈旧）；
 *   - 同票单票 + 编排 Worker 归并为单张卡片（高危并集 + 合并动作）；
 *   - 3 行紧凑卡（常规高 ≤80px、零 3px 色条、零行内黑实心主钮、Gate `···` `margin-left: auto` 右缘齐线）；
 *   - 全局互斥手风琴（`chat-reply`/`gate-steer`/`worker-guide`/`worker-read`/`confirm-stop` 同一时刻最多展开 1 处）；
 *   - `worker-read` 严禁内部滚动盒，默认展示最近 8 条 +「加载更早（+8）」分页；停机确认用 `Callout danger`（`role="alertdialog"`）；
 *   - 智能空态分流（`boardOpenCount > 0` → 去看板派发 / `=== 0` → 发起新需求；编排空态去 `V2` 改「去地图编排」）；
 *   - W-27 独立报错互不遮蔽，`orchestration.available === false` 仅在「编排」段或存在编排意图时轻提示（全中文、零内部 API 名）。
 */

import * as React from 'react'

import type {
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationSteerRequest,
  OrchestrationWorkerReadResult,
  OrchestrationWorkerSummary,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorkRouteState,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import { formatConcurrencyWarning, worktreeConcurrencyLevel } from '../../../shared/ticket-worktree.js'
import { Callout } from '../../shared/Callout.js'
import { CardMoreMenu, type CardMoreMenuItem } from '../../shared/CardMoreMenu.js'
import { Icon } from '../../shared/icons.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { WorkRouteFilterId } from '../../state/store.js'
import {
  buildUnifiedWorkRouteStream,
  canReleaseWorker,
  isWorkerLive,
  normalizeTicketKey,
  type UnifiedActiveItem,
  type UnifiedGateItem,
  type UnifiedHistoryItem,
  type UnifiedHistoryRunItem,
  type UnifiedRunSummaryItem,
  type UnifiedTicketItem,
  type UnifiedWorkerItem,
} from './unified-stream.js'

export const WORKER_READ_PAGE_SIZE = 8

export type WorkRouteAccordionState =
  | { readonly kind: 'chat-reply'; readonly ticketKey: string }
  | {
      readonly kind: 'gate-steer'
      readonly runId: string
      readonly gateId?: string
      readonly label: string
    }
  | {
      readonly kind: 'worker-guide'
      readonly runId: string
      readonly dispatchId: string
      readonly label: string
    }
  | { readonly kind: 'worker-read'; readonly dispatchId: string; readonly visibleCount: number }
  | { readonly kind: 'confirm-stop'; readonly dispatchId: string }
  | null

export interface WorkRouteViewProps {
  readonly snapshot: WorkRouteSnapshotData | null
  readonly orchestration?: OrchestrationSnapshotData | null
  readonly loading?: boolean
  readonly orchLoading?: boolean
  /** W-27：WorkRoute 读取失败串；不遮蔽 Orchestration 渲染 */
  readonly loadError?: string | null
  /** W-27：Orchestration 读取失败串；不遮蔽 WorkRoute 渲染 */
  readonly orchLoadError?: string | null
  readonly locale: LocaleCode
  /** 文案函数；测试直渲染组件时不传，退回内联中英文 */
  readonly tr?: TranslateFn
  /** 受控过滤段；省略时组件内部自管（默认 `'all'`） */
  readonly filter?: WorkRouteFilterId
  readonly onFilterChange?: (filter: WorkRouteFilterId) => void
  /** 来自路由或看板/地图行内轻接管的聚焦工单号 */
  readonly focusTicketKey?: string | null
  /** 看板在办存量（FS-14：>0 → 去看板派发；===0 → 发起新需求） */
  readonly boardOpenCount?: number
  readonly onGoBoardDispatch?: () => void
  readonly onStartNewDemand?: () => void
  /** 兼容旧调用方（仅在未传 onGoBoardDispatch / onStartNewDemand 时回落） */
  readonly onGoDispatch?: () => void
  readonly onGoMap?: () => void
  readonly ticketTitles?: Readonly<Record<string, string>>
  readonly busyTicketKey?: string | null
  readonly busyActionId?: string | null
  readonly preemptedTicketKey?: string | null
  readonly failedResumeTicketKey?: string | null
  readonly failedResumeMessage?: string | null
  readonly concurrentWorktrees?: number
  readonly isGitProject?: boolean
  readonly defaultShowHistory?: boolean
  readonly defaultShowDone?: boolean
  readonly initialAccordion?: WorkRouteAccordionState
  readonly initialWorkerReads?: Readonly<Record<string, OrchestrationWorkerReadResult>>
  readonly onRefresh?: () => void
  readonly onRetryWorkRoute?: () => void
  readonly onRetryOrchestration?: () => void
  readonly onFocusTerminal?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onOpenWorkspace?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onNewSession?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onRebuildWorktree?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onViewTicket?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onViewTicketKey?: (ticketKey: string) => void
  readonly onRelease?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onDismiss?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onSendChat?: (ticket: WorkRouteSnapshotTicket, text: string, now: boolean) => Promise<boolean>
  readonly onResumeSession?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onOpenChecks?: (ticket: WorkRouteSnapshotTicket) => void
  readonly onOpenCoordinatorWorkspace?: (workspaceId: string, run: OrchestrationRunSummary) => void
  readonly onSteerOrchestration?: (req: OrchestrationSteerRequest) => Promise<boolean>
  readonly onWorkerRead?: (
    dispatchId: string,
    opts?: { readonly limit?: number; readonly cursor?: string },
  ) => Promise<OrchestrationWorkerReadResult | null>
  readonly onWorkerStop?: (dispatchId: string) => Promise<boolean>
  readonly onWorkerRelease?: (dispatchId: string) => Promise<boolean>
}

interface InlineActionDef {
  readonly id: string
  readonly label: string
  readonly testId?: string
  readonly title?: string
  readonly variant: 'outline' | 'ghost'
  readonly disabled?: boolean
  readonly onClick: () => void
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

function formatTicketPresenceCopy(ticket: WorkRouteSnapshotTicket, isZh: boolean): string {
  switch (ticket.presence) {
    case 'live':
      if (ticket.sessionKind === 'chat') return isZh ? 'Chat 会话' : 'Chat session'
      if (ticket.terminalIds.length > 0) return isZh ? '终端进行中' : 'Terminal active'
      return isZh ? '会话进行中' : 'Session active'
    case 'exited':
      return isZh ? '会话已结束' : 'Session ended'
    case 'worktree-only':
      return isZh ? '工作树已就绪' : 'Worktree ready'
    case 'worktree-deleted':
      return isZh ? '工作树已移除' : 'Worktree removed'
  }
}

function cleanSessionLabel(raw: string, isChat: boolean): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (isChat && /^chat:\s*/i.test(trimmed)) {
    return trimmed.replace(/^chat:\s*/i, '').trim()
  }
  return trimmed
}

function formatTicketMetaLine(
  ticket: WorkRouteSnapshotTicket,
  mergedWorker: OrchestrationWorkerSummary | null,
  mergedRun: OrchestrationRunSummary | null,
  isZh: boolean,
): string {
  const parts: string[] = [formatTicketPresenceCopy(ticket, isZh)]
  const isChat = ticket.sessionKind === 'chat'
  const labels = (ticket.sessionLabels ?? [])
    .map((label) => cleanSessionLabel(label, isChat))
    .filter(Boolean)
  if (labels.length > 0) {
    parts.push(labels.join(' · '))
  }
  if (mergedWorker) {
    if (mergedWorker.waitingOnHuman === 'blocked' || mergedWorker.waitingOnHuman === 'waiting') {
      parts.push(isZh ? '等待人工介入' : 'Needs human input')
    } else if (mergedRun?.objective) {
      parts.push(isZh ? `编排：${mergedRun.objective}` : `Run: ${mergedRun.objective}`)
    } else {
      parts.push(isZh ? '编排任务' : 'Orchestrated')
    }
  }
  return parts.join(' · ')
}

function formatWorkerMetaLine(
  worker: OrchestrationWorkerSummary,
  run: OrchestrationRunSummary,
  isZh: boolean,
): string {
  const parts: string[] = []
  const live = isWorkerLive(worker)
  if (live) {
    parts.push(worker.isChatWorker ? (isZh ? 'Chat 执行中' : 'Chat active') : (isZh ? '终端执行中' : 'CLI active'))
  } else if (canReleaseWorker(worker)) {
    parts.push(isZh ? '已结束待释放' : 'Ended · Reclaimable')
  } else {
    parts.push(isZh ? '已结束' : 'Ended')
  }
  if (worker.waitingOnHuman && worker.waitingOnHuman !== 'none' && worker.waitingOnHuman !== 'unknown') {
    parts.push(isZh ? '等待人工介入' : 'Needs human input')
  }
  if (run.objective) {
    parts.push(run.objective)
  }
  return parts.join(' · ')
}

function mergeReadMessages(
  existing: OrchestrationWorkerReadResult | undefined,
  incoming: OrchestrationWorkerReadResult,
  appendEarlier: boolean,
): OrchestrationWorkerReadResult {
  if (!existing || !appendEarlier) return incoming
  const seen = new Set<string>()
  const combined: OrchestrationWorkerReadResult['messages'] = []
  for (const m of [...incoming.messages, ...existing.messages]) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    combined.push(m)
  }
  return {
    ...incoming,
    messages: combined,
  }
}

export function WorkRouteView({
  snapshot,
  orchestration = null,
  loading = false,
  orchLoading = false,
  loadError = null,
  orchLoadError = null,
  locale,
  tr,
  filter: controlledFilter,
  onFilterChange,
  focusTicketKey = null,
  boardOpenCount = 0,
  onGoBoardDispatch,
  onStartNewDemand,
  onGoDispatch,
  onGoMap,
  ticketTitles,
  busyTicketKey = null,
  busyActionId = null,
  preemptedTicketKey = null,
  failedResumeTicketKey = null,
  failedResumeMessage = null,
  concurrentWorktrees,
  isGitProject = true,
  defaultShowHistory = false,
  defaultShowDone = false,
  initialAccordion = null,
  initialWorkerReads,
  onRefresh,
  onRetryWorkRoute,
  onRetryOrchestration,
  onFocusTerminal,
  onOpenWorkspace,
  onNewSession,
  onRebuildWorktree,
  onViewTicket,
  onViewTicketKey,
  onRelease,
  onDismiss,
  onSendChat,
  onResumeSession,
  onOpenChecks,
  onOpenCoordinatorWorkspace,
  onSteerOrchestration,
  onWorkerRead,
  onWorkerStop,
  onWorkerRelease,
}: WorkRouteViewProps) {
  const isZh = locale !== 'en'
  const t = React.useCallback(
    (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en),
    [isZh, tr],
  )
  const copy = React.useCallback((zh: string, en: string): string => (isZh ? zh : en), [isZh])

  const [localFilter, setLocalFilter] = React.useState<WorkRouteFilterId>(controlledFilter ?? 'all')
  const activeFilter: WorkRouteFilterId = controlledFilter ?? localFilter
  const setFilter = React.useCallback(
    (next: WorkRouteFilterId) => {
      if (onFilterChange) onFilterChange(next)
      else setLocalFilter(next)
    },
    [onFilterChange],
  )

  const [historyExpanded, setHistoryExpanded] = React.useState<boolean>(defaultShowHistory)
  const [doneExpanded, setDoneExpanded] = React.useState<boolean>(defaultShowDone)
  const [accordion, setAccordion] = React.useState<WorkRouteAccordionState>(initialAccordion)
  const [inputText, setInputText] = React.useState('')
  const [submittingInline, setSubmittingInline] = React.useState(false)
  const [loadingReadId, setLoadingReadId] = React.useState<string | null>(null)
  const [workerReads, setWorkerReads] = React.useState<Record<string, OrchestrationWorkerReadResult>>(
    () => (initialWorkerReads ? { ...initialWorkerReads } : {}),
  )

  const effectiveConcurrent = typeof concurrentWorktrees === 'number'
    ? concurrentWorktrees
    : (snapshot?.concurrentWorktrees ?? 0)
  const concurrencyLevel = worktreeConcurrencyLevel(effectiveConcurrent)
  const concurrencyMessage = formatConcurrencyWarning(effectiveConcurrent, isZh ? 'zh' : 'en')

  const stream = React.useMemo(
    () => buildUnifiedWorkRouteStream({
      workRoute: snapshot,
      orchestration,
      filter: activeFilter,
    }),
    [activeFilter, orchestration, snapshot],
  )

  const normalizedFocusKey = React.useMemo(
    () => normalizeTicketKey(focusTicketKey),
    [focusTicketKey],
  )

  // 当通过看板/地图行内轻接管或路由聚焦到某张 Chat 工单时，自动展开行内回复手风琴
  const lastAutoFocusedKeyRef = React.useRef<string>('')
  React.useEffect(() => {
    if (!normalizedFocusKey || normalizedFocusKey === lastAutoFocusedKeyRef.current) return
    lastAutoFocusedKeyRef.current = normalizedFocusKey
    const matchedTicket = [...stream.primaryItems, ...stream.doneItems].find(
      (item): item is UnifiedTicketItem =>
        item.kind === 'ticket' && item.normalizedTicketKey === normalizedFocusKey,
    )
    if (matchedTicket && matchedTicket.ticket.sessionKind === 'chat' && matchedTicket.ticket.chatRef && onSendChat) {
      setAccordion({ kind: 'chat-reply', ticketKey: matchedTicket.ticket.ticketKey })
      setInputText('')
    }
  }, [normalizedFocusKey, onSendChat, stream.doneItems, stream.primaryItems])

  const openAccordion = React.useCallback((next: WorkRouteAccordionState) => {
    setInputText('')
    setAccordion(next)
  }, [])

  const handleOpenWorkerRead = React.useCallback(async (dispatchId: string) => {
    if (accordion?.kind === 'worker-read' && accordion.dispatchId === dispatchId) {
      setAccordion(null)
      return
    }
    setAccordion({ kind: 'worker-read', dispatchId, visibleCount: WORKER_READ_PAGE_SIZE })
    if (!onWorkerRead) return
    setLoadingReadId(dispatchId)
    try {
      const res = await onWorkerRead(dispatchId, { limit: WORKER_READ_PAGE_SIZE })
      if (res) {
        setWorkerReads((prev) => ({
          ...prev,
          [dispatchId]: mergeReadMessages(prev[dispatchId], res, false),
        }))
      }
    } finally {
      setLoadingReadId((cur) => (cur === dispatchId ? null : cur))
    }
  }, [accordion, onWorkerRead])

  const handleLoadEarlierMessages = React.useCallback(async (dispatchId: string) => {
    const currentData = workerReads[dispatchId]
    const currentVisible = accordion?.kind === 'worker-read' && accordion.dispatchId === dispatchId
      ? accordion.visibleCount
      : WORKER_READ_PAGE_SIZE
    const nextVisible = currentVisible + WORKER_READ_PAGE_SIZE

    if (currentData && currentData.messages.length > currentVisible) {
      setAccordion({ kind: 'worker-read', dispatchId, visibleCount: nextVisible })
      return
    }
    if (!onWorkerRead || !currentData?.nextCursor) {
      setAccordion({ kind: 'worker-read', dispatchId, visibleCount: nextVisible })
      return
    }
    setLoadingReadId(dispatchId)
    try {
      const res = await onWorkerRead(dispatchId, {
        limit: WORKER_READ_PAGE_SIZE,
        cursor: currentData.nextCursor,
      })
      if (res) {
        setWorkerReads((prev) => ({
          ...prev,
          [dispatchId]: mergeReadMessages(prev[dispatchId], res, true),
        }))
      }
      setAccordion({ kind: 'worker-read', dispatchId, visibleCount: nextVisible })
    } finally {
      setLoadingReadId((cur) => (cur === dispatchId ? null : cur))
    }
  }, [accordion, onWorkerRead, workerReads])

  const handleSubmitSteer = React.useCallback(async (
    req: OrchestrationSteerRequest,
    closeAfter = true,
  ) => {
    if (!onSteerOrchestration || !req.text.trim()) return
    setSubmittingInline(true)
    try {
      const ok = await onSteerOrchestration({ ...req, text: req.text.trim() })
      if (ok && closeAfter) {
        setAccordion(null)
        setInputText('')
      }
    } finally {
      setSubmittingInline(false)
    }
  }, [onSteerOrchestration])

  const renderWorkerReadInline = (dispatchId: string) => {
    if (accordion?.kind !== 'worker-read' || accordion.dispatchId !== dispatchId) return null
    const readData = workerReads[dispatchId]
    const isReading = loadingReadId === dispatchId
    const allMessages = readData?.messages ?? []
    const visibleMessages = allMessages.slice(-accordion.visibleCount)
    const hasMore = allMessages.length > accordion.visibleCount || Boolean(readData?.nextCursor)

    return (
      <div
        className="ms-wr-accordion ms-orch-read-box"
        data-testid="orch-read-drawer"
        data-dispatch-id={dispatchId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ms-wr-accordion-hd">
          <span className="ms-wr-accordion-title">
            {copy('Worker 输出', 'Worker Output')}
            {readData?.provider ? ` · ${readData.provider}` : ''}
          </span>
          <button
            type="button"
            className="ms-btn is-ghost ms-wr-btn"
            data-testid={`orch-read-close-${dispatchId}`}
            onClick={() => setAccordion(null)}
          >
            {copy('收起', 'Close')}
          </button>
        </div>

        {hasMore && (
          <div className="ms-wr-read-pager">
            <button
              type="button"
              className="ms-btn is-outline ms-wr-btn"
              data-testid={`orch-read-more-${dispatchId}`}
              disabled={isReading}
              onClick={() => void handleLoadEarlierMessages(dispatchId)}
            >
              {isReading
                ? copy('加载中…', 'Loading…')
                : copy(`加载更早（+${WORKER_READ_PAGE_SIZE}）`, `Load earlier (+${WORKER_READ_PAGE_SIZE})`)}
            </button>
          </div>
        )}

        {isReading && visibleMessages.length === 0 ? (
          <p className="ms-muted-text ms-wr-accordion-note">{copy('正在读取输出…', 'Loading output…')}</p>
        ) : visibleMessages.length === 0 ? (
          <p className="ms-muted-text ms-wr-accordion-note">
            {readData?.message || copy('暂无可读输出。', 'No readable output yet.')}
          </p>
        ) : (
          <div className="ms-orch-read-list" data-testid={`orch-read-list-${dispatchId}`}>
            {visibleMessages.map((m) => (
              <div key={m.id} className="ms-orch-read-item" data-testid={`orch-read-msg-${m.id}`}>
                <span className="ms-wr-read-role">{m.role}</span>
                <p className="ms-orch-read-text">{m.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const renderWorkerGuideInline = (runId: string, dispatchId: string) => {
    if (accordion?.kind !== 'worker-guide' || accordion.dispatchId !== dispatchId) return null
    const busy = submittingInline || busyActionId === dispatchId
    return (
      <div
        className="ms-wr-accordion ms-orch-steer-box"
        data-testid="orch-steer-box"
        data-accordion-kind="worker-guide"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ms-wr-accordion-hd">
          <span className="ms-wr-accordion-title">
            {copy(`引导 Worker：${accordion.label}`, `Guide worker: ${accordion.label}`)}
          </span>
          <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={() => setAccordion(null)}>
            {copy('取消', 'Cancel')}
          </button>
        </div>
        <textarea
          className="orca-input ms-orch-textarea"
          rows={2}
          value={inputText}
          disabled={busy}
          placeholder={copy('输入转向说明或补充要求，经领队转达…', 'Enter guidance to send via coordinator…')}
          onChange={(e) => setInputText(e.target.value)}
        />
        <div className="ms-wr-actions">
          <button
            type="button"
            className="ms-btn is-outline ms-wr-btn"
            data-testid={`orch-guide-send-${dispatchId}`}
            disabled={busy || !inputText.trim()}
            onClick={() => void handleSubmitSteer({
              runId,
              kind: 'worker_guidance',
              dispatchId,
              text: inputText,
            })}
          >
            {t('orch.sendToCoordinator', '发送给领队', 'Send to Coordinator')}
          </button>
        </div>
      </div>
    )
  }

  const renderConfirmStopInline = (dispatchId: string) => {
    if (accordion?.kind !== 'confirm-stop' || accordion.dispatchId !== dispatchId) return null
    const busy = submittingInline || busyActionId === dispatchId
    return (
      <div
        className="ms-wr-accordion ms-orch-confirm ms-callout is-danger is-compact"
        data-tone="danger"
        role="alertdialog"
        data-testid={`orch-confirm-stop-${dispatchId}`}
        aria-label={t('orch.stopTitle', '确认停机', 'Confirm Stop')}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="ms-callout-icon" aria-hidden="true">
          <Icon name="circle-alert" size={16} />
        </span>
        <div className="ms-callout-body">
          <div className="ms-callout-title">{t('orch.stopTitle', '确认停机', 'Confirm Stop')}</div>
          <div className="ms-callout-text">
            {t('orch.stopConfirm', '确认停止该受监管 Worker？（不删除 worktree）', 'Stop this supervised worker? (Worktree is kept)')}
          </div>
        </div>
        <div className="ms-callout-actions">
          <button
            type="button"
            className="ms-btn is-outline ms-wr-btn"
            data-testid={`orch-confirm-stop-submit-${dispatchId}`}
            disabled={busy}
            onClick={async () => {
              if (!onWorkerStop) return
              setSubmittingInline(true)
              try {
                const ok = await onWorkerStop(dispatchId)
                if (ok) setAccordion(null)
              } finally {
                setSubmittingInline(false)
              }
            }}
          >
            {t('orch.stopTitle', '确认停机', 'Confirm Stop')}
          </button>
          <button
            type="button"
            className="ms-btn is-ghost ms-wr-btn"
            disabled={busy}
            onClick={() => setAccordion(null)}
          >
            {copy('取消', 'Cancel')}
          </button>
        </div>
      </div>
    )
  }

  const renderGateCard = (item: UnifiedGateItem) => {
    const { gate, run, ticketKey } = item
    const isBusy = busyActionId === gate.id || submittingInline
    const isFocused = Boolean(normalizedFocusKey && item.normalizedTicketKey === normalizedFocusKey)
    const options = Array.isArray(gate.options) ? gate.options.slice(0, 3) : []
    const isSteerOpen = accordion?.kind === 'gate-steer' && accordion.gateId === gate.id

    const openCustomVerdict = () => {
      if (isSteerOpen) {
        setAccordion(null)
      } else {
        openAccordion({
          kind: 'gate-steer',
          runId: run.runId,
          gateId: gate.id,
          label: gate.question,
        })
      }
    }

    const moreItems: CardMoreMenuItem[] = []
    if (options.length > 0) {
      moreItems.push({
        id: 'custom-verdict',
        label: t('orch.customVerdict', '自定义裁决…', 'Custom…'),
        testId: `orch-gate-custom-${gate.id}`,
        disabled: isBusy,
        onClick: openCustomVerdict,
      })
    }
    if (run.coordinatorWorkspaceId && onOpenCoordinatorWorkspace) {
      moreItems.push({
        id: 'open-coordinator-ws',
        label: copy('打开领队工作区', 'Open Coordinator Workspace'),
        testId: `orch-gate-open-coord-${gate.id}`,
        disabled: isBusy,
        onClick: () => onOpenCoordinatorWorkspace(run.coordinatorWorkspaceId!, run),
      })
    }
    if (ticketKey && onViewTicketKey) {
      moreItems.push({
        id: 'view-ticket',
        label: copy('查看工单', 'View Ticket'),
        testId: `orch-gate-view-ticket-${gate.id}`,
        disabled: isBusy,
        onClick: () => onViewTicketKey(ticketKey),
      })
    }

    return (
      <article
        key={item.id}
        className={`ms-wr-row ms-wr-gate-card${isFocused ? ' is-focused' : ''}`}
        data-testid={`orch-gate-${gate.id}`}
        data-tier="1"
        data-focused={isFocused ? 'true' : undefined}
      >
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            {ticketKey && <span className="ms-wr-key ms-pixel-num">#{ticketKey}</span>}
            <span className="ms-wr-title" title={gate.question}>{gate.question}</span>
          </div>
          <div className="ms-wr-badges">
            <span className="ms-wr-pill is-danger" data-testid={`orch-gate-state-${gate.id}`}>
              {t('wr.runtime.gate', '待裁决', 'Gate')}
            </span>
          </div>
        </div>

        <div className="ms-wr-meta">
          <span className="ms-wr-meta-text" title={run.objective}>
            {copy(`编排裁决 · ${run.objective}`, `Decision gate · ${run.objective}`)}
          </span>
        </div>

        <div className="ms-wr-actions ms-wr-gate-actions">
          {options.length > 0 ? (
            options.map((opt, idx) => (
              <button
                key={`${gate.id}-opt-${idx}`}
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`orch-gate-opt-${gate.id}-${idx}`}
                disabled={isBusy}
                onClick={() => void handleSubmitSteer({
                  runId: run.runId,
                  kind: 'gate_resolution',
                  gateId: gate.id,
                  text: opt,
                }, false)}
              >
                {opt}
              </button>
            ))
          ) : (
            <button
              type="button"
              className="ms-btn is-outline ms-wr-btn"
              data-testid={`orch-gate-custom-${gate.id}`}
              disabled={isBusy}
              onClick={openCustomVerdict}
            >
              {t('orch.customVerdict', '自定义裁决…', 'Custom…')}
            </button>
          )}

          {options.length === 0 && run.coordinatorWorkspaceId && onOpenCoordinatorWorkspace && moreItems.length === 0 && (
            <button
              type="button"
              className="ms-btn is-ghost ms-wr-btn"
              data-testid={`orch-gate-open-coord-${gate.id}`}
              disabled={isBusy}
              onClick={() => onOpenCoordinatorWorkspace(run.coordinatorWorkspaceId!, run)}
            >
              {copy('打开领队工作区', 'Coordinator')}
            </button>
          )}

          <CardMoreMenu
            items={moreItems}
            testId={`orch-gate-more-${gate.id}`}
            ariaLabel={copy('更多裁决操作', 'More gate actions')}
          />
        </div>

        {isSteerOpen && (
          <div
            className="ms-wr-accordion ms-orch-steer-box"
            data-testid="orch-steer-box"
            data-accordion-kind="gate-steer"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ms-wr-accordion-hd">
              <span className="ms-wr-accordion-title">
                {copy('自定义裁决（经领队转达）', 'Custom verdict via coordinator')}
              </span>
              <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={() => setAccordion(null)}>
                {copy('取消', 'Cancel')}
              </button>
            </div>
            <textarea
              className="orca-input ms-orch-textarea"
              rows={2}
              value={inputText}
              disabled={isBusy}
              placeholder={copy('输入裁决结论或补充条件…', 'Enter verdict or conditions…')}
              onChange={(e) => setInputText(e.target.value)}
            />
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`orch-gate-steer-send-${gate.id}`}
                disabled={isBusy || !inputText.trim()}
                onClick={() => void handleSubmitSteer({
                  runId: run.runId,
                  kind: 'gate_resolution',
                  gateId: gate.id,
                  text: inputText,
                })}
              >
                {t('orch.sendToCoordinator', '发送给领队', 'Send to Coordinator')}
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }

  const renderTicketCard = (item: UnifiedTicketItem) => {
    const { ticket, effectiveState, mergedWorker, mergedRun } = item
    const key = ticket.ticketKey
    const displayTitle = ticket.title || ticketTitles?.[key] || ticketTitles?.[item.normalizedTicketKey] || ''
    const isLive = ticket.presence === 'live'
    const canFocus = isLive && ticket.terminalIds.length > 0
    const isBusy = busyTicketKey === key || (mergedWorker != null && busyActionId === mergedWorker.dispatchId)
    const isPreempted = preemptedTicketKey === key
    const isResumeFailed = failedResumeTicketKey === key
    const isFocused = Boolean(normalizedFocusKey && item.normalizedTicketKey === normalizedFocusKey)
    const canReplyChat = ticket.sessionKind === 'chat' && Boolean(ticket.chatRef) && Boolean(onSendChat)
    const metaText = formatTicketMetaLine(ticket, mergedWorker, mergedRun, isZh)

    const inlineActions: InlineActionDef[] = []
    const moreItems: CardMoreMenuItem[] = []
    const pushAction = (action: InlineActionDef, preferInline: boolean) => {
      if (preferInline && inlineActions.length < 2) {
        inlineActions.push(action)
      } else {
        moreItems.push({
          id: action.id,
          label: action.label,
          testId: action.testId,
          title: action.title,
          disabled: action.disabled,
          onClick: action.onClick,
        })
      }
    }

    if (ticket.presence === 'live') {
      if (canReplyChat) {
        pushAction({
          id: 'chat-reply',
          label: copy('继续对话', 'Reply'),
          testId: `wr-chat-reply-toggle-${key}`,
          variant: 'outline',
          disabled: isBusy,
          onClick: () => {
            if (accordion?.kind === 'chat-reply' && accordion.ticketKey === key) setAccordion(null)
            else openAccordion({ kind: 'chat-reply', ticketKey: key })
          },
        }, true)
      }
      if (canFocus) {
        pushAction({
          id: 'focus',
          label: copy('切到终端', 'Focus'),
          testId: `wr-focus-${key}`,
          variant: inlineActions.length === 0 ? 'outline' : 'ghost',
          disabled: isBusy,
          onClick: () => onFocusTerminal?.(ticket),
        }, true)
      }
      if (mergedWorker && onWorkerRead) {
        pushAction({
          id: 'worker-read',
          label: copy('查看输出', 'Output'),
          testId: `orch-read-${mergedWorker.dispatchId}`,
          variant: inlineActions.length === 0 ? 'outline' : 'ghost',
          disabled: isBusy,
          onClick: () => void handleOpenWorkerRead(mergedWorker.dispatchId),
        }, true)
      }
      if (ticket.workspaceIds.length > 0) {
        pushAction({
          id: 'open-ws',
          label: copy('打开工作区', 'Workspace'),
          testId: `wr-open-ws-${key}`,
          variant: inlineActions.length === 0 ? 'outline' : 'ghost',
          disabled: isBusy,
          onClick: () => onOpenWorkspace?.(ticket),
        }, true)
      }
    } else if (ticket.presence === 'exited' || ticket.presence === 'worktree-only') {
      if (canReplyChat) {
        pushAction({
          id: 'chat-reply',
          label: copy('继续对话', 'Reply'),
          testId: `wr-chat-reply-toggle-${key}`,
          variant: 'outline',
          disabled: isBusy,
          onClick: () => {
            if (accordion?.kind === 'chat-reply' && accordion.ticketKey === key) setAccordion(null)
            else openAccordion({ kind: 'chat-reply', ticketKey: key })
          },
        }, true)
      }
      if (ticket.resumable === true && onResumeSession) {
        pushAction({
          id: 'resume',
          label: copy('恢复会话', 'Resume'),
          testId: `wr-resume-${key}`,
          variant: inlineActions.length === 0 ? 'outline' : 'ghost',
          disabled: isBusy,
          onClick: () => onResumeSession(ticket),
        }, true)
      }
      pushAction({
        id: 'open-ws',
        label: copy('打开工作区', 'Workspace'),
        testId: `wr-open-ws-${key}`,
        variant: inlineActions.length === 0 ? 'outline' : 'ghost',
        disabled: isBusy,
        onClick: () => onOpenWorkspace?.(ticket),
      }, true)
      pushAction({
        id: 'new-session',
        label: copy('新开会话', 'New Session'),
        testId: `wr-new-session-${key}`,
        variant: 'ghost',
        disabled: isBusy,
        onClick: () => onNewSession?.(ticket),
      }, inlineActions.length < 2)
    } else if (ticket.presence === 'worktree-deleted') {
      pushAction({
        id: 'dismiss',
        label: copy('清理记录', 'Dismiss'),
        testId: `wr-dismiss-${key}`,
        variant: 'outline',
        disabled: isBusy,
        onClick: () => onDismiss?.(ticket),
      }, true)
      if (onRebuildWorktree) {
        pushAction({
          id: 'rebuild-worktree',
          label: copy('重建工作树', 'Rebuild'),
          testId: `wr-rebuild-worktree-${key}`,
          title: !isGitProject
            ? copy('仅 Git 仓库支持 Ticket Worktree', 'Ticket Worktree requires a Git repository')
            : undefined,
          variant: 'ghost',
          disabled: isBusy || !isGitProject,
          onClick: () => {
            if (!isGitProject) return
            onRebuildWorktree(ticket)
          },
        }, true)
      }
    }

    // 归并 Worker 专属操作（溢出进 CardMoreMenu，避免同票双卡且不撑破 2 钮预算）
    if (mergedWorker) {
      if (onWorkerRead && !inlineActions.some((a) => a.id === 'worker-read') && !moreItems.some((m) => m.id === 'worker-read')) {
        moreItems.push({
          id: 'worker-read',
          label: copy('查看输出', 'Read Output'),
          testId: `orch-read-${mergedWorker.dispatchId}`,
          disabled: isBusy,
          onClick: () => void handleOpenWorkerRead(mergedWorker.dispatchId),
        })
      }
      if (mergedRun?.coordinatorChatRef && onSteerOrchestration) {
        moreItems.push({
          id: 'worker-guide',
          label: copy('引导 Worker', 'Guide Worker'),
          testId: `orch-guide-${mergedWorker.dispatchId}`,
          disabled: isBusy,
          onClick: () => openAccordion({
            kind: 'worker-guide',
            runId: mergedRun.runId,
            dispatchId: mergedWorker.dispatchId,
            label: displayTitle || `#${key}`,
          }),
        })
      }
      if (isWorkerLive(mergedWorker) && onWorkerStop) {
        moreItems.push({
          id: 'worker-stop',
          label: copy('停机', 'Stop Worker'),
          testId: `orch-stop-${mergedWorker.dispatchId}`,
          disabled: isBusy,
          onClick: () => openAccordion({ kind: 'confirm-stop', dispatchId: mergedWorker.dispatchId }),
        })
      }
      if (canReleaseWorker(mergedWorker) && onWorkerRelease) {
        moreItems.push({
          id: 'worker-release',
          label: copy('释放 Worker', 'Release Worker'),
          testId: `orch-release-${mergedWorker.dispatchId}`,
          disabled: isBusy,
          onClick: () => void onWorkerRelease(mergedWorker.dispatchId),
        })
      }
    }

    // FS-22：存在 linkedPR 时在 `···` 菜单提供 Orca Checks（带 workspaceIds[0]）
    if (ticket.linkedPR && onOpenChecks) {
      moreItems.push({
        id: 'orca-checks',
        label: 'Orca Checks',
        testId: `wr-open-checks-${key}`,
        title: copy('打开 Orca Checks 面板', 'Open Orca Checks'),
        disabled: isBusy,
        onClick: () => onOpenChecks(ticket),
      })
    }

    // 查看工单
    if (onViewTicket) {
      pushAction({
        id: 'view-ticket',
        label: copy('查看工单', 'View Ticket'),
        testId: `wr-view-ticket-${key}`,
        variant: 'ghost',
        disabled: isBusy,
        onClick: () => onViewTicket(ticket),
      }, false)
    }

    if (ticket.releasable === true && onRelease) {
      moreItems.push({
        id: 'release',
        label: copy('释放误报', 'Release'),
        testId: `wr-release-${key}`,
        disabled: isBusy,
        onClick: () => onRelease(ticket),
      })
    }

    if (ticket.state === 'stale' && ticket.presence !== 'worktree-deleted' && onDismiss) {
      moreItems.push({
        id: 'dismiss',
        label: copy('清理记录', 'Dismiss'),
        testId: `wr-dismiss-${key}`,
        disabled: isBusy,
        onClick: () => onDismiss(ticket),
      })
    }

    const handleRowFocus = () => {
      if (canFocus && !isBusy) onFocusTerminal?.(ticket)
    }

    // 行 1 至多 1 枚轻元标：优先展示 PR #N / MR !N，否则展示 Chat
    const showPrBadge = Boolean(ticket.linkedPR)
    const showChatBadge = !showPrBadge && (ticket.sessionKind === 'chat' || mergedWorker?.isChatWorker === true)

    return (
      <article
        key={item.id}
        className={`ms-wr-row${canFocus ? ' is-clickable' : ''}${isFocused ? ' is-focused' : ''}`}
        data-testid={`wr-row-${key}`}
        data-state={effectiveState}
        data-presence={ticket.presence}
        data-tier={String(item.tier)}
        data-merged-worker={mergedWorker ? mergedWorker.dispatchId : undefined}
        data-focused={isFocused ? 'true' : undefined}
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
            {showPrBadge && ticket.linkedPR && (
              <span
                className="ms-wr-pill is-meta"
                data-testid={`wr-pr-badge-${key}`}
                title={ticket.linkedPR.url || ticket.linkedPR.label}
              >
                {ticket.linkedPR.label}
              </span>
            )}
            {showChatBadge && (
              <span
                className="ms-wr-pill is-meta"
                data-testid={`wr-chat-badge-${key}`}
                title={ticket.chatTitle || 'Orca Chat'}
              >
                Chat
              </span>
            )}
            <span className={`ms-wr-pill ${stateToneClass(effectiveState)}`} data-testid={`wr-state-${key}`}>
              {stateLabel(effectiveState, isZh)}
            </span>
          </div>
        </div>

        <div className="ms-wr-meta">
          <span className="ms-wr-meta-text" data-testid={`wr-meta-${key}`} title={metaText}>
            {metaText}
          </span>
          {ticket.outcome === 'failure' && (
            <span className="ms-wr-meta-danger" data-testid={`wr-failure-${key}`}>
              {copy('上次失败', 'Last run failed')}
            </span>
          )}
        </div>

        {isPreempted && (
          <div className="ms-wr-preempted" role="status" data-testid={`wr-preempted-${key}`} onClick={(e) => e.stopPropagation()}>
            <span>{copy('焦点被其他操作接管', 'Focus was preempted by another action')}</span>
            <button
              type="button"
              className="ms-btn is-outline ms-wr-btn"
              data-testid={`wr-retry-focus-${key}`}
              disabled={isBusy}
              onClick={() => onFocusTerminal?.(ticket)}
            >
              {copy('重试聚焦', 'Retry Focus')}
            </button>
          </div>
        )}

        {isResumeFailed && (
          <div className="ms-wr-preempted is-warning" role="alert" data-testid={`wr-resume-failed-${key}`} onClick={(e) => e.stopPropagation()}>
            <span>
              {failedResumeMessage || copy(
                '原会话已不可恢复，请在同工作区新开会话或打开工作区。',
                'Original session can no longer be resumed. Start a new session or open the workspace.',
              )}
            </span>
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`wr-resume-fallback-new-session-${key}`}
                disabled={isBusy}
                onClick={() => onNewSession?.(ticket)}
              >
                {copy('在同工作区新开会话', 'New Session Here')}
              </button>
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                data-testid={`wr-resume-fallback-open-ws-${key}`}
                disabled={isBusy}
                onClick={() => onOpenWorkspace?.(ticket)}
              >
                {copy('打开工作区', 'Open Workspace')}
              </button>
            </div>
          </div>
        )}

        <div className="ms-wr-actions" onClick={(e) => e.stopPropagation()}>
          {inlineActions.map((act) => (
            <button
              key={act.id}
              type="button"
              className={`ms-btn ${act.variant === 'outline' ? 'is-outline' : 'is-ghost'} ms-wr-btn`}
              data-testid={act.testId}
              disabled={act.disabled}
              aria-disabled={act.disabled ? 'true' : undefined}
              title={act.title}
              onClick={act.onClick}
            >
              {act.label}
            </button>
          ))}
          <CardMoreMenu
            items={moreItems}
            testId={`wr-more-${key}`}
            ariaLabel={copy('更多操作', 'More actions')}
          />
        </div>

        {accordion?.kind === 'chat-reply' && accordion.ticketKey === key && ticket.chatRef && onSendChat && (
          <div
            className="ms-wr-accordion ms-chat-reply-box"
            data-testid={`wr-chat-reply-box-${key}`}
            onClick={(e) => e.stopPropagation()}
          >
            <textarea
              className="orca-input ms-orch-textarea"
              rows={2}
              value={inputText}
              disabled={submittingInline}
              placeholder={copy(`向 Chat「${ticket.chatTitle || `#${key}`}」续写消息…`, 'Send follow-up to chat…')}
              onChange={(e) => setInputText(e.target.value)}
            />
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`wr-chat-reply-send-${key}`}
                disabled={submittingInline || !inputText.trim()}
                onClick={async () => {
                  setSubmittingInline(true)
                  try {
                    const ok = await onSendChat(ticket, inputText.trim(), false)
                    if (ok) {
                      setAccordion(null)
                      setInputText('')
                    }
                  } finally {
                    setSubmittingInline(false)
                  }
                }}
              >
                {effectiveState === 'working' ? copy('排队发送', 'Queue') : copy('发送', 'Send')}
              </button>
              {effectiveState === 'working' && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-wr-btn"
                  data-testid={`wr-chat-reply-steer-${key}`}
                  disabled={submittingInline || !inputText.trim()}
                  onClick={async () => {
                    setSubmittingInline(true)
                    try {
                      const ok = await onSendChat(ticket, inputText.trim(), true)
                      if (ok) {
                        setAccordion(null)
                        setInputText('')
                      }
                    } finally {
                      setSubmittingInline(false)
                    }
                  }}
                >
                  {copy('立即插队', 'Steer Now')}
                </button>
              )}
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                disabled={submittingInline}
                onClick={() => setAccordion(null)}
              >
                {copy('取消', 'Cancel')}
              </button>
            </div>
          </div>
        )}

        {mergedWorker && renderWorkerReadInline(mergedWorker.dispatchId)}
        {mergedWorker && mergedRun && renderWorkerGuideInline(mergedRun.runId, mergedWorker.dispatchId)}
        {mergedWorker && renderConfirmStopInline(mergedWorker.dispatchId)}
      </article>
    )
  }

  const renderRunStrip = (item: UnifiedRunSummaryItem) => {
    const { run, isPendingCoordinator } = item
    const isBusy = busyActionId === run.runId || submittingInline
    const isSteerOpen = accordion?.kind === 'gate-steer' && !accordion.gateId && accordion.runId === run.runId

    const totalTasks = run.counts?.totalTasks ?? 0
    const completedTasks = run.counts?.completedTasks ?? 0
    const failedTasks = run.counts?.failedTasks ?? 0
    const activeWorkers = run.counts?.activeWorkers ?? 0
    const pendingGates = run.counts?.pendingGates ?? 0

    const metaText = isPendingCoordinator
      ? copy(
          `编排领队已启动，等待创建任务${totalTasks > 0 ? ` · 计划 ${totalTasks} 张工单` : ''}`,
          `Coordinator starting, waiting for run creation${totalTasks > 0 ? ` · ${totalTasks} planned` : ''}`,
        )
      : [
          copy('编排运行', 'Orchestration'),
          copy(`${activeWorkers} 活跃`, `${activeWorkers} active`),
          pendingGates > 0 ? copy(`${pendingGates} 待裁决`, `${pendingGates} gates`) : '',
          failedTasks > 0 ? copy(`${failedTasks} 失败`, `${failedTasks} failed`) : '',
        ].filter(Boolean).join(' · ')

    const inlineActions: InlineActionDef[] = []
    const moreItems: CardMoreMenuItem[] = []
    if (run.coordinatorWorkspaceId && onOpenCoordinatorWorkspace) {
      inlineActions.push({
        id: 'open-coord',
        label: copy('领队工作区', 'Coordinator'),
        testId: `orch-run-open-coord-${run.runId}`,
        variant: 'outline',
        disabled: isBusy,
        onClick: () => onOpenCoordinatorWorkspace(run.coordinatorWorkspaceId!, run),
      })
    }
    if (run.coordinatorChatRef && onSteerOrchestration) {
      inlineActions.push({
        id: 'steer-coord',
        label: copy('给领队留言', 'Message Coord'),
        testId: `orch-run-steer-${run.runId}`,
        variant: inlineActions.length === 0 ? 'outline' : 'ghost',
        disabled: isBusy,
        onClick: () => {
          if (isSteerOpen) setAccordion(null)
          else openAccordion({ kind: 'gate-steer', runId: run.runId, label: run.objective })
        },
      })
    }

    return (
      <article
        key={item.id}
        className="ms-wr-row ms-wr-run-strip"
        data-testid={`orch-run-${run.runId}`}
        data-tier="3"
        data-pending-coordinator={isPendingCoordinator ? 'true' : undefined}
      >
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            <span className="ms-wr-title" title={run.objective}>{run.objective}</span>
          </div>
          <div className="ms-wr-badges">
            {!isPendingCoordinator && totalTasks > 0 && (
              <span className="ms-wr-pill is-meta ms-pixel-num">
                {completedTasks}/{totalTasks}
              </span>
            )}
            <span
              className="ms-wr-pill is-working"
              data-testid={isPendingCoordinator ? `orch-pending-${run.runId}` : `orch-run-state-${run.runId}`}
            >
              {isPendingCoordinator ? copy('领队启动中', 'Launching') : copy('编排中', 'Running')}
            </span>
          </div>
        </div>

        <div className="ms-wr-meta">
          <span
            className="ms-wr-meta-text"
            data-testid={isPendingCoordinator ? `orch-pending-hint-${run.runId}` : undefined}
            title={metaText}
          >
            {metaText}
          </span>
        </div>

        {(inlineActions.length > 0 || moreItems.length > 0) && (
          <div className="ms-wr-actions">
            {inlineActions.map((act) => (
              <button
                key={act.id}
                type="button"
                className={`ms-btn ${act.variant === 'outline' ? 'is-outline' : 'is-ghost'} ms-wr-btn`}
                data-testid={act.testId}
                disabled={act.disabled}
                onClick={act.onClick}
              >
                {act.label}
              </button>
            ))}
            <CardMoreMenu
              items={moreItems}
              testId={`orch-run-more-${run.runId}`}
              ariaLabel={copy('更多编排操作', 'More run actions')}
            />
          </div>
        )}

        {isSteerOpen && (
          <div
            className="ms-wr-accordion ms-orch-steer-box"
            data-testid="orch-steer-box"
            data-accordion-kind="coordinator-note"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ms-wr-accordion-hd">
              <span className="ms-wr-accordion-title">
                {copy(`发消息给领队：${run.objective}`, `Message coordinator: ${run.objective}`)}
              </span>
              <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={() => setAccordion(null)}>
                {copy('取消', 'Cancel')}
              </button>
            </div>
            <textarea
              className="orca-input ms-orch-textarea"
              rows={2}
              value={inputText}
              disabled={isBusy}
              placeholder={copy('输入要转达给编排领队的指示…', 'Enter instructions for the coordinator…')}
              onChange={(e) => setInputText(e.target.value)}
            />
            <div className="ms-wr-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                data-testid={`orch-run-steer-send-${run.runId}`}
                disabled={isBusy || !inputText.trim()}
                onClick={() => void handleSubmitSteer({
                  runId: run.runId,
                  kind: 'coordinator_note',
                  text: inputText,
                })}
              >
                {t('orch.sendToCoordinator', '发送给领队', 'Send to Coordinator')}
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }

  const renderWorkerCard = (item: UnifiedWorkerItem) => {
    const { worker, run, effectiveState } = item
    const isBusy = busyActionId === worker.dispatchId || submittingInline
    const live = isWorkerLive(worker)
    const releasable = canReleaseWorker(worker)
    const isFocused = Boolean(normalizedFocusKey && item.normalizedTicketKey === normalizedFocusKey)
    const metaText = formatWorkerMetaLine(worker, run, isZh)

    const inlineActions: InlineActionDef[] = []
    const moreItems: CardMoreMenuItem[] = []

    if (onWorkerRead) {
      inlineActions.push({
        id: 'read',
        label: copy('查看输出', 'Output'),
        testId: `orch-read-${worker.dispatchId}`,
        variant: 'outline',
        disabled: isBusy,
        onClick: () => void handleOpenWorkerRead(worker.dispatchId),
      })
    }

    if (releasable && onWorkerRelease) {
      inlineActions.push({
        id: 'release',
        label: copy('释放', 'Release'),
        testId: `orch-release-${worker.dispatchId}`,
        variant: inlineActions.length === 0 ? 'outline' : 'ghost',
        disabled: isBusy,
        onClick: () => void onWorkerRelease(worker.dispatchId),
      })
    } else if (live && run.coordinatorChatRef && onSteerOrchestration) {
      inlineActions.push({
        id: 'guide',
        label: copy('引导', 'Guide'),
        testId: `orch-guide-${worker.dispatchId}`,
        variant: 'ghost',
        disabled: isBusy,
        onClick: () => {
          if (accordion?.kind === 'worker-guide' && accordion.dispatchId === worker.dispatchId) {
            setAccordion(null)
          } else {
            openAccordion({
              kind: 'worker-guide',
              runId: run.runId,
              dispatchId: worker.dispatchId,
              label: worker.taskTitle || worker.dispatchId,
            })
          }
        },
      })
    }

    if (run.coordinatorChatRef && onSteerOrchestration && !inlineActions.some((a) => a.id === 'guide')) {
      moreItems.push({
        id: 'guide',
        label: copy('引导 Worker', 'Guide Worker'),
        testId: `orch-guide-${worker.dispatchId}`,
        disabled: isBusy,
        onClick: () => openAccordion({
          kind: 'worker-guide',
          runId: run.runId,
          dispatchId: worker.dispatchId,
          label: worker.taskTitle || worker.dispatchId,
        }),
      })
    }
    if (live && onWorkerStop) {
      moreItems.push({
        id: 'stop',
        label: copy('停机', 'Stop'),
        testId: `orch-stop-${worker.dispatchId}`,
        disabled: isBusy,
        onClick: () => openAccordion({ kind: 'confirm-stop', dispatchId: worker.dispatchId }),
      })
    }
    if (run.coordinatorWorkspaceId && onOpenCoordinatorWorkspace) {
      moreItems.push({
        id: 'open-coord',
        label: copy('打开领队工作区', 'Open Coordinator Workspace'),
        testId: `orch-worker-open-coord-${worker.dispatchId}`,
        disabled: isBusy,
        onClick: () => onOpenCoordinatorWorkspace(run.coordinatorWorkspaceId!, run),
      })
    }
    if (worker.ticketKey && onViewTicketKey) {
      moreItems.push({
        id: 'view-ticket',
        label: copy('查看工单', 'View Ticket'),
        testId: `orch-worker-view-ticket-${worker.dispatchId}`,
        disabled: isBusy,
        onClick: () => onViewTicketKey(worker.ticketKey!),
      })
    }

    return (
      <article
        key={item.id}
        className={`ms-wr-row ms-wr-worker-card${isFocused ? ' is-focused' : ''}`}
        data-testid={`orch-worker-${worker.dispatchId}`}
        data-state={effectiveState}
        data-tier={String(item.tier)}
        data-focused={isFocused ? 'true' : undefined}
      >
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            {worker.ticketKey && <span className="ms-wr-key ms-pixel-num">#{worker.ticketKey}</span>}
            <span className="ms-wr-title" title={worker.taskTitle || worker.dispatchId}>
              {worker.taskTitle || worker.dispatchId}
            </span>
          </div>
          <div className="ms-wr-badges">
            <span className="ms-wr-pill is-meta">{worker.isChatWorker ? 'Chat' : 'CLI'}</span>
            <span className={`ms-wr-pill ${stateToneClass(effectiveState)}`}>
              {stateLabel(effectiveState, isZh)}
            </span>
          </div>
        </div>

        <div className="ms-wr-meta">
          <span className="ms-wr-meta-text" title={metaText}>{metaText}</span>
        </div>

        <div className="ms-wr-actions">
          {inlineActions.map((act) => (
            <button
              key={act.id}
              type="button"
              className={`ms-btn ${act.variant === 'outline' ? 'is-outline' : 'is-ghost'} ms-wr-btn`}
              data-testid={act.testId}
              disabled={act.disabled}
              onClick={act.onClick}
            >
              {act.label}
            </button>
          ))}
          <CardMoreMenu
            items={moreItems}
            testId={`orch-worker-more-${worker.dispatchId}`}
            ariaLabel={copy('更多 Worker 操作', 'More worker actions')}
          />
        </div>

        {renderWorkerReadInline(worker.dispatchId)}
        {renderWorkerGuideInline(run.runId, worker.dispatchId)}
        {renderConfirmStopInline(worker.dispatchId)}
      </article>
    )
  }

  const renderHistoryRunCard = (item: UnifiedHistoryRunItem) => {
    const { run } = item
    const totalTasks = run.counts?.totalTasks ?? 0
    const completedTasks = run.counts?.completedTasks ?? 0
    const failedTasks = run.counts?.failedTasks ?? 0
    const metaText = [
      copy('已完结编排', 'Completed run'),
      totalTasks > 0 ? `${completedTasks}/${totalTasks}` : '',
      failedTasks > 0 ? copy(`${failedTasks} 失败`, `${failedTasks} failed`) : '',
    ].filter(Boolean).join(' · ')

    return (
      <article
        key={item.id}
        className="ms-wr-row ms-wr-history-run"
        data-testid={`orch-run-${run.runId}`}
        data-tier="4"
      >
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            <span className="ms-wr-title" title={run.objective}>{run.objective}</span>
          </div>
          <div className="ms-wr-badges">
            <span className={`ms-wr-pill ${failedTasks > 0 ? 'is-danger' : 'is-muted'}`}>
              {failedTasks > 0 ? copy('含失败', 'Has failures') : copy('已完结', 'Settled')}
            </span>
          </div>
        </div>
        <div className="ms-wr-meta">
          <span className="ms-wr-meta-text" title={metaText}>{metaText}</span>
        </div>
      </article>
    )
  }

  const renderActiveItem = (item: UnifiedActiveItem) => {
    switch (item.kind) {
      case 'gate': return renderGateCard(item)
      case 'ticket': return renderTicketCard(item)
      case 'run': return renderRunStrip(item)
      case 'worker': return renderWorkerCard(item)
    }
  }

  const renderHistoryItem = (item: UnifiedHistoryItem) => {
    if (item.kind === 'ticket') return renderTicketCard(item)
    return renderHistoryRunCard(item)
  }

  const isRefreshing = loading || orchLoading
  const showInitialSkeleton = !snapshot && !orchestration && isRefreshing && !loadError && !orchLoadError
  const showOrchUnavailable = Boolean(
    orchestration
    && orchestration.available === false
    && (activeFilter === 'orchestration' || stream.hasOrchestrationIntent),
  )

  const handleSmartBoardCta = () => {
    if (boardOpenCount > 0) {
      if (onGoBoardDispatch) onGoBoardDispatch()
      else onGoDispatch?.()
    } else if (onStartNewDemand) {
      onStartNewDemand()
    } else {
      onGoDispatch?.()
    }
  }

  const hasVisibleActive = stream.primaryItems.length > 0 || stream.doneItems.length > 0
  const hasVisibleHistory = stream.historyItems.length > 0
  const isCompletelyEmpty = !hasVisibleActive && !hasVisibleHistory
  const smartDispatchCtaLabel = boardOpenCount > 0
    ? t('wr.goBoardDispatch', '去看板派发', 'Go to Board')
    : t('wr.startNewDemand', '发起新需求', 'Start New Demand')
  const hasSmartBoardAction = Boolean(onGoBoardDispatch || onStartNewDemand || onGoDispatch)

  return (
    <section className="ms-wr-root" data-feature-tab="workroute" data-testid="workroute-root">
      {/* FS-19：28px 单行工具条（左分段 全部 | 需处理 [N] | 编排，右 28×28 并行刷新钮） */}
      <div className="ms-wr-toolbar" data-testid="workroute-toolbar">
        <div
          className="ms-segmented-group ms-wr-filter-bar"
          role="tablist"
          aria-label={copy('运行态过滤', 'WorkRoute filter')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'all'}
            className={`ms-seg-btn${activeFilter === 'all' ? ' is-active' : ''}`}
            data-testid="workroute-filter-all"
            onClick={() => setFilter('all')}
          >
            {t('wr.filter.all', '全部', 'All')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'attention'}
            className={`ms-seg-btn${activeFilter === 'attention' ? ' is-active' : ''}`}
            data-testid="workroute-filter-attention"
            onClick={() => setFilter('attention')}
          >
            <span>{t('wr.filter.attention', '需处理', 'Attention')}</span>
            {stream.urgency.totalAttention > 0 && (
              <span className="ms-tab-count" data-testid="workroute-filter-attention-count">
                {stream.urgency.totalAttention > 99 ? '99+' : stream.urgency.totalAttention}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'orchestration'}
            className={`ms-seg-btn${activeFilter === 'orchestration' ? ' is-active' : ''}`}
            data-testid="workroute-filter-orchestration"
            onClick={() => setFilter('orchestration')}
          >
            {t('wr.filter.orchestration', '编排', 'Runs')}
          </button>
        </div>

        {onRefresh && (
          <button
            type="button"
            className="ms-btn is-icon ms-wr-refresh-btn"
            data-testid="workroute-refresh-btn"
            aria-label={t('wr.refresh', '刷新', 'Refresh')}
            title={t('wr.refresh', '刷新', 'Refresh')}
            aria-busy={isRefreshing}
            disabled={isRefreshing}
            onClick={onRefresh}
          >
            {isRefreshing ? <span className="ms-spinner" aria-hidden="true" /> : <Icon name="refresh-cw" size={16} />}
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

      {/* W-27：workroute 与 orchestration 独立报错，互不遮蔽 */}
      {loadError && (
        <Callout
          tone="danger"
          title={t('wr.loadErrorTitle', '读取失败', 'Failed to load')}
          testId="workroute-error"
          action={{
            label: t('wr.retry', '重试', 'Retry'),
            onAction: () => (onRetryWorkRoute ?? onRefresh)?.(),
            testId: 'workroute-retry-btn',
          }}
        >
          {loadError}
        </Callout>
      )}

      {orchLoadError && (
        <Callout
          tone="danger"
          title={copy('读取编排运行失败', 'Failed to load orchestration runs')}
          testId="orch-error"
          action={{
            label: t('wr.retry', '重试', 'Retry'),
            onAction: () => (onRetryOrchestration ?? onRefresh)?.(),
            testId: 'orch-retry-btn',
          }}
        >
          {orchLoadError}
        </Callout>
      )}

      {snapshot && snapshot.liveStatusAvailable === false && (
        <div className="ms-wr-banner-host">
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

      {showOrchUnavailable && (
        <div className="ms-wr-banner-host">
          <Callout
            tone="warning"
            variant="bar"
            testId="orch-unavailable"
            title={copy('编排状态暂不可用', 'Orchestration status unavailable')}
          >
            {copy(
              '当前环境暂无法读取编排运行，请确认本机编排环境就绪后重试。',
              'Unable to read orchestration runs in this environment. Check your local setup and retry.',
            )}
          </Callout>
        </div>
      )}

      {showInitialSkeleton ? (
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
      ) : loadError && !snapshot && !orchestration ? null : isCompletelyEmpty ? (
        activeFilter === 'orchestration' ? (
          <div className="ms-wr-empty" data-testid="orch-empty">
            <strong className="ms-wr-empty-title">
              {t('orch.emptyTitle', '还没有编排运行', 'No orchestration runs yet')}
            </strong>
            <p className="ms-muted-text ms-wr-empty-text">
              {t(
                'orch.emptyDesc',
                '可在「地图」页点击「编排此图」拉起领队 Chat 并行推进多张工单。',
                'Use "Orchestrate Map" in Map to launch a Coordinator Chat.',
              )}
            </p>
            {onGoMap && (
              <div className="ms-action-row">
                <button
                  type="button"
                  className="ms-btn is-primary"
                  data-testid="orch-go-map-btn"
                  onClick={onGoMap}
                >
                  {t('orch.goMap', '去地图编排', 'Go to Map')}
                </button>
              </div>
            )}
          </div>
        ) : activeFilter === 'attention' ? (
          <div className="ms-wr-empty" data-testid="workroute-empty-attention">
            <strong className="ms-wr-empty-title">
              {copy('当前无需人工处理', 'Nothing needs your attention')}
            </strong>
            <p className="ms-muted-text ms-wr-empty-text">
              {copy(
                '暂无待裁决 Gate、阻塞或等待输入的会话。',
                'No pending decision gates, blocked, or waiting sessions right now.',
              )}
            </p>
            {stream.totalUnfilteredItems > 0 && (
              <div className="ms-action-row">
                <button
                  type="button"
                  className="ms-btn is-outline"
                  data-testid="workroute-view-all-btn"
                  onClick={() => setFilter('all')}
                >
                  {copy('查看全部', 'View all')}
                </button>
              </div>
            )}
          </div>
        ) : (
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
            {hasSmartBoardAction && (
              <div className="ms-action-row">
                <button
                  type="button"
                  className="ms-btn is-primary"
                  data-testid="workroute-go-dispatch-btn"
                  data-empty-branch={boardOpenCount > 0 ? 'board-dispatch' : 'new-demand'}
                  onClick={handleSmartBoardCta}
                >
                  {smartDispatchCtaLabel}
                </button>
              </div>
            )}
          </div>
        )
      ) : (
        <>
          {stream.primaryItems.length > 0 && (
            <div className="ms-wr-list" data-testid="workroute-list">
              {stream.primaryItems.map(renderActiveItem)}
              {!stream.collapseDone && stream.doneItems.map(renderActiveItem)}
            </div>
          )}

          {stream.primaryItems.length === 0 && stream.doneItems.length > 0 && (
            <div className="ms-wr-list" data-testid="workroute-list">
              {stream.doneItems.map(renderActiveItem)}
            </div>
          )}

          {stream.collapseDone && stream.doneItems.length > 0 && (
            <section className="ms-wr-collapsible-section" data-testid="workroute-done-section">
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn ms-wr-section-toggle"
                data-testid="workroute-done-toggle"
                aria-expanded={doneExpanded}
                onClick={() => setDoneExpanded((prev) => !prev)}
              >
                <Icon name={doneExpanded ? 'chevron-down' : 'chevron-right'} size={16} />
                <span>{copy('已完成', 'Done')}</span>
                <span className="ms-tab-count">{stream.doneItems.length}</span>
              </button>
              {doneExpanded && (
                <div className="ms-wr-list" data-testid="workroute-done-list">
                  {stream.doneItems.map(renderActiveItem)}
                </div>
              )}
            </section>
          )}

          {!hasVisibleActive && hasVisibleHistory && (
            <div className="ms-wr-empty is-compact" data-testid={activeFilter === 'orchestration' ? 'orch-no-active' : 'workroute-no-active'}>
              <p className="ms-muted-text ms-wr-empty-text">
                {activeFilter === 'orchestration'
                  ? copy('当前没有进行中的编排运行。', 'No active orchestration runs right now.')
                  : copy('当前没有进行中的工单会话。', 'No active sessions right now.')}
              </p>
              {activeFilter === 'orchestration' && onGoMap && (
                <div className="ms-action-row">
                  <button
                    type="button"
                    className="ms-btn is-outline"
                    data-testid="orch-go-map-btn"
                    onClick={onGoMap}
                  >
                    {t('orch.goMap', '去地图编排', 'Go to Map')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tier 4 底部唯一折叠区「历史与陈旧 (N)」（合并 stale 单票与已完结编排 Run） */}
          {hasVisibleHistory && (
            <section className="ms-wr-collapsible-section" data-testid="workroute-history-section">
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn ms-wr-section-toggle"
                data-testid="workroute-history-toggle"
                aria-expanded={historyExpanded}
                onClick={() => setHistoryExpanded((prev) => !prev)}
              >
                <Icon name={historyExpanded ? 'chevron-down' : 'chevron-right'} size={16} />
                <span>{t('wr.historySection', '历史与陈旧', 'History & Stale')}</span>
                <span className="ms-tab-count">{stream.historyItems.length}</span>
              </button>
              {historyExpanded && (
                <div className="ms-wr-list ms-wr-history-list" data-testid="workroute-history-list">
                  {stream.historyItems.map(renderHistoryItem)}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </section>
  )
}
