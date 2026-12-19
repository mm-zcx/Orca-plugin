/**
 * src/panel/features/settings/useSettingsController.ts —— 设置、模板与诊断日志状态编排 Hook（FS-08 / FS-09）
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { PromptTemplateId } from '../../generated/prompt-data.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { PREF_KEY_LOCALE } from '../../state/shared-prefs.js'
import type { LogsBusyAction } from './LogsSection.js'
import {
  buildTemplateResetPatch,
  copyTextSafely,
  DEFAULT_HOST_PLUGIN_SETTINGS,
  executeLogsSaveAsExport,
  extractTemplatesMap,
  LOGS_SAVE_BUFFER_TTL_MS,
  parseHostPluginSettings,
  triggerPendingLogSaveSync,
  type EditableHostSettingKey,
  type HostPluginSettingsSnapshot,
  type LogsExportOutcome,
  type PendingLogSaveBuffer,
  type SaveAsBridgeLike,
} from './settings-utils.js'

interface HostSettingsBridgeLike {
  get(): Promise<Record<string, unknown>>
  set(key: string, value: unknown): Promise<void>
  onDidChange?(listener: (change: { key: string }) => void): { dispose(): void }
}

function resolveSettingsBridge(host: FeatureTabProps['host']): HostSettingsBridgeLike | null {
  const fromHost = host?.settings as unknown as HostSettingsBridgeLike | undefined
  if (fromHost && typeof fromHost.get === 'function') return fromHost
  const fromWin = typeof window !== 'undefined'
    ? (window as Window & { orca?: { settings?: HostSettingsBridgeLike } }).orca?.settings
    : undefined
  if (fromWin && typeof fromWin.get === 'function') return fromWin
  return null
}

function resolveFilesBridge(host: FeatureTabProps['host']): SaveAsBridgeLike | null {
  const fromHost = host?.files as unknown as SaveAsBridgeLike | undefined
  if (fromHost && typeof fromHost.saveAs === 'function') return fromHost
  const fromWin = typeof window !== 'undefined'
    ? (window as Window & { orca?: { files?: SaveAsBridgeLike } }).orca?.files
    : undefined
  if (fromWin && typeof fromWin.saveAs === 'function') return fromWin
  return null
}

function readUserActivationActive(): boolean {
  if (typeof navigator === 'undefined') return true
  const ua = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation
  if (!ua || typeof ua.isActive !== 'boolean') return true
  return ua.isActive
}

export function useSettingsController({
  store,
  api,
  host,
  sync,
  locale,
  tr,
  activeCwd,
  flashToast,
}: Pick<FeatureTabProps, 'store' | 'api' | 'host' | 'sync' | 'locale' | 'tr' | 'activeCwd' | 'flashToast'>) {
  const isZh = locale === 'zh'
  const [busyPrefKey, setBusyPrefKey] = React.useState<string | null>(null)
  const [prefsError, setPrefsError] = React.useState<string | null>(null)

  const settingsBridge = resolveSettingsBridge(host)
  const filesBridge = resolveFilesBridge(host)
  const hostSettingsEditable = Boolean(settingsBridge && typeof settingsBridge.set === 'function')

  const [hostSettings, setHostSettings] = React.useState<HostPluginSettingsSnapshot>(DEFAULT_HOST_PLUGIN_SETTINGS)
  const [busyHostSettingKey, setBusyHostSettingKey] = React.useState<EditableHostSettingKey | null>(null)

  const [settings, setSettings] = React.useState<Record<string, unknown> | null>(null)
  const [settingsLoading, setSettingsLoading] = React.useState(true)
  const [settingsError, setSettingsError] = React.useState<string | null>(null)
  const [savingTplId, setSavingTplId] = React.useState<string | null>(null)

  const [logsStatus, setLogsStatus] = React.useState<LogsStatusData | null>(null)
  const [logsLoading, setLogsLoading] = React.useState(true)
  const [logsError, setLogsError] = React.useState<string | null>(null)
  const [logsBusyAction, setLogsBusyAction] = React.useState<LogsBusyAction>(null)
  const [exportResult, setExportResult] = React.useState<LogsExportData | null>(null)
  const [pendingSave, setPendingSave] = React.useState<PendingLogSaveBuffer | null>(null)
  const [copyFallbackVisible, setCopyFallbackVisible] = React.useState(false)

  const mountedRef = React.useRef(true)
  const pendingSaveRef = React.useRef<PendingLogSaveBuffer | null>(null)
  pendingSaveRef.current = pendingSave
  const pendingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearPendingSaveBuffer = React.useCallback(() => {
    if (pendingTimerRef.current !== null) {
      globalThis.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    pendingSaveRef.current = null
    setPendingSave(null)
  }, [])

  const stagePendingSaveBuffer = React.useCallback((buf: PendingLogSaveBuffer) => {
    if (pendingTimerRef.current !== null) {
      globalThis.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    pendingSaveRef.current = buf
    setPendingSave(buf)
    const delay = Math.max(1_000, buf.expiresAt - Date.now())
    pendingTimerRef.current = globalThis.setTimeout(() => {
      pendingTimerRef.current = null
      if (!mountedRef.current) return
      pendingSaveRef.current = null
      setPendingSave(null)
    }, Math.min(delay, LOGS_SAVE_BUFFER_TTL_MS))
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (pendingTimerRef.current !== null) {
        globalThis.clearTimeout(pendingTimerRef.current)
        pendingTimerRef.current = null
      }
    }
  }, [])

  const loadHostSettings = React.useCallback(async () => {
    const bridge = resolveSettingsBridge(host)
    if (!bridge) return
    try {
      const raw = await bridge.get()
      if (!mountedRef.current) return
      setHostSettings(parseHostPluginSettings(raw))
    } catch {
      // 无桥接或读取异常时保留当前安全默认值
    }
  }, [host])

  React.useEffect(() => {
    void loadHostSettings()
    const bridge = resolveSettingsBridge(host)
    if (!bridge || typeof bridge.onDidChange !== 'function') return
    let sub: { dispose(): void } | null = null
    try {
      sub = bridge.onDidChange(() => {
        void loadHostSettings()
      })
    } catch {}
    return () => {
      try { sub?.dispose() } catch {}
    }
  }, [host, loadHostSettings])

  const loadSettings = React.useCallback(async () => {
    setSettingsLoading(true)
    setSettingsError(null)
    const res = await api.call('deck.settings.get', undefined, {
      workspaceScoped: false,
      domain: 'settings-get',
      abortPreviousInDomain: true,
    })
    if (!mountedRef.current) return
    setSettingsLoading(false)
    if (res.ok) setSettings(res.data.settings)
    else setSettingsError(res.error.message)
  }, [api])

  const loadLogsStatus = React.useCallback(async () => {
    setLogsLoading(true)
    setLogsError(null)
    const res = await api.call('deck.logs.status', undefined, {
      workspaceScoped: false,
      domain: 'logs-status',
      abortPreviousInDomain: true,
    })
    if (!mountedRef.current) return
    setLogsLoading(false)
    if (res.ok) setLogsStatus(res.data)
    else setLogsError(res.error.message)
  }, [api])

  React.useEffect(() => {
    void loadSettings()
    void loadLogsStatus()
  }, [loadSettings, loadLogsStatus])

  const handleUpdatePref = async (key: string, value: string) => {
    setBusyPrefKey(key)
    setPrefsError(null)
    const ok = await sync.updatePref(key, value)
    if (!mountedRef.current) return
    setBusyPrefKey(null)
    if (ok) {
      const nextZh = key === PREF_KEY_LOCALE ? value === 'zh' : isZh
      flashToast(nextZh ? '界面语言已更新' : 'Interface language updated', 'success')
    } else {
      setPrefsError(isZh ? '偏好保存失败' : 'Failed to save preference')
      flashToast(isZh ? '偏好保存失败，请重试' : 'Failed to save preference', 'danger')
    }
  }

  const handleRemovePref = async (key: string) => {
    setBusyPrefKey(key)
    setPrefsError(null)
    const ok = await sync.removePref(key)
    if (!mountedRef.current) return
    setBusyPrefKey(null)
    if (ok) {
      const nextZh = store.getState().view.hostLocale !== 'en'
      flashToast(nextZh ? '已恢复跟随 Orca 语言' : 'Following Orca language', 'success')
    } else {
      setPrefsError(isZh ? '偏好重置失败' : 'Failed to reset preference')
      flashToast(isZh ? '恢复跟随失败，请重试' : 'Failed to reset preference', 'danger')
    }
  }

  const handleSetHostSetting = async <K extends EditableHostSettingKey>(
    key: K,
    value: HostPluginSettingsSnapshot[K],
  ): Promise<boolean> => {
    const bridge = resolveSettingsBridge(host)
    if (!bridge || typeof bridge.set !== 'function') return false
    const prev = hostSettings
    setBusyHostSettingKey(key)
    setHostSettings((cur) => ({ ...cur, [key]: value }))
    try {
      await bridge.set(key, value)
      if (!mountedRef.current) return true
      flashToast(isZh ? '全局默认设置已保存' : 'Global default setting saved', 'success')
      return true
    } catch (err) {
      if (!mountedRef.current) return false
      setHostSettings(prev)
      const msg = err instanceof Error ? err.message : String(err)
      flashToast(
        isZh ? `保存设置失败：${msg}` : `Failed to save setting: ${msg}`,
        'danger',
      )
      return false
    } finally {
      if (mountedRef.current) setBusyHostSettingKey(null)
    }
  }

  const handleSaveTemplate = async (id: PromptTemplateId, nextText: string): Promise<boolean> => {
    setSavingTplId(id)
    setSettingsError(null)
    const res = await api.call(
      'deck.settings.set',
      { patch: { templates: { [id]: nextText } } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    if (!mountedRef.current) return false
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 覆盖已保存` : `Saved override for ${id}`, 'success')
      return true
    }
    setSettingsError(res.error.message)
    flashToast(res.error.message, 'danger')
    return false
  }

  const handleResetTemplate = async (id: PromptTemplateId): Promise<boolean> => {
    setSavingTplId(id)
    setSettingsError(null)
    const resetPatch = buildTemplateResetPatch(id, extractTemplatesMap(settings))
    const res = await api.call(
      'deck.settings.set',
      { patch: { templates: resetPatch } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    if (!mountedRef.current) return false
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 已恢复默认` : `Reset ${id} to default`, 'success')
      return true
    }
    setSettingsError(res.error.message)
    flashToast(res.error.message, 'danger')
    return false
  }

  const handleToggleLogsSwitch = async () => {
    const nextEnabled = !logsStatus?.enabled
    setLogsBusyAction('switch')
    setLogsError(null)
    const res = await api.call('deck.logs.switch.set', { enabled: nextEnabled }, { workspaceScoped: false, domain: 'logs-switch' })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    if (res.ok) {
      const effective = res.data.enabled
      setLogsStatus((prev) => (prev
        ? { ...prev, enabled: effective, level: effective ? 'debug' : 'info' }
        : { enabled: effective, level: effective ? 'debug' : 'info', logDir: '', fileCount: 0 }))
      flashToast(effective ? tr('cfg.dbgSwitchOnToast') : tr('cfg.dbgSwitchOffToast'), 'success')
      void loadLogsStatus()
      void loadSettings()
    } else {
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgSwitchFail'), 'danger')
    }
  }

  const applySaveAsOutcome = React.useCallback((outcome: LogsExportOutcome) => {
    if (outcome.kind === 'saved') {
      clearPendingSaveBuffer()
      setExportResult(null)
      flashToast(
        isZh ? '诊断日志包已保存' : 'Diagnostic log bundle saved',
        'success',
      )
      return
    }
    if (outcome.kind === 'cancelled') {
      setExportResult(null)
      stagePendingSaveBuffer(outcome.pending)
      flashToast(
        isZh
          ? '已取消保存，60 秒内可点击「保存到文件…」重试'
          : 'Save cancelled — click "Save to file…" within 60s to retry',
        'info',
      )
      return
    }
    if (outcome.kind === 'gesture-expired') {
      setExportResult(null)
      stagePendingSaveBuffer(outcome.pending)
      flashToast(
        isZh
          ? '日志包已就绪，请点击「保存到文件…」完成保存'
          : 'Log bundle ready — click "Save to file…" to save',
        'warning',
      )
      return
    }
    // Fallback B: no saveAs / >8 MiB / host saveAs error -> show exportPath card
    clearPendingSaveBuffer()
    setExportResult(outcome.data)
    if (outcome.reason === 'content-omitted') {
      flashToast(
        isZh
          ? '日志包超过 8 MiB，已回落至本地导出路径'
          : 'Log bundle exceeds 8 MiB; saved to local export path',
        'info',
      )
    } else if (outcome.reason === 'save-failed') {
      flashToast(
        isZh
          ? '保存框暂不可用，已回落至本地导出路径'
          : 'Save dialog unavailable; fell back to local export path',
        'warning',
      )
    } else {
      flashToast(tr('cfg.dbgExportOk', { file: outcome.data.exportPath }), 'success')
    }
  }, [clearPendingSaveBuffer, flashToast, isZh, stagePendingSaveBuffer, tr])

  const handleExportLogs = async () => {
    setLogsBusyAction('export')
    setLogsError(null)
    setCopyFallbackVisible(false)
    const exportReq = activeCwd ? { cwd: activeCwd, includeContent: true } : { includeContent: true }
    const res = typeof api.exportLogs === 'function'
      ? await api.exportLogs(exportReq)
      : await api.call('deck.logs.export', exportReq, { workspaceScoped: false, domain: 'logs-export' })
    if (!mountedRef.current) return
    if (!res.ok) {
      setLogsBusyAction(null)
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgExportFail'), 'danger')
      return
    }
    void loadLogsStatus()
    const outcome = await executeLogsSaveAsExport({
      data: res.data,
      filesBridge: resolveFilesBridge(host),
      hasUserActivation: readUserActivationActive(),
    })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    applySaveAsOutcome(outcome)
  }

  /** FS-09 降级 A：零前置 await，在点击回调内同步调 `orca.files.saveAs`。 */
  const handleSavePendingLogs = (): void => {
    const current = pendingSaveRef.current
    if (!current) return
    setLogsBusyAction('export')
    setLogsError(null)
    void triggerPendingLogSaveSync({
      pending: current,
      filesBridge: resolveFilesBridge(host),
    }).then((outcome) => {
      if (!mountedRef.current) return
      setLogsBusyAction(null)
      applySaveAsOutcome(outcome)
    })
  }

  const handleOpenLogsDir = async () => {
    setLogsBusyAction('openDir')
    setLogsError(null)
    const res = await api.call('deck.logs.openDir', undefined, { workspaceScoped: false, domain: 'logs-open-dir' })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    if (res.ok) {
      flashToast(
        res.data.opened
          ? tr('cfg.dbgOpenedDir')
          : (isZh ? `目录路径：${res.data.dirPath}` : `Directory: ${res.data.dirPath}`),
        res.data.opened ? 'success' : 'info',
      )
    } else {
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgOpenDirFail'), 'danger')
    }
  }

  const handleClearLogs = async (): Promise<boolean> => {
    setLogsBusyAction('clear')
    setLogsError(null)
    const res = await api.call('deck.logs.clear', {}, { workspaceScoped: false, domain: 'logs-clear' })
    if (!mountedRef.current) return false
    setLogsBusyAction(null)
    if (res.ok) {
      clearPendingSaveBuffer()
      setExportResult(null)
      setCopyFallbackVisible(false)
      flashToast(
        res.data.removed > 0
          ? (isZh ? `已清理 ${res.data.removed} 个历史日志文件` : `Cleared ${res.data.removed} log files`)
          : tr('cfg.dbgClearEmpty'),
        res.data.removed > 0 ? 'success' : 'info',
      )
      void loadLogsStatus()
      return true
    }
    setLogsError(res.error.message)
    flashToast(tr('cfg.dbgClearFail'), 'danger')
    return false
  }

  const handleCopyExportPath = async (targetPath: string) => {
    let copied = false
    if (host.copyText) {
      copied = await host.copyText(targetPath)
    } else {
      const res = await copyTextSafely(targetPath)
      copied = res.copied
    }
    if (!mountedRef.current) return
    if (copied) {
      setCopyFallbackVisible(false)
      flashToast(tr('cfg.dbgCopied'), 'success')
    } else {
      setCopyFallbackVisible(true)
      flashToast(isZh ? '请手动从下方输入框复制路径' : 'Copy path from the input field below', 'warning')
    }
  }

  return {
    busyPrefKey,
    prefsError,
    hostSettings,
    hostSettingsEditable,
    busyHostSettingKey,
    hasFilesSaveAs: Boolean(filesBridge),
    settings,
    settingsLoading,
    settingsError,
    savingTplId,
    logsStatus,
    logsLoading,
    logsError,
    logsBusyAction,
    exportResult,
    pendingSave,
    copyFallbackVisible,
    loadSettings,
    loadLogsStatus,
    handleUpdatePref,
    handleRemovePref,
    handleSetHostSetting,
    handleSaveTemplate,
    handleResetTemplate,
    handleToggleLogsSwitch,
    handleExportLogs,
    handleSavePendingLogs,
    handleOpenLogsDir,
    handleClearLogs,
    handleCopyExportPath,
  }
}
