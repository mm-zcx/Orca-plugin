/**
 * src/panel/features/map-v2/MapProfileHeader.tsx —— 紧凑探索地图 / 规格容器档案头（FS-14 C5 ≤160px）
 *
 * 减噪规则：
 *   - 动作行最多 2 颗显式钮（32px 主动作 + 32px 描边「编排此图」）+ `···`（收拢「查看档案」与「打开来源」）；
 *   - 描述 2 行省略且空时不占位；
 *   - 「同步详情」仅在 `hasFeedAlert` 异常态渲染（常态隐藏，保留 `map-v2-retry-btn` 失败恢复链路）。
 */

import * as React from 'react'

import { Callout } from '../../shared/Callout.js'
import { CardMoreMenu, type CardMoreMenuItem } from '../../shared/CardMoreMenu.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { MapProfile, TicketBoardCounts, TicketFeed } from './model/index.js'

export interface MapProfileHeaderProps {
  readonly profile: MapProfile
  readonly counts: TicketBoardCounts
  readonly feed: TicketFeed
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly liveSyncing: boolean
  readonly feedErrorMessage: string
  readonly feedPartial: boolean
  readonly feedSource: string
  readonly containerActionLabel: string
  readonly hasSourceUrl: boolean
  readonly archived?: boolean
  readonly onRetry: () => void
  readonly onOpenContainerArchive: () => void
  readonly onOpenContainerSource: () => void
  readonly onTriggerContainerAction: () => void
  readonly onOrchestrateMap?: () => void
}

function formatBadgeText(profile: MapProfile): string {
  if (profile.badgeKey === null || profile.badgeKey === undefined) return ''
  return profile.badgeEffortId
    ? `#${profile.badgeEffortId}/${String(profile.badgeKey)}`
    : `#${String(profile.badgeKey)}`
}

