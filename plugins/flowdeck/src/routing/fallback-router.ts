/**
 * Three-layer 4-hop Fallback Chain compiler, cross-hop Surface fidelity evaluator,
 * and catalog-driven `auto_recommend` 3-track generator (ADR-0006 §1, ADR-0008 §3.3, ADR-0009 §1.3).
 */
import type {
  FallbackHop,
  FidelityAdjustment,
  FlowDeckConfigV1,
  OrcaAgentCatalog,
  OrcaAgentInfo,
  OrcaModelInfo,
  RoleOverride,
  TrackId,
  TrackProfile,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import {
  normalizeFlowDeckConfigV1,
  resolveEffectiveSmartRouting,
  resolveMachineFallbackAgent,
} from './config-store.ts'

export const RESPONSIBILITY_TRACKS: readonly TrackId[] = Object.freeze(['deep', 'balanced', 'execution'])

export const TRACK_ALIASES: Readonly<Record<string, TrackId>> = Object.freeze({
  planning: 'balanced',
  main: 'balanced',
  standard: 'balanced',
  carbon: 'deep',
  neon: 'balanced',
  hydrogen: 'execution',
  fast: 'execution',
  heavy: 'deep',
  light: 'execution',
})

export const WORKSPACE_ISOLATION_MODES: readonly WorkspaceIsolation[] = Object.freeze(['current', 'new-child'])
export const PI_MODEL_FORMAT_RE = /^[^/\s]+\/[^/\s]+$/

export const MAX_COMPILED_CHAIN_LENGTH = 4
export const MAX_AGENT_POLICY_TRANSITIVE_DEPTH = 3
export const AUTO_RECOMMEND_MAX_FALLBACKS = 2

export const PREFERRED_AGENT_ORDER: readonly string[] = Object.freeze([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'dsh',
  'opencode',
  'opencode2',
  'pi',
  'cursor',
  'copilot',
  'kimi',
  'zcode',
])

export const TRACK_META: Readonly<Record<TrackId, { label: string; hint: string; defaultWorkspaceIsolation: WorkspaceIsolation }>> =
  Object.freeze({
    deep: {
      label: '深度推理 (deep)',
      hint: '架构设计、大型重构、深层排障、安全审计、算法与复杂诊断',
      defaultWorkspaceIsolation: 'current',
    },
    balanced: {
      label: '平衡主力 (balanced)',
      hint: '代码评审、方案规划、调研取证、复杂功能研发与数据分析',
      defaultWorkspaceIsolation: 'current',
    },
    execution: {
      label: '高速执行 (execution)',
      hint: '功能实现、单测补齐、文档撰写、批量修改与并行子任务',
      defaultWorkspaceIsolation: 'new-child',
    },
  })

const KNOWN_EFFORTS: readonly string[] = Object.freeze([
  'auto',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultracode',
])

const EFFORT_LADDER: readonly string[] = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultracode',
])

const TRACK_EFFORT_PREFERENCES: Readonly<Record<TrackId, readonly string[]>> = Object.freeze({
  deep: Object.freeze(['xhigh', 'high', 'max', 'medium']),
  balanced: Object.freeze(['medium', 'high', 'low']),
  execution: Object.freeze(['low', 'medium', 'off']),
})

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

export function normalizeTrack(raw: unknown): TrackId | null {
  if (!isNonEmptyString(raw)) return null
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (key === 'deep' || key === 'balanced' || key === 'execution') return key
  if (Object.prototype.hasOwnProperty.call(TRACK_ALIASES, key)) {
    return TRACK_ALIASES[key]
  }
  return null
}

export function normalizeOrcaAgent(raw: unknown): string | null {
  if (!isNonEmptyString(raw)) return null
  const key = raw.trim().toLowerCase()
  if (key === 'claude-code') return 'claude'
  if (key === 'inherit') return null
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) ? key : null
}

export function normalizeModelId(raw: unknown): string {
  if (!isNonEmptyString(raw)) return 'auto'
  const trimmed = raw.trim()
  const low = trimmed.toLowerCase()
  if (low === 'auto' || low === 'default' || low === 'inherit') return 'auto'
  return trimmed
}

function effortRank(value: string): number {
  const idx = EFFORT_LADDER.indexOf(value.toLowerCase())
  return idx === -1 ? EFFORT_LADDER.length : idx
}

export function supportedEfforts(modelInfo?: Pick<OrcaModelInfo, 'efforts' | 'chatEfforts'> | null): {
  efforts: string[]
  chatEfforts: string[]
} {
  const collect = (list: unknown): string[] =>
    (Array.isArray(list) ? list : [])
      .map((e) => (typeof e === 'string' ? e : (e as { value?: unknown })?.value))
      .filter(isNonEmptyString)
      .map((e) => e.trim())
  return {
    efforts: collect(modelInfo?.efforts),
    chatEfforts: collect(modelInfo?.chatEfforts),
  }
}

export function matchSupportedEffort(
  effort: unknown,
  modelInfo?: Pick<OrcaModelInfo, 'efforts' | 'chatEfforts'> | null,
): { value: string; surface: 'terminal' | 'chat' } | null {
  if (!isNonEmptyString(effort) || !modelInfo) return null
  const wanted = effort.trim().toLowerCase()
  const { efforts, chatEfforts } = supportedEfforts(modelInfo)
  const value = [...efforts, ...chatEfforts].find((e) => e.toLowerCase() === wanted)
  if (!value) return null
  return {
    value,
    surface: efforts.some((e) => e.toLowerCase() === wanted) ? 'terminal' : 'chat',
  }
}

