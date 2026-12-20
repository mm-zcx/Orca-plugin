import { normalizeModelId, normalizeOrcaAgent } from './routing.js';

export const COOLDOWN_REASON_KINDS = Object.freeze([
  'usage_limit',
  'rate_limit_429',
  'model_unavailable',
  'auth_or_billing',
  'cli_missing',
  'manual',
]);

export const MAX_COOLDOWN_MESSAGE_LENGTH = 240;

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
]);

const BUSINESS_FAILURE_KINDS = new Set([
  'worker_done_failed',
  'worker_done',
  'contextfull',
  'providersafetystopped',
  'cancelled',
  'canceled',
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
]);

const AUTH_FAILURE_KINDS = new Set([
  'notsignedin',
  'antigravityauthunreachable',
  'authentication_required',
  'authentication_unconfigured',
  'unauthorized',
]);

const CLI_MISSING_FAILURE_KINDS = new Set([
  'climissing',
  'worker_agent_unavailable',
  'not_installed',
  'enoent',
]);

export const MODEL_SCOPED_USAGE_LIMIT_RE = /exhausted your capacity on this model|quota on this model|capacity on this model|model quota|rate limit.*this model|this model.*(?:quota|capacity|limit)/i;
export const RATE_LIMIT_429_RE = /\b429\b|rate[_ -]?limit(?:_error|ed)?|overloaded(?:_error)?|resource_exhausted|too many requests|concurrent(?:ly)?(?:\s+\w+){0,3}\s+(?:limit|max|exceeded|too many)|concurrency[_ -]?limit|capacity unavailable/i;
export const BILLING_EXHAUSTED_RE = /insufficient[\s_-]+(?:balance|quota|credits?|funds)|credit[\s_-]+limit[\s_-]+exceeded|payment[\s_-]+required|billing[_ -]?error|x-ratelimit-limit-[a-z0-9_-]*:\s*0\b|out of credits/i;

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

export function sanitizeCooldownMessage(raw, fallback = '') {
  const source = isNonEmptyString(raw) ? raw : fallback;
  if (!isNonEmptyString(source)) return '';
  const collapsed = source.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (collapsed.length <= MAX_COOLDOWN_MESSAGE_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_COOLDOWN_MESSAGE_LENGTH - 1)}…`;
}

/**
 * Parse a provider `resetsAt` timestamp (ISO string or epoch ms/s) into epoch milliseconds.
 * Returns null if missing or unparseable.
 */
export function parseResetsAtMs(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    // Heuristic: epoch seconds (< 1e11) vs epoch ms (>= 1e11)
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseResetsAtMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeKindKey(raw) {
  if (!isNonEmptyString(raw)) return '';
  return raw.trim().toLowerCase();
}

function rejectResult(agent, model, skippedReason) {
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
  };
}

function acceptResult({
  agent,
  concreteModel,
  scope,
  reasonKind,
  isBillingExhaustion = false,
  resetsAtMs = null,
  message = '',
}) {
  const resolvedScope = scope === 'model' && concreteModel ? 'model' : 'agent';
  const resolvedModel = resolvedScope === 'model' ? concreteModel : null;
  const key = resolvedScope === 'model'
    ? `model:${agent}:${resolvedModel}`
    : `agent:${agent}`;

  return {
    applied: true,
    eligible: true,
    scope: resolvedScope,
    key,
    agent,
    model: resolvedModel,
    reasonKind,
    isBillingExhaustion: Boolean(isBillingExhaustion),
    skippedReason: null,
    resetsAtMs,
    message: sanitizeCooldownMessage(message, reasonKind),
  };
}

/**
 * Shared pure failure classifier (ADR-0006 §4.2, ADR-0007 §2.1, #94 §2).
 *
 * Consumed by:
 * - `tar_config(action="cooldown_set")` (Path A Coordinator structured failure reports)
 * - Path B Quick Dispatch deterministic pre-launch refusal handling
 * - Plugin Worker passive local Structured Chat probe
 *
 * Strictly enforces:
 * - Hard rejection (`applied: false`) of ALL `#94` `uncertain` states and live Terminal plain text
 * - Hard rejection (`applied: false`) of business/normal failures
 * - Model-level scope for `modelUnavailable` and model-scoped `usageLimitReached`
 * - Agent-level scope for account quota, 429/overload, corroborated `providerResponseFailed`, billing/auth, CLI missing
 */
