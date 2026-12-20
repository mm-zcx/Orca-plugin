/**
 * src/panel/features/settings/LogsSection.tsx —— 「设置 · 分组 3：诊断与日志」（FS-09）
 *
 * 严格遵循 FS-09 与安全边界：
 *   - 导出诊断日志包改走零权限 `orca.files.saveAs` 一步保存（严禁 `<a download>`）：
 *     - `saved` 绿 Toast；`cancelled` / 手势过期暂存 60s，主按钮切为「保存到文件…（<size>）」二次点击同步调 `saveAs`；
 *     - 无 `saveAs` 或 > 8 MiB 回落 `exportPath` 展示条 + 打开目录 / 复制路径；
 *   - 清理历史日志采用内联 `role="alertdialog"` 二次确认条，绝不使用浏览器原生阻塞确认框；
 *   - 取消卡头冗余刷新按钮（统一由环境与设置顶栏全局刷新负责）。
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import { Callout } from '../../shared/Callout.js'
import { Icon } from '../../shared/icons.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import { formatBytes, type PendingLogSaveBuffer } from './settings-utils.js'

export type LogsBusyAction = 'status' | 'switch' | 'export' | 'openDir' | 'clear' | null

export interface LogsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly status: LogsStatusData | null
  readonly loading: boolean
  readonly error: string | null
  readonly exportResult: LogsExportData | null
  readonly pendingSave?: PendingLogSaveBuffer | null
  readonly copyFallbackVisible: boolean
  readonly busyAction: LogsBusyAction
  /** 是否以折叠分组头承载（SettingsFeature 内传 true，独立单测默认展开）。 */
  readonly collapsible?: boolean
  readonly defaultOpen?: boolean
  readonly onRefreshStatus: () => Promise<void>
  readonly onToggleSwitch: () => Promise<void>
  readonly onExportLogs: () => Promise<void>
  readonly onSavePendingLogs?: () => void
  readonly onOpenDir: () => Promise<void>
  readonly onClearLogs: () => Promise<boolean>
  readonly onCopyExportPath: (targetPath: string) => Promise<void>
}

