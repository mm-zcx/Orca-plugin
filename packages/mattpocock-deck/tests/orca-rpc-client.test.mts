// D7: the panel's RPC layer — packages/mattpocock-deck/src/panel/rpc/{OrcaRpcClient,DeckApiClient}.ts —
// `orca.plugin.request('deck.*')` by route name, with the > 48 KiB chunking of rpc-chunk.ts exercised against the
// real worker-side chunk store (plugins/mattpocock-deck/src/rpc-chunk.ts) behind a bridge that enforces the host's
// 66,560-byte message limit on every frame: Buffer.byteLength(JSON.stringify(frame), 'utf8') <= 66560.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { DeckPanelBridge } from '../src/panel/bridge/orca-frame.ts';
import {
  CHUNK_MAX_PAYLOAD_BYTES,
  CHUNK_SLICE_BYTES,
  CHUNK_THRESHOLD_BYTES,
  splitUtf8Safe,
  utf8ByteLength,
} from '../src/panel/rpc/rpc-chunk.ts';
import { createDeckApiClient, type DeckApiClient } from '../src/panel/rpc/DeckApiClient.ts';
import {
  FAST_READ_TIMEOUT_MS,
  SLOW_ROUTE_TIMEOUT_MS,
  WRITE_TIMEOUT_MS,
  createOrcaRpcClient,
  type DeckRouteName,
  type OrcaRpcClient,
} from '../src/panel/rpc/OrcaRpcClient.ts';
import { API_ERROR_CODES } from '../src/shared/api-contract/index.ts';
import {
  createRpcChunkStore,
  resolveChunkedInput,
  type RpcChunkStore,
} from '../../../plugins/mattpocock-deck/src/rpc-chunk.ts';

/** The shared panel↔worker channel limit this gate must hold (port-design G3). */
const FRAME_LIMIT_BYTES = 66_560;
const LIMIT_NOTE = `frames over ${FRAME_LIMIT_BYTES} B`;

type Handler = (input: unknown) => unknown | Promise<unknown>;

interface Frame {
  readonly dir: 'request' | 'response';
  readonly name: string;
  readonly bytes: number;
}

interface Bridge {
  readonly orca: DeckPanelBridge;
  readonly options: Array<{ signal: AbortSignal | null | undefined; timeoutMs: number | undefined }>;
  readonly frames: Frame[];
  /** Frames past the limit. The bridge rejects those instead of delivering them. */
  readonly oversize: Frame[];
  handle(name: string, handler: Handler): void;
  maxFrame(dir: Frame['dir']): number;
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

function createBridge(): Bridge {
  const handlers = new Map<string, Handler>();
  const frames: Frame[] = [];
  const oversize: Frame[] = [];
  const options: Bridge['options'] = [];

  const gate = (frame: Frame): void => {
    frames.push(frame);
    if (frame.bytes > FRAME_LIMIT_BYTES) {
      oversize.push(frame);
      throw new Error(`frame rejected: ${frame.dir} ${frame.name} is ${frame.bytes} B, over the ${FRAME_LIMIT_BYTES} B limit`);
    }
  };

  const request = async (name: string, input: unknown, opts: { signal?: AbortSignal | null; timeoutMs?: number } = {}): Promise<unknown> => {
    gate({ dir: 'request', name, bytes: utf8Bytes(JSON.stringify({ id: 1, name, input })) });
    options.push({ signal: opts.signal ?? null, timeoutMs: opts.timeoutMs });
    const handler = handlers.get(name);
    if (!handler) throw { code: 'unknown_method', message: `no handler registered for ${name}` };
    // Like the host bridge (plugin.request(name, input, { signal, timeoutMs })), an aborted signal rejects the
    // call instead of waiting for the worker.
    if (opts.signal?.aborted) throw { code: 'cancelled', message: 'request aborted' };
    const aborted = new Promise<never>((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => reject({ code: 'cancelled', message: 'request aborted' }), { once: true });
    });
    const result = opts.signal ? await Promise.race([handler(input), aborted]) : await handler(input);
    gate({ dir: 'response', name, bytes: utf8Bytes(JSON.stringify({ id: 1, ok: true, result })) });
    return result;
  };

  return {
    orca: {
      plugin: { request },
      on: () => ({ dispose: () => {} }),
      locale: 'zh',
    } as unknown as DeckPanelBridge,
    options,
    frames,
    oversize,
    handle: (name, handler) => {
      handlers.set(name, handler);
    },
    maxFrame: (dir) => Math.max(0, ...frames.filter((frame) => frame.dir === dir).map((frame) => frame.bytes)),
  };
}

