/**
 * src/panel/features/workroute/OrchestrationConsole.tsx —— v0.3 Orca 原生编排控制台
 *
 * 严格遵循实测边界：
 *   - 只读聚合 Run / Task DAG / Supervised Workers / Pending Decision Gates；
 *   - 支持一键查看 Worker 输出（`deck.orchestration.workerRead`）；
 *   - 安全停机（inline alertdialog 确认 → `deck.orchestration.workerStop`）与回收（`deck.orchestration.workerRelease`）；
 *   - Gate 裁决与 Worker 引导经 Coordinator Chat 规范转达（`deck.orchestration.steer`），绝不伪造 `--from`。
 */
import * as React from 'react'

import type {
  OrchestrationGateSummary,
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationWorkerReadResult,
  OrchestrationWorkerSummary,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { OrcaRpcClient } from '../../rpc/OrcaRpcClient.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import { Callout } from '../../shared/Callout.js'
import { Icon } from '../../shared/icons.js'
import type { DeckToastTone } from '../../shell/ToastBar.js'
import type { TranslateFn } from '../../shell/i18n.js'

export interface OrchestrationConsoleProps {
  readonly rpc: OrcaRpcClient
  readonly snapshot: OrchestrationSnapshotData | null
  readonly loading: boolean
  readonly locale: LocaleCode
  readonly onRefresh: () => void
  readonly flashToast: (msg: string, tone?: DeckToastTone) => void
  readonly defaultShowHistory?: boolean
  /** 3-22m：空态主按钮「去地图 V2 编排」——接现有的地图页「编排此图」入口（切页）。 */
  readonly onGoMap?: () => void
  /** 文案函数；测试直渲染组件时不传，退回内联中英文 */
  readonly tr?: TranslateFn
}

const PENDING_COORDINATOR_RUN_PREFIX = 'pending-coordinator:'

export function isPendingCoordinatorRun(run: OrchestrationRunSummary): boolean {
  return run.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX)
}

/**
 * Fix-3 O5: 区分「活跃 Run（置顶展开）」与「历史已完结且已释放 Run（默认收纳折叠）」。
 * 活跃条件：待启动领队占位、有活跃 Worker、有待决 Gate、或仍有未退出/未释放 Worker。
 */
export function isSettledHistoryRun(run: OrchestrationRunSummary): boolean {
  if (isPendingCoordinatorRun(run)) return false
  if ((run.counts.activeWorkers ?? 0) > 0 || (run.counts.pendingGates ?? 0) > 0) return false
  if (run.gates.some((g) => g.status === 'pending')) return false
  const hasUnreleasedWorker = run.workers.some(
    (w) => w.liveness !== 'exited' || w.terminalState !== 'released',
  )
  if (hasUnreleasedWorker) return false
  const allTasksSettled =
    run.counts.totalTasks > 0
    && run.counts.completedTasks + run.counts.failedTasks >= run.counts.totalTasks
  return allTasksSettled || run.workers.length > 0 || run.legacy === true
}

/** 仅统计活跃中的编排 Run（待启动领队占位 / 活跃 Worker / 待决 Gate / 未释放 Worker），排除已归档历史 Run。 */
export function countActiveOrchestrationRuns(snapshot: OrchestrationSnapshotData | null): number {
  if (!snapshot || !Array.isArray(snapshot.runs)) return 0
  return snapshot.runs.filter((run) => !isSettledHistoryRun(run)).length
}

function workerStateTone(state: string, liveness: string): string {
  if (state === 'failed' || state === 'lost') return 'is-danger'
  if (liveness === 'live' || state === 'working' || state === 'dispatched') return 'is-working'
  if (state === 'succeeded' || state === 'completed') return 'is-success'
  return 'is-muted'
}

