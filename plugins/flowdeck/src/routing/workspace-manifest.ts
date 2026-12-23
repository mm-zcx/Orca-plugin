/**
 * Symlink-safe, `.gitignore`-aware Readonly Workspace Map & Manifest collector with
 * hard volume budgets (`<= 80` files / `<= 2,048 B` / depth `5` / `200` dirs)
 * and 15s TTL / 16-entry LRU cache (100% fail-open, ADR-0009 §3.1 Stage 5, Spec §3).
 *
 * - When all explicit `files` hints resolve to existing files in `auto` mode, keeps
 *   the exact-files fast path (`source: 'exact-files'`, `skippedScan: true`).
 * - Otherwise builds a bounded Readonly Workspace Map:
 *   1. Scope roots (by ticket `files` hints -> path-like strings in title/body ->
 *      lexical overlap with package root metadata via `tokenizeForIndex`; fallback to
 *      one summary line per package root).
 *   2. Depth-2 directory map per scope root with recursive non-metadata file counts
 *      and common prefix written once.
 *   3. Remaining byte budget filled with verified ticket-mentioned files, then entry files.
 *   4. When over budget, drops weakest scope root(s) and appends a single omission-rule line.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { READONLY_MANIFEST_MAX_BYTES, READONLY_MANIFEST_MAX_FILES } from './budgets.ts'
import { tokenizeForIndex } from './roster-index.ts'

export const DEFAULT_MANIFEST_MAX_FILES = READONLY_MANIFEST_MAX_FILES
export const DEFAULT_MANIFEST_MAX_BYTES = READONLY_MANIFEST_MAX_BYTES
export const DEFAULT_MANIFEST_MAX_DEPTH = 5
export const DEFAULT_MANIFEST_MAX_DIRS_VISITED = 200
export const DEFAULT_MANIFEST_CACHE_TTL_MS = 15_000
export const DEFAULT_MANIFEST_CACHE_MAX_ENTRIES = 16

const PACKAGE_DISCOVERY_MAX_DEPTH = 3
const RECURSIVE_COUNT_MAX_DEPTH = 12
const RECURSIVE_COUNT_MAX_DIRS = 4_000
const TICKET_BODY_SLICE_CHARS = 1_000

export type ManifestMode = 'auto' | 'force' | 'off'
export const VALID_MANIFEST_MODES: readonly ManifestMode[] = Object.freeze(['auto', 'force', 'off'])

const IS_WINDOWS = process.platform === 'win32'

const DEFAULT_IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.orca',
  '.tar',
  '.turbo',
  '__pycache__',
  '.venv',
  'venv',
  'out',
  'target',
])

const METADATA_FILE_NAMES = new Set([
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.npmrc',
  '.nvmrc',
  '.editorconfig',
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.cjs',
  '.prettierrc.mjs',
  '.prettierignore',
  '.eslintrc',
  '.eslintrc.json',
  '.eslintrc.cjs',
  '.eslintignore',
  '.dockerignore',
  '.ds_store',
  'thumbs.db',
  '.flowdeck-skills.json',
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'npm-shrinkwrap.json',
  'cargo.lock',
  'poetry.lock',
  'gemfile.lock',
  'composer.lock',
  'tsconfig.json',
  'jsconfig.json',
  'orca-plugin.json',
  'skills-source.json',
  'license',
  'license.md',
  'license.txt',
  'changelog.md',
])

const CANONICAL_TRIAGE_LABELS = new Set([
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
])

const GENERIC_PACKAGE_TOKENS = new Set([
  'packages',
  'package',
  'plugins',
  'plugin',
  'apps',
  'app',
  'libs',
  'lib',
  'src',
  'workspace',
  'workspaces',
  'default',
  'index',
  'main',
  'core',
  'common',
  'shared',
  'with',
  'and',
  'the',
  'for',
  'from',
  'into',
  'that',
  'this',
  'all',
  'auto',
  'mode',
  'file',
  'files',
  'json',
  'md',
  'ts',
  'js',
  'mts',
  'mjs',
])

const ENTRY_FILE_STEMS = new Set([
  'index',
  'main',
  'app',
  'worker',
  'server',
  'cli',
  'mod',
  'lib',
  '__init__',
])

const ENTRY_FILE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
])

const TEST_DIR_NAMES = new Set(['__tests__', 'tests', 'test', 'fixtures', '__mocks__'])
const TEST_FILE_RE = /\.(?:test|spec|d)\.[^.]+$/i
const PURE_NUMERIC_RATIO_RE = /^\d+(?:px|rem|em|ms|s|%|kib|mib|b)?(?:\/\d+(?:px|rem|em|ms|s|%|kib|mib|b)?)+$/i

export function normalizeManifestMode(mode: unknown): ManifestMode {
  if (typeof mode !== 'string') return 'auto'
  const norm = mode.trim().toLowerCase()
  if (norm === 'off') return 'off'
  if (norm === 'force' || norm === 'always') return 'force'
  return 'auto'
}

function toPosixRel(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '')
}

function cmpPath(p: string): string {
  return IS_WINDOWS ? p.toLowerCase() : p
}

function isMetadataFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return METADATA_FILE_NAMES.has(lower) || lower.endsWith('.lock')
}

function isInsideWorkspace(workspaceRoot: string, candidatePath: string): boolean {
  const rootCmp = IS_WINDOWS ? workspaceRoot.toLowerCase() : workspaceRoot
  const candCmp = IS_WINDOWS ? candidatePath.toLowerCase() : candidatePath
  const rel = path.relative(rootCmp, candCmp)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isUnderDir(relPath: string, relDir: string): boolean {
  if (!relDir) return true
  const p = cmpPath(relPath)
  const d = cmpPath(relDir)
  return p === d || p.startsWith(`${d}/`)
}

function lineByteLength(line: string): number {
  return Buffer.byteLength(line, 'utf8') + 1
}

function compileSimpleGlob(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/::DOUBLE_STAR::/g, '.*')
  return new RegExp(`^${escaped}$`, IS_WINDOWS ? 'i' : '')
}

interface GitignoreRules {
  exactNames: Set<string>
  pathPrefixes: string[]
  namePatterns: RegExp[]
  pathPatterns: RegExp[]
}

async function loadRootGitignoreRules(workspaceRoot: string): Promise<GitignoreRules> {
  const exactNames = new Set<string>()
  const pathPrefixes: string[] = []
  const namePatterns: RegExp[] = []
  const pathPatterns: RegExp[] = []

  let raw = ''
  try {
    raw = await fs.readFile(path.join(workspaceRoot, '.gitignore'), 'utf8')
  } catch {
    return { exactNames, pathPrefixes, namePatterns, pathPatterns }
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue

    let pat = trimmed.replace(/\\/g, '/')
    const anchored = pat.startsWith('/')
    if (anchored) pat = pat.slice(1)
    if (pat.endsWith('/')) pat = pat.slice(0, -1)
    pat = pat.replace(/\/{2,}/g, '/')
    if (!pat || pat === '.') continue

    const hasWildcard = /[*?]/.test(pat)
    const hasSlash = pat.includes('/')

    if (!hasWildcard && !hasSlash && !anchored) {
      exactNames.add(IS_WINDOWS ? pat.toLowerCase() : pat)
    } else if (!hasWildcard) {
      pathPrefixes.push(IS_WINDOWS ? pat.toLowerCase() : pat)
    } else if (!hasSlash && !anchored) {
      namePatterns.push(compileSimpleGlob(pat))
    } else {
      pathPatterns.push(compileSimpleGlob(pat))
    }
  }

  return { exactNames, pathPrefixes, namePatterns, pathPatterns }
}

function isIgnoredEntry(
  entryName: string,
  entryRelPosix: string,
  gitignore: GitignoreRules | null,
): boolean {
  const nameCmp = IS_WINDOWS ? entryName.toLowerCase() : entryName
  // Filter `.git` BEFORE file/dir branching (critical for Git Worktree file-type `.git`)
  if (DEFAULT_IGNORED_NAMES.has(nameCmp)) return true

  if (!gitignore) return false
  if (gitignore.exactNames.has(nameCmp)) return true

  const relCmp = IS_WINDOWS ? entryRelPosix.toLowerCase() : entryRelPosix
  for (const prefix of gitignore.pathPrefixes) {
    if (relCmp === prefix || relCmp.startsWith(`${prefix}/`)) return true
  }
  for (const re of gitignore.namePatterns) {
    if (re.test(entryName)) return true
  }
  for (const re of gitignore.pathPatterns) {
    if (re.test(entryRelPosix)) return true
  }
  return false
}

function isPathIgnored(relPosix: string, gitignore: GitignoreRules | null): boolean {
  const parts = relPosix.split('/').filter(Boolean)
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    if (isIgnoredEntry(part, acc, gitignore)) return true
  }
  return false
}

export type WorkspaceManifestSource =
  | 'off'
  | 'unavailable'
  | 'exact-files'
  | 'verified-hints'
  | 'workspace-map'
  | 'forced-root'
  | 'expanded-dirs'
  | 'workspace-root-fallback'
  | 'workspace-root'

export type WorkspaceManifestSourceKind = 'disabled' | 'unavailable' | 'exact-files' | 'map' | 'scan'

export interface WorkspaceManifestResult {
  injected: boolean
  skippedScan: boolean
  source: WorkspaceManifestSource
  sourceKind: WorkspaceManifestSourceKind
  reason: string | null
  mapLines: string[]
  scopeRoots: string[]
  omittedScopes: string[]
  omissionNotice: string | null
  files: string[]
  missingHintFiles: string[]
  truncated: boolean
  truncatedReason: 'maxFiles' | 'maxBytes' | 'maxDepth' | 'maxDirsVisited' | 'omittedScopes' | null
  totalBytes: number
  dirsVisited: number
  elapsedMs: number
}

function sourceKindOf(source: WorkspaceManifestSource): WorkspaceManifestSourceKind {
  if (source === 'off') return 'disabled'
  if (source === 'unavailable') return 'unavailable'
  if (source === 'exact-files' || source === 'verified-hints') return 'exact-files'
  if (source === 'workspace-map') return 'map'
  return 'scan'
}

function emptyResult(
  source: WorkspaceManifestSource,
  reason: string,
  opts: { skippedScan?: boolean; missingHintFiles?: string[]; elapsedMs?: number } = {},
): WorkspaceManifestResult {
  return {
    injected: false,
    skippedScan: opts.skippedScan ?? false,
    source,
    sourceKind: sourceKindOf(source),
    reason,
    mapLines: [],
    scopeRoots: [],
    omittedScopes: [],
    omissionNotice: null,
    files: [],
    missingHintFiles: opts.missingHintFiles ?? [],
    truncated: false,
    truncatedReason: null,
    totalBytes: 0,
    dirsVisited: 0,
    elapsedMs: opts.elapsedMs ?? 0,
  }
}

export interface CollectWorkspaceManifestOptions {
  files?: string[]
  title?: string
  body?: string
  labels?: string[]
  manifestMode?: ManifestMode | string
  maxFiles?: number
  maxBytes?: number
  maxDepth?: number
  maxDirsVisited?: number
}

// ---------------------------------------------------------------------------
// Package Root Discovery & Scope Root Selection (Spec §3.2 #1)
// ---------------------------------------------------------------------------

interface DiscoveredPackageRoot {
  absDir: string
  relDir: string
  dirName: string
  exactKeys: Set<string>
  nameTokens: Set<string>
  descTokens: Set<string>
  manifestEntryRelPaths: string[]
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const st = await fs.lstat(filePath)
    if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) return null
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // fail-open
  }
  return null
}

function extractManifestEntryTargets(pkgJson: Record<string, unknown> | null, orcaJson: Record<string, unknown> | null): string[] {
  const out: string[] = []
  const addTarget = (val: unknown) => {
    if (typeof val !== 'string') return
    const cleaned = val.trim().replace(/^\.\//, '')
    if (!cleaned || /[*?]/.test(cleaned)) return
    out.push(cleaned)
  }

  if (orcaJson) {
    addTarget(orcaJson.main)
  }
  if (pkgJson) {
    addTarget(pkgJson.main)
    addTarget(pkgJson.module)
    if (typeof pkgJson.bin === 'string') {
      addTarget(pkgJson.bin)
    } else if (pkgJson.bin && typeof pkgJson.bin === 'object') {
      for (const v of Object.values(pkgJson.bin as Record<string, unknown>)) {
        addTarget(v)
      }
    }
    if (typeof pkgJson.exports === 'string') {
      addTarget(pkgJson.exports)
    } else if (pkgJson.exports && typeof pkgJson.exports === 'object') {
      const exp = pkgJson.exports as Record<string, unknown>
      const rootExp = exp['.']
      if (typeof rootExp === 'string') {
        addTarget(rootExp)
      } else if (rootExp && typeof rootExp === 'object') {
        const obj = rootExp as Record<string, unknown>
        addTarget(obj.import)
        addTarget(obj.default)
        addTarget(obj.require)
      }
    }
  }
  return out
}

function meaningfulTokens(text: unknown): Set<string> {
  const set = new Set<string>()
  for (const tok of tokenizeForIndex(text)) {
    if (tok.length < 2) continue
    if (GENERIC_PACKAGE_TOKENS.has(tok)) continue
    set.add(tok)
  }
  return set
}

async function inspectPackageRoot(
  workspaceRoot: string,
  absDir: string,
  relDir: string,
  hasPackageJson: boolean,
  hasOrcaPluginJson: boolean,
): Promise<DiscoveredPackageRoot> {
  const [pkgJson, orcaJson] = await Promise.all([
    hasPackageJson ? readJsonSafe(path.join(absDir, 'package.json')) : Promise.resolve(null),
    hasOrcaPluginJson ? readJsonSafe(path.join(absDir, 'orca-plugin.json')) : Promise.resolve(null),
  ])

  const dirName = relDir ? path.posix.basename(relDir) : path.basename(workspaceRoot)
  const exactKeys = new Set<string>()
  const addExact = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const norm = raw.trim().toLowerCase()
    if (!norm) return
    exactKeys.add(norm)
    // Also add stripped scope name for `@scope/name`
    const slashIdx = norm.lastIndexOf('/')
    if (slashIdx >= 0 && slashIdx + 1 < norm.length) {
      exactKeys.add(norm.slice(slashIdx + 1))
    }
  }
  if (relDir) addExact(dirName)
  addExact(orcaJson?.id)
  addExact(pkgJson?.name)

  const nameTokens = new Set<string>()
  for (const src of [dirName, relDir, pkgJson?.name, orcaJson?.id, orcaJson?.name]) {
    for (const tok of meaningfulTokens(src)) nameTokens.add(tok)
  }

  const descTokens = new Set<string>()
  for (const src of [pkgJson?.description, orcaJson?.description]) {
    for (const tok of meaningfulTokens(src)) {
      if (!nameTokens.has(tok)) descTokens.add(tok)
    }
  }

  const manifestEntryRelPaths = extractManifestEntryTargets(pkgJson, orcaJson)
  return {
    absDir,
    relDir,
    dirName,
    exactKeys,
    nameTokens,
    descTokens,
    manifestEntryRelPaths,
  }
}

async function discoverPackageRoots(
  workspaceRoot: string,
  gitignore: GitignoreRules,
  counter: { dirsVisited: number },
): Promise<DiscoveredPackageRoot[]> {
  const found: DiscoveredPackageRoot[] = []
  const queue: Array<{ absDir: string; relDir: string; depth: number }> = [
    { absDir: workspaceRoot, relDir: '', depth: 0 },
  ]
  let head = 0

  while (head < queue.length && counter.dirsVisited < RECURSIVE_COUNT_MAX_DIRS) {
    const cur = queue[head++]
    counter.dirsVisited += 1

    let entries
    try {
      entries = await fs.readdir(cur.absDir, { withFileTypes: true })
    } catch {
      continue
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    let hasPkg = false
    let hasOrca = false
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isFile()) continue
      if (ent.name === 'package.json') hasPkg = true
      else if (ent.name === 'orca-plugin.json') hasOrca = true
    }

    if (hasPkg || hasOrca) {
      found.push(await inspectPackageRoot(workspaceRoot, cur.absDir, cur.relDir, hasPkg, hasOrca))
    }

    // Do not descend into subdirs of a nested package root during package discovery
    if (cur.depth > 0 && (hasPkg || hasOrca)) continue
    if (cur.depth >= PACKAGE_DISCOVERY_MAX_DEPTH) continue

    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isDirectory()) continue
      const relPosix = cur.relDir ? `${cur.relDir}/${ent.name}` : ent.name
      if (isIgnoredEntry(ent.name, relPosix, gitignore)) continue
      queue.push({
        absDir: path.join(cur.absDir, ent.name),
        relDir: relPosix,
        depth: cur.depth + 1,
      })
    }
  }

  // In a multi-package workspace, exclude the container workspace root (`''`)
  const nested = found.filter((p) => p.relDir !== '')
  if (nested.length > 0) return nested

  if (found.length > 0) return found
  // Non-JS / single-root workspace without package.json -> treat workspace root itself as the single scope
  return [await inspectPackageRoot(workspaceRoot, workspaceRoot, '', false, false)]
}

interface ExtractedTicketPaths {
  slashPaths: string[]
  bareFileNames: string[]
}

function cleanCandidatePathToken(raw: string): string {
  let s = raw.trim()
  // Strip surrounding quotes/brackets/punctuation
  s = s.replace(/^[`'"([{「【（]+/, '').replace(/[`'"}\])」】），。,.;；:：]+$/, '')
  // Strip :line or :line-line suffix
  s = s.replace(/:\d+(?:-\d+)?$/, '')
  // Strip leading ./
  s = s.replace(/^\.\//, '')
  // Strip trailing slash for uniform checking
  s = s.replace(/\/+$/, '')
  return s
}

function extractPathCandidatesFromText(title?: string, body?: string): ExtractedTicketPaths {
  const combined = [typeof title === 'string' ? title : '', typeof body === 'string' ? body : '']
    .filter(Boolean)
    .join('\n')
  if (!combined) return { slashPaths: [], bareFileNames: [] }

  const slashPaths: string[] = []
  const seenSlash = new Set<string>()
  const bareFileNames: string[] = []
  const seenBare = new Set<string>()

  const addCandidate = (rawToken: string, fromBacktick: boolean) => {
    const cleaned = cleanCandidatePathToken(rawToken)
    if (!cleaned || cleaned.length > 240) return
    if (/^[a-z]+:\/\//i.test(cleaned)) return
    if (cleaned.startsWith('--') || cleaned.startsWith('<')) return
    if (/[*?\s]/.test(cleaned)) return
    if (PURE_NUMERIC_RATIO_RE.test(cleaned)) return

    if (cleaned.includes('/')) {
      if (cleaned.startsWith('/') && !cleaned.startsWith(path.sep)) return
      const key = cmpPath(cleaned)
      if (!seenSlash.has(key)) {
        seenSlash.add(key)
        slashPaths.push(cleaned)
      }
      return
    }

    if (fromBacktick && /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}$/.test(cleaned)) {
      // Avoid version strings like `1.4.318`
      if (/^\d+(?:\.\d+)+$/.test(cleaned)) return
      const key = cmpPath(cleaned)
      if (!seenBare.has(key)) {
        seenBare.add(key)
        bareFileNames.push(cleaned)
      }
    }
  }

  // 1. Backticked tokens (`path/to/file.ts` or `filename.ts`)
  const backtickRe = /`([^`\r\n]{2,240})`/g
  let m: RegExpExecArray | null
  while ((m = backtickRe.exec(combined)) !== null) {
    const inner = m[1].trim()
    if (!inner || /\s/.test(inner)) continue
    addCandidate(inner, true)
  }

  // 2. Plain-text path-like strings (outside URLs)
  const plainPathRe = /(?:^|[\s（(「【:：'"`])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+)(?::\d+(?:-\d+)?)?/g
  while ((m = plainPathRe.exec(combined)) !== null) {
    const matchStart = m.index
    const prefixCheck = combined.slice(Math.max(0, matchStart - 8), matchStart + 1)
    if (/:\/\/$/.test(prefixCheck) || /https?:\/\/\S*$/.test(prefixCheck)) continue
    addCandidate(m[1], false)
  }

  return { slashPaths, bareFileNames }
}

async function resolveVerifiedFileOrDir(
  workspaceRoot: string,
  candidateRelOrAbs: string,
  gitignore: GitignoreRules,
): Promise<{ kind: 'file' | 'dir'; relPosix: string } | null> {
  const abs = path.isAbsolute(candidateRelOrAbs)
    ? path.resolve(candidateRelOrAbs)
    : path.resolve(workspaceRoot, candidateRelOrAbs)
  if (!isInsideWorkspace(workspaceRoot, abs)) return null

  let st
  try {
    st = await fs.lstat(abs)
  } catch {
    return null
  }
  if (st.isSymbolicLink()) return null

  const relPosix = toPosixRel(path.relative(workspaceRoot, abs))
  if (!relPosix) return null
  if (isPathIgnored(relPosix, gitignore)) return null

  if (st.isFile()) return { kind: 'file', relPosix }
  if (st.isDirectory()) return { kind: 'dir', relPosix }
  return null
}

function filterMeaningfulLabels(labels: readonly string[] | undefined): string[] {
  if (!Array.isArray(labels)) return []
  const out: string[] = []
  for (const raw of labels) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if (CANONICAL_TRIAGE_LABELS.has(lower)) continue
    if (lower.startsWith('wayfinder:') || lower.startsWith('track:') || lower.startsWith('role:')) continue
    out.push(trimmed)
  }
  return out
}

interface RankedScopeRoot {
  absDir: string
  relDir: string
  pkg: DiscoveredPackageRoot | null
  score: number
  tier: number // 3 = files hint, 2 = text path, 1 = lexical overlap, 0 = all-packages fallback
}

async function resolveScopeRootsAndMentions(input: {
  workspaceRoot: string
  gitignore: GitignoreRules
  packageRoots: DiscoveredPackageRoot[]
  verifiedHintFiles: string[]
  dirHints: Array<{ absDir: string; relDir: string }>
  title?: string
  body?: string
  labels?: string[]
}): Promise<{
  scopes: RankedScopeRoot[]
  fallbackAllPackages: boolean
  mentionedFiles: string[]
  bareFileNames: string[]
}> {
  const { workspaceRoot, gitignore, packageRoots, verifiedHintFiles, dirHints, title, body, labels } = input

  const scoreByPkg = new Map<string, { score: number; tier: number }>()
  const extraDirScopes = new Map<string, { absDir: string; relDir: string; score: number; tier: number }>()
  const mentionedFiles: string[] = []
  const seenMentioned = new Set<string>()

  const addMentionedFile = (relPosix: string) => {
    const key = cmpPath(relPosix)
    if (!seenMentioned.has(key)) {
      seenMentioned.add(key)
      mentionedFiles.push(relPosix)
    }
  }

  const boostPackageForPath = (relPosix: string, tier: number, points: number, allowExtraDir: boolean) => {
    let matchedPkg: DiscoveredPackageRoot | null = null
    for (const pkg of packageRoots) {
      if (pkg.relDir && isUnderDir(relPosix, pkg.relDir)) {
        if (!matchedPkg || pkg.relDir.length > matchedPkg.relDir.length) {
          matchedPkg = pkg
        }
      }
    }
    if (matchedPkg) {
      const prev = scoreByPkg.get(matchedPkg.relDir)
      scoreByPkg.set(matchedPkg.relDir, {
        score: (prev?.score ?? 0) + points,
        tier: Math.max(prev?.tier ?? 0, tier),
      })
      return
    }
    // Also check if dirHint is an ancestor of one or more packages (e.g. `packages` or `plugins`)
    const children = packageRoots.filter((p) => p.relDir && isUnderDir(p.relDir, relPosix))
    if (children.length > 0) {
      for (const child of children) {
        const prev = scoreByPkg.get(child.relDir)
        scoreByPkg.set(child.relDir, {
          score: (prev?.score ?? 0) + points,
          tier: Math.max(prev?.tier ?? 0, tier),
        })
      }
      return
    }
    if (allowExtraDir && relPosix) {
      const key = cmpPath(relPosix)
      const prev = extraDirScopes.get(key)
      extraDirScopes.set(key, {
        absDir: path.resolve(workspaceRoot, relPosix),
        relDir: relPosix,
        score: (prev?.score ?? 0) + points,
        tier: Math.max(prev?.tier ?? 0, tier),
      })
    }
  }

  // Priority 1: explicit ticket `files` hints (verified files and directory hints)
  for (const vf of verifiedHintFiles) {
    addMentionedFile(vf)
    boostPackageForPath(vf, 3, 1_000, false)
  }
  for (const dh of dirHints) {
    if (dh.relDir) {
      boostPackageForPath(dh.relDir, 3, 1_000, true)
    }
  }

  // Priority 2: path-like strings in title and body (must exist inside workspace)
  const extracted = extractPathCandidatesFromText(title, body)
  for (const cand of extracted.slashPaths) {
    let resolved = await resolveVerifiedFileOrDir(workspaceRoot, cand, gitignore)
    if (!resolved) {
      // Try resolving relative to each discovered package root (e.g. `src/panel/App.ts`)
      const pkgMatches: Array<{ kind: 'file' | 'dir'; relPosix: string }> = []
      for (const pkg of packageRoots) {
        if (!pkg.relDir) continue
        const r = await resolveVerifiedFileOrDir(workspaceRoot, `${pkg.relDir}/${cand}`, gitignore)
        if (r) pkgMatches.push(r)
      }
      if (pkgMatches.length === 1) {
        resolved = pkgMatches[0]
      }
    }
    if (resolved) {
      if (resolved.kind === 'file') {
        addMentionedFile(resolved.relPosix)
        boostPackageForPath(resolved.relPosix, 2, 500, false)
      } else {
        boostPackageForPath(resolved.relPosix, 2, 500, false)
      }
    }
  }

  // Bare filenames in backticks that exist directly at workspace root
  for (const bare of extracted.bareFileNames) {
    const atRoot = await resolveVerifiedFileOrDir(workspaceRoot, bare, gitignore)
    if (atRoot && atRoot.kind === 'file') {
      addMentionedFile(atRoot.relPosix)
    }
  }

  // Single-root workspace (no nested packages): always select the single root
  if (packageRoots.length === 1 && packageRoots[0].relDir === '') {
    return {
      scopes: [
        {
          absDir: packageRoots[0].absDir,
          relDir: '',
          pkg: packageRoots[0],
          score: 1,
          tier: 1,
        },
      ],
      fallbackAllPackages: false,
      mentionedFiles,
      bareFileNames: extracted.bareFileNames,
    }
  }

  // Priority 3: lexical overlap between ticket (title 2x, labels 1.5x, body.slice(0, 1000) 1x)
  // and package root dirName / name / description, using roster-index's `tokenizeForIndex`.
  const titleText = typeof title === 'string' ? title : ''
  const labelText = filterMeaningfulLabels(labels).join(' ')
  const bodySlice = typeof body === 'string' ? body.slice(0, TICKET_BODY_SLICE_CHARS) : ''
  const ticketRawLower = `${titleText}\n${labelText}\n${bodySlice}`.toLowerCase()

  const titleToks = meaningfulTokens(titleText)
  const labelToks = meaningfulTokens(labelText)
  const bodyToks = meaningfulTokens(bodySlice)
  const ticketTokenWeight = new Map<string, number>()
  const addTicketWeight = (toks: Set<string>, w: number) => {
    for (const t of toks) {
      ticketTokenWeight.set(t, Math.max(ticketTokenWeight.get(t) ?? 0, w))
    }
  }
  addTicketWeight(titleToks, 2.0)
  addTicketWeight(labelToks, 1.5)
  addTicketWeight(bodyToks, 1.0)

  if (ticketTokenWeight.size > 0 && packageRoots.length > 0) {
    // Compute document frequency across discovered packages to filter workspace-ubiquitous terms
    const df = new Map<string, number>()
    for (const pkg of packageRoots) {
      const union = new Set<string>([...pkg.nameTokens, ...pkg.descTokens])
      for (const t of union) {
        df.set(t, (df.get(t) ?? 0) + 1)
      }
    }

    const pkgCount = packageRoots.length
    const lexicalScores = new Map<string, number>()
    let maxLexical = 0

    for (const pkg of packageRoots) {
      let score = 0

      // Exact package basename / id substring match (strongest lexical signal)
      for (const key of pkg.exactKeys) {
        if (key.length < 3 || GENERIC_PACKAGE_TOKENS.has(key)) continue
        const keyDf = df.get(key) ?? 0
        if (pkgCount >= 3 && keyDf >= pkgCount) continue
        if (ticketTokenWeight.has(key) || (key.includes('-') && ticketRawLower.includes(key))) {
          score += 10 * (ticketTokenWeight.get(key) ?? 1.5)
        }
      }

      for (const [tok, tw] of ticketTokenWeight) {
        const tokDf = df.get(tok) ?? 0
        if (tokDf === 0) continue
        // Skip ubiquitous tokens present in every package when there are >= 3 packages
        if (pkgCount >= 3 && tokDf >= pkgCount) continue
        const idf = Math.log(1 + pkgCount / tokDf)
        if (pkg.nameTokens.has(tok)) {
          score += 3.0 * tw * idf
        } else if (pkg.descTokens.has(tok)) {
          // Skip high-DF description boilerplate when >= 3 packages
          if (pkgCount >= 3 && tokDf / pkgCount > 0.6) continue
          score += 1.0 * tw * idf
        }
      }

      if (score > 0) {
        lexicalScores.set(pkg.relDir, score)
        if (score > maxLexical) maxLexical = score
      }
    }

    const lexicalFloor = maxLexical >= 8 ? maxLexical * 0.25 : 0
    for (const [relDir, lexScore] of lexicalScores) {
      if (lexScore < lexicalFloor) continue
      const prev = scoreByPkg.get(relDir)
      scoreByPkg.set(relDir, {
        score: (prev?.score ?? 0) + lexScore,
        tier: Math.max(prev?.tier ?? 0, 1),
      })
    }
  }

  const matchedScopes: RankedScopeRoot[] = []
  for (const pkg of packageRoots) {
    const hit = scoreByPkg.get(pkg.relDir)
    if (hit && hit.score > 0) {
      matchedScopes.push({
        absDir: pkg.absDir,
        relDir: pkg.relDir,
        pkg,
        score: hit.score,
        tier: hit.tier,
      })
    }
  }
  for (const extra of extraDirScopes.values()) {
    matchedScopes.push({
      absDir: extra.absDir,
      relDir: extra.relDir,
      pkg: null,
      score: extra.score,
      tier: extra.tier,
    })
  }

  if (matchedScopes.length > 0) {
    matchedScopes.sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier
      if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
      return a.relDir < b.relDir ? -1 : a.relDir > b.relDir ? 1 : 0
    })
    return {
      scopes: matchedScopes,
      fallbackAllPackages: false,
      mentionedFiles,
      bareFileNames: extracted.bareFileNames,
    }
  }

  // Fallback: none matched -> all package roots (each gets one summary line)
  const fallbackScopes: RankedScopeRoot[] = packageRoots
    .slice()
    .sort((a, b) => (a.relDir < b.relDir ? -1 : a.relDir > b.relDir ? 1 : 0))
    .map((pkg) => ({
      absDir: pkg.absDir,
      relDir: pkg.relDir,
      pkg,
      score: 0,
      tier: 0,
    }))

  return {
    scopes: fallbackScopes,
    fallbackAllPackages: true,
    mentionedFiles,
    bareFileNames: extracted.bareFileNames,
  }
}

// ---------------------------------------------------------------------------
// Depth-2 Directory Map & Entry File Collection (Spec §3.2 #2-#4)
// ---------------------------------------------------------------------------

interface Depth2ChildSummary {
  name: string
  fileCount: number
}

interface Depth1DirSummary {
  name: string
  directFiles: number
  totalFiles: number
  children: Depth2ChildSummary[]
}

interface ScopeScanResult {
  scope: RankedScopeRoot
  totalFiles: number
  rootDirectFiles: number
  depth1Dirs: Depth1DirSummary[]
  entryFiles: string[]
  matchedBareFiles: string[]
}

async function countRecursiveNonMetadataFiles(
  absDir: string,
  relDir: string,
  depth: number,
  gitignore: GitignoreRules,
  bareWanted: ReadonlySet<string>,
  matchedBareFiles: string[],
  counter: { dirsVisited: number },
): Promise<number> {
  if (depth > RECURSIVE_COUNT_MAX_DEPTH || counter.dirsVisited >= RECURSIVE_COUNT_MAX_DIRS) return 0
  counter.dirsVisited += 1

  let entries
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true })
  } catch {
    return 0
  }

  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  let count = 0
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue
    const relPosix = relDir ? `${relDir}/${ent.name}` : ent.name
    if (isIgnoredEntry(ent.name, relPosix, gitignore)) continue

    if (ent.isFile()) {
      if (bareWanted.size > 0 && bareWanted.has(cmpPath(ent.name))) {
        matchedBareFiles.push(relPosix)
      }
      if (!isMetadataFileName(ent.name)) {
        count += 1
      }
    } else if (ent.isDirectory()) {
      count += await countRecursiveNonMetadataFiles(
        path.join(absDir, ent.name),
        relPosix,
        depth + 1,
        gitignore,
        bareWanted,
        matchedBareFiles,
        counter,
      )
    }
  }
  return count
}

function isConventionalEntryFile(fileName: string): boolean {
  if (isMetadataFileName(fileName) || TEST_FILE_RE.test(fileName)) return false
  const ext = path.posix.extname(fileName).toLowerCase()
  if (!ENTRY_FILE_EXTENSIONS.has(ext)) return false
  const stem = path.posix.basename(fileName, path.posix.extname(fileName)).toLowerCase()
  return ENTRY_FILE_STEMS.has(stem)
}

async function collectScopeEntryFiles(
  workspaceRoot: string,
  scope: RankedScopeRoot,
  gitignore: GitignoreRules,
): Promise<string[]> {
  const srcEntries: string[] = []
  const otherEntries: string[] = []
  const fallbackSrcFiles: string[] = []
  const fallbackRootFiles: string[] = []
  const seen = new Set<string>()

  const pushUnique = (target: string[], relPosix: string) => {
    const key = cmpPath(relPosix)
    if (!seen.has(key)) {
      seen.add(key)
      target.push(relPosix)
    }
  }

  // 1. Explicit manifest entry targets (`orca-plugin.json` main / `package.json` main/exports/bin)
  for (const relTarget of scope.pkg?.manifestEntryRelPaths ?? []) {
    const candidate = scope.relDir ? `${scope.relDir}/${relTarget}` : relTarget
    const verified = await resolveVerifiedFileOrDir(workspaceRoot, candidate, gitignore)
    if (verified && verified.kind === 'file' && !isMetadataFileName(path.posix.basename(verified.relPosix))) {
      const underSrc = /(?:^|\/)src\//.test(verified.relPosix)
      pushUnique(underSrc ? srcEntries : otherEntries, verified.relPosix)
    }
  }

  // 2. Conventional entry files in `<scope>/src/` (depth 0..1 inside src) and `<scope>/` (depth 0)
  const scanDirForEntries = async (absDir: string, relDir: string, inSrc: boolean, subDepthLeft: number) => {
    let entries
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue
      const relPosix = relDir ? `${relDir}/${ent.name}` : ent.name
      if (isIgnoredEntry(ent.name, relPosix, gitignore)) continue

      if (ent.isFile()) {
        if (isConventionalEntryFile(ent.name)) {
          pushUnique(inSrc ? srcEntries : otherEntries, relPosix)
        } else if (
          inSrc &&
          fallbackSrcFiles.length < 2 &&
          !isMetadataFileName(ent.name) &&
          !TEST_FILE_RE.test(ent.name) &&
          ENTRY_FILE_EXTENSIONS.has(path.posix.extname(ent.name).toLowerCase())
        ) {
          fallbackSrcFiles.push(relPosix)
        } else if (!inSrc && !isMetadataFileName(ent.name)) {
          if (ent.name.toLowerCase() === 'readme.md') {
            pushUnique(otherEntries, relPosix)
          } else if (fallbackRootFiles.length < 2) {
            fallbackRootFiles.push(relPosix)
          }
        }
      } else if (ent.isDirectory() && subDepthLeft > 0) {
        if (TEST_DIR_NAMES.has(ent.name.toLowerCase())) continue
        await scanDirForEntries(path.join(absDir, ent.name), relPosix, inSrc, subDepthLeft - 1)
      }
    }
  }

  const srcAbs = path.join(scope.absDir, 'src')
  const srcRel = scope.relDir ? `${scope.relDir}/src` : 'src'
  try {
    const st = await fs.lstat(srcAbs)
    if (!st.isSymbolicLink() && st.isDirectory() && !isIgnoredEntry('src', srcRel, gitignore)) {
      await scanDirForEntries(srcAbs, srcRel, true, 1)
    }
  } catch {
    // no src/ dir
  }

  if (srcEntries.length === 0 && fallbackSrcFiles.length > 0) {
    pushUnique(srcEntries, fallbackSrcFiles[0])
  }

  await scanDirForEntries(scope.absDir, scope.relDir, false, 0)

  if (srcEntries.length === 0 && otherEntries.length === 0) {
    for (const rf of fallbackRootFiles) pushUnique(otherEntries, rf)
  }

  return [...srcEntries, ...otherEntries]
}

async function scanScopeRoot(
  workspaceRoot: string,
  scope: RankedScopeRoot,
  gitignore: GitignoreRules,
  bareWanted: ReadonlySet<string>,
  counter: { dirsVisited: number },
): Promise<ScopeScanResult> {
  const depth1Dirs: Depth1DirSummary[] = []
  const matchedBareFiles: string[] = []
  let rootDirectFiles = 0
  let totalFiles = 0

  counter.dirsVisited += 1
  let rootEntries
  try {
    rootEntries = await fs.readdir(scope.absDir, { withFileTypes: true })
  } catch {
    return { scope, totalFiles: 0, rootDirectFiles: 0, depth1Dirs: [], entryFiles: [], matchedBareFiles: [] }
  }
  rootEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  for (const ent of rootEntries) {
    if (ent.isSymbolicLink()) continue
    const rel1 = scope.relDir ? `${scope.relDir}/${ent.name}` : ent.name
    if (isIgnoredEntry(ent.name, rel1, gitignore)) continue

    if (ent.isFile()) {
      if (bareWanted.size > 0 && bareWanted.has(cmpPath(ent.name))) {
        matchedBareFiles.push(rel1)
      }
      if (!isMetadataFileName(ent.name)) {
        rootDirectFiles += 1
        totalFiles += 1
      }
    } else if (ent.isDirectory()) {
      const d1Abs = path.join(scope.absDir, ent.name)
      counter.dirsVisited += 1
      let d1Entries
      try {
        d1Entries = await fs.readdir(d1Abs, { withFileTypes: true })
      } catch {
        continue
      }
      d1Entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

      let d1Direct = 0
      let d1Total = 0
      const children: Depth2ChildSummary[] = []

      for (const child of d1Entries) {
        if (child.isSymbolicLink()) continue
        const rel2 = `${rel1}/${child.name}`
        if (isIgnoredEntry(child.name, rel2, gitignore)) continue

        if (child.isFile()) {
          if (bareWanted.size > 0 && bareWanted.has(cmpPath(child.name))) {
            matchedBareFiles.push(rel2)
          }
          if (!isMetadataFileName(child.name)) {
            d1Direct += 1
            d1Total += 1
          }
        } else if (child.isDirectory()) {
          const subCount = await countRecursiveNonMetadataFiles(
            path.join(d1Abs, child.name),
            rel2,
            2,
            gitignore,
            bareWanted,
            matchedBareFiles,
            counter,
          )
          if (subCount > 0) {
            children.push({ name: child.name, fileCount: subCount })
            d1Total += subCount
          }
        }
      }

      if (d1Total > 0) {
        depth1Dirs.push({
          name: ent.name,
          directFiles: d1Direct,
          totalFiles: d1Total,
          children,
        })
        totalFiles += d1Total
      }
    }
  }

  const entryFiles = await collectScopeEntryFiles(workspaceRoot, scope, gitignore)

  return {
    scope,
    totalFiles,
    rootDirectFiles,
    depth1Dirs,
    entryFiles,
    matchedBareFiles,
  }
}

function formatScopeDepth2Lines(scan: ScopeScanResult, maxChildrenPerLine?: number): string[] {
  const prefix = scan.scope.relDir ? `${scan.scope.relDir}/` : ''
  const lines: string[] = []

  if (scan.depth1Dirs.length === 0) {
    if (scan.rootDirectFiles > 0) {
      lines.push(prefix ? `${prefix}${scan.rootDirectFiles}` : `./${scan.rootDirectFiles}`)
    }
    return lines
  }

  if (scan.rootDirectFiles > 0) {
    lines.push(prefix ? `${prefix}(+${scan.rootDirectFiles})` : `./(+${scan.rootDirectFiles})`)
  }

  for (const d1 of scan.depth1Dirs) {
    const d1Prefix = `${prefix}${d1.name}/`
    if (d1.children.length === 0) {
      lines.push(`${d1Prefix}${d1.totalFiles}`)
      continue
    }

    const cap =
      typeof maxChildrenPerLine === 'number' && maxChildrenPerLine >= 0
        ? Math.min(maxChildrenPerLine, d1.children.length)
        : d1.children.length

    if (cap === 0) {
      lines.push(`${d1Prefix}${d1.totalFiles} (${d1.children.length} dirs)`)
      continue
    }

    const shown = d1.children.slice(0, cap).map((c) => `${c.name}/${c.fileCount}`)
    const hiddenCount = d1.children.length - cap
    const parts = [...shown]
    if (hiddenCount > 0) {
      parts.push(`…(+${hiddenCount} dirs, ${d1.totalFiles} total)`)
    } else if (d1.directFiles > 0) {
      parts.push(`(+${d1.directFiles})`)
    }
    lines.push(`${d1Prefix}${parts.join(' ')}`)
  }

  return lines
}

function formatScopeSummaryLine(scan: ScopeScanResult): string {
  const label = scan.scope.relDir ? `${scan.scope.relDir}/` : './'
  const dirNames = scan.depth1Dirs.map((d) => `${d.name}/${d.totalFiles}`)
  if (dirNames.length === 0) {
    return `${label}${scan.totalFiles}`
  }
  return `${label}(${scan.totalFiles}) ${dirNames.join(' ')}`
}

function formatOmissionNotice(omittedScopes: readonly string[], maxBytes: number): string | null {
  const labels = omittedScopes.map((s) => s || '.')
  const full = `按与工单的匹配度选取，已省略 ${labels.join('、')}`
  if (lineByteLength(full) <= maxBytes) return full
  const compact = `按与工单的匹配度选取，已省略 ${labels[0] ?? '其余范围'} 等 ${labels.length} 个范围`
  if (lineByteLength(compact) <= maxBytes) return compact
  const minimal = `按与工单的匹配度选取，已省略 ${labels.length} 个范围`
  if (lineByteLength(minimal) <= maxBytes) return minimal
  return null
}

function sumLinesBytes(lines: readonly string[]): number {
  let total = 0
  for (const line of lines) total += lineByteLength(line)
  return total
}

function compactSingleScopeLinesToBudget(scan: ScopeScanResult, budgetBytes: number): { lines: string[]; compacted: boolean } {
  const full = formatScopeDepth2Lines(scan)
  if (sumLinesBytes(full) <= budgetBytes) {
    return { lines: full, compacted: false }
  }

  // Try progressive folding of wide depth-2 directory lists before dropping lines
  for (const cap of [8, 4, 2, 0]) {
    const candidate = formatScopeDepth2Lines(scan, cap)
    if (sumLinesBytes(candidate) <= budgetBytes) {
      return { lines: candidate, compacted: true }
    }
  }

  // Last resort for tiny explicit maxBytes: keep priority lines (`src/` first) within budget
  const base = formatScopeDepth2Lines(scan, 0)
  const prioritized = base.slice().sort((a, b) => {
    const aSrc = /(?:^|\/)src\//.test(a) ? 0 : 1
    const bSrc = /(?:^|\/)src\//.test(b) ? 0 : 1
    if (aSrc !== bSrc) return aSrc - bSrc
    return a < b ? -1 : a > b ? 1 : 0
  })
  const kept: string[] = []
  let used = 0
  for (const line of prioritized) {
    const b = lineByteLength(line)
    if (used + b <= budgetBytes) {
      kept.push(line)
      used += b
    }
  }
  return { lines: kept, compacted: true }
}

// ---------------------------------------------------------------------------
// Main Collector Entrypoint
// ---------------------------------------------------------------------------

export async function collectWorkspaceManifest(
  workspaceDir: string | null | undefined,
  options: CollectWorkspaceManifestOptions = {},
): Promise<WorkspaceManifestResult> {
  const t0 = performance.now()
  const mode = normalizeManifestMode(options.manifestMode)
  if (mode === 'off') {
    return emptyResult('off', 'manifestMode=off', { skippedScan: true, elapsedMs: 0 })
  }

  const rawWs = typeof workspaceDir === 'string' ? workspaceDir.trim() : ''
  if (!rawWs) {
    return emptyResult('unavailable', 'workspaceDir 为空', { elapsedMs: 0 })
  }

  const workspaceRoot = path.resolve(rawWs)
  try {
    const rootStat = await fs.lstat(workspaceRoot)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      const reason = rootStat.isSymbolicLink() ? '工作区根目录是符号链接' : '工作区根目录不是目录'
      return emptyResult('unavailable', reason, { elapsedMs: Number((performance.now() - t0).toFixed(3)) })
    }
  } catch {
    return emptyResult('unavailable', '工作区根目录不存在或不可读', {
      elapsedMs: Number((performance.now() - t0).toFixed(3)),
    })
  }

  const safeMaxFiles =
    typeof options.maxFiles === 'number' && Number.isInteger(options.maxFiles) && options.maxFiles > 0
      ? Math.min(options.maxFiles, DEFAULT_MANIFEST_MAX_FILES)
      : DEFAULT_MANIFEST_MAX_FILES
  const safeMaxBytes =
    typeof options.maxBytes === 'number' && Number.isInteger(options.maxBytes) && options.maxBytes > 0
      ? Math.min(options.maxBytes, DEFAULT_MANIFEST_MAX_BYTES)
      : DEFAULT_MANIFEST_MAX_BYTES

  const hintFiles = Array.isArray(options.files)
    ? options.files.map((f) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
    : []

  const verifiedFiles: string[] = []
  const seenFiles = new Set<string>()
  const dirHints: Array<{ absDir: string; relDir: string }> = []
  const seenDirs = new Set<string>()
  const missingHintFiles: string[] = []

  for (const hint of hintFiles) {
    if (/[*?]/.test(hint)) {
      missingHintFiles.push(hint)
      continue
    }

    const candidate = path.isAbsolute(hint) ? path.resolve(hint) : path.resolve(workspaceRoot, hint)
    if (!isInsideWorkspace(workspaceRoot, candidate)) {
      missingHintFiles.push(hint)
      continue
    }

    let st
    try {
      st = await fs.lstat(candidate)
    } catch {
      missingHintFiles.push(hint)
      continue
    }

    if (st.isSymbolicLink()) {
      missingHintFiles.push(hint)
      continue
    }

    const relPosix = toPosixRel(path.relative(workspaceRoot, candidate))
    if (st.isFile()) {
      const cmp = cmpPath(relPosix)
      if (relPosix && !seenFiles.has(cmp)) {
        seenFiles.add(cmp)
        verifiedFiles.push(relPosix)
      }
    } else if (st.isDirectory()) {
      const cmp = cmpPath(relPosix)
      if (!seenDirs.has(cmp)) {
        seenDirs.add(cmp)
        dirHints.push({ absDir: candidate, relDir: relPosix })
      }
    } else {
      missingHintFiles.push(hint)
    }
  }

  // Preserved exact-files fast path (Spec §3.2, workspace-manifest.ts:313-335)
  if (
    mode === 'auto' &&
    hintFiles.length > 0 &&
    dirHints.length === 0 &&
    missingHintFiles.length === 0 &&
    verifiedFiles.length > 0
  ) {
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + lineByteLength(f), 0)
    return {
      injected: false,
      skippedScan: true,
      source: 'exact-files',
      sourceKind: 'exact-files',
      reason: '提示路径均为工作区内已验证的精确文件，无需扫描',
      mapLines: [],
      scopeRoots: [],
      omittedScopes: [],
      omissionNotice: null,
      files: verifiedFiles,
      missingHintFiles: [],
      truncated: false,
      truncatedReason: null,
      totalBytes,
      dirsVisited: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(3)),
    }
  }

  if (
    mode === 'auto' &&
    hintFiles.length > 0 &&
    dirHints.length === 0 &&
    verifiedFiles.length > 0 &&
    missingHintFiles.length > 0
  ) {
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + lineByteLength(f), 0)
    return {
      injected: true,
      skippedScan: true,
      source: 'verified-hints',
      sourceKind: 'exact-files',
      reason: '提示路径含已验证的精确文件与未命中路径，未扫描工作区',
      mapLines: [],
      scopeRoots: [],
      omittedScopes: [],
      omissionNotice: null,
      files: verifiedFiles,
      missingHintFiles,
      truncated: false,
      truncatedReason: null,
      totalBytes,
      dirsVisited: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(3)),
    }
  }

  // Readonly Workspace Map builder (Spec §3.2)
  const gitignore = await loadRootGitignoreRules(workspaceRoot)
  const counter = { dirsVisited: 0 }
  const packageRoots = await discoverPackageRoots(workspaceRoot, gitignore, counter)

  const scopeResolution = await resolveScopeRootsAndMentions({
    workspaceRoot,
    gitignore,
    packageRoots,
    verifiedHintFiles: verifiedFiles,
    dirHints,
    title: options.title,
    body: options.body,
    labels: options.labels,
  })

  const bareWanted = new Set(scopeResolution.bareFileNames.map((n) => cmpPath(n)))
  const scans: ScopeScanResult[] = []
  for (const scope of scopeResolution.scopes) {
    scans.push(await scanScopeRoot(workspaceRoot, scope, gitignore, bareWanted, counter))
  }

  // Build map blocks per scope root and drop weakest scope roots if over `safeMaxBytes`
  let keptScans = scans.slice()
  const omittedScopes: string[] = []
  let omissionNotice: string | null = null
  let mapLines: string[] = []
  let singleScopeCompacted = false
  const reservedMentionBytes = Math.min(
    sumLinesBytes(scopeResolution.mentionedFiles),
    Math.floor(safeMaxBytes * 0.25),
  )

  if (scopeResolution.fallbackAllPackages && keptScans.length > 1) {
    // Fallback mode: one compact summary line per package root
    const renderAll = (list: ScopeScanResult[]) => list.map((s) => formatScopeSummaryLine(s))
    while (keptScans.length > 1) {
      const candidateLines = renderAll(keptScans)
      const notice = omittedScopes.length > 0 ? formatOmissionNotice(omittedScopes, safeMaxBytes) : null
      const needed =
        sumLinesBytes(candidateLines) + (notice ? lineByteLength(notice) : 0) + reservedMentionBytes
      if (needed <= safeMaxBytes) {
        mapLines = candidateLines
        omissionNotice = notice
        break
      }
      const dropped = keptScans.pop()!
      omittedScopes.unshift(dropped.scope.relDir || '.')
    }
    if (mapLines.length === 0 && keptScans.length === 1) {
      const line = formatScopeSummaryLine(keptScans[0])
      const notice = omittedScopes.length > 0 ? formatOmissionNotice(omittedScopes, safeMaxBytes) : null
      const noticeBytes = notice ? lineByteLength(notice) : 0
      if (lineByteLength(line) + noticeBytes <= safeMaxBytes) {
        mapLines = [line]
        omissionNotice = notice
      } else {
        const shortLine = `${keptScans[0].scope.relDir || '.'}/${keptScans[0].totalFiles}`
        if (lineByteLength(shortLine) + noticeBytes <= safeMaxBytes) {
          mapLines = [shortLine]
          omissionNotice = notice
        }
      }
    }
  } else {
    // Scoped depth-2 directory map mode
    const blocksByScope = keptScans.map((s) => formatScopeDepth2Lines(s))
    while (keptScans.length > 1) {
      const allLines = blocksByScope.flat()
      const notice = omittedScopes.length > 0 ? formatOmissionNotice(omittedScopes, safeMaxBytes) : null
      const needed =
        sumLinesBytes(allLines) + (notice ? lineByteLength(notice) : 0) + reservedMentionBytes
      if (needed <= safeMaxBytes) {
        mapLines = allLines
        omissionNotice = notice
        break
      }
      const dropped = keptScans.pop()!
      blocksByScope.pop()
      omittedScopes.unshift(dropped.scope.relDir || '.')
    }

    if (mapLines.length === 0 && keptScans.length === 1) {
      const notice = omittedScopes.length > 0 ? formatOmissionNotice(omittedScopes, safeMaxBytes) : null
      const noticeBytes = notice ? lineByteLength(notice) : 0
      const availForSingle = Math.max(0, safeMaxBytes - noticeBytes)
      const compacted = compactSingleScopeLinesToBudget(keptScans[0], availForSingle)
      mapLines = compacted.lines
      singleScopeCompacted = compacted.compacted
      omissionNotice = notice
    }
  }

  let totalBytes = sumLinesBytes(mapLines) + (omissionNotice ? lineByteLength(omissionNotice) : 0)

  // Step 3: Fill remaining bytes with verified ticket-mentioned files first, then entry files
  const files: string[] = []
  const seenAddedFiles = new Set<string>()

  const tryAddFile = (relPosix: string): boolean => {
    const key = cmpPath(relPosix)
    if (seenAddedFiles.has(key)) return true
    if (files.length >= safeMaxFiles) return false
    const bytes = lineByteLength(relPosix)
    if (totalBytes + bytes > safeMaxBytes) return false
    seenAddedFiles.add(key)
    files.push(relPosix)
    totalBytes += bytes
    return true
  }

  // 3a. Explicitly verified ticket-mentioned files (from `options.files` and path-like strings in title/body)
  for (const mf of scopeResolution.mentionedFiles) {
    tryAddFile(mf)
  }

  // Bare filenames matched inside kept scopes (only if unique or <= 3 hits to avoid noise)
  const bareMatchesByName = new Map<string, string[]>()
  for (const scan of keptScans) {
    for (const rel of scan.matchedBareFiles) {
      const base = cmpPath(path.posix.basename(rel))
      const list = bareMatchesByName.get(base) ?? []
      list.push(rel)
      bareMatchesByName.set(base, list)
    }
  }
  for (const bare of scopeResolution.bareFileNames) {
    const matches = bareMatchesByName.get(cmpPath(bare)) ?? []
    if (matches.length >= 1 && matches.length <= 3) {
      for (const m of matches) tryAddFile(m)
    }
  }

  // 3b. Entry files interleaved round-robin across kept scope roots so every scope gets `src/` coverage
  const maxEntryRounds = keptScans.reduce((m, s) => Math.max(m, s.entryFiles.length), 0)
  for (let round = 0; round < maxEntryRounds; round += 1) {
    for (const scan of keptScans) {
      const entry = scan.entryFiles[round]
      if (!entry) continue
      tryAddFile(entry)
    }
  }

  const truncated = omittedScopes.length > 0 || singleScopeCompacted
  const truncatedReason: WorkspaceManifestResult['truncatedReason'] =
    omittedScopes.length > 0 ? 'omittedScopes' : singleScopeCompacted ? 'maxBytes' : null

  const scopeRootsOut = keptScans.map((s) => s.scope.relDir || '.')
  const reason = scopeResolution.fallbackAllPackages
    ? '未命中特定包根，已生成全部包根摘要地图'
    : omittedScopes.length > 0
      ? `已按工单匹配度生成只读工作区地图（已省略 ${omittedScopes.join('、')}）`
      : '已按工单范围生成只读工作区地图'

  return {
    injected: mapLines.length > 0 || files.length > 0 || missingHintFiles.length > 0,
    skippedScan: false,
    source: 'workspace-map',
    sourceKind: 'map',
    reason,
    mapLines,
    scopeRoots: scopeRootsOut,
    omittedScopes,
    omissionNotice,
    files,
    missingHintFiles,
    truncated,
    truncatedReason,
    totalBytes,
    dirsVisited: counter.dirsVisited,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  }
}

function buildCacheKey(
  workspaceDir: string,
  options: CollectWorkspaceManifestOptions,
  mode: ManifestMode,
): string {
  const normWs = IS_WINDOWS ? path.resolve(workspaceDir).toLowerCase() : path.resolve(workspaceDir)
  const sortedHints = Array.isArray(options.files)
    ? options.files.map((f) => String(f ?? '').trim()).filter(Boolean).sort().join('\0')
    : ''
  const title = typeof options.title === 'string' ? options.title.trim() : ''
  const body = typeof options.body === 'string' ? options.body.trim() : ''
  const labels = Array.isArray(options.labels)
    ? options.labels.map((l) => String(l ?? '').trim()).filter(Boolean).sort().join('\0')
    : ''
  const ticketSig =
    title || body || labels
      ? crypto.createHash('sha1').update(`${title}\0${labels}\0${body}`).digest('hex').slice(0, 16)
      : ''
  const limitsSig =
    options.maxBytes !== undefined || options.maxFiles !== undefined
      ? `${options.maxBytes ?? ''}:${options.maxFiles ?? ''}`
      : ''
  return `${normWs}|${sortedHints}|${mode}|${ticketSig}|${limitsSig}`
}

export interface WorkspaceManifestCache {
  readonly size: number
  getOrCollect(
    workspaceDir: string | null | undefined,
    options?: CollectWorkspaceManifestOptions,
  ): Promise<WorkspaceManifestResult>
  clear(): void
}

export function createWorkspaceManifestCache(options: {
  ttlMs?: number
  maxEntries?: number
  now?: () => number
  collector?: typeof collectWorkspaceManifest
} = {}): WorkspaceManifestCache {
  const safeTtl =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : DEFAULT_MANIFEST_CACHE_TTL_MS
  const safeMax =
    typeof options.maxEntries === 'number' && Number.isInteger(options.maxEntries) && options.maxEntries > 0
      ? options.maxEntries
      : DEFAULT_MANIFEST_CACHE_MAX_ENTRIES
  const now = options.now ?? Date.now
  const collector = options.collector ?? collectWorkspaceManifest

  const store = new Map<
    string,
    { value: WorkspaceManifestResult; cachedAt: number; rootMtime: number | null }
  >()

  async function readRootMtime(workspaceDir: string): Promise<number | null> {
    try {
      const st = await fs.stat(path.resolve(workspaceDir))
      return st.mtimeMs
    } catch {
      return null
    }
  }

  async function getOrCollect(
    workspaceDir: string | null | undefined,
    opts: CollectWorkspaceManifestOptions = {},
  ): Promise<WorkspaceManifestResult> {
    const mode = normalizeManifestMode(opts.manifestMode)
    if (mode === 'off' || !workspaceDir || typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
      return collector(workspaceDir, opts)
    }

    const key = buildCacheKey(workspaceDir, opts, mode)
    const currentNow = now()
    const cached = store.get(key)
    const rootMtime = await readRootMtime(workspaceDir)

    if (cached && currentNow - cached.cachedAt < safeTtl && cached.rootMtime === rootMtime) {
      store.delete(key)
      store.set(key, cached)
      return cached.value
    }

    const value = await collector(workspaceDir, opts)
    if (store.has(key)) store.delete(key)
    store.set(key, { value, cachedAt: currentNow, rootMtime })

    while (store.size > safeMax) {
      const oldestKey = store.keys().next().value
      if (oldestKey !== undefined) store.delete(oldestKey)
    }

    return value
  }

  return {
    get size() {
      return store.size
    },
    getOrCollect,
    clear() {
      store.clear()
    },
  }
}
