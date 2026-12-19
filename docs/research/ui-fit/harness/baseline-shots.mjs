#!/usr/bin/env node
// Screenshot baseline for the Orca MattPocock Deck panel (map #39, before-evidence for the UI-fit review).
// Derived from packages/mattpocock-deck/tests/browser-harness.mjs: the real panel bundle runs in a real
// browser over the same fake Orca frame bridge and 66,560-byte gateway, behind which the real core bundle and
// RPC router run on an isolated /tmp data directory with a temporary Markdown workspace. Differences:
//   * the 22 --orca-* variables carry the REAL Orca host values (light and dark) instead of the harness's
//     GitHub-like stand-in palette, and width 600 is added to 320 / 380 / 460;
//   * the gateway can hold (delay) or fail the answers of named RPC routes, and the fake host can fail a
//     capability call, so loading / error / offline states are staged by the real code paths;
//   * every matrix cell is one PNG named <surface>--<state>--w<width>--<theme>.png plus a manifest.json row;
//   * `--lang en` (UI-fit 4-A2a) switches the copy to English for the same cell list: the panel's own language
//     preference is seeded into the harness data dir, the fake host locale follows, and the driver asserts
//     English tab labels before every capture (a failed assertion stops the run) and records a per-cell
//     `textAudit` (controls whose Latin copy clips or bursts, scrollWidth > clientWidth);
//   * `prefs-popover--content--w{320,380}--{light,dark}` (UI-fit 4-A2b, S-33) is the one cell added after the
//     before-baseline; its other states are not recorded so the n/a set stays comparable.
//
//   node packages/mattpocock-deck/tests/baseline-shots.mjs [--browser ego-browser] [--only <substr>[,<substr>…]]
//        [--widths 320,380] [--themes light] [--lang en]
//
// Nothing here talks to the real Orca app: no `orca plugin …` command, no real window, no approval dialog.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '../..');
const PLUGIN_ROOT = path.resolve(REPO_ROOT, 'plugins/mattpocock-deck');
const PANEL_DIR = path.join(PLUGIN_ROOT, 'panel');
const BASE = process.env.MPD_BASELINE_DIR || '/tmp/orca-deck-ui/baseline';
const FRAME_LIMIT_BYTES = 66_560;
const WIDTHS = [320, 380, 460, 600];
const THEMES = ['light', 'dark'];
const VIEWPORT_HEIGHT = 760;
const DEVICE_SCALE_FACTOR = 2;
// UI-fit 4-A2a (`--lang en`, spec 8.2 step 6): the copy language only — the cell list does not change.
// The panel takes its language from its own shared preference (`matt-deck:locale` in ui-prefs.json, applied by
// sync-controller.ts after `deck.prefs.get`); the host's `orca.locale` is only the boot fallback (main.tsx:428).
// So `--lang en` seeds the preference into the harness data dir (buildHarness), switches the fake host locale,
// and the driver asserts English copy in the DOM before every capture (assertEnglish); a failed assertion stops
// the run instead of handing over "English" cells that are still Chinese.
const LOCALE = process.argv.includes('--lang') && process.argv[process.argv.indexOf('--lang') + 1] === 'en' ? 'en' : 'zh';
const SHOTS_DIR = path.join(BASE, 'shots');
const MANIFEST_PATH = path.join(BASE, 'manifest.json');
// One fixed run directory: the workspace path is rendered into the panel (worktree rows), so a random
// name would change the pixels. It is removed before every run.
const HARNESS_ROOT = path.join(BASE, 'run');
const FIXED_CREATED = '2026-01-01T00:00:00.000Z';
const FROZEN_STAMP_RE = /2026-01-01T00:\d{2}:00\.000Z/g;
// Animations, transitions and carets are frozen so two runs of the same state rasterise the same pixels.
const FREEZE_CSS =
  '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important;caret-color:transparent!important;-webkit-font-smoothing:antialiased!important}';
const LONG_BODY_BYTES = 72 * 1024;
const PANEL_FILES = ['index.html', 'app.css', 'app.js'];
const TABS = [
  { id: 'board', name: 'list', ready: '[data-testid="board-filters"]' },
  { id: 'map-v2', name: 'map', ready: '[data-testid="map-v2-root"]' },
  { id: 'skills', ready: '[data-testid="skills-list-view"]' },
  { id: 'checks', ready: '[data-testid="check-chain-section"]' },
  { id: 'settings', ready: '[data-testid="settings-subtab-bar"]' },
  { id: 'workroute', ready: '[data-testid="workroute-root"]' },
];
const STATIC_PATHS = PANEL_FILES.map((file) => (file === 'index.html' ? '/panel/index.html' : `/panel/${file}`));

// The 22 theme variables the Orca host writes into an HTML panel, with the real values (host-visual-language
// research note, section 2: light/dark values read from the host CSS; the host only writes a variable when it
// has a value). Radius is the host's 10 px base and the font stacks are the host's own.
const FONT_SANS = '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_MONO =
  '"SF Mono", SFMono-Regular, "Cascadia Mono", "Cascadia Code", Menlo, Consolas, "Liberation Mono", ui-monospace, "Microsoft YaHei", "Meiryo", "Malgun Gothic", monospace';
const ORCA_THEME_VARS = {
  light: {
    '--orca-background': '#fff', '--orca-foreground': '#0a0a0a', '--orca-card': '#fff', '--orca-card-foreground': '#0a0a0a',
    '--orca-popover': '#fff', '--orca-popover-foreground': '#0a0a0a', '--orca-primary': '#171717', '--orca-primary-foreground': '#fafafa',
    '--orca-secondary': '#f5f5f5', '--orca-secondary-foreground': '#171717', '--orca-muted': '#f5f5f5', '--orca-muted-foreground': '#696969',
    '--orca-accent': '#f5f5f5', '--orca-accent-foreground': '#171717', '--orca-destructive': '#e40014', '--orca-destructive-foreground': '#450a0a',
    '--orca-border': '#e5e5e5', '--orca-input': '#e5e5e5', '--orca-ring': '#a1a1a1', '--orca-radius': '.625rem',
    '--orca-font-sans': FONT_SANS, '--orca-font-mono': FONT_MONO,
  },
  dark: {
    '--orca-background': '#0a0a0a', '--orca-foreground': '#f0f0f0', '--orca-card': '#171717', '--orca-card-foreground': '#f0f0f0',
    '--orca-popover': '#171717', '--orca-popover-foreground': '#f0f0f0', '--orca-primary': '#e5e5e5', '--orca-primary-foreground': '#171717',
    '--orca-secondary': '#262626', '--orca-secondary-foreground': '#f0f0f0', '--orca-muted': '#262626', '--orca-muted-foreground': '#acacac',
    '--orca-accent': '#404040', '--orca-accent-foreground': '#f0f0f0', '--orca-destructive': '#ff6568', '--orca-destructive-foreground': '#fff',
    '--orca-border': '#ffffff12', '--orca-input': '#ffffff26', '--orca-ring': '#737373', '--orca-radius': '.625rem',
    '--orca-font-sans': FONT_SANS, '--orca-font-mono': FONT_MONO,
  },
};

const FAKE_ORCA_SOURCE = String.raw`
(() => {
  'use strict';
  const LIMIT = __LIMIT__;
  const THEMES = __THEMES__;
  const encoder = new TextEncoder();
  const probe = (window.__orcaProbe = {
    consoleErrors: [], consoleWarnings: [], pageErrors: [], rejections: [],
    calls: [], pending: 0, foreground: 0, opened: [], themeEvents: [], marks: Object.create(null),
    mark(label) { this.marks[label] = this.calls.length; },
    since(label) { return this.calls.slice(this.marks[label] || 0); },
  });

  const error = console.error.bind(console);
  const warn = console.warn.bind(console);
  console.error = (...args) => { probe.consoleErrors.push(args.map((one) => (one instanceof Error ? one.stack || one.message : String(one))).join(' ').slice(0, 600)); error(...args); };
  console.warn = (...args) => { probe.consoleWarnings.push(args.map(String).join(' ').slice(0, 300)); warn(...args); };
  window.addEventListener('error', (event) => probe.pageErrors.push(String((event && event.message) || 'error event without a message')));
  window.addEventListener('unhandledrejection', (event) => probe.rejections.push(String((event.reason && event.reason.stack) || event.reason)));

  const pluginListeners = new Map();
  const themeHandlers = new Set();

  // Orca gives the html element a light or dark class and the --orca-* variables, then updates both in place.
  let theme = '__INITIAL_THEME__';
  const paint = (next) => {
    const root = document.documentElement;
    if (!root) return false;
    root.classList.remove('light', 'dark');
    root.classList.add(next);
    const vars = THEMES[next] || {};
    for (const name of Object.keys(vars)) root.style.setProperty(name, vars[name]);
    return true;
  };
  if (!paint(theme)) document.addEventListener('readystatechange', () => paint(theme), { once: true });
  // The freeze stylesheet is the document's first style rule, so no element ever renders without it.
  const freeze = () => {
    const root = document.documentElement;
    if (!root) return false;
    const style = document.createElement('style');
    style.setAttribute('data-harness', 'freeze');
    style.textContent = __FREEZE_CSS__;
    root.appendChild(style);
    return true;
  };
  if (!freeze()) document.addEventListener('readystatechange', () => freeze(), { once: true });
  window.__orcaHost = {
    setTheme(next) {
      theme = next;
      paint(next);
      for (const handler of Array.from(themeHandlers)) {
        try {
          handler({ colorScheme: next });
          probe.themeEvents.push(next);
        } catch (err) {
          probe.pageErrors.push('theme handler: ' + (err && err.message));
        }
      }
    },
    theme: () => theme,
  };

  window.orca = {
    locale: '__LOCALE__',
    plugin: {
      request(name, input, options = {}) {
        const call = { name, reqBytes: encoder.encode(JSON.stringify({ id: 0, name, input })).length };
        probe.calls.push(call);
        // The sync loop polls several times a second; a poll is not activity and does not hold up the settle wait.
        call.background = name === 'deck.snapshot.changes' || name === 'deck.workspace.attention';
        if (!call.background) {
          probe.foreground += 1;
          probe.pending += 1;
        }
        const controller = new AbortController();
        const timer = options.timeoutMs ? setTimeout(() => { call.timedOut = true; controller.abort(); }, options.timeoutMs) : null;
        if (options.signal) {
          if (options.signal.aborted) controller.abort();
          else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
        }
        const settle = () => { if (!call.background) probe.pending -= 1; if (timer) clearTimeout(timer); };
        return fetch('/rpc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, input, timeoutMs: options.timeoutMs }),
          signal: controller.signal,
        }).then(
          async (response) => {
            const payload = await response.json();
            call.status = response.status;
            call.resBytes = encoder.encode(JSON.stringify({ id: 0, ok: payload.ok, result: payload.ok ? payload.result : undefined })).length;
            if (payload.result && payload.result.__deckChunked === true) call.chunked = { chunks: payload.result.chunks, bytes: payload.result.bytes };
            if (response.status === 413) {
              const tooLarge = new Error(payload.error.message);
              tooLarge.code = 'frame_too_large';
              throw tooLarge;
            }
            if (!payload.ok) {
              const failure = new Error(payload.error.message);
              failure.code = payload.error.code;
              throw failure;
            }
            return payload.result;
          },
          (err) => {
            if (call.timedOut) {
              const timeout = new Error(name + ' timed out');
              timeout.code = 'timeout';
              throw timeout;
            }
            throw err;
          },
        ).finally(settle);
      },
      on(event, handler) {
        add(pluginListeners, event, handler);
        return { dispose: () => remove(pluginListeners, event, handler) };
      },
    },
    on(event, handler) {
      if (event === 'theme') {
        themeHandlers.add(handler);
        return { dispose: () => themeHandlers.delete(handler) };
      }
      add(pluginListeners, event, handler);
      return { dispose: () => remove(pluginListeners, event, handler) };
    },
    shell: {
      openExternal(url) {
        probe.opened.push(url);
        return Promise.resolve(true);
      },
    },
  };

  function add(map, event, handler) {
    const set = map.get(event) || new Set();
    set.add(handler);
    map.set(event, set);
  }
  function remove(map, event, handler) {
    const set = map.get(event);
    if (set) set.delete(handler);
  }

  const events = new EventSource('/events');
  events.onmessage = (message) => {
    try {
      const { event, payload } = JSON.parse(message.data);
      for (const handler of Array.from(pluginListeners.get(event) || [])) {
        try {
          handler(payload);
        } catch (err) {
          probe.pageErrors.push(event + ' handler: ' + (err && err.message));
        }
      }
    } catch (err) {
      probe.pageErrors.push('bad event: ' + message.data);
    }
  };
})();
`;
function textOfBody(bytes) {
  const line = (n) => `- 第 ${n} 行：这是用于验证双向分片的离线演示正文，包含列表、中文引号“引号”、半角 "quote" 与反斜杠 C:\\tmp\\x。\n`;
  let text = 'LONG-START 正文开头标记\n';
  for (let n = 1; text.length < bytes; n += 1) text += line(n);
  return `${text}LONG-END 正文结尾标记`;
}

async function createDemoWorkspace(call, ws) {
  // A create answer echoes the body, so a long one comes back as a chunk envelope and is read piece by piece.
  const create = async (input) => {
    let result = await call('deck.tickets.create', { cwd: ws, ...input });
    if (result && result.__deckChunked === true) {
      let text = '';
      for (let index = 0; index < result.chunks; index += 1) text += (await call('deck.chunk.read', { id: result.id, index })).text;
      result = JSON.parse(text);
    }
    if (!result.ok) throw new Error(`fixture: tickets.create ${input.title} failed: ${JSON.stringify(result.error ?? result)}`);
    return { key: result.data.key, effort: result.data.ticket.effortId, type: result.data.ticket.type, title: input.title };
  };
  const map = await create({ kind: 'map', title: '探索地图：离线验收演示', body: '## Destination\n\n让面板在不连远端的情况下走完一遍验收。\n' });
  const child1 = await create({ kind: 'map-ticket', parentKey: map.key, effort: map.effort, label: 'wayfinder:task', title: '子票一：可接的基础工作' });
  const child2 = await create({ kind: 'map-ticket', parentKey: map.key, effort: map.effort, label: 'wayfinder:research', title: '子票二：被子票一阻塞', blockedBy: [child1.key] });
  await create({ kind: 'map-ticket', parentKey: map.key, effort: map.effort, label: 'wayfinder:prototype', title: '子票三：在办中', body: '认领人：demo-agent\n' });
  const spec = await create({ kind: 'spec', title: '规格：离线验收规格' });
  const bug = await create({ kind: 'bug', title: '缺陷：一键动作入口', body: '用于 T4 送达确认流的小工单。' });
  const long = await create({ kind: 'issue', title: '长正文工单：超过 70 KiB', body: textOfBody(LONG_BODY_BYTES) });
  const dense = await create({ kind: 'issue', title: '引号密集工单：CSV 正文', body: '"a","b","c","d","e","f","g","h"\n'.repeat(2400) });
  const jsonl = await create({ kind: 'issue', title: '引号密集工单：JSON 行正文', body: '{"id":"123","title":"a \\"quoted\\" title","path":"C:\\\\tmp\\\\x"}\n'.repeat(860) });
  return { map, children: [child1, child2], spec, bug, long, dense, jsonl };
}

