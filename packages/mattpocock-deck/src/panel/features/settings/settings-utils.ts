/**
 * src/panel/features/settings/settings-utils.ts —— 设置、动作模板与诊断日志辅助工具（FS-08 / FS-09）
 *
 * 严格保持纯前端浏览器侧实现：零 Node 内置模块、零 localStorage、仅使用可剥离 TypeScript。
 */

import type {
  DeliveryModeSetting,
  LaunchSurfaceSetting,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import type { LogsExportData } from '../../../shared/api-contract/index.js'
import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../state/shared-prefs.js'

export type TemplateFamilyFilter = 'overridden' | 'actions' | 'all'

export const LOGS_SAVE_BUFFER_TTL_MS = 60_000

export interface HostPluginSettingsSnapshot {
  readonly defaultAgent: string
  readonly launchSurface: LaunchSurfaceSetting
  readonly defaultDeliveryMode: DeliveryModeSetting
  readonly dispatchAutoFocus: boolean
  readonly notificationsEnabled: boolean
  readonly dataDir: string
  readonly defaultModel: string
  readonly defaultEffort: string
  readonly deliveryAutoEnter: boolean
}

export const DEFAULT_HOST_PLUGIN_SETTINGS: HostPluginSettingsSnapshot = Object.freeze({
  defaultAgent: 'claude',
  launchSurface: 'auto',
  defaultDeliveryMode: 'auto',
  dispatchAutoFocus: true,
  notificationsEnabled: true,
  dataDir: '',
  defaultModel: '',
  defaultEffort: '',
  deliveryAutoEnter: true,
})

export type EditableHostSettingKey =
  | 'launchSurface'
  | 'defaultDeliveryMode'
  | 'dispatchAutoFocus'
  | 'notificationsEnabled'

export function parseHostPluginSettings(raw: Record<string, unknown> | null | undefined): HostPluginSettingsSnapshot {
  if (!raw || typeof raw !== 'object') return DEFAULT_HOST_PLUGIN_SETTINGS
  const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v.trim() : fallback)
  const rawSurface = str(raw.launchSurface, 'auto')
  const launchSurface: LaunchSurfaceSetting =
    rawSurface === 'chat' || rawSurface === 'terminal' || rawSurface === 'auto' ? rawSurface : 'auto'
  const rawMode = str(raw.defaultDeliveryMode, 'auto')
  const defaultDeliveryMode: DeliveryModeSetting =
    rawMode === 'new-terminal' || rawMode === 'ticket-worktree' || rawMode === 'auto'
      ? rawMode
      : rawMode === 'launch'
        ? 'new-terminal'
        : 'auto'
  return {
    defaultAgent: str(raw.defaultAgent, 'claude') || 'claude',
    launchSurface,
    defaultDeliveryMode,
    dispatchAutoFocus: typeof raw.dispatchAutoFocus === 'boolean' ? raw.dispatchAutoFocus : true,
    notificationsEnabled: typeof raw.notificationsEnabled === 'boolean' ? raw.notificationsEnabled : true,
    dataDir: str(raw.dataDir, ''),
    defaultModel: str(raw.defaultModel, ''),
    defaultEffort: str(raw.defaultEffort, ''),
    deliveryAutoEnter: typeof raw.deliveryAutoEnter === 'boolean' ? raw.deliveryAutoEnter : true,
  }
}

export interface PendingLogSaveBuffer {
  readonly content: string
  readonly suggestedName: string
  readonly sizeBytes: number
  readonly exportPath: string
  readonly expiresAt: number
}

export interface SaveAsBridgeLike {
  saveAs(options: {
    suggestedName?: string
    mimeType?: string
    data: string | ArrayBuffer | ArrayBufferView
  }): Promise<{ status: 'saved' | 'cancelled' }>
}

