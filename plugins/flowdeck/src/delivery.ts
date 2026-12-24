/**
 * plugins/flowdeck/src/delivery.ts — Path B single-ticket delivery & 4-hop failover state machine,
 * `Q2=A` active-workspace collision auto-escalation, T3c Chat continuation, and focus helpers.
 *
 * Spec §2.3, §4.2, §4.4 / ADR-0009:
 *   - 5-level dispatch config resolution (One-off > Workspace Preset > Smart Routing > Global > Machine).
 *   - `Q2=A`: When another ticket is `working` in the current workspace and isolation resolved to `current`:
 *       local Git repo -> auto-escalates to `new-child` Ticket Worktree (`ticket-<key>-<slug>` + `--reference <url>`)
 *       non-Git folder -> retains `current` with non-blocking warning (`escalatedWorktreeNotice`).
 *   - Path B Failover State Machine (when `smartRoutingEffective === true` and `!bypassAutoFailover`):
 *       1. Preflight skips `unavailable`, `cooled_agent`, `cooled_model`, `cap_full` (spillover).
 *       2. If all hops exhausted -> returns `confirm_required` (`all_hops_cooled` / `all_hops_full` / `no_target`),
 *          NEVER blind-dispatches!
 *       3. On pre-launch failure -> `classifyPathBPreLaunchFailure`:
 *            - `halt_uncertain` -> HARD HALT (`uncertain_halted`, `uncertain: true`, 0 retry, 0 cooldown write).
 *            - `abort_workspace` -> immediate abort (0 retry, 0 cooldown write).
 *            - `advance_next_hop` -> optional `auto_prelaunch` cooldown write -> advance to next eligible hop.
 *       4. On success at `hopIndex > 0` -> returns honest `FailoverDisclosure`, logs `failover_switched`,
 *          and fires 1 throttled `routing_failover_switched` desktop notification.
 *   - Confirm Dispatch (`bypassAutoFailover: true`): executes only the explicit hop without auto-failover.
 *   - Fail-closed on non-local hosts (`relayed-wsl` / `wsl` / `paired-server` / `ssh`) for Path B.
 *   - Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ChatRegistry } from './chat-registry.ts'
import { appendFlowDeckEvent } from './flowdeck-log.ts'
import type { NotificationController } from './notifications.ts'
import { checkCliTextGuard, classifyHostKind, type OrcaCliTransportDeps } from './orca-compat/cli-transport.ts'
import {
  launchAgent,
  renameChatTab,
  sendChatMessage,
  sendTerminalPrompt,
  stripOrcaSessionPrefix,
  type LaunchAgentResult,
  type SessionActionDeps,
} from './orca-compat/session-actions.ts'
import type {
  CandidateHopStatus,
  ChatSendRequest,
  ChatSendResult,
  ConcurrencyReport,
  ConfirmRequiredReason,
  DeliverFocusResult,
  DeliverMode,
  DeliverSendRequest,
  DeliverSendResult,
  DeliverTargetsData,
  DeliveryMode,
  EffortLevel,
  FailoverDisclosure,
  FlowDeckConfigV1,
  FocusOutcome,
  HopSkipReason,
  LaunchSurface,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  QuickDispatchAttempt,
  TicketLiveBinding,
  WorkRouteIdleTerminal,
  WorkspaceDispatchPresetPatch,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from './orca-types.ts'
import { atomicWriteText } from './routing/atomic-fs.ts'
import { buildLeanCodingDisciplineSection } from './routing/brief-builder.ts'
import { classifyDemandTrack } from './routing/classifier.ts'
import {
  createDefaultFlowDeckConfigV1,
  isLeanCodingLevel,
  resolveDispatchConfig,
  resolveEffectiveLeanCodingLevel,
  resolveEffectiveSmartRouting,
} from './routing/config-store.ts'
import type { CooldownSnapshotLike, CooldownStore } from './routing/cooldown-store.ts'
import { evaluateWorktreeCollision } from './routing/demand-planner.ts'
import { compileFallbackChain, type CompiledFallbackHop } from './routing/fallback-router.ts'
import { createTicketWorktree, inspectProjectWorktrees, isGitWorktreeWorkspace } from './worktree.ts'
import type { RemoteOrcaWorkspaceMeta } from './workspace-sync.ts'

export type DeliveryHost = Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] }

export const SEND_TEXT_SAFE_MAX_LENGTH = 2_048
export const PROMPT_HOST_CAP = 4_096
export const PROMPTS_SUBDIR = 'prompts'
export const PROMPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const FLOWDECK_WS_PREF_PREFIX = 'flowdeck:ws:'
export const LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX = 'matt-deck:dispatch:ws:'
export const T1_VERIFY_INTERVAL_MS = 2_000
export const T1_VERIFY_MAX_MS = 8_000

const NEWLINE_RE = /[\r\n]/
const PLACEHOLDER_BRACKET_RE = /【[^【】\n]*】/
const PLACEHOLDER_FILL_RE = /\[在此填写/
const TRAILING_COLON_RE = /[：:]\s*$/
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

export interface PromptClassification {
  singleLine: boolean
  length: number
  hasPlaceholder: boolean
  needsInput: boolean
  hasControlChars: boolean
  overHostCap: boolean
  safeForSendText: boolean
}

export function classifyPrompt(text: string): PromptClassification {
  const value = typeof text === 'string' ? text : ''
  const singleLine = !NEWLINE_RE.test(value)
  const length = value.length
  const hasPlaceholder = PLACEHOLDER_BRACKET_RE.test(value) || PLACEHOLDER_FILL_RE.test(value)
  const needsInput = hasPlaceholder || TRAILING_COLON_RE.test(value.trimEnd())
  const hasControlChars = CONTROL_CHAR_RE.test(value)
  const overHostCap = length > PROMPT_HOST_CAP
  const safeForSendText = singleLine && length <= SEND_TEXT_SAFE_MAX_LENGTH && !hasControlChars && !hasPlaceholder
  return {
    singleLine,
    length,
    hasPlaceholder,
    needsInput,
    hasControlChars,
    overHostCap,
    safeForSendText,
  }
}

function canonicalWorkspaceKeyForPref(raw: unknown, platform: string = process.platform): string {
  if (raw == null) return ''
  let s = String(raw).trim()
  if (!s) return ''
  const isWin = platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(s) || s.includes('\\')
  if (isWin) {
    s = s.replace(/\\/g, '/')
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    } else {
      s = s.replace(/\/+/g, '/')
    }
    s = s.toLowerCase()
    const keep = /^[a-z]:\/$/.test(s) || s === '/'
    if (!keep) {
      while (s.length > 1 && s.endsWith('/')) {
        if (s === '//') break
        s = s.slice(0, -1)
      }
    }
    return s
  }
  s = s.replace(/\/+/g, '/')
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  if (s.startsWith('//')) {
    s = '/' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  }
  return s
}

export function workspacePresetPrefKeyForPath(
  workspacePath: unknown,
  platform: string = process.platform,
): string {
  const key = canonicalWorkspaceKeyForPref(workspacePath, platform)
  if (!key) return ''
  const hash16 = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16)
  return `${FLOWDECK_WS_PREF_PREFIX}${hash16}`
}

export function legacyWorkspacePresetPrefKeyForPath(
  workspacePath: unknown,
  platform: string = process.platform,
): string {
  const key = canonicalWorkspaceKeyForPref(workspacePath, platform)
  if (!key) return ''
  const hash16 = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16)
  return `${LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX}${hash16}`
}

export function parseWorkspaceDispatchPreset(raw: unknown): WorkspaceDispatchPresetV1 | null {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const rec = obj as Record<string, unknown>
  const workspacePath = typeof rec.workspacePath === 'string' ? rec.workspacePath.trim() : ''
  if (!workspacePath) return null
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt >= 0
    ? Math.floor(rec.updatedAt)
    : 0
  const out: WorkspaceDispatchPresetV1 = { workspacePath, updatedAt }
  if (typeof rec.smartRouting === 'boolean') out.smartRouting = rec.smartRouting
  if (typeof rec.leanCoding === 'boolean') out.leanCoding = rec.leanCoding
  if (isLeanCodingLevel(rec.leanCodingLevel)) out.leanCodingLevel = rec.leanCodingLevel
  if (rec.deliveryMode === 'auto' || rec.deliveryMode === 'new-terminal' || rec.deliveryMode === 'ticket-worktree') {
    out.deliveryMode = rec.deliveryMode
    out.defaultMode = rec.deliveryMode
  } else if (rec.defaultMode === 'auto' || rec.defaultMode === 'new-terminal' || rec.defaultMode === 'ticket-worktree') {
    out.defaultMode = rec.defaultMode
    out.deliveryMode = rec.defaultMode
  }
  if (rec.workspaceIsolation === 'current' || rec.workspaceIsolation === 'new-child') {
    out.workspaceIsolation = rec.workspaceIsolation
  }
  if (typeof rec.agent === 'string' && rec.agent.trim() !== '') out.agent = rec.agent.trim()
  if (typeof rec.autoFocus === 'boolean') out.autoFocus = rec.autoFocus
  if (typeof rec.baseBranch === 'string' && rec.baseBranch.trim() !== '') out.baseBranch = rec.baseBranch.trim()
  if (rec.launchSurface === 'auto' || rec.launchSurface === 'chat' || rec.launchSurface === 'terminal') {
    out.launchSurface = rec.launchSurface
  }
  if (typeof rec.model === 'string' && rec.model.trim() !== '') out.model = rec.model.trim()
  if (
    rec.effort === 'low'
    || rec.effort === 'medium'
    || rec.effort === 'high'
    || rec.effort === 'xhigh'
    || rec.effort === 'max'
  ) {
    out.effort = rec.effort
  }
  return out
}

function isConcreteDeliveryMode(value: unknown): value is DeliveryMode {
  return value === 'auto' || value === 'new-terminal' || value === 'ticket-worktree'
}

function isConcreteLaunchSurface(value: unknown): value is LaunchSurface {
  return value === 'auto' || value === 'chat' || value === 'terminal'
}

function isConcreteWorkspaceIsolation(value: unknown): value is WorkspaceIsolation {
  return value === 'current' || value === 'new-child'
}

function isConcreteEffort(value: unknown): value is Exclude<EffortLevel, ''> {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function trimmedOrUndefined(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

export function hasManagedWorkspacePresetFields(
  preset: Partial<WorkspaceDispatchPresetV1> | null | undefined,
): boolean {
  if (!preset) return false
  return (
    preset.smartRouting !== undefined
    || preset.leanCoding !== undefined
    || preset.leanCodingLevel !== undefined
    || preset.deliveryMode !== undefined
    || preset.defaultMode !== undefined
    || preset.workspaceIsolation !== undefined
    || preset.agent !== undefined
    || preset.launchSurface !== undefined
    || preset.autoFocus !== undefined
    || preset.baseBranch !== undefined
    || preset.model !== undefined
    || preset.effort !== undefined
  )
}

export function serializeWorkspaceDispatchPreset(preset: WorkspaceDispatchPresetV1): string {
  const agent = trimmedOrUndefined(preset.agent)
  const baseBranch = trimmedOrUndefined(preset.baseBranch)
  const model = trimmedOrUndefined(preset.model)
  const mode = isConcreteDeliveryMode(preset.deliveryMode)
    ? preset.deliveryMode
    : (isConcreteDeliveryMode(preset.defaultMode) ? preset.defaultMode : undefined)
  const clean: WorkspaceDispatchPresetV1 = {
    workspacePath: preset.workspacePath.trim(),
    ...(typeof preset.smartRouting === 'boolean' ? { smartRouting: preset.smartRouting } : {}),
    ...(typeof preset.leanCoding === 'boolean' ? { leanCoding: preset.leanCoding } : {}),
    ...(isLeanCodingLevel(preset.leanCodingLevel) ? { leanCodingLevel: preset.leanCodingLevel } : {}),
    ...(mode ? { deliveryMode: mode } : {}),
    ...(isConcreteWorkspaceIsolation(preset.workspaceIsolation) ? { workspaceIsolation: preset.workspaceIsolation } : {}),
    ...(agent ? { agent } : {}),
    ...(isConcreteLaunchSurface(preset.launchSurface) ? { launchSurface: preset.launchSurface } : {}),
    ...(typeof preset.autoFocus === 'boolean' ? { autoFocus: preset.autoFocus } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(model ? { model } : {}),
    ...(isConcreteEffort(preset.effort) ? { effort: preset.effort } : {}),
    updatedAt: Number.isFinite(preset.updatedAt) && preset.updatedAt >= 0 ? Math.floor(preset.updatedAt) : Date.now(),
  }
  return JSON.stringify(clean)
}

export function mergeWorkspaceDispatchPreset(
  prev: WorkspaceDispatchPresetV1 | null | undefined,
  workspacePath: string,
  patch: WorkspaceDispatchPresetPatch | null | undefined,
  now: number = Date.now(),
): WorkspaceDispatchPresetV1 | null {
  const cleanPath = trimmedOrUndefined(workspacePath) ?? trimmedOrUndefined(prev?.workspacePath)
  if (!cleanPath) return null

  const p = (patch && typeof patch === 'object' ? patch : {}) as WorkspaceDispatchPresetPatch
  const next: WorkspaceDispatchPresetV1 = {
    workspacePath: cleanPath,
    updatedAt: Number.isFinite(now) && now >= 0 ? Math.floor(now) : Date.now(),
  }

  if (p.smartRouting === undefined) {
    if (typeof prev?.smartRouting === 'boolean') next.smartRouting = prev.smartRouting
  } else if (typeof p.smartRouting === 'boolean') {
    next.smartRouting = p.smartRouting
  }

  if (p.leanCoding === undefined) {
    if (typeof prev?.leanCoding === 'boolean') next.leanCoding = prev.leanCoding
  } else if (typeof p.leanCoding === 'boolean') {
    next.leanCoding = p.leanCoding
  }

  if (p.leanCodingLevel === undefined) {
    if (isLeanCodingLevel(prev?.leanCodingLevel)) next.leanCodingLevel = prev.leanCodingLevel
  } else if (p.leanCodingLevel !== null && p.leanCodingLevel !== '') {
    if (isLeanCodingLevel(p.leanCodingLevel)) next.leanCodingLevel = p.leanCodingLevel
    else if (isLeanCodingLevel(prev?.leanCodingLevel)) next.leanCodingLevel = prev.leanCodingLevel
  }

  const patchMode = p.deliveryMode !== undefined ? p.deliveryMode : p.defaultMode
  const prevMode = prev?.deliveryMode ?? prev?.defaultMode
  if (patchMode === undefined) {
    if (isConcreteDeliveryMode(prevMode)) {
      next.deliveryMode = prevMode
      next.defaultMode = prevMode
    }
  } else if (patchMode !== null && patchMode !== '') {
    if (isConcreteDeliveryMode(patchMode)) {
      next.deliveryMode = patchMode
      next.defaultMode = patchMode
    } else if (isConcreteDeliveryMode(prevMode)) {
      next.deliveryMode = prevMode
      next.defaultMode = prevMode
    }
  }

  if (p.workspaceIsolation === undefined) {
    if (isConcreteWorkspaceIsolation(prev?.workspaceIsolation)) next.workspaceIsolation = prev.workspaceIsolation
  } else if (p.workspaceIsolation !== null && p.workspaceIsolation !== '') {
    if (isConcreteWorkspaceIsolation(p.workspaceIsolation)) next.workspaceIsolation = p.workspaceIsolation
    else if (isConcreteWorkspaceIsolation(prev?.workspaceIsolation)) next.workspaceIsolation = prev.workspaceIsolation
  }

  if (p.agent === undefined) {
    const prevAgent = trimmedOrUndefined(prev?.agent)
    if (prevAgent) next.agent = prevAgent
  } else if (p.agent !== null) {
    const nextAgent = trimmedOrUndefined(p.agent)
    if (nextAgent) next.agent = nextAgent
  }

  if (p.launchSurface === undefined) {
    if (isConcreteLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  } else if (p.launchSurface !== null && p.launchSurface !== '') {
    if (isConcreteLaunchSurface(p.launchSurface)) next.launchSurface = p.launchSurface
    else if (isConcreteLaunchSurface(prev?.launchSurface)) next.launchSurface = prev.launchSurface
  }

  if (p.autoFocus === undefined) {
    if (typeof prev?.autoFocus === 'boolean') next.autoFocus = prev.autoFocus
  } else if (typeof p.autoFocus === 'boolean') {
    next.autoFocus = p.autoFocus
  }

  if (p.baseBranch === undefined) {
    const prevBranch = trimmedOrUndefined(prev?.baseBranch)
    if (prevBranch) next.baseBranch = prevBranch
  } else if (p.baseBranch !== null) {
    const nextBranch = trimmedOrUndefined(p.baseBranch)
    if (nextBranch) next.baseBranch = nextBranch
  }

  if (p.model === undefined) {
    const prevModel = trimmedOrUndefined(prev?.model)
    if (prevModel) next.model = prevModel
  } else if (p.model !== null) {
    const nextModel = trimmedOrUndefined(p.model)
    if (nextModel) next.model = nextModel
  }

  if (p.effort === undefined) {
    if (isConcreteEffort(prev?.effort)) next.effort = prev.effort
  } else if (p.effort !== null && p.effort !== '') {
    if (isConcreteEffort(p.effort)) next.effort = p.effort
    else if (isConcreteEffort(prev?.effort)) next.effort = prev.effort
  }

  return hasManagedWorkspacePresetFields(next) ? next : null
}

export function readWorkspaceDispatchPreset(
  prefs: Readonly<Record<string, string>> | null | undefined,
  workspacePath: string | null | undefined,
): WorkspaceDispatchPresetV1 | null {
  if (!prefs || !workspacePath) return null
  const primaryKey = workspacePresetPrefKeyForPath(workspacePath)
  if (primaryKey && Object.prototype.hasOwnProperty.call(prefs, primaryKey)) {
    const parsed = parseWorkspaceDispatchPreset(prefs[primaryKey])
    if (parsed) return parsed
  }
  const legacyKey = legacyWorkspacePresetPrefKeyForPath(workspacePath)
  if (legacyKey && Object.prototype.hasOwnProperty.call(prefs, legacyKey)) {
    return parseWorkspaceDispatchPreset(prefs[legacyKey])
  }
  return null
}

export interface OverflowPromptFile {
  readonly filePath: string
  readonly guidance: string
}

export async function writeOverflowPrompt(
  dataDir: string,
  text: string,
  now: number = Date.now(),
): Promise<OverflowPromptFile> {
  const dir = path.join(dataDir, PROMPTS_SUBDIR)
  const rand8 = crypto.randomBytes(4).toString('hex')
  const filePath = path.join(dir, `${Math.floor(now)}-${rand8}.md`)
  await atomicWriteText(filePath, text, { dirMode: 0o700, mode: 0o600 })
  const guidance = `请先完整阅读 ${filePath} 中的任务说明，并严格按其中要求执行。`
  return { filePath, guidance }
}

export async function cleanupOldPromptFiles(
  dataDir: string,
  now: number = Date.now(),
  maxAgeMs: number = PROMPT_MAX_AGE_MS,
): Promise<number> {
  const dir = path.join(dataDir, PROMPTS_SUBDIR)
  let entries: Array<{ name: string; isFile(): boolean }>
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  const cutoff = now - Math.max(0, maxAgeMs)
  let removed = 0
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const filePath = path.join(dir, entry.name)
    try {
      const stat = await fs.stat(filePath)
      if (stat.mtimeMs < cutoff) {
        await fs.unlink(filePath)
        removed += 1
      }
    } catch {
      // ignore concurrent unlink
    }
  }
  return removed
}

export interface DispatchLedgerRecordInput {
  cwd: string
  workspaceId: string
  terminalId?: string
  orcaSessionId?: string
  sessionKey?: string
  ticketKey?: string
  agent?: string
  title?: string
  transport: 'T1' | 'T2' | 'T3a' | 'T3b' | 'T3c'
  action?: 'dispatch' | 'worktree'
}

export interface DeliveryTracker {
  getLastTerminal(workspaceId: string): string | null
  recordTerminal(workspaceId: string, terminalId: string): void
  scheduleT1Verify(params: {
    orca: DeliveryHost
    workspaceId: string
    terminalId: string
    onUnconfirmed?: (info: { workspaceId: string; terminalId: string }) => void
    intervalMs?: number
    maxMs?: number
  }): void
  dispose(): void
}

export function createDeliveryTracker(): DeliveryTracker {
  const lastTerminalByWorkspace = new Map<string, string>()
  const timers = new Set<NodeJS.Timeout>()
  let disposed = false

  return {
    getLastTerminal(workspaceId: string): string | null {
      return lastTerminalByWorkspace.get(workspaceId) ?? null
    },
    recordTerminal(workspaceId: string, terminalId: string): void {
      if (workspaceId && terminalId) lastTerminalByWorkspace.set(workspaceId, terminalId)
    },
    scheduleT1Verify(params): void {
      if (disposed) return
      const { orca, workspaceId, terminalId, onUnconfirmed } = params
      if (
        !orca.host.has('agents.list')
        || (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('agent:read'))
      ) {
        return
      }
      const intervalMs = Math.max(10, params.intervalMs ?? T1_VERIFY_INTERVAL_MS)
      const maxMs = Math.max(intervalMs, params.maxMs ?? T1_VERIFY_MAX_MS)
      const startedAt = Date.now()
      let timer: NodeJS.Timeout | undefined

      const clear = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timers.delete(timer)
          timer = undefined
        }
      }

      const poll = async (): Promise<void> => {
        if (disposed) {
          clear()
          return
        }
        try {
          const res = await orca.host.call('agents.list', { workspaceId })
          if (disposed) return
          const agents = Array.isArray(res?.agents) ? res.agents : []
          const hit = agents.find((a) => a && a.terminalId === terminalId)
          if (hit && (hit.state === 'working' || hit.state === 'waiting')) {
            clear()
            return
          }
        } catch {
          // ignore transient error
        }
        if (disposed) return
        if (Date.now() - startedAt >= maxMs) {
          clear()
          onUnconfirmed?.({ workspaceId, terminalId })
          return
        }
        timer = setTimeout(() => {
          if (timer !== undefined) timers.delete(timer)
          void poll()
        }, intervalMs)
        timer.unref?.()
        timers.add(timer)
      }

      timer = setTimeout(() => {
        if (timer !== undefined) timers.delete(timer)
        void poll()
      }, intervalMs)
      timer.unref?.()
      timers.add(timer)
    },
    dispose(): void {
      disposed = true
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}

export interface DeliveryOptions {
  workspaces: LocalOrcaWorkspace[]
  remoteWorkspaces?: readonly RemoteOrcaWorkspaceMeta[]
  config?: FlowDeckConfigV1
  defaultAgent: string
  defaultMode: DeliverMode
  deliveryMode?: DeliveryMode
  defaultAutoEnter: boolean
  dispatchAutoFocus?: boolean
  launchSurface?: LaunchSurface
  defaultModel?: string
  defaultEffort?: EffortLevel
  workspaceIsolation?: WorkspaceIsolation
  notificationsEnabled?: boolean
  enableCliLaunch?: boolean
  chatRegistry?: ChatRegistry
  focusedWorkspaceId?: string | null
  dataDir?: string
  prefs?: Readonly<Record<string, string>>
  workspaceOverride?: WorkspaceDispatchPresetV1 | null
  getTicketLiveBinding?: (workspaceId: string | null, ticketKey: string) => Promise<TicketLiveBinding | null>
  listIdleAgentTerminals?: (workspaceId: string | null) => WorkRouteIdleTerminal[]
  /** Active `working` ticket keys in the target workspace for `Q2=A` collision escalation. */
  getActiveWorkingTicketsInWorkspace?: (workspaceId: string) => Promise<readonly string[]> | readonly string[]
  recordDispatch?: (input: DispatchLedgerRecordInput) => Promise<void>
  onTerminalExited?: (terminalId: string, workspaceId: string | null) => void
  tracker?: DeliveryTracker
  onT1Unconfirmed?: (info: { workspaceId: string; terminalId: string }) => void
  verifyT1?: boolean
  cliDeps?: SessionActionDeps & OrcaCliTransportDeps
  refreshWorkspaces?: () => Promise<readonly LocalOrcaWorkspace[] | void>
  /** Smart Routing dependencies for Path B failover state machine. */
  agentCatalog?: OrcaAgentCatalog | null
  getAgentCatalog?: () => Promise<OrcaAgentCatalog | null>
  concurrencyReport?: ConcurrencyReport | null
  getConcurrencyReport?: (config: FlowDeckConfigV1) => Promise<ConcurrencyReport | null>
  cooldownStore?: CooldownStore | null
  notifications?: NotificationController | null
  onCooldownMutated?: () => void | Promise<void>
  now?: () => number
}