function closestEffort(requested: string, candidates: string[], opts: { skipOff?: boolean } = {}): string | null {
  const pool = candidates.filter((e) => !opts.skipOff || e.toLowerCase() !== 'off')
  if (pool.length === 0) return null
  const wantedRank = effortRank(requested)
  let best: string | null = null
  let bestDistance = Infinity
  for (const value of [...pool].sort((a, b) => effortRank(a) - effortRank(b))) {
    const distance = Math.abs(effortRank(value) - wantedRank)
    if (distance < bestDistance) {
      best = value
      bestDistance = distance
    }
  }
  return best
}

export function normalizeEffort(raw: unknown, opts: { chatEfforts?: Array<{ value: string; label?: string }> | string[] } = {}): string {
  if (!isNonEmptyString(raw)) return 'auto'
  const key = raw.trim().toLowerCase()
  if (key === 'inherit') return 'auto'
  if (KNOWN_EFFORTS.includes(key)) return key
  const listed = (Array.isArray(opts.chatEfforts) ? opts.chatEfforts : [])
    .map((e) => (typeof e === 'string' ? e : e?.value))
    .filter(isNonEmptyString)
    .find((e) => e.toLowerCase() === key)
  return listed ?? 'auto'
}

export function normalizeWorktreeMode(raw: unknown): WorkspaceIsolation | null {
  if (!isNonEmptyString(raw)) return null
  const key = raw.trim().toLowerCase()
  if (key === 'new-child' || key === 'worktree' || key === 'branch' || key === 'share' || key === 'new-worktree') {
    return 'new-child'
  }
  if (key === 'current' || key === 'launch' || key === 'same-workspace') {
    return 'current'
  }
  return null
}

function findCatalogAgent(agentCatalog: OrcaAgentCatalog | null | undefined, agentId: string): OrcaAgentInfo | null {
  if (!agentCatalog || !Array.isArray(agentCatalog.agents)) return null
  return agentCatalog.agents.find((a) => a.id === agentId) ?? null
}

function findCatalogModel(catAgent: OrcaAgentInfo | null, modelId: string): OrcaModelInfo | null {
  if (!catAgent || !Array.isArray(catAgent.models) || !isNonEmptyString(modelId)) return null
  return catAgent.models.find((m) => m.id === modelId || m.resolvedModel === modelId) ?? null
}

function highestEffort(candidates: string[]): string | null {
  if (candidates.length === 0) return null
  return [...candidates].sort((a, b) => effortRank(b) - effortRank(a))[0] ?? null
}

export interface EvaluateRouteFidelityInput {
  agent: string
  model?: string | null
  effort?: string | null
  workspaceIsolation?: WorkspaceIsolation
  executionPath?: 'worker-start' | 'quick-dispatch'
  createsWorktree?: boolean
  agentCatalog?: OrcaAgentCatalog | null
  taskId?: string | null
  hopIndex?: number
}

export interface RouteFidelityResult {
  hopIndex: number
  agent: string
  model: string
  effort: string
  effectiveCliModel: string | null
  effectiveCliEffort: string | null
  effortSurface: 'terminal' | 'chat' | null
  recommendedSurface: 'chat' | 'terminal' | null
  effortAdjusted: boolean
  available: boolean
  eligibility: 'eligible' | 'skipped_unavailable'
  createsWorktree: boolean
  availabilityWarning: string | null
  worktreeReuseHint: string | null
  fidelityAdjustments: FidelityAdjustment[]
}

/**
 * Evaluate Orca >=1.4.314 Surface & Agent fidelity constraints independently per hop
 * (ADR-0006 Q2=A, ADR-0009 §1.3).
 */
