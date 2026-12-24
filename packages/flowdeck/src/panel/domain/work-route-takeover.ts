/**
 * packages/flowdeck/src/panel/domain/work-route-takeover.ts
 *
 * Pure deterministic WorkRoute sync-scope, shared 4-view runtime visual mapping,
 * cross-view inline Takeover target resolver, and attention-stream classifier.
 * Zero DOM, zero Node built-ins, zero browser storage APIs.
 */
import type {
  CoordinatorFailoverSummary,
  WorkRouteSnapshotScope,
} from '../../../../../plugins/flowdeck/src/orca-types.ts'
import {
  isActiveWorkRouteTicket,
  normalizeTicketKey,
} from '../../shared/work-route-urgency.ts'
import type {
  PanelGateItem,
  PanelRunItem,
  PanelWorkRouteItem,
} from './routing-preview.ts'

export type RuntimeVisualKind = 'gate' | 'blocked' | 'waiting' | 'working' | 'done' | 'stale'

export interface RuntimeVisualSpec {
  readonly kind: RuntimeVisualKind
  readonly label: string
  readonly tone: 'danger' | 'warning' | 'info' | 'muted'
  readonly pulse: boolean
  readonly takeoverVerb: string
}

export type TakeoverTarget =
  | {
      readonly kind: 'gate'
      readonly ticketKey: string
      readonly gate: PanelGateItem
      readonly verb: '去裁决'
    }
  | {
      readonly kind: 'terminal'
      readonly ticketKey: string
      readonly item: PanelWorkRouteItem
      readonly terminalId: string
      readonly workspaceId?: string
      readonly verb: '去处理' | '去回复' | '切到终端'
    }
  | {
      readonly kind: 'chat'
      readonly ticketKey: string
      readonly item: PanelWorkRouteItem
      readonly workspaceId?: string
      readonly chatRef?: string
      readonly chatTitle?: string
      readonly verb: '去处理' | '去回复' | '打开会话'
    }
  | {
      readonly kind: 'resumable'
      readonly ticketKey: string
      readonly item: PanelWorkRouteItem
      readonly workspaceId?: string
      readonly verb: '恢复会话'
    }

export interface WorkRouteTakeoverInput {
  readonly tickets: readonly PanelWorkRouteItem[]
  readonly gates: readonly PanelGateItem[]
  readonly runs: readonly PanelRunItem[]
}

export interface AttentionWorkerEntry {
  readonly runId: string
  readonly runTitle: string
  readonly dispatchId: string
  readonly ticketKey?: string
  readonly state: string
  readonly liveness: string
  readonly terminalState: string
  readonly waitingOnHuman?: string
  readonly severity: 'blocked' | 'waiting'
}

/** Normalizes a workspace path for scope equality checks across trailing slashes and path separators. */
export function normalizeScopePath(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/\\/g, '/')
  if (!trimmed) return ''
  if (trimmed === '/') return '/'
  const noTrail = trimmed.replace(/\/+$/, '')
  if (/^[A-Za-z]:$/.test(noTrail)) return `${noTrail.toLowerCase()}/`
  return /^[A-Za-z]:\//.test(noTrail)
    ? `${noTrail[0]!.toLowerCase()}${noTrail.slice(1)}`
    : noTrail
}

/**
 * W2 scope acceptance rule:
 *   - Legacy Worker push without `scope` or `scope.cwd` is accepted.
 *   - Empty active panel path accepts incoming push.
 *   - Otherwise normalized `scope.cwd` must strictly match normalized `activeCwd`.
 */
export function shouldAcceptWorkRouteScope(
  activeCwd: string | null | undefined,
  scope?: WorkRouteSnapshotScope | null,
): boolean {
  if (!scope || !scope.cwd) return true
  const normActive = normalizeScopePath(activeCwd)
  if (!normActive) return true
  return normalizeScopePath(scope.cwd) === normActive
}

/** Formats WorkRoute header freshness text (`更新于 N 秒前`). */
export function formatSyncedAgo(syncedAt: number | null, now: number): string {
  if (typeof syncedAt !== 'number' || !Number.isFinite(syncedAt) || syncedAt <= 0) {
    return '尚未同步'
  }
  const sec = Math.max(0, Math.floor((now - syncedAt) / 1000))
  return `更新于 ${sec} 秒前`
}

