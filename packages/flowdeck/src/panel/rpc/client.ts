/**
 * packages/flowdeck/src/panel/rpc/client.ts
 *
 * Typed `FlowDeckRpcClient` speaking full `flowdeck.*` RPCs with transparent
 * bidirectional >48 KiB chunking (`flowdeck.chunk.begin/append/read`),
 * 7 `PluginPanelEvents` subscriptions, and immediate (<300ms) `flowdeck.intent.ack` handshake.
 *
 * Strictly zero Node built-ins, zero browser storage APIs.
 */
import type { ApiErr, ApiErrorCode, ApiResult } from '../../shared/api-contract/index.ts'
import { apiErr, isApiErrorCode } from '../../shared/api-contract/index.ts'
import type {
  FlowDeckChangedEvent,
  FlowDeckFocusChangedEvent,
  FlowDeckHygieneChangedEvent,
  FlowDeckMigrationUpdatedEvent,
  FlowDeckNoticeEvent,
  FlowDeckRoutingUpdatedEvent,
  NavigationIntent,
  WorkRouteSnapshotData,
} from '../../../../../plugins/flowdeck/src/orca-types.ts'
import {
  decodeOutputIfChunked,
  encodeInputIfLarge,
  FlowDeckChunkClientError,
  type ChunkTransportOptions,
} from './chunk.ts'

export const FAST_READ_TIMEOUT_MS = 15_000
export const WRITE_TIMEOUT_MS = 30_000
export const SLOW_ROUTE_TIMEOUT_MS = 60_000
export const INTENT_ACK_TIMEOUT_MS = 300

export const HOST_BRIDGE_MISSING = '插件后台暂不可用：面板宿主桥（window.orca.plugin.request）缺失。'

const SLOW_ROUTES: ReadonlySet<string> = new Set([
  'flowdeck.snapshot.refresh',
  'flowdeck.checks.list',
  'flowdeck.checks.run',
  'flowdeck.checks.vmDoctor',
  'flowdeck.workspace.detect',
  'flowdeck.onboarding.state',
  'flowdeck.routing.probe',
  'flowdeck.routing.autoRecommend',
  'flowdeck.demand.plan',
  'flowdeck.demand.dispatch',
  'flowdeck.deliver.send',
  'flowdeck.orchestration.launch',
  'flowdeck.orchestration.steer',
])

const FAST_READ_ROUTES: ReadonlySet<string> = new Set([
  'flowdeck.health',
  'flowdeck.bootstrap',
  'flowdeck.workspace.list',
  'flowdeck.workspace.labelColors.list',
  'flowdeck.snapshot.read',
  'flowdeck.snapshot.changes',
  'flowdeck.notifications.list',
  'flowdeck.tickets.detail',
  'flowdeck.tickets.mapDetail',
  'flowdeck.tickets.handover',
  'flowdeck.tickets.workRoute',
  'flowdeck.skills.list',
  'flowdeck.skills.readDoc',
  'flowdeck.skills.targets',
  'flowdeck.skills.agentReadiness',
  'flowdeck.settings.get',
  'flowdeck.prefs.get',
  'flowdeck.logs.status',
  'flowdeck.workroute.snapshot',
  'flowdeck.orchestration.snapshot',
  'flowdeck.orchestration.workerRead',
  'flowdeck.config.get',
  'flowdeck.workspace.preset.get',
  'flowdeck.routing.get',
  'flowdeck.routing.health',
  'flowdeck.roster.search',
  'flowdeck.roster.detail',
  'flowdeck.migration.status',
  'flowdeck.agents.catalog',
  'flowdeck.deliver.targets',
  'flowdeck.hygiene.get',
  'flowdeck.hygiene.refresh',
  'flowdeck.rules.leanCoding.status',
  'flowdeck.intent.ack',
])

export interface FlowDeckPanelDisposable {
  dispose(): void
}

export interface FlowDeckPanelEventMap {
  'flowdeck.changed': FlowDeckChangedEvent
  'flowdeck.focus.changed': FlowDeckFocusChangedEvent
  'flowdeck.navigate': NavigationIntent
  'flowdeck.notice': FlowDeckNoticeEvent
  'flowdeck.workroute.changed': WorkRouteSnapshotData
  'flowdeck.routing.updated': FlowDeckRoutingUpdatedEvent
  'flowdeck.migration.updated': FlowDeckMigrationUpdatedEvent
  'flowdeck.hygiene.changed': FlowDeckHygieneChangedEvent
}

export type FlowDeckPanelEventName = keyof FlowDeckPanelEventMap

export interface OrcaPluginBridgeLike {
  request(route: string, input?: unknown, options?: ChunkTransportOptions): Promise<unknown>
  on?(event: string, listener: (payload: unknown) => void): FlowDeckPanelDisposable | (() => void)
}

