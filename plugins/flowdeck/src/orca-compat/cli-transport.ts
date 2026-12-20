/**
 * cli-transport.ts — Sole `node:child_process` transport boundary for Orca FlowDeck v1.0.
 *
 * Enforces all ADR-0009 §1.2–§1.4 transport & host-isolation invariants:
 *   1. CLI discovery (`ORCA_CLI_COMMAND` -> `ORCA_DEV_REPO_ROOT` -> `PATH` -> platform built-in paths)
 *      with `X_OK` check, 10-minute TTL cache, and automatic `ENOENT` invalidation.
 *   2. UTF-8 argv byte guard (POSIX 65,536 B / Windows 16,384 B) + atomic `0600` spill-to-file
 *      fallback + Windows `.cmd`/`.bat` `CMD_UNSAFE_RE` guard + strict `{ shell: false }`.
 *   3. Strips all 6 ambient `ORCA_*` caller/routing env vars and pins `--environment local`
 *      on local CLI invocations.
 *   4. Tiered timeouts (8s query / 15s read / 30s launch / 120s worktree create) + `8 MiB` maxBuffer
 *      + display error sanitization (`sanitizeCliErrorText`).
 *   5. 5-level host classification (`local` -> `^relayed-wsl:` -> `^wsl(?::|$)` -> `paired-server` -> `ssh`)
 *      with zero WSL wakeup, plus 10-minute single-flight fail-open `probeRuntimeCapabilities()`
 *      including future Host API feature-detection hooks (`hostChatLaunchApi` / `hostOrchestrationApi`).
 */
import { execFile as nodeExecFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  EnvironmentCapability,
  HostKind,
  OrcaRuntimeCapabilities,
} from '../orca-types.ts'

export const ORCA_CLI_CACHE_TTL_MS = 10 * 60 * 1000
export const ORCA_CAPABILITIES_CACHE_TTL_MS = 10 * 60 * 1000
export const ORCA_CLI_MAX_BUFFER_BYTES = 8 * 1024 * 1024 // 8 MiB

// Tiered timeouts per ADR-0009 §1.2 & spec §3.1
export const ORCA_CLI_TIMEOUT_QUERY_MS = 8_000
export const ORCA_CLI_TIMEOUT_READ_MS = 15_000
export const ORCA_CLI_TIMEOUT_LAUNCH_MS = 30_000
export const ORCA_CLI_TIMEOUT_WORKTREE_MS = 120_000

export const POSIX_ARGV_TEXT_LIMIT_BYTES = 65_536
export const WINDOWS_ARGV_TEXT_LIMIT_BYTES = 16_384
export const WINDOWS_BATCH_RE = /\.(cmd|bat)$/i
// cmd.exe expands %VAR% even inside quotes, and delayed expansion interprets !
export const CMD_UNSAFE_RE = /[%!\r\n\0]/

/** Exact 6 ambient Orca env vars stripped from every child process (ADR-0009 §1.2). */
export const STRIPPED_ORCA_ENV_VARS = Object.freeze([
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_ENVIRONMENT',
  'ORCA_PAIRING_CODE',
] as const)

export const MIN_ORCA_VERSION = '1.4.314'

export const BASELINE_ORCA_CAPABILITIES: ReadonlySet<string> = Object.freeze(new Set([
  'orchestration.contract.v1',
  'orchestration.worker-launch-preferences.v1',
  'orchestration.worker-auto-release.v1',
  'orchestration.chat-lineage.v1',
  'agent.launch.surface.v1',
  'agent.launch.dsh-model.v1',
  'agent-session.opencode2-resume.v1',
]))

const RELAYED_WSL_HOST_RE = /^relayed-wsl:/i
const WSL_HOST_PREFIX_RE = /^wsl(?::|$)/i
const WSL_PATH_RE = /^(?:\\\\|\/\/)wsl(?:\$|\.localhost)(?:\\|\/)/i
const PAIRED_SERVER_PREFIX_RE = /^(?:paired|server|env|environment|orca-server):/i

export interface ExecFileOptionsLike {
  readonly shell: false
  readonly timeout: number
  readonly maxBuffer: number
  readonly env: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly windowsVerbatimArguments?: boolean
}

export interface ExecFileOutput {
  readonly stdout: string
  readonly stderr: string
}

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsLike,
) => Promise<ExecFileOutput>

export type CliTextGuardResult =
  | { readonly ok: true; readonly bytes: number; readonly limit: number }
  | {
      readonly ok: false
      readonly reason: 'argv_too_large' | 'cmd_unsafe'
      readonly bytes: number
      readonly limit: number
      readonly message: string
    }

export type PreparedCliTextResult =
  | {
      readonly ok: true
      readonly spilled: false
      readonly text: string
      readonly bytes: number
      readonly limit: number
    }
  | {
      readonly ok: true
      readonly spilled: true
      readonly text: string
      readonly promptFile: string
      readonly originalBytes: number
      readonly limit: number
      readonly reason: 'argv_too_large' | 'cmd_unsafe'
    }
  | {
      readonly ok: false
      readonly reason: 'argv_too_large' | 'cmd_unsafe' | 'spill_failed'
      readonly bytes: number
      readonly limit: number
      readonly message: string
    }

export type RelayFailureReason =
  | 'remote_host'
  | 'invalid_params'
  | 'cli_not_found'
  | 'argv_too_large'
  | 'cmd_unsafe'
  | 'enoent'
  | 'timeout'
  | 'non_zero_exit'
  | 'invalid_receipt'
  | 'surface_mismatch'

export interface ResolveOrcaCliDeps {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform | string
  readonly homedir?: string
  readonly now?: () => number
  readonly checkExecutable?: (candidatePath: string) => Promise<boolean>
  readonly bypassCache?: boolean
}

export interface OrcaCliTransportDeps extends ResolveOrcaCliDeps {
  readonly execFile?: ExecFileRunner
  readonly resolveCli?: (deps?: ResolveOrcaCliDeps) => Promise<string | null>
  readonly invalidateCache?: () => void
  readonly timeoutMs?: number
  readonly promptSpillDir?: string
}

