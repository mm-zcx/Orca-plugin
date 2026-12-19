/** @jsx h */
/** @jsxFrag Fragment */
import { h, Fragment, type VNode } from '../ui-runtime'
import type { OrcaAgentCatalog, TrackKey, WorkspaceIsolation } from '../../protocol'
import type { ConfirmDispatchDraft } from '../state'

export interface ConfirmDispatchDrawerProps {
  draft: ConfirmDispatchDraft
  agentCatalog: OrcaAgentCatalog | null
  quickDispatchAllowed: boolean
  onUpdate: (patch: Partial<ConfirmDispatchDraft>) => void
  onClose: () => void
  onSubmit: () => void
}

export function ConfirmDispatchDrawer({
  draft,
  agentCatalog,
  quickDispatchAllowed,
  onUpdate,
  onClose,
  onSubmit,
}: ConfirmDispatchDrawerProps): VNode | null {
  if (!draft.open) return null

  const agents = agentCatalog?.agents || []
  const selectedAgent = agents.find((a) => a.id === draft.agent)
  const models = selectedAgent?.models || []
  const selectedModel = models.find((m) => m.id === draft.model || m.resolvedModel === draft.model)
  const regularEfforts = selectedModel?.efforts || []
  const chatEfforts = selectedModel?.chatEfforts || []
  const isDsh = draft.agent === 'dsh'
  const selectedIsChatEffort = chatEfforts.some((e) => e.value === draft.effort)

  return (
    <div className="tar-drawer-backdrop" data-testid="confirm-dispatch-drawer" role="dialog" aria-modal="true">
      <div className="tar-drawer">
        <div className="tar-drawer-header">
          <div className="tar-col" style={{ gap: '2px' }}>
            <strong className="tar-section-title">Confirm Dispatch · 独立专业会话</strong>
            <span className="tar-muted tar-small">
              角色：{draft.roleName}（<span className="tar-mono">{draft.roleKey}</span>）
            </span>
          </div>
          <button
            type="button"
            className="tar-btn is-sm is-ghost"
            data-testid="confirm-drawer-close"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="tar-drawer-body">
          <div className="tar-banner is-info">
            <span className="tar-banner-title">非编排独立会话提示</span>
            <span>
              本机 Confirm Dispatch 通过本机 Orca CLI 直接拉起并聚焦独立会话（不会冒充 Coordinator 发起受监管 Orchestration Run）。
            </span>
          </div>

          {!quickDispatchAllowed ? (
            <div className="tar-banner is-degraded" data-testid="confirm-drawer-remote-blocked">
              <span className="tar-banner-title">非本机工作区已硬禁（Q4=B）</span>
              <span>请在本机 Coordinator 对话中运行 /team-router 或 tar_plan_team 进行编排。</span>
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
              <label className="tar-label">Agent</label>
              <select
                className="tar-select"
                data-testid="confirm-agent"
                value={draft.agent}
                onChange={(e: Event) => {
                  const nextAgent = (e.target as HTMLSelectElement).value
                  const nextInfo = agents.find((a) => a.id === nextAgent)
                  const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0]
                  onUpdate({
                    agent: nextAgent,
                    model: defModel?.id || 'auto',
                    effort: defModel?.defaultEffort || 'auto',
                    surface: nextAgent === 'dsh' ? 'chat' : draft.surface,
                  })
                }}
              >
                {agents.length === 0 ? (
                  <option value={draft.agent}>{draft.agent}</option>
                ) : (
                  agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.id}){a.available ? '' : ` [不可用: ${a.unavailableReason || 'unavailable'}]`}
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
                onChange={(e: Event) => onUpdate({ model: (e.target as HTMLSelectElement).value })}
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
                <option value="auto">auto（按保真规则自动）</option>
                <option value="chat">chat（全保真 Chat 面）</option>
                <option value="terminal">terminal（终端面）</option>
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

          {isDsh || selectedIsChatEffort ? (
            <div className="tar-banner is-info" data-testid="confirm-surface-hint">
              <span>
                {isDsh
                  ? '提示：dsh 仅在 Chat 面支持 --model / --effort，本机派发将自动补齐 --surface chat 保真执行。'
                  : '提示：所选 Effort 属于 chatEfforts（仅 Chat 面有效），本机派发将自动补齐 --surface chat。'}
              </span>
            </div>
          ) : null}

          {draft.error ? (
            <div className="tar-banner is-error" role="alert" data-testid="confirm-drawer-error">
              <span className="tar-banner-title">派发未完成</span>
              <span>{draft.error}</span>
            </div>
          ) : null}

          {draft.fidelityAdjustments.length > 0 ? (
            <div className="tar-banner is-warning">
              <span className="tar-banner-title">保真调整记录</span>
              {draft.fidelityAdjustments.map((adj, idx) => (
                <span key={idx} className="tar-small">
                  {adj.field}: {adj.requested} → {adj.effective}（{adj.actionHint || adj.reason}）
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="tar-drawer-footer">
          <button type="button" className="tar-btn is-outline" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="tar-btn is-primary is-lg"
            data-testid="confirm-dispatch-submit"
            disabled={!quickDispatchAllowed || draft.submitting}
            onClick={onSubmit}
          >
            {draft.submitting ? '正在启动…' : '确认启动会话'}
          </button>
        </div>
      </div>
    </div>
  )
}
