/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type {
  MemberSummary,
  OrcaAgentCatalog,
  RouterConfigData,
  RouterStatusSnapshot,
  TrackKey,
  WorkspaceIsolation,
} from '../../protocol'
import {
  COOLDOWN_PRESETS,
  evaluateHopHealth,
  findAgentInfo,
  findModelInfo,
  getInlineSurfaceHint,
  getKnownAgents,
  resolveEffectiveRoutePreview,
} from '../failover-ui'
import type { ConfirmDispatchDraft } from '../state'

export interface ConfirmDispatchDrawerProps {
  draft: ConfirmDispatchDraft
  member: MemberSummary | null
  status: RouterStatusSnapshot | null
  config: RouterConfigData | null
  agentCatalog: OrcaAgentCatalog | null
  nowMs: number
  quickDispatchAllowed: boolean
  onUpdate: (patch: Partial<ConfirmDispatchDraft>) => void
  onPickHop: (hopIndex: number) => void
  onSubmitCooldown: () => void
  onClose: () => void
  onSubmit: () => void
}

export function ConfirmDispatchDrawer({
  draft,
  member,
  status,
  config,
  agentCatalog,
  nowMs,
  quickDispatchAllowed,
  onUpdate,
  onPickHop,
  onSubmitCooldown,
  onClose,
  onSubmit,
}: ConfirmDispatchDrawerProps): VNode | null {
  if (!draft.open) return null

  const agents = getKnownAgents(agentCatalog, config, status)
  const selectedAgent = findAgentInfo(agentCatalog, draft.agent)
  const models = selectedAgent?.models || []
  const selectedModel = findModelInfo(agentCatalog, draft.agent, draft.model)
  const regularEfforts = selectedModel?.efforts || []
  const chatEfforts = selectedModel?.chatEfforts || []

  const preview = member
    ? resolveEffectiveRoutePreview(status, config, agentCatalog, member, nowMs)
    : null
  const currentHealth = evaluateHopHealth(
    status,
    config,
    agentCatalog,
    { agent: draft.agent, model: draft.model, effort: draft.effort },
    nowMs,
  )
  const surfaceHint = getInlineSurfaceHint(
    { agent: draft.agent, model: draft.model, effort: draft.effort },
    draft.workspaceIsolation,
    agentCatalog,
  )
  const isCurrentCooled = currentHealth.status === 'cooled_agent' || currentHealth.status === 'cooled_model'
  const isCurrentFull = currentHealth.status === 'cap_full'

  const manualAgentInfo = findAgentInfo(agentCatalog, draft.manualCooldownAgent)
  const manualModels = manualAgentInfo?.models || []

  return (
    <div className="tar-drawer-backdrop" data-testid="confirm-dispatch-drawer" role="dialog" aria-modal="true">
      <div className="tar-drawer">
        <div className="tar-drawer-header">
          <div className="tar-col" style={{ gap: '1px', minWidth: 0, flex: '1 1 auto' }}>
            <strong className="tar-section-title tar-truncate">Confirm Dispatch · 选路确认</strong>
            <span className="tar-muted tar-xs tar-truncate">
              {draft.roleName}（<span className="tar-mono">{draft.roleKey}</span>）
            </span>
          </div>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="confirm-drawer-close"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="tar-drawer-body" data-testid="confirm-drawer-body">
          {!quickDispatchAllowed ? (
            <div className="tar-banner is-degraded" data-testid="confirm-drawer-remote-blocked">
              <span className="tar-banner-title">非本机工作区已硬禁（Q4=B）</span>
              <span className="tar-xs">请在本机 Coordinator 运行 /team-router 或 tar_plan_team 进行编排。</span>
            </div>
          ) : null}

          {/* Top 4-Hop Compiled Candidate Quick-Select Capsules */}
          {preview && preview.hops.length > 0 ? (
            <div className="tar-col" style={{ gap: '4px' }} data-testid="drawer-candidate-list">
              <div className="tar-row-between">
                <span className="tar-label">4 跳候选实时状态快选（点选填充参数）</span>
                <span className="tar-xs tar-muted">{preview.hops.length} 跳</span>
              </div>
              {preview.hops.map((hop) => {
                const isSelected = draft.selectedHopIndex === hop.hopIndex
                  && draft.agent === hop.agent
                  && draft.model === hop.model
                const isBlocked = hop.health.status !== 'eligible'
                const badgeTone = hop.health.status === 'eligible'
                  ? 'is-success'
                  : hop.health.status === 'cap_full'
                    ? 'is-warning'
                    : 'is-danger'
                return (
                  <button
                    key={`hop-${hop.hopIndex}`}
                    type="button"
                    className={`tar-candidate-btn${isSelected ? ' is-selected' : ''}${isBlocked ? ' is-blocked' : ''}`}
                    data-testid={`drawer-hop-${hop.hopIndex}`}
                    onClick={() => onPickHop(hop.hopIndex)}
                  >
                    <div className="tar-row-between" style={{ flexWrap: 'nowrap' }}>
                      <div className="tar-row-nowrap" style={{ minWidth: 0, flex: '1 1 auto' }}>
                        <span className={`tar-hop-rank${hop.hopIndex === 0 ? ' is-primary' : ''}`}>
                          {hop.hopIndex === 0 ? '主' : `备${hop.hopIndex}`}
                        </span>
                        <strong className="tar-mono tar-truncate">
                          {hop.agent} · {hop.model}
                        </strong>
                      </div>
                      <span className={`tar-badge ${badgeTone}`}>{hop.health.label}</span>
                    </div>
                    <div className="tar-row-between tar-xs tar-muted">
                      <span>
                        effort: {hop.effort} · 来源: {hop.sourceLayer}
                      </span>
                      {hop.hopIndex === preview.selected.hopIndex && !isBlocked ? (
                        <span style={{ color: 'var(--tar-success-text)', fontWeight: '600' }}>推荐</span>
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>
          ) : null}

          <div className="tar-field">
            <label className="tar-label">任务标题（可选）</label>
            <input
              type="text"
              className="tar-input"
              data-testid="confirm-task-title"
              placeholder="例如：审查路由配置与降级边界"
              value={draft.taskTitle}
              onInput={(e: Event) => onUpdate({ taskTitle: (e.target as HTMLInputElement).value })}
            />
          </div>

          <div className="tar-field">
            <label className="tar-label">提示词 / 任务描述</label>
            <textarea
              className="tar-textarea"
              data-testid="confirm-task-desc"
              placeholder="描述目标、相关文件与期望验收标准…"
              value={draft.taskDescription}
              onInput={(e: Event) => onUpdate({ taskDescription: (e.target as HTMLTextAreaElement).value })}
            />
          </div>

          <div className="tar-grid-2">
            <div className="tar-field">
              <label className="tar-label">轨道 Track</label>
              <select
                className="tar-select"
                data-testid="confirm-track"
                value={draft.track}
                onChange={(e: Event) => onUpdate({ track: (e.target as HTMLSelectElement).value as TrackKey })}
              >
                <option value="deep">deep（深度推理）</option>
                <option value="balanced">balanced（均衡）</option>
                <option value="execution">execution（高频执行）</option>
              </select>
            </div>

            <div className="tar-field">
              <label className="tar-label">Agent（自由覆盖）</label>
              <select
                className="tar-select"
                data-testid="confirm-agent"
                value={draft.agent}
                onChange={(e: Event) => {
                  const nextAgent = (e.target as HTMLSelectElement).value
                  const nextInfo = findAgentInfo(agentCatalog, nextAgent)
                  const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0]
                  onUpdate({
                    selectedHopIndex: null,
                    agent: nextAgent,
                    model: defModel?.id || 'auto',
                    effort: defModel?.effortsKnown === false ? 'auto' : (defModel?.defaultEffort || 'auto'),
                    surface: nextAgent === 'dsh' ? 'chat' : draft.surface,
                  })
                }}
              >
                {agents.length === 0 ? (
                  <option value={draft.agent}>{draft.agent}</option>
                ) : (
                  agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.id}){a.available ? '' : ` [不可用]`}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="tar-grid-2">
            <div className="tar-field">
              <label className="tar-label">Model</label>
              <select
                className="tar-select"
                data-testid="confirm-model"
                value={draft.model}
                onChange={(e: Event) =>
                  onUpdate({ selectedHopIndex: null, model: (e.target as HTMLSelectElement).value })
                }
              >
                <option value="auto">auto（默认）</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}{m.isDefault ? ' ★' : ''}
                  </option>
                ))}
                {draft.model && draft.model !== 'auto' && !models.some((m) => m.id === draft.model) ? (
                  <option value={draft.model}>{draft.model}</option>
                ) : null}
              </select>
            </div>

            <div className="tar-field">
              <label className="tar-label">Effort</label>
              <select
                className="tar-select"
                data-testid="confirm-effort"
                value={draft.effort}
                onChange={(e: Event) => {
                  const nextEffort = (e.target as HTMLSelectElement).value
                  const isChatOnly = chatEfforts.some((ce) => ce.value === nextEffort)
                  onUpdate({
                    effort: nextEffort,
                    ...(isChatOnly ? { surface: 'chat' } : {}),
                  })
                }}
              >
                <option value="auto">auto</option>
                {regularEfforts.map((ef) => (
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
                  && !regularEfforts.some((ef) => ef.value === draft.effort)
                  && !chatEfforts.some((ce) => ce.value === draft.effort) ? (
                    <option value={draft.effort}>{draft.effort}</option>
                  ) : null}
              </select>
            </div>
          </div>

          <div className="tar-grid-2">
            <div className="tar-field">
              <label className="tar-label">Surface</label>
              <select
                className="tar-select"
                data-testid="confirm-surface"
                value={draft.surface}
                onChange={(e: Event) =>
                  onUpdate({ surface: (e.target as HTMLSelectElement).value as 'auto' | 'chat' | 'terminal' })
                }
              >
                <option value="auto">auto（自动保真）</option>
                <option value="chat">chat（全保真）</option>
                <option value="terminal">terminal</option>
              </select>
            </div>

            <div className="tar-field">
              <label className="tar-label">工作区隔离 Isolation</label>
              <select
                className="tar-select"
                data-testid="confirm-isolation"
                value={draft.workspaceIsolation}
                onChange={(e: Event) =>
                  onUpdate({ workspaceIsolation: (e.target as HTMLSelectElement).value as WorkspaceIsolation })
                }
              >
                <option value="current">current（当前工作区）</option>
                <option value="new-child">new-child（独立子 Worktree）</option>
              </select>
            </div>
          </div>

          {isCurrentCooled ? (
            <label className="tar-check-row" data-testid="drawer-clear-cooldown-opt">
              <input
                type="checkbox"
                checked={draft.clearCooldownBeforeLaunch}
                onChange={(e: Event) =>
                  onUpdate({ clearCooldownBeforeLaunch: (e.target as HTMLInputElement).checked })
                }
              />
              <span>启动前自动解除当前候选冷却（{currentHealth.label}）</span>
            </label>
          ) : null}

          {isCurrentFull ? (
            <label className="tar-check-row" data-testid="drawer-force-cap-opt">
              <input
                type="checkbox"
                checked={draft.forceBypassConcurrency}
                onChange={(e: Event) =>
                  onUpdate({ forceBypassConcurrency: (e.target as HTMLInputElement).checked })
                }
              />
              <span>无视当前并发上限强行启动（{currentHealth.label}）</span>
            </label>
          ) : null}

          {surfaceHint ? (
            <div
              className={`tar-inline-note${surfaceHint.tone === 'warning' ? ' is-warning' : ''}`}
              data-testid="confirm-surface-hint"
            >
              {surfaceHint.text}
            </div>
          ) : null}

          <span className="tar-xs tar-muted">
            人工选路固定以 <code className="tar-mono">bypassAutoFailover: true</code> 提交，绝不静默改道。
          </span>

          {draft.error ? (
            <div className="tar-banner is-error" role="alert" data-testid="confirm-drawer-error">
              <span className="tar-banner-title">派发未完成</span>
              <span className="tar-xs">{draft.error}</span>
            </div>
          ) : null}

          {draft.fidelityAdjustments.length > 0 ? (
            <div className="tar-banner is-warning">
              <span className="tar-banner-title">保真调整记录</span>
              {draft.fidelityAdjustments.map((adj, idx) => (
                <span key={idx} className="tar-xs">
                  {adj.field}: {adj.requested} → {adj.effective}（{adj.actionHint || adj.reason}）
                </span>
              ))}
            </div>
          ) : null}

          {/* Bottom Collapsible Inline Cooldown Report Form */}
          <div className="tar-card tar-card-tight" data-testid="drawer-manual-cooldown">
            <button
              type="button"
              className="tar-disclosure-btn is-plain"
              data-testid="drawer-toggle-cooldown-btn"
              onClick={() => onUpdate({ manualCooldownOpen: !draft.manualCooldownOpen })}
            >
              <span className="tar-xs" style={{ fontWeight: '600', color: 'var(--tar-danger-text)' }}>
                主 Agent 异常？顺手上报冷却
              </span>
              <span className="tar-muted">{draft.manualCooldownOpen ? '▾' : '▸'}</span>
            </button>

            {draft.manualCooldownFeedback ? (
              <span className="tar-xs" style={{ color: 'var(--tar-success-text)' }} data-testid="drawer-cooldown-feedback">
                {draft.manualCooldownFeedback}
              </span>
            ) : null}

            {draft.manualCooldownOpen ? (
              <div className="tar-col" style={{ gap: '5px', paddingTop: '4px' }} data-testid="drawer-cooldown-form">
                <div className="tar-grid-2">
                  <div className="tar-field">
                    <label className="tar-label">故障 Agent</label>
                    <select
                      className="tar-select"
                      data-testid="drawer-cd-agent"
                      value={draft.manualCooldownAgent}
                      onChange={(e: Event) => {
                        const nextAgent = (e.target as HTMLSelectElement).value
                        const nextInfo = findAgentInfo(agentCatalog, nextAgent)
                        onUpdate({
                          manualCooldownAgent: nextAgent,
                          manualCooldownModel: nextInfo?.models?.[0]?.id || 'auto',
                        })
                      }}
                    >
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.id}
                        </option>
                      ))}
                      {!agents.some((a) => a.id === draft.manualCooldownAgent) ? (
                        <option value={draft.manualCooldownAgent}>{draft.manualCooldownAgent}</option>
                      ) : null}
                    </select>
                  </div>
                  <div className="tar-field">
                    <label className="tar-label">粒度</label>
                    <select
                      className="tar-select"
                      data-testid="drawer-cd-scope"
                      value={draft.manualCooldownScope}
                      onChange={(e: Event) =>
                        onUpdate({
                          manualCooldownScope: (e.target as HTMLSelectElement).value as 'agent' | 'model',
                        })
                      }
                    >
                      <option value="agent">整 Agent</option>
                      <option value="model">仅单模型</option>
                    </select>
                  </div>
                </div>

                {draft.manualCooldownScope === 'model' ? (
                  manualModels.length > 0 ? (
                    <select
                      className="tar-select"
                      data-testid="drawer-cd-model"
                      value={draft.manualCooldownModel}
                      onChange={(e: Event) =>
                        onUpdate({ manualCooldownModel: (e.target as HTMLSelectElement).value })
                      }
                    >
                      {manualModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      className="tar-input"
                      data-testid="drawer-cd-model"
                      placeholder="输入具体模型 ID"
                      value={draft.manualCooldownModel === 'auto' ? '' : draft.manualCooldownModel}
                      onInput={(e: Event) =>
                        onUpdate({ manualCooldownModel: (e.target as HTMLInputElement).value })
                      }
                    />
                  )
                ) : null}

                <div className="tar-row-between">
                  <div className="tar-cap-pills">
                    {COOLDOWN_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`tar-cap-pill${draft.manualCooldownPreset === p.id ? ' is-active' : ''}`}
                        data-testid={`drawer-cd-preset-${p.id}`}
                        onClick={() => onUpdate({ manualCooldownPreset: p.id })}
                      >
                        {p.shortLabel}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="tar-btn is-xs is-danger"
                    data-testid="drawer-submit-cooldown-btn"
                    disabled={draft.manualCooldownBusy}
                    onClick={onSubmitCooldown}
                  >
                    {draft.manualCooldownBusy ? '上报中…' : '上报冷却'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="tar-drawer-footer">
          <button type="button" className="tar-btn is-xs is-outline" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="tar-btn is-xs is-primary"
            data-testid="confirm-dispatch-submit"
            disabled={!quickDispatchAllowed || draft.submitting}
            onClick={onSubmit}
          >
            {draft.submitting ? '正在启动…' : `确认启动（${draft.agent}）`}
          </button>
        </div>
      </div>
    </div>
  )
}
