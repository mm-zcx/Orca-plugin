/**
 * Read-only local coexistence detection and `.flowdeck-skills.lock` write serialization
 * for Orca FlowDeck v1.0 (ADR-0008 §4.5, spec §7.3).
 *
 * Strictly zero `node:child_process` imports; never hard-blocks FlowDeck activation;
 * never modifies or deletes legacy plugin files or Orca's `plugins.lock.json`.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ExternalPonytailCoexistenceStatus, LegacyCoexistenceStatus } from '../orca-types.ts'
import { resolveRealHomeDir, type EnvLookup } from '../data-dir.ts'
import { ensureDir, getErrnoCode, isENOENT, normalizeFsKey } from './atomic-fs.ts'

export const LEGACY_DECK_PLUGIN_ID = 'mattpocock-deck' as const
export const LEGACY_TAR_PLUGIN_ID = 'team-agent-router' as const

export const UNINSTALL_LEGACY_DECK_CMD = 'orca plugin uninstall mattpocock-deck'
export const UNINSTALL_LEGACY_TAR_CMD = 'orca plugin uninstall team-agent-router'

export const FLOWDECK_SKILLS_LOCK_FILE = '.flowdeck-skills.lock'
export const LEGACY_DECK_SKILLS_MANIFEST_FILE = '.matt-deck-skills.json'
export const LEGACY_TAR_SKILLS_MANIFEST_FILE = '.tar-skills.json'

export const DEFAULT_SKILLS_LOCK_STALE_MS = 30_000
export const DEFAULT_SKILLS_LOCK_TIMEOUT_MS = 10_000
export const DEFAULT_SKILLS_LOCK_RETRY_MS = 25
export const DEFAULT_IPC_STALE_MS = 5 * 60 * 1000

export type LegacyPluginId = typeof LEGACY_DECK_PLUGIN_ID | typeof LEGACY_TAR_PLUGIN_ID

export interface LegacyPointerResolution {
  pluginId: LegacyPluginId
  defaultDir: string
  resolvedDir: string
  fromPointer: boolean
  pointerPath: string
  exists: boolean
  warnings: string[]
}

export interface DetectCoexistenceOptions {
  homeDir?: string
  env?: EnvLookup | null
  platform?: NodeJS.Platform
  orcaAppDataDir?: string
  pluginsLockPath?: string
  flowdeckDataDir?: string
  dismissedForSession?: boolean
  now?: () => number
  ipcStaleMs?: number
  isPidAlive?: (pid: number) => boolean
}

export interface CoexistenceBannerData {
  show: boolean
  severity: 'warning'
  blocking: false
  detectedPlugins: LegacyCoexistenceStatus['detectedPlugins']
  uninstallCommands: string[]
  dismissedForSession: boolean
  pauseBackgroundSkillSync: boolean
  pauseRetiredTarSkillCleanup: boolean
  message: string
}

export interface SkillsLockOptions {
  staleMs?: number
  timeoutMs?: number
  retryDelayMs?: number
  now?: () => number
  isPidAlive?: (pid: number) => boolean
}

export class SkillsLockTimeoutError extends Error {
  readonly code = 'SKILLS_LOCK_TIMEOUT'
  readonly lockPath: string

  constructor(lockPath: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for skill sync lock: ${lockPath}`)
    this.name = 'SkillsLockTimeoutError'
    this.lockPath = lockPath
  }
}

function readEnvString(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function containsRawParentTraversal(rawPath: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath)
}

function isAbsoluteOrTildePath(rawPath: string): boolean {
  if (rawPath === '~' || rawPath.startsWith('~/') || rawPath.startsWith('~\\')) return true
  if (path.isAbsolute(rawPath)) return true
  return /^[a-zA-Z]:[\\/]/.test(rawPath)
}

function expandTildePath(rawPath: string, homeDir: string): string {
  if (rawPath === '~' || rawPath === '~/' || rawPath === '~\\') return path.resolve(homeDir)
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.resolve(path.join(homeDir, rawPath.slice(2)))
  }
  return path.resolve(rawPath)
}

function isPathSameOrInside(candidate: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate))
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

async function isRealDirectory(target: string): Promise<boolean> {
  const st = await lstatOrNull(target)
  return st !== null && st.isDirectory() && !st.isSymbolicLink()
}

/**
 * Resolves a legacy plugin's real data directory strictly read-only via:
 *   1. `<homeDir>/.orca/<pluginId>/data-dir.json` (`{ dataDir }`) with path-escape & symlink validation
 *   2. Fallback to `<homeDir>/.orca/<pluginId>` when pointer is absent, malformed, escaping, or missing on disk
 */
