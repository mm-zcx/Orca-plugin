/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type {
  FallbackHop,
  OrcaAgentCatalog,
  OrcaAgentInfo,
  OverflowPolicy,
  TrackKey,
  WorkspaceIsolation,
} from '../../protocol'
import {
  CAP_PRESETS,
  computeRemainingMs,
  defaultHopForAgent,
  evaluateHopHealth,
  findAgentInfo,
  findModelInfo,
  formatShortCountdown,
  getActiveCooldownEntries,
  getAgentConcurrencyStats,
  getInlineSurfaceHint,
  getKnownAgents,
  resolveEffectiveRoutePreview,
  TRACK_META,
} from '../failover-ui'
import type { TarPanelController, TarPanelState } from '../state'

export interface RoutingViewProps {
  state: TarPanelState
  controller: TarPanelController
}

function renderHopEditorFields(
  draft: FallbackHop,
  agents: OrcaAgentInfo[],
  agentCatalog: OrcaAgentCatalog | null,
  worktreeMode: WorkspaceIsolation,
  testIdPrefix: string,
  onChange: (next: FallbackHop) => void,
): VNode {
  const ag = findAgentInfo(agentCatalog, draft.agent) || agents.find((a) => a.id === draft.agent)
  const models = ag?.models || []
  const mod = findModelInfo(agentCatalog, draft.agent, draft.model)
  const efforts = mod?.efforts || []
  const chatEfforts = mod?.chatEfforts || []
  const hint = getInlineSurfaceHint(draft, worktreeMode, agentCatalog)

  return (
    <div className="tar-col">
      <div className="tar-grid-2">
        <div className="tar-field">
          <label className="tar-label">Agent</label>
          <select
            className="tar-select"
            data-testid={`${testIdPrefix}-agent`}
            value={draft.agent}
            onChange={(e: Event) => {
              const nextAgent = (e.target as HTMLSelectElement).value
              onChange(defaultHopForAgent(agentCatalog, nextAgent))
            }}
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.id}){a.available ? '' : ' [不可用]'}
              </option>
            ))}
            {!agents.some((a) => a.id === draft.agent) ? (
              <option value={draft.agent}>{draft.agent}</option>
            ) : null}
          </select>
        </div>

        <div className="tar-field">
          <label className="tar-label">Model</label>
          <select
            className="tar-select"
            data-testid={`${testIdPrefix}-model`}
            value={draft.model}
            onChange={(e: Event) => {
              const nextModel = (e.target as HTMLSelectElement).value
              const nextMod = findModelInfo(agentCatalog, draft.agent, nextModel)
              const nextEffort = nextMod?.effortsKnown === false
                ? 'auto'
                : (nextMod?.defaultEffort || 'auto')
              onChange({ ...draft, model: nextModel, effort: nextEffort })
            }}
          >
            <option value="auto">auto</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            {draft.model && draft.model !== 'auto' && !models.some((m) => m.id === draft.model) ? (
              <option value={draft.model}>{draft.model}</option>
            ) : null}
          </select>
        </div>
      </div>

      <div className="tar-field">
        <label className="tar-label">Effort</label>
        <select
          className="tar-select"
          data-testid={`${testIdPrefix}-effort`}
          value={draft.effort}
          onChange={(e: Event) => onChange({ ...draft, effort: (e.target as HTMLSelectElement).value })}
        >
          <option value="auto">
            auto{mod?.effortsKnown === false ? '（自动省略）' : ''}
          </option>
          {efforts.map((ef) => (
            <option key={ef.value} value={ef.value}>
              {ef.label} ({ef.value})
            </option>
          ))}
          {chatEfforts.map((ce) => (
            <option key={`chat:${ce.value}`} value={ce.value}>
              {ce.label} ({ce.value} · Chat-only)
            </option>
          ))}
          {draft.effort
            && draft.effort !== 'auto'
            && !efforts.some((ef) => ef.value === draft.effort)
            && !chatEfforts.some((ce) => ce.value === draft.effort) ? (
              <option value={draft.effort}>{draft.effort}</option>
            ) : null}
        </select>
      </div>

      {hint ? (
        <div
          className={`tar-inline-note${hint.tone === 'warning' ? ' is-warning' : ''}`}
          data-testid={`${testIdPrefix}-surface-hint`}
        >
          {hint.text}
        </div>
      ) : null}
    </div>
  )
}

