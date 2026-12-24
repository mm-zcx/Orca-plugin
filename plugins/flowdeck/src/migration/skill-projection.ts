/**
 * Unified skill projection, heterogeneous legacy manifest merge, and hash-safe retired
 * skill cleanup for Orca FlowDeck v1.0 (ADR-0008 §4.3, ADR-0010 §3, spec §5.3 & §7.2).
 *
 * Strictly zero `node:child_process` imports; all writes to `~/.agents/skills/` are
 * serialized via `.flowdeck-skills.lock`; legacy `.matt-deck-skills.json` (Object) and
 * `.tar-skills.json` (Array) are merged read-only and only removable after uninstall.
 */
import crypto from 'node:crypto'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { SkillInstallStatus, SkillLang, SkillListEntry } from '../flowdeck-contract.d.ts'
import type {
  AgentEffectiveSource,
  AgentSkillReadinessData,
  AgentSyncReportItem,
  AgentSyncStrategy,
  AgentSyncSummary,
  CleanLegacySkillManifestsResult,
  FlowDeckConfigV1,
  HermesConfigState,
  InstalledSkillLocation,
  LegacyCoexistenceStatus,
  ManagedSkillEntry,
  ManagedSkillProjectionEntry,
  ManagedSkillsManifest,
  SkillProbeSource,
  SkillProjectionMode,
  SkillTargetId,
  SkillsInstallRequest,
  SkillsInstallResult,
  SkillsTargetInfo,
  SkillsTargetsData,
  WorkspaceDispatchPresetV1,
} from '../orca-types.ts'
import { atomicWriteJson, ensureDir, getErrnoCode, isENOENT } from './atomic-fs.ts'
import {
  detectLegacyCoexistence,
  LEGACY_DECK_SKILLS_MANIFEST_FILE,
  LEGACY_TAR_SKILLS_MANIFEST_FILE,
  shouldPauseBackgroundSkillSync,
  shouldPauseRetiredTarSkillCleanup,
  withSkillsWriteLock,
  type DetectCoexistenceOptions,
  type SkillsLockOptions,
} from './coexistence-guard.ts'

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
export const MAX_SKILLS_PER_REQUEST = 64
export const FLOWDECK_SKILLS_MANIFEST_FILE = '.flowdeck-skills.json'
export const FLOWDECK_MANIFEST_SCHEMA_VERSION = 1 as const
export const FLOWDECK_SKILL_BACKUPS_DIR = '.flowdeck-skill-backups'
export const MAX_DIFF_FILES = 5
export const SKILL_LANG_DIRS: Readonly<Record<SkillLang, string>> = Object.freeze({
  en: 'skills',
  zh: 'skills-zh',
})
export const OPTIONAL_SKILL_PACKS_DIR = 'skills-packs'
export const PONYTAIL_PACK_ID = 'ponytail' as const
export const PONYTAIL_PACK_DEFAULT_VERSION = 'v5.4.0'
export const PONYTAIL_INCLUDED_SKILL_NAMES: readonly string[] = Object.freeze([
  'ponytail',
  'ponytail-review',
  'ponytail-audit',
  'ponytail-debt',
])
export const PONYTAIL_EXCLUDED_SKILL_NAMES: readonly string[] = Object.freeze([
  'ponytail-task-to-pr',
  'ponytail-gain',
  'ponytail-help',
])

export const SKILL_LANG_PREF_KEY = 'flowdeck:skill-lang'
export const LEGACY_SKILL_LANG_PREF_KEY = 'matt-deck:skill-lang'

export const HERMES_CONFIG_HINT = '~/.hermes/config.yaml'
export const HERMES_CONFIG_SNIPPET = 'skills:\n  external_dirs:\n    - ~/.agents/skills'

/** Exact 11 Orca built-in reserved skill names — always hard-rejected before touching disk. */
export const ORCA_RESERVED_SKILL_NAMES: ReadonlySet<string> = Object.freeze(
  new Set([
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
  ]),
)

/** Formal retired legacy skill names (ADR-0010 §3.2). */
export const RETIRED_SKILL_NAMES: readonly string[] = Object.freeze([
  'skillopt-review',
  'team-off',
  'team-on',
  'team-role',
  'team-router',
])

const COEXISTENCE_PAUSED_TAR_RETIRED_NAMES: ReadonlySet<string> = Object.freeze(
  new Set(['team-role', 'team-router']),
)

/**
 * Known unmodified `hashTree` (`relPath + "\0" + bytes + "\0"`) SHA-256 digests (LF & CRLF)
 * for all 5 retired skills (ADR-0010 §3.2 + inherited TAR v0.3/v0.4 hashes).
 */
export const KNOWN_RETIRED_SKILL_HASHES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  'skillopt-review': Object.freeze(
    new Set([
      '1ce9a58ed14d1e93f8f5131f9ed33b2c0a5537afba0bc766c8391cd2876f3328', // v0.4.0 LF
      '900c292dabaf57647597867c684c9b2697c6a250ed9dc603eb647f22c2c0b6d6', // v0.4.0 CRLF
    ]),
  ),
  'team-on': Object.freeze(
    new Set([
      '68141013159887e9a60bba80946ac9183e233be498eeeaecd026089511928333', // v0.3.0 LF
      '2dce7f024f3ca3db06e58f4655f7df4ccb80e1183652dccdde0c80039064d151', // v0.3.0 CRLF
    ]),
  ),
  'team-off': Object.freeze(
    new Set([
      '75fa1af12b409e1e47d4ae95509f2ad22c2470c1965420cc0191fd740ca74c36', // v0.3.0 LF
      '1b3ecb4fd6f0bcb942d065ef045cd8476d6982fb618fac935a98ecf44db70c55', // v0.3.0 CRLF
    ]),
  ),
  'team-router': Object.freeze(
    new Set([
      '7f559a409c8f2cfb5826931f9e524c69e64eb3e9a59d72e4b6fe33b8dfb89d73', // v0.5.0 LF
      '7d6d41253156c8a8a290f690de6be9092596ae4e835a31343c1ab523a7a8ba5b', // v0.5.0 CRLF
    ]),
  ),
  'team-role': Object.freeze(
    new Set([
      '9df6edb5c81fa68ee40d49ed284aa145509e1f09077ac7502742eb014a8734a1', // v0.5.0 LF
      '3174c11a4f20dc17627c51dea1fa1d1a5ce2fa8d70bc80e0f0c9dc3fedc61618', // v0.5.0 CRLF
    ]),
  ),
})

const SKILL_FILE = 'SKILL.md'
const SKILL_LANGS: readonly SkillLang[] = ['en', 'zh']
const DEFAULT_PLUGIN_VERSION = '1.1.3'

interface SkillTargetDescriptor {
  id: SkillTargetId
  scope: 'global' | 'workspace'
  label: string
  segments: string[]
}

const PUBLIC_SKILL_TARGETS: ReadonlyArray<SkillTargetDescriptor> = [
  { id: 'global-shared', scope: 'global', label: 'Shared root + sync installed agents', segments: ['.agents', 'skills'] },
  { id: 'workspace-agents', scope: 'workspace', label: 'Agents (workspace)', segments: ['.agents', 'skills'] },
  { id: 'workspace-claude', scope: 'workspace', label: 'Claude (workspace)', segments: ['.claude', 'skills'] },
]

const ALL_SKILL_TARGETS: ReadonlyArray<SkillTargetDescriptor> = [
  { id: 'global-shared', scope: 'global', label: 'Shared root + sync installed agents', segments: ['.agents', 'skills'] },
  { id: 'global-claude', scope: 'global', label: 'Claude (global)', segments: ['.claude', 'skills'] },
  { id: 'global-agents', scope: 'global', label: 'Agents (global)', segments: ['.agents', 'skills'] },
  { id: 'workspace-agents', scope: 'workspace', label: 'Agents (workspace)', segments: ['.agents', 'skills'] },
  { id: 'workspace-claude', scope: 'workspace', label: 'Claude (workspace)', segments: ['.claude', 'skills'] },
]

export class SkillProjectionError extends Error {
  readonly code: string
  readonly retryable = false

  constructor(message: string, code: string = 'SKILL_PROJECTION_ERROR') {
    super(message)
    this.name = 'SkillProjectionError'
    this.code = code
  }
}

export interface AgentSyncProfile {
  agentId: string
  groupKey: string
  strategy: AgentSyncStrategy
  targetDir: string
  workspaceSegments: readonly string[]
  globalProbeSource: SkillProbeSource
  configHint?: string
  configSnippet?: string
}

export interface TreeHash {
  treeSha256: string
  fileCount: number
  files: Map<string, string>
}

export interface BundledSkillInfo {
  fileCount: number
  sha256: string
  files: Map<string, string>
  disableModelInvocation: boolean
}

export interface BundledCatalog {
  version: string
  names: string[]
  roots: Record<SkillLang, string>
  skills: Record<SkillLang, Record<string, BundledSkillInfo>>
}

export interface SkillState {
  status: SkillInstallStatus
  installedLang: SkillLang | null
  installedVersion: string | null
  diffFiles?: string[]
  diffCount?: number
}

export interface InstallFaultInjection {
  failAfterBackup?: boolean
  failAfterMigrationBackup?: boolean
  failMigrationWithExdev?: boolean
  failRetireWithExdev?: boolean
  forceCopyFallback?: boolean
}

export interface SkillProjectionOptions {
  realHomeDir: string
  pluginRoot: string
  pluginVersion?: string
  env?: NodeJS.ProcessEnv
  extraReservedNames?: Iterable<string>
  lockOptions?: SkillsLockOptions
}

export type SkillOwnership = 'bundled' | 'user-opted-in' | 'optional-pack'

export interface ExtendedManagedSkillEntry extends Omit<ManagedSkillEntry, 'ownership'> {
  ownership?: SkillOwnership
  packId?: string
}

export interface ExtendedManagedSkillsManifest extends Omit<ManagedSkillsManifest, 'skills'> {
  skills: Record<string, ExtendedManagedSkillEntry>
}

export interface OptionalSkillPackCatalog {
  packId: string
  version: string
  names: string[]
  roots: Record<SkillLang, string>
  skills: Record<SkillLang, Record<string, BundledSkillInfo>>
}

export interface OptionalSkillPackDocResult {
  packId: string
  skillName: string
  en?: string
  zh?: string
  path?: string
  pathZh?: string
}

export type WorkspacePresetLeanCodingLike = Pick<WorkspaceDispatchPresetV1, 'leanCoding'>
export type WorkspacePresetsCollection =
  | Iterable<WorkspacePresetLeanCodingLike | null | undefined>
  | Readonly<Record<string, WorkspacePresetLeanCodingLike | null | undefined>>
  | null
  | undefined

export interface SyncOptionalSkillPacksOptions extends SkillProjectionOptions {
  packId?: string
  shouldProject?: boolean
  config?: Pick<FlowDeckConfigV1, 'modules'> | null
  workspacePresets?: WorkspacePresetsCollection
  lang?: SkillLang
  installedAgents?: readonly string[]
  background?: boolean
  coexistence?: LegacyCoexistenceStatus | null
  faultInjection?: InstallFaultInjection
  now?: () => Date
}

export interface SyncOptionalSkillPacksResult {
  ok: boolean
  packId: string
  projected: boolean
  lang: SkillLang
  copiedSkills: string[]
  updatedSkills: string[]
  skippedSkills: string[]
  skippedUnmanaged: string[]
  symlinkBlockedSkills: string[]
  removedSkills: string[]
  removedSymlinks: string[]
  preservedUserModified: string[]
  syncedAgents: AgentSyncReportItem[]
  failed: Array<{ skill: string; reason: string }>
  skippedDueToCoexistence?: boolean
}

export interface InstallSkillsOptions extends SkillProjectionOptions {
  installedAgents?: readonly string[]
  background?: boolean
  coexistence?: LegacyCoexistenceStatus | null
  retireLegacy?: boolean
  optionalPacks?: {
    packId?: string
    shouldProject?: boolean
    config?: Pick<FlowDeckConfigV1, 'modules'> | null
    workspacePresets?: WorkspacePresetsCollection
  }
  faultInjection?: InstallFaultInjection
}

export interface ListSkillTargetsOptions extends SkillProjectionOptions {
  cwd?: string | null
  skillNames?: readonly string[]
  defaultAgent?: string | null
  installedAgents?: readonly string[]
  lang?: SkillLang
}

export interface ListSkillStatusesOptions extends SkillProjectionOptions {
  cwd?: string | null
  lang?: SkillLang
  targetId?: SkillTargetId
  agent?: string
  installedAgents?: readonly string[]
}

export interface InspectAgentSkillReadinessOptions extends SkillProjectionOptions {
  agent: string
  cwd?: string | null
  defaultAgent?: string
  workspaceOverrideAgent?: string | null
  effectiveAgent?: string
  effectiveSource?: AgentEffectiveSource
  lang?: SkillLang
}

export interface EffectiveSkillLangResolution {
  readonly effectiveLang: SkillLang
  readonly evaluationLang: SkillLang | undefined
  readonly source: 'explicit' | 'pref' | 'manifest' | 'default'
}

export interface HermesExternalDirsInspection {
  readonly state: HermesConfigState
  readonly configPath: string
  readonly hermesSkillsDir: string
  readonly matchedDir?: string
}

export interface MergeLegacySkillManifestsOptions {
  realHomeDir: string
  pluginVersion?: string
  skillsVersion?: string
  lockOptions?: SkillsLockOptions
}

export interface MergeLegacySkillManifestsResult {
  mergedFromDeck: boolean
  mergedFromTar: boolean
  mergedSkillCount: number
  preservedUserEdits: string[]
  manifestPath: string
  manifest: ExtendedManagedSkillsManifest | null
}

export interface RetiredSkillActionItem {
  name: string
  status: 'retired' | 'preserved-user-edit' | 'paused-coexistence' | 'symlink-blocked' | 'failed'
  path?: string
  backupPath?: string
  removedSymlinks?: string[]
  agentBackups?: string[]
  modifiedAgentCopies?: string[]
  reason?: string
}

export interface RetireLegacySkillsOptions {
  realHomeDir: string
  installedAgents?: readonly string[]
  env?: NodeJS.ProcessEnv
  coexistence?: LegacyCoexistenceStatus | null
  coexistenceOptions?: DetectCoexistenceOptions
  extraReservedNames?: Iterable<string>
  pluginVersion?: string
  lockOptions?: SkillsLockOptions
  faultInjection?: InstallFaultInjection
  now?: () => Date
}

export interface RetireLegacySkillsResult {
  ok: boolean
  pausedForTarCoexistence: boolean
  retiredCleaned: string[]
  preservedUserEdits: string[]
  pausedSkills: string[]
  removedSymlinks: string[]
  backupDir: string | null
  items: RetiredSkillActionItem[]
  failed: Array<{ skill: string; reason: string }>
}

export interface CleanLegacyManifestsOptions {
  realHomeDir: string
  coexistence?: LegacyCoexistenceStatus | null
  coexistenceOptions?: DetectCoexistenceOptions
  lockOptions?: SkillsLockOptions
}

export interface ExtendedSkillsInstallResult extends SkillsInstallResult {
  skippedDueToCoexistence?: boolean
  optionalPacksSync?: SyncOptionalSkillPacksResult
}

type EntryKind = 'missing' | 'real-dir' | 'managed-symlink' | 'unmanaged-symlink' | 'non-dir'

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isSymlinkUnsupportedError(err: unknown): boolean {
  const code = getErrnoCode(err)
  return code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP' || code === 'EINVAL' || code === 'EROFS'
}

function normalizePathForCompare(target: string): string {
  const normalized = path.normalize(target)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isInsideOrEqual(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

function assertInside(root: string, target: string): void {
  const rel = path.relative(root, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new SkillProjectionError(`path escapes its root: ${target}`, 'PATH_ESCAPE')
  }
}

function toAbs(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'))
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.stat(target)
  } catch (err) {
    if (isENOENT(err)) return null
    throw err
  }
}

async function lstatOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.lstat(target)
  } catch (err) {
    if (isENOENT(err)) return null
    throw err
  }
}