export async function resolveLegacyPluginDataDir(
  pluginId: LegacyPluginId,
  opts: {
    homeDir?: string
    env?: EnvLookup | null
    flowdeckDataDir?: string
  } = {},
): Promise<LegacyPointerResolution> {
  const homeDir = path.resolve(opts.homeDir || resolveRealHomeDir(opts.env))
  const defaultDir = path.join(homeDir, '.orca', pluginId)
  const pointerPath = path.join(defaultDir, 'data-dir.json')
  const warnings: string[] = []
  const flowdeckDir = opts.flowdeckDataDir ? path.resolve(opts.flowdeckDataDir) : null

  const fallbackResult = async (): Promise<LegacyPointerResolution> => ({
    pluginId,
    defaultDir,
    resolvedDir: defaultDir,
    fromPointer: false,
    pointerPath,
    exists: await isRealDirectory(defaultDir),
    warnings,
  })

  const ptrStat = await lstatOrNull(pointerPath)
  if (!ptrStat) {
    return fallbackResult()
  }
  if (ptrStat.isSymbolicLink() || !ptrStat.isFile()) {
    warnings.push(`Ignored non-regular legacy pointer file: ${pointerPath}`)
    return fallbackResult()
  }

  let parsed: unknown
  try {
    const raw = await fs.readFile(pointerPath, 'utf8')
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (err) {
    warnings.push(`Malformed legacy pointer file ${pointerPath}: ${err instanceof Error ? err.message : String(err)}`)
    return fallbackResult()
  }

  if (!isPlainObject(parsed) || typeof parsed.dataDir !== 'string' || !parsed.dataDir.trim()) {
    warnings.push(`Legacy pointer file ${pointerPath} missing non-empty dataDir string`)
    return fallbackResult()
  }

  const rawDir = parsed.dataDir.trim()
  if (rawDir.includes('\0') || containsRawParentTraversal(rawDir) || !isAbsoluteOrTildePath(rawDir)) {
    warnings.push(`Rejected unsafe legacy dataDir pointer value in ${pointerPath}`)
    return fallbackResult()
  }

  const candidate = expandTildePath(rawDir, homeDir)
  if (path.parse(candidate).root === candidate) {
    warnings.push(`Rejected filesystem root as legacy dataDir in ${pointerPath}`)
    return fallbackResult()
  }

  if (flowdeckDir && isPathSameOrInside(candidate, flowdeckDir)) {
    warnings.push(`Rejected legacy dataDir overlapping FlowDeck dataDir: ${candidate}`)
    return fallbackResult()
  }

  const targetStat = await lstatOrNull(candidate)
  if (!targetStat) {
    warnings.push(`Legacy pointer target does not exist (${candidate}); falling back to default directory`)
    return fallbackResult()
  }
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    warnings.push(`Rejected symlink or non-directory legacy pointer target: ${candidate}`)
    return fallbackResult()
  }

  try {
    const realCandidate = await fs.realpath(candidate)
    if (path.parse(realCandidate).root === realCandidate) {
      warnings.push(`Rejected legacy pointer resolving to filesystem root: ${realCandidate}`)
      return fallbackResult()
    }
    if (flowdeckDir && isPathSameOrInside(realCandidate, flowdeckDir)) {
      warnings.push(`Rejected legacy pointer resolving inside FlowDeck dataDir: ${realCandidate}`)
      return fallbackResult()
    }
  } catch {
    warnings.push(`Unresolvable legacy pointer target (${candidate}); falling back to default directory`)
    return fallbackResult()
  }

  return {
    pluginId,
    defaultDir,
    resolvedDir: candidate,
    fromPointer: normalizeFsKey(candidate) !== normalizeFsKey(defaultDir),
    pointerPath,
    exists: true,
    warnings,
  }
}

