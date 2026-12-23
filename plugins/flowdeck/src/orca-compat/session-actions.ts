/**
 * session-actions.ts — Path B local controlled launch/worktree, Chat/Terminal send,
 * Chat tab rename (<=48 chars), reference add/list, worktree ps, vm env doctor,
 * and dual dispatch failure classifiers (`classifyOrcaDispatchFailure` & `classifyPathBPreLaunchFailure`).
 *
 * All subprocess calls flow strictly through `./cli-transport.ts` (zero direct `node:child_process`).
 * Reserves a future Host API adapter hook (`deps.hostChatLaunch`) for `stablyai/orca#71063`.
 */
import type { EnvironmentCapability, LaunchSurface, WorkspaceIsolation } from '../orca-types.ts'
import {
  ORCA_CLI_TIMEOUT_LAUNCH_MS,
  ORCA_CLI_TIMEOUT_QUERY_MS,
  ORCA_CLI_TIMEOUT_WORKTREE_MS,
  classifyEnvironmentCapability,
  classifyHostKind,
  prepareGuardedCliText,
  resolveOrcaCliPath,
  runOrcaCliJson,
  sanitizeCliErrorText,
  type OrcaCliTransportDeps,
  type RelayFailureReason,
} from './cli-transport.ts'

const DELIVERED_PROMPT_OUTCOMES = new Set(['journaled', 'handed-to-terminal', 'delivered'])
const CHAT_OUTCOME_KINDS = new Set(['structured', 'chat'])
const CHAT_HANDLE_PREFIXES = ['orca_session_id:', 'structworker_', 'structured-agent-session-']

const PRE_LAUNCH_ERROR_CODES = new Set([
  'invalid_argument',
  'unknown_command',
  'unknown_flag',
  'capability_unsupported',
  'unsupported_capability',
  'no_active_sender_terminal',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'runtime_unavailable',
  'runtime_access_denied',
  'unauthorized',
  'authentication_required',
  'authentication_unconfigured',
  'notsignedin',
  'antigravityauthunreachable',
  'worker_agent_unavailable',
  'not_installed',
  'cli_missing',
  'enoent',
  'selector_not_found',
  'selector_ambiguous',
  'not_found',
  'invalid_environment',
  'update_required',
  'not_a_git_repo',
  'lineage_parent_ambiguous',
  'setup_decision_required',
  'remote_host_dispatch_unsupported',
  'supervised_dispatch_forbidden_in_plugin',
])
const PRE_LAUNCH_MESSAGE_RE =
  /Unknown command|Unknown (?:flag|option)|invalid_argument|capability_unsupported|unsupported_capability|no_active_sender_terminal|incompatible_runtime|runtime_unavailable|worker_agent_unavailable|not_installed|authentication_required|authentication_unconfigured|Setup decision required|LINEAGE_PARENT_AMBIGUOUS|NOT_A_GIT_REPO/i
const SPAWN_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'ENOEXEC', 'EINVAL'])

const UNCERTAIN_DISPATCH_ERROR_CODES = new Set([
  'agent_session_operation_unknown',
  'agent_session_operation_expired',
  'worktree_create_outcome_unknown',
  'runtime_timeout',
  'etimedout',
  'outcome_unknown',
  'start_unknown',
  'uncertain',
])

const WORKSPACE_ABORT_ERROR_CODES = new Set([
  'not_a_git_repo',
  'remote_host_dispatch_unsupported',
  'supervised_dispatch_forbidden_in_plugin',
  'lineage_parent_ambiguous',
  'setup_decision_required',
  'selector_not_found',
  'selector_ambiguous',
  'not_found',
  'invalid_environment',
  'no_active_sender_terminal',
  'unknown_command',
  'unknown_flag',
  'update_required',
  'cli_dispatch_unavailable',
  'host_dispatch_unavailable',
  'role_not_found',
])
const WORKSPACE_ABORT_MESSAGE_RE =
  /Setup decision required|LINEAGE_PARENT_AMBIGUOUS|NOT_A_GIT_REPO|not a git repository|selector_not_found|selector_ambiguous/i