async function isRegularFile(target: string): Promise<boolean> {
  const st = await lstatOrNull(target)
  return st !== null && st.isFile() && !st.isSymbolicLink()
}

async function isFileFollowingLink(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isFile() === true
}

async function isRealDirectory(target: string): Promise<boolean> {
  const st = await lstatOrNull(target)
  return st !== null && st.isDirectory() && !st.isSymbolicLink()
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target)
  } catch {
    return null
  }
}

async function assertNoSymlinkComponents(root: string, target: string): Promise<void> {
  if (!isInsideOrEqual(root, target)) return
  let current = root
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    if ((await lstatOrNull(current))?.isSymbolicLink()) {
      throw new SkillProjectionError(`refusing to traverse symbolic link: ${current}`, 'SYMLINK_TRAVERSAL_FORBIDDEN')
    }
  }
}

export function canonicalSkillRootFor(realHomeDir: string): string {
  return path.join(path.resolve(realHomeDir), '.agents', 'skills')
}

export function flowdeckBackupRootFor(realHomeDir: string): string {
  return path.join(canonicalSkillRootFor(realHomeDir), FLOWDECK_SKILL_BACKUPS_DIR)
}

export function isValidSkillName(name: unknown): name is string {
  return typeof name === 'string' && SKILL_NAME_PATTERN.test(name)
}

export function isOrcaReservedSkillName(name: string, extraReserved?: Iterable<string>): boolean {
  if (ORCA_RESERVED_SKILL_NAMES.has(name)) return true
  if (extraReserved) {
    for (const item of extraReserved) {
      if (item === name) return true
    }
  }
  return false
}

export function isSkillLang(value: unknown): value is SkillLang {
  return value === 'en' || value === 'zh'
}

export function isSkillTargetId(value: unknown): value is SkillTargetId {
  return ALL_SKILL_TARGETS.some((t) => t.id === value)
}

export function resolveEffectiveSkillLang(opts: {
  explicitLang?: unknown
  prefs?: Readonly<Record<string, string>> | null
  manifestLang?: unknown
}): EffectiveSkillLangResolution {
  if (isSkillLang(opts.explicitLang)) {
    return { effectiveLang: opts.explicitLang, evaluationLang: opts.explicitLang, source: 'explicit' }
  }
  const prefVal = opts.prefs?.[SKILL_LANG_PREF_KEY] ?? opts.prefs?.[LEGACY_SKILL_LANG_PREF_KEY]
  if (isSkillLang(prefVal)) {
    return { effectiveLang: prefVal, evaluationLang: prefVal, source: 'pref' }
  }
  if (isSkillLang(opts.manifestLang)) {
    return { effectiveLang: opts.manifestLang, evaluationLang: undefined, source: 'manifest' }
  }
  return { effectiveLang: 'en', evaluationLang: undefined, source: 'default' }
}

// ---------------------------------------------------------------------------
// 4-Class Agent Sync Profile Matrix
// ---------------------------------------------------------------------------

export function resolveAgentSyncProfile(
  rawAgentId: string,
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): AgentSyncProfile {
  const home = path.resolve(realHomeDir)
  const canonicalRoot = canonicalSkillRootFor(home)
  const agentId = typeof rawAgentId === 'string' && rawAgentId.trim() ? rawAgentId.trim().toLowerCase() : 'claude'

  if (agentId === 'claude' || agentId === 'claude-agent-teams') {
    const customClaudeDir = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : ''
    const targetDir = customClaudeDir ? path.join(path.resolve(customClaudeDir), 'skills') : path.join(home, '.claude', 'skills')
    return {
      agentId,
      groupKey: 'claude',
      strategy: 'symlink',
      targetDir,
      workspaceSegments: ['.claude', 'skills'],
      globalProbeSource: 'global-claude',
    }
  }

  if (agentId === 'antigravity') {
    return {
      agentId,
      groupKey: 'antigravity',
      strategy: 'symlink',
      targetDir: path.join(home, '.gemini', 'config', 'skills'),
      workspaceSegments: ['.agents', 'skills'],
      globalProbeSource: 'global-gemini',
    }
  }

  if (agentId === 'hermes') {
    const customHermesHome = typeof env.HERMES_HOME === 'string' ? env.HERMES_HOME.trim() : ''
    const targetDir = customHermesHome ? path.join(path.resolve(customHermesHome), 'skills') : path.join(home, '.hermes', 'skills')
    return {
      agentId,
      groupKey: 'hermes',
      strategy: 'manual-config',
      targetDir,
      workspaceSegments: ['.agents', 'skills'],
      globalProbeSource: 'global-agents',
      configHint: HERMES_CONFIG_HINT,
      configSnippet: HERMES_CONFIG_SNIPPET,
    }
  }

  return {
    agentId,
    groupKey: agentId,
    strategy: 'reads-canonical',
    targetDir: canonicalRoot,
    workspaceSegments: ['.agents', 'skills'],
    globalProbeSource: 'global-agents',
  }
}

/** Deduplicates installed agents by `groupKey` (`claude` + `claude-agent-teams` -> single Claude projection). */
export function resolveUniqueAgentProfiles(
  installedAgents: readonly string[] | undefined,
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): AgentSyncProfile[] {
  const input = Array.isArray(installedAgents) && installedAgents.length > 0 ? installedAgents : ['claude']
  const seen = new Set<string>()
  const profiles: AgentSyncProfile[] = []
  for (const rawId of input) {
    if (typeof rawId !== 'string' || !rawId.trim()) continue
    const profile = resolveAgentSyncProfile(rawId, realHomeDir, env)
    if (seen.has(profile.groupKey)) continue
    seen.add(profile.groupKey)
    profiles.push(profile)
  }
  if (profiles.length === 0) {
    profiles.push(resolveAgentSyncProfile('claude', realHomeDir, env))
  }
  return profiles
}

// ---------------------------------------------------------------------------
// Read-Only Hermes Config & DSH Shadow Detection
// ---------------------------------------------------------------------------

function stripYamlComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i)
    }
  }
  return line
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1').trim()
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'").trim()
    }
  }
  return trimmed
}

function parseYamlFlowList(raw: string): string[] {
  const inner = raw.trim()
  if (!inner.startsWith('[') || !inner.endsWith(']')) return []
  const body = inner.slice(1, -1)
  const items: string[] = []
  let cur = ''
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      cur += ch
    } else if (ch === '"' && !inSingle && body[i - 1] !== '\\') {
      inDouble = !inDouble
      cur += ch
    } else if (ch === ',' && !inSingle && !inDouble) {
      const val = unquoteYamlScalar(cur)
      if (val) items.push(val)
      cur = ''
    } else {
      cur += ch
    }
  }
  const last = unquoteYamlScalar(cur)
  if (last) items.push(last)
  return items
}

function extractHermesExternalDirsFromYaml(yamlText: string): string[] {
  const lines = yamlText.split(/\r?\n/)
  const dirs: string[] = []
  let skillsIndent: number | null = null
  let externalDirsIndent: number | null = null

  for (const rawLine of lines) {
    const stripped = stripYamlComment(rawLine)
    if (!stripped.trim()) continue
    const indent = stripped.length - stripped.trimStart().length
    const trimmed = stripped.trim()

    if (externalDirsIndent !== null) {
      if (indent >= externalDirsIndent && trimmed.startsWith('-')) {
        const val = unquoteYamlScalar(trimmed.slice(1))
        if (val) dirs.push(val)
        continue
      }
      externalDirsIndent = null
    }

    if (skillsIndent !== null && indent <= skillsIndent) {
      skillsIndent = null
    }

    if (skillsIndent === null) {
      const m = /^skills\s*:\s*(.*)$/.exec(trimmed)
      if (m) {
        const rest = m[1]!.trim()
        if (rest.startsWith('{') && rest.endsWith('}')) {
          const inlineMatch = /external_dirs\s*:\s*(\[[^\]]*\])/.exec(rest)
          if (inlineMatch?.[1]) dirs.push(...parseYamlFlowList(inlineMatch[1]))
        } else if (!rest) {
          skillsIndent = indent
        }
      }
      continue
    }

    const extMatch = /^external_dirs\s*:\s*(.*)$/.exec(trimmed)
    if (extMatch) {
      const rest = extMatch[1]!.trim()
      if (rest.startsWith('[')) dirs.push(...parseYamlFlowList(rest))
      else if (!rest) externalDirsIndent = indent
      else {
        const single = unquoteYamlScalar(rest)
        if (single) dirs.push(single)
      }
    }
  }
  return dirs
}

function expandHomeDirExpression(raw: string, realHomeDir: string): string {
  const home = path.resolve(realHomeDir)
  const trimmed = raw.trim()
  if (trimmed === '~' || trimmed === '$HOME' || trimmed === '${HOME}') return home
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.resolve(home, trimmed.slice(2))
  if (trimmed.startsWith('$HOME/') || trimmed.startsWith('$HOME\\')) return path.resolve(home, trimmed.slice(6))
  if (trimmed.startsWith('${HOME}/') || trimmed.startsWith('${HOME}\\')) return path.resolve(home, trimmed.slice(8))
  return path.resolve(trimmed)
}

export async function inspectHermesExternalDirsConfig(
  realHomeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HermesExternalDirsInspection> {
  const home = path.resolve(realHomeDir)
  const customHermesHome = typeof env.HERMES_HOME === 'string' ? env.HERMES_HOME.trim() : ''
  const hermesHome = customHermesHome ? path.resolve(customHermesHome) : path.join(home, '.hermes')
  const configPath = path.join(hermesHome, 'config.yaml')
  const hermesSkillsDir = path.join(hermesHome, 'skills')
  const canonicalRoot = canonicalSkillRootFor(home)
  const canonicalNorm = normalizePathForCompare(canonicalRoot)
  const canonicalReal = await realpathOrNull(canonicalRoot)
  const canonicalRealNorm = canonicalReal ? normalizePathForCompare(canonicalReal) : null

  let text: string
  try {
    text = await fs.readFile(configPath, 'utf8')
  } catch (err) {
    if (isENOENT(err)) return { state: 'not-configured', configPath, hermesSkillsDir }
    return { state: 'unreadable', configPath, hermesSkillsDir }
  }

  for (const entry of extractHermesExternalDirsFromYaml(text)) {
    const resolved = expandHomeDirExpression(entry, home)
    if (normalizePathForCompare(resolved) === canonicalNorm) {
      return { state: 'configured', configPath, hermesSkillsDir, matchedDir: resolved }
    }
    if (canonicalRealNorm) {
      const resolvedReal = await realpathOrNull(resolved)
      if (resolvedReal && normalizePathForCompare(resolvedReal) === canonicalRealNorm) {
        return { state: 'configured', configPath, hermesSkillsDir, matchedDir: resolved }
      }
    }
  }
  return { state: 'not-configured', configPath, hermesSkillsDir }
}

export async function detectDshShadowedPaths(
  realHomeDir: string,
  skillNames: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const home = path.resolve(realHomeDir)
  const rawDshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : path.join(home, '.dsh')
  const dshRoot = path.resolve(rawDshHome)
  const hits: string[] = []
  const dshSkillsDir = path.join(dshRoot, 'skills')
  if ((await statOrNull(dshSkillsDir))?.isDirectory()) {
    for (const name of skillNames) {
      if (!isValidSkillName(name)) continue
      const candidate = path.join(dshSkillsDir, name)
      if (await lstatOrNull(candidate)) hits.push(candidate)
    }
  }
  const legacyPluginDir = path.join(dshRoot, 'agent-skills', 'mattpocock')
  if (await lstatOrNull(legacyPluginDir)) hits.push(legacyPluginDir)
  return hits
}

// ---------------------------------------------------------------------------
// Tree Hashing, Frontmatter Inspection & 27-Skill Bilingual Catalog
// ---------------------------------------------------------------------------

async function scanTree(root: string): Promise<{ dirs: string[]; files: string[] }> {
  const dirs: string[] = []
  const files: string[] = []
  const walk = async (relativeDir: string): Promise<void> => {
    const absoluteDir = relativeDir ? toAbs(root, relativeDir) : root
    const entries = await fs.readdir(absoluteDir, { withFileTypes: true })
    for (const entry of entries) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      const stat = await fs.lstat(path.join(absoluteDir, entry.name))
      if (stat.isSymbolicLink()) {
        throw new SkillProjectionError(`refusing to read or copy symbolic link: ${toAbs(root, relative)}`, 'SYMLINK_TRAVERSAL_FORBIDDEN')
      }
      if (stat.isDirectory()) {
        dirs.push(relative)
        await walk(relative)
      } else if (stat.isFile()) {
        files.push(relative)
      } else {
        throw new SkillProjectionError(`refusing to read or copy special file: ${toAbs(root, relative)}`, 'SPECIAL_FILE_FORBIDDEN')
      }
    }
  }
  await walk('')
  return { dirs, files: files.sort(compareText) }
}

/** Exact repository tree hash: UTF-16 sorted regular files, `sha256(rel + "\0" + bytes + "\0")`. */
export async function hashTree(root: string): Promise<TreeHash> {
  const layout = await scanTree(root)
  const hash = crypto.createHash('sha256')
  const files = new Map<string, string>()
  for (const rel of layout.files) {
    const bytes = await fs.readFile(toAbs(root, rel))
    hash.update(rel, 'utf8')
    hash.update('\0')
    hash.update(bytes)
    hash.update('\0')
    files.set(rel, crypto.createHash('sha256').update(bytes).digest('hex'))
  }
  return { treeSha256: hash.digest('hex'), fileCount: layout.files.length, files }
}

function parseDisableModelInvocation(skillMdText: string): boolean {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMdText)
  if (!match?.[1]) return false
  return /^\s*disable-model-invocation\s*:\s*true\s*$/m.test(match[1])
}

async function readBundledVersion(enRoot: string): Promise<string> {
  try {
    return (await fs.readFile(path.join(enRoot, 'VERSION'), 'utf8')).replace(/[\r\n]+$/, '')
  } catch {
    return ''
  }
}

const catalogCache = new Map<string, Promise<BundledCatalog>>()

export function loadBundledCatalog(pluginRoot: string): Promise<BundledCatalog> {
  const resolved = path.resolve(pluginRoot)
  let pending = catalogCache.get(resolved)
  if (!pending) {
    pending = buildBundledCatalog(resolved)
    catalogCache.set(resolved, pending)
    pending.catch(() => catalogCache.delete(resolved))
  }
  return pending
}

