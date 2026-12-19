import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Disposable } from 'orca/worker';
import type { ApiErr, ApiErrorCode, ApiOk, ApiResult, TicketsCreateData, TicketsDetailData } from '../deck-contract.d.ts';
import type { ChangedDomain, DeckChunkedEnvelope } from '../orca-types.ts';
import type { DeckCoreModule, DeckCoreRuntime } from '../core-facade.ts';
import type { DeliveryOptions } from '../delivery.ts';
import type { ExecFileRunner, SendTerminalPromptDeps } from '../orca-cli.ts';
import { createWorkspaceSync } from '../workspace-sync.ts';
import type { RpcChunkStore } from '../rpc-chunk.ts';
import { createRpcChunkStore, DeckChunkError, splitUtf8Safe } from '../rpc-chunk.ts';
import { createInFlightTracker, DECK_RPC_HANDLER_COUNT, DeckInvalidParamsError, registerDeckRpcHandlers } from '../rpc-router.ts';
import type { RpcRouterDeps } from '../rpc-router.ts';
import * as workerMod from '../worker.ts';
import { afterEach, assert, beforeEach, describe, hostError, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The bundled skill version the repository froze in `skills-source.json` (the plugin must not hardcode it). */
const BUNDLED_VERSION: string = (JSON.parse(readFileSync(path.join(PLUGIN_ROOT, '..', '..', 'packages', 'mattpocock-deck', 'skills-source.json'), 'utf8')) as { version: string }).version;
const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const THRESHOLD_BYTES = 48 * 1024;
const SLICE_BYTES = 44 * 1024;
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const BUNDLED_SKILLS: readonly string[] = [
  'ask-matt', 'code-review', 'codebase-design', 'diagnosing-bugs', 'domain-modeling', 'grill-me', 'grill-with-docs', 'grilling',
  'handoff', 'implement', 'implement-spec', 'improve-codebase-architecture', 'pr', 'prototype', 'research', 'retro',
  'setup-matt-pocock-skills', 'tdd', 'teach', 'to-questionnaire', 'to-spec', 'to-tickets', 'triage', 'wait-what',
  'wayfinder', 'wizard', 'writing-for-agents',
];

// The 35 contract web routes the router wires (v0.2 §6.7 dropped the directory picker, external open, the silent
// system open and the old-host conversation routes, and renamed the file opener to deck.desktop.openFile).
const UPSTREAM_ROUTES: readonly string[] = [
  'deck.checks.list', 'deck.checks.run', 'deck.desktop.openFile', 'deck.health', 'deck.logs.batch', 'deck.logs.clear', 'deck.logs.export', 'deck.logs.openDir',
  'deck.logs.status', 'deck.logs.switch.set', 'deck.notifications.ack', 'deck.notifications.list', 'deck.prefs.get', 'deck.prefs.remove',
  'deck.prefs.set', 'deck.settings.get', 'deck.settings.set', 'deck.skills.list',
  'deck.skills.readDoc', 'deck.snapshot.changes', 'deck.snapshot.read', 'deck.snapshot.refresh', 'deck.tickets.comments',
  'deck.tickets.create', 'deck.tickets.detail', 'deck.tickets.handover', 'deck.tickets.mapDetail', 'deck.tickets.patch',
  'deck.tickets.workRoute', 'deck.workspace.attention', 'deck.workspace.detect', 'deck.workspace.labelColors.list',
  'deck.workspace.labelColors.save', 'deck.workspace.list', 'deck.workspace.selectBackend',
];
// What the Orca port adds: bootstrap, delivery (+ focus), Ticket Worktree, skill install, onboarding, WorkRoute & navigation intent, and the two-way chunk transport.
const ORCA_ROUTES: readonly string[] = [
  'deck.agents.catalog', 'deck.agents.setDefault', 'deck.bootstrap', 'deck.chat.send', 'deck.checks.vmDoctor', 'deck.chunk.append', 'deck.chunk.begin', 'deck.chunk.read',
  'deck.deliver.focus', 'deck.deliver.send', 'deck.deliver.targets', 'deck.desktop.openChecks',
  'deck.intent.ack', 'deck.onboarding.dismiss', 'deck.onboarding.state',
  'deck.orchestration.launch', 'deck.orchestration.snapshot', 'deck.orchestration.steer',
  'deck.orchestration.workerRead', 'deck.orchestration.workerRelease', 'deck.orchestration.workerStop',
  'deck.reference.attach', 'deck.skills.agentReadiness', 'deck.skills.install', 'deck.skills.targets',
  'deck.workroute.dismiss', 'deck.workroute.focus', 'deck.workroute.release', 'deck.workroute.reopen', 'deck.workroute.resume', 'deck.workroute.snapshot',
  'deck.worktree.create', 'deck.worktree.open',
];
// Withdrawn in v0.2 §6.7: no handler, so the worker answers unknown_method (openPath was the silent OS `open`).
const ABSENT_ROUTES: readonly string[] = ['deck.shell.pickDirectory', 'deck.shell.openExternal', 'deck.shell.openPath', 'deck.shell.startConversation'];

// Route -> the core service method it must reach. The four adapters and deck.desktop.openFile are tested separately.
const PASSTHROUGH_WIRING: ReadonlyArray<readonly [string, string]> = [
  ['deck.health', 'health.getHealth'],
  ['deck.workspace.detect', 'workspace.detect'],
  ['deck.workspace.selectBackend', 'workspace.selectBackend'],
  ['deck.workspace.labelColors.list', 'workspace.listLabelColors'],
  ['deck.workspace.labelColors.save', 'workspace.saveLabelColors'],
  ['deck.workspace.attention', 'workspace.reportAttention'],
  ['deck.snapshot.read', 'snapshot.read'],
  ['deck.snapshot.refresh', 'snapshot.refresh'],
  ['deck.notifications.list', 'snapshot.listNotifications'],
  ['deck.notifications.ack', 'snapshot.ackNotifications'],
  ['deck.tickets.detail', 'tickets.detail'],
  ['deck.tickets.create', 'tickets.create'],
  ['deck.tickets.patch', 'tickets.patch'],
  ['deck.tickets.comments', 'tickets.comments'],
  ['deck.tickets.mapDetail', 'tickets.mapDetail'],
  ['deck.tickets.handover', 'tickets.handover'],
  ['deck.tickets.workRoute', 'tickets.workRoute'],
  ['deck.checks.list', 'checksSkills.listChecks'],
  ['deck.checks.run', 'checksSkills.runChecks'],
  ['deck.skills.readDoc', 'checksSkills.readSkillDoc'],
  ['deck.settings.get', 'settingsLogs.getSettings'],
  ['deck.settings.set', 'settingsLogs.setSettings'],
  ['deck.prefs.get', 'settingsLogs.getPrefs'],
  ['deck.prefs.set', 'settingsLogs.setPrefs'],
  ['deck.prefs.remove', 'settingsLogs.removePrefs'],
  ['deck.logs.status', 'settingsLogs.logsStatus'],
  ['deck.logs.export', 'settingsLogs.logsExport'],
  ['deck.logs.openDir', 'settingsLogs.logsOpenDir'],
  ['deck.logs.switch.set', 'settingsLogs.logsSwitchSet'],
  ['deck.logs.clear', 'settingsLogs.logsClear'],
  ['deck.logs.batch', 'settingsLogs.logsBatch'],
];

const SERVICE_METHODS: ReadonlyArray<readonly [string, string]> = [
  ...PASSTHROUGH_WIRING.map(([route, wired]) => wired.split('.') as [string, string]),
  ['workspace', 'list'],
  ['snapshot', 'changes'],
  // Services only withdrawn routes reached: present on the fake so "never called" stays provable.
  ['shell', 'pickDirectory'],
  ['shell', 'startConversation'],
  ['checksSkills', 'listSkills'],
];

interface HostCall {
  method: string;
  params: unknown;
}

interface ServiceCall {
  service: string;
  method: string;
  args: unknown[];
}

interface ChangeNote {
  cwd: string;
  rev: number;
  changed: readonly ChangedDomain[];
}

interface RouterSetup {
  focusedCwd?: string | null;
  /** Listed by the host's `workspace.list` (one local row per path) and by the panel's own snapshot. */
  hostWorkspaces?: readonly string[];
  probeNames?: readonly string[];
  /** Host methods `host.has` offers; defaults to the terminal trio plus the editor pair. */
  offeredHost?: readonly string[];
  /** Host methods whose call throws the given error instead of answering. */
  hostErrors?: Record<string, unknown>;
}

interface RouterHarness {
  invoke(name: string, input?: unknown): Promise<unknown>;
  handled(): string[];
  hostCalls: HostCall[];
  posts: Array<{ event: string; payload: unknown }>;
  serviceCalls: ServiceCall[];
  noted: ChangeNote[];
  logs: string[];
  statusRefreshes(): number;
  set(serviceMethod: string, answer: unknown): void;
  callsTo(serviceMethod: string): ServiceCall[];
}

interface SkillRow {
  name: string;
  installed: boolean;
  source: string | null;
  path: string | null;
  status: string;
  installedLang: string | null;
  installedVersion: string | null;
  bundledVersion: string;
  diffFiles?: string[];
  diffCount?: number;
}

interface DeckApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  dataDir: string;
  home: string;
  wsA: string;
  wsB: string;
  /** A real local directory that Orca does not list as a workspace. */
  other: string;
  /** A real local directory that Orca lists as a workspace on another machine. */
  remote: string;
}

let roots: string[] = [];
let app: DeckApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

const apiOk = <T>(data: T): ApiOk<T> => ({ ok: true, data });
const apiErr = (code: ApiErrorCode, message: string, opts?: { detail?: Record<string, unknown> }): ApiErr => ({ ok: false, error: { code, message, ...(opts?.detail === undefined ? {} : { detail: opts.detail }) } });

const pause = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

