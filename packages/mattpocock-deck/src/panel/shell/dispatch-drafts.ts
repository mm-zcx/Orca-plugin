/**
 * src/panel/shell/dispatch-drafts.ts —— Confirm Dispatch 派发草稿防丢与跨工作区严格隔离（Spec §4.8）
 *
 * 维护内存 `Map<DraftKey, DispatchDraft>` + `sessionStorage` 备份：
 *   - 键：`${canonicalWorkspaceKey}::${actionKey}`
 *   - 同工作区内关闭 Confirm Dispatch / 按 Esc / 切换主题 / 切换 Tab 均保留草稿；
 *   - 派发成功后立即删除对应 `(workspaceKey, actionKey)`；
 *   - 跨工作区严格按 `canonicalWorkspaceKey` 全等隔离（绝不做前缀匹配，`/repo/a` 与 `/repo/a-2` 完全独立）。
 */
import type { DeliverMode } from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { canonicalizeWorkspaceCwd } from '../state/store.js'

export const DISPATCH_DRAFTS_STORAGE_KEY = 'matt-deck:dispatch-drafts:v1'
const DRAFT_KEY_SEP = '::'

export type DraftDispatchMode = DeliverMode | 'ticket-worktree'

export interface DispatchDraft {
  readonly text: string
  readonly mode: DraftDispatchMode
  readonly agent: string
  readonly terminalId: string
  readonly autoEnter: boolean
  readonly autoFocus: boolean
  readonly baseBranch?: string
  readonly updatedAt: number
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface DispatchDraftStore {
  get(workspaceKey: string, actionKey: string): DispatchDraft | null
  set(workspaceKey: string, actionKey: string, draft: DispatchDraft): void
  delete(workspaceKey: string, actionKey: string): boolean
  has(workspaceKey: string, actionKey: string): boolean
  listForWorkspace(workspaceKey: string): Array<{ readonly actionKey: string; readonly draft: DispatchDraft }>
  clear(): void
  subscribe(listener: () => void): () => void
  getVersion(): number
}

export function normalizeDraftWorkspaceKey(raw: string | null | undefined): string {
  return canonicalizeWorkspaceCwd(raw ?? '')
}

export function makeDraftKey(canonicalWorkspaceKey: string, actionKey: string): string {
  if (!canonicalWorkspaceKey || !actionKey) return ''
  return `${canonicalWorkspaceKey}${DRAFT_KEY_SEP}${actionKey}`
}

function parseDraftEntry(raw: unknown): DispatchDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.text !== 'string') return null
  const mode: DraftDispatchMode = rec.mode === 'type'
    ? 'type'
    : rec.mode === 'ticket-worktree'
      ? 'ticket-worktree'
      : 'launch'
  const agent = typeof rec.agent === 'string' ? rec.agent : ''
  const terminalId = typeof rec.terminalId === 'string' ? rec.terminalId : ''
  const autoEnter = typeof rec.autoEnter === 'boolean' ? rec.autoEnter : true
  const autoFocus = typeof rec.autoFocus === 'boolean' ? rec.autoFocus : true
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now()
  const baseBranch = typeof rec.baseBranch === 'string' && rec.baseBranch.trim() ? rec.baseBranch.trim() : undefined
  return {
    text: rec.text,
    mode,
    agent,
    terminalId,
    autoEnter,
    autoFocus,
    ...(baseBranch ? { baseBranch } : {}),
    updatedAt,
  }
}

function defaultSessionStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage
    }
  } catch {
    // Sandboxed frames or SSR may deny sessionStorage access
  }
  return null
}

export function createDispatchDraftStore(storage?: StorageLike | null): DispatchDraftStore {
  const backing = storage === undefined ? defaultSessionStorage() : storage
  const map = new Map<string, DispatchDraft>()
  const listeners = new Set<() => void>()
  let version = 0

  const hydrate = (): void => {
    if (!backing) return
    try {
      const raw = backing.getItem(DISPATCH_DRAFTS_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (!k.includes(DRAFT_KEY_SEP)) continue
        const draft = parseDraftEntry(v)
        if (draft) map.set(k, draft)
      }
    } catch {
      // Ignore corrupt sessionStorage
    }
  }

  const persist = (): void => {
    if (!backing) return
    try {
      if (map.size === 0) {
        backing.removeItem(DISPATCH_DRAFTS_STORAGE_KEY)
        return
      }
      const obj: Record<string, DispatchDraft> = {}
      for (const [k, v] of map) obj[k] = v
      backing.setItem(DISPATCH_DRAFTS_STORAGE_KEY, JSON.stringify(obj))
    } catch {
      // Ignore quota / security errors
    }
  }

  const emit = (): void => {
    version += 1
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {}
    }
  }

  hydrate()

  return {
    get(workspaceKey, actionKey) {
      const ws = normalizeDraftWorkspaceKey(workspaceKey)
      const key = makeDraftKey(ws, actionKey.trim())
      if (!key) return null
      return map.get(key) ?? null
    },
    set(workspaceKey, actionKey, draft) {
      const ws = normalizeDraftWorkspaceKey(workspaceKey)
      const key = makeDraftKey(ws, actionKey.trim())
      if (!key) return
      map.set(key, { ...draft })
      persist()
      emit()
    },
    delete(workspaceKey, actionKey) {
      const ws = normalizeDraftWorkspaceKey(workspaceKey)
      const key = makeDraftKey(ws, actionKey.trim())
      if (!key) return false
      const deleted = map.delete(key)
      if (deleted) {
        persist()
        emit()
      }
      return deleted
    },
    has(workspaceKey, actionKey) {
      const ws = normalizeDraftWorkspaceKey(workspaceKey)
      const key = makeDraftKey(ws, actionKey.trim())
      return key !== '' && map.has(key)
    },
    listForWorkspace(workspaceKey) {
      const ws = normalizeDraftWorkspaceKey(workspaceKey)
      if (!ws) return []
      const out: Array<{ readonly actionKey: string; readonly draft: DispatchDraft }> = []
      for (const [fullKey, draft] of map) {
        const sepIdx = fullKey.indexOf(DRAFT_KEY_SEP)
        if (sepIdx <= 0) continue
        const entryWs = fullKey.slice(0, sepIdx)
        // Strict exact canonicalWorkspaceKey equality (never startsWith / prefix match!).
        if (entryWs !== ws) continue
        out.push({ actionKey: fullKey.slice(sepIdx + DRAFT_KEY_SEP.length), draft })
      }
      return out
    },
    clear() {
      if (map.size === 0) return
      map.clear()
      persist()
      emit()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getVersion: () => version,
  }
}

export const dispatchDraftStore: DispatchDraftStore = createDispatchDraftStore()
