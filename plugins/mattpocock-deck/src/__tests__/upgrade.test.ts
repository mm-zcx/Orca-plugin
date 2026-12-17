/**
 * src/__tests__/upgrade.test.ts —— v0.1 → v0.2 升级底座（v0.2 spec §3.7 / §3.12 / §8.1 / §8.2）
 *
 * 只测跨 Orca Host API 与 RPC 契约的那一层：
 *   - 数据目录：Worker 与 MCP 进程按同一条规则（环境变量 → 设置 → 默认）落到同一目录；
 *   - 设置迁移：`defaultDeliveryMode` 的旧值读时迁移并写回，`deliveryAutoEnter` 的新默认只补给没显式设过的人；
 *   - 三个旧宿主偏好键：源码与构建产物里零引用，留在 ui-prefs.json 里的旧值原样可读、零报错。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { JsonValue } from 'orca';
import { afterEach, assert, beforeEach, describe, hostError, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type { ApiResult, PrefsGetData } from '../deck-contract.d.ts';
import type { DeckBootstrapData } from '../orca-types.ts';
import * as workerMod from '../worker.ts';
import { handshake, PLUGIN_ROOT, startMcpClient } from './mcp-test-client.ts';

const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const POINTER_FILE = path.join('.orca', 'mattpocock-deck', 'data-dir.json');
const PREFS_FILE = path.join('.orca', 'mattpocock-deck', 'ui-prefs.json');
const HOST_WORKSPACE_FILE = 'host-workspace.json';
const MCP_FILE = 'mcp-server.mjs';
const LEGACY_PREF_KEYS: readonly string[] = ['matt-deck:antigravity-send-mode', 'matt-deck:auto-inline-bar', 'matt-deck:pane-bar-pos'];

interface UpgradeApp {
  worker: TestWorker;
  host: MockHost;
  root: string;
  /** The isolated real home (ORCA_MPD_REAL_HOME): the pointer, ui-prefs.json and the default data directory live here. */
  home: string;
  ws: string;
}

interface MountOptions {
  /** What Settings held before the worker started (v0.1 or v0.2 spellings). */
  settings?: Record<string, JsonValue>;
  /** ORCA_MPD_DATA_DIR for the worker; omitted means "not set", as for a v0.1 user who never heard of it. */
  dataDirEnv?: string;
  /** Host answers that replace the built-in ones (e.g. a refused settings.set). */
  results?: Record<string, unknown>;
  /** Runs after the directories and the env exist, before activate: seed stale files here. */
  beforeActivate?: (dirs: { root: string; home: string; ws: string }) => Promise<void>;
}

let app: UpgradeApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

function call(worker: TestWorker, name: string, input?: unknown): Promise<unknown> {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}

async function readJson(target: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(target, 'utf8'));
}

async function bootstrap(worker: TestWorker): Promise<DeckBootstrapData> {
  return (await call(worker, 'deck.bootstrap')) as DeckBootstrapData;
}

function settingsWrites(host: MockHost): Array<{ key: string; value: unknown }> {
  return host.callsOf('settings.set').map((params) => params as { key: string; value: unknown });
}

/** The MCP process as the host launches it: the manifest line, the real home, and no data-directory variable unless given. */
function hostMcpEnv(home: string, dataDir?: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: path.join(home, 'unused-home'), ORCA_MPD_REAL_HOME: home, ...(dataDir ? { ORCA_MPD_DATA_DIR: dataDir } : {}) };
}

