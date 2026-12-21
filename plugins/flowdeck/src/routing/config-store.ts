/**
 * Unified `<dataDir>/config.json` v1 store, strict schema validator, lossless
 * `modules.smartRouting` toggle, and 5-level deterministic resolution precedence
 * (ADR-0008 §2–§3).
 */
import path from 'node:path'
import type {
  ActiveLeanCodingLevel,
  AgentEffectiveSource,
  AgentPolicy,
  DeliveryMode,
  FallbackHop,
  FlowDeckConfigV1,
  FlowDeckLeanCodingConfig,
  LaunchSurface,
  LeanCodingLevel,
  OrcaAgentCatalog,
  OverflowPolicy,
  PromptSource,
  RoleOverride,
  TrackId,
  TrackProfile,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { atomicWriteJson, enqueueFileTx, readTextWithRetry } from './atomic-fs.ts'

export const FLOWDECK_CONFIG_VERSION = 1 as const
export const CONFIG_FILE_NAME = 'config.json'

export const TRACK_IDS: readonly TrackId[] = Object.freeze(['deep', 'balanced', 'execution'])
export const LAUNCH_SURFACES: readonly LaunchSurface[] = Object.freeze(['auto', 'chat', 'terminal'])
export const DELIVERY_MODES: readonly DeliveryMode[] = Object.freeze(['auto', 'new-terminal', 'ticket-worktree'])
export const WORKSPACE_ISOLATIONS: readonly WorkspaceIsolation[] = Object.freeze(['current', 'new-child'])
export const OVERFLOW_POLICIES: readonly OverflowPolicy[] = Object.freeze(['spillover', 'serial'])
export const LEAN_CODING_LEVELS: readonly LeanCodingLevel[] = Object.freeze(['off', 'lite', 'full', 'ultra'])
export const DEFAULT_LEAN_CODING_LEVEL: ActiveLeanCodingLevel = 'full'

export function isLeanCodingLevel(value: unknown): value is LeanCodingLevel {
  return value === 'off' || value === 'lite' || value === 'full' || value === 'ultra'
}

export function isActiveLeanCodingLevel(value: unknown): value is ActiveLeanCodingLevel {
  return value === 'lite' || value === 'full' || value === 'ultra'
}

export const MAX_FALLBACK_HOPS = 4
export const MAX_EXTRA_FALLBACKS = 3

const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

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

export function isReservedSourceNamespace(raw: unknown): boolean {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'builtin'
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeAgentKey(raw: unknown): string {
  const s = trimString(raw).toLowerCase()
  if (s === 'claude-code') return 'claude'
  return s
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

export function normalizeFallbackHops(
  raw: unknown,
  maxCount: number = MAX_EXTRA_FALLBACKS,
  ownerAgent?: string,
): FallbackHop[] {
  if (!Array.isArray(raw)) return []
  const out: FallbackHop[] = []
  const seen = new Set<string>()
  const normOwner = ownerAgent ? normalizeAgentKey(ownerAgent) : ''
  for (const item of raw) {
    let agent = ''
    let model = 'auto'
    let effort = 'auto'
    if (typeof item === 'string') {
      agent = normalizeAgentKey(item)
    } else if (isPlainObject(item)) {
      agent = normalizeAgentKey(item.agent)
      model = trimString(item.model) || 'auto'
      effort = trimString(item.effort) || 'auto'
    } else {
      continue
    }
    if (!agent || !AGENT_ID_RE.test(agent)) continue
    if (normOwner && agent === normOwner && model.toLowerCase() === 'auto') continue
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
  const resolvedAgent = agent && agent.toLowerCase() !== 'inherit' ? normalizeAgentKey(agent) || 'inherit' : 'inherit'
  return {
    agent: resolvedAgent,
    model: model || 'inherit',
    effort: effort || 'inherit',
    workspaceIsolation: isolation === 'inherit' || isWorkspaceIsolation(isolation) ? isolation : 'inherit',
    fallbacks: normalizeFallbackHops(raw.fallbacks, MAX_EXTRA_FALLBACKS),
  }
}

export function normalizeAgentPolicy(raw: unknown, ownerAgent?: string): AgentPolicy {
  if (!isPlainObject(raw)) {
    return { fallbacks: [], maxConcurrent: null }
  }
  const rawMax = raw.maxConcurrent
  const maxConcurrent =
    typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 1 ? rawMax : null
  const out: AgentPolicy = {
    fallbacks: normalizeFallbackHops(raw.fallbacks, MAX_EXTRA_FALLBACKS, ownerAgent),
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
  if (isReservedSourceNamespace(namespace)) return null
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
    const a = normalizeAgentKey(overrideVal.agent)
    if (a && AGENT_ID_RE.test(a)) ov.agent = a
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
    const cleanAgent = normalizeAgentKey(agentId)
    if (!cleanAgent || !AGENT_ID_RE.test(cleanAgent)) continue
    agentPolicies[cleanAgent] = normalizeAgentPolicy(policyVal, cleanAgent)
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
      agent: normalizeAgentKey(dispatchRaw.agent),
      model: trimString(dispatchRaw.model),
      effort: trimString(dispatchRaw.effort),
      launchSurface: isLaunchSurface(dispatchRaw.launchSurface) ? dispatchRaw.launchSurface : 'auto',
      deliveryMode: isDeliveryMode(dispatchRaw.deliveryMode) ? dispatchRaw.deliveryMode : 'auto',
      workspaceIsolation: isWorkspaceIsolation(dispatchRaw.workspaceIsolation)
        ? dispatchRaw.workspaceIsolation
        : 'current',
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
        overflowPolicy: isOverflowPolicy(concurrencyRaw.overflowPolicy)
          ? concurrencyRaw.overflowPolicy
          : 'spillover',
        countWaitingAsActive: concurrencyRaw.countWaitingAsActive === true,
      },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources,
    },
  }
}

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
    if (isPlainObject(raw.routing.agentPolicies)) {
      for (const [agentId, pol] of Object.entries(raw.routing.agentPolicies)) {
        if (!isPlainObject(pol)) {
          errors.push(`routing.agentPolicies.${agentId} must be an object`)
          continue
        }
        if (
          pol.maxConcurrent !== undefined &&
          pol.maxConcurrent !== null &&
          (typeof pol.maxConcurrent !== 'number' || !Number.isInteger(pol.maxConcurrent) || pol.maxConcurrent < 1)
        ) {
          errors.push(`routing.agentPolicies.${agentId}.maxConcurrent must be a positive integer or null`)
        }
        if (pol.overflowPolicy !== undefined && !isOverflowPolicy(pol.overflowPolicy)) {
          errors.push(`routing.agentPolicies.${agentId}.overflowPolicy must be spillover | serial`)
        }
        if (Array.isArray(pol.fallbacks)) {
          if (pol.fallbacks.length > MAX_EXTRA_FALLBACKS) {
            errors.push(`routing.agentPolicies.${agentId}.fallbacks cannot exceed ${MAX_EXTRA_FALLBACKS} entries`)
          }
          const owner = normalizeAgentKey(agentId)
          for (const hop of pol.fallbacks) {
            if (isPlainObject(hop)) {
              const hopAgent = normalizeAgentKey(hop.agent)
              const hopModel = trimString(hop.model).toLowerCase() || 'auto'
              if (hopAgent === owner && hopModel === 'auto') {
                errors.push(`routing.agentPolicies.${agentId}.fallbacks cannot self-loop with model="auto"`)
              }
            }
          }
        }
      }
    }
    if (isPlainObject(raw.routing.concurrency)) {
      if (
        raw.routing.concurrency.overflowPolicy !== undefined &&
        !isOverflowPolicy(raw.routing.concurrency.overflowPolicy)
      ) {
        errors.push('routing.concurrency.overflowPolicy must be spillover | serial')
      }
      if (
        raw.routing.concurrency.countWaitingAsActive !== undefined &&
        typeof raw.routing.concurrency.countWaitingAsActive !== 'boolean'
      ) {
        errors.push('routing.concurrency.countWaitingAsActive must be a boolean')
      }
    }
  }
  if (
    !isPlainObject(raw.prompts) ||
    raw.prompts.fallbackMode !== 'always-include' ||
    !Array.isArray(raw.prompts.sources)
  ) {
    errors.push('prompts must have fallbackMode="always-include" and sources array')
  } else {
    for (const src of raw.prompts.sources) {
      if (isPlainObject(src) && isReservedSourceNamespace(src.namespace)) {
        errors.push('prompts.sources namespace "builtin" is reserved')
      }
    }
  }
  return errors
}

