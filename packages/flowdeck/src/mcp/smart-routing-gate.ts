/**
 * src/mcp/smart-routing-gate.ts — Three-layer zero-routing-token gate for `modules.smartRouting === false`
 * (ADR-0010 §2.2, spec §5.2).
 *
 *   Layer 1: Synchronous `<1 ms` read of `<dataDir>/config.json` (0 IPC) on `tools/list`.
 *   Layer 2: Debounced (`500 ms` default) `fs.watch` on `<dataDir>` for `config.json` flips ->
 *            `notifications/tools/list_changed` (gracefully degrades if watch is unavailable).
 *   Layer 3: Call-time refusal for stale sessions (`scope: "global"`) and per-workspace
 *            `ui-prefs.json` `smartRouting: false` overrides (`scope: "workspace"`) with 0 writes.
 *
 * Strictly zero imports from `src/engine/` (`mcp-no-domain-import`).
 */

import { createHash } from 'node:crypto'
import * as fsSync from 'node:fs'
import * as path from 'node:path'

import {
  FLOWDECK_CONFIG_FILE_NAME,
  resolveUiPrefsFilePath,
  resolveUnifiedConfigFilePath,
} from '../shared/plugin-data-dir.js'
import { keyOf } from '../shared/workspaceKey.js'

export const DEFAULT_CONFIG_WATCH_DEBOUNCE_MS = 500

export const FLOWDECK_WS_PREF_PREFIX = 'flowdeck:ws:'

export const SMART_ROUTING_DISABLED_MESSAGE =
  'Smart Routing 模块当前已关闭；请按纯工单模式继续，或先在 FlowDeck 设置中重新开启 Smart Routing。'

export interface SmartRoutingDisabledPayload {
  ok: false
  disabled: true
  module: 'smartRouting'
  scope: 'global' | 'workspace'
  message: string
}

export type SmartRoutingGateVerdict =
  | { enabled: true }
  | { enabled: false; scope: 'global' | 'workspace'; refusal: SmartRoutingDisabledPayload }

/**
 * Layer 1: Synchronously reads `<dataDir>/config.json` with zero IPC (<1 ms).
 * Defaults to `true` when `config.json` is absent or `modules.smartRouting` is omitted;
 * returns `false` strictly whenever `modules.smartRouting === false`.
 */
export function readSmartRoutingEnabledSync(dataDir: string): boolean {
  const cleanDir = typeof dataDir === 'string' ? dataDir.trim() : ''
  if (!cleanDir) return true
  const configPath = resolveUnifiedConfigFilePath(cleanDir)
  if (!configPath) return true
  try {
    const raw = fsSync.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as { modules?: { smartRouting?: unknown } } | null
    if (parsed && typeof parsed === 'object' && parsed.modules && typeof parsed.modules === 'object') {
      return parsed.modules.smartRouting !== false
    }
    return true
  } catch {
    return true
  }
}

function wsPrefKeyForPath(workspacePath: string): string {
  const normalized = keyOf(workspacePath)
  if (!normalized) return ''
  const hash16 = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
  return `${FLOWDECK_WS_PREF_PREFIX}${hash16}`
}

function parseSmartRoutingFromPrefValue(raw: unknown): boolean | null {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const val = (obj as { smartRouting?: unknown }).smartRouting
  return typeof val === 'boolean' ? val : null
}

/**
 * Synchronously reads `<dataDir>/ui-prefs.json` for a workspace-level `smartRouting` override.
 * Checks both the given `cwd` and its `realpathSync` (when distinct) so symlinked paths match.
 * Returns `boolean` when explicitly set, or `null` when unset / file absent / malformed.
 */