const AGENT_PRELAUNCH_CLI_MISSING_CODES = new Set([
  'worker_agent_unavailable',
  'not_installed',
  'cli_missing',
  'enoent',
])
const AGENT_PRELAUNCH_AUTH_CODES = new Set([
  'authentication_required',
  'authentication_unconfigured',
  'unauthorized',
  'notsignedin',
  'antigravityauthunreachable',
])
const AGENT_PRELAUNCH_PARAM_OR_CAP_CODES = new Set([
  'capability_unsupported',
  'unsupported_capability',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'invalid_argument',
  'runtime_unavailable',
  'runtime_access_denied',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

function firstNonEmpty(...values: unknown[]): string | null {
  for (const value of values) {
    const clean = nonEmptyString(value)
    if (clean) return clean
  }
  return null
}

function isChatHandle(handle: string | null, outcomeKind: string | null): boolean {
  if (outcomeKind && CHAT_OUTCOME_KINDS.has(outcomeKind)) return true
  if (!handle) return false
  return CHAT_HANDLE_PREFIXES.some((prefix) => handle.startsWith(prefix))
}

// ---------------------------------------------------------------------------
// 1. Session Handle Normalization Helpers
// ---------------------------------------------------------------------------

/**
 * Strip `orca_session_id:`, `structured-agent-session-`, and trailing `:<paneUuid>` suffixes
 * to obtain the pure session ID required by `orca chat rename --session` / `orca agent read`.
 */
export function stripOrcaSessionPrefix(handle: string): string {
  let clean = handle.trim()
  if (!clean) return ''
  if (clean.startsWith('orca_session_id:')) {
    clean = clean.slice('orca_session_id:'.length).trim()
  }
  if (clean.startsWith('structured-agent-session-')) {
    clean = clean.slice('structured-agent-session-'.length).trim()
  }
  const colonIdx = clean.indexOf(':')
  if (colonIdx > 0) {
    clean = clean.slice(0, colonIdx).trim()
  }
  return clean
}

export function normalizeOrcaSessionArg(id: string): string {
  const clean = stripOrcaSessionPrefix(id)
  return clean ? `orca_session_id:${clean}` : ''
}

// ---------------------------------------------------------------------------
// 2. Dual Dispatch Failure Classifiers (ADR-0007 §4.2 & ADR-0009 §1.2)
// ---------------------------------------------------------------------------

export interface ParsedOrcaDispatchResult {
  readonly ok: boolean
  readonly state: string | null
  readonly outcomeKind: string | null
  readonly surfaceKind: 'chat' | 'terminal' | null
  readonly handle: string | null
  readonly terminalId: string | null
  readonly sessionHandle: string | null
  readonly orcaSessionId: string | null
  readonly promptOutcome: string | null
  readonly promptDelivered: boolean | null
  readonly promptWarning: string | null
  readonly dispatchId: string | null
  readonly taskId: string | null
  readonly runId: string | null
  readonly worktreeId: string | null
  readonly workspaceId: string | null
  readonly workspacePath: string | null
  readonly warning: string | null
  readonly nextCommands: unknown[]
  readonly recovery: string | null
  readonly replayed: boolean
  readonly worktreeCreateOutcome: string | null
  readonly effectsApplied: boolean | null
  readonly hasResidualResources: boolean
  readonly hasLaunchHandle: boolean
}

export type DispatchErrorClass = 'pre-launch' | 'uncertain' | 'timeout'

export interface OrcaDispatchFailureClassification extends ParsedOrcaDispatchResult {
  readonly errorClass: DispatchErrorClass
  readonly errorCode: string | null
  readonly uncertain: boolean
  readonly fallbackAllowed: false
}

export interface PathBPreLaunchClassification {
  readonly category: 'uncertain' | 'workspace' | 'agent_prelaunch'
  readonly action: 'halt_uncertain' | 'abort_workspace' | 'advance_next_hop'
  readonly shouldAdvance: boolean
  readonly writeCooldown: boolean
  readonly cooldownFailureKind: string | null
  readonly reasonCode: string
}

/**
 * Flatten an Orca CLI JSON receipt (`agent launch` / `worktree create`, ok or failed) into
 * normalized failover fields preserving `replayed`, `worktreeCreateOutcome`, `effectsApplied`,
 * `hasLaunchHandle`, and `hasResidualResources`.
 */
export function parseOrcaDispatchResult(parsed: unknown): ParsedOrcaDispatchResult {
  const envelope = isPlainObject(parsed) ? parsed : {}
  const result = isPlainObject(envelope.result) ? envelope.result : null
  const errObj = isPlainObject(envelope.error) ? envelope.error : null
  const errorData = errObj && isPlainObject(errObj.data) ? errObj.data : null
  const receipt: Record<string, unknown> = { ...(errorData ?? {}), ...(result ?? {}) }
  const launch = isPlainObject(receipt.launch) ? receipt.launch : {}
  const outcomeSrc = launch.outcome ?? receipt.outcome
  const outcome = isPlainObject(outcomeSrc) ? outcomeSrc : {}
  const receiptMode = isPlainObject(receipt.mode) ? receipt.mode.mode : receipt.mode
  const receiptOutcomeObj = isPlainObject(receipt.outcome) ? receipt.outcome : null
  const dispatchObj = isPlainObject(receipt.dispatch) ? receipt.dispatch : null
  const taskObj = isPlainObject(receipt.task) ? receipt.task : null
  const runObj = isPlainObject(receipt.run) ? receipt.run : null
  const worktreeObj = isPlainObject(receipt.worktree) ? receipt.worktree : null
  const workspaceObj = isPlainObject(receipt.workspace) ? receipt.workspace : null
  const launchPrompt = isPlainObject(launch.prompt) ? launch.prompt : null
  const receiptPrompt = isPlainObject(receipt.prompt) ? receipt.prompt : null

  const outcomeKind = firstNonEmpty(outcome.kind, receiptMode)
  const outcomeSessionId = firstNonEmpty(outcome.sessionId, receiptOutcomeObj?.sessionId)
  const handle = firstNonEmpty(
    outcome.handle,
    receiptOutcomeObj?.handle,
    outcomeSessionId ? `orca_session_id:${stripOrcaSessionPrefix(outcomeSessionId)}` : null,
    receipt.terminal,
    receipt.terminalId,
    receipt.agentTerminalHandle,
    receipt.terminalHandle,
  )
  const chatHandle = Boolean(outcomeSessionId) || (Boolean(handle) && isChatHandle(handle, outcomeKind))
  const dispatchId = firstNonEmpty(receipt.dispatchId, dispatchObj?.id)
  const taskId = firstNonEmpty(receipt.taskId, taskObj?.id)
  const runId = firstNonEmpty(receipt.runId, runObj?.id)
  const worktreeId = firstNonEmpty(
    receipt.worktreeId,
    launch.worktreeId,
    worktreeObj?.id,
    typeof receipt.workspace === 'string' ? receipt.workspace : null,
    receipt.workspaceId,
  )
  const surfaceKind: 'chat' | 'terminal' | null = chatHandle
    ? 'chat'
    : handle
      ? 'terminal'
      : outcomeKind && CHAT_OUTCOME_KINDS.has(outcomeKind)
        ? 'chat'
        : null

  const promptOutcome = firstNonEmpty(launchPrompt?.outcome, receiptPrompt?.outcome)
  const promptDelivered = promptOutcome === null ? null : DELIVERED_PROMPT_OUTCOMES.has(promptOutcome)
  const promptWarning =
    promptOutcome !== null && !promptDelivered
      ? `Prompt delivery not confirmed (outcome: ${promptOutcome}); the session may still be live, do not start it again.`
      : null

  const terminalId = chatHandle || !handle ? null : handle
  const sessionHandle = chatHandle ? handle : !terminalId && dispatchId ? dispatchId : null
  const orcaSessionId = outcomeSessionId
    ? stripOrcaSessionPrefix(outcomeSessionId) || outcomeSessionId
    : chatHandle && handle
      ? stripOrcaSessionPrefix(handle) || null
      : null
  const replayed = Boolean(receipt.replayed === true || envelope.replayed === true)
  const worktreeCreateOutcome = firstNonEmpty(
    receipt.worktreeCreateOutcome,
    launch.worktreeCreateOutcome,
    errorData?.worktreeCreateOutcome,
  )
  const effectsApplied =
    typeof receipt.effectsApplied === 'boolean'
      ? receipt.effectsApplied
      : typeof errorData?.effectsApplied === 'boolean'
        ? errorData.effectsApplied
        : null

  const hasResidualResources =
    (Array.isArray(receipt.residualResources) && receipt.residualResources.length > 0)
    || (Array.isArray(errorData?.residualResources) && errorData.residualResources.length > 0)

  const hasLaunchHandle = Boolean(handle || dispatchId || worktreeId || taskId || runId)

  return {
    ok: envelope.ok === true,
    state: firstNonEmpty(receipt.state),
    outcomeKind,
    surfaceKind,
    handle,
    terminalId,
    sessionHandle,
    orcaSessionId,
    promptOutcome,
    promptDelivered,
    promptWarning,
    dispatchId,
    taskId,
    runId,
    worktreeId,
    workspaceId: firstNonEmpty(worktreeObj?.id, receipt.workspaceId, typeof receipt.workspace === 'string' ? receipt.workspace : null) ?? worktreeId,
    workspacePath: firstNonEmpty(
      receipt.worktreePath,
      receipt.workspacePath,
      worktreeObj?.path,
      workspaceObj?.path,
      launch.worktreePath,
    ),
    warning: firstNonEmpty(receipt.warning, receipt.lastError),
    nextCommands: Array.isArray(receipt.nextCommands) ? receipt.nextCommands : [],
    recovery: firstNonEmpty(receipt.recovery),
    replayed,
    worktreeCreateOutcome,
    effectsApplied,
    hasResidualResources,
    hasLaunchHandle,
  }
}

/**
 * Primary dispatch failure classifier: separates deterministic `pre-launch` refusals from
 * `uncertain` / `timeout` failures where side effects may already have occurred.
 * Anything uncertain sets `uncertain: true` and forbids automatic retry or cooldown recording.
 */
export function classifyOrcaDispatchFailure(
  input: { readonly err?: unknown; readonly parsed?: unknown } = {},
): OrcaDispatchFailureClassification {
  const errObj = isPlainObject(input.err) ? input.err : null
  const parsedObj = isPlainObject(input.parsed) ? input.parsed : null
  const parsedErr = parsedObj && isPlainObject(parsedObj.error) ? parsedObj.error : null
  const errorData = parsedErr && isPlainObject(parsedErr.data) ? parsedErr.data : {}

  const errorCode = nonEmptyString(parsedErr?.code)
  const errorCodeLower = errorCode.toLowerCase()
  const errMessage =
    input.err instanceof Error
      ? input.err.message.trim()
      : nonEmptyString(errObj?.message)
  const message = nonEmptyString(parsedErr?.message) || errMessage || String(input.err ?? '')
  const receipt = parseOrcaDispatchResult(parsedObj)
  const dispatchId = receipt.dispatchId ?? firstNonEmpty(errorData.dispatchId)

  const errCodeRaw = typeof errObj?.code === 'string' ? errObj.code : ''
  const timedOut =
    errObj?.killed === true
    || errObj?.signal === 'SIGTERM'
    || errObj?.signal === 'SIGKILL'
    || errCodeRaw === 'ETIMEDOUT'
    || errorCodeLower === 'runtime_timeout'
    || /runtime_timeout|ETIMEDOUT|\btimed? ?out\b/i.test(message)
  const spawnError = errCodeRaw !== '' && SPAWN_ERROR_CODES.has(errCodeRaw)
  const uncertainCode = UNCERTAIN_DISPATCH_ERROR_CODES.has(errorCodeLower)
  const stateLower = nonEmptyString(receipt.state).toLowerCase()

  let errorClass: DispatchErrorClass
  if (timedOut) {
    errorClass = 'timeout'
  } else if (
    uncertainCode
    || receipt.replayed
    || receipt.worktreeCreateOutcome === 'unknown'
    || receipt.effectsApplied === true
    || stateLower === 'starting'
    || stateLower === 'start_unknown'
    || stateLower === 'outcome_unknown'
  ) {
    errorClass = 'uncertain'
  } else if (stateLower === 'failed') {
    errorClass =
      receipt.hasResidualResources || receipt.hasLaunchHandle || Boolean(dispatchId)
        ? 'uncertain'
        : 'pre-launch'
  } else if (receipt.hasResidualResources || receipt.hasLaunchHandle || Boolean(dispatchId)) {
    errorClass = 'uncertain'
  } else if (
    spawnError
    || PRE_LAUNCH_ERROR_CODES.has(errorCodeLower)
    || PRE_LAUNCH_MESSAGE_RE.test(message)
  ) {
    errorClass = 'pre-launch'
  } else {
    errorClass = 'uncertain'
  }

  return {
    ...receipt,
    dispatchId,
    errorClass,
    errorCode: errorCode || (spawnError ? errCodeRaw : null),
    uncertain: errorClass !== 'pre-launch',
    fallbackAllowed: false,
  }
}

/**
 * Fine-grained Path B failure splitter (ADR-0007 §4.2):
 * - `halt_uncertain`: ANY uncertain/timeout/replayed/worktreeCreateOutcome=unknown/effectsApplied/hasLaunchHandle/hasResidualResources -> HALT, 0 cooldown.
 * - `abort_workspace`: Git/workspace/selector/invocation errors -> ABORT immediately, 0 cooldown.
 * - `advance_next_hop`: deterministic Agent-level pre-launch refusals -> advance to next eligible hop;
 *   records `auto_prelaunch` cooldown ONLY for `cli_missing` / `auth_or_billing`.
 */
export function classifyPathBPreLaunchFailure(
  failure: Partial<OrcaDispatchFailureClassification> & {
    readonly code?: string | null
    readonly error?: string | null
    readonly message?: string | null
  } = {},
): PathBPreLaunchClassification {
  const rawCode = nonEmptyString(failure.errorCode ?? failure.code)
  const codeLower = rawCode.toLowerCase()
  const message = nonEmptyString(failure.error ?? failure.message)
  const errorClass = nonEmptyString(failure.errorClass).toLowerCase()
  const stateLower = nonEmptyString(failure.state).toLowerCase()

  const isUncertain =
    failure.uncertain === true
    || errorClass === 'uncertain'
    || errorClass === 'timeout'
    || failure.replayed === true
    || failure.worktreeCreateOutcome === 'unknown'
    || failure.effectsApplied === true
    || failure.hasLaunchHandle === true
    || failure.hasResidualResources === true
    || Boolean(failure.terminalId || failure.dispatchId || failure.sessionHandle)
    || stateLower === 'starting'
    || stateLower === 'start_unknown'
    || stateLower === 'outcome_unknown'
    || UNCERTAIN_DISPATCH_ERROR_CODES.has(codeLower)

  if (isUncertain) {
    return {
      category: 'uncertain',
      action: 'halt_uncertain',
      shouldAdvance: false,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || (errorClass === 'timeout' ? 'runtime_timeout' : 'uncertain'),
    }
  }

  if (WORKSPACE_ABORT_ERROR_CODES.has(codeLower) || WORKSPACE_ABORT_MESSAGE_RE.test(message)) {
    return {
      category: 'workspace',
      action: 'abort_workspace',
      shouldAdvance: false,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || 'workspace_error',
    }
  }

  if (AGENT_PRELAUNCH_CLI_MISSING_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: true,
      cooldownFailureKind: codeLower === 'cli_missing' ? 'cliMissing' : (rawCode || 'not_installed'),
      reasonCode: rawCode || 'not_installed',
    }
  }

  if (AGENT_PRELAUNCH_AUTH_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: true,
      cooldownFailureKind: rawCode || 'authentication_required',
      reasonCode: rawCode || 'authentication_required',
    }
  }

  if (AGENT_PRELAUNCH_PARAM_OR_CAP_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || 'prelaunch_refused',
    }
  }

  return {
    category: 'uncertain',
    action: 'halt_uncertain',
    shouldAdvance: false,
    writeCooldown: false,
    cooldownFailureKind: null,
    reasonCode: rawCode || 'uncertain',
  }
}

