// The panel's API client: the typed RPC client wrapped in the semantics the views rely on — a monotonic
// workspace-switch epoch with stale-answer dropping, per-domain cancellation, and a back-off health probe
// (`deck.health`) that reports the connection as lost and recovered.
import type {} from '../../../../../plugins/mattpocock-deck/src/protocol.ts';
import type {
  DeckSnapshotChangesInput,
  LogsExportData,
  LogsExportRequest,
  SnapshotChangesData,
  WebHealthData,
} from '../../../../../plugins/mattpocock-deck/src/protocol.ts';

import { apiErr, type ApiErrorCode, type ApiResult } from '../../shared/api-contract/index.ts';
import type { DeckRouteData, DeckRouteInput, DeckRouteName, OrcaRpcClient, RpcRequestOptions } from './OrcaRpcClient.ts';

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

export interface ConnectionChangeDetail {
  readonly reason?: string;
  readonly attempt?: number;
  readonly health?: WebHealthData;
}

export interface DeckApiRequestOptions extends RpcRequestOptions {
  /** The workspace-switch epoch this request belongs to; workspace-scoped requests bind the current one. */
  readonly epoch?: number;
  /** Workspace-scoped requests are aborted on a switch and their late answers dropped. */
  readonly workspaceScoped?: boolean;
  /** Logical request domain, used to abort stale in-flight requests per domain. */
  readonly domain?: string;
  /** Abort the previous unfinished request of the same domain before sending this one. */
  readonly abortPreviousInDomain?: boolean;
  /** Marked on the wire so the worker answers a background poll cheaply (`_backgroundPoll`). */
  readonly backgroundPoll?: boolean;
  /** A business action whose unavailability (5xx-like) must not be read as a lost worker. */
  readonly skipReconnectProbe?: boolean;
}

export interface DeckApiClientOptions {
  readonly rpc: OrcaRpcClient;
  readonly backoffScheduleMs?: readonly number[];
  readonly setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutImpl?: (id: ReturnType<typeof setTimeout>) => void;
  readonly onConnectionChange?: (status: ConnectionStatus, detail?: ConnectionChangeDetail) => void;
  readonly onRecovered?: (health: WebHealthData) => void;
}

export interface DeckApiClient {
  call<R extends DeckRouteName>(route: R, payload: DeckRouteInput<R>, options?: DeckApiRequestOptions): Promise<ApiResult<DeckRouteData<R>>>;
  snapshotChanges(
    payload: DeckSnapshotChangesInput,
    options?: Omit<DeckApiRequestOptions, 'workspaceScoped' | 'domain'>,
  ): Promise<ApiResult<SnapshotChangesData>>;
  /** FS-09: exports sanitized logs and forwards optional `includeContent` for zero-permission `orca.files.saveAs`. */
  exportLogs(
    payload?: LogsExportRequest,
    options?: Omit<DeckApiRequestOptions, 'workspaceScoped' | 'domain'>,
  ): Promise<ApiResult<LogsExportData>>;
  probeHealth(): Promise<ApiResult<WebHealthData>>;
  getSwitchEpoch(): number;
  advanceSwitchEpoch(): number;
  abortDomain(domain: string): void;
  abortAll(): void;
  getConnectionStatus(): ConnectionStatus;
  subscribeConnection(listener: (status: ConnectionStatus, detail?: ConnectionChangeDetail) => void): () => void;
  subscribeRecovered(listener: (health: WebHealthData) => void): () => void;
  dispose(): void;
}

interface InFlightEntry {
  readonly controller: AbortController;
  readonly epoch: number;
  readonly workspaceScoped: boolean;
  readonly domain: string;
}

export const DEFAULT_HEALTH_BACKOFF_MS: readonly number[] = [300, 600, 1200, 2500];

/** Routes that are not about the active workspace and so survive a workspace switch. */
export const GLOBAL_ROUTES: ReadonlySet<DeckRouteName> = new Set<DeckRouteName>([
  'deck.health',
  'deck.prefs.get',
  'deck.prefs.set',
  'deck.prefs.remove',
  'deck.settings.get',
  'deck.settings.set',
  'deck.logs.status',
  'deck.logs.export',
  'deck.logs.openDir',
  'deck.logs.switch.set',
  'deck.logs.clear',
  'deck.logs.batch',
  'deck.desktop.openFile',
]);

// Answer codes that mean "the worker may be gone"; the old HTTP client probed on every 5xx.
const PROBE_TRIGGER_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>(['timeout', 'runtime_unavailable', 'internal']);