export function evaluateRouteFidelity(input: EvaluateRouteFidelityInput): RouteFidelityResult {
  const pathMode = input.executionPath === 'quick-dispatch' ? 'quick-dispatch' : 'worker-start'
  const normalizedAgent = normalizeOrcaAgent(input.agent) ?? 'claude'
  const isolation = normalizeWorktreeMode(input.workspaceIsolation) ?? 'current'
  const willCreateWorktree =
    typeof input.createsWorktree === 'boolean' ? input.createsWorktree : isolation === 'new-child'
  const normalizedHopIndex =
    typeof input.hopIndex === 'number' && Number.isInteger(input.hopIndex) && input.hopIndex >= 0
      ? input.hopIndex
      : 0
  const catAgent = findCatalogAgent(input.agentCatalog, normalizedAgent)
  const available = !(catAgent && !catAgent.available)
  const eligibility: 'eligible' | 'skipped_unavailable' = available ? 'eligible' : 'skipped_unavailable'

  let resolvedModel = normalizeModelId(input.model)
  let resolvedEffort =
    isNonEmptyString(input.effort) &&
    input.effort.trim().toLowerCase() !== 'auto' &&
    input.effort.trim().toLowerCase() !== 'inherit'
      ? input.effort.trim()
      : 'auto'
  let effortSurface: 'terminal' | 'chat' | null = null
  let recommendedSurface: 'chat' | 'terminal' | null = null
  let effortAdjusted = false
  let availabilityWarning: string | null = null
  let worktreeReuseHint: string | null = null
  const fidelityAdjustments: FidelityAdjustment[] = []

  const pushAdjustment = (
    field: string,
    requested: string,
    effective: string,
    reason: string,
    actionHint: string,
  ): void => {
    fidelityAdjustments.push({
      ...(input.taskId ? { taskId: input.taskId } : {}),
      hopIndex: normalizedHopIndex,
      agent: normalizedAgent,
      field,
      requested,
      effective,
      reason,
      actionHint,
    })
  }

  if (!available && catAgent) {
    availabilityWarning = `Agent "${normalizedAgent}" 当前不可用（${catAgent.unavailableReason || 'unavailable'}），请在 Orca 登录或切换到已就绪 Agent。`
  }

  // 1. Agent does not support --model (e.g. zcode)
  if (catAgent && catAgent.available && !catAgent.supportsModel) {
    if (resolvedModel !== 'auto') {
      pushAdjustment(
        'model',
        resolvedModel,
        'auto',
        'agent_no_model_support',
        `Agent "${normalizedAgent}" 不支持 --model 参数，已省略模型参数。`,
      )
      resolvedModel = 'auto'
    }
    if (resolvedEffort !== 'auto') {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'agent_no_model_support',
        `Agent "${normalizedAgent}" 不支持 --model/--effort 参数，已省略 effort 参数。`,
      )
      resolvedEffort = 'auto'
      effortAdjusted = true
    }
  }

  // 2. dsh Chat-only constraint
  if (normalizedAgent === 'dsh') {
    if (pathMode === 'worker-start') {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'dsh_model_effort_chat_only_stripped_on_worker_start',
          'dsh 仅在 Chat 模式支持 --model/--effort，worker-start 无 --surface 参数已主动剥离。',
        )
        resolvedModel = 'auto'
      }
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'dsh_model_effort_chat_only_stripped_on_worker_start',
          'dsh 仅在 Chat 模式支持 --model/--effort，worker-start 无 --surface 参数已主动剥离。',
        )
        resolvedEffort = 'auto'
        effortAdjusted = true
      }
    } else if (resolvedModel !== 'auto' || resolvedEffort !== 'auto') {
      recommendedSurface = 'chat'
      if (resolvedEffort !== 'auto') effortSurface = 'chat'
    }
  }

  // 3. opencode / opencode2 constraints (createsWorktree + #variant)
  if (normalizedAgent === 'opencode' || normalizedAgent === 'opencode2') {
    if (willCreateWorktree) {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          `${normalizedAgent} 在 new-child 工作树下禁止指定 --model，已剥离模型参数。`,
        )
        resolvedModel = 'auto'
      }
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          `${normalizedAgent} 在 new-child 工作树下无法携带 --model，连带剥离 --effort。`,
        )
        resolvedEffort = 'auto'
        effortAdjusted = true
      }
    } else {
      if (resolvedModel !== 'auto' && resolvedModel.includes('#') && resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'opencode_effort_incompatible_with_variant',
          `${normalizedAgent} 模型 "${resolvedModel}" 已包含 #variant，不能同时传 --effort，已省略 --effort。`,
        )
        resolvedEffort = 'auto'
        effortAdjusted = true
      }
      if (pathMode === 'worker-start' && isolation === 'new-child' && resolvedModel !== 'auto') {
        worktreeReuseHint = `当前按 --retry-of 复用既有 worktree（createsWorktree=false）保留 ${normalizedAgent} --model/--effort；若触发 worker_workspace_gone 重建工作树则剥离 --model/--effort。`
      }
    }
  }

  // 4. pi requires provider/id format and valid catalog entry
  if (normalizedAgent === 'pi' && resolvedModel !== 'auto') {
    const validFormat = PI_MODEL_FORMAT_RE.test(resolvedModel)
    const catalogHasModels = Boolean(catAgent && Array.isArray(catAgent.models) && catAgent.models.length > 0)
    const inCatalog = !catalogHasModels || Boolean(findCatalogModel(catAgent, resolvedModel))
    if (!validFormat || !inCatalog) {
      const requestedModel = resolvedModel
      pushAdjustment(
        'model',
        requestedModel,
        'auto',
        'invalid_model_format',
        `pi 要求 provider/id 格式且存在于实时探针目录（收到 "${requestedModel}"），已剥离非法模型参数。`,
      )
      resolvedModel = 'auto'
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'invalid_model_format',
          '因 pi 模型参数被剥离且 --effort 依赖 --model，已连带省略 --effort。',
        )
        resolvedEffort = 'auto'
        effortAdjusted = true
      }
    }
  }

  // 5. Universal Orca rule: --effort strictly requires --model
  if (resolvedEffort !== 'auto' && resolvedModel === 'auto') {
    const defModel =
      catAgent?.available && catAgent.supportsModel !== false && Array.isArray(catAgent.models)
        ? (catAgent.models.find((m) => m.isDefault) ?? catAgent.models[0] ?? null)
        : null
    if (defModel) {
      resolvedModel = defModel.id
      pushAdjustment(
        'model',
        'auto',
        resolvedModel,
        'default_model_filled_for_effort',
        `Orca 规则要求 --effort 必配 --model，已自动补齐 ${normalizedAgent} 探针默认模型 "${resolvedModel}"。`,
      )
    } else if (catAgent && catAgent.available) {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'effort_requires_model',
        'Orca 规则要求 --effort 必配 --model，当前无可用默认模型，已省略 --effort。',
      )
      resolvedEffort = 'auto'
      effortAdjusted = true
    }
  }

  // 6. Model-level effort validation (antigravity effortsKnown: false, Claude chatEfforts, unsupported efforts)
  if (resolvedModel !== 'auto' && resolvedEffort !== 'auto') {
    const modelInfo = findCatalogModel(catAgent, resolvedModel)
    if (modelInfo) {
      const { efforts, chatEfforts } = supportedEfforts(modelInfo)
      if (
        modelInfo.effortsKnown === false ||
        (normalizedAgent === 'antigravity' && efforts.length === 0 && chatEfforts.length === 0)
      ) {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'model_efforts_unknown',
          `模型 "${resolvedModel}" 未声明已知 effort 档位（effortsKnown: false），已省略 --effort。`,
        )
        resolvedEffort = 'auto'
        effortSurface = null
        effortAdjusted = true
      } else {
        const matched = matchSupportedEffort(resolvedEffort, modelInfo)
        if (matched) {
          if (matched.surface === 'chat') {
            if (pathMode === 'worker-start') {
              const downgraded = highestEffort(efforts) ?? 'auto'
              pushAdjustment(
                'effort',
                resolvedEffort,
                downgraded,
                'chat_only_effort_downgraded_on_worker_start',
                `effort "${resolvedEffort}" 仅支持 Chat Surface（chatEfforts），worker-start 已降档为 "${downgraded}"。`,
              )
              resolvedEffort = downgraded
              effortSurface = downgraded !== 'auto' ? 'terminal' : null
              effortAdjusted = true
            } else {
              resolvedEffort = matched.value
              effortSurface = 'chat'
              recommendedSurface = 'chat'
            }
          } else {
            resolvedEffort = matched.value
            effortSurface = matched.surface
          }
        } else if (efforts.length + chatEfforts.length > 0) {
          const requestedEff = resolvedEffort
          const wantsOff = requestedEff.toLowerCase() === 'off'
          const pool = pathMode === 'worker-start' ? efforts : [...efforts, ...chatEfforts]
          const defaultAllowed =
            modelInfo.defaultEffort &&
            pool.some((e) => e.toLowerCase() === modelInfo.defaultEffort?.toLowerCase())
              ? modelInfo.defaultEffort
              : null
          resolvedEffort =
            defaultAllowed ??
            (!wantsOff ? closestEffort(requestedEff, pool, { skipOff: true }) : null) ??
            pool[0] ??
            'auto'
          if (resolvedEffort !== 'auto') {
            effortSurface = matchSupportedEffort(resolvedEffort, modelInfo)?.surface ?? null
            if (effortSurface === 'chat' && pathMode === 'quick-dispatch') {
              recommendedSurface = 'chat'
            }
          } else {
            effortSurface = null
          }
          effortAdjusted = true
          pushAdjustment(
            'effort',
            requestedEff,
            resolvedEffort,
            'unsupported_effort_adjusted',
            `模型 "${resolvedModel}" 不支持 effort "${requestedEff}"，已调整为 "${resolvedEffort}"。`,
          )
        }
      }
    } else if (resolvedEffort.toLowerCase() === 'ultracode') {
      if (pathMode === 'worker-start') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'max',
          'chat_only_effort_downgraded_on_worker_start',
          'ultracode 仅支持 Chat Surface，worker-start 路径已确定性降档为 max。',
        )
        resolvedEffort = 'max'
        effortSurface = 'terminal'
        effortAdjusted = true
      } else {
        effortSurface = 'chat'
        recommendedSurface = 'chat'
      }
    }
  }

  const effectiveCliModel = resolvedModel !== 'auto' ? resolvedModel : null
  const effectiveCliEffort = effectiveCliModel && resolvedEffort !== 'auto' ? resolvedEffort : null

  return {
    hopIndex: normalizedHopIndex,
    agent: normalizedAgent,
    model: resolvedModel,
    effort: resolvedEffort,
    effectiveCliModel,
    effectiveCliEffort,
    effortSurface,
    recommendedSurface,
    effortAdjusted,
    available,
    eligibility,
    createsWorktree: willCreateWorktree,
    availabilityWarning,
    worktreeReuseHint,
    fidelityAdjustments,
  }
}