export interface RunOrcaCliJsonParams {
  readonly args: readonly string[]
  readonly hostId?: string | null
  readonly cwd?: string | null
  readonly guardedTexts?: readonly string[]
  readonly timeoutMs?: number
  readonly maxBufferBytes?: number
  /** Pin `--environment local` automatically when neither `--environment` nor `--on` is already present (default: true). */
  readonly pinLocalEnvironment?: boolean
  /** Allow non-zero exit codes when stdout still carries a valid JSON object (e.g. `orca vm env doctor --json`). */
  readonly allowNonZeroJson?: boolean
}

export type RunOrcaCliJsonResult =
  | {
      readonly ok: true
      readonly cliPath: string
      readonly receipt: Record<string, unknown>
      readonly result: Record<string, unknown>
      readonly stdout: string
      readonly stderr: string
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly message: string
      readonly errorCode?: string
      readonly exitCode?: number | string | null
      readonly stdout?: string
      readonly stderr?: string
      readonly parsed?: Record<string, unknown> | null
      readonly err?: unknown
    }

export interface RunOrcaCliTextParams {
  readonly args: readonly string[]
  readonly hostId?: string | null
  readonly cwd?: string | null
  readonly guardedTexts?: readonly string[]
  readonly timeoutMs?: number
  readonly maxBufferBytes?: number
  readonly pinLocalEnvironment?: boolean
}

export type RunOrcaCliTextResult =
  | {
      readonly ok: true
      readonly cliPath: string
      readonly stdout: string
      readonly stderr: string
    }
  | {
      readonly ok: false
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly message: string
      readonly errorCode?: string
      readonly exitCode?: number | string | null
    }

export interface ClassifyEnvironmentParams {
  readonly hostId?: string | null
  readonly kind?: string | null
  readonly workspacePath?: string | null
  readonly targetServer?: string | null
  readonly isGitRepo?: boolean | null
}

export interface ProbeRuntimeCapabilitiesDeps extends OrcaCliTransportDeps {
  readonly forceRefresh?: boolean
  readonly hostApiVersion?: string | null
  readonly hostHas?: (capability: string) => boolean
  readonly onWarning?: (message: string) => void
}

interface CliPathCacheEntry {
  readonly cliPath: string
  readonly expiresAt: number
  readonly key: string
}

let cachedCli: CliPathCacheEntry | null = null
let cachedCapabilities: { readonly value: OrcaRuntimeCapabilities; readonly expiresAt: number } | null = null
let inFlightCapabilities: Promise<OrcaRuntimeCapabilities> | null = null

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

/** Invalidate the 10-minute Orca CLI binary path cache (called automatically on ENOENT). */
export function invalidateOrcaCliCache(): void {
  cachedCli = null
}

/** Invalidate the 10-minute Orca runtime capabilities cache. */
export function invalidateRuntimeCapabilitiesCache(): void {
  cachedCapabilities = null
}

/**
 * Strip all 6 ambient Orca caller/routing variables from child process `env`.
 * Guarantees plugin subprocesses cannot inherit ambient chat session tokens or remote host selectors.
 */
export function sanitizeChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...baseEnv }
  for (const key of STRIPPED_ORCA_ENV_VARS) {
    delete clean[key]
  }
  return clean
}

/**
 * Pin `--environment local` on local CLI invocations when neither `--environment` nor `--on` is already present.
 */
export function appendLocalEnvironmentArg(args: readonly string[]): string[] {
  const hasEnvOrOn = args.some(
    (arg) =>
      arg === '--environment'
      || arg.startsWith('--environment=')
      || arg === '--on'
      || arg.startsWith('--on='),
  )
  if (hasEnvOrOn) return [...args]
  if (args.length > 0 && (args[0] === '--version' || args[0] === '-v' || args[0] === '--help')) {
    return [...args]
  }
  const out = [...args]
  const jsonIdx = out.lastIndexOf('--json')
  if (jsonIdx >= 0) {
    out.splice(jsonIdx, 0, '--environment', 'local')
  } else {
    out.push('--environment', 'local')
  }
  return out
}

// ---------------------------------------------------------------------------
// 1. Five-Level Host Capability Classification (ADR-0009 §1.4, fixing relayed-wsl:)
// ---------------------------------------------------------------------------

/**
 * 5-level host classification in strict priority order (first match wins):
 *   1. empty / undefined / null / 'local'  -> 'local'
 *   2. /^relayed-wsl:/i                     -> 'relayed-wsl'
 *   3. /^wsl(?::|$)/i (or WSL UNC path)     -> 'wsl'
 *   4. /^(?:paired|server|env|environment|orca-server):/i (or targetServer / kind==='environment') -> 'paired-server'
 *   5. any other non-empty hostId           -> 'ssh'
 */
export function classifyHostKind(
  hostId: string | null | undefined,
  opts?: { readonly kind?: string | null; readonly workspacePath?: string | null; readonly targetServer?: string | null },
): HostKind {
  const cleanTargetServer = nonEmptyString(opts?.targetServer)
  const cleanHostId = nonEmptyString(hostId)
  const cleanKind = nonEmptyString(opts?.kind).toLowerCase()
  const cleanPath = nonEmptyString(opts?.workspacePath)

  // Priority 2 & 3 checked on hostId before targetServer only if hostId is explicitly relayed-wsl/wsl;
  // explicit targetServer means paired-server when hostId isn't WSL/relayed-wsl.
  if (RELAYED_WSL_HOST_RE.test(cleanHostId)) return 'relayed-wsl'
  if (WSL_HOST_PREFIX_RE.test(cleanHostId)) return 'wsl'
  if (cleanTargetServer) {
    if (RELAYED_WSL_HOST_RE.test(cleanTargetServer)) return 'relayed-wsl'
    if (WSL_HOST_PREFIX_RE.test(cleanTargetServer)) return 'wsl'
    return 'paired-server'
  }
  if (!cleanHostId || cleanHostId.toLowerCase() === 'local') {
    if (cleanPath && WSL_PATH_RE.test(cleanPath)) return 'wsl'
    if (cleanKind === 'environment') return 'paired-server'
    return 'local'
  }
  if (cleanKind === 'environment' || PAIRED_SERVER_PREFIX_RE.test(cleanHostId)) {
    return 'paired-server'
  }
  return 'ssh'
}

