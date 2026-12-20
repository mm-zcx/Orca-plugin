/**
 * plugins/flowdeck/src/flowdeck-log.ts — Slim structured audit event log (`<dataDir>/logs/flowdeck.ndjson`).
 *
 * Spec §2.2 & §8.2:
 *   - Persists 8 low-volume routing & failover event classes only:
 *       plan_created, quick_dispatch, quick_dispatch_failed, failover_switched,
 *       cooldown_set, cooldown_cleared, cooldown_auto_healed, config_updated
 *   - Rotation: 2 MiB active file x 3 archived files (`flowdeck.archive.<epochMs>.ndjson`).
 *   - Privacy redaction: NEVER writes `orcaSessionId`, raw session IDs, tokens, or secrets.
 *   - Strictly zero `node:child_process` imports.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { enqueueFileTx, renameWithRetry } from './routing/atomic-fs.ts'

export const MAX_LOG_BYTES = 2 * 1024 * 1024
export const MAX_ARCHIVES = 3
export const TAIL_CHUNK_BYTES = 16 * 1024
export const LOGS_SUBDIR = 'logs'
export const FLOWDECK_LOG_FILENAME = 'flowdeck.ndjson'

export type FlowDeckAuditEventType =
  | 'plan_created'
  | 'quick_dispatch'
  | 'quick_dispatch_failed'
  | 'failover_switched'
  | 'cooldown_set'
  | 'cooldown_cleared'
  | 'cooldown_auto_healed'
  | 'config_updated'

export const FLOWDECK_AUDIT_EVENT_TYPES: ReadonlySet<string> = Object.freeze(
  new Set<FlowDeckAuditEventType>([
    'plan_created',
    'quick_dispatch',
    'quick_dispatch_failed',
    'failover_switched',
    'cooldown_set',
    'cooldown_cleared',
    'cooldown_auto_healed',
    'config_updated',
  ]),
)

export interface FlowDeckAuditEventInput {
  readonly event: FlowDeckAuditEventType | string
  readonly t?: string
  readonly [key: string]: unknown
}

export interface FlowDeckAuditRecord {
  readonly t: string
  readonly event: FlowDeckAuditEventType
  readonly [key: string]: unknown
}

export interface FlowDeckLogMeta {
  readonly exists: boolean
  readonly size: number
  readonly inode: number | null
  readonly mtimeMs: number
}

export interface FlowDeckEventStats {
  readonly planCreatedCount: number
  readonly quickDispatchCount: number
  readonly quickDispatchFailedCount: number
  readonly failoverSwitchedCount: number
  readonly cooldownSetCount: number
  readonly cooldownClearedCount: number
  readonly cooldownAutoHealedCount: number
  readonly configUpdatedCount: number
  readonly recentEvents: FlowDeckAuditRecord[]
}

const ARCHIVE_NAME_RE = /^flowdeck\.archive\.(\d+)(?:-(\d+))?\.ndjson$/
const TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const ensuredDirs = new Set<string>()

const FORBIDDEN_LOG_KEY_RE =
  /^(?:orcasessionid|orca_session_id|sessionid|session_id|spawntoken|spawn_token|token|accesstoken|access_token|refreshtoken|refresh_token|secret|password|passwd|apikey|api_key|authorization|cookie|privatekey|private_key|credential|credentials|pairingcode|pairing_code)$/i

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /\b(?:orca_session_id|orca-term|orca-mcp|structworker|structured-agent-session-):?[A-Za-z0-9._-]{4,}/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|sk|xoxb|xoxp|AIza)_[A-Za-z0-9._-]{6,}/gi,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,'";]{6,}/gi,
]

function normalizeDirKey(dir: string): string {
  const resolved = path.resolve(dir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function getFlowDeckLogsDir(dataDir: string): string {
  return path.join(dataDir, LOGS_SUBDIR)
}

export function getFlowDeckLogPath(dataDir: string): string {
  return path.join(getFlowDeckLogsDir(dataDir), FLOWDECK_LOG_FILENAME)
}

export function isAllowedFlowDeckAuditEvent(eventType: unknown): eventType is FlowDeckAuditEventType {
  return typeof eventType === 'string' && FLOWDECK_AUDIT_EVENT_TYPES.has(eventType)
}

function scrubSensitiveString(text: string): string {
  let out = text
  for (const re of SENSITIVE_TEXT_PATTERNS) {
    out = out.replace(re, '[REDACTED]')
  }
  return out
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return scrubSensitiveString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue
      if (FORBIDDEN_LOG_KEY_RE.test(key)) continue
      out[key] = sanitizeValue(val, depth + 1)
    }
    return out
  }
  return String(value)
}

/** Strips forbidden secret / session-ID keys and scrubs embedded secret tokens from a log payload. */
export function sanitizeLogRecord(record: Record<string, unknown>): Record<string, unknown> {
  return sanitizeValue(record, 0) as Record<string, unknown>
}

