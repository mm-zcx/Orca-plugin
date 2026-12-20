import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from './atomic-fs.js';
import { execOrcaCliCommand } from './orca-catalog.js';

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const TAR_MANIFEST_FILE = '.tar-skills.json';
export const TAR_MANIFEST_SCHEMA_VERSION = 1;
export const MATT_DECK_MANIFEST_FILE = '.matt-deck-skills.json';
export const TAR_BACKUPS_DIR = '.tar-skill-backups';
export const SKILL_FILE = 'SKILL.md';

export const HERMES_CONFIG_HINT = '~/.hermes/config.yaml';
export const HERMES_CONFIG_SNIPPET = 'skills:\n  external_dirs:\n    - ~/.agents/skills';

export const DEFAULT_PLUGIN_SKILLS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'skills',
);
export const DEFAULT_PLUGIN_VERSION = '0.5.0';

/** Static 11 Orca built-in reserved skill names — always hard-rejected before touching disk. */
export const ORCA_RESERVED_SKILL_NAMES = Object.freeze(new Set([
  'jira-tickets',
  'linear-tickets',
  'orca-cli',
  'orca-computer-use',
  'orca-emulator',
  'orca-emulator-android',
  'orca-jira',
  'orca-linear',
  'orca-per-workspace-env',
  'orca-plugin-authoring',
  'orchestration',
]));

export const BUNDLED_SKILL_NAMES = Object.freeze([
  'team-role',
  'team-router',
]);

export const RETIRED_SKILL_NAMES = Object.freeze([
  'skillopt-review',
  'team-off',
  'team-on',
]);

/**
 * Known unmodified treeSha256 hashes (LF and CRLF variants) for retired skills
 * (`/team-on`, `/team-off` from v0.3.0; `/skillopt-review` from v0.4.0).
 * Computed with the repository `hashTree` algorithm (`relPath + "\0" + bytes + "\0"`).
 */
export const KNOWN_RETIRED_SKILL_HASHES = Object.freeze({
  'skillopt-review': Object.freeze(new Set([
    '1ce9a58ed14d1e93f8f5131f9ed33b2c0a5537afba0bc766c8391cd2876f3328', // v0.4.0 LF
    '900c292dabaf57647597867c684c9b2697c6a250ed9dc603eb647f22c2c0b6d6', // v0.4.0 CRLF
  ])),
  'team-on': Object.freeze(new Set([
    '68141013159887e9a60bba80946ac9183e233be498eeeaecd026089511928333', // v0.3.0 LF
    '2dce7f024f3ca3db06e58f4655f7df4ccb80e1183652dccdde0c80039064d151', // v0.3.0 CRLF
  ])),
  'team-off': Object.freeze(new Set([
    '75fa1af12b409e1e47d4ae95509f2ad22c2470c1965420cc0191fd740ca74c36', // v0.3.0 LF
    '1b3ecb4fd6f0bcb942d065ef045cd8476d6982fb618fac935a98ecf44db70c55', // v0.3.0 CRLF
  ])),
});

const VALID_OWNERSHIPS = new Set(['bundled', 'incubated', 'user-opted-in']);

export class SkillProjectionError extends Error {
  constructor(message, code = 'SKILL_PROJECTION_ERROR') {
    super(message);
    this.name = 'SkillProjectionError';
    this.code = code;
  }
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function isENOENT(err) {
  return err?.code === 'ENOENT';
}

function isSymlinkUnsupportedError(err) {
  const code = err?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP' || code === 'EINVAL' || code === 'EROFS';
}

function describeError(err) {
  return err instanceof Error ? err.message : String(err);
}

function normalizePathForCompare(target) {
  const normalized = path.normalize(target);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isInsideOrEqual(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function assertInside(root, target) {
  const rel = path.relative(root, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new SkillProjectionError(`path escapes its root: ${target}`, 'PATH_ESCAPE');
  }
}

function toAbs(root, rel) {
  return path.join(root, ...rel.split('/'));
}

async function statOrNull(target) {
  try {
    return await fs.stat(target);
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target);
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

async function isRegularFile(target) {
  const st = await lstatOrNull(target);
  return st !== null && st.isFile();
}

async function isRealDirectory(target) {
  const st = await lstatOrNull(target);
  return st !== null && st.isDirectory() && !st.isSymbolicLink();
}

async function realpathOrNull(target) {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

async function ensureDir(dir, mode) {
  if (Number.isInteger(mode) && process.platform !== 'win32') {
    await fs.mkdir(dir, { recursive: true, mode });
  } else {
    await fs.mkdir(dir, { recursive: true });
  }
}

async function assertNoSymlinkComponents(root, target) {
  if (!isInsideOrEqual(root, target)) return;
  let current = root;
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const st = await lstatOrNull(current);
    if (st?.isSymbolicLink()) {
      throw new SkillProjectionError(`refusing to traverse symbolic link: ${current}`, 'SYMLINK_TRAVERSAL_FORBIDDEN');
    }
  }
}

export function isValidSkillName(name) {
  return typeof name === 'string' && SKILL_NAME_PATTERN.test(name);
}

export function resolveHomeDir(opts = {}) {
  const raw = opts.homeDir ?? opts.realHomeDir ?? os.homedir();
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SkillProjectionError('homeDir must be a non-empty string', 'INVALID_PARAMS');
  }
  return path.resolve(raw);
}

export function canonicalSkillRootFor(homeDir) {
  return path.join(resolveHomeDir({ homeDir }), '.agents', 'skills');
}

export function backupParentFor(homeDir) {
  return path.join(resolveHomeDir({ homeDir }), '.agents', TAR_BACKUPS_DIR);
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function invokeOrcaJson(args, opts = {}) {
  const { runOrca, timeoutMs = 8000 } = opts;
  try {
    if (typeof runOrca === 'function') {
      const res = await runOrca(args);
      if (typeof res === 'string') {
        const parsed = safeJsonParse(res);
        return { ok: parsed !== null, data: parsed };
      }
      if (res && typeof res === 'object') {
        if (typeof res.stdout === 'string') {
          const parsed = safeJsonParse(res.stdout);
          return { ok: res.ok !== false && parsed !== null, data: parsed };
        }
        if ('data' in res) {
          return { ok: res.ok !== false && res.data !== null && res.data !== undefined, data: res.data };
        }
        return { ok: res.ok !== false, data: res };
      }
      return { ok: false, data: null };
    }

    const { stdout } = await execOrcaCliCommand(args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = safeJsonParse(stdout);
    return { ok: parsed !== null, data: parsed };
  } catch (err) {
    return { ok: false, data: null, error: describeError(err) };
  }
}

function extractSkillNamesFromOrcaList(data) {
  const names = [];
  const collect = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        names.push(item.trim());
      } else if (item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim()) {
        names.push(item.name.trim());
      }
    }
  };
  if (Array.isArray(data)) {
    collect(data);
  } else if (data && typeof data === 'object') {
    collect(data.topics);
    collect(data.skills);
    collect(data.result?.topics);
    collect(data.result?.skills);
  }
  return names;
}

function extractInstalledAgentsFromOrca(data) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.result?.agents)
      ? data.result.agents
      : Array.isArray(data?.agents)
        ? data.agents
        : null;
  if (!list) return null;
  const ids = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      ids.push(item.trim().toLowerCase());
    } else if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim()) {
      ids.push(item.id.trim().toLowerCase());
    }
  }
  return ids;
}

/**
 * Returns the union of static 11 `ORCA_RESERVED_SKILL_NAMES` and dynamic `orca skills list --json`.
 * Fail-closed: if the dynamic CLI probe fails, all 11 static reserved names are still enforced.
 */
export async function getReservedSkillNames(opts = {}) {
  const combined = new Set(ORCA_RESERVED_SKILL_NAMES);
  if (opts.extraReservedNames) {
    for (const name of opts.extraReservedNames) {
      if (typeof name === 'string' && name.trim()) combined.add(name.trim());
    }
  }
  if (opts.reservedNames) {
    for (const name of opts.reservedNames) {
      if (typeof name === 'string' && name.trim()) combined.add(name.trim());
    }
    return combined;
  }
  if (!opts.skipDynamicReservedLookup) {
    const res = await invokeOrcaJson(['skills', 'list', '--json'], opts);
    if (res.ok && res.data) {
      for (const name of extractSkillNamesFromOrcaList(res.data)) {
        combined.add(name);
      }
    }
  }
  return combined;
}

export async function discoverInstalledAgents(opts = {}) {
  if (Array.isArray(opts.installedAgents)) {
    return opts.installedAgents
      .filter((id) => typeof id === 'string' && id.trim() !== '')
      .map((id) => id.trim().toLowerCase());
  }
  const res = await invokeOrcaJson(['agent', 'installed', '--json'], opts);
  if (res.ok && res.data) {
    const parsed = extractInstalledAgentsFromOrca(res.data);
    if (parsed !== null) return parsed;
  }
  return ['claude'];
}

/**
 * Resolves the 4-class Agent projection profile:
 *   1. `claude` / `claude-agent-teams` (groupKey: 'claude') -> symlink (`$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`)
 *   2. `antigravity` -> symlink (`~/.gemini/config/skills`)
 *   3. `dsh` / `codex` / `gemini` / `opencode` / `droid` / others -> `reads-canonical` (`~/.agents/skills`, no symlink; `dsh` gets read-only shadow detection)
 *   4. `hermes` -> `manual-config` (`~/.hermes/skills`, returns `~/.hermes/config.yaml` snippet)
 */