export function isLocalHostId(hostId: string | null | undefined): boolean {
  return classifyHostKind(hostId) === 'local'
}

/**
 * Check whether a local directory (or one of its ancestors) contains a `.git` directory or worktree `.git` file.
 * ONLY called on verified `local` paths (never called on WSL / relayed-wsl / remote paths).
 */
export async function isGitRepository(workspacePath: string | null | undefined): Promise<boolean> {
  const clean = nonEmptyString(workspacePath)
  if (!clean) return false
  let current = path.resolve(clean)
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const st = await fs.lstat(path.join(current, '.git'))
      if (st.isDirectory() || st.isFile()) return true
    } catch {
      // keep walking upward
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return false
}

/**
 * Full 5-level `EnvironmentCapability` classifier per ADR-0009 §1.4.
 * Strictly zero WSL wakeup: NEVER touches filesystem on `relayed-wsl`, `wsl`, `paired-server`, or `ssh`.
 */
export async function classifyEnvironmentCapability(
  params: ClassifyEnvironmentParams = {},
): Promise<EnvironmentCapability> {
  const cleanTargetServer = nonEmptyString(params.targetServer)
  const cleanHostId = nonEmptyString(params.hostId)
  const cleanPath = nonEmptyString(params.workspacePath)
  const hostKind = classifyHostKind(params.hostId, {
    kind: params.kind,
    workspacePath: params.workspacePath,
    targetServer: params.targetServer,
  })

  let resolvedHostId = 'local'
  if (hostKind === 'paired-server') {
    resolvedHostId = cleanTargetServer || cleanHostId || 'paired-server'
  } else if (hostKind !== 'local') {
    resolvedHostId = cleanHostId || cleanTargetServer || hostKind
  }

  let resolvedIsGitRepo = false
  if (hostKind === 'local') {
    if (typeof params.isGitRepo === 'boolean') {
      resolvedIsGitRepo = params.isGitRepo
    } else if (cleanPath) {
      resolvedIsGitRepo = await isGitRepository(cleanPath)
    }
  } else if (typeof params.isGitRepo === 'boolean') {
    resolvedIsGitRepo = params.isGitRepo
  }

  const degradedCapabilities: string[] = []
  const prohibitedClaims: string[] = []
  let manifestUnavailableReason: string | null = null

  if (hostKind === 'local') {
    if (cleanPath && !resolvedIsGitRepo) {
      degradedCapabilities.push('new_child_worktree_requires_git')
    }
  } else if (hostKind === 'relayed-wsl') {
    manifestUnavailableReason = 'relayed_wsl_host_forbidden'
    degradedCapabilities.push(
      'panel_quick_dispatch_disabled',
      'path_a_on_target_refused',
      'new_child_worktree_forbidden',
      'local_model_probe_forbidden',
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
    )
    prohibitedClaims.push(
      'relayed_wsl_panel_dispatch_supported',
      'relayed_wsl_agent_server_route_supported',
      'wsl_wakeup_allowed',
    )
  } else if (hostKind === 'wsl') {
    manifestUnavailableReason = 'wsl_zero_wakeup_policy'
    degradedCapabilities.push(
      'panel_quick_dispatch_disabled',
      'path_a_on_target_refused',
      'new_child_worktree_forbidden',
      'local_model_probe_forbidden',
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
    )
    prohibitedClaims.push(
      'wsl_panel_quick_dispatch_supported',
      'wsl_wakeup_allowed',
    )
  } else if (hostKind === 'paired-server') {
    manifestUnavailableReason = 'remote_environment_unavailable'
    degradedCapabilities.push(
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
      'worktree_current_forbidden_with_on',
      'remote_model_probe_unverified',
      'panel_quick_dispatch_disabled',
    )
    prohibitedClaims.push('local_filesystem_visible_to_remote_worker')
  } else {
    // ssh
    manifestUnavailableReason = 'remote_environment_unavailable'
    degradedCapabilities.push(
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
      'ssh_new_worktree_forbidden',
      'ssh_on_target_forbidden',
      'remote_model_probe_unverified',
      'panel_quick_dispatch_disabled',
    )
    prohibitedClaims.push(
      'ssh_supports_new_child_worktree',
      'local_cli_routing_on_ssh',
    )
  }

  const serverName =
    hostKind === 'paired-server'
      ? resolvedHostId.replace(PAIRED_SERVER_PREFIX_RE, '') || resolvedHostId
      : null

  return {
    hostKind,
    hostId: resolvedHostId,
    serverName,
    workspacePath: cleanPath || null,
    isGitRepo: resolvedIsGitRepo,
    quickDispatchAllowed: hostKind === 'local',
    canScanLocalManifest: hostKind === 'local',
    canScanLocalL3Prompts: hostKind === 'local',
    manifestUnavailableReason,
    degradedCapabilities,
    prohibitedClaims,
  }
}

// ---------------------------------------------------------------------------
// 2. CLI Binary Discovery, Caching & UTF-8 / Windows .cmd Guardrails
// ---------------------------------------------------------------------------

export function argvTextLimitBytes(platform: NodeJS.Platform | string = process.platform): number {
  return platform === 'win32' ? WINDOWS_ARGV_TEXT_LIMIT_BYTES : POSIX_ARGV_TEXT_LIMIT_BYTES
}