/** A bridge whose three chunk routes are served by the real worker-side store. */
function chunkedBridge(t: TestContext): { bridge: Bridge; store: RpcChunkStore } {
  const bridge = createBridge();
  const store = createRpcChunkStore();
  t.after(() => store.dispose());
  bridge.handle('deck.chunk.begin', (input) => store.beginInput(input as never));
  bridge.handle('deck.chunk.append', (input) => store.appendInput(input as never));
  bridge.handle('deck.chunk.read', (input) => store.readChunk(input as never));
  return { bridge, store };
}

/** `deck.tickets.create` keeps the body it was sent; `deck.tickets.detail` answers with the body it was asked for. */
function serveBodyEcho(bridge: Bridge, store: RpcChunkStore): { created: string[]; detailed: string[] } {
  const seen = { created: [] as string[], detailed: [] as string[] };
  bridge.handle('deck.tickets.create', (input) => {
    const body = (resolveChunkedInput(store, input as never) as { body: string }).body;
    seen.created.push(body);
    return { ok: true, data: { key: '07' } };
  });
  bridge.handle('deck.tickets.detail', (input) => {
    const body = (resolveChunkedInput(store, input as never) as { body: string }).body;
    seen.detailed.push(body);
    return store.packResponse({ ok: true, data: { ticket: { body } } });
  });
  return seen;
}

type BodyKind = 'ascii' | 'cjk' | 'emoji' | 'quotes' | 'backslashes' | 'csv' | 'json-lines' | 'json-lines-sparse' | 'markdown';

function bodyOf(kind: BodyKind, bytes: number): string {
  if (kind === 'ascii') return 'x'.repeat(bytes);
  if (kind === 'cjk') return '界'.repeat(Math.ceil(bytes / 3));
  if (kind === 'emoji') return '😀'.repeat(Math.ceil(bytes / 4));
  if (kind === 'quotes') return '\\"'.repeat(Math.ceil(bytes / 2));
  if (kind === 'backslashes') return '\\\\'.repeat(Math.ceil(bytes / 2));
  if (kind === 'csv') return '"a","b","c","d","e","f","g","h"\n'.repeat(Math.ceil(bytes / 26));
  const line = kind === 'json-lines' ? '{"id":"123","title":"a \\"quoted\\" title","path":"C:\\\\tmp\\\\x"}\n'
    : kind === 'json-lines-sparse' ? '{"id":"1024","title":"a \\"quoted\\" title","path":"C:\\\\tmp\\\\x","ok":true}\n'
    : 'He said "yes", then wrote `code \\\\n` and left.\n';
  return line.repeat(Math.ceil(bytes / line.length));
}

/** An RPC client over the bridge that disposes with the test. */
function rpcFor(t: TestContext, bridge: Bridge, opts: Parameters<typeof createOrcaRpcClient>[1] = {}): OrcaRpcClient {
  const rpc = createOrcaRpcClient(bridge.orca.plugin, opts);
  t.after(() => rpc.dispose());
  return rpc;
}

/** The views' client over the bridge that disposes with the test. */
function clientFor(t: TestContext, bridge: Bridge): DeckApiClient {
  const rpc = createOrcaRpcClient(bridge.orca.plugin);
  const client = createDeckApiClient({ rpc });
  t.after(() => client.dispose());
  return client;
}

test('every code the worker can answer with reaches the panel unchanged', async (t) => {
  const codes = [...API_ERROR_CODES].sort();
  assert.equal(codes.length, 10);
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  for (const code of codes) {
    bridge.handle('deck.tickets.detail', () => ({ ok: false, error: { code, message: `failure: ${code}` } }));
    const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' });
    assert.equal(res.ok, false, code);
    if (!res.ok) {
      assert.equal(res.error.code, code);
      assert.equal(res.error.message, `failure: ${code}`);
    }
  }
});