/**
 * Lossless deep-merge patch into an existing `FlowDeckConfigV1`.
 * Flipping `modules.smartRouting` between `true` and `false` strictly preserves all
 * user-configured tracks, fallback chains, agentPolicies, divisions, agents, and prompts.sources.
 */
export function mergeFlowDeckConfigPatch(
  current: FlowDeckConfigV1,
  patch: Record<string, unknown>,
): FlowDeckConfigV1 {
  if (!isPlainObject(patch)) return normalizeFlowDeckConfigV1(current)

  const cur = normalizeFlowDeckConfigV1(current)
  const modPatch = isPlainObject(patch.modules) ? patch.modules : {}
  const leanPatch = isPlainObject(patch.leanCoding) ? patch.leanCoding : {}
  const dispPatch = isPlainObject(patch.dispatch) ? patch.dispatch : {}
  const routePatch = isPlainObject(patch.routing) ? patch.routing : {}
  const tracksPatch = isPlainObject(routePatch.tracks) ? routePatch.tracks : {}
  const promptsPatch = isPlainObject(patch.prompts) ? patch.prompts : {}

  const mergedTracks: Record<TrackId, TrackProfile> = {
    deep: isPlainObject(tracksPatch.deep)
      ? normalizeTrackProfile({ ...cur.routing.tracks.deep, ...tracksPatch.deep })
      : { ...cur.routing.tracks.deep, fallbacks: [...cur.routing.tracks.deep.fallbacks] },
    balanced: isPlainObject(tracksPatch.balanced)
      ? normalizeTrackProfile({ ...cur.routing.tracks.balanced, ...tracksPatch.balanced })
      : { ...cur.routing.tracks.balanced, fallbacks: [...cur.routing.tracks.balanced.fallbacks] },
    execution: isPlainObject(tracksPatch.execution)
      ? normalizeTrackProfile({ ...cur.routing.tracks.execution, ...tracksPatch.execution })
      : { ...cur.routing.tracks.execution, fallbacks: [...cur.routing.tracks.execution.fallbacks] },
  }

  let mergedPolicies: Record<string, AgentPolicy> = { ...cur.routing.agentPolicies }
  if (isPlainObject(routePatch.agentPolicies)) {
    const nextPolicies: Record<string, AgentPolicy> = { ...cur.routing.agentPolicies }
    for (const [k, v] of Object.entries(routePatch.agentPolicies)) {
      const normKey = normalizeAgentKey(k)
      if (!normKey) continue
      if (v === null) {
        delete nextPolicies[normKey]
      } else if (isPlainObject(v)) {
        nextPolicies[normKey] = normalizeAgentPolicy(
          { ...(nextPolicies[normKey] ?? {}), ...v },
          normKey,
        )
      }
    }
    mergedPolicies = nextPolicies
  }

  let mergedAgents: Record<string, RoleOverride> = { ...cur.routing.agents }
  if (isPlainObject(routePatch.agents)) {
    const nextAgents: Record<string, RoleOverride> = { ...cur.routing.agents }
    for (const [k, v] of Object.entries(routePatch.agents)) {
      const cleanRole = k.trim()
      if (!cleanRole) continue
      if (v === null) {
        delete nextAgents[cleanRole]
      } else if (isPlainObject(v)) {
        nextAgents[cleanRole] = { ...(nextAgents[cleanRole] ?? {}), ...(v as RoleOverride) }
      }
    }
    mergedAgents = nextAgents
  }

  let mergedDivisions: Record<string, TrackId> = { ...cur.routing.divisions }
  if (isPlainObject(routePatch.divisions)) {
    const nextDivisions: Record<string, TrackId> = { ...cur.routing.divisions }
    for (const [k, v] of Object.entries(routePatch.divisions)) {
      const cleanDiv = k.trim()
      if (!cleanDiv) continue
      if (v === null) {
        delete nextDivisions[cleanDiv]
      } else if (isTrackId(v)) {
        nextDivisions[cleanDiv] = v
      }
    }
    mergedDivisions = nextDivisions
  }

  const candidate: unknown = {
    version: FLOWDECK_CONFIG_VERSION,
    modules: {
      ...cur.modules,
      ...modPatch,
    },
    leanCoding: {
      ...(cur.leanCoding ?? { defaultLevel: DEFAULT_LEAN_CODING_LEVEL, bandBridge: false }),
      ...leanPatch,
    },
    dispatch: {
      ...cur.dispatch,
      ...dispPatch,
    },
    routing: {
      autoInitialized:
        typeof routePatch.autoInitialized === 'boolean'
          ? routePatch.autoInitialized
          : cur.routing.autoInitialized,
      tracks: mergedTracks,
      divisions: mergedDivisions,
      agents: mergedAgents,
      agentPolicies: mergedPolicies,
      concurrency: isPlainObject(routePatch.concurrency)
        ? { ...cur.routing.concurrency, ...routePatch.concurrency }
        : { ...cur.routing.concurrency },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources: Array.isArray(promptsPatch.sources) ? promptsPatch.sources : cur.prompts.sources,
    },
  }

  return normalizeFlowDeckConfigV1(candidate)
}

