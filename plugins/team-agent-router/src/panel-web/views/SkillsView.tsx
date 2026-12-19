/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import type { SkillProjectionItem, TarPanelController, TarPanelState } from '../state'

export interface SkillsViewProps {
  state: TarPanelState
  controller: TarPanelController
}

function statusBadgeTone(status: string): string {
  if (status === 'synced' || status === 'evolved' || status === 'reads-canonical') return 'is-success'
  if (status === 'manual-config' || status === 'outdated' || status === 'pending-retire') return 'is-info'
  if (status === 'conflict' || status === 'missing' || status === 'deprecated-modified') return 'is-warning'
  if (status === 'symlink-blocked' || status === 'reserved-blocked' || status === 'deck-owned') return 'is-danger'
  return ''
}

function renderSkillRow(item: SkillProjectionItem): VNode {
  return (
    <div key={item.name} className="tar-card tar-card-compact" data-testid={`skill-row-${item.name}`}>
      <div className="tar-row-between">
        <div className="tar-row" style={{ gap: '6px' }}>
          <strong className="tar-mono">/{item.name}</strong>
          <span className="tar-badge">{item.ownership}</span>
          {item.evolved ? <span className="tar-badge is-info">evolved</span> : null}
        </div>
        <span className={`tar-badge ${statusBadgeTone(item.canonicalStatus)}`}>
          真源: {item.canonicalStatus}
        </span>
      </div>
      <div className="tar-row" style={{ gap: '5px' }}>
        {(item.agents || []).map((ag) => (
          <span
            key={`${item.name}:${ag.agentId}`}
            className={`tar-badge ${statusBadgeTone(ag.status)}`}
            title={ag.targetDir || ag.configHint || ag.strategy}
          >
            {ag.agentId}: {ag.status}
          </span>
        ))}
      </div>
    </div>
  )
}