test('malformed worker results are normalised instead of thrown', async (t) => {
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  const cases: Array<[unknown, string]> = [
    [{ ok: false, error: { code: 'not_a_code', message: 'odd code' } }, 'internal'],
    [{ ok: false, error: { code: 'invalid_params', message: 'bad input' } }, 'invalid_input'],
    [{ ok: false, error: { code: 'internal', message: '   ' } }, 'internal'],
    [{ ok: false }, 'internal'],
    [null, 'runtime_unavailable'],
    [[1, 2, 3], 'runtime_unavailable'],
    ['nope', 'runtime_unavailable'],
  ];
  for (const [raw, code] of cases) {
    bridge.handle('deck.tickets.detail', () => raw as never);
    const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' });
    assert.equal(res.ok, false, `raw ${JSON.stringify(raw)}`);
    if (!res.ok) {
      assert.equal(res.error.code, code, `raw ${JSON.stringify(raw)}`);
      assert.ok(res.error.message.trim().length > 0, `a message for ${JSON.stringify(raw)}`);
      // An envelope with a blank message gets the generic one instead of whitespace.
      if (JSON.stringify(raw).includes('"   "')) assert.equal(res.error.message, '请求失败');
    }
  }
});

test('a thrown bridge error becomes a retryable runtime_unavailable ApiResult, never a rejected call', async (t) => {
  const thrown: unknown[] = [
    new Error('worker is not ready'),
    new Error('panel frame is gone'),
    { code: 'panel_closed', message: 'The panel was closed' },
    { code: 'unavailable', message: 'no worker' },
    undefined,
  ];
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  for (const err of thrown) {
    bridge.handle('deck.snapshot.read', () => {
      throw err;
    });
    const res = await rpc.request('deck.snapshot.read', { cwd: '/w' });
    assert.equal(res.ok, false, `thrown ${JSON.stringify(err)}`);
    if (!res.ok) {
      assert.equal(res.error.code, 'runtime_unavailable');
      assert.equal(res.error.retryable, true);
      assert.equal(res.error.detail?.networkError, true);
      if (err && typeof err === 'object' && 'code' in err) assert.equal(res.error.detail?.bridge, (err as { code: string }).code);
    }
  }
});

test('a bridge timeout becomes a retryable timeout ApiResult', async (t) => {
  const timeouts: unknown[] = [
    'timeout',
    new Error('Request timed out after 15000ms'),
    { code: 'timeout', message: 'deck.tickets.detail did not answer' },
    { code: 'ETIMEDOUT', message: 'upstream read reached its timeout' },
  ];
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  for (const err of timeouts) {
    bridge.handle('deck.tickets.detail', () => {
      throw err;
    });
    const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' });
    assert.equal(res.ok, false, `thrown ${JSON.stringify(err)}`);
    if (!res.ok) {
      assert.equal(res.error.code, 'timeout');
      assert.equal(res.error.retryable, true);
      assert.equal(res.error.detail, undefined);
    }
  }
});

test('a cancelled bridge call re-throws AbortError so the client reports a silent abort', async (t) => {
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  const cancelled = [{ code: 'cancelled', message: 'aborted by host' }, Object.assign(new Error('aborted'), { name: 'AbortError' })];
  for (const err of cancelled) {
    bridge.handle('deck.tickets.detail', () => {
      throw err;
    });
    await assert.rejects(rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' }), { name: 'AbortError' });
  }
  const client = clientFor(t, bridge);
  const res = await client.call('deck.tickets.detail', { cwd: '/w', key: '01' });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.code, 'conflict');
    assert.equal(res.error.detail?.aborted, true);
  }
});