export function checkCliTextGuard(
  text: string,
  opts?: { readonly platform?: NodeJS.Platform | string; readonly cliPath?: string | null },
): CliTextGuardResult {
  const platform = opts?.platform ?? process.platform
  const bytes = Buffer.byteLength(text, 'utf8')
  const limit = argvTextLimitBytes(platform)
  if (bytes > limit) {
    return {
      ok: false,
      reason: 'argv_too_large',
      bytes,
      limit,
      message: `提示词 UTF-8 长度（${bytes} B）超过 CLI 安全阈值（${limit} B）`,
    }
  }
  const effectiveCli = opts?.cliPath ?? (platform === 'win32' ? 'orca.cmd' : 'orca')
  if (platform === 'win32' && WINDOWS_BATCH_RE.test(effectiveCli) && CMD_UNSAFE_RE.test(text)) {
    return {
      ok: false,
      reason: 'cmd_unsafe',
      bytes,
      limit,
      message: `提示词包含 Windows cmd.exe 不安全字符（% / ! / 换行 / NUL），禁止经 ${effectiveCli} 直接传参`,
    }
  }
  return { ok: true, bytes, limit }
}

/**
 * Atomically write oversized (or Windows `.cmd`-unsafe) prompt text to `<spillDir>/<ts>-<rand8>.md`
 * with directory mode `0700` and file mode `0600`, returning a short pointer prompt safe for CLI argv.
 */
export async function materializeOversizedPrompt(
  text: string,
  opts: { readonly spillDir: string; readonly now?: () => number },
): Promise<{ readonly promptFile: string; readonly shortPrompt: string }> {
  const spillDir = path.resolve(opts.spillDir)
  await fs.mkdir(spillDir, { recursive: true, mode: 0o700 })
  try {
    await fs.chmod(spillDir, 0o700)
  } catch {
    // best-effort on platforms without POSIX chmod semantics
  }
  const ts = Math.floor((opts.now ?? Date.now)())
  const rand8 = crypto.randomBytes(4).toString('hex')
  const fileName = `${ts}-${rand8}.md`
  const promptFile = path.join(spillDir, fileName)
  const tmpFile = path.join(spillDir, `.${fileName}.${process.pid}.tmp`)
  await fs.writeFile(tmpFile, text, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.chmod(tmpFile, 0o600)
  } catch {
    // best-effort on Windows
  }
  await fs.rename(tmpFile, promptFile)
  try {
    await fs.chmod(promptFile, 0o600)
  } catch {
    // best-effort on Windows
  }
  const shortPrompt = `Please read the full prompt from ${promptFile} and follow every instruction inside it.`
  return { promptFile, shortPrompt }
}

/**
 * Guard a CLI prompt text against UTF-8 byte ceiling and Windows `.cmd` metacharacters.
 * When `spillDir` is provided and the text fails the guard, atomically spills to a `0600` file
 * and returns a short pointer prompt.
 */
export async function prepareGuardedCliText(
  text: string,
  opts?: {
    readonly platform?: NodeJS.Platform | string
    readonly cliPath?: string | null
    readonly spillDir?: string
    readonly now?: () => number
  },
): Promise<PreparedCliTextResult> {
  const guard = checkCliTextGuard(text, { platform: opts?.platform, cliPath: opts?.cliPath })
  if (guard.ok) {
    return { ok: true, spilled: false, text, bytes: guard.bytes, limit: guard.limit }
  }
  const spillDir = nonEmptyString(opts?.spillDir)
  if (!spillDir) {
    return {
      ok: false,
      reason: guard.reason,
      bytes: guard.bytes,
      limit: guard.limit,
      message: guard.message,
    }
  }
  try {
    const { promptFile, shortPrompt } = await materializeOversizedPrompt(text, {
      spillDir,
      now: opts?.now,
    })
    return {
      ok: true,
      spilled: true,
      text: shortPrompt,
      promptFile,
      originalBytes: guard.bytes,
      limit: guard.limit,
      reason: guard.reason,
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'spill_failed',
      bytes: guard.bytes,
      limit: guard.limit,
      message: `无法将超长提示词落盘到 ${spillDir}：${sanitizeCliErrorText(err instanceof Error ? err.message : String(err))}`,
    }
  }
}

function defaultCommandName(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv): string {
  if (nonEmptyString(env.ORCA_DEV_REPO_ROOT)) return 'orca-dev'
  if (platform === 'linux') return 'orca-ide'
  if (platform === 'win32') return 'orca.cmd'
  return 'orca'
}

function pathDirsFromEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform | string): string[] {
  const raw = platform === 'win32' ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '')
  if (!raw) return []
  const sep = platform === 'win32' ? ';' : ':'
  return raw
    .split(sep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry.length > 0)
}