export function getConfigPath(dataDir: string): string {
  return path.join(dataDir, CONFIG_FILE_NAME)
}

export type ConfigSaveResult =
  | { ok: true; config: FlowDeckConfigV1 }
  | { ok: false; errors: string[] }

export type ConfigPatchResult =
  | { ok: true; config: FlowDeckConfigV1; smartRoutingToggledOff: boolean }
  | { ok: false; errors: string[] }

export interface FlowDeckConfigStore {
  readonly filePath: string
  load(): Promise<FlowDeckConfigV1>
  save(config: unknown): Promise<ConfigSaveResult>
  patch(patchObj: Record<string, unknown>): Promise<ConfigPatchResult>
}

export function createConfigStore(options: { dataDir: string }): FlowDeckConfigStore {
  const filePath = getConfigPath(options.dataDir)

  async function readFromDisk(): Promise<FlowDeckConfigV1> {
    try {
      const text = await readTextWithRetry(filePath)
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
      return normalizeFlowDeckConfigV1(parsed)
    } catch {
      return createDefaultFlowDeckConfigV1()
    }
  }

  async function load(): Promise<FlowDeckConfigV1> {
    return readFromDisk()
  }

  async function save(rawConfig: unknown): Promise<ConfigSaveResult> {
    const errors = validateFlowDeckConfigV1(rawConfig)
    if (errors.length > 0) {
      return { ok: false, errors }
    }
    const normalized = normalizeFlowDeckConfigV1(rawConfig)
    await enqueueFileTx(filePath, async () => {
      await atomicWriteJson(filePath, normalized, {
        spaces: 2,
        mode: 0o600,
        dirMode: 0o700,
      })
    })
    return { ok: true, config: normalized }
  }

  async function patch(patchObj: Record<string, unknown>): Promise<ConfigPatchResult> {
    if (!isPlainObject(patchObj)) {
      return { ok: false, errors: ['patch must be a JSON object'] }
    }
    return enqueueFileTx(filePath, async () => {
      const current = await readFromDisk()

      // Validate explicit invalid values in patch before normalizing away
      const rawCandidate = buildRawValidationCandidate(current, patchObj)
      const errors = validateFlowDeckConfigV1(rawCandidate)
      if (errors.length > 0) {
        return { ok: false as const, errors }
      }

      const merged = mergeFlowDeckConfigPatch(current, patchObj)
      const smartRoutingToggledOff =
        current.modules.smartRouting === true && merged.modules.smartRouting === false

      await atomicWriteJson(filePath, merged, {
        spaces: 2,
        mode: 0o600,
        dirMode: 0o700,
      })
      return {
        ok: true as const,
        config: merged,
        smartRoutingToggledOff,
      }
    })
  }

  return {
    filePath,
    load,
    save,
    patch,
  }
}

