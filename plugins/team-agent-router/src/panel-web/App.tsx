/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from './ui-runtime'
import type { TarViewId } from './bridge'
import {
  isLocalWorkspace,
  type TarPanelController,
  type TarPanelState,
} from './state'
import { RosterView } from './views/RosterView'
import { RoutingView } from './views/RoutingView'
import { SkillOptView } from './views/SkillOptView'
import { SkillsView } from './views/SkillsView'
import { StatusView } from './views/StatusView'

export interface TarPanelAppProps {
  state: TarPanelState
  controller: TarPanelController
}

export function TarPanelApp({ state, controller }: TarPanelAppProps): VNode {
  const status = state.status
  const focusedWs = status?.focusedWorkspace
  const isLocal = isLocalWorkspace(status)
  const regressions = status?.skilloptSummary?.regressionAlerts?.length
    ?? state.attentionSnapshot?.regressionCount
    ?? 0
  const staged = status?.skilloptSummary?.stagedCount
    ?? state.attentionSnapshot?.stagedProposalCount
    ?? 0
  const skillIssues = Number(state.skillProjection?.issueCount ?? status?.skillProjection?.issueCount ?? 0)
  const activeWorkers = (status?.liveAgents || []).filter(
    (a) => a.state === 'working' || a.state === 'blocked',
  ).length + (status?.orchestration?.workerCount ?? 0)

  const tabs: Array<{
    id: TarViewId
    label: string
    badge?: number | string
    badgeTone?: 'is-danger' | 'is-warning' | 'is-info'
  }> = [
    { id: 'roster', label: '角色' },
    { id: 'routing', label: '路由' },
    {
      id: 'skillopt',
      label: '进化',
      ...(regressions > 0
        ? { badge: regressions, badgeTone: 'is-danger' as const }
        : staged > 0
          ? { badge: staged, badgeTone: 'is-warning' as const }
          : {}),
    },
    {
      id: 'skills',
      label: '技能',
      ...(skillIssues > 0 ? { badge: skillIssues, badgeTone: 'is-warning' as const } : {}),
    },
    {
      id: 'status',
      label: '态势',
      ...(activeWorkers > 0 ? { badge: activeWorkers, badgeTone: 'is-info' as const } : {}),
    },
  ]

  return (
    <div className="tar-shell" data-testid="tar-panel-shell" data-active-view={state.activeView}>
      <header className="tar-header">
        <div className="tar-header-row">
          <div className="tar-brand">
            <h1 className="tar-brand-title">Team Agent Router</h1>
            <div className="tar-brand-meta">
              <span>{focusedWs?.name || '全局工作区'}</span>
              {focusedWs?.branch ? <span className="tar-mono">· {focusedWs.branch}</span> : null}
              <span className={`tar-badge ${isLocal ? 'is-success' : 'is-warning'}`}>
                {isLocal ? '本机' : (status?.environmentCapability?.hostKind || '远端降级')}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="tar-btn is-sm is-outline"
            data-testid="tar-header-refresh-btn"
            disabled={state.loading || state.refreshing}
            onClick={() => void controller.bootstrap()}
          >
            {state.refreshing ? '同步中…' : '刷新'}
          </button>
        </div>

        <nav className="tar-tabs" role="tablist" aria-label="Team Agent Router 视图导航">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={state.activeView === tab.id ? 'true' : 'false'}
              className={`tar-tab${state.activeView === tab.id ? ' is-active' : ''}`}
              data-testid={`tar-tab-${tab.id}`}
              onClick={() => controller.setView(tab.id)}
            >
              <span>{tab.label}</span>
              {tab.badge !== undefined ? (
                <span className={`tar-tab-badge ${tab.badgeTone || ''}`}>{tab.badge}</span>
              ) : null}
            </button>
          ))}
        </nav>
      </header>

      <main className="tar-main">
        {state.notice ? (
          <div
            className={`tar-banner is-${state.notice.level}`}
            role={state.notice.level === 'error' ? 'alert' : 'status'}
            data-testid="tar-panel-notice"
          >
            <div className="tar-banner-head">
              <span>{state.notice.text}</span>
              <button
                type="button"
                className="tar-btn is-sm is-ghost"
                data-testid="tar-notice-dismiss"
                onClick={() => controller.dismissNotice()}
              >
                关闭
              </button>
            </div>
            {state.notice.detail ? <span className="tar-small">{state.notice.detail}</span> : null}
            {state.notice.copyText ? (
              <div>
                <button
                  type="button"
                  className="tar-btn is-sm is-outline"
                  onClick={() => void controller.copyText(state.notice!.copyText!, '已复制')}
                >
                  {state.notice.copyLabel || '复制'}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {state.loading ? (
          <div className="tar-state-box" data-testid="tar-panel-loading">
            <strong>正在加载工作区快照…</strong>
            <span>正在连接 Team Agent Router Worker 获取角色名录、路由与观测态势。</span>
          </div>
        ) : state.bootstrapError ? (
          <div className="tar-state-box is-error" role="alert" data-testid="tar-panel-error">
            <strong>面板初始化失败</strong>
            <span>{state.bootstrapError}</span>
            <div>
              <button
                type="button"
                className="tar-btn is-sm is-primary"
                data-testid="tar-panel-retry-btn"
                onClick={() => void controller.bootstrap()}
              >
                重试加载
              </button>
            </div>
          </div>
        ) : state.activeView === 'roster' ? (
          <RosterView state={state} controller={controller} />
        ) : state.activeView === 'routing' ? (
          <RoutingView state={state} controller={controller} />
        ) : state.activeView === 'skillopt' ? (
          <SkillOptView state={state} controller={controller} />
        ) : state.activeView === 'skills' ? (
          <SkillsView state={state} controller={controller} />
        ) : (
          <StatusView state={state} controller={controller} />
        )}
      </main>
    </div>
  )
}