// ---------------------------------------------------------------------------
// 3. Controlled Path B Local Session & Worktree Actions
// ---------------------------------------------------------------------------

export interface LaunchAgentParams {
  readonly agent: string
  readonly worktreeSelector?: string | null
  readonly workspacePath?: string | null
  readonly prompt?: string | null
  readonly surface?: LaunchSurface | null
  readonly effortSurface?: 'chat' | 'terminal' | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly focus?: boolean
  readonly hostId?: string | null
  readonly workspaceKind?: string | null
  readonly promptSpillDir?: string | null
}

export interface LaunchOutcome {
  readonly kind: 'chat' | 'terminal'
  readonly handle: string
  readonly orcaSessionId?: string
  readonly terminalId?: string
  readonly workspaceId?: string
  readonly surface: 'chat' | 'terminal' | null
  readonly promptFile?: string
  readonly promptOutcome?: string | null
  readonly promptWarning?: string | null
  readonly detail?: string
  readonly raw: Record<string, unknown>
}

export type LaunchAgentResult =
  | {
      readonly ok: true
      readonly launch: LaunchOutcome
      readonly parsed: ParsedOrcaDispatchResult
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string | null
      readonly message: string
      readonly environmentCapability?: EnvironmentCapability
      readonly classification: OrcaDispatchFailureClassification
      readonly pathBDecision: PathBPreLaunchClassification
    }