export interface OrcaWindowBridgeLike {
  readonly locale?: string
  readonly plugin?: OrcaPluginBridgeLike
  readonly shell?: {
    openExternal?(url: string): Promise<{ opened?: boolean; reason?: string }> | void
  }
  readonly theme?: {
    onChange?(listener: (ev: { colorScheme?: string }) => void): FlowDeckPanelDisposable | (() => void)
  }
}

export interface RpcCallOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export interface FlowDeckRpcClientOptions {
  readonly fastReadTimeoutMs?: number
  readonly writeTimeoutMs?: number
  readonly slowRouteTimeoutMs?: number
  readonly intentAckTimeoutMs?: number
}

export class FlowDeckRpcError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'FlowDeckRpcError'
    this.code = code
  }
}

export interface FlowDeckRpcClient {
  readonly isConnected: boolean
  request<T = unknown>(route: `flowdeck.${string}`, payload?: unknown, options?: RpcCallOptions): Promise<ApiResult<T>>
  invoke<T = unknown>(route: `flowdeck.${string}`, payload?: unknown, options?: RpcCallOptions): Promise<T>
  ackNavigationIntent(id: string): Promise<boolean>
  on<E extends FlowDeckPanelEventName>(event: E, listener: (payload: FlowDeckPanelEventMap[E]) => void): () => void
  wireNavigationIntents(onNavigate: (intent: NavigationIntent) => void): () => void
  dispose(): void
}

function abortError(): Error {
  const err = new Error('请求已中止')
  err.name = 'AbortError'
  return err
}

function describeFailure(err: unknown): { code: string | null; message: string; timedOut: boolean; cancelled: boolean } {
  if (typeof err === 'string') {
    return { code: err, message: err, timedOut: err === 'timeout', cancelled: err === 'cancelled' }
  }
  if (err instanceof FlowDeckChunkClientError) {
    return { code: err.code, message: err.message, timedOut: false, cancelled: false }
  }
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown; name?: unknown }
    const code = typeof rec.code === 'string' ? rec.code : null
    const message = typeof rec.message === 'string' && rec.message.trim() ? rec.message.trim() : (code ?? String(err))
    const cancelled = code === 'cancelled' || rec.name === 'AbortError'
    const timedOut = !cancelled && (code === 'timeout' || /\btimeout\b|timed out/i.test(message))
    return { code, message, timedOut, cancelled }
  }
  return { code: null, message: String(err), timedOut: false, cancelled: false }
}

function bridgeFailureToApiErr(err: unknown): ApiErr {
  const failure = describeFailure(err)
  if (err instanceof FlowDeckChunkClientError && err.code === 'too_large') {
    return apiErr('invalid_input', failure.message)
  }
  if (failure.timedOut) {
    return apiErr('timeout', `请求超时：${failure.message}`, { retryable: true })
  }
  return apiErr('runtime_unavailable', `插件后台暂不可用：${failure.message}`, {
    retryable: true,
    detail: { networkError: true, ...(failure.code ? { bridge: failure.code } : {}) },
  })
}

function normalizeApiResult<T>(raw: unknown): ApiResult<T> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return apiErr('runtime_unavailable', '插件后台返回了无法识别的应答')
  }
  const rec = raw as { ok?: unknown; error?: unknown }
  if (rec.ok === true) return raw as ApiResult<T>
  const errObj = rec.error && typeof rec.error === 'object' && !Array.isArray(rec.error)
    ? (rec.error as { code?: unknown; message?: unknown })
    : {}
  const rawCode = typeof errObj.code === 'string' ? errObj.code : ''
  const code: ApiErrorCode = isApiErrorCode(rawCode)
    ? rawCode
    : (rawCode === 'invalid_params' ? 'invalid_input' : 'internal')
  const message = typeof errObj.message === 'string' && errObj.message.trim() ? errObj.message.trim() : '请求失败'
  return apiErr(code, message)
}

function isApiErrObject(value: unknown): value is ApiErr {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as { ok?: unknown; error?: unknown }
  return rec.ok === false && Boolean(rec.error) && typeof rec.error === 'object' && !Array.isArray(rec.error)
}

class TransportRefusal {
  readonly result: ApiErr
  constructor(result: ApiErr) {
    this.result = result
  }
}

export function timeoutMsForRoute(route: string, opts: FlowDeckRpcClientOptions = {}): number {
  if (route === 'flowdeck.intent.ack') return opts.intentAckTimeoutMs ?? INTENT_ACK_TIMEOUT_MS
  if (SLOW_ROUTES.has(route)) return opts.slowRouteTimeoutMs ?? SLOW_ROUTE_TIMEOUT_MS
  if (FAST_READ_ROUTES.has(route)) return opts.fastReadTimeoutMs ?? FAST_READ_TIMEOUT_MS
  return opts.writeTimeoutMs ?? WRITE_TIMEOUT_MS
}

