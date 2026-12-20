import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Stats } from 'node:fs';
import type { SkillListEntry } from './deck-contract.d.ts';
import type {
  AgentEffectiveSource,
  AgentSkillReadinessData,
  AgentSyncReportItem,
  AgentSyncStrategy,
  AgentSyncSummary,
  AutoSkillProjectionSummary,
  HermesConfigState,
  InstalledSkillLocation,
  ManagedSkillEntry,
  ManagedSkillProjectionEntry,
  ManagedSkillsManifest,
  SkillInstallStatus,
  SkillLang,
  SkillProbeSource,
  SkillProjectionMode,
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
/** Plugin-owned migration backup root under `<realHome>/.agents/` (AS-04; never touches Orca's `.orca-skill-*`). */
export const MATT_DECK_BACKUPS_DIR = '.matt-deck-backups';
/** At most this many differing relative paths travel with a `conflict` row (spec §5.5). */
export const MAX_DIFF_FILES = 5;
/** Bundled skill trees per language, relative to the plugin root. */
export const SKILL_LANG_DIRS: Readonly<Record<SkillLang, string>> = { en: 'skills', zh: 'skills-zh' };

/** Orca built-in reserved skill names that this plugin must never write or overwrite (AS-05). */
export const ORCA_RESERVED_SKILL_NAMES: ReadonlySet<string> = new Set([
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
]);

export const HERMES_CONFIG_HINT = '~/.hermes/config.yaml';
export const HERMES_CONFIG_SNIPPET = 'skills:\n  external_dirs:\n    - ~/.agents/skills';
export const SKILL_LANG_PREF_KEY = 'matt-deck:skill-lang';
export const AUTO_PROJECTION_TIMEOUT_MS = 2_000;

const SKILL_FILE = 'SKILL.md';
const SKILL_LANGS: readonly SkillLang[] = ['en', 'zh'];

interface SkillTargetDescriptor {
  id: SkillTargetId;
  scope: 'global' | 'workspace';
  label: string;
  segments: string[];
}

const PUBLIC_SKILL_TARGETS: ReadonlyArray<SkillTargetDescriptor> = [
  { id: 'global-shared', scope: 'global', label: 'Shared root + sync installed agents', segments: ['.agents', 'skills'] },
  { id: 'workspace-agents', scope: 'workspace', label: 'Agents (workspace)', segments: ['.agents', 'skills'] },
  { id: 'workspace-claude', scope: 'workspace', label: 'Claude (workspace)', segments: ['.claude', 'skills'] },
];

const ALL_SKILL_TARGETS: ReadonlyArray<SkillTargetDescriptor> = [
  { id: 'global-shared', scope: 'global', label: 'Shared root + sync installed agents', segments: ['.agents', 'skills'] },
  { id: 'global-claude', scope: 'global', label: 'Claude (global)', segments: ['.claude', 'skills'] },
  { id: 'global-agents', scope: 'global', label: 'Agents (global)', segments: ['.agents', 'skills'] },
  { id: 'workspace-agents', scope: 'workspace', label: 'Agents (workspace)', segments: ['.agents', 'skills'] },
  { id: 'workspace-claude', scope: 'workspace', label: 'Claude (workspace)', segments: ['.claude', 'skills'] },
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

export interface AgentSyncProfile {
  /** Normalized agent ID as requested (e.g. `claude`, `claude-agent-teams`, `antigravity`, `dsh`, `hermes`). */
  agentId: string;
  /** Deduplication group key (`claude` & `claude-agent-teams` share `'claude'`). */
  groupKey: string;
  strategy: AgentSyncStrategy;
  /** Global directory scanned by this agent (for `reads-canonical`, equals canonical `~/.agents/skills`). */
  targetDir: string;
  /** Workspace-local directory scanned by this agent. */
  workspaceSegments: readonly string[];
  globalProbeSource: SkillProbeSource;
  configHint?: string;
  configSnippet?: string;
}

export interface SkillLocateOptions {
  cwd?: string | null;
  realHomeDir: string;
  env?: NodeJS.ProcessEnv;
}

export interface SkillInstallerOptions {
  realHomeDir: string;
  pluginRoot: string;
  /** Written into the managed manifest so a target records which plugin version last touched it. */
  pluginVersion?: string;
  /** Optional process env override for `CLAUDE_CONFIG_DIR` / `HERMES_HOME`. */
  env?: NodeJS.ProcessEnv;
}

export interface ListSkillTargetsOptions extends SkillInstallerOptions {
  cwd?: string | null;
  skillNames?: readonly string[];
  /** Manifest setting `defaultAgent`; used as fallback when listing legacy target sets. */
  defaultAgent?: string | null;
  /** Installed agent IDs discovered via `orca agent installed --json`. */
  installedAgents?: readonly string[];
  /** Optional explicit/pref evaluation language from `resolveEffectiveSkillLang`. */
  lang?: SkillLang;
}

export interface ListSkillStatusesOptions extends SkillInstallerOptions {
  cwd?: string | null;
  /** Evaluate every skill against this bundled language; omitted = each skill's own installed language. */
  lang?: SkillLang;
  /** Optional target scope to evaluate independently (`global-shared` | `workspace-*` | legacy global ids). */
  targetId?: SkillTargetId;
  /** Optional agent ID whose readable skill locations should be evaluated (Onboarding Stage 1 / checks). */
  agent?: string;
  /** Installed agent IDs discovered via `orca agent installed --json` (used when `targetId === 'global-shared'`). */
  installedAgents?: readonly string[];
}

/** Test seams for deterministic rollback and fallback verification. */
export interface InstallFaultInjection {
  failAfterBackup?: boolean;
  failAfterMigrationBackup?: boolean;
  failMigrationWithExdev?: boolean;
  forceCopyFallback?: boolean;
}

export interface InstallSkillsOptions extends SkillInstallerOptions {
  /** Installed agent IDs discovered via `orca agent installed --json` (used when `targetId === 'global-shared'`). */
  installedAgents?: readonly string[];
  faultInjection?: InstallFaultInjection;
}

export interface InspectAgentSkillReadinessOptions extends SkillInstallerOptions {
  agent: string;
  cwd?: string | null;
  defaultAgent?: string;
  workspaceOverrideAgent?: string | null;
  effectiveAgent?: string;
  effectiveSource?: AgentEffectiveSource;
  /** Optional explicit/pref evaluation language from `resolveEffectiveSkillLang`. */
  lang?: SkillLang;
}

export interface EffectiveSkillLangResolution {
  /** 生效技能语言：explicitLang > ui-prefs['matt-deck:skill-lang'] > manifest.lang > 'en'。 */
  readonly effectiveLang: SkillLang;
  /** 仅当 explicitLang 或 ui-prefs 显式指定时非空，防止未指定偏好的存量用户被误判为 outdated。 */
  readonly evaluationLang: SkillLang | undefined;
  readonly source: 'explicit' | 'pref' | 'manifest' | 'default';
}

export interface HermesExternalDirsInspection {
  readonly state: HermesConfigState;
  readonly configPath: string;
  readonly hermesSkillsDir: string;
  readonly matchedDir?: string;
}

export interface EnsureAgentSkillProjectionOptions extends SkillInstallerOptions {
  readonly agent: string;
  readonly cwd?: string | null;
  readonly isRemoteWorkspace?: boolean;
  readonly timeoutMs?: number;
  readonly faultInjection?: InstallFaultInjection;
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
type EntryKind = 'missing' | 'real-dir' | 'managed-symlink' | 'unmanaged-symlink' | 'non-dir';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isENOENT(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function isSymlinkUnsupportedError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP' || code === 'EINVAL' || code === 'EROFS';
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizePathForCompare(target: string): string {
  const normalized = path.normalize(target);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isInsideOrEqual(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export function canonicalSkillRootFor(realHomeDir: string): string {
  return path.join(path.resolve(realHomeDir), '.agents', 'skills');
}

export function isValidSkillName(name: unknown): name is string {
  return typeof name === 'string' && SKILL_NAME_PATTERN.test(name);
}

export function isOrcaReservedSkillName(name: string): boolean {
  return ORCA_RESERVED_SKILL_NAMES.has(name);
}

export function isSkillLang(value: unknown): value is SkillLang {
  return value === 'en' || value === 'zh';
}

export function isSkillTargetId(value: unknown): value is SkillTargetId {
  return ALL_SKILL_TARGETS.some((target) => target.id === value);
}

/**
 * 唯一技能语言真源（FS-18）：
 *   优先级：`explicitLang > ui-prefs.json['matt-deck:skill-lang'] > .matt-deck-skills.json.lang > 'en'`。
 *   与 UI 界面语言完全解耦；`evaluationLang` 仅在显式入参或偏好存在时非空，避免老用户被误判为 `outdated`。
 */
export function resolveEffectiveSkillLang(opts: {
  explicitLang?: unknown;
  prefs?: Readonly<Record<string, string>> | null;
  manifestLang?: unknown;
}): EffectiveSkillLangResolution {
  if (isSkillLang(opts.explicitLang)) {
    return { effectiveLang: opts.explicitLang, evaluationLang: opts.explicitLang, source: 'explicit' };
  }
  const prefVal = opts.prefs ? opts.prefs[SKILL_LANG_PREF_KEY] : undefined;
  if (isSkillLang(prefVal)) {
    return { effectiveLang: prefVal, evaluationLang: prefVal, source: 'pref' };
  }
  if (isSkillLang(opts.manifestLang)) {
    return { effectiveLang: opts.manifestLang, evaluationLang: undefined, source: 'manifest' };
  }
  return { effectiveLang: 'en', evaluationLang: undefined, source: 'default' };
}

function stripYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1').trim();
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'").trim();
    }
  }
  return trimmed;
}

function parseYamlFlowList(raw: string): string[] {
  const inner = raw.trim();
  if (!inner.startsWith('[') || !inner.endsWith(']')) return [];
  const body = inner.slice(1, -1);
  const items: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
    } else if (ch === '"' && !inSingle && body[i - 1] !== '\\') {
      inDouble = !inDouble;
      cur += ch;
    } else if (ch === ',' && !inSingle && !inDouble) {
      const val = unquoteYamlScalar(cur);
      if (val) items.push(val);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const last = unquoteYamlScalar(cur);
  if (last) items.push(last);
  return items;
}

function extractHermesExternalDirsFromYaml(yamlText: string): string[] {
  const lines = yamlText.split(/\r?\n/);
  const dirs: string[] = [];
  let skillsIndent: number | null = null;
  let externalDirsIndent: number | null = null;

  for (const rawLine of lines) {
    const stripped = stripYamlComment(rawLine);
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    const trimmed = stripped.trim();

    if (externalDirsIndent !== null) {
      if (indent > externalDirsIndent && trimmed.startsWith('-')) {
        const val = unquoteYamlScalar(trimmed.slice(1));
        if (val) dirs.push(val);
        continue;
      }
      if (indent === externalDirsIndent && trimmed.startsWith('-')) {
        const val = unquoteYamlScalar(trimmed.slice(1));
        if (val) dirs.push(val);
        continue;
      }
      externalDirsIndent = null;
    }

    if (skillsIndent !== null && indent <= skillsIndent) {
      skillsIndent = null;
    }

    if (skillsIndent === null) {
      const skillsMatch = /^skills\s*:\s*(.*)$/.exec(trimmed);
      if (skillsMatch) {
        const rest = skillsMatch[1]!.trim();
        if (rest.startsWith('{') && rest.endsWith('}')) {
          const inlineMatch = /external_dirs\s*:\s*(\[[^\]]*\])/.exec(rest);
          if (inlineMatch?.[1]) {
            dirs.push(...parseYamlFlowList(inlineMatch[1]));
          }
        } else if (!rest) {
          skillsIndent = indent;
        }
      }
      continue;
    }

    const extMatch = /^external_dirs\s*:\s*(.*)$/.exec(trimmed);
    if (extMatch) {
      const rest = extMatch[1]!.trim();
      if (rest.startsWith('[')) {
        dirs.push(...parseYamlFlowList(rest));
      } else if (!rest) {
        externalDirsIndent = indent;
      } else {
        const single = unquoteYamlScalar(rest);
        if (single) dirs.push(single);
      }
    }
  }

  return dirs;
}

function expandHomeDirExpression(raw: string, realHomeDir: string): string {
  const home = path.resolve(realHomeDir);
  const trimmed = raw.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(home, trimmed.slice(2));
  }
  if (trimmed === '$HOME' || trimmed === '${HOME}') return home;
  if (trimmed.startsWith('$HOME/') || trimmed.startsWith('$HOME\\')) {
    return path.resolve(home, trimmed.slice('$HOME/'.length));
  }
  if (trimmed.startsWith('${HOME}/') || trimmed.startsWith('${HOME}\\')) {
    return path.resolve(home, trimmed.slice('${HOME}/'.length));
  }
  return path.resolve(trimmed);
}

/**
 * 纯只读解析 `$HERMES_HOME/config.yaml`（默认 `~/.hermes/config.yaml`）中 `skills.external_dirs` 是否指向技能真源 `~/.agents/skills`（FS-18）。
 * 绝不写入任何文件；支持多行列表与流式数组、`~` / `$HOME` / `${HOME}` 展开、忽略 `#` 注释。
 */
export async function inspectHermesExternalDirsConfig(
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HermesExternalDirsInspection> {
  const home = path.resolve(realHomeDir);
  const customHermesHome = typeof env.HERMES_HOME === 'string' ? env.HERMES_HOME.trim() : '';
  const hermesHome = customHermesHome ? path.resolve(customHermesHome) : path.join(home, '.hermes');
  const configPath = path.join(hermesHome, 'config.yaml');
  const hermesSkillsDir = path.join(hermesHome, 'skills');
  const canonicalRoot = canonicalSkillRootFor(home);
  const canonicalNorm = normalizePathForCompare(canonicalRoot);
  const canonicalReal = await realpathOrNull(canonicalRoot);
  const canonicalRealNorm = canonicalReal ? normalizePathForCompare(canonicalReal) : null;

  let text: string;
  try {
    text = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if (isENOENT(err)) {
      return { state: 'not-configured', configPath, hermesSkillsDir };
    }
    return { state: 'unreadable', configPath, hermesSkillsDir };
  }

  const dirs = extractHermesExternalDirsFromYaml(text);
  for (const entry of dirs) {
    const resolved = expandHomeDirExpression(entry, home);
    if (normalizePathForCompare(resolved) === canonicalNorm) {
      return { state: 'configured', configPath, hermesSkillsDir, matchedDir: resolved };
    }
    if (canonicalRealNorm) {
      const resolvedReal = await realpathOrNull(resolved);
      if (resolvedReal && normalizePathForCompare(resolvedReal) === canonicalRealNorm) {
        return { state: 'configured', configPath, hermesSkillsDir, matchedDir: resolved };
      }
    }
  }
  return { state: 'not-configured', configPath, hermesSkillsDir };
}

/**
 * Onboarding Stage 1 / Skills / Checks 三处统一的 Agent 技能就绪态判定函数（FS-18）。
 */
export function classifyAgentSkillReadinessStatus(input: {
  readonly strategy: AgentSyncStrategy;
  readonly dirExists: boolean;
  readonly totalCount: number;
  readonly readyCount: number;
  readonly missingCount: number;
  readonly outdatedCount: number;
  readonly conflictCount: number;
  readonly symlinkBlockedCount: number;
  readonly shadowedCount: number;
  readonly hermesConfigState?: HermesConfigState;
  readonly hermesLocalReadyCount?: number;
}): AgentSkillReadinessData['status'] {
  if (input.strategy === 'manual-config') {
    if (input.hermesConfigState === 'configured') {
      return input.totalCount > 0
        && input.readyCount >= input.totalCount
        && input.missingCount === 0
        && input.outdatedCount === 0
        && input.conflictCount === 0
        && input.symlinkBlockedCount === 0
        ? 'ready'
        : 'needs-sync';
    }
    if (
      typeof input.hermesLocalReadyCount === 'number'
      && input.totalCount > 0
      && input.hermesLocalReadyCount >= input.totalCount
    ) {
      return 'ready';
    }
    return 'manual-config';
  }
  if (!input.dirExists && input.readyCount < input.totalCount) {
    return 'dir-missing';
  }
  if (input.missingCount > 0 || input.outdatedCount > 0 || input.conflictCount > 0 || input.symlinkBlockedCount > 0) {
    return 'needs-sync';
  }
  if (input.shadowedCount > 0) {
    return 'shadowed';
  }
  return 'ready';
}

/**
 * Resolves the 4-class Agent sync matrix (AS-02):
 *   1. `claude` / `claude-agent-teams` -> `$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills` (symlink, deduplicated)
 *   2. `antigravity` -> `~/.gemini/config/skills` (symlink; constructed via path.join)
 *   3. `hermes` -> `$HERMES_HOME/skills` or `~/.hermes/skills` (`manual-config`, never auto-linked)
 *   4. `dsh`, `codex`, `gemini`, `opencode`, `droid`, etc. -> `~/.agents/skills` (`reads-canonical`, no redundant symlinks)
 */
export function resolveAgentSyncProfile(
  rawAgentId: string,
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): AgentSyncProfile {
  const home = path.resolve(realHomeDir);
  const canonicalRoot = canonicalSkillRootFor(home);
  const agentId = (typeof rawAgentId === 'string' && rawAgentId.trim() ? rawAgentId.trim().toLowerCase() : 'claude');

  if (agentId === 'claude' || agentId === 'claude-agent-teams') {
    const customClaudeDir = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : '';
    const targetDir = customClaudeDir ? path.join(path.resolve(customClaudeDir), 'skills') : path.join(home, '.claude', 'skills');
    return {
      agentId,
      groupKey: 'claude',
      strategy: 'symlink',
      targetDir,
      workspaceSegments: ['.claude', 'skills'],
      globalProbeSource: 'global-claude',
    };
  }

  if (agentId === 'antigravity') {
    return {
      agentId,
      groupKey: 'antigravity',
      strategy: 'symlink',
      targetDir: path.join(home, '.gemini', 'config', 'skills'),
      workspaceSegments: ['.agents', 'skills'],
      globalProbeSource: 'global-gemini',
    };
  }

  if (agentId === 'hermes') {
    const customHermesHome = typeof env.HERMES_HOME === 'string' ? env.HERMES_HOME.trim() : '';
    const targetDir = customHermesHome ? path.join(path.resolve(customHermesHome), 'skills') : path.join(home, '.hermes', 'skills');
    return {
      agentId,
      groupKey: 'hermes',
      strategy: 'manual-config',
      targetDir,
      workspaceSegments: ['.agents', 'skills'],
      globalProbeSource: 'global-agents',
      configHint: HERMES_CONFIG_HINT,
      configSnippet: HERMES_CONFIG_SNIPPET,
    };
  }

  return {
    agentId,
    groupKey: agentId,
    strategy: 'reads-canonical',
    targetDir: canonicalRoot,
    workspaceSegments: ['.agents', 'skills'],
    globalProbeSource: 'global-agents',
  };
}

/** Deduplicates installed agents by sync group (`claude` + `claude-agent-teams` -> single Claude projection). */
export function resolveUniqueAgentProfiles(
  installedAgents: readonly string[] | undefined,
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): AgentSyncProfile[] {
  const input = Array.isArray(installedAgents) && installedAgents.length > 0 ? installedAgents : ['claude'];
  const seen = new Set<string>();
  const profiles: AgentSyncProfile[] = [];
  for (const rawId of input) {
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const profile = resolveAgentSyncProfile(rawId, realHomeDir, env);
    if (seen.has(profile.groupKey)) continue;
    seen.add(profile.groupKey);
    profiles.push(profile);
  }
  if (profiles.length === 0) {
    profiles.push(resolveAgentSyncProfile('claude', realHomeDir, env));
  }
  return profiles;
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

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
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
 * Classifies `<dir>/<name>` against the canonical root (AS-03):
 *   - `'managed-symlink'` iff `lstat` is symlink, `realpath(destDir) === realpath(canonicalSkillDir)`,
 *     the canonical entry itself is a real directory (not a second symlink), and contains `SKILL.md`.
 *   - Any other symlink (external target like `ego-browser`, dangling link, traversal, non-dir) is `'unmanaged-symlink'`.
 */
export async function inspectSkillEntryKind(destDir: string, canonicalSkillDir: string | null): Promise<EntryKind> {
  const dest = await lstatOrNull(destDir);
  if (!dest) return 'missing';
  if (dest.isSymbolicLink()) {
    if (!canonicalSkillDir) return 'unmanaged-symlink';
    const canonicalStat = await lstatOrNull(canonicalSkillDir);
    if (!canonicalStat || !canonicalStat.isDirectory() || canonicalStat.isSymbolicLink()) {
      return 'unmanaged-symlink';
    }
    if (!(await isFile(path.join(canonicalSkillDir, SKILL_FILE)))) {
      return 'unmanaged-symlink';
    }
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
 * Read-only detection of DSH legacy directories that shadow Rank 500 `~/.agents/skills` (AS-02).
 * Never mutates `~/.dsh/`.
 */
export async function detectDshShadowedPaths(realHomeDir: string, skillNames: readonly string[]): Promise<string[]> {
  const home = path.resolve(realHomeDir);
  const hits: string[] = [];
  const dshSkillsDir = path.join(home, '.dsh', 'skills');
  if ((await statOrNull(dshSkillsDir))?.isDirectory()) {
    for (const name of skillNames) {
      const candidate = path.join(dshSkillsDir, name);
      if (await lstatOrNull(candidate)) {
        hits.push(candidate);
      }
    }
  }
  const legacyPluginDir = path.join(home, '.dsh', 'agent-skills', 'mattpocock');
  if (await lstatOrNull(legacyPluginDir)) {
    hits.push(legacyPluginDir);
  }
  return hits;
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
  let projections: Record<string, ManagedSkillProjectionEntry> | undefined;
  if (record.projections && typeof record.projections === 'object' && !Array.isArray(record.projections)) {
    const parsed: Record<string, ManagedSkillProjectionEntry> = {};
    for (const [groupKey, value] of Object.entries(asRecord(record.projections))) {
      const entry = asRecord(value);
      const mode = entry.mode === 'link' || entry.mode === 'copy' ? entry.mode : null;
      if (
        typeof entry.dir === 'string'
        && entry.dir.trim() !== ''
        && mode
        && Array.isArray(entry.skills)
        && typeof entry.updatedAt === 'string'
      ) {
        parsed[groupKey] = {
          dir: entry.dir,
          mode,
          skills: entry.skills.filter(isValidSkillName).sort(compareText),
          updatedAt: entry.updatedAt,
        };
      }
    }
    if (Object.keys(parsed).length > 0) {
      projections = parsed;
    }
  }
  return {
    schemaVersion: MANAGED_MANIFEST_SCHEMA_VERSION,
    pluginVersion: record.pluginVersion,
    skillsVersion: record.skillsVersion,
    lang: record.lang,
    updatedAt: record.updatedAt,
    skills,
    ...(projections ? { projections } : {}),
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
  meta: {
    lang: SkillLang;
    pluginVersion: string;
    skillsVersion: string;
    projections?: Record<string, ManagedSkillProjectionEntry>;
  },
): Promise<void> {
  const skills: Record<string, ManagedSkillEntry> = {};
  const replaced = new Set(written.map((item) => item.name));
  for (const [name, entry] of Object.entries(previous?.skills ?? {})) {
    if (replaced.has(name)) continue;
    if (await lstatOrNull(path.join(targetDir, name))) skills[name] = entry;
  }
  for (const item of written) skills[item.name] = item.entry;

  const mergedProjections: Record<string, ManagedSkillProjectionEntry> = {};
  for (const [groupKey, prevProj] of Object.entries(previous?.projections ?? {})) {
    mergedProjections[groupKey] = prevProj;
  }
  for (const [groupKey, nextProj] of Object.entries(meta.projections ?? {})) {
    const prevProj = mergedProjections[groupKey];
    if (prevProj && normalizePathForCompare(prevProj.dir) === normalizePathForCompare(nextProj.dir)) {
      const keptPrev: string[] = [];
      for (const name of prevProj.skills) {
        if (nextProj.skills.includes(name)) continue;
        if (await lstatOrNull(path.join(nextProj.dir, name))) {
          keptPrev.push(name);
        }
      }
      mergedProjections[groupKey] = {
        ...nextProj,
        skills: [...new Set([...keptPrev, ...nextProj.skills])].sort(compareText),
      };
    } else {
      mergedProjections[groupKey] = nextProj;
    }
  }
  const hasProjections = Object.keys(mergedProjections).length > 0;

  const manifest: ManagedSkillsManifest = {
    schemaVersion: MANAGED_MANIFEST_SCHEMA_VERSION,
    pluginVersion: meta.pluginVersion,
    skillsVersion: meta.skillsVersion,
    lang: meta.lang,
    updatedAt: new Date().toISOString(),
    skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => compareText(a, b))),
    ...(hasProjections
      ? {
          projections: Object.fromEntries(
            Object.entries(mergedProjections).sort(([a], [b]) => compareText(a, b)),
          ),
        }
      : {}),
  };
  await atomicWriteJson(path.join(targetDir, MANAGED_MANIFEST_FILE), manifest, { spaces: 2 });
}

export async function locateInstalledSkill(name: string, opts: SkillLocateOptions): Promise<InstalledSkillLocation | null> {
  if (!isValidSkillName(name)) {
    throw new SkillInstallerError(`invalid skill name: ${JSON.stringify(name)}`);
  }
  const home = requireHomeDir(opts);
  const cwd = await resolveExistingDir(opts.cwd);

  for (const candidate of probeCandidates(cwd, home, opts.env)) {
    const file = path.join(candidate.root, name, SKILL_FILE);
    if (await isFile(file)) {
      return { name, path: file, dir: path.dirname(file), source: candidate.source };
    }
  }
  return null;
}

// The probe levels in priority order. `<cwd>/.agent/skills` is read-only compat: it is never a write target.
function probeCandidates(
  cwd: string | null,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Array<{ root: string; source: SkillProbeSource }> {
  const candidates: Array<{ root: string; source: SkillProbeSource }> = [];
  if (cwd) {
    candidates.push(
      { root: path.join(cwd, '.claude', 'skills'), source: 'workspace-claude' },
      { root: path.join(cwd, '.agents', 'skills'), source: 'workspace-agents' },
      { root: path.join(cwd, '.agent', 'skills'), source: 'workspace-agent' },
    );
  }
  const claudeGlobal = resolveAgentSyncProfile('claude', home, env).targetDir;
  candidates.push(
    { root: claudeGlobal, source: 'global-claude' },
    { root: canonicalSkillRootFor(home), source: 'global-agents' },
  );
  return candidates;
}

async function locateForeignSkillDir(
  name: string,
  cwd: string | null,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ dir: string; source: SkillProbeSource } | null> {
  for (const candidate of probeCandidates(cwd, home, env)) {
    const dir = path.join(candidate.root, name);
    const entry = await lstatOrNull(dir);
    if (entry) return { dir, source: candidate.source };
  }
  return null;
}

/**
 * Default target resolution (AS-01):
 *   - When `global-shared` is present: `global-shared` wins by default (unless a workspace target has an explicit
 *     manifest while `global-shared` does not).
 *   - When only legacy target IDs are passed (compatibility): existing manifest → most skills → `defaultAgent`.
 */
export function pickDefaultTargetId(targets: readonly SkillsTargetInfo[], defaultAgent?: string | null): SkillTargetId {
  const shared = targets.find((t) => t.id === 'global-shared');
  if (shared) {
    if (shared.hasManifest) return 'global-shared';
    const wsManaged = targets.find((t) => t.scope === 'workspace' && t.hasManifest);
    if (wsManaged) return wsManaged.id;
    return 'global-shared';
  }
  const rank = (id: SkillTargetId): number => ALL_SKILL_TARGETS.findIndex((target) => target.id === id);
  const ordered = [...targets].sort((a, b) => rank(a.id) - rank(b.id));
  const managed = ordered.find((target) => target.hasManifest);
  if (managed) return managed.id;
  let best = ordered[0];
  for (const target of ordered) {
    if (target.installedCount > best.installedCount) best = target;
  }
  if (best && best.installedCount > 0) return best.id;
  return defaultAgent === undefined || defaultAgent === null || defaultAgent === 'claude' ? 'global-claude' : 'global-agents';
}

function blockedState(): SkillState {
  return { status: 'symlink-blocked', installedLang: null, installedVersion: null };
}

async function diffTrees(bundled: BundledSkill, current: TreeHash): Promise<{ diffFiles: string[]; diffCount: number }> {
  const names = new Set([...bundled.files.keys(), ...current.files.keys()]);
  const diffs = [...names].filter((rel) => bundled.files.get(rel) !== current.files.get(rel)).sort(compareText);
  return { diffFiles: diffs.slice(0, MAX_DIFF_FILES), diffCount: diffs.length };
}

function isUnmodifiedBundledHash(name: string, sha256: string, catalog: BundledCatalog): boolean {
  return catalog.skills.en[name]?.sha256 === sha256 || catalog.skills.zh[name]?.sha256 === sha256;
}

/**
 * Five-state decision for one skill directory (spec §5.5 + AS-03).
 * When `canonicalRoot` is provided and `<skillsDir>/<name>` is a valid managed symlink pointing to
 * `<canonicalRoot>/<name>`, evaluates the canonical directory instead of falsely reporting `symlink-blocked`.
 */
export async function evaluateSkillState(
  name: string,
  skillsDir: string,
  manifest: ManagedSkillsManifest | null,
  catalog: BundledCatalog,
  requestedLang?: SkillLang,
  canonicalRoot?: string | null,
  canonicalManifest?: ManagedSkillsManifest | null,
): Promise<SkillState> {
  const destDir = path.join(skillsDir, name);
  const dest = await lstatOrNull(destDir);
  if (!dest) return { status: 'missing', installedLang: null, installedVersion: null };

  let evalDir = destDir;
  let evalManifest = manifest;

  if (dest.isSymbolicLink()) {
    const canonicalSkillDir = canonicalRoot ? path.join(canonicalRoot, name) : null;
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
    if (kind !== 'managed-symlink' || !canonicalSkillDir) {
      return blockedState();
    }
    evalDir = canonicalSkillDir;
    evalManifest = canonicalManifest !== undefined ? canonicalManifest : manifest;
  } else if (!dest.isDirectory()) {
    return blockedState();
  }

  if (!(await isFile(path.join(evalDir, SKILL_FILE)))) {
    return { status: 'conflict', installedLang: null, installedVersion: null, diffFiles: [SKILL_FILE], diffCount: 1 };
  }
  let current: TreeHash;
  try {
    current = await hashTree(evalDir);
  } catch (err) {
    if (err instanceof SkillInstallerError) return blockedState();
    throw err;
  }
  const entry = evalManifest?.skills[name];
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
  } else if (entry && evalManifest) {
    own = evalManifest.lang;
    installedVersion = evalManifest.skillsVersion;
  }
  const lang = requestedLang ?? own ?? 'en';
  const selected = catalog.skills[lang][name];
  const base: SkillState = { status: 'ready', installedLang: own, installedVersion };
  if (selected && current.treeSha256 === selected.sha256) return base;
  if (entry && evalManifest && current.treeSha256 === entry.treeSha256) return { ...base, status: 'outdated' };
  const bundled = selected ?? catalog.skills.en[name] ?? catalog.skills.zh[name];
  const diff = bundled ? await diffTrees(bundled, current) : { diffFiles: [], diffCount: 0 };
  return { ...base, status: 'conflict', ...diff };
}

async function inspectAgentSyncSummary(
  profile: AgentSyncProfile,
  canonicalRoot: string,
  catalog: BundledCatalog,
  canonicalManifest: ManagedSkillsManifest | null,
  realHomeDir: string,
  requestedLang?: SkillLang,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AgentSyncSummary> {
  const totalCount = catalog.names.length;
  const dirExists = (await statOrNull(profile.targetDir))?.isDirectory() === true;

  if (profile.strategy === 'reads-canonical') {
    let readyCount = 0;
    let missingCount = 0;
    let conflictCount = 0;
    let symlinkBlockedCount = 0;
    for (const name of catalog.names) {
      const st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang);
      if (st.status === 'ready') readyCount += 1;
      else if (st.status === 'missing') missingCount += 1;
      else if (st.status === 'symlink-blocked') symlinkBlockedCount += 1;
      else if (st.status === 'conflict') conflictCount += 1;
    }
    const shadowedPaths = profile.agentId === 'dsh' ? await detectDshShadowedPaths(realHomeDir, catalog.names) : [];
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      dirExists,
      readyCount,
      missingCount,
      unmigratedCount: 0,
      conflictCount,
      symlinkBlockedCount,
      totalCount,
      ...(shadowedPaths.length > 0 ? { shadowedCount: shadowedPaths.length, shadowedPaths } : {}),
    };
  }

  if (profile.strategy === 'manual-config') {
    const hermesInspection = await inspectHermesExternalDirsConfig(realHomeDir, env);
    const hermesManifest = dirExists ? await readManagedManifest(profile.targetDir).catch(() => null) : null;
    let readyCount = 0;
    let missingCount = 0;
    let conflictCount = 0;
    let symlinkBlockedCount = 0;
    for (const name of catalog.names) {
      let st: SkillState;
      const localHermesSkill = path.join(profile.targetDir, name);
      if (await lstatOrNull(localHermesSkill)) {
        st = await evaluateSkillState(name, profile.targetDir, hermesManifest, catalog, requestedLang, canonicalRoot, canonicalManifest);
      } else if (hermesInspection.state === 'configured') {
        st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang);
      } else {
        st = { status: 'missing', installedLang: null, installedVersion: null };
      }
      if (st.status === 'ready') readyCount += 1;
      else if (st.status === 'missing') missingCount += 1;
      else if (st.status === 'symlink-blocked') symlinkBlockedCount += 1;
      else if (st.status === 'conflict') conflictCount += 1;
    }
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      dirExists,
      readyCount,
      missingCount,
      unmigratedCount: 0,
      conflictCount,
      symlinkBlockedCount,
      totalCount,
      hermesConfigState: hermesInspection.state,
      ...(profile.configHint ? { configHint: profile.configHint } : {}),
      ...(profile.configSnippet ? { configSnippet: profile.configSnippet } : {}),
    };
  }

  // `symlink` strategy (`claude` / `antigravity`):
  let readyCount = 0;
  let missingCount = 0;
  let unmigratedCount = 0;
  let conflictCount = 0;
  let symlinkBlockedCount = 0;
  const agentManifest = dirExists ? await readManagedManifest(profile.targetDir).catch(() => null) : null;
  for (const name of catalog.names) {
    const destDir = path.join(profile.targetDir, name);
    const canonicalSkillDir = path.join(canonicalRoot, name);
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
    if (kind === 'managed-symlink') {
      const st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang);
      if (st.status === 'ready') readyCount += 1;
      else if (st.status === 'conflict') conflictCount += 1;
      else missingCount += 1;
    } else if (kind === 'missing') {
      missingCount += 1;
    } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
      symlinkBlockedCount += 1;
    } else {
      // `real-dir`: determine if unmodified bundled (unmigrated) vs locally modified (conflict)
      try {
        const hashed = await hashTree(destDir);
        const matchesManifest = agentManifest?.skills[name]?.treeSha256 === hashed.treeSha256;
        if (isUnmodifiedBundledHash(name, hashed.treeSha256, catalog) || matchesManifest) {
          unmigratedCount += 1;
        } else {
          conflictCount += 1;
        }
      } catch {
        symlinkBlockedCount += 1;
      }
    }
  }
  return {
    agentId: profile.agentId,
    strategy: profile.strategy,
    targetDir: profile.targetDir,
    dirExists,
    readyCount,
    missingCount,
    unmigratedCount,
    conflictCount,
    symlinkBlockedCount,
    totalCount,
  };
}

