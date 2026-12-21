/**
 * src/shared/config-schema.ts — Unified `<dataDir>/config.json` v1 schema and types (ADR-0008 §3.2).
 *
 * Pure ES2020 module (zero Node built-ins) shared across Worker, Smart Routing core,
 * Migration, MCP server, and Panel UI.
 */

import {
  DEFAULT_LEAN_CODING_LEVEL,
  isLeanCodingLevel,
  LEAN_CODING_LEVELS,
  type FlowDeckLeanCodingConfig,
  type LeanCodingLevel,
} from './lean-coding-types.js'

export {
  DEFAULT_LEAN_CODING_LEVEL,
  isLeanCodingLevel,
  LEAN_CODING_LEVELS,
  type FlowDeckLeanCodingConfig,
  type LeanCodingLevel,
}

export const FLOWDECK_CONFIG_VERSION = 1 as const

export type LaunchSurface = 'auto' | 'chat' | 'terminal'
export type DeliveryMode = 'auto' | 'new-terminal' | 'ticket-worktree'
export type WorkspaceIsolation = 'current' | 'new-child'
export type OverflowPolicy = 'spillover' | 'serial'
export type TrackId = 'deep' | 'balanced' | 'execution'

export const TRACK_IDS: readonly TrackId[] = Object.freeze(['deep', 'balanced', 'execution'])
export const LAUNCH_SURFACES: readonly LaunchSurface[] = Object.freeze(['auto', 'chat', 'terminal'])
export const DELIVERY_MODES: readonly DeliveryMode[] = Object.freeze(['auto', 'new-terminal', 'ticket-worktree'])
export const WORKSPACE_ISOLATIONS: readonly WorkspaceIsolation[] = Object.freeze(['current', 'new-child'])
export const OVERFLOW_POLICIES: readonly OverflowPolicy[] = Object.freeze(['spillover', 'serial'])

export const MAX_FALLBACK_HOPS = 4
export const MAX_EXTRA_FALLBACKS = 3

export interface FallbackHop {
  agent: string
  model: string
  effort: string
}

export interface TrackProfile {
  agent: string | 'inherit'
  model: string | 'auto' | 'inherit'
  effort: string | 'auto' | 'inherit'
  workspaceIsolation: WorkspaceIsolation | 'inherit'
  fallbacks: FallbackHop[]
}

export interface RoleOverride {
  track?: TrackId
  agent?: string
  model?: string
  effort?: string
  workspaceIsolation?: WorkspaceIsolation
  fallbacks?: FallbackHop[]
}

export interface AgentPolicy {
  fallbacks: FallbackHop[]
  maxConcurrent: number | null
  overflowPolicy?: OverflowPolicy
}

export interface PromptSource {
  id: string
  mode: 'snapshot' | 'link'
  enabled: boolean
  path?: string
  snapshotDir?: string
  label?: string
  namespace?: string
}

export interface FlowDeckModulesConfig {
  /** Single master switch for 3-track routing, 4-hop failover, concurrency spillover, cooldowns & Role Roster. */
  smartRouting: boolean
  /** Opt-in toggle for Lean Coding Module (L1–L4 Ponytail integration, defaults to false, ADR-0011). */
  leanCoding?: boolean
}

export interface FlowDeckDispatchConfig {
  agent: string
  model: string
  effort: string
  launchSurface: LaunchSurface
  deliveryMode: DeliveryMode
  workspaceIsolation: WorkspaceIsolation
}

export interface FlowDeckConcurrencyConfig {
  overflowPolicy: OverflowPolicy
  countWaitingAsActive: boolean
}

export interface FlowDeckRoutingConfig {
  autoInitialized: boolean
  tracks: Record<TrackId, TrackProfile>
  divisions: Record<string, TrackId>
  agents: Record<string, RoleOverride>
  agentPolicies: Record<string, AgentPolicy>
  concurrency: FlowDeckConcurrencyConfig
}

export interface FlowDeckPromptsConfig {
  fallbackMode: 'always-include'
  sources: PromptSource[]
}

export interface FlowDeckConfigV1 {
  version: 1
  modules: FlowDeckModulesConfig
  leanCoding?: FlowDeckLeanCodingConfig
  dispatch: FlowDeckDispatchConfig
  routing: FlowDeckRoutingConfig
  prompts: FlowDeckPromptsConfig
}

