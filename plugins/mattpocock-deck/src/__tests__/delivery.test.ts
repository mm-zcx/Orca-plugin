import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DeliverFocusResult,
  DeliverSendRequest,
  DeliverSendResult,
  DeliverTargetsData,
  LocalOrcaWorkspace,
} from '../orca-types.ts';
import type { DeliveryHost, DeliveryOptions, DispatchLedgerRecordInput } from '../delivery.ts';
import type { ExecFileOptionsLike, ExecFileRunner } from '../orca-cli.ts';
import {
  classifyPrompt,
  cleanupOldPromptFiles,
  createDeliveryTracker,
  dispatchOverridePrefKeyForPath,
  executeDelivery,
  focusTerminal,
  resolveDeliveryTargets,
} from '../delivery.ts';
import * as workerMod from '../worker.ts';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';

// The manifest's whole capability list: the delivery flow needs nothing else.
const MINIMAL_CAPABILITIES: readonly string[] = ['workspace:read', 'agent:launch', 'terminal:send', 'settings:own'];
const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const DELIVERY_HOST_METHODS: readonly string[] = ['agent.launch', 'terminal.sendText'];
const STARTUP_HOST_METHODS: readonly string[] = ['settings.get', 'statusBar.update', 'terminal.list', 'workspace.list', 'workspace.readContext'];

interface HostCall {
  method: string;
  params: unknown;
}

interface FakeHost extends DeliveryHost {
  readonly calls: HostCall[];
}

interface MountOptions {
  capabilities?: readonly string[];
  settings?: Record<string, string | boolean>;
}

interface DeliverApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  wsA: string;
  wsB: string;
  /** A real local directory that Orca does not list as a workspace. */
  other: string;
}

let roots: string[] = [];
let app: DeliverApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

function fakeHost(offered: readonly string[], answer: (method: string, params: unknown) => unknown = () => ({ terminalId: 'term-new' })): FakeHost {
  const calls: HostCall[] = [];
  const host = {
    has(method: string): boolean {
      return offered.includes(method);
    },
    async call(method: string, params: unknown): Promise<unknown> {
      calls.push({ method, params });
      if (!offered.includes(method)) throw Object.assign(new Error(`${method} is not offered`), { code: 'capability_denied' });
      return answer(method, params);
    },
  };
  return { calls, host: host as unknown as DeliveryHost['host'] };
}

