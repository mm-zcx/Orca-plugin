/**
 * src/shared/plugin-data-dir.ts — Pure path derivation for Orca FlowDeck dataDir,
 * IPC discovery file, unified config, cooldowns, plans, and UI preferences (ADR-0008 §1.1 & §2.2).
 *
 * Resolution precedence:
 *   explicit arg -> `ORCA_FLOWDECK_DATA_DIR` -> host setting `dataDir` (via pointer) -> `<home>/.orca/flowdeck`
 *
 * Pure ES2020 (zero Node built-ins).
 */

export type EnvLookup =
  | Record<string, string | undefined>
  | { get(name: string): string | undefined | null }

export interface ResolvePluginDataDirOptions {
  env?: EnvLookup | null
  homeDir?: string | null
  platform?: 'win32' | 'posix'
}

export const FLOWDECK_DATA_DIR_ENV = 'ORCA_FLOWDECK_DATA_DIR'
export const FLOWDECK_REAL_HOME_ENV = 'ORCA_FLOWDECK_REAL_HOME'
export const FLOWDECK_DATA_DIR_SETTING_KEY = 'dataDir'
export const FLOWDECK_DATA_DIR_POINTER_FILE = 'data-dir.json'
export const FLOWDECK_DISCOVERY_FILE_NAME = 'flowdeck-ipc.json'
export const FLOWDECK_CONFIG_FILE_NAME = 'config.json'
export const FLOWDECK_COOLDOWNS_FILE_NAME = 'cooldowns.json'
export const FLOWDECK_MIGRATION_STATE_FILE_NAME = 'migration-state.json'

/** Aliases preserving engine compatibility with legacy imports. */
export const DECK_DATA_DIR_ENV = FLOWDECK_DATA_DIR_ENV
export const DECK_DATA_DIR_SETTING_KEY = FLOWDECK_DATA_DIR_SETTING_KEY
export const DECK_DATA_DIR_POINTER_FILE = FLOWDECK_DATA_DIR_POINTER_FILE

function readEnv(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

function isWindowsPathStyle(sample: string, platform?: 'win32' | 'posix'): boolean {
  if (platform === 'win32') return true
  if (platform === 'posix') return false
  return /^[a-zA-Z]:[\\/]/.test(sample) || sample.startsWith('\\\\') || sample.includes('\\')
}

function stripTrailingSeparators(input: string, isWin: boolean): string {
  if (!input) return ''
  if (isWin) {
    if (/^[a-zA-Z]:[\\/]+$/.test(input)) return input.slice(0, 2) + '\\'
    return input.replace(/[\\/]+$/, '')
  }
  if (/^\/+$/.test(input)) return '/'
  return input.replace(/\/+$/, '')
}

function normalizePath(input: string, isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const unified = isWin ? input.replace(/\//g, '\\') : input.replace(/\\/g, '/')
  let prefix = ''
  let rest = unified

  if (isWin) {
    const driveMatch = unified.match(/^([a-zA-Z]:)(\\?)(.*)$/)
    if (driveMatch) {
      prefix = driveMatch[1] + (driveMatch[2] ? '\\' : '')
      rest = driveMatch[3]
    } else if (unified.startsWith('\\\\')) {
      prefix = '\\\\'
      rest = unified.slice(2)
    }
  } else if (unified.startsWith('/')) {
    prefix = '/'
    rest = unified.slice(1)
  }

  const stack: string[] = []
  for (const part of rest.split(sep)) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!prefix) {
        stack.push('..')
      }
      continue
    }
    stack.push(part)
  }

  const joined = prefix + stack.join(sep)
  return stripTrailingSeparators(joined || (prefix || '.'), isWin)
}

function joinParts(base: string, segments: readonly string[], isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const cleanBase = stripTrailingSeparators(base, isWin)
  const suffix = segments.filter(Boolean).join(sep)
  if (!cleanBase) return normalizePath(suffix, isWin)
  const combined = cleanBase.endsWith(sep) ? cleanBase + suffix : cleanBase + sep + suffix
  return normalizePath(combined, isWin)
}

