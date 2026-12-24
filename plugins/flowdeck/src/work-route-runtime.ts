/**
 * plugins/flowdeck/src/work-route-runtime.ts — 5-Source WorkRoute Fusion Runtime.
 *
 * 5 fused signal sources (spec §4.4):
 *   1. v4 JSONL ledger (`runtime.workRoute`)
 *   2. Host `agents.list({ workspaceId })` reconciliation + `agent.status.changed`
 *   3. Observe-only `agent.tool.after` Hook (M7 pure: synchronous `< 5 ms`, O(1) parse & queue push,
 *      zero host/disk/panel/log sync calls; normalizes BOTH `flowdeck_*` and legacy `deck_*` tools)
 *   4. Ticket Worktree naming (`^ticket-([a-z0-9]{1,12})-`)
 *   5. Unified `orca-compat` CLI snapshot (shared `<= 2s` single-flight `getRawConcurrencySnapshot`
 *      + `listWorktreePs` for PR/Issue linked refs)
 *
 * Also handles:
 *   - `[#<n>]` Chat/Worktree auto-correlation & `agent.resume` for exited terminal sessions
 *   - FS-21 dwell notifications (`blocked` 45s / `waiting` 90s) with `isTicketCoveredByOrchestration`
 *     anti-double-popup suppression
 *   - `getActiveWorkingTicketsInWorkspace` for Path B `Q2=A` collision escalation
 *   - Strictly zero `node:child_process` imports.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import type { HookContinue, OrcaWorkerApi, PluginEvents, PluginHooks } from 'orca/worker'
import { resumableSessionsPathForDataDir, type ChatRegistry } from './chat-registry.ts'
import type { DeckWorkRouteEngine } from './core-facade.ts'
import type { NavigationIntentController } from './navigation-intent.ts'
import {
  formatTicketDwellNotification,
  isTicketCoveredByOrchestration,
  NOTIFICATION_KEY_COOLDOWN_MS,
  TICKET_BLOCKED_DWELL_MS,
  TICKET_WAITING_DWELL_MS,
  type NotificationController,
} from './notifications.ts'
import {
  CONCURRENCY_SNAPSHOT_TTL_MS,
  listLiveLocalAgents,
  type ListLiveLocalAgentsResult,
  type LiveLocalAgentEntry,
} from './orca-compat/catalog-and-concurrency.ts'
import type { OrcaCliTransportDeps } from './orca-compat/cli-transport.ts'
import {
  listWorktreePs,
  stripOrcaSessionPrefix,
  type WorktreePsEntry,
} from './orca-compat/session-actions.ts'
import type {
  OrchestrationSnapshotData,
  TicketLiveBinding,
  WorkRouteDismissResult,
  WorkRouteFocusRequest,
  WorkRouteFocusResult,
  WorkRouteIdleTerminal,
  WorkRouteReleaseResult,
  WorkRouteReopenRequest,
  WorkRouteReopenResult,
  WorkRouteResumeRequest,
  WorkRouteResumeResult,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorktreeLinkedRef,
} from './orca-types.ts'
import { pickMostUrgentTicket } from './status-bar.ts'
import {
  HYGIENE_HOOK_COMMAND_MAX_CHARS,
  HYGIENE_HOOK_FILEPATH_MAX_CHARS,
  HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES,
  sliceUtf8Suffix,
} from './routing/budgets.ts'
import type { WorkspaceSyncController } from './workspace-sync.ts'
import { extractTicketKeyFromWorktree } from './worktree.ts'

export const WORK_ROUTE_STATUS_DEBOUNCE_MS = 250
export const WORK_ROUTE_HOOK_DEBOUNCE_MS = 500
export const HOOK_QUEUE_MAX = 500
const CLI_SYNC_MIN_INTERVAL_MS = CONCURRENCY_SNAPSHOT_TTL_MS

interface SharedLiveAgentsCache {
  at: number
  result: ListLiveLocalAgentsResult
}
let sharedLiveAgentsCache: SharedLiveAgentsCache | null = null
let sharedLiveAgentsInFlight: Promise<ListLiveLocalAgentsResult> | null = null

/**
 * Shared `<= 2s` single-flight `orca agent list --environment local --json` snapshot
 * used by WorkRoute, Orchestration, and the 6-gate Passive Cooldown Probe.
 */
export async function getSharedLiveLocalAgents(
  options: { readonly forceRefresh?: boolean; readonly ttlMs?: number } = {},
  deps?: OrcaCliTransportDeps,
): Promise<ListLiveLocalAgentsResult> {
  const ttlMs = options.ttlMs ?? CONCURRENCY_SNAPSHOT_TTL_MS
  const bypassCache = Boolean(deps?.execFile)
  if (!bypassCache && !options.forceRefresh && sharedLiveAgentsCache && Date.now() - sharedLiveAgentsCache.at < ttlMs) {
    return sharedLiveAgentsCache.result
  }
  if (!bypassCache && sharedLiveAgentsInFlight) {
    return sharedLiveAgentsInFlight
  }
  const promise = listLiveLocalAgents({}, deps).then((res) => {
    if (!bypassCache) {
      sharedLiveAgentsCache = { at: Date.now(), result: res }
    }
    return res
  })
  if (!bypassCache) {
    sharedLiveAgentsInFlight = promise.finally(() => {
      sharedLiveAgentsInFlight = null
    })
    return sharedLiveAgentsInFlight
  }
  return promise
}

export function invalidateSharedLiveLocalAgents(): void {
  sharedLiveAgentsCache = null
}

/**
 * Canonical write tools tracked by the observe-only `agent.tool.after` hook.
 * Accepts BOTH `flowdeck_*` (v1.0) and legacy `deck_*` names and maps them to the engine's
 * canonical `deck_*` key in O(1).
 */
const WRITE_HOOK_TOOL_MAP: Readonly<Record<string, string>> = Object.freeze({
  flowdeck_issue_report: 'deck_issue_report',
  flowdeck_issue_create: 'deck_issue_create',
  flowdeck_issue_patch: 'deck_issue_patch',
  flowdeck_map_plan_create: 'deck_map_plan_create',
  flowdeck_map_link: 'deck_map_link',
  deck_issue_report: 'deck_issue_report',
  deck_issue_create: 'deck_issue_create',
  deck_issue_patch: 'deck_issue_patch',
  deck_map_plan_create: 'deck_map_plan_create',
  deck_map_link: 'deck_map_link',
})

/** O(1) hook tool name normalization: strips optional `mcp__<server>__` prefix. */
export function normalizeHookToolName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed.startsWith('mcp__')) {
    const sep = trimmed.indexOf('__', 5)
    if (sep > 5) return trimmed.slice(sep + 2)
  }
  return trimmed
}

/** O(1) mapping of `flowdeck_*` and legacy `deck_*` write tool names to engine canonical names. */
export function resolveWorkRouteHookWriteTool(raw: unknown): string | null {
  const norm = normalizeHookToolName(raw)
  return WRITE_HOOK_TOOL_MAP[norm] ?? null
}

/**
 * O(1) static tool map for L4 Code Hygiene observe-only `agent.tool.after` capture (ADR-0013 §2.3).
 * Active ONLY when `Lean Coding Module` is enabled in memory for the workspace.
 */
const HYGIENE_HOOK_TOOL_MAP: Readonly<Record<string, 'Bash' | 'Edit' | 'Write'>> = Object.freeze({
  Bash: 'Bash',
  bash: 'Bash',
  run_command: 'Bash',
  shell: 'Bash',
  Edit: 'Edit',
  edit: 'Edit',
  edit_file: 'Edit',
  MultiEdit: 'Edit',
  multi_edit: 'Edit',
  Write: 'Write',
  write: 'Write',
  write_file: 'Write',
})

/** O(1) mapping of `Bash`/`Edit`/`Write` (and common aliases) for L4 Code Hygiene tracking. */
export function resolveHygieneHookTool(raw: unknown): 'Bash' | 'Edit' | 'Write' | null {
  const norm = normalizeHookToolName(raw)
  return HYGIENE_HOOK_TOOL_MAP[norm] ?? null
}

export interface BoundedHygieneHookRecord {
  readonly tool: 'Bash' | 'Edit' | 'Write'
  readonly workspaceId: string | null
  readonly terminalId: string | null
  readonly agent: string | null
  readonly at: number
  readonly command?: string
  readonly filePath?: string
  readonly isError: boolean
  readonly outputTail?: string
}

function extractBoundedOutputTail(rawOutput: unknown): string | undefined {
  let candidate = ''
  if (typeof rawOutput === 'string') {
    candidate = rawOutput
  } else if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
    const rec = rawOutput as Record<string, unknown>
    const stdout = typeof rec.stdout === 'string' ? rec.stdout : ''
    const stderr = typeof rec.stderr === 'string' ? rec.stderr : ''
    if (stdout && stderr) {
      const sTail = stdout.length > HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES
        ? stdout.slice(stdout.length - HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES)
        : stdout
      const eTail = stderr.length > HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES
        ? stderr.slice(stderr.length - HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES)
        : stderr
      candidate = `${sTail}\n${eTail}`
    } else if (stdout) {
      candidate = stdout
    } else if (stderr) {
      candidate = stderr
    } else if (typeof rec.text === 'string') {
      candidate = rec.text
    } else if (typeof rec.output === 'string') {
      candidate = rec.output
    }
  }
  if (!candidate) return undefined
  // O(1) char-length pre-slice avoids measuring UTF-8 bytes over huge 128 KiB+ strings on the sync stack
  const preSliced = candidate.length > HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES
    ? candidate.slice(candidate.length - HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES)
    : candidate
  return sliceUtf8Suffix(preSliced, HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES)
}