export type LogsExportOutcome =
  | { readonly kind: 'saved'; readonly suggestedName: string; readonly sizeBytes: number }
  | { readonly kind: 'cancelled'; readonly pending: PendingLogSaveBuffer }
  | { readonly kind: 'gesture-expired'; readonly pending: PendingLogSaveBuffer }
  | { readonly kind: 'fallback'; readonly data: LogsExportData; readonly reason: 'no-bridge' | 'content-omitted' | 'save-failed'; readonly errorMessage?: string }

const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/

export function safeSuggestedLogName(raw: string | undefined | null): string {
  const clean = typeof raw === 'string' ? raw.trim() : ''
  if (clean && SAFE_FILENAME_RE.test(clean) && !clean.includes('..')) return clean
  return 'mattpocock-deck-diagnostics.log'
}

export function isGestureExpiredError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as { code?: unknown; message?: unknown }
  if (rec.code === 'not_permitted') return true
  const msg = typeof rec.message === 'string' ? rec.message : ''
  return /not_permitted|user activation|gesture/i.test(msg)
}

/**
 * FS-09：零权限 `orca.files.saveAs` 一步日志保存与三级降级纯协调器（可直接单测）。
 */
export async function executeLogsSaveAsExport(opts: {
  readonly data: LogsExportData
  readonly filesBridge: SaveAsBridgeLike | null | undefined
  readonly hasUserActivation?: boolean
  readonly now?: () => number
  readonly ttlMs?: number
}): Promise<LogsExportOutcome> {
  const { data, filesBridge } = opts
  const nowFn = opts.now ?? (() => Date.now())
  const ttlMs = opts.ttlMs ?? LOGS_SAVE_BUFFER_TTL_MS

  if (data.contentOmitted === true) {
    return { kind: 'fallback', data, reason: 'content-omitted' }
  }
  if (!filesBridge || typeof filesBridge.saveAs !== 'function' || typeof data.content !== 'string' || data.content.length === 0) {
    return { kind: 'fallback', data, reason: 'no-bridge' }
  }

  const suggestedName = safeSuggestedLogName(data.suggestedName)
  const makePending = (): PendingLogSaveBuffer => ({
    content: data.content!,
    suggestedName,
    sizeBytes: data.sizeBytes,
    exportPath: data.exportPath,
    expiresAt: nowFn() + ttlMs,
  })

  if (opts.hasUserActivation === false) {
    return { kind: 'gesture-expired', pending: makePending() }
  }

  try {
    const res = await filesBridge.saveAs({
      suggestedName,
      mimeType: 'text/plain;charset=utf-8',
      data: data.content,
    })
    if (res?.status === 'saved') {
      return { kind: 'saved', suggestedName, sizeBytes: data.sizeBytes }
    }
    return { kind: 'cancelled', pending: makePending() }
  } catch (err) {
    if (isGestureExpiredError(err)) {
      return { kind: 'gesture-expired', pending: makePending() }
    }
    const msg = err instanceof Error ? err.message : String(err)
    return { kind: 'fallback', data, reason: 'save-failed', errorMessage: msg }
  }
}

/**
 * FS-09 降级 A：二次点击「保存到文件…」时在点击手势内**同步**调用 `filesBridge.saveAs`（零前置 await）。
 */
