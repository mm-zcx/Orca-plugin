/**
 * plugins/flowdeck/src/hygiene/band-bridge.ts — Strictly Read-Only External Ponytail Band Bridge
 * (ADR-0013 §2.2, §4.3).
 *
 * HARD PROHIBITIONS:
 *   - ZERO disk writes (`fs.readFile` and `fs.stat` ONLY).
 *   - ZERO lock files (never creates or reads `.ponytail-writer` / `.agy-band.lock`).
 *   - ZERO model pricing tables.
 *   - ZERO `~/.claude/projects/*.jsonl` scanning.
 *   - ZERO `node:child_process` imports.
 *   - ALWAYS labels results `External Ponytail Ledger (Claude Code only)`.
 *   - 100% fail-open on missing, empty, corrupt, or extra-column files.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ExternalBandSummary } from '../orca-types.ts'

export const EXTERNAL_BAND_SOURCE_LABEL = 'External Ponytail Ledger (Claude Code only)' as const

export const BAND_CSV_COLUMNS = Object.freeze([
  'key',
  'started',
  'project',
  'name',
  'cost_usd',
  'turns',
  'agent_minutes',
  'tokens_total',
  'tokens_output',
  'reuse_pct',
  'reused',
  'new',
  'callers_open',
  'tests',
  'level',
  'model',
  'import_usage',
] as const)

const TWELVE_WEEKS_MS = 84 * 24 * 60 * 60 * 1000

export interface BandDirOptions {
  readonly xdgConfigHome?: string
  readonly homeDir?: string
}

export interface ReadExternalBandOptions extends BandDirOptions {
  readonly workspacePath: string
  readonly projectKey?: string
  readonly now?: () => number
}

export interface ParsedBandRow {
  readonly key: string
  readonly started: string
  readonly startedMs: number | null
  readonly project: string
  readonly name: string
  readonly costUsd: number | null
  readonly turns: number | null
  readonly agentMinutes: number | null
  readonly tokensTotal: number | null
  readonly tokensOutput: number | null
  readonly reusePct: number | null
  readonly reused: number | null
  readonly created: number | null
  readonly callersOpen: number | null
  readonly tests: string
  readonly level: string
  readonly model: string
  readonly importUsage: string
}

/** Resolves `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band` without touching disk. */
export function resolveBandDir(opts: BandDirOptions = {}): string {
  const xdg = typeof opts.xdgConfigHome === 'string' && opts.xdgConfigHome.trim()
    ? opts.xdgConfigHome.trim()
    : (typeof process.env.XDG_CONFIG_HOME === 'string' && process.env.XDG_CONFIG_HOME.trim()
        ? process.env.XDG_CONFIG_HOME.trim()
        : '')
  if (xdg) {
    return path.join(xdg, 'ponytail', 'band')
  }
  const home = typeof opts.homeDir === 'string' && opts.homeDir.trim()
    ? opts.homeDir.trim()
    : os.homedir()
  return path.join(home, '.config', 'ponytail', 'band')
}

/** Passive read-only directory existence probe for Environment & Settings. */
export async function detectBandDir(
  opts: BandDirOptions = {},
): Promise<{ readonly exists: boolean; readonly path: string }> {
  const bandDir = resolveBandDir(opts)
  try {
    const st = await fs.stat(bandDir)
    return { exists: st.isDirectory(), path: bandDir }
  } catch {
    return { exists: false, path: bandDir }
  }
}

/**
 * RFC 4180 CSV parser supporting quoted fields, escaped quotes (`""`), CRLF/LF newlines,
 * and embedded commas/newlines inside quotes. Returns `null` on unclosed quote corruption.
 */
export function parseRfc4180Csv(input: string): string[][] | null {
  if (typeof input !== 'string') return null
  const text = input.replace(/^\uFEFF/, '')
  if (!text.trim()) return []

  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  const len = text.length

  while (i < len) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i += 1
        }
      } else {
        field += ch
        i += 1
      }
      continue
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true
        i += 1
      } else {
        // Malformed bare quote inside unquoted field
        return null
      }
    } else if (ch === ',') {
      row.push(field)
      field = ''
      i += 1
    } else if (ch === '\r') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      i += i + 1 < len && text[i + 1] === '\n' ? 2 : 1
    } else if (ch === '\n') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
      i += 1
    } else {
      field += ch
      i += 1
    }
  }

  if (inQuotes) return null
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  return rows.filter((r) => !(r.length === 1 && r[0] === ''))
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '-' || trimmed === '—' || trimmed.toLowerCase() === 'null') return null
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : null
}

function parseTimestampMs(raw: string | undefined): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = raw.trim()
  if (/^\d{10,13}$/.test(trimmed)) {
    const n = Number(trimmed)
    return trimmed.length === 10 ? n * 1000 : n
  }
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? ms : null
}

