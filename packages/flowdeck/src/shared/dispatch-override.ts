/**
 * src/shared/dispatch-override.ts — Per-workspace dispatch preset parsing, serialization,
 * three-state partial merge, and LRU-64 eviction (ADR-0008 §3.2).
 *
 * Key format: `flowdeck:ws:<wsHash16>` (from `pref-keys.ts` `dispatchOverridePrefKey`).
 * Pure ES2020 (zero Node built-ins); safe in Worker, engine, and Panel.
 */

import { FLOWDECK_WS_PREF_PREFIX } from './pref-keys.js'
import {
  isLeanCodingLevel,
  type DeliveryMode,
  type LaunchSurface,
  type LeanCodingLevel,
  type WorkspaceIsolation,
} from './config-schema.js'

export const DISPATCH_OVERRIDE_PREF_PREFIX = FLOWDECK_WS_PREF_PREFIX
export const DISPATCH_OVERRIDE_LRU_CAP = 64

export type DispatchDefaultMode = DeliveryMode
export type DispatchLaunchSurface = LaunchSurface
export type DispatchWorkspaceIsolation = WorkspaceIsolation
export type DispatchEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface WorkspaceDispatchOverride {
  workspacePath: string
  smartRouting?: boolean
  leanCoding?: boolean
  leanCodingLevel?: LeanCodingLevel
  deliveryMode?: DispatchDefaultMode
  /** Alias retained for callers reading legacy `defaultMode`. */
  defaultMode?: DispatchDefaultMode
  workspaceIsolation?: DispatchWorkspaceIsolation
  agent?: string
  launchSurface?: DispatchLaunchSurface
  autoFocus?: boolean
  baseBranch?: string
  model?: string
  effort?: DispatchEffortLevel
  updatedAt: number
}

