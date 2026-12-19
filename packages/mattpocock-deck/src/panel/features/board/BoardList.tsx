/**
 * src/panel/features/board/BoardList.tsx —— 任务板卡片列表（类型只留 6 px 点，动作收敛；三态：骨架 / 空态 / 卡片）
 */

import type { AgentCatalogData, WorkRouteState, WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { Icon } from '../../shared/icons.js'
import { SplitDispatchButton } from '../../shared/SplitDispatchButton.js'
import type { DeliverPromptOptions, DeliverWorktreeMeta, TicketWorktreeActionInput } from '../../shell/feature-props.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome } from '../../shell/feature-props.js'
import {
  buildTicketPromptActions,
  type BoardItem,
} from './board-model.js'

export interface BoardListProps {
  readonly items: readonly BoardItem[]
  readonly hasSnapshot: boolean
  readonly loading: boolean
  /** 读取失败时的错误串；有值且列表为空时不画空态（错误由页面顶部的 Callout 说明） */
  readonly loadError?: string | null
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly activeCwd: string
  readonly onSelectTicket: (item: BoardItem) => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly onOpenMapV2?: (item: BoardItem) => void
  readonly onOpenCreate: () => void
  readonly onClearFilters: () => void
  readonly liveTicketStates?: ReadonlyMap<string, WorkRouteState>
  readonly hasDispatchDraft?: (actionKey: string) => boolean
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly onTicketWorktree?: (input: TicketWorktreeActionInput) => Promise<PromptDeliveryOutcome>
  readonly onSaveWorkspaceOverride?: (patch: Partial<WorkspaceDispatchOverride>) => Promise<void>
  readonly onResetWorkspaceOverride?: () => Promise<void>
  readonly agentCatalog?: AgentCatalogData | null
}

export function BoardList({
  items,
  hasSnapshot,
  loading,
  loadError = null,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  onSelectTicket,
  onDeliverPrompt,
  onOpenMapV2,
  onOpenCreate,
  onClearFilters,
  liveTicketStates,
  hasDispatchDraft,
  workspaceOverride,
  worktreeMeta,
  onTicketWorktree,
  onSaveWorkspaceOverride,
  onResetWorkspaceOverride,
  agentCatalog = null,
}: BoardListProps) {
  // 3-20k：首屏加载画三张骨架卡（外形同票卡），不再是「加载中…」文字卡
  if (!hasSnapshot && loading) {
    return (
      <div className="ms-board-ticket-list ms-board-skeleton-list" data-testid="board-loading" role="status" aria-label={tr('list.loading')}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="ms-skeleton ms-board-card" aria-hidden="true">
            <div className="ms-board-card-meta">
              <span className="ms-skeleton-line is-w25" />
              <span className="ms-skeleton-line is-w25" />
            </div>
            <span className="ms-skeleton-line is-title is-w75" />
            <div className="ms-board-card-meta">
              <span className="ms-skeleton-line is-w25" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  // 3-20i：空态标题写具体——筛选无匹配 vs 工作区真空；主按钮 32（描边，实心只留工具栏「新建」那一颗）
  if (items.length === 0) {
    if (loadError) return null
    const emptyTitle = hasSnapshot ? tr('list.emptyFilteredTitle') : tr('list.emptyWorkspaceTitle')
    const emptyDesc = hasSnapshot ? tr('list.emptyFilteredDesc') : tr('list.emptyWorkspaceDesc')
    return (
      <div className="ms-empty-state ms-board-empty" data-testid="board-empty">
        <strong className="ms-board-empty-title">{emptyTitle}</strong>
        <p className="ms-muted-text">{emptyDesc}</p>
        <div className="ms-action-row">
          <button type="button" className="ms-btn is-outline" onClick={onOpenCreate}>
            {tr('list.emptyCreate')}
          </button>
          {hasSnapshot && (
            <button type="button" className="ms-btn" onClick={onClearFilters}>
              {tr('list.filterClear')}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="ms-board-ticket-list" data-testid="board-ticket-list">
      {items.map((item) => {
        const actions = buildTicketPromptActions(item, locale, renderPrompt)
        const primary = actions[0]
        // 3-20e：类型色只留在 6 px 点上，卡片四边与左边条都不再着色
        const kindBadgeCls = item.kind === 'map'
          ? 'ms-pixel-badge is-kind is-map'
          : item.kind === 'spec'
            ? 'ms-pixel-badge is-kind is-spec'
            : 'ms-pixel-badge'
        const kindLabel = item.kind === 'map'
          ? tr('card.map')
          : item.kind === 'spec'
            ? tr('list.specChip')
            : `#${item.key}`

        const semanticTitle = `[#${item.key}] ${item.title}`
        const isContainer = item.kind === 'map' || item.kind === 'spec'
        const containerKey = item.id || (item.effortId ? `${item.effortId}:${item.key}` : item.key)
        const actionKey = primary ? `ticket:${item.key}:${primary.id}` : `ticket:${item.key}`
        const strippedKey = item.key.trim().replace(/^#/, '')
        const normalizedKey = /^\d+$/.test(strippedKey) ? String(Number(strippedKey)) : strippedKey.toLowerCase()
        const liveState = liveTicketStates?.get(item.key) ?? (normalizedKey ? liveTicketStates?.get(normalizedKey) : undefined) ?? null
        const hasDraft = Boolean(hasDispatchDraft?.(actionKey))
        const remoteIssueUrl = typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim())
          ? item.url.trim()
          : undefined

        return (
          <article
            key={item.id}
            className={`ms-pixel-card ms-board-card${item.state === 'closed' ? ' is-closed' : ''}`}
            data-testid={`ticket-card-${item.key}`}
            data-ticket-id={item.id}
            data-ticket-key={item.key}
            data-item-kind={item.kind}
            data-container-kind={isContainer ? item.kind : undefined}
            data-item-state={item.state}
            onClick={() => onSelectTicket(item)}
          >
            <div className="ms-pixel-card-hd">
              <div className="ms-board-card-meta">
                <span className={kindBadgeCls}>
                  {isContainer && <span className={`ms-badge-dot is-${item.kind}`} aria-hidden="true" />}
                  {kindLabel}
                </span>
                {isContainer && (
                  <span className="ms-pixel-num">#{item.key}</span>
                )}
                {item.effortId && (
                  <span className="ms-pixel-chip">{item.effortId}</span>
                )}
                {/* 2-14c / 3-20e：状态徽章中性（secondary 底、无边），语义只在 6 px 点：在办 --ms-info */}
                <span className={`ms-pixel-badge ${item.state === 'open' ? 'is-open' : 'is-muted-state'}`}>
                  {item.state === 'open' && <span className="ms-badge-dot is-info" aria-hidden="true" />}
                  {item.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
                </span>
              </div>

              <div className="ms-board-card-stats">
                {isContainer && item.childTotal > 0 && (
                  <span className="ms-pixel-num">
                    {item.childClosed}/{item.childTotal}
                  </span>
                )}
                {item.isBlocked && (
                  <span className="ms-board-blocked-note" data-testid={`ticket-blocked-${item.key}`}>
                    <span className="ms-badge-dot is-blocked" aria-hidden="true" />
                    {tr('card.blockedBy', { n: item.blockedBy.length })}
                  </span>
                )}
                {item.progressPercent !== null && (
                  <span className="ms-pixel-num">{item.progressPercent}%</span>
                )}
                {item.commentCount > 0 && (
                  <span className="ms-pixel-num ms-board-comment-count" data-testid={`ticket-comments-${item.key}`}>
                    <Icon name="message-circle" size={16} />
                    <span>{item.commentCount}</span>
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              className="ms-board-card-title-btn"
              data-testid={`ticket-open-${item.key}`}
              onClick={(e) => {
                e.stopPropagation()
                onSelectTicket(item)
              }}
            >
              <h3 className="ms-pixel-card-title">{item.title}</h3>
            </button>

            {item.labels.length > 0 && (
              <div className="ms-board-card-labels">
                {item.labels.map((lbl) => (
                  <span key={lbl.name} className="ms-pixel-chip">
                    {lbl.color && (
                      <span
                        className="ms-label-dot"
                        aria-hidden="true"
                        style={{ background: `#${lbl.color}` }}
                      />
                    )}
                    <span>{lbl.name}</span>
                  </span>
                ))}
              </div>
            )}

            {item.assignees.length > 0 && (
              <div className="ms-pixel-num">
                {tr('card.claimedBy', { n: item.assignees.join(', ') })}
              </div>
            )}

            {(primary || (isContainer && onOpenMapV2)) && (
              <div
                className="ms-board-card-actions"
                onClick={(e) => e.stopPropagation()}
              >
                {primary && (
                  <SplitDispatchButton
                    label={primary.label}
                    locale={locale}
                    variant="outline"
                    primaryTestId={`ticket-action-auto-${item.key}`}
                    caretTestId={`ticket-action-caret-${item.key}`}
                    menuTestId={`ticket-action-menu-${item.key}`}
                    promptTemplate={primary.templateId}
                    ticketKey={item.key}
                    worktreeMeta={worktreeMeta}
                    liveState={liveState}
                    hasDraft={hasDraft}
                    workspaceOverride={workspaceOverride}
                    installedAgents={agentCatalog?.available ? agentCatalog.agents : []}
                    defaultAgent={agentCatalog?.defaultAgent}
                    effectiveAgent={agentCatalog?.effectiveAgent}
                    effectiveSource={agentCatalog?.effectiveSource}
                    onDispatchWithAgent={(chosenAgent) => {
                      void onDeliverPrompt(primary.prompt, {
                        mode: 'new-session',
                        strategy: 'new-terminal',
                        agent: chosenAgent,
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                        ticketKey: item.key,
                        actionKey,
                        forceNewTerminal: true,
                        ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                      })
                    }}
                    onQuickDispatch={() => {
                      void onDeliverPrompt(primary.prompt, {
                        mode: 'auto',
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                        ticketKey: item.key,
                        actionKey,
                        ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                      })
                    }}
                    onForceNewTerminal={() => {
                      void onDeliverPrompt(primary.prompt, {
                        mode: 'new-session',
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                        ticketKey: item.key,
                        actionKey,
                        forceNewTerminal: true,
                        ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                      })
                    }}
                    onTicketWorktree={(wtOpts) => {
                      if (onTicketWorktree) {
                        void onTicketWorktree({
                          ticketKey: item.key,
                          title: item.title,
                          prompt: primary.prompt,
                          cwd: activeCwd,
                          actionKey,
                          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                          ...(wtOpts?.createCopy ? { createCopy: true } : {}),
                        })
                        return
                      }
                      void onDeliverPrompt(primary.prompt, {
                        strategy: 'ticket-worktree',
                        mode: 'new-session',
                        label: `[#${item.key}] ${primary.label}`,
                        title: item.title,
                        cwd: activeCwd,
                        ticketKey: item.key,
                        actionKey,
                        ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                        ...(wtOpts?.createCopy ? { createCopy: true } : {}),
                      })
                    }}
                    onConfirmDispatch={() => {
                      void onDeliverPrompt(primary.prompt, {
                        mode: 'auto',
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                        ticketKey: item.key,
                        actionKey,
                        forceConfirm: true,
                        ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
                      })
                    }}
                    onSaveWorkspaceOverride={onSaveWorkspaceOverride}
                    onResetWorkspaceOverride={onResetWorkspaceOverride}
                  />
                )}
                {isContainer && onOpenMapV2 && (
                  <button
                    type="button"
                    className={`ms-btn ${item.kind === 'map' ? 'is-map-v2' : 'is-spec-v2'}`}
                    data-testid="open-map-v2-btn"
                    data-container-key={containerKey}
                    title={locale === 'zh' ? '在探索地图 V2 卡片墙打开' : 'Open in Map V2 Card Wall'}
                    onClick={() => onOpenMapV2(item)}
                  >
                    {tr('card.cardWall')}
                  </button>
                )}
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}
