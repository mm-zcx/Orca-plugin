/**
 * Zero-loss, strictly read-only dual-plugin legacy migrator for Orca FlowDeck v1.0
 * (ADR-0008 §4.1–§4.2, spec §7.1–§7.2).
 *
 * - Discovers legacy `mattpocock-deck` and `team-agent-router` data dirs via
 *   `~/.orca/{mattpocock-deck,team-agent-router}/data-dir.json` (path-escape guarded,
 *   fallback to default dirs).
 * - Anchors idempotency in `<flowdeckDataDir>/migration-state.json` (`schemaVersion: 1`, `0600`).
 * - Strictly READ-ONLY on legacy directories: NEVER modifies, renames, or deletes any byte
 *   inside legacy Deck or legacy TAR directories.
 * - Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentPolicy,
  DeliveryMode,
  FallbackHop,
  FlowDeckConfigV1,
  FlowDeckMigrationState,
  FlowDeckMigrationStatusData,
  LaunchSurface,
  LegacyCoexistenceStatus,
  LegacySourceMigrationReport,
  OverflowPolicy,
  PromptSource,
  RoleOverride,
  TrackId,
  TrackProfile,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { resolveRealHomeDir, type EnvLookup } from '../data-dir.ts'
import {
  atomicWriteJson,
  atomicWriteText,
  copyFileAtomic,
  ensureDir,
  isENOENT,
  normalizeFsKey,
} from './atomic-fs.ts'
import {
  detectLegacyCoexistence,
  LEGACY_DECK_PLUGIN_ID,
  LEGACY_TAR_PLUGIN_ID,
  resolveLegacyPluginDataDir,
  type DetectCoexistenceOptions,
  type SkillsLockOptions,
} from './coexistence-guard.ts'
import { mergeLegacySkillManifests } from './skill-projection.ts'

export const MIGRATION_SCHEMA_VERSION = 1 as const
export const MIGRATION_STATE_FILE_NAME = 'migration-state.json'

const LEGACY_DECK_WS_PREF_PREFIX = 'matt-deck:dispatch:ws:'
const LEGACY_DECK_ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:'
const LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:'
const LEGACY_DECK_LOCALE_PREF_KEY = 'matt-deck:locale'
const LEGACY_DECK_SKILL_LANG_PREF_KEY = 'matt-deck:skill-lang'

const FLOWDECK_WS_PREF_PREFIX = 'flowdeck:ws:'
const FLOWDECK_ONBOARDING_PROJECT_PREFIX = 'flowdeck:onboarding:proj:'
const FLOWDECK_ONBOARDING_WORKSPACE_PREFIX = 'flowdeck:onboarding:ws:'
const FLOWDECK_LOCALE_PREF_KEY = 'flowdeck:locale'
const FLOWDECK_SKILL_LANG_PREF_KEY = 'flowdeck:skill-lang'

/** Runtime / ephemeral entries in legacy Deck that MUST NEVER be migrated. */
export const LEGACY_DECK_SKIP_ENTRIES: readonly string[] = Object.freeze([
  'sidecar-ipc.json',
  'worker-ipc.json',
  'mcp-server.mjs',
  'data-dir.json',
  'orchestration-briefs',
  'snapshots',
  'cache',
  'host-workspace.json',
  'plans',
  'tmp',
])

/** Runtime / ephemeral entries in legacy TAR that MUST NEVER be migrated. */
export const LEGACY_TAR_SKIP_ENTRIES: readonly string[] = Object.freeze([
  'worker-ipc.json',
  'sidecar-ipc.json',
  'mcp-server.mjs',
  'data-dir.json',
  'migration-state.json',
  'tar.ndjson',
  'plans',
  'tmp',
  'sessions.v03.bak.json',
  'snapshots',
  'cache',
])

const TRACK_IDS: readonly TrackId[] = Object.freeze(['deep', 'balanced', 'execution'])
const MAX_EXTRA_FALLBACKS = 3

export interface MigrationOnboardingSummary {
  needsPostMigrationConfirmation: boolean
  deckDetected: boolean
  tarDetected: boolean
  counts: {
    workRouteFiles: number
    workspacePresets: number
    deckPlanFiles: number
    homeFiles: number
    tracksConfigured: number
    fallbackHops: number
    promptPacks: number
    activeCooldowns: number
    mergedSkillBaselines: number
    preservedUserEdits: number
  }
  prefilledDispatch: FlowDeckConfigV1['dispatch'] | null
}

export interface RunLegacyMigrationOptions {
  flowdeckDataDir: string
  homeDir?: string
  env?: EnvLookup | null
  pluginVersion?: string
  skillsVersion?: string
  now?: () => Date
  lockOptions?: SkillsLockOptions
}

export interface RunLegacyMigrationResult {
  ok: boolean
  alreadyMigrated: boolean
  state: FlowDeckMigrationState
  summary: MigrationOnboardingSummary
}

export interface GetMigrationStatusOptions {
  flowdeckDataDir: string
  homeDir?: string
  env?: EnvLookup | null
  coexistence?: LegacyCoexistenceStatus
  coexistenceOptions?: DetectCoexistenceOptions
  confirmationDismissed?: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isTrackId(value: unknown): value is TrackId {
  return value === 'deep' || value === 'balanced' || value === 'execution'
}

function isLaunchSurface(value: unknown): value is LaunchSurface {
  return value === 'auto' || value === 'chat' || value === 'terminal'
}

function isDeliveryMode(value: unknown): value is DeliveryMode {
  return value === 'auto' || value === 'new-terminal' || value === 'ticket-worktree'
}

function isOverflowPolicy(value: unknown): value is OverflowPolicy {
  return value === 'spillover' || value === 'serial'
}

function normalizeWorkspaceIsolation(value: unknown): WorkspaceIsolation | null {
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  if (lower === 'current' || lower === 'launch') return 'current'
  if (lower === 'new-child' || lower === 'worktree') return 'new-child'
  return null
}

function isPathInside(childPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath))
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

