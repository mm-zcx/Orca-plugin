/**
 * WorkRoute 引擎（规格 v0.2 §6.1）：把四个来源融合成一个进程内运行时，供状态栏、MCP 工具
 * `deck_work_route` 与面板 `deck.workroute.snapshot` 共用。
 *
 * 四个来源：
 *   (a) MCP 写账本（JSONL v4，`work-route-ledger.ts`）—— 票与会话归属的最高权威（持久化）；
 *   (b) 宿主智能体运行态（`agent.status.changed` 事件 + `agents.list` 对账）—— 会话活性最高权威；
 *   (c) `agent.tool.after` 观测到的写工具完成信号 —— 只在内存里绑定终端与票；
 *   (d) Ticket Worktree 的确定性命名关联 —— 免 MCP 写入的预关联。
 *
 * 融合规则本身是纯函数（`work-route-fusion.ts`）；这里只负责持有状态、读写账本、把宿主行映射进来，
 * 以及对外给出同一份快照。任何会话标识（`sessionKey`、宿主 `sessionId`）绝不进快照、回执与日志。
 *
 * 时钟、文件 IO 与 cwd→rootKey 解析都由调用方注入，所以测试可以完全在内存里驱动。
 */

import type { WorkRouteCallerMeta } from '../../../shared/api-contract/index.js'
import { chainTicketKey } from '../../refresh/kernel/refresh-chain.js'
import {
  WORK_ROUTE_ACTIVE_WINDOW_MS,
  createWorkRouteLedger,
  type WorkRouteLedger,
  type WorkRouteLedgerFs,
  type WorkRouteLedgerRecord,
} from './work-route-ledger.js'
import {
  WORK_ROUTE_DISMISS_SESSION_KEY,
  activeRecordPairs,
  agentSessionKeys,
  countWorkRouteStates,
  fuseWorkRoute,
  pickMostUrgentTicket,
  sortFusedTickets,
  type AgentOutcome,
  type FusedTicket,
  type LiveAgentRow,
  type LiveAgentState,
  type TerminalPresence,
  type WorkRouteBindingRow,
  type WorkRouteBindingSource,
  type WorkRouteState,
  type WorkRouteWorkspaceRow,
  type WorktreeLinkRow,
} from './work-route-fusion.js'

export { pickMostUrgentTicket }
export type { WorkRouteCallerMeta }
import type {
  WorkPathLedger,
  WorkPathNoteInput,
  WorkPathNoteResult,
  WorkPathReleaseInput,
  WorkPathReleaseResult,
  StoredEntry,
  WorkerPage,
} from './work-path-ledger.js'
import {
  buildWorkPathCollisionNote,
  buildWorkPathReadout,
  buildWorkPathSummary,
  projectWorkPathReadout,
  workPathDetailOf,
  workPathSessionLabel,
} from './work-path-readout.js'

/** `agents.list` 的一行（Host API 1.2）。 */
export interface WorkRouteHostAgent {
  terminalId: string | null
  title?: string | null
  agent?: string | null
  state: LiveAgentState | string
  stateStartedAt?: number | null
  sessionId?: string | null
  task?: { title?: string | null } | null
  taskTitle?: string | null
}

/** `agent.status.changed` 的事件载荷（Host API 1.10）。 */
export interface WorkRouteAgentEvent {
  workspaceId: string | null
  workspaceListId?: string
  paneKey?: string
  terminalId?: string | null
  title?: string | null
  state: LiveAgentState | string
  receivedAt?: number
  sessionId?: string | null
  mainAgent?: { state?: LiveAgentState | string; outcome?: string | null; stateStartedAt?: number | null } | null
}

/** `workspace.list` 的一行（Host API 1.3）。 */
export interface WorkRouteHostWorkspace {
  id: string
  kind?: string
  name: string
  projectId?: string | null
  path: string
  branch?: string | null
  hostId?: string | null
}

export type WorkRouteSessionLevel = 1 | 2 | 3

export interface ResolvedWorkRouteSession {
  /** 账本分桶主键；原始值只落盘，绝不进回执与日志。 */
  sessionKey: string
  level: WorkRouteSessionLevel
  /** Level 2 的辅助展示关联；账本主键仍是 Level 3 的进程会话。 */
  correlation?: 'single-active'
  terminalId: string | null
  workspaceId: string | null
  paneKey: string | null
  reason:
    | 'orca-agent-session'
    | 'terminal-handle'
    | 'provider-session'
    | 'pane-key'
    | 'single-active'
    | 'process-session'
}

export interface WorkRouteReadInput {
  rootKey: string
  sessionId?: string
  at?: number
  detail?: string
}

export type WorkRouteReadResult =
  | { ok: true; readout: ReturnType<typeof projectWorkPathReadout>; summary: string | null; collisionNote: string | null }
  | { ok: false; reason: string }

export interface WorkRouteBindInput {
  ticketKey: string
  terminalId: string | null
  workspaceId: string | null
  sessionKey?: string | null
  agent?: string | null
  title?: string | null
  rootKey?: string | null
  source: WorkRouteBindingSource
  correlation?: 'single-active'
  at?: number
}

export interface WorkRouteSnapshotTicket {
  ticketKey: string
  state: WorkRouteState
  presence: TerminalPresence
  live: boolean
  lastActivityAt: number
  title?: string
  effortId?: string
  workspaceIds: string[]
  terminalIds: string[]
  sessionLabels: string[]
  sources: string[]
  outcome?: AgentOutcome
  correlated: boolean
  releasable: boolean
}

export interface WorkRouteIdleTerminal {
  terminalId: string
  title: string
  agent: string | null
  state: 'waiting' | 'done'
  since: number
  lastDeckTouchAt: number
}

export interface WorkRouteSnapshotData {
  at: number
  workspaceId: string | null
  workspaceName: string
  rootKey: string
  /** `agents.list` 失败或远端离线时为 false：绝不把「未知」谎报为「无人运行」。 */
  liveStatusAvailable: boolean
  tickets: WorkRouteSnapshotTicket[]
  counts: {
    blocked: number
    waiting: number
    working: number
    done: number
    stale: number
    activeSessions: number
    idleTerminals: number
  }
  idleTerminals: WorkRouteIdleTerminal[]
  /** 同 `projectId` 范围内当前存活（未删除）的 Ticket Worktree 数量（Spec §4.10 软提醒）。 */
  concurrentWorktrees?: number
}

export interface TicketLiveBinding {
  ticketKey: string
  state: WorkRouteState
  terminalId: string
  workspaceId: string | null
  since: number
}

export interface WorkRouteEngineDeps {
  dataDir: string
  /** 真实 home：探测 v0.1 v3 账本的第二个落点；缺省由账本自己读 ORCA_MPD_REAL_HOME。 */
  realHomeDir?: string
  now?: () => number
  io?: WorkRouteLedgerFs
  /** cwd → 工作区键（`workspaceKeyOf(canonicalKey(cwd))`）；装配层注入，缺省不解析。 */
  rootKeyOf?: (cwd: string) => Promise<string | null>
  log?: (event: string, fields: Record<string, unknown>) => void
}

export interface WorkRouteDispatchInput {
  rootKey?: string | null
  cwd?: string | null
  workspaceId?: string | null
  terminalId?: string | null
  orcaSessionId?: string | null
  sessionKey?: string | null
  ticketKey?: string | null
  agent?: string | null
  title?: string | null
  backend?: string | null
  action?: 'dispatch' | 'worktree'
  at?: number
}

export interface WorkRouteDispatchResult {
  ok: boolean
  recorded: boolean
  ticketKey?: string
  reason?: string
}

export interface WorkRouteDismissInput {
  rootKey?: string
  cwd?: string | null
  focusedWorkspaceId?: string | null
  ticketKey: string
}

export interface WorkRouteDismissResult {
  ok: boolean
  ticketKey: string
  dismissed: boolean
  reason?: string
}

export interface WorkRouteReleaseTicketInput {
  rootKey?: string
  cwd?: string | null
  focusedWorkspaceId?: string | null
  ticketKey: string
}

export interface WorkRouteReleaseTicketResult {
  ok: boolean
  ticketKey: string
  released: boolean
  releasedCount: number
  blocked?: 'has-work'
  reason?: string
}