async function buildBundledCatalog(pluginRoot: string): Promise<BundledCatalog> {
  const roots: Record<SkillLang, string> = {
    en: path.join(pluginRoot, SKILL_LANG_DIRS.en),
    zh: path.join(pluginRoot, SKILL_LANG_DIRS.zh),
  }
  const version = await readBundledVersion(roots.en)
  const names = new Set<string>()
  const skills: Record<SkillLang, Record<string, BundledSkillInfo>> = { en: {}, zh: {} }

  for (const lang of SKILL_LANGS) {
    if (!(await isRealDirectory(roots[lang]))) continue
    const entries = await fs.readdir(roots[lang], { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue
      const dir = path.join(roots[lang], entry.name)
      const skillFile = path.join(dir, SKILL_FILE)
      if (!(await isRegularFile(skillFile))) continue
      const [hashed, mdText] = await Promise.all([hashTree(dir), fs.readFile(skillFile, 'utf8')])
      skills[lang][entry.name] = {
        fileCount: hashed.fileCount,
        sha256: hashed.treeSha256,
        files: hashed.files,
        disableModelInvocation: parseDisableModelInvocation(mdText),
      }
      names.add(entry.name)
    }
  }

  return { version, names: [...names].sort(compareText), roots, skills }
}

export async function listBundledSkillNames(pluginRoot: string, lang: SkillLang = 'en'): Promise<string[]> {
  const catalog = await loadBundledCatalog(pluginRoot)
  return Object.keys(catalog.skills[lang]).sort(compareText)
}

// ---------------------------------------------------------------------------
// Managed Symlink Classification & Unified Manifest Read/Write/Merge
// ---------------------------------------------------------------------------

export async function inspectSkillEntryKind(
  destDir: string,
  canonicalSkillDir: string | null,
): Promise<EntryKind> {
  const dest = await lstatOrNull(destDir)
  if (!dest) return 'missing'
  if (dest.isSymbolicLink()) {
    if (!canonicalSkillDir) return 'unmanaged-symlink'
    if (!(await isRealDirectory(canonicalSkillDir))) return 'unmanaged-symlink'
    if (!(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) return 'unmanaged-symlink'
    const [destReal, canonicalReal] = await Promise.all([
      realpathOrNull(destDir),
      realpathOrNull(canonicalSkillDir),
    ])
    if (!destReal || !canonicalReal) return 'unmanaged-symlink'
    return normalizePathForCompare(destReal) === normalizePathForCompare(canonicalReal)
      ? 'managed-symlink'
      : 'unmanaged-symlink'
  }
  if (dest.isDirectory()) return 'real-dir'
  return 'non-dir'
}

export function parseFlowDeckSkillsManifest(raw: unknown): ExtendedManagedSkillsManifest | null {
  const record = asRecord(raw)
  if (record.schemaVersion !== FLOWDECK_MANIFEST_SCHEMA_VERSION) return null
  const pluginVersion = typeof record.pluginVersion === 'string' ? record.pluginVersion : DEFAULT_PLUGIN_VERSION
  const skillsVersion = typeof record.skillsVersion === 'string' ? record.skillsVersion : ''
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString()
  const lang: SkillLang = isSkillLang(record.lang) ? record.lang : 'en'

  const skills: Record<string, ExtendedManagedSkillEntry> = {}
  for (const [name, value] of Object.entries(asRecord(record.skills))) {
    if (!isValidSkillName(name)) continue
    const entry = asRecord(value)
    if (typeof entry.treeSha256 !== 'string' || !entry.treeSha256) continue
    const item: ExtendedManagedSkillEntry = {
      treeSha256: entry.treeSha256,
      fileCount: Number.isInteger(entry.fileCount) ? (entry.fileCount as number) : 1,
    }
    if (
      entry.ownership === 'bundled'
      || entry.ownership === 'user-opted-in'
      || entry.ownership === 'optional-pack'
    ) {
      item.ownership = entry.ownership
    }
    if (typeof entry.packId === 'string' && isValidSkillName(entry.packId)) {
      item.packId = entry.packId
    }
    if (typeof entry.version === 'string' && entry.version) item.version = entry.version
    if (isSkillLang(entry.lang)) item.lang = entry.lang
    if (entry.migratedFrom === 'deck' || entry.migratedFrom === 'tar') {
      item.migratedFrom = entry.migratedFrom
    }
    skills[name] = item
  }

  let projections: Record<string, ManagedSkillProjectionEntry> | undefined
  if (record.projections && typeof record.projections === 'object' && !Array.isArray(record.projections)) {
    const parsed: Record<string, ManagedSkillProjectionEntry> = {}
    for (const [groupKey, value] of Object.entries(asRecord(record.projections))) {
      const entry = asRecord(value)
      const mode: SkillProjectionMode | null = entry.mode === 'link' || entry.mode === 'copy' ? entry.mode : null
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
          skills: [...new Set(entry.skills.filter(isValidSkillName))].sort(compareText),
          updatedAt: entry.updatedAt,
        }
      }
    }
    if (Object.keys(parsed).length > 0) projections = parsed
  }

  return {
    schemaVersion: FLOWDECK_MANIFEST_SCHEMA_VERSION,
    pluginVersion,
    skillsVersion,
    lang,
    updatedAt,
    skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => compareText(a, b))),
    ...(projections ? { projections } : {}),
  }
}

export async function readFlowDeckSkillsManifest(targetDir: string): Promise<ExtendedManagedSkillsManifest | null> {
  const manifestPath = path.join(targetDir, FLOWDECK_SKILLS_MANIFEST_FILE)
  try {
    const text = await fs.readFile(manifestPath, 'utf8')
    return parseFlowDeckSkillsManifest(JSON.parse(text.replace(/^\uFEFF/, '')))
  } catch (err) {
    if (isENOENT(err)) return null
    return null
  }
}

interface ParsedLegacyDeckManifest {
  lang: SkillLang
  skillsVersion: string
  skills: Record<string, { treeSha256: string; fileCount: number }>
  projections: Record<string, ManagedSkillProjectionEntry>
}

interface ParsedLegacyTarManifest {
  pluginVersion: string
  skills: Record<
    string,
    { treeSha256: string; fileCount: number; ownership: 'bundled' | 'user-opted-in'; evolved: boolean; version: string }
  >
  projections: Record<string, ManagedSkillProjectionEntry>
}

async function readLegacyDeckManifestReadOnly(canonicalRoot: string): Promise<ParsedLegacyDeckManifest | null> {
  const p = path.join(canonicalRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE)
  try {
    const st = await lstatOrNull(p)
    if (!st || st.isSymbolicLink() || !st.isFile()) return null
    const raw = JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, '')) as unknown
    const rec = asRecord(raw)
    if (rec.schemaVersion !== 1) return null
    const lang: SkillLang = isSkillLang(rec.lang) ? rec.lang : 'en'
    const skillsVersion = typeof rec.skillsVersion === 'string' ? rec.skillsVersion : ''
    const skills: Record<string, { treeSha256: string; fileCount: number }> = {}
    for (const [name, val] of Object.entries(asRecord(rec.skills))) {
      const e = asRecord(val)
      if (isValidSkillName(name) && typeof e.treeSha256 === 'string' && e.treeSha256) {
        skills[name] = {
          treeSha256: e.treeSha256,
          fileCount: Number.isInteger(e.fileCount) ? (e.fileCount as number) : 1,
        }
      }
    }
    const projections: Record<string, ManagedSkillProjectionEntry> = {}
    if (rec.projections && typeof rec.projections === 'object' && !Array.isArray(rec.projections)) {
      for (const [groupKey, val] of Object.entries(asRecord(rec.projections))) {
        const e = asRecord(val)
        const dir = typeof e.dir === 'string' ? e.dir.trim() : ''
        const mode: SkillProjectionMode = e.mode === 'copy' ? 'copy' : 'link'
        if (dir && Array.isArray(e.skills)) {
          projections[groupKey.toLowerCase()] = {
            dir,
            mode,
            skills: [...new Set(e.skills.filter(isValidSkillName))].sort(compareText),
            updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : new Date().toISOString(),
          }
        }
      }
    }
    return { lang, skillsVersion, skills, projections }
  } catch {
    return null
  }
}

async function readLegacyTarManifestReadOnly(canonicalRoot: string): Promise<ParsedLegacyTarManifest | null> {
  const p = path.join(canonicalRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE)
  try {
    const st = await lstatOrNull(p)
    if (!st || st.isSymbolicLink() || !st.isFile()) return null
    const raw = JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/, '')) as unknown
    const rec = asRecord(raw)
    if (rec.schemaVersion !== 1) return null
    const pluginVersion = typeof rec.pluginVersion === 'string' ? rec.pluginVersion : '0.5.0'
    const skills: ParsedLegacyTarManifest['skills'] = {}
    for (const [name, val] of Object.entries(asRecord(rec.skills))) {
      const e = asRecord(val)
      if (isValidSkillName(name) && typeof e.treeSha256 === 'string' && e.treeSha256) {
        skills[name] = {
          treeSha256: e.treeSha256,
          fileCount: Number.isInteger(e.fileCount) ? (e.fileCount as number) : 1,
          ownership: e.ownership === 'user-opted-in' ? 'user-opted-in' : 'bundled',
          evolved: e.evolved === true,
          version: typeof e.pluginVersion === 'string' ? e.pluginVersion : pluginVersion,
        }
      }
    }
    // TAR stores `projections` as an Array of `{ groupKey, agentId, strategy, targetDir, mode, skills, updatedAt }`.
    const projections: Record<string, ManagedSkillProjectionEntry> = {}
    if (Array.isArray(rec.projections)) {
      for (const item of rec.projections) {
        const e = asRecord(item)
        const groupKey = typeof e.groupKey === 'string' && e.groupKey.trim() ? e.groupKey.trim().toLowerCase() : ''
        const dir = typeof e.targetDir === 'string' && e.targetDir.trim()
          ? e.targetDir.trim()
          : (typeof e.dir === 'string' ? e.dir.trim() : '')
        const mode: SkillProjectionMode | null = e.mode === 'link' || e.mode === 'copy' ? e.mode : null
        if (!groupKey || !dir || !mode) continue
        const existing = projections[groupKey]
        const nextSkills = Array.isArray(e.skills) ? e.skills.filter(isValidSkillName) : []
        projections[groupKey] = {
          dir,
          mode,
          skills: [...new Set([...(existing?.skills ?? []), ...nextSkills])].sort(compareText),
          updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : new Date().toISOString(),
        }
      }
    }
    return { pluginVersion, skills, projections }
  } catch {
    return null
  }
}

function mergeProjectionObjects(
  base: Readonly<Record<string, ManagedSkillProjectionEntry>> | undefined,
  incoming: Readonly<Record<string, ManagedSkillProjectionEntry>> | undefined,
  removedSkills: ReadonlySet<string> = new Set(),
): Record<string, ManagedSkillProjectionEntry> {
  const out: Record<string, ManagedSkillProjectionEntry> = {}
  for (const [key, entry] of Object.entries(base ?? {})) {
    const filtered = entry.skills.filter((s) => !removedSkills.has(s))
    if (filtered.length > 0) {
      out[key] = { ...entry, skills: [...new Set(filtered)].sort(compareText) }
    }
  }
  for (const [key, entry] of Object.entries(incoming ?? {})) {
    const prev = out[key]
    const filteredIncoming = entry.skills.filter((s) => !removedSkills.has(s))
    if (prev && normalizePathForCompare(prev.dir) === normalizePathForCompare(entry.dir)) {
      const merged = [...new Set([...prev.skills, ...filteredIncoming])].sort(compareText)
      if (merged.length > 0) {
        out[key] = { ...entry, skills: merged }
      }
    } else if (filteredIncoming.length > 0) {
      out[key] = { ...entry, skills: [...new Set(filteredIncoming)].sort(compareText) }
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => compareText(a, b)))
}

/**
 * Strictly read-only merge of heterogeneous legacy manifests:
 *   - `~/.agents/skills/.matt-deck-skills.json` (`projections`: Object)
 *   - `~/.agents/skills/.tar-skills.json` (`projections`: Array)
 * into unified Object `~/.agents/skills/.flowdeck-skills.json` (`schemaVersion: 1`, `0600`).
 * Never modifies or deletes either legacy manifest file.
 */
export async function mergeLegacySkillManifests(
  opts: MergeLegacySkillManifestsOptions,
): Promise<MergeLegacySkillManifestsResult> {
  const homeDir = path.resolve(opts.realHomeDir)
  const canonicalRoot = canonicalSkillRootFor(homeDir)
  const manifestPath = path.join(canonicalRoot, FLOWDECK_SKILLS_MANIFEST_FILE)

  const [deckManifest, tarManifest] = await Promise.all([
    readLegacyDeckManifestReadOnly(canonicalRoot),
    readLegacyTarManifestReadOnly(canonicalRoot),
  ])

  const mergedFromDeck = deckManifest !== null
  const mergedFromTar = tarManifest !== null

  if (!mergedFromDeck && !mergedFromTar) {
    const existing = await readFlowDeckSkillsManifest(canonicalRoot)
    return {
      mergedFromDeck: false,
      mergedFromTar: false,
      mergedSkillCount: Object.keys(existing?.skills ?? {}).length,
      preservedUserEdits: [],
      manifestPath,
      manifest: existing,
    }
  }

  return withSkillsWriteLock(
    canonicalRoot,
    async () => {
      const existing = await readFlowDeckSkillsManifest(canonicalRoot)
      const skills: Record<string, ExtendedManagedSkillEntry> = { ...(existing?.skills ?? {}) }

      if (deckManifest) {
        for (const [name, entry] of Object.entries(deckManifest.skills)) {
          if (skills[name]) continue
          skills[name] = {
            treeSha256: entry.treeSha256,
            fileCount: entry.fileCount,
            ownership: 'bundled',
            ...(deckManifest.skillsVersion ? { version: deckManifest.skillsVersion } : {}),
            lang: deckManifest.lang,
            migratedFrom: 'deck',
          }
        }
      }

      if (tarManifest) {
        for (const [name, entry] of Object.entries(tarManifest.skills)) {
          if (skills[name]) continue
          skills[name] = {
            treeSha256: entry.treeSha256,
            fileCount: entry.fileCount,
            ownership: entry.ownership,
            ...(entry.version ? { version: entry.version } : {}),
            migratedFrom: 'tar',
          }
        }
      }

      // Detect user-edited skills on disk whose current hash differs from merged baseline.
      const preservedUserEdits: string[] = []
      for (const [name, entry] of Object.entries(skills)) {
        const skillDir = path.join(canonicalRoot, name)
        if (!(await isRealDirectory(skillDir))) continue
        try {
          const current = await hashTree(skillDir)
          if (current.treeSha256 !== entry.treeSha256) {
            preservedUserEdits.push(name)
          }
        } catch {
          // Ignore symlink-blocked or unreadable custom entries
        }
      }
      preservedUserEdits.sort(compareText)

      let projections = mergeProjectionObjects(existing?.projections, deckManifest?.projections)
      projections = mergeProjectionObjects(projections, tarManifest?.projections)

      const mergedManifest: ExtendedManagedSkillsManifest = {
        schemaVersion: FLOWDECK_MANIFEST_SCHEMA_VERSION,
        pluginVersion: existing?.pluginVersion || opts.pluginVersion || DEFAULT_PLUGIN_VERSION,
        skillsVersion: existing?.skillsVersion || deckManifest?.skillsVersion || opts.skillsVersion || '',
        lang: existing?.lang ?? deckManifest?.lang ?? 'en',
        updatedAt: new Date().toISOString(),
        skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => compareText(a, b))),
        ...(Object.keys(projections).length > 0 ? { projections } : {}),
      }

      await atomicWriteJson(manifestPath, mergedManifest, { spaces: 2, fileMode: 0o600, dirMode: 0o700 })

      return {
        mergedFromDeck,
        mergedFromTar,
        mergedSkillCount: Object.keys(mergedManifest.skills).length,
        preservedUserEdits,
        manifestPath,
        manifest: mergedManifest,
      }
    },
    opts.lockOptions,
  )
}

/**
 * One-click cleanup of stale `.matt-deck-skills.json` / `.tar-skills.json` files.
 * Hard-refuses while either legacy plugin is still installed locally (ADR-0008 §4.3).
 */
export async function cleanLegacySkillManifests(
  opts: CleanLegacyManifestsOptions,
): Promise<CleanLegacySkillManifestsResult> {
  const homeDir = path.resolve(opts.realHomeDir)
  const canonicalRoot = canonicalSkillRootFor(homeDir)
  const coexistence =
    opts.coexistence
    ?? (await detectLegacyCoexistence({
      ...opts.coexistenceOptions,
      homeDir,
    }))

  const skippedReasons: string[] = []
  if (coexistence.legacyDeckInstalled) {
    skippedReasons.push('Legacy mattpocock-deck is still installed; uninstall it before removing legacy skill manifests.')
  }
  if (coexistence.legacyTarInstalled) {
    skippedReasons.push('Legacy team-agent-router is still installed; uninstall it before removing legacy skill manifests.')
  }
  if (skippedReasons.length > 0) {
    return { ok: false, removedPaths: [], skippedReasons }
  }

  return withSkillsWriteLock(
    canonicalRoot,
    async () => {
      const removedPaths: string[] = []
      for (const fileName of [LEGACY_DECK_SKILLS_MANIFEST_FILE, LEGACY_TAR_SKILLS_MANIFEST_FILE]) {
        const target = path.join(canonicalRoot, fileName)
        const st = await lstatOrNull(target)
        if (!st) continue
        if (st.isSymbolicLink() || !st.isFile()) {
          skippedReasons.push(`Refused to remove non-regular file: ${target}`)
          continue
        }
        await fs.unlink(target)
        removedPaths.push(target)
      }
      return { ok: true, removedPaths, skippedReasons }
    },
    opts.lockOptions,
  )
}