test('route classes get 15 s / 30 s / 60 s timeouts and the caller can override each', async (t) => {
  const bridge = createBridge();
  for (const name of [
    'deck.health', 'deck.snapshot.read', 'deck.tickets.detail', 'deck.skills.list', 'deck.logs.status',
    'deck.tickets.create', 'deck.prefs.set', 'deck.workspace.selectBackend', 'deck.snapshot.refresh',
    'deck.checks.list', 'deck.checks.run', 'deck.workspace.detect',
  ]) {
    bridge.handle(name, () => ({ ok: true, data: {} }));
  }
  const rpc = rpcFor(t, bridge);
  const timeoutOf = async (route: string): Promise<number | undefined> => {
    const before = bridge.options.length;
    const res = await rpc.request(route as DeckRouteName, { cwd: '/w' } as never);
    assert.equal(res.ok, true, route);
    assert.equal(bridge.options.length, before + 1, route);
    return bridge.options[before]?.timeoutMs;
  };
  assert.equal(FAST_READ_TIMEOUT_MS, 15_000);
  assert.equal(WRITE_TIMEOUT_MS, 30_000);
  assert.equal(SLOW_ROUTE_TIMEOUT_MS, 60_000);
  for (const [route, expected] of [
    ['deck.health', 15_000],
    ['deck.snapshot.read', 15_000],
    ['deck.tickets.detail', 15_000],
    ['deck.skills.list', 15_000],
    ['deck.logs.status', 15_000],
    ['deck.tickets.create', 30_000],
    ['deck.prefs.set', 30_000],
    ['deck.workspace.selectBackend', 30_000],
    ['deck.snapshot.refresh', 60_000],
    ['deck.checks.list', 60_000],
    ['deck.checks.run', 60_000],
    ['deck.workspace.detect', 60_000],
  ] as const) {
    assert.equal(await timeoutOf(route), expected, route);
  }
  const custom = createBridge();
  for (const name of ['deck.health', 'deck.tickets.create', 'deck.snapshot.refresh']) custom.handle(name, () => ({ ok: true, data: {} }));
  const customRpc = rpcFor(t, custom, { fastReadTimeoutMs: 111, writeTimeoutMs: 222, slowRouteTimeoutMs: 333 });
  for (const [route, expected] of [['deck.health', 111], ['deck.tickets.create', 222], ['deck.snapshot.refresh', 333]] as const) {
    assert.equal((await customRpc.request(route, { cwd: '/w' } as never)).ok, true, route);
    assert.equal(custom.options.at(-1)?.timeoutMs, expected, route);
  }
  // A per-call timeout wins over the route class.
  await rpc.request('deck.health', undefined, { timeoutMs: 7 });
  assert.equal(bridge.options.at(-1)?.timeoutMs, 7);
});

test('the caller’s AbortSignal reaches the bridge and an aborted call is never sent', async (t) => {
  const bridge = createBridge();
  const rpc = rpcFor(t, bridge);
  const ok = (): Record<string, unknown> => ({ ok: true, data: {} });

  bridge.handle('deck.snapshot.read', ok);
  const live = new AbortController();
  assert.equal((await rpc.request('deck.snapshot.read', { cwd: '/w' }, { signal: live.signal })).ok, true);
  assert.ok(bridge.options[0]?.signal, 'a signal travels with the request');
  assert.equal(bridge.options[0]?.signal?.aborted, false);

  const dead = new AbortController();
  dead.abort();
  const sent = bridge.frames.length;
  await assert.rejects(rpc.request('deck.snapshot.read', { cwd: '/w' }, { signal: dead.signal }), { name: 'AbortError' });
  assert.equal(bridge.frames.length, sent, 'an aborted request is not sent');

  bridge.handle('deck.tickets.detail', () => new Promise(() => {}));
  const inflight = new AbortController();
  const pending = rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' }, { signal: inflight.signal });
  inflight.abort();
  await assert.rejects(pending, { name: 'AbortError' });

  bridge.handle('deck.prefs.get', ok);
  assert.equal((await rpc.request('deck.prefs.get', undefined)).ok, true);
  // Without a caller signal the bridge still receives a live signal (the client's own), never an aborted one.
  assert.equal(bridge.options.at(-1)?.signal?.aborted, false);
});

test('dispose() aborts what is in flight and refuses later calls', async (t) => {
  const bridge = createBridge();
  const rpc = createOrcaRpcClient(bridge.orca.plugin);
  t.after(() => rpc.dispose());
  bridge.handle('deck.tickets.detail', () => new Promise(() => {}));
  const pending = rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' });
  rpc.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
  // A disposed client treats every later call as cancelled: the same AbortError the host bridge reports.
  await assert.rejects(rpc.request('deck.prefs.get', undefined), { name: 'AbortError' });
  assert.equal(bridge.frames.length, 1, 'nothing new reaches the bridge');
});

test('snapshotChanges marks a background poll on the wire; call() does not unless asked', async (t) => {
  const seen: unknown[] = [];
  const bridge = createBridge();
  const client = clientFor(t, bridge);
  for (const name of ['deck.snapshot.changes', 'deck.snapshot.read', 'deck.notifications.list']) {
    bridge.handle(name, (input) => {
      seen.push(input);
      return { ok: true, data: {} };
    });
  }
  const body = { cwd: '/w', rev: 7 };

  assert.equal((await client.snapshotChanges(body)).ok, true);
  assert.equal((await client.snapshotChanges(body, { backgroundPoll: false })).ok, true);
  assert.equal((await client.call('deck.snapshot.changes', body)).ok, true);
  assert.equal((await client.call('deck.snapshot.changes', body, { backgroundPoll: true })).ok, true);
  assert.equal((await client.call('deck.snapshot.read', body)).ok, true);
  assert.deepEqual(seen, [{ ...body, _backgroundPoll: true }, body, body, { ...body, _backgroundPoll: true }, body]);
  // Every snapshot.changes request travels in the same domain and aborts its predecessor.
  assert.ok(bridge.options.slice(0, 4).every((option) => option.signal), 'each carries the client signal');
});