export interface WorkRouteEngine {
  note(input: WorkPathNoteInput): Promise<WorkPathNoteResult>
  recordDispatch(input: WorkRouteDispatchInput): Promise<WorkRouteDispatchResult>
  release(input: WorkPathReleaseInput): Promise<WorkPathReleaseResult>
  dismiss(input: WorkRouteDismissInput): Promise<WorkRouteDismissResult>
  releaseTicket(input: WorkRouteReleaseTicketInput): Promise<WorkRouteReleaseTicketResult>
  markTerminalExited(terminalId: string, at?: number): boolean
  read(input: WorkRouteReadInput): Promise<WorkRouteReadResult>
  runningLabels(input: { rootKey: string; sessionId?: string; at?: number }): Promise<string[]>
  resolveSessionKey(input: { processSessionId: string; callerMeta?: WorkRouteCallerMeta | null; rootKey: string }): ResolvedWorkRouteSession
  bindSession(input: { sessionKey: string; terminalId: string | null; workspaceId: string | null; rootKey?: string | null; source: WorkRouteBindingSource; correlation?: 'single-active' }): number
  bind(input: WorkRouteBindInput): boolean
  bindReport(input: { ticketKey: string; terminalId: string | null; workspaceId: string | null; agent?: string | null; at?: number }): boolean
  bindFromToolOutput(input: {
    tool: string
    input: unknown
    output: unknown
    terminalId: string | null
    workspaceId: string | null
    agent?: string | null
    at?: number
  }): number
  flushBindings(): Promise<number>
  observeAgents(workspaceId: string, agents: readonly WorkRouteHostAgent[] | null, at?: number): void
  agentEvent(event: WorkRouteAgentEvent, at?: number): void
  syncWorkspaces(list: readonly WorkRouteHostWorkspace[]): Promise<void>
  removeWorkspace(workspaceId: string): void
  touchDeck(terminalId: string | null, at?: number): void
  liveAvailable(workspaceId: string | null): boolean
  agentsOf(workspaceId: string | null): LiveAgentRow[]
  snapshot(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null }): Promise<WorkRouteSnapshotData>
  getTicketLiveBinding(workspaceId: string | null, ticketKey: string): Promise<TicketLiveBinding | null>
  listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[]
  dispose(): void
}

const TICKET_WORKTREE_RE = /^ticket-([a-z0-9]{1,12})-/
const PENDING_BIND_LIMIT = 500
const WORK_ROUTE_KEEP_MS = 30 * 24 * 60 * 60 * 1000
const ORCA_SESSION_PREFIXES = ['orca-session:', 'orca_session_id:', 'structured-agent-session-', 'chat:'] as const
const DISPATCH_SESSION_KEY_RE = /^[a-z][a-z0-9-]{0,24}:[A-Za-z0-9._:-]{1,160}$/

function normalizeOrcaSessionId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let clean = raw.trim()
  if (!clean) return ''
  let changed = true
  while (changed && clean) {
    changed = false
    for (const prefix of ORCA_SESSION_PREFIXES) {
      if (clean.startsWith(prefix)) {
        clean = clean.slice(prefix.length).trim()
        changed = true
        break
      }
    }
  }
  return clean
}

function resolveDispatchTarget(input: WorkRouteDispatchInput): {
  terminalId: string
  sessionKey: string
  hasExplicitSession: boolean
} {
  const rawTerminalId = typeof input.terminalId === 'string' ? input.terminalId.trim() : ''
  const rawSessionKey = typeof input.sessionKey === 'string' ? input.sessionKey.trim() : ''
  const rawOrcaSessionId = typeof input.orcaSessionId === 'string' ? input.orcaSessionId.trim() : ''

  const terminalIsSession = rawTerminalId.startsWith('orca-session:') || rawTerminalId.startsWith('chat:')
  const terminalId = terminalIsSession ? '' : rawTerminalId

  if (rawSessionKey) {
    if (rawSessionKey.startsWith('orca-session:') || rawSessionKey.startsWith('chat:')) {
      const cleanSid = normalizeOrcaSessionId(rawSessionKey)
      if (cleanSid) {
        return { terminalId, sessionKey: `orca-session:${cleanSid}`, hasExplicitSession: true }
      }
    } else if (DISPATCH_SESSION_KEY_RE.test(rawSessionKey)) {
      return { terminalId, sessionKey: rawSessionKey, hasExplicitSession: true }
    }
  }

  if (rawOrcaSessionId) {
    const cleanSid = normalizeOrcaSessionId(rawOrcaSessionId)
    if (cleanSid) {
      return { terminalId, sessionKey: `orca-session:${cleanSid}`, hasExplicitSession: true }
    }
  }

  if (terminalIsSession) {
    const cleanSid = normalizeOrcaSessionId(rawTerminalId)
    if (cleanSid) {
      return { terminalId: '', sessionKey: `orca-session:${cleanSid}`, hasExplicitSession: true }
    }
  }

  if (terminalId) {
    return { terminalId, sessionKey: `orca-term:${terminalId}`, hasExplicitSession: false }
  }

  return { terminalId: '', sessionKey: '', hasExplicitSession: false }
}

/**
 * WorkRoute 票号归一（Spec §4.10 / §6.1(d) / M6）：
 *   - 纯数字（如 `#0042`、`42`）：沿用 `chainTicketKey` 去 `#` 去前导零 → `42`；
 *   - 非纯数字（如本地 Markdown `md04`）：去 `#` 小写，保留 `[a-z0-9]{1,12}`（及常规字母数字短键），
 *     确保 `ticket-md04-auth-flow`（M6）完整命中。
 */
export function normalizeWorkRouteTicketKey(raw: unknown): string {
  const numeric = chainTicketKey(raw)
  if (numeric) return numeric
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/^#/, '').toLowerCase()
  if (/^[a-z0-9]{1,12}$/.test(trimmed)) return trimmed
  if (/^[a-z0-9][a-z0-9._-]{0,31}$/.test(trimmed)) return trimmed
  return ''
}

