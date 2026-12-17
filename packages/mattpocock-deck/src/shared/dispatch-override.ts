/**
 * src/shared/dispatch-override.ts —— 单工作区派发覆写解析、序列化与 LRU-64 淘汰（Spec §8.1）
 *
 * 键名规则：`matt-deck:dispatch:ws:<wsHash16>`（由 `pref-keys.ts` 的 `dispatchOverridePrefKey` 产出）。
 * 值形状：JSON `{ workspacePath, defaultMode?, agent?, autoFocus?, baseBranch?, updatedAt }`。
 * 上限：64 个工作区（按 `updatedAt` 最旧淘汰，永不淘汰刚写入的键）。
 * 零 Node 依赖，引擎与面板均可直接导入。
 */

export const DISPATCH_OVERRIDE_PREF_PREFIX = 'matt-deck:dispatch:ws:'
export const DISPATCH_OVERRIDE_LRU_CAP = 64

export type DispatchDefaultMode = 'auto' | 'new-terminal' | 'ticket-worktree'

export interface WorkspaceDispatchOverride {
  workspacePath: string
  defaultMode?: DispatchDefaultMode
  agent?: string
  autoFocus?: boolean
  baseBranch?: string
  updatedAt: number
}

function isDispatchMode(value: unknown): value is DispatchDefaultMode {
  return value === 'auto' || value === 'new-terminal' || value === 'ticket-worktree'
}

export function isDispatchOverridePrefKey(key: unknown): key is string {
  return typeof key === 'string' && key.startsWith(DISPATCH_OVERRIDE_PREF_PREFIX) && key.length > DISPATCH_OVERRIDE_PREF_PREFIX.length
}

/** 解析单条工作区派发覆写（接受 JSON 字符串或已解析对象）；不合法返回 null。 */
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
  if (typeof rec.agent === 'string' && rec.agent.trim() !== '') out.agent = rec.agent.trim()
  if (typeof rec.autoFocus === 'boolean') out.autoFocus = rec.autoFocus
  if (typeof rec.baseBranch === 'string' && rec.baseBranch.trim() !== '') out.baseBranch = rec.baseBranch.trim()
  return out
}

export function serializeWorkspaceDispatchOverride(override: WorkspaceDispatchOverride): string {
  const clean: WorkspaceDispatchOverride = {
    workspacePath: override.workspacePath.trim(),
    ...(override.defaultMode ? { defaultMode: override.defaultMode } : {}),
    ...(typeof override.agent === 'string' && override.agent.trim() ? { agent: override.agent.trim() } : {}),
    ...(typeof override.autoFocus === 'boolean' ? { autoFocus: override.autoFocus } : {}),
    ...(typeof override.baseBranch === 'string' && override.baseBranch.trim() ? { baseBranch: override.baseBranch.trim() } : {}),
    updatedAt: Number.isFinite(override.updatedAt) && override.updatedAt >= 0 ? Math.floor(override.updatedAt) : Date.now(),
  }
  return JSON.stringify(clean)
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
