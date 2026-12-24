/**
 * deck/shell/work-route-fusion.ts —— WorkRoute 四源融合的纯函数层（spec §6.1 / §6.3 / §6.5）
 *
 * 输入是四个来源的只读切片：(a) 账本 v4 行、(b) 宿主智能体运行态、(c) hook 绑定表、(d) Ticket Worktree
 * 命名关联。输出统一的 5 态票据列表，排序与状态优先级是封闭规则：
 *
 *   blocked (5) > waiting (4) > working (3) > done (2) > stale (1)
 *   同级先当前聚焦工作区，再按 lastActivityAt 降序。
 *
 * 这一层不碰磁盘、不碰宿主、不认时间源（now 由调用方注入），所以可以在毫秒级被反复调用。
 * 活性匹配（哪条票据此刻真有会话）的规则：
 *   1. 账本行或绑定带的 terminalId / sessionKey 与存活智能体的 terminalId / sessionId 直接相等；
 *   2. Level 2 辅助关联：该工作区恰好 1 个「未被认领」的 working 智能体时挂上（correlation: single-active）；
 *      0 个或 ≥2 个绝不猜。
 * 宿主运行态不可用（agents.list 失败 / 远端离线）时 liveStatusAvailable = false：宁可标「未知」，绝不把
 * 「不知道」谎报成「没人在跑」。
 */
import type { WorkRouteLedgerRecord } from './work-route-ledger.js'

export type WorkRouteState = 'blocked' | 'waiting' | 'working' | 'done' | 'stale'
export type TerminalPresence = 'live' | 'exited' | 'worktree-only' | 'worktree-deleted'
export type LiveAgentState = 'working' | 'blocked' | 'waiting' | 'done'
export type AgentOutcome = 'success' | 'failure' | 'cancellation' | 'superseded' | 'interruption' | 'unconfirmed'

export const WORK_ROUTE_STATE_RANK: Readonly<Record<WorkRouteState, number>> = {
  blocked: 5,
  waiting: 4,
  working: 3,
  done: 2,
  stale: 1,
}

/** 在办窗口：超过就算陈旧（stale），默认折叠。 */
export const WORK_ROUTE_ACTIVE_WINDOW_MS = 86_400_000

export interface LiveAgentRow {
  /** terminalId || paneKey || title+stateStartedAt —— 同一终端的多次事件按这个键合并。 */
  key: string
  workspaceId: string
  terminalId: string | null
  paneKey: string | null
  sessionId: string | null
  agent: string | null
  title: string | null
  taskTitle: string | null
  state: LiveAgentState
  stateStartedAt: number
  outcome: AgentOutcome | null
  observedAt: number
  firstSeenAt: number
  lastDeckTouchAt: number
}

export type WorkRouteBindingSource = 'hook' | 'runtime-bind' | 'level1' | 'worktree' | 'session'

export interface WorkRouteBindingRow {
  ticketKey: string
  workspaceId: string | null
  terminalId: string | null
  sessionKey: string | null
  rootKey: string | null
  agent?: string
  title?: string
  boundAt: number
  lastActivityAt: number
  source: WorkRouteBindingSource
  correlation?: 'single-active'
}

export interface WorktreeLinkRow {
  workspaceId: string
  ticketKey: string
  projectId: string | null
  path: string
  name: string
  branch: string | null
  deleted: boolean
  linkedAt: number
}

export interface WorkRouteWorkspaceRow {
  id: string
  name: string
  path: string
  branch: string | null
  projectId: string | null
  hostId: string | null
  kind: 'worktree' | 'folder'
  rootKey: string | null
}

export interface FuseInput {
  now: number
  records: readonly WorkRouteLedgerRecord[]
  bindings: readonly WorkRouteBindingRow[]
  worktreeLinks: readonly WorktreeLinkRow[]
  agents: readonly LiveAgentRow[]
  /** ticketKey → 最近一次宿主观察到它与某个存活会话有关的时刻（宿主事件，不是账本写入）。 */
  observedSessionAt: ReadonlyMap<string, number>
  /** 24 h 在办窗口（测试可注入）。 */
  activeWindowMs?: number
}