export interface SessionActionDeps extends OrcaCliTransportDeps {
  /** Future Host API `chat.launch` adapter seam (`stablyai/orca#71063`, ADR-0009 §1.3). */
  readonly hostChatLaunch?: (params: LaunchAgentParams) => Promise<LaunchAgentResult>
}

function resolveEffectiveSurface(
  agent: string,
  model: string | null,
  effort: string | null,
  explicitSurface: LaunchSurface | null | undefined,
  effortSurface: 'chat' | 'terminal' | null | undefined,
): 'chat' | 'terminal' | null {
  const requiresChat =
    (agent.toLowerCase() === 'dsh' && Boolean(model || effort))
    || (Boolean(effort) && effortSurface === 'chat')
  if (requiresChat) return 'chat'
  if (explicitSurface === 'chat' || explicitSurface === 'terminal') return explicitSurface
  return null
}

/**
 * Controlled Path B local `orca agent launch --environment local ... --json` (30s timeout).
 * - Hard-refuses non-local hosts (`relayed-wsl` / `wsl` / `paired-server` / `ssh`).
 * - Auto-appends `--surface chat` for `dsh` with model/effort or `chatEfforts`.
 * - Auto-spills oversized prompts to `0600` file when `promptSpillDir` is configured.
 * - Fails closed on `replayed: true`, `worktreeCreateOutcome: 'unknown'`, missing handle, or `surface_mismatch`.
 */
