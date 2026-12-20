/**
 * plugins/flowdeck/src/status-bar.ts — Dual status bar items (`flowdeck-work` + `flowdeck-env`).
 *
 * Priority rules (spec §0.4, §4.4, ADR-0009 Q5=A):
 *   `flowdeck-work`:
 *     Pending Nav Hint (accent guide) >
 *     P0a: Pending Decision Gates (danger -> `workroute#gates`) >
 *     P0b: Active Cooldowns when `smartRoutingEffective !== false` (warning -> `routing#cooldowns`) >
 *     P1:  Blocked / Waiting live sessions (danger/warning -> `workroute#active`) >
 *     P2:  Running orchestration / working sessions (accent -> `workroute#active`) >
 *     P3:  Ready / static board counts (neutral/warning/danger -> `board`)
 *   Coexistence rule: when Pending Gate and Active Cooldown coexist, display P0a and list both
 *   counts in the tooltip; the moment Pending Gates drop to 0, immediately fall to P0b.
 *   When `smartRoutingEffective === false`, silently ignore the cooldown branch.
 *
 * Strictly zero `node:child_process` imports.
 */
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  NavigationIntentView,
  OrchestrationSnapshotData,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
  WorkRouteState,
} from './orca-types.ts'

export interface StatusBarCountsSnapshot {
  cwd: string | null
  workspaceName: string
  backendId: string | null
  ready: number
  bugs: number
  diagnostics: number
  checksPassed: number
  checksTotal: number
  degraded?: boolean
  skillsReady?: number
  skillsTotal?: number
  skillsIssueCount?: number
}

export interface WorkRouteUrgencyCounts {
  pendingGates: number
  blocked: number
  waiting: number
  working: number
  totalAttention: number
  totalActive: number
}

export type FlowDeckWorkPriority = 'hint' | 'P0a' | 'P0b' | 'P1' | 'P2' | 'P3'

export type StatusBarHost = Pick<OrcaWorkerApi, 'host'>
export type StatusBarLocale = 'zh' | 'en'
export type StatusBarItemId = 'flowdeck-work' | 'flowdeck-env'
export type StatusBarIcon = 'layers' | 'error' | 'warning' | 'activity' | 'check' | 'refresh'
export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const STATUS_BAR_TEXT_MAX_LENGTH = 64
export const STATUS_BAR_TOOLTIP_MAX_LENGTH = 256
export const ENV_HINT_TTL_MS = 15_000
const COUNT_PLAIN_LIMIT = 1e12
const PENDING_COORDINATOR_PREFIX = 'pending-coordinator:'

export interface StatusBarItemSpec {
  id: StatusBarItemId
  text: string
  icon: StatusBarIcon
  tone: StatusBarTone
  tooltip: string
  priority?: FlowDeckWorkPriority
  targetView?: NavigationIntentView
}

export interface StatusBarEnvHint {
  reason: string
}

export interface StatusBarWorkHint {
  label: string
  view?: string
}

export interface StatusBarFormatOptions {
  workRoute?: WorkRouteSnapshotData | null
  orchestration?: OrchestrationSnapshotData | null
  focusedWorkspaceId?: string | null
  smartRoutingEffective?: boolean
  activeCooldownCount?: number
  refreshing?: boolean
  envHint?: StatusBarEnvHint | null
  workHint?: StatusBarWorkHint | null
}

export type UrgentWorkRouteTicket = Pick<
  WorkRouteSnapshotTicket,
  'ticketKey' | 'state' | 'live' | 'workspaceIds' | 'terminalIds' | 'lastActivityAt'
>

const ACTIVE_SEVERITY_RANK: Readonly<Record<'blocked' | 'waiting' | 'working', number>> = Object.freeze({
  blocked: 3,
  waiting: 2,
  working: 1,
})

const URGENT_STATE_RANK: Readonly<Record<WorkRouteState, number>> = {
  blocked: 5,
  waiting: 4,
  working: 3,
  done: 2,
  stale: 1,
}

const BACKEND_LABELS: Readonly<Record<string, string>> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  gitea: 'Gitea',
  markdown: 'Markdown',
}

function normalizeTicketKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^#+/, '').trim().toLowerCase()
}

