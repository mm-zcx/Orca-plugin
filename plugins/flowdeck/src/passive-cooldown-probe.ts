/**
 * plugins/flowdeck/src/passive-cooldown-probe.ts — 6-Gate Passive Structured Chat Cooldown Probe.
 *
 * Spec §4.4 / ADR-0007 §2.3 / ADR-0009:
 *   Gate 1: Only triggers when `mainAgent.outcome === 'failure'` AND effective `smartRouting === true`;
 *   Gate 2: Local-only (`classifyHostKind(hostId) === 'local'`, ZERO WSL wakeup, ZERO remote probing,
 *           ZERO `history:read` / `agent.listSessions`);
 *   Gate 3: Structured Chat only (`kind === 'chat'` verified against shared `<= 2s` local snapshot;
 *           NEVER reads Terminal PTY text);
 *   Gate 4: `500ms / paneKey` debounce + per-pane single-flight + read-only transcript probe
 *           (`readWorker(limit=5)` for active Workers, `readStructuredAgentSession(limit=5)` for Chat, 5s timeout);
 *   Gate 5: Extracts trailing `role === 'system'` structured `blocks[].failure` and passes through
 *           unified `classifyFailureForCooldown()`;
 *   Gate 6: Observe-and-cool only (`source: 'auto_structured'`, idempotent by `dispatchId`/`orcaSessionId`),
 *           updates `cooldowns.json`, schedules earliest-expiry `.unref()` self-heal timer, and
 *           refreshes `flowdeck-work` P0b badge — ZERO auto-retry and ZERO desktop notifications.
 *
 * Strictly zero `node:child_process` imports.
 */
import type { LiveLocalAgentEntry } from './orca-compat/catalog-and-concurrency.ts'
import { getSharedLiveLocalAgents } from './work-route-runtime.ts'
import { classifyHostKind, type OrcaCliTransportDeps } from './orca-compat/cli-transport.ts'
import {
  listWorkers,
  readStructuredAgentSession,
  readWorker,
  type OrchestrationObserverDeps,
} from './orca-compat/orchestration-observer.ts'
import { stripOrcaSessionPrefix } from './orca-compat/session-actions.ts'
import type { CooldownEntry, CooldownReasonKind } from './orca-types.ts'
import type { CooldownStore } from './routing/cooldown-store.ts'
import {
  classifyFailureForCooldown,
  extractStructuredFailureFromTranscript,
  parseGlmQuotaSignal,
} from './routing/failover-classifier.ts'

export const DEFAULT_PASSIVE_PROBE_DEBOUNCE_MS = 500
export const DEFAULT_PASSIVE_PROBE_TIMEOUT_MS = 5_000
export const DEFAULT_PASSIVE_PROBE_LIMIT = 5
const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/
const API_ERROR_PREFIX_RE = /^API Error\b/

export interface PassiveProbeEventPayload {
  readonly paneKey?: string | null
  readonly terminalId?: string | null
  readonly sessionId?: string | null
  readonly workspaceId?: string | null
  readonly hostId?: string | null
  readonly agent?: string | null
  readonly state?: string | null
  readonly mainAgent?: { readonly state?: string | null; readonly outcome?: string | null } | null
}

export interface PassiveProbeLocalAgentRow {
  readonly hostId?: string | null
  readonly kind?: string | null
  readonly paneKey?: string | null
  readonly terminalId?: string | null
  readonly orcaSessionId?: string | null
  readonly sessionId?: string | null
  readonly handle?: string | null
  readonly agent?: string | null
  readonly agentId?: string | null
  readonly model?: string | null
  readonly provider?: { readonly id?: string | null } | null
}

export interface PassiveProbeWorkerRow {
  readonly dispatchId?: string | null
  readonly id?: string | null
  readonly hostId?: string | null
  readonly paneKey?: string | null
  readonly orcaSessionId?: string | null
  readonly sessionId?: string | null
  readonly endpointIncarnation?: string | null
  readonly agent?: string | null
  readonly model?: string | null
  readonly environment?: { readonly hostId?: string | null } | null
  readonly resource?: {
    readonly hostId?: string | null
    readonly paneKey?: string | null
    readonly orcaSessionId?: string | null
    readonly endpointIncarnation?: string | null
  } | null
  readonly startOptions?: { readonly agent?: string | null; readonly model?: string | null } | null
  readonly projection?: { readonly provider?: { readonly id?: string | null } | null } | null
}

