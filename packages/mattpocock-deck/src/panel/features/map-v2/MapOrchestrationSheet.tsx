/**
 * src/panel/features/map-v2/MapOrchestrationSheet.tsx —— v0.3 Map V2 一键 DAG 编排发起卡
 *
 * 从当前探索地图 / 规格容器提取未完成工单与依赖关系，调用 `deck.agents.catalog` 列出本机可用 Agent/模型，
 * 确认后调 `deck.orchestration.launch` 落盘编排简报并拉起 Coordinator Chat。
 */
import * as React from 'react'

import type {
  AgentCatalogData,
  EffortLevel,
  OrchestrationTicketNode,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.js'
import type { OrcaRpcClient } from '../../rpc/OrcaRpcClient.js'
import { AgentSelector, formatAgentOptionLabel } from '../../shared/AgentSelector.js'
import type { LocaleCode } from '../../state/shared-prefs.js'

export interface MapOrchestrationSheetProps {
  readonly rpc: OrcaRpcClient
  readonly activeCwd: string
  readonly defaultObjective: string
  readonly tickets: readonly OrchestrationTicketNode[]
  readonly locale: LocaleCode
  readonly onClose: () => void
  readonly onLaunched: (msg: string) => void
}

export function MapOrchestrationSheet({
  rpc,
  activeCwd,
  defaultObjective,
  tickets,
  locale,
  onClose,
  onLaunched,
}: MapOrchestrationSheetProps) {
  const isZh = locale !== 'en'
  const t = (zh: string, en: string): string => (isZh ? zh : en)

  const [objective, setObjective] = React.useState(defaultObjective)
  const [selectedKeys, setSelectedKeys] = React.useState<Set<string>>(
    () => new Set(tickets.map((tk) => tk.ticketKey)),
  )
  const [ticketAgents, setTicketAgents] = React.useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const tk of tickets) {
      if (tk.agent && tk.agent.trim()) initial[tk.ticketKey] = tk.agent.trim()
    }
    return initial
  })
  const [catalog, setCatalog] = React.useState<AgentCatalogData | null>(null)
  const [agent, setAgent] = React.useState('claude')
  const [model, setModel] = React.useState('')
  const [effort, setEffort] = React.useState<EffortLevel>('')
  const [worktreeMode, setWorktreeMode] = React.useState<'new-child' | 'current'>('new-child')
  const [launching, setLaunching] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let alive = true
    rpc.invoke('deck.agents.catalog', { cwd: activeCwd, includeModels: true }).then(
      (data) => {
        if (!alive || !data) return
        setCatalog(data)
        if (data.selectedAgent) setAgent(data.selectedAgent)
      },
      () => {},
    )
    return () => { alive = false }
  }, [activeCwd, rpc])

  const loadModelsForAgent = React.useCallback((nextAgent: string) => {
    setAgent(nextAgent)
    setModel('')
    setEffort('')
    void rpc.invoke('deck.agents.catalog', { cwd: activeCwd, agent: nextAgent, includeModels: true }).then(
      (data) => { if (data) setCatalog(data) },
      () => {},
    )
  }, [activeCwd, rpc])

  const selectedModelInfo = React.useMemo(
    () => catalog?.models.find((m) => m.id === model) ?? null,
    [catalog, model],
  )

  const toggleTicket = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleLaunch = async () => {
    const chosen: OrchestrationTicketNode[] = tickets
      .filter((tk) => selectedKeys.has(tk.ticketKey))
      .map((tk) => {
        const overrideAgent = ticketAgents[tk.ticketKey]?.trim()
        if (overrideAgent) return { ...tk, agent: overrideAgent }
        const { agent: _omitted, ...rest } = tk
        return rest
      })
    if (chosen.length === 0) {
      setError(t('请至少选择一张工单', 'Select at least one ticket'))
      return
    }
    setLaunching(true)
    setError(null)
    try {
      const res = await rpc.invoke('deck.orchestration.launch', {
        cwd: activeCwd,
        objective: objective.trim() || defaultObjective,
        tickets: chosen,
        agent: agent.trim() || 'claude',
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(model.trim() && effort ? { effort } : {}),
        worktreeMode,
        autoFocus: true,
      }, { timeoutMs: 45_000 })
      if (!res.ok) {
        setError(res.message || t('发起编排失败', 'Failed to launch orchestration'))
        return
      }
      onLaunched(res.message || t('已拉起编排领队 Chat', 'Launched Orchestration Coordinator Chat'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLaunching(false)
    }
  }

  return (
    <section className="ms-pixel-card ms-orch-sheet" data-testid="map-orchestration-sheet">
      <div className="ms-wr-top">
        <h3 className="ms-pixel-card-title">{t('Orca 原生 DAG 编排', 'Orca Native DAG Orchestration')}</h3>
        <button type="button" className="ms-btn is-ghost ms-wr-btn" onClick={onClose} disabled={launching}>
          {t('收起', 'Close')}
        </button>
      </div>
      <p className="ms-muted-text">
        {t(
          '将选中的工单与依赖关系整理为编排简报，以 Chat 形态拉起领队（Coordinator）按波次并发派发受监管 Worker。',
          'Writes a structured DAG brief and launches a Coordinator Chat to dispatch supervised workers by wave.',
        )}
      </p>

      <div className="orca-field">
        <label className="orca-field-label" htmlFor="ms-orch-objective">{t('编排目标', 'Objective')}</label>
        <input
          id="ms-orch-objective"
          className="orca-input"
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          disabled={launching}
        />
      </div>

      <div className="orca-field">
        <span className="orca-field-label" data-testid="map-orch-tickets-heading">
          {t(`按票指定 Worker Agent (${selectedKeys.size}/${tickets.length})`, `Per-ticket Worker Agent (${selectedKeys.size}/${tickets.length})`)}
        </span>
        <div className="ms-orch-ticket-picks">
          {tickets.map((tk) => {
            const checked = selectedKeys.has(tk.ticketKey)
            const pickedAgent = ticketAgents[tk.ticketKey] ?? ''
            return (
              <div key={tk.ticketKey} className="ms-orch-ticket-row" data-testid={`map-orch-ticket-row-${tk.ticketKey}`}>
                <label className="orca-check ms-orch-ticket-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={launching}
                    onChange={() => toggleTicket(tk.ticketKey)}
                  />
                  <span className="ms-orch-ticket-title">
                    #{tk.ticketKey} {tk.title}
                    {tk.deps && tk.deps.length > 0 ? ` ← ${tk.deps.map((d) => `#${d}`).join(', ')}` : ''}
                  </span>
                </label>
                <select
                  className="orca-input ms-orch-ticket-agent"
                  data-testid={`map-orch-ticket-agent-${tk.ticketKey}`}
                  aria-label={t(`工单 #${tk.ticketKey} 的 Worker Agent`, `Worker Agent for ticket #${tk.ticketKey}`)}
                  value={pickedAgent}
                  disabled={launching || !checked}
                  onChange={(e) => {
                    const nextVal = e.target.value
                    setTicketAgents((prev) => ({ ...prev, [tk.ticketKey]: nextVal }))
                  }}
                >
                  <option value="">{t('跟随领队', 'Follow Coordinator')}</option>
                  {pickedAgent && !(catalog?.agents ?? []).some((a) => a.id === pickedAgent) && (
                    <option value={pickedAgent}>
                      {isZh ? `${pickedAgent}（未检测到）` : `${pickedAgent} (not detected)`}
                    </option>
                  )}
                  {(catalog?.agents ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {formatAgentOptionLabel(a)}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>
      </div>

      <div className="ms-orch-grid">
        <div className="orca-field">
          <label className="orca-field-label" htmlFor="ms-orch-agent">{t('领队 Agent', 'Coordinator Agent')}</label>
          <AgentSelector
            id="ms-orch-agent"
            testId="map-orch-agent"
            value={agent}
            agents={catalog?.agents ?? []}
            available={Boolean(catalog?.available)}
            locale={locale}
            disabled={launching}
            fallbackHint={catalog?.detail}
            onChange={(nextAgent) => {
              if (catalog?.available) loadModelsForAgent(nextAgent)
              else setAgent(nextAgent)
            }}
          />
        </div>

        <div className="orca-field">
          <label className="orca-field-label" htmlFor="ms-orch-wt">{t('Worker 隔离', 'Worker Isolation')}</label>
          <select
            id="ms-orch-wt"
            className="orca-input"
            value={worktreeMode}
            disabled={launching}
            onChange={(e) => setWorktreeMode(e.target.value === 'current' ? 'current' : 'new-child')}
          >
            <option value="new-child">{t('独立子 Worktree（推荐）', 'Isolated child worktree')}</option>
            <option value="current">{t('复用当前工作区', 'Share current workspace')}</option>
          </select>
        </div>
      </div>

      {catalog && catalog.models.length > 0 && (
        <div className="ms-orch-grid">
          <div className="orca-field">
            <label className="orca-field-label" htmlFor="ms-orch-model">{t('模型（可选）', 'Model (optional)')}</label>
            <select
              id="ms-orch-model"
              className="orca-input"
              value={model}
              disabled={launching}
              onChange={(e) => { setModel(e.target.value); setEffort('') }}
            >
              <option value="">{t('跟随 Agent 默认', 'Agent default')}</option>
              {catalog.models.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </div>
          {selectedModelInfo && selectedModelInfo.efforts.length > 0 && (
            <div className="orca-field">
              <label className="orca-field-label" htmlFor="ms-orch-effort">{t('思考强度', 'Effort')}</label>
              <select
                id="ms-orch-effort"
                className="orca-input"
                value={effort}
                disabled={launching}
                onChange={(e) => setEffort(e.target.value as EffortLevel)}
              >
                <option value="">{t('模型默认', 'Model default')}</option>
                {selectedModelInfo.efforts.map((ef) => (
                  <option key={ef.value} value={ef.value}>{ef.label}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {error && <p className="orca-inline-error" role="alert" data-testid="map-orch-error">{error}</p>}

      <div className="ms-wr-actions">
        <button
          type="button"
          className="ms-btn is-primary"
          data-testid="map-orch-launch-btn"
          disabled={launching || selectedKeys.size === 0}
          onClick={() => void handleLaunch()}
        >
          {launching ? t('正在拉起领队 Chat…', 'Launching Coordinator…') : t('启动编排领队 Chat', 'Launch Coordinator Chat')}
        </button>
        <button type="button" className="ms-btn is-ghost" disabled={launching} onClick={onClose}>
          {t('取消', 'Cancel')}
        </button>
      </div>
    </section>
  )
}
