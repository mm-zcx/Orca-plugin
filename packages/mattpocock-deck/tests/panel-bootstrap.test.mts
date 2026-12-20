// D7: how the panel boots and how it refuses — packages/mattpocock-deck/src/panel/main.tsx (mountOrcaPanel)
// bundled once with esbuild, and the RPC layer it stands on when `window.orca` is missing. Node has no DOM, so
// the panel is mounted on a recording root with the smallest `<html>` fake; nothing here renders a view.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

import {
  createDeckApiClient,
  type DeckApiClient,
} from '../src/panel/rpc/DeckApiClient.ts';
import {
  createOrcaRpcClient,
  DeckRpcError,
  HOST_BRIDGE_MISSING,
  type OrcaRpcClient,
} from '../src/panel/rpc/OrcaRpcClient.ts';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CWD = '/ws/demo';

interface Mounted {
  dispose(): void;
  readonly store: {
    getState(): {
      view: {
        activeTab: string;
        envSettingsSection: string | null;
        envSettingsAnchor: string | null;
        workRoute: unknown;
        workRouteFilter: string;
        workRouteFocusTicketKey: string | null;
        newDemandOpen: boolean;
        quickSkillOpen: boolean;
        quickSkillInitialQuery: string;
        quickSkillInitialDoc: string | null;
        prefs: { locale: string };
      };
    };
    getWorkspaceDraft(cwd: string): { selectedTicketKey: string | null };
  };
  readonly toastHub: {
    getCurrent(): {
      tone: string;
      message: string;
      actions: ReadonlyArray<{ id: string; testId?: string; onClick: () => void }>;
    } | null;
  };
  readonly rpc: OrcaRpcClient;
  readonly api: DeckApiClient;
  host: { initWorkspaces(): Promise<string[]> };
  readonly bootstrap: unknown;
}

interface Panel {
  applyNavigationTarget: (store: unknown, target: { view: string; filter?: string; ticketKey?: string }, opts?: { fallbackCwd?: string }) => void;
  mountOrcaPanel: (orca: unknown, root: unknown) => Promise<Mounted>;
  createPanelBootController: (
    orca: unknown,
    root: unknown,
    options?: { readonly timeoutMs?: number },
  ) => { readonly boot: () => Promise<Mounted | null>; readonly dispose: () => void };
  BootFailure: (props: { readonly message: string; readonly isZh?: boolean; readonly onRetry: () => void }) => unknown;
  RenderBoundary: {
    getDerivedStateFromError(error: unknown): { readonly errorMessage: string };
    prototype: { render(): unknown };
  };
}

let panelPromise: Promise<Panel> | null = null;

function loadPanel(t: TestContext): Promise<Panel> {
  panelPromise ??= (async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-boot-'));
    const outfile = path.join(tmpDir, 'panel-boot.mjs');
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'));
    const reactExternals = {
      name: 'react-externals',
      setup(pluginBuild: any): void {
        pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({ path: requireOfPackage.resolve(args.path), external: true }));
      },
    };
    await build({
      stdin: { contents: "export { applyNavigationTarget, mountOrcaPanel, createPanelBootController, BootFailure, RenderBoundary } from './main.tsx'", resolveDir: path.join(WORKSPACE_ROOT, 'src', 'panel'), loader: 'tsx' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
      plugins: [reactExternals],
    });
    return (await import(new URL(`file://${outfile}`).href)) as Panel;
  })();
  return panelPromise;
}

/** A root that records the one render and the unmount; no React reconciler runs. */
function recordingRoot(): { root: unknown; state: { renders: unknown[]; unmounts: number } } {
  const state = { renders: [] as unknown[], unmounts: 0 };
  return {
    state,
    root: {
      render: (element: unknown) => {
        state.renders.push(element);
      },
      unmount: () => {
        state.unmounts += 1;
      },
    },
  };
}