export function classifyFailureForCooldown(signal = {}) {
  const src = signal && typeof signal === 'object' ? signal : {};
  const agent = normalizeOrcaAgent(src.agent);
  const concreteModel = isNonEmptyString(src.model) && normalizeModelId(src.model) !== 'auto'
    ? normalizeModelId(src.model)
    : null;

  if (!agent) {
    return rejectResult(null, concreteModel, 'invalid_agent');
  }

  const kindKey = normalizeKindKey(src.failureKind ?? src.kind ?? src.errorCode);
  const sourceKey = normalizeKindKey(src.source);
  const workerStateKey = normalizeKindKey(src.workerState);
  const receiptStateKey = normalizeKindKey(src.receiptState);
  const livenessVerdictKey = normalizeKindKey(src.livenessVerdict);
  const worktreeOutcomeKey = normalizeKindKey(src.worktreeCreateOutcome);
  const stageActivityKey = normalizeKindKey(src.stageActivity);
  const observationKindKey = normalizeKindKey(src.observationKind);
  const stopReasonKey = normalizeKindKey(src.stopReason);
  const toneKey = normalizeKindKey(src.tone);

  const detailText = isNonEmptyString(src.detailText)
    ? src.detailText.trim()
    : (isNonEmptyString(src.detail?.text) ? src.detail.text.trim() : '');
  const rawMessage = isNonEmptyString(src.message) ? src.message.trim() : '';
  const combinedText = [detailText, rawMessage].filter(Boolean).join(' ').trim();
  const displayMessage = detailText || rawMessage || (isNonEmptyString(src.failureKind) ? src.failureKind.trim() : '');
  const httpStatus = Number.isInteger(src.httpStatus)
    ? src.httpStatus
    : (Number.isInteger(src.retry?.status) ? src.retry.status : null);
  const resetsAtMs = parseResetsAtMs(src.resetsAt ?? src.usageLimit?.resetsAt);

  // 1. Hard exclusion: ALL #94 `uncertain` states MUST NEVER trigger cooldown
  if (
    src.uncertain === true
    || src.replayed === true
    || worktreeOutcomeKey === 'unknown'
    || livenessVerdictKey === 'unverifiable'
    || workerStateKey === 'starting'
    || workerStateKey === 'start_unknown'
    || receiptStateKey === 'outcome_unknown'
    || stageActivityKey === 'modelwait'
    || UNCERTAIN_FAILURE_KINDS.has(kindKey)
  ) {
    return rejectResult(agent, concreteModel, 'uncertain_signal_rejected');
  }

  // 2. Hard exclusion: live Terminal plain text & bare uncorroborated `agent.status.changed`
  if (sourceKey === 'terminal') {
    return rejectResult(agent, concreteModel, 'live_terminal_text_rejected');
  }
  if (sourceKey === 'agent_status_changed' && !kindKey && stopReasonKey !== 'error') {
    return rejectResult(agent, concreteModel, 'uncorroborated_status_event');
  }

  // 3. Hard exclusion: business / normal / interactive / parameter failures
  if (
    observationKindKey === 'agentwait'
    || BUSINESS_FAILURE_KINDS.has(kindKey)
  ) {
    return rejectResult(agent, concreteModel, 'business_failure_not_cooldownable');
  }

  // 4. Positive classification matrix (ADR-0006 §4.2)

  // 4a. modelUnavailable -> model scope (falls back to agent only if model unknown)
  if (kindKey === 'modelunavailable') {
    return acceptResult({
      agent,
      concreteModel,
      scope: concreteModel ? 'model' : 'agent',
      reasonKind: 'model_unavailable',
      resetsAtMs,
      message: displayMessage || 'Model unavailable',
    });
  }

  // 4b. usageLimitReached -> model scope when model-scoped message + known model; else agent scope
  if (kindKey === 'usagelimitreached') {
    const isModelScoped = Boolean(concreteModel && MODEL_SCOPED_USAGE_LIMIT_RE.test(combinedText));
    return acceptResult({
      agent,
      concreteModel,
      scope: isModelScoped ? 'model' : 'agent',
      reasonKind: 'usage_limit',
      resetsAtMs,
      message: displayMessage || 'Usage limit reached',
    });
  }

  // 4c. providerUnavailable -> agent scope (rate_limit_429, or auth_or_billing if billing exhaustion)
  if (kindKey === 'providerunavailable') {
    const isBilling = httpStatus === 402 || BILLING_EXHAUSTED_RE.test(combinedText);
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: isBilling ? 'auth_or_billing' : 'rate_limit_429',
      isBillingExhaustion: isBilling,
      resetsAtMs,
      message: displayMessage || 'Provider unavailable (429/overloaded)',
    });
  }

  // 4d. providerResponseFailed / providerFrame -> requires 429/overload/billing corroboration
  if (kindKey === 'providerresponsefailed' || kindKey === 'providerframe') {
    if (kindKey === 'providerframe' && toneKey && toneKey !== 'error') {
      return rejectResult(agent, concreteModel, 'uncorroborated_provider_error');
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
      });
    }
    if (httpStatus === 429 || httpStatus === 529 || RATE_LIMIT_429_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'rate_limit_429',
        resetsAtMs,
        message: displayMessage || 'Provider rate limit / overloaded',
      });
    }
    return rejectResult(agent, concreteModel, 'uncorroborated_provider_error');
  }

  // 4e. Auth failures -> agent scope (auth_or_billing, auto-healable when catalog probe shows available)
  if (AUTH_FAILURE_KINDS.has(kindKey)) {
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: 'auth_or_billing',
      isBillingExhaustion: false,
      resetsAtMs,
      message: displayMessage || `Authentication error (${kindKey})`,
    });
  }

  // 4f. CLI missing / not installed -> agent scope (cli_missing, auto-healable)
  if (CLI_MISSING_FAILURE_KINDS.has(kindKey)) {
    return acceptResult({
      agent,
      concreteModel,
      scope: 'agent',
      reasonKind: 'cli_missing',
      resetsAtMs,
      message: displayMessage || `Agent CLI unavailable (${kindKey})`,
    });
  }

  // 4g. DSH/ACP `stopReason: "error"` with corroborated billing or 429 text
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
      });
    }
    if (httpStatus === 429 || httpStatus === 529 || RATE_LIMIT_429_RE.test(combinedText)) {
      return acceptResult({
        agent,
        concreteModel,
        scope: 'agent',
        reasonKind: 'rate_limit_429',
        resetsAtMs,
        message: displayMessage || 'Provider rate limit / overloaded',
      });
    }
    return rejectResult(agent, concreteModel, 'uncorroborated_provider_error');
  }

  return rejectResult(agent, concreteModel, 'unrecognized_failure_kind');
}