export interface WorkspaceDispatchOverridePatch {
  smartRouting?: boolean | null
  leanCoding?: boolean | null
  leanCodingLevel?: LeanCodingLevel | null | ''
  deliveryMode?: DispatchDefaultMode | null | ''
  defaultMode?: DispatchDefaultMode | null | ''
  workspaceIsolation?: DispatchWorkspaceIsolation | null | ''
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

function isWorkspaceIsolation(value: unknown): value is DispatchWorkspaceIsolation {
  return value === 'current' || value === 'new-child'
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

export function hasManagedDispatchOverrideFields(override: Partial<WorkspaceDispatchOverride> | null | undefined): boolean {
  if (!override) return false
  return (
    override.smartRouting !== undefined
    || override.leanCoding !== undefined
    || override.leanCodingLevel !== undefined
    || override.deliveryMode !== undefined
    || override.defaultMode !== undefined
    || override.workspaceIsolation !== undefined
    || override.agent !== undefined
    || override.launchSurface !== undefined
    || override.autoFocus !== undefined
    || override.baseBranch !== undefined
    || override.model !== undefined
    || override.effort !== undefined
  )
}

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
  if (typeof rec.smartRouting === 'boolean') out.smartRouting = rec.smartRouting
  if (typeof rec.leanCoding === 'boolean') out.leanCoding = rec.leanCoding
  if (isLeanCodingLevel(rec.leanCodingLevel)) out.leanCodingLevel = rec.leanCodingLevel
  const rawMode = rec.deliveryMode ?? rec.defaultMode
  if (isDispatchMode(rawMode)) {
    out.deliveryMode = rawMode
    out.defaultMode = rawMode
  }
  if (isWorkspaceIsolation(rec.workspaceIsolation)) out.workspaceIsolation = rec.workspaceIsolation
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
  const mode = isDispatchMode(override.deliveryMode)
    ? override.deliveryMode
    : (isDispatchMode(override.defaultMode) ? override.defaultMode : undefined)
  const clean: WorkspaceDispatchOverride = {
    workspacePath: override.workspacePath.trim(),
    ...(typeof override.smartRouting === 'boolean' ? { smartRouting: override.smartRouting } : {}),
    ...(typeof override.leanCoding === 'boolean' ? { leanCoding: override.leanCoding } : {}),
    ...(isLeanCodingLevel(override.leanCodingLevel) ? { leanCodingLevel: override.leanCodingLevel } : {}),
    ...(mode ? { deliveryMode: mode } : {}),
    ...(isWorkspaceIsolation(override.workspaceIsolation) ? { workspaceIsolation: override.workspaceIsolation } : {}),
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

  if (p.smartRouting === undefined) {
    if (typeof prev?.smartRouting === 'boolean') next.smartRouting = prev.smartRouting
  } else if (typeof p.smartRouting === 'boolean') {
    next.smartRouting = p.smartRouting
  }

  if (p.leanCoding === undefined) {
    if (typeof prev?.leanCoding === 'boolean') next.leanCoding = prev.leanCoding
  } else if (typeof p.leanCoding === 'boolean') {
    next.leanCoding = p.leanCoding
  }

  if (p.leanCodingLevel === undefined) {
    if (isLeanCodingLevel(prev?.leanCodingLevel)) next.leanCodingLevel = prev.leanCodingLevel
  } else if (p.leanCodingLevel !== null && p.leanCodingLevel !== '') {
    if (isLeanCodingLevel(p.leanCodingLevel)) next.leanCodingLevel = p.leanCodingLevel
    else if (isLeanCodingLevel(prev?.leanCodingLevel)) next.leanCodingLevel = prev.leanCodingLevel
  }

  const patchMode = p.deliveryMode !== undefined ? p.deliveryMode : p.defaultMode
  const prevMode = prev?.deliveryMode ?? prev?.defaultMode
  if (patchMode === undefined) {
    if (isDispatchMode(prevMode)) {
      next.deliveryMode = prevMode
      next.defaultMode = prevMode
    }
  } else if (patchMode !== null && patchMode !== '') {
    if (isDispatchMode(patchMode)) {
      next.deliveryMode = patchMode
      next.defaultMode = patchMode
    } else if (isDispatchMode(prevMode)) {
      next.deliveryMode = prevMode
      next.defaultMode = prevMode
    }
  }

  if (p.workspaceIsolation === undefined) {
    if (isWorkspaceIsolation(prev?.workspaceIsolation)) next.workspaceIsolation = prev.workspaceIsolation
  } else if (p.workspaceIsolation !== null && p.workspaceIsolation !== '') {
    if (isWorkspaceIsolation(p.workspaceIsolation)) next.workspaceIsolation = p.workspaceIsolation
    else if (isWorkspaceIsolation(prev?.workspaceIsolation)) next.workspaceIsolation = prev.workspaceIsolation
  }

  if (p.agent === undefined) {
    const prevAgent = nonEmptyTrimmed(prev?.agent)
    if (prevAgent) next.agent = prevAgent
  } else if (p.agent !== null) {
    const nextAgent = nonEmptyTrimmed(p.agent)
    if (nextAgent) next.agent = nextAgent
  }

  if (p.launchSurface === undefined) {
    if (isLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  } else if (p.launchSurface !== null && p.launchSurface !== '') {
    if (isLaunchSurface(p.launchSurface)) next.launchSurface = p.launchSurface
    else if (isLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  }

  if (p.autoFocus === undefined) {
    if (typeof prev?.autoFocus === 'boolean') next.autoFocus = prev.autoFocus
  } else if (typeof p.autoFocus === 'boolean') {
    next.autoFocus = p.autoFocus
  }

  if (p.baseBranch === undefined) {
    const prevBranch = nonEmptyTrimmed(prev?.baseBranch)
    if (prevBranch) next.baseBranch = prevBranch
  } else if (p.baseBranch !== null) {
    const nextBranch = nonEmptyTrimmed(p.baseBranch)
    if (nextBranch) next.baseBranch = nextBranch
  }

  if (p.model === undefined) {
    const prevModel = nonEmptyTrimmed(prev?.model)
    if (prevModel) next.model = prevModel
  } else if (p.model !== null) {
    const nextModel = nonEmptyTrimmed(p.model)
    if (nextModel) next.model = nextModel
  }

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