export interface PassiveProbeResult {
  readonly probed: boolean
  readonly applied: boolean
  readonly deduplicated?: boolean
  readonly skippedReason: string | null
  readonly source: 'worker-read' | 'agent-read' | null
  readonly entry: CooldownEntry | null
  readonly sessionId?: string | null
  readonly agent?: string | null
  readonly failureKind?: string | null
  readonly detailText?: string | null
  readonly reasonKind?: CooldownReasonKind | null
  readonly glmCode?: string | null
  readonly resetsAtMs?: number | null
  readonly classificationScope?: 'agent' | 'model' | null
  readonly hasAssistantMessage?: boolean
}

function trimNonEmpty(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

function extractSessionIdFromPaneKey(paneKey: string): string {
  const match = STRUCTURED_PANE_KEY_RE.exec(paneKey)
  return match?.[1] ?? ''
}

function extractEntryText(entry: Record<string, unknown>): string {
  const direct = trimNonEmpty(entry.text)
  if (direct) return direct
  if (Array.isArray(entry.blocks)) {
    const parts: string[] = []
    for (const block of entry.blocks) {
      if (!block || typeof block !== 'object') continue
      const b = block as { text?: unknown; content?: unknown }
      const text = trimNonEmpty(b.text) || trimNonEmpty(b.content)
      if (text) parts.push(text)
    }
    if (parts.length > 0) return parts.join('\n')
  }
  const detail = entry.detail as { text?: unknown } | null | undefined
  return trimNonEmpty(detail?.text) || trimNonEmpty(entry.message)
}

export function hasAssistantTranscriptMessage(
  entries: readonly unknown[],
  rawResult?: Record<string, unknown> | null,
): boolean {
  if (rawResult && typeof rawResult.lastAssistantMessage === 'string' && rawResult.lastAssistantMessage.trim().length > 0) {
    return true
  }
  if (!Array.isArray(entries) || entries.length === 0) return false
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const role = trimNonEmpty(rec.role).toLowerCase()
    const kind = trimNonEmpty(rec.kind).toLowerCase()
    if (role !== 'assistant' && kind !== 'assistant') continue
    const text = extractEntryText(rec)
    const hasBlocks = Array.isArray(rec.blocks) && rec.blocks.length > 0
    const hasTools = Array.isArray(rec.tools) && rec.tools.length > 0
    if (text.length > 0 || hasBlocks || hasTools) {
      return true
    }
  }
  return false
}

export function extractTrailingErrorTextFromTranscript(entries: readonly unknown[]): string | null {
  if (!Array.isArray(entries) || entries.length === 0) return null
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const kind = trimNonEmpty(rec.kind).toLowerCase()
    const role = trimNonEmpty(rec.role).toLowerCase()
    if (kind === 'error' || role === 'system') {
      const text = extractEntryText(rec)
      if (text) return text
    }
  }
  return null
}

export function normalizeTranscriptEntryForFailureProbe(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object') return entry
  const rec = entry as Record<string, unknown>
  if (rec.role === 'system') return entry

  const kind = trimNonEmpty(rec.kind).toLowerCase()
  const role = trimNonEmpty(rec.role).toLowerCase()
  const text = extractEntryText(rec)
  const model = trimNonEmpty(rec.model)

  if (kind === 'error') {
    return {
      role: 'system',
      ...(model ? { model } : {}),
      blocks: text ? [{ providerFrame: { tone: 'error', text } }] : [],
    }
  }

  if (role === 'assistant' && text && API_ERROR_PREFIX_RE.test(text)) {
    return {
      role: 'system',
      ...(model ? { model } : {}),
      blocks: [{ providerFrame: { tone: 'error', text } }],
    }
  }

  return entry
}

export function normalizeTranscriptEntriesForFailureProbe(entries: readonly unknown[]): unknown[] {
  if (!Array.isArray(entries) || entries.length === 0) return []
  return entries.map(normalizeTranscriptEntryForFailureProbe)
}

