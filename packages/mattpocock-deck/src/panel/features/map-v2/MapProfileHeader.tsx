/**
 * src/panel/features/map-v2/MapProfileHeader.tsx —— 探索地图 / 规格容器档案头与折叠式馈送状态条
 *
 * 所有计数（总数 / 可接 / 在办 / 被挡 / 已完成）100% 直接读取 `model.counts` / `model.profile`，
 * 身份色由双模语义属性 `[data-container-kind="map"|"spec"]` 驱动（移除覆写暗色补丁的内联颜色）。
 */

import * as React from 'react'

import { Callout } from '../../shared/Callout.js'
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

  // 3-27b：馈送读取失败与档案组装失败都算「读取失败」；错误正文与「重试」收进折叠的「同步详情」，
  // 摘要行只留一枚短徽章，头卡高度不随错误串长度变化。
  const feedFailed = Boolean(feedErrorMessage || feed.state === 'failed')
  const hasProfileError = Boolean(profile.errorText)
  const showRetry = Boolean(feedFailed || feedPartial)
  const hasFeedAlert = Boolean(liveSyncing || feedFailed || hasProfileError || feedPartial || feed.capped)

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
          {!archived && (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="map-v2-container-action-btn"
              onClick={onTriggerContainerAction}
            >
              {containerActionLabel}
            </button>
          )}
          {!archived && onOrchestrateMap && counts.total > counts.closed && (
            <button
              type="button"
              className="ms-btn"
              data-testid="map-v2-orchestrate-btn"
              onClick={onOrchestrateMap}
            >
              {locale === 'zh' ? '编排此图' : 'Orchestrate'}
            </button>
          )}
          <button
            type="button"
            className={`ms-btn${archived ? ' is-primary' : ''}`}
            data-testid="map-v2-container-archive-btn"
            title={tr('map.archiveTitle')}
            onClick={onOpenContainerArchive}
          >
            {tr('map.archive')}
          </button>
          {hasSourceUrl && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="map-v2-container-open-btn"
              onClick={onOpenContainerSource}
            >
              {tr('card.openLink')}
            </button>
          )}
        </div>
      </div>

      <h2
        className="ms-pixel-card-title ms-map-header-title"
        data-testid="map-v2-profile-title"
      >
        {profile.title || badgeText}
      </h2>

      {profile.hasDestination ? (
        <p className="ms-muted-text ms-map-destination" data-testid="map-v2-destination">
          {profile.destination}
        </p>
      ) : (
        profile.kind === 'map' && (
          <p className="ms-muted-text ms-map-destination is-empty" data-testid="map-v2-destination-empty">
            {tr('list.noDest')}
          </p>
        )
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

        {(segmentsText || hasFeedAlert) && (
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