export interface ResolveDeliveryTargetsOptions extends DeliveryOptions {
  cwd: string | null
}

export class DeliveryError extends Error {
  code: 'invalid_params'
  retryable: false

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryError'
    this.code = 'invalid_params'
    this.retryable = false
  }
}

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined
}

function describeError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code
  const message = err instanceof Error ? err.message : String(err)
  return code ? `${code}: ${message}` : message
}

function canCallFocus(orca: DeliveryHost): boolean {
  if (!orca.host.has('terminal.focus')) return false
  if (Array.isArray(orca.grantedCapabilities) && !orca.grantedCapabilities.includes('workspace:write')) return false
  return true
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target)
  } catch {
    return null
  }
}

async function findWorkspace(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  workspaces: readonly LocalOrcaWorkspace[],
): Promise<LocalOrcaWorkspace | null> {
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null
  if (id) {
    return workspaces.find((w) => w.id === id) ?? null
  }
  if (!cwd || cwd.trim() === '') return null
  const target = path.resolve(cwd)
  const exact = workspaces.find((workspace) => path.resolve(workspace.path) === target)
  if (exact) return exact
  const targetReal = await realpathOrNull(target)
  if (!targetReal) return null
  for (const workspace of workspaces) {
    if ((await realpathOrNull(path.resolve(workspace.path))) === targetReal) return workspace
  }
  return null
}

