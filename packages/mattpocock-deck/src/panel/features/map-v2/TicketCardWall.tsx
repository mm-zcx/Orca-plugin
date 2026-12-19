/**
 * src/panel/features/map-v2/TicketCardWall.tsx —— 纯 CSS Grid 零抖动卡片墙与阻塞源平滑定位
 *
 * 严格按照 `model.cards.sequence`（open 接 closed，由 `orderTicketBoard` 排出：在办 → 可接 → 被挡 → 已完成）
 * 顺序渲染每张卡片；严禁在组件内执行任何 JS 布局测量或写回元素尺寸。
 */

import * as React from 'react'

import type { AgentCatalogData, WorkRouteState, WorkspaceDispatchOverride } from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import type { CardRuntimeInfo, DeliverWorktreeMeta } from '../../shell/feature-props.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { MapTicketCard } from './MapTicketCard.js'
import type { MapDetailPageModel, TicketCardFacts } from './model/index.js'

export interface TicketCardWallProps {
  readonly model: MapDetailPageModel
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly liveTicketStates?: ReadonlyMap<string, WorkRouteState>
  readonly liveTicketRuntimeMap?: ReadonlyMap<string, CardRuntimeInfo>
  readonly onTakeoverTicketRuntime?: (info: CardRuntimeInfo) => Promise<void>
  readonly hasDispatchDraft?: (actionKey: string) => boolean
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly agentCatalog?: AgentCatalogData | null
}

function lookupKeyed<T>(map: ReadonlyMap<string, T> | undefined, rawKey: string): T | null {
  if (!map || !rawKey) return null
  const direct = map.get(rawKey)
  if (direct !== undefined) return direct
  const stripped = rawKey.trim().replace(/^#/, '')
  if (!stripped) return null
  const normalized = /^\d+$/.test(stripped) ? String(Number(stripped)) : stripped.toLowerCase()
  return map.get(stripped) ?? map.get(normalized) ?? null
}

export function TicketCardWall({
  model,
  locale,
  tr,
  liveTicketStates,
  liveTicketRuntimeMap,
  onTakeoverTicketRuntime,
  hasDispatchDraft,
  worktreeMeta = null,
  workspaceOverride,
  agentCatalog = null,
}: TicketCardWallProps) {
  const [litCardId, setLitCardId] = React.useState<string | null>(null)

  const orderedFacts: TicketCardFacts[] = React.useMemo(
    () => model.board.open.concat(model.board.closed),
    [model.board.open, model.board.closed],
  )

  const handleFocusBlocker = React.useCallback((blockerCardId: string | null) => {
    if (!blockerCardId) return
    setLitCardId((prev) => {
      const next = prev === blockerCardId ? null : blockerCardId
      if (next && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const target = document.getElementById(next)
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        }
      }
      return next
    })
  }, [])

  if (model.feed.empty || model.cards.sequence.length === 0) {
    return (
      <div className="ms-empty-state ms-map-empty-wall" data-testid="map-v2-empty-wall">
        <span className="ms-muted-text ms-map-empty-text">
          {tr(model.profile.kind === 'spec' ? 'map.specSubCount' : 'map.subCount', { n: 0, c: 0 })}
        </span>
      </div>
    )
  }

  return (
    <div
      className="ms-map-wall"
      data-testid="map-v2-wall"
      data-card-count={String(model.cards.sequence.length)}
    >
      {model.cards.sequence.map((card, idx) => {
        const facts = orderedFacts[idx]
        if (!facts) return null
        const reactKey = card.cardId || facts.rowKey || String(idx)
        const ticketKey = facts.rowKey || (facts.number !== null ? String(facts.number) : '')
        const actionKey = `map:${ticketKey}:${facts.action}`
        return (
          <MapTicketCard
            key={reactKey}
            card={card}
            facts={facts}
            locale={locale}
            tr={tr}
            lit={Boolean(card.cardId && litCardId === card.cardId)}
            onFocusBlocker={handleFocusBlocker}
            liveState={lookupKeyed(liveTicketStates, ticketKey)}
            runtimeInfo={lookupKeyed(liveTicketRuntimeMap, ticketKey)}
            onTakeoverRuntime={onTakeoverTicketRuntime}
            hasDraft={Boolean(hasDispatchDraft?.(actionKey))}
            worktreeMeta={worktreeMeta}
            workspaceOverride={workspaceOverride}
            agentCatalog={agentCatalog}
          />
        )
      })}
    </div>
  )
}