// ---------------------------------------------------------------------------
// Backup Allocator & Atomic Skill Copy / Symlink Creation
// ---------------------------------------------------------------------------

function formatBackupTimestamp(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

interface BackupAllocator {
  readonly dir: string | null
  nextSlot(preferredName: string): Promise<string>
}

function createBackupAllocator(realHomeDir: string, now?: () => Date): BackupAllocator {
  let runBackupDir: string | null = null
  return {
    get dir() {
      return runBackupDir
    },
    async nextSlot(preferredName: string): Promise<string> {
      if (!runBackupDir) {
        const home = path.resolve(realHomeDir)
        const canonicalRoot = canonicalSkillRootFor(home)
        await assertNoSymlinkComponents(home, canonicalRoot)
        const backupsParent = flowdeckBackupRootFor(home)
        await ensureDir(backupsParent, 0o700)
        const stamp = formatBackupTimestamp((now ?? (() => new Date()))())
        let candidate = path.join(backupsParent, stamp)
        if (await lstatOrNull(candidate)) {
          candidate = path.join(backupsParent, `${stamp}-${crypto.randomBytes(2).toString('hex')}`)
        }
        await ensureDir(candidate, 0o700)
        runBackupDir = candidate
      }
      let slot = path.join(runBackupDir, preferredName)
      if (await lstatOrNull(slot)) {
        slot = path.join(runBackupDir, `${preferredName}-${crypto.randomBytes(2).toString('hex')}`)
      }
      return slot
    },
  }
}

async function atomicRenameToBackup(
  srcPath: string,
  backupTarget: string,
  failWithExdev = false,
): Promise<void> {
  try {
    if (failWithExdev) {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    }
    await fs.rename(srcPath, backupTarget)
  } catch (err) {
    if (getErrnoCode(err) === 'EXDEV') {
      throw new SkillProjectionError(
        `cross-device rename (EXDEV) refused for ${srcPath}; original preserved without deletion`,
        'EXDEV_REFUSED',
      )
    }
    throw err
  }
}

async function copySkillTree(sourceDir: string, sourceMode: number, stagingDir: string): Promise<number> {
  const layout = await scanTree(sourceDir)
  for (const dir of layout.dirs) {
    const target = toAbs(stagingDir, dir)
    assertInside(stagingDir, target)
    await fs.mkdir(target, { recursive: true })
  }
  for (const file of layout.files) {
    const target = toAbs(stagingDir, file)
    assertInside(stagingDir, target)
    await fs.copyFile(toAbs(sourceDir, file), target)
  }
  if (process.platform !== 'win32') {
    await fs.chmod(stagingDir, sourceMode & 0o777).catch(() => {})
  }
  return layout.files.length
}

async function createManagedProjectionEntry(
  canonicalSkillDir: string,
  agentSkillsDir: string,
  skillName: string,
  faultInjection?: InstallFaultInjection,
): Promise<{ mode: SkillProjectionMode }> {
  const destDir = path.join(agentSkillsDir, skillName)
  assertInside(agentSkillsDir, destDir)

  if (faultInjection?.failAfterMigrationBackup) {
    throw new SkillProjectionError('injected failure after migration backup', 'INJECTED_FAILURE')
  }

  if (!faultInjection?.forceCopyFallback) {
    try {
      if (process.platform === 'win32') {
        await fs.symlink(path.resolve(canonicalSkillDir), destDir, 'junction')
      } else {
        const [realParent, realCanonical] = await Promise.all([
          fs.realpath(agentSkillsDir),
          fs.realpath(canonicalSkillDir),
        ])
        const rel = path.relative(realParent, realCanonical)
        await fs.symlink(rel, destDir, 'dir')
      }
      return { mode: 'link' }
    } catch (err) {
      if (!isSymlinkUnsupportedError(err)) throw err
    }
  }

  const srcStat = await lstatOrNull(canonicalSkillDir)
  if (!srcStat || !srcStat.isDirectory() || srcStat.isSymbolicLink()) {
    throw new SkillProjectionError(`canonical skill missing for copy fallback: ${canonicalSkillDir}`, 'NOT_A_REAL_SKILL_DIR')
  }
  const stagingDir = await fs.mkdtemp(path.join(agentSkillsDir, `.${skillName}.copy-`))
  try {
    await copySkillTree(canonicalSkillDir, srcStat.mode, stagingDir)
    await fs.rename(stagingDir, destDir)
    return { mode: 'copy' }
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------------------
// Hash-Safe Retired Legacy Skill Cleanup (ADR-0010 §3.2)
// ---------------------------------------------------------------------------

function isKnownUnmodifiedRetiredSkill(
  skillName: string,
  treeSha256: string,
  flowdeckManifest: ExtendedManagedSkillsManifest | ManagedSkillsManifest | null,
  tarManifest: ParsedLegacyTarManifest | null,
): boolean {
  const known = KNOWN_RETIRED_SKILL_HASHES[skillName]
  if (known?.has(treeSha256)) return true
  const tarEntry = tarManifest?.skills[skillName]
  if (tarEntry && !tarEntry.evolved && tarEntry.treeSha256 === treeSha256) return true
  const fdEntry = flowdeckManifest?.skills[skillName]
  if (fdEntry && fdEntry.migratedFrom === 'tar' && fdEntry.treeSha256 === treeSha256) return true
  return false
}

async function isDanglingManagedRetiredSymlink(
  destDir: string,
  canonicalLegacyDir: string,
): Promise<boolean> {
  try {
    const rawTarget = await fs.readlink(destDir)
    const parentReal = (await realpathOrNull(path.dirname(destDir))) ?? path.dirname(destDir)
    const resolvedTarget = path.resolve(parentReal, rawTarget)
    const canonicalParentReal =
      (await realpathOrNull(path.dirname(canonicalLegacyDir))) ?? path.dirname(canonicalLegacyDir)
    const expectedCanonical = path.join(canonicalParentReal, path.basename(canonicalLegacyDir))
    return (
      normalizePathForCompare(resolvedTarget) === normalizePathForCompare(expectedCanonical)
      || normalizePathForCompare(path.resolve(path.dirname(destDir), rawTarget))
        === normalizePathForCompare(path.resolve(canonicalLegacyDir))
    )
  } catch {
    return false
  }
}

/**
 * Hash-safe cleanup of retired legacy skills (`skillopt-review`, `team-off`, `team-on`,
 * `team-role`, `team-router`):
 * - Pauses `team-role` & `team-router` cleanup while legacy `team-agent-router` is installed.
 * - Unmodified copies (matching v0.3/v0.4/v0.5 LF/CRLF hashes or unmodified baseline) are
 *   atomically backed up and all managed symlinks (including dangling ones) unlinked -> 0 orphans.
 * - User-edited copies are preserved completely untouched.
 */
export async function retireLegacySkills(
  opts: RetireLegacySkillsOptions,
): Promise<RetireLegacySkillsResult> {
  const homeDir = path.resolve(opts.realHomeDir)
  const canonicalRoot = canonicalSkillRootFor(homeDir)
  const env = opts.env ?? process.env

  const coexistence =
    opts.coexistence
    ?? (await detectLegacyCoexistence({
      ...opts.coexistenceOptions,
      homeDir,
    }))
  const pauseTarRetired = shouldPauseRetiredTarSkillCleanup(coexistence)

  return withSkillsWriteLock(
    canonicalRoot,
    async () => {
      const [flowdeckManifest, tarManifest, deckManifest] = await Promise.all([
        readFlowDeckSkillsManifest(canonicalRoot),
        readLegacyTarManifestReadOnly(canonicalRoot),
        readLegacyDeckManifestReadOnly(canonicalRoot),
      ])

      const defaultAgents = opts.installedAgents && opts.installedAgents.length > 0
        ? opts.installedAgents
        : ['claude', 'antigravity']
      const profiles = resolveUniqueAgentProfiles(defaultAgents, homeDir, env)

      // Collect every known symlink projection directory (from installed agents + manifests) so zero orphan symlinks remain.
      const candidateDirs = new Map<string, { groupKey: string; targetDir: string }>()
      for (const p of profiles) {
        if (p.strategy === 'symlink') {
          candidateDirs.set(normalizePathForCompare(p.targetDir), { groupKey: p.groupKey, targetDir: p.targetDir })
        }
      }
      for (const [groupKey, proj] of Object.entries(flowdeckManifest?.projections ?? {})) {
        const key = normalizePathForCompare(proj.dir)
        if (!candidateDirs.has(key)) candidateDirs.set(key, { groupKey, targetDir: proj.dir })
      }
      for (const [groupKey, proj] of Object.entries(tarManifest?.projections ?? {})) {
        const key = normalizePathForCompare(proj.dir)
        if (!candidateDirs.has(key)) candidateDirs.set(key, { groupKey, targetDir: proj.dir })
      }
      for (const [groupKey, proj] of Object.entries(deckManifest?.projections ?? {})) {
        const key = normalizePathForCompare(proj.dir)
        if (!candidateDirs.has(key)) candidateDirs.set(key, { groupKey, targetDir: proj.dir })
      }

      const backupAllocator = createBackupAllocator(homeDir, opts.now)
      const items: RetiredSkillActionItem[] = []
      const retiredCleaned: string[] = []
      const preservedUserEdits: string[] = []
      const pausedSkills: string[] = []
      const allRemovedSymlinks: string[] = []
      const failed: Array<{ skill: string; reason: string }> = []
      const removedFromManifest = new Set<string>()

      for (const legacyName of RETIRED_SKILL_NAMES) {
        if (isOrcaReservedSkillName(legacyName, opts.extraReservedNames)) continue

        if (pauseTarRetired && COEXISTENCE_PAUSED_TAR_RETIRED_NAMES.has(legacyName)) {
          const canonicalLegacyDir = path.join(canonicalRoot, legacyName)
          if (await lstatOrNull(canonicalLegacyDir)) {
            pausedSkills.push(legacyName)
            items.push({
              name: legacyName,
              status: 'paused-coexistence',
              path: canonicalLegacyDir,
              reason: 'Paused while legacy team-agent-router plugin is still installed',
            })
          }
          continue
        }

        const canonicalLegacyDir = path.join(canonicalRoot, legacyName)
        const canonicalStat = await lstatOrNull(canonicalLegacyDir)

        if (canonicalStat) {
          if (canonicalStat.isSymbolicLink() || !canonicalStat.isDirectory()) {
            items.push({ name: legacyName, status: 'symlink-blocked', path: canonicalLegacyDir })
            continue
          }

          let hashed: TreeHash
          try {
            hashed = await hashTree(canonicalLegacyDir)
          } catch (err) {
            preservedUserEdits.push(legacyName)
            items.push({
              name: legacyName,
              status: 'preserved-user-edit',
              path: canonicalLegacyDir,
              reason: describeError(err),
            })
            continue
          }

          if (!isKnownUnmodifiedRetiredSkill(legacyName, hashed.treeSha256, flowdeckManifest, tarManifest)) {
            preservedUserEdits.push(legacyName)
            items.push({
              name: legacyName,
              status: 'preserved-user-edit',
              path: canonicalLegacyDir,
              reason: 'User-modified retired skill preserved untouched',
            })
            continue
          }

          // Identify verified Managed Symlinks BEFORE moving canonical dir so realpath stays valid.
          const managedSymlinksToUnlink: string[] = []
          const agentRealDirsToCheck: Array<{ groupKey: string; destDir: string }> = []
          for (const { groupKey, targetDir } of candidateDirs.values()) {
            const destDir = path.join(targetDir, legacyName)
            const kind = await inspectSkillEntryKind(destDir, canonicalLegacyDir)
            if (kind === 'managed-symlink') {
              managedSymlinksToUnlink.push(destDir)
            } else if (kind === 'real-dir') {
              agentRealDirsToCheck.push({ groupKey, destDir })
            }
          }

          try {
            const backupTarget = await backupAllocator.nextSlot(`retired-${legacyName}`)
            await atomicRenameToBackup(
              canonicalLegacyDir,
              backupTarget,
              Boolean(opts.faultInjection?.failRetireWithExdev || opts.faultInjection?.failMigrationWithExdev),
            )

            const removedSymlinks: string[] = []
            for (const linkPath of managedSymlinksToUnlink) {
              await fs.unlink(linkPath).catch(() => {})
              removedSymlinks.push(linkPath)
              allRemovedSymlinks.push(linkPath)
            }

            const agentBackups: string[] = []
            const modifiedAgentCopies: string[] = []
            for (const item of agentRealDirsToCheck) {
              try {
                const agentHash = await hashTree(item.destDir)
                if (isKnownUnmodifiedRetiredSkill(legacyName, agentHash.treeSha256, flowdeckManifest, tarManifest)) {
                  const slot = await backupAllocator.nextSlot(`retired-${item.groupKey}-${legacyName}`)
                  await atomicRenameToBackup(
                    item.destDir,
                    slot,
                    Boolean(opts.faultInjection?.failRetireWithExdev || opts.faultInjection?.failMigrationWithExdev),
                  )
                  agentBackups.push(slot)
                } else {
                  modifiedAgentCopies.push(item.destDir)
                }
              } catch {
                modifiedAgentCopies.push(item.destDir)
              }
            }

            removedFromManifest.add(legacyName)
            retiredCleaned.push(legacyName)
            items.push({
              name: legacyName,
              status: 'retired',
              path: canonicalLegacyDir,
              backupPath: backupTarget,
              removedSymlinks,
              ...(agentBackups.length > 0 ? { agentBackups } : {}),
              ...(modifiedAgentCopies.length > 0 ? { modifiedAgentCopies } : {}),
            })
          } catch (err) {
            const reason = describeError(err)
            failed.push({ skill: legacyName, reason })
            items.push({ name: legacyName, status: 'failed', path: canonicalLegacyDir, reason })
          }
          continue
        }

        // Canonical directory absent: sweep any dangling managed symlinks or unmodified agent copies.
        for (const { groupKey, targetDir } of candidateDirs.values()) {
          const destDir = path.join(targetDir, legacyName)
          const st = await lstatOrNull(destDir)
          if (!st) continue

          if (st.isSymbolicLink()) {
            if (await isDanglingManagedRetiredSymlink(destDir, canonicalLegacyDir)) {
              await fs.unlink(destDir).catch(() => {})
              allRemovedSymlinks.push(destDir)
              removedFromManifest.add(legacyName)
              if (!retiredCleaned.includes(legacyName)) retiredCleaned.push(legacyName)
              items.push({
                name: legacyName,
                status: 'retired',
                path: destDir,
                removedSymlinks: [destDir],
              })
            }
            continue
          }

          if (!st.isDirectory()) continue
          try {
            const agentHash = await hashTree(destDir)
            if (isKnownUnmodifiedRetiredSkill(legacyName, agentHash.treeSha256, flowdeckManifest, tarManifest)) {
              const slot = await backupAllocator.nextSlot(`retired-${groupKey}-${legacyName}`)
              await atomicRenameToBackup(
                destDir,
                slot,
                Boolean(opts.faultInjection?.failRetireWithExdev || opts.faultInjection?.failMigrationWithExdev),
              )
              removedFromManifest.add(legacyName)
              if (!retiredCleaned.includes(legacyName)) retiredCleaned.push(legacyName)
              items.push({
                name: legacyName,
                status: 'retired',
                path: destDir,
                backupPath: slot,
                removedSymlinks: [],
              })
            } else {
              if (!preservedUserEdits.includes(legacyName)) preservedUserEdits.push(legacyName)
              items.push({
                name: legacyName,
                status: 'preserved-user-edit',
                path: destDir,
                reason: 'User-modified retired agent copy preserved untouched',
              })
            }
          } catch (err) {
            const reason = describeError(err)
            failed.push({ skill: `${groupKey}:${legacyName}`, reason })
            items.push({ name: legacyName, status: 'failed', path: destDir, reason })
          }
        }
      }

      // Prune retired skill keys from `.flowdeck-skills.json` if it exists.
      if (flowdeckManifest && removedFromManifest.size > 0) {
        const nextSkills: Record<string, ExtendedManagedSkillEntry> = {}
        for (const [k, v] of Object.entries(flowdeckManifest.skills)) {
          if (!removedFromManifest.has(k)) nextSkills[k] = v
        }
        const nextProjections = mergeProjectionObjects(flowdeckManifest.projections, undefined, removedFromManifest)
        const updatedManifest: ExtendedManagedSkillsManifest = {
          ...flowdeckManifest,
          pluginVersion: opts.pluginVersion || flowdeckManifest.pluginVersion,
          updatedAt: new Date().toISOString(),
          skills: nextSkills,
          ...(Object.keys(nextProjections).length > 0 ? { projections: nextProjections } : {}),
        }
        await atomicWriteJson(path.join(canonicalRoot, FLOWDECK_SKILLS_MANIFEST_FILE), updatedManifest, {
          spaces: 2,
          fileMode: 0o600,
          dirMode: 0o700,
        })
      }

      return {
        ok: failed.length === 0,
        pausedForTarCoexistence: pauseTarRetired,
        retiredCleaned: [...new Set(retiredCleaned)].sort(compareText),
        preservedUserEdits: [...new Set(preservedUserEdits)].sort(compareText),
        pausedSkills: [...new Set(pausedSkills)].sort(compareText),
        removedSymlinks: allRemovedSymlinks,
        backupDir: backupAllocator.dir,
        items,
        failed,
      }
    },
    opts.lockOptions,
  )
}

// ---------------------------------------------------------------------------
// 27 Bilingual Skills State Evaluation, Readiness, Listing & Installation
// ---------------------------------------------------------------------------

async function diffTrees(
  bundled: BundledSkillInfo,
  current: TreeHash,
): Promise<{ diffFiles: string[]; diffCount: number }> {
  const names = new Set([...bundled.files.keys(), ...current.files.keys()])
  const diffs = [...names].filter((rel) => bundled.files.get(rel) !== current.files.get(rel)).sort(compareText)
  return { diffFiles: diffs.slice(0, MAX_DIFF_FILES), diffCount: diffs.length }
}

function isUnmodifiedBundledHash(name: string, sha256: string, catalog: BundledCatalog): boolean {
  return catalog.skills.en[name]?.sha256 === sha256 || catalog.skills.zh[name]?.sha256 === sha256
}

function blockedState(): SkillState {
  return { status: 'symlink-blocked', installedLang: null, installedVersion: null }
}

export async function evaluateSkillState(
  name: string,
  skillsDir: string,
  manifest: ExtendedManagedSkillsManifest | ManagedSkillsManifest | null,
  catalog: BundledCatalog,
  requestedLang?: SkillLang,
  canonicalRoot?: string | null,
  canonicalManifest?: ExtendedManagedSkillsManifest | ManagedSkillsManifest | null,
): Promise<SkillState> {
  const destDir = path.join(skillsDir, name)
  const dest = await lstatOrNull(destDir)
  if (!dest) return { status: 'missing', installedLang: null, installedVersion: null }

  let evalDir = destDir
  let evalManifest = manifest

  if (dest.isSymbolicLink()) {
    const canonicalSkillDir = canonicalRoot ? path.join(canonicalRoot, name) : null
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
    if (kind !== 'managed-symlink' || !canonicalSkillDir) {
      return blockedState()
    }
    evalDir = canonicalSkillDir
    evalManifest = canonicalManifest !== undefined ? canonicalManifest : manifest
  } else if (!dest.isDirectory()) {
    return blockedState()
  }

  if (!(await isRegularFile(path.join(evalDir, SKILL_FILE)))) {
    return { status: 'conflict', installedLang: null, installedVersion: null, diffFiles: [SKILL_FILE], diffCount: 1 }
  }

  let current: TreeHash
  try {
    current = await hashTree(evalDir)
  } catch (err) {
    if (err instanceof SkillProjectionError) return blockedState()
    throw err
  }

  const entry = evalManifest?.skills[name]
  const en = catalog.skills.en[name]?.sha256
  const zh = catalog.skills.zh[name]?.sha256
  let own: SkillLang | null = null
  let installedVersion: string | null = null

  if (en !== undefined && current.treeSha256 === en) {
    own = 'en'
    installedVersion = catalog.version
  } else if (zh !== undefined && current.treeSha256 === zh) {
    own = 'zh'
    installedVersion = catalog.version
  } else if (entry && evalManifest) {
    own = entry.lang ?? evalManifest.lang
    installedVersion = entry.version ?? evalManifest.skillsVersion
  }

  const lang = requestedLang ?? own ?? 'en'
  const selected = catalog.skills[lang][name]
  const base: SkillState = { status: 'ready', installedLang: own, installedVersion }
  if (selected && current.treeSha256 === selected.sha256) return base
  if (entry && current.treeSha256 === entry.treeSha256) return { ...base, status: 'outdated' }
  const bundled = selected ?? catalog.skills.en[name] ?? catalog.skills.zh[name]
  const diff = bundled ? await diffTrees(bundled, current) : { diffFiles: [], diffCount: 0 }
  return { ...base, status: 'conflict', ...diff }
}

async function resolveExistingDir(dir: unknown): Promise<string | null> {
  if (typeof dir !== 'string' || !dir.trim()) return null
  const resolved = path.resolve(dir)
  return (await statOrNull(resolved))?.isDirectory() ? resolved : null
}

function probeCandidates(
  cwd: string | null,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Array<{ root: string; source: SkillProbeSource }> {
  const candidates: Array<{ root: string; source: SkillProbeSource }> = []
  if (cwd) {
    candidates.push(
      { root: path.join(cwd, '.claude', 'skills'), source: 'workspace-claude' },
      { root: path.join(cwd, '.agents', 'skills'), source: 'workspace-agents' },
      { root: path.join(cwd, '.agent', 'skills'), source: 'workspace-agent' },
    )
  }
  candidates.push(
    { root: resolveAgentSyncProfile('claude', home, env).targetDir, source: 'global-claude' },
    { root: canonicalSkillRootFor(home), source: 'global-agents' },
  )
  return candidates
}

export async function locateInstalledSkill(
  name: string,
  opts: { cwd?: string | null; realHomeDir: string; env?: NodeJS.ProcessEnv },
): Promise<InstalledSkillLocation | null> {
  if (!isValidSkillName(name)) {
    throw new SkillProjectionError(`invalid skill name: ${JSON.stringify(name)}`, 'INVALID_PARAMS')
  }
  const home = path.resolve(opts.realHomeDir)
  const cwd = await resolveExistingDir(opts.cwd)
  for (const candidate of probeCandidates(cwd, home, opts.env)) {
    const file = path.join(candidate.root, name, SKILL_FILE)
    if (await isFileFollowingLink(file)) {
      return { name, path: file, dir: path.dirname(file), source: candidate.source }
    }
  }
  return null
}

export function classifyAgentSkillReadinessStatus(input: {
  readonly strategy: AgentSyncStrategy
  readonly dirExists: boolean
  readonly totalCount: number
  readonly readyCount: number
  readonly missingCount: number
  readonly outdatedCount: number
  readonly conflictCount: number
  readonly symlinkBlockedCount: number
  readonly shadowedCount: number
  readonly hermesConfigState?: HermesConfigState
  readonly hermesLocalReadyCount?: number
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
        : 'needs-sync'
    }
    if (typeof input.hermesLocalReadyCount === 'number' && input.totalCount > 0 && input.hermesLocalReadyCount >= input.totalCount) {
      return 'ready'
    }
    return 'manual-config'
  }
  if (!input.dirExists && input.readyCount < input.totalCount) return 'dir-missing'
  if (input.missingCount > 0 || input.outdatedCount > 0 || input.conflictCount > 0 || input.symlinkBlockedCount > 0) {
    return 'needs-sync'
  }
  if (input.shadowedCount > 0) return 'shadowed'
  return 'ready'
}

export async function inspectAgentSkillReadiness(
  opts: InspectAgentSkillReadinessOptions,
): Promise<AgentSkillReadinessData> {
  const home = path.resolve(opts.realHomeDir)
  const env = opts.env ?? process.env
  const cwd = await resolveExistingDir(opts.cwd)
  const catalog = await loadBundledCatalog(opts.pluginRoot)
  const canonicalDir = canonicalSkillRootFor(home)
  const canonicalManifest = await readFlowDeckSkillsManifest(canonicalDir)
  const requestedLang = isSkillLang(opts.lang) ? opts.lang : undefined

  const profile = resolveAgentSyncProfile(opts.agent, home, env)
  const dirExists = (await statOrNull(profile.targetDir))?.isDirectory() === true
  const agentManifest =
    (profile.strategy === 'symlink' || profile.strategy === 'manual-config') && dirExists
      ? await readFlowDeckSkillsManifest(profile.targetDir)
      : null
  const hermesInspection =
    profile.strategy === 'manual-config' ? await inspectHermesExternalDirsConfig(home, env) : null

  let canonicalReadyCount = 0
  let readyCount = 0
  let hermesLocalReadyCount = 0
  const missingNames: string[] = []
  const outdatedNames: string[] = []
  const unmigratedNames: string[] = []
  const conflictNames: string[] = []
  const symlinkBlockedNames: string[] = []

  for (const name of catalog.names) {
    const canonicalState = await evaluateSkillState(name, canonicalDir, canonicalManifest, catalog, requestedLang)
    if (canonicalState.status === 'ready') canonicalReadyCount += 1

    if (profile.strategy === 'manual-config') {
      let effectiveState: SkillState = { status: 'missing', installedLang: null, installedVersion: null }
      let matched = false
      if (cwd) {
        const wsDir = path.join(cwd, ...profile.workspaceSegments)
        if (await lstatOrNull(path.join(wsDir, name))) {
          const wsManifest = await readFlowDeckSkillsManifest(wsDir)
          effectiveState = await evaluateSkillState(name, wsDir, wsManifest, catalog, requestedLang, canonicalDir, canonicalManifest)
          matched = true
        }
      }
      if (!matched && (await lstatOrNull(path.join(profile.targetDir, name)))) {
        effectiveState = await evaluateSkillState(name, profile.targetDir, agentManifest, catalog, requestedLang, canonicalDir, canonicalManifest)
        if (effectiveState.status === 'ready') hermesLocalReadyCount += 1
        matched = true
      }
      if (!matched && hermesInspection?.state === 'configured') {
        effectiveState = canonicalState
      }
      if (effectiveState.status === 'ready') readyCount += 1
      else if (effectiveState.status === 'missing') missingNames.push(name)
      else if (effectiveState.status === 'outdated') outdatedNames.push(name)
      else if (effectiveState.status === 'conflict') conflictNames.push(name)
      else symlinkBlockedNames.push(name)
      continue
    }

    if (profile.strategy === 'reads-canonical') {
      let effectiveState = canonicalState
      if (cwd) {
        const wsDir = path.join(cwd, ...profile.workspaceSegments)
        if (await lstatOrNull(path.join(wsDir, name))) {
          const wsManifest = await readFlowDeckSkillsManifest(wsDir)
          effectiveState = await evaluateSkillState(name, wsDir, wsManifest, catalog, requestedLang, canonicalDir, canonicalManifest)
        }
      }
      if (effectiveState.status === 'ready') readyCount += 1
      else if (effectiveState.status === 'missing') missingNames.push(name)
      else if (effectiveState.status === 'outdated') outdatedNames.push(name)
      else if (effectiveState.status === 'conflict') conflictNames.push(name)
      else symlinkBlockedNames.push(name)
      continue
    }

    const destDir = path.join(profile.targetDir, name)
    const canonicalSkillDir = path.join(canonicalDir, name)
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
    if (kind === 'managed-symlink') {
      if (canonicalState.status === 'ready') readyCount += 1
      else if (canonicalState.status === 'outdated') outdatedNames.push(name)
      else if (canonicalState.status === 'conflict') conflictNames.push(name)
      else missingNames.push(name)
    } else if (kind === 'missing') {
      missingNames.push(name)
    } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
      symlinkBlockedNames.push(name)
    } else {
      const st = await evaluateSkillState(name, profile.targetDir, agentManifest, catalog, requestedLang)
      if (st.status === 'ready') {
        readyCount += 1
        unmigratedNames.push(name)
      } else if (st.status === 'outdated') outdatedNames.push(name)
      else if (st.status === 'conflict') conflictNames.push(name)
      else symlinkBlockedNames.push(name)
    }
  }

  const shadowedPaths = profile.agentId === 'dsh' ? await detectDshShadowedPaths(home, catalog.names, env) : []
  const totalCount = catalog.names.length
  const status = classifyAgentSkillReadinessStatus({
    strategy: profile.strategy,
    dirExists,
    totalCount,
    readyCount,
    missingCount: missingNames.length,
    outdatedCount: outdatedNames.length,
    conflictCount: conflictNames.length,
    symlinkBlockedCount: symlinkBlockedNames.length,
    shadowedCount: shadowedPaths.length,
    ...(hermesInspection ? { hermesConfigState: hermesInspection.state, hermesLocalReadyCount } : {}),
  })

  const needsSync =
    profile.strategy === 'manual-config'
      ? hermesInspection?.state === 'configured'
        ? status !== 'ready'
        : canonicalReadyCount < totalCount
      : missingNames.length > 0
        || outdatedNames.length > 0
        || unmigratedNames.length > 0
        || conflictNames.length > 0
        || symlinkBlockedNames.length > 0
        || canonicalReadyCount < totalCount

  const defaultAgent = opts.defaultAgent?.trim() || 'claude'
  const workspaceOverrideAgent = opts.workspaceOverrideAgent?.trim() || null
  const effectiveAgent = opts.effectiveAgent?.trim() || workspaceOverrideAgent || defaultAgent
  const effectiveSource: AgentEffectiveSource =
    opts.effectiveSource ?? (workspaceOverrideAgent ? 'workspace-override' : 'global-default')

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
    missingCount: missingNames.length,
    outdatedCount: outdatedNames.length,
    unmigratedCount: unmigratedNames.length,
    conflictCount: conflictNames.length,
    symlinkBlockedCount: symlinkBlockedNames.length,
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
  }
}

async function inspectAgentSyncSummary(
  profile: AgentSyncProfile,
  canonicalRoot: string,
  catalog: BundledCatalog,
  canonicalManifest: ExtendedManagedSkillsManifest | ManagedSkillsManifest | null,
  realHomeDir: string,
  requestedLang?: SkillLang,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AgentSyncSummary> {
  const totalCount = catalog.names.length
  const dirExists = (await statOrNull(profile.targetDir))?.isDirectory() === true

  if (profile.strategy === 'reads-canonical') {
    let readyCount = 0
    let missingCount = 0
    let conflictCount = 0
    let symlinkBlockedCount = 0
    for (const name of catalog.names) {
      const st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang)
      if (st.status === 'ready') readyCount += 1
      else if (st.status === 'missing') missingCount += 1
      else if (st.status === 'symlink-blocked') symlinkBlockedCount += 1
      else if (st.status === 'conflict') conflictCount += 1
    }
    const shadowedPaths = profile.agentId === 'dsh' ? await detectDshShadowedPaths(realHomeDir, catalog.names, env) : []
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
    }
  }

  if (profile.strategy === 'manual-config') {
    const hermesInspection = await inspectHermesExternalDirsConfig(realHomeDir, env)
    const hermesManifest = dirExists ? await readFlowDeckSkillsManifest(profile.targetDir) : null
    let readyCount = 0
    let missingCount = 0
    let conflictCount = 0
    let symlinkBlockedCount = 0
    for (const name of catalog.names) {
      let st: SkillState
      if (await lstatOrNull(path.join(profile.targetDir, name))) {
        st = await evaluateSkillState(name, profile.targetDir, hermesManifest, catalog, requestedLang, canonicalRoot, canonicalManifest)
      } else if (hermesInspection.state === 'configured') {
        st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang)
      } else {
        st = { status: 'missing', installedLang: null, installedVersion: null }
      }
      if (st.status === 'ready') readyCount += 1
      else if (st.status === 'missing') missingCount += 1
      else if (st.status === 'symlink-blocked') symlinkBlockedCount += 1
      else if (st.status === 'conflict') conflictCount += 1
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
    }
  }

  let readyCount = 0
  let missingCount = 0
  let unmigratedCount = 0
  let conflictCount = 0
  let symlinkBlockedCount = 0
  const agentManifest = dirExists ? await readFlowDeckSkillsManifest(profile.targetDir) : null
  for (const name of catalog.names) {
    const destDir = path.join(profile.targetDir, name)
    const canonicalSkillDir = path.join(canonicalRoot, name)
    const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
    if (kind === 'managed-symlink') {
      const st = await evaluateSkillState(name, canonicalRoot, canonicalManifest, catalog, requestedLang)
      if (st.status === 'ready') readyCount += 1
      else if (st.status === 'conflict') conflictCount += 1
      else missingCount += 1
    } else if (kind === 'missing') {
      missingCount += 1
    } else if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
      symlinkBlockedCount += 1
    } else {
      try {
        const hashed = await hashTree(destDir)
        const matchesManifest = agentManifest?.skills[name]?.treeSha256 === hashed.treeSha256
        if (isUnmodifiedBundledHash(name, hashed.treeSha256, catalog) || matchesManifest) unmigratedCount += 1
        else conflictCount += 1
      } catch {
        symlinkBlockedCount += 1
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
  }
}