export interface FusedTicket {
  ticketKey: string
  state: WorkRouteState
  presence: TerminalPresence
  lastActivityAt: number
  title?: string
  effortId?: string
  workspaceIds: string[]
  terminalIds: string[]
  /** 只放可读标题（会话标题 / 票标题），绝不放会话标识。 */
  sessionLabels: string[]
  sources: string[]
  outcome?: AgentOutcome
  worktreeDeleted: boolean
  live: boolean
  correlated: 'single-active' | null
  /** 仅当存在活跃账本记录且全部记录 `hasWork === false` 时可释放误报（Spec §6.4）。 */
  releasable: boolean
}

export const WORK_ROUTE_DISMISS_SESSION_KEY = 'orca-dismiss:ticket'

/** 同一 (sessionKey, ticketKey) 按时间顺序归并；最新一行是 release / dismiss 就整对消失，后续非空字段缺失时保留前序值（避免 report 覆盖 dispatch 的 title 等元数据）。 */
export function activeRecordPairs(records: readonly WorkRouteLedgerRecord[]): WorkRouteLedgerRecord[] {
  const ordered = records
    .map((row, idx) => ({ row, idx }))
    .sort((a, b) => a.row.ts - b.row.ts || a.idx - b.idx)
  const latest = new Map<string, WorkRouteLedgerRecord>()
  for (const { row } of ordered) {
    const id = row.sessionKey + '\u0000' + row.ticketKey
    if (row.kind === 'release' || row.kind === 'dismiss') {
      latest.delete(id)
      continue
    }
    const prev = latest.get(id)
    if (!prev) {
      latest.set(id, row)
      continue
    }
    const merged: WorkRouteLedgerRecord = { ...row }
    if (!merged.title && prev.title) merged.title = prev.title
    if (!merged.effortId && prev.effortId) merged.effortId = prev.effortId
    if (!merged.sessionLabel && prev.sessionLabel) merged.sessionLabel = prev.sessionLabel
    if (!merged.agent && prev.agent) merged.agent = prev.agent
    if (!merged.workspaceId && prev.workspaceId) merged.workspaceId = prev.workspaceId
    if (!merged.terminalId && prev.terminalId) merged.terminalId = prev.terminalId
    latest.set(id, merged)
  }
  return [...latest.values()]
}