export function resolveOrcaAppDataDir(opts: {
  homeDir?: string
  env?: EnvLookup | null
  platform?: NodeJS.Platform
  orcaAppDataDir?: string
} = {}): string {
  if (opts.orcaAppDataDir && opts.orcaAppDataDir.trim()) {
    return path.resolve(opts.orcaAppDataDir.trim())
  }
  const envOverride = readEnvString(opts.env ?? process.env, 'ORCA_APP_DATA_DIR')
  if (envOverride) return path.resolve(envOverride)

  const homeDir = path.resolve(opts.homeDir || resolveRealHomeDir(opts.env))
  const platform = opts.platform ?? process.platform

  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'orca')
  }
  if (platform === 'win32') {
    const appData = readEnvString(opts.env ?? process.env, 'APPDATA') || path.join(homeDir, 'AppData', 'Roaming')
    return path.join(appData, 'orca')
  }
  const xdgConfig = readEnvString(opts.env ?? process.env, 'XDG_CONFIG_HOME') || path.join(homeDir, '.config')
  return path.join(xdgConfig, 'orca')
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM means the process exists owned by another user; ESRCH means no such process.
    return getErrnoCode(err) === 'EPERM'
  }
}

function matchLegacyPluginKey(rawKey: string): LegacyPluginId | null {
  const key = rawKey.trim().toLowerCase()
  if (key === LEGACY_DECK_PLUGIN_ID || key.endsWith(`.${LEGACY_DECK_PLUGIN_ID}`)) {
    return LEGACY_DECK_PLUGIN_ID
  }
  if (key === LEGACY_TAR_PLUGIN_ID || key.endsWith(`.${LEGACY_TAR_PLUGIN_ID}`)) {
    return LEGACY_TAR_PLUGIN_ID
  }
  return null
}

async function detectFromPluginsLock(lockPath: string): Promise<Set<LegacyPluginId>> {
  const found = new Set<LegacyPluginId>()
  let raw: string
  try {
    const st = await lstatOrNull(lockPath)
    if (!st || !st.isFile()) return found
    raw = await fs.readFile(lockPath, 'utf8')
  } catch {
    return found
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return found
  }

  if (!isPlainObject(parsed)) return found
  const plugins = parsed.plugins
  if (isPlainObject(plugins)) {
    for (const [key, val] of Object.entries(plugins)) {
      const matchedKey = matchLegacyPluginKey(key)
      if (matchedKey) found.add(matchedKey)
      if (isPlainObject(val) && typeof val.pluginKey === 'string') {
        const matchedVal = matchLegacyPluginKey(val.pluginKey)
        if (matchedVal) found.add(matchedVal)
      }
      if (isPlainObject(val) && typeof val.id === 'string') {
        const matchedId = matchLegacyPluginKey(val.id)
        if (matchedId) found.add(matchedId)
      }
    }
  } else if (Array.isArray(plugins)) {
    for (const item of plugins) {
      if (typeof item === 'string') {
        const m = matchLegacyPluginKey(item)
        if (m) found.add(m)
      } else if (isPlainObject(item)) {
        for (const field of [item.pluginKey, item.id, item.name]) {
          if (typeof field === 'string') {
            const m = matchLegacyPluginKey(field)
            if (m) found.add(m)
          }
        }
      }
    }
  }

  return found
}

