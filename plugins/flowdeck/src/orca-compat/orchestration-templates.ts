/**
 * orchestration-templates.ts — Pure, zero-side-effect CLI command compilers and cross-hop
 * Surface Fidelity evaluator (`evaluateRouteFidelity`) for Coordinator execution packs.
 *
 * ZERO I/O, ZERO `node:child_process`, ZERO `--from` spoofing.
 * Implements ADR-0009 §1.4 (3) full cross-hop fidelity matrix (`dsh`, `opencode`/`opencode2`,
 * `claude`, `antigravity`, `pi`, `omp`, `zcode`) and all 5 Coordinator CLI template builders.
 */
import type {
  FidelityAdjustment,
  OrcaAgentCatalog,
  OrcaAgentInfo,
  OrcaModelInfo,
  WorkspaceIsolation,
} from '../orca-types.ts'

export const PI_MODEL_FORMAT_RE = /^[^/\s]+\/[^/\s]+$/

const EFFORT_LADDER = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultracode',
] as const)

const KNOWN_NO_MODEL_AGENTS: ReadonlySet<string> = Object.freeze(new Set(['zcode']))
const OPENCODE_AGENTS: ReadonlySet<string> = Object.freeze(new Set(['opencode', 'opencode2']))

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

export function normalizeOrcaAgent(raw: unknown): string | null {
  const clean = nonEmptyString(raw).toLowerCase()
  if (!clean) return null
  if (clean === 'claude-code') return 'claude'
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(clean) ? clean : null
}

export function normalizeModelId(raw: unknown): string {
  const clean = nonEmptyString(raw)
  if (!clean) return 'auto'
  const lower = clean.toLowerCase()
  if (lower === 'auto' || lower === 'default' || lower === 'inherit') return 'auto'
  return clean
}

export function normalizeWorkspaceIsolation(raw: unknown): WorkspaceIsolation | null {
  const clean = nonEmptyString(raw).toLowerCase()
  if (!clean) return null
  if (clean === 'new-child' || clean === 'worktree' || clean === 'branch' || clean === 'share' || clean === 'new-worktree') {
    return 'new-child'
  }
  if (clean === 'current' || clean === 'inherit' || clean === 'launch' || clean === 'same-workspace') {
    return 'current'
  }
  return null
}

function effortRank(value: string): number {
  const idx = EFFORT_LADDER.indexOf(value.toLowerCase() as (typeof EFFORT_LADDER)[number])
  return idx === -1 ? EFFORT_LADDER.length : idx
}

export function supportedEfforts(
  modelInfo: Pick<OrcaModelInfo, 'efforts' | 'chatEfforts'> | null | undefined,
): { readonly efforts: string[]; readonly chatEfforts: string[] } {
  const collect = (list: unknown): string[] => {
    if (!Array.isArray(list)) return []
    const out: string[] = []
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim())
      } else if (item && typeof item === 'object' && 'value' in item) {
        const val = nonEmptyString((item as { value?: unknown }).value)
        if (val) out.push(val)
      }
    }
    return out
  }
  return {
    efforts: collect(modelInfo?.efforts),
    chatEfforts: collect(modelInfo?.chatEfforts),
  }
}

export function matchSupportedEffort(
  effort: string | null | undefined,
  modelInfo: Pick<OrcaModelInfo, 'efforts' | 'chatEfforts'> | null | undefined,
): { readonly value: string; readonly surface: 'terminal' | 'chat' } | null {
  const clean = nonEmptyString(effort)
  if (!clean || !modelInfo) return null
  const wanted = clean.toLowerCase()
  const { efforts, chatEfforts } = supportedEfforts(modelInfo)
  const value = [...efforts, ...chatEfforts].find((e) => e.toLowerCase() === wanted)
  if (!value) return null
  return {
    value,
    surface: efforts.some((e) => e.toLowerCase() === wanted) ? 'terminal' : 'chat',
  }
}

function highestEffort(candidates: readonly string[]): string | null {
  if (candidates.length === 0) return null
  return [...candidates].sort((a, b) => effortRank(b) - effortRank(a))[0] ?? null
}