async function lstatOrNull(target: string) {
  try {
    return await fs.lstat(target)
  } catch (err) {
    if (isENOENT(err)) return null
    throw err
  }
}

async function readJsonObject(
  filePath: string,
): Promise<{ exists: boolean; ok: boolean; data: Record<string, unknown> | null; error?: string }> {
  const st = await lstatOrNull(filePath)
  if (!st) return { exists: false, ok: true, data: null }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { exists: true, ok: false, data: null, error: `Refusing non-regular file: ${filePath}` }
  }
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isPlainObject(parsed)) {
      return { exists: true, ok: false, data: null, error: 'Root JSON value must be an object' }
    }
    return { exists: true, ok: true, data: parsed }
  } catch (err) {
    return {
      exists: true,
      ok: false,
      data: null,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Normalizes a legacy `matt-deck:*` preference key into its canonical `flowdeck:*` key.
 * Unknown keys pass through untouched.
 */
export function normalizeLegacyDeckPrefKey(key: string): string {
  if (key.startsWith(LEGACY_DECK_WS_PREF_PREFIX)) {
    return FLOWDECK_WS_PREF_PREFIX + key.slice(LEGACY_DECK_WS_PREF_PREFIX.length)
  }
  if (key.startsWith(LEGACY_DECK_ONBOARDING_PROJECT_PREFIX)) {
    return FLOWDECK_ONBOARDING_PROJECT_PREFIX + key.slice(LEGACY_DECK_ONBOARDING_PROJECT_PREFIX.length)
  }
  if (key.startsWith(LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX)) {
    return FLOWDECK_ONBOARDING_WORKSPACE_PREFIX + key.slice(LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX.length)
  }
  if (key === LEGACY_DECK_LOCALE_PREF_KEY) return FLOWDECK_LOCALE_PREF_KEY
  if (key === LEGACY_DECK_SKILL_LANG_PREF_KEY) return FLOWDECK_SKILL_LANG_PREF_KEY
  return key
}

export function getMigrationStatePath(flowdeckDataDir: string): string {
  return path.join(path.resolve(flowdeckDataDir), MIGRATION_STATE_FILE_NAME)
}

export async function readMigrationState(flowdeckDataDir: string): Promise<FlowDeckMigrationState | null> {
  const res = await readJsonObject(getMigrationStatePath(flowdeckDataDir))
  if (!res.exists || !res.ok || !res.data) return null
  if (Number(res.data.schemaVersion) < MIGRATION_SCHEMA_VERSION) return null
  if (!isPlainObject(res.data.sources)) return null
  return res.data as unknown as FlowDeckMigrationState
}

/**
 * Recursively copies regular files from `srcDir` into `destDir` strictly read-only on `srcDir`.
 * Skips symlinks and special files; never overwrites an existing destination file.
 */
async function copyDirectoryReadOnly(
  srcDir: string,
  destDir: string,
  opts: { warnings: string[]; fileMode?: number; dirMode?: number; skipFiles?: ReadonlySet<string> },
): Promise<number> {
  const st = await lstatOrNull(srcDir)
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return 0

  let copiedCount = 0
  const walk = async (relDir: string): Promise<void> => {
    const absSrcDir = relDir ? path.join(srcDir, relDir) : srcDir
    const absDestDir = relDir ? path.join(destDir, relDir) : destDir
    const entries = await fs.readdir(absSrcDir, { withFileTypes: true })
    for (const entry of entries) {
      const relPath = relDir ? path.join(relDir, entry.name) : entry.name
      const posixRel = relPath.split(path.sep).join('/')
      if (opts.skipFiles?.has(posixRel)) continue

      const absSrc = path.join(absSrcDir, entry.name)
      const absDest = path.join(absDestDir, entry.name)
      const entryStat = await lstatOrNull(absSrc)
      if (!entryStat) continue

      if (entryStat.isSymbolicLink()) {
        opts.warnings.push(`Skipped symbolic link during read-only copy: ${absSrc}`)
        continue
      }
      if (entryStat.isDirectory()) {
        await ensureDir(absDest, opts.dirMode ?? 0o700)
        await walk(relPath)
        continue
      }
      if (!entryStat.isFile()) {
        opts.warnings.push(`Skipped special file during read-only copy: ${absSrc}`)
        continue
      }
      if (await lstatOrNull(absDest)) {
        continue
      }
      await copyFileAtomic(absSrc, absDest, {
        fileMode: opts.fileMode ?? 0o600,
        dirMode: opts.dirMode ?? 0o700,
      })
      copiedCount += 1
    }
  }

  await ensureDir(destDir, opts.dirMode ?? 0o700)
  await walk('')
  return copiedCount
}

/**
 * Copies `work-route/*.jsonl` read-only from legacy Deck into `<flowdeckDataDir>/work-route/`.
 * Preserves intact lines and safely drops a truncated/unparseable partial trailing line if present.
 */
async function copyWorkRouteJsonlDir(
  srcDir: string,
  destDir: string,
  warnings: string[],
): Promise<number> {
  const st = await lstatOrNull(srcDir)
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return 0

  const entries = await fs.readdir(srcDir, { withFileTypes: true })
  let copiedFiles = 0
  for (const entry of entries) {
    if (!entry.name.endsWith('.jsonl')) continue
    const absSrc = path.join(srcDir, entry.name)
    const entryStat = await lstatOrNull(absSrc)
    if (!entryStat || entryStat.isSymbolicLink() || !entryStat.isFile()) continue

    const absDest = path.join(destDir, entry.name)
    if (await lstatOrNull(absDest)) continue

    const raw = await fs.readFile(absSrc, 'utf8')
    const hadTrailingNewline = raw.endsWith('\n')
    const lines = raw.split(/\r?\n/)
    // Find last non-empty line and verify it is valid JSON (drop only a corrupt partial trailing line).
    let lastNonEmptyIdx = lines.length - 1
    while (lastNonEmptyIdx >= 0 && lines[lastNonEmptyIdx]!.trim() === '') {
      lastNonEmptyIdx -= 1
    }

    let outputText = raw
    if (lastNonEmptyIdx >= 0) {
      try {
        JSON.parse(lines[lastNonEmptyIdx]!)
      } catch {
        warnings.push(`Dropped unreadable partial trailing JSONL line in ${entry.name}`)
        const kept = lines.slice(0, lastNonEmptyIdx)
        outputText = kept.length > 0 ? `${kept.join('\n')}${hadTrailingNewline || kept.length > 0 ? '\n' : ''}` : ''
      }
    }

    await atomicWriteText(absDest, outputText, { fileMode: 0o600, dirMode: 0o700 })
    copiedFiles += 1
  }
  return copiedFiles
}

function normalizeFallbackHops(raw: unknown): FallbackHop[] {
  if (!Array.isArray(raw)) return []
  const out: FallbackHop[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    let agent = ''
    let model = 'auto'
    let effort = 'auto'
    if (typeof item === 'string') {
      agent = item.trim().toLowerCase()
    } else if (isPlainObject(item)) {
      agent = trimString(item.agent).toLowerCase()
      model = trimString(item.model) || 'auto'
      effort = trimString(item.effort) || 'auto'
    }
    if (!agent) continue
    const key = `${agent}::${model}::${effort}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ agent, model, effort })
    if (out.length >= MAX_EXTRA_FALLBACKS) break
  }
  return out
}

function createDefaultTrackProfile(): TrackProfile {
  return {
    agent: 'inherit',
    model: 'inherit',
    effort: 'inherit',
    workspaceIsolation: 'inherit',
    fallbacks: [],
  }
}

function createDefaultFlowDeckConfigV1(): FlowDeckConfigV1 {
  return {
    version: 1,
    modules: { smartRouting: true },
    dispatch: {
      agent: '',
      model: '',
      effort: '',
      launchSurface: 'auto',
      deliveryMode: 'auto',
      workspaceIsolation: 'current',
    },
    routing: {
      autoInitialized: false,
      tracks: {
        deep: createDefaultTrackProfile(),
        balanced: createDefaultTrackProfile(),
        execution: createDefaultTrackProfile(),
      },
      divisions: {},
      agents: {},
      agentPolicies: {},
      concurrency: {
        overflowPolicy: 'spillover',
        countWaitingAsActive: false,
      },
    },
    prompts: {
      fallbackMode: 'always-include',
      sources: [],
    },
  }
}

/**
 * Rewrites `snapshotDir` ONLY if it points inside `<legacyTarDir>/prompts`.
 * External paths (`mode: "link"` or unrelated snapshot paths) remain completely untouched.
 */
function rewriteTarPromptSnapshotPath(
  rawPath: string,
  legacyTarPromptsDir: string,
  flowdeckPromptsDir: string,
): { value: string; rewritten: boolean } {
  const trimmed = rawPath.trim()
  if (!trimmed) return { value: trimmed, rewritten: false }

  const resolvedLegacyPrompts = path.resolve(legacyTarPromptsDir)
  const resolvedFlowdeckPrompts = path.resolve(flowdeckPromptsDir)
  const resolvedCandidate = path.resolve(trimmed)

  if (
    normalizeFsKey(resolvedLegacyPrompts) !== normalizeFsKey(resolvedFlowdeckPrompts)
    && isPathInside(resolvedCandidate, resolvedLegacyPrompts)
  ) {
    const rel = path.relative(resolvedLegacyPrompts, resolvedCandidate)
    return {
      value: rel ? path.join(resolvedFlowdeckPrompts, rel) : resolvedFlowdeckPrompts,
      rewritten: true,
    }
  }

  return { value: trimmed, rewritten: false }
}

function normalizeAndMergeTarPromptSources(
  rawConfigSources: unknown,
  rawRegistrySources: unknown,
  legacyTarPromptsDir: string,
  flowdeckPromptsDir: string,
): { sources: PromptSource[]; rewrittenCount: number } {
  const byId = new Map<string, PromptSource>()
  const order: string[] = []
  let rewrittenCount = 0

  const ingest = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!isPlainObject(item)) continue
      const namespace = trimString(item.namespace)
      if (namespace.toLowerCase() === 'builtin') continue

      const mode: 'snapshot' | 'link' = item.mode === 'snapshot' ? 'snapshot' : 'link'
      const rawPath = trimString(item.path)
      let snapshotDir = trimString(item.snapshotDir)
      if (mode === 'snapshot' && snapshotDir) {
        const rw = rewriteTarPromptSnapshotPath(snapshotDir, legacyTarPromptsDir, flowdeckPromptsDir)
        snapshotDir = rw.value
        if (rw.rewritten) rewrittenCount += 1
      }

      const rawId = trimString(item.id)
      const fp = `${mode}|${rawPath}|${snapshotDir}|${namespace}`
      const id = rawId || crypto.createHash('sha1').update(fp).digest('hex').slice(0, 8)

      const entry: PromptSource = {
        id,
        mode,
        enabled: item.enabled !== false,
        ...(rawPath ? { path: rawPath } : {}),
        ...(snapshotDir ? { snapshotDir } : {}),
        ...(trimString(item.label) ? { label: trimString(item.label) } : {}),
        ...(namespace ? { namespace } : {}),
      }

      if (byId.has(id)) {
        const prev = byId.get(id)!
        byId.set(id, {
          ...entry,
          ...prev,
          ...(prev.snapshotDir || entry.snapshotDir ? { snapshotDir: prev.snapshotDir || entry.snapshotDir } : {}),
          ...(prev.path || entry.path ? { path: prev.path || entry.path } : {}),
          ...(prev.label || entry.label ? { label: prev.label || entry.label } : {}),
          ...(prev.namespace || entry.namespace ? { namespace: prev.namespace || entry.namespace } : {}),
        })
      } else {
        byId.set(id, entry)
        order.push(id)
      }
    }
  }

  ingest(rawConfigSources)
  ingest(rawRegistrySources)

  return {
    sources: order.map((id) => byId.get(id)!),
    rewrittenCount,
  }
}

/**
 * Pure converter transforming a legacy TAR v4/v5 `config.json` (plus optional registry sources
 * and most-recent Deck workspace preset) into unified `FlowDeckConfigV1`.
 */
export function convertLegacyTarConfigToFlowDeckV1(
  rawTarConfig: Record<string, unknown> | null,
  opts: {
    legacyTarDir: string
    flowdeckDataDir: string
    registrySources?: unknown
    recentDeckPreset?: WorkspaceDispatchPresetV1 | null
  },
): { config: FlowDeckConfigV1; rewrittenSnapshotCount: number } {
  const cfg = createDefaultFlowDeckConfigV1()
  const raw = rawTarConfig ?? {}
  const rawRouting = isPlainObject(raw.routing) ? raw.routing : {}
  const rawTracks = isPlainObject(rawRouting.tracks) ? rawRouting.tracks : {}
  const rawDivisions = isPlainObject(rawRouting.divisions) ? rawRouting.divisions : {}
  const rawAgents = isPlainObject(rawRouting.agents) ? rawRouting.agents : {}
  const rawPolicies = isPlainObject(rawRouting.agentPolicies) ? rawRouting.agentPolicies : {}
  const rawConcurrency = isPlainObject(rawRouting.concurrency) ? rawRouting.concurrency : {}
  const rawPrompts = isPlainObject(raw.prompts) ? raw.prompts : {}

  // Global dispatch defaults: TAR config takes precedence where present; Deck most-recent preset fills gaps.
  const tarDefaultAgent = trimString(rawRouting.defaultAgent)
  const tarIsolation =
    normalizeWorkspaceIsolation(raw.defaultWorkspaceIsolation)
    ?? normalizeWorkspaceIsolation(rawRouting.defaultWorkspaceIsolation)
    ?? normalizeWorkspaceIsolation(raw.defaultDispatchMode)
    ?? normalizeWorkspaceIsolation(rawRouting.defaultDispatchMode)

  const preset = opts.recentDeckPreset ?? null
  cfg.dispatch.agent = tarDefaultAgent || trimString(preset?.agent)
  cfg.dispatch.model = trimString(preset?.model)
  cfg.dispatch.effort = trimString(preset?.effort)
  if (isLaunchSurface(preset?.launchSurface)) cfg.dispatch.launchSurface = preset.launchSurface
  const presetDelivery = preset?.deliveryMode ?? preset?.defaultMode
  if (isDeliveryMode(presetDelivery)) cfg.dispatch.deliveryMode = presetDelivery
  cfg.dispatch.workspaceIsolation =
    tarIsolation ?? normalizeWorkspaceIsolation(preset?.workspaceIsolation) ?? 'current'

  cfg.routing.autoInitialized = rawRouting.autoInitialized === true

  for (const trackId of TRACK_IDS) {
    const rawTrack = isPlainObject(rawTracks[trackId]) ? rawTracks[trackId] : null
    if (!rawTrack) continue
    const agent = trimString(rawTrack.agent)
    const model = trimString(rawTrack.model)
    const effort = trimString(rawTrack.effort)
    const rawIso = rawTrack.workspaceIsolation ?? rawTrack.worktreeMode
    const iso = rawIso === 'inherit' ? 'inherit' : normalizeWorkspaceIsolation(rawIso) ?? 'inherit'
    cfg.routing.tracks[trackId] = {
      agent: agent || 'inherit',
      model: model || 'inherit',
      effort: effort || 'inherit',
      workspaceIsolation: iso,
      fallbacks: normalizeFallbackHops(rawTrack.fallbacks),
    }
  }

  for (const [k, v] of Object.entries(rawDivisions)) {
    const cleanKey = k.trim()
    if (cleanKey && isTrackId(v)) cfg.routing.divisions[cleanKey] = v
  }

  for (const [roleKey, val] of Object.entries(rawAgents)) {
    const cleanRole = roleKey.trim()
    if (!cleanRole || !isPlainObject(val)) continue
    const ov: RoleOverride = {}
    if (isTrackId(val.track)) ov.track = val.track
    const a = trimString(val.agent)
    if (a) ov.agent = a
    const m = trimString(val.model)
    if (m) ov.model = m
    const e = trimString(val.effort)
    if (e) ov.effort = e
    const iso = normalizeWorkspaceIsolation(val.workspaceIsolation ?? val.worktreeMode)
    if (iso) ov.workspaceIsolation = iso
    if (Array.isArray(val.fallbacks)) {
      ov.fallbacks = normalizeFallbackHops(val.fallbacks)
    }
    cfg.routing.agents[cleanRole] = ov
  }

  for (const [agentId, val] of Object.entries(rawPolicies)) {
    const cleanAgent = agentId.trim().toLowerCase()
    if (!cleanAgent || !isPlainObject(val)) continue
    const rawMax = val.maxConcurrent
    const maxConcurrent =
      typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 1 ? rawMax : null
    const policy: AgentPolicy = {
      fallbacks: normalizeFallbackHops(val.fallbacks),
      maxConcurrent,
    }
    if (isOverflowPolicy(val.overflowPolicy)) policy.overflowPolicy = val.overflowPolicy
    cfg.routing.agentPolicies[cleanAgent] = policy
  }

  cfg.routing.concurrency = {
    overflowPolicy: isOverflowPolicy(rawConcurrency.overflowPolicy) ? rawConcurrency.overflowPolicy : 'spillover',
    countWaitingAsActive: rawConcurrency.countWaitingAsActive === true,
  }

  const legacyTarPromptsDir = path.join(path.resolve(opts.legacyTarDir), 'prompts')
  const flowdeckPromptsDir = path.join(path.resolve(opts.flowdeckDataDir), 'prompts')
  const { sources, rewrittenCount } = normalizeAndMergeTarPromptSources(
    rawPrompts.sources,
    opts.registrySources,
    legacyTarPromptsDir,
    flowdeckPromptsDir,
  )
  cfg.prompts.sources = sources

  return { config: cfg, rewrittenSnapshotCount: rewrittenCount }
}

function parseWorkspacePresetEntry(rawValue: string): WorkspaceDispatchPresetV1 | null {
  try {
    const parsed: unknown = JSON.parse(rawValue)
    if (!isPlainObject(parsed)) return null
    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0
    return {
      workspacePath: trimString(parsed.workspacePath),
      ...(typeof parsed.smartRouting === 'boolean' ? { smartRouting: parsed.smartRouting } : {}),
      ...(trimString(parsed.agent) ? { agent: trimString(parsed.agent) } : {}),
      ...(trimString(parsed.model) ? { model: trimString(parsed.model) } : {}),
      ...(trimString(parsed.effort) ? { effort: trimString(parsed.effort) } : {}),
      ...(isLaunchSurface(parsed.launchSurface) ? { launchSurface: parsed.launchSurface } : {}),
      ...(isDeliveryMode(parsed.deliveryMode) ? { deliveryMode: parsed.deliveryMode } : {}),
      ...(isDeliveryMode(parsed.defaultMode) ? { defaultMode: parsed.defaultMode } : {}),
      ...(normalizeWorkspaceIsolation(parsed.workspaceIsolation)
        ? { workspaceIsolation: normalizeWorkspaceIsolation(parsed.workspaceIsolation)! }
        : {}),
      ...(typeof parsed.autoFocus === 'boolean' ? { autoFocus: parsed.autoFocus } : {}),
      ...(trimString(parsed.baseBranch) ? { baseBranch: trimString(parsed.baseBranch) } : {}),
      updatedAt,
    }
  } catch {
    return null
  }
}

function isActiveCooldownEntry(entry: Record<string, unknown>, nowMs: number): boolean {
  const expiresAt = entry.expiresAt
  if (expiresAt === null || expiresAt === undefined) {
    return entry.source === 'manual' || entry.reasonKind === 'manual'
  }
  return typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > nowMs
}

function buildEmptySummary(): MigrationOnboardingSummary {
  return {
    needsPostMigrationConfirmation: false,
    deckDetected: false,
    tarDetected: false,
    counts: {
      workRouteFiles: 0,
      workspacePresets: 0,
      deckPlanFiles: 0,
      homeFiles: 0,
      tracksConfigured: 0,
      fallbackHops: 0,
      promptPacks: 0,
      activeCooldowns: 0,
      mergedSkillBaselines: 0,
      preservedUserEdits: 0,
    },
    prefilledDispatch: null,
  }
}

function countConfiguredTracksAndHops(cfg: FlowDeckConfigV1): { tracksConfigured: number; fallbackHops: number } {
  let tracksConfigured = 0
  let fallbackHops = 0
  for (const trackId of TRACK_IDS) {
    const t = cfg.routing.tracks[trackId]
    if (t.agent !== 'inherit' || t.model !== 'inherit' || t.effort !== 'inherit' || t.fallbacks.length > 0) {
      tracksConfigured += 1
    }
    fallbackHops += t.fallbacks.length
  }
  for (const policy of Object.values(cfg.routing.agentPolicies)) {
    fallbackHops += policy.fallbacks.length
  }
  return { tracksConfigured, fallbackHops }
}

/**
 * First-activation idempotent, strictly read-only copy migration from legacy
 * `mattpocock-deck` and `team-agent-router` into `<flowdeckDataDir>`.
 */
export async function runLegacyMigration(
  opts: RunLegacyMigrationOptions,
): Promise<RunLegacyMigrationResult> {
  const flowdeckDataDir = path.resolve(opts.flowdeckDataDir)
  const homeDir = path.resolve(opts.homeDir || resolveRealHomeDir(opts.env))
  const nowDate = (opts.now ?? (() => new Date()))()
  const nowIso = nowDate.toISOString()
  const nowMs = nowDate.getTime()

  await ensureDir(flowdeckDataDir, 0o700)

  const existingState = await readMigrationState(flowdeckDataDir)
  if (existingState && existingState.schemaVersion >= MIGRATION_SCHEMA_VERSION) {
    const summary = buildEmptySummary()
    summary.deckDetected = existingState.sources.mattpocockDeck.detected
    summary.tarDetected = existingState.sources.teamAgentRouter.detected
    summary.needsPostMigrationConfirmation = summary.deckDetected || summary.tarDetected
    summary.counts.preservedUserEdits = existingState.sources.skillsManifest.preservedUserEdits.length
    return {
      ok: true,
      alreadyMigrated: true,
      state: existingState,
      summary,
    }
  }

  const [deckPtr, tarPtr] = await Promise.all([
    resolveLegacyPluginDataDir(LEGACY_DECK_PLUGIN_ID, { homeDir, env: opts.env, flowdeckDataDir }),
    resolveLegacyPluginDataDir(LEGACY_TAR_PLUGIN_ID, { homeDir, env: opts.env, flowdeckDataDir }),
  ])

  const deckReport: LegacySourceMigrationReport = {
    detected: deckPtr.exists,
    resolvedDir: deckPtr.exists ? deckPtr.resolvedDir : null,
    migratedItems: [],
    skippedItems: [],
    warnings: [...deckPtr.warnings],
  }

  const tarReport: LegacySourceMigrationReport = {
    detected: tarPtr.exists,
    resolvedDir: tarPtr.exists ? tarPtr.resolvedDir : null,
    migratedItems: [],
    skippedItems: [],
    warnings: [...tarPtr.warnings],
  }

  const summary = buildEmptySummary()
  summary.deckDetected = deckPtr.exists
  summary.tarDetected = tarPtr.exists

  let mostRecentDeckPreset: WorkspaceDispatchPresetV1 | null = null

  // -------------------------------------------------------------------------
  // 1. Legacy mattpocock-deck (read-only copy)
  // -------------------------------------------------------------------------
  if (deckPtr.exists) {
    const legacyDeckDir = deckPtr.resolvedDir

    for (const skipName of LEGACY_DECK_SKIP_ENTRIES) {
      if (await lstatOrNull(path.join(legacyDeckDir, skipName))) {
        deckReport.skippedItems.push(skipName)
      }
    }

    // 1a. work-route/*.jsonl
    const workRouteCount = await copyWorkRouteJsonlDir(
      path.join(legacyDeckDir, 'work-route'),
      path.join(flowdeckDataDir, 'work-route'),
      deckReport.warnings,
    )
    if (workRouteCount > 0) {
      deckReport.migratedItems.push(`work-route (${workRouteCount} file(s))`)
      summary.counts.workRouteFiles = workRouteCount
    }

    // 1b. home/
    const homeFilesCount = await copyDirectoryReadOnly(
      path.join(legacyDeckDir, 'home'),
      path.join(flowdeckDataDir, 'home'),
      { warnings: deckReport.warnings, fileMode: 0o600, dirMode: 0o700 },
    )
    if (homeFilesCount > 0) {
      deckReport.migratedItems.push(`home (${homeFilesCount} file(s))`)
      summary.counts.homeFiles = homeFilesCount
    }

    // 1c. deck-plans/
    const deckPlanCount = await copyDirectoryReadOnly(
      path.join(legacyDeckDir, 'deck-plans'),
      path.join(flowdeckDataDir, 'deck-plans'),
      { warnings: deckReport.warnings, fileMode: 0o600, dirMode: 0o700 },
    )
    if (deckPlanCount > 0) {
      deckReport.migratedItems.push(`deck-plans (${deckPlanCount} file(s))`)
      summary.counts.deckPlanFiles = deckPlanCount
    }

    // 1d. ui-prefs.json (normalize legacy matt-deck:* keys, preserve unknown keys)
    const legacyPrefsRes = await readJsonObject(path.join(legacyDeckDir, 'ui-prefs.json'))
    if (legacyPrefsRes.exists && !legacyPrefsRes.ok) {
      deckReport.warnings.push(`Skipped malformed legacy ui-prefs.json: ${legacyPrefsRes.error ?? 'invalid JSON'}`)
    } else if (legacyPrefsRes.exists && legacyPrefsRes.data) {
      const targetPrefsPath = path.join(flowdeckDataDir, 'ui-prefs.json')
      const existingPrefsRes = await readJsonObject(targetPrefsPath)
      const mergedPrefs: Record<string, string> = {}

      let presetCount = 0
      for (const [rawKey, rawVal] of Object.entries(legacyPrefsRes.data)) {
        if (typeof rawVal !== 'string') continue
        const normalizedKey = normalizeLegacyDeckPrefKey(rawKey)
        mergedPrefs[normalizedKey] = rawVal

        if (normalizedKey.startsWith(FLOWDECK_WS_PREF_PREFIX)) {
          presetCount += 1
          const parsedPreset = parseWorkspacePresetEntry(rawVal)
          if (
            parsedPreset
            && (!mostRecentDeckPreset || parsedPreset.updatedAt >= mostRecentDeckPreset.updatedAt)
          ) {
            mostRecentDeckPreset = parsedPreset
          }
        }
      }

      // Existing FlowDeck preferences take precedence if already present.
      if (existingPrefsRes.exists && existingPrefsRes.ok && existingPrefsRes.data) {
        for (const [k, v] of Object.entries(existingPrefsRes.data)) {
          if (typeof v === 'string') mergedPrefs[k] = v
        }
      }

      if (Object.keys(mergedPrefs).length > 0) {
        await atomicWriteJson(targetPrefsPath, mergedPrefs, { spaces: 2, fileMode: 0o600, dirMode: 0o700 })
        deckReport.migratedItems.push(`ui-prefs.json (${Object.keys(mergedPrefs).length} key(s))`)
        summary.counts.workspacePresets = presetCount
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Legacy team-agent-router (read-only copy & transform)
  // -------------------------------------------------------------------------
  let migratedConfig: FlowDeckConfigV1 | null = null
  const targetConfigPath = path.join(flowdeckDataDir, 'config.json')
  const flowdeckConfigAlreadyExists = (await lstatOrNull(targetConfigPath)) !== null

  if (tarPtr.exists) {
    const legacyTarDir = tarPtr.resolvedDir

    for (const skipName of LEGACY_TAR_SKIP_ENTRIES) {
      if (await lstatOrNull(path.join(legacyTarDir, skipName))) {
        tarReport.skippedItems.push(skipName)
      }
    }

    // 2a. prompts/ (read-only copy + rewrite internal snapshotDir ONLY in destination copy)
    const legacyTarPromptsDir = path.join(legacyTarDir, 'prompts')
    const flowdeckPromptsDir = path.join(flowdeckDataDir, 'prompts')
    const copiedPromptFiles = await copyDirectoryReadOnly(legacyTarPromptsDir, flowdeckPromptsDir, {
      warnings: tarReport.warnings,
      fileMode: 0o600,
      dirMode: 0o700,
    })

    const legacyRegistryRes = await readJsonObject(path.join(legacyTarPromptsDir, 'registry.json'))
    if (legacyRegistryRes.exists && !legacyRegistryRes.ok) {
      tarReport.warnings.push(`Malformed legacy prompts/registry.json: ${legacyRegistryRes.error ?? 'invalid JSON'}`)
    } else if (legacyRegistryRes.exists && legacyRegistryRes.data) {
      // Rewrite internal snapshotDir / snapshotIndex ONLY inside the copied destination registry.json.
      const copiedRegistryPath = path.join(flowdeckPromptsDir, 'registry.json')
      const nextRegistry: Record<string, unknown> = structuredClone(legacyRegistryRes.data)
      let registryRewritten = false

      if (Array.isArray(nextRegistry.sources)) {
        for (const src of nextRegistry.sources) {
          if (isPlainObject(src) && src.mode === 'snapshot' && typeof src.snapshotDir === 'string') {
            const rw = rewriteTarPromptSnapshotPath(src.snapshotDir, legacyTarPromptsDir, flowdeckPromptsDir)
            if (rw.rewritten) {
              src.snapshotDir = rw.value
              registryRewritten = true
            }
          }
        }
      }
      if (isPlainObject(nextRegistry.snapshotIndex)) {
        for (const [k, v] of Object.entries(nextRegistry.snapshotIndex)) {
          if (typeof v === 'string') {
            const rw = rewriteTarPromptSnapshotPath(v, legacyTarPromptsDir, flowdeckPromptsDir)
            if (rw.rewritten) {
              nextRegistry.snapshotIndex[k] = rw.value
              registryRewritten = true
            }
          }
        }
      }

      if (registryRewritten) {
        await atomicWriteJson(copiedRegistryPath, nextRegistry, { spaces: 2, fileMode: 0o600, dirMode: 0o700 })
      }
    }

    if (copiedPromptFiles > 0) {
      tarReport.migratedItems.push(`prompts (${copiedPromptFiles} file(s))`)
    }

    // 2b. config.json v4/v5 -> FlowDeck config.json v1
    const legacyConfigRes = await readJsonObject(path.join(legacyTarDir, 'config.json'))
    if (legacyConfigRes.exists && !legacyConfigRes.ok) {
      tarReport.warnings.push(`Skipped malformed legacy config.json: ${legacyConfigRes.error ?? 'invalid JSON'}`)
    } else if (legacyConfigRes.exists || (legacyRegistryRes.exists && legacyRegistryRes.ok)) {
      const converted = convertLegacyTarConfigToFlowDeckV1(legacyConfigRes.data, {
        legacyTarDir,
        flowdeckDataDir,
        registrySources: legacyRegistryRes.data?.sources,
        recentDeckPreset: mostRecentDeckPreset,
      })
      migratedConfig = converted.config
      if (!flowdeckConfigAlreadyExists) {
        await atomicWriteJson(targetConfigPath, migratedConfig, { spaces: 2, fileMode: 0o600, dirMode: 0o700 })
        tarReport.migratedItems.push('config.json (v1)')
      } else {
        tarReport.skippedItems.push('config.json (target already exists)')
      }

      const trackStats = countConfiguredTracksAndHops(migratedConfig)
      summary.counts.tracksConfigured = trackStats.tracksConfigured
      summary.counts.fallbackHops = trackStats.fallbackHops
      summary.counts.promptPacks = migratedConfig.prompts.sources.length
      summary.prefilledDispatch = migratedConfig.dispatch
    }

    // 2c. cooldowns.json (filter strictly active or manual indefinite entries -> 0600)
    const legacyCooldownsRes = await readJsonObject(path.join(legacyTarDir, 'cooldowns.json'))
    if (legacyCooldownsRes.exists && !legacyCooldownsRes.ok) {
      tarReport.warnings.push(`Skipped malformed legacy cooldowns.json: ${legacyCooldownsRes.error ?? 'invalid JSON'}`)
    } else if (legacyCooldownsRes.exists && legacyCooldownsRes.data) {
      const rawEntries = isPlainObject(legacyCooldownsRes.data.entries) ? legacyCooldownsRes.data.entries : {}
      const activeEntries: Record<string, Record<string, unknown>> = {}
      let droppedExpired = 0
      for (const [k, v] of Object.entries(rawEntries)) {
        if (!isPlainObject(v)) continue
        if (isActiveCooldownEntry(v, nowMs)) {
          activeEntries[k] = { ...v, key: k }
        } else {
          droppedExpired += 1
        }
      }

      const activeCount = Object.keys(activeEntries).length
      const targetCooldownsPath = path.join(flowdeckDataDir, 'cooldowns.json')
      if (activeCount > 0 && !(await lstatOrNull(targetCooldownsPath))) {
        const nextCooldownStore = {
          schemaVersion: 1,
          updatedAt:
            typeof legacyCooldownsRes.data.updatedAt === 'number'
              ? legacyCooldownsRes.data.updatedAt
              : nowMs,
          entries: activeEntries,
          backoffHistory: isPlainObject(legacyCooldownsRes.data.backoffHistory)
            ? legacyCooldownsRes.data.backoffHistory
            : {},
          recentDedup: isPlainObject(legacyCooldownsRes.data.recentDedup)
            ? legacyCooldownsRes.data.recentDedup
            : {},
        }
        await atomicWriteJson(targetCooldownsPath, nextCooldownStore, {
          spaces: 2,
          fileMode: 0o600,
          dirMode: 0o700,
        })
        tarReport.migratedItems.push(`cooldowns.json (${activeCount} active)`)
        summary.counts.activeCooldowns = activeCount
      } else {
        tarReport.skippedItems.push(
          droppedExpired > 0
            ? `cooldowns.json (${droppedExpired} expired, 0 active)`
            : 'cooldowns.json (0 active)',
        )
      }
    }
  }

  // Bridge unreadable legacy Deck orca.settings when only legacy Deck was present.
  if (!migratedConfig && !flowdeckConfigAlreadyExists && mostRecentDeckPreset) {
    const bridged = createDefaultFlowDeckConfigV1()
    bridged.dispatch.agent = trimString(mostRecentDeckPreset.agent)
    bridged.dispatch.model = trimString(mostRecentDeckPreset.model)
    bridged.dispatch.effort = trimString(mostRecentDeckPreset.effort)
    if (isLaunchSurface(mostRecentDeckPreset.launchSurface)) {
      bridged.dispatch.launchSurface = mostRecentDeckPreset.launchSurface
    }
    const presetDelivery = mostRecentDeckPreset.deliveryMode ?? mostRecentDeckPreset.defaultMode
    if (isDeliveryMode(presetDelivery)) bridged.dispatch.deliveryMode = presetDelivery
    const presetIso = normalizeWorkspaceIsolation(mostRecentDeckPreset.workspaceIsolation)
    if (presetIso) bridged.dispatch.workspaceIsolation = presetIso

    await atomicWriteJson(targetConfigPath, bridged, { spaces: 2, fileMode: 0o600, dirMode: 0o700 })
    deckReport.migratedItems.push('config.json (dispatch prefilled from workspace preset)')
    summary.prefilledDispatch = bridged.dispatch
  }

  // -------------------------------------------------------------------------
  // 3. Heterogeneous skill manifests read-only baseline merge
  // -------------------------------------------------------------------------
  const skillMerge = await mergeLegacySkillManifests({
    realHomeDir: homeDir,
    pluginVersion: opts.pluginVersion,
    skillsVersion: opts.skillsVersion,
    lockOptions: opts.lockOptions,
  })
  summary.counts.mergedSkillBaselines = skillMerge.mergedSkillCount
  summary.counts.preservedUserEdits = skillMerge.preservedUserEdits.length

  summary.needsPostMigrationConfirmation = deckReport.detected || tarReport.detected

  const state: FlowDeckMigrationState = {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    completedAt: nowIso,
    sources: {
      mattpocockDeck: deckReport,
      teamAgentRouter: tarReport,
      skillsManifest: {
        mergedFromDeck: skillMerge.mergedFromDeck,
        mergedFromTar: skillMerge.mergedFromTar,
        preservedUserEdits: skillMerge.preservedUserEdits,
      },
    },
  }

  await atomicWriteJson(getMigrationStatePath(flowdeckDataDir), state, {
    spaces: 2,
    fileMode: 0o600,
    dirMode: 0o700,
  })

  return {
    ok: true,
    alreadyMigrated: false,
    state,
    summary,
  }
}

/**
 * Convenience reader combining persisted `migration-state.json` with live coexistence detection
 * for the `flowdeck.migration.status` RPC (`FlowDeckMigrationStatusData`).
 */
export async function getFlowDeckMigrationStatus(
  opts: GetMigrationStatusOptions,
): Promise<FlowDeckMigrationStatusData> {
  const homeDir = path.resolve(opts.homeDir || resolveRealHomeDir(opts.env))
  const [migrationState, coexistence] = await Promise.all([
    readMigrationState(opts.flowdeckDataDir),
    opts.coexistence
      ? Promise.resolve(opts.coexistence)
      : detectLegacyCoexistence({
          ...opts.coexistenceOptions,
          homeDir,
          env: opts.env,
          flowdeckDataDir: opts.flowdeckDataDir,
        }),
  ])

  const migratedAnyLegacy = Boolean(
    migrationState
    && (migrationState.sources.mattpocockDeck.detected || migrationState.sources.teamAgentRouter.detected),
  )

  return {
    migrationState,
    coexistence,
    needsPostMigrationConfirmation: migratedAnyLegacy && !opts.confirmationDismissed,
  }
}