async function probeLegacyIpcAlive(
  ipcPath: string,
  opts: { nowMs: number; staleMs: number; isPidAlive: (pid: number) => boolean },
): Promise<boolean> {
  const st = await lstatOrNull(ipcPath)
  if (!st || st.isSymbolicLink() || !st.isFile()) return false

  try {
    const raw = await fs.readFile(ipcPath, 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (isPlainObject(parsed) && typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      return opts.isPidAlive(parsed.pid)
    }
  } catch {
    // Fall through to mtime freshness check for partially-written IPC files
  }

  return opts.nowMs - st.mtimeMs >= 0 && opts.nowMs - st.mtimeMs <= opts.staleMs
}

/**
 * Strictly read-only detection of installed or running legacy `mattpocock-deck` / `team-agent-router`.
 * Combines `<orcaAppData>/plugins/plugins.lock.json` inspection with legacy IPC liveness probing.
 */
export async function detectLegacyCoexistence(
  opts: DetectCoexistenceOptions = {},
): Promise<LegacyCoexistenceStatus> {
  const homeDir = path.resolve(opts.homeDir || resolveRealHomeDir(opts.env))
  const nowMs = (opts.now ?? Date.now)()
  const staleMs = opts.ipcStaleMs ?? DEFAULT_IPC_STALE_MS
  const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive

  const orcaAppDataDir = resolveOrcaAppDataDir({
    homeDir,
    env: opts.env,
    platform: opts.platform,
    orcaAppDataDir: opts.orcaAppDataDir,
  })
  const pluginsLockPath = opts.pluginsLockPath
    ? path.resolve(opts.pluginsLockPath)
    : path.join(orcaAppDataDir, 'plugins', 'plugins.lock.json')

  const [lockDetected, deckPtr, tarPtr] = await Promise.all([
    detectFromPluginsLock(pluginsLockPath),
    resolveLegacyPluginDataDir(LEGACY_DECK_PLUGIN_ID, {
      homeDir,
      env: opts.env,
      flowdeckDataDir: opts.flowdeckDataDir,
    }),
    resolveLegacyPluginDataDir(LEGACY_TAR_PLUGIN_ID, {
      homeDir,
      env: opts.env,
      flowdeckDataDir: opts.flowdeckDataDir,
    }),
  ])

  const detectedPlugins: LegacyCoexistenceStatus['detectedPlugins'] = []

  if (lockDetected.has(LEGACY_DECK_PLUGIN_ID)) {
    detectedPlugins.push({ id: LEGACY_DECK_PLUGIN_ID, source: 'plugins-lock' })
  } else if (
    deckPtr.exists
    && (await probeLegacyIpcAlive(path.join(deckPtr.resolvedDir, 'sidecar-ipc.json'), {
      nowMs,
      staleMs,
      isPidAlive,
    }))
  ) {
    detectedPlugins.push({ id: LEGACY_DECK_PLUGIN_ID, source: 'ipc-probe' })
  }

  if (lockDetected.has(LEGACY_TAR_PLUGIN_ID)) {
    detectedPlugins.push({ id: LEGACY_TAR_PLUGIN_ID, source: 'plugins-lock' })
  } else if (
    tarPtr.exists
    && (await probeLegacyIpcAlive(path.join(tarPtr.resolvedDir, 'worker-ipc.json'), {
      nowMs,
      staleMs,
      isPidAlive,
    }))
  ) {
    detectedPlugins.push({ id: LEGACY_TAR_PLUGIN_ID, source: 'ipc-probe' })
  }

  const legacyDeckInstalled = detectedPlugins.some((p) => p.id === LEGACY_DECK_PLUGIN_ID)
  const legacyTarInstalled = detectedPlugins.some((p) => p.id === LEGACY_TAR_PLUGIN_ID)

  const uninstallCommands: string[] = []
  if (legacyDeckInstalled) uninstallCommands.push(UNINSTALL_LEGACY_DECK_CMD)
  if (legacyTarInstalled) uninstallCommands.push(UNINSTALL_LEGACY_TAR_CMD)

  const canonicalSkillsDir = path.join(homeDir, '.agents', 'skills')
  const legacySkillManifestPaths: string[] = []
  for (const fileName of [LEGACY_DECK_SKILLS_MANIFEST_FILE, LEGACY_TAR_SKILLS_MANIFEST_FILE]) {
    const p = path.join(canonicalSkillsDir, fileName)
    const st = await lstatOrNull(p)
    if (st && st.isFile() && !st.isSymbolicLink()) {
      legacySkillManifestPaths.push(p)
    }
  }

  const canCleanLegacySkillManifests =
    !legacyDeckInstalled && !legacyTarInstalled && legacySkillManifestPaths.length > 0

  return {
    legacyDeckInstalled,
    legacyTarInstalled,
    detectedPlugins,
    uninstallCommands,
    dismissedForSession: Boolean(opts.dismissedForSession),
    canCleanLegacySkillManifests,
    legacySkillManifestPaths,
  }
}

export function shouldPauseBackgroundSkillSync(coexistence: LegacyCoexistenceStatus): boolean {
  return coexistence.legacyDeckInstalled || coexistence.legacyTarInstalled
}

export function shouldPauseRetiredTarSkillCleanup(coexistence: LegacyCoexistenceStatus): boolean {
  return coexistence.legacyTarInstalled
}

/**
 * Builds the non-blocking coexistence banner payload for FlowDeck's narrow sidebar header.
 */
export function buildCoexistenceBannerData(coexistence: LegacyCoexistenceStatus): CoexistenceBannerData {
  const hasLegacy = coexistence.legacyDeckInstalled || coexistence.legacyTarInstalled
  const names: string[] = []
  if (coexistence.legacyDeckInstalled) names.push('mattpocock-deck')
  if (coexistence.legacyTarInstalled) names.push('team-agent-router')

  const message = hasLegacy
    ? `检测到旧插件（${names.join('、')}）仍在运行或已安装；同时启用会重复注入约 8k+ MCP Token。确认数据已迁移后可运行以下命令卸载旧插件（共存期间已自动启用技能写锁并暂停自动清理旧技能）：`
    : ''

  return {
    show: hasLegacy && !coexistence.dismissedForSession,
    severity: 'warning',
    blocking: false,
    detectedPlugins: coexistence.detectedPlugins,
    uninstallCommands: coexistence.uninstallCommands,
    dismissedForSession: coexistence.dismissedForSession,
    pauseBackgroundSkillSync: shouldPauseBackgroundSkillSync(coexistence),
    pauseRetiredTarSkillCleanup: shouldPauseRetiredTarSkillCleanup(coexistence),
    message,
  }
}

// ---------------------------------------------------------------------------
// Cross-process + in-process `.flowdeck-skills.lock` serializer
// ---------------------------------------------------------------------------

interface SkillsLockPayload {
  pid: number
  token: string
  acquiredAt: number
}

const inProcessLockQueues = new Map<string, Promise<void>>()

function enqueueInProcessLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizeFsKey(lockPath)
  const prev = inProcessLockQueues.get(key) ?? Promise.resolve()
  const next = prev.then(
    () => fn(),
    () => fn(),
  )
  const tail = next
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (inProcessLockQueues.get(key) === tail) {
        inProcessLockQueues.delete(key)
      }
    })
  inProcessLockQueues.set(key, tail)
  return next
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readLockPayload(lockPath: string): Promise<SkillsLockPayload | null> {
  try {
    const raw = await fs.readFile(lockPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      isPlainObject(parsed)
      && typeof parsed.pid === 'number'
      && typeof parsed.token === 'string'
      && typeof parsed.acquiredAt === 'number'
    ) {
      return { pid: parsed.pid, token: parsed.token, acquiredAt: parsed.acquiredAt }
    }
  } catch {
    // unreadable or vanished
  }
  return null
}

