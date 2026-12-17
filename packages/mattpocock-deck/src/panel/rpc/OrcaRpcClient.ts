// Typed `orca.plugin.request` for the panel: every call goes straight to the worker by route name, with the
// transparent > 48 KiB chunking of rpc-chunk.ts on both sides of the 66,560-byte frame limit. No URL strings,
// no synthetic HTTP: a failed call comes back as the same `ApiResult` envelope the worker's handlers use.
import type { PluginBridgeApi, PluginRequests, PluginRequestOptions } from 'orca/host';

import type {} from '../../../../../plugins/mattpocock-deck/src/protocol.ts';
import type {
  DeckChunkedEnvelope,
  DeckChunkedInputMarker,
  MaybeChunkedInput,
  MaybeChunkedOutput,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts';

import { apiErr, isApiErrorCode, type ApiErr, type ApiErrorCode, type ApiOk, type ApiResult } from '../../shared/api-contract/index.ts';
import { CHUNK_REQUEST_TIMEOUT_MS, DeckChunkError, decodeOutputIfChunked, encodeInputIfLarge } from './rpc-chunk.ts';

/** Every `deck.*` route the worker declares (contract routes plus the Orca additions). */
export type DeckRouteName = Extract<keyof PluginRequests, `deck.${string}`>;

/** The payload a caller hands over for `route`, before any chunking. */
export type DeckRouteInput<R extends DeckRouteName> = PluginRequests[R] extends { input: infer I }
  ? Exclude<I, DeckChunkedInputMarker>
  : never;

/** The `data` inside the `ApiResult` envelope `route` answers with (after any chunk envelope is read back). */
export type DeckRouteData<R extends DeckRouteName> = PluginRequests[R] extends { output: infer O }
  ? O extends ApiOk<infer Data>
    ? Data
    : never
  : never;

/** The raw answer of `route` once any chunk envelope has been read back (the Orca additions answer bare objects). */
export type DeckRouteOutput<R extends DeckRouteName> = Exclude<PluginRequests[R]['output'], DeckChunkedEnvelope>;

export interface RpcRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface OrcaRpcClientOptions {
  readonly fastReadTimeoutMs?: number;
  readonly writeTimeoutMs?: number;
  readonly slowRouteTimeoutMs?: number;
}

export interface OrcaRpcClient {
  /** Sends `payload` to the worker handler registered for `route`; chunked both ways past 48 KiB. */
  request<R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options?: RpcRequestOptions): Promise<ApiResult<DeckRouteData<R>>>;
  /**
   * The same call without the envelope normalisation, for the Orca additions whose answers are bare objects
   * (`deck.deliver.*`, `deck.skills.*`). Rejections are reported as a thrown `DeckRpcError`.
   */
  invoke<R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options?: RpcRequestOptions): Promise<DeckRouteOutput<R>>;
  dispose(): void;
}

/** A call that could not be completed at all (not a handler answering `{ ok: false }`). */
export class DeckRpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DeckRpcError';
    this.code = code;
  }
}

/** The slice of `window.orca` the RPC layer needs, so tests can pass a bare object. */
export type RpcBridge = Pick<PluginBridgeApi, 'request'>;

/** What every call answers when the frame has no `window.orca.plugin.request` to send through. */
export const HOST_BRIDGE_MISSING = '插件后台暂不可用：面板宿主桥（window.orca.plugin.request）缺失。';

// `request` is declared with two overloads (declared and undeclared names); a generic caller needs the
// single generic signature behind them. The cast is type-level only.
type SendRoute = <R extends DeckRouteName>(route: R, input: PluginRequests[R]['input'], options: PluginRequestOptions) => Promise<PluginRequests[R]['output']>;
const asSendRoute = (request: RpcBridge['request']): SendRoute => request as unknown as SendRoute;

export const FAST_READ_TIMEOUT_MS = 15_000;
export const WRITE_TIMEOUT_MS = 30_000;
export const SLOW_ROUTE_TIMEOUT_MS = 60_000;
// Routes that may invoke remote gh/glab/tea preflight chains over the network.
const SLOW_ROUTES: ReadonlySet<string> = new Set(['deck.snapshot.refresh', 'deck.checks.list', 'deck.checks.run', 'deck.workspace.detect', 'deck.onboarding.state']);
// Read-only routes that should answer quickly. Everything else is treated as a write (30 s).
const FAST_READ_ROUTES: ReadonlySet<string> = new Set([
  'deck.workspace.list',
  'deck.workspace.labelColors.list',
  'deck.snapshot.read',
  'deck.snapshot.changes',
  'deck.notifications.list',
  'deck.tickets.detail',
  'deck.tickets.mapDetail',
  'deck.tickets.handover',
  'deck.tickets.workRoute',
  'deck.skills.list',
  'deck.skills.readDoc',
  'deck.settings.get',
  'deck.prefs.get',
  'deck.logs.status',
  'deck.workroute.snapshot',
  'deck.intent.ack',
]);
interface BridgeFailure {
  readonly code: string | null;
  readonly message: string;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

function abortError(): DOMException {
  return new DOMException('请求已中止', 'AbortError');
}

function describeBridgeFailure(err: unknown): BridgeFailure {
  if (typeof err === 'string') return { code: err, message: err, timedOut: err === 'timeout', cancelled: err === 'cancelled' };
  if (err instanceof DeckChunkError) return { code: err.code, message: err.message, timedOut: false, cancelled: false };
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown; message?: unknown; name?: unknown };
    const code = typeof record.code === 'string' ? record.code : null;
    const message = typeof record.message === 'string' && record.message.trim() ? record.message.trim() : (code ?? String(err));
    const cancelled = code === 'cancelled' || record.name === 'AbortError';
    const timedOut = !cancelled && (code === 'timeout' || /\btimeout\b|timed out/i.test(message));
    return { code, message, timedOut, cancelled };
  }
  return { code: null, message: String(err), timedOut: false, cancelled: false };
}

