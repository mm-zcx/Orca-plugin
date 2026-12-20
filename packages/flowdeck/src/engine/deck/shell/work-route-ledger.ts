/**
 * deck/shell/work-route-ledger.ts —— v0.2 WorkRoute JSONL v4 账本（spec §6.1(a) / §6.2 / §8.1 / §8.2）
 *
 * v0.1 的工作路线存档是「每工作区一份 v3 JSON、读-改-写」（work-path-store.ts）。v0.2 换成追加式 JSONL：
 *
 *   <dataDir>/work-route/<wsHash>.jsonl      wsHash = chainRootHash(rootKey)，与 v0.1 的 <wsHash>.json 一一对应
 *
 * 三条硬线（规格逐字）：
 *   - 保留 30 天（WORK_ROUTE_RETENTION_MS）；24 小时在办窗口由读出口判定（WORK_ROUTE_ACTIVE_WINDOW_MS）；
 *   - 2 MiB UTF-8 上限（WORK_ROUTE_MAX_BYTES），超限原子压缩、裁最旧条目；
 *   - 写盘前脱敏：封闭字段白名单 + 凭证形状扫描（work-path-privacy.ts）。会话只以 sessionKey 落盘，
 *     不另存 orcaSessionId（修订 1 的 D-E）；任何宿主会话标识绝不进 MCP 回执或日志（§6.2 隐私硬红线）。
 *
 * 兼容迁移（§8.2）：首次读取若 .jsonl 不存在而旧 v3 文件存在（<dataDir>/home/.dsh/mattskillsdeck/work-path/
 * 或真实 home 下同一相对路径），只读一次性导入成 v4 行写下；旧文件不改不删。
 *
 * 本文件只有纯数据逻辑加一个可注入的 fs 适配器；宿主调用、内存融合与 hook 队列都在 work-route-engine.ts
 * 与插件侧 work-route-runtime.ts，不在这里。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import { chainRootHash, chainSessionShardId } from '../../refresh/kernel/refresh-chain.js'
import { CHAIN_KEEP_MS, CHAIN_MAX_BYTES, utf8Bytes } from '../../refresh/kernel/chain-pruning.js'
import { credentialKind, privacyViolations } from './work-path-privacy.js'
import { loadLedgerFromText, type RootLedger } from './work-path-ledger.js'

export const WORK_ROUTE_LEDGER_VERSION = 4 as const
/** 30 天保留期（与 v0.1 CHAIN_KEEP_MS 同源，config/ttl.yaml 的 chainKeepMs）。 */
export const WORK_ROUTE_RETENTION_MS: number = CHAIN_KEEP_MS
/** 2 MiB UTF-8 上限。 */
export const WORK_ROUTE_MAX_BYTES: number = CHAIN_MAX_BYTES
/** 24 小时在办窗口（§6.4：超过即 stale）。 */
export const WORK_ROUTE_ACTIVE_WINDOW_MS: number = 24 * 60 * 60 * 1000
export const WORK_ROUTE_LEDGER_DIR = 'work-route'
/** v0.1 v3 账本相对 home 的落点。 */
export const WORK_ROUTE_V3_REL = '.dsh/mattskillsdeck/work-path'

export type WorkRouteRecordKind = 'write' | 'dispatch' | 'bind' | 'release' | 'dismiss'
export type WorkRouteAction =
  | 'report'
  | 'create'
  | 'edit'
  | 'plan'
  | 'link'
  | 'dispatch'
  | 'worktree'
  | 'bind'
  | 'release'
  | 'dismiss'
export type WorkRouteSource = 'reported' | 'auto' | 'deck-dispatch' | 'runtime-bind'

/** spec §6.2 的账本行契约。v0.2 不产生 dispatch / dismiss 行，但读侧必须认得。 */
export interface WorkRouteLedgerRecord {
  v: 4
  ts: number
  kind: WorkRouteRecordKind
  backend: string
  /** orca-session:<sid> | orca-term:<tid> | orca-mcp:<pid>-<hex8> | orca-worker:<pid>-<hex8> | legacy:<hex16> */
  sessionKey: string
  sessionLabel?: string
  agent?: string
  workspaceId?: string
  terminalId?: string
  ticketKey: string
  effortId?: string
  title?: string
  action: WorkRouteAction
  source: WorkRouteSource
  hasWork?: boolean
}

const RECORD_KINDS: readonly WorkRouteRecordKind[] = ['write', 'dispatch', 'bind', 'release', 'dismiss']
const RECORD_ACTIONS: readonly WorkRouteAction[] = [
  'report',
  'create',
  'edit',
  'plan',
  'link',
  'dispatch',
  'worktree',
  'bind',
  'release',
  'dismiss',
]
const RECORD_SOURCES: readonly WorkRouteSource[] = ['reported', 'auto', 'deck-dispatch', 'runtime-bind']