function buildRawValidationCandidate(
  current: FlowDeckConfigV1,
  patchObj: Record<string, unknown>,
): Record<string, unknown> {
  const modPatch = isPlainObject(patchObj.modules) ? patchObj.modules : {}
  const leanPatch = isPlainObject(patchObj.leanCoding) ? patchObj.leanCoding : undefined
  const dispPatch = isPlainObject(patchObj.dispatch) ? patchObj.dispatch : {}
  const routePatch = isPlainObject(patchObj.routing) ? patchObj.routing : {}
  const tracksPatch = isPlainObject(routePatch.tracks) ? routePatch.tracks : {}
  const promptsPatch = isPlainObject(patchObj.prompts) ? patchObj.prompts : {}

  const mergedPolicies: Record<string, unknown> = { ...current.routing.agentPolicies }
  if (isPlainObject(routePatch.agentPolicies)) {
    for (const [k, v] of Object.entries(routePatch.agentPolicies)) {
      if (v === null) {
        delete mergedPolicies[k]
      } else if (isPlainObject(v)) {
        mergedPolicies[k] = { ...(isPlainObject(mergedPolicies[k]) ? mergedPolicies[k] : {}), ...v }
      } else {
        mergedPolicies[k] = v
      }
    }
  }

  return {
    version: patchObj.version ?? current.version,
    modules: { ...current.modules, ...modPatch },
    ...(patchObj.leanCoding !== undefined
      ? {
          leanCoding: leanPatch
            ? { ...(current.leanCoding ?? {}), ...leanPatch }
            : patchObj.leanCoding,
        }
      : (current.leanCoding ? { leanCoding: { ...current.leanCoding } } : {})),
    dispatch: { ...current.dispatch, ...dispPatch },
    routing: {
      ...current.routing,
      ...routePatch,
      tracks: {
        deep: isPlainObject(tracksPatch.deep)
          ? { ...current.routing.tracks.deep, ...tracksPatch.deep }
          : (tracksPatch.deep ?? current.routing.tracks.deep),
        balanced: isPlainObject(tracksPatch.balanced)
          ? { ...current.routing.tracks.balanced, ...tracksPatch.balanced }
          : (tracksPatch.balanced ?? current.routing.tracks.balanced),
        execution: isPlainObject(tracksPatch.execution)
          ? { ...current.routing.tracks.execution, ...tracksPatch.execution }
          : (tracksPatch.execution ?? current.routing.tracks.execution),
      },
      agentPolicies: mergedPolicies,
      concurrency: isPlainObject(routePatch.concurrency)
        ? { ...current.routing.concurrency, ...routePatch.concurrency }
        : (routePatch.concurrency ?? current.routing.concurrency),
    },
    prompts: {
      ...current.prompts,
      ...promptsPatch,
    },
  }
}

