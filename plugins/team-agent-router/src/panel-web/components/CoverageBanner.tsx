/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type { CoverageReport } from '../../protocol'

export interface CoverageBannerProps {
  coverageReport: CoverageReport | null | undefined
  lastHarvestAt: string | null | undefined
  busy: boolean
  onRunHarvest: () => void
  onCheckDrift: () => void
}

function levelBadgeClass(level: string | undefined): string {
  if (level === 'full') return 'tar-badge is-success'
  if (level === 'partial') return 'tar-badge is-info'
  if (level === 'summary_only') return 'tar-badge is-warning'
  return 'tar-badge is-danger'
}

export function CoverageBanner({
  coverageReport,
  lastHarvestAt,
  busy,
  onRunHarvest,
  onCheckDrift,
}: CoverageBannerProps): VNode {
  const blindSpots = coverageReport?.explicitBlindSpots || []

  return (
    <div className="tar-card tar-card-compact" data-testid="coverage-banner">
      <div className="tar-row-between">
        <div className="tar-col" style={{ gap: '2px' }}>
          <strong className="tar-section-title">SkillLens $0 观测覆盖率与盲区</strong>
          <span className="tar-muted tar-small">
            最近扫描：{lastHarvestAt ? lastHarvestAt.replace('T', ' ').slice(0, 19) : '尚未执行'}
          </span>
        </div>
        <div className="tar-row" style={{ gap: '6px' }}>
          <button
            type="button"
            className="tar-btn is-sm is-outline"
            data-testid="skillopt-check-drift-btn"
            disabled={busy}
            onClick={onCheckDrift}
          >
            漂移检测
          </button>
          <button
            type="button"
            className="tar-btn is-sm is-primary"
            data-testid="skillopt-harvest-btn"
            disabled={busy}
            onClick={onRunHarvest}
          >
            {busy ? '扫描中…' : '立即 $0 诊断'}
          </button>
        </div>
      </div>

      {coverageReport ? (
        <div className="tar-col" style={{ gap: '6px' }}>
          <div className="tar-row" style={{ gap: '5px' }}>
            <span className={levelBadgeClass(coverageReport.orchestrationWorkers?.level)}>
              编排 Worker: {coverageReport.orchestrationWorkers?.level || 'unavailable'} (
              {coverageReport.orchestrationWorkers?.scannedDispatches ?? 0})
            </span>
            <span className={levelBadgeClass(coverageReport.localHookedTools?.level)}>
              本机 Hook: {coverageReport.localHookedTools?.level || 'partial'} (
              {coverageReport.localHookedTools?.observedEvents ?? 0})
            </span>
            <span className={levelBadgeClass(coverageReport.sessionTokenMetadata?.level)}>
              Token 元数据: {coverageReport.sessionTokenMetadata?.level || 'partial'} (
              {coverageReport.sessionTokenMetadata?.scannedSessions ?? 0})
            </span>
            <span className={levelBadgeClass(coverageReport.freeSessionsSummary?.level)}>
              自由会话: {coverageReport.freeSessionsSummary?.level || 'summary_only'}
            </span>
          </div>

          {blindSpots.length > 0 ? (
            <div className="tar-banner is-warning" data-testid="coverage-blindspots">
              <span className="tar-banner-title">显式观测盲区（{blindSpots.length}）</span>
              {blindSpots.map((spot, idx) => (
                <span key={idx} className="tar-small">
                  • {spot}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <span className="tar-muted tar-small">
          点击「立即 $0 诊断」以零 LLM 成本扫描 L1 编排 Worker、L2 本机 Hook 与 L3 会话元数据。
        </span>
      )}
    </div>
  )
}
