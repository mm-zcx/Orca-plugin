/**
 * Single shared pure failure classifier for dual-granularity cooldowns
 * (ADR-0006 §4.2, ADR-0007 §2.1, ADR-0009 §4.1).
 *
 * Strictly enforces:
 * - Hard rejection (`applied: false`) of ALL `uncertain` states and live Terminal plain text
 * - Hard rejection (`applied: false`) of business/normal failures
 * - Model-level scope for `modelUnavailable` and model-scoped `usageLimitReached`
 * - Agent-level scope for account quota, 429/overload, corroborated `providerResponseFailed`,
 *   billing/auth, and CLI missing
 */
import type { CooldownReasonKind } from '../orca-types.ts'

export const COOLDOWN_REASON_KINDS: readonly CooldownReasonKind[] = Object.freeze([
  'usage_limit',
  'rate_limit_429',
  'model_unavailable',
  'auth_or_billing',
  'cli_missing',
  'manual',
])

export const MAX_COOLDOWN_MESSAGE_LENGTH = 240

const UNCERTAIN_FAILURE_KINDS = new Set([
  'outcome_unknown',
  'start_unknown',
  'starting',
  'unverifiable',
  'agent_session_operation_unknown',
  'agent_session_operation_expired',
  'worktree_create_outcome_unknown',
  'worktreecreateoutcome_unknown',
  'providerretrying',
  'modelwait',
  'runtime_timeout',
  'timeout',
  'etimedout',
  'uncertain',
  'interruption',
  'interrupted',
  'unconfirmed',
])

const BUSINESS_FAILURE_KINDS = new Set([
  'worker_done_failed',
  'worker_done',
  'contextfull',
  'providersafetystopped',
  'cancelled',
  'canceled',
  'cancellation',
  'attachmentinvalid',
  'commandrefused',
  'agentwait',
  'observation.agentwait',
  'business_error',
  'invalid_argument',
  'capability_unsupported',
  'unsupported_capability',
  'not_a_git_repo',
  'selector_not_found',
  'selector_ambiguous',
])

const AUTH_FAILURE_KINDS = new Set([
  'notsignedin',
  'antigravityauthunreachable',
  'authentication_required',
  'authentication_unconfigured',
  'unauthorized',
])

const CLI_MISSING_FAILURE_KINDS = new Set([
  'climissing',
  'worker_agent_unavailable',
  'not_installed',
  'enoent',
])

export const MODEL_SCOPED_USAGE_LIMIT_RE =
  /exhausted your capacity on this model|quota on this model|capacity on this model|model quota|rate limit.*this model|this model.*(?:quota|capacity|limit)/i
export const RATE_LIMIT_429_RE =
  /\b429\b|rate[_ -]?limit(?:_error|ed)?|overloaded(?:_error)?|resource_exhausted|too many requests|concurrent(?:ly)?(?:\s+\w+){0,3}\s+(?:limit|max|exceeded|too many)|concurrency[_ -]?limit|capacity unavailable/i
export const BILLING_EXHAUSTED_RE =
  /insufficient[\s_-]+(?:balance|quota|credits?|funds)|credit[\s_-]+limit[\s_-]+exceeded|payment[\s_-]+required|billing[_ -]?error|x-ratelimit-limit-[a-z0-9_-]*:\s*0\b|out of credits|账户已欠费|主账号余额不足|套餐已到期/i