/** 封闭字段白名单：序列化与脱敏都只认这些键（隐私扫描器 work-path-privacy.ts 用同一份）。 */
export const WORK_ROUTE_RECORD_FIELDS: readonly string[] = [
  'v',
  'ts',
  'kind',
  'backend',
  'sessionKey',
  'sessionLabel',
  'agent',
  'workspaceId',
  'terminalId',
  'ticketKey',
  'effortId',
  'title',
  'action',
  'source',
  'hasWork',
]
const RECORD_FIELD_SET: ReadonlySet<string> = new Set(WORK_ROUTE_RECORD_FIELDS)

const TEXT_CLIP = 80
const ID_MAX = 128
/** sessionKey 只认 `<scheme>:<chars>`；导入的 v0.1 会话号若不符合，改写成 legacy:<16 hex>，不落原文。 */
const SESSION_KEY_RE = /^[a-z][a-z0-9-]{0,24}:[A-Za-z0-9._:-]{1,160}$/
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const TICKET_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

export type WorkRouteRejectReason = 'shape' | 'ticket-key' | 'session-key' | 'privacy'

export interface WorkRouteScrubResult {
  record: WorkRouteLedgerRecord | null
  warnings: string[]
}

function clipText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  // 代理对安全截断：别把一个 emoji 切成半个。
  let out = trimmed.slice(0, TEXT_CLIP)
  const last = out.charCodeAt(out.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1)
  return out || undefined
}

function clipId(value: unknown, max = ID_MAX): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().slice(0, max)
  return ID_RE.test(trimmed) ? trimmed : ''
}

function pickEnum<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/** v3 的 session 落成 v4 sessionKey：已是 `<scheme>:…` 原样保留，否则散列为 legacy:<hex16>。 */
export function sessionKeyOfLegacySession(session: string): string {
  const trimmed = typeof session === 'string' ? session.trim() : ''
  if (trimmed && SESSION_KEY_RE.test(trimmed)) return trimmed
  return 'legacy:' + chainSessionShardId(trimmed)
}

/**
 * 写盘前脱敏（§6.1(a) 硬不变量）：未知字段直接丢（含 orcaSessionId / sessionId / paneKey 这类宿主标识），
 * 枚举不合法回退默认值，自由文本截 80 字并做凭证扫描（命中即整字段丢弃），最后再过一遍隐私扫描器。
 * 返回 record = null 表示这一行根本不该落盘。
 */
export function scrubWorkRouteRecord(raw: unknown, at: number): WorkRouteScrubResult {
  const warnings: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { record: null, warnings: ['shape'] }
  const src = raw as Record<string, unknown>
  for (const key of Object.keys(src)) {
    if (!RECORD_FIELD_SET.has(key)) warnings.push(`dropped:${key}`)
  }

  const ticketKey = typeof src.ticketKey === 'string' ? src.ticketKey.trim() : ''
  if (!ticketKey || ticketKey.length > 64 || !TICKET_KEY_RE.test(ticketKey)) return { record: null, warnings: ['ticket-key'] }

  const sessionKey = typeof src.sessionKey === 'string' ? src.sessionKey.trim() : ''
  if (!sessionKey || !SESSION_KEY_RE.test(sessionKey)) return { record: null, warnings: ['session-key'] }

  const ts =
    typeof src.ts === 'number' && Number.isFinite(src.ts) && src.ts > 0 ? Math.floor(src.ts) : Math.floor(at)
  const record: WorkRouteLedgerRecord = {
    v: WORK_ROUTE_LEDGER_VERSION,
    ts,
    kind: pickEnum(RECORD_KINDS, src.kind, 'write'),
    backend: clipId(src.backend, 32),
    sessionKey,
    ticketKey,
    action: pickEnum(RECORD_ACTIONS, src.action, 'report'),
    source: pickEnum(RECORD_SOURCES, src.source, 'auto'),
  }

  const freeText: Array<[key: 'sessionLabel' | 'title' | 'agent', value: unknown]> = [
    ['sessionLabel', src.sessionLabel],
    ['title', src.title],
    ['agent', src.agent],
  ]
  for (const [key, value] of freeText) {
    const text = clipText(value)
    if (text === undefined) continue
    if (credentialKind(text)) {
      warnings.push(`redacted:${key}`)
      continue
    }
    record[key] = text
  }
  const effortId = clipId(src.effortId, 64)
  if (effortId) record.effortId = effortId
  const workspaceId = clipId(src.workspaceId)
  if (workspaceId) record.workspaceId = workspaceId
  const terminalId = clipId(src.terminalId)
  if (terminalId) record.terminalId = terminalId
  if (typeof src.hasWork === 'boolean') record.hasWork = src.hasWork

  if (privacyViolations(record).length > 0) return { record: null, warnings: ['privacy'] }
  return { record, warnings }
}