export function MapProfileHeader({
  profile,
  counts,
  feed,
  locale,
  tr,
  liveSyncing,
  feedErrorMessage,
  feedPartial,
  feedSource,
  containerActionLabel,
  hasSourceUrl,
  archived = false,
  onRetry,
  onOpenContainerArchive,
  onOpenContainerSource,
  onTriggerContainerAction,
  onOrchestrateMap,
}: MapProfileHeaderProps) {
  const [feedDetailsOpen, setFeedDetailsOpen] = React.useState(false)
  const isSpec = profile.kind === 'spec'
  const badgeText = formatBadgeText(profile)
  const kindText = tr(isSpec ? 'type.spec' : 'type.map')

  const segmentsText = profile.feedSegments
    .map((seg) => tr(seg.key, seg.params))
    .filter(Boolean)
    .join(' · ')

  const feedFailed = Boolean(feedErrorMessage || feed.state === 'failed')
  const hasProfileError = Boolean(profile.errorText)
  const showRetry = Boolean(feedFailed || feedPartial)
  const hasFeedAlert = Boolean(liveSyncing || feedFailed || hasProfileError || feedPartial || feed.capped)

  const moreItems: CardMoreMenuItem[] = []
  if (!archived) {
    moreItems.push({
      id: 'archive',
      label: tr('map.archive'),
      testId: 'map-v2-container-archive-btn',
      title: tr('map.archiveTitle'),
      onClick: onOpenContainerArchive,
    })
  }
  if (hasSourceUrl) {
    moreItems.push({
      id: 'open-source',
      label: tr('card.openLink'),
      testId: 'map-v2-container-open-btn',
      onClick: onOpenContainerSource,
    })
  }

  return (
    <section
      className={`ms-pixel-card ms-map-header ${isSpec ? 'is-spec' : 'is-map'}${archived ? ' is-archived' : ''}`}
      data-testid="map-v2-profile-header"
      data-container-kind={profile.kind}
      data-archived={archived ? '1' : '0'}
    >
      <div className="ms-pixel-card-hd ms-map-header-top">
        <div className="ms-map-header-meta">
          <span
            className={`ms-pixel-badge ms-map-kind-badge ${isSpec ? 'is-spec' : 'is-map'}`}
            data-testid="map-v2-kind-badge"
            data-container-kind={profile.kind}
          >
            <span className={`ms-badge-dot is-${profile.kind}`} aria-hidden="true" />
            {kindText}
          </span>
          {badgeText && (
            <span className="ms-pixel-num ms-map-badge-key" data-testid="map-v2-badge-key">
              {badgeText}
            </span>
          )}
          {archived && (
            <span className="ms-pixel-badge is-archived" data-testid="map-v2-archived-badge">
              {locale === 'zh' ? '已归档' : 'Archived'}
            </span>
          )}
        </div>

        <div className="ms-map-header-actions">
          {!archived ? (
            <>
              <button
                type="button"
                className="ms-btn is-primary"
                data-testid="map-v2-container-action-btn"
                onClick={onTriggerContainerAction}
              >
                {containerActionLabel}
              </button>
              {onOrchestrateMap && counts.total > counts.closed && (
                <button
                  type="button"
                  className="ms-btn is-outline"
                  data-testid="map-v2-orchestrate-btn"
                  onClick={onOrchestrateMap}
                >
                  {locale === 'zh' ? '编排此图' : 'Orchestrate'}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="map-v2-container-archive-btn"
              title={tr('map.archiveTitle')}
              onClick={onOpenContainerArchive}
            >
              {tr('map.archive')}
            </button>
          )}
          {moreItems.length > 0 && (
            <CardMoreMenu
              items={moreItems}
              testId="map-v2-header-more"
              ariaLabel={tr('card.moreActions')}
              title={tr('card.moreActions')}
            />
          )}
        </div>
      </div>

      <h2
        className="ms-pixel-card-title ms-map-header-title"
        data-testid="map-v2-profile-title"
      >
        {profile.title || badgeText}
      </h2>

      {profile.hasDestination && (
        <p
          className="ms-muted-text ms-map-destination"
          data-testid="map-v2-destination"
          title={profile.destination}
        >
          {profile.destination}
        </p>
      )}

      {/* 合并 5 枚统计胶囊与紧凑进度条 */}
      <div className="ms-map-metrics-block">
        <div className="ms-map-counts" data-testid="map-v2-counts">
          <span className="ms-pixel-badge ms-map-count ms-map-count-total" data-testid="map-v2-count-total">
            {locale === 'zh' ? `总计 ${counts.total}` : `Total ${counts.total}`}
          </span>
          <span className="ms-pixel-badge ms-map-count" data-testid="map-v2-count-ready">
            <span className="ms-badge-dot is-ready" aria-hidden="true" />
            {tr('map.grpTakeable', { n: counts.ready })}
          </span>
          <span className="ms-pixel-badge ms-map-count" data-testid="map-v2-count-doing">
            <span className="ms-badge-dot is-doing" aria-hidden="true" />
            {tr('map.grpClaimed', { n: counts.doing })}
          </span>
          <span className="ms-pixel-badge ms-map-count" data-testid="map-v2-count-blocked">
            <span className="ms-badge-dot is-blocked" aria-hidden="true" />
            {tr('map.grpBlocked', { n: counts.blocked })}
          </span>
          <span className="ms-pixel-badge ms-map-count" data-testid="map-v2-count-closed">
            {tr('map.grpClosed', { n: counts.closed })}
          </span>
        </div>

        <div
          className="ms-map-feed-bar"
          data-testid="map-v2-feed-status"
          data-feed-state={feed.state}
          data-feed-source={feedSource}
          data-live-syncing={liveSyncing ? '1' : '0'}
        >
          <span className="ms-pixel-num">{tr('map.progressCap')}</span>
          <div className="ms-map-progress-track" data-testid="map-v2-progress-track">
            <div
              className="ms-map-progress-fill"
              data-testid="map-v2-progress-fill"
              style={{ width: `${profile.progressPercent}%` }}
            />
          </div>
          <span className="ms-pixel-num" data-testid="map-v2-progress-percent">
            {`${profile.progressPercent}%`}
          </span>
        </div>

        {hasFeedAlert && (
          <details
            className="ms-map-feed-details"
            data-testid="map-v2-feed-details"
            open={feedDetailsOpen}
            onToggle={(e) => setFeedDetailsOpen(Boolean((e.currentTarget as HTMLDetailsElement).open))}
          >
            <summary className="ms-map-feed-summary">
              <span>{tr('map.feedDetailsSummary')}</span>
              {liveSyncing && (
                <span className="ms-sync-badge is-loading" data-testid="map-v2-live-syncing">
                  {tr('map.subCountLoading')}
                </span>
              )}
              {feedPartial && !liveSyncing && (
                <span className="ms-sync-badge is-reconnecting" data-testid="map-v2-feed-partial">
                  {locale === 'zh' ? '部分/降级数据' : 'Partial / fallback'}
                </span>
              )}
              {feed.capped && (
                <span className="ms-sync-badge is-reconnecting" data-testid="map-v2-feed-capped">
                  {tr('map.subCountCapped', { n: 1000 })}
                </span>
              )}
              {(feedFailed || hasProfileError) && (
                <span className="ms-sync-badge is-degraded" data-testid="map-v2-feed-error" role="alert">
                  {tr('map.feedErrorShort')}
                </span>
              )}
            </summary>

            <div className="ms-map-feed-details-body">
              {segmentsText && (
                <span className="ms-pixel-num ms-map-feed-segments" data-testid="map-v2-feed-segments">
                  {segmentsText}
                </span>
              )}
              {feedFailed && (
                <Callout
                  tone="danger"
                  title={tr('map.feedErrorTitle')}
                  testId="map-v2-feed-error-callout"
                  className="ms-map-feed-callout"
                  action={{ label: tr('map.subCountRetry'), onAction: onRetry, testId: 'map-v2-retry-btn' }}
                >
                  {feedErrorMessage || feed.failedMessage}
                </Callout>
              )}
              {hasProfileError && (
                <Callout tone="danger" title={tr('map.feedErrorTitle')} testId="map-v2-profile-error" className="ms-map-feed-callout">
                  {profile.errorText}
                </Callout>
              )}
              {showRetry && !feedFailed && (
                <button
                  type="button"
                  className="ms-btn is-outline"
                  data-testid="map-v2-retry-btn"
                  onClick={onRetry}
                >
                  {tr('map.subCountRetry')}
                </button>
              )}
            </div>
          </details>
        )}
      </div>
    </section>
  )
}