export async function listSkillTargets(opts: ListSkillTargetsOptions): Promise<SkillsTargetsData> {
  const home = path.resolve(opts.realHomeDir)
  const env = opts.env ?? process.env
  const cwd = await resolveExistingDir(opts.cwd)
  const catalog = await loadBundledCatalog(opts.pluginRoot)
  const skillNames = (opts.skillNames ?? catalog.names).filter(isValidSkillName)
  const canonicalRoot = canonicalSkillRootFor(home)
  const canonicalManifest = await readFlowDeckSkillsManifest(canonicalRoot)
  const agentProfiles = resolveUniqueAgentProfiles(opts.installedAgents, home, env)

  const targets: SkillsTargetInfo[] = []
  for (const target of PUBLIC_SKILL_TARGETS) {
    const base = target.scope === 'global' ? home : cwd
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
      })
      continue
    }
    const dir = path.join(base, ...target.segments)
    const exists = (await statOrNull(dir))?.isDirectory() === true
    const manifest = exists ? await readFlowDeckSkillsManifest(dir) : null
    let installedCount = 0
    let pendingCount = 0

    if (target.id === 'global-shared') {
      const symlinkProfiles = agentProfiles.filter((p) => p.strategy === 'symlink')
      for (const name of skillNames) {
        if (exists && (await isFileFollowingLink(path.join(dir, name, SKILL_FILE)))) installedCount += 1
        const st = await evaluateSkillState(name, dir, manifest, catalog, opts.lang)
        let pending = st.status !== 'ready'
        if (!pending) {
          for (const profile of symlinkProfiles) {
            const kind = await inspectSkillEntryKind(path.join(profile.targetDir, name), path.join(canonicalRoot, name))
            if (kind !== 'managed-symlink') {
              pending = true
              break
            }
          }
        }
        if (pending) pendingCount += 1
      }
      const agentStatuses = await Promise.all(
        agentProfiles.map((p) => inspectAgentSyncSummary(p, canonicalRoot, catalog, canonicalManifest, home, opts.lang, env)),
      )
      targets.push({
        id: target.id,
        scope: target.scope,
        label: target.label,
        path: dir,
        exists,
        installedCount,
        hasManifest: await isRegularFile(path.join(dir, FLOWDECK_SKILLS_MANIFEST_FILE)),
        agentStatuses,
        pendingCount,
      })
    } else {
      for (const name of skillNames) {
        if (exists && (await isFileFollowingLink(path.join(dir, name, SKILL_FILE)))) installedCount += 1
        const st = await evaluateSkillState(name, dir, manifest, catalog, opts.lang, canonicalRoot, canonicalManifest)
        if (st.status !== 'ready') pendingCount += 1
      }
      targets.push({
        id: target.id,
        scope: target.scope,
        label: target.label,
        path: dir,
        exists,
        installedCount,
        hasManifest: await isRegularFile(path.join(dir, FLOWDECK_SKILLS_MANIFEST_FILE)),
        pendingCount,
      })
    }
  }

  return { cwd, targets, defaultTargetId: 'global-shared' }
}

