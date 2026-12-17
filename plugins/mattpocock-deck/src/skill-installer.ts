import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Stats } from 'node:fs';
import type { SkillListEntry } from './deck-contract.d.ts';
import type {
  InstalledSkillLocation,
  ManagedSkillEntry,
  ManagedSkillsManifest,
  SkillInstallStatus,
  SkillLang,
  SkillProbeSource,
  SkillTargetId,
  SkillsInstallRequest,
  SkillsInstallResult,
  SkillsTargetInfo,
  SkillsTargetsData,
} from './orca-types.ts';
import { atomicWriteJson, ensureDir } from './atomic-fs.ts';

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_SKILLS_PER_REQUEST = 64;
/** Managed manifest written inside every target directory (spec §5.4). */
export const MANAGED_MANIFEST_FILE = '.matt-deck-skills.json';
export const MANAGED_MANIFEST_SCHEMA_VERSION = 1;
/** At most this many differing relative paths travel with a `conflict` row (spec §5.5). */
export const MAX_DIFF_FILES = 5;
/** Bundled skill trees per language, relative to the plugin root. */
export const SKILL_LANG_DIRS: Readonly<Record<SkillLang, string>> = { en: 'skills', zh: 'skills-zh' };

const SKILL_FILE = 'SKILL.md';
const SKILL_LANGS: readonly SkillLang[] = ['en', 'zh'];
const SKILL_TARGETS: ReadonlyArray<{ id: SkillTargetId; scope: 'global' | 'workspace'; label: string; segments: string[] }> = [
  { id: 'global-claude', scope: 'global', label: 'Claude (global)', segments: ['.claude', 'skills'] },
  { id: 'global-agents', scope: 'global', label: 'Agents (global)', segments: ['.agents', 'skills'] },
  { id: 'workspace-claude', scope: 'workspace', label: 'Claude (workspace)', segments: ['.claude', 'skills'] },
  { id: 'workspace-agents', scope: 'workspace', label: 'Agents (workspace)', segments: ['.agents', 'skills'] },
];

export class SkillInstallerError extends Error {
  code: 'invalid_params';
  retryable: false;

  constructor(message: string) {
    super(message);
    this.name = 'SkillInstallerError';
    this.code = 'invalid_params';
    this.retryable = false;
  }
}

export interface SkillLocateOptions {
  cwd?: string | null;
  realHomeDir: string;
}

export interface SkillInstallerOptions {
  realHomeDir: string;
  pluginRoot: string;
  /** Written into the managed manifest so a target records which plugin version last touched it. */
  pluginVersion?: string;
}

export interface ListSkillTargetsOptions extends SkillInstallerOptions {
  cwd?: string | null;
  skillNames?: readonly string[];
  /** Manifest setting `defaultAgent`; decides the default target when nothing is installed yet. */
  defaultAgent?: string | null;
}

export interface ListSkillStatusesOptions extends SkillInstallerOptions {
  cwd?: string | null;
  /** Evaluate every skill against this bundled language; omitted = each skill's own installed language. */
  lang?: SkillLang;
}

/** Test seam: fail right after the live directory was moved aside, to prove the restore path. */
export interface InstallFaultInjection {
  failAfterBackup?: boolean;
}

export interface InstallSkillsOptions extends SkillInstallerOptions {
  faultInjection?: InstallFaultInjection;
}

export interface SkillState {
  status: SkillInstallStatus;
  installedLang: SkillLang | null;
  installedVersion: string | null;
  diffFiles?: string[];
  diffCount?: number;
}

interface TreeLayout {
  dirs: string[];
  files: string[];
}

interface TreeHash {
  treeSha256: string;
  fileCount: number;
  files: Map<string, string>;
}

interface BundledSkill {
  fileCount: number;
  sha256: string;
  files: Map<string, string>;
}

interface BundledCatalog {
  version: string;
  names: string[];
  roots: Record<SkillLang, string>;
  skills: Record<SkillLang, Record<string, BundledSkill>>;
}

