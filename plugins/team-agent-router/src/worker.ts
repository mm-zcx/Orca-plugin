import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { atomicWriteText } from './core/atomic-fs.js'
import { loadConfig, normalizeWorkspaceIsolation } from './core/config.js'
import { extractStructuredFailureFromTranscript } from './core/failover-classifier.js'
import {
  createIpcServer,
  expandDataDirSetting,
  getDefaultDataDir,
  resolveEndpointDir,
  resolveRealHomeDir,
  syncDataDirPointer,
} from './core/ipc-server.js'
import {
  dismissLegacyWeeklyAutomationNotice,
  runV05Migration,
} from './core/migration.js'
import { probeOrcaAgentCatalog } from './core/orca-catalog.js'
import {
  dispatchViaOrcaCli,
  listLocalActiveAgents,
  listWorkers,
  readStructuredAgentSession,
  readWorker,
} from './core/orca-dispatcher.js'
import { createRouterService } from './core/router-service.js'
import * as rulesOptIn from './core/rules-opt-in.js'
import {
  adoptSkillOwnership,
  inspectSkillProjections,
  syncBundledSkills,
} from './core/skill-projection.js'
import { appendTarEvent } from './core/tar-log.js'
import type {
  CooldownEntry,
  FailoverDisclosure,
  FocusedWorkspaceInfo,
  NavigationIntent,
  StatusBarPriority,
  WorkspaceIsolation,
} from './protocol'

const PLUGIN_VERSION = '0.5.0'
const MAX_TRACKED_AGENT_PANES = 500
const DEFAULT_NAVIGATION_INTENT_TTL_MS = 15_000
const DEFAULT_NAVIGATION_ACK_TIMEOUT_MS = 300
const DEFAULT_PASSIVE_PROBE_DEBOUNCE_MS = 500
const DEFAULT_PASSIVE_PROBE_TIMEOUT_MS = 5_000
const DEFAULT_PASSIVE_PROBE_LIMIT = 5
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647
const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/

const VIEW_LABELS: Record<string, string> = {
  roster: '角色名录',
  routing: '三轨路由',
  skills: '技能投影',
  status: '编排态势',
}

export type TarStatusBarInput = {
  activeCooldownCount?: number
  skillIssueCount: number
  activeWorkers: number
  workspaceName: string
  rosterCount: number
  bundledReadyCount: number
  bundledTotalCount: number
  guideOverride?: { text: string; view: string; expiresAt: number } | null
  nowMs?: number
}

export type TarStatusBarState = {
  priority: StatusBarPriority
  text: string
  icon: string
  tone: 'danger' | 'warning' | 'accent' | 'neutral'
  tooltip: string
  target: { view: 'roster' | 'routing' | 'skills' | 'status'; filter?: string }
  guideActive: boolean
}

/**
 * Pure 4-level priority state machine for the single `tar-status` status bar item (#93 Q3=A):
 * P0 warning (active cooldown) > P1 warning (skills) > P2 accent (active workers) > P3 neutral (ready),
 * with temporary 15s accent guide override when clicked while panel is closed.
 */
export function computeTarStatusBarState(input: TarStatusBarInput): TarStatusBarState {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now()
  const activeCooldownCount = Math.max(0, Number(input.activeCooldownCount ?? 0))
  const wsLabel = input.workspaceName || 'global'
  const rosterPart = `角色 ${input.rosterCount}`
  const skillsPart = `技能投影 ${input.bundledReadyCount}/${input.bundledTotalCount}`

  let priority: StatusBarPriority = 'P3'
  let text = 'TAR: 就绪'
  let icon = 'bot'
  let tone: 'danger' | 'warning' | 'accent' | 'neutral' = 'neutral'
  let target: { view: 'roster' | 'routing' | 'skills' | 'status'; filter?: string } = { view: 'roster' }
  let statusDetail = '当前无待处理告警'

  if (activeCooldownCount > 0) {
    priority = 'P0'
    text = `TAR: 冷却(${activeCooldownCount})`
    icon = 'warning'
    tone = 'warning'
    target = { view: 'status', filter: 'cooldowns' }
    statusDetail = `${activeCooldownCount} 项路由处于冷却熔断中`
  } else if (input.skillIssueCount > 0) {
    priority = 'P1'
    text = 'TAR: 技能待处理'
    icon = 'warning'
    tone = 'warning'
    target = { view: 'skills' }
    statusDetail = `${input.skillIssueCount} 项技能投影存在缺失、冲突或非托管软链`
  } else if (input.activeWorkers > 0) {
    priority = 'P2'
    text = `TAR: 运行中(${input.activeWorkers})`
    icon = 'bot'
    tone = 'accent'
    target = { view: 'status', filter: 'concurrency' }
    statusDetail = `${input.activeWorkers} 个活跃工作会话运行中`
  }

  const guide = input.guideOverride && input.guideOverride.expiresAt > nowMs ? input.guideOverride : null
  const tooltip = `Team Agent Router (${wsLabel}) · ${rosterPart} · ${skillsPart} · ${statusDetail}`

  if (guide) {
    return {
      priority,
      text: guide.text,
      icon: 'bot',
      tone: 'accent',
      tooltip,
      target,
      guideActive: true,
    }
  }

  return {
    priority,
    text,
    icon,
    tone,
    tooltip,
    target,
    guideActive: false,
  }
}

type CliDispatchMode = 'launch' | 'worktree' | 'refused'
type CliDispatchSuccess = {
  ok: true
  mode: CliDispatchMode
  surface: string | null
  focusHint: string | null
  workspaceId: string | null
  workspacePath: string | null
  terminalId: string | null
  dispatchId: string | null
  taskId: string | null
  runId: string | null
  surfaceKind: string | null
  outcomeKind: string | null
  sessionHandle: string | null
  promptDelivered: boolean | null
  promptWarning: string | null
  warnings: string[]
}
type CliDispatchFailure = {
  ok: false
  fallbackAllowed: boolean
  uncertain: boolean
  errorClass?: string | null
  errorCode: string | null
  error: string
  state?: string | null
  replayed?: boolean
  worktreeCreateOutcome?: string | null
  effectsApplied?: boolean | null
  hasLaunchHandle?: boolean
  hasResidualResources?: boolean
  dispatchId: string | null
  terminalId: string | null
  workspaceId: string | null
  surfaceKind: string | null
  sessionHandle: string | null
}

export type PassiveProbeEventPayload = {
  paneKey?: string | null
  terminalId?: string | null
  sessionId?: string | null
  workspaceId?: string | null
  hostId?: string | null
  agent?: string | null
  state?: string | null
  mainAgent?: { outcome?: string | null } | null
}

export type PassiveProbeLocalAgentRow = {
  hostId?: string | null
  kind?: string | null
  paneKey?: string | null
  terminalId?: string | null
  orcaSessionId?: string | null
  sessionId?: string | null
  handle?: string | null
  agent?: string | null
  agentId?: string | null
  model?: string | null
  provider?: { id?: string | null } | null
}

export type PassiveProbeWorkerRow = {
  dispatchId?: string | null
  id?: string | null
  hostId?: string | null
  paneKey?: string | null
  orcaSessionId?: string | null
  sessionId?: string | null
  endpointIncarnation?: string | null
  agent?: string | null
  model?: string | null
  environment?: { hostId?: string | null } | null
  resource?: {
    hostId?: string | null
    paneKey?: string | null
    orcaSessionId?: string | null
    endpointIncarnation?: string | null
  } | null
  startOptions?: { agent?: string | null; model?: string | null } | null
  projection?: { provider?: { id?: string | null } | null } | null
}

export type PassiveProbeResult = {
  probed: boolean
  applied: boolean
  deduplicated?: boolean
  skippedReason: string | null
  source?: 'worker-read' | 'agent-read' | null
  entry?: CooldownEntry | null
}

function trimNonEmpty(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}

function extractSessionIdFromPaneKey(paneKey: string): string {
  const match = STRUCTURED_PANE_KEY_RE.exec(paneKey)
  return match ? match[1] : ''
}