async function isLockStale(
  lockPath: string,
  opts: { nowMs: number; staleMs: number; isPidAlive: (pid: number) => boolean },
): Promise<boolean> {
  const st = await lstatOrNull(lockPath)
  if (!st) return false
  const payload = await readLockPayload(lockPath)
  if (payload) {
    if (opts.nowMs - payload.acquiredAt > opts.staleMs) return true
    if (payload.pid !== process.pid && !opts.isPidAlive(payload.pid)) return true
    return false
  }
  return opts.nowMs - st.mtimeMs > opts.staleMs
}

export function getSkillsLockPath(canonicalSkillRoot: string): string {
  return path.join(path.resolve(canonicalSkillRoot), FLOWDECK_SKILLS_LOCK_FILE)
}

/**
 * Serializes writes to `~/.agents/skills/` via `<canonicalSkillRoot>/.flowdeck-skills.lock`
 * (atomic `O_CREAT | O_EXCL` file lock + in-process FIFO queue + stale-lock recovery).
 */
export async function withSkillsWriteLock<T>(
  canonicalSkillRoot: string,
  task: () => Promise<T>,
  opts: SkillsLockOptions = {},
): Promise<T> {
  const root = path.resolve(canonicalSkillRoot)
  const lockPath = getSkillsLockPath(root)
  const staleMs = opts.staleMs ?? DEFAULT_SKILLS_LOCK_STALE_MS
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SKILLS_LOCK_TIMEOUT_MS
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_SKILLS_LOCK_RETRY_MS
  const nowFn = opts.now ?? Date.now
  const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive

  return enqueueInProcessLock(lockPath, async () => {
    await ensureDir(root)
    const token = crypto.randomBytes(12).toString('hex')
    const deadline = nowFn() + timeoutMs

    let acquired = false
    while (!acquired) {
      try {
        const handle = await fs.open(lockPath, 'wx', 0o600)
        try {
          const payload: SkillsLockPayload = {
            pid: process.pid,
            token,
            acquiredAt: nowFn(),
          }
          await handle.writeFile(`${JSON.stringify(payload)}\n`, 'utf8')
        } finally {
          await handle.close()
        }
        acquired = true
      } catch (err) {
        if (getErrnoCode(err) !== 'EEXIST') {
          throw err
        }

        if (await isLockStale(lockPath, { nowMs: nowFn(), staleMs, isPidAlive })) {
          await fs.rm(lockPath, { force: true }).catch(() => {})
          continue
        }

        if (nowFn() >= deadline) {
          throw new SkillsLockTimeoutError(lockPath, timeoutMs)
        }
        await sleep(retryDelayMs)
      }
    }

    try {
      return await task()
    } finally {
      const current = await readLockPayload(lockPath)
      if (!current || current.token === token) {
        await fs.rm(lockPath, { force: true }).catch(() => {})
      }
    }
  })
}

