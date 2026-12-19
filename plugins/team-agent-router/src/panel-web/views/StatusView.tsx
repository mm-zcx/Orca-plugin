/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type { TarPanelController, TarPanelState } from '../state'

export interface StatusViewProps {
  state: TarPanelState
  controller: TarPanelController
}

function agentStateTone(agentState: string): string {
  if (agentState === 'working') return 'is-info'
  if (agentState === 'blocked') return 'is-danger'
  if (agentState === 'waiting') return 'is-warning'
  if (agentState === 'done') return 'is-success'
  return ''
}

function formatAge(startedAt: number | undefined): string {
  if (!startedAt || !Number.isFinite(startedAt)) return ''
  const secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h${mins % 60}m`
}

export function StatusView({ state, controller }: StatusViewProps): VNode {
  const snap = state.status
  const runs = Array.isArray(snap?.orchestration?.runs) ? snap!.orchestration!.runs : []
  const workers = Array.isArray(snap?.orchestration?.workers) ? snap!.orchestration!.workers : []
  const liveAgents = Array.isArray(snap?.liveAgents) ? snap!.liveAgents : []
  const focusedWs = snap?.focusedWorkspace
  const envCap = snap?.environmentCapability
  const migration = snap?.migrationState

  return (
    <div className="tar-section" data-testid="view-status">
      <div className="tar-row-between">
        <strong className="tar-section-title">Orca 原生编排态势（只读）</strong>
        <button
          type="button"
          className="tar-btn is-sm is-outline"
          data-testid="status-refresh-btn"
          disabled={state.statusBusy}
          onClick={() => void controller.refreshStatus()}
        >
          {state.statusBusy ? '刷新中…' : '刷新态势'}
        </button>
      </div>

      {state.lastFocusHint ? (
        <div className="tar-banner is-info" data-testid="status-focus-hint">
          <span>{state.lastFocusHint}</span>
        </div>
      ) : null}

      {/* Active Orchestration Runs */}
      <div className="tar-card" data-testid="status-runs-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">活跃 Orchestration Run（{runs.length}）</strong>
          {snap?.orchestration && !snap.orchestration.runsOk ? (
            <span className="tar-badge is-warning">查询受限</span>
          ) : null}
        </div>
        {runs.length === 0 ? (
          <span className="tar-muted tar-small">当前工作区无活跃受监管 Orchestration Run。</span>
        ) : (
          <div className="tar-list">
            {runs.map((raw, idx) => {
              const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
              const runId = String(r.id || r.runId || `run-${idx + 1}`)
              const statusText = String(r.status || r.state || 'active')
              const objective = String(r.objective || r.title || '')
              return (
                <div key={runId} className="tar-card tar-card-compact" data-testid={`run-row-${runId}`}>
                  <div className="tar-row-between">
                    <strong className="tar-mono">{runId}</strong>
                    <span className="tar-badge is-info">{statusText}</span>
                  </div>
                  {objective ? <span className="tar-small">{objective}</span> : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Active Orchestration Workers */}
      <div className="tar-card" data-testid="status-workers-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">受监管 Workers（{workers.length}）</strong>
          {snap?.orchestration && !snap.orchestration.workersOk ? (
            <span className="tar-badge is-warning">查询受限</span>
          ) : null}
        </div>
        {workers.length === 0 ? (
          <span className="tar-muted tar-small">当前无活跃 Orchestration Worker。</span>
        ) : (
          <div className="tar-list">
            {workers.map((raw, idx) => {
              const w = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
              const id = String(w.dispatchId || w.id || `worker-${idx + 1}`)
              const agent = String(w.agent || 'agent')
              const wState = String(w.state || w.status || 'working')
              const terminalId = typeof w.terminalId === 'string' && w.terminalId ? w.terminalId : null
              const workspaceId = typeof w.workspaceId === 'string' && w.workspaceId
                ? w.workspaceId
                : (focusedWs?.workspaceId || null)
              const label = String(w.taskTitle || w.title || id)

              return (
                <div
                  key={id}
                  className="tar-list-item"
                  data-testid={`worker-row-${id}`}
                  onClick={() => void controller.focusSession({ terminalId, workspaceId })}
                >
                  <div className="tar-row-between">
                    <strong>{label}</strong>
                    <span className={`tar-badge ${agentStateTone(wState)}`}>{wState}</span>
                  </div>
                  <div className="tar-row-between">
                    <span className="tar-mono tar-muted">{agent} · {id}</span>
                    <span className="tar-badge">
                      {terminalId ? '点击聚焦 Terminal' : '纯 Chat · 打开工作区'}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Live Independent Agent Sessions (agents.list) */}
      <div className="tar-card" data-testid="status-live-agents-card">
        <strong className="tar-section-title">当前工作区活跃会话（{liveAgents.length}）</strong>
        {liveAgents.length === 0 ? (
          <span className="tar-muted tar-small">当前无正在运行的独立会话。</span>
        ) : (
          <div className="tar-list">
            {liveAgents.map((ag, idx) => {
              const isTerminal = Boolean(ag.terminalId)
              const targetWorkspaceId = focusedWs?.workspaceId || null
              return (
                <div
                  key={ag.terminalId || ag.sessionId || `live-${idx}`}
                  className="tar-list-item"
                  data-testid={`live-agent-row-${idx}`}
                  onClick={() =>
                    void controller.focusSession({
                      terminalId: ag.terminalId || null,
                      workspaceId: targetWorkspaceId,
                    })
                  }
                >
                  <div className="tar-row-between">
                    <strong>{ag.task?.title || ag.title || ag.agent || 'Agent 会话'}</strong>
                    <span className={`tar-badge ${agentStateTone(ag.state)}`}>{ag.state}</span>
                  </div>
                  <div className="tar-row-between">
                    <span className="tar-mono tar-muted">
                      {ag.agent || 'unknown'} · {isTerminal ? `term:${ag.terminalId}` : '纯 Chat 会话'}
                      {ag.stateStartedAt ? ` · ${formatAge(ag.stateStartedAt)}` : ''}
                    </span>
                    <span className="tar-badge">
                      {isTerminal ? 'terminal.focus' : 'workspace.open'}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Plugin Health, dataDir & Migration Diagnostics */}
      <div className="tar-card" data-testid="status-diagnostics-card">
        <strong className="tar-section-title">插件健康诊断、dataDir 与迁移状态</strong>
        <div className="tar-metrics-grid">
          <div className="tar-metric-tile">
            <span className="tar-metric-label">插件版本</span>
            <span className="tar-metric-value tar-mono">{snap?.pluginVersion || '0.4.0'}</span>
          </div>
          <div className="tar-metric-tile">
            <span className="tar-metric-label">运行环境</span>
            <span className="tar-metric-value tar-mono">
              {envCap?.hostKind || focusedWs?.hostId || 'local'}
            </span>
          </div>
          <div className="tar-metric-tile">
            <span className="tar-metric-label">默认隔离策略</span>
            <span className="tar-metric-value tar-mono">{snap?.defaultWorkspaceIsolation || 'current'}</span>
          </div>
          <div className="tar-metric-tile">
            <span className="tar-metric-label">MCP IPC 端口</span>
            <span className="tar-metric-value tar-mono">
              {snap?.ipcPort ? `127.0.0.1:${snap.ipcPort}` : '未启用/隔离'}
            </span>
          </div>
          <div className="tar-metric-tile">
            <span className="tar-metric-label">角色名录 / 清单缓存</span>
            <span className="tar-metric-value tar-num">
              {snap?.catalogSummary?.totalMembers ?? 0} 角色 · {snap?.manifestCacheSize ?? 0} 缓存
            </span>
          </div>
          <div className="tar-metric-tile">
            <span className="tar-metric-label">数据迁移状态</span>
            <span className="tar-metric-value tar-mono">
              v{migration?.schemaVersion ?? 4} · {migration?.status || 'ok'}
            </span>
          </div>
        </div>

        <div className="tar-col" style={{ gap: '4px' }}>
          <span className="tar-label">dataDir（唯一真源根目录）</span>
          <div className="tar-row-between">
            <code className="tar-mono tar-small">{snap?.dataDir || '—'}</code>
            {snap?.dataDir ? (
              <button
                type="button"
                className="tar-btn is-sm is-ghost"
                onClick={() => void controller.copyText(snap.dataDir, '已复制 dataDir 路径')}
              >
                复制
              </button>
            ) : null}
          </div>
          {focusedWs?.path ? (
            <span className="tar-muted tar-small">
              当前工作区：{focusedWs.name} ({focusedWs.branch || 'detached'}) · <code className="tar-mono">{focusedWs.path}</code>
            </span>
          ) : null}
          {migration?.completedAt ? (
            <span className="tar-muted tar-small">
              最近迁移完成时间：{migration.completedAt}（upgradedFromV03={String(Boolean(migration.upgradedFromV03))}）
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}
