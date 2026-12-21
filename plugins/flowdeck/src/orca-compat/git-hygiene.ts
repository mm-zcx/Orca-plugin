/**
 * plugins/flowdeck/src/orca-compat/git-hygiene.ts — Local Git Code Hygiene Snapshot Scanner
 * inside the sole `src/orca-compat/` subprocess boundary (ADR-0009 & ADR-0013).
 *
 * Security & fail-open invariants:
 *   - Routes every `git` invocation strictly through `./cli-transport.ts` (`runOrcaCliText` ->
 *     `execFile` with `{ shell: false }`), keeping `cli-transport.ts` as the single
 *     `node:child_process` import in the entire plugin.
 *   - Strips all 6 ambient `ORCA_*` env vars (`sanitizeChildEnv`) and pins
 *     `GIT_LITERAL_PATHSPECS=0`, `GIT_ICASE_PATHSPECS=0`.
 *   - Enforces `HYGIENE_GIT_TIMEOUT_MS = 3_000` and `HYGIENE_GIT_MAX_BUFFER_BYTES = 4_194_304`.
 *   - 100% fail-open: timeouts, missing git, non-git dirs, or parse errors never throw.
 *   - Large-diff guard: `> 50` files (`HYGIENE_DIFF_MAX_FILES`) or `> 500 KiB`
 *     (`HYGIENE_DIFF_MAX_BYTES`) deterministically truncates and reports `diffTruncated: true`.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { CodeHygieneDanglingCaller } from '../orca-types.ts'
import {
  HYGIENE_DIFF_MAX_BYTES,
  HYGIENE_DIFF_MAX_FILES,
  HYGIENE_GIT_MAX_BUFFER_BYTES,
  HYGIENE_GIT_TIMEOUT_MS,
  HYGIENE_MIN_REUSE_SYMBOLS,
} from '../routing/budgets.ts'
import {
  classifyHostKind,
  runOrcaCliText,
  sanitizeChildEnv,
  type ExecFileRunner,
} from './cli-transport.ts'

export {
  HYGIENE_DIFF_MAX_BYTES,
  HYGIENE_DIFF_MAX_FILES,
  HYGIENE_GIT_MAX_BUFFER_BYTES,
  HYGIENE_GIT_TIMEOUT_MS,
  HYGIENE_MIN_REUSE_SYMBOLS,
}

export type CodeLanguage = 'python' | 'jsts' | 'go' | 'rust' | 'ruby'

export const CODE_EXTENSION_TO_LANGUAGE: Readonly<Record<string, CodeLanguage>> = Object.freeze({
  '.py': 'python',
  '.js': 'jsts',
  '.jsx': 'jsts',
  '.ts': 'jsts',
  '.tsx': 'jsts',
  '.mjs': 'jsts',
  '.mjsx': 'jsts',
  '.mts': 'jsts',
  '.mtsx': 'jsts',
  '.cjs': 'jsts',
  '.cjsx': 'jsts',
  '.cts': 'jsts',
  '.ctsx': 'jsts',
  '.go': 'go',
  '.rs': 'rust',
  '.rb': 'ruby',
})

/** Exact 18 directories excluded from symbol reuse, caller, and debt scanning (ADR-0013 §2.3). */
export const SKIP_DIR: ReadonlySet<string> = Object.freeze(new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'vendor',
  'venv',
  '.venv',
  '__pycache__',
  'coverage',
  '.next',
  'target',
  'migrations',
  'fixtures',
  'test',
  'tests',
  '__tests__',
  'spec',
]))

/** Exact 7 file basename patterns excluded from hygiene scanning (ADR-0013 §2.3). */
export const SKIP_FILE_PATTERNS: readonly RegExp[] = Object.freeze([
  /^test_/i,
  /_test\.[^/]+$/i,
  /\.test\.[^/]+$/i,
  /\.spec\.[^/]+$/i,
  /\.gen\.[^/]+$/i,
  /\.min\.[^/]+$/i,
  /\.d\.[^/]+$/i,
])

/** Exact 24 generic symbol names excluded from reuse & dangling caller metrics (ADR-0013 §2.3). */
export const GENERIC_SYMBOLS: ReadonlySet<string> = Object.freeze(new Set([
  'main',
  'init',
  'run',
  'get',
  'set',
  'test',
  'setup',
  'open',
  'close',
  'read',
  'write',
  'start',
  'stop',
  'load',
  'save',
  'update',
  'create',
  'delete',
  'handle',
  'render',
  'index',
  'new',
  'call',
  'apply',
]))

