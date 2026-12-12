import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

export const DEFAULT_MANIFEST_MAX_FILES = 80;
export const DEFAULT_MANIFEST_MAX_BYTES = 2048;
export const DEFAULT_MANIFEST_MAX_DEPTH = 5;
export const DEFAULT_MANIFEST_MAX_DIRS_VISITED = 200;
export const DEFAULT_MANIFEST_CACHE_TTL_MS = 15_000;
export const DEFAULT_MANIFEST_CACHE_MAX_ENTRIES = 16;

export const VALID_MANIFEST_MODES = Object.freeze(['auto', 'force', 'off']);

const IS_WINDOWS = process.platform === 'win32';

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
]);

export function normalizeManifestMode(mode) {
  if (typeof mode !== 'string') return 'auto';
  const norm = mode.trim().toLowerCase();
  if (norm === 'off') return 'off';
  if (norm === 'force' || norm === 'always') return 'force';
  return 'auto';
}

function toPosixRel(relPath) {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function isInsideWorkspace(workspaceRoot, candidatePath) {
  const rootCmp = IS_WINDOWS ? workspaceRoot.toLowerCase() : workspaceRoot;
  const candCmp = IS_WINDOWS ? candidatePath.toLowerCase() : candidatePath;
  const rel = path.relative(rootCmp, candCmp);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function compileSimpleGlob(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`, IS_WINDOWS ? 'i' : '');
}

async function loadRootGitignoreRules(workspaceRoot) {
  const exactNames = new Set();
  const pathPrefixes = [];
  const namePatterns = [];
  const pathPatterns = [];

  let raw = '';
  try {
    raw = await fs.readFile(path.join(workspaceRoot, '.gitignore'), 'utf8');
  } catch {
    return { exactNames, pathPrefixes, namePatterns, pathPatterns };
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;

    let pat = trimmed.replace(/\\/g, '/');
    const anchored = pat.startsWith('/');
    if (anchored) pat = pat.slice(1);
    if (pat.endsWith('/')) pat = pat.slice(0, -1);
    pat = pat.replace(/\/{2,}/g, '/');
    if (!pat || pat === '.') continue;

    const hasWildcard = /[*?]/.test(pat);
    const hasSlash = pat.includes('/');

    if (!hasWildcard && !hasSlash && !anchored) {
      exactNames.add(IS_WINDOWS ? pat.toLowerCase() : pat);
    } else if (!hasWildcard) {
      pathPrefixes.push(IS_WINDOWS ? pat.toLowerCase() : pat);
    } else if (!hasSlash && !anchored) {
      namePatterns.push(compileSimpleGlob(pat));
    } else {
      pathPatterns.push(compileSimpleGlob(pat));
    }
  }

  return { exactNames, pathPrefixes, namePatterns, pathPatterns };
}

function isIgnoredEntry(entryName, entryRelPosix, gitignore) {
  const nameCmp = IS_WINDOWS ? entryName.toLowerCase() : entryName;
  // Filter .git and common noise BEFORE file/dir branching (critical for Git Worktree file-type .git)
  if (DEFAULT_IGNORED_NAMES.has(nameCmp)) return true;

  if (!gitignore) return false;
  if (gitignore.exactNames.has(nameCmp)) return true;

  const relCmp = IS_WINDOWS ? entryRelPosix.toLowerCase() : entryRelPosix;
  for (const prefix of gitignore.pathPrefixes) {
    if (relCmp === prefix || relCmp.startsWith(`${prefix}/`)) return true;
  }
  for (const re of gitignore.namePatterns) {
    if (re.test(entryName)) return true;
  }
  for (const re of gitignore.pathPatterns) {
    if (re.test(entryRelPosix)) return true;
  }
  return false;
}

// Coarse reading of `source` for callers that only need to know whether files were verified, scanned or not collected
const SOURCE_KINDS = Object.freeze({
  disabled: new Set(['off']),
  unavailable: new Set(['unavailable']),
  'exact-files': new Set(['exact-files', 'verified-hints']),
});
const SCAN_REASONS = Object.freeze({
  'forced-root': 'manifestMode=force，扫描工作区根目录',
  'expanded-dirs': '提示路径含目录，已展开扫描',
  'workspace-root-fallback': '提示路径全部未命中，回退扫描工作区根目录',
  'workspace-root': '无精确文件提示，扫描工作区根目录',
});

function sourceKindOf(source) {
  return Object.keys(SOURCE_KINDS).find((kind) => SOURCE_KINDS[kind].has(source)) || 'scan';
}

function emptyResult(source, reason, { skippedScan = false, missingHintFiles = [], elapsedMs = 0 } = {}) {
  return {
    injected: false,
    skippedScan,
    source,
    sourceKind: sourceKindOf(source),
    reason,
    files: [],
    missingHintFiles,
    truncated: false,
    truncatedReason: null,
    totalBytes: 0,
    dirsVisited: 0,
    elapsedMs,
  };
}

/**
 * Collect a strictly bounded, symlink-safe Workspace File Manifest for read-only
 * Antigravity subagents. 100% fail-open on all filesystem errors.
 */
export async function collectWorkspaceManifest(
  workspaceDir,
  {
    files = [],
    manifestMode = 'auto',
    maxFiles = DEFAULT_MANIFEST_MAX_FILES,
    maxBytes = DEFAULT_MANIFEST_MAX_BYTES,
    maxDepth = DEFAULT_MANIFEST_MAX_DEPTH,
    maxDirsVisited = DEFAULT_MANIFEST_MAX_DIRS_VISITED,
  } = {},
) {
  const t0 = performance.now();
  const mode = normalizeManifestMode(manifestMode);
  if (mode === 'off') {
    return emptyResult('off', 'manifestMode=off', { skippedScan: true, elapsedMs: 0 });
  }

  const rawWs = typeof workspaceDir === 'string' ? workspaceDir.trim() : '';
  if (!rawWs) {
    return emptyResult('unavailable', 'workspaceDir 为空', { elapsedMs: 0 });
  }

  const workspaceRoot = path.resolve(rawWs);
  try {
    const rootStat = await fs.lstat(workspaceRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      const reason = rootStat.isSymbolicLink() ? '工作区根目录是符号链接' : '工作区根目录不是目录';
      return emptyResult('unavailable', reason, { elapsedMs: Number((performance.now() - t0).toFixed(3)) });
    }
  } catch {
    return emptyResult('unavailable', '工作区根目录不存在或不可读', { elapsedMs: Number((performance.now() - t0).toFixed(3)) });
  }

  const safeMaxFiles = Number.isInteger(maxFiles) && maxFiles > 0 ? maxFiles : DEFAULT_MANIFEST_MAX_FILES;
  const safeMaxBytes = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MANIFEST_MAX_BYTES;
  const safeMaxDepth = Number.isInteger(maxDepth) && maxDepth >= 0 ? maxDepth : DEFAULT_MANIFEST_MAX_DEPTH;
  const safeMaxDirs = Number.isInteger(maxDirsVisited) && maxDirsVisited > 0
    ? maxDirsVisited
    : DEFAULT_MANIFEST_MAX_DIRS_VISITED;

  const hintFiles = Array.isArray(files)
    ? files.map((f) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
    : [];

  const verifiedFiles = [];
  const seenFiles = new Set();
  const dirHints = [];
  const seenDirs = new Set();
  const missingHintFiles = [];

  for (const hint of hintFiles) {
    if (/[*?]/.test(hint)) {
      missingHintFiles.push(hint);
      continue;
    }

    const candidate = path.isAbsolute(hint)
      ? path.resolve(hint)
      : path.resolve(workspaceRoot, hint);

    if (!isInsideWorkspace(workspaceRoot, candidate)) {
      missingHintFiles.push(hint);
      continue;
    }

    let st;
    try {
      st = await fs.lstat(candidate);
    } catch {
      missingHintFiles.push(hint);
      continue;
    }

    if (st.isSymbolicLink()) {
      missingHintFiles.push(hint);
      continue;
    }

    const relPosix = toPosixRel(path.relative(workspaceRoot, candidate));
    if (st.isFile()) {
      const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix;
      if (relPosix && !seenFiles.has(cmp)) {
        seenFiles.add(cmp);
        verifiedFiles.push(relPosix);
      }
    } else if (st.isDirectory()) {
      const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix;
      if (!seenDirs.has(cmp)) {
        seenDirs.add(cmp);
        dirHints.push({ absDir: candidate, relDir: relPosix, depth: 0 });
      }
    } else {
      missingHintFiles.push(hint);
    }
  }

  // Auto mode with all hints being verified in-workspace exact files -> 0ms skip scan
  if (
    mode === 'auto'
    && hintFiles.length > 0
    && dirHints.length === 0
    && missingHintFiles.length === 0
    && verifiedFiles.length > 0
  ) {
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + Buffer.byteLength(f, 'utf8') + 1, 0);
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
    };
  }

  // Auto mode with verified exact files + some missing hints, and no dirs to expand -> inject verified + missing notice without scanning
  if (
    mode === 'auto'
    && hintFiles.length > 0
    && dirHints.length === 0
    && verifiedFiles.length > 0
    && missingHintFiles.length > 0
  ) {
    const totalBytes = verifiedFiles.reduce((acc, f) => acc + Buffer.byteLength(f, 'utf8') + 1, 0);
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
    };
  }

  const gitignore = await loadRootGitignoreRules(workspaceRoot);

  const collected = [];
  const collectedSet = new Set();
  let totalBytes = 0;
  let truncated = false;
  let truncatedReason = null;
  let budgetExhausted = false;

  const tryAddFile = (relPosix) => {
    const cmp = IS_WINDOWS ? relPosix.toLowerCase() : relPosix;
    if (collectedSet.has(cmp)) return true;
    const lineBytes = Buffer.byteLength(relPosix, 'utf8') + 1;
    if (collected.length >= safeMaxFiles) {
      truncated = true;
      truncatedReason = truncatedReason || 'maxFiles';
      budgetExhausted = true;
      return false;
    }
    if (totalBytes + lineBytes > safeMaxBytes) {
      truncated = true;
      truncatedReason = truncatedReason || 'maxBytes';
      budgetExhausted = true;
      return false;
    }
    collectedSet.add(cmp);
    collected.push(relPosix);
    totalBytes += lineBytes;
    return true;
  };

  for (const vf of verifiedFiles) {
    if (!tryAddFile(vf)) break;
  }

  let queue;
  let source;
  if (mode === 'force' && dirHints.length === 0) {
    queue = [{ absDir: workspaceRoot, relDir: '', depth: 0 }];
    source = 'forced-root';
  } else if (dirHints.length > 0) {
    queue = dirHints;
    source = 'expanded-dirs';
  } else {
    queue = [{ absDir: workspaceRoot, relDir: '', depth: 0 }];
    source = missingHintFiles.length > 0 ? 'workspace-root-fallback' : 'workspace-root';
  }

  let dirsVisited = 0;
  let head = 0;

  while (head < queue.length && !budgetExhausted) {
    if (dirsVisited >= safeMaxDirs) {
      truncated = true;
      truncatedReason = truncatedReason || 'maxDirsVisited';
      budgetExhausted = true;
      break;
    }

    const current = queue[head++];
    dirsVisited += 1;

    let entries;
    try {
      entries = await fs.readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const ent of entries) {
      // 1. Strictly skip symbolic links (both file & dir symlinks / junctions)
      if (ent.isSymbolicLink()) continue;

      const relPosix = current.relDir ? `${current.relDir}/${ent.name}` : ent.name;

      // 2. Filter .git (including Git Worktree file-type .git) & ignored entries BEFORE file/dir branching
      if (isIgnoredEntry(ent.name, relPosix, gitignore)) continue;

      if (ent.isFile()) {
        if (!tryAddFile(relPosix)) {
          break;
        }
      } else if (ent.isDirectory()) {
        if (current.depth + 1 > safeMaxDepth) {
          truncated = true;
          truncatedReason = truncatedReason || 'maxDepth';
        } else {
          queue.push({
            absDir: path.join(current.absDir, ent.name),
            relDir: relPosix,
            depth: current.depth + 1,
          });
        }
      }
    }
  }

  return {
    injected: collected.length > 0 || missingHintFiles.length > 0,
    skippedScan: false,
    source,
    sourceKind: 'scan',
    reason: SCAN_REASONS[source] || null,
    files: collected,
    missingHintFiles,
    truncated,
    truncatedReason,
    totalBytes,
    dirsVisited,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  };
}

function buildCacheKey(workspaceDir, files, manifestMode) {
  const normWs = workspaceDir
    ? (IS_WINDOWS ? path.resolve(workspaceDir).toLowerCase() : path.resolve(workspaceDir))
    : '';
  const sortedHints = Array.isArray(files)
    ? files.map((f) => String(f ?? '').trim()).filter(Boolean).sort().join('\0')
    : '';
  const mode = normalizeManifestMode(manifestMode);
  return `${normWs}|${sortedHints}|${mode}`;
}

/**
 * 15s TTL / 16-entry LRU cache for Workspace File Manifest lookups in Sidecar Core.
 */
export function createWorkspaceManifestCache({
  ttlMs = DEFAULT_MANIFEST_CACHE_TTL_MS,
  maxEntries = DEFAULT_MANIFEST_CACHE_MAX_ENTRIES,
  now = Date.now,
  collector = collectWorkspaceManifest,
} = {}) {
  const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_MANIFEST_CACHE_TTL_MS;
  const safeMax = Number.isInteger(maxEntries) && maxEntries > 0
    ? maxEntries
    : DEFAULT_MANIFEST_CACHE_MAX_ENTRIES;
  const store = new Map();

  async function readRootMtime(workspaceDir) {
    try {
      const st = await fs.stat(path.resolve(workspaceDir));
      return st.mtimeMs;
    } catch {
      return null;
    }
  }

  async function getOrCollect(workspaceDir, options = {}) {
    const mode = normalizeManifestMode(options.manifestMode);
    if (mode === 'off' || !workspaceDir || typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
      return collector(workspaceDir, options);
    }

    const key = buildCacheKey(workspaceDir, options.files, mode);
    const currentNow = now();
    const cached = store.get(key);
    const rootMtime = await readRootMtime(workspaceDir);

    if (
      cached
      && (currentNow - cached.cachedAt) < safeTtl
      && cached.rootMtime === rootMtime
    ) {
      // Promote to MRU
      store.delete(key);
      store.set(key, cached);
      return cached.value;
    }

    const value = await collector(workspaceDir, options);
    if (store.has(key)) store.delete(key);
    store.set(key, { value, cachedAt: currentNow, rootMtime });

    while (store.size > safeMax) {
      const oldestKey = store.keys().next().value;
      store.delete(oldestKey);
    }

    return value;
  }

  return {
    get size() {
      return store.size;
    },
    getOrCollect,
    clear() {
      store.clear();
    },
  };
}
