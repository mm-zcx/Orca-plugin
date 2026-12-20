/**
 * Worker-side data directory resolution for Orca FlowDeck v1.0 (ADR-0008 §1.1 & §3.1):
 *   `ORCA_FLOWDECK_DATA_DIR` -> host setting `dataDir` -> `<home>/.orca/flowdeck`
 *
 * Mirrors `packages/flowdeck/src/shared/plugin-data-dir.ts` cleanly inside the
 * self-contained installable plugin directory, and keeps `<home>/.orca/flowdeck/data-dir.json`
 * synchronized so the thin MCP stdio process resolves the exact same directory.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'

export const DATA_DIR_ENV = 'ORCA_FLOWDECK_DATA_DIR'
export const REAL_HOME_ENV = 'ORCA_FLOWDECK_REAL_HOME'
export const DATA_DIR_SETTING_KEY = 'dataDir'
export const DATA_DIR_POINTER_FILE = 'data-dir.json'
export const DATA_DIR_SEGMENTS = ['.orca', 'flowdeck'] as const

export type DataDirSource = 'env' | 'setting' | 'default'

export interface DataDirResolution {
  /** Absolute resolved path. */
  dataDir: string
  source: DataDirSource
}

export type EnvLookup = Record<string, string | undefined> | { get(name: string): string | undefined | null }

function readEnv(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

export function resolveRealHomeDir(env: EnvLookup | null | undefined = process.env): string {
  const injected = readEnv(env, REAL_HOME_ENV)
  return injected ? path.resolve(injected) : os.homedir()
}

export function defaultDataDir(homeDir: string): string {
  return path.join(homeDir, ...DATA_DIR_SEGMENTS)
}

export function dataDirPointerPath(homeDir: string): string {
  return path.join(defaultDataDir(homeDir), DATA_DIR_POINTER_FILE)
}

export function expandDataDirSetting(setting: string | null | undefined, homeDir: string): string {
  const raw = typeof setting === 'string' ? setting.trim() : ''
  if (!raw) return ''
  if (raw === '~' || raw === '~/' || raw === '~\\') return path.resolve(homeDir)
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.resolve(path.join(homeDir, raw.slice(2)))
  return path.resolve(raw)
}

export function resolveDataDirRule(options: { env?: EnvLookup | null; setting?: string | null; homeDir: string }): DataDirResolution {
  const injected = readEnv(options.env, DATA_DIR_ENV)
  if (injected) return { dataDir: path.resolve(injected), source: 'env' }
  const fromSetting = expandDataDirSetting(options.setting, options.homeDir)
  if (fromSetting) return { dataDir: fromSetting, source: 'setting' }
  return { dataDir: defaultDataDir(options.homeDir), source: 'default' }
}

export async function resolveDataDir(
  orca: Pick<OrcaWorkerApi, 'settings'>,
  env: EnvLookup | null | undefined = process.env,
  homeDir: string = resolveRealHomeDir(env),
): Promise<DataDirResolution> {
  let setting: string | null = null
  try {
    const custom = await orca.settings.get(DATA_DIR_SETTING_KEY)
    if (typeof custom === 'string') setting = custom
  } catch {
    // settings:own unavailable: skip setting level
  }
  return resolveDataDirRule({ env, setting, homeDir })
}

export async function syncDataDirPointer(
  resolution: DataDirResolution,
  homeDir: string,
): Promise<'written' | 'removed' | 'untouched' | 'failed'> {
  const pointer = dataDirPointerPath(homeDir)
  const base = defaultDataDir(homeDir)
  if (resolution.source === 'setting' && resolution.dataDir !== base) {
    try {
      await fs.mkdir(path.dirname(pointer), { recursive: true })
      const tmp = `${pointer}.${process.pid}.tmp`
      await fs.writeFile(tmp, `${JSON.stringify({ dataDir: resolution.dataDir })}\n`, 'utf8')
      await fs.rename(tmp, pointer)
      return 'written'
    } catch {
      return 'failed'
    }
  }
  if (resolution.source === 'default' || (resolution.source === 'setting' && resolution.dataDir === base)) {
    try {
      await fs.rm(pointer, { force: true })
      return 'removed'
    } catch {
      return 'failed'
    }
  }
  return 'untouched'
}
