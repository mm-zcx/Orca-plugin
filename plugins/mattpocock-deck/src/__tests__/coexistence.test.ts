/**
 * src/__tests__/coexistence.test.ts —— 与 `plugins/team-agent-router` 双插件零冲突共存测试（Spec §3.11 / §10 L2）
 *
 * 覆盖 GitHub Issue #23 AC2 共存要求：
 *   (a) 同一个 mockHost 双向挂载（deck 先 / tar 先）：Deck 不注册 agent.prompt.before；TAR 的 agent.prompt.before 照常生效，最多注入一次、无损坏；
 *   (b) agent.tool.after 隔离：deck_issue_report 仅触发 Deck（不写入 TAR 日志），tar_dispatch 仅触发 TAR（不污染 Deck WorkRoute）；实测同步回调延迟（< 5 ms 目标 / < 50 ms 硬限）且同步栈 0 次宿主 / 面板调用；
 *   (c) AUD-17：展开全部 27×2 = 54 份 Deck 提示词模板与全部片段（含 `mm-zcx/Orca-plugin` 等真实占位值），经 TAR 精确 `MENTION_RE` 扫描命中数为 0；
 *   (d) 状态栏 ID（deck-workroute / deck-env vs team-mode）、命令 ID、MCP 服务名与默认数据目录 100% 正交。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { HookContinue, OrcaWorkerApi } from 'orca/worker';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type { WorkRouteSnapshotData } from '../orca-types.ts';
import { createWorkRouteRuntime } from '../work-route-runtime.ts';
import * as deckWorkerMod from '../worker.ts';
import { PLUGIN_ROOT } from './mcp-test-client.ts';

const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const TAR_PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'team-agent-router');
const PROMPT_DATA_PATH = path.join(REPO_ROOT, 'packages', 'mattpocock-deck', 'src', 'panel', 'generated', 'prompt-data.ts');

/** Exact MENTION_RE from plugins/team-agent-router/src/core/prompt-gate.js (Spec §3.11 AUD-17). */
const TAR_MENTION_RE = /(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)(?![\w/:@-]|\.\w)/gi;
const TAR_PROMPT_MARKER = '[Team Agent Router]';

const ISOLATED_ENV_KEYS = [
  'ORCA_MPD_DATA_DIR',
  'ORCA_MPD_REAL_HOME',
  'ORCA_MPD_DISABLE_OS_OPEN',
  'ORCA_MPD_DISABLE_IPC',
  'ORCA_TAR_DATA_DIR',
  'ORCA_TAR_ENDPOINT_DIR',
  'ORCA_TAR_DISABLE_IPC',
  'ORCA_TAR_SKILLS_DIR',
  'ORCA_TAR_DISABLE_CLI_PROBE',
  'ORCA_TAR_DISABLE_CLI_DISPATCH',
] as const;

type WorkerModule = {
  default: (orca: OrcaWorkerApi) => unknown;
  deactivate?: () => unknown;
};

interface ManifestSubset {
  id: string;
  capabilities: Array<{ kind: string }>;
  contributes: {
    commands: Array<{ id: string }>;
    statusBarItems: Array<{ id: string; command: string }>;
    events: Array<{ on: string }>;
    hooks: Array<{ event: string; onError?: 'pass' | 'deny' }>;
    mcpServers: Array<{ name: string }>;
    settings: Array<{ key: string; placeholder?: string }>;
  };
}

let savedEnv: Record<string, string | undefined> = {};
let tmpRoots: string[] = [];
let activeWorkers: TestWorker[] = [];

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}

async function readManifest(pluginDir: string): Promise<ManifestSubset> {
  return JSON.parse(await fs.readFile(path.join(pluginDir, 'orca-plugin.json'), 'utf8')) as ManifestSubset;
}

async function loadTarWorkerModule(): Promise<WorkerModule> {
  const tarWorkerUrl = pathToFileURL(path.join(TAR_PLUGIN_ROOT, 'src', 'worker.ts')).href;
  return (await import(tarWorkerUrl)) as WorkerModule;
}