/** A bridge whose every route answers through `answer`; `deck.bootstrap` answers a one-workspace snapshot. */
function fakeOrca(answer: (name: string, input: unknown) => unknown = () => undefined): {
  orca: unknown;
  calls: Array<{ name: string; input: unknown; timeoutMs: number | undefined }>;
  disposals: number;
  emitPluginEvent(event: string, payload: unknown): void;
  /** Resolves once no request is in flight for a few consecutive ticks, so a later dispose aborts nothing. */
  settle(): Promise<void>;
} {
  const calls: Array<{ name: string; input: unknown; timeoutMs: number | undefined }> = [];
  const disposals = { count: 0 };
  const pluginListeners = new Map<string, Set<(payload: unknown) => void>>();
  let inFlight = 0;
  const on = (): { dispose(): void } => ({ dispose: () => { disposals.count += 1; } });
  const pluginOn = (event: string, handler: (payload: unknown) => void): { dispose(): void } => {
    let set = pluginListeners.get(event);
    if (!set) {
      set = new Set();
      pluginListeners.set(event, set);
    }
    set.add(handler);
    return {
      dispose: () => {
        disposals.count += 1;
        set?.delete(handler);
      },
    };
  };
  const emitPluginEvent = (event: string, payload: unknown): void => {
    for (const handler of Array.from(pluginListeners.get(event) ?? [])) handler(payload);
  };
  const orca = {
    locale: 'zh',
    on,
    shell: { openExternal: async () => true },
    plugin: {
      on: pluginOn,
      request: async (name: string, input: unknown, opts: { timeoutMs?: number } = {}) => {
        calls.push({ name, input, timeoutMs: opts.timeoutMs });
        inFlight += 1;
        try {
          if (name === 'deck.bootstrap') {
            return { workspaces: [{ path: CWD }], version: '0.2.0', ...((answer(name, input) as object) ?? {}) };
          }
          return answer(name, input);
        } finally {
          inFlight -= 1;
        }
      },
    },
  };
  const settle = async (): Promise<void> => {
    for (let quiet = 0, ticks = 0; quiet < 5 && ticks < 500; ticks += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      quiet = inFlight === 0 ? quiet + 1 : 0;
    }
  };
  return { orca, calls, emitPluginEvent, settle, get disposals() { return disposals.count; } };
}

test('a frame without window.orca.plugin.request is refused before any request, with a readable reason', async (t) => {
  const p = await loadPanel(t);
  const root = recordingRoot();
  for (const frame of [undefined, null, {}, { locale: 'zh' }, { plugin: {} }, { plugin: { request: 'not a function' } }]) {
    await assert.rejects(p.mountOrcaPanel(frame as never, root.root as never), (err: Error) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, HOST_BRIDGE_MISSING);
      return true;
    }, `frame ${JSON.stringify(frame)} must be refused`);
  }
  assert.deepEqual(root.state.renders, [], 'nothing is rendered without a bridge');
});

test('the RPC layer answers the same refusal on every call instead of throwing a TypeError', async (t) => {
  for (const bridge of [undefined, null, {}, { request: null }, { request: 'nope' }]) {
    const rpc = createOrcaRpcClient(bridge as never);
    t.after(() => rpc.dispose());
    const result = await rpc.request('deck.prefs.get', undefined);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'runtime_unavailable');
    assert.equal(result.error.message, HOST_BRIDGE_MISSING);
    assert.equal(result.error.retryable, false, 'a missing bridge is not worth retrying');
    assert.deepEqual(result.error.detail, { networkError: true, bridgeMissing: true }, 'the refusal is marked so a caller can tell it from a worker that is down');
    await assert.rejects(rpc.invoke('deck.snapshot.read', { cwd: CWD }), (err: Error) => {
      assert.ok(err instanceof DeckRpcError);
      assert.equal(err.code, 'runtime_unavailable');
      assert.equal(err.message, HOST_BRIDGE_MISSING);
      return true;
    });
  }
});

test('a failing deck.bootstrap rejects the mount with its raw reason (the boot card shows it) and renders nothing', async (t) => {
  const p = await loadPanel(t);
  const root = recordingRoot();
  const failing = fakeOrca(() => {
    throw new Error('worker still starting');
  });
  failing.orca = { ...(failing.orca as object), plugin: { ...((failing.orca as { plugin: object }).plugin), request: async () => { throw new Error('worker still starting'); } } };
  await assert.rejects(p.mountOrcaPanel(failing.orca, root.root as never), /worker still starting/);
  assert.deepEqual(root.state.renders, []);
});

