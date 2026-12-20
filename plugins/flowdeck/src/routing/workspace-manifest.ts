/**
 * Symlink-safe, `.gitignore`-aware Readonly Workspace Manifest collector with
 * hard volume budgets (`<= 80` files / `<= 2,048 B` / depth `5` / `200` dirs)
 * and 15s TTL / 16-entry LRU cache (100% fail-open, ADR-0009 §3.1 Stage 5).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { READONLY_MANIFEST_MAX_BYTES, READONLY_MANIFEST_MAX_FILES } from './budgets.ts'

export const DEFAULT_MANIFEST_MAX_FILES = READONLY_MANIFEST_MAX_FILES
export const DEFAULT_MANIFEST_MAX_BYTES = READONLY_MANIFEST_MAX_BYTES
export const DEFAULT_MANIFEST_MAX_DEPTH = 5
export const DEFAULT_MANIFEST_MAX_DIRS_VISITED = 200
export const DEFAULT_MANIFEST_CACHE_TTL_MS = 15_000
export const DEFAULT_MANIFEST_CACHE_MAX_ENTRIES = 16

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

function isInsideWorkspace(workspaceRoot: string, candidatePath: string): boolean {
  const rootCmp = IS_WINDOWS ? workspaceRoot.toLowerCase() : workspaceRoot
  const candCmp = IS_WINDOWS ? candidatePath.toLowerCase() : candidatePath
  const rel = path.relative(rootCmp, candCmp)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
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

export type WorkspaceManifestSource =
  | 'off'
  | 'unavailable'
  | 'exact-files'
  | 'verified-hints'
  | 'forced-root'
  | 'expanded-dirs'
  | 'workspace-root-fallback'
  | 'workspace-root'

export type WorkspaceManifestSourceKind = 'disabled' | 'unavailable' | 'exact-files' | 'scan'

export interface WorkspaceManifestResult {
  injected: boolean
  skippedScan: boolean
  source: WorkspaceManifestSource
  sourceKind: WorkspaceManifestSourceKind
  reason: string | null
  files: string[]
  missingHintFiles: string[]
  truncated: boolean
  truncatedReason: 'maxFiles' | 'maxBytes' | 'maxDepth' | 'maxDirsVisited' | null
  totalBytes: number
  dirsVisited: number
  elapsedMs: number
}

const SCAN_REASONS: Readonly<Record<string, string>> = Object.freeze({
  'forced-root': 'manifestMode=force，扫描工作区根目录',
  'expanded-dirs': '提示路径含目录，已展开扫描',
  'workspace-root-fallback': '提示路径全部未命中，回退扫描工作区根目录',
  'workspace-root': '无精确文件提示，扫描工作区根目录',
})

function sourceKindOf(source: WorkspaceManifestSource): WorkspaceManifestSourceKind {
  if (source === 'off') return 'disabled'
  if (source === 'unavailable') return 'unavailable'
  if (source === 'exact-files' || source === 'verified-hints') return 'exact-files'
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
  manifestMode?: ManifestMode | string
  maxFiles?: number
  maxBytes?: number
  maxDepth?: number
  maxDirsVisited?: number
}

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
  const safeMaxDepth =
    typeof options.maxDepth === 'number' && Number.isInteger(options.maxDepth) && options.maxDepth >= 0
      ? Math.min(options.maxDepth, DEFAULT_MANIFEST_MAX_DEPTH)
      : DEFAULT_MANIFEST_MAX_DEPTH
  const safeMaxDirs =
    typeof options.maxDirsVisited === 'number' && Number.isInteger(options.maxDirsVisited) && options.maxDirsVisited > 0
      ? Math.min(options.maxDirsVisited, DEFAULT_MANIFEST_MAX_DIRS_VISITED)
      : DEFAULT_MANIFEST_MAX_DIRS_VISITED

  const hintFiles = Array.isArray(options.files)
    ? options.files.map((f) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
    : []

  const verifiedFiles: string[] = []
  const seenFiles = new Set<string>()
  const dirHints: Array<{ absDir: string; relDir: string; depth: number }> = []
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
      const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix
      if (relPosix && !seenFiles.has(cmp)) {
        seenFiles.add(cmp)
        verifiedFiles.push(relPosix)
      }
    } else if (st.isDirectory()) {
      const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix
      if (!seenDirs.has(cmp)) {
        seenDirs.add(cmp)
        dirHints.push({ absDir: candidate, relDir: relPosix, depth: 0 })
      }
    } else {
      missingHintFiles.push(hint)
    }
  }

  if (
    mode === 'auto' &&
    hintFiles.length > 0 &&
    dirHints.length === 0 &&
    missingHintFiles.length === 0 &&
    verifiedFiles.length > 0
  ) {
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + Buffer.byteLength(f, 'utf8') + 1, 0)
    return {
      injected: false,
      skippedScan: true,
      source: 'exact-files',
      sourceKind: 'exact-files',
      reason: '提示路径均为工作区内已验证的精确文件，无需扫描',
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
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + Buffer.byteLength(f, 'utf8') + 1, 0)
    return {
      injected: true,
      skippedScan: true,
      source: 'verified-hints',
      sourceKind: 'exact-files',
      reason: '提示路径含已验证的精确文件与未命中路径，未扫描工作区',
      files: verifiedFiles,
      missingHintFiles,
      truncated: false,
      truncatedReason: null,
      totalBytes,
      dirsVisited: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(3)),
    }
  }

  const gitignore = await loadRootGitignoreRules(workspaceRoot)

  const collected: string[] = []
  const collectedSet = new Set<string>()
  let totalBytes = 0
  let truncated = false
  let truncatedReason: WorkspaceManifestResult['truncatedReason'] = null
  let budgetExhausted = false

  const tryAddFile = (relPosix: string): boolean => {
    const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix
    if (collectedSet.has(cmp)) return true
    const lineBytes = Buffer.byteLength(relPosix, 'utf8') + 1
    if (collected.length >= safeMaxFiles) {
      truncated = true
      truncatedReason = truncatedReason ?? 'maxFiles'
      budgetExhausted = true
      return false
    }
    if (totalBytes + lineBytes > safeMaxBytes) {
      truncated = true
      truncatedReason = truncatedReason ?? 'maxBytes'
      budgetExhausted = true
      return false
    }
    collectedSet.add(cmp)
    collected.push(relPosix)
    totalBytes += lineBytes
    return true
  }

  for (const vf of verifiedFiles) {
    if (!tryAddFile(vf)) break
  }

  let queue: Array<{ absDir: string; relDir: string; depth: number }>
  let source: WorkspaceManifestSource
  if (mode === 'force' && dirHints.length === 0) {
    queue = [{ absDir: workspaceRoot, relDir: '', depth: 0 }]
    source = 'forced-root'
  } else if (dirHints.length > 0) {
    queue = dirHints
    source = 'expanded-dirs'
  } else {
    queue = [{ absDir: workspaceRoot, relDir: '', depth: 0 }]
    source = missingHintFiles.length > 0 ? 'workspace-root-fallback' : 'workspace-root'
  }

  let dirsVisited = 0
  let head = 0

  while (head < queue.length && !budgetExhausted) {
    if (dirsVisited >= safeMaxDirs) {
      truncated = true
      truncatedReason = truncatedReason ?? 'maxDirsVisited'
      budgetExhausted = true
      break
    }

    const current = queue[head++]
    dirsVisited += 1

    let entries
    try {
      entries = await fs.readdir(current.absDir, { withFileTypes: true })
    } catch {
      continue
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue

      const relPosix = current.relDir ? `${current.relDir}/${ent.name}` : ent.name
      if (isIgnoredEntry(ent.name, relPosix, gitignore)) continue

      if (ent.isFile()) {
        if (!tryAddFile(relPosix)) break
      } else if (ent.isDirectory()) {
        if (current.depth + 1 > safeMaxDepth) {
          truncated = true
          truncatedReason = truncatedReason ?? 'maxDepth'
        } else {
          queue.push({
            absDir: path.join(current.absDir, ent.name),
            relDir: relPosix,
            depth: current.depth + 1,
          })
        }
      }
    }
  }

  return {
    injected: collected.length > 0 || missingHintFiles.length > 0,
    skippedScan: false,
    source,
    sourceKind: 'scan',
    reason: SCAN_REASONS[source] ?? null,
    files: collected,
    missingHintFiles,
    truncated,
    truncatedReason,
    totalBytes,
    dirsVisited,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  }
}

function buildCacheKey(workspaceDir: string, files: string[] | undefined, mode: ManifestMode): string {
  const normWs = IS_WINDOWS ? path.resolve(workspaceDir).toLowerCase() : path.resolve(workspaceDir)
  const sortedHints = Array.isArray(files)
    ? files.map((f) => String(f ?? '').trim()).filter(Boolean).sort().join('\0')
    : ''
  return `${normWs}|${sortedHints}|${mode}`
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

    const key = buildCacheKey(workspaceDir, opts.files, mode)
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