async function ensureLogsDir(logsDir: string, force = false): Promise<void> {
  const key = normalizeDirKey(logsDir)
  if (!force && ensuredDirs.has(key)) return
  await fs.mkdir(logsDir, { recursive: true, mode: 0o700 })
  ensuredDirs.add(key)
}

function parseArchiveName(name: string): { name: string; epochMs: number; seq: number } | null {
  const m = ARCHIVE_NAME_RE.exec(name)
  if (!m) return null
  return {
    name,
    epochMs: Number(m[1]),
    seq: m[2] ? Number(m[2]) : 0,
  }
}

async function listArchivesNewestFirst(logsDir: string): Promise<Array<{ name: string; epochMs: number; seq: number }>> {
  let names: string[]
  try {
    names = await fs.readdir(logsDir)
  } catch {
    return []
  }
  const parsed: Array<{ name: string; epochMs: number; seq: number }> = []
  for (const name of names) {
    const info = parseArchiveName(name)
    if (info) parsed.push(info)
  }
  parsed.sort((a, b) => (b.epochMs - a.epochMs) || (b.seq - a.seq))
  return parsed
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

async function pickArchivePath(logsDir: string): Promise<string> {
  const epochMs = Date.now()
  const base = path.join(logsDir, `flowdeck.archive.${epochMs}.ndjson`)
  if (!(await fileExists(base))) return base
  for (let seq = 1; seq <= 1000; seq += 1) {
    const candidate = path.join(logsDir, `flowdeck.archive.${epochMs}-${seq}.ndjson`)
    if (!(await fileExists(candidate))) return candidate
  }
  return path.join(logsDir, `flowdeck.archive.${epochMs}-${process.hrtime.bigint()}.ndjson`)
}

async function pruneOldArchives(logsDir: string, maxArchives: number): Promise<void> {
  if (!Number.isInteger(maxArchives) || maxArchives < 0) return
  const archives = await listArchivesNewestFirst(logsDir)
  if (archives.length <= maxArchives) return
  const stale = archives.slice(maxArchives)
  await Promise.all(
    stale.map((item) => fs.rm(path.join(logsDir, item.name), { force: true }).catch(() => {})),
  )
}

async function appendLineSafe(logsDir: string, logPath: string, line: string): Promise<void> {
  const delays = [10, 20, 30]
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await fs.appendFile(logPath, line, { encoding: 'utf8', mode: 0o600 })
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        ensuredDirs.delete(normalizeDirKey(logsDir))
        await ensureLogsDir(logsDir, true)
        continue
      }
      if (code && TRANSIENT_CODES.has(code) && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]))
        continue
      }
      throw err
    }
  }
}

export async function appendFlowDeckEvent(
  dataDir: string,
  event: FlowDeckAuditEventInput,
  options: {
    readonly maxLogBytes?: number
    readonly maxArchives?: number
    readonly rotate?: boolean
  } = {},
): Promise<boolean> {
  if (!dataDir || !event || typeof event !== 'object') return false
  const eventType = typeof event.event === 'string' ? event.event.trim() : ''
  if (!isAllowedFlowDeckAuditEvent(eventType)) {
    return false
  }

  const maxLogBytes = options.maxLogBytes ?? MAX_LOG_BYTES
  const maxArchives = options.maxArchives ?? MAX_ARCHIVES
  const rotate = options.rotate ?? true

  const { t, ...fields } = event
  const sanitizedFields = sanitizeLogRecord(fields)
  const record: FlowDeckAuditRecord = {
    ...sanitizedFields,
    t: typeof t === 'string' && t ? t : new Date().toISOString(),
    event: eventType,
  }
  const line = `${JSON.stringify(record)}\n`
  const lineBytes = Buffer.byteLength(line, 'utf8')
  const logsDir = getFlowDeckLogsDir(dataDir)
  const logPath = getFlowDeckLogPath(dataDir)

  await ensureLogsDir(logsDir)

  await enqueueFileTx(logPath, async () => {
    if (rotate && Number.isFinite(maxLogBytes) && maxLogBytes >= 0) {
      try {
        const st = await fs.stat(logPath)
        if (st.size > 0 && (st.size >= maxLogBytes || st.size + lineBytes > maxLogBytes)) {
          const archivePath = await pickArchivePath(logsDir)
          await renameWithRetry(logPath, archivePath)
          await pruneOldArchives(logsDir, maxArchives).catch(() => {})
        }
      } catch {
        // Fail-open: skip rotation on ENOENT or transient contention and append directly.
      }
    }
    await appendLineSafe(logsDir, logPath, line)
  })

  return true
}

function tryParseJsonLine(lineBuf: Buffer): FlowDeckAuditRecord | null {
  if (!lineBuf || lineBuf.length === 0) return null
  const text = lineBuf.toString('utf8').trim()
  if (!text) return null
  try {
    const obj = JSON.parse(text) as Record<string, unknown>
    if (obj && typeof obj === 'object' && !Array.isArray(obj) && isAllowedFlowDeckAuditEvent(obj.event)) {
      return obj as FlowDeckAuditRecord
    }
  } catch {
    // Ignore malformed lines
  }
  return null
}