/** Proves the MCP process reached this worker's sidecar: deck_context without a cwd resolves through host-workspace.json. */
async function assertMcpReachesWorker(env: NodeJS.ProcessEnv, ws: string): Promise<void> {
  const mcp = await startMcpClient(env);
  try {
    const init = await handshake(mcp, 'mpd-upgrade');
    assert.equal(init.result?.serverInfo?.name, 'orca-mattpocock-deck');
    const context = await mcp.send('tools/call', { name: 'deck_context', arguments: {} });
    assert.equal(context.error, undefined, JSON.stringify(context.error));
    assert.notEqual(context.result?.isError, true, JSON.stringify(context.result));
    // No backend was selected here, so the honest answer is ok:false / no-backend — what matters is that the
    // question reached this worker: the workspace came out of host-workspace.json in the worker's data directory.
    const structured = context.result?.structuredContent as { ok?: boolean; status?: string; reason?: string; workspace?: { root: string } };
    assert.ok(structured?.ok === true || (structured?.status === 'unsupported' && structured?.reason === 'no-backend'), JSON.stringify(structured));
    assert.equal(structured?.workspace?.root, ws);
  } finally {
    await mcp.close();
  }
}

async function mountUpgradeApp(options: MountOptions = {}): Promise<UpgradeApp> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-upgrade-')));
  const home = path.join(root, 'home');
  const ws = path.join(root, 'upgrade-repo');
  await fs.mkdir(home);
  await fs.mkdir(ws);
  // A v0.1 user upgrading has no data-directory variable: the setting and the pointer are what must carry them.
  delete process.env.ORCA_MPD_DATA_DIR;
  if (options.dataDirEnv !== undefined) process.env.ORCA_MPD_DATA_DIR = options.dataDirEnv;
  process.env.ORCA_MPD_REAL_HOME = home;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const host = mockHost({
    settings: options.settings,
    results: {
      'workspace.readContext': { workspaceId: 'ws-upgrade', branch: 'main', displayName: 'upgrade-repo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws-upgrade', kind: 'worktree', name: 'upgrade-repo', projectId: 'proj-1', path: ws, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
      'terminal.list': { terminals: [], truncated: false },
      'statusBar.update': { ok: true },
      ...options.results,
    },
  });
  await options.beforeActivate?.({ root, home, ws });
  const worker = await mountWorker(workerMod, { host });
  app = { worker, host, root, home, ws };
  return app;
}