export const GLM_ERROR_CODE_RE = /\[(\d{4})\]\s*\[/
export const GLM_RESET_RE = /(?:您的)?限额将在\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s*重置/
export const DSH_QUOTA_RE = /(?:^|\b)(?:dsh:\s*)?QUOTA:\s*/
export const ACCOUNT_USAGE_LIMIT_RE =
  /all available accounts have exhausted|isAccountSpent|account\s+(?:quota|usage\s+limit|limit)\s+(?:exhausted|reached|exceeded)|Claude AI usage limit reached|You(?:'|\u2019)ve hit your (?:[\w-]+ )?limit\b/i

export type GlmQuotaReasonKind = 'usage_limit' | 'rate_limit_429' | 'auth_or_billing'

export interface GlmQuotaSignal {
  code: string
  reasonKind: GlmQuotaReasonKind
  isBillingExhaustion: boolean
  resetsAtMs: number | null
}

const GLM_ERROR_CODE_MAP: Readonly<
  Record<string, { reasonKind: GlmQuotaReasonKind; isBillingExhaustion: boolean }>
> = Object.freeze({
  '1308': { reasonKind: 'usage_limit', isBillingExhaustion: false },
  '1310': { reasonKind: 'usage_limit', isBillingExhaustion: false },
  '1302': { reasonKind: 'rate_limit_429', isBillingExhaustion: false },
  '1305': { reasonKind: 'rate_limit_429', isBillingExhaustion: false },
  '1309': { reasonKind: 'auth_or_billing', isBillingExhaustion: true },
  '1316': { reasonKind: 'auth_or_billing', isBillingExhaustion: true },
  '1317': { reasonKind: 'auth_or_billing', isBillingExhaustion: true },
  '1113': { reasonKind: 'auth_or_billing', isBillingExhaustion: true },
})

export function parseGlmResetTimeMs(text: string): number | null {
  if (!isNonEmptyString(text)) return null
  const match = GLM_RESET_RE.exec(text)
  if (!match?.[1]) return null
  const iso = `${match[1].replace(/\s+/, 'T')}+08:00`
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function parseGlmQuotaSignal(text: string): GlmQuotaSignal | null {
  if (!isNonEmptyString(text)) return null
  const globalRe = new RegExp(GLM_ERROR_CODE_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = globalRe.exec(text)) !== null) {
    const code = match[1]
    const mapped = GLM_ERROR_CODE_MAP[code]
    if (mapped) {
      return {
        code,
        reasonKind: mapped.reasonKind,
        isBillingExhaustion: mapped.isBillingExhaustion,
        resetsAtMs: parseGlmResetTimeMs(text),
      }
    }
  }
  return null
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function normalizeAgentId(raw: unknown): string | null {
  if (!isNonEmptyString(raw)) return null
  const key = raw.trim().toLowerCase()
  if (key === 'claude-code') return 'claude'
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) ? key : null
}

function normalizeModelToken(raw: unknown): string {
  if (!isNonEmptyString(raw)) return 'auto'
  const trimmed = raw.trim()
  const low = trimmed.toLowerCase()
  if (low === 'auto' || low === 'default' || low === 'inherit') return 'auto'
  return trimmed
}

export function sanitizeCooldownMessage(raw: unknown, fallback = ''): string {
  const source = isNonEmptyString(raw) ? raw : fallback
  if (!isNonEmptyString(source)) return ''
  const collapsed = source.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  if (collapsed.length <= MAX_COOLDOWN_MESSAGE_LENGTH) return collapsed
  return `${collapsed.slice(0, MAX_COOLDOWN_MESSAGE_LENGTH - 1)}…`
}

export function parseResetsAtMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseResetsAtMs(Number(trimmed))
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function normalizeKindKey(raw: unknown): string {
  if (!isNonEmptyString(raw)) return ''
  return raw.trim().toLowerCase()
}

export interface FailureSignalInput {
  agent?: string | null
  model?: string | null
  failureKind?: string | null
  kind?: string | null
  errorCode?: string | null
  source?: string | null
  workerState?: string | null
  receiptState?: string | null
  livenessVerdict?: string | null
  worktreeCreateOutcome?: string | null
  stageActivity?: string | null
  observationKind?: string | null
  stopReason?: string | null
  tone?: string | null
  detailText?: string | null
  detail?: { text?: string | null } | null
  message?: string | null
  httpStatus?: number | null
  retry?: { status?: number | null } | null
  resetsAt?: string | number | null
  usageLimit?: { resetsAt?: string | number | null } | null
  uncertain?: boolean
  replayed?: boolean
  hasLaunchHandle?: boolean
  hasResidualResources?: boolean
}

export interface FailureClassificationResult {
  applied: boolean
  eligible: boolean
  scope: 'agent' | 'model' | null
  key: string | null
  agent: string | null
  model: string | null
  reasonKind: CooldownReasonKind | null
  isBillingExhaustion: boolean
  skippedReason: string | null
  resetsAtMs: number | null
  message: string
}

function rejectResult(
  agent: string | null,
  model: string | null,
  skippedReason: string,
): FailureClassificationResult {
  return {
    applied: false,
    eligible: false,
    scope: null,
    key: null,
    agent,
    model,
    reasonKind: null,
    isBillingExhaustion: false,
    skippedReason,
    resetsAtMs: null,
    message: '',
  }
}

function acceptResult(args: {
  agent: string
  concreteModel: string | null
  scope: 'agent' | 'model'
  reasonKind: CooldownReasonKind
  isBillingExhaustion?: boolean
  resetsAtMs?: number | null
  message?: string
}): FailureClassificationResult {
  const resolvedScope: 'agent' | 'model' =
    args.scope === 'model' && args.concreteModel ? 'model' : 'agent'
  const resolvedModel = resolvedScope === 'model' ? args.concreteModel : null
  const key =
    resolvedScope === 'model'
      ? `model:${args.agent}:${resolvedModel}`
      : `agent:${args.agent}`

  return {
    applied: true,
    eligible: true,
    scope: resolvedScope,
    key,
    agent: args.agent,
    model: resolvedModel,
    reasonKind: args.reasonKind,
    isBillingExhaustion: Boolean(args.isBillingExhaustion),
    skippedReason: null,
    resetsAtMs: args.resetsAtMs ?? null,
    message: sanitizeCooldownMessage(args.message ?? '', args.reasonKind),
  }
}

export function classifyFailureForCooldown(
  signal: FailureSignalInput = {},
): FailureClassificationResult {
  const src = signal && typeof signal === 'object' ? signal : {}
  const agent = normalizeAgentId(src.agent)
  const normModel = isNonEmptyString(src.model) ? normalizeModelToken(src.model) : 'auto'
  const concreteModel = normModel !== 'auto' ? normModel : null

  if (!agent) {
    return rejectResult(null, concreteModel, 'invalid_agent')
  }

  const kindKey = normalizeKindKey(src.failureKind ?? src.kind ?? src.errorCode)
  const sourceKey = normalizeKindKey(src.source)
  const workerStateKey = normalizeKindKey(src.workerState)
  const receiptStateKey = normalizeKindKey(src.receiptState)
  const livenessVerdictKey = normalizeKindKey(src.livenessVerdict)
  const worktreeOutcomeKey = normalizeKindKey(src.worktreeCreateOutcome)
  const stageActivityKey = normalizeKindKey(src.stageActivity)
  const observationKindKey = normalizeKindKey(src.observationKind)
  const stopReasonKey = normalizeKindKey(src.stopReason)
  const toneKey = normalizeKindKey(src.tone)

  const detailText = isNonEmptyString(src.detailText)
    ? src.detailText.trim()
    : isNonEmptyString(src.detail?.text)
      ? src.detail.text.trim()
      : ''
  const rawMessage = isNonEmptyString(src.message) ? src.message.trim() : ''
  const combinedText = [detailText, rawMessage].filter(Boolean).join(' ').trim()
  const displayMessage =
    detailText || rawMessage || (isNonEmptyString(src.failureKind) ? src.failureKind.trim() : '')
  const httpStatus =
    typeof src.httpStatus === 'number' && Number.isInteger(src.httpStatus)
      ? src.httpStatus
      : typeof src.retry?.status === 'number' && Number.isInteger(src.retry.status)
        ? src.retry.status
        : null
  const resetsAtMs = parseResetsAtMs(src.resetsAt ?? src.usageLimit?.resetsAt)

  // 1. Hard exclusion: ALL uncertain states MUST NEVER trigger cooldown
  if (
    src.uncertain === true ||
    src.replayed === true ||
    src.hasLaunchHandle === true ||
    src.hasResidualResources === true ||
    worktreeOutcomeKey === 'unknown' ||
    livenessVerdictKey === 'unverifiable' ||
    workerStateKey === 'starting' ||
    workerStateKey === 'start_unknown' ||
    receiptStateKey === 'outcome_unknown' ||
    stageActivityKey === 'modelwait' ||
    UNCERTAIN_FAILURE_KINDS.has(kindKey)
  ) {
    return rejectResult(agent, concreteModel, 'uncertain_signal_rejected')
  }

  // 2. Hard exclusion: live Terminal plain text & bare uncorroborated agent.status.changed
  if (sourceKey === 'terminal') {
    return rejectResult(agent, concreteModel, 'live_terminal_text_rejected')
  }
  if (sourceKey === 'agent_status_changed' && !kindKey && stopReasonKey !== 'error') {
    return rejectResult(agent, concreteModel, 'uncorroborated_status_event')
  }

  // 3. Hard exclusion: business / normal / interactive / parameter failures
  if (observationKindKey === 'agentwait' || BUSINESS_FAILURE_KINDS.has(kindKey)) {
    return rejectResult(agent, concreteModel, 'business_failure_not_cooldownable')
  }

  // 4. Positive classification matrix
  if (kindKey === 'modelunavailable') {
    return acceptResult({
      agent,
      concreteModel,
      scope: concreteModel ? 'model' : 'agent',
      reasonKind: 'model_unavailable',
      resetsAtMs,
      message: displayMessage || 'Model unavailable',
    })
  }

  if (kindKey === 'usagelimitreached') {
    const isModelScoped = Boolean(concreteModel && MODEL_SCOPED_USAGE_LIMIT_RE.test(combinedText))
    return acceptResult({
      agent,
      concreteModel,
      scope: isModelScoped ? 'model' : 'agent',
      reasonKind: 'usage_limit',
      resetsAtMs: resetsAtMs ?? parseGlmResetTimeMs(combinedText),
      message: displayMessage || 'Usage limit reached',
    })
  }

  if (kindKey === 'providerunavailable') {
    const isBilling = httpStatus === 402 || BILLING_EXHAUSTED_RE.test(combinedText)
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: isBilling ? 'auth_or_billing' : 'rate_limit_429',
      isBillingExhaustion: isBilling,
      resetsAtMs,
      message: displayMessage || 'Provider unavailable (429/overloaded)',
    })
  }

  if (kindKey === 'providerresponsefailed' || kindKey === 'providerframe') {
    if (kindKey === 'providerframe' && toneKey && toneKey !== 'error') {
      return rejectResult(agent, concreteModel, 'uncorroborated_provider_error')
    }
    const glmSignal = parseGlmQuotaSignal(combinedText)
    if (glmSignal) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: glmSignal.reasonKind,
        isBillingExhaustion: glmSignal.isBillingExhaustion,
        resetsAtMs: glmSignal.resetsAtMs ?? resetsAtMs,
        message: displayMessage || `Zhipu error ${glmSignal.code}`,
      })
    }
    if (DSH_QUOTA_RE.test(combinedText) || ACCOUNT_USAGE_LIMIT_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'usage_limit',
        resetsAtMs: resetsAtMs ?? parseGlmResetTimeMs(combinedText),
        message: displayMessage || 'Account usage limit reached',
      })
    }
    if (httpStatus === 402 || BILLING_EXHAUSTED_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'auth_or_billing',
        isBillingExhaustion: true,
        resetsAtMs,
        message: displayMessage || 'Provider billing/balance exhausted',
      })
    }
    if (httpStatus === 429 || httpStatus === 529 || RATE_LIMIT_429_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'rate_limit_429',
        resetsAtMs,
        message: displayMessage || 'Provider rate limit / overloaded',
      })
    }
    return rejectResult(agent, concreteModel, 'uncorroborated_provider_error')
  }

  if (AUTH_FAILURE_KINDS.has(kindKey)) {
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: 'auth_or_billing',
      isBillingExhaustion: false,
      resetsAtMs,
      message: displayMessage || `Authentication error (${kindKey})`,
    })
  }

  if (CLI_MISSING_FAILURE_KINDS.has(kindKey)) {
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: 'cli_missing',
      resetsAtMs,
      message: displayMessage || `Agent CLI unavailable (${kindKey})`,
    })
  }

  if (stopReasonKey === 'error' && (!kindKey || kindKey === 'error')) {
    if (httpStatus === 402 || BILLING_EXHAUSTED_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'auth_or_billing',
        isBillingExhaustion: true,
        resetsAtMs,
        message: displayMessage || 'Provider billing/balance exhausted',
      })
    }
    if (httpStatus === 429 || httpStatus === 529 || RATE_LIMIT_429_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'rate_limit_429',
        resetsAtMs,
        message: displayMessage || 'Provider rate limit / overloaded',
      })
    }
    return rejectResult(agent, concreteModel, 'uncorroborated_provider_error')
  }

  return rejectResult(agent, concreteModel, 'unrecognized_failure_kind')
}