export async function listSkillStatuses(
  opts: ListSkillStatusesOptions,
): Promise<{ lang: SkillLang; skills: SkillListEntry[] }> {
  const home = path.resolve(opts.realHomeDir)
  const env = opts.env ?? process.env
  const cwd = await resolveExistingDir(opts.cwd)
  const catalog = await loadBundledCatalog(opts.pluginRoot)
  const canonicalRoot = canonicalSkillRootFor(home)
  const canonicalManifest = await readFlowDeckSkillsManifest(canonicalRoot)

  const targetId = opts.targetId ?? 'global-shared'
  const dir =
    targetId === 'global-shared' || targetId === 'global-agents'
      ? canonicalRoot
      : targetId === 'global-claude'
        ? resolveAgentSyncProfile('claude', home, env).targetDir
        : targetId === 'workspace-agents'
          ? (cwd ? path.join(cwd, '.agents', 'skills') : null)
          : (cwd ? path.join(cwd, '.claude', 'skills') : null)

  const source: SkillProbeSource =
    targetId === 'global-claude'
      ? 'global-claude'
      : targetId === 'workspace-claude'
        ? 'workspace-claude'
        : targetId === 'workspace-agents'
          ? 'workspace-agents'
          : 'global-agents'

  const targetManifest = dir ? await readFlowDeckSkillsManifest(dir) : null
  const symlinkProfiles =
    targetId === 'global-shared'
      ? resolveUniqueAgentProfiles(opts.installedAgents, home, env).filter((p) => p.strategy === 'symlink')
      : []

  const skills: SkillListEntry[] = []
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
      })
      continue
    }

    const state = await evaluateSkillState(name, dir, targetManifest, catalog, opts.lang, canonicalRoot, canonicalManifest)
    const skillFile = path.join(dir, name, SKILL_FILE)
    const installed = state.status !== 'missing' && (await isFileFollowingLink(skillFile))
    const pendingAgents: string[] = []
    if (targetId === 'global-shared' && symlinkProfiles.length > 0) {
      for (const profile of symlinkProfiles) {
        const kind = await inspectSkillEntryKind(path.join(profile.targetDir, name), path.join(canonicalRoot, name))
        if (kind !== 'managed-symlink') pendingAgents.push(profile.agentId)
      }
    }

    skills.push({
      name,
      installed,
      source: state.status === 'missing' ? null : source,
      path: installed ? skillFile : null,
      ...state,
      bundledVersion: catalog.version,
      ...(targetId === 'global-shared' ? { needsSync: pendingAgents.length > 0 } : {}),
      ...(pendingAgents.length > 0 ? { pendingAgents } : {}),
    })
  }

  const lang = opts.lang ?? skills.find((s) => s.installedLang !== null)?.installedLang ?? 'en'
  return { lang, skills }
}

