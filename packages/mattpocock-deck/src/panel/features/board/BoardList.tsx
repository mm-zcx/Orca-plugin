/**
 * src/panel/features/board/BoardList.tsx —— 任务板卡片列表（三态：骨架 / 空态 / 卡片 + FS-22 行内 4 运行态轻接管）
 */

import type { AgentCatalogData, WorkRouteState, WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { Icon } from '../../shared/icons.js'
import { SplitDispatchButton } from '../../shared/SplitDispatchButton.js'
import type {
  CardRuntimeInfo,
  DeliverPromptOptions,
  DeliverWorktreeMeta,
  PromptDeliveryOutcome,
  TicketWorktreeActionInput,
} from '../../shell/feature-props.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import { remoteIssueUrlOf } from '../../shell/uri-utils.js'
import {
  buildTicketPromptActions,
  type BoardItem,
} from './board-model.js'

export interface BoardListProps {
  readonly items: readonly BoardItem[]
  readonly hasSnapshot: boolean
  /** 当前工作区快照内全部工单数（用于区分「筛选无匹配」与「工作区真空」）。 */
  readonly totalWorkspaceItems?: number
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
  readonly onStartNewDemand?: () => void
  readonly onClearFilters: () => void
  readonly liveTicketStates?: ReadonlyMap<string, WorkRouteState>
  readonly liveTicketRuntimeMap?: ReadonlyMap<string, CardRuntimeInfo>
  readonly onTakeoverTicketRuntime?: (info: CardRuntimeInfo) => Promise<void>
  readonly hasDispatchDraft?: (actionKey: string) => boolean
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly onTicketWorktree?: (input: TicketWorktreeActionInput) => Promise<PromptDeliveryOutcome>
  readonly agentCatalog?: AgentCatalogData | null
}

function lookupKeyed<T>(map: ReadonlyMap<string, T> | undefined, rawKey: string): T | null {
  if (!map) return null
  const direct = map.get(rawKey)
  if (direct !== undefined) return direct
  const stripped = rawKey.trim().replace(/^#/, '')
  if (!stripped) return null
  const normalized = /^\d+$/.test(stripped) ? String(Number(stripped)) : stripped.toLowerCase()
  return map.get(stripped) ?? map.get(normalized) ?? null
}

export function BoardList({
  items,
  hasSnapshot,
  totalWorkspaceItems = 0,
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
  onStartNewDemand,
  onClearFilters,
  liveTicketStates,
  liveTicketRuntimeMap,
  onTakeoverTicketRuntime,
  hasDispatchDraft,
  workspaceOverride,
  worktreeMeta,
  onTicketWorktree,
  agentCatalog = null,
}: BoardListProps) {
  const isZh = locale !== 'en'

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

  // FS-14：统一空态 —— 筛选无匹配（主「清除筛选」+ 次「新建」）vs 工作区真空（主「发起新需求」+ 次「手动建票」）
  if (items.length === 0) {
    if (loadError) return null
    const isFilteredEmpty = hasSnapshot && totalWorkspaceItems > 0
    const emptyTitle = isFilteredEmpty ? tr('list.emptyFilteredTitle') : tr('list.emptyWorkspaceTitle')
    const emptyDesc = isFilteredEmpty ? tr('list.emptyFilteredDesc') : tr('list.emptyWorkspaceDesc')
    return (
      <div
        className="ms-empty-state ms-board-empty"
        data-testid="board-empty"
        data-empty-kind={isFilteredEmpty ? 'filtered' : 'workspace'}
      >
        <strong className="ms-board-empty-title">{emptyTitle}</strong>
        <p className="ms-muted-text">{emptyDesc}</p>
        <div className="ms-action-row">
          {isFilteredEmpty ? (
            <>
              <button
                type="button"
                className="ms-btn is-outline"
                data-testid="board-empty-clear-btn"
                onClick={onClearFilters}
              >
                {tr('list.filterClear')}
              </button>
              <button
                type="button"
                className="ms-btn"
                data-testid="board-empty-new-btn"
                onClick={onStartNewDemand ?? onOpenCreate}
              >
                {isZh ? '新建' : 'New'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="ms-btn is-outline"
                data-testid="board-empty-start-demand-btn"
                onClick={onStartNewDemand ?? onOpenCreate}
              >
                {tr('wr.startNewDemand')}
              </button>
              <button
                type="button"
                className="ms-btn"
                data-testid="board-empty-create-btn"
                onClick={onOpenCreate}
              >
                {isZh ? '手动建票' : 'Manual ticket'}
              </button>
            </>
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
        const liveState = lookupKeyed(liveTicketStates, item.key)
        const runtimeInfo = lookupKeyed(liveTicketRuntimeMap, item.key)
        const hasDraft = Boolean(hasDispatchDraft?.(actionKey))
        const remoteIssueUrl = remoteIssueUrlOf(item.url)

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
                <span className={`ms-pixel-badge ${item.state === 'open' ? 'is-open' : 'is-muted-state'}`}>
                  {item.state === 'open' && <span className="ms-badge-dot is-info" aria-hidden="true" />}
                  {item.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
                </span>
              </div>

              <div className="ms-board-card-stats">
                {runtimeInfo && (
                  <button
                    type="button"
                    className="ms-runtime-pill"
                    data-testid={`ticket-runtime-${item.key}`}
                    data-runtime-state={runtimeInfo.state}
                    title={isZh ? '点击定位或接管当前运行态会话' : 'Click to focus or take over active runtime session'}
                    onClick={(e) => {
                      e.stopPropagation()
                      void onTakeoverTicketRuntime?.(runtimeInfo)
                    }}
                  >
                    <span
                      className={`ms-badge-dot is-runtime-${runtimeInfo.state}${runtimeInfo.state === 'gate' || runtimeInfo.state === 'working' ? ' is-pulse' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{tr(`wr.runtime.${runtimeInfo.state}`)}</span>
                  </button>
                )}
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
                    runtimeInfo={runtimeInfo}
                    onTakeoverRuntime={onTakeoverTicketRuntime}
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
                  />
                )}
                {isContainer && onOpenMapV2 && (
                  <button
                    type="button"
                    className={`ms-btn ${item.kind === 'map' ? 'is-map-v2' : 'is-spec-v2'}`}
                    data-testid="open-map-v2-btn"
                    data-container-key={containerKey}
                    title={locale === 'zh' ? '在地图卡片墙打开' : 'Open in Map Card Wall'}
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