const MAX_CALLER_CANDIDATES = 30
const MAX_CALLER_LOCATIONS = 50
const SHORTCUT_TRIGGER_RE = /\brevisit\s+when\s+\S/i

// Combined POSIX ERE pattern for `git grep -I --untracked -nE` to quickly locate candidate top-level definitions.
const REPO_DEF_GREP_ERE =
  '^(async[[:space:]]+def|def|class|module|export[[:space:]]+|declare[[:space:]]+|abstract[[:space:]]+|async[[:space:]]+function|function|const[[:space:]]+|let[[:space:]]+|var[[:space:]]+|func[[:space:]]+|type[[:space:]]+|pub(\\(.*\\))?[[:space:]]+|(default[[:space:]]+)?(const[[:space:]]+)?(async[[:space:]]+)?(unsafe[[:space:]]+)?(extern[[:space:]]+)?fn[[:space:]]+|struct[[:space:]]+|enum[[:space:]]+|trait[[:space:]]+)'

export function getCodeLanguage(filePath: string): CodeLanguage | null {
  if (typeof filePath !== 'string' || !filePath.trim()) return null
  const normalized = filePath.replace(/\\/g, '/')
  const base = path.posix.basename(normalized)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0) return null
  const ext = base.slice(dotIdx).toLowerCase()
  return CODE_EXTENSION_TO_LANGUAGE[ext] ?? null
}

/** Returns true for any file matching the 5 supported code languages (INCLUDING test files). */
export function isCodeFilePath(filePath: string): boolean {
  return getCodeLanguage(filePath) !== null
}

/** Returns true when `filePath` sits inside `SKIP_DIR` or matches `SKIP_FILE_PATTERNS`. */
export function shouldSkipHygieneFile(filePath: string): boolean {
  if (typeof filePath !== 'string' || !filePath.trim()) return true
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '')
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length === 0) return true
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (SKIP_DIR.has(segments[i]!)) return true
  }
  const base = segments[segments.length - 1]!
  return SKIP_FILE_PATTERNS.some((re) => re.test(base))
}

/** Returns true when `filePath` is a non-skipped 5-language source file for hygiene analysis. */
export function isHygieneSourceFile(filePath: string): boolean {
  return isCodeFilePath(filePath) && !shouldSkipHygieneFile(filePath)
}