export function createFlowDeckRpcClient(
  pluginBridge: OrcaPluginBridgeLike | null | undefined,
  opts: FlowDeckRpcClientOptions = {},
): FlowDeckRpcClient {
  const hasRequest = Boolean(pluginBridge && typeof pluginBridge.request === 'function')
  let disposed = false
  const inFlight = new Set<AbortController>()
  const unsubs: Array<() => void> = []

  const callRaw = async (
    route: `flowdeck.${string}`,
    payload: unknown,
    options: RpcCallOptions = {},
  ): Promise<unknown> => {
    if (!hasRequest || !pluginBridge) {
      return new TransportRefusal(
        apiErr('runtime_unavailable', HOST_BRIDGE_MISSING, {
          retryable: false,
          detail: { networkError: true, bridgeMissing: true },
        }),
      )
    }
    const signal = options.signal
    try {
      if (disposed || signal?.aborted) throw abortError()
      const controller = new AbortController()
      inFlight.add(controller)
      const onExternalAbort = (): void => controller.abort()
      if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener('abort', onExternalAbort, { once: true })
      }
      const timeoutMs = options.timeoutMs ?? timeoutMsForRoute(route, opts)
      const transportOpts: ChunkTransportOptions = { signal: controller.signal, timeoutMs }
      try {
        const wire = await encodeInputIfLarge(pluginBridge, payload, transportOpts)
        const raw = await pluginBridge.request(route, wire, transportOpts)
        return await decodeOutputIfChunked(pluginBridge, raw, transportOpts)
      } finally {
        inFlight.delete(controller)
        signal?.removeEventListener('abort', onExternalAbort)
      }
    } catch (err) {
      const failure = describeFailure(err)
      if (signal?.aborted || failure.cancelled) throw abortError()
      return new TransportRefusal(bridgeFailureToApiErr(err))
    }
  }

  const client: FlowDeckRpcClient = {
    isConnected: hasRequest,

    async request<T = unknown>(
      route: `flowdeck.${string}`,
      payload?: unknown,
      options: RpcCallOptions = {},
    ): Promise<ApiResult<T>> {
      const result = await callRaw(route, payload, options)
      if (result instanceof TransportRefusal) return result.result
      return normalizeApiResult<T>(result)
    },

    async invoke<T = unknown>(
      route: `flowdeck.${string}`,
      payload?: unknown,
      options: RpcCallOptions = {},
    ): Promise<T> {
      const result = await callRaw(route, payload, options)
      const envelope = result instanceof TransportRefusal ? result.result : result
      if (isApiErrObject(envelope)) {
        const bridgeCode = typeof envelope.error.detail?.bridge === 'string'
          ? envelope.error.detail.bridge
          : envelope.error.code
        throw new FlowDeckRpcError(bridgeCode, envelope.error.message)
      }
      return result as T
    },

    async ackNavigationIntent(id: string): Promise<boolean> {
      if (!id || !hasRequest) return false
      try {
        const res = await client.invoke<{ acked?: boolean }>('flowdeck.intent.ack', { id }, {
          timeoutMs: opts.intentAckTimeoutMs ?? INTENT_ACK_TIMEOUT_MS,
        })
        return Boolean(res?.acked)
      } catch {
        return false
      }
    },

    on<E extends FlowDeckPanelEventName>(
      event: E,
      listener: (payload: FlowDeckPanelEventMap[E]) => void,
    ): () => void {
      if (!pluginBridge || typeof pluginBridge.on !== 'function') return () => {}
      let active = true
      const rawSub = pluginBridge.on(event, (payload) => {
        if (!active || disposed) return
        listener(payload as FlowDeckPanelEventMap[E])
      })
      const unsub = (): void => {
        if (!active) return
        active = false
        try {
          if (typeof rawSub === 'function') rawSub()
          else if (rawSub && typeof rawSub.dispose === 'function') rawSub.dispose()
        } catch {}
      }
      unsubs.push(unsub)
      return unsub
    },

    wireNavigationIntents(onNavigate: (intent: NavigationIntent) => void): () => void {
      return client.on('flowdeck.navigate', (intent) => {
        if (!intent || typeof intent.id !== 'string' || !intent.view) return
        // Immediately ACK within 300ms survival window so flowdeck-work hint clears promptly.
        void client.ackNavigationIntent(intent.id)
        onNavigate(intent)
      })
    },

    dispose(): void {
      disposed = true
      for (const ctrl of Array.from(inFlight)) ctrl.abort()
      inFlight.clear()
      for (const unsub of unsubs.splice(0)) unsub()
    },
  }

  return client
}
