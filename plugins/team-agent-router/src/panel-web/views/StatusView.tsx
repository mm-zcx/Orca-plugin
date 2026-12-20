/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import {
  COOLDOWN_PRESETS,
  COOLDOWN_REASON_LABELS,
  computeRemainingMs,
  findAgentInfo,
  formatDurationMs,
  getActiveCooldownEntries,
  getAgentConcurrencyStats,
  getKnownAgents,
} from '../failover-ui'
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

function formatAge(startedAt: number | undefined, nowMs: number): string {
  if (!startedAt || !Number.isFinite(startedAt)) return ''
  const secs = Math.max(0, Math.floor((nowMs - startedAt) / 1000))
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

  const agents = getKnownAgents(state.agentCatalog, state.config, snap)
  const activeCooldowns = getActiveCooldownEntries(snap, state.nowMs)
  const countWaiting = Boolean(
    state.config?.routing?.concurrency?.countWaitingAsActive
      ?? snap?.concurrency?.countWaitingAsActive
      ?? false,
  )
  const omittedHostIds = snap?.concurrency?.omittedHostIds || []
  const sourceErrors = snap?.concurrency?.sourceErrors || []

  const breakAgentInfo = findAgentInfo(state.agentCatalog, state.manualBreakAgent)
  const breakModels = breakAgentInfo?.models || []

  return (
    <div className="tar-section" data-testid="view-status">
      <div className="tar-row-between">
        <strong className="tar-section-title">容灾冷却与并发态势</strong>
        <button
          type="button"
          className="tar-btn is-xs is-outline"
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

      {/* 1. Dual-Granularity Cooldowns & 2-Step Anti-Misclick Manual Circuit Breaker */}
      <div
        className="tar-card tar-card-tight"
        id="tar-anchor-cooldowns"
        data-anchor="cooldowns"
        data-testid="status-cooldown-card"
      >
        <div className="tar-row-between">
          <div className="tar-row" style={{ gap: '5px' }}>
            <strong className="tar-section-title">冷却熔断（Agent Cooldown）</strong>
            <span className={`tar-badge ${activeCooldowns.length > 0 ? 'is-danger' : 'is-success'}`}>
              {activeCooldowns.length} 活跃
            </span>
          </div>
          <div className="tar-row" style={{ gap: '4px' }}>
            {activeCooldowns.length >= 2 && !state.confirmClearAllCooldowns ? (
              <button
                type="button"
                className="tar-btn is-xs is-outline"
                data-testid="ask-clear-all-cooldowns-btn"
                disabled={state.cooldownBusy}
                onClick={() => controller.setState({ confirmClearAllCooldowns: true })}
              >
                全部恢复
              </button>
            ) : null}
            <button
              type="button"
              className="tar-btn is-xs is-danger-soft"
              data-testid="open-manual-break-btn"
              disabled={state.cooldownBusy}
              onClick={() => controller.setState({ manualBreakOpen: !state.manualBreakOpen })}
            >
              {state.manualBreakOpen ? '收起' : '+ 手动熔断'}
            </button>
          </div>
        </div>

        {/* 2-Step Clear-All Confirmation */}
        {state.confirmClearAllCooldowns ? (
          <div className="tar-banner is-warning" data-testid="confirm-clear-all-banner">
            <span className="tar-banner-title">确认全部恢复（{activeCooldowns.length} 项）？</span>
            <span className="tar-xs">将清空所有冷却熔断并归零连续退避计数，路由即刻恢复。</span>
            <div className="tar-row">
              <button
                type="button"
                className="tar-btn is-xs is-primary"
                data-testid="confirm-clear-all-btn"
                disabled={state.cooldownBusy}
                onClick={() => void controller.clearCooldown({ all: true })}
              >
                确认全部恢复
              </button>
              <button
                type="button"
                className="tar-btn is-xs is-outline"
                onClick={() => controller.setState({ confirmClearAllCooldowns: false })}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}

        {/* 2-Step Anti-Misclick Inline Manual Break Form */}
        {state.manualBreakOpen ? (
          <div className="tar-break-sheet" data-testid="manual-break-sheet">
            <strong className="tar-xs" style={{ color: 'var(--tar-danger-text)' }}>
              手动熔断确认（防误触两步操作）
            </strong>
            <div className="tar-grid-2">
              <div className="tar-field">
                <label className="tar-label">目标 Agent</label>
                <select
                  className="tar-select"
                  data-testid="break-agent-select"
                  value={state.manualBreakAgent}
                  onChange={(e: Event) => {
                    const nextAgent = (e.target as HTMLSelectElement).value
                    const nextInfo = findAgentInfo(state.agentCatalog, nextAgent)
                    controller.setState({
                      manualBreakAgent: nextAgent,
                      manualBreakModel: nextInfo?.models?.[0]?.id || 'auto',
                    })
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.id})
                    </option>
                  ))}
                  {!agents.some((a) => a.id === state.manualBreakAgent) ? (
                    <option value={state.manualBreakAgent}>{state.manualBreakAgent}</option>
                  ) : null}
                </select>
              </div>
              <div className="tar-field">
                <label className="tar-label">熔断粒度</label>
                <select
                  className="tar-select"
                  data-testid="break-scope-select"
                  value={state.manualBreakScope}
                  onChange={(e: Event) =>
                    controller.setState({
                      manualBreakScope: (e.target as HTMLSelectElement).value as 'agent' | 'model',
                    })
                  }
                >
                  <option value="agent">整 Agent（覆盖全部模型）</option>
                  <option value="model">仅单个模型</option>
                </select>
              </div>
            </div>

            {state.manualBreakScope === 'model' ? (
              <div className="tar-field">
                <label className="tar-label">目标模型（仅隔离该模型，其他模型仍可用）</label>
                {breakModels.length > 0 ? (
                  <select
                    className="tar-select"
                    data-testid="break-model-select"
                    value={state.manualBreakModel}
                    onChange={(e: Event) =>
                      controller.setState({ manualBreakModel: (e.target as HTMLSelectElement).value })
                    }
                  >
                    {breakModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    {state.manualBreakModel
                      && state.manualBreakModel !== 'auto'
                      && !breakModels.some((m) => m.id === state.manualBreakModel) ? (
                        <option value={state.manualBreakModel}>{state.manualBreakModel}</option>
                      ) : null}
                  </select>
                ) : (
                  <input
                    type="text"
                    className="tar-input"
                    data-testid="break-model-select"
                    placeholder="输入具体模型 ID（不可为 auto）"
                    value={state.manualBreakModel === 'auto' ? '' : state.manualBreakModel}
                    onInput={(e: Event) =>
                      controller.setState({ manualBreakModel: (e.target as HTMLInputElement).value })
                    }
                  />
                )}
              </div>
            ) : null}

            <div className="tar-col" style={{ gap: '3px' }}>
              <span className="tar-label">冷却时长预设</span>
              <div className="tar-cap-pills">
                {COOLDOWN_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`tar-cap-pill${state.manualBreakPreset === p.id ? ' is-active' : ''}`}
                    data-testid={`break-preset-${p.id}`}
                    onClick={() => controller.setState({ manualBreakPreset: p.id })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="tar-field">
              <label className="tar-label">备注原因（可选）</label>
              <input
                type="text"
                className="tar-input"
                data-testid="break-message-input"
                placeholder="例如：账号额度耗尽 / 单模型限流"
                value={state.manualBreakMessage}
                onInput={(e: Event) =>
                  controller.setState({ manualBreakMessage: (e.target as HTMLInputElement).value })
                }
              />
            </div>

            <div className="tar-row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="tar-btn is-xs is-outline"
                onClick={() => controller.setState({ manualBreakOpen: false })}
              >
                取消
              </button>
              <button
                type="button"
                className="tar-btn is-xs is-danger"
                data-testid="confirm-manual-break-btn"
                disabled={state.cooldownBusy}
                onClick={() =>
                  void controller.setCooldown({
                    agent: state.manualBreakAgent,
                    scope: state.manualBreakScope,
                    model: state.manualBreakScope === 'model' ? state.manualBreakModel : undefined,
                    preset: state.manualBreakPreset,
                    message: state.manualBreakMessage,
                  })
                }
              >
                {state.cooldownBusy ? '提交中…' : '确认熔断'}
              </button>
            </div>
          </div>
        ) : null}

        {activeCooldowns.length === 0 ? (
          <span className="tar-xs tar-muted" data-testid="cooldown-empty-state">
            当前无活跃冷却熔断。所有已安装 Agent 与模型均正常参与选路。
          </span>
        ) : (
          <div className="tar-col" style={{ gap: '6px' }}>
            {activeCooldowns.map((cd) => {
              const isAgentScope = cd.scope === 'agent'
              const rem = computeRemainingMs(cd, state.nowMs)
              return (
                <div
                  key={cd.key}
                  className={`tar-cooldown-card ${isAgentScope ? 'is-agent-scope' : 'is-model-scope'}`}
                  data-testid={`cooldown-item-${cd.key}`}
                >
                  <div className="tar-row-between" style={{ flexWrap: 'nowrap' }}>
                    <div className="tar-row" style={{ gap: '4px', minWidth: 0 }}>
                      <span className={`tar-badge ${isAgentScope ? 'is-danger' : 'is-warning'}`}>
                        {isAgentScope ? '整 Agent 冷却' : '单模型冷却'}
                      </span>
                      <strong className="tar-mono tar-truncate">
                        {isAgentScope ? cd.agent : `${cd.agent} / ${cd.model}`}
                      </strong>
                    </div>
                    <span
                      className="tar-countdown"
                      data-testid={`cooldown-countdown-${cd.key}`}
                      data-countdown-expires={cd.expiresAt !== null && cd.expiresAt !== undefined ? String(cd.expiresAt) : ''}
                    >
                      {formatDurationMs(rem)}
                    </span>
                  </div>
                  {cd.message ? <span className="tar-xs">{cd.message}</span> : null}
                  <div className="tar-row-between">
                    <span className="tar-xs tar-muted">
                      {COOLDOWN_REASON_LABELS[cd.reasonKind] || cd.reasonKind} ·{' '}
                      {isAgentScope ? '覆盖全部模型' : '其他模型仍可用'}
                    </span>
                    <button
                      type="button"
                      className="tar-btn is-xs is-success-soft"
                      data-testid={`recover-btn-${cd.key}`}
                      disabled={state.cooldownBusy}
                      onClick={() => void controller.clearCooldown({ key: cd.key })}
                    >
                      立即恢复
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 2. Real-Time Cross-Workspace Concurrency Watermarks */}
      <div
        className="tar-card tar-card-tight"
        id="tar-anchor-concurrency"
        data-anchor="concurrency"
        data-testid="status-concurrency-card"
      >
        <div className="tar-row-between">
          <strong className="tar-section-title">本机跨工作区实时并发水位</strong>
          <span className="tar-xs tar-muted">零 WSL 唤醒</span>
        </div>

        {agents.length === 0 ? (
          <span className="tar-xs tar-muted">暂无本机 Agent 并发水位数据。</span>
        ) : (
          <div className="tar-col" style={{ gap: '5px' }}>
            {agents.map((ag) => {
              const stats = getAgentConcurrencyStats(snap, state.config, ag.id)
              const agentCd = activeCooldowns.find((c) => c.scope === 'agent' && c.agent === ag.id)
              return (
                <div
                  key={ag.id}
                  className={`tar-agent-health-row${agentCd ? ' is-cooled' : stats.isFull ? ' is-full' : ''}`}
                  data-testid={`watermark-${ag.id}`}
                >
                  <div className="tar-row-between">
                    <div className="tar-row" style={{ gap: '5px' }}>
                      <strong className="tar-mono">{ag.id}</strong>
                      <span className={`tar-badge ${agentCd ? 'is-danger' : stats.isFull ? 'is-warning' : 'is-info'}`}>
                        {stats.active}/{stats.cap === null ? '不限' : stats.cap}
                        {stats.isFull ? ' 满载' : ''}
                      </span>
                    </div>
                    {agentCd ? (
                      <button
                        type="button"
                        className="tar-btn is-xs is-success-soft"
                        disabled={state.cooldownBusy}
                        onClick={() => void controller.clearCooldown({ key: agentCd.key })}
                      >
                        恢复
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="tar-btn is-xs is-danger-soft"
                        data-testid={`watermark-break-${ag.id}`}
                        onClick={() => controller.openManualBreakForAgent(ag.id)}
                      >
                        熔断
                      </button>
                    )}
                  </div>
                  <div className="tar-meter-track">
                    <div
                      className={`tar-meter-fill${agentCd ? ' is-cooled' : stats.isFull ? ' is-full' : ''}`}
                      style={{ width: `${stats.pct}%` }}
                    />
                  </div>
                  <span className="tar-xs tar-muted">
                    working: {stats.working} · starting: {stats.starting} · waiting: {stats.waiting}（
                    {countWaiting ? '已计入' : '不计入'}）
                  </span>
                </div>
              )
            })}
          </div>
        )}

        {omittedHostIds.length > 0 ? (
          <span className="tar-xs tar-muted" data-testid="concurrency-omitted-hosts">
            已透明排除远端主机：<code className="tar-mono">{omittedHostIds.join(', ')}</code>（不混入本机并发上限）
          </span>
        ) : null}

        {sourceErrors.length > 0 ? (
          <span className="tar-inline-note is-warning" data-testid="concurrency-source-errors">
            并发采集部分降级：{sourceErrors.map((e) => `${e.source}: ${e.error}`).join('；')}
          </span>
        ) : null}
      </div>

      {/* 3. Active Orchestration Runs */}
      <div className="tar-card tar-card-tight" data-testid="status-runs-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">活跃 Orchestration Run（{runs.length}）</strong>
          {snap?.orchestration && !snap.orchestration.runsOk ? (
            <span className="tar-badge is-warning">查询受限</span>
          ) : null}
        </div>
        {runs.length === 0 ? (
          <span className="tar-muted tar-xs">当前工作区无活跃受监管 Orchestration Run。</span>
        ) : (
          <div className="tar-list">
            {runs.map((raw, idx) => {
              const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
              const runId = String(r.id || r.runId || `run-${idx + 1}`)
              const statusText = String(r.status || r.state || 'active')
              const objective = String(r.objective || r.title || '')
              return (
                <div key={runId} className="tar-track-primary" data-testid={`run-row-${runId}`}>
                  <div className="tar-row-between">
                    <strong className="tar-mono tar-truncate">{runId}</strong>
                    <span className="tar-badge is-info">{statusText}</span>
                  </div>
                  {objective ? <span className="tar-xs">{objective}</span> : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 4. Active Orchestration Workers */}
      <div className="tar-card tar-card-tight" data-testid="status-workers-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">受监管 Workers（{workers.length}）</strong>
          {snap?.orchestration && !snap.orchestration.workersOk ? (
            <span className="tar-badge is-warning">查询受限</span>
          ) : null}
        </div>
        {workers.length === 0 ? (
          <span className="tar-muted tar-xs">当前无活跃 Orchestration Worker。</span>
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
                    <strong className="tar-truncate">{label}</strong>
                    <span className={`tar-badge ${agentStateTone(wState)}`}>{wState}</span>
                  </div>
                  <div className="tar-row-between">
                    <span className="tar-mono tar-xs tar-muted tar-truncate">
                      {agent} · {id}
                    </span>
                    <span className="tar-badge">
                      {terminalId ? '聚焦 Terminal' : '纯 Chat · 打开工作区'}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 5. Live Independent Agent Sessions */}
      <div className="tar-card tar-card-tight" data-testid="status-live-agents-card">
        <strong className="tar-section-title">当前工作区活跃会话（{liveAgents.length}）</strong>
        {liveAgents.length === 0 ? (
          <span className="tar-muted tar-xs">当前无正在运行的独立会话。</span>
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
                    <strong className="tar-truncate">{ag.task?.title || ag.title || ag.agent || 'Agent 会话'}</strong>
                    <span className={`tar-badge ${agentStateTone(ag.state)}`}>{ag.state}</span>
                  </div>
                  <div className="tar-row-between">
                    <span className="tar-mono tar-xs tar-muted tar-truncate">
                      {ag.agent || 'unknown'} · {isTerminal ? `term:${ag.terminalId}` : '纯 Chat 会话'}
                      {ag.stateStartedAt ? ` · ${formatAge(ag.stateStartedAt, state.nowMs)}` : ''}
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

      {/* 6. Plugin Health, dataDir & Migration Diagnostics */}
      <div className="tar-card tar-card-tight" data-testid="status-diagnostics-card">
        <strong className="tar-section-title">插件健康诊断、dataDir 与迁移状态</strong>
        <div className="tar-metrics-grid">
          <div className="tar-metric-tile">
            <span className="tar-metric-label">插件版本</span>
            <span className="tar-metric-value tar-mono">{snap?.pluginVersion || '0.5.0'}</span>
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
              v{migration?.schemaVersion ?? 5} · {migration?.status || 'ok'}
            </span>
          </div>
        </div>

        <div className="tar-col" style={{ gap: '4px' }}>
          <span className="tar-label">dataDir（唯一真源根目录）</span>
          <div className="tar-row-between">
            <code className="tar-mono tar-xs tar-truncate">{snap?.dataDir || '—'}</code>
            {snap?.dataDir ? (
              <button
                type="button"
                className="tar-btn is-xs is-ghost"
                onClick={() => void controller.copyText(snap.dataDir, '已复制 dataDir 路径')}
              >
                复制
              </button>
            ) : null}
          </div>
          {focusedWs?.path ? (
            <span className="tar-muted tar-xs">
              当前工作区：{focusedWs.name} ({focusedWs.branch || 'detached'}) · <code className="tar-mono">{focusedWs.path}</code>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}