type InstallOutcome = { copied: number } | 'skipped';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isENOENT(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isValidSkillName(name: unknown): name is string {
  return typeof name === 'string' && SKILL_NAME_PATTERN.test(name);
}

export function isSkillLang(value: unknown): value is SkillLang {
  return value === 'en' || value === 'zh';
}

export function isSkillTargetId(value: unknown): value is SkillTargetId {
  return SKILL_TARGETS.some((target) => target.id === value);
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.stat(target);
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

async function lstatOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.lstat(target);
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
}

async function isFile(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isFile() === true;
}

function requireHomeDir(opts: { realHomeDir?: unknown }): string {
  if (typeof opts.realHomeDir !== 'string' || opts.realHomeDir.trim() === '') {
    throw new SkillInstallerError('realHomeDir must be a non-empty string');
  }
  return path.resolve(opts.realHomeDir);
}

function requirePluginRoot(opts: { pluginRoot?: unknown }): string {
  if (typeof opts.pluginRoot !== 'string' || opts.pluginRoot.trim() === '') {
    throw new SkillInstallerError('pluginRoot must be a non-empty string');
  }
  return path.resolve(opts.pluginRoot);
}

async function resolveExistingDir(dir: unknown): Promise<string | null> {
  if (typeof dir !== 'string' || dir.trim() === '') return null;
  const resolved = path.resolve(dir);
  return (await statOrNull(resolved))?.isDirectory() ? resolved : null;
}

function parseBoolean(value: unknown, field: string): boolean {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new SkillInstallerError(`${field} must be a boolean`);
  }
  return value === true;
}

/** Default JS string order (UTF-16 code units), identical to `compareText` in `scripts/skills-manifest.mjs`. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toAbs(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'));
}

/**
 * Lists every regular file under `root` as POSIX relative paths. Symlinks and special files are refused
 * (the same rule as the repository verify script), so a tree containing them is never hashed or copied.
 */
async function scanTree(root: string): Promise<TreeLayout> {
  const dirs: string[] = [];
  const files: string[] = [];
  const walk = async (relativeDir: string): Promise<void> => {
    const absoluteDir = relativeDir ? toAbs(root, relativeDir) : root;
    const entries = await fs.readdir(absoluteDir, { withFileTypes: true });
    for (const entry of entries) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const stat = await fs.lstat(path.join(absoluteDir, entry.name));
      if (stat.isSymbolicLink()) {
        throw new SkillInstallerError(`refusing to copy a symbolic link: ${toAbs(root, relative)}`);
      }
      if (stat.isDirectory()) {
        dirs.push(relative);
        await walk(relative);
      } else if (stat.isFile()) {
        files.push(relative);
      } else {
        throw new SkillInstallerError(`refusing to copy a special file: ${toAbs(root, relative)}`);
      }
    }
  };
  await walk('');
  return { dirs, files: files.sort(compareText) };
}

/**
 * Repository tree hash (header of `packages/mattpocock-deck/scripts/skills-manifest.mjs`): files sorted by
 * default string comparison, then `sha256(relPath + "\0" + bytes + "\0" + ...)` over regular files only.
 */
export async function hashTree(root: string): Promise<TreeHash> {
  const layout = await scanTree(root);
  const hash = crypto.createHash('sha256');
  const files = new Map<string, string>();
  for (const rel of layout.files) {
    const bytes = await fs.readFile(toAbs(root, rel));
    hash.update(rel, 'utf8');
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
    files.set(rel, crypto.createHash('sha256').update(bytes).digest('hex'));
  }
  return { treeSha256: hash.digest('hex'), fileCount: layout.files.length, files };
}

export async function listBundledSkillNames(pluginRoot: string, lang: SkillLang = 'en'): Promise<string[]> {
  const skillsRoot = path.join(pluginRoot, SKILL_LANG_DIRS[lang]);
  const entries = await fs.readdir(skillsRoot, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue;
    if (await isFile(path.join(skillsRoot, entry.name, SKILL_FILE))) {
      names.push(entry.name);
    }
  }
  return names.sort(compareText);
}

async function readBundledVersion(enRoot: string): Promise<string> {
  try {
    return (await fs.readFile(path.join(enRoot, 'VERSION'), 'utf8')).replace(/[\r\n]+$/, '');
  } catch {
    return '';
  }
}

const catalogCache = new Map<string, Promise<BundledCatalog>>();