export function readWorkspaceSmartRoutingOverrideSync(dataDir: string, cwd: string): boolean | null {
  const cleanDir = typeof dataDir === 'string' ? dataDir.trim() : ''
  const cleanCwd = typeof cwd === 'string' ? cwd.trim() : ''
  if (!cleanDir || !cleanCwd) return null

  const prefsPath = resolveUiPrefsFilePath(cleanDir)
  if (!prefsPath) return null

  let parsedPrefs: Record<string, unknown>
  try {
    const raw = fsSync.readFileSync(prefsPath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    parsedPrefs = parsed as Record<string, unknown>
  } catch {
    return null
  }

  const candidatePaths = [path.resolve(cleanCwd)]
  try {
    const real = fsSync.realpathSync(cleanCwd)
    if (real && !candidatePaths.includes(real)) candidatePaths.push(real)
  } catch {
    // Non-existent path on disk: match purely by normalized lexical path
  }

  for (const candidate of candidatePaths) {
    const key = wsPrefKeyForPath(candidate)
    if (key && Object.prototype.hasOwnProperty.call(parsedPrefs, key)) {
      const override = parseSmartRoutingFromPrefValue(parsedPrefs[key])
      if (override !== null) return override
    }
  }

  return null
}

export function buildSmartRoutingDisabledPayload(
  scope: 'global' | 'workspace',
): SmartRoutingDisabledPayload {
  return {
    ok: false,
    disabled: true,
    module: 'smartRouting',
    scope,
    message: SMART_ROUTING_DISABLED_MESSAGE,
  }
}

/**
 * Layer 3: Evaluates both global (`config.json`) and optional workspace (`ui-prefs.json`)
 * Smart Routing gates synchronously before any IPC or state mutation occurs.
 */
export function evaluateSmartRoutingGateSync(
  dataDir: string,
  cwd?: string,
): SmartRoutingGateVerdict {
  if (!readSmartRoutingEnabledSync(dataDir)) {
    return {
      enabled: false,
      scope: 'global',
      refusal: buildSmartRoutingDisabledPayload('global'),
    }
  }
  if (typeof cwd === 'string' && cwd.trim().length > 0) {
    const wsOverride = readWorkspaceSmartRoutingOverrideSync(dataDir, cwd)
    if (wsOverride === false) {
      return {
        enabled: false,
        scope: 'workspace',
        refusal: buildSmartRoutingDisabledPayload('workspace'),
      }
    }
  }
  return { enabled: true }
}

export interface ConfigSmartRoutingWatcherOptions {
  dataDir: string
  debounceMs?: number
  initialEnabled?: boolean
  onFlipped: (nextEnabled: boolean) => void
}

export interface ConfigSmartRoutingWatcher {
  readonly active: boolean
  syncObservedState(enabled: boolean): void
  close(): void
}

/**
 * Layer 2: Lightweight debounced (`500 ms`) directory watcher on `<dataDir>` watching for
 * atomic rewrites of `config.json`. Emits `onFlipped(nextEnabled)` only when the effective
 * `modules.smartRouting` boolean actually changes. Gracefully no-ops if watching fails.
 */
export function createConfigSmartRoutingWatcher(
  options: ConfigSmartRoutingWatcherOptions,
): ConfigSmartRoutingWatcher {
  const cleanDir = typeof options.dataDir === 'string' ? options.dataDir.trim() : ''
  const debounceMs =
    typeof options.debounceMs === 'number' && Number.isFinite(options.debounceMs) && options.debounceMs >= 0
      ? Math.floor(options.debounceMs)
      : DEFAULT_CONFIG_WATCH_DEBOUNCE_MS

  let lastEnabled =
    typeof options.initialEnabled === 'boolean'
      ? options.initialEnabled
      : readSmartRoutingEnabledSync(cleanDir)
  let closed = false
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let watcher: fsSync.FSWatcher | null = null

  const scheduleCheck = (): void => {
    if (closed) return
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (closed) return
      const next = readSmartRoutingEnabledSync(cleanDir)
      if (next !== lastEnabled) {
        lastEnabled = next
        try {
          options.onFlipped(next)
        } catch {
          // Listener errors must never crash the MCP stdio loop
        }
      }
    }, debounceMs)
    debounceTimer.unref?.()
  }

  if (cleanDir) {
    try {
      if (fsSync.existsSync(cleanDir)) {
        watcher = fsSync.watch(cleanDir, { persistent: false }, (_eventType, filename) => {
          if (closed) return
          if (filename) {
            const name = String(filename)
            if (name !== FLOWDECK_CONFIG_FILE_NAME && !name.startsWith(`${FLOWDECK_CONFIG_FILE_NAME}.`)) {
              return
            }
          }
          scheduleCheck()
        })
        watcher.on('error', () => {
          // Degrade silently on unsupported filesystems or removed directories
        })
      }
    } catch {
      watcher = null
    }
  }

  return {
    get active(): boolean {
      return watcher !== null && !closed
    },
    syncObservedState(enabled: boolean): void {
      lastEnabled = enabled
    },
    close(): void {
      if (closed) return
      closed = true
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      if (watcher) {
        try {
          watcher.close()
        } catch {
          // Ignore close errors
        }
        watcher = null
      }
    },
  }
}
