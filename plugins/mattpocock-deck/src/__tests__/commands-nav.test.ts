/**
 * src/__tests__/commands-nav.test.ts —— Issue #21: 6 Commands Manifest & Navigation Handshake
 *
 * 覆盖：
 *   1. `orca-plugin.json` 精确声明 6 条命令（含 `mattpocock-deck.new-demand` 与 `mattpocock-deck.run-skill`，`when: "workspace"`）；
 *   2. `mattpocock-deck.new-demand`：可见面板 300ms 内 ack（不进提示态）vs 隐藏面板 300ms 无 ack → `deck-workroute` `accent` 提示态（`点击打开 Deck · 新建需求` / EN `Open Deck · New Demand`），点击提示态消费并保留 `'new-demand'`，冷启动 `deck.bootstrap` 一次性消费；
 *   3. `mattpocock-deck.run-skill`：可见面板 300ms 内 ack（不进提示态）vs 隐藏面板 300ms 无 ack → `deck-workroute` `accent` 提示态（`点击打开 Deck · 运行技能` / EN `Open Deck · Run Skill`），点击提示态消费并保留 `'skill-quick-pick'`，冷启动 `deck.bootstrap` 一次性消费。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type { DeckBootstrapData, NavigationIntent } from '../orca-types.ts';
import * as workerMod from '../worker.ts';
import { PLUGIN_ROOT } from './mcp-test-client.ts';

const ISOLATION_ENV_KEYS: readonly string[] = [
  'ORCA_MPD_DATA_DIR',
  'ORCA_MPD_REAL_HOME',
  'ORCA_MPD_DISABLE_OS_OPEN',
  'ORCA_MPD_DISABLE_IPC',
];

let roots: string[] = [];
let mounted: { worker: TestWorker; host: MockHost; dataDir: string; ws: string } | null = null;
let savedEnv: Record<string, string | undefined> = {};

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) assert.fail(`${label} was not met within ${timeoutMs} ms`);
    await pause(15);
  }
}

function callRpc(worker: TestWorker, name: string, input?: unknown): Promise<unknown> {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
}

function lastStatusBar(host: MockHost): Record<string, { id: string; text: string; icon?: string; tone?: string; tooltip?: string }> {
  const out: Record<string, { id: string; text: string; icon?: string; tone?: string; tooltip?: string }> = {};
  for (const raw of host.callsOf('statusBar.update')) {
    const entry = raw as { id: string; text: string; icon?: string; tone?: string; tooltip?: string };
    out[entry.id] = entry;
  }
  return out;
}

async function mountNavApp(): Promise<{ worker: TestWorker; host: MockHost; dataDir: string; ws: string }> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-cmd-nav-')));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const ws = path.join(root, 'repo-nav');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(ws, { recursive: true });

  process.env.ORCA_MPD_DATA_DIR = dataDir;
  process.env.ORCA_MPD_REAL_HOME = home;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  process.env.ORCA_MPD_DISABLE_IPC = '1';

  const workspaces = [
    { id: 'ws-nav', kind: 'worktree', name: 'repo-nav', projectId: 'proj-nav', path: ws, branch: 'main', hostId: 'local' },
  ];
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-nav', branch: 'main', displayName: 'repo-nav', terminals: [] },
      'workspace.list': () => ({ workspaces, truncated: false }),
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': { agents: [] },
      'terminal.focus': { focused: true },
      'statusBar.update': { ok: true },
    },
  });

  const worker = await mountWorker(workerMod, { host });
  mounted = { worker, host, dataDir, ws };
  return mounted;
}

beforeEach(() => {
  for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(async () => {
  if (mounted) {
    const cur = mounted;
    mounted = null;
    await cur.worker.deactivate();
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

describe('Issue #21: Commands manifest (exact 6) & new-demand / run-skill navigation handshake', () => {
  test('orca-plugin.json declares exact 6 commands matching Spec §3.9 with when: "workspace"', async () => {
    const raw = await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8');
    const manifest = JSON.parse(raw) as {
      contributes: { commands: Array<{ id: string; title: string; when?: string }> };
    };
    assert.equal(manifest.contributes.commands.length, 6, 'manifest must declare exact 6 commands (§3.9)');
    assert.deepEqual(manifest.contributes.commands, [
      {
        id: 'mattpocock-deck.open-workroute',
        title: 'MattPocock Deck: Open WorkRoute',
        when: 'workspace',
      },
      {
        id: 'mattpocock-deck.new-demand',
        title: 'MattPocock Deck: New Demand (Explore / Implement)',
        when: 'workspace',
      },
      {
        id: 'mattpocock-deck.refreshStatus',
        title: 'MattPocock Deck: Force Refresh Snapshot & Checks',
        when: 'workspace',
      },
      {
        id: 'mattpocock-deck.focus-active-ticket',
        title: 'MattPocock Deck: Focus Active Ticket Terminal',
        when: 'workspace',
      },
      {
        id: 'mattpocock-deck.run-skill',
        title: 'MattPocock Deck: Run Skill Quick-Pick',
        when: 'workspace',
      },
      {
        id: 'mattpocock-deck.runChecks',
        title: 'MattPocock Deck: Run Environment Checks',
        when: 'workspace',
      },
    ]);
  });

  test('mattpocock-deck.new-demand: visible ack vs hidden 300ms accent hint (zh & en), hint click & one-shot bootstrap', async () => {
    const { worker, host } = await mountNavApp();

    // 1. Visible panel acks within 300ms -> no accent hint & bootstrap has no pending intent
    await worker.command('mattpocock-deck.new-demand');
    const nav1 = worker.posts.filter((p) => p.event === 'deck.navigate').at(-1)?.payload as NavigationIntent | undefined;
    assert.ok(nav1 && nav1.view === 'new-demand' && typeof nav1.id === 'string');
    const ackRes = (await callRpc(worker, 'deck.intent.ack', { id: nav1.id })) as { acked: boolean; id: string };
    assert.deepEqual(ackRes, { acked: true, id: nav1.id });
    await pause(360);
    assert.notEqual(lastStatusBar(host)['deck-workroute']?.tone, 'accent');
    const bootAfterAck = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(bootAfterAck.pendingNavigationIntent, undefined);

    // 2. Hidden panel (no ack within 300ms) -> deck-workroute enters accent hint `点击打开 Deck · 新建需求`
    await worker.command('mattpocock-deck.new-demand');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text === '点击打开 Deck · 新建需求',
      'deck-workroute enters zh new-demand accent hint',
    );
    const zhHint = lastStatusBar(host)['deck-workroute'];
    assert.equal(zhHint?.tone, 'accent');
    assert.equal(zhHint?.icon, 'layers');

    // 3. Clicking the hint (open-workroute) preserves 'new-demand' view and clears hint immediately
    await worker.command('mattpocock-deck.open-workroute');
    const reposted = worker.posts.filter((p) => p.event === 'deck.navigate').at(-1)?.payload as NavigationIntent | undefined;
    assert.equal(reposted?.view, 'new-demand', 'clicking hint must preserve new-demand view');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text !== '点击打开 Deck · 新建需求',
      'deck-workroute exits hint state after clicking hint',
    );

    // 4. Cold-start bootstrap consumes the pending intent once
    const boot1 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot1.pendingNavigationIntent?.view, 'new-demand');
    const boot2 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot2.pendingNavigationIntent, undefined, 'pending intent must be one-shot consumed');

    // 5. EN locale hint check (`Open Deck · New Demand`)
    await callRpc(worker, 'deck.prefs.set', { key: 'matt-deck:locale', value: 'en' });
    await worker.command('mattpocock-deck.new-demand');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text === 'Open Deck · New Demand',
      'deck-workroute enters en new-demand accent hint',
    );
    assert.equal(lastStatusBar(host)['deck-workroute']?.tone, 'accent');
    const bootEn = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(bootEn.pendingNavigationIntent?.view, 'new-demand');
  });

  test('mattpocock-deck.run-skill: visible ack vs hidden 300ms accent hint (zh & en), hint click & one-shot bootstrap', async () => {
    const { worker, host } = await mountNavApp();

    // 1. Visible panel acks within 300ms -> no accent hint
    await worker.command('mattpocock-deck.run-skill');
    const nav1 = worker.posts.filter((p) => p.event === 'deck.navigate').at(-1)?.payload as NavigationIntent | undefined;
    assert.ok(nav1 && nav1.view === 'skill-quick-pick' && typeof nav1.id === 'string');
    const ackRes = (await callRpc(worker, 'deck.intent.ack', { id: nav1.id })) as { acked: boolean; id: string };
    assert.deepEqual(ackRes, { acked: true, id: nav1.id });
    await pause(360);
    assert.notEqual(lastStatusBar(host)['deck-workroute']?.tone, 'accent');

    // 2. Hidden panel (no ack within 300ms) -> deck-workroute enters accent hint `点击打开 Deck · 运行技能`
    await worker.command('mattpocock-deck.run-skill');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text === '点击打开 Deck · 运行技能',
      'deck-workroute enters zh run-skill accent hint',
    );
    const zhHint = lastStatusBar(host)['deck-workroute'];
    assert.equal(zhHint?.tone, 'accent');
    assert.equal(zhHint?.icon, 'layers');

    // 3. Clicking the hint (open-workroute) preserves 'skill-quick-pick' view and clears hint immediately
    await worker.command('mattpocock-deck.open-workroute');
    const reposted = worker.posts.filter((p) => p.event === 'deck.navigate').at(-1)?.payload as NavigationIntent | undefined;
    assert.equal(reposted?.view, 'skill-quick-pick', 'clicking hint must preserve skill-quick-pick view');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text !== '点击打开 Deck · 运行技能',
      'deck-workroute exits hint state after clicking hint',
    );

    // 4. Cold-start bootstrap consumes once
    const boot1 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot1.pendingNavigationIntent?.view, 'skill-quick-pick');
    const boot2 = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(boot2.pendingNavigationIntent, undefined);

    // 5. EN locale hint check (`Open Deck · Run Skill`)
    await callRpc(worker, 'deck.prefs.set', { key: 'matt-deck:locale', value: 'en' });
    await worker.command('mattpocock-deck.run-skill');
    await waitUntil(
      () => lastStatusBar(host)['deck-workroute']?.text === 'Open Deck · Run Skill',
      'deck-workroute enters en run-skill accent hint',
    );
    assert.equal(lastStatusBar(host)['deck-workroute']?.tone, 'accent');
    const bootEn = (await callRpc(worker, 'deck.bootstrap', {})) as DeckBootstrapData;
    assert.equal(bootEn.pendingNavigationIntent?.view, 'skill-quick-pick');
  });
});