function maxActiveSeverity(
  a: 'blocked' | 'waiting' | 'working' | undefined,
  b: 'blocked' | 'waiting' | 'working',
): 'blocked' | 'waiting' | 'working' {
  if (!a) return b
  return ACTIVE_SEVERITY_RANK[b] > ACTIVE_SEVERITY_RANK[a] ? b : a
}

export function computeWorkRouteUrgencyCounts(
  workRoute: Pick<WorkRouteSnapshotData, 'tickets'> | null | undefined,
  orchestration: Pick<OrchestrationSnapshotData, 'available' | 'runs'> | null | undefined,
): WorkRouteUrgencyCounts {
  const byTicketKey = new Map<string, 'blocked' | 'waiting' | 'working'>()
  let keylessBlocked = 0
  let keylessWaiting = 0
  let keylessWorking = 0
  let pendingGates = 0

  const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : []
  for (const ticket of tickets) {
    if (!ticket || ticket.live !== true) continue
    const state = ticket.state
    if (state !== 'blocked' && state !== 'waiting' && state !== 'working') continue
    const key = normalizeTicketKey(ticket.ticketKey)
    if (key) {
      byTicketKey.set(key, maxActiveSeverity(byTicketKey.get(key), state))
    } else if (state === 'blocked') {
      keylessBlocked += 1
    } else if (state === 'waiting') {
      keylessWaiting += 1
    } else {
      keylessWorking += 1
    }
  }

  const runs = orchestration && orchestration.available !== false && Array.isArray(orchestration.runs)
    ? orchestration.runs
    : []
  for (const run of runs) {
    if (!run || run.legacy === true || run.runId.startsWith(PENDING_COORDINATOR_PREFIX)) continue
    for (const gate of run.gates ?? []) {
      if (gate && gate.status === 'pending') pendingGates += 1
    }
    for (const worker of run.workers ?? []) {
      if (!worker) continue
      const st = worker.state.trim().toLowerCase()
      const live = worker.liveness.trim().toLowerCase()
      const term = worker.terminalState.trim().toLowerCase()
      const wait = (worker.waitingOnHuman ?? '').trim().toLowerCase()
      let sev: 'blocked' | 'waiting' | 'working' | null = null
      if ((st === 'failed' || st === 'lost') && term !== 'released') sev = 'blocked'
      else if (wait === 'blocked') sev = 'blocked'
      else if (wait === 'waiting') sev = 'waiting'
      else if (live === 'live' || (st !== 'succeeded' && st !== 'failed' && st !== 'lost' && st !== 'done' && term === 'active')) sev = 'working'
      if (!sev) continue
      const key = normalizeTicketKey(worker.ticketKey)
      if (key) {
        byTicketKey.set(key, maxActiveSeverity(byTicketKey.get(key), sev))
      } else if (sev === 'blocked') {
        keylessBlocked += 1
      } else if (sev === 'waiting') {
        keylessWaiting += 1
      } else {
        keylessWorking += 1
      }
    }
  }

  let blocked = keylessBlocked
  let waiting = keylessWaiting
  let working = keylessWorking
  for (const sev of byTicketKey.values()) {
    if (sev === 'blocked') blocked += 1
    else if (sev === 'waiting') waiting += 1
    else working += 1
  }
  const totalAttention = pendingGates + blocked + waiting
  return {
    pendingGates,
    blocked,
    waiting,
    working,
    totalAttention,
    totalActive: totalAttention + working,
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function formatCount(value: number): string {
  if (value === 0) return '0'
  return value < COUNT_PLAIN_LIMIT ? String(value) : '∞'
}

function formatBackendLabel(backendId: unknown): string {
  if (typeof backendId !== 'string') return ''
  const trimmed = backendId.trim()
  if (!trimmed) return ''
  return BACKEND_LABELS[trimmed.toLowerCase()] ?? trimmed
}

export function truncateStatusBarText(text: string, maxLength: number = STATUS_BAR_TEXT_MAX_LENGTH): string {
  if (text.length <= maxLength) return text
  if (maxLength <= 1) return '…'.slice(0, Math.max(0, maxLength))
  let end = maxLength - 1
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return `${text.slice(0, end)}…`
}

export function pickMostUrgentTicket<T extends UrgentWorkRouteTicket>(
  tickets: readonly T[],
  focusedWorkspaceId: string | null,
  opts?: { requireTerminal?: boolean },
): T | null {
  const requireTerminal = opts?.requireTerminal === true
  let best: T | null = null
  let bestRank = -1
  let bestFocused = -1
  for (const ticket of tickets) {
    if (!ticket.live) continue
    if (ticket.state !== 'blocked' && ticket.state !== 'waiting' && ticket.state !== 'working') continue
    if (requireTerminal && ticket.terminalIds.length === 0) continue
    const rank = URGENT_STATE_RANK[ticket.state]
    const focused = focusedWorkspaceId !== null && ticket.workspaceIds.includes(focusedWorkspaceId) ? 1 : 0
    if (
      best === null
      || rank > bestRank
      || (rank === bestRank && focused > bestFocused)
      || (rank === bestRank && focused === bestFocused && ticket.lastActivityAt > best.lastActivityAt)
      || (rank === bestRank && focused === bestFocused && ticket.lastActivityAt === best.lastActivityAt && ticket.ticketKey < best.ticketKey)
    ) {
      best = ticket
      bestRank = rank
      bestFocused = focused
    }
  }
  return best
}

/**
 * Shared target-view resolver for `flowdeck-work` click & `flowdeck.open-status-target`:
 * strictly obeys `P0a (Gate) > P0b (Cooldown if smartRouting) > P1 (Blocked/Waiting) > P2 (Working) > P3 (Board)`.
 */
export function computeStatusBarTarget(options: {
  hasWorkspace: boolean
  workRoute?: WorkRouteSnapshotData | null
  orchestration?: OrchestrationSnapshotData | null
  smartRoutingEffective?: boolean
  activeCooldownCount?: number
}): { priority: FlowDeckWorkPriority; view: NavigationIntentView; urgency: WorkRouteUrgencyCounts; effectiveCooldowns: number } {
  const urgency = options.hasWorkspace
    ? computeWorkRouteUrgencyCounts(options.workRoute, options.orchestration)
    : { pendingGates: 0, blocked: 0, waiting: 0, working: 0, totalAttention: 0, totalActive: 0 }
  const effectiveCooldowns = options.smartRoutingEffective === false
    ? 0
    : toCount(options.activeCooldownCount)

  if (options.hasWorkspace && urgency.pendingGates > 0) {
    return { priority: 'P0a', view: 'workroute#gates', urgency, effectiveCooldowns }
  }
  if (effectiveCooldowns > 0) {
    return { priority: 'P0b', view: 'routing#cooldowns', urgency, effectiveCooldowns }
  }
  if (options.hasWorkspace && (urgency.blocked > 0 || urgency.waiting > 0)) {
    return { priority: 'P1', view: 'workroute#active', urgency, effectiveCooldowns }
  }
  if (options.hasWorkspace && urgency.working > 0) {
    return { priority: 'P2', view: 'workroute#active', urgency, effectiveCooldowns }
  }
  return { priority: 'P3', view: 'board', urgency, effectiveCooldowns }
}

function buildWorkTooltip(
  zh: boolean,
  hasWorkspace: boolean,
  workspaceName: string,
  ready: number,
  bugs: number,
  diagnostics: number,
  workRoute: WorkRouteSnapshotData | null,
  urgent: UrgentWorkRouteTicket | null,
  urgency: WorkRouteUrgencyCounts,
  effectiveCooldowns: number,
): string {
  const parts: string[] = [hasWorkspace ? (workspaceName || 'FlowDeck') : 'Orca FlowDeck']
  if (urgency.pendingGates > 0) {
    parts.push(zh ? `待裁决 ${formatCount(urgency.pendingGates)}` : `Pending gates ${formatCount(urgency.pendingGates)}`)
  }
  if (effectiveCooldowns > 0) {
    parts.push(zh ? `冷却 ${formatCount(effectiveCooldowns)}` : `Cooldowns ${formatCount(effectiveCooldowns)}`)
  }
  if (hasWorkspace && workRoute) {
    if (!workRoute.liveStatusAvailable) {
      parts.push(zh ? '实时状态未知' : 'Live status unavailable')
    } else if (urgent) {
      const stateLabel = zh
        ? urgent.state === 'blocked'
          ? '阻塞'
          : urgent.state === 'waiting'
            ? '待输入'
            : '运行中'
        : urgent.state
      parts.push(zh ? `当前 #${urgent.ticketKey} ${stateLabel}` : `Active #${urgent.ticketKey} ${stateLabel}`)
    }
  }
  if (urgency.blocked > 0 || urgency.waiting > 0 || urgency.working > 0) {
    parts.push(
      zh
        ? `阻塞 ${formatCount(urgency.blocked)} · 待输入 ${formatCount(urgency.waiting)} · 运行中 ${formatCount(urgency.working)}`
        : `blocked ${formatCount(urgency.blocked)} · waiting ${formatCount(urgency.waiting)} · working ${formatCount(urgency.working)}`,
    )
  }
  if (hasWorkspace) {
    parts.push(
      zh
        ? `可接 ${formatCount(ready)} · 故障 ${formatCount(bugs)} · 诊断 ${formatCount(diagnostics)}`
        : `Ready ${formatCount(ready)} · Bug ${formatCount(bugs)} · Triage ${formatCount(diagnostics)}`,
    )
  } else if (parts.length === 1) {
    return zh
      ? 'Orca FlowDeck — 点击定位当前最高优先级视图（待裁决 Gate / 冷却 / 阻塞 / 活跃运行态）'
      : 'Orca FlowDeck — Click to open the highest-priority target (gates / cooldowns / active work)'
  }
  return truncateStatusBarText(parts.join(' | '), STATUS_BAR_TOOLTIP_MAX_LENGTH)
}

function buildEnvTooltip(
  zh: boolean,
  hasWorkspace: boolean,
  backendLabel: string,
  checksPassed: number,
  checksTotal: number,
  skillsReady: number,
  skillsTotal: number,
  skillsIssueCount: number,
  degraded: boolean,
  refreshing: boolean,
  envHint: StatusBarEnvHint | null,
): string {
  if (refreshing) {
    return zh
      ? 'Orca FlowDeck — 正在刷新快照、路由状态与环境检查…'
      : 'Orca FlowDeck — Refreshing snapshot, routing state, and environment checks…'
  }
  if (envHint) {
    return truncateStatusBarText(
      zh
        ? `Orca FlowDeck — 命令失败：${envHint.reason}`
        : `Orca FlowDeck — Command failed: ${envHint.reason}`,
      STATUS_BAR_TOOLTIP_MAX_LENGTH,
    )
  }
  if (!hasWorkspace) {
    return zh
      ? 'Orca FlowDeck — 后端健康与技能投影状态，点击强制刷新快照与环境检查'
      : 'Orca FlowDeck — Backend health and skill projection status, click to refresh'
  }
  if (degraded) {
    return zh
      ? 'Orca FlowDeck — 快照降级或环境异常，点击重试刷新'
      : 'Orca FlowDeck — Snapshot degraded or auth failed, click to refresh'
  }
  const segs: string[] = ['Orca FlowDeck']
  if (backendLabel) segs.push(backendLabel)
  if (checksTotal > 0) {
    segs.push(zh ? `检查 ${formatCount(checksPassed)}/${formatCount(checksTotal)}` : `Checks ${formatCount(checksPassed)}/${formatCount(checksTotal)}`)
  } else {
    segs.push(zh ? '尚未运行检查' : 'Checks not run')
  }
  if (skillsTotal > 0) {
    segs.push(
      zh
        ? `技能 ${formatCount(skillsReady)}/${formatCount(skillsTotal)}${skillsIssueCount > 0 ? ` (${formatCount(skillsIssueCount)} 待处理)` : ''}`
        : `Skills ${formatCount(skillsReady)}/${formatCount(skillsTotal)}${skillsIssueCount > 0 ? ` (${formatCount(skillsIssueCount)} pending)` : ''}`,
    )
  }
  return truncateStatusBarText(segs.join(' · '), STATUS_BAR_TOOLTIP_MAX_LENGTH)
}

export function formatStatusBarItems(
  snapshot: StatusBarCountsSnapshot,
  locale: StatusBarLocale,
  options: StatusBarFormatOptions = {},
): StatusBarItemSpec[] {
  const source = asRecord(snapshot)
  const zh = locale !== 'en'
  const ready = toCount(source.ready)
  const bugs = toCount(source.bugs)
  const diagnostics = toCount(source.diagnostics)
  const checksPassed = toCount(source.checksPassed)
  const checksTotal = toCount(source.checksTotal)
  const skillsReady = toCount(source.skillsReady)
  const skillsTotal = toCount(source.skillsTotal)
  const skillsIssueCount = toCount(source.skillsIssueCount)
  const hasWorkspace = typeof source.cwd === 'string' && source.cwd.trim() !== ''
  const workspaceName = typeof source.workspaceName === 'string' && source.workspaceName.trim() !== ''
    ? source.workspaceName.trim()
    : ''
  const backendLabel = formatBackendLabel(source.backendId)
  const degraded = source.degraded === true

  const workRoute = options.workRoute ?? null
  const orchestration = options.orchestration ?? null
  const focusedWorkspaceId = options.focusedWorkspaceId ?? workRoute?.workspaceId ?? null
  const refreshing = options.refreshing === true
  const envHint = options.envHint ?? null
  const workHint = options.workHint ?? null

  const target = computeStatusBarTarget({
    hasWorkspace,
    workRoute,
    orchestration,
    smartRoutingEffective: options.smartRoutingEffective,
    activeCooldownCount: options.activeCooldownCount,
  })
  const { urgency, effectiveCooldowns } = target
  const urgent = hasWorkspace && workRoute ? pickMostUrgentTicket(workRoute.tickets, focusedWorkspaceId) : null

  // ---- flowdeck-work (Hint > P0a Gate > P0b Cooldown > P1 Blocked/Waiting > P2 Working > P3 Ready) ----
  let wrPriority: FlowDeckWorkPriority = target.priority
  let wrTargetView: NavigationIntentView = target.view
  let wrText = zh ? 'FlowDeck: 就绪' : 'FlowDeck: Ready'
  let wrIcon: StatusBarIcon = 'layers'
  let wrTone: StatusBarTone = 'neutral'
  let wrTooltip: string

  if (workHint) {
    wrPriority = 'hint'
    wrIcon = 'layers'
    wrTone = 'accent'
    wrText = zh ? `打开 FlowDeck · ${workHint.label}` : `Open FlowDeck · ${workHint.label}`
    wrTooltip = truncateStatusBarText(
      zh
        ? `Orca FlowDeck — 面板未响应，点击打开并跳转到${workHint.view ?? workHint.label}`
        : `Orca FlowDeck — Panel did not respond, click to open ${workHint.view ?? workHint.label}`,
      STATUS_BAR_TOOLTIP_MAX_LENGTH,
    )
  } else if (target.priority === 'P0a') {
    wrIcon = 'warning'
    wrTone = 'danger'
    const extraActive = urgency.totalActive - urgency.pendingGates
    if (effectiveCooldowns > 0) {
      wrText = zh
        ? `FlowDeck ${formatCount(urgency.pendingGates)} 待裁决 · ${formatCount(effectiveCooldowns)}冷却`
        : `FlowDeck ${formatCount(urgency.pendingGates)} ${urgency.pendingGates === 1 ? 'gate' : 'gates'} · ${formatCount(effectiveCooldowns)} cooled`
    } else if (extraActive > 0) {
      wrText = zh
        ? `FlowDeck ${formatCount(urgency.pendingGates)} 待裁决 · ${formatCount(urgency.totalActive)}活跃`
        : `FlowDeck ${formatCount(urgency.pendingGates)} ${urgency.pendingGates === 1 ? 'gate' : 'gates'} · ${formatCount(urgency.totalActive)} active`
    } else {
      wrText = zh
        ? `FlowDeck ${formatCount(urgency.pendingGates)} 待裁决`
        : `FlowDeck ${formatCount(urgency.pendingGates)} ${urgency.pendingGates === 1 ? 'gate' : 'gates'}`
    }
    wrTooltip = buildWorkTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency, effectiveCooldowns)
  } else if (target.priority === 'P0b') {
    wrIcon = 'warning'
    wrTone = 'warning'
    wrText = zh
      ? `FlowDeck 冷却(${formatCount(effectiveCooldowns)})`
      : `FlowDeck Cooled(${formatCount(effectiveCooldowns)})`
    wrTooltip = buildWorkTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency, effectiveCooldowns)
  } else if (target.priority === 'P1') {
    const activeCount = Math.max(1, urgency.totalActive, workRoute?.counts.activeSessions ?? 0)
    if (urgency.blocked > 0) {
      wrIcon = 'error'
      wrTone = 'danger'
      if (urgent?.state === 'blocked') {
        wrText = zh
          ? `FlowDeck #${urgent.ticketKey} 阻塞 · ${formatCount(activeCount)}运行`
          : `FlowDeck #${urgent.ticketKey} blocked · ${formatCount(activeCount)} active`
      } else {
        wrText = zh
          ? `FlowDeck ${formatCount(urgency.blocked)} 阻塞 · ${formatCount(activeCount)}运行`
          : `FlowDeck ${formatCount(urgency.blocked)} blocked · ${formatCount(activeCount)} active`
      }
    } else {
      wrIcon = 'warning'
      wrTone = 'warning'
      if (urgent?.state === 'waiting') {
        wrText = zh
          ? `FlowDeck #${urgent.ticketKey} 待输入 · ${formatCount(activeCount)}运行`
          : `FlowDeck #${urgent.ticketKey} waiting · ${formatCount(activeCount)} active`
      } else {
        wrText = zh
          ? `FlowDeck ${formatCount(urgency.waiting)} 待输入 · ${formatCount(activeCount)}运行`
          : `FlowDeck ${formatCount(urgency.waiting)} waiting · ${formatCount(activeCount)} active`
      }
    }
    wrTooltip = buildWorkTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency, effectiveCooldowns)
  } else if (target.priority === 'P2') {
    wrIcon = 'activity'
    wrTone = 'accent'
    if (urgent?.state === 'working') {
      wrText = zh
        ? `FlowDeck #${urgent.ticketKey} 运行中 · 可接 ${formatCount(ready)}`
        : `FlowDeck #${urgent.ticketKey} working · ${formatCount(ready)} ready`
    } else {
      wrText = zh
        ? `FlowDeck ${formatCount(urgency.working)} 运行中 · 可接 ${formatCount(ready)}`
        : `FlowDeck ${formatCount(urgency.working)} working · ${formatCount(ready)} ready`
    }
    wrTooltip = buildWorkTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, urgent, urgency, effectiveCooldowns)
  } else if (hasWorkspace) {
    wrIcon = 'layers'
    wrTone = bugs > 0 ? 'danger' : diagnostics > 0 ? 'warning' : 'neutral'
    wrText = zh
      ? `可接 ${formatCount(ready)} · 故障 ${formatCount(bugs)} · 诊断 ${formatCount(diagnostics)}`
      : `Ready ${formatCount(ready)} · Bug ${formatCount(bugs)} · Triage ${formatCount(diagnostics)}`
    wrTooltip = buildWorkTooltip(zh, hasWorkspace, workspaceName, ready, bugs, diagnostics, workRoute, null, urgency, effectiveCooldowns)
  } else {
    wrTooltip = buildWorkTooltip(zh, false, '', 0, 0, 0, null, null, urgency, effectiveCooldowns)
  }

  // ---- flowdeck-env (backend health + skill projection state) ----
  let envText = zh ? '环境 --' : 'Env --'
  let envIcon: StatusBarIcon = 'check'
  let envTone: StatusBarTone = 'neutral'

  if (refreshing) {
    envIcon = 'refresh'
    envTone = 'neutral'
    envText = zh ? '刷新中…' : 'Refreshing…'
  } else if (envHint) {
    envIcon = 'error'
    envTone = 'danger'
    envText = zh ? `命令失败 · ${envHint.reason}` : `Command failed · ${envHint.reason}`
  } else if (!hasWorkspace) {
    envIcon = 'check'
    envTone = 'neutral'
    envText = zh ? '环境 --' : 'Env --'
  } else if (degraded) {
    envIcon = 'error'
    envTone = 'danger'
    envText = zh ? '环境降级' : 'Env degraded'
  } else if (checksTotal > 0 && checksPassed < checksTotal) {
    envIcon = 'warning'
    envTone = 'warning'
    envText = zh
      ? `环境 ${formatCount(checksPassed)}/${formatCount(checksTotal)}`
      : `Env ${formatCount(checksPassed)}/${formatCount(checksTotal)}`
  } else if (skillsIssueCount > 0) {
    envIcon = 'warning'
    envTone = 'warning'
    envText = zh
      ? `${backendLabel ? `${backendLabel} · ` : ''}技能待同步`
      : `${backendLabel ? `${backendLabel} · ` : ''}Skills pending`
  } else if (checksTotal > 0 && checksPassed >= checksTotal) {
    envIcon = 'check'
    envTone = 'neutral'
    envText = backendLabel
      ? backendLabel
      : (zh ? `环境 ${formatCount(checksPassed)}/${formatCount(checksTotal)}` : `Env ${formatCount(checksPassed)}/${formatCount(checksTotal)}`)
  } else if (backendLabel) {
    envIcon = 'check'
    envTone = 'neutral'
    envText = backendLabel
  }

  const envTooltip = buildEnvTooltip(
    zh,
    hasWorkspace,
    backendLabel,
    checksPassed,
    checksTotal,
    skillsReady,
    skillsTotal,
    skillsIssueCount,
    degraded,
    refreshing,
    envHint,
  )

  return [
    {
      id: 'flowdeck-work',
      text: truncateStatusBarText(wrText, STATUS_BAR_TEXT_MAX_LENGTH),
      icon: wrIcon,
      tone: wrTone,
      tooltip: truncateStatusBarText(wrTooltip, STATUS_BAR_TOOLTIP_MAX_LENGTH),
      priority: wrPriority,
      targetView: wrTargetView,
    },
    {
      id: 'flowdeck-env',
      text: truncateStatusBarText(envText, STATUS_BAR_TEXT_MAX_LENGTH),
      icon: envIcon,
      tone: envTone,
      tooltip: truncateStatusBarText(envTooltip, STATUS_BAR_TOOLTIP_MAX_LENGTH),
    },
  ]
}

