import crypto from 'node:crypto';
import nodeFs from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WINDOWS_RETRY_DELAYS_MS,
  atomicWriteJson,
  atomicWriteText,
  enqueueFileTx,
  readTextWithRetry,
  renameWithRetry,
} from '../atomic-fs.js';
import { parseFrontmatter } from '../prompt-registry.js';
import {
  MATT_DECK_MANIFEST_FILE,
  ORCA_RESERVED_SKILL_NAMES,
  TAR_MANIFEST_FILE,
  TAR_MANIFEST_SCHEMA_VERSION,
  backupParentFor,
  getReservedSkillNames,
  hashTree,
  parseTarSkillsManifest,
  projectSkillToInstalledAgents,
  readTarSkillsManifest,
  removeSkillProjection,
  writeTarSkillsManifest,
} from '../skill-projection.js';
import { generateUnifiedDiff } from './gate-evaluator.js';
import { getHarvestSummaryPath } from './harvester.js';
import { getProposal, updateProposalStatus } from './proposal-store.js';

export const DEFAULT_PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MEMBER_KEY_RE = /^([A-Za-z0-9._-]{1,128})\/([A-Za-z0-9._-]{1,128})$/;
const STANDARD_SKILL_SUBDIRS = ['scripts', 'references', 'examples'];
const RELATIVE_SUBDIR_REF_RE = /(?:^|[\s("'`\[<])\.\/([A-Za-z0-9._-]+)\//g;
const SKILL_FILE_NAME = 'SKILL.md';
const MANAGED_DATA_SUBDIRS = [['prompts', 'overrides'], ['skillopt', 'patches'], ['skills']];

function resolveDefaultGlobalSkillsDir(homeDir = '') {
  const baseHome = typeof homeDir === 'string' && homeDir.trim()
    ? path.resolve(homeDir.trim())
    : os.homedir();
  return path.join(baseHome, '.agents', 'skills');
}

function sha256Hex(content) {
  if (Buffer.isBuffer(content)) {
    return crypto.createHash('sha256').update(content).digest('hex');
  }
  return crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex');
}

function isSafeSegment(value) {
  return typeof value === 'string' && SAFE_SEGMENT_RE.test(value) && value !== '.' && value !== '..';
}

function normalizePathKey(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(candidatePath, parentDir) {
  if (!candidatePath || !parentDir) return false;
  const child = normalizePathKey(candidatePath);
  const parent = normalizePathKey(parentDir);
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isSkillsJsonPath(targetPath) {
  return path.basename(path.resolve(targetPath)).toLowerCase() === 'skills.json';
}

function isStrictlyInside(candidatePath, parentDir) {
  return Boolean(candidatePath && parentDir)
    && isPathInside(candidatePath, parentDir)
    && normalizePathKey(candidatePath) !== normalizePathKey(parentDir);
}

function realpathOrResolve(targetPath) {
  let current = path.resolve(targetPath);
  const missingSegments = [];
  for (;;) {
    try {
      return path.join(nodeFs.realpathSync(current), ...missingSegments);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missingSegments);
      missingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isForbiddenDataDirWrite(targetPath, resolvedDataDir) {
  const realTargetDir = realpathOrResolve(path.dirname(path.resolve(targetPath)));
  const realDataDir = realpathOrResolve(resolvedDataDir);
  const probes = [path.resolve(targetPath), path.join(realTargetDir, path.basename(targetPath))];
  if (!probes.some((probe) => isStrictlyInside(probe, resolvedDataDir) || isStrictlyInside(probe, realDataDir))) {
    return false;
  }
  return !MANAGED_DATA_SUBDIRS.some((segments) => {
    const managed = path.join(resolvedDataDir, ...segments);
    return probes.some((probe) => isStrictlyInside(probe, managed));
  });
}

/**
 * Inspect every existing path segment from `rootDir` (inclusive) down to `targetPath` (inclusive)
 * using lstat. Never traverses any symbolic link (including Managed Symlinks).
 */
function findSymlinkSegmentSync(rootDir, targetPath) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = rootDir ? path.resolve(rootDir) : '';

  // Always check targetPath and its parent directory directly
  for (const probe of [path.dirname(resolvedTarget), resolvedTarget]) {
    try {
      const lst = nodeFs.lstatSync(probe);
      if (lst.isSymbolicLink()) return probe;
    } catch {
      // Missing segment is ok until created
    }
  }

  if (resolvedRoot && isPathInside(resolvedTarget, resolvedRoot)) {
    try {
      const rootLst = nodeFs.lstatSync(resolvedRoot);
      if (rootLst.isSymbolicLink()) return resolvedRoot;
    } catch {
      // Root doesn't exist yet
    }
    const rel = path.relative(resolvedRoot, resolvedTarget);
    let current = resolvedRoot;
    for (const seg of rel.split(path.sep).filter(Boolean)) {
      current = path.join(current, seg);
      try {
        const lst = nodeFs.lstatSync(current);
        if (lst.isSymbolicLink()) return current;
      } catch {
        break;
      }
    }
  }

  return null;
}

async function findSymlinkSegmentAsync(rootDir, targetPath) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = rootDir ? path.resolve(rootDir) : '';

  for (const probe of [path.dirname(resolvedTarget), resolvedTarget]) {
    try {
      const lst = await fs.lstat(probe);
      if (lst.isSymbolicLink()) return probe;
    } catch {
      // ignore ENOENT
    }
  }

  if (resolvedRoot && isPathInside(resolvedTarget, resolvedRoot)) {
    try {
      const rootLst = await fs.lstat(resolvedRoot);
      if (rootLst.isSymbolicLink()) return resolvedRoot;
    } catch {
      // ignore ENOENT
    }
    const rel = path.relative(resolvedRoot, resolvedTarget);
    let current = resolvedRoot;
    for (const seg of rel.split(path.sep).filter(Boolean)) {
      current = path.join(current, seg);
      try {
        const lst = await fs.lstat(current);
        if (lst.isSymbolicLink()) return current;
      } catch {
        break;
      }
    }
  }

  return null;
}

function readDeckManagedNamesSync(canonicalRoot) {
  const names = new Set();
  if (!canonicalRoot) return names;
  try {
    const raw = nodeFs.readFileSync(path.join(canonicalRoot, MATT_DECK_MANIFEST_FILE), 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (Array.isArray(parsed?.skills)) {
      for (const item of parsed.skills) {
        if (typeof item === 'string' && item.trim()) names.add(item.trim().toLowerCase());
      }
    } else if (parsed?.skills && typeof parsed.skills === 'object') {
      for (const key of Object.keys(parsed.skills)) {
        if (key.trim()) names.add(key.trim().toLowerCase());
      }
    }
  } catch {
    // Missing or unreadable deck manifest
  }
  return names;
}

function readTarSkillsManifestSync(canonicalRoot) {
  if (!canonicalRoot) return null;
  try {
    const raw = nodeFs.readFileSync(path.join(canonicalRoot, TAR_MANIFEST_FILE), 'utf8');
    return parseTarSkillsManifest(JSON.parse(raw.replace(/^\uFEFF/, '')));
  } catch {
    return null;
  }
}

function collectReservedSet(extraReserved = null) {
  const out = new Set(ORCA_RESERVED_SKILL_NAMES);
  if (extraReserved) {
    for (const item of extraReserved) {
      if (typeof item === 'string' && item.trim()) {
        out.add(item.trim().toLowerCase());
      }
    }
  }
  return out;
}

async function atomicWriteBuffer(targetPath, buffer) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmpPath, buffer);
    await renameWithRetry(tmpPath, targetPath, { delays: WINDOWS_RETRY_DELAYS_MS });
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await readTextWithRetry(filePath);
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

async function fileExists(targetPath) {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function normalizeScope(rawScope, assetClass, targetType) {
  const s = String(rawScope ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'workspace' || s === 'workspace-overlay' || s === 'l3-workspace') return 'workspace';
  if (s === 'global' || s === 'global-overlay' || s === 'global-tar-managed' || s === 'l2-global') return 'global';
  if (s === 'patch') return 'patch';
  if (s === 'inplace') return 'inplace';
  if (s === 'l2-override') {
    return assetClass === 'C' && targetType === 'skill' ? 'patch' : 'global';
  }
  return s;
}

function inferAssetClass(proposal) {
  const raw = String(proposal?.assetClass ?? '').trim().toUpperCase();
  if (raw === 'A' || raw === 'B' || raw === 'C' || raw === 'D') {
    return raw;
  }
  if (proposal?.targetType === 'prompt') {
    const key = String(proposal?.memberKey ?? '').trim();
    return key.startsWith('builtin/') ? 'C' : 'D';
  }
  if (proposal?.targetType === 'skill') {
    return 'A';
  }
  return '';
}

function deriveSkillName(proposal) {
  const fromTarget = String(proposal?.targetName ?? '').trim();
  if (isSafeSegment(fromTarget)) return fromTarget;

  const cand = String(proposal?.candidateContent ?? '');
  if (cand) {
    const fm = parseFrontmatter(cand);
    const fromFm = typeof fm?.data?.name === 'string' ? fm.data.name.trim() : '';
    if (isSafeSegment(fromFm)) return fromFm;
  }

  if (proposal?.sourcePath) {
    const parentName = path.basename(path.dirname(path.resolve(proposal.sourcePath)));
    if (isSafeSegment(parentName)) return parentName;
  }

  return '';
}

function parseMemberKey(rawKey) {
  const key = String(rawKey ?? '').trim();
  const match = MEMBER_KEY_RE.exec(key);
  if (!match) return null;
  const [, ns, slug] = match;
  if (!isSafeSegment(ns) || !isSafeSegment(slug)) return null;
  return { ns, slug, key: `${ns}/${slug}` };
}

/**
 * Inspect skill ownership under the strict Q1=B closed-world matrix.
 */
export function inspectSkillOwnership({
  skillName,
  globalSkillsDir = '',
  homeDir = '',
  reservedSkillNames = null,
  proposalKind = 'refinement',
} = {}) {
  const cleanName = String(skillName ?? '').trim();
  const lower = cleanName.toLowerCase();
  const canonicalRoot = globalSkillsDir && typeof globalSkillsDir === 'string' && globalSkillsDir.trim()
    ? path.resolve(globalSkillsDir.trim())
    : resolveDefaultGlobalSkillsDir(homeDir);

  const reserved = collectReservedSet(reservedSkillNames);
  if (lower && reserved.has(lower)) {
    return {
      category: 'reserved',
      code: 'RESERVED_ORCA_SKILL_NAME',
      canWriteGlobal: false,
      canWriteWorkspace: false,
      canExportPatch: false,
      allowedScopes: [],
      canonicalRoot,
      ownership: null,
    };
  }

  const deckManaged = readDeckManagedNamesSync(canonicalRoot);
  if (lower && deckManaged.has(lower)) {
    return {
      category: 'deck-managed',
      code: 'DECK_OWNED_SKILL_PATCH_ONLY',
      canWriteGlobal: false,
      canWriteWorkspace: false,
      canExportPatch: true,
      allowedScopes: ['patch'],
      canonicalRoot,
      ownership: 'mattpocock-deck',
    };
  }

  const tarManifest = readTarSkillsManifestSync(canonicalRoot);
  const tarEntry = tarManifest?.skills?.[cleanName] || null;
  if (tarEntry) {
    return {
      category: 'tar-managed',
      code: null,
      canWriteGlobal: true,
      canWriteWorkspace: true,
      canExportPatch: true,
      allowedScopes: ['global', 'workspace', 'patch'],
      canonicalRoot,
      ownership: tarEntry.ownership || 'bundled',
      evolved: Boolean(tarEntry.evolved),
    };
  }

  // Brand-new skill incubation (canonical dir does not exist yet) is permitted as TAR-incubated
  const canonicalSkillDir = cleanName ? path.join(canonicalRoot, cleanName) : '';
  let canonicalExists = false;
  if (canonicalSkillDir) {
    try {
      nodeFs.lstatSync(canonicalSkillDir);
      canonicalExists = true;
    } catch {
      canonicalExists = false;
    }
  }
  if (proposalKind === 'incubation' && !canonicalExists) {
    return {
      category: 'tar-incubated',
      code: null,
      canWriteGlobal: true,
      canWriteWorkspace: true,
      canExportPatch: true,
      allowedScopes: ['global', 'workspace', 'patch'],
      canonicalRoot,
      ownership: 'incubated',
      evolved: false,
    };
  }

  return {
    category: 'unmanaged',
    code: 'UNMANAGED_SKILL_GLOBAL_FORBIDDEN',
    canWriteGlobal: false,
    canWriteWorkspace: true,
    canExportPatch: true,
    allowedScopes: ['patch', 'workspace'],
    canonicalRoot,
    ownership: null,
  };
}

/**
 * Resolve and validate the exact write target path under the strict Q1=B closed-world matrix.
 */
export function resolveApplyTarget({
  proposal,
  scope = '',
  workspace = '',
  globalSkillsDir = '',
  homeDir = '',
  dataDir,
  pluginRoot = DEFAULT_PACKAGE_DIR,
  reservedSkillNames = null,
  isRemote = false,
} = {}) {
  if (!dataDir) {
    return { ok: false, code: 'MISSING_DATA_DIR', error: 'resolveApplyTarget requires dataDir' };
  }
  if (!proposal || typeof proposal !== 'object') {
    return { ok: false, code: 'INVALID_PROPOSAL', error: 'proposal object is required' };
  }

  const assetClass = inferAssetClass(proposal);
  if (!assetClass) {
    return {
      ok: false,
      code: 'UNSUPPORTED_ASSET_CLASS',
      error: `Unsupported or missing assetClass "${String(proposal.assetClass ?? '')}"`,
    };
  }

  const targetType = proposal.targetType;
  if (targetType !== 'skill' && targetType !== 'prompt') {
    return {
      ok: false,
      code: 'INVALID_TARGET_TYPE',
      error: `Invalid targetType "${String(targetType)}"; expected "skill" or "prompt"`,
    };
  }

  const resolvedDataDir = path.resolve(dataDir);
  const resolvedPluginRoot = path.resolve(pluginRoot || DEFAULT_PACKAGE_DIR);
  const resolvedWorkspace = typeof workspace === 'string' && workspace.trim()
    ? path.resolve(workspace.trim())
    : '';
  const effectiveGlobalSkillsDir = globalSkillsDir && typeof globalSkillsDir === 'string' && globalSkillsDir.trim()
    ? path.resolve(globalSkillsDir.trim())
    : resolveDefaultGlobalSkillsDir(homeDir);

  if (isSkillsJsonPath(effectiveGlobalSkillsDir)) {
    return {
      ok: false,
      code: 'FORBIDDEN_TARGET_PATH',
      error: 'Refusing Priority 5 ~/.gemini/config/skills.json target',
    };
  }

  const normScope = normalizeScope(scope, assetClass, targetType);
  const sourcePathResolved = proposal.sourcePath ? path.resolve(proposal.sourcePath) : '';

  const validateSafety = (targetPath, { allowSameAsSource = false } = {}) => {
    const resolvedTarget = path.resolve(targetPath);
    if (isSkillsJsonPath(resolvedTarget)) {
      return {
        ok: false,
        code: 'FORBIDDEN_TARGET_PATH',
        error: 'Refusing Priority 5 skills.json target',
      };
    }
    if (isPathInside(resolvedTarget, resolvedPluginRoot)) {
      return {
        ok: false,
        code: 'FORBIDDEN_PLUGIN_ROOT_WRITE',
        error: `Refusing write inside pluginRoot "${resolvedPluginRoot}": "${resolvedTarget}"`,
      };
    }
    if (isForbiddenDataDirWrite(resolvedTarget, resolvedDataDir)) {
      return {
        ok: false,
        code: 'FORBIDDEN_DATA_DIR_WRITE',
        error: `Refusing write inside dataDir "${resolvedDataDir}" outside managed override/patch directories: "${resolvedTarget}"`,
      };
    }
    if (!allowSameAsSource && sourcePathResolved && normalizePathKey(resolvedTarget) === normalizePathKey(sourcePathResolved)) {
      return {
        ok: false,
        code: 'FORBIDDEN_SOURCE_MUTATION',
        error: `Tier ${assetClass} must not mutate sourcePath "${sourcePathResolved}" in place`,
      };
    }
    const packsDir = path.join(resolvedDataDir, 'prompts', 'packs');
    if (isPathInside(resolvedTarget, packsDir)) {
      return {
        ok: false,
        code: 'FORBIDDEN_SOURCE_MUTATION',
        error: `Refusing write inside managed snapshot pack directory "${packsDir}"`,
      };
    }
    return null;
  };

  // =========================================================================
  // SKILL TARGETS — Strict Q1=B closed-world ownership & symlink isolation
  // =========================================================================
  if (targetType === 'skill') {
    const skillName = deriveSkillName(proposal);
    if (!skillName) {
      return { ok: false, code: 'INVALID_TARGET_NAME', error: 'Skill proposal requires a safe targetName' };
    }

    // 1. Check Q1=B ownership (Reserved / Deck / TAR-managed / Unmanaged)
    const ownershipInfo = inspectSkillOwnership({
      skillName,
      globalSkillsDir: effectiveGlobalSkillsDir,
      homeDir,
      reservedSkillNames,
      proposalKind: proposal.proposalKind || 'refinement',
    });

    if (ownershipInfo.category === 'reserved') {
      return {
        ok: false,
        code: 'RESERVED_ORCA_SKILL_NAME',
        error: `RESERVED_ORCA_SKILL_NAME: skill "${skillName}" is a reserved Orca built-in skill and cannot be modified`,
      };
    }

    // Check Tier B sourcePath safety before deciding mode (catches .zshrc, config.json, symlinks, non-SKILL.md)
    if (assetClass === 'B' && sourcePathResolved && normScope !== 'patch') {
      const earlyGuard = validateSafety(sourcePathResolved, { allowSameAsSource: true });
      if (earlyGuard) return earlyGuard;

      const baseHome = typeof homeDir === 'string' && homeDir.trim()
        ? path.resolve(homeDir.trim())
        : os.homedir();
      const possibleRoots = [
        effectiveGlobalSkillsDir,
        path.join(baseHome, '.agents', 'skills'),
        path.join(baseHome, '.claude', 'skills'),
        path.join(baseHome, '.gemini', 'config', 'skills'),
        ...(resolvedWorkspace ? [path.join(resolvedWorkspace, '.agents', 'skills'), path.join(resolvedWorkspace, '.claude', 'skills')] : []),
      ];
      for (const root of possibleRoots) {
        if (isPathInside(sourcePathResolved, root)) {
          const sym = findSymlinkSegmentSync(root, sourcePathResolved);
          if (sym) {
            return {
              ok: false,
              code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
              error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing to write through symbolic link "${sym}"`,
            };
          }
        }
      }
      // Also check direct lstat on sourcePath/dir even if outside known roots
      const directSym = findSymlinkSegmentSync('', sourcePathResolved);
      if (directSym) {
        return {
          ok: false,
          code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
          error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing to write through symbolic link "${directSym}"`,
        };
      }

      if (path.basename(sourcePathResolved) !== SKILL_FILE_NAME) {
        return {
          ok: false,
          code: 'FORBIDDEN_TARGET_PATH',
          error: `Skill target file name must be SKILL.md: "${sourcePathResolved}"`,
        };
      }
      const wsSkillsRoot = resolvedWorkspace ? path.join(resolvedWorkspace, '.agents', 'skills') : '';
      const isCanonicalDirect = normalizePathKey(path.dirname(sourcePathResolved))
        === normalizePathKey(path.join(effectiveGlobalSkillsDir, skillName));
      const isWorkspaceDirect = Boolean(
        wsSkillsRoot
        && normalizePathKey(path.dirname(sourcePathResolved)) === normalizePathKey(path.join(wsSkillsRoot, skillName)),
      );
      if (!isCanonicalDirect && !isWorkspaceDirect) {
        return {
          ok: false,
          code: 'FORBIDDEN_TARGET_PATH',
          error: `Q1=B forbids writing outside canonical <globalSkillsDir>/<skill>/SKILL.md or <workspace>/.agents/skills/<skill>/SKILL.md: "${sourcePathResolved}"`,
        };
      }
    }

    // 2. Deck-managed skill: strictly patch-only!
    if (ownershipInfo.category === 'deck-managed') {
      if (normScope && normScope !== 'patch') {
        return {
          ok: false,
          code: 'DECK_OWNED_SKILL_PATCH_ONLY',
          error: `DECK_OWNED_SKILL_PATCH_ONLY: skill "${skillName}" is managed by mattpocock-deck (.matt-deck-skills.json); only read-only patch export is allowed`,
        };
      }
      const targetDir = path.join(resolvedDataDir, 'skillopt', 'patches');
      const targetPath = path.join(targetDir, `${proposal.runId || 'run'}-${proposal.proposalId || skillName}.patch`);
      const guardErr = validateSafety(targetPath, { allowSameAsSource: false });
      if (guardErr) return guardErr;
      return {
        ok: true,
        assetClass,
        targetType,
        scope: 'patch',
        mode: 'patch',
        targetDir,
        targetPath,
        skillName,
        memberKey: '',
        workspace: '',
        ownershipCategory: 'deck-managed',
        ownership: 'mattpocock-deck',
        canonicalRoot: effectiveGlobalSkillsDir,
      };
    }

    // 3. Determine effective scope
    let resolvedScope = normScope;
    if (!resolvedScope) {
      if (assetClass === 'C') {
        resolvedScope = 'patch';
      } else if (assetClass === 'B' && sourcePathResolved) {
        const wsSkillsRoot = resolvedWorkspace ? path.join(resolvedWorkspace, '.agents', 'skills') : '';
        if (wsSkillsRoot && isPathInside(sourcePathResolved, wsSkillsRoot)) {
          resolvedScope = 'workspace';
        } else {
          resolvedScope = 'global';
        }
      } else if (ownershipInfo.canWriteGlobal) {
        resolvedScope = 'global';
      } else {
        resolvedScope = 'patch';
      }
    }
    if (resolvedScope === 'inplace') {
      const wsSkillsRoot = resolvedWorkspace ? path.join(resolvedWorkspace, '.agents', 'skills') : '';
      resolvedScope = wsSkillsRoot && sourcePathResolved && isPathInside(sourcePathResolved, wsSkillsRoot)
        ? 'workspace'
        : 'global';
    }

    if (resolvedScope !== 'patch' && resolvedScope !== 'workspace' && resolvedScope !== 'global') {
      return { ok: false, code: 'INVALID_SCOPE', error: `Invalid skill scope "${resolvedScope}"` };
    }

    // 4. Patch export (always safe)
    if (resolvedScope === 'patch') {
      const targetDir = path.join(resolvedDataDir, 'skillopt', 'patches');
      const targetPath = path.join(targetDir, `${proposal.runId || 'run'}-${proposal.proposalId || skillName}.patch`);
      const guardErr = validateSafety(targetPath, { allowSameAsSource: false });
      if (guardErr) return guardErr;
      return {
        ok: true,
        assetClass,
        targetType,
        scope: 'patch',
        mode: 'patch',
        targetDir,
        targetPath,
        skillName,
        memberKey: '',
        workspace: '',
        ownershipCategory: ownershipInfo.category,
        ownership: ownershipInfo.ownership,
        canonicalRoot: effectiveGlobalSkillsDir,
      };
    }

    // 5. Workspace-scoped real-dir overlay (local workspace only, non-symlink)
    if (resolvedScope === 'workspace') {
      if (isRemote) {
        return {
          ok: false,
          code: 'REMOTE_WORKSPACE_WRITE_FORBIDDEN',
          error: 'Workspace-scoped skill overlays are only supported on local desktop workspaces',
        };
      }
      if (!resolvedWorkspace) {
        return { ok: false, code: 'MISSING_WORKSPACE', error: 'scope="workspace" requires a non-empty local workspace path' };
      }
      const wsSkillsRoot = path.join(resolvedWorkspace, '.agents', 'skills');
      const targetDir = path.join(wsSkillsRoot, skillName);
      const targetPath = path.join(targetDir, SKILL_FILE_NAME);
      const sym = findSymlinkSegmentSync(wsSkillsRoot, targetPath);
      if (sym) {
        return {
          ok: false,
          code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
          error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing workspace overlay through symbolic link "${sym}"`,
        };
      }
      const allowSame = assetClass === 'B';
      const guardErr = validateSafety(targetPath, { allowSameAsSource: allowSame });
      if (guardErr) return guardErr;
      return {
        ok: true,
        assetClass,
        targetType,
        scope: 'workspace',
        mode: assetClass === 'B' ? 'inplace' : 'overlay',
        targetDir,
        targetPath,
        skillName,
        memberKey: '',
        workspace: resolvedWorkspace,
        ownershipCategory: ownershipInfo.category,
        ownership: ownershipInfo.ownership,
        canonicalRoot: effectiveGlobalSkillsDir,
      };
    }

    // 6. Global Canonical Overlay — STRICTLY restricted to .tar-skills.json owned real dirs (or new incubation)
    if (!ownershipInfo.canWriteGlobal) {
      return {
        ok: false,
        code: 'UNMANAGED_SKILL_GLOBAL_FORBIDDEN',
        error: `UNMANAGED_SKILL_GLOBAL_FORBIDDEN: skill "${skillName}" is not managed by TAR (.tar-skills.json). Export a read-only patch, use a local workspace overlay, or explicitly opt into TAR skill management in the panel.`,
      };
    }

    const targetDir = path.join(effectiveGlobalSkillsDir, skillName);
    const targetPath = path.join(targetDir, SKILL_FILE_NAME);
    const sym = findSymlinkSegmentSync(effectiveGlobalSkillsDir, targetPath);
    if (sym) {
      return {
        ok: false,
        code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
        error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing global canonical write through symbolic link "${sym}"`,
      };
    }

    const allowSame = assetClass === 'B' || ownershipInfo.category === 'tar-managed';
    const guardErr = validateSafety(targetPath, { allowSameAsSource: allowSame });
    if (guardErr) return guardErr;

    return {
      ok: true,
      assetClass,
      targetType,
      scope: 'global',
      mode: assetClass === 'B' ? 'inplace' : 'global-tar-managed',
      targetDir,
      targetPath,
      skillName,
      memberKey: '',
      workspace: '',
      ownershipCategory: ownershipInfo.category,
      ownership: ownershipInfo.ownership,
      canonicalRoot: effectiveGlobalSkillsDir,
    };
  }

  // =========================================================================
  // PROMPT TARGETS — Tier C (builtin -> L2) & Tier D (user-imported -> L2/L3)
  // =========================================================================
  if (assetClass === 'C') {
    const parsedKey = parseMemberKey(proposal.memberKey);
    if (!parsedKey || parsedKey.ns !== 'builtin') {
      return {
        ok: false,
        code: 'INVALID_MEMBER_KEY',
        error: `Tier C prompt requires a "builtin/<slug>" memberKey, got "${String(proposal.memberKey ?? '')}"`,
      };
    }
    if (normScope && normScope !== 'global') {
      return {
        ok: false,
        code: 'INVALID_SCOPE',
        error: `Tier C builtin/* prompt must write to L2 global override, got scope "${normScope}"`,
      };
    }
    const targetDir = path.join(resolvedDataDir, 'prompts', 'overrides', 'builtin');
    const targetPath = path.join(targetDir, `${parsedKey.slug}.md`);
    const guardErr = validateSafety(targetPath, { allowSameAsSource: false });
    if (guardErr) return guardErr;

    return {
      ok: true,
      assetClass,
      targetType,
      scope: 'global',
      mode: 'l2-override',
      targetDir,
      targetPath,
      skillName: '',
      memberKey: parsedKey.key,
      workspace: '',
      ownershipCategory: 'prompt-builtin',
      ownership: 'builtin',
      canonicalRoot: effectiveGlobalSkillsDir,
    };
  }

  // Tier D (user-imported prompts)
  const parsedKey = parseMemberKey(proposal.memberKey);
  if (!parsedKey) {
    return {
      ok: false,
      code: 'INVALID_MEMBER_KEY',
      error: `Tier D prompt requires a valid "<namespace>/<slug>" memberKey, got "${String(proposal.memberKey ?? '')}"`,
    };
  }
  const resolvedScope = normScope || 'global';
  if (resolvedScope !== 'global' && resolvedScope !== 'workspace') {
    return { ok: false, code: 'INVALID_SCOPE', error: `Invalid Tier D scope "${resolvedScope}"` };
  }
  if (resolvedScope === 'workspace') {
    if (isRemote) {
      return {
        ok: false,
        code: 'REMOTE_WORKSPACE_WRITE_FORBIDDEN',
        error: 'L3 workspace prompt overrides are only supported on local desktop workspaces',
      };
    }
    if (!resolvedWorkspace) {
      return { ok: false, code: 'MISSING_WORKSPACE', error: 'scope="workspace" requires a non-empty workspace path' };
    }
  }

  const targetDir = resolvedScope === 'workspace'
    ? path.join(resolvedWorkspace, '.tar', 'prompts', parsedKey.ns)
    : path.join(resolvedDataDir, 'prompts', 'overrides', parsedKey.ns);
  const targetPath = path.join(targetDir, `${parsedKey.slug}.md`);

  const guardErr = validateSafety(targetPath, { allowSameAsSource: false });
  if (guardErr) return guardErr;

  return {
    ok: true,
    assetClass,
    targetType,
    scope: resolvedScope,
    mode: resolvedScope === 'workspace' ? 'l3-override' : 'l2-override',
    targetDir,
    targetPath,
    skillName: '',
    memberKey: parsedKey.key,
    workspace: resolvedScope === 'workspace' ? resolvedWorkspace : '',
    ownershipCategory: 'prompt-user',
    ownership: 'user-imported',
    canonicalRoot: effectiveGlobalSkillsDir,
  };
}

/**
 * List all active origin.json records strictly from `<dataDir>/skillopt/origins/`.
 */
export async function listActiveOrigins(dataDir) {
  if (!dataDir) return [];
  const originsRoot = path.join(dataDir, 'skillopt', 'origins');
  const runEntries = await fs.readdir(originsRoot, { withFileTypes: true }).catch(() => []);
  const results = [];
  for (const rEnt of runEntries) {
    if (!rEnt.isDirectory()) continue;
    const propEntries = await fs.readdir(path.join(originsRoot, rEnt.name), { withFileTypes: true }).catch(() => []);
    for (const pEnt of propEntries) {
      if (!pEnt.isDirectory()) continue;
      const originPath = path.join(originsRoot, rEnt.name, pEnt.name, 'origin.json');
      const rec = await readJsonSafe(originPath);
      if (!rec || rec.active === false) continue;
      results.push({ originPath, origin: rec });
    }
  }
  results.sort((a, b) => String(b.origin.adoptedAt || '').localeCompare(String(a.origin.adoptedAt || '')));
  return results;
}

async function findPriorOriginForTarget({ dataDir, targetPath }) {
  if (!dataDir || !targetPath) return null;
  const active = await listActiveOrigins(dataDir);
  const normTarget = normalizePathKey(targetPath);
  for (const item of active) {
    if (item.origin?.targetPath && normalizePathKey(item.origin.targetPath) === normTarget) {
      return item.origin;
    }
  }
  return null;
}

/**
 * Upstream source drift + local target hand-edit drift detection.
 * Never scans skill directories for .tar-origin.json; reads solely from `<dataDir>/skillopt/origins/`.
 */
export async function checkUpstreamDrift({
  dataDir = '',
  proposal = null,
  originRecord = null,
  targetPath = '',
  sourcePath = '',
  baseSha256 = '',
  pluginRoot = DEFAULT_PACKAGE_DIR,
} = {}) {
  const prior = originRecord || await findPriorOriginForTarget({
    dataDir,
    targetPath: targetPath || proposal?.targetPath || '',
  });

  // For bundled skills evolved via SkillOpt, compare against the current plugin bundled source too
  let effectiveSource = sourcePath || proposal?.sourcePath || prior?.sourcePath || '';
  if (!effectiveSource && prior?.targetType === 'skill' && prior?.ownership === 'bundled' && prior?.targetName) {
    effectiveSource = path.join(path.resolve(pluginRoot || DEFAULT_PACKAGE_DIR), 'skills', prior.targetName, SKILL_FILE_NAME);
  }
  const expectedBaseSha = baseSha256 || proposal?.baseSha256 || '';

  let actualSourceSha256 = '';
  if (effectiveSource) {
    try {
      const bytes = await fs.readFile(effectiveSource);
      actualSourceSha256 = sha256Hex(bytes);
    } catch {
      actualSourceSha256 = '';
    }
  }

  // Local manual edit drift check (targetPath vs origin.candidateSha256)
  let targetModifiedSinceAdopt = false;
  let actualTargetSha256 = null;
  const effectiveTargetPath = targetPath || prior?.targetPath || '';
  if (effectiveTargetPath && prior?.candidateSha256 && prior?.mode !== 'patch') {
    try {
      const bytes = await fs.readFile(effectiveTargetPath);
      actualTargetSha256 = sha256Hex(bytes);
      targetModifiedSinceAdopt = actualTargetSha256 !== prior.candidateSha256;
    } catch {
      actualTargetSha256 = null;
      targetModifiedSinceAdopt = prior.targetExisted !== false;
    }
  }

  if (expectedBaseSha && actualSourceSha256 && actualSourceSha256 !== expectedBaseSha) {
    return {
      drifted: true,
      detected: true,
      driftKind: 'upstream_source',
      reason: 'Upstream source file changed since proposal was staged',
      sourcePath: effectiveSource,
      expectedSourceSha256: expectedBaseSha,
      actualSourceSha256,
      targetModifiedSinceAdopt,
      actualTargetSha256,
      priorOrigin: prior
        ? {
            runId: prior.runId ?? null,
            proposalId: prior.proposalId ?? null,
            sourceSha256: prior.sourceSha256 ?? null,
            candidateSha256: prior.candidateSha256 ?? null,
          }
        : null,
    };
  }

  if (prior && prior.sourceSha256) {
    if (actualSourceSha256 && prior.sourceSha256 !== actualSourceSha256) {
      return {
        drifted: true,
        detected: true,
        driftKind: 'upstream_source',
        reason: 'Upstream source file changed relative to active origin.json',
        sourcePath: effectiveSource || prior.sourcePath || '',
        expectedSourceSha256: prior.sourceSha256,
        actualSourceSha256,
        targetModifiedSinceAdopt,
        actualTargetSha256,
        priorOrigin: {
          runId: prior.runId ?? null,
          proposalId: prior.proposalId ?? null,
          sourceSha256: prior.sourceSha256,
          candidateSha256: prior.candidateSha256 ?? null,
        },
      };
    }
    if (expectedBaseSha && prior.sourceSha256 !== expectedBaseSha) {
      return {
        drifted: true,
        detected: true,
        driftKind: 'upstream_source',
        reason: 'Proposal baseSha256 conflicts with active origin.json sourceSha256',
        sourcePath: effectiveSource || prior.sourcePath || '',
        expectedSourceSha256: prior.sourceSha256,
        actualSourceSha256: expectedBaseSha,
        targetModifiedSinceAdopt,
        actualTargetSha256,
        priorOrigin: {
          runId: prior.runId ?? null,
          proposalId: prior.proposalId ?? null,
          sourceSha256: prior.sourceSha256,
          candidateSha256: prior.candidateSha256 ?? null,
        },
      };
    }
  }

  return {
    drifted: false,
    detected: targetModifiedSinceAdopt,
    driftKind: targetModifiedSinceAdopt ? 'target_modified' : null,
    reason: targetModifiedSinceAdopt ? 'Target file was manually modified after adoption' : null,
    sourcePath: effectiveSource,
    actualSourceSha256: actualSourceSha256 || expectedBaseSha || null,
    targetModifiedSinceAdopt,
    actualTargetSha256,
    priorOrigin: prior
      ? {
          runId: prior.runId ?? null,
          proposalId: prior.proposalId ?? null,
          sourceSha256: prior.sourceSha256 ?? null,
          candidateSha256: prior.candidateSha256 ?? null,
        }
      : null,
  };
}

/**
 * Scan all active origins for upstream source drift and target manual-edit drift (read-only).
 * Feeds `tar_skillopt(action="check_drift")` and `SkillOptAttentionSnapshot.driftCount`.
 */
export async function checkAllActiveDrifts({
  dataDir,
  pluginRoot = DEFAULT_PACKAGE_DIR,
} = {}) {
  const active = await listActiveOrigins(dataDir);
  const drifts = [];
  for (const { origin } of active) {
    const res = await checkUpstreamDrift({
      dataDir,
      originRecord: origin,
      targetPath: origin.targetPath || '',
      sourcePath: origin.sourcePath || '',
      pluginRoot,
    });
    if (res.drifted || res.targetModifiedSinceAdopt) {
      drifts.push({
        runId: origin.runId || null,
        proposalId: origin.proposalId || null,
        targetKey: origin.targetKey || '',
        targetType: origin.targetType || '',
        targetName: origin.targetName || origin.memberKey || '',
        targetPath: origin.targetPath || '',
        upstreamDrifted: Boolean(res.drifted),
        targetModifiedSinceAdopt: Boolean(res.targetModifiedSinceAdopt),
        driftKind: res.driftKind,
        reason: res.reason,
      });
    }
  }
  return {
    ok: true,
    originsChecked: active.length,
    driftCount: drifts.length,
    drifted: drifts.length > 0,
    drifts,
  };
}

function collectCandidateSubdirs(baseContent, candidateContent) {
  const candidates = new Set(STANDARD_SKILL_SUBDIRS);
  for (const text of [baseContent, candidateContent]) {
    if (typeof text !== 'string' || !text) continue;
    RELATIVE_SUBDIR_REF_RE.lastIndex = 0;
    let match;
    while ((match = RELATIVE_SUBDIR_REF_RE.exec(text)) !== null) {
      const seg = match[1];
      if (isSafeSegment(seg)) {
        candidates.add(seg);
      }
    }
  }
  return [...candidates];
}

async function clearDestSymlink(destPath) {
  const lst = await fs.lstat(destPath).catch(() => null);
  if (lst?.isSymbolicLink()) await fs.rm(destPath, { force: true });
}

async function copyDirectorySafe(srcDir, destDir, rootRealDir) {
  await clearDestSymlink(destDir);
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!isSafeSegment(entry.name)) continue;
    const srcChild = path.join(srcDir, entry.name);
    const destChild = path.join(destDir, entry.name);

    const lstat = await fs.lstat(srcChild);
    if (lstat.isSymbolicLink()) {
      const realChild = await fs.realpath(srcChild).catch(() => null);
      if (!realChild || !isPathInside(realChild, rootRealDir)) {
        continue;
      }
      const realStat = await fs.stat(realChild);
      if (realStat.isDirectory()) {
        await copyDirectorySafe(realChild, destChild, rootRealDir);
      } else if (realStat.isFile()) {
        await clearDestSymlink(destChild);
        await fs.copyFile(realChild, destChild);
      }
      continue;
    }

    if (entry.isDirectory()) {
      await copyDirectorySafe(srcChild, destChild, rootRealDir);
    } else if (entry.isFile()) {
      await clearDestSymlink(destChild);
      await fs.copyFile(srcChild, destChild);
    }
  }
}

async function snapshotSubdir(destSub, backupSub) {
  const snapshot = { files: [], symlinks: [], dirs: [] };

  async function walk(dir, rel) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childPath = path.join(dir, ent.name);
      const lst = await fs.lstat(childPath);
      if (lst.isSymbolicLink()) {
        snapshot.symlinks.push({ path: childRel, target: await fs.readlink(childPath) });
      } else if (lst.isDirectory()) {
        snapshot.dirs.push(childRel);
        await walk(childPath, childRel);
      } else if (lst.isFile()) {
        const backupFile = path.join(backupSub, ...childRel.split('/'));
        await fs.mkdir(path.dirname(backupFile), { recursive: true });
        await fs.copyFile(childPath, backupFile);
        snapshot.files.push(childRel);
      }
    }
  }

  await walk(destSub, '');
  return snapshot;
}

function splitSnapshotRel(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('\0'))) return null;
  return segments;
}

async function removeShallow(targetPath) {
  const lst = await fs.lstat(targetPath).catch(() => null);
  if (!lst) return;
  if (lst.isDirectory()) {
    await fs.rmdir(targetPath);
    return;
  }
  await fs.rm(targetPath, { force: true });
}

async function restoreSubdir(destSub, backupSub, snapshot) {
  const safeDirs = (Array.isArray(snapshot.dirs) ? snapshot.dirs : []).map(splitSnapshotRel).filter(Boolean);
  const safeFiles = (Array.isArray(snapshot.files) ? snapshot.files : []).map(splitSnapshotRel).filter(Boolean);
  const safeSymlinks = (Array.isArray(snapshot.symlinks) ? snapshot.symlinks : [])
    .filter((link) => link && typeof link.target === 'string' && splitSnapshotRel(link.path))
    .map((link) => ({ segments: splitSnapshotRel(link.path), target: link.target }));

  const preExisting = new Set([
    ...safeDirs,
    ...safeFiles,
    ...safeSymlinks.map((link) => link.segments),
  ].map((segments) => segments.join('/')));

  async function pruneAdded(dir, rel) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childPath = path.join(dir, ent.name);
      if (!preExisting.has(childRel)) {
        await fs.rm(childPath, { recursive: true, force: true });
      } else if (ent.isDirectory()) {
        await pruneAdded(childPath, childRel);
      }
    }
  }

  await pruneAdded(destSub, '');
  for (const segments of safeDirs) {
    await fs.mkdir(path.join(destSub, ...segments), { recursive: true });
  }
  for (const segments of safeFiles) {
    const destFile = path.join(destSub, ...segments);
    await removeShallow(destFile);
    await fs.copyFile(path.join(backupSub, ...segments), destFile);
  }
  for (const link of safeSymlinks) {
    const linkPath = path.join(destSub, ...link.segments);
    await removeShallow(linkPath);
    await fs.symlink(link.target, linkPath);
  }
}

function getOriginPath(dataDir, runId, proposalId) {
  return path.resolve(dataDir, 'skillopt', 'origins', runId, proposalId, 'origin.json');
}

function getBackupPath(dataDir, runId, proposalId) {
  return path.join(dataDir, 'skillopt', 'backups', runId, proposalId, 'original.md');
}

function getSubdirBackupRoot(dataDir, runId, proposalId) {
  return path.join(path.dirname(getBackupPath(path.resolve(dataDir), runId, proposalId)), 'subdirs');
}

async function copySkillSubdirs({
  sourcePath,
  targetDir,
  baseContent = '',
  candidateContent = '',
  backupRoot = '',
}) {
  if (!sourcePath) return { copiedSubdirs: [], createdSubdirs: [], subdirBackups: {} };
  const sourceDir = path.dirname(path.resolve(sourcePath));
  if (normalizePathKey(sourceDir) === normalizePathKey(targetDir)) {
    return { copiedSubdirs: [], createdSubdirs: [], subdirBackups: {} };
  }
  let sourceRealDir;
  try {
    sourceRealDir = await fs.realpath(sourceDir);
  } catch {
    return { copiedSubdirs: [], createdSubdirs: [], subdirBackups: {} };
  }

  const candidates = collectCandidateSubdirs(baseContent, candidateContent);
  const copiedSubdirs = [];
  const createdSubdirs = [];
  const subdirBackups = {};

  for (const subdir of candidates) {
    if (!isSafeSegment(subdir)) continue;
    const srcSub = path.resolve(sourceDir, subdir);
    if (!isPathInside(srcSub, sourceDir) || normalizePathKey(srcSub) === normalizePathKey(sourceDir)) {
      continue;
    }

    let lstat;
    try {
      lstat = await fs.lstat(srcSub);
    } catch {
      continue;
    }

    let realSub = srcSub;
    if (lstat.isSymbolicLink()) {
      realSub = await fs.realpath(srcSub).catch(() => '');
      if (!realSub || !isPathInside(realSub, sourceRealDir)) {
        continue;
      }
      const rStat = await fs.stat(realSub).catch(() => null);
      if (!rStat || !rStat.isDirectory()) continue;
    } else if (!lstat.isDirectory()) {
      continue;
    }

    const destSub = path.join(targetDir, subdir);
    let destLstat = null;
    try {
      destLstat = await fs.lstat(destSub);
    } catch {
      destLstat = null;
    }
    if (destLstat?.isSymbolicLink()) continue;

    const existedBefore = destLstat !== null;
    if (existedBefore && backupRoot) {
      subdirBackups[subdir] = await snapshotSubdir(destSub, path.join(backupRoot, subdir));
    }
    await copyDirectorySafe(realSub, destSub, sourceRealDir);
    copiedSubdirs.push(subdir);
    if (!existedBefore) {
      createdSubdirs.push(subdir);
    }
  }

  return { copiedSubdirs, createdSubdirs, subdirBackups };
}

async function restoreSubdirs(origin) {
  if (!origin.targetDir) return;
  const subdirBackups = origin.subdirBackups && typeof origin.subdirBackups === 'object' && !Array.isArray(origin.subdirBackups)
    ? origin.subdirBackups
    : null;
  const hasSnapshotRoot = typeof origin.subdirBackupRoot === 'string' && Boolean(origin.subdirBackupRoot);
  const legacyRemove = Array.isArray(origin.createdSubdirs) && origin.createdSubdirs.length > 0
    ? origin.createdSubdirs
    : (Array.isArray(origin.copiedSubdirs) ? origin.copiedSubdirs : []);
  const subdirsToRestore = subdirBackups && hasSnapshotRoot
    ? (Array.isArray(origin.copiedSubdirs) ? origin.copiedSubdirs : [])
    : legacyRemove;

  for (const sub of subdirsToRestore) {
    if (!isSafeSegment(sub)) continue;
    const subPath = path.resolve(origin.targetDir, sub);
    if (!isStrictlyInside(subPath, origin.targetDir)) continue;

    const snapshot = subdirBackups?.[sub];
    const lst = await fs.lstat(subPath).catch(() => null);
    if (snapshot && lst?.isDirectory()) {
      await restoreSubdir(subPath, path.join(origin.subdirBackupRoot, sub), snapshot);
    } else {
      await fs.rm(subPath, { recursive: true, force: true });
    }
  }
}

async function buildPostAdoptBaseline({ dataDir, targetKey, adoptedAt }) {
  const harvestSummary = await readJsonSafe(getHarvestSummaryPath(dataDir), null);
  const byTargetEntry = harvestSummary?.byTarget?.[targetKey];
  if (
    byTargetEntry
    && Number(byTargetEntry.triggers) > 0
    && typeof byTargetEntry.healthScore === 'number'
    && byTargetEntry.byModel
  ) {
    return {
      recordedAt: adoptedAt,
      targetKey,
      triggers: Number(byTargetEntry.triggers),
      successCount: Number(byTargetEntry.successCount ?? 0),
      failures: Number(byTargetEntry.failures ?? byTargetEntry.failureCount ?? 0),
      failureCount: Number(byTargetEntry.failureCount ?? byTargetEntry.failures ?? 0),
      failureRate: Number(byTargetEntry.failureRate ?? 0),
      healthScore: Number(byTargetEntry.healthScore),
      sObs: Number(byTargetEntry.sObs ?? byTargetEntry.healthScore),
      validSessionCount: Number(byTargetEntry.validSessionCount ?? byTargetEntry.triggers),
      sessionCount: Number(byTargetEntry.sessionCount ?? byTargetEntry.validSessionCount ?? byTargetEntry.triggers),
      byModel: byTargetEntry.byModel,
    };
  }

  const buckets = Array.isArray(harvestSummary?.diagnostics?.buckets)
    ? harvestSummary.diagnostics.buckets.filter((b) => b?.targetKey === targetKey && b.validSessionCount > 0)
    : [];
  if (buckets.length === 0) return null;

  const byModel = {};
  let sessionCount = 0;
  let failures = 0;
  let weightedSObs = 0;
  for (const b of buckets) {
    const model = b.model || 'unknown';
    if (!byModel[model] || b.validSessionCount >= byModel[model].validSessionCount) {
      const failureRate = Number(b.failureRate ?? 0);
      byModel[model] = {
        sessionCount: b.validSessionCount,
        validSessionCount: b.validSessionCount,
        sObs: b.sObs,
        unresolvedFailureRate: failureRate,
        failureRate,
        healthScore: Number(b.sObs ?? (1 - failureRate).toFixed(4)),
        nonNoiseErrorRate: b.nonNoiseErrorRate,
        avgMarginalTokens: b.avgMarginalTokens,
        assetSha256: b.assetSha256 ?? null,
      };
    }
    sessionCount += b.validSessionCount;
    failures += b.validSessionCount * Number(b.failureRate ?? 0);
    weightedSObs += b.validSessionCount * Number(b.sObs ?? 0);
  }
  const failureRate = sessionCount > 0 ? failures / sessionCount : 0;
  const sObs = sessionCount > 0 ? Number((weightedSObs / sessionCount).toFixed(4)) : 1;
  return {
    recordedAt: adoptedAt,
    targetKey,
    triggers: sessionCount,
    validSessionCount: sessionCount,
    sessionCount,
    failureRate: Number(failureRate.toFixed(4)),
    healthScore: sObs,
    sObs,
    byModel,
  };
}

/**
 * Adopt a gate-passing Staged Proposal under strict Q1=B rules:
 * - Zero `.tar-origin.json` pollution inside skill directories (all origins live in `<dataDir>/skillopt/origins/`)
 * - Hard reject 11+ Orca reserved names and any symlink traversal
 * - Deck-managed skills strictly read-only patch export
 * - Global `~/.agents/skills/` writes strictly restricted to `.tar-skills.json`-owned real dirs (or new incubation),
 *   marking `evolved: true` and invoking `SkillProjectionService.projectSkillToInstalledAgents`
 */
export async function adoptProposal({
  dataDir,
  runId = '',
  proposalId = '',
  scope = '',
  workspace = '',
  globalSkillsDir = '',
  homeDir = '',
  pluginRoot = DEFAULT_PACKAGE_DIR,
  pluginVersion = '0.4.0',
  isRemote = false,
  reservedSkillNames = null,
  skipDynamicReserved = false,
  skipProjection = false,
  installedAgents = undefined,
  claudeConfigDir = undefined,
  dshHome = undefined,
  execFileImpl = undefined,
} = {}) {
  if (!dataDir) throw new Error('adoptProposal requires dataDir');
  if (!proposalId) {
    return { ok: false, adopted: false, code: 'PROPOSAL_ID_REQUIRED', error: 'proposalId is required' };
  }

  const got = await getProposal({ dataDir, runId, proposalId });
  if (!got.ok || !got.proposal) {
    return {
      ok: false,
      adopted: false,
      code: 'PROPOSAL_NOT_FOUND',
      error: got.error || `Proposal "${proposalId}" not found`,
    };
  }

  const proposal = got.proposal;
  const resolvedRunId = proposal.runId;
  const resolvedProposalId = proposal.proposalId;
  const candidateFilePath = path.join(dataDir, 'skillopt', 'proposals', resolvedRunId, resolvedProposalId, 'candidate.md');

  const hasCandidateFile = await fileExists(candidateFilePath);
  if (
    proposal.gate?.passed !== true
    || proposal.gatePassed === false
    || !hasCandidateFile
    || typeof proposal.candidateContent !== 'string'
    || !proposal.candidateContent.trim()
  ) {
    return {
      ok: false,
      adopted: false,
      code: 'GATE_NOT_PASSED',
      error: 'GATE_NOT_PASSED: proposal validation gate did not pass or candidate.md is missing',
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
      gate: proposal.gate ?? null,
    };
  }

  if (proposal.status === 'adopted') {
    return {
      ok: false,
      adopted: false,
      code: 'ALREADY_ADOPTED',
      error: `Proposal "${resolvedProposalId}" is already adopted`,
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
    };
  }

  // Gather dynamic Orca reserved skill names unless disabled in tests
  let effectiveReserved = reservedSkillNames;
  if (proposal.targetType === 'skill' && !effectiveReserved && !skipDynamicReserved && process.env.ORCA_TAR_DISABLE_CLI_PROBE !== '1') {
    effectiveReserved = await getReservedSkillNames({ execFileImpl }).catch(() => ORCA_RESERVED_SKILL_NAMES);
  }

  const target = resolveApplyTarget({
    proposal,
    scope,
    workspace,
    globalSkillsDir,
    homeDir,
    dataDir,
    pluginRoot,
    reservedSkillNames: effectiveReserved,
    isRemote,
  });
  if (!target.ok) {
    return {
      ok: false,
      adopted: false,
      code: target.code,
      error: target.error,
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
    };
  }

  return enqueueFileTx(target.targetPath, async () => {
    // Re-verify symlink traversal inside file tx right before disk writes
    if (target.targetType === 'skill' && target.mode !== 'patch') {
      const rootForCheck = target.scope === 'workspace'
        ? path.join(target.workspace, '.agents', 'skills')
        : target.canonicalRoot;
      const sym = await findSymlinkSegmentAsync(rootForCheck, target.targetPath);
      if (sym) {
        return {
          ok: false,
          adopted: false,
          code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
          error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing write through symbolic link "${sym}"`,
          runId: resolvedRunId,
          proposalId: resolvedProposalId,
        };
      }
    }

    // Tier A: upstream drift check before any write
    if (target.assetClass === 'A' && target.mode !== 'patch') {
      const drift = await checkUpstreamDrift({
        dataDir,
        proposal,
        targetPath: target.targetPath,
        pluginRoot,
      });
      if (drift.drifted) {
        return {
          ok: false,
          adopted: false,
          code: 'UPSTREAM_DRIFT_DETECTED',
          error: `UPSTREAM_DRIFT_DETECTED: ${drift.reason}`,
          runId: resolvedRunId,
          proposalId: resolvedProposalId,
          targetPath: target.targetPath,
          upstreamDrift: drift,
        };
      }
    }

    let existingBytes = null;
    try {
      existingBytes = await fs.readFile(target.targetPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    if (target.assetClass === 'B' && target.mode !== 'patch') {
      const actualSha256 = existingBytes ? sha256Hex(existingBytes) : null;
      if (!existingBytes || (proposal.baseSha256 && actualSha256 !== proposal.baseSha256)) {
        return {
          ok: false,
          adopted: false,
          code: 'BASE_HASH_MISMATCH',
          error: `BASE_HASH_MISMATCH: target "${target.targetPath}" does not match staged baseSha256`,
          runId: resolvedRunId,
          proposalId: resolvedProposalId,
          targetPath: target.targetPath,
          expectedSha256: proposal.baseSha256 ?? null,
          actualSha256,
        };
      }
    }

    const targetExisted = existingBytes !== null;
    let backupPath = null;
    if (targetExisted) {
      backupPath = getBackupPath(dataDir, resolvedRunId, resolvedProposalId);
      await atomicWriteBuffer(backupPath, existingBytes);
    }

    let copiedSubdirs = [];
    let createdSubdirs = [];
    let subdirBackups = null;
    let subdirBackupRoot = '';
    if ((target.mode === 'overlay' || target.mode === 'global-tar-managed') && proposal.sourcePath) {
      subdirBackupRoot = getSubdirBackupRoot(dataDir, resolvedRunId, resolvedProposalId);
      const copyRes = await copySkillSubdirs({
        sourcePath: proposal.sourcePath,
        targetDir: target.targetDir,
        candidateContent: proposal.candidateContent,
        backupRoot: subdirBackupRoot,
      });
      copiedSubdirs = copyRes.copiedSubdirs;
      createdSubdirs = copyRes.createdSubdirs;
      subdirBackups = copyRes.subdirBackups;
    }

    let sourceSha256 = proposal.baseSha256 || '';
    if (proposal.sourcePath) {
      try {
        sourceSha256 = sha256Hex(await fs.readFile(proposal.sourcePath));
      } catch {
        // fallback to proposal.baseSha256
      }
    }

    const adoptedAt = new Date().toISOString();
    const targetKey = target.targetType === 'prompt' && target.memberKey
      ? `prompt:${target.memberKey}`
      : (target.skillName || proposal.targetName ? `skill:${target.skillName || proposal.targetName}` : '');
    let postAdoptBaseline = null;
    if (targetKey) {
      postAdoptBaseline = await buildPostAdoptBaseline({ dataDir, targetKey, adoptedAt });
    }

    const baseSha256 = proposal.baseSha256 || sourceSha256 || '';
    const candidateSha256 = proposal.candidateSha256 || sha256Hex(proposal.candidateContent);

    // STRICT Q1=B: metadataPath is ALWAYS null — ZERO `.tar-origin.json` inside skill directories!
    const originRecord = {
      schemaVersion: 2,
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
      active: true,
      targetKey,
      sourcePath: proposal.sourcePath ? path.resolve(proposal.sourcePath) : '',
      baseSha256,
      sourceSha256,
      candidateSha256,
      targetPath: target.targetPath,
      targetDir: target.targetDir,
      targetExisted,
      copiedSubdirs,
      createdSubdirs,
      ...(subdirBackups && Object.keys(subdirBackups).length > 0
        ? { subdirBackups, subdirBackupRoot }
        : {}),
      backupPath,
      metadataPath: null,
      assetClass: target.assetClass,
      targetType: target.targetType,
      scope: target.scope,
      mode: target.mode,
      ownershipCategory: target.ownershipCategory,
      ownership: target.ownership,
      canonicalRoot: target.canonicalRoot || '',
      memberKey: target.memberKey || '',
      targetName: target.skillName || proposal.targetName || '',
      workspace: target.workspace || '',
      adoptedAt,
      ...(postAdoptBaseline ? { postAdoptBaseline } : {}),
    };

    const originPath = getOriginPath(dataDir, resolvedRunId, resolvedProposalId);
    await atomicWriteJson(originPath, originRecord, { spaces: 2, mode: 0o600, dirMode: 0o700 });

    const contentToWrite = target.mode === 'patch'
      ? (proposal.diff || generateUnifiedDiff('', proposal.candidateContent, `${target.skillName || 'skill'}/SKILL.md`))
      : proposal.candidateContent;
    await atomicWriteText(target.targetPath, contentToWrite);

    // Update `.tar-skills.json` (`evolved: true`, `evolvedSha256`, `originRef`) and project to installed agents
    let projection = null;
    const isGlobalTarWrite = target.targetType === 'skill'
      && target.scope === 'global'
      && target.mode !== 'patch'
      && (target.ownershipCategory === 'tar-managed' || target.ownershipCategory === 'tar-incubated');

    if (isGlobalTarWrite && target.skillName && target.canonicalRoot) {
      const hashed = await hashTree(target.targetDir).catch(() => null);
      const existingManifest = (await readTarSkillsManifest(target.canonicalRoot)) || {
        schemaVersion: TAR_MANIFEST_SCHEMA_VERSION,
        updatedAt: adoptedAt,
        skills: {},
      };
      const prevEntry = existingManifest.skills?.[target.skillName] || {};
      existingManifest.schemaVersion = TAR_MANIFEST_SCHEMA_VERSION;
      existingManifest.updatedAt = adoptedAt;
      existingManifest.skills = existingManifest.skills || {};
      existingManifest.skills[target.skillName] = {
        ...prevEntry,
        ownership: prevEntry.ownership || target.ownership || 'incubated',
        pluginVersion: prevEntry.pluginVersion || pluginVersion,
        treeSha256: hashed?.treeSha256 || candidateSha256,
        evolved: true,
        evolvedSha256: candidateSha256,
        originRef: `${resolvedRunId}/${resolvedProposalId}`,
        projections: Array.isArray(prevEntry.projections) ? prevEntry.projections : [],
        updatedAt: adoptedAt,
      };
      await writeTarSkillsManifest(target.canonicalRoot, existingManifest);

      if (!skipProjection) {
        const effectiveHome = homeDir || path.resolve(target.canonicalRoot, '..', '..');
        projection = await projectSkillToInstalledAgents(target.skillName, {
          reason: proposal.proposalKind === 'incubation' ? 'incubation' : 'skillopt-overlay',
          homeDir: effectiveHome,
          canonicalRoot: target.canonicalRoot,
          installedAgents,
          claudeConfigDir,
          dshHome,
          execFileImpl,
          pluginVersion,
        }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
      }
    }

    await updateProposalStatus({
      dataDir,
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
      status: 'adopted',
      details: {
        adoptedAt,
        targetPath: target.targetPath,
        scope: target.scope,
        mode: target.mode,
        assetClass: target.assetClass,
        ownershipCategory: target.ownershipCategory,
      },
    });

    return {
      ok: true,
      adopted: true,
      status: 'adopted',
      runId: resolvedRunId,
      proposalId: resolvedProposalId,
      assetClass: target.assetClass,
      targetType: target.targetType,
      scope: target.scope,
      mode: target.mode,
      ownershipCategory: target.ownershipCategory,
      targetPath: target.targetPath,
      targetDir: target.targetDir,
      targetExisted,
      copiedSubdirs,
      backupPath,
      originPath,
      memberKey: target.memberKey || '',
      workspace: target.workspace || '',
      adoptedAt,
      ...(projection ? { projection } : {}),
    };
  });
}

async function locateOriginRecord({ dataDir, runId = '', proposalId }) {
  if (!isSafeSegment(proposalId)) {
    return null;
  }
  const hasRunId = runId !== undefined && runId !== null && String(runId) !== '';
  const cleanRunId = typeof runId === 'string' ? runId.trim() : '';
  if (hasRunId && !isSafeSegment(cleanRunId)) {
    return null;
  }

  const originsRoot = path.resolve(dataDir, 'skillopt', 'origins');
  const isSafeOriginPath = (p) => (
    isPathInside(p, originsRoot) && normalizePathKey(p) !== normalizePathKey(originsRoot)
  );

  if (cleanRunId) {
    const p = getOriginPath(dataDir, cleanRunId, proposalId);
    if (!isSafeOriginPath(p)) return null;
    const rec = await readJsonSafe(p);
    if (rec) return { originPath: p, origin: rec };
  }

  const got = await getProposal({ dataDir, runId: cleanRunId, proposalId });
  if (got.ok && got.proposal?.runId && isSafeSegment(got.proposal.runId)) {
    const p = getOriginPath(dataDir, got.proposal.runId, proposalId);
    if (isSafeOriginPath(p)) {
      const rec = await readJsonSafe(p);
      if (rec) return { originPath: p, origin: rec };
    }
  }

  const entries = await fs.readdir(originsRoot, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isDirectory() || !isSafeSegment(ent.name)) continue;
    const p = getOriginPath(dataDir, ent.name, proposalId);
    if (!isSafeOriginPath(p)) continue;
    const rec = await readJsonSafe(p);
    if (rec) return { originPath: p, origin: rec };
  }
  return null;
}

/**
 * Losslessly roll back a previously adopted proposal using its origin.json and backup.
 * Blocks with `TARGET_MODIFIED_SINCE_ADOPT` + unified diff when manually edited unless `force: true`.
 */
export async function rollbackProposal({
  dataDir,
  runId = '',
  proposalId = '',
  homeDir = '',
  pluginRoot = DEFAULT_PACKAGE_DIR,
  force = false,
  skipProjection = false,
  installedAgents = undefined,
  claudeConfigDir = undefined,
  execFileImpl = undefined,
} = {}) {
  if (!dataDir) throw new Error('rollbackProposal requires dataDir');
  if (!proposalId) {
    return { ok: false, rolledBack: false, code: 'PROPOSAL_ID_REQUIRED', error: 'proposalId is required' };
  }
  if (!isSafeSegment(proposalId)) {
    return {
      ok: false,
      rolledBack: false,
      code: 'INVALID_PROPOSAL_ID',
      error: `Invalid proposalId "${String(proposalId)}"`,
    };
  }
  const hasRunId = runId !== undefined && runId !== null && String(runId) !== '';
  const cleanRunId = typeof runId === 'string' ? runId.trim() : '';
  if (hasRunId && !isSafeSegment(cleanRunId)) {
    return {
      ok: false,
      rolledBack: false,
      code: 'INVALID_RUN_ID',
      error: `Invalid runId "${String(runId)}"`,
    };
  }

  const located = await locateOriginRecord({ dataDir, runId: cleanRunId, proposalId });
  if (!located) {
    return {
      ok: false,
      rolledBack: false,
      code: 'ORIGIN_NOT_FOUND',
      error: `Origin manifest not found for proposal "${proposalId}"`,
    };
  }

  const { originPath, origin } = located;
  const resolvedDataDir = path.resolve(dataDir);
  const originsRoot = path.join(resolvedDataDir, 'skillopt', 'origins');
  const backupsRoot = path.join(resolvedDataDir, 'skillopt', 'backups');
  const packsRoot = path.join(resolvedDataDir, 'prompts', 'packs');
  const resolvedPluginRoot = path.resolve(pluginRoot || DEFAULT_PACKAGE_DIR);

  if (!isPathInside(originPath, originsRoot) || normalizePathKey(originPath) === normalizePathKey(originsRoot)) {
    return {
      ok: false,
      rolledBack: false,
      code: 'FORBIDDEN_ORIGIN_PATH',
      error: `Refusing rollback from unsafe originPath "${originPath}"`,
    };
  }

  if (
    typeof origin?.targetPath !== 'string'
    || !origin.targetPath.trim()
    || isPathInside(origin.targetPath, resolvedPluginRoot)
    || isPathInside(origin.targetPath, packsRoot)
    || isSkillsJsonPath(origin.targetPath)
  ) {
    return {
      ok: false,
      rolledBack: false,
      code: 'FORBIDDEN_TARGET_PATH',
      error: `Refusing rollback on protected path "${String(origin?.targetPath ?? '')}"`,
    };
  }

  if (isForbiddenDataDirWrite(origin.targetPath, resolvedDataDir)) {
    return {
      ok: false,
      rolledBack: false,
      code: 'FORBIDDEN_DATA_DIR_WRITE',
      error: `Refusing rollback onto a dataDir path outside managed override/patch directories "${origin.targetPath}"`,
    };
  }

  if (origin.backupPath) {
    if (
      typeof origin.backupPath !== 'string'
      || !isPathInside(origin.backupPath, backupsRoot)
      || normalizePathKey(origin.backupPath) === normalizePathKey(backupsRoot)
    ) {
      return {
        ok: false,
        rolledBack: false,
        code: 'FORBIDDEN_BACKUP_PATH',
        error: `Refusing rollback with unsafe backupPath "${String(origin.backupPath)}"`,
      };
    }
  }

  if (origin.subdirBackups) {
    const expectedBackupRoot = path.join(resolvedDataDir, 'skillopt', 'backups', String(origin.runId ?? ''), String(origin.proposalId ?? ''), 'subdirs');
    if (
      typeof origin.subdirBackupRoot !== 'string'
      || !isPathInside(origin.subdirBackupRoot, backupsRoot)
      || normalizePathKey(origin.subdirBackupRoot) !== normalizePathKey(expectedBackupRoot)
    ) {
      return {
        ok: false,
        rolledBack: false,
        code: 'FORBIDDEN_BACKUP_PATH',
        error: `Refusing rollback with unsafe subdirBackupRoot "${String(origin.subdirBackupRoot)}"`,
      };
    }
  }

  if (origin.targetDir) {
    if (
      typeof origin.targetDir !== 'string'
      || !isPathInside(origin.targetPath, origin.targetDir)
      || isPathInside(origin.targetDir, resolvedPluginRoot)
      || isPathInside(origin.targetDir, packsRoot)
    ) {
      return {
        ok: false,
        rolledBack: false,
        code: 'FORBIDDEN_TARGET_PATH',
        error: `Refusing rollback on protected targetDir "${String(origin.targetDir)}"`,
      };
    }
  }

  if (origin.metadataPath) {
    const metaBaseDir = origin.targetDir || path.dirname(origin.targetPath);
    if (
      typeof origin.metadataPath !== 'string'
      || !isPathInside(origin.metadataPath, metaBaseDir)
      || isPathInside(origin.metadataPath, resolvedPluginRoot)
      || isPathInside(origin.metadataPath, packsRoot)
    ) {
      return {
        ok: false,
        rolledBack: false,
        code: 'FORBIDDEN_TARGET_PATH',
        error: `Refusing rollback on protected metadataPath "${String(origin.metadataPath)}"`,
      };
    }
  }

  return enqueueFileTx(origin.targetPath, async () => {
    // Reject symlink traversal during rollback too
    if (origin.targetType === 'skill' && origin.mode !== 'patch') {
      const checkRoot = origin.scope === 'workspace' && origin.workspace
        ? path.join(origin.workspace, '.agents', 'skills')
        : (origin.canonicalRoot || path.dirname(origin.targetDir || path.dirname(origin.targetPath)));
      const sym = await findSymlinkSegmentAsync(checkRoot, origin.targetPath);
      if (sym) {
        return {
          ok: false,
          rolledBack: false,
          code: 'SYMLINK_TRAVERSAL_FORBIDDEN',
          error: `SYMLINK_TRAVERSAL_FORBIDDEN: refusing rollback through symbolic link "${sym}"`,
        };
      }
    }

    if (!force && origin.mode !== 'patch' && typeof origin.candidateSha256 === 'string' && origin.candidateSha256) {
      let currentBytes = null;
      try {
        currentBytes = await fs.readFile(origin.targetPath);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      const currentSha256 = currentBytes ? sha256Hex(currentBytes) : null;
      const alreadyRemoved = origin.targetExisted !== true && currentBytes === null;
      if (!alreadyRemoved && currentSha256 !== origin.candidateSha256) {
        // Compute Unified Diff between adopted candidate content and current hand-edited disk file
        const candidatePath = path.join(
          resolvedDataDir,
          'skillopt',
          'proposals',
          String(origin.runId || cleanRunId),
          String(origin.proposalId || proposalId),
          'candidate.md',
        );
        const adoptedText = await readTextWithRetry(candidatePath).catch(() => '');
        const currentText = currentBytes ? currentBytes.toString('utf8') : '';
        const diffLabel = origin.targetType === 'prompt'
          ? `${origin.memberKey || origin.targetName || 'prompt'}.md`
          : `${origin.targetName || 'skill'}/SKILL.md`;
        const diff = generateUnifiedDiff(adoptedText, currentText, diffLabel);

        return {
          ok: false,
          rolledBack: false,
          code: 'TARGET_MODIFIED_SINCE_ADOPT',
          error: `TARGET_MODIFIED_SINCE_ADOPT: "${origin.targetPath}" was modified after adoption (expected candidateSha256 ${origin.candidateSha256}, found ${currentSha256 ?? 'missing'}); pass force: true to overwrite`,
          runId: origin.runId,
          proposalId: origin.proposalId,
          targetPath: origin.targetPath,
          expectedSha256: origin.candidateSha256,
          actualSha256: currentSha256,
          diff,
        };
      }
    }

    if (origin.targetExisted === true) {
      if (!origin.backupPath) {
        return {
          ok: false,
          rolledBack: false,
          code: 'BACKUP_NOT_FOUND',
          error: `Missing backupPath in origin.json for proposal "${proposalId}"`,
        };
      }
      let originalBytes;
      try {
        originalBytes = await fs.readFile(origin.backupPath);
      } catch (err) {
        return {
          ok: false,
          rolledBack: false,
          code: 'BACKUP_NOT_FOUND',
          error: `Cannot read backup file "${origin.backupPath}": ${err.message}`,
        };
      }
      await atomicWriteBuffer(origin.targetPath, originalBytes);
      await restoreSubdirs(origin);
      if (origin.metadataPath) {
        await fs.rm(origin.metadataPath, { force: true }).catch(() => {});
      }
    } else {
      await fs.rm(origin.targetPath, { force: true });
      if (origin.metadataPath) {
        await fs.rm(origin.metadataPath, { force: true }).catch(() => {});
      }
      await restoreSubdirs(origin);

      if (origin.targetDir) {
        const remaining = await fs.readdir(origin.targetDir).catch(() => null);
        if (Array.isArray(remaining) && remaining.length === 0) {
          await fs.rmdir(origin.targetDir).catch(() => {});
        }
      }
    }

    // Reconcile `.tar-skills.json` and projections on global TAR skill rollback
    const isGlobalTarSkill = origin.targetType === 'skill'
      && origin.scope === 'global'
      && origin.mode !== 'patch'
      && origin.targetName;
    if (isGlobalTarSkill) {
      const canonicalRoot = origin.canonicalRoot || path.dirname(origin.targetDir || path.dirname(origin.targetPath));
      const manifest = await readTarSkillsManifest(canonicalRoot).catch(() => null);
      if (origin.targetExisted === true) {
        if (manifest?.skills?.[origin.targetName]) {
          const hashed = await hashTree(origin.targetDir).catch(() => null);
          const entry = { ...manifest.skills[origin.targetName] };
          entry.evolved = false;
          delete entry.evolvedSha256;
          delete entry.originRef;
          if (hashed?.treeSha256) entry.treeSha256 = hashed.treeSha256;
          entry.updatedAt = new Date().toISOString();
          manifest.skills[origin.targetName] = entry;
          manifest.updatedAt = entry.updatedAt;
          await writeTarSkillsManifest(canonicalRoot, manifest).catch(() => {});
        }
      } else {
        // Newly incubated global skill: remove Managed Symlinks and clean manifest entry
        if (!skipProjection) {
          const effectiveHome = homeDir || path.resolve(canonicalRoot, '..', '..');
          await removeSkillProjection(origin.targetName, {
            homeDir: effectiveHome,
            canonicalRoot,
            backupRoot: backupParentFor(effectiveHome),
            onlyManagedSymlinks: true,
            installedAgents,
            claudeConfigDir,
            execFileImpl,
          }).catch(() => {});
        }
        if (manifest?.skills?.[origin.targetName]) {
          delete manifest.skills[origin.targetName];
          manifest.updatedAt = new Date().toISOString();
          await writeTarSkillsManifest(canonicalRoot, manifest).catch(() => {});
        }
      }
    }

    const rolledBackAt = new Date().toISOString();
    const updatedOrigin = {
      ...origin,
      active: false,
      rolledBackAt,
    };
    await atomicWriteJson(originPath, updatedOrigin, { spaces: 2, mode: 0o600, dirMode: 0o700 });

    const statusRunId = isSafeSegment(origin.runId) ? origin.runId : cleanRunId;
    const statusProposalId = isSafeSegment(origin.proposalId) ? origin.proposalId : proposalId;
    await updateProposalStatus({
      dataDir,
      runId: statusRunId,
      proposalId: statusProposalId,
      status: 'rolled_back',
      details: {
        rolledBackAt,
      },
    });

    return {
      ok: true,
      rolledBack: true,
      status: 'rolled_back',
      runId: origin.runId,
      proposalId: origin.proposalId,
      assetClass: origin.assetClass,
      targetType: origin.targetType,
      scope: origin.scope,
      targetPath: origin.targetPath,
      targetDir: origin.targetDir,
      targetExisted: origin.targetExisted,
      memberKey: origin.memberKey || '',
      workspace: origin.workspace || '',
      rolledBackAt,
    };
  });
}