// ---------------------------------------------------------------------------
// 5-Level Deterministic Resolution Precedence (ADR-0008 §3.3)
// ---------------------------------------------------------------------------

export interface OneOffDispatchInput {
  agent?: string
  model?: string
  effort?: string
  launchSurface?: LaunchSurface
  deliveryMode?: DeliveryMode
  workspaceIsolation?: WorkspaceIsolation
}

export interface SmartRoutingSelectionInput {
  agent?: string
  model?: string
  effort?: string
  workspaceIsolation?: WorkspaceIsolation
}

export interface ResolveDispatchConfigInput {
  config: FlowDeckConfigV1
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  oneOff?: OneOffDispatchInput | null
  smartRoutingSelection?: SmartRoutingSelectionInput | null
  agentCatalog?: OrcaAgentCatalog | null
  /** Multi-ticket Orchestration Runs do not pin all tickets to a single workspacePreset.agent (ADR-0008 §3.3). */
  isMultiTicketOrchestration?: boolean
}

export interface ResolvedDispatchConfig {
  agent: string
  model: string
  effort: string
  launchSurface: LaunchSurface
  deliveryMode: DeliveryMode
  workspaceIsolation: WorkspaceIsolation
  smartRoutingEffective: boolean
  smartRoutingScope: 'workspace' | 'global'
  effectiveSource: AgentEffectiveSource
  fieldSources: {
    agent: AgentEffectiveSource
    model: AgentEffectiveSource
    effort: AgentEffectiveSource
    launchSurface: AgentEffectiveSource
    deliveryMode: AgentEffectiveSource
    workspaceIsolation: AgentEffectiveSource
  }
}