function findRemoteMatch(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  remoteWorkspaces: readonly RemoteOrcaWorkspaceMeta[] | undefined,
): RemoteOrcaWorkspaceMeta | null {
  if (!Array.isArray(remoteWorkspaces) || remoteWorkspaces.length === 0) return null
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null
  if (id) {
    const byId = remoteWorkspaces.find((w) => w.id === id)
    if (byId) return byId
  }
  if (!cwd || cwd.trim() === '') return null
  const clean = cwd.trim()
  const resolved = path.resolve(clean)
  return remoteWorkspaces.find((w) => w.path === clean || (w.path && path.resolve(w.path) === resolved)) ?? null
}

export async function focusTerminal(
  orca: DeliveryHost,
  rawTerminalId: unknown,
  opts?: { workspaceId?: string | null; onTerminalExited?: (terminalId: string, workspaceId: string | null) => void },
): Promise<DeliverFocusResult> {
  const terminalId = typeof rawTerminalId === 'string' ? rawTerminalId.trim() : ''
  if (!terminalId) throw new DeliveryError('terminalId must be a non-empty string')
  if (!canCallFocus(orca)) {
    return { ok: true, focused: false, outcome: 'unavailable', terminalId }
  }
  try {
    const res = await orca.host.call('terminal.focus', { terminalId })
    if (res?.focused === true) {
      return { ok: true, focused: true, outcome: 'focused', terminalId }
    }
    return { ok: true, focused: false, outcome: 'preempted', terminalId, detail: '焦点被其他操作接管' }
  } catch (err) {
    const code = hostErrorCode(err)
    if (code === 'unavailable') {
      return { ok: true, focused: false, outcome: 'unavailable', terminalId }
    }
    if (code === 'action_failed') {
      opts?.onTerminalExited?.(terminalId, opts.workspaceId ?? null)
      return {
        ok: false,
        focused: false,
        outcome: 'terminal_exited',
        terminalId,
        detail: '终端已退出，请重新派发',
      }
    }
    return { ok: false, focused: false, outcome: 'failed', terminalId, detail: describeError(err) }
  }
}