export function OrchestrationConsole({
  rpc,
  snapshot,
  loading,
  locale,
  onRefresh,
  flashToast,
  defaultShowHistory = false,
  onGoMap,
  tr,
}: OrchestrationConsoleProps) {
  const isZh = locale !== 'en'
  const t = (zh: string, en: string): string => (isZh ? zh : en)
  const tk = (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en)

  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [confirmStopId, setConfirmStopId] = React.useState<string | null>(null)
  const [readDrawer, setReadDrawer] = React.useState<OrchestrationWorkerReadResult | null>(null)
  const [historyExpanded, setHistoryExpanded] = React.useState<boolean>(defaultShowHistory)
  const [steerTarget, setSteerTarget] = React.useState<{
    readonly runId: string
    readonly kind: 'gate_resolution' | 'worker_guidance' | 'coordinator_note'
    readonly gateId?: string
    readonly dispatchId?: string
    readonly label: string
  } | null>(null)
  const [steerText, setSteerText] = React.useState('')

  const handleWorkerRead = React.useCallback(async (worker: OrchestrationWorkerSummary) => {
    setBusyId(worker.dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRead', { dispatchId: worker.dispatchId, limit: 15 })
      setReadDrawer(res)
      if (!res.ok) {
        flashToast(res.message || t('读取 Worker 输出失败', 'Failed to read worker output'), 'danger')
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyId(null)
    }
  }, [flashToast, rpc, t])

  const handleWorkerStop = React.useCallback(async (dispatchId: string) => {
    setBusyId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerStop', { dispatchId })
      setConfirmStopId(null)
      flashToast(res.message || (res.ok ? t('已停机', 'Stopped') : t('停机失败', 'Stop failed')), res.ok ? 'success' : 'danger')
      onRefresh()
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyId(null)
    }
  }, [flashToast, onRefresh, rpc, t])

  const handleWorkerRelease = React.useCallback(async (dispatchId: string) => {
    setBusyId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRelease', { dispatchId })
      flashToast(res.message || (res.ok ? t('已释放', 'Released') : t('释放失败', 'Release failed')), res.ok ? 'success' : 'danger')
      onRefresh()
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyId(null)
    }
  }, [flashToast, onRefresh, rpc, t])

  const handleSendSteer = React.useCallback(async (textOverride?: string, targetOverride?: typeof steerTarget) => {
    const target = targetOverride ?? steerTarget
    const body = (textOverride ?? steerText).trim()
    if (!target || !body) return
    setBusyId(target.gateId || target.dispatchId || target.runId)
    try {
      const res = await rpc.invoke('deck.orchestration.steer', {
        runId: target.runId,
        kind: target.kind,
        ...(target.gateId ? { gateId: target.gateId } : {}),
        ...(target.dispatchId ? { dispatchId: target.dispatchId } : {}),
        text: body,
      })
      if (res.ok) {
        setSteerTarget(null)
        setSteerText('')
        flashToast(res.message || t('已发送给编排领队 Chat', 'Sent to coordinator chat'))
        onRefresh()
      } else {
        flashToast(res.message || t('发送失败', 'Failed to send'), 'danger')
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyId(null)
    }
  }, [flashToast, onRefresh, rpc, steerTarget, steerText, t])

  const renderGate = (run: OrchestrationRunSummary, gate: OrchestrationGateSummary) => {
    const isBusy = busyId === gate.id
    return (
      <Callout
        key={gate.id}
        tone="warning"
        compact
        className="ms-orch-gate"
        testId={`orch-gate-${gate.id}`}
        title={(
          <>
            {tk('orch.gateTitle', '待裁决 Gate', 'Pending Gate')}
            <span className="ms-pixel-num ms-orch-gate-id">{gate.id}</span>
          </>
        )}
        actions={(
          <>
            {Array.isArray(gate.options) && gate.options.slice(0, 3).map((opt) => (
              <button
                key={opt}
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                disabled={isBusy}
                onClick={() => void handleSendSteer(opt, {
                  runId: run.runId,
                  kind: 'gate_resolution',
                  gateId: gate.id,
                  label: gate.question,
                })}
              >
                {opt}
              </button>
            ))}
            <button
              type="button"
              className="ms-btn is-ghost ms-wr-btn"
              disabled={isBusy}
              onClick={() => {
                setSteerTarget({
                  runId: run.runId,
                  kind: 'gate_resolution',
                  gateId: gate.id,
                  label: gate.question,
                })
                setSteerText('')
              }}
            >
              {tk('orch.customVerdict', '自定义裁决…', 'Custom…')}
            </button>
          </>
        )}
      >
        <p className="ms-orch-gate-q">{gate.question}</p>
      </Callout>
    )
  }

  const renderWorker = (run: OrchestrationRunSummary, worker: OrchestrationWorkerSummary) => {
    const isBusy = busyId === worker.dispatchId
    const isLive = worker.liveness === 'live' || worker.terminalState === 'active'
    const canRelease = !isLive && (worker.terminalState === 'reclaimable' || worker.terminalState === 'retained')
    return (
      <div key={worker.dispatchId} className="ms-orch-worker" data-testid={`orch-worker-${worker.dispatchId}`}>
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            {worker.ticketKey && <span className="ms-wr-key ms-pixel-num">#{worker.ticketKey}</span>}
            <span className="ms-wr-title" title={worker.taskTitle || worker.dispatchId}>
              {worker.taskTitle || worker.dispatchId}
            </span>
          </div>
          <div className="ms-wr-badges">
            <span className="ms-wr-pill is-muted">{worker.isChatWorker ? 'Chat' : 'CLI'}</span>
            <span className={`ms-wr-pill ${workerStateTone(worker.state, worker.liveness)}`}>
              {worker.state}
            </span>
          </div>
        </div>
        <div className="ms-wr-meta">
          <span className="ms-wr-presence">{worker.liveness} · {worker.terminalState}</span>
          {worker.waitingOnHuman && worker.waitingOnHuman !== 'none' && worker.waitingOnHuman !== 'unknown' && (
            <span className="ms-wr-pill is-warning">{t('等待人工输入', 'Waiting on human')}</span>
          )}
        </div>
        <div className="ms-wr-actions">
          <button
            type="button"
            className="ms-btn ms-wr-btn"
            data-testid={`orch-read-${worker.dispatchId}`}
            disabled={isBusy}
            onClick={() => void handleWorkerRead(worker)}
          >
            {t('查看输出', 'Read Output')}
          </button>
          {run.coordinatorChatRef && (
            <button
              type="button"
              className="ms-btn ms-wr-btn"
              disabled={isBusy}
              onClick={() => {
                setSteerTarget({
                  runId: run.runId,
                  kind: 'worker_guidance',
                  dispatchId: worker.dispatchId,
                  label: worker.taskTitle || worker.dispatchId,
                })
                setSteerText('')
              }}
            >
              {t('引导', 'Guide')}
            </button>
          )}
          {isLive && (
            <button
              type="button"
              className="ms-btn is-ghost ms-wr-btn"
              data-testid={`orch-stop-${worker.dispatchId}`}
              disabled={isBusy}
              onClick={() => setConfirmStopId(worker.dispatchId)}
            >
              {t('停机', 'Stop')}
            </button>
          )}
          {canRelease && (
            <button
              type="button"
              className="ms-btn is-ghost ms-wr-btn"
              data-testid={`orch-release-${worker.dispatchId}`}
              disabled={isBusy}
              onClick={() => void handleWorkerRelease(worker.dispatchId)}
            >
              {t('释放', 'Release')}
            </button>
          )}
        </div>
        {confirmStopId === worker.dispatchId && (
          <div
            className="ms-orch-confirm ms-callout is-danger is-compact"
            data-tone="danger"
            role="alertdialog"
            aria-label={tk('orch.stopTitle', '确认停机', 'Confirm Stop')}
          >
            <div className="ms-callout-body">
              <div className="ms-callout-title">{tk('orch.stopTitle', '确认停机', 'Confirm Stop')}</div>
              <div className="ms-callout-text">{tk('orch.stopConfirm', '确认停止该受监管 Worker？（不删除 worktree）', 'Stop this supervised worker? (Worktree is kept)')}</div>
            </div>
            <div className="ms-callout-actions">
              <button
                type="button"
                className="ms-btn is-outline ms-wr-btn"
                disabled={isBusy}
                onClick={() => void handleWorkerStop(worker.dispatchId)}
              >
                {tk('orch.stopTitle', '确认停机', 'Confirm Stop')}
              </button>
              <button
                type="button"
                className="ms-btn is-ghost ms-wr-btn"
                onClick={() => setConfirmStopId(null)}
              >
                {t('取消', 'Cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const renderRunCard = (run: OrchestrationRunSummary) => {
    const pendingGates = run.gates.filter((g) => g.status === 'pending')
    const isPendingPlaceholder = isPendingCoordinatorRun(run)
    return (
      <article key={run.runId} className="ms-wr-row ms-orch-run" data-testid={`orch-run-${run.runId}`}>
        <div className="ms-wr-top">
          <div className="ms-wr-heading">
            <span className="ms-wr-title" title={run.objective}>{run.objective}</span>
          </div>
          <div className="ms-wr-badges">
            {isPendingPlaceholder ? (
              <span className="ms-wr-pill is-working" data-testid={`orch-pending-${run.runId}`}>
                {t('领队启动中', 'Launching')}
              </span>
            ) : (
              <span className="ms-wr-pill is-muted ms-pixel-num">
                {run.counts.completedTasks}/{run.counts.totalTasks}
              </span>
            )}
            {run.coordinatorChatRef && (
              <span className="ms-wr-pill is-working" title={run.coordinatorTitle || 'Coordinator Chat'}>
                {t('领队 Chat', 'Coord Chat')}
              </span>
            )}
          </div>
        </div>
        <div className="ms-wr-meta">
          <span className="ms-wr-presence ms-pixel-num">{run.runId}</span>
          {run.counts.failedTasks > 0 && (
            <span className="ms-wr-pill is-danger">
              {t(`${run.counts.failedTasks} 失败`, `${run.counts.failedTasks} failed`)}
            </span>
          )}
        </div>
        {isPendingPlaceholder && (
          <p className="ms-muted-text" data-testid={`orch-pending-hint-${run.runId}`}>
            {t(
              `编排领队已启动（等待创建 Run${run.counts.totalTasks > 0 ? ` · 计划 ${run.counts.totalTasks} 张工单` : ''}），真实 Run 就绪后将自动归并。`,
              `Coordinator chat launched (waiting for run-create${run.counts.totalTasks > 0 ? ` · ${run.counts.totalTasks} planned tickets` : ''}); merges automatically once ready.`,
            )}
          </p>
        )}

        {pendingGates.map((g) => renderGate(run, g))}

        {run.workers.length > 0 && (
          <div className="ms-orch-workers">
            {run.workers.map((w) => renderWorker(run, w))}
          </div>
        )}
      </article>
    )
  }

  const activeRuns = snapshot ? snapshot.runs.filter((run) => !isSettledHistoryRun(run)) : []
  const historyRuns = snapshot ? snapshot.runs.filter((run) => isSettledHistoryRun(run)) : []

  return (
    <div className="ms-orch-root" data-testid="orchestration-console">
      <div className="ms-wr-summary">
        <div className="ms-wr-counts">
          <span className="ms-wr-pill is-working">
            {t('活跃 Worker', 'Active')} <strong className="ms-pixel-num">{snapshot?.totalActiveWorkers ?? 0}</strong>
          </span>
          <span className={`ms-wr-pill ${(snapshot?.totalPendingGates ?? 0) > 0 ? 'is-warning' : 'is-muted'}`}>
            {t('待决 Gate', 'Gates')} <strong className="ms-pixel-num">{snapshot?.totalPendingGates ?? 0}</strong>
          </span>
        </div>
        <button
          type="button"
          className="ms-btn is-icon ms-wr-btn"
          data-testid="orch-refresh-btn"
          aria-label={tk('orch.refresh', '刷新', 'Refresh')}
          title={tk('orch.refresh', '刷新', 'Refresh')}
          aria-busy={loading}
          disabled={loading}
          onClick={onRefresh}
        >
          {loading ? <span className="ms-spinner" aria-hidden="true" /> : <Icon name="refresh-cw" size={16} />}
        </button>
      </div>

      {snapshot && !snapshot.available && (
        <div className="ms-wr-banner-host" title={snapshot.detail || undefined}>
          <Callout
            tone="warning"
            variant="bar"
            testId="orch-unavailable"
            title={tk('orch.unavailableTitle', '编排服务不可用', 'Orchestration service unavailable')}
          >
            {isZh || !snapshot.detail
              ? tk('orch.unavailableDesc', '无法读取本机 Orca 编排状态，请确认本机 Orca CLI 可用后重试。', 'Cannot read local Orca orchestration status. Confirm the Orca CLI is available and retry.')
              : snapshot.detail}
          </Callout>
        </div>
      )}

      {steerTarget && (
        <div className="ms-orch-steer-box" data-testid="orch-steer-box">
          <div className="ms-wr-top">
            <span className="ms-wr-title">
              {steerTarget.kind === 'gate_resolution'
                ? t('经领队 Chat 裁决 Gate', 'Send Gate Resolution via Coordinator')
                : t(`经领队 Chat 引导：${steerTarget.label}`, `Guide via Coordinator: ${steerTarget.label}`)}
            </span>
            <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={() => setSteerTarget(null)}>
              {t('关闭', 'Close')}
            </button>
          </div>
          <textarea
            className="orca-input ms-orch-textarea"
            rows={2}
            value={steerText}
            placeholder={t('输入裁决结论或转向指示…', 'Enter resolution or guidance…')}
            onChange={(e) => setSteerText(e.target.value)}
          />
          <div className="ms-wr-actions">
            <button
              type="button"
              className="ms-btn is-outline ms-wr-btn"
              disabled={!steerText.trim() || busyId !== null}
              onClick={() => void handleSendSteer()}
            >
              {tk('orch.sendToCoordinator', '发送给领队', 'Send to Coordinator')}
            </button>
          </div>
        </div>
      )}

      {readDrawer && (
        <div className="ms-orch-read-box" data-testid="orch-read-drawer">
          <div className="ms-wr-top">
            <span className="ms-wr-title">
              {t('Worker 输出', 'Worker Output')} · {readDrawer.dispatchId}
              {readDrawer.provider ? ` (${readDrawer.provider})` : ''}
            </span>
            <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={() => setReadDrawer(null)}>
              {t('收起', 'Close')}
            </button>
          </div>
          {readDrawer.messages.length === 0 ? (
            <p className="ms-muted-text">{readDrawer.message || t('暂无可读输出。', 'No readable output yet.')}</p>
          ) : (
            <div className="ms-orch-read-list">
              {readDrawer.messages.map((m) => (
                <div key={m.id} className="ms-orch-read-item">
                  <span className="ms-wr-presence">{m.role}</span>
                  <p className="ms-orch-read-text">{m.text}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!snapshot && loading ? (
        // 3-22n：骨架 —— 一张 Run 卡（含两张 Worker 卡），不再显示虚线文字框
        <div
          className="ms-wr-list ms-orch-skeleton"
          role="status"
          aria-label={tk('orch.loading', '正在读取 Orca 编排状态…', 'Loading Orca orchestration runs…')}
          data-testid="orch-loading"
        >
          <div className="ms-skeleton ms-orch-skeleton-run" aria-hidden="true">
            <span className="ms-skeleton-line is-title is-w50" />
            <span className="ms-skeleton-line is-w25" />
            <div className="ms-orch-workers">
              {[0, 1].map((i) => (
                <div key={i} className="ms-skeleton ms-orch-skeleton-worker">
                  <span className="ms-skeleton-line is-title is-w75" />
                  <span className="ms-skeleton-line is-w25" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : !snapshot || snapshot.runs.length === 0 ? (
        // 3-22m：空态 = 14/600 标题 + 说明 + 主按钮「去地图 V2 编排」（接现有切页）
        <div className="ms-wr-empty" data-testid="orch-empty">
          <strong className="ms-wr-empty-title">{tk('orch.emptyTitle', '还没有编排运行', 'No orchestration runs yet')}</strong>
          <p className="ms-muted-text ms-wr-empty-text">
            {tk(
              'orch.emptyDesc',
              '可在「地图 V2」页点击「编排此图」拉起领队 Chat 并行推进多张工单。',
              'Use "Orchestrate Map" in Map V2 to launch a Coordinator Chat.',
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
                {tk('orch.goMap', '去地图 V2 编排', 'Go to Map V2')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="ms-wr-list" data-testid="orch-run-list">
          {activeRuns.length > 0 ? (
            activeRuns.map((run) => renderRunCard(run))
          ) : (
            <div className="ms-wr-empty" data-testid="orch-no-active">
              {t('当前没有进行中的编排 Run。', 'No active orchestration runs right now.')}
            </div>
          )}

          {historyRuns.length > 0 && (
            <section className="ms-orch-history" data-testid="orch-history-section">
              <div className="ms-wr-actions">
                <button
                  type="button"
                  className="ms-btn is-ghost ms-wr-btn"
                  aria-expanded={historyExpanded}
                  data-testid="orch-history-toggle"
                  onClick={() => setHistoryExpanded((prev) => !prev)}
                >
                  <Icon name={historyExpanded ? 'chevron-down' : 'chevron-right'} size={16} />
                  {tk('orch.historyShow', '历史已完结 Run', 'Completed Runs')}
                  <span className="ms-tab-count">{historyRuns.length}</span>
                </button>
              </div>
              {historyExpanded && (
                <div className="ms-wr-list ms-orch-history-list" data-testid="orch-history-list">
                  {historyRuns.map((run) => renderRunCard(run))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