export function isGenericSymbol(name: string): boolean {
  return !name || name.length < 2 || GENERIC_SYMBOLS.has(name)
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---------------------------------------------------------------------------
// 1. 5-Language Top-Level Definition Extraction (Pure Helpers)
// ---------------------------------------------------------------------------

const PY_DEF_RE = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
const PY_CLASS_RE = /^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/

const JSTS_FUNC_RE =
  /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[(<]/
const JSTS_CLASS_RE =
  /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/
const JSTS_ARROW_OR_FN_EXPR_RE =
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>)/

const GO_FUNC_RE = /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*[([]/
const GO_TYPE_RE = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/

const RUST_FN_RE =
  /^(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[(<]/
const RUST_TYPE_RE =
  /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)\b/

const RUBY_DEF_RE = /^def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_]*)/
const RUBY_CLASS_MOD_RE = /^(?:class|module)\s+([A-Z][A-Za-z0-9_]*)\b/

/**
 * Extracts a top-level symbol definition name from a single source line for the given language.
 * Returns `null` when the line is not a top-level definition or the symbol is generic.
 */
export function extractTopLevelDefinition(
  line: string,
  lang: CodeLanguage,
  options?: { readonly includeGeneric?: boolean },
): string | null {
  if (!line || line[0] === ' ' || line[0] === '\t') return null
  const clean = line.replace(/\r$/, '')
  let match: RegExpExecArray | null = null

  if (lang === 'python') {
    match = PY_DEF_RE.exec(clean) ?? PY_CLASS_RE.exec(clean)
  } else if (lang === 'jsts') {
    match = JSTS_FUNC_RE.exec(clean) ?? JSTS_CLASS_RE.exec(clean) ?? JSTS_ARROW_OR_FN_EXPR_RE.exec(clean)
  } else if (lang === 'go') {
    match = GO_FUNC_RE.exec(clean) ?? GO_TYPE_RE.exec(clean)
  } else if (lang === 'rust') {
    match = RUST_FN_RE.exec(clean) ?? RUST_TYPE_RE.exec(clean)
  } else if (lang === 'ruby') {
    match = RUBY_DEF_RE.exec(clean) ?? RUBY_CLASS_MOD_RE.exec(clean)
  }

  const name = match?.[1] ?? null
  if (!name) return null
  if (!options?.includeGeneric && isGenericSymbol(name)) return null
  return name
}

export function extractTopLevelDefinitionsFromText(text: string, lang: CodeLanguage): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const name = extractTopLevelDefinition(line, lang)
    if (name && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 2. Pure Diff, Reuse, Call-Site & `shortcut:` Debt Analysis Helpers
// ---------------------------------------------------------------------------

export interface ParsedDiffFile {
  readonly file: string
  readonly lang: CodeLanguage
  readonly addedLines: string[]
  readonly removedLines: string[]
}

/**
 * Parses unified diff output (`git diff -U0`) into per-file added and removed lines,
 * filtering to non-skipped 5-language source files.
 */
export function parseUnifiedDiff(diffText: string): ParsedDiffFile[] {
  if (!diffText) return []
  const byFile = new Map<string, ParsedDiffFile>()
  let current: ParsedDiffFile | null = null

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      current = null
      continue
    }
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim()
      if (target === '/dev/null') {
        current = null
        continue
      }
      const cleanPath = target.startsWith('b/') ? target.slice(2) : target
      const lang = isHygieneSourceFile(cleanPath) ? getCodeLanguage(cleanPath) : null
      if (!lang) {
        current = null
        continue
      }
      let entry = byFile.get(cleanPath)
      if (!entry) {
        entry = { file: cleanPath, lang, addedLines: [], removedLines: [] }
        byFile.set(cleanPath, entry)
      }
      current = entry
      continue
    }
    if (rawLine.startsWith('--- ')) {
      // Handle pure deleted files where +++ is /dev/null: capture removed definitions from --- a/<path>
      const source = rawLine.slice(4).trim()
      if (source !== '/dev/null') {
        const cleanPath = source.startsWith('a/') ? source.slice(2) : source
        const lang = isHygieneSourceFile(cleanPath) ? getCodeLanguage(cleanPath) : null
        if (lang && !byFile.has(cleanPath)) {
          const entry: ParsedDiffFile = { file: cleanPath, lang, addedLines: [], removedLines: [] }
          byFile.set(cleanPath, entry)
          current = entry
        } else if (lang) {
          current = byFile.get(cleanPath) ?? null
        }
      }
      continue
    }
    if (!current || rawLine.startsWith('@@') || rawLine.startsWith('\\ No newline')) continue
    if (rawLine.startsWith('+')) {
      current.addedLines.push(rawLine.slice(1))
    } else if (rawLine.startsWith('-')) {
      current.removedLines.push(rawLine.slice(1))
    }
  }

  return [...byFile.values()]
}

/**
 * Deterministically truncates diff text to `maxBytes` UTF-8 bytes at a clean newline boundary.
 */
export function truncateDiffByBytes(
  diffText: string,
  maxBytes: number = HYGIENE_DIFF_MAX_BYTES,
): { readonly text: string; readonly truncated: boolean; readonly originalBytes: number } {
  const originalBytes = Buffer.byteLength(diffText, 'utf8')
  if (originalBytes <= maxBytes) {
    return { text: diffText, truncated: false, originalBytes }
  }
  const lines = diffText.split('\n')
  const kept: string[] = []
  let bytes = 0
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0)
    if (bytes + lineBytes > maxBytes) break
    kept.push(line)
    bytes += lineBytes
  }
  return { text: kept.join('\n'), truncated: true, originalBytes }
}