/** Ordered list of Orca CLI candidate paths (`PATH` + platform built-in paths). */
export function listOrcaCliCandidates(opts?: {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform | string
  readonly homedir?: string
}): string[] {
  const env = opts?.env ?? process.env
  const platform = opts?.platform ?? process.platform
  const home = opts?.homedir ?? os.homedir()
  const join = platform === 'win32' ? path.win32.join : path.posix.join

  const seen = new Set<string>()
  const out: string[] = []
  const add = (candidate: string): void => {
    const clean = candidate.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    out.push(clean)
  }

  const hasDevRoot = Boolean(nonEmptyString(env.ORCA_DEV_REPO_ROOT))
  const pathNames = hasDevRoot
    ? (platform === 'win32' ? ['orca-dev.cmd', 'orca-dev.exe', 'orca-dev'] : ['orca-dev'])
    : platform === 'win32'
      ? ['orca.cmd', 'orca.exe', 'orca']
      : platform === 'linux'
        ? ['orca-ide', 'orca']
        : ['orca']

  for (const dir of pathDirsFromEnv(env, platform)) {
    for (const name of pathNames) {
      add(join(dir, name))
    }
  }

  if (hasDevRoot) return out

  if (platform === 'darwin') {
    add('/Applications/Orca.app/Contents/Resources/bin/orca')
    add('/Applications/Orca.app/Contents/Resources/cli/orca')
    add('/Applications/Orca.app/Contents/MacOS/orca')
    add('/opt/homebrew/bin/orca')
    add('/usr/local/bin/orca')
    if (home) {
      add(join(home, '.orca', 'bin', 'orca'))
      add(join(home, '.local', 'bin', 'orca'))
    }
  } else if (platform === 'linux') {
    add('/usr/local/bin/orca-ide')
    add('/usr/local/bin/orca')
    add('/usr/bin/orca-ide')
    add('/usr/bin/orca')
    if (home) {
      add(join(home, '.orca', 'bin', 'orca-ide'))
      add(join(home, '.orca', 'bin', 'orca'))
      add(join(home, '.local', 'bin', 'orca-ide'))
      add(join(home, '.local', 'bin', 'orca'))
    }
  } else if (platform === 'win32') {
    const localAppData = nonEmptyString(env.LOCALAPPDATA)
    const programFiles = nonEmptyString(env.PROGRAMFILES)
    if (localAppData) {
      add(join(localAppData, 'Programs', 'Orca', 'resources', 'cli', 'orca.cmd'))
      add(join(localAppData, 'Programs', 'Orca', 'orca.cmd'))
      add(join(localAppData, 'Orca', 'orca.cmd'))
    }
    if (programFiles) {
      add(join(programFiles, 'Orca', 'resources', 'cli', 'orca.cmd'))
      add(join(programFiles, 'Orca', 'orca.cmd'))
    }
    if (home) {
      add(join(home, '.orca', 'bin', 'orca.cmd'))
    }
  }

  return out
}

async function defaultCheckExecutable(candidatePath: string, platform: NodeJS.Platform | string): Promise<boolean> {
  try {
    const stat = await fs.stat(candidatePath)
    if (!stat.isFile()) return false
    await fs.access(candidatePath, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function cacheKeyFor(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv, homedir: string): string {
  const pathVal = platform === 'win32' ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '')
  return JSON.stringify([
    platform,
    env.ORCA_CLI_COMMAND ?? '',
    env.ORCA_DEV_REPO_ROOT ?? '',
    pathVal,
    homedir,
  ])
}

/**
 * Resolve local `orca` binary path (`ORCA_CLI_COMMAND` -> `ORCA_DEV_REPO_ROOT` -> `PATH` -> platform built-in paths)
 * with `X_OK` check and 10-minute TTL cache (automatically invalidated on `ENOENT`).
 */
export async function resolveOrcaCliPath(deps: ResolveOrcaCliDeps = {}): Promise<string> {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const homedir = deps.homedir ?? os.homedir()
  const now = deps.now ?? Date.now
  const key = cacheKeyFor(platform, env, homedir)
  const currentMs = now()

  if (!deps.bypassCache && cachedCli && cachedCli.key === key && currentMs < cachedCli.expiresAt) {
    return cachedCli.cliPath
  }

  const configured = nonEmptyString(env.ORCA_CLI_COMMAND)
  let resolved: string
  if (configured) {
    resolved = configured
  } else {
    const checkExec = deps.checkExecutable ?? ((p: string) => defaultCheckExecutable(p, platform))
    const candidates = listOrcaCliCandidates({ env, platform, homedir })
    let found: string | null = null
    for (const candidate of candidates) {
      if (await checkExec(candidate)) {
        found = candidate
        break
      }
    }
    resolved = found ?? defaultCommandName(platform, env)
  }

  if (!deps.bypassCache) {
    cachedCli = {
      cliPath: resolved,
      expiresAt: currentMs + ORCA_CLI_CACHE_TTL_MS,
      key,
    }
  }
  return resolved
}

function quoteCmdArg(arg: string): string {
  const doubled = arg
    .replace(/(\\*)"/g, (_, backslashes: string) => `${backslashes}${backslashes}""`)
    .replace(/(\\+)$/, '$1$1')
  return `"${doubled}"`
}

export function buildWindowsBatchInvocation(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { readonly file: string; readonly args: readonly string[] } {
  const argv = [command, ...args]
  for (const part of argv) {
    if (CMD_UNSAFE_RE.test(part)) {
      throw Object.assign(
        new Error(`Unsafe character in Orca CLI argument; cannot run ${command} through cmd.exe safely`),
        { code: 'EINVAL' },
      )
    }
  }
  const line = argv.map(quoteCmdArg).join(' ')
  return {
    file: env.ComSpec || 'cmd.exe',
    // /d skips AutoRun; /s strips only the outer quotes of the wrapped line
    args: ['/d', '/s', '/c', `"${line}"`],
  }
}

function defaultExecFileRunner(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsLike,
): Promise<ExecFileOutput> {
  return new Promise<ExecFileOutput>((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      {
        shell: false,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        env: options.env,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        encoding: 'utf8',
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err)
          return
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
        })
      },
    )
  })
}

// ---------------------------------------------------------------------------
// 3. JSON Parsing, Display Error Sanitization & Controlled Subprocess Runner
// ---------------------------------------------------------------------------

export function safeJsonParse(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        return null
      }
    }
    return null
  }
}

export function parseCliJsonOutput(stdout: unknown, stderr?: unknown): Record<string, unknown> | null {
  for (const stream of [stdout, stderr]) {
    const direct = safeJsonParse(stream)
    if (direct) return direct
  }
  const combined = `${typeof stdout === 'string' ? stdout : ''}\n${typeof stderr === 'string' ? stderr : ''}`
  return safeJsonParse(combined)
}

function parseJsonReceipt(rawStdout: unknown): Record<string, unknown> | null {
  const record = safeJsonParse(rawStdout)
  if (!record) return null
  if (record.ok === false || record.success === false || record.sent === false) return null
  if (typeof record.error === 'string' && record.error.trim() !== '') return null
  if (record.error && typeof record.error === 'object') return null
  return record
}

/**
 * Sanitize raw CLI stderr/error messages before displaying to users:
 * strips `Command failed: ...` lines, strips `--prompt ...`, and redacts `orca_session_id:*` /
 * `structured-agent-session-*` handles.
 */