/** 单行序列化：固定字段顺序（scrub 的构造顺序），每行一个 JSON 对象，换行结尾。 */
export function workRouteRecordToLine(record: WorkRouteLedgerRecord): string {
  return JSON.stringify(record) + '\n'
}

/** 行反序列化：坏行、非 v4 行跳过，不抛。 */
export function parseWorkRouteLines(text: string): { records: WorkRouteLedgerRecord[]; bad: number } {
  const records: WorkRouteLedgerRecord[] = []
  let bad = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const scrubbed = scrubWorkRouteRecord(parsed, 0)
      if (scrubbed.record) records.push(scrubbed.record)
      else bad += 1
    } catch {
      bad += 1
    }
  }
  return { records, bad }
}

export interface WorkRouteTrimResult {
  kept: WorkRouteLedgerRecord[]
  droppedAge: number
  droppedBytes: number
}

/** 先按 30 天裁，再按「最新在前」裁到 2 MiB 以内。输入顺序即优先级（新 → 旧）。 */
export function trimWorkRouteRecords(
  records: readonly WorkRouteLedgerRecord[],
  at: number,
  maxBytes = WORK_ROUTE_MAX_BYTES,
  keepMs = WORK_ROUTE_RETENTION_MS,
): WorkRouteTrimResult {
  const cutoff = at - keepMs
  const fresh: WorkRouteLedgerRecord[] = []
  let droppedAge = 0
  for (const row of records) {
    if (row.ts >= cutoff && row.ts <= at + 60_000) fresh.push(row)
    else droppedAge += 1
  }
  const sorted = fresh.slice().sort((a, b) => b.ts - a.ts)
  const kept: WorkRouteLedgerRecord[] = []
  let bytes = 0
  let droppedBytes = 0
  for (const row of sorted) {
    const lineBytes = utf8Bytes(workRouteRecordToLine(row))
    if (bytes + lineBytes > maxBytes) {
      droppedBytes += 1
      continue
    }
    bytes += lineBytes
    kept.push(row)
  }
  kept.sort((a, b) => a.ts - b.ts)
  return { kept, droppedAge, droppedBytes }
}

export interface WorkRouteLedgerFs {
  /** null = 文件不存在（ENOENT）；抛 = 读失败。 */
  readFile(path: string): Promise<string | null>
  appendFile(path: string, text: string): Promise<void>
  /** 覆盖写；适配器负责建父目录。 */
  writeFile(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
}

function isEnoent(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: string }).code === 'ENOENT'
}

export function defaultWorkRouteLedgerFs(): WorkRouteLedgerFs {
  return {
    async readFile(file) {
      try {
        return await fs.readFile(file, 'utf8')
      } catch (err) {
        if (isEnoent(err)) return null
        throw err
      }
    },
    async appendFile(file, text) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.appendFile(file, text, 'utf8')
    },
    async writeFile(file, text) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, text, 'utf8')
    },
    async rename(from, to) {
      await fs.rename(from, to)
    },
  }
}

async function atomicWrite(io: WorkRouteLedgerFs, file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
  await io.writeFile(tmp, text)
  try {
    await io.rename(tmp, file)
  } catch {
    // rename 不可用（测试适配器或异构文件系统）：退化为直接覆盖，数据不丢。
    await io.writeFile(file, text)
  }
}

export interface WorkRouteLedgerLoadInfo {
  loaded: boolean
  records: number
  bad: number
  bytes: number
  readFailed: boolean
  importedFrom: 'v3-sandbox' | 'v3-home' | null
}

export type WorkRouteAppendResult =
  | { ok: true; appended: number; rejected: number; bytes: number; compacted: boolean }
  | { ok: false; reason: 'read-failed' | 'write-failed'; rejected: number }

export interface WorkRouteLedger {
  readonly rootKey: string
  readonly wsHash: string
  readonly filePath: string
  load(): Promise<WorkRouteLedgerLoadInfo>
  loaded(): boolean
  records(): readonly WorkRouteLedgerRecord[]
  bytes(): number
  append(rows: readonly WorkRouteLedgerRecord[]): Promise<WorkRouteAppendResult>
  /** 重写整份：按 30 天 + 2 MiB 裁剪后原子落盘。 */
  compact(): Promise<WorkRouteAppendResult>
}