const CALL_IDENT_RE = /(?<![\w$])([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g
const NEW_CLASS_RE = /\bnew\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/g

function isCommentOnlyLine(line: string, lang: CodeLanguage): boolean {
  const trimmed = line.trim()
  if (!trimmed) return true
  if (lang === 'python' || lang === 'ruby') {
    return trimmed.startsWith('#')
  }
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')
}

export interface ReuseMetricsResult {
  readonly reusePct: number | null
  readonly reused: number
  readonly created: number
  readonly reusedSymbols: string[]
  readonly createdSymbols: string[]
  readonly removedSymbols: string[]
}

/**
 * Computes `reuse_pct`, `reused`, `created`, and candidate `removedSymbols` from parsed diff files
 * and existing repository top-level definitions.
 * Enforces `reused + created < HYGIENE_MIN_REUSE_SYMBOLS (3)` -> `reusePct: null` (never fake `0%`).
 */
export function computeReuseMetrics(
  diffFiles: readonly ParsedDiffFile[],
  existingRepoDefs: ReadonlySet<string>,
): ReuseMetricsResult {
  const createdSet = new Set<string>()
  const removedCandidates = new Set<string>()
  const addedDefsGlobal = new Set<string>()

  for (const df of diffFiles) {
    const addedInFile = new Set<string>()
    const removedInFile = new Set<string>()

    for (const line of df.addedLines) {
      const def = extractTopLevelDefinition(line, df.lang)
      if (def) {
        addedInFile.add(def)
        addedDefsGlobal.add(def)
      }
    }
    for (const line of df.removedLines) {
      const def = extractTopLevelDefinition(line, df.lang)
      if (def) removedInFile.add(def)
    }

    for (const name of addedInFile) {
      if (!removedInFile.has(name)) {
        createdSet.add(name)
      }
    }
    for (const name of removedInFile) {
      if (!addedInFile.has(name)) {
        removedCandidates.add(name)
      }
    }
  }

  // Filter out removed candidates that were merely moved to another file in the same diff
  for (const name of addedDefsGlobal) {
    removedCandidates.delete(name)
  }

  const reusedSet = new Set<string>()
  for (const df of diffFiles) {
    for (const line of df.addedLines) {
      if (isCommentOnlyLine(line, df.lang)) continue
      const lineDef = extractTopLevelDefinition(line, df.lang, { includeGeneric: true })

      CALL_IDENT_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = CALL_IDENT_RE.exec(line)) !== null) {
        const ident = m[1]!
        if (ident === lineDef) continue
        if (isGenericSymbol(ident)) continue
        if (createdSet.has(ident)) continue
        if (existingRepoDefs.has(ident)) {
          reusedSet.add(ident)
        }
      }

      NEW_CLASS_RE.lastIndex = 0
      while ((m = NEW_CLASS_RE.exec(line)) !== null) {
        const ident = m[1]!
        if (ident === lineDef || isGenericSymbol(ident) || createdSet.has(ident)) continue
        if (existingRepoDefs.has(ident)) {
          reusedSet.add(ident)
        }
      }
    }
  }

  const reused = reusedSet.size
  const created = createdSet.size
  const total = reused + created
  const reusePct =
    total < HYGIENE_MIN_REUSE_SYMBOLS
      ? null
      : Math.round((reused / total) * 100)

  return {
    reusePct,
    reused,
    created,
    reusedSymbols: [...reusedSet].sort(),
    createdSymbols: [...createdSet].sort(),
    removedSymbols: [...removedCandidates].sort(),
  }
}

/**
 * Checks whether a single line is a call site to `symbolName` matching `(?<![\w$])<name>\s*\(`
 * (excluding comment lines and definition lines).
 */
export function isSymbolCallSiteLine(line: string, symbolName: string, lang: CodeLanguage): boolean {
  if (!line || !symbolName) return false
  if (isCommentOnlyLine(line, lang)) return false
  const def = extractTopLevelDefinition(line, lang, { includeGeneric: true })
  if (def === symbolName) return false
  const callRe = new RegExp(`(?<![\\w$])${escapeRegExp(symbolName)}\\s*\\(`)
  return callRe.test(line)
}

/**
 * Analyzes a single source line for a `shortcut:` technical-debt comment and whether it includes
 * a concrete `revisit when <trigger>` clause (matching `/ponytail-debt` & ADR-0012/0013).
 */
