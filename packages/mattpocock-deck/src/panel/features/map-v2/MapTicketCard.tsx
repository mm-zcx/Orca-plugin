/**
 * src/panel/features/map-v2/MapTicketCard.tsx —— 探索地图子票卡片（FS-14 整卡可点去冗余详情钮 + FS-22 行内 4 运行态轻接管）
 *
 * 零 JS 测量约定：严禁调用几何读取或写回元素尺寸；
 * 所有宽度适配、状态色阶与多列网格排版完全由语义类名与 Design Token 驱动。
 */

import * as React from 'react'

import type { AgentCatalogData, WorkRouteState, WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import { SplitDispatchButton } from '../../shared/SplitDispatchButton.js'
import { Callout } from '../../shared/Callout.js'
import type { CardRuntimeInfo, DeliverWorktreeMeta } from '../../shell/feature-props.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { IssueCardProps, TicketCardFacts } from './model/index.js'

export interface MapTicketCardProps {
  readonly card: IssueCardProps
  readonly facts: TicketCardFacts
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly lit: boolean
  readonly onFocusBlocker?: (blockerCardId: string | null) => void
  readonly liveState?: WorkRouteState | null
  readonly runtimeInfo?: CardRuntimeInfo | null
  readonly onTakeoverRuntime?: (info: CardRuntimeInfo) => Promise<void>
  readonly hasDraft?: boolean
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly agentCatalog?: AgentCatalogData | null
}

function resolveTagColorHex(
  rawColor: string | undefined,
  colorOf: Record<string, string> | null | undefined,
  label: string,
): string {
  const direct = normalizeColor(rawColor)
  if (direct) return `#${direct}`
  const mapped = colorOf ? normalizeColor(colorOf[label]) : null
  return mapped ? `#${mapped}` : 'var(--ms-primary)'
}

export function MapTicketCard({
  card,
  facts,
  locale,
  tr,
  lit,
  onFocusBlocker,
  liveState = null,
  runtimeInfo = null,
  onTakeoverRuntime,
  hasDraft = false,
  worktreeMeta = null,
  workspaceOverride = null,
  agentCatalog = null,
}: MapTicketCardProps) {
  const isZh = locale !== 'en'
  const isClosed = Boolean(card.closed)
  const actionDisabled = Boolean(card.actionGate?.disabled)
  const actionTip = card.actionGate?.tip || ''
  const actionLabel = tr(`card.act.${card.action || 'execute'}`)
  const rowKey = facts.rowKey || facts.noText.replace(/^#/, '') || 'item'

  const statusBadgeClass = isClosed
    ? 'ms-pixel-badge'
    : facts.status === 'ready'
      ? 'ms-pixel-badge is-ready'
      : facts.status === 'doing'
        ? 'ms-pixel-badge is-spec'
        : 'ms-pixel-badge is-blocked'

  const statusText = isClosed
    ? tr('card.closedSeal')
    : facts.status === 'ready'
      ? tr('card.pickReady')
      : facts.status === 'doing'
        ? tr('card.doing')
        : tr('card.blockedCount')

  const extraItems = [
    {
      id: 'copy-link',
      label: tr('card.copyLink'),
      testId: `map-v2-card-copy-${rowKey}`,
      onClick: () => card.onCopy?.(),
    },
    {
      id: 'open-source',
      label: tr('card.openLink'),
      testId: `map-v2-card-open-source-${rowKey}`,
      onClick: () => card.onOpen?.(),
    },
  ]

  return (
    <article
      id={card.cardId ?? undefined}
      className={`ms-pixel-card ms-map-card is-${facts.status}${isClosed ? ' is-closed' : ''}${lit ? ' is-lit' : ''}`}
      data-testid={`map-v2-card-${rowKey}`}
      data-ticket-key={rowKey}
      data-ticket-status={facts.status}
      data-ticket-action={card.action || 'execute'}
      data-lit={lit ? '1' : '0'}
      onClick={() => card.onCard?.()}
    >
      <div className="ms-pixel-card-hd ms-map-card-hd">
        <div className="ms-map-card-hd-leading">
          {card.noText && (
            <span className="ms-pixel-num ms-map-card-no" data-testid={`map-v2-card-no-${rowKey}`}>
              {card.noText}
            </span>
          )}
          {card.bugCorner && (
            <span className="ms-pixel-chip is-bug" data-testid={`map-v2-card-bug-${rowKey}`}>
              {tr('card.bug')}
            </span>
          )}
          <span className={statusBadgeClass} data-testid={`map-v2-card-status-${rowKey}`}>
            {!isClosed && <span className={`ms-badge-dot is-${facts.status}`} aria-hidden="true" />}
            {statusText}
          </span>
        </div>

        <div className="ms-map-card-hd-trailing">
          {runtimeInfo && (
            <button
              type="button"
              className="ms-runtime-pill"
              data-testid={`map-v2-card-runtime-${rowKey}`}
              data-runtime-state={runtimeInfo.state}
              title={isZh ? '点击定位或接管当前运行态会话' : 'Click to focus or take over active runtime session'}
              onClick={(e) => {
                e.stopPropagation()
                void onTakeoverRuntime?.(runtimeInfo)
              }}
            >
              <span
                className={`ms-badge-dot is-runtime-${runtimeInfo.state}${runtimeInfo.state === 'gate' || runtimeInfo.state === 'working' ? ' is-pulse' : ''}`}
                aria-hidden="true"
              />
              <span>{tr(`wr.runtime.${runtimeInfo.state}`)}</span>
            </button>
          )}
          {card.claimedBy && (
            <span className="ms-pixel-chip" data-testid={`map-v2-card-claimed-${rowKey}`}>
              {tr('card.claimedBy', { n: card.claimedBy })}
            </span>
          )}
          {card.updatedText && (
            <span className="ms-pixel-num">
              {tr('card.updated', { n: card.updatedText })}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        className="ms-pixel-card-title ms-map-card-title-btn"
        data-testid={`map-v2-card-open-${rowKey}`}
        onClick={(e) => {
          e.stopPropagation()
          card.onCard?.()
        }}
      >
        {card.title || card.noText}
      </button>

      {Array.isArray(card.tags) && card.tags.length > 0 && (
        <div className="ms-map-card-tags">
          {card.tags.map((tag, idx) => {
            const labelText = tag.text || ''
            if (!labelText) return null
            const dotColor = resolveTagColorHex(tag.color, card.colorOf, labelText)
            return (
              <span key={`${labelText}-${idx}`} className="ms-pixel-chip ms-map-tag">
                <span
                  className="ms-label-dot"
                  aria-hidden="true"
                  style={{ background: dotColor }}
                />
                <span>{labelText}</span>
              </span>
            )
          })}
        </div>
      )}

      {card.blockedBy && (
        <Callout
          tone="warning"
          variant="bar"
          icon={null}
          className="ms-map-blocked-seal"
          testId={`map-v2-card-blocked-${rowKey}`}
        >
          <button
            type="button"
            className="ms-map-blocked-seal-btn"
            onClick={(e) => {
              e.stopPropagation()
              onFocusBlocker?.(card.blockedBy?.cardId ?? null)
            }}
            title={card.blockedBy.title || undefined}
          >
            <span>{tr('card.blockedSeal', { n: `#${card.blockedBy.no || ''}` })}</span>
            {card.blockedBy.title && <span className="ms-map-seal-title"> {card.blockedBy.title}</span>}
          </button>
        </Callout>
      )}

      {card.blocksChip && (
        <div
          className="ms-map-blocks-chip"
          data-testid={`map-v2-card-blocks-${rowKey}`}
        >
          <span>{tr('card.blockerIs')}</span>
          <span>{`#${card.blocksChip.no || ''}`}</span>
          {card.blocksChip.title && (
            <span className="ms-map-ellipsis-text">
              {card.blocksChip.title}
            </span>
          )}
        </div>
      )}

      <div
        className="ms-map-card-actions"
        onClick={(e) => e.stopPropagation()}
      >
        <SplitDispatchButton
          variant="outline"
          label={actionLabel}
          locale={locale}
          primaryTestId={`map-v2-card-main-${rowKey}`}
          caretTestId={`map-v2-card-caret-${rowKey}`}
          menuTestId={`map-v2-card-menu-${rowKey}`}
          ticketKey={rowKey}
          worktreeMeta={worktreeMeta}
          disabled={actionDisabled}
          title={actionTip || actionLabel}
          liveState={liveState}
          runtimeInfo={runtimeInfo}
          onTakeoverRuntime={onTakeoverRuntime}
          hasDraft={hasDraft}
          workspaceOverride={workspaceOverride}
          installedAgents={agentCatalog?.available ? agentCatalog.agents : []}
          defaultAgent={agentCatalog?.defaultAgent}
          effectiveAgent={agentCatalog?.effectiveAgent}
          effectiveSource={agentCatalog?.effectiveSource}
          extraItems={extraItems}
          onQuickDispatch={() => {
            if (!actionDisabled) card.onMain?.()
          }}
          onForceNewTerminal={() => {
            if (!actionDisabled) card.onNew?.()
          }}
          onDispatchWithAgent={card.onDispatchWithAgent
            ? (chosenAgent) => {
                if (!actionDisabled) card.onDispatchWithAgent?.(chosenAgent)
              }
            : undefined}
          onTicketWorktree={card.onWorktree
            ? (wtOpts) => {
                if (!actionDisabled) card.onWorktree?.(wtOpts)
              }
            : undefined}
          onConfirmDispatch={() => {
            if (!actionDisabled) (card.onConfirm ?? card.onMain)?.()
          }}
        />
      </div>
    </article>
  )
}