function buildBoundedHygieneHookRecord(
  tool: 'Bash' | 'Edit' | 'Write',
  rec: Record<string, unknown>,
  workspaceId: string | null,
  terminalId: string | null,
  agent: string | null,
  at: number,
): BoundedHygieneHookRecord {
  const inputRaw = rec.input ?? rec.args
  const inputObj = inputRaw && typeof inputRaw === 'object' && !Array.isArray(inputRaw)
    ? (inputRaw as Record<string, unknown>)
    : null
  const outputRaw = rec.output ?? rec.result
  const outputObj = outputRaw && typeof outputRaw === 'object' && !Array.isArray(outputRaw)
    ? (outputRaw as Record<string, unknown>)
    : null

  const isError =
    rec.isError === true
    || rec.is_error === true
    || outputObj?.isError === true
    || outputObj?.is_error === true
    || outputObj?.ok === false
    || (typeof outputObj?.exitCode === 'number' && outputObj.exitCode !== 0)

  if (tool === 'Bash') {
    const rawCmd =
      (typeof inputObj?.command === 'string' && inputObj.command)
      || (typeof inputObj?.cmd === 'string' && inputObj.cmd)
      || (typeof inputObj?.CommandLine === 'string' && inputObj.CommandLine)
      || (typeof rec.command === 'string' && rec.command)
      || ''
    const command = rawCmd ? rawCmd.slice(0, HYGIENE_HOOK_COMMAND_MAX_CHARS) : undefined
    const outputTail = extractBoundedOutputTail(outputRaw)
    return {
      tool,
      workspaceId,
      terminalId,
      agent,
      at,
      ...(command !== undefined ? { command } : {}),
      isError,
      ...(outputTail !== undefined ? { outputTail } : {}),
    }
  }

  const rawPath =
    (typeof inputObj?.file_path === 'string' && inputObj.file_path)
    || (typeof inputObj?.filePath === 'string' && inputObj.filePath)
    || (typeof inputObj?.path === 'string' && inputObj.path)
    || (typeof inputObj?.Path === 'string' && inputObj.Path)
    || (typeof inputObj?.TargetFile === 'string' && inputObj.TargetFile)
    || (typeof rec.filePath === 'string' && rec.filePath)
    || ''
  const filePath = rawPath ? rawPath.slice(0, HYGIENE_HOOK_FILEPATH_MAX_CHARS) : undefined
  return {
    tool,
    workspaceId,
    terminalId,
    agent,
    at,
    ...(filePath !== undefined ? { filePath } : {}),
    isError,
  }
}

export interface WorkRouteRuntimeDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'> & { readonly grantedCapabilities?: readonly string[] }
  readonly engine: DeckWorkRouteEngine
  readonly workspaceSync: WorkspaceSyncController
  readonly refreshStatusBar: () => Promise<void>
  readonly setEnvHint: (reason: { zh: string; en: string }, durationMs?: number) => void
  readonly now?: () => number
  readonly statusDebounceMs?: number
  readonly hookDebounceMs?: number
  readonly chatRegistry?: ChatRegistry
  readonly cliDeps?: OrcaCliTransportDeps
  readonly cliPollEnabled?: boolean
  readonly dataDir?: string
  readonly notifications?: NotificationController
  readonly getOrchestrationSnapshot?: () => OrchestrationSnapshotData | null
  readonly isNotificationsEnabled?: () => boolean | Promise<boolean>
  readonly blockedDwellMs?: number
  readonly waitingDwellMs?: number
  readonly navigationIntent?: NavigationIntentController
  readonly onHygieneToolEvent?: (event: BoundedHygieneHookRecord) => void
}

export type UrgentRuntimeTarget =
  | {
      readonly kind: 'gate'
      readonly runId: string
      readonly gateId: string
      readonly ticketKey?: string
      readonly workspaceId?: string
      readonly question: string
    }
  | {
      readonly kind: 'terminal'
      readonly ticketKey: string
      readonly terminalId: string
      readonly workspaceId?: string
      readonly state: 'blocked' | 'waiting' | 'working'
    }
  | {
      readonly kind: 'chat'
      readonly ticketKey?: string
      readonly workspaceId?: string
      readonly chatRef?: string
      readonly chatTitle?: string
      readonly runId?: string
      readonly state: 'blocked' | 'waiting' | 'working'
    }

export interface FocusActiveTicketResult {
  focused: boolean
  terminalId?: string
  ticketKey?: string
  reason?: string
  targetKind?: 'gate' | 'terminal' | 'chat' | 'none'
  workspaceId?: string
  runId?: string
  gateId?: string
}

export function pickMostUrgentRuntimeTarget(
  workRoute: WorkRouteSnapshotData | null | undefined,
  orchestration: OrchestrationSnapshotData | null | undefined,
  focusedWorkspaceId: string | null,
): UrgentRuntimeTarget | null {
  const activeRuns = orchestration && orchestration.available && Array.isArray(orchestration.runs)
    ? orchestration.runs.filter((r) => r && !r.legacy && !r.runId.startsWith('pending-coordinator:'))
    : []

  // Tier 1: Pending Decision Gates
  let bestGate: Extract<UrgentRuntimeTarget, { kind: 'gate' }> | null = null
  let bestGateFocused = -1
  for (const run of activeRuns) {
    const taskKeyById = new Map<string, string>()
    for (const task of run.tasks ?? []) {
      if (task?.id && task.ticketKey) taskKeyById.set(task.id, task.ticketKey)
    }
    const focused = focusedWorkspaceId !== null && run.coordinatorWorkspaceId === focusedWorkspaceId ? 1 : 0
    for (const gate of run.gates ?? []) {
      if (gate?.status !== 'pending') continue
      if (bestGate === null || focused > bestGateFocused) {
        const ticketKey = gate.taskId ? taskKeyById.get(gate.taskId) : undefined
        bestGate = {
          kind: 'gate',
          runId: run.runId,
          gateId: gate.id,
          ...(ticketKey ? { ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          question: gate.question,
        }
        bestGateFocused = focused
      }
    }
  }
  if (bestGate) return bestGate

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : []
  const toTicketTarget = (
    ticket: WorkRouteSnapshotTicket,
  ): Extract<UrgentRuntimeTarget, { kind: 'terminal' | 'chat' }> => {
    const state = ticket.state as 'blocked' | 'waiting' | 'working'
    const workspaceId = ticket.workspaceIds[0]
    if (ticket.terminalIds.length > 0 && (ticket.sessionKind !== 'chat' || !ticket.chatRef)) {
      return {
        kind: 'terminal',
        ticketKey: ticket.ticketKey,
        terminalId: ticket.terminalIds[0]!,
        ...(workspaceId ? { workspaceId } : {}),
        state,
      }
    }
    return {
      kind: 'chat',
      ticketKey: ticket.ticketKey,
      ...(workspaceId ? { workspaceId } : {}),
      ...(ticket.chatRef ? { chatRef: ticket.chatRef } : {}),
      ...(ticket.chatTitle ? { chatTitle: ticket.chatTitle } : {}),
      state,
    }
  }

  // Tier 2: blocked > waiting
  const attentionTickets = tickets.filter((t) => t.live && (t.state === 'blocked' || t.state === 'waiting'))
  const urgentAttention = pickMostUrgentTicket(attentionTickets, focusedWorkspaceId)
  if (urgentAttention) return toTicketTarget(urgentAttention)

  let bestOrchAttention: Extract<UrgentRuntimeTarget, { kind: 'chat' }> | null = null
  let bestOrchRank = -1
  for (const run of activeRuns) {
    for (const worker of run.workers ?? []) {
      const isBlocked =
        worker.waitingOnHuman === 'blocked'
        || ((worker.state === 'failed' || worker.state === 'lost') && worker.terminalState !== 'released')
      const isWaiting = worker.waitingOnHuman === 'waiting'
      if (!isBlocked && !isWaiting) continue
      const rank = isBlocked ? 2 : 1
      if (bestOrchAttention === null || rank > bestOrchRank) {
        bestOrchAttention = {
          kind: 'chat',
          ...(worker.ticketKey ? { ticketKey: worker.ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          ...(run.coordinatorChatRef ? { chatRef: run.coordinatorChatRef } : {}),
          ...(run.coordinatorTitle ? { chatTitle: run.coordinatorTitle } : {}),
          runId: run.runId,
          state: isBlocked ? 'blocked' : 'waiting',
        }
        bestOrchRank = rank
      }
    }
  }
  if (bestOrchAttention) return bestOrchAttention

  // Tier 3: working
  const workingTickets = tickets.filter((t) => t.live && t.state === 'working')
  const urgentWorking = pickMostUrgentTicket(workingTickets, focusedWorkspaceId)
  if (urgentWorking) return toTicketTarget(urgentWorking)

  for (const run of activeRuns) {
    for (const worker of run.workers ?? []) {
      if (worker.liveness === 'live' || worker.terminalState === 'active') {
        return {
          kind: 'chat',
          ...(worker.ticketKey ? { ticketKey: worker.ticketKey } : {}),
          ...(run.coordinatorWorkspaceId ? { workspaceId: run.coordinatorWorkspaceId } : {}),
          ...(run.coordinatorChatRef ? { chatRef: run.coordinatorChatRef } : {}),
          ...(run.coordinatorTitle ? { chatTitle: run.coordinatorTitle } : {}),
          runId: run.runId,
          state: 'working',
        }
      }
    }
  }

  return null
}

export interface WorkRouteRuntime {
  syncAndReconcile(): Promise<void>
  reconcileAgents(workspaceIds?: readonly string[]): Promise<void>
  reconcileScope(cwdOverride?: string | null): Promise<void>
  handleWorkspaceRemoved(payload: PluginEvents['workspace.removed']): void
  handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void
  handleWorkRouteMutated(info: { cwd: string; tool: string; terminalId?: string; agent?: string }): void
  handleToolAfterHook(
    event: PluginHooks['agent.tool.after']['event'],
    next: (event?: PluginHooks['agent.tool.after']['event']) => HookContinue,
  ): HookContinue
  setLeanCodingWorkspaces(workspaceKeys: Iterable<string> | null): void
  setLeanCodingEnabledPredicate(predicate: ((workspaceId: string | null) => boolean) | null): void
  getSnapshot(cwdOverride?: string | null): Promise<WorkRouteSnapshotData>
  getTicketLiveBinding(workspaceId: string | null, ticketKey: string): Promise<TicketLiveBinding | null>
  getActiveWorkingTicketsInWorkspace(workspaceId: string): Promise<string[]>
  listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[]
  focusActiveTicket(): Promise<FocusActiveTicketResult>
  focusTerminal(req: WorkRouteFocusRequest): Promise<WorkRouteFocusResult>
  reopenTicket(
    req: WorkRouteReopenRequest,
    opts?: { defaultAgent?: string; autoFocus?: boolean },
  ): Promise<WorkRouteReopenResult>
  resumeTicket(
    req: WorkRouteResumeRequest,
    opts?: { autoFocus?: boolean },
  ): Promise<WorkRouteResumeResult>
  syncCliSources(): Promise<void>
  notifyOrchestrationChanged(): void
  refreshDwellNotifications(): Promise<void>
  hasActiveDwellTimer(): boolean
  dismissTicket(ticketKey: string, cwd?: string): Promise<WorkRouteDismissResult>
  releaseTicket(ticketKey: string, cwd?: string): Promise<WorkRouteReleaseResult>
  dispose(): void
}

type QueuedHookItem =
  | {
      readonly kind: 'workroute'
      readonly tool: string
      readonly input: unknown
      readonly output: unknown
      readonly terminalId: string | null
      readonly workspaceId: string | null
      readonly agent: string | null
      readonly at: number
    }
  | {
      readonly kind: 'hygiene'
      readonly record: BoundedHygieneHookRecord
    }

const EMPTY_SNAPSHOT_BASE = Object.freeze({
  workspaceId: null,
  workspaceName: '',
  rootKey: '',
  liveStatusAvailable: false,
  tickets: [] as WorkRouteSnapshotData['tickets'],
  counts: Object.freeze({
    blocked: 0,
    waiting: 0,
    working: 0,
    done: 0,
    stale: 0,
    activeSessions: 0,
    idleTerminals: 0,
  }),
  idleTerminals: [] as WorkRouteIdleTerminal[],
})

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined
}

function hostErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim()
    if (msg) return msg
  }
  return String(err)
}

function hasCapability(
  orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] },
  cap: string,
): boolean {
  return !Array.isArray(orca.grantedCapabilities) || orca.grantedCapabilities.includes(cap)
}

