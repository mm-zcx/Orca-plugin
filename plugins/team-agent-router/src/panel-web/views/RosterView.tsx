/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import { ConfirmDispatchDrawer } from '../components/ConfirmDispatchDrawer'
import {
  inferMemberLayer,
  isQuickDispatchAllowed,
  type TarPanelController,
  type TarPanelState,
} from '../state'

export interface RosterViewProps {
  state: TarPanelState
  controller: TarPanelController
}

const LAYER_FILTERS: Array<{ id: 'all' | 'L0' | 'L1' | 'L2' | 'L3'; label: string }> = [
  { id: 'all', label: '全部分层' },
  { id: 'L0', label: 'L0 内置' },
  { id: 'L1', label: 'L1 导入' },
  { id: 'L2', label: 'L2 全局覆写' },
  { id: 'L3', label: 'L3 工作区' },
]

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

  return (
    <div className="tar-section" data-testid="view-roster">
      {!quickAllowed && state.status ? (
        <div className="tar-banner is-degraded" role="status" data-testid="remote-degraded-banner">
          <span className="tar-banner-title">
            非本机工作区降级（Q4=B · {envCap?.hostKind || state.status.focusedWorkspace?.hostId || 'remote'}）
          </span>
          <span>
            面板 Quick Dispatch 与 Confirm Dispatch 在非本机工作区已硬禁。请在本机 Coordinator 对话中运行{' '}
            <code className="tar-mono">/team-router</code> 或调用 <code className="tar-mono">tar_plan_team</code>
            ，再配合 <code className="tar-mono">orca orchestration --on …</code> 执行受监管编排。
          </span>
          {envCap?.degradedCapabilities && envCap.degradedCapabilities.length > 0 ? (
            <span className="tar-small">
              受限能力：{envCap.degradedCapabilities.join(' · ')}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Search & Filters */}
      <div className="tar-card tar-card-compact">
        <div className="tar-row">
          <input
            type="text"
            className="tar-input"
            style={{ flex: '1 1 160px' }}
            data-testid="roster-search-input"
            placeholder="搜索角色（支持中文 / 拼音关键字 / 英文 slug）"
            value={state.rosterQuery}
            onInput={(e: Event) => controller.setState({ rosterQuery: (e.target as HTMLInputElement).value })}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Enter') void controller.searchRoster()
            }}
          />
          <button
            type="button"
            className="tar-btn is-sm is-primary"
            data-testid="roster-search-btn"
            disabled={state.rosterSearching}
            onClick={() => void controller.searchRoster()}
          >
            {state.rosterSearching ? '搜索中…' : '搜索'}
          </button>
          <button
            type="button"
            className="tar-btn is-sm is-outline"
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
          <div className="tar-row">
            <label className="tar-label">命名空间 / 分工</label>
            <select
              className="tar-select"
              style={{ flex: '1 1 140px' }}
              data-testid="roster-division-select"
              value={state.rosterDivisionFilter}
              onChange={(e: Event) => {
                const nextDiv = (e.target as HTMLSelectElement).value
                void controller.searchRoster(state.rosterQuery, nextDiv)
              }}
            >
              <option value="all">全部分工（共 {state.totalCatalogMembers} 角色）</option>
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
            <button type="button" className="tar-btn is-sm is-outline" onClick={() => void controller.searchRoster()}>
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
            return (
              <div
                key={member.key}
                className={`tar-list-item${isSelected ? ' is-selected' : ''}`}
                data-testid={`roster-item-${member.key}`}
                onClick={() => void controller.selectRole(member.key)}
              >
                <div className="tar-row-between">
                  <div className="tar-row" style={{ gap: '6px' }}>
                    <strong>{member.name}</strong>
                    <span className="tar-badge is-info">{layer}</span>
                    <span className="tar-badge">{member.division}</span>
                  </div>
                  <span className="tar-badge">
                    {member.recommendedTrack} · {member.recommendedAgent}
                  </span>
                </div>
                <span className="tar-muted tar-small">{member.description || member.key}</span>
                <div className="tar-row" style={{ gap: '5px' }}>
                  <span className="tar-mono tar-muted">{member.key}</span>
                  <span className="tar-badge">
                    {member.recommendedModel || 'auto'} / {member.recommendedEffort || 'auto'}
                  </span>
                  <span className="tar-badge">
                    {member.writeTools ? '写任务' : '只读顾问'} · {member.workspaceIsolation || member.worktreeMode}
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
      {selectedMember ? (
        <div className="tar-card" data-testid="roster-detail-card">
          <div className="tar-row-between">
            <div className="tar-col" style={{ gap: '2px' }}>
              <strong className="tar-section-title">
                {selectedMember.name}（<span className="tar-mono">{selectedMember.key}</span>）
              </strong>
              <span className="tar-muted tar-small">
                独立单会话入口 · 推荐：{selectedMember.recommendedTrack} → {selectedMember.recommendedAgent} /{' '}
                {selectedMember.recommendedModel || 'auto'} ({selectedMember.recommendedEffort || 'auto'})
              </span>
            </div>
            <button
              type="button"
              className="tar-btn is-sm is-outline"
              data-testid="roster-preview-btn"
              onClick={() => void controller.selectRole(selectedMember.key)}
            >
              预览提示词
            </button>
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
            <label className="tar-label">本机快速启动任务描述（独立非编排专业会话）</label>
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

          <div className="tar-row">
            <button
              type="button"
              className="tar-btn is-primary"
              data-testid="quick-dispatch-btn"
              disabled={!quickAllowed || state.quickDispatching}
              title={quickAllowed ? '使用推荐四元组直接在本机启动独立会话' : '非本机工作区禁用（Q4=B）'}
              onClick={() => void controller.runQuickDispatch(selectedMember)}
            >
              {state.quickDispatching ? '启动中…' : '1-Click Quick Dispatch'}
            </button>
            <button
              type="button"
              className="tar-btn is-outline"
              data-testid="confirm-dispatch-open-btn"
              disabled={!quickAllowed}
              title={quickAllowed ? '打开抽屉自定义提示词/Agent/Model/Effort/Surface/Isolation' : '非本机工作区禁用（Q4=B）'}
              onClick={() => controller.openConfirmDrawer(selectedMember)}
            >
              Confirm Dispatch…
            </button>
          </div>
        </div>
      ) : null}

      {/* L1 Prompt Sources Manager */}
      <div className="tar-card" data-testid="prompt-sources-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">L1 外部提示词源（{sources.length}）</strong>
          <button
            type="button"
            className="tar-btn is-sm is-outline"
            data-testid="source-import-toggle-btn"
            onClick={() => controller.setState({ sourceImportOpen: !state.sourceImportOpen })}
          >
            {state.sourceImportOpen ? '收起导入' : '+ 导入提示词源'}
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
                  <option value="link">link（实时软引用，不改源目录）</option>
                  <option value="snapshot">snapshot（快照复制到 dataDir）</option>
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
                className="tar-btn is-sm is-primary"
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
          <span className="tar-muted tar-small">当前仅启用 L0 内置角色；可导入外部提示词包作为 L1 层。</span>
        ) : (
          <div className="tar-list">
            {sources.map((src) => (
              <div key={src.id} className="tar-card tar-card-compact" data-testid={`prompt-source-${src.id}`}>
                <div className="tar-row-between">
                  <div className="tar-row" style={{ gap: '6px' }}>
                    <strong>{src.label || src.namespace || src.id}</strong>
                    <span className={`tar-badge ${src.enabled ? 'is-success' : 'is-warning'}`}>
                      {src.enabled ? '已启用' : '已停用'}
                    </span>
                    <span className="tar-badge">{src.mode}</span>
                  </div>
                  <div className="tar-row" style={{ gap: '4px' }}>
                    <button
                      type="button"
                      className="tar-btn is-sm is-outline"
                      data-testid={`source-toggle-${src.id}`}
                      disabled={state.sourceBusy}
                      onClick={() => void controller.togglePromptSource(src.id, !src.enabled)}
                    >
                      {src.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      className="tar-btn is-sm is-ghost"
                      data-testid={`source-remove-${src.id}`}
                      disabled={state.sourceBusy}
                      onClick={() => void controller.removePromptSource(src.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                {src.path ? <span className="tar-mono tar-muted">{src.path}</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDispatchDrawer
        draft={state.confirmDrawer}
        agentCatalog={state.agentCatalog}
        quickDispatchAllowed={quickAllowed}
        onUpdate={(patch) => controller.updateConfirmDrawer(patch)}
        onClose={() => controller.closeConfirmDrawer()}
        onSubmit={() => void controller.submitConfirmDispatch()}
      />
    </div>
  )
}