function extractTrailingSystemMessages(messages: readonly unknown[]): unknown[] {
  const normalized = normalizeTranscriptEntriesForFailureProbe(messages)
  if (normalized.length === 0) return []
  const trailing: unknown[] = []
  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    const msg = normalized[i] as { role?: unknown } | null
    if (!msg || typeof msg !== 'object') continue
    if (msg.role === 'system') {
      trailing.unshift(msg)
    } else {
      break
    }
  }
  return trailing
}

function matchActiveWorkerDispatchId(
  workers: readonly PassiveProbeWorkerRow[],
  orcaSessionId: string,
  paneKey: string,
): { dispatchId: string; agent: string; model: string } | null {
  const structuredTarget = orcaSessionId ? `structured:${orcaSessionId}` : ''
  for (const w of workers) {
    if (!w || typeof w !== 'object') continue
    const hostId = trimNonEmpty(w.hostId ?? w.environment?.hostId ?? w.resource?.hostId)
    if (hostId && classifyHostKind(hostId) !== 'local') continue
    const dispatchId = trimNonEmpty(w.dispatchId ?? w.id)
    if (!dispatchId) continue

    const inc = trimNonEmpty(w.resource?.endpointIncarnation ?? w.endpointIncarnation)
    const workerSid = stripOrcaSessionPrefix(trimNonEmpty(w.resource?.orcaSessionId ?? w.orcaSessionId ?? w.sessionId))
    const workerPane = trimNonEmpty(w.resource?.paneKey ?? w.paneKey)

    const matched =
      (structuredTarget && inc === structuredTarget)
      || (orcaSessionId && workerSid === orcaSessionId)
      || (paneKey && workerPane === paneKey)
    if (matched) {
      return {
        dispatchId,
        agent: trimNonEmpty(w.projection?.provider?.id ?? w.startOptions?.agent ?? w.agent),
        model: trimNonEmpty(w.startOptions?.model ?? w.model),
      }
    }
  }
  return null
}

function normalizeLiveAgentRow(row: LiveLocalAgentEntry): PassiveProbeLocalAgentRow {
  return {
    hostId: row.hostId,
    kind: row.kind,
    paneKey: row.paneKey,
    orcaSessionId: row.orcaSessionId,
    agent: row.agent,
  }
}

export interface RunPassiveStructuredChatProbeOptions {
  readonly payload: PassiveProbeEventPayload
  readonly isSmartRoutingEffective: () => boolean | Promise<boolean>
  readonly resolveHostId?: (workspaceId: string) => Promise<string | null> | string | null
  readonly listLocalAgents: (opts: { timeoutMs: number }) => Promise<{ ok: boolean; agents: readonly PassiveProbeLocalAgentRow[] }>
  readonly listActiveWorkers: (opts: { timeoutMs: number }) => Promise<{ ok: boolean; workers: readonly PassiveProbeWorkerRow[] }>
  readonly readWorkerTranscript: (opts: { dispatchId: string; limit: number; timeoutMs: number }) => Promise<{ ok: boolean; entries?: readonly unknown[]; messages?: readonly unknown[]; result?: Record<string, unknown> }>
  readonly readChatTranscript: (opts: { sessionId: string; limit: number; timeoutMs: number }) => Promise<{ ok: boolean; messages?: readonly unknown[]; entries?: readonly unknown[]; result?: Record<string, unknown> }>
  readonly recordCooldown: (args: {
    agent: string
    model?: string | null
    failureKind?: string | null
    detailText?: string | null
    message?: string | null
    httpStatus?: number | null
    resetsAt?: string | number | null
    tone?: string | null
    dispatchId?: string | null
    source: 'auto_structured'
  }) => Promise<{ ok?: boolean; applied?: boolean; deduplicated?: boolean; skippedReason?: string | null; entry?: CooldownEntry | null }>
  readonly fallbackAgent?: string
  readonly fallbackModel?: string
  readonly timeoutMs?: number
}

/**
 * Pure 6-gate passive Structured Chat cooldown probe.
 * Guarantees ZERO Terminal PTY text reading, ZERO WSL wakeup, ZERO auto-retry, ZERO desktop notifications.
 */