export interface CompiledFallbackHop extends RouteFidelityResult {
  sourceLayer: 'primary' | 'role-override' | 'track' | 'agent-policy'
  requested: FallbackHop
}

export interface CompiledFallbackChain {
  track: TrackId
  trackLabel: string
  trackHint: string
  workspaceIsolation: WorkspaceIsolation
  createsWorktree: boolean
  executionPath: 'worker-start' | 'quick-dispatch'
  routeSource: string
  hops: CompiledFallbackHop[]
  fidelityAdjustments: FidelityAdjustment[]
}

export interface CompileFallbackChainInput {
  track?: TrackId | string | null
  roleKey?: string | null
  roleSlug?: string | null
  division?: string | null
  agentOverride?: string | null
  modelOverride?: string | null
  effortOverride?: string | null
  workspaceIsolationOverride?: WorkspaceIsolation | null
  executionPath?: 'worker-start' | 'quick-dispatch'
  createsWorktree?: boolean
  taskId?: string | null
  config?: FlowDeckConfigV1 | null
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  isMultiTicketOrchestration?: boolean
  agentCatalog?: OrcaAgentCatalog | null
  maxChainLength?: number
  maxTransitiveDepth?: number
}

function findRoleOverride(
  config: FlowDeckConfigV1,
  roleKey?: string | null,
  roleSlug?: string | null,
): { key: string; value: RoleOverride } | null {
  const agents = config.routing.agents
  const candidates = [roleKey, roleSlug].filter(isNonEmptyString)
  for (const cand of candidates) {
    if (Object.prototype.hasOwnProperty.call(agents, cand)) {
      return { key: cand, value: agents[cand] }
    }
  }
  return null
}