export function resolveAgentSyncProfile(rawAgentId, homeDir, opts = {}) {
  const home = resolveHomeDir({ homeDir });
  const env = opts.env ?? process.env;
  const canonicalRoot = canonicalSkillRootFor(home);
  const agentId = typeof rawAgentId === 'string' && rawAgentId.trim()
    ? rawAgentId.trim().toLowerCase()
    : 'claude';

  if (agentId === 'claude' || agentId === 'claude-agent-teams') {
    const customClaudeDir = typeof opts.claudeConfigDir === 'string' && opts.claudeConfigDir.trim()
      ? opts.claudeConfigDir.trim()
      : (typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : '');
    const targetDir = customClaudeDir
      ? path.join(path.resolve(customClaudeDir), 'skills')
      : path.join(home, '.claude', 'skills');
    return {
      agentId,
      groupKey: 'claude',
      strategy: 'symlink',
      targetDir,
    };
  }

  if (agentId === 'antigravity') {
    return {
      agentId,
      groupKey: 'antigravity',
      strategy: 'symlink',
      targetDir: path.join(home, '.gemini', 'config', 'skills'),
    };
  }

  if (agentId === 'hermes') {
    const customHermesHome = typeof opts.hermesHome === 'string' && opts.hermesHome.trim()
      ? opts.hermesHome.trim()
      : (typeof env.HERMES_HOME === 'string' ? env.HERMES_HOME.trim() : '');
    const targetDir = customHermesHome
      ? path.join(path.resolve(customHermesHome), 'skills')
      : path.join(home, '.hermes', 'skills');
    return {
      agentId,
      groupKey: 'hermes',
      strategy: 'manual-config',
      targetDir,
      configHint: HERMES_CONFIG_HINT,
      configSnippet: HERMES_CONFIG_SNIPPET,
    };
  }

  return {
    agentId,
    groupKey: agentId,
    strategy: 'reads-canonical',
    targetDir: canonicalRoot,
  };
}

/** Deduplicates installed agents by `groupKey` (`claude` + `claude-agent-teams` -> single Claude projection). */
export function resolveUniqueAgentProfiles(installedAgents, homeDir, opts = {}) {
  if (!Array.isArray(installedAgents)) {
    return [resolveAgentSyncProfile('claude', homeDir, opts)];
  }
  const seen = new Set();
  const profiles = [];
  for (const rawId of installedAgents) {
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const profile = resolveAgentSyncProfile(rawId, homeDir, opts);
    if (seen.has(profile.groupKey)) continue;
    seen.add(profile.groupKey);
    profiles.push(profile);
  }
  return profiles;
}

/**
 * Classifies `<destDir>` against `<canonicalSkillDir>`:
 *   - `'managed-symlink'` iff `lstat` is symlink, `canonicalSkillDir` is a real directory containing `SKILL.md`,
 *     and `realpath(destDir) === realpath(canonicalSkillDir)` (case-insensitive on win32).
 *   - Any other symlink (external, dangling, escaping) -> `'unmanaged-symlink'` (`symlink-blocked`).
 */
export async function inspectSkillEntryKind(destDir, canonicalSkillDir) {
  const dest = await lstatOrNull(destDir);
  if (!dest) return 'missing';
  if (dest.isSymbolicLink()) {
    if (!canonicalSkillDir) return 'unmanaged-symlink';
    if (!(await isRealDirectory(canonicalSkillDir))) return 'unmanaged-symlink';
    if (!(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) return 'unmanaged-symlink';
    const [destReal, canonicalReal] = await Promise.all([
      realpathOrNull(destDir),
      realpathOrNull(canonicalSkillDir),
    ]);
    if (!destReal || !canonicalReal) return 'unmanaged-symlink';
    return normalizePathForCompare(destReal) === normalizePathForCompare(canonicalReal)
      ? 'managed-symlink'
      : 'unmanaged-symlink';
  }
  if (dest.isDirectory()) return 'real-dir';
  return 'non-dir';
}

/**
 * Read-only detection of `$DSH_HOME/skills/<name>` paths that shadow `~/.agents/skills/<name>`.
 * Never mutates `$DSH_HOME`.
 */
export async function detectDshShadowedPaths(homeDir, skillNames, opts = {}) {
  const home = resolveHomeDir({ homeDir });
  const env = opts.env ?? process.env;
  const rawDshHome = typeof opts.dshHome === 'string' && opts.dshHome.trim()
    ? opts.dshHome.trim()
    : (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : path.join(home, '.dsh'));
  const dshSkillsDir = path.join(path.resolve(rawDshHome), 'skills');
  const hits = [];
  const shadowedSkills = [];
  if ((await statOrNull(dshSkillsDir))?.isDirectory()) {
    for (const name of skillNames) {
      if (!isValidSkillName(name)) continue;
      const candidate = path.join(dshSkillsDir, name);
      if (await lstatOrNull(candidate)) {
        hits.push(candidate);
        shadowedSkills.push(name);
      }
    }
  }
  return { dshSkillsDir, shadowedPaths: hits, shadowedSkills };
}

async function scanTree(root) {
  const dirs = [];
  const files = [];
  const walk = async (relDir) => {
    const absDir = relDir ? toAbs(root, relDir) : root;
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      const st = await fs.lstat(abs);
      if (st.isSymbolicLink()) {
        throw new SkillProjectionError(`refusing to read or copy symbolic link: ${abs}`, 'SYMLINK_TRAVERSAL_FORBIDDEN');
      }
      if (st.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else if (st.isFile()) {
        files.push(rel);
      } else {
        throw new SkillProjectionError(`refusing to read or copy special file: ${abs}`, 'SPECIAL_FILE_FORBIDDEN');
      }
    }
  };
  await walk('');
  return { dirs, files: files.sort(compareText) };
}

/**
 * Exact repository tree hash (`skills-manifest.mjs` compatible):
 * files sorted by default UTF-16 code unit order, `sha256(rel + "\0" + bytes + "\0")`.
 */
export async function hashTree(root) {
  const layout = await scanTree(root);
  const hash = crypto.createHash('sha256');
  const files = new Map();
  for (const rel of layout.files) {
    const bytes = await fs.readFile(toAbs(root, rel));
    hash.update(rel, 'utf8');
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
    files.set(rel, crypto.createHash('sha256').update(bytes).digest('hex'));
  }
  return {
    treeSha256: hash.digest('hex'),
    fileCount: layout.files.length,
    files,
  };
}

/**
 * Strictly read-only reader for sibling plugin `mattpocock-deck`'s `.matt-deck-skills.json`.
 * Never mutates `.matt-deck-skills.json`.
 */
export async function readMattDeckManagedSkillNames(canonicalRoot) {
  const names = new Set();
  const manifestPath = path.join(canonicalRoot, MATT_DECK_MANIFEST_FILE);
  let text;
  try {
    text = await fs.readFile(manifestPath, 'utf8');
  } catch (err) {
    if (isENOENT(err)) return names;
    return names;
  }
  try {
    const parsed = JSON.parse(text);
    const skills = asRecord(parsed?.skills);
    for (const name of Object.keys(skills)) {
      if (isValidSkillName(name)) names.add(name);
    }
  } catch {
    // Malformed sibling manifest — do not crash, return empty set
  }
  return names;
}

export function parseTarSkillsManifest(raw) {
  const record = asRecord(raw);
  if (record.schemaVersion !== TAR_MANIFEST_SCHEMA_VERSION) return null;
  const pluginVersion = typeof record.pluginVersion === 'string' ? record.pluginVersion : DEFAULT_PLUGIN_VERSION;
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString();

  const skills = {};
  for (const [name, value] of Object.entries(asRecord(record.skills))) {
    if (!isValidSkillName(name)) continue;
    const entry = asRecord(value);
    if (typeof entry.treeSha256 !== 'string' || !entry.treeSha256) continue;
    const ownership = VALID_OWNERSHIPS.has(entry.ownership) ? entry.ownership : 'bundled';
    const normalized = {
      treeSha256: entry.treeSha256,
      fileCount: Number.isInteger(entry.fileCount) ? entry.fileCount : 1,
      pluginVersion: typeof entry.pluginVersion === 'string' ? entry.pluginVersion : pluginVersion,
      ownership,
      ...(typeof entry.evolved === 'boolean' ? { evolved: entry.evolved } : {}),
      ...(typeof entry.evolvedSha256 === 'string' ? { evolvedSha256: entry.evolvedSha256 } : {}),
      ...(typeof entry.originRef === 'string' ? { originRef: entry.originRef } : {}),
      ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}),
      ...(Array.isArray(entry.projections) ? { projections: entry.projections } : {}),
    };
    skills[name] = normalized;
  }

  const projections = [];
  if (Array.isArray(record.projections)) {
    for (const item of record.projections) {
      const p = asRecord(item);
      if (typeof p.groupKey !== 'string' || !p.groupKey.trim()) continue;
      if (typeof p.targetDir !== 'string' || !p.targetDir.trim()) continue;
      const mode = p.mode === 'link' || p.mode === 'copy' || p.mode === 'reads-canonical' || p.mode === 'manual-config'
        ? p.mode
        : 'link';
      projections.push({
        groupKey: p.groupKey,
        agentId: typeof p.agentId === 'string' ? p.agentId : p.groupKey,
        strategy: typeof p.strategy === 'string' ? p.strategy : (mode === 'link' || mode === 'copy' ? 'symlink' : mode),
        targetDir: p.targetDir,
        mode,
        skills: Array.isArray(p.skills) ? [...new Set(p.skills.filter(isValidSkillName))].sort(compareText) : [],
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : updatedAt,
      });
    }
  }

  return {
    schemaVersion: TAR_MANIFEST_SCHEMA_VERSION,
    pluginVersion,
    updatedAt,
    skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => compareText(a, b))),
    projections: projections.sort((a, b) => compareText(a.groupKey, b.groupKey)),
  };
}

