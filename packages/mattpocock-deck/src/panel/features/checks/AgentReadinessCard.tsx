/**
 * src/panel/features/checks/AgentReadinessCard.tsx —— 环境检查页「当前 Agent 与技能就绪」卡片（AG-06）
 *
 * 完整覆盖 4 种状态：
 *   1. 就绪：`27/27 就绪` + 生效来源 + 路径（按 `/` 用 `<wbr>` 断行，禁用 `word-break: break-all`）；
 *   2. 缺软链 / 缺技能：`Callout(tone="warning")` + 一键补齐/安装同步主钮；
 *   3. 目录尚未创建：`Callout(tone="info")` + 一键「创建目录并同步 27 个技能」主钮；
 *   4. 特殊 Agent 指引：`hermes` 配置片段 + 一键复制描边钮；`dsh` 旧副本遮蔽提醒 `Callout(tone="warning")`。
 */
import * as React from 'react'

import type {
  AgentCatalogData,
  AgentSkillReadinessData,
  WorkspaceDispatchOverride,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { SKILLS } from '../../../shared/matt-skills.js'
import {
  AgentSelector,
  CopySvg,
  RefreshSvg,
  renderPathWithWbr,
} from '../../shared/AgentSelector.js'
import type { LocaleCode } from '../../state/shared-prefs.js'

const ALL_BUNDLED_SKILL_NAMES: readonly string[] = SKILLS.map((s) => s.name)

export interface AgentReadinessCardProps {
  readonly locale: LocaleCode
  readonly agentCatalog: AgentCatalogData | null
  readonly readiness: AgentSkillReadinessData | null
  readonly loading: boolean
  readonly syncing: boolean
  readonly error: string | null
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly onChangeDefaultAgent?: (agent: string) => Promise<boolean>
  readonly onResetWorkspaceOverride?: () => Promise<void>
  readonly onRefresh: () => void
  readonly onSyncSkills: (skills: readonly string[]) => Promise<void>
  readonly onCopySnippet: (snippet: string) => Promise<void>
}

export function AgentReadinessCard({
  locale,
  agentCatalog,
  readiness,
  loading,
  syncing,
  error,
  workspaceOverride = null,
  onChangeDefaultAgent,
  onResetWorkspaceOverride,
  onRefresh,
  onSyncSkills,
  onCopySnippet,
}: AgentReadinessCardProps): React.ReactElement {
  const isZh = locale !== 'en'
  const t = (zh: string, en: string): string => (isZh ? zh : en)

  const globalDefault = agentCatalog?.defaultAgent ?? readiness?.defaultAgent ?? 'claude'
  const effectiveAgent = readiness?.effectiveAgent ?? agentCatalog?.effectiveAgent ?? workspaceOverride?.agent ?? globalDefault
  const effectiveSource = readiness?.effectiveSource ?? agentCatalog?.effectiveSource ?? (workspaceOverride?.agent ? 'workspace-override' : 'global-default')
  const isOverride = effectiveSource === 'workspace-override' || Boolean(workspaceOverride?.agent)
  const [draftAgent, setDraftAgent] = React.useState<string>(globalDefault)
  const [savingAgent, setSavingAgent] = React.useState<boolean>(false)

  React.useEffect(() => {
    setDraftAgent(globalDefault)
  }, [globalDefault])

  const handleSelectAgent = async (next: string) => {
    setDraftAgent(next)
    const trimmed = next.trim()
    if (!trimmed || !onChangeDefaultAgent) return
    if (agentCatalog?.available) {
      setSavingAgent(true)
      try {
        await onChangeDefaultAgent(trimmed)
      } finally {
        setSavingAgent(false)
      }
    }
  }

  const handleSaveManualAgent = async () => {
    const trimmed = draftAgent.trim()
    if (!trimmed || !onChangeDefaultAgent) return
    setSavingAgent(true)
    try {
      await onChangeDefaultAgent(trimmed)
    } finally {
      setSavingAgent(false)
    }
  }

  const totalCount = readiness?.totalCount ?? ALL_BUNDLED_SKILL_NAMES.length
  const readyCount = readiness?.readyCount ?? 0
  const status = readiness?.status ?? null

  const badgeTone = status === 'ready'
    ? 'is-ready'
    : status === 'needs-sync' || status === 'shadowed'
      ? 'is-warning'
      : status === 'dir-missing' || status === 'manual-config'
        ? 'is-info'
        : ''

  const badgeText = loading && !readiness
    ? t('检测中…', 'Checking…')
    : status === 'ready'
      ? (isZh ? `${readyCount}/${totalCount} 就绪` : `${readyCount}/${totalCount} Ready`)
      : status === 'dir-missing'
        ? t('目录未创建', 'Dir missing')
        : status === 'manual-config'
          ? t('需手动配置', 'Manual config')
          : status === 'shadowed'
            ? t('存在遮蔽提醒', 'Shadowed')
            : status === 'needs-sync'
              ? (isZh ? `${readyCount}/${totalCount} 待同步` : `${readyCount}/${totalCount} Needs sync`)
              : t('未检测', 'Unknown')

  const missingOrUnmigrated = (readiness?.missingCount ?? 0) + (readiness?.unmigratedCount ?? 0) + (readiness?.outdatedCount ?? 0)

  const syncPrimaryLabel = (() => {
    if (syncing) return t('正在同步…', 'Syncing…')
    if (status === 'dir-missing') {
      return isZh ? `创建目录并同步 ${totalCount} 个技能` : `Create dir & sync ${totalCount} skills`
    }
    if (readiness && readiness.strategy === 'symlink' && readiness.canonicalReadyCount >= totalCount && missingOrUnmigrated > 0) {
      return isZh
        ? `一键补齐 ${readiness.agent} 软链（${missingOrUnmigrated}）`
        : `Sync ${readiness.agent} symlinks (${missingOrUnmigrated})`
    }
    return isZh ? `一键安装并同步（${totalCount}）` : `Install & sync (${totalCount})`
  })()

  return (
    <section
      className="ms-pixel-card ms-agent-readiness-card"
      data-testid="checks-agent-readiness-card"
      data-readiness-status={status ?? 'loading'}
    >
      <div className="ms-agent-readiness-hd">
        <span className="ms-pixel-card-title">
          {t('当前 Agent 与技能就绪', 'Current Agent & Skill Readiness')}
        </span>
        <span className={`ms-status-pill ${badgeTone}`} data-testid="checks-agent-readiness-badge">
          <span className="ms-status-dot" aria-hidden="true" />
          <span>{badgeText}</span>
        </span>
      </div>

      <div className="ms-agent-readiness-controls">
        <AgentSelector
          id="ms-checks-default-agent"
          testId="checks-agent-selector"
          ariaLabel={t('默认启动 Agent', 'Default Launch Agent')}
          value={draftAgent}
          agents={agentCatalog?.agents ?? []}
          available={Boolean(agentCatalog?.available)}
          locale={locale}
          disabled={savingAgent || syncing || !onChangeDefaultAgent}
          fallbackHint={agentCatalog?.detail}
          onChange={(next) => { void handleSelectAgent(next) }}
        />
        {!agentCatalog?.available && onChangeDefaultAgent && (
          <button
            type="button"
            className="ms-btn ms-onb-sm"
            data-testid="checks-agent-save-btn"
            disabled={savingAgent || !draftAgent.trim() || draftAgent.trim() === globalDefault}
            onClick={() => { void handleSaveManualAgent() }}
          >
            {t('保存', 'Save')}
          </button>
        )}
        <button
          type="button"
          className="ms-btn ms-icon-btn-32"
          data-testid="checks-agent-refresh-btn"
          aria-label={t('刷新 Agent 与技能就绪状态', 'Refresh Agent & skill readiness')}
          title={t('刷新 Agent 与技能就绪状态', 'Refresh Agent & skill readiness')}
          disabled={loading || syncing}
          onClick={onRefresh}
        >
          <RefreshSvg />
        </button>
      </div>

      {isOverride && workspaceOverride?.agent && (
        <div
          className="ms-callout is-warning"
          role="status"
          data-testid="checks-agent-override-callout"
        >
          <div className="ms-callout-body">
            <span className="ms-callout-text">
              {isZh
                ? `当前工作区覆写为 ${workspaceOverride.agent}（优先于全局默认 ${globalDefault}）`
                : `Workspace overrides Agent to ${workspaceOverride.agent} (takes precedence over global default ${globalDefault})`}
            </span>
            {onResetWorkspaceOverride && (
              <button
                type="button"
                className="ms-btn ms-onb-sm"
                data-testid="checks-agent-override-reset"
                onClick={() => void onResetWorkspaceOverride()}
              >
                {t('恢复跟随全局', 'Follow global')}
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <p className="ms-checks-error-text" role="alert" data-testid="checks-agent-readiness-error">
          {error}
        </p>
      )}

      {readiness && (
        <>
          <div className="ms-agent-readiness-meta" data-testid="checks-agent-readiness-meta">
            <span>
              {isZh
                ? `当前生效：${effectiveAgent}（${isOverride ? '工作区覆写' : '全局默认'}）`
                : `Effective: ${effectiveAgent} (${isOverride ? 'Workspace override' : 'Global default'})`}
            </span>
            <span>
              {t('扫描目录：', 'Scan dir: ')}
              <code className="ms-path-code" data-testid="checks-agent-target-path">
                {renderPathWithWbr(readiness.targetDir)}
              </code>
            </span>
          </div>

          {status === 'ready' && (
            <div className="ms-callout is-success" role="status" data-testid="checks-agent-state-ready">
              <div className="ms-callout-body">
                <span className="ms-callout-text">
                  {readiness.strategy === 'reads-canonical'
                    ? (isZh
                        ? `${readiness.agent} 原生直读共享目录，全部 ${readiness.readyCount}/${readiness.totalCount} 个技能已就绪。`
                        : `${readiness.agent} reads the shared root natively; all ${readiness.readyCount}/${readiness.totalCount} skills are ready.`)
                    : (isZh
                        ? `${readiness.agent} 已就绪（${readiness.readyCount}/${readiness.totalCount}），共享真源位于 `
                        : `${readiness.agent} is ready (${readiness.readyCount}/${readiness.totalCount}); shared root at `)}
                  {readiness.strategy !== 'reads-canonical' && (
                    <code className="ms-path-code">{renderPathWithWbr(readiness.canonicalDir)}</code>
                  )}
                </span>
                {readiness.unmigratedCount > 0 && (
                  <div className="ms-callout-actions">
                    <button
                      type="button"
                      className="ms-btn ms-onb-sm"
                      data-testid="checks-agent-migrate-btn"
                      disabled={syncing}
                      onClick={() => void onSyncSkills(ALL_BUNDLED_SKILL_NAMES)}
                    >
                      {syncing
                        ? t('迁移中…', 'Migrating…')
                        : (isZh
                            ? `迁移 ${readiness.unmigratedCount} 个旧实文件到共享目录`
                            : `Migrate ${readiness.unmigratedCount} legacy copies to shared root`)}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {status === 'needs-sync' && (
            <div className="ms-callout is-warning" role="status" data-testid="checks-agent-state-needs-sync">
              <div className="ms-callout-body">
                <span className="ms-callout-text">
                  {isZh
                    ? `${readiness.agent} 当前仅就绪 ${readiness.readyCount}/${readiness.totalCount} 个技能（缺 ${readiness.missingCount}、待更新 ${readiness.outdatedCount}${readiness.conflictCount > 0 ? `、冲突 ${readiness.conflictCount}` : ''}${readiness.symlinkBlockedCount > 0 ? `、软链受阻 ${readiness.symlinkBlockedCount}` : ''}）。`
                    : `${readiness.agent} has ${readiness.readyCount}/${readiness.totalCount} skills ready (${readiness.missingCount} missing, ${readiness.outdatedCount} outdated${readiness.conflictCount > 0 ? `, ${readiness.conflictCount} conflict` : ''}${readiness.symlinkBlockedCount > 0 ? `, ${readiness.symlinkBlockedCount} symlink-blocked` : ''}).`}
                </span>
                <div className="ms-callout-actions">
                  <button
                    type="button"
                    className="ms-btn is-primary ms-onb-sm"
                    data-testid="checks-agent-sync-btn"
                    disabled={syncing}
                    onClick={() => void onSyncSkills(ALL_BUNDLED_SKILL_NAMES)}
                  >
                    {syncPrimaryLabel}
                  </button>
                </div>
              </div>
            </div>
          )}

          {status === 'dir-missing' && (
            <div className="ms-callout is-info" role="status" data-testid="checks-agent-state-dir-missing">
              <div className="ms-callout-body">
                <span className="ms-callout-text">
                  {isZh
                    ? `${readiness.agent} 的全局技能目录尚未创建，一键即可建立目录并从共享真源同步全部 ${readiness.totalCount} 个技能。`
                    : `Global skills directory for ${readiness.agent} has not been created yet. Create it and sync all ${readiness.totalCount} skills in one click.`}
                </span>
                <div className="ms-callout-actions">
                  <button
                    type="button"
                    className="ms-btn is-primary ms-onb-sm"
                    data-testid="checks-agent-create-sync-btn"
                    disabled={syncing}
                    onClick={() => void onSyncSkills(ALL_BUNDLED_SKILL_NAMES)}
                  >
                    {syncPrimaryLabel}
                  </button>
                </div>
              </div>
            </div>
          )}

          {status === 'manual-config' && (
            <div className="ms-callout is-info" role="status" data-testid="checks-agent-state-manual-config">
              <div className="ms-callout-body">
                <span className="ms-callout-text">
                  {isZh
                    ? `Hermes 自管技能仓库，插件不会改写其目录。请在 `
                    : `Hermes self-manages its skills repo and is not auto-linked. Add `}
                  <code className="ms-path-code">{renderPathWithWbr(readiness.configHint || '~/.hermes/config.yaml')}</code>
                  {isZh
                    ? ` 中启用 external_dirs 指向共享真源（真源已就绪 ${readiness.canonicalReadyCount}/${readiness.totalCount}）：`
                    : ` external_dirs pointing to the shared root (${readiness.canonicalReadyCount}/${readiness.totalCount} ready in shared root):`}
                </span>
                {readiness.configSnippet && (
                  <pre className="ms-snippet-pre" data-testid="checks-agent-hermes-snippet">
                    {readiness.configSnippet}
                  </pre>
                )}
                <div className="ms-callout-actions">
                  {readiness.configSnippet && (
                    <button
                      type="button"
                      className="ms-btn ms-onb-sm"
                      data-testid="checks-agent-copy-snippet-btn"
                      onClick={() => void onCopySnippet(readiness.configSnippet!)}
                    >
                      <CopySvg className="ms-icon-12" />
                      <span>{t('复制配置片段', 'Copy config snippet')}</span>
                    </button>
                  )}
                  {readiness.canonicalReadyCount < readiness.totalCount && (
                    <button
                      type="button"
                      className="ms-btn is-primary ms-onb-sm"
                      data-testid="checks-agent-sync-canonical-btn"
                      disabled={syncing}
                      onClick={() => void onSyncSkills(ALL_BUNDLED_SKILL_NAMES)}
                    >
                      {syncing
                        ? t('安装中…', 'Installing…')
                        : (isZh ? `写入共享目录（${readiness.totalCount}）` : `Install to shared root (${readiness.totalCount})`)}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {status === 'shadowed' && (
            <div className="ms-callout is-warning" role="status" data-testid="checks-agent-state-shadowed">
              <div className="ms-callout-body">
                <span className="ms-callout-text">
                  {isZh
                    ? `DSH 直读共享目录（${readiness.readyCount}/${readiness.totalCount} 就绪），但检测到旧副本可能遮蔽共享目录技能（仅诊断提醒，不改动 ~/.dsh）：`
                    : `DSH reads the shared root natively (${readiness.readyCount}/${readiness.totalCount} ready), but legacy copies may shadow it (diagnostic only; ~/.dsh is never modified):`}
                </span>
                {readiness.shadowedPaths && readiness.shadowedPaths.length > 0 && (
                  <div className="ms-agent-readiness-meta" data-testid="checks-agent-shadowed-paths">
                    {readiness.shadowedPaths.slice(0, 5).map((p) => (
                      <code key={p} className="ms-path-code">{renderPathWithWbr(p)}</code>
                    ))}
                    {readiness.shadowedPaths.length > 5 && (
                      <span>{isZh ? `等共 ${readiness.shadowedPaths.length} 处` : `and ${readiness.shadowedPaths.length - 5} more`}</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