test('the withdrawn shell routes (picker, external open, old-host conversation) are no longer client routes', async (t) => {
  // v0.2 §6.7 removed them from the contract; the client has no special case left, so a stale caller
  // gets the worker's own unknown_method instead of a v0.1-style refusal typed in the panel.
  const bridge = createBridge();
  bridge.handle('deck.health', () => ({ ok: true, data: { ok: true } }));
  const client = clientFor(t, bridge);
  for (const route of ['deck.shell.pickDirectory', 'deck.shell.openExternal', 'deck.shell.startConversation']) {
    const res = await client.call(route as DeckRouteName, {}, { skipReconnectProbe: true });
    assert.equal(res.ok, false, route);
    if (!res.ok) assert.equal(res.error.detail?.bridge, 'unknown_method', route);
  }
  assert.equal(client.getConnectionStatus(), 'connected');
});

test('a route without a payload sends undefined and a disposed client answers conflict', async (t) => {
  const bridge = createBridge();
  const seen: unknown[] = [];
  bridge.handle('deck.prefs.get', (input) => {
    seen.push(input);
    return { ok: true, data: {} };
  });
  const client = clientFor(t, bridge);
  assert.equal((await client.call('deck.prefs.get', undefined)).ok, true);
  assert.deepEqual(seen, [undefined]);
  client.dispose();
  const res = await client.call('deck.prefs.get', undefined);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.code, 'conflict');
    assert.equal(res.error.detail?.aborted, true);
  }
});

test('an unknown handler answers unknown_method and does not trip the reconnect probe', async (t) => {
  const bridge = createBridge();
  bridge.handle('deck.health', () => ({ ok: true, data: { ok: true } }));
  const client = clientFor(t, bridge);
  const res = await client.call('deck.tickets.detail', { cwd: '/w', key: '01' }, { skipReconnectProbe: true });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.code, 'runtime_unavailable');
    assert.equal(res.error.detail?.bridge, 'unknown_method');
  }
  assert.equal(client.getConnectionStatus(), 'connected');
  assert.equal(bridge.frames.filter((frame) => frame.name === 'deck.health').length, 0);
});

test('a worker that stays down keeps answering runtime_unavailable and probes deck.health on a back-off', async () => {
  const timers: Array<() => void> = [];
  const client = createDeckApiClient({
    rpc: createOrcaRpcClient({ request: async () => {
      throw new Error('worker is not ready');
    } }),
    setTimeoutImpl: (fn) => {
      timers.push(fn);
      return 0;
    },
    clearTimeoutImpl: () => {},
  });
  const statuses: string[] = [];
  client.subscribeConnection((status) => statuses.push(status));
  try {
    const detail = await client.call('deck.tickets.detail', { cwd: '/w', key: '01' });
    assert.equal(detail.ok, false);
    if (!detail.ok) {
      assert.equal(detail.error.code, 'runtime_unavailable');
      assert.equal(detail.error.detail?.networkError, true);
    }
    assert.equal(client.getConnectionStatus(), 'reconnecting');
    const health = await client.probeHealth();
    assert.equal(health.ok, false);
    if (!health.ok) assert.equal(health.error.code, 'runtime_unavailable');
    assert.ok(timers.length >= 1, 'the probe is scheduled with a timer');
    timers[0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(timers.length >= 2, 'a failed probe schedules the next attempt');
  } finally {
    client.dispose();
  }
  assert.deepEqual(statuses[0], 'reconnecting');
});

test('a workspace switch drops late answers as stale and aborts workspace-scoped calls only', async (t) => {
  const bridge = createBridge();
  const client = clientFor(t, bridge);
  let release: (value: unknown) => void = () => {};
  bridge.handle('deck.tickets.detail', () => new Promise((resolve) => { release = resolve; }));
  bridge.handle('deck.prefs.set', () => ({ ok: true, data: {} }));
  const pending = client.call('deck.tickets.detail', { cwd: '/w', key: '01' }, { epoch: client.getSwitchEpoch() });
  client.advanceSwitchEpoch();
  release({ ok: true, data: { ticket: {} } });
  const res = await pending;
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.code, 'conflict');
    assert.equal(res.error.detail?.stale, true);
  }
  assert.equal((await client.call('deck.prefs.set', { key: 'k', value: 1 })).ok, true, 'global routes are not epoch-bound');
});