export function sanitizeCliErrorText(raw: string): string {
  const cleanedLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^Command failed:/i.test(line))
  let text = cleanedLines.join(' ').trim()
  if (!text) return 'Orca CLI 执行失败'
  text = text
    .replace(/\s+--prompt\b[\s\S]*$/i, '')
    .replace(/orca_session_id:[^\s"'`,)]+/gi, 'orca_session_id:<redacted>')
    .replace(/structured-agent-session-[^\s"'`,)]+/gi, '<session>')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'Orca CLI 执行失败'
  return text.length > 240 ? `${text.slice(0, 237)}...` : text
}

function describeCliError(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { stderr?: unknown; message?: unknown }
    const stderr = typeof rec.stderr === 'string' ? rec.stderr.trim() : ''
    if (stderr) return sanitizeCliErrorText(stderr)
    if (typeof rec.message === 'string' && rec.message.trim() !== '') {
      return sanitizeCliErrorText(rec.message.trim())
    }
  }
  return sanitizeCliErrorText(String(err))
}

function extractStructuredCliError(
  rawStdout: unknown,
  rawStderr?: unknown,
): { code?: string; message?: string; parsed: Record<string, unknown> | null } | null {
  const parsed = parseCliJsonOutput(rawStdout, rawStderr)
  if (!parsed) return null
  if (parsed.ok === false && parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)) {
    const errObj = parsed.error as { code?: unknown; message?: unknown }
    return {
      code: typeof errObj.code === 'string' ? errObj.code : undefined,
      message: typeof errObj.message === 'string' ? errObj.message : undefined,
      parsed,
    }
  }
  return { parsed }
}

/**
 * Controlled local Orca CLI JSON executor.
 * Enforces local-only host gate, 6-var `ORCA_*` env stripping, `--environment local` pinning,
 * UTF-8 / `.cmd` guardrails, `{ shell: false }`, `8 MiB` maxBuffer, and `ENOENT` cache invalidation.
 */
export async function runOrcaCliJson(
  params: RunOrcaCliJsonParams,
  deps: OrcaCliTransportDeps = {},
): Promise<RunOrcaCliJsonResult> {
  const hostKind = classifyHostKind(params.hostId)
  if (hostKind !== 'local') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      errorCode: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
      message: `非本机宿主（${hostKind}: ${String(params.hostId ?? '')}）不支持本地 Orca CLI 调用`,
    }
  }

  const baseEnv = deps.env ?? process.env
  const childEnv = sanitizeChildEnv(baseEnv)
  const platform = deps.platform ?? process.platform
  const resolveCli = deps.resolveCli ?? resolveOrcaCliPath
  const invalidate = deps.invalidateCache ?? invalidateOrcaCliCache
  const execFileRunner = deps.execFile ?? defaultExecFileRunner
  const timeout =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? params.timeoutMs
      : typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0
        ? deps.timeoutMs
        : ORCA_CLI_TIMEOUT_QUERY_MS
  const maxBuffer =
    typeof params.maxBufferBytes === 'number' && params.maxBufferBytes > 0
      ? params.maxBufferBytes
      : ORCA_CLI_MAX_BUFFER_BYTES

  const cliPath = await resolveCli(deps)
  if (!cliPath || cliPath.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'cli_not_found',
      message: '未找到可用的 Orca CLI',
    }
  }

  if (Array.isArray(params.guardedTexts)) {
    for (const text of params.guardedTexts) {
      const guard = checkCliTextGuard(text, { platform, cliPath })
      if (!guard.ok) {
        return {
          ok: false,
          code: 'relay_failed',
          reason: guard.reason,
          message: guard.message,
        }
      }
    }
  }

  const finalArgs = params.pinLocalEnvironment === false
    ? [...params.args]
    : appendLocalEnvironmentArg(params.args)

  let file = cliPath
  let args: readonly string[] = finalArgs
  let options: ExecFileOptionsLike = {
    shell: false,
    timeout,
    maxBuffer,
    env: childEnv,
    ...(nonEmptyString(params.cwd) ? { cwd: nonEmptyString(params.cwd) } : {}),
  }

  if (platform === 'win32' && WINDOWS_BATCH_RE.test(cliPath)) {
    try {
      const invocation = buildWindowsBatchInvocation(cliPath, finalArgs, childEnv)
      file = invocation.file
      args = invocation.args
      options = {
        shell: false,
        timeout,
        maxBuffer,
        env: childEnv,
        ...(nonEmptyString(params.cwd) ? { cwd: nonEmptyString(params.cwd) } : {}),
        windowsVerbatimArguments: true,
      }
    } catch (err) {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'cmd_unsafe',
        message: describeCliError(err),
        err,
      }
    }
  }

  let output: ExecFileOutput
  try {
    output = await execFileRunner(file, args, options)
  } catch (err) {
    const errRec = (err && typeof err === 'object' ? err : {}) as {
      code?: unknown
      killed?: unknown
      signal?: unknown
      stdout?: unknown
      stderr?: unknown
    }
    const rawStdout = typeof errRec.stdout === 'string' ? errRec.stdout : ''
    const rawStderr = typeof errRec.stderr === 'string' ? errRec.stderr : ''

    if (errRec.code === 'ENOENT') {
      invalidate()
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'enoent',
        errorCode: 'ENOENT',
        exitCode: 'ENOENT',
        stdout: rawStdout,
        stderr: rawStderr,
        parsed: null,
        err,
        message: `未找到 Orca CLI：${describeCliError(err)}`,
      }
    }
    if (errRec.killed === true || errRec.code === 'ETIMEDOUT' || errRec.signal === 'SIGTERM' || errRec.signal === 'SIGKILL') {
      const structured = extractStructuredCliError(rawStdout, rawStderr)
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'timeout',
        errorCode: structured?.code ?? 'ETIMEDOUT',
        exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
        stdout: rawStdout,
        stderr: rawStderr,
        parsed: structured?.parsed ?? null,
        err,
        message: `Orca CLI 调用超时（>${timeout} ms）`,
      }
    }
    if (params.allowNonZeroJson === true) {
      const diagObj = safeJsonParse(rawStdout)
      if (diagObj) {
        const inner =
          diagObj.result && typeof diagObj.result === 'object' && !Array.isArray(diagObj.result)
            ? (diagObj.result as Record<string, unknown>)
            : diagObj
        return {
          ok: true,
          cliPath,
          receipt: diagObj,
          result: inner,
          stdout: rawStdout,
          stderr: rawStderr,
        }
      }
    }
    const structured = extractStructuredCliError(rawStdout, rawStderr)
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'non_zero_exit',
      errorCode: structured?.code,
      exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
      stdout: rawStdout,
      stderr: rawStderr,
      parsed: structured?.parsed ?? null,
      err,
      message: structured?.message ? sanitizeCliErrorText(structured.message) : describeCliError(err),
    }
  }

  const receipt = params.allowNonZeroJson === true
    ? safeJsonParse(output?.stdout)
    : parseJsonReceipt(output?.stdout)
  if (!receipt) {
    const structured = extractStructuredCliError(output?.stdout, output?.stderr)
    return {
      ok: false,
      code: 'relay_failed',
      reason: structured?.code || structured?.message ? 'non_zero_exit' : 'invalid_receipt',
      errorCode: structured?.code,
      stdout: output?.stdout ?? '',
      stderr: output?.stderr ?? '',
      parsed: structured?.parsed ?? null,
      message: structured?.message
        ? sanitizeCliErrorText(structured.message)
        : 'Orca CLI 未返回有效的 JSON 成功回执',
    }
  }

  const inner =
    receipt.result && typeof receipt.result === 'object' && !Array.isArray(receipt.result)
      ? (receipt.result as Record<string, unknown>)
      : receipt

  return {
    ok: true,
    cliPath,
    receipt,
    result: inner,
    stdout: output?.stdout ?? '',
    stderr: output?.stderr ?? '',
  }
}