export async function launchAgent(
  params: LaunchAgentParams,
  deps: SessionActionDeps = {},
): Promise<LaunchAgentResult> {
  const envCap = await classifyEnvironmentCapability({
    hostId: params.hostId,
    kind: params.workspaceKind,
    workspacePath: params.workspacePath,
  })
  if (envCap.hostKind !== 'local') {
    const classification = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED', message: `Remote host ${envCap.hostKind}` } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      errorCode: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
      message: `非本机宿主（${envCap.hostKind}: ${envCap.hostId}）禁止本机 Path B 启动`,
      environmentCapability: envCap,
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  if (typeof deps.hostChatLaunch === 'function') {
    return deps.hostChatLaunch(params)
  }

  const agent = nonEmptyString(params.agent)
  const worktreeSelector =
    nonEmptyString(params.worktreeSelector)
    || (nonEmptyString(params.workspacePath) ? `path:${nonEmptyString(params.workspacePath)}` : '')
  if (!agent || !worktreeSelector) {
    const classification = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'invalid_argument', message: 'agent and worktreeSelector are required' } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      errorCode: 'invalid_argument',
      message: 'agent and worktreeSelector are required',
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  const effectiveModel = nonEmptyString(params.model) && nonEmptyString(params.model) !== 'auto'
    ? nonEmptyString(params.model)
    : null
  const effectiveEffort =
    effectiveModel && nonEmptyString(params.effort) && nonEmptyString(params.effort) !== 'auto'
      ? nonEmptyString(params.effort)
      : null
  const resolvedSurface = resolveEffectiveSurface(
    agent,
    effectiveModel,
    effectiveEffort,
    params.surface,
    params.effortSurface,
  )

  const cliPath = await (deps.resolveCli ?? resolveOrcaCliPath)(deps)
  let promptToSend = typeof params.prompt === 'string' && params.prompt.trim() !== '' ? params.prompt : ''
  let promptFile: string | undefined
  if (promptToSend) {
    const prepared = await prepareGuardedCliText(promptToSend, {
      platform: deps.platform,
      cliPath,
      spillDir: nonEmptyString(params.promptSpillDir ?? deps.promptSpillDir) || undefined,
      now: deps.now,
    })
    if (!prepared.ok) {
      const classification = classifyOrcaDispatchFailure({
        parsed: { ok: false, error: { code: 'invalid_argument', message: prepared.message } },
      })
      return {
        ok: false,
        code: 'relay_failed',
        reason: prepared.reason === 'spill_failed' ? 'argv_too_large' : prepared.reason,
        errorCode: prepared.reason,
        message: prepared.message,
        classification,
        pathBDecision: classifyPathBPreLaunchFailure(classification),
      }
    }
    promptToSend = prepared.text
    if (prepared.spilled) promptFile = prepared.promptFile
  }

  const args = ['agent', 'launch', '--agent', agent, '--worktree', worktreeSelector]
  const guardedTexts: string[] = []
  if (promptToSend) {
    args.push('--prompt', promptToSend)
    guardedTexts.push(promptToSend)
  }
  if (resolvedSurface) {
    args.push('--surface', resolvedSurface)
  }
  if (effectiveModel) {
    args.push('--model', effectiveModel)
    if (effectiveEffort) {
      args.push('--effort', effectiveEffort)
    }
  }
  if (params.focus !== false) {
    args.push('--focus')
  }
  args.push('--json')

  const res = await runOrcaCliJson(
    {
      args,
      cwd: nonEmptyString(params.workspacePath) || undefined,
      guardedTexts,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )

  if (!res.ok) {
    const classification = classifyOrcaDispatchFailure({
      err: res.err ?? { code: res.errorCode ?? res.exitCode, killed: res.reason === 'timeout', message: res.message },
      parsed: res.parsed ?? { ok: false, error: { code: res.errorCode, message: res.message } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: classification.errorCode,
      message: res.message,
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  const fields = parseOrcaDispatchResult(res.receipt)
  if (
    !fields.ok
    || fields.state === 'failed'
    || fields.state === 'outcome_unknown'
    || fields.state === 'start_unknown'
    || fields.worktreeCreateOutcome === 'unknown'
    || fields.replayed
    || !fields.hasLaunchHandle
  ) {
    const classification = classifyOrcaDispatchFailure({ parsed: res.receipt })
    const message = sanitizeCliErrorText(
      fields.warning
      ?? (fields.replayed
        ? 'Orca CLI returned replayed=true (uncertain outcome)'
        : fields.worktreeCreateOutcome === 'unknown'
          ? 'Orca CLI returned worktreeCreateOutcome=unknown'
          : 'orca agent launch 未返回有效的确定性会话句柄'),
    )
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_receipt',
      errorCode: classification.errorCode,
      message,
      classification: { ...classification, uncertain: true, errorClass: 'uncertain' },
      pathBDecision: classifyPathBPreLaunchFailure({ ...classification, uncertain: true, errorClass: 'uncertain' }),
    }
  }

  const kind: 'chat' | 'terminal' = fields.surfaceKind === 'chat' ? 'chat' : 'terminal'
  if (resolvedSurface === 'chat' && kind !== 'chat') {
    const classification = classifyOrcaDispatchFailure({ parsed: res.receipt })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'surface_mismatch',
      errorCode: 'surface_mismatch',
      message: `${agent} 当前未以 Chat 形态启动（Orca 已回落为终端），请确认该 Agent 支持 Chat 或改选「终端」形态`,
      classification: { ...classification, uncertain: true, errorClass: 'uncertain' },
      pathBDecision: classifyPathBPreLaunchFailure({ ...classification, uncertain: true, errorClass: 'uncertain' }),
    }
  }

  const launchObj = isPlainObject(res.result.launch) ? res.result.launch : res.result
  const receiptObj = isPlainObject(launchObj.receipt) ? launchObj.receipt : null
  const detail = nonEmptyString(receiptObj?.detail) || undefined

  return {
    ok: true,
    parsed: fields,
    launch: {
      kind,
      handle: fields.handle ?? fields.sessionHandle ?? fields.terminalId ?? '',
      ...(fields.orcaSessionId ? { orcaSessionId: fields.orcaSessionId } : {}),
      ...(fields.terminalId ? { terminalId: fields.terminalId } : {}),
      ...(fields.workspaceId ? { workspaceId: fields.workspaceId } : {}),
      surface: resolvedSurface,
      ...(promptFile ? { promptFile } : {}),
      promptOutcome: fields.promptOutcome,
      promptWarning: fields.promptWarning,
      ...(detail ? { detail } : {}),
      raw: res.result,
    },
  }
}

export interface CreateWorktreeParams {
  readonly name: string
  readonly repoSelector?: string | null
  readonly parentWorktreePath?: string | null
  readonly workspacePath?: string | null
  readonly agent?: string | null
  readonly prompt?: string | null
  readonly surface?: LaunchSurface | null
  readonly effortSurface?: 'chat' | 'terminal' | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly baseBranch?: string | null
  readonly setup?: 'run' | 'skip' | 'inherit'
  readonly activate?: boolean
  readonly references?: readonly string[]
  readonly hostId?: string | null
  readonly workspaceKind?: string | null
  readonly skipGitCheck?: boolean
  readonly promptSpillDir?: string | null
}

export interface CreateWorktreeOutcome {
  readonly worktreeId: string
  readonly path?: string
  readonly branch?: string
  readonly name?: string
  readonly promptFile?: string
  readonly launch?: LaunchOutcome
  readonly raw: Record<string, unknown>
}

export type CreateWorktreeResult =
  | {
      readonly ok: true
      readonly worktree: CreateWorktreeOutcome
      readonly parsed: ParsedOrcaDispatchResult
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string | null
      readonly message: string
      readonly environmentCapability?: EnvironmentCapability
      readonly classification: OrcaDispatchFailureClassification
      readonly pathBDecision: PathBPreLaunchClassification
    }

/**
 * Controlled Path B local `orca worktree create --environment local ... --json` (120s timeout).
 * - Hard-refuses non-local hosts and non-Git folders (`NOT_A_GIT_REPO`, unless `skipGitCheck`).
 * - Preserves `--reference` links, auto `--surface chat` for `dsh`/`chatEfforts`, and prompt spill.
 */
export async function createWorktree(
  params: CreateWorktreeParams,
  deps: OrcaCliTransportDeps = {},
): Promise<CreateWorktreeResult> {
  const checkPath = nonEmptyString(params.parentWorktreePath ?? params.workspacePath)
  const envCap = await classifyEnvironmentCapability({
    hostId: params.hostId,
    kind: params.workspaceKind,
    workspacePath: checkPath || null,
  })
  if (envCap.hostKind !== 'local') {
    const classification = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED', message: `Remote host ${envCap.hostKind}` } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      errorCode: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
      message: `非本机宿主（${envCap.hostKind}: ${envCap.hostId}）禁止创建本机 Ticket Worktree`,
      environmentCapability: envCap,
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  if (checkPath && !params.skipGitCheck && !envCap.isGitRepo) {
    const classification = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'NOT_A_GIT_REPO', message: `Not a git repository: ${checkPath}` } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      errorCode: 'NOT_A_GIT_REPO',
      message: `目录 "${checkPath}" 不是 Git 仓库，无法创建 new-child 子工作树`,
      environmentCapability: envCap,
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  const name = nonEmptyString(params.name)
  if (!name) {
    const classification = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'invalid_argument', message: 'worktree name is required' } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      errorCode: 'invalid_argument',
      message: 'worktree name is required',
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  const cliPath = await (deps.resolveCli ?? resolveOrcaCliPath)(deps)
  let promptToSend = typeof params.prompt === 'string' && params.prompt.trim() !== '' ? params.prompt : ''
  let promptFile: string | undefined
  if (promptToSend) {
    const prepared = await prepareGuardedCliText(promptToSend, {
      platform: deps.platform,
      cliPath,
      spillDir: nonEmptyString(params.promptSpillDir ?? deps.promptSpillDir) || undefined,
      now: deps.now,
    })
    if (!prepared.ok) {
      const classification = classifyOrcaDispatchFailure({
        parsed: { ok: false, error: { code: 'invalid_argument', message: prepared.message } },
      })
      return {
        ok: false,
        code: 'relay_failed',
        reason: prepared.reason === 'spill_failed' ? 'argv_too_large' : prepared.reason,
        errorCode: prepared.reason,
        message: prepared.message,
        classification,
        pathBDecision: classifyPathBPreLaunchFailure(classification),
      }
    }
    promptToSend = prepared.text
    if (prepared.spilled) promptFile = prepared.promptFile
  }

  const args = ['worktree', 'create', '--name', name]
  const guardedTexts: string[] = [name]
  if (nonEmptyString(params.repoSelector)) {
    args.push('--repo', nonEmptyString(params.repoSelector))
  } else if (nonEmptyString(params.parentWorktreePath)) {
    args.push('--parent-worktree', `path:${nonEmptyString(params.parentWorktreePath)}`)
  }
  if (nonEmptyString(params.baseBranch)) {
    args.push('--base-branch', nonEmptyString(params.baseBranch))
  }

  const agent = nonEmptyString(params.agent)
  let resolvedSurface: 'chat' | 'terminal' | null = null
  if (agent) {
    const effectiveModel = nonEmptyString(params.model) && nonEmptyString(params.model) !== 'auto'
      ? nonEmptyString(params.model)
      : null
    const effectiveEffort =
      effectiveModel && nonEmptyString(params.effort) && nonEmptyString(params.effort) !== 'auto'
        ? nonEmptyString(params.effort)
        : null
    resolvedSurface = resolveEffectiveSurface(
      agent,
      effectiveModel,
      effectiveEffort,
      params.surface,
      params.effortSurface,
    )
    args.push('--agent', agent)
    if (promptToSend) {
      args.push('--prompt', promptToSend)
      guardedTexts.push(promptToSend)
    }
    if (resolvedSurface) {
      args.push('--surface', resolvedSurface)
    }
    if (effectiveModel) {
      args.push('--model', effectiveModel)
      if (effectiveEffort) {
        args.push('--effort', effectiveEffort)
      }
    }
  }
  if (params.setup) {
    args.push('--setup', params.setup)
  }
  if (params.activate) {
    args.push('--activate')
  }
  if (Array.isArray(params.references)) {
    for (const ref of params.references) {
      const clean = nonEmptyString(ref)
      if (clean && /^https?:\/\//i.test(clean)) {
        args.push('--reference', clean)
      }
    }
  }
  args.push('--json')

  const res = await runOrcaCliJson(
    {
      args,
      cwd: checkPath || undefined,
      guardedTexts,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_WORKTREE_MS,
    },
    deps,
  )

  if (!res.ok) {
    const classification = classifyOrcaDispatchFailure({
      err: res.err ?? { code: res.errorCode ?? res.exitCode, killed: res.reason === 'timeout', message: res.message },
      parsed: res.parsed ?? { ok: false, error: { code: res.errorCode, message: res.message } },
    })
    return {
      ok: false,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: classification.errorCode,
      message: res.message,
      classification,
      pathBDecision: classifyPathBPreLaunchFailure(classification),
    }
  }

  const fields = parseOrcaDispatchResult(res.receipt)
  const wtObj = isPlainObject(res.result.worktree) ? res.result.worktree : res.result
  const worktreeId = firstNonEmpty(wtObj.id, wtObj.worktreeId, res.result.worktreeId, fields.worktreeId)

  if (
    !fields.ok
    || !worktreeId
    || fields.replayed
    || fields.worktreeCreateOutcome === 'unknown'
    || fields.state === 'failed'
    || fields.state === 'outcome_unknown'
    || fields.state === 'start_unknown'
  ) {
    const classification = classifyOrcaDispatchFailure({ parsed: res.receipt })
    const message = sanitizeCliErrorText(
      fields.warning
      ?? (fields.worktreeCreateOutcome === 'unknown'
        ? 'Orca CLI returned worktreeCreateOutcome=unknown'
        : fields.replayed
          ? 'Orca CLI returned replayed=true (uncertain outcome)'
          : 'orca worktree create 未返回有效的 worktreeId'),
    )
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_receipt',
      errorCode: classification.errorCode,
      message,
      classification: { ...classification, uncertain: true, errorClass: 'uncertain' },
      pathBDecision: classifyPathBPreLaunchFailure({ ...classification, uncertain: true, errorClass: 'uncertain' }),
    }
  }

  const launch: LaunchOutcome | undefined = fields.handle
    ? {
        kind: fields.surfaceKind === 'chat' ? 'chat' : 'terminal',
        handle: fields.handle,
        ...(fields.orcaSessionId ? { orcaSessionId: fields.orcaSessionId } : {}),
        ...(fields.terminalId ? { terminalId: fields.terminalId } : {}),
        workspaceId: fields.workspaceId ?? worktreeId,
        surface: resolvedSurface,
        ...(promptFile ? { promptFile } : {}),
        promptOutcome: fields.promptOutcome,
        promptWarning: fields.promptWarning,
        raw: isPlainObject(res.result.launch) ? res.result.launch : res.result,
      }
    : undefined

  return {
    ok: true,
    parsed: fields,
    worktree: {
      worktreeId,
      ...(nonEmptyString(wtObj.path) ? { path: nonEmptyString(wtObj.path) } : {}),
      ...(nonEmptyString(wtObj.branch) ? { branch: nonEmptyString(wtObj.branch) } : {}),
      ...(nonEmptyString(wtObj.displayName ?? wtObj.name) ? { name: nonEmptyString(wtObj.displayName ?? wtObj.name) } : {}),
      ...(promptFile ? { promptFile } : {}),
      ...(launch ? { launch } : {}),
      raw: res.result,
    },
  }
}

// ---------------------------------------------------------------------------
// 4. Chat Continuation, Terminal Relay, Chat Rename, References, Worktree PS & VM Doctor
// ---------------------------------------------------------------------------

export interface SendChatMessageParams {
  readonly orcaSessionId: string
  readonly text: string
  readonly now?: boolean
  readonly retryRequestId?: string
  readonly hostId?: string | null
  readonly promptSpillDir?: string | null
}

export type SendChatMessageResult =
  | {
      readonly ok: true
      readonly requestId?: string
      readonly promptFile?: string
      readonly receipt: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string
      readonly message: string
    }

export async function sendChatMessage(
  params: SendChatMessageParams,
  deps: OrcaCliTransportDeps = {},
): Promise<SendChatMessageResult> {
  if (classifyHostKind(params.hostId) !== 'local') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      message: `非本机宿主（${String(params.hostId)}）不支持本地 Chat 续写`,
    }
  }
  const sessionArg = normalizeOrcaSessionArg(params.orcaSessionId)
  const rawText = typeof params.text === 'string' ? params.text : ''
  if (!sessionArg || rawText.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'orcaSessionId and non-empty text are required',
    }
  }

  const cliPath = await (deps.resolveCli ?? resolveOrcaCliPath)(deps)
  const prepared = await prepareGuardedCliText(rawText, {
    platform: deps.platform,
    cliPath,
    spillDir: nonEmptyString(params.promptSpillDir ?? deps.promptSpillDir) || undefined,
    now: deps.now,
  })
  if (!prepared.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: prepared.reason === 'spill_failed' ? 'argv_too_large' : prepared.reason,
      message: prepared.message,
    }
  }

  const args = ['agent', 'send', sessionArg, prepared.text]
  if (params.now) args.push('--now')
  if (nonEmptyString(params.retryRequestId)) {
    args.push('--retry-request', nonEmptyString(params.retryRequestId))
  }
  args.push('--json')

  const res = await runOrcaCliJson(
    {
      args,
      hostId: params.hostId,
      guardedTexts: [prepared.text],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: res.errorCode,
      message: res.message,
    }
  }
  const mutationObj = isPlainObject(res.result.mutation) ? res.result.mutation : null
  const requestId =
    nonEmptyString(mutationObj?.requestId)
    || nonEmptyString(res.result.requestId)
    || nonEmptyString(res.receipt.id)
    || undefined
  return {
    ok: true,
    ...(requestId ? { requestId } : {}),
    ...(prepared.spilled ? { promptFile: prepared.promptFile } : {}),
    receipt: res.result,
  }
}