export async function listSkillTargets(opts: ListSkillTargetsOptions): Promise<SkillsTargetsData> {
  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  const env = opts.env ?? process.env;
  const cwd = await resolveExistingDir(opts.cwd);
  const catalog = await loadBundledCatalog(pluginRoot);
  const skillNames = (opts.skillNames ?? catalog.names).filter(isValidSkillName);
  const canonicalRoot = canonicalSkillRootFor(home);
  const canonicalManifest = await readManagedManifest(canonicalRoot).catch(() => null);
  const agentProfiles = resolveUniqueAgentProfiles(opts.installedAgents, home, env);

  const targets: SkillsTargetInfo[] = [];
  for (const target of PUBLIC_SKILL_TARGETS) {
    const base = target.scope === 'global' ? home : cwd;
    if (!base) {
      targets.push({
        id: target.id,
        scope: target.scope,
        label: target.label,
        path: '',
        exists: false,
        installedCount: 0,
        hasManifest: false,
        pendingCount: skillNames.length,
      });
      continue;
    }
    const dir = path.join(base, ...target.segments);
    const exists = (await statOrNull(dir))?.isDirectory() === true;
    const manifest = exists ? await readManagedManifest(dir).catch(() => null) : null;
    let installedCount = 0;
    let pendingCount = 0;

    if (target.id === 'global-shared') {
      const symlinkProfiles = agentProfiles.filter((p) => p.strategy === 'symlink');
      for (const name of skillNames) {
        if (exists && (await isFile(path.join(dir, name, SKILL_FILE)))) {
          installedCount += 1;
        }
        const canonicalState = await evaluateSkillState(name, dir, manifest, catalog, opts.lang);
        let skillPending = canonicalState.status !== 'ready';
        if (!skillPending) {
          for (const profile of symlinkProfiles) {
            const kind = await inspectSkillEntryKind(path.join(profile.targetDir, name), path.join(canonicalRoot, name));
            if (kind !== 'managed-symlink') {
              skillPending = true;
              break;
            }
          }
        }
        if (skillPending) pendingCount += 1;
      }
      const agentStatuses = await Promise.all(
        agentProfiles.map((profile) => inspectAgentSyncSummary(profile, canonicalRoot, catalog, canonicalManifest, home, opts.lang, env)),
      );
      targets.push({
        id: target.id,
        scope: target.scope,
        label: target.label,
        path: dir,
        exists,
        installedCount,
        hasManifest: await isFile(path.join(dir, MANAGED_MANIFEST_FILE)),
        agentStatuses,
        pendingCount,
      });
    } else {
      for (const name of skillNames) {
        if (exists && (await isFile(path.join(dir, name, SKILL_FILE)))) {
          installedCount += 1;
        }
        const st = await evaluateSkillState(name, dir, manifest, catalog, undefined, canonicalRoot, canonicalManifest);
        if (st.status !== 'ready') pendingCount += 1;
      }
      targets.push({
        id: target.id,
        scope: target.scope,
        label: target.label,
        path: dir,
        exists,
        installedCount,
        hasManifest: await isFile(path.join(dir, MANAGED_MANIFEST_FILE)),
        pendingCount,
      });
    }
  }
  return { cwd, targets, defaultTargetId: pickDefaultTargetId(targets, opts.defaultAgent) };
}