export async function resolveDeliveryTargets(
  orca: DeliveryHost,
  opts: ResolveDeliveryTargetsOptions,
): Promise<DeliverTargetsData> {
  const cwd = typeof opts.cwd === 'string' && opts.cwd.trim() !== '' ? path.resolve(opts.cwd) : null
  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : []
  const workspace = await findWorkspace(cwd, null, workspaces)
  const remoteMatch = !workspace ? findRemoteMatch(cwd, null, opts.remoteWorkspaces) : null
  const workspaceId = workspace?.id ?? null
  const hostKind = remoteMatch
    ? remoteMatch.hostKind
    : classifyHostKind(workspace?.hostId ?? 'local')

  const modes: DeliverMode[] = []
  if (workspaceId !== null && orca.host.has('agent.launch')) modes.push('launch')
  if (workspaceId !== null && orca.host.has('terminal.sendText')) modes.push('type')

  const terminals: Array<{ id: string; title: string }> = []
  if (workspaceId !== null && orca.host.has('terminal.list')) {
    try {
      const res = await orca.host.call('terminal.list', { workspaceId })
      for (const row of Array.isArray(res?.terminals) ? res.terminals : []) {
        if (row && typeof row.id === 'string' && row.id.trim() !== '') {
          terminals.push({
            id: row.id.trim(),
            title: typeof row.title === 'string' && row.title.trim() !== '' ? row.title.trim() : row.id.trim(),
          })
        }
      }
    } catch {
      // ignore
    }
  }

  const config = opts.config ?? createDefaultFlowDeckConfigV1()
  const workspacePreset = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchPreset(opts.prefs, workspace?.path ?? cwd)
  const smartRoutingEff = resolveEffectiveSmartRouting(config, workspacePreset)
  const resolved = resolveDispatchConfig({
    config,
    workspacePreset,
    agentCatalog: opts.agentCatalog,
  })
  const wtSummary = inspectProjectWorktrees(workspaces, workspace)

  return {
    cwd: workspace?.path ?? cwd,
    workspaceId,
    hostKind,
    modes,
    defaultMode: opts.defaultMode,
    deliveryMode: workspacePreset?.deliveryMode ?? opts.deliveryMode ?? resolved.deliveryMode,
    defaultAgent: resolved.agent || opts.defaultAgent || 'claude',
    defaultAutoEnter: opts.defaultAutoEnter,
    launchSurface: workspacePreset?.launchSurface ?? opts.launchSurface ?? resolved.launchSurface,
    defaultModel: resolved.model || opts.defaultModel || '',
    defaultEffort: (resolved.effort || opts.defaultEffort || '') as EffortLevel,
    workspaceIsolation: resolved.workspaceIsolation,
    smartRoutingEffective: smartRoutingEff.enabled,
    notificationsEnabled: opts.notificationsEnabled !== false,
    autoFocus: workspacePreset?.autoFocus ?? opts.dispatchAutoFocus !== false,
    workspaceOverride: workspacePreset ?? null,
    idleTerminals: workspaceId && opts.listIdleAgentTerminals ? opts.listIdleAgentTerminals(workspaceId) : [],
    liveChats: opts.chatRegistry ? opts.chatRegistry.listLiveChats(workspaceId) : [],
    isGitProject: wtSummary.isGitProject,
    projectId: wtSummary.projectId,
    concurrentWorktrees: wtSummary.concurrentWorktrees,
    worktreesByTicket: wtSummary.worktreesByTicket,
    existingWorktreeNames: wtSummary.existingNames,
    terminals,
  }
}

function evaluateHopPreflight(params: {
  hop: CompiledFallbackHop
  agentCatalog: OrcaAgentCatalog | null
  cooldownSnapshot: CooldownSnapshotLike | null
  concurrencyReport: ConcurrencyReport | null
  config: FlowDeckConfigV1
  forceBypassConcurrency: boolean
  now: number
}): CandidateHopStatus {
  const { hop, agentCatalog, cooldownSnapshot, concurrencyReport, config, forceBypassConcurrency, now } = params
  const agentId = hop.agent
  const model = hop.effectiveCliModel || (hop.model !== 'auto' ? hop.model : '')

  const catalogAgent = agentCatalog?.agents?.find((a) => a.id === agentId)
  const available = catalogAgent ? catalogAgent.available : true

  const policy = config.routing.agentPolicies[agentId]
  const cap = policy && typeof policy.maxConcurrent === 'number' && policy.maxConcurrent > 0
    ? policy.maxConcurrent
    : null
  const stats = concurrencyReport?.byAgent?.[agentId]
  const used = stats?.active ?? 0

  let status: CandidateHopStatus['status'] = 'eligible'
  let cooldownRemainingMs: number | null = null
  let cooldownKey: string | null = null
  let cooldownExpiresAt: number | null = null

  if (!available) {
    status = 'unavailable'
  } else if (cooldownSnapshot && Array.isArray(cooldownSnapshot.entries)) {
    const agentKey = `agent:${agentId}`
    const modelKey = model ? `model:${agentId}:${model}` : ''
    const agentCool = cooldownSnapshot.entries.find(
      (e) => e.key === agentKey && (e.expiresAt === null || e.expiresAt > now),
    )
    const modelCool = modelKey
      ? cooldownSnapshot.entries.find(
          (e) => e.key === modelKey && (e.expiresAt === null || e.expiresAt > now),
        )
      : undefined
    if (agentCool) {
      status = 'cooled_agent'
      cooldownKey = agentCool.key
      cooldownExpiresAt = agentCool.expiresAt
      cooldownRemainingMs = agentCool.expiresAt === null ? null : Math.max(0, agentCool.expiresAt - now)
    } else if (modelCool) {
      status = 'cooled_model'
      cooldownKey = modelCool.key
      cooldownExpiresAt = modelCool.expiresAt
      cooldownRemainingMs = modelCool.expiresAt === null ? null : Math.max(0, modelCool.expiresAt - now)
    }
  }

  if (status === 'eligible' && !forceBypassConcurrency && cap !== null && used >= cap) {
    status = 'cap_full'
  }

  return {
    hopIndex: hop.hopIndex,
    sourceLayer: hop.sourceLayer,
    agent: hop.agent,
    model: hop.model,
    effort: hop.effort,
    effectiveCliModel: hop.effectiveCliModel,
    effectiveCliEffort: hop.effectiveCliEffort,
    surface: hop.recommendedSurface,
    status,
    cap,
    usedAtCheck: used,
    cooldownRemainingMs,
    cooldownKey,
    cooldownExpiresAt,
    availabilityWarning: catalogAgent && !catalogAgent.available ? catalogAgent.unavailableReason : null,
    fidelityAdjustments: hop.fidelityAdjustments,
  }
}

function buildFailoverDisclosure(params: {
  stage: 'preflight' | 'prelaunch'
  primary: CompiledFallbackHop
  selected: CompiledFallbackHop
  skippedHops: HopSkipReason[]
  cooldownKey?: string | null
}): FailoverDisclosure {
  const firstSkip = params.skippedHops[0]
  const reasonCode: FailoverDisclosure['reasonCode'] =
    firstSkip?.reason ?? (params.stage === 'prelaunch' ? 'prelaunch_refused' : 'unavailable')
  return {
    switched: true,
    stage: params.stage,
    from: {
      agent: params.primary.agent,
      model: params.primary.model,
      effort: params.primary.effort,
    },
    to: {
      agent: params.selected.agent,
      model: params.selected.model,
      effort: params.selected.effort,
      hopIndex: params.selected.hopIndex,
      surface: params.selected.recommendedSurface ?? 'chat',
    },
    reasonCode,
    reasonSummary: firstSkip?.detail || `主跳 ${params.primary.agent} 不可用，已切至 ${params.selected.agent}`,
    skippedHops: params.skippedHops,
    cooldownKey: params.cooldownKey ?? null,
  }
}

/**
 * T3c Chat continuation via `orca-compat/session-actions.ts` (`sendChatMessage`).
 * Resolves opaque `chatRef` or `ticketKey` through Worker-private `ChatRegistry` so raw
 * `orcaSessionId` never crosses into panel or logs.
 */