async function withApp<T>(options: MountOptions, run: (mounted: UpgradeApp) => Promise<T>): Promise<T> {
  const mounted = await mountUpgradeApp(options);
  try {
    return await run(mounted);
  } finally {
    app = null;
    await mounted.worker.deactivate();
    await fs.rm(mounted.root, { recursive: true, force: true });
  }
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

describe('upgrade: one data-directory rule for the worker and the MCP process', () => {
  test('a dataDir setting alone moves the worker and the MCP process to the same directory', async () => {
    await withApp({ settings: { dataDir: '~/deck-data' } }, async ({ worker, home, ws }) => {
      const custom = path.join(home, 'deck-data');
      const delivered = await bootstrap(worker);
      assert.equal(delivered.dataDir, custom);
      assert.equal(delivered.ipcReady, true);
      // The pointer under the real home is what lets the MCP launch line see the setting.
      assert.deepEqual(await readJson(path.join(home, POINTER_FILE)), { dataDir: custom });
      // The worker synced its bundle and the workspace pointer into the setting's directory.
      assert.equal(await exists(path.join(custom, MCP_FILE)), true);
      assert.equal(await exists(path.join(custom, HOST_WORKSPACE_FILE)), true);
      assert.equal(await exists(path.join(home, '.orca', 'mattpocock-deck', HOST_WORKSPACE_FILE)), false, 'the default directory must not also be used');
      await assertMcpReachesWorker(hostMcpEnv(home), ws);
    });
  });

  test('a "~" setting is the real home itself on both sides', async () => {
    await withApp({ settings: { dataDir: '~' } }, async ({ worker, home, ws }) => {
      assert.equal((await bootstrap(worker)).dataDir, home);
      assert.deepEqual(await readJson(path.join(home, POINTER_FILE)), { dataDir: home });
      await assertMcpReachesWorker(hostMcpEnv(home), ws);
    });
  });

  test('ORCA_MPD_DATA_DIR alone moves both and never touches the pointer', async () => {
    const byEnv = path.join(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-upgrade-env-'))), 'deck-data');
    try {
      await withApp({ settings: { dataDir: '/nowhere/from/the/setting' }, dataDirEnv: byEnv }, async ({ worker, home, ws, host }) => {
        assert.equal((await bootstrap(worker)).dataDir, byEnv);
        // A pointer left behind by an earlier activation is not the environment level's business.
        await assertMcpReachesWorker(hostMcpEnv(home, byEnv), ws);
        assert.equal(await exists(path.join(home, POINTER_FILE)), false, 'the environment level must not write a pointer');
        assert.deepEqual(settingsWrites(host), []);
        assert.equal(host.data().settings.dataDir, '/nowhere/from/the/setting');
      });
    } finally {
      await fs.rm(path.dirname(byEnv), { recursive: true, force: true });
    }
  });

  test('with neither set, both fall back to <home>/.orca/mattpocock-deck and a stale pointer is removed', async () => {
    await withApp({
      beforeActivate: async ({ home, root }) => {
        // A pointer left by an earlier activation that had a setting, and nothing now.
        const stale = path.join(root, 'stale-data');
        await fs.mkdir(stale);
        await fs.mkdir(path.join(home, '.orca', 'mattpocock-deck'), { recursive: true });
        await fs.writeFile(path.join(home, POINTER_FILE), JSON.stringify({ dataDir: stale }) + '\n', 'utf8');
      },
    }, async ({ worker, home, ws }) => {
      const defaultDir = path.join(home, '.orca', 'mattpocock-deck');
      assert.equal((await bootstrap(worker)).dataDir, defaultDir);
      assert.equal(await exists(path.join(home, POINTER_FILE)), false, 'back on the default directory, the pointer must go');
      assert.equal(await exists(path.join(defaultDir, MCP_FILE)), true);
      await assertMcpReachesWorker(hostMcpEnv(home), ws);
    });
  });
});

describe('upgrade: delivery settings migrate on read', () => {
  test("the v0.1 'launch' mode is read as new-terminal and written back once", async () => {
    await withApp({ settings: { defaultDeliveryMode: 'launch' } }, async ({ worker, host }) => {
      const delivered = (await bootstrap(worker)).delivery;
      assert.equal(delivered.deliveryMode, 'new-terminal');
      assert.equal(delivered.defaultMode, 'launch');
      assert.deepEqual(settingsWrites(host), [{ key: 'defaultDeliveryMode', value: 'new-terminal' }]);
      assert.equal(host.data().settings.defaultDeliveryMode, 'new-terminal');
      assert.equal(worker.refusals.length, 0);
    });
  });

  test("the v0.1 'type' mode is read as auto and written back once", async () => {
    await withApp({ settings: { defaultDeliveryMode: 'type' } }, async ({ worker, host }) => {
      const delivered = (await bootstrap(worker)).delivery;
      assert.equal(delivered.deliveryMode, 'auto');
      assert.equal(delivered.defaultMode, 'type');
      assert.deepEqual(settingsWrites(host), [{ key: 'defaultDeliveryMode', value: 'auto' }]);
      assert.equal(host.data().settings.defaultDeliveryMode, 'auto');
    });
  });

  test("v0.2 values pass through and are never written back; an unknown value reads as 'auto'", async () => {
    const expectations: Array<[string, string, string]> = [
      ['auto', 'auto', 'type'],
      ['new-terminal', 'new-terminal', 'launch'],
      ['ticket-worktree', 'ticket-worktree', 'launch'],
      ['teleport', 'auto', 'type'],
    ];
    for (const [stored, deliveryMode, defaultMode] of expectations) {
      await withApp({ settings: { defaultDeliveryMode: stored } }, async ({ worker, host }) => {
        const delivered = (await bootstrap(worker)).delivery;
        assert.equal(delivered.deliveryMode, deliveryMode, stored);
        assert.equal(delivered.defaultMode, defaultMode, stored);
        assert.deepEqual(settingsWrites(host), [], stored);
        assert.equal(host.data().settings.defaultDeliveryMode, stored, 'an unknown value is left as the user left it');
      });
    }
  });

  test('deliveryAutoEnter: unset takes the new default, an explicit value is kept, nothing is written', async () => {
    const cases: Array<[Record<string, JsonValue>, boolean]> = [
      [{}, true],
      [{ deliveryAutoEnter: false }, false],
      [{ deliveryAutoEnter: true }, true],
    ];
    for (const [settings, autoEnter] of cases) {
      await withApp({ settings }, async ({ worker, host }) => {
        assert.equal((await bootstrap(worker)).delivery.defaultAutoEnter, autoEnter, JSON.stringify(settings));
        assert.deepEqual(settingsWrites(host), []);
      });
    }
  });

  test('a refused write-back is logged and activation still delivers the migrated value', async () => {
    await withApp({
      settings: { defaultDeliveryMode: 'launch' },
      results: {
        'settings.set': (params: unknown) => {
          throw hostError('action_failed', `refused: ${JSON.stringify(params)}`);
        },
      },
    }, async ({ worker, host }) => {
      const delivered = (await bootstrap(worker)).delivery;
      assert.equal(delivered.deliveryMode, 'new-terminal');
      assert.equal(delivered.defaultMode, 'launch');
      assert.equal(host.callsOf('settings.set').length, 1, 'the write-back was attempted once');
      assert.equal(host.refusals.length, 0, 'a refused settings.set is a result, not a capability refusal');
      assert.equal(worker.refusals.length, 0);
    });
  });
});

describe('upgrade: the three legacy host preferences', () => {
  test('nothing in the sources or the built bundles reads or writes them', async () => {
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // Tests may name the keys to prove they are gone; generated and hidden dirs are not source.
          if (entry.name === '__tests__' || entry.name === 'fixtures' || entry.name.startsWith('.')) continue;
          await walk(full);
        } else if (/\.(ts|tsx|mts|mjs|js|json|html|css)$/.test(entry.name)) files.push(full);
      }
    };
    for (const dir of ['src', 'panel', 'bundle']) await walk(path.join(PLUGIN_ROOT, dir));
    // The build workspace the bundles are built from (absent in an installed copy, which carries only the bundles).
    const packageSrc = path.join(PLUGIN_ROOT, '..', '..', 'packages', 'mattpocock-deck', 'src');
    if (await exists(packageSrc)) await walk(packageSrc);
    assert.ok(files.length > 50, `the scan covered ${files.length} files`);
    for (const file of files) {
      const text = await fs.readFile(file, 'utf8');
      for (const key of LEGACY_PREF_KEYS) assert.equal(text.includes(key), false, `${key} is referenced by ${path.relative(PLUGIN_ROOT, file)}`);
    }
  });

  test('values already in ui-prefs.json are served untouched and raise no error', async () => {
    const seeded: Record<string, string> = {
      'matt-deck:locale': 'zh',
      'matt-deck:antigravity-send-mode': 'inline',
      'matt-deck:auto-inline-bar': '1',
      'matt-deck:pane-bar-pos': 'top',
    };
    await withApp({
      beforeActivate: async ({ home }) => {
        await fs.mkdir(path.dirname(path.join(home, PREFS_FILE)), { recursive: true });
        await fs.writeFile(path.join(home, PREFS_FILE), JSON.stringify(seeded) + '\n', 'utf8');
      },
    }, async ({ worker, home }) => {
      const prefs = (await call(worker, 'deck.prefs.get')) as ApiResult<PrefsGetData>;
      assert.equal(prefs.ok, true);
      assert.deepEqual(prefs.ok ? prefs.data.prefs : {}, seeded);
      assert.deepEqual(await readJson(path.join(home, PREFS_FILE)), seeded);
      assert.equal(worker.refusals.length, 0);
      // The store still works for the keys v0.2 does use, and leaves the legacy rows alone.
      const set = (await call(worker, 'deck.prefs.set', { key: 'matt-deck:locale', value: 'en' })) as ApiResult<PrefsGetData>;
      assert.equal(set.ok, true);
      assert.equal(set.ok ? set.data.prefs['matt-deck:locale'] : null, 'en');
      assert.equal(set.ok ? set.data.prefs['matt-deck:pane-bar-pos'] : null, 'top');
    });
  });
});