export function resolveMachineFallbackAgent(agentCatalog?: OrcaAgentCatalog | null): string {
  const agents = Array.isArray(agentCatalog?.agents) ? agentCatalog.agents : []
  const defaultEntry = agents.find((a) => a && a.isDefault && a.available)
    ?? agents.find((a) => a && a.isDefault)
  if (defaultEntry && trimString(defaultEntry.id)) {
    return normalizeAgentKey(defaultEntry.id)
  }
  return 'claude'
}

export function resolveEffectiveSmartRouting(
  config: FlowDeckConfigV1,
  workspacePreset?: WorkspaceDispatchPresetV1 | null,
): { enabled: boolean; scope: 'workspace' | 'global' } {
  if (workspacePreset && typeof workspacePreset.smartRouting === 'boolean') {
    return { enabled: workspacePreset.smartRouting, scope: 'workspace' }
  }
  return { enabled: config.modules.smartRouting !== false, scope: 'global' }
}

/**
 * Resolves effective `Lean Coding Module` enablement for a workspace (ADR-0011 §1):
 *   `workspacePreset?.leanCoding ?? config.modules.leanCoding ?? false`
 */
export function resolveEffectiveLeanCoding(
  config: FlowDeckConfigV1,
  workspacePreset?: WorkspaceDispatchPresetV1 | null,
): { enabled: boolean; scope: 'workspace' | 'global' } {
  if (workspacePreset && typeof workspacePreset.leanCoding === 'boolean') {
    return { enabled: workspacePreset.leanCoding, scope: 'workspace' }
  }
  return { enabled: config.modules.leanCoding === true, scope: 'global' }
}

export type LeanCodingLevelSource = 'module-disabled' | 'one-off' | 'workspace-override' | 'global-default'

export interface ResolveEffectiveLeanCodingLevelInput {
  config: FlowDeckConfigV1
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  oneOffLevel?: LeanCodingLevel | null
}

export interface ResolvedLeanCodingLevel {
  enabled: boolean
  enabledScope: 'workspace' | 'global'
  level: LeanCodingLevel
  levelSource: LeanCodingLevelSource
  bandBridge: boolean
}

/**
 * Resolves effective `Lean Coding Level` via strict 4-level precedence (ADR-0012 §1):
 *   1. Effective Module Gate: if `effectiveLeanCoding(W) === false` -> `'off'`
 *   2. One-off / Confirm Dispatch override (`oneOffLevel`)
 *   3. Workspace Dispatch Preset (`ui-prefs.json` `leanCodingLevel`)
 *   4. Global Default (`config.leanCoding?.defaultLevel ?? 'full'`)
 */
