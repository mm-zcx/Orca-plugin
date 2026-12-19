/**
 * src/panel/shell/WorkspaceDispatchPresetPopover.tsx —— 顶栏工作区派发预设浮层（FS-06 / FS-07）
 *
 * 定位与职责：
 *   - 独立挂载于顶栏 `[data-testid="workspace-preset-trigger"]`（`z-index: 50`，`role="dialog"`）；
 *   - 收口当前工作区的 Agent / 会话形态（Surface）/ 默认派发模式 + 折叠 `autoFocus`/`baseBranch`；
 *   - 所有修改选中即经 `mergeWorkspaceDispatchOverride` 实时落盘 `ui-prefs.json`，绝不污染 `orca.settings`；
 *   - 7 个受管字段全清空时自动删键，绝不遗留空壳导致顶栏覆写蓝点假阳性。
 */

import * as React from 'react'

import type {
  AgentCatalogData,
  DeliveryModeSetting,
  LaunchSurfaceSetting,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  hasManagedDispatchOverrideFields,
  type WorkspaceDispatchOverridePatch,
} from '../../shared/dispatch-override.js'
import { validateBaseBranch } from '../../shared/ticket-worktree.js'
import type { LocaleCode } from '../state/shared-prefs.js'

export interface WorkspaceDispatchPresetGlobalDefaults {
  readonly agent: string
  readonly launchSurface: LaunchSurfaceSetting
  readonly defaultMode: DeliveryModeSetting
  readonly autoFocus: boolean
}

export interface WorkspaceDispatchPresetPopoverProps {
  readonly open: boolean
  readonly locale: LocaleCode
  readonly workspaceName: string
  readonly isGitProject: boolean
  readonly override: WorkspaceDispatchOverride | null
  readonly globalDefaults: WorkspaceDispatchPresetGlobalDefaults
  readonly agentCatalog: AgentCatalogData | null
  readonly onSaveOverride: (patch: WorkspaceDispatchOverridePatch) => Promise<void>
  readonly onResetAll: () => Promise<void>
  readonly onOpenGlobalSettings: () => void
  readonly onClose: () => void
}

export function surfaceShortLabel(surface: LaunchSurfaceSetting, isZh: boolean): string {
  switch (surface) {
    case 'chat':
      return isZh ? 'Chat 会话' : 'Chat session'
    case 'terminal':
      return isZh ? '终端会话' : 'Terminal session'
    case 'auto':
    default:
      return isZh ? '跟随 Orca 设置（自动）' : 'Follow Orca (Auto)'
  }
}

export function modeHonestLabel(mode: DeliveryModeSetting, isZh: boolean): string {
  switch (mode) {
    case 'new-terminal':
      return isZh ? '始终新开会话' : 'Always new session'
    case 'ticket-worktree':
      return isZh ? '独立 Ticket Worktree' : 'Ticket Worktree'
    case 'auto':
    default:
      return isZh ? '自动（按内容择路）' : 'Auto (Smart route)'
  }
}