export async function executeChatSend(
  req: ChatSendRequest,
  opts: {
    readonly chatRegistry?: ChatRegistry
    readonly workspaces?: readonly LocalOrcaWorkspace[]
    readonly dataDir?: string
    readonly cliDeps?: OrcaCliTransportDeps
  },
): Promise<ChatSendResult> {
  const text = typeof req?.text === 'string' ? req.text : ''
  if (!text.trim()) {
    return { ok: false, status: 'relay_failed', message: '发送内容不能为空' }
  }
  const registry = opts.chatRegistry
  if (!registry) {
    return { ok: false, status: 'not_found', message: 'Chat 注册表不可用' }
  }
  let record = req.chatRef ? registry.resolveChatByRef(req.chatRef) : null
  if (!record && req.ticketKey) {
    const ws = req.cwd && opts.workspaces
      ? opts.workspaces.find((w) => path.resolve(w.path) === path.resolve(req.cwd!))
      : undefined
    record = registry.resolveChatByTicket(req.ticketKey, ws?.id ?? null)
  }
  if (!record) {
    return { ok: false, status: 'not_found', message: '未找到目标 Chat 会话' }
  }
  const ws = opts.workspaces?.find((w) => w.id === record!.workspaceId)
  if (ws && classifyHostKind(ws.hostId) !== 'local') {
    return {
      ok: false,
      status: 'remote_host',
      chatRef: record.chatRef,
      chatTitle: record.title,
      message: `远端宿主（${String(ws.hostId)}）不支持本地 Chat 续写`,
    }
  }

  const res = await sendChatMessage(
    {
      orcaSessionId: record.orcaSessionId,
      text,
      now: req.now === true,
      hostId: ws?.hostId ?? 'local',
      promptSpillDir: opts.dataDir ? path.join(opts.dataDir, PROMPTS_SUBDIR) : null,
    },
    opts.cliDeps,
  )
  if (!res.ok) {
    return {
      ok: false,
      status: res.reason === 'remote_host' ? 'remote_host' : 'relay_failed',
      chatRef: record.chatRef,
      chatTitle: record.title,
      message: res.message,
    }
  }
  return {
    ok: true,
    status: 'sent',
    chatRef: record.chatRef,
    chatTitle: record.title,
    ...(res.requestId ? { requestId: res.requestId } : {}),
    ...(res.promptFile ? { promptFile: res.promptFile } : {}),
  }
}

/**
 * Unified Path B Delivery & 4-Hop Failover State Machine (`flowdeck.deliver.send`).
 */