/** Hashes both bundled trees once per process. Per-skill digests equal `skills-source.json`. */
export function loadBundledCatalog(pluginRoot: string): Promise<BundledCatalog> {
  let pending = catalogCache.get(pluginRoot);
  if (!pending) {
    pending = buildBundledCatalog(pluginRoot);
    catalogCache.set(pluginRoot, pending);
    pending.catch(() => catalogCache.delete(pluginRoot));
  }
  return pending;
}

async function buildBundledCatalog(pluginRoot: string): Promise<BundledCatalog> {
  const roots = { en: path.join(pluginRoot, SKILL_LANG_DIRS.en), zh: path.join(pluginRoot, SKILL_LANG_DIRS.zh) };
  const version = await readBundledVersion(roots.en);
  const names = new Set<string>();
  const skills = { en: {}, zh: {} } as Record<SkillLang, Record<string, BundledSkill>>;
  for (const lang of SKILL_LANGS) {
    const entries = await fs.readdir(roots[lang], { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue;
      const dir = path.join(roots[lang], entry.name);
      if (!(await isFile(path.join(dir, SKILL_FILE)))) continue;
      const hashed = await hashTree(dir);
      skills[lang][entry.name] = { fileCount: hashed.fileCount, sha256: hashed.treeSha256, files: hashed.files };
      names.add(entry.name);
    }
  }
  return { version, names: [...names].sort(compareText), roots, skills };
}

export function parseManagedManifest(raw: unknown): ManagedSkillsManifest | null {
  const record = asRecord(raw);
  if (record.schemaVersion !== MANAGED_MANIFEST_SCHEMA_VERSION) return null;
  if (typeof record.pluginVersion !== 'string' || typeof record.skillsVersion !== 'string') return null;
  if (typeof record.updatedAt !== 'string' || !isSkillLang(record.lang)) return null;
  const skills: Record<string, ManagedSkillEntry> = {};
  for (const [name, value] of Object.entries(asRecord(record.skills))) {
    const entry = asRecord(value);
    if (isValidSkillName(name) && typeof entry.treeSha256 === 'string' && Number.isInteger(entry.fileCount)) {
      skills[name] = { treeSha256: entry.treeSha256, fileCount: entry.fileCount as number };
    }
  }
  return {
    schemaVersion: MANAGED_MANIFEST_SCHEMA_VERSION,
    pluginVersion: record.pluginVersion,
    skillsVersion: record.skillsVersion,
    lang: record.lang,
    updatedAt: record.updatedAt,
    skills,
  };
}

export async function readManagedManifest(targetDir: string): Promise<ManagedSkillsManifest | null> {
  let text: string;
  try {
    text = await fs.readFile(path.join(targetDir, MANAGED_MANIFEST_FILE), 'utf8');
  } catch (err) {
    if (isENOENT(err)) return null;
    throw err;
  }
  try {
    return parseManagedManifest(JSON.parse(text));
  } catch {
    return null;
  }
}

async function writeManagedManifest(
  targetDir: string,
  previous: ManagedSkillsManifest | null,
  written: ReadonlyArray<{ name: string; entry: ManagedSkillEntry }>,
  meta: { lang: SkillLang; pluginVersion: string; skillsVersion: string },
): Promise<void> {
  const skills: Record<string, ManagedSkillEntry> = {};
  const replaced = new Set(written.map((item) => item.name));
  for (const [name, entry] of Object.entries(previous?.skills ?? {})) {
    if (replaced.has(name)) continue;
    if (await lstatOrNull(path.join(targetDir, name))) skills[name] = entry;
  }
  for (const item of written) skills[item.name] = item.entry;
  const manifest: ManagedSkillsManifest = {
    schemaVersion: MANAGED_MANIFEST_SCHEMA_VERSION,
    pluginVersion: meta.pluginVersion,
    skillsVersion: meta.skillsVersion,
    lang: meta.lang,
    updatedAt: new Date().toISOString(),
    skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => compareText(a, b))),
  };
  await atomicWriteJson(path.join(targetDir, MANAGED_MANIFEST_FILE), manifest, { spaces: 2 });
}