/**
 * Controlled local Orca CLI plain-text executor (for commands like `orca orchestration brief`
 * that may output raw Markdown instead of JSON).
 */
export async function runOrcaCliText(
  params: RunOrcaCliTextParams,
  deps: OrcaCliTransportDeps = {},
): Promise<RunOrcaCliTextResult> {
  const hostKind = classifyHostKind(params.hostId)
  if (hostKind !== 'local') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      errorCode: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
      message: `非本机宿主（${hostKind}: ${String(params.hostId ?? '')}）不支持本地 Orca CLI 调用`,
    }
  }

  const baseEnv = deps.env ?? process.env
  const childEnv = sanitizeChildEnv(baseEnv)
  const platform = deps.platform ?? process.platform
  const resolveCli = deps.resolveCli ?? resolveOrcaCliPath
  const invalidate = deps.invalidateCache ?? invalidateOrcaCliCache
  const execFileRunner = deps.execFile ?? defaultExecFileRunner
  const timeout =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? params.timeoutMs
      : typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0
        ? deps.timeoutMs
        : ORCA_CLI_TIMEOUT_READ_MS
  const maxBuffer =
    typeof params.maxBufferBytes === 'number' && params.maxBufferBytes > 0
      ? params.maxBufferBytes
      : ORCA_CLI_MAX_BUFFER_BYTES

  const cliPath = await resolveCli(deps)
  if (!cliPath || cliPath.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'cli_not_found',
      message: '未找到可用的 Orca CLI',
    }
  }

  if (Array.isArray(params.guardedTexts)) {
    for (const text of params.guardedTexts) {
      const guard = checkCliTextGuard(text, { platform, cliPath })
      if (!guard.ok) {
        return {
          ok: false,
          code: 'relay_failed',
          reason: guard.reason,
          message: guard.message,
        }
      }
    }
  }

  const finalArgs = params.pinLocalEnvironment === false
    ? [...params.args]
    : appendLocalEnvironmentArg(params.args)

  let file = cliPath
  let args: readonly string[] = finalArgs
  let options: ExecFileOptionsLike = {
    shell: false,
    timeout,
    maxBuffer,
    env: childEnv,
    ...(nonEmptyString(params.cwd) ? { cwd: nonEmptyString(params.cwd) } : {}),
  }

  if (platform === 'win32' && WINDOWS_BATCH_RE.test(cliPath)) {
    try {
      const invocation = buildWindowsBatchInvocation(cliPath, finalArgs, childEnv)
      file = invocation.file
      args = invocation.args
      options = {
        shell: false,
        timeout,
        maxBuffer,
        env: childEnv,
        ...(nonEmptyString(params.cwd) ? { cwd: nonEmptyString(params.cwd) } : {}),
        windowsVerbatimArguments: true,
      }
    } catch (err) {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'cmd_unsafe',
        message: describeCliError(err),
      }
    }
  }

  try {
    const output = await execFileRunner(file, args, options)
    return {
      ok: true,
      cliPath,
      stdout: output?.stdout ?? '',
      stderr: output?.stderr ?? '',
    }
  } catch (err) {
    const errRec = (err && typeof err === 'object' ? err : {}) as {
      code?: unknown
      killed?: unknown
      signal?: unknown
      stdout?: unknown
      stderr?: unknown
    }
    if (errRec.code === 'ENOENT') {
      invalidate()
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'enoent',
        errorCode: 'ENOENT',
        exitCode: 'ENOENT',
        message: `未找到 Orca CLI：${describeCliError(err)}`,
      }
    }
    if (errRec.killed === true || errRec.code === 'ETIMEDOUT' || errRec.signal === 'SIGTERM' || errRec.signal === 'SIGKILL') {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'timeout',
        errorCode: 'ETIMEDOUT',
        exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
        message: `Orca CLI 调用超时（>${timeout} ms）`,
      }
    }
    const structured = extractStructuredCliError(errRec.stdout, errRec.stderr)
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'non_zero_exit',
      errorCode: structured?.code,
      exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
      message: structured?.message ? sanitizeCliErrorText(structured.message) : describeCliError(err),
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Runtime Capabilities Probe (10-min TTL, single-flight, fail-open, Host API hooks)
// ---------------------------------------------------------------------------