test('mountOrcaPanel bootstraps once, mirrors the host theme and hands the shell the Orca host directly', async (t) => {
  const p = await loadPanel(t);
  const previous = (globalThis as { document?: unknown }).document;
  const documentElement = { classList: { contains: (name: string) => name === 'dark' }, dataset: {} as Record<string, string> };
  (globalThis as { document?: unknown }).document = { documentElement };
  t.after(() => {
    if (previous === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = previous;
  });

  const fake = fakeOrca((name) => {
    // Everything after the bootstrap answers an error envelope; the shell only needs the store.
    if (name === 'deck.prefs.get') return { ok: false, error: { code: 'internal', message: 'no prefs in this test' } };
    if (name === 'deck.workspace.list') return { ok: true, data: { workspaces: [] } };
    return { ok: false, error: { code: 'internal', message: `unhandled ${name}` } };
  });
  const root = recordingRoot();
  const app = await p.mountOrcaPanel(fake.orca, root.root as never);
  t.after(() => app.dispose());

  assert.deepEqual(fake.calls[0], { name: 'deck.bootstrap', input: { locale: 'zh' }, timeoutMs: 15_000 }, 'deck.bootstrap is the first and only boot request');
  assert.equal(documentElement.dataset.theme, 'dark', 'data-theme mirrors the class the host painted before the script ran');
  assert.equal(root.state.renders.length, 1, 'the shell is rendered once');
  assert.deepEqual(await app.host.initWorkspaces(), [`file://${CWD}`], 'the host bridge is the Orca one, seeded from the bootstrap snapshot');
  const later = fake.calls.slice(1).map((call) => call.name);
  assert.ok(later.includes('deck.prefs.get'), 'the sync controller starts after the render');
  await fake.settle();

  app.dispose();
  assert.equal(root.state.unmounts, 1, 'dispose unmounts the root');
  const refused = await app.api.call('deck.prefs.get', undefined);
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'conflict', 'a disposed panel refuses further calls through the API client');
});

