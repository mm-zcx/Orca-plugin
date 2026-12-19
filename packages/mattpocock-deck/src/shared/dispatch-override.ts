/**
 * src/shared/dispatch-override.ts —— 单工作区派发覆写解析、序列化、三态合并与 LRU-64 淘汰（Spec §8.1 / FS-07）
 *
 * 键名规则：`matt-deck:dispatch:ws:<wsHash16>`（由 `pref-keys.ts` 的 `dispatchOverridePrefKey` 产出）。
 * 值形状：JSON `{ workspacePath, defaultMode?, agent?, launchSurface?, autoFocus?, baseBranch?, model?, effort?, updatedAt }`。
 * 上限：64 个工作区（按 `updatedAt` 最旧淘汰，永不淘汰刚写入的键）。
 * 零 Node 依赖，引擎与面板均可直接导入。
 */

export const DISPATCH_OVERRIDE_PREF_PREFIX = 'matt-deck:dispatch:ws:'
export const DISPATCH_OVERRIDE_LRU_CAP = 64

export type DispatchDefaultMode = 'auto' | 'new-terminal' | 'ticket-worktree'
export type DispatchLaunchSurface = 'auto' | 'chat' | 'terminal'
export type DispatchEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface WorkspaceDispatchOverride {
  workspacePath: string
  defaultMode?: DispatchDefaultMode
  agent?: string
  launchSurface?: DispatchLaunchSurface
  autoFocus?: boolean
  baseBranch?: string
  model?: string
  effort?: DispatchEffortLevel
  updatedAt: number
}

/**
 * 三态可清除局部更新载荷（FS-07）：
 *   - 字段省略或 `undefined`：保持 `prev` 原值（部分更新不静默清空其他字段）；
 *   - `null` 或空字符串（`trim() === ''`）：显式清除该字段覆写；
 *   - 合法非空值：覆盖写入该字段。
 */
export interface WorkspaceDispatchOverridePatch {
  defaultMode?: DispatchDefaultMode | null | ''
  agent?: string | null
  launchSurface?: DispatchLaunchSurface | null | ''
  autoFocus?: boolean | null
  baseBranch?: string | null
  model?: string | null
  effort?: DispatchEffortLevel | null | ''
}

function isDispatchMode(value: unknown): value is DispatchDefaultMode {
  return value === 'auto' || value === 'new-terminal' || value === 'ticket-worktree'
}

function isLaunchSurface(value: unknown): value is DispatchLaunchSurface {
  return value === 'auto' || value === 'chat' || value === 'terminal'
}