function closestEffort(
  requested: string,
  candidates: readonly string[],
  opts: { readonly skipOff?: boolean } = {},
): string | null {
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

function findCatalogAgent(agentCatalog: OrcaAgentCatalog | null | undefined, agentId: string): OrcaAgentInfo | null {
  if (!agentCatalog || !Array.isArray(agentCatalog.agents)) return null
  return agentCatalog.agents.find((a) => a.id === agentId) ?? null
}

function findCatalogModel(catAgent: OrcaAgentInfo | null, modelId: string): OrcaModelInfo | null {
  if (!catAgent || !Array.isArray(catAgent.models) || !modelId) return null
  return catAgent.models.find((m) => m.id === modelId || m.resolvedModel === modelId) ?? null
}

// ---------------------------------------------------------------------------
// 1. Cross-Hop Surface Fidelity Evaluator (`evaluateRouteFidelity`)
// ---------------------------------------------------------------------------

export interface EvaluateRouteFidelityOptions {
  readonly agent: string
  readonly model?: string | null
  readonly effort?: string | null
  readonly workspaceIsolation?: WorkspaceIsolation | string | null
  readonly executionPath?: 'worker-start' | 'quick-dispatch'
  /** Explicit override: true when creating a new worktree (initial `new-child` or `worker_workspace_gone` recreate); false on `current` or `--retry-of` reuse. */
  readonly createsWorktree?: boolean
  readonly agentCatalog?: OrcaAgentCatalog | null
  readonly taskId?: string | null
  readonly hopIndex?: number
  /** When true (paired-server remote retry), strips unverified `--model` / `--effort` per ADR-0009 §1.4. */
  readonly isRemoteRetry?: boolean
}

export interface RouteFidelityResult {
  readonly hopIndex: number
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly effectiveCliModel: string | null
  readonly effectiveCliEffort: string | null
  readonly effortSurface: 'chat' | 'terminal' | null
  readonly recommendedSurface: 'chat' | 'terminal' | null
  readonly effortAdjusted: boolean
  readonly available: boolean
  readonly eligibility: 'eligible' | 'skipped_unavailable'
  readonly createsWorktree: boolean
  readonly availabilityWarning: string | null
  readonly worktreeReuseHint: string | null
  readonly fidelityAdjustments: FidelityAdjustment[]
}

/**
 * Evaluate Orca `>=1.4.314` / `1.4.315` cross-hop Surface & Agent fidelity constraints without silent drops.
 * Every adjustment, step-down, or strip produces a structured `FidelityAdjustment` tagged with `hopIndex` & `agent`.
 */
export function evaluateRouteFidelity(options: EvaluateRouteFidelityOptions): RouteFidelityResult {
  const pathMode = options.executionPath === 'quick-dispatch' ? 'quick-dispatch' : 'worker-start'
  const normalizedAgent = normalizeOrcaAgent(options.agent) ?? 'claude'
  const isolation = normalizeWorkspaceIsolation(options.workspaceIsolation) ?? 'current'
  const willCreateWorktree =
    typeof options.createsWorktree === 'boolean' ? options.createsWorktree : isolation === 'new-child'
  const normalizedHopIndex =
    typeof options.hopIndex === 'number' && Number.isInteger(options.hopIndex) && options.hopIndex >= 0
      ? options.hopIndex
      : 0
  const taskId = nonEmptyString(options.taskId) || null
  const catAgent = findCatalogAgent(options.agentCatalog, normalizedAgent)
  const available = !(catAgent && !catAgent.available)
  const eligibility: 'eligible' | 'skipped_unavailable' = available ? 'eligible' : 'skipped_unavailable'

  let resolvedModel = normalizeModelId(options.model)
  const rawEffort = nonEmptyString(options.effort)
  let resolvedEffort = rawEffort && rawEffort.toLowerCase() !== 'auto' && rawEffort.toLowerCase() !== 'inherit'
    ? rawEffort
    : 'auto'
  let effortSurface: 'chat' | 'terminal' | null = null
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
      ...(taskId ? { taskId } : {}),
      hopIndex: normalizedHopIndex,
      agent: normalizedAgent,
      field,
      requested,
      effective,
      reason,
      actionHint,
    })
  }

  if (!available) {
    availabilityWarning = `Agent "${normalizedAgent}" 当前不可用（${catAgent?.unavailableReason || 'unavailable'}），请在 Orca 登录或切换到已就绪 Agent。`
  }

  // 0. Paired-server remote retry strips unverified --model/--effort (ADR-0009 §1.4)
  if (options.isRemoteRetry === true) {
    if (resolvedModel !== 'auto') {
      pushAdjustment(
        'model',
        resolvedModel,
        'auto',
        'remote_paired_server_retry_model_stripped',
        '远端 paired-server 重试无法校验远端模型目录，已剥离 --model 参数。',
      )
      resolvedModel = 'auto'
    }
    if (resolvedEffort !== 'auto') {
      pushAdjustment(
        'effort',
        resolvedEffort,
        'auto',
        'remote_paired_server_retry_effort_stripped',
        '远端 paired-server 重试已连带剥离 --effort 参数。',
      )
      resolvedEffort = 'auto'
      effortAdjusted = true
    }
  }

  // 1. Agent does not support --model at all (`zcode` or catalog `supportsModel === false`)
  const noModelSupport =
    KNOWN_NO_MODEL_AGENTS.has(normalizedAgent)
    || Boolean(catAgent && catAgent.available && !catAgent.supportsModel)
  if (noModelSupport) {
    if (resolvedModel !== 'auto') {
      pushAdjustment(
        'model',
        resolvedModel,
        'auto',
        'agent_no_model_support',
        `Agent "${normalizedAgent}" 不支持 --model 参数（invalid_argument 护栏），已省略模型参数。`,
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

  // 2. `dsh` Chat-only constraint:
  //    - Path A (`worker-start`, both initial & `--retry-of`): strip BOTH --model and --effort
  //    - Path B (`quick-dispatch`): preserve --model & --effort, force --surface chat
  if (normalizedAgent === 'dsh') {
    if (pathMode === 'worker-start') {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'dsh_model_effort_chat_only_stripped_on_worker_start',
          'dsh 仅在 Chat 模式支持 --model/--effort，worker-start 无 --surface 参数已主动剥离；如需指定 dsh 模型请使用本机面板 Path B（自动 --surface chat）。',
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

  // 3. `opencode` / `opencode2` constraints:
  //    - createsWorktree === true (`new-child` initial or `worker_workspace_gone` recreate) forbids --model & --effort
  //    - createsWorktree === false (`current` or `--retry-of` reuse) preserves --model & --effort
  //    - `#variant` model always forbids --effort
  if (OPENCODE_AGENTS.has(normalizedAgent)) {
    if (willCreateWorktree) {
      if (resolvedModel !== 'auto') {
        pushAdjustment(
          'model',
          resolvedModel,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          `${normalizedAgent} 在 new-child 新建工作树下禁止指定 --model，已剥离模型参数。`,
        )
        resolvedModel = 'auto'
      }
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'opencode_model_forbidden_on_new_worktree',
          `${normalizedAgent} 在 new-child 新建工作树下无法携带 --model，连带剥离 --effort。`,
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
        worktreeReuseHint =
          `当前按 --retry-of 复用既有 worktree（createsWorktree=false）保留 ${normalizedAgent} --model/--effort；若触发 worker_workspace_gone 需重新 --worktree new-child，则必须剥离 --model/--effort。`
      }
    }
  }

  // 4. `pi` & `omp` model validation:
  //    - `pi` requires `provider/id` format + catalog membership (when probed)
  //    - `omp` validates against catalog (when probed)
  if ((normalizedAgent === 'pi' || normalizedAgent === 'omp') && resolvedModel !== 'auto') {
    const validFormat = normalizedAgent === 'pi' ? PI_MODEL_FORMAT_RE.test(resolvedModel) : true
    const catalogHasModels = Boolean(catAgent && Array.isArray(catAgent.models) && catAgent.models.length > 0)
    const inCatalog = !catalogHasModels || Boolean(findCatalogModel(catAgent, resolvedModel))
    if (!validFormat || !inCatalog) {
      const requestedModel = resolvedModel
      const reasonCode = normalizedAgent === 'pi' ? 'invalid_model_format' : 'invalid_model_for_agent'
      pushAdjustment(
        'model',
        requestedModel,
        'auto',
        reasonCode,
        normalizedAgent === 'pi'
          ? `pi 要求 provider/id 格式且存在于实时探针目录（收到 "${requestedModel}"），已剥离非法模型参数。`
          : `omp 探针目录中不存在模型 "${requestedModel}"，已剥离非法模型参数。`,
      )
      resolvedModel = 'auto'
      if (resolvedEffort !== 'auto') {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          reasonCode,
          `因 ${normalizedAgent} 模型参数被剥离且 --effort 依赖 --model，已连带省略 --effort。`,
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

  // 6. Model-level effort validation (`antigravity` effortsKnown: false, `claude` chatEfforts, unsupported efforts)
  if (resolvedModel !== 'auto' && resolvedEffort !== 'auto') {
    const modelInfo = findCatalogModel(catAgent, resolvedModel)
    if (modelInfo) {
      const { efforts, chatEfforts } = supportedEfforts(modelInfo)
      if (
        modelInfo.effortsKnown === false
        || (normalizedAgent === 'antigravity' && efforts.length === 0 && chatEfforts.length === 0)
      ) {
        pushAdjustment(
          'effort',
          resolvedEffort,
          'auto',
          'model_efforts_unknown',
          `模型 "${resolvedModel}" 未声明已知 effort 档位（effortsKnown: false），已省略 --effort 避免盲猜。`,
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
                `effort "${resolvedEffort}" 仅支持 Chat Surface（chatEfforts），worker-start 无 --surface 参数已确定性降档为跨面最高档位 "${downgraded}"；如需完整保留请使用本机面板 Path B（自动 --surface chat）。`,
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
            modelInfo.defaultEffort
            && pool.some((e) => e.toLowerCase() === modelInfo.defaultEffort?.toLowerCase())
              ? modelInfo.defaultEffort
              : null
          resolvedEffort =
            defaultAllowed
            ?? (!wantsOff ? closestEffort(requestedEff, pool, { skipOff: true }) : null)
            ?? pool[0]
            ?? 'auto'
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
      // Even without a live catalog entry, `ultracode` is known Claude chat-only effort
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

// ---------------------------------------------------------------------------
// 2. Shell Command Formatting & Pure Coordinator CLI Compilers
// ---------------------------------------------------------------------------

const SAFE_SHELL_ARG_RE = /^[A-Za-z0-9_@%+=:,./-]+$/

/** Quote an argument safely for POSIX shell execution (keeps `$()`, backticks, spaces literal). */
export function quoteShellArg(arg: string): string {
  if (arg === '') return "''"
  if (SAFE_SHELL_ARG_RE.test(arg)) return arg
  return `'${arg.replace(/'/g, "'\\''")}'`
}

export function formatShellCommand(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoteShellArg).join(' ')
}

export interface CompiledCliCommand {
  readonly command: string
  readonly args: string[]
  readonly commandLine: string
  readonly mode:
    | 'orchestration-run-create'
    | 'orchestration-task-create'
    | 'orchestration-worker-start'
    | 'orchestration-retry'
    | 'orchestration-retry-recreate'
  readonly warnings: string[]
}

export interface BuildRunCreateCommandOptions {
  readonly objective?: string | null
  readonly environment?: string | null
  readonly targetServer?: string | null
  readonly cliCommand?: string | null
}

/** Pure compiler for Coordinator `orca orchestration run-create`. */
export function buildRunCreateCommand(options: BuildRunCreateCommandOptions = {}): CompiledCliCommand {
  const command = nonEmptyString(options.cliCommand) || 'orca'
  const cleanServer = nonEmptyString(options.targetServer)
  const envName = nonEmptyString(options.environment) || 'local'
  const args = ['orchestration', 'run-create']
  if (cleanServer) {
    args.push('--environment', cleanServer)
  } else if (envName) {
    args.push('--environment', envName)
  }
  const objective = nonEmptyString(options.objective)
  if (objective) {
    args.push('--objective', objective)
  }
  args.push('--json')
  return {
    command,
    args,
    commandLine: formatShellCommand(command, args),
    mode: 'orchestration-run-create',
    warnings: [],
  }
}

export interface BuildTaskCreateCommandOptions {
  readonly taskTitle?: string | null
  readonly specFile?: string | null
  readonly runId?: string | null
  readonly dependsOn?: readonly string[]
  readonly environment?: string | null
  readonly targetServer?: string | null
  readonly cliCommand?: string | null
}

/** Pure compiler for Coordinator `orca orchestration task-create`. */
export function buildTaskCreateCommand(options: BuildTaskCreateCommandOptions = {}): CompiledCliCommand {
  const command = nonEmptyString(options.cliCommand) || 'orca'
  const cleanServer = nonEmptyString(options.targetServer)
  const envName = nonEmptyString(options.environment) || 'local'
  const args = ['orchestration', 'task-create']
  if (!cleanServer && envName) {
    args.push('--environment', envName)
  }
  const runId = nonEmptyString(options.runId)
  if (runId) args.push('--run', runId)
  const title = nonEmptyString(options.taskTitle)
  if (title) args.push('--task-title', title)
  if (Array.isArray(options.dependsOn) && options.dependsOn.length > 0) {
    const cleanDeps = options.dependsOn.map((d) => nonEmptyString(d)).filter(Boolean)
    if (cleanDeps.length > 0) {
      args.push('--deps', JSON.stringify(cleanDeps))
    }
  }
  const specFile = nonEmptyString(options.specFile)
  if (specFile) args.push('--spec-file', specFile)
  args.push('--json')
  return {
    command,
    args,
    commandLine: formatShellCommand(command, args),
    mode: 'orchestration-task-create',
    warnings: [],
  }
}

export interface BuildWorkerStartCommandOptions {
  readonly agent: string
  readonly model?: string | null
  readonly effort?: string | null
  readonly workspaceIsolation?: WorkspaceIsolation | string | null
  readonly workspacePath?: string | null
  readonly branchName?: string | null
  readonly baseBranch?: string | null
  readonly specFile?: string | null
  readonly taskId?: string | null
  readonly runId?: string | null
  readonly taskTitle?: string | null
  readonly dependsOn?: readonly string[]
  readonly environment?: string | null
  readonly targetServer?: string | null
  readonly repoId?: string | null
  readonly cliCommand?: string | null
}

/**
 * Pure compiler for Coordinator `orca orchestration worker-start`.
 * - Enforces `--effort` requires `--model`.
 * - Paired-server (`targetServer`) uses `--on <server>`, forbids `--worktree current`
 *   (auto-escalates to `--worktree new-child --repo id:<repoId>`).
 */
export function buildWorkerStartCommand(options: BuildWorkerStartCommandOptions): CompiledCliCommand {
  const command = nonEmptyString(options.cliCommand) || 'orca'
  const agent = normalizeOrcaAgent(options.agent) ?? 'claude'
  const effectiveModel = normalizeModelId(options.model) !== 'auto' ? normalizeModelId(options.model) : null
  const rawEffort = nonEmptyString(options.effort)
  const effectiveEffort =
    effectiveModel && rawEffort && rawEffort.toLowerCase() !== 'auto' && rawEffort.toLowerCase() !== 'inherit'
      ? rawEffort
      : null
  const cleanServer = nonEmptyString(options.targetServer)
  const envName = nonEmptyString(options.environment) || 'local'
  const warnings: string[] = []
  const args = ['orchestration', 'worker-start']

  if (cleanServer) {
    args.push('--on', cleanServer)
  } else if (envName) {
    args.push('--environment', envName)
  }

  const runId = nonEmptyString(options.runId)
  const taskId = nonEmptyString(options.taskId)
  if (runId) args.push('--run', runId)
  if (taskId) args.push('--task', taskId)

  args.push('--agent', agent)
  if (effectiveModel) args.push('--model', effectiveModel)
  if (effectiveEffort) args.push('--effort', effectiveEffort)

  const requestedIsolation = normalizeWorkspaceIsolation(options.workspaceIsolation) ?? 'current'
  const effectiveIsolation: WorkspaceIsolation =
    cleanServer && requestedIsolation === 'current' ? 'new-child' : requestedIsolation
  if (cleanServer && requestedIsolation === 'current') {
    warnings.push('paired-server forbids --worktree current; escalated to --worktree new-child')
  }

  if (effectiveIsolation === 'new-child') {
    args.push('--worktree', 'new-child')
    const baseBranch = nonEmptyString(options.baseBranch)
    if (baseBranch) args.push('--base-branch', baseBranch)
    if (cleanServer) {
      const repoId = nonEmptyString(options.repoId)
      args.push('--repo', repoId ? `id:${repoId}` : 'id:<repoId>')
    }
    const branchName = nonEmptyString(options.branchName)
    if (branchName) args.push('--name', branchName)
  } else {
    const wsPath = nonEmptyString(options.workspacePath)
    args.push('--worktree', wsPath ? `path:${wsPath}` : 'current')
  }

  if (!taskId) {
    const title = nonEmptyString(options.taskTitle)
    if (title) args.push('--task-title', title)
    if (Array.isArray(options.dependsOn) && options.dependsOn.length > 0) {
      const cleanDeps = options.dependsOn.map((d) => nonEmptyString(d)).filter(Boolean)
      if (cleanDeps.length > 0) {
        args.push('--deps', JSON.stringify(cleanDeps))
      }
    }
    const specFile = nonEmptyString(options.specFile)
    if (specFile) args.push('--spec-file', specFile)
  }

  args.push('--json')
  return {
    command,
    args,
    commandLine: formatShellCommand(command, args),
    mode: 'orchestration-worker-start',
    warnings,
  }
}

export interface BuildRetryCommandOptions {
  readonly agent: string
  readonly model?: string | null
  readonly effort?: string | null
  readonly taskId?: string | null
  readonly retryOf?: string | null
  readonly runId?: string | null
  readonly environment?: string | null
  readonly targetServer?: string | null
  readonly cliCommand?: string | null
}

/**
 * Pure compiler for Coordinator `orca orchestration worker-start --retry-of` (same-host worktree reuse).
 * - Omits `--worktree`, `--terminal`, `--spec*`, `--name`, `--repo`, `--base-branch`, `--setup`
 *   so Orca inherits `id:<worktree_id>` (`createsWorktree === false`).
 * - On `paired-server` (`targetServer`), retains `--on <server>` and strips `--model`/`--effort`
 *   per ADR-0009 §1.4.
 */
export function buildRetryCommand(options: BuildRetryCommandOptions): CompiledCliCommand {
  const command = nonEmptyString(options.cliCommand) || 'orca'
  const agent = normalizeOrcaAgent(options.agent) ?? 'claude'
  const cleanServer = nonEmptyString(options.targetServer)
  const envName = nonEmptyString(options.environment) || 'local'
  const warnings: string[] = []

  let effectiveModel = normalizeModelId(options.model) !== 'auto' ? normalizeModelId(options.model) : null
  const rawEffort = nonEmptyString(options.effort)
  let effectiveEffort =
    effectiveModel && rawEffort && rawEffort.toLowerCase() !== 'auto' && rawEffort.toLowerCase() !== 'inherit'
      ? rawEffort
      : null

  if (cleanServer && (effectiveModel || effectiveEffort)) {
    effectiveModel = null
    effectiveEffort = null
    warnings.push('paired-server remote retry strips --model/--effort (unverified remote catalog)')
  }

  const args = ['orchestration', 'worker-start']
  if (cleanServer) {
    args.push('--on', cleanServer)
  } else if (envName) {
    args.push('--environment', envName)
  }

  const runId = nonEmptyString(options.runId)
  const taskId = nonEmptyString(options.taskId)
  if (runId) args.push('--run', runId)
  if (taskId) args.push('--task', taskId)
  args.push('--retry-of', nonEmptyString(options.retryOf) || '<failed_dispatch_id>')
  args.push('--agent', agent)
  if (effectiveModel) args.push('--model', effectiveModel)
  if (effectiveEffort) args.push('--effort', effectiveEffort)
  args.push('--json')

  return {
    command,
    args,
    commandLine: formatShellCommand(command, args),
    mode: 'orchestration-retry',
    warnings,
  }
}

export interface BuildRetryRecreateWorktreeCommandOptions extends BuildRetryCommandOptions {
  readonly repoId?: string | null
  readonly branchName?: string | null
  readonly baseBranch?: string | null
}

/**
 * Pure compiler for Coordinator `orca orchestration worker-start --retry-of --worktree new-child`.
 * STRICTLY for `worker_workspace_gone` recovery on non-SSH `new-child` tasks (`createsWorktree === true`):
 * - Automatically strips `--model`/`--effort` on `opencode`/`opencode2` (new worktree forbids `--model`)
 *   and on `paired-server` (unverified remote catalog).
 * - Adds `--repo id:<repoId>` on `paired-server`.
 */
export function buildRetryRecreateWorktreeCommand(
  options: BuildRetryRecreateWorktreeCommandOptions,
): CompiledCliCommand {
  const command = nonEmptyString(options.cliCommand) || 'orca'
  const agent = normalizeOrcaAgent(options.agent) ?? 'claude'
  const cleanServer = nonEmptyString(options.targetServer)
  const envName = nonEmptyString(options.environment) || 'local'
  const warnings: string[] = []

  let effectiveModel = normalizeModelId(options.model) !== 'auto' ? normalizeModelId(options.model) : null
  const rawEffort = nonEmptyString(options.effort)
  let effectiveEffort =
    effectiveModel && rawEffort && rawEffort.toLowerCase() !== 'auto' && rawEffort.toLowerCase() !== 'inherit'
      ? rawEffort
      : null

  if (cleanServer && (effectiveModel || effectiveEffort)) {
    effectiveModel = null
    effectiveEffort = null
    warnings.push('paired-server remote retry strips --model/--effort (unverified remote catalog)')
  } else if (OPENCODE_AGENTS.has(agent) && (effectiveModel || effectiveEffort)) {
    effectiveModel = null
    effectiveEffort = null
    warnings.push(`${agent} forbids --model/--effort when recreating --worktree new-child`)
  }

  const args = ['orchestration', 'worker-start']
  if (cleanServer) {
    args.push('--on', cleanServer)
  } else if (envName) {
    args.push('--environment', envName)
  }

  const runId = nonEmptyString(options.runId)
  const taskId = nonEmptyString(options.taskId)
  if (runId) args.push('--run', runId)
  if (taskId) args.push('--task', taskId)
  args.push('--retry-of', nonEmptyString(options.retryOf) || '<failed_dispatch_id>')
  args.push('--agent', agent)
  if (effectiveModel) args.push('--model', effectiveModel)
  if (effectiveEffort) args.push('--effort', effectiveEffort)
  args.push('--worktree', 'new-child')
  const baseBranch = nonEmptyString(options.baseBranch)
  if (baseBranch) args.push('--base-branch', baseBranch)
  if (cleanServer) {
    const repoId = nonEmptyString(options.repoId)
    args.push('--repo', repoId ? `id:${repoId}` : 'id:<repoId>')
  }
  const branchName = nonEmptyString(options.branchName)
  if (branchName) args.push('--name', branchName)
  args.push('--json')

  return {
    command,
    args,
    commandLine: formatShellCommand(command, args),
    mode: 'orchestration-retry-recreate',
    warnings,
  }
}
