/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import { CoverageBanner } from '../components/CoverageBanner'
import { DiffViewer } from '../components/DiffViewer'
import type { SkillOptProposalDetail } from '../../protocol'
import {
  isQuickDispatchAllowed,
  type TarPanelController,
  type TarPanelState,
} from '../state'
import type { SkillOptFilterId } from '../bridge'

export interface SkillOptViewProps {
  state: TarPanelState
  controller: TarPanelController
}

function fmtPct(v: number | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  return `${Math.round(v * 100)}%`
}

function fmtNum(v: number | undefined, digits = 2): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  return v.toFixed(digits)
}

function ownershipLabel(proposal: SkillOptProposalDetail): { label: string; tone: string } {
  if (proposal.targetType === 'prompt') {
    if (proposal.scope === 'workspace' || proposal.mode === 'l3-override') {
      return { label: 'L3 工作区提示词覆写 (.tar/prompts/)', tone: 'is-info' }
    }
    return { label: 'L2 全局提示词覆写 (dataDir/prompts/overrides/)', tone: 'is-info' }
  }
  const cat = proposal.ownershipCategory || ''
  if (cat === 'deck-managed' || proposal.mode === 'patch') {
    return { label: '只读 Patch 导出（保护非 TAR 技能）', tone: 'is-warning' }
  }
  if (cat === 'tar-managed' || cat === 'tar-incubated') {
    return { label: 'TAR 托管全局技能 (~/.agents/skills/ · 自动投影)', tone: 'is-success' }
  }
  if (proposal.scope === 'workspace') {
    return { label: '本机工作区技能覆写 (<ws>/.agents/skills/)', tone: 'is-info' }
  }
  return { label: `技能提案（按 Q1=B 所有权护栏裁决 · ${proposal.assetClass || 'auto'}）`, tone: '' }
}