function targetDirForId(
  targetId: SkillTargetId,
  cwd: string | null,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): { dir: string | null; source: SkillProbeSource } {
  if (targetId === 'global-shared' || targetId === 'global-agents') {
    return { dir: canonicalSkillRootFor(home), source: 'global-agents' };
  }
  if (targetId === 'global-claude') {
    return { dir: resolveAgentSyncProfile('claude', home, env).targetDir, source: 'global-claude' };
  }
  if (targetId === 'workspace-agents') {
    return { dir: cwd ? path.join(cwd, '.agents', 'skills') : null, source: 'workspace-agents' };
  }
  return { dir: cwd ? path.join(cwd, '.claude', 'skills') : null, source: 'workspace-claude' };
}

/**
 * Status of every bundled skill:
 *   - If `opts.targetId` is given: evaluated independently for that target (AS-06), so global files never mask workspace
 *     targets and `global-shared` flags missing symlinks / unmigrated legacy directories via `needsSync` & `pendingAgents`.
 *   - Else if `opts.agent` is given: evaluated across the directories that specific agent actually reads (AS-07).
 *   - Else: legacy 5-level probe, now recognizing managed symlinks pointing to `~/.agents/skills/<name>` (AS-03).
 */
export async function listSkillStatuses(opts: ListSkillStatusesOptions): Promise<{ lang: SkillLang; skills: SkillListEntry[] }> {
  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  const env = opts.env ?? process.env;
  if (opts.lang !== undefined && !isSkillLang(opts.lang)) {
    throw new SkillInstallerError('lang must be "en" or "zh"');
  }
  if (opts.targetId !== undefined && !isSkillTargetId(opts.targetId)) {
    throw new SkillInstallerError(`unknown skill target: ${JSON.stringify(opts.targetId)}`);
  }
  const cwd = await resolveExistingDir(opts.cwd);
  const catalog = await loadBundledCatalog(pluginRoot);
  const canonicalRoot = canonicalSkillRootFor(home);
  const manifests = new Map<string, Promise<ManagedSkillsManifest | null>>();
  const manifestFor = (skillsDir: string): Promise<ManagedSkillsManifest | null> => {
    let pending = manifests.get(skillsDir);
    if (!pending) {
      pending = readManagedManifest(skillsDir).catch(() => null);
      manifests.set(skillsDir, pending);
    }
    return pending;
  };
  const canonicalManifest = await manifestFor(canonicalRoot);

  // Mode 1: Scoped to a specific install target (AS-06)
  if (opts.targetId) {
    const { dir, source } = targetDirForId(opts.targetId, cwd, home, env);
    const symlinkProfiles = opts.targetId === 'global-shared'
      ? resolveUniqueAgentProfiles(opts.installedAgents, home, env).filter((p) => p.strategy === 'symlink')
      : [];
    const targetManifest = dir ? await manifestFor(dir) : null;
    const skills: SkillListEntry[] = [];
    for (const name of catalog.names) {
      if (!dir) {
        skills.push({
          name,
          installed: false,
          source: null,
          path: null,
          status: 'missing',
          installedLang: null,
          installedVersion: null,
          bundledVersion: catalog.version,
        });
        continue;
      }
      let state = await evaluateSkillState(name, dir, targetManifest, catalog, opts.lang, canonicalRoot, canonicalManifest);
      const skillFile = path.join(dir, name, SKILL_FILE);
      const installed = state.status !== 'missing' && (await isFile(skillFile));
      let displayPath: string | null = installed ? skillFile : null;
      let needsSync: boolean | undefined;
      let pendingAgents: string[] | undefined;
      if (opts.targetId === 'global-shared' && symlinkProfiles.length > 0) {
        const missingForAgents: string[] = [];
        let agentConflictState: SkillState | null = null;
        let agentConflictPath: string | null = null;
        let agentSymlinkBlocked = false;
        for (const profile of symlinkProfiles) {
          const destDir = path.join(profile.targetDir, name);
          const kind = await inspectSkillEntryKind(destDir, path.join(canonicalRoot, name));
          if (kind === 'managed-symlink') continue;
          if (kind === 'missing') {
            missingForAgents.push(profile.agentId);
          } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
            agentSymlinkBlocked = true;
          } else {
            // `real-dir`: unmodified bundled copy needs migration (`pendingAgents`), whereas locally edited copy is a conflict.
            const agentManifest = await manifestFor(profile.targetDir);
            const agentState = await evaluateSkillState(name, profile.targetDir, agentManifest, catalog, opts.lang);
            if (agentState.status === 'conflict') {
              if (!agentConflictState) {
                agentConflictState = agentState;
                agentConflictPath = path.join(destDir, SKILL_FILE);
              }
            } else if (agentState.status === 'symlink-blocked') {
              agentSymlinkBlocked = true;
            } else {
              missingForAgents.push(profile.agentId);
            }
          }
        }
        if (state.status === 'ready') {
          if (agentConflictState) {
            state = agentConflictState;
            displayPath = agentConflictPath ?? displayPath;
          } else if (agentSymlinkBlocked && missingForAgents.length === 0) {
            state = blockedState();
          }
        }
        if (missingForAgents.length > 0) {
          needsSync = true;
          pendingAgents = missingForAgents;
        } else {
          needsSync = false;
        }
      }
      skills.push({
        name,
        installed,
        source: state.status === 'missing' ? null : source,
        path: displayPath,
        ...state,
        bundledVersion: catalog.version,
        ...(needsSync !== undefined ? { needsSync } : {}),
        ...(pendingAgents && pendingAgents.length > 0 ? { pendingAgents } : {}),
      });
    }
    const lang = opts.lang ?? skills.find((skill) => skill.installedLang !== null)?.installedLang ?? 'en';
    return { lang, skills };
  }

  // Mode 2: Scoped to a specific agent's readable skill locations (AS-07 + FS-18 Hermes alignment)
  if (typeof opts.agent === 'string' && opts.agent.trim() !== '') {
    const profile = resolveAgentSyncProfile(opts.agent, home, env);
    const agentCandidates: Array<{ root: string; source: SkillProbeSource }> = [];
    if (cwd) {
      agentCandidates.push({
        root: path.join(cwd, ...profile.workspaceSegments),
        source: profile.workspaceSegments[0] === '.claude' ? 'workspace-claude' : 'workspace-agents',
      });
    }
    if (profile.strategy === 'manual-config') {
      const hermesInspection = await inspectHermesExternalDirsConfig(home, env);
      agentCandidates.push({ root: profile.targetDir, source: profile.globalProbeSource });
      if (hermesInspection.state === 'configured') {
        agentCandidates.push({ root: canonicalRoot, source: 'global-agents' });
      }
    } else {
      agentCandidates.push({ root: profile.targetDir, source: profile.globalProbeSource });
    }

    const skills: SkillListEntry[] = [];
    for (const name of catalog.names) {
      let matched: { root: string; source: SkillProbeSource; hasFile: boolean } | null = null;
      for (const candidate of agentCandidates) {
        const dir = path.join(candidate.root, name);
        const stat = await lstatOrNull(dir);
        if (!stat) continue;
        const hasFile = await isFile(path.join(dir, SKILL_FILE));
        matched = { root: candidate.root, source: candidate.source, hasFile };
        break;
      }
      if (!matched) {
        skills.push({
          name,
          installed: false,
          source: null,
          path: null,
          status: 'missing',
          installedLang: null,
          installedVersion: null,
          bundledVersion: catalog.version,
        });
        continue;
      }
      const state = await evaluateSkillState(
        name,
        matched.root,
        await manifestFor(matched.root),
        catalog,
        opts.lang,
        canonicalRoot,
        canonicalManifest,
      );
      skills.push({
        name,
        installed: matched.hasFile && state.status !== 'symlink-blocked',
        source: matched.source,
        path: matched.hasFile ? path.join(matched.root, name, SKILL_FILE) : null,
        ...state,
        bundledVersion: catalog.version,
      });
    }
    const lang = opts.lang ?? skills.find((skill) => skill.installedLang !== null)?.installedLang ?? 'en';
    return { lang, skills };
  }

  // Mode 3: Default 5-level probe (AS-03: recognizes managed symlinks)
  const skills: SkillListEntry[] = [];
  for (const name of catalog.names) {
    const located = await locateInstalledSkill(name, { cwd, realHomeDir: home, env }).catch(() => null);
    if (!located) {
      const foreign = await locateForeignSkillDir(name, cwd, home, env);
      if (!foreign) {
        skills.push({
          name,
          installed: false,
          source: null,
          path: null,
          status: 'missing',
          installedLang: null,
          installedVersion: null,
          bundledVersion: catalog.version,
        });
        continue;
      }
      const skillsDir = path.dirname(foreign.dir);
      const state = await evaluateSkillState(name, skillsDir, await manifestFor(skillsDir), catalog, opts.lang, canonicalRoot, canonicalManifest);
      skills.push({ name, installed: false, source: foreign.source, path: null, ...state, bundledVersion: catalog.version });
      continue;
    }
    const skillsDir = path.dirname(located.dir);
    const state = await evaluateSkillState(name, skillsDir, await manifestFor(skillsDir), catalog, opts.lang, canonicalRoot, canonicalManifest);
    skills.push({
      name,
      installed: true,
      source: located.source,
      path: located.path,
      ...state,
      bundledVersion: catalog.version,
    });
  }
  const lang = opts.lang ?? skills.find((skill) => skill.installedLang !== null)?.installedLang ?? 'en';
  return { lang, skills };
}