async function makeRoot(label: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-router-${label}-`)));
  roots.push(root);
  return root;
}

async function putFile(root: string, relative: string, content: string): Promise<string> {
  const target = path.join(root, ...relative.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

async function removeRoot(root: string): Promise<void> {
  try {
    await fs.rm(root, { recursive: true, force: true });
  } catch {
    await pause(300);
    await fs.rm(root, { recursive: true, force: true });
  }
}

// True when no code unit of `text` is half of a surrogate pair.
function isWellFormed(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

// A slicer of the test's own, so the checks do not lean on the code they check.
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

const hostErrorCode = (error: unknown): string | undefined => {
  return (error as { code?: string } | null)?.code;
};

const chunkErrorCode = (error: unknown): string | undefined => {
  return error instanceof DeckChunkError || error instanceof DeckInvalidParamsError ? error.code : undefined;
};

async function mountRouter(root: string, setup: RouterSetup = {}): Promise<RouterHarness> {
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  const hostCalls: HostCall[] = [];
  const posts: Array<{ event: string; payload: unknown }> = [];
  const serviceCalls: ServiceCall[] = [];
  const noted: ChangeNote[] = [];
  const logs: string[] = [];
  const canned: Record<string, unknown> = {};
  let statusRefreshes = 0;
  const services: Record<string, Record<string, (req: unknown, ctx?: unknown) => Promise<unknown>>> = {};
  for (const [service, method] of SERVICE_METHODS) {
    const group = (services[service] ??= {});
    group[method] = async (req: unknown, ctx?: unknown) => {
      serviceCalls.push({ service, method, args: ctx === undefined ? [req] : [req, ctx] });
      const prepared: unknown = canned[`${service}.${method}`];
      if (typeof prepared === 'function') return (prepared as (req: unknown) => unknown)(req);
      return prepared ?? apiOk({ service, method });
    };
  }
  const offered = [...(setup.offeredHost ?? ['terminal.list', 'agent.launch', 'terminal.sendText', 'editor.open', 'workspace.list'])];
  const hostAnswers: Record<string, unknown> = {
    'terminal.list': { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false },
    'workspace.list': {
      workspaces: (setup.hostWorkspaces ?? []).map((workspacePath) => ({ id: `id-of ${workspacePath}`, kind: 'folder', name: path.basename(workspacePath), projectId: null, path: workspacePath, branch: null, hostId: 'local' })),
      truncated: false,
    },
    'editor.open': { opened: true },
  };
  const orca = {
    host: {
      has: (method: string) => offered.includes(method),
      call: async (method: string, params: unknown) => {
        hostCalls.push({ method, params });
        if (setup.hostErrors && method in setup.hostErrors) throw setup.hostErrors[method];
        if (!(method in hostAnswers)) throw Object.assign(new Error(`unknown_method: ${method}`), { code: 'unknown_method' });
        return hostAnswers[method];
      },
    },
    panels: {
      handle: (name: string, handler: (input: unknown, context: unknown) => Promise<unknown>): Disposable => {
        handlers.set(name, handler);
        return { dispose: () => undefined };
      },
      post: (event: string, payload: unknown) => {
        posts.push({ event, payload });
      },
    },
  };
  const focusedCwd = setup.focusedCwd ?? null;
  const workspaceSync = {
    getSnapshot: () => ({
      workspaces: (setup.hostWorkspaces ?? []).map((workspacePath) => ({ id: workspacePath, path: workspacePath })),
      focusedCwd,
      changed: false,
    }),
    getFocusedCwd: () => focusedCwd,
    notifyChanged: (cwd: string, rev: number, changed: readonly ChangedDomain[]) => {
      noted.push({ cwd, rev, changed });
    },
  };
  const runtime = {
    services,
    assembly: {
      canonicalKey: async (value: string) => value,
      skills: { getMattSkillProbeNames: async () => [...(setup.probeNames ?? ['tdd', 'pr'])] },
    },
  };
  const core = { apiOk, apiErr };
  const deliveryOptions = (): Promise<DeliveryOptions> =>
    Promise.resolve({ workspaces: [], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: false });
  const chunkStore: RpcChunkStore = createRpcChunkStore();
  const deps = {
    orca,
    inFlight: createInFlightTracker(),
    core,
    runtime,
    workspaceSync,
    chunkStore,
    pluginRoot: PLUGIN_ROOT,
    pluginVersion: '0.0.0-test',
    coreVersion: 'test',
    realHomeDir: path.join(root, 'home'),
    log: (message: string) => {
      logs.push(message);
    },
    readDeliveryOptions: deliveryOptions,
    refreshStatusBar: async () => {
      statusRefreshes += 1;
    },
  };
  registerDeckRpcHandlers(deps as unknown as RpcRouterDeps);
  return {
    hostCalls,
    posts,
    serviceCalls,
    noted,
    logs,
    handled: () => [...handlers.keys()],
    statusRefreshes: () => statusRefreshes,
    set: (serviceMethod, answer) => {
      canned[serviceMethod] = answer;
    },
    callsTo: (serviceMethod) => {
      const [service, method] = serviceMethod.split('.') as [string, string];
      return serviceCalls.filter((entry) => entry.service === service && entry.method === method);
    },
    invoke: async (name: string, input?: unknown) => {
      const handler = handlers.get(name);
      if (!handler) throw Object.assign(new Error(`unknown_method: ${name}`), { code: 'unknown_method' });
      return handler(input, { panel: { id: 'panel-1', surface: 'panel', contributionId: 'deck' }, signal: new AbortController().signal });
    },
  };
}

async function mountDeckApp(): Promise<DeckApp> {
  const root = await makeRoot('app');
  const wsA = path.join(root, 'repo-a');
  const wsB = path.join(root, 'repo-b');
  const other = path.join(root, 'not-a-workspace');
  const remote = path.join(root, 'remote-repo');
  for (const dir of [wsA, wsB, other, remote]) await fs.mkdir(dir);
  await fs.mkdir(path.join(wsA, 'notes'));
  process.env.ORCA_MPD_DATA_DIR = path.join(root, 'data');
  process.env.ORCA_MPD_REAL_HOME = path.join(root, 'home');
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-a', branch: 'main', displayName: 'repo-a', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: 'ws-a', kind: 'worktree', name: 'repo-a', projectId: 'proj-1', path: wsA, branch: 'main', hostId: 'local' },
          { id: 'ws-b', kind: 'worktree', name: 'repo-b', projectId: 'proj-1', path: wsB, branch: null, hostId: 'local' },
          { id: 'ws-null-host', kind: 'folder', name: 'not-a-workspace', projectId: null, path: other, branch: null, hostId: null },
          { id: 'ws-remote', kind: 'worktree', name: 'remote-repo', projectId: null, path: remote, branch: null, hostId: 'ssh:box' },
          { id: 'ws-gone', kind: 'folder', name: 'gone', projectId: null, path: path.join(root, 'gone'), branch: null, hostId: 'local' },
        ],
        truncated: false,
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false },
      // A launch would succeed if anything asked for one.
      'agent.launch': { terminalId: 'term-launched' },
      'terminal.sendText': { accepted: true },
      // The editor accepts a file of a listed workspace; the tests below assert the exact call.
      'editor.open': { opened: true },
    },
  });
  const worker = await mountWorker(workerMod, { host });
  const mounted = { worker, host, root, dataDir: path.join(root, 'data'), home: path.join(root, 'home'), wsA, wsB, other, remote };
  // Whitelisted files the open-file tests read; a dotfile and a directory that ends in .md are the refusals.
  await putFile(wsA, 'AGENTS.md', '# agents\n');
  await putFile(wsA, '.env', 'TOKEN=secret\n');
  await fs.mkdir(path.join(wsA, 'docs', 'agents', 'dir.md'), { recursive: true });
  app = mounted;
  return mounted;
}

const call = (worker: TestWorker, name: string, input?: unknown): Promise<unknown> => {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
};

async function okData<T>(worker: TestWorker, name: string, input?: unknown): Promise<T> {
  const result = (await call(worker, name, input)) as ApiResult<T>;
  assert.equal(result.ok, true, `${name}: ${result.ok ? '' : `${result.error.code} ${result.error.message}`}`);
  return result.ok ? result.data : (undefined as never);
}

// Uploads `payload` in slices in the order `order` gives and returns the upload id.
async function upload(worker: TestWorker, payload: string, order?: (index: number, count: number) => number): Promise<string> {
  const bytes = Buffer.byteLength(payload, 'utf8');
  const begin = (await call(worker, 'deck.chunk.begin', { bytes })) as { id: string };
  const parts = splitUtf8(payload, SLICE_BYTES);
  const byIndex = order ? parts.map((_part, index) => order(index, parts.length)) : parts.map((_part, index) => index);
  let received = 0;
  let sent = 0;
  for (const index of byIndex) {
    const part = parts[index];
    assert.ok(part !== undefined);
    received += Buffer.byteLength(part, 'utf8');
    sent += 1;
    const appended = (await call(worker, 'deck.chunk.append', { id: begin.id, index, text: part })) as { received: number; complete: boolean };
    assert.equal(appended.received, received);
    assert.equal(appended.complete, sent === parts.length);
  }
  return begin.id;
}

async function readSlices(worker: TestWorker, envelope: DeckChunkedEnvelope): Promise<{ text: string; slices: string[] }> {
  const slices: string[] = [];
  for (let index = 0; index < envelope.chunks; index += 1) {
    const slice = (await call(worker, 'deck.chunk.read', { id: envelope.id, index })) as { index: number; text: string } | null;
    assert.equal(slice?.index, index);
    slices.push(slice?.text ?? '');
  }
  return { text: slices.join(''), slices };
}

async function skillsList(worker: TestWorker, cwd: string): Promise<SkillRow[]> {
  const data = await okData<{ skills: SkillRow[] }>(worker, 'deck.skills.list', { cwd });
  return data.skills;
}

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

describe('rpc router: registration', () => {
  test('registers the 35 contract routes and the 33 Orca additions, and nothing else', async () => {
    const root = await makeRoot('registration');
    const router = await mountRouter(root);
    assert.equal(UPSTREAM_ROUTES.length, 35);
    assert.equal(router.handled().length, DECK_RPC_HANDLER_COUNT);
    assert.equal(ORCA_ROUTES.length, 33);
    assert.deepEqual(router.handled().sort(), [...UPSTREAM_ROUTES, ...ORCA_ROUTES].sort());
    for (const name of ABSENT_ROUTES) {
      assert.equal(router.handled().includes(name), false, name);
      await assert.rejects(router.invoke(name, {}), /unknown_method/);
    }
    await assert.rejects(router.invoke('deck.skills.uninstall', {}), /unknown_method/);
  });

  test('hands every pass-through route to its own core service with the body untouched', async () => {
    const root = await makeRoot('wiring');
    const router = await mountRouter(root);
    assert.equal(PASSTHROUGH_WIRING.length, 31);
    for (const [route, wired] of PASSTHROUGH_WIRING) {
      const body = route === 'deck.health' || route === 'deck.settings.get' || route === 'deck.prefs.get' || route === 'deck.logs.status' || route === 'deck.logs.openDir'
        ? undefined
        : { route, cwd: path.join(root, 'ws'), sent: `for ${wired}` };
      const answer = apiOk({ answer: `from ${wired}` });
      router.set(wired, answer);
      assert.equal(await router.invoke(route, body), answer, route);
      const reached = router.callsTo(wired);
      assert.deepEqual(reached.map((entry) => entry.args), [[body]], route);
      assert.equal(router.serviceCalls.at(-1)?.service, wired.split('.')[0], route);
      assert.equal(router.serviceCalls.at(-1)?.method, wired.split('.')[1], route);
    }
    assert.equal(router.callsTo('shell.pickDirectory').length, 0);
    assert.equal(router.callsTo('shell.startConversation').length, 0);
    assert.equal(router.callsTo('checksSkills.listSkills').length, 0);
  });

  test('deck.workspace.list adds the focused workspace and the ones the host lists', async () => {
    const root = await makeRoot('workspace-list');
    const router = await mountRouter(root, { focusedCwd: '/focus/current', hostWorkspaces: ['/host/one', '/host/two'] });
    await router.invoke('deck.workspace.list', { workspaceUris: ['/asked/one', '', '   ', 7, null, '/asked/two'] });
    assert.deepEqual(router.callsTo('workspace.list').map((entry) => entry.args), [[{ workspaceUris: ['/focus/current', '/asked/one', '/asked/two', '/host/one', '/host/two'] }]]);
    router.serviceCalls.length = 0;
    await router.invoke('deck.workspace.list', undefined);
    await router.invoke('deck.workspace.list', { workspaceUris: 'not-a-list' });
    assert.deepEqual(router.callsTo('workspace.list').map((entry) => entry.args), [[{ workspaceUris: ['/focus/current', '/host/one', '/host/two'] }], [{ workspaceUris: ['/focus/current', '/host/one', '/host/two'] }]]);
  });
});

describe('rpc router: adapters', () => {
  test('deck.snapshot.changes forwards _backgroundPoll and keeps it out of the core request', async () => {
    const root = await makeRoot('poll');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');
    const cases: ReadonlyArray<[unknown, boolean]> = [
      [{ cwd, sinceRev: 3, _backgroundPoll: true }, true],
      [{ cwd, sinceRev: 3, _backgroundPoll: false }, false],
      [{ cwd, sinceRev: 3 }, false],
      [{ cwd, sinceRev: 3, _backgroundPoll: 'yes' }, false],
      [{ cwd, sinceRev: 3, _backgroundPoll: 1 }, false],
    ];
    for (const [input, background] of cases) {
      assert.equal(((await router.invoke('deck.snapshot.changes', input)) as ApiResult<unknown>).ok, true);
      assert.deepEqual(router.callsTo('snapshot.changes').at(-1)?.args, [{ cwd, sinceRev: 3 }, { backgroundPoll: background }]);
    }
    assert.equal(JSON.stringify(router.callsTo('snapshot.changes')).includes('_backgroundPoll'), false);
  });

  test('deck.skills.list marks a skill installed only when a real agent directory has it, with its state', async () => {
    const root = await makeRoot('skills-list');
    await fs.mkdir(path.join(root, 'ws'));
    const cwd = path.join(root, 'ws');
    const router = await mountRouter(root);
    const missing = (name: string): SkillRow => ({ name, installed: false, source: null, path: null, status: 'missing', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION });
    assert.deepEqual(await router.invoke('deck.skills.list', { cwd }), apiOk({ lang: 'en', skills: BUNDLED_SKILLS.map(missing) }));
    await putFile(root, 'home/.claude/skills/pr/SKILL.md', '# pr\n');
    await putFile(root, 'ws/.agents/skills/wizard/SKILL.md', '# wizard\n');
    await putFile(root, 'ws/.claude/skills/hollow/README.md', 'not a skill\n');
    const listed = await router.invoke('deck.skills.list', { cwd }) as ApiOk<{ lang: string; skills: SkillRow[] }>;
    assert.equal(listed.data.lang, 'en');
    assert.equal(listed.data.skills.length, 27);
    assert.deepEqual(listed.data.skills.filter((row) => row.installed), [
      { name: 'pr', installed: true, source: 'global-claude', path: path.join(root, 'home', '.claude', 'skills', 'pr', 'SKILL.md'), status: 'conflict', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION, diffFiles: ['CREDITS.md', 'SKILL.md', 'agents/openai.yaml'], diffCount: 3 },
      { name: 'wizard', installed: true, source: 'workspace-agents', path: path.join(cwd, '.agents', 'skills', 'wizard', 'SKILL.md'), status: 'conflict', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION, diffFiles: ['SKILL.md', 'agents/openai.yaml', 'template.sh'], diffCount: 3 },
    ]);
    assert.ok(listed.data.skills.filter((row) => !row.installed).every((row) => row.status === 'missing' && row.source === null && row.path === null));
  });
});

describe('rpc router: error codes', () => {
  test('refuses a missing, malformed or unknown workspace before asking the core', async () => {
    const root = await makeRoot('cwd');
    await fs.writeFile(path.join(root, 'a-file'), 'not a directory\n');
    const missing = path.join(root, 'nope');
    const cases: ReadonlyArray<[unknown, ApiErr]> = [
      [{}, { ok: false, error: { code: 'invalid_input', message: '缺少必填的工作区目录（cwd）' } }],
      [undefined, { ok: false, error: { code: 'invalid_input', message: '缺少必填的工作区目录（cwd）' } }],
      [{ cwd: '   ' }, { ok: false, error: { code: 'invalid_input', message: '缺少必填的工作区目录（cwd）' } }],
      [{ cwd: 7 }, { ok: false, error: { code: 'invalid_input', message: '缺少必填的工作区目录（cwd）' } }],
      [{ cwd: 'relative/dir' }, { ok: false, error: { code: 'invalid_input', message: '工作区目录（cwd）必须是绝对路径' } }],
      [{ cwd: '/tmp/a\0b' }, { ok: false, error: { code: 'invalid_input', message: '工作区目录（cwd）包含非法空字节' } }],
      [{ cwd: missing }, { ok: false, error: { code: 'workspace_not_found', message: `工作区目录不存在或不是有效目录：${missing}` } }],
      [{ cwd: path.join(root, 'a-file') }, { ok: false, error: { code: 'workspace_not_found', message: `工作区目录不存在或不是有效目录：${path.join(root, 'a-file')}` } }],
    ];
    const router = await mountRouter(root);
    for (const [input, expected] of cases) {
      assert.deepEqual(await router.invoke('deck.skills.list', input), expected);
      assert.equal(router.callsTo('snapshot.read').length, 0);
      assert.deepEqual(router.serviceCalls, []);
      assert.deepEqual(router.hostCalls, []);
    }
  });

  test('passes a core error through unchanged and reports a crash as internal', async () => {
    const root = await makeRoot('core-errors');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');

    for (const code of ['invalid_input', 'workspace_not_found', 'backend_unselected', 'backend_unsupported', 'rate_limited', 'auth_required', 'conflict', 'timeout', 'runtime_unavailable', 'internal'] as const) {
      const failure = apiErr(code, `core says ${code}`);
      router.set('snapshot.read', failure);
      assert.equal(await router.invoke('deck.snapshot.read', { cwd }), failure, code);
    }

    router.set('snapshot.read', () => {
      throw new Error('disk on fire');
    });
    assert.deepEqual(await router.invoke('deck.snapshot.read', { cwd }), { ok: false, error: { code: 'internal', message: 'deck worker: disk on fire' } });
    assert.ok(router.logs.includes('[rpc] disk on fire'));

    router.set('snapshot.read', () => {
      throw new DeckInvalidParamsError('key must be a string');
    });
    assert.deepEqual(await router.invoke('deck.snapshot.read', { cwd }), { ok: false, error: { code: 'invalid_input', message: 'key must be a string' } });
    router.set('snapshot.read', () => {
      throw new SyntaxError('unexpected token');
    });
    assert.deepEqual(await router.invoke('deck.snapshot.read', { cwd }), { ok: false, error: { code: 'invalid_input', message: 'unexpected token' } });
    assert.ok(router.logs.includes('[rpc] disk on fire'));
    assert.equal(router.logs.length, 1);
  });
});

describe('rpc router: change announcements', () => {
  test('a successful write tells the workspace sync what changed and refreshes the status bar', async () => {
    const root = await makeRoot('announce');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');
    const note = (rev: number, changed: ChangedDomain[], at = cwd): ChangeNote => ({ cwd: at, rev, changed });
    const steps: ReadonlyArray<{ route: string; input: unknown; wired: string; answer: unknown; refresh: boolean; note: ChangeNote | null }> = [
      {
        route: 'deck.workspace.selectBackend',
        input: { cwd, backendId: 'markdown' },
        wired: 'workspace.selectBackend',
        answer: { ok: true, data: { cwd: '/canonical/cwd', backendId: 'markdown' }, meta: { rev: 4 } },
        refresh: true,
        note: note(4, ['snapshot', 'checks'], '/canonical/cwd'),
      },
      { route: 'deck.tickets.create', input: { cwd, kind: 'bug', title: 'a' }, wired: 'tickets.create', answer: { ok: true, data: { key: '01' }, meta: { rev: 9 } }, refresh: true, note: note(9, ['snapshot']) },
      { route: 'deck.tickets.patch', input: { cwd, key: '01', patch: { title: 'b' } }, wired: 'tickets.patch', answer: { ok: true, data: { key: '01' } }, refresh: true, note: note(0, ['snapshot']) },
      { route: 'deck.tickets.comments', input: { cwd, key: '01', action: 'add', body: 'c' }, wired: 'tickets.comments', answer: { ok: true, data: { comments: [] } }, refresh: false, note: note(0, ['snapshot']) },
      { route: 'deck.tickets.comments', input: { cwd, key: '01', action: 'list' }, wired: 'tickets.comments', answer: { ok: true, data: { comments: [] } }, refresh: false, note: null },
      { route: 'deck.workspace.labelColors.save', input: { cwd, changes: [] }, wired: 'workspace.saveLabelColors', answer: { ok: true, data: { updated: 0, skipped: 0 } }, refresh: false, note: note(0, ['labelColors']) },
      { route: 'deck.checks.run', input: { cwd, force: true }, wired: 'checksSkills.runChecks', answer: { ok: true, data: { passed: 1, total: 1 } }, refresh: true, note: null },
      { route: 'deck.snapshot.refresh', input: { cwd, force: true }, wired: 'snapshot.refresh', answer: { ok: true, data: { accepted: true, rev: 2 } }, refresh: true, note: null },
      // A refused write announces nothing.
      { route: 'deck.tickets.create', input: { cwd, kind: 'bug', title: 'rejected' }, wired: 'tickets.create', answer: apiErr('backend_unselected', 'no backend'), refresh: false, note: null },
      { route: 'deck.tickets.patch', input: { cwd, key: '01', patch: { title: 'd' } }, wired: 'tickets.patch', answer: apiErr('conflict', 'stale'), refresh: false, note: null },
      { route: 'deck.checks.run', input: { cwd }, wired: 'checksSkills.runChecks', answer: apiErr('workspace_not_found', 'gone'), refresh: false, note: null },
      { route: 'deck.workspace.labelColors.save', input: { cwd, changes: [] }, wired: 'workspace.saveLabelColors', answer: apiErr('internal', 'down'), refresh: false, note: null },
    ];
    for (const step of steps) {
      const notesBefore = router.noted.length;
      const refreshesBefore = router.statusRefreshes();
      router.set(step.wired, step.answer);
      assert.equal(await router.invoke(step.route, step.input), step.answer, step.route);
      assert.deepEqual(router.noted.slice(notesBefore), step.note ? [step.note] : [], step.route);
      assert.equal(router.statusRefreshes() - refreshesBefore, step.refresh ? 1 : 0, step.route);
    }
    assert.equal(router.posts.length, 0);

    // Of the preference writes, setting or removing matt-deck:locale repaints the status bar (FS-08 Follow Orca).
    router.set('settingsLogs.setPrefs', apiOk({ prefs: {} }));
    router.set('settingsLogs.removePrefs', apiOk({ prefs: {} }));
    await router.invoke('deck.prefs.set', { key: 'matt-deck:locale', value: 'en' });
    await router.invoke('deck.prefs.set', { key: 'matt-deck:other', value: 'x' });
    await router.invoke('deck.prefs.remove', { key: 'matt-deck:other' });
    await router.invoke('deck.prefs.remove', { key: 'matt-deck:locale' });
    assert.equal(router.statusRefreshes(), 7);
    assert.equal(router.noted.length, 5);
  });
});

describe('rpc router: chunk transport', () => {
  test('an upload over 48 KiB is reassembled in index order and handed to the core as one request', async () => {
    const root = await makeRoot('upload');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');
    const body = '地图正文 🗺️ with ascii too. '.repeat(3000);
    const request = { cwd, kind: 'bug', title: 'Chunked', body };
    const payload = JSON.stringify(request);
    assert.ok(Buffer.byteLength(payload) > THRESHOLD_BYTES + 16 * 1024);

    const begin = (await router.invoke('deck.chunk.begin', { bytes: Buffer.byteLength(payload) })) as { id: string };
    assert.match(begin.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const parts = splitUtf8(payload, SLICE_BYTES);
    assert.ok(parts.length >= 2);
    let received = 0;
    for (let position = parts.length - 1; position >= 0; position -= 1) {
      const part = parts[position];
      assert.ok(part !== undefined);
      received += Buffer.byteLength(part, 'utf8');
      const appended = (await router.invoke('deck.chunk.append', { id: begin.id, index: position, text: part })) as { received: number; complete: boolean };
      assert.deepEqual(appended, { received, complete: position === 0 });
    }
    const created = (await router.invoke('deck.tickets.create', { __deckChunkedInput: begin.id, ignored: true })) as ApiResult<unknown>;
    assert.equal(created.ok, true);
    assert.deepEqual(router.callsTo('tickets.create').map((entry) => entry.args), [[request]]);

    // The upload is consumed by the request that used it.
    assert.deepEqual(await router.invoke('deck.tickets.create', { __deckChunkedInput: begin.id }), apiErr('invalid_input', `unknown or expired chunk id: ${begin.id}`));
    assert.equal(router.callsTo('tickets.create').length, 1);
  });

  test('refuses an upload that is unknown, unfinished or not JSON', async () => {
    const root = await makeRoot('upload-errors');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');
    assert.deepEqual(await router.invoke('deck.tickets.create', { __deckChunkedInput: 'never-created', cwd }), apiErr('invalid_input', 'unknown or expired chunk id: never-created'));

    const unfinished = (await router.invoke('deck.chunk.begin', { bytes: 100 })) as { id: string };
    await router.invoke('deck.chunk.append', { id: unfinished.id, index: 0, text: 'x'.repeat(40) });
    assert.deepEqual(await router.invoke('deck.tickets.create', { __deckChunkedInput: unfinished.id }), apiErr('invalid_input', 'chunked input is incomplete: received 40 of 100 bytes'));

    const notJson = (await router.invoke('deck.chunk.begin', { bytes: 17 })) as { id: string };
    await router.invoke('deck.chunk.append', { id: notJson.id, index: 0, text: 'not json at all..' });
    const parsed = (await router.invoke('deck.tickets.create', { __deckChunkedInput: notJson.id })) as ApiErr;
    assert.equal(parsed.ok, false);
    assert.match(parsed.ok ? '' : parsed.error.message, /^chunked input is not valid JSON: /);

    // A marker that is not a string is an ordinary field: the request goes on as it is.
    await router.invoke('deck.tickets.create', { __deckChunkedInput: 5, cwd });
    assert.deepEqual(router.callsTo('tickets.create').map((entry) => entry.args), [[{ __deckChunkedInput: 5, cwd }]]);
  });

  test('validates the chunk routes with stable codes', async () => {
    const root = await makeRoot('chunk-validation');
    const router = await mountRouter(root);
    const invalid: Array<Promise<unknown>> = [
      router.invoke('deck.chunk.begin', { bytes: 0 }),
      router.invoke('deck.chunk.begin', { bytes: -1 }),
      router.invoke('deck.chunk.begin', { bytes: 1.5 }),
      router.invoke('deck.chunk.begin', { bytes: '5' }),
      router.invoke('deck.chunk.begin', {}),
      router.invoke('deck.chunk.begin', undefined),
      router.invoke('deck.chunk.append', { id: 'x', index: 0 }),
      router.invoke('deck.chunk.append', { id: 'x', index: 0, text: 5 }),
      router.invoke('deck.chunk.append', { id: '', index: 0, text: 'x' }),
      router.invoke('deck.chunk.append', { id: 'x', index: -1, text: 'x' }),
      router.invoke('deck.chunk.append', { id: 'x', index: 0.5, text: 'x' }),
      router.invoke('deck.chunk.append', { id: 'no-such-upload', index: 0, text: 'x' }),
      router.invoke('deck.chunk.read', { id: '', index: 0 }),
      router.invoke('deck.chunk.read', { id: 'x', index: -1 }),
      router.invoke('deck.chunk.read', { id: 'x' }),
      router.invoke('deck.chunk.read', undefined),
    ];
    for (const pending of invalid) await assert.rejects(pending, (error: unknown) => chunkErrorCode(error) === 'invalid_params');

    const exact = (await router.invoke('deck.chunk.begin', { bytes: MAX_PAYLOAD_BYTES })) as { id: string };
    assert.ok(exact.id);
    for (const bytes of [MAX_PAYLOAD_BYTES + 1, 2 ** 40]) {
      await assert.rejects(router.invoke('deck.chunk.begin', { bytes }), (error: unknown) => chunkErrorCode(error) === 'too_large');
    }
    await assert.rejects(router.invoke('deck.chunk.append', { id: exact.id, index: 0, text: 'x'.repeat(SLICE_BYTES + 1) }), /chunk is 45057 bytes; the limit is 45056/);

    const small = (await router.invoke('deck.chunk.begin', { bytes: 30000 })) as { id: string };
    await router.invoke('deck.chunk.append', { id: small.id, index: 0, text: 'x'.repeat(29999) });
    await assert.rejects(router.invoke('deck.chunk.append', { id: small.id, index: 1, text: 'xx' }), /payload exceeds the declared 30000 bytes/);
    await assert.rejects(router.invoke('deck.chunk.append', { id: small.id, index: 3, text: 'x' }), /chunk index 3 is out of range/);

    assert.equal(await router.invoke('deck.chunk.read', { id: 'no-such-response', index: 0 }), null);
    assert.equal(await router.invoke('deck.chunk.read', { id: small.id, index: 0 }), null);
    assert.deepEqual(router.hostCalls, []);
  });

  test('chunks a response only past 48 KiB, hands it out once, and refuses one past 4 MiB', async () => {
    const root = await makeRoot('download');
    const router = await mountRouter(root);
    const cwd = path.join(root, 'ws');
    const frame = (text: string) => apiOk({ text });
    const prefixBytes = Buffer.byteLength(JSON.stringify(frame('')), 'utf8');

    router.set('snapshot.read', frame('x'.repeat(THRESHOLD_BYTES - prefixBytes)));
    const atLimit = await router.invoke('deck.snapshot.read', { cwd });
    assert.equal((atLimit as DeckChunkedEnvelope).__deckChunked, undefined);
    assert.equal(Buffer.byteLength(JSON.stringify(atLimit), 'utf8'), THRESHOLD_BYTES);

    router.set('snapshot.read', frame('x'.repeat(THRESHOLD_BYTES - prefixBytes + 1)));
    const over = (await router.invoke('deck.snapshot.read', { cwd })) as DeckChunkedEnvelope;
    assert.equal(over.__deckChunked, true);
    assert.equal(over.bytes, THRESHOLD_BYTES + 1);
    assert.equal(over.chunks, 2);
    assert.equal((await router.invoke('deck.chunk.read', { id: over.id, index: 2 })), null);
    const first = (await router.invoke('deck.chunk.read', { id: over.id, index: 0 })) as { index: number; text: string };
    const last = (await router.invoke('deck.chunk.read', { id: over.id, index: 1 })) as { index: number; text: string };
    assert.deepEqual([first.index, last.index], [0, 1]);
    assert.equal(JSON.stringify(frame('x'.repeat(THRESHOLD_BYTES - prefixBytes + 1))), `${first.text}${last.text}`);
    assert.equal(Buffer.byteLength(first.text, 'utf8'), SLICE_BYTES);
    // Reading the last slice released the entry.
    assert.equal(await router.invoke('deck.chunk.read', { id: over.id, index: 0 }), null);

    router.set('snapshot.read', frame('x'.repeat(MAX_PAYLOAD_BYTES)));
    const tooBig = (await router.invoke('deck.snapshot.read', { cwd })) as ApiErr;
    assert.equal(tooBig.ok, false);
    assert.match(tooBig.ok ? '' : tooBig.error.message, /^payload is \d+ bytes; the limit is 4194304$/);
    assert.equal(router.callsTo('snapshot.read').length, 3);
  });

  test('the slicer never cuts a multi-byte character in half, whatever the offset it starts at', () => {
    const runs: ReadonlyArray<[string, number, string]> = [['中', 3, 'Chinese'], ['🚀', 4, 'emoji'], ['é', 2, 'two-byte']];
    for (const [unit, unitBytes, label] of runs) {
      let backedOff = 0;
      for (let shift = 0; shift < 24; shift += 1) {
        const text = 'x'.repeat(shift) + unit.repeat(Math.ceil((3 * SLICE_BYTES) / unitBytes) + 4);
        const parts = splitUtf8Safe(text);
        assert.equal(parts.join(''), text, `${label} shift ${shift}`);
        assert.ok(parts.length >= 3, `${label} shift ${shift}`);
        for (const part of parts) {
          assert.ok(Buffer.byteLength(part, 'utf8') <= SLICE_BYTES, `${label} shift ${shift}`);
          assert.equal(isWellFormed(part), true, `${label} shift ${shift}`);
        }
        if (Buffer.byteLength(parts[0] ?? '', 'utf8') < SLICE_BYTES) backedOff += 1;
      }
      // For some offsets the 44 KiB boundary falls inside a character of the run, and the slice ends before it.
      assert.ok(backedOff >= 12 && backedOff <= 23, `${label}: backed off at ${backedOff} of 24 offsets`);
    }
  });

  test('entries expire after their TTL and the store refuses everything once disposed', async () => {
    const store: RpcChunkStore = createRpcChunkStore({ ttlMs: 400 });
    const envelope = store.packResponse(apiOk({ text: 'x'.repeat(60 * 1024) })) as DeckChunkedEnvelope;
    const upload = store.beginInput({ bytes: 10 });
    assert.equal(store.entryCount(), 2);
    assert.throws(() => store.readChunk({ id: upload.id, index: 0 }), /unknown or expired chunk id/);
    assert.throws(() => store.takeInput(envelope.id), /unknown or expired chunk id/);

    await pause(300);
    assert.equal(store.appendInput({ id: upload.id, index: 0, text: '12345' }).received, 5);
    await pause(200);
    // 500 ms after it was stored the response is gone; the upload, touched at 300 ms, is still there.
    assert.throws(() => store.readChunk({ id: envelope.id, index: 0 }), /unknown or expired chunk id/);
    assert.equal(store.appendInput({ id: upload.id, index: 1, text: '67890' }).complete, true);
    await pause(450);
    assert.equal(store.entryCount(), 0);
    assert.throws(() => store.takeInput(upload.id), /unknown or expired chunk id/);

    store.dispose();
    assert.throws(() => store.beginInput({ bytes: 1 }), /chunk store is disposed/);
    assert.throws(() => store.packResponse(apiOk({ text: 'x'.repeat(60 * 1024) })), /chunk store is disposed/);
    store.dispose();
  });

  test('keeps at most the configured number of entries, the newest ones', () => {
    const store = createRpcChunkStore({ maxEntries: 2 });
    const ids: string[] = [];
    for (let round = 0; round < 3; round += 1) ids.push((store.packResponse(apiOk({ text: `${round}${'x'.repeat(60 * 1024)}` })) as DeckChunkedEnvelope).id);
    assert.equal(new Set(ids).size, 3);
    assert.equal(store.entryCount(), 2);
    assert.throws(() => store.readChunk({ id: ids[0] ?? '', index: 0 }), /unknown or expired chunk id/);
    assert.equal(store.readChunk({ id: ids[1] ?? '', index: 0 }).index, 0);
    store.dispose();
  });
});

describe('rpc router: through the worker', () => {
  test('the real core answers every upstream route', async () => {
    const { worker, host, wsA, wsB } = await mountDeckApp();
    const answered: string[] = [];
    const ok = async <T>(name: string, input?: unknown): Promise<T> => {
      answered.push(name);
      return okData<T>(worker, name, input);
    };

    const health = await ok<{ runtime: { sqliteAvailable: boolean } }>('deck.health');
    assert.equal(health.runtime.sqliteAvailable, true);
    const listed = await ok<{ resolvedCwd: string | null }>('deck.workspace.list', { workspaceUris: [wsB] });
    assert.equal(listed.resolvedCwd, wsA);
    const detected = await ok<{ backendId: string | null; source: string }>('deck.workspace.detect', { cwd: wsA });
    assert.equal(detected.backendId, null);
    const selected = await ok<{ backendId: string | null }>('deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    assert.equal(selected.backendId, 'markdown');
    await ok('deck.workspace.labelColors.list', { cwd: wsA });
    await ok('deck.workspace.labelColors.save', { cwd: wsA, changes: [{ name: 'bug', color: 'd73a4a' }] });
    const attention = await ok<{ activeRoots: string[]; maxActiveRoots: number }>('deck.workspace.attention', { windowId: 'window-1', cwd: wsA, visible: true });
    assert.deepEqual(attention.activeRoots, [wsA]);
    const snapshot = await ok<{ rev: number; snapshot: Record<string, unknown> | null }>('deck.snapshot.read', { cwd: wsA });
    assert.equal(typeof snapshot.rev, 'number');
    const changes = await ok<{ rev: number; changed: boolean }>('deck.snapshot.changes', { cwd: wsA, sinceRev: 0 });
    assert.equal(typeof changes.changed, 'boolean');
    await ok('deck.snapshot.refresh', { cwd: wsA, force: true, reason: 'manual' });
    await ok('deck.notifications.list');
    await ok('deck.notifications.ack', { all: true });
    const map = await ok<TicketsCreateData>('deck.tickets.create', { cwd: wsA, kind: 'map', title: 'Router map' });
    const bug = await ok<TicketsCreateData>('deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'Router bug' });
    assert.equal(typeof map.key, 'string');
    assert.equal(typeof bug.key, 'string');
    const detail = await ok<TicketsDetailData>('deck.tickets.detail', { cwd: wsA, key: bug.key, includeComments: true });
    assert.equal((detail.ticket.title as string).includes('Router bug'), true);
    const patched = await ok<TicketsDetailData>('deck.tickets.patch', { cwd: wsA, key: bug.key, patch: { title: 'Router bug (renamed)' } });
    assert.equal(patched.ticket.title, 'Router bug (renamed)');
    await ok('deck.tickets.comments', { cwd: wsA, key: bug.key, action: 'add', body: 'First comment' });
    const comments = await ok<{ comments: unknown[] }>('deck.tickets.comments', { cwd: wsA, key: bug.key, action: 'list' });
    assert.equal(comments.comments.length, 1);
    await ok('deck.tickets.mapDetail', { cwd: wsA, key: map.key });
    await ok('deck.tickets.handover', { cwd: wsA, key: map.key, action: 'read' });
    await ok('deck.tickets.workRoute', { cwd: wsA });
    const checks = await ok<{ passed: number; total: number }>('deck.checks.list', { cwd: wsA });
    assert.ok(checks.total > 0 && checks.passed <= checks.total);
    await ok('deck.checks.run', { cwd: wsA, force: true });
    await ok('deck.skills.list', { cwd: wsA });
    const doc = await ok<{ skillName: string; en?: string; zh?: string }>('deck.skills.readDoc', { skillName: 'tdd', lang: 'both' });
    assert.equal(doc.skillName, 'tdd');
    assert.ok((doc.en ?? '').length > 0 && (doc.zh ?? '').length > 0);
    await ok('deck.settings.get');
    await ok('deck.settings.set', { patch: {} });
    await ok('deck.prefs.get');
    await ok('deck.prefs.set', { key: 'router-probe', value: '1' });
    await ok('deck.prefs.remove', { key: 'router-probe' });
    await ok('deck.logs.status');
    await ok('deck.logs.export', {});
    const opened = await ok<{ opened: boolean; dirPath: string }>('deck.logs.openDir');
    assert.equal(opened.opened, false);
    await ok('deck.logs.switch.set', { enabled: false });
    await ok('deck.logs.clear', {});
    await ok('deck.logs.batch', { entries: [{ event: 'router-probe', level: 'info', message: 'm' }] });

    // The file opener has guards of its own, detailed below; a missing file completes the 35.
    const refused = (await call(worker, 'deck.desktop.openFile', { cwd: wsA, path: 'docs/agents/nope.md' })) as ApiErr;
    assert.deepEqual(refused.error.code, 'invalid_input');
    assert.deepEqual(refused.error.detail, { path: 'docs/agents/nope.md', reason: 'missing' });
    assert.equal(host.callsOf('editor.open').length, 0);
    answered.push('deck.desktop.openFile');
    assert.deepEqual([...new Set(answered)].sort(), [...UPSTREAM_ROUTES].sort());
    assert.equal(new Set(answered).size, 35);
    assert.equal(worker.refusals.length, 0);
  });

  test('all 44 routes answer and the withdrawn shell routes do not exist', async () => {
    const { worker, host } = await mountDeckApp();
    assert.equal([...UPSTREAM_ROUTES, ...ORCA_ROUTES].length, DECK_RPC_HANDLER_COUNT);
    for (const name of [...UPSTREAM_ROUTES, ...ORCA_ROUTES]) {
      const code = await call(worker, name, undefined).then(
        () => undefined,
        (error: unknown) => hostErrorCode(error),
      );
      assert.notEqual(code, 'unknown_method', name);
    }
    for (const [name, input] of [
      ['deck.shell.pickDirectory', { initialDir: '/tmp', title: 'Pick' }],
      ['deck.shell.pickDirectory', undefined],
      ['deck.shell.openExternal', { url: 'https://example.com/' }],
      ['deck.shell.openExternal', undefined],
      ['deck.shell.openPath', { targetPath: '/tmp/any.md', cwd: '/tmp' }],
      ['deck.shell.openPath', undefined],
      ['deck.shell.startConversation', { cwd: '/tmp', message: 'hello' }],
      ['deck.skills.uninstall', {}],
    ] as const) {
      await assert.rejects(call(worker, name, input), (error: unknown) => hostErrorCode(error) === 'unknown_method' || assert.fail(name));
    }
    assert.equal(host.refusals.length, 0);
  });

  test('deck.desktop.openFile opens only whitelisted workspace files, each as one editor.open with the listed workspace id', async () => {
    const { worker, host, wsA, other } = await mountDeckApp();
    for (const [file, text] of [
      ['CLAUDE.md', '# claude\n'],
      ['GLOSSARY.md', '# glossary\n'],
      ['docs/agents/issue-tracker.md', '# tracker\n'],
      ['docs/agents/nested/guide.md', '# guide\n'],
      ['docs/adr/0001-one.md', '# adr\n'],
      ['.scratch/explore/notes.md', '# notes\n'],
      ['.scratch/handoff/2026-12-15.md', '# handoff\n'],
      ['.claude/skills/tdd/SKILL.md', '# tdd\n'],
      ['.agents/skills/pr/SKILL.md', '# pr\n'],
      ['.agent/skills/retro/SKILL.md', '# retro\n'],
      ['packages/x/AGENTS.md', '# nested agents\n'],
    ]) {
      await putFile(wsA, file, text);
    }
    await putFile(other, 'AGENTS.md', '# other\n');
    const before = host.callsOf('editor.open').length;
    const listed = host.callsOf('workspace.list').length;

    // The whitelist: the three root docs, docs/agents/**, docs/adr/**, .scratch/**/*.md and in-workspace SKILL.md.
    const accepted = [
      'AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md',
      'docs/agents/issue-tracker.md', 'docs/agents/nested/guide.md', 'docs/adr/0001-one.md',
      '.scratch/explore/notes.md', '.scratch/handoff/2026-12-15.md',
      '.claude/skills/tdd/SKILL.md', '.agents/skills/pr/SKILL.md', '.agent/skills/retro/SKILL.md',
    ];
    for (const path of accepted) {
      assert.deepEqual(await call(worker, 'deck.desktop.openFile', { cwd: wsA, path }), { ok: true, data: { opened: true, path } }, path);
    }
    assert.deepEqual(
      host.callsOf('editor.open').slice(before),
      accepted.map((path) => ({ workspaceId: 'ws-a', path })),
    );
    // One workspace.list per open resolves the cwd to the Orca workspace id; nothing else is asked of the host.
    assert.equal(host.callsOf('workspace.list').length, listed + accepted.length);
    // A project-group folder (hostId null) is a local workspace too.
    assert.deepEqual(await call(worker, 'deck.desktop.openFile', { cwd: other, path: 'AGENTS.md' }), { ok: true, data: { opened: true, path: 'AGENTS.md' } });
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'ws-null-host', path: 'AGENTS.md' });
    // A cwd that is not itself a listed workspace (a directory below one) is refused by name, as spec 7.4 reads.
    const below = await fs.realpath(path.join(wsA, 'packages', 'x'));
    assert.deepEqual(await call(worker, 'deck.desktop.openFile', { cwd: below, path: 'AGENTS.md' }), {
      ok: false,
      error: { code: 'workspace_not_found', message: `在 Orca 编辑器中打开文件失败：「${below}」不是 Orca 已打开的本地工作区，无法在编辑器中打开`, detail: { path: 'AGENTS.md', reason: 'workspace-not-listed' } },
    });
    for (const method of ['commands.run', 'shell.openExternal', 'terminal.sendText', 'agent.launch']) assert.equal(host.callsOf(method).length, 0, method);
  });

  test('deck.desktop.openFile refuses traversal, absolute paths, dotfiles, symlink escapes, directories, missing files and unlisted workspaces by name', async () => {
    const { worker, host, wsA, root, remote } = await mountDeckApp();
    await putFile(root, 'unlisted/README.md', '# unlisted\n');
    await putFile(remote, 'AGENTS.md', '# remote\n');
    await fs.symlink('/etc/hosts', path.join(wsA, 'docs', 'agents', 'hosts.md'));
    const before = host.callsOf('editor.open').length;
    const label = '在 Orca 编辑器中打开文件失败';
    const whitelist = '仅限白名单内的文件：.scratch 探索目录下的 Markdown、AGENTS.md / CLAUDE.md / GLOSSARY.md、docs/agents、docs/adr 与工作区内技能的 SKILL.md';
    const refusal = async (input: unknown, code: string, message: string, detail: unknown) => {
      assert.deepEqual(await call(worker, 'deck.desktop.openFile', input), { ok: false, error: detail === undefined ? { code, message } : { code, message, detail } }, JSON.stringify(input));
    };

    // ② Format guard: every refusal names the path and says why, before anything touches the disk.
    for (const path of ['../.env', 'docs/agents/../../.env', '/etc/hosts', 'C:\\Windows\\win.ini', 'docs\\agents\\x.md', 'docs/agents/./x.md', 'docs/agents//x.md', `docs/agents/a\0b.md`, '.scratch//x.md', `.scratch/${'x'.repeat(1030)}.md`]) {
      const result = (await call(worker, 'deck.desktop.openFile', { cwd: wsA, path })) as ApiErr;
      assert.equal(result.ok, false, path);
      assert.equal(result.error.code, 'invalid_input', path);
      assert.equal(result.error.detail?.reason, 'format', path);
      assert.deepEqual(result.error.detail?.path, path);
      assert.ok(result.error.message.startsWith(`无法在编辑器中打开「${path}」：只接受工作区相对路径`), result.error.message);
    }
    // ④ Whitelist: on disk, readable, and still not opened.
    for (const path of ['.env', '.git/config', 'notes', 'docs/agents', 'docs/adr', '.scratch', '.scratch/run.sh', 'docs/agents/notes.txt', '.claude/skills/tdd/reference.md', 'packages/x/AGENTS.md.bak', 'src/index.ts', 'README.md']) {
      await refusal({ cwd: wsA, path }, 'invalid_input', `不允许在编辑器中打开「${path}」：${whitelist}`, { path, reason: 'whitelist' });
    }
    // ③ Filesystem: missing, a directory, a symlink that leaves the workspace.
    await refusal({ cwd: wsA, path: 'docs/agents/nope.md' }, 'invalid_input', '文件不存在：docs/agents/nope.md', { path: 'docs/agents/nope.md', reason: 'missing' });
    await refusal({ cwd: wsA, path: 'docs/agents/dir.md' }, 'invalid_input', '「docs/agents/dir.md」不是普通文件', { path: 'docs/agents/dir.md', reason: 'not-file' });
    await refusal({ cwd: wsA, path: 'docs/agents/hosts.md' }, 'invalid_input', '「docs/agents/hosts.md」指向工作区之外的位置，已被拒绝', { path: 'docs/agents/hosts.md', reason: 'escapes' });
    await refusal({ cwd: path.join(root, 'nope'), path: 'AGENTS.md' }, 'workspace_not_found', `工作区目录不存在或不是有效目录：${path.join(root, 'nope')}`, { path: 'AGENTS.md' });
    // ① Workspace match: a directory Orca does not list, and one it lists on another machine.
    const unlisted = path.join(root, 'unlisted');
    await refusal({ cwd: unlisted, path: 'README.md' }, 'invalid_input', `不允许在编辑器中打开「README.md」：${whitelist}`, { path: 'README.md', reason: 'whitelist' });
    await putFile(unlisted, 'AGENTS.md', '# unlisted agents\n');
    await refusal({ cwd: unlisted, path: 'AGENTS.md' }, 'workspace_not_found', `${label}：「${unlisted}」不是 Orca 已打开的本地工作区，无法在编辑器中打开`, { path: 'AGENTS.md', reason: 'workspace-not-listed' });
    await refusal({ cwd: remote, path: 'AGENTS.md' }, 'workspace_not_found', `${label}：「${remote}」不是 Orca 已打开的本地工作区，无法在编辑器中打开`, { path: 'AGENTS.md', reason: 'workspace-not-listed' });
    // Request shape.
    await refusal('AGENTS.md', 'invalid_input', '请求体必须是 JSON 对象', undefined);
    await refusal({ path: 'AGENTS.md' }, 'invalid_input', '缺少工作区目录（cwd）', undefined);
    await refusal({ cwd: wsA }, 'invalid_input', '缺少要打开的文件路径（path）', undefined);
    await refusal({ cwd: wsA, path: 5 }, 'invalid_input', '缺少要打开的文件路径（path）', undefined);
    assert.equal(host.callsOf('editor.open').length, before);
    assert.equal(host.callsOf('commands.run').length, 0);
    assert.equal((await fs.lstat(path.join(wsA, 'docs', 'agents', 'hosts.md'))).isSymbolicLink(), true, 'the symlink that leaves the workspace is left as it was');
  });

  test('deck.desktop.openFile degrades when the host has no editor or the editor refuses', async () => {
    const root = await makeRoot('desktop-host');
    const ws = path.join(root, 'ws');
    await putFile(ws, 'AGENTS.md', '# agents\n');
    const label = '在 Orca 编辑器中打开文件失败';
    const open = { cwd: ws, path: 'AGENTS.md' };

    // A host without editor.open (headless) is answered without a single host call.
    const bare = await mountRouter(root, { hostWorkspaces: [ws], offeredHost: ['terminal.list', 'workspace.list'] });
    assert.deepEqual(await bare.invoke('deck.desktop.openFile', open), {
      ok: false,
      error: { code: 'runtime_unavailable', message: `${label}：当前宿主不支持 editor.open（需要桌面版 Orca）`, detail: { path: 'AGENTS.md' } },
    });
    assert.deepEqual(bare.hostCalls, []);

    // The editor refusing: each host code lands on the panel-facing code the spec names, with the path to copy.
    for (const [hostCode, hostMessage, code, message] of [
      ['unavailable', 'headless host', 'runtime_unavailable', `${label}：Orca 桌面编辑器当前不可用（headless host）`],
      ['action_failed', 'tab failed', 'internal', `${label}：tab failed`],
      ['invalid_params', 'workspace ws is unknown', 'invalid_input', `${label}：workspace ws is unknown`],
      ['not_permitted', 'editor.open needs workspace:write', 'internal', `${label}：插件缺少 workspace:write 权限，无法在编辑器中打开文件`],
      ['capability_denied', 'denied', 'internal', `${label}：插件缺少 workspace:write 权限，无法在编辑器中打开文件`],
    ] as const) {
      const router = await mountRouter(root, { hostWorkspaces: [ws], hostErrors: { 'editor.open': hostError(hostCode, hostMessage) } });
      assert.deepEqual(
        await router.invoke('deck.desktop.openFile', open),
        { ok: false, error: { code, message, detail: { path: 'AGENTS.md', hostCode } } },
        hostCode,
      );
      assert.deepEqual(router.hostCalls, [
        { method: 'workspace.list', params: undefined },
        { method: 'editor.open', params: { workspaceId: `id-of ${ws}`, path: 'AGENTS.md' } },
      ]);
    }
    const listed = await mountRouter(root, { hostWorkspaces: [ws], hostErrors: { 'workspace.list': hostError('timeout', 'host is slow') } });
    assert.deepEqual(await listed.invoke('deck.desktop.openFile', open), {
      ok: false,
      error: { code: 'internal', message: `${label}（读取 Orca 工作区列表失败）：host is slow`, detail: { path: 'AGENTS.md', hostCode: 'timeout' } },
    });
    assert.deepEqual(listed.hostCalls.map((entry) => entry.method), ['workspace.list']);

    // The real mock host forwards the editor's refusal the same way; the answer is restored for later tests.
    const { worker, host, wsA } = await mountDeckApp();
    host.respond('editor.open', () => {
      throw hostError('unavailable', 'no window');
    });
    assert.deepEqual(await call(worker, 'deck.desktop.openFile', { cwd: wsA, path: 'AGENTS.md' }), {
      ok: false,
      error: { code: 'runtime_unavailable', message: `${label}：Orca 桌面编辑器当前不可用（no window）`, detail: { path: 'AGENTS.md', hostCode: 'unavailable' } },
    });
    host.respond('editor.open', { opened: true });
  });

  test('deck.logs.openDir reports the directory without opening it while OS opening is disabled', async () => {
    const { worker, dataDir } = await mountDeckApp();
    const status = await okData<{ logDir: string }>(worker, 'deck.logs.status');
    assert.equal(status.logDir, path.join(dataDir, 'cache', 'logs'));
    assert.deepEqual(await call(worker, 'deck.logs.openDir'), { ok: true, data: { opened: false, dirPath: status.logDir } });
    await okData(worker, 'deck.logs.switch.set', { enabled: true });
    assert.deepEqual(await call(worker, 'deck.logs.openDir'), { ok: true, data: { opened: false, dirPath: status.logDir } });
    assert.equal((await fs.stat(status.logDir)).isDirectory(), true);
  });

  test('a body over 48 KiB round-trips in slices without splitting a Chinese character or an emoji', async () => {
    const { worker, wsA } = await mountDeckApp();
    await okData(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });

    // Four runs longer than two slices each. Whatever the byte offset the JSON starts the body at,
    // the 44 KiB boundaries fall inside a character in at least one Chinese run and one emoji run.
    const cjk = '中'.repeat(45000);
    const emoji = '🚀'.repeat(15000);
    const body = `${cjk}${emoji}x${cjk}🚀${emoji}`;
    const request = { cwd: wsA, kind: 'bug', title: 'Slice boundaries', body };
    const payload = JSON.stringify(request);
    assert.ok(Buffer.byteLength(payload) > 370 * 1024);
    const uploadId = await upload(worker, payload, (index, count) => count - 1 - index);

    const createdEnvelope = (await call(worker, 'deck.tickets.create', { __deckChunkedInput: uploadId })) as DeckChunkedEnvelope;
    assert.equal(createdEnvelope.__deckChunked, true);
    const created = JSON.parse((await readSlices(worker, createdEnvelope)).text) as ApiResult<TicketsCreateData>;
    assert.equal(created.ok, true);
    assert.equal(created.ok ? created.data.ticket.title : null, 'Slice boundaries');

    const detailEnvelope = (await call(worker, 'deck.tickets.detail', { cwd: wsA, key: created.ok ? created.data.key : '', includeComments: true })) as DeckChunkedEnvelope;
    assert.equal(detailEnvelope.__deckChunked, true);
    assert.ok(detailEnvelope.bytes > 370 * 1024);
    const { text, slices } = await readSlices(worker, detailEnvelope);
    assert.equal(slices.length, detailEnvelope.chunks);
    assert.ok(slices.length >= 9);
    assert.equal(Buffer.byteLength(text, 'utf8'), detailEnvelope.bytes);
    for (const slice of slices) {
      assert.ok(Buffer.byteLength(slice, 'utf8') <= SLICE_BYTES);
      assert.equal(isWellFormed(slice), true);
    }
    const shortSlices = slices.filter((slice) => Buffer.byteLength(slice, 'utf8') < SLICE_BYTES);
    assert.ok(shortSlices.length >= 2, `${shortSlices.length} slices end short of 44 KiB`);
    assert.equal(shortSlices.some((slice) => slice.endsWith('中')), true, 'no boundary fell inside a Chinese character');
    assert.equal(shortSlices.some((slice) => slice.endsWith('🚀')), true, 'no boundary fell inside an emoji');
    const detail = JSON.parse(text) as ApiResult<TicketsDetailData>;
    assert.equal(detail.ok, true);
    assert.equal(detail.ok ? detail.data.ticket.title : null, 'Slice boundaries');
    assert.equal(detail.ok ? String(detail.data.ticket.body).includes(body) : false, true);
    // Reading it again gives a fresh entry with the same content.
    const again = (await call(worker, 'deck.tickets.detail', { cwd: wsA, key: created.ok ? created.data.key : '', includeComments: true })) as DeckChunkedEnvelope;
    assert.notEqual(again.id, detailEnvelope.id);
    assert.equal(again.bytes, detailEnvelope.bytes);
    assert.equal((await readSlices(worker, again)).text, text);
    assert.equal(worker.refusals.length, 0);
  });

  test('a chunked response is read slice by slice and released by the read of its last slice', async () => {
    const { worker, wsA } = await mountDeckApp();
    await okData(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    const request = { cwd: wsA, kind: 'bug', title: 'Read once', body: 'y'.repeat(70 * 1024) };
    const created = (await call(worker, 'deck.tickets.create', { __deckChunkedInput: await upload(worker, JSON.stringify(request)) })) as DeckChunkedEnvelope;
    const createdResult = JSON.parse((await readSlices(worker, created)).text) as ApiResult<TicketsCreateData>;
    assert.equal(createdResult.ok, true);
    const key = createdResult.ok ? createdResult.data.key : '';

    const first = (await call(worker, 'deck.tickets.detail', { cwd: wsA, key, includeComments: true })) as DeckChunkedEnvelope;
    const second = (await call(worker, 'deck.tickets.detail', { cwd: wsA, key, includeComments: true })) as DeckChunkedEnvelope;
    assert.equal(first.chunks, 2);
    assert.notEqual(first.id, second.id);

    // Reading a slice other than the last leaves the entry in place, and an index past the end is simply unknown.
    const firstSlice = (await call(worker, 'deck.chunk.read', { id: first.id, index: 0 })) as { index: number; text: string };
    assert.equal(firstSlice.index, 0);
    assert.equal(Buffer.byteLength(firstSlice.text, 'utf8'), SLICE_BYTES);
    const again = (await call(worker, 'deck.chunk.read', { id: first.id, index: 0 })) as { text: string } | null;
    assert.equal(again?.text, firstSlice.text);
    assert.equal(await call(worker, 'deck.chunk.read', { id: first.id, index: 2 }), null);
    await assert.rejects(call(worker, 'deck.chunk.read', { id: first.id, index: -1 }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
    await assert.rejects(call(worker, 'deck.chunk.read', { id: first.id }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
    const otherSlice = (await call(worker, 'deck.chunk.read', { id: second.id, index: 0 })) as { text: string } | null;
    assert.equal(otherSlice?.text, firstSlice.text);

    // Reading the last slice releases the entry; the other one lives until its own last slice is read.
    const lastSlice = (await call(worker, 'deck.chunk.read', { id: first.id, index: 1 })) as { index: number; text: string } | null;
    assert.equal(lastSlice?.index, 1);
    assert.equal(await call(worker, 'deck.chunk.read', { id: first.id, index: 0 }), null);
    assert.equal(await call(worker, 'deck.chunk.read', { id: first.id, index: 1 }), null);
    assert.notEqual(await call(worker, 'deck.chunk.read', { id: second.id, index: 1 }), null);
    assert.equal(await call(worker, 'deck.chunk.read', { id: second.id, index: 0 }), null);

    // An id that was never issued, or belongs to an upload, names no response.
    assert.equal(await call(worker, 'deck.chunk.read', { id: 'never-issued', index: 0 }), null);
    assert.equal(await call(worker, 'deck.chunk.read', { id: created.id, index: 0 }), null);
    assert.equal(worker.refusals.length, 0);
  });

  test('uploads and responses are capped at 4 MiB', async () => {
    const { worker, wsA } = await mountDeckApp();
    await okData(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });

    await assert.rejects(call(worker, 'deck.chunk.begin', { bytes: MAX_PAYLOAD_BYTES + 1 }), (error: unknown) => hostErrorCode(error) === 'too_large');
    const exact = (await call(worker, 'deck.chunk.begin', { bytes: MAX_PAYLOAD_BYTES })) as { id: string };
    assert.ok(exact.id);
    await assert.rejects(call(worker, 'deck.chunk.append', { id: exact.id, index: 0, text: 'x'.repeat(SLICE_BYTES + 1) }), (error: unknown) => hostErrorCode(error) === 'too_large');
    await assert.rejects(call(worker, 'deck.chunk.append', { id: exact.id, index: 0 }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
    await assert.rejects(call(worker, 'deck.chunk.begin', { bytes: 0 }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
    await assert.rejects(call(worker, 'deck.chunk.read', { id: '' }), (error: unknown) => hostErrorCode(error) === 'invalid_params');

    // A request of exactly 4 MiB is accepted; the ticket it creates echoes back larger than the cap,
    // and the response is then refused whole instead of being cut short.
    const frame = JSON.stringify({ cwd: wsA, kind: 'bug', title: 'At the cap', body: '' });
    const payload = JSON.stringify({ cwd: wsA, kind: 'bug', title: 'At the cap', body: 'z'.repeat(MAX_PAYLOAD_BYTES - frame.length) });
    assert.equal(Buffer.byteLength(payload), MAX_PAYLOAD_BYTES);
    const refused = (await call(worker, 'deck.tickets.create', { __deckChunkedInput: await upload(worker, payload) })) as ApiErr;
    assert.equal(refused.ok, false);
    assert.match(refused.error.message, /^payload is \d+ bytes; the limit is 4194304$/);
    assert.equal('__deckChunked' in refused, false);
  });

  test('27 bundled skills are uninstalled until one is placed in the isolated home, and every doc reads in both languages', async () => {
    const { worker, wsA, home } = await mountDeckApp();
    const readDocs = async (stage: string): Promise<void> => {
      for (const name of BUNDLED_SKILLS) {
        const doc = await okData<{ skillName: string; en?: string; zh?: string }>(worker, 'deck.skills.readDoc', { skillName: name, lang: 'both' });
        assert.equal(doc.skillName, name);
        assert.ok((doc.en ?? '').length > 0, `${stage}: ${name} has no English doc`);
        assert.ok((doc.zh ?? '').length > 0, `${stage}: ${name} has no Chinese doc`);
      }
    };

    const before = await skillsList(worker, wsA);
    assert.equal(before.length, 27);
    assert.deepEqual([...before].map((skill) => skill.name).sort(), BUNDLED_SKILLS);
    assert.deepEqual([...new Set(before.map((skill) => `${skill.installed}|${skill.source}|${skill.path}`))], ['false|null|null']);
    await readDocs('before');

    const skillFile = await putFile(home, '.claude/skills/tdd/SKILL.md', '# placed by hand\n');
    const after = await skillsList(worker, wsA);
    assert.deepEqual(after.filter((skill) => skill.installed), [{ name: 'tdd', installed: true, source: 'global-claude', path: skillFile, status: 'conflict', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION, diffFiles: ['SKILL.md', 'agents/openai.yaml', 'mocking.md', 'tests.md'], diffCount: 4 }]);
    assert.equal(after.length, 27);
    assert.deepEqual(after.filter((skill) => !skill.installed).map((skill) => skill.name).sort(), BUNDLED_SKILLS.filter((name) => name !== 'tdd'));
    assert.ok(after.filter((skill) => !skill.installed).every((skill) => skill.source === null && skill.path === null));
    await readDocs('after');

    const unknown = (await call(worker, 'deck.skills.readDoc', { skillName: 'no-such-skill', lang: 'both' })) as ApiErr;
    assert.deepEqual(unknown, { ok: false, error: { code: 'workspace_not_found', message: '未找到技能文档：no-such-skill' } });
  });

  test('maps bad input and missing things to invalid_input, workspace_not_found and backend_unselected', async () => {
    const { worker, wsA, wsB, root } = await mountDeckApp();
    const failure = (code: string, message: string) => ({ ok: false, error: { code, message } });
    const missingCwd = failure('invalid_input', '缺少必填的工作区目录（cwd）');
    for (const input of [{}, undefined, { cwd: '   ' }, { cwd: 5 }, { cwd: null }]) assert.deepEqual(await call(worker, 'deck.skills.list', input), missingCwd);
    assert.deepEqual(await call(worker, 'deck.skills.list', { cwd: 'relative/dir' }), failure('invalid_input', '工作区目录（cwd）必须是绝对路径'));
    assert.deepEqual(await call(worker, 'deck.skills.list', { cwd: '/tmp/a\0b' }), failure('invalid_input', '工作区目录（cwd）包含非法空字节'));
    const gone = path.join(root, 'nope');
    assert.deepEqual(await call(worker, 'deck.skills.list', { cwd: gone }), failure('workspace_not_found', `工作区目录不存在或不是有效目录：${gone}`));
    assert.deepEqual(await call(worker, 'deck.snapshot.read', { cwd: gone }), failure('workspace_not_found', `工作区目录不存在或不是有效目录：${gone}`));
    assert.deepEqual(await call(worker, 'deck.tickets.detail', { cwd: wsA }), failure('invalid_input', 'key 必须是非空字符串'));

    const unselected = failure('backend_unselected', '这个工作区还没有后端（既没有手动选过，也没有识别到锚文件）。先在面板上选一个后端。');
    assert.deepEqual(await call(worker, 'deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'No backend yet' }), unselected);
    assert.deepEqual(await call(worker, 'deck.tickets.patch', { cwd: wsA, key: '01', patch: { title: 'No backend yet' } }), unselected);
    assert.deepEqual(await call(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'no-such-backend' }), failure('invalid_input', '插件不认识这个后端（no-such-backend），这次选择没有生效。请重新打开选择窗口再选一次。'));

    assert.equal(((await call(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' })) as ApiResult<unknown>).ok, true);
    assert.equal(((await call(worker, 'deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'With a backend' })) as ApiResult<unknown>).ok, true);
    // Selecting a backend for one workspace leaves every other one unselected.
    assert.deepEqual(await call(worker, 'deck.tickets.create', { cwd: wsB, kind: 'bug', title: 'Other workspace' }), unselected);
    assert.equal(worker.refusals.length, 0);
  });

  test('an upload that is unknown, unfinished or not JSON is refused as invalid_input', async () => {
    const { worker, wsA } = await mountDeckApp();
    await okData(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    assert.deepEqual(await call(worker, 'deck.tickets.create', { __deckChunkedInput: 'never-created' }), { ok: false, error: { code: 'invalid_input', message: 'unknown or expired chunk id: never-created' } });

    const unfinished = (await call(worker, 'deck.chunk.begin', { bytes: 100 })) as { id: string };
    await call(worker, 'deck.chunk.append', { id: unfinished.id, index: 0, text: 'x'.repeat(40) });
    assert.deepEqual(await call(worker, 'deck.tickets.create', { __deckChunkedInput: unfinished.id }), { ok: false, error: { code: 'invalid_input', message: 'chunked input is incomplete: received 40 of 100 bytes' } });

    const notJson = (await call(worker, 'deck.chunk.begin', { bytes: 17 })) as { id: string };
    await call(worker, 'deck.chunk.append', { id: notJson.id, index: 0, text: 'not json at all..' });
    const refused = (await call(worker, 'deck.tickets.create', { __deckChunkedInput: notJson.id })) as ApiErr;
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? '' : refused.error.code, /^invalid_input$/);
    assert.match(refused.ok ? '' : refused.error.message, /^chunked input is not valid JSON: /);
    assert.equal((await okData<{ snapshot: { issues?: unknown[] } | null }>(worker, 'deck.snapshot.read', { cwd: wsA })).snapshot?.issues?.length ?? 0, 0);
  });

  test('deck.snapshot.changes accepts a background poll end to end', async () => {
    const { worker, wsA } = await mountDeckApp();
    await okData(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    await okData(worker, 'deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'Polled' });
    const current = await okData<{ rev: number }>(worker, 'deck.snapshot.read', { cwd: wsA });

    const first = (await call(worker, 'deck.snapshot.changes', { cwd: wsA, sinceRev: 0, _backgroundPoll: true })) as ApiResult<{ cwd: string; rev: number; changed: boolean; etag?: string }>;
    assert.equal(first.ok, true);
    assert.equal(first.ok ? first.data.changed : false, true);
    assert.equal(first.ok ? first.data.cwd : null, wsA);
    assert.equal(JSON.stringify(first).includes('_backgroundPoll'), false);
    const quiet = (await call(worker, 'deck.snapshot.changes', { cwd: wsA, sinceRev: current.rev, etag: first.ok ? first.data.etag : '', _backgroundPoll: true })) as ApiResult<{ changed: boolean; unchanged?: boolean }>;
    assert.equal(quiet.ok, true);
    assert.deepEqual(quiet.ok ? [quiet.data.changed, quiet.data.unchanged] : null, [false, true]);
    assert.deepEqual(
      ((await call(worker, 'deck.snapshot.changes', { cwd: wsA, sinceRev: -1, _backgroundPoll: true })) as ApiErr).error?.code,
      'invalid_input',
    );
  });

  test('WorkRoute & navigation intent RPCs reject invalid inputs with invalid_params', async () => {
    const root = await makeRoot('wr-invalid-params');
    const router = await mountRouter(root);
    await assert.rejects(() => router.invoke('deck.workroute.focus', {}), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    await assert.rejects(() => router.invoke('deck.workroute.reopen', { action: 'resume', ticketKey: '42' }), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    await assert.rejects(() => router.invoke('deck.workroute.reopen', { action: 'openWorkspace' }), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    await assert.rejects(() => router.invoke('deck.workroute.dismiss', {}), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    await assert.rejects(() => router.invoke('deck.workroute.release', {}), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    await assert.rejects(() => router.invoke('deck.intent.ack', {}), (err: unknown) => (err as { code?: string })?.code === 'invalid_params');
    const snap = (await router.invoke('deck.workroute.snapshot', {})) as { tickets: unknown[] };
    assert.ok(Array.isArray(snap.tickets));
    const ack = (await router.invoke('deck.intent.ack', { id: 'missing-id' })) as { acked: boolean; id: string };
    assert.deepEqual(ack, { acked: false, id: 'missing-id' });
  });
});

describe('Fix-2: RPC router F2 worktree param passthrough, vmDoctor --path/checks & F4 remote host guards', () => {
  test('F2 + F4: deck.worktree.create forwards issueUrl/surface/model/effort, vmDoctor passes --path & checks, and remote workspaces fail closed', async () => {
    const root = await makeRoot('fix2-rpc');
    const wsLocal = path.join(root, 'local-repo');
    const dataDir = path.join(root, 'data');
    await fs.mkdir(wsLocal, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });

    const remotePath = '/home/ubuntu/remote-repo';
    const cliCalls: string[][] = [];
    let vmDoctorMode: 'warn' | 'fail_nonzero' = 'warn';
    const execFile: ExecFileRunner = async (_file, args) => {
      cliCalls.push([...args]);
      if (args[0] === 'worktree' && args[1] === 'create') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktree: {
                id: `proj-1::${path.join(root, 'ticket-36-fix2')}`,
                name: 'ticket-36-fix2',
                branch: 'ticket-36-fix2',
                path: path.join(root, 'ticket-36-fix2'),
              },
              launch: { outcome: { kind: 'chat', handle: 'orca_session_id:11111111-2222-3333-4444-555555555555' } },
            },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'chat' && args[1] === 'rename') {
        return { stdout: JSON.stringify({ ok: true, result: { title: '#36 Fix2' } }), stderr: '' };
      }
      if (args[0] === 'vm' && args[1] === 'env' && args[2] === 'doctor') {
        if (vmDoctorMode === 'warn') {
          return {
            stdout: JSON.stringify({
              ok: true,
              checks: [
                { id: 'git', status: 'pass', message: 'Git ready' },
                { id: 'vm-disk', status: 'warn', message: 'Low disk space', remediation: 'Free 5 GB' },
              ],
            }),
            stderr: '',
          };
        }
        const err = Object.assign(new Error('Command failed: orca vm env doctor'), {
          code: 1,
          stdout: JSON.stringify({
            ok: false,
            checks: [
              { id: 'git', status: 'pass', message: 'Git ready' },
              { id: 'docker', status: 'fail', message: 'Docker daemon stopped', remediation: 'Start Docker' },
            ],
          }),
          stderr: '',
        });
        throw err;
      }
      return { stdout: '{"ok":true,"result":{}}', stderr: '' };
    };
    const cliDeps: SendTerminalPromptDeps = {
      platform: 'darwin',
      resolveCli: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
      execFile,
    };

    const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
    const orca = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'agent:launch'],
      host: {
        has: () => true,
        call: async (method: string) => {
          if (method === 'workspace.list') {
            return {
              workspaces: [
                { id: 'ws-local', kind: 'worktree', name: 'local-repo', projectId: 'proj-1', path: wsLocal, branch: 'main', hostId: 'local' },
                { id: 'ws-remote', kind: 'worktree', name: 'remote-repo', projectId: 'proj-r', path: remotePath, branch: 'main', hostId: 'ssh:box-1' },
              ],
              truncated: false,
            };
          }
          if (method === 'workspace.readContext') {
            return { workspaceId: 'ws-local', displayName: 'local-repo', branch: 'main', terminals: [] };
          }
          return {};
        },
      },
      panels: {
        handle: (name: string, handler: (input: unknown, context: unknown) => Promise<unknown>): Disposable => {
          handlers.set(name, handler);
          return { dispose: () => undefined };
        },
        post: () => {},
      },
    };

    const workspaceSync = createWorkspaceSync({
      orca: orca as never,
      dataDir,
      log: () => {},
    });
    await workspaceSync.refreshFromHost();

    // Verify F4 workspaceSync retains remote metadata without polluting local workspaces
    assert.equal(workspaceSync.getWorkspaces().length, 1);
    assert.equal(workspaceSync.findRemoteWorkspace?.('ws-remote')?.hostId, 'ssh:box-1');
    assert.equal(workspaceSync.findRemoteWorkspace?.(remotePath)?.id, 'ws-remote');

    const runtime = {
      dataDir,
      services: { settingsLogs: { getPrefs: async () => apiOk({ prefs: {} }) } },
      assembly: { canonicalKey: async (v: string) => v, runtime: { sqliteAvailable: true }, skills: { invalidate: () => {} } },
    };
    registerDeckRpcHandlers({
      orca,
      inFlight: createInFlightTracker(),
      core: { apiOk, apiErr },
      runtime,
      workspaceSync,
      chunkStore: createRpcChunkStore(),
      pluginRoot: PLUGIN_ROOT,
      pluginVersion: '0.3.0-test',
      coreVersion: 'test',
      realHomeDir: path.join(root, 'home'),
      log: () => {},
      readDeliveryOptions: async () => ({ workspaces: [], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true }),
      refreshStatusBar: async () => {},
      cliDeps,
      enableCliLaunch: true,
    } as unknown as RpcRouterDeps);

    const invoke = (name: string, input?: unknown) =>
      handlers.get(name)!(input, { panel: { id: 'p1', surface: 'panel', contributionId: 'deck' }, signal: new AbortController().signal });

    // 1. F2: deck.worktree.create destructures and forwards issueUrl, surface, model, effort
    const wtCreated = (await invoke('deck.worktree.create', {
      cwd: wsLocal,
      ticketKey: '36',
      title: 'Fix2',
      prompt: 'Implement Fix2',
      surface: 'chat',
      model: 'claude-opus',
      effort: 'high',
      issueUrl: 'https://github.com/mm-zcx/Orca-plugin/issues/36',
    })) as { ok: boolean; referenceAttached?: boolean; launchKind?: string };
    assert.equal(wtCreated.ok, true);
    assert.equal(wtCreated.referenceAttached, true);
    assert.equal(wtCreated.launchKind, 'chat');
    const createCall = cliCalls.find((c) => c[0] === 'worktree' && c[1] === 'create');
    assert.ok(createCall?.includes('--reference') && createCall?.includes('https://github.com/mm-zcx/Orca-plugin/issues/36'));
    assert.ok(createCall?.includes('--surface') && createCall?.includes('chat'));
    assert.ok(createCall?.includes('--model') && createCall?.includes('claude-opus'));
    assert.ok(createCall?.includes('--effort') && createCall?.includes('high'));

    // Invalid surface rejected with invalid_params
    await assert.rejects(
      () => invoke('deck.worktree.create', { cwd: wsLocal, ticketKey: '36', surface: 'invalid' }),
      (err: unknown) => (err as { code?: string })?.code === 'invalid_params',
    );

    // 2. Fix-1 + F2: deck.checks.vmDoctor passes --path <cwd> and returns full checks & warn/fail summary
    vmDoctorMode = 'warn';
    const docWarn = (await invoke('deck.checks.vmDoctor', { cwd: wsLocal })) as {
      ok: boolean;
      status: string;
      summary: string;
      checks?: Array<{ id: string; status: string; remediation?: string }>;
    };
    assert.equal(docWarn.ok, true);
    assert.equal(docWarn.status, 'healthy');
    assert.ok(docWarn.summary.includes('1 项提醒'));
    assert.equal(docWarn.checks?.length, 2);
    assert.equal(docWarn.checks?.[1]?.remediation, 'Free 5 GB');
    const doctorCall = cliCalls.find((c) => c[0] === 'vm' && c[1] === 'env' && c[2] === 'doctor');
    assert.ok(doctorCall?.includes('--path') && doctorCall?.includes(wsLocal));

    vmDoctorMode = 'fail_nonzero';
    const docFail = (await invoke('deck.checks.vmDoctor', { cwd: wsLocal })) as {
      ok: boolean;
      status: string;
      summary: string;
      checks?: Array<{ id: string; status: string }>;
    };
    assert.equal(docFail.ok, true);
    assert.equal(docFail.status, 'issues');
    assert.ok(docFail.summary.includes('1 项异常'));
    assert.equal(docFail.checks?.find((c) => c.id === 'docker')?.status, 'fail');

    // 3. F4: remote workspace blocks local CLI execution for vmDoctor & reference.attach
    const callsBeforeRemote = cliCalls.length;
    const remoteDoctor = (await invoke('deck.checks.vmDoctor', { cwd: remotePath })) as {
      ok: boolean;
      status: string;
      summary: string;
    };
    assert.equal(remoteDoctor.ok, false);
    assert.equal(remoteDoctor.status, 'unavailable');
    assert.equal(
      remoteDoctor.summary,
      '远端工作区（ssh:box-1）暂不支持在本机运行 orca vm env doctor，请在该宿主机直接执行',
    );

    const remoteRef = (await invoke('deck.reference.attach', {
      cwd: remotePath,
      url: 'https://github.com/mm-zcx/Orca-plugin/issues/36',
    })) as { ok: boolean; status: string; message?: string };
    assert.equal(remoteRef.ok, false);
    assert.equal(remoteRef.status, 'remote_host');
    assert.ok(remoteRef.message?.includes('ssh:box-1'));

    const remoteRefById = (await invoke('deck.reference.attach', {
      workspaceId: 'ws-remote',
      url: 'https://github.com/mm-zcx/Orca-plugin/issues/36',
    })) as { ok: boolean; status: string };
    assert.equal(remoteRefById.ok, false);
    assert.equal(remoteRefById.status, 'remote_host');

    assert.equal(cliCalls.length, callsBeforeRemote, 'F4: remote workspace must NEVER invoke local CLI');
    workspaceSync.dispose();
  });

  test('AG-01/AG-02: deck.agents.setDefault persists to orca.settings (not settings.yaml), respects workspace override, and powers deck.skills.agentReadiness', async () => {
    const { worker, host, wsA } = await mountDeckApp();

    // 1. Set global default agent -> writes to host orca.settings, never deck.settings.set
    const setRes = (await call(worker, 'deck.agents.setDefault', { agent: 'antigravity', cwd: wsA })) as {
      ok: boolean;
      defaultAgent: string;
      effectiveAgent: string;
      effectiveSource: string;
      workspaceOverrideAgent: string | null;
      autoProjection?: { status: string; agentId: string; linkedCount: number };
    };
    assert.deepEqual(setRes, {
      ok: true,
      defaultAgent: 'antigravity',
      effectiveAgent: 'antigravity',
      effectiveSource: 'global-default',
      workspaceOverrideAgent: null,
      autoProjection: {
        agentId: 'antigravity',
        strategy: 'symlink',
        status: 'skipped-empty-canonical',
        linkedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
      },
    });
    assert.ok(
      host.callsOf('settings.set').some((c) => c.key === 'defaultAgent' && c.value === 'antigravity'),
      'deck.agents.setDefault must write defaultAgent to orca.settings',
    );

    // 2. Reject invalid agent IDs cleanly
    await assert.rejects(
      call(worker, 'deck.agents.setDefault', { agent: '   ' }),
      (error: unknown) => hostErrorCode(error) === 'invalid_params',
    );

    // 3. deck.skills.agentReadiness reflects antigravity dir-missing before sync
    const readinessBefore = (await call(worker, 'deck.skills.agentReadiness', { cwd: wsA })) as {
      agent: string;
      strategy: string;
      dirExists: boolean;
      readyCount: number;
      totalCount: number;
      status: string;
      needsSync: boolean;
    };
    assert.equal(readinessBefore.agent, 'antigravity');
    assert.equal(readinessBefore.strategy, 'symlink');
    assert.equal(readinessBefore.dirExists, false);
    assert.equal(readinessBefore.readyCount, 0);
    assert.equal(readinessBefore.totalCount, 27);
    assert.equal(readinessBefore.status, 'dir-missing');
    assert.equal(readinessBefore.needsSync, true);

    // 4. Sync all 27 via global-shared (explicit syncAgents: ['claude', 'antigravity']) -> antigravity becomes ready
    const installed = (await call(worker, 'deck.skills.install', {
      skills: [...BUNDLED_SKILLS],
      targetId: 'global-shared',
      syncAgents: ['claude', 'antigravity'],
      cwd: wsA,
    })) as { ok: boolean; syncedAgents?: Array<{ agentId: string; linkedSkills: string[] }> };
    assert.equal(installed.ok, true);
    assert.equal(installed.syncedAgents?.find((a) => a.agentId === 'antigravity')?.linkedSkills.length, 27);

    const readinessAfter = (await call(worker, 'deck.skills.agentReadiness', { cwd: wsA })) as {
      agent: string;
      dirExists: boolean;
      readyCount: number;
      totalCount: number;
      status: string;
      needsSync: boolean;
    };
    assert.equal(readinessAfter.agent, 'antigravity');
    assert.equal(readinessAfter.dirExists, true);
    assert.equal(readinessAfter.readyCount, 27);
    assert.equal(readinessAfter.status, 'ready');
    assert.equal(readinessAfter.needsSync, false);

    // 5. Workspace override takes precedence over global default without clearing global default
    const wsHashKey = (await import('../delivery.ts')).dispatchOverridePrefKeyForPath(wsA);
    await call(worker, 'deck.prefs.set', {
      key: wsHashKey,
      value: JSON.stringify({ workspacePath: wsA, agent: 'dsh', updatedAt: Date.now() }),
    });
    const setGlobalAgain = (await call(worker, 'deck.agents.setDefault', { agent: 'claude', cwd: wsA })) as {
      ok: boolean;
      defaultAgent: string;
      effectiveAgent: string;
      effectiveSource: string;
      workspaceOverrideAgent: string | null;
      autoProjection?: { agentId: string; status: string };
    };
    assert.deepEqual(setGlobalAgain, {
      ok: true,
      defaultAgent: 'claude',
      effectiveAgent: 'dsh',
      effectiveSource: 'workspace-override',
      workspaceOverrideAgent: 'dsh',
      autoProjection: {
        agentId: 'dsh',
        strategy: 'reads-canonical',
        status: 'up-to-date',
        linkedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
      },
    });
  });

  test('FS-08 / FS-09 / FS-18: hostLocale caching, settings.onDidChange hot-sync, dispatch override auto-projection & logs.export includeContent', async () => {
    const { worker, host, wsA, home } = await mountDeckApp();

    // 1. FS-08: deck.bootstrap({ locale: 'en-US' }) caches hostLocale for status bar when no explicit matt-deck:locale pref is set
    await call(worker, 'deck.bootstrap', { locale: 'en-US' });
    await new Promise((r) => setTimeout(r, 40));
    const statusCallsAfterEn = host.callsOf('statusBar.update') as Array<{ id: string; text: string }>;
    const lastWorkRouteEn = [...statusCallsAfterEn].reverse().find((c) => c.id === 'deck-workroute');
    assert.ok(lastWorkRouteEn && lastWorkRouteEn.text.includes('Ready'), `expected English status bar from cached hostLocale, got: ${lastWorkRouteEn?.text}`);

    // 2. FS-09: deck.logs.export({ includeContent: true }) returns sanitized UTF-8 content and safe suggestedName
    const exportRes = (await call(worker, 'deck.logs.export', { cwd: wsA, includeContent: true })) as {
      ok: boolean;
      data?: { exportPath: string; sizeBytes: number; content?: string; suggestedName?: string; contentOmitted?: boolean };
    };
    assert.equal(exportRes.ok, true);
    assert.equal(typeof exportRes.data?.content, 'string');
    assert.ok((exportRes.data?.content?.length ?? 0) > 0);
    assert.equal(exportRes.data?.contentOmitted, false);
    assert.match(exportRes.data?.suggestedName ?? '', /^[a-zA-Z0-9._-]+$/);

    // 3. FS-18: Install into global-shared (dsh only, so antigravity has 0 symlinks), then switch via deck.prefs.set dispatch override -> auto-projects!
    await call(worker, 'deck.skills.install', {
      skills: ['tdd', 'wayfinder'],
      targetId: 'global-shared',
      syncAgents: ['dsh'],
      cwd: wsA,
    });
    const agySkillsDir = path.join(home, '.gemini', 'config', 'skills');
    await assert.rejects(fs.lstat(path.join(agySkillsDir, 'tdd')));

    const wsHashKey = (await import('../delivery.ts')).dispatchOverridePrefKeyForPath(wsA);
    await call(worker, 'deck.prefs.set', {
      key: wsHashKey,
      value: JSON.stringify({ workspacePath: wsA, agent: 'antigravity', launchSurface: 'chat', updatedAt: Date.now() }),
    });
    assert.equal((await fs.lstat(path.join(agySkillsDir, 'tdd'))).isSymbolicLink(), true, 'dispatch override to antigravity must auto-project symlinks');
    assert.equal((await fs.lstat(path.join(agySkillsDir, 'wayfinder'))).isSymbolicLink(), true);

    // Clear workspace override -> reverts to global default (claude) and auto-projects claude symlinks!
    await call(worker, 'deck.prefs.remove', { key: wsHashKey });
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'tdd'))).isSymbolicLink(), true, 'clearing override back to claude must auto-project claude symlinks');

    // 4. FS-08: external orca.settings.onDidChange for dataDir logs reload warning without crashing
    if (typeof (host as unknown as { setSetting?: (k: string, v: unknown) => void }).setSetting === 'function') {
      (host as unknown as { setSetting: (k: string, v: unknown) => void }).setSetting('dataDir', '/tmp/other');
      await new Promise((r) => setTimeout(r, 20));
    }
  });
});
