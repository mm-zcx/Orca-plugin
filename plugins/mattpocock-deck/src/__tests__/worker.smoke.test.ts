import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ApiErr,
  ApiResult,
  SnapshotReadData,
  TicketsCreateData,
  TicketsDetailData,
  TicketsPatchData,
  WebHealthData,
  WorkspaceListData,
  WorkspaceSelectBackendData,
} from '../deck-contract.d.ts';
import type { DeckBootstrapData, DeckChunkedEnvelope } from '../orca-types.ts';
import * as workerMod from '../worker.ts';
import type { DeckCoreRuntime } from '../core-facade.ts';
import { loadDeckCoreRuntime } from '../core-facade.ts';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import { handshake, PLUGIN_ROOT, startMcpClient, type RpcMessage } from './mcp-test-client.ts';
import type { MockHost, TestWorker } from 'orca/testing';

const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const IPC_FILE = 'sidecar-ipc.json';
const HOST_WORKSPACE_FILE = 'host-workspace.json';
const MCP_FILE = 'mcp-server.mjs';
const WORKSPACE_CACHE_DIR = '.dsh-mattskillsdeck-cache';
const CHUNK_THRESHOLD_BYTES = 48 * 1024;
const CHUNK_SLICE_BYTES = 44 * 1024;
const CHUNK_SLICE_WIRE_BYTES = 48 * 1024;
const FRAME_LIMIT_BYTES = 66_560;
const WAIT_TIMEOUT_MS = 1500;
// The host methods the declared capabilities let this plugin call during read-only startup/bootstrap;
// `editor.open` (workspace:write) is asserted by the open-file guard below, next to the withdrawn shell routes.
const ALLOWED_HOST_METHODS: readonly string[] = [
  'workspace.readContext',
  'workspace.list',
  'agents.list',
  'statusBar.update',
  'settings.get',
  'terminal.list',
];
const NEVER_CALLED_HOST_METHODS: readonly string[] = ['agent.launch', 'terminal.sendText', 'editor.open', 'notifications.show', 'commands.run'];

interface SmokeApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  dataDir: string;
  ws: string;
  /** A second real local directory that Orca does not list as a workspace. */
  other: string;
}

interface SkillRow {
  name: string;
  installed: boolean;
  source: string | null;
  path: string | null;
}

let app: SmokeApp | null = null;
let savedEnv: Record<string, string | undefined> = {};
let cleanResources: string[] | null = null;

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.push(full);
    }
  };
  await walk(root);
  return files.sort();
}

// FSReqPromise is an fs call still in flight and Immediate is this turn's check; neither keeps the loop alive.
function stableResources(): string[] {
  return process
    .getActiveResourcesInfo()
    .filter((kind) => kind !== 'FSReqPromise' && kind !== 'Immediate')
    .sort();
}

// Handles the loop still holds once nothing of theirs is closing, so a comparison is not a matter of timing.
async function settledResources(): Promise<string[]> {
  let previous = stableResources();
  for (let sample = 0; sample < 20; sample += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
    const next = stableResources();
    if (next.join('|') === previous.join('|')) return next;
    previous = next;
  }
  return previous;
}

async function waitFor(predicate: () => boolean, timeoutMs = WAIT_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('condition was not met in time');
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
}

const pause = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

function call(worker: TestWorker, name: string, input?: unknown): Promise<unknown> {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
}

function hostErrorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

// A local slicer, so the test does not lean on the code it checks.
function splitUtf8(text: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxBytes);
    while (end > start && Buffer.byteLength(text.slice(start, end), 'utf8') > maxBytes) end -= 1;
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

// Half of a surrogate pair on its own: a piece cut inside an emoji would not survive the JSON bridge.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// The bridge counts a whole frame, piece included as a JSON string: quotes and backslashes double there.
function frameBytes(piece: { index: number; text: string }): number {
  return Buffer.byteLength(JSON.stringify({ id: 1, ok: true, result: piece }), 'utf8');
}