/**
 * Inspects readiness for one specific Agent (`deck.skills.agentReadiness`, AG-02 / AG-06).
 * Reports exact counts, directory existence, unmigrated real copies, DSH shadowing, and Hermes config guidance.
 */
export async function inspectAgentSkillReadiness(opts: InspectAgentSkillReadinessOptions): Promise<AgentSkillReadinessData> {
  const home = requireHomeDir(opts);
  const pluginRoot = requirePluginRoot(opts);
  const env = opts.env ?? process.env;
  const cwd = await resolveExistingDir(opts.cwd);
  const catalog = await loadBundledCatalog(pluginRoot);
  const canonicalDir = canonicalSkillRootFor(home);
  const canonicalManifest = await readManagedManifest(canonicalDir).catch(() => null);
  const requestedLang = isSkillLang(opts.lang) ? opts.lang : undefined;

  const profile = resolveAgentSyncProfile(opts.agent, home, env);
  const dirExists = (await statOrNull(profile.targetDir))?.isDirectory() === true;
  const agentManifest = (profile.strategy === 'symlink' || profile.strategy === 'manual-config') && dirExists
    ? await readManagedManifest(profile.targetDir).catch(() => null)
    : null;
  const hermesInspection = profile.strategy === 'manual-config'
    ? await inspectHermesExternalDirsConfig(home, env)
    : null;

  let canonicalReadyCount = 0;
  let readyCount = 0;
  let hermesLocalReadyCount = 0;
  const missingNames: string[] = [];
  const outdatedNames: string[] = [];
  const unmigratedNames: string[] = [];
  const conflictNames: string[] = [];
  const symlinkBlockedNames: string[] = [];

  for (const name of catalog.names) {
    const canonicalState = await evaluateSkillState(name, canonicalDir, canonicalManifest, catalog, requestedLang);
    if (canonicalState.status === 'ready') canonicalReadyCount += 1;

    if (profile.strategy === 'manual-config') {
      // Check workspace, then `$HERMES_HOME/skills`, then canonical root (only if `external_dirs` is configured).
      let effectiveState: SkillState = { status: 'missing', installedLang: null, installedVersion: null };
      let matched = false;
      if (cwd) {
        const wsDir = path.join(cwd, ...profile.workspaceSegments);
        if (await lstatOrNull(path.join(wsDir, name))) {
          const wsManifest = await readManagedManifest(wsDir).catch(() => null);
          effectiveState = await evaluateSkillState(name, wsDir, wsManifest, catalog, requestedLang, canonicalDir, canonicalManifest);
          matched = true;
        }
      }
      if (!matched && (await lstatOrNull(path.join(profile.targetDir, name)))) {
        effectiveState = await evaluateSkillState(name, profile.targetDir, agentManifest, catalog, requestedLang, canonicalDir, canonicalManifest);
        if (effectiveState.status === 'ready') hermesLocalReadyCount += 1;
        matched = true;
      }
      if (!matched && hermesInspection?.state === 'configured') {
        effectiveState = canonicalState;
        matched = true;
      }
      if (effectiveState.status === 'ready') readyCount += 1;
      else if (effectiveState.status === 'missing') missingNames.push(name);
      else if (effectiveState.status === 'outdated') outdatedNames.push(name);
      else if (effectiveState.status === 'conflict') conflictNames.push(name);
      else symlinkBlockedNames.push(name);
      continue;
    }

    if (profile.strategy === 'reads-canonical') {
      // Check workspace first if available
      let effectiveState = canonicalState;
      if (cwd) {
        const wsDir = path.join(cwd, ...profile.workspaceSegments);
        if (await lstatOrNull(path.join(wsDir, name))) {
          const wsManifest = await readManagedManifest(wsDir).catch(() => null);
          effectiveState = await evaluateSkillState(name, wsDir, wsManifest, catalog, requestedLang, canonicalDir, canonicalManifest);
        }
      }
      if (effectiveState.status === 'ready') readyCount += 1;
      else if (effectiveState.status === 'missing') missingNames.push(name);
      else if (effectiveState.status === 'outdated') outdatedNames.push(name);
      else if (effectiveState.status === 'conflict') conflictNames.push(name);
      else symlinkBlockedNames.push(name);
      continue;
    }

    // `symlink` strategy (`claude`, `claude-agent-teams`, `antigravity`)
    const destDir = path.join(profile.targetDir, name);
    const canonicalSkillDir = path.join(canonicalDir, name);
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
    if (kind === 'managed-symlink') {
      if (canonicalState.status === 'ready') readyCount += 1;
      else if (canonicalState.status === 'outdated') outdatedNames.push(name);
      else if (canonicalState.status === 'conflict') conflictNames.push(name);
      else missingNames.push(name);
    } else if (kind === 'missing') {
      // Check workspace copy as fallback for readiness
      if (cwd) {
        const wsDir = path.join(cwd, ...profile.workspaceSegments);
        if (await lstatOrNull(path.join(wsDir, name))) {
          const wsManifest = await readManagedManifest(wsDir).catch(() => null);
          const wsState = await evaluateSkillState(name, wsDir, wsManifest, catalog, requestedLang, canonicalDir, canonicalManifest);
          if (wsState.status === 'ready') {
            readyCount += 1;
            continue;
          }
        }
      }
      missingNames.push(name);
    } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
      symlinkBlockedNames.push(name);
    } else {
      // `real-dir`: readable right now if unmodified, but flagged as unmigrated if canonical sync hasn't linked it
      const st = await evaluateSkillState(name, profile.targetDir, agentManifest, catalog, requestedLang);
      if (st.status === 'ready') {
        readyCount += 1;
        unmigratedNames.push(name);
      } else if (st.status === 'outdated') {
        outdatedNames.push(name);
      } else if (st.status === 'conflict') {
        conflictNames.push(name);
      } else {
        symlinkBlockedNames.push(name);
      }
    }
  }

  const shadowedPaths = profile.agentId === 'dsh'
    ? await detectDshShadowedPaths(home, catalog.names)
    : [];

  const totalCount = catalog.names.length;
  const missingCount = missingNames.length;
  const outdatedCount = outdatedNames.length;
  const unmigratedCount = unmigratedNames.length;
  const conflictCount = conflictNames.length;
  const symlinkBlockedCount = symlinkBlockedNames.length;

  const status = classifyAgentSkillReadinessStatus({
    strategy: profile.strategy,
    dirExists,
    totalCount,
    readyCount,
    missingCount,
    outdatedCount,
    conflictCount,
    symlinkBlockedCount,
    shadowedCount: shadowedPaths.length,
    ...(hermesInspection ? { hermesConfigState: hermesInspection.state, hermesLocalReadyCount } : {}),
  });

  const needsSync = profile.strategy === 'manual-config'
    ? (hermesInspection?.state === 'configured' ? status !== 'ready' : canonicalReadyCount < totalCount)
    : (missingCount > 0 || outdatedCount > 0 || unmigratedCount > 0 || conflictCount > 0 || symlinkBlockedCount > 0 || canonicalReadyCount < totalCount);

  const defaultAgent = opts.defaultAgent?.trim() || 'claude';
  const workspaceOverrideAgent = opts.workspaceOverrideAgent?.trim() || null;
  const effectiveAgent = opts.effectiveAgent?.trim() || workspaceOverrideAgent || defaultAgent;
  const effectiveSource: AgentEffectiveSource = opts.effectiveSource ?? (workspaceOverrideAgent ? 'workspace-override' : 'global-default');

  return {
    agent: profile.agentId,
    defaultAgent,
    workspaceOverrideAgent,
    effectiveAgent,
    effectiveSource,
    strategy: profile.strategy,
    canonicalDir,
    targetDir: profile.targetDir,
    dirExists,
    totalCount,
    canonicalReadyCount,
    readyCount,
    missingCount,
    outdatedCount,
    unmigratedCount,
    conflictCount,
    symlinkBlockedCount,
    missingNames,
    outdatedNames,
    unmigratedNames,
    conflictNames,
    symlinkBlockedNames,
    ...(shadowedPaths.length > 0 ? { shadowedPaths } : {}),
    ...(profile.configHint ? { configHint: profile.configHint } : {}),
    ...(profile.configSnippet ? { configSnippet: profile.configSnippet } : {}),
    ...(hermesInspection ? { hermesConfigState: hermesInspection.state } : {}),
    needsSync,
    status,
  };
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
  if (!isInsideOrEqual(root, target)) return;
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

