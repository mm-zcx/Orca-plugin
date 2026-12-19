/**
 * Orca HTML Panel Host Bridge:
 * - Typed RPC wrapper around `window.orca.plugin.request`
 * - Event subscriptions for `router.navigate`, `router.updated`, and host `theme`
 * - Visibility-checked 300ms `router.intent.ack` handshake
 * - Host light/dark theme mirroring (`html.dark` -> `html[data-theme="dark" | "light"]`)
 */

import type { NavigationIntent } from '../protocol'

export type ThemeMode = 'light' | 'dark'

export interface Disposable {
  dispose(): void
}

export interface TarPluginBridge {
  request<TOutput = Record<string, unknown>>(
    name: string,
    input?: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<TOutput>
  on?(event: string, listener: (payload: unknown) => void): Disposable
}

export interface TarFrameApi {
  readonly plugin?: TarPluginBridge
  readonly locale?: string
  on?(event: 'theme', listener: (payload: { colorScheme: ThemeMode }) => void): Disposable
}

export const DEFAULT_RPC_TIMEOUT_MS = 20_000
export const SLOW_RPC_TIMEOUT_MS = 45_000

const SLOW_ROUTES = new Set([
  'router.bootstrap',
  'router.routing.probe',
  'router.routing.autoRecommend',
  'router.quickDispatch',
  'router.skilloptHarvest',
  'router.skillsSync',
])

export function readHostTheme(doc?: Document): ThemeMode {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : undefined)
  if (!targetDoc?.documentElement) return 'light'
  return targetDoc.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

export function applyHostTheme(mode: ThemeMode, doc?: Document): void {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : undefined)
  if (!targetDoc?.documentElement) return
  targetDoc.documentElement.dataset.theme = mode
}

/**
 * Only a visible, non-zero-width panel may acknowledge `router.navigate` within the 300 ms window.
 * If the panel is hidden/closed, returning false lets the worker enter its 15 s guide state instead.
 */
export function isPanelVisibleForNavigation(
  doc?: { hidden?: boolean } | null,
  win?: { innerWidth?: number } | null,
): boolean {
  const targetDoc = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc
  const targetWin = win === undefined ? (typeof window !== 'undefined' ? window : null) : win
  if (targetDoc && targetDoc.hidden === true) return false
  if (targetWin && typeof targetWin.innerWidth === 'number' && targetWin.innerWidth <= 0) return false
  return true
}

export interface TarRpcClient {
  call<TOutput = Record<string, unknown>>(
    route: string,
    input?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<TOutput>
  subscribe(event: string, listener: (payload: unknown) => void): Disposable
  subscribeTheme(listener: (mode: ThemeMode) => void): Disposable
  copyText(text: string): Promise<boolean>
}

async function browserCopyText(text: string): Promise<boolean> {
  const clean = String(text || '')
  if (!clean) return false
  try {
    if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(clean)
      return true
    }
  } catch {
    // Fallback to execCommand below
  }
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea')
      ta.value = clean
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
      document.body.removeChild(ta)
      return Boolean(ok)
    }
  } catch {
    // Ignore clipboard unavailability
  }
  return false
}

/**
 * Strip `undefined` object properties and non-finite numbers so RPC payloads strictly
 * satisfy Orca Host's `JsonValue` Zod schema over structured-clone `postMessage`.
 */
export function sanitizeJsonValue(value: unknown): unknown {
  if (value === null) return null
  const t = typeof value
  if (t === 'string' || t === 'boolean') return value
  if (t === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) {
    return value.map((item) => {
      const clean = sanitizeJsonValue(item)
      return clean === undefined ? null : clean
    })
  }
  if (t === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      const clean = sanitizeJsonValue(v)
      if (clean !== undefined) out[k] = clean
    }
    return out
  }
  return undefined
}

export function sanitizeRpcInput(input?: Record<string, unknown>): Record<string, unknown> {
  if (!input || typeof input !== 'object') return {}
  return (sanitizeJsonValue(input) as Record<string, unknown>) || {}
}

export function createTarRpcClient(
  frame: TarFrameApi | null | undefined,
  options: { copyText?: (text: string) => Promise<boolean> } = {},
): TarRpcClient {
  return {
    async call<TOutput = Record<string, unknown>>(
      route: string,
      input: Record<string, unknown> = {},
      timeoutMs?: number,
    ): Promise<TOutput> {
      const req = frame?.plugin?.request
      if (typeof req !== 'function') {
        throw new Error('插件宿主桥（window.orca.plugin.request）不可用，请在 Orca 面板中打开。')
      }
      const effectiveTimeout = timeoutMs ?? (SLOW_ROUTES.has(route) ? SLOW_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS)
      const cleanInput = sanitizeRpcInput(input)
      return req.call(frame!.plugin, route, cleanInput, { timeoutMs: effectiveTimeout }) as Promise<TOutput>
    },
    subscribe(event: string, listener: (payload: unknown) => void): Disposable {
      const onFn = frame?.plugin?.on
      if (typeof onFn !== 'function') return { dispose() {} }
      try {
        return onFn.call(frame!.plugin, event, listener) || { dispose() {} }
      } catch {
        return { dispose() {} }
      }
    },
    subscribeTheme(listener: (mode: ThemeMode) => void): Disposable {
      const onFn = frame?.on
      if (typeof onFn !== 'function') return { dispose() {} }
      try {
        return onFn.call(frame, 'theme', (payload) => {
          const mode: ThemeMode = payload?.colorScheme === 'dark' ? 'dark' : 'light'
          listener(mode)
        }) || { dispose() {} }
      } catch {
        return { dispose() {} }
      }
    },
    copyText: options.copyText ?? browserCopyText,
  }
}

export type TarViewId = 'roster' | 'routing' | 'skillopt' | 'skills' | 'status'
export type SkillOptFilterId = 'all' | 'regressions' | 'staged' | 'drift'

export function normalizeTarView(raw: string | null | undefined): TarViewId {
  switch (String(raw || '').trim().toLowerCase()) {
    case 'routing':
      return 'routing'
    case 'skillopt':
      return 'skillopt'
    case 'skills':
      return 'skills'
    case 'status':
      return 'status'
    case 'roster':
    default:
      return 'roster'
  }
}

export function normalizeSkillOptFilter(raw: string | null | undefined): SkillOptFilterId {
  switch (String(raw || '').trim().toLowerCase()) {
    case 'regressions':
      return 'regressions'
    case 'staged':
      return 'staged'
    case 'drift':
      return 'drift'
    default:
      return 'all'
  }
}

export function isValidNavigationIntent(value: unknown, nowMs: number = Date.now()): value is NavigationIntent {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (typeof rec.id !== 'string' || !rec.id.trim()) return false
  if (typeof rec.view !== 'string' || !rec.view.trim()) return false
  if (typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) && rec.expiresAt <= nowMs) {
    return false
  }
  return true
}