// ---- chunking under the 66,560-byte frame limit -----------------------------------------------

const count = (bridge: Bridge, name: string): number => bridge.frames.filter((frame) => frame.dir === 'request' && frame.name === name).length;

test('an unchunked frame stays under the limit on both sides of the 48 KiB threshold', async (t) => {
  assert.equal(CHUNK_THRESHOLD_BYTES, 48 * 1024);
  const { bridge, store } = chunkedBridge(t);
  const seen = serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  for (const [label, body, chunked] of [
    ['empty', '', false],
    ['just under the threshold', 'y'.repeat(CHUNK_THRESHOLD_BYTES - 60), false],
    ['just over the threshold', 'y'.repeat(CHUNK_THRESHOLD_BYTES - 20), true],
  ] as const) {
    const res = await rpc.request('deck.tickets.create', { cwd: '/w', title: 't', body });
    assert.equal(res.ok, true, label);
    assert.equal(count(bridge, 'deck.chunk.begin'), chunked ? 1 : 0, label);
    assert.equal(seen.created.at(-1), body, label);
  }
  assert.deepEqual(bridge.oversize, [], LIMIT_NOTE);
});

test('a plain request over 80 KiB crosses the 66,560 B limit losslessly in slices', async (t) => {
  const { bridge, store } = chunkedBridge(t);
  const seen = serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  const body = `START ${'x'.repeat(90 * 1024)} END`;
  assert.equal((await rpc.request('deck.tickets.create', { cwd: '/w', title: 'long', body })).ok, true);
  assert.equal(seen.created[0], body);
  assert.ok(utf8Bytes(body) > 80 * 1024);
  assert.equal(count(bridge, 'deck.chunk.begin'), 1);
  assert.ok(count(bridge, 'deck.chunk.append') >= Math.ceil(body.length / CHUNK_SLICE_BYTES));
  assert.deepEqual(bridge.oversize, [], LIMIT_NOTE);
  assert.ok(bridge.maxFrame('request') <= FRAME_LIMIT_BYTES);
});

test('a plain response over 100 KiB crosses the 66,560 B limit losslessly in slices', async (t) => {
  const { bridge, store } = chunkedBridge(t);
  serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  const body = `START ${'x'.repeat(120 * 1024)} END`;
  const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01', body } as never);
  assert.deepEqual(res, { ok: true, data: { ticket: { body } } });
  assert.ok(count(bridge, 'deck.chunk.read') >= 3);
  assert.deepEqual(bridge.oversize, [], LIMIT_NOTE);
  assert.ok(bridge.maxFrame('response') <= FRAME_LIMIT_BYTES);
  assert.equal(store.entryCount(), 0, 'the worker drops the entry after the last read');
});

for (const kind of ['cjk', 'emoji'] as const) {
  test(`a ${kind} payload over 100 KiB round-trips without splitting a surrogate pair`, async (t) => {
    const { bridge, store } = chunkedBridge(t);
    const seen = serveBodyEcho(bridge, store);
    const rpc = rpcFor(t, bridge);
    const text = `开头😀${bodyOf(kind, 110 * 1024)}结尾`;
    assert.equal((await rpc.request('deck.tickets.create', { cwd: '/w', title: 't', body: text })).ok, true);
    const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01', body: text } as never);
    assert.equal(seen.created[0], text);
    assert.deepEqual(res, { ok: true, data: { ticket: { body: text } } });
    assert.ok(utf8Bytes(text) > 100 * 1024);
    assert.deepEqual(bridge.oversize, [], LIMIT_NOTE);
  });
}

