/**
 * src/panel/features/settings/LogsSection.tsx —— 诊断日志全流程控制面
 *
 * 严格遵循沙箱约束：
 *   - 导出日志包完全由服务端落盘至 `${PLUGIN_DATA}/cache/logs/`，严禁使用 `<a download>`；
 *   - 清理历史日志采用内联二次确认条防误点，不依赖被禁用的 window.confirm。
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { Callout } from '../../shared/Callout.js'
import { formatBytes } from './settings-utils.js'

export type LogsBusyAction = 'status' | 'switch' | 'export' | 'openDir' | 'clear' | null

export interface LogsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly status: LogsStatusData | null
  readonly loading: boolean
  readonly error: string | null
  readonly exportResult: LogsExportData | null
  readonly copyFallbackVisible: boolean
  readonly busyAction: LogsBusyAction
  readonly onRefreshStatus: () => Promise<void>
  readonly onToggleSwitch: () => Promise<void>
  readonly onExportLogs: () => Promise<void>
  readonly onOpenDir: () => Promise<void>
  readonly onClearLogs: () => Promise<boolean>
  readonly onCopyExportPath: (targetPath: string) => Promise<void>
  /** 3-25b：「全部」页只留一个刷新钮时为 true */
  readonly hideRefresh?: boolean
}

export function LogsSection({
  locale,
  tr,
  status,
  loading,
  error,
  exportResult,
  copyFallbackVisible,
  busyAction,
  onRefreshStatus,
  onToggleSwitch,
  onExportLogs,
  onOpenDir,
  onClearLogs,
  onCopyExportPath,
  hideRefresh = false,
}: LogsSectionProps) {
  const isZh = locale === 'zh'
  // 3-25g：说明折成一句 + 「详情」（cfg.dbgDesc 以第一处句号切分）
  const descText = tr('cfg.dbgDesc')
  const descCut = descText.search(/[。]|\.(?:\s|$)/)
  const descLead = descCut >= 0 ? descText.slice(0, descCut + 1) : descText
  const descMore = descCut >= 0 ? descText.slice(descCut + 1).trim() : ''
  const clearBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const [confirmingClear, setConfirmingClear] = React.useState(false)
  const isBusy = busyAction !== null
  const enabled = Boolean(status?.enabled)

  const handleConfirmClear = async () => {
    const ok = await onClearLogs()
    if (ok) setConfirmingClear(false)
  }

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.dbgTitle')}
      data-testid="logs-section"
    >
      <div className="ms-pixel-card-hd">
        {/* 3-25b：卡头用文字标题，徽章只表达状态 */}
        <span className="ms-settings-card-title">{tr('cfg.dbgTitle')}</span>
        {/* 3-25b：「全部」页只保留一个刷新钮（见 settings/index.tsx） */}
        {!hideRefresh && (
          <button
            type="button"
            className="ms-btn"
            data-testid="logs-refresh-btn"
            disabled={loading || isBusy}
            aria-label={loading ? tr('cfg.wsLoading') : undefined}
            onClick={() => void onRefreshStatus()}
          >
            {loading ? <span className="ms-spinner" aria-hidden="true" /> : tr('cfg.wsRefresh')}
          </button>
        )}
      </div>

      <div className="ms-muted-text ms-settings-desc">
        {descLead}
        {descMore && (
          <details className="ms-settings-more" data-testid="logs-desc-more">
            <summary>{tr('cfg.more')}</summary>
            <span>{descMore}</span>
          </details>
        )}
      </div>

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
        // 3-25i：首次读取用骨架，不再出文字卡
        <div className="ms-settings-skeleton" role="status" aria-label={tr('cfg.wsLoading')} data-testid="logs-status-skeleton">
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w50" />
          </div>
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w75" />
          </div>
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w75" />
          </div>
        </div>
      ) : (
      <div className="ms-logs-box" data-testid="logs-status-card">
        <div className="ms-chip-row ms-settings-chips">
          <span className={`ms-pixel-chip ${enabled ? 'is-ready' : ''}`} data-testid="logs-switch-state">
            {enabled ? tr('cfg.dbgSwitchOn') : tr('cfg.dbgSwitchOff')}
          </span>
          <span className="ms-pixel-chip" data-testid="logs-level">
            {isZh ? '级别' : 'Level'}: {status?.level ?? '--'}
          </span>
          <span className="ms-pixel-chip" data-testid="logs-file-count">
            {isZh ? '文件数' : 'Files'}: {status ? status.fileCount : '--'}
          </span>
        </div>
        <div className="ms-logs-dir-row">
          <span className="ms-logs-dir-label">
            {isZh ? '日志目录：' : 'Log directory: '}
          </span>
          <span className="ms-logs-path" data-testid="logs-dir-path">
            {status?.logDir ?? '--'}
          </span>
        </div>
      </div>
      )}

      <div className="ms-action-row ms-logs-actions">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          className={`ms-btn ${enabled ? 'is-active' : ''}`}
          data-testid="logs-switch-btn"
          disabled={isBusy}
          onClick={() => void onToggleSwitch()}
        >
          {busyAction === 'switch'
            ? (isZh ? '切换中…' : 'Switching…')
            : (isZh ? `详细诊断日志：${enabled ? '开' : '关'}` : `Detailed Logs: ${enabled ? 'ON' : 'OFF'}`)}
        </button>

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
    </section>
  )
}