/**
 * Rewrites the three per-run values the engine reads from every ticket file: the idempotency key becomes a
 * constant derived from the file's path, every ISO timestamp inside a DSH comment line becomes a frozen stamp,
 * and the file's mtime is set explicitly. Stamps must not collapse to one value: pages sort by `createdAt`
 * and the list by `updatedAt` (which is the file mtime), and ties fall back to directory order, which is not
 * stable between runs. Each file therefore keeps its creation RANK, expressed as FIXED_CREATED plus one minute
 * per earlier file, in both the DSH-CREATED stamp and the mtime; a file without a stamp keeps its old mtime.
 * Must run before the snapshot refresh so the engine indexes the rewritten text.
 */
async function freezeFixtureFiles(ws) {
  const slug = (rel) => rel.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '-');
  const STAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/;
  const entries = await fs.readdir(ws, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const file = path.join(entry.parentPath, entry.name);
    const text = await fs.readFile(file, 'utf8');
    const created = text.split('\n').find((line) => line.includes('DSH-CREATED'));
    const at = created ? Date.parse((created.match(STAMP_RE) || [])[0] ?? '') : Number.NaN;
    files.push({ file, rel: path.relative(ws, file), text, at, stamped: Number.isFinite(at), mtimeMs: Math.floor((await fs.stat(file)).mtimeMs) });
  }
  // Stamped files oldest first (ties by path), then the unstamped ones.
  files.sort((a, b) => (Number(b.stamped) - Number(a.stamped)) || (a.at - b.at) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const rewritten = [];
  let rank = 0;
  for (const item of files) {
    const at = item.stamped ? Date.parse(FIXED_CREATED) + rank++ * 60_000 : item.mtimeMs;
    const frozen = new Date(at).toISOString();
    const after = item.text
      .split('\n')
      .map((line) => (line.includes('DSH-')
        ? line
          .replace(/(DSH-IDEMPOTENCY-KEY:)\s*[^\s>]+/, `$1 deck-harness-${slug(item.rel)}`)
          .replace(STAMP_RE, frozen)
        : line))
      .join('\n');
    if (after !== item.text) {
      await fs.writeFile(item.file, after);
      rewritten.push(item.rel);
    }
    // Whole milliseconds only: the engine renders the mtime through toISOString().
    await fs.utimes(item.file, at / 1000, at / 1000);
  }
  return rewritten;
}
async function buildHarness(root) {
  // macOS /tmp is a symlink to /private/tmp: the core reports the focused cwd by its real path, so every
  // workspace path handed to it must be real too, or the WorkRoute scope lookup silently misses the tickets.
  root = await fs.realpath(root);
  const dataDir = path.join(root, 'data');
  const realHome = path.join(root, 'home');
  const ws = path.join(root, 'demo-deck');
  await fs.mkdir(dataDir);
  await fs.mkdir(realHome);
  await fs.mkdir(ws);
  // UI-fit 4-A2a: with `--lang en` the panel's own language preference is seeded before the core boots (the
  // shared prefs store reads ui-prefs.json from disk on every getAll(), sync-controller.ts applies it).
  if (LOCALE === 'en') await fs.writeFile(path.join(dataDir, 'ui-prefs.json'), `${JSON.stringify({ 'matt-deck:locale': 'en' }, null, 2)}\n`);
  // Read by the plugin sources if they ever consult the environment; the values are also passed explicitly.
  Object.assign(process.env, { ORCA_MPD_DATA_DIR: dataDir, ORCA_MPD_REAL_HOME: realHome, ORCA_MPD_DISABLE_OS_OPEN: '1', ORCA_MPD_DISABLE_IPC: '1' });

  const load = (file) => import(pathToFileURL(path.join(PLUGIN_ROOT, 'src', file)).href);
  const [
    { loadDeckCoreModule },
    { createWorkspaceSync },
    { createRpcChunkStore },
    { createInFlightTracker, registerDeckRpcHandlers },
    { createDeliveryTracker },
    { createWorkRouteRuntime },
    { createNavigationIntentController },
    { createEnvHintController, syncStatusBar },
  ] = await Promise.all([
    load('core-facade.ts'),
    load('workspace-sync.ts'),
    load('rpc-chunk.ts'),
    load('rpc-router.ts'),
    load('delivery.ts'),
    load('work-route-runtime.ts'),
    load('navigation-intent.ts'),
    load('status-bar.ts'),
  ]);

  const state = {
    net: [], rpc: [], oversize: [], posts: [], hostCalls: [], logs: [], deliverSends: [], cliCalls: [], statusBar: {},
  };
  let relayMode = 'ok';
  let worktreeCreateMode = 'ok';
  let worktreeSeq = 0;
  let bootstrapFailMessage = null;
  // Baseline-only gateway rules: `hold` keeps the answer of a route back until it is released (loading states),
  // `fail` answers with an error (error states). Both act on the real route after the real handler ran, so the
  // panel sees exactly what it would see from a slow or failing worker.
  const gateRules = new Map(); // route name -> { hold: boolean, fail: number | 'always' }
  const heldAnswers = []; // { route, entry, respond }
  const hostFailures = new Map(); // host capability name -> remaining failures (Infinity = until cleared)
  const workspace = { id: 'ws-demo', kind: 'folder', name: 'demo-deck', projectId: 'proj-demo', path: ws, branch: null, hostId: 'local' };
  const deletedWtPath = path.join(root, 'ticket-103-removed');
  await fs.mkdir(deletedWtPath, { recursive: true });
  // A second, empty Markdown workspace: no tickets, no maps, no sessions (empty states).
  const emptyWs = path.join(root, 'empty-deck');
  await fs.mkdir(emptyWs, { recursive: true });
  const emptyWorkspace = { id: 'ws-empty', kind: 'folder', name: 'empty-deck', projectId: 'proj-empty', path: emptyWs, branch: null, hostId: 'local' };
  let hostWorkspaces = [
    workspace,
    emptyWorkspace,
    { id: 'ws-wt-del', kind: 'worktree', name: 'ticket-103-removed', projectId: 'proj-demo', path: deletedWtPath, branch: 'ticket-103-removed', hostId: 'local' },
  ];
  let agentsByWorkspace = {
    'ws-demo': [
      { terminalId: 'term-wr-live', title: 'Claude Live #101', agent: 'claude', state: 'working', stateStartedAt: Date.now() - 2000, sessionId: 'sid-wr-live' },
      { terminalId: 'term-wr-wait', title: 'Codex Wait #100', agent: 'codex', state: 'waiting', stateStartedAt: Date.now() - 3000, sessionId: 'sid-wr-wait' },
    ],
    'ws-empty': [],
    'ws-wt-del': [],
  };
  const orca = {
    host: {
      has: (name) => ['workspace.list', 'workspace.readContext', 'workspace.open', 'workspace.create', 'terminal.list', 'terminal.focus', 'agents.list', 'agent.launch', 'terminal.sendText', 'statusBar.update'].includes(name),
      call: async (name, input) => {
        state.hostCalls.push({ name, input });
        const failuresLeft = hostFailures.get(name) ?? 0;
        if (failuresLeft > 0) {
          if (failuresLeft !== Infinity) hostFailures.set(name, failuresLeft - 1);
          throw new Error(`simulated host failure: ${name}`);
        }
        switch (name) {
          case 'workspace.list': return { workspaces: hostWorkspaces, truncated: false };
          case 'workspace.readContext': {
            const wanted = String(input?.workspaceId || input?.cwd || input?.path || workspace.id);
            const found = hostWorkspaces.find((one) => one.id === wanted || one.path === wanted) ?? workspace;
            return { workspaceId: found.id, branch: found.branch ?? '', displayName: found.name, terminals: [{ id: 'term-1', title: 'zsh' }] };
          }
          case 'workspace.open': return { opened: true };
          case 'workspace.create': {
            if (worktreeCreateMode === 'setup-decision' && input?.setup !== 'skip') {
              throw Object.assign(new Error("this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"), { code: 'action_failed' });
            }
            const wtName = String(input?.name || `ticket-wt-${++worktreeSeq}`);
            const wtId = `identity:wt-created-${++worktreeSeq}`;
            const wtDir = path.join(root, `wt-dir-${worktreeSeq}`);
            await fs.mkdir(wtDir, { recursive: true });
            hostWorkspaces = [
              ...hostWorkspaces,
              { id: wtId, kind: 'worktree', name: wtName, projectId: input?.projectId ?? 'proj-demo', path: wtDir, branch: wtName, hostId: 'local' },
            ];
            return { workspaceId: wtId, terminalId: `term-${wtId}` };
          }
          case 'terminal.list': return { terminals: [{ id: 'term-1', title: 'zsh' }], truncated: false };
          case 'agents.list': return { agents: agentsByWorkspace[input?.workspaceId] ?? [] };
          case 'statusBar.update':
            if (input?.id) state.statusBar[input.id] = { ...input };
            return { ok: true };
          // Recorders only: nothing is launched and no terminal exists.
          case 'agent.launch': return { terminalId: 'term-launched' };
          case 'terminal.sendText': return { accepted: true };
          case 'terminal.focus': return { focused: true };
          default: throw new Error(`host method not faked: ${name}`);
        }
      },
    },
    settings: { get: async () => ({}) },
    panels: {
      handle: (name, handler) => {
        handlers.set(name, handler);
        return { dispose: () => handlers.delete(name) };
      },
      post: (event, payload) => {
        state.posts.push({ event, payload });
        for (const stream of streams) stream.write(`data: ${JSON.stringify({ event, payload })}\n\n`);
      },
    },
    log: (message) => state.logs.push(message),
  };
  const handlers = new Map();
  const streams = new Set();

  const core = await loadDeckCoreModule();
  const runtime = await core.createDeckCoreRuntime({
    pluginRoot: PLUGIN_ROOT,
    dataDir,
    pluginVersion: '0.2.0',
    disableIpc: true,
    stderrWrite: (line) => state.logs.push(`[core] ${line.trimEnd()}`),
    openPath: async () => ({ ok: false, error: 'opening is disabled in the harness' }),
    openLogDir: async () => ({ opened: false }),
  });
  const workspaceSync = createWorkspaceSync({ orca, dataDir, log: (message) => state.logs.push(message) });
  const chunkStore = createRpcChunkStore();
  const inFlight = createInFlightTracker();
  const deliveryTracker = createDeliveryTracker();
  let refreshStatusBar = async () => {};
  const envHint = createEnvHintController(() => { void refreshStatusBar(); });
  const navigationIntent = createNavigationIntentController({ orca, onHintChange: () => { void refreshStatusBar(); } });
  const workRouteRuntime = createWorkRouteRuntime({
    orca,
    engine: runtime.workRoute,
    workspaceSync,
    refreshStatusBar: () => refreshStatusBar(),
    setEnvHint: (reason, durationMs) => envHint.set(reason, durationMs),
    statusDebounceMs: 30,
    hookDebounceMs: 30,
  });
  refreshStatusBar = async () => {
    const wrSnap = await workRouteRuntime.getSnapshot().catch(() => null);
    await syncStatusBar(
      orca,
      { cwd: ws, workspaceName: workspace.name, backendId: 'markdown', ready: 1, bugs: 1, diagnostics: 0, checksPassed: 1, checksTotal: 1, degraded: false },
      'zh',
      {
        workRoute: wrSnap,
        focusedWorkspaceId: workspace.id,
        envHint: envHint.current('zh'),
        workRouteHint: navigationIntent.currentHint('zh'),
      },
    );
  };
  const deliveryOptions = { workspaces: [workspace], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: false, defaultAutoFocus: true };
  const cliDeps = {
    platform: 'darwin',
    resolveCli: async () => '/fake/bin/orca',
    execFile: async (file, args, options) => {
      state.cliCalls.push({ file, args: [...args], options: { shell: options.shell, timeout: options.timeout } });
      if (relayMode === 'fail') {
        throw Object.assign(new Error('simulated relay exit 1'), { code: 1, stderr: 'simulated relay error' });
      }
      return { stdout: JSON.stringify({ ok: true, terminalId: args[args.indexOf('--terminal') + 1] ?? '' }), stderr: '' };
    },
  };
  let onboardingIpcReady = false;
  const disposables = registerDeckRpcHandlers({
    orca, inFlight, core, runtime, workspaceSync, workRouteRuntime, navigationIntent, deliveryTracker, chunkStore, dataDir,
    pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0', coreVersion: 'harness', realHomeDir: realHome,
    log: (message) => state.logs.push(message),
    readDeliveryOptions: async () => deliveryOptions,
    refreshStatusBar,
    cliDeps,
    onboardingOverrides: {
      isIpcReady: () => onboardingIpcReady,
      probeBackendCli: async (id) => ({
        id,
        available: id === 'github',
        cliStatus: id === 'github' ? 'ready' : id === 'gitea' ? 'needs-login' : 'not-installed',
      }),
    },
  });
  const call = (name, input) => handlers.get(name)(input, { panel: { id: 'deck' } });
  await call('deck.workspace.selectBackend', { cwd: ws, backendId: 'markdown' });
  await call('deck.workspace.selectBackend', { cwd: emptyWs, backendId: 'markdown' });
  const fixture = await createDemoWorkspace(call, ws);
  state.frozenFiles = await freezeFixtureFiles(ws);
  await call('deck.snapshot.refresh', { cwd: ws, force: true });
  await workspaceSync.refreshFromHost();
  await workRouteRuntime.syncAndReconcile();
  // Seed WorkRoute entries: live working (#101), live waiting (#100), exited (#102), and worktree-deleted (#103)
  runtime.workRoute.bind({ ticketKey: '100', terminalId: 'term-wr-wait', workspaceId: workspace.id, agent: 'codex', title: '等待回复的工单', source: 'runtime-bind' });
  runtime.workRoute.bind({ ticketKey: '101', terminalId: 'term-wr-live', workspaceId: workspace.id, agent: 'claude', title: '正在运行的工单', source: 'runtime-bind' });
  runtime.workRoute.bind({ ticketKey: '102', terminalId: 'term-wr-exited', workspaceId: workspace.id, agent: 'claude', title: '已退出会话的工单', source: 'runtime-bind' });
  await runtime.workRoute.flushBindings();
  // Stale row on demand: removing the ticket-103-removed worktree turns #103 into worktree-deleted / stale,
  // but it also makes the engine report liveStatusAvailable:false for the whole scope (one workspace can no
  // longer be polled), so the baseline stages it only for the `stale` cells via /__harness/workroute stageStale.
  let staleStaged = false;
  const stageStale = async () => {
    if (staleStaged) return false;
    staleStaged = true;
    hostWorkspaces = hostWorkspaces.filter((w) => w.id !== 'ws-wt-del');
    workRouteRuntime.handleWorkspaceRemoved({ workspaceId: 'ws-wt-del', workspaceListId: 'ws-wt-del', kind: 'worktree', path: deletedWtPath });
    await workspaceSync.refreshFromHost();
    await workRouteRuntime.reconcileScope(ws);
    await refreshStatusBar();
    return true;
  };
  await refreshStatusBar();
  // The onboarding card is dismissed the way its 稍后引导 button does it (deck.onboarding.dismiss), so the page
  // states are comparable with each other; the onboarding group brings the card back with resetStage1.
  await call('deck.onboarding.dismiss', { cwd: ws, dismiss: true });

  const panelFiles = new Map(await Promise.all(PANEL_FILES.map(async (file) => [file, await fs.readFile(path.join(PANEL_DIR, file))])));

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((err) => {
      state.logs.push(`[gateway] ${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: { code: 'internal', message: err.message } }));
      } else {
        res.end();
      }
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const staticFile = PANEL_FILES.find((file) => (file === 'index.html' ? url.pathname === '/panel/index.html' : url.pathname === `/panel/${file}`));
    if (staticFile) {
      // Read before the headers go out, so a missing file is a logged 404 rather than a crash.
      state.net.push({ path: url.pathname, status: 200 });
      res.writeHead(200, { 'Content-Type': staticFile.endsWith('.js') ? 'text/javascript; charset=utf-8' : staticFile.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(panelFiles.get(staticFile));
      return;
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (url.pathname === '/rpc' && req.method === 'POST') return handleRpc(req, res);
    if (url.pathname === '/__harness/state' && req.method === 'GET') return json(res, 200, harnessState());
    if (url.pathname === '/__harness/exists' && req.method === 'POST') {
      const { target } = JSON.parse(await readBody(req));
      const inside = path.resolve(target).startsWith(root);
      return json(res, 200, { exists: inside && existsSync(target) });
    }
    if (url.pathname === '/__harness/touch' && req.method === 'POST') {
      // Skill-state fixtures for the managed installer (ticket #14). Everything stays under the isolated harness root:
      // the installed copy lives in realHome/.claude/skills, a symlink's victim in <root>/outside-<skill>.
      const { action, skill } = JSON.parse(await readBody(req));
      if (typeof skill !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill)) return json(res, 400, { ok: false, error: 'bad skill' });
      const skillsDir = path.join(realHome, '.claude', 'skills');
      const skillDir = path.join(skillsDir, skill);
      const manifestPath = path.join(skillsDir, '.matt-deck-skills.json');
      const readJson = async (file) => (existsSync(file) ? JSON.parse(await fs.readFile(file, 'utf8')) : null);
      const digest = async (file) => (existsSync(file) ? createHash('sha256').update(await fs.readFile(file)).digest('hex') : null);
      if (action === 'modify') {
        await fs.writeFile(path.join(skillDir, 'SKILL.md'), '# local edit\n');
        return json(res, 200, { ok: true });
      }
      if (action === 'age') {
        // A tree an older bundle could have written: a different SKILL.md, no other files, and a manifest entry that
        // records exactly that tree under an older skillsVersion. That is "outdated" (version lag), not "conflict".
        const { hashTree } = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'src', 'skill-installer.ts')).href);
        await fs.rm(skillDir, { recursive: true, force: true });
        await fs.mkdir(skillDir, { recursive: true });
        await fs.writeFile(path.join(skillDir, 'SKILL.md'), `# ${skill} (v0.0.1)\n`);
        const tree = await hashTree(skillDir);
        const manifest = await readJson(manifestPath);
        manifest.skillsVersion = 'v0.0.1';
        manifest.skills[skill] = { treeSha256: tree.treeSha256, fileCount: tree.fileCount };
        await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        return json(res, 200, { ok: true, treeSha256: tree.treeSha256 });
      }
      if (action === 'symlink') {
        const outside = path.join(root, `outside-${skill}`);
        await fs.mkdir(outside, { recursive: true });
        await fs.writeFile(path.join(outside, 'SKILL.md'), '# outside the skills directory\n');
        await fs.rm(skillDir, { recursive: true, force: true });
        await fs.symlink(outside, skillDir);
        return json(res, 200, { ok: true, outside });
      }
      if (action === 'read') {
        const entry = await fs.lstat(skillDir).catch(() => null);
        const skillFile = path.join(skillDir, 'SKILL.md');
        return json(res, 200, { ok: true, isSymlink: entry?.isSymbolicLink() ?? null, sha256: await digest(skillFile), outsideSha256: await digest(path.join(root, `outside-${skill}`, 'SKILL.md')) });
      }
      if (action === 'manifest') return json(res, 200, { ok: true, manifest: await readJson(manifestPath) });
      if (action === 'prefs') return json(res, 200, { ok: true, prefs: await readJson(path.join(dataDir, 'ui-prefs.json')) });
      return json(res, 400, { ok: false, error: `unknown action ${action}` });
    }
    if (url.pathname === '/__harness/workroute' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body.action === 'setRelayMode') {
        relayMode = body.mode === 'fail' ? 'fail' : 'ok';
        return json(res, 200, { ok: true, relayMode });
      }
      if (body.action === 'stageStale') {
        return json(res, 200, { ok: true, staged: await stageStale() });
      }
      if (body.action === 'pushLiveUpdate') {
        const key = String(body.ticketKey || '104');
        const terminalId = String(body.terminalId || 'term-wr-pushed');
        const liveState = body.state === 'waiting' || body.state === 'working' || body.state === 'done' ? body.state : 'blocked';
        agentsByWorkspace['ws-demo'] = [
          ...agentsByWorkspace['ws-demo'].filter((a) => a.terminalId !== terminalId),
          { terminalId, title: `Live #${key}`, agent: 'claude', state: liveState, stateStartedAt: Date.now(), sessionId: `sid-${key}` },
        ];
        runtime.workRoute.bind({ ticketKey: key, terminalId, workspaceId: workspace.id, agent: 'claude', title: `实时推送工单 #${key}`, source: 'runtime-bind' });
        workRouteRuntime.handleAgentStatusChanged({
          workspaceId: workspace.id,
          workspaceListId: workspace.id,
          terminalId,
          title: `Live #${key}`,
          state: liveState,
          receivedAt: Date.now(),
          sessionId: `sid-${key}`,
        });
        return json(res, 200, { ok: true });
      }
      if (body.action === 'commandOpenWorkroute') {
        const intent = navigationIntent.openWorkRouteOrConsumePending();
        await refreshStatusBar();
        return json(res, 200, { ok: true, intent });
      }
      if (body.action === 'commandNewDemand') {
        const intent = navigationIntent.dispatch({ view: 'new-demand', showWorkRouteHint: true });
        await refreshStatusBar();
        return json(res, 200, { ok: true, intent });
      }
      if (body.action === 'commandRunSkill') {
        const intent = navigationIntent.dispatch({ view: 'skill-quick-pick', showWorkRouteHint: true });
        await refreshStatusBar();
        return json(res, 200, { ok: true, intent });
      }
      return json(res, 400, { ok: false, error: `unknown workroute action ${body.action}` });
    }
    if (url.pathname === '/__harness/onboarding' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body.action === 'resetStage1') {
        await fs.rm(path.join(realHome, '.claude', 'skills'), { recursive: true, force: true });
        await fs.rm(path.join(realHome, '.agents', 'skills'), { recursive: true, force: true });
        await fs.rm(path.join(ws, 'docs', 'agents', 'workspace.yaml'), { force: true });
        await fs.rm(path.join(ws, 'docs', 'agents', 'issue-tracker.md'), { force: true });
        await call('deck.onboarding.dismiss', { cwd: ws, dismiss: false });
        onboardingIpcReady = false;
        workspaceSync.notifyChanged(ws, 0, ['skills', 'checks']);
        return json(res, 200, { ok: true });
      }
      if (body.action === 'writeIssueTracker') {
        await fs.mkdir(path.join(ws, 'docs', 'agents'), { recursive: true });
        await fs.writeFile(path.join(ws, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: Local Markdown\n', 'utf8');
        workspaceSync.notifyChanged(ws, 0, ['checks']);
        return json(res, 200, { ok: true });
      }
      if (body.action === 'setIpcReady') {
        onboardingIpcReady = Boolean(body.ready);
        workspaceSync.notifyChanged(ws, 0, ['checks']);
        return json(res, 200, { ok: true, onboardingIpcReady });
      }
      return json(res, 400, { ok: false, error: `unknown onboarding action ${body.action}` });
    }
    if (url.pathname === '/__harness/worktree' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body.action === 'setGitMode') {
        workspace.kind = body.git ? 'worktree' : 'folder';
        workspace.projectId = body.git ? 'proj-demo' : null;
        workspace.branch = body.git ? 'main' : null;
        hostWorkspaces = [workspace, ...hostWorkspaces.filter((w) => w.id !== workspace.id)];
        await workspaceSync.refreshFromHost();
        await workRouteRuntime.syncAndReconcile();
        workspaceSync.notifyChanged(ws, 0, ['snapshot']);
        return json(res, 200, { ok: true, kind: workspace.kind, projectId: workspace.projectId });
      }
      if (body.action === 'setCreateMode') {
        worktreeCreateMode = body.mode === 'setup-decision' ? 'setup-decision' : 'ok';
        return json(res, 200, { ok: true, worktreeCreateMode });
      }
      if (body.action === 'seedConcurrencyAndDeleted') {
        workspace.kind = 'worktree';
        workspace.projectId = 'proj-demo';
        workspace.branch = 'main';
        const extras = [];
        for (let i = 1; i <= 4; i += 1) {
          const dir = path.join(root, `wt-conc-${i}`);
          await fs.mkdir(dir, { recursive: true });
          extras.push({
            id: `identity:wt-conc-${i}`,
            kind: 'worktree',
            name: `ticket-50${i}-parallel`,
            projectId: 'proj-demo',
            path: dir,
            branch: `ticket-50${i}-parallel`,
            hostId: 'local',
          });
        }
        // Also seed #105 as worktree-deleted so WorkRoute shows [新建 Ticket Worktree]
        const del105Path = path.join(root, 'ticket-105-recreate');
        await fs.mkdir(del105Path, { recursive: true });
        hostWorkspaces = [
          workspace,
          ...extras,
          { id: 'identity:wt-del-105', kind: 'worktree', name: 'ticket-105-recreate', projectId: 'proj-demo', path: del105Path, branch: 'ticket-105-recreate', hostId: 'local' },
        ];
        await workspaceSync.refreshFromHost();
        await workRouteRuntime.syncAndReconcile();
        hostWorkspaces = hostWorkspaces.filter((w) => w.id !== 'identity:wt-del-105');
        workRouteRuntime.handleWorkspaceRemoved({ workspaceId: 'identity:wt-del-105', workspaceListId: 'identity:wt-del-105', kind: 'worktree', path: del105Path });
        await workspaceSync.refreshFromHost();
        await workRouteRuntime.reconcileScope(ws);
        workspaceSync.notifyChanged(ws, 0, ['snapshot']);
        const wrSnap = await workRouteRuntime.getSnapshot(ws);
        orca.panels.post('deck.workroute.changed', wrSnap);
        return json(res, 200, { ok: true, concurrentWorktrees: wrSnap.concurrentWorktrees });
      }
      return json(res, 400, { ok: false, error: `unknown worktree action ${body.action}` });
    }
    if (url.pathname === '/__harness/gate' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const route = typeof body.route === 'string' ? body.route : null;
      if (body.action === 'hold' && route) gateRules.set(route, { hold: true, fail: 0 });
      if (body.action === 'fail' && route) {
        const times = body.times === 'always' ? 'always' : Math.max(1, Number(body.times) || 1);
        gateRules.set(route, { hold: Boolean(gateRules.get(route)?.hold), fail: times });
      }
      if (body.action === 'release') {
        if (route && gateRules.get(route)) gateRules.get(route).hold = false;
        if (!route) for (const rule of gateRules.values()) rule.hold = false;
        releaseHeld(route);
      }
      if (body.action === 'clear') {
        if (route) gateRules.delete(route);
        else gateRules.clear();
        releaseHeld(route);
      }
      if (body.action === 'hostFail' && typeof body.method === 'string') hostFailures.set(body.method, body.times === 'always' ? Infinity : Math.max(1, Number(body.times) || 1));
      if (body.action === 'hostClear') {
        if (typeof body.method === 'string') hostFailures.delete(body.method);
        else hostFailures.clear();
      }
      return json(res, 200, {
        ok: true,
        rules: Object.fromEntries(gateRules),
        held: heldAnswers.length,
        hostFailures: Object.fromEntries(hostFailures),
      });
    }
    if (url.pathname === '/__harness/notice' && req.method === 'POST') {
      // The worker's own `deck.notice` event, posted the way the real worker does (rpc-router.ts onT1Unconfirmed).
      const body = JSON.parse(await readBody(req));
      const level = ['info', 'warning', 'error'].includes(body.level) ? body.level : 'info';
      const notice = { level, message: String(body.message || ''), ...(body.tab ? { action: { kind: 'switchTab', tab: String(body.tab) } } : {}) };
      orca.panels.post('deck.notice', notice);
      return json(res, 200, { ok: true, notice });
    }
    if (url.pathname === '/__harness/bootmode' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      bootstrapFailMessage = body.failBootstrap ? String(body.message || 'simulated deck.bootstrap failure') : null;
      return json(res, 200, { ok: true, bootstrapFailMessage });
    }
    const status = url.pathname === '/favicon.ico' ? 204 : 404;
    state.net.push({ path: url.pathname, status });
    res.writeHead(status);
    res.end();
  }

  async function handleRpc(req, res) {
    const { name, input, timeoutMs } = JSON.parse(await readBody(req));
    const id = state.rpc.length + 1;
    const entry = { id, name, timeoutMs };
    state.rpc.push(entry);
    const reject = (dir, bytes) => {
      const message = `${dir} frame for ${name} is ${bytes} bytes, over the ${FRAME_LIMIT_BYTES} byte limit`;
      state.oversize.push({ dir, name, bytes });
      entry.status = 413;
      return json(res, 413, { ok: false, error: { code: 'frame_too_large', message } });
    };
    entry.reqBytes = Buffer.byteLength(JSON.stringify({ id, name, input }), 'utf8');
    if (entry.reqBytes > FRAME_LIMIT_BYTES) return reject('request', entry.reqBytes);
    if (name === 'deck.bootstrap' && bootstrapFailMessage) {
      entry.status = 500;
      return json(res, 200, { ok: false, error: { code: 'internal', message: bootstrapFailMessage } });
    }
    const handler = handlers.get(name);
    if (!handler) {
      entry.status = 404;
      return json(res, 200, { ok: false, error: { code: 'unknown_method', message: `no handler for ${name}` } });
    }
    // Baseline gate: `fail` answers before the handler runs; `hold` runs the real handler and keeps its answer.
    const failAnswer = () => {
      entry.status = 500;
      entry.gate = 'fail';
      return json(res, 200, { ok: false, error: { code: 'internal', message: `simulated worker failure: ${name} (baseline harness)` } });
    };
    const failRule = gateRules.get(name)?.fail ?? 0;
    if (failRule) {
      if (failRule !== 'always') {
        if (failRule <= 1) gateRules.delete(name);
        else gateRules.get(name).fail = failRule - 1;
      }
      return failAnswer();
    }
    let result;
    try {
      result = await handler(input, { panel: { id: 'deck' } });
    } catch (err) {
      entry.status = 500;
      return json(res, 200, { ok: false, error: { code: err.code || 'internal', message: err.message } });
    }
    if (name === 'deck.deliver.send') state.deliverSends.push(input);
    if (result && result.__deckChunked === true) entry.chunked = { chunks: result.chunks, bytes: result.bytes };
    entry.resBytes = Buffer.byteLength(JSON.stringify({ id, ok: true, result }), 'utf8');
    const answer = () => {
      if (res.destroyed || res.writableEnded) return undefined;
      if (entry.resBytes > FRAME_LIMIT_BYTES) return reject('answer', entry.resBytes);
      return json(res, 200, { ok: true, result });
    };
    if (gateRules.get(name)?.hold) {
      entry.held = true;
      heldAnswers.push({ route: name, entry, fail: failAnswer, answer });
      return undefined;
    }
    return answer();
  }

  // Flushes the answers a hold kept back: normally, or as the failure the rule turned into while holding.
  const releaseHeld = (route) => {
    for (let index = heldAnswers.length - 1; index >= 0; index -= 1) {
      const held = heldAnswers[index];
      if (route && held.route !== route) continue;
      heldAnswers.splice(index, 1);
      const failRule = gateRules.get(held.route)?.fail ?? 0;
      if (failRule) {
        if (failRule !== 'always') {
          if (failRule <= 1) gateRules.delete(held.route);
          else gateRules.get(held.route).fail = failRule - 1;
        }
        held.fail();
      } else held.answer();
    }
  };

  const harnessState = () => ({
    net: state.net.slice(),
    rpc: state.rpc.map(({ name, reqBytes, resBytes, chunked, status }) => ({ name, reqBytes, resBytes, chunked, status })),
    oversize: state.oversize.slice(),
    posts: state.posts.slice(),
    hostCalls: state.hostCalls.slice(),
    deliverSends: state.deliverSends.slice(),
    cliCalls: state.cliCalls.slice(),
    statusBar: { ...state.statusBar },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const shutdown = async () => {
    for (const stream of streams) stream.end();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    for (const disposable of disposables) disposable.dispose();
    navigationIntent.dispose();
    envHint.dispose();
    workRouteRuntime.dispose();
    await inFlight.whenIdle(3000);
    deliveryTracker.dispose();
    workspaceSync.dispose();
    chunkStore.dispose();
    await runtime.dispose();
  };
  const listFiles = async (dir) => (fs.readdir(dir, { recursive: true, withFileTypes: true }).then((entries) => entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)), () => []));

  return { root, dataDir, realHome, ws, emptyWs, fixture, state, baseUrl, shutdown, listFiles, handlerCount: handlers.size };
}
const readBody = async (req) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
};
const json = (res, status, payload) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
};