export async function syncStatusBar(
  orca: StatusBarHost,
  snapshot: StatusBarCountsSnapshot,
  locale: StatusBarLocale,
  options?: StatusBarFormatOptions,
): Promise<boolean> {
  if (!orca.host.has('statusBar.update')) return false
  let updated = true
  for (const item of formatStatusBarItems(snapshot, locale, options)) {
    try {
      await orca.host.call('statusBar.update', {
        id: item.id,
        text: item.text,
        icon: item.icon,
        tone: item.tone,
        tooltip: item.tooltip,
      })
    } catch {
      updated = false
    }
  }
  return updated
}

export interface EnvHintController {
  set(reason: { zh: string; en: string }, durationMs?: number): void
  clear(): void
  current(locale: StatusBarLocale): StatusBarEnvHint | null
  dispose(): void
}

export function createEnvHintController(onExpired: () => void, defaultTtlMs: number = ENV_HINT_TTL_MS): EnvHintController {
  let active: { zh: string; en: string } | null = null
  let timer: NodeJS.Timeout | undefined
  let disposed = false

  const cancelTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  return {
    set(reason: { zh: string; en: string }, durationMs?: number): void {
      if (disposed) return
      cancelTimer()
      active = { zh: reason.zh, en: reason.en }
      const ttl = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
        ? durationMs
        : defaultTtlMs
      timer = setTimeout(() => {
        timer = undefined
        active = null
        if (!disposed) onExpired()
      }, ttl)
      timer.unref?.()
    },
    clear(): void {
      cancelTimer()
      active = null
    },
    current(locale: StatusBarLocale): StatusBarEnvHint | null {
      if (!active) return null
      return { reason: locale === 'en' ? active.en : active.zh }
    },
    dispose(): void {
      disposed = true
      cancelTimer()
      active = null
    },
  }
}