async function reassemble(worker: TestWorker, envelope: DeckChunkedEnvelope): Promise<string> {
  let text = '';
  for (let index = 0; index < envelope.chunks; index += 1) {
    const piece = (await call(worker, 'deck.chunk.read', { id: envelope.id, index })) as { index: number; text: string };
    assert.equal(piece.index, index);
    assert.equal(typeof piece.text, 'string');
    assert.ok(Buffer.byteLength(piece.text, 'utf8') <= CHUNK_SLICE_BYTES);
    assert.ok(frameBytes(piece) <= FRAME_LIMIT_BYTES, `deck.chunk.read frame is ${frameBytes(piece)} bytes`);
    text += piece.text;
  }
  return text;
}

async function callJson(worker: TestWorker, name: string, input?: unknown): Promise<unknown> {
  const result = await call(worker, name, input);
  const envelope = result as Partial<DeckChunkedEnvelope>;
  return typeof envelope?.__deckChunked === 'boolean' ? JSON.parse(await reassemble(worker, envelope as DeckChunkedEnvelope)) : result;
}

async function mountSmokeApp(): Promise<SmokeApp> {
  if (cleanResources === null) cleanResources = await settledResources();
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-smoke-')));
  const dataDir = path.join(root, 'data');
  const ws = path.join(root, 'smoke-repo');
  const other = path.join(root, 'other-repo');
  await fs.mkdir(ws);
  await fs.mkdir(other);
  process.env.ORCA_MPD_DATA_DIR = dataDir;
  process.env.ORCA_MPD_REAL_HOME = path.join(root, 'home');
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-smoke', branch: 'main', displayName: 'smoke-repo', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: 'ws-smoke', kind: 'worktree', name: 'smoke-repo', projectId: 'proj-1', path: ws, branch: 'main', hostId: 'local' },
          { id: 'ws-remote', kind: 'worktree', name: 'remote-repo', projectId: 'proj-2', path: path.join(root, 'remote-repo'), branch: null, hostId: 'ssh:box' },
          { id: 'ws-missing', kind: 'folder', name: 'missing', projectId: null, path: path.join(root, 'removed'), branch: null, hostId: null },
        ],
        truncated: false,
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false },
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true },
      'editor.open': { opened: true },
    },
  });
  const worker = await mountWorker(workerMod, { host });
  app = { worker, host, root, dataDir, ws, other };
  return app;
}

