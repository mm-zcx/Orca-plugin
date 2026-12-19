// D7: empty, loading, error and partly degraded states of the Orca panel in `zh` and `en`, rendered with
// react-dom/server on fixed fixtures. Node cannot load .tsx by itself, so the panel's real entry pieces
// (AppShell, the five tabs, the delivery and skill-install views) are bundled once with esbuild into a
// temporary directory and imported from there. No effect runs under renderToStaticMarkup, so every render is
// a pure function of the store fixture and nothing can reach a bridge: the rpc and orca stubs below throw.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Every module the SSR bundle pulls in now lives under src/panel; the entry is resolved from there.
const WEB_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel');
const CWD = '/ws/demo';

type Locale = 'zh' | 'en';
const LOCALES: readonly Locale[] = ['zh', 'en'];

const ENTRY = `
export { AppShell } from './shell/AppShell.tsx'
export { tr } from './shell/i18n.ts'
export { PREF_KEY_LOCALE } from './state/shared-prefs.ts'
export { applyNavigationTarget, createClientStore } from './state/store.ts'
export { createDeckApiClient } from './rpc/DeckApiClient.ts'
export { createOrcaRpcClient } from './rpc/OrcaRpcClient.ts'
export { TabErrorBoundary } from './shell/shell-parts.tsx'
export { TicketCardWall } from './features/map-v2/TicketCardWall.tsx'
export { MapProfileHeader } from './features/map-v2/MapProfileHeader.tsx'
export { mapDetailPageModelOf, mapProfileOf } from './features/map-v2/model/index.ts'
export { SkillsList } from './features/skills/SkillsList.tsx'
export { SkillDetailReader } from './features/skills/SkillDetailReader.tsx'
export { mergeSkillCatalog, SKILL_STACK_MAX } from './features/skills/skills-model.ts'
export { CheckChainSection } from './features/checks/CheckChainSection.tsx'
export { BackendSelectorSection } from './features/checks/BackendSelectorSection.tsx'
export { normalizeCheckItems } from './features/checks/checks-model.ts'
export { LogsSection } from './features/settings/LogsSection.tsx'
export { LocalSettingsCard } from './features/settings/LocalSettingsCard.tsx'
export { WorkRouteView } from './features/workroute/WorkRouteView.tsx'
export { DeliveryModal } from './shell/delivery-modal.tsx'
export { mergeReports, readSkillItems, SkillInstallBar } from './features/skills/skill-install.tsx'
export { createOrcaPanelHost } from './bridge/OrcaPanelHost.ts'
export { renderToStaticMarkup } from 'react-dom/server'
export { createElement } from 'react'
`;

interface Panel {
  readonly AppShell: (props: any) => unknown;
  readonly tr: (locale: Locale, key: string, vars?: Record<string, string | number>) => string;
  readonly PREF_KEY_LOCALE: string;
  readonly applyNavigationTarget: (store: any, target: { view: string; filter?: string; ticketKey?: string }) => void;
  readonly createClientStore: (options?: any) => any;
  readonly createDeckApiClient: (options: any) => any;
  readonly createOrcaRpcClient: (bridge: any) => any;
  readonly TabErrorBoundary: (props: any) => unknown;
  readonly TicketCardWall: (props: any) => unknown;
  readonly mapProfileOf: (map: any, feed: any, counts: any, effortId?: string | null) => any;
  readonly MapProfileHeader: (props: any) => unknown;
  readonly mapDetailPageModelOf: (input: any) => any;
  readonly SkillsList: (props: any) => unknown;
  readonly SkillDetailReader: (props: any) => unknown;
  readonly mergeSkillCatalog: (apiSkills: unknown) => any[];
  readonly SKILL_STACK_MAX: number;
  readonly CheckChainSection: (props: any) => unknown;
  readonly BackendSelectorSection: (props: any) => unknown;
  readonly normalizeCheckItems: (items: any[], tr: any) => any[];
  readonly LogsSection: (props: any) => unknown;
  readonly LocalSettingsCard: (props: any) => unknown;
  readonly WorkRouteView: (props: any) => unknown;
  readonly DeliveryModal: (props: any) => unknown;
  readonly SkillInstallBar: (props: any) => unknown;
  readonly createOrcaPanelHost: (orca: any, options: any) => any;
  readonly renderToStaticMarkup: (element: any) => string;
  readonly createElement: (component: any, props?: any) => any;
}

async function loadPanel(t: TestContext): Promise<Panel> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-ssr-'));
  const outfile = path.join(tmpDir, 'panel-ssr.mjs');
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'));
  // React stays external so react-dom/server shares the one React instance; the bundle lives outside the
  // package, so bare specifiers are rewritten to absolute paths.
  const reactExternals = {
    name: 'react-externals',
    setup(pluginBuild: any): void {
      pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({ path: requireOfPackage.resolve(args.path), external: true }));
    },
  };
  await build({
    stdin: { contents: ENTRY, resolveDir: WEB_ROOT, loader: 'tsx' },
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
}

// ---- fixtures -----------------------------------------------------------------------------------

const SNAPSHOT = {
  issues: [
    { key: '02', title: 'Standalone ticket', state: 'OPEN', labels: ['ready-for-agent'] },
    { key: '03', title: 'Finished ticket', state: 'CLOSED' },
  ],
  maps: [
    { key: 'm1', title: 'Login map', type: 'map', destination: '', tickets: [{ key: '01', title: 'Fix login', state: 'OPEN', labels: ['bug'] }] },
    { key: 's1', title: 'Spec', type: 'spec', tickets: [] },
  ],
};

const CHECKS = {
  backendId: 'markdown',
  items: [
    { id: 'md:workspace', status: 'done' },
    { id: 'md:scratchWritable', status: 'fail', detail: 'EACCES' },
  ],
  passed: 1,
  total: 2,
};

interface Fixture {
  readonly render: (extra?: Record<string, unknown>) => string;
  readonly store: any;
  readonly props: (tab: string) => Record<string, any>;
  readonly orca: any;
  readonly bridgeCalls: string[];
}

/** A workspace store plus the host objects the shell reads. Nothing here can reach a network or a bridge. */
function fixture(p: Panel, locale: Locale, options: { workspace?: boolean; tab?: string; prepare?: (store: any, cwd: string) => void } = {}): Fixture {
  const { workspace = true, tab = 'board' } = options;
  const store = p.createClientStore();
  const bridgeCalls: string[] = [];
  store.applyPrefsEntries({ [p.PREF_KEY_LOCALE]: locale });
  if (workspace) {
    store.setActiveWorkspace(CWD, 'follow', 1);
    p.applyNavigationTarget(store, { view: tab });
    options.prepare?.(store, CWD);
  }
  const orca = {
    locale,
    plugin: {
      request: async (name: string) => {
        bridgeCalls.push(name);
        throw new Error('the bridge must not be called while rendering');
      },
      on: () => ({ dispose: () => {} }),
    },
    on: () => ({ dispose: () => {} }),
    shell: { openExternal: async () => true },
  };
  const rpc = p.createOrcaRpcClient({
    request: async () => {
      throw new Error('nothing may be requested while rendering');
    },
  });
  const api = p.createDeckApiClient({ rpc });
  const host = p.createOrcaPanelHost(orca, { rpc, bootstrap: { workspaces: [{ path: CWD }] } });
  const sync = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : async () => {}) });
  const props = (activeTab: string): Record<string, any> => ({
    store,
    api,
    rpc,
    host,
    sync,
    locale,
    tr: (key: string, vars?: Record<string, string | number>) => p.tr(locale, key, vars),
    renderPrompt: () => '',
    activeCwd: workspace ? CWD : '',
    flashToast: () => {},
    deliverPrompt: async () => ({ ok: false, via: 'empty' }),
    navigateTab: () => {},
  });
  return {
    store,
    orca,
    bridgeCalls,
    props,
    render: (extra = {}) => p.renderToStaticMarkup(p.createElement(p.AppShell, { ...props(tab), ...extra })),
  };
}