function uniq(values: readonly (string | null | undefined)[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (!value) continue
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

export function agentSessionKeys(row: LiveAgentRow): string[] {
  return uniq([row.sessionId ? 'orca-session:' + row.sessionId : null, row.terminalId ? 'orca-term:' + row.terminalId : null])
}

function labelOfAgent(row: LiveAgentRow): string | null {
  return row.taskTitle || row.title || row.agent || null
}

export type UrgentTicketCandidate = Pick<
  FusedTicket,
  'ticketKey' | 'state' | 'live' | 'workspaceIds' | 'terminalIds' | 'lastActivityAt'
>

/** 排序：状态优先级降序 → 聚焦工作区优先 → lastActivityAt 降序 → ticketKey 升序（稳定）。 */
export function sortFusedTickets<T extends Pick<FusedTicket, 'ticketKey' | 'state' | 'workspaceIds' | 'lastActivityAt'>>(
  tickets: readonly T[],
  focusedWorkspaceId: string | null,
): T[] {
  return tickets.slice().sort((a, b) => {
    const rank = WORK_ROUTE_STATE_RANK[b.state] - WORK_ROUTE_STATE_RANK[a.state]
    if (rank !== 0) return rank
    const af = focusedWorkspaceId && a.workspaceIds.includes(focusedWorkspaceId) ? 1 : 0
    const bf = focusedWorkspaceId && b.workspaceIds.includes(focusedWorkspaceId) ? 1 : 0
    if (af !== bf) return bf - af
    if (a.lastActivityAt !== b.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return a.ticketKey < b.ticketKey ? -1 : a.ticketKey > b.ticketKey ? 1 : 0
  })
}

/**
 * 挑选规则（§3.8 AUD-06 / §3.9 / §7.1）：状态栏 `deck-workroute` 与命令 `focus-active-ticket`
 * 共用同一纯函数。仅在存活的活跃态（`blocked > waiting > working`，聚焦工作区优先）中挑选；
 * 没有活跃存活终端时返回 null。
 */
export function pickMostUrgentTicket<T extends UrgentTicketCandidate>(
  tickets: readonly T[],
  focusedWorkspaceId: string | null,
  opts?: { requireTerminal?: boolean },
): T | null {
  const requireTerminal = opts?.requireTerminal === true
  const eligible = tickets.filter((ticket) => {
    if (!ticket.live) return false
    if (ticket.state !== 'blocked' && ticket.state !== 'waiting' && ticket.state !== 'working') return false
    if (requireTerminal && ticket.terminalIds.length === 0) return false
    return true
  })
  if (eligible.length === 0) return null
  return sortFusedTickets(eligible, focusedWorkspaceId)[0] ?? null
}

export function fuseWorkRoute(input: FuseInput): FusedTicket[] {
  const now = input.now
  const window = input.activeWindowMs ?? WORK_ROUTE_ACTIVE_WINDOW_MS
  const pairs = activeRecordPairs(input.records)

  // 被认领的终端 / 会话：任何绑定或账本行（Level 1）直接指向的，都不再参与单活跃辅助关联。
  const claimedTerminalIds = new Set<string>()
  const claimedSessionKeys = new Set<string>()
  for (const binding of input.bindings) {
    if (binding.terminalId) claimedTerminalIds.add(binding.terminalId)
    if (binding.sessionKey) claimedSessionKeys.add(binding.sessionKey)
  }
  for (const row of pairs) {
    if (row.terminalId) claimedTerminalIds.add(row.terminalId)
    claimedSessionKeys.add(row.sessionKey)
  }

  const agentsByTerminal = new Map<string, LiveAgentRow>()
  const agentsBySession = new Map<string, LiveAgentRow>()
  for (const agent of input.agents) {
    if (agent.terminalId && !agentsByTerminal.has(agent.terminalId)) agentsByTerminal.set(agent.terminalId, agent)
    if (agent.sessionId && !agentsBySession.has(agent.sessionId)) agentsBySession.set(agent.sessionId, agent)
  }

  const linksByTicket = new Map<string, WorktreeLinkRow[]>()
  for (const link of input.worktreeLinks) {
    const list = linksByTicket.get(link.ticketKey) ?? []
    list.push(link)
    linksByTicket.set(link.ticketKey, list)
  }
  const bindingsByTicket = new Map<string, WorkRouteBindingRow[]>()
  for (const binding of input.bindings) {
    const list = bindingsByTicket.get(binding.ticketKey) ?? []
    list.push(binding)
    bindingsByTicket.set(binding.ticketKey, list)
  }

  const byTicket = new Map<string, WorkRouteLedgerRecord[]>()
  for (const row of pairs) {
    const list = byTicket.get(row.ticketKey) ?? []
    list.push(row)
    byTicket.set(row.ticketKey, list)
  }

  // 票级清理记录：最近一次 `kind === 'dismiss'` 的时间戳，用于隐藏无存活终端且无更新活动的陈旧/已删工作树条目。
  const dismissedAtByTicket = new Map<string, number>()
  for (const row of input.records) {
    if (row.kind === 'dismiss' && row.sessionKey === WORK_ROUTE_DISMISS_SESSION_KEY) {
      const prev = dismissedAtByTicket.get(row.ticketKey) ?? 0
      if (row.ts > prev) dismissedAtByTicket.set(row.ticketKey, row.ts)
    }
  }

  const ticketKeys = new Set<string>([...byTicket.keys(), ...linksByTicket.keys(), ...bindingsByTicket.keys()])

  // Pass 1：收集每张票的静态上下文与 Level 1 直接命中候选（带命中时间戳与是否专属 Ticket Worktree）。
  // 关键不变量：同一个存活会话（sessionKey / terminalId）历史上可能处理过多张票；当它再次进入 working 时，
  // 只能驱动它「最近一次处理的 1 张票」（或专属 Ticket Worktree 绑定的票），绝不能把历史上已办完的票一起翻成「运行中」。
  interface TicketPrep {
    ticketKey: string
    records: WorkRouteLedgerRecord[]
    bindings: WorkRouteBindingRow[]
    links: WorktreeLinkRow[]
    worktreeDeleted: boolean
    observedSession: boolean
    baseLastActivityAt: number
    dismissedAt: number
    directMatches: Map<string, { agent: LiveAgentRow; matchTs: number; dedicatedWorktree: boolean }>
    liveRows: Map<string, LiveAgentRow>
    correlated: 'single-active' | null
  }

  const preps = new Map<string, TicketPrep>()
  const bestOwnerByAgent = new Map<string, { ticketKey: string; matchTs: number; dedicatedWorktree: boolean }>()

  for (const ticketKey of ticketKeys) {
    const records = byTicket.get(ticketKey) ?? []
    const bindings = bindingsByTicket.get(ticketKey) ?? []
    const links = linksByTicket.get(ticketKey) ?? []
    const directMatches = new Map<string, { agent: LiveAgentRow; matchTs: number; dedicatedWorktree: boolean }>()

    const recordDirect = (agent: LiveAgentRow, matchTs: number, dedicatedWorktree: boolean): void => {
      const prev = directMatches.get(agent.key)
      if (!prev) {
        directMatches.set(agent.key, { agent, matchTs, dedicatedWorktree })
      } else {
        prev.matchTs = Math.max(prev.matchTs, matchTs)
        if (dedicatedWorktree) prev.dedicatedWorktree = true
      }
    }

    const tryMatch = (terminalId: string | null | undefined, sessionKey: string | null | undefined, matchTs: number): boolean => {
      let hit: LiveAgentRow | undefined
      if (terminalId) hit = agentsByTerminal.get(terminalId)
      if (!hit && sessionKey) {
        const direct = input.agents.find((agent) => agentSessionKeys(agent).includes(sessionKey))
        hit = direct ?? (sessionKey.startsWith('orca-session:') ? agentsBySession.get(sessionKey.slice('orca-session:'.length)) : undefined)
      }
      if (!hit) return false
      recordDirect(hit, matchTs, false)
      return true
    }

    for (const row of records) tryMatch(row.terminalId, row.sessionKey, row.ts)
    for (const binding of bindings) tryMatch(binding.terminalId, binding.sessionKey, binding.lastActivityAt)

    // (d) Ticket Worktree 确定性命名关联（§6.1(d)）：该 Worktree 专属于此票，即使尚未调用任何 deck_* 工具，
    // 也直接叠加该 Worktree 内存活的智能体（仅排除已被显式绑定到其它票的终端）。
    for (const link of links) {
      if (link.deleted) continue
      for (const agent of input.agents) {
        if (agent.workspaceId !== link.workspaceId) continue
        const claimedElsewhere =
          (agent.terminalId !== null &&
            claimedTerminalIds.has(agent.terminalId) &&
            !records.some((r) => r.terminalId === agent.terminalId) &&
            !bindings.some((b) => b.terminalId === agent.terminalId))
        if (claimedElsewhere) continue
        recordDirect(agent, link.linkedAt, true)
      }
    }

    for (const [agentKey, match] of directMatches) {
      const cur = bestOwnerByAgent.get(agentKey)
      const wins =
        !cur
        || (match.dedicatedWorktree && !cur.dedicatedWorktree)
        || (match.dedicatedWorktree === cur.dedicatedWorktree
          && (match.matchTs > cur.matchTs || (match.matchTs === cur.matchTs && ticketKey > cur.ticketKey)))
      if (wins) {
        bestOwnerByAgent.set(agentKey, {
          ticketKey,
          matchTs: match.matchTs,
          dedicatedWorktree: match.dedicatedWorktree,
        })
      }
    }

    const worktreeDeleted = links.some((link) => link.deleted)
    const recordActivity = records.reduce((max, row) => Math.max(max, row.ts), 0)
    const bindingActivity = bindings.reduce((max, row) => Math.max(max, row.lastActivityAt), 0)
    const linkActivity = links.reduce((max, link) => Math.max(max, link.linkedAt), 0)
    const observed = input.observedSessionAt.get(ticketKey) ?? 0
    // 「观察到过会话」只认宿主事件与派发回执；纯命名关联（worktree）与纯账本写入不算（§6.3 的 worktree-only）。
    const observedSession =
      observed > 0 || records.some((row) => row.kind === 'dispatch') || bindings.some((row) => row.source !== 'worktree')
    const baseLastActivityAt = Math.max(recordActivity, bindingActivity, linkActivity, observed)
    const dismissedAt = dismissedAtByTicket.get(ticketKey) ?? 0

    preps.set(ticketKey, {
      ticketKey,
      records,
      bindings,
      links,
      worktreeDeleted,
      observedSession,
      baseLastActivityAt,
      dismissedAt,
      directMatches,
      liveRows: new Map<string, LiveAgentRow>(),
      correlated: null,
    })
  }

  // Pass 2：按唯一归属分配 Level 1 存活会话，并记录已被占用的 agent.key
  const claimedAgentKeys = new Set<string>()
  for (const [agentKey, owner] of bestOwnerByAgent) {
    claimedAgentKeys.add(agentKey)
    const prep = preps.get(owner.ticketKey)
    const hit = prep?.directMatches.get(agentKey)
    if (prep && hit) {
      prep.liveRows.set(agentKey, hit.agent)
    }
  }

  // Pass 3：Level 2 辅助关联（严格 1 对 1）：
  // 某工作区恰好有 1 个未被认领的 working 智能体时，只关联到该工作区「最近 1 张未陈旧、未删除且无直接命中的工单」，
  // 绝不把 1 个活跃会话扇出到同工作区所有历史工单。
  const unclaimedWorkingByWs = new Map<string, LiveAgentRow[]>()
  for (const agent of input.agents) {
    if (agent.state !== 'working') continue
    if (claimedAgentKeys.has(agent.key)) continue
    if (agent.terminalId && claimedTerminalIds.has(agent.terminalId)) continue
    if (agent.sessionId && claimedSessionKeys.has('orca-session:' + agent.sessionId)) continue
    const list = unclaimedWorkingByWs.get(agent.workspaceId) ?? []
    list.push(agent)
    unclaimedWorkingByWs.set(agent.workspaceId, list)
  }

  for (const [workspaceId, wsAgents] of unclaimedWorkingByWs) {
    if (wsAgents.length !== 1) continue
    const soloAgent = wsAgents[0]!
    let bestPrep: TicketPrep | null = null
    for (const prep of preps.values()) {
      if (prep.liveRows.size > 0 || prep.worktreeDeleted) continue
      if (prep.dismissedAt > 0 && prep.baseLastActivityAt <= prep.dismissedAt) continue
      if (now - prep.baseLastActivityAt > window) continue
      const inWs =
        prep.records.some((r) => r.workspaceId === workspaceId)
        || prep.bindings.some((b) => b.workspaceId === workspaceId)
      if (!inWs) continue
      if (
        !bestPrep
        || prep.baseLastActivityAt > bestPrep.baseLastActivityAt
        || (prep.baseLastActivityAt === bestPrep.baseLastActivityAt && prep.ticketKey > bestPrep.ticketKey)
      ) {
        bestPrep = prep
      }
    }
    if (bestPrep) {
      bestPrep.liveRows.set(soloAgent.key, soloAgent)
      bestPrep.correlated = 'single-active'
    }
  }

  const out: FusedTicket[] = []

  for (const prep of preps.values()) {
    const { ticketKey, records, bindings, links, worktreeDeleted, observedSession, liveRows, correlated, dismissedAt } = prep
    let lastActivityAt = prep.baseLastActivityAt
    if (dismissedAt > 0 && liveRows.size === 0 && lastActivityAt <= dismissedAt) {
      continue
    }
    let state: WorkRouteState
    let presence: TerminalPresence
    let outcome: AgentOutcome | undefined

    if (liveRows.size > 0) {
      let best: WorkRouteState = 'done'
      for (const row of liveRows.values()) {
        lastActivityAt = Math.max(lastActivityAt, row.observedAt, row.stateStartedAt)
        if (row.outcome && row.state === 'done') outcome = row.outcome
        if (WORK_ROUTE_STATE_RANK[row.state] > WORK_ROUTE_STATE_RANK[best]) best = row.state
      }
      if (worktreeDeleted) {
        state = 'stale'
        presence = 'worktree-deleted'
      } else if (now - lastActivityAt > window) {
        // 存活但 done 超 24 h（§6.3：含存活 done 超 24h → stale）；working/blocked/waiting 永远算在办。
        if (best === 'done') {
          state = 'stale'
          presence = 'live'
        } else {
          state = best
          presence = 'live'
        }
      } else {
        state = best
        presence = 'live'
      }
    } else if (worktreeDeleted || now - lastActivityAt > window) {
      state = 'stale'
      presence = worktreeDeleted ? 'worktree-deleted' : observedSession ? 'exited' : 'worktree-only'
    } else {
      state = 'done'
      presence = observedSession ? 'exited' : 'worktree-only'
    }

    // 票面字段取最新一条带值的行。
    let title: string | undefined
    let effortId: string | undefined
    for (const row of records) {
      if (!title && row.title) title = row.title
      if (!effortId && row.effortId) effortId = row.effortId
    }

    const liveList = [...liveRows.values()].sort(
      (a, b) => WORK_ROUTE_STATE_RANK[b.state] - WORK_ROUTE_STATE_RANK[a.state] || b.observedAt - a.observedAt,
    )
    out.push({
      ticketKey,
      state,
      presence,
      lastActivityAt,
      title,
      effortId,
      workspaceIds: uniq([
        ...liveList.map((row) => row.workspaceId),
        ...links.map((row) => row.workspaceId),
        ...bindings.map((row) => row.workspaceId),
        ...records.map((row) => row.workspaceId),
      ]),
      terminalIds: uniq([
        ...liveList.map((row) => row.terminalId),
        ...bindings.map((row) => row.terminalId),
        ...records.map((row) => row.terminalId),
      ]),
      sessionLabels: uniq([...liveList.map(labelOfAgent), ...records.map((row) => row.sessionLabel), ...bindings.map((row) => row.title)]),
      sources: uniq(records.map((row) => row.source)),
      outcome,
      worktreeDeleted,
      live: liveRows.size > 0,
      correlated,
      releasable: records.length > 0 && records.every((row) => row.hasWork === false),
    })
  }

  return out
}

export interface WorkRouteCounts {
  blocked: number
  waiting: number
  working: number
  done: number
  stale: number
}

export function countWorkRouteStates(tickets: readonly FusedTicket[]): WorkRouteCounts {
  const counts: WorkRouteCounts = { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0 }
  for (const ticket of tickets) counts[ticket.state] += 1
  return counts
}