beforeEach(() => {
  for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(async () => {
  if (app) {
    const current = app;
    app = null;
    await current.worker.deactivate();
    await fs.rm(current.root, { recursive: true, force: true });
  }
  for (const key of ISOLATION_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('worker smoke', () => {
  test('activate: bootstrap, health, first status bar paint and the three on-disk files', async () => {
    const { worker, host, dataDir, ws, other } = await mountSmokeApp();

    const updates = host.callsOf('statusBar.update') as Array<{ id: string; text: string }>;
    assert.deepEqual(updates.map((update) => update.id), ['deck-workroute', 'deck-env']);
    for (const update of updates) {
      assert.ok(update.text.length > 0);
      assert.ok(update.text.length <= 64, `${update.id} text is longer than 64 characters`);
    }

    const bootstrap = (await call(worker, 'deck.bootstrap')) as DeckBootstrapData;
    assert.equal(bootstrap.sqliteAvailable, true);
    assert.equal(bootstrap.ipcReady, true);
    assert.equal(bootstrap.dataDir, dataDir);
    assert.match(bootstrap.coreVersion, /^sha256-[0-9a-f]{12}$/);
    assert.equal(bootstrap.focusedCwd, ws);
    assert.deepEqual(bootstrap.workspaces.map((item) => item.id), ['ws-smoke']);
    assert.deepEqual(bootstrap.delivery.modes, ['launch', 'type']);
    assert.equal(bootstrap.delivery.defaultAgent, 'claude');
    // v0.2 defaults (spec §3.7 / §8.2): the 'auto' delivery mode types into an existing terminal and presses Enter.
    assert.equal(bootstrap.delivery.deliveryMode, 'auto');
    assert.equal(bootstrap.delivery.defaultMode, 'type');
    assert.equal(bootstrap.delivery.defaultAutoEnter, true);
    assert.deepEqual(bootstrap.delivery.terminals, [{ id: 'term-1', title: 'zsh' }]);
    assert.equal(bootstrap.skills.targets.length, 3);
    assert.equal(bootstrap.skills.defaultTargetId, 'global-shared');
    assert.ok(worker.posts.some((post) => post.event === 'deck.focus.changed' && (post.payload as { cwd?: string }).cwd === ws));
    assert.deepEqual([...new Set(host.calls.map((entry) => entry.method))].sort(), [...ALLOWED_HOST_METHODS].sort());
    assert.equal(worker.refusals.length, 0);

    // Whatever the panel asks for, the focused Orca workspace is what the deck resolves to.
    const listed = (await call(worker, 'deck.workspace.list', { workspaceUris: [other] })) as ApiResult<WorkspaceListData>;
    assert.equal(listed.ok, true);
    assert.equal(listed.ok ? listed.data.resolvedCwd : null, ws);
    assert.deepEqual(listed.ok ? listed.data.workspaces.map((item) => item.cwd) : [], [ws, other]);

    const health = (await call(worker, 'deck.health')) as ApiResult<WebHealthData>;
    assert.equal(health.ok, true);
    assert.equal(health.ok && health.data.runtime.sqliteAvailable, true);

    const ipcPath = path.join(dataDir, IPC_FILE);
    const ipc = JSON.parse(await fs.readFile(ipcPath, 'utf8')) as Record<string, unknown>;
    assert.equal(ipc.schemaVersion, 1);
    assert.equal(ipc.host, '127.0.0.1');
    assert.ok(typeof ipc.port === 'number' && ipc.port > 0 && ipc.port <= 65535);
    assert.match(String(ipc.token), /^[0-9a-f]{64}$/);
    assert.equal((await fs.stat(ipcPath)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(dataDir)).mode & 0o777, 0o700);

    const hostWorkspacePath = path.join(dataDir, HOST_WORKSPACE_FILE);
    const hostWorkspace = JSON.parse(await fs.readFile(hostWorkspacePath, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(hostWorkspace).sort(), [
      'byConversation',
      'byWorkspace',
      'conversationId',
      'cwd',
      'hookEventName',
      'updatedAt',
      'workspacePaths',
    ]);
    assert.equal(hostWorkspace.cwd, ws);
    assert.deepEqual(hostWorkspace.workspacePaths, [ws]);
    assert.equal((await fs.stat(hostWorkspacePath)).mode & 0o777, 0o600);

    const bundled = await fs.readFile(path.join(PLUGIN_ROOT, 'bundle', MCP_FILE));
    assert.ok((await fs.readFile(path.join(dataDir, MCP_FILE))).equals(bundled));
  });

  test('markdown round trip keeps every snapshot inside the data directory', async () => {
    const { worker, dataDir, ws } = await mountSmokeApp();

    const selected = (await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' })) as ApiResult<WorkspaceSelectBackendData>;
    assert.equal(selected.ok, true);
    assert.equal(selected.ok && selected.data.backendId, 'markdown');

    const created = (await call(worker, 'deck.tickets.create', { cwd: ws, kind: 'map', title: 'Smoke map ticket' })) as ApiResult<TicketsCreateData>;
    assert.equal(created.ok, true);
    assert.ok(created.ok && typeof created.data.key === 'string');
    const key = created.ok ? created.data.key : '';

    const snapshot = (await call(worker, 'deck.snapshot.read', { cwd: ws })) as ApiResult<SnapshotReadData>;
    assert.equal(snapshot.ok, true);
    assert.ok(snapshot.ok && snapshot.data.rev > 0);
    assert.ok(JSON.stringify(snapshot).includes('Smoke map ticket'));

    const patched = (await call(worker, 'deck.tickets.patch', {
      cwd: ws,
      key,
      patch: { title: 'Smoke map ticket (patched)' },
    })) as ApiResult<TicketsPatchData>;
    assert.equal(patched.ok, true);
    assert.equal(patched.ok ? patched.data.ticket.title : null, 'Smoke map ticket (patched)');

    const dataFiles = await listFiles(dataDir);
    const sqliteFiles = dataFiles.filter((file) => /snapshots\/[0-9a-f]{16}\/markdown\.sqlite$/.test(file));
    assert.equal(sqliteFiles.length, 1, `expected one markdown.sqlite under ${dataDir}/snapshots, found ${dataFiles.join(', ')}`);
    const workspaceFiles = await listFiles(ws);
    assert.equal(workspaceFiles.some((file) => file.includes(`${path.sep}${WORKSPACE_CACHE_DIR}${path.sep}`)), false);
    assert.equal(await exists(path.join(ws, WORKSPACE_CACHE_DIR)), false);
    assert.equal(workspaceFiles.some((file) => file.endsWith('.sqlite')), false);

    const changedPosts = () => worker.posts.filter((post) => post.event === 'deck.changed');
    await waitFor(() => changedPosts().length > 0);
    for (const post of changedPosts()) {
      assert.equal((post.payload as { cwd?: string }).cwd, ws);
      assert.ok((post.payload as { changed: string[] }).changed.includes('snapshot'));
    }
  });
});

describe('worker smoke: MCP proxy and guards', () => {
  test('the real MCP proxy lists the ticket through host-workspace.json when no cwd is given', async () => {
    const { worker, dataDir, ws } = await mountSmokeApp();
    await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });
    const created = (await call(worker, 'deck.tickets.create', { cwd: ws, kind: 'map', title: 'MCP smoke map' })) as ApiResult<TicketsCreateData>;
    assert.equal(created.ok, true);
    const key = created.ok ? created.data.key : '';

    const mcp = await startMcpClient({ ...process.env, ORCA_MPD_DATA_DIR: dataDir });
    try {
      const init = await handshake(mcp, 'mpd-smoke');
      assert.equal(init.result?.serverInfo?.name, 'orca-mattpocock-deck');
      const listed = await mcp.send('tools/list');
      assert.equal(listed.error, undefined);
      const names = (listed.result?.tools ?? []).map((tool) => tool.name);
      assert.equal(names.length, 11);
      for (const name of ['deck_issue_list', 'deck_issue_create', 'deck_context', 'suggest_next_steps']) assert.ok(names.includes(name), name);
      for (const name of names) assert.equal(name.startsWith('deck_status_'), false, name);
      // 0 resources: the server declares no resources capability, so the SDK answers Method not found.
      const resources = await mcp.send('resources/list');
      assert.ok(resources.error?.code === -32601 || (resources.result?.resources ?? []).length === 0, JSON.stringify(resources));

      const listedTickets = await mcp.send('tools/call', { name: 'deck_issue_list', arguments: {} });
      assert.equal(listedTickets.error, undefined);
      assert.notEqual(listedTickets.result?.isError, true);
      assert.equal(listedTickets.result?.structuredContent?.ok, true);
      const text = listedTickets.result?.content?.map((item) => item.text ?? '').join('\n') ?? '';
      assert.ok(text.includes('MCP smoke map'));
      assert.ok(text.includes(key));
    } finally {
      await mcp.close();
    }
  });

  test('guards hold: withdrawn shell routes stay gone, no bundled skill marked installed', async () => {
    const { worker, host, ws } = await mountSmokeApp();

    // v0.2 §6.7 removed the old-host conversation route: no handler remains, so the worker answers unknown_method.
    await assert.rejects(call(worker, 'deck.shell.startConversation', { cwd: ws, message: 'hello' }), (error: unknown) => hostErrorCode(error) === 'unknown_method');

    const skills = (await call(worker, 'deck.skills.list', { cwd: ws })) as ApiResult<{ skills: SkillRow[] }>;
    assert.equal(skills.ok, true);
    const rows: SkillRow[] = skills.ok ? skills.data.skills : [];
    assert.equal(rows.length, 27);
    assert.equal(new Set(rows.map((skill) => skill.name)).size, 27);
    for (const skill of rows) {
      assert.equal(skill.installed, false, skill.name);
      assert.equal(skill.source, null);
      assert.equal(skill.path, null);
    }

    await assert.rejects(call(worker, 'deck.shell.pickDirectory', {}), (error: unknown) => hostErrorCode(error) === 'unknown_method');
    await assert.rejects(call(worker, 'deck.shell.openExternal', { url: 'https://example.com' }), (error: unknown) => hostErrorCode(error) === 'unknown_method');
    // v0.2 §6.7 withdrew the silent system `open` as well (AUD-09).
    await assert.rejects(call(worker, 'deck.shell.openPath', { targetPath: ws, cwd: ws }), (error: unknown) => hostErrorCode(error) === 'unknown_method');

    for (const method of NEVER_CALLED_HOST_METHODS) assert.equal(host.callsOf(method).length, 0, method);
    assert.deepEqual(host.calls.map((entry) => entry.method).filter((method) => !ALLOWED_HOST_METHODS.includes(method)), []);
    assert.equal(worker.refusals.length, 0);
  });

  test('deck.desktop.openFile opens a whitelisted file as one editor.open, and refuses the rest before the host hears of it', async () => {
    const { worker, host, ws, other } = await mountSmokeApp();
    await fs.writeFile(path.join(ws, 'AGENTS.md'), '# smoke\n');
    await fs.writeFile(path.join(ws, '.env'), 'TOKEN=secret\n');
    await fs.mkdir(path.join(other, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(other, 'docs', 'agents', 'guide.md'), '# guide\n');
    const before = host.callsOf('editor.open').length;

    assert.deepEqual(await call(worker, 'deck.desktop.openFile', { cwd: ws, path: 'AGENTS.md' }), { ok: true, data: { opened: true, path: 'AGENTS.md' } });
    assert.deepEqual(host.callsOf('editor.open').slice(before), [{ workspaceId: 'ws-smoke', path: 'AGENTS.md' }]);
    // `../.env` and `.env`: refused in the worker, with the path and the reason for the panel's hint.
    for (const [refused, reason] of [['../.env', 'format'], ['.env', 'whitelist']] as const) {
      const result = (await call(worker, 'deck.desktop.openFile', { cwd: ws, path: refused })) as ApiErr;
      assert.equal(result.ok, false, refused);
      assert.equal(result.error.code, 'invalid_input', refused);
      assert.deepEqual(result.error.detail, { path: refused, reason });
    }
    // A directory the host lists with a remote hostId is not a local workspace: the editor is not asked.
    const remote = (await call(worker, 'deck.desktop.openFile', { cwd: other, path: 'docs/agents/guide.md' })) as ApiErr;
    assert.equal(remote.error.code, 'workspace_not_found');
    assert.deepEqual(remote.error.detail, { path: 'docs/agents/guide.md', reason: 'workspace-not-listed' });
    assert.equal(host.callsOf('editor.open').length, before + 1);
    assert.equal(host.callsOf('commands.run').length, 0);
    for (const method of ['shell.openExternal', 'terminal.sendText', 'agent.launch']) assert.equal(host.callsOf(method).length, 0, method);
    assert.equal(worker.refusals.length, 0);
  });
});

describe('worker smoke: chunking and shutdown', () => {
  test('a payload over 48 KiB round-trips through deck.chunk.* in both directions', async () => {
    const { worker, ws } = await mountSmokeApp();
    await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });

    const unit = '地图卡片正文：中文与 emoji 🗺️🚀 mixed with ascii text. ';
    const body = unit.repeat(Math.ceil((70 * 1024) / Buffer.byteLength(unit, 'utf8')));
    const payload = JSON.stringify({ cwd: ws, kind: 'spec', title: 'Chunked smoke ticket', body });
    const bytes = Buffer.byteLength(payload, 'utf8');
    assert.ok(bytes > CHUNK_THRESHOLD_BYTES + 16 * 1024);

    const begin = (await call(worker, 'deck.chunk.begin', { bytes })) as { id: string };
    assert.equal(typeof begin.id, 'string');
    const parts = splitUtf8(payload, CHUNK_SLICE_BYTES);
    assert.ok(parts.length >= 2);
    let received = 0;
    for (let index = 0; index < parts.length; index += 1) {
      const appended = (await call(worker, 'deck.chunk.append', { id: begin.id, index, text: parts[index] })) as { received: number; complete: boolean };
      received = appended.received;
      assert.equal(appended.complete, index === parts.length - 1);
    }
    assert.equal(received, bytes);

    const createdEnvelope = (await call(worker, 'deck.tickets.create', { __deckChunkedInput: begin.id })) as DeckChunkedEnvelope;
    assert.equal(createdEnvelope.__deckChunked, true);
    assert.equal(typeof createdEnvelope.id, 'string');
    assert.ok(createdEnvelope.bytes > CHUNK_THRESHOLD_BYTES);
    assert.ok(createdEnvelope.chunks >= 2);
    const createdText = await reassemble(worker, createdEnvelope);
    assert.equal(Buffer.byteLength(createdText, 'utf8'), createdEnvelope.bytes);
    const created = JSON.parse(createdText) as ApiResult<TicketsCreateData>;
    assert.equal(created.ok, true);
    assert.ok(created.ok && typeof created.data.key === 'string');
    const key = created.ok ? created.data.key : '';

    // Reading the last slice drops the entry.
    assert.equal(await call(worker, 'deck.chunk.read', { id: createdEnvelope.id, index: 0 }), null);
    assert.equal(await call(worker, 'deck.chunk.read', { id: 'no-such-entry', index: 0 }), null);

    const detailEnvelope = (await call(worker, 'deck.tickets.detail', { cwd: ws, key, includeComments: true })) as DeckChunkedEnvelope;
    assert.equal(detailEnvelope.__deckChunked, true);
    assert.ok(detailEnvelope.bytes > CHUNK_THRESHOLD_BYTES);
    const detail = JSON.parse(await reassemble(worker, detailEnvelope)) as ApiResult<TicketsDetailData>;
    assert.equal(detail.ok, true);
    assert.equal(detail.ok ? detail.data.ticket.title : null, 'Chunked smoke ticket');
    assert.equal(detail.ok ? String(detail.data.ticket.body).includes(body.slice(0, 400)) : false, true);

    await assert.rejects(call(worker, 'deck.chunk.begin', { bytes: 4 * 1024 * 1024 + 1 }), (error: unknown) => hostErrorCode(error) === 'too_large');
    await assert.rejects(call(worker, 'deck.chunk.append', { id: 'x', index: 0 }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
  });

  test('a quote-dense answer is sliced by wire size, so no deck.chunk.read frame reaches the bridge limit', async () => {
    const { worker, ws } = await mountSmokeApp();
    await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });

    // Mostly quotes, plus a backslash and multi-byte characters: as a JSON string each row grows by ~69%.
    const row = '01,"""""""""""""""\\\\"""","中🚀"\n';
    const body = row.repeat(Math.ceil((120 * 1024) / Buffer.byteLength(row, 'utf8')));
    const created = (await callJson(worker, 'deck.tickets.create', { cwd: ws, kind: 'map', title: 'Dense smoke ticket', body })) as ApiResult<TicketsCreateData>;
    assert.equal(created.ok, true);
    const key = created.ok ? created.data.key : '';

    const envelope = (await call(worker, 'deck.tickets.detail', { cwd: ws, key, includeComments: true })) as DeckChunkedEnvelope;
    assert.equal(envelope.__deckChunked, true);
    assert.ok(envelope.chunks >= 3);
    let largestFrame = 0;
    for (let index = 0; index < envelope.chunks; index += 1) {
      const piece = (await call(worker, 'deck.chunk.read', { id: envelope.id, index })) as { index: number; text: string };
      largestFrame = Math.max(largestFrame, frameBytes(piece));
      assert.ok(frameBytes(piece) <= FRAME_LIMIT_BYTES, `deck.chunk.read frame ${index} is ${frameBytes(piece)} bytes`);
      assert.ok(Buffer.byteLength(JSON.stringify(piece.text), 'utf8') <= CHUNK_SLICE_WIRE_BYTES, `slice ${index} is too long once quoted`);
      assert.equal(LONE_SURROGATE.test(piece.text), false, `slice ${index} ends or starts inside a surrogate pair`);
    }
    assert.ok(largestFrame < FRAME_LIMIT_BYTES - 15 * 1024, `largest frame ${largestFrame} bytes leaves too little headroom`);

    const again = (await callJson(worker, 'deck.tickets.detail', { cwd: ws, key, includeComments: true })) as ApiResult<TicketsDetailData>;
    const detail = again;
    assert.equal(detail.ok, true);
    assert.ok(detail.ok && String(detail.data.ticket.body).includes(row.repeat(5)));
  });

  test('stopping while an MCP write is still running inside the core leaves no upstream cache directory in the workspace', async () => {
    const { worker, dataDir, ws } = await mountSmokeApp();
    await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });
    // The real proxy reaches the core's own port, so the worker cannot see or wait for the write.
    const mcp = await startMcpClient({ ...process.env, ORCA_MPD_DATA_DIR: dataDir });
    let answer: RpcMessage | undefined;
    try {
      await handshake(mcp, 'smoke');
      const write = mcp
        .send('tools/call', { name: 'deck_issue_create', arguments: { title: 'MCP racing write', kind: 'bug' } })
        .then(
          (reply) => {
            answer = reply;
          },
          () => undefined,
        );
      await pause(10);
      const started = performance.now();
      await worker.deactivate();
      const elapsed = performance.now() - started;
      await write;

      assert.ok(elapsed < 1000, `deactivate took ${Math.round(elapsed)} ms`);
      assert.equal(await exists(path.join(dataDir, IPC_FILE)), false);
      // The core was gone when the proxy's request arrived: the write must be reported as not done, never as ok.
      const content = answer?.result?.structuredContent as { status?: string } | undefined;
      assert.ok(answer?.error !== undefined || answer?.result?.isError === true || content?.status !== 'ok', `the write answered ${JSON.stringify(answer)}`);
    } finally {
      await mcp.close();
    }
    await pause(400);
    assert.equal(await exists(path.join(ws, WORKSPACE_CACHE_DIR)), false);
    assert.equal((await listFiles(ws)).some((file) => file.endsWith('.sqlite')), false);
    const baseline = cleanResources;
    assert.ok(baseline);
    assert.deepEqual(await settledResources(), baseline);
  });

  test('deactivate finishes under 500 ms, removes sidecar-ipc.json and leaves nothing on the event loop', async () => {
    const current = await mountSmokeApp();
    const ipcPath = path.join(current.dataDir, IPC_FILE);
    assert.equal(await exists(ipcPath), true);

    const started = performance.now();
    await current.worker.deactivate();
    const elapsed = performance.now() - started;

    assert.ok(elapsed < 500, `deactivate took ${Math.round(elapsed)} ms`);
    assert.equal(await exists(ipcPath), false);
    await current.worker.deactivate();
    const baseline = cleanResources;
    assert.ok(baseline);
    assert.deepEqual(await settledResources(), baseline);
  });

  // The worker calls the core services directly, outside the core's call tracker, so a slow write is invisible
  // to `dispose()`. These tests open the core in this realm and make that late write by hand.
  async function mountLateWrite(): Promise<{ runtime: DeckCoreRuntime; root: string; ws: string; dataDir: string }> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-late-'));
    const ws = path.join(root, 'repo');
    const dataDir = path.join(root, 'data');
    await fs.mkdir(ws);
    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.2.0',
      disableIpc: true,
      openLogDir: async () => ({ opened: false }),
    });
    await runtime.services.workspace.selectBackend({ cwd: ws, backendId: 'markdown' });
    return { runtime, root, ws, dataDir };
  }

  const lateWrite = (runtime: DeckCoreRuntime, ws: string): Promise<unknown> =>
    runtime.services.tickets.create({ cwd: ws, kind: 'map', title: 'Late write' }).catch((err: unknown) => err);

  test('a late write after dispose() lands on the plugin data directory, never on the workspace', async () => {
    const { runtime, root, ws, dataDir } = await mountLateWrite();
    try {
      await runtime.dispose();
      await lateWrite(runtime, ws);
      assert.equal(await exists(path.join(ws, WORKSPACE_CACHE_DIR)), false, 'the late write reached the workspace cache');
      assert.equal((await listFiles(ws)).some((file) => file.endsWith('.sqlite')), false);
      assert.ok((await listFiles(dataDir)).some((file) => file.endsWith('markdown.sqlite')), 'the late write did not reach the data directory');
    } finally {
      await runtime.dispose().catch(() => undefined);
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('the snapshot behind a late write sits at <dataDir>/snapshots/<workspace hash>/<backend>.sqlite', async () => {
    const { runtime, root, ws, dataDir } = await mountLateWrite();
    try {
      await runtime.dispose();
      await lateWrite(runtime, ws);
      const files = await listFiles(dataDir);
      assert.ok(
        files.some((file) => /[/\\]snapshots[/\\][0-9a-f]{16}[/\\]markdown\.sqlite$/.test(file)),
        `no snapshot under <dataDir>/snapshots/<wsHash>/: ${files.join(', ')}`,
      );
      assert.ok(runtime.planCursorRootDir.startsWith(dataDir), 'plan cursors are not rooted under the data directory');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('a disposed runtime never withdraws the data-directory injection of a newer one', async () => {
    const first = await mountLateWrite();
    const second = await mountLateWrite();
    try {
      await first.runtime.dispose();
      await lateWrite(second.runtime, second.ws);
      assert.equal(await exists(path.join(second.ws, WORKSPACE_CACHE_DIR)), false, 'the disposed runtime withdrew the injection of the current one');
      assert.ok((await listFiles(second.dataDir)).some((file) => file.endsWith('markdown.sqlite')));
    } finally {
      await second.runtime.dispose().catch(() => undefined);
      await fs.rm(first.root, { recursive: true, force: true });
      await fs.rm(second.root, { recursive: true, force: true });
    }
  });

  test('stopping while a write is still running leaves no upstream cache directory in the workspace', async () => {
    const { worker, dataDir, ws } = await mountSmokeApp();
    await call(worker, 'deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });

    // Not awaited: the worker stops while the request and its follow-up work are still running.
    const racing = call(worker, 'deck.tickets.create', { cwd: ws, kind: 'map', title: 'Racing write' }).catch(() => undefined);
    const started = performance.now();
    await worker.deactivate();
    const elapsed = performance.now() - started;
    await racing;

    assert.ok(elapsed < 1000, `deactivate took ${Math.round(elapsed)} ms`);
    assert.equal(await exists(path.join(dataDir, IPC_FILE)), false);
    await pause(400);
    assert.equal(await exists(path.join(ws, WORKSPACE_CACHE_DIR)), false);
    assert.equal((await listFiles(ws)).some((file) => file.endsWith('.sqlite')), false);
    const baseline = cleanResources;
    assert.ok(baseline);
    assert.deepEqual(await settledResources(), baseline);
  });
});