async function installOneSkill(
  name: string,
  sourceDir: string,
  targetDir: string,
  overwrite: boolean,
  faultInjection?: InstallFaultInjection,
): Promise<{ copied: number } | 'skipped'> {
  const destDir = path.join(targetDir, name)
  assertInside(targetDir, destDir)

  const sourceStat = await lstatOrNull(sourceDir)
  if (!sourceStat || !sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    throw new SkillProjectionError(`skill is not bundled as a real directory: ${sourceDir}`, 'NOT_A_REAL_SKILL_DIR')
  }

  const existing = await lstatOrNull(destDir)
  if (existing) {
    if (!overwrite) return 'skipped'
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new SkillProjectionError(`refusing to overwrite symbolic link or non-directory: ${destDir}`, 'SYMLINK_TRAVERSAL_FORBIDDEN')
    }
    await scanTree(destDir)
  }

  const stagingDir = await fs.mkdtemp(path.join(targetDir, `.${name}.tmp-`))
  try {
    const copied = await copySkillTree(sourceDir, sourceStat.mode, stagingDir)
    const present = (await lstatOrNull(destDir)) !== null
    if (!present) {
      await fs.rename(stagingDir, destDir)
      return { copied }
    }
    if (!overwrite) return 'skipped'

    const backupDir = path.join(targetDir, `.${name}.bak-${crypto.randomBytes(4).toString('hex')}`)
    await fs.rename(destDir, backupDir)
    try {
      if (faultInjection?.failAfterBackup) {
        throw new SkillProjectionError('injected failure after backup swap', 'INJECTED_FAILURE')
      }
      await fs.rename(stagingDir, destDir)
    } catch (err) {
      await fs.rename(backupDir, destDir).catch(() => {})
      throw err
    }
    await fs.rm(backupDir, { recursive: true, force: true })
    return { copied }
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Installs / projects bundled bilingual skills into `global-shared` (canonical `~/.agents/skills/`
 * + 4-class Agent Managed Symlinks) or workspace-local directories.
 *
 * - Serialized under `.flowdeck-skills.lock`.
 * - Respects coexistence guard: when `opts.background === true` and legacy plugins are installed,
 *   skips silently without touching `~/.agents/skills/`.
 * - Hard-rejects all 11 Orca reserved skill names.
 */
export async function installSkills(
  req: SkillsInstallRequest,
  opts: InstallSkillsOptions,
): Promise<ExtendedSkillsInstallResult> {
  const home = path.resolve(opts.realHomeDir)
  const env = opts.env ?? process.env
  const canonicalRoot = canonicalSkillRootFor(home)

  if (!Array.isArray(req.skills) || req.skills.length === 0 || req.skills.length > MAX_SKILLS_PER_REQUEST) {
    throw new SkillProjectionError(`skills must be an array of 1..${MAX_SKILLS_PER_REQUEST} skill names`, 'INVALID_PARAMS')
  }
  const names: string[] = []
  for (const s of req.skills) {
    if (!isValidSkillName(s)) {
      throw new SkillProjectionError(`invalid skill name: ${JSON.stringify(s)}`, 'INVALID_PARAMS')
    }
    if (!names.includes(s)) names.push(s)
  }

  if (!isSkillTargetId(req.targetId)) {
    throw new SkillProjectionError(`unknown skill target: ${JSON.stringify(req.targetId)}`, 'INVALID_PARAMS')
  }
  if (req.lang !== undefined && !isSkillLang(req.lang)) {
    throw new SkillProjectionError('lang must be "en" or "zh"', 'INVALID_PARAMS')
  }

  const target = ALL_SKILL_TARGETS.find((t) => t.id === req.targetId)!
  const cwd = await resolveExistingDir(req.cwd)
  if (target.scope === 'workspace' && !cwd) {
    throw new SkillProjectionError('cwd must be an existing directory for a workspace skill target', 'INVALID_PARAMS')
  }

  const base = target.scope === 'global' ? home : (cwd as string)
  const targetDir =
    req.targetId === 'global-claude'
      ? resolveAgentSyncProfile('claude', home, env).targetDir
      : path.join(base, ...target.segments)

  // Coexistence guard: never perform unprompted background rewrites while a legacy plugin is installed.
  if (opts.background && opts.coexistence && shouldPauseBackgroundSkillSync(opts.coexistence)) {
    return {
      ok: true,
      targetId: req.targetId,
      targetDir,
      lang: req.lang ?? 'en',
      copiedSkills: [],
      updatedSkills: [],
      overwrittenSkills: [],
      skippedSkills: [...names],
      conflictSkills: [],
      symlinkBlockedSkills: [],
      copiedFiles: 0,
      failed: [],
      skippedDueToCoexistence: true,
    }
  }

  const lockRoot = target.scope === 'global' ? canonicalRoot : targetDir

  const installResult = await withSkillsWriteLock(
    lockRoot,
    async (): Promise<ExtendedSkillsInstallResult> => {
      const overwrite = req.overwrite === true
      const updateOutdated = req.updateOutdated !== false
      const result: ExtendedSkillsInstallResult = {
        ok: true,
        targetId: req.targetId,
        targetDir,
        lang: req.lang ?? 'en',
        copiedSkills: [],
        updatedSkills: [],
        overwrittenSkills: [],
        skippedSkills: [],
        conflictSkills: [],
        symlinkBlockedSkills: [],
        copiedFiles: 0,
        failed: [],
      }

      try {
        const checkRoot = isInsideOrEqual(base, targetDir) ? base : path.dirname(targetDir)
        await assertNoSymlinkComponents(checkRoot, targetDir)
        await ensureDir(targetDir)
      } catch (err) {
        for (const name of names) {
          result.failed.push({ skill: name, reason: describeError(err) })
        }
        result.ok = false
        return result
      }

      const [catalog, manifest, canonicalManifest] = await Promise.all([
        loadBundledCatalog(opts.pluginRoot),
        readFlowDeckSkillsManifest(targetDir),
        targetDir === canonicalRoot ? Promise.resolve(null) : readFlowDeckSkillsManifest(canonicalRoot),
      ])

      const effectiveCanonicalManifest = targetDir === canonicalRoot ? manifest : canonicalManifest
      let lang: SkillLang = req.lang ?? manifest?.lang ?? 'en'
      const written: Array<{ name: string; entry: ExtendedManagedSkillEntry }> = []
      const syncEligibleNames: string[] = []

      for (const name of names) {
        if (isOrcaReservedSkillName(name, opts.extraReservedNames)) {
          result.failed.push({ skill: name, reason: `refusing to write Orca reserved skill: ${name}` })
          continue
        }
        try {
          const state = await evaluateSkillState(
            name,
            targetDir,
            manifest,
            catalog,
            req.lang,
            canonicalRoot,
            effectiveCanonicalManifest,
          )
          if (state.status === 'symlink-blocked') {
            result.symlinkBlockedSkills.push(name)
            continue
          }
          if (state.status === 'ready') {
            result.skippedSkills.push(name)
            syncEligibleNames.push(name)
            continue
          }
          if (state.status === 'conflict' && !overwrite) {
            result.conflictSkills.push(name)
            continue
          }
          if (state.status === 'outdated' && !updateOutdated) {
            result.skippedSkills.push(name)
            syncEligibleNames.push(name)
            continue
          }
          const effectiveLang: SkillLang = req.lang ?? state.installedLang ?? lang
          const sourceDir = path.join(catalog.roots[effectiveLang], name)
          const bundled = catalog.skills[effectiveLang][name]
          if (!bundled) {
            throw new SkillProjectionError(`skill is not bundled as a real directory: ${sourceDir}`, 'NOT_A_REAL_SKILL_DIR')
          }

          const outcome = await installOneSkill(name, sourceDir, targetDir, state.status !== 'missing', opts.faultInjection)
          if (outcome === 'skipped') {
            result.skippedSkills.push(name)
            syncEligibleNames.push(name)
            continue
          }

          if (written.length === 0) lang = effectiveLang
          written.push({
            name,
            entry: {
              treeSha256: bundled.sha256,
              fileCount: bundled.fileCount,
              ownership: 'bundled',
              version: catalog.version,
              lang: effectiveLang,
            },
          })
          syncEligibleNames.push(name)
          result.copiedFiles += outcome.copied
          if (state.status === 'missing') result.copiedSkills.push(name)
          else if (state.status === 'outdated') result.updatedSkills.push(name)
          else result.overwrittenSkills.push(name)
        } catch (err) {
          result.failed.push({ skill: name, reason: describeError(err) })
        }
      }

      // Project into installed agents when target is `global-shared`.
      let projections: Record<string, ManagedSkillProjectionEntry> | undefined
      if (req.targetId === 'global-shared' && syncEligibleNames.length > 0) {
        const profiles = resolveUniqueAgentProfiles(req.syncAgents ?? opts.installedAgents, home, env)
        const backupAllocator = createBackupAllocator(home)
        const syncedAgents: AgentSyncReportItem[] = []
        const nextProjections: Record<string, ManagedSkillProjectionEntry> = {}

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
          }

          if (profile.strategy !== 'symlink') {
            report.skippedSkills.push(...syncEligibleNames)
            syncedAgents.push(report)
            continue
          }

          try {
            const checkRoot = isInsideOrEqual(home, profile.targetDir) ? home : path.dirname(profile.targetDir)
            await assertNoSymlinkComponents(checkRoot, profile.targetDir)
            await ensureDir(profile.targetDir)
          } catch (err) {
            const reason = describeError(err)
            for (const name of syncEligibleNames) {
              report.failed.push({ skill: name, reason })
              result.failed.push({ skill: `${profile.agentId}:${name}`, reason })
            }
            syncedAgents.push(report)
            continue
          }

          const agentManifest = await readFlowDeckSkillsManifest(profile.targetDir)
          let observedMode: SkillProjectionMode = 'link'
          const projectedSkills: string[] = []

          for (const name of syncEligibleNames) {
            const canonicalSkillDir = path.join(canonicalRoot, name)
            if (!(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) continue
            const destDir = path.join(profile.targetDir, name)
            try {
              const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
              if (kind === 'managed-symlink') {
                report.skippedSkills.push(name)
                projectedSkills.push(name)
                continue
              }
              if (kind === 'unmanaged-symlink' || kind === 'non-dir') {
                report.symlinkBlockedSkills.push(name)
                if (!result.symlinkBlockedSkills.includes(name)) result.symlinkBlockedSkills.push(name)
                continue
              }
              if (kind === 'missing') {
                const { mode } = await createManagedProjectionEntry(canonicalSkillDir, profile.targetDir, name, opts.faultInjection)
                observedMode = mode
                report.linkedSkills.push(name)
                projectedSkills.push(name)
                continue
              }

              // `real-dir`: migrate unmodified copy atomically via backup -> symlink -> rollback on failure
              let currentHash: TreeHash
              try {
                currentHash = await hashTree(destDir)
              } catch (err) {
                if (err instanceof SkillProjectionError) {
                  report.symlinkBlockedSkills.push(name)
                  if (!result.symlinkBlockedSkills.includes(name)) result.symlinkBlockedSkills.push(name)
                  continue
                }
                throw err
              }
              const unmodified =
                isUnmodifiedBundledHash(name, currentHash.treeSha256, catalog)
                || agentManifest?.skills[name]?.treeSha256 === currentHash.treeSha256
                || manifest?.skills[name]?.treeSha256 === currentHash.treeSha256

              if (!unmodified && !overwrite) {
                report.conflictSkills.push(name)
                if (!result.conflictSkills.includes(name)) result.conflictSkills.push(name)
                continue
              }

              const backupTarget = await backupAllocator.nextSlot(`migrate-${profile.groupKey}-${name}`)
              await atomicRenameToBackup(destDir, backupTarget, Boolean(opts.faultInjection?.failMigrationWithExdev))
              try {
                const { mode } = await createManagedProjectionEntry(canonicalSkillDir, profile.targetDir, name, opts.faultInjection)
                observedMode = mode
                report.migratedSkills.push(name)
                projectedSkills.push(name)
              } catch (err) {
                await fs.rename(backupTarget, destDir).catch(() => {})
                throw err
              }
            } catch (err) {
              const reason = describeError(err)
              report.failed.push({ skill: name, reason })
              result.failed.push({ skill: `${profile.agentId}:${name}`, reason })
            }
          }

          report.mode = observedMode
          syncedAgents.push(report)
          if (projectedSkills.length > 0) {
            nextProjections[profile.groupKey] = {
              dir: profile.targetDir,
              mode: observedMode,
              skills: [...new Set(projectedSkills)].sort(compareText),
              updatedAt: new Date().toISOString(),
            }
          }
        }

        result.syncedAgents = syncedAgents
        result.backupDir = backupAllocator.dir
        if (Object.keys(nextProjections).length > 0) projections = nextProjections
      }

      result.lang = lang
      if (written.length > 0 || (projections && Object.keys(projections).length > 0)) {
        const nextSkills: Record<string, ExtendedManagedSkillEntry> = {}
        const replaced = new Set(written.map((w) => w.name))
        for (const [k, v] of Object.entries(manifest?.skills ?? {})) {
          if (replaced.has(k)) continue
          if (await lstatOrNull(path.join(targetDir, k))) nextSkills[k] = v
        }
        for (const item of written) nextSkills[item.name] = item.entry

        const mergedProjections = mergeProjectionObjects(manifest?.projections, projections)
        const nextManifest: ExtendedManagedSkillsManifest = {
          schemaVersion: FLOWDECK_MANIFEST_SCHEMA_VERSION,
          pluginVersion: opts.pluginVersion ?? DEFAULT_PLUGIN_VERSION,
          skillsVersion: catalog.version,
          lang,
          updatedAt: new Date().toISOString(),
          skills: Object.fromEntries(Object.entries(nextSkills).sort(([a], [b]) => compareText(a, b))),
          ...(Object.keys(mergedProjections).length > 0 ? { projections: mergedProjections } : {}),
        }
        await atomicWriteJson(path.join(targetDir, FLOWDECK_SKILLS_MANIFEST_FILE), nextManifest, {
          spaces: 2,
          fileMode: 0o600,
          dirMode: 0o700,
        })
      }

      result.ok = result.failed.length === 0
      return result
    },
    opts.lockOptions,
  )

  if (req.targetId === 'global-shared' && opts.retireLegacy) {
    const retireRes = await retireLegacySkills({
      realHomeDir: home,
      installedAgents: req.syncAgents ?? opts.installedAgents,
      env,
      coexistence: opts.coexistence,
      extraReservedNames: opts.extraReservedNames,
      pluginVersion: opts.pluginVersion,
      lockOptions: opts.lockOptions,
      faultInjection: opts.faultInjection,
    })
    installResult.retiredCleaned = retireRes.retiredCleaned
    installResult.retiredPreservedUserEdits = retireRes.preservedUserEdits
    if (!retireRes.ok) {
      installResult.failed.push(...retireRes.failed)
      installResult.ok = false
    }
  }

  if (req.targetId === 'global-shared' && opts.optionalPacks) {
    const packRes = await syncOptionalSkillPacks({
      realHomeDir: home,
      pluginRoot: opts.pluginRoot,
      pluginVersion: opts.pluginVersion,
      env,
      packId: opts.optionalPacks.packId,
      shouldProject: opts.optionalPacks.shouldProject,
      config: opts.optionalPacks.config,
      workspacePresets: opts.optionalPacks.workspacePresets,
      lang: installResult.lang,
      installedAgents: req.syncAgents ?? opts.installedAgents,
      background: opts.background,
      coexistence: opts.coexistence,
      extraReservedNames: opts.extraReservedNames,
      lockOptions: opts.lockOptions,
      faultInjection: opts.faultInjection,
    })
    installResult.optionalPacksSync = packRes
    if (!packRes.ok) {
      installResult.failed.push(...packRes.failed)
      installResult.ok = false
    }
  }

  return installResult
}

// ---------------------------------------------------------------------------
// Optional Skill Packs: Trigger, Catalog, Doc Reader & Hash-Safe Projection (ADR-0011)
// ---------------------------------------------------------------------------

function iterateWorkspacePresets(
  workspacePresets?: WorkspacePresetsCollection,
): WorkspacePresetLeanCodingLike[] {
  if (!workspacePresets) return []
  const out: WorkspacePresetLeanCodingLike[] = []
  if (typeof (workspacePresets as Iterable<unknown>)[Symbol.iterator] === 'function') {
    for (const item of workspacePresets as Iterable<WorkspacePresetLeanCodingLike | null | undefined>) {
      if (item && typeof item === 'object') out.push(item)
    }
    return out
  }
  if (typeof workspacePresets === 'object') {
    for (const val of Object.values(workspacePresets as Record<string, WorkspacePresetLeanCodingLike | null | undefined>)) {
      if (val && typeof val === 'object') out.push(val)
    }
  }
  return out
}

/**
 * Single-workspace effective switch for an optional skill pack (ADR-0011 §1).
 * `effectiveLeanCoding(W) = workspacePreset(W)?.leanCoding ?? config.modules.leanCoding ?? false`.
 */
export function isOptionalPackEffectiveForWorkspace(
  packId: string,
  config?: Pick<FlowDeckConfigV1, 'modules'> | null,
  workspacePreset?: WorkspacePresetLeanCodingLike | null,
): boolean {
  if (packId === PONYTAIL_PACK_ID) {
    if (typeof workspacePreset?.leanCoding === 'boolean') return workspacePreset.leanCoding
    return config?.modules?.leanCoding === true
  }
  return false
}

/**
 * Global Canonical Skill Root projection trigger (ADR-0011 §3.2):
 * For `'ponytail'`: `config.modules.leanCoding === true || workspacePresets.some(p => p.leanCoding === true)`.
 */
export function shouldProjectOptionalPack(
  packId: string,
  config?: Pick<FlowDeckConfigV1, 'modules'> | null,
  workspacePresets?: WorkspacePresetsCollection,
): boolean {
  if (packId !== PONYTAIL_PACK_ID) return false
  if (config?.modules?.leanCoding === true) return true
  for (const preset of iterateWorkspacePresets(workspacePresets)) {
    if (preset.leanCoding === true) return true
  }
  return false
}

/** Convenience trigger for the Ponytail Optional Skill Pack. */
export function shouldProjectPonytailPack(
  config?: Pick<FlowDeckConfigV1, 'modules'> | null,
  workspacePresets?: WorkspacePresetsCollection,
): boolean {
  return shouldProjectOptionalPack(PONYTAIL_PACK_ID, config, workspacePresets)
}

const optionalPackCatalogCache = new Map<string, Promise<OptionalSkillPackCatalog>>()

export function loadOptionalSkillPackCatalog(
  pluginRoot: string,
  packId: string = PONYTAIL_PACK_ID,
): Promise<OptionalSkillPackCatalog> {
  if (!isValidSkillName(packId)) {
    return Promise.reject(new SkillProjectionError(`invalid optional pack id: ${JSON.stringify(packId)}`, 'INVALID_PARAMS'))
  }
  const resolved = path.resolve(pluginRoot)
  const key = `${resolved}::${packId}`
  let pending = optionalPackCatalogCache.get(key)
  if (!pending) {
    pending = buildOptionalSkillPackCatalog(resolved, packId)
    optionalPackCatalogCache.set(key, pending)
    pending.catch(() => optionalPackCatalogCache.delete(key))
  }
  return pending
}