export interface WorkRouteLedgerDeps {
  rootKey: string
  dataDir: string
  /** 真实 home（探测 v0.1 账本的第二个落点）；缺省 ORCA_MPD_REAL_HOME || os.homedir()。 */
  realHomeDir?: string
  now?: () => number
  io?: WorkRouteLedgerFs
  log?: (event: string, fields: Record<string, unknown>) => void
}

/** v3 文件的两个候选落点：先 <dataDir>/home（v0.1 沙箱 home），再真实 home（仅在提供时探测）。 */
export function v3LedgerCandidates(dataDir: string, realHomeDir: string, wsHash: string): Array<{ file: string; origin: 'v3-sandbox' | 'v3-home' }> {
  const out: Array<{ file: string; origin: 'v3-sandbox' | 'v3-home' }> = [
    { file: path.join(dataDir, 'home', WORK_ROUTE_V3_REL, `${wsHash}.json`), origin: 'v3-sandbox' },
  ]
  if (realHomeDir) {
    out.push({ file: path.join(realHomeDir, WORK_ROUTE_V3_REL, `${wsHash}.json`), origin: 'v3-home' })
  }
  return out
}

/** v3 内存账（`RootLedger`：workers / entries 都是 Map）→ v4 行。 */
function v3LedgerToRecords(ledger: RootLedger): WorkRouteLedgerRecord[] {
  const out: WorkRouteLedgerRecord[] = []
  for (const [session, page] of ledger.workers) {
    const sessionKey = sessionKeyOfLegacySession(session)
    for (const entry of page.entries.values()) {
      const ts = typeof entry.actionAt === 'number' && Number.isFinite(entry.actionAt) ? entry.actionAt : 0
      if (ts <= 0) continue
      const scrubbed = scrubWorkRouteRecord(
        {
          v: WORK_ROUTE_LEDGER_VERSION,
          ts,
          kind: 'write',
          backend: ledger.backend || '',
          sessionKey,
          sessionLabel: page.label,
          ticketKey: entry.ticketKey,
          effortId: entry.effortId,
          title: entry.title,
          action: entry.action,
          source: entry.source,
          hasWork: entry.hasWork,
        },
        ts,
      )
      if (scrubbed.record) out.push(scrubbed.record)
    }
  }
  return out
}

export function workRouteLedgerPath(dataDir: string, rootKey: string): { dir: string; file: string; wsHash: string } {
  const wsHash = chainRootHash(rootKey)
  const dir = path.join(dataDir, WORK_ROUTE_LEDGER_DIR)
  return { dir, file: path.join(dir, `${wsHash}.jsonl`), wsHash }
}