function isEffortLevel(value: unknown): value is DispatchEffortLevel {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function nonEmptyTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

export function isDispatchOverridePrefKey(key: unknown): key is string {
  return typeof key === 'string' && key.startsWith(DISPATCH_OVERRIDE_PREF_PREFIX) && key.length > DISPATCH_OVERRIDE_PREF_PREFIX.length
}

/** 判定覆写对象中 7 个受管字段是否至少存在一个有效覆写值。 */
export function hasManagedDispatchOverrideFields(override: Partial<WorkspaceDispatchOverride> | null | undefined): boolean {
  if (!override) return false
  return (
    override.defaultMode !== undefined
    || override.agent !== undefined
    || override.launchSurface !== undefined
    || override.autoFocus !== undefined
    || override.baseBranch !== undefined
    || override.model !== undefined
    || override.effort !== undefined
  )
}

/** 解析单条工作区派发覆写（接受 JSON 字符串或已解析对象，完整覆盖 7 字段）；不合法返回 null。 */
export function parseWorkspaceDispatchOverride(raw: unknown): WorkspaceDispatchOverride | null {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const rec = obj as Record<string, unknown>
  const workspacePath = typeof rec.workspacePath === 'string' ? rec.workspacePath.trim() : ''
  if (!workspacePath) return null
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt >= 0
    ? Math.floor(rec.updatedAt)
    : 0
  const out: WorkspaceDispatchOverride = { workspacePath, updatedAt }
  if (isDispatchMode(rec.defaultMode)) out.defaultMode = rec.defaultMode
  const agent = nonEmptyTrimmed(rec.agent)
  if (agent) out.agent = agent
  if (isLaunchSurface(rec.launchSurface)) out.launchSurface = rec.launchSurface
  if (typeof rec.autoFocus === 'boolean') out.autoFocus = rec.autoFocus
  const baseBranch = nonEmptyTrimmed(rec.baseBranch)
  if (baseBranch) out.baseBranch = baseBranch
  const model = nonEmptyTrimmed(rec.model)
  if (model) out.model = model
  if (isEffortLevel(rec.effort)) out.effort = rec.effort
  return out
}

export function serializeWorkspaceDispatchOverride(override: WorkspaceDispatchOverride): string {
  const agent = nonEmptyTrimmed(override.agent)
  const baseBranch = nonEmptyTrimmed(override.baseBranch)
  const model = nonEmptyTrimmed(override.model)
  const clean: WorkspaceDispatchOverride = {
    workspacePath: override.workspacePath.trim(),
    ...(isDispatchMode(override.defaultMode) ? { defaultMode: override.defaultMode } : {}),
    ...(agent ? { agent } : {}),
    ...(isLaunchSurface(override.launchSurface) ? { launchSurface: override.launchSurface } : {}),
    ...(typeof override.autoFocus === 'boolean' ? { autoFocus: override.autoFocus } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(model ? { model } : {}),
    ...(isEffortLevel(override.effort) ? { effort: override.effort } : {}),
    updatedAt: Number.isFinite(override.updatedAt) && override.updatedAt >= 0 ? Math.floor(override.updatedAt) : Date.now(),
  }
  return JSON.stringify(clean)
}

/**
 * 三态可清除局部合并纯函数（FS-07）：
 *   - `patch` 某键省略或为 `undefined`：保留 `prev` 原值；
 *   - `patch` 某键为 `null` 或空串：清除该字段；
 *   - `patch` 某键为合法非空值：写入新值；
 *   - 合并后 7 个受管字段全空：返回 `null`（调用方自动删键，绝不留空壳引发顶栏蓝点假阳性）。
 */
export function mergeWorkspaceDispatchOverride(
  prev: WorkspaceDispatchOverride | null | undefined,
  workspacePath: string,
  patch: WorkspaceDispatchOverridePatch | null | undefined,
  now: number = Date.now(),
): WorkspaceDispatchOverride | null {
  const cleanPath = nonEmptyTrimmed(workspacePath) ?? nonEmptyTrimmed(prev?.workspacePath)
  if (!cleanPath) return null

  const p = (patch && typeof patch === 'object' ? patch : {}) as WorkspaceDispatchOverridePatch
  const next: WorkspaceDispatchOverride = {
    workspacePath: cleanPath,
    updatedAt: Number.isFinite(now) && now >= 0 ? Math.floor(now) : Date.now(),
  }

  // 1. defaultMode
  if (p.defaultMode === undefined) {
    if (isDispatchMode(prev?.defaultMode)) next.defaultMode = prev.defaultMode
  } else if (p.defaultMode !== null && p.defaultMode !== '') {
    if (isDispatchMode(p.defaultMode)) next.defaultMode = p.defaultMode
    else if (isDispatchMode(prev?.defaultMode)) next.defaultMode = prev.defaultMode
  }

  // 2. agent
  if (p.agent === undefined) {
    const prevAgent = nonEmptyTrimmed(prev?.agent)
    if (prevAgent) next.agent = prevAgent
  } else if (p.agent !== null) {
    const nextAgent = nonEmptyTrimmed(p.agent)
    if (nextAgent) next.agent = nextAgent
  }

  // 3. launchSurface
  if (p.launchSurface === undefined) {
    if (isLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  } else if (p.launchSurface !== null && p.launchSurface !== '') {
    if (isLaunchSurface(p.launchSurface)) next.launchSurface = p.launchSurface
    else if (isLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  }

  // 4. autoFocus
  if (p.autoFocus === undefined) {
    if (typeof prev?.autoFocus === 'boolean') next.autoFocus = prev.autoFocus
  } else if (typeof p.autoFocus === 'boolean') {
    next.autoFocus = p.autoFocus
  }

  // 5. baseBranch
  if (p.baseBranch === undefined) {
    const prevBranch = nonEmptyTrimmed(prev?.baseBranch)
    if (prevBranch) next.baseBranch = prevBranch
  } else if (p.baseBranch !== null) {
    const nextBranch = nonEmptyTrimmed(p.baseBranch)
    if (nextBranch) next.baseBranch = nextBranch
  }

  // 6. model
  if (p.model === undefined) {
    const prevModel = nonEmptyTrimmed(prev?.model)
    if (prevModel) next.model = prevModel
  } else if (p.model !== null) {
    const nextModel = nonEmptyTrimmed(p.model)
    if (nextModel) next.model = nextModel
  }

  // 7. effort
  if (p.effort === undefined) {
    if (isEffortLevel(prev?.effort)) next.effort = prev.effort
  } else if (p.effort !== null && p.effort !== '') {
    if (isEffortLevel(p.effort)) next.effort = p.effort
    else if (isEffortLevel(prev?.effort)) next.effort = prev.effort
  }

  return hasManagedDispatchOverrideFields(next) ? next : null
}

function updatedAtOfRaw(raw: string): number {
  const parsed = parseWorkspaceDispatchOverride(raw)
  return parsed ? parsed.updatedAt : 0
}

/**
 * 在写入 `key` 之后，按 `updatedAt` 升序淘汰超过 `cap`（默认 64）条的最旧 `matt-deck:dispatch:ws:*` 偏好项。
 * 返回新偏好表与被淘汰的键列表；非覆写键原样保留。
 */
export function applyWorkspaceDispatchOverrideLru(
  prefs: Readonly<Record<string, string>>,
  key: string,
  value: string,
  cap: number = DISPATCH_OVERRIDE_LRU_CAP,
): { next: Record<string, string>; evicted: string[] } {
  const next: Record<string, string> = { ...prefs, [key]: value }
  if (!isDispatchOverridePrefKey(key)) return { next, evicted: [] }
  const limit = Math.max(1, Math.floor(cap))
  const entries: Array<{ key: string; updatedAt: number }> = []
  for (const [k, v] of Object.entries(next)) {
    if (!isDispatchOverridePrefKey(k)) continue
    entries.push({ key: k, updatedAt: updatedAtOfRaw(v) })
  }
  if (entries.length <= limit) return { next, evicted: [] }
  const removable = entries
    .filter((entry) => entry.key !== key)
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const excess = entries.length - limit
  const evicted: string[] = []
  for (let i = 0; i < excess && i < removable.length; i += 1) {
    const victim = removable[i]!
    delete next[victim.key]
    evicted.push(victim.key)
  }
  return { next, evicted }
}