export function triggerPendingLogSaveSync(opts: {
  readonly pending: PendingLogSaveBuffer
  readonly filesBridge: SaveAsBridgeLike | null | undefined
  readonly now?: () => number
}): Promise<LogsExportOutcome> {
  const { pending, filesBridge } = opts
  const nowFn = opts.now ?? (() => Date.now())
  const fallbackData: LogsExportData = {
    exportPath: pending.exportPath,
    sizeBytes: pending.sizeBytes,
    suggestedName: pending.suggestedName,
  }
  if (!filesBridge || typeof filesBridge.saveAs !== 'function' || nowFn() >= pending.expiresAt) {
    return Promise.resolve({ kind: 'fallback', data: fallbackData, reason: 'no-bridge' })
  }
  // 必须零 await 同步调用 saveAs，确保原生保存框拿到有效用户手势
  let promise: Promise<{ status: 'saved' | 'cancelled' }>
  try {
    promise = filesBridge.saveAs({
      suggestedName: pending.suggestedName,
      mimeType: 'text/plain;charset=utf-8',
      data: pending.content,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return Promise.resolve({ kind: 'fallback', data: fallbackData, reason: 'save-failed', errorMessage: msg })
  }
  return promise.then(
    (res): LogsExportOutcome => {
      if (res?.status === 'saved') {
        return { kind: 'saved', suggestedName: pending.suggestedName, sizeBytes: pending.sizeBytes }
      }
      return { kind: 'cancelled', pending }
    },
    (err: unknown): LogsExportOutcome => {
      const msg = err instanceof Error ? err.message : String(err)
      return { kind: 'fallback', data: fallbackData, reason: 'save-failed', errorMessage: msg }
    },
  )
}

export interface TemplateMetaInfo {
  readonly id: PromptTemplateId
  readonly family: 'actions' | 'map' | 'creation' | 'workspace'
  readonly zhLabel: string
  readonly enLabel: string
}

const TEMPLATE_META_LIST: ReadonlyArray<TemplateMetaInfo> = [
  { id: 'tpl.diagnose', family: 'actions', zhLabel: '诊断动作', enLabel: 'Diagnose action' },
  { id: 'tpl.fix', family: 'actions', zhLabel: '修复动作', enLabel: 'Fix action' },
  { id: 'tpl.implement', family: 'actions', zhLabel: '实施动作', enLabel: 'Implement action' },
  { id: 'tpl.discuss', family: 'actions', zhLabel: '讨论动作', enLabel: 'Discuss action' },
  { id: 'tpl.research', family: 'actions', zhLabel: '研究动作', enLabel: 'Research action' },
  { id: 'tpl.prototype', family: 'actions', zhLabel: '原型动作', enLabel: 'Prototype action' },
  { id: 'tpl.execute', family: 'actions', zhLabel: '执行动作', enLabel: 'Execute action' },
  { id: 'tpl.takeover', family: 'actions', zhLabel: '接手动作', enLabel: 'Takeover action' },
  { id: 'tpl.supplement', family: 'actions', zhLabel: '补充动作', enLabel: 'Supplement action' },
  { id: 'tpl.handoff1', family: 'actions', zhLabel: '生成交接文档', enLabel: 'Create handoff' },
  { id: 'tpl.handoff2', family: 'actions', zhLabel: '读取交接续做', enLabel: 'Resume handoff' },
  { id: 'fixate', family: 'actions', zhLabel: '思维对齐沉淀', enLabel: 'Alignment & consolidate' },
  { id: 'mapExecute', family: 'map', zhLabel: '推进探索地图', enLabel: 'Advance map' },
  { id: 'mapInspect', family: 'map', zhLabel: '排查地图子议题', enLabel: 'Inspect map wiring' },
  { id: 'complete', family: 'map', zhLabel: '地图完成核对', enLabel: 'Map completion check' },
  { id: 'healthCheck', family: 'map', zhLabel: '仓库开放票体检', enLabel: 'Open ticket health check' },
  { id: 'specExecute', family: 'map', zhLabel: '执行规格单', enLabel: 'Execute spec' },
  { id: 'specSplit', family: 'map', zhLabel: '拆解规格单', enLabel: 'Split spec' },
  { id: 'specComplete', family: 'map', zhLabel: '规格完成核对', enLabel: 'Spec completion check' },
  { id: 'newWayfinder', family: 'creation', zhLabel: '新建探索需求', enLabel: 'New requirement' },
  { id: 'newSpec', family: 'creation', zhLabel: '讨论新规格', enLabel: 'Discuss new spec' },
  { id: 'newBugWayfinder', family: 'creation', zhLabel: '新建缺陷单', enLabel: 'New bug ticket' },
  { id: 'setupRun', family: 'workspace', zhLabel: '初始化工作区', enLabel: 'Setup workspace' },
  { id: 'switchAlign', family: 'workspace', zhLabel: '对齐后端变更', enLabel: 'Align backend switch' },
  { id: 'switchLayout', family: 'workspace', zhLabel: '对齐域文档布局', enLabel: 'Align doc layout' },
  { id: 'installSkills', family: 'workspace', zhLabel: '安装技能套件', enLabel: 'Install skills suite' },
  { id: 'installSkillsFix', family: 'workspace', zhLabel: '技能缺失提示', enLabel: 'Missing skills hint' },
]

const TEMPLATE_META_MAP: ReadonlyMap<PromptTemplateId, TemplateMetaInfo> = new Map(
  TEMPLATE_META_LIST.map((item) => [item.id, item]),
)

/** 返回排序后的模板 ID 列表（核心动作模板排在最前，不遗漏 PROMPT_TEMPLATE_DATA 任何新增键）。 */
export function getOrderedTemplateIds(): PromptTemplateId[] {
  const known = TEMPLATE_META_LIST.map((item) => item.id).filter((id) =>
    Object.prototype.hasOwnProperty.call(PROMPT_TEMPLATE_DATA, id),
  )
  const extra = (Object.keys(PROMPT_TEMPLATE_DATA) as PromptTemplateId[]).filter(
    (id) => !TEMPLATE_META_MAP.has(id),
  )
  return [...known, ...extra]
}

export function getTemplateDisplayMeta(id: PromptTemplateId, locale: LocaleCode): {
  readonly title: string
  readonly family: TemplateMetaInfo['family']
} {
  const meta = TEMPLATE_META_MAP.get(id)
  if (!meta) {
    return {
      title: id,
      family: id.startsWith('tpl.') ? 'actions' : 'workspace',
    }
  }
  return {
    title: locale === 'zh' ? meta.zhLabel : meta.enLabel,
    family: meta.family,
  }
}

export function extractTemplatesMap(settings: Record<string, unknown> | null): Record<string, string> {
  if (!settings || typeof settings !== 'object') return {}
  const raw = settings.templates
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      out[k] = v
    }
  }
  return out
}

