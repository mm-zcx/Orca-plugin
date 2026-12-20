/**
 * src/panel/features/workroute/OrchestrationConsole.tsx —— 编排运行视图适配器（FS-19）
 *
 * 复用统一单流 `WorkRouteView`（`filter="orchestration"`），无静态汇总计数卡、
 * 双层套框与内部滚动盒，同时向后兼容保留 `isPendingCoordinatorRun`、`isSettledHistoryRun` 与
 * `countActiveOrchestrationRuns` 导出。
 */

import * as React from 'react'

import type {
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  OrchestrationSteerRequest,
  OrchestrationWorkerReadResult,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { OrcaRpcClient } from '../../rpc/OrcaRpcClient.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { DeckToastTone } from '../../shell/ToastBar.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import {
  countActiveOrchestrationRuns,
  isPendingCoordinatorRun,
  isSettledHistoryRun,
} from './unified-stream.js'
import { WorkRouteView, WORKER_READ_PAGE_SIZE } from './WorkRouteView.js'

export { countActiveOrchestrationRuns, isPendingCoordinatorRun, isSettledHistoryRun }

export interface OrchestrationConsoleProps {
  readonly rpc: OrcaRpcClient
  readonly snapshot: OrchestrationSnapshotData | null
  readonly loading: boolean
  readonly locale: LocaleCode
  readonly onRefresh: () => void
  readonly flashToast: (msg: string, tone?: DeckToastTone) => void
  readonly defaultShowHistory?: boolean
  /** FS-14：编排空态主按钮「去地图编排」（已去除 V2） */
  readonly onGoMap?: () => void
  /** 文案函数；测试直渲染组件时不传，退回内联中英文 */
  readonly tr?: TranslateFn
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
  const t = React.useCallback((zh: string, en: string): string => (isZh ? zh : en), [isZh])
  const [busyActionId, setBusyActionId] = React.useState<string | null>(null)

  const handleWorkerRead = React.useCallback(async (
    dispatchId: string,
    opts?: { readonly limit?: number; readonly cursor?: string },
  ): Promise<OrchestrationWorkerReadResult | null> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRead', {
        dispatchId,
        limit: opts?.limit ?? WORKER_READ_PAGE_SIZE,
        ...(opts?.cursor ? { cursor: opts.cursor } : {}),
      })
      if (!res.ok) {
        flashToast(res.message || t('读取 Worker 输出失败', 'Failed to read worker output'), 'danger')
      }
      return res
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return null
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, rpc, t])

  const handleWorkerStop = React.useCallback(async (dispatchId: string): Promise<boolean> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerStop', { dispatchId })
      flashToast(res.message || (res.ok ? t('已停机', 'Stopped') : t('停机失败', 'Stop failed')), res.ok ? 'success' : 'danger')
      onRefresh()
      return res.ok
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, onRefresh, rpc, t])

  const handleWorkerRelease = React.useCallback(async (dispatchId: string): Promise<boolean> => {
    setBusyActionId(dispatchId)
    try {
      const res = await rpc.invoke('deck.orchestration.workerRelease', { dispatchId })
      flashToast(res.message || (res.ok ? t('已释放', 'Released') : t('释放失败', 'Release failed')), res.ok ? 'success' : 'danger')
      onRefresh()
      return res.ok
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, onRefresh, rpc, t])

  const handleSteer = React.useCallback(async (req: OrchestrationSteerRequest): Promise<boolean> => {
    setBusyActionId(req.gateId || req.dispatchId || req.runId)
    try {
      const res = await rpc.invoke('deck.orchestration.steer', req)
      if (res.ok) {
        flashToast(res.message || t('已发送给编排领队 Chat', 'Sent to coordinator chat'))
        onRefresh()
        return true
      }
      flashToast(res.message || t('发送失败', 'Failed to send'), 'danger')
      return false
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
      return false
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, onRefresh, rpc, t])

  const handleOpenCoordinatorWorkspace = React.useCallback(async (
    workspaceId: string,
    run: OrchestrationRunSummary,
  ) => {
    setBusyActionId(run.runId)
    try {
      const res = await rpc.invoke('deck.worktree.open', { workspaceId })
      if (res.ok) {
        const hint = run.coordinatorTitle
          ? t(`（Chat 页签：${run.coordinatorTitle}）`, ` (Chat tab: ${run.coordinatorTitle})`)
          : ''
        flashToast(t(`已打开领队工作区${hint}`, `Opened coordinator workspace${hint}`), 'info')
      } else {
        flashToast(res.message || t('打开领队工作区失败', 'Failed to open coordinator workspace'), 'danger')
      }
    } catch (err) {
      flashToast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyActionId(null)
    }
  }, [flashToast, rpc, t])

  return (
    <div className="ms-orch-root" data-testid="orchestration-console">
      <WorkRouteView
        snapshot={null}
        orchestration={snapshot}
        orchLoading={loading}
        locale={locale}
        tr={tr}
        filter="orchestration"
        busyActionId={busyActionId}
        defaultShowHistory={defaultShowHistory}
        onRefresh={onRefresh}
        onGoMap={onGoMap}
        onWorkerRead={handleWorkerRead}
        onWorkerStop={handleWorkerStop}
        onWorkerRelease={handleWorkerRelease}
        onSteerOrchestration={handleSteer}
        onOpenCoordinatorWorkspace={(wsId, run) => void handleOpenCoordinatorWorkspace(wsId, run)}
      />
    </div>
  )
}
