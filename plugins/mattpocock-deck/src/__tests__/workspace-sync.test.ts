import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeckBootstrapData, DeliverTargetsData, LocalOrcaWorkspace } from '../orca-types.ts';
import type { StatusBarHost } from '../status-bar.ts';
import { formatStatusBarItems, syncStatusBar, truncateStatusBarText } from '../status-bar.ts';
import { createWorkspaceSync, isLocalHostId } from '../workspace-sync.ts';
import type { HostWorkspaceFile, HostWorkspaceSnapshot, WorkspaceSyncDeps } from '../workspace-sync.ts';
import * as workerMod from '../worker.ts';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const HOST_WORKSPACE_FILE = 'host-workspace.json';
const HOST_WORKSPACE_KEYS: readonly string[] = ['byConversation', 'byWorkspace', 'conversationId', 'cwd', 'hookEventName', 'updatedAt', 'workspacePaths'];
const LOCALE_PREF_KEY = 'matt-deck:locale';
const NO_FOCUS_ZH = 'MattPocock Deck：当前没有聚焦的本地工作区';
const NO_FOCUS_EN = 'MattPocock Deck: no local workspace is focused';
const MCP_TIMEOUT_MS = 15_000;

interface Post {
  event: string;
  payload: unknown;
}

interface ChangePost {
  cwd: string;
  rev: number;
  changed: string[];
  at: number;
}

interface FakeOrca {
  orca: WorkspaceSyncDeps['orca'];
  posts: Post[];
  calls: string[];
  answer(method: string, value: unknown): void;
}

interface SyncApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  dataDir: string;
  wsA: string;
  wsB: string;
  /** A real local directory Orca lists with no host recorded. */
  other: string;
  /** A real local directory that Orca lists as a workspace of another machine. */
  remote: string;
}

interface IpcReply {
  status: number;
  body: Record<string, unknown>;
}

