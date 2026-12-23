/**
 * plugins/flowdeck/src/chat-registry.ts — Worker-private Chat & Resumable Session Registry.
 *
 * Privacy boundary:
 *   - Maps raw Orca `orcaSessionId` to deterministic opaque `chat_<sha256_12>` handles so
 *     raw `orcaSessionId` is NEVER exposed to panel, MCP, or structured audit logs.
 *   - Persists `<dataDir>/work-route/resumable-sessions.json` (0700/0600) with tombstones so
 *     unresumable terminal sessions are never resurrected across worker restarts.
 *   - Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import fsSync from 'node:fs'
import path from 'node:path'
import { stripOrcaSessionPrefix } from './orca-compat/session-actions.ts'
import type { WorkRouteLiveChat } from './orca-types.ts'
import { atomicWriteText } from './routing/atomic-fs.ts'

export const RESUMABLE_SESSIONS_FILENAME = 'resumable-sessions.json'

export function resumableSessionsPathForDataDir(dataDir: string): string {
  return path.join(dataDir, 'work-route', RESUMABLE_SESSIONS_FILENAME)
}

export interface ChatRegistryOptions {
  readonly persistPath?: string
  readonly dataDir?: string
}

export interface RegisteredChatRecord {
  readonly chatRef: string
  readonly orcaSessionId: string
  title: string
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  workspaceId: string
  workspaceName?: string
  paneKey?: string
  ticketKey?: string
  runId?: string
  failedOver?: boolean
  failedOverToChatRef?: string
  failedOverRunId?: string
  failedOverAt?: number
  updatedAt: number
}

export interface ResumableSessionRecord {
  readonly ticketKey: string
  readonly sessionId: string
  agent: string
  workspaceId: string
  updatedAt: number
  resumable: boolean
}

export function opaqueChatRefForSessionId(rawSessionId: string): string {
  const clean = stripOrcaSessionPrefix(rawSessionId)
  const hash12 = crypto.createHash('sha256').update(`flowdeck-chat:${clean}`, 'utf8').digest('hex').slice(0, 12)
  return `chat_${hash12}`
}

export interface ChatRegistry {
  registerChat(input: {
    orcaSessionId: string
    title?: string
    agent?: string | null
    state?: 'working' | 'blocked' | 'waiting' | 'done'
    workspaceId?: string
    workspaceName?: string
    paneKey?: string
    ticketKey?: string
    runId?: string
    updatedAt?: number
  }): RegisteredChatRecord
  resolveChatByRef(chatRef: string): RegisteredChatRecord | null
  resolveChatByTicket(ticketKey: string, workspaceId?: string | null): RegisteredChatRecord | null
  resolveChatByRun(runId: string): RegisteredChatRecord | null
  resolveChatByHandle(handle: string): RegisteredChatRecord | null
  bindChatToRun(chatRef: string, runId: string): void
  bindChatToTicket(chatRef: string, ticketKey: string): void
  markChatFailedOver(
    chatRef: string,
    opts?: { readonly toChatRef?: string; readonly runId?: string; readonly at?: number },
  ): RegisteredChatRecord | null
  listFailedOverChatsForRun(runId: string): RegisteredChatRecord[]
  listLiveChats(workspaceId?: string | null): WorkRouteLiveChat[]
  listAllChats(): RegisteredChatRecord[]
  recordResumableSession(input: {
    ticketKey: string
    sessionId: string
    agent: string
    workspaceId: string
    updatedAt?: number
  }): void
  getResumableSession(ticketKey: string): ResumableSessionRecord | null
  findResumableSessionBySessionId(sessionId: string): ResumableSessionRecord | null
  isSessionUnresumable(ticketKey: string, sessionId: string): boolean
  markSessionUnresumable(ticketKey: string, sessionId?: string): void
  attachPersistence(persistPath: string): void
  flushPersistence(): Promise<void>
  clear(): void
}

const MAX_CHAT_RECORDS = 256
const MAX_RESUMABLE_RECORDS = 256
const MAX_TOMBSTONE_SESSIONS_PER_TICKET = 32

interface PersistedResumableFile {
  version: 1
  records: Array<{
    ticketKey: string
    sessionId: string
    agent: string
    workspaceId: string
    updatedAt: number
    resumable: boolean
  }>
  tombstones?: Array<{
    ticketKey: string
    sessionId: string
  }>
}

function normalizeTicket(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const clean = raw.trim().replace(/^#/, '').toLowerCase()
  return clean || undefined
}

export function createChatRegistry(options?: ChatRegistryOptions): ChatRegistry {
  const byRef = new Map<string, RegisteredChatRecord>()
  const refBySessionId = new Map<string, string>()
  const refByRunId = new Map<string, string>()
  const resumableByTicket = new Map<string, ResumableSessionRecord>()
  const unresumableByTicket = new Map<string, Set<string>>()
  let persistPath: string | null = null
  let persistChain: Promise<void> = Promise.resolve()

  function addTombstone(normTicket: string, sid: string): void {
    if (!normTicket || !sid) return
    let set = unresumableByTicket.get(normTicket)
    if (!set) {
      set = new Set<string>()
      unresumableByTicket.set(normTicket, set)
    }
    set.add(sid)
    if (set.size > MAX_TOMBSTONE_SESSIONS_PER_TICKET) {
      const oldest = set.values().next().value
      if (oldest !== undefined) set.delete(oldest)
    }
  }

  function hasTombstone(normTicket: string, sid: string): boolean {
    if (!normTicket || !sid) return false
    if (unresumableByTicket.get(normTicket)?.has(sid)) return true
    const rec = resumableByTicket.get(normTicket)
    return Boolean(rec && rec.sessionId === sid && rec.resumable === false)
  }

  function loadPersistedSync(filePath: string): void {
    let raw: string
    try {
      raw = fsSync.readFileSync(filePath, 'utf8')
    } catch {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.tombstones)) {
      for (const item of obj.tombstones) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const norm = normalizeTicket(typeof rec.ticketKey === 'string' ? rec.ticketKey : undefined)
        const sid = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : ''
        if (norm && sid) addTombstone(norm, sid)
      }
    }
    if (Array.isArray(obj.records)) {
      for (const item of obj.records) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const norm = normalizeTicket(typeof rec.ticketKey === 'string' ? rec.ticketKey : undefined)
        const sid = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : ''
        const agent = typeof rec.agent === 'string' ? rec.agent.trim() : ''
        const wsId = typeof rec.workspaceId === 'string' ? rec.workspaceId.trim() : ''
        const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0
        const resumable = rec.resumable !== false
        if (!norm || !sid || !agent || !wsId) continue
        if (!resumable) addTombstone(norm, sid)
        const existing = resumableByTicket.get(norm)
        if (existing) {
          if (existing.sessionId === sid && !resumable) {
            existing.resumable = false
          } else if (updatedAt > existing.updatedAt && !hasTombstone(norm, sid)) {
            resumableByTicket.set(norm, {
              ticketKey: norm,
              sessionId: sid,
              agent,
              workspaceId: wsId,
              updatedAt,
              resumable: resumable && !hasTombstone(norm, sid),
            })
          }
          continue
        }
        resumableByTicket.set(norm, {
          ticketKey: norm,
          sessionId: sid,
          agent,
          workspaceId: wsId,
          updatedAt,
          resumable: resumable && !hasTombstone(norm, sid),
        })
      }
    }
    for (const [norm, rec] of resumableByTicket) {
      if (unresumableByTicket.get(norm)?.has(rec.sessionId)) {
        rec.resumable = false
      }
    }
  }

  function schedulePersist(): void {
    const targetPath = persistPath
    if (!targetPath) return
    const tombstones: Array<{ ticketKey: string; sessionId: string }> = []
    for (const [ticketKey, set] of unresumableByTicket) {
      for (const sessionId of set) {
        tombstones.push({ ticketKey, sessionId })
      }
    }
    const payload: PersistedResumableFile = {
      version: 1,
      records: [...resumableByTicket.values()].map((r) => ({
        ticketKey: r.ticketKey,
        sessionId: r.sessionId,
        agent: r.agent,
        workspaceId: r.workspaceId,
        updatedAt: r.updatedAt,
        resumable: r.resumable,
      })),
      ...(tombstones.length > 0 ? { tombstones } : {}),
    }
    const serialized = `${JSON.stringify(payload, null, 2)}\n`
    persistChain = persistChain
      .then(() => atomicWriteText(targetPath, serialized, { dirMode: 0o700, fileMode: 0o600 }))
      .catch(() => {
        // Persistence errors must never crash Worker runtime or leak sessionId in logs.
      })
  }

  function attachPersistence(filePath: string): void {
    const clean = typeof filePath === 'string' ? filePath.trim() : ''
    if (!clean || clean === persistPath) return
    const hadInMemory = resumableByTicket.size > 0 || unresumableByTicket.size > 0
    persistPath = clean
    loadPersistedSync(clean)
    if (hadInMemory) {
      schedulePersist()
    }
  }

  const initialPersistPath =
    (typeof options?.persistPath === 'string' && options.persistPath.trim() !== '' ? options.persistPath.trim() : '')
    || (typeof options?.dataDir === 'string' && options.dataDir.trim() !== ''
      ? resumableSessionsPathForDataDir(options.dataDir.trim())
      : '')
  if (initialPersistPath) {
    attachPersistence(initialPersistPath)
  }

  function pruneOldestChats(): void {
    if (byRef.size <= MAX_CHAT_RECORDS) return
    const sorted = [...byRef.values()].sort((a, b) => a.updatedAt - b.updatedAt)
    const toRemove = sorted.slice(0, byRef.size - MAX_CHAT_RECORDS)
    for (const rec of toRemove) {
      byRef.delete(rec.chatRef)
      refBySessionId.delete(rec.orcaSessionId)
      if (rec.runId && refByRunId.get(rec.runId) === rec.chatRef) {
        refByRunId.delete(rec.runId)
      }
    }
  }

  function registerChat(input: {
    orcaSessionId: string
    title?: string
    agent?: string | null
    state?: 'working' | 'blocked' | 'waiting' | 'done'
    workspaceId?: string
    workspaceName?: string
    paneKey?: string
    ticketKey?: string
    runId?: string
    updatedAt?: number
  }): RegisteredChatRecord {
    const cleanSessionId = stripOrcaSessionPrefix(input.orcaSessionId)
    const chatRef = opaqueChatRefForSessionId(cleanSessionId)
    const existing = byRef.get(chatRef)
    const normalizedTicket = normalizeTicket(input.ticketKey)
    const next: RegisteredChatRecord = {
      chatRef,
      orcaSessionId: cleanSessionId,
      title: (typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : existing?.title) ?? '',
      agent: input.agent !== undefined ? input.agent : (existing?.agent ?? null),
      state: input.state ?? existing?.state ?? 'done',
      workspaceId: (typeof input.workspaceId === 'string' && input.workspaceId.trim() !== '' ? input.workspaceId.trim() : existing?.workspaceId) ?? '',
      workspaceName: input.workspaceName ?? existing?.workspaceName,
      paneKey: input.paneKey ?? existing?.paneKey,
      ticketKey: normalizedTicket ?? existing?.ticketKey,
      runId: input.runId ?? existing?.runId,
      ...(existing?.failedOver ? { failedOver: existing.failedOver } : {}),
      ...(existing?.failedOverToChatRef ? { failedOverToChatRef: existing.failedOverToChatRef } : {}),
      ...(existing?.failedOverRunId ? { failedOverRunId: existing.failedOverRunId } : {}),
      ...(existing?.failedOverAt !== undefined ? { failedOverAt: existing.failedOverAt } : {}),
      updatedAt: typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : Date.now(),
    }
    byRef.set(chatRef, next)
    refBySessionId.set(cleanSessionId, chatRef)
    if (next.runId && !next.failedOver) refByRunId.set(next.runId, chatRef)
    pruneOldestChats()
    return next
  }

  function resolveChatByRef(chatRef: string): RegisteredChatRecord | null {
    const clean = chatRef.trim()
    if (!clean) return null
    return byRef.get(clean) ?? null
  }

  function resolveChatByTicket(ticketKey: string, workspaceId?: string | null): RegisteredChatRecord | null {
    const norm = normalizeTicket(ticketKey)
    if (!norm) return null
    const matches = [...byRef.values()]
      .filter((r) => r.ticketKey === norm && (!workspaceId || !r.workspaceId || r.workspaceId === workspaceId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return matches[0] ?? null
  }

  function resolveChatByRun(runId: string): RegisteredChatRecord | null {
    const clean = runId.trim()
    if (!clean) return null
    const ref = refByRunId.get(clean)
    if (ref) {
      const rec = byRef.get(ref)
      if (rec) return rec
    }
    const fallback = [...byRef.values()]
      .filter((r) => r.runId === clean)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return fallback[0] ?? null
  }

  function resolveChatByHandle(handle: string): RegisteredChatRecord | null {
    const clean = handle.trim()
    if (!clean) return null
    const stripped = stripOrcaSessionPrefix(clean)
    const directRef = refBySessionId.get(stripped)
    if (directRef) return byRef.get(directRef) ?? null
    for (const rec of byRef.values()) {
      if (rec.paneKey && (rec.paneKey === clean || rec.paneKey.includes(stripped))) {
        return rec
      }
      if (rec.orcaSessionId && (clean.includes(rec.orcaSessionId) || stripped === rec.orcaSessionId)) {
        return rec
      }
    }
    return null
  }

  function bindChatToRun(chatRef: string, runId: string): void {
    const rec = byRef.get(chatRef.trim())
    const cleanRun = runId.trim()
    if (!rec || !cleanRun || rec.failedOver) return
    rec.runId = cleanRun
    refByRunId.set(cleanRun, rec.chatRef)
  }

  function bindChatToTicket(chatRef: string, ticketKey: string): void {
    const rec = byRef.get(chatRef.trim())
    const norm = normalizeTicket(ticketKey)
    if (!rec || !norm) return
    rec.ticketKey = norm
  }

  function markChatFailedOver(
    chatRef: string,
    opts?: { readonly toChatRef?: string; readonly runId?: string; readonly at?: number },
  ): RegisteredChatRecord | null {
    const rec = byRef.get(chatRef.trim())
    if (!rec) return null
    const runId = (opts?.runId && opts.runId.trim()) || rec.runId || rec.failedOverRunId
    rec.failedOver = true
    rec.failedOverAt = typeof opts?.at === 'number' && Number.isFinite(opts.at) ? opts.at : Date.now()
    if (opts?.toChatRef && opts.toChatRef.trim()) {
      rec.failedOverToChatRef = opts.toChatRef.trim()
    }
    if (runId) {
      rec.failedOverRunId = runId
      if (refByRunId.get(runId) === rec.chatRef) {
        refByRunId.delete(runId)
      }
    }
    rec.runId = undefined
    return rec
  }

  function listFailedOverChatsForRun(runId: string): RegisteredChatRecord[] {
    const clean = runId.trim()
    if (!clean) return []
    return [...byRef.values()]
      .filter((r) => r.failedOver === true && r.failedOverRunId === clean)
      .sort((a, b) => (a.failedOverAt ?? a.updatedAt) - (b.failedOverAt ?? b.updatedAt))
  }

  function listLiveChats(workspaceId?: string | null): WorkRouteLiveChat[] {
    const out: WorkRouteLiveChat[] = []
    for (const rec of byRef.values()) {
      if (workspaceId && rec.workspaceId && rec.workspaceId !== workspaceId) continue
      out.push({
        chatRef: rec.chatRef,
        title: rec.title || (rec.ticketKey ? `#${rec.ticketKey}` : 'Orca Chat'),
        agent: rec.agent,
        state: rec.state,
        workspaceId: rec.workspaceId,
        ...(rec.workspaceName ? { workspaceName: rec.workspaceName } : {}),
        updatedAt: rec.updatedAt,
        ...(rec.ticketKey ? { ticketKey: rec.ticketKey } : {}),
        ...(rec.failedOver ? { failedOver: true, failedOverLabel: '已故障转移' as const } : {}),
      })
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt)
    return out
  }

  function recordResumableSession(input: {
    ticketKey: string
    sessionId: string
    agent: string
    workspaceId: string
    updatedAt?: number
  }): void {
    const norm = normalizeTicket(input.ticketKey)
    const sid = input.sessionId.trim()
    const agent = input.agent.trim()
    const wsId = input.workspaceId.trim()
    if (!norm || !sid || !agent || !wsId) return
    if (hasTombstone(norm, sid)) return
    const ts = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : Date.now()
    const existing = resumableByTicket.get(norm)
    if (
      existing
      && existing.sessionId === sid
      && existing.agent === agent
      && existing.workspaceId === wsId
      && existing.resumable === true
    ) {
      existing.updatedAt = Math.max(existing.updatedAt, ts)
      return
    }
    resumableByTicket.set(norm, {
      ticketKey: norm,
      sessionId: sid,
      agent,
      workspaceId: wsId,
      updatedAt: ts,
      resumable: true,
    })
    if (resumableByTicket.size > MAX_RESUMABLE_RECORDS) {
      const oldest = [...resumableByTicket.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0]
      if (oldest) resumableByTicket.delete(oldest.ticketKey)
    }
    schedulePersist()
  }

  function getResumableSession(ticketKey: string): ResumableSessionRecord | null {
    const norm = normalizeTicket(ticketKey)
    if (!norm) return null
    const rec = resumableByTicket.get(norm)
    if (!rec || !rec.resumable) return null
    if (hasTombstone(norm, rec.sessionId)) {
      rec.resumable = false
      return null
    }
    return rec
  }

  function findResumableSessionBySessionId(sessionId: string): ResumableSessionRecord | null {
    const sid = sessionId.trim()
    if (!sid) return null
    let best: ResumableSessionRecord | null = null
    for (const rec of resumableByTicket.values()) {
      if (rec.sessionId !== sid) continue
      if (!best || rec.updatedAt > best.updatedAt) best = rec
    }
    return best
  }

  function isSessionUnresumable(ticketKey: string, sessionId: string): boolean {
    const norm = normalizeTicket(ticketKey)
    const sid = sessionId.trim()
    if (!norm || !sid) return false
    return hasTombstone(norm, sid)
  }

  function markSessionUnresumable(ticketKey: string, sessionId?: string): void {
    const norm = normalizeTicket(ticketKey)
    if (!norm) return
    const rec = resumableByTicket.get(norm)
    const targetSid = (typeof sessionId === 'string' && sessionId.trim() !== '' ? sessionId.trim() : rec?.sessionId) ?? ''
    let changed = false
    if (targetSid && !unresumableByTicket.get(norm)?.has(targetSid)) {
      addTombstone(norm, targetSid)
      changed = true
    }
    if (rec && (!targetSid || rec.sessionId === targetSid) && rec.resumable !== false) {
      rec.resumable = false
      changed = true
    }
    if (changed) {
      schedulePersist()
    }
  }

  return {
    registerChat,
    resolveChatByRef,
    resolveChatByTicket,
    resolveChatByRun,
    resolveChatByHandle,
    bindChatToRun,
    bindChatToTicket,
    markChatFailedOver,
    listFailedOverChatsForRun,
    listLiveChats,
    listAllChats: () => [...byRef.values()],
    recordResumableSession,
    getResumableSession,
    findResumableSessionBySessionId,
    isSessionUnresumable,
    markSessionUnresumable,
    attachPersistence,
    flushPersistence: () => persistChain,
    clear(): void {
      byRef.clear()
      refBySessionId.clear()
      refByRunId.clear()
      resumableByTicket.clear()
      unresumableByTicket.clear()
    },
  }
}