export function LogsSection({
  locale,
  tr,
  status,
  loading,
  error,
  exportResult,
  pendingSave = null,
  copyFallbackVisible,
  busyAction,
  collapsible = false,
  defaultOpen = true,
  onRefreshStatus,
  onToggleSwitch,
  onExportLogs,
  onSavePendingLogs,
  onOpenDir,
  onClearLogs,
  onCopyExportPath,
}: LogsSectionProps) {
  const isZh = locale === 'zh'
  const clearBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const sectionRef = React.useRef<HTMLElement | null>(null)
  const [groupOpen, setGroupOpen] = React.useState<boolean>(collapsible ? defaultOpen : true)
  const [confirmingClear, setConfirmingClear] = React.useState(false)
  const isBusy = busyAction !== null
  const enabled = Boolean(status?.enabled)

  React.useEffect(() => {
    if (collapsible && defaultOpen) {
      setGroupOpen(true)
      try {
        sectionRef.current?.scrollIntoView?.({ block: 'nearest' })
      } catch {}
    }
  }, [collapsible, defaultOpen])

  const handleConfirmClear = async () => {
    const ok = await onClearLogs()
    if (ok) setConfirmingClear(false)
  }

  const bodyContent = (
    <>
      {error && (
        <Callout
          tone="danger"
          title={tr('cfg.loadErrorTitle')}
          className="ms-settings-error"
          testId="logs-error"
          action={{ label: tr('cfg.retry'), onAction: () => void onRefreshStatus(), testId: 'logs-retry-btn' }}
        >
          <details className="ms-settings-error-details" data-testid="logs-error-details">
            <summary>{tr('cfg.errorDetails')}</summary>
            <span className="ms-settings-error-text">{error}</span>
          </details>
        </Callout>
      )}

      {loading && !status ? (
        <div className="ms-settings-skeleton" role="status" aria-label={tr('cfg.wsLoading')} data-testid="logs-status-skeleton">
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w50" />
          </div>
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w75" />
          </div>
        </div>
      ) : (
        <div className="ms-logs-compact-summary" data-testid="logs-status-card">
          <div className="ms-pref-switch-row">
            <span className="ms-pref-switch-label">
              {isZh ? '详细诊断日志' : 'Detailed Diagnostic Logs'}
              <span className="ms-muted-text ms-logs-inline-meta" data-testid="logs-file-count">
                {status
                  ? (isZh ? ` · ${status.level} · ${status.fileCount} 个文件` : ` · ${status.level} · ${status.fileCount} files`)
                  : ''}
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              className={`ms-btn is-sm ms-switch-pill${enabled ? ' is-active' : ''}`}
              data-testid="logs-switch-btn"
              disabled={isBusy}
              onClick={() => void onToggleSwitch()}
            >
              {busyAction === 'switch'
                ? '…'
                : (enabled ? (isZh ? '开' : 'ON') : (isZh ? '关' : 'OFF'))}
            </button>
          </div>
          {status?.logDir && (
            <div className="ms-logs-dir-row">
              <span className="ms-logs-dir-label">{isZh ? '目录：' : 'Dir: '}</span>
              <span className="ms-logs-path" data-testid="logs-dir-path">{status.logDir}</span>
            </div>
          )}
        </div>
      )}

      <div className="ms-action-row ms-logs-actions">
        {pendingSave && onSavePendingLogs ? (
          <button
            type="button"
            className="ms-btn is-primary"
            data-testid="logs-save-pending-btn"
            disabled={isBusy}
            onClick={() => onSavePendingLogs()}
          >
            {busyAction === 'export'
              ? (isZh ? '保存中…' : 'Saving…')
              : (isZh
                  ? `保存到文件…（${formatBytes(pendingSave.sizeBytes)}）`
                  : `Save to file… (${formatBytes(pendingSave.sizeBytes)})`)}
          </button>
        ) : (
          <button
            type="button"
            className="ms-btn is-outline"
            data-testid="logs-export-btn"
            disabled={isBusy}
            onClick={() => void onExportLogs()}
          >
            {busyAction === 'export'
              ? (isZh ? '导出中…' : 'Exporting…')
              : (isZh ? '导出诊断日志包' : 'Export Diagnostic Bundle')}
          </button>
        )}

        <button
          type="button"
          className="ms-btn"
          data-testid="logs-open-dir-btn"
          disabled={isBusy}
          onClick={() => void onOpenDir()}
        >
          {tr('cfg.dbgOpen')}
        </button>

        <button
          ref={clearBtnRef}
          type="button"
          className="ms-btn is-danger"
          data-testid="logs-clear-btn"
          disabled={isBusy}
          onClick={() => setConfirmingClear((prev) => !prev)}
        >
          {isZh ? '清理历史日志' : 'Clear History Logs'}
        </button>
      </div>

      {confirmingClear && (
        <div
          className="ms-logs-confirm"
          role="alertdialog"
          aria-label={isZh ? '确认清理历史诊断日志' : 'Confirm clearing history logs'}
          data-testid="logs-clear-confirm-box"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busyAction !== 'clear') {
              e.preventDefault()
              e.stopPropagation()
              setConfirmingClear(false)
              clearBtnRef.current?.focus()
            }
          }}
        >
          <div className="ms-logs-confirm-title">
            {isZh ? '确认清理历史诊断日志？' : 'Confirm clearing history logs?'}
          </div>
          <div className="ms-logs-confirm-desc">{tr('cfg.dbgClearDesc')}</div>
          <div className="ms-action-row ms-logs-confirm-actions">
            <button
              type="button"
              className="ms-btn is-danger is-solid"
              data-testid="logs-clear-confirm-btn"
              disabled={busyAction === 'clear'}
              onClick={() => void handleConfirmClear()}
            >
              {busyAction === 'clear' ? (isZh ? '清理中…' : 'Clearing…') : tr('cfg.dbgConfirmClear')}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="logs-clear-cancel-btn"
              disabled={busyAction === 'clear'}
              onClick={() => setConfirmingClear(false)}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {exportResult && (
        <div className="ms-logs-box" data-testid="logs-export-result">
          <div className="ms-pixel-card-hd">
            <span className="ms-pixel-badge is-ready">
              {isZh ? '已落盘至服务端缓存目录' : 'Saved to Server Cache'}
            </span>
            <span className="ms-pixel-num" data-testid="logs-export-size">
              {formatBytes(exportResult.sizeBytes)} ({exportResult.sizeBytes} B)
            </span>
          </div>

          <div className="ms-logs-path" data-testid="logs-export-path">
            {exportResult.exportPath}
          </div>

          <div className="ms-action-row ms-logs-export-actions">
            <button
              type="button"
              className="ms-btn"
              data-testid="logs-export-open-dir-btn"
              disabled={isBusy}
              onClick={() => void onOpenDir()}
            >
              {isZh ? '打开所在目录' : 'Open Folder'}
            </button>
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="logs-export-copy-btn"
              onClick={() => void onCopyExportPath(exportResult.exportPath)}
            >
              {tr('cfg.dbgCopy')}
            </button>
          </div>

          {copyFallbackVisible && (
            <div className="ms-logs-fallback">
              <span className="ms-logs-fallback-hint">
                {isZh
                  ? '当前环境不支持直接写入剪贴板，请手动选中下方路径复制：'
                  : 'Clipboard write unavailable; please copy the path below manually:'}
              </span>
              <input
                type="text"
                readOnly
                className="ms-logs-readonly-input"
                value={exportResult.exportPath}
                aria-label={isZh ? '导出日志包路径' : 'Exported log bundle path'}
                data-testid="logs-export-fallback-input"
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          )}
        </div>
      )}
    </>
  )

  return (
    <section
      ref={sectionRef}
      className={`ms-pixel-card ms-settings-group-card${collapsible ? ' ms-settings-collapsible' : ''}`}
      aria-label={tr('cfg.dbgTitle')}
      data-testid="logs-section"
      data-open={groupOpen ? 'true' : 'false'}
    >
      {collapsible ? (
        <>
          <button
            type="button"
            className="ms-settings-collapse-head"
            data-testid="logs-group-toggle"
            aria-expanded={groupOpen}
            onClick={() => setGroupOpen((prev) => !prev)}
          >
            <span className="ms-settings-collapse-left">
              <Icon name={groupOpen ? 'chevron-down' : 'chevron-right'} size={16} className="ms-settings-collapse-chevron" />
              <span className="ms-settings-card-title">{isZh ? '诊断与日志' : 'Diagnostics & Logs'}</span>
            </span>
            <span className="ms-pixel-badge ms-settings-group-badge" data-testid="logs-switch-state">
              <span className={`ms-badge-dot ${enabled ? 'is-ready' : ''}`} aria-hidden="true" />
              <span>{enabled ? (isZh ? '详细日志开' : 'Debug ON') : (isZh ? '详细日志关' : 'Debug OFF')}</span>
            </span>
          </button>
          <div className="ms-settings-collapse-body" hidden={!groupOpen}>
            {bodyContent}
          </div>
        </>
      ) : (
        <>
          <div className="ms-pixel-card-hd">
            <span className="ms-settings-card-title">{isZh ? '诊断与日志' : 'Diagnostics & Logs'}</span>
            <span className="ms-pixel-badge ms-settings-group-badge" data-testid="logs-switch-state">
              <span className={`ms-badge-dot ${enabled ? 'is-ready' : ''}`} aria-hidden="true" />
              <span>{enabled ? (isZh ? '详细日志开' : 'Debug ON') : (isZh ? '详细日志关' : 'Debug OFF')}</span>
            </span>
          </div>
          {bodyContent}
        </>
      )}
    </section>
  )
}