/** True when a failed result exists only because of a workspace switch or an explicit abort (callers stay silent). */
export function isStaleOrAbortedResult<T>(res: ApiResult<T> | null | undefined): boolean {
  if (!res || res.ok) return false;
  const detail = res.error?.detail;
  return Boolean(detail && (detail.stale === true || detail.aborted === true));
}

function isAbortLikeError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError');
}

function staleEpochError(staleEpoch: number, currentEpoch: number) {
  return apiErr('conflict', '切仓代次已变更，丢弃旧仓响应', {
    retryable: false,
    detail: { stale: true, staleEpoch, currentEpoch },
  });
}

export function createDeckApiClient(options: DeckApiClientOptions): DeckApiClient {
  const rpc = options.rpc;
  const schedule = options.backoffScheduleMs && options.backoffScheduleMs.length > 0
    ? options.backoffScheduleMs
    : DEFAULT_HEALTH_BACKOFF_MS;
  const setTimer = options.setTimeoutImpl ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutImpl ?? ((id) => globalThis.clearTimeout(id));

  let currentEpoch = 1;
  let connectionStatus: ConnectionStatus = 'connected';
  let disposed = false;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let probeAttempt = 0;
  let probeInFlight = false;

  const inFlight = new Set<InFlightEntry>();
  const connectionListeners = new Set<(status: ConnectionStatus, detail?: ConnectionChangeDetail) => void>();
  const recoveredListeners = new Set<(health: WebHealthData) => void>();
  if (options.onConnectionChange) connectionListeners.add(options.onConnectionChange);
  if (options.onRecovered) recoveredListeners.add(options.onRecovered);

  const setConnection = (next: ConnectionStatus, detail?: ConnectionChangeDetail): void => {
    const prev = connectionStatus;
    connectionStatus = next;
    if (prev === next && !detail?.health) return;
    for (const listener of Array.from(connectionListeners)) {
      try { listener(next, detail) } catch {}
    }
  };

  const clearProbeTimer = (): void => {
    if (probeTimer !== null) {
      clearTimer(probeTimer);
      probeTimer = null;
    }
  };

  const notifyRecovered = (health: WebHealthData): void => {
    for (const listener of Array.from(recoveredListeners)) {
      try { listener(health) } catch {}
    }
  };

  const executeRaw = async <R extends DeckRouteName>(
    route: R,
    payload: DeckRouteInput<R>,
    reqOpts: DeckApiRequestOptions,
    skipReconnectTrigger: boolean,
  ): Promise<ApiResult<DeckRouteData<R>>> => {
    if (disposed) {
      return apiErr('conflict', 'API 客户端已销毁', { retryable: false, detail: { aborted: true } });
    }
    const workspaceScoped = reqOpts.workspaceScoped ?? !GLOBAL_ROUTES.has(route);
    const requestEpoch = reqOpts.epoch ?? currentEpoch;
    const domain = reqOpts.domain ?? route;
    if (workspaceScoped && requestEpoch !== currentEpoch) {
      return staleEpochError(requestEpoch, currentEpoch);
    }

    if (reqOpts.abortPreviousInDomain) {
      for (const entry of Array.from(inFlight)) {
        if (entry.domain === domain) {
          entry.controller.abort();
          inFlight.delete(entry);
        }
      }
    }

    const controller = new AbortController();
    const entry: InFlightEntry = { controller, epoch: requestEpoch, workspaceScoped, domain };
    inFlight.add(entry);
    const onExternalAbort = (): void => controller.abort();
    if (reqOpts.signal) {
      if (reqOpts.signal.aborted) {
        inFlight.delete(entry);
        return apiErr('conflict', '请求已被调用方取消', {
          retryable: false,
          detail: { aborted: true, stale: workspaceScoped && requestEpoch !== currentEpoch },
        });
      }
      reqOpts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      // The worker answers a background poll of snapshot.changes cheaply when the payload says so.
      const wire = route === 'deck.snapshot.changes' && reqOpts.backgroundPoll === true
        ? { ...(payload as DeckSnapshotChangesInput), _backgroundPoll: true } as typeof payload
        : payload;
      const res = await rpc.request(route, wire, { signal: controller.signal, timeoutMs: reqOpts.timeoutMs });
      if (workspaceScoped && requestEpoch !== currentEpoch) return staleEpochError(requestEpoch, currentEpoch);
      if (res.ok) {
        if (!skipReconnectTrigger && connectionStatus !== 'connected') {
          clearProbeTimer();
          probeAttempt = 0;
          setConnection('connected');
        }
        return res;
      }
      if (!skipReconnectTrigger && !reqOpts.skipReconnectProbe && PROBE_TRIGGER_CODES.has(res.error.code)) {
        scheduleHealthProbe(res.error.code);
      }
      return res;
    } catch (err) {
      if (isAbortLikeError(err, controller.signal) || (workspaceScoped && requestEpoch !== currentEpoch)) {
        return apiErr('conflict', '请求已中止', {
          retryable: false,
          detail: { aborted: true, stale: workspaceScoped && requestEpoch !== currentEpoch },
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (!skipReconnectTrigger) scheduleHealthProbe(msg || 'network-error');
      return apiErr('runtime_unavailable', `插件后台暂不可用：${msg || '网络异常'}`, {
        retryable: true,
        detail: { networkError: true },
      });
    } finally {
      inFlight.delete(entry);
      reqOpts.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  const runHealthProbeStep = async (): Promise<void> => {
    if (disposed || probeInFlight) return;
    probeInFlight = true;
    try {
      const res = await executeRaw('deck.health', undefined, { workspaceScoped: false, domain: 'health' }, true);
      if (disposed) return;
      if (res.ok) {
        clearProbeTimer();
        probeAttempt = 0;
        setConnection('connected', { health: res.data });
        notifyRecovered(res.data);
        return;
      }
      probeAttempt += 1;
      const nextDelay = schedule[Math.min(probeAttempt, schedule.length - 1)];
      setConnection('reconnecting', { reason: res.error.message, attempt: probeAttempt });
      probeTimer = setTimer(() => { probeTimer = null; void runHealthProbeStep() }, nextDelay);
    } finally {
      probeInFlight = false;
    }
  };

  const scheduleHealthProbe = (reason: string): void => {
    if (disposed) return;
    setConnection('reconnecting', { reason, attempt: probeAttempt });
    if (probeTimer !== null || probeInFlight) return;
    const delay = schedule[Math.min(probeAttempt, schedule.length - 1)];
    probeTimer = setTimer(() => { probeTimer = null; void runHealthProbeStep() }, delay);
  };

  return {
    call: (route, payload, reqOpts = {}) => executeRaw(route, payload, reqOpts, false),
    snapshotChanges: (payload, reqOpts = {}) => executeRaw(
      'deck.snapshot.changes',
      payload,
      {
        ...reqOpts,
        workspaceScoped: true,
        domain: 'snapshot-changes',
        backgroundPoll: reqOpts.backgroundPoll ?? true,
        abortPreviousInDomain: true,
      },
      false,
    ),
    exportLogs: (payload = {}, reqOpts = {}) => executeRaw(
      'deck.logs.export',
      payload,
      {
        ...reqOpts,
        workspaceScoped: false,
        domain: 'logs-export',
        abortPreviousInDomain: true,
        skipReconnectProbe: true,
      },
      false,
    ),
    probeHealth: () => executeRaw('deck.health', undefined, { workspaceScoped: false, domain: 'health' }, true),
    getSwitchEpoch: () => currentEpoch,
    advanceSwitchEpoch() {
      currentEpoch += 1;
      for (const entry of Array.from(inFlight)) {
        if (entry.workspaceScoped && entry.epoch < currentEpoch) {
          entry.controller.abort();
          inFlight.delete(entry);
        }
      }
      return currentEpoch;
    },
    abortDomain(domain: string) {
      for (const entry of Array.from(inFlight)) {
        if (entry.domain === domain) {
          entry.controller.abort();
          inFlight.delete(entry);
        }
      }
    },
    abortAll() {
      for (const entry of Array.from(inFlight)) {
        entry.controller.abort();
        inFlight.delete(entry);
      }
    },
    getConnectionStatus: () => connectionStatus,
    subscribeConnection(listener) {
      connectionListeners.add(listener);
      return () => { connectionListeners.delete(listener) };
    },
    subscribeRecovered(listener) {
      recoveredListeners.add(listener);
      return () => { recoveredListeners.delete(listener) };
    },
    dispose() {
      disposed = true;
      clearProbeTimer();
      for (const entry of Array.from(inFlight)) entry.controller.abort();
      inFlight.clear();
      connectionListeners.clear();
      recoveredListeners.clear();
    },
  };
}