function formatBackupTimestamp(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function createManagedProjectionEntry(
  canonicalSkillDir: string,
  agentSkillsDir: string,
  skillName: string,
  faultInjection?: InstallFaultInjection,
): Promise<{ mode: SkillProjectionMode }> {
  const destDir = path.join(agentSkillsDir, skillName);
  assertInside(agentSkillsDir, destDir);

  if (faultInjection?.failAfterMigrationBackup) {
    throw new SkillInstallerError('injected failure after migration backup');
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

  // Fallback to atomic copy when symlink creation is not permitted on this platform/filesystem.
  const srcStat = await lstatOrNull(canonicalSkillDir);
  if (!srcStat?.isDirectory()) {
    throw new SkillInstallerError(`canonical skill missing for copy fallback: ${canonicalSkillDir}`);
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

async function syncGlobalSharedProjections(params: {
  names: readonly string[];
  canonicalRoot: string;
  realHomeDir: string;
  profiles: readonly AgentSyncProfile[];
  catalog: BundledCatalog;
  overwrite: boolean;
  faultInjection?: InstallFaultInjection;
}): Promise<{
  syncedAgents: AgentSyncReportItem[];
  projections: Record<string, ManagedSkillProjectionEntry>;
  backupDir: string | null;
  failed: Array<{ skill: string; reason: string }>;
  conflictSkills: string[];
  symlinkBlockedSkills: string[];
}> {
  const { names, canonicalRoot, realHomeDir, profiles, catalog, overwrite, faultInjection } = params;
  const syncedAgents: AgentSyncReportItem[] = [];
  const projections: Record<string, ManagedSkillProjectionEntry> = {};
  const failed: Array<{ skill: string; reason: string }> = [];
  const conflictSkills: string[] = [];
  const symlinkBlockedSkills: string[] = [];

  let backupDir: string | null = null;
  const ensureBackupDir = async (): Promise<string> => {
    if (backupDir) return backupDir;
    const agentsRoot = path.join(realHomeDir, '.agents');
    await assertNoSymlinkComponents(realHomeDir, agentsRoot);
    const backupsParent = path.join(agentsRoot, MATT_DECK_BACKUPS_DIR);
    await ensureDir(backupsParent, 0o700);
    const stamp = formatBackupTimestamp();
    let candidate = path.join(backupsParent, stamp);
    if (await lstatOrNull(candidate)) {
      candidate = path.join(backupsParent, `${stamp}-${crypto.randomBytes(2).toString('hex')}`);
    }
    await ensureDir(candidate, 0o700);
    if (process.platform !== 'win32') {
      await fs.chmod(backupsParent, 0o700).catch(() => {});
      await fs.chmod(candidate, 0o700).catch(() => {});
    }
    backupDir = candidate;
    return candidate;
  };

  for (const profile of profiles) {
    const report: AgentSyncReportItem = {
      agentId: profile.agentId,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      linkedSkills: [],
      migratedSkills: [],
      skippedSkills: [],
      conflictSkills: [],
      symlinkBlockedSkills: [],
      failed: [],
    };

    if (profile.strategy !== 'symlink') {
      report.skippedSkills.push(...names);
      syncedAgents.push(report);
      continue;
    }

    try {
      const parentCheckRoot = isInsideOrEqual(realHomeDir, profile.targetDir)
        ? realHomeDir
        : path.dirname(profile.targetDir);
      await assertNoSymlinkComponents(parentCheckRoot, profile.targetDir);
      await ensureDir(profile.targetDir);
    } catch (err) {
      const reason = describeError(err);
      for (const name of names) {
        report.failed.push({ skill: name, reason });
        failed.push({ skill: `${profile.agentId}:${name}`, reason });
      }
      syncedAgents.push(report);
      continue;
    }

    const agentManifest = await readManagedManifest(profile.targetDir).catch(() => null);
    let observedMode: SkillProjectionMode = 'link';
    const projectedSkills: string[] = [];

    for (const name of names) {
      const canonicalSkillDir = path.join(canonicalRoot, name);
      if (!(await isFile(path.join(canonicalSkillDir, SKILL_FILE)))) {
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

        // `real-dir`: migrate unmodified bundled copy atomically via backup -> symlink -> rollback on failure (AS-04)
        let currentHash: TreeHash;
        try {
          currentHash = await hashTree(destDir);
        } catch (err) {
          if (err instanceof SkillInstallerError) {
            report.symlinkBlockedSkills.push(name);
            if (!symlinkBlockedSkills.includes(name)) symlinkBlockedSkills.push(name);
            continue;
          }
          throw err;
        }
        const unmodified =
          isUnmodifiedBundledHash(name, currentHash.treeSha256, catalog)
          || (agentManifest?.skills[name]?.treeSha256 === currentHash.treeSha256);

        if (!unmodified && !overwrite) {
          report.conflictSkills.push(name);
          if (!conflictSkills.includes(name)) conflictSkills.push(name);
          continue;
        }

        const runBackupDir = await ensureBackupDir();
        let backupTarget = path.join(runBackupDir, name);
        if (await lstatOrNull(backupTarget)) {
          backupTarget = path.join(runBackupDir, `${profile.groupKey}-${name}`);
        }

        try {
          if (faultInjection?.failMigrationWithExdev) {
            throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
          }
          await fs.rename(destDir, backupTarget);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
            throw new SkillInstallerError(`cross-device rename (EXDEV) refused for ${destDir}; original directory preserved`);
          }
          throw err;
        }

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
        report.failed.push({ skill: name, reason });
        failed.push({ skill: `${profile.agentId}:${name}`, reason });
      }
    }

    report.mode = observedMode;
    syncedAgents.push(report);
    if (projectedSkills.length > 0) {
      projections[profile.groupKey] = {
        dir: profile.targetDir,
        mode: observedMode,
        skills: [...new Set(projectedSkills)].sort(compareText),
        updatedAt: new Date().toISOString(),
      };
    }
  }

  return { syncedAgents, projections, backupDir, failed, conflictSkills, symlinkBlockedSkills };
}

/**
 * Installs or updates skills into one target directory.
 *   - `global-shared`: writes canonical `~/.agents/skills/` and projects relative symlinks to installed Agents
 *     (`claude`/`claude-agent-teams` deduplicated, `antigravity`), skipping `reads-canonical` (`dsh`, etc.) and `hermes`.
 *   - `workspace-agents` / `workspace-claude`: writes strictly inside the workspace, ZERO cross-directory symlinks.
 *   - Legacy `global-claude` / `global-agents`: preserved for direct backwards compatibility.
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
  const env = opts.env ?? process.env;
  const target = ALL_SKILL_TARGETS.find((item) => item.id === targetId) as SkillTargetDescriptor;
  const cwd = await resolveExistingDir(record.cwd);
  if (target.scope === 'workspace' && !cwd) {
    throw new SkillInstallerError('cwd must be an existing directory for a workspace skill target');
  }

  const base = target.scope === 'global' ? home : (cwd as string);
  const targetDir = targetId === 'global-claude'
    ? resolveAgentSyncProfile('claude', home, env).targetDir
    : path.join(base, ...target.segments);
  const canonicalRoot = canonicalSkillRootFor(home);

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
    const checkRoot = isInsideOrEqual(base, targetDir) ? base : path.dirname(targetDir);
    await assertNoSymlinkComponents(checkRoot, targetDir);
    await ensureDir(targetDir);
  } catch (err) {
    targetError = describeError(err);
  }

  const manifest = targetError ? null : await readManagedManifest(targetDir).catch(() => null);
  const canonicalManifest = targetDir === canonicalRoot ? manifest : await readManagedManifest(canonicalRoot).catch(() => null);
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
  const syncEligibleNames: string[] = [];

  for (const name of names) {
    // AS-05: hard-refuse Orca 11 reserved skill names before touching disk
    if (isOrcaReservedSkillName(name)) {
      result.failed.push({ skill: name, reason: `refusing to write Orca reserved skill: ${name}` });
      continue;
    }
    if (!catalog || catalogError) {
      result.failed.push({ skill: name, reason: catalogError ?? 'bundled skills are unavailable' });
      continue;
    }
    try {
      const state = await evaluateSkillState(
        name,
        targetDir,
        manifest,
        catalog,
        isSkillLang(record.lang) ? record.lang : undefined,
        canonicalRoot,
        canonicalManifest,
      );
      if (state.status === 'symlink-blocked') {
        result.symlinkBlockedSkills.push(name);
        continue;
      }
      if (state.status === 'ready') {
        result.skippedSkills.push(name);
        syncEligibleNames.push(name);
        continue;
      }
      if (state.status === 'conflict' && !overwrite) {
        result.conflictSkills.push(name);
        continue;
      }
      if (state.status === 'outdated' && !updateOutdated) {
        result.skippedSkills.push(name);
        syncEligibleNames.push(name);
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
        syncEligibleNames.push(name);
        continue;
      }
      if (written.length === 0) lang = effectiveLang;
      written.push({ name, entry: { treeSha256: bundled.sha256, fileCount: bundled.fileCount } });
      syncEligibleNames.push(name);
      result.copiedFiles += outcome.copied;
      if (state.status === 'missing') result.copiedSkills.push(name);
      else if (state.status === 'outdated') result.updatedSkills.push(name);
      else result.overwrittenSkills.push(name);
    } catch (err) {
      result.failed.push({ skill: name, reason: describeError(err) });
    }
  }

  let projections: Record<string, ManagedSkillProjectionEntry> | undefined;
  if (targetId === 'global-shared' && catalog && !catalogError && syncEligibleNames.length > 0) {
    const requestedAgents = Array.isArray(record.syncAgents)
      ? record.syncAgents.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
      : undefined;
    const profiles = resolveUniqueAgentProfiles(requestedAgents ?? opts.installedAgents, home, env);
    const syncRes = await syncGlobalSharedProjections({
      names: syncEligibleNames,
      canonicalRoot,
      realHomeDir: home,
      profiles,
      catalog,
      overwrite,
      faultInjection: opts.faultInjection,
    });
    result.syncedAgents = syncRes.syncedAgents;
    result.backupDir = syncRes.backupDir;
    for (const c of syncRes.conflictSkills) {
      if (!result.conflictSkills.includes(c)) result.conflictSkills.push(c);
    }
    for (const b of syncRes.symlinkBlockedSkills) {
      if (!result.symlinkBlockedSkills.includes(b)) result.symlinkBlockedSkills.push(b);
    }
    result.failed.push(...syncRes.failed);
    if (Object.keys(syncRes.projections).length > 0) {
      projections = syncRes.projections;
    }
  }

  result.lang = lang;
  const shouldWriteManifest = (written.length > 0 || (projections && Object.keys(projections).length > 0)) && catalog && !catalogError;
  if (shouldWriteManifest && catalog) {
    try {
      await writeManagedManifest(targetDir, manifest, written, {
        lang,
        pluginVersion: opts.pluginVersion ?? 'unknown',
        skillsVersion: catalog.version,
        ...(projections ? { projections } : {}),
      });
    } catch (err) {
      result.failed.push({ skill: MANAGED_MANIFEST_FILE, reason: describeError(err) });
    }
  }
  result.ok = result.failed.length === 0;
  return result;
}

const autoProjectionLockTails = new Map<string, Promise<unknown>>();

async function runWithGroupMutex<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const previous = autoProjectionLockTails.get(lockKey) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => task());
  autoProjectionLockTails.set(lockKey, current);
  try {
    return await current;
  } finally {
    if (autoProjectionLockTails.get(lockKey) === current) {
      autoProjectionLockTails.delete(lockKey);
    }
  }
}

async function ensureAgentSkillProjectionInner(
  opts: EnsureAgentSkillProjectionOptions,
  home: string,
  pluginRoot: string,
  profile: AgentSyncProfile,
  env: NodeJS.ProcessEnv,
): Promise<AutoSkillProjectionSummary> {
  const canonicalRoot = canonicalSkillRootFor(home);
  const catalog = await loadBundledCatalog(pluginRoot);
  const canonicalManifest = await readManagedManifest(canonicalRoot).catch(() => null);

  // Collect valid bundled skills present in canonical root `~/.agents/skills/`.
  const presentCanonicalNames: string[] = [];
  for (const name of catalog.names) {
    if (isOrcaReservedSkillName(name)) continue;
    const skillDir = path.join(canonicalRoot, name);
    const stat = await lstatOrNull(skillDir);
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) continue;
    if (await isFile(path.join(skillDir, SKILL_FILE))) {
      presentCanonicalNames.push(name);
    }
  }

  if (presentCanonicalNames.length === 0) {
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      status: 'skipped-empty-canonical',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
    };
  }

  if (profile.strategy === 'reads-canonical') {
    const shadowedPaths = profile.agentId === 'dsh'
      ? await detectDshShadowedPaths(home, presentCanonicalNames)
      : [];
    if (shadowedPaths.length > 0) {
      return {
        agentId: profile.agentId,
        strategy: profile.strategy,
        status: 'shadowed',
        linkedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
        shadowedCount: shadowedPaths.length,
      };
    }
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      status: 'up-to-date',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
    };
  }

  if (profile.strategy === 'manual-config') {
    const hermes = await inspectHermesExternalDirsConfig(home, env);
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      status: hermes.state === 'configured' ? 'up-to-date' : 'manual-config',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
      hermesConfigState: hermes.state,
    };
  }

  // `symlink` strategy (`claude`, `claude-agent-teams`, `antigravity`):
  // Auto `ensureDir` + create missing managed symlinks; NEVER delete or overwrite existing real-dir / unmanaged-symlink / non-dir.
  const parentCheckRoot = isInsideOrEqual(home, profile.targetDir) ? home : path.dirname(profile.targetDir);
  await assertNoSymlinkComponents(parentCheckRoot, profile.targetDir);
  await ensureDir(profile.targetDir);

  let linkedCount = 0;
  let conflictCount = 0;
  let symlinkBlockedCount = 0;
  let observedMode: SkillProjectionMode = 'link';
  const projectedSkills: string[] = [];

  for (const name of presentCanonicalNames) {
    const canonicalSkillDir = path.join(canonicalRoot, name);
    const destDir = path.join(profile.targetDir, name);
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir);
    if (kind === 'managed-symlink') {
      projectedSkills.push(name);
      continue;
    }
    if (kind === 'missing') {
      const { mode } = await createManagedProjectionEntry(canonicalSkillDir, profile.targetDir, name, opts.faultInjection);
      observedMode = mode;
      linkedCount += 1;
      projectedSkills.push(name);
      continue;
    }
    if (kind === 'real-dir') {
      conflictCount += 1;
      continue;
    }
    // `unmanaged-symlink` or `non-dir`
    symlinkBlockedCount += 1;
  }

  if (linkedCount > 0 && projectedSkills.length > 0) {
    const lang: SkillLang = canonicalManifest?.lang ?? 'en';
    await writeManagedManifest(canonicalRoot, canonicalManifest, [], {
      lang,
      pluginVersion: opts.pluginVersion ?? canonicalManifest?.pluginVersion ?? 'unknown',
      skillsVersion: catalog.version,
      projections: {
        [profile.groupKey]: {
          dir: profile.targetDir,
          mode: observedMode,
          skills: projectedSkills.sort(compareText),
          updatedAt: new Date().toISOString(),
        },
      },
    }).catch(() => {});
  }

  let status: AutoSkillProjectionSummary['status'];
  if (symlinkBlockedCount > 0) status = 'symlink-blocked';
  else if (conflictCount > 0) status = 'conflict';
  else if (linkedCount > 0) status = 'projected';
  else status = 'up-to-date';

  return {
    agentId: profile.agentId,
    strategy: profile.strategy,
    status,
    linkedCount,
    conflictCount,
    symlinkBlockedCount,
  };
}

/**
 * 切 Effective Agent 自动静默 Skill Projection（FS-18）：
 *   - 远端工作区或真源 `~/.agents/skills/` 为空时跳过（绝不擅自全新安装）；
 *   - `symlink` 类自动 `ensureDir` 补缺失托管软链，绝不删改存量实目录与非托管软链；
 *   - `reads-canonical`（`dsh` 等）与 `manual-config`（`hermes`）零写盘，仅只读检测；
 *   - 按 `profile.groupKey` 进程内 single-flight 互斥锁串行化，硬预算 ≤ 2,000ms，`try/catch` fail-open 绝不阻断切换或派发。
 */
export async function ensureAgentSkillProjection(
  opts: EnsureAgentSkillProjectionOptions,
): Promise<AutoSkillProjectionSummary> {
  const env = opts.env ?? process.env;
  let home: string;
  let pluginRoot: string;
  let profile: AgentSyncProfile;
  try {
    home = requireHomeDir(opts);
    pluginRoot = requirePluginRoot(opts);
    profile = resolveAgentSyncProfile(opts.agent, home, env);
  } catch (err) {
    return {
      agentId: typeof opts.agent === 'string' && opts.agent.trim() ? opts.agent.trim().toLowerCase() : 'claude',
      strategy: 'symlink',
      status: 'failed',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
      detail: describeError(err),
    };
  }

  if (opts.isRemoteWorkspace === true) {
    return {
      agentId: profile.agentId,
      strategy: profile.strategy,
      status: 'skipped-remote',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
    };
  }

  const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Math.floor(opts.timeoutMs)
    : AUTO_PROJECTION_TIMEOUT_MS;
  const lockKey = `${normalizePathForCompare(home)}::${profile.groupKey}`;

  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<AutoSkillProjectionSummary>((resolve) => {
    timer = setTimeout(() => {
      resolve({
        agentId: profile.agentId,
        strategy: profile.strategy,
        status: 'failed',
        linkedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
        detail: `auto skill projection timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);
    timer.unref?.();
  });

  try {
    const workPromise = runWithGroupMutex(lockKey, () =>
      ensureAgentSkillProjectionInner(opts, home, pluginRoot, profile, env),
    ).catch((err): AutoSkillProjectionSummary => ({
      agentId: profile.agentId,
      strategy: profile.strategy,
      status: 'failed',
      linkedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
      detail: describeError(err),
    }));
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