export function WorkspaceDispatchPresetPopover({
  open,
  locale,
  workspaceName,
  isGitProject,
  override,
  globalDefaults,
  agentCatalog,
  onSaveOverride,
  onResetAll,
  onOpenGlobalSettings,
  onClose,
}: WorkspaceDispatchPresetPopoverProps): React.ReactElement | null {
  const isZh = locale !== 'en'
  const hasOverride = hasManagedDispatchOverrideFields(override)
  const hasMoreOverride = override?.autoFocus !== undefined || Boolean(override?.baseBranch)

  const [busy, setBusy] = React.useState(false)
  const [agentDraft, setAgentDraft] = React.useState(override?.agent ?? '')
  const [branchDraft, setBranchDraft] = React.useState(override?.baseBranch ?? '')
  const [branchError, setBranchError] = React.useState<string | null>(null)

  React.useEffect(() => {
    setAgentDraft(override?.agent ?? '')
    setBranchDraft(override?.baseBranch ?? '')
    setBranchError(null)
  }, [override?.agent, override?.baseBranch, open])

  if (!open) return null

  const installedAgents = agentCatalog?.available !== false && Array.isArray(agentCatalog?.agents)
    ? agentCatalog.agents
    : []
  const hasAgentList = installedAgents.length > 0
  const currentAgentOverride = override?.agent ?? ''
  const unknownAgentOverride = currentAgentOverride
    && !installedAgents.some((a) => a.id === currentAgentOverride)
    ? currentAgentOverride
    : null

  const runSave = async (patch: WorkspaceDispatchOverridePatch): Promise<void> => {
    setBusy(true)
    try {
      await onSaveOverride(patch)
    } finally {
      setBusy(false)
    }
  }

  const handleSaveAgentInput = async (): Promise<void> => {
    const trimmed = agentDraft.trim()
    await runSave({ agent: trimmed ? trimmed : null })
  }

  const handleSaveBranch = async (): Promise<void> => {
    const checked = validateBaseBranch(branchDraft)
    if (!checked.ok) {
      setBranchError(checked.reason || (isZh ? '基线分支名不合法' : 'Invalid base branch name'))
      return
    }
    setBranchError(null)
    const nextVal = checked.value ?? null
    if ((override?.baseBranch ?? null) === nextVal) return
    await runSave({ baseBranch: nextVal })
  }

  return (
    <div
      className="ms-preset-popover"
      role="dialog"
      aria-label={isZh ? '工作区派发预设' : 'Workspace Dispatch Preset'}
      data-testid="workspace-preset-popover"
      data-has-override={hasOverride ? 'true' : 'false'}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
          ev.preventDefault()
          ev.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="ms-preset-popover-head">
        <div className="ms-preset-popover-title-wrap">
          <span className="ms-preset-popover-ws" title={workspaceName}>
            {workspaceName || (isZh ? '当前工作区' : 'Workspace')}
          </span>
          <span
            className={`ms-preset-source-pill${hasOverride ? ' is-overridden' : ''}`}
            data-testid="workspace-preset-source"
          >
            {hasOverride && <span className="ms-preset-dot" aria-hidden="true" />}
            <span>{hasOverride ? (isZh ? '已覆写' : 'Overridden') : (isZh ? '跟随全局' : 'Global')}</span>
          </span>
        </div>
        {hasOverride && (
          <button
            type="button"
            className="ms-btn is-ghost is-sm ms-preset-reset-btn"
            data-testid="workspace-preset-reset-all"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void onResetAll().finally(() => setBusy(false))
            }}
          >
            {isZh ? '恢复跟随全局' : 'Reset to global'}
          </button>
        )}
      </div>

      <div className="ms-preset-popover-body">
        <label className="ms-preset-field">
          <span className="ms-preset-label">{isZh ? '派发 Agent' : 'Dispatch Agent'}</span>
          {hasAgentList ? (
            <select
              className="orca-input ms-preset-select"
              data-testid="workspace-preset-agent"
              value={currentAgentOverride}
              disabled={busy}
              onChange={(ev) => {
                const val = ev.target.value
                void runSave({ agent: val ? val : null })
              }}
            >
              <option value="">
                {isZh
                  ? `跟随全局（${globalDefaults.agent}）`
                  : `Follow global (${globalDefaults.agent})`}
              </option>
              {unknownAgentOverride && (
                <option value={unknownAgentOverride}>
                  {isZh ? `${unknownAgentOverride}（未检测到）` : `${unknownAgentOverride} (not detected)`}
                </option>
              )}
              {installedAgents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id}
                </option>
              ))}
            </select>
          ) : (
            <div className="ms-preset-input-row">
              <input
                type="text"
                className="orca-input ms-preset-input"
                data-testid="workspace-preset-agent"
                placeholder={isZh ? `跟随全局（${globalDefaults.agent}）` : `Follow global (${globalDefaults.agent})`}
                value={agentDraft}
                disabled={busy}
                onChange={(ev) => setAgentDraft(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') {
                    ev.preventDefault()
                    void handleSaveAgentInput()
                  }
                }}
              />
              <button
                type="button"
                className="ms-btn is-outline is-sm"
                data-testid="workspace-preset-agent-save"
                disabled={busy}
                onClick={() => void handleSaveAgentInput()}
              >
                {isZh ? '保存' : 'Save'}
              </button>
            </div>
          )}
        </label>

        <label className="ms-preset-field">
          <span className="ms-preset-label">{isZh ? '会话形态' : 'Surface'}</span>
          <select
            className="orca-input ms-preset-select"
            data-testid="workspace-preset-surface"
            value={override?.launchSurface ?? ''}
            disabled={busy}
            onChange={(ev) => {
              const val = ev.target.value as '' | LaunchSurfaceSetting
              void runSave({ launchSurface: val ? val : null })
            }}
          >
            <option value="">
              {isZh
                ? `跟随全局（${surfaceShortLabel(globalDefaults.launchSurface, true)}）`
                : `Follow global (${surfaceShortLabel(globalDefaults.launchSurface, false)})`}
            </option>
            <option value="auto">{surfaceShortLabel('auto', isZh)}</option>
            <option value="chat">{surfaceShortLabel('chat', isZh)}</option>
            <option value="terminal">{surfaceShortLabel('terminal', isZh)}</option>
          </select>
        </label>

        <label className="ms-preset-field">
          <span className="ms-preset-label">{isZh ? '默认派发模式' : 'Default Dispatch Mode'}</span>
          <select
            className="orca-input ms-preset-select"
            data-testid="workspace-preset-mode"
            value={override?.defaultMode ?? ''}
            disabled={busy}
            onChange={(ev) => {
              const val = ev.target.value as '' | DeliveryModeSetting
              void runSave({ defaultMode: val ? val : null })
            }}
          >
            <option value="">
              {isZh
                ? `跟随全局（${modeHonestLabel(globalDefaults.defaultMode, true)}）`
                : `Follow global (${modeHonestLabel(globalDefaults.defaultMode, false)})`}
            </option>
            <option value="auto">{modeHonestLabel('auto', isZh)}</option>
            <option value="new-terminal">{modeHonestLabel('new-terminal', isZh)}</option>
            <option value="ticket-worktree" disabled={!isGitProject}>
              {modeHonestLabel('ticket-worktree', isZh)}
              {!isGitProject ? (isZh ? '（非 Git 仓不可用）' : ' (Git repo required)') : ''}
            </option>
          </select>
        </label>

        <details className="ms-preset-more" data-testid="workspace-preset-more">
          <summary className="ms-preset-more-summary">
            <span>{isZh ? '更多本仓选项' : 'More workspace options'}</span>
            {hasMoreOverride && <span className="ms-preset-dot" aria-hidden="true" />}
          </summary>

          <div className="ms-preset-more-body">
            <label className="ms-preset-field">
              <span className="ms-preset-label">{isZh ? '派发后自动切焦' : 'Auto-focus after dispatch'}</span>
              <select
                className="orca-input ms-preset-select"
                data-testid="workspace-preset-autofocus"
                value={override?.autoFocus === undefined ? '' : (override.autoFocus ? 'true' : 'false')}
                disabled={busy}
                onChange={(ev) => {
                  const raw = ev.target.value
                  void runSave({ autoFocus: raw === '' ? null : raw === 'true' })
                }}
              >
                <option value="">
                  {isZh
                    ? `跟随全局（${globalDefaults.autoFocus ? '开' : '关'}）`
                    : `Follow global (${globalDefaults.autoFocus ? 'On' : 'Off'})`}
                </option>
                <option value="true">{isZh ? '开启' : 'On'}</option>
                <option value="false">{isZh ? '关闭' : 'Off'}</option>
              </select>
            </label>

            {isGitProject && (
              <div className="ms-preset-field">
                <label className="ms-preset-label" htmlFor="ms-preset-basebranch-input">
                  {isZh ? 'Ticket Worktree 基线分支' : 'Ticket Worktree base branch'}
                </label>
                <div className="ms-preset-input-row">
                  <input
                    id="ms-preset-basebranch-input"
                    type="text"
                    className="orca-input ms-preset-input"
                    data-testid="workspace-preset-basebranch"
                    placeholder={isZh ? '留空跟随项目默认分支' : 'Blank = project default branch'}
                    value={branchDraft}
                    disabled={busy}
                    onChange={(ev) => {
                      setBranchDraft(ev.target.value)
                      if (branchError) setBranchError(null)
                    }}
                    onBlur={() => void handleSaveBranch()}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') {
                        ev.preventDefault()
                        void handleSaveBranch()
                      }
                    }}
                  />
                </div>
                {branchError && (
                  <p className="ms-preset-error" role="alert" data-testid="workspace-preset-basebranch-error">
                    {branchError}
                  </p>
                )}
              </div>
            )}
          </div>
        </details>
      </div>

      <div className="ms-preset-popover-footer">
        <span className="ms-preset-footer-hint">
          {isZh ? '仅作用于本工作区新派发' : 'New dispatches in this workspace only'}
        </span>
        <button
          type="button"
          className="ms-btn is-ghost is-sm ms-preset-global-link"
          data-testid="workspace-preset-open-global"
          onClick={() => {
            onClose()
            onOpenGlobalSettings()
          }}
        >
          {isZh ? '全局默认设置 →' : 'Global defaults →'}
        </button>
      </div>
    </div>
  )
}