/** Convenience session holder for dismissal state inside the Worker. */
export class CoexistenceSessionGuard {
  private dismissed = false

  isDismissed(): boolean {
    return this.dismissed
  }

  dismiss(): { ok: true; dismissedForSession: true } {
    this.dismissed = true
    return { ok: true, dismissedForSession: true }
  }

  reset(): void {
    this.dismissed = false
  }

  async detect(opts: Omit<DetectCoexistenceOptions, 'dismissedForSession'> = {}): Promise<LegacyCoexistenceStatus> {
    return detectLegacyCoexistence({
      ...opts,
      dismissedForSession: this.dismissed,
    })
  }
}

/** Helper to check if `homeDir` defaults cleanly when omitted. */
export function resolveCoexistenceHomeDir(opts: { homeDir?: string; env?: EnvLookup | null } = {}): string {
  return path.resolve(opts.homeDir || resolveRealHomeDir(opts.env) || os.homedir())
}

// ---------------------------------------------------------------------------
// Read-Only External Standalone Ponytail Coexistence Detection (ADR-0012 §2.3)
// ---------------------------------------------------------------------------

const FLOWDECK_SKILLS_MANIFEST_FILE = '.flowdeck-skills.json'

export interface DetectExternalPonytailCoexistenceOptions {
  homeDir?: string
  env?: EnvLookup | null
  xdgConfigHome?: string
  managedSkillNames?: ReadonlySet<string>
  now?: () => number
}

const PONYTAIL_SKILL_NAME_RE = /^ponytail(?:$|[-_])/i
const PONYTAIL_HOOK_REF_RE = /ponytail/i

async function readManagedFlowDeckSkillNames(canonicalSkillsDir: string): Promise<Set<string>> {
  const names = new Set<string>()
  const manifestPath = path.join(canonicalSkillsDir, FLOWDECK_SKILLS_MANIFEST_FILE)
  try {
    const st = await lstatOrNull(manifestPath)
    if (!st || st.isSymbolicLink() || !st.isFile()) return names
    const raw = await fs.readFile(manifestPath, 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (isPlainObject(parsed) && isPlainObject(parsed.skills)) {
      for (const skillName of Object.keys(parsed.skills)) {
        if (typeof skillName === 'string' && skillName.trim()) {
          names.add(skillName.trim())
        }
      }
    }
  } catch {
    // fail-open on missing or malformed manifest
  }
  return names
}

async function scanUnmanagedPonytailSkillsInDir(
  dirPath: string,
  managedNames: ReadonlySet<string>,
): Promise<string[]> {
  let entries
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true })
  } catch {
    return []
  }

  const found: string[] = []
  for (const ent of entries) {
    if (!PONYTAIL_SKILL_NAME_RE.test(ent.name)) continue
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
    if (managedNames.has(ent.name)) continue
    found.push(ent.name)
  }
  return found
}