export function analyzeShortcutCommentLine(
  line: string,
  lang: CodeLanguage,
): { readonly isShortcut: boolean; readonly hasTrigger: boolean } {
  if (!line) return { isShortcut: false, hasTrigger: false }
  let commentBody: string | null = null

  if (lang === 'python' || lang === 'ruby') {
    const hashIdx = line.indexOf('#')
    if (hashIdx >= 0) {
      commentBody = line.slice(hashIdx + 1)
    }
  } else {
    const slashIdx = line.indexOf('//')
    if (slashIdx >= 0) {
      commentBody = line.slice(slashIdx + 2)
    } else {
      const blockMatch = /\/\*([\s\S]*?)(?:\*\/|$)/.exec(line)
      if (blockMatch) {
        commentBody = blockMatch[1] ?? ''
      } else if (/^\s*\*/.test(line)) {
        commentBody = line.replace(/^\s*\*/, '')
      }
    }
  }

  if (!commentBody) return { isShortcut: false, hasTrigger: false }
  const shortcutMatch = /\bshortcut\s*:(.*)$/i.exec(commentBody)
  if (!shortcutMatch) return { isShortcut: false, hasTrigger: false }
  const afterColon = shortcutMatch[1] ?? ''
  return {
    isShortcut: true,
    hasTrigger: SHORTCUT_TRIGGER_RE.test(afterColon),
  }
}

export function scanShortcutDebtInText(
  text: string,
  lang: CodeLanguage,
): { readonly shortcutCount: number; readonly noTriggerCount: number } {
  let shortcutCount = 0
  let noTriggerCount = 0
  for (const line of text.split(/\r?\n/)) {
    const res = analyzeShortcutCommentLine(line, lang)
    if (res.isShortcut) {
      shortcutCount += 1
      if (!res.hasTrigger) noTriggerCount += 1
    }
  }
  return { shortcutCount, noTriggerCount }
}

// ---------------------------------------------------------------------------
// 3. Controlled Git Subprocess Helpers (via `cli-transport.ts`, `{ shell: false }`)
// ---------------------------------------------------------------------------

export interface GitHygieneDeps {
  readonly execFile?: ExecFileRunner
  readonly env?: NodeJS.ProcessEnv
  readonly gitBin?: string
  readonly hostId?: string | null
  readonly timeoutMs?: number
  readonly maxBufferBytes?: number
}

export interface GitCommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly exitCode?: number | string | null
  readonly timedOut?: boolean
}

/**
 * Builds the sanitized child-process environment for local `git` commands:
 * strips all 6 ambient `ORCA_*` env vars and pins `GIT_LITERAL_PATHSPECS=0`, `GIT_ICASE_PATHSPECS=0`.
 */
export function buildCleanGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = sanitizeChildEnv(baseEnv)
  clean.GIT_LITERAL_PATHSPECS = '0'
  clean.GIT_ICASE_PATHSPECS = '0'
  return clean
}

export async function runGitHygieneCommand(
  workspacePath: string,
  args: readonly string[],
  deps: GitHygieneDeps = {},
): Promise<GitCommandResult> {
  if (classifyHostKind(deps.hostId) !== 'local') {
    return { ok: false, stdout: '', stderr: 'remote_host_skipped' }
  }
  const gitBin = deps.gitBin?.trim() || 'git'
  const env = buildCleanGitEnv(deps.env ?? process.env)
  const timeoutMs = deps.timeoutMs ?? HYGIENE_GIT_TIMEOUT_MS
  const maxBufferBytes = deps.maxBufferBytes ?? HYGIENE_GIT_MAX_BUFFER_BYTES

  const res = await runOrcaCliText(
    {
      args,
      cwd: workspacePath,
      hostId: deps.hostId ?? 'local',
      timeoutMs,
      maxBufferBytes,
      pinLocalEnvironment: false,
    },
    {
      env,
      resolveCli: async () => gitBin,
      invalidateCache: () => {},
      ...(deps.execFile ? { execFile: deps.execFile } : {}),
    },
  )

  if (res.ok) {
    return { ok: true, stdout: res.stdout, stderr: res.stderr, exitCode: 0 }
  }
  return {
    ok: false,
    stdout: '',
    stderr: res.message,
    exitCode: res.exitCode ?? null,
    timedOut: res.reason === 'timeout',
  }
}

// ---------------------------------------------------------------------------
// 4. Full Local Git Hygiene Snapshot Scan (100% Fail-Open)
// ---------------------------------------------------------------------------