function buildTicketReopenPrompt(ticketKey: string, title?: string): string {
  const safeTitle = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ').slice(0, 120) : ''
  const heading = safeTitle ? `#${ticketKey} (${safeTitle})` : `#${ticketKey}`
  return [
    `继续处理工单 ${heading}。`,
    '请先调用 `flowdeck_issue_get` 查看该工单最新上下文，开始推进或变更进度时调用 `flowdeck_issue_report` 更新 WorkRoute。',
  ].join('\n')
}

const RESUMABLE_AGENT_IDS = [
  'claude', 'codebuddy', 'codex', 'qoder', 'qoder-cn', 'qwen-code', 'gemini', 'antigravity',
  'opencode', 'opencode2', 'pi', 'mimo-code', 'droid', 'grok', 'devin', 'omp', 'prime-agent',
  'copilot', 'cursor', 'kimi', 'muse', 'zcode', 'dsh', 'jcode', 'kiro', 'hermes',
] as const
type ResumableAgentId = (typeof RESUMABLE_AGENT_IDS)[number]
const RESUMABLE_AGENTS: ReadonlySet<string> = new Set(RESUMABLE_AGENT_IDS)

function isResumableAgent(agent: string): agent is ResumableAgentId {
  return RESUMABLE_AGENTS.has(agent)
}

function extractTicketKeyFromChatTitle(title: string): string | undefined {
  if (!title) return undefined
  const m = /#([a-z]{0,4}\d{1,6})\b/i.exec(title)
  return m?.[1]?.toLowerCase()
}

export function canonicalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const resolved = path.resolve(trimmed)
  try {
    return fsSync.realpathSync(resolved)
  } catch {
    let cur = resolved
    const suffix: string[] = []
    while (true) {
      const parent = path.dirname(cur)
      if (parent === cur) return resolved
      suffix.unshift(path.basename(cur))
      cur = parent
      try {
        const realAncestor = fsSync.realpathSync(cur)
        return path.join(realAncestor, ...suffix)
      } catch {
        // continue walking up
      }
    }
  }
}

export function extractPathFromCliWorktreeId(rawWorktreeId: string | null | undefined): string {
  if (typeof rawWorktreeId !== 'string') return ''
  const trimmed = rawWorktreeId.trim()
  if (!trimmed) return ''
  const sep = trimmed.indexOf('::')
  if (sep >= 0) {
    const candidate = trimmed.slice(sep + 2).trim()
    if (candidate) return candidate
  }
  return ''
}

function parseLinkedRef(raw: unknown, fallbackKind: 'pr' | 'mr' | 'issue'): WorktreeLinkedRef | null {
  if (raw == null) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#'
    return { kind: fallbackKind, number: raw, label: `${prefix}${raw}` }
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const clean = raw.trim()
    const isUrl = /^https?:\/\//i.test(clean)
    const numMatch = /(?:pull|issues|merge_requests)\/(\d+)/i.exec(clean) ?? /^#?!(\d+)$/.exec(clean)
    const num = numMatch?.[1] ? Number(numMatch[1]) : undefined
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#'
    return {
      kind: fallbackKind,
      ...(num !== undefined ? { number: num } : {}),
      ...(isUrl ? { url: clean } : {}),
      label: num !== undefined ? `${prefix}${num}` : clean.slice(0, 32),
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const num = typeof rec.number === 'number' ? rec.number : typeof rec.iid === 'number' ? rec.iid : undefined
    const url = typeof rec.url === 'string' ? rec.url : typeof rec.webUrl === 'string' ? rec.webUrl : undefined
    const prefix = fallbackKind === 'mr' ? 'MR !' : fallbackKind === 'pr' ? 'PR #' : '#'
    const label =
      typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim()
        : num !== undefined
          ? `${prefix}${num}`
          : url
            ? url.slice(0, 32)
            : ''
    if (!label) return null
    return {
      kind: fallbackKind,
      ...(num !== undefined ? { number: num } : {}),
      ...(url ? { url } : {}),
      label,
    }
  }
  return null
}