function isoWeekBucket(ms: number): string {
  const d = new Date(ms)
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const dayNum = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

/**
 * Parses a Ponytail 17-column (or forward-compatible >17-column) CSV string fail-open.
 * Returns `null` if the CSV is malformed or lacks the required header columns.
 */
export function parseBandCsv(csvText: string): ParsedBandRow[] | null {
  const rawRows = parseRfc4180Csv(csvText)
  if (!rawRows || rawRows.length < 2) return null

  const header = rawRows[0]!.map((col) => col.trim().toLowerCase())
  const colIndex = new Map<string, number>()
  for (let i = 0; i < header.length; i += 1) {
    const col = header[i]!
    if (col && !colIndex.has(col)) colIndex.set(col, i)
  }

  // Verify core Ponytail ledger columns exist (tolerate extra future columns)
  if (!colIndex.has('key') || !colIndex.has('started') || !colIndex.has('cost_usd')) {
    return null
  }

  const get = (row: readonly string[], col: string): string => {
    const idx = colIndex.get(col)
    if (idx === undefined || idx >= row.length) return ''
    return row[idx] ?? ''
  }

  const parsed: ParsedBandRow[] = []
  for (let i = 1; i < rawRows.length; i += 1) {
    const r = rawRows[i]!
    if (r.length < 5) continue
    const key = get(r, 'key').trim()
    const started = get(r, 'started').trim()
    if (!key && !started) continue
    parsed.push({
      key,
      started,
      startedMs: parseTimestampMs(started),
      project: get(r, 'project').trim(),
      name: get(r, 'name').trim(),
      costUsd: parseOptionalNumber(get(r, 'cost_usd')),
      turns: parseOptionalNumber(get(r, 'turns')),
      agentMinutes: parseOptionalNumber(get(r, 'agent_minutes')),
      tokensTotal: parseOptionalNumber(get(r, 'tokens_total')),
      tokensOutput: parseOptionalNumber(get(r, 'tokens_output')),
      reusePct: parseOptionalNumber(get(r, 'reuse_pct')),
      reused: parseOptionalNumber(get(r, 'reused')),
      created: parseOptionalNumber(get(r, 'new')),
      callersOpen: parseOptionalNumber(get(r, 'callers_open')),
      tests: get(r, 'tests').trim(),
      level: get(r, 'level').trim(),
      model: get(r, 'model').trim(),
      importUsage: get(r, 'import_usage').trim(),
    })
  }

  return parsed.length > 0 ? parsed : null
}

function candidateProjectKeys(workspacePath: string, explicitKey?: string): string[] {
  const candidates: string[] = []
  const push = (val: string): void => {
    const clean = val.trim()
    if (clean && !candidates.includes(clean)) candidates.push(clean)
  }
  if (explicitKey) push(explicitKey)
  const base = path.basename(path.resolve(workspacePath))
  if (base) {
    push(base)
    push(base.toLowerCase())
    push(base.replace(/[^A-Za-z0-9._-]+/g, '-'))
    push(base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'))
  }
  return candidates
}

async function readBoardThreadsFailOpen(bandDir: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(path.join(bandDir, 'board-threads.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function resolveBoardHtmlPath(bandDir: string): Promise<string | null> {
  const candidate = path.join(bandDir, 'board.html')
  try {
    const st = await fs.stat(candidate)
    return st.isFile() ? candidate : null
  } catch {
    return null
  }
}

/**
 * Strictly read-only bridge to an external Ponytail Band ledger (`<bandDir>/<project>.csv` +
 * optional `board-threads.json` + `board.html` path reference).
 * Returns `null` fail-open whenever the directory, project CSV, or schema is missing/unparseable.
 */
export async function readExternalBandSummary(
  opts: ReadExternalBandOptions,
): Promise<ExternalBandSummary | null> {
  if (!opts.workspacePath || typeof opts.workspacePath !== 'string') return null
  const bandDir = resolveBandDir(opts)
  const nowMs = (opts.now ?? Date.now)()

  let matchedProjectKey: string | null = null
  let csvText: string | null = null

  for (const candidate of candidateProjectKeys(opts.workspacePath, opts.projectKey)) {
    const csvPath = path.join(bandDir, `${candidate}.csv`)
    try {
      csvText = await fs.readFile(csvPath, 'utf8')
      matchedProjectKey = candidate
      break
    } catch {
      // try next candidate
    }
  }

  if (!matchedProjectKey || csvText === null) return null

  const rows = parseBandCsv(csvText)
  if (!rows || rows.length === 0) return null

  // Optional fail-open reads of board-threads.json and board.html existence
  const [, boardHtmlPath] = await Promise.all([
    readBoardThreadsFailOpen(bandDir),
    resolveBoardHtmlPath(bandDir),
  ])

  let costSum = 0
  let costCount = 0
  let tokensTotalSum = 0
  let tokensTotalCount = 0
  let tokensOutputSum = 0
  let tokensOutputCount = 0
  let minutesSum = 0
  let minutesCount = 0

  const cutoffMs = nowMs - TWELVE_WEEKS_MS
  let recentSessions = 0
  const activeWeeks = new Set<string>()

  for (const row of rows) {
    if (row.costUsd !== null) {
      costSum += row.costUsd
      costCount += 1
    }
    if (row.tokensTotal !== null) {
      tokensTotalSum += row.tokensTotal
      tokensTotalCount += 1
    }
    if (row.tokensOutput !== null) {
      tokensOutputSum += row.tokensOutput
      tokensOutputCount += 1
    }
    if (row.agentMinutes !== null) {
      minutesSum += row.agentMinutes
      minutesCount += 1
    }
    if (row.startedMs !== null && row.startedMs >= cutoffMs && row.startedMs <= nowMs + 86_400_000) {
      recentSessions += 1
      activeWeeks.add(isoWeekBucket(row.startedMs))
    }
  }

  return {
    sourceLabel: EXTERNAL_BAND_SOURCE_LABEL,
    projectKey: rows[0]?.project || matchedProjectKey,
    costUsd: costCount > 0 ? Math.round(costSum * 10_000) / 10_000 : null,
    tokensTotal: tokensTotalCount > 0 ? Math.round(tokensTotalSum) : null,
    tokensOutput: tokensOutputCount > 0 ? Math.round(tokensOutputSum) : null,
    agentMinutes: minutesCount > 0 ? Math.round(minutesSum * 100) / 100 : null,
    twelveWeekSummary: {
      sessions: recentSessions,
      activeWeeks: activeWeeks.size,
    },
    boardHtmlPath,
  }
}
