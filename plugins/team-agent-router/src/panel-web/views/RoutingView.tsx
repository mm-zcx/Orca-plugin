/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type { OrcaAgentInfo, TrackKey, WorkspaceIsolation } from '../../protocol'
import type { TarPanelController, TarPanelState } from '../state'

export interface RoutingViewProps {
  state: TarPanelState
  controller: TarPanelController
}

const TRACK_DESCRIPTIONS: Array<{ key: TrackKey; title: string; subtitle: string }> = [
  { key: 'deep', title: 'Deep 深度轨', subtitle: '架构设计、疑难诊断与高风险审查' },
  { key: 'balanced', title: 'Balanced 均衡轨', subtitle: '常规评审、规格拆解与中等复杂度任务' },
  { key: 'execution', title: 'Execution 执行轨', subtitle: '高频实现、测试补齐与并行写任务' },
]

function findAgentInfo(agents: OrcaAgentInfo[], agentId: string): OrcaAgentInfo | undefined {
  return agents.find((a) => a.id === agentId)
}

export function RoutingView({ state, controller }: RoutingViewProps): VNode {
  const agents = state.agentCatalog?.agents || []
  const tracks = state.routingTracksDraft || state.config?.routing?.tracks || null
  const divisionOverrides = Object.entries(state.config?.routing?.divisions || {})
  const roleOverrides = Object.entries(state.config?.routing?.agents || {})

  const hasDsh = agents.some((a) => a.id === 'dsh')
  const chatEffortAgents = agents.filter((a) => a.models.some((m) => (m.chatEfforts?.length || 0) > 0))
  const antigravityInfo = agents.find((a) => a.id === 'antigravity')

  return (
    <div className="tar-section" data-testid="view-routing">
      {/* Probe & Auto-Recommend Bar */}
      <div className="tar-card tar-card-compact">
        <div className="tar-row-between">
          <div className="tar-col" style={{ gap: '2px' }}>
            <strong className="tar-section-title">本机 Orca 模型目录探针</strong>
            <span className="tar-muted tar-small">
              来源：{state.agentCatalog?.source || '未探测'} · 发现 {agents.length} 个 Agent
              {state.agentCatalog?.probedAt
                ? ` · ${new Date(state.agentCatalog.probedAt).toLocaleTimeString()}`
                : ''}
            </span>
          </div>
          <div className="tar-row" style={{ gap: '6px' }}>
            <button
              type="button"
              className="tar-btn is-sm is-outline"
              data-testid="routing-probe-btn"
              disabled={state.routingBusy}
              onClick={() => void controller.probeAgents()}
            >
              {state.routingBusy ? '探测中…' : '实时探针'}
            </button>
            <button
              type="button"
              className="tar-btn is-sm is-primary"
              data-testid="routing-auto-recommend-btn"
              disabled={state.routingBusy}
              onClick={() => void controller.autoRecommendTracks()}
            >
              智能推荐三轨
            </button>
          </div>
        </div>

        {/* Agent availability & Q3=B Surface constraints */}
        <div className="tar-row" style={{ gap: '5px' }}>
          {agents.map((a) => (
            <span
              key={a.id}
              className={`tar-badge ${a.available ? 'is-success' : 'is-warning'}`}
              title={a.unavailableReason || `${a.models.length} models`}
            >
              {a.name} ({a.id}) {a.available ? `· ${a.models.length} 模型` : `· 不可用(${a.unavailableReason || 'off'})`}
            </span>
          ))}
        </div>

        <div className="tar-banner is-info" data-testid="routing-surface-constraints">
          <span className="tar-banner-title">Surface 保真约束（Q3=B）</span>
          <span className="tar-small">
            • <strong>chatEfforts</strong>（如 Claude <code className="tar-mono">ultracode</code>
            {chatEffortAgents.length > 0 ? `，已探测：${chatEffortAgents.map((a) => a.id).join(', ')}` : ''}
            ）：仅 Chat 面支持；受监管 <code className="tar-mono">worker-start</code> 自动降档至跨面最高档并写入{' '}
            <code className="tar-mono">fidelityAdjustments[]</code>，本机 Quick Dispatch 自动补{' '}
            <code className="tar-mono">--surface chat</code>。
          </span>
          <span className="tar-small">
            • <strong>dsh</strong>
            {hasDsh ? '（本机已探测）' : ''}：<code className="tar-mono">--model</code> /{' '}
            <code className="tar-mono">--effort</code> 仅 Chat 面生效；<code className="tar-mono">worker-start</code>{' '}
            主动剥离并提示，本机 Quick Dispatch 全保真启动。
          </span>
          {antigravityInfo ? (
            <span className="tar-small">
              • <strong>antigravity</strong>：若模型 <code className="tar-mono">effortsKnown=false</code> 将自动省略{' '}
              <code className="tar-mono">--effort</code>。
            </span>
          ) : null}
        </div>
      </div>

      {/* Three Tracks Editor */}
      {tracks ? (
        <div className="tar-card" data-testid="routing-tracks-card">
          <div className="tar-row-between">
            <strong className="tar-section-title">三轨默认路由（deep / balanced / execution）</strong>
            <button
              type="button"
              className="tar-btn is-sm is-primary"
              data-testid="routing-save-tracks-btn"
              disabled={state.routingBusy}
              onClick={() => void controller.saveTracks()}
            >
              保存三轨配置
            </button>
          </div>

          <div className="tar-col">
            {TRACK_DESCRIPTIONS.map(({ key, title, subtitle }) => {
              const cfg = tracks[key]
              const agentInfo = findAgentInfo(agents, cfg.agent)
              const models = agentInfo?.models || []
              const modelInfo = models.find((m) => m.id === cfg.model || m.resolvedModel === cfg.model)
              const efforts = modelInfo?.efforts || []
              const chatEfforts = modelInfo?.chatEfforts || []

              return (
                <div key={key} className="tar-card tar-card-compact" data-testid={`track-card-${key}`}>
                  <div className="tar-row-between">
                    <strong>{title}</strong>
                    <span className="tar-muted tar-small">{subtitle}</span>
                  </div>
                  <div className="tar-grid-2">
                    <div className="tar-field">
                      <label className="tar-label">Agent</label>
                      <select
                        className="tar-select"
                        data-testid={`track-${key}-agent`}
                        value={cfg.agent}
                        onChange={(e: Event) => {
                          const nextAgent = (e.target as HTMLSelectElement).value
                          const nextInfo = findAgentInfo(agents, nextAgent)
                          const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0]
                          controller.updateTrackDraft(key, {
                            agent: nextAgent,
                            model: defModel?.id || 'auto',
                            effort: defModel?.defaultEffort || 'auto',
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
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                        {cfg.model && cfg.model !== 'auto' && !models.some((m) => m.id === cfg.model) ? (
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
                        {cfg.effort
                          && cfg.effort !== 'auto'
                          && !efforts.some((ef) => ef.value === cfg.effort)
                          && !chatEfforts.some((ce) => ce.value === cfg.effort) ? (
                            <option value={cfg.effort}>{cfg.effort}</option>
                          ) : null}
                      </select>
                    </div>

                    <div className="tar-field">
                      <label className="tar-label">Workspace Isolation</label>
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

                  {cfg.agent === 'dsh' ? (
                    <span className="tar-muted tar-small">
                      注：dsh 仅 Chat 面生效 model/effort；worker-start 将自动剥离（Q3=B）。
                    </span>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="tar-state-box">暂无三轨路由配置数据。</div>
      )}

      {/* Division Overrides */}
      <div className="tar-card" data-testid="routing-divisions-card">
        <strong className="tar-section-title">分工级轨道覆写（{divisionOverrides.length}）</strong>
        <div className="tar-row">
          <input
            type="text"
            className="tar-input"
            style={{ flex: '1 1 120px' }}
            data-testid="division-override-name"
            placeholder="分工名，如 engineering / testing"
            value={state.divisionDraftName}
            onInput={(e: Event) => controller.setState({ divisionDraftName: (e.target as HTMLInputElement).value })}
          />
          <select
            className="tar-select"
            style={{ width: '110px' }}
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
            className="tar-btn is-sm is-outline"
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
                <span className="tar-mono">
                  {divName} → <strong>{track}</strong>
                </span>
                <button
                  type="button"
                  className="tar-btn is-sm is-ghost"
                  onClick={() => void controller.removeDivisionOverride(divName)}
                >
                  移除
                </button>
              </div>
            ))}
          </div>
        ) : (
          <span className="tar-muted tar-small">未配置分工覆写，按角色属性自动映射轨道。</span>
        )}
      </div>

      {/* Role-level Overrides */}
      <div className="tar-card" data-testid="routing-role-overrides-card">
        <strong className="tar-section-title">角色级覆写（{roleOverrides.length}）</strong>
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
            className="tar-btn is-sm is-primary"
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
                <span className="tar-mono tar-small">
                  {key} → {[ov.track, ov.agent, ov.model, ov.effort, ov.worktreeMode].filter(Boolean).join(' / ')}
                </span>
                <button
                  type="button"
                  className="tar-btn is-sm is-ghost"
                  onClick={() => void controller.removeRoleOverride(key)}
                >
                  移除
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