export async function readTarSkillsManifest(canonicalRoot) {
  const manifestPath = path.join(canonicalRoot, TAR_MANIFEST_FILE);
  let text;
  try {
    text = await fs.readFile(manifestPath, 'utf8');
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
  try {
    return parseTarSkillsManifest(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function writeTarSkillsManifest(canonicalRoot, manifest) {
  const normalized = {
    schemaVersion: TAR_MANIFEST_SCHEMA_VERSION,
    pluginVersion: manifest.pluginVersion || DEFAULT_PLUGIN_VERSION,
    updatedAt: manifest.updatedAt || new Date().toISOString(),
    skills: Object.fromEntries(
      Object.entries(manifest.skills || {}).sort(([a], [b]) => compareText(a, b)),
    ),
    projections: [...(manifest.projections || [])].sort((a, b) => compareText(a.groupKey, b.groupKey)),
  };
  await ensureDir(canonicalRoot);
  await atomicWriteJson(path.join(canonicalRoot, TAR_MANIFEST_FILE), normalized, { spaces: 2 });
  return normalized;
}

function formatBackupTimestamp(now = new Date()) {
  const d = typeof now === 'function' ? now() : now;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function createBackupAllocator(homeDir, opts = {}) {
  let runBackupDir = null;
  const explicitBackupRoot = typeof opts.backupRoot === 'string' && opts.backupRoot.trim()
    ? path.resolve(opts.backupRoot)
    : null;

  return {
    get dir() {
      return runBackupDir;
    },
    async ensure() {
      if (runBackupDir) return runBackupDir;
      const home = resolveHomeDir({ homeDir });
      let backupsParent;
      if (explicitBackupRoot) {
        backupsParent = explicitBackupRoot;
      } else {
        const agentsRoot = path.join(home, '.agents');
        await assertNoSymlinkComponents(home, agentsRoot);
        backupsParent = backupParentFor(home);
      }
      await ensureDir(backupsParent, 0o700);
      const stamp = formatBackupTimestamp(opts.now);
      let candidate = path.join(backupsParent, stamp);
      if (await lstatOrNull(candidate)) {
        candidate = path.join(backupsParent, `${stamp}-${crypto.randomBytes(2).toString('hex')}`);
      }
      await ensureDir(candidate, 0o700);
      if (process.platform !== 'win32') {
        await fs.chmod(backupsParent, 0o700).catch(() => {});
        await fs.chmod(candidate, 0o700).catch(() => {});
      }
      runBackupDir = candidate;
      return candidate;
    },
    async nextSlot(preferredName) {
      const dir = await this.ensure();
      let candidate = path.join(dir, preferredName);
      if (await lstatOrNull(candidate)) {
        candidate = path.join(dir, `${preferredName}-${crypto.randomBytes(2).toString('hex')}`);
      }
      return candidate;
    },
  };
}

async function atomicRenameToBackup(srcPath, backupTarget, { failWithExdev = false } = {}) {
  try {
    if (failWithExdev) {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    }
    await fs.rename(srcPath, backupTarget);
  } catch (err) {
    if (err?.code === 'EXDEV') {
      throw new SkillProjectionError(
        `cross-device rename (EXDEV) refused for ${srcPath}; original preserved without deletion`,
        'EXDEV_REFUSED',
      );
    }
    throw err;
  }
}

async function copySkillTree(sourceDir, sourceMode, stagingDir) {
  const layout = await scanTree(sourceDir);
  for (const dir of layout.dirs) {
    const target = toAbs(stagingDir, dir);
    assertInside(stagingDir, target);
    await fs.mkdir(target, { recursive: true });
  }
  for (const file of layout.files) {
    const target = toAbs(stagingDir, file);
    assertInside(stagingDir, target);
    await fs.copyFile(toAbs(sourceDir, file), target);
  }
  if (process.platform !== 'win32') {
    await fs.chmod(stagingDir, sourceMode & 0o777);
  }
  return layout.files.length;
}

async function loadBundledSkillsCatalog(pluginSkillsDir) {
  const resolvedDir = path.resolve(pluginSkillsDir || DEFAULT_PLUGIN_SKILLS_DIR);
  const skills = {};
  const names = [];
  if (!(await isRealDirectory(resolvedDir))) {
    return { dir: resolvedDir, names, skills };
  }
  const entries = await fs.readdir(resolvedDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue;
    const skillDir = path.join(resolvedDir, entry.name);
    if (!(await isRealDirectory(skillDir))) continue;
    if (!(await isRegularFile(path.join(skillDir, SKILL_FILE)))) continue;
    const hashed = await hashTree(skillDir);
    skills[entry.name] = {
      name: entry.name,
      dir: skillDir,
      treeSha256: hashed.treeSha256,
      fileCount: hashed.fileCount,
    };
    names.push(entry.name);
  }
  names.sort(compareText);
  return { dir: resolvedDir, names, skills };
}

async function createManagedProjectionEntry(canonicalSkillDir, agentSkillsDir, skillName, faultInjection = {}) {
  const destDir = path.join(agentSkillsDir, skillName);
  assertInside(agentSkillsDir, destDir);

  if (faultInjection?.failAfterMigrationBackup) {
    throw new SkillProjectionError('injected failure after migration backup', 'INJECTED_FAILURE');
  }

  if (!faultInjection?.forceCopyFallback) {
    try {
      if (process.platform === 'win32') {
        await fs.symlink(path.resolve(canonicalSkillDir), destDir, 'junction');
      } else {
        const [realParent, realCanonical] = await Promise.all([
          fs.realpath(agentSkillsDir),
          fs.realpath(canonicalSkillDir),
        ]);
        const rel = path.relative(realParent, realCanonical);
        await fs.symlink(rel, destDir, 'dir');
      }
      return { mode: 'link' };
    } catch (err) {
      if (!isSymlinkUnsupportedError(err)) throw err;
    }
  }

  const srcStat = await lstatOrNull(canonicalSkillDir);
  if (!srcStat || !srcStat.isDirectory() || srcStat.isSymbolicLink()) {
    throw new SkillProjectionError(`canonical skill missing for copy fallback: ${canonicalSkillDir}`, 'NOT_A_REAL_SKILL_DIR');
  }
  const stagingDir = await fs.mkdtemp(path.join(agentSkillsDir, `.${skillName}.copy-`));
  try {
    await copySkillTree(canonicalSkillDir, srcStat.mode, stagingDir);
    await fs.rename(stagingDir, destDir);
    return { mode: 'copy' };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function installCanonicalSkill({
  name,
  sourceDir,
  canonicalRoot,
  existingKind,
  overwriteWithBackup,
  backupAllocator,
  faultInjection = {},
}) {
  const destDir = path.join(canonicalRoot, name);
  assertInside(canonicalRoot, destDir);

  const sourceStat = await lstatOrNull(sourceDir);
  if (!sourceStat || !sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    throw new SkillProjectionError(`bundled skill is not a real directory: ${sourceDir}`, 'NOT_A_REAL_SKILL_DIR');
  }

  const stagingDir = await fs.mkdtemp(path.join(canonicalRoot, `.${name}.tmp-`));
  try {
    const copiedFiles = await copySkillTree(sourceDir, sourceStat.mode, stagingDir);
    if (existingKind === 'missing') {
      await fs.rename(stagingDir, destDir);
      return { copiedFiles, backupPath: null };
    }

    if (overwriteWithBackup) {
      const backupTarget = await backupAllocator.nextSlot(`conflict-${name}`);
      await atomicRenameToBackup(destDir, backupTarget, {
        failWithExdev: Boolean(faultInjection?.failMigrationWithExdev),
      });
      try {
        if (faultInjection?.failAfterBackup) {
          throw new SkillProjectionError('injected failure after backup swap', 'INJECTED_FAILURE');
        }
        await fs.rename(stagingDir, destDir);
      } catch (err) {
        await fs.rename(backupTarget, destDir).catch(() => {});
        throw err;
      }
      return { copiedFiles, backupPath: backupTarget };
    }

    // In-place update of unmodified previous version: swap with temp backup then remove temp backup
    const tmpBackup = path.join(canonicalRoot, `.${name}.bak-${crypto.randomBytes(4).toString('hex')}`);
    await fs.rename(destDir, tmpBackup);
    try {
      if (faultInjection?.failAfterBackup) {
        throw new SkillProjectionError('injected failure after backup swap', 'INJECTED_FAILURE');
      }
      await fs.rename(stagingDir, destDir);
    } catch (err) {
      await fs.rename(tmpBackup, destDir).catch(() => {});
      throw err;
    }
    await fs.rm(tmpBackup, { recursive: true, force: true });
    return { copiedFiles, backupPath: null };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function projectSkillsForProfiles({
  skillNames,
  canonicalRoot,
  homeDir,
  profiles,
  bundledCatalog,
  tarManifest,
  overwriteConflicts,
  backupAllocator,
  faultInjection = {},
  opts = {},
}) {
  const agentReports = [];
  const projectionRecords = [];
  const conflictSkills = [];
  const symlinkBlockedSkills = [];
  const failed = [];
  let dshShadowedPaths = [];
  let dshShadowedSkills = [];
  let hermesConfig = null;

  for (const profile of profiles) {
    const report = {
      agentId: profile.agentId,
      groupKey: profile.groupKey,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      linkedSkills: [],
      migratedSkills: [],
      skippedSkills: [],
      conflictSkills: [],
      symlinkBlockedSkills: [],
      failed: [],
    };

    if (profile.strategy === 'reads-canonical') {
      report.skippedSkills.push(...skillNames);
      if (profile.agentId === 'dsh') {
        const shadow = await detectDshShadowedPaths(homeDir, skillNames, opts);
        report.shadowedPaths = shadow.shadowedPaths;
        report.shadowedSkills = shadow.shadowedSkills;
        dshShadowedPaths = shadow.shadowedPaths;
        dshShadowedSkills = shadow.shadowedSkills;
      }
      agentReports.push(report);
      projectionRecords.push({
        groupKey: profile.groupKey,
        agentId: profile.agentId,
        strategy: 'reads-canonical',
        targetDir: profile.targetDir,
        mode: 'reads-canonical',
        skills: [...skillNames].sort(compareText),
        updatedAt: new Date().toISOString(),
      });
      continue;
    }

    if (profile.strategy === 'manual-config') {
      report.skippedSkills.push(...skillNames);
      report.configHint = profile.configHint;
      report.configSnippet = profile.configSnippet;
      hermesConfig = {
        targetDir: profile.targetDir,
        configHint: profile.configHint,
        configSnippet: profile.configSnippet,
      };
      agentReports.push(report);
      projectionRecords.push({
        groupKey: profile.groupKey,
        agentId: profile.agentId,
        strategy: 'manual-config',
        targetDir: profile.targetDir,
        mode: 'manual-config',
        skills: [...skillNames].sort(compareText),
        updatedAt: new Date().toISOString(),
      });
      continue;
    }

    // `symlink` strategy (`claude` deduped, `antigravity`)
    try {
      const checkRoot = isInsideOrEqual(homeDir, profile.targetDir)
        ? homeDir
        : path.dirname(profile.targetDir);
      await assertNoSymlinkComponents(checkRoot, profile.targetDir);
      await ensureDir(profile.targetDir);
    } catch (err) {
      const reason = describeError(err);
      for (const name of skillNames) {
        report.failed.push({ skill: name, code: err?.code || 'DIR_PREPARE_FAILED', reason });
        failed.push({ skill: `${profile.groupKey}:${name}`, code: err?.code || 'DIR_PREPARE_FAILED', reason });
      }
      agentReports.push(report);
      continue;
    }

    let observedMode = 'link';
    const projectedSkills = [];

    for (const name of skillNames) {
      const canonicalSkillDir = path.join(canonicalRoot, name);
      if (!(await isRealDirectory(canonicalSkillDir)) || !(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) {
        continue;
      }
      const destDir = path.join(profile.targetDir, name);
      try {
        const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
        if (kind === 'managed-symlink') {
          report.skippedSkills.push(name);
          projectedSkills.push(name);
          continue;
        }
        if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
          report.symlinkBlockedSkills.push(name);
          if (!symlinkBlockedSkills.includes(name)) symlinkBlockedSkills.push(name);
          continue;
        }
        if (kind === 'missing') {
          const { mode } = await createManagedProjectionEntry(canonicalSkillDir, profile.targetDir, name, faultInjection);
          observedMode = mode;
          report.linkedSkills.push(name);
          projectedSkills.push(name);
          continue;
        }

        // `real-dir`: migrate unmodified copy atomically via backup -> symlink -> rollback on failure
        let currentHash;
        try {
          currentHash = await hashTree(destDir);
        } catch (err) {
          if (err instanceof SkillProjectionError) {
            report.symlinkBlockedSkills.push(name);
            if (!symlinkBlockedSkills.includes(name)) symlinkBlockedSkills.push(name);
            continue;
          }
          throw err;
        }
        const canonicalHash = await hashTree(canonicalSkillDir);
        const bundledHash = bundledCatalog?.skills?.[name]?.treeSha256;
        const manifestHash = tarManifest?.skills?.[name]?.treeSha256;
        const unmodified =
          currentHash.treeSha256 === canonicalHash.treeSha256
          || (bundledHash && currentHash.treeSha256 === bundledHash)
          || (manifestHash && currentHash.treeSha256 === manifestHash);

        if (!unmodified && !overwriteConflicts) {
          report.conflictSkills.push(name);
          if (!conflictSkills.includes(name)) conflictSkills.push(name);
          continue;
        }

        const backupTarget = await backupAllocator.nextSlot(`migrate-${profile.groupKey}-${name}`);
        await atomicRenameToBackup(destDir, backupTarget, {
          failWithExdev: Boolean(faultInjection?.failMigrationWithExdev),
        });
        try {
          const { mode } = await createManagedProjectionEntry(canonicalSkillDir, profile.targetDir, name, faultInjection);
          observedMode = mode;
          report.migratedSkills.push(name);
          projectedSkills.push(name);
        } catch (err) {
          await fs.rename(backupTarget, destDir).catch(() => {});
          throw err;
        }
      } catch (err) {
        const reason = describeError(err);
        const code = err?.code || 'PROJECTION_FAILED';
        report.failed.push({ skill: name, code, reason });
        failed.push({ skill: `${profile.groupKey}:${name}`, code, reason });
      }
    }

    report.mode = observedMode;
    agentReports.push(report);
    if (projectedSkills.length > 0) {
      projectionRecords.push({
        groupKey: profile.groupKey,
        agentId: profile.agentId,
        strategy: 'symlink',
        targetDir: profile.targetDir,
        mode: observedMode,
        skills: [...new Set(projectedSkills)].sort(compareText),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  return {
    agentReports,
    projectionRecords,
    conflictSkills,
    symlinkBlockedSkills,
    dshShadowedPaths,
    dshShadowedSkills,
    hermesConfig,
    failed,
  };
}

function mergeProjectionRecords(previousProjections, nextProjections, removedSkillNames = new Set()) {
  const map = new Map();
  for (const prev of previousProjections || []) {
    const kept = (prev.skills || []).filter((s) => !removedSkillNames.has(s));
    map.set(prev.groupKey, { ...prev, skills: [...new Set(kept)].sort(compareText) });
  }
  for (const next of nextProjections || []) {
    const prev = map.get(next.groupKey);
    if (prev && normalizePathForCompare(prev.targetDir) === normalizePathForCompare(next.targetDir)) {
      const merged = [...new Set([...(prev.skills || []), ...(next.skills || [])])]
        .filter((s) => !removedSkillNames.has(s))
        .sort(compareText);
      map.set(next.groupKey, {
        ...next,
        skills: merged,
      });
    } else {
      map.set(next.groupKey, {
        ...next,
        skills: [...new Set((next.skills || []).filter((s) => !removedSkillNames.has(s)))].sort(compareText),
      });
    }
  }
  return [...map.values()].sort((a, b) => compareText(a.groupKey, b.groupKey));
}

function isKnownUnmodifiedRetiredSkill(legacyName, treeSha256, tarManifest) {
  const known = KNOWN_RETIRED_SKILL_HASHES[legacyName];
  if (known && known.has(treeSha256)) return true;
  const entry = tarManifest?.skills?.[legacyName];
  if (entry && !entry.evolved && entry.treeSha256 === treeSha256) return true;
  return false;
}

async function isDanglingManagedRetiredSymlink(destDir, canonicalLegacyDir) {
  try {
    const rawTarget = await fs.readlink(destDir);
    const parentReal = (await realpathOrNull(path.dirname(destDir))) || path.dirname(destDir);
    const resolvedTarget = path.resolve(parentReal, rawTarget);
    const canonicalParentReal = (await realpathOrNull(path.dirname(canonicalLegacyDir))) || path.dirname(canonicalLegacyDir);
    const expectedCanonical = path.join(canonicalParentReal, path.basename(canonicalLegacyDir));
    return normalizePathForCompare(resolvedTarget) === normalizePathForCompare(expectedCanonical)
      || normalizePathForCompare(path.resolve(path.dirname(destDir), rawTarget)) === normalizePathForCompare(path.resolve(canonicalLegacyDir));
  } catch {
    return false;
  }
}

async function retireLegacySkills({
  canonicalRoot,
  symlinkProfiles,
  reservedNames,
  deckManagedNames,
  tarManifest,
  backupAllocator,
  faultInjection = {},
}) {
  const retiredSkills = [];
  const removedNames = new Set();
  const failed = [];

  for (const legacyName of RETIRED_SKILL_NAMES) {
    if (reservedNames.has(legacyName) || deckManagedNames.has(legacyName)) {
      continue;
    }

    const canonicalLegacyDir = path.join(canonicalRoot, legacyName);
    const canonicalStat = await lstatOrNull(canonicalLegacyDir);

    if (canonicalStat) {
      if (canonicalStat.isSymbolicLink() || !canonicalStat.isDirectory()) {
        retiredSkills.push({
          name: legacyName,
          status: 'symlink-blocked',
          path: canonicalLegacyDir,
        });
        continue;
      }

      let hashed;
      try {
        hashed = await hashTree(canonicalLegacyDir);
      } catch (err) {
        retiredSkills.push({
          name: legacyName,
          status: 'deprecated-modified',
          path: canonicalLegacyDir,
          reason: describeError(err),
        });
        continue;
      }

      if (!isKnownUnmodifiedRetiredSkill(legacyName, hashed.treeSha256, tarManifest)) {
        retiredSkills.push({
          name: legacyName,
          status: 'deprecated-modified',
          path: canonicalLegacyDir,
          treeSha256: hashed.treeSha256,
        });
        continue;
      }

      // Identify verified Managed Symlinks & agent copies BEFORE moving canonical dir (otherwise realpath breaks)
      const managedSymlinksToUnlink = [];
      const agentRealDirsToCheck = [];
      for (const profile of symlinkProfiles) {
        const destDir = path.join(profile.targetDir, legacyName);
        const kind = await inspectSkillEntryKind(destDir, canonicalLegacyDir);
        if (kind === 'managed-symlink') {
          managedSymlinksToUnlink.push({ groupKey: profile.groupKey, destDir });
        } else if (kind === 'real-dir') {
          agentRealDirsToCheck.push({ groupKey: profile.groupKey, destDir });
        }
      }

      try {
        const backupTarget = await backupAllocator.nextSlot(`retired-${legacyName}`);
        await atomicRenameToBackup(canonicalLegacyDir, backupTarget, {
          failWithExdev: Boolean(faultInjection?.failRetireWithExdev || faultInjection?.failMigrationWithExdev),
        });

        const removedSymlinks = [];
        for (const item of managedSymlinksToUnlink) {
          await fs.unlink(item.destDir).catch(() => {});
          removedSymlinks.push(item.destDir);
        }

        const agentBackups = [];
        const modifiedAgentCopies = [];
        for (const item of agentRealDirsToCheck) {
          try {
            const agentHash = await hashTree(item.destDir);
            if (isKnownUnmodifiedRetiredSkill(legacyName, agentHash.treeSha256, tarManifest)) {
              const agentBackup = await backupAllocator.nextSlot(`retired-${item.groupKey}-${legacyName}`);
              await atomicRenameToBackup(item.destDir, agentBackup, {
                failWithExdev: Boolean(faultInjection?.failRetireWithExdev || faultInjection?.failMigrationWithExdev),
              });
              agentBackups.push(agentBackup);
            } else {
              modifiedAgentCopies.push(item.destDir);
            }
          } catch {
            modifiedAgentCopies.push(item.destDir);
          }
        }

        removedNames.add(legacyName);
        retiredSkills.push({
          name: legacyName,
          status: 'retired',
          backupPath: backupTarget,
          removedSymlinks,
          ...(agentBackups.length > 0 ? { agentBackups } : {}),
          ...(modifiedAgentCopies.length > 0 ? { modifiedAgentCopies } : {}),
        });
      } catch (err) {
        const reason = describeError(err);
        const code = err?.code || 'RETIRE_FAILED';
        failed.push({ skill: legacyName, code, reason });
        retiredSkills.push({
          name: legacyName,
          status: 'failed',
          code,
          reason,
          path: canonicalLegacyDir,
        });
      }
      continue;
    }

    // Canonical absent: clean up any dangling managed symlinks or orphan unmodified real-dir copies
    for (const profile of symlinkProfiles) {
      const destDir = path.join(profile.targetDir, legacyName);
      const st = await lstatOrNull(destDir);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        if (await isDanglingManagedRetiredSymlink(destDir, canonicalLegacyDir)) {
          await fs.unlink(destDir).catch(() => {});
          removedNames.add(legacyName);
          retiredSkills.push({
            name: legacyName,
            status: 'retired',
            removedSymlinks: [destDir],
            agentId: profile.agentId,
          });
        }
        continue;
      }
      if (!st.isDirectory()) continue;
      try {
        const agentHash = await hashTree(destDir);
        if (isKnownUnmodifiedRetiredSkill(legacyName, agentHash.treeSha256, tarManifest)) {
          const agentBackup = await backupAllocator.nextSlot(`retired-${profile.groupKey}-${legacyName}`);
          await atomicRenameToBackup(destDir, agentBackup, {
            failWithExdev: Boolean(faultInjection?.failRetireWithExdev || faultInjection?.failMigrationWithExdev),
          });
          removedNames.add(legacyName);
          retiredSkills.push({
            name: legacyName,
            status: 'retired',
            backupPath: agentBackup,
            removedSymlinks: [],
            agentId: profile.agentId,
          });
        } else {
          retiredSkills.push({
            name: legacyName,
            status: 'deprecated-modified',
            path: destDir,
            agentId: profile.agentId,
          });
        }
      } catch (err) {
        const reason = describeError(err);
        const code = err?.code || 'RETIRE_FAILED';
        failed.push({ skill: `${profile.groupKey}:${legacyName}`, code, reason });
        retiredSkills.push({
          name: legacyName,
          status: 'failed',
          code,
          reason,
          path: destDir,
        });
      }
    }
  }

  return { retiredSkills, removedNames, failed };
}

/**
 * Syncs bundled TAR skills into `<realHome>/.agents/skills/`, projects them to installed agents,
 * protects `evolved: true` skills, skips conflicts/Deck-owned/symlink-blocked skills,
 * and atomically retires unmodified legacy `/team-on` and `/team-off`.
 */
export async function syncBundledSkills(opts = {}) {
  const trigger = opts.trigger === 'activate' ? 'activate' : 'manual';
  const overwriteConflicts = Boolean(opts.overwriteConflicts);
  const overwriteEvolved = Boolean(opts.overwriteEvolved);
  const homeDir = resolveHomeDir(opts);
  const canonicalRoot = canonicalSkillRootFor(homeDir);
  const pluginVersion = opts.pluginVersion || DEFAULT_PLUGIN_VERSION;

  const [reservedNames, installedAgents, deckManagedNames, bundledCatalog] = await Promise.all([
    getReservedSkillNames(opts),
    discoverInstalledAgents(opts),
    readMattDeckManagedSkillNames(canonicalRoot),
    loadBundledSkillsCatalog(opts.pluginSkillsDir),
  ]);

  const profiles = resolveUniqueAgentProfiles(installedAgents, homeDir, opts);
  const symlinkProfiles = profiles.filter((p) => p.strategy === 'symlink');
  const backupAllocator = createBackupAllocator(homeDir, opts);

  const report = {
    ok: true,
    trigger,
    canonicalRoot,
    backupDir: null,
    installedAgents,
    installedSkills: [],
    updatedSkills: [],
    unchangedSkills: [],
    overwrittenSkills: [],
    evolvedSkippedSkills: [],
    conflictSkills: [],
    symlinkBlockedSkills: [],
    deckBlockedSkills: [],
    retiredSkills: [],
    agentReports: [],
    dshShadowedPaths: [],
    dshShadowedSkills: [],
    hermesConfig: null,
    failed: [],
  };

  try {
    await assertNoSymlinkComponents(homeDir, canonicalRoot);
    await ensureDir(canonicalRoot);
  } catch (err) {
    report.ok = false;
    report.failed.push({
      skill: canonicalRoot,
      code: err?.code || 'CANONICAL_ROOT_UNAVAILABLE',
      reason: describeError(err),
    });
    return report;
  }

  const prevManifest = await readTarSkillsManifest(canonicalRoot).catch(() => null);
  const nextSkills = { ...(prevManifest?.skills || {}) };
  const readyForProjection = [];
  const nowIso = new Date().toISOString();

  for (const name of bundledCatalog.names) {
    if (reservedNames.has(name)) {
      report.failed.push({
        skill: name,
        code: 'RESERVED_ORCA_SKILL_NAME',
        reason: `refusing to write Orca reserved skill: ${name}`,
      });
      continue;
    }

    if (deckManagedNames.has(name)) {
      report.deckBlockedSkills.push(name);
      continue;
    }

    const bundled = bundledCatalog.skills[name];
    const prevEntry = prevManifest?.skills?.[name];
    const destDir = path.join(canonicalRoot, name);

    // Protect evolved skills from being overwritten on sync
    if (prevEntry?.evolved === true && !overwriteEvolved) {
      report.evolvedSkippedSkills.push(name);
      if ((await isRealDirectory(destDir)) && (await isRegularFile(path.join(destDir, SKILL_FILE)))) {
        readyForProjection.push(name);
      }
      continue;
    }

    const destStat = await lstatOrNull(destDir);
    if (!destStat) {
      try {
        await installCanonicalSkill({
          name,
          sourceDir: bundled.dir,
          canonicalRoot,
          existingKind: 'missing',
          overwriteWithBackup: false,
          backupAllocator,
          faultInjection: opts.faultInjection,
        });
        nextSkills[name] = {
          treeSha256: bundled.treeSha256,
          fileCount: bundled.fileCount,
          pluginVersion,
          ownership: 'bundled',
          evolved: false,
          updatedAt: nowIso,
        };
        report.installedSkills.push(name);
        readyForProjection.push(name);
      } catch (err) {
        report.failed.push({ skill: name, code: err?.code || 'INSTALL_FAILED', reason: describeError(err) });
      }
      continue;
    }

    if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
      report.symlinkBlockedSkills.push(name);
      continue;
    }

    let currentHash;
    try {
      currentHash = await hashTree(destDir);
    } catch (err) {
      if (err instanceof SkillProjectionError) {
        report.symlinkBlockedSkills.push(name);
        continue;
      }
      report.failed.push({ skill: name, code: err?.code || 'HASH_FAILED', reason: describeError(err) });
      continue;
    }

    if (currentHash.treeSha256 === bundled.treeSha256) {
      nextSkills[name] = {
        ...(prevEntry || {}),
        treeSha256: bundled.treeSha256,
        fileCount: bundled.fileCount,
        pluginVersion,
        ownership: prevEntry?.ownership || 'bundled',
        evolved: false,
        updatedAt: prevEntry?.updatedAt || nowIso,
      };
      report.unchangedSkills.push(name);
      readyForProjection.push(name);
      continue;
    }

    const isUnmodifiedPreviousBundled = prevEntry && prevEntry.treeSha256 === currentHash.treeSha256;
    if (isUnmodifiedPreviousBundled) {
      try {
        await installCanonicalSkill({
          name,
          sourceDir: bundled.dir,
          canonicalRoot,
          existingKind: 'real-dir',
          overwriteWithBackup: false,
          backupAllocator,
          faultInjection: opts.faultInjection,
        });
        nextSkills[name] = {
          treeSha256: bundled.treeSha256,
          fileCount: bundled.fileCount,
          pluginVersion,
          ownership: 'bundled',
          evolved: false,
          updatedAt: nowIso,
        };
        report.updatedSkills.push(name);
        readyForProjection.push(name);
      } catch (err) {
        report.failed.push({ skill: name, code: err?.code || 'UPDATE_FAILED', reason: describeError(err) });
      }
      continue;
    }

    // Locally modified conflict
    if (!overwriteConflicts) {
      report.conflictSkills.push(name);
      continue;
    }

    try {
      await installCanonicalSkill({
        name,
        sourceDir: bundled.dir,
        canonicalRoot,
        existingKind: 'real-dir',
        overwriteWithBackup: true,
        backupAllocator,
        faultInjection: opts.faultInjection,
      });
      nextSkills[name] = {
        treeSha256: bundled.treeSha256,
        fileCount: bundled.fileCount,
        pluginVersion,
        ownership: 'bundled',
        evolved: false,
        updatedAt: nowIso,
      };
      report.overwrittenSkills.push(name);
      readyForProjection.push(name);
    } catch (err) {
      report.failed.push({ skill: name, code: err?.code || 'OVERWRITE_FAILED', reason: describeError(err) });
    }
  }

  // Also keep projections synced for any non-bundled TAR-owned skills (incubated / user-opted-in)
  for (const [name, entry] of Object.entries(nextSkills)) {
    if (readyForProjection.includes(name)) continue;
    if (reservedNames.has(name) || deckManagedNames.has(name) || RETIRED_SKILL_NAMES.includes(name)) continue;
    if (entry.ownership === 'incubated' || entry.ownership === 'user-opted-in') {
      const dir = path.join(canonicalRoot, name);
      if ((await isRealDirectory(dir)) && (await isRegularFile(path.join(dir, SKILL_FILE)))) {
        readyForProjection.push(name);
      }
    }
  }
  readyForProjection.sort(compareText);

  const projRes = await projectSkillsForProfiles({
    skillNames: readyForProjection,
    canonicalRoot,
    homeDir,
    profiles,
    bundledCatalog,
    tarManifest: { ...(prevManifest || {}), skills: nextSkills },
    overwriteConflicts,
    backupAllocator,
    faultInjection: opts.faultInjection,
    opts,
  });

  report.agentReports = projRes.agentReports;
  report.dshShadowedPaths = projRes.dshShadowedPaths;
  report.dshShadowedSkills = projRes.dshShadowedSkills;
  report.hermesConfig = projRes.hermesConfig;
  for (const c of projRes.conflictSkills) {
    if (!report.conflictSkills.includes(c)) report.conflictSkills.push(c);
  }
  for (const b of projRes.symlinkBlockedSkills) {
    if (!report.symlinkBlockedSkills.includes(b)) report.symlinkBlockedSkills.push(b);
  }
  report.failed.push(...projRes.failed);

  // Retire legacy `/team-on` and `/team-off`
  const retireRes = await retireLegacySkills({
    canonicalRoot,
    symlinkProfiles,
    reservedNames,
    deckManagedNames,
    tarManifest: prevManifest,
    backupAllocator,
    faultInjection: opts.faultInjection,
  });
  report.retiredSkills = retireRes.retiredSkills;
  report.failed.push(...retireRes.failed);

  for (const removed of retireRes.removedNames) {
    delete nextSkills[removed];
  }

  const mergedProjections = mergeProjectionRecords(
    prevManifest?.projections,
    projRes.projectionRecords,
    retireRes.removedNames,
  );

  // Attach per-skill projection summary
  for (const name of Object.keys(nextSkills)) {
    nextSkills[name] = {
      ...nextSkills[name],
      projections: mergedProjections
        .filter((p) => p.skills.includes(name))
        .map((p) => ({ groupKey: p.groupKey, strategy: p.strategy, mode: p.mode, targetDir: p.targetDir })),
    };
  }

  await writeTarSkillsManifest(canonicalRoot, {
    pluginVersion,
    updatedAt: nowIso,
    skills: nextSkills,
    projections: mergedProjections,
  });

  report.backupDir = backupAllocator.dir;
  report.ok = report.failed.length === 0;
  return report;
}

/**
 * Projects a single canonical skill (`<realHome>/.agents/skills/<skillName>`) to all installed agents.
 * Used by `syncBundledSkills` and ownership adoption when projecting canonical skills.
 */
export async function projectSkillToInstalledAgents(skillName, opts = {}) {
  if (!isValidSkillName(skillName)) {
    throw new SkillProjectionError(`invalid skill name: ${JSON.stringify(skillName)}`, 'INVALID_SKILL_NAME');
  }

  const homeDir = resolveHomeDir(opts);
  const canonicalRoot = canonicalSkillRootFor(homeDir);
  const reason = opts.reason || 'bundled';
  const overwriteConflicts = Boolean(opts.overwriteConflicts);
  const updateManifest = opts.updateManifest !== false;

  const [reservedNames, deckManagedNames, installedAgents] = await Promise.all([
    getReservedSkillNames(opts),
    readMattDeckManagedSkillNames(canonicalRoot),
    discoverInstalledAgents(opts),
  ]);

  if (reservedNames.has(skillName)) {
    throw new SkillProjectionError(`refusing to project Orca reserved skill: ${skillName}`, 'RESERVED_ORCA_SKILL_NAME');
  }
  if (deckManagedNames.has(skillName)) {
    throw new SkillProjectionError(
      `refusing to project mattpocock-deck managed skill: ${skillName}`,
      'DECK_OWNED_SKILL',
    );
  }

  await assertNoSymlinkComponents(homeDir, canonicalRoot);
  const canonicalSkillDir = path.join(canonicalRoot, skillName);
  assertInside(canonicalRoot, canonicalSkillDir);
  const canonicalStat = await lstatOrNull(canonicalSkillDir);
  if (!canonicalStat) {
    throw new SkillProjectionError(`canonical skill directory missing: ${canonicalSkillDir}`, 'NOT_A_REAL_SKILL_DIR');
  }
  if (canonicalStat.isSymbolicLink()) {
    throw new SkillProjectionError(
      `refusing to project symbolic link in canonical root: ${canonicalSkillDir}`,
      'SYMLINK_TRAVERSAL_FORBIDDEN',
    );
  }
  if (!canonicalStat.isDirectory() || !(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) {
    throw new SkillProjectionError(
      `canonical skill must be a real directory containing ${SKILL_FILE}: ${canonicalSkillDir}`,
      'NOT_A_REAL_SKILL_DIR',
    );
  }

  const profiles = resolveUniqueAgentProfiles(installedAgents, homeDir, opts);
  const prevManifest = await readTarSkillsManifest(canonicalRoot).catch(() => null);
  const backupAllocator = createBackupAllocator(homeDir, opts);

  const projRes = await projectSkillsForProfiles({
    skillNames: [skillName],
    canonicalRoot,
    homeDir,
    profiles,
    bundledCatalog: null,
    tarManifest: prevManifest,
    overwriteConflicts,
    backupAllocator,
    faultInjection: opts.faultInjection,
    opts,
  });

  if (updateManifest && prevManifest?.skills?.[skillName]) {
    const mergedProjections = mergeProjectionRecords(prevManifest.projections, projRes.projectionRecords);
    const nextSkills = { ...prevManifest.skills };
    nextSkills[skillName] = {
      ...nextSkills[skillName],
      projections: mergedProjections
        .filter((p) => p.skills.includes(skillName))
        .map((p) => ({ groupKey: p.groupKey, strategy: p.strategy, mode: p.mode, targetDir: p.targetDir })),
    };
    await writeTarSkillsManifest(canonicalRoot, {
      pluginVersion: opts.pluginVersion || prevManifest.pluginVersion || DEFAULT_PLUGIN_VERSION,
      updatedAt: new Date().toISOString(),
      skills: nextSkills,
      projections: mergedProjections,
    });
  }

  return {
    ok: projRes.failed.length === 0,
    skillName,
    reason,
    canonicalSkillDir,
    backupDir: backupAllocator.dir,
    installedAgents,
    agentReports: projRes.agentReports,
    conflictSkills: projRes.conflictSkills,
    symlinkBlockedSkills: projRes.symlinkBlockedSkills,
    dshShadowedPaths: projRes.dshShadowedPaths,
    dshShadowedSkills: projRes.dshShadowedSkills,
    hermesConfig: projRes.hermesConfig,
    failed: projRes.failed,
  };
}

/**
 * Removes projected entries (and optionally backs up canonical skill) safely:
 *   - Hard-rejects Orca reserved names and `.matt-deck-skills.json` skills.
 *   - Unlinks ONLY verified `Managed Symlink` entries pointing to `<realHome>/.agents/skills/<skillName>`.
 *   - Never deletes `unmanaged-symlink` (`symlink-blocked`) entries; backs up real dirs atomically (refuses `EXDEV`).
 */
export async function removeSkillProjection(skillName, opts = {}) {
  if (!isValidSkillName(skillName)) {
    throw new SkillProjectionError(`invalid skill name: ${JSON.stringify(skillName)}`, 'INVALID_SKILL_NAME');
  }

  const homeDir = resolveHomeDir(opts);
  const canonicalRoot = canonicalSkillRootFor(homeDir);
  const onlyManagedSymlinks = opts.onlyManagedSymlinks !== false;
  const removeCanonical = Boolean(opts.removeCanonical);
  const updateManifest = opts.updateManifest !== false;

  const [reservedNames, deckManagedNames, installedAgents] = await Promise.all([
    getReservedSkillNames(opts),
    readMattDeckManagedSkillNames(canonicalRoot),
    discoverInstalledAgents(opts),
  ]);

  if (reservedNames.has(skillName)) {
    throw new SkillProjectionError(`refusing to remove Orca reserved skill: ${skillName}`, 'RESERVED_ORCA_SKILL_NAME');
  }
  if (deckManagedNames.has(skillName)) {
    throw new SkillProjectionError(
      `refusing to remove mattpocock-deck managed skill: ${skillName}`,
      'DECK_OWNED_SKILL',
    );
  }

  const prevManifest = await readTarSkillsManifest(canonicalRoot).catch(() => null);
  const profiles = resolveUniqueAgentProfiles(installedAgents, homeDir, opts);
  const candidateDirs = new Map();
  for (const p of profiles) {
    if (p.strategy === 'symlink') {
      candidateDirs.set(normalizePathForCompare(p.targetDir), { groupKey: p.groupKey, targetDir: p.targetDir });
    }
  }
  for (const p of prevManifest?.projections || []) {
    if (p.strategy === 'symlink' && p.targetDir) {
      const key = normalizePathForCompare(p.targetDir);
      if (!candidateDirs.has(key)) {
        candidateDirs.set(key, { groupKey: p.groupKey, targetDir: p.targetDir });
      }
    }
  }

  const canonicalSkillDir = path.join(canonicalRoot, skillName);
  const backupAllocator = createBackupAllocator(homeDir, opts);
  const removedSymlinks = [];
  const skippedUnmanaged = [];
  const skippedRealDirs = [];
  const backedUpDirs = [];
  const failed = [];
  let canonicalBackupPath = null;

  // Step 1: Check and unlink verified Managed Symlinks BEFORE moving canonical dir
  for (const { groupKey, targetDir } of candidateDirs.values()) {
    const destDir = path.join(targetDir, skillName);
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
    if (kind === 'missing') continue;
    if (kind === 'managed-symlink') {
      try {
        await fs.unlink(destDir);
        removedSymlinks.push(destDir);
      } catch (err) {
        failed.push({ target: destDir, code: err?.code || 'UNLINK_FAILED', reason: describeError(err) });
      }
      continue;
    }
    if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
      skippedUnmanaged.push(destDir);
      continue;
    }
    // `real-dir`
    if (onlyManagedSymlinks) {
      skippedRealDirs.push(destDir);
      continue;
    }
    try {
      const backupTarget = await backupAllocator.nextSlot(`removed-${groupKey}-${skillName}`);
      await atomicRenameToBackup(destDir, backupTarget, {
        failWithExdev: Boolean(opts.faultInjection?.failMigrationWithExdev),
      });
      backedUpDirs.push({ from: destDir, backupPath: backupTarget });
    } catch (err) {
      failed.push({ target: destDir, code: err?.code || 'BACKUP_FAILED', reason: describeError(err) });
    }
  }

  // Step 2: Optionally back up & remove canonical real directory
  if (removeCanonical) {
    const canonicalStat = await lstatOrNull(canonicalSkillDir);
    if (canonicalStat) {
      if (canonicalStat.isSymbolicLink() || !canonicalStat.isDirectory()) {
        skippedUnmanaged.push(canonicalSkillDir);
      } else {
        try {
          const backupTarget = await backupAllocator.nextSlot(`removed-${skillName}`);
          await atomicRenameToBackup(canonicalSkillDir, backupTarget, {
            failWithExdev: Boolean(opts.faultInjection?.failMigrationWithExdev),
          });
          canonicalBackupPath = backupTarget;
        } catch (err) {
          failed.push({ target: canonicalSkillDir, code: err?.code || 'BACKUP_FAILED', reason: describeError(err) });
        }
      }
    }
  }

  // Step 3: Update `.tar-skills.json`
  if (updateManifest && prevManifest) {
    const nextSkills = { ...prevManifest.skills };
    if (removeCanonical && !failed.some((f) => f.target === canonicalSkillDir)) {
      delete nextSkills[skillName];
    }
    const nextProjections = mergeProjectionRecords(prevManifest.projections, [], new Set([skillName]));
    if (nextSkills[skillName]) {
      nextSkills[skillName] = { ...nextSkills[skillName], projections: [] };
    }
    await writeTarSkillsManifest(canonicalRoot, {
      pluginVersion: opts.pluginVersion || prevManifest.pluginVersion || DEFAULT_PLUGIN_VERSION,
      updatedAt: new Date().toISOString(),
      skills: nextSkills,
      projections: nextProjections,
    });
  }

  return {
    ok: failed.length === 0,
    skillName,
    backupDir: backupAllocator.dir,
    removedSymlinks,
    skippedUnmanaged,
    skippedRealDirs,
    backedUpDirs,
    canonicalBackupPath,
    failed,
  };
}

/**
 * Explicit Panel opt-in ("纳入 TAR 技能托管"):
 * Verifies the skill is a real directory under `<realHome>/.agents/skills/<skillName>` containing `SKILL.md`,
 * is neither an Orca reserved name nor owned by `mattpocock-deck`, and registers `ownership: "user-opted-in"`
 * in `.tar-skills.json`.
 */
export async function adoptSkillOwnership(skillName, opts = {}) {
  if (!isValidSkillName(skillName)) {
    throw new SkillProjectionError(`invalid skill name: ${JSON.stringify(skillName)}`, 'INVALID_SKILL_NAME');
  }

  const homeDir = resolveHomeDir(opts);
  const canonicalRoot = canonicalSkillRootFor(homeDir);
  const pluginVersion = opts.pluginVersion || DEFAULT_PLUGIN_VERSION;

  const [reservedNames, deckManagedNames] = await Promise.all([
    getReservedSkillNames(opts),
    readMattDeckManagedSkillNames(canonicalRoot),
  ]);

  if (reservedNames.has(skillName)) {
    throw new SkillProjectionError(
      `refusing to adopt Orca reserved skill: ${skillName}`,
      'RESERVED_ORCA_SKILL_NAME',
    );
  }
  if (deckManagedNames.has(skillName)) {
    throw new SkillProjectionError(
      `refusing to adopt mattpocock-deck managed skill: ${skillName}`,
      'DECK_OWNED_SKILL',
    );
  }

  await assertNoSymlinkComponents(homeDir, canonicalRoot);
  const skillDir = path.join(canonicalRoot, skillName);
  assertInside(canonicalRoot, skillDir);

  const st = await lstatOrNull(skillDir);
  if (!st) {
    throw new SkillProjectionError(`skill directory does not exist in canonical root: ${skillDir}`, 'NOT_A_REAL_SKILL_DIR');
  }
  if (st.isSymbolicLink()) {
    throw new SkillProjectionError(
      `refusing to adopt symbolic link: ${skillDir}`,
      'SYMLINK_TRAVERSAL_FORBIDDEN',
    );
  }
  if (!st.isDirectory()) {
    throw new SkillProjectionError(`skill path is not a real directory: ${skillDir}`, 'NOT_A_REAL_SKILL_DIR');
  }
  if (!(await isRegularFile(path.join(skillDir, SKILL_FILE)))) {
    throw new SkillProjectionError(`skill directory is missing regular ${SKILL_FILE}: ${skillDir}`, 'NOT_A_REAL_SKILL_DIR');
  }

  const hashed = await hashTree(skillDir);
  const prevManifest = await readTarSkillsManifest(canonicalRoot).catch(() => null);
  const prevEntry = prevManifest?.skills?.[skillName];
  const alreadyOwned = Boolean(prevEntry);
  const ownership = prevEntry?.ownership || 'user-opted-in';
  const nowIso = new Date().toISOString();

  const nextEntry = {
    ...(prevEntry || {}),
    treeSha256: hashed.treeSha256,
    fileCount: hashed.fileCount,
    pluginVersion,
    ownership,
    evolved: Boolean(prevEntry?.evolved),
    updatedAt: nowIso,
  };

  const nextSkills = {
    ...(prevManifest?.skills || {}),
    [skillName]: nextEntry,
  };

  await writeTarSkillsManifest(canonicalRoot, {
    pluginVersion,
    updatedAt: nowIso,
    skills: nextSkills,
    projections: prevManifest?.projections || [],
  });

  let projection = null;
  if (opts.projectAfterAdopt !== false) {
    projection = await projectSkillToInstalledAgents(skillName, {
      ...opts,
      reason: 'user-opted-in',
      updateManifest: true,
    });
  }

  return {
    ok: projection ? projection.ok : true,
    skillName,
    ownership,
    alreadyOwned,
    treeSha256: hashed.treeSha256,
    fileCount: hashed.fileCount,
    canonicalSkillDir: skillDir,
    projection,
  };
}

/**
 * Read-only health snapshot of canonical skills, `.tar-skills.json`, installed agent projections,
 * DSH shadowing, Hermes config guidance, and retired `/team-on`/`/team-off` remnants.
 * Never mutates disk.
 */
export async function inspectSkillProjections(opts = {}) {
  const homeDir = resolveHomeDir(opts);
  const canonicalRoot = canonicalSkillRootFor(homeDir);

  const [reservedNames, installedAgents, deckManagedNames, tarManifest, bundledCatalog] = await Promise.all([
    getReservedSkillNames(opts),
    discoverInstalledAgents(opts),
    readMattDeckManagedSkillNames(canonicalRoot),
    readTarSkillsManifest(canonicalRoot).catch(() => null),
    loadBundledSkillsCatalog(opts.pluginSkillsDir),
  ]);

  const profiles = resolveUniqueAgentProfiles(installedAgents, homeDir, opts);
  const symlinkProfiles = profiles.filter((p) => p.strategy === 'symlink');

  const trackedNames = new Set(bundledCatalog.names);
  for (const name of Object.keys(tarManifest?.skills || {})) {
    if (!RETIRED_SKILL_NAMES.includes(name)) trackedNames.add(name);
  }
  const allNames = [...trackedNames].sort(compareText);

  const bundledSkills = [];
  const managedSkills = [];
  let issueCount = 0;
  let readyCount = 0;

  for (const name of allNames) {
    const isBundled = Boolean(bundledCatalog.skills[name]);
    const bundled = bundledCatalog.skills[name] || null;
    const entry = tarManifest?.skills?.[name] || null;
    const canonicalSkillDir = path.join(canonicalRoot, name);

    let canonicalStatus = 'missing';
    let currentSha256 = null;
    if (reservedNames.has(name)) {
      canonicalStatus = 'reserved-blocked';
    } else if (deckManagedNames.has(name)) {
      canonicalStatus = 'deck-owned';
    } else {
      const st = await lstatOrNull(canonicalSkillDir);
      if (!st) {
        canonicalStatus = 'missing';
      } else if (st.isSymbolicLink() || !st.isDirectory()) {
        canonicalStatus = 'symlink-blocked';
      } else if (!(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) {
        canonicalStatus = 'conflict';
      } else {
        try {
          const hashed = await hashTree(canonicalSkillDir);
          currentSha256 = hashed.treeSha256;
          if (entry?.evolved === true) {
            canonicalStatus = 'evolved';
          } else if (bundled && hashed.treeSha256 === bundled.treeSha256) {
            canonicalStatus = 'synced';
          } else if (bundled && entry && hashed.treeSha256 === entry.treeSha256) {
            canonicalStatus = 'outdated';
          } else if (!bundled && entry) {
            canonicalStatus = 'synced';
          } else {
            canonicalStatus = 'conflict';
          }
        } catch {
          canonicalStatus = 'symlink-blocked';
        }
      }
    }

    const perAgent = [];
    let hasAgentIssue = false;
    for (const profile of profiles) {
      if (profile.strategy === 'reads-canonical') {
        perAgent.push({
          agentId: profile.agentId,
          groupKey: profile.groupKey,
          strategy: 'reads-canonical',
          status: canonicalStatus === 'synced' || canonicalStatus === 'evolved' ? 'reads-canonical' : canonicalStatus,
        });
        continue;
      }
      if (profile.strategy === 'manual-config') {
        perAgent.push({
          agentId: profile.agentId,
          groupKey: profile.groupKey,
          strategy: 'manual-config',
          status: 'manual-config',
          configHint: profile.configHint,
          configSnippet: profile.configSnippet,
        });
        continue;
      }

      const destDir = path.join(profile.targetDir, name);
      const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
      let agentStatus;
      if (kind === 'managed-symlink') {
        agentStatus = 'synced';
      } else if (kind === 'missing') {
        agentStatus = 'missing';
        hasAgentIssue = true;
      } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
        agentStatus = 'symlink-blocked';
        hasAgentIssue = true;
      } else {
        agentStatus = 'conflict';
        hasAgentIssue = true;
      }
      perAgent.push({
        agentId: profile.agentId,
        groupKey: profile.groupKey,
        strategy: 'symlink',
        targetDir: profile.targetDir,
        status: agentStatus,
      });
    }

    const skillHealthy = (canonicalStatus === 'synced' || canonicalStatus === 'evolved') && !hasAgentIssue;
    if (isBundled) {
      if (skillHealthy) readyCount += 1;
      else issueCount += 1;
    } else if (!skillHealthy) {
      issueCount += 1;
    }

    const item = {
      name,
      ownership: entry?.ownership || (isBundled ? 'bundled' : 'unmanaged'),
      evolved: Boolean(entry?.evolved),
      canonicalStatus,
      treeSha256: currentSha256,
      agents: perAgent,
    };
    if (isBundled) bundledSkills.push(item);
    else managedSkills.push(item);
  }

  // Inspect DSH shadows & Hermes config
  let dshShadowedPaths = [];
  let dshShadowedSkills = [];
  let hermesConfig = null;
  const agentSummaries = [];
  for (const profile of profiles) {
    const summary = {
      agentId: profile.agentId,
      groupKey: profile.groupKey,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      dirExists: (await statOrNull(profile.targetDir))?.isDirectory() === true,
    };
    if (profile.agentId === 'dsh') {
      const shadow = await detectDshShadowedPaths(homeDir, allNames, opts);
      summary.shadowedPaths = shadow.shadowedPaths;
      summary.shadowedSkills = shadow.shadowedSkills;
      dshShadowedPaths = shadow.shadowedPaths;
      dshShadowedSkills = shadow.shadowedSkills;
    }
    if (profile.strategy === 'manual-config') {
      summary.configHint = profile.configHint;
      summary.configSnippet = profile.configSnippet;
      hermesConfig = {
        targetDir: profile.targetDir,
        configHint: profile.configHint,
        configSnippet: profile.configSnippet,
      };
    }
    agentSummaries.push(summary);
  }

  // Inspect retired `/team-on` and `/team-off` remnants
  const retiredSkills = [];
  for (const legacyName of RETIRED_SKILL_NAMES) {
    const canonicalLegacyDir = path.join(canonicalRoot, legacyName);
    const st = await lstatOrNull(canonicalLegacyDir);
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        retiredSkills.push({ name: legacyName, status: 'symlink-blocked', path: canonicalLegacyDir });
        issueCount += 1;
      } else {
        try {
          const hashed = await hashTree(canonicalLegacyDir);
          const unmodified = isKnownUnmodifiedRetiredSkill(legacyName, hashed.treeSha256, tarManifest);
          retiredSkills.push({
            name: legacyName,
            status: unmodified ? 'pending-retire' : 'deprecated-modified',
            path: canonicalLegacyDir,
          });
          issueCount += 1;
        } catch {
          retiredSkills.push({ name: legacyName, status: 'deprecated-modified', path: canonicalLegacyDir });
          issueCount += 1;
        }
      }
      continue;
    }
    for (const profile of symlinkProfiles) {
      const destDir = path.join(profile.targetDir, legacyName);
      const agentSt = await lstatOrNull(destDir);
      if (!agentSt || agentSt.isSymbolicLink() || !agentSt.isDirectory()) continue;
      try {
        const hashed = await hashTree(destDir);
        const unmodified = isKnownUnmodifiedRetiredSkill(legacyName, hashed.treeSha256, tarManifest);
        retiredSkills.push({
          name: legacyName,
          status: unmodified ? 'pending-retire' : 'deprecated-modified',
          path: destDir,
          agentId: profile.agentId,
        });
        issueCount += 1;
      } catch {
        retiredSkills.push({
          name: legacyName,
          status: 'deprecated-modified',
          path: destDir,
          agentId: profile.agentId,
        });
        issueCount += 1;
      }
    }
  }

  return {
    canonicalRoot,
    installedAgents,
    reservedNames: [...reservedNames].sort(compareText),
    deckManagedNames: [...deckManagedNames].sort(compareText),
    hasManifest: tarManifest !== null,
    bundledSkills,
    managedSkills,
    retiredSkills,
    agentSummaries,
    dshShadowedPaths,
    dshShadowedSkills,
    hermesConfig,
    readyCount,
    totalBundledCount: bundledCatalog.names.length,
    issueCount,
    status: issueCount === 0 ? 'ready' : 'needs-attention',
  };
}