async function readTarNdjsonEvents(tarDataDir: string): Promise<Array<Record<string, unknown>>> {
  const logPath = path.join(tarDataDir, 'tar.ndjson');
  const raw = await fs.readFile(logPath, 'utf8').catch(() => '');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function mountBothPlugins(order: 'deck-first' | 'tar-first'): Promise<{
  host: MockHost;
  deckWorker: TestWorker;
  tarWorker: TestWorker;
  deckDataDir: string;
  tarDataDir: string;
  tarEndpointDir: string;
  wsPath: string;
}> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-coex-${order}-`)));
  tmpRoots.push(root);
  const realHome = path.join(root, 'home');
  const deckDataDir = path.join(root, 'deck-data');
  const tarDataDir = path.join(root, 'tar-data');
  const tarEndpointDir = path.join(root, 'tar-endpoint');
  const tarSkillsDir = path.join(root, 'tar-skills');
  const wsPath = path.join(root, 'shared-repo');
  await Promise.all([
    fs.mkdir(realHome, { recursive: true }),
    fs.mkdir(deckDataDir, { recursive: true }),
    fs.mkdir(tarDataDir, { recursive: true }),
    fs.mkdir(tarEndpointDir, { recursive: true }),
    fs.mkdir(tarSkillsDir, { recursive: true }),
    fs.mkdir(wsPath, { recursive: true }),
  ]);

  process.env.ORCA_MPD_DATA_DIR = deckDataDir;
  process.env.ORCA_MPD_REAL_HOME = realHome;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  process.env.ORCA_MPD_DISABLE_IPC = '1';
  process.env.ORCA_TAR_DATA_DIR = tarDataDir;
  process.env.ORCA_TAR_ENDPOINT_DIR = tarEndpointDir;
  process.env.ORCA_TAR_DISABLE_IPC = '1';
  process.env.ORCA_TAR_SKILLS_DIR = tarSkillsDir;
  process.env.ORCA_TAR_DISABLE_CLI_PROBE = '1';
  process.env.ORCA_TAR_DISABLE_CLI_DISPATCH = '1';

  const [deckManifest, tarManifest, tarWorkerMod] = await Promise.all([
    readManifest(PLUGIN_ROOT),
    readManifest(TAR_PLUGIN_ROOT),
    loadTarWorkerModule(),
  ]);

  const combinedCapabilities = Array.from(
    new Set([
      ...deckManifest.capabilities.map((c) => c.kind),
      ...tarManifest.capabilities.map((c) => c.kind),
    ]),
  );

  const host = mockHost({
    capabilities: combinedCapabilities,
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-coex',
        branch: 'main',
        displayName: 'shared-repo',
        terminals: [
          { id: 'term-coex-1', title: 'claude' },
          { id: 'term-coex-2', title: 'claude' },
        ],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-coex',
            kind: 'worktree',
            name: 'shared-repo',
            projectId: 'proj-coex',
            path: wsPath,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'terminal.list': {
        terminals: [
          { id: 'term-coex-1', title: 'claude' },
          { id: 'term-coex-2', title: 'claude' },
        ],
        truncated: false,
      },
      'agents.list': {
        agents: [
          {
            sessionId: 'sess-coex-1',
            terminalId: 'term-coex-1',
            title: 'Claude #88',
            state: 'working',
            stateStartedAt: Date.now() - 1000,
          },
        ],
      },
      'statusBar.update': { ok: true },
    },
  });

  const mountDeck = async (): Promise<TestWorker> => {
    const w = await mountWorker(deckWorkerMod, {
      host,
      events: deckManifest.contributes.events.map((e) => e.on),
      commands: deckManifest.contributes.commands.map((c) => c.id),
      hooks: deckManifest.contributes.hooks,
    });
    activeWorkers.push(w);
    return w;
  };

  const mountTar = async (): Promise<TestWorker> => {
    const w = await mountWorker(tarWorkerMod as never, {
      host,
      events: tarManifest.contributes.events.map((e) => e.on),
      commands: tarManifest.contributes.commands.map((c) => c.id),
      hooks: tarManifest.contributes.hooks,
    });
    activeWorkers.push(w);
    return w;
  };

  let deckWorker: TestWorker;
  let tarWorker: TestWorker;
  if (order === 'deck-first') {
    deckWorker = await mountDeck();
    tarWorker = await mountTar();
  } else {
    tarWorker = await mountTar();
    deckWorker = await mountDeck();
  }

  return { host, deckWorker, tarWorker, deckDataDir, tarDataDir, tarEndpointDir, wsPath };
}

/** Simulates Orca's serial hook chain across two mounted plugins (only plugins declaring agent.prompt.before run). */
async function firePromptBeforeChain(
  chain: readonly { name: 'deck' | 'tar'; worker: TestWorker }[],
  event: { workspaceId: string; terminalId?: string; agent?: string; prompt: string; inputKind: 'driving' | 'orchestration' | 'launch' },
): Promise<{ kind: 'continue'; event: typeof event } | { kind: 'deny'; reason: string }> {
  let current = { ...event };
  for (const entry of chain) {
    if (entry.name === 'deck') {
      // Deck v0.2 does NOT declare or register agent.prompt.before; verify host refuses firing it on Deck.
      await assert.rejects(
        () => entry.worker.hooks.fire('agent.prompt.before', current as never),
        /not in contributes\.hooks/,
      );
      continue;
    }
    const res = (await entry.worker.hooks.fire('agent.prompt.before', current as never)) as
      | { kind: 'continue'; event: typeof event }
      | { kind: 'deny'; reason: string };
    if (res.kind === 'deny') return res;
    current = { ...res.event };
  }
  return { kind: 'continue', event: current };
}

beforeEach(() => {
  for (const key of ISOLATED_ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(async () => {
  while (activeWorkers.length > 0) {
    const w = activeWorkers.pop()!;
    await w.deactivate().catch(() => undefined);
  }
  while (tmpRoots.length > 0) {
    const r = tmpRoots.pop()!;
    await fs.rm(r, { recursive: true, force: true }).catch(() => undefined);
  }
  for (const key of ISOLATED_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('Coexistence (L2): disjoint namespaces, status bars & data directories (d)', () => {
  test('statusBar IDs, command IDs, MCP server names & default dataDirs are 100% disjoint', async () => {
    if (!(await exists(TAR_PLUGIN_ROOT))) return;
    const [deck, tar] = await Promise.all([readManifest(PLUGIN_ROOT), readManifest(TAR_PLUGIN_ROOT)]);

    const deckStatusIds = new Set(deck.contributes.statusBarItems.map((s) => s.id));
    const tarStatusIds = new Set(tar.contributes.statusBarItems.map((s) => s.id));
    assert.deepEqual([...deckStatusIds].sort(), ['deck-env', 'deck-workroute']);
    assert.deepEqual([...tarStatusIds], ['team-mode']);
    for (const id of deckStatusIds) assert.equal(tarStatusIds.has(id), false, `statusBar collision: ${id}`);

    const deckCmdIds = new Set(deck.contributes.commands.map((c) => c.id));
    const tarCmdIds = new Set(tar.contributes.commands.map((c) => c.id));
    for (const id of deckCmdIds) assert.equal(tarCmdIds.has(id), false, `command collision: ${id}`);

    const deckMcp = deck.contributes.mcpServers.map((m) => m.name);
    const tarMcp = tar.contributes.mcpServers.map((m) => m.name);
    assert.deepEqual(deckMcp, ['mattpocock-deck']);
    assert.deepEqual(tarMcp, ['team-agent-router']);
    assert.notEqual(deckMcp[0], tarMcp[0]);

    const deckDataPlaceholder = deck.contributes.settings.find((s) => s.key === 'dataDir')?.placeholder;
    const tarDataPlaceholder = tar.contributes.settings.find((s) => s.key === 'dataDir')?.placeholder;
    assert.equal(deckDataPlaceholder, '~/.orca/mattpocock-deck');
    assert.equal(tarDataPlaceholder, '~/.orca/team-agent-router');
    assert.notEqual(deckDataPlaceholder, tarDataPlaceholder);

    // Deck does NOT declare agent.prompt.before (Spec §3.5 / §3.11)
    assert.equal(deck.contributes.hooks.some((h) => h.event === 'agent.prompt.before'), false);
    assert.equal(tar.contributes.hooks.some((h) => h.event === 'agent.prompt.before'), true);
  });
});

describe('Coexistence (L2): dual-plugin mount on shared mockHost (a & b)', () => {
  for (const order of ['deck-first', 'tar-first'] as const) {
    test(`(${order}) Deck does not register agent.prompt.before; TAR prompt gate injects at most once cleanly`, async () => {
      if (!(await exists(TAR_PLUGIN_ROOT))) return;
      const { host, deckWorker, tarWorker } = await mountBothPlugins(order);
      assert.equal(deckWorker.refusals.length, 0);
      assert.equal(tarWorker.refusals.length, 0);

      // Verify both plugins updated their own distinct statusBar IDs on the shared mockHost
      const statusIds = new Set(
        host.callsOf('statusBar.update').map((c) => (c as { id: string }).id),
      );
      assert.ok(statusIds.has('deck-workroute'), 'deck-workroute updated');
      assert.ok(statusIds.has('deck-env'), 'deck-env updated');
      assert.ok(statusIds.has('team-mode'), 'team-mode updated');

      const chain =
        order === 'deck-first'
          ? ([
              { name: 'deck', worker: deckWorker },
              { name: 'tar', worker: tarWorker },
            ] as const)
          : ([
              { name: 'tar', worker: tarWorker },
              { name: 'deck', worker: deckWorker },
            ] as const);

      // 1. Plain Deck prompt (Team Mode OFF, repo wrapped in backticks) -> byte-identical pass-through
      const deckPrompt = '/implement\nRepo: `mm-zcx/Orca-plugin`\nIssue: https://github.com/mm-zcx/Orca-plugin/issues/23';
      const plainRes = await firePromptBeforeChain(chain, {
        workspaceId: 'ws-coex',
        terminalId: 'term-coex-1',
        agent: 'claude',
        prompt: deckPrompt,
        inputKind: 'launch',
      });
      assert.equal(plainRes.kind, 'continue');
      if (plainRes.kind === 'continue') {
        assert.equal(plainRes.event.prompt, deckPrompt, 'Deck prompt without bare @owner/role must pass through byte-identical');
      }

      // 2. Direct @default/reviewer mention -> TAR injects header once; Deck leaves it untouched
      const mentionPrompt = 'Please have @default/reviewer inspect this diff.';
      const mentionRes = await firePromptBeforeChain(chain, {
        workspaceId: 'ws-coex',
        terminalId: 'term-coex-1',
        agent: 'claude',
        prompt: mentionPrompt,
        inputKind: 'launch',
      });
      assert.equal(mentionRes.kind, 'continue');
      if (mentionRes.kind === 'continue') {
        const occurrences = mentionRes.event.prompt.split(TAR_PROMPT_MARKER).length - 1;
        assert.equal(occurrences, 1, 'TAR header must be injected exactly once');
        assert.ok(mentionRes.event.prompt.endsWith(mentionPrompt), 'original prompt must be preserved verbatim');
      }

      // 3. Toggle TAR Team Mode ON -> TAR injects lead header exactly once in either load order
      await tarWorker.command('team-router.toggleWorkspaceMode');
      const teamModeRes = await firePromptBeforeChain(chain, {
        workspaceId: 'ws-coex',
        terminalId: 'term-coex-1',
        agent: 'claude',
        prompt: deckPrompt,
        inputKind: 'launch',
      });
      assert.equal(teamModeRes.kind, 'continue');
      if (teamModeRes.kind === 'continue') {
        const occurrences = teamModeRes.event.prompt.split(TAR_PROMPT_MARKER).length - 1;
        assert.equal(occurrences, 1, 'TAR Team Mode header must be injected at most once');
        assert.ok(teamModeRes.event.prompt.endsWith(deckPrompt));
      }
    });
  }

  test('agent.tool.after isolation: deck_issue_report affects only Deck; tar_dispatch affects only TAR', async () => {
    if (!(await exists(TAR_PLUGIN_ROOT))) return;
    const { deckWorker, tarWorker, tarDataDir, wsPath } = await mountBothPlugins('deck-first');

    // 1. Fire deck_issue_report through both plugins
    const deckToolEvent = {
      workspaceId: 'ws-coex',
      terminalId: 'term-coex-1',
      agent: 'claude',
      tool: 'mcp__mattpocock-deck__deck_issue_report',
      input: { key: '88', status: 'in_progress' },
      output: { structuredContent: { status: 'ok', data: { key: '88' } } },
    };
    await deckWorker.hooks.fire('agent.tool.after', deckToolEvent as never);
    await tarWorker.hooks.fire('agent.tool.after', deckToolEvent as never);
    await pause(80);

    // Deck bound term-coex-1 <-> ticket #88
    const snapAfterDeck = (await deckWorker.request(
      'deck.workroute.snapshot' as never,
      { cwd: wsPath, reconcile: false } as never,
      { panel: 'deck' },
    )) as WorkRouteSnapshotData;
    assert.ok(
      snapAfterDeck.tickets.some((t) => t.ticketKey === '88' && t.terminalIds.includes('term-coex-1')),
      'Deck must bind term-coex-1 <-> ticket #88 on deck_issue_report',
    );

    // TAR must NOT log deck_issue_report
    const tarEventsAfterDeck = await readTarNdjsonEvents(tarDataDir);
    assert.equal(
      tarEventsAfterDeck.some((e) => e.event === 'tool_after' && String(e.tool ?? '').includes('deck_issue_report')),
      false,
      'TAR must ignore deck_issue_report',
    );

    // 2. Fire tar_dispatch through both plugins
    const tarToolEvent = {
      workspaceId: 'ws-coex',
      terminalId: 'term-coex-2',
      agent: 'claude',
      tool: 'mcp__team-agent-router__tar_dispatch',
      input: { number: 99, memberKey: 'default/reviewer' },
    };
    await deckWorker.hooks.fire('agent.tool.after', tarToolEvent as never);
    await tarWorker.hooks.fire('agent.tool.after', tarToolEvent as never);
    await pause(80);

    // TAR logged tar_dispatch
    const tarEventsAfterTar = await readTarNdjsonEvents(tarDataDir);
    assert.equal(
      tarEventsAfterTar.some((e) => e.event === 'tool_after' && String(e.tool ?? '').includes('tar_dispatch')),
      true,
      'TAR must record tar_dispatch in tar.ndjson',
    );

    // Deck must NOT bind term-coex-2 or ticket #99 from tar_dispatch
    const snapAfterTar = (await deckWorker.request(
      'deck.workroute.snapshot' as never,
      { cwd: wsPath, reconcile: false } as never,
      { panel: 'deck' },
    )) as WorkRouteSnapshotData;
    assert.equal(
      snapAfterTar.tickets.some((t) => t.ticketKey === '99' || t.terminalIds.includes('term-coex-2')),
      false,
      'Deck must ignore tar_dispatch',
    );
  });

  test('Deck agent.tool.after synchronous callback latency < 5 ms (hard limit < 50 ms) with 0 sync host/panel calls', async () => {
    let syncHostCalls = 0;
    let syncPanelPosts = 0;
    const fakeOrca = {
      host: {
        has: () => true,
        call: () => {
          syncHostCalls += 1;
          return Promise.resolve({});
        },
      },
      panels: {
        post: () => {
          syncPanelPosts += 1;
        },
      },
      log: () => undefined,
    } as unknown as OrcaWorkerApi;

    const rt = createWorkRouteRuntime({
      orca: fakeOrca,
      engine: {
        snapshot: async () => {
          syncHostCalls += 1;
          return { at: Date.now(), rootKey: '/tmp/bench', tickets: [] };
        },
        note: async () => {
          syncHostCalls += 1;
          return { ok: true };
        },
        release: async () => {
          syncHostCalls += 1;
          return { ok: true };
        },
      } as never,
      workspaceSync: {
        getFocusedWorkspace: () => ({
          id: 'ws-bench',
          path: '/tmp/bench',
          name: 'bench',
          projectId: 'proj-bench',
          kind: 'worktree',
          branch: 'main',
          hostId: 'local',
        }),
        getKnownWorkspaces: () => [],
      } as never,
      refreshStatusBar: async () => {
        syncHostCalls += 1;
      },
      setEnvHint: () => {
        syncHostCalls += 1;
      },
    });

    const sampleEvents = [
      { workspaceId: 'ws-bench', terminalId: 't-1', tool: 'mcp__mattpocock-deck__deck_issue_report', input: { key: '101', status: 'in_progress' }, output: { structuredContent: { status: 'ok', data: { key: '101' } } } },
      { workspaceId: 'ws-bench', terminalId: 't-2', tool: 'mcp__mattpocock-deck__deck_issue_get', input: { key: '102' } },
      { workspaceId: 'ws-bench', terminalId: 't-3', tool: 'mcp__team-agent-router__tar_dispatch', input: { memberKey: 'default/reviewer' } },
      { workspaceId: 'ws-bench', terminalId: 't-4', tool: 'Read', input: { path: 'README.md' } },
    ];

    const durationsMs: number[] = [];
    let nextCalled = 0;
    const noopNext = (): HookContinue => {
      nextCalled += 1;
      return { kind: 'continue' } as unknown as HookContinue;
    };

    try {
      const ITERATIONS = 200;
      for (let i = 0; i < ITERATIONS; i += 1) {
        const ev = sampleEvents[i % sampleEvents.length]!;
        const beforeHost = syncHostCalls;
        const beforePanel = syncPanelPosts;
        const t0 = performance.now();
        rt.handleToolAfterHook(ev as never, noopNext as never);
        const dt = performance.now() - t0;
        durationsMs.push(dt);
        assert.equal(syncHostCalls, beforeHost, `iteration ${i}: sync host.call forbidden inside agent.tool.after`);
        assert.equal(syncPanelPosts, beforePanel, `iteration ${i}: sync panels.post/broadcast forbidden inside agent.tool.after`);
      }

      assert.equal(nextCalled, 200);
      const sorted = [...durationsMs].sort((a, b) => a - b);
      const maxMs = sorted[sorted.length - 1]!;
      const p95Ms = sorted[Math.floor(sorted.length * 0.95)]!;
      const avgMs = durationsMs.reduce((a, b) => a + b, 0) / durationsMs.length;

      assert.ok(avgMs < 5, `avg hook latency ${avgMs.toFixed(3)} ms exceeded 5 ms target`);
      assert.ok(p95Ms < 5, `p95 hook latency ${p95Ms.toFixed(3)} ms exceeded 5 ms target`);
      assert.ok(maxMs < 50, `max hook latency ${maxMs.toFixed(3)} ms exceeded 50 ms hard limit`);
    } finally {
      rt.dispose();
    }
  });
});

describe('Coexistence (L2 / AUD-17): all Deck prompt templates have ZERO matches against TAR MENTION_RE', () => {
  test('expands all 27 templates (zh & en) + fragments with realistic GitHub slug and verifies 0 MENTION_RE hits', async () => {
    if (!(await exists(PROMPT_DATA_PATH))) return;

    // Negative control: confirm MENTION_RE is live and catches bare @owner/repo
    assert.equal([...'Ping @mm-zcx/Orca-plugin now'.matchAll(TAR_MENTION_RE)].length, 1);

    const promptDataMod = (await import(pathToFileURL(PROMPT_DATA_PATH).href)) as {
      PROMPT_TEMPLATE_DATA: Record<string, { zh: string; en: string; placeholders: readonly string[] }>;
      PROMPT_FRAGMENT_DATA: Record<string, { zh?: string; en?: string; cli?: { zh: string; en: string }; cliBrand?: { zh: string; en: string } }>;
    };

    const tarPromptGatePath = path.join(TAR_PLUGIN_ROOT, 'src', 'core', 'prompt-gate.js');
    const tarGateMod = (await exists(tarPromptGatePath))
      ? ((await import(pathToFileURL(tarPromptGatePath).href)) as {
          extractDirectMentions: (rawInput: string) => string[];
        })
      : null;

    const placeholderValues: Record<string, string> = {
      repo: '`mm-zcx/Orca-plugin`',
      url: 'https://github.com/mm-zcx/Orca-plugin/issues/23',
      trackerLine: 'GitHub (`mm-zcx/Orca-plugin`)',
      trackerChoice: 'GitHub',
      backendNote: '后端：GitHub (`mm-zcx/Orca-plugin`)',
      labelReqs: '',
      contextLayout: '单上下文目录（根目录 `GLOSSARY.md` + `docs/adr/`）',
      from: 'markdown',
      to: 'github',
      probeList: '`~/.claude/skills`, `~/.agents/skills`',
      probeCount: '2',
      closed: '8',
      total: '11',
      n: '23',
      title: 'v0.2 验收与发布准备',
      subIssue: '#23',
      subject: '环境检查',
      ts: '2026-12-15T08:00:00Z',
      path: '.scratch/handoff/2026-12-15.md',
    };

    const templateEntries = Object.entries(promptDataMod.PROMPT_TEMPLATE_DATA);
    assert.equal(templateEntries.length, 27, 'expected 27 Deck prompt templates');

    let expandedCount = 0;
    const hits: string[] = [];

    for (const [id, entry] of templateEntries) {
      for (const lang of ['zh', 'en'] as const) {
        let text = entry[lang];
        for (const [k, v] of Object.entries(placeholderValues)) {
          text = text.replaceAll(`{${k}}`, v);
        }
        expandedCount += 1;

        const rawMatches = [...text.matchAll(TAR_MENTION_RE)].map((m) => m[0]);
        if (rawMatches.length > 0) {
          hits.push(`${id}.${lang} raw MENTION_RE matched: ${rawMatches.join(', ')}`);
        }
        if (tarGateMod) {
          const gateMentions = tarGateMod.extractDirectMentions(text);
          if (gateMentions.length > 0) {
            hits.push(`${id}.${lang} extractDirectMentions matched: ${gateMentions.join(', ')}`);
          }
        }
      }
    }

    // Also scan all fragments
    for (const [fragId, frag] of Object.entries(promptDataMod.PROMPT_FRAGMENT_DATA)) {
      const texts = [frag.zh, frag.en, frag.cli?.zh, frag.cli?.en, frag.cliBrand?.zh, frag.cliBrand?.en].filter(
        (t): t is string => typeof t === 'string',
      );
      for (const text of texts) {
        const rawMatches = [...text.matchAll(TAR_MENTION_RE)].map((m) => m[0]);
        if (rawMatches.length > 0) {
          hits.push(`fragment.${fragId} raw MENTION_RE matched: ${rawMatches.join(', ')}`);
        }
      }
    }

    assert.equal(expandedCount, 54);
    assert.deepEqual(hits, [], `AUD-17 MENTION_RE violations:\n${hits.join('\n')}`);
  });
});