export interface WorkspaceDispatchPresetV1 {
  workspacePath: string
  smartRouting?: boolean
  leanCoding?: boolean
  leanCodingLevel?: LeanCodingLevel
  agent?: string
  model?: string
  effort?: string
  launchSurface?: LaunchSurface
  deliveryMode?: DeliveryMode
  workspaceIsolation?: WorkspaceIsolation
  autoFocus?: boolean
  baseBranch?: string
  updatedAt: number
}

export function createDefaultTrackProfile(): TrackProfile {
  return {
    agent: 'inherit',
    model: 'inherit',
    effort: 'inherit',
    workspaceIsolation: 'inherit',
    fallbacks: [],
  }
}

export function createDefaultFlowDeckConfigV1(): FlowDeckConfigV1 {
  return {
    version: FLOWDECK_CONFIG_VERSION,
    modules: {
      smartRouting: true,
      leanCoding: false,
    },
    leanCoding: {
      defaultLevel: DEFAULT_LEAN_CODING_LEVEL,
      bandBridge: false,
    },
    dispatch: {
      agent: '',
      model: '',
      effort: '',
      launchSurface: 'auto',
      deliveryMode: 'auto',
      workspaceIsolation: 'current',
    },
    routing: {
      autoInitialized: false,
      tracks: {
        deep: createDefaultTrackProfile(),
        balanced: createDefaultTrackProfile(),
        execution: createDefaultTrackProfile(),
      },
      divisions: {},
      agents: {},
      agentPolicies: {},
      concurrency: {
        overflowPolicy: 'spillover',
        countWaitingAsActive: false,
      },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources: [],
    },
  }
}

export function isTrackId(value: unknown): value is TrackId {
  return value === 'deep' || value === 'balanced' || value === 'execution'
}

export function isLaunchSurface(value: unknown): value is LaunchSurface {
  return value === 'auto' || value === 'chat' || value === 'terminal'
}

export function isDeliveryMode(value: unknown): value is DeliveryMode {
  return value === 'auto' || value === 'new-terminal' || value === 'ticket-worktree'
}

export function isWorkspaceIsolation(value: unknown): value is WorkspaceIsolation {
  return value === 'current' || value === 'new-child'
}