function extractTrailingSystemMessages(messages: unknown[]): unknown[] {
  if (!Array.isArray(messages) || messages.length === 0) return []
  const trailing: unknown[] = []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i] as { role?: unknown } | null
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
  workers: PassiveProbeWorkerRow[],
  orcaSessionId: string,
  paneKey: string,
): { dispatchId: string; agent: string; model: string } | null {
  const structuredTarget = orcaSessionId ? `structured:${orcaSessionId}` : ''
  for (const w of workers) {
    if (!w || typeof w !== 'object') continue
    const hostId = trimNonEmpty(w.hostId ?? w.environment?.hostId ?? w.resource?.hostId)
    if (hostId && hostId.toLowerCase() !== 'local') continue
    const dispatchId = trimNonEmpty(w.dispatchId ?? w.id)
    if (!dispatchId) continue

    const inc = trimNonEmpty(w.resource?.endpointIncarnation ?? w.endpointIncarnation)
    const workerSid = trimNonEmpty(w.resource?.orcaSessionId ?? w.orcaSessionId ?? w.sessionId)
    const workerPane = trimNonEmpty(w.resource?.paneKey ?? w.paneKey)

    const matched = (structuredTarget && inc === structuredTarget)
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

/**
 * 6-gate passive Structured Chat cooldown probe (ADR-0007 §2.3):
 * 1. Only triggers on `mainAgent.outcome === "failure"`;
 * 2. Local-only (`hostId === "local"`, zero WSL wakeup, never calls `agent.listSessions`);
 * 3. Structured Chat only (`kind === "chat"`, never reads Terminal PTY text);
 * 4. Read-only probe (`worker-read --limit 5` for active Workers, `orca agent read --limit 5` for Chat, 5s timeout);
 * 5. Extracts latest terminal `role === "system"` `blocks[].failure` and passes to unified `classifyFailureForCooldown`;
 * 6. Observe-and-cool only (`source: "auto_structured"`, idempotent by `dispatchId`/`orcaSessionId`, zero auto-retry).
 */
export async function runPassiveStructuredChatProbe(options: {
  payload: PassiveProbeEventPayload
  resolveHostId?: (workspaceId: string) => Promise<string | null>
  listLocalAgents: (opts: { timeoutMs: number }) => Promise<{ ok: boolean; agents: PassiveProbeLocalAgentRow[] }>
  listActiveWorkers: (opts: { terminalState: string; full: boolean; timeoutMs: number }) => Promise<{ ok: boolean; workers: PassiveProbeWorkerRow[] }>
  readWorkerTranscript: (opts: { dispatchId: string; limit: number; timeoutMs: number }) => Promise<{ ok: boolean; entries?: unknown[]; messages?: unknown[] }>
  readChatTranscript: (opts: { sessionId: string; limit: number; timeoutMs: number }) => Promise<{ ok: boolean; messages?: unknown[]; entries?: unknown[] }>
  recordCooldown: (args: Record<string, unknown>) => Promise<{ ok?: boolean; applied?: boolean; deduplicated?: boolean; skippedReason?: string | null; entry?: CooldownEntry | null }>
  fallbackAgent?: string
  fallbackModel?: string
  timeoutMs?: number
}): Promise<PassiveProbeResult> {
  const { payload } = options
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : DEFAULT_PASSIVE_PROBE_TIMEOUT_MS

  // Gate 1: Only trigger when mainAgent.outcome === 'failure'
  if (payload?.mainAgent?.outcome !== 'failure') {
    return { probed: false, applied: false, skippedReason: 'outcome_not_failure', source: null, entry: null }
  }

  // Gate 2: Local-only (zero WSL wakeup, zero remote probing)
  const payloadHostId = trimNonEmpty(payload.hostId)
  if (payloadHostId && payloadHostId.toLowerCase() !== 'local') {
    return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
  }
  const workspaceId = trimNonEmpty(payload.workspaceId)
  if (workspaceId && typeof options.resolveHostId === 'function') {
    const wsHostId = trimNonEmpty(await options.resolveHostId(workspaceId).catch(() => null))
    if (wsHostId && wsHostId.toLowerCase() !== 'local') {
      return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
    }
  }

  // Gate 3: Verify pane exists in local `orca agent list --json` and has `kind === "chat"`
  const localSnap = await options.listLocalAgents({ timeoutMs }).catch(() => ({ ok: false, agents: [] }))
  if (!localSnap.ok || !Array.isArray(localSnap.agents) || localSnap.agents.length === 0) {
    return { probed: false, applied: false, skippedReason: 'local_agent_snapshot_unavailable', source: null, entry: null }
  }

  const paneKey = trimNonEmpty(payload.paneKey)
  const payloadSessionId = trimNonEmpty(payload.sessionId)
  const payloadTerminalId = trimNonEmpty(payload.terminalId)

  const matchedRow = localSnap.agents.find((row) => {
    if (!row || typeof row !== 'object') return false
    const rowPane = trimNonEmpty(row.paneKey)
    const rowSid = trimNonEmpty(row.orcaSessionId ?? row.sessionId ?? row.handle)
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
  if (rowHostId && rowHostId.toLowerCase() !== 'local') {
    return { probed: false, applied: false, skippedReason: 'non_local_host', source: null, entry: null }
  }

  const kind = trimNonEmpty(matchedRow.kind).toLowerCase()
  if (kind !== 'chat') {
    return { probed: false, applied: false, skippedReason: 'non_chat_surface', source: null, entry: null }
  }

  const resolvedPaneKey = trimNonEmpty(matchedRow.paneKey) || paneKey
  const orcaSessionId = trimNonEmpty(matchedRow.orcaSessionId ?? matchedRow.sessionId ?? matchedRow.handle)
    || payloadSessionId
    || extractSessionIdFromPaneKey(resolvedPaneKey)
  if (!orcaSessionId) {
    return { probed: false, applied: false, skippedReason: 'missing_session_id', source: null, entry: null }
  }

  // Gate 4: Single read-only transcript probe (active Worker -> worker-read --limit 5; Chat -> orca agent read --limit 5)
  const workersSnap = await options.listActiveWorkers({
    terminalState: 'active',
    full: true,
    timeoutMs,
  }).catch(() => ({ ok: false, workers: [] }))
  const matchedWorker = workersSnap.ok && Array.isArray(workersSnap.workers)
    ? matchActiveWorkerDispatchId(workersSnap.workers, orcaSessionId, resolvedPaneKey)
    : null

  let probeSource: 'worker-read' | 'agent-read' = 'agent-read'
  let transcriptMessages: unknown[] = []

  if (matchedWorker?.dispatchId) {
    probeSource = 'worker-read'
    const workerRes = await options.readWorkerTranscript({
      dispatchId: matchedWorker.dispatchId,
      limit: DEFAULT_PASSIVE_PROBE_LIMIT,
      timeoutMs,
    }).catch(() => ({ ok: false, entries: [] }))
    if (!workerRes.ok) {
      return { probed: true, applied: false, skippedReason: 'transcript_probe_failed', source: probeSource, entry: null }
    }
    transcriptMessages = Array.isArray(workerRes.entries)
      ? workerRes.entries
      : (Array.isArray(workerRes.messages) ? workerRes.messages : [])
  } else {
    probeSource = 'agent-read'
    const chatRes = await options.readChatTranscript({
      sessionId: orcaSessionId,
      limit: DEFAULT_PASSIVE_PROBE_LIMIT,
      timeoutMs,
    }).catch(() => ({ ok: false, messages: [] }))
    if (!chatRes.ok) {
      return { probed: true, applied: false, skippedReason: 'transcript_probe_failed', source: probeSource, entry: null }
    }
    transcriptMessages = Array.isArray(chatRes.messages)
      ? chatRes.messages
      : (Array.isArray(chatRes.entries) ? chatRes.entries : [])
  }

  // Gate 5: Extract newest terminal `role === "system"` structured `blocks[].failure`
  const trailingSystem = extractTrailingSystemMessages(transcriptMessages)
  const extracted = extractStructuredFailureFromTranscript(trailingSystem)
  if (!extracted) {
    return { probed: true, applied: false, skippedReason: 'no_structured_failure', source: probeSource, entry: null }
  }

  // Gate 6: Observe-and-cool only via unified server-side classifier (idempotent by dispatchId / orcaSessionId)
  const resolvedAgent = trimNonEmpty(
    matchedRow.agent
      ?? matchedRow.agentId
      ?? matchedRow.provider?.id
      ?? matchedWorker?.agent
      ?? payload.agent
      ?? options.fallbackAgent,
  )
  if (!resolvedAgent) {
    return { probed: true, applied: false, skippedReason: 'missing_agent_id', source: probeSource, entry: null }
  }

  const resolvedModel = trimNonEmpty(
    extracted.model
      ?? matchedRow.model
      ?? matchedWorker?.model
      ?? options.fallbackModel,
  )
  const dedupId = matchedWorker?.dispatchId || orcaSessionId

  const writeRes = await options.recordCooldown({
    agent: resolvedAgent,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    failureKind: extracted.failureKind,
    detailText: extracted.detailText,
    message: extracted.message,
    ...(typeof extracted.httpStatus === 'number' ? { httpStatus: extracted.httpStatus } : {}),
    ...(extracted.resetsAt !== null && extracted.resetsAt !== undefined ? { resetsAt: extracted.resetsAt } : {}),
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
  }
}

type CliDispatchOptions = {
  agent: string
  model: string
  effort: string
  workspaceIsolation: 'current' | 'new-child'
  worktreeMode: 'current' | 'new-child'
  workspacePath: string
  hostId: string | null
  workspaceKind: string | null
  branchName: string
  prompt: string
  supervised: boolean
  surface: string | null
  effortSurface: string | null
  focus: boolean
  focusTerminal?: ((params: { terminalId: string }) => Promise<unknown>) | null
  openWorkspace?: ((params: { workspaceId: string }) => Promise<unknown>) | null
}

const dispatchViaCli = dispatchViaOrcaCli as unknown as (
  options: CliDispatchOptions,
) => Promise<CliDispatchSuccess | CliDispatchFailure>

type IpcExecRequest = { tool: string; args: Record<string, unknown> }

let activeIpcServer: { stop(): Promise<void>; ensureDiscoveryFile(): Promise<void>; port: number | null } | null = null
let activeCleanupCallbacks: Array<() => void | Promise<void>> = []

function resolvePluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..')
}

function readEnvMs(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

type DataDirResolution = { dataDir: string; source: 'env' | 'setting' | 'default' }

async function resolveDataDir(orca: OrcaWorkerApi, realHome: string): Promise<DataDirResolution> {
  if (process.env.ORCA_TAR_DATA_DIR && process.env.ORCA_TAR_DATA_DIR.trim()) {
    return { dataDir: path.resolve(process.env.ORCA_TAR_DATA_DIR.trim()), source: 'env' }
  }
  try {
    const custom = await orca.settings.get('dataDir')
    if (typeof custom === 'string' && custom.trim()) {
      const expanded = expandDataDirSetting(custom, realHome)
      if (expanded) return { dataDir: expanded, source: 'setting' }
    }
  } catch {
    // Ignore settings read failures when capability is absent
  }
  return { dataDir: getDefaultDataDir(realHome), source: 'default' }
}

async function syncMcpServerEntry(pluginRoot: string, endpointDir: string, log: (msg: string) => void): Promise<void> {
  const srcFile = path.join(pluginRoot, 'src', 'mcp', 'mcp-server.mjs')
  const dstFile = path.join(endpointDir, 'mcp-server.mjs')
  try {
    const content = await fs.readFile(srcFile, 'utf8')
    const existing = await fs.readFile(dstFile, 'utf8').catch(() => '')
    if (existing !== content) {
      await atomicWriteText(dstFile, content, { dirMode: 0o700 })
    }
  } catch (err) {
    log(`[mcp-sync] skipped: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const pluginRoot = resolvePluginRoot()
  const realHome = resolveRealHomeDir()
  const globalSkillsDir = process.env.ORCA_TAR_SKILLS_DIR || ''
  const dataDirResolution = await resolveDataDir(orca, realHome)
  const { dataDir } = dataDirResolution
  await fs.mkdir(dataDir, { recursive: true }).catch(() => {})
  await syncDataDirPointer(dataDirResolution, realHome)

  let deactivated = false
  let focusedWorkspaceCache: FocusedWorkspaceInfo | null = null
  let cachedRosterCount = 7
  let skillProjectionSnapshot: Record<string, unknown> | null = null
  let pendingNavigationIntent: NavigationIntent | null = null
  let statusBarGuideOverride: { text: string; view: string; expiresAt: number } | null = null
  let navAckTimer: ReturnType<typeof setTimeout> | null = null
  let navExpiryTimer: ReturnType<typeof setTimeout> | null = null
  let cooldownExpiryTimer: ReturnType<typeof setTimeout> | null = null
  let scheduledCooldownExpiresAt: number | null = null
  const passiveProbeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const passiveProbeInFlight = new Set<string>()
  let activationSyncPromise: Promise<unknown> | null = null

  const navAckTimeoutMs = readEnvMs('ORCA_TAR_NAV_ACK_MS', DEFAULT_NAVIGATION_ACK_TIMEOUT_MS)
  const navIntentTtlMs = readEnvMs('ORCA_TAR_NAV_TTL_MS', DEFAULT_NAVIGATION_INTENT_TTL_MS)
  const passiveProbeDebounceMs = readEnvMs('ORCA_TAR_PASSIVE_PROBE_DEBOUNCE_MS', DEFAULT_PASSIVE_PROBE_DEBOUNCE_MS)

  const clearNavTimers = (): void => {
    if (navAckTimer) {
      clearTimeout(navAckTimer)
      navAckTimer = null
    }
    if (navExpiryTimer) {
      clearTimeout(navExpiryTimer)
      navExpiryTimer = null
    }
  }

  const clearCooldownExpiryTimer = (): void => {
    if (cooldownExpiryTimer) {
      clearTimeout(cooldownExpiryTimer)
      cooldownExpiryTimer = null
    }
    scheduledCooldownExpiresAt = null
  }

  const clearPassiveProbeTimers = (): void => {
    for (const timer of passiveProbeTimers.values()) {
      clearTimeout(timer)
    }
    passiveProbeTimers.clear()
    passiveProbeInFlight.clear()
  }

  activeCleanupCallbacks.push(async () => {
    deactivated = true
    clearNavTimers()
    clearCooldownExpiryTimer()
    clearPassiveProbeTimers()
    if (activationSyncPromise) {
      await activationSyncPromise.catch(() => {})
      activationSyncPromise = null
    }
  })

  async function resolveFocusedWorkspace(): Promise<FocusedWorkspaceInfo | null> {
    if (!orca.host.has('workspace.readContext')) return focusedWorkspaceCache
    try {
      const ctx = await orca.host.call('workspace.readContext')
      if (!ctx) {
        focusedWorkspaceCache = null
        return null
      }
      let matchedRow: {
        id: string
        kind?: string
        name: string
        path: string
        branch: string | null
        projectId?: string | null
        hostId: string | null
      } | null = null

      if (orca.host.has('workspace.list')) {
        const listRes = await orca.host.call('workspace.list').catch(() => null)
        const rows = listRes?.workspaces || []
        matchedRow = rows.find((w) => ctx.workspaceId && w.id === ctx.workspaceId)
          || rows.find((w) => w.name === ctx.displayName && (w.branch || '') === (ctx.branch || ''))
          || rows.find((w) => w.name === ctx.displayName)
          || null
      }

      focusedWorkspaceCache = {
        workspaceId: ctx.workspaceId || matchedRow?.id || null,
        projectId: matchedRow?.projectId || null,
        hostId: matchedRow?.hostId || null,
        kind: matchedRow?.kind || null,
        name: ctx.displayName || matchedRow?.name || 'Workspace',
        branch: ctx.branch || matchedRow?.branch || null,
        path: matchedRow?.path || '',
      }
      return focusedWorkspaceCache
    } catch {
      return focusedWorkspaceCache
    }
  }

  async function listWorkspaceAgents() {
    if (!orca.host.has('agents.list')) return []
    try {
      const res = await orca.host.call('agents.list')
      return res?.agents || []
    } catch {
      return []
    }
  }

  const probeAgentCatalog = process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1'
    ? async () => ({
        probedAt: Date.now(),
        source: 'mock',
        agents: [
          {
            id: 'claude',
            name: 'Claude',
            isDefault: true,
            available: true,
            unavailableReason: null,
            supportsModel: true,
            models: [
              {
                id: 'glm-5.4[1m]',
                resolvedModel: 'glm-5.4[1m]',
                label: 'Glm 5.4 (1M)',
                description: 'Primary model',
                isDefault: true,
                defaultEffort: 'high',
                efforts: [
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                  { value: 'xhigh', label: 'Extra high' },
                ],
              },
              {
                id: 'glm-5.3-flash[1m]',
                resolvedModel: 'glm-5.3-flash[1m]',
                label: 'Glm 5.3 Flash (1M)',
                description: 'Fast execution model',
                isDefault: false,
                defaultEffort: 'low',
                efforts: [
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                ],
              },
            ],
          },
          {
            id: 'dsh',
            name: 'DeepSeek Harness',
            isDefault: false,
            available: true,
            unavailableReason: null,
            supportsModel: true,
            models: [
              {
                id: '["deepseek-official","deepseek-v4-flash"]',
                resolvedModel: 'deepseek-v4-flash',
                label: 'deepseek-v4-flash',
                description: '',
                isDefault: false,
                defaultEffort: 'high',
                efforts: [
                  { value: 'off', label: 'Off' },
                  { value: 'low', label: 'Low' },
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Max' },
                ],
              },
            ],
          },
        ],
      })
    : (options?: { workspacePath?: string }) => probeOrcaAgentCatalog(options)

  async function readSettingString(key: string): Promise<string> {
    try {
      const value = await orca.settings.get(key)
      return typeof value === 'string' ? value.trim() : ''
    } catch {
      return ''
    }
  }

  // Run idempotent v0.4 -> v0.5 (chained v0.3 -> v0.4) data migration before service reads config
  const [, initialIsolationSetting, legacyDispatchModeSetting] = await Promise.all([
    resolveFocusedWorkspace().catch(() => null),
    readSettingString('defaultWorkspaceIsolation'),
    readSettingString('defaultDispatchMode'),
  ])
  try {
    const migrationRes = await runV05Migration({
      dataDir,
      realHome,
      legacyDefaultDispatchMode: legacyDispatchModeSetting,
      currentDefaultWorkspaceIsolation: initialIsolationSetting,
    })
    if (!migrationRes.alreadyMigrated) {
      orca.log(`[migration] v0.4->v0.5 ${migrationRes.state.status} (fromVersion=${migrationRes.state.fromVersion})`)
    }
  } catch (err) {
    orca.log(`[migration] skipped after error: ${err instanceof Error ? err.message : String(err)}`)
  }

  let defaultWorkspaceIsolation: WorkspaceIsolation = 'current'
  async function loadDefaultWorkspaceIsolation(): Promise<void> {
    const [rawIsolation, rawLegacy] = await Promise.all([
      readSettingString('defaultWorkspaceIsolation'),
      readSettingString('defaultDispatchMode'),
    ])
    const fromNewSetting = normalizeWorkspaceIsolation(rawIsolation)
    if (fromNewSetting) {
      defaultWorkspaceIsolation = fromNewSetting
      return
    }
    const fromLegacySetting = normalizeWorkspaceIsolation(rawLegacy)
    if (fromLegacySetting) {
      defaultWorkspaceIsolation = fromLegacySetting
      return
    }
    const cfg = await loadConfig(dataDir).catch(() => null)
    const fromConfig = normalizeWorkspaceIsolation(cfg?.defaultWorkspaceIsolation)
    defaultWorkspaceIsolation = fromConfig || 'current'
  }
  await loadDefaultWorkspaceIsolation()
  orca.settings.onDidChange((change) => {
    if (change.key === 'defaultWorkspaceIsolation' || change.key === 'defaultDispatchMode') {
      void loadDefaultWorkspaceIsolation()
    } else if (change.key === 'dataDir') {
      void resolveDataDir(orca, realHome).then((res) => syncDataDirPointer(res, realHome))
      orca.log('[settings] dataDir changed; reload the plugin for the new directory to take effect')
    }
  })

  async function resolveHostForWorkspace(workspaceId: string, workspacePath: string): Promise<{ hostId: string | null; kind: string | null }> {
    const focused = await resolveFocusedWorkspace()
    if ((workspaceId && workspaceId === focused?.workspaceId) || (workspacePath && workspacePath === focused?.path)) {
      return { hostId: focused?.hostId || null, kind: focused?.kind || null }
    }
    if (!orca.host.has('workspace.list')) return { hostId: null, kind: null }
    const listRes = await orca.host.call('workspace.list').catch(() => null)
    const row = listRes?.workspaces?.find((w) => (workspaceId && w.id === workspaceId) || (workspacePath && w.path === workspacePath))
    return { hostId: row?.hostId || null, kind: row?.kind || null }
  }

  const service = createRouterService({
    pluginRoot,
    dataDir,
    pluginVersion: PLUGIN_VERSION,
    globalSkillsDir,
    homeDir: realHome,
    hostBridge: {
      getFocusedWorkspace: resolveFocusedWorkspace,
      listAgents: listWorkspaceAgents,
      probeAgentCatalog,
      getDefaultWorkspaceIsolation: () => defaultWorkspaceIsolation,
      dispatch: async (req) => {
        const focused = await resolveFocusedWorkspace()
        const targetWorkspaceId = String(req.workspaceId || focused?.workspaceId || '')
        const targetPath = String(req.workspacePath || focused?.path || '')
        const effectiveIsolation: 'current' | 'new-child' = (req.workspaceIsolation || req.worktreeMode) === 'new-child' || req.mode === 'worktree'
          ? 'new-child'
          : 'current'
        const resolvedHost = await resolveHostForWorkspace(targetWorkspaceId, targetPath)
        const targetHostId = (typeof req.hostId === 'string' && req.hostId) ? req.hostId : resolvedHost.hostId
        const targetKind = (typeof req.workspaceKind === 'string' && req.workspaceKind) ? req.workspaceKind : resolvedHost.kind

        if (req.supervised) {
          return {
            ok: false,
            code: 'SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN',
            uncertain: false,
            dispatchId: null,
            error: '受监管 Orchestration Run 禁止由插件进程代调，请调用 tar_plan_team 后在 Coordinator 中直接执行 orca orchestration 命令。',
            workspaceId: targetWorkspaceId || null,
          }
        }

        if (targetHostId !== null && targetHostId !== 'local') {
          return {
            ok: false,
            code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
            uncertain: false,
            dispatchId: null,
            error: `非本机主机 ${targetHostId} 禁用面板 Quick Dispatch（Q4=B），请在本机 Coordinator 使用 tar_plan_team 配合 orca orchestration 编排。`,
            workspaceId: targetWorkspaceId || null,
          }
        }

        // Local desktop Quick Dispatch runs exclusively via the local Orca CLI (no Host API fallback)
        if (process.env.ORCA_TAR_DISABLE_CLI_DISPATCH === '1') {
          return {
            ok: false,
            code: 'CLI_DISPATCH_UNAVAILABLE',
            uncertain: false,
            dispatchId: null,
            error: '当前环境已禁用本机 Orca CLI 派发（v0.4 已移除 agent:launch / workspace:create 宿主回落）。',
            workspaceId: targetWorkspaceId || null,
          }
        }

        let cliRes: CliDispatchSuccess | CliDispatchFailure
        try {
          const cliOptions: CliDispatchOptions = {
            agent: String(req.agent || 'claude'),
            model: String(req.model || 'auto'),
            effort: String(req.effort || 'auto'),
            workspaceIsolation: effectiveIsolation,
            worktreeMode: effectiveIsolation,
            workspacePath: targetPath,
            hostId: targetHostId,
            workspaceKind: targetKind,
            branchName: String(req.branchName || ''),
            prompt: String(req.prompt || ''),
            supervised: false,
            surface: typeof req.surface === 'string' ? req.surface : null,
            effortSurface: typeof req.effortSurface === 'string' ? req.effortSurface : null,
            focus: req.focus !== false,
            focusTerminal: orca.host.has('terminal.focus')
              ? ({ terminalId }) => orca.host.call('terminal.focus', { terminalId })
              : null,
            openWorkspace: orca.host.has('workspace.open')
              ? ({ workspaceId }) => orca.host.call('workspace.open', { workspaceId })
              : null,
          }
          cliRes = await dispatchViaCli(cliOptions)
        } catch (err) {
          cliRes = {
            ok: false,
            fallbackAllowed: false,
            uncertain: true,
            errorCode: 'DISPATCHER_ERROR',
            error: err instanceof Error ? err.message : String(err),
            dispatchId: null,
            terminalId: null,
            workspaceId: null,
            surfaceKind: null,
            sessionHandle: null,
          }
        }

        if (cliRes.ok) {
          return {
            ok: true,
            mode: cliRes.mode,
            surface: cliRes.surface,
            focusHint: cliRes.focusHint,
            workspaceId: cliRes.workspaceId || targetWorkspaceId || null,
            workspacePath: cliRes.workspacePath || targetPath || null,
            terminalId: cliRes.terminalId,
            dispatchId: cliRes.dispatchId,
            taskId: cliRes.taskId,
            runId: cliRes.runId,
            surfaceKind: cliRes.surfaceKind || cliRes.outcomeKind,
            sessionHandle: cliRes.sessionHandle,
            promptDelivered: cliRes.promptDelivered,
            promptWarning: [cliRes.promptWarning, ...cliRes.warnings].filter(Boolean).join(' ') || null,
            remoteHost: null,
          }
        }

        orca.log(`[dispatch] orca CLI dispatch failed (${cliRes.errorCode || 'DISPATCH_UNCERTAIN'}; uncertain=${cliRes.uncertain}); not falling back`)
        return {
          ok: false,
          code: cliRes.errorCode || 'CLI_DISPATCH_FAILED',
          errorClass: cliRes.errorClass || (cliRes.uncertain ? 'uncertain' : 'pre-launch'),
          uncertain: cliRes.uncertain,
          state: cliRes.state || null,
          replayed: Boolean(cliRes.replayed),
          worktreeCreateOutcome: cliRes.worktreeCreateOutcome || null,
          effectsApplied: typeof cliRes.effectsApplied === 'boolean' ? cliRes.effectsApplied : null,
          hasLaunchHandle: Boolean(cliRes.hasLaunchHandle),
          hasResidualResources: Boolean(cliRes.hasResidualResources),
          dispatchId: cliRes.dispatchId,
          error: cliRes.error,
          terminalId: cliRes.terminalId,
          workspaceId: cliRes.workspaceId || targetWorkspaceId || null,
          surfaceKind: cliRes.surfaceKind,
          sessionHandle: cliRes.sessionHandle,
        }
      },
      onCooldownChanged: () => {
        if (!deactivated) {
          void syncStatusBar('cooldown:changed', { forcePost: false, postPanel: true }).catch(() => {})
        }
      },
    },
  })

  function resolveConfiguredInstalledAgents(): string[] | undefined {
    const raw = process.env.ORCA_TAR_INSTALLED_AGENTS
    if (typeof raw === 'string' && raw.trim()) {
      return raw.split(',').map((s) => s.trim()).filter(Boolean)
    }
    if (process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1') {
      return ['dsh']
    }
    return undefined
  }

  async function refreshSkillProjectionInspection(): Promise<Record<string, unknown> | null> {
    try {
      const snap = await inspectSkillProjections({
        homeDir: realHome,
        canonicalRoot: globalSkillsDir || undefined,
        pluginSkillsDir: path.join(pluginRoot, 'skills'),
        installedAgents: resolveConfiguredInstalledAgents(),
        skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
      })
      skillProjectionSnapshot = snap as unknown as Record<string, unknown>
      return skillProjectionSnapshot
    } catch {
      return skillProjectionSnapshot
    }
  }

  async function runSkillSync(trigger: 'activate' | 'manual', overwriteConflicts = false): Promise<Record<string, unknown>> {
    const report = await syncBundledSkills({
      trigger,
      overwriteConflicts,
      homeDir: realHome,
      canonicalRoot: globalSkillsDir || undefined,
      pluginSkillsDir: path.join(pluginRoot, 'skills'),
      pluginVersion: PLUGIN_VERSION,
      installedAgents: resolveConfiguredInstalledAgents(),
      skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
    })
    await refreshSkillProjectionInspection()
    return report as unknown as Record<string, unknown>
  }

  let lastStatusBarKey = ''
  let lastPanelPostAt = 0
  let lastComputedStatusBarState: TarStatusBarState | null = null
  let lastActiveTimedCooldowns: Array<{ key: string; agent: string; reasonKind: string; expiresAt: number }> = []
  const lastAgentStateByPane = new Map<string, string>()

  function scheduleCooldownExpiryTimer(
    earliestExpiresAt: number | null,
    activeEntries: Array<{ key: string; agent: string; reasonKind: string; expiresAt: number | null }> = [],
  ): void {
    lastActiveTimedCooldowns = activeEntries
      .filter((e): e is { key: string; agent: string; reasonKind: string; expiresAt: number } =>
        e !== null && typeof e.expiresAt === 'number' && Number.isFinite(e.expiresAt),
      )
      .map((e) => ({ key: e.key, agent: e.agent, reasonKind: e.reasonKind, expiresAt: e.expiresAt }))

    if (deactivated || earliestExpiresAt === null || !Number.isFinite(earliestExpiresAt)) {
      clearCooldownExpiryTimer()
      return
    }
    if (cooldownExpiryTimer && scheduledCooldownExpiresAt === earliestExpiresAt) {
      return
    }
    clearCooldownExpiryTimer()
    scheduledCooldownExpiresAt = earliestExpiresAt
    const rawDelay = Math.ceil(earliestExpiresAt - Date.now()) + 15
    const delayMs = Math.max(10, Math.min(rawDelay, MAX_TIMEOUT_DELAY_MS))
    cooldownExpiryTimer = setTimeout(() => {
      cooldownExpiryTimer = null
      scheduledCooldownExpiresAt = null
      if (deactivated) return
      void (async () => {
        const nowAtFire = Date.now()
        const previouslyActive = [...lastActiveTimedCooldowns]
        const nextSnap = await service.cooldownStore.getSnapshot().catch(() => null)
        const stillActiveKeys = new Set((nextSnap?.entries || []).map((e: { key: string }) => e.key))
        for (const prev of previouslyActive) {
          if (prev.expiresAt <= nowAtFire && !stillActiveKeys.has(prev.key)) {
            await appendTarEvent(dataDir, {
              event: 'cooldown_auto_healed',
              key: prev.key,
              agent: prev.agent,
              reasonKind: prev.reasonKind,
              trigger: 'expired',
            }).catch(() => {})
          }
        }
        scheduleCooldownExpiryTimer(nextSnap?.earliestExpiresAt ?? null, nextSnap?.entries || [])
        await syncStatusBar('cooldown:expired', { forcePost: true, postPanel: true })
      })().catch(() => {})
    }, delayMs)
    if (typeof (cooldownExpiryTimer as { unref?: () => void }).unref === 'function') {
      (cooldownExpiryTimer as { unref: () => void }).unref()
    }
  }

  async function computeCurrentStatusBarState(focused: FocusedWorkspaceInfo | null): Promise<TarStatusBarState> {
    const [liveAgents, cooldownSnap] = await Promise.all([
      listWorkspaceAgents().catch(() => []),
      service.cooldownStore.getSnapshot().catch(() => null),
    ])
    scheduleCooldownExpiryTimer(cooldownSnap?.earliestExpiresAt ?? null, cooldownSnap?.entries || [])
    const activeWorkers = (Array.isArray(liveAgents) ? liveAgents : []).filter(
      (a) => a && (a.state === 'working' || a.state === 'blocked'),
    ).length
    const proj = skillProjectionSnapshot as {
      issueCount?: number
      readyCount?: number
      totalBundledCount?: number
    } | null
    const state = computeTarStatusBarState({
      activeCooldownCount: Number(cooldownSnap?.activeCount ?? 0),
      skillIssueCount: Number(proj?.issueCount ?? 0),
      activeWorkers,
      workspaceName: focused?.name || 'global',
      rosterCount: cachedRosterCount,
      bundledReadyCount: Number(proj?.readyCount ?? 2),
      bundledTotalCount: Number(proj?.totalBundledCount ?? 2),
      guideOverride: statusBarGuideOverride,
    })
    lastComputedStatusBarState = state
    return state
  }

  async function syncStatusBar(reason: string, { forcePost = true, postPanel = true } = {}): Promise<TarStatusBarState | null> {
    if (deactivated) return lastComputedStatusBarState
    const focused = reason === 'event:workspace.changed' || reason === 'activate' || !focusedWorkspaceCache
      ? await resolveFocusedWorkspace()
      : focusedWorkspaceCache

    const state = await computeCurrentStatusBarState(focused)
    const nextBarKey = `${state.text}|${state.tone}|${state.icon}|${state.tooltip}`
    if (nextBarKey !== lastStatusBarKey && orca.host.has('statusBar.update')) {
      lastStatusBarKey = nextBarKey
      await orca.host.call('statusBar.update', {
        id: 'tar-status',
        text: state.text,
        icon: state.icon,
        tone: state.tone,
        tooltip: state.tooltip,
      }).catch(() => {})
    }

    if (!postPanel || deactivated) return state
    const now = Date.now()
    if (forcePost || now - lastPanelPostAt >= 2000) {
      lastPanelPostAt = now
      orca.panels.post('router.updated', {
        reason,
        workspaceName: focused?.name || null,
      })
    }
    return state
  }

  if (process.env.ORCA_TAR_DISABLE_IPC !== '1') {
    const endpointDir = resolveEndpointDir({ dataDir, homeDir: realHome })
    await syncMcpServerEntry(pluginRoot, endpointDir, (m) => orca.log(m))
    try {
      const ipcOptions = {
        dataDir,
        endpointDir,
        pluginVersion: PLUGIN_VERSION,
        onExec: async ({ tool, args }: IpcExecRequest) => {
          let execArgs = args
          if (tool === 'tar_prompt_manage' && String(args.action ?? '').trim().toLowerCase() === 'export_override') {
            const { content: _content, workspace: _workspace, ...exportOnly } = args
            execArgs = exportOnly
          }
          const result = await service.executeTool(tool, execArgs)
          if (tool === 'tar_config' || tool === 'tar_prompt_manage') {
            await syncStatusBar(`mcp:${tool}`)
          }
          return result
        },
      }
      const ipc = createIpcServer(ipcOptions)
      await ipc.start()
      activeIpcServer = ipc
      orca.log(`[ipc] listening on 127.0.0.1:${ipc.port} (dataDir=${dataDir}, endpointDir=${endpointDir})`)
    } catch (err) {
      orca.log(`[ipc] failed to start: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function inspectWorkspaceRulesOptIn(workspacePathOverride = ''): Promise<Record<string, unknown>> {
    const focused = await resolveFocusedWorkspace()
    const isRemote = Boolean(focused?.hostId && focused.hostId !== 'local')
    if (isRemote) {
      return {
        ok: true,
        remoteReadOnly: true,
        state: 'remote-readonly',
        hostId: focused?.hostId || null,
        snippet: rulesOptIn.getSnippet(),
      }
    }
    const targetPath = workspacePathOverride || focused?.path || ''
    if (!targetPath) {
      return {
        ok: false,
        state: 'no-workspace',
        snippet: rulesOptIn.getSnippet(),
      }
    }
    return (await rulesOptIn.status(targetPath)) as unknown as Record<string, unknown>
  }

  // =========================================================================
  // Panel ↔ Worker Internal RPC Handlers (§6.2 + legacy aliases)
  // =========================================================================
  orca.panels.handle('router.bootstrap', async (input) => {
    await activeIpcServer?.ensureDiscoveryFile()
    if (input?.forceProbe) {
      await service.getAgentCatalog({ forceRefresh: true })
    }
    const [snap, catalog, configRes, rulesState] = await Promise.all([
      service.status({}),
      service.catalogSearch({
        query: input?.query || '',
        division: input?.division || '',
        limit: input?.limit || 30,
        forceReload: Boolean(input?.forceReload),
      }),
      service.loadEffectiveConfig(),
      inspectWorkspaceRulesOptIn().catch(() => null),
    ])
    if (!skillProjectionSnapshot) {
      await refreshSkillProjectionInspection().catch(() => null)
    }
    cachedRosterCount = Number(catalog?.totalCatalogMembers ?? cachedRosterCount)

    // Cold-start one-shot consumption of pendingNavigationIntent
    let consumedIntent: NavigationIntent | null = null
    if (pendingNavigationIntent && Date.now() < pendingNavigationIntent.expiresAt) {
      consumedIntent = pendingNavigationIntent
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
      await syncStatusBar('bootstrap:intentConsumed', { postPanel: false })
    } else if (pendingNavigationIntent) {
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
    }

    // Strip redundant heavy blobs already returned at top level (`agentCatalog`, `skillProjection`)
    // to keep `router.bootstrap` comfortably below Orca's 64 KiB single-message frame limit.
    const { agentCatalog: _dupAgentCatalog, ...leanSnap } = snap as Record<string, unknown>
    return JSON.parse(JSON.stringify({
      ok: true,
      status: {
        ...leanSnap,
        ipcPort: activeIpcServer?.port ?? null,
      },
      catalog,
      config: configRes.config,
      agentCatalog: configRes.agentCatalog,
      pendingNavigationIntent: consumedIntent,
      skillProjection: skillProjectionSnapshot,
      rulesOptIn: rulesState,
    }))
  })

  orca.panels.handle('router.intent.ack', async (input) => {
    const id = typeof input?.id === 'string' ? input.id.trim() : ''
    if (id && pendingNavigationIntent && pendingNavigationIntent.id === id) {
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
      await syncStatusBar('intent:ack', { postPanel: false })
      return { ok: true, acknowledged: true }
    }
    return { ok: true, acknowledged: false }
  })

  // §6.2 router.roster.*
  orca.panels.handle('router.roster.search', async (input) => {
    const res = await service.catalogSearch(input || {})
    cachedRosterCount = Number(res?.totalCatalogMembers ?? cachedRosterCount)
    return res
  })
  orca.panels.handle('router.roster.detail', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })
  orca.panels.handle('router.roster.manage', async (input) => {
    const res = await service.promptManage(input)
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:roster.manage')
    return res
  })
  orca.panels.handle('router.roster.reload', async () => {
    const res = await service.promptManage({ action: 'reload' })
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:roster.reload')
    return res
  })

  // §6.2 router.routing.*
  orca.panels.handle('router.routing.get', async (input) => {
    const { config, agentCatalog } = await service.loadEffectiveConfig({ forceProbe: Boolean(input?.forceRefresh) })
    return { ok: true, config, agentCatalog }
  })
  orca.panels.handle('router.routing.set', async (input) => {
    const res = await service.configAction({ action: 'set', patch: input.patch })
    await syncStatusBar('panel:routing.set')
    return res
  })
  orca.panels.handle('router.routing.probe', async () => {
    const res = await service.configAction({ action: 'discover' }) as {
      ok: boolean
      agentCatalog: import('./protocol').OrcaAgentCatalog
      recommendedTracks?: Record<string, unknown>
    }
    await syncStatusBar('panel:routing.probe')
    return res
  })
  orca.panels.handle('router.routing.autoRecommend', async (input) => {
    const res = await service.configAction({ action: 'auto_recommend', forceRefresh: Boolean(input?.forceRefresh) })
    await syncStatusBar('panel:routing.autoRecommend')
    return res
  })

  // v0.5 Panel Cooldown RPCs (sharing CooldownStore with tar_config)
  orca.panels.handle('router.cooldown.set', async (input) => {
    const res = await service.configAction({ action: 'cooldown_set', ...(input || {}) })
    await syncStatusBar('panel:cooldown.set')
    return res
  })
  orca.panels.handle('router.cooldown.clear', async (input) => {
    const res = await service.configAction({ action: 'cooldown_clear', ...(input || {}), trigger: 'manual_panel' })
    await syncStatusBar('panel:cooldown.clear')
    return res
  })

  const handleQuickDispatch = async (input: Record<string, unknown>) => {
    const res = await service.quickDispatch(input) as {
      ok?: boolean
      failoverDisclosure?: FailoverDisclosure | null
    } & Record<string, unknown>

    // ADR-0007 §4.4: emit exactly 1 concise desktop notification ONLY when failover switched (`hopIndex > 0`);
    // primary launches keep zero desktop notifications.
    if (res?.ok === true && res.failoverDisclosure?.switched === true && orca.host.has('notifications.show')) {
      const fd = res.failoverDisclosure
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router · 已切换备用路由',
        body: `已从 ${fd.from.agent} 切至 ${fd.to.agent}（${fd.reasonSummary}）`,
      }).catch(() => {})
    }

    await syncStatusBar('panel:quickDispatch')
    return res
  }

  // §6.2 router.quickDispatch (zero desktop notification on primary; 1 concise notification on failover switch)
  orca.panels.handle('router.quickDispatch', async (input) => handleQuickDispatch(input))

  // §6.2 router.focusSession (Terminal -> terminal.focus; pure Chat -> workspace.open + honest hint)
  orca.panels.handle('router.focusSession', async (input) => {
    const terminalId = typeof input?.terminalId === 'string' ? input.terminalId.trim() : ''
    const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
    if (terminalId) {
      if (!orca.host.has('terminal.focus')) {
        return { ok: false, focused: false, mode: 'none' as const, error: 'terminal.focus is unavailable on this host.' }
      }
      try {
        const res = await orca.host.call('terminal.focus', { terminalId }) as { focused?: boolean } | null
        return { ok: true, focused: res?.focused !== false, mode: 'terminal' as const }
      } catch (err) {
        return { ok: false, focused: false, mode: 'none' as const, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (workspaceId) {
      if (!orca.host.has('workspace.open')) {
        return { ok: false, focused: false, mode: 'none' as const, error: 'workspace.open is unavailable on this host.' }
      }
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return {
          ok: true,
          focused: true,
          mode: 'workspace' as const,
          hint: '已切换到对应工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格',
        }
      } catch (err) {
        return { ok: false, focused: false, mode: 'none' as const, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return { ok: false, focused: false, mode: 'none' as const, error: 'terminalId or workspaceId is required.' }
  })

  // §6.2 router.skillsSync
  orca.panels.handle('router.skillsSync', async (input) => {
    const action = input?.action || 'inspect'
    if (action === 'adoptOwnership') {
      const skillName = typeof input?.skillName === 'string' ? input.skillName.trim() : ''
      if (!skillName) {
        return { ok: false, code: 'SKILL_NAME_REQUIRED', error: 'skillName is required' }
      }
      try {
        const res = await adoptSkillOwnership(skillName, {
          homeDir: realHome,
          canonicalRoot: globalSkillsDir || undefined,
          pluginVersion: PLUGIN_VERSION,
          installedAgents: resolveConfiguredInstalledAgents(),
          skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
        })
        await refreshSkillProjectionInspection()
        await syncStatusBar('panel:skillsSync:adoptOwnership')
        return { ok: true, ...res, snapshot: skillProjectionSnapshot }
      } catch (err) {
        return {
          ok: false,
          code: (err as { code?: string })?.code || 'ADOPT_OWNERSHIP_FAILED',
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }
    if (action === 'sync') {
      const report = await runSkillSync('manual', Boolean(input?.overwriteConflicts))
      await syncStatusBar('panel:skillsSync:sync')
      return { ok: true, report, snapshot: skillProjectionSnapshot }
    }
    const snapshot = await refreshSkillProjectionInspection()
    await syncStatusBar('panel:skillsSync:inspect', { postPanel: false })
    return { ok: true, snapshot }
  })

  // §6.2 router.rulesOptIn (strictly manual, never runs automatically)
  orca.panels.handle('router.rulesOptIn', async (input) => {
    const action = input?.action || 'status'
    const focused = await resolveFocusedWorkspace()
    const isRemote = Boolean(focused?.hostId && focused.hostId !== 'local')
    if (isRemote) {
      return {
        ok: action === 'status',
        remoteReadOnly: true,
        state: 'remote-readonly',
        hostId: focused?.hostId || null,
        snippet: rulesOptIn.getSnippet(),
        ...(action !== 'status'
          ? { error: '远端工作区不支持直接写入 AGENTS.md，请复制下方规则片段手工粘贴。' }
          : {}),
      }
    }
    const targetPath = (typeof input?.workspacePath === 'string' && input.workspacePath.trim())
      ? input.workspacePath.trim()
      : (focused?.path || '')
    if (!targetPath) {
      return {
        ok: false,
        errorCode: 'NO_WORKSPACE',
        error: '当前未聚焦任何本机工作区。',
        snippet: rulesOptIn.getSnippet(),
      }
    }
    if (action === 'write') {
      return (await rulesOptIn.write(targetPath)) as unknown as Record<string, unknown>
    }
    if (action === 'remove') {
      return (await rulesOptIn.remove(targetPath)) as unknown as Record<string, unknown>
    }
    return (await rulesOptIn.status(targetPath)) as unknown as Record<string, unknown>
  })

  // §6.2 router.statusRefresh (and legacy router.status)
  const handleStatusRequest = async (input: { workspace?: string; view?: 'full' | 'routing_health'; forceRefresh?: boolean } | undefined) => {
    await activeIpcServer?.ensureDiscoveryFile()
    const snap = await service.status(input || {})
    if (snap.view === 'routing_health') {
      return snap
    }
    cachedRosterCount = Number(snap.catalogSummary?.totalMembers ?? cachedRosterCount)
    return {
      ...snap,
      ipcPort: activeIpcServer?.port ?? null,
      skillProjection: skillProjectionSnapshot,
    }
  }
  orca.panels.handle('router.statusRefresh', handleStatusRequest)
  orca.panels.handle('router.status', handleStatusRequest)

  // Legacy/transitional RPCs kept for current panel.tsx & worker.test.ts compatibility
  orca.panels.handle('router.catalogSearch', async (input) => {
    const res = await service.catalogSearch(input || {})
    cachedRosterCount = Number(res?.totalCatalogMembers ?? cachedRosterCount)
    return res
  })

  orca.panels.handle('router.persona', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })

  orca.panels.handle('router.dispatch', async (input) => handleQuickDispatch(input))

  orca.panels.handle('router.promptManage', async (input) => {
    const res = await service.promptManage(input)
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:promptManage')
    return res
  })

  orca.panels.handle('router.configGet', async (input) => {
    const { config, agentCatalog } = await service.loadEffectiveConfig({ forceProbe: Boolean(input?.forceRefresh) })
    return { ok: true, config, agentCatalog }
  })

  orca.panels.handle('router.configSet', async (input) => {
    const res = await service.configAction({ action: 'set', patch: input.patch })
    await syncStatusBar('panel:configSet')
    return res
  })

  orca.panels.handle('router.configAutoRecommend', async (input) => {
    const res = await service.configAction({ action: 'auto_recommend', forceRefresh: Boolean(input?.forceRefresh) })
    await syncStatusBar('panel:configAutoRecommend')
    return res
  })

  orca.panels.handle('router.dismissMigrationNotice', async () => {
    const migrationState = await dismissLegacyWeeklyAutomationNotice(dataDir)
    return { ok: true, migrationState }
  })

  orca.panels.handle('router.focusTerminal', async (input) => {
    if (!input?.terminalId || !orca.host.has('terminal.focus')) {
      return { ok: false, focused: false, error: 'terminal.focus is unavailable on this host.' }
    }
    try {
      await orca.host.call('terminal.focus', { terminalId: input.terminalId })
      return { ok: true, focused: true }
    } catch (err) {
      return { ok: false, focused: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // =========================================================================
  // Commands (with 300ms ACK Navigation Intent Handshake & Low-Noise Feedback)
  // =========================================================================
  orca.commands.register('team-router.openStatusTarget', async () => {
    const focused = await resolveFocusedWorkspace()
    const currentState = await computeCurrentStatusBarState(focused)
    const now = Date.now()

    const intent: NavigationIntent = {
      id: crypto.randomUUID(),
      view: currentState.target.view,
      ...(currentState.target.filter ? { filter: currentState.target.filter } : {}),
      createdAt: now,
      expiresAt: now + navIntentTtlMs,
    }

    clearNavTimers()
    pendingNavigationIntent = intent
    statusBarGuideOverride = null

    orca.panels.post('router.navigate', intent)

    // 300ms liveness ACK handshake: if panel is closed, enter 15s accent guide + 1 concise guide notification
    navAckTimer = setTimeout(() => {
      navAckTimer = null
      if (deactivated) return
      if (!pendingNavigationIntent || pendingNavigationIntent.id !== intent.id) return

      const viewTitle = VIEW_LABELS[intent.view] || intent.view
      const shortTag = currentState.text.replace(/^TAR:\s*/, '')
      statusBarGuideOverride = {
        text: `打开右侧 TAR 面板 · ${shortTag}`,
        view: intent.view,
        expiresAt: intent.expiresAt,
      }
      void syncStatusBar('guide:openStatusTarget', { postPanel: false })

      if (orca.host.has('notifications.show')) {
        void orca.host.call('notifications.show', {
          title: 'Team Agent Router',
          body: `请点击右侧栏 Team Agent Router 图标打开面板，已为您定位到「${viewTitle}」`,
        }).catch(() => {})
      }

      const remainingMs = Math.max(0, intent.expiresAt - Date.now())
      navExpiryTimer = setTimeout(() => {
        navExpiryTimer = null
        if (deactivated) return
        if (pendingNavigationIntent?.id === intent.id) {
          pendingNavigationIntent = null
        }
        if (statusBarGuideOverride?.expiresAt === intent.expiresAt) {
          statusBarGuideOverride = null
          void syncStatusBar('guide:expired', { postPanel: false })
        }
      }, remainingMs)
      if (typeof (navExpiryTimer as { unref?: () => void }).unref === 'function') {
        (navExpiryTimer as { unref: () => void }).unref()
      }
    }, navAckTimeoutMs)
    if (typeof (navAckTimer as { unref?: () => void }).unref === 'function') {
      (navAckTimer as { unref: () => void }).unref()
    }

    return `Navigation target: ${intent.view}`
  })

  orca.commands.register('team-router.syncSkills', async () => {
    await runSkillSync('manual', false)
    const proj = skillProjectionSnapshot as { readyCount?: number; totalBundledCount?: number; issueCount?: number } | null
    const summary = `Skill sync complete: ${proj?.readyCount ?? 0}/${proj?.totalBundledCount ?? 2} 就绪，待处理 ${proj?.issueCount ?? 0}`
    await syncStatusBar('command:syncSkills')
    if (orca.host.has('notifications.show')) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router',
        body: summary,
      }).catch(() => {})
    }
    return summary
  })

  orca.commands.register('team-router.reloadCatalog', async () => {
    const res = await service.promptManage({ action: 'reload' })
    cachedRosterCount = Number(res.totalMembers ?? cachedRosterCount)
    const summary = `Role roster reloaded (${res.totalMembers ?? 0} members)`
    await syncStatusBar('command:reloadCatalog')
    if (orca.host.has('notifications.show')) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router',
        body: `角色名录已重载（共 ${res.totalMembers ?? 0} 位成员）`,
      }).catch(() => {})
    }
    return summary
  })

  // =========================================================================
  // Host Events
  // =========================================================================
  orca.events.on('workspace.changed', async () => {
    await syncStatusBar('event:workspace.changed')
  })

  function schedulePassiveStructuredChatProbe(payload: PassiveProbeEventPayload, tracked: { agent?: string; model?: string } | null): void {
    // Gate 1: Only trigger when mainAgent.outcome === 'failure'
    if (payload?.mainAgent?.outcome !== 'failure') return
    if (deactivated) return

    // Skip spawning host CLI in isolated unit tests unless CLI command is explicitly wired or probe enabled
    const cliProbeDisabled = process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1'
      && !process.env.ORCA_CLI_COMMAND
      && process.env.ORCA_TAR_ENABLE_PASSIVE_PROBE !== '1'
    if (process.env.ORCA_TAR_DISABLE_PASSIVE_PROBE === '1' || cliProbeDisabled) {
      return
    }

    const paneKey = trimNonEmpty(payload.paneKey || payload.sessionId || payload.terminalId)
    if (!paneKey) return
    if (passiveProbeInFlight.has(paneKey)) return

    const existingTimer = passiveProbeTimers.get(paneKey)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    const timer = setTimeout(() => {
      passiveProbeTimers.delete(paneKey)
      if (deactivated || passiveProbeInFlight.has(paneKey)) return
      passiveProbeInFlight.add(paneKey)
      void (async () => {
        try {
          const probeRes = await runPassiveStructuredChatProbe({
            payload,
            resolveHostId: async (wsId) => {
              const resolved = await resolveHostForWorkspace(wsId, '')
              return resolved.hostId
            },
            listLocalAgents: ({ timeoutMs }) => listLocalActiveAgents({ timeoutMs }),
            listActiveWorkers: ({ terminalState, full, timeoutMs }) =>
              listWorkers({ terminalState, full, timeoutMs }),
            readWorkerTranscript: ({ dispatchId, limit, timeoutMs }) =>
              readWorker({ dispatchId, limit, timeoutMs }),
            readChatTranscript: ({ sessionId, limit, timeoutMs }) =>
              readStructuredAgentSession({ sessionId, limit, timeoutMs }),
            recordCooldown: (args) => service.configAction({ action: 'cooldown_set', ...args }),
            fallbackAgent: tracked?.agent || '',
            fallbackModel: tracked?.model || '',
            timeoutMs: DEFAULT_PASSIVE_PROBE_TIMEOUT_MS,
          })
          if (probeRes.applied && !deactivated) {
            await syncStatusBar('passive-probe:cooldown', { forcePost: true, postPanel: true })
          }
        } catch (err) {
          orca.log(`[passive-probe] skipped after error: ${err instanceof Error ? err.message : String(err)}`)
        } finally {
          passiveProbeInFlight.delete(paneKey)
        }
      })()
    }, passiveProbeDebounceMs)

    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref()
    }
    passiveProbeTimers.set(paneKey, timer)
  }

  orca.events.on('agent.status.changed', async (payload) => {
    service.concurrencyTracker.invalidate()
    const paneId = payload.paneKey || payload.terminalId || 'default'
    const outcome = payload.mainAgent?.outcome || null
    const sig = `${payload.state}|${outcome || ''}`
    if (lastAgentStateByPane.get(paneId) === sig) {
      return
    }
    lastAgentStateByPane.delete(paneId)
    lastAgentStateByPane.set(paneId, sig)
    if (lastAgentStateByPane.size > MAX_TRACKED_AGENT_PANES) {
      lastAgentStateByPane.delete(lastAgentStateByPane.keys().next().value as string)
    }
    const tracked = service.findTrackedDispatch({
      terminalId: payload.terminalId || '',
      sessionId: payload.sessionId || '',
      paneKey: payload.paneKey || '',
      workspaceId: payload.workspaceId || '',
    })
    if (tracked) {
      service.updateTrackedDispatch(tracked.id, {
        state: payload.state,
        outcome: outcome || '',
        sessionId: payload.sessionId || '',
        paneKey: payload.paneKey || '',
      })
    }
    if (outcome === 'failure') {
      schedulePassiveStructuredChatProbe(payload as unknown as PassiveProbeEventPayload, tracked)
    }
    await syncStatusBar('event:agent.status.changed', { forcePost: false })
  })

  await syncStatusBar('activate', { postPanel: false })

  // Async silent activation auto-projection (Q1=B: never blocks activate, zero startup desktop notifications)
  if (process.env.ORCA_TAR_DISABLE_SKILL_SYNC !== '1') {
    activationSyncPromise = runSkillSync('activate', false)
      .then(() => {
        if (!deactivated) return syncStatusBar('activate:skillsSynced', { postPanel: false })
        return null
      })
      .catch((err) => {
        if (!deactivated) {
          orca.log(`[skills-sync:activate] skipped: ${err instanceof Error ? err.message : String(err)}`)
        }
      })
  }
}

export async function deactivate(): Promise<void> {
  const callbacks = activeCleanupCallbacks
  activeCleanupCallbacks = []
  for (const fn of callbacks) {
    try {
      await fn()
    } catch {
      // Ignore cleanup errors
    }
  }
  if (activeIpcServer) {
    const srv = activeIpcServer
    activeIpcServer = null
    await srv.stop()
  }
}