export function RoutingView({ state, controller }: RoutingViewProps): VNode {
  const agents = getKnownAgents(state.agentCatalog, state.config, state.status)
  const tracks = state.routingTracksDraft || state.config?.routing?.tracks || null
  const concurrencyCfg = state.config?.routing?.concurrency || {
    overflowPolicy: 'spillover' as OverflowPolicy,
    countWaitingAsActive: false,
  }
  const agentPolicies = state.config?.routing?.agentPolicies || {}
  const divisionOverrides = Object.entries(state.config?.routing?.divisions || {})
  const roleOverrides = Object.entries(state.config?.routing?.agents || {})
  const activeCooldowns = getActiveCooldownEntries(state.status, state.nowMs)

  return (
    <div className="tar-section" data-testid="view-routing">
      {/* 1. Compact Probe, Auto-Recommend, Agent Health Chips & 1-Line Q3=B Disclosure */}
      <div className="tar-card tar-card-tight">
        <div className="tar-row-between">
          <div className="tar-col" style={{ gap: '1px' }}>
            <strong className="tar-section-title">本机 Agent 健康与并发</strong>
            <span className="tar-muted tar-xs">
              已探测 {agents.length} 个 · 点击芯片跳策略
            </span>
          </div>
          <div className="tar-row" style={{ gap: '4px' }}>
            <button
              type="button"
              className="tar-btn is-xs is-outline"
              data-testid="routing-probe-btn"
              disabled={state.routingBusy}
              onClick={() => void controller.probeAgents()}
            >
              {state.routingBusy ? '探测中…' : '探针'}
            </button>
            <button
              type="button"
              className="tar-btn is-xs is-primary"
              data-testid="routing-auto-recommend-btn"
              disabled={state.routingBusy}
              onClick={() => void controller.autoRecommendTracks()}
            >
              智能推荐三轨
            </button>
          </div>
        </div>

        {/* Compact Agent Health Chip Strip */}
        <div className="tar-row" style={{ gap: '4px' }} data-testid="routing-agent-health-strip">
          {agents.map((ag) => {
            const stats = getAgentConcurrencyStats(state.status, state.config, ag.id)
            const agentCd = activeCooldowns.find((c) => c.scope === 'agent' && c.agent === ag.id)
            const modelCdCount = activeCooldowns.filter((c) => c.scope === 'model' && c.agent === ag.id).length
            let tone = 'is-success'
            let label = `${ag.id} ${stats.active}/${stats.cap === null ? '∞' : stats.cap}`
            if (!ag.available) {
              tone = 'is-warning'
              label = `${ag.id} 不可用`
            } else if (agentCd) {
              tone = 'is-danger'
              const rem = computeRemainingMs(agentCd, state.nowMs)
              label = `${ag.id} 冷却 ${formatShortCountdown(rem)}`
            } else if (modelCdCount > 0) {
              tone = 'is-warning'
              label = `${ag.id} ${stats.active}/${stats.cap === null ? '∞' : stats.cap} · 模型冷却`
            } else if (stats.isFull) {
              tone = 'is-warning'
              label = `${ag.id} ${stats.active}/${stats.cap} 满载`
            }
            return (
              <button
                key={ag.id}
                type="button"
                className={`tar-badge is-clickable ${tone}`}
                data-testid={`agent-chip-${ag.id}`}
                title={`点击展开并滚动至 ${ag.id} 并发与兜底策略`}
                onClick={() => controller.jumpToAgentPolicy(ag.id)}
              >
                {label}
              </button>
            )
          })}
        </div>

        {/* 1-Line Collapsible Q3=B Disclosure Bar */}
        <button
          type="button"
          className="tar-disclosure-btn"
          data-testid="routing-surface-disclosure-btn"
          aria-expanded={state.surfaceDisclosureOpen ? 'true' : 'false'}
          onClick={() => controller.setState({ surfaceDisclosureOpen: !state.surfaceDisclosureOpen })}
        >
          <span>Surface 保真规则（Q3=B）</span>
          <span className="tar-muted">{state.surfaceDisclosureOpen ? '▾' : '▸'}</span>
        </button>

        {state.surfaceDisclosureOpen ? (
          <div className="tar-banner is-info tar-xs" data-testid="routing-surface-constraints">
            <span>
              • <strong>dsh</strong>：Terminal / <code className="tar-mono">worker-start</code> 主动剥离{' '}
              <code className="tar-mono">--model</code>/<code className="tar-mono">--effort</code>；面板 Quick Dispatch 自动补{' '}
              <code className="tar-mono">--surface chat</code> 保真。
            </span>
            <span>
              • <strong>opencode</strong>：新建 <code className="tar-mono">new-child</code> 剥离 model/effort；
              <code className="tar-mono">--retry-of</code> 复用 worktree 时保留（含 <code className="tar-mono">#variant</code> 剥离 effort）。
            </span>
            <span>
              • <strong>chatEfforts</strong>（如 Claude <code className="tar-mono">ultracode</code>）：仅 Chat 面生效；
              <code className="tar-mono">worker-start</code> 降档并写 <code className="tar-mono">fidelityAdjustments[]</code>。
            </span>
            <span>
              • <strong>antigravity</strong>：<code className="tar-mono">effortsKnown=false</code> 自动省略{' '}
              <code className="tar-mono">--effort</code>。
            </span>
          </div>
        ) : null}
      </div>

      {/* 2. Three Tracks (1-Line Primary Summary + Compact Numbered Fallback Chain) */}
      {tracks ? (
        <div className="tar-col" style={{ gap: '8px' }} data-testid="routing-tracks-card">
          {TRACK_META.map(({ key, title }) => {
            const cfg = tracks[key]
            const fallbacks = cfg.fallbacks || []
            const resolved = resolveEffectiveRoutePreview(
              state.status,
              state.config,
              state.agentCatalog,
              key,
              state.nowMs,
            )
            const primaryHealth = resolved.hops[0].health
            const primaryHint = getInlineSurfaceHint(cfg, cfg.worktreeMode, state.agentCatalog)
            const isEditingPrimary = state.editingPrimaryTrack === key
            const isAddingHop = state.addingHopTrack === key
            const agInfo = findAgentInfo(state.agentCatalog, cfg.agent)
            const primaryModels = agInfo?.models || []
            const primaryMod = findModelInfo(state.agentCatalog, cfg.agent, cfg.model)
            const inheritedGlobal = resolved.hops.filter((h) => h.sourceLayer === 'agent-policy')

            let statusTone = 'is-success'
            let statusText = '主路由就绪'
            if (resolved.decision === 'spilled_over' || resolved.decision === 'failover_prelaunch') {
              statusTone = 'is-warning'
              statusText = `将切 备${resolved.selected.hopIndex}: ${resolved.selected.agent}`
            } else if (resolved.decision === 'degraded_all_cooled') {
              statusTone = 'is-danger'
              statusText = '全冷却降级'
            } else if (resolved.decision === 'serialized_all_full' || resolved.decision === 'serialized_policy') {
              statusTone = 'is-warning'
              statusText = '满载串行'
            } else if (resolved.decision === 'unavailable_all') {
              statusTone = 'is-danger'
              statusText = '全部不可用'
            }

            return (
              <div key={key} className="tar-track-card" data-testid={`track-card-${key}`}>
                <div className="tar-row-between">
                  <div className="tar-row" style={{ gap: '5px' }}>
                    <strong className="tar-section-title">{title}</strong>
                    <span className="tar-badge">{cfg.worktreeMode}</span>
                  </div>
                  <span className={`tar-badge ${statusTone}`}>{statusText}</span>
                </div>

                {/* Primary 1-Line Summary + Inline Edit */}
                <div className="tar-track-primary">
                  <div className="tar-row-between" style={{ flexWrap: 'nowrap' }}>
                    <div className="tar-row-nowrap" style={{ minWidth: 0, flex: '1 1 auto' }}>
                      <span className="tar-hop-rank is-primary">主</span>
                      <span
                        className="tar-mono tar-truncate"
                        title={`${cfg.agent} · ${cfg.model} · ${cfg.effort}`}
                      >
                        <strong>{cfg.agent}</strong> · {cfg.model} · {cfg.effort}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="tar-btn is-xs is-ghost"
                      data-testid={`edit-primary-${key}`}
                      onClick={() =>
                        controller.setState({
                          editingPrimaryTrack: isEditingPrimary ? null : key,
                        })
                      }
                    >
                      {isEditingPrimary ? '收起' : '编辑'}
                    </button>
                  </div>

                  {primaryHealth.status !== 'eligible' ? (
                    <span
                      className={`tar-inline-note ${primaryHealth.status === 'cap_full' ? 'is-warning' : 'is-danger'}`}
                    >
                      主路由状态：{primaryHealth.label}
                    </span>
                  ) : null}

                  {primaryHint && !isEditingPrimary ? (
                    <span
                      className={`tar-inline-note${primaryHint.tone === 'warning' ? ' is-warning' : ''}`}
                      data-testid={`track-${key}-primary-hint`}
                    >
                      {primaryHint.text}
                    </span>
                  ) : null}

                  {isEditingPrimary ? (
                    <div
                      className="tar-col"
                      style={{ gap: '6px', marginTop: '4px', paddingTop: '6px', borderTop: '1px dashed var(--tar-border)' }}
                    >
                      <div className="tar-grid-2">
                        <div className="tar-field">
                          <label className="tar-label">主 Agent</label>
                          <select
                            className="tar-select"
                            data-testid={`track-${key}-agent`}
                            value={cfg.agent}
                            onChange={(e: Event) => {
                              const nextAgent = (e.target as HTMLSelectElement).value
                              const nextHop = defaultHopForAgent(state.agentCatalog, nextAgent)
                              controller.updateTrackDraft(key, {
                                agent: nextHop.agent,
                                model: nextHop.model,
                                effort: nextHop.effort,
                              })
                            }}
                          >
                            {agents.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name} ({a.id}){a.available ? '' : ' [不可用]'}
                              </option>
                            ))}
                            {!agents.some((a) => a.id === cfg.agent) ? (
                              <option value={cfg.agent}>{cfg.agent}</option>
                            ) : null}
                          </select>
                        </div>

                        <div className="tar-field">
                          <label className="tar-label">Model</label>
                          <select
                            className="tar-select"
                            data-testid={`track-${key}-model`}
                            value={cfg.model}
                            onChange={(e: Event) =>
                              controller.updateTrackDraft(key, { model: (e.target as HTMLSelectElement).value })
                            }
                          >
                            <option value="auto">auto</option>
                            {primaryModels.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                            {cfg.model && cfg.model !== 'auto' && !primaryModels.some((m) => m.id === cfg.model) ? (
                              <option value={cfg.model}>{cfg.model}</option>
                            ) : null}
                          </select>
                        </div>
                      </div>

                      <div className="tar-grid-2">
                        <div className="tar-field">
                          <label className="tar-label">Effort</label>
                          <select
                            className="tar-select"
                            data-testid={`track-${key}-effort`}
                            value={cfg.effort}
                            onChange={(e: Event) =>
                              controller.updateTrackDraft(key, { effort: (e.target as HTMLSelectElement).value })
                            }
                          >
                            <option value="auto">auto</option>
                            {(primaryMod?.efforts || []).map((ef) => (
                              <option key={ef.value} value={ef.value}>
                                {ef.label} ({ef.value})
                              </option>
                            ))}
                            {(primaryMod?.chatEfforts || []).map((ce) => (
                              <option key={`chat:${ce.value}`} value={ce.value}>
                                {ce.label} ({ce.value} · Chat-only)
                              </option>
                            ))}
                            {cfg.effort
                              && cfg.effort !== 'auto'
                              && !(primaryMod?.efforts || []).some((ef) => ef.value === cfg.effort)
                              && !(primaryMod?.chatEfforts || []).some((ce) => ce.value === cfg.effort) ? (
                                <option value={cfg.effort}>{cfg.effort}</option>
                              ) : null}
                          </select>
                        </div>

                        <div className="tar-field">
                          <label className="tar-label">Isolation</label>
                          <select
                            className="tar-select"
                            data-testid={`track-${key}-isolation`}
                            value={cfg.worktreeMode}
                            onChange={(e: Event) =>
                              controller.updateTrackDraft(key, {
                                worktreeMode: (e.target as HTMLSelectElement).value as WorkspaceIsolation,
                              })
                            }
                          >
                            <option value="current">current（当前工作区）</option>
                            <option value="new-child">new-child（独立子 Worktree）</option>
                          </select>
                        </div>
                      </div>

                      {primaryHint ? (
                        <span className={`tar-inline-note${primaryHint.tone === 'warning' ? ' is-warning' : ''}`}>
                          {primaryHint.text}
                        </span>
                      ) : null}

                      <div className="tar-row" style={{ justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="tar-btn is-xs is-outline"
                          onClick={() => controller.setState({ editingPrimaryTrack: null })}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="tar-btn is-xs is-primary"
                          data-testid={`save-primary-${key}`}
                          disabled={state.routingBusy}
                          onClick={() => void controller.saveTracks()}
                        >
                          保存主路由
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Ordered Fallback Chain (备1–备3) */}
                <div className="tar-hop-list" data-testid={`track-fallbacks-${key}`}>
                  {fallbacks.length === 0 ? (
                    <span className="tar-xs tar-muted">未配置轨道备用项（仍会继承 Agent 全局兜底）</span>
                  ) : (
                    fallbacks.map((hop, idx) => {
                      const hHealth = evaluateHopHealth(
                        state.status,
                        state.config,
                        state.agentCatalog,
                        hop,
                        state.nowMs,
                      )
                      const hHint = getInlineSurfaceHint(hop, cfg.worktreeMode, state.agentCatalog)
                      const isEditing = state.editingHop?.trackKey === key && state.editingHop?.hopIndex === idx
                      const rowCls = isEditing
                        ? 'is-editing'
                        : (hHealth.status === 'cooled_agent' || hHealth.status === 'cooled_model')
                          ? 'is-cooled'
                          : hHealth.status === 'cap_full'
                            ? 'is-full'
                            : ''

                      return (
                        <div key={`${key}-hop-${idx}`} className={`tar-hop-row ${rowCls}`} data-testid={`hop-${key}-${idx}`}>
                          <div className="tar-row-between" style={{ flexWrap: 'nowrap' }}>
                            <div className="tar-row-nowrap" style={{ minWidth: 0, flex: '1 1 auto' }}>
                              <span className="tar-hop-rank">备{idx + 1}</span>
                              <strong className="tar-mono tar-truncate">{hop.agent}</strong>
                            </div>
                            <div className="tar-hop-actions">
                              <button
                                type="button"
                                className="tar-btn is-icon is-ghost"
                                title="上移"
                                data-testid={`hop-${key}-${idx}-up`}
                                disabled={idx === 0 || state.routingBusy}
                                onClick={() => void controller.moveTrackFallback(key, idx, -1)}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="tar-btn is-icon is-ghost"
                                title="下移"
                                data-testid={`hop-${key}-${idx}-down`}
                                disabled={idx === fallbacks.length - 1 || state.routingBusy}
                                onClick={() => void controller.moveTrackFallback(key, idx, 1)}
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className="tar-btn is-icon is-ghost"
                                title="编辑"
                                data-testid={`hop-${key}-${idx}-edit`}
                                disabled={state.routingBusy}
                                onClick={() => controller.startEditTrackFallback(key, idx)}
                              >
                                ✎
                              </button>
                              <button
                                type="button"
                                className="tar-btn is-icon is-ghost"
                                title="删除"
                                data-testid={`hop-${key}-${idx}-remove`}
                                disabled={state.routingBusy}
                                onClick={() => void controller.removeTrackFallback(key, idx)}
                              >
                                ×
                              </button>
                            </div>
                          </div>

                          <div className="tar-row-between" style={{ gap: '4px', flexWrap: 'nowrap' }}>
                            <span className="tar-mono tar-xs tar-muted tar-truncate">
                              {hop.model} · {hop.effort}
                            </span>
                            <span
                              className={`tar-badge ${
                                hHealth.status === 'eligible'
                                  ? 'is-success'
                                  : hHealth.status === 'cap_full'
                                    ? 'is-warning'
                                    : 'is-danger'
                              }`}
                            >
                              {hHealth.label}
                            </span>
                          </div>

                          {hHint && !isEditing ? (
                            <div
                              className={`tar-inline-note${hHint.tone === 'warning' ? ' is-warning' : ''}`}
                              data-testid={`hop-${key}-${idx}-surface-hint`}
                            >
                              {hHint.text}
                            </div>
                          ) : null}

                          {isEditing ? (
                            <div
                              className="tar-col"
                              style={{ marginTop: '4px', paddingTop: '5px', borderTop: '1px dashed var(--tar-border)' }}
                              data-testid={`edit-hop-form-${key}-${idx}`}
                            >
                              {renderHopEditorFields(
                                state.hopDraft,
                                agents,
                                state.agentCatalog,
                                cfg.worktreeMode,
                                `edit-hop-${key}-${idx}`,
                                (next) => controller.setState({ hopDraft: next }),
                              )}
                              <div className="tar-row" style={{ justifyContent: 'flex-end' }}>
                                <button
                                  type="button"
                                  className="tar-btn is-xs is-outline"
                                  onClick={() => controller.setState({ editingHop: null })}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="tar-btn is-xs is-primary"
                                  data-testid={`save-hop-edit-${key}-${idx}`}
                                  disabled={state.routingBusy}
                                  onClick={() => void controller.updateTrackFallback(key, idx)}
                                >
                                  保存
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      )
                    })
                  )}

                  {inheritedGlobal.length > 0 ? (
                    <div className="tar-xs tar-muted" style={{ padding: '2px 4px' }}>
                      + 继承全局兜底：
                      {inheritedGlobal.map((g, i) => (
                        <span key={`${g.agent}-${g.model}-${i}`} className="tar-mono">
                          {i > 0 ? ' → ' : ''}
                          {g.agent}/{g.model}
                        </span>
                      ))}
                      （合成上限 4 跳）
                    </div>
                  ) : null}

                  {isAddingHop ? (
                    <div className="tar-hop-row is-editing" data-testid={`add-hop-form-${key}`}>
                      <span className="tar-xs" style={{ fontWeight: '600' }}>
                        新增轨道备用项（最多 3 项）
                      </span>
                      {renderHopEditorFields(
                        state.hopDraft,
                        agents,
                        state.agentCatalog,
                        cfg.worktreeMode,
                        `add-hop-${key}`,
                        (next) => controller.setState({ hopDraft: next }),
                      )}
                      <div className="tar-row" style={{ justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="tar-btn is-xs is-outline"
                          onClick={() => controller.setState({ addingHopTrack: null })}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="tar-btn is-xs is-primary"
                          data-testid={`confirm-add-hop-${key}`}
                          disabled={state.routingBusy}
                          onClick={() => void controller.addTrackFallback(key)}
                        >
                          添加
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <button
                        type="button"
                        className="tar-btn is-xs is-outline"
                        data-testid={`add-hop-btn-${key}`}
                        disabled={fallbacks.length >= 3 || state.routingBusy}
                        onClick={() => controller.startAddTrackFallback(key)}
                      >
                        + 添加备用（{fallbacks.length}/3）
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="tar-state-box">暂无三轨路由配置数据。</div>
      )}

      {/* 3. Collapsible Agent-Level Policies: Concurrency Cap, Overflow Policy & Global Fallbacks */}
      <div className="tar-card tar-card-tight" id="tar-anchor-policies" data-testid="agent-policies-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">并发上限、溢出策略与全局兜底</strong>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="toggle-policies-btn"
            onClick={() => controller.setState({ policiesOpen: !state.policiesOpen })}
          >
            {state.policiesOpen ? '收起 ▾' : '展开 ▸'}
          </button>
        </div>

        {/* Global Overflow Policy always visible */}
        <div className="tar-col" style={{ gap: '4px' }}>
          <div className="tar-row-between">
            <span className="tar-label">满并发默认策略</span>
            <span className="tar-xs tar-muted">可按 Agent 单独覆写</span>
          </div>
          <div className="tar-segmented" role="group" aria-label="全局溢出策略" data-testid="global-overflow-toggle">
            <button
              type="button"
              className={`tar-seg-btn${concurrencyCfg.overflowPolicy === 'spillover' ? ' is-active' : ''}`}
              data-testid="global-overflow-spillover"
              disabled={state.routingBusy}
              onClick={() => void controller.setGlobalConcurrency({ overflowPolicy: 'spillover' })}
            >
              同波溢出（默认）
            </button>
            <button
              type="button"
              className={`tar-seg-btn${concurrencyCfg.overflowPolicy === 'serial' ? ' is-active' : ''}`}
              data-testid="global-overflow-serial"
              disabled={state.routingBusy}
              onClick={() => void controller.setGlobalConcurrency({ overflowPolicy: 'serial' })}
            >
              保守串行
            </button>
          </div>
        </div>

        {state.policiesOpen ? (
          <div className="tar-col" style={{ gap: '6px' }} data-testid="agent-policies-body">
            <label className="tar-check-row">
              <input
                type="checkbox"
                data-testid="toggle-count-waiting"
                checked={concurrencyCfg.countWaitingAsActive}
                disabled={state.routingBusy}
                onChange={(e: Event) =>
                  void controller.setGlobalConcurrency({
                    countWaitingAsActive: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              <span>
                将 <code className="tar-mono">waiting</code> / <code className="tar-mono">blocked</code> 计入并发（默认关闭）
              </span>
            </label>

            <div className="tar-col" style={{ gap: '5px' }}>
              {agents.map((ag) => {
                const policy = agentPolicies[ag.id] || { maxConcurrent: null, fallbacks: [] }
                const stats = getAgentConcurrencyStats(state.status, state.config, ag.id)
                const agentCd = activeCooldowns.find((c) => c.scope === 'agent' && c.agent === ag.id)
                const expanded = state.expandedPolicyAgent === ag.id
                const effPolicy = policy.overflowPolicy || 'inherit'

                return (
                  <div
                    key={ag.id}
                    id={`tar-anchor-policy-${ag.id}`}
                    data-anchor={`policy-${ag.id}`}
                    className={`tar-agent-health-row${agentCd ? ' is-cooled' : stats.isFull ? ' is-full' : ''}`}
                    data-testid={`policy-agent-${ag.id}`}
                  >
                    <div
                      className="tar-row-between"
                      style={{ cursor: 'pointer' }}
                      data-testid={`policy-agent-toggle-${ag.id}`}
                      onClick={() =>
                        controller.setState({
                          expandedPolicyAgent: expanded ? null : ag.id,
                        })
                      }
                    >
                      <div className="tar-row" style={{ gap: '5px' }}>
                        <strong className="tar-mono">{ag.id}</strong>
                        <span className={`tar-badge ${agentCd ? 'is-danger' : stats.isFull ? 'is-warning' : 'is-info'}`}>
                          {stats.active}/{stats.cap === null ? '∞' : stats.cap}
                          {stats.isFull ? ' 满载' : ''}
                        </span>
                        {policy.overflowPolicy ? (
                          <span className="tar-badge">{policy.overflowPolicy === 'serial' ? '串行' : '溢出'}</span>
                        ) : null}
                      </div>
                      <span className="tar-xs tar-muted">
                        兜底 {(policy.fallbacks || []).length} · {expanded ? '▾' : '▸'}
                      </span>
                    </div>

                    <div className="tar-meter-track">
                      <div
                        className={`tar-meter-fill${agentCd ? ' is-cooled' : stats.isFull ? ' is-full' : ''}`}
                        style={{ width: `${stats.pct}%` }}
                      />
                    </div>

                    {expanded ? (
                      <div
                        className="tar-col"
                        style={{ gap: '6px', paddingTop: '4px', borderTop: '1px dashed var(--tar-border)' }}
                      >
                        <div className="tar-col" style={{ gap: '3px' }}>
                          <span className="tar-label">Concurrency Cap（本机跨工作区并发上限）</span>
                          <div className="tar-cap-pills">
                            {CAP_PRESETS.map((p) => (
                              <button
                                key={String(p.val)}
                                type="button"
                                className={`tar-cap-pill${policy.maxConcurrent === p.val ? ' is-active' : ''}`}
                                data-testid={`cap-${ag.id}-${p.val === null ? 'null' : p.val}`}
                                disabled={state.routingBusy}
                                onClick={() => void controller.setAgentPolicy(ag.id, { maxConcurrent: p.val })}
                              >
                                {p.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="tar-col" style={{ gap: '3px' }}>
                          <span className="tar-label">单 Agent 满并发覆写</span>
                          <div className="tar-segmented is-3">
                            <button
                              type="button"
                              className={`tar-seg-btn${effPolicy === 'inherit' ? ' is-active' : ''}`}
                              data-testid={`agent-overflow-${ag.id}-inherit`}
                              disabled={state.routingBusy}
                              onClick={() => void controller.setAgentPolicy(ag.id, { overflowPolicy: null })}
                            >
                              继承全局
                            </button>
                            <button
                              type="button"
                              className={`tar-seg-btn${effPolicy === 'spillover' ? ' is-active' : ''}`}
                              data-testid={`agent-overflow-${ag.id}-spillover`}
                              disabled={state.routingBusy}
                              onClick={() => void controller.setAgentPolicy(ag.id, { overflowPolicy: 'spillover' })}
                            >
                              溢出分流
                            </button>
                            <button
                              type="button"
                              className={`tar-seg-btn${effPolicy === 'serial' ? ' is-active' : ''}`}
                              data-testid={`agent-overflow-${ag.id}-serial`}
                              disabled={state.routingBusy}
                              onClick={() => void controller.setAgentPolicy(ag.id, { overflowPolicy: 'serial' })}
                            >
                              保守串行
                            </button>
                          </div>
                        </div>

                        <div className="tar-col" style={{ gap: '4px' }}>
                          <div className="tar-row-between">
                            <span className="tar-label">全局兜底映射（当该 Agent 故障时）</span>
                            {(policy.fallbacks || []).length < 3 ? (
                              <button
                                type="button"
                                className="tar-btn is-xs is-outline"
                                data-testid={`add-policy-hop-btn-${ag.id}`}
                                disabled={state.routingBusy}
                                onClick={() => controller.startAddPolicyFallback(ag.id)}
                              >
                                + 兜底
                              </button>
                            ) : null}
                          </div>

                          {(policy.fallbacks || []).length === 0 ? (
                            <span className="tar-xs tar-muted">未设置全局兜底</span>
                          ) : (
                            (policy.fallbacks || []).map((fb, idx) => (
                              <div
                                key={`${ag.id}-fb-${idx}`}
                                className="tar-row-between tar-xs"
                                style={{ padding: '3px 6px', border: '1px solid var(--tar-border)', borderRadius: '4px' }}
                                data-testid={`policy-hop-${ag.id}-${idx}`}
                              >
                                <span className="tar-mono tar-truncate">
                                  {idx + 1}. {fb.agent} · {fb.model} ({fb.effort})
                                </span>
                                <button
                                  type="button"
                                  className="tar-btn is-icon is-ghost"
                                  title="删除全局兜底"
                                  data-testid={`remove-policy-hop-${ag.id}-${idx}`}
                                  disabled={state.routingBusy}
                                  onClick={() => void controller.removeAgentPolicyFallback(ag.id, idx)}
                                >
                                  ×
                                </button>
                              </div>
                            ))
                          )}

                          {state.addingPolicyHopAgent === ag.id ? (
                            <div className="tar-hop-row is-editing" data-testid={`add-policy-hop-form-${ag.id}`}>
                              {renderHopEditorFields(
                                state.policyHopDraft,
                                agents,
                                state.agentCatalog,
                                'current',
                                `policy-hop-draft-${ag.id}`,
                                (next) => controller.setState({ policyHopDraft: next }),
                              )}
                              <div className="tar-row" style={{ justifyContent: 'flex-end' }}>
                                <button
                                  type="button"
                                  className="tar-btn is-xs is-outline"
                                  onClick={() => controller.setState({ addingPolicyHopAgent: null })}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="tar-btn is-xs is-primary"
                                  data-testid={`confirm-add-policy-hop-${ag.id}`}
                                  disabled={state.routingBusy}
                                  onClick={() => void controller.addAgentPolicyFallback(ag.id)}
                                >
                                  保存
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>

                        <div className="tar-row-between" style={{ paddingTop: '2px' }}>
                          <span className="tar-xs tar-muted">冷却操作同步至态势页</span>
                          {agentCd ? (
                            <button
                              type="button"
                              className="tar-btn is-xs is-success-soft"
                              disabled={state.cooldownBusy}
                              onClick={() => void controller.clearCooldown({ key: agentCd.key })}
                            >
                              立即恢复 {ag.id}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="tar-btn is-xs is-danger-soft"
                              onClick={() => controller.openManualBreakForAgent(ag.id)}
                            >
                              手动熔断…
                            </button>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ) : (
          <span className="tar-xs tar-muted">
            已配置 {Object.keys(agentPolicies).length} 项 Agent 策略（点击展开或点顶部健康芯片直达）
          </span>
        )}
      </div>

      {/* 4. Collapsible Role Overrides */}
      <div className="tar-card tar-card-tight" data-testid="routing-role-overrides-card">
        <button
          type="button"
          className="tar-disclosure-btn is-plain"
          data-testid="toggle-role-overrides-btn"
          onClick={() => controller.setState({ roleOverridesOpen: !state.roleOverridesOpen })}
        >
          <strong className="tar-section-title">角色级覆写（{roleOverrides.length}）</strong>
          <span className="tar-muted">{state.roleOverridesOpen ? '▾' : '▸'}</span>
        </button>

        {state.roleOverridesOpen ? (
          <div className="tar-col" style={{ gap: '6px' }}>
            <div className="tar-grid-2">
              <div className="tar-field">
                <label className="tar-label">角色 Key</label>
                <input
                  type="text"
                  className="tar-input"
                  data-testid="role-override-key"
                  placeholder="builtin/implementer"
                  value={state.overrideDraft.memberKey}
                  onInput={(e: Event) =>
                    controller.setState({
                      overrideDraft: { ...state.overrideDraft, memberKey: (e.target as HTMLInputElement).value },
                    })
                  }
                />
              </div>
              <div className="tar-field">
                <label className="tar-label">轨道 Track</label>
                <select
                  className="tar-select"
                  data-testid="role-override-track"
                  value={state.overrideDraft.track}
                  onChange={(e: Event) =>
                    controller.setState({
                      overrideDraft: { ...state.overrideDraft, track: (e.target as HTMLSelectElement).value as TrackKey | '' },
                    })
                  }
                >
                  <option value="">（继承默认）</option>
                  <option value="deep">deep</option>
                  <option value="balanced">balanced</option>
                  <option value="execution">execution</option>
                </select>
              </div>
            </div>

            <div className="tar-grid-2">
              <div className="tar-field">
                <label className="tar-label">Agent（可选）</label>
                <input
                  type="text"
                  className="tar-input"
                  data-testid="role-override-agent"
                  placeholder="claude / codex / dsh"
                  value={state.overrideDraft.agent}
                  onInput={(e: Event) =>
                    controller.setState({
                      overrideDraft: { ...state.overrideDraft, agent: (e.target as HTMLInputElement).value },
                    })
                  }
                />
              </div>
              <div className="tar-field">
                <label className="tar-label">Model（可选）</label>
                <input
                  type="text"
                  className="tar-input"
                  data-testid="role-override-model"
                  placeholder="auto 或模型 ID"
                  value={state.overrideDraft.model}
                  onInput={(e: Event) =>
                    controller.setState({
                      overrideDraft: { ...state.overrideDraft, model: (e.target as HTMLInputElement).value },
                    })
                  }
                />
              </div>
            </div>

            <div className="tar-row">
              <button
                type="button"
                className="tar-btn is-xs is-primary"
                data-testid="role-override-save-btn"
                disabled={state.routingBusy}
                onClick={() => void controller.saveRoleOverride()}
              >
                保存角色覆写
              </button>
            </div>

            {roleOverrides.length > 0 ? (
              <div className="tar-list">
                {roleOverrides.map(([key, ov]) => (
                  <div key={key} className="tar-row-between" data-testid={`role-override-row-${key}`}>
                    <span className="tar-mono tar-xs tar-truncate">
                      {key} → {[ov.track, ov.agent, ov.model, ov.effort, ov.worktreeMode].filter(Boolean).join(' / ')}
                    </span>
                    <button
                      type="button"
                      className="tar-btn is-xs is-ghost"
                      onClick={() => void controller.removeRoleOverride(key)}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <span className="tar-xs tar-muted">
            合并优先级：主 → 角色备用 → 轨道备用 → 全局兜底（合成上限 4 跳）
          </span>
        )}
      </div>

      {/* 5. Collapsible Division Overrides */}
      <div className="tar-card tar-card-tight" data-testid="routing-divisions-card">
        <button
          type="button"
          className="tar-disclosure-btn is-plain"
          data-testid="toggle-divisions-btn"
          onClick={() => controller.setState({ divisionsOpen: !state.divisionsOpen })}
        >
          <strong className="tar-section-title">分工级轨道覆写（{divisionOverrides.length}）</strong>
          <span className="tar-muted">{state.divisionsOpen ? '▾' : '▸'}</span>
        </button>

        {state.divisionsOpen ? (
          <div className="tar-col" style={{ gap: '6px' }}>
            <div className="tar-row">
              <input
                type="text"
                className="tar-input"
                style={{ flex: '1 1 110px' }}
                data-testid="division-override-name"
                placeholder="分工名，如 engineering / testing"
                value={state.divisionDraftName}
                onInput={(e: Event) => controller.setState({ divisionDraftName: (e.target as HTMLInputElement).value })}
              />
              <select
                className="tar-select"
                style={{ width: '96px', flex: '0 0 auto' }}
                data-testid="division-override-track"
                value={state.divisionDraftTrack}
                onChange={(e: Event) =>
                  controller.setState({ divisionDraftTrack: (e.target as HTMLSelectElement).value as TrackKey })
                }
              >
                <option value="deep">deep</option>
                <option value="balanced">balanced</option>
                <option value="execution">execution</option>
              </select>
              <button
                type="button"
                className="tar-btn is-xs is-outline"
                data-testid="division-override-save"
                disabled={state.routingBusy}
                onClick={() => void controller.saveDivisionOverride()}
              >
                保存
              </button>
            </div>

            {divisionOverrides.length > 0 ? (
              <div className="tar-list">
                {divisionOverrides.map(([divName, track]) => (
                  <div key={divName} className="tar-row-between">
                    <span className="tar-mono tar-xs">
                      {divName} → <strong>{track}</strong>
                    </span>
                    <button
                      type="button"
                      className="tar-btn is-xs is-ghost"
                      onClick={() => void controller.removeDivisionOverride(divName)}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <span className="tar-muted tar-xs">未配置分工覆写，按角色属性自动映射轨道。</span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}