async function tailReadNdjsonFile(filePath: string, targetLimit: number): Promise<FlowDeckAuditRecord[]> {
  let fh: fs.FileHandle
  try {
    fh = await fs.open(filePath, 'r')
  } catch {
    return []
  }

  try {
    const st = await fh.stat()
    if (st.size <= 0) return []

    let position = st.size
    let carry: Buffer = Buffer.alloc(0)
    const collectedReverse: FlowDeckAuditRecord[] = []

    while (position > 0 && collectedReverse.length < targetLimit) {
      const readSize = Math.min(TAIL_CHUNK_BYTES, position)
      position -= readSize
      const chunkBuf = Buffer.allocUnsafe(readSize)
      const { bytesRead } = await fh.read(chunkBuf, 0, readSize, position)
      const chunk = bytesRead === readSize ? chunkBuf : chunkBuf.subarray(0, bytesRead)
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk

      let nextCarry: Buffer = Buffer.alloc(0)
      let end = combined.length
      while (end > 0 && collectedReverse.length < targetLimit) {
        const nlIdx = combined.lastIndexOf(0x0a, end - 1)
        if (nlIdx === -1) {
          nextCarry = Buffer.from(combined.subarray(0, end))
          break
        }
        const lineBuf = combined.subarray(nlIdx + 1, end)
        const parsed = tryParseJsonLine(lineBuf)
        if (parsed) {
          collectedReverse.push(parsed)
        }
        end = nlIdx
      }
      carry = nextCarry
    }

    if (position === 0 && carry.length > 0 && collectedReverse.length < targetLimit) {
      const parsed = tryParseJsonLine(carry)
      if (parsed) {
        collectedReverse.push(parsed)
      }
    }

    collectedReverse.reverse()
    return collectedReverse
  } finally {
    await fh.close().catch(() => {})
  }
}

export async function readFlowDeckLogMeta(dataDir: string): Promise<FlowDeckLogMeta> {
  const logPath = getFlowDeckLogPath(dataDir)
  try {
    const st = await fs.stat(logPath)
    return {
      exists: true,
      size: st.size,
      inode: typeof st.ino === 'number' ? st.ino : null,
      mtimeMs: st.mtimeMs,
    }
  } catch {
    return {
      exists: false,
      size: 0,
      inode: null,
      mtimeMs: 0,
    }
  }
}

export async function readFlowDeckEvents(
  dataDir: string,
  options: { readonly limit?: number } = {},
): Promise<FlowDeckAuditRecord[]> {
  const targetLimit = Number.isInteger(options.limit) && (options.limit as number) > 0
    ? (options.limit as number)
    : Infinity
  const activeEvents = await tailReadNdjsonFile(getFlowDeckLogPath(dataDir), targetLimit)

  if (activeEvents.length >= targetLimit) {
    return activeEvents
  }

  const logsDir = getFlowDeckLogsDir(dataDir)
  const archives = await listArchivesNewestFirst(logsDir)
  if (archives.length === 0) {
    return activeEvents
  }

  let remaining = Number.isFinite(targetLimit) ? targetLimit - activeEvents.length : Infinity
  const olderChunks: FlowDeckAuditRecord[][] = []

  for (const archive of archives) {
    if (remaining <= 0) break
    const chunk = await tailReadNdjsonFile(path.join(logsDir, archive.name), remaining)
    if (chunk.length > 0) {
      olderChunks.unshift(chunk)
      if (Number.isFinite(remaining)) {
        remaining -= chunk.length
      }
    }
  }

  if (olderChunks.length === 0) return activeEvents
  return [...olderChunks.flat(), ...activeEvents]
}

export function summarizeFlowDeckEvents(events: readonly FlowDeckAuditRecord[] = []): FlowDeckEventStats {
  let planCreatedCount = 0
  let quickDispatchCount = 0
  let quickDispatchFailedCount = 0
  let failoverSwitchedCount = 0
  let cooldownSetCount = 0
  let cooldownClearedCount = 0
  let cooldownAutoHealedCount = 0
  let configUpdatedCount = 0

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    switch (ev.event) {
      case 'plan_created':
        planCreatedCount += 1
        break
      case 'quick_dispatch':
        quickDispatchCount += 1
        break
      case 'quick_dispatch_failed':
        quickDispatchFailedCount += 1
        break
      case 'failover_switched':
        failoverSwitchedCount += 1
        break
      case 'cooldown_set':
        cooldownSetCount += 1
        break
      case 'cooldown_cleared':
        cooldownClearedCount += 1
        break
      case 'cooldown_auto_healed':
        cooldownAutoHealedCount += 1
        break
      case 'config_updated':
        configUpdatedCount += 1
        break
      default:
        break
    }
  }

  return {
    planCreatedCount,
    quickDispatchCount,
    quickDispatchFailedCount,
    failoverSwitchedCount,
    cooldownSetCount,
    cooldownClearedCount,
    cooldownAutoHealedCount,
    configUpdatedCount,
    recentEvents: [...events],
  }
}