// ---- browser driver ------------------------------------------------------------------------------
// This function runs inside `ego-browser nodejs`, not here: it is serialised with CONFIG and everything it
// needs comes from that object, the ego-browser globals and Node built-ins.
async function browserDriver() {
  const fs = await import('node:fs/promises');
  const C = CONFIG;
  const out = { shots: [], scroll: [], visual: [], contrast: { light: {}, dark: {} }, cells: [], retries: 0, notes: [] };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const startedAt = Date.now();
  const timings = [];
  let lastStepAt = startedAt;
  // Progress goes to stderr, one line per step, so a slow or stuck step is visible while it happens.
  const step = (name) => {
    const now = Date.now();
    timings.push({ name, ms: now - lastStepAt });
    lastStepAt = now;
    void fs.appendFile(C.progressFile, `+${String(Math.round((now - startedAt) / 1000)).padStart(4)} s ${timings.at(-1).ms} ms ${name}\n`).catch(() => {});
  };
  const task = await taskSpace(C.spaceName);
  const page = (await task.pages())[0];
  let injected = null;
  let lastCalls = -1;

  const hostState = async () => (await fetch(`${C.baseUrl}/__harness/state`)).json();
  const exists = async (target) => (await fetch(`${C.baseUrl}/__harness/exists`, { method: 'POST', body: JSON.stringify({ target }) }).then((response) => response.json())).exists;
  // Skill-state fixture endpoint (see /__harness/touch above): modify | age | symlink | read | manifest | prefs.
  const touch = async (action, skill) => (await fetch(`${C.baseUrl}/__harness/touch`, { method: 'POST', body: JSON.stringify({ action, skill }) }).then((response) => response.json()));
  const workrouteControl = async (payload) => (await fetch(`${C.baseUrl}/__harness/workroute`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  const onboardingControl = async (payload) => (await fetch(`${C.baseUrl}/__harness/onboarding`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  const worktreeControl = async (payload) => (await fetch(`${C.baseUrl}/__harness/worktree`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  const bootMode = async (payload) => (await fetch(`${C.baseUrl}/__harness/bootmode`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  // Baseline gate (see buildHarness): hold / fail / release / clear a route; hostFail / hostClear a host capability.
  const gate = async (payload) => (await fetch(`${C.baseUrl}/__harness/gate`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  const noticeControl = async (payload) => (await fetch(`${C.baseUrl}/__harness/notice`, { method: 'POST', body: JSON.stringify(payload) }).then((response) => response.json()));
  // Calls a deck RPC straight from the harness, bypassing the panel, the way a hostile caller would.
  const rpc = async (name, input) => (await fetch(`${C.baseUrl}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input, timeoutMs: 30000 }) }).then((response) => response.json()));
  const ev = (fn, arg) => (arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg));
  const setViewport = (width) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height: C.height, deviceScaleFactor: C.deviceScaleFactor, mobile: false });
  const setTheme = async (theme) => {
    await ev((next) => window.__orcaHost.setTheme(next), theme);
    await sleep(150);
  };
  // Captures go through Page.captureScreenshot directly: the SDK's page.screenshot() resamples the 2x surface
  // down to 1x on the GPU, and that resampling is not bit-stable between two captures of the same frame. The
  // raw surface capture is; the PNGs are therefore 2x (device pixels).
  // In this headless runtime the first Page.captureScreenshot after about a second of idle time does not answer
  // until its timeout (observed with the ego-browser runtime: a warm-up attempt with a short timeout is simply
  // dropped and the immediate retry answers in about 100 ms). So: try with a short timeout, fall back to the
  // Minimal PNG cropper (8-bit RGB/RGBA, non-interlaced) on top of node:zlib, so the strips need no dependency.
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const zlib = await import('node:zlib');
    const crc32 = (buf) => zlib.crc32(buf);
  const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  function cropPng(input, { x, y, width, height }) {
    if (!input.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
    const chunks = []; let offset = 8;
    while (offset < input.length) {
      const length = input.readUInt32BE(offset); const type = input.toString('latin1', offset + 4, offset + 8);
      chunks.push({ type, data: input.subarray(offset + 8, offset + 8 + length) }); offset += 12 + length;
    }
    const ihdr = chunks.find((c) => c.type === 'IHDR').data;
    const srcW = ihdr.readUInt32BE(0); const srcH = ihdr.readUInt32BE(4); const depth = ihdr[8]; const colorType = ihdr[9]; const interlace = ihdr[12];
    if (depth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) throw new Error(`unsupported PNG (depth ${depth}, color ${colorType}, interlace ${interlace})`);
    const bpp = colorType === 6 ? 4 : 3; const stride = srcW * bpp;
    const raw = zlib.inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
    const lines = [];
    for (let row = 0; row < srcH; row += 1) {
      const filter = raw[row * (stride + 1)]; const src = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)); const outLine = Buffer.alloc(stride);
      const prev = lines[row - 1];
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? outLine[i - bpp] : 0; const b = prev ? prev[i] : 0; const c = prev && i >= bpp ? prev[i - bpp] : 0; const v = src[i];
        outLine[i] = filter === 0 ? v : filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : filter === 4 ? v + paeth(a, b, c) : (() => { throw new Error(`bad filter ${filter}`); })();
      }
      lines.push(outLine);
    }
    const cropX = Math.max(0, Math.min(x, srcW)); const cropY = Math.max(0, Math.min(y, srcH));
    const cropW = Math.max(0, Math.min(width, srcW - cropX)); const cropH = Math.max(0, Math.min(height, srcH - cropY));
    const outStride = cropW * bpp; const encoded = Buffer.alloc((outStride + 1) * cropH);
    for (let row = 0; row < cropH; row += 1) { encoded[row * (outStride + 1)] = 0; lines[cropY + row].copy(encoded, row * (outStride + 1) + 1, cropX * bpp, cropX * bpp + outStride); }
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0); return Buffer.concat([len, body, crc]); };
    const outIhdr = Buffer.from(ihdr); outIhdr.writeUInt32BE(cropW, 0); outIhdr.writeUInt32BE(cropH, 4);
    return Buffer.concat([PNG_SIG, chunk('IHDR', outIhdr), chunk('IDAT', zlib.deflateSync(encoded, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
  }


  // long one, and count the retries in the manifest. `clip` is in CSS pixels (used for the shell strips) and is
  // applied by cropping the full-page capture ourselves: in this runtime a clipped Page.captureScreenshot keeps
  // the origin of the FIRST clip of the page for every later clip (the shell.tabs strip at y=0 made the
  // status-capsule strip come out as the top bar again), so the clip parameter is not trusted.
  const capture = async (file, clip) => {
    const params = { format: 'png', fromSurface: true };
    let data = null;
    for (let attempt = 0; attempt < 4 && data === null; attempt += 1) {
      try {
        const result = await page.cdp('Page.captureScreenshot', params, { timeout: attempt === 0 ? 800 : 20000 });
        data = result.data;
      } catch (err) {
        if (attempt === 0) out.retries += 1;
        else await sleep(200);
      }
    }
    if (data === null) throw new Error(`Page.captureScreenshot did not answer for ${file}`);
    let png = Buffer.from(data, 'base64');
    if (clip) png = cropPng(png, { x: Math.round(clip.x * C.deviceScaleFactor), y: Math.round(clip.y * C.deviceScaleFactor), width: Math.round(clip.width * C.deviceScaleFactor), height: Math.round(clip.height * C.deviceScaleFactor) });
    await fs.writeFile(file, png);
  };
  // A fractional scroll offset rasterises a sticky bar at a sub-pixel position, which changes the anti-aliasing
  // of its text between runs; snapping every scroll port to whole pixels keeps the capture about the layout only.
  const snapScrollPorts = () =>
    page.evaluate(() => {
      const snap = (el) => {
        if (el.scrollTop % 1 !== 0) el.scrollTop = Math.round(el.scrollTop);
        if (el.scrollLeft % 1 !== 0) el.scrollLeft = Math.round(el.scrollLeft);
      };
      snap(document.scrollingElement || document.documentElement);
      for (const el of document.querySelectorAll('*')) {
        const style = getComputedStyle(el);
        if (/(auto|scroll)/.test(style.overflowY + style.overflowX)) snap(el);
      }
    });
  // Optional evidence for a screenshot difference: with MPD_STYLE_DUMP_DIR set, a few named shots also dump the DOM
  // geometry, scroll offsets and computed styles of the elements they show, so two builds can be compared independently
  // of raster noise. Nothing else changes; the gates never read these files.
  const STYLE_PROPS = [
    'display', 'position', 'top', 'bottom', 'left', 'right', 'color', 'background-color', 'background-image', 'opacity',
    'font-family', 'font-size', 'font-weight', 'line-height', 'border-top-width', 'border-top-color', 'border-radius',
    'box-shadow', 'backdrop-filter', 'filter', 'mix-blend-mode', 'transform', 'z-index', 'visibility', 'overflow-x',
    'overflow-y', 'isolation', 'contain', 'will-change',
  ];
  const STYLE_DUMP_ROOTS = {
    // The top-bar status dot (a 4 px anti-aliasing difference between runs) and the delivery modal's sticky bar.
    '320-light-checks': { root: null, points: [[240, 16]] },
    '320-light-t4-preview': { root: '[data-testid="orca-delivery-modal"]', points: [] },
    '460-light-t4-preview': { root: '[data-testid="orca-delivery-modal"]', points: [] },
    '460-dark-t4-preview': { root: '[data-testid="orca-delivery-modal"]', points: [] },
  };
  const dumpStyles = async (name) => {
    if (!C.styleDumpDir || !STYLE_DUMP_ROOTS[name]) return;
    const { root: rootSelector, points } = STYLE_DUMP_ROOTS[name];
    const data = await page.evaluate(({ rootSelector, points, props }) => {
      const describe = (el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const style = {};
        for (const prop of props) style[prop] = cs.getPropertyValue(prop);
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          class: typeof el.className === 'string' ? el.className : null,
          testid: el.getAttribute('data-testid'),
          rect: [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 100) / 100),
          scrollTop: el.scrollTop,
          scrollLeft: el.scrollLeft,
          style,
        };
      };
      let root = rootSelector ? document.querySelector(rootSelector) : null;
      if (!root) {
        root = document.elementFromPoint(points[0][0], points[0][1]);
        for (let i = 0; i < 4 && root && root.parentElement; i += 1) root = root.parentElement;
      }
      if (!root) return { name: null };
      const ports = [];
      for (const el of document.querySelectorAll('*')) {
        const overflow = getComputedStyle(el).overflowY + getComputedStyle(el).overflowX;
        if (/(auto|scroll)/.test(overflow)) ports.push(describe(el));
      }
      return {
        name: rootSelector,
        viewport: [innerWidth, innerHeight, devicePixelRatio],
        htmlClass: document.documentElement.className,
        theme: document.documentElement.dataset.theme,
        count: root.querySelectorAll('*').length + 1,
        elements: [root, ...root.querySelectorAll('*')].map(describe),
        ports,
        atPoints: points.map(([x, y]) => {
          const el = document.elementFromPoint(x, y);
          return el ? describe(el) : null;
        }),
      };
    }, { rootSelector, points, props: STYLE_PROPS });
    await fs.writeFile(`${C.styleDumpDir}/${name}.json`, JSON.stringify(data, null, 1));
  };
  const shot = async (name, clip) => {
    await snapScrollPorts();
    await capture(`${C.shotsDir}/${name}.png`, clip);
    out.shots.push(`${name}.png`);
    await dumpStyles(name);
  };
  // Waits until no bridge call is in flight and no call other than a background poll has started for `quiet` ms.
  // `maxTicks` bounds the wait: while the gate holds an answer, `pending` never reaches 0, so held states use a
  // short bound instead of the default 15 s.
  const settle = async (quiet = 450, maxTicks = 300) => {
    let still = 0;
    for (let tick = 0; tick < maxTicks && still < quiet; tick += 1) {
      const activity = await ev(() => (window.__orcaProbe ? `${window.__orcaProbe.pending}|${window.__orcaProbe.foreground}` : 'none'));
      still = activity.startsWith('0|') && activity === lastCalls ? still + 50 : 0;
      lastCalls = activity;
      await sleep(50);
    }
    await sleep(60);
  };
  const waitReady = async (selector, timeout = 20000) => {
    await page.waitForSelector(selector, { state: 'attached', timeout });
    await settle();
    step(`ready ${selector}`);
  };
  const click = async (selector, label) => {
    await page.click(selector, { label });
    await settle();
    step(`click ${label}`);
  };
  const openTab = async (tab) => {
    await click(`[data-tab-id="${tab.id}"]`, `open the ${tab.id} tab`);
    await waitReady(tab.ready);
  };
  const textOf = (selector) => ev((sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim(), selector);

  // Every element that can scroll vertically, with the whitelist the design allows for.
  const scrollAudit = () => {
    const WHITELIST_TAG = new Set(['PRE', 'CODE', 'TEXTAREA', 'TABLE']);
    const WHITELIST_ANCESTOR = 'pre, code, textarea, table, .ms-tabbar';
    const scrollers = [];
    for (const el of [document.documentElement, document.body, ...document.querySelectorAll('body *')]) {
      if (el.closest('[hidden]')) continue;
      const style = getComputedStyle(el);
      if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue;
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
      scrollers.push({
        element: `${el.tagName.toLowerCase()}${classes.length ? `.${classes.join('.')}` : ''}`,
        testid: el.getAttribute('data-testid'),
        overflow: el.scrollHeight - el.clientHeight,
        whitelisted: WHITELIST_TAG.has(el.tagName) || el.closest(WHITELIST_ANCESTOR) !== null,
      });
    }
    const main = document.querySelector('.ms-main');
    return {
      scrollers,
      unexpected: scrollers.filter((one) => !one.whitelisted && !one.element.split('.').includes('ms-main')),
      mainPresent: Boolean(main),
      mainScrollable: Boolean(main && main.scrollHeight > main.clientHeight + 1),
      mainOverflow: main ? main.scrollHeight - main.clientHeight : null,
    };
  };

  const audit = async (label) => {
    out.scroll.push({ ...label, ...(await ev(scrollAudit)) });
    out.visual.push({ ...label, ...(await ev(visualAudit)) });
  };

  // Content that does not fit its box at this width: text cut off by a fixed height, controls pushed past
  // the right edge, and the shell bars that have to scroll sideways to fit.
  const visualAudit = () => {
    const viewport = document.documentElement.clientWidth;
    const labelOf = (el) => `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}`;
    const insideSidewaysScroller = (el) => {
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) return true;
      }
      return false;
    };
    const clippedControls = [];
    for (const el of document.querySelectorAll('.ms-shell-root button, .ms-shell-root input, .ms-shell-root select, .ms-shell-root a')) {
      if (el.closest('[hidden]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if ((rect.right > viewport + 1 || rect.left < -1) && !insideSidewaysScroller(el)) clippedControls.push({ element: labelOf(el), left: Math.round(rect.left), right: Math.round(rect.right) });
    }
    const clippedText = [];
    for (const el of document.querySelectorAll('.ms-shell-root *')) {
      if (el.closest('[hidden]') || el.classList.contains('orca-highlight-layer')) continue;
      const style = getComputedStyle(el);
      // A sideways "…" is intended; the same line cut off vertically is not.
      if (style.webkitLineClamp !== 'none') continue;
      if (!((style.overflowY === 'hidden' || style.overflowY === 'clip') || el.tagName === 'BUTTON')) continue;
      if (el.clientHeight === 0 || el.scrollHeight <= el.clientHeight + 2) continue;
      const hasText = [...el.querySelectorAll('*')].some((node) => node.children.length === 0 && node.textContent.trim() && node.getBoundingClientRect().height > 0);
      if (hasText) clippedText.push({ element: labelOf(el), boxHeight: el.clientHeight, contentHeight: el.scrollHeight });
    }
    const bars = ['.ms-topbar', '.ms-tabbar', '.ms-board-quick-group'].flatMap((selector) => {
      const el = document.querySelector(selector);
      return el ? [{ element: selector, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, overflowX: getComputedStyle(el).overflowX }] : [];
    });
    const main = document.querySelector('.ms-main');
    const mainOverflow = main ? Math.max(0, main.scrollWidth - main.clientWidth) : 0;
    return { viewport, pageScrollWidth: document.documentElement.scrollWidth, mainOverflow, clippedControls, clippedText, bars };
  };

  // WCAG contrast of the theme tokens and of every piece of rendered text, from computed colours.
  const contrastAudit = (tokenPairs) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const parse = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0], data[1], data[2], data[3] / 255];
    };
    const over = (top, back) => [0, 1, 2].map((i) => top[i] * top[3] + back[i] * (1 - top[3]));
    const luminance = ([r, g, b]) => {
      const channel = (value) => {
        const v = value / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const ratio = (a, b) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100;
    };
    const hex = ([r, g, b]) => '#' + [r, g, b].map((value) => Math.round(value).toString(16).padStart(2, '0')).join('');
    const backdrop = parse(getComputedStyle(document.documentElement).getPropertyValue('--orca-background').trim() || '#ffffff');

    const tokens = [];
    const probe = document.createElement('span');
    probe.textContent = 'x';
    (document.querySelector('.ms-main') || document.body).appendChild(probe);
    // The dark semantic fills are translucent (about 12–14 %), so they are laid over the card first.
    probe.style.backgroundColor = 'var(--ms-card)';
    const card = parse(getComputedStyle(probe).backgroundColor);
    for (const [name, fgVar, bgVar] of tokenPairs) {
      probe.style.color = `var(${fgVar})`;
      probe.style.backgroundColor = `var(${bgVar})`;
      const style = getComputedStyle(probe);
      const fill = parse(style.backgroundColor);
      const bg = fill[3] < 1 ? over(fill, card) : fill;
      tokens.push({ name, fg: hex(parse(style.color)), bg: hex(bg), ratio: ratio(over(parse(style.color), bg), bg) });
    }
    probe.remove();

    const backgroundOf = (el) => {
      const chain = [];
      for (let node = el; node; node = node.parentElement) chain.unshift(node);
      let bg = backdrop;
      for (const node of chain) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color[3] > 0) bg = over(color, bg);
      }
      return bg;
    };
    const seen = new Set();
    const failing = [];
    const samples = [];
    let checked = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('[hidden]') || el.closest('.ms-sr-only') || el.closest('[aria-hidden="true"]')) continue;
      if (![...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim())) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.99 || parse(style.color)[3] === 0) continue;
      const size = parseFloat(style.fontSize);
      const weight = Number(style.fontWeight) || 400;
      const fg = over(parse(style.color), backgroundOf(el));
      const bg = backgroundOf(el);
      const value = ratio(fg, bg);
      const disabled = Boolean(el.closest(':disabled')) || el.getAttribute('aria-disabled') === 'true';
      const element = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).join('.') : ''}`;
      checked += 1;
      const key = `${element}|${hex(fg)}|${hex(bg)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sample = { element, fg: hex(fg), bg: hex(bg), ratio: value, text: el.textContent.trim().slice(0, 36) };
      if (value >= 4.5) samples.push(sample);
      else failing.push({ ...sample, fontSize: Math.round(size * 10) / 10, largeText: size >= 24 || (size >= 18.66 && weight >= 700), disabled });
    }
    samples.sort((a, b) => a.ratio - b.ratio);
    return { checked, tokens, failing, lowestPassing: samples.slice(0, 12) };
  };

  const TOKEN_PAIRS = [
    ['正文 on 页面底', '--ms-fg', '--ms-bg'],
    ['正文 on 卡片', '--ms-fg', '--ms-card'],
    ['静默正文 on 页面底', '--ms-muted-fg', '--ms-bg'],
    ['静默正文 on 卡片', '--ms-muted-fg', '--ms-card'],
    ['静默正文 on 次级面', '--ms-muted-fg', '--ms-secondary'],
    ['次级正文 on 次级面', '--ms-secondary-fg', '--ms-secondary'],
    ['强调正文 on 悬停面', '--ms-accent-fg', '--ms-accent'],
    ['语义-主按钮', '--ms-primary-fg', '--ms-primary'],
    ['语义-危险', '--ms-danger-fg', '--ms-danger-bg'],
    ['语义-成功', '--ms-success-fg', '--ms-success-bg'],
    ['语义-警告', '--ms-warning-fg', '--ms-warning-bg'],
    ['语义-信息', '--ms-info-fg', '--ms-info-bg'],
    ['语义-阻塞', '--ms-blocked-fg', '--ms-blocked-bg'],
    ['语义-地图', '--ms-map-fg', '--ms-map-bg'],
    ['语义-规格', '--ms-spec-fg', '--ms-spec-bg'],
  ];

  const themeState = () => {
    const root = getComputedStyle(document.documentElement);
    return {
      htmlClass: document.documentElement.className,
      datasetTheme: document.documentElement.dataset.theme,
      orcaBackground: root.getPropertyValue('--orca-background').trim(),
      background: root.getPropertyValue('--background').trim(),
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      rootBackground: getComputedStyle(document.querySelector('.ms-shell-root')).backgroundColor,
    };
  };

  const contrastOf = async (theme, state) => {
    await setTheme(theme);
    out.contrast[theme][state] = await ev(contrastAudit, TOKEN_PAIRS);
  };
  // A pinned action bar must close the pane: a top rule, an opaque fill, and an edge that meets the
  // scrollport's bottom so no scrolled content shows between the bar and the status bar.
  const stickyBarState = (selector = '.orca-subview-actions') => {
    const round = (value) => Math.round(value * 10) / 10;
    const bar = [...document.querySelectorAll(selector)].find((one) => !one.closest('[hidden]') && one.getBoundingClientRect().height > 0);
    const main = document.querySelector('.ms-main');
    if (!bar || !main) return { found: false };
    const style = getComputedStyle(bar);
    const cover = getComputedStyle(bar, '::after');
    const barRect = bar.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const bg = style.backgroundColor;
    const parts = /^rgba?\(([^)]+)\)$/.exec(bg);
    const alpha = parts ? (parts[1].split(',')[3]?.trim() ?? '1') : (bg.startsWith('color(') && bg.includes('/') ? bg.split('/').at(-1).replace(')', '').trim() : '1');
    // Verify elementFromPoint occlusion while .ms-main is scrolled mid-way (if scrollable).
    const prevScrollTop = main.scrollTop;
    const scrollable = main.scrollHeight > main.clientHeight + 20;
    if (scrollable) main.scrollTop = Math.min(80, main.scrollHeight - main.clientHeight);
    const scrolledRect = bar.getBoundingClientRect();
    const hitEl = document.elementFromPoint(scrolledRect.left + scrolledRect.width / 2, scrolledRect.top + scrolledRect.height / 2);
    const occluded = Boolean(hitEl && (hitEl === bar || bar.contains(hitEl)));
    const scrolledFlushBottom = Math.abs(scrolledRect.bottom - mainRect.bottom) <= 1.5 || cover.position === 'absolute';
    main.scrollTop = prevScrollTop;
    return {
      found: true,
      borderTopWidth: parseFloat(style.borderTopWidth),
      opaque: Number(alpha) === 1,
      occluded,
      scrollable,
      scrolledFlushBottom,
      background: bg,
      // A bar inside a card covers the band below it with a pseudo-element instead of pane padding.
      cover: cover.position === 'absolute' ? { borderTopWidth: parseFloat(cover.borderTopWidth), height: cover.height, opaque: cover.backgroundColor !== 'rgba(0, 0, 0, 0)' && cover.backgroundColor !== 'transparent' } : null,
      bar: { top: round(barRect.top), bottom: round(barRect.bottom), left: round(barRect.left), right: round(barRect.right) },
      // Offsets from the scrollport's own edges; a classic scrollbar takes the strip clientWidth → offsetWidth.
      main: {
        bottom: round(mainRect.bottom),
        left: round(mainRect.left + main.clientLeft),
        right: round(mainRect.left + main.clientLeft + main.clientWidth),
      },
      paddingBottom: getComputedStyle(main).paddingBottom,
    };
  };
  const selectMap = async (ticket) => {
    const options = await ev(() => [...document.querySelectorAll('[data-testid="map-v2-selector"] option')].map((option) => ({ value: option.value, text: option.textContent })));
    const option = options.find((one) => one.text.includes(ticket.title));
    if (!option) throw new Error(`map ${ticket.title} is not among the selector options: ${JSON.stringify(options)}`);
    await page.selectOption('[data-testid="map-v2-selector"]', option.value);
    await settle();
    step(`select map ${ticket.key}`);
  };
  const openTicket = async (ticket) => {
    await click(`[data-testid="ticket-open-${ticket.key}"]`, `open the ${ticket.key} ticket`);
    await waitReady('[data-testid="detail-body"]');
    await settle(700);
  };
  const closeTicket = async () => {
    await click('[data-testid="detail-back-btn"]', 'back to the list');
    await waitReady(C.tabs[0].ready);
  };
  // The tab stays mounted (hidden) under the delivery view, so "back to the list" means the view is gone.
  const deliveryClosed = async () => {
    await page.waitForSelector('[data-testid="orca-delivery-modal"]', { state: 'detached', timeout: 8000 });
    await page.waitForSelector('.orca-tab-host[hidden]', { state: 'detached', timeout: 8000 });
    await settle();
  };
  const openDelivery = async () => {
    await openTab(C.tabs[0]);
    const caretSel = `[data-testid="ticket-action-caret-${C.fixture.bug.key}"]`;
    const confirmSel = `[data-testid="ticket-action-caret-${C.fixture.bug.key}-confirm"]`;
    await click(caretSel, 'open split dispatch caret menu');
    await waitReady(confirmSel);
    await click(confirmSel, 'open Confirm Dispatch sheet');
    await waitReady('[data-testid="orca-delivery-modal"][data-orca-step="confirm"]');
  };
  const measureSplitControls = async (surface, width) => {
    return ev(({ surface, width }) => {
      const round = (v) => Math.round(v * 10) / 10;
      const groups = [...document.querySelectorAll('[data-split-control="true"]')].filter((g) => !g.closest('[hidden]') && g.getBoundingClientRect().height > 0);
      const items = groups.slice(0, 6).map((group) => {
        const buttons = [...group.querySelectorAll(':scope > button')];
        const primary = group.querySelector('.ms-split-primary');
        const caret = group.querySelector('.ms-split-caret');
        const pRect = primary?.getBoundingClientRect();
        const cRect = caret?.getBoundingClientRect();
        const shortEl = primary?.querySelector('.ms-short-cta');
        const longEl = primary?.querySelector('.ms-long-cta');
        const shortVisible = shortEl ? getComputedStyle(shortEl).display !== 'none' : false;
        const longVisible = longEl ? getComputedStyle(longEl).display !== 'none' : false;
        const visibleText = (shortVisible ? shortEl?.textContent : longVisible ? longEl?.textContent : primary?.textContent) || '';
        return {
          primaryTestId: primary?.dataset.testid ?? null,
          caretTestId: caret?.dataset.testid ?? null,
          buttonCount: buttons.length,
          ariaHasPopup: caret?.getAttribute('aria-haspopup') ?? null,
          ariaExpanded: caret?.getAttribute('aria-expanded') ?? null,
          gap: pRect && cRect ? round(cRect.left - pRect.right) : null,
          overlap: Boolean(pRect && cRect && cRect.left < pRect.right - 0.5),
          primaryHeight: pRect ? round(pRect.height) : null,
          caretHeight: cRect ? round(cRect.height) : null,
          caretWidth: cRect ? round(cRect.width) : null,
          shortVisible,
          longVisible,
          visibleText: visibleText.trim(),
        };
      });
      return { surface, width, count: groups.length, items };
    }, { surface, width });
  };
  const measureDropdownClamp = async (caretSelector, menuSelector) => {
    await click(caretSelector, `open dropdown ${caretSelector}`);
    await waitReady(menuSelector);
    const openInfo = await ev((sel) => {
      const round = (v) => Math.round(v * 10) / 10;
      const menu = document.querySelector(sel);
      const layer = menu?.closest('#dropdown-layer');
      const rect = menu?.getBoundingClientRect();
      return {
        inDropdownLayer: Boolean(layer),
        position: menu ? getComputedStyle(menu).position : null,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        rect: rect ? { top: round(rect.top), bottom: round(rect.bottom), left: round(rect.left), right: round(rect.right), width: round(rect.width), height: round(rect.height) } : null,
      };
    }, menuSelector);
    await page.keyboard.press('Escape');
    await settle(200);
    const afterEsc = await ev((sel) => ({
      menuGone: !document.querySelector(sel),
      activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
    }), menuSelector);
    return { ...openInfo, afterEsc };
  };
  const deliveryTarget = () => ev(() => ({
    launch: document.querySelector('[data-testid="orca-delivery-mode-launch"]')?.dataset.available,
    type: document.querySelector('[data-testid="orca-delivery-mode-type"]')?.dataset.available,
    selected: document.querySelector('input[name="orca-delivery-mode"]:checked')?.closest('label')?.dataset.testid ?? null,
    terminals: [...document.querySelectorAll('[data-testid="orca-delivery-terminal"] option')].map((option) => option.value),
    cwd: document.querySelector('.orca-subview-body .orca-path')?.textContent.trim() ?? null,
    sendDisabled: document.querySelector('[data-testid="orca-delivery-send"]')?.disabled ?? null,
  }));
  const openInstallPanel = async () => {
    await click('[data-testid="orca-skill-install-toggle"]', 'open the install panel');
    await waitReady('[data-testid="orca-skill-install-panel"]');
    await page.waitForSelector('[data-testid="orca-skill-install-target-global-claude"]', { state: 'attached', timeout: 15000 });
    await settle();
  };
  const readerState = () => ev(() => ({
    toggle: document.querySelector('[data-testid="skill-lang-toggle"]')?.textContent.trim() ?? null,
    lang: document.querySelector('[data-testid="skill-lang-toggle"]')?.dataset.bodyLang ?? null,
    headings: [...document.querySelectorAll('[data-testid="skill-detail-body"] h1, [data-testid="skill-detail-body"] h2')].slice(0, 2).map((node) => node.textContent.trim()),
    scrollableCode: document.querySelectorAll('[data-testid="skill-detail-body"] pre').length,
  }));

  // ---------------------------------------------------------------------------
  // Baseline matrix. One PNG per cell; id = `<surface>--<state>--w<width>--<theme>`.
  // Every state is staged through the fake host and the baseline gate (hold / fail / hostFail on the
  // harness server) or the existing control endpoints; nothing in the DOM is edited by hand.
  // ---------------------------------------------------------------------------
  const tab = Object.fromEntries(C.tabs.map((one) => [one.id, one]));
  tab.list = tab.board;
  tab.map = tab['map-v2'];
  const bugKey = C.fixture.bug.key;
  const childKey = C.fixture.children[0].key;
  const toastSel = '[data-testid="shell-toast"]';
  const noticeSel = '[data-testid="orca-notice-toast"]';
  const cellId = (surface, state, width, theme) => `${surface}--${state}--w${width}--${theme}`;
  const wanted = (surface, state) => !C.only || C.only.split(',').some((prefix) => `${surface}--${state}`.startsWith(prefix));
  const rowFor = (surface, state, width, theme) => ({
    id: cellId(surface, state, width, theme), surface, state, width, theme,
    file: `${C.shotsDir}/${cellId(surface, state, width, theme)}.png`, status: 'shot',
  });
  const upsertRow = (row) => {
    const index = out.cells.findIndex((one) => one.id === row.id);
    if (index >= 0) out.cells.splice(index, 1);
    out.cells.push(row);
  };
  const recordAll = (surface, state, status, note) => {
    if (!wanted(surface, state)) return;
    for (const theme of C.themes) for (const width of C.widths) upsertRow({ ...rowFor(surface, state, width, theme), status, note });
    step(`record ${status} ${surface}--${state}`);
  };
  // Short waits for moments when the gate holds an answer (pending never reaches 0 then).
  const waitAttached = (selector, timeout = 8000) => page.waitForSelector(selector, { state: 'attached', timeout });
  const present = (selector) => ev((sel) => Boolean(document.querySelector(sel)), selector);
  const clickFast = async (selector, label) => {
    try {
      await page.click(selector, { label });
    } catch (err) {
      // Slice 4: name what actually sits at the target's centre, so a seam overlap is diagnosable from the manifest.
      const blocker = await ev((sel) => {
        const el = document.querySelector(sel);
        if (!el) return 'target gone';
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const d = (n) => (n ? `${n.tagName.toLowerCase()}.${String(n.className && n.className.baseVal !== undefined ? n.className.baseVal : n.className).replace(/\s+/g, '.').slice(0, 90)}${n.getAttribute('data-testid') ? `[${n.getAttribute('data-testid')}]` : ''}` : 'null');
        return `centre ${Math.round(r.left + r.width / 2)},${Math.round(r.top + r.height / 2)} rect ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} hit=${d(hit)} parent=${d(hit && hit.parentElement)} inside=${Boolean(hit && el.contains(hit))}`;
      }, selector).catch((e) => `probe failed: ${e}`);
      throw new Error(`${label || selector}: ${String(err && err.message ? err.message : err).split('\n')[0]} | ${blocker}`);
    }
    await settle(450, 20);
    step(`click ${label}`);
  };
  const ensureTab = async (one) => {
    if (!(await present(`[data-tab-id="${one.id}"][aria-selected="true"]`))) await clickFast(`[data-tab-id="${one.id}"]`, `open the ${one.id} tab`);
    await waitAttached(`[data-tab-id="${one.id}"][aria-selected="true"]`);
  };
  const bootWait = () => page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
  const reloadInto = async (theme) => {
    await page.reload();
    await bootWait();
    await setTheme(theme);
    await sleep(250);
  };
  const dismissToasts = async () => {
    for (let round = 0; round < 8; round += 1) {
      const left = await ev(() => {
        document.querySelectorAll('[data-testid="shell-toast-dismiss"], [data-testid="orca-notice-dismiss"]').forEach((button) => button.click());
        return document.querySelectorAll('[data-testid="shell-toast"], [data-testid="orca-notice-toast"]').length;
      });
      if (!left) return;
      await sleep(200);
    }
  };
  const holdRoutes = (routes) => Promise.all(routes.map((route) => gate({ action: 'hold', route })));
  const failRoutes = (routes) => Promise.all(routes.map((route) => gate({ action: 'fail', route, times: 'always' })));
  const releaseAll = async () => { await gate({ action: 'release' }); await settle(450, 60); };
  const clearAll = async () => { await gate({ action: 'clear' }); await settle(450, 60); };
  const switchWorkspace = async (cwd) => {
    await page.selectOption('select.ms-ws-select', cwd);
    await settle();
    step(`switch workspace ${path.basename(cwd)}`);
  };
  const ensureMap = async () => {
    if (!(await present('[data-testid="map-v2-wall"]'))) await selectMap(C.fixture.map);
  };
  const openDeliveryFor = async (key) => {
    await ensureTab(tab.list);
    await clickFast(`[data-testid="ticket-action-caret-${key}"]`, 'open split menu');
    await clickFast(`[data-testid="ticket-action-caret-${key}-confirm"]`, 'choose Confirm Dispatch');
    await waitAttached('[data-testid="orca-delivery-modal"][data-orca-step="confirm"]');
  };
  const closeDelivery = async () => {
    if (await present('[data-testid="orca-delivery-modal"]')) await clickFast('[data-testid="orca-delivery-cancel"]', 'cancel Confirm Dispatch');
    await deliveryClosed();
  };
  const closeQuickSkill = async () => {
    if (await present('[data-testid="quick-skill-float"]')) await clickFast('[data-testid="quick-skill-close-btn"]', 'close QuickSkillFloat');
  };
  // Clips are CSS-pixel viewport rectangles, read in the page right before the capture.
  const clipShell = () => {
    const top = document.querySelector('.ms-topbar')?.getBoundingClientRect();
    const bar = document.querySelector('.ms-tabbar')?.getBoundingClientRect();
    if (!top || !bar) throw new Error('top bar or tab strip not found');
    const y = Math.max(0, Math.floor(Math.min(top.top, bar.top)));
    return { x: 0, y, width: window.innerWidth, height: Math.ceil(Math.max(top.bottom, bar.bottom)) - y };
  };
  // UI-fit 2-18 removed the bottom status capsule; the cell now shows the strip where it used to sit (acceptance: nothing there).
  const clipStatusCapsule = () => {
    const main = document.querySelector('.ms-main')?.getBoundingClientRect();
    if (!main) throw new Error('main pane not found');
    const y = Math.max(0, Math.floor(main.bottom) - 40);
    return { x: 0, y, width: window.innerWidth, height: Math.min(window.innerHeight - y, 44) };
  };
  // UI-fit 4-A2a: with `--lang en` the DOM must really be English before the capture. Tab labels are the probe
  // (the shell is in every cell except shell--boot-error, which is checked by its English card copy); the
  // failure is fatal on purpose so a half-translated run never produces "English" cells.
  const assertEnglish = async (surface, state, width, theme) => {
    const seen = await ev(() => ({
      tabs: [...document.querySelectorAll('.ms-tabbar .ms-tab')].map((node) => (node.textContent || '').trim()),
      body: (document.body.textContent || '').replace(/\s+/g, ' ').slice(0, 4000),
    }));
    const zh = /[\u4e00-\u9fff]/;
    const labels = seen.tabs.filter(Boolean);
    const english = labels.length
      ? labels.some((label) => /^(List|Map V2|WorkRoute|Skills|Checks|Config)\b/.test(label)) && !labels.some((label) => zh.test(label))
      : /failed to start/.test(seen.body);
    if (!english) {
      out.error = `locale assertion failed for ${surface}--${state}--w${width}--${theme}: tabs=${JSON.stringify(labels)} body=${seen.body.slice(0, 200)}`;
      throw new Error(out.error);
    }
  };
  // UI-fit 4-A2a (D 组): Latin copy must not clip or burst its control. Every visible button, select and tab is
  // measured right before the capture: scrollWidth beyond clientWidth is recorded on the row (`textAudit`).
  const textAudit = () => ev(() => {
    const selector = '.ms-topbar .ms-btn, .ms-topbar select, .ms-tabbar .ms-tab, .ms-main .ms-btn, .ms-main button, .ms-main select, [role="dialog"] .ms-btn, [role="dialog"] button, [data-testid="orca-delivery-modal"] button, [data-testid="orca-delivery-modal"] .orca-seg-btn, .ms-tabbar select';
    const seen = new Set();
    const rows = [];
    for (const node of document.querySelectorAll(selector)) {
      if (!node.offsetParent || node.closest('[hidden]')) continue;
      const key = node.dataset.testid || `${node.tagName}:${(node.textContent || '').trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const style = getComputedStyle(node);
      rows.push({
        id: node.dataset.testid || (typeof node.className === 'string' ? node.className.split(' ').slice(0, 3).join('.') : node.tagName.toLowerCase()),
        text: (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48),
        w: Math.round(node.getBoundingClientRect().width), sw: node.scrollWidth, cw: node.clientWidth,
        overflowX: style.overflowX, ellipsis: style.textOverflow === 'ellipsis',
        clipped: node.scrollWidth > node.clientWidth + 1,
      });
    }
    return {
      checked: rows.length,
      clipped: rows.filter((row) => row.clipped),
      // Strips that scroll sideways or clip their last item (tab strip at 380 with six English tabs, top bar).
      containers: ['.ms-topbar', '.ms-tabbar', '.ms-pane-bar', '.ms-board-chip-rail'].map((selector) => {
        const node = document.querySelector(selector);
        return node ? { id: selector, sw: node.scrollWidth, cw: node.clientWidth, overflowX: getComputedStyle(node).overflowX, clipped: node.scrollWidth > node.clientWidth + 1 } : { id: selector, missing: true };
      }).filter((row) => !row.missing),
    };
  });
  const shootOne = async (surface, state, width, theme, options = {}) => {
    if (!wanted(surface, state)) return;
    const { expect, clip, held = false } = options;
    const row = rowFor(surface, state, width, theme);
    try {
      if (expect) await waitAttached(expect);
      await settle(450, held ? 20 : 300);
      if (C.locale === 'en') {
        await assertEnglish(surface, state, width, theme);
        row.textAudit = await textAudit();
      }
      const clipRect = clip ? await ev(clip) : undefined;
      await shot(row.id, clipRect);
    } catch (err) {
      if (out.error) throw err;
      row.status = 'not-reachable';
      row.note = String(err && err.message ? err.message : err).split('\n')[0].slice(0, 300);
      row.note += ` | on screen: ${await ev(() => [...document.querySelectorAll('.ms-main [data-testid], .ms-topbar [data-testid]')].map((node) => node.dataset.testid).filter((value, index, all) => all.indexOf(value) === index).slice(0, 60).join(' ')).catch(() => '?')}`;
    }
    upsertRow(row);
    step(`${row.status} ${row.id}`);
  };
  // Loops theme × width; `before` / `after` run once per combination (staging and clean-up). `widths` narrows
  // the widths for a cell that is only part of the matrix (prefs-popover, UI-fit 4-A2b).
  const shootCell = async (surface, state, options = {}) => {
    if (!wanted(surface, state)) return;
    const { expect, clip, before, after, held = false, widths = C.widths } = options;
    for (const theme of C.themes) {
      for (const width of widths) {
        await setViewport(width);
        await setTheme(theme);
        // Slice 4: a failing `before` records this variant as not-reachable (with the reason) instead of dropping
        // the rest of the group; the next variant re-runs `before` from a recovered page.
        if (before) {
          try {
            await before({ width, theme, state });
          } catch (err) {
            if (out.error) throw err;
            upsertRow(rowFor(cellId(surface, state, width, theme)), { status: 'not-reachable', note: `before: ${String(err && err.message ? err.message : err).slice(0, 400)}` });
            step(`before failed ${surface}--${state}--w${width}--${theme}`);
            await recover();
            continue;
          }
        }
        await shootOne(surface, state, width, theme, { expect, clip, held });
        if (after) {
          try {
            await after({ width, theme, state });
          } catch (err) {
            if (out.error) throw err;
            out.notes.push(`after ${surface}--${state}--w${width}--${theme}: ${String(err && err.message ? err.message : err).slice(0, 300)}`);
            await recover();
          }
        }
      }
    }
  };
  // One combination at a time, sharing a reload between several held cells.
  const eachCombo = async (run) => {
    for (const theme of C.themes) for (const width of C.widths) {
      await setViewport(width);
      await setTheme(theme);
      await run({ width, theme });
    }
  };
  const recover = async () => {
    try { await gate({ action: 'clear' }); } catch { /* server gone */ }
    try { await gate({ action: 'hostClear' }); } catch { /* server gone */ }
    await bootMode({ failBootstrap: false, message: '' });
    await reloadInto('light');
    await dismissToasts();
    await ensureTab(tab.list);
  };
  const group = async (name, run) => {
    const started = Date.now();
    try {
      await run();
    } catch (err) {
      out.notes.push(`${name}: ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 3).join(' | ')}`);
      step(`group ${name} failed: ${err && err.message ? err.message : err}`);
      // UI-fit 4-A2a: a failed locale assertion is fatal (out.error is already set) — no recover-and-continue.
      if (out.error) throw err;
      await recover();
    }
    step(`group ${name} done in ${Math.round((Date.now() - started) / 1000)} s`);
  };

  try {
  // ---- 0. cold start (fake host script is injected before any panel script runs) ----
  await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected }).catch(() => {});
  const added = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.fakeSource.replace('__INITIAL_THEME__', 'light') });
  injected = added.identifier;
  await setViewport(C.widths[C.widths.length - 1]);
  await page.goto(`${C.baseUrl}/panel/index.html`, { timeout: 30000 });
  await bootWait();
  await waitAttached(tab.list.ready);
  await settle();

  // ---- 1. content: the onboarding card is dismissed first so the pages are seen by themselves ----
  await group('content', async () => {
    await onboardingControl({ action: 'setIpcReady', ready: true });
    await waitAttached('[data-testid="onboarding-card"]', 3000).catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="onboarding-card"]'), undefined, { timeout: 10000 }).catch(() => {});
    await dismissToasts();
    await ensureTab(tab.list);
    await shootCell('list', 'content', { expect: tab.list.ready });
    await ensureTab(tab.map);
    await shootCell('map', 'content', { expect: '[data-testid="map-v2-wall"]', before: ensureMap });
    await ensureTab(tab.skills);
    await shootCell('skills', 'content', { expect: tab.skills.ready });
    await ensureTab(tab.checks);
    await shootCell('checks', 'content', { expect: tab.checks.ready });
    await ensureTab(tab.workroute);
    await shootCell('workroute.tickets', 'content', { expect: '[data-testid="workroute-list"]' });
    recordAll('workroute.orchestration', 'content', 'not-reachable', '编排运行列表需要真实 Orca 编排运行记录；harness 的 core 以 disableIpc 运行，拿不到任何运行，只能拍到空态（见 workroute.orchestration--empty）');
    await ensureTab(tab.settings);
    for (const sub of ['prefs', 'local', 'logs', 'all']) {
      await clickFast(`[data-testid="settings-section-${sub}"]`, `settings sub-tab ${sub}`);
      await shootCell(`settings.${sub}`, 'content', { expect: `[data-testid="settings-section-${sub}"][aria-selected="true"]` });
    }
    // ---- shell strips (dedicated cells; they are also visible in every page shot) ----
    await ensureTab(tab.list);
    await shootCell('shell.tabs', 'content', { expect: '.ms-tabbar', clip: clipShell });
    // UI-fit 4-A2b (S-33): the top-bar quick-preferences popover, 320 / 380 only (spec 8.1); host reference = the
    // tab-bar overflow menu. Escape closes it (AppShell.tsx key handler), the toggle click is the fallback.
    await shootCell('prefs-popover', 'content', {
      widths: [320, 380],
      expect: '[data-testid="prefs-popover"]:not([hidden])',
      before: async () => { await clickFast('[data-testid="prefs-popover-btn"]', 'open the quick-preferences popover'); },
      after: async () => {
        await page.keyboard.press('Escape');
        await settle(300, 20);
        if (await present('[data-testid="prefs-popover"]:not([hidden])')) await clickFast('[data-testid="prefs-popover-btn"]', 'close the quick-preferences popover');
      },
    });
    await shootCell('status-capsule', 'content', { expect: '.ms-main', clip: clipStatusCapsule });
    // ---- Confirm Dispatch, Quick Dispatch menu, QuickSkillFloat ----
    await shootCell('confirm-dispatch', 'content', {
      expect: '[data-testid="orca-delivery-modal"][data-orca-step="confirm"]',
      before: async () => openDeliveryFor(bugKey),
      after: async () => closeDelivery(),
    });
    // The 派发目标 field (with its inline error) sits below the tall prompt editor at every width, so the error
    // cell scrolls the modal to the error line; the content cell keeps the default scroll position.
    await shootCell('confirm-dispatch', 'error', {
      expect: '[data-testid="orca-delivery-targets-error"]',
      before: async () => {
        await failRoutes(['deck.deliver.targets']);
        await openDeliveryFor(bugKey);
        await ev(() => document.querySelector('[data-testid="orca-delivery-targets-error"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await settle(300, 20);
      },
      after: async () => { await closeDelivery(); await clearAll(); },
    });
    await shootCell('quick-dispatch-menu', 'content', {
      expect: `[data-testid="ticket-action-menu-${bugKey}"]`,
      before: async () => { await dismissToasts(); await clickFast(`[data-testid="ticket-action-caret-${bugKey}"]`, 'open the split menu'); },
      after: async () => { await page.keyboard.press('Escape'); await settle(300, 20); },
    });
    await shootCell('quick-skill-float', 'content', {
      expect: '[data-testid="quick-skill-float"]',
      before: async () => { await workrouteControl({ action: 'commandRunSkill' }); },
      after: async () => closeQuickSkill(),
    });
    await shootCell('quick-skill-float', 'empty', {
      expect: '[data-testid="quick-skill-empty"]',
      before: async () => {
        await workrouteControl({ action: 'commandRunSkill' });
        await waitAttached('[data-testid="quick-skill-filter-input"]');
        await page.fill('[data-testid="quick-skill-filter-input"]', 'zzzz-no-such-skill');
      },
      after: async () => closeQuickSkill(),
    });
  });

  // ---- 2. loading: the gate holds the worker's answer; the panel shows its own loading view ----
  await group('loading', async () => {
    await eachCombo(async ({ width, theme }) => {
      await holdRoutes(['deck.snapshot.read', 'deck.checks.list', 'deck.workroute.snapshot', 'deck.orchestration.snapshot']);
      await reloadInto(theme);
      await shootOne('list', 'loading', width, theme, { expect: '[data-testid="board-loading"]', held: true });
      await ensureTab(tab.map);
      await shootOne('map', 'loading', width, theme, { expect: '[data-testid="map-v2-loading-snapshot"]', held: true });
      await ensureTab(tab.checks);
      await shootOne('checks', 'loading', width, theme, { expect: '[data-testid="checks-loading"]', held: true });
      await ensureTab(tab.workroute);
      await shootOne('workroute.tickets', 'loading', width, theme, { expect: '[data-testid="workroute-loading"]', held: true });
      await clickFast('[data-testid="workroute-tab-orchestration"]', 'open the orchestration sub-tab');
      await shootOne('workroute.orchestration', 'loading', width, theme, { expect: '[data-testid="orch-loading"]', held: true });
      await releaseAll();
      // deck.prefs.get gates sync.start(): workspaces are resolved only after prefs load, so holding it across a
      // reload would leave the shell without a workspace. Settings panes are staged by holding their own routes,
      // and the prefs pane by holding a *later* deck.prefs.get behind its refresh button.
      await holdRoutes(['deck.settings.get', 'deck.logs.status']);
      await reloadInto(theme);
      await ensureTab(tab.settings);
      await clickFast('[data-testid="settings-section-local"]', 'settings sub-tab local');
      await shootOne('settings.local', 'loading', width, theme, { expect: '[data-testid="settings-refresh-btn"][disabled]', held: true });
      await clickFast('[data-testid="settings-section-logs"]', 'settings sub-tab logs');
      await shootOne('settings.logs', 'loading', width, theme, { expect: '[data-testid="logs-refresh-btn"][disabled]', held: true });
      await clickFast('[data-testid="settings-section-all"]', 'settings sub-tab all');
      await shootOne('settings.all', 'loading', width, theme, { expect: '[data-testid="settings-refresh-btn"][disabled]', held: true });
      await releaseAll();
      await clickFast('[data-testid="settings-section-prefs"]', 'settings sub-tab prefs');
      await holdRoutes(['deck.prefs.get']);
      await clickFast('[data-testid="prefs-refresh-btn"]', 'refresh prefs');
      await shootOne('settings.prefs', 'loading', width, theme, { expect: '[data-testid="prefs-refresh-btn"][disabled]', held: true });
      await releaseAll();
    });
    await reloadInto('light');
    await ensureTab(tab.list);
    recordAll('skills', 'loading', 'n/a', '技能页没有加载视图：SkillsList.tsx 只在 listLoading 时禁用重试按钮，列表区域不渲染任何 loading 状态');
  });

  // ---- 3. empty: a second, empty workspace in the host list; filters for the list-only surfaces ----
  await group('empty', async () => {
    await switchWorkspace(C.emptyWs);
    await ensureTab(tab.list);
    await shootCell('list', 'empty', { expect: '[data-testid="board-empty"]' });
    await ensureTab(tab.map);
    await shootCell('map', 'empty', { expect: '[data-testid="map-v2-empty-containers"]' });
    await ensureTab(tab.workroute);
    await shootCell('workroute.tickets', 'empty', { expect: '[data-testid="workroute-empty"]' });
    await clickFast('[data-testid="workroute-tab-orchestration"]', 'open the orchestration sub-tab');
    await shootCell('workroute.orchestration', 'empty', { expect: '[data-testid="orch-empty"]' });
    await clickFast('[data-testid="workroute-tab-tickets"]', 'back to the tickets sub-tab');
    await switchWorkspace(C.ws);
    await ensureTab(tab.skills);
    await shootCell('skills', 'empty', {
      expect: '[data-testid="skills-empty-filter"]',
      before: async () => { await page.fill('[data-testid="skills-search-input"]', 'zzzz-no-such-skill'); },
      after: async () => { await page.fill('[data-testid="skills-search-input"]', ''); await waitAttached(tab.skills.ready); },
    });
    await ensureTab(tab.settings);
    for (const sub of ['local', 'all']) {
      await clickFast(`[data-testid="settings-section-${sub}"]`, `settings sub-tab ${sub}`);
      await shootCell(`settings.${sub}`, 'empty', {
        expect: '[data-testid="tpl-empty-filter"]',
        before: async () => { await page.fill('[data-testid="template-filter-input"]', 'zzz-无匹配模板'); await settle(300, 20); },
        after: async () => { await page.fill('[data-testid="template-filter-input"]', ''); await settle(300, 20); },
      });
    }
    recordAll('checks', 'empty', 'n/a', '检查链由 core 固定给出，steps.length===0 的空态在真实 core 上不会出现');
    recordAll('settings.prefs', 'empty', 'n/a', '偏好面板没有空态：它总是渲染固定的偏好行');
    recordAll('settings.logs', 'empty', 'n/a', '日志面板没有空态：没有日志时也渲染状态卡片和操作按钮');
    await ensureTab(tab.list);
  });

  // ---- 4. error: the gate answers the worker route with {ok:false, code:"internal"} ----
  await group('error', async () => {
    await eachCombo(async ({ width, theme }) => {
      await failRoutes(['deck.snapshot.read', 'deck.checks.list', 'deck.skills.list', 'deck.workroute.snapshot', 'deck.settings.get', 'deck.logs.status']);
      await reloadInto(theme);
      await waitAttached('.ms-shell-root');
      await ensureTab(tab.workroute);
      await shootOne('workroute.tickets', 'error', width, theme, { expect: toastSel });
      await dismissToasts();
      await ensureTab(tab.list);
      await shootOne('list', 'error', width, theme, { expect: '.ms-board-inline-alert[role="alert"]' });
      await ensureTab(tab.checks);
      await shootOne('checks', 'error', width, theme, { expect: '[data-testid="checks-error-banner"]' });
      await ensureTab(tab.skills);
      await shootOne('skills', 'error', width, theme, { expect: '.ms-skills-list-error[role="alert"]' });
      await ensureTab(tab.settings);
      await clickFast('[data-testid="settings-section-local"]', 'settings sub-tab local');
      await shootOne('settings.local', 'error', width, theme, { expect: '.ms-settings-error[role="alert"]' });
      await clickFast('[data-testid="settings-section-logs"]', 'settings sub-tab logs');
      await shootOne('settings.logs', 'error', width, theme, { expect: '.ms-settings-error[role="alert"]' });
      await clickFast('[data-testid="settings-section-all"]', 'settings sub-tab all');
      await shootOne('settings.all', 'error', width, theme, { expect: '.ms-settings-error[role="alert"]' });
      await clickFast('[data-testid="settings-section-prefs"]', 'settings sub-tab prefs');
      await clearAll();
      await failRoutes(['deck.prefs.get']);
      await dismissToasts();
      await clickFast('[data-testid="prefs-refresh-btn"]', 'refresh prefs');
      await shootOne('settings.prefs', 'error', width, theme, { expect: toastSel });
      await dismissToasts();
      await clearAll();
      await failRoutes(['deck.tickets.mapDetail']);
      await reloadInto(theme);
      await waitAttached('.ms-shell-root');
      await ensureTab(tab.map);
      await ensureMap();
      await shootOne('map', 'error', width, theme, { expect: '[data-testid="map-v2-feed-error"]' });
      await clearAll();
    });
    await reloadInto('light');
    await ensureTab(tab.list);
    recordAll('workroute.orchestration', 'error', 'n/a', '编排快照读取失败被 loadOrchestration 吞掉（保留上一次快照），面板没有对应的错误视图');
  });

  // ---- 5. WorkRoute offline (host agents.list fails) and stale rows ----
  await group('workroute-offline-stale', async () => {
    await ensureTab(tab.workroute);
    await shootCell('workroute.tickets', 'offline', {
      expect: '[data-testid="workroute-live-unavailable"]',
      before: async () => { await gate({ action: 'hostFail', method: 'agents.list', times: 'always' }); await clickFast('[data-testid="workroute-refresh-btn"]', 'refresh WorkRoute'); },
      after: async () => { await gate({ action: 'hostClear', method: 'agents.list' }); await clickFast('[data-testid="workroute-refresh-btn"]', 'refresh WorkRoute'); await settle(450, 60); },
    });
    await shootCell('workroute.tickets', 'stale', {
      expect: '[data-testid="wr-row-103"]',
      before: async () => {
        const staged = await workrouteControl({ action: 'stageStale' });
        if (staged.staged) await clickFast('[data-testid="workroute-refresh-btn"]', 'refresh WorkRoute after removing the worktree');
        const expanded = await ev(() => document.querySelector('[data-testid="workroute-stale-toggle"]')?.getAttribute('aria-expanded') === 'true');
        if (!expanded) await clickFast('[data-testid="workroute-stale-toggle"]', 'reveal stale rows');
      },
      after: async () => { await clickFast('[data-testid="workroute-stale-toggle"]', 'collapse stale rows'); await settle(300, 20); },
    });
    recordAll('workroute.orchestration', 'offline', 'n/a', '编排台没有单独的离线态：harness 里 orch-unavailable 横幅在每张编排截图里都在（disableIpc），无法与其它状态区分');
    recordAll('workroute.orchestration', 'stale', 'n/a', 'stale（工作树已删除）是工单会话列表的行状态，编排台不渲染工单行');
    recordAll('map', 'offline', 'n/a', '地图页不读实时会话状态，没有离线态');
    recordAll('map', 'stale', 'n/a', 'stale 是 WorkRoute 工单行的状态，地图页不渲染');
    for (const surface of ['list', 'skills', 'checks', 'settings.prefs', 'settings.local', 'settings.logs', 'settings.all']) {
      recordAll(surface, 'offline', 'n/a', '该页面不依赖实时会话状态，没有离线态');
      recordAll(surface, 'stale', 'n/a', 'stale 是 WorkRoute 工单行的状态，该页面不渲染');
    }
    await ensureTab(tab.list);
  });

  // ---- 6. notices: every toast tone the panel raises, plus the host notice toast ----
  await group('notices', async () => {
    await dismissToasts();
    await shootCell('notice', 'success', {
      expect: `${toastSel}.is-success`,
      before: async () => { await dismissToasts(); await clickFast(`[data-testid="ticket-action-auto-${bugKey}"]`, 'Quick Dispatch'); },
      after: async () => dismissToasts(),
    });
    await workrouteControl({ action: 'setRelayMode', mode: 'ok' });
    await shootCell('notice', 'warning', {
      expect: '[data-testid="toast-action-ticket-worktree"]',
      before: async () => {
        await dismissToasts();
        await workrouteControl({ action: 'pushLiveUpdate', ticketKey: bugKey, terminalId: 'term-relay-live', state: 'working' });
        await waitAttached(`[data-testid="ticket-action-auto-${bugKey}"][data-live-state="working"]`);
        await clickFast(`[data-testid="ticket-action-auto-${bugKey}"]`, '查看终端 on a busy ticket');
      },
      after: async () => dismissToasts(),
    });
    await shootCell('notice', 'danger', {
      expect: `${toastSel}.is-danger`,
      before: async () => { await dismissToasts(); await failRoutes(['deck.deliver.send']); await clickFast(`[data-testid="ticket-action-auto-${childKey}"]`, 'Quick Dispatch'); },
      after: async () => { await dismissToasts(); await clearAll(); },
    });
    await worktreeControl({ action: 'setGitMode', git: true });
    await worktreeControl({ action: 'setCreateMode', mode: 'setup-decision' });
    await shootCell('notice', 'info', {
      expect: `${toastSel}.is-info`,
      before: async () => {
        await dismissToasts();
        await clickFast(`[data-testid="ticket-action-caret-${childKey}"]`, 'open split menu');
        await clickFast(`[data-testid="ticket-action-caret-${childKey}-worktree"]`, 'start in Ticket Worktree');
        await waitAttached('[data-testid="worktree-setup-alertdialog"]');
        await clickFast('[data-testid="worktree-setup-orca-btn"]', 'handle setup in Orca');
      },
      after: async () => dismissToasts(),
    });
    await worktreeControl({ action: 'setCreateMode', mode: 'ok' });
    await reloadInto('light');
    await ensureTab(tab.list);
    const hostNotice = (level, message) => ({
      expect: `${noticeSel}[data-level="${level}"]`,
      before: async () => { await dismissToasts(); await noticeControl({ level, message }); },
      after: async () => dismissToasts(),
    });
    await shootCell('notice', 'host-notice-info', hostNotice('info', '提示词已复制到剪贴板。'));
    await shootCell('notice', 'host-notice-warning', hostNotice('warning', '新终端已打开，但提示词可能未送达，请查看终端或重发。'));
    await shootCell('notice', 'host-notice-error', hostNotice('error', 'worker 数据目录不可写，本次操作未保存。'));
  });

  // ---- 7. boot error card ----
  await group('boot-error', async () => {
    await shootCell('shell', 'boot-error', {
      expect: '[data-testid="boot-error-card"]',
      before: async ({ theme }) => { await bootMode({ failBootstrap: true, message: '模拟 worker 启动失败（baseline harness）' }); await page.reload(); await waitAttached('[data-testid="boot-error-card"]', 20000); await setTheme(theme); },
      after: async () => { await bootMode({ failBootstrap: false, message: '' }); await reloadInto('light'); await ensureTab(tab.list); },
    });
  });

  // ---- 8. onboarding card: stages 1–4 and the dismiss capsule (changes the fake environment; kept last) ----
  await group('onboarding', async () => {
    await ensureTab(tab.list);
    await onboardingControl({ action: 'resetStage1' });
    await waitAttached('[data-testid="onboarding-card"][data-stage="1"]', 15000);
    await shootCell('onboarding', 'stage-1', { expect: '[data-testid="onboarding-card"][data-stage="1"]' });
    await clickFast('[data-testid="onb-install-all-btn"]', 'install all skills');
    await waitAttached('[data-testid="onb-post-install"]', 20000);
    await clickFast('[data-testid="onb-continue-btn"]', 'continue after install');
    await waitAttached('[data-testid="onboarding-card"][data-stage="2"]', 15000);
    await shootCell('onboarding', 'stage-2', { expect: '[data-testid="onboarding-card"][data-stage="2"]' });
    await clickFast('[data-testid="onb-backend-markdown"]', 'choose the markdown backend');
    await clickFast('[data-testid="onb-confirm-backend-btn"]', 'confirm the backend');
    await waitAttached('[data-testid="onboarding-card"][data-stage="3"]', 15000);
    await shootCell('onboarding', 'stage-3', { expect: '[data-testid="onboarding-card"][data-stage="3"]' });
    await onboardingControl({ action: 'writeIssueTracker' });
    await waitAttached('[data-testid="onboarding-card"][data-stage="4"]', 15000);
    await shootCell('onboarding', 'stage-4', { expect: '[data-testid="onboarding-card"][data-stage="4"]' });
    await clickFast('[data-testid="onb-dismiss-btn"]', 'dismiss the onboarding card');
    await waitAttached('[data-testid="onboarding-guide-pill"]');
    await shootCell('onboarding', 'capsule', { expect: '[data-testid="onboarding-guide-pill"]' });
    await clickFast('[data-testid="onboarding-guide-pill"]', 'reopen the onboarding card');
    await onboardingControl({ action: 'setIpcReady', ready: true });
    await page.waitForFunction(() => !document.querySelector('[data-testid="onboarding-card"]'), undefined, { timeout: 10000 }).catch(() => {});
    await dismissToasts();
    await ensureTab(tab.list);
  });

  // Rows for states the matrix does not define at all (so the manifest lists every cell of the grid).
  const FRAGMENT = {
    'shell.tabs': '顶栏与标签条是外壳片段，',
    'status-capsule': '底部状态胶囊原位置（UI-fit 2-18 已删除，验收 = 不再存在），',
    'confirm-dispatch': 'Confirm Dispatch 弹层',
    'quick-dispatch-menu': 'Quick Dispatch 下拉菜单',
    'quick-skill-float': 'QuickSkillFloat 浮层',
    notice: '提示条',
    onboarding: 'Onboarding Card',
  };
  for (const surface of Object.keys(FRAGMENT)) {
    for (const state of ['loading', 'empty', 'error', 'offline', 'stale']) {
      if (out.cells.some((row) => row.surface === surface && row.state === state)) continue;
      let why;
      if (state === 'offline' || state === 'stale') why = `${state} 是 WorkRoute 工单行的状态，${FRAGMENT[surface]}不渲染`;
      else if (surface === 'notice' && state === 'error') why = '面板自己的 toast 只有 success / warning / danger / info 四种 tone，没有 error；host 通知的 error 级别见 notice--host-notice-error';
      else why = `${FRAGMENT[surface]}没有 ${state} 态：它不自己读取数据，只由外壳或宿主触发显示`;
      recordAll(surface, state, 'n/a', why);
    }
  }
  recordAll('notice', 'content', 'n/a', '提示条按级别分态（success / warning / danger / info / host-notice-*），没有单独的 content 态');
  recordAll('onboarding', 'content', 'n/a', 'Onboarding Card 按阶段分态（stage-1 … stage-4、capsule），没有单独的 content 态');
  for (const state of ['offline', 'stale']) {
    if (!out.cells.some((row) => row.surface === 'confirm-dispatch' && row.state === state)) recordAll('confirm-dispatch', state, 'n/a', 'Confirm Dispatch 不读取实时会话状态');
  }
  out.cells.sort((a, b) => a.id.localeCompare(b.id));
  out.host = await hostState();
  out.opened = await ev(() => window.__orcaProbe.opened);
  } catch (err) {
    out.error = `${err && err.stack ? err.stack : err}`;
    out.slowestSteps = timings.sort((a, b) => b.ms - a.ms).slice(0, 15);
    out.diagnostics = await ev(() => ({
      url: location.href,
      mainText: (document.querySelector('.ms-main')?.textContent || '').replace(/\s+/g, ' ').slice(0, 1500),
      alerts: [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent.replace(/\s+/g, ' ').slice(0, 300)),
      testids: [...document.querySelectorAll('.ms-main [data-testid]')].map((node) => node.dataset.testid).slice(0, 80),
      lastCalls: window.__orcaProbe.calls.slice(-30).map((call) => `${call.name} ${call.status ?? ''} ${call.reqBytes}/${call.resBytes ?? ''}${call.chunked ? ` chunked×${call.chunked.chunks}` : ''}`),
      consoleErrors: window.__orcaProbe.consoleErrors.slice(-10),
      pageErrors: window.__orcaProbe.pageErrors.slice(-10),
      rejections: window.__orcaProbe.rejections.slice(-10),
    })).catch((diagErr) => ({ failed: String(diagErr && diagErr.message) }));
  } finally {
    await fs.writeFile(C.outFile, JSON.stringify(out, null, 2)).catch(() => {});
    try {
      await task.finish({ keep: [] });
    } catch (err) {
      out.finishError = String(err && err.message);
    }
  }
}
async function runBrowser(config, browser) {
  const outFile = path.join(config.tmpRoot, 'browser-results.json');
  const progressFile = `${outFile}.progress`;
  const source = `const CONFIG = ${JSON.stringify({ ...config, outFile, progressFile })};\n(${browserDriver.toString()})().catch((err) => { console.error(err); process.exitCode = 1; });`;
  const child = spawn(browser, ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  // The driver's progress lines are kept for the report and shown as they arrive.
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    process.stderr.write(chunk);
  });
  child.stdin.end(source);
  const timer = setTimeout(() => child.kill('SIGKILL'), 60 * 60 * 1000);
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  let results = null;
  try {
    results = JSON.parse(await fs.readFile(outFile, 'utf8'));
  } catch {}
  return { exitCode, stdout, stderr, results, progressFile };
}

// ---------------------------------------------------------------------------
// Entry point: build the harness, run the matrix in the browser, write the manifest.
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const browser = option('--browser', 'ego-browser');
  const only = option('--only', '');
  // Debug helpers: shrink the width × theme grid (the real run uses the full WIDTHS × THEMES).
  const widths = option('--widths', '').split(',').filter(Boolean).map(Number).filter((n) => WIDTHS.includes(n));
  const themes = option('--themes', '').split(',').filter(Boolean).filter((t) => THEMES.includes(t));
  const command = `node packages/mattpocock-deck/tests/baseline-shots.mjs${only ? ` --only ${only}` : ''}`;
  const startedAt = new Date().toISOString();
  await fs.rm(HARNESS_ROOT, { recursive: true, force: true });
  await fs.mkdir(HARNESS_ROOT, { recursive: true });
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  const harness = await buildHarness(HARNESS_ROOT);
  const fakeSource = FAKE_ORCA_SOURCE
    .replace('__LIMIT__', String(FRAME_LIMIT_BYTES))
    .replace('__THEMES__', JSON.stringify(ORCA_THEME_VARS))
    .replace('__FREEZE_CSS__', JSON.stringify(FREEZE_CSS))
    .replace("'__LOCALE__'", JSON.stringify(LOCALE));
  const config = {
    baseUrl: harness.baseUrl,
    tmpRoot: harness.root,
    realHome: harness.realHome,
    fixture: harness.fixture,
    ws: harness.ws,
    emptyWs: harness.emptyWs,
    widths: widths.length ? widths : WIDTHS,
    themes: themes.length ? themes : THEMES,
    height: VIEWPORT_HEIGHT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    tabs: TABS,
    shotsDir: SHOTS_DIR,
    styleDumpDir: null,
    spaceName: `mattpocock-deck baseline ${process.pid}`,
    fakeSource,
    locale: LOCALE,
    only,
  };
  const browserRun = await runBrowser(config, browser);
  const results = browserRun.results ?? {};
  const git = (...gitArgs) => {
    try {
      return execFileSync('git', ['-C', REPO_ROOT, ...gitArgs], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  const cells = Array.isArray(results.cells) ? results.cells : [];
  for (const row of cells) {
    if (row.status === 'shot' && !existsSync(row.file)) {
      row.status = 'not-reachable';
      row.note = 'the PNG is missing after the run';
    }
  }
  const count = (status) => cells.filter((row) => row.status === status).length;
  const manifest = {
    rows: cells,
    run: {
      repoHead: git('rev-parse', 'HEAD'),
      repoDirty: Boolean(git('status', '--porcelain', '--untracked-files=no')),
      command,
      startedAt,
      finishedAt: new Date().toISOString(),
      nodeVersion: process.version,
      deviceScaleFactor: DEVICE_SCALE_FACTOR,
      height: VIEWPORT_HEIGHT,
      locale: LOCALE,
      hostVars: ORCA_THEME_VARS,
      only: only || null,
      captureRetries: results.retries ?? null,
      driverError: results.error ?? null,
      driverNotes: Array.isArray(results.notes) ? results.notes : [],
    },
  };
  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`cells ${cells.length}: shot ${count('shot')}, not-reachable ${count('not-reachable')}, n/a ${count('n/a')}`);
  console.log(`manifest ${MANIFEST_PATH}`);
  for (const row of cells.filter((one) => one.status === 'not-reachable')) console.log(`  not-reachable ${row.id}: ${row.note}`);
  for (const note of manifest.run.driverNotes) console.log(`  driver note: ${note}`);
  if (results.error) console.error(`driver error: ${results.error}`);
  await fs.copyFile(path.join(harness.root, 'browser-results.json'), path.join(BASE, 'last-run.json')).catch(() => {});
  await harness.shutdown();
  await fs.rm(harness.root, { recursive: true, force: true });
  if (results.error || cells.length === 0) process.exitCode = 2;
}

// `MPD_BASELINE_NO_MAIN=1` lets a debug script import buildHarness without running the matrix.
if (process.env.MPD_BASELINE_NO_MAIN !== '1') {
  main().catch((err) => {
    console.error(err);
    process.exit(2);
  });
}
export { buildHarness, createDemoWorkspace, FAKE_ORCA_SOURCE, ORCA_THEME_VARS, FRAME_LIMIT_BYTES, FREEZE_CSS };