export function resolveEffectiveLeanCodingLevel(
  input: ResolveEffectiveLeanCodingLevelInput,
): ResolvedLeanCodingLevel {
  const cfg = normalizeFlowDeckConfigV1(input.config)
  const ws = input.workspacePreset ?? null
  const { enabled, scope: enabledScope } = resolveEffectiveLeanCoding(cfg, ws)
  const bandBridge = enabled && cfg.leanCoding?.bandBridge === true

  if (!enabled) {
    return {
      enabled: false,
      enabledScope,
      level: 'off',
      levelSource: 'module-disabled',
      bandBridge: false,
    }
  }

  if (isLeanCodingLevel(input.oneOffLevel)) {
    return {
      enabled: true,
      enabledScope,
      level: input.oneOffLevel,
      levelSource: 'one-off',
      bandBridge,
    }
  }

  if (ws && isLeanCodingLevel(ws.leanCodingLevel)) {
    return {
      enabled: true,
      enabledScope,
      level: ws.leanCodingLevel,
      levelSource: 'workspace-override',
      bandBridge,
    }
  }

  const globalLevel: FlowDeckLeanCodingConfig['defaultLevel'] = cfg.leanCoding?.defaultLevel
  return {
    enabled: true,
    enabledScope,
    level: isLeanCodingLevel(globalLevel) ? globalLevel : DEFAULT_LEAN_CODING_LEVEL,
    levelSource: 'global-default',
    bandBridge,
  }
}

function isConcreteValue(raw: string | undefined | null): raw is string {
  if (typeof raw !== 'string') return false
  const t = raw.trim()
  if (!t) return false
  const low = t.toLowerCase()
  return low !== 'inherit'
}

/**
 * Resolves `(agent, model, effort, launchSurface, deliveryMode, workspaceIsolation)`
 * via ADR-0008 §3.3 strict 5-level precedence:
 *   1. One-off / Confirm Dispatch
 *   2. Workspace Dispatch Preset (`ui-prefs.json`)
 *   3. Smart Routing Effective Hop (only when `smartRoutingEffective === true`)
 *   4. Global Dispatch Default (`config.json` `dispatch`)
 *   5. Machine Fallback (first `isDefault: true` from local catalog, else `'claude'`)
 */