/**
 * Shared 4-view runtime visual state mapping table (Spec §3.2 & #139 §3.3):
 *   - `gate`    -> 待裁决 · danger 6px pulse dot · 去裁决
 *   - `blocked` -> 阻塞 · danger 6px static dot · 去处理
 *   - `waiting` -> 待输入 · warning 6px static dot · 去回复
 *   - `working` -> 运行中 · info 6px pulse dot · 切到终端 / 打开会话 / 查看会话
 */
export function getRuntimeVisualState(
  kind: RuntimeVisualKind,
  opts?: { readonly surface?: 'Chat' | 'Terminal' },
): RuntimeVisualSpec {
  switch (kind) {
    case 'gate':
      return { kind: 'gate', label: '待裁决', tone: 'danger', pulse: true, takeoverVerb: '去裁决' }
    case 'blocked':
      return { kind: 'blocked', label: '阻塞', tone: 'danger', pulse: false, takeoverVerb: '去处理' }
    case 'waiting':
      return { kind: 'waiting', label: '待输入', tone: 'warning', pulse: false, takeoverVerb: '去回复' }
    case 'working': {
      const verb = opts?.surface === 'Terminal'
        ? '切到终端'
        : (opts?.surface === 'Chat' ? '打开会话' : '查看会话')
      return { kind: 'working', label: '运行中', tone: 'info', pulse: true, takeoverVerb: verb }
    }
    case 'stale':
      return { kind: 'stale', label: '已过期', tone: 'muted', pulse: false, takeoverVerb: '' }
    case 'done':
      return { kind: 'done', label: '已结束', tone: 'muted', pulse: false, takeoverVerb: '' }
  }
}

export function isNonLegacyPendingGate(
  gate: PanelGateItem,
  runs: readonly PanelRunItem[],
): boolean {
  if (gate.status !== 'pending') return false
  if (gate.runId && gate.runId.startsWith('pending-coordinator:')) return false
  const run = runs.find((r) => r.id === gate.runId)
  return !(run && run.legacy === true)
}

/**
 * Resolves the shared runtime visual badge for a ticket across Board / Map V2 / Detail.
 * Returns `null` if the ticket has neither a pending non-legacy Gate nor an active live session.
 */
export function getTicketRuntimeVisual(
  ticketKey: string,
  workroute: WorkRouteTakeoverInput,
): RuntimeVisualSpec | null {
  const norm = normalizeTicketKey(ticketKey)
  if (!norm) return null
  const pendingGate = workroute.gates.find(
    (g) => isNonLegacyPendingGate(g, workroute.runs) && normalizeTicketKey(g.ticketKey) === norm,
  )
  if (pendingGate) return getRuntimeVisualState('gate')

  const liveItem = workroute.tickets.find(
    (t) => isActiveWorkRouteTicket(t) && normalizeTicketKey(t.key) === norm,
  )
  if (!liveItem) return null
  return getRuntimeVisualState(liveItem.state, { surface: liveItem.surface })
}

/**
 * Pure cross-view Takeover target resolver (#139 §3.1, fixed priority):
 *   1. Pending non-legacy Decision Gate
 *   2. Active Terminal Session (`live === true`, `surface === 'Terminal'`, has `terminalId`)
 *   3. Active Chat Session (`live === true`, `surface === 'Chat'` or no `terminalId`)
 *   4. Resumable exited session (`!active && resumable === true`)
 *   5. `null` (no takeover button rendered)
 */