export function createWorkRouteRuntime(deps: WorkRouteRuntimeDeps): WorkRouteRuntime {
  const { orca, engine, workspaceSync, refreshStatusBar, setEnvHint } = deps
  const now = deps.now ?? (() => Date.now())
  const statusDebounceMs = deps.statusDebounceMs ?? WORK_ROUTE_STATUS_DEBOUNCE_MS
  const hookDebounceMs = deps.hookDebounceMs ?? WORK_ROUTE_HOOK_DEBOUNCE_MS
  const chatRegistry = deps.chatRegistry
  const effectiveDataDir =
    (typeof deps.dataDir === 'string' && deps.dataDir.trim() !== '' ? deps.dataDir.trim() : '')
    || (typeof workspaceSync?.filePath === 'string' && workspaceSync.filePath.trim() !== ''
      ? path.dirname(workspaceSync.filePath)
      : '')
  if (chatRegistry && effectiveDataDir) {
    chatRegistry.attachPersistence(resumableSessionsPathForDataDir(effectiveDataDir))
  }

  const hookQueue: QueuedHookItem[] = []
  const leanCodingWorkspaces = new Set<string>()
  let leanCodingPredicate: ((workspaceId: string | null) => boolean) | null = null
  let drainScheduled = false
  let pushTimer: NodeJS.Timeout | undefined
  let pushDueAt = 0
  let disposed = false

  function isLeanCodingActiveInMemory(workspaceId: string | null): boolean {
    if (leanCodingPredicate !== null) {
      return leanCodingPredicate(workspaceId)
    }
    if (leanCodingWorkspaces.size === 0) return false
    if (leanCodingWorkspaces.has('*')) return true
    return workspaceId !== null && leanCodingWorkspaces.has(workspaceId)
  }

  function setLeanCodingWorkspaces(workspaceKeys: Iterable<string> | null): void {
    leanCodingWorkspaces.clear()
    if (!workspaceKeys) return
    for (const key of workspaceKeys) {
      if (typeof key === 'string' && key.trim() !== '') {
        leanCodingWorkspaces.add(key.trim())
      }
    }
  }

  function setLeanCodingEnabledPredicate(
    predicate: ((workspaceId: string | null) => boolean) | null,
  ): void {
    leanCodingPredicate = typeof predicate === 'function' ? predicate : null
  }

  interface DwellEpisode {
    ticketKey: string
    state: 'blocked' | 'waiting'
    enteredAt: number
    title?: string
    notified: boolean
    nextRetryAt?: number
  }
  const blockedDwellMs =
    typeof deps.blockedDwellMs === 'number' && Number.isFinite(deps.blockedDwellMs) && deps.blockedDwellMs >= 0
      ? Math.floor(deps.blockedDwellMs)
      : TICKET_BLOCKED_DWELL_MS
  const waitingDwellMs =
    typeof deps.waitingDwellMs === 'number' && Number.isFinite(deps.waitingDwellMs) && deps.waitingDwellMs >= 0
      ? Math.floor(deps.waitingDwellMs)
      : TICKET_WAITING_DWELL_MS
  const dwellEpisodes = new Map<string, DwellEpisode>()
  let hasObservedDwellBaseline = false
  let dwellTimer: NodeJS.Timeout | undefined
  let dwellTickInFlight = false

  const linkedByWorkspace = new Map<string, { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string }>()
  const linkedByCanonicalPath = new Map<string, { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string }>()
  const terminalSessionInfo = new Map<string, { sessionId: string; agent: string; workspaceId: string; updatedAt: number }>()
  const knownAgentByTerminal = new Map<string, string>()
  const seenAgentListChatRefs = new Set<string>()
  let cliSyncInFlight: Promise<void> | null = null
  let lastCliSyncAt = 0

  interface WorkspaceAlignment {
    readonly idSet: Set<string>
    readonly idByCanonPath: Map<string, string>
    readonly idByResolvedPath: Map<string, string>
    readonly canonPathById: Map<string, string>
  }

  function buildWorkspaceAlignment(): WorkspaceAlignment {
    const idSet = new Set<string>()
    const idByCanonPath = new Map<string, string>()
    const idByResolvedPath = new Map<string, string>()
    const canonPathById = new Map<string, string>()
    for (const ws of workspaceSync.getWorkspaces()) {
      if (!ws?.id) continue
      idSet.add(ws.id)
      if (typeof ws.path === 'string' && ws.path.trim() !== '') {
        const resolved = path.resolve(ws.path.trim())
        const canon = canonicalizeWorkspacePath(resolved)
        idByResolvedPath.set(resolved, ws.id)
        if (canon) {
          idByCanonPath.set(canon, ws.id)
          canonPathById.set(ws.id, canon)
        }
      }
    }
    return { idSet, idByCanonPath, idByResolvedPath, canonPathById }
  }

  function alignWorkspaceId(
    rawWorktreeId?: string | null,
    rawPath?: string | null,
    alignment: WorkspaceAlignment = buildWorkspaceAlignment(),
  ): string {
    const trimmedId = typeof rawWorktreeId === 'string' ? rawWorktreeId.trim() : ''
    if (trimmedId && alignment.idSet.has(trimmedId)) return trimmedId
    const candidates: string[] = []
    if (typeof rawPath === 'string' && rawPath.trim() !== '') candidates.push(rawPath.trim())
    const extracted = extractPathFromCliWorktreeId(trimmedId)
    if (extracted) candidates.push(extracted)
    if (trimmedId && path.isAbsolute(trimmedId)) candidates.push(trimmedId)
    for (const candidate of candidates) {
      const resolved = path.resolve(candidate)
      const canon = canonicalizeWorkspacePath(resolved)
      const hit = (canon ? alignment.idByCanonPath.get(canon) : undefined) ?? alignment.idByResolvedPath.get(resolved)
      if (hit) return hit
    }
    return trimmedId
  }

  function matchWorkspaceByCwd(
    workspaces: ReturnType<WorkspaceSyncController['getWorkspaces']>,
    cwd: string,
  ) {
    const direct = workspaces.find((ws) => ws.path === cwd)
    if (direct) return direct
    const resolved = path.resolve(cwd)
    const byResolved = workspaces.find((ws) => path.resolve(ws.path) === resolved)
    if (byResolved) return byResolved
    const canon = canonicalizeWorkspacePath(resolved)
    if (!canon) return undefined
    return workspaces.find((ws) => canonicalizeWorkspacePath(ws.path) === canon)
  }

  function lookupLinkedMeta(
    workspaceId: string,
    alignment: WorkspaceAlignment,
  ): { pr: WorktreeLinkedRef | null; issue: WorktreeLinkedRef | null; ticketKey?: string } | undefined {
    const direct = linkedByWorkspace.get(workspaceId)
    if (direct) return direct
    const aligned = alignWorkspaceId(workspaceId, undefined, alignment)
    if (aligned && aligned !== workspaceId) {
      const byAligned = linkedByWorkspace.get(aligned)
      if (byAligned) return byAligned
    }
    const canon = alignment.canonPathById.get(aligned || workspaceId)
    if (canon) return linkedByCanonicalPath.get(canon)
    return undefined
  }

  function clearDwellTimer(): void {
    if (dwellTimer !== undefined) {
      clearTimeout(dwellTimer)
      dwellTimer = undefined
    }
  }

  function scheduleNextDwellTick(): void {
    clearDwellTimer()
    if (disposed || !deps.notifications) return
    const ts = now()
    let earliestAt = Number.POSITIVE_INFINITY
    for (const ep of dwellEpisodes.values()) {
      if (ep.notified) continue
      const dwellMs = ep.state === 'blocked' ? blockedDwellMs : waitingDwellMs
      const dueAt = ep.nextRetryAt !== undefined ? Math.max(ep.enteredAt + dwellMs, ep.nextRetryAt) : ep.enteredAt + dwellMs
      if (dueAt < earliestAt) earliestAt = dueAt
    }
    if (!Number.isFinite(earliestAt)) return
    const delay = Math.max(0, earliestAt - ts)
    dwellTimer = setTimeout(() => {
      dwellTimer = undefined
      void runDwellCheck()
    }, delay)
    dwellTimer.unref?.()
  }

  async function runDwellCheck(): Promise<void> {
    if (disposed || dwellTickInFlight || !deps.notifications) return
    dwellTickInFlight = true
    try {
      const enabled = deps.isNotificationsEnabled
        ? await Promise.resolve(deps.isNotificationsEnabled()).catch(() => false)
        : true
      if (!enabled || disposed) {
        clearDwellTimer()
        return
      }
      const ts = now()
      const orchestration = deps.getOrchestrationSnapshot?.() ?? null
      for (const ep of dwellEpisodes.values()) {
        if (ep.notified) continue
        const dwellMs = ep.state === 'blocked' ? blockedDwellMs : waitingDwellMs
        const dueAt = ep.nextRetryAt !== undefined ? Math.max(ep.enteredAt + dwellMs, ep.nextRetryAt) : ep.enteredAt + dwellMs
        if (ts < dueAt) continue
        // Anti-double-popup guard: suppress single-ticket dwell notification if covered by active orchestration
        if (isTicketCoveredByOrchestration(ep.ticketKey, orchestration)) {
          ep.notified = true
          continue
        }
        const formatted = formatTicketDwellNotification({
          ticketKey: ep.ticketKey,
          state: ep.state,
          title: ep.title,
        })
        const res = await deps.notifications.notify({
          kind: formatted.kind,
          key: ep.ticketKey,
          title: formatted.title,
          body: formatted.body,
        })
        if (res.delivered || res.suppressed === 'disabled' || res.suppressed === 'unavailable') {
          ep.notified = true
        } else if (res.suppressed === 'cooldown' || res.suppressed === 'burst_limit') {
          ep.nextRetryAt = ts + NOTIFICATION_KEY_COOLDOWN_MS
        }
      }
    } finally {
      dwellTickInFlight = false
      scheduleNextDwellTick()
    }
  }

  function reconcileDwellEpisodes(snapshot: WorkRouteSnapshotData): void {
    if (!deps.notifications || disposed) return
    const ts = now()
    const currentKeys = new Set<string>()
    for (const ticket of snapshot.tickets) {
      if (!ticket.live || (ticket.state !== 'blocked' && ticket.state !== 'waiting')) continue
      const key = ticket.ticketKey.trim().replace(/^#+/, '').toLowerCase()
      if (!key) continue
      currentKeys.add(key)
      const existing = dwellEpisodes.get(key)
      if (!existing || existing.state !== ticket.state) {
        dwellEpisodes.set(key, {
          ticketKey: ticket.ticketKey,
          state: ticket.state,
          enteredAt: ts,
          title: ticket.title,
          // Baseline tickets already in blocked/waiting on startup don't spam immediately
          notified: !hasObservedDwellBaseline,
        })
      } else if (ticket.title && !existing.title) {
        existing.title = ticket.title
      }
    }
    for (const key of [...dwellEpisodes.keys()]) {
      if (!currentKeys.has(key)) dwellEpisodes.delete(key)
    }
    hasObservedDwellBaseline = true
    scheduleNextDwellTick()
  }

  function scopeForCwd(cwdOverride?: string | null): { cwd: string | null; focusedWorkspaceId: string | null } {
    const workspaces = workspaceSync.getWorkspaces()
    if (typeof cwdOverride === 'string' && cwdOverride.trim() !== '') {
      const hit = matchWorkspaceByCwd(workspaces, cwdOverride.trim())
      return {
        cwd: hit?.path ?? path.resolve(cwdOverride.trim()),
        focusedWorkspaceId: hit?.id ?? workspaceSync.getFocusedWorkspaceId(),
      }
    }
    return {
      cwd: workspaceSync.getFocusedCwd(),
      focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId(),
    }
  }

  function resolveSnapshotScopeWorkspaceIds(
    raw: WorkRouteSnapshotData,
    scope: { cwd: string | null; focusedWorkspaceId: string | null },
    alignment: WorkspaceAlignment,
  ): Set<string> {
    const scopeIds = new Set<string>()
    const workspaces = workspaceSync.getWorkspaces()
    const targetWs =
      (scope.focusedWorkspaceId ? workspaces.find((w) => w.id === scope.focusedWorkspaceId) : undefined)
      ?? (scope.cwd ? matchWorkspaceByCwd(workspaces, scope.cwd) : undefined)
      ?? (raw.workspaceId ? workspaces.find((w) => w.id === raw.workspaceId) : undefined)

    if (targetWs) {
      scopeIds.add(targetWs.id)
      if (targetWs.projectId) {
        for (const ws of workspaces) {
          if (ws.projectId === targetWs.projectId) scopeIds.add(ws.id)
        }
      }
    }
    if (scope.focusedWorkspaceId) {
      scopeIds.add(alignWorkspaceId(scope.focusedWorkspaceId, scope.cwd, alignment))
    } else if (raw.workspaceId) {
      scopeIds.add(alignWorkspaceId(raw.workspaceId, scope.cwd, alignment))
    }
    scopeIds.delete('')
    return scopeIds
  }

  function enrichSnapshotWithCliSources(
    raw: WorkRouteSnapshotData,
    scope: { cwd: string | null; focusedWorkspaceId: string | null },
  ): WorkRouteSnapshotData {
    const alignment = buildWorkspaceAlignment()
    const scopeIds = resolveSnapshotScopeWorkspaceIds(raw, scope, alignment)
    const orchestration = deps.getOrchestrationSnapshot?.() ?? null
    const runByTicket = new Map<string, string>()
    if (orchestration?.available && Array.isArray(orchestration.runs)) {
      for (const run of orchestration.runs) {
        if (!run || run.legacy || run.runId.startsWith('pending-coordinator:')) continue
        for (const task of run.tasks ?? []) {
          if (task.ticketKey) runByTicket.set(task.ticketKey.trim().replace(/^#/, '').toLowerCase(), run.runId)
        }
        for (const worker of run.workers ?? []) {
          if (worker.ticketKey) runByTicket.set(worker.ticketKey.trim().replace(/^#/, '').toLowerCase(), run.runId)
        }
      }
    }

    const tickets: WorkRouteSnapshotTicket[] = raw.tickets.map((ticket) => {
      const normKey = ticket.ticketKey.trim().replace(/^#/, '').toLowerCase()
      const next: WorkRouteSnapshotTicket = { ...ticket }

      // Correlate live Chat from ChatRegistry strictly within snapshot scope
      const rawChat = chatRegistry?.resolveChatByTicket(normKey, ticket.workspaceIds[0] ?? null) ?? null
      const rawChatWsId = rawChat ? alignWorkspaceId(rawChat.workspaceId, undefined, alignment) : ''
      const chat = rawChat && rawChatWsId !== '' && (scopeIds.size === 0 || scopeIds.has(rawChatWsId))
        ? rawChat
        : null
      if (chat) {
        next.sessionKind = 'chat'
        next.chatRef = chat.chatRef
        next.chatTitle = chat.title
        if (!next.live && (chat.state === 'working' || chat.state === 'blocked' || chat.state === 'waiting')) {
          next.live = true
          next.state = chat.state
          next.presence = 'live'
          next.lastActivityAt = Math.max(next.lastActivityAt, chat.updatedAt)
        }
      }

      // Correlate resumable exited terminal session
      if (!next.live && chatRegistry) {
        const resumable = chatRegistry.getResumableSession(normKey)
        if (resumable && RESUMABLE_AGENTS.has(resumable.agent.toLowerCase())) {
          next.resumable = true
        }
      }

      // Correlate PR / Issue linked refs from worktree ps
      for (const wsId of ticket.workspaceIds) {
        const meta = lookupLinkedMeta(wsId, alignment)
        if (meta) {
          if (meta.pr && !next.linkedPR) next.linkedPR = meta.pr
          if (meta.issue && !next.linkedIssue) next.linkedIssue = meta.issue
        }
      }

      // Correlate orchestrationRunId
      const orchRunId = runByTicket.get(normKey)
      if (orchRunId && !next.orchestrationRunId) {
        next.orchestrationRunId = orchRunId
      }

      return next
    })

    // Also include live Chats that belong strictly to the snapshot's workspace scope
    if (chatRegistry && scopeIds.size > 0) {
      const existingKeys = new Set(tickets.map((t) => t.ticketKey.trim().replace(/^#/, '').toLowerCase()))
      for (const chat of chatRegistry.listLiveChats(null)) {
        if (!chat.ticketKey) continue
        const chatWsId = alignWorkspaceId(chat.workspaceId, undefined, alignment)
        if (!chatWsId || !scopeIds.has(chatWsId)) continue
        const norm = chat.ticketKey.trim().replace(/^#/, '').toLowerCase()
        if (!norm || existingKeys.has(norm)) continue
        existingKeys.add(norm)
        const isLive = chat.state === 'working' || chat.state === 'blocked' || chat.state === 'waiting'
        const meta = lookupLinkedMeta(chatWsId, alignment)
        tickets.push({
          ticketKey: chat.ticketKey,
          state: chat.state,
          presence: isLive ? 'live' : 'exited',
          live: isLive,
          lastActivityAt: chat.updatedAt,
          title: chat.title,
          workspaceIds: [chatWsId],
          terminalIds: [],
          sessionLabels: [chat.title],
          sources: ['chat'],
          correlated: true,
          sessionKind: 'chat',
          chatRef: chat.chatRef,
          chatTitle: chat.title,
          ...(meta?.pr ? { linkedPR: meta.pr } : {}),
          ...(meta?.issue ? { linkedIssue: meta.issue } : {}),
          ...(runByTicket.get(norm) ? { orchestrationRunId: runByTicket.get(norm) } : {}),
        })
      }
    }

    // Recompute counts accurately after enrichment
    const counts = {
      blocked: 0,
      waiting: 0,
      working: 0,
      done: 0,
      stale: 0,
      activeSessions: 0,
      idleTerminals: raw.idleTerminals.length,
    }
    for (const t of tickets) {
      if (t.state === 'blocked') counts.blocked += 1
      else if (t.state === 'waiting') counts.waiting += 1
      else if (t.state === 'working') counts.working += 1
      else if (t.state === 'done') counts.done += 1
      else counts.stale += 1
      if (t.live) counts.activeSessions += 1
    }

    return { ...raw, tickets, counts }
  }

  async function syncCliSources(): Promise<void> {
    if (disposed || deps.cliPollEnabled !== true) return
    const ts = now()
    if (cliSyncInFlight) return cliSyncInFlight
    if (ts - lastCliSyncAt < CLI_SYNC_MIN_INTERVAL_MS) return

    cliSyncInFlight = (async (): Promise<void> => {
      try {
        lastCliSyncAt = now()
        const alignment = buildWorkspaceAlignment()
        const [liveAgentsRes, wtPsRes] = await Promise.all([
          getSharedLiveLocalAgents({ forceRefresh: false }, deps.cliDeps).catch(() => null),
          listWorktreePs({ limit: 50 }, deps.cliDeps).catch(() => ({ ok: false as const, worktrees: [] as WorktreePsEntry[] })),
        ])
        if (disposed) return

        // Update ChatRegistry from shared <=2s single-flight local agent list
        const seenNow = new Set<string>()
        const agents: readonly LiveLocalAgentEntry[] = liveAgentsRes?.ok ? liveAgentsRes.agents : []
        for (const a of agents) {
          const alignedWsId = alignWorkspaceId(a.worktreeId, undefined, alignment)
          if (a.kind === 'chat' && chatRegistry) {
            const cleanSid = stripOrcaSessionPrefix(a.orcaSessionId)
            if (!cleanSid) continue
            const ticketFromTitle = extractTicketKeyFromChatTitle(a.title)
            const wsObj = workspaceSync.getWorkspaces().find((w) => w.id === alignedWsId)
            const ticketFromWt = wsObj ? extractTicketKeyFromWorktree(wsObj.name, wsObj.branch) : ''
            const reg = chatRegistry.registerChat({
              orcaSessionId: cleanSid,
              title: a.title,
              agent: a.agent,
              state: a.state === 'blocked' || a.state === 'waiting' || a.state === 'working' ? a.state : 'done',
              workspaceId: alignedWsId,
              workspaceName: a.workspace,
              paneKey: a.paneKey,
              ...(ticketFromTitle || ticketFromWt ? { ticketKey: ticketFromTitle || ticketFromWt } : {}),
              updatedAt: a.updatedAt,
            })
            seenNow.add(reg.chatRef)
            seenAgentListChatRefs.add(reg.chatRef)
          } else if (a.kind === 'terminal' && a.orcaSessionId && a.agent) {
            knownAgentByTerminal.set(a.orcaSessionId, a.agent)
          }
        }
        // Mark previously-live chats that disappeared from agent list as `done`
        if (chatRegistry && liveAgentsRes?.ok) {
          for (const ref of [...seenAgentListChatRefs]) {
            if (!seenNow.has(ref)) {
              const rec = chatRegistry.resolveChatByRef(ref)
              if (rec && rec.state !== 'done') {
                rec.state = 'done'
                rec.updatedAt = now()
              }
              seenAgentListChatRefs.delete(ref)
            }
          }
        }

        // Update linked PR/Issue metadata from `worktree ps`
        if (wtPsRes.ok) {
          for (const wt of wtPsRes.worktrees) {
            const alignedId = alignWorkspaceId(wt.worktreeId, wt.path, alignment)
            const pr = parseLinkedRef(wt.linkedPR, 'pr')
            const issue = parseLinkedRef(wt.linkedIssue, 'issue')
            const ticketKey = extractTicketKeyFromWorktree(wt.displayName, wt.branch) || undefined
            const entry = { pr, issue, ...(ticketKey ? { ticketKey } : {}) }
            if (alignedId) linkedByWorkspace.set(alignedId, entry)
            if (wt.path) {
              const canon = canonicalizeWorkspacePath(wt.path)
              if (canon) linkedByCanonicalPath.set(canon, entry)
            }
          }
        }
      } finally {
        cliSyncInFlight = null
      }
    })()

    return cliSyncInFlight
  }

  async function pushSnapshotNow(): Promise<void> {
    if (disposed) return
    try {
      const scope = scopeForCwd()
      const snap = await getSnapshot(scope.cwd)
      if (disposed) return
      reconcileDwellEpisodes(snap)
      const orchestration = deps.getOrchestrationSnapshot?.() ?? null
      const payload: WorkRouteSnapshotData = {
        ...snap,
        scope: {
          cwd: scope.cwd,
          workspaceId: scope.focusedWorkspaceId ?? snap.workspaceId,
        },
        ...(orchestration ? { orchestration } : {}),
      }
      orca.panels.post('flowdeck.workroute.changed', payload)
      await refreshStatusBar()
    } catch {
      // advisory
    }
  }

  function schedulePush(delayMs: number): void {
    if (disposed) return
    const target = now() + Math.max(0, delayMs)
    if (pushTimer !== undefined && pushDueAt <= target) return
    if (pushTimer !== undefined) clearTimeout(pushTimer)
    pushDueAt = target
    pushTimer = setTimeout(() => {
      pushTimer = undefined
      pushDueAt = 0
      void pushSnapshotNow()
    }, Math.max(0, delayMs))
    pushTimer.unref?.()
  }

  function scheduleDrainHookQueue(): void {
    if (drainScheduled || disposed) return
    drainScheduled = true
    queueMicrotask(() => {
      drainScheduled = false
      if (disposed || hookQueue.length === 0) return
      const batch = hookQueue.splice(0, hookQueue.length)
      let boundCount = 0
      let hasWorkRouteItem = false
      for (const item of batch) {
        if (item.kind === 'hygiene') {
          if (item.record.terminalId && item.record.agent) {
            knownAgentByTerminal.set(item.record.terminalId, item.record.agent)
          }
          try {
            deps.onHygieneToolEvent?.(item.record)
          } catch {
            // observe-only hygiene hook must never fail
          }
          continue
        }
        hasWorkRouteItem = true
        if (item.terminalId && item.agent) {
          knownAgentByTerminal.set(item.terminalId, item.agent)
        }
        try {
          boundCount += engine.bindFromToolOutput({
            tool: item.tool,
            input: item.input,
            output: item.output,
            terminalId: item.terminalId,
            workspaceId: item.workspaceId,
            agent: item.agent,
            at: item.at,
          })
        } catch {
          // observe-only hook must never fail
        }
      }
      if (boundCount > 0) {
        void engine.flushBindings().catch(() => {})
      }
      if (hasWorkRouteItem) {
        schedulePush(hookDebounceMs)
      }
    })
  }

  async function reconcileAgents(workspaceIds?: readonly string[]): Promise<void> {
    if (disposed) return
    if (!orca.host.has('agents.list') || !hasCapability(orca, 'agent:read')) return
    const ids = workspaceIds && workspaceIds.length > 0
      ? workspaceIds
      : workspaceSync.getWorkspaces().map((w) => w.id)
    const ts = now()
    await Promise.all(
      ids.map(async (wsId) => {
        try {
          const res = await orca.host.call('agents.list', { workspaceId: wsId })
          if (disposed) return
          const agents = Array.isArray(res?.agents) ? res.agents : []
          engine.observeAgents(wsId, agents, ts)
          for (const a of agents) {
            if (!a) continue
            const termId = typeof a.terminalId === 'string' && a.terminalId.trim() ? a.terminalId.trim() : ''
            const agentId = typeof a.agent === 'string' && a.agent.trim() ? a.agent.trim() : ''
            const sid = typeof a.sessionId === 'string' && a.sessionId.trim() ? a.sessionId.trim() : ''
            if (termId && agentId) knownAgentByTerminal.set(termId, agentId)
            if (termId && sid && agentId) {
              terminalSessionInfo.set(termId, { sessionId: sid, agent: agentId, workspaceId: wsId, updatedAt: ts })
              const wsObj = workspaceSync.getWorkspaces().find((w) => w.id === wsId)
              const wtKey = wsObj ? extractTicketKeyFromWorktree(wsObj.name, wsObj.branch) : ''
              if (wtKey && chatRegistry) {
                chatRegistry.recordResumableSession({
                  ticketKey: wtKey,
                  sessionId: sid,
                  agent: agentId,
                  workspaceId: wsId,
                  updatedAt: ts,
                })
              }
            }
          }
        } catch {
          // fail-closed: observeAgents(wsId, null) marks live status unavailable for that workspace
          engine.observeAgents(wsId, null, ts)
        }
      }),
    )
  }

  async function syncAndReconcile(): Promise<void> {
    if (disposed) return
    await engine.syncWorkspaces(workspaceSync.getWorkspaces()).catch(() => {})
    await Promise.all([
      reconcileAgents(),
      syncCliSources(),
    ])
    const snap = await getSnapshot().catch(() => null)
    if (snap && !disposed) {
      reconcileDwellEpisodes(snap)
    }
  }

  async function reconcileScope(cwdOverride?: string | null): Promise<void> {
    if (disposed) return
    const { focusedWorkspaceId } = scopeForCwd(cwdOverride)
    await engine.syncWorkspaces(workspaceSync.getWorkspaces()).catch(() => {})
    await Promise.all([
      reconcileAgents(focusedWorkspaceId ? [focusedWorkspaceId] : undefined),
      syncCliSources(),
    ])
  }

  function handleWorkspaceRemoved(payload: PluginEvents['workspace.removed']): void {
    if (disposed) return
    const wsId = typeof (payload as { workspaceId?: unknown })?.workspaceId === 'string'
      ? (payload as { workspaceId: string }).workspaceId.trim()
      : ''
    if (wsId) {
      engine.removeWorkspace(wsId)
      linkedByWorkspace.delete(wsId)
      schedulePush(statusDebounceMs)
    }
  }

  function handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void {
    if (disposed) return
    const rec = payload as unknown as Record<string, unknown>
    const workspaceId = typeof rec.workspaceId === 'string' ? rec.workspaceId : null
    const terminalId = typeof rec.terminalId === 'string' ? rec.terminalId : null
    const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId : null
    const paneKey = typeof rec.paneKey === 'string' ? rec.paneKey : undefined
    const title = typeof rec.title === 'string' ? rec.title : null
    const mainAgent = rec.mainAgent && typeof rec.mainAgent === 'object'
      ? (rec.mainAgent as { state?: string; outcome?: string | null; stateStartedAt?: number | null })
      : null
    const state = typeof rec.state === 'string'
      ? rec.state
      : (typeof mainAgent?.state === 'string' ? mainAgent.state : 'done')
    const ts = now()

    if (terminalId && sessionId && workspaceId) {
      const agent = (typeof rec.agent === 'string' && rec.agent.trim()) || knownAgentByTerminal.get(terminalId) || ''
      if (agent) {
        terminalSessionInfo.set(terminalId, { sessionId, agent, workspaceId, updatedAt: ts })
      }
    }

    engine.agentEvent(
      {
        workspaceId,
        ...(paneKey ? { paneKey } : {}),
        terminalId,
        title,
        state,
        receivedAt: ts,
        sessionId,
        mainAgent,
      },
      ts,
    )
    schedulePush(statusDebounceMs)
  }

  function handleWorkRouteMutated(info: { cwd: string; tool: string; terminalId?: string; agent?: string }): void {
    if (disposed) return
    if (info.terminalId) {
      engine.touchDeck(info.terminalId, now())
      if (info.agent) knownAgentByTerminal.set(info.terminalId, info.agent)
    }
    schedulePush(statusDebounceMs)
  }

  /**
   * M7-PURE observe-only `agent.tool.after` Hook:
   * - Strictly synchronous `< 5 ms` (O(1) map lookup + array push + `queueMicrotask`).
   * - ZERO host API calls, ZERO disk I/O, ZERO panel posts, ZERO regexes, ZERO logging on the sync stack.
   * - Normalizes BOTH `flowdeck_*` and legacy `deck_*` write tool names.
   * - When Lean Coding Module is enabled in memory for the workspace, captures bounded primitives
   *   for `Bash` / `Edit` / `Write` (`command <= 256`, `filePath <= 512`, `outputTail <= 4096 B`)
   *   into the same `HOOK_QUEUE_MAX = 500` async queue.
   */
  function handleToolAfterHook(
    event: PluginHooks['agent.tool.after']['event'],
    next: (event?: PluginHooks['agent.tool.after']['event']) => HookContinue,
  ): HookContinue {
    if (!disposed && event && typeof event === 'object' && hookQueue.length < HOOK_QUEUE_MAX) {
      const rec = event as unknown as Record<string, unknown>
      const rawTool = rec.toolName ?? rec.tool
      const canonicalTool = resolveWorkRouteHookWriteTool(rawTool)
      if (canonicalTool !== null) {
        hookQueue.push({
          kind: 'workroute',
          tool: canonicalTool,
          input: rec.input ?? rec.args,
          output: rec.output ?? rec.result,
          terminalId: typeof rec.terminalId === 'string' ? rec.terminalId : null,
          workspaceId: typeof rec.workspaceId === 'string' ? rec.workspaceId : null,
          agent: typeof rec.agent === 'string' ? rec.agent : null,
          at: Date.now(),
        })
        scheduleDrainHookQueue()
      } else if (leanCodingWorkspaces.size > 0 || leanCodingPredicate !== null) {
        const hygieneTool = resolveHygieneHookTool(rawTool)
        if (hygieneTool !== null) {
          const workspaceId = typeof rec.workspaceId === 'string' ? rec.workspaceId : null
          if (isLeanCodingActiveInMemory(workspaceId)) {
            const terminalId = typeof rec.terminalId === 'string' ? rec.terminalId : null
            const agent = typeof rec.agent === 'string' ? rec.agent : null
            hookQueue.push({
              kind: 'hygiene',
              record: buildBoundedHygieneHookRecord(
                hygieneTool,
                rec,
                workspaceId,
                terminalId,
                agent,
                Date.now(),
              ),
            })
            scheduleDrainHookQueue()
          }
        }
      }
    }
    return next(event)
  }

  async function getSnapshot(cwdOverride?: string | null): Promise<WorkRouteSnapshotData> {
    const { cwd, focusedWorkspaceId } = scopeForCwd(cwdOverride)
    if (!cwd && !focusedWorkspaceId) {
      return {
        ...EMPTY_SNAPSHOT_BASE,
        at: now(),
        tickets: [],
        counts: { ...EMPTY_SNAPSHOT_BASE.counts },
        idleTerminals: [],
      }
    }
    const raw = await engine.snapshot({ cwd, focusedWorkspaceId })
    return enrichSnapshotWithCliSources(raw, { cwd, focusedWorkspaceId })
  }

  async function getTicketLiveBinding(workspaceId: string | null, ticketKey: string): Promise<TicketLiveBinding | null> {
    return engine.getTicketLiveBinding(workspaceId, ticketKey)
  }

  async function getActiveWorkingTicketsInWorkspace(workspaceId: string): Promise<string[]> {
    const alignment = buildWorkspaceAlignment()
    const targetWsId = alignWorkspaceId(workspaceId, undefined, alignment)
    const ws = workspaceSync.getWorkspaces().find((w) => w.id === workspaceId || w.id === targetWsId)
    const out: string[] = []
    const seen = new Set<string>()
    const push = (rawKey: string | undefined): void => {
      if (!rawKey) return
      const clean = rawKey.trim().replace(/^#/, '')
      if (!clean) return
      const norm = clean.toLowerCase()
      if (seen.has(norm)) return
      seen.add(norm)
      out.push(clean)
    }

    const snap = await getSnapshot(ws?.path ?? null).catch(() => null)
    if (snap) {
      for (const t of snap.tickets) {
        if (
          t.live
          && t.state === 'working'
          && (t.workspaceIds.length === 0 || t.workspaceIds.includes(workspaceId) || (targetWsId !== '' && t.workspaceIds.includes(targetWsId)))
        ) {
          push(t.ticketKey)
        }
      }
    }

    // Immediately reflect freshly launched Chat Sessions registered in `chatRegistry`
    // even before the first `flowdeck_issue_report` or `orca agent list` poll.
    if (chatRegistry) {
      for (const chat of chatRegistry.listLiveChats(null)) {
        if (chat.state !== 'working' || !chat.ticketKey) continue
        const chatWsId = alignWorkspaceId(chat.workspaceId, undefined, alignment)
        if (chatWsId && (chatWsId === workspaceId || (targetWsId !== '' && chatWsId === targetWsId))) {
          push(chat.ticketKey)
        }
      }
    }

    return out
  }

  function listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[] {
    return engine.listIdleAgentTerminals(workspaceId)
  }

  async function focusTerminalByReq(req: WorkRouteFocusRequest): Promise<WorkRouteFocusResult> {
    const terminalId = typeof req?.terminalId === 'string' ? req.terminalId.trim() : ''
    if (!terminalId) {
      return { ok: false, focused: false, terminalId: '', status: 'failed', message: 'terminalId is required' }
    }
    if (!orca.host.has('terminal.focus') || !hasCapability(orca, 'workspace:write')) {
      return { ok: false, focused: false, terminalId, status: 'unavailable', message: 'terminal.focus 不可用' }
    }
    try {
      const res = await orca.host.call('terminal.focus', { terminalId })
      const focused = res?.focused === true
      const snap = await getSnapshot().catch(() => undefined)
      return {
        ok: true,
        focused,
        terminalId,
        status: focused ? 'focused' : 'preempted',
        ...(snap ? { snapshot: snap } : {}),
      }
    } catch (err) {
      const code = hostErrorCode(err)
      if (code === 'action_failed') {
        engine.markTerminalExited(terminalId, now())
        schedulePush(0)
        const snap = await getSnapshot().catch(() => undefined)
        return {
          ok: false,
          focused: false,
          terminalId,
          status: 'exited',
          message: '终端已退出',
          ...(snap ? { snapshot: snap } : {}),
        }
      }
      return {
        ok: false,
        focused: false,
        terminalId,
        status: code === 'unavailable' ? 'unavailable' : 'failed',
        message: hostErrorMessage(err),
      }
    }
  }

  async function focusActiveTicket(): Promise<FocusActiveTicketResult> {
    const snap = await getSnapshot().catch(() => null)
    const orch = deps.getOrchestrationSnapshot?.() ?? null
    const target = pickMostUrgentRuntimeTarget(snap, orch, workspaceSync.getFocusedWorkspaceId())
    if (!target) {
      setEnvHint({ zh: '当前无活跃工单会话', en: 'No active ticket session' })
      return { focused: false, targetKind: 'none', reason: 'no_active_ticket' }
    }
    if (target.kind === 'gate') {
      deps.navigationIntent?.dispatch({
        view: 'workroute#gates',
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        showWorkHint: true,
      })
      return {
        focused: true,
        targetKind: 'gate',
        runId: target.runId,
        gateId: target.gateId,
        ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
      }
    }
    if (target.kind === 'terminal') {
      const res = await focusTerminalByReq({
        terminalId: target.terminalId,
        ticketKey: target.ticketKey,
        workspaceId: target.workspaceId,
      })
      return {
        focused: res.focused,
        targetKind: 'terminal',
        terminalId: target.terminalId,
        ticketKey: target.ticketKey,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        ...(res.message ? { reason: res.message } : {}),
      }
    }
    // Chat target -> open workspace if needed + navigate panel to workroute#active
    if (target.workspaceId && orca.host.has('workspace.open') && hasCapability(orca, 'workspace:write')) {
      await orca.host.call('workspace.open', { workspaceId: target.workspaceId }).catch(() => {})
    }
    deps.navigationIntent?.dispatch({
      view: 'workroute#active',
      ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
      showWorkHint: true,
    })
    return {
      focused: true,
      targetKind: 'chat',
      ...(target.ticketKey ? { ticketKey: target.ticketKey } : {}),
      ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
      ...(target.runId ? { runId: target.runId } : {}),
    }
  }

  async function reopenTicket(
    req: WorkRouteReopenRequest,
    opts?: { defaultAgent?: string; autoFocus?: boolean },
  ): Promise<WorkRouteReopenResult> {
    const ticketKey = typeof req?.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : ''
    if (!ticketKey) {
      return { ok: false, action: req.action, ticketKey: '', status: 'failed', message: 'ticketKey is required' }
    }
    const workspaces = workspaceSync.getWorkspaces()
    const ws = (req.workspaceId ? workspaces.find((w) => w.id === req.workspaceId) : undefined)
      ?? (req.cwd ? matchWorkspaceByCwd(workspaces, req.cwd) : undefined)
      ?? workspaces.find((w) => w.id === workspaceSync.getFocusedWorkspaceId())

    if (!ws) {
      return { ok: false, action: req.action, ticketKey, status: 'worktree-deleted', message: '目标工作区已不存在' }
    }

    if (req.action === 'openWorkspace') {
      if (!orca.host.has('workspace.open') || !hasCapability(orca, 'workspace:write')) {
        return { ok: false, action: req.action, ticketKey, workspaceId: ws.id, status: 'unavailable', message: 'workspace.open 不可用' }
      }
      try {
        await orca.host.call('workspace.open', { workspaceId: ws.id })
        const snap = await getSnapshot().catch(() => undefined)
        return { ok: true, action: req.action, ticketKey, workspaceId: ws.id, focused: true, status: 'opened', ...(snap ? { snapshot: snap } : {}) }
      } catch (err) {
        return { ok: false, action: req.action, ticketKey, workspaceId: ws.id, status: 'failed', message: hostErrorMessage(err) }
      }
    }

    if (!orca.host.has('agent.launch') || !hasCapability(orca, 'agent:launch')) {
      return { ok: false, action: req.action, ticketKey, workspaceId: ws.id, status: 'unavailable', message: 'agent.launch 不可用' }
    }
    const agent = (typeof req.agent === 'string' && req.agent.trim()) || opts?.defaultAgent || 'claude'
    const prompt = (typeof req.prompt === 'string' && req.prompt.trim()) || buildTicketReopenPrompt(ticketKey, req.title)
    try {
      const launched = await orca.host.call('agent.launch', { workspaceId: ws.id, agent, prompt })
      const terminalId = launched.terminalId
      if (terminalId) {
        knownAgentByTerminal.set(terminalId, agent)
        await engine.recordDispatch({
          cwd: ws.path,
          workspaceId: ws.id,
          terminalId,
          ticketKey,
          agent,
          title: req.title,
          action: 'dispatch',
          at: now(),
        }).catch(() => {})
      }
      let focused = false
      if (opts?.autoFocus !== false && terminalId && orca.host.has('terminal.focus')) {
        const focusRes = await orca.host.call('terminal.focus', { terminalId }).catch(() => ({ focused: false }))
        focused = focusRes?.focused === true
      }
      schedulePush(0)
      const snap = await getSnapshot().catch(() => undefined)
      return {
        ok: true,
        action: req.action,
        ticketKey,
        workspaceId: ws.id,
        terminalId,
        focused,
        status: 'launched',
        ...(snap ? { snapshot: snap } : {}),
      }
    } catch (err) {
      return { ok: false, action: req.action, ticketKey, workspaceId: ws.id, status: 'failed', message: hostErrorMessage(err) }
    }
  }

  async function resumeTicket(
    req: WorkRouteResumeRequest,
    opts?: { autoFocus?: boolean },
  ): Promise<WorkRouteResumeResult> {
    const ticketKey = typeof req?.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : ''
    if (!ticketKey) {
      return { ok: false, ticketKey: '', status: 'failed', message: 'ticketKey is required' }
    }
    if (!orca.host.has('agent.resume') || !hasCapability(orca, 'agent:launch')) {
      return { ok: false, ticketKey, status: 'unavailable', message: '当前宿主不支持 agent.resume' }
    }
    const resumable = chatRegistry?.getResumableSession(ticketKey) ?? null
    if (!resumable) {
      return { ok: false, ticketKey, status: 'unresumable', message: `工单 #${ticketKey} 无可恢复的历史终端会话` }
    }
    const resumeAgent = resumable.agent.toLowerCase()
    if (!isResumableAgent(resumeAgent)) {
      chatRegistry?.markSessionUnresumable(ticketKey, resumable.sessionId)
      return { ok: false, ticketKey, status: 'unresumable', message: `Agent ${resumable.agent} 不支持会话恢复` }
    }

    const wsId = req.workspaceId || resumable.workspaceId
    const existingLive = await engine.getTicketLiveBinding(wsId, ticketKey).catch(() => null)
    if (existingLive && (existingLive.state === 'working' || existingLive.state === 'waiting' || existingLive.state === 'blocked')) {
      return {
        ok: true,
        ticketKey,
        status: 'already_running',
        terminalId: existingLive.terminalId,
        workspaceId: existingLive.workspaceId ?? wsId,
        focused: false,
      }
    }

    try {
      const resumed = await orca.host.call('agent.resume', {
        workspaceId: wsId,
        agent: resumeAgent,
        sessionId: resumable.sessionId,
      })
      const terminalId = resumed.terminalId
      if (terminalId) {
        knownAgentByTerminal.set(terminalId, resumable.agent)
        engine.bind({
          ticketKey,
          terminalId,
          workspaceId: wsId,
          sessionKey: resumable.sessionId,
          agent: resumable.agent,
          source: 'session',
          at: now(),
        })
      }
      let focused = false
      if (opts?.autoFocus !== false && terminalId && orca.host.has('terminal.focus')) {
        const focusRes = await orca.host.call('terminal.focus', { terminalId }).catch(() => ({ focused: false }))
        focused = focusRes?.focused === true
      }
      schedulePush(0)
      const snap = await getSnapshot().catch(() => undefined)
      return {
        ok: true,
        ticketKey,
        status: 'resumed',
        terminalId,
        workspaceId: wsId,
        focused,
        ...(snap ? { snapshot: snap } : {}),
      }
    } catch (err) {
      chatRegistry?.markSessionUnresumable(ticketKey, resumable.sessionId)
      const code = hostErrorCode(err)
      return {
        ok: false,
        ticketKey,
        status: code === 'unavailable' ? 'unavailable' : 'unresumable',
        workspaceId: wsId,
        message: hostErrorMessage(err),
      }
    }
  }

  async function dismissTicket(ticketKey: string, cwd?: string): Promise<WorkRouteDismissResult> {
    const scope = scopeForCwd(cwd)
    const res = await engine.dismiss({
      cwd: scope.cwd,
      focusedWorkspaceId: scope.focusedWorkspaceId,
      ticketKey,
    })
    schedulePush(0)
    const snap = await getSnapshot(cwd).catch(() => undefined)
    return {
      ok: res.ok,
      ticketKey: res.ticketKey,
      dismissed: res.dismissed,
      ...(res.reason ? { message: res.reason } : {}),
      ...(snap ? { snapshot: snap } : {}),
    }
  }

  async function releaseTicket(ticketKey: string, cwd?: string): Promise<WorkRouteReleaseResult> {
    const scope = scopeForCwd(cwd)
    const res = await engine.releaseTicket({
      cwd: scope.cwd,
      focusedWorkspaceId: scope.focusedWorkspaceId,
      ticketKey,
    })
    schedulePush(0)
    const snap = await getSnapshot(cwd).catch(() => undefined)
    return {
      ok: res.ok,
      ticketKey: res.ticketKey,
      released: res.released,
      ...(res.blocked ? { blocked: res.blocked } : {}),
      ...(res.reason ? { message: res.reason } : {}),
      ...(snap ? { snapshot: snap } : {}),
    }
  }

  async function refreshDwellNotifications(): Promise<void> {
    if (disposed) return
    const enabled = deps.isNotificationsEnabled
      ? await Promise.resolve(deps.isNotificationsEnabled()).catch(() => false)
      : true
    if (!enabled) {
      clearDwellTimer()
      return
    }
    const snap = await getSnapshot().catch(() => null)
    if (snap && !disposed) {
      reconcileDwellEpisodes(snap)
    }
  }

  return {
    syncAndReconcile,
    reconcileAgents,
    reconcileScope,
    handleWorkspaceRemoved,
    handleAgentStatusChanged,
    handleWorkRouteMutated,
    handleToolAfterHook,
    setLeanCodingWorkspaces,
    setLeanCodingEnabledPredicate,
    getSnapshot,
    getTicketLiveBinding,
    getActiveWorkingTicketsInWorkspace,
    listIdleAgentTerminals,
    focusActiveTicket,
    focusTerminal: focusTerminalByReq,
    reopenTicket,
    resumeTicket,
    syncCliSources,
    notifyOrchestrationChanged(): void {
      schedulePush(0)
    },
    refreshDwellNotifications,
    hasActiveDwellTimer: () => dwellTimer !== undefined,
    dismissTicket,
    releaseTicket,
    dispose(): void {
      disposed = true
      clearDwellTimer()
      if (pushTimer !== undefined) {
        clearTimeout(pushTimer)
        pushTimer = undefined
      }
      hookQueue.length = 0
      leanCodingWorkspaces.clear()
      leanCodingPredicate = null
      dwellEpisodes.clear()
    },
  }
}