export function isOverflowPolicy(value: unknown): value is OverflowPolicy {
  return value === 'spillover' || value === 'serial'
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeFallbackHops(raw: unknown, maxCount: number = MAX_EXTRA_FALLBACKS): FallbackHop[] {
  if (!Array.isArray(raw)) return []
  const out: FallbackHop[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const agent = trimString(item.agent).toLowerCase()
    if (!agent) continue
    const model = trimString(item.model) || 'auto'
    const effort = trimString(item.effort) || 'auto'
    const key = `${agent}::${model}::${effort}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ agent, model, effort })
    if (out.length >= maxCount) break
  }
  return out
}

export function normalizeTrackProfile(raw: unknown): TrackProfile {
  const base = createDefaultTrackProfile()
  if (!isPlainObject(raw)) return base
  const agent = trimString(raw.agent)
  const model = trimString(raw.model)
  const effort = trimString(raw.effort)
  const isolation = raw.workspaceIsolation ?? raw.worktreeMode
  return {
    agent: agent || 'inherit',
    model: model || 'inherit',
    effort: effort || 'inherit',
    workspaceIsolation: isolation === 'inherit' || isWorkspaceIsolation(isolation) ? isolation : 'inherit',
    fallbacks: normalizeFallbackHops(raw.fallbacks, MAX_EXTRA_FALLBACKS),
  }
}

export function normalizeAgentPolicy(raw: unknown): AgentPolicy {
  if (!isPlainObject(raw)) {
    return { fallbacks: [], maxConcurrent: null }
  }
  const rawMax = raw.maxConcurrent
  const maxConcurrent =
    typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 1 ? rawMax : null
  const out: AgentPolicy = {
    fallbacks: normalizeFallbackHops(raw.fallbacks, MAX_EXTRA_FALLBACKS),
    maxConcurrent,
  }
  if (isOverflowPolicy(raw.overflowPolicy)) {
    out.overflowPolicy = raw.overflowPolicy
  }
  return out
}

export function normalizePromptSource(raw: unknown): PromptSource | null {
  if (!isPlainObject(raw)) return null
  const id = trimString(raw.id)
  if (!id) return null
  const mode = raw.mode === 'link' ? 'link' : 'snapshot'
  const namespace = trimString(raw.namespace)
  if (namespace.toLowerCase() === 'builtin') return null
  const out: PromptSource = {
    id,
    mode,
    enabled: raw.enabled !== false,
  }
  const p = trimString(raw.path)
  if (p) out.path = p
  const snapshotDir = trimString(raw.snapshotDir)
  if (snapshotDir) out.snapshotDir = snapshotDir
  const label = trimString(raw.label)
  if (label) out.label = label
  if (namespace) out.namespace = namespace
  return out
}

/**
 * Normalizes any unknown JSON object into a valid `FlowDeckConfigV1`.
 * Missing fields fall back deterministically to defaults (`modules.smartRouting = true`).
 */
export function normalizeFlowDeckConfigV1(raw: unknown): FlowDeckConfigV1 {
  const def = createDefaultFlowDeckConfigV1()
  if (!isPlainObject(raw)) return def

  const modulesRaw = isPlainObject(raw.modules) ? raw.modules : {}
  const leanCodingRaw = isPlainObject(raw.leanCoding) ? raw.leanCoding : {}
  const dispatchRaw = isPlainObject(raw.dispatch) ? raw.dispatch : {}
  const routingRaw = isPlainObject(raw.routing) ? raw.routing : {}
  const tracksRaw = isPlainObject(routingRaw.tracks) ? routingRaw.tracks : {}
  const divisionsRaw = isPlainObject(routingRaw.divisions) ? routingRaw.divisions : {}
  const agentsRaw = isPlainObject(routingRaw.agents) ? routingRaw.agents : {}
  const policiesRaw = isPlainObject(routingRaw.agentPolicies) ? routingRaw.agentPolicies : {}
  const concurrencyRaw = isPlainObject(routingRaw.concurrency) ? routingRaw.concurrency : {}
  const promptsRaw = isPlainObject(raw.prompts) ? raw.prompts : {}

  const divisions: Record<string, TrackId> = {}
  for (const [k, v] of Object.entries(divisionsRaw)) {
    const cleanKey = k.trim()
    if (cleanKey && isTrackId(v)) divisions[cleanKey] = v
  }

  const agents: Record<string, RoleOverride> = {}
  for (const [roleKey, overrideVal] of Object.entries(agentsRaw)) {
    const cleanRole = roleKey.trim()
    if (!cleanRole || !isPlainObject(overrideVal)) continue
    const ov: RoleOverride = {}
    if (isTrackId(overrideVal.track)) ov.track = overrideVal.track
    const a = trimString(overrideVal.agent)
    if (a) ov.agent = a
    const m = trimString(overrideVal.model)
    if (m) ov.model = m
    const e = trimString(overrideVal.effort)
    if (e) ov.effort = e
    const iso = overrideVal.workspaceIsolation ?? overrideVal.worktreeMode
    if (isWorkspaceIsolation(iso)) ov.workspaceIsolation = iso
    if (Array.isArray(overrideVal.fallbacks)) {
      ov.fallbacks = normalizeFallbackHops(overrideVal.fallbacks, MAX_EXTRA_FALLBACKS)
    }
    agents[cleanRole] = ov
  }

  const agentPolicies: Record<string, AgentPolicy> = {}
  for (const [agentId, policyVal] of Object.entries(policiesRaw)) {
    const cleanAgent = agentId.trim().toLowerCase()
    if (!cleanAgent) continue
    agentPolicies[cleanAgent] = normalizeAgentPolicy(policyVal)
  }

  const sources: PromptSource[] = []
  if (Array.isArray(promptsRaw.sources)) {
    const seenIds = new Set<string>()
    for (const item of promptsRaw.sources) {
      const normalized = normalizePromptSource(item)
      if (!normalized || seenIds.has(normalized.id)) continue
      seenIds.add(normalized.id)
      sources.push(normalized)
    }
  }

  return {
    version: FLOWDECK_CONFIG_VERSION,
    modules: {
      smartRouting: modulesRaw.smartRouting === false ? false : true,
      leanCoding: modulesRaw.leanCoding === true,
    },
    leanCoding: {
      defaultLevel: isLeanCodingLevel(leanCodingRaw.defaultLevel)
        ? leanCodingRaw.defaultLevel
        : DEFAULT_LEAN_CODING_LEVEL,
      bandBridge: leanCodingRaw.bandBridge === true,
    },
    dispatch: {
      agent: trimString(dispatchRaw.agent),
      model: trimString(dispatchRaw.model),
      effort: trimString(dispatchRaw.effort),
      launchSurface: isLaunchSurface(dispatchRaw.launchSurface) ? dispatchRaw.launchSurface : 'auto',
      deliveryMode: isDeliveryMode(dispatchRaw.deliveryMode) ? dispatchRaw.deliveryMode : 'auto',
      workspaceIsolation: isWorkspaceIsolation(dispatchRaw.workspaceIsolation) ? dispatchRaw.workspaceIsolation : 'current',
    },
    routing: {
      autoInitialized: routingRaw.autoInitialized === true,
      tracks: {
        deep: normalizeTrackProfile(tracksRaw.deep),
        balanced: normalizeTrackProfile(tracksRaw.balanced),
        execution: normalizeTrackProfile(tracksRaw.execution),
      },
      divisions,
      agents,
      agentPolicies,
      concurrency: {
        overflowPolicy: isOverflowPolicy(concurrencyRaw.overflowPolicy) ? concurrencyRaw.overflowPolicy : 'spillover',
        countWaitingAsActive: concurrencyRaw.countWaitingAsActive === true,
      },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources,
    },
  }
}

/**
 * Validates that a parsed JSON value is a structurally valid `FlowDeckConfigV1`.
 * Returns an array of human-readable validation errors (empty when valid).
 */
export function validateFlowDeckConfigV1(raw: unknown): string[] {
  const errors: string[] = []
  if (!isPlainObject(raw)) {
    return ['config must be a JSON object']
  }
  if (raw.version !== FLOWDECK_CONFIG_VERSION) {
    errors.push(`version must be ${FLOWDECK_CONFIG_VERSION}`)
  }
  if (!isPlainObject(raw.modules) || typeof raw.modules.smartRouting !== 'boolean') {
    errors.push('modules.smartRouting must be a boolean')
  } else if (raw.modules.leanCoding !== undefined && typeof raw.modules.leanCoding !== 'boolean') {
    errors.push('modules.leanCoding must be a boolean when provided')
  }
  if (raw.leanCoding !== undefined) {
    if (!isPlainObject(raw.leanCoding)) {
      errors.push('leanCoding must be an object when provided')
    } else {
      if (raw.leanCoding.defaultLevel !== undefined && !isLeanCodingLevel(raw.leanCoding.defaultLevel)) {
        errors.push('leanCoding.defaultLevel must be off | lite | full | ultra')
      }
      if (raw.leanCoding.bandBridge !== undefined && typeof raw.leanCoding.bandBridge !== 'boolean') {
        errors.push('leanCoding.bandBridge must be a boolean')
      }
    }
  }
  if (!isPlainObject(raw.dispatch)) {
    errors.push('dispatch must be an object')
  } else {
    if (!isLaunchSurface(raw.dispatch.launchSurface)) {
      errors.push('dispatch.launchSurface must be auto | chat | terminal')
    }
    if (!isDeliveryMode(raw.dispatch.deliveryMode)) {
      errors.push('dispatch.deliveryMode must be auto | new-terminal | ticket-worktree')
    }
    if (!isWorkspaceIsolation(raw.dispatch.workspaceIsolation)) {
      errors.push('dispatch.workspaceIsolation must be current | new-child')
    }
  }
  if (!isPlainObject(raw.routing) || !isPlainObject(raw.routing.tracks)) {
    errors.push('routing.tracks must be an object')
  } else {
    for (const trackId of TRACK_IDS) {
      const track = raw.routing.tracks[trackId]
      if (!isPlainObject(track)) {
        errors.push(`routing.tracks.${trackId} must be an object`)
      } else if (Array.isArray(track.fallbacks) && track.fallbacks.length > MAX_EXTRA_FALLBACKS) {
        errors.push(`routing.tracks.${trackId}.fallbacks cannot exceed ${MAX_EXTRA_FALLBACKS} entries`)
      }
    }
  }
  if (!isPlainObject(raw.prompts) || raw.prompts.fallbackMode !== 'always-include' || !Array.isArray(raw.prompts.sources)) {
    errors.push('prompts must have fallbackMode="always-include" and sources array')
  }
  return errors
}