/** Ticket Worktree 的确定性命名：`ticket-<key>-<slug>` 或分支 `ticket-<key>-…`。 */
export function ticketKeyFromWorktreeName(name: string | null | undefined, branch: string | null | undefined): string {
  for (const candidate of [name, branch]) {
    if (typeof candidate !== 'string') continue
    const match = TICKET_WORKTREE_RE.exec(candidate)
    if (match) {
      const key = normalizeWorkRouteTicketKey(match[1])
      if (key) return key
    }
  }
  return ''
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function isLiveAgentState(value: unknown): value is LiveAgentState {
  return value === 'working' || value === 'blocked' || value === 'waiting' || value === 'done'
}

function bindingKey(ticketKey: string, terminalId: string): string {
  return `${ticketKey}\u0000${terminalId}`
}

export function createWorkRouteEngine(deps: WorkRouteEngineDeps): WorkRouteEngine {
  const now = deps.now ?? (() => Date.now())
  const io = deps.io
  const rootKeyOf = deps.rootKeyOf ?? null
  const log = deps.log ?? ((): void => {})

  const ledgers = new Map<string, WorkRouteLedger>()
  const agents = new Map<string, LiveAgentRow>()
  const bindings = new Map<string, WorkRouteBindingRow>()
  const pendingBinds = new Map<string, WorkRouteBindingRow>()
  const worktreeLinks = new Map<string, WorktreeLinkRow>()
  const workspaces = new Map<string, WorkRouteWorkspaceRow>()
  const removedWorkspaces = new Map<string, { row: WorkRouteWorkspaceRow; removedAt: number }>()
  const liveAvailable = new Map<string, boolean>()
  const sessionMeta = new Map<string, { terminalId: string | null; workspaceId: string | null; correlation?: 'single-active' }>()
  const observedSessionAt = new Map<string, number>()
  const hydratedRoots = new Set<string>()
  let disposed = false

  function ledgerFor(rootKey: string): WorkRouteLedger {
    let ledger = ledgers.get(rootKey)
    if (!ledger) {
      ledger = createWorkRouteLedger({
        rootKey,
        dataDir: deps.dataDir,
        ...(deps.realHomeDir !== undefined ? { realHomeDir: deps.realHomeDir } : {}),
        now,
        ...(io ? { io } : {}),
        log: (event, fields) => log(event, fields),
      })
      ledgers.set(rootKey, ledger)
    }
    return ledger
  }

  function workspaceByRoot(rootKey: string): WorkRouteWorkspaceRow | null {
    if (!rootKey) return null
    for (const row of workspaces.values()) if (row.rootKey === rootKey) return row
    return null
  }

  function workspaceById(id: string | null | undefined): WorkRouteWorkspaceRow | null {
    if (!id) return null
    return workspaces.get(id) ?? removedWorkspaces.get(id)?.row ?? null
  }

  function rootKeyOfWorkspace(workspaceId: string | null | undefined): string | null {
    return workspaceById(workspaceId)?.rootKey ?? null
  }

  /** 当前焦点根 + 同 projectId 的兄弟工作区（项目级视图），再加 24 h 内刚被移除的墓碑。 */
  function scopeOf(rootKey: string, focusedWorkspaceId: string | null | undefined): { focused: WorkRouteWorkspaceRow | null; rows: WorkRouteWorkspaceRow[] } {
    const focused = workspaceById(focusedWorkspaceId) ?? workspaceByRoot(rootKey) ?? null
    const rows: WorkRouteWorkspaceRow[] = []
    const seen = new Set<string>()
    const push = (row: WorkRouteWorkspaceRow | null): void => {
      if (!row || seen.has(row.id)) return
      seen.add(row.id)
      rows.push(row)
    }
    push(focused)
    const projectId = focused?.projectId ?? null
    for (const row of workspaces.values()) {
      if (row.rootKey === rootKey || (projectId && row.projectId === projectId)) push(row)
    }
    const at = now()
    for (const [id, tomb] of removedWorkspaces) {
      if (at - tomb.removedAt > WORK_ROUTE_ACTIVE_WINDOW_MS) continue
      if (tomb.row.rootKey === rootKey || (projectId && tomb.row.projectId === projectId) || id === focused?.id) push(tomb.row)
    }
    return { focused, rows }
  }

  function rootKeysOfScope(rootKey: string, focusedWorkspaceId: string | null | undefined): string[] {
    const { rows } = scopeOf(rootKey, focusedWorkspaceId)
    const keys: string[] = []
    for (const row of rows) if (row.rootKey && !keys.includes(row.rootKey)) keys.push(row.rootKey)
    if (rootKey && !keys.includes(rootKey)) keys.unshift(rootKey)
    return keys
  }

  function scopeWorkspaceIds(rootKey: string, focusedWorkspaceId: string | null | undefined): Set<string> {
    const { rows } = scopeOf(rootKey, focusedWorkspaceId)
    return new Set(rows.map((row) => row.id))
  }

  /** 读入范围内每个根的账本，合并记录；账本里带 terminalId 的行重建内存绑定（跨 Worker 重启）。 */
  async function recordsForRoot(rootKey: string, focusedWorkspaceId?: string | null): Promise<{ records: WorkRouteLedgerRecord[]; readFailed: boolean; rootKeys: string[] }> {
    if (disposed) return { records: [], readFailed: false, rootKeys: [] }
    const rootKeys = rootKeysOfScope(rootKey, focusedWorkspaceId)
    const out: WorkRouteLedgerRecord[] = []
    let readFailed = false
    for (const key of rootKeys) {
      let ledger: WorkRouteLedger
      let loadedOk = false
      try {
        ledger = ledgerFor(key)
        loadedOk = !(await ledger.load()).readFailed
      } catch {
        readFailed = true
        continue
      }
      if (!loadedOk) {
        readFailed = true
        continue
      }
      const rows = ledger.records()
      for (const row of rows) out.push(row)
      if (!hydratedRoots.has(key)) {
        hydratedRoots.add(key)
        hydrateBindings(rows, key)
      }
    }
    return { records: out, readFailed, rootKeys }
  }

  function hydrateBindings(rows: readonly WorkRouteLedgerRecord[], rootKey: string): void {
    const sorted = rows.slice().sort((a, b) => a.ts - b.ts)
    for (const row of sorted) {
      if (!row.terminalId) continue
      if (row.kind === 'release' || row.kind === 'dismiss') continue
      const source: WorkRouteBindingSource = row.kind === 'bind' ? 'runtime-bind' : 'session'
      bind({
        ticketKey: row.ticketKey,
        terminalId: row.terminalId,
        workspaceId: row.workspaceId ?? null,
        sessionKey: row.sessionKey,
        agent: row.agent ?? null,
        title: row.title ?? null,
        rootKey,
        source,
        at: row.ts,
        hydrating: true,
      })
    }
  }

  function markObserved(row: LiveAgentRow, at: number): void {
    for (const binding of bindings.values()) {
      if (binding.terminalId && binding.terminalId === row.terminalId) observedSessionAt.set(binding.ticketKey, at)
    }
    const link = worktreeLinks.get(row.workspaceId)
    if (link && !link.deleted) {
      observedSessionAt.set(link.ticketKey, at)
    }
    const keys = agentSessionKeys(row)
    const rootKey = rootKeyOfWorkspace(row.workspaceId)
    const ledger = rootKey ? ledgers.get(rootKey) : undefined
    if (ledger?.loaded()) {
      let latestRec: WorkRouteLedgerRecord | null = null
      for (const rec of activeRecordPairs(ledger.records())) {
        if ((row.terminalId && rec.terminalId === row.terminalId) || keys.includes(rec.sessionKey)) {
          if (!latestRec || rec.ts > latestRec.ts || (rec.ts === latestRec.ts && rec.ticketKey > latestRec.ticketKey)) {
            latestRec = rec
          }
        }
      }
      if (latestRec) observedSessionAt.set(latestRec.ticketKey, at)
    }
  }

  function agentKey(terminalId: string | null, workspaceId: string | null, paneKey: string | null, fallback: string): string {
    if (terminalId) return `term:${terminalId}`
    if (paneKey) return `pane:${workspaceId ?? ''}:${paneKey}`
    return `row:${workspaceId ?? ''}:${fallback}`
  }

  function agentBySessionId(sessionId: string): LiveAgentRow | null {
    for (const row of agents.values()) if (row.sessionId && row.sessionId === sessionId) return row
    return null
  }

  function agentByPaneKey(paneKey: string): LiveAgentRow | null {
    for (const row of agents.values()) if (row.paneKey && row.paneKey === paneKey) return row
    return null
  }

  function liveAgentsInWorkspace(workspaceId: string): LiveAgentRow[] {
    const out: LiveAgentRow[] = []
    for (const row of agents.values()) if (row.workspaceId === workspaceId) out.push(row)
    return out
  }

  function claimedTerminalIds(records: readonly WorkRouteLedgerRecord[]): Set<string> {
    const claimed = new Set<string>()
    for (const binding of bindings.values()) if (binding.terminalId) claimed.add(binding.terminalId)
    for (const row of records) if (row.terminalId) claimed.add(row.terminalId)
    return claimed
  }

  function claimedSessionKeys(records: readonly WorkRouteLedgerRecord[]): Set<string> {
    const claimed = new Set<string>()
    for (const row of activeRecordPairs(records)) claimed.add(row.sessionKey)
    return claimed
  }

  function isClaimedAgent(row: LiveAgentRow, records: readonly WorkRouteLedgerRecord[]): boolean {
    const terminals = claimedTerminalIds(records)
    if (row.terminalId && terminals.has(row.terminalId)) return true
    const sessions = claimedSessionKeys(records)
    for (const key of agentSessionKeys(row)) if (sessions.has(key)) return true
    return false
  }

  function latestRecordFor(records: readonly WorkRouteLedgerRecord[], sessionKey: string, ticketKey: string): WorkRouteLedgerRecord | null {
    let latest: WorkRouteLedgerRecord | null = null
    for (const row of records) {
      if (row.sessionKey !== sessionKey || row.ticketKey !== ticketKey) continue
      if (!latest || row.ts >= latest.ts) latest = row
    }
    return latest
  }

  function pageOf(records: readonly WorkRouteLedgerRecord[], sessionKey: string): Map<string, StoredEntry> {
    const page = new Map<string, StoredEntry>()
    for (const row of activeRecordPairs(records)) {
      if (row.sessionKey !== sessionKey) continue
      page.set(row.ticketKey, {
        ticketKey: row.ticketKey,
        effortId: row.effortId ?? '',
        title: row.title ?? '',
        action: row.action,
        actionAt: row.ts,
        source: row.source,
        ...(row.hasWork !== undefined ? { hasWork: row.hasWork } : {}),
      })
    }
    return page
  }

  function bind(input: WorkRouteBindInput & { hydrating?: boolean }): boolean {
    const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
    const terminalId = typeof input.terminalId === 'string' && input.terminalId.trim() !== '' ? input.terminalId.trim() : null
    const sessionKey = typeof input.sessionKey === 'string' && input.sessionKey.trim() !== '' ? input.sessionKey.trim() : null
    const canBindBySession = Boolean(!terminalId && sessionKey && sessionKey.startsWith('orca-session:'))
    if (!ticketKey || (!terminalId && !canBindBySession)) return false
    const at = input.at ?? now()
    const key = bindingKey(ticketKey, terminalId ?? sessionKey!)
    const existing = bindings.get(key)
    const rootKey = input.rootKey ?? existing?.rootKey ?? rootKeyOfWorkspace(input.workspaceId)
    const agent = input.agent ?? existing?.agent ?? undefined
    const title = input.title ?? existing?.title ?? undefined
    const row: WorkRouteBindingRow = {
      ticketKey,
      workspaceId: existing?.workspaceId ?? input.workspaceId ?? workspaceByRoot(rootKey ?? '')?.id ?? null,
      terminalId,
      sessionKey: sessionKey ?? existing?.sessionKey ?? `orca-term:${terminalId}`,
      rootKey,
      ...(agent ? { agent } : {}),
      ...(title ? { title } : {}),
      boundAt: existing?.boundAt ?? at,
      lastActivityAt: at,
      source: input.source,
      ...(input.correlation || existing?.correlation ? { correlation: input.correlation ?? existing?.correlation ?? 'single-active' } : {}),
    }
    bindings.set(key, row)
    observedSessionAt.set(ticketKey, at)
    const isNew = !existing
    if (isNew && !input.hydrating && input.source !== 'session' && terminalId) {
      // 账本写入行本身已经带 terminalId；只有 hook / 运行时补录需要单独落一行 bind。
      pendingBinds.set(key, row)
      while (pendingBinds.size > PENDING_BIND_LIMIT) {
        const oldest = pendingBinds.keys().next().value
        if (!oldest) break
        pendingBinds.delete(oldest)
      }
    }
    if (!input.hydrating) {
      log('workRoute.bind', { source: input.source, fresh: isNew, hasTerminal: terminalId !== null, pending: pendingBinds.size })
    }
    return isNew
  }

  function bindSession(input: { sessionKey: string; terminalId: string | null; workspaceId: string | null; rootKey?: string | null; source: WorkRouteBindingSource; correlation?: 'single-active' }): number {
    const rootKey = input.rootKey ?? rootKeyOfWorkspace(input.workspaceId)
    if (!rootKey) return 0
    const ledger = ledgers.get(rootKey)
    const records = ledger?.loaded() ? ledger.records() : []
    const live = input.terminalId ? agents.get(`term:${input.terminalId}`) ?? null : null
    let fresh = 0
    for (const row of activeRecordPairs(records)) {
      if (row.sessionKey !== input.sessionKey) continue
      if (bind({ ticketKey: row.ticketKey, terminalId: input.terminalId, workspaceId: input.workspaceId, sessionKey: input.sessionKey, agent: live?.agent ?? null, title: live?.title ?? live?.taskTitle ?? null, rootKey, source: input.source, correlation: input.correlation })) fresh += 1
    }
    return fresh
  }

  function toV3Ledger(records: readonly WorkRouteLedgerRecord[], at: number): WorkPathLedger {
    const pages = new Map<string, WorkerPage>()
    const since = at - WORK_ROUTE_KEEP_MS
    for (const row of activeRecordPairs(records)) {
      if (row.ts < since || row.ts > at + 60_000) continue
      let page = pages.get(row.sessionKey)
      if (!page) {
        page = { label: '', labelAt: 0, entries: new Map() }
        pages.set(row.sessionKey, page)
      }
      if (row.sessionLabel && row.ts >= page.labelAt) {
        page.label = row.sessionLabel
        page.labelAt = row.ts
      }
      const existing = page.entries.get(row.ticketKey)
      if (existing && existing.actionAt >= row.ts) continue
      page.entries.set(row.ticketKey, {
        ticketKey: row.ticketKey,
        effortId: row.effortId ?? '',
        title: row.title ?? '',
        action: row.action,
        actionAt: row.ts,
        source: row.source,
        ...(row.hasWork !== undefined ? { hasWork: row.hasWork } : {}),
      })
    }
    const workers: WorkPathLedger['workers'] = []
    // 没带标题的会话：用存活智能体的标题补上（与 v0.1 的 workPathSessionLabel 回退一致）。
    for (const [sessionKey, page] of pages) {
      const label = page.label || liveAgentForSessionKey(sessionKey)?.taskTitle || liveAgentForSessionKey(sessionKey)?.title || ''
      workers.push({
        session: sessionKey,
        label,
        labelAt: page.labelAt,
        entries: [...page.entries.values()].map((entry) => ({ ...entry })),
      })
    }
    return { v: 3, at, backend: '', workers }
  }

  function liveAgentForSessionKey(sessionKey: string): LiveAgentRow | null {
    for (const row of agents.values()) {
      for (const key of agentSessionKeys(row)) if (key === sessionKey) return row
    }
    return null
  }

  function idleTerminalsOf(workspaceId: string | null): WorkRouteIdleTerminal[] {
    if (!workspaceId || liveAvailable.get(workspaceId) !== true) return []
    const out: WorkRouteIdleTerminal[] = []
    for (const row of agents.values()) {
      if (row.workspaceId !== workspaceId || (row.state !== 'done' && row.state !== 'waiting') || !row.terminalId) continue
      out.push({
        terminalId: row.terminalId,
        title: row.taskTitle || row.title || row.agent || '',
        agent: row.agent,
        state: row.state,
        since: row.stateStartedAt,
        lastDeckTouchAt: row.lastDeckTouchAt,
      })
    }
    out.sort((a, b) => b.lastDeckTouchAt - a.lastDeckTouchAt || b.since - a.since)
    return out
  }

  function toSnapshotTicket(ticket: FusedTicket): WorkRouteSnapshotTicket {
    return {
      ticketKey: ticket.ticketKey,
      state: ticket.state,
      presence: ticket.presence,
      live: ticket.live,
      lastActivityAt: ticket.lastActivityAt,
      ...(ticket.title !== undefined ? { title: ticket.title } : {}),
      ...(ticket.effortId !== undefined ? { effortId: ticket.effortId } : {}),
      workspaceIds: ticket.workspaceIds,
      terminalIds: ticket.terminalIds,
      sessionLabels: ticket.sessionLabels,
      sources: ticket.sources,
      ...(ticket.outcome !== undefined ? { outcome: ticket.outcome } : {}),
      correlated: ticket.correlated === 'single-active',
      releasable: ticket.releasable,
    }
  }

  async function resolveScopeRootKey(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null }): Promise<string> {
    let rootKey = typeof input.rootKey === 'string' ? input.rootKey : ''
    if (!rootKey && typeof input.cwd === 'string' && input.cwd.trim() !== '' && rootKeyOf) {
      rootKey = (await rootKeyOf(input.cwd.trim()).catch(() => null)) ?? ''
    }
    if (!rootKey && input.focusedWorkspaceId) {
      rootKey = rootKeyOfWorkspace(input.focusedWorkspaceId) ?? ''
    }
    return rootKey
  }

  const engine: WorkRouteEngine = {
    async note(input: WorkPathNoteInput): Promise<WorkPathNoteResult> {
      const rootKey = String(input.rootKey ?? '')
      const sessionId = String(input.sessionId ?? '')
      if (!rootKey) return { ok: false, reason: 'no-root-hash' }
      if (!sessionId) return { ok: false, reason: 'no-session' }
      const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
      if (!ticketKey) return { ok: false, reason: 'no-ticket' }
      const at = now()
      const ledger = ledgerFor(rootKey)
      const loaded = await ledger.load()
      if (loaded.readFailed) return { ok: false, reason: 'read-failed' }
      const meta = sessionMeta.get(sessionId)
      const workspaceId = meta?.workspaceId ?? workspaceByRoot(rootKey)?.id ?? null
      const terminalId = meta?.terminalId ?? null
      const previous = latestRecordFor(ledger.records(), sessionId, ticketKey)
      const prevActive = previous && previous.kind !== 'release' && previous.kind !== 'dismiss' ? previous : null
      // report 不改变在办性：沿用上一条记录的 hasWork；其余动作一律记为有实际工作。
      const hasWork = input.action === 'report' ? previous?.hasWork ?? false : true
      const effectiveTitle = (typeof input.title === 'string' && input.title.trim() !== '' ? input.title : '') || prevActive?.title || ''
      const record: WorkRouteLedgerRecord = {
        v: 4,
        ts: at,
        kind: 'write',
        backend: clip(input.backend, 32),
        sessionKey: sessionId,
        ticketKey,
        action: clip(input.action, 24) as WorkRouteLedgerRecord['action'],
        source: clip(input.source, 24) as WorkRouteLedgerRecord['source'],
        hasWork,
      }
      if (input.sessionLabel) record.sessionLabel = clip(input.sessionLabel, 80)
      if (effectiveTitle) record.title = clip(effectiveTitle, 80)
      if (input.effortId) record.effortId = clip(input.effortId, 64)
      if (workspaceId) record.workspaceId = workspaceId
      if (terminalId) record.terminalId = terminalId
      const result = await ledger.append([record])
      if (!result.ok) return { ok: false, reason: result.reason }
      if (result.appended === 0) return { ok: false, reason: 'privacy' }
      if (terminalId || sessionId.startsWith('orca-session:')) {
        bind({
          ticketKey,
          terminalId,
          workspaceId,
          sessionKey: sessionId,
          title: effectiveTitle || null,
          rootKey,
          source: 'session',
          correlation: meta?.correlation,
        })
      }
      const count = pageOf(ledger.records(), sessionId).size
      return { ok: true, ticketKey, count }
    },

    async recordDispatch(input: WorkRouteDispatchInput): Promise<WorkRouteDispatchResult> {
      const target = resolveDispatchTarget(input)
      const terminalId = target.terminalId
      const action = input.action === 'worktree' ? 'worktree' : 'dispatch'
      if (!terminalId && !target.hasExplicitSession && action !== 'worktree') {
        return { ok: false, recorded: false, reason: 'no-terminal' }
      }
      const at = input.at ?? now()
      if (terminalId) engine.touchDeck(terminalId, at)
      const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
      if (!ticketKey) return { ok: true, recorded: false, reason: 'no-ticket' }
      let rootKey = typeof input.rootKey === 'string' ? input.rootKey.trim() : ''
      if (!rootKey && input.workspaceId) rootKey = rootKeyOfWorkspace(input.workspaceId) ?? ''
      if (!rootKey && typeof input.cwd === 'string' && input.cwd.trim() !== '' && rootKeyOf) {
        rootKey = (await rootKeyOf(input.cwd.trim()).catch(() => null)) ?? ''
      }
      if (!rootKey) return { ok: true, recorded: false, reason: 'no-root-hash' }
      const ledger = ledgerFor(rootKey)
      const loaded = await ledger.load()
      if (loaded.readFailed) return { ok: false, recorded: false, reason: 'read-failed' }
      const workspaceId = input.workspaceId ?? workspaceByRoot(rootKey)?.id ?? null
      const sessionKey = target.sessionKey || `orca-wt:${workspaceId || ticketKey}`
      const record: WorkRouteLedgerRecord = {
        v: 4,
        ts: at,
        kind: 'dispatch',
        backend: clip(input.backend ?? '', 32),
        sessionKey,
        ticketKey,
        action,
        source: 'deck-dispatch',
        hasWork: true,
        ...(terminalId ? { terminalId } : {}),
      }
      if (workspaceId) record.workspaceId = workspaceId
      if (input.agent) record.agent = clip(input.agent, 48)
      if (input.title) record.title = clip(input.title, 80)
      const result = await ledger.append([record])
      if (!result.ok) return { ok: false, recorded: false, reason: result.reason }
      if (result.appended === 0) return { ok: false, recorded: false, reason: 'privacy' }
      if (terminalId || target.hasExplicitSession || workspaceId) {
        bind({
          ticketKey,
          terminalId: terminalId || null,
          workspaceId,
          sessionKey,
          agent: input.agent ?? null,
          title: input.title ?? null,
          rootKey,
          source: action === 'worktree' ? 'worktree' : 'session',
          at,
        })
      }
      return { ok: true, recorded: true, ticketKey }
    },

    async release(input: WorkPathReleaseInput): Promise<WorkPathReleaseResult> {
      const rootKey = String(input.rootKey ?? '')
      const sessionId = String(input.sessionId ?? '')
      if (!rootKey) return { ok: false, reason: 'no-root-hash' }
      if (!sessionId) return { ok: false, reason: 'no-session' }
      const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
      if (!ticketKey) return { ok: false, reason: 'no-ticket' }
      const ledger = ledgerFor(rootKey)
      const loaded = await ledger.load()
      if (loaded.readFailed) return { ok: false, reason: 'read-failed' }
      const page = pageOf(ledger.records(), sessionId)
      const entry = page.get(ticketKey)
      // 有实际工作的条目不可释放；旧账没有这一格表示不知道，同样按有工作处理。
      if (entry && entry.hasWork !== false) return { ok: true, ticketKey, removed: false, count: page.size, blocked: 'has-work' }
      if (!entry) return { ok: true, ticketKey, removed: false, count: page.size }
      const result = await ledger.append([
        { v: 4, ts: now(), kind: 'release', backend: '', sessionKey: sessionId, ticketKey, action: 'release', source: 'reported', hasWork: false },
      ])
      if (!result.ok) return { ok: false, reason: result.reason }
      if (result.appended === 0) return { ok: false, reason: 'privacy' }
      for (const [key, row] of bindings) {
        if (row.sessionKey === sessionId && row.ticketKey === ticketKey) bindings.delete(key)
      }
      return { ok: true, ticketKey, removed: true, count: page.size - 1 }
    },

    async dismiss(input: WorkRouteDismissInput): Promise<WorkRouteDismissResult> {
      const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
      if (!ticketKey) return { ok: false, ticketKey: '', dismissed: false, reason: 'no-ticket' }
      const rootKey = await resolveScopeRootKey(input)
      if (!rootKey) return { ok: false, ticketKey, dismissed: false, reason: 'no-root-hash' }
      const at = now()
      const { focused, rows } = scopeOf(rootKey, input.focusedWorkspaceId)
      const rootKeys = rootKeysOfScope(rootKey, focused?.id ?? input.focusedWorkspaceId ?? null)
      const scopeIds = new Set(rows.map((row) => row.id))
      if (focused) scopeIds.add(focused.id)
      if (input.focusedWorkspaceId) scopeIds.add(input.focusedWorkspaceId)

      // 1. 为范围内每份账本中指向该票的活跃会话追加 dismiss 记录，并写入票级 dismiss 记录（覆盖 worktree-deleted / 无写记录场景）。
      for (const key of rootKeys) {
        const ledger = ledgerFor(key)
        const loaded = await ledger.load()
        if (loaded.readFailed) return { ok: false, ticketKey, dismissed: false, reason: 'read-failed' }
        const sessionKeys = new Set<string>()
        for (const row of activeRecordPairs(ledger.records())) {
          if (row.ticketKey === ticketKey) sessionKeys.add(row.sessionKey)
        }
        const toAppend: WorkRouteLedgerRecord[] = []
        for (const sessionKey of sessionKeys) {
          toAppend.push({
            v: 4,
            ts: at,
            kind: 'dismiss',
            backend: '',
            sessionKey,
            ticketKey,
            action: 'dismiss',
            source: 'reported',
          })
        }
        if (key === rootKey) {
          toAppend.push({
            v: 4,
            ts: at,
            kind: 'dismiss',
            backend: '',
            sessionKey: WORK_ROUTE_DISMISS_SESSION_KEY,
            ticketKey,
            action: 'dismiss',
            source: 'reported',
          })
        }
        if (toAppend.length > 0) {
          const appended = await ledger.append(toAppend)
          if (!appended.ok) return { ok: false, ticketKey, dismissed: false, reason: appended.reason }
        }
      }

      // 2. 清理内存里的陈旧绑定与已删除工作树关联，避免未刷盘前再次浮现。
      const rootKeySet = new Set(rootKeys)
      for (const [key, row] of bindings) {
        if (row.ticketKey !== ticketKey) continue
        if ((row.workspaceId && scopeIds.has(row.workspaceId)) || (row.rootKey && rootKeySet.has(row.rootKey))) {
          bindings.delete(key)
          pendingBinds.delete(key)
        }
      }
      for (const [wsId, link] of worktreeLinks) {
        if (link.ticketKey === ticketKey && link.deleted && scopeIds.has(wsId)) {
          worktreeLinks.delete(wsId)
        }
      }
      log('workRoute.dismiss', { dismissed: true })
      return { ok: true, ticketKey, dismissed: true }
    },

    async releaseTicket(input: WorkRouteReleaseTicketInput): Promise<WorkRouteReleaseTicketResult> {
      const ticketKey = normalizeWorkRouteTicketKey(input.ticketKey)
      if (!ticketKey) return { ok: false, ticketKey: '', released: false, releasedCount: 0, reason: 'no-ticket' }
      const rootKey = await resolveScopeRootKey(input)
      if (!rootKey) return { ok: false, ticketKey, released: false, releasedCount: 0, reason: 'no-root-hash' }
      const rootKeys = rootKeysOfScope(rootKey, input.focusedWorkspaceId)
      const targets: Array<{ rootKey: string; sessionKey: string }> = []
      for (const key of rootKeys) {
        const ledger = ledgerFor(key)
        const loaded = await ledger.load()
        if (loaded.readFailed) return { ok: false, ticketKey, released: false, releasedCount: 0, reason: 'read-failed' }
        for (const row of activeRecordPairs(ledger.records())) {
          if (row.ticketKey !== ticketKey) continue
          if (row.hasWork !== false) {
            return { ok: true, ticketKey, released: false, releasedCount: 0, blocked: 'has-work' }
          }
          targets.push({ rootKey: key, sessionKey: row.sessionKey })
        }
      }
      if (targets.length === 0) {
        return { ok: true, ticketKey, released: false, releasedCount: 0 }
      }
      let releasedCount = 0
      for (const target of targets) {
        const res = await engine.release({ rootKey: target.rootKey, sessionId: target.sessionKey, ticketKey })
        if (!res.ok) return { ok: false, ticketKey, released: false, releasedCount, reason: res.reason }
        if (res.blocked === 'has-work') {
          return { ok: true, ticketKey, released: false, releasedCount, blocked: 'has-work' }
        }
        if (res.removed) releasedCount += 1
      }
      log('workRoute.releaseTicket', { releasedCount })
      return { ok: true, ticketKey, released: releasedCount > 0, releasedCount }
    },

    markTerminalExited(terminalId: string, at: number = now()): boolean {
      if (typeof terminalId !== 'string' || terminalId === '') return false
      let removed = false
      for (const [key, row] of agents) {
        if (row.terminalId !== terminalId && key !== `term:${terminalId}`) continue
        markObserved(row, at)
        agents.delete(key)
        removed = true
      }
      // 即使 agents 表中已无该终端，也保留对绑定票的 observedSessionAt 标记，保证降级为 exited 而非 worktree-only。
      for (const binding of bindings.values()) {
        if (binding.terminalId === terminalId) {
          observedSessionAt.set(binding.ticketKey, at)
          removed = true
        }
      }
      return removed
    },

    async read(input: WorkRouteReadInput): Promise<WorkRouteReadResult> {
      const rootKey = String(input.rootKey ?? '')
      if (!rootKey) return { ok: false, reason: 'no-root-hash' }
      const at = input.at ?? now()
      const loaded = await recordsForRoot(rootKey)
      if (loaded.readFailed) return { ok: false, reason: 'read-failed' }
      const ledger = toV3Ledger(loaded.records, at)
      const readout = buildWorkPathReadout(ledger, { sessionId: input.sessionId ?? '', at })
      const view = projectWorkPathReadout(readout, workPathDetailOf(input.detail, 'standard'))
      return { ok: true, readout: view, summary: buildWorkPathSummary(view), collisionNote: buildWorkPathCollisionNote(readout) }
    },

    async runningLabels(input: { rootKey: string; sessionId?: string; at?: number }): Promise<string[]> {
      const rootKey = String(input.rootKey ?? '')
      if (!rootKey) return []
      const at = input.at ?? now()
      const scope = scopeWorkspaceIds(rootKey, null)
      const labels = new Set<string>()
      const liveTerminals = new Map<string, LiveAgentRow>()
      for (const row of agents.values()) {
        if (!scope.has(row.workspaceId)) continue
        if (row.state !== 'working' && row.state !== 'blocked' && row.state !== 'waiting') continue
        const title = row.taskTitle || row.title
        if (title) labels.add(title)
        for (const key of agentSessionKeys(row)) labels.add(workPathSessionLabel('', key))
        if (row.terminalId) liveTerminals.set(row.terminalId, row)
      }
      if (liveTerminals.size > 0) {
        const loaded = await recordsForRoot(rootKey)
        for (const record of loaded.records) {
          if (!record.terminalId || !liveTerminals.has(record.terminalId)) continue
          labels.add(workPathSessionLabel(record.sessionLabel ?? '', record.sessionKey))
        }
      }
      return [...labels].filter((label) => label !== '')
    },

    resolveSessionKey(input: { processSessionId: string; callerMeta?: WorkRouteCallerMeta | null; rootKey: string }): ResolvedWorkRouteSession {
      const process = String(input.processSessionId ?? '')
      const meta = input.callerMeta ?? {}
      const rootKey = String(input.rootKey ?? '')
      const rootWorkspace = workspaceByRoot(rootKey)
      const workspaceId = meta.workspaceId || rootWorkspace?.id || null
      const records = (ledgers.get(rootKey)?.loaded() ? ledgers.get(rootKey)?.records() : []) ?? []

      const settle = (resolved: Omit<ResolvedWorkRouteSession, 'level' | 'reason'>, level: WorkRouteSessionLevel, reason: ResolvedWorkRouteSession['reason']): ResolvedWorkRouteSession => {
        const out: ResolvedWorkRouteSession = { ...resolved, level, reason }
        sessionMeta.set(out.sessionKey, { terminalId: out.terminalId, workspaceId: out.workspaceId, ...(out.correlation ? { correlation: out.correlation } : {}) })
        log('workRoute.session', { level, correlation: out.correlation ?? null, reason })
        return out
      }

      // Level 1：环境变量精确关联（§6.6）。四个变量各自独立出现或缺失，绝不能假设同时存在。
      const agentSessionId = typeof meta.orcaAgentSessionId === 'string' ? meta.orcaAgentSessionId : ''
      if (agentSessionId) {
        const live = agentBySessionId(agentSessionId)
        if (live) {
          return settle({ sessionKey: `orca-session:${agentSessionId}`, terminalId: live.terminalId, workspaceId: live.workspaceId || workspaceId, paneKey: live.paneKey }, 1, 'orca-agent-session')
        }
      }
      const terminalHandle = typeof meta.terminalHandle === 'string' ? meta.terminalHandle : ''
      if (terminalHandle) {
        const live = agents.get(`term:${terminalHandle}`) ?? null
        return settle({ sessionKey: `orca-term:${terminalHandle}`, terminalId: terminalHandle, workspaceId: live?.workspaceId || workspaceId, paneKey: live?.paneKey ?? null }, 1, 'terminal-handle')
      }
      const providerSessionId = typeof meta.providerSessionId === 'string' ? meta.providerSessionId : ''
      if (providerSessionId) {
        const live = agentBySessionId(providerSessionId)
        if (live) {
          return settle({ sessionKey: `orca-session:${providerSessionId}`, terminalId: live.terminalId, workspaceId: live.workspaceId || workspaceId, paneKey: live.paneKey }, 1, 'provider-session')
        }
      }
      const paneKey = typeof meta.paneKey === 'string' ? meta.paneKey : ''
      if (paneKey) {
        const live = agentByPaneKey(paneKey)
        return settle({ sessionKey: `orca-term:${paneKey}`, terminalId: live?.terminalId ?? null, workspaceId: live?.workspaceId || workspaceId, paneKey }, 1, 'pane-key')
      }
      if (agentSessionId) {
        // ORCA_AGENT_SESSION_ID 是宿主自有会话标识；即使 agents.list 尚未对账也保留精确归属，
        // 后续 agents.list 返回匹配 sessionId 时自动融合为存活态（CLAUDE_CODE_SESSION_ID 则严格要求先核验）。
        return settle({ sessionKey: `orca-session:${agentSessionId}`, terminalId: null, workspaceId, paneKey: null }, 1, 'orca-agent-session')
      }

      // Level 2：恰好 1 个未被认领的 working Agent 才挂辅助关联；账本主键仍是进程会话。
      if (workspaceId) {
        const candidates = liveAgentsInWorkspace(workspaceId).filter((row) => row.state === 'working' && !isClaimedAgent(row, records))
        if (candidates.length === 1) {
          const live = candidates[0]
          return settle({ sessionKey: process, terminalId: live.terminalId, workspaceId, paneKey: live.paneKey, correlation: 'single-active' }, 2, 'single-active')
        }
      }
      // Level 3：每 MCP 进程稳定唯一兜底。
      return settle({ sessionKey: process, terminalId: null, workspaceId, paneKey: null }, 3, 'process-session')
    },

    bindSession,

    bind: (input: WorkRouteBindInput): boolean => bind(input),

    bindReport(input: { ticketKey: string; terminalId: string | null; workspaceId: string | null; agent?: string | null; at?: number }): boolean {
      return bind({
        ticketKey: input.ticketKey,
        terminalId: input.terminalId,
        workspaceId: input.workspaceId,
        agent: input.agent ?? null,
        rootKey: rootKeyOfWorkspace(input.workspaceId),
        source: 'runtime-bind',
        at: input.at,
      })
    },

    bindFromToolOutput(input: { tool: string; input: unknown; output: unknown; terminalId: string | null; workspaceId: string | null; agent?: string | null; at?: number }): number {
      const inputRecord = input.input && typeof input.input === 'object' && !Array.isArray(input.input) ? (input.input as Record<string, unknown>) : {}
      if ((input.tool === 'flowdeck_issue_report' || input.tool === 'deck_issue_report') && inputRecord.release === true) {
        return 0
      }
      const keys = new Set<string>()
      const push = (value: unknown): void => {
        if (typeof value === 'string') {
          const key = normalizeWorkRouteTicketKey(value)
          if (key) keys.add(key)
          return
        }
        if (value && typeof value === 'object' && 'key' in value) {
          const key = normalizeWorkRouteTicketKey((value as { key: unknown }).key)
          if (key) keys.add(key)
        }
      }
      const outputRecord = (output: unknown): Record<string, unknown> => {
        if (!output || typeof output !== 'object' || Array.isArray(output)) return {}
        const candidate = output as { structuredContent?: unknown }
        if (candidate.structuredContent && typeof candidate.structuredContent === 'object') return candidate.structuredContent as Record<string, unknown>
        return output as Record<string, unknown>
      }
      const content = outputRecord(input.output)
      const data = content.data && typeof content.data === 'object' ? (content.data as Record<string, unknown>) : {}
      push(data.key)
      if (data.ticket && typeof data.ticket === 'object') push(data.ticket)
      for (const item of Array.isArray(data.touched) ? data.touched : []) push(item)
      for (const item of Array.isArray(data.items) ? data.items : []) {
        if (item && typeof item === 'object' && 'ticket' in item) push((item as { ticket: unknown }).ticket)
        push(item)
      }
      push(inputRecord.ticketKey)
      push(inputRecord.key)
      let fresh = 0
      for (const key of keys) {
        if (bind({ ticketKey: key, terminalId: input.terminalId, workspaceId: input.workspaceId, agent: input.agent ?? null, rootKey: rootKeyOfWorkspace(input.workspaceId), source: 'runtime-bind', at: input.at })) fresh += 1
      }
      return fresh
    },

    async flushBindings(): Promise<number> {
      let written = 0
      for (const [key, row] of [...pendingBinds]) {
        const rootKey = row.rootKey ?? rootKeyOfWorkspace(row.workspaceId)
        if (!rootKey) continue
        const ledger = ledgerFor(rootKey)
        const result = await ledger.append([
          {
            v: 4,
            ts: row.boundAt,
            kind: 'bind',
            backend: '',
            sessionKey: row.sessionKey || `orca-term:${row.terminalId}`,
            ticketKey: row.ticketKey,
            action: 'bind',
            source: 'runtime-bind',
            ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
            terminalId: row.terminalId ?? undefined,
            ...(row.agent ? { agent: row.agent } : {}),
            ...(row.title ? { title: row.title } : {}),
          },
        ])
        if (result.ok) {
          pendingBinds.delete(key)
          written += 1
        }
      }
      return written
    },

    observeAgents(workspaceId: string, hostAgents: readonly WorkRouteHostAgent[] | null, at: number = now()): void {
      if (hostAgents === null) {
        // Fail-closed：对账失败就标记未知，并丢掉这个工作区的存活行，绝不把「未知」当成「无人运行」。
        liveAvailable.set(workspaceId, false)
        for (const [key, row] of agents) if (row.workspaceId === workspaceId) agents.delete(key)
        return
      }
      liveAvailable.set(workspaceId, true)
      const incoming = new Map<string, LiveAgentRow>()
      for (const host of hostAgents) {
        const state = isLiveAgentState(host.state) ? host.state : 'done'
        const stateStartedAt = typeof host.stateStartedAt === 'number' && Number.isFinite(host.stateStartedAt) ? host.stateStartedAt : at
        const title = typeof host.title === 'string' ? host.title : null
        const taskTitle = host.taskTitle ?? (typeof host.task?.title === 'string' ? host.task.title : null) ?? null
        const key = agentKey(host.terminalId, workspaceId, null, `${title ?? ''}:${stateStartedAt}`)
        const previous = agents.get(key) ?? (host.terminalId ? agents.get(`term:${host.terminalId}`) ?? null : null)
        incoming.set(key, {
          key,
          workspaceId,
          terminalId: host.terminalId ?? null,
          paneKey: previous?.paneKey ?? null,
          sessionId: typeof host.sessionId === 'string' && host.sessionId !== '' ? host.sessionId : previous?.sessionId ?? null,
          agent: typeof host.agent === 'string' && host.agent !== '' ? host.agent : previous?.agent ?? null,
          title,
          taskTitle,
          state,
          stateStartedAt,
          outcome: previous?.outcome ?? null,
          observedAt: at,
          firstSeenAt: previous?.firstSeenAt ?? at,
          lastDeckTouchAt: previous?.lastDeckTouchAt ?? 0,
        })
      }
      for (const [key, row] of agents) {
        if (row.workspaceId === workspaceId && !incoming.has(key)) agents.delete(key)
      }
      for (const [key, row] of incoming) {
        agents.set(key, row)
        markObserved(row, at)
      }
      log('workRoute.agents', { workspace: workspaceId !== '', count: incoming.size, live: true })
    },

    agentEvent(event: WorkRouteAgentEvent, at: number = now()): void {
      const workspaceId = typeof event.workspaceId === 'string' ? event.workspaceId : ''
      const terminalId = typeof event.terminalId === 'string' && event.terminalId !== '' ? event.terminalId : null
      const paneKey = typeof event.paneKey === 'string' && event.paneKey !== '' ? event.paneKey : null
      const receivedAt = typeof event.receivedAt === 'number' && Number.isFinite(event.receivedAt) ? event.receivedAt : at
      const state = isLiveAgentState(event.mainAgent?.state) ? event.mainAgent.state : isLiveAgentState(event.state) ? event.state : 'done'
      const key = agentKey(terminalId, workspaceId, paneKey, `${event.title ?? ''}:${receivedAt}`)
      const previous = agents.get(key) ?? (terminalId ? agents.get(`term:${terminalId}`) ?? null : null) ?? (paneKey ? agentByPaneKey(paneKey) : null) ?? null
      const row: LiveAgentRow = {
        key,
        workspaceId: previous?.workspaceId || workspaceId,
        terminalId: terminalId ?? previous?.terminalId ?? null,
        paneKey: paneKey ?? previous?.paneKey ?? null,
        sessionId: typeof event.sessionId === 'string' && event.sessionId !== '' ? event.sessionId : previous?.sessionId ?? null,
        agent: previous?.agent ?? null,
        title: typeof event.title === 'string' ? event.title : previous?.title ?? null,
        taskTitle: previous?.taskTitle ?? null,
        state,
        stateStartedAt: typeof event.mainAgent?.stateStartedAt === 'number' && Number.isFinite(event.mainAgent.stateStartedAt) ? event.mainAgent.stateStartedAt : previous?.stateStartedAt ?? receivedAt,
        outcome: (event.mainAgent?.outcome as AgentOutcome | undefined) ?? previous?.outcome ?? null,
        observedAt: at,
        firstSeenAt: previous?.firstSeenAt ?? at,
        lastDeckTouchAt: previous?.lastDeckTouchAt ?? 0,
      }
      if (previous && previous.key !== key) agents.delete(previous.key)
      agents.set(key, row)
      if (row.workspaceId) liveAvailable.set(row.workspaceId, true)
      markObserved(row, at)
      log('workRoute.agentEvent', { state, hasTerminal: row.terminalId !== null })
    },

    async syncWorkspaces(list: readonly WorkRouteHostWorkspace[]): Promise<void> {
      const at = now()
      const seen = new Set<string>()
      for (const host of list) {
        if (typeof host?.id !== 'string' || host.id === '') continue
        seen.add(host.id)
        const previous = workspaces.get(host.id) ?? removedWorkspaces.get(host.id)?.row ?? null
        let rootKey = previous?.path === host.path ? previous.rootKey : null
        if (!rootKey && rootKeyOf && typeof host.path === 'string' && host.path !== '') {
          rootKey = await rootKeyOf(host.path).catch(() => null)
        }
        const row: WorkRouteWorkspaceRow = {
          id: host.id,
          name: typeof host.name === 'string' ? host.name : '',
          path: typeof host.path === 'string' ? host.path : '',
          branch: typeof host.branch === 'string' ? host.branch : null,
          projectId: typeof host.projectId === 'string' && host.projectId !== '' ? host.projectId : null,
          hostId: typeof host.hostId === 'string' ? host.hostId : null,
          kind: host.kind === 'worktree' ? 'worktree' : 'folder',
          rootKey,
        }
        workspaces.set(host.id, row)
        removedWorkspaces.delete(host.id)
        const link = worktreeLinks.get(host.id)
        if (link) {
          link.deleted = false
          link.projectId = row.projectId
          link.branch = row.branch ?? ''
        }
        // (d) Ticket Worktree 确定性命名：Agent 还没调用任何 deck_* 工具就先建立映射。
        const ticketKey = ticketKeyFromWorktreeName(row.name, row.branch)
        if (ticketKey) {
          worktreeLinks.set(host.id, {
            workspaceId: host.id,
            ticketKey,
            projectId: row.projectId,
            path: row.path,
            name: row.name,
            branch: row.branch ?? '',
            deleted: false,
            linkedAt: link?.ticketKey === ticketKey ? link.linkedAt : at,
          })
        } else if (link) {
          worktreeLinks.delete(host.id)
        }
      }
      for (const id of [...workspaces.keys()]) {
        if (!seen.has(id)) engine.removeWorkspace(id)
      }
    },

    removeWorkspace(workspaceId: string): void {
      const row = workspaces.get(workspaceId)
      if (!row) return
      const at = now()
      workspaces.delete(workspaceId)
      removedWorkspaces.set(workspaceId, { row, removedAt: at })
      const link = worktreeLinks.get(workspaceId)
      if (link) link.deleted = true
      for (const [key, live] of agents) if (live.workspaceId === workspaceId) agents.delete(key)
      liveAvailable.delete(workspaceId)
      log('workRoute.worktree', { removed: true })
    },

    touchDeck(terminalId: string | null, at: number = now()): void {
      if (!terminalId) return
      for (const row of agents.values()) {
        if (row.terminalId === terminalId) row.lastDeckTouchAt = at
      }
      for (const binding of bindings.values()) {
        if (binding.terminalId === terminalId) binding.lastActivityAt = at
      }
    },

    liveAvailable(workspaceId: string | null): boolean {
      return workspaceId !== null && liveAvailable.get(workspaceId) === true
    },

    agentsOf(workspaceId: string | null): LiveAgentRow[] {
      if (!workspaceId) return []
      return liveAgentsInWorkspace(workspaceId).map((row) => ({ ...row }))
    },

    async snapshot(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null }): Promise<WorkRouteSnapshotData> {
      let rootKey = typeof input.rootKey === 'string' ? input.rootKey : ''
      if (!rootKey && typeof input.cwd === 'string' && input.cwd.trim() !== '' && rootKeyOf) {
        rootKey = (await rootKeyOf(input.cwd.trim()).catch(() => null)) ?? ''
      }
      if (!rootKey && input.focusedWorkspaceId) {
        rootKey = rootKeyOfWorkspace(input.focusedWorkspaceId) ?? ''
      }
      const at = now()
      if (disposed || (!rootKey && !input.focusedWorkspaceId)) {
        return {
          at,
          workspaceId: null,
          workspaceName: '',
          rootKey,
          liveStatusAvailable: false,
          tickets: [],
          counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
          idleTerminals: [],
        }
      }
      const { focused, rows } = scopeOf(rootKey, input.focusedWorkspaceId)
      const loaded = rootKey ? await recordsForRoot(rootKey, focused?.id ?? null) : { records: [], readFailed: false, rootKeys: [] }
      const scopeIds = new Set(rows.map((row) => row.id))
      if (focused && !scopeIds.has(focused.id)) scopeIds.add(focused.id)
      if (input.focusedWorkspaceId) scopeIds.add(input.focusedWorkspaceId)
      const scopeRootKeys = new Set(loaded.rootKeys)
      if (rootKey) scopeRootKeys.add(rootKey)
      const live: LiveAgentRow[] = []
      for (const row of agents.values()) if (scopeIds.has(row.workspaceId)) live.push(row)
      const links: WorktreeLinkRow[] = []
      for (const link of worktreeLinks.values()) if (scopeIds.has(link.workspaceId)) links.push(link)
      const scopedBindings: WorkRouteBindingRow[] = []
      for (const b of bindings.values()) {
        if ((b.workspaceId && scopeIds.has(b.workspaceId)) || (b.rootKey && scopeRootKeys.has(b.rootKey))) {
          scopedBindings.push(b)
        }
      }
      // 未知（从未对账或对账失败）绝不谎报为「无人运行」：范围内每个工作区都必须对账成功才算可用。
      const focusedLive = focused ? liveAvailable.get(focused.id) === true : input.focusedWorkspaceId ? liveAvailable.get(input.focusedWorkspaceId) === true : true
      const scopeLive = rows.length === 0 ? focusedLive : rows.every((row) => liveAvailable.get(row.id) === true)
      const liveStatusAvailable = focusedLive && scopeLive
      const observed = new Map(observedSessionAt)
      const fused = sortFusedTickets(
        fuseWorkRoute({ now: at, records: loaded.records, bindings: scopedBindings, worktreeLinks: links, agents: live, observedSessionAt: observed }),
        focused?.id ?? input.focusedWorkspaceId ?? null,
      )
      const counts = countWorkRouteStates(fused)
      const idle = idleTerminalsOf(focused?.id ?? input.focusedWorkspaceId ?? null)
      const activeSessions = new Set(live.filter((row) => row.state !== 'done' && row.terminalId).map((row) => row.terminalId as string)).size
      const concurrentWorktrees = links.filter((link) => !link.deleted).length
      const data: WorkRouteSnapshotData = {
        at,
        workspaceId: focused?.id ?? input.focusedWorkspaceId ?? null,
        workspaceName: focused?.name ?? '',
        rootKey,
        liveStatusAvailable,
        tickets: fused.map(toSnapshotTicket),
        counts: { ...counts, activeSessions, idleTerminals: idle.length },
        idleTerminals: idle,
        concurrentWorktrees,
      }
      log('workRoute.snapshot', { tickets: fused.length, live: live.length, liveStatusAvailable })
      return data
    },

    async getTicketLiveBinding(workspaceId: string | null, rawTicketKey: string): Promise<TicketLiveBinding | null> {
      const ticketKey = normalizeWorkRouteTicketKey(rawTicketKey)
      if (!ticketKey) return null
      const rootKey = rootKeyOfWorkspace(workspaceId) ?? ''
      const snapshot = await engine.snapshot({ rootKey, focusedWorkspaceId: workspaceId })
      const ticket = snapshot.tickets.find((row) => row.ticketKey === ticketKey)
      if (!ticket || !ticket.live || ticket.terminalIds.length === 0) return null
      return {
        ticketKey,
        state: ticket.state,
        terminalId: ticket.terminalIds[0],
        workspaceId: ticket.workspaceIds[0] ?? workspaceId,
        since: ticket.lastActivityAt,
      }
    },

    listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[] {
      return idleTerminalsOf(workspaceId)
    },

    dispose(): void {
      disposed = true
    },
  }

  return engine
}