export interface StructuredTranscriptMessage {
  role?: string
  model?: string | null
  blocks?: Array<{
    failure?: {
      kind?: string
      title?: string
      message?: string
      model?: string | null
      httpStatus?: number | null
      resetsAt?: string | number | null
      detail?: { text?: string } | null
      retry?: { status?: number | null } | null
      usageLimit?: { resetsAt?: string | number | null } | null
    }
    providerFrame?: {
      tone?: string
      title?: string
      text?: string
      message?: string
      model?: string | null
      httpStatus?: number | null
      resetsAt?: string | number | null
      detail?: { text?: string } | null
    }
  }>
}

export function extractStructuredFailureFromTranscript(
  messages: unknown,
): FailureSignalInput | null {
  if (!Array.isArray(messages) || messages.length === 0) return null

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i] as StructuredTranscriptMessage | null | undefined
    if (!msg || typeof msg !== 'object') continue
    if (msg.role !== 'system') continue
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : []

    for (let b = blocks.length - 1; b >= 0; b -= 1) {
      const block = blocks[b]
      if (!block || typeof block !== 'object') continue

      if (block.failure && typeof block.failure === 'object') {
        const f = block.failure
        return {
          failureKind: f.kind || '',
          detailText: f.detail?.text || f.message || '',
          message: f.message || f.title || '',
          httpStatus:
            typeof f.retry?.status === 'number' && Number.isInteger(f.retry.status)
              ? f.retry.status
              : typeof f.httpStatus === 'number' && Number.isInteger(f.httpStatus)
                ? f.httpStatus
                : null,
          resetsAt: f.usageLimit?.resetsAt ?? f.resetsAt ?? null,
          model: f.model || msg.model || null,
          source: 'auto_structured',
        }
      }

      if (
        block.providerFrame &&
        typeof block.providerFrame === 'object' &&
        block.providerFrame.tone === 'error'
      ) {
        const pf = block.providerFrame
        return {
          failureKind: 'providerFrame',
          tone: pf.tone,
          detailText: pf.detail?.text || pf.text || pf.message || '',
          message: pf.title || pf.message || '',
          httpStatus:
            typeof pf.httpStatus === 'number' && Number.isInteger(pf.httpStatus)
              ? pf.httpStatus
              : null,
          resetsAt: pf.resetsAt ?? null,
          model: pf.model || msg.model || null,
          source: 'auto_structured',
        }
      }
    }
  }

  return null
}