export interface GitHygieneScanResult {
  readonly isGitRepo: boolean
  readonly gitObserved: boolean
  readonly diffTruncated: boolean
  readonly reuse: {
    readonly reusePct: number | null
    readonly reused: number | null
    readonly created: number | null
  }
  readonly callers: {
    readonly openCount: number | null
    readonly locations: CodeHygieneDanglingCaller[]
  }
  readonly debt: {
    readonly shortcutCount: number | null
    readonly noTriggerCount: number | null
  }
  readonly errorReason?: string
}

function emptyUnobservedGitResult(isGitRepo: boolean, errorReason?: string): GitHygieneScanResult {
  return {
    isGitRepo,
    gitObserved: false,
    diffTruncated: false,
    reuse: { reusePct: null, reused: null, created: null },
    callers: { openCount: null, locations: [] },
    debt: { shortcutCount: null, noTriggerCount: null },
    ...(errorReason ? { errorReason } : {}),
  }
}

function parseGitGrepLine(line: string): { file: string; lineNum: number; content: string } | null {
  const firstColon = line.indexOf(':')
  if (firstColon <= 0) return null
  const secondColon = line.indexOf(':', firstColon + 1)
  if (secondColon <= firstColon + 1) return null
  const file = line.slice(0, firstColon).replace(/\\/g, '/')
  const lineNum = Number.parseInt(line.slice(firstColon + 1, secondColon), 10)
  if (!Number.isFinite(lineNum) || lineNum <= 0) return null
  const content = line.slice(secondColon + 1)
  return { file, lineNum, content }
}

async function readUntrackedFileAsDiff(
  workspacePath: string,
  relFile: string,
  maxRemainingBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (maxRemainingBytes <= 0) return { text: '', truncated: true }
  try {
    const absPath = path.join(workspacePath, relFile)
    const st = await fs.stat(absPath)
    if (!st.isFile()) return { text: '', truncated: false }
    if (st.size > maxRemainingBytes) {
      const fh = await fs.open(absPath, 'r')
      try {
        const buf = Buffer.alloc(maxRemainingBytes)
        const { bytesRead } = await fh.read(buf, 0, maxRemainingBytes, 0)
        const slice = buf.subarray(0, bytesRead).toString('utf8')
        const lines = slice.split(/\r?\n/)
        const body = lines.map((l) => `+${l}`).join('\n')
        return {
          text: `diff --git a/${relFile} b/${relFile}\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`,
          truncated: true,
        }
      } finally {
        await fh.close()
      }
    }
    const content = await fs.readFile(absPath, 'utf8')
    const lines = content.split(/\r?\n/)
    const body = lines.map((l) => `+${l}`).join('\n')
    return {
      text: `diff --git a/${relFile} b/${relFile}\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`,
      truncated: false,
    }
  } catch {
    return { text: '', truncated: false }
  }
}

/**
 * Runs the complete local Git Code Hygiene scan for `workspacePath`:
 *   1. Verifies `git rev-parse --is-inside-work-tree`
 *   2. Collects changed + untracked files with `> 50` files / `> 500 KiB` large-diff truncation guard
 *   3. Computes 5-language symbol reuse (`reuse_pct`, `reused`, `created`; `< 3` -> `null`)
 *   4. Detects dangling `callers_open` (`file:line`) for removed/renamed symbols with 0 definitions left
 *   5. Scans `shortcut:` comments & `noTriggerCount` (entries missing `revisit when`)
 *
 * 100% fail-open: never throws.
 */