export interface WaitForAgentRequestParams {
  readonly requestId: string
  readonly timeoutSeconds?: number
  readonly hostId?: string | null
}

export type WaitForAgentRequestResult =
  | {
      readonly ok: true
      readonly requestId: string
      readonly status: string
      readonly turn?: string
      readonly outcome?: string
      readonly receipt: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string
      readonly message: string
    }

/**
 * Wait for a Chat message turn submitted via `orca agent send` using T1-verified
 * `orca agent wait <requestId> [--timeout <s>] --environment local --json`.
 * Runs in sanitized ambient env (zero `ORCA_*` identity vars required).
 */
export async function waitForAgentRequest(
  params: WaitForAgentRequestParams,
  deps: OrcaCliTransportDeps = {},
): Promise<WaitForAgentRequestResult> {
  if (classifyHostKind(params.hostId) !== 'local') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      message: `非本机宿主（${String(params.hostId)}）不支持本地 agent wait`,
    }
  }
  const requestId = nonEmptyString(params.requestId)
  if (!requestId) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'requestId is required',
    }
  }
  const timeoutSec =
    typeof params.timeoutSeconds === 'number' && Number.isFinite(params.timeoutSeconds) && params.timeoutSeconds > 0
      ? Math.min(600, Math.max(1, Math.floor(params.timeoutSeconds)))
      : undefined
  const args = ['agent', 'wait', requestId]
  if (timeoutSec !== undefined) {
    args.push('--timeout', String(timeoutSec))
  }
  args.push('--json')
  const cliTimeoutMs =
    deps.timeoutMs ?? (timeoutSec !== undefined ? Math.max((timeoutSec + 5) * 1000, ORCA_CLI_TIMEOUT_LAUNCH_MS) : ORCA_CLI_TIMEOUT_LAUNCH_MS)

  const res = await runOrcaCliJson(
    {
      args,
      hostId: params.hostId,
      timeoutMs: cliTimeoutMs,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: res.errorCode,
      message: res.message,
    }
  }
  return {
    ok: true,
    requestId,
    status: nonEmptyString(res.result.status) || 'done',
    ...(nonEmptyString(res.result.turn) ? { turn: nonEmptyString(res.result.turn) } : {}),
    ...(nonEmptyString(res.result.outcome) ? { outcome: nonEmptyString(res.result.outcome) } : {}),
    receipt: res.result,
  }
}