test('mountOrcaPanel consumes cold-start pendingNavigationIntent, handles visible vs hidden deck.navigate ack, and applies deck.workroute.changed', async (t) => {
  const p = await loadPanel(t);
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const docState = { hidden: false, documentElement: { classList: { contains: () => false }, dataset: {} as Record<string, string> } };
  const winState = { innerWidth: 380 };
  (globalThis as { document?: unknown }).document = docState;
  (globalThis as { window?: unknown }).window = winState;
  t.after(() => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  });

  const fake = fakeOrca((name, input) => {
    if (name === 'deck.bootstrap') {
      return {
        focusedCwd: CWD,
        pendingNavigationIntent: { id: 'boot-intent-1', view: 'workroute', expiresAt: Date.now() + 15_000 },
      };
    }
    if (name === 'deck.intent.ack') return { acked: true, id: (input as { id: string }).id };
    if (name === 'deck.prefs.get') return { ok: false, error: { code: 'internal', message: 'none' } };
    if (name === 'deck.workspace.list') return { ok: true, data: { workspaces: [] } };
    return { ok: false, error: { code: 'internal', message: `unhandled ${name}` } };
  });
  const root = recordingRoot();
  const app = await p.mountOrcaPanel(fake.orca, root.root as never);
  t.after(() => app.dispose());

  // 1. Cold-start pendingNavigationIntent immediately selects the target tab
  assert.equal(app.store.getState().view.activeTab, 'workroute');
  assert.equal(app.store.getState().view.envSettingsSection, null);

  // 2. Visible panel receives deck.navigate(checks) -> opens EnvSettingsView('env') while preserving underlying activeTab AND acks via deck.intent.ack
  fake.emitPluginEvent('deck.navigate', { id: 'nav-visible-1', view: 'checks', expiresAt: Date.now() + 15_000 });
  await fake.settle();
  assert.equal(app.store.getState().view.envSettingsSection, 'env');
  assert.equal(app.store.getState().view.activeTab, 'workroute', 'underlying workbench tab is preserved under EnvSettingsView');
  assert.ok(
    fake.calls.some((c) => c.name === 'deck.intent.ack' && (c.input as { id?: string })?.id === 'nav-visible-1'),
    'visible panel must acknowledge deck.navigate with deck.intent.ack',
  );

  // 3. Hidden panel (document.hidden = true) receives deck.navigate -> does NOT switch tab and does NOT ack
  docState.hidden = true;
  fake.emitPluginEvent('deck.navigate', { id: 'nav-hidden-1', view: 'board', expiresAt: Date.now() + 15_000 });
  await fake.settle();
  assert.equal(app.store.getState().view.envSettingsSection, 'env', 'hidden panel must not change navigation state');
  assert.equal(
    fake.calls.some((c) => c.name === 'deck.intent.ack' && (c.input as { id?: string })?.id === 'nav-hidden-1'),
    false,
    'hidden panel must NOT ack deck.navigate',
  );

  // 4. Zero-width panel (window.innerWidth = 0) also does NOT ack
  docState.hidden = false;
  winState.innerWidth = 0;
  fake.emitPluginEvent('deck.navigate', { id: 'nav-zerowidth-1', view: 'board', expiresAt: Date.now() + 15_000 });
  await fake.settle();
  assert.equal(
    fake.calls.some((c) => c.name === 'deck.intent.ack' && (c.input as { id?: string })?.id === 'nav-zerowidth-1'),
    false,
    'zero-width panel must NOT ack deck.navigate',
  );

  // 5. All 8 NavigationIntentView & deck.notice switchTab compatible routing (FS-04)
  winState.innerWidth = 380;
  p.applyNavigationTarget(app.store, { view: 'board', ticketKey: '86' }, { fallbackCwd: CWD });
  assert.equal(app.store.getState().view.activeTab, 'board');
  assert.equal(app.store.getState().view.envSettingsSection, null);
  assert.equal(app.store.getState().view.quickSkillOpen, false);
  assert.equal(app.store.getWorkspaceDraft(CWD).selectedTicketKey, '86');

  p.applyNavigationTarget(app.store, { view: 'map-v2', ticketKey: '63' }, { fallbackCwd: CWD });
  assert.equal(app.store.getState().view.activeTab, 'map-v2');
  assert.equal(app.store.getState().view.envSettingsSection, null);
  assert.equal(app.store.getWorkspaceDraft(CWD).selectedTicketKey, '63');

  p.applyNavigationTarget(app.store, { view: 'workroute', filter: 'attention', ticketKey: '86' });
  assert.equal(app.store.getState().view.activeTab, 'workroute');
  assert.equal(app.store.getState().view.workRouteFilter, 'attention');
  assert.equal(app.store.getState().view.workRouteFocusTicketKey, '86');

  p.applyNavigationTarget(app.store, { view: 'workroute', filter: 'orchestration' });
  assert.equal(app.store.getState().view.workRouteFilter, 'orchestration');

  p.applyNavigationTarget(app.store, { view: 'settings', filter: 'templates' });
  assert.equal(app.store.getState().view.envSettingsSection, 'settings');
  assert.equal(app.store.getState().view.envSettingsAnchor, 'templates');

  p.applyNavigationTarget(app.store, { view: 'skills', filter: 'doc:wayfinder' });
  assert.equal(app.store.getState().view.envSettingsSection, null);
  assert.equal(app.store.getState().view.quickSkillOpen, true);
  assert.equal(app.store.getState().view.quickSkillInitialDoc, 'wayfinder');

  p.applyNavigationTarget(app.store, { view: 'skills', filter: 'sync' });
  assert.equal(app.store.getState().view.envSettingsSection, 'skills');
  assert.equal(app.store.getState().view.quickSkillOpen, false);

  p.applyNavigationTarget(app.store, { view: 'skill-quick-pick', filter: 'tdd' });
  assert.equal(app.store.getState().view.envSettingsSection, null);
  assert.equal(app.store.getState().view.quickSkillOpen, true);
  assert.equal(app.store.getState().view.quickSkillInitialQuery, 'tdd');

  p.applyNavigationTarget(app.store, { view: 'new-demand' }, { fallbackCwd: CWD });
  assert.equal(app.store.getState().view.activeTab, 'board');
  assert.equal(app.store.getState().view.envSettingsSection, null);
  assert.equal(app.store.getState().view.newDemandOpen, true);
  assert.equal(app.store.getWorkspaceDraft(CWD).selectedTicketKey, null);

  // 6. deck.notice with switchTab enters single ToastHub and clicking View routes via applyNavigationTarget
  fake.emitPluginEvent('deck.notice', { level: 'info', message: '检查完成', action: { kind: 'switchTab', tab: 'checks' } });
  const noticeToast = app.toastHub.getCurrent();
  assert.equal(noticeToast?.tone, 'info');
  assert.equal(noticeToast?.message, '检查完成');
  noticeToast?.actions[0]?.onClick();
  assert.equal(app.store.getState().view.envSettingsSection, 'env');

  // 7. deck.workroute.changed updates store.view.workRoute immediately
  const liveSnap = {
    at: Date.now(),
    workspaceId: 'ws-1',
    workspaceName: 'demo',
    rootKey: 'root-1',
    liveStatusAvailable: true,
    tickets: [],
    counts: { blocked: 0, waiting: 1, working: 0, done: 0, stale: 0, activeSessions: 1, idleTerminals: 1 },
    idleTerminals: [],
  };
  fake.emitPluginEvent('deck.workroute.changed', liveSnap);
  assert.deepEqual(app.store.getState().view.workRoute, liveSnap);
});