export async function executeDelivery(
  orca: DeliveryHost,
  req: DeliverSendRequest,
  opts: DeliveryOptions,
): Promise<DeliverSendResult> {
  const now = opts.now ?? Date.now
  const rawText = typeof req?.text === 'string' ? req.text : ''
  if (!rawText.trim() && req?.emptySession !== true) {
    throw new DeliveryError('text must be a non-empty string unless emptySession is true')
  }

  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : []
  const workspace = await findWorkspace(req.cwd, req.workspaceId, workspaces)
  const remoteMatch = !workspace ? findRemoteMatch(req.cwd, req.workspaceId, opts.remoteWorkspaces) : null
  if (remoteMatch) {
    return {
      ok: false,
      status: 'failed',
      mode: req.mode ?? 'launch',
      detail: `非本机工作区（${remoteMatch.hostKind}: ${remoteMatch.hostId}）不支持 Path B 自动派发`,
    }
  }
  if (!workspace) {
    return {
      ok: false,
      status: 'failed',
      mode: req.mode ?? 'launch',
      detail: '未找到匹配的本地 Orca 工作区',
    }
  }
  const hostKind = classifyHostKind(workspace.hostId)
  if (hostKind !== 'local') {
    return {
      ok: false,
      status: 'failed',
      mode: req.mode ?? 'launch',
      detail: `宿主类型 ${hostKind} 不支持 Path B 自动派发（Fail-Closed）`,
    }
  }

  const config = opts.config ?? createDefaultFlowDeckConfigV1()
  const workspacePreset = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchPreset(opts.prefs, workspace.path)
  const { enabled: smartRoutingEffective } = resolveEffectiveSmartRouting(config, workspacePreset)
  const { level: effectiveLeanLevel } = resolveEffectiveLeanCodingLevel({
    config,
    workspacePreset,
    oneOffLevel: req.leanCodingLevel,
  })
  const leanDisciplineSection =
    req.emptySession !== true && effectiveLeanLevel !== 'off'
      ? buildLeanCodingDisciplineSection(req.roleKey ?? '', effectiveLeanLevel, { writeTools: true })
      : ''
  const dispatchPromptText =
    leanDisciplineSection && !/^## Lean Coding \((?:lite|full|ultra)\)/m.test(rawText)
      ? `${rawText.trimEnd()}\n\n${leanDisciplineSection}`
      : rawText

  // T3c direct Chat continuation when chatRef is explicitly supplied
  if (typeof req.chatRef === 'string' && req.chatRef.trim() !== '') {
    const chatRes = await executeChatSend(
      {
        chatRef: req.chatRef.trim(),
        ticketKey: req.ticketKey,
        cwd: workspace.path,
        text: rawText,
        now: req.now,
      },
      {
        chatRegistry: opts.chatRegistry,
        workspaces,
        dataDir: opts.dataDir,
        cliDeps: opts.cliDeps,
      },
    )
    return {
      ok: chatRes.ok,
      status: chatRes.ok ? 'sent' : 'relay_failed',
      mode: 'type',
      transport: 'T3c',
      workspaceId: workspace.id,
      launchKind: 'chat',
      ...(chatRes.chatRef ? { chatRef: chatRes.chatRef } : {}),
      ...(chatRes.chatTitle ? { chatTitle: chatRes.chatTitle } : {}),
      ...(chatRes.promptFile ? { promptFile: chatRes.promptFile } : {}),
      ...(chatRes.message ? { detail: chatRes.message } : {}),
      ...(!chatRes.ok ? { relayFailed: true, errorCode: 'relay_failed' as const } : {}),
    }
  }

  const promptClass = classifyPrompt(rawText)
  if (promptClass.needsInput && req.confirmBypass !== true && req.strategy !== 'confirm') {
    return {
      ok: false,
      status: 'confirm_required',
      mode: req.mode ?? 'launch',
      workspaceId: workspace.id,
      confirmRequired: true,
      confirmReason: 'needs_input',
      detail: '提示词包含待填写占位符，请确认并补充后再发送',
    }
  }

  // Direct terminal typing mode (`mode === 'type'` with explicit `terminalId`)
  if (req.mode === 'type' && typeof req.terminalId === 'string' && req.terminalId.trim() !== '') {
    const terminalId = req.terminalId.trim()
    const autoEnter = typeof req.enter === 'boolean' ? req.enter : opts.defaultAutoEnter
    if (promptClass.safeForSendText && orca.host.has('terminal.sendText') && workspace.id === opts.focusedWorkspaceId) {
      try {
        await orca.host.call('terminal.sendText', { terminalId, text: rawText, enter: autoEnter })
        const focused = req.autoFocus !== false
          ? await focusTerminal(orca, terminalId, { workspaceId: workspace.id, onTerminalExited: opts.onTerminalExited })
          : null
        return {
          ok: true,
          status: 'typed',
          mode: 'type',
          transport: 'T3a',
          terminalId,
          workspaceId: workspace.id,
          focused: focused?.focused ?? false,
          ...(focused ? { focusOutcome: focused.outcome } : {}),
        }
      } catch (err) {
        return { ok: false, status: 'failed', mode: 'type', transport: 'T3a', terminalId, detail: describeError(err) }
      }
    }
    // Multiline or non-focused terminal -> T3b CLI relay
    const relayRes = await sendTerminalPrompt(
      {
        terminalId,
        text: rawText,
        enter: autoEnter,
        hostId: workspace.hostId,
        promptSpillDir: opts.dataDir ? path.join(opts.dataDir, PROMPTS_SUBDIR) : null,
      },
      opts.cliDeps,
    )
    if (!relayRes.ok) {
      return {
        ok: false,
        status: 'relay_failed',
        mode: 'type',
        transport: 'T3b',
        terminalId,
        workspaceId: workspace.id,
        relayFailed: true,
        errorCode: 'relay_failed',
        detail: relayRes.message,
      }
    }
    return {
      ok: true,
      status: 'typed',
      mode: 'type',
      transport: 'T3b',
      terminalId,
      workspaceId: workspace.id,
      ...(relayRes.promptFile ? { promptFile: relayRes.promptFile } : {}),
    }
  }

  // Check if ticket already has a live working/blocked session in this workspace (skip when creating worktree copy or forcing new)
  const cleanTicketKey = typeof req.ticketKey === 'string' ? req.ticketKey.trim().replace(/^#/, '') : ''
  if (
    cleanTicketKey
    && req.forceNewTerminal !== true
    && req.createCopy !== true
    && req.strategy !== 'ticket-worktree'
    && req.strategy !== 'new-terminal'
    && opts.getTicketLiveBinding
  ) {
    const live = await opts.getTicketLiveBinding(workspace.id, cleanTicketKey).catch(() => null)
    if (live && live.terminalId && (live.state === 'working' || live.state === 'blocked')) {
      const focusRes = await focusTerminal(orca, live.terminalId, {
        workspaceId: live.workspaceId ?? workspace.id,
        onTerminalExited: opts.onTerminalExited,
      })
      if (focusRes.outcome !== 'terminal_exited') {
        return {
          ok: true,
          status: 'jumped_busy',
          mode: 'launch',
          terminalId: live.terminalId,
          workspaceId: live.workspaceId ?? workspace.id,
          focused: focusRes.focused,
          focusOutcome: focusRes.outcome,
          jumpedBusy: true,
          busyTicketKey: cleanTicketKey,
          busyState: live.state,
        }
      }
    }
  }

  // Infer track before resolving dispatch config so track workspaceIsolation applies on Path B
  const inferredTrack = req.track ?? classifyDemandTrack({
    title: req.title ?? cleanTicketKey,
    body: rawText,
  }).track
  const trackIsolationRaw = smartRoutingEffective
    ? config.routing.tracks[inferredTrack]?.workspaceIsolation
    : undefined
  const trackWorkspaceIsolation: WorkspaceIsolation | undefined =
    trackIsolationRaw === 'current' || trackIsolationRaw === 'new-child'
      ? trackIsolationRaw
      : undefined

  // 5-level dispatch config resolution
  const resolvedDispatch = resolveDispatchConfig({
    config,
    workspacePreset,
    oneOff: {
      agent: req.agent,
      model: req.model,
      effort: req.effort,
      launchSurface: req.surface,
      workspaceIsolation:
        req.strategy === 'ticket-worktree'
          ? 'new-child'
          : req.workspaceIsolation,
    },
    smartRoutingSelection: trackWorkspaceIsolation
      ? { workspaceIsolation: trackWorkspaceIsolation }
      : undefined,
    agentCatalog: opts.agentCatalog,
  })

  // Determine isolation & apply Q2=A active-workspace collision auto-escalation
  let workspaceIsolation: WorkspaceIsolation =
    req.strategy === 'ticket-worktree'
      ? 'new-child'
      : resolvedDispatch.workspaceIsolation
  let escalatedWorktreeNotice: string | null = null
  const isGitRepo = isGitWorktreeWorkspace(workspace)

  if (cleanTicketKey && workspaceIsolation === 'current' && opts.getActiveWorkingTicketsInWorkspace) {
    const activeKeys = await Promise.resolve(opts.getActiveWorkingTicketsInWorkspace(workspace.id)).catch(() => [])
    const collision = evaluateWorktreeCollision({
      ticketKey: cleanTicketKey,
      activeTicketKeysInWorkspace: activeKeys,
      workspaceIsolation,
      hostKind,
      isGitRepo,
    })
    workspaceIsolation = collision.workspaceIsolation
    escalatedWorktreeNotice = collision.notice ?? collision.nonGitWarning ?? null
  }

  const useWorktree = workspaceIsolation === 'new-child' && Boolean(cleanTicketKey) && isGitRepo
  const autoFocus = typeof req.autoFocus === 'boolean'
    ? req.autoFocus
    : workspacePreset?.autoFocus ?? opts.dispatchAutoFocus !== false

  const bypassAutoFailover = req.bypassAutoFailover === true || req.confirmBypass === true || req.strategy === 'confirm'

  // Optional cooldown clear before launch (Confirm Dispatch explicit user action)
  if (req.clearCooldownBeforeLaunch === true && opts.cooldownStore && resolvedDispatch.agent) {
    await opts.cooldownStore.clearCooldown({
      agent: resolvedDispatch.agent,
      model: resolvedDispatch.model || null,
    }).catch(() => {})
    await Promise.resolve(opts.onCooldownMutated?.()).catch(() => {})
  }

  // Compile candidate hops
  const agentCatalog = opts.agentCatalog ?? (opts.getAgentCatalog ? await opts.getAgentCatalog().catch(() => null) : null)
  const cooldownSnapshot = smartRoutingEffective && opts.cooldownStore
    ? await opts.cooldownStore.getSnapshot().catch(() => null)
    : null
  const concurrencyReport = smartRoutingEffective
    ? (opts.concurrencyReport ?? (opts.getConcurrencyReport ? await opts.getConcurrencyReport(config).catch(() => null) : null))
    : null

  const compiledChain = smartRoutingEffective
    ? compileFallbackChain({
        track: inferredTrack,
        roleKey: req.roleKey,
        agentOverride: req.agent,
        modelOverride: req.model,
        effortOverride: req.effort,
        workspaceIsolationOverride: workspaceIsolation,
        executionPath: 'quick-dispatch',
        createsWorktree: useWorktree,
        taskId: cleanTicketKey || 'quick-dispatch',
        config,
        workspacePreset,
        isMultiTicketOrchestration: false,
        agentCatalog,
      })
    : null

  const fallbackAgent = resolvedDispatch.agent || opts.defaultAgent || 'claude'
  const fallbackModel = resolvedDispatch.model || 'auto'
  const fallbackEffort = resolvedDispatch.effort || 'auto'
  const hops: CompiledFallbackHop[] = compiledChain && compiledChain.hops.length > 0
    ? (bypassAutoFailover ? [compiledChain.hops[0]!] : compiledChain.hops)
    : [{
        hopIndex: 0,
        sourceLayer: 'primary',
        requested: {
          agent: fallbackAgent,
          model: fallbackModel,
          effort: fallbackEffort,
        },
        agent: fallbackAgent,
        model: fallbackModel,
        effort: fallbackEffort,
        effectiveCliModel: resolvedDispatch.model || null,
        effectiveCliEffort: resolvedDispatch.effort || null,
        recommendedSurface: resolvedDispatch.launchSurface === 'terminal' ? 'terminal' : 'chat',
        effortSurface: null,
        effortAdjusted: false,
        available: true,
        eligibility: 'eligible',
        createsWorktree: useWorktree,
        availabilityWarning: null,
        worktreeReuseHint: null,
        fidelityAdjustments: [],
      }]

  const currentNow = now()
  const candidatesStatus: CandidateHopStatus[] = []
  const preflightSkips: HopSkipReason[] = []
  const eligibleHops: CompiledFallbackHop[] = []

  if (smartRoutingEffective && !bypassAutoFailover) {
    for (const hop of hops) {
      const st = evaluateHopPreflight({
        hop,
        agentCatalog,
        cooldownSnapshot,
        concurrencyReport,
        config,
        forceBypassConcurrency: req.forceBypassConcurrency === true,
        now: currentNow,
      })
      candidatesStatus.push(st)
      if (st.status === 'eligible') {
        eligibleHops.push(hop)
      } else {
        const overflowPolicy = config.routing.agentPolicies[hop.agent]?.overflowPolicy ?? config.routing.concurrency.overflowPolicy
        // If cap_full and overflowPolicy is 'serial', stop spilling over and require confirmation
        if (st.status === 'cap_full' && overflowPolicy === 'serial' && hop.hopIndex === 0) {
          preflightSkips.push({
            hopIndex: hop.hopIndex,
            agent: hop.agent,
            model: hop.model,
            effort: hop.effort,
            reason: 'cap_full',
            detail: `${hop.agent} 并发已达上限（${st.usedAtCheck}/${st.cap}，serial 策略）`,
          })
          break
        }
        preflightSkips.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          reason: st.status,
          detail:
            st.status === 'cooled_agent' || st.status === 'cooled_model'
              ? `${hop.agent}${hop.model !== 'auto' ? `/${hop.model}` : ''} 冷却中`
              : st.status === 'cap_full'
                ? `${hop.agent} 并发满载（${st.usedAtCheck}/${st.cap}）`
                : `${hop.agent} 不可用`,
          ...(st.cooldownRemainingMs !== null ? { cooldownRemainingMs: st.cooldownRemainingMs } : {}),
        })
      }
    }

    if (eligibleHops.length === 0) {
      const allCooled = candidatesStatus.length > 0 && candidatesStatus.every((c) => c.status === 'cooled_agent' || c.status === 'cooled_model')
      const anyCapFull = candidatesStatus.some((c) => c.status === 'cap_full')
      const confirmReason: ConfirmRequiredReason = allCooled
        ? 'all_hops_cooled'
        : anyCapFull
          ? 'all_hops_full'
          : 'no_target'
      return {
        ok: false,
        status: 'confirm_required',
        mode: 'launch',
        workspaceId: workspace.id,
        confirmRequired: true,
        confirmReason,
        candidatesStatus,
        ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
        detail: allCooled
          ? '所有候选路由均在冷却中，请手动确认强发或解除冷却'
          : anyCapFull
            ? '所有候选路由并发已满载，请手动确认是否忽略并发上限强发'
            : '当前无可用候选 Agent，请检查本机安装状态',
      }
    }
  } else {
    eligibleHops.push(hops[0]!)
  }

  // Execute eligible hops in sequence with Path B pre-launch failover state machine
  const attemptedHops: QuickDispatchAttempt[] = []
  const allSkips: HopSkipReason[] = [...preflightSkips]
  const primaryHop = hops[0]!
  let lastErrorMessage = '派发失败'

  for (const hop of eligibleHops) {
    const hopSurface: LaunchSurface =
      req.surface === 'chat' || req.surface === 'terminal'
        ? req.surface
        : (hop.recommendedSurface === 'chat' || hop.recommendedSurface === 'terminal'
            ? hop.recommendedSurface
            : (workspacePreset?.launchSurface ?? opts.launchSurface ?? 'auto'))
    const hopModel = hop.effectiveCliModel || (hop.model && hop.model !== 'auto' ? hop.model : undefined)
    const hopEffort = hop.effectiveCliEffort || (hop.effort && hop.effort !== 'auto' ? hop.effort : undefined)

    // Branch A: Ticket Worktree T2 (explicit or Q2=A auto-escalated)
    if (useWorktree) {
      let lastCliCreateRes: Awaited<ReturnType<typeof import('./orca-compat/session-actions.ts').createWorktree>> | null = null
      const wtRes = await createTicketWorktree(
        orca,
        {
          cwd: workspace.path,
          workspaceId: workspace.id,
          ticketKey: cleanTicketKey,
          title: req.title,
          prompt: dispatchPromptText,
          agent: hop.agent,
          baseBranch: req.baseBranch,
          createCopy: req.createCopy,
          setup: req.setup,
          autoFocus,
          surface: hopSurface,
          model: hopModel,
          effort: hopEffort as EffortLevel | undefined,
          issueUrl: req.issueUrl,
        },
        {
          ...opts,
          onCliCreateResult: (r) => {
            lastCliCreateRes = r
          },
        },
      )

      if (wtRes.ok) {
        attemptedHops.push({ hopIndex: hop.hopIndex, agent: hop.agent, model: hop.model, ok: true, code: null, errorClass: null })
        const switched = hop.hopIndex > 0
        const disclosure = switched
          ? buildFailoverDisclosure({
              stage: allSkips.some((s) => s.reason === 'prelaunch_refused') ? 'prelaunch' : 'preflight',
              primary: primaryHop,
              selected: hop,
              skippedHops: allSkips,
              cooldownKey: candidatesStatus[0]?.cooldownKey ?? null,
            })
          : null
        if (opts.dataDir) {
          void appendFlowDeckEvent(opts.dataDir, {
            event: 'quick_dispatch',
            ticketKey: cleanTicketKey || undefined,
            agent: hop.agent,
            model: hop.model,
            hopIndex: hop.hopIndex,
            isolation: 'new-child',
          }).catch(() => {})
          if (disclosure) {
            void appendFlowDeckEvent(opts.dataDir, {
              event: 'failover_switched',
              ticketKey: cleanTicketKey || undefined,
              fromAgent: disclosure.from.agent,
              toAgent: disclosure.to.agent,
              hopIndex: disclosure.to.hopIndex,
              reasonCode: disclosure.reasonCode,
            }).catch(() => {})
          }
        }
        if (disclosure && opts.notifications) {
          await opts.notifications.notifyFailoverSwitched({
            disclosure,
            key: cleanTicketKey || workspace.id,
            scopeLabel: cleanTicketKey ? `工单 #${cleanTicketKey}` : workspace.name,
          }).catch(() => {})
        }
        return {
          ok: true,
          status: wtRes.jumpedExisting ? 'jumped_worktree' : 'sent',
          mode: 'launch',
          transport: 'T2',
          workspaceId: wtRes.workspaceId,
          terminalId: wtRes.terminalId,
          focused: wtRes.focused,
          focusOutcome: wtRes.focusOutcome,
          jumpedWorktree: wtRes.jumpedExisting,
          worktreeName: wtRes.name,
          worktreeBranch: wtRes.branch,
          concurrentWorktrees: wtRes.concurrentWorktrees,
          concurrencyLevel: wtRes.concurrencyLevel,
          concurrencyWarning: wtRes.concurrencyWarning,
          promptFile: wtRes.promptFile,
          launchKind: wtRes.launchKind,
          chatRef: wtRes.chatRef,
          chatTitle: wtRes.chatTitle,
          failoverDisclosure: disclosure,
          ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
          candidatesStatus,
          attemptedHops,
        }
      }

      if (wtRes.setupDecisionNeeded) {
        return {
          ok: false,
          status: 'setup_decision_needed',
          mode: 'launch',
          transport: 'T2',
          setupDecisionNeeded: true,
          worktreeName: wtRes.name,
          worktreeBranch: wtRes.branch,
          detail: wtRes.message,
          candidatesStatus,
          attemptedHops,
        }
      }
      if (wtRes.orphanWorkspaceId) {
        return {
          ok: false,
          status: 'orphan_worktree',
          mode: 'launch',
          transport: 'T2',
          orphanWorkspaceId: wtRes.orphanWorkspaceId,
          workspaceId: wtRes.orphanWorkspaceId,
          worktreeName: wtRes.name,
          detail: wtRes.message,
          candidatesStatus,
          attemptedHops,
        }
      }

      const cliFail = lastCliCreateRes as Extract<Awaited<ReturnType<typeof import('./orca-compat/session-actions.ts').createWorktree>>, { ok: false }> | null
      attemptedHops.push({
        hopIndex: hop.hopIndex,
        agent: hop.agent,
        model: hop.model,
        ok: false,
        code: cliFail?.errorCode ?? null,
        errorClass: cliFail?.classification.errorClass ?? null,
      })
      lastErrorMessage = wtRes.message ?? '创建 Ticket Worktree 失败'
      if (opts.dataDir) {
        void appendFlowDeckEvent(opts.dataDir, {
          event: 'quick_dispatch_failed',
          ticketKey: cleanTicketKey || undefined,
          agent: hop.agent,
          hopIndex: hop.hopIndex,
          errorCode: cliFail?.errorCode ?? 'worktree_failed',
        }).catch(() => {})
      }

      if (cliFail?.classification.uncertain || cliFail?.pathBDecision.action === 'halt_uncertain') {
        return {
          ok: false,
          status: 'uncertain_halted',
          mode: 'launch',
          transport: 'T2',
          uncertain: true,
          detail: `启动结果不确定（已硬停禁止自动重试）：${cliFail.message}`,
          candidatesStatus,
          attemptedHops,
          ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
        }
      }
      if (!bypassAutoFailover && cliFail?.pathBDecision.shouldAdvance) {
        if (cliFail.pathBDecision.writeCooldown && cliFail.pathBDecision.cooldownFailureKind && opts.cooldownStore) {
          await opts.cooldownStore.setCooldown({
            agent: hop.agent,
            model: hopModel ?? null,
            failureKind: cliFail.pathBDecision.cooldownFailureKind,
            detailText: cliFail.message,
            source: 'auto_prelaunch',
          }).catch(() => {})
          await Promise.resolve(opts.onCooldownMutated?.()).catch(() => {})
        }
        allSkips.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          reason: 'prelaunch_refused',
          detail: cliFail.message,
        })
        continue
      }
      return {
        ok: false,
        status: 'failed',
        mode: 'launch',
        transport: 'T2',
        detail: lastErrorMessage,
        candidatesStatus,
        attemptedHops,
        ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
      }
    }

    // Branch B: Current-workspace launch (CLI `launchAgent` or Host API `agent.launch`)
    let promptToSend = dispatchPromptText
    let promptFile: string | undefined
    if (promptToSend.length > PROMPT_HOST_CAP && opts.dataDir) {
      const overflow = await writeOverflowPrompt(opts.dataDir, promptToSend, currentNow)
      promptFile = overflow.filePath
      promptToSend = overflow.guidance
    }

    const useCliLaunch = opts.enableCliLaunch === true || hopSurface === 'chat'
    if (useCliLaunch) {
      let cliPrompt = promptToSend
      const guard = checkCliTextGuard(cliPrompt, { platform: opts.cliDeps?.platform ?? process.platform })
      if (!guard.ok && opts.dataDir) {
        const overflow = await writeOverflowPrompt(opts.dataDir, cliPrompt, currentNow)
        promptFile = overflow.filePath
        cliPrompt = overflow.guidance
      }

      const launchRes: LaunchAgentResult = await launchAgent(
        {
          agent: hop.agent,
          worktreeSelector: `path:${workspace.path}`,
          workspacePath: workspace.path,
          prompt: cliPrompt,
          surface: hopSurface,
          effortSurface: hop.effortSurface,
          model: hopModel,
          effort: hopEffort,
          focus: autoFocus,
          hostId: workspace.hostId,
          workspaceKind: workspace.kind,
          promptSpillDir: opts.dataDir ? path.join(opts.dataDir, PROMPTS_SUBDIR) : null,
        },
        opts.cliDeps,
      )

      if (launchRes.ok) {
        const launch = launchRes.launch
        attemptedHops.push({ hopIndex: hop.hopIndex, agent: hop.agent, model: hop.model, ok: true, code: null, errorClass: null })

        let chatRef: string | undefined
        let chatTitle: string | undefined
        let orcaSessionId: string | undefined
        if (launch.kind === 'chat' && launch.orcaSessionId) {
          const cleanSid = stripOrcaSessionPrefix(launch.orcaSessionId)
          if (cleanSid) orcaSessionId = cleanSid
          const desiredTitle = req.title
            ? (cleanTicketKey ? `#${cleanTicketKey} ${req.title}` : req.title).slice(0, 48)
            : (cleanTicketKey ? `#${cleanTicketKey}` : 'FlowDeck Chat')
          const renamed = await renameChatTab(
            { orcaSessionId: cleanSid, title: desiredTitle, hostId: workspace.hostId },
            opts.cliDeps,
          ).catch(() => ({ ok: false as const }))
          chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle
          const reg = opts.chatRegistry?.registerChat({
            orcaSessionId: cleanSid,
            title: chatTitle,
            agent: hop.agent,
            state: 'working',
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            ...(cleanTicketKey ? { ticketKey: cleanTicketKey } : {}),
            updatedAt: now(),
          })
          chatRef = reg?.chatRef
        }

        const terminalId = launch.kind === 'terminal' ? launch.terminalId : undefined
        if (terminalId) {
          opts.tracker?.recordTerminal(workspace.id, terminalId)
        }
        if (opts.recordDispatch && (terminalId || orcaSessionId)) {
          await opts.recordDispatch({
            cwd: workspace.path,
            workspaceId: workspace.id,
            ...(terminalId ? { terminalId } : {}),
            ...(orcaSessionId ? { orcaSessionId, sessionKey: `orca-session:${orcaSessionId}` } : {}),
            ...(cleanTicketKey ? { ticketKey: cleanTicketKey } : {}),
            agent: hop.agent,
            ...(req.title ? { title: req.title } : {}),
            transport: 'T1',
            action: 'dispatch',
          }).catch(() => {})
        }

        const switched = hop.hopIndex > 0
        const disclosure = switched
          ? buildFailoverDisclosure({
              stage: allSkips.some((s) => s.reason === 'prelaunch_refused') ? 'prelaunch' : 'preflight',
              primary: primaryHop,
              selected: hop,
              skippedHops: allSkips,
              cooldownKey: candidatesStatus[0]?.cooldownKey ?? null,
            })
          : null

        if (opts.dataDir) {
          void appendFlowDeckEvent(opts.dataDir, {
            event: 'quick_dispatch',
            ticketKey: cleanTicketKey || undefined,
            agent: hop.agent,
            model: hop.model,
            hopIndex: hop.hopIndex,
            isolation: 'current',
          }).catch(() => {})
          if (disclosure) {
            void appendFlowDeckEvent(opts.dataDir, {
              event: 'failover_switched',
              ticketKey: cleanTicketKey || undefined,
              fromAgent: disclosure.from.agent,
              toAgent: disclosure.to.agent,
              hopIndex: disclosure.to.hopIndex,
              reasonCode: disclosure.reasonCode,
            }).catch(() => {})
          }
        }
        if (disclosure && opts.notifications) {
          await opts.notifications.notifyFailoverSwitched({
            disclosure,
            key: cleanTicketKey || workspace.id,
            scopeLabel: cleanTicketKey ? `工单 #${cleanTicketKey}` : workspace.name,
          }).catch(() => {})
        }

        return {
          ok: true,
          status: 'sent',
          mode: 'launch',
          transport: 'T1',
          workspaceId: workspace.id,
          ...(terminalId ? { terminalId } : {}),
          focused: autoFocus,
          focusOutcome: autoFocus ? 'focused' : undefined,
          launchKind: launch.kind,
          ...(chatRef ? { chatRef } : {}),
          ...(chatTitle ? { chatTitle } : {}),
          ...(promptFile || launch.promptFile ? { promptFile: promptFile ?? launch.promptFile } : {}),
          failoverDisclosure: disclosure,
          ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
          candidatesStatus,
          attemptedHops,
        }
      }

      // CLI launch failed -> classify with Path B decision tree
      attemptedHops.push({
        hopIndex: hop.hopIndex,
        agent: hop.agent,
        model: hop.model,
        ok: false,
        code: launchRes.errorCode ?? null,
        errorClass: launchRes.classification.errorClass,
      })
      lastErrorMessage = launchRes.message
      if (opts.dataDir) {
        void appendFlowDeckEvent(opts.dataDir, {
          event: 'quick_dispatch_failed',
          ticketKey: cleanTicketKey || undefined,
          agent: hop.agent,
          hopIndex: hop.hopIndex,
          errorCode: launchRes.errorCode ?? launchRes.reason,
          errorClass: launchRes.classification.errorClass,
        }).catch(() => {})
      }

      if (launchRes.classification.uncertain || launchRes.pathBDecision.action === 'halt_uncertain') {
        return {
          ok: false,
          status: 'uncertain_halted',
          mode: 'launch',
          transport: 'T1',
          workspaceId: workspace.id,
          uncertain: true,
          detail: `启动结果不确定（已硬停禁止自动重试与写入冷却）：${launchRes.message}`,
          candidatesStatus,
          attemptedHops,
          ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
        }
      }

      if (!bypassAutoFailover && launchRes.pathBDecision.shouldAdvance) {
        if (launchRes.pathBDecision.writeCooldown && launchRes.pathBDecision.cooldownFailureKind && opts.cooldownStore) {
          await opts.cooldownStore.setCooldown({
            agent: hop.agent,
            model: hopModel ?? null,
            failureKind: launchRes.pathBDecision.cooldownFailureKind,
            detailText: launchRes.message,
            source: 'auto_prelaunch',
          }).catch(() => {})
          await Promise.resolve(opts.onCooldownMutated?.()).catch(() => {})
        }
        allSkips.push({
          hopIndex: hop.hopIndex,
          agent: hop.agent,
          model: hop.model,
          effort: hop.effort,
          reason: 'prelaunch_refused',
          detail: launchRes.message,
        })
        continue
      }

      // If CLI binary wasn't found and we can fall back to Host API `agent.launch`, do so for terminal mode
      if (launchRes.reason !== 'cli_not_found' || hopSurface === 'chat') {
        return {
          ok: false,
          status: 'failed',
          mode: 'launch',
          transport: 'T1',
          workspaceId: workspace.id,
          detail: launchRes.message,
          candidatesStatus,
          attemptedHops,
          ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
        }
      }
    }

    // Host API `agent.launch` fallback (terminal)
    if (!orca.host.has('agent.launch')) {
      return {
        ok: false,
        status: 'failed',
        mode: 'launch',
        workspaceId: workspace.id,
        detail: '当前宿主不支持 agent.launch',
        candidatesStatus,
        attemptedHops,
      }
    }
    try {
      const launched = await orca.host.call('agent.launch', {
        workspaceId: workspace.id,
        agent: hop.agent,
        ...(req.emptySession ? {} : { prompt: promptToSend }),
      })
      const terminalId = launched.terminalId
      attemptedHops.push({ hopIndex: hop.hopIndex, agent: hop.agent, model: hop.model, ok: true, code: null, errorClass: null })
      let focused = false
      let focusOutcome: FocusOutcome | undefined
      if (autoFocus && terminalId) {
        const focusRes = await focusTerminal(orca, terminalId, {
          workspaceId: workspace.id,
          onTerminalExited: opts.onTerminalExited,
        })
        focused = focusRes.focused
        focusOutcome = focusRes.outcome
      }
      if (terminalId) {
        opts.tracker?.recordTerminal(workspace.id, terminalId)
        if (opts.verifyT1 !== false) {
          opts.tracker?.scheduleT1Verify({
            orca,
            workspaceId: workspace.id,
            terminalId,
            onUnconfirmed: opts.onT1Unconfirmed,
          })
        }
        if (opts.recordDispatch) {
          await opts.recordDispatch({
            cwd: workspace.path,
            workspaceId: workspace.id,
            terminalId,
            ...(cleanTicketKey ? { ticketKey: cleanTicketKey } : {}),
            agent: hop.agent,
            ...(req.title ? { title: req.title } : {}),
            transport: 'T1',
            action: 'dispatch',
          }).catch(() => {})
        }
      }

      const disclosure = hop.hopIndex > 0
        ? buildFailoverDisclosure({
            stage: allSkips.some((s) => s.reason === 'prelaunch_refused') ? 'prelaunch' : 'preflight',
            primary: primaryHop,
            selected: hop,
            skippedHops: allSkips,
            cooldownKey: candidatesStatus[0]?.cooldownKey ?? null,
          })
        : null
      if (disclosure && opts.notifications) {
        await opts.notifications.notifyFailoverSwitched({
          disclosure,
          key: cleanTicketKey || workspace.id,
          scopeLabel: cleanTicketKey ? `工单 #${cleanTicketKey}` : workspace.name,
        }).catch(() => {})
      }

      return {
        ok: true,
        status: 'sent',
        mode: 'launch',
        transport: 'T1',
        terminalId,
        workspaceId: workspace.id,
        focused,
        ...(focusOutcome ? { focusOutcome } : {}),
        ...(promptFile ? { promptFile } : {}),
        launchKind: 'terminal',
        failoverDisclosure: disclosure,
        ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
        candidatesStatus,
        attemptedHops,
      }
    } catch (err) {
      lastErrorMessage = describeError(err)
      attemptedHops.push({ hopIndex: hop.hopIndex, agent: hop.agent, model: hop.model, ok: false, code: hostErrorCode(err) ?? null, errorClass: 'pre-launch' })
      if (bypassAutoFailover) {
        return {
          ok: false,
          status: 'failed',
          mode: 'launch',
          transport: 'T1',
          workspaceId: workspace.id,
          detail: lastErrorMessage,
          candidatesStatus,
          attemptedHops,
        }
      }
      allSkips.push({
        hopIndex: hop.hopIndex,
        agent: hop.agent,
        model: hop.model,
        effort: hop.effort,
        reason: 'prelaunch_refused',
        detail: lastErrorMessage,
      })
    }
  }

  return {
    ok: false,
    status: 'failed',
    mode: 'launch',
    workspaceId: workspace.id,
    detail: lastErrorMessage,
    candidatesStatus,
    attemptedHops,
    ...(escalatedWorktreeNotice ? { escalatedWorktreeNotice } : {}),
  }
}