export function resolveDispatchConfig(input: ResolveDispatchConfigInput): ResolvedDispatchConfig {
  const cfg = normalizeFlowDeckConfigV1(input.config)
  const ws = input.workspacePreset ?? null
  const oneOff = input.oneOff ?? null
  const sr = input.smartRoutingSelection ?? null
  const { enabled: smartRoutingEffective, scope: smartRoutingScope } = resolveEffectiveSmartRouting(cfg, ws)
  const machineAgent = resolveMachineFallbackAgent(input.agentCatalog)

  const allowWsAgentPin = !input.isMultiTicketOrchestration || !smartRoutingEffective

  // 1. Agent
  let agent = machineAgent
  let agentSource: AgentEffectiveSource = 'fallback'
  if (isConcreteValue(oneOff?.agent)) {
    agent = normalizeAgentKey(oneOff.agent)
    agentSource = 'one-off'
  } else if (allowWsAgentPin && isConcreteValue(ws?.agent)) {
    agent = normalizeAgentKey(ws.agent)
    agentSource = 'workspace-override'
  } else if (smartRoutingEffective && isConcreteValue(sr?.agent)) {
    agent = normalizeAgentKey(sr.agent)
    agentSource = 'smart-routing'
  } else if (isConcreteValue(cfg.dispatch.agent)) {
    agent = normalizeAgentKey(cfg.dispatch.agent)
    agentSource = 'global-default'
  }

  // 2. Model
  let model = ''
  let modelSource: AgentEffectiveSource = 'fallback'
  if (isConcreteValue(oneOff?.model)) {
    model = oneOff.model.trim()
    modelSource = 'one-off'
  } else if (allowWsAgentPin && isConcreteValue(ws?.model)) {
    model = ws.model.trim()
    modelSource = 'workspace-override'
  } else if (smartRoutingEffective && isConcreteValue(sr?.model)) {
    model = sr.model.trim()
    modelSource = 'smart-routing'
  } else if (isConcreteValue(cfg.dispatch.model)) {
    model = cfg.dispatch.model.trim()
    modelSource = 'global-default'
  }

  // 3. Effort
  let effort = ''
  let effortSource: AgentEffectiveSource = 'fallback'
  if (isConcreteValue(oneOff?.effort)) {
    effort = oneOff.effort.trim()
    effortSource = 'one-off'
  } else if (allowWsAgentPin && isConcreteValue(ws?.effort)) {
    effort = ws.effort.trim()
    effortSource = 'workspace-override'
  } else if (smartRoutingEffective && isConcreteValue(sr?.effort)) {
    effort = sr.effort.trim()
    effortSource = 'smart-routing'
  } else if (isConcreteValue(cfg.dispatch.effort)) {
    effort = cfg.dispatch.effort.trim()
    effortSource = 'global-default'
  }

  // 4. Launch Surface
  let launchSurface: LaunchSurface = 'auto'
  let launchSurfaceSource: AgentEffectiveSource = 'fallback'
  if (oneOff?.launchSurface && isLaunchSurface(oneOff.launchSurface)) {
    launchSurface = oneOff.launchSurface
    launchSurfaceSource = 'one-off'
  } else if (ws?.launchSurface && isLaunchSurface(ws.launchSurface)) {
    launchSurface = ws.launchSurface
    launchSurfaceSource = 'workspace-override'
  } else if (isLaunchSurface(cfg.dispatch.launchSurface)) {
    launchSurface = cfg.dispatch.launchSurface
    launchSurfaceSource = 'global-default'
  }

  // 5. Delivery Mode
  let deliveryMode: DeliveryMode = 'auto'
  let deliveryModeSource: AgentEffectiveSource = 'fallback'
  const wsDeliveryMode = ws?.deliveryMode ?? ws?.defaultMode
  if (oneOff?.deliveryMode && isDeliveryMode(oneOff.deliveryMode)) {
    deliveryMode = oneOff.deliveryMode
    deliveryModeSource = 'one-off'
  } else if (wsDeliveryMode && isDeliveryMode(wsDeliveryMode)) {
    deliveryMode = wsDeliveryMode
    deliveryModeSource = 'workspace-override'
  } else if (isDeliveryMode(cfg.dispatch.deliveryMode)) {
    deliveryMode = cfg.dispatch.deliveryMode
    deliveryModeSource = 'global-default'
  }

  // 6. Workspace Isolation
  let workspaceIsolation: WorkspaceIsolation = 'current'
  let isolationSource: AgentEffectiveSource = 'fallback'
  if (oneOff?.workspaceIsolation && isWorkspaceIsolation(oneOff.workspaceIsolation)) {
    workspaceIsolation = oneOff.workspaceIsolation
    isolationSource = 'one-off'
  } else if (ws?.workspaceIsolation && isWorkspaceIsolation(ws.workspaceIsolation)) {
    workspaceIsolation = ws.workspaceIsolation
    isolationSource = 'workspace-override'
  } else if (
    smartRoutingEffective &&
    sr?.workspaceIsolation &&
    isWorkspaceIsolation(sr.workspaceIsolation)
  ) {
    workspaceIsolation = sr.workspaceIsolation
    isolationSource = 'smart-routing'
  } else if (isWorkspaceIsolation(cfg.dispatch.workspaceIsolation)) {
    workspaceIsolation = cfg.dispatch.workspaceIsolation
    isolationSource = 'global-default'
  }

  return {
    agent,
    model,
    effort,
    launchSurface,
    deliveryMode,
    workspaceIsolation,
    smartRoutingEffective,
    smartRoutingScope,
    effectiveSource: agentSource,
    fieldSources: {
      agent: agentSource,
      model: modelSource,
      effort: effortSource,
      launchSurface: launchSurfaceSource,
      deliveryMode: deliveryModeSource,
      workspaceIsolation: isolationSource,
    },
  }
}