/**
 * 读取模板覆盖文本：优先匹配精确模板 ID（如 tpl.diagnose），
 * 兼容旧版不带 `tpl.` 前缀的键名（如 diagnose）。
 */
export function resolveTemplateOverride(
  overrides: Readonly<Record<string, string>>,
  id: PromptTemplateId,
): string | null {
  if (Object.prototype.hasOwnProperty.call(overrides, id) && overrides[id]) {
    return overrides[id]
  }
  if (id.startsWith('tpl.')) {
    const legacyKey = id.slice(4)
    if (Object.prototype.hasOwnProperty.call(overrides, legacyKey) && overrides[legacyKey]) {
      return overrides[legacyKey]
    }
  }
  return null
}

/** 构造用于恢复默认模板的补丁（同时清理新键与兼容旧键）。 */
export function buildTemplateResetPatch(
  id: PromptTemplateId,
  overrides: Readonly<Record<string, string>>,
): Record<string, null> {
  const patch: Record<string, null> = { [id]: null }
  if (id.startsWith('tpl.')) {
    const legacyKey = id.slice(4)
    if (Object.prototype.hasOwnProperty.call(overrides, legacyKey)) {
      patch[legacyKey] = null
    }
  }
  return patch
}

export function formatBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return '0 B'
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
}

export interface CopyResult {
  readonly copied: boolean
  readonly reason: 'clipboard' | 'fallback-needed'
}

export async function copyTextSafely(text: string): Promise<CopyResult> {
  try {
    if (
      typeof navigator !== 'undefined'
      && navigator.clipboard
      && typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text)
      return { copied: true, reason: 'clipboard' }
    }
  } catch {
    // 沙箱内剪贴板不可用时走下方显式兜底提示，不抛出异常
  }
  return { copied: false, reason: 'fallback-needed' }
}