export async function locateInstalledSkill(name: string, opts: SkillLocateOptions): Promise<InstalledSkillLocation | null> {
  if (!isValidSkillName(name)) {
    throw new SkillInstallerError(`invalid skill name: ${JSON.stringify(name)}`);
  }
  const home = requireHomeDir(opts);
  const cwd = await resolveExistingDir(opts.cwd);

  for (const candidate of probeCandidates(cwd, home)) {
    const file = path.join(candidate.root, name, SKILL_FILE);
    if (await isFile(file)) {
      return { name, path: file, dir: path.dirname(file), source: candidate.source };
    }
  }
  return null;
}

// The five probe levels of spec §5.7, in priority order. `<cwd>/.agent/skills` is read-only compat: it is never a write target.
function probeCandidates(cwd: string | null, home: string): Array<{ root: string; source: SkillProbeSource }> {
  const candidates: Array<{ root: string; source: SkillProbeSource }> = [];
  if (cwd) {
    candidates.push(
      { root: path.join(cwd, '.claude', 'skills'), source: 'workspace-claude' },
      { root: path.join(cwd, '.agents', 'skills'), source: 'workspace-agents' },
      { root: path.join(cwd, '.agent', 'skills'), source: 'workspace-agent' },
    );
  }
  candidates.push(
    { root: path.join(home, '.claude', 'skills'), source: 'global-claude' },
    { root: path.join(home, '.agents', 'skills'), source: 'global-agents' },
  );
  return candidates;
}

/**
 * A `<level>/<name>` entry that exists without a `SKILL.md` (a leftover directory, or a symlink / file).
 * It is not an installed skill, but it still blocks a plain copy into that level, so the list reports it as
 * a conflict or symlink-blocked instead of "missing".
 */
async function locateForeignSkillDir(name: string, cwd: string | null, home: string): Promise<{ dir: string; source: SkillProbeSource } | null> {
  for (const candidate of probeCandidates(cwd, home)) {
    const dir = path.join(candidate.root, name);
    const entry = await lstatOrNull(dir);
    if (entry) return { dir, source: candidate.source };
  }
  return null;
}

/**
 * Default target (spec §5.7): ① an existing managed manifest, global before the current workspace →
 * ② the most installed skills, ties in target order → ③ `defaultAgent` (`claude` → `global-claude`).
 */
export function pickDefaultTargetId(targets: readonly SkillsTargetInfo[], defaultAgent?: string | null): SkillTargetId {
  const rank = (id: SkillTargetId): number => SKILL_TARGETS.findIndex((target) => target.id === id);
  const ordered = [...targets].sort((a, b) => rank(a.id) - rank(b.id));
  const managed = ordered.find((target) => target.hasManifest);
  if (managed) return managed.id;
  let best = ordered[0];
  for (const target of ordered) {
    if (target.installedCount > best.installedCount) best = target;
  }
  if (best && best.installedCount > 0) return best.id;
  // the plugin's own default for `defaultAgent` is `claude`
  return defaultAgent === undefined || defaultAgent === null || defaultAgent === 'claude' ? 'global-claude' : 'global-agents';
}

export async function listSkillTargets(opts: ListSkillTargetsOptions): Promise<SkillsTargetsData> {
  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  const cwd = await resolveExistingDir(opts.cwd);
  const skillNames = (opts.skillNames ?? (await listBundledSkillNames(pluginRoot))).filter(isValidSkillName);

  const targets: SkillsTargetInfo[] = [];
  for (const target of SKILL_TARGETS) {
    const base = target.scope === 'global' ? home : cwd;
    if (!base) {
      targets.push({ id: target.id, scope: target.scope, label: target.label, path: '', exists: false, installedCount: 0, hasManifest: false });
      continue;
    }
    const dir = path.join(base, ...target.segments);
    const exists = (await statOrNull(dir))?.isDirectory() === true;
    let installedCount = 0;
    if (exists) {
      for (const name of skillNames) {
        if (await isFile(path.join(dir, name, SKILL_FILE))) {
          installedCount += 1;
        }
      }
    }
    const hasManifest = await isFile(path.join(dir, MANAGED_MANIFEST_FILE));
    targets.push({ id: target.id, scope: target.scope, label: target.label, path: dir, exists, installedCount, hasManifest });
  }
  return { cwd, targets, defaultTargetId: pickDefaultTargetId(targets, opts.defaultAgent) };
}

function blockedState(): SkillState {
  return { status: 'symlink-blocked', installedLang: null, installedVersion: null };
}