export function resolvePluginDataDir(options?: ResolvePluginDataDirOptions): string {
  const env = options?.env
  const platform = options?.platform

  const flowdeckEnv = readEnv(env, FLOWDECK_DATA_DIR_ENV)
  if (flowdeckEnv) {
    return normalizePath(flowdeckEnv, isWindowsPathStyle(flowdeckEnv, platform))
  }

  const explicit = readEnv(env, 'PLUGIN_DATA')
  if (explicit) {
    return normalizePath(explicit, isWindowsPathStyle(explicit, platform))
  }

  const home = typeof options?.homeDir === 'string' ? options.homeDir.trim() : ''
  if (home) {
    const isWin = isWindowsPathStyle(home, platform)
    return joinParts(home, ['.orca', 'flowdeck'], isWin)
  }

  return ''
}

export function resolvePluginCacheDir(options?: ResolvePluginDataDirOptions): string {
  const dataDir = resolvePluginDataDir(options)
  if (!dataDir) return ''
  return joinParts(dataDir, ['cache'], isWindowsPathStyle(dataDir, options?.platform))
}

export function resolveDiscoveryFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, [FLOWDECK_DISCOVERY_FILE_NAME], isWindowsPathStyle(clean, platform))
}

export function resolveHostWorkspaceFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['host-workspace.json'], isWindowsPathStyle(clean, platform))
}

export function resolveUiPrefsFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['ui-prefs.json'], isWindowsPathStyle(clean, platform))
}

export function resolveUnifiedConfigFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, [FLOWDECK_CONFIG_FILE_NAME], isWindowsPathStyle(clean, platform))
}

export function resolveCooldownsFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, [FLOWDECK_COOLDOWNS_FILE_NAME], isWindowsPathStyle(clean, platform))
}

export type FlowDeckDataDirSource = 'env' | 'setting' | 'default'
export type DeckDataDirSource = FlowDeckDataDirSource

export interface FlowDeckDataDirResolution {
  dataDir: string
  source: FlowDeckDataDirSource
}
export type DeckDataDirResolution = FlowDeckDataDirResolution

export interface ResolveFlowDeckDataDirOptions {
  env?: EnvLookup | null
  setting?: string | null
  homeDir?: string | null
  platform?: 'win32' | 'posix'
}
export type ResolveDeckDataDirOptions = ResolveFlowDeckDataDirOptions

export function defaultFlowDeckDataDir(homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (!home) return ''
  return joinParts(home, ['.orca', 'flowdeck'], isWindowsPathStyle(home, platform))
}
export const defaultDeckDataDir = defaultFlowDeckDataDir

export function resolveFlowDeckDataDirPointerPath(homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const base = defaultFlowDeckDataDir(homeDir, platform)
  if (!base) return ''
  return joinParts(base, [FLOWDECK_DATA_DIR_POINTER_FILE], isWindowsPathStyle(base, platform))
}
export const resolveDeckDataDirPointerPath = resolveFlowDeckDataDirPointerPath

export function expandFlowDeckDataDirSetting(setting: string | null | undefined, homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const raw = typeof setting === 'string' ? setting.trim() : ''
  if (!raw) return ''
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (raw === '~' || raw === '~/' || raw === '~\\') {
    return home ? normalizePath(home, isWindowsPathStyle(home, platform)) : ''
  }
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    if (!home) return ''
    return joinParts(home, [raw.slice(2)], isWindowsPathStyle(home, platform))
  }
  return normalizePath(raw, isWindowsPathStyle(raw, platform))
}
export const expandDeckDataDirSetting = expandFlowDeckDataDirSetting

export function resolveFlowDeckDataDir(options?: ResolveFlowDeckDataDirOptions): FlowDeckDataDirResolution {
  const envValue = readEnv(options?.env, FLOWDECK_DATA_DIR_ENV)
  if (envValue) {
    return { dataDir: normalizePath(envValue, isWindowsPathStyle(envValue, options?.platform)), source: 'env' }
  }
  const fromSetting = expandFlowDeckDataDirSetting(options?.setting, options?.homeDir, options?.platform)
  if (fromSetting) return { dataDir: fromSetting, source: 'setting' }
  const fallback = defaultFlowDeckDataDir(options?.homeDir, options?.platform)
  return { dataDir: fallback, source: 'default' }
}
export const resolveDeckDataDir = resolveFlowDeckDataDir
