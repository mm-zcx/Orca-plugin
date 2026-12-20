/**
 * tests/new-demand-quick-skill.test.mts —— Issue #21: 新建需求双卡与 27 技能速选单测 & SSR
 *
 * 覆盖：
 *   1. `NewDemandCards` 模板全部动态取自生成的 `prompt-data.ts`（`newWayfinder` / `newSpec` / `newBugWayfinder`），零硬编码正文；
 *   2. `buildDemandPrompt` 将用户输入拼入模板末尾 `## 需求描述` 节，空描述带 `【…】` 占位符触发 Confirm Dispatch，仓库名包反引号防裸 `@owner/repo`；
 *   3. `NewDemandCards` 中英文 SSR：标题行仅 `.ms-demand-name`（无命令徽章）、链路拆为 `.ms-chain-step` + `.ms-chain-token.is-lead`、含 `或：报告 BUG 缺陷`、自动增高 textarea、底栏主按钮 + `[▾]`；
 *   4. `QuickSkillFloat` 中英文 SSR 与过滤：列出 `src/shared/matt-skills.ts` 全部 27 个随包技能（含双语简介），过滤按名称/命令/简介匹配；
 *   5. `mountOrcaPanel` 导航意图消费：`new-demand` 打开 Board + `newDemandOpen`、`skill-quick-pick` 打开 `quickSkillOpen`（含冷启动与实时 `deck.navigate` + `deck.intent.ack`）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { SKILLS } from '../src/shared/matt-skills.ts';
import { PROMPT_TEMPLATE_DATA } from '../src/panel/generated/prompt-data.ts';
import { renderPrompt, tr } from '../src/panel/shell/i18n.ts';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel');

interface UiBundle {
  readonly NewDemandCards: (props: any) => unknown;
  readonly buildDemandPrompt: (opts: any) => string;
  readonly formatRepoForPrompt: (repo: string) => string;
  readonly DEMAND_CARDS: readonly any[];
  readonly DEMAND_TEMPLATE_IDS: Record<string, string>;
  readonly QuickSkillFloat: (props: any) => unknown;
  readonly filterQuickSkills: (query: string, trFn: (k: string) => string) => Array<{ name: string; command: string; importance: string; summary: string }>;
  readonly WorkspaceDispatchPresetPopover: (props: any) => unknown;
  readonly EnvSettingsView: (props: any) => unknown;
  readonly AppShell: (props: any) => unknown;
  readonly computeGearDotStatus: (input: any) => { tone: string | null; defaultSection: string };
  readonly buildLiveTicketRuntimeMap: (wr: any, orch: any) => ReadonlyMap<string, any>;
  readonly createClientStore: (opts?: any) => any;
  readonly mountOrcaPanel: (orca: unknown, root: unknown) => Promise<any>;
  readonly createElement: (...args: any[]) => unknown;
  readonly renderToStaticMarkup: (node: unknown) => string;
}

let cachedBundle: Promise<UiBundle> | null = null;
function loadBundle(t: TestContext): Promise<UiBundle> {
  cachedBundle ??= (async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-nd-qs-'));
    const outfile = path.join(tmpDir, 'bundle.mjs');
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'));
    const reactExternals = {
      name: 'react-externals',
      setup(pluginBuild: any): void {
        pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({
          path: requireOfPackage.resolve(args.path),
          external: true,
        }));
      },
    };
    await build({
      stdin: {
        contents: `
          export { NewDemandCards, buildDemandPrompt, formatRepoForPrompt, DEMAND_CARDS, DEMAND_TEMPLATE_IDS } from './features/board/NewDemandCards.tsx';
          export { QuickSkillFloat, filterQuickSkills } from './shell/QuickSkillFloat.tsx';
          export { WorkspaceDispatchPresetPopover } from './shell/WorkspaceDispatchPresetPopover.tsx';
          export { EnvSettingsView } from './shell/EnvSettingsView.tsx';
          export { AppShell, computeGearDotStatus, buildLiveTicketRuntimeMap } from './shell/AppShell.tsx';
          export { createClientStore } from './state/store.ts';
          export { mountOrcaPanel } from './main.tsx';
          export { createElement } from 'react';
          export { renderToStaticMarkup } from 'react-dom/server';
        `,
        resolveDir: PANEL_ROOT,
        loader: 'tsx',
      },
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
    return (await import(pathToFileURL(outfile).href)) as UiBundle;
  })();
  return cachedBundle;
}

test('NewDemandCards pulls all 3 templates dynamically from generated prompt-data.ts with ZERO hardcoded prompt bodies', async (t) => {
  const b = await loadBundle(t);

  assert.deepEqual(b.DEMAND_TEMPLATE_IDS, {
    explore: 'newWayfinder',
    implement: 'newSpec',
    bug: 'newBugWayfinder',
  });

  // Static audit of NewDemandCards.tsx: must NOT contain hardcoded prompt body prose from prompt-data.ts
  const src = await fs.readFile(path.join(PANEL_ROOT, 'features', 'board', 'NewDemandCards.tsx'), 'utf8');
  for (const forbiddenBodySnippet of [
    '从第一性原理出发',
    '严格遵循 wayfinder 技能规则',
    '严格遵循 grill-with-docs 技能规则',
    '新建的单子必须带上 bug 标签',
    'Start from first principles.',
  ]) {
    assert.equal(src.includes(forbiddenBodySnippet), false, `NewDemandCards.tsx must not hardcode prompt body: ${forbiddenBodySnippet}`);
  }

  for (const locale of ['zh', 'en'] as const) {
    const renderFn = (id: any, vars?: any) => renderPrompt(locale, id, vars);
    for (const [flow, templateId] of [
      ['explore', 'newWayfinder'],
      ['implement', 'newSpec'],
      ['bug', 'newBugWayfinder'],
    ] as const) {
      const expectedBase = PROMPT_TEMPLATE_DATA[templateId][locale].replace('{repo}', '`/ws/demo`').trimEnd();
      const userDesc = '支持多工作区并发派发';
      const built = b.buildDemandPrompt({
        flow,
        locale,
        renderPrompt: renderFn,
        repo: '/ws/demo',
        description: userDesc,
      });
      assert.equal(built, `${expectedBase}\n\n## 需求描述\n${userDesc}`, `${flow} (${locale}) must match generated ${templateId} + ## 需求描述`);

      // Empty description yields placeholder so Step 0 routes to Confirm Dispatch
      const builtEmpty = b.buildDemandPrompt({
        flow,
        locale,
        renderPrompt: renderFn,
        repo: 'mm-zcx/Orca-plugin',
        description: '   ',
      });
      assert.ok(builtEmpty.includes('`mm-zcx/Orca-plugin`'), 'repo is wrapped in backticks (AUD-17)');
      assert.ok(builtEmpty.includes('## 需求描述\n【'), 'empty description inserts 【…】 placeholder for Confirm Dispatch');
    }
  }
});

test('NewDemandCards SSR in zh and en obeys §7.5 #7 (title-only .ms-demand-name, .ms-chain-step & .is-lead, bug link, split footer)', async (t) => {
  const b = await loadBundle(t);

  for (const locale of ['zh', 'en'] as const) {
    const html = b.renderToStaticMarkup(
      b.createElement(b.NewDemandCards, {
        locale,
        activeCwd: '/ws/demo',
        renderPrompt: (id: any, vars?: any) => renderPrompt(locale, id, vars),
        onDeliverPrompt: async () => ({ ok: true, via: 'new-session' }),
        onClose: () => {},
      }),
    );

    assert.ok(html.includes('data-testid="new-demand-panel"'));
    assert.ok(html.includes('data-testid="demand-dual-grid"'));
    assert.ok(html.includes('data-testid="demand-card-explore"'));
    assert.ok(html.includes('data-testid="demand-card-implement"'));
    assert.ok(html.includes('data-testid="demand-card-bug"'));
    assert.ok(html.includes('data-testid="new-demand-textarea"'));
    assert.ok(html.includes('data-testid="demand-dispatch-btn"'));
    assert.ok(html.includes('data-testid="demand-dispatch-caret"'));
    assert.ok(html.includes('aria-haspopup="menu"'));

    // Title-only .ms-demand-name (NO command badge inside .ms-demand-name)
    const names = [...html.matchAll(/<span class="ms-demand-name">([^<]+)<\/span>/g)].map((m) => m[1]);
    assert.equal(names.length, 2, 'exactly 2 dual-card titles');
    for (const name of names) {
      assert.equal(name.includes('/'), false, `title "${name}" must not carry a slash command badge`);
    }
    assert.deepEqual(names, locale === 'zh' ? ['探索流程', '实施流程'] : ['Explore Flow', 'Implement Flow']);

    // Chain steps & lead tokens
    assert.ok(html.includes('<span class="ms-chain-step"><span class="ms-chain-token is-lead">/wayfinder</span>'));
    assert.ok(html.includes('<span class="ms-chain-step"><span class="ms-chain-token is-lead">/grill-with-docs</span>'));
    assert.ok(html.includes('<span class="ms-chain-token">/to-spec</span>'));
    assert.ok(html.includes('<span class="ms-chain-token">/to-tickets</span>'));

    // Secondary bug link & primary button label
    assert.ok(html.includes(locale === 'zh' ? '或：报告 BUG 缺陷' : 'Or: Report a BUG'));
    assert.ok(html.includes(locale === 'zh' ? '开始探索' : 'Start Explore'));
  }
});

test('QuickSkillFloat lists all 27 bundled skills from matt-skills.ts in zh & en and filters by name/summary', async (t) => {
  const b = await loadBundle(t);
  assert.equal(SKILLS.length, 27, 'matt-skills.ts must declare 27 bundled skills');

  for (const locale of ['zh', 'en'] as const) {
    const trFn = (key: string) => tr(locale, key);
    const all = b.filterQuickSkills('', trFn);
    assert.equal(all.length, 27, `all 27 skills returned in ${locale}`);
    for (const skill of SKILLS) {
      const hit = all.find((x) => x.name === skill.name);
      assert.ok(hit, `skill ${skill.name} present`);
      assert.equal(hit.command, `/${skill.name}`);
      assert.ok(hit.summary && hit.summary !== `skilldesc.${skill.name}`, `skill ${skill.name} has localized ${locale} summary`);
    }

    // Filter by command prefix & by keyword
    const byCmd = b.filterQuickSkills('/wayfinder', trFn);
    assert.equal(byCmd.length, 1);
    assert.equal(byCmd[0]?.command, '/wayfinder');

    const byName = b.filterQuickSkills('code-review', trFn);
    assert.ok(byName.some((x) => x.name === 'code-review'));

    // SSR renders all 27 items with combobox + listbox semantics, 1-row doc button & footer sync link (FS-05)
    const html = b.renderToStaticMarkup(
      b.createElement(b.QuickSkillFloat, {
        locale,
        tr: trFn,
        onSelectSkill: () => {},
        onClose: () => {},
        onOpenSkillSync: () => {},
      }),
    );
    assert.ok(html.includes('data-testid="quick-skill-float"'));
    assert.ok(html.includes('data-testid="quick-skill-filter-input"'));
    assert.ok(html.includes('data-testid="quick-skill-count"'));
    assert.ok(html.includes('data-testid="quick-skill-footer"'));
    assert.ok(html.includes('data-testid="quick-skill-open-sync-btn"'));
    assert.ok(html.includes('data-testid="quick-skill-doc-wayfinder"'));
    assert.ok(html.includes('role="combobox"'));
    assert.ok(html.includes('role="listbox"'));
    const items = [...html.matchAll(/data-testid="quick-skill-item-([^"]+)"/g)].map((m) => m[1]);
    assert.equal(items.length, 27, `SSR must render all 27 skills in ${locale}`);
    assert.deepEqual(items, SKILLS.map((s) => s.name));
  }
});

test('FS-01/FS-02/FS-03/FS-05/FS-06/FS-20: AppShell renders 3-Tab, 4-item topbar, non-hiding QuickSkillFloat, WorkspaceDispatchPresetPopover & gear dot priority', async (t) => {
  const b = await loadBundle(t);

  // Gear dot priority: danger > warning (env) > warning (skills) > info (hermes) > null
  assert.deepEqual(
    b.computeGearDotStatus({ connectionStatus: 'disconnected', syncState: 'idle', checks: null, onboardingState: null, agentSkillReadiness: null }),
    { tone: 'danger', defaultSection: 'env' },
  );
  assert.deepEqual(
    b.computeGearDotStatus({ connectionStatus: 'connected', syncState: 'idle', checks: { items: [], passed: 2, total: 2 }, onboardingState: null, agentSkillReadiness: { status: 'needs-sync' } }),
    { tone: 'warning', defaultSection: 'skills' },
  );
  assert.deepEqual(
    b.computeGearDotStatus({ connectionStatus: 'connected', syncState: 'idle', checks: { items: [], passed: 2, total: 2 }, onboardingState: null, agentSkillReadiness: { status: 'manual-config' } }),
    { tone: 'info', defaultSection: 'skills' },
  );
  assert.deepEqual(
    b.computeGearDotStatus({ connectionStatus: 'connected', syncState: 'loading', checks: null, onboardingState: null, agentSkillReadiness: null }),
    { tone: null, defaultSection: 'env' },
  );

  // buildLiveTicketRuntimeMap fuses WorkRoute + Orchestration with gate > blocked > waiting > working
  const runtimeMap = b.buildLiveTicketRuntimeMap(
    {
      tickets: [
        { ticketKey: '86', state: 'working', live: true, terminalIds: ['t-1'], workspaceIds: ['ws-1'] },
        { ticketKey: '88', state: 'waiting', live: true, sessionKind: 'chat', chatRef: 'chat-1' },
      ],
    },
    {
      available: true,
      runs: [
        {
          runId: 'run-1',
          coordinatorWorkspaceId: 'ws-coord',
          tasks: [{ id: 'task-86', title: 'Flow-2', status: 'blocked', ticketKey: '86' }],
          gates: [{ id: 'gate-1', taskId: 'task-86', runId: 'run-1', status: 'pending', question: 'Proceed?' }],
          workers: [],
        },
      ],
    },
  );
  assert.equal(runtimeMap.get('86')?.state, 'gate');
  assert.equal(runtimeMap.get('88')?.state, 'waiting');

  // AppShell with quickSkillOpen=true MUST NOT hide .orca-tab-host (FS-05)
  const store = b.createClientStore({ initialTab: 'board', initialQuickSkillOpen: true, initialHostLocale: 'en' });
  store.setActiveWorkspace('/ws/demo', 'follow', 1);
  store.setWorkRoute({
    at: Date.now(),
    workspaceId: 'ws-1',
    workspaceName: 'demo',
    rootKey: 'root-1',
    liveStatusAvailable: true,
    tickets: [{ ticketKey: '86', state: 'blocked', presence: 'live', live: true, lastActivityAt: Date.now(), workspaceIds: ['ws-1'], terminalIds: ['t-1'], sessionLabels: [], sources: [], correlated: false }],
    counts: { blocked: 1, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 1, idleTerminals: 0 },
    idleTerminals: [],
  });
  const stub = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => ({ ok: true, data: {} })) });
  const shellHtml = b.renderToStaticMarkup(
    b.createElement(b.AppShell, {
      store,
      api: stub,
      rpc: stub,
      host: { initWorkspaces: async () => [], subscribeWorkspaceChanges: () => () => {}, openFile: () => false, openExternal: () => false, dispose: () => {} },
      sync: { setContainerElement: () => {}, switchWorkspace: async () => {}, syncToHostWorkspace: async () => {}, refreshCurrent: async () => {}, updatePref: async () => true, removePref: async () => true },
    }),
  );

  // 3-Tab English workbench
  assert.deepEqual([...shellHtml.matchAll(/data-tab-id="([^"]+)"/g)].map((m) => m[1]), ['board', 'map-v2', 'workroute']);
  assert.ok(shellHtml.includes('data-testid="tab-count-workroute"'));
  assert.ok(shellHtml.includes('data-urgency="danger"'));
  // 4-item topbar & zero legacy overflow/prefs popover
  for (const id of ['workspace-switcher-trigger', 'workspace-preset-trigger', 'quick-skill-trigger-btn', 'env-settings-trigger-btn']) {
    assert.ok(shellHtml.includes(`data-testid="${id}"`), `missing topbar item ${id}`);
  }
  for (const dead of ['topbar-more-trigger', 'prefs-popover', 'follow-toggle', 'sync-status-badge']) {
    assert.equal(shellHtml.includes(`data-testid="${dead}"`), false, `dead element ${dead} must be removed`);
  }
  // QuickSkillFloat mounted in overlay slot AND .orca-tab-host is NOT hidden!
  assert.ok(shellHtml.includes('class="ms-quick-skill-overlay"'));
  assert.ok(shellHtml.includes('data-testid="quick-skill-float"'));
  assert.ok(shellHtml.includes('class="orca-tab-host"') && !/<div class="orca-tab-host" hidden/.test(shellHtml), 'QuickSkillFloat must NOT hide .orca-tab-host');

  // WorkspaceDispatchPresetPopover SSR (FS-06)
  const presetHtml = b.renderToStaticMarkup(
    b.createElement(b.WorkspaceDispatchPresetPopover, {
      open: true,
      locale: 'zh',
      workspaceName: 'deck-86',
      isGitProject: true,
      override: { workspacePath: '/ws/demo', agent: 'codex', launchSurface: 'chat', updatedAt: 1 },
      globalDefaults: { agent: 'claude', launchSurface: 'auto', defaultMode: 'auto', autoFocus: true },
      agentCatalog: { available: true, agents: [{ id: 'claude', name: 'Claude', isDefault: true }, { id: 'codex', name: 'Codex', isDefault: false }], selectedAgent: 'codex', models: [] },
      onSaveOverride: async () => {},
      onResetAll: async () => {},
      onOpenGlobalSettings: () => {},
      onClose: () => {},
    }),
  );
  for (const id of ['workspace-preset-popover', 'workspace-preset-reset-all', 'workspace-preset-agent', 'workspace-preset-surface', 'workspace-preset-mode', 'workspace-preset-more', 'workspace-preset-autofocus', 'workspace-preset-basebranch', 'workspace-preset-open-global']) {
    assert.ok(presetHtml.includes(`data-testid="${id}"`), `missing preset control ${id}`);
  }
  assert.ok(presetHtml.includes('data-has-override="true"'));
  assert.ok(!/\bT[124]\b|\bT3[abc]\b/.test(presetHtml), 'preset popover must not leak T1-T4 transport codes');
});

test('mountOrcaPanel opens NewDemandCards on new-demand and QuickSkillFloat on skill-quick-pick (cold-start & live deck.navigate)', async (t) => {
  const b = await loadBundle(t);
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

  const makeEnv = (pendingNavigationIntent?: unknown) => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const listeners = new Map<string, Set<(p: unknown) => void>>();
    const orca = {
      locale: 'zh',
      on: () => ({ dispose: () => {} }),
      shell: { openExternal: async () => true },
      plugin: {
        on: (ev: string, fn: (p: unknown) => void) => {
          const set = listeners.get(ev) ?? new Set();
          set.add(fn);
          listeners.set(ev, set);
          return { dispose: () => set.delete(fn) };
        },
        request: async (name: string, input: unknown) => {
          calls.push({ name, input });
          if (name === 'deck.bootstrap') {
            return {
              workspaces: [{ path: '/ws/demo' }],
              focusedCwd: '/ws/demo',
              ...(pendingNavigationIntent ? { pendingNavigationIntent } : {}),
            };
          }
          if (name === 'deck.intent.ack') return { acked: true, id: (input as { id: string }).id };
          if (name === 'deck.workspace.list') return { ok: true, data: { workspaces: [] } };
          return { ok: false, error: { code: 'internal', message: 'stub' } };
        },
      },
    };
    const root = { render: () => {}, unmount: () => {} };
    const emit = (ev: string, payload: unknown) => {
      for (const fn of Array.from(listeners.get(ev) ?? [])) fn(payload);
    };
    return { orca, root, calls, emit };
  };

  // Cold-start new-demand
  const env1 = makeEnv({ id: 'boot-nd', view: 'new-demand', expiresAt: Date.now() + 15_000 });
  const app1 = await b.mountOrcaPanel(env1.orca, env1.root);
  t.after(() => app1.dispose());
  assert.equal(app1.store.getState().view.activeTab, 'board');
  assert.equal(app1.store.getState().view.newDemandOpen, true);
  assert.equal(app1.store.getState().view.quickSkillOpen, false);

  // Live deck.navigate skill-quick-pick -> opens QuickSkillFloat and acks
  env1.emit('deck.navigate', { id: 'nav-qs-1', view: 'skill-quick-pick', expiresAt: Date.now() + 15_000 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(app1.store.getState().view.quickSkillOpen, true);
  assert.ok(env1.calls.some((c) => c.name === 'deck.intent.ack' && (c.input as { id?: string })?.id === 'nav-qs-1'));

  // Live deck.navigate new-demand -> closes QuickSkillFloat & EnvSettingsView, switches to board, opens NewDemandCards, and acks
  app1.store.setEnvSettingsSection('skills');
  app1.store.setNewDemandOpen(false);
  env1.emit('deck.navigate', { id: 'nav-nd-2', view: 'new-demand', expiresAt: Date.now() + 15_000 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(app1.store.getState().view.activeTab, 'board');
  assert.equal(app1.store.getState().view.envSettingsSection, null);
  assert.equal(app1.store.getState().view.newDemandOpen, true);
  assert.equal(app1.store.getState().view.quickSkillOpen, false);
  assert.ok(env1.calls.some((c) => c.name === 'deck.intent.ack' && (c.input as { id?: string })?.id === 'nav-nd-2'));

  // Cold-start skill-quick-pick
  const env2 = makeEnv({ id: 'boot-qs', view: 'skill-quick-pick', expiresAt: Date.now() + 15_000 });
  const app2 = await b.mountOrcaPanel(env2.orca, env2.root);
  t.after(() => app2.dispose());
  assert.equal(app2.store.getState().view.quickSkillOpen, true);
});