function parseSemverTuple(version: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** Compare semver major.minor.patch tuples; returns true when `version >= minVersion`. */
export function isOrcaVersionSupported(
  version: string | null | undefined,
  minVersion: string = MIN_ORCA_VERSION,
): boolean {
  if (!version) return true
  const actual = parseSemverTuple(version)
  const min = parseSemverTuple(minVersion)
  if (!actual || !min) return true
  for (let i = 0; i < 3; i += 1) {
    if (actual[i]! > min[i]!) return true
    if (actual[i]! < min[i]!) return false
  }
  return true
}

function buildFeaturesFromCapabilities(
  caps: ReadonlySet<string>,
  hostHas?: (capability: string) => boolean,
): OrcaRuntimeCapabilities['features'] {
  const checkHost = (cap: string): boolean => {
    try {
      return typeof hostHas === 'function' ? Boolean(hostHas(cap)) : false
    } catch {
      return false
    }
  }
  return {
    orchestrationContractV1: caps.has('orchestration.contract.v1'),
    workerLaunchPrefsV1: caps.has('orchestration.worker-launch-preferences.v1'),
    workerAutoReleaseV1: caps.has('orchestration.worker-auto-release.v1'),
    chatLineageV1: caps.has('orchestration.chat-lineage.v1'),
    agentLaunchSurfaceV1: caps.has('agent.launch.surface.v1'),
    dshModelV1: caps.has('agent.launch.dsh-model.v1'),
    opencode2ResumeV1: caps.has('agent-session.opencode2-resume.v1'),
    hostChatLaunchApi: checkHost('chat.launch') || checkHost('agent.launch.surface'),
    hostOrchestrationApi: checkHost('orchestration.runs') || checkHost('orchestration.read'),
  }
}

function createFailOpenCapabilities(
  nowMs: number,
  hostApiVersion: string | null,
  hostHas?: (capability: string) => boolean,
): OrcaRuntimeCapabilities {
  return {
    orcaVersion: null,
    hostApiVersion,
    probedAt: nowMs,
    probeSucceeded: false,
    capabilities: BASELINE_ORCA_CAPABILITIES,
    features: buildFeaturesFromCapabilities(BASELINE_ORCA_CAPABILITIES, hostHas),
  }
}

/**
 * Lazily probe Orca runtime capabilities via `orca status --environment local --json`.
 * - 10-minute TTL cache with single-flight coalescing and `8s` timeout.
 * - Fails OPEN to the verified `>=1.4.314` baseline on transient CLI errors/timeouts so workspace
 *   activation is never blocked, emitting a single diagnostic warning via `deps.onWarning`.
 * - Reserves future Host API feature-detection hooks (`hostChatLaunchApi` / `hostOrchestrationApi`).
 */
export async function probeRuntimeCapabilities(
  deps: ProbeRuntimeCapabilitiesDeps = {},
): Promise<OrcaRuntimeCapabilities> {
  const now = deps.now ?? Date.now
  const currentMs = now()
  const hostApiVersion = nonEmptyString(deps.hostApiVersion) || null

  if (!deps.forceRefresh && cachedCapabilities && currentMs < cachedCapabilities.expiresAt) {
    return cachedCapabilities.value
  }

  if (inFlightCapabilities) {
    return inFlightCapabilities
  }

  const runProbe = async (): Promise<OrcaRuntimeCapabilities> => {
    const res = await runOrcaCliJson(
      {
        args: ['status', '--json'],
        timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
      },
      deps,
    )
    const probedAt = now()
    if (!res.ok) {
      deps.onWarning?.(`orca status probe failed (${res.reason}); failing open to >=${MIN_ORCA_VERSION} baseline: ${res.message}`)
      const fallback = createFailOpenCapabilities(probedAt, hostApiVersion, deps.hostHas)
      cachedCapabilities = { value: fallback, expiresAt: probedAt + ORCA_CAPABILITIES_CACHE_TTL_MS }
      return fallback
    }

    const runtimeObj =
      res.result.runtime && typeof res.result.runtime === 'object' && !Array.isArray(res.result.runtime)
        ? (res.result.runtime as Record<string, unknown>)
        : {}
    const appObj =
      res.result.app && typeof res.result.app === 'object' && !Array.isArray(res.result.app)
        ? (res.result.app as Record<string, unknown>)
        : {}

    const orcaVersion =
      nonEmptyString(runtimeObj.appVersion)
      || nonEmptyString(runtimeObj.version)
      || nonEmptyString(appObj.version)
      || nonEmptyString(res.result.version)
      || null

    const rawCaps = Array.isArray(runtimeObj.capabilities)
      ? runtimeObj.capabilities
      : Array.isArray(res.result.capabilities)
        ? res.result.capabilities
        : []
    const capSet = new Set<string>()
    for (const c of rawCaps) {
      const clean = nonEmptyString(c)
      if (clean) capSet.add(clean)
    }

    const effectiveCaps: ReadonlySet<string> = capSet.size > 0 ? capSet : BASELINE_ORCA_CAPABILITIES
    const capabilities: OrcaRuntimeCapabilities = {
      orcaVersion,
      hostApiVersion: hostApiVersion ?? (nonEmptyString(runtimeObj.hostApiVersion) || null),
      probedAt,
      probeSucceeded: true,
      capabilities: effectiveCaps,
      features: buildFeaturesFromCapabilities(effectiveCaps, deps.hostHas),
    }

    cachedCapabilities = {
      value: capabilities,
      expiresAt: probedAt + ORCA_CAPABILITIES_CACHE_TTL_MS,
    }
    return capabilities
  }

  inFlightCapabilities = runProbe().finally(() => {
    inFlightCapabilities = null
  })
  return inFlightCapabilities
}