export async function runPassiveStructuredChatProbe(
  options: RunPassiveStructuredChatProbeOptions,
): Promise<PassiveProbeResult> {
  const { payload } = options
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(100, Number(options.timeoutMs))
    : DEFAULT_PASSIVE_PROBE_TIMEOUT_MS

  // Gate 1: Only trigger when mainAgent.outcome === 'failure' AND smartRouting is effective
  if (payload?.mainAgent?.outcome !== 'failure') {
    return { probed: false, applied: false, skippedReason: 'outcome_not_failure', source: null, entry: null }
  }
  const smartRoutingOn = await Promise.resolve(options.isSmartRoutingEffective()).catch(() => false)
  if (!smartRoutingOn) {
    return { probed: false, applied: false, skippedReason: 'smart_routing_disabled', source: null, entry: null }
  }

  // Gate 2: Local-only (5-level host classification; zero WSL wakeup, zero SSH/paired-server probing)
  const payloadHostId = trimNonEmpty(payload.hostId)
  if (payloadHostId && classifyHostKind(payloadHostId) !== 'local') {
    return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
  }
  const workspaceId = trimNonEmpty(payload.workspaceId)
  if (workspaceId && typeof options.resolveHostId === 'function') {
    const wsHostId = trimNonEmpty(await Promise.resolve(options.resolveHostId(workspaceId)).catch(() => null))
    if (wsHostId && classifyHostKind(wsHostId) !== 'local') {
      return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
    }
  }

  // Gate 3: Verify pane exists in local `orca agent list --json` and has `kind === 'chat'` (NEVER Terminal PTY)
  const localSnap: { ok: boolean; agents: readonly PassiveProbeLocalAgentRow[] } = await options
    .listLocalAgents({ timeoutMs })
    .catch(() => ({ ok: false, agents: [] }))
  if (!localSnap.ok || !Array.isArray(localSnap.agents) || localSnap.agents.length === 0) {
    return { probed: false, applied: false, skippedReason: 'local_agent_snapshot_unavailable', source: null, entry: null }
  }

  const paneKey = trimNonEmpty(payload.paneKey)
  const payloadSessionId = stripOrcaSessionPrefix(trimNonEmpty(payload.sessionId))
  const payloadTerminalId = trimNonEmpty(payload.terminalId)

  const matchedRow = localSnap.agents.find((row) => {
    if (!row || typeof row !== 'object') return false
    const rowPane = trimNonEmpty(row.paneKey)
    const rowSid = stripOrcaSessionPrefix(trimNonEmpty(row.orcaSessionId ?? row.sessionId ?? row.handle))
    const rowTerm = trimNonEmpty(row.terminalId)
    return Boolean(
      (paneKey && rowPane === paneKey)
      || (payloadSessionId && rowSid === payloadSessionId)
      || (payloadTerminalId && rowTerm === payloadTerminalId),
    )
  })

  if (!matchedRow) {
    return { probed: false, applied: false, skippedReason: 'pane_not_found_local', source: null, entry: null }
  }

  const rowHostId = trimNonEmpty(matchedRow.hostId)
  if (rowHostId && classifyHostKind(rowHostId) !== 'local') {
    return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
  }

  const kind = trimNonEmpty(matchedRow.kind).toLowerCase()
  if (kind !== 'chat') {
    return { probed: false, applied: false, skippedReason: 'non_chat_surface', source: null, entry: null }
  }

  const resolvedPaneKey = trimNonEmpty(matchedRow.paneKey) || paneKey
  const orcaSessionId =
    stripOrcaSessionPrefix(trimNonEmpty(matchedRow.orcaSessionId ?? matchedRow.sessionId ?? matchedRow.handle))
    || payloadSessionId
    || stripOrcaSessionPrefix(extractSessionIdFromPaneKey(resolvedPaneKey))
  if (!orcaSessionId) {
    return { probed: false, applied: false, skippedReason: 'missing_session_id', source: null, entry: null }
  }

  // Gate 4: Single read-only transcript probe (active Worker -> worker-read --limit 5; Chat -> agent read --limit 5)
  const workersSnap = await options.listActiveWorkers({ timeoutMs }).catch(() => ({ ok: false, workers: [] }))
  const matchedWorker = workersSnap.ok && Array.isArray(workersSnap.workers)
    ? matchActiveWorkerDispatchId(workersSnap.workers, orcaSessionId, resolvedPaneKey)
    : null

  let probeSource: 'worker-read' | 'agent-read' = 'agent-read'
  let transcriptMessages: readonly unknown[] = []
  let rawTranscriptResult: Record<string, unknown> | null = null

  if (matchedWorker?.dispatchId) {
    probeSource = 'worker-read'
    const workerRes: Awaited<ReturnType<RunPassiveStructuredChatProbeOptions['readWorkerTranscript']>> = await options
      .readWorkerTranscript({
        dispatchId: matchedWorker.dispatchId,
        limit: DEFAULT_PASSIVE_PROBE_LIMIT,
        timeoutMs,
      })
      .catch(() => ({ ok: false, entries: [] }))
    if (!workerRes.ok) {
      return {
        probed: true,
        applied: false,
        skippedReason: 'transcript_probe_failed',
        source: probeSource,
        entry: null,
        sessionId: orcaSessionId,
      }
    }
    rawTranscriptResult = workerRes.result ?? null
    transcriptMessages = Array.isArray(workerRes.entries) && workerRes.entries.length > 0
      ? workerRes.entries
      : (Array.isArray(workerRes.messages) ? workerRes.messages : [])
  } else {
    probeSource = 'agent-read'
    const chatRes: Awaited<ReturnType<RunPassiveStructuredChatProbeOptions['readChatTranscript']>> = await options
      .readChatTranscript({
        sessionId: orcaSessionId,
        limit: DEFAULT_PASSIVE_PROBE_LIMIT,
        timeoutMs,
      })
      .catch(() => ({ ok: false, messages: [] }))
    if (!chatRes.ok) {
      return {
        probed: true,
        applied: false,
        skippedReason: 'transcript_probe_failed',
        source: probeSource,
        entry: null,
        sessionId: orcaSessionId,
      }
    }
    rawTranscriptResult = chatRes.result ?? null
    transcriptMessages = Array.isArray(chatRes.messages) && chatRes.messages.length > 0
      ? chatRes.messages
      : (Array.isArray(chatRes.entries) ? chatRes.entries : [])
  }

  // Gate 5: Normalize `kind: 'error'` and `API Error` assistant entries into trailing `role === 'system'`
  // shape, extract structured failure, and pass unified classifier
  const hasAssistantMessage = hasAssistantTranscriptMessage(transcriptMessages, rawTranscriptResult)
  const trailingErrorFallback = extractTrailingErrorTextFromTranscript(transcriptMessages)
  const trailingSystem = extractTrailingSystemMessages(transcriptMessages)
  const extracted = extractStructuredFailureFromTranscript(trailingSystem)
  const resolvedAgent = trimNonEmpty(
    matchedRow.agent
      ?? matchedRow.agentId
      ?? matchedRow.provider?.id
      ?? matchedWorker?.agent
      ?? payload.agent
      ?? options.fallbackAgent,
  )
  if (!extracted) {
    return {
      probed: true,
      applied: false,
      skippedReason: 'no_structured_failure',
      source: probeSource,
      entry: null,
      sessionId: orcaSessionId,
      agent: resolvedAgent || null,
      detailText: trailingErrorFallback,
      hasAssistantMessage,
    }
  }

  if (!resolvedAgent) {
    return {
      probed: true,
      applied: false,
      skippedReason: 'missing_agent_id',
      source: probeSource,
      entry: null,
      sessionId: orcaSessionId,
      failureKind: extracted.failureKind ?? null,
      detailText: extracted.detailText ?? extracted.message ?? trailingErrorFallback ?? null,
      hasAssistantMessage,
    }
  }

  const resolvedModel = trimNonEmpty(
    extracted.model
      ?? matchedRow.model
      ?? matchedWorker?.model
      ?? options.fallbackModel,
  )

  const classified = classifyFailureForCooldown({
    agent: resolvedAgent,
    model: resolvedModel || null,
    failureKind: extracted.failureKind,
    detailText: extracted.detailText,
    message: extracted.message,
    httpStatus: extracted.httpStatus ?? null,
    resetsAt: extracted.resetsAt ?? null,
    tone: extracted.tone ?? null,
    source: 'auto_structured',
  })
  const combinedDetail = [extracted.detailText, extracted.message].filter(Boolean).join(' ').trim()
  const glmSignal = combinedDetail ? parseGlmQuotaSignal(combinedDetail) : null
  if (!classified.applied) {
    return {
      probed: true,
      applied: false,
      skippedReason: classified.skippedReason ?? 'classifier_rejected',
      source: probeSource,
      entry: null,
      sessionId: orcaSessionId,
      agent: resolvedAgent,
      failureKind: extracted.failureKind ?? null,
      detailText: combinedDetail || trailingErrorFallback || null,
      reasonKind: null,
      glmCode: glmSignal?.code ?? null,
      resetsAtMs: null,
      classificationScope: null,
      hasAssistantMessage,
    }
  }

  // Gate 6: Observe-and-cool only (idempotent by dispatchId / orcaSessionId; zero auto-retry, zero desktop popup)
  const dedupId = matchedWorker?.dispatchId || orcaSessionId
  const effectiveResetsAt = extracted.resetsAt ?? classified.resetsAtMs
  const writeRes = await options.recordCooldown({
    agent: resolvedAgent,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    failureKind: extracted.failureKind,
    detailText: extracted.detailText,
    message: extracted.message,
    ...(typeof extracted.httpStatus === 'number' ? { httpStatus: extracted.httpStatus } : {}),
    ...(effectiveResetsAt !== null && effectiveResetsAt !== undefined ? { resetsAt: effectiveResetsAt } : {}),
    ...(extracted.tone ? { tone: extracted.tone } : {}),
    dispatchId: dedupId,
    source: 'auto_structured',
  })

  return {
    probed: true,
    applied: Boolean(writeRes?.applied),
    deduplicated: Boolean(writeRes?.deduplicated),
    skippedReason: writeRes?.skippedReason ?? null,
    source: probeSource,
    entry: writeRes?.entry ?? null,
    sessionId: orcaSessionId,
    agent: resolvedAgent,
    failureKind: extracted.failureKind ?? null,
    detailText: combinedDetail || trailingErrorFallback || null,
    reasonKind: classified.reasonKind,
    glmCode: glmSignal?.code ?? null,
    resetsAtMs: classified.resetsAtMs,
    classificationScope: classified.scope,
    hasAssistantMessage,
  }
}