test('every frame of a size sweep stays within the limit for ASCII, CJK, emoji and ordinary Markdown', async (t) => {
  const { bridge, store } = chunkedBridge(t);
  const seen = serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  let sizesChecked = 0;
  for (const kind of ['ascii', 'cjk', 'emoji', 'markdown'] as const) {
    for (let bytes = 1000; bytes <= 300 * 1024; bytes += 7 * 1024 + 13) {
      const body = bodyOf(kind, bytes);
      const created = await rpc.request('deck.tickets.create', { cwd: '/w', title: 't', body });
      assert.equal(created.ok, true, `${kind} ${bytes}`);
      assert.equal(seen.created.at(-1), body, `${kind} ${bytes} request`);
      const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01', body } as never);
      assert.equal(res.ok && res.data.ticket.body, body, `${kind} ${bytes} response`);
      sizesChecked += 1;
    }
  }
  assert.ok(sizesChecked > 150);
  assert.deepEqual(bridge.oversize, [], `${LIMIT_NOTE}: ${JSON.stringify(bridge.oversize.slice(0, 3))}`);
  assert.ok(bridge.maxFrame('request') <= FRAME_LIMIT_BYTES);
  assert.ok(bridge.maxFrame('response') <= FRAME_LIMIT_BYTES);
});

for (const kind of ['quotes', 'backslashes', 'json-lines'] as const) {
  test(`a ${kind} request over 50 KiB is sliced on wire size, so every frame fits`, async (t) => {
    const { bridge, store } = chunkedBridge(t);
    const seen = serveBodyEcho(bridge, store);
    const rpc = rpcFor(t, bridge);
    const body = bodyOf(kind, 60 * 1024);
    assert.equal((await rpc.request('deck.tickets.create', { cwd: '/w', title: 'dense', body })).ok, true);
    assert.equal(seen.created[0], body);
    assert.ok(count(bridge, 'deck.chunk.append') >= 2);
    assert.deepEqual(bridge.oversize, [], `${LIMIT_NOTE}: ${JSON.stringify(bridge.oversize.slice(0, 3))}`);
    assert.ok(bridge.maxFrame('request') <= FRAME_LIMIT_BYTES, `largest request frame ${bridge.maxFrame('request')} B`);
  });
}

test('an ordinary Markdown response with sparse quotes over 50 KiB fits every frame', async (t) => {
  const { bridge, store } = chunkedBridge(t);
  serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  const body = bodyOf('markdown', 70 * 1024);
  const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01', body } as never);
  assert.deepEqual(res, { ok: true, data: { ticket: { body } } });
  t.diagnostic(`Markdown answer: largest response frame ${bridge.maxFrame('response')} B, ${FRAME_LIMIT_BYTES - bridge.maxFrame('response')} B under the limit`);
  assert.deepEqual(bridge.oversize, [], `${LIMIT_NOTE}: largest response frame ${bridge.maxFrame('response')} B`);
});

async function measureDenseResponse(t: TestContext, body: string): Promise<{ oversize: Frame[]; reads: Frame[]; res: unknown }> {
  const { bridge, store } = chunkedBridge(t);
  serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01', body } as never);
  return {
    oversize: bridge.oversize,
    reads: bridge.frames.filter((frame) => frame.dir === 'response' && frame.name === 'deck.chunk.read'),
    res,
  };
}

for (const kind of ['quotes', 'backslashes'] as const) {
  test(`a ${kind} response over 50 KiB is sliced on wire size, so every frame fits`, async (t) => {
    const body = bodyOf(kind, 56 * 1024);
    const { oversize, reads, res } = await measureDenseResponse(t, body);
    assert.deepEqual(
      oversize,
      [],
      `${LIMIT_NOTE}: a ${utf8Bytes(JSON.stringify(body))} B JSON answer arrived as ${reads.length} deck.chunk.read frames, the largest ${Math.max(...reads.map((frame) => frame.bytes))} B (limit ${FRAME_LIMIT_BYTES} B)`,
    );
    assert.deepEqual(res, { ok: true, data: { ticket: { body } } });
  });
}

for (const kind of ['csv', 'json-lines'] as const) {
  test(`a response of ${kind} ticket text over 50 KiB is sliced on wire size, so every frame fits`, async (t) => {
    const body = bodyOf(kind, 60 * 1024);
    const { oversize, reads, res } = await measureDenseResponse(t, body);
    assert.deepEqual(
      oversize,
      [],
      `${LIMIT_NOTE}: a ${utf8Bytes(JSON.stringify(body))} B JSON answer arrived as ${reads.length} deck.chunk.read frames, the largest ${Math.max(...reads.map((frame) => frame.bytes))} B (limit ${FRAME_LIMIT_BYTES} B)`,
    );
    assert.deepEqual(res, { ok: true, data: { ticket: { body } } });
  });
}