async function buildOptionalSkillPackCatalog(
  pluginRoot: string,
  packId: string,
): Promise<OptionalSkillPackCatalog> {
  const packRoot = path.join(pluginRoot, OPTIONAL_SKILL_PACKS_DIR, packId)
  const roots: Record<SkillLang, string> = {
    en: path.join(packRoot, 'en'),
    zh: path.join(packRoot, 'zh'),
  }
  const version = packId === PONYTAIL_PACK_ID ? PONYTAIL_PACK_DEFAULT_VERSION : 'v0.0.0'
  const names = new Set<string>()
  const skills: Record<SkillLang, Record<string, BundledSkillInfo>> = { en: {}, zh: {} }

  for (const lang of SKILL_LANGS) {
    if (!(await isRealDirectory(roots[lang]))) continue
    const entries = await fs.readdir(roots[lang], { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue
      const dir = path.join(roots[lang], entry.name)
      const skillFile = path.join(dir, SKILL_FILE)
      if (!(await isRegularFile(skillFile))) continue
      const [hashed, mdText] = await Promise.all([hashTree(dir), fs.readFile(skillFile, 'utf8')])
      skills[lang][entry.name] = {
        fileCount: hashed.fileCount,
        sha256: hashed.treeSha256,
        files: hashed.files,
        disableModelInvocation: parseDisableModelInvocation(mdText),
      }
      names.add(entry.name)
    }
  }

  return { packId, version, names: [...names].sort(compareText), roots, skills }
}

/**
 * Read-only bilingual doc reader for Optional Skill Packs (consumed by `skills.readDoc` in P5).
 * Enforces strict path containment and rejects symlinks.
 */
export async function readOptionalSkillPackDoc(
  pluginRoot: string,
  packId: string,
  skillName: string,
  lang: 'en' | 'zh' | 'both' = 'both',
): Promise<OptionalSkillPackDocResult | null> {
  if (!isValidSkillName(packId) || !isValidSkillName(skillName)) return null
  const packRoot = path.resolve(pluginRoot, OPTIONAL_SKILL_PACKS_DIR, packId)
  const enFile = path.join(packRoot, 'en', skillName, SKILL_FILE)
  const zhFile = path.join(packRoot, 'zh', skillName, SKILL_FILE)
  assertInside(packRoot, enFile)
  assertInside(packRoot, zhFile)

  let enText: string | undefined
  let zhText: string | undefined
  let enPath: string | undefined
  let zhPath: string | undefined

  if (lang === 'en' || lang === 'both') {
    if (await isRegularFile(enFile)) {
      enText = await fs.readFile(enFile, 'utf8')
      enPath = enFile
    }
  }
  if (lang === 'zh' || lang === 'both') {
    if (await isRegularFile(zhFile)) {
      zhText = await fs.readFile(zhFile, 'utf8')
      zhPath = zhFile
    }
  }

  if (enText === undefined && zhText === undefined) return null
  return {
    packId,
    skillName,
    ...(enText !== undefined ? { en: enText, path: enPath } : {}),
    ...(zhText !== undefined ? { zh: zhText, pathZh: zhPath } : {}),
  }
}

async function computeCrlfTreeSha256(root: string): Promise<string | null> {
  try {
    const layout = await scanTree(root)
    const hash = crypto.createHash('sha256')
    for (const rel of layout.files) {
      const raw = await fs.readFile(toAbs(root, rel))
      const text = raw.toString('utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
      hash.update(rel, 'utf8')
      hash.update('\0')
      hash.update(Buffer.from(text, 'utf8'))
      hash.update('\0')
    }
    return hash.digest('hex')
  } catch {
    return null
  }
}

async function isUnmodifiedOptionalPackCopy(
  name: string,
  actualSha256: string,
  trackedEntry: ExtendedManagedSkillEntry | undefined,
  packCatalog: OptionalSkillPackCatalog,
): Promise<boolean> {
  if (trackedEntry && actualSha256 === trackedEntry.treeSha256) return true
  if (packCatalog.skills.en[name]?.sha256 === actualSha256) return true
  if (packCatalog.skills.zh[name]?.sha256 === actualSha256) return true
  // Also tolerate CRLF line-ending normalization of unmodified bundled pack skills
  for (const lang of SKILL_LANGS) {
    if (!packCatalog.skills[lang][name]) continue
    const crlfSha = await computeCrlfTreeSha256(path.join(packCatalog.roots[lang], name))
    if (crlfSha && crlfSha === actualSha256) return true
  }
  return false
}

/**
 * Projects or hash-safely cleans up an Optional Skill Pack (e.g. `ponytail`) in global
 * `~/.agents/skills/` and installed symlink-based agent directories under `.flowdeck-skills.lock`:
 *
 * - When `shouldProject === true`:
 *   - Copies bundled pack skills into `~/.agents/skills/`, records `ownership: 'optional-pack'`,
 *     `packId`, `version`, `lang`, `treeSha256` in `.flowdeck-skills.json`, and creates Managed Symlinks.
 *   - NEVER overwrites an unmanaged external directory/symlink (not tracked in `.flowdeck-skills.json`),
 *     recording it in `skippedUnmanaged`.
 *   - NEVER overwrites a user-modified tracked copy, recording it in `preservedUserModified`.
 * - When `shouldProject === false`:
 *   - Runs SHA-256 `hashTree` guard over entries tracked with `packId === packId`:
 *     - Unmodified managed directories + their Managed Symlinks are removed cleanly.
 *     - User-modified copies are preserved 100% untouched (returned in `preservedUserModified`)
 *       and removed from FlowDeck ownership tracking.
 *     - Unmanaged external copies are never touched.
 */
export async function syncOptionalSkillPacks(
  opts: SyncOptionalSkillPacksOptions,
): Promise<SyncOptionalSkillPacksResult> {
  const packId = opts.packId ?? PONYTAIL_PACK_ID
  if (!isValidSkillName(packId)) {
    throw new SkillProjectionError(`invalid optional pack id: ${JSON.stringify(packId)}`, 'INVALID_PARAMS')
  }

  const home = path.resolve(opts.realHomeDir)
  const env = opts.env ?? process.env
  const canonicalRoot = canonicalSkillRootFor(home)
  const shouldProject =
    typeof opts.shouldProject === 'boolean'
      ? opts.shouldProject
      : shouldProjectOptionalPack(packId, opts.config, opts.workspacePresets)

  if (opts.background && opts.coexistence && shouldPauseBackgroundSkillSync(opts.coexistence)) {
    return {
      ok: true,
      packId,
      projected: shouldProject,
      lang: opts.lang ?? 'en',
      copiedSkills: [],
      updatedSkills: [],
      skippedSkills: [],
      skippedUnmanaged: [],
      symlinkBlockedSkills: [],
      removedSkills: [],
      removedSymlinks: [],
      preservedUserModified: [],
      syncedAgents: [],
      failed: [],
      skippedDueToCoexistence: true,
    }
  }

  return withSkillsWriteLock(
    canonicalRoot,
    async (): Promise<SyncOptionalSkillPacksResult> => {
      const [packCatalog, manifest] = await Promise.all([
        loadOptionalSkillPackCatalog(opts.pluginRoot, packId),
        readFlowDeckSkillsManifest(canonicalRoot),
      ])
      const lang: SkillLang = opts.lang ?? manifest?.lang ?? 'en'

      const result: SyncOptionalSkillPacksResult = {
        ok: true,
        packId,
        projected: shouldProject,
        lang,
        copiedSkills: [],
        updatedSkills: [],
        skippedSkills: [],
        skippedUnmanaged: [],
        symlinkBlockedSkills: [],
        removedSkills: [],
        removedSymlinks: [],
        preservedUserModified: [],
        syncedAgents: [],
        failed: [],
      }

      if (shouldProject) {
        try {
          await assertNoSymlinkComponents(home, canonicalRoot)
          await ensureDir(canonicalRoot)
        } catch (err) {
          for (const name of packCatalog.names) {
            result.failed.push({ skill: name, reason: describeError(err) })
          }
          result.ok = false
          return result
        }

        const written: Array<{ name: string; entry: ExtendedManagedSkillEntry }> = []
        const syncEligibleNames: string[] = []

        for (const name of packCatalog.names) {
          if (isOrcaReservedSkillName(name, opts.extraReservedNames)) {
            result.failed.push({ skill: name, reason: `refusing to write Orca reserved skill: ${name}` })
            continue
          }
          const bundled = packCatalog.skills[lang][name] ?? packCatalog.skills.en[name]
          const effectiveLang: SkillLang = packCatalog.skills[lang][name] ? lang : 'en'
          if (!bundled) continue
          const sourceDir = path.join(packCatalog.roots[effectiveLang], name)
          const destDir = path.join(canonicalRoot, name)
          assertInside(canonicalRoot, destDir)

          try {
            const existing = await lstatOrNull(destDir)
            const trackedEntry = manifest?.skills[name]
            const isTrackedForPack =
              trackedEntry !== undefined
              && (trackedEntry.packId === packId || trackedEntry.ownership === 'optional-pack')

            if (existing) {
              if (existing.isSymbolicLink()) {
                result.skippedUnmanaged.push(name)
                continue
              }
              if (!existing.isDirectory()) {
                result.symlinkBlockedSkills.push(name)
                continue
              }
              if (!trackedEntry || !isTrackedForPack) {
                // Unmanaged external installation (or owned by another source): NEVER clobber!
                result.skippedUnmanaged.push(name)
                continue
              }

              let current: TreeHash
              try {
                current = await hashTree(destDir)
              } catch {
                result.preservedUserModified.push(name)
                continue
              }

              if (current.treeSha256 === bundled.sha256) {
                result.skippedSkills.push(name)
                syncEligibleNames.push(name)
                continue
              }

              const unmodified = await isUnmodifiedOptionalPackCopy(name, current.treeSha256, trackedEntry, packCatalog)
              if (!unmodified) {
                result.preservedUserModified.push(name)
                continue
              }

              await installOneSkill(name, sourceDir, canonicalRoot, true, opts.faultInjection)
              written.push({
                name,
                entry: {
                  treeSha256: bundled.sha256,
                  fileCount: bundled.fileCount,
                  ownership: 'optional-pack',
                  packId,
                  version: packCatalog.version,
                  lang: effectiveLang,
                },
              })
              result.updatedSkills.push(name)
              syncEligibleNames.push(name)
              continue
            }

            // Missing on disk -> fresh install
            await installOneSkill(name, sourceDir, canonicalRoot, false, opts.faultInjection)
            written.push({
              name,
              entry: {
                treeSha256: bundled.sha256,
                fileCount: bundled.fileCount,
                ownership: 'optional-pack',
                packId,
                version: packCatalog.version,
                lang: effectiveLang,
              },
            })
            result.copiedSkills.push(name)
            syncEligibleNames.push(name)
          } catch (err) {
            result.failed.push({ skill: name, reason: describeError(err) })
          }
        }

        // Create Managed Symlinks for installed symlink-based agents (never clobber unmanaged external copies)
        const nextProjections: Record<string, ManagedSkillProjectionEntry> = {}
        if (syncEligibleNames.length > 0) {
          const profiles = resolveUniqueAgentProfiles(opts.installedAgents, home, env)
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
            }

            if (profile.strategy !== 'symlink') {
              report.skippedSkills.push(...syncEligibleNames)
              result.syncedAgents.push(report)
              continue
            }

            try {
              const checkRoot = isInsideOrEqual(home, profile.targetDir) ? home : path.dirname(profile.targetDir)
              await assertNoSymlinkComponents(checkRoot, profile.targetDir)
              await ensureDir(profile.targetDir)
            } catch (err) {
              const reason = describeError(err)
              for (const name of syncEligibleNames) {
                report.failed.push({ skill: name, reason })
                result.failed.push({ skill: `${profile.agentId}:${name}`, reason })
              }
              result.syncedAgents.push(report)
              continue
            }

            let observedMode: SkillProjectionMode = 'link'
            const projectedSkills: string[] = []
            for (const name of syncEligibleNames) {
              const canonicalSkillDir = path.join(canonicalRoot, name)
              if (!(await isRegularFile(path.join(canonicalSkillDir, SKILL_FILE)))) continue
              const destDir = path.join(profile.targetDir, name)
              try {
                const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
                if (kind === 'managed-symlink') {
                  report.skippedSkills.push(name)
                  projectedSkills.push(name)
                  continue
                }
                if (kind === 'missing') {
                  const { mode } = await createManagedProjectionEntry(
                    canonicalSkillDir,
                    profile.targetDir,
                    name,
                    opts.faultInjection,
                  )
                  observedMode = mode
                  report.linkedSkills.push(name)
                  projectedSkills.push(name)
                  continue
                }
                if (kind === 'real-dir') {
                  // Unmanaged external directory inside agent dir: never silently overwrite
                  report.conflictSkills.push(name)
                  continue
                }
                report.symlinkBlockedSkills.push(name)
                if (!result.symlinkBlockedSkills.includes(name)) result.symlinkBlockedSkills.push(name)
              } catch (err) {
                const reason = describeError(err)
                report.failed.push({ skill: name, reason })
                result.failed.push({ skill: `${profile.agentId}:${name}`, reason })
              }
            }

            report.mode = observedMode
            result.syncedAgents.push(report)
            if (projectedSkills.length > 0) {
              nextProjections[profile.groupKey] = {
                dir: profile.targetDir,
                mode: observedMode,
                skills: [...new Set(projectedSkills)].sort(compareText),
                updatedAt: new Date().toISOString(),
              }
            }
          }
        }

        if (written.length > 0 || Object.keys(nextProjections).length > 0) {
          const nextSkills: Record<string, ExtendedManagedSkillEntry> = {}
          const replaced = new Set(written.map((w) => w.name))
          for (const [k, v] of Object.entries(manifest?.skills ?? {})) {
            if (replaced.has(k)) continue
            if (await lstatOrNull(path.join(canonicalRoot, k))) nextSkills[k] = v
          }
          for (const item of written) nextSkills[item.name] = item.entry

          const mergedProjections = mergeProjectionObjects(manifest?.projections, nextProjections)
          const nextManifest: ExtendedManagedSkillsManifest = {
            schemaVersion: FLOWDECK_MANIFEST_SCHEMA_VERSION,
            pluginVersion: opts.pluginVersion ?? manifest?.pluginVersion ?? DEFAULT_PLUGIN_VERSION,
            skillsVersion: manifest?.skillsVersion ?? '',
            lang: manifest?.lang ?? lang,
            updatedAt: new Date().toISOString(),
            skills: Object.fromEntries(Object.entries(nextSkills).sort(([a], [b]) => compareText(a, b))),
            ...(Object.keys(mergedProjections).length > 0 ? { projections: mergedProjections } : {}),
          }
          await atomicWriteJson(path.join(canonicalRoot, FLOWDECK_SKILLS_MANIFEST_FILE), nextManifest, {
            spaces: 2,
            fileMode: 0o600,
            dirMode: 0o700,
          })
        }

        result.ok = result.failed.length === 0
        return result
      }

      // shouldProject === false -> Hash-safe cleanup of tracked packId entries only
      if (!manifest) return result

      const trackedNames = Object.entries(manifest.skills)
        .filter(([, entry]) => entry.packId === packId)
        .map(([name]) => name)
        .sort(compareText)

      if (trackedNames.length === 0) return result

      const defaultAgents =
        opts.installedAgents && opts.installedAgents.length > 0
          ? opts.installedAgents
          : ['claude', 'antigravity']
      const profiles = resolveUniqueAgentProfiles(defaultAgents, home, env)

      const candidateDirs = new Map<string, { groupKey: string; targetDir: string }>()
      for (const p of profiles) {
        if (p.strategy === 'symlink') {
          candidateDirs.set(normalizePathForCompare(p.targetDir), { groupKey: p.groupKey, targetDir: p.targetDir })
        }
      }
      for (const [groupKey, proj] of Object.entries(manifest.projections ?? {})) {
        const key = normalizePathForCompare(proj.dir)
        if (!candidateDirs.has(key)) candidateDirs.set(key, { groupKey, targetDir: proj.dir })
      }

      const removedFromManifest = new Set<string>()
      const removedFromProjections = new Set<string>()

      for (const name of trackedNames) {
        if (isOrcaReservedSkillName(name, opts.extraReservedNames)) continue
        const entry = manifest.skills[name]
        const canonicalSkillDir = path.join(canonicalRoot, name)
        assertInside(canonicalRoot, canonicalSkillDir)
        const st = await lstatOrNull(canonicalSkillDir)

        if (!st) {
          // Canonical dir already absent: sweep dangling managed symlinks only
          for (const { targetDir } of candidateDirs.values()) {
            const destDir = path.join(targetDir, name)
            const dst = await lstatOrNull(destDir)
            if (dst?.isSymbolicLink() && (await isDanglingManagedRetiredSymlink(destDir, canonicalSkillDir))) {
              await fs.unlink(destDir).catch(() => {})
              result.removedSymlinks.push(destDir)
            }
          }
          removedFromManifest.add(name)
          removedFromProjections.add(name)
          continue
        }

        if (st.isSymbolicLink() || !st.isDirectory()) {
          result.symlinkBlockedSkills.push(name)
          continue
        }

        let hashed: TreeHash
        try {
          hashed = await hashTree(canonicalSkillDir)
        } catch {
          result.preservedUserModified.push(name)
          removedFromManifest.add(name)
          continue
        }

        const unmodified = await isUnmodifiedOptionalPackCopy(name, hashed.treeSha256, entry, packCatalog)
        if (!unmodified) {
          // User-modified copy: preserve files and symlinks 100% untouched, release FlowDeck ownership tracking
          result.preservedUserModified.push(name)
          removedFromManifest.add(name)
          continue
        }

        // Collect verified Managed Symlinks BEFORE removing canonicalSkillDir
        const managedSymlinksToUnlink: string[] = []
        const agentRealDirsToCheck: string[] = []
        for (const { targetDir } of candidateDirs.values()) {
          const destDir = path.join(targetDir, name)
          const kind = await inspectSkillEntryKind(destDir, canonicalSkillDir)
          if (kind === 'managed-symlink') {
            managedSymlinksToUnlink.push(destDir)
          } else if (kind === 'real-dir') {
            agentRealDirsToCheck.push(destDir)
          }
        }

        try {
          for (const linkPath of managedSymlinksToUnlink) {
            await fs.unlink(linkPath).catch(() => {})
            result.removedSymlinks.push(linkPath)
          }
          for (const agentDir of agentRealDirsToCheck) {
            try {
              const agentHash = await hashTree(agentDir)
              if (await isUnmodifiedOptionalPackCopy(name, agentHash.treeSha256, entry, packCatalog)) {
                await fs.rm(agentDir, { recursive: true, force: true })
              }
            } catch {
              // Preserve modified or unreadable agent copy
            }
          }
          await fs.rm(canonicalSkillDir, { recursive: true, force: true })
          result.removedSkills.push(name)
          removedFromManifest.add(name)
          removedFromProjections.add(name)
        } catch (err) {
          result.failed.push({ skill: name, reason: describeError(err) })
        }
      }

      if (removedFromManifest.size > 0) {
        const nextSkills: Record<string, ExtendedManagedSkillEntry> = {}
        for (const [k, v] of Object.entries(manifest.skills)) {
          if (!removedFromManifest.has(k)) nextSkills[k] = v
        }
        const nextProjections = mergeProjectionObjects(manifest.projections, undefined, removedFromProjections)
        const updatedManifest: ExtendedManagedSkillsManifest = {
          ...manifest,
          pluginVersion: opts.pluginVersion ?? manifest.pluginVersion,
          updatedAt: new Date().toISOString(),
          skills: nextSkills,
          ...(Object.keys(nextProjections).length > 0 ? { projections: nextProjections } : {}),
        }
        await atomicWriteJson(path.join(canonicalRoot, FLOWDECK_SKILLS_MANIFEST_FILE), updatedManifest, {
          spaces: 2,
          fileMode: 0o600,
          dirMode: 0o700,
        })
      }

      result.ok = result.failed.length === 0
      return result
    },
    opts.lockOptions,
  )
}