async function makeRoot(label: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-deliver-${label}-`)));
  roots.push(root);
  return root;
}

async function listWorkspaces(root: string): Promise<LocalOrcaWorkspace[]> {
  return (['ws-a', 'ws-b'] as const).map((id) => ({
    id,
    name: id,
    path: path.join(root, id),
    branch: null,
    kind: 'folder' as const,
    projectId: null,
  }));
}

const optionsFor = (workspaces: LocalOrcaWorkspace[], overrides: Partial<DeliveryOptions> = {}): DeliveryOptions => ({
  workspaces,
  defaultAgent: 'claude',
  defaultMode: 'launch',
  defaultAutoEnter: false,
  ...overrides,
});

async function mountDeliverApp(options: MountOptions = {}): Promise<DeliverApp> {
  const root = await makeRoot('app');
  const wsA = path.join(root, 'ws-a');
  const wsB = path.join(root, 'ws-b');
  const other = path.join(root, 'not-a-workspace');
  for (const dir of [wsA, wsB, other]) await fs.mkdir(dir);
  process.env.ORCA_MPD_DATA_DIR = path.join(root, 'data');
  process.env.ORCA_MPD_REAL_HOME = path.join(root, 'home');
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const host = mockHost({
    ...(options.capabilities ? { capabilities: options.capabilities } : {}),
    ...(options.settings ? { settings: options.settings } : {}),
    results: {
      'workspace.readContext': { workspaceId: 'ws-a', branch: 'main', displayName: 'ws-a', terminals: [] },
      'workspace.list': {
        workspaces: (await listWorkspaces(root)).map((workspace) => ({ ...workspace, hostId: 'local' })),
        truncated: false,
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'zsh' }, { id: 'term-2' }], truncated: false },
      'agent.launch': { terminalId: 'term-launched' },
      'terminal.sendText': { accepted: true },
      'agents.list': () => {
        throw new Error('agents.list must not be called: the plugin does not declare agent:read');
      },
    },
  });
  const worker = await mountWorker(workerMod, { host });
  const mounted = { worker, host, root, wsA, wsB, other };
  app = mounted;
  return mounted;
}

const call = (worker: TestWorker, name: string, input?: unknown): Promise<unknown> => {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
};

const send = (worker: TestWorker, request: unknown): Promise<DeliverSendResult> => {
  return call(worker, 'deck.deliver.send', request) as Promise<DeliverSendResult>;
};

const hostErrorCode = (error: unknown): string | undefined => {
  return (error as { code?: string } | null)?.code;
};

const methodsCalled = (host: MockHost): string[] => [...new Set(host.calls.map((entry) => entry.method))].sort();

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
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
  for (const key of ISOLATION_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('delivery: launch', () => {
  test('calls agent.launch with exactly the workspace id, the agent and the text', async () => {
    const root = await makeRoot('launch');
    const [wsA, wsB] = await listWorkspaces(root);
    for (const workspace of [wsA, wsB]) await fs.mkdir(workspace.path);
    const options = optionsFor([wsA, wsB]);
    const text = 'Look at the deck 【…】 and summarise it.\nSecond line 中文 🚀';
    const host = fakeHost(DELIVERY_HOST_METHODS, () => ({ terminalId: 'term-new' }));

    const result: DeliverSendResult = await executeDelivery(
      host,
      { mode: 'launch', cwd: path.join(wsA.path, 'nested', '..'), text, title: 'Panel title', terminalId: 'term-1', enter: true },
      options,
    );
    assert.deepEqual(result, {
      ok: true,
      status: 'sent',
      mode: 'launch',
      transport: 'T1',
      terminalId: 'term-new',
      workspaceId: 'ws-a',
      focused: false,
      focusOutcome: 'unavailable',
    });
    assert.deepEqual(host.calls, [{ method: 'agent.launch', params: { workspaceId: 'ws-a', agent: 'claude', prompt: text } }]);
  });

  test('takes the agent from the request, the configured default, or refuses when there is none', async () => {
    const root = await makeRoot('agent');
    const workspaces = await listWorkspaces(root);
    for (const workspace of workspaces) await fs.mkdir(workspace.path);
    const host = fakeHost(DELIVERY_HOST_METHODS);

    await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-b', agent: '  codex  ', text: 'a' }, optionsFor(workspaces));
    await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-b', agent: '   ', text: 'b' }, optionsFor(workspaces));
    await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-b', text: 'c' }, optionsFor(workspaces, { defaultAgent: ' qwen-code ' }));
    assert.deepEqual(host.calls.map((entry) => entry.params), [
      { workspaceId: 'ws-b', agent: 'codex', prompt: 'a' },
      { workspaceId: 'ws-b', agent: 'claude', prompt: 'b' },
      { workspaceId: 'ws-b', agent: 'qwen-code', prompt: 'c' },
    ]);

    host.calls.length = 0;
    const none = await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-b', text: 'd' }, optionsFor(workspaces, { defaultAgent: '  ' }));
    assert.deepEqual(none, { ok: false, status: 'failed', mode: 'launch', detail: 'no agent configured for launch' });
    assert.deepEqual(host.calls, []);
  });

  test('matches the workspace by its real path and refuses a cwd Orca does not list', async () => {
    const root = await makeRoot('cwd');
    const workspaces = await listWorkspaces(root);
    for (const workspace of workspaces) await fs.mkdir(workspace.path);
    await fs.symlink('ws-a', path.join(root, 'alias-of-a'));
    const host = fakeHost(DELIVERY_HOST_METHODS);

    await executeDelivery(host, { mode: 'launch', cwd: path.join(root, 'alias-of-a'), text: 'via alias' }, optionsFor(workspaces));
    assert.deepEqual(host.calls, [{ method: 'agent.launch', params: { workspaceId: 'ws-a', agent: 'claude', prompt: 'via alias' } }]);

    host.calls.length = 0;
    const listedDir = path.join(root, 'ws-a', 'inner');
    await fs.mkdir(listedDir);
    for (const cwd of [listedDir, path.join(root, 'elsewhere'), '', '   ']) {
      const result = await executeDelivery(host, { mode: 'launch', cwd, text: 'unreachable' }, optionsFor(workspaces));
      assert.deepEqual(result, { ok: false, status: 'failed', mode: 'launch', detail: 'no Orca workspace matches the current cwd' });
    }
    const noCwd = await executeDelivery(host, { mode: 'launch', text: 'unreachable' }, optionsFor(workspaces));
    assert.equal(noCwd.detail, 'no Orca workspace matches the current cwd');
    const noList = await executeDelivery(host, { mode: 'launch', cwd: workspaces[0]?.path, text: 'unreachable' }, optionsFor([]));
    assert.equal(noList.detail, 'no Orca workspace matches the current cwd');
    assert.deepEqual(host.calls, []);
  });

  test('refuses to launch into a workspace id that Orca did not report', async () => {
    const root = await makeRoot('launch-unknown');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch'], () => ({ terminalId: 'term-launched' }));
    const expected = { ok: false, status: 'failed', mode: 'launch', detail: 'workspaceId does not match any known Orca workspace' };

    for (const workspaceId of ['ws-other', 'WS-A']) {
      assert.deepEqual(await executeDelivery(host, { mode: 'launch', workspaceId, text: 'launch', cwd: workspaces[0]?.path }, optionsFor(workspaces)), expected);
    }
    assert.deepEqual(await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-a', text: 'launch', cwd: workspaces[0]?.path }, optionsFor([])), expected);
    assert.deepEqual(host.calls, []);
    host.calls.length = 0;
    assert.equal((await executeDelivery(host, { mode: 'launch', workspaceId: 'ws-a', text: 'launch' }, optionsFor(workspaces))).ok, true);
    assert.deepEqual(host.calls, [{ method: 'agent.launch', params: { workspaceId: 'ws-a', agent: 'claude', prompt: 'launch' } }]);
  });

  test('reports a failed launch as a result, not an exception', async () => {
    const root = await makeRoot('launch-fail');
    const workspaces = await listWorkspaces(root);
    const options = optionsFor(workspaces);
    const throwing = fakeHost(DELIVERY_HOST_METHODS, () => {
      throw Object.assign(new Error('agent CLI not installed'), { code: 'action_failed' });
    });
    assert.deepEqual(await executeDelivery(throwing, { mode: 'launch', workspaceId: 'ws-a', text: 'x' }, options), {
      ok: false,
      status: 'failed',
      mode: 'launch',
      detail: 'action_failed: agent CLI not installed',
    });
    assert.deepEqual(throwing.calls.map((entry) => entry.method), ['agent.launch']);
  });
});

describe('delivery: existing terminal', () => {
  const LISTED = [{ id: 'term-1', title: 'zsh' }, { id: 'term-2', title: '' }];

  test('lists the target workspace first and calls terminal.sendText with the trimmed terminal id and enter false by default', async () => {
    const root = await makeRoot('type');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['terminal.sendText', 'terminal.list'], (method, params) =>
      method === 'terminal.list' ? { terminals: LISTED, truncated: false } : { accepted: (params as { text: string }).text !== 'reject me' },
    );
    const text = 'Keep this as a draft';
    const target = { cwd: workspaces[0]?.path, workspaceId: 'ws-b' };
    const sendTextCalls = (): unknown[] => host.calls.filter((entry) => entry.method === 'terminal.sendText').map((entry) => entry.params);

    const result: DeliverSendResult = await executeDelivery(host, { mode: 'type', terminalId: '  term-1 ', text, ...target }, optionsFor(workspaces));
    assert.deepEqual(result, {
      ok: true,
      status: 'typed',
      mode: 'type',
      transport: 'T3a',
      terminalId: 'term-1',
      workspaceId: 'ws-b',
      focused: false,
      focusOutcome: 'unavailable',
    });
    assert.deepEqual(host.calls, [
      { method: 'terminal.list', params: { workspaceId: 'ws-b' } },
      { method: 'terminal.sendText', params: { terminalId: 'term-1', text, enter: false } },
    ]);

    host.calls.length = 0;
    await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text, enter: true, ...target }, optionsFor(workspaces, { defaultAutoEnter: false }));
    await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text, ...target }, optionsFor(workspaces, { defaultAutoEnter: true }));
    await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text, enter: false, ...target }, optionsFor(workspaces, { defaultAutoEnter: true }));
    await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text, enter: false, agent: 'codex', workspaceId: 'ws-a' }, optionsFor(workspaces, { defaultAutoEnter: true }));
    assert.deepEqual(sendTextCalls(), [
      { terminalId: 'term-1', text, enter: true },
      { terminalId: 'term-1', text, enter: true },
      { terminalId: 'term-1', text, enter: false },
      { terminalId: 'term-1', text, enter: false },
    ]);

    host.calls.length = 0;
    // The directory alone is enough: it names workspace ws-a, which lists term-1.
    assert.deepEqual(await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text: 'via cwd', cwd: workspaces[0]?.path }, optionsFor(workspaces)), {
      ok: true,
      status: 'typed',
      mode: 'type',
      transport: 'T3a',
      terminalId: 'term-1',
      workspaceId: 'ws-a',
      focused: false,
      focusOutcome: 'unavailable',
    });
    assert.deepEqual(host.calls, [
      { method: 'terminal.list', params: { workspaceId: 'ws-a' } },
      { method: 'terminal.sendText', params: { terminalId: 'term-1', text: 'via cwd', enter: false } },
    ]);

    host.calls.length = 0;
    assert.deepEqual(await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text: 'reject me', ...target }, optionsFor(workspaces)), {
      ok: false,
      status: 'failed',
      mode: 'type',
      detail: 'terminal term-1 did not accept the text',
    });
  });

  test('refuses a terminal that the target workspace did not list', async () => {
    const root = await makeRoot('type-foreign');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['terminal.sendText', 'terminal.list'], () => ({ terminals: LISTED, truncated: false }));
    const target = { cwd: workspaces[0]?.path, workspaceId: 'ws-b' };
    const options = optionsFor(workspaces);

    for (const terminalId of ['term-9', 'term-10']) {
      assert.deepEqual(await executeDelivery(host, { mode: 'type', terminalId, text: 'inject', ...target }, options), {
        ok: false,
        status: 'failed',
        mode: 'type',
        detail: 'terminalId does not belong to the target Orca workspace',
      });
    }
    assert.deepEqual(host.calls, [1, 2].map(() => ({ method: 'terminal.list', params: { workspaceId: 'ws-b' } })));
  });

  test('refuses to type when no known Orca workspace is named', async () => {
    const root = await makeRoot('type-unmatched');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['terminal.sendText', 'terminal.list'], () => ({ terminals: LISTED, truncated: false }));
    const options = optionsFor(workspaces);
    const text = 'inject';

    const requests: unknown[] = [
      { mode: 'type', terminalId: 'term-1', text },
      { mode: 'type', terminalId: 'term-1', text, cwd: path.join(root, 'not-a-workspace') },
      { mode: 'type', terminalId: 'term-1', text, workspaceId: 'ws-other', cwd: workspaces[0]?.path },
    ];
    for (const request of requests) {
      assert.deepEqual(await executeDelivery(host, request as DeliverSendRequest, options), {
        ok: false,
        status: 'failed',
        mode: 'type',
        detail: 'no Orca workspace matches the target terminal',
      });
    }
    // Even a matching directory does not help once Orca has reported no workspaces at all.
    assert.deepEqual(await executeDelivery(host, { mode: 'type', terminalId: 'term-1', text, cwd: workspaces[0]?.path }, optionsFor([])), {
      ok: false,
      status: 'failed',
      mode: 'type',
      detail: 'no Orca workspace matches the target terminal',
    });
    assert.deepEqual(host.calls, []);
  });

  test('refuses to type when terminal.list cannot confirm ownership', async () => {
    const root = await makeRoot('type-unverifiable');
    const workspaces = await listWorkspaces(root);
    const target = { cwd: workspaces[0]?.path, workspaceId: 'ws-a' };
    const text = 'inject';
    const expected = { ok: false, status: 'failed', mode: 'type', detail: 'terminal.list is not available to verify terminal ownership' };

    const withoutList = fakeHost(['terminal.sendText'], () => ({ accepted: true }));
    assert.deepEqual(await executeDelivery(withoutList, { mode: 'type', terminalId: 'term-1', text, ...target }, optionsFor(workspaces)), expected);
    assert.deepEqual(withoutList.calls, []);

    const brokenList = fakeHost(['terminal.sendText', 'terminal.list'], () => {
      throw Object.assign(new Error('terminal host gone'), { code: 'action_failed' });
    });
    assert.equal((await executeDelivery(brokenList, { mode: 'type', terminalId: 'term-1', text, ...target }, optionsFor(workspaces))).ok, false);
    assert.deepEqual(brokenList.calls.map((entry) => entry.method), ['terminal.list']);

    const malformedList = fakeHost(['terminal.sendText', 'terminal.list'], () => ({ terminals: 'not-a-list' as unknown as object[] }));
    assert.equal((await executeDelivery(malformedList, { mode: 'type', terminalId: 'term-1', text, ...target }, optionsFor(workspaces))).detail, 'terminalId does not belong to the target Orca workspace');
    assert.deepEqual(malformedList.calls.map((entry) => entry.method), ['terminal.list']);
  });
});
describe('delivery: targets', () => {
  test('resolves targets with terminal.list alone', async () => {
    const root = await makeRoot('targets');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.list'], () => ({
      terminals: [{ id: 'term-1', title: 'zsh' }, { id: 'term-2' }],
      truncated: false,
    }));

    const targets: DeliverTargetsData = await resolveDeliveryTargets(host, { ...optionsFor(workspaces), cwd: workspaces[0]?.path });
    assert.deepEqual(targets, {
      cwd: workspaces[0]?.path,
      workspaceId: 'ws-a',
      modes: ['launch', 'type'],
      defaultMode: 'launch',
      deliveryMode: 'new-terminal',
      defaultAgent: 'claude',
      defaultAutoEnter: false,
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      worktreesByTicket: {},
      existingWorktreeNames: [],
      terminals: [{ id: 'term-1', title: 'zsh' }, { id: 'term-2', title: '' }],
    });
    assert.deepEqual(host.calls, [{ method: 'terminal.list', params: { workspaceId: 'ws-a' } }]);
  });

  test('offers only the modes the host has, and falls back to the first one offered', async () => {
    const root = await makeRoot('modes');
    const workspaces = await listWorkspaces(root);
    const cwd = workspaces[0]?.path;
    const launchOnly = fakeHost(['agent.launch']);
    const launchTargets = await resolveDeliveryTargets(launchOnly, { ...optionsFor(workspaces, { defaultMode: 'type' }), cwd });
    assert.deepEqual([launchTargets.modes, launchTargets.defaultMode, launchTargets.terminals], [['launch'], 'launch', []]);
    assert.deepEqual(launchOnly.calls, []);

    const typeOnly = fakeHost(['terminal.sendText']);
    const typeTargets = await resolveDeliveryTargets(typeOnly, { ...optionsFor(workspaces), cwd });
    assert.deepEqual([typeTargets.modes, typeTargets.defaultMode, typeTargets.terminals], [['type'], 'type', []]);

    const none = fakeHost([]);
    const noModes = await resolveDeliveryTargets(none, { ...optionsFor(workspaces), cwd });
    assert.deepEqual([noModes.workspaceId, noModes.modes, noModes.defaultMode, noModes.terminals], ['ws-a', [], 'launch', []]);
  });

  test('lists no terminals when the cwd is not an Orca workspace, or the listing fails', async () => {
    const root = await makeRoot('targets-none');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.list'], () => {
      throw Object.assign(new Error('no such workspace'), { code: 'not_permitted' });
    });
    const expected = { workspaceId: 'ws-a', modes: ['launch', 'type'], terminals: [] };

    const failing = await resolveDeliveryTargets(host, { ...optionsFor(workspaces), cwd: workspaces[0]?.path });
    assert.deepEqual([failing.workspaceId, failing.modes, failing.terminals], [expected.workspaceId, expected.modes, expected.terminals]);

    host.calls.length = 0;
    for (const cwd of [path.join(root, 'elsewhere'), '   ']) {
      const targets = await resolveDeliveryTargets(host, { ...optionsFor(workspaces), cwd });
      assert.deepEqual(targets, { cwd: cwd.trim() ? path.resolve(cwd) : null, workspaceId: null, modes: [], defaultMode: 'launch', deliveryMode: 'new-terminal', defaultAgent: 'claude', defaultAutoEnter: false, isGitProject: false, projectId: null, concurrentWorktrees: 0, worktreesByTicket: {}, existingWorktreeNames: [], terminals: [] });
    }
    const noCwd = await resolveDeliveryTargets(host, { ...optionsFor(workspaces), cwd: null });
    assert.equal(noCwd.cwd, null);
    assert.deepEqual(host.calls, []);
  });
});

describe('delivery: refusals', () => {
  test('fails gracefully when a capability is missing', async () => {
    const workspaces: LocalOrcaWorkspace[] = [{ id: 'ws-a', name: 'ws-a', path: '/nowhere/ws-a', branch: null, kind: 'folder', projectId: null }];
    const none = fakeHost([]);
    assert.deepEqual(await executeDelivery(none, { mode: 'launch', workspaceId: 'ws-a', text: 'x' }, optionsFor(workspaces)), { ok: false, status: 'failed', mode: 'launch', detail: 'agent.launch is not available' });
    assert.deepEqual(await executeDelivery(none, { mode: 'type', terminalId: 'term-1', text: 'x' }, optionsFor(workspaces)), { ok: false, status: 'failed', mode: 'type', detail: 'terminal.sendText is not available' });
    assert.deepEqual(none.calls, []);

    const denied = fakeHost([...DELIVERY_HOST_METHODS, 'terminal.list'], (method) => {
      if (method === 'terminal.list') return { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false };
      throw Object.assign(new Error('the person declined'), { code: 'not_permitted' });
    });
    const launch = await executeDelivery(denied, { mode: 'launch', workspaceId: 'ws-a', text: 'x' }, optionsFor(workspaces));
    const typed = await executeDelivery(denied, { mode: 'type', workspaceId: 'ws-a', terminalId: 'term-1', text: 'x' }, optionsFor(workspaces));
    assert.deepEqual([launch.ok, launch.status, launch.detail], [false, 'failed', 'not_permitted: the person declined']);
    assert.deepEqual([typed.ok, typed.status, typed.detail], [false, 'failed', 'not_permitted: the person declined']);
    assert.deepEqual(denied.calls.map((entry) => entry.method), ['agent.launch', 'terminal.list', 'terminal.sendText']);
  });

  test('rejects an unknown mode, empty text and a missing terminal id before any host call', async () => {
    const workspaces: LocalOrcaWorkspace[] = [{ id: 'ws-a', name: 'ws-a', path: '/nowhere/ws-a', branch: null, kind: 'folder', projectId: null }];
    const options = optionsFor(workspaces);
    const host = fakeHost(DELIVERY_HOST_METHODS);
    const cases: ReadonlyArray<[string, unknown, RegExp]> = [
      ['unknown mode', { mode: 'sms', text: 'hi' }, /mode must be "launch" or "type"/],
      ['missing mode', { text: 'hi' }, /mode must be "launch" or "type"/],
      ['uppercase mode', { mode: 'Launch', text: 'hi' }, /mode must be "launch" or "type"/],
      ['empty text', { mode: 'launch', workspaceId: 'ws-a', text: '' }, /text must be a non-empty string/],
      ['blank text', { mode: 'launch', workspaceId: 'ws-a', text: ' \n\t ' }, /text must be a non-empty string/],
      ['missing text', { mode: 'type', terminalId: 'term-1' }, /text must be a non-empty string/],
      ['non-string text', { mode: 'launch', text: 42 }, /text must be a non-empty string/],
      ['missing terminalId', { mode: 'type', text: 'hi' }, /terminalId is required for mode "type"/],
      ['blank terminalId', { mode: 'type', text: 'hi', terminalId: '   ' }, /terminalId is required for mode "type"/],
      ['non-string terminalId', { mode: 'type', text: 'hi', terminalId: 7 }, /terminalId must be a string/],
      ['non-string cwd', { mode: 'launch', workspaceId: 'ws-a', text: 'hi', cwd: 5 }, /cwd must be a string/],
      ['non-string workspaceId', { mode: 'launch', workspaceId: 5, text: 'hi' }, /workspaceId must be a string/],
      ['non-string agent', { mode: 'launch', workspaceId: 'ws-a', text: 'hi', agent: ['codex'] }, /agent must be a string/],
      ['non-boolean enter', { mode: 'type', terminalId: 'term-1', text: 'hi', enter: 'yes' }, /enter must be a boolean/],
      ['not a request', 'launch', /mode must be "launch" or "type"/],
      ['null request', null, /mode must be "launch" or "type"/],
    ];
    for (const [label, request, expected] of cases) {
      await assert.rejects(
        executeDelivery(host, request as DeliverSendRequest, options),
        (error: unknown) => (expected.test(error instanceof Error ? error.message : String(error)) && (error as { code?: string }).code === 'invalid_params') || assert.fail(label),
      );
    }
    assert.deepEqual(host.calls, []);
  });
});

describe('delivery: through the worker', () => {
  test('launch mode reaches agent.launch with the confirmed request and nothing is refused', async () => {
    const { worker, host, wsA } = await mountDeliverApp();
    const text = 'Summarise the open tickets';

    const result = await send(worker, { mode: 'launch', cwd: wsA, workspaceId: 'ws-a', text, title: 'Shown in the panel only' });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'sent');
    assert.equal(result.mode, 'launch');
    assert.equal(result.transport, 'T1');
    assert.equal(result.terminalId, 'term-launched');
    assert.equal(result.focused, true);
    assert.equal(result.focusOutcome, 'focused');
    assert.deepEqual(host.callsOf('agent.launch'), [{ workspaceId: 'ws-a', agent: 'claude', prompt: text }]);
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-launched' }]);
    assert.equal(host.callsOf('terminal.sendText').length, 0);

    const chosen = await send(worker, { mode: 'launch', workspaceId: 'ws-b', agent: 'codex', text: 'And now in the other workspace' });
    assert.equal(chosen.ok, true);
    assert.equal(chosen.terminalId, 'term-launched');
    assert.deepEqual(host.callsOf('agent.launch')[1], { workspaceId: 'ws-b', agent: 'codex', prompt: 'And now in the other workspace' });

    assert.equal(host.callsOf('agent.launch').length, 2);
    assert.equal(host.callsOf('terminal.focus').length, 2);

    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });

  test('type mode reaches terminal.sendText and presses Enter only when asked', async () => {
    const { worker, host, wsB } = await mountDeliverApp();
    const text = 'Keep this as a draft';

    // v0.2: `enter` omitted follows deliveryAutoEnter, whose manifest default is now true (spec §3.7).
    const drafted = await send(worker, { mode: 'type', cwd: wsB, workspaceId: 'ws-b', terminalId: 'term-1', text, enter: false });
    assert.equal(drafted.ok, true);
    assert.equal(drafted.status, 'typed');
    assert.equal(drafted.mode, 'type');
    assert.equal(drafted.transport, 'T3a');
    assert.equal(drafted.terminalId, 'term-1');
    assert.equal(drafted.focused, true);
    assert.deepEqual(host.callsOf('terminal.sendText'), [{ terminalId: 'term-1', text, enter: false }]);
    assert.equal(host.callsOf('agent.launch').length, 0);

    const byDefault = await send(worker, { mode: 'type', cwd: wsB, terminalId: 'term-1', text: 'submitted by default', enter: undefined });
    assert.equal(byDefault.ok, true);
    assert.equal(byDefault.terminalId, 'term-1');
    assert.deepEqual(host.callsOf('terminal.sendText')[1], { terminalId: 'term-1', text: 'submitted by default', enter: true });

    const submitted = await send(worker, { mode: 'type', cwd: wsB, terminalId: ' term-2 ', text: 'Run it now', enter: true });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.terminalId, 'term-2');
    assert.deepEqual(host.callsOf('terminal.sendText')[2], { terminalId: 'term-2', text: 'Run it now', enter: true });
    assert.equal(host.callsOf('agent.launch').length, 0);

    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });

  test('the delivery settings decide the default agent, mode and Enter', async () => {
    const { worker, host, wsA } = await mountDeliverApp({ settings: { defaultAgent: 'codex', defaultDeliveryMode: 'type', deliveryAutoEnter: true } });
    const terminals = [{ id: 'term-1', title: 'zsh' }, { id: 'term-2', title: '' }];

    const targets = (await call(worker, 'deck.deliver.targets')) as DeliverTargetsData;
    // The v0.1 value 'type' is read as the v0.2 value 'auto' and surfaces to the panel as deliveryMode (spec §8.2).
    assert.deepEqual(targets, {
      cwd: wsA,
      workspaceId: 'ws-a',
      modes: ['launch', 'type'],
      defaultMode: 'type',
      deliveryMode: 'auto',
      defaultAgent: 'codex',
      defaultAutoEnter: true,
      launchSurface: 'auto',
      notificationsEnabled: true,
      autoFocus: true,
      idleTerminals: [],
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      worktreesByTicket: {},
      existingWorktreeNames: [],
      terminals,
    });
    const bootstrap = (await call(worker, 'deck.bootstrap')) as { delivery: DeliverTargetsData };
    assert.deepEqual(bootstrap.delivery, targets);

    const typed = await send(worker, { mode: 'type', workspaceId: 'ws-a', terminalId: 'term-1', text: 'submitted by default' });
    assert.equal(typed.ok, true);
    assert.deepEqual(host.callsOf('terminal.sendText'), [{ terminalId: 'term-1', text: 'submitted by default', enter: true }]);
    const launched = await send(worker, { mode: 'launch', workspaceId: 'ws-a', text: 'launched' });
    assert.equal(launched.ok, true);
    assert.deepEqual(host.callsOf('agent.launch'), [{ workspaceId: 'ws-a', agent: 'codex', prompt: 'launched' }]);
    assert.equal(worker.refusals.length, 0);
  });

  test('unknown or empty delivery settings fall back to the v0.2 defaults and are not written back', async () => {
    const { worker, host, wsA } = await mountDeliverApp({ settings: { defaultAgent: '', defaultDeliveryMode: 'teleport', deliveryAutoEnter: 'yes' } });

    const targets = (await call(worker, 'deck.deliver.targets')) as DeliverTargetsData;
    assert.deepEqual([targets.defaultMode, targets.deliveryMode, targets.defaultAgent, targets.defaultAutoEnter, targets.autoFocus], ['type', 'auto', 'claude', true, true]);
    assert.deepEqual(host.callsOf('settings.set'), []);
    await send(worker, { mode: 'launch', workspaceId: 'ws-a', text: 'defaults' });
    assert.deepEqual(host.callsOf('agent.launch'), [{ workspaceId: 'ws-a', agent: 'claude', prompt: 'defaults' }]);
    assert.equal(host.data().settings.defaultDeliveryMode, 'teleport');
  });

  test('targets come from terminal.list alone under the four declared capabilities', async () => {
    const { worker, host, wsA, wsB, other } = await mountDeliverApp({ capabilities: MINIMAL_CAPABILITIES });
    const terminals = [{ id: 'term-1', title: 'zsh' }, { id: 'term-2', title: '' }];

    const focused = (await call(worker, 'deck.deliver.targets')) as DeliverTargetsData;
    assert.deepEqual(focused, {
      cwd: wsA,
      workspaceId: 'ws-a',
      modes: ['launch', 'type'],
      defaultMode: 'type',
      deliveryMode: 'auto',
      defaultAgent: 'claude',
      defaultAutoEnter: true,
      launchSurface: 'auto',
      notificationsEnabled: true,
      autoFocus: true,
      idleTerminals: [],
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      worktreesByTicket: {},
      existingWorktreeNames: [],
      terminals,
    });
    const second = (await call(worker, 'deck.deliver.targets', { cwd: wsB })) as DeliverTargetsData;
    assert.deepEqual([second.cwd, second.workspaceId, second.terminals], [wsB, 'ws-b', terminals]);
    const outside = (await call(worker, 'deck.deliver.targets', { cwd: other })) as DeliverTargetsData;
    // With no mode on offer the panel mode keeps its v0.1 fallback; the migrated setting value still travels along.
    assert.deepEqual(outside, {
      cwd: other,
      workspaceId: null,
      modes: [],
      defaultMode: 'launch',
      deliveryMode: 'auto',
      defaultAgent: 'claude',
      defaultAutoEnter: true,
      launchSurface: 'auto',
      notificationsEnabled: true,
      autoFocus: true,
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      worktreesByTicket: {},
      existingWorktreeNames: [],
      terminals: [],
    });

    assert.deepEqual(host.callsOf('terminal.list'), [{ workspaceId: 'ws-a' }, { workspaceId: 'ws-b' }]);
    assert.equal(host.callsOf('agents.list').length, 0);
    assert.deepEqual(methodsCalled(host), [...new Set([...STARTUP_HOST_METHODS, 'terminal.list'])].sort());
    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });

  test('starting the worker, bootstrapping and reading never sends anything to an agent or a terminal', async () => {
    const { worker, host, wsA, wsB, other } = await mountDeliverApp();
    const reads: ReadonlyArray<[string, unknown]> = [
      ['deck.bootstrap', undefined],
      ['deck.deliver.targets', undefined],
      ['deck.deliver.targets', { cwd: wsB }],
      ['deck.deliver.targets', { cwd: other }],
      ['deck.health', undefined],
      ['deck.settings.get', undefined],
      ['deck.prefs.get', undefined],
      ['deck.logs.status', undefined],
      ['deck.notifications.list', undefined],
      ['deck.tickets.workRoute', { cwd: wsA }],
      ['deck.checks.list', { cwd: wsA }],
      ['deck.skills.list', { cwd: wsA }],
      ['deck.skills.targets', { cwd: wsA }],
      ['deck.skills.readDoc', { skillName: 'tdd', lang: 'both' }],
      ['deck.snapshot.read', { cwd: wsA }],
      ['deck.snapshot.changes', { cwd: wsA, sinceRev: 0, _backgroundPoll: true }],
      ['deck.tickets.detail', { cwd: wsA, key: '00' }],
      ['deck.workspace.list', { workspaceUris: [wsB] }],
      ['deck.workspace.detect', { cwd: wsA }],
    ];
    for (const [name, input] of reads) await call(worker, name, input);

    for (const method of DELIVERY_HOST_METHODS) assert.equal(host.callsOf(method).length, 0, method);
    assert.deepEqual(methodsCalled(host), [...new Set([...STARTUP_HOST_METHODS, 'agents.list'])].sort());
    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });

  test('invalid delivery input is refused with invalid_params before any host call', async () => {
    const { worker, host } = await mountDeliverApp();
    const cases: ReadonlyArray<[string, unknown, RegExp]> = [
      ['unknown mode', { mode: 'sms', workspaceId: 'ws-a', text: 'hi' }, /mode must be "launch" or "type"/],
      ['empty text', { mode: 'launch', workspaceId: 'ws-a', text: '   ' }, /text must be a non-empty string/],
      ['missing terminalId', { mode: 'type', text: 'hi' }, /terminalId is required for mode "type"/],
      ['blank terminalId', { mode: 'type', text: 'hi', terminalId: ' ' }, /terminalId is required for mode "type"/],
    ];
    for (const [label, request, expected] of cases) {
      await assert.rejects(send(worker, request), (error: unknown) => (hostErrorCode(error) === 'invalid_params' && expected.test((error as Error).message)) || assert.fail(label));
    }
    for (const method of DELIVERY_HOST_METHODS) assert.equal(host.callsOf(method).length, 0, method);
  });
  test('launch finds the Orca workspace from cwd when the request has no workspaceId', async () => {
    const { worker, host, wsA } = await mountDeliverApp();
    const result = await send(worker, { mode: 'launch', cwd: wsA, text: 'hello' });
    assert.deepEqual(host.callsOf('agent.launch'), [{ workspaceId: 'ws-a', agent: 'claude', prompt: 'hello' }]);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'sent');
    assert.equal(result.mode, 'launch');
    assert.equal(result.terminalId, 'term-launched');
    assert.equal(result.focused, true);
    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });
});

describe('delivery: classifyPrompt (Spec §4.1 / M1 / M2)', () => {
  test('kills M1 (3,000-char single-line false) and M2 (【…】 false) and flags control chars / cap / trailing colon', () => {
    assert.deepEqual(classifyPrompt('/code-review'), {
      singleLine: true,
      length: 12,
      hasPlaceholder: false,
      needsInput: false,
      hasControlChars: false,
      overHostCap: false,
      safeForSendText: true,
    });
    // M1: 3,000-char single-line MUST be false (cap 2,048)
    const longSingle = classifyPrompt('x'.repeat(3_000));
    assert.equal(longSingle.singleLine, true);
    assert.equal(longSingle.overHostCap, false);
    assert.equal(longSingle.safeForSendText, false);
    assert.equal(classifyPrompt('x'.repeat(2_048)).safeForSendText, true);
    assert.equal(classifyPrompt('x'.repeat(2_049)).safeForSendText, false);

    // M2: 【…】 single-line MUST be false & needsInput === true
    const bracket = classifyPrompt('请排查 【这里填错误】');
    assert.equal(bracket.hasPlaceholder, true);
    assert.equal(bracket.needsInput, true);
    assert.equal(bracket.safeForSendText, false);

    // [在此填写 and trailing colon
    assert.equal(classifyPrompt('背景：[在此填写]').hasPlaceholder, true);
    assert.equal(classifyPrompt('请补充描述： ').needsInput, true);
    assert.equal(classifyPrompt('Add context:').needsInput, true);

    // Control chars & >4096
    assert.equal(classifyPrompt('abc\x1bdef').hasControlChars, true);
    assert.equal(classifyPrompt('abc\x1bdef').safeForSendText, false);
    assert.equal(classifyPrompt('z'.repeat(4_097)).overHostCap, true);
  });
});

describe('delivery: Quick Dispatch DTR, autoFocus (M11), busy guard (M12), overflow & focus (§4.2–§4.9)', () => {
  test('autoFocus=true invokes agent.launch immediately followed by terminal.focus; autoFocus=false makes ZERO terminal.focus calls (M11)', async () => {
    const root = await makeRoot('autofocus');
    const workspaces = await listWorkspaces(root);
    for (const ws of workspaces) await fs.mkdir(ws.path);
    const host = fakeHost(['agent.launch', 'terminal.focus'], (method) => (
      method === 'agent.launch' ? { terminalId: 'term-t1' } : { focused: true }
    ));

    const focused = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: 'Line 1\nLine 2' },
      optionsFor(workspaces, { dispatchAutoFocus: true }),
    );
    assert.equal(focused.ok, true);
    assert.equal(focused.transport, 'T1');
    assert.equal(focused.focused, true);
    assert.equal(focused.focusOutcome, 'focused');
    assert.deepEqual(host.calls, [
      { method: 'agent.launch', params: { workspaceId: 'ws-a', agent: 'claude', prompt: 'Line 1\nLine 2' } },
      { method: 'terminal.focus', params: { terminalId: 'term-t1' } },
    ]);

    // M11: autoFocus=false (via global setting & via per-request override) → ZERO terminal.focus calls
    host.calls.length = 0;
    const noFocusGlobal = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: 'Line 1\nLine 2' },
      optionsFor(workspaces, { dispatchAutoFocus: false }),
    );
    assert.equal(noFocusGlobal.ok, true);
    assert.deepEqual(host.calls.map((c) => c.method), ['agent.launch']);

    host.calls.length = 0;
    const noFocusReq = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: 'Line 1\nLine 2', autoFocus: false },
      optionsFor(workspaces, { dispatchAutoFocus: true }),
    );
    assert.equal(noFocusReq.ok, true);
    assert.deepEqual(host.calls.map((c) => c.method), ['agent.launch']);
  });

  test('DTR Step 0 blocks needsInput prompts and returns confirmRequired with zero host calls', async () => {
    const root = await makeRoot('step0');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.focus']);

    const res = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: '请分析 【贴上日志】' },
      optionsFor(workspaces),
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 'confirm_required');
    assert.equal(res.confirmRequired, true);
    assert.equal(res.confirmReason, 'needs_input');
    assert.deepEqual(host.calls, []);
  });

  test('DTR Step 1 (M12): working/blocked live bound terminal ONLY calls terminal.focus and NEVER sends', async () => {
    const root = await makeRoot('m12');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.focus'], () => ({ focused: true }));

    for (const busyState of ['working', 'blocked'] as const) {
      host.calls.length = 0;
      const res = await executeDelivery(
        host,
        { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: '推进 #42\n继续实现' },
        optionsFor(workspaces, {
          focusedWorkspaceId: 'ws-a',
          getTicketLiveBinding: async () => ({
            ticketKey: '42',
            state: busyState,
            terminalId: 'term-busy',
            workspaceId: 'ws-a',
            since: 1000,
          }),
        }),
      );
      assert.equal(res.ok, true);
      assert.equal(res.status, 'jumped_busy');
      assert.equal(res.jumpedBusy, true);
      assert.equal(res.busyTicketKey, '42');
      assert.equal(res.busyState, busyState);
      assert.equal(res.focused, true);
      assert.deepEqual(host.calls, [{ method: 'terminal.focus', params: { terminalId: 'term-busy' } }]);
    }
  });

  test('DTR Step 1 waiting/done: single-line focused uses T3a + focus; multiline & non-focused use T3b relay with exact argv, autoFocus, and WorkRoute ledger', async () => {
    const root = await makeRoot('step1-idle');
    const workspaces = await listWorkspaces(root);
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.focus'], (method) => (
      method === 'terminal.sendText' ? { accepted: true } : { focused: true }
    ));

    const single = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: '/code-review' },
      optionsFor(workspaces, {
        focusedWorkspaceId: 'ws-a',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'waiting',
          terminalId: 'term-idle',
          workspaceId: 'ws-a',
          since: 1000,
        }),
      }),
    );
    assert.equal(single.ok, true);
    assert.equal(single.transport, 'T3a');
    assert.equal(single.terminalId, 'term-idle');
    assert.deepEqual(host.calls, [
      { method: 'terminal.sendText', params: { terminalId: 'term-idle', text: '/code-review', enter: true } },
      { method: 'terminal.focus', params: { terminalId: 'term-idle' } },
    ]);

    // Multi-line prompt on bound idle terminal → T3b CLI relay + terminal.focus + WorkRoute ledger (never raw sendText!)
    host.calls.length = 0;
    const cliCalls: Array<{ file: string; args: readonly string[]; options: ExecFileOptionsLike }> = [];
    const ledgerRecords: DispatchLedgerRecordInput[] = [];
    const fakeExec: ExecFileRunner = async (file, args, options) => {
      cliCalls.push({ file, args: [...args], options: { ...options } });
      return { stdout: JSON.stringify({ ok: true, terminalId: 'term-idle' }), stderr: '' };
    };

    const multi = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: 'Line 1\nLine 2\n补充上下文' },
      optionsFor(workspaces, {
        focusedWorkspaceId: 'ws-a',
        dispatchAutoFocus: true,
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'done',
          terminalId: 'term-idle',
          workspaceId: 'ws-a',
          since: 1000,
        }),
        recordDispatch: async (entry) => {
          ledgerRecords.push(entry);
        },
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: fakeExec,
        },
      }),
    );
    assert.equal(multi.ok, true);
    assert.equal(multi.status, 'typed');
    assert.equal(multi.mode, 'type');
    assert.equal(multi.transport, 'T3b');
    assert.equal(multi.terminalId, 'term-idle');
    assert.equal(multi.focused, true);
    assert.equal(cliCalls.length, 1);
    assert.equal(cliCalls[0]?.file, '/usr/local/bin/orca');
    assert.deepEqual(cliCalls[0]?.args, [
      'terminal',
      'send',
      '--terminal',
      'term-idle',
      '--text',
      'Line 1\nLine 2\n补充上下文',
      '--enter',
      '--json',
    ]);
    assert.equal(cliCalls[0]?.options.shell, false);
    assert.equal(cliCalls[0]?.options.timeout, 20_000);
    assert.deepEqual(host.calls, [{ method: 'terminal.focus', params: { terminalId: 'term-idle' } }]);
    assert.equal(ledgerRecords.length, 1);
    assert.equal(ledgerRecords[0]?.transport, 'T3b');
    assert.equal(ledgerRecords[0]?.ticketKey, '42');
    assert.equal(ledgerRecords[0]?.terminalId, 'term-idle');

    // Non-focused local workspace (even single-line) uses T3b, and autoFocus=false makes ZERO terminal.focus calls
    host.calls.length = 0;
    cliCalls.length = 0;
    const crossWs = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: '/code-review', autoFocus: false },
      optionsFor(workspaces, {
        focusedWorkspaceId: 'ws-b',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'waiting',
          terminalId: 'term-ws-a',
          workspaceId: 'ws-a',
          since: 1000,
        }),
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: fakeExec,
        },
      }),
    );
    assert.equal(crossWs.ok, true);
    assert.equal(crossWs.transport, 'T3b');
    assert.equal(cliCalls.length, 1);
    assert.deepEqual(host.calls, [], 'autoFocus=false must not call terminal.focus after T3b');
  });

  test('T3b kills M3 (70 KiB overflow 0600 file + zero execFile on focused), M4 (fail-closed zero sendText), M5 (remote skip), M12 (busy zero execFile), and explicit mode:type multiline', async () => {
    const root = await makeRoot('t3b-guards');
    const dataDir = path.join(root, 'data');
    const workspaces = await listWorkspaces(root);
    for (const ws of workspaces) await fs.mkdir(ws.path);

    const cliCalls: Array<{ file: string; args: readonly string[]; options: ExecFileOptionsLike }> = [];
    const makeExec = (impl: (args: readonly string[]) => { stdout: string; stderr: string }): ExecFileRunner =>
      async (file, args, options) => {
        cliCalls.push({ file, args: [...args], options: { ...options } });
        return impl(args);
      };

    // 1. M3 (focused local workspace): 70 KiB prompt writes 0600 file, sends <200-char guidance via T3a, ZERO execFile calls!
    const hostM3 = fakeHost(['terminal.sendText', 'terminal.focus'], (method) => (
      method === 'terminal.sendText' ? { accepted: true } : { focused: true }
    ));
    const payload70KiB = `Header\n${'B'.repeat(70 * 1024)}`;
    const m3Focused = await executeDelivery(
      hostM3,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: payload70KiB },
      optionsFor(workspaces, {
        dataDir,
        focusedWorkspaceId: 'ws-a',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'waiting',
          terminalId: 'term-idle',
          workspaceId: 'ws-a',
          since: 1000,
        }),
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: makeExec(() => ({ stdout: '{"ok":true}', stderr: '' })),
        },
      }),
    );
    assert.equal(m3Focused.ok, true);
    assert.ok(m3Focused.promptFile && m3Focused.promptFile.startsWith(path.join(dataDir, 'prompts')));
    assert.equal(await fs.readFile(m3Focused.promptFile!, 'utf8'), payload70KiB);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(m3Focused.promptFile!)).mode & 0o777, 0o600);
    }
    assert.equal(cliCalls.length, 0, 'M3: 70 KiB focused prompt writes overflow file and makes ZERO execFile calls');
    const sentGuidance = (hostM3.calls.find((c) => c.method === 'terminal.sendText')?.params as { text: string })?.text ?? '';
    assert.ok(sentGuidance.includes(m3Focused.promptFile!) && sentGuidance.length < 240);

    // 1b. M3 (non-focused local workspace): 70 KiB writes 0600 file and sends short guidance (<240 B, NEVER 70 KiB) via T3b
    cliCalls.length = 0;
    const hostM3Cross = fakeHost(['terminal.sendText', 'terminal.focus'], () => ({ focused: true }));
    const m3Cross = await executeDelivery(
      hostM3Cross,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: payload70KiB },
      optionsFor(workspaces, {
        dataDir,
        focusedWorkspaceId: 'ws-b',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'waiting',
          terminalId: 'term-idle',
          workspaceId: 'ws-a',
          since: 1000,
        }),
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: makeExec(() => ({ stdout: '{"ok":true}', stderr: '' })),
        },
      }),
    );
    assert.equal(m3Cross.ok, true);
    assert.equal(m3Cross.transport, 'T3b');
    assert.ok(m3Cross.promptFile);
    assert.equal(cliCalls.length, 1);
    const relayedArgText = cliCalls[0]?.args[cliCalls[0].args.indexOf('--text') + 1] ?? '';
    assert.ok(relayedArgText.includes(m3Cross.promptFile!) && Buffer.byteLength(relayedArgText, 'utf8') < 400);

    // 2. M4: non-zero exit & bad JSON fail-closed → relay_failed + confirmRequired, ZERO terminal.sendText calls!
    for (const badImpl of [
      () => { throw Object.assign(new Error('exit 2'), { code: 2, stderr: 'cli failed' }); },
      () => ({ stdout: 'not valid json', stderr: '' }),
      () => ({ stdout: JSON.stringify({ ok: false }), stderr: '' }),
    ]) {
      const hostM4 = fakeHost(['terminal.sendText', 'terminal.focus'], () => ({ accepted: true }));
      const m4 = await executeDelivery(
        hostM4,
        { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: 'Line 1\nLine 2' },
        optionsFor(workspaces, {
          dataDir,
          focusedWorkspaceId: 'ws-a',
          getTicketLiveBinding: async () => ({
            ticketKey: '42',
            state: 'waiting',
            terminalId: 'term-idle',
            workspaceId: 'ws-a',
            since: 1000,
          }),
          cliDeps: {
            platform: 'darwin',
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: makeExec(badImpl),
          },
        }),
      );
      assert.equal(m4.ok, false);
      assert.equal(m4.status, 'relay_failed');
      assert.equal(m4.relayFailed, true);
      assert.equal(m4.errorCode, 'relay_failed');
      assert.equal(m4.confirmRequired, true);
      assert.equal(m4.confirmReason, 'relay_failed');
      assert.equal(hostM4.calls.filter((c) => c.method === 'terminal.sendText').length, 0, 'M4: must NEVER fall back to terminal.sendText');
    }

    // 3. M5: remote hostId: 'ssh-1' skips T3b with ZERO execFile and ZERO terminal.sendText calls
    cliCalls.length = 0;
    const remoteWs: LocalOrcaWorkspace = { ...workspaces[0]!, id: 'ws-ssh', hostId: 'ssh-1' };
    const hostM5 = fakeHost(['terminal.sendText', 'terminal.focus'], () => ({ accepted: true }));
    const m5 = await executeDelivery(
      hostM5,
      { strategy: 'quick', workspaceId: 'ws-ssh', ticketKey: '42', text: 'Line 1\nLine 2' },
      optionsFor([remoteWs], {
        dataDir,
        focusedWorkspaceId: 'ws-ssh',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'waiting',
          terminalId: 'term-remote',
          workspaceId: 'ws-ssh',
          since: 1000,
        }),
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: makeExec(() => ({ stdout: '{"ok":true}', stderr: '' })),
        },
      }),
    );
    assert.equal(m5.ok, false);
    assert.equal(m5.status, 'relay_failed');
    assert.equal(m5.relayFailed, true);
    assert.equal(m5.errorCode, 'relay_failed');
    assert.equal(m5.confirmRequired, true);
    assert.equal(cliCalls.length, 0, 'M5: remote host must skip T3b with zero execFile calls');
    assert.deepEqual(hostM5.calls, [], 'M5: remote host must never call terminal.sendText');

    // 4. M12: busy terminal (working / blocked) NEVER invokes T3b execFile or terminal.sendText
    cliCalls.length = 0;
    const hostM12 = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.focus'], () => ({ focused: true }));
    const m12 = await executeDelivery(
      hostM12,
      { strategy: 'quick', workspaceId: 'ws-a', ticketKey: '42', text: 'Line 1\nLine 2' },
      optionsFor(workspaces, {
        dataDir,
        focusedWorkspaceId: 'ws-a',
        getTicketLiveBinding: async () => ({
          ticketKey: '42',
          state: 'working',
          terminalId: 'term-busy',
          workspaceId: 'ws-a',
          since: 1000,
        }),
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: makeExec(() => ({ stdout: '{"ok":true}', stderr: '' })),
        },
      }),
    );
    assert.equal(m12.ok, true);
    assert.equal(m12.jumpedBusy, true);
    assert.equal(cliCalls.length, 0, 'M12: busy terminal must never invoke T3b');
    assert.deepEqual(hostM12.calls, [{ method: 'terminal.focus', params: { terminalId: 'term-busy' } }]);

    // 5. Explicit existing-terminal delivery (`mode: 'type'`) with multiline prompt routes via T3b after ownership check (NEVER sendText)
    cliCalls.length = 0;
    const hostExplicit = fakeHost(['terminal.list', 'terminal.sendText', 'terminal.focus'], (method) => {
      if (method === 'terminal.list') return { terminals: [{ id: 'term-1', title: 'claude' }], truncated: false };
      if (method === 'terminal.focus') return { focused: true };
      return { accepted: true };
    });
    const explicitMulti = await executeDelivery(
      hostExplicit,
      { mode: 'type', strategy: 'confirm', workspaceId: 'ws-a', terminalId: 'term-1', text: 'First\nSecond' },
      optionsFor(workspaces, {
        dataDir,
        focusedWorkspaceId: 'ws-a',
        cliDeps: {
          platform: 'darwin',
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: makeExec(() => ({ stdout: '{"ok":true}', stderr: '' })),
        },
      }),
    );
    assert.equal(explicitMulti.ok, true);
    assert.equal(explicitMulti.transport, 'T3b');
    assert.equal(cliCalls.length, 1);
    assert.deepEqual(hostExplicit.calls.map((c) => c.method), ['terminal.list', 'terminal.focus']);
  });

  test('DTR Step 2 auto: prefers last Deck-dispatched idle terminal, else unique idle terminal, else T1', async () => {
    const root = await makeRoot('step2-auto');
    const workspaces = await listWorkspaces(root);
    const tracker = createDeliveryTracker();
    const host = fakeHost(['agent.launch', 'terminal.sendText', 'terminal.focus'], (method) => {
      if (method === 'agent.launch') return { terminalId: 'term-new' };
      if (method === 'terminal.sendText') return { accepted: true };
      return { focused: true };
    });

    // Unique idle terminal → T3a
    const res1 = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: '/tdd' },
      optionsFor(workspaces, {
        deliveryMode: 'auto',
        focusedWorkspaceId: 'ws-a',
        tracker,
        verifyT1: false,
        listIdleAgentTerminals: () => [
          { terminalId: 'term-only', title: 'claude', agent: 'claude', state: 'waiting', since: 10, lastDeckTouchAt: 0 },
        ],
      }),
    );
    assert.equal(res1.transport, 'T3a');
    assert.equal(res1.terminalId, 'term-only');

    // Two idle terminals, one matches last Deck-dispatched terminal → prefers it!
    host.calls.length = 0;
    const res2 = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: '/retro' },
      optionsFor(workspaces, {
        deliveryMode: 'auto',
        focusedWorkspaceId: 'ws-a',
        tracker,
        verifyT1: false,
        listIdleAgentTerminals: () => [
          { terminalId: 'term-other', title: 'claude', agent: 'claude', state: 'done', since: 20, lastDeckTouchAt: 0 },
          { terminalId: 'term-only', title: 'claude', agent: 'claude', state: 'waiting', since: 10, lastDeckTouchAt: 0 },
        ],
      }),
    );
    assert.equal(res2.transport, 'T3a');
    assert.equal(res2.terminalId, 'term-only');

    // Two idle terminals, neither matches last dispatched → ambiguous → falls back to T1!
    host.calls.length = 0;
    const res3 = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: '/pr' },
      optionsFor(workspaces, {
        deliveryMode: 'auto',
        focusedWorkspaceId: 'ws-a',
        tracker: createDeliveryTracker(),
        verifyT1: false,
        listIdleAgentTerminals: () => [
          { terminalId: 'term-1', title: 'claude', agent: 'claude', state: 'waiting', since: 10, lastDeckTouchAt: 0 },
          { terminalId: 'term-2', title: 'codex', agent: 'codex', state: 'done', since: 20, lastDeckTouchAt: 0 },
        ],
      }),
    );
    assert.equal(res3.transport, 'T1');
    assert.equal(res3.terminalId, 'term-new');
    tracker.dispose();
  });

  test('prompts > 4,096 chars write to <dataDir>/prompts/ with mode 0600 locally, and return confirmRequired on remote', async () => {
    const root = await makeRoot('overflow');
    const dataDir = path.join(root, 'data');
    const workspaces = await listWorkspaces(root);
    for (const ws of workspaces) await fs.mkdir(ws.path);
    const longPrompt = 'A'.repeat(4_500);
    const host = fakeHost(['agent.launch', 'terminal.focus'], (method) => (
      method === 'agent.launch' ? { terminalId: 'term-ovf' } : { focused: true }
    ));

    const localRes = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-a', text: longPrompt },
      optionsFor(workspaces, { dataDir }),
    );
    assert.equal(localRes.ok, true);
    assert.ok(localRes.promptFile && localRes.promptFile.startsWith(path.join(dataDir, 'prompts')));
    const written = await fs.readFile(localRes.promptFile!, 'utf8');
    assert.equal(written, longPrompt);
    if (process.platform !== 'win32') {
      const mode = (await fs.stat(localRes.promptFile!)).mode & 0o777;
      assert.equal(mode, 0o600, 'prompt overflow file must have mode 0600');
    }
    const launchedPrompt = (host.calls[0]?.params as { prompt: string }).prompt;
    assert.ok(launchedPrompt.includes(localRes.promptFile!), 'guidance references overflow file');
    assert.ok(launchedPrompt.length < 240, 'short guidance dispatched instead of raw 4500 chars');

    // Remote workspace (> 4,096 chars) → confirmRequired (never silently truncated)
    host.calls.length = 0;
    const remoteWs: LocalOrcaWorkspace = { ...workspaces[0]!, id: 'ws-ssh', hostId: 'ssh-1' };
    const remoteRes = await executeDelivery(
      host,
      { strategy: 'quick', workspaceId: 'ws-ssh', text: longPrompt },
      optionsFor([remoteWs], { dataDir }),
    );
    assert.equal(remoteRes.ok, false);
    assert.equal(remoteRes.status, 'confirm_required');
    assert.equal(remoteRes.confirmRequired, true);
    assert.equal(remoteRes.confirmReason, 'remote_over_cap');
    assert.deepEqual(host.calls, []);
  });

  test('cleanupOldPromptFiles purges files older than 7 days and keeps recent files', async () => {
    const root = await makeRoot('prompt-cleanup');
    const dataDir = path.join(root, 'data');
    const promptsDir = path.join(dataDir, 'prompts');
    await fs.mkdir(promptsDir, { recursive: true });
    const oldFile = path.join(promptsDir, 'old.md');
    const freshFile = path.join(promptsDir, 'fresh.md');
    await fs.writeFile(oldFile, 'old', 'utf8');
    await fs.writeFile(freshFile, 'fresh', 'utf8');
    const now = Date.now();
    const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000);
    await fs.utimes(oldFile, eightDaysAgo, eightDaysAgo);

    const removed = await cleanupOldPromptFiles(dataDir, now);
    assert.equal(removed, 1);
    await assert.rejects(fs.stat(oldFile));
    assert.ok((await fs.stat(freshFile)).isFile());
  });

  test('focusTerminal & deck.deliver.focus handle focused / preempted / unavailable / action_failed (§4.7)', async () => {
    const hFocused = fakeHost(['terminal.focus'], () => ({ focused: true }));
    assert.deepEqual(await focusTerminal(hFocused, 't-1'), { ok: true, focused: true, outcome: 'focused', terminalId: 't-1' });

    const hPreempted = fakeHost(['terminal.focus'], () => ({ focused: false }));
    const preempted = await focusTerminal(hPreempted, 't-2');
    assert.equal(preempted.ok, true);
    assert.equal(preempted.focused, false);
    assert.equal(preempted.outcome, 'preempted');

    const hUnavailable = fakeHost(['terminal.focus'], () => {
      throw Object.assign(new Error('headless'), { code: 'unavailable' });
    });
    assert.deepEqual(await focusTerminal(hUnavailable, 't-3'), { ok: true, focused: false, outcome: 'unavailable', terminalId: 't-3' });

    let exitedId = '';
    const hExited = fakeHost(['terminal.focus'], () => {
      throw Object.assign(new Error('terminal_exited'), { code: 'action_failed' });
    });
    const exited = await focusTerminal(hExited, 't-4', { onTerminalExited: (id) => { exitedId = id; } });
    assert.equal(exited.ok, false);
    assert.equal(exited.outcome, 'terminal_exited');
    assert.equal(exitedId, 't-4');
  });

  test('emptySession (§5.8) launches blank agent session without prompt and focuses immediately', async () => {
    const root = await makeRoot('empty-session');
    const workspaces = await listWorkspaces(root);
    for (const ws of workspaces) await fs.mkdir(ws.path);
    const host = fakeHost(['agent.launch', 'terminal.focus'], (method) => (
      method === 'agent.launch' ? { terminalId: 'term-blank' } : { focused: true }
    ));

    const res = await executeDelivery(
      host,
      { strategy: 'new-terminal', emptySession: true, text: '', workspaceId: 'ws-a' },
      optionsFor(workspaces),
    );
    assert.equal(res.ok, true);
    assert.equal(res.terminalId, 'term-blank');
    assert.equal(res.focused, true);
    assert.deepEqual(host.calls, [
      { method: 'agent.launch', params: { workspaceId: 'ws-a', agent: 'claude' } },
      { method: 'terminal.focus', params: { terminalId: 'term-blank' } },
    ]);
  });

  test('worker records dispatch in WorkRoute ledger, honors deck.deliver.focus, and enforces LRU-64 on per-workspace overrides', async () => {
    const { worker, host, root, wsA } = await mountDeliverApp();
    // 1. deck.deliver.focus RPC
    const focusRes = (await call(worker, 'deck.deliver.focus', { terminalId: 'term-1' })) as DeliverFocusResult;
    assert.equal(focusRes.ok, true);
    assert.equal(focusRes.terminalId, 'term-1');

    // 2. Quick Dispatch with ticketKey writes kind:'dispatch' to WorkRoute ledger
    const sent = await send(worker, { strategy: 'quick', cwd: wsA, ticketKey: '42', text: 'Implement ticket #42\nWith tests' });
    assert.equal(sent.ok, true);
    assert.equal(sent.focused, true);
    const workRouteDir = path.join(root, 'data', 'work-route');
    const files = await fs.readdir(workRouteDir);
    const jsonlFiles = files.filter((f) => f.endsWith('.jsonl'));
    assert.equal(jsonlFiles.length, 1);
    const lines = (await fs.readFile(path.join(workRouteDir, jsonlFiles[0]!), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    const dispatchRow = lines.find((row) => row.kind === 'dispatch');
    assert.ok(dispatchRow, 'ledger contains kind: "dispatch" entry');
    assert.equal(dispatchRow!.action, 'dispatch');
    assert.equal(dispatchRow!.source, 'deck-dispatch');
    assert.equal(dispatchRow!.ticketKey, '42');
    assert.equal(dispatchRow!.terminalId, 'term-launched');

    // 3. Per-workspace dispatch override precedence (autoFocus: false + agent: 'codex') & LRU-64 eviction
    const wsKey = dispatchOverridePrefKeyForPath(wsA);
    await call(worker, 'deck.prefs.set', { key: 'matt-deck:locale', value: 'zh' });
    for (let i = 0; i < 65; i += 1) {
      const fakePath = `/tmp/ws-lru-${String(i).padStart(3, '0')}`;
      const k = dispatchOverridePrefKeyForPath(fakePath);
      await call(worker, 'deck.prefs.set', {
        key: k,
        value: JSON.stringify({ workspacePath: fakePath, defaultMode: 'new-terminal', updatedAt: 1_000 + i }),
      });
    }
    // Write wsA as the newest (66th) override → oldest 2 (000 and 001) must be evicted
    await call(worker, 'deck.prefs.set', {
      key: wsKey,
      value: JSON.stringify({ workspacePath: wsA, defaultMode: 'new-terminal', agent: 'codex', autoFocus: false, updatedAt: 99_999 }),
    });
    const prefsRes = (await call(worker, 'deck.prefs.get')) as { ok: true; data: { prefs: Record<string, string> } };
    const overrideKeys = Object.keys(prefsRes.data.prefs).filter((k) => k.startsWith('matt-deck:dispatch:ws:'));
    assert.equal(overrideKeys.length, 64, 'LRU-64 cap enforced in ui-prefs.json');
    assert.equal(prefsRes.data.prefs['matt-deck:locale'], 'zh');
    assert.equal(prefsRes.data.prefs[dispatchOverridePrefKeyForPath('/tmp/ws-lru-000')], undefined);
    assert.equal(prefsRes.data.prefs[dispatchOverridePrefKeyForPath('/tmp/ws-lru-001')], undefined);
    assert.ok(prefsRes.data.prefs[wsKey]);

    // Verify wsA override takes effect (agent: 'codex', autoFocus: false → zero new terminal.focus calls!)
    const focusBefore = host.callsOf('terminal.focus').length;
    const overridden = await send(worker, { strategy: 'quick', cwd: wsA, text: 'Run with override\nmultiline' });
    assert.equal(overridden.ok, true);
    const lastLaunch = host.callsOf('agent.launch').at(-1);
    assert.deepEqual(lastLaunch, { workspaceId: 'ws-a', agent: 'codex', prompt: 'Run with override\nmultiline' });
    assert.equal(host.callsOf('terminal.focus').length, focusBefore, 'per-workspace autoFocus: false suppresses terminal.focus');
  });
});