export function resolveTakeoverTarget(
  ticketKey: string,
  workroute: WorkRouteTakeoverInput,
): TakeoverTarget | null {
  const norm = normalizeTicketKey(ticketKey)
  if (!norm) return null

  const pendingGate = workroute.gates.find(
    (g) => isNonLegacyPendingGate(g, workroute.runs) && normalizeTicketKey(g.ticketKey) === norm,
  )
  if (pendingGate) {
    return {
      kind: 'gate',
      ticketKey,
      gate: pendingGate,
      verb: '去裁决',
    }
  }

  const matchingTickets = workroute.tickets.filter((t) => normalizeTicketKey(t.key) === norm)
  const activeTerminal = matchingTickets.find(
    (t) => isActiveWorkRouteTicket(t) && t.surface === 'Terminal' && Boolean(t.terminalId),
  )
  if (activeTerminal && activeTerminal.terminalId) {
    const verb: '去处理' | '去回复' | '切到终端' =
      activeTerminal.state === 'blocked'
        ? '去处理'
        : (activeTerminal.state === 'waiting' ? '去回复' : '切到终端')
    return {
      kind: 'terminal',
      ticketKey: activeTerminal.key,
      item: activeTerminal,
      terminalId: activeTerminal.terminalId,
      workspaceId: activeTerminal.workspaceId,
      verb,
    }
  }

  const activeChat = matchingTickets.find((t) => isActiveWorkRouteTicket(t))
  if (activeChat) {
    const verb: '去处理' | '去回复' | '打开会话' =
      activeChat.state === 'blocked'
        ? '去处理'
        : (activeChat.state === 'waiting' ? '去回复' : '打开会话')
    return {
      kind: 'chat',
      ticketKey: activeChat.key,
      item: activeChat,
      workspaceId: activeChat.workspaceId,
      chatRef: activeChat.chatRef,
      chatTitle: activeChat.chatTitle || activeChat.title,
      verb,
    }
  }

  const resumable = matchingTickets.find((t) => !isActiveWorkRouteTicket(t) && t.resumable === true)
  if (resumable) {
    return {
      kind: 'resumable',
      ticketKey: resumable.key,
      item: resumable,
      workspaceId: resumable.workspaceId,
      verb: '恢复会话',
    }
  }

  return null
}

/**
 * Extracts non-legacy orchestration workers that need human attention (`blocked` or `waiting`)
 * and are not already covered by an active blocked/waiting ticket card (deduped by ticketKey).
 */
export function selectAttentionWorkers(
  runs: readonly PanelRunItem[],
  shownTicketKeys: ReadonlySet<string>,
): AttentionWorkerEntry[] {
  const out: AttentionWorkerEntry[] = []
  const seenKeys = new Set<string>(shownTicketKeys)

  for (const run of runs) {
    if (!run || run.legacy === true || run.id.startsWith('pending-coordinator:')) continue
    for (const w of run.workers || []) {
      const state = String(w.state || '').trim().toLowerCase()
      const terminalState = String(w.terminalState || '').trim().toLowerCase()
      const waiting = String(w.waitingOnHuman || '').trim().toLowerCase()

      let severity: 'blocked' | 'waiting' | null = null
      if ((state === 'failed' || state === 'lost') && terminalState !== 'released') {
        severity = 'blocked'
      } else if (waiting === 'blocked') {
        severity = 'blocked'
      } else if (waiting === 'waiting') {
        severity = 'waiting'
      }
      if (!severity) continue

      const norm = normalizeTicketKey(w.ticketKey)
      if (norm) {
        if (seenKeys.has(norm)) continue
        seenKeys.add(norm)
      }
      out.push({
        runId: run.id,
        runTitle: run.title,
        dispatchId: w.dispatchId,
        ticketKey: w.ticketKey,
        state: w.state,
        liveness: w.liveness,
        terminalState: w.terminalState,
        waitingOnHuman: w.waitingOnHuman,
        severity,
      })
    }
  }
  return out
}

/** Canonical one-line status heading shared by WorkRoute run banners and coordinator attention cards. */
export function formatCoordinatorFailoverHeading(cf: CoordinatorFailoverSummary): string {
  return cf.state === 'succeeded'
    ? `协调者已故障转移（第 ${cf.generation} 代${cf.fromAgent && cf.toAgent ? `：${cf.fromAgent} → ${cf.toAgent}` : ''}）`
    : cf.state === 'chain_exhausted'
      ? '协调者备用链已用尽'
      : cf.state === 'successor_start_failed'
        ? '接替者没有启动'
        : cf.state === 'pinned_blocked'
          ? '协调者引擎已钉住（未自动转移）'
          : '协调者上一轮异常（原因未确认，未自动转移）'
}