export async function scanLocalGitHygiene(
  workspacePath: string,
  deps: GitHygieneDeps = {},
): Promise<GitHygieneScanResult> {
  if (!workspacePath || typeof workspacePath !== 'string') {
    return emptyUnobservedGitResult(false, 'invalid_workspace_path')
  }
  if (classifyHostKind(deps.hostId) !== 'local') {
    return emptyUnobservedGitResult(false, 'remote_host_skipped')
  }

  try {
    // 1. Verify Git repository
    const revParse = await runGitHygieneCommand(workspacePath, ['rev-parse', '--is-inside-work-tree'], deps)
    if (!revParse.ok || revParse.stdout.trim() !== 'true') {
      return emptyUnobservedGitResult(false, revParse.timedOut ? 'git_timeout' : 'non_git_workspace')
    }

    // 2. Collect changed tracked files (prefer HEAD so staged+unstaged are included; fallback for unborn HEAD)
    let hasHead = true
    let trackedNamesRes = await runGitHygieneCommand(workspacePath, ['diff', '--name-only', 'HEAD'], deps)
    if (!trackedNamesRes.ok) {
      hasHead = false
      const [unstagedRes, stagedRes] = await Promise.all([
        runGitHygieneCommand(workspacePath, ['diff', '--name-only'], deps),
        runGitHygieneCommand(workspacePath, ['diff', '--cached', '--name-only'], deps),
      ])
      if (unstagedRes.timedOut || stagedRes.timedOut) {
        return emptyUnobservedGitResult(true, 'git_timeout')
      }
      trackedNamesRes = {
        ok: true,
        stdout: `${unstagedRes.stdout}\n${stagedRes.stdout}`,
        stderr: '',
        exitCode: 0,
      }
    }

    const untrackedRes = await runGitHygieneCommand(
      workspacePath,
      ['ls-files', '--others', '--exclude-standard'],
      deps,
    )

    const trackedSet = new Set<string>()
    for (const line of trackedNamesRes.stdout.split(/\r?\n/)) {
      const f = line.trim().replace(/\\/g, '/')
      if (f) trackedSet.add(f)
    }
    const untrackedSet = new Set<string>()
    if (untrackedRes.ok) {
      for (const line of untrackedRes.stdout.split(/\r?\n/)) {
        const f = line.trim().replace(/\\/g, '/')
        if (f) untrackedSet.add(f)
      }
    }

    const allChangedFiles = [...new Set([...trackedSet, ...untrackedSet])].sort()
    let diffTruncated = allChangedFiles.length > HYGIENE_DIFF_MAX_FILES

    const allSourceChanged = allChangedFiles.filter(isHygieneSourceFile)
    if (allSourceChanged.length > HYGIENE_DIFF_MAX_FILES) {
      diffTruncated = true
    }
    const boundedSourceFiles = allSourceChanged.slice(0, HYGIENE_DIFF_MAX_FILES)
    const boundedTrackedSources = boundedSourceFiles.filter((f) => trackedSet.has(f))
    const boundedUntrackedSources = boundedSourceFiles.filter((f) => untrackedSet.has(f) && !trackedSet.has(f))

    // 3. Collect bounded diff for included source files
    let combinedDiff = ''
    if (boundedTrackedSources.length > 0) {
      if (hasHead) {
        const diffRes = await runGitHygieneCommand(
          workspacePath,
          ['diff', '-U0', 'HEAD', '--', ...boundedTrackedSources],
          deps,
        )
        if (diffRes.timedOut) {
          return emptyUnobservedGitResult(true, 'git_timeout')
        }
        if (diffRes.ok) combinedDiff += diffRes.stdout
      } else {
        const [d1, d2] = await Promise.all([
          runGitHygieneCommand(workspacePath, ['diff', '-U0', '--', ...boundedTrackedSources], deps),
          runGitHygieneCommand(workspacePath, ['diff', '--cached', '-U0', '--', ...boundedTrackedSources], deps),
        ])
        if (d1.timedOut || d2.timedOut) {
          return emptyUnobservedGitResult(true, 'git_timeout')
        }
        if (d1.ok) combinedDiff += d1.stdout
        if (d2.ok) combinedDiff += (combinedDiff && !combinedDiff.endsWith('\n') ? '\n' : '') + d2.stdout
      }
    }

    // Append untracked source files up to HYGIENE_DIFF_MAX_BYTES
    for (const relFile of boundedUntrackedSources) {
      const currentBytes = Buffer.byteLength(combinedDiff, 'utf8')
      if (currentBytes >= HYGIENE_DIFF_MAX_BYTES) {
        diffTruncated = true
        break
      }
      const chunk = await readUntrackedFileAsDiff(
        workspacePath,
        relFile,
        HYGIENE_DIFF_MAX_BYTES - currentBytes + 1,
      )
      if (chunk.truncated) diffTruncated = true
      if (chunk.text) combinedDiff += chunk.text
    }

    const truncatedResult = truncateDiffByBytes(combinedDiff, HYGIENE_DIFF_MAX_BYTES)
    if (truncatedResult.truncated) diffTruncated = true
    const parsedDiffFiles = parseUnifiedDiff(truncatedResult.text)

    // 4. Scan repo top-level definitions + shortcut: comments in parallel
    const [repoDefGrep, shortcutGrep] = await Promise.all([
      runGitHygieneCommand(workspacePath, ['grep', '-I', '--untracked', '-nE', REPO_DEF_GREP_ERE], deps),
      runGitHygieneCommand(workspacePath, ['grep', '-I', '--untracked', '-ni', '-e', 'shortcut:'], deps),
    ])

    const repoDefs = new Map<string, Array<{ file: string; line: number }>>()
    if (repoDefGrep.ok && repoDefGrep.stdout) {
      for (const rawLine of repoDefGrep.stdout.split(/\r?\n/)) {
        const parsed = parseGitGrepLine(rawLine)
        if (!parsed || !isHygieneSourceFile(parsed.file)) continue
        const lang = getCodeLanguage(parsed.file)
        if (!lang) continue
        const symbol = extractTopLevelDefinition(parsed.content, lang)
        if (!symbol) continue
        let list = repoDefs.get(symbol)
        if (!list) {
          list = []
          repoDefs.set(symbol, list)
        }
        list.push({ file: parsed.file, line: parsed.lineNum })
      }
    }

    const existingRepoDefNames = new Set<string>(repoDefs.keys())
    const reuseMetrics = computeReuseMetrics(parsedDiffFiles, existingRepoDefNames)

    // 5. Dangling callers (`callers_open`) for removed/renamed symbols with 0 remaining definitions
    const danglingLocations: CodeHygieneDanglingCaller[] = []
    const seenCallerKey = new Set<string>()
    const danglingCandidates = reuseMetrics.removedSymbols
      .filter((name) => !repoDefs.has(name))
      .slice(0, MAX_CALLER_CANDIDATES)

    for (const symbol of danglingCandidates) {
      if (danglingLocations.length >= MAX_CALLER_LOCATIONS) break
      const grepRes = await runGitHygieneCommand(
        workspacePath,
        ['grep', '-I', '--untracked', '-nw', '-e', symbol],
        deps,
      )
      if (!grepRes.ok || !grepRes.stdout) continue
      for (const rawLine of grepRes.stdout.split(/\r?\n/)) {
        if (danglingLocations.length >= MAX_CALLER_LOCATIONS) break
        const parsed = parseGitGrepLine(rawLine)
        if (!parsed || !isHygieneSourceFile(parsed.file)) continue
        const lang = getCodeLanguage(parsed.file)
        if (!lang) continue
        if (!isSymbolCallSiteLine(parsed.content, symbol, lang)) continue
        const key = `${symbol}:${parsed.file}:${parsed.lineNum}`
        if (seenCallerKey.has(key)) continue
        seenCallerKey.add(key)
        danglingLocations.push({ symbol, file: parsed.file, line: parsed.lineNum })
      }
    }

    danglingLocations.sort((a, b) =>
      a.file.localeCompare(b.file) || a.line - b.line || a.symbol.localeCompare(b.symbol),
    )

    // 6. `shortcut:` debt count & `noTriggerCount`
    let shortcutCount = 0
    let noTriggerCount = 0
    if (shortcutGrep.ok && shortcutGrep.stdout) {
      for (const rawLine of shortcutGrep.stdout.split(/\r?\n/)) {
        const parsed = parseGitGrepLine(rawLine)
        if (!parsed || !isHygieneSourceFile(parsed.file)) continue
        const lang = getCodeLanguage(parsed.file)
        if (!lang) continue
        const check = analyzeShortcutCommentLine(parsed.content, lang)
        if (check.isShortcut) {
          shortcutCount += 1
          if (!check.hasTrigger) noTriggerCount += 1
        }
      }
    }

    return {
      isGitRepo: true,
      gitObserved: true,
      diffTruncated,
      reuse: {
        reusePct: reuseMetrics.reusePct,
        reused: reuseMetrics.reused,
        created: reuseMetrics.created,
      },
      callers: {
        openCount: danglingLocations.length,
        locations: danglingLocations,
      },
      debt: {
        shortcutCount,
        noTriggerCount,
      },
    }
  } catch (err) {
    return emptyUnobservedGitResult(
      false,
      err instanceof Error ? err.message : 'git_hygiene_scan_failed',
    )
  }
}