function coerceHop(raw: unknown): FallbackHop | null {
  if (typeof raw === 'string') {
    const agent = normalizeOrcaAgent(raw)
    return agent ? { agent, model: 'auto', effort: 'auto' } : null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const agent = normalizeOrcaAgent(rec.agent)
  if (!agent) return null
  const model = rec.model !== undefined ? normalizeModelId(rec.model) : 'auto'
  const effort = rec.effort !== undefined ? normalizeEffort(rec.effort) : 'auto'
  return { agent, model, effort }
}

/**
 * Compile the deterministic 3-layer static Fallback Chain (ADR-0006 §1.2, ADR-0008 §3.3):
 *   Hop 0: Primary Route (resolved via 5-level precedence; `"inherit"` falls through to `config.dispatch` -> machine fallback)
 *   Layer 1: Role Override `routing.agents[role].fallbacks[]`
 *   Layer 2: Track `routing.tracks[track].fallbacks[]`
 *   Layer 3: Agent Global `routing.agentPolicies[agent].fallbacks[]` (BFS cycle-guarded, depth <= 3)
 *
 * Deduplicates by `${agent}::${model}::${effort}`, caps at 4 hops, and evaluates Surface fidelity per hop.
 */
export function compileFallbackChain(input: CompileFallbackChainInput = {}): CompiledFallbackChain {
  const cfg = normalizeFlowDeckConfigV1(input.config)
  const ws = input.workspacePreset ?? null
  const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(cfg, ws)
  const machineAgent = resolveMachineFallbackAgent(input.agentCatalog)
  const pathMode = input.executionPath === 'quick-dispatch' ? 'quick-dispatch' : 'worker-start'

  const effectiveMaxChain = Math.max(
    1,
    Math.min(MAX_COMPILED_CHAIN_LENGTH, Number(input.maxChainLength) || MAX_COMPILED_CHAIN_LENGTH),
  )
  const effectiveMaxDepth = Math.max(
    0,
    typeof input.maxTransitiveDepth === 'number' && Number.isInteger(input.maxTransitiveDepth)
      ? input.maxTransitiveDepth
      : MAX_AGENT_POLICY_TRANSITIVE_DEPTH,
  )

  const roleOv = findRoleOverride(cfg, input.roleKey, input.roleSlug)
  const divisionTrack =
    isNonEmptyString(input.division) && cfg.routing.divisions[input.division.trim()]
      ? cfg.routing.divisions[input.division.trim()]
      : null

  const resolvedTrack: TrackId =
    normalizeTrack(input.track) ??
    roleOv?.value.track ??
    divisionTrack ??
    'balanced'

  const trackRow = cfg.routing.tracks[resolvedTrack]
  const globalAgent = normalizeOrcaAgent(cfg.dispatch.agent) ?? machineAgent
  const globalModel = normalizeModelId(cfg.dispatch.model)
  const globalEffort = normalizeEffort(cfg.dispatch.effort)
  const globalIsolation: WorkspaceIsolation = cfg.dispatch.workspaceIsolation

  const allowWsPin = !input.isMultiTicketOrchestration || !smartRoutingEffective
  const wsAgent = allowWsPin ? normalizeOrcaAgent(ws?.agent) : null
  const wsModel = allowWsPin && isNonEmptyString(ws?.model) ? normalizeModelId(ws.model) : null
  const wsEffort = allowWsPin && isNonEmptyString(ws?.effort) ? normalizeEffort(ws.effort) : null
  const wsIsolation = normalizeWorktreeMode(ws?.workspaceIsolation)

  const explicitAgent = normalizeOrcaAgent(input.agentOverride)
  const roleAgent = smartRoutingEffective ? normalizeOrcaAgent(roleOv?.value.agent) : null
  const trackAgent =
    smartRoutingEffective && trackRow.agent !== 'inherit' ? normalizeOrcaAgent(trackRow.agent) : null

  const inheritedAgent = roleAgent ?? trackAgent ?? globalAgent
  let primaryAgent = inheritedAgent
  let routeSource = smartRoutingEffective ? `track:${resolvedTrack}` : 'global-default'

  if (explicitAgent) {
    primaryAgent = explicitAgent
    routeSource = 'one-off'
  } else if (wsAgent) {
    primaryAgent = wsAgent
    routeSource = 'workspace-override'
  } else if (roleAgent && roleOv) {
    primaryAgent = roleAgent
    routeSource = `role-override:${roleOv.key}`
  } else if (!trackAgent) {
    routeSource = normalizeOrcaAgent(cfg.dispatch.agent) ? 'global-default' : 'machine-fallback'
  }

  const agentSwitchedByCaller = Boolean(
    (explicitAgent && explicitAgent !== inheritedAgent) || (wsAgent && wsAgent !== inheritedAgent),
  )

  const hasExplicitModel =
    isNonEmptyString(input.modelOverride) &&
    input.modelOverride.trim().toLowerCase() !== 'auto' &&
    input.modelOverride.trim().toLowerCase() !== 'inherit'

  let primaryModel = 'auto'
  if (hasExplicitModel) {
    primaryModel = normalizeModelId(input.modelOverride)
  } else if (wsModel) {
    primaryModel = wsModel
  } else if (agentSwitchedByCaller) {
    primaryModel = 'auto'
  } else if (smartRoutingEffective && isNonEmptyString(roleOv?.value.model) && roleOv.value.model !== 'auto') {
    primaryModel = normalizeModelId(roleOv.value.model)
  } else if (smartRoutingEffective && trackRow.model !== 'inherit') {
    primaryModel = normalizeModelId(trackRow.model)
  } else {
    primaryModel = globalModel
  }

  const hasExplicitEffort =
    isNonEmptyString(input.effortOverride) &&
    input.effortOverride.trim().toLowerCase() !== 'auto' &&
    input.effortOverride.trim().toLowerCase() !== 'inherit'

  let primaryEffort = 'auto'
  if (hasExplicitEffort) {
    primaryEffort = input.effortOverride!.trim()
  } else if (wsEffort) {
    primaryEffort = wsEffort
  } else if (agentSwitchedByCaller) {
    primaryEffort = 'auto'
  } else if (smartRoutingEffective && isNonEmptyString(roleOv?.value.effort) && roleOv.value.effort !== 'auto') {
    primaryEffort = roleOv.value.effort.trim()
  } else if (smartRoutingEffective && trackRow.effort !== 'inherit') {
    primaryEffort = trackRow.effort.trim()
  } else {
    primaryEffort = globalEffort
  }

  const workspaceIsolation: WorkspaceIsolation =
    normalizeWorktreeMode(input.workspaceIsolationOverride) ??
    wsIsolation ??
    (smartRoutingEffective ? normalizeWorktreeMode(roleOv?.value.workspaceIsolation) : null) ??
    (smartRoutingEffective && trackRow.workspaceIsolation !== 'inherit'
      ? normalizeWorktreeMode(trackRow.workspaceIsolation)
      : null) ??
    globalIsolation

  const effectiveCreatesWorktree =
    typeof input.createsWorktree === 'boolean' ? input.createsWorktree : workspaceIsolation === 'new-child'

  const seenTriples = new Set<string>()
  const rawChain: Array<FallbackHop & { sourceLayer: CompiledFallbackHop['sourceLayer'] }> = []

  const pushCandidate = (
    hop: FallbackHop,
    sourceLayer: CompiledFallbackHop['sourceLayer'],
  ): boolean => {
    if (rawChain.length >= effectiveMaxChain) return false
    const key = `${hop.agent}::${hop.model}::${hop.effort}`
    if (seenTriples.has(key)) return false
    seenTriples.add(key)
    rawChain.push({ ...hop, sourceLayer })
    return true
  }

  // Hop 0: Primary
  pushCandidate({ agent: primaryAgent, model: primaryModel, effort: primaryEffort }, 'primary')

  if (smartRoutingEffective) {
    // Layer 1: Role Override fallbacks
    if (Array.isArray(roleOv?.value.fallbacks)) {
      for (const item of roleOv.value.fallbacks) {
        if (rawChain.length >= effectiveMaxChain) break
        const hop = coerceHop(item)
        if (hop) pushCandidate(hop, 'role-override')
      }
    }

    // Layer 2: Track fallbacks
    if (Array.isArray(trackRow.fallbacks)) {
      for (const item of trackRow.fallbacks) {
        if (rawChain.length >= effectiveMaxChain) break
        const hop = coerceHop(item)
        if (hop) pushCandidate(hop, 'track')
      }
    }

    // Layer 3: Agent-level global fallbacks (BFS, cycle-guarded, depth <= 3)
    const policiesByAgent = new Map(
      Object.entries(cfg.routing.agentPolicies)
        .map(([k, v]) => [normalizeOrcaAgent(k), v] as const)
        .filter((pair): pair is [string, (typeof cfg.routing.agentPolicies)[string]] => pair[0] !== null),
    )

    if (rawChain.length < effectiveMaxChain && policiesByAgent.size > 0 && effectiveMaxDepth > 0) {
      const visitedAgents = new Set<string>()
      const queue: Array<{ agent: string; depth: number }> = []

      for (const existing of rawChain) {
        if (!visitedAgents.has(existing.agent)) {
          visitedAgents.add(existing.agent)
          queue.push({ agent: existing.agent, depth: 0 })
        }
      }

      let head = 0
      while (head < queue.length && rawChain.length < effectiveMaxChain) {
        const current = queue[head++]
        if (current.depth >= effectiveMaxDepth) continue

        const policy = policiesByAgent.get(current.agent)
        if (!policy || !Array.isArray(policy.fallbacks)) continue

        for (const item of policy.fallbacks) {
          if (rawChain.length >= effectiveMaxChain) break
          const hop = coerceHop(item)
          if (!hop) continue

          // Forbid same-agent model:"auto" self-loop
          if (hop.agent === current.agent && hop.model === 'auto') continue
          // Cross-agent cycle guard
          if (hop.agent !== current.agent && visitedAgents.has(hop.agent)) continue

          pushCandidate(hop, 'agent-policy')

          if (!visitedAgents.has(hop.agent)) {
            visitedAgents.add(hop.agent)
            if (current.depth + 1 < effectiveMaxDepth) {
              queue.push({ agent: hop.agent, depth: current.depth + 1 })
            }
          }
        }
      }
    }
  }

  const hops: CompiledFallbackHop[] = rawChain.map((entry, hopIndex) => {
    const fidelity = evaluateRouteFidelity({
      agent: entry.agent,
      model: entry.model,
      effort: entry.effort,
      workspaceIsolation,
      executionPath: pathMode,
      createsWorktree: effectiveCreatesWorktree,
      agentCatalog: input.agentCatalog,
      taskId: input.taskId,
      hopIndex,
    })
    return {
      ...fidelity,
      sourceLayer: entry.sourceLayer,
      requested: {
        agent: entry.agent,
        model: entry.model,
        effort: entry.effort,
      },
    }
  })

  return {
    track: resolvedTrack,
    trackLabel: TRACK_META[resolvedTrack].label,
    trackHint: TRACK_META[resolvedTrack].hint,
    workspaceIsolation,
    createsWorktree: effectiveCreatesWorktree,
    executionPath: pathMode,
    routeSource,
    hops,
    fidelityAdjustments: hops.flatMap((h) => h.fidelityAdjustments),
  }
}

// ---------------------------------------------------------------------------
// Catalog-Driven `auto_recommend` 3-Track & Cross-Agent Backup Generator
// ---------------------------------------------------------------------------

function pickTerminalEffort(modelInfo: OrcaModelInfo | null, preferredValues: readonly string[]): string {
  if (!modelInfo || modelInfo.effortsKnown === false) return 'auto'
  const { efforts } = supportedEfforts(modelInfo)
  if (efforts.length === 0) return 'auto'
  const values = new Set(efforts)
  for (const cand of preferredValues) {
    if (values.has(cand)) return cand
  }
  return efforts[0] ?? 'auto'
}

function isFastModel(m: OrcaModelInfo | null | undefined): boolean {
  const hay = `${m?.id ?? ''} ${m?.label ?? ''} ${m?.description ?? ''}`.toLowerCase()
  return /flash|haiku|luna|mini|fast|lite/.test(hay)
}

function isHeavyModel(m: OrcaModelInfo | null | undefined): boolean {
  const hay = `${m?.id ?? ''} ${m?.label ?? ''} ${m?.description ?? ''}`.toLowerCase()
  return /opus|fable|astra|pro|carbon|max/.test(hay) && !isFastModel(m)
}

function pickModelForTrack(agentEntry: OrcaAgentInfo, track: TrackId): OrcaModelInfo | null {
  if (!agentEntry.supportsModel) return null
  const models = Array.isArray(agentEntry.models) ? agentEntry.models : []
  if (models.length === 0) return null
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null
  const nonFastDefault =
    defaultModel && !isFastModel(defaultModel)
      ? defaultModel
      : (models.find((m) => !isFastModel(m)) ?? defaultModel)

  if (track === 'deep') {
    return (
      models.find((m) => m.isDefault && !isFastModel(m)) ??
      models.find(isHeavyModel) ??
      nonFastDefault ??
      defaultModel
    )
  }
  if (track === 'balanced') {
    return nonFastDefault ?? defaultModel
  }
  return models.find(isFastModel) ?? defaultModel
}

function pickAlternativeModelSameAgent(
  agentEntry: OrcaAgentInfo | undefined,
  track: TrackId,
  primaryModelId: string,
): OrcaModelInfo | null {
  if (!agentEntry || !agentEntry.supportsModel) return null
  const models = (Array.isArray(agentEntry.models) ? agentEntry.models : []).filter(
    (m) => m && isNonEmptyString(m.id) && m.id !== primaryModelId,
  )
  if (models.length === 0) return null

  if (track === 'deep') {
    return (
      models.find((m) => m.isDefault && !isFastModel(m)) ??
      models.find((m) => !isFastModel(m)) ??
      models[0] ??
      null
    )
  }
  if (track === 'balanced') {
    return models.find(isFastModel) ?? models[0] ?? null
  }
  return (
    models.find((m) => m.isDefault && !isFastModel(m)) ??
    models.find((m) => !isFastModel(m)) ??
    models[0] ??
    null
  )
}

function sortAgentsByPreference(agents: OrcaAgentInfo[]): OrcaAgentInfo[] {
  return [...agents].sort((a, b) => {
    const ia = PREFERRED_AGENT_ORDER.indexOf(a.id)
    const ib = PREFERRED_AGENT_ORDER.indexOf(b.id)
    const ra = ia === -1 ? 999 : ia
    const rb = ib === -1 ? 999 : ib
    if (ra !== rb) return ra - rb
    return a.id.localeCompare(b.id)
  })
}

function buildRecommendedFallbacksForTrack(
  track: TrackId,
  primaryTrack: { agent: string; model: string; effort: string },
  readyAgents: OrcaAgentInfo[],
): FallbackHop[] {
  const fallbacks: FallbackHop[] = []
  const seenKeys = new Set([`${primaryTrack.agent}::${primaryTrack.model}::${primaryTrack.effort}`])
  const effortPrefs = TRACK_EFFORT_PREFERENCES[track]

  // Priority 1: Cross-Agent ready backups (up to 2)
  const crossAgents = sortAgentsByPreference(
    readyAgents.filter((a) => a.available && a.id !== primaryTrack.agent),
  )
  for (const backupAgent of crossAgents) {
    if (fallbacks.length >= AUTO_RECOMMEND_MAX_FALLBACKS) break
    const pickedModel = pickModelForTrack(backupAgent, track)
    const model = pickedModel ? pickedModel.id : 'auto'
    const effort = pickedModel ? pickTerminalEffort(pickedModel, effortPrefs) : 'auto'
    const key = `${backupAgent.id}::${model}::${effort}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    fallbacks.push({ agent: backupAgent.id, model, effort })
  }

  // Priority 2: Same-Agent alternative model ONLY when ready Agents < 2
  if (readyAgents.length < 2 && fallbacks.length === 0) {
    const primaryAgentObj = readyAgents.find((a) => a.id === primaryTrack.agent)
    const altModel = pickAlternativeModelSameAgent(primaryAgentObj, track, primaryTrack.model)
    if (altModel) {
      const effort = pickTerminalEffort(altModel, effortPrefs)
      const key = `${primaryTrack.agent}::${altModel.id}::${effort}`
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        fallbacks.push({ agent: primaryTrack.agent, model: altModel.id, effort })
      }
    }
  }

  return fallbacks
}

/**
 * Derive 3-track defaults + cross-Agent ordered `fallbacks[]` from live Orca agent catalog (`auto_recommend`).
 * Uses terminal-safe efforts (avoiding `chatEfforts`) and leaves `agents`/`agentPolicies`/`concurrency` untouched.
 */
export function suggestDefaultTracksFromCatalog(
  catalog: OrcaAgentCatalog | null | undefined,
): Record<TrackId, TrackProfile> {
  const agents = Array.isArray(catalog?.agents) ? catalog.agents : []
  const ready = agents.filter((a) => a && a.available)
  const primary =
    ready.find((a) => a.supportsModel && Array.isArray(a.models) && a.models.length > 0) ??
    ready[0] ??
    agents[0] ??
    null

  if (!primary) {
    return {
      deep: { agent: 'claude', model: 'auto', effort: 'auto', workspaceIsolation: 'current', fallbacks: [] },
      balanced: { agent: 'claude', model: 'auto', effort: 'auto', workspaceIsolation: 'current', fallbacks: [] },
      execution: { agent: 'claude', model: 'auto', effort: 'auto', workspaceIsolation: 'new-child', fallbacks: [] },
    }
  }

  const models = Array.isArray(primary.models) ? primary.models : []
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null
  const nonFastDefault =
    defaultModel && !isFastModel(defaultModel)
      ? defaultModel
      : (models.find((m) => !isFastModel(m)) ?? defaultModel)

  const deepModel =
    models.find((m) => m.isDefault && !isFastModel(m)) ??
    models.find(isHeavyModel) ??
    nonFastDefault
  const balancedModel = nonFastDefault ?? defaultModel
  const fastModelSameAgent = models.find(isFastModel) ?? null

  let execAgent = primary
  let execModel = fastModelSameAgent ?? balancedModel
  if (!fastModelSameAgent) {
    const otherFast = ready.find(
      (a) => a.id !== primary.id && Array.isArray(a.models) && a.models.some(isFastModel),
    )
    if (otherFast) {
      execAgent = otherFast
      execModel = otherFast.models.find(isFastModel) ?? otherFast.models[0] ?? null
    }
  }

  const deepBase = {
    agent: primary.id,
    model: deepModel ? deepModel.id : 'auto',
    effort: deepModel ? pickTerminalEffort(deepModel, TRACK_EFFORT_PREFERENCES.deep) : 'auto',
    workspaceIsolation: 'current' as const,
  }
  const balancedBase = {
    agent: primary.id,
    model: balancedModel ? balancedModel.id : 'auto',
    effort: balancedModel ? pickTerminalEffort(balancedModel, TRACK_EFFORT_PREFERENCES.balanced) : 'auto',
    workspaceIsolation: 'current' as const,
  }
  const executionBase = {
    agent: execAgent.id,
    model: execModel ? execModel.id : 'auto',
    effort: execModel ? pickTerminalEffort(execModel, TRACK_EFFORT_PREFERENCES.execution) : 'auto',
    workspaceIsolation: 'new-child' as const,
  }

  return {
    deep: {
      ...deepBase,
      fallbacks: buildRecommendedFallbacksForTrack('deep', deepBase, ready),
    },
    balanced: {
      ...balancedBase,
      fallbacks: buildRecommendedFallbacksForTrack('balanced', balancedBase, ready),
    },
    execution: {
      ...executionBase,
      fallbacks: buildRecommendedFallbacksForTrack('execution', executionBase, ready),
    },
  }
}