export function SkillsView({ state, controller }: SkillsViewProps): VNode {
  const proj = state.skillProjection
  const bundled = proj?.bundledSkills || []
  const managed = proj?.managedSkills || []
  const retired = proj?.retiredSkills || []
  const dshShadows = proj?.dshShadowedSkills || []
  const hermesConfig = proj?.hermesConfig || null
  const rules = state.rulesOptIn

  const isRemoteRules = Boolean(rules?.remoteReadOnly || rules?.state === 'remote-readonly')
  const rulesInstalled = rules?.state === 'installed' || rules?.state === 'outdated'
  const rulesBlocked = rules?.state === 'symlink-blocked' || rules?.state === 'malformed' || rules?.state === 'no-workspace'

  return (
    <div className="tar-section" data-testid="view-skills">
      {/* Bundled & Managed Skills Projection Matrix */}
      <div className="tar-card" data-testid="skills-projection-card">
        <div className="tar-row-between">
          <div className="tar-col" style={{ gap: '2px' }}>
            <strong className="tar-section-title">共享技能投影（4 类 Agent 矩阵）</strong>
            <span className="tar-muted tar-small">
              就绪 {proj?.readyCount ?? 0}/{proj?.totalBundledCount ?? 3} · 待处理 {proj?.issueCount ?? 0}
              {proj?.canonicalRoot ? ` · ${proj.canonicalRoot}` : ''}
            </span>
          </div>
          <div className="tar-row" style={{ gap: '6px' }}>
            <button
              type="button"
              className="tar-btn is-sm is-outline"
              data-testid="skills-refresh-btn"
              disabled={state.skillsBusy}
              onClick={() => void controller.refreshSkills()}
            >
              刷新检测
            </button>
            <button
              type="button"
              className="tar-btn is-sm is-primary"
              data-testid="skills-sync-btn"
              disabled={state.skillsBusy}
              onClick={() => void controller.syncSkills(false)}
            >
              {state.skillsBusy ? '同步中…' : '一键重新同步'}
            </button>
          </div>
        </div>

        {/* Conflict backup & overwrite confirmation */}
        {(proj?.issueCount ?? 0) > 0 ? (
          state.confirmOverwriteConflicts ? (
            <div className="tar-banner is-warning" data-testid="skills-overwrite-confirm">
              <span className="tar-banner-title">确认备份冲突并覆写？</span>
              <span className="tar-small">
                冲突目录将先原子备份至 <code className="tar-mono">~/.agents/.tar-skill-backups/</code>（绝不触碰{' '}
                <code className="tar-mono">.matt-deck-skills.json</code> 与非托管软链）。
              </span>
              <div className="tar-row">
                <button
                  type="button"
                  className="tar-btn is-sm is-danger"
                  data-testid="skills-overwrite-confirm-btn"
                  disabled={state.skillsBusy}
                  onClick={() => void controller.syncSkills(true)}
                >
                  确认备份并覆写同步
                </button>
                <button
                  type="button"
                  className="tar-btn is-sm is-outline"
                  onClick={() => controller.setState({ confirmOverwriteConflicts: false })}
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="tar-row">
              <button
                type="button"
                className="tar-btn is-sm is-outline"
                data-testid="skills-overwrite-open-btn"
                disabled={state.skillsBusy}
                onClick={() => controller.setState({ confirmOverwriteConflicts: true })}
              >
                冲突备份并覆写同步…
              </button>
            </div>
          )
        ) : null}

        {bundled.length === 0 && managed.length === 0 ? (
          <div className="tar-state-box" data-testid="skills-empty-state">
            <span>尚未获取到技能投影快照，请点击「刷新检测」。</span>
          </div>
        ) : (
          <div className="tar-col" style={{ gap: '8px' }}>
            {bundled.length > 0 ? (
              <div className="tar-list">
                <span className="tar-label">捆绑技能（/team-router · /team-role · /skillopt-review）</span>
                {bundled.map(renderSkillRow)}
              </div>
            ) : null}
            {managed.length > 0 ? (
              <div className="tar-list">
                <span className="tar-label">已纳管 / 孵化技能（{managed.length}）</span>
                {managed.map(renderSkillRow)}
              </div>
            ) : null}
          </div>
        )}

        {dshShadows.length > 0 ? (
          <div className="tar-banner is-warning" data-testid="dsh-shadow-warning">
            <span className="tar-banner-title">DSH 技能遮蔽提示（只读检测）</span>
            <span className="tar-small">
              检测到 <code className="tar-mono">$DSH_HOME/skills</code> 中存在同名技能遮蔽：{dshShadows.join(', ')}。TAR 不会自动删除您的 DSH 本地文件，请按需清理。
            </span>
          </div>
        ) : null}

        {hermesConfig?.configSnippet ? (
          <div className="tar-banner is-info" data-testid="hermes-config-card">
            <div className="tar-banner-head">
              <span className="tar-banner-title">Hermes 手动配置片段（manual-config）</span>
              <button
                type="button"
                className="tar-btn is-sm is-outline"
                onClick={() => void controller.copyText(hermesConfig.configSnippet!, '已复制 Hermes 配置片段')}
              >
                复制片段
              </button>
            </div>
            <pre className="tar-code-block">{hermesConfig.configSnippet}</pre>
          </div>
        ) : null}
      </div>

      {/* Retired Legacy Skills Notice (/team-on | /team-off) */}
      {retired.length > 0 ? (
        <div className="tar-card is-warning" data-testid="retired-skills-card">
          <strong className="tar-section-title">退场旧技能提示（/team-on · /team-off）</strong>
          <span className="tar-small">
            v0.4.0 已退役旧版开关技能 <code className="tar-mono">/team-on</code> 与{' '}
            <code className="tar-mono">/team-off</code>，改用显式 <code className="tar-mono">/team-router</code> 与{' '}
            <code className="tar-mono">/team-role</code>。
          </span>
          <div className="tar-list">
            {retired.map((r, idx) => (
              <div key={`${r.name}-${idx}`} className="tar-row-between">
                <span className="tar-mono tar-small">/{r.name}</span>
                <span className={`tar-badge ${statusBadgeTone(r.status)}`}>{r.status}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Explicit Opt-in: Adopt Skill Ownership into .tar-skills.json */}
      <div className="tar-card" data-testid="adopt-skill-ownership-card">
        <strong className="tar-section-title">显式纳入 TAR 技能托管（Q1=B）</strong>
        <span className="tar-muted tar-small">
          仅 <code className="tar-mono">.tar-skills.json</code> 声明归属的实目录技能允许 SkillOpt 全局演进；系统将自动硬拒 11 个 Orca 保留技能、
          <code className="tar-mono">mattpocock-deck</code> 托管技能与符号链接。
        </span>
        <div className="tar-row">
          <input
            type="text"
            className="tar-input"
            style={{ flex: '1 1 150px' }}
            data-testid="adopt-skill-input"
            placeholder="输入 ~/.agents/skills/ 下的技能目录名"
            value={state.adoptSkillInput}
            onInput={(e: Event) => controller.setState({ adoptSkillInput: (e.target as HTMLInputElement).value })}
          />
          <button
            type="button"
            className="tar-btn is-sm is-primary"
            data-testid="adopt-skill-btn"
            disabled={state.skillsBusy}
            onClick={() => void controller.adoptSkillOwnership()}
          >
            纳入 TAR 技能托管
          </button>
        </div>
      </div>

      {/* Explicit AGENTS.md Team Rules Opt-in Card */}
      <div className="tar-card" data-testid="agents-md-optin-card">
        <div className="tar-row-between">
          <strong className="tar-section-title">工作区 AGENTS.md 团队规则（手动 Opt-in）</strong>
          <span className={`tar-badge ${rulesInstalled ? 'is-success' : isRemoteRules ? 'is-warning' : ''}`}>
            {rules?.state || 'unknown'}
          </span>
        </div>

        <span className="tar-muted tar-small">
          仅在您主动点击时幂等写入 <code className="tar-mono">&lt;!-- team-agent-router:rules:start v1 --&gt;</code>{' '}
          标记区块，完整保留周围字节与换行符，绝不静默改写项目文件。
        </span>

        {isRemoteRules ? (
          <div className="tar-banner is-degraded" data-testid="agents-md-remote-banner">
            <span className="tar-banner-title">远端工作区降级为只读复制</span>
            <span>当前工作区位于远端主机（{rules?.hostId || 'remote'}），请复制下方规则片段手工粘贴到项目 AGENTS.md。</span>
          </div>
        ) : rules?.error ? (
          <div className="tar-banner is-error" data-testid="agents-md-error-banner">
            <span>{rules.error}</span>
          </div>
        ) : null}

        {rules?.snippet ? (
          <pre className="tar-code-block" data-testid="agents-md-snippet">
            {rules.snippet}
          </pre>
        ) : null}

        <div className="tar-row">
          <button
            type="button"
            className="tar-btn is-sm is-primary"
            data-testid="agents-md-write-btn"
            disabled={state.rulesBusy || isRemoteRules || rulesBlocked}
            onClick={() => void controller.writeAgentsRules()}
          >
            {rulesInstalled ? '更新 AGENTS.md 规则' : '一键写入 AGENTS.md'}
          </button>
          <button
            type="button"
            className="tar-btn is-sm is-outline"
            data-testid="agents-md-remove-btn"
            disabled={state.rulesBusy || isRemoteRules || !rulesInstalled}
            onClick={() => void controller.removeAgentsRules()}
          >
            移除规则区块
          </button>
          {rules?.snippet ? (
            <button
              type="button"
              className="tar-btn is-sm is-outline"
              data-testid="agents-md-copy-btn"
              onClick={() => void controller.copyText(rules.snippet!, '已复制 AGENTS.md 团队规则片段')}
            >
              复制片段
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