export function createWorkRouteLedger(deps: WorkRouteLedgerDeps): WorkRouteLedger {
  const io = deps.io ?? defaultWorkRouteLedgerFs()
  const now = deps.now ?? (() => Date.now())
  const realHomeDir = deps.realHomeDir || process.env.ORCA_FLOWDECK_REAL_HOME || ''
  const { file, wsHash } = workRouteLedgerPath(deps.dataDir, deps.rootKey)
  const log = deps.log
  const rootHash = wsHash

  let state: 'idle' | 'loading' | 'ready' = 'idle'
  let loading: Promise<WorkRouteLedgerLoadInfo> | null = null
  let rows: WorkRouteLedgerRecord[] = []
  let bytes = 0
  let readFailed = false
  let importedFrom: 'v3-sandbox' | 'v3-home' | null = null
  let bad = 0

  function measure(): number {
    let n = 0
    for (const row of rows) n += utf8Bytes(workRouteRecordToLine(row))
    return n
  }

  async function importV3(): Promise<{ records: WorkRouteLedgerRecord[]; origin: 'v3-sandbox' | 'v3-home' | null }> {
    for (const candidate of v3LedgerCandidates(deps.dataDir, realHomeDir, wsHash)) {
      let text: string | null
      try {
        text = await io.readFile(candidate.file)
      } catch {
        continue
      }
      if (text === null) continue
      const parsed = loadLedgerFromText(text)
      if (!parsed || parsed.bad || !parsed.ledger) continue
      return { records: v3LedgerToRecords(parsed.ledger), origin: candidate.origin }
    }
    return { records: [], origin: null }
  }

  function render(records: readonly WorkRouteLedgerRecord[]): string {
    let out = ''
    for (const row of records) out += workRouteRecordToLine(row)
    return out
  }

  async function doLoad(): Promise<WorkRouteLedgerLoadInfo> {
    let text: string | null = null
    readFailed = false
    try {
      text = await io.readFile(file)
    } catch {
      readFailed = true
    }
    if (text !== null) {
      const parsed = parseWorkRouteLines(text)
      rows = parsed.records
      bad = parsed.bad
    } else if (!readFailed) {
      // 首次读取：jsonl 不存在 → 探测 v0.1 v3 文件，只读一次性导入；旧文件不改不删。
      const imported = await importV3()
      rows = imported.records
      importedFrom = imported.origin
      if (rows.length > 0) {
        const trimmed = trimWorkRouteRecords(rows, now())
        rows = trimmed.kept
        try {
          await atomicWrite(io, file, render(rows))
        } catch {
          readFailed = true
        }
      }
    }
    if (readFailed) rows = []
    bytes = measure()
    state = 'ready'
    const info: WorkRouteLedgerLoadInfo = {
      loaded: text !== null || rows.length > 0,
      records: rows.length,
      bad,
      bytes,
      readFailed,
      importedFrom,
    }
    log?.('workRoute.ledger', { rootHash, kind: readFailed ? 'read-failed' : 'load', ok: !readFailed, count: rows.length, bad, bytes, importedFrom })
    return info
  }

  async function persist(records: WorkRouteLedgerRecord[], compacted: boolean, appended: number, rejected: number): Promise<WorkRouteAppendResult> {
    try {
      if (compacted) {
        await atomicWrite(io, file, render(records))
      } else {
        // 追加：只写新增的行。
        const known = rows.length
        await io.appendFile(file, render(records.slice(known)))
      }
      rows = records
      bytes = measure()
      log?.('workRoute.ledger', { rootHash, kind: compacted ? 'compact' : 'append', ok: true, count: records.length, bytes, appended, rejected })
      return { ok: true, appended, rejected, bytes, compacted }
    } catch {
      log?.('workRoute.ledger', { rootHash, kind: 'write-failed', ok: false, appended, rejected })
      return { ok: false, reason: 'write-failed', rejected }
    }
  }

  async function append(incoming: readonly WorkRouteLedgerRecord[]): Promise<WorkRouteAppendResult> {
    await load()
    if (readFailed) return { ok: false, reason: 'read-failed', rejected: incoming.length }
    const at = now()
    const accepted: WorkRouteLedgerRecord[] = []
    let rejected = 0
    for (const raw of incoming) {
      const scrubbed = scrubWorkRouteRecord(raw, at)
      if (scrubbed.record) accepted.push(scrubbed.record)
      else rejected += 1
    }
    if (accepted.length === 0) return { ok: true, appended: 0, rejected, bytes, compacted: false }
    // 先按追加后的整份算体积；超 2 MiB 就走压缩（裁最旧）。30 天线在压缩时一并执行。
    const incomingBytes = utf8Bytes(render(accepted))
    if (bytes + incomingBytes <= WORK_ROUTE_MAX_BYTES) {
      return persist(rows.concat(accepted), false, accepted.length, rejected)
    }
    const trimmed = trimWorkRouteRecords(rows.concat(accepted), at)
    log?.('workRoute.ledger', { rootHash, kind: 'trim', ok: true, droppedAge: trimmed.droppedAge, droppedBytes: trimmed.droppedBytes })
    return persist(trimmed.kept, true, accepted.length, rejected)
  }

  async function compact(): Promise<WorkRouteAppendResult> {
    await load()
    if (readFailed) return { ok: false, reason: 'read-failed', rejected: 0 }
    const trimmed = trimWorkRouteRecords(rows, now())
    return persist(trimmed.kept, true, 0, 0)
  }

  function load(): Promise<WorkRouteLedgerLoadInfo> {
    if (state === 'ready') return Promise.resolve({ loaded: rows.length > 0 || bytes > 0, records: rows.length, bad, bytes, readFailed, importedFrom })
    if (loading) return loading
    state = 'loading'
    loading = doLoad().finally(() => {
      loading = null
    })
    return loading
  }

  return {
    rootKey: deps.rootKey,
    wsHash,
    filePath: file,
    load,
    loaded: () => state === 'ready',
    records: () => rows,
    bytes: () => bytes,
    append,
    compact,
  }
}

/** 测试与压缩共用：v4 行是否只含白名单字段。 */
export function workRouteRecordFieldViolations(record: WorkRouteLedgerRecord): string[] {
  const out: string[] = []
  for (const key of Object.keys(record)) if (!RECORD_FIELD_SET.has(key)) out.push(key)
  return out
}