export function SkillOptView({ state, controller }: SkillOptViewProps): VNode {
  const summary = state.status?.skilloptSummary
  const regressions = state.lastHarvestReport?.diagnostics?.regressionAlerts
    || summary?.regressionAlerts
    || []
  const mismatches = state.lastHarvestReport?.diagnostics?.modelMismatchSuggestions
    || summary?.modelMismatchSuggestions
    || []
  const defects = state.lastHarvestReport?.diagnostics?.selectedTargets
    || summary?.selectedTargets
    || []
  const coverageReport = state.lastHarvestReport?.coverageReport
    || summary?.coverageReport
    || state.attentionSnapshot?.coverageReport
    || null
  const drifts = state.drifts.length > 0 ? state.drifts : (summary?.drifts || [])
  const showLegacyNotice = Boolean(state.status?.migrationState?.showLegacyWeeklyAutomationNotice)
  const quickAllowed = isQuickDispatchAllowed(state.status)

  const filter = state.skillOptFilter
  const filteredProposals = filter === 'staged'
    ? state.proposals.filter((p) => p.status === 'staged')
    : state.proposals

  const activeProposal = state.activeProposalDetail
  const evalJudge = activeProposal?.evalJudge

  const filters: Array<{ id: SkillOptFilterId; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'regressions', label: `P1 回归 (${regressions.length})` },
    { id: 'staged', label: `待审 (${state.proposals.filter((p) => p.status === 'staged').length})` },
    { id: 'drift', label: `漂移 (${drifts.length})` },
  ]

  return (
    <div className="tar-section" data-testid="view-skillopt">
      {/* One-time dismissible legacy skillopt-weekly automation cleanup banner */}
      {showLegacyNotice ? (
        <div className="tar-banner is-warning" data-testid="legacy-weekly-automation-banner">
          <div className="tar-banner-head">
            <span className="tar-banner-title">v0.4.0 升级提醒：清理旧版每周定时任务</span>
            <button
              type="button"
              className="tar-btn is-sm is-ghost"
              data-testid="dismiss-legacy-automation-btn"
              onClick={() => void controller.dismissMigrationNotice()}
            >
              不再提示
            </button>
          </div>
          <span className="tar-small">
            v0.4.0 已切换为 Worker 后台节流 $0 增量采集并裁撤 Automation 权限；如您在 v0.3.0 创建过{' '}
            <code className="tar-mono">team-agent-router:skillopt-weekly:*</code> 定时任务，请前往 Orca Settings → Automations 手动停用或删除。
          </span>
        </div>
      ) : null}

      {/* Coverage Report & $0 Harvest Bar */}
      <CoverageBanner
        coverageReport={coverageReport}
        lastHarvestAt={state.lastHarvestReport?.watermark?.lastRunAt || summary?.lastHarvestAt}
        busy={state.skillOptBusy}
        onRunHarvest={() => void controller.runSkillOptHarvest()}
        onCheckDrift={() => void controller.checkDrift()}
      />

      {/* Filter Pills */}
      <div className="tar-pills" role="group" aria-label="SkillOpt 筛选">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`tar-pill${filter === f.id ? ' is-active' : ''}`}
            data-testid={`skillopt-filter-${f.id}`}
            onClick={() => controller.setState({ skillOptFilter: f.id })}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* ① Pinned P1 Regression Comparison Cards */}
      {(filter === 'all' || filter === 'regressions') && regressions.length > 0 ? (
        <div className="tar-col" data-testid="p1-regression-section">
          {regressions.map((alert, idx) => (
            <div
              key={`${alert.proposalId || alert.targetKey}-${idx}`}
              className="tar-card is-danger"
              data-testid={`p1-regression-card-${alert.proposalId || idx}`}
            >
              <div className="tar-row-between">
                <div className="tar-row" style={{ gap: '6px' }}>
                  <span className="tar-badge is-danger">P1 采纳后回归</span>
                  <strong className="tar-mono">{alert.targetKey}</strong>
                </div>
                {alert.model ? <span className="tar-badge">{alert.model}</span> : null}
              </div>

              <table className="tar-table">
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>采纳前 (pre)</th>
                    <th>采纳后 (post)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>观测分 S_obs</td>
                    <td>{fmtNum(alert.preSObs ?? alert.baselineHealth)}</td>
                    <td>{fmtNum(alert.postSObs ?? alert.currentHealth)}</td>
                  </tr>
                  <tr>
                    <td>失败率</td>
                    <td>{fmtPct(alert.preFailureRate)}</td>
                    <td>{fmtPct(alert.postFailureRate ?? alert.failureRate)}</td>
                  </tr>
                  <tr>
                    <td>边际 Token</td>
                    <td>{alert.preAvgMarginalTokens != null ? Math.round(alert.preAvgMarginalTokens) : '—'}</td>
                    <td>
                      {alert.postAvgMarginalTokens != null ? Math.round(alert.postAvgMarginalTokens) : '—'}
                      {typeof alert.tokenGrowthRatio === 'number' ? ` (${alert.tokenGrowthRatio.toFixed(2)}x)` : ''}
                    </td>
                  </tr>
                  <tr>
                    <td>有效样本</td>
                    <td>{alert.preValidSessions ?? '—'}</td>
                    <td>{alert.postValidSessions ?? alert.triggers ?? '—'}</td>
                  </tr>
                </tbody>
              </table>

              <span className="tar-small">{alert.recommendation}</span>

              {alert.proposalId ? (
                <div className="tar-row">
                  <button
                    type="button"
                    className="tar-btn is-danger"
                    data-testid={`p1-rollback-btn-${alert.proposalId}`}
                    disabled={state.skillOptBusy}
                    onClick={() => void controller.rollbackProposal(alert.proposalId!, alert.runId || '', false)}
                  >
                    一键无损回滚
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {/* Secondary Force-Rollback Confirmation Card on TARGET_MODIFIED_SINCE_ADOPT */}
      {state.forceRollback ? (
        <div className="tar-card is-warning" role="alertdialog" data-testid="force-rollback-confirm-card">
          <strong className="tar-section-title">目标文件已被手工修改（TARGET_MODIFIED_SINCE_ADOPT）</strong>
          <span className="tar-small">{state.forceRollback.reason}</span>
          {state.forceRollback.targetPath ? (
            <span className="tar-mono tar-small">目标：{state.forceRollback.targetPath}</span>
          ) : null}
          <DiffViewer
            diff={state.forceRollback.diff}
            title="采纳版本 vs 当前手工修改 Diff"
            testId="force-rollback-diff"
          />
          <div className="tar-row">
            <button
              type="button"
              className="tar-btn is-danger"
              data-testid="force-rollback-confirm-btn"
              disabled={state.skillOptBusy}
              onClick={() =>
                void controller.rollbackProposal(
                  state.forceRollback!.proposalId,
                  state.forceRollback!.runId,
                  true,
                )
              }
            >
              强制回滚（覆盖手工修改）
            </button>
            <button
              type="button"
              className="tar-btn is-outline"
              data-testid="force-rollback-cancel-btn"
              onClick={() => controller.cancelForceRollback()}
            >
              取消保留手工修改
            </button>
          </div>
        </div>
      ) : null}

      {/* Drift Cards */}
      {(filter === 'drift' || (filter === 'all' && drifts.length > 0)) ? (
        <div className="tar-card" data-testid="skillopt-drift-section">
          <strong className="tar-section-title">已采纳资产漂移检测（{drifts.length}）</strong>
          {drifts.length === 0 ? (
            <span className="tar-muted tar-small">当前未检测到上游源码或本地手改漂移。</span>
          ) : (
            <div className="tar-list">
              {drifts.map((d, idx) => (
                <div key={`${d.proposalId || d.targetKey}-${idx}`} className="tar-card tar-card-compact">
                  <div className="tar-row-between">
                    <strong className="tar-mono">{d.targetKey || d.targetName}</strong>
                    <div className="tar-row" style={{ gap: '4px' }}>
                      {d.upstreamDrifted ? <span className="tar-badge is-warning">上游漂移</span> : null}
                      {d.targetModifiedSinceAdopt ? <span className="tar-badge is-danger">本地已手改</span> : null}
                    </div>
                  </div>
                  <span className="tar-muted tar-small">{d.reason || d.targetPath}</span>
                  {d.proposalId ? (
                    <div>
                      <button
                        type="button"
                        className="tar-btn is-sm is-outline"
                        disabled={state.skillOptBusy}
                        onClick={() => void controller.rollbackProposal(d.proposalId!, d.runId || '', false)}
                      >
                        检查并回滚
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ② Pending Proposals List & Detail (Diff + Gate 1-3 + AB/BA + Ownership + Adopt/Reject) */}
      {(filter === 'all' || filter === 'staged') ? (
        <div className="tar-card" data-testid="skillopt-proposals-card">
          <div className="tar-row-between">
            <strong className="tar-section-title">SkillOpt 提案审阅（{filteredProposals.length}）</strong>
            <span className="tar-muted tar-small">仅面板人工可采纳/回滚</span>
          </div>

          {filteredProposals.length === 0 ? (
            <div className="tar-state-box" data-testid="proposals-empty-state">
              <span>当前暂无待审 SkillOpt 提案。</span>
            </div>
          ) : (
            <div className="tar-list">
              {filteredProposals.map((p) => {
                const isSel = p.proposalId === state.selectedProposalId
                const statusTone = p.status === 'staged'
                  ? 'is-warning'
                  : p.status === 'adopted'
                    ? 'is-success'
                    : p.status === 'rejected'
                      ? 'is-danger'
                      : ''
                return (
                  <div
                    key={p.proposalId}
                    className={`tar-list-item${isSel ? ' is-selected' : ''}`}
                    data-testid={`proposal-item-${p.proposalId}`}
                    onClick={() => void controller.selectProposal(p.proposalId, p.runId)}
                  >
                    <div className="tar-row-between">
                      <strong className="tar-mono">{p.memberKey || p.targetName || p.proposalId}</strong>
                      <span className={`tar-badge ${statusTone}`}>{p.status}</span>
                    </div>
                    <div className="tar-row" style={{ gap: '5px' }}>
                      <span className="tar-badge">{p.targetType || 'asset'}</span>
                      {p.proposalKind ? <span className="tar-badge">{p.proposalKind}</span> : null}
                      {p.evalJudge?.rubricVersion ? (
                        <span className="tar-badge is-info">{p.evalJudge.rubricVersion}</span>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {state.proposalDetailLoading ? (
            <div className="tar-state-box" data-testid="proposal-detail-loading">
              <span>正在加载提案 Diff 与 Gate 评审详情…</span>
            </div>
          ) : state.proposalDetailError ? (
            <div className="tar-state-box is-error" data-testid="proposal-detail-error">
              <strong>加载提案详情失败</strong>
              <span>{state.proposalDetailError}</span>
            </div>
          ) : activeProposal ? (
            <div className="tar-col" data-testid="proposal-detail-panel">
              {(() => {
                const own = ownershipLabel(activeProposal)
                return (
                  <div className="tar-row" style={{ gap: '6px' }}>
                    <span className={`tar-badge ${own.tone}`} data-testid="proposal-ownership-badge">
                      {own.label}
                    </span>
                    <span className="tar-badge">ID: {activeProposal.proposalId}</span>
                  </div>
                )
              })()}

              {/* Gate 1–3 & AB/BA Judge Summary */}
              {evalJudge || activeProposal.gate ? (
                <div className="tar-card tar-card-compact" data-testid="proposal-gate-card">
                  <div className="tar-row-between">
                    <strong className="tar-small">
                      Gate 1–3 与 AB/BA 双盲评审
                      {evalJudge?.rubricVersion ? ` (${evalJudge.rubricVersion})` : ''}
                    </strong>
                    {activeProposal.gate ? (
                      <span className={`tar-badge ${activeProposal.gate.passed ? 'is-success' : 'is-danger'}`}>
                        {activeProposal.gate.passed ? 'Gate 通过' : 'Gate 未通过'}
                      </span>
                    ) : null}
                  </div>

                  {evalJudge?.baselineScores && evalJudge?.candidateScores ? (
                    <table className="tar-table">
                      <thead>
                        <tr>
                          <th>评审维度</th>
                          <th>基线</th>
                          <th>候选</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.keys(evalJudge.candidateScores).map((dim) => (
                          <tr key={dim}>
                            <td className="tar-mono">{dim}</td>
                            <td>{evalJudge.baselineScores?.[dim] ?? '—'}</td>
                            <td>
                              <strong>{evalJudge.candidateScores?.[dim] ?? '—'}</strong>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}

                  <div className="tar-row" style={{ gap: '6px' }}>
                    {evalJudge?.abOrderWinner ? (
                      <span className="tar-badge is-info">AB 顺序胜者: {evalJudge.abOrderWinner}</span>
                    ) : null}
                    {evalJudge?.baOrderWinner ? (
                      <span className="tar-badge is-info">BA 顺序胜者: {evalJudge.baOrderWinner}</span>
                    ) : null}
                  </div>
                  {evalJudge?.summary ? <span className="tar-muted tar-small">{evalJudge.summary}</span> : null}
                </div>
              ) : null}

              <DiffViewer
                diff={activeProposal.diff}
                title={`${activeProposal.memberKey || activeProposal.targetName || activeProposal.proposalId} Diff`}
                testId="proposal-diff-viewer"
              />

              {state.unmanagedAdoptHintSkill ? (
                <div className="tar-banner is-warning" data-testid="unmanaged-adopt-hint">
                  <span>
                    技能 <code className="tar-mono">{state.unmanagedAdoptHintSkill}</code> 尚未纳入 TAR 托管（Q1=B）。您可先显式纳入托管，或仅导出只读 Patch：
                  </span>
                  <div className="tar-row">
                    <button
                      type="button"
                      className="tar-btn is-sm is-primary"
                      onClick={() => void controller.adoptSkillOwnership(state.unmanagedAdoptHintSkill!)}
                    >
                      纳入 TAR 技能托管
                    </button>
                    <button
                      type="button"
                      className="tar-btn is-sm is-outline"
                      onClick={() => void controller.adoptProposal(activeProposal.proposalId, activeProposal.runId, 'patch')}
                    >
                      改为导出只读 Patch
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="tar-row">
                {activeProposal.status === 'staged' ? (
                  <button
                    type="button"
                    className="tar-btn is-primary"
                    data-testid="proposal-adopt-btn"
                    disabled={state.skillOptBusy}
                    onClick={() => void controller.adoptProposal(activeProposal.proposalId, activeProposal.runId)}
                  >
                    一键采纳 (Adopt)
                  </button>
                ) : null}
                {activeProposal.status === 'staged' ? (
                  <button
                    type="button"
                    className="tar-btn is-outline"
                    data-testid="proposal-reject-btn"
                    disabled={state.skillOptBusy}
                    onClick={() => void controller.rejectProposal(activeProposal.proposalId, activeProposal.runId)}
                  >
                    驳回 (Reject)
                  </button>
                ) : null}
                {activeProposal.status === 'adopted' ? (
                  <button
                    type="button"
                    className="tar-btn is-danger"
                    data-testid="proposal-rollback-btn"
                    disabled={state.skillOptBusy}
                    onClick={() => void controller.rollbackProposal(activeProposal.proposalId, activeProposal.runId, false)}
                  >
                    一键无损回滚
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ③ P2 Model Mismatch Suggestions & P3 Defect Cards */}
      {filter === 'all' && mismatches.length > 0 ? (
        <div className="tar-card" data-testid="p2-mismatch-section">
          <strong className="tar-section-title">P2 模型升轨建议（{mismatches.length}）</strong>
          <div className="tar-list">
            {mismatches.map((item, idx) => (
              <div key={`${item.targetKey}-${idx}`} className="tar-card tar-card-compact" data-testid={`p2-card-${idx}`}>
                <div className="tar-row-between">
                  <strong className="tar-mono">{item.targetKey}</strong>
                  <span className="tar-badge is-warning">
                    健康分 {fmtNum(item.healthScore)} · 触发 {item.triggers}
                  </span>
                </div>
                <span className="tar-small">{item.recommendation}</span>
                <div>
                  <button
                    type="button"
                    className="tar-btn is-sm is-outline"
                    data-testid={`p2-prefill-btn-${idx}`}
                    onClick={() =>
                      controller.prefillRoleOverride(item.targetKey, {
                        track: item.recommendedTrack,
                        agent: item.recommendedAgent,
                        model: item.recommendedModel,
                      })
                    }
                  >
                    去路由页预填升轨 ({item.recommendedTrack})
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {filter === 'all' && defects.length > 0 ? (
        <div className="tar-card" data-testid="p3-defects-section">
          <strong className="tar-section-title">P3 缺陷候选与按需进化（{defects.length}）</strong>
          <div className="tar-list">
            {defects.map((target, idx) => {
              const reviewCmd = `/skillopt-review 请优先分析目标 ${target.targetKey} 的失败证据并生成 Gate 1-3 提案`
              return (
                <div key={`${target.targetKey}-${idx}`} className="tar-card tar-card-compact" data-testid={`p3-card-${idx}`}>
                  <div className="tar-row-between">
                    <strong className="tar-mono">{target.targetKey}</strong>
                    <span className="tar-badge is-warning">
                      成功 {target.successCount} / 失败 {target.failureCount} · 健康 {fmtNum(target.sObs ?? target.healthScore)}
                    </span>
                  </div>
                  {target.failureExcerpts && target.failureExcerpts.length > 0 ? (
                    <pre className="tar-code-block">{target.failureExcerpts.slice(0, 3).join('\n')}</pre>
                  ) : null}
                  {quickAllowed ? (
                    <div>
                      <button
                        type="button"
                        className="tar-btn is-sm is-primary"
                        data-testid={`p3-review-btn-${idx}`}
                        disabled={state.skillOptBusy}
                        onClick={() => void controller.launchSkillOptReview(target.targetKey)}
                      >
                        运行 /skillopt-review 生成提案
                      </button>
                    </div>
                  ) : (
                    <div className="tar-col" style={{ gap: '6px' }} data-testid={`p3-remote-cmd-${idx}`}>
                      <span className="tar-muted tar-small">远端工作区不支持一键拉起，请复制命令到对话中执行：</span>
                      <pre className="tar-code-block">{reviewCmd}</pre>
                      <div>
                        <button
                          type="button"
                          className="tar-btn is-sm is-outline"
                          onClick={() => void controller.copyText(reviewCmd, '已复制 /skillopt-review 命令')}
                        >
                          复制 /skillopt-review 命令
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