interface McpReply {
  result?: {
    serverInfo?: { name?: string };
    tools?: Array<{ name: string }>;
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
}

interface McpClient {
  send(method: string, params?: unknown): Promise<McpReply>;
  notify(method: string, params?: unknown): void;
  close(): Promise<void>;
}

let roots: string[] = [];
let app: SyncApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

const pause = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

async function makeRoot(label: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-sync-${label}-`)));
  roots.push(root);
  return root;
}

async function removeRoot(root: string): Promise<void> {
  try {
    await fs.rm(root, { recursive: true, force: true });
  } catch {
    await pause(300);
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) assert.fail(`${label} was not met within ${timeoutMs} ms`);
    await pause(15);
  }
}

const readJson = async <T>(file: string): Promise<T> => JSON.parse(await fs.readFile(file, 'utf8')) as T;

// Lets the worker finish what an event started, then waits for the 250 ms change window to close.
async function settle(current: SyncApp): Promise<void> {
  await pause(60);
  let seen = changePosts(current.worker).length;
  let quietSince = Date.now();
  while (Date.now() - quietSince < 330) {
    await pause(25);
    if (changePosts(current.worker).length !== seen) {
      seen = changePosts(current.worker).length;
      quietSince = Date.now();
    }
  }
}

const changePosts = (worker: TestWorker): ChangePost[] =>
  worker.posts.filter((post) => post.event === 'deck.changed').map((post) => post.payload as ChangePost);

const postsOf = (worker: TestWorker, event: string): unknown[] => worker.posts.filter((post) => post.event === event).map((post) => post.payload);

const lastStatusBar = (host: MockHost): Record<string, string> => {
  const texts: Record<string, string> = {};
  for (const entry of host.callsOf('statusBar.update') as Array<{ id: string; text: string }>) texts[entry.id] = entry.text;
  return texts;
};

const contextFor = (workspaceId: string, displayName: string, branch = 'main') => ({ workspaceId, branch, displayName, terminals: [] });

// Delivers a focus event and returns once the worker has asked the host about it.
async function refocus(current: SyncApp, context: ReturnType<typeof contextFor> | null): Promise<void> {
  const reads = current.host.callsOf('workspace.readContext').length;
  current.host.respond('workspace.readContext', context);
  await current.worker.emit('workspace.changed', { context });
  await waitUntil(() => current.host.callsOf('workspace.readContext').length > reads, 'the workspace event reached the worker');
}

function fakeOrca(): FakeOrca {
  const posts: Post[] = [];
  const calls: string[] = [];
  const answers: Record<string, unknown> = {};
  const offered = ['workspace.list', 'workspace.readContext'];
  const orca = {
    host: {
      has: (method: string) => offered.includes(method),
      call: async (method: string) => {
        calls.push(method);
        const answer: unknown = answers[method];
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    panels: {
      post: (event: string, payload: unknown) => {
        posts.push({ event, payload });
      },
    },
  };
  return {
    orca: orca as unknown as WorkspaceSyncDeps['orca'],
    posts,
    calls,
    answer: (method: string, value: unknown) => {
      answers[method] = value;
    },
  };
}

const workspaceRow = (id: string, dir: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  kind: 'worktree',
  name: path.basename(dir),
  projectId: null,
  path: dir,
  branch: null,
  hostId: 'local',
  ...extra,
});

async function mountSyncApp(options: { focused?: string | null } = {}): Promise<SyncApp> {
  const root = await makeRoot('app');
  const wsA = path.join(root, 'repo-a');
  const wsB = path.join(root, 'repo-b');
  const other = path.join(root, 'other-folder');
  const remote = path.join(root, 'remote-repo');
  for (const dir of [wsA, wsB, other, remote]) await fs.mkdir(dir);
  process.env.ORCA_MPD_DATA_DIR = path.join(root, 'data');
  process.env.ORCA_MPD_REAL_HOME = path.join(root, 'home');
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const focusedId = options.focused === undefined ? 'ws-a' : options.focused;
  const host = mockHost({
    results: {
      'workspace.readContext': focusedId === null ? null : contextFor(focusedId, focusedId === 'ws-a' ? 'repo-a' : 'repo-b'),
      'workspace.list': {
        workspaces: [
          workspaceRow('ws-a', wsA, { branch: 'main', projectId: 'proj-1' }),
          workspaceRow('ws-b', wsB, { projectId: 'proj-1' }),
          workspaceRow('ws-no-host', other, { kind: 'folder', hostId: null }),
          workspaceRow('ws-remote', remote, { hostId: 'ssh:box' }),
          workspaceRow('ws-gone', path.join(root, 'gone-folder'), { kind: 'folder' }),
        ],
        truncated: false,
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false },
      'agents.list': { agents: [] },
    },
  });
  const worker = await mountWorker(workerMod, { host });
  const mounted = { worker, host, root, dataDir: path.join(root, 'data'), wsA, wsB, other, remote };
  app = mounted;
  const file = path.join(mounted.dataDir, HOST_WORKSPACE_FILE);
  await waitUntil(() => fs.stat(file).then(() => true, () => false), 'host-workspace.json is written at start');
  return mounted;
}

const call = (worker: TestWorker, name: string, input?: unknown): Promise<unknown> => {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
};

async function okData<T>(worker: TestWorker, name: string, input?: unknown): Promise<T> {
  const result = (await call(worker, name, input)) as { ok: boolean; data: T; error?: { code: string; message: string } };
  assert.equal(result.ok, true, `${name}: ${result.ok ? '' : `${result.error?.code} ${result.error?.message}`}`);
  return result.data;
}

async function createBug(current: SyncApp, cwd: string, title: string): Promise<string> {
  await okData(current.worker, 'deck.workspace.selectBackend', { cwd, backendId: 'markdown' });
  const created = await okData<{ key: string }>(current.worker, 'deck.tickets.create', { cwd, kind: 'bug', title });
  return created.key;
}

function ipcPort(dataDir: string): Promise<{ port: number; token: string; file: string }> {
  return readJson<{ port: number; token: string }>(path.join(dataDir, 'sidecar-ipc.json')).then((found) => ({ ...found, file: path.join(dataDir, 'sidecar-ipc.json') }));
}

function ipcRequest(port: number, route: string, method: 'GET' | 'POST', body: unknown, headers: Record<string, string>): Promise<IpcReply> {
  return new Promise((resolve, reject) => {
    const data = method === 'GET' ? undefined : JSON.stringify(body);
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method,
        // A private agent per request: nothing stays open once the answer is in.
        agent: false,
        headers: {
          ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) }),
          ...headers,
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
        });
      },
    );
    request.on('error', reject);
    request.end(data);
  });
}

// The MCP server as the manifest starts it: the copy in the data directory, told where that is.
async function startMcp(dataDir: string): Promise<McpClient> {
  const manifest = await readJson<{ contributes: { mcpServers: Array<{ command: string; args: string[] }> } }>(path.join(PLUGIN_ROOT, 'orca-plugin.json'));
  const server = manifest.contributes.mcpServers[0];
  assert.ok(server);
  const child = spawn(server.command, server.args, { env: { ...process.env, ORCA_MPD_DATA_DIR: dataDir }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map<number, (reply: McpReply) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // `close` fires once the child has exited and its stdio handles are gone; `exit` alone leaves them.
  let didClose = false;
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      didClose = true;
      resolve();
    });
  });
  let buffer = '';
  let nextId = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let index = buffer.indexOf('\n'); index !== -1; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line === '') continue;
      const reply = JSON.parse(line) as McpReply & { id?: number };
      if (reply.id !== undefined) waiting.get(reply.id)?.(reply);
    }
  });
  child.stderr.resume();
  return {
    send(method, params) {
      return new Promise<McpReply>((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`MCP ${method} did not answer within ${MCP_TIMEOUT_MS} ms`));
        }, MCP_TIMEOUT_MS);
        timers.add(timer);
        waiting.set(id, (reply) => {
          clearTimeout(timer);
          timers.delete(timer);
          resolve(reply);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      child.stdin.end();
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((resolve) => {
            giveUp = setTimeout(resolve, 2000);
          }),
        ]);
      } finally {
        clearTimeout(giveUp);
        for (const timer of timers) clearTimeout(timer);
        waiting.clear();
      }
      if (!didClose) {
        child.kill();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        await Promise.race([closed, pause(2000)]);
      }
    },
  };
}

const mcpText = (reply: McpReply): string => (reply.result?.content ?? []).map((item) => item.text ?? '').join('\n');

beforeEach(() => {
  for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
});

afterEach(async () => {
  if (app) {
    const current = app;
    app = null;
    await current.worker.deactivate();
  }
  for (const root of roots.splice(0)) await removeRoot(root);
  for (const key of ISOLATION_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('workspace sync: change announcements', () => {
  test('merges the changes of one workspace into a single deck.changed 250 ms after the first', async () => {
    const root = await makeRoot('debounce');
    const fake = fakeOrca();
    const postedAt: number[] = [];
    const record = (event: string, payload: unknown): void => {
      postedAt.push(Date.now());
      fake.posts.push({ event, payload });
    };
    const sync = createWorkspaceSync({ orca: { host: fake.orca.host, panels: { post: record } } as unknown as WorkspaceSyncDeps['orca'], dataDir: path.join(root, 'data'), log: () => undefined });
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    const started = Date.now();

    sync.notifyChanged(alpha, 1, ['snapshot']);
    sync.notifyChanged(alpha, 2, ['snapshot']);
    sync.notifyChanged(alpha, 7, ['checks']);
    sync.notifyChanged(beta, 0, ['skills']);
    await pause(120);
    assert.equal(fake.posts.length, 0);

    await waitUntil(() => fake.posts.length >= 2, 'both workspaces are announced');
    assert.ok((postedAt[0] ?? 0) - started >= 240, `the first post came ${String((postedAt[0] ?? 0) - started)} ms after the first change`);
    assert.deepEqual(
      fake.posts.map((post) => [post.event, (post.payload as ChangePost).cwd, (post.payload as ChangePost).rev, (post.payload as ChangePost).changed]),
      [['deck.changed', alpha, 7, ['snapshot', 'checks']], ['deck.changed', beta, 0, ['skills']]],
    );
    for (const post of fake.posts) {
      const at = (post.payload as ChangePost).at;
      assert.ok(typeof at === 'number' && at >= started && at <= (postedAt[0] ?? 0), 'at is the time of the last change, not of the post');
    }

    // A change after the window closed starts a new one, and the domains keep their fixed order.
    await pause(200);
    sync.notifyChanged(alpha, 3, ['skills', 'snapshot', 'labelColors', 'checks', 'notifications']);
    sync.notifyChanged(alpha, 9, []);
    await waitUntil(() => fake.posts.length >= 3, 'the second window closes');
    await pause(320);
    assert.equal(fake.posts.length, 3);
    assert.deepEqual(fake.posts[2]?.payload, { cwd: alpha, rev: 9, changed: ['snapshot', 'checks', 'labelColors', 'notifications', 'skills'], at: (fake.posts[2]?.payload as ChangePost).at });
  });

  test('ignores unknown domains, bad revisions and empty workspace paths', async () => {
    const root = await makeRoot('ignored');
    const fake = fakeOrca();
    const cwd = path.join(root, 'alpha');
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir: path.join(root, 'data'), log: () => undefined });

    sync.notifyChanged('', 1, ['snapshot']);
    sync.notifyChanged('   ', 1, ['snapshot']);
    sync.notifyChanged(cwd, -5, ['bogus', 'notifications', 'notifications'] as never);
    sync.notifyChanged(cwd, Number.NaN, []);
    await waitUntil(() => fake.posts.length >= 1, 'the one real change is announced');
    assert.deepEqual(fake.posts, [{ event: 'deck.changed', payload: { cwd, rev: 0, changed: ['notifications'], at: (fake.posts[0]?.payload as ChangePost).at } }]);

    // Nothing was scheduled for the empty paths: disposing flushes what is pending, and nothing more appears.
    sync.notifyChanged(cwd, 4, ['snapshot']);
    sync.dispose();
    assert.equal(fake.posts.length, 2);
    sync.notifyChanged(cwd, 5, ['snapshot']);
    await pause(320);
    assert.equal(fake.posts.length, 2);
  });

  test('disposing announces what is still waiting', async () => {
    const root = await makeRoot('dispose');
    const fake = fakeOrca();
    const cwd = path.join(root, 'alpha');
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir: path.join(root, 'data'), log: () => undefined });
    sync.notifyChanged(cwd, 12, ['snapshot']);
    sync.notifyChanged(path.join(root, 'beta'), 0, ['checks']);
    sync.dispose();
    sync.dispose();
    assert.deepEqual(
      fake.posts.map((post) => [(post.payload as ChangePost).cwd, (post.payload as ChangePost).rev, (post.payload as ChangePost).changed]),
      [[cwd, 12, ['snapshot']], [path.join(root, 'beta'), 0, ['checks']]],
    );
  });
});

describe('workspace sync: host-workspace.json', () => {
  test('records the focused workspace and the local workspaces under exactly seven keys', async () => {
    const root = await makeRoot('file');
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    const remote = path.join(root, 'remote');
    for (const dir of [alpha, beta, remote]) await fs.mkdir(dir);
    await fs.symlink('alpha', path.join(root, 'alias-of-alpha'));
    const dataDir = path.join(root, 'data');
    const fake = fakeOrca();
    fake.answer('workspace.readContext', contextFor('ws-alpha', 'alpha'));
    fake.answer('workspace.list', {
      workspaces: [
        workspaceRow('ws-alpha', path.join(root, 'alias-of-alpha'), { branch: 'main', projectId: 'proj-1' }),
        workspaceRow('ws-beta', beta),
        workspaceRow('ws-remote', remote, { hostId: 'ssh:box' }),
        workspaceRow('ws-runtime', remote, { hostId: 'runtime:docker' }),
        workspaceRow('ws-gone', path.join(root, 'missing')),
        workspaceRow('ws-no-path', '', { hostId: null }),
        workspaceRow('', alpha),
        { id: 'ws-not-an-object-path', path: 7 },
      ],
    });
    const logs: string[] = [];
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir, log: (message: string) => logs.push(message) });
    const before = Date.now();

    const first: HostWorkspaceSnapshot = await sync.refreshFromHost();
    const alias = path.join(root, 'alias-of-alpha');
    const expectedWorkspaces: LocalOrcaWorkspace[] = [
      { id: 'ws-alpha', name: 'alias-of-alpha', path: alias, branch: 'main', kind: 'worktree', projectId: 'proj-1' },
      { id: 'ws-beta', name: 'beta', path: beta, branch: null, kind: 'worktree', projectId: null },
    ];
    assert.deepEqual(first, { workspaces: expectedWorkspaces, focusedCwd: alpha, changed: true });
    assert.equal(sync.filePath, path.join(dataDir, HOST_WORKSPACE_FILE));
    const file = await readJson<HostWorkspaceFile>(sync.filePath);
    assert.deepEqual(Object.keys(file).sort(), [...HOST_WORKSPACE_KEYS]);
    assert.deepEqual(file, { cwd: alpha, workspacePaths: [alpha, beta], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: file.updatedAt, byConversation: {}, byWorkspace: {} });
    assert.ok(file.updatedAt >= before && file.updatedAt <= Date.now());
    assert.equal((await fs.stat(dataDir)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(sync.filePath)).mode & 0o777, 0o600);
    assert.equal((await fs.readFile(sync.filePath, 'utf8')).endsWith('}\n'), true);
    assert.deepEqual(fake.posts, [{ event: 'deck.focus.changed', payload: { cwd: alpha, workspaces: [alias, beta], source: 'workspace' } }]);

    // A refresh that finds the same focus and the same list changes nothing and announces nothing.
    const written = (await fs.stat(sync.filePath)).mtimeMs;
    const second: HostWorkspaceSnapshot = await sync.refreshFromHost();
    assert.deepEqual(second, { workspaces: expectedWorkspaces, focusedCwd: alpha, changed: false });
    assert.equal((await fs.stat(sync.filePath)).mtimeMs, written);
    assert.equal(fake.posts.length, 1);
    assert.equal(sync.getFocusedCwd(), alpha);
    assert.deepEqual(sync.getWorkspaces(), first.workspaces);
  });

  test('follows the focus, writes each change in place of the last one, and clears it when nothing is focused', async () => {
    const root = await makeRoot('focus');
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    const gamma = path.join(root, 'gamma');
    const remote = path.join(root, 'remote');
    for (const dir of [alpha, beta, gamma, remote]) await fs.mkdir(dir);
    const dataDir = path.join(root, 'data');
    const fake = fakeOrca();
    fake.answer('workspace.readContext', contextFor('ws-alpha', 'alpha'));
    fake.answer('workspace.list', { workspaces: [workspaceRow('ws-alpha', alpha), workspaceRow('ws-beta', beta)] });
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir, log: () => undefined });
    await sync.refreshFromHost();
    const firstInode = (await fs.stat(sync.filePath)).ino;

    fake.answer('workspace.readContext', contextFor('ws-beta', 'beta'));
    const moved: HostWorkspaceSnapshot = await sync.refreshFromHost();
    assert.deepEqual([moved.changed, moved.focusedCwd], [true, beta]);
    assert.notEqual((await fs.stat(sync.filePath)).ino, firstInode);
    assert.equal((await readJson<HostWorkspaceFile>(sync.filePath)).workspacePaths.join('|'), [beta, alpha].join('|'));
    assert.deepEqual(fake.posts.at(-1)?.payload, { cwd: beta, workspaces: [alpha, beta], source: 'workspace' });

    // A new local workspace joins the list and the file, with the focus in front.
    fake.answer('workspace.list', { workspaces: [workspaceRow('ws-gamma', gamma), workspaceRow('ws-alpha', alpha), workspaceRow('ws-beta', beta), workspaceRow('ws-remote', remote, { hostId: 'ssh:box' })] });
    const grown: HostWorkspaceSnapshot = await sync.refreshFromHost();
    assert.equal(grown.changed, true);
    const grownFile = await readJson<HostWorkspaceFile>(sync.filePath);
    assert.deepEqual({ ...grownFile, updatedAt: 0 }, { cwd: beta, workspacePaths: [beta, gamma, alpha], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: 0, byConversation: {}, byWorkspace: {} });
    assert.deepEqual((await fs.readdir(dataDir)).filter((name) => name.startsWith(HOST_WORKSPACE_FILE)), [HOST_WORKSPACE_FILE]);

    // Orca focuses nothing: the focus clears, and is announced once.
    const focus = async (context: unknown): Promise<HostWorkspaceSnapshot> => {
      fake.answer('workspace.readContext', context);
      return sync.refreshFromHost();
    };
    const nothing = await focus(null);
    assert.deepEqual([nothing.changed, nothing.focusedCwd], [true, null]);
    const remoteFocus = await focus(contextFor('ws-remote', 'remote', ''));
    // A workspace on another machine is no local focus either: nothing changes while nothing is focused.
    assert.deepEqual([remoteFocus.changed, remoteFocus.focusedCwd], [false, null]);
    const back = await focus(contextFor('ws-beta', 'beta'));
    assert.deepEqual([back.changed, back.focusedCwd], [true, beta]);
    const away = await focus(contextFor('ws-remote', 'remote', ''));
    assert.deepEqual([away.changed, away.focusedCwd], [true, null]);
    assert.deepEqual(fake.posts.slice(-3).map((post) => post.payload), [
      { cwd: null, workspaces: [gamma, alpha, beta], source: 'workspace' },
      { cwd: beta, workspaces: [gamma, alpha, beta], source: 'workspace' },
      { cwd: null, workspaces: [gamma, alpha, beta], source: 'workspace' },
    ]);
    assert.equal(fake.posts.length, 6);
    const clearedFile = await readJson<HostWorkspaceFile>(sync.filePath);
    assert.deepEqual({ ...clearedFile, updatedAt: 0 }, { cwd: '', workspacePaths: [gamma, alpha, beta], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: 0, byConversation: {}, byWorkspace: {} });
  });

  test('matches a focus by name only when exactly one local workspace fits', async () => {
    const root = await makeRoot('by-name');
    const alpha = path.join(root, 'alpha');
    const twinOne = path.join(root, 'twin-one');
    const twinTwo = path.join(root, 'twin-two');
    for (const dir of [alpha, twinOne, twinTwo]) await fs.mkdir(dir);
    const fake = fakeOrca();
    fake.answer('workspace.list', {
      workspaces: [
        workspaceRow('ws-alpha', alpha, { branch: 'main' }),
        { ...workspaceRow('ws-twin-1', twinOne), name: 'twin', branch: 'feature' },
        { ...workspaceRow('ws-twin-2', twinTwo), name: 'twin', branch: 'feature' },
      ],
    });
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir: path.join(root, 'data'), log: () => undefined });
    const focus = async (context: unknown): Promise<string | null> => {
      fake.answer('workspace.readContext', context);
      return (await sync.refreshFromHost()).focusedCwd;
    };
    assert.equal(await focus(contextFor('host-own-id-7', 'alpha', 'main')), alpha);
    assert.equal(await focus(contextFor('host-own-id-7', 'alpha', 'other-branch')), null);
    assert.equal(await focus(contextFor('host-own-id-7', 'twin', 'feature')), null);
    assert.equal(await focus({ workspaceId: '', branch: '', displayName: '', terminals: [] }), null);
    assert.equal(await focus({ workspaceId: 'ws-alpha', branch: '', displayName: 'nowhere near', terminals: [] }), alpha);
    assert.equal(await focus({ workspaceId: 'ws-gone', branch: 'main', displayName: 'alpha', terminals: [] }), alpha);
    assert.equal(await focus('not a context'), null);
  });

  test('keeps the previous focus and list when the host cannot answer', async () => {
    const root = await makeRoot('host-fails');
    const alpha = path.join(root, 'alpha');
    await fs.mkdir(alpha);
    const fake = fakeOrca();
    fake.answer('workspace.readContext', contextFor('ws-alpha', 'alpha'));
    fake.answer('workspace.list', { workspaces: [workspaceRow('ws-alpha', alpha)] });
    const logs: string[] = [];
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir: path.join(root, 'data'), log: (message: string) => logs.push(message) });

    fake.answer('workspace.readContext', new Error('host unavailable'));
    fake.answer('workspace.list', new Error('host unavailable'));
    const blind: HostWorkspaceSnapshot = await sync.refreshFromHost();
    assert.deepEqual(blind, { workspaces: [], focusedCwd: null, changed: false });
    assert.equal(fake.posts.length, 0);
    assert.equal(logs.length, 2);

    fake.answer('workspace.readContext', contextFor('ws-alpha', 'alpha'));
    fake.answer('workspace.list', { workspaces: [workspaceRow('ws-alpha', alpha)] });
    await sync.refreshFromHost();
    const postsBefore = fake.posts.length;
    fake.answer('workspace.readContext', new Error('host unavailable'));
    fake.answer('workspace.list', new Error('host unavailable'));
    const kept: HostWorkspaceSnapshot = await sync.refreshFromHost();
    assert.deepEqual([kept.focusedCwd, kept.changed, kept.workspaces.map((workspace) => workspace.id)], [alpha, false, ['ws-alpha']]);
    assert.equal(fake.posts.length, postsBefore);
    assert.ok(logs.every((line) => /keeping the previous/.test(line)));
    sync.dispose();
  });

  test('keeps the host-workspace.json an earlier run left when the host cannot answer at start', async () => {
    const root = await makeRoot('host-silent-at-start');
    const alpha = path.join(root, 'alpha');
    await fs.mkdir(alpha);
    const dataDir = path.join(root, 'data');
    await fs.mkdir(dataDir);
    const file = path.join(dataDir, HOST_WORKSPACE_FILE);
    // What a healthy run wrote earlier; nothing here may touch it while the host stays silent.
    const earlier: HostWorkspaceFile = {
      cwd: alpha,
      workspacePaths: [alpha],
      conversationId: '',
      hookEventName: 'OrcaWorkspaceSync',
      updatedAt: 1700000000000,
      byConversation: {},
      byWorkspace: {},
    };
    await fs.writeFile(file, JSON.stringify(earlier), { mode: 0o600 });
    const before = await fs.stat(file);
    const original = await fs.readFile(file, 'utf8');
    const fake = fakeOrca();
    fake.answer('workspace.readContext', new Error('host unavailable'));
    fake.answer('workspace.list', new Error('host unavailable'));
    const logs: string[] = [];
    const sync = createWorkspaceSync({ orca: fake.orca, dataDir, log: (message: string) => logs.push(message) });

    assert.deepEqual(await sync.refreshFromHost(), { workspaces: [], focusedCwd: null, changed: false });
    await sync.refreshFromHost();
    const after = await fs.stat(file);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    assert.equal([after.ino, after.mtimeMs, after.size].join(','), [before.ino, before.mtimeMs, before.size].join(','));
    assert.equal(logs.filter((line) => /keeping .*host-workspace\.json/.test(line)).length, 2);
    assert.equal(fake.posts.length, 0);

    // A method the host does not offer is the same silence.
    const absent = fakeOrca();
    absent.orca = { host: { has: () => false, call: async () => { throw new Error('must not be called'); } }, panels: { post: () => {} } } as unknown as WorkspaceSyncDeps['orca'];
    const syncAbsent = createWorkspaceSync({ orca: absent.orca, dataDir, log: () => {} });
    await syncAbsent.refreshFromHost();
    assert.equal(await fs.readFile(file, 'utf8'), original);
    syncAbsent.dispose();

    // Once the host has answered, the file follows it again.
    const beta = path.join(root, 'beta');
    await fs.mkdir(beta);
    fake.answer('workspace.readContext', contextFor('ws-beta', 'beta'));
    fake.answer('workspace.list', { workspaces: [workspaceRow('ws-beta', beta)] });
    assert.equal((await sync.refreshFromHost()).focusedCwd, beta);
    const rewritten = await readJson<HostWorkspaceFile>(file);
    assert.deepEqual([rewritten.cwd, rewritten.workspacePaths], [beta, [beta]]);
    assert.notEqual(rewritten.updatedAt, earlier.updatedAt);

    // A real "nothing is focused" from the host is an answer, and does clear the file.
    fake.answer('workspace.readContext', null);
    await sync.refreshFromHost();
    const cleared = await readJson<HostWorkspaceFile>(file);
    assert.deepEqual([cleared.cwd, cleared.workspacePaths], ['', [beta]]);
    sync.dispose();
  });

  test('treats only a missing or local host id as this machine', () => {
    assert.equal(isLocalHostId(null), true);
    assert.equal(isLocalHostId('local'), true);
    for (const hostId of ['ssh:box', 'runtime:docker', 'LOCAL', 'localhost', '', undefined, 0]) assert.equal(isLocalHostId(hostId), false, String(hostId));
  });
});

describe('status bar', () => {
  const base = { cwd: '/workspaces/deck', workspaceName: 'deck', backendId: 'markdown', degraded: false };

  test('shows counts in Chinese and English and never passes 64 characters, whatever the numbers', () => {
    const counts = (ready: number, bugs: number, diagnostics: number, checksPassed: number, checksTotal: number) => ({ ...base, ready, bugs, diagnostics, checksPassed, checksTotal });
    const shape = (items: ReturnType<typeof formatStatusBarItems>) => items.map(({ id, text, icon, tone }) => ({ id, text, icon, tone }));
    const lastPlain = 999_999_999_999;
    assert.deepEqual(shape(formatStatusBarItems(counts(lastPlain, lastPlain, lastPlain, lastPlain, lastPlain), 'zh')), [
      { id: 'deck-workroute', text: '可接 999999999999 · 故障 999999999999 · 诊断 999999999999', icon: 'layers', tone: 'danger' },
      { id: 'deck-env', text: '✓ Markdown', icon: 'check', tone: 'success' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems(counts(1e12, 5, 2e12, 1e12, 3), 'zh')), [
      { id: 'deck-workroute', text: '可接 ∞ · 故障 5 · 诊断 ∞', icon: 'layers', tone: 'danger' },
      { id: 'deck-env', text: '✓ Markdown', icon: 'check', tone: 'success' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems(counts(3, 0, 2, 4, 9), 'en')), [
      { id: 'deck-workroute', text: 'Ready 3 · Bug 0 · Triage 2', icon: 'layers', tone: 'warning' },
      { id: 'deck-env', text: 'Env 4/9', icon: 'warning', tone: 'warning' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems(counts(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE), 'en')), [
      { id: 'deck-workroute', text: 'Ready ∞ · Bug ∞ · Triage ∞', icon: 'layers', tone: 'danger' },
      { id: 'deck-env', text: '✓ Markdown', icon: 'check', tone: 'success' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems(counts(12, 0, 0, 0, 0), 'zh')), [
      { id: 'deck-workroute', text: '可接 12 · 故障 0 · 诊断 0', icon: 'layers', tone: 'neutral' },
      { id: 'deck-env', text: '环境 --', icon: 'check', tone: 'neutral' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems(counts(12, 0, 0, 0, 0), 'en')), [
      { id: 'deck-workroute', text: 'Ready 12 · Bug 0 · Triage 0', icon: 'layers', tone: 'neutral' },
      { id: 'deck-env', text: 'Env --', icon: 'check', tone: 'neutral' },
    ]);
    for (const locale of ['zh', 'en'] as const) {
      for (const item of formatStatusBarItems(counts(2 ** 53, 2 ** 53, 2 ** 53, 2 ** 53, 2 ** 53), locale)) {
        assert.ok(item.text.length <= 64, `${item.id} is ${item.text.length} characters`);
        assert.ok(item.tooltip.length <= 256, `${item.id} tooltip is ${item.tooltip.length} characters`);
      }
      for (const item of formatStatusBarItems(counts(lastPlain, lastPlain, lastPlain, lastPlain, lastPlain), locale)) {
        assert.ok(item.text.length <= 64, `${item.id} is ${item.text.length} characters`);
        assert.ok(item.tooltip.length <= 256, `${item.id} tooltip is ${item.tooltip.length} characters`);
      }
    }
  });

  test('treats anything that is not a positive count as zero, and an empty workspace as no data', () => {
    const shape = (items: ReturnType<typeof formatStatusBarItems>) => items.map(({ id, text, tone }) => ({ id, text, tone }));
    const odd: Record<string, unknown> = { ...base, ready: '7', bugs: -3, diagnostics: Number.NaN, checksPassed: 1.9, checksTotal: 'x' };
    assert.deepEqual(shape(formatStatusBarItems(odd as never, 'zh')), [
      { id: 'deck-workroute', text: '可接 0 · 故障 0 · 诊断 0', tone: 'neutral' },
      { id: 'deck-env', text: '环境 --', tone: 'neutral' },
    ]);
    assert.deepEqual(shape(formatStatusBarItems({ ...odd, backendId: null, checksPassed: 2.9, checksTotal: 2 } as never, 'en')), [
      { id: 'deck-workroute', text: 'Ready 0 · Bug 0 · Triage 0', tone: 'neutral' },
      { id: 'deck-env', text: 'Env 2/2', tone: 'success' },
    ]);
    for (const snapshot of [{ ...base, cwd: null }, { ...base, cwd: '' }, { ...base, cwd: '   ' }, {}, undefined]) {
      for (const locale of ['zh', 'en'] as const) {
        assert.deepEqual(shape(formatStatusBarItems(snapshot as never, locale)), [
          { id: 'deck-workroute', text: 'Deck: --', tone: 'neutral' },
          { id: 'deck-env', text: locale === 'en' ? 'Env --' : '环境 --', tone: 'neutral' },
        ]);
      }
    }
    // Diagnostics only warn once no bug is open, and a failed check only warns once every count is calm.
    assert.deepEqual(formatStatusBarItems({ ...base, ready: 1, bugs: 0, diagnostics: 4, checksPassed: 0, checksTotal: 5 }, 'zh').map((item) => item.tone), ['warning', 'warning']);
    assert.deepEqual(formatStatusBarItems({ ...base, ready: 1, bugs: 0, diagnostics: 0, checksPassed: 5, checksTotal: 5 }, 'zh').map((item) => item.tone), ['neutral', 'success']);
  });

  test('cuts a text to 64 characters on a character boundary and marks the cut', () => {
    assert.equal(truncateStatusBarText('short'), 'short');
    assert.equal(truncateStatusBarText('x'.repeat(64)), 'x'.repeat(64));
    assert.equal(truncateStatusBarText('x'.repeat(65)), `${'x'.repeat(63)}…`);
    assert.equal(truncateStatusBarText('x'.repeat(65)).length, 64);
    const chinese = truncateStatusBarText('可接'.repeat(60));
    assert.equal(chinese.length, 64);
    assert.ok(chinese.endsWith('…'));
    assert.ok(chinese.startsWith('可接可接'));
    // An emoji is two code units: the cut moves in front of the pair rather than through it.
    const emoji = truncateStatusBarText('🚀'.repeat(40));
    assert.equal(emoji, `${'🚀'.repeat(31)}…`);
    assert.equal(emoji.length, 63);
    assert.equal(truncateStatusBarText('abcdef', 3), 'ab…');
    assert.equal(truncateStatusBarText('中'.repeat(10), 4), '中中中…');
  });

  test('updates both items in order, and stays silent when the host cannot show them', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    let fail = false;
    const host = {
      has: (method: string) => method !== 'nothing',
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (fail) throw Object.assign(new Error('status bar gone'), { code: 'action_failed' });
        return { ok: true };
      },
    };
    const snapshot = { ...base, ready: 3, bugs: 1, diagnostics: 2, checksPassed: 4, checksTotal: 9 };
    assert.equal(await syncStatusBar({ host } as unknown as StatusBarHost, snapshot, 'en'), true);
    assert.deepEqual(
      calls.map((c) => {
        const p = c.params as { id: string; text: string; icon: string; tone: string; tooltip: string };
        assert.ok(p.tooltip.length > 0 && p.tooltip.length <= 256);
        return { method: c.method, id: p.id, text: p.text, icon: p.icon, tone: p.tone };
      }),
      [
        { method: 'statusBar.update', id: 'deck-workroute', text: 'Ready 3 · Bug 1 · Triage 2', icon: 'layers', tone: 'danger' },
        { method: 'statusBar.update', id: 'deck-env', text: 'Env 4/9', icon: 'warning', tone: 'warning' },
      ],
    );
    calls.length = 0;
    fail = true;
    assert.equal(await syncStatusBar({ host } as unknown as StatusBarHost, snapshot, 'en'), false);
    assert.equal(calls.length, 2);
    calls.length = 0;
    assert.equal(await syncStatusBar({ host: { has: () => false, call: async () => ({ ok: true }) } } as unknown as StatusBarHost, snapshot, 'en'), false);
    assert.deepEqual(calls, []);
  });
});

describe('workspace sync: through the worker', () => {
  test('workspace.changed rewrites host-workspace.json in place with exactly seven keys and announces the focus', async () => {
    const current = await mountSyncApp();
    const { worker, host, dataDir, wsA, wsB, other } = current;
    const file = path.join(dataDir, HOST_WORKSPACE_FILE);
    const first = await readJson<HostWorkspaceFile>(file);
    assert.equal(first.cwd, wsA);
    const firstInode = (await fs.stat(file)).ino;
    assert.deepEqual(postsOf(worker, 'deck.focus.changed'), [{ cwd: wsA, workspaces: [wsA, wsB, other], source: 'workspace' }]);

    const before = Date.now();
    await refocus(current, contextFor('ws-b', 'repo-b'));
    await waitUntil(async () => (await readJson<HostWorkspaceFile>(file).catch(() => first)).cwd === wsB, 'the focus move reaches host-workspace.json');
    const moved = await readJson<HostWorkspaceFile>(file);
    assert.deepEqual(Object.keys(moved).sort(), [...HOST_WORKSPACE_KEYS]);
    assert.deepEqual(moved, { cwd: wsB, workspacePaths: [wsB, wsA, other], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: moved.updatedAt, byConversation: {}, byWorkspace: {} });
    assert.ok(moved.updatedAt >= before && moved.updatedAt <= Date.now());
    assert.notEqual((await fs.stat(file)).ino, firstInode);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.equal((await fs.readFile(file, 'utf8')).endsWith('}\n'), true);
    // The new file replaced the old one whole: no temporary file is left beside it.
    assert.deepEqual((await fs.readdir(dataDir)).filter((name) => name.startsWith(HOST_WORKSPACE_FILE)), [HOST_WORKSPACE_FILE]);
    assert.deepEqual(postsOf(worker, 'deck.focus.changed').at(-1), { cwd: wsB, workspaces: [wsA, wsB, other], source: 'workspace' });

    // The rest of the worker works with the new focus.
    const bootstrap = (await call(worker, 'deck.bootstrap')) as DeckBootstrapData;
    assert.equal(bootstrap.focusedCwd, wsB);
    assert.deepEqual(bootstrap.workspaces.map((workspace) => workspace.id), ['ws-a', 'ws-b', 'ws-no-host']);
    const targets = (await call(worker, 'deck.deliver.targets')) as DeliverTargetsData;
    assert.deepEqual([targets.cwd, targets.workspaceId], [wsB, 'ws-b']);
    assert.deepEqual((host.callsOf('statusBar.update') as Array<{ id: string }>).slice(-2).map((entry) => entry.id), ['deck-workroute', 'deck-env']);

    // The same event again changes nothing: no rewrite, no announcement.
    const movedInode = (await fs.stat(file)).ino;
    const focusPosts = postsOf(worker, 'deck.focus.changed').length;
    await refocus(current, contextFor('ws-b', 'repo-b'));
    await pause(150);
    assert.equal((await fs.stat(file)).ino, movedInode);
    assert.equal(postsOf(worker, 'deck.focus.changed').length, focusPosts);
    assert.deepEqual(await readJson<HostWorkspaceFile>(file), moved);

    // Orca focusing nothing clears the focus and keeps the workspace list.
    await refocus(current, null);
    await waitUntil(async () => (await readJson<HostWorkspaceFile>(file)).cwd === '', 'an empty focus reaches host-workspace.json');
    const cleared = await readJson<HostWorkspaceFile>(file);
    assert.deepEqual({ ...cleared, updatedAt: 0 }, { cwd: '', workspacePaths: [wsA, wsB, other], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: 0, byConversation: {}, byWorkspace: {} });
    assert.ok(typeof cleared.updatedAt === 'number' && cleared.updatedAt >= moved.updatedAt);
    assert.deepEqual(postsOf(worker, 'deck.focus.changed').at(-1), { cwd: null, workspaces: [wsA, wsB, other], source: 'workspace' });
    assert.equal(((await call(worker, 'deck.bootstrap')) as DeckBootstrapData).focusedCwd, null);
    assert.equal(worker.refusals.length, 0);
  });

  test('workspace.created and workspace.removed bring the host list up to date', async () => {
    const current = await mountSyncApp();
    const { worker, host, dataDir, wsA, wsB, other } = current;
    const wsC = path.join(current.root, 'repo-c');
    await fs.mkdir(wsC);
    const file = path.join(dataDir, HOST_WORKSPACE_FILE);
    const rows = (): Record<string, unknown>[] => [
      { id: 'ws-a', kind: 'worktree', name: 'repo-a', projectId: 'p1', path: wsA, branch: 'main', hostId: 'local' },
      { id: 'ws-b', kind: 'worktree', name: 'repo-b', projectId: 'p1', path: wsB, branch: null, hostId: 'local' },
      { id: 'ws-no-host', kind: 'folder', name: 'other-folder', projectId: null, path: other, branch: null, hostId: null },
    ];

    host.respond('workspace.list', { workspaces: [...rows(), { id: 'ws-c', kind: 'worktree', name: 'repo-c', projectId: null, path: wsC, branch: 'main', hostId: 'local' }], truncated: false });
    await worker.emit('workspace.created', { workspaceId: 'ws-c', kind: 'worktree', path: wsC, branch: 'main' });
    await waitUntil(async () => (await readJson<HostWorkspaceFile>(file).catch(() => ({ workspacePaths: [] as string[] }))).workspacePaths.includes(wsC), 'the created workspace is recorded');
    assert.deepEqual((await readJson<HostWorkspaceFile>(file)).workspacePaths, [wsA, wsB, other, wsC]);
    assert.deepEqual(postsOf(worker, 'deck.focus.changed').at(-1), { cwd: wsA, workspaces: [wsA, wsB, other, wsC], source: 'workspace' });

    host.respond('workspace.list', { workspaces: rows(), truncated: false });
    await worker.emit('workspace.removed', { workspaceId: 'ws-c', kind: 'worktree', path: wsC });
    await waitUntil(async () => !(await readJson<HostWorkspaceFile>(file).catch(() => ({ workspacePaths: [wsC] }))).workspacePaths.includes(wsC), 'the removed workspace is dropped');
    assert.deepEqual((await readJson<HostWorkspaceFile>(file)).workspacePaths, [wsA, wsB, other]);
    assert.deepEqual(postsOf(worker, 'deck.focus.changed').at(-1), { cwd: wsA, workspaces: [wsA, wsB, other], source: 'workspace' });
    assert.equal(worker.refusals.length, 0);
  });

  test('workspaces on another machine, and ones whose folder is gone, never reach host-workspace.json', async () => {
    const current = await mountSyncApp();
    const { worker, dataDir, wsA, wsB, other, remote } = current;
    const file = path.join(dataDir, HOST_WORKSPACE_FILE);

    assert.deepEqual((await readJson<HostWorkspaceFile>(file)).workspacePaths, [wsA, wsB, other]);
    assert.equal(remote.includes(path.join(current.root, 'remote-repo')), true);
    const bootstrap = (await call(worker, 'deck.bootstrap')) as DeckBootstrapData;
    assert.deepEqual(bootstrap.workspaces.map((workspace) => workspace.id), ['ws-a', 'ws-b', 'ws-no-host']);
    const listed = await okData<{ resolvedCwd: string | null; workspaces: Array<{ cwd: string }> }>(worker, 'deck.workspace.list', { workspaceUris: [remote] });
    assert.equal(listed.resolvedCwd, wsA);
    assert.deepEqual(listed.workspaces.map((workspace) => workspace.cwd).sort(), [remote, wsA, wsB, other].sort());
    const outside = (await call(worker, 'deck.deliver.targets', { cwd: remote })) as DeliverTargetsData;
    assert.deepEqual([outside.workspaceId, outside.modes, outside.terminals], [null, [], []]);

    // Focusing the remote workspace leaves no local focus.
    await refocus(current, contextFor('ws-remote', 'remote-repo'));
    await waitUntil(async () => (await readJson<HostWorkspaceFile>(file)).cwd === '', 'a remote focus clears host-workspace.json');
    const cleared = await readJson<HostWorkspaceFile>(file);
    assert.deepEqual({ ...cleared, updatedAt: 0 }, { cwd: '', workspacePaths: [wsA, wsB, other], conversationId: '', hookEventName: 'OrcaWorkspaceSync', updatedAt: 0, byConversation: {}, byWorkspace: {} });
    assert.deepEqual(postsOf(worker, 'deck.focus.changed').at(-1), { cwd: null, workspaces: [wsA, wsB, other], source: 'workspace' });
    assert.equal(((await call(worker, 'deck.bootstrap')) as DeckBootstrapData).focusedCwd, null);
    assert.equal(worker.refusals.length, 0);
  });

  test('writes inside one 250 ms window are announced as one deck.changed', async () => {
    const current = await mountSyncApp();
    const { worker, wsA } = current;
    const key = await createBug(current, wsA, 'Burst');
    await settle(current);
    const before = changePosts(worker).length;
    const written = await Promise.all([
      call(worker, 'deck.tickets.patch', { cwd: wsA, key, patch: { title: 'Burst (renamed)' } }),
      call(worker, 'deck.skills.install', { skills: ['tdd'], targetId: 'workspace-agents', cwd: wsA }),
      call(worker, 'deck.workspace.labelColors.save', { cwd: wsA, changes: [{ name: 'bug', color: 'd73a4a' }] }),
      call(worker, 'deck.snapshot.read', { cwd: wsA }),
      call(worker, 'deck.checks.list', { cwd: wsA }),
    ]);
    assert.ok(written.every((result) => (result as { ok: boolean }).ok === true));

    await waitUntil(() => changePosts(worker).length > before, 'the burst is announced');
    await pause(450);
    const burst = changePosts(worker).slice(before);
    assert.equal(burst.length, 1);
    assert.equal(burst[0]?.cwd, wsA);
    assert.equal(typeof burst[0]?.at, 'number');
    assert.deepEqual([burst[0]?.rev, burst[0]?.changed], [0, ['snapshot', 'labelColors', 'skills']]);

    // A write after the window closed gets an announcement of its own.
    await call(worker, 'deck.tickets.patch', { cwd: wsA, key, patch: { title: 'Burst (renamed twice)' } });
    await waitUntil(() => changePosts(worker).length > before + 1, 'the later write is announced');
    await pause(450);
    const later = changePosts(worker).slice(before);
    assert.equal(later.length, 2);
    assert.deepEqual([later[1]?.cwd, later[1]?.changed], [wsA, ['snapshot']]);
    assert.equal(worker.refusals.length, 0);
  });

  test('the refresh command repaints the status bar and posts a deck.notice that opens the board', async () => {
    const current = await mountSyncApp();
    const { worker, host, wsA } = current;
    await createBug(current, wsA, 'Counted bug');
    await settle(current);
    assert.deepEqual(lastStatusBar(host)['deck-workroute'], '可接 0 · 故障 1 · 诊断 1');
    const envBefore = lastStatusBar(host)['deck-env'] ?? '';
    const beforeChecks = /^(环境 (\d+)\/(\d+)|✓ Markdown)$/.exec(envBefore);
    assert.ok(beforeChecks, envBefore || 'deck-env was never painted');

    const updatesBefore = host.callsOf('statusBar.update').length;
    const answer = await worker.command('mattpocock-deck.refreshStatus');
    assert.equal(answer, 'Deck repo-a：可接 0 · 故障 1 · 诊断 1');
    assert.equal(host.callsOf('statusBar.update').length > updatesBefore, true);
    assert.deepEqual(postsOf(worker, 'deck.notice'), [{ level: 'info', message: 'Deck repo-a：可接 0 · 故障 1 · 诊断 1', action: { kind: 'switchTab', tab: 'board' } }]);
    const tones = (host.callsOf('statusBar.update') as Array<{ id: string; tone: string }>).slice(-2);
    const expectedEnvTone = envBefore === '✓ Markdown' || (beforeChecks && beforeChecks[2] !== undefined && Number(beforeChecks[2]) >= Number(beforeChecks[3])) ? 'success' : 'warning';
    assert.deepEqual(tones.map((entry) => [entry.id, entry.tone]), [['deck-workroute', 'danger'], ['deck-env', expectedEnvTone]]);

    const checksAnswer = await worker.command('mattpocock-deck.runChecks');
    const match = /^环境检查 (\d+)\/(\d+) 通过$/.exec(String(checksAnswer));
    assert.ok(match, String(checksAnswer));
    const passed = Number(match[1]);
    const total = Number(match[2]);
    assert.ok(total > 0 && passed <= total);
    const expectedEnvZh = passed >= total ? '✓ Markdown' : `环境 ${passed}/${total}`;
    const expectedEnvEn = passed >= total ? '✓ Markdown' : `Env ${passed}/${total}`;
    assert.deepEqual(lastStatusBar(host), { 'deck-workroute': '可接 0 · 故障 1 · 诊断 1', 'deck-env': expectedEnvZh });
    assert.deepEqual(postsOf(worker, 'deck.notice').at(-1), { level: passed >= total ? 'info' : 'warning', message: `环境检查 ${passed}/${total} 通过`, action: { kind: 'switchTab', tab: 'checks' } });
    assert.equal(postsOf(worker, 'deck.notice').length, 2);
    for (const text of Object.values(lastStatusBar(host))) assert.ok(text.length > 0 && text.length <= 64, text);

    // Switching the language repaints both items in English.
    await okData(worker, 'deck.prefs.set', { key: LOCALE_PREF_KEY, value: 'en' });
    await waitUntil(() => lastStatusBar(host)['deck-workroute'] === 'Ready 0 · Bug 1 · Triage 1', 'the status bar follows the language');
    assert.deepEqual(lastStatusBar(host), { 'deck-workroute': 'Ready 0 · Bug 1 · Triage 1', 'deck-env': expectedEnvEn });
    for (const text of Object.values(lastStatusBar(host))) assert.ok(text.length <= 64, text);
    assert.equal(worker.refusals.length, 0);
  });

  test('with no local workspace focused the status bar shows no data and both commands explain why', async () => {
    const current = await mountSyncApp({ focused: null });
    const { worker, host } = current;
    assert.deepEqual(lastStatusBar(host), { 'deck-workroute': 'Deck: --', 'deck-env': '环境 --' });
    const postsBefore = worker.posts.length;

    assert.equal(await worker.command('mattpocock-deck.refreshStatus'), NO_FOCUS_ZH);
    assert.equal(await worker.command('mattpocock-deck.runChecks'), NO_FOCUS_ZH);
    assert.deepEqual(postsOf(worker, 'deck.notice'), [
      { level: 'warning', message: NO_FOCUS_ZH },
      { level: 'warning', message: NO_FOCUS_ZH },
    ]);
    await pause(150);
    // Spec §7.1: refreshStatus with no focused workspace sets a 15 s danger hint on deck-env.
    assert.equal(lastStatusBar(host)['deck-env'], '命令失败 · 无聚焦工作区');
    assert.equal(worker.posts.length, postsBefore + 2);
    assert.deepEqual((await fs.readdir(current.dataDir)).includes(HOST_WORKSPACE_FILE), true);

    await okData(worker, 'deck.prefs.set', { key: LOCALE_PREF_KEY, value: 'en' });
    assert.equal(await worker.command('mattpocock-deck.refreshStatus'), NO_FOCUS_EN);
    assert.deepEqual(lastStatusBar(host), { 'deck-workroute': 'Deck: --', 'deck-env': 'Command failed · No workspace' });
    assert.equal(worker.refusals.length, 0);
  });
});

describe('workspace sync: MCP proxy and IPC port', () => {
  test('the proxy follows host-workspace.json, the port checks its token and Host header, and an IPC write is announced', async () => {
    const current = await mountSyncApp();
    const { worker, host, dataDir, wsA, wsB } = current;
    await createBug(current, wsA, 'Ticket in A');
    await createBug(current, wsB, 'Ticket in B');
    await settle(current);

    // 1. The focus moves; the file the thin proxy reads follows.
    await refocus(current, contextFor('ws-b', 'repo-b'));
    await waitUntil(async () => (await readJson<HostWorkspaceFile>(path.join(dataDir, HOST_WORKSPACE_FILE)).catch(() => ({ cwd: '' }))).cwd === wsB, 'host-workspace.json names workspace B');
    await settle(current);

    // 2. The real MCP proxy, started the way the manifest starts it.
    const mcp = await startMcp(dataDir);
    try {
      const init = await mcp.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mpd-sync', version: '0' } });
      assert.equal(init.error, undefined);
      assert.equal(init.result?.serverInfo?.name, 'orca-mattpocock-deck');
      mcp.notify('notifications/initialized', {});
      const tools = await mcp.send('tools/list');
      assert.equal((tools.result?.tools ?? []).length, 11);

      // No cwd is given anywhere: the proxy resolves it from host-workspace.json.
      const listed = await mcp.send('tools/call', { name: 'deck_issue_list', arguments: {} });
      assert.notEqual(listed.result?.isError, true);
      assert.equal(listed.result?.structuredContent?.ok, true);
      assert.ok(mcpText(listed).includes('Ticket in B'));
      assert.equal(mcpText(listed).includes('Ticket in A'), false);
      // v0.2 §6.7: the status-bar tool is gone; deck_context is the read that proves the same resolution.
      const context = await mcp.send('tools/call', { name: 'deck_context', arguments: {} });
      assert.equal(context.result?.structuredContent?.ok, true);
      assert.equal((context.result?.structuredContent?.workspace as { root: string } | undefined)?.root, wsB);

      const changesBefore = changePosts(worker).length;
      const created = await mcp.send('tools/call', { name: 'deck_issue_create', arguments: { title: 'MCP created in B', kind: 'bug' } });
      assert.equal(created.result?.structuredContent?.status, 'ok');
      assert.ok((await fs.readdir(path.join(wsB, '.scratch'))).includes('mcp-created-in-b'));
      assert.deepEqual((await fs.readdir(path.join(wsA, '.scratch'))).filter((name) => name.includes('mcp-created')), []);
      await waitUntil(() => changePosts(worker).length > changesBefore, 'the MCP write is announced');
      await waitUntil(() => lastStatusBar(host)['deck-workroute'] === '可接 0 · 故障 2 · 诊断 2', 'the status bar counts the MCP write');
      assert.deepEqual(changePosts(worker).at(-1)?.changed, ['snapshot']);
    } finally {
      await mcp.close();
    }
    await settle(current);

    // 3. The IPC port the proxy talks to.
    const discovery = await ipcPort(dataDir);
    assert.match(discovery.token, /^[0-9a-f]{64}$/);
    const auth = { Authorization: `Bearer ${discovery.token}` };
    const refused = (message: string) => ({ status: 401, body: { ok: false, error: { code: 'auth_required', message } } });
    const listBody = { tool: 'deck_issue_list', cwd: wsB };
    assert.deepEqual(await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, {}), refused('缺少或无效的内部 IPC 访问令牌'));
    assert.deepEqual(
      await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, { Authorization: `Bearer ${'0'.repeat(64)}` }),
      refused('缺少或无效的内部 IPC 访问令牌'),
    );
    assert.deepEqual(await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, { Authorization: discovery.token }), refused('缺少或无效的内部 IPC 访问令牌'));
    assert.deepEqual(
      await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, { ...auth, Host: 'evil.example.com' }),
      { status: 403, body: { ok: false, error: { code: 'auth_required', message: '禁止来自非本机回环 Host 头的访问' } } },
    );
    assert.deepEqual(
      await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, { ...auth, Host: 'evil.example.com:4242' }),
      { status: 403, body: { ok: false, error: { code: 'auth_required', message: '禁止来自非本机回环 Host 头的访问' } } },
    );
    const health = await ipcRequest(discovery.port, '/ipc/v1/health', 'GET', undefined, { ...auth, Host: 'localhost' });
    assert.equal(health.status, 200);
    assert.equal(((health.body.data as { runtime: { sqliteAvailable?: boolean } }).runtime).sqliteAvailable, true);
    assert.equal(typeof (health.body.data as { instanceId?: string }).instanceId, 'string');
    const listed = await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', listBody, auth);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    assert.equal((listed.body.data as { structuredContent: { ok: boolean; workspace: { root: string } } }).structuredContent.ok, true);

    // The port itself does not guess a workspace: that is the proxy's job, which reads host-workspace.json.
    const blind = await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', { tool: 'deck_issue_create', args: { title: 'IPC without a workspace', kind: 'bug' } }, auth);
    assert.equal((blind.body.data as { structuredContent: { status: string } }).structuredContent.status, 'unsupported');
    assert.equal((await fs.readdir(path.join(wsB, '.scratch'))).some((name) => name.includes('ipc-without')), false);

    // 4. A write through the port is broadcast and counted, like a write through the panel.
    const changesBefore = changePosts(worker).length;
    const ipcCreated = await ipcRequest(discovery.port, '/ipc/v1/deck.exec', 'POST', { tool: 'deck_issue_create', args: { title: 'IPC created in B', kind: 'bug' }, cwd: wsB }, auth);
    assert.equal(ipcCreated.status, 200);
    assert.equal((ipcCreated.body.data as { structuredContent: { status: string; workspace: { root: string } } }).structuredContent.status, 'ok');
    assert.equal((ipcCreated.body.data as { structuredContent: { workspace: { root: string } } }).structuredContent.workspace.root, wsB);
    await waitUntil(() => changePosts(worker).length > changesBefore, 'the IPC write is announced');
    await waitUntil(() => lastStatusBar(host)['deck-workroute'] === '可接 0 · 故障 3 · 诊断 3', 'the status bar counts the IPC write');
    const announced = changePosts(worker).slice(changesBefore);
    assert.equal(announced.length, 1);
    assert.deepEqual([announced[0]?.cwd, announced[0]?.changed], [wsB, ['snapshot']]);
    assert.ok((await fs.readdir(path.join(wsB, '.scratch'))).includes('ipc-created-in-b'));
    assert.equal((await fs.readdir(path.join(wsA, '.scratch'))).some((name) => name.includes('ipc-created')), false);
    assert.equal(worker.refusals.length, 0);
  });
});