export interface PassiveCooldownProbeControllerDeps {
  readonly cooldownStore: CooldownStore
  readonly isSmartRoutingEffective: (workspaceId?: string | null) => boolean | Promise<boolean>
  readonly resolveHostId?: (workspaceId: string) => Promise<string | null> | string | null
  readonly cliDeps?: OrcaCliTransportDeps & OrchestrationObserverDeps
  readonly cliPollEnabled?: boolean
  readonly debounceMs?: number
  readonly timeoutMs?: number
  readonly onCooldownApplied?: (result: PassiveProbeResult) => void | Promise<void>
  readonly onProbeCompleted?: (result: PassiveProbeResult, payload: PassiveProbeEventPayload) => void | Promise<void>
  readonly probeOverride?: (payload: PassiveProbeEventPayload) => Promise<PassiveProbeResult>
}

export interface PassiveCooldownProbeController {
  handleAgentStatusChanged(payload: PassiveProbeEventPayload): void
  probeNow(payload: PassiveProbeEventPayload): Promise<PassiveProbeResult>
  pendingCount(): number
  dispose(): void
}

/**
 * Stateful debounced (`500ms / paneKey`, single-flight per pane) controller for the 6-gate
 * passive Structured Chat cooldown probe. Shares the `<= 2s` single-flight concurrency snapshot.
 */