export interface SendAndWaitChatMessageParams extends SendChatMessageParams {
  readonly wait?: boolean
  readonly waitTimeoutSeconds?: number
}

export type SendAndWaitChatMessageResult =
  | {
      readonly ok: true
      readonly requestId?: string
      readonly promptFile?: string
      readonly receipt: Record<string, unknown>
      readonly waitResult?: Extract<WaitForAgentRequestResult, { readonly ok: true }>
      readonly waitError?: string
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string
      readonly message: string
    }

/**
 * T1-verified Coordinator instruction transport: `orca agent send` (reading `result.mutation.requestId`)
 * followed by `orca agent wait <requestId>` when `wait !== false` and a request ID is returned.
 */
export async function sendAndWaitChatMessage(
  params: SendAndWaitChatMessageParams,
  deps: OrcaCliTransportDeps = {},
): Promise<SendAndWaitChatMessageResult> {
  const sent = await sendChatMessage(params, deps)
  if (!sent.ok) return sent
  if (params.wait === false || !sent.requestId) {
    return sent
  }
  const waited = await waitForAgentRequest(
    {
      requestId: sent.requestId,
      timeoutSeconds: params.waitTimeoutSeconds,
      hostId: params.hostId,
    },
    deps,
  )
  if (!waited.ok) {
    return {
      ...sent,
      waitError: waited.message,
    }
  }
  return {
    ...sent,
    waitResult: waited,
  }
}

export interface SendTerminalPromptParams {
  readonly terminalId: string
  readonly text: string
  readonly enter?: boolean
  readonly hostId?: string | null
  readonly promptSpillDir?: string | null
}

export type SendTerminalPromptResult =
  | {
      readonly ok: true
      readonly cliPath: string
      readonly promptFile?: string
      readonly receipt: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly message: string
      readonly exitCode?: number | string | null
    }

export async function sendTerminalPrompt(
  params: SendTerminalPromptParams,
  deps: OrcaCliTransportDeps = {},
): Promise<SendTerminalPromptResult> {
  if (classifyHostKind(params.hostId) !== 'local') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      message: `非本机宿主（${String(params.hostId)}）不支持本地 Orca CLI 终端中继`,
    }
  }
  const terminalId = nonEmptyString(params.terminalId)
  const rawText = typeof params.text === 'string' ? params.text : ''
  if (!terminalId) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'terminalId must be a non-empty string' }
  }
  if (rawText.trim() === '') {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'text must be a non-empty string' }
  }

  const cliPath = await (deps.resolveCli ?? resolveOrcaCliPath)(deps)
  const prepared = await prepareGuardedCliText(rawText, {
    platform: deps.platform,
    cliPath,
    spillDir: nonEmptyString(params.promptSpillDir ?? deps.promptSpillDir) || undefined,
    now: deps.now,
  })
  if (!prepared.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: prepared.reason === 'spill_failed' ? 'argv_too_large' : prepared.reason,
      message: prepared.message,
    }
  }

  const args = ['terminal', 'send', '--terminal', terminalId, '--text', prepared.text]
  if (params.enter !== false) args.push('--enter')
  args.push('--json')

  const res = await runOrcaCliJson(
    {
      args,
      hostId: params.hostId,
      guardedTexts: [prepared.text],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: res.reason,
      message: res.message,
      exitCode: res.exitCode,
    }
  }
  return {
    ok: true,
    cliPath: res.cliPath,
    ...(prepared.spilled ? { promptFile: prepared.promptFile } : {}),
    receipt: res.receipt,
  }
}

/**
 * Best-effort Chat tab rename (`<= 48` chars, pure UUID session ID without `orca_session_id:` prefix).
 */
export async function renameChatTab(
  params: { readonly orcaSessionId: string; readonly title: string; readonly hostId?: string | null },
  deps: OrcaCliTransportDeps = {},
): Promise<{ readonly ok: boolean; readonly title?: string; readonly message?: string }> {
  const sessionId = stripOrcaSessionPrefix(params.orcaSessionId)
  const title = params.title.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48)
  if (!sessionId || !title) {
    return { ok: false, message: 'invalid session or title' }
  }
  const res = await runOrcaCliJson(
    {
      args: ['chat', 'rename', '--session', sessionId, '--name', title, '--json'],
      hostId: params.hostId,
      guardedTexts: [title],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, message: res.message }
  return { ok: true, title }
}

export async function attachReference(
  params: { readonly worktreeSelector: string; readonly url: string; readonly hostId?: string | null },
  deps: OrcaCliTransportDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly message: string }
> {
  const selector = nonEmptyString(params.worktreeSelector)
  const url = nonEmptyString(params.url)
  if (!selector || !/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'worktreeSelector and http(s) url are required',
    }
  }
  const res = await runOrcaCliJson(
    {
      args: ['reference', 'add', url, '--worktree', selector, '--json'],
      hostId: params.hostId,
      guardedTexts: [url],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) {
    return { ok: false, code: 'relay_failed', reason: res.reason, message: res.message }
  }
  return { ok: true, result: res.result }
}