function valueReferencesPonytail(value: unknown, depth = 0): boolean {
  if (depth > 16 || value == null) return false
  if (typeof value === 'string') return PONYTAIL_HOOK_REF_RE.test(value)
  if (Array.isArray(value)) {
    return value.some((item) => valueReferencesPonytail(item, depth + 1))
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (PONYTAIL_HOOK_REF_RE.test(k) || valueReferencesPonytail(v, depth + 1)) {
        return true
      }
    }
  }
  return false
}

async function detectClaudeSettingsPonytailHooks(homeDir: string): Promise<boolean> {
  const settingsPath = path.join(homeDir, '.claude', 'settings.json')
  try {
    const st = await lstatOrNull(settingsPath)
    if (!st || st.isSymbolicLink() || !st.isFile()) return false
    const raw = await fs.readFile(settingsPath, 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isPlainObject(parsed) || parsed.hooks == null) return false
    return valueReferencesPonytail(parsed.hooks)
  } catch {
    // fail-open on missing or corrupt settings.json
    return false
  }
}

async function probePonytailBandDirExists(bandDirPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(bandDirPath)
    return st.isDirectory()
  } catch {
    return false
  }
}

/**
 * Strictly read-only detection of standalone external Ponytail installations (ADR-0012 §2.3,
 * spec §3.4):
 * 1. Scans `~/.agents/skills/ponytail*` and `~/.claude/skills/ponytail*` for unmanaged
 *    directories/symlinks (skipping names tracked in `.flowdeck-skills.json` or `managedSkillNames`).
 * 2. Read-only parses `~/.claude/settings.json` (fail-open) checking if `hooks` references `ponytail`.
 * 3. Passively `stat`s `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band` directory existence
 *    without reading any CSV files.
 *
 * Guarantees 0 disk writes and 0 CSV reads.
 */
export async function detectExternalPonytailCoexistence(
  options: DetectExternalPonytailCoexistenceOptions = {},
): Promise<ExternalPonytailCoexistenceStatus> {
  const homeDir = resolveCoexistenceHomeDir({ homeDir: options.homeDir, env: options.env })
  const checkedAt = (options.now ?? Date.now)()

  const canonicalSkillsDir = path.join(homeDir, '.agents', 'skills')
  const claudeSkillsDir = path.join(homeDir, '.claude', 'skills')

  const xdgConfigHome =
    options.xdgConfigHome && options.xdgConfigHome.trim()
      ? path.resolve(options.xdgConfigHome.trim())
      : (readEnvString(options.env ?? process.env, 'XDG_CONFIG_HOME')
          ? path.resolve(readEnvString(options.env ?? process.env, 'XDG_CONFIG_HOME'))
          : path.join(homeDir, '.config'))
  const candidateBandDir = path.join(xdgConfigHome, 'ponytail', 'band')

  const manifestManaged = await readManagedFlowDeckSkillNames(canonicalSkillsDir)
  const managedNames = new Set<string>(manifestManaged)
  if (options.managedSkillNames) {
    for (const name of options.managedSkillNames) {
      if (typeof name === 'string' && name.trim()) managedNames.add(name.trim())
    }
  }

  const [canonicalUnmanaged, claudeUnmanaged, claudeHooksDetected, bandDirDetected] =
    await Promise.all([
      scanUnmanagedPonytailSkillsInDir(canonicalSkillsDir, managedNames),
      scanUnmanagedPonytailSkillsInDir(claudeSkillsDir, managedNames),
      detectClaudeSettingsPonytailHooks(homeDir),
      probePonytailBandDirExists(candidateBandDir),
    ])

  const unmanagedSkills = [...new Set([...canonicalUnmanaged, ...claudeUnmanaged])].sort()
  const detected = unmanagedSkills.length > 0 || claudeHooksDetected

  return {
    detected,
    unmanagedSkills,
    claudeHooksDetected,
    bandDirDetected,
    bandDirPath: bandDirDetected ? candidateBandDir : null,
    checkedAt,
  }
}