function bridgeFailureResult(err: unknown): ApiErr {
  const failure = describeBridgeFailure(err);
  if (err instanceof DeckChunkError && err.code === 'too_large') return apiErr('invalid_input', failure.message);
  if (failure.timedOut) return apiErr('timeout', `请求超时：${failure.message}`, { retryable: true });
  return apiErr('runtime_unavailable', `插件后台暂不可用：${failure.message}`, {
    retryable: true,
    detail: { networkError: true, ...(failure.code ? { bridge: failure.code } : {}) },
  });
}

/** A handler's raw answer as the envelope the panel consumes: unknown codes become `internal`. */
function normalizeDeckResult(raw: unknown): ApiResult<unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return apiErr('runtime_unavailable', '插件后台返回了无法识别的应答');
  }
  const record = raw as { ok?: unknown; error?: unknown };
  if (record.ok === true) return raw as ApiResult<unknown>;
  const error = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
    ? (record.error as { code?: unknown; message?: unknown })
    : {};
  const rawCode = typeof error.code === 'string' ? error.code : '';
  const code: ApiErrorCode = isApiErrorCode(rawCode)
    ? rawCode
    : (rawCode === 'invalid_params' ? 'invalid_input' : 'internal');
  const message = typeof error.message === 'string' && error.message.trim() ? error.message.trim() : '请求失败';
  return apiErr(code, message);
}

function isApiErr(value: unknown): value is ApiErr {
  if (!value || typeof value !== 'object') return false;
  const record = value as { ok?: unknown; error?: unknown };
  return record.ok === false && Boolean(record.error) && typeof record.error === 'object' && !Array.isArray(record.error);
}

/** A result the transport itself produced (refusal, bridge failure): final, never re-normalised. */
class TransportResult {
  readonly result: ApiErr;
  constructor(result: ApiErr) {
    this.result = result;
  }
}

export function timeoutMsFor(route: string, opts: OrcaRpcClientOptions = {}): number {
  if (SLOW_ROUTES.has(route)) return opts.slowRouteTimeoutMs ?? SLOW_ROUTE_TIMEOUT_MS;
  if (route === 'deck.health' || FAST_READ_ROUTES.has(route)) return opts.fastReadTimeoutMs ?? FAST_READ_TIMEOUT_MS;
  return opts.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
}

export function createOrcaRpcClient(bridge: RpcBridge, opts: OrcaRpcClientOptions = {}): OrcaRpcClient {
  // A frame without `window.orca.plugin.request` gets a readable refusal on every call instead of a TypeError.
  const send = typeof bridge?.request === 'function' ? asSendRoute(bridge.request).bind(bridge) : null;
  let disposed = false;
  const inFlight = new Set<AbortController>();

  const call = async <R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options: RpcRequestOptions): Promise<unknown> => {
    if (send === null) return new TransportResult(apiErr('runtime_unavailable', HOST_BRIDGE_MISSING, { retryable: false, detail: { networkError: true, bridgeMissing: true } }));
    const signal = options.signal ?? undefined;
    try {
      if (disposed || signal?.aborted) throw abortError();
      const controller = new AbortController();
      inFlight.add(controller);
      const onExternalAbort = (): void => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timeoutMs = options.timeoutMs ?? timeoutMsFor(route, opts);
      const transportOptions: PluginRequestOptions = { signal: controller.signal, timeoutMs };
      try {
        const wire = await encodeInputIfLarge(bridge, payload, transportOptions);
        const raw = await send(route, wire as PluginRequests[R]['input'], transportOptions);
        return await decodeOutputIfChunked(bridge, raw as MaybeChunkedOutput<unknown>, transportOptions);
      } finally {
        inFlight.delete(controller);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    } catch (err) {
      const failure = describeBridgeFailure(err);
      if (signal?.aborted || failure.cancelled) throw abortError();
      return new TransportResult(bridgeFailureResult(err));
    }
  };

  return {
    async request<R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options: RpcRequestOptions = {}): Promise<ApiResult<DeckRouteData<R>>> {
      const result = await call(route, payload, options);
      // Only a worker envelope is normalised (unknown codes, blank messages); a transport refusal keeps its detail.
      if (result instanceof TransportResult) return result.result;
      return normalizeDeckResult(result) as ApiResult<DeckRouteData<R>>;
    },
    async invoke<R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options: RpcRequestOptions = {}): Promise<DeckRouteOutput<R>> {
      const result = await call(route, payload, options);
      // A transport refusal (missing bridge, timeout, thrown frame) is an error envelope like any other here.
      const envelope = result instanceof TransportResult ? result.result : result;
      if (isApiErr(envelope)) throw new DeckRpcError(envelope.error.detail?.bridge as string ?? envelope.error.code, envelope.error.message);
      return result as DeckRouteOutput<R>;
    },
    dispose() {
      disposed = true;
      for (const controller of Array.from(inFlight)) controller.abort();
      inFlight.clear();
    },
  };
}