export type CoordinatorFailoverAction = 'failover' | 'cooldown_only' | 'notify_uncertain' | 'ignore'

export interface CoordinatorFailoverDecision {
  readonly action: CoordinatorFailoverAction
  readonly reasonCode: string
  readonly resetsAtMs: number | null
  readonly detail: string
}

const UNCERTAIN_COORDINATOR_OUTCOMES = new Set(['unconfirmed', 'interruption', 'cancellation'])
const SETTLED_TURN_STATES = new Set(['settled', 'done', 'failed', 'idle', 'completed'])

/**
 * Pure Spec §5.1 / ADR-0014 #1 Coordinator Failover trigger classifier:
 * - Zhipu 1308/1310, 1309/1316/1317/1113, Antigravity account spent, dsh QUOTA:,
 *   engine unavailable / login invalid -> `failover` (cooldown first, then launch successor)
 * - Zhipu 1302/1305 & generic 429 rate limits -> `cooldown_only` (short cooldown, NEVER failover)
 * - `unconfirmed`, `interruption`, `cancellation`, or unrecognized/uncertain errors ->
 *   `notify_uncertain` (NEVER failover, NEVER cooldown; notify once & show 「立即接替」)
 */
export function classifyCoordinatorFailoverDecision(input: {
  readonly outcome?: string | null
  readonly mainAgentState?: string | null
  readonly reasonKind?: CooldownReasonKind | null
  readonly scope?: 'agent' | 'model' | null
  readonly glmCode?: string | null
  readonly resetsAtMs?: number | null
  readonly detailText?: string | null
  readonly skippedReason?: string | null
  readonly applied?: boolean
}): CoordinatorFailoverDecision {
  const outcome = normalizeKindKey(input.outcome)
  const turnState = normalizeKindKey(input.mainAgentState)
  const detail = sanitizeCooldownMessage(input.detailText ?? '', '')

  if (UNCERTAIN_COORDINATOR_OUTCOMES.has(outcome)) {
    return {
      action: 'notify_uncertain',
      reasonCode: outcome,
      resetsAtMs: null,
      detail: detail || `协调者上一轮结束状态不确定（${outcome}）`,
    }
  }

  if (outcome !== 'failure') {
    return {
      action: 'ignore',
      reasonCode: outcome || 'not_failure',
      resetsAtMs: null,
      detail: '',
    }
  }

  if (turnState && !SETTLED_TURN_STATES.has(turnState)) {
    return {
      action: 'ignore',
      reasonCode: 'turn_not_settled',
      resetsAtMs: null,
      detail: '',
    }
  }

  const glmSignal = detail ? parseGlmQuotaSignal(detail) : null
  const glmCode = input.glmCode || glmSignal?.code || null
  const resetsAtMs =
    typeof input.resetsAtMs === 'number' && Number.isFinite(input.resetsAtMs)
      ? input.resetsAtMs
      : (glmSignal?.resetsAtMs ?? (detail ? parseGlmResetTimeMs(detail) : null))

  if (input.applied && input.reasonKind) {
    if (input.reasonKind === 'rate_limit_429') {
      return {
        action: 'cooldown_only',
        reasonCode: glmCode || 'rate_limit_429',
        resetsAtMs,
        detail: detail || '速率/并发限制，仅短冷却不转移',
      }
    }

    if (
      input.reasonKind === 'usage_limit'
      || input.reasonKind === 'auth_or_billing'
      || input.reasonKind === 'cli_missing'
    ) {
      if (input.reasonKind === 'usage_limit' && input.scope === 'model' && !glmCode) {
        return {
          action: 'notify_uncertain',
          reasonCode: 'model_usage_limit',
          resetsAtMs,
          detail: detail || '仅单个模型受限，未自动切换协调者引擎',
        }
      }
      return {
        action: 'failover',
        reasonCode: glmCode || input.reasonKind,
        resetsAtMs,
        detail: detail || `协调者触发 ${glmCode || input.reasonKind}`,
      }
    }

    return {
      action: 'notify_uncertain',
      reasonCode: input.reasonKind,
      resetsAtMs,
      detail: detail || `协调者异常（${input.reasonKind}），未自动转移`,
    }
  }

  return {
    action: 'notify_uncertain',
    reasonCode: normalizeKindKey(input.skippedReason) || 'unrecognized_error',
    resetsAtMs: null,
    detail: detail || '协调者失败原因无法确认，未自动转移',
  }
}