test('near the boundary: the largest frame of a less dense JSON-lines answer is measured against the limit', async (t) => {
  const body = bodyOf('json-lines-sparse', 60 * 1024);
  const { oversize, reads, res } = await measureDenseResponse(t, body);
  const largest = Math.max(...reads.map((frame) => frame.bytes));
  t.diagnostic(`JSON-lines (sparse) answer: ${reads.length} deck.chunk.read frames, largest ${largest} B, ${FRAME_LIMIT_BYTES - largest} B under the ${FRAME_LIMIT_BYTES} B limit`);
  assert.deepEqual(oversize, [], `${LIMIT_NOTE}: largest frame ${largest} B`);
  assert.deepEqual(res, { ok: true, data: { ticket: { body } } });
});

test('a payload over the 4 MiB ceiling answers invalid_input before any chunk route is called', async (t) => {
  assert.equal(CHUNK_MAX_PAYLOAD_BYTES, 4 * 1024 * 1024);
  const { bridge, store } = chunkedBridge(t);
  serveBodyEcho(bridge, store);
  const rpc = rpcFor(t, bridge);
  const res = await rpc.request('deck.tickets.create', { cwd: '/w', title: 'huge', body: 'x'.repeat(CHUNK_MAX_PAYLOAD_BYTES + 1) });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error.code, 'invalid_input');
    assert.match(res.error.message, /4194304/);
  }
  assert.deepEqual(bridge.frames, []);
});

test('a tampered chunk envelope surfaces as runtime_unavailable rather than a thrown error', async (t) => {
  const { bridge } = chunkedBridge(t);
  const rpc = rpcFor(t, bridge);
  bridge.handle('deck.tickets.detail', () => ({ __deckChunked: true, id: 'missing', chunks: 2, bytes: 60 * 1024 }));
  const res = await rpc.request('deck.tickets.detail', { cwd: '/w', key: '01' });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'runtime_unavailable');
});

test('splitUtf8Safe never ends a slice on a lone high surrogate and keeps every slice within the wire budget', () => {
  // ASCII (1 byte), CJK (3), emoji (4, two code units), quotes and backslashes (2 on the wire), control
  // characters (6 on the wire) and lone line separators, shuffled so every code-point size meets every boundary.
  const alphabet = ['a', '\u0001', '"', '\\', '\n', '世', '😀', '\u2028', 'z'];
  let seed = 20261215;
  const next = (): string => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return alphabet[seed % alphabet.length];
  };
  const text = Array.from({ length: 60_000 }, next).join('') + 'end';
  const parts = splitUtf8Safe(text, 4096);
  assert.ok(parts.length > 10, `expected many slices, got ${parts.length}`);
  assert.equal(parts.join(''), text);
  for (const [index, part] of parts.entries()) {
    const last = part.charCodeAt(part.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), `slice #${index} ends on a lone high surrogate`);
    assert.ok(utf8ByteLength(JSON.stringify(part)) <= 4096, `slice #${index} is ${utf8ByteLength(JSON.stringify(part))} B on the wire`);
  }
  // A whole emoji is four bytes: two code units. A slice boundary that splits the pair would leave a lone
  // high surrogate at the end of one slice, which a UTF-8 hop turns into U+FFFD on arrival.
  const wall = '😀'.repeat(3000);
  const emojiParts = splitUtf8Safe(wall, 1000);
  assert.equal(emojiParts.join(''), wall);
  for (const part of emojiParts) assert.equal(part.length % 2, 0);
});

test('invoke returns bare-object { ok: false } delivery results (e.g. relay_failed / confirm_required) without treating them as ApiErr', async (t) => {
  const { bridge } = chunkedBridge(t);
  const rpc = rpcFor(t, bridge);
  const relayFailedPayload = {
    ok: false as const,
    status: 'relay_failed' as const,
    mode: 'launch' as const,
    relayFailed: true,
    errorCode: 'relay_failed' as const,
    confirmRequired: true,
    confirmReason: 'relay_failed' as const,
    terminalId: 'term-1',
    workspaceId: 'ws-1',
    detail: 'CLI exited with code 1',
  };
  bridge.handle('deck.deliver.send', () => relayFailedPayload);
  const out = await rpc.invoke('deck.deliver.send', { strategy: 'quick', text: 'line 1\nline 2' });
  assert.deepEqual(out, relayFailedPayload);
});