/**
 * Extract the newest terminal `role === "system"` structured failure block from a
 * Structured Chat transcript (`worker-read --json` or `orca agent read --json`, ADR-0007 §2.3).
 * Returns null if no structured failure block is present.
 */
export function extractStructuredFailureFromTranscript(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role !== 'system') continue;
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];

    for (let b = blocks.length - 1; b >= 0; b -= 1) {
      const block = blocks[b];
      if (!block || typeof block !== 'object') continue;

      if (block.failure && typeof block.failure === 'object') {
        const f = block.failure;
        return {
          failureKind: f.kind || '',
          detailText: f.detail?.text || f.message || '',
          message: f.message || f.title || '',
          httpStatus: Number.isInteger(f.retry?.status)
            ? f.retry.status
            : (Number.isInteger(f.httpStatus) ? f.httpStatus : null),
          resetsAt: f.usageLimit?.resetsAt ?? f.resetsAt ?? null,
          model: f.model || msg.model || null,
          source: 'auto_structured',
        };
      }

      if (block.providerFrame && typeof block.providerFrame === 'object' && block.providerFrame.tone === 'error') {
        const pf = block.providerFrame;
        return {
          failureKind: 'providerFrame',
          tone: pf.tone,
          detailText: pf.detail?.text || pf.text || pf.message || '',
          message: pf.title || pf.message || '',
          httpStatus: Number.isInteger(pf.httpStatus) ? pf.httpStatus : null,
          resetsAt: pf.resetsAt ?? null,
          model: pf.model || msg.model || null,
          source: 'auto_structured',
        };
      }
    }
  }

  return null;
}
