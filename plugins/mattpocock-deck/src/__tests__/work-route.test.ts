/**
 * src/__tests__/work-route.test.ts —— 实时 WorkRoute 引擎、Runtime Coordination 与状态栏全套测试
 *
 * 覆盖 GitHub Issue #13 全部验收条件与 Spec §10 变异矩阵：
 *   - 四源融合（账本 v4 + 宿主运行态 + 只观测 Hook + Ticket Worktree 命名）、5 态与 4 种 terminalPresence、fail-closed
 *   - M7：agent.tool.after 钩子严格纯度（同步栈内零桥接 / 磁盘 / RPC / 日志）
 *   - M8：agent.tool.after 捕获 deck_issue_report 后异步绑定 terminalId↔ticketKey 并推送 deck.workroute.changed
 *   - M13：deck_work_route 回执与日志零原始 sessionKey / 宿主 sessionId 泄露
 *   - M14：三级会话身份链（Level 1 环境变量 / Level 2 单活跃 Agent / Level 3 进程唯一 processSessionId）
 *   - M20：deck-workroute 与 deck-env 全状态中英文文案 ≤ 64 字、合法 IconName / tone、零 deck-counts 残留
 *   - M22：deck_issue_report 经 onWorkRouteMutated 刷新 WorkRoute 与状态栏，绝不触发远端快照刷新
 *   - 账本 30d / 2 MiB / 24h 窗口、脱敏、v3→v4 只读迁移（旧文件不改不删）、绝不持久化 orcaSessionId
 *   - 盲区降级（Hook 不触发时 3 源闭环）与 focus-active-ticket 命令（含 15s deck-env danger 提示态）
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { HookContinue, OrcaWorkerApi } from 'orca/worker';
import { afterEach, assert, beforeEach, describe, hostError, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type {
  DeckBootstrapData,
  NavigationIntent,
  WorkRouteDismissResult,
  WorkRouteFocusResult,
  WorkRouteReleaseResult,
  WorkRouteReopenResult,
  WorkRouteSnapshotData,
} from '../orca-types.ts';
import { loadDeckCoreModule, loadDeckCoreRuntime } from '../core-facade.ts';
import { createNavigationIntentController, NAVIGATION_ACK_WINDOW_MS, NAVIGATION_INTENT_TTL_MS } from '../navigation-intent.ts';
import {
  computeWorkRouteUrgencyCounts,
  createEnvHintController,
  formatStatusBarItems,
  pickMostUrgentTicket,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  type StatusBarIcon,
  type StatusBarTone,
} from '../status-bar.ts';
import { createChatRegistry, opaqueChatRefForSessionId, resumableSessionsPathForDataDir } from '../chat-registry.ts';
import {
  createNotificationController,
  formatTicketDwellNotification,
  isTicketCoveredByOrchestration,
} from '../notifications.ts';
import type { ExecFileRunner, SendTerminalPromptDeps } from '../orca-cli.ts';
import { createWorkRouteRuntime, normalizeHookToolName, pickMostUrgentRuntimeTarget } from '../work-route-runtime.ts';
import * as workerMod from '../worker.ts';
import { handshake, PLUGIN_ROOT, startMcpClient } from './mcp-test-client.ts';

const ISOLATION_ENV_KEYS: readonly string[] = [
  'ORCA_MPD_DATA_DIR',
  'ORCA_MPD_REAL_HOME',
  'ORCA_MPD_DISABLE_OS_OPEN',
  'ORCA_MPD_DISABLE_IPC',
];
const ALLOWED_ICONS: ReadonlySet<StatusBarIcon> = new Set(['layers', 'error', 'warning', 'activity', 'check', 'refresh']);
const ALLOWED_TONES: ReadonlySet<StatusBarTone> = new Set(['neutral', 'accent', 'success', 'warning', 'danger']);
const DAY_MS = 24 * 60 * 60 * 1000;

interface MountedApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  dataDir: string;
  home: string;
  wsA: string;
  wsTicket: string;
}

let roots: string[] = [];
let mountedApp: MountedApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function makeRoot(label: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-wr-${label}-`)));
  roots.push(root);
  return root;
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) assert.fail(`${label} was not met within ${timeoutMs} ms`);
    await pause(15);
  }
}

function callRpc(worker: TestWorker, name: string, input?: unknown): Promise<unknown> {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
}

function lastStatusBarEntries(host: MockHost): Record<string, { id: string; text: string; icon?: string; tone?: string; tooltip?: string }> {
  const out: Record<string, { id: string; text: string; icon?: string; tone?: string; tooltip?: string }> = {};
  for (const raw of host.callsOf('statusBar.update')) {
    const entry = raw as { id: string; text: string; icon?: string; tone?: string; tooltip?: string };
    out[entry.id] = entry;
  }
  return out;
}

function workRoutePosts(worker: TestWorker): WorkRouteSnapshotData[] {
  return worker.posts
    .filter((post) => post.event === 'deck.workroute.changed')
    .map((post) => post.payload as WorkRouteSnapshotData);
}

async function ipcPost(
  dataDir: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const disc = JSON.parse(await fs.readFile(path.join(dataDir, 'sidecar-ipc.json'), 'utf8')) as {
    port: number;
    token: string;
  };
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: disc.port,
        path: '/ipc/v1/deck.exec',
        method: 'POST',
        agent: false,
        headers: {
          Authorization: `Bearer ${disc.token}`,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload)),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function mountWorkRouteApp(options: {
  agentsByWorkspace?: Record<string, Array<Record<string, unknown>>>;
  agentsError?: Error;
  terminalFocusResult?: unknown;
  workspaceOpenResult?: unknown;
  agentLaunchResult?: unknown;
  workspacesRef?: Array<Record<string, unknown>>;
  includeTicketWorktree?: boolean;
  ticketWorktreeName?: string;
} = {}): Promise<MountedApp> {
  const root = await makeRoot('app');
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const wsA = path.join(root, 'repo-main');
  const wsTicket = path.join(root, options.ticketWorktreeName ?? 'ticket-md04-auth-flow');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(wsA, { recursive: true });
  await fs.mkdir(wsTicket, { recursive: true });

  process.env.ORCA_MPD_DATA_DIR = dataDir;
  process.env.ORCA_MPD_REAL_HOME = home;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  delete process.env.ORCA_MPD_DISABLE_IPC;

  const workspaces: Array<Record<string, unknown>> = options.workspacesRef ?? [
    { id: 'ws-a', kind: 'worktree', name: 'repo-main', projectId: 'proj-1', path: wsA, branch: 'main', hostId: 'local' },
  ];
  if (!options.workspacesRef && options.includeTicketWorktree !== false) {
    workspaces.push({
      id: 'ws-wt',
      kind: 'worktree',
      name: options.ticketWorktreeName ?? 'ticket-md04-auth-flow',
      projectId: 'proj-1',
      path: wsTicket,
      branch: options.ticketWorktreeName ?? 'ticket-md04-auth-flow',
      hostId: 'local',
    });
  }

  const agentsMap = options.agentsByWorkspace ?? {};
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-a', branch: 'main', displayName: 'repo-main', terminals: [] },
      'workspace.list': () => ({ workspaces, truncated: false }),
      'workspace.open': options.workspaceOpenResult ?? { opened: true },
      'agent.launch': options.agentLaunchResult ?? { terminalId: 'term-launched-new', started: true },
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': (params: { workspaceId?: string } | undefined) => {
        if (options.agentsError) throw options.agentsError;
        const id = params?.workspaceId ?? 'ws-a';
        return { agents: agentsMap[id] ?? [] };
      },
      'terminal.focus': options.terminalFocusResult ?? { focused: true },
      'statusBar.update': { ok: true },
    },
  });

  const worker = await mountWorker(workerMod, { host });
  mountedApp = { worker, host, root, dataDir, home, wsA, wsTicket };
  return mountedApp;
}

beforeEach(() => {
  for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(async () => {
  if (mountedApp) {
    const current = mountedApp;
    mountedApp = null;
    await current.worker.deactivate();
  }
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
  for (const key of ISOLATION_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('WorkRoute: 4-source fusion, 5 states, 4 terminalPresence values & fail-closed', () => {
  test('fuses ledger, live agents, hook bindings, and Ticket Worktree naming into 5 states & 4 presences', async () => {
    const root = await makeRoot('fusion');
    const dataDir = path.join(root, 'data');
    const wsMain = path.join(root, 'main');
    const wsWt = path.join(root, 'ticket-md04-auth-flow');
    await fs.mkdir(wsMain, { recursive: true });
    await fs.mkdir(wsWt, { recursive: true });

    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    try {
      const wr = runtime.workRoute;
      const now = Date.now();
      await wr.syncWorkspaces([
        { id: 'ws-main', kind: 'worktree', name: 'main', projectId: 'proj-1', path: wsMain, branch: 'main', hostId: 'local' },
        { id: 'ws-wt', kind: 'worktree', name: 'ticket-md04-auth-flow', projectId: 'proj-1', path: wsWt, branch: 'ticket-md04-auth-flow', hostId: 'local' },
      ]);

      // Live agents across workspaces: blocked (10), waiting (11), working in worktree (md04), done with failure (12)
      wr.observeAgents('ws-main', [
        { terminalId: 'term-blocked', title: 'Fixing auth', agent: 'claude', state: 'blocked', stateStartedAt: now - 5_000, sessionId: 'sid-10' },
        { terminalId: 'term-waiting', title: 'Review PR', agent: 'claude', state: 'waiting', stateStartedAt: now - 4_000, sessionId: 'sid-11' },
        { terminalId: 'term-done', title: 'Tests', agent: 'claude', state: 'done', stateStartedAt: now - 3_000, sessionId: 'sid-12' },
      ], now);
      wr.agentEvent({
        workspaceId: 'ws-main',
        terminalId: 'term-done',
        paneKey: 'pane-done',
        state: 'done',
        receivedAt: now - 2_000,
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: now - 2_000 },
      }, now);
      // Ticket Worktree agent — NO MCP tool called yet!
      wr.observeAgents('ws-wt', [
        { terminalId: 'term-wt', title: 'Worktree agent', agent: 'claude', state: 'working', stateStartedAt: now - 1_000, sessionId: 'sid-wt' },
      ], now);

      // Bindings & ledger writes for 10, 11, 12, 13 (exited), 14 (worktree-only), 15 (stale >24h)
      wr.bind({ ticketKey: '10', terminalId: 'term-blocked', workspaceId: 'ws-main', source: 'runtime-bind', at: now - 5_000 });
      wr.bind({ ticketKey: '11', terminalId: 'term-waiting', workspaceId: 'ws-main', source: 'runtime-bind', at: now - 4_000 });
      wr.bind({ ticketKey: '12', terminalId: 'term-done', workspaceId: 'ws-main', source: 'runtime-bind', at: now - 3_000 });
      // Ticket 13: had a live session that later exited (within 24h) -> done + exited
      wr.bind({ ticketKey: '13', terminalId: 'term-exited', workspaceId: 'ws-main', source: 'runtime-bind', at: now - 60_000 });

      // Ticket 14: pure ledger write (no live terminal, never observed session) -> done + worktree-only
      const snapPre = await wr.snapshot({ cwd: wsMain, focusedWorkspaceId: 'ws-main' });
      const rootKey = snapPre.rootKey;
      await wr.note({ rootKey, sessionId: 'orca-mcp:999-aabbccdd', ticketKey: '14', action: 'report', source: 'reported', backend: 'markdown', title: 'Pure ledger' });

      // Ticket 15: >24h old record -> stale
      wr.bind({ ticketKey: '15', terminalId: 'term-old', workspaceId: 'ws-main', source: 'runtime-bind', at: now - 26 * 60 * 60 * 1000 });

      const snap = await wr.snapshot({ cwd: wsMain, focusedWorkspaceId: 'ws-main' });
      assert.equal(snap.liveStatusAvailable, true);

      const byKey = new Map(snap.tickets.map((t) => [t.ticketKey, t]));
      assert.deepEqual(snap.tickets.map((t) => [t.ticketKey, t.state, t.presence]), [
        ['10', 'blocked', 'live'],
        ['11', 'waiting', 'live'],
        ['md04', 'working', 'live'],
        ['14', 'done', 'worktree-only'],
        ['12', 'done', 'live'],
        ['13', 'done', 'exited'],
        ['15', 'stale', 'exited'],
      ]);
      assert.equal(byKey.get('12')?.outcome, 'failure');
      assert.equal(byKey.get('md04')?.terminalIds[0], 'term-wt');

      // Downstream §6.5 queries for #16:
      const binding = await wr.getTicketLiveBinding('ws-wt', 'md04');
      assert.deepEqual(
        binding ? { ticketKey: binding.ticketKey, state: binding.state, terminalId: binding.terminalId, workspaceId: binding.workspaceId } : null,
        { ticketKey: 'md04', state: 'working', terminalId: 'term-wt', workspaceId: 'ws-wt' },
      );
      const idle = wr.listIdleAgentTerminals('ws-main');
      assert.deepEqual(
        idle.map((item) => [item.terminalId, item.state]).sort(),
        [['term-done', 'done'], ['term-waiting', 'waiting']],
      );

      // Workspace removed -> worktree-deleted + stale immediately!
      wr.removeWorkspace('ws-wt');
      const afterRemove = await wr.snapshot({ cwd: wsMain, focusedWorkspaceId: 'ws-main' });
      const md04After = afterRemove.tickets.find((t) => t.ticketKey === 'md04');
      assert.equal(md04After?.state, 'stale');
      assert.equal(md04After?.presence, 'worktree-deleted');
      assert.equal(md04After?.live, false);

      // Fail-closed: agents.list error -> liveStatusAvailable: false
      wr.observeAgents('ws-main', null);
      const failClosed = await wr.snapshot({ cwd: wsMain, focusedWorkspaceId: 'ws-main' });
      assert.equal(failClosed.liveStatusAvailable, false);
      assert.deepEqual(wr.listIdleAgentTerminals('ws-main'), []);
    } finally {
      await runtime.dispose();
    }
  });

  test('Ticket Worktree regex matches numeric & local markdown keys by name or branch (M6 alignment)', async () => {
    const core = await loadDeckCoreModule();
    assert.equal(core.ticketKeyFromWorktreeName('ticket-42-auth-flow', null), '42');
    assert.equal(core.ticketKeyFromWorktreeName('ticket-md04-auth-flow', null), 'md04');
    assert.equal(core.ticketKeyFromWorktreeName('other-name', 'ticket-007-fix'), '7');
    assert.equal(core.ticketKeyFromWorktreeName('feature-branch', 'main'), '');
  });
});

describe('WorkRoute: M7 hook purity & M8 agent.tool.after binding', () => {
  test('M7: synchronous hook stack makes ZERO bridge, disk, RPC, panel post, or log calls', async () => {
    const syncCalls: string[] = [];
    const fakeOrca = {
      host: {
        has: () => {
          syncCalls.push('host.has');
          return true;
        },
        call: async () => {
          syncCalls.push('host.call');
          return {};
        },
      },
      panels: {
        post: () => {
          syncCalls.push('panels.post');
        },
      },
    };
    const fakeEngine = {
      touchDeck: () => {
        syncCalls.push('engine.touchDeck');
      },
      bindFromToolOutput: () => {
        syncCalls.push('engine.bindFromToolOutput');
        return 1;
      },
      flushBindings: async () => {
        syncCalls.push('engine.flushBindings');
        return 1;
      },
      observeAgents: () => {
        syncCalls.push('engine.observeAgents');
      },
      agentEvent: () => {
        syncCalls.push('engine.agentEvent');
      },
      syncWorkspaces: async () => {
        syncCalls.push('engine.syncWorkspaces');
      },
      removeWorkspace: () => {
        syncCalls.push('engine.removeWorkspace');
      },
      snapshot: async () => {
        syncCalls.push('engine.snapshot');
        return {
          at: Date.now(),
          workspaceId: 'ws-a',
          workspaceName: 'repo',
          rootKey: 'rk',
          liveStatusAvailable: true,
          tickets: [],
          counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
          idleTerminals: [],
        };
      },
      getTicketLiveBinding: async () => null,
      listIdleAgentTerminals: () => [],
      dispose: () => {},
    };
    const runtime = createWorkRouteRuntime({
      orca: fakeOrca as unknown as Pick<OrcaWorkerApi, 'host' | 'panels'>,
      engine: fakeEngine as never,
      workspaceSync: {
        filePath: '',
        getSnapshot: () => ({ workspaces: [], focusedCwd: '/tmp/ws', changed: false }),
        refreshFromHost: async () => ({ workspaces: [], focusedCwd: '/tmp/ws', changed: false }),
        getWorkspaces: () => [],
        getFocusedCwd: () => '/tmp/ws',
        getFocusedWorkspaceId: () => 'ws-a',
        notifyChanged: () => {},
        dispose: () => {},
      },
      refreshStatusBar: async () => {
        syncCalls.push('refreshStatusBar');
      },
      setEnvHint: () => {
        syncCalls.push('setEnvHint');
      },
      hookDebounceMs: 500,
    });

    try {
      const marker = { ok: true } as unknown as HookContinue;
      let nextCalls = 0;
      const next = (): HookContinue => {
        nextCalls += 1;
        // Assert ZERO side effects had occurred before next() ran!
        assert.deepEqual(syncCalls, [], 'hook performed side effects before returning next()');
        return marker;
      };

      const hasCall = (name: string): boolean => syncCalls.includes(name);

      assert.equal(normalizeHookToolName('mcp__mattpocock-deck__deck_issue_report'), 'deck_issue_report');
      assert.equal(normalizeHookToolName('deck_issue_patch'), 'deck_issue_patch');
      assert.equal(normalizeHookToolName('mcp__team-agent-router__tar_dispatch'), 'tar_dispatch');

      const ret = runtime.handleToolAfterHook(
        {
          agent: 'claude',
          workspaceId: 'ws-a',
          terminalId: 'term-42',
          tool: 'mcp__mattpocock-deck__deck_issue_report',
          input: { key: '42' },
          output: { structuredContent: { status: 'ok', data: { key: '42' } } },
        },
        next,
      );
      assert.equal(ret, marker);
      assert.equal(nextCalls, 1);
      // Still ZERO synchronous calls right after hook returned!
      assert.deepEqual(syncCalls, []);

      // After microtask drains, binding + flush run asynchronously (and panels.post is still debounced >=500ms!)
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(hasCall('engine.touchDeck'));
      assert.ok(hasCall('engine.bindFromToolOutput'));
      assert.ok(hasCall('engine.flushBindings'));
      assert.equal(hasCall('panels.post'), false, 'panels.post must be debounced >=500ms');

      // Non-deck tools (TAR / suggest_next_steps / Bash) must be ignored completely.
      syncCalls.length = 0;
      for (const ignoredTool of ['mcp__team-agent-router__tar_dispatch', 'mcp__mattpocock-deck__suggest_next_steps', 'Bash']) {
        runtime.handleToolAfterHook(
          { agent: 'claude', workspaceId: 'ws-a', terminalId: 'term-99', tool: ignoredTool, input: { key: '99' } },
          () => marker,
        );
      }
      await pause(30);
      assert.deepEqual(syncCalls, []);
    } finally {
      runtime.dispose();
    }
  });

  test('M8: agent.tool.after binds deck_issue_report terminalId↔ticketKey and pushes debounced deck.workroute.changed', async () => {
    const { worker, host } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [
          { terminalId: 'term-42', title: 'Auth work', agent: 'claude', state: 'working', stateStartedAt: Date.now() - 1000, sessionId: 'sid-42' },
        ],
      },
      includeTicketWorktree: false,
    });

    const hostCallsBefore = host.calls.length;
    const postsBefore = worker.posts.length;
    const logsBefore = worker.logs.length;

    const decision = await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: 'ws-a',
      terminalId: 'term-42',
      tool: 'mcp__mattpocock-deck__deck_issue_report',
      input: { key: '42' },
      output: { structuredContent: { status: 'ok', data: { key: '42' } } },
    });
    assert.equal(decision.kind, 'continue');
    // Immediately after fire returns, hook debounce (>=500ms) has not fired panels.post yet and host had zero sync calls
    assert.equal(host.calls.length, hostCallsBefore);
    assert.equal(worker.posts.length, postsBefore);
    assert.equal(worker.logs.length, logsBefore);

    // Wait for >=500ms hook debounce to push deck.workroute.changed + repaint status bar
    await waitUntil(() => workRoutePosts(worker).some((snap) => snap.tickets.some((t) => t.ticketKey === '42' && t.live)), 'deck.workroute.changed contains live #42 binding');
    const latest = workRoutePosts(worker).at(-1);
    assert.ok(latest);
    const ticket42 = latest.tickets.find((t) => t.ticketKey === '42');
    assert.ok(ticket42);
    assert.equal(ticket42.state, 'working');
    assert.equal(ticket42.presence, 'live');
    assert.equal(ticket42.live, true);
    assert.deepEqual(ticket42.terminalIds, ['term-42']);

    await waitUntil(() => (lastStatusBarEntries(host)['deck-workroute']?.text ?? '').includes('#42'), 'status bar shows live #42');
    assert.match(lastStatusBarEntries(host)['deck-workroute']?.text ?? '', /^Deck #42 运行中 · 可接 \d+$/);
    assert.equal(lastStatusBarEntries(host)['deck-workroute']?.icon, 'activity');
    assert.equal(lastStatusBarEntries(host)['deck-workroute']?.tone, 'accent');

    // Read tool via hook does NOT add a ticket row
    const wrPostsNow = workRoutePosts(worker).length;
    await worker.hooks.fire('agent.tool.after', {
      agent: 'claude',
      workspaceId: 'ws-a',
      terminalId: 'term-42',
      tool: 'mcp__mattpocock-deck__deck_issue_get',
      input: { key: '999' },
      output: { structuredContent: { status: 'ok', data: { key: '999' } } },
    });
    await pause(650);
    assert.equal(workRoutePosts(worker).length, wrPostsNow, 'read tool must not push deck.workroute.changed');
    assert.equal(worker.refusals.length, 0);
  });
});

describe('WorkRoute: M22 deck_issue_report onWorkRouteMutated without snapshot refresh', () => {
  test('M22: core runtime fires onWorkRouteMutated (not onDeckToolMutated) for deck_issue_report', async () => {
    const root = await makeRoot('m22-core');
    const ws = path.join(root, 'repo');
    const dataDir = path.join(root, 'data');
    await fs.mkdir(ws, { recursive: true });

    const deckMutated: Array<{ tool: string; cwd: string }> = [];
    const wrMutated: Array<{ tool: string; cwd: string }> = [];
    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.2.0',
      disableIpc: true,
      onDeckToolMutated: (info) => deckMutated.push(info),
      onWorkRouteMutated: (info) => wrMutated.push(info),
    });
    try {
      await runtime.services.workspace.selectBackend({ cwd: ws, backendId: 'markdown' });
      const created = await runtime.services.tickets.create({ cwd: ws, kind: 'bug', title: 'Report target' });
      assert.equal(created.ok, true);
      const key = created.ok ? created.data.key : '';

      const reported = await runtime.execDeckTool({
        tool: 'deck_issue_report',
        args: { key },
        cwd: ws,
        callerMeta: { processSessionId: 'orca-mcp:123-a1b2c3d4' },
      });
      assert.equal(reported.ok, true);
      assert.equal(wrMutated.length, 1);
      assert.equal(wrMutated[0]?.tool, 'deck_issue_report');
      assert.equal(deckMutated.length, 0, 'deck_issue_report must NOT invoke onDeckToolMutated / remote snapshot refresh');
    } finally {
      await runtime.dispose();
    }
  });

  test('M22: end-to-end worker refreshes WorkRoute & status bar on deck_issue_report with zero snapshot deck.changed', async () => {
    const { worker, host, dataDir, wsA } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [
          { terminalId: 'term-rep', title: 'Reporter', agent: 'claude', state: 'waiting', stateStartedAt: Date.now() - 1000, sessionId: 'sid-rep' },
        ],
      },
      includeTicketWorktree: false,
    });
    await callRpc(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    const created = (await callRpc(worker, 'deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'Ticket to report' })) as {
      ok: boolean;
      data: { key: string };
    };
    assert.equal(created.ok, true);
    const key = created.data.key;
    // Wait for create's debounced deck.changed to settle
    await pause(400);

    const snapshotChangesBefore = worker.posts.filter((p) => p.event === 'deck.changed').length;
    const statusUpdatesBefore = host.callsOf('statusBar.update').length;
    const wrPostsBefore = workRoutePosts(worker).length;

    const reply = await ipcPost(dataDir, {
      tool: 'deck_issue_report',
      args: { key },
      cwd: wsA,
      callerMeta: {
        processSessionId: 'orca-mcp:444-11223344',
        orcaAgentSessionId: 'sid-rep',
      },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.ok, true);

    await waitUntil(() => host.callsOf('statusBar.update').length > statusUpdatesBefore, 'status bar refreshed after deck_issue_report');
    await waitUntil(() => workRoutePosts(worker).length > wrPostsBefore, 'deck.workroute.changed pushed after deck_issue_report');
    await pause(350);

    // Zero remote snapshot refresh triggered!
    const snapshotChangesAfter = worker.posts.filter((p) => p.event === 'deck.changed').length;
    assert.equal(snapshotChangesAfter, snapshotChangesBefore, 'deck_issue_report must NOT trigger deck.changed snapshot refresh');
    assert.match(lastStatusBarEntries(host)['deck-workroute']?.text ?? '', new RegExp(`^Deck #${key.replace(/^0+/, '') || key} 待输入 · 1运行$`));
  });
});

describe('WorkRoute: M13 privacy, ledger retention/cap & v3→v4 migration', () => {
  test('M13: deck_work_route output & logs NEVER leak raw sessionKey or host sessionId', async () => {
    const secretHostSid = 'host-secret-session-uuid-987654321';
    const { worker, dataDir, wsA } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [
          { terminalId: 'term-sec', title: 'Secret Worker', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: secretHostSid },
        ],
      },
      includeTicketWorktree: false,
    });
    await callRpc(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });
    const created = (await callRpc(worker, 'deck.tickets.create', { cwd: wsA, kind: 'bug', title: 'Privacy test ticket' })) as {
      ok: boolean;
      data: { key: string };
    };
    assert.equal(created.ok, true);
    const key = created.data.key;

    // Report via real MCP proxy with ORCA_AGENT_SESSION_ID set to secretHostSid
    const mcp = await startMcpClient({
      ...process.env,
      ORCA_MPD_DATA_DIR: dataDir,
      ORCA_AGENT_SESSION_ID: secretHostSid,
    });
    try {
      await handshake(mcp, 'mpd-m13');
      const rep = await mcp.send('tools/call', { name: 'deck_issue_report', arguments: { key } });
      assert.notEqual(rep.result?.isError, true);

      const routeRes = await mcp.send('tools/call', { name: 'deck_work_route', arguments: {} });
      assert.notEqual(routeRes.result?.isError, true);
      const serialized = JSON.stringify(routeRes);
      assert.equal(serialized.includes(secretHostSid), false, 'raw host sessionId leaked in deck_work_route output');
      assert.equal(serialized.includes('orca-session:'), false, 'raw sessionKey leaked in deck_work_route output');
      assert.equal(serialized.includes('orca-mcp:'), false, 'raw processSessionId leaked in deck_work_route output');
    } finally {
      await mcp.close();
    }

    // Check worker logs and WorkRoute pushed snapshots for zero leakage
    const allLogs = worker.logs.join('\n');
    assert.equal(allLogs.includes(secretHostSid), false, 'raw host sessionId leaked in worker logs');
    assert.equal(allLogs.includes('orca-session:'), false, 'raw sessionKey leaked in worker logs');
    const allPosts = JSON.stringify(workRoutePosts(worker));
    assert.equal(allPosts.includes(secretHostSid), false, 'raw host sessionId leaked in deck.workroute.changed');
    assert.equal(allPosts.includes('orca-session:'), false, 'raw sessionKey leaked in deck.workroute.changed');

    // Verify JSONL ledger file on disk has NO orcaSessionId field
    const wrDir = path.join(dataDir, 'work-route');
    const files = (await fs.readdir(wrDir)).filter((f) => f.endsWith('.jsonl'));
    assert.ok(files.length >= 1, 'expected JSONL v4 ledger file under <dataDir>/work-route/');
    const ledgerText = await fs.readFile(path.join(wrDir, files[0]), 'utf8');
    assert.equal(ledgerText.includes('orcaSessionId'), false, 'v0.2 must NOT persist orcaSessionId in ledger');
    for (const line of ledgerText.trim().split('\n')) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      assert.equal(parsed.v, 4);
      assert.equal('orcaSessionId' in parsed, false);
    }
  });

  test('ledger imports v0.1 v3 JSON from realHome once (read-only, untouched) and redacts secrets', async () => {
    const root = await makeRoot('v3-migrate');
    const dataDir = path.join(root, 'data');
    const realHome = path.join(root, 'real-home');
    const ws = path.join(root, 'legacy-repo');
    await fs.mkdir(ws, { recursive: true });

    // Compute exact wsHash used by work-route-ledger (sha256(rootKey) matching workspaceKeyOf)
    const runtimeProbe = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir: path.join(root, 'probe-data'),
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    const canonicalWs = await runtimeProbe.assembly.canonicalKey(ws);
    const snapProbe = await runtimeProbe.workRoute.snapshot({ cwd: canonicalWs, focusedWorkspaceId: null });
    const rootKey = snapProbe.rootKey;
    await runtimeProbe.dispose();

    // Compute exact wsHash used by work-route-ledger (djb2 + fnv1a, matching v0.1 chainRootHash)
    const djb2 = (s: string): string => {
      let h = 5381;
      for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
      return (`0000000${h.toString(16)}`).slice(-8);
    };
    const fnv = (s: string): string => {
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i += 1) {
        h = (h ^ s.charCodeAt(i)) >>> 0;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return (`0000000${h.toString(16)}`).slice(-8);
    };
    const wsHash = djb2(rootKey) + fnv(rootKey);
    const v3Dir = path.join(realHome, '.dsh', 'mattskillsdeck', 'work-path');
    await fs.mkdir(v3Dir, { recursive: true });
    const v3File = path.join(v3Dir, `${wsHash}.json`);
    const now = Date.now();
    const v3Content = JSON.stringify({
      v: 3,
      at: now - 1000,
      backend: 'markdown',
      workers: [
        {
          session: 'legacy-session-abc',
          label: 'Old Worker',
          labelAt: now - 1000,
          entries: [
            { ticketKey: '77', title: 'Migrated ticket', action: 'edit', actionAt: now - 2000, source: 'auto', hasWork: true },
            { ticketKey: '78', title: 'Expired 35d ago', action: 'edit', actionAt: now - 35 * DAY_MS, source: 'auto', hasWork: true },
          ],
        },
      ],
    });
    await fs.writeFile(v3File, v3Content, 'utf8');

    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      realHomeDir: realHome,
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    try {
      const snap = await runtime.workRoute.snapshot({ cwd: canonicalWs, focusedWorkspaceId: null });
      const keys = snap.tickets.map((t) => t.ticketKey);
      assert.ok(keys.includes('77'), 'v3 fresh ticket must be imported');
      assert.equal(keys.includes('78'), false, 'v3 ticket older than 30 days must be trimmed');

      // Original v3 file must remain untouched on disk
      assert.equal(await fs.readFile(v3File, 'utf8'), v3Content);

      // New v4 JSONL file exists under <dataDir>/work-route/<wsHash>.jsonl
      const v4File = path.join(dataDir, 'work-route', `${wsHash}.jsonl`);
      const v4Text = await fs.readFile(v4File, 'utf8');
      assert.equal(v4Text.includes('legacy-session-abc'), false, 'non-scheme legacy session must be hashed to legacy:<hex>');
      assert.ok(v4Text.includes('"v":4'));

      // Privacy scrub: credential-like title is redacted before persisting to JSONL
      const secretToken = 'ghp_1234567890abcdefghij1234567890abcd';
      const noteRes = await runtime.workRoute.note({
        rootKey,
        sessionId: 'orca-mcp:111-deadbeef',
        ticketKey: '88',
        title: `Fix leak ${secretToken}`,
        action: 'report',
        source: 'reported',
        backend: 'markdown',
      });
      assert.equal(noteRes.ok, true);
      const v4After = await fs.readFile(v4File, 'utf8');
      assert.equal(v4After.includes(secretToken), false, 'credential pattern must never be written to ledger');
    } finally {
      await runtime.dispose();
    }
  });

  test('ledger enforces 24h active window, 30d retention & 2 MiB cap via compaction', async () => {
    const root = await makeRoot('ledger-limits');
    const dataDir = path.join(root, 'data');
    const ws = path.join(root, 'repo');
    await fs.mkdir(ws, { recursive: true });

    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    try {
      const canonicalWs = await runtime.assembly.canonicalKey(ws);
      const initSnap = await runtime.workRoute.snapshot({ cwd: canonicalWs, focusedWorkspaceId: null });
      const rootKey = initSnap.rootKey;
      const djb2 = (s: string): string => {
        let h = 5381;
        for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
        return (`0000000${h.toString(16)}`).slice(-8);
      };
      const fnv = (s: string): string => {
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i += 1) {
          h = (h ^ s.charCodeAt(i)) >>> 0;
          h = Math.imul(h, 0x01000193) >>> 0;
        }
        return (`0000000${h.toString(16)}`).slice(-8);
      };
      const wsHash = djb2(rootKey) + fnv(rootKey);
      const ledgerFile = path.join(dataDir, 'work-route', `${wsHash}.jsonl`);

      // Seed a >2 MiB JSONL file with old (31d), stale (26h), and fresh (<1h) entries in a fresh runtime
      await runtime.dispose();
      const now = Date.now();
      const lines: string[] = [];
      lines.push(JSON.stringify({ v: 4, ts: now - 31 * DAY_MS, kind: 'write', backend: 'markdown', sessionKey: 'orca-mcp:1-00000001', ticketKey: '1', title: 'Too old', action: 'edit', source: 'auto', hasWork: true }));
      lines.push(JSON.stringify({ v: 4, ts: now - 26 * 60 * 60 * 1000, kind: 'write', backend: 'markdown', sessionKey: 'orca-mcp:1-00000002', ticketKey: '2', title: 'Stale 26h', action: 'edit', source: 'auto', hasWork: true }));
      const padTitle = 'A'.repeat(70);
      // ~220 B per line -> ~10,500 lines > 2 MiB (2,097,152 B)
      for (let i = 0; i < 10_600; i += 1) {
        lines.push(JSON.stringify({
          v: 4,
          ts: now - 100_000 + i,
          kind: 'write',
          backend: 'markdown',
          sessionKey: `orca-mcp:1-${String(i).padStart(8, '0')}`,
          ticketKey: String(1000 + i),
          title: `${padTitle}${i}`,
          action: 'report',
          source: 'reported',
          hasWork: false,
        }));
      }
      await fs.mkdir(path.dirname(ledgerFile), { recursive: true });
      await fs.writeFile(ledgerFile, `${lines.join('\n')}\n`, 'utf8');
      assert.ok((await fs.stat(ledgerFile)).size > 2 * 1024 * 1024);

      const rt2 = await loadDeckCoreRuntime({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        pluginVersion: '0.2.0',
        disableIpc: true,
      });
      try {
        // Trigger compaction by appending one new record
        const noted = await rt2.workRoute.note({
          rootKey,
          sessionId: 'orca-mcp:2-ffffffff',
          ticketKey: '99999',
          title: 'Newest',
          action: 'report',
          source: 'reported',
          backend: 'markdown',
        });
        assert.equal(noted.ok, true);
        const compactedSize = (await fs.stat(ledgerFile)).size;
        assert.ok(compactedSize <= 2 * 1024 * 1024, `expected compacted ledger <= 2 MiB, got ${compactedSize}`);
        const snap = await rt2.workRoute.snapshot({ cwd: canonicalWs, focusedWorkspaceId: null });
        assert.equal(snap.tickets.some((t) => t.ticketKey === '1'), false, '31d record must be dropped');
        assert.equal(snap.tickets.some((t) => t.ticketKey === '99999' && t.state === 'done'), true, 'newest record must survive compaction');
      } finally {
        await rt2.dispose();
      }
    } finally {
      await runtime.dispose().catch(() => {});
    }
  });
});

describe('WorkRoute: M14 Level 1/2/3 session identity chain', () => {
  test('M14: two createThinMcpServer() instances produce distinct processSessionIds and collect callerMeta env vars', async () => {
    const mcpMod = (await import(pathToFileURL(path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs')).href)) as {
      createThinMcpServer: (opts?: { dataDir?: string; env?: Record<string, string | undefined> }) => {
        sessionId: string;
        callerMeta: Record<string, unknown>;
        close(): Promise<void>;
      };
    };
    const root = await makeRoot('m14-mcp');
    const s1 = mcpMod.createThinMcpServer({
      dataDir: path.join(root, 'd1'),
      env: { ORCA_AGENT_SESSION_ID: 'agent-sess-1', CLAUDE_CODE_SESSION_ID: 'claude-sess-1' },
    });
    const s2 = mcpMod.createThinMcpServer({
      dataDir: path.join(root, 'd2'),
      env: { ORCA_TERMINAL_HANDLE: 'term-9', ORCA_PANE_KEY: 'pane-9' },
    });
    try {
      assert.match(s1.sessionId, /^orca-mcp:\d+-[0-9a-f]{8}$/);
      assert.match(s2.sessionId, /^orca-mcp:\d+-[0-9a-f]{8}$/);
      assert.notEqual(s1.sessionId, s2.sessionId, 'two MCP servers must NEVER share the same processSessionId');
      assert.deepEqual(s1.callerMeta, {
        processSessionId: s1.sessionId,
        orcaAgentSessionId: 'agent-sess-1',
        providerSessionId: 'claude-sess-1',
      });
      assert.deepEqual(s2.callerMeta, {
        processSessionId: s2.sessionId,
        terminalHandle: 'term-9',
        paneKey: 'pane-9',
      });
    } finally {
      await s1.close();
      await s2.close();
    }
  });

  test('Level 1 env priority, Level 2 single-active correlation, and Level 3 fallback', async () => {
    const root = await makeRoot('id-chain');
    const ws = path.join(root, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir: path.join(root, 'data'),
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    try {
      const wr = runtime.workRoute;
      await wr.syncWorkspaces([
        { id: 'ws-1', kind: 'worktree', name: 'repo', projectId: 'p1', path: ws, branch: 'main', hostId: 'local' },
      ]);
      const snap = await wr.snapshot({ cwd: ws, focusedWorkspaceId: 'ws-1' });
      const rootKey = snap.rootKey;

      wr.observeAgents('ws-1', [
        { terminalId: 'term-A', title: 'Agent A', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: 'orca-sid-A' },
      ]);

      // Level 1: ORCA_AGENT_SESSION_ID wins over CLAUDE_CODE_SESSION_ID when both present
      const l1Agent = wr.resolveSessionKey({
        processSessionId: 'orca-mcp:1-aaaaaaaa',
        callerMeta: { orcaAgentSessionId: 'orca-sid-A', providerSessionId: 'claude-other' },
        rootKey,
      });
      assert.equal(l1Agent.level, 1);
      assert.equal(l1Agent.sessionKey, 'orca-session:orca-sid-A');
      assert.equal(l1Agent.terminalId, 'term-A');

      // Level 1: ORCA_TERMINAL_HANDLE
      const l1Term = wr.resolveSessionKey({
        processSessionId: 'orca-mcp:1-bbbbbbbb',
        callerMeta: { terminalHandle: 'term-A' },
        rootKey,
      });
      assert.equal(l1Term.level, 1);
      assert.equal(l1Term.sessionKey, 'orca-term:term-A');
      assert.equal(l1Term.terminalId, 'term-A');

      // Level 1: CLAUDE_CODE_SESSION_ID verified against agents.list.sessionId
      const l1ProviderHit = wr.resolveSessionKey({
        processSessionId: 'orca-mcp:1-cccccccc',
        callerMeta: { providerSessionId: 'orca-sid-A' },
        rootKey,
      });
      assert.equal(l1ProviderHit.level, 1);
      assert.equal(l1ProviderHit.sessionKey, 'orca-session:orca-sid-A');

      // CLAUDE_CODE_SESSION_ID NOT matching agents.list.sessionId does NOT become Level 1
      const l2FromUnmatchedProvider = wr.resolveSessionKey({
        processSessionId: 'orca-mcp:1-dddddddd',
        callerMeta: { providerSessionId: 'unverified-claude-id' },
        rootKey,
      });
      assert.equal(l2FromUnmatchedProvider.level, 2);
      assert.equal(l2FromUnmatchedProvider.correlation, 'single-active');
      assert.equal(l2FromUnmatchedProvider.sessionKey, 'orca-mcp:1-dddddddd', 'Level 2 must keep Level 3 processSessionId as ledger key');
      assert.equal(l2FromUnmatchedProvider.terminalId, 'term-A');

      // With 2 unclaimed working agents -> Level 3 (never guesses!)
      wr.observeAgents('ws-1', [
        { terminalId: 'term-A', title: 'Agent A', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: 'orca-sid-A' },
        { terminalId: 'term-B', title: 'Agent B', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: 'orca-sid-B' },
      ]);
      const l3Ambiguous = wr.resolveSessionKey({
        processSessionId: 'orca-mcp:1-eeeeeeee',
        callerMeta: {},
        rootKey,
      });
      assert.equal(l3Ambiguous.level, 3);
      assert.equal(l3Ambiguous.sessionKey, 'orca-mcp:1-eeeeeeee');
      assert.equal(l3Ambiguous.terminalId, null);
      assert.equal(l3Ambiguous.correlation, undefined);
    } finally {
      await runtime.dispose();
    }
  });
});

describe('WorkRoute: M20 status bar states, length budget & zero deck-counts references', () => {
  test('M20: all deck-workroute and deck-env states (zh/en) stay <= 64 chars with valid icon & tone', () => {
    const counts: {
      cwd: string | null;
      workspaceName: string;
      backendId: string | null;
      ready: number;
      bugs: number;
      diagnostics: number;
      checksPassed: number;
      checksTotal: number;
      degraded: boolean;
    } = {
      cwd: '/workspaces/deck',
      workspaceName: 'deck',
      backendId: 'github',
      ready: 3,
      bugs: 1,
      diagnostics: 2,
      checksPassed: 6,
      checksTotal: 6,
      degraded: false,
    };
    const mkWorkRoute = (state: 'blocked' | 'waiting' | 'working', ticketKey = '42'): WorkRouteSnapshotData => ({
      at: Date.now(),
      workspaceId: 'ws-1',
      workspaceName: 'deck',
      rootKey: 'rk',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey,
          state,
          presence: 'live',
          live: true,
          lastActivityAt: Date.now(),
          workspaceIds: ['ws-1'],
          terminalIds: ['term-1'],
          sessionLabels: ['Agent'],
          sources: ['reported'],
          correlated: false,
        },
      ],
      counts: {
        blocked: state === 'blocked' ? 1 : 0,
        waiting: state === 'waiting' ? 1 : 0,
        working: state === 'working' ? 1 : 0,
        done: 0,
        stale: 0,
        activeSessions: 2,
        idleTerminals: 0,
      },
      idleTerminals: [],
    });

    const samples: Array<{
      label: string;
      counts: typeof counts;
      options?: Parameters<typeof formatStatusBarItems>[2];
      expectWrIcon: StatusBarIcon;
      expectWrTone: StatusBarTone;
      expectEnvIcon: StatusBarIcon;
      expectEnvTone: StatusBarTone;
    }> = [
      { label: 'wr-hint', counts, options: { workRouteHint: { label: '打开 WorkRoute', view: 'workroute' } }, expectWrIcon: 'layers', expectWrTone: 'accent', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'blocked', counts, options: { workRoute: mkWorkRoute('blocked') }, expectWrIcon: 'error', expectWrTone: 'danger', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'waiting', counts, options: { workRoute: mkWorkRoute('waiting') }, expectWrIcon: 'warning', expectWrTone: 'warning', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'working', counts, options: { workRoute: mkWorkRoute('working') }, expectWrIcon: 'activity', expectWrTone: 'accent', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'idle-bug', counts, options: {}, expectWrIcon: 'layers', expectWrTone: 'danger', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'idle-triage', counts: { ...counts, bugs: 0, checksPassed: 4 }, options: {}, expectWrIcon: 'layers', expectWrTone: 'warning', expectEnvIcon: 'warning', expectEnvTone: 'warning' },
      { label: 'idle-clean', counts: { ...counts, bugs: 0, diagnostics: 0, degraded: true }, options: {}, expectWrIcon: 'layers', expectWrTone: 'neutral', expectEnvIcon: 'error', expectEnvTone: 'danger' },
      { label: 'refreshing', counts, options: { refreshing: true, envHint: { reason: '无存活终端' } }, expectWrIcon: 'layers', expectWrTone: 'danger', expectEnvIcon: 'refresh', expectEnvTone: 'neutral' },
      { label: 'env-hint', counts, options: { envHint: { reason: '无存活终端' } }, expectWrIcon: 'layers', expectWrTone: 'danger', expectEnvIcon: 'error', expectEnvTone: 'danger' },
      { label: 'no-ws', counts: { ...counts, cwd: null }, options: {}, expectWrIcon: 'layers', expectWrTone: 'neutral', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
      { label: 'long-key', counts, options: { workRoute: mkWorkRoute('blocked', 'very-long-ticket-identifier-123456789012345678901234567890') }, expectWrIcon: 'error', expectWrTone: 'danger', expectEnvIcon: 'check', expectEnvTone: 'neutral' },
    ];

    for (const locale of ['zh', 'en'] as const) {
      for (const sample of samples) {
        const items = formatStatusBarItems(sample.counts as never, locale, sample.options);
        assert.deepEqual(items.map((i) => i.id), ['deck-workroute', 'deck-env'], `${sample.label}/${locale}`);
        const [wrItem, envItem] = items;
        assert.equal(wrItem.icon, sample.expectWrIcon, `${sample.label}/${locale} wr icon`);
        assert.equal(wrItem.tone, sample.expectWrTone, `${sample.label}/${locale} wr tone`);
        assert.equal(envItem.icon, sample.expectEnvIcon, `${sample.label}/${locale} env icon`);
        assert.equal(envItem.tone, sample.expectEnvTone, `${sample.label}/${locale} env tone`);
        for (const item of items) {
          assert.ok(ALLOWED_ICONS.has(item.icon), `invalid icon ${item.icon}`);
          assert.ok(ALLOWED_TONES.has(item.tone), `invalid tone ${item.tone}`);
          assert.ok(item.text.length > 0 && item.text.length <= STATUS_BAR_TEXT_MAX_LENGTH, `${sample.label}/${locale} ${item.id} len=${item.text.length}`);
          assert.ok(item.tooltip.length > 0 && item.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH, `${sample.label}/${locale} ${item.id} tooltip len=${item.tooltip.length}`);
        }
      }
    }

    // Exact §7.1 Chinese & English samples
    const [blockedZh] = formatStatusBarItems(counts, 'zh', { workRoute: mkWorkRoute('blocked') });
    const [blockedEn] = formatStatusBarItems(counts, 'en', { workRoute: mkWorkRoute('blocked') });
    assert.equal(blockedZh.text, 'Deck #42 阻塞 · 2运行');
    assert.equal(blockedEn.text, 'Deck #42 blocked · 2 active');
    const [waitingZh] = formatStatusBarItems(counts, 'zh', { workRoute: mkWorkRoute('waiting') });
    const [waitingEn] = formatStatusBarItems(counts, 'en', { workRoute: mkWorkRoute('waiting') });
    assert.equal(waitingZh.text, 'Deck #42 待输入 · 2运行');
    assert.equal(waitingEn.text, 'Deck #42 waiting · 2 active');
    const [workingZh] = formatStatusBarItems(counts, 'zh', { workRoute: mkWorkRoute('working') });
    const [workingEn] = formatStatusBarItems(counts, 'en', { workRoute: mkWorkRoute('working') });
    assert.equal(workingZh.text, 'Deck #42 运行中 · 可接 3');
    assert.equal(workingEn.text, 'Deck #42 working · 3 ready');
  });

  test('zero remaining deck-counts statusBar references in plugin source & manifest', async () => {
    const manifest = await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8');
    assert.equal(manifest.includes('deck-counts'), false, 'orca-plugin.json still references deck-counts');
    const srcEntries = await fs.readdir(path.join(PLUGIN_ROOT, 'src'), { withFileTypes: true });
    for (const entry of srcEntries) {
      if (!entry.isFile() || !/\.(ts|js|d\.ts)$/.test(entry.name)) continue;
      const content = await fs.readFile(path.join(PLUGIN_ROOT, 'src', entry.name), 'utf8');
      assert.equal(content.includes('deck-counts'), false, `plugins/mattpocock-deck/src/${entry.name} still references deck-counts`);
    }
  });
});

describe('WorkRoute: blind-spot 3-source degradation & focus-active-ticket command', () => {
  test('blind-spot (Hook never fires): 3-source closure (ledger + agents + worktree naming) works cleanly', async () => {
    const { worker, host } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [],
        'ws-wt': [
          { terminalId: 'term-ssh', title: 'Codex CLI', agent: 'codex', state: 'waiting', stateStartedAt: Date.now() - 1000, sessionId: 'sid-ssh' },
        ],
      },
      includeTicketWorktree: true,
      ticketWorktreeName: 'ticket-md04-auth-flow',
    });

    // Without ever firing agent.tool.after, status bar & focus-active-ticket see md04 waiting from worktree + agents.list!
    await waitUntil(() => (lastStatusBarEntries(host)['deck-workroute']?.text ?? '').includes('#md04'), 'blind-spot status bar reflects worktree ticket');
    assert.equal(lastStatusBarEntries(host)['deck-workroute']?.text, 'Deck #md04 待输入 · 1运行');

    const focused = (await worker.command('mattpocock-deck.focus-active-ticket')) as {
      focused: boolean;
      targetKind?: string;
      terminalId?: string;
      ticketKey?: string;
      workspaceId?: string;
    };
    assert.deepEqual(focused, { focused: true, targetKind: 'terminal', terminalId: 'term-ssh', ticketKey: 'md04', workspaceId: 'ws-wt' });
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-ssh' }]);
  });

  test('focus-active-ticket picks blocked > waiting > working (focused workspace first) and falls back to 15s deck-env danger hint', async () => {
    // 1. Priority test via pure shared selector:
    const now = Date.now();
    const picked = pickMostUrgentTicket(
      [
        { ticketKey: '1', state: 'working', live: true, workspaceIds: ['ws-focused'], terminalIds: ['t-work'], lastActivityAt: now },
        { ticketKey: '2', state: 'waiting', live: true, workspaceIds: ['ws-other'], terminalIds: ['t-wait'], lastActivityAt: now - 100 },
        { ticketKey: '3', state: 'blocked', live: true, workspaceIds: ['ws-other'], terminalIds: ['t-block'], lastActivityAt: now - 500 },
      ],
      'ws-focused',
      { requireTerminal: true },
    );
    assert.equal(picked?.ticketKey, '3');

    const pickedFocused = pickMostUrgentTicket(
      [
        { ticketKey: '1', state: 'working', live: true, workspaceIds: ['ws-other'], terminalIds: ['t-other'], lastActivityAt: now },
        { ticketKey: '2', state: 'working', live: true, workspaceIds: ['ws-focused'], terminalIds: ['t-focused'], lastActivityAt: now - 500 },
      ],
      'ws-focused',
      { requireTerminal: true },
    );
    assert.equal(pickedFocused?.ticketKey, '2');

    // Done / exited tickets are NEVER picked for focus
    const pickedNone = pickMostUrgentTicket(
      [
        { ticketKey: '4', state: 'done', live: true, workspaceIds: ['ws-focused'], terminalIds: ['t-done'], lastActivityAt: now },
        { ticketKey: '5', state: 'blocked', live: false, workspaceIds: ['ws-focused'], terminalIds: ['t-dead'], lastActivityAt: now },
      ],
      'ws-focused',
      { requireTerminal: true },
    );
    assert.equal(pickedNone, null);

    // 2. End-to-end command with NO live active sessions -> sets 15s danger hint on deck-env
    const { worker, host } = await mountWorkRouteApp({
      agentsByWorkspace: { 'ws-a': [] },
      includeTicketWorktree: false,
    });
    const noLive = (await worker.command('mattpocock-deck.focus-active-ticket')) as {
      focused: boolean;
      targetKind?: string;
      reason?: string;
    };
    assert.deepEqual(noLive, { focused: false, targetKind: 'none', reason: 'no_active_session' });
    assert.equal(host.callsOf('terminal.focus').length, 0);
    assert.equal(lastStatusBarEntries(host)['deck-env']?.text, '命令失败 · 无活跃在办会话');
    assert.equal(lastStatusBarEntries(host)['deck-env']?.tone, 'danger');
    assert.equal(lastStatusBarEntries(host)['deck-env']?.icon, 'error');

    // 3. EnvHintController expiration reverts automatically
    let expiredCount = 0;
    const hintCtrl = createEnvHintController(() => {
      expiredCount += 1;
    }, 60);
    try {
      hintCtrl.set({ zh: '无存活终端', en: 'No live terminal' });
      assert.deepEqual(hintCtrl.current('zh'), { reason: '无存活终端' });
      assert.deepEqual(hintCtrl.current('en'), { reason: 'No live terminal' });
      await waitUntil(() => expiredCount === 1, 'env hint expires automatically');
      assert.equal(hintCtrl.current('zh'), null);
    } finally {
      hintCtrl.dispose();
    }
  });

  test('focus-active-ticket handles terminal.focus action_failed by setting deck-env danger hint', async () => {
    const { worker, host } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [],
        'ws-wt': [
          { terminalId: 'term-gone', title: 'Exited', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: 'sid-gone' },
        ],
      },
      includeTicketWorktree: true,
      terminalFocusResult: () => {
        throw hostError('action_failed', 'terminal_exited');
      },
    });

    const res = (await worker.command('mattpocock-deck.focus-active-ticket')) as { focused: boolean; reason?: string };
    assert.equal(res.focused, false);
    assert.equal(res.reason, 'action_failed');
    assert.equal(lastStatusBarEntries(host)['deck-env']?.text, '命令失败 · 终端已退出');
    assert.equal(lastStatusBarEntries(host)['deck-env']?.tone, 'danger');
  });
});

describe('Issue #17: WorkRoute RPCs (snapshot / focus / reopen / dismiss / release / intent.ack)', () => {
  test('deck.workroute.snapshot reconciles agents.list and returns priority-sorted tickets & counts', async () => {
    const now = Date.now();
    const { worker, host, wsA } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [
          { terminalId: 'term-w', title: 'Working Agent', agent: 'claude', state: 'working', stateStartedAt: now - 1000, sessionId: 'sid-w' },
          { terminalId: 'term-b', title: 'Blocked Agent', agent: 'claude', state: 'blocked', stateStartedAt: now - 2000, sessionId: 'sid-b' },
        ],
        'ws-wt': [
          { terminalId: 'term-wt', title: 'Waiting Agent', agent: 'codex', state: 'waiting', stateStartedAt: now - 1500, sessionId: 'sid-wt' },
        ],
      },
      includeTicketWorktree: true,
      ticketWorktreeName: 'ticket-md04-auth-flow',
    });

    // Bind two tickets in ws-a via hook
    await worker.hooks.fire('agent.tool.after', {
      tool: 'mcp__mattpocock-deck__deck_issue_report',
      input: { key: '10' },
      output: { structuredContent: { status: 'ok', data: { key: '10' } } },
      terminalId: 'term-w',
      workspaceId: 'ws-a',
      agent: 'claude',
    });
    await worker.hooks.fire('agent.tool.after', {
      tool: 'mcp__mattpocock-deck__deck_issue_report',
      input: { key: '11' },
      output: { structuredContent: { status: 'ok', data: { key: '11' } } },
      terminalId: 'term-b',
      workspaceId: 'ws-a',
      agent: 'claude',
    });
    await pause(30);

    const beforeAgentsCalls = host.callsOf('agents.list').length;
    const snap = (await callRpc(worker, 'deck.workroute.snapshot', { cwd: wsA })) as WorkRouteSnapshotData;
    assert.ok(host.callsOf('agents.list').length > beforeAgentsCalls, 'snapshot must reconcile agents.list for workspace scope');
    assert.equal(snap.liveStatusAvailable, true);
    assert.deepEqual(snap.tickets.map((t) => [t.ticketKey, t.state, t.presence]), [
      ['11', 'blocked', 'live'],
      ['md04', 'waiting', 'live'],
      ['10', 'working', 'live'],
    ]);
    assert.equal(snap.counts.blocked, 1);
    assert.equal(snap.counts.waiting, 1);
    assert.equal(snap.counts.working, 1);
  });

  test('deck.workroute.focus handles focused, preempted ({ focused: false }), action_failed -> exited, and unavailable', async () => {
    let focusBehavior: 'focused' | 'preempted' | 'action_failed' | 'unavailable' = 'focused';
    const { worker, host, wsA } = await mountWorkRouteApp({
      agentsByWorkspace: {
        'ws-a': [],
        'ws-wt': [
          { terminalId: 'term-live-1', title: 'Live WT', agent: 'claude', state: 'working', stateStartedAt: Date.now(), sessionId: 'sid-1' },
        ],
      },
      includeTicketWorktree: true,
      ticketWorktreeName: 'ticket-42-focus-test',
      terminalFocusResult: () => {
        if (focusBehavior === 'focused') return { focused: true };
        if (focusBehavior === 'preempted') return { focused: false };
        if (focusBehavior === 'action_failed') throw hostError('action_failed', 'terminal_exited');
        throw hostError('unavailable', 'renderer_unavailable');
      },
    });

    // 1. focused: true
    const okRes = (await callRpc(worker, 'deck.workroute.focus', { terminalId: 'term-live-1', ticketKey: '42' })) as WorkRouteFocusResult;
    assert.equal(okRes.ok, true);
    assert.equal(okRes.focused, true);
    assert.equal(okRes.status, 'focused');

    // 2. focused: false -> soft preempted warning
    focusBehavior = 'preempted';
    const preRes = (await callRpc(worker, 'deck.workroute.focus', { terminalId: 'term-live-1', ticketKey: '42' })) as WorkRouteFocusResult;
    assert.equal(preRes.ok, true);
    assert.equal(preRes.focused, false);
    assert.equal(preRes.status, 'preempted');

    // 3. unavailable -> desktop-only message
    focusBehavior = 'unavailable';
    const unavailRes = (await callRpc(worker, 'deck.workroute.focus', { terminalId: 'term-live-1', ticketKey: '42' })) as WorkRouteFocusResult;
    assert.equal(unavailRes.ok, false);
    assert.equal(unavailRes.status, 'unavailable');

    // 4. action_failed (terminal_exited) -> immediately removes live state and demotes row to exited + emits deck.workroute.changed
    const postsBefore = workRoutePosts(worker).length;
    focusBehavior = 'action_failed';
    const exitedRes = (await callRpc(worker, 'deck.workroute.focus', { terminalId: 'term-live-1', ticketKey: '42' })) as WorkRouteFocusResult;
    assert.equal(exitedRes.ok, false);
    assert.equal(exitedRes.status, 'exited');
    const rowAfter = exitedRes.snapshot?.tickets.find((t) => t.ticketKey === '42');
    assert.equal(rowAfter?.presence, 'exited', 'row must immediately demote to exited');
    assert.equal(rowAfter?.live, false);
    assert.equal(rowAfter?.state, 'done');
    assert.ok(workRoutePosts(worker).length > postsBefore, 'exited demotion must broadcast deck.workroute.changed');
    // Confirm subsequent non-reconciling snapshot also reflects exited
    const snap = (await callRpc(worker, 'deck.workroute.snapshot', { cwd: wsA, reconcile: false })) as WorkRouteSnapshotData;
    assert.equal(snap.tickets.find((t) => t.ticketKey === '42')?.presence, 'exited');
    assert.ok(host.callsOf('terminal.focus').length >= 4);
  });

  test('deck.workroute.reopen supports openWorkspace, missing workspace -> worktree-deleted, and newSession (T1 launch)', async () => {
    const rootTmp = await makeRoot('reopen-ws');
    const wsMainPath = path.join(rootTmp, 'main');
    const wsWtPath = path.join(rootTmp, 'ticket-77-reopen');
    await fs.mkdir(wsMainPath, { recursive: true });
    await fs.mkdir(wsWtPath, { recursive: true });
    const workspacesRef: Array<Record<string, unknown>> = [
      { id: 'ws-a', kind: 'worktree', name: 'main', projectId: 'proj-1', path: wsMainPath, branch: 'main', hostId: 'local' },
      { id: 'ws-wt', kind: 'worktree', name: 'ticket-77-reopen', projectId: 'proj-1', path: wsWtPath, branch: 'ticket-77-reopen', hostId: 'local' },
    ];
    const { worker, host } = await mountWorkRouteApp({
      workspacesRef,
      agentsByWorkspace: { 'ws-a': [], 'ws-wt': [] },
    });

    // 1. openWorkspace calls workspace.open({ workspaceId })
    const openRes = (await callRpc(worker, 'deck.workroute.reopen', {
      action: 'openWorkspace',
      ticketKey: '77',
      workspaceId: 'ws-wt',
      cwd: wsMainPath,
    })) as WorkRouteReopenResult;
    assert.equal(openRes.ok, true);
    assert.equal(openRes.status, 'opened');
    assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-wt' }]);

    // 2. newSession calls T1 agent.launch with ticket context prompt + optional terminal.focus
    const launchRes = (await callRpc(worker, 'deck.workroute.reopen', {
      action: 'newSession',
      ticketKey: '77',
      workspaceId: 'ws-wt',
      cwd: wsMainPath,
      title: 'Reopen test',
    })) as WorkRouteReopenResult;
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.status, 'launched');
    assert.equal(launchRes.terminalId, 'term-launched-new');
    assert.equal(launchRes.focused, true);
    const launches = host.callsOf('agent.launch') as Array<{ workspaceId: string; agent: string; prompt: string }>;
    assert.equal(launches.length, 1);
    assert.equal(launches[0]?.workspaceId, 'ws-wt');
    assert.ok(launches[0]?.prompt.includes('#77'));
    assert.ok(launches[0]?.prompt.includes('Reopen test'));
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-launched-new' }]);

    // 3. If workspace disappeared from workspace.list -> marks worktree-deleted
    workspacesRef.splice(1, 1);
    const deletedRes = (await callRpc(worker, 'deck.workroute.reopen', {
      action: 'openWorkspace',
      ticketKey: '77',
      workspaceId: 'ws-wt',
      cwd: wsMainPath,
    })) as WorkRouteReopenResult;
    assert.equal(deletedRes.ok, false);
    assert.equal(deletedRes.status, 'worktree-deleted');
    const row = deletedRes.snapshot?.tickets.find((t) => t.ticketKey === '77');
    assert.equal(row?.presence, 'worktree-deleted');
    assert.equal(row?.state, 'stale');
  });

  test('deck.workroute.dismiss hides worktree-deleted row via JSONL v4 ledger and broadcasts deck.workroute.changed', async () => {
    const rootTmp = await makeRoot('dismiss-ws');
    const wsMainPath = path.join(rootTmp, 'main');
    const wsWtPath = path.join(rootTmp, 'ticket-88-deleted-wt');
    await fs.mkdir(wsMainPath, { recursive: true });
    await fs.mkdir(wsWtPath, { recursive: true });
    const workspacesRef: Array<Record<string, unknown>> = [
      { id: 'ws-a', kind: 'worktree', name: 'main', projectId: 'proj-1', path: wsMainPath, branch: 'main', hostId: 'local' },
      { id: 'ws-wt', kind: 'worktree', name: 'ticket-88-deleted-wt', projectId: 'proj-1', path: wsWtPath, branch: 'ticket-88-deleted-wt', hostId: 'local' },
    ];
    const { worker, dataDir } = await mountWorkRouteApp({
      workspacesRef,
      agentsByWorkspace: { 'ws-a': [], 'ws-wt': [] },
    });

    // Simulate worktree deletion: remove from host workspace.list and emit workspace.removed
    workspacesRef.splice(1, 1);
    worker.emit('workspace.removed', { workspaceId: 'ws-wt', workspaceListId: 'ws-wt', kind: 'worktree', path: wsWtPath } as never);
    await pause(40);
    const before = (await callRpc(worker, 'deck.workroute.snapshot', { cwd: wsMainPath, reconcile: false })) as WorkRouteSnapshotData;
    assert.equal(before.tickets.find((t) => t.ticketKey === '88')?.presence, 'worktree-deleted');

    const postsBefore = workRoutePosts(worker).length;
    const dismissRes = (await callRpc(worker, 'deck.workroute.dismiss', { ticketKey: '88', cwd: wsMainPath })) as WorkRouteDismissResult;
    assert.equal(dismissRes.ok, true);
    assert.equal(dismissRes.dismissed, true);
    assert.equal(dismissRes.snapshot?.tickets.find((t) => t.ticketKey === '88'), undefined, 'dismissed ticket must disappear from snapshot');
    assert.ok(workRoutePosts(worker).length > postsBefore, 'dismiss must broadcast deck.workroute.changed');

    // Verify JSONL v4 ledger contains kind: 'dismiss', action: 'dismiss'
    const wrDir = path.join(dataDir, 'work-route');
    const files = await fs.readdir(wrDir);
    assert.ok(files.some((f) => f.endsWith('.jsonl')));
    const content = await fs.readFile(path.join(wrDir, files.find((f) => f.endsWith('.jsonl'))!), 'utf8');
    const lines = content.trim().split('\n').map((l) => JSON.parse(l) as { kind: string; action: string; ticketKey: string });
    assert.ok(lines.some((l) => l.kind === 'dismiss' && l.action === 'dismiss' && l.ticketKey === '88'));
  });

  test('deck.workroute.release releases hasWork=false entries and blocks hasWork=true entries', async () => {
    const { worker, wsA, dataDir } = await mountWorkRouteApp({
      agentsByWorkspace: { 'ws-a': [] },
      includeTicketWorktree: false,
    });
    await callRpc(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });

    // Create a map + two child tickets in the same effort -> distinct keys 01 and 02
    const map = (await callRpc(worker, 'deck.tickets.create', { cwd: wsA, kind: 'map', title: 'Release test map' })) as {
      ok: boolean;
      data: { key: string; ticket: { effortId: string } };
    };
    assert.equal(map.ok, true);
    const t1 = (await callRpc(worker, 'deck.tickets.create', {
      cwd: wsA,
      kind: 'map-ticket',
      parentKey: map.data.key,
      effort: map.data.ticket.effortId,
      label: 'wayfinder:task',
      title: 'Has real work',
    })) as { ok: boolean; data: { key: string } };
    const t2 = (await callRpc(worker, 'deck.tickets.create', {
      cwd: wsA,
      kind: 'map-ticket',
      parentKey: map.data.key,
      effort: map.data.ticket.effortId,
      label: 'wayfinder:task',
      title: 'Report only',
    })) as { ok: boolean; data: { key: string } };
    assert.equal(t1.ok, true);
    assert.equal(t2.ok, true);
    const key1 = t1.data.key.replace(/^0+/, '') || t1.data.key;
    const key2 = t2.data.key.replace(/^0+/, '') || t2.data.key;
    assert.notEqual(key1, key2);

    // 1. Patch t1 via IPC write tool -> hasWork: true (cannot be released)
    const patched = await ipcPost(dataDir, {
      tool: 'deck_issue_patch',
      args: { key: t1.data.key, effort: map.data.ticket.effortId, title: 'Has real work (edited)' },
      cwd: wsA,
      callerMeta: { processSessionId: 'orca-mcp:101-aaaaaaaa' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.ok, true);

    // 2. Report t2 via deck_issue_report -> hasWork: false (releasable false positive)
    const reported = await ipcPost(dataDir, {
      tool: 'deck_issue_report',
      args: { key: t2.data.key, effort: map.data.ticket.effortId },
      cwd: wsA,
      callerMeta: { processSessionId: 'orca-mcp:102-bbbbbbbb' },
    });
    assert.equal(reported.status, 200);
    assert.equal(reported.body.ok, true);

    const snapBefore = (await callRpc(worker, 'deck.workroute.snapshot', { cwd: wsA, reconcile: false })) as WorkRouteSnapshotData;
    assert.equal(snapBefore.tickets.find((t) => t.ticketKey === key1)?.releasable, false);
    assert.equal(snapBefore.tickets.find((t) => t.ticketKey === key2)?.releasable, true);

    // 3. Releasing ticket with hasWork !== false is blocked
    const blockedRes = (await callRpc(worker, 'deck.workroute.release', { ticketKey: key1, cwd: wsA })) as WorkRouteReleaseResult;
    assert.equal(blockedRes.ok, true);
    assert.equal(blockedRes.released, false);
    assert.equal(blockedRes.blocked, 'has-work');

    // 4. Releasing false-positive (hasWork === false) succeeds and broadcasts deck.workroute.changed
    const postsBefore = workRoutePosts(worker).length;
    const okRes = (await callRpc(worker, 'deck.workroute.release', { ticketKey: key2, cwd: wsA })) as WorkRouteReleaseResult;
    assert.equal(okRes.ok, true);
    assert.equal(okRes.released, true);
    assert.equal(okRes.snapshot?.tickets.find((t) => t.ticketKey === key2), undefined);
    assert.ok(workRoutePosts(worker).length > postsBefore);
  });
});

describe('Issue #17: Navigation Intent Handshake (M16), Status Bar Hint States (M19) & Manifest', () => {
  test('M16: navigation intent controller — ack within 300ms suppresses hint; no ack enters accent hint and expires; click consumes pending view; bootstrap one-shot', async () => {
    const posted: Array<{ event: string; payload: unknown }> = [];
    let hintChanges = 0;
    const ctrl = createNavigationIntentController({
      orca: {
        panels: {
          post: (event: string, payload: unknown) => {
            posted.push({ event, payload });
          },
        } as unknown as OrcaWorkerApi['panels'],
      },
      onHintChange: () => {
        hintChanges += 1;
      },
      ackWindowMs: 40,
      ttlMs: 120,
    });
    try {
      // 1. Ack within window -> no hint, pending cleared
      const intent1 = ctrl.openWorkRouteOrConsumePending();
      assert.equal(intent1.view, 'workroute');
      assert.equal(posted.at(-1)?.event, 'deck.navigate');
      assert.equal(ctrl.ack(intent1.id), true);
      await pause(60);
      assert.equal(ctrl.currentHint('zh'), null);
      assert.equal(ctrl.consumeForBootstrap(), null);

      // 2. No ack within window -> enters accent hint, then expires after TTL
      const intent2 = ctrl.openWorkRouteOrConsumePending();
      assert.equal(ctrl.currentHint('zh'), null);
      await waitUntil(() => ctrl.currentHint('zh') !== null, 'hint activates after ack window');
      assert.deepEqual(ctrl.currentHint('zh'), { label: '打开 WorkRoute', view: 'WorkRoute' });
      assert.deepEqual(ctrl.currentHint('en'), { label: 'Open WorkRoute', view: 'WorkRoute' });
      assert.ok(hintChanges >= 1);
      await waitUntil(() => ctrl.currentHint('zh') === null && ctrl.peekPending() === null, 'hint & pending expire after TTL');

      // 3. Clicking deck-workroute while unexpired non-workroute pending intent exists consumes/re-posts that view (not overwritten with 'workroute')
      ctrl.dispatch({ view: 'new-demand' });
      await waitUntil(() => ctrl.currentHint('zh')?.label === '新建需求', 'new-demand hint activates');
      const consumedOnClick = ctrl.openWorkRouteOrConsumePending();
      assert.equal(consumedOnClick.view, 'new-demand', 'clicking open-workroute must preserve pending view');
      assert.equal(ctrl.currentHint('zh'), null, 'clicking hint exits hint state immediately');
      assert.equal((posted.at(-1)?.payload as NavigationIntent)?.view, 'new-demand');

      // 4. Cold-start bootstrap consumes pending intent once (never re-triggers on refresh)
      const firstBoot = ctrl.consumeForBootstrap();
      assert.equal(firstBoot?.view, 'new-demand');
      const secondBoot = ctrl.consumeForBootstrap();
      assert.equal(secondBoot, null);
    } finally {
      ctrl.dispose();
    }
    assert.equal(NAVIGATION_ACK_WINDOW_MS, 300);
    assert.equal(NAVIGATION_INTENT_TTL_MS, 15_000);
  });

  test('M16 end-to-end: open-workroute ack within 300ms vs no-ack 300ms deck-workroute accent hint & bootstrap consumption', async () => {
    const { worker, host } = await mountWorkRouteApp({
      agentsByWorkspace: { 'ws-a': [] },
      includeTicketWorktree: false,
    });

    // A. Panel visible -> acks immediately within 300ms -> no accent hint
    await worker.command('mattpocock-deck.open-workroute');
    const nav1 = worker.posts.filter((p) => p.event === 'deck.navigate').at(-1)?.payload as NavigationIntent | undefined;
    assert.ok(nav1 && nav1.view === 'workroute');
    const ackRes = (await callRpc(worker, 'deck.intent.ack', { id: nav1.id })) as { acked: boolean; id: string };
    assert.deepEqual(ackRes, { acked: true, id: nav1.id });
    await pause(360);
    assert.notEqual(lastStatusBarEntries(host)['deck-workroute']?.tone, 'accent');
    const bootAfterAck = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(bootAfterAck.pendingNavigationIntent, undefined);

    // B. Panel hidden/closed -> no ack within 300ms -> deck-workroute enters accent hint state
    await worker.command('mattpocock-deck.open-workroute');
    await waitUntil(
      () => lastStatusBarEntries(host)['deck-workroute']?.text === '点击打开 Deck · 打开 WorkRoute',
      'deck-workroute enters accent hint state after 300ms without ack',
      1500,
    );
    const wrHintItem = lastStatusBarEntries(host)['deck-workroute'];
    assert.equal(wrHintItem?.icon, 'layers');
    assert.equal(wrHintItem?.tone, 'accent');
    assert.equal(wrHintItem?.tooltip, 'Orca MattPocock Deck — 面板未响应，点击打开并跳转到WorkRoute');

    // C. Cold-start deck.bootstrap consumes the pending intent once and clears the hint state
    const boot1 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot1.pendingNavigationIntent?.view, 'workroute');
    await waitUntil(
      () => lastStatusBarEntries(host)['deck-workroute']?.text !== '点击打开 Deck · 打开 WorkRoute',
      'deck-workroute exits hint state after bootstrap consumption',
    );
    const boot2 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot2.pendingNavigationIntent, undefined, 'pending intent must be one-shot consumed');
  });

  test('runChecks updates deck-env and emits { view: "checks" } navigation intent without hijacking deck-workroute hint', async () => {
    const { worker, host, wsA } = await mountWorkRouteApp({
      agentsByWorkspace: { 'ws-a': [] },
      includeTicketWorktree: false,
    });
    await callRpc(worker, 'deck.workspace.selectBackend', { cwd: wsA, backendId: 'markdown' });

    const navBefore = worker.posts.filter((p) => p.event === 'deck.navigate').length;
    await worker.command('mattpocock-deck.runChecks');
    const navPosts = worker.posts.filter((p) => p.event === 'deck.navigate');
    assert.equal(navPosts.length, navBefore + 1);
    assert.equal((navPosts.at(-1)?.payload as NavigationIntent)?.view, 'checks');

    // Wait past 300ms: deck-workroute must stay normal (not accent hint), while bootstrap still receives checks intent
    await pause(360);
    assert.notEqual(lastStatusBarEntries(host)['deck-workroute']?.tone, 'accent');
    const boot = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot.pendingNavigationIntent?.view, 'checks');
  });

  test('manifest declares open-workroute & statusBar bindings (§3.8 / §3.9) and worker src contains zero forbidden commands', async () => {
    const manifestRaw = await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as {
      contributes: {
        commands: Array<{ id: string; title: string; when?: string }>;
        statusBarItems: Array<{ id: string; command?: string; tooltip?: string }>;
      };
    };
    const openWrCmd = manifest.contributes.commands.find((c) => c.id === 'mattpocock-deck.open-workroute');
    assert.deepEqual(openWrCmd, {
      id: 'mattpocock-deck.open-workroute',
      title: 'MattPocock Deck: Open WorkRoute',
      when: 'workspace',
    });
    const wrItem = manifest.contributes.statusBarItems.find((s) => s.id === 'deck-workroute');
    assert.equal(wrItem?.command, 'mattpocock-deck.open-workroute');
    assert.equal(wrItem?.tooltip, 'Orca MattPocock Deck — 点击查看 WorkRoute 与当前在办工单');
    const envItem = manifest.contributes.statusBarItems.find((s) => s.id === 'deck-env');
    assert.equal(envItem?.command, 'mattpocock-deck.refreshStatus');
    assert.equal(envItem?.tooltip, 'Orca MattPocock Deck — 后端健康状态，点击强制刷新快照与环境检查');

    // Static scan across plugin src/ (non-test): zero sidebar.right.toggle, zero commands.run, zero orca plugin open
    const srcDir = path.join(PLUGIN_ROOT, 'src');
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const source = await fs.readFile(path.join(srcDir, entry.name), 'utf8');
      assert.equal(source.includes("commands.run('sidebar.right.toggle')"), false, `${entry.name} must not call sidebar.right.toggle`);
      assert.equal(source.includes('commands.run("sidebar.right.toggle")'), false, `${entry.name} must not call sidebar.right.toggle`);
      assert.equal(source.includes('orca plugin open'), false, `${entry.name} must not call orca plugin open`);
    }
  });
});

function fakeCliDepsForWorkRoute(
  handler: (args: readonly string[]) => { stdout?: string; error?: Error },
): { deps: SendTerminalPromptDeps; calls: string[][] } {
  const calls: string[][] = [];
  const execFile: ExecFileRunner = async (_file, args) => {
    calls.push([...args]);
    const res = handler(args);
    if (res.error) throw res.error;
    return { stdout: res.stdout ?? '{"ok":true,"result":{}}', stderr: '' };
  };
  return {
    calls,
    deps: {
      platform: 'darwin',
      resolveCli: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
      execFile,
    },
  };
}

describe('Fix-2: WorkRoute F1 cross-source alignment, R1/R2/R4/R6 resume lifecycle & D2/R5 Chat dedup', () => {
  test('F1: aligns CLI <repo-uuid>::<path> & symlinked /tmp paths back to Host identity:wt2:local:<uuid>', async () => {
    const root = await makeRoot('f1-align');
    const realWsDir = path.join(root, 'repo-real');
    const linkWsDir = path.join(root, 'repo-link');
    await fs.mkdir(realWsDir, { recursive: true });
    await fs.symlink(realWsDir, linkWsDir);

    const hostWsId = 'identity:wt2:local:1111-2222-3333';
    const rawChatUuid = '12345678-aaaa-bbbb-cccc-111122223333';
    const chatRegistry = createChatRegistry();

    const { deps } = fakeCliDepsForWorkRoute((args) => {
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [{
                worktreeId: `repo-uuid-1::${linkWsDir}`,
                hostId: 'local',
                path: linkWsDir,
                branch: 'ticket-42-auth',
                displayName: 'ticket-42-auth',
                linkedIssue: { number: 42, url: 'https://github.com/org/repo/issues/42' },
                linkedPR: { number: 99, url: 'https://github.com/org/repo/pull/99' },
              }],
            },
          }),
        };
      }
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [{
                orcaSessionId: rawChatUuid,
                kind: 'chat',
                agent: 'claude',
                state: 'working',
                worktreeId: `repo-uuid-1::${realWsDir}`,
                workspace: 'ticket-42-auth',
                hostId: 'local',
                title: '#42 Auth flow',
                updatedAt: Date.now(),
              }],
            },
          }),
        };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const fakeOrca = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'agent:launch'],
      host: { has: () => true, call: async () => ({ agents: [] }) },
      panels: { post: () => {} },
    };
    const fakeEngine = {
      syncWorkspaces: async () => {},
      observeAgents: () => {},
      removeWorkspace: () => {},
      agentEvent: () => {},
      agentsOf: () => [],
      touchDeck: () => {},
      bind: () => true,
      bindFromToolOutput: () => 0,
      flushBindings: async () => 0,
      markTerminalExited: () => false,
      getTicketLiveBinding: async () => null,
      listIdleAgentTerminals: () => [],
      dismiss: async () => ({ ok: true, ticketKey: '', dismissed: true }),
      releaseTicket: async () => ({ ok: true, ticketKey: '', released: true }),
      snapshot: async () => ({
        at: Date.now(),
        workspaceId: hostWsId,
        workspaceName: 'repo-real',
        rootKey: 'rk-f1',
        liveStatusAvailable: true,
        tickets: [{
          ticketKey: '42',
          state: 'done' as const,
          presence: 'worktree-only' as const,
          live: false,
          lastActivityAt: Date.now(),
          workspaceIds: [hostWsId],
          terminalIds: [],
          sessionLabels: [],
          sources: ['ledger'],
          correlated: true,
        }],
        counts: { blocked: 0, waiting: 0, working: 0, done: 1, stale: 0, activeSessions: 0, idleTerminals: 0 },
        idleTerminals: [],
      }),
    };

    const wr = createWorkRouteRuntime({
      orca: fakeOrca as never,
      engine: fakeEngine as never,
      workspaceSync: {
        filePath: '',
        getWorkspaces: () => [{
          id: hostWsId,
          name: 'repo-real',
          path: realWsDir,
          branch: 'ticket-42-auth',
          kind: 'worktree',
          projectId: 'proj-f1',
          hostId: 'local',
        }],
        getFocusedCwd: () => linkWsDir,
        getFocusedWorkspaceId: () => hostWsId,
      } as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      chatRegistry,
      cliDeps: deps,
      cliPollEnabled: true,
    });

    await wr.syncCliSources();
    const snap = await wr.getSnapshot();
    const t42 = snap.tickets.find((t) => t.ticketKey === '42');
    assert.ok(t42, 'ticket #42 must be present');
    assert.equal(t42.linkedPR?.label, 'PR #99', 'worktree ps linkedPR must align via canonical symlink path');
    assert.equal(t42.linkedIssue?.label, '#42', 'worktree ps linkedIssue must align via canonical symlink path');
    assert.equal(t42.sessionKind, 'chat', 'agent list Chat must align via <repo-uuid>::<path> into Host workspaceId');
    assert.equal(t42.chatRef, opaqueChatRefForSessionId(rawChatUuid));
    assert.equal(t42.live, true);
    assert.deepEqual(t42.workspaceIds, [hostWsId]);
    wr.dispose();
  });

  test('R1 + R2 + R4: tombstones prevent resurrection, resumable map persists 0600 across restarts with zero leak, and success updates live state', async () => {
    const root = await makeRoot('r1-r2-r4');
    const dataDir = path.join(root, 'data');
    const wsDir = path.join(root, 'repo');
    await fs.mkdir(wsDir, { recursive: true });

    const secretSessionId = 'sess-secret-99887766';
    const hostWsId = 'identity:wt2:local:ws-r1';

    // Real core runtime to exercise engine.observeAgents / agentEvent / bind / snapshot end-to-end
    const coreRuntime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.3.0',
      disableIpc: true,
    });

    try {
      await coreRuntime.workRoute.syncWorkspaces([
        { id: hostWsId, kind: 'worktree', name: 'repo', projectId: 'proj-r', path: wsDir, branch: 'main', hostId: 'local' },
      ]);

      let agentsListPayload: Array<Record<string, unknown>> = [
        { terminalId: 'term-old', title: 'Working #55', agent: 'claude', state: 'working', sessionId: secretSessionId },
      ];
      let resumeBehavior: 'not_found' | 'ok_lagging' = 'not_found';
      const agentsListCalls: string[] = [];

      const fakeOrca = {
        grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'agent:launch'],
        host: {
          has: () => true,
          call: async (method: string, params?: Record<string, unknown>) => {
            if (method === 'agents.list') {
              agentsListCalls.push(String(params?.workspaceId ?? ''));
              return { agents: agentsListPayload };
            }
            if (method === 'agent.resume') {
              if (resumeBehavior === 'not_found') {
                throw hostError('action_failed', `session_not_found: ${secretSessionId}`);
              }
              return { terminalId: 'term-resumed-live', started: true };
            }
            if (method === 'terminal.focus') return { focused: true };
            return {};
          },
        },
        panels: { post: () => {} },
      };

      const fakeWorkspaceSync = {
        filePath: path.join(dataDir, 'host-workspace.json'),
        getWorkspaces: () => [{
          id: hostWsId,
          name: 'repo',
          path: wsDir,
          branch: 'main',
          kind: 'worktree' as const,
          projectId: 'proj-r',
          hostId: 'local',
        }],
        getFocusedCwd: () => wsDir,
        getFocusedWorkspaceId: () => hostWsId,
      };

      // Session 1: observe live terminal, bind #55, then exit -> resumable persisted to disk
      const chatRegistry1 = createChatRegistry();
      const wr1 = createWorkRouteRuntime({
        orca: fakeOrca as never,
        engine: coreRuntime.workRoute,
        workspaceSync: fakeWorkspaceSync as never,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        chatRegistry: chatRegistry1,
      });

      await wr1.reconcileAgents([hostWsId]);
      coreRuntime.workRoute.bind({
        ticketKey: '55',
        terminalId: 'term-old',
        workspaceId: hostWsId,
        agent: 'claude',
        source: 'runtime-bind',
        at: Date.now(),
      });
      await coreRuntime.workRoute.flushBindings();

      // Snapshot while live records resumable session -> flush to disk
      const liveSnap = await wr1.getSnapshot();
      assert.equal(JSON.stringify(liveSnap).includes(secretSessionId), false, 'snapshot must NEVER leak raw sessionId');
      await chatRegistry1.flushPersistence?.();

      const persistFile = resumableSessionsPathForDataDir(dataDir);
      const fileStat = await fs.stat(persistFile);
      const dirStat = await fs.stat(path.dirname(persistFile));
      if (process.platform !== 'win32') {
        assert.equal(fileStat.mode & 0o777, 0o600, 'resumable-sessions.json must have 0600 permissions');
        assert.equal(dirStat.mode & 0o777, 0o700, 'work-route dir must have 0700 permissions');
      }

      // Simulate Worker restart (clear in-memory registry & dispose runtime — persisted file stays intact!)
      chatRegistry1.clear();
      wr1.dispose();

      // Terminal exited while worker restarted
      agentsListPayload = [];

      // Session 2: fresh chatRegistry + workRouteRuntime loads persisted resumable-sessions.json on init
      const chatRegistry2 = createChatRegistry();
      const wr2 = createWorkRouteRuntime({
        orca: fakeOrca as never,
        engine: coreRuntime.workRoute,
        workspaceSync: fakeWorkspaceSync as never,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        chatRegistry: chatRegistry2,
      });
      await wr2.reconcileAgents([hostWsId]);

      const exitedSnap = await wr2.getSnapshot();
      const t55Exited = exitedSnap.tickets.find((t) => t.ticketKey === '55');
      assert.equal(t55Exited?.presence, 'exited');
      assert.equal(t55Exited?.resumable, true, 'R2: persisted session must be immediately resumable after Worker restart');
      assert.equal(JSON.stringify(exitedSnap).includes(secretSessionId), false, 'R2: snapshot must NEVER leak raw sessionId');

      // R1: resume fails with session_not_found -> marks unresumable tombstone, purges terminalSessionInfo, never resurrects!
      resumeBehavior = 'not_found';
      const failedRes = await wr2.resumeTicket({ ticketKey: '55' });
      assert.equal(failedRes.ok, false);
      assert.equal(failedRes.status, 'unresumable');
      assert.equal(JSON.stringify(failedRes).includes(secretSessionId), false, 'error message must NEVER leak raw sessionId');
      assert.equal(failedRes.snapshot?.tickets.find((t) => t.ticketKey === '55')?.resumable, undefined);

      // Even if someone tries to re-record the exact same dead (ticketKey, sessionId), tombstone ignores it
      chatRegistry2.recordResumableSession({
        ticketKey: '55',
        sessionId: secretSessionId,
        agent: 'claude',
        workspaceId: hostWsId,
      });
      const afterRetrySnap = await wr2.getSnapshot();
      assert.equal(afterRetrySnap.tickets.find((t) => t.ticketKey === '55')?.resumable, undefined, 'R1: dead session must NEVER resurrect');
      await chatRegistry2.flushPersistence?.();

      // Restart again -> tombstone must survive restart too!
      chatRegistry2.clear();
      wr2.dispose();
      const chatRegistry3 = createChatRegistry();
      const wr3 = createWorkRouteRuntime({
        orca: fakeOrca as never,
        engine: coreRuntime.workRoute,
        workspaceSync: fakeWorkspaceSync as never,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        chatRegistry: chatRegistry3,
      });
      const afterRestartTombstone = await wr3.getSnapshot();
      assert.equal(afterRestartTombstone.tickets.find((t) => t.ticketKey === '55')?.resumable, undefined, 'R1+R2: tombstone survives restart');

      // R4: a brand new sessionId for #55 IS resumable; resumeTicket succeeds, calls reconcileAgents, and immediately goes live!
      const freshSessionId = 'sess-fresh-445566';
      chatRegistry3.recordResumableSession({
        ticketKey: '55',
        sessionId: freshSessionId,
        agent: 'claude',
        workspaceId: hostWsId,
      });
      resumeBehavior = 'ok_lagging';
      agentsListCalls.length = 0;
      const resumed = await wr3.resumeTicket({ ticketKey: '55' });
      assert.equal(resumed.ok, true);
      assert.equal(resumed.status, 'resumed');
      assert.equal(resumed.terminalId, 'term-resumed-live');
      assert.ok(agentsListCalls.includes(hostWsId), 'R4: resumeTicket must invoke reconcileAgents([workspaceId])');
      const liveAfterResume = resumed.snapshot?.tickets.find((t) => t.ticketKey === '55');
      assert.equal(liveAfterResume?.presence, 'live', 'R4: resumed row must immediately flip to live');
      assert.equal(liveAfterResume?.live, true);
      assert.ok(liveAfterResume?.terminalIds.includes('term-resumed-live'));
      wr3.dispose();
    } finally {
      await coreRuntime.dispose();
    }
  });

  test('R6: agent.status.changed arriving before agents.list inherits real agent from prior session/dispatch instead of hardcoding claude', async () => {
    const root = await makeRoot('r6-agent');
    const wsDir = path.join(root, 'repo');
    await fs.mkdir(wsDir, { recursive: true });

    const chatRegistry = createChatRegistry();
    const resumeCalls: Array<Record<string, unknown>> = [];
    const fakeOrca = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'agent:launch'],
      host: {
        has: () => true,
        call: async (method: string, params?: Record<string, unknown>) => {
          if (method === 'agent.resume') {
            resumeCalls.push(params ?? {});
            return { terminalId: 'term-r6-new', started: true };
          }
          if (method === 'agents.list') return { agents: [] };
          if (method === 'terminal.focus') return { focused: true };
          return {};
        },
      },
      panels: { post: () => {} },
    };
    const fakeEngine = {
      syncWorkspaces: async () => {},
      observeAgents: () => {},
      removeWorkspace: () => {},
      agentEvent: () => {},
      agentsOf: () => [],
      touchDeck: () => {},
      bind: () => true,
      bindFromToolOutput: () => 0,
      flushBindings: async () => 0,
      markTerminalExited: () => false,
      getTicketLiveBinding: async () => null,
      listIdleAgentTerminals: () => [],
      dismiss: async () => ({ ok: true, ticketKey: '', dismissed: true }),
      releaseTicket: async () => ({ ok: true, ticketKey: '', released: true }),
      snapshot: async () => ({
        at: Date.now(),
        workspaceId: 'ws-r6',
        workspaceName: 'repo',
        rootKey: 'rk-r6',
        liveStatusAvailable: true,
        tickets: [{
          ticketKey: '66',
          state: 'done' as const,
          presence: 'exited' as const,
          live: false,
          lastActivityAt: Date.now(),
          workspaceIds: ['ws-r6'],
          terminalIds: ['term-codex-1'],
          sessionLabels: [],
          sources: ['ledger'],
          correlated: true,
        }],
        counts: { blocked: 0, waiting: 0, working: 0, done: 1, stale: 0, activeSessions: 0, idleTerminals: 0 },
        idleTerminals: [],
      }),
    };

    const wr = createWorkRouteRuntime({
      orca: fakeOrca as never,
      engine: fakeEngine as never,
      workspaceSync: {
        filePath: '',
        getWorkspaces: () => [{ id: 'ws-r6', name: 'repo', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
        getFocusedCwd: () => wsDir,
        getFocusedWorkspaceId: () => 'ws-r6',
      } as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      chatRegistry,
    });

    // Dispatch mutated knows term-codex-1 runs 'codex' BEFORE agents.list ever runs
    wr.handleWorkRouteMutated({ cwd: wsDir, tool: 'deck_dispatch', terminalId: 'term-codex-1', agent: 'codex' });
    // Now agent.status.changed arrives early (before agents.list)
    wr.handleAgentStatusChanged({
      workspaceId: 'ws-r6',
      paneKey: 'pane-1',
      terminalId: 'term-codex-1',
      state: 'working',
      receivedAt: Date.now(),
      sessionId: 'sess-codex-66',
    });

    const snap = await wr.getSnapshot();
    assert.equal(snap.tickets.find((t) => t.ticketKey === '66')?.resumable, true);

    await wr.resumeTicket({ ticketKey: '66' });
    assert.equal(resumeCalls.length, 1);
    assert.equal(resumeCalls[0]?.agent, 'codex', 'R6: must inherit real agent "codex", NOT overwrite with "claude"');
    wr.dispose();
  });

  test('D2 + R5: deduplicates structured-agent-session-* vs pure UUID chats and falls back working -> done', async () => {
    const root = await makeRoot('d2-r5');
    const wsDir = path.join(root, 'repo');
    await fs.mkdir(wsDir, { recursive: true });

    const pureUuid = 'fedcba98-7654-3210-abcd-112233445566';
    const chatRegistry = createChatRegistry();
    // Initial launch registered with prefixed structured-agent-session handle + ticketKey
    const first = chatRegistry.registerChat({
      orcaSessionId: `orca_session_id:structured-agent-session-${pureUuid}:pane-9`,
      title: '#77 Build UI',
      agent: 'claude',
      state: 'working',
      workspaceId: 'ws-d2',
      ticketKey: '77',
    });

    let agentListState: 'working' | 'done' | 'absent' = 'done';
    const { deps } = fakeCliDepsForWorkRoute((args) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: agentListState === 'absent'
                ? []
                : [{
                    orcaSessionId: pureUuid,
                    kind: 'chat',
                    agent: 'claude',
                    state: agentListState,
                    worktreeId: 'ws-d2',
                    workspace: 'repo',
                    hostId: 'local',
                    title: 'Build UI (renamed)',
                    updatedAt: Date.now(),
                  }],
            },
          }),
        };
      }
      return { stdout: '{"ok":true,"result":{"worktrees":[]}}' };
    });

    let clock = 10_000;
    const wr = createWorkRouteRuntime({
      orca: { grantedCapabilities: [], host: { has: () => false, call: async () => ({}) }, panels: { post: () => {} } } as never,
      engine: {
        syncWorkspaces: async () => {},
        observeAgents: () => {},
        removeWorkspace: () => {},
        agentEvent: () => {},
        agentsOf: () => [],
        touchDeck: () => {},
        bind: () => true,
        bindFromToolOutput: () => 0,
        flushBindings: async () => 0,
        markTerminalExited: () => false,
        getTicketLiveBinding: async () => null,
        listIdleAgentTerminals: () => [],
        dismiss: async () => ({ ok: true, ticketKey: '', dismissed: true }),
        releaseTicket: async () => ({ ok: true, ticketKey: '', released: true }),
        snapshot: async () => ({
          at: clock,
          workspaceId: 'ws-d2',
          workspaceName: 'repo',
          rootKey: 'rk-d2',
          liveStatusAvailable: true,
          tickets: [{
            ticketKey: '77',
            state: 'working' as const,
            presence: 'worktree-only' as const,
            live: false,
            lastActivityAt: clock,
            workspaceIds: ['ws-d2'],
            terminalIds: [],
            sessionLabels: [],
            sources: ['ledger'],
            correlated: true,
          }],
          counts: { blocked: 0, waiting: 0, working: 1, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
          idleTerminals: [],
        }),
      } as never,
      workspaceSync: {
        filePath: '',
        getWorkspaces: () => [{ id: 'ws-d2', name: 'repo', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
        getFocusedCwd: () => wsDir,
        getFocusedWorkspaceId: () => 'ws-d2',
      } as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      now: () => clock,
      chatRegistry,
      cliDeps: deps,
      cliPollEnabled: true,
    });

    // Sync with pure UUID and state: 'done' -> must merge into 1 record, keep ticketKey, update title & state!
    await wr.syncCliSources();
    const allChats = chatRegistry.listAllChats();
    assert.equal(allChats.length, 1, 'D2: structured-agent-session-* and pure UUID must dedupe into 1 record');
    assert.equal(allChats[0]?.chatRef, first.chatRef);
    assert.equal(allChats[0]?.orcaSessionId, pureUuid);
    assert.equal(allChats[0]?.ticketKey, '77', 'D2: must preserve ticketKey across merge');
    assert.equal(allChats[0]?.title, 'Build UI (renamed)');
    assert.equal(allChats[0]?.state, 'done');

    const snapDone = await wr.getSnapshot();
    const t77 = snapDone.tickets.find((t) => t.ticketKey === '77');
    assert.equal(t77?.sessionKind, 'chat');
    assert.equal(t77?.chatRef, first.chatRef);
    assert.equal(t77?.state, 'done', 'R5: Chat row must fall back from working to done');
    assert.equal(t77?.live, false);

    // Also verify disappearing from agent list transitions a previously seen working chat to done
    clock += 5_000;
    agentListState = 'working';
    await wr.syncCliSources();
    assert.equal(chatRegistry.resolveChatByRef(first.chatRef)?.state, 'working');

    clock += 5_000;
    agentListState = 'absent';
    await wr.syncCliSources();
    assert.equal(chatRegistry.resolveChatByRef(first.chatRef)?.state, 'done', 'D2/R5: chat absent from agent list falls back to done');
    wr.dispose();
  });

  test('Single-session ownership & Level 2 1-to-1: one working session must NOT flip historical tickets into working', async () => {
    const root = await makeRoot('wr-no-fanout');
    const ws = path.join(root, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const dataDir = path.join(root, 'data');
    const probeRuntime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.3.0',
      disableIpc: true,
    });
    let ledgerPath = '';
    try {
      await probeRuntime.workRoute.syncWorkspaces([
        { id: 'ws-fan', kind: 'worktree', name: 'repo', projectId: 'p-fan', path: ws, branch: 'main', hostId: 'local' },
      ]);
      const baseSnap = await probeRuntime.workRoute.snapshot({ cwd: ws, focusedWorkspaceId: 'ws-fan' });
      await probeRuntime.workRoute.note({
        rootKey: baseSnap.rootKey,
        backend: 'github',
        ticketKey: '10',
        action: 'report',
        source: 'reported',
        sessionId: 'orca-session:sess-S4',
      });
      const wrDir = path.join(dataDir, 'work-route');
      const files = (await fs.readdir(wrDir)).filter((f) => f.endsWith('.jsonl'));
      assert.equal(files.length, 1);
      ledgerPath = path.join(wrDir, files[0]!);
    } finally {
      await probeRuntime.dispose();
    }

    const tNow = Date.now();
    // Seed ledger JSONL directly with explicit timestamps before starting runtime so ordering & >24h staleness are deterministic
    const seedRows = [
      // Stale (>48h) ticket previously touched by the SAME session S4: must stay stale even when S4 resumes!
      { v: 4, ts: tNow - 48 * 3600_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S4', ticketKey: '9', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Stale S4 ticket' },
      // Same session S4 sequentially touched 4 recent tickets (#10..#13), with #13 being the latest
      { v: 4, ts: tNow - 4 * 60_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S4', ticketKey: '10', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Ticket 10' },
      { v: 4, ts: tNow - 3 * 60_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S4', ticketKey: '11', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Ticket 11' },
      { v: 4, ts: tNow - 2 * 60_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S4', ticketKey: '12', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Ticket 12' },
      { v: 4, ts: tNow - 1 * 60_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S4', ticketKey: '13', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Ticket 13' },
      // Older session S3 touched #20 (within 24h) and #21 (>48h stale)
      { v: 4, ts: tNow - 10 * 60_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S3', ticketKey: '20', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Old session ticket' },
      { v: 4, ts: tNow - 48 * 3600_000, kind: 'write', backend: 'github', sessionKey: 'orca-session:sess-S3', ticketKey: '21', action: 'report', source: 'reported', hasWork: true, workspaceId: 'ws-fan', title: 'Stale S3 ticket' },
    ];
    await fs.writeFile(ledgerPath, `${seedRows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.3.0',
      disableIpc: true,
    });
    try {
      const wr = runtime.workRoute;
      await wr.syncWorkspaces([
        { id: 'ws-fan', kind: 'worktree', name: 'repo', projectId: 'p-fan', path: ws, branch: 'main', hostId: 'local' },
      ]);
      // Prime ledger load so markObserved sees the loaded ledger when observeAgents runs
      await wr.snapshot({ cwd: ws, focusedWorkspaceId: 'ws-fan' });

      // Case A (Level 1 direct session match): S4 becomes working -> ONLY #13 becomes working, #10..#12/#20 stay done, #9/#21 stay stale!
      wr.observeAgents('ws-fan', [
        { terminalId: 'term-S4', title: 'Main Chat', agent: 'antigravity', state: 'working', stateStartedAt: tNow, sessionId: 'sess-S4' },
      ]);
      const snapL1 = await wr.snapshot({ cwd: ws, focusedWorkspaceId: 'ws-fan' });
      assert.equal(snapL1.counts.working, 1, 'Level 1: one working session must drive at most 1 ticket');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '13')?.state, 'working');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '10')?.state, 'done');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '11')?.state, 'done');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '12')?.state, 'done');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '20')?.state, 'done');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '9')?.state, 'stale');
      assert.equal(snapL1.tickets.find((t) => t.ticketKey === '21')?.state, 'stale');

      // Case B (Level 2 single-active fallback): 1 unclaimed working agent -> ONLY single most recent non-stale ticket (#13)!
      wr.observeAgents('ws-fan', [
        { terminalId: 'term-unclaimed', title: 'Unclaimed Chat', agent: 'antigravity', state: 'working', stateStartedAt: tNow, sessionId: null },
      ]);
      const snapL2 = await wr.snapshot({ cwd: ws, focusedWorkspaceId: 'ws-fan' });
      assert.equal(snapL2.counts.working, 1, 'Level 2: single-active must correlate to at most 1 ticket, never fan out');
      assert.equal(snapL2.tickets.find((t) => t.ticketKey === '13')?.state, 'working');
      assert.equal(snapL2.tickets.find((t) => t.ticketKey === '12')?.state, 'done');
      assert.equal(snapL2.tickets.find((t) => t.ticketKey === '20')?.state, 'done');
      assert.equal(snapL2.tickets.find((t) => t.ticketKey === '9')?.state, 'stale');
      assert.equal(snapL2.tickets.find((t) => t.ticketKey === '21')?.state, 'stale');
    } finally {
      await runtime.dispose();
    }
  });
});

describe('FS-20 / FS-21 / FS-22: status-bar P0-P6 with pendingGates, single-ticket dwell notifications & multi-target focus', () => {
  test('FS-20: status-bar P0-P6 includes pendingGates at P1 above blocked/waiting/working and matches shared urgency counts', () => {
    const counts = {
      cwd: '/repo/deck',
      workspaceName: 'deck',
      backendId: 'github',
      ready: 5,
      bugs: 1,
      diagnostics: 2,
      checksPassed: 4,
      checksTotal: 4,
      degraded: false,
    };
    const workRoute: WorkRouteSnapshotData = {
      at: Date.now(),
      workspaceId: 'ws-1',
      workspaceName: 'deck',
      rootKey: 'rk',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey: '84',
          state: 'blocked',
          presence: 'live',
          live: true,
          lastActivityAt: Date.now(),
          workspaceIds: ['ws-1'],
          terminalIds: ['term-1'],
          sessionLabels: ['Agent'],
          sources: ['reported'],
          correlated: true,
        },
      ],
      counts: { blocked: 1, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 1, idleTerminals: 0 },
      idleTerminals: [],
    };
    const orchestration = {
      at: Date.now(),
      available: true,
      runs: [
        {
          runId: 'run-1',
          objective: 'Flow wave',
          coordinatorWorkspaceId: 'ws-1',
          tasks: [{ id: 't1', title: '[#84] Flow-1', status: 'in_progress', ticketKey: '84' }],
          workers: [
            {
              dispatchId: 'd1',
              taskId: 't1',
              ticketKey: '84',
              runId: 'run-1',
              state: 'running',
              liveness: 'live',
              terminalState: 'active',
              isChatWorker: true,
            },
          ],
          gates: [{ id: 'g1', taskId: 't1', runId: 'run-1', status: 'pending', question: 'Ship now?' }],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
        },
      ],
      totalActiveWorkers: 1,
      totalPendingGates: 1,
      tarDetected: false,
    };

    assert.deepEqual(computeWorkRouteUrgencyCounts(workRoute, orchestration), {
      pendingGates: 1,
      blocked: 1,
      waiting: 0,
      working: 0,
      totalAttention: 2,
      totalActive: 2,
    });

    // P0 (hint) beats P1 (pendingGates)
    const [p0Zh] = formatStatusBarItems(counts, 'zh', {
      workRoute,
      orchestration,
      workRouteHint: { label: '打开 WorkRoute', view: 'workroute' },
    });
    assert.equal(p0Zh.icon, 'layers');
    assert.equal(p0Zh.tone, 'accent');

    // P1 (pendingGates) beats P2 (blocked)
    const [p1Zh] = formatStatusBarItems(counts, 'zh', { workRoute, orchestration });
    const [p1En] = formatStatusBarItems(counts, 'en', { workRoute, orchestration });
    assert.equal(p1Zh.icon, 'warning');
    assert.equal(p1Zh.tone, 'danger');
    assert.match(p1Zh.text, /1 待裁决/);
    assert.equal(p1En.icon, 'warning');
    assert.equal(p1En.tone, 'danger');
    assert.match(p1En.text, /1 gate/);
    assert.ok(p1Zh.text.length <= STATUS_BAR_TEXT_MAX_LENGTH);
    assert.ok(p1En.text.length <= STATUS_BAR_TEXT_MAX_LENGTH);
  });

  test('FS-21: single-ticket 45s/90s dwell notifications enforce all 4 anti-spam guardrails, single .unref() timer & W-19 copy hygiene', async () => {
    // Copy hygiene (W-19): zero "MattPocock Deck · " prefix, zero English status codes, zero raw sessionId
    const blockedCopy = formatTicketDwellNotification({
      ticketKey: '#84',
      state: 'blocked',
      title: 'Fix orca_session_id:588efafc-1a6f-44e2-b3ec-bf980fe3aefe auth',
    });
    assert.equal(blockedCopy.kind, 'ticket_blocked');
    assert.equal(blockedCopy.title.includes('MattPocock Deck'), false);
    assert.doesNotMatch(blockedCopy.title + blockedCopy.body, /blocked|waiting|orca_session_id|588efafc/i);

    const waitingCopy = formatTicketDwellNotification({ ticketKey: '85', state: 'waiting', title: 'Review plan' });
    assert.equal(waitingCopy.kind, 'ticket_waiting');
    assert.equal(waitingCopy.title.includes('MattPocock Deck'), false);
    assert.doesNotMatch(waitingCopy.title + waitingCopy.body, /blocked|waiting/i);

    // Orchestration coverage helper
    assert.equal(
      isTicketCoveredByOrchestration('84', {
        at: 1,
        available: true,
        runs: [
          {
            runId: 'r1',
            objective: 'obj',
            tasks: [{ id: 't1', title: '[#84] task', status: 'in_progress', ticketKey: '84' }],
            workers: [],
            gates: [{ id: 'g1', taskId: 't1', runId: 'r1', status: 'pending', question: 'Confirm?' }],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 1 },
          },
        ],
        totalActiveWorkers: 0,
        totalPendingGates: 1,
        tarDetected: false,
      }),
      true,
    );

    // End-to-end runtime dwell test covering all 4 guardrails
    const root = await makeRoot('dwell');
    const dataDir = path.join(root, 'data');
    const ws = path.join(root, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.3.0',
      disableIpc: true,
    });

    const shown: Array<{ title: string; body?: string }> = [];
    let currentNow = 1_000_000;
    let orchSnapshot: Parameters<typeof isTicketCoveredByOrchestration>[1] = null;
    let notifEnabled = true;

    const fakeOrca = {
      grantedCapabilities: ['agent:read', 'workspace:write', 'notifications:show'],
      host: {
        has: (m: string) => m === 'notifications.show' || m === 'agents.list',
        call: async (m: string, params?: Record<string, unknown>) => {
          if (m === 'notifications.show') {
            shown.push({ title: String(params?.title ?? ''), body: typeof params?.body === 'string' ? params.body : undefined });
            return { delivered: true };
          }
          if (m === 'agents.list') return { agents: [] };
          return {};
        },
      },
      panels: { post: () => {} },
    };

    const notifications = createNotificationController({
      orca: fakeOrca as never,
      isEnabled: () => notifEnabled,
      now: () => currentNow,
    });

    const workspaceSync = {
      filePath: path.join(dataDir, 'host-workspace.json'),
      getWorkspaces: () => [
        { id: 'ws-1', kind: 'worktree' as const, name: 'repo', projectId: 'p1', path: ws, branch: 'main', hostId: 'local' },
      ],
      getFocusedCwd: () => ws,
      getFocusedWorkspaceId: () => 'ws-1',
    };

    const wrRuntime = createWorkRouteRuntime({
      orca: fakeOrca as never,
      engine: runtime.workRoute,
      workspaceSync: workspaceSync as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      now: () => currentNow,
      statusDebounceMs: 5,
      notifications,
      getOrchestrationSnapshot: () => orchSnapshot,
      isNotificationsEnabled: () => notifEnabled,
      blockedDwellMs: 40,
      waitingDwellMs: 80,
    });

    try {
      await runtime.workRoute.syncWorkspaces([
        { id: 'ws-1', kind: 'worktree', name: 'repo', projectId: 'p1', path: ws, branch: 'main', hostId: 'local' },
      ]);
      // Guardrail 1: Ticket #10 is ALREADY blocked at activation baseline -> must NOT fire notification!
      runtime.workRoute.observeAgents('ws-1', [
        { terminalId: 't-10', title: 'Old blocked', agent: 'claude', state: 'blocked', stateStartedAt: currentNow, sessionId: 's-10' },
      ], currentNow);
      runtime.workRoute.bind({ ticketKey: '10', terminalId: 't-10', workspaceId: 'ws-1', source: 'runtime-bind', at: currentNow });
      await wrRuntime.refreshDwellNotifications();
      assert.equal(shown.length, 0, 'Guardrail 1: baseline blocked ticket must be silenced');
      assert.equal(wrRuntime.hasActiveDwellTimer(), false, 'no dwell timer when only baseline tickets exist');

      // Ticket #11 enters blocked AFTER startup -> schedules single dwell timer and fires ONCE after 40ms
      runtime.workRoute.observeAgents('ws-1', [
        { terminalId: 't-10', title: 'Old blocked', agent: 'claude', state: 'blocked', stateStartedAt: currentNow, sessionId: 's-10' },
        { terminalId: 't-11', title: 'New blocked', agent: 'claude', state: 'blocked', stateStartedAt: currentNow, sessionId: 's-11' },
      ], currentNow);
      runtime.workRoute.bind({ ticketKey: '11', terminalId: 't-11', workspaceId: 'ws-1', source: 'runtime-bind', at: currentNow });
      await wrRuntime.refreshDwellNotifications();
      assert.equal(wrRuntime.hasActiveDwellTimer(), true, 'single dwellTimer active for #11');
      assert.equal(shown.length, 0);

      // Advance clock past 40ms threshold and trigger dwell check
      currentNow += 45;
      await wrRuntime.refreshDwellNotifications();
      assert.equal(shown.length, 1);
      assert.match(shown[0]!.title, /#11/);
      assert.equal(wrRuntime.hasActiveDwellTimer(), false, 'timer cleared once all active episodes are notified');

      // Guardrail 2: Staying blocked in the same episode NEVER fires a second time
      currentNow += 60_000;
      await wrRuntime.refreshDwellNotifications();
      assert.equal(shown.length, 1, 'Guardrail 2: same episode notifies at most once');

      // Guardrail 3: Ticket #12 enters waiting while covered by orchestration Pending Gate -> suppressed!
      orchSnapshot = {
        at: currentNow,
        available: true,
        runs: [
          {
            runId: 'r-dedup',
            objective: 'Dedup run',
            tasks: [{ id: 'task-12', title: '[#12] dedup', status: 'in_progress', ticketKey: '12' }],
            workers: [],
            gates: [{ id: 'gate-12', taskId: 'task-12', runId: 'r-dedup', status: 'pending', question: 'Approve?' }],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 1 },
          },
        ],
        totalActiveWorkers: 0,
        totalPendingGates: 1,
        tarDetected: false,
      };
      runtime.workRoute.observeAgents('ws-1', [
        { terminalId: 't-12', title: 'Covered waiting', agent: 'claude', state: 'waiting', stateStartedAt: currentNow, sessionId: 's-12' },
      ], currentNow);
      runtime.workRoute.bind({ ticketKey: '12', terminalId: 't-12', workspaceId: 'ws-1', source: 'runtime-bind', at: currentNow });
      await wrRuntime.refreshDwellNotifications();
      currentNow += 100;
      await wrRuntime.refreshDwellNotifications();
      assert.equal(shown.length, 1, 'Guardrail 3: orchestration-covered ticket must not double-notify');

      // Guardrail 4: Disabling notifications immediately cancels dwell timer
      orchSnapshot = null;
      runtime.workRoute.observeAgents('ws-1', [
        { terminalId: 't-13', title: 'Wait 13', agent: 'claude', state: 'waiting', stateStartedAt: currentNow, sessionId: 's-13' },
      ], currentNow);
      runtime.workRoute.bind({ ticketKey: '13', terminalId: 't-13', workspaceId: 'ws-1', source: 'runtime-bind', at: currentNow });
      await wrRuntime.refreshDwellNotifications();
      assert.equal(wrRuntime.hasActiveDwellTimer(), true);
      notifEnabled = false;
      await wrRuntime.refreshDwellNotifications();
      assert.equal(wrRuntime.hasActiveDwellTimer(), false, 'disabling notifications must stop dwellTimer immediately');
    } finally {
      wrRuntime.dispose();
      await runtime.dispose();
    }
  });

  test('FS-22: pickMostUrgentRuntimeTarget & focusActiveTicket route Pending Gate (Tier 1) and Chat Session (Tier 2) without requireTerminal', async () => {
    const now = Date.now();
    const chatWorkRoute: WorkRouteSnapshotData = {
      at: now,
      workspaceId: 'ws-chat',
      workspaceName: 'repo',
      rootKey: 'rk',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey: '84',
          state: 'waiting',
          presence: 'live',
          live: true,
          lastActivityAt: now,
          workspaceIds: ['ws-chat'],
          terminalIds: [],
          sessionLabels: ['Chat #84'],
          sources: ['orca-chat-cli'],
          correlated: true,
          sessionKind: 'chat',
          chatRef: 'chat-ref-84',
          chatTitle: '工单 #84 Chat',
        },
      ],
      counts: { blocked: 0, waiting: 1, working: 0, done: 0, stale: 0, activeSessions: 1, idleTerminals: 0 },
      idleTerminals: [],
    };
    const gateOrch = {
      at: now,
      available: true,
      runs: [
        {
          runId: 'run-gate',
          objective: 'Flow Wave',
          coordinatorWorkspaceId: 'ws-coord',
          tasks: [{ id: 'task-84', title: '[#84] Flow-1', status: 'in_progress', ticketKey: '84' }],
          workers: [],
          gates: [{ id: 'gate-1', taskId: 'task-84', runId: 'run-gate', status: 'pending', question: 'Proceed?' }],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 1 },
        },
      ],
      totalActiveWorkers: 0,
      totalPendingGates: 1,
      tarDetected: false,
    };

    // Tier 1: Pending Gate beats waiting Chat Session
    const pickedGate = pickMostUrgentRuntimeTarget(chatWorkRoute, gateOrch, 'ws-chat');
    assert.deepEqual(pickedGate, {
      kind: 'gate',
      runId: 'run-gate',
      gateId: 'gate-1',
      ticketKey: '84',
      workspaceId: 'ws-coord',
      question: 'Proceed?',
    });

    // Tier 2: When no Pending Gate, waiting Chat Session (0 terminalIds) is still picked!
    const pickedChat = pickMostUrgentRuntimeTarget(chatWorkRoute, null, 'ws-chat');
    assert.deepEqual(pickedChat, {
      kind: 'chat',
      ticketKey: '84',
      workspaceId: 'ws-chat',
      chatRef: 'chat-ref-84',
      chatTitle: '工单 #84 Chat',
      state: 'waiting',
    });

    // End-to-end focusActiveTicket on Pending Gate opens coordinatorWorkspaceId + dispatches workroute attention intent + posts notice
    const root = await makeRoot('focus-multi');
    const dataDir = path.join(root, 'data');
    const ws = path.join(root, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const runtime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '0.3.0',
      disableIpc: true,
    });
    const openedWorkspaces: string[] = [];
    const postedEvents: Array<{ event: string; payload: unknown }> = [];
    const fakeOrca = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read'],
      host: {
        has: (m: string) => m === 'workspace.open' || m === 'terminal.focus',
        call: async (m: string, params?: Record<string, unknown>) => {
          if (m === 'workspace.open') {
            openedWorkspaces.push(String(params?.workspaceId ?? ''));
            return { opened: true };
          }
          return { focused: true };
        },
      },
      panels: {
        post: (event: string, payload: unknown) => {
          postedEvents.push({ event, payload });
        },
      },
    };
    const navIntent = createNavigationIntentController({ orca: fakeOrca as never, onHintChange: () => {} });
    const chatRegistry = createChatRegistry();
    let currentOrch: typeof gateOrch | null = gateOrch;

    const wrRuntime = createWorkRouteRuntime({
      orca: fakeOrca as never,
      engine: runtime.workRoute,
      workspaceSync: {
        filePath: path.join(dataDir, 'host-workspace.json'),
        getWorkspaces: () => [
          { id: 'ws-chat', kind: 'worktree', name: 'repo', projectId: 'p1', path: ws, branch: 'main', hostId: 'local' },
        ],
        getFocusedCwd: () => ws,
        getFocusedWorkspaceId: () => 'ws-chat',
      } as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      chatRegistry,
      navigationIntent: navIntent,
      getOrchestrationSnapshot: () => currentOrch,
    });

    try {
      const gateFocus = await wrRuntime.focusActiveTicket();
      assert.equal(gateFocus.focused, true);
      assert.equal(gateFocus.targetKind, 'gate');
      assert.equal(gateFocus.runId, 'run-gate');
      assert.equal(gateFocus.gateId, 'gate-1');
      assert.equal(gateFocus.workspaceId, 'ws-coord');
      assert.deepEqual(openedWorkspaces, ['ws-coord']);
      const navGate = postedEvents.find((e) => e.event === 'deck.navigate')?.payload as NavigationIntent;
      assert.equal(navGate.view, 'workroute');
      assert.equal(navGate.filter, 'attention');
      assert.equal(navGate.ticketKey, '84');

      // Now clear Pending Gate and register an active waiting Chat Session -> focusActiveTicket routes Chat cleanly!
      currentOrch = null;
      postedEvents.length = 0;
      openedWorkspaces.length = 0;
      chatRegistry.registerChat({
        orcaSessionId: 'sess-chat-84',
        title: '工单 #84 讨论',
        agent: 'claude',
        state: 'waiting',
        workspaceId: 'ws-chat',
        ticketKey: '84',
        updatedAt: now,
      });
      const chatFocus = await wrRuntime.focusActiveTicket();
      assert.equal(chatFocus.focused, true);
      assert.equal(chatFocus.targetKind, 'chat');
      assert.equal(chatFocus.ticketKey, '84');
      assert.equal(chatFocus.workspaceId, 'ws-chat');
      assert.deepEqual(openedWorkspaces, ['ws-chat']);
      assert.ok(postedEvents.some((e) => e.event === 'deck.notice'));
      const navChat = postedEvents.find((e) => e.event === 'deck.navigate')?.payload as NavigationIntent;
      assert.equal(navChat.view, 'workroute');
      assert.equal(navChat.filter, 'attention');
      assert.equal(navChat.ticketKey, '84');
    } finally {
      navIntent.dispose();
      wrRuntime.dispose();
      await runtime.dispose();
    }
  });
});