export async function listReferences(
  params: { readonly worktreeSelector: string; readonly hostId?: string | null },
  deps: OrcaCliTransportDeps = {},
): Promise<
  | { readonly ok: true; readonly references: Array<Record<string, unknown>>; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const selector = nonEmptyString(params.worktreeSelector)
  if (!selector) {
    return { ok: false, reason: 'invalid_params', message: 'worktreeSelector is required' }
  }
  const res = await runOrcaCliJson(
    {
      args: ['reference', 'list', '--worktree', selector, '--json'],
      hostId: params.hostId,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message }
  const rawRefs = Array.isArray(res.result.references)
    ? res.result.references
    : Array.isArray(res.result.items)
      ? res.result.items
      : []
  const references = rawRefs.filter(isPlainObject)
  return { ok: true, references, result: res.result }
}

export interface WorktreePsEntry {
  readonly worktreeId: string
  readonly repoId?: string
  readonly hostId: string
  readonly path: string
  readonly branch: string | null
  readonly displayName: string
  readonly status?: string
  readonly linkedIssue?: Record<string, unknown> | number | string | null
  readonly linkedPR?: Record<string, unknown> | number | string | null
  readonly linkedGitLabMR?: Record<string, unknown> | number | string | null
  readonly linkedGitLabIssue?: Record<string, unknown> | number | string | null
  readonly linkedItems?: ReadonlyArray<Record<string, unknown>>
}

export async function listWorktreePs(
  params: { readonly limit?: number; readonly hostId?: string | null } = {},
  deps: OrcaCliTransportDeps = {},
): Promise<
  | { readonly ok: true; readonly worktrees: WorktreePsEntry[] }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(100, Math.floor(params.limit)) : 50
  const res = await runOrcaCliJson(
    {
      args: ['worktree', 'ps', '--limit', String(limit), '--json'],
      hostId: params.hostId,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message }
  const raw = Array.isArray(res.result.worktrees) ? res.result.worktrees : []
  const worktrees: WorktreePsEntry[] = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const worktreeId = nonEmptyString(item.worktreeId)
    const wtPath = nonEmptyString(item.path)
    if (!worktreeId && !wtPath) continue
    worktrees.push({
      worktreeId,
      ...(nonEmptyString(item.repoId) ? { repoId: nonEmptyString(item.repoId) } : {}),
      hostId: nonEmptyString(item.hostId) || 'local',
      path: wtPath,
      branch: typeof item.branch === 'string' ? item.branch : null,
      displayName: nonEmptyString(item.displayName),
      ...(nonEmptyString(item.status) ? { status: nonEmptyString(item.status) } : {}),
      linkedIssue: (item.linkedIssue as WorktreePsEntry['linkedIssue']) ?? null,
      linkedPR: (item.linkedPR as WorktreePsEntry['linkedPR']) ?? null,
      linkedGitLabMR: (item.linkedGitLabMR as WorktreePsEntry['linkedGitLabMR']) ?? null,
      linkedGitLabIssue: (item.linkedGitLabIssue as WorktreePsEntry['linkedGitLabIssue']) ?? null,
      ...(Array.isArray(item.linkedItems) ? { linkedItems: item.linkedItems.filter(isPlainObject) } : {}),
    })
  }
  return { ok: true, worktrees }
}

export interface ParsedVmEnvDoctorCheck {
  readonly id: string
  readonly category?: string
  readonly status: 'pass' | 'warn' | 'fail' | string
  readonly message: string
  readonly remediation?: string
}

export function parseVmEnvDoctorChecks(raw: Record<string, unknown>): ParsedVmEnvDoctorCheck[] {
  const list = Array.isArray(raw.checks) ? raw.checks : []
  const out: ParsedVmEnvDoctorCheck[] = []
  for (const item of list) {
    if (!isPlainObject(item)) continue
    const id = nonEmptyString(item.id) || `check_${out.length + 1}`
    const status = nonEmptyString(item.status).toLowerCase() || 'unknown'
    const message = nonEmptyString(item.message)
    const category = nonEmptyString(item.category) || undefined
    const remediation = nonEmptyString(item.remediation) || undefined
    out.push({
      id,
      ...(category ? { category } : {}),
      status,
      message,
      ...(remediation ? { remediation } : {}),
    })
  }
  return out
}

export function summarizeVmEnvDoctor(raw: Record<string, unknown>): {
  readonly healthy: boolean
  readonly status: 'healthy' | 'issues'
  readonly summary: string
  readonly checks: ParsedVmEnvDoctorCheck[]
} {
  const checks = parseVmEnvDoctorChecks(raw)
  const passCount = checks.filter((c) => c.status === 'pass' || c.status === 'ok').length
  const warnCount = checks.filter((c) => c.status === 'warn' || c.status === 'warning').length
  const failCount = checks.filter((c) => c.status === 'fail' || c.status === 'error').length
  const healthy = raw.ok !== false && raw.healthy !== false && failCount === 0
  const explicitSummary = nonEmptyString(raw.summary)

  let summary = explicitSummary
  if (!summary) {
    if (checks.length > 0) {
      if (failCount > 0) {
        summary = `Orca 运行环境存在 ${failCount} 项异常、${warnCount} 项提醒（${passCount}/${checks.length} 通过）`
      } else if (warnCount > 0) {
        summary = `Orca 运行环境检查通过，含 ${warnCount} 项提醒（${passCount}/${checks.length} 通过）`
      } else {
        summary = `Orca 运行环境检查全部通过（${passCount}/${checks.length}）`
      }
    } else {
      summary = healthy ? 'Orca 运行环境检查通过' : 'Orca 运行环境存在待处理项'
    }
  }

  return {
    healthy,
    status: healthy ? 'healthy' : 'issues',
    summary,
    checks,
  }
}

export async function runVmEnvDoctor(
  params: { readonly cwd?: string | null; readonly runSetup?: boolean; readonly hostId?: string | null } = {},
  deps: OrcaCliTransportDeps = {},
): Promise<
  | {
      readonly ok: true
      readonly healthy: boolean
      readonly status: 'healthy' | 'issues'
      readonly summary: string
      readonly checks: ParsedVmEnvDoctorCheck[]
      readonly result: Record<string, unknown>
    }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const args = ['vm', 'env', 'doctor']
  if (nonEmptyString(params.cwd)) {
    args.push('--path', nonEmptyString(params.cwd))
  }
  if (params.runSetup) {
    args.push('--run-setup')
  }
  args.push('--json')
  const res = await runOrcaCliJson(
    {
      args,
      hostId: params.hostId,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
      allowNonZeroJson: true,
    },
    deps,
  )
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message }
  const summary = summarizeVmEnvDoctor(res.result)
  return {
    ok: true,
    ...summary,
    result: res.result,
  }
}

/** Explicit helper documenting that `workspaceIsolation` is typed from shared `orca-types.ts`. */
export type PathBWorkspaceIsolation = WorkspaceIsolation
