/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import { ConfirmDispatchDrawer } from '../components/ConfirmDispatchDrawer'
import {
  formatDurationMs,
  getActiveCooldownEntries,
  resolveEffectiveRoutePreview,
} from '../failover-ui'
import {
  inferMemberLayer,
  isQuickDispatchAllowed,
  type DispatchFeedbackState,
  type TarPanelController,
  type TarPanelState,
} from '../state'

export interface RosterViewProps {
  state: TarPanelState
  controller: TarPanelController
}

const LAYER_FILTERS: Array<{ id: 'all' | 'L0' | 'L1' | 'L2' | 'L3'; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'L0', label: 'L0 内置' },
  { id: 'L1', label: 'L1 导入' },
  { id: 'L2', label: 'L2 覆写' },
  { id: 'L3', label: 'L3 工作区' },
]

function renderDispatchFeedback(
  fb: DispatchFeedbackState | null,
  state: TarPanelState,
  controller: TarPanelController,
): VNode | null {
  if (!fb) return null

  if (fb.kind === 'uncertain') {
    return (
      <div className="tar-banner is-danger" role="alert" data-testid="dispatch-uncertain-banner">
        <div className="tar-banner-head">
          <span className="tar-banner-title">派发结果未知（uncertain）— 已停止自动重派</span>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="dispatch-feedback-dismiss"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            关闭
          </button>
        </div>
        <span className="tar-xs">
          错误码：<code className="tar-mono">{fb.code}</code>（目标 {fb.agent}/{fb.model}）
        </span>
        <span className="tar-xs">{fb.error}</span>
        <div className="tar-row" style={{ gap: '4px' }}>
          <span className="tar-badge is-danger">禁止自动切备用</span>
          <span className="tar-badge is-danger">禁止写入冷却</span>
        </div>
        <div className="tar-row" style={{ gap: '5px', marginTop: '2px' }}>
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="uncertain-check-status-btn"
            onClick={() => controller.setView('status', 'concurrency')}
          >
            检查活跃会话
          </button>
          <button
            type="button"
            className="tar-btn is-xs is-primary"
            data-testid="uncertain-open-drawer-btn"
            onClick={() => controller.openConfirmDrawer(fb.member)}
          >
            手动确认后重试
          </button>
        </div>
      </div>
    )
  }

  if (fb.kind === 'failover') {
    const fd = fb.disclosure
    const isCooldownReason = fd.reasonCode === 'cooled_agent' || fd.reasonCode === 'cooled_model'
    const cooldownKeyToClear = fd.cooldownKey || (
      fd.reasonCode === 'cooled_agent'
        ? `agent:${fd.from.agent}`
        : fd.reasonCode === 'cooled_model' && fd.from.model && fd.from.model !== 'auto'
          ? `model:${fd.from.agent}:${fd.from.model}`
          : null
    )
    return (
      <div className="tar-banner is-warning" role="status" data-testid="dispatch-failover-banner">
        <div className="tar-banner-head">
          <span className="tar-banner-title">
            已从 {fd.from.agent} 切至 {fd.to.agent}（{fd.reasonSummary}）
          </span>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="dispatch-feedback-dismiss"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            关闭
          </button>
        </div>
        <div className="tar-row" style={{ gap: '4px' }}>
          <span className="tar-badge is-warning">阶段：{fd.stage === 'prelaunch' ? 'pre-launch 失败' : '预检切换'}</span>
          <span className="tar-badge is-info">
            备{fd.to.hopIndex} · {fd.to.model} · {fd.to.effort}
          </span>
        </div>
        {fb.focusHint ? <span className="tar-xs">{fb.focusHint}</span> : null}
        {fb.fidelityAdjustments.length > 0 ? (
          <span className="tar-xs">
            Surface 保真：{fb.fidelityAdjustments.map((a) => a.actionHint || `${a.field}:${a.requested}→${a.effective}`).join('；')}
          </span>
        ) : null}
        <div className="tar-row" style={{ gap: '5px' }}>
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="failover-goto-status-btn"
            onClick={() => controller.setView('status', isCooldownReason ? 'cooldowns' : 'concurrency')}
          >
            查看态势
          </button>
          {cooldownKeyToClear ? (
            <button
              type="button"
              className="tar-btn is-xs is-success-soft"
              data-testid="failover-clear-cooldown-btn"
              disabled={state.cooldownBusy}
              onClick={() => void controller.clearCooldown({ key: cooldownKeyToClear })}
            >
              解除冷却
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  if (fb.kind === 'all_full') {
    const isSerialPolicy = fb.routingDecision === 'serialized_policy'
    return (
      <div className="tar-banner is-warning" role="status" data-testid="dispatch-all-full-banner">
        <div className="tar-banner-head">
          <span className="tar-banner-title">
            {isSerialPolicy ? '主路由满载（保守串行）' : '全部候选并发已满'}
          </span>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="dispatch-feedback-dismiss"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            关闭
          </button>
        </div>
        <span className="tar-xs">{fb.error}</span>
        {fb.skipReasons.length > 0 ? (
          <span className="tar-xs">
            明细：{fb.skipReasons.map((s) => `${s.agent}(${s.model}): ${s.detail || s.reason}`).join('；')}
          </span>
        ) : null}
        <div className="tar-row" style={{ gap: '5px' }}>
          <button
            type="button"
            className="tar-btn is-xs is-primary"
            data-testid="all-full-wait-btn"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            等待空闲（推荐）
          </button>
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="all-full-force-btn"
            disabled={state.quickDispatching}
            onClick={() => void controller.forceQuickDispatchFromFeedback()}
          >
            强行派发（无视上限）
          </button>
        </div>
      </div>
    )
  }

  if (fb.kind === 'all_cooled') {
    const remMs = fb.earliestExpiresAt !== null
      ? Math.max(0, fb.earliestExpiresAt - state.nowMs)
      : fb.remainingMs
    const cooledCandidates = fb.candidatesStatus
      .filter((c) => c.cooldownKey)
      .slice()
      .sort((a, b) => (a.cooldownExpiresAt ?? Infinity) - (b.cooldownExpiresAt ?? Infinity))
    const earliestCandidate = cooledCandidates[0] || null
    const fallbackActiveCooldown = getActiveCooldownEntries(state.status, state.nowMs)[0] || null
    const recoverKey = earliestCandidate?.cooldownKey || fallbackActiveCooldown?.key || null
    const recoverLabel = earliestCandidate?.agent || fallbackActiveCooldown?.agent || ''

    return (
      <div className="tar-banner is-danger" role="alert" data-testid="dispatch-all-cooled-banner">
        <div className="tar-banner-head">
          <span className="tar-banner-title">全部候选冷却中 — 严禁自动盲派</span>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="dispatch-feedback-dismiss"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            关闭
          </button>
        </div>
        <span className="tar-xs">
          最早解锁倒计时：
          <strong
            className="tar-countdown"
            data-testid="all-cooled-countdown"
            data-countdown-expires={fb.earliestExpiresAt !== null ? String(fb.earliestExpiresAt) : ''}
          >
            {formatDurationMs(remMs)}
          </strong>
          {recoverLabel ? `（${recoverLabel}）` : ''}
        </span>
        {fb.skipReasons.length > 0 ? (
          <span className="tar-xs">
            跳过明细：{fb.skipReasons.map((s) => `${s.agent}(${s.model}): ${s.detail || s.reason}`).join('；')}
          </span>
        ) : (
          <span className="tar-xs">{fb.error}</span>
        )}
        <div className="tar-row" style={{ gap: '5px' }}>
          {recoverKey ? (
            <button
              type="button"
              className="tar-btn is-xs is-success-soft"
              data-testid="all-cooled-recover-btn"
              disabled={state.cooldownBusy}
              onClick={() => void controller.clearCooldown({ key: recoverKey })}
            >
              恢复冷却{recoverLabel ? ` (${recoverLabel})` : ''}
            </button>
          ) : (
            <button
              type="button"
              className="tar-btn is-xs is-success-soft"
              data-testid="all-cooled-recover-btn"
              onClick={() => controller.setView('status', 'cooldowns')}
            >
              前往恢复冷却
            </button>
          )}
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="all-cooled-open-drawer-btn"
            onClick={() => controller.openConfirmDrawer(fb.member)}
          >
            打开抽屉手动选路
          </button>
        </div>
      </div>
    )
  }

  if (fb.kind === 'unavailable') {
    return (
      <div className="tar-banner is-danger" role="alert" data-testid="dispatch-unavailable-banner">
        <div className="tar-banner-head">
          <span className="tar-banner-title">全部候选 Agent 不可用</span>
          <button
            type="button"
            className="tar-btn is-xs is-ghost"
            data-testid="dispatch-feedback-dismiss"
            onClick={() => controller.dismissDispatchFeedback()}
          >
            关闭
          </button>
        </div>
        <span className="tar-xs">{fb.error}</span>
      </div>
    )
  }

  return (
    <div className="tar-banner is-success" role="status" data-testid="dispatch-success-banner">
      <div className="tar-banner-head">
        <span className="tar-banner-title">
          已启动独立会话：{fb.agent} · {fb.model}
        </span>
        <button
          type="button"
          className="tar-btn is-xs is-ghost"
          data-testid="dispatch-feedback-dismiss"
          onClick={() => controller.dismissDispatchFeedback()}
        >
          关闭
        </button>
      </div>
      <span className="tar-xs">
        角色：{fb.roleName}
        {fb.forced ? '（用户确认无视并发上限强行派发）' : '（主路由健康命中）'}
        {fb.focusHint ? ` · ${fb.focusHint}` : ''}
      </span>
    </div>
  )
}

export function RosterView({ state, controller }: RosterViewProps): VNode {
  const quickAllowed = isQuickDispatchAllowed(state.status)
  const envCap = state.status?.environmentCapability
  const sources = state.config?.prompts?.sources || []

  const filteredMembers = state.members.filter((m) => {
    if (state.rosterLayerFilter !== 'all' && inferMemberLayer(m) !== state.rosterLayerFilter) {
      return false
    }
    return true
  })

  const selectedMember = filteredMembers.find((m) => m.key === state.selectedRoleKey)
    || state.members.find((m) => m.key === state.selectedRoleKey)
    || filteredMembers[0]
    || null

  const selectedPreview = selectedMember
    ? resolveEffectiveRoutePreview(state.status, state.config, state.agentCatalog, selectedMember, state.nowMs)
    : null
  const drawerMember = state.confirmDrawer.open
    ? (state.members.find((m) => m.key === state.confirmDrawer.roleKey) || selectedMember)
    : null

  return (
    <div className="tar-section" data-testid="view-roster">
      {!quickAllowed && state.status ? (
        <div className="tar-banner is-degraded" role="status" data-testid="remote-degraded-banner">
          <span className="tar-banner-title">
            非本机工作区降级（Q4=B · {envCap?.hostKind || state.status.focusedWorkspace?.hostId || 'remote'}）
          </span>
          <span className="tar-xs">
            面板 Quick Dispatch 与 Confirm Dispatch 在非本机工作区已硬禁。请在本机 Coordinator 运行{' '}
            <code className="tar-mono">/team-router</code> 或 <code className="tar-mono">tar_plan_team</code>
            ，再配合 <code className="tar-mono">orca orchestration --on …</code> 执行编排。
          </span>
          {envCap?.degradedCapabilities && envCap.degradedCapabilities.length > 0 ? (
            <span className="tar-xs">
              受限能力：{envCap.degradedCapabilities.join(' · ')}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Dispatch Honest Feedback Banner (Failover / All-Full / All-Cooled / Uncertain / Success) */}
      {renderDispatchFeedback(state.dispatchFeedback, state, controller)}

      {/* Search & Filters */}
      <div className="tar-card tar-card-tight">
        <div className="tar-row" style={{ gap: '4px' }}>
          <input
            type="text"
            className="tar-input"
            style={{ flex: '1 1 110px' }}
            data-testid="roster-search-input"
            placeholder="搜索角色（中文/拼音/slug）"
            value={state.rosterQuery}
            onInput={(e: Event) => controller.setState({ rosterQuery: (e.target as HTMLInputElement).value })}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Enter') void controller.searchRoster()
            }}
          />
          <button
            type="button"
            className="tar-btn is-xs is-primary"
            data-testid="roster-search-btn"
            disabled={state.rosterSearching}
            onClick={() => void controller.searchRoster()}
          >
            {state.rosterSearching ? '搜索…' : '搜索'}
          </button>
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="roster-reload-btn"
            disabled={state.sourceBusy}
            onClick={() => void controller.reloadRoster()}
          >
            重载
          </button>
        </div>

        <div className="tar-pills" role="group" aria-label="按层级筛选">
          {LAYER_FILTERS.map((lf) => (
            <button
              key={lf.id}
              type="button"
              className={`tar-pill${state.rosterLayerFilter === lf.id ? ' is-active' : ''}`}
              data-testid={`roster-layer-${lf.id}`}
              onClick={() => controller.setState({ rosterLayerFilter: lf.id })}
            >
              {lf.label}
            </button>
          ))}
        </div>

        {state.divisions.length > 0 ? (
          <div className="tar-row" style={{ gap: '5px' }}>
            <label className="tar-label" style={{ flexShrink: 0 }}>分工</label>
            <select
              className="tar-select"
              style={{ flex: '1 1 120px' }}
              data-testid="roster-division-select"
              value={state.rosterDivisionFilter}
              onChange={(e: Event) => {
                const nextDiv = (e.target as HTMLSelectElement).value
                void controller.searchRoster(state.rosterQuery, nextDiv)
              }}
            >
              <option value="all">全部分工（{state.totalCatalogMembers} 角色）</option>
              {state.divisions.map((div) => (
                <option key={div.name} value={div.name}>
                  {div.label} ({div.name}) · {div.count}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {state.rosterError ? (
        <div className="tar-state-box is-error" role="alert" data-testid="roster-error-state">
          <strong>角色检索失败</strong>
          <span>{state.rosterError}</span>
          <div>
            <button type="button" className="tar-btn is-xs is-outline" onClick={() => void controller.searchRoster()}>
              重试检索
            </button>
          </div>
        </div>
      ) : filteredMembers.length === 0 ? (
        <div className="tar-state-box" data-testid="roster-empty-state">
          <span>未找到匹配的角色，请尝试调整搜索词或分层筛选。</span>
        </div>
      ) : (
        <div className="tar-list" data-testid="roster-list">
          {filteredMembers.map((member) => {
            const layer = inferMemberLayer(member)
            const isSelected = selectedMember?.key === member.key
            const preview = resolveEffectiveRoutePreview(
              state.status,
              state.config,
              state.agentCatalog,
              member,
              state.nowMs,
            )
            const badgeTone = preview.decision === 'primary'
              ? 'is-success'
              : (preview.decision === 'degraded_all_cooled' || preview.decision === 'unavailable_all')
                ? 'is-danger'
                : 'is-warning'
            const routeShort = preview.decision === 'primary'
              ? preview.selected.agent
              : preview.decision === 'degraded_all_cooled'
                ? '全冷却'
                : preview.decision === 'unavailable_all'
                  ? '不可用'
                  : `→ ${preview.selected.agent}`

            return (
              <div
                key={member.key}
                className={`tar-list-item${isSelected ? ' is-selected' : ''}`}
                data-testid={`roster-item-${member.key}`}
                onClick={() => void controller.selectRole(member.key)}
              >
                <div className="tar-row-between">
                  <div className="tar-row" style={{ gap: '4px', minWidth: 0 }}>
                    <strong className="tar-truncate">{member.name}</strong>
                    <span className="tar-badge is-info">{layer}</span>
                  </div>
                  <span className={`tar-badge ${badgeTone}`}>
                    {preview.trackKey} · {routeShort}
                  </span>
                </div>
                <span className="tar-muted tar-xs">{member.description || member.key}</span>
                <div className="tar-row" style={{ gap: '4px' }}>
                  <span className="tar-mono tar-xs tar-muted tar-truncate">{member.key}</span>
                  <span className="tar-badge">
                    {member.writeTools ? '写任务' : '只读'} · {member.workspaceIsolation || member.worktreeMode}
                  </span>
                  {member.availabilityWarning ? (
                    <span className="tar-badge is-warning">{member.availabilityWarning}</span>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Selected Role Preview & Quick / Confirm Dispatch */}
      {selectedMember && selectedPreview ? (
        <div className="tar-card tar-card-tight" data-testid="roster-detail-card">
          <div className="tar-row-between">
            <div className="tar-col" style={{ gap: '1px', minWidth: 0, flex: '1 1 auto' }}>
              <strong className="tar-section-title tar-truncate">
                {selectedMember.name} · 本机独立派发
              </strong>
              <span className="tar-mono tar-xs tar-muted tar-truncate">{selectedMember.key}</span>
            </div>
            <div className="tar-row" style={{ gap: '4px' }}>
              <span className="tar-badge">{selectedPreview.hops.length} 候选跳</span>
              <button
                type="button"
                className="tar-btn is-xs is-outline"
                data-testid="roster-preview-btn"
                onClick={() => void controller.selectRole(selectedMember.key)}
              >
                提示词
              </button>
            </div>
          </div>

          {/* Effective Route Live Preview */}
          <div
            className={`tar-inline-note${
              selectedPreview.decision === 'degraded_all_cooled' || selectedPreview.decision === 'unavailable_all'
                ? ' is-danger'
                : selectedPreview.decision !== 'primary'
                  ? ' is-warning'
                  : ''
            }`}
            data-testid="roster-route-preview"
          >
            {selectedPreview.decision === 'primary'
              ? `主路由就绪：${selectedPreview.hops[0].agent} · ${selectedPreview.hops[0].model} (${selectedPreview.hops[0].effort})`
              : (selectedPreview.decision === 'spilled_over' || selectedPreview.decision === 'failover_prelaunch')
                ? `主路由 ${selectedPreview.hops[0].agent}（${selectedPreview.hops[0].health.label}）→ 将自动切至 备${selectedPreview.selected.hopIndex} ${selectedPreview.selected.agent} · ${selectedPreview.selected.model}`
                : selectedPreview.decision === 'serialized_all_full'
                  ? '全部候选并发已满，派发将提示「等待空闲」或「强行派发」'
                  : selectedPreview.decision === 'degraded_all_cooled'
                    ? '全部候选冷却中（严禁自动盲派），请恢复冷却或打开抽屉选路'
                    : selectedPreview.decision === 'serialized_policy'
                      ? `主路由 ${selectedPreview.hops[0].agent} 满载且策略为保守串行`
                      : '全部候选当前不可用，请检查本机 Agent 安装与登录状态'}
          </div>

          {state.personaLoading ? (
            <div className="tar-state-box" data-testid="persona-loading">
              <span>正在读取角色提示词…</span>
            </div>
          ) : state.personaError ? (
            <div className="tar-banner is-error" data-testid="persona-error">
              <span>读取角色提示词失败：{state.personaError}</span>
            </div>
          ) : state.personaMarkdown ? (
            <pre className="tar-code-block" data-testid="persona-preview">
              {state.personaMarkdown}
            </pre>
          ) : null}

          <div className="tar-field">
            <label className="tar-label">任务描述（本机独立专业会话）</label>
            <textarea
              className="tar-textarea"
              data-testid="quick-dispatch-input"
              placeholder={
                quickAllowed
                  ? `给「${selectedMember.name}」的简要任务描述…`
                  : '非本机工作区已禁用直接派发（Q4=B）'
              }
              disabled={!quickAllowed}
              value={state.quickTaskInput}
              onInput={(e: Event) => controller.setState({ quickTaskInput: (e.target as HTMLTextAreaElement).value })}
            />
          </div>

          <div className="tar-row" style={{ gap: '6px' }}>
            <button
              type="button"
              className="tar-btn is-primary"
              style={{ flex: '1 1 110px' }}
              data-testid="quick-dispatch-btn"
              disabled={!quickAllowed || state.quickDispatching}
              title={quickAllowed ? '按主备链在本机启动独立会话' : '非本机工作区禁用（Q4=B）'}
              onClick={() => void controller.runQuickDispatch(selectedMember)}
            >
              {state.quickDispatching ? '启动中…' : 'Quick Dispatch'}
            </button>
            <button
              type="button"
              className="tar-btn is-outline"
              style={{ flex: '1 1 110px' }}
              data-testid="confirm-dispatch-open-btn"
              disabled={!quickAllowed}
              title={quickAllowed ? '打开抽屉选择 4 跳候选或自定义参数（bypassAutoFailover: true）' : '非本机工作区禁用（Q4=B）'}
              onClick={() => controller.openConfirmDrawer(selectedMember)}
            >
              Confirm Dispatch…
            </button>
          </div>
        </div>
      ) : null}

      {/* L1 Prompt Sources Manager */}
      <div className="tar-card tar-card-tight" data-testid="prompt-sources-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">L1 外部提示词源（{sources.length}）</strong>
          <button
            type="button"
            className="tar-btn is-xs is-outline"
            data-testid="source-import-toggle-btn"
            onClick={() => controller.setState({ sourceImportOpen: !state.sourceImportOpen })}
          >
            {state.sourceImportOpen ? '收起' : '+ 导入源'}
          </button>
        </div>

        {state.sourceImportOpen ? (
          <div className="tar-col" data-testid="source-import-form">
            <div className="tar-field">
              <label className="tar-label">本地目录或 Markdown 路径</label>
              <input
                type="text"
                className="tar-input"
                data-testid="source-import-path"
                placeholder="/path/to/prompts-pack"
                value={state.sourceImportPath}
                onInput={(e: Event) => controller.setState({ sourceImportPath: (e.target as HTMLInputElement).value })}
              />
            </div>
            <div className="tar-grid-2">
              <div className="tar-field">
                <label className="tar-label">导入模式</label>
                <select
                  className="tar-select"
                  data-testid="source-import-mode"
                  value={state.sourceImportMode}
                  onChange={(e: Event) =>
                    controller.setState({ sourceImportMode: (e.target as HTMLSelectElement).value as 'link' | 'snapshot' })
                  }
                >
                  <option value="link">link（软引用）</option>
                  <option value="snapshot">snapshot（快照复制）</option>
                </select>
              </div>
              <div className="tar-field">
                <label className="tar-label">命名空间（可选）</label>
                <input
                  type="text"
                  className="tar-input"
                  data-testid="source-import-namespace"
                  placeholder="team-custom"
                  value={state.sourceImportNamespace}
                  onInput={(e: Event) => controller.setState({ sourceImportNamespace: (e.target as HTMLInputElement).value })}
                />
              </div>
            </div>
            <div className="tar-row">
              <button
                type="button"
                className="tar-btn is-xs is-primary"
                data-testid="source-import-submit"
                disabled={state.sourceBusy}
                onClick={() => void controller.importPromptSource()}
              >
                {state.sourceBusy ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        ) : null}

        {sources.length === 0 ? (
          <span className="tar-muted tar-xs">当前仅启用 L0 内置角色；可导入外部提示词包作为 L1 层。</span>
        ) : (
          <div className="tar-list">
            {sources.map((src) => (
              <div key={src.id} className="tar-track-primary" data-testid={`prompt-source-${src.id}`}>
                <div className="tar-row-between">
                  <div className="tar-row" style={{ gap: '4px', minWidth: 0 }}>
                    <strong className="tar-truncate">{src.label || src.namespace || src.id}</strong>
                    <span className={`tar-badge ${src.enabled ? 'is-success' : 'is-warning'}`}>
                      {src.enabled ? '启用' : '停用'}
                    </span>
                    <span className="tar-badge">{src.mode}</span>
                  </div>
                  <div className="tar-row" style={{ gap: '3px' }}>
                    <button
                      type="button"
                      className="tar-btn is-xs is-outline"
                      data-testid={`source-toggle-${src.id}`}
                      disabled={state.sourceBusy}
                      onClick={() => void controller.togglePromptSource(src.id, !src.enabled)}
                    >
                      {src.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      className="tar-btn is-xs is-ghost"
                      data-testid={`source-remove-${src.id}`}
                      disabled={state.sourceBusy}
                      onClick={() => void controller.removePromptSource(src.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                {src.path ? <span className="tar-mono tar-xs tar-muted tar-truncate">{src.path}</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDispatchDrawer
        draft={state.confirmDrawer}
        member={drawerMember}
        status={state.status}
        config={state.config}
        agentCatalog={state.agentCatalog}
        nowMs={state.nowMs}
        quickDispatchAllowed={quickAllowed}
        onUpdate={(patch) => controller.updateConfirmDrawer(patch)}
        onPickHop={(hopIndex) => controller.pickConfirmDrawerHop(hopIndex)}
        onSubmitCooldown={() => void controller.submitDrawerCooldown()}
        onClose={() => controller.closeConfirmDrawer()}
        onSubmit={() => void controller.submitConfirmDispatch()}
      />
    </div>
  )
}