export function createPassiveCooldownProbeController(
  deps: PassiveCooldownProbeControllerDeps,
): PassiveCooldownProbeController {
  const debounceMs = Number.isFinite(deps.debounceMs)
    ? Math.max(0, Number(deps.debounceMs))
    : DEFAULT_PASSIVE_PROBE_DEBOUNCE_MS
  const timeoutMs = Number.isFinite(deps.timeoutMs)
    ? Math.max(100, Number(deps.timeoutMs))
    : DEFAULT_PASSIVE_PROBE_TIMEOUT_MS

  const timers = new Map<string, NodeJS.Timeout>()
  const inFlight = new Set<string>()
  let disposed = false

  async function executeProbe(payload: PassiveProbeEventPayload): Promise<PassiveProbeResult> {
    if (disposed) {
      return { probed: false, applied: false, skippedReason: 'disposed', source: null, entry: null }
    }
    if (deps.probeOverride) {
      const res = await deps.probeOverride(payload)
      if (res.applied && !disposed) {
        await Promise.resolve(deps.onCooldownApplied?.(res)).catch(() => {})
      }
      if (!disposed) {
        await Promise.resolve(deps.onProbeCompleted?.(res, payload)).catch(() => {})
      }
      return res
    }
    if (deps.cliPollEnabled === false) {
      return { probed: false, applied: false, skippedReason: 'cli_poll_disabled', source: null, entry: null }
    }

    const res = await runPassiveStructuredChatProbe({
      payload,
      timeoutMs,
      isSmartRoutingEffective: () => deps.isSmartRoutingEffective(payload.workspaceId ?? null),
      resolveHostId: deps.resolveHostId,
      listLocalAgents: async ({ timeoutMs: t }) => {
        const live = await getSharedLiveLocalAgents({ forceRefresh: false }, { ...deps.cliDeps, timeoutMs: t })
        return {
          ok: live.ok,
          agents: live.agents.map(normalizeLiveAgentRow),
        }
      },
      listActiveWorkers: async ({ timeoutMs: t }) => {
        const workersRes = await listWorkers(
          { terminalState: 'active', full: true },
          { ...deps.cliDeps, timeoutMs: t },
        )
        return {
          ok: workersRes.ok,
          workers: workersRes.workers as PassiveProbeWorkerRow[],
        }
      },
      readWorkerTranscript: async ({ dispatchId, limit, timeoutMs: t }) => {
        const workerRes = await readWorker(
          { dispatchId, limit, source: 'structured' },
          { ...deps.cliDeps, timeoutMs: t },
        )
        return { ok: workerRes.ok, entries: workerRes.entries, ...(workerRes.ok ? { result: workerRes.result } : {}) }
      },
      readChatTranscript: async ({ sessionId, limit, timeoutMs: t }) => {
        const chatRes = await readStructuredAgentSession(
          { sessionId, limit },
          { ...deps.cliDeps, timeoutMs: t },
        )
        return { ok: chatRes.ok, messages: chatRes.messages, entries: chatRes.entries, ...(chatRes.ok ? { result: chatRes.result } : {}) }
      },
      recordCooldown: async (args) => deps.cooldownStore.setCooldown(args),
    })

    if (res.applied && !disposed) {
      await Promise.resolve(deps.onCooldownApplied?.(res)).catch(() => {})
    }
    if (!disposed) {
      await Promise.resolve(deps.onProbeCompleted?.(res, payload)).catch(() => {})
    }
    return res
  }

  function handleAgentStatusChanged(payload: PassiveProbeEventPayload): void {
    if (disposed) return
    // Synchronous Gate 1 fast-path: skip non-failure events with zero timer allocation
    if (payload?.mainAgent?.outcome !== 'failure') return

    const paneKey =
      trimNonEmpty(payload.paneKey)
      || trimNonEmpty(payload.sessionId)
      || trimNonEmpty(payload.terminalId)
      || 'unknown'

    const existing = timers.get(paneKey)
    if (existing !== undefined) {
      clearTimeout(existing)
    }

    const timer = setTimeout(() => {
      timers.delete(paneKey)
      if (disposed || inFlight.has(paneKey)) return
      inFlight.add(paneKey)
      void executeProbe(payload)
        .catch(() => {})
        .finally(() => {
          inFlight.delete(paneKey)
        })
    }, debounceMs)
    timer.unref?.()
    timers.set(paneKey, timer)
  }

  return {
    handleAgentStatusChanged,
    probeNow: executeProbe,
    pendingCount: () => timers.size,
    dispose(): void {
      disposed = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      inFlight.clear()
    },
  }
}