test('FS-08: mountOrcaPanel defaults UI locale to host orca.locale when matt-deck:locale is unset', async (t) => {
  const p = await loadPanel(t);
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    documentElement: { classList: { contains: () => false }, dataset: {} as Record<string, string> },
  };
  t.after(() => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });
  const fake = fakeOrca((name) => {
    if (name === 'deck.prefs.get') return { ok: true, data: { prefs: {} } };
    if (name === 'deck.workspace.list') return { ok: true, data: { workspaces: [] } };
    return { ok: false, error: { code: 'internal', message: `unhandled ${name}` } };
  });
  (fake.orca as { locale: string }).locale = 'en-US';
  const root = recordingRoot();
  const app = await p.mountOrcaPanel(fake.orca, root.root as never);
  t.after(() => app.dispose());
  await fake.settle();
  assert.equal(app.store.getState().view.prefs.locale, 'en');
});

test('#22 boot failure UX: missing window.orca renders readable boot-error-card DOM with role=alert and Retry button', async (t) => {
  const p = await loadPanel(t);
  const root = recordingRoot();
  const controller = p.createPanelBootController(undefined, root.root as never);
  t.after(() => controller.dispose());

  const app = await controller.boot();
  assert.equal(app, null);
  assert.ok(root.state.renders.length >= 2, 'renders loading state then boot error card');
  const html = renderToStaticMarkup(root.state.renders.at(-1) as never);
  assert.ok(html.includes('role="alert"'), 'boot error card must expose role=alert');
  assert.ok(html.includes('data-testid="boot-error-card"'), 'boot error card must expose data-testid=boot-error-card');
  assert.ok(html.includes('Orca MattPocock Deck'), 'boot error card must carry Orca MattPocock Deck branding');
  assert.ok(!html.includes('MattSkillsDeck'), 'legacy MattSkillsDeck branding must not appear');
  assert.ok(html.includes('window.orca'), 'boot error card must explain missing window.orca bridge');
  assert.ok(html.includes('data-testid="orca-boot-retry"') && html.includes('重试'), 'boot error card must include Retry button');
});

test('#22 boot failure UX: failing deck.bootstrap renders readable boot-error-card DOM (zh & en) and RenderBoundary renders render-error-card', async (t) => {
  const p = await loadPanel(t);
  for (const locale of ['zh', 'en'] as const) {
    const root = recordingRoot();
    const fake = fakeOrca();
    const failingOrca = {
      ...(fake.orca as object),
      locale,
      plugin: {
        ...((fake.orca as { plugin: object }).plugin),
        request: async () => {
          throw new Error('simulated worker bootstrap crash');
        },
      },
    };
    const controller = p.createPanelBootController(failingOrca, root.root as never);
    t.after(() => controller.dispose());

    const app = await controller.boot();
    assert.equal(app, null);
    const html = renderToStaticMarkup(root.state.renders.at(-1) as never);
    assert.ok(html.includes('role="alert"'), `${locale}: role=alert required`);
    assert.ok(html.includes('data-testid="boot-error-card"'), `${locale}: boot-error-card testid required`);
    assert.ok(html.includes('Orca MattPocock Deck'), `${locale}: Orca MattPocock Deck branding required`);
    assert.ok(!html.includes('MattSkillsDeck'), `${locale}: no MattSkillsDeck leftover`);
    assert.ok(html.includes('simulated worker bootstrap crash'), `${locale}: raw error reason must be readable`);
    assert.ok(
      html.includes('data-testid="orca-boot-retry"') && html.includes(locale === 'zh' ? '重试' : 'Retry'),
      `${locale}: Retry button required`,
    );
  }

  // RenderBoundary crash card
  const derived = p.RenderBoundary.getDerivedStateFromError(new Error('unexpected null deref'));
  assert.deepEqual(derived, { errorMessage: 'unexpected null deref' });
  const renderHtml = renderToStaticMarkup(
    p.RenderBoundary.prototype.render.call({
      props: { children: null, store: { getState: () => ({ view: { prefs: { locale: 'zh' } } }) } },
      state: derived,
    }) as never,
  );
  assert.ok(renderHtml.includes('role="alert"'));
  assert.ok(renderHtml.includes('data-testid="render-error-card"'));
  assert.ok(renderHtml.includes('Orca MattPocock Deck'));
  assert.ok(!renderHtml.includes('MattSkillsDeck'));
  assert.ok(renderHtml.includes('unexpected null deref'));
  assert.ok(renderHtml.includes('data-testid="render-error-retry"'));
});