const plainText = (html: string): string => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const testIds = (html: string): string[] => [...html.matchAll(/data-testid="([^"]+)"/g)].map((match) => match[1]);
const hasId = (html: string, id: string): boolean => html.includes(`data-testid="${id}"`);
const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();
const expectCopy = (html: string, ...pieces: string[]): void => {
  const text = plainText(html);
  for (const piece of pieces) assert.ok(text.includes(piece), `missing copy ${JSON.stringify(piece)} in: ${text.slice(0, 300)}`);
};
const expectNoCopy = (html: string, ...pieces: string[]): void => {
  const text = plainText(html);
  for (const piece of pieces) assert.ok(!text.includes(piece), `unexpected copy ${JSON.stringify(piece)}`);
};

/** Runs one check per locale and hands it the copy for that locale, as the real word table gives it. */
function forLocale(p: Panel, title: string, check: (locale: Locale, copy: (key: string, vars?: Record<string, string | number>) => string, zh: boolean) => void): void {
  for (const locale of LOCALES) {
    test(`${title} [${locale}]`, () => check(locale, (key, vars) => p.tr(locale, key, vars), locale === 'zh'));
  }
}

test('panel states render in zh and en', async (t) => {
  const p = await loadPanel(t);

  forLocale(p, 'the shell chrome', (locale, copy, zh) => {
    const html = fixture(p, locale).render();
    const main = html.slice(html.indexOf('<main'));
    for (const id of ['workspace-switcher-trigger', 'workspace-preset-trigger', 'quick-skill-trigger-btn', 'env-settings-trigger-btn', 'board-filters', 'board-search-input']) {
      assert.ok(hasId(html, id), `missing ${id}`);
    }
    assert.ok(!hasId(html, 'sidebar-status-capsule'), 'the bottom status capsule is gone (UI-fit 2-18)');
    assert.ok(!hasId(html, 'pick-dir-btn'), 'no directory-picker button under Orca');
    assert.ok(!hasId(html, 'prefs-popover') && !hasId(html, 'topbar-more-trigger') && !hasId(html, 'follow-toggle'), 'legacy topbar controls are removed (FS-02)');
    assert.deepEqual([...html.matchAll(/data-tab-id="([^"]+)"/g)].map((m) => m[1]), ['board', 'map-v2', 'workroute']);
    assert.equal((html.match(/role="tab"/g) ?? []).length, 3);
    assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1);
    assert.ok(/aria-selected="true"[^>]*data-tab-id="board"|data-tab-id="board"[^>]*aria-selected="true"/.test(html));
    expectCopy(html, ...(zh ? ['看板', '地图', '运行态'] : ['Board', 'Map', 'WorkRoute']));
    assert.ok(html.includes('class="ms-tabbar" role="tablist"'));
    assert.ok(html.includes('class="ms-main"'), 'the page has exactly one .ms-main');
    assert.equal((html.match(/class="ms-main"/g) ?? []).length, 1);
    assert.ok(main.includes('class="orca-tab-host"') && !/<div class="orca-tab-host" hidden/.test(main), 'the tab wrapper is visible and not hidden');
    assert.ok(html.includes('demo'), 'workspace name is displayed in topbar trigger');
    assert.deepEqual(fixture(p, locale).bridgeCalls, []);
  });

  forLocale(p, 'no workspace selected: empty state', (locale, copy, zh) => {
    const html = fixture(p, locale, { workspace: false }).render();
    assert.ok(hasId(html, 'empty-workspace'));
    assert.ok(!hasId(html, 'board-empty') && !hasId(html, 'board-loading') && !hasId(html, 'sidebar-status-capsule'));
    expectCopy(html, ...(zh ? ['Orca MattPocock Deck 已就绪', '请选择或打开一个工作区目录以加载任务板与环境检查。'] : ['Orca MattPocock Deck Ready', 'Select or open a workspace folder to load the board and environment checks.']));
  });

  forLocale(p, 'list tab: loading before the first snapshot', (locale, copy) => {
    const html = fixture(p, locale, { prepare: (store, cwd) => store.setWorkspaceSyncState(cwd, 'loading') }).render();
    assert.ok(hasId(html, 'board-loading'));
    assert.ok(!hasId(html, 'board-empty') && !hasId(html, 'board-ticket-list'));
    // 3-20k: three skeleton cards, the "loading" words only as the container's accessible name.
    assert.equal((html.match(/class="ms-skeleton ms-board-card"/g) ?? []).length, 3, 'three skeleton cards');
    assert.ok(html.includes(`aria-label="${copy('list.loading')}"`) && /data-testid="board-loading"[^>]*role="status"/.test(html));
    const escaped = copy('list.loading').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.ok(!new RegExp('>\\s*' + escaped + '\\s*<').test(html), 'no loading text card');
    expectCopy(html, copy('nav.takeable'), copy('nav.bug'), copy('nav.triage'));
    assert.ok(/data-sync-state="loading"/.test(html));
  });

  forLocale(p, 'list tab: a workspace that has not reported anything yet', (locale, copy, zh) => {
    const html = fixture(p, locale).render();
    assert.ok(hasId(html, 'board-empty'));
    assert.ok(!hasId(html, 'board-loading') && !hasId(html, 'board-ticket-list'));
    // FS-14: empty workspace offers Start New Demand + Manual ticket; primary action stays outline.
    expectCopy(html, ...(zh ? ['工作区还没有工单', '工作区暂未创建工单，可立即新建普通票、缺陷、规格或探索地图。', '发起新需求', '手动建票'] : ['No tickets in this workspace yet', 'Create an issue, bug, spec, or map to get started.', 'Start New Demand', 'Manual ticket']));
    expectNoCopy(html, copy('list.none'));
    expectNoCopy(html, copy('list.filterClear'));
    assert.ok(/data-testid="board-empty"[\s\S]*?class="ms-btn is-outline"/.test(html), 'the empty-state action is an outline button; the solid primary stays in the toolbar');
  });

  forLocale(p, 'list tab: refreshing over an older snapshot keeps the old tickets visible', (locale, copy) => {
    const html = fixture(p, locale, { prepare: (store, cwd) => {
      store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT });
      store.setWorkspaceSyncState(cwd, 'loading');
    } }).render();
    assert.ok(hasId(html, 'board-ticket-list'));
    assert.ok(!hasId(html, 'board-loading'));
    assert.ok(/data-sync-state="loading"/.test(html));
    assert.ok(html.includes(copy('list.refreshing')), 'sync state tooltip reflects refreshing status');
  });

  // Upstream words an empty snapshot as "nothing matches the filters" and offers to clear them.
  forLocale(p, 'list tab: an empty snapshot and filters that match nothing', (locale, copy, zh) => {
    const html = fixture(p, locale, { prepare: (store, cwd) => {
      store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: { issues: [{ key: '02', title: 'Open only', state: 'OPEN' }], maps: [] } });
      store.updateWorkspaceDraft(cwd, { filterState: 'closed' });
    } }).render();
    assert.ok(hasId(html, 'board-empty'));
    expectCopy(html, ...(zh ? ['没有匹配的工单', '当前筛选条件下没有匹配的工单或地图。'] : ['No matching tickets', 'No tickets or maps match the current filters.']), copy('list.filterClear'));
    expectNoCopy(html, copy('list.none'));
  });

  forLocale(p, 'list tab: tickets, no bottom status capsule', (locale, copy, zh) => {
    const html = fixture(p, locale, { prepare: (store, cwd) => store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT }) }).render();
    assert.ok(hasId(html, 'board-ticket-list'));
    // The list opens on "open", so the closed ticket is left out until the "all" filter is chosen.
    for (const key of ['m1', '01', 's1', '02']) assert.ok(hasId(html, `ticket-card-${key}`), `missing ticket-card-${key}`);
    assert.ok(!hasId(html, 'ticket-card-03'));
    assert.ok(hasId(html, 'ticket-open-02') && hasId(html, 'ticket-action-auto-02') && hasId(html, 'ticket-action-caret-02') && hasId(html, 'open-map-v2-btn'));
    assert.ok(html.includes('data-split-control="true"') && html.includes('aria-haspopup="menu"'), 'board cards render Split Control');
    assert.ok(hasId(html, 'label-filter-bug') && hasId(html, 'label-filter-ready-for-agent'), 'labels in the snapshot become filter chips');
    const everything = fixture(p, locale, { prepare: (store, cwd) => {
      store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT });
      store.updateWorkspaceDraft(cwd, { filterState: 'all' });
    } }).render();
    for (const key of ['m1', '01', 's1', '02', '03']) assert.ok(hasId(everything, `ticket-card-${key}`), `missing ticket-card-${key} with the all filter`);
    assert.ok(!hasId(html, 'sidebar-status-capsule'), 'UI-fit 2-18: the counts live in the host status bar, not in a panel capsule');
    assert.ok(!html.includes('class="ms-pane-bar'), 'no pane bar footer is rendered');
    expectCopy(html, 'Standalone ticket', 'Fix login', 'Login map');
    expectNoCopy(html, copy('list.loading'), copy('list.refreshing'));
  });

  forLocale(p, 'list tab: partly degraded, the snapshot is stale but still drawn', (locale, copy) => {
    const html = fixture(p, locale, { prepare: (store, cwd) => {
      store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT }, { degraded: true });
    } }).render();
    assert.ok(hasId(html, 'board-ticket-list'), 'a degraded refresh keeps the last good snapshot on screen');
    assert.ok(/data-sync-state="degraded"/.test(html));
    assert.ok(/ms-ws-sync-dot is-degraded/.test(html));
    assert.ok(html.includes('data-testid="env-settings-status-dot"') && html.includes('data-tone="danger"'), 'degraded snapshot lights gear red dot');
    assert.ok(html.includes(copy('list.fallbackMark')));
  });

  forLocale(p, 'list tab: connection lost and reconnecting', (locale, copy, zh) => {
    const reconnecting = fixture(p, locale, { prepare: (store) => store.setConnectionStatus('reconnecting') }).render();
    assert.ok(/data-connection-status="reconnecting"/.test(reconnecting));
    assert.ok(reconnecting.includes(zh ? '重连中…' : 'Reconnecting…'));
    const disconnected = fixture(p, locale, { prepare: (store) => store.setConnectionStatus('disconnected') }).render();
    assert.ok(/data-connection-status="disconnected"/.test(disconnected));
    assert.ok(disconnected.includes(zh ? '已断开' : 'Disconnected'));
    const synced = fixture(p, locale).render();
    assert.ok(/data-connection-status="connected"/.test(synced));
    assert.ok(synced.includes(zh ? '已同步' : 'Synced'));
  });

  forLocale(p, 'the tab error boundary turns a thrown error into a retryable alert card', (locale) => {
    const f = fixture(p, locale);
    const shell = f.render();
    for (const id of ['workspace-switcher-trigger', 'workspace-preset-trigger', 'quick-skill-trigger-btn', 'env-settings-trigger-btn']) assert.ok(hasId(shell, id), `missing ${id}`);
    assert.equal((shell.match(/role="tab"/g) ?? []).length, 3);
    assert.ok(shell.includes('class="orca-tab-host"'), 'the active tab sits inside the boundary-wrapped tab host');

    const error = new Error('tab exploded');
    const state = p.TabErrorBoundary.getDerivedStateFromError(error);
    assert.deepEqual(state, { error });
    const props = { title: 'Board', retryLabel: 'Retry', children: null };
    const card = p.renderToStaticMarkup(p.TabErrorBoundary.prototype.render.call({ props, state }));
    assert.ok(card.includes('class="ms-error-card"') && card.includes('role="alert"'), card);
    expectCopy(card, 'Board', 'tab exploded', 'Retry');
    const intact = p.TabErrorBoundary.prototype.render.call({ props: { ...props, children: p.createElement('p', null, 'tab body') }, state: { error: null } });
    assert.equal(p.renderToStaticMarkup(intact), '<p>tab body</p>', 'without an error the tab itself renders');
    assert.ok(!shell.includes('Orca MattPocock Deck failed to render'), 'the whole shell is not replaced');
  });

  forLocale(p, 'map V2 tab: no map or spec yet', (locale, copy, zh) => {
    const preparations: Array<((store: any, cwd: string) => void) | undefined> = [
      undefined,
      (store, cwd) => store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: { issues: [], maps: [] } }),
    ];
    for (const prepare of preparations) {
      const f = fixture(p, locale, { tab: 'map-v2', prepare });
      const html = f.render();
      assert.ok(hasId(html, 'map-v2-root') && hasId(html, 'map-v2-selector-bar') && hasId(html, 'map-v2-selector'));
      assert.ok(hasId(html, 'map-v2-empty-containers'));
      assert.ok(!hasId(html, 'map-v2-profile-header') && !hasId(html, 'map-v2-wall'));
      expectCopy(html, ...(zh ? ['暂无进行中的地图/规格'] : ['No active maps or specs']));
      // FS-14: empty map offers "New Explore Map" primary CTA without referencing skill names.
      assert.ok(hasId(html, 'map-v2-create-btn'), 'map empty state offers the create entry');
      expectCopy(html, ...(zh ? ['没有进行中的地图', '新建探索地图'] : ['No maps in progress', 'New Explore Map']));
      assert.ok(!/wayfinder|to-spec/.test(html), 'map empty copy speaks UI words, not skill names');
      const createTag = /<button[^>]*data-testid="map-v2-create-btn"[^>]*>/.exec(html)?.[0] ?? '';
      assert.ok(/\bis-primary\b/.test(createTag), 'map empty create button is the page primary');
      assert.deepEqual(f.bridgeCalls, []);
    }
  });

  forLocale(p, 'map V2 tab: a map with sub-tickets and its spec next to it', (locale, copy, zh) => {
    const html = fixture(p, locale, { tab: 'map-v2', prepare: (store, cwd) => store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT }) }).render();
    assert.ok(hasId(html, 'map-v2-profile-header') && hasId(html, 'map-v2-wall') && hasId(html, 'map-v2-card-01'));
    assert.ok(hasId(html, 'map-v2-card-main-01') && hasId(html, 'map-v2-card-caret-01') && html.includes('data-split-control="true"'), 'map-v2 cards render Split Control');
    assert.ok(!hasId(html, 'map-v2-empty-containers'));
    assert.ok(/data-testid="map-v2-profile-header"[^>]*data-container-kind="map"|data-container-kind="map"[^>]*data-testid="map-v2-profile-header"/.test(html));
    assert.ok(/data-card-count="1"/.test(html));
    expectCopy(html, 'Login map', 'Fix login', ...(zh ? ['地图', '推进地图'] : ['Map', 'Advance Map']));
    expectCopy(html, ...(zh ? ['总计 1'] : ['Total 1']));
    assert.ok(!html.includes('data-testid="map-v2-destination-empty"'), 'FS-14 C5: empty destination takes no vertical space');
    assert.ok(!html.includes('data-testid="map-v2-feed-details"'), 'FS-14 C5: sync details hidden when feed is healthy');
    assert.ok(html.includes('data-testid="map-v2-progress-percent"'), 'progress is shown');
    const selector = html.slice(html.indexOf('data-testid="map-v2-selector"'), html.indexOf('data-testid="map-v2-selector"') + 600);
    assert.ok(selector.includes('Login map') && selector.includes('Spec'), 'both containers can be picked');
  });

  forLocale(p, 'map V2 tab: the card wall and the profile header in their own empty and failed states', (locale, copy, zh) => {
    const f = fixture(p, locale, { tab: 'map-v2' });
    const render = (component: any, props: Record<string, unknown>): string => p.renderToStaticMarkup(p.createElement(component, { ...f.props('map-v2'), ...props }));
    const mapRow = { key: 'm1', title: 'Login map', type: 'map', tickets: SNAPSHOT.maps[0].tickets, stats: { total: 1, open: 1, closed: 0 } };

    const wall = render(p.TicketCardWall, { model: p.mapDetailPageModelOf({ map: mapRow, cardIdPrefix: 'c', actionOf: () => 'execute', textOf: () => 'x' }) });
    assert.ok(hasId(wall, 'map-v2-wall') && hasId(wall, 'map-v2-card-01'));

    const emptyWall = render(p.TicketCardWall, { model: p.mapDetailPageModelOf({ map: { key: 'e', title: 'Empty' }, cardIdPrefix: 'c', actionOf: () => 'execute', textOf: () => 'x' }) });
    assert.ok(hasId(emptyWall, 'map-v2-empty-wall'));
    assert.ok(!hasId(emptyWall, 'map-v2-wall'));
    expectCopy(emptyWall, copy('map.subCount', { n: 0, c: 0 }));

    const counts = { total: 1, closed: 0, ready: 1, doing: 0, blocked: 0 };
    const map = { key: 'm1', title: 'Login map', type: 'map', destination: '' };
    const header = (feed: any, mapRow: Record<string, unknown> = map, extra: Record<string, unknown> = {}): string => render(p.MapProfileHeader, {
      profile: p.mapProfileOf(mapRow, feed, counts, ''),
      counts, feed, liveSyncing: false, feedErrorMessage: '', feedPartial: false, feedSource: 'projection', containerActionLabel: 'x', hasSourceUrl: false, ...extra,
    });
    const loadingFeed = { state: 'loading', source: 'snapshot', rows: mapRow.tickets, stats: null, total: null, capped: false, missing: 0, failedMessage: '', empty: false };
    const loading = header(loadingFeed);
    assert.ok(hasId(loading, 'map-v2-feed-status') && hasId(loading, 'map-v2-progress-track'));
    assert.ok(!hasId(loading, 'map-v2-feed-details'), 'FS-14 C5: sync details only render on feed alert or live syncing');
    assert.ok(!hasId(loading, 'map-v2-retry-btn') && !hasId(loading, 'map-v2-feed-error'));

    // A failed fetch is announced by the alert badge on the "sync details" summary (3-27b); the details
    // block itself stays closed so the head card does not grow, and the retry sits in a Callout inside it.
    const failedFeed = { ...loadingFeed, state: 'failed', failedMessage: 'tracker offline' };
    const failed = header(failedFeed);
    assert.ok(/data-testid="map-v2-feed-status"[^>]*data-feed-state="failed"/.test(failed));
    assert.ok(hasId(failed, 'map-v2-feed-details') && !/<details[^>]*\sopen/.test(failed), 'the details block stays closed');
    assert.ok(hasId(failed, 'map-v2-feed-error') && /data-testid="map-v2-feed-error"[^>]*role="alert"/.test(failed), 'the summary badge announces the failure');
    assert.ok(hasId(failed, 'map-v2-feed-error-callout') && hasId(failed, 'map-v2-feed-segments') && hasId(failed, 'map-v2-retry-btn'));
    expectCopy(failed, 'tracker offline', copy('map.subCountRetry'));
    assert.ok(!hasId(failed, 'map-v2-profile-error'), 'a failed fetch is not a failed snapshot');
    assert.ok(!hasId(loading, 'map-v2-retry-btn'), 'nothing to retry while the first fetch is still running');

    // A live refresh that only partly arrived is a degraded notice, not a failure.
    const partial = header({ ...loadingFeed, state: 'ready', source: 'snapshot', capped: true, missing: 40 }, map, { feedPartial: true });
    assert.ok(hasId(partial, 'map-v2-feed-partial') && hasId(partial, 'map-v2-feed-capped'));
    expectCopy(partial, ...(zh ? ['部分/降级数据'] : ['Partial / fallback']));
    assert.ok(!hasId(partial, 'map-v2-feed-error'));

    // The caller's own message (a live-sync error) is announced separately from the snapshot error.
    const liveError = header(loadingFeed, map, { feedErrorMessage: 'live refresh failed' });
    assert.ok(hasId(liveError, 'map-v2-feed-error') && liveError.includes('role="alert"'));
    expectCopy(liveError, 'live refresh failed');
    assert.ok(!hasId(liveError, 'map-v2-profile-error'));

    // The snapshot itself could not be assembled: that is an error card of its own.
    const snapshotError = header(loadingFeed, { ...map, error: { error: 'snapshot could not be assembled' } });
    assert.ok(hasId(snapshotError, 'map-v2-profile-error') && snapshotError.includes('role="alert"'));
    expectCopy(snapshotError, 'snapshot could not be assembled');
    expectNoCopy(snapshotError, 'tracker offline');
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'skills tab: catalog, install bar and the reader in loading, error and ready states', (locale, copy, zh) => {
    const f = fixture(p, locale, { tab: 'skills' });
    const html = f.render();
    assert.ok(hasId(html, 'orca-skill-install') && html.includes('data-open="false"'));
    assert.ok(hasId(html, 'orca-skill-install-toggle'));
    expectCopy(html, ...(zh ? ['安装技能'] : ['Install skills']));
    const rows = testIds(html).filter((id) => id.startsWith('skill-row-'));
    assert.equal(rows.length, 27, 'the whole catalog is listed');
    assert.equal(testIds(html).filter((id) => id.startsWith('skill-uninstalled-badge-')).length, 27, 'nothing is installed in the fixture');
    assert.ok(hasId(html, 'skills-recommended-bar') && hasId(html, 'skill-rec-ask-matt') && hasId(html, 'skills-list-rows'));
    expectCopy(html, '/ask-matt');

    const render = (component: any, props: Record<string, unknown>): string => p.renderToStaticMarkup(p.createElement(component, { ...f.props('skills'), ...props }));
    const loading = render(p.SkillsList, { items: [], loading: true, error: null });
    assert.ok(hasId(loading, 'skills-list-view'));
    assert.ok(!hasId(loading, 'skills-list-retry') && !loading.includes('role="alert"'));
    assert.ok(!hasId(loading, 'skills-list-rows'));

    const failed = render(p.SkillsList, { items: [], loading: false, error: 'skills.list is down' });
    assert.ok(hasId(failed, 'skills-list-retry') && failed.includes('role="alert"'));
    expectCopy(failed, 'skills.list is down', copy('sd.retry'));

    const catalog = render(p.SkillsList, { items: p.mergeSkillCatalog([{ name: 'ask-matt', installed: true, source: 'user-global', path: '/home/.claude/skills/ask-matt/SKILL.md' }]), loading: false, error: null });
    assert.equal(testIds(catalog).filter((id) => id.startsWith('skill-row-')).length, 27);
    assert.ok(hasId(catalog, 'skill-row-ask-matt') && !hasId(catalog, 'skill-uninstalled-badge-ask-matt'), 'an installed skill loses its not-installed badge');
    assert.ok(hasId(catalog, 'skill-uninstalled-badge-wayfinder'));

    const layer = (patch: Record<string, unknown>): Record<string, unknown> => ({
      layerId: 1, skillName: 'wayfinder', phase: 'ready', bodyLang: 'zh', en: '# Wayfinder\n\nEnglish body.', zh: '# Wayfinder\n\n中文正文。', path: '/en/SKILL.md', pathZh: '/zh/SKILL.md', errorMessage: null, copied: false, ...patch,
    });
    const readerProps = { stackDepth: 1, onClose: () => {}, onRetry: () => {}, onToggleLang: () => {}, onCopyPath: () => {}, onTrigger: () => {}, onOpenSkill: () => {}, onOpenExternalUrl: () => {} };
    const readerLoading = render(p.SkillDetailReader, { ...readerProps, layer: layer({ phase: 'loading', en: null, zh: null }) });
    assert.ok(hasId(readerLoading, 'skill-detail-reader') && hasId(readerLoading, 'skill-detail-loading'));
    expectCopy(readerLoading, copy('sd.fetch'), copy('sd.stack', { n: '1', m: String(p.SKILL_STACK_MAX) }));
    assert.ok(!hasId(readerLoading, 'skill-lang-toggle'), 'no language toggle before a translation arrives');

    const readerError = render(p.SkillDetailReader, { ...readerProps, layer: layer({ phase: 'error', errorMessage: 'skill doc missing' }) });
    assert.ok(hasId(readerError, 'skill-detail-error') && readerError.includes('role="alert"'));
    expectCopy(readerError, 'skill doc missing', copy('sd.retry'), copy('sd.dismiss'));

    const readerReady = render(p.SkillDetailReader, { ...readerProps, layer: layer({}) });
    assert.ok(hasId(readerReady, 'skill-lang-toggle') && hasId(readerReady, 'skill-detail-body'));
    expectCopy(readerReady, '中文正文。', copy('sd.toEn'));
    const readerEnglish = render(p.SkillDetailReader, { ...readerProps, layer: layer({ bodyLang: 'en' }) });
    expectCopy(readerEnglish, 'English body.', copy('sd.toZh'));
    assert.ok(hasId(readerEnglish, 'skill-lang-toggle'), 'the toggle is offered whenever a translation exists');
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'skills tab: the five install states badge each row and the skill language is its own pref', (locale, copy, zh) => {
    const f = fixture(p, locale, { tab: 'skills' });
    const row = (name: string, status: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      name, installed: status !== 'missing', source: status === 'missing' ? null : 'global-agents', path: status === 'missing' ? null : `/home/.agents/skills/${name}/SKILL.md`,
      status, installedLang: status === 'missing' || status === 'conflict' ? null : 'en', installedVersion: status === 'missing' || status === 'conflict' ? null : 'v1.3.2', bundledVersion: 'v1.3.2', ...extra,
    });
    const items = p.mergeSkillCatalog([
      row('ask-matt', 'ready'),
      row('tdd', 'outdated', { installedLang: 'en' }),
      row('wayfinder', 'conflict', { diffFiles: ['SKILL.md', 'agents/openai.yaml'], diffCount: 2 }),
      row('wizard', 'symlink-blocked', { diffFiles: [], diffCount: 0 }),
    ]);
    const list = p.renderToStaticMarkup(p.createElement(p.SkillsList, { ...f.props('skills'), items, loading: false, error: null }));
    assert.ok(list.includes('data-status="ready"') && list.includes('data-status="outdated"') && list.includes('data-status="conflict"') && list.includes('data-status="symlink-blocked"'), 'every state is on its row');
    assert.ok(hasId(list, 'skill-row-tdd') && hasId(list, 'skill-state-badge-tdd') && !hasId(list, 'skill-uninstalled-badge-tdd'), 'an outdated skill is installed and shows the update badge');
    assert.ok(hasId(list, 'skill-state-badge-wayfinder') && !hasId(list, 'skill-uninstalled-badge-wayfinder'));
    assert.ok(hasId(list, 'skill-state-badge-wizard') && !hasId(list, 'skill-uninstalled-badge-wizard'));
    assert.ok(hasId(list, 'skill-uninstalled-badge-pr') && !hasId(list, 'skill-state-badge-pr'), 'a missing skill keeps the not-installed badge');
    expectCopy(list, copy('sd.state.outdated'), copy('sd.state.conflict'), copy('sd.state.symlinkBlocked'));
    assert.equal(testIds(list).filter((id) => id.startsWith('skill-uninstalled-badge-')).length, 23, '27 rows minus the four given a state');

    // The worker rows are parsed defensively: unknown statuses fall back to the installed flag, diff paths are capped at five.
    const parsed = p.readSkillItems({ skills: [{ name: 'tdd', installed: true, status: 'outdated' }, { name: 'pr', installed: true }, { name: 'x', status: 'conflict', diffFiles: ['a', 'b', 'c', 'd', 'e', 'f'], diffCount: 6 }, { name: 'x' }, { installed: true }] });
    assert.deepEqual(parsed.map((entry: any) => [entry.name, entry.status, entry.installed]), [['tdd', 'outdated', true], ['pr', 'ready', true], ['x', 'conflict', false]]);
    assert.deepEqual(parsed[2]?.diffFiles, ['a', 'b', 'c', 'd', 'e']);
    assert.equal(parsed[2]?.diffCount, 6);
    assert.deepEqual(p.readSkillItems(null), []);

    // A forced overwrite after the main run folds into the report on screen: the skill leaves the conflict list.
    const base = { ok: true, targetId: 'global-agents', targetDir: '/home/.agents/skills', lang: 'en', copiedSkills: ['tdd'], updatedSkills: [], overwrittenSkills: [], skippedSkills: ['pr'], conflictSkills: ['wayfinder'], symlinkBlockedSkills: [], copiedFiles: 4, failed: [] };
    const merged = p.mergeReports(base as any, { ...base, copiedSkills: [], conflictSkills: ['wayfinder'], overwrittenSkills: ['wayfinder'], copiedFiles: 3 } as any);
    assert.deepEqual([merged.copiedSkills, merged.overwrittenSkills, merged.conflictSkills, merged.skippedSkills, merged.copiedFiles], [['tdd'], ['wayfinder'], [], ['pr'], 7]);

    const collapsed = p.renderToStaticMarkup(p.createElement(p.SkillInstallBar, { ...f.props('skills') }));
    assert.ok(hasId(collapsed, 'orca-skill-install-toggle') && !hasId(collapsed, 'orca-skill-install-lang'), 'the language picker lives inside the opened panel');
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'checks tab: nothing detected yet, a failing step, and the error banner', (locale, copy, zh) => {
    const f = fixture(p, locale, { tab: 'checks' });
    const idle = f.render();
    for (const id of ['backend-selector-section', 'active-backend-badge', 'backend-candidates-list', 'check-chain-section', 'checks-summary-badge', 'checks-recheck-btn', 'checks-empty']) assert.ok(hasId(idle, id), `missing ${id}`);
    for (const backend of ['markdown', 'github', 'gitlab', 'gitea']) assert.ok(hasId(idle, `backend-card-${backend}`) && hasId(idle, `backend-reason-${backend}`));
    expectCopy(idle, ...(zh ? ['未绑定后端', '等待探测'] : ['No backend bound', 'Pending probes']), '--');

    const loaded = fixture(p, locale, { tab: 'checks', prepare: (store, cwd) => {
      store.applySnapshotRead(cwd, { cwd, rev: 1, backendId: 'markdown', snapshot: SNAPSHOT });
      store.applyChecks(cwd, CHECKS);
    } }).render();
    assert.ok(hasId(loaded, 'checks-step-list') && hasId(loaded, 'check-step-md:scratchWritable') && hasId(loaded, 'checks-passed-details'));
    assert.ok(!hasId(loaded, 'checks-empty') && !hasId(loaded, 'checks-loading') && !hasId(loaded, 'checks-error-banner'));
    assert.ok(/data-testid="check-step-md:scratchWritable"[^>]*data-step-tone="fail"/.test(loaded), 'the failing step is drawn as failed');
    assert.ok(/data-testid="check-step-md:workspace"[^>]*data-step-tone="pass"/.test(loaded));
    expectCopy(loaded, 'EACCES', '1/2', copy('env.missing'));
    assert.ok(!hasId(loaded, 'sidebar-status-capsule'), 'UI-fit 2-18: no status capsule on the checks tab either');

    const render = (component: any, props: Record<string, unknown>): string => p.renderToStaticMarkup(p.createElement(component, { ...f.props('checks'), ...props }));
    const chain = (extra: Record<string, unknown>): string => render(p.CheckChainSection, { activeBackendId: 'markdown', steps: [], passed: 0, total: 0, loading: false, running: false, assisting: false, error: null, onRecheck: () => {}, onAssistFix: () => {}, onCopyStep: () => {}, onAssistStepFix: () => {}, ...extra });
    assert.ok(hasId(chain({ loading: true }), 'checks-loading'));
    const failed = chain({ error: 'checks.list is down' });
    assert.ok(hasId(failed, 'checks-error-banner') && failed.includes('role="alert"'));
    expectCopy(failed, 'checks.list is down');
    const empty = chain({});
    assert.ok(hasId(empty, 'checks-empty') && !hasId(empty, 'checks-loading') && !hasId(empty, 'checks-error-banner'));
    expectCopy(empty, copy('env.pending'));

    const steps = p.normalizeCheckItems(CHECKS.items, f.props('checks').tr);
    const partial = chain({ steps, passed: 1, total: 2 });
    assert.ok(hasId(partial, 'check-step-md:scratchWritable') && hasId(partial, 'checks-assist-fix-btn'));
    expectCopy(partial, copy('env.missing'), 'EACCES');
    expectNoCopy(partial, copy('env.chainDone'));
    const greenSteps = p.normalizeCheckItems([{ id: 'md:workspace', status: 'done' }, { id: 'md:scratchWritable', status: 'done' }], f.props('checks').tr);
    const allPassed = chain({ steps: greenSteps, passed: 2, total: 2 });
    expectCopy(allPassed, copy('env.chainDone'));
    expectNoCopy(allPassed, 'EACCES');
    const noBackend = chain({ activeBackendId: null, steps: greenSteps, passed: 2, total: 2 });
    assert.ok(hasId(noBackend, 'checks-assist-fix-btn'), 'without a bound backend the repair action is offered even when every step is green');

    const selector = (extra: Record<string, unknown>): string => render(p.BackendSelectorSection, { activeBackendId: null, detectSource: null, candidates: [], detecting: false, switchingBackendId: null, detectError: null, onRedetect: () => {}, onSelectBackend: () => {}, ...extra });
    assert.ok(hasId(selector({}), 'active-backend-badge'));
    const detectFailed = selector({ activeBackendId: 'markdown', detectSource: 'explicit', detectError: 'cannot detect' });
    assert.ok(hasId(detectFailed, 'detect-error-banner') && detectFailed.includes('role="alert"'));
    assert.ok(hasId(detectFailed, 'detect-source-badge'));
    expectCopy(detectFailed, 'cannot detect');
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'settings tab: preferences, local settings and logs in idle, loading and error states', (locale, copy, zh) => {
    const f = fixture(p, locale, { tab: 'settings' });
    const html = f.render();
    for (const id of ['settings-subtab-bar', 'settings-section-prefs', 'settings-section-local', 'settings-section-logs', 'settings-section-all', 'settings-pane-prefs', 'prefs-section', 'prefs-refresh-btn', 'settings-pane-local', 'local-settings-card', 'prompt-templates-section', 'logs-section', 'logs-status-skeleton', 'logs-refresh-btn', 'logs-export-btn', 'logs-clear-btn']) {
      assert.ok(hasId(html, id), `missing ${id}`);
    }
    for (const id of ['pref-locale-zh', 'pref-locale-en']) assert.ok(hasId(html, id), `missing ${id}`);
    // v0.2 (spec §3.12): the three legacy host preference rows (send mode, pane position, inline bar) are gone from the settings tab.
    for (const prefix of ['pref-send-mode-', 'pref-pane-pos-', 'pref-auto-inline-']) assert.ok(!html.includes(`data-testid="${prefix}`), `legacy row ${prefix}* is still rendered`);
    assert.ok(new RegExp(`data-testid="pref-locale-${locale}"[^>]*aria-pressed="true"`).test(html), 'the active locale is the pressed segment');
    assert.equal((html.match(/data-testid="pref-locale-[a-z]{2}"[^>]*aria-pressed="true"/g) ?? []).length, 1, 'exactly one locale segment is pressed');
    expectCopy(html, 'ui-prefs.json');
    // 3-25i：初始读取中，刷新钮与骨架只以 aria-label 标注「加载中…」（钮内是 Spinner，不再出文字）
    assert.ok(html.includes(`aria-label="${copy('cfg.wsLoading')}"`), 'loading is announced through aria-label');
    assert.ok(!/>\s*${copy('cfg.wsLoading')}\s*</.test(html), 'no visible 加载中… text while loading');

    const render = (component: any, props: Record<string, unknown>): string => p.renderToStaticMarkup(p.createElement(component, { ...f.props('settings'), ...props }));
    const localLoading = render(p.LocalSettingsCard, { settings: null, loading: true, error: null });
    assert.ok(hasId(localLoading, 'local-settings-card'));
    assert.ok(hasId(localLoading, 'local-settings-skeleton'), 'first load renders the skeleton');
    assert.equal((localLoading.match(/class="ms-skeleton ms-settings-skeleton-row"/g) ?? []).length, 3, 'title row + two rows');
    assert.ok(localLoading.includes(`aria-label="${copy('cfg.wsLoading')}"`), 'loading is announced through aria-label');
    const localError = render(p.LocalSettingsCard, { settings: null, loading: false, error: 'settings.yaml is unreadable' });
    assert.ok(localError.includes('role="alert"'));
    expectCopy(localError, 'settings.yaml is unreadable');

    const logs = (extra: Record<string, unknown>): string => render(p.LogsSection, { status: null, loading: false, error: null, exportResult: null, copyFallbackVisible: false, busyAction: null, onRefreshStatus: async () => {}, onToggleSwitch: async () => {}, onExportLogs: async () => {}, onOpenDir: async () => {}, onClearLogs: async () => true, onCopyExportPath: async () => false, ...extra });
    const logsLoading = logs({ loading: true });
    assert.ok(hasId(logsLoading, 'logs-section'));
    assert.ok(new RegExp(`data-testid="logs-refresh-btn"[^>]*disabled`).test(logsLoading), 'the refresh button is disabled while loading');
    assert.ok(logsLoading.includes(`aria-label="${copy('cfg.wsLoading')}"`), 'loading is announced through aria-label');
    assert.ok(/class="ms-spinner"/.test(logsLoading), 'refresh shows a spinner');
    // 3-25i：首次读取出骨架（初始态 loading 且无 status），读到 status 后才出状态卡
    assert.ok(hasId(logsLoading, 'logs-status-skeleton'), 'first load renders the skeleton');
    assert.ok(!hasId(logsLoading, 'logs-status-card'), 'no status card before the first result');
    assert.equal((logsLoading.match(/class="ms-skeleton ms-settings-skeleton-row"/g) ?? []).length, 3, 'three skeleton rows');
    const logsReady = logs({ status: { enabled: false, level: 'info', fileCount: 0, logDir: '/tmp/logs' } });
    assert.ok(hasId(logsReady, 'logs-status-card'), 'status card replaces the skeleton once loaded');
    assert.ok(!hasId(logsReady, 'logs-status-skeleton'), 'skeleton gone once loaded');
    const logsError = logs({ error: 'log directory vanished' });
    assert.ok(logsError.includes('role="alert"'));
    expectCopy(logsError, 'log directory vanished');
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'the D5 adapters: confirm dispatch sheet and the collapsed install bar', (locale, copy, zh) => {
    const f = fixture(p, locale);
    const delivery = p.renderToStaticMarkup(p.createElement(p.DeliveryModal, {
      rpc: f.props('board').rpc,
      request: { text: 'Diagnose the login failure for 【ticket URL】', title: 'Diagnose', confirmReason: 'needs_input' },
      locale,
      onDone: () => {},
    }));
    assert.ok(hasId(delivery, 'orca-delivery-modal') && delivery.includes('data-orca-step="confirm"'));
    for (const id of [
      'orca-delivery-back',
      'orca-delivery-reason',
      'orca-delivery-placeholder-count',
      'orca-delivery-text',
      'orca-delivery-mode-launch',
      'orca-delivery-mode-worktree',
      'orca-delivery-auto-focus',
      'orca-delivery-cancel',
      'orca-delivery-send',
    ]) assert.ok(hasId(delivery, id), `missing ${id}`);
    assert.ok(!hasId(delivery, 'orca-delivery-mode-type'), 'FS-13 G3: prompts with placeholders hide single-line existing terminal option');
    assert.ok(delivery.includes('aria-labelledby="orca-delivery-title"'));
    assert.ok(delivery.includes('Diagnose the login failure for'), 'the prompt is shown in the editor');
    // 2-17c：「▶ 确认派发」的字符已换 Lucide play（DOM 无「▶」），只断言文字
    expectCopy(delivery, ...(zh ? ['确认派发', '共 1 处【待填】'] : ['Confirm Dispatch', '1 slot(s) to fill in']));

    const emptyDelivery = p.renderToStaticMarkup(p.createElement(p.DeliveryModal, { rpc: f.props('board').rpc, request: { text: '   ' }, locale, onDone: () => {} }));
    assert.ok(new RegExp('data-testid="orca-delivery-send"[^>]*disabled').test(emptyDelivery), 'an empty prompt cannot be sent');

    const bar = p.renderToStaticMarkup(p.createElement(p.SkillInstallBar, { rpc: f.props('board').rpc, api: f.props('board').api, activeCwd: CWD, locale, flashToast: () => {} }));
    assert.ok(hasId(bar, 'orca-skill-install') && bar.includes('data-open="false"') && hasId(bar, 'orca-skill-install-toggle'));
    assert.ok(!hasId(bar, 'orca-skill-install-panel'), 'the panel is collapsed until asked for');
    assert.ok(bar.includes('aria-expanded="false"'));
    expectCopy(bar, ...(zh ? ['安装技能'] : ['Install skills']));
    assert.deepEqual(f.bridgeCalls, []);
  });

  forLocale(p, 'WorkRoute view: 5 states, 4 presences, stale collapse, live-unavailable banner, and tab badge', (locale, _copy, zh) => {
    const f = fixture(p, locale, { tab: 'workroute' });
    const wrSnapshot = {
      at: 1700000000000,
      workspaceId: 'ws-a',
      workspaceName: 'demo',
      rootKey: 'root-demo',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey: '44',
          state: 'working',
          presence: 'live',
          live: true,
          lastActivityAt: 1700000000000,
          title: 'Working ticket',
          workspaceIds: ['ws-a'],
          terminalIds: ['term-work'],
          sessionLabels: ['Claude Work'],
          sources: ['reported'],
          correlated: false,
          releasable: false,
        },
        {
          ticketKey: '41',
          state: 'blocked',
          presence: 'live',
          live: true,
          lastActivityAt: 1699999990000,
          title: 'Blocked ticket',
          workspaceIds: ['ws-a'],
          terminalIds: ['term-block'],
          sessionLabels: ['Claude Block'],
          sources: ['reported'],
          correlated: false,
          releasable: false,
        },
        {
          ticketKey: '42',
          state: 'waiting',
          presence: 'live',
          live: true,
          lastActivityAt: 1699999995000,
          title: 'Waiting ticket',
          workspaceIds: ['ws-a'],
          terminalIds: ['term-wait'],
          sessionLabels: ['Codex Wait'],
          sources: ['auto'],
          correlated: false,
          releasable: false,
        },
        {
          ticketKey: '43',
          state: 'done',
          presence: 'exited',
          live: false,
          lastActivityAt: 1699999980000,
          title: 'Exited failed ticket',
          workspaceIds: ['ws-a'],
          terminalIds: [],
          sessionLabels: ['Old Session'],
          sources: ['reported'],
          outcome: 'failure',
          correlated: false,
          releasable: true,
        },
        {
          ticketKey: '45',
          state: 'done',
          presence: 'worktree-only',
          live: false,
          lastActivityAt: 1699999970000,
          title: 'Worktree only ticket',
          workspaceIds: ['ws-wt'],
          terminalIds: [],
          sessionLabels: [],
          sources: [],
          correlated: false,
          releasable: false,
        },
        {
          ticketKey: '46',
          state: 'stale',
          presence: 'worktree-deleted',
          live: false,
          lastActivityAt: 1699000000000,
          title: 'Deleted worktree ticket',
          workspaceIds: ['ws-del'],
          terminalIds: [],
          sessionLabels: [],
          sources: [],
          correlated: false,
          releasable: false,
        },
      ],
      counts: { blocked: 1, waiting: 1, working: 1, done: 2, stale: 1, activeSessions: 3, idleTerminals: 1 },
      idleTerminals: [],
    };

    f.store.setWorkRoute(wrSnapshot);
    const shellHtml = f.render();
    assert.ok(shellHtml.includes('data-tab-id="workroute"'), 'AppShell renders WorkRoute tab');
    assert.ok(hasId(shellHtml, 'tab-count-workroute'), 'AppShell renders active WorkRoute count badge');
    assert.ok(hasId(shellHtml, 'workroute-root'));
    assert.ok(hasId(shellHtml, 'workroute-summary'));

    // Priority ordering: blocked (#41) -> waiting (#42) -> working (#44) -> done (#43, #45)
    const idx41 = shellHtml.indexOf('data-testid="wr-row-41"');
    const idx42 = shellHtml.indexOf('data-testid="wr-row-42"');
    const idx44 = shellHtml.indexOf('data-testid="wr-row-44"');
    const idx43 = shellHtml.indexOf('data-testid="wr-row-43"');
    assert.ok(idx41 > 0 && idx41 < idx42 && idx42 < idx44 && idx44 < idx43, 'rows strictly ordered blocked > waiting > working > done');

    // Failure sub-badge on outcome=failure row
    assert.ok(hasId(shellHtml, 'wr-failure-43'));
    // Releasable exited row offers openWorkspace + newSession + release
    assert.ok(hasId(shellHtml, 'wr-open-ws-43'));
    assert.ok(hasId(shellHtml, 'wr-new-session-43'));
    assert.ok(hasId(shellHtml, 'wr-release-43'));
    // Non-releasable worktree-only row omits release
    assert.ok(!hasId(shellHtml, 'wr-release-45'));
    // Stale row (#46) collapsed by default behind toggle
    assert.ok(hasId(shellHtml, 'workroute-stale-toggle'));
    assert.ok(!hasId(shellHtml, 'wr-row-46'), 'stale rows must be collapsed by default');
    // 3-22l：陈旧区开关 = chevron + 文字 + Badge 计数（不再带括号），aria-expanded 同步
    const staleToggleTag = /<button[^>]*data-testid="workroute-stale-toggle"[^>]*>/.exec(shellHtml)?.[0] ?? '';
    assert.ok(/aria-expanded="false"/.test(staleToggleTag), 'stale toggle must expose aria-expanded');
    assert.ok(/ms-btn ms-wr-btn ms-wr-stale-toggle/.test(shellHtml), 'stale toggle uses the toolbar button classes');
    assert.ok(/class="ms-tab-count">1</.test(shellHtml), 'stale count is a neutral badge');
    expectCopy(
      shellHtml,
      ...(zh
        ? ['阻塞', '待输入', '运行中', '已完成', '存活', '已退出', '仅 worktree', '切到终端', '打开工作区', '新开会话', '释放误报', '展开陈旧']
        : ['Blocked', 'Waiting', 'Working', 'Done', 'Live', 'Exited', 'Worktree only', 'Focus Terminal', 'Open Workspace', 'New Session', 'Release', 'Show stale']),
    );
    assert.ok(!shellHtml.includes('展开陈旧 (') && !shellHtml.includes('Show stale ('), 'stale toggle drops the parenthesised count');

    // liveStatusAvailable === false shows honest banner (3-22k: Callout warning, API name only in the title tooltip)
    const degradedHtml = p.renderToStaticMarkup(
      p.createElement(p.WorkRouteView, {
        snapshot: { ...wrSnapshot, liveStatusAvailable: false },
        locale,
      }),
    );
    assert.ok(hasId(degradedHtml, 'workroute-live-unavailable'));
    assert.ok(/class="ms-callout is-warning/.test(degradedHtml), 'live-unavailable banner is a warning callout');
    assert.ok(degradedHtml.includes(zh ? '实时会话状态暂不可用' : 'Live session status unavailable'));
    assert.ok(!/ms-callout-text">[^<]*agents\.list/.test(degradedHtml), 'visible banner copy must not name the agents.list API');
    assert.deepEqual(f.bridgeCalls, []);

    // 3-22j: first load renders three skeleton rows, not a dashed text card; 3-22f: no solid primary in rows
    const loadingHtml = p.renderToStaticMarkup(
      p.createElement(p.WorkRouteView, { snapshot: null, loading: true, locale, onRefresh: () => {} }),
    );
    assert.ok(hasId(loadingHtml, 'workroute-loading'));
    assert.equal((loadingHtml.match(/class="ms-skeleton ms-wr-skeleton-row"/g) ?? []).length, 3);
    assert.ok(!/class="ms-wr-empty/.test(loadingHtml), 'loading must not render the empty card');
    assert.ok(/aria-busy="true"/.test(loadingHtml) && /class="ms-spinner"/.test(loadingHtml), 'refresh shows a spinner while loading');
    assert.ok(!shellHtml.includes('is-primary ms-wr-btn'), 'WorkRoute rows must not carry solid primary buttons');
  });
});
