/**
 * src/panel/features/map-v2/MapOrchestrationSheet.tsx —— Map DAG 编排 DetailShell 子视图（FS-14：逐票 Agent 矩阵默认折叠 + 吸底提交栏，不做 O6）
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
import { DetailShell } from '../../shared/DetailShell.js'
import { Icon } from '../../shared/icons.js'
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
  const [ticketsExpanded, setTicketsExpanded] = React.useState(false)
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

  const customAgentCount = React.useMemo(() => {
    let n = 0
    for (const tk of tickets) {
      if (selectedKeys.has(tk.ticketKey) && ticketAgents[tk.ticketKey]?.trim()) {
        n += 1
      }
    }
    return n
  }, [selectedKeys, ticketAgents, tickets])

  const toggleTicket = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleSelectAll = () => {
    setSelectedKeys(new Set(tickets.map((tk) => tk.ticketKey)))
  }

  const handleInvertSelection = () => {
    setSelectedKeys((prev) => {
      const next = new Set<string>()
      for (const tk of tickets) {
        if (!prev.has(tk.ticketKey)) next.add(tk.ticketKey)
      }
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

  const summaryHeading = isZh
    ? `纳入工单：已选 ${selectedKeys.size}/${tickets.length} 张 · ${customAgentCount > 0 ? `${customAgentCount} 票指定 Agent` : '全部跟随主控'}`
    : `Tickets: ${selectedKeys.size}/${tickets.length} selected · ${customAgentCount > 0 ? `${customAgentCount} custom Agent` : 'all follow Coordinator'}`

  return (
    <DetailShell
      as="section"
      className="ms-orch-sheet"
      testId="map-orchestration-sheet"
      ariaLabel={t('Orca 原生 DAG 编排', 'Orca Native DAG Orchestration')}
      backTestId="map-orch-back-btn"
      backLabel={`← ${t('返回', 'Back')}`}
      onBack={onClose}
      headerLeading={
        <h3 className="ms-orch-sheet-title">{t('编排此图', 'Orchestrate Map')}</h3>
      }
      footer={
        <div className="ms-orch-footer-actions">
          <button
            type="button"
            className="ms-btn ms-orch-cancel-btn"
            data-testid="map-orch-cancel-btn"
            disabled={launching}
            onClick={onClose}
          >
            {t('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="ms-btn is-primary ms-orch-launch-btn"
            data-testid="map-orch-launch-btn"
            disabled={launching || selectedKeys.size === 0}
            onClick={() => void handleLaunch()}
          >
            {launching
              ? t('正在拉起领队 Chat…', 'Launching Coordinator…')
              : t(`启动编排（${selectedKeys.size} 张）`, `Launch Orchestration (${selectedKeys.size})`)}
          </button>
        </div>
      }
    >
      <p className="ms-muted-text ms-orch-intro">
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

      {/* FS-14：逐票 Agent 矩阵默认折叠，展开提供全选/反选与逐票 Agent 指定 */}
      <details
        className="ms-orch-tickets-details"
        data-testid="map-orch-tickets-details"
        open={ticketsExpanded}
        onToggle={(e) => setTicketsExpanded(Boolean((e.currentTarget as HTMLDetailsElement).open))}
      >
        <summary
          className="ms-orch-tickets-summary"
          data-testid="map-orch-tickets-toggle"
        >
          <span className="ms-orch-tickets-summary-text" data-testid="map-orch-tickets-heading">
            {summaryHeading}
          </span>
          <span className="ms-orch-tickets-summary-cue">
            <span>{ticketsExpanded ? t('收起', 'Done') : t('调整', 'Adjust')}</span>
            <Icon name={ticketsExpanded ? 'chevron-up' : 'chevron-down'} size={14} />
          </span>
        </summary>

        <div className="ms-orch-tickets-panel">
          <div className="ms-orch-tickets-toolbar">
            <button
              type="button"
              className="ms-btn is-ghost is-sm"
              data-testid="map-orch-select-all"
              disabled={launching}
              onClick={handleSelectAll}
            >
              {t('全选', 'Select all')}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost is-sm"
              data-testid="map-orch-invert"
              disabled={launching}
              onClick={handleInvertSelection}
            >
              {t('反选', 'Invert')}
            </button>
          </div>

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
      </details>

      {error && <p className="orca-inline-error" role="alert" data-testid="map-orch-error">{error}</p>}
    </DetailShell>
  )
}