async function diffTrees(bundled: BundledSkill, current: TreeHash): Promise<{ diffFiles: string[]; diffCount: number }> {
  const names = new Set([...bundled.files.keys(), ...current.files.keys()]);
  const diffs = [...names].filter((rel) => bundled.files.get(rel) !== current.files.get(rel)).sort(compareText);
  return { diffFiles: diffs.slice(0, MAX_DIFF_FILES), diffCount: diffs.length };
}

/**
 * Five-state decision for one skill directory (spec §5.5). `requestedLang` is the language the user
 * selected in the installer; when omitted a skill is judged against its own installed language, so
 * switching the panel UI locale can never mark it `outdated`.
 */
export async function evaluateSkillState(
  name: string,
  skillsDir: string,
  manifest: ManagedSkillsManifest | null,
  catalog: BundledCatalog,
  requestedLang?: SkillLang,
): Promise<SkillState> {
  const destDir = path.join(skillsDir, name);
  const dest = await lstatOrNull(destDir);
  if (!dest) return { status: 'missing', installedLang: null, installedVersion: null };
  if (!dest.isDirectory()) return blockedState();
  if (!(await isFile(path.join(destDir, SKILL_FILE)))) {
    return { status: 'conflict', installedLang: null, installedVersion: null, diffFiles: [SKILL_FILE], diffCount: 1 };
  }
  let current: TreeHash;
  try {
    current = await hashTree(destDir);
  } catch (err) {
    if (err instanceof SkillInstallerError) return blockedState();
    throw err;
  }
  const entry = manifest?.skills[name];
  const en = catalog.skills.en[name]?.sha256;
  const zh = catalog.skills.zh[name]?.sha256;
  let own: SkillLang | null = null;
  let installedVersion: string | null = null;
  if (en !== undefined && current.treeSha256 === en) {
    own = 'en';
    installedVersion = catalog.version;
  } else if (zh !== undefined && current.treeSha256 === zh) {
    own = 'zh';
    installedVersion = catalog.version;
  } else if (entry && manifest) {
    own = manifest.lang;
    installedVersion = manifest.skillsVersion;
  }
  const lang = requestedLang ?? own ?? 'en';
  const selected = catalog.skills[lang][name];
  const base: SkillState = { status: 'ready', installedLang: own, installedVersion };
  if (selected && current.treeSha256 === selected.sha256) return base;
  if (entry && manifest && current.treeSha256 === entry.treeSha256) return { ...base, status: 'outdated' };
  const bundled = selected ?? catalog.skills.en[name] ?? catalog.skills.zh[name];
  const diff = bundled ? await diffTrees(bundled, current) : { diffFiles: [], diffCount: 0 };
  return { ...base, status: 'conflict', ...diff };
}

/** Status of every bundled skill for the first probe level that has it (spec §5.8 list extension). */
export async function listSkillStatuses(opts: ListSkillStatusesOptions): Promise<{ lang: SkillLang; skills: SkillListEntry[] }> {
  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  if (opts.lang !== undefined && !isSkillLang(opts.lang)) {
    throw new SkillInstallerError('lang must be "en" or "zh"');
  }
  const cwd = await resolveExistingDir(opts.cwd);
  const catalog = await loadBundledCatalog(pluginRoot);
  const manifests = new Map<string, Promise<ManagedSkillsManifest | null>>();
  const manifestFor = (skillsDir: string): Promise<ManagedSkillsManifest | null> => {
    let pending = manifests.get(skillsDir);
    if (!pending) {
      pending = readManagedManifest(skillsDir).catch(() => null);
      manifests.set(skillsDir, pending);
    }
    return pending;
  };

  const skills: SkillListEntry[] = [];
  for (const name of catalog.names) {
    const located = await locateInstalledSkill(name, { cwd, realHomeDir: home }).catch(() => null);
    if (!located) {
      const foreign = await locateForeignSkillDir(name, cwd, home);
      if (!foreign) {
        skills.push({ name, installed: false, source: null, path: null, status: 'missing', installedLang: null, installedVersion: null, bundledVersion: catalog.version });
        continue;
      }
      const state = await evaluateSkillState(name, path.dirname(foreign.dir), await manifestFor(path.dirname(foreign.dir)), catalog, opts.lang);
      skills.push({ name, installed: false, source: foreign.source, path: null, ...state, bundledVersion: catalog.version });
      continue;
    }
    const skillsDir = path.dirname(located.dir);
    const state = await evaluateSkillState(name, skillsDir, await manifestFor(skillsDir), catalog, opts.lang);
    skills.push({ name, installed: true, source: located.source, path: located.path, ...state, bundledVersion: catalog.version });
  }
  const lang = opts.lang ?? skills.find((skill) => skill.installedLang !== null)?.installedLang ?? 'en';
  return { lang, skills };
}

function parseSkillNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SKILLS_PER_REQUEST) {
    throw new SkillInstallerError(`skills must be an array of 1..${MAX_SKILLS_PER_REQUEST} skill names`);
  }
  const names: string[] = [];
  for (const item of value) {
    if (!isValidSkillName(item)) {
      throw new SkillInstallerError(`invalid skill name: ${JSON.stringify(item)}`);
    }
    if (!names.includes(item)) {
      names.push(item);
    }
  }
  return names;
}

function parseTargetId(value: unknown): SkillTargetId {
  if (!isSkillTargetId(value)) {
    throw new SkillInstallerError(`unknown skill target: ${JSON.stringify(value)}`);
  }
  return value;
}

function assertInside(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new SkillInstallerError(`path escapes its root: ${target}`);
  }
}

async function assertNoSymlinkComponents(root: string, target: string): Promise<void> {
  let current = root;
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if ((await lstatOrNull(current))?.isSymbolicLink()) {
      throw new SkillInstallerError(`refusing to write through a symbolic link: ${current}`);
    }
  }
}

async function copySkillTree(sourceDir: string, sourceMode: number, stagingDir: string): Promise<number> {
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

/**
 * Copies `sourceDir` to `<targetDir>/<name>`. A replace is atomic: the live directory is renamed to a
 * backup, the staged copy is renamed in, and any failure restores the backup.
 */
async function installOneSkill(
  name: string,
  sourceDir: string,
  targetDir: string,
  overwrite: boolean,
  faultInjection?: InstallFaultInjection,
): Promise<InstallOutcome> {
  const destDir = path.join(targetDir, name);
  assertInside(targetDir, destDir);

  const sourceStat = await lstatOrNull(sourceDir);
  if (!sourceStat?.isDirectory()) {
    throw new SkillInstallerError(`skill is not bundled as a real directory: ${sourceDir}`);
  }

  const existing = await lstatOrNull(destDir);
  if (existing) {
    if (!overwrite) return 'skipped';
    if (!existing.isDirectory()) {
      throw new SkillInstallerError(`refusing to overwrite a symbolic link or non-directory: ${destDir}`);
    }
    await scanTree(destDir);
  }

  const stagingDir = await fs.mkdtemp(path.join(targetDir, `.${name}.tmp-`));
  try {
    const copied = await copySkillTree(sourceDir, sourceStat.mode, stagingDir);
    const present = (await lstatOrNull(destDir)) !== null;
    if (!present) {
      await fs.rename(stagingDir, destDir);
      return { copied };
    }
    if (!overwrite) return 'skipped';

    const backupDir = path.join(targetDir, `.${name}.bak-${crypto.randomBytes(4).toString('hex')}`);
    await fs.rename(destDir, backupDir);
    try {
      if (faultInjection?.failAfterBackup) {
        throw new SkillInstallerError('injected failure after the backup swap');
      }
      await fs.rename(stagingDir, destDir);
    } catch (err) {
      await fs.rename(backupDir, destDir).catch(() => {});
      throw err;
    }
    await fs.rm(backupDir, { recursive: true, force: true });
    return { copied };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Installs or updates skills into one target directory. `missing` skills are copied, `outdated` skills
 * are replaced silently (unless `updateOutdated: false`), `conflict` skills are kept unless the request
 * says `overwrite: true`, and `symlink-blocked` skills are always refused. A managed manifest is
 * rewritten atomically after the first successful write.
 */
export async function installSkills(req: SkillsInstallRequest, opts: InstallSkillsOptions): Promise<SkillsInstallResult> {
  const record = asRecord(req);
  const names = parseSkillNames(record.skills);
  const targetId = parseTargetId(record.targetId);
  const overwrite = parseBoolean(record.overwrite, 'overwrite');
  const updateOutdated = record.updateOutdated === undefined ? true : parseBoolean(record.updateOutdated, 'updateOutdated');
  if (record.lang !== undefined && !isSkillLang(record.lang)) {
    throw new SkillInstallerError('lang must be "en" or "zh"');
  }

  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  const target = SKILL_TARGETS.find((item) => item.id === targetId) as (typeof SKILL_TARGETS)[number];
  const cwd = await resolveExistingDir(record.cwd);
  if (target.scope === 'workspace' && !cwd) {
    throw new SkillInstallerError('cwd must be an existing directory for a workspace skill target');
  }

  const base = target.scope === 'global' ? home : (cwd as string);
  const targetDir = path.join(base, ...target.segments);
  const result: SkillsInstallResult = {
    ok: true,
    targetId,
    targetDir,
    lang: isSkillLang(record.lang) ? record.lang : 'en',
    copiedSkills: [],
    updatedSkills: [],
    overwrittenSkills: [],
    skippedSkills: [],
    conflictSkills: [],
    symlinkBlockedSkills: [],
    copiedFiles: 0,
    failed: [],
  };

  let targetError: string | null = null;
  try {
    await assertNoSymlinkComponents(base, targetDir);
    await ensureDir(targetDir);
  } catch (err) {
    targetError = describeError(err);
  }

  const manifest = targetError ? null : await readManagedManifest(targetDir).catch(() => null);
  let catalog: BundledCatalog | null = null;
  let catalogError = targetError;
  if (!catalogError) {
    try {
      catalog = await loadBundledCatalog(pluginRoot);
    } catch (err) {
      catalogError = describeError(err);
    }
  }

  let lang: SkillLang = isSkillLang(record.lang) ? record.lang : (manifest?.lang ?? 'en');
  const written: Array<{ name: string; entry: ManagedSkillEntry }> = [];
  for (const name of names) {
    if (!catalog || catalogError) {
      result.failed.push({ skill: name, reason: catalogError ?? 'bundled skills are unavailable' });
      continue;
    }
    try {
      const state = await evaluateSkillState(name, targetDir, manifest, catalog, isSkillLang(record.lang) ? record.lang : undefined);
      if (state.status === 'symlink-blocked') {
        result.symlinkBlockedSkills.push(name);
        continue;
      }
      if (state.status === 'ready') {
        result.skippedSkills.push(name);
        continue;
      }
      if (state.status === 'conflict' && !overwrite) {
        result.conflictSkills.push(name);
        continue;
      }
      if (state.status === 'outdated' && !updateOutdated) {
        result.skippedSkills.push(name);
        continue;
      }
      const effectiveLang: SkillLang = isSkillLang(record.lang) ? record.lang : (state.installedLang ?? lang);
      const sourceDir = path.join(catalog.roots[effectiveLang], name);
      const bundled = catalog.skills[effectiveLang][name];
      if (!bundled) {
        throw new SkillInstallerError(`skill is not bundled as a real directory: ${sourceDir}`);
      }
      const outcome = await installOneSkill(name, sourceDir, targetDir, state.status !== 'missing', opts.faultInjection);
      if (outcome === 'skipped') {
        result.skippedSkills.push(name);
        continue;
      }
      if (written.length === 0) lang = effectiveLang;
      written.push({ name, entry: { treeSha256: bundled.sha256, fileCount: bundled.fileCount } });
      result.copiedFiles += outcome.copied;
      if (state.status === 'missing') result.copiedSkills.push(name);
      else if (state.status === 'outdated') result.updatedSkills.push(name);
      else result.overwrittenSkills.push(name);
    } catch (err) {
      result.failed.push({ skill: name, reason: describeError(err) });
    }
  }

  result.lang = lang;
  if (written.length > 0 && catalog) {
    try {
      await writeManagedManifest(targetDir, manifest, written, {
        lang,
        pluginVersion: opts.pluginVersion ?? 'unknown',
        skillsVersion: catalog.version,
      });
    } catch (err) {
      result.failed.push({ skill: MANAGED_MANIFEST_FILE, reason: describeError(err) });
    }
  }
  result.ok = result.failed.length === 0;
  return result;
}
