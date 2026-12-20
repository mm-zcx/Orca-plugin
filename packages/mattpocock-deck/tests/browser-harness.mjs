#!/usr/bin/env node
// D7 browser gate for the Orca panel. The real panel bundle (plugins/mattpocock-deck/panel) runs in a real
// browser over a fake Orca frame bridge whose gateway enforces the host's 66,560-byte message limit on every
// request and answer; behind the gateway sit the real core bundle and RPC router on an isolated /tmp data
// directory with a temporary Markdown workspace.
//
//   node packages/mattpocock-deck/tests/browser-harness.mjs [--verify] [--browser ego-browser]
//
// --verify exits 1 when any gate fails. Screenshots and report.json go to SHOTS_DIR; everything else the
// run creates lives under one /tmp directory that is removed on exit.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DARK_LINK_FG, LIGHT_LINK_FG, controlBorderAuditPass, darkLinkFgPass } from './ui-fit-gates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '..', '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'mattpocock-deck');
// The skills version the shipped trees were hashed at; the managed manifest must carry it after an update.
const BUNDLED_SKILLS_VERSION = JSON.parse(readFileSync(path.join(WORKSPACE_ROOT, 'skills-source.json'), 'utf8')).version;
const PANEL_DIR = path.join(PLUGIN_ROOT, 'panel');

/** The shared panel↔worker channel limit (port-design G3). */
const FRAME_LIMIT_BYTES = 66_560;
const WIDTHS = [320, 380, 460];
const THEMES = ['light', 'dark'];
const VIEWPORT_HEIGHT = 760;
const SHOTS_DIR = '/tmp/orca-mattpocock-research/verify-shots';
// The run directory has a fixed name because its path is rendered into several screenshots (the workspace
// select, the delivery prompt, the install target). A stale copy from an interrupted run is removed first and
// the directory is still removed on exit. Set MPD_HARNESS_ROOT to run two harnesses side by side.
// Set MPD_STYLE_DUMP_DIR to also write DOM geometry + computed styles for a few shots (evidence for a diff).
const HARNESS_ROOT = process.env.MPD_HARNESS_ROOT || '/tmp/mpd-d7-harness-run';
// The engine stamps a random idempotency key and the wall-clock creation time into every ticket file, and the
// ticket views render those file heads. The fixture rewrites both to constants so the shots do not move.
const FIXED_CREATED = '2026-01-01T00:00:00.000Z';
/** Every frozen stamp: FIXED_CREATED plus one minute per creation rank. */
const FROZEN_STAMP_RE = /2026-01-01T00:\d{2}:00\.000Z/g;
// Screenshots must not depend on timing: no transition or animation may be caught mid-flight, the text caret
// never shows, and glyphs use grayscale antialiasing so LCD-text eligibility (which depends on compositing)
// cannot change between runs. Nothing in the panel is otherwise affected.
const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important;caret-color:transparent!important;-webkit-font-smoothing:antialiased!important}';
const LONG_BODY_BYTES = 72 * 1024;
const PANEL_FILES = ['index.html', 'app.css', 'app.js'];
const TABS = [
  { id: 'board', name: 'list', ready: '[data-testid="board-filters"]' },
  { id: 'map-v2', name: 'map', ready: '[data-testid="map-v2-root"]' },
  { id: 'workroute', name: 'workroute', ready: '[data-testid="workroute-root"]' },
];
const STATIC_PATHS = PANEL_FILES.map((file) => (file === 'index.html' ? '/panel/index.html' : `/panel/${file}`));

// The 22 theme variables Orca documents for frames. Their real values are not published with the app, so
// these are a representative GitHub-like light/dark pair; contrast numbers below hold for this palette.
const ORCA_THEME_VARS = {
  light: {
    '--orca-background': '#ffffff', '--orca-foreground': '#1f2328', '--orca-card': '#f6f8fa', '--orca-card-foreground': '#1f2328',
    '--orca-popover': '#ffffff', '--orca-popover-foreground': '#1f2328', '--orca-primary': '#0969da', '--orca-primary-foreground': '#ffffff',
    '--orca-secondary': '#eef1f4', '--orca-secondary-foreground': '#1f2328', '--orca-muted': '#f3f4f6', '--orca-muted-foreground': '#59636e',
    '--orca-accent': '#e7ebef', '--orca-accent-foreground': '#1f2328', '--orca-destructive': '#cf222e', '--orca-destructive-foreground': '#ffffff',
    '--orca-border': '#d0d7de', '--orca-input': '#d0d7de', '--orca-ring': '#0969da', '--orca-radius': '6px',
    '--orca-font-sans': 'system-ui, -apple-system, "Segoe UI", sans-serif', '--orca-font-mono': 'ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  dark: {
    '--orca-background': '#0d1117', '--orca-foreground': '#e6edf3', '--orca-card': '#161b22', '--orca-card-foreground': '#e6edf3',
    '--orca-popover': '#161b22', '--orca-popover-foreground': '#e6edf3', '--orca-primary': '#1f6feb', '--orca-primary-foreground': '#ffffff',
    '--orca-secondary': '#161b22', '--orca-secondary-foreground': '#e6edf3', '--orca-muted': '#161b22', '--orca-muted-foreground': '#8b949e',
    '--orca-accent': '#21262d', '--orca-accent-foreground': '#e6edf3', '--orca-destructive': '#f85149', '--orca-destructive-foreground': '#ffffff',
    '--orca-border': '#30363d', '--orca-input': '#30363d', '--orca-ring': '#1f6feb', '--orca-radius': '6px',
    '--orca-font-sans': 'system-ui, -apple-system, "Segoe UI", sans-serif', '--orca-font-mono': 'ui-monospace, SFMono-Regular, Menlo, monospace',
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

const report = { gates: [], facts: {}, shots: [], notes: [] };

function gate(id, title, pass, detail) {
  report.gates.push({ id, title, pass: Boolean(pass), detail });
}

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
  const dataDir = path.join(root, 'data');
  const realHome = path.join(root, 'home');
  const ws = path.join(root, 'demo-deck');
  await fs.mkdir(dataDir);
  await fs.mkdir(realHome);
  await fs.mkdir(ws);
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
  const workspace = { id: 'ws-demo', kind: 'folder', name: 'demo-deck', projectId: 'proj-demo', path: ws, branch: null, hostId: 'local' };
  const deletedWtPath = path.join(root, 'ticket-103-removed');
  await fs.mkdir(deletedWtPath, { recursive: true });
  let hostWorkspaces = [
    workspace,
    { id: 'ws-wt-del', kind: 'worktree', name: 'ticket-103-removed', projectId: 'proj-demo', path: deletedWtPath, branch: 'ticket-103-removed', hostId: 'local' },
  ];
  let agentsByWorkspace = {
    'ws-demo': [
      { terminalId: 'term-wr-live', title: 'Claude Live #101', agent: 'claude', state: 'working', stateStartedAt: Date.now() - 2000, sessionId: 'sid-wr-live' },
      { terminalId: 'term-wr-wait', title: 'Codex Wait #100', agent: 'codex', state: 'waiting', stateStartedAt: Date.now() - 3000, sessionId: 'sid-wr-wait' },
    ],
    'ws-wt-del': [],
  };
  const orca = {
    host: {
      has: (name) => ['workspace.list', 'workspace.readContext', 'workspace.open', 'workspace.create', 'terminal.list', 'terminal.focus', 'agents.list', 'agent.launch', 'terminal.sendText', 'statusBar.update'].includes(name),
      call: async (name, input) => {
        state.hostCalls.push({ name, input });
        switch (name) {
          case 'workspace.list': return { workspaces: hostWorkspaces, truncated: false };
          case 'workspace.readContext': return { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [{ id: 'term-1', title: 'zsh' }] };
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
  // Remove ticket-103-removed worktree so #103 enters worktree-deleted / stale
  hostWorkspaces = [workspace];
  workRouteRuntime.handleWorkspaceRemoved({ workspaceId: 'ws-wt-del', workspaceListId: 'ws-wt-del', kind: 'worktree', path: deletedWtPath });
  await workspaceSync.refreshFromHost();
  await workRouteRuntime.reconcileScope(ws);
  await refreshStatusBar();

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
    if (entry.resBytes > FRAME_LIMIT_BYTES) return reject('answer', entry.resBytes);
    return json(res, 200, { ok: true, result });
  }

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

  return { root, dataDir, realHome, ws, fixture, state, baseUrl, shutdown, listFiles, handlerCount: handlers.size };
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

/** The prompt text is long; the report keeps lengths and the first words instead. */
function t4Summary(t4) {
  const shorten = (text) => (typeof text === 'string' && text.length > 60 ? `${text.slice(0, 60).replace(/\s+/g, ' ')}… (${text.length} chars)` : text);
  const call = (entry) => ({ ...entry?.input, text: shorten(entry?.input?.text), prompt: shorten(entry?.input?.prompt) });
  return {
    preview: { ...t4?.preview, text: shorten(t4?.preview?.text) },
    targetInitial: t4?.targetInitial, targetType: t4?.targetType, targetLaunch: t4?.targetLaunch, typedChoice: t4?.typedChoice,
    afterCancel: t4?.afterCancel, sendsAfterCancel: t4?.sendsAfterCancel, hostCallsAfterCancel: t4?.hostCallsAfterCancel,
    done: t4?.done, typedDone: t4?.typedDone,
    sends: (t4?.sends ?? []).map(call), launches: (t4?.launches ?? []).map(call), typed: (t4?.typed ?? []).map(call),
  };
}

// ---- browser driver ------------------------------------------------------------------------------
// This function runs inside `ego-browser nodejs`, not here: it is serialised with CONFIG and everything it
// needs comes from that object, the ego-browser globals and Node built-ins.
async function browserDriver() {
  const fs = await import('node:fs/promises');
  const C = CONFIG;
  const out = { cold: [], tabs: [], scroll: [], visual: [], contrast: { light: {}, dark: {} }, t3: {}, t4: {}, quickDispatch: {}, splitControls: [], workroute: {}, multilineRelay: {}, newDemand: {}, quickSkill: {}, navCommands: {}, drafts: [], bigTicket: {}, denseTickets: [], reader: {}, narrowA11y: {}, shots: [], notes: [] };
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
  // Calls a deck RPC straight from the harness, bypassing the panel, the way a hostile caller would.
  const rpc = async (name, input) => (await fetch(`${C.baseUrl}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input, timeoutMs: 30000 }) }).then((response) => response.json()));
  const ev = (fn, arg) => (arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg));
  const setViewport = (width) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height: C.height, deviceScaleFactor: 2, mobile: false });
  const setTheme = async (theme) => {
    await ev((next) => window.__orcaHost.setTheme(next), theme);
    await sleep(150);
  };
  // Captures go through Page.captureScreenshot directly: the SDK's page.screenshot() resamples the 2x surface
  // down to 1x on the GPU, and that resampling is not bit-stable between two captures of the same frame. The
  // raw surface capture is; the PNGs are therefore 2x (device pixels).
  const capture = async (file) => {
    const result = await page.cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await fs.writeFile(file, Buffer.from(result.data, 'base64'));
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
  const shot = async (name) => {
    await snapScrollPorts();
    await capture(`${C.shotsDir}/${name}.png`);
    out.shots.push(`${name}.png`);
    await dumpStyles(name);
  };
  // Waits until no bridge call is in flight and no call other than a background poll has started for `quiet` ms.
  const settle = async (quiet = 450) => {
    let still = 0;
    for (let tick = 0; tick < 300 && still < quiet; tick += 1) {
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
  const closeEnvSettings = async () => {
    if (await ev(() => Boolean(document.querySelector('[data-testid="env-settings-view"]')))) {
      await click('[data-testid="env-settings-back-btn"]', 'close Env & Settings');
      await page.waitForSelector('[data-testid="env-settings-view"]', { state: 'detached', timeout: 8000 }).catch(() => {});
    }
  };
  const openEnvSettings = async (section) => {
    if (await ev(() => !document.querySelector('[data-testid="env-settings-view"]'))) {
      await click('[data-testid="env-settings-trigger-btn"]', 'open Env & Settings');
      await waitReady('[data-testid="env-settings-view"]');
    }
    if (section) {
      await click(`[data-testid="env-settings-tab-${section}"]`, `open Env & Settings ${section}`);
      await waitReady(`[data-testid="env-settings-pane-${section}"]:not([hidden])`);
    }
  };
  const openTab = async (tab) => {
    await closeEnvSettings();
    await click(`[data-tab-id="${tab.id}"]`, `open the ${tab.id} tab`);
    await waitReady(tab.ready);
  };
  const textOf = (selector) => ev((sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim(), selector);

  // Every element that can scroll vertically, with the whitelist the design allows for.
  const scrollAudit = () => {
    const WHITELIST_TAG = new Set(['PRE', 'CODE', 'TEXTAREA', 'TABLE']);
    const WHITELIST_ANCESTOR = 'pre, code, textarea, table, .ms-tabbar, .ms-quick-skill-list, .ms-ws-popover, .ms-dropdown-menu, .ms-skills-reader.is-in-float .ms-skills-reader-body';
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
    typePresent: Boolean(document.querySelector('[data-testid="orca-delivery-mode-type"]')),
    type: document.querySelector('[data-testid="orca-delivery-mode-type"]')?.dataset.available,
    selected: document.querySelector('input[name="orca-delivery-mode"]:checked')?.closest('label')?.dataset.testid ?? null,
    terminals: [...document.querySelectorAll('[data-testid="orca-delivery-terminal"] option')].map((option) => option.value),
    cwd: document.querySelector('.orca-subview-body .orca-path')?.textContent.trim() ?? null,
    sendDisabled: document.querySelector('[data-testid="orca-delivery-send"]')?.disabled ?? null,
  }));
  const ensureDeliveryPromptExpanded = async () => {
    const hasTextarea = await ev(() => Boolean(document.querySelector('[data-testid="orca-delivery-text"]')));
    if (!hasTextarea && (await ev(() => Boolean(document.querySelector('[data-testid="orca-delivery-prompt-toggle"]'))))) {
      await click('[data-testid="orca-delivery-prompt-toggle"]', 'expand Confirm Dispatch prompt editor');
      await waitReady('[data-testid="orca-delivery-text"]');
    }
  };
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

  try {
    // ---- 1. cold start in both themes ----------------------------------------------------------
    for (const theme of C.themes) {
      if (injected) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected });
      injected = (await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.fakeSource.replace('__INITIAL_THEME__', theme) })).identifier;
      await setViewport(C.widths.at(-1));
      const netMark = (await hostState()).net.length;
      const started = Date.now();
      if (theme === C.themes[0]) await page.goto(`${C.baseUrl}/panel/index.html`, { timeout: 30000 });
      else await page.reload({ timeout: 30000 });
      await page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
      await waitReady(C.tabs[0].ready);
      const probe = await ev(() => ({
        consoleErrors: window.__orcaProbe.consoleErrors,
        consoleWarnings: window.__orcaProbe.consoleWarnings,
        pageErrors: window.__orcaProbe.pageErrors,
        rejections: window.__orcaProbe.rejections,
        bootFailure: document.querySelector('[data-testid="boot-error-card"], [data-testid="deck-boot-error"], [data-testid="deck-boot-timeout"], [data-testid="orca-boot-failure"]')?.textContent ?? null,
        renderError: document.querySelector('[data-testid="render-error-card"], [data-testid="orca-render-error"]')?.textContent ?? null,
        scripts: [...document.scripts].map((script) => script.getAttribute('src') || '(inline)'),
        stylesheets: [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.getAttribute('href')),
      }));
      const net = (await hostState()).net.slice(netMark);
      out.cold.push({
        theme,
        bootMs: Date.now() - started,
        consoleErrors: probe.consoleErrors,
        consoleWarnings: probe.consoleWarnings,
        pageErrors: probe.pageErrors,
        rejections: probe.rejections,
        bootFailure: probe.bootFailure,
        renderError: probe.renderError,
        scripts: probe.scripts,
        stylesheets: probe.stylesheets,
        requests: [...new Set(net.map((entry) => entry.path))].sort(),
        httpErrors: net.filter((entry) => entry.status >= 400),
        forbidden: net.filter((entry) => /\/preload\.js|\/assets\/chunks\//.test(entry.path)).map((entry) => entry.path),
        applied: await ev(themeState),
      });
    }

    // ---- 2–3. five tabs and their sub-views at every width × theme -----------------------------
    const widest = C.widths.at(-1);
    for (const theme of C.themes) {
      await setTheme(theme);
      for (const width of C.widths) {
        await setViewport(width);
        const where = { width, theme };
        const contrast = async (state) => {
          if (width === widest) out.contrast[theme][state] = await ev(contrastAudit, TOKEN_PAIRS);
        };

        // 列表
        await openTab(C.tabs[0]);
        await audit({ ...where, state: 'list' });
        await contrast('list');
        if (width !== 380) await shot(`${width}-${theme}-list`);
        await openTicket(C.fixture.long);
        await audit({ ...where, state: 'list-ticket-detail' });
        if (width !== 380 && theme === 'light') await shot(`${width}-${theme}-ticket-detail`);
        await closeTicket();
        await click('[data-testid="new-demand-toggle-btn"]', 'open New Demand panel');
        await waitReady('[data-testid="board-open-create-btn"]');
        await click('[data-testid="board-open-create-btn"]', 'open the new ticket form');
        await waitReady('[data-testid="create-title-input"]');
        await audit({ ...where, state: 'list-create-form' });
        if (width === widest && theme === 'dark') await shot(`${width}-${theme}-create-form`);
        await click('xpath=//button[@data-testid="create-submit-btn"]/preceding-sibling::button[1]', 'cancel the new ticket form');
        await waitReady(C.tabs[0].ready);
        await openDelivery();
        await audit({ ...where, state: 'list-delivery-confirm' });
        await click('[data-testid="orca-delivery-cancel"]', 'cancel the delivery');
        await deliveryClosed();

        // 地图：先看默认选中的空规格，再切到有子票的地图
        await openTab(C.tabs[1]);
        await waitReady('[data-testid="map-v2-profile-header"]');
        await audit({ ...where, state: 'map-spec-empty' });
        await selectMap(C.fixture.map);
        await waitReady('[data-testid="map-v2-wall"]');
        await audit({ ...where, state: 'map' });
        await contrast('map');
        if (width !== 380) await shot(`${width}-${theme}-map`);
        await click('[data-testid="map-v2-card-open-01"]', 'open a sub-ticket from the wall');
        await waitReady('[data-testid="map-v2-detail-close-btn"]');
        await audit({ ...where, state: 'map-ticket-drawer' });
        if (width === widest && theme === 'dark') await shot(`${width}-${theme}-map-ticket`);
        await click('[data-testid="map-v2-detail-close-btn"]', 'close the sub-ticket');
        await waitReady('[data-testid="map-v2-wall"]');

        // 运行态 WorkRoute（含 320/380/460 × light/dark 零溢出、零嵌套滚与对比度审计）
        await openTab(C.tabs[2]);
        await audit({ ...where, state: 'workroute' });
        await contrast('workroute');
        if (width !== 380) await shot(`${width}-${theme}-workroute`);

        // 环境与设置三分区（env / skills / settings）
        await openEnvSettings('env');
        await audit({ ...where, state: 'checks' });
        await contrast('checks');
        if (width !== 380) await shot(`${width}-${theme}-checks`);

        await openEnvSettings('skills');
        await audit({ ...where, state: 'skills' });
        await contrast('skills');
        if (width !== 380) await shot(`${width}-${theme}-skills`);
        await openInstallPanel();
        await audit({ ...where, state: 'skills-install-panel' });
        if (!out.t3.bars) out.t3.bars = {};
        out.t3.bars[`${width}-${theme}`] = await ev(stickyBarState);
        if (width === widest && theme === 'light') await shot(`${width}-${theme}-t3-panel`);
        await click('[data-testid="orca-skill-install-cancel"]', 'close the install panel');
        await waitReady('[data-testid="env-settings-pane-skills"]');

        await openEnvSettings('settings');
        await audit({ ...where, state: 'settings' });
        await contrast('settings');
        if (width !== 380) await shot(`${width}-${theme}-settings`);
        await closeEnvSettings();

        // QuickSkillFloat 原地双语阅读器
        await click('[data-testid="quick-skill-trigger-btn"]', 'open QuickSkillFloat');
        await waitReady('[data-testid="quick-skill-float"]');
        await click('[data-testid="quick-skill-doc-wayfinder"]', 'open inline bilingual skill reader');
        await waitReady('[data-testid="skill-detail-reader"]');
        await audit({ ...where, state: 'skills-reader' });
        if (width === widest) await shot(`${width}-${theme}-skills-reader`);
        if (width === widest) out.reader[theme] = { opened: await readerState() };
        await click('[data-testid="skill-detail-back"]', 'return from reader to QuickSkillFloat list');
        await click('[data-testid="quick-skill-close-btn"]', 'close QuickSkillFloat');

        for (const tab of C.tabs) out.tabs.push({ ...where, tab: tab.id, rendered: true });
      }
    }

    // ---- skills reader: 中 / EN toggle inside QuickSkillFloat ------------------------------------
    await setTheme('light');
    await click('[data-testid="quick-skill-trigger-btn"]', 'open QuickSkillFloat for language toggle');
    await waitReady('[data-testid="quick-skill-float"]');
    await click('[data-testid="quick-skill-doc-wayfinder"]', 'open a skill to read');
    await waitReady('[data-testid="skill-detail-reader"]');
    await settle(900);
    const first = await readerState();
    await click('[data-testid="skill-lang-toggle"]', 'switch the skill language');
    await settle(900);
    const second = await readerState();
    await shot(`${widest}-light-skills-reader-${second.lang}`);
    await click('[data-testid="skill-lang-toggle"]', 'switch the skill language back');
    await settle(600);
    out.reader.toggle = { first, second, back: await readerState(), changed: JSON.stringify(first.headings) !== JSON.stringify(second.headings) };
    await click('[data-testid="skill-detail-back"]', 'close the reader');
    await click('[data-testid="quick-skill-close-btn"]', 'close QuickSkillFloat');

    // ---- 4. T3 skill installation (ticket #14: five states) --------------------------------------------------
    // Missing and outdated skills install in one click without a modal; only a locally modified skill asks, through the
    // inline alertdialog. (v0.1 asked for a confirmation before copying a missing skill; spec §5.5 dropped that modal, so
    // the old gate's confirm assertions moved to the conflict gate below.)
    const skillDir = `${C.realHome}/.claude/skills`;
    const skillsReadySel = '[data-testid="env-settings-pane-skills"]';
    const rowState = async (name) => {
      const res = await rpc('deck.skills.list', {});
      const entry = (res?.result?.skills ?? []).find((s) => s.name === name);
      return {
        status: entry?.status ?? null,
        badge: entry?.status === 'outdated' ? '待更新' : null,
        uninstalledBadge: !(entry?.installed),
      };
    };
    // Records whether the inline alertdialog was ever attached, so "no modal" is a measurement, not an absence of waits.
    const watchModal = () => ev(() => {
      window.__mpdModalSeen = false;
      window.__mpdConfirmWatch?.disconnect();
      window.__mpdConfirmWatch = new MutationObserver(() => {
        if (document.querySelector('[data-testid="orca-skill-install-confirm"]')) window.__mpdModalSeen = true;
      });
      window.__mpdConfirmWatch.observe(document.body, { childList: true, subtree: true });
    });
    const modalSeen = () => ev(() => {
      window.__mpdConfirmWatch?.disconnect();
      return Boolean(window.__mpdModalSeen);
    });
    // The panel learns about disk changes only through its own installs, so a fixture change is followed by a reload.
    const reopenSkills = async () => {
      await page.reload({ timeout: 30000 });
      await page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
      await waitReady(C.tabs[0].ready);
      await setTheme('light');
      await openEnvSettings('skills');
    };

    // 4a. missing → installed in one click, manifest written, no alertdialog on the way
    await setViewport(widest);
    await openEnvSettings('skills');
    const installedBefore = await exists(skillDir);
    await openInstallPanel();
    const toggleBefore = await textOf('[data-testid="orca-skill-install-toggle"]');
    const missing = await ev(() => [...document.querySelectorAll('[data-testid="orca-skill-install-skills"] label')].map((label) => label.textContent.trim()));
    const skill = missing[0];
    await click('[data-testid="orca-skill-install-skills"] label >> nth=0', 'pick one skill');
    await watchModal();
    await click('[data-testid="orca-skill-install-start"]', 'install the missing skill in one click');
    await waitReady('[data-testid="orca-skill-install-report"]');
    const modalBeforeReport = await modalSeen();
    const report = await textOf('[data-testid="orca-skill-install-report"]');
    const writtenAfterInstall = await exists(`${skillDir}/${skill}/SKILL.md`);
    const manifestAfterInstall = await touch('manifest', skill);
    const original = await touch('read', skill);
    await click('[data-testid="orca-skill-install-done"]', 'finish the installation');
    await waitReady(skillsReadySel);
    const afterInstall = await rowState(skill);
    const badgeGone = !afterInstall.uninstalledBadge;
    await openInstallPanel();
    const toggleAfter = await textOf('[data-testid="orca-skill-install-toggle"]');
    const startDisabledWhenReady = await ev(() => document.querySelector('[data-testid="orca-skill-install-start"]')?.disabled ?? null);
    await click('[data-testid="orca-skill-install-cancel"]', 'close the install panel');
    out.t3 = {
      bars: out.t3.bars, skill, missingCount: missing.length, toggleBefore, toggleAfter, modalBeforeReport, installedBefore, writtenAfterInstall,
      manifest: manifestAfterInstall.manifest && { schemaVersion: manifestAfterInstall.manifest.schemaVersion, skillsVersion: manifestAfterInstall.manifest.skillsVersion, lang: manifestAfterInstall.manifest.lang, entry: manifestAfterInstall.manifest.skills?.[skill] },
      report, badgeGone, afterInstall, startDisabledWhenReady,
    };

    // 4b. conflict: a local edit is kept; the overwrite asks first and lists the differing paths
    await touch('modify', skill);
    await reopenSkills();
    const conflictState = await rowState(skill);
    await openInstallPanel();
    const conflictRow = await textOf(`[data-testid="orca-skill-install-conflict-${skill}"]`);
    const keepOfferedBefore = await ev((name) => Boolean(document.querySelector(`[data-testid="orca-skill-install-conflict-keep-${name}"]`)), skill);
    await click(`[data-testid="orca-skill-install-conflict-overwrite-${skill}"]`, 'ask to overwrite the modified skill');
    await waitReady('[role="alertdialog"][data-testid="orca-skill-install-confirm"]');
    const confirm = await ev(() => ({
      text: document.querySelector('[data-testid="orca-skill-install-confirm"]')?.textContent.replace(/\s+/g, ' ').trim(),
      focus: document.activeElement?.getAttribute('data-testid'),
      fullPath: document.querySelector('#orca-skill-install-confirm-title .orca-path')?.textContent.trim(),
      skill: document.querySelector('[data-testid="orca-skill-install-confirm"]')?.dataset.skill ?? null,
      diff: [...document.querySelectorAll('[data-testid="orca-skill-install-confirm-diff"] li')].map((li) => li.textContent.trim()),
    }));
    await audit({ width: widest, theme: 'light', state: 't3-confirm' });
    out.contrast.light['t3-confirm'] = await ev(contrastAudit, TOKEN_PAIRS);
    await shot(`${widest}-light-t3-confirm`);
    await setTheme('dark');
    await audit({ width: widest, theme: 'dark', state: 't3-confirm' });
    out.contrast.dark['t3-confirm'] = await ev(contrastAudit, TOKEN_PAIRS);
    await shot(`${widest}-dark-t3-confirm`);
    await setTheme('light');
    await page.keyboard.press('Escape');
    await settle();
    const afterEscape = await ev(() => ({
      confirmGone: !document.querySelector('[data-testid="orca-skill-install-confirm"]'),
      panelOpen: Boolean(document.querySelector('[data-testid="orca-skill-install-panel"]')),
      focus: document.activeElement?.getAttribute('data-testid'),
    }));
    const modifiedKeptAfterEscape = (await touch('read', skill)).sha256 !== original.sha256;
    await click(`[data-testid="orca-skill-install-conflict-overwrite-${skill}"]`, 'ask again');
    await waitReady('[role="alertdialog"][data-testid="orca-skill-install-confirm"]');
    await click('[data-testid="orca-skill-install-confirm-ok"]', 'confirm the overwrite');
    await waitReady('[data-testid="orca-skill-install-report"]');
    const overwrittenReport = await textOf('[data-testid="orca-skill-install-report-overwritten"]');
    const restored = await touch('read', skill);
    await click('[data-testid="orca-skill-install-done"]', 'finish the overwrite');
    await waitReady(skillsReadySel);
    const afterOverwrite = await rowState(skill);
    out.t3.conflict = { conflictState, conflictRow, keepOfferedBefore, confirm, afterEscape, modifiedKeptAfterEscape, overwrittenReport, restored: restored.sha256 === original.sha256, afterOverwrite };

    // 4c. outdated: a managed skill behind the bundled version updates in one click, no alertdialog
    await touch('age', skill);
    await reopenSkills();
    const outdatedState = await rowState(skill);
    await openInstallPanel();
    const outdatedChip = await textOf('[data-testid="orca-skill-install-skills"] label[data-status="outdated"]');
    await click('[data-testid="orca-skill-install-skills"] label[data-status="outdated"]', 'pick the outdated skill');
    const updateLabel = await textOf('[data-testid="orca-skill-install-start"]');
    await watchModal();
    await click('[data-testid="orca-skill-install-start"]', 'update the outdated skill in one click');
    await waitReady('[data-testid="orca-skill-install-report"]');
    const outdatedModal = await modalSeen();
    const updatedReport = await textOf('[data-testid="orca-skill-install-report-updated"]');
    const agedManifest = await touch('manifest', skill);
    await click('[data-testid="orca-skill-install-done"]', 'finish the update');
    await waitReady(skillsReadySel);
    out.t3.outdated = { outdatedState, outdatedChip, updateLabel, outdatedModal, updatedReport, skillsVersion: agedManifest.manifest?.skillsVersion, afterUpdate: await rowState(skill) };

    // 4d. skill language apart from the interface language: switching marks the skill outdated, nothing is written until updated
    const prefsBefore = await touch('prefs', skill);
    await openInstallPanel();
    const langEnSelected = await ev(() => document.querySelector('[data-testid="orca-skill-install-lang-en"]')?.classList.contains('is-selected'));
    await click('[data-testid="orca-skill-install-lang-zh"]', 'switch the skill language to Chinese');
    await settle();
    const afterSwitch = {
      ...(await rowState(skill)),
      langZhSelected: await ev(() => document.querySelector('[data-testid="orca-skill-install-lang-zh"]')?.classList.contains('is-selected')),
      toggle: await textOf('[data-testid="orca-skill-install-toggle"]'),
      uiToggle: await textOf('[data-testid="env-settings-tab-skills"]'),
    };
    const unchangedAfterSwitch = (await touch('read', skill)).sha256 === original.sha256;
    const prefsAfterSwitch = await touch('prefs', skill);
    await click('[data-testid="orca-skill-install-skills"] label[data-status="outdated"]', 'pick the skill marked outdated by the language switch');
    await watchModal();
    await click('[data-testid="orca-skill-install-start"]', 'replace the English copy with the Chinese one');
    await waitReady('[data-testid="orca-skill-install-report"]');
    const langModal = await modalSeen();
    const zhCopy = await touch('read', skill);
    const zhManifest = await touch('manifest', skill);
    await click('[data-testid="orca-skill-install-done"]', 'finish the language switch');
    await waitReady(skillsReadySel);
    out.t3.lang = {
      langEnSelected, afterSwitch, unchangedAfterSwitch,
      prefsBefore: prefsBefore.prefs, prefsAfterSwitch: prefsAfterSwitch.prefs,
      langModal, replaced: zhCopy.sha256 !== original.sha256, manifestLang: zhManifest.manifest?.lang, afterUpdate: await rowState(skill),
    };

    // 4e. symlink-blocked: a skill directory that is a symbolic link is refused, overwrite included
    const linked = await touch('symlink', skill);
    const outsideBefore = await touch('read', skill);
    await reopenSkills();
    const blockedState = await rowState(skill);
    await openInstallPanel();
    const blockedRow = await textOf(`[data-testid="orca-skill-install-blocked-${skill}"]`);
    const overwriteOffered = await ev((name) => Boolean(document.querySelector(`[data-testid="orca-skill-install-conflict-overwrite-${name}"]`)), skill);
    await click(`[data-testid="orca-skill-install-blocked-copy-${skill}"]`, 'copy the folder path');
    await settle();
    const copyNotice = await textOf('[data-testid="orca-skill-install-blocked"] [role="status"]');
    const forced = await rpc('deck.skills.install', { skills: [skill], targetId: 'global-claude', overwrite: true });
    const afterForced = await touch('read', skill);
    await click('[data-testid="orca-skill-install-cancel"]', 'close the install panel');
    await closeEnvSettings();
    out.t3.blocked = {
      blockedState, blockedRow, overwriteOffered, copyNotice, forced,
      stillSymlink: afterForced.isSymlink === true,
      outsideIntact: outsideBefore.outsideSha256 !== null && afterForced.outsideSha256 === outsideBefore.outsideSha256, outside: Boolean(linked.outside),
    };

    // ---- 5. Quick Dispatch, Split Control geometry & Confirm Dispatch (#16) ------------------------
    // 5a. Split Control geometry & #dropdown-layer clamping on Board & Map V2 across widths
    await setTheme('light');
    for (const width of C.widths) {
      await setViewport(width);
      await openTab(C.tabs[0]);
      out.splitControls.push(await measureSplitControls('board', width));
    }
    await setViewport(320);
    await openTab(C.tabs[0]);
    const boardDropdown320 = await measureDropdownClamp(
      `[data-testid="ticket-action-caret-${C.fixture.bug.key}"]`,
      `[data-testid="ticket-action-menu-${C.fixture.bug.key}"]`,
    );
    await openTab(C.tabs[1]);
    await selectMap(C.fixture.map);
    out.splitControls.push(await measureSplitControls('map-v2', 320));
    const mapDropdown320 = await measureDropdownClamp(
      `[data-testid="map-v2-card-caret-${C.fixture.children[0].key}"]`,
      `[data-testid="map-v2-card-menu-${C.fixture.children[0].key}"]`,
    );
    await setViewport(widest);
    out.splitControls.push(await measureSplitControls('map-v2', widest));

    // 5b. Quick Dispatch (zero modal when ready) + exact host call sequence: agent.launch → terminal.focus
    await openTab(C.tabs[0]);
    const qdHostMark = (await hostState()).hostCalls.length;
    const qdSendMark = (await hostState()).deliverSends.length;
    await click(`[data-testid="ticket-action-auto-${C.fixture.bug.key}"]`, 'Quick Dispatch primary button');
    await settle(300);
    const qdModalOpened = await ev(() => Boolean(document.querySelector('[data-testid="orca-delivery-modal"]')));
    const qdToastText = await textOf('[data-testid="shell-toast"]');
    const qdAfterState = await hostState();
    const qdHostSeq = qdAfterState.hostCalls.slice(qdHostMark).map((c) => ({ name: c.name, input: c.input }));
    out.quickDispatch = {
      boardDropdown320,
      mapDropdown320,
      modalOpened: qdModalOpened,
      toastText: qdToastText,
      deliverSends: qdAfterState.deliverSends.slice(qdSendMark),
      hostSeq: qdHostSeq,
    };

    // 5c. Confirm Dispatch inline sheet with Sticky Footer, draft persistence & placeholder auto-selection
    await openDelivery();
    await waitReady('.orca-tab-host[hidden]');
    await ensureDeliveryPromptExpanded();
    const preview = await ev(() => ({
      title: document.querySelector('#orca-delivery-title')?.textContent.trim(),
      text: document.querySelector('[data-testid="orca-delivery-text"]')?.value ?? null,
      placeholders: document.querySelector('[data-testid="orca-delivery-placeholder-count"]')?.textContent.trim(),
      focus: document.activeElement?.getAttribute('data-testid'),
      sendDisabled: document.querySelector('[data-testid="orca-delivery-send"]')?.disabled,
    }));
    const targetInitial = await deliveryTarget();
    await contrastOf('light', 't4-preview');
    await shot(`${widest}-light-t4-preview`);
    await setViewport(320);
    await settle(200);
    await shot(`320-light-t4-preview`);
    out.t4Bars = { preview: { '320-light': await ev(stickyBarState) }, target: {} };
    await setViewport(widest);
    await setTheme('dark');
    await contrastOf('dark', 't4-preview');
    await settle(200);
    await shot(`${widest}-dark-t4-preview`);
    out.t4Bars.preview['460-dark'] = await ev(stickyBarState);
    out.t4Bars.target['460-dark'] = out.t4Bars.preview['460-dark'];
    await setTheme('light');

    // Cancel without sending → zero host calls / zero deliver sends
    const hostBeforeCancel = (await hostState()).hostCalls.length;
    const sendsBefore = (await hostState()).deliverSends.length;
    await click('[data-testid="orca-delivery-cancel"]', 'cancel the delivery');
    await deliveryClosed();
    const afterCancel = await ev(() => ({
      modalGone: !document.querySelector('[data-testid="orca-delivery-modal"]'),
      listVisible: Boolean(document.querySelector('[data-testid="board-ticket-list"]')),
    }));
    const afterCancelState = await hostState();

    // Second visit: edit prompt with 【填写复现步骤】, press Esc (draft persists), reopen → auto-selects 【填写复现步骤】!
    await openDelivery();
    await ensureDeliveryPromptExpanded();
    const draftWithPlaceholder = '请按说明排查：需要补全 【填写复现步骤】 再提交。';
    await page.fill('[data-testid="orca-delivery-text"]', draftWithPlaceholder);
    await settle(150);
    await page.keyboard.press('Escape');
    await deliveryClosed();
    await openDelivery();
    const placeholderRestore = await ev(() => {
      const ta = document.querySelector('[data-testid="orca-delivery-text"]');
      const val = ta?.value ?? '';
      const start = ta?.selectionStart ?? -1;
      const end = ta?.selectionEnd ?? -1;
      return {
        value: val,
        selectedText: start >= 0 && end > start ? val.slice(start, end) : '',
        activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
        resetVisible: Boolean(document.querySelector('[data-testid="orca-delivery-reset-draft"]')),
      };
    });
    // Now launch with agent 'glm' → clears draft on success & focuses launched terminal
    await page.fill('[data-testid="orca-delivery-text"]', preview.text || '请排查缺陷');
    await page.fill('[data-testid="orca-delivery-agent"]', 'glm');
    const launchHostMark = (await hostState()).hostCalls.length;
    await click('[data-testid="orca-delivery-send"]', 'send the prompt via T1 launch');
    await deliveryClosed();
    const done = await textOf('[data-testid="shell-toast"]');
    const launchSeq = (await hostState()).hostCalls.slice(launchHostMark).map((c) => ({ name: c.name, input: c.input }));
    await shot(`${widest}-light-t4-sent`);

    // Third visit: verify draft was cleared, then type a single-line prompt so T3a (type) renders with data-available="true" → sends to term-1!
    await openDelivery();
    await ensureDeliveryPromptExpanded();
    const afterDraftClearedText = await ev(() => document.querySelector('[data-testid="orca-delivery-text"]')?.value ?? null);
    const singleLinePrompt = '请排查单行故障';
    await page.fill('[data-testid="orca-delivery-text"]', singleLinePrompt);
    await settle(150);
    await waitReady('[data-testid="orca-delivery-mode-type"][data-available="true"]');
    await click('[data-testid="orca-delivery-mode-type"] input', 'choose the existing terminal mode');
    const targetType = await deliveryTarget();
    await page.selectOption('[data-testid="orca-delivery-terminal"]', 'term-1');
    const typedChoice = await deliveryTarget();
    await click('[data-testid="orca-delivery-mode-launch"] input', 'switch back to check launch selection');
    const targetLaunch = await deliveryTarget();
    await click('[data-testid="orca-delivery-mode-type"] input', 'choose existing terminal again');
    await page.selectOption('[data-testid="orca-delivery-terminal"]', 'term-1');
    await shot(`${widest}-light-t4-target-type`);
    const typeHostMark = (await hostState()).hostCalls.length;
    await click('[data-testid="orca-delivery-send"]', 'send the single-line prompt via T3a');
    await deliveryClosed();
    const typedDone = await textOf('[data-testid="shell-toast"]');
    const typeSeq = (await hostState()).hostCalls.slice(typeHostMark).map((c) => ({ name: c.name, input: c.input }));
    const finalState = await hostState();
    out.t4 = {
      preview, targetInitial, targetType, targetLaunch, typedChoice, afterCancel, done, typedDone,
      placeholderRestore,
      draftClearedAfterSend: afterDraftClearedText === preview.text,
      singleLinePrompt,
      launchSeq,
      typeSeq,
      sendsAfterCancel: afterCancelState.deliverSends.length - sendsBefore,
      hostCallsAfterCancel: afterCancelState.hostCalls.slice(hostBeforeCancel).map((call) => call.name),
      sends: finalState.deliverSends.slice(sendsBefore),
      launches: finalState.hostCalls.slice(hostBeforeCancel).filter((call) => call.name === 'agent.launch'),
      typed: finalState.hostCalls.slice(hostBeforeCancel).filter((call) => call.name === 'terminal.sendText'),
    };

    // ---- 6. a theme switch keeps what was typed ---------------------------------------------------
    const inputDrafts = [];
    for (const width of [320, widest]) {
      await setViewport(width);
      await setTheme('light');
      await openTab(C.tabs[0]);
      const read = () => ev(() => document.querySelector('[data-testid="board-search-input"]')?.value);
      await page.fill('[data-testid="board-search-input"]', `草稿保留-${width}`);
      const before = await read();
      await setTheme('dark');
      await settle(250);
      const dark = { value: await read(), ...(await ev(themeState)) };
      await shot(`${width}-dark-list-draft`);
      await setTheme('light');
      await settle(250);
      const light = { value: await read(), ...(await ev(themeState)) };
      inputDrafts.push({ input: 'board-search-input', width, before, dark, light });
      await click('[data-testid="new-demand-toggle-btn"]', 'open New Demand panel');
      await waitReady('[data-testid="board-open-create-btn"]');
      await click('[data-testid="board-open-create-btn"]', 'open the new ticket form');
      await waitReady('[data-testid="create-title-input"]');
      const readTitle = () => ev(() => document.querySelector('[data-testid="create-title-input"]')?.value);
      await page.fill('[data-testid="create-title-input"]', `新建工单草稿-${width}`);
      const titleBefore = await readTitle();
      await setTheme('dark');
      await settle(250);
      const titleDark = await readTitle();
      await setTheme('light');
      await settle(250);
      inputDrafts.push({ input: 'create-title-input', width, before: titleBefore, dark: { value: titleDark }, light: { value: await readTitle() } });
      await click('xpath=//button[@data-testid="create-submit-btn"]/preceding-sibling::button[1]', 'cancel the new ticket form');
      await waitReady(C.tabs[0].ready);
      // The search draft filters the list; drop it before the next round.
      await page.fill('[data-testid="board-search-input"]', '');
      await settle();
    }
    await openDelivery();
    await ensureDeliveryPromptExpanded();
    const readPrompt = () => ev(() => document.querySelector('[data-testid="orca-delivery-text"]')?.value);
    await page.fill('[data-testid="orca-delivery-text"]', '【工单】请诊断这个缺陷，草稿不应因换主题而丢失。');
    const promptBefore = await readPrompt();
    await setTheme('dark');
    await settle(250);
    const promptDark = await readPrompt();
    await setTheme('light');
    await settle(250);
    inputDrafts.push({ input: 'orca-delivery-text', width: widest, before: promptBefore, dark: { value: promptDark }, light: { value: await readPrompt() } });
    await click('[data-testid="orca-delivery-cancel"]', 'cancel the delivery');
    await deliveryClosed();
    out.drafts = inputDrafts;

    // ---- 7. dense and long bodies against the frame limit -----------------------------------------
    const readThrough = async (ticket) => {
      const mark = (await hostState()).rpc.length;
      await openTicket(ticket);
      const shown = await ev(() => {
        const body = document.querySelector('[data-testid="detail-body"]')?.textContent || '';
        return {
          chars: body.length,
          hasStart: body.includes('LONG-START 正文开头标记'),
          hasEnd: body.includes('LONG-END 正文结尾标记'),
          error: document.querySelector('.ms-main [role="alert"]')?.textContent.replace(/\s+/g, ' ').trim().slice(0, 240) ?? null,
        };
      });
      const calls = (await hostState()).rpc.slice(mark).map((call) => ({ name: call.name, resBytes: call.resBytes, chunked: call.chunked, status: call.status }));
      await closeTicket();
      return { title: ticket.title, shown, calls };
    };
    out.bigTicket = await readThrough(C.fixture.long);
    for (const ticket of [C.fixture.dense, C.fixture.jsonl]) {
      const result = await readThrough(ticket);
      const reads = result.calls.filter((call) => call.name === 'deck.chunk.read');
      out.denseTickets.push({ ...result, largestReadFrame: reads.reduce((max, call) => Math.max(max, call.resBytes || 0), 0), readFrames: reads.length });
    }

    // ---- 8. WorkRoute actions, real-time update & navigation handshake (Issue #17 / FS-19) ----------
    await setViewport(widest);
    await setTheme('light');
    await openTab(C.tabs[2]);
    const initialOrder = await ev(() => [...document.querySelectorAll('[data-testid="workroute-list"] > .ms-wr-row')].map((el) => `${el.dataset.testid}:${el.dataset.state}:${el.dataset.presence}`));
    const staleCollapsedInitially = await ev(() => Boolean(document.querySelector('[data-testid="workroute-history-toggle"]')) && !document.querySelector('[data-testid="wr-row-103"]'));

    // 8a. Live row click -> terminal.focus
    const hostMarkLive = (await hostState()).hostCalls.length;
    await click('[data-testid="wr-row-101"]', 'click live WorkRoute row #101');
    const focusCallsAfterClick = (await hostState()).hostCalls.slice(hostMarkLive).filter((c) => c.name === 'terminal.focus');

    // 8b. Exited row [打开工作区] -> workspace.open, [新开会话] -> agent.launch
    const hostMarkReopen = (await hostState()).hostCalls.length;
    await click('[data-testid="wr-open-ws-102"]', 'open workspace for exited WorkRoute row #102');
    const openWsCalls = (await hostState()).hostCalls.slice(hostMarkReopen).filter((c) => c.name === 'workspace.open');
    const hostMarkLaunch = (await hostState()).hostCalls.length;
    await click('[data-testid="wr-new-session-102"]', 'launch new session for exited WorkRoute row #102');
    const newSessionCalls = (await hostState()).hostCalls.slice(hostMarkLaunch).filter((c) => c.name === 'agent.launch');

    // 8c. Expand history & stale & click [清理记录] on worktree-deleted row #103 -> deck.workroute.dismiss
    await click('[data-testid="workroute-history-toggle"]', 'expand history & stale WorkRoute rows');
    const staleVisibleAfterToggle = await ev(() => Boolean(document.querySelector('[data-testid="wr-row-103"]')));
    const rpcMarkDismiss = (await hostState()).rpc.length;
    await click('[data-testid="wr-dismiss-103"]', 'dismiss worktree-deleted row #103');
    const dismissRpcCalled = (await hostState()).rpc.slice(rpcMarkDismiss).some((r) => r.name === 'deck.workroute.dismiss');
    const row103Gone = await ev(() => !document.querySelector('[data-testid="wr-row-103"]'));

    // 8d. Real-time update via deck.workroute.changed (no manual refresh)
    await workrouteControl({ action: 'pushLiveUpdate', ticketKey: '104', terminalId: 'term-wr-pushed' });
    await page.waitForSelector('[data-testid="wr-row-104"][data-state="blocked"]', { state: 'attached', timeout: 5000 });
    const livePushOrder = await ev(() => [...document.querySelectorAll('[data-testid="workroute-list"] > .ms-wr-row')].map((el) => `${el.dataset.testid}:${el.dataset.state}`));

    // 8e. open-workroute command navigation (visible panel -> switches tab + acks within 300ms, no accent hint)
    await openTab(C.tabs[0]);
    const rpcMarkNavVis = (await hostState()).rpc.length;
    const visCmd = await workrouteControl({ action: 'commandOpenWorkroute' });
    await page.waitForSelector('[data-tab-id="workroute"][aria-selected="true"]', { state: 'attached', timeout: 5000 });
    await sleep(380);
    const afterVisState = await hostState();
    const visAckCalled = afterVisState.rpc.slice(rpcMarkNavVis).some((r) => r.name === 'deck.intent.ack');
    const visStatusBar = afterVisState.statusBar['deck-workroute'] ?? null;

    // 8f. open-workroute command when panel hidden -> no ack within 300ms -> deck-workroute enters accent hint state
    await openTab(C.tabs[0]);
    await ev(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    });
    const rpcMarkNavHid = (await hostState()).rpc.length;
    const hidCmd = await workrouteControl({ action: 'commandOpenWorkroute' });
    await sleep(420);
    const afterHidState = await hostState();
    const hidAckCalled = afterHidState.rpc.slice(rpcMarkNavHid).some((r) => r.name === 'deck.intent.ack');
    const hidStatusBar = afterHidState.statusBar['deck-workroute'] ?? null;
    const tabStillBoardWhenHidden = await ev(() => document.querySelector('[data-tab-id="board"]')?.getAttribute('aria-selected') === 'true');
    await ev(() => {
      delete document.hidden;
    });

    out.workroute = {
      initialOrder,
      staleCollapsedInitially,
      focusCallsAfterClick,
      openWsCalls,
      newSessionCalls,
      staleVisibleAfterToggle,
      dismissRpcCalled,
      row103Gone,
      livePushOrder,
      visIntentId: visCmd.intent?.id ?? null,
      visAckCalled,
      visStatusBar,
      hidIntentId: hidCmd.intent?.id ?? null,
      hidAckCalled,
      hidStatusBar,
      tabStillBoardWhenHidden,
    };

    // ---- 8g. Issue #18: live Board card button labels (继续处理 / 查看终端), T3b relay, relay_failed Confirm Dispatch & busy toast ----
    await openTab(C.tabs[0]);
    const liveTicketKey = C.fixture.bug.key;
    const liveBtnSel = `[data-testid="ticket-action-auto-${liveTicketKey}"]`;
    // 8g-1: waiting live binding -> button becomes 继续处理; clicking invokes T3b CLI relay (never bare sendText) + focus
    await workrouteControl({ action: 'setRelayMode', mode: 'ok' });
    await workrouteControl({ action: 'pushLiveUpdate', ticketKey: liveTicketKey, terminalId: 'term-relay-live', state: 'waiting' });
    await page.waitForSelector(`${liveBtnSel}[data-live-state="waiting"]`, { state: 'attached', timeout: 5000 });
    const waitingLabel = await ev((sel) => ({
      long: document.querySelector(`${sel} .ms-long-cta`)?.textContent?.trim() ?? '',
      short: document.querySelector(`${sel} .ms-short-cta`)?.textContent?.trim() ?? '',
      hasPulse: Boolean(document.querySelector(`${sel} .ms-dot.is-pulse`)),
    }), liveBtnSel);
    const cliMarkWait = (await hostState()).cliCalls.length;
    const hostMarkWait = (await hostState()).hostCalls.length;
    await click(liveBtnSel, 'click 继续处理 for T3b multiline relay');
    await settle(250);
    const afterWaitState = await hostState();
    const t3bCalls = afterWaitState.cliCalls.slice(cliMarkWait);
    const waitHostCalls = afterWaitState.hostCalls.slice(hostMarkWait);

    // 8g-2: simulated relay_failed -> Confirm Dispatch opens with [新开终端发送] / [复制提示词] / [重试] and disabled bare sendText
    await workrouteControl({ action: 'setRelayMode', mode: 'fail' });
    await click(liveBtnSel, 'click 继续处理 with relay failure');
    await page.waitForSelector('[data-testid="orca-delivery-relay-recovery"]', { state: 'attached', timeout: 5000 });
    const relayFailedModal = await ev(() => ({
      reason: document.querySelector('[data-testid="orca-delivery-reason"]')?.textContent?.trim() ?? '',
      newTermText: document.querySelector('[data-testid="orca-delivery-relay-new-terminal"]')?.textContent?.trim() ?? '',
      copyText: document.querySelector('[data-testid="orca-delivery-relay-copy"]')?.textContent?.trim() ?? '',
      retryText: document.querySelector('[data-testid="orca-delivery-relay-retry"]')?.textContent?.trim() ?? '',
      typePresent: Boolean(document.querySelector('[data-testid="orca-delivery-mode-type"]')),
    }));
    await click('[data-testid="orca-delivery-cancel"]', 'close relay_failed Confirm Dispatch');
    await deliveryClosed();
    await workrouteControl({ action: 'setRelayMode', mode: 'ok' });

    // 8g-3: working live binding -> button becomes 查看终端 + pulse dot; clicking focuses only + persistent busy toast with [另开终端派发] & [新建 Ticket Worktree]
    await workrouteControl({ action: 'pushLiveUpdate', ticketKey: liveTicketKey, terminalId: 'term-relay-live', state: 'working' });
    await page.waitForSelector(`${liveBtnSel}[data-live-state="working"]`, { state: 'attached', timeout: 5000 });
    const workingLabel = await ev((sel) => ({
      long: document.querySelector(`${sel} .ms-long-cta`)?.textContent?.trim() ?? '',
      short: document.querySelector(`${sel} .ms-short-cta`)?.textContent?.trim() ?? '',
      hasPulse: Boolean(document.querySelector(`${sel} .ms-dot.is-pulse`)),
    }), liveBtnSel);
    const cliMarkBusy = (await hostState()).cliCalls.length;
    const hostMarkBusy = (await hostState()).hostCalls.length;
    await click(liveBtnSel, 'click 查看终端 on busy ticket');
    await page.waitForSelector('[data-testid="toast-action-ticket-worktree"]', { state: 'attached', timeout: 5000 });
    const busyToast = await ev(() => ({
      persist: document.querySelector('[data-testid="shell-toast"]')?.getAttribute('data-persist') ?? '',
      message: document.querySelector('[data-testid="shell-toast"] .ms-toast-msg')?.textContent?.trim() ?? '',
      forceNewLabel: document.querySelector('[data-testid="toast-action-force-new"]')?.textContent?.trim() ?? '',
      worktreeLabel: document.querySelector('[data-testid="toast-action-ticket-worktree"]')?.textContent?.trim() ?? '',
    }));
    const afterBusyState = await hostState();
    const busyCliCalls = afterBusyState.cliCalls.slice(cliMarkBusy);
    const busyHostCalls = afterBusyState.hostCalls.slice(hostMarkBusy);
    // Clean up the persistent busy toast so downstream gates observe fresh toasts.
    await ev(() => { document.querySelector('[data-testid="shell-toast-dismiss"]')?.click(); });
    await settle(150);

    out.multilineRelay = {
      liveTicketKey,
      waitingLabel,
      t3bCalls,
      waitHostCalls,
      relayFailedModal,
      workingLabel,
      busyToast,
      busyCliCalls,
      busyHostCalls,
    };
    // ---- 9. Onboarding Card (ticket #20: 4 stages <= 220px @ 320/380/460, CTAs, dismiss/reopen capsule, graduation) ----
    const onboardingControl = (body) => ev(
      async ({ baseUrl, body }) => (await fetch(`${baseUrl}/__harness/onboarding`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json(),
      { baseUrl: C.baseUrl, body },
    );
    const measureOnboardingStage = async (expectedStage) => {
      await page.waitForSelector(`[data-testid="onboarding-card"][data-stage="${expectedStage}"]`, { state: 'attached', timeout: 15000 });
      await settle(250);
      const heights = {};
      const overflows = {};
      for (const width of C.widths) {
        await setViewport(width);
        await settle(100);
        const m = await ev(() => {
          const card = document.querySelector('[data-testid="onboarding-card"]');
          const rect = card ? card.getBoundingClientRect() : null;
          const main = document.querySelector('.ms-main');
          return {
            height: rect ? Math.round(rect.height * 10) / 10 : null,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            mainOverflowX: main ? main.scrollWidth - main.clientWidth : 0,
          };
        });
        heights[width] = m.height;
        overflows[width] = Math.max(0, m.overflowX, m.mainOverflowX);
      }
      await setViewport(widest);
      const contrastByTheme = {};
      for (const theme of C.themes) {
        await setTheme(theme);
        await settle(100);
        const c = await ev(contrastAudit, TOKEN_PAIRS);
        contrastByTheme[theme] = (c.failing || []).filter((one) => !one.largeText && !one.disabled);
      }
      await setTheme('light');
      return { heights, overflows, contrastLow: contrastByTheme };
    };

    await setTheme('light');
    await setViewport(widest);
    await openTab(C.tabs[0]);
    await onboardingControl({ action: 'resetStage1' });
    const stage1 = await measureOnboardingStage(1);
    // FS-16: no postInstall blocking page; installing auto-advances to Stage 2 + Toast with [新开智能体会话] action
    await click('[data-testid="onb-install-all-btn"]', 'onboarding stage 1: install 27 skills');
    const stage2 = await measureOnboardingStage(2);
    const stage1AutoAdvanceToast = await ev(() => ({
      noPostInstallPage: !document.querySelector('[data-testid="onb-post-install"]') && !document.querySelector('[data-testid="onb-continue-btn"]'),
      toastText: document.querySelector('[data-testid="shell-toast"]')?.textContent?.trim() ?? null,
      hasNewSessionAction: Boolean(
        [...document.querySelectorAll('[data-testid="shell-toast"] button')].some((b) => (b.textContent || '').includes('新开智能体会话')),
      ),
    }));
    await ev(() => { document.querySelector('[data-testid="shell-toast-dismiss"]')?.click(); });
    await settle(150);

    const rpcMarkSelect = (await hostState()).rpc.length;
    if (await ev(() => Boolean(document.querySelector('[data-testid="onb-confirm-recommended-btn"]')))) {
      await click('[data-testid="onb-confirm-recommended-btn"]', 'onboarding stage 2: confirm recommended backend');
    } else {
      await click('[data-testid="onb-backend-markdown"]', 'onboarding stage 2: select markdown backend');
      await click('[data-testid="onb-confirm-backend-btn"]', 'onboarding stage 2: confirm backend');
    }
    const stage2SelectCalled = (await hostState()).rpc.slice(rpcMarkSelect).some((r) => r.name === 'deck.workspace.selectBackend');

    // FS-16 Order 3/4 swap: markdown checks pass immediately -> advances straight to Stage 4 (tracker:initialized)
    const stage4 = await measureOnboardingStage(4);
    const rpcMarkInit = (await hostState()).rpc.length;
    await click('[data-testid="onb-init-btn"]', 'onboarding stage 4: dispatch setupRun');
    await waitReady('[data-testid="onb-init-waiting"]');
    const stage4InitDispatched = (await hostState()).rpc.slice(rpcMarkInit).some((r) => r.name === 'deck.deliver.send');
    const stage4WaitingVisible = await ev(() => Boolean(document.querySelector('[data-testid="onb-init-waiting"]')));

    // Dismiss → topbar gear status dot (no topbar capsule) → EnvSettings env-onboarding-reentry reopens Stage 4
    await click('[data-testid="onb-dismiss-btn"]', 'onboarding: dismiss card');
    await settle(200);
    const reentryInfo = await ev(() => ({
      cardGone: !document.querySelector('[data-testid="onboarding-card"]'),
      gearDotTone: document.querySelector('[data-testid="env-settings-status-dot"]')?.getAttribute('data-tone') ?? null,
      legacyPillGone: !document.querySelector('[data-testid="onboarding-guide-pill"]'),
    }));
    await openEnvSettings('env');
    await waitReady('[data-testid="env-onboarding-reentry"]');
    await click('[data-testid="env-reopen-onboarding-btn"]', 'onboarding: reopen card from EnvSettings');
    await closeEnvSettings();
    await page.waitForSelector('[data-testid="onboarding-card"][data-stage="4"]', { state: 'attached', timeout: 10000 });
    const reopenedAtStage4 = await ev(() => document.querySelector('[data-testid="onboarding-card"]')?.dataset.stage === '4');

    // Write docs/agents/issue-tracker.md & flip IPC ready → graduation unmounts card (0px) + readiness toast
    await onboardingControl({ action: 'writeIssueTracker' });
    await onboardingControl({ action: 'setIpcReady', ready: true });
    await page.waitForFunction(() => !document.querySelector('[data-testid="onboarding-card"]'), undefined, { timeout: 10000 });
    await settle(250);
    const graduation = await ev(() => ({
      cardGone: !document.querySelector('[data-testid="onboarding-card"]'),
      toastText: document.querySelector('[data-testid="shell-toast"]')?.textContent?.trim() ?? null,
    }));

    out.onboarding = {
      stage1,
      stage1AutoAdvanceToast,
      stage2,
      stage2SelectCalled,
      stage4,
      stage4InitDispatched,
      stage4WaitingVisible,
      reentryInfo,
      reopenedAtStage4,
      graduation,
    };
    // ---- 9. Issue #21: New Demand Dual Cards, QuickSkillFloat & new-demand / run-skill nav -------
    // 9a. new-demand command when panel visible -> switches to board + opens NewDemandCards + acks within 300ms
    await openTab(C.tabs[2]); // start on workroute tab
    const rpcMarkNdVis = (await hostState()).rpc.length;
    await workrouteControl({ action: 'commandNewDemand' });
    await page.waitForSelector('[data-testid="new-demand-panel"]', { state: 'attached', timeout: 5000 });
    await sleep(380);
    const ndVisState = await hostState();
    const ndVisAck = ndVisState.rpc.slice(rpcMarkNdVis).some((r) => r.name === 'deck.intent.ack');
    const ndVisBoardSelected = await ev(() => document.querySelector('[data-tab-id="board"]')?.getAttribute('aria-selected') === 'true');
    const ndVisStatusBar = ndVisState.statusBar['deck-workroute'] ?? null;

    // 9b. New Demand Dual Cards across 320 / 380 / 460 px × light / dark
    const demandMatrix = [];
    for (const theme of C.themes) {
      await setTheme(theme);
      for (const width of C.widths) {
        await setViewport(width);
        await sleep(120);
        const geom = await ev(() => {
          const lineTops = (el) => {
            const rg = document.createRange();
            rg.selectNodeContents(el);
            return [...rg.getClientRects()].map((r) => Math.round(r.top));
          };
          const canvas = document.createElement('canvas');
          const mctx = canvas.getContext('2d');
          const demandTitles = [...document.querySelectorAll('.ms-demand-name')].map((el) => ({
            text: el.textContent,
            lines: new Set(lineTops(el)).size,
            w: Math.round(el.getBoundingClientRect().width * 10) / 10,
          }));
          const demandChain = [...document.querySelectorAll('.ms-demand-chain')].map((ch) => ({
            text: ch.textContent,
            lines: new Set(lineTops(ch)).size,
            tokens: [...ch.querySelectorAll('.ms-chain-token')].map((t) => {
              const r = t.getBoundingClientRect();
              const cs = getComputedStyle(t);
              mctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
              const tw = mctx.measureText(t.textContent).width;
              return {
                text: t.textContent,
                w: Math.round(r.width * 10) / 10,
                textW: Math.round(tw * 10) / 10,
                rects: lineTops(t).length,
              };
            }),
          }));
          const grid = document.querySelector('[data-testid="demand-dual-grid"]');
          const gridCols = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length : 0;
          const cardHeights = [...document.querySelectorAll('.ms-demand-card')].map((c) => Math.round(c.getBoundingClientRect().height));
          // Selected card lead link contrast
          const leadEl = document.querySelector('.ms-demand-card.is-selected .ms-chain-token.is-lead');
          const cardEl = document.querySelector('.ms-demand-card.is-selected');
          let leadContrast = null;
          if (leadEl && cardEl) {
            const cc = document.createElement('canvas');
            cc.width = cc.height = 1;
            const cctx = cc.getContext('2d', { willReadFrequently: true });
            const parseColor = (css) => {
              cctx.clearRect(0, 0, 1, 1);
              cctx.fillStyle = css;
              cctx.fillRect(0, 0, 1, 1);
              const d = cctx.getImageData(0, 0, 1, 1).data;
              return [d[0], d[1], d[2]];
            };
            const lum = ([r, g, b]) => {
              const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
              return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
            };
            const fg = parseColor(getComputedStyle(leadEl).color);
            const bg = parseColor(getComputedStyle(cardEl).backgroundColor);
            const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
            leadContrast = Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
          }
          return { demandTitles, demandChain, gridCols, cardHeights, leadContrast };
        });
        const scrollRes = await ev(scrollAudit);
        const visRes = await ev(visualAudit);
        const contrastRes = await ev(contrastAudit, TOKEN_PAIRS);
        demandMatrix.push({
          theme,
          width,
          ...geom,
          unexpectedScrollers: scrollRes.unexpected.length,
          overflow: visRes.pageScrollWidth > visRes.viewport,
          clippedControls: visRes.clippedControls.length,
          contrastFailing: contrastRes.failing.filter((f) => !f.disabled && !f.largeText),
        });
      }
    }

    // 9c. Select Implement card, enter demand text, submit via Quick Dispatch (no modal)
    await setTheme('light');
    await setViewport(380);
    await sleep(100);
    await click('[data-testid="demand-card-implement"]', 'select Implement flow card');
    const implementSelected = await ev(() => ({
      checked: document.querySelector('[data-testid="demand-card-implement"]')?.getAttribute('aria-checked'),
      ctaText: document.querySelector('[data-testid="demand-dispatch-btn"]')?.textContent?.trim(),
    }));
    await page.fill('[data-testid="new-demand-textarea"]', '支持多工作区并发派发需求测试\n第二行详细补充');
    await sleep(80);
    const textareaNoScroll = await ev(() => {
      const ta = document.querySelector('[data-testid="new-demand-textarea"]');
      return ta ? { scrollH: ta.scrollHeight, clientH: ta.clientHeight, ok: ta.scrollHeight <= ta.clientHeight + 2 } : null;
    });
    const ndDeliverMark = (await hostState()).deliverSends.length;
    await click('[data-testid="demand-dispatch-btn"]', 'dispatch Implement demand via Quick Dispatch');
    await sleep(250);
    const ndModalOpened = await ev(() => Boolean(document.querySelector('[data-testid="orca-delivery-modal"]')));
    const ndDeliverCalls = (await hostState()).deliverSends.slice(ndDeliverMark);

    out.newDemand = {
      matrix: demandMatrix,
      implementSelected,
      textareaNoScroll,
      modalOpened: ndModalOpened,
      deliverCalls: ndDeliverCalls.map((c) => ({ strategy: c?.strategy, textHead: String(c?.text ?? '').slice(0, 60), hasSection: String(c?.text ?? '').includes('## 需求描述\n支持多工作区并发派发需求测试') })),
    };

    // 9d. run-skill command when panel visible -> opens QuickSkillFloat (all 27 skills) + acks within 300ms
    const rpcMarkQsVis = (await hostState()).rpc.length;
    await workrouteControl({ action: 'commandRunSkill' });
    await page.waitForSelector('[data-testid="quick-skill-float"]', { state: 'attached', timeout: 5000 });
    await sleep(380);
    const qsVisState = await hostState();
    const qsVisAck = qsVisState.rpc.slice(rpcMarkQsVis).some((r) => r.name === 'deck.intent.ack');
    const qsVisStatusBar = qsVisState.statusBar['deck-workroute'] ?? null;
    const qsAllCount = await ev(() => document.querySelectorAll('[data-testid^="quick-skill-item-"]').length);

    const qsAudits = [];
    for (const theme of C.themes) {
      await setTheme(theme);
      for (const width of [320, 380]) {
        await setViewport(width);
        await sleep(100);
        const s = await ev(scrollAudit);
        const v = await ev(visualAudit);
        const c = await ev(contrastAudit, TOKEN_PAIRS);
        qsAudits.push({
          theme,
          width,
          unexpectedScrollers: s.unexpected.length,
          overflow: v.pageScrollWidth > v.viewport,
          clippedControls: v.clippedControls.length,
          contrastFailing: c.failing.filter((f) => !f.disabled && !f.largeText),
        });
      }
    }

    // Filter & click /code-review -> dispatches '/code-review' via Quick Dispatch
    await setTheme('light');
    await setViewport(380);
    await page.fill('[data-testid="quick-skill-filter-input"]', 'code-review');
    await sleep(80);
    const qsFilteredCount = await ev(() => document.querySelectorAll('[data-testid^="quick-skill-item-"]').length);
    const qsDeliverMark = (await hostState()).deliverSends.length;
    await click('[data-testid="quick-skill-item-code-review"]', 'pick /code-review in QuickSkillFloat');
    await sleep(250);
    const qsClosedAfterPick = await ev(() => !document.querySelector('[data-testid="quick-skill-float"]'));
    const qsDeliverCalls = (await hostState()).deliverSends.slice(qsDeliverMark);

    out.quickSkill = {
      allCount: qsAllCount,
      filteredCount: qsFilteredCount,
      audits: qsAudits,
      closedAfterPick: qsClosedAfterPick,
      deliverCalls: qsDeliverCalls.map((c) => ({ strategy: c?.strategy, text: c?.text })),
    };

    // 9e. Hidden panel new-demand & run-skill -> no ack -> 300ms accent hint in deck-workroute
    await ev(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    });
    const rpcMarkNdHid = (await hostState()).rpc.length;
    await workrouteControl({ action: 'commandNewDemand' });
    await sleep(420);
    const ndHidState = await hostState();
    const ndHidAck = ndHidState.rpc.slice(rpcMarkNdHid).some((r) => r.name === 'deck.intent.ack');
    const ndHidStatusBar = ndHidState.statusBar['deck-workroute'] ?? null;

    const rpcMarkQsHid = (await hostState()).rpc.length;
    await workrouteControl({ action: 'commandRunSkill' });
    await sleep(420);
    const qsHidState = await hostState();
    const qsHidAck = qsHidState.rpc.slice(rpcMarkQsHid).some((r) => r.name === 'deck.intent.ack');
    const qsHidStatusBar = qsHidState.statusBar['deck-workroute'] ?? null;
    await ev(() => {
      delete document.hidden;
    });

    out.navCommands = {
      ndVisAck,
      ndVisBoardSelected,
      ndVisStatusBar,
      qsVisAck,
      qsVisStatusBar,
      ndHidAck,
      ndHidStatusBar,
      qsHidAck,
      qsHidStatusBar,
    };

    // 10. Issue #19: Ticket Worktree (non-Git disabled, Git dropdown -> setup alertdialog -> skip retry -> existing jump + folded -c2, >=4 concurrency banner, WorkRoute worktree-deleted rebuild)
    const worktreeControl = (payload) => page.evaluate(async ({ baseUrl, payload }) => {
      const res = await fetch(`${baseUrl}/__harness/worktree`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.json();
    }, { baseUrl: C.baseUrl, payload });

    const wtTargetKey = C.fixture.children[0].key;
    const dismissAllToastsAndScroll = async (sel) => {
      await ev((targetSel) => {
        document.querySelector('[data-testid="shell-toast-dismiss"]')?.click();
        if (targetSel) document.querySelector(targetSel)?.scrollIntoView({ block: 'center' });
      }, sel);
      await sleep(120);
    };

    await setTheme('light');
    await setViewport(380);
    await click('[role="tab"][data-tab-id="board"]', 'switch to board for ticket-worktree gate');
    await page.waitForSelector(`[data-testid="ticket-action-caret-${wtTargetKey}"]`, { state: 'visible', timeout: 5000 });

    // 10a. Non-Git folder: dropdown item disabled with clear reason
    await worktreeControl({ action: 'setGitMode', git: false });
    await sleep(250);
    await dismissAllToastsAndScroll(`[data-testid="ticket-action-caret-${wtTargetKey}"]`);
    await click(`[data-testid="ticket-action-caret-${wtTargetKey}"]`, 'open split menu in non-Git folder');
    const wtMenuSel = `[data-testid="ticket-action-caret-${wtTargetKey}-worktree"]`;
    await page.waitForSelector(wtMenuSel, { state: 'visible', timeout: 5000 });
    const nonGitItem = await ev((sel) => {
      const el = document.querySelector(sel);
      return el ? { disabled: el.disabled, text: el.textContent?.trim(), title: el.getAttribute('title') } : null;
    }, wtMenuSel);
    await page.keyboard.press('Escape');
    await sleep(100);

    // 10b. Git project + unresolved setup script -> inline alertdialog (NEVER window.confirm) -> retry with setup:"skip"
    await worktreeControl({ action: 'setGitMode', git: true });
    await worktreeControl({ action: 'setCreateMode', mode: 'setup-decision' });
    await sleep(250);
    await dismissAllToastsAndScroll(`[data-testid="ticket-action-caret-${wtTargetKey}"]`);
    await click(`[data-testid="ticket-action-caret-${wtTargetKey}"]`, 'open split menu in Git project');
    await page.waitForSelector(wtMenuSel, { state: 'visible', timeout: 5000 });
    const gitItemBefore = await ev((sel) => {
      const el = document.querySelector(sel);
      return el ? { disabled: el.disabled, text: el.textContent?.trim() } : null;
    }, wtMenuSel);
    const wtHostMark = (await hostState()).hostCalls.length;
    await click(wtMenuSel, 'click Start in Ticket Worktree (hits setup decision)');
    await page.waitForSelector('[data-testid="worktree-setup-alertdialog"]', { state: 'visible', timeout: 5000 });
    const setupDialog = await ev(() => {
      const el = document.querySelector('[data-testid="worktree-setup-alertdialog"]');
      return el ? { role: el.getAttribute('role'), text: el.textContent?.trim(), hasSkipBtn: Boolean(document.querySelector('[data-testid="worktree-setup-skip-btn"]')) } : null;
    });
    const hostCallsBeforeSkip = (await hostState()).hostCalls.slice(wtHostMark).filter((c) => c.name === 'workspace.create');
    await dismissAllToastsAndScroll('[data-testid="worktree-setup-skip-btn"]');
    await click('[data-testid="worktree-setup-skip-btn"]', 'confirm Skip setup & create');
    await sleep(350);
    const setupDialogGone = await ev(() => !document.querySelector('[data-testid="worktree-setup-alertdialog"]'));
    const hostCallsAfterSkip = (await hostState()).hostCalls.slice(wtHostMark).filter((c) => c.name === 'workspace.create');

    // 10c. Re-open dropdown for same ticket -> dynamically renamed to "跳转到 Worktree (#<n>)" + flat "-c2" copy (FS-12)
    await sleep(250);
    await dismissAllToastsAndScroll(`[data-testid="ticket-action-caret-${wtTargetKey}"]`);
    await click(`[data-testid="ticket-action-caret-${wtTargetKey}"]`, 're-open split menu after worktree created');
    await page.waitForSelector(wtMenuSel, { state: 'visible', timeout: 5000 });
    const gitItemAfter = await ev((sel) => {
      const el = document.querySelector(sel);
      return el ? { disabled: el.disabled, text: el.textContent?.trim() } : null;
    }, wtMenuSel);
    const copySel = `[data-testid="ticket-action-caret-${wtTargetKey}-worktree-copy"]`;
    await page.waitForSelector(copySel, { state: 'visible', timeout: 5000 });
    const copyItemText = await ev((sel) => document.querySelector(sel)?.textContent?.trim() ?? '', copySel);
    await page.keyboard.press('Escape');
    await sleep(100);

    // 10d. >=4 concurrent worktrees banner & worktree-deleted [新建 Ticket Worktree] button in WorkRoute tab
    await worktreeControl({ action: 'setCreateMode', mode: 'ok' });
    await worktreeControl({ action: 'seedConcurrencyAndDeleted' });
    await click('[role="tab"][data-tab-id="workroute"]', 'switch to WorkRoute tab for concurrency & rebuild');
    await page.waitForSelector('[data-testid="workroute-concurrency-banner"]', { state: 'visible', timeout: 5000 });
    const concurrencyBanner = await ev(() => {
      const el = document.querySelector('[data-testid="workroute-concurrency-banner"]');
      return el ? { text: el.textContent?.trim(), level: el.getAttribute('data-concurrency-level'), count: Number(el.getAttribute('data-concurrent-count')) } : null;
    });
    const historyToggleSel = '[data-testid="workroute-history-toggle"]';
    if (await ev((sel) => Boolean(document.querySelector(sel)), historyToggleSel)) {
      const expanded = await ev((sel) => document.querySelector(sel)?.getAttribute('aria-expanded'), historyToggleSel);
      if (expanded !== 'true') {
        await dismissAllToastsAndScroll(historyToggleSel);
        await click(historyToggleSel, 'expand history & stale rows in WorkRoute');
      }
    }
    const rebuildBtnSel = '[data-testid="wr-rebuild-worktree-105"]';
    await page.waitForSelector(rebuildBtnSel, { state: 'visible', timeout: 5000 });
    await dismissAllToastsAndScroll(rebuildBtnSel);
    const rebuildBtnText = await ev((sel) => document.querySelector(sel)?.textContent?.trim() ?? '', rebuildBtnSel);
    const rebuildMark = (await hostState()).hostCalls.length;
    await click(rebuildBtnSel, 'click New Ticket Worktree on worktree-deleted row #105');
    await sleep(300);
    const rebuildHostCalls = (await hostState()).hostCalls.slice(rebuildMark).filter((c) => c.name === 'workspace.create');

    out.ticketWorktree = {
      bugKey: wtTargetKey,
      nonGitItem,
      gitItemBefore,
      setupDialog,
      hostCallsBeforeSkip,
      setupDialogGone,
      hostCallsAfterSkip,
      gitItemAfter,
      copyItemText,
      concurrencyBanner,
      rebuildBtnText,
      rebuildHostCalls,
    };

    // ---- 11. Issue #22: Control border contrast, dark-mode link fg, Skills 3-tier CTA, keyboard/motion a11y, boot error card ----
    const controlBorderAudit = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const parse = (css) => {
        if (!css || css === 'transparent') return [0, 0, 0, 0];
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = 'rgba(0,0,0,0)';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      };
      const over = (top, back) => [0, 1, 2].map((i) => top[i] * top[3] + back[i] * (1 - top[3]));
      const lum = ([r, g, b]) => {
        const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const ratio = (a, b) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
      };
      const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      const backdrop = parse(getComputedStyle(document.documentElement).getPropertyValue('--orca-background').trim() || '#ffffff');
      const bgOf = (el) => {
        const chain = [];
        for (let node = el; node; node = node.parentElement) chain.unshift(node);
        let bg = backdrop;
        for (const node of chain) {
          const c = parse(getComputedStyle(node).backgroundColor);
          if (c[3] > 0) bg = over(c, bg);
        }
        return bg;
      };
      // 2-13d（UI-fit §2.4 例外 5）：控件边框不再要求 ≥ 3:1，改为断言可见边框色等于宿主令牌的计算值（--orca-border / --orca-input；选中态允许 --orca-ring）。
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;width:0;height:0;border-top-style:solid';
      document.body.appendChild(probe);
      const tokenColor = (name) => {
        probe.style.borderTopColor = `var(${name})`;
        return getComputedStyle(probe).borderTopColor;
      };
      const hostBorders = new Set(['--orca-border', '--orca-input'].map(tokenColor));
      const ringColor = tokenColor('--orca-ring');
      probe.remove();
      const sel = 'button, input, textarea, select, [role="radio"], .ms-split-caret, .ms-pixel-badge, .ms-pixel-chip, .ms-wr-pill, .ms-sync-badge, .orca-choice, .orca-chip, .ms-onb-badge';
      const sides = ['Top', 'Right', 'Bottom', 'Left'];
      const seen = new Set();
      const failing = [];
      let checked = 0;
      let minRatio = 99;
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest('[hidden]') || el.closest('.ms-sr-only') || el.closest('[aria-hidden="true"]')) continue;
        if (el.matches(':disabled') || el.closest(':disabled') || el.getAttribute('aria-disabled') === 'true') continue;
        if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio' || el.type === 'color')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.95) continue;
        const side = sides.find((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none');
        if (!side) continue;
        const bcStr = cs[`border${side}Color`];
        const bc = parse(bcStr);
        if (bc[3] < 0.05) continue;
        const selected = el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.classList.contains('is-selected');
        const allowed = hostBorders.has(bcStr) || (selected && bcStr === ringColor);
        const parentBg = bgOf(el.parentElement || el);
        const effectiveBorder = bc[3] < 0.999 ? over(bc, parentBg) : bc;
        const r = ratio(effectiveBorder, parentBg);
        const label = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}`;
        const key = `${label}|${bcStr}`;
        if (seen.has(key)) continue;
        seen.add(key);
        checked += 1;
        if (r < minRatio) minRatio = r;
        if (!allowed) failing.push({ element: label, border: bcStr, bg: hex(parentBg), ratio: r, expected: [...hostBorders] });
      }
      return { checked, minRatio: checked ? minRatio : null, hostBorders: [...hostBorders], failing };
    };

    const darkLinkAudit = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const parse = (css) => {
        if (!css || css === 'transparent') return [0, 0, 0, 0];
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = 'rgba(0,0,0,0)';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      };
      const over = (top, back) => [0, 1, 2].map((i) => top[i] * top[3] + back[i] * (1 - top[3]));
      const lum = ([r, g, b]) => {
        const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const ratio = (a, b) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
      };
      const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      const backdrop = parse(getComputedStyle(document.documentElement).getPropertyValue('--orca-background').trim() || '#0d1117');
      const bgOf = (el) => {
        const chain = [];
        for (let node = el; node; node = node.parentElement) chain.unshift(node);
        let bg = backdrop;
        for (const node of chain) {
          const c = parse(getComputedStyle(node).backgroundColor);
          if (c[3] > 0) bg = over(c, bg);
        }
        return bg;
      };
      const sel = 'a, .ms-md-ext-link, .ms-chain-token.is-lead, .ms-demand-bug-link, .ms-quick-skill-cmd, .ms-dropdown-check';
      const items = [];
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest('[hidden]') || el.closest('.ms-sr-only')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const cs = getComputedStyle(el);
        const bg = bgOf(el);
        const fg = over(parse(cs.color), bg);
        const fgHex = hex(fg);
        const r = ratio(fg, bg);
        items.push({
          element: `${el.tagName.toLowerCase()}.${(typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).slice(0, 2).join('.')}`,
          text: (el.textContent || '').trim().slice(0, 28),
          fg: fgHex,
          bg: hex(bg),
          ratio: r,
          usesForbiddenPrimary: fgHex === '#1f6feb',
        });
      }
      const linkToken = getComputedStyle(document.documentElement).getPropertyValue('--ms-link-fg').trim();
      return { linkToken, count: items.length, forbidden: items.filter((i) => i.usesForbiddenPrimary), lowContrast: items.filter((i) => i.ratio < 4.5), samples: items.slice(0, 10) };
    };

    // 11a. Control border contrast across light & dark (Board + New Demand, Confirm Dispatch, Skills, WorkRoute, Settings)
    const borderAudits = [];
    for (const theme of C.themes) {
      await setTheme(theme);
      await setViewport(380);
      await openTab(C.tabs[0]);
      // Open New Demand so radio cards, textarea, and split controls are present
      if (await ev(() => !document.querySelector('[data-testid="new-demand-panel"]'))) {
        await click('[data-testid="new-demand-toggle-btn"]', `open new demand for border audit (${theme})`);
        await page.waitForSelector('[data-testid="new-demand-panel"]', { state: 'visible', timeout: 5000 });
      }
      borderAudits.push({ theme, surface: 'board-new-demand', ...(await ev(controlBorderAudit)) });
      await click('[data-testid="new-demand-close-btn"]', `close new demand after border audit (${theme})`);
      await openDelivery();
      borderAudits.push({ theme, surface: 'confirm-dispatch', ...(await ev(controlBorderAudit)) });
      await click('[data-testid="orca-delivery-cancel"]', `close confirm dispatch after border audit (${theme})`);
      await deliveryClosed();
      await openEnvSettings('skills');
      borderAudits.push({ theme, surface: 'skills', ...(await ev(controlBorderAudit)) });
      await openEnvSettings('settings');
      borderAudits.push({ theme, surface: 'settings', ...(await ev(controlBorderAudit)) });
      await closeEnvSettings();
      await openTab(C.tabs[2]);
      borderAudits.push({ theme, surface: 'workroute', ...(await ev(controlBorderAudit)) });
    }

    // 11b. Dark-mode link foreground audit (New Demand lead tokens + bug link + QuickSkillFloat slash commands)
    await setTheme('light');
    const lightLinkToken = await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--ms-link-fg').trim());
    await setTheme('dark');
    await setViewport(380);
    await openTab(C.tabs[0]);
    if (await ev(() => !document.querySelector('[data-testid="new-demand-panel"]'))) {
      await click('[data-testid="new-demand-toggle-btn"]', 'open new demand for dark-link-fg audit');
      await page.waitForSelector('[data-testid="new-demand-panel"]', { state: 'visible', timeout: 5000 });
    }
    const darkLinkDemand = await ev(darkLinkAudit);
    await click('[data-testid="new-demand-close-btn"]', 'close new demand after dark-link-fg audit');
    await click('[data-testid="quick-skill-trigger-btn"]', 'open quick skill float for dark-link-fg audit');
    await page.waitForSelector('[data-testid="quick-skill-float"]', { state: 'visible', timeout: 5000 });
    const darkLinkQuickSkill = await ev(darkLinkAudit);
    await page.keyboard.press('Escape');
    await sleep(120);

    // 11c. QuickSkillFloat 32px single-row layout & non-hiding host across 320 / 380 / 460 px (FS-05)
    await setTheme('light');
    await openTab(C.tabs[0]);
    await click('[data-testid="quick-skill-trigger-btn"]', 'open quick skill float for layout audit');
    await page.waitForSelector('[data-testid="quick-skill-float"]', { state: 'visible', timeout: 5000 });
    const skillsCta = {};
    for (const width of C.widths) {
      await setViewport(width);
      await sleep(120);
      const info = await ev(() => {
        const row = document.querySelector('[data-testid="quick-skill-item-code-review"]');
        const host = document.querySelector('.orca-tab-host');
        if (!row) return null;
        const rect = row.getBoundingClientRect();
        const main = document.querySelector('.ms-main');
        return {
          height: Math.round(rect.height * 10) / 10,
          hostHidden: Boolean(host && host.hasAttribute('hidden')),
          hasForbiddenGlyph: /[▶▾▸■]/.test(row.textContent || ''),
          docOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
          mainOverflow: main ? Math.max(0, main.scrollWidth - main.clientWidth) : 0,
        };
      });
      skillsCta[width] = info;
      if (width === 380 || width === 460) await shot(`${width}-light-skills-cta`);
    }
    await page.keyboard.press('Escape');
    await sleep(120);

    // 11d. Keyboard reachability (tabbar ArrowRight/Home, Split Control Tab->ArrowDown->Esc, QuickSkillFloat ArrowDown->Esc) & prefers-reduced-motion
    await setTheme('light');
    await setViewport(380);
    await openTab(C.tabs[0]);
    await ev(() => {
      document.querySelector('[data-testid="shell-toast-dismiss"]')?.click();
    });
    // Tabbar keyboard switching
    await ev(() => document.querySelector('[role="tab"][data-tab-id="board"]')?.focus());
    await page.keyboard.press('ArrowRight');
    await sleep(150);
    const tabAfterArrowRight = await ev(() => ({
      activeTab: document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-id') ?? null,
      focusedTab: document.activeElement?.getAttribute('data-tab-id') ?? null,
    }));
    await page.keyboard.press('Home');
    await sleep(150);
    const tabAfterHome = await ev(() => ({
      activeTab: document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab-id') ?? null,
      focusedTab: document.activeElement?.getAttribute('data-tab-id') ?? null,
    }));

    // Split Control keyboard navigation: Tab primary -> caret -> Enter/ArrowDown -> ArrowDown -> Esc returns focus to caret
    const kbTicketKey = C.fixture.children[0].key;
    await ev((key) => {
      const btn = document.querySelector(`[data-testid="ticket-action-auto-${key}"]`);
      btn?.scrollIntoView({ block: 'center' });
      btn?.focus();
    }, kbTicketKey);
    await page.keyboard.press('Tab');
    await sleep(80);
    const caretFocusedAfterTab = await ev(() => document.activeElement?.getAttribute('data-testid') ?? null);
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    const menuFirstFocus = await ev((key) => ({
      menuOpen: Boolean(document.querySelector(`[data-testid="ticket-action-menu-${key}"]`)),
      role: document.activeElement?.getAttribute('role') ?? null,
      testid: document.activeElement?.getAttribute('data-testid') ?? null,
    }), kbTicketKey);
    await page.keyboard.press('ArrowDown');
    await sleep(80);
    const menuSecondFocus = await ev(() => ({
      role: document.activeElement?.getAttribute('role') ?? null,
      testid: document.activeElement?.getAttribute('data-testid') ?? null,
    }));
    await page.keyboard.press('Escape');
    await sleep(120);
    const splitAfterEsc = await ev((key) => ({
      menuGone: !document.querySelector(`[data-testid="ticket-action-menu-${key}"]`),
      focusedTestId: document.activeElement?.getAttribute('data-testid') ?? null,
    }), kbTicketKey);

    // QuickSkillFloat keyboard navigation: Enter on trigger -> filter input focused -> ArrowDown moves active option -> Esc closes
    await ev(() => document.querySelector('[data-testid="quick-skill-trigger-btn"]')?.focus());
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="quick-skill-float"]', { state: 'visible', timeout: 5000 });
    await sleep(100);
    const qsInitialKb = await ev(() => ({
      focusedTestId: document.activeElement?.getAttribute('data-testid') ?? null,
      activeDesc: document.querySelector('[data-testid="quick-skill-filter-input"]')?.getAttribute('aria-activedescendant') ?? null,
    }));
    await page.keyboard.press('ArrowDown');
    await sleep(80);
    const qsAfterArrowDown = await ev(() => ({
      activeDesc: document.querySelector('[data-testid="quick-skill-filter-input"]')?.getAttribute('aria-activedescendant') ?? null,
    }));
    await page.keyboard.press('Escape');
    await sleep(120);
    const qsAfterEsc = await ev(() => ({
      floatGone: !document.querySelector('[data-testid="quick-skill-float"]'),
      focusedTestId: document.activeElement?.getAttribute('data-testid') ?? null,
    }));

    // prefers-reduced-motion: reduce via CDP Emulation.setEmulatedMedia (with harness freeze style temporarily disabled!)
    await workrouteControl({ action: 'pushLiveUpdate', ticketKey: kbTicketKey, terminalId: 'term-motion-test', state: 'working' });
    await sleep(200);
    await openTab(C.tabs[0]);
    const motionNormal = await ev(() => {
      const freezeStyle = document.querySelector('style[data-harness="freeze"]');
      if (freezeStyle) freezeStyle.disabled = true;
      const dot = document.querySelector('.ms-dot.is-pulse');
      if (!dot) return { found: false };
      const cs = getComputedStyle(dot);
      return { found: true, animationName: cs.animationName, animationDuration: parseFloat(cs.animationDuration) };
    });
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(80);
    const motionReduced = await ev(() => {
      const dot = document.querySelector('.ms-dot.is-pulse');
      if (!dot) return { found: false };
      const cs = getComputedStyle(dot);
      return {
        found: true,
        matchesQuery: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        animationName: cs.animationName,
        animationDuration: parseFloat(cs.animationDuration),
      };
    });
    await page.cdp('Emulation.setEmulatedMedia', { features: [] });
    await ev(() => {
      const freezeStyle = document.querySelector('style[data-harness="freeze"]');
      if (freezeStyle) freezeStyle.disabled = false;
    });

    // 11e. Boot failure error card (simulated deck.bootstrap failure in light & dark at 320px + Retry recovery)
    const setBootMode = (payload) => fetch(`${C.baseUrl}/__harness/bootmode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => r.json());
    await setBootMode({ failBootstrap: true, message: 'simulated worker bootstrap failure (#22)' });
    const bootErrorAudits = [];
    for (const theme of C.themes) {
      if (injected) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected });
      injected = (await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.fakeSource.replace('__INITIAL_THEME__', theme) })).identifier;
      await setViewport(320);
      await page.reload({ timeout: 30000 });
      await page.waitForSelector('[data-testid="boot-error-card"]', { state: 'visible', timeout: 15000 });
      await sleep(120);
      const cardInfo = await ev(() => {
        const card = document.querySelector('[data-testid="boot-error-card"]');
        const retry = document.querySelector('[data-testid="orca-boot-retry"]');
        const rect = card?.getBoundingClientRect();
        return {
          role: card?.getAttribute('role') ?? null,
          height: rect ? Math.round(rect.height) : 0,
          text: (card?.textContent || '').replace(/\s+/g, ' ').trim(),
          retryVisible: Boolean(retry && retry.getBoundingClientRect().height > 0),
          retryText: retry?.textContent?.trim() ?? null,
          docOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
          title: document.title,
        };
      });
      const textC = await ev(contrastAudit, TOKEN_PAIRS);
      const borderC = await ev(controlBorderAudit);
      await shot(`320-${theme}-boot-error`);
      bootErrorAudits.push({
        theme,
        ...cardInfo,
        textFailing: textC.failing.filter((f) => !f.disabled && !f.largeText),
        borderFailing: borderC.failing,
      });
    }
    // Recovery: clear failure mode, click Retry, assert real shell mounts cleanly
    await setBootMode({ failBootstrap: false });
    await click('[data-testid="orca-boot-retry"]', 'click Retry on boot error card');
    await page.waitForFunction(() => Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 20000 });
    await waitReady(C.tabs[0].ready);
    const bootRecovered = await ev(() => Boolean(document.querySelector('.ms-shell-root') && !document.querySelector('[data-testid="boot-error-card"]')));

    out.narrowA11y = {
      borderAudits,
      lightLinkToken,
      darkLinkDemand,
      darkLinkQuickSkill,
      skillsCta,
      keyboard: {
        tabAfterArrowRight,
        tabAfterHome,
        kbTicketKey,
        caretFocusedAfterTab,
        menuFirstFocus,
        menuSecondFocus,
        splitAfterEsc,
        qsInitialKb,
        qsAfterArrowDown,
        qsAfterEsc,
      },
      motion: { normal: motionNormal, reduced: motionReduced },
      bootError: { audits: bootErrorAudits, recovered: bootRecovered },
    };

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
  const timer = setTimeout(() => child.kill('SIGKILL'), 12 * 60 * 1000);
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  let results = null;
  try {
    results = JSON.parse(await fs.readFile(outFile, 'utf8'));
  } catch {}
  return { exitCode, stdout, stderr, results, progressFile };
}

function evaluateGates(harness, browserOut) {
  const { state, fixture } = harness;
  const out = browserOut;
  if (!out || out.error) {
    gate('driver', 'browser driver ran to the end', false, out?.error ?? 'no results file was written');
    return;
  }
  if (out.error === undefined && out.cold) gate('driver', 'browser driver ran to the end', true, `${out.cold.length} cold starts, ${out.shots.length} screenshots`);

  // 1. cold start
  for (const cold of out.cold) {
    const errors = [...cold.consoleErrors, ...cold.pageErrors, ...cold.rejections, ...cold.httpErrors.map((entry) => `HTTP ${entry.status} ${entry.path}`), ...cold.forbidden];
    const onlyPanelFiles = cold.requests.every((path) => STATIC_PATHS.includes(path) || path === '/favicon.ico');
    gate(
      `cold-start-${cold.theme}`,
      `冷启动（${cold.theme}）零 console.error / pageerror / 404，且只加载 index.html、app.css、app.js`,
      errors.length === 0 && onlyPanelFiles && !cold.bootFailure && !cold.renderError,
      {
        consoleErrors: cold.consoleErrors, pageErrors: cold.pageErrors, rejections: cold.rejections,
        consoleWarnings: cold.consoleWarnings.length, httpErrors: cold.httpErrors, forbidden: cold.forbidden,
        requests: cold.requests, onlyPanelFiles, bootFailure: cold.bootFailure, renderError: cold.renderError,
        bootMs: cold.bootMs, scripts: cold.scripts, stylesheets: cold.stylesheets, applied: cold.applied,
      },
    );
  }

  // 2. six tabs at every width × theme
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const rendered = TABS.filter((tab) => out.tabs.some((row) => row.width === width && row.theme === theme && row.tab === tab.id && row.rendered));
      gate(`tabs-${width}-${theme}`, `${TABS.length} 页签在 ${width} px × ${theme} 下都渲染`, rendered.length === TABS.length, { rendered: rendered.map((tab) => tab.id) });
    }
  }

  // 3. zero nested scrolling
  const offenders = out.scroll.filter((row) => row.unexpected.length > 0 || !row.mainPresent);
  const trivial = out.scroll.filter((row) => !row.mainScrollable).map((row) => `${row.width}/${row.theme}/${row.state}`);
  gate(
    'nested-scroll',
    '零嵌套滚动：每个页签 × 320/380/460 px 下，除白名单外纵向可滚动元素恰好 1 个（.ms-main）',
    offenders.length === 0,
    { audits: out.scroll.length, offenders: offenders.map((row) => ({ where: `${row.width}/${row.theme}/${row.tab}/${row.state}`, unexpected: row.unexpected, scrollers: row.scrollers })), notOverflowing: trivial },
  );

  // 4. the frame limit, on every request and answer the run made
  const frames = state.rpc.filter((entry) => entry.reqBytes || entry.resBytes);
  const largest = (dir) => frames.reduce((best, entry) => (dir === 'request' ? entry.reqBytes : entry.resBytes) > (dir === 'request' ? best.reqBytes : best.resBytes) ? entry : best, { reqBytes: 0, resBytes: 0 });
  report.facts.frames = {
    rpcCalls: frames.length,
    largestRequest: { name: largest('request').name, bytes: largest('request').reqBytes },
    largestAnswer: { name: largest('answer').name, bytes: largest('answer').resBytes },
    chunkedAnswers: frames.filter((entry) => entry.chunked).length,
    oversize: state.oversize,
  };
  const big = out.bigTicket;
  const detail = big.calls.find((call) => call.name === 'deck.tickets.detail');
  gate(
    'big-ticket',
    '超过 70 KiB 的长工单经双向分片完整读回，面板显示首尾标记',
    Boolean(detail?.chunked && detail.chunked.bytes > 70 * 1024 && detail.chunked.chunks >= 2 && big.shown.hasStart && big.shown.hasEnd),
    { detail, shown: big.shown, bodyBytes: LONG_BODY_BYTES },
  );
  const dense = out.denseTickets.map((ticket) => {
    const reads = ticket.calls.filter((call) => call.name === 'deck.chunk.read');
    return {
      title: ticket.title,
      largestReadFrame: reads.reduce((max, call) => Math.max(max, call.resBytes || 0), 0),
      readFrames: reads.length,
      renderedChars: ticket.shown.bodyLength,
      error: ticket.shown.error,
      oversize: state.oversize.filter((entry) => entry.name === 'deck.chunk.read').length,
    };
  });
  gate('frame-limit', '66,560 B 帧上限：全程没有任何请求或应答帧超限', state.oversize.length === 0, { oversize: state.oversize, denseTickets: dense });

  // 5. T3 — five states (ticket #14). The old gate asked for an alertdialog before copying a missing skill; the
  //      spec's missing row now installs without a modal, so the dialog assertions moved to t3-conflict.
  const t3 = out.t3;
  gate(
    't3-install',
    'T3 缺失技能一键安装：无 alertdialog → 复制到临时 realHome 并写入托管清单 → 行状态 ready、未安装徽章消失',
    Boolean(
      t3.modalBeforeReport === false && t3.report?.includes('已复制 1 个技能') && t3.writtenAfterInstall === true && t3.installedBefore === false
      && t3.manifest?.schemaVersion === 1 && t3.manifest?.lang === 'en' && /^[0-9a-f]{64}$/.test(t3.manifest?.entry?.treeSha256 ?? '') && t3.manifest?.entry?.fileCount > 0
      && t3.badgeGone === true && t3.afterInstall?.status === 'ready' && t3.startDisabledWhenReady === true && t3.toggleBefore !== t3.toggleAfter,
    ),
    t3,
  );
  const conflict = t3.conflict ?? {};
  gate(
    't3-conflict',
    'T3 本地已修改：行标记 conflict → 覆盖前出现内联 alertdialog（≤5 条差异路径、焦点在取消）→ Esc 不写盘 → 确认后覆盖并回到 ready',
    Boolean(
      conflict.conflictState?.status === 'conflict' && conflict.keepOfferedBefore === false && conflict.confirm?.skill === t3.skill && conflict.confirm?.text?.includes('覆盖技能')
      && conflict.confirm?.focus === 'orca-skill-install-confirm-cancel' && conflict.confirm?.fullPath?.startsWith(harness.realHome)
      && conflict.confirm?.diff?.includes('SKILL.md') && conflict.confirm?.diff?.length <= 5
      && conflict.afterEscape?.confirmGone === true && conflict.afterEscape?.panelOpen === true && conflict.afterEscape?.focus === `orca-skill-install-conflict-overwrite-${t3.skill}`
      && conflict.modifiedKeptAfterEscape === true && conflict.overwrittenReport?.includes('已覆盖 1 个技能') && conflict.restored === true && conflict.afterOverwrite?.status === 'ready',
    ),
    conflict,
  );
  const outdated = t3.outdated ?? {};
  gate(
    't3-outdated',
    'T3 版本落后：清单版本回拨后行标记 outdated → 一键更新（无 alertdialog）→ 清单版本回到随包版本',
    Boolean(
      outdated.outdatedState?.status === 'outdated' && outdated.outdatedChip?.includes('待更新') && outdated.updateLabel?.includes('安装或更新 1 个技能')
      && outdated.outdatedModal === false && outdated.updatedReport?.includes('已更新 1 个技能') && outdated.skillsVersion === BUNDLED_SKILLS_VERSION && outdated.afterUpdate?.status === 'ready',
    ),
    outdated,
  );
  const lang = t3.lang ?? {};
  gate(
    't3-lang-switch',
    'T3 技能语言独立于界面语言：切到中文只标记待更新、不写盘、界面语言不变 → 一键替换后清单 lang=zh',
    Boolean(
      lang.langEnSelected === true && lang.afterSwitch?.langZhSelected === true && lang.afterSwitch?.status === 'outdated' && lang.afterSwitch?.badge === '待更新'
      && lang.unchangedAfterSwitch === true && lang.langModal === false && lang.replaced === true && lang.manifestLang === 'zh' && lang.afterUpdate?.status === 'ready'
      && lang.prefsBefore?.['matt-deck:locale'] === lang.prefsAfterSwitch?.['matt-deck:locale'] && lang.prefsAfterSwitch?.['matt-deck:skill-lang'] === 'zh',
    ),
    lang,
  );
  const blocked = t3.blocked ?? {};
  gate(
    't3-symlink-blocked',
    'T3 符号链接：行标记 symlink-blocked → 面板只给「复制目录路径」、不给覆盖 → 直接 RPC overwrite:true 也被拒绝，链接与目标原样保留',
    Boolean(
      blocked.blockedState?.status === 'symlink-blocked' && blocked.blockedRow?.includes('复制目录路径') && blocked.overwriteOffered === false
      && ['已复制目录路径', '复制失败'].includes(blocked.copyNotice)
      && blocked.forced?.ok === true && blocked.forced?.result?.copiedFiles === 0
      && JSON.stringify(blocked.forced?.result?.symlinkBlockedSkills) === JSON.stringify([t3.skill]) && blocked.stillSymlink === true && blocked.outsideIntact === true,
    ),
    blocked,
  );

  // 6. #16 Split Control, Quick Dispatch auto-focus & Confirm Dispatch (T4)
  const scRows = out.splitControls || [];
  const scItemsOk = scRows.length >= 5 && scRows.every((row) => row.count > 0 && row.items.every((item) => {
    const minH = row.width >= 380 ? 29.5 : 27.5;
    const shortOk = row.width <= 359 ? (item.shortVisible && !item.longVisible && item.visibleText.length <= 4) : true;
    return item.buttonCount === 2 && item.ariaHasPopup === 'menu' && !item.overlap && item.gap !== null && item.gap >= 3.5
      && item.primaryHeight >= minH && item.caretHeight >= minH && item.caretWidth >= 27.5 && shortOk;
  }));
  const dropdownClamped = (dd) => Boolean(
    dd && dd.inDropdownLayer && dd.position === 'fixed' && dd.rect
    && dd.rect.left >= 5 && dd.rect.right <= dd.viewport.width - 5
    && dd.rect.top >= 5 && dd.rect.bottom <= dd.viewport.height - 5
    && dd.afterEsc?.menuGone === true && Boolean(dd.afterEsc?.activeTestId?.includes('-caret-')),
  );
  gate(
    'split-control-geometry',
    '#16 Split Control 几何与 #dropdown-layer 钳制：Board 与 Map V2 双独立按钮（gap≥4px、高≥28/30px、零重叠、320px 短文案≤4字），下拉框在视口 6px 内且 Esc 归还焦点',
    scItemsOk && dropdownClamped(out.quickDispatch?.boardDropdown320) && dropdownClamped(out.quickDispatch?.mapDropdown320),
    { splitControls: scRows, boardDropdown320: out.quickDispatch?.boardDropdown320, mapDropdown320: out.quickDispatch?.mapDropdown320 },
  );

  const qd = out.quickDispatch || {};
  const qdLaunchIdx = (qd.hostSeq || []).findIndex((c) => c.name === 'agent.launch');
  const qdFocusNext = qdLaunchIdx >= 0 ? qd.hostSeq[qdLaunchIdx + 1] : null;
  gate(
    'quick-dispatch-autofocus',
    '#16 Quick Dispatch 零弹窗派发与自动切焦：点击主按钮直达 agent.launch 后紧接 terminal.focus 并展示 Toast',
    Boolean(
      qd.modalOpened === false && qd.deliverSends?.length === 1
      && qdLaunchIdx >= 0 && qdFocusNext?.name === 'terminal.focus' && qdFocusNext?.input?.terminalId === 'term-launched'
      && Boolean(qd.toastText),
    ),
    { modalOpened: qd.modalOpened, toastText: qd.toastText, hostSeq: (qd.hostSeq || []).map((c) => c.name), focusInput: qdFocusNext?.input },
  );

  const t4 = out.t4;
  const t4LaunchIdx = (t4.launchSeq || []).findIndex((c) => c.name === 'agent.launch');
  const t4LaunchFocused = t4LaunchIdx >= 0 && t4.launchSeq[t4LaunchIdx + 1]?.name === 'terminal.focus';
  const t4TypeIdx = (t4.typeSeq || []).findIndex((c) => c.name === 'terminal.sendText');
  const t4TypeFocused = t4TypeIdx >= 0 && t4.typeSeq[t4TypeIdx + 1]?.name === 'terminal.focus';
  gate(
    't4-delivery',
    'Confirm Dispatch 单页确认流：多行不渲染 T3a、单行安全有终端时渲染且 data-available="true"、取消零派发、Esc 保留草稿并自动选中首个【…】、发送后自动切焦并清空草稿',
    Boolean(
      t4.preview?.text && t4.preview?.sendDisabled === false && t4.targetInitial?.typePresent === false
      && t4.targetType?.type === 'true' && t4.targetType?.selected === 'orca-delivery-mode-type' && t4.targetLaunch?.selected === 'orca-delivery-mode-launch'
      && t4.afterCancel?.modalGone && t4.sendsAfterCancel === 0 && t4.hostCallsAfterCancel?.length === 0
      && t4.placeholderRestore?.selectedText === '【填写复现步骤】' && t4.placeholderRestore?.activeTestId === 'orca-delivery-text'
      && t4.draftClearedAfterSend === true
      && t4.sends?.length === 2 && t4.launches?.length === 1 && t4.launches[0]?.input?.agent === 'glm' && t4.launches[0]?.input?.prompt === t4.preview.text.trim()
      && t4LaunchFocused && t4TypeFocused
      && t4.typed?.length === 1 && t4.typed[0]?.input?.terminalId === 'term-1' && t4.typed[0]?.input?.enter === false && t4.typed[0]?.input?.text === t4.singleLinePrompt
      && t4.typedChoice?.selected === 'orca-delivery-mode-type' && t4.done && t4.typedDone,
    ),
    { ...t4Summary(t4), placeholderRestore: t4.placeholderRestore, draftClearedAfterSend: t4.draftClearedAfterSend, t4LaunchFocused, t4TypeFocused },
  );

  // 6b. the pinned action bar leaves no seam (with elementFromPoint occlusion check)
  const barRows = Object.entries(out.t4Bars?.preview || {});
  const bottomEdge = (row) => (row.cover ? row.bar.bottom + parseFloat(row.cover.height) : row.bar.bottom);
  const hasRuleAndFill = (row) => row?.found && row.borderTopWidth > 0 && row.opaque === true && row.occluded === true && bottomEdge(row) >= row.main.bottom - 1;
  const barClosesPane = (row) => hasRuleAndFill(row) && row.bar.left <= row.main.left + 1 && row.bar.right >= row.main.right - 1;
  gate(
    'sticky-bar-seam',
    '吸底操作栏无缝与不透明遮挡：Confirm Dispatch 动作条有分隔线、不透明、elementFromPoint 遮挡通过、左右与底边贴合无透字',
    barRows.length === 2 && barRows.every(([, row]) => barClosesPane(row)),
    { preview: out.t4Bars?.preview, target: out.t4Bars?.target, installPanel: t3.bars },
  );

  // 7. drafts survive a theme switch
  const draftsKept = (out.drafts || []).every((row) => row.before === row.dark.value && row.before === row.light.value);
  const themed = (out.drafts || []).filter((row) => row.dark.datasetTheme !== undefined);
  const themeApplied = themed.length > 0 && themed.every((row) => row.dark.datasetTheme === 'dark' && row.dark.htmlClass === 'dark' && row.dark.background === row.dark.orcaBackground && row.light.datasetTheme === 'light' && row.light.htmlClass === 'light');
  gate('theme-draft', '运行中切 light ↔ dark 不丢输入草稿，且 html.dark 与 --orca-* → --background 别名生效', draftsKept && themeApplied, { drafts: out.drafts });

  const toggle = out.reader?.toggle;
  gate(
    'skills-reader',
    '技能阅读器中 / EN 切换：正文与标题随语言变化，再切回去能还原',
    Boolean(toggle && toggle.first?.lang && toggle.second?.lang === (toggle.first.lang === 'zh' ? 'en' : 'zh') && toggle.changed && toggle.back?.lang === toggle.first.lang && JSON.stringify(toggle.back.headings) === JSON.stringify(toggle.first.headings)),
    toggle ?? null,
  );
  report.facts.reader = out.reader;
  // Clipped content is measured on every state and reported once per element and width.
  const seen = new Set();
  const clippedText = [];
  const clippedControls = [];
  for (const row of out.visual) {
    for (const item of row.clippedText) {
      const key = `${row.width}/${item.element}`;
      if (seen.has(key)) continue;
      seen.add(key);
      clippedText.push({ width: row.width, themes: [row.theme], ...item, states: [row.state] });
    }
    for (const item of row.clippedControls) {
      const key = `${row.width}/${item.element}`;
      if (seen.has(key)) continue;
      seen.add(key);
      clippedControls.push({ width: row.width, ...item, states: [`${row.theme}/${row.state}`] });
    }
  }
  report.facts.visual = {
    clippedText,
    clippedControls,
    pageScrollsSideways: out.visual.filter((row) => row.pageScrollWidth > row.viewport).map((row) => `${row.width}/${row.theme}/${row.state}`),
    mainOverflows: out.visual.filter((row) => (row.mainOverflow ?? 0) > 0).map((row) => ({ where: `${row.width}/${row.theme}/${row.state}`, mainOverflow: row.mainOverflow })),
    bars: out.visual.filter((row) => row.theme === 'light' && row.state === 'list').map((row) => ({ width: row.width, bars: row.bars })),
  };
  gate(
    'zero-horizontal-overflow',
    '#22 全矩阵零横向溢出：320/380/460 px × light/dark 全部状态下 documentElement 与 .ms-main 零横向溢出且无越界控件',
    report.facts.visual.pageScrollsSideways.length === 0
      && report.facts.visual.mainOverflows.length === 0
      && clippedControls.length === 0,
    {
      statesAudited: out.visual.length,
      pageScrollsSideways: report.facts.visual.pageScrollsSideways,
      mainOverflows: report.facts.visual.mainOverflows,
      clippedControls,
    },
  );

  // 8. contrast
  const under = [];
  const tokens = {};
  for (const theme of THEMES) {
    tokens[theme] = out.contrast[theme]?.list?.tokens ?? [];
    for (const [tabId, audit] of Object.entries(out.contrast[theme] || {})) {
      for (const token of audit.tokens) if (token.ratio < 4.5) under.push({ theme, tab: tabId, kind: 'token', ...token });
      for (const failing of audit.failing) if (!failing.disabled && !failing.largeText) under.push({ theme, state: tabId, kind: 'text', ...failing });
    }
  }
  const lowLargeOrDisabled = [];
  for (const theme of THEMES) {
    for (const [tabId, audit] of Object.entries(out.contrast[theme] || {})) {
      for (const failing of audit.failing) if (failing.disabled || failing.largeText) lowLargeOrDisabled.push({ theme, state: tabId, ...failing });
    }
  }
  report.facts.contrast = { tokens, failing: under, exemptButLow: lowLargeOrDisabled };
  gate('contrast', '正文、静默正文与语义族对比度 ≥ 4.5:1', under.length === 0, { failing: under, exemptButLow: lowLargeOrDisabled.length, tokens });

  // 9. WorkRoute view, actions, live update & navigation handshake (Issue #17)
  const wr = out.workroute ?? {};
  const wrOverflow = out.visual.filter((row) => row.state === 'workroute' && (row.pageScrollWidth > row.viewport || row.clippedControls.length > 0));
  gate(
    'workroute-render',
    'WorkRoute 视图：按优先级排序、stale 默认折叠、零横向溢出、零嵌套滚、320/380/460 × 亮暗对比度 ≥ 4.5:1',
    Boolean(
      wr.staleCollapsedInitially === true
      && Array.isArray(wr.initialOrder)
      && wr.initialOrder[0] === 'wr-row-100:waiting:live'
      && wr.initialOrder[1] === 'wr-row-101:working:live'
      && wr.initialOrder.indexOf('wr-row-102:done:exited') > 1
      && wr.initialOrder.includes('wr-row-4:done:exited')
      && wr.staleVisibleAfterToggle === true
      && wrOverflow.length === 0,
    ),
    { initialOrder: wr.initialOrder, staleCollapsedInitially: wr.staleCollapsedInitially, staleVisibleAfterToggle: wr.staleVisibleAfterToggle, wrOverflow },
  );
  gate(
    'workroute-actions',
    'WorkRoute 动作与实时推送：存活行点击→terminal.focus、已退出→workspace.open & agent.launch、已删工作树→dismiss、实时 deck.workroute.changed 生效',
    Boolean(
      wr.focusCallsAfterClick?.some((c) => c.input?.terminalId === 'term-wr-live')
      && wr.openWsCalls?.some((c) => c.input?.workspaceId === 'ws-demo')
      && wr.newSessionCalls?.some((c) => c.input?.workspaceId === 'ws-demo' && String(c.input?.prompt ?? '').includes('#102'))
      && wr.dismissRpcCalled === true
      && wr.row103Gone === true
      && wr.livePushOrder?.[0] === 'wr-row-104:blocked',
    ),
    {
      focusCallsAfterClick: wr.focusCallsAfterClick,
      openWsCalls: wr.openWsCalls,
      newSessionCalls: wr.newSessionCalls,
      dismissRpcCalled: wr.dismissRpcCalled,
      row103Gone: wr.row103Gone,
      livePushOrder: wr.livePushOrder,
    },
  );
  gate(
    'workroute-nav-handshake',
    'open-workroute 命令导航握手：可见面板 300ms 内切页并 ack（无提示态）；隐藏面板无 ack → 300ms 后 deck-workroute 进入 accent 提示态',
    Boolean(
      wr.visAckCalled === true
      && wr.visStatusBar?.text !== '点击打开 Deck · 打开 WorkRoute'
      && wr.hidAckCalled === false
      && wr.tabStillBoardWhenHidden === true
      && wr.hidStatusBar?.text === '点击打开 Deck · 打开 WorkRoute'
      && wr.hidStatusBar?.tone === 'accent'
      && wr.hidStatusBar?.icon === 'layers',
    ),
    {
      visAckCalled: wr.visAckCalled,
      visStatusBar: wr.visStatusBar,
      hidAckCalled: wr.hidAckCalled,
      tabStillBoardWhenHidden: wr.tabStillBoardWhenHidden,
      hidStatusBar: wr.hidStatusBar,
    },
  );

  // 10. Issue #18: T3b multiline relay, live card labels (继续处理 / 查看终端), relay_failed Confirm Dispatch, and busy toast
  const mr = out.multilineRelay ?? {};
  const t3bCall0 = mr.t3bCalls?.[0];
  const t3bHasExactArgs = Boolean(
    t3bCall0
    && t3bCall0.args?.[0] === 'terminal'
    && t3bCall0.args?.[1] === 'send'
    && t3bCall0.args?.[2] === '--terminal'
    && t3bCall0.args?.[3] === 'term-relay-live'
    && t3bCall0.args?.[4] === '--text'
    && String(t3bCall0.args?.[5] ?? '').includes('\n')
    && t3bCall0.args?.[6] === '--enter'
    && t3bCall0.args?.[7] === '--json'
    && t3bCall0.options?.shell === false
    && t3bCall0.options?.timeout === 20_000,
  );
  gate(
    'multiline-relay-and-live-buttons',
    '多行续写 T3b + 卡片存活态主按钮（继续处理 / 查看终端）+ relay_failed 确认恢复 + 运行中常驻 Toast（另开终端派发 / 新建 Ticket Worktree）',
    Boolean(
      mr.waitingLabel?.long === '继续处理'
      && mr.waitingLabel?.short === '继续'
      && mr.waitingLabel?.hasPulse === false
      && t3bHasExactArgs
      && (mr.waitHostCalls ?? []).some((c) => c.name === 'terminal.focus' && c.input?.terminalId === 'term-relay-live')
      && (mr.waitHostCalls ?? []).every((c) => c.name !== 'terminal.sendText')
      && mr.relayFailedModal?.newTermText === '新开终端发送'
      && mr.relayFailedModal?.copyText === '复制提示词'
      && mr.relayFailedModal?.retryText === '重试'
      && mr.relayFailedModal?.typePresent === false
      && mr.workingLabel?.long === '查看终端'
      && mr.workingLabel?.short === '查看'
      && mr.workingLabel?.hasPulse === true
      && mr.busyToast?.persist === 'true'
      && String(mr.busyToast?.message ?? '').includes('正在终端处理中，已跳转未派发')
      && mr.busyToast?.forceNewLabel === '另开终端派发'
      && mr.busyToast?.worktreeLabel === '新建 Ticket Worktree'
      && (mr.busyCliCalls ?? []).length === 0
      && (mr.busyHostCalls ?? []).some((c) => c.name === 'terminal.focus' && c.input?.terminalId === 'term-relay-live')
      && (mr.busyHostCalls ?? []).every((c) => c.name !== 'terminal.sendText' && c.name !== 'agent.launch'),
    ),
    mr,
  );
  // Onboarding Card (FS-16): stages <= 140px across 320/380/460, auto-advance + Toast [新开智能体会话], EnvSettings reentry, graduation, contrast >= 4.5:1
  const ob = out.onboarding ?? {};
  const stageChecks = [ob.stage1, ob.stage2, ob.stage4];
  const allHeightsInBudget = stageChecks.every((st) =>
    st && WIDTHS.every((w) => typeof st.heights?.[w] === 'number' && st.heights[w] > 0 && st.heights[w] <= 140),
  );
  const allZeroOverflow = stageChecks.every((st) =>
    st && WIDTHS.every((w) => st.overflows?.[w] === 0),
  );
  const allContrastOk = stageChecks.every((st) =>
    st && THEMES.every((t) => Array.isArray(st.contrastLow?.[t]) && st.contrastLow[t].length === 0),
  );
  gate(
    'onboarding-card',
    'Onboarding Card 新四阶段：320/380/460px 全程高度 ≤ 140px、无 postInstall 阻断页自动推进 + Toast [新开智能体会话]、环境与设置唯一重开入口、毕业 0px 卸载且对比度 ≥ 4.5:1',
    Boolean(
      allHeightsInBudget
      && allZeroOverflow
      && allContrastOk
      && ob.stage1AutoAdvanceToast?.noPostInstallPage === true
      && ob.stage1AutoAdvanceToast?.hasNewSessionAction === true
      && ob.stage2SelectCalled === true
      && ob.stage4InitDispatched === true
      && ob.stage4WaitingVisible === true
      && ob.reentryInfo?.cardGone === true
      && ob.reentryInfo?.legacyPillGone === true
      && ob.reentryInfo?.gearDotTone === 'warning'
      && ob.reopenedAtStage4 === true
      && ob.graduation?.cardGone === true
      && String(ob.graduation?.toastText ?? '').includes('工作区已就绪'),
    ),
    {
      heights: {
        s1: ob.stage1?.heights,
        s2: ob.stage2?.heights,
        s4: ob.stage4?.heights,
      },
      allHeightsInBudget,
      allZeroOverflow,
      allContrastOk,
      stage1AutoAdvanceToast: ob.stage1AutoAdvanceToast,
      stage2SelectCalled: ob.stage2SelectCalled,
      stage4InitDispatched: ob.stage4InitDispatched,
      stage4WaitingVisible: ob.stage4WaitingVisible,
      reentryInfo: ob.reentryInfo,
      reopenedAtStage4: ob.reopenedAtStage4,
      graduation: ob.graduation,
    },
  );
  // 10. Issue #21: New Demand Dual Cards, QuickSkillFloat & new-demand / run-skill navigation
  const nd = out.newDemand ?? {};
  const ndMatrix = Array.isArray(nd.matrix) ? nd.matrix : [];
  const ndMatrixOk = ndMatrix.length === 6 && ndMatrix.every((cell) => {
    const titlesOk = cell.demandTitles?.length === 2 && cell.demandTitles.every((t) => t.lines === 1);
    const chainsOk = cell.demandChain?.length === 2 && cell.demandChain.every(
      (c) => c.tokens.length >= 2 && c.tokens.every((t) => t.rects === 1 && Math.abs(t.w - t.textW) <= 1.5),
    );
    const colsOk = cell.width <= 359 ? cell.gridCols === 1 : cell.gridCols === 2;
    const heightOk = cell.width <= 359
      ? (cell.cardHeights?.length === 2 && cell.cardHeights.every((h) => h <= 78))
      : true;
    const contrastOk = (cell.leadContrast ?? 0) >= 4.5 && (cell.contrastFailing?.length ?? 0) === 0;
    return titlesOk && chainsOk && colsOk && heightOk && contrastOk
      && cell.unexpectedScrollers === 0 && !cell.overflow && cell.clippedControls === 0;
  });
  gate(
    'new-demand-layout-integrity',
    '#21 新建需求双卡布局与对比度：320px 单列堆叠(≤78px) / 380-460px 双列并排、demandTitleSingleLine、demandChainNoMidTokenBreak、亮暗对比度≥4.5:1、零溢出与零嵌套滚',
    ndMatrixOk,
    ndMatrix,
  );
  gate(
    'new-demand-dispatch',
    '#21 新建需求双卡派发：选实施流程 + 填描述自动增高无内滚 → 零弹窗快发生成的 newSpec 模板 + ## 需求描述',
    Boolean(
      nd.implementSelected?.checked === 'true'
      && nd.implementSelected?.ctaText?.includes('开始实施')
      && nd.textareaNoScroll?.ok === true
      && nd.modalOpened === false
      && nd.deliverCalls?.length === 1
      && nd.deliverCalls[0]?.textHead?.startsWith('/grill-with-docs')
      && nd.deliverCalls[0]?.hasSection === true,
    ),
    { implementSelected: nd.implementSelected, textareaNoScroll: nd.textareaNoScroll, modalOpened: nd.modalOpened, deliverCalls: nd.deliverCalls },
  );

  const qs = out.quickSkill ?? {};
  const qsAuditsOk = Array.isArray(qs.audits) && qs.audits.length === 4 && qs.audits.every(
    (a) => a.unexpectedScrollers === 0 && !a.overflow && a.clippedControls === 0 && (a.contrastFailing?.length ?? 0) === 0,
  );
  gate(
    'quick-skill-float',
    '#21 技能速选浮层：列出全部 27 个随包技能、过滤后点击立即快发 /<skill-name>、亮暗对比度≥4.5:1、零溢出与零嵌套滚',
    Boolean(
      qs.allCount === 27
      && qs.filteredCount === 1
      && qsAuditsOk
      && qs.closedAfterPick === true
      && qs.deliverCalls?.length === 1
      && qs.deliverCalls[0]?.text === '/code-review',
    ),
    qs,
  );

  const nc = out.navCommands ?? {};
  gate(
    'new-demand-run-skill-nav',
    '#21 new-demand 与 run-skill 导航握手：可见面板 300ms 内切 UI 并 ack；隐藏面板无 ack → 300ms 后 deck-workroute 进入 accent 提示态（新建需求 / 运行技能）',
    Boolean(
      nc.ndVisAck === true
      && nc.ndVisBoardSelected === true
      && nc.ndVisStatusBar?.text !== '点击打开 Deck · 新建需求'
      && nc.qsVisAck === true
      && nc.qsVisStatusBar?.text !== '点击打开 Deck · 运行技能'
      && nc.ndHidAck === false
      && nc.ndHidStatusBar?.text === '点击打开 Deck · 新建需求'
      && nc.ndHidStatusBar?.tone === 'accent'
      && nc.qsHidAck === false
      && nc.qsHidStatusBar?.text === '点击打开 Deck · 运行技能'
      && nc.qsHidStatusBar?.tone === 'accent',
    ),
    nc,
  );

  // 11. Issue #19: Ticket Worktree E2E browser gate
  const tw = out.ticketWorktree ?? {};
  gate(
    'ticket-worktree',
    '#19 Ticket Worktree：非 Git 置灰、Git 下拉启动、setup 未决 inline alertdialog + setup:"skip" 重试、同票跳转到 Worktree + 折叠 -c2、>=4 并发软提醒横幅、WorkRoute worktree-deleted 重建按钮',
    Boolean(
      tw.nonGitItem?.disabled === true
      && String(tw.nonGitItem?.text ?? '').includes('仅 Git 仓库支持 Ticket Worktree')
      && tw.gitItemBefore?.disabled === false
      && String(tw.gitItemBefore?.text ?? '').includes('在 Ticket Worktree 启动')
      && tw.setupDialog?.role === 'alertdialog'
      && tw.setupDialog?.hasSkipBtn === true
      && tw.hostCallsBeforeSkip?.length === 1
      && tw.hostCallsBeforeSkip[0]?.input?.setup === undefined
      && tw.setupDialogGone === true
      && tw.hostCallsAfterSkip?.length === 2
      && tw.hostCallsAfterSkip[1]?.input?.setup === 'skip'
      && String(tw.gitItemAfter?.text ?? '').includes(`跳转到 Worktree (#${tw.bugKey})`)
      && String(tw.copyItemText ?? '').includes('另建副本')
      && tw.concurrencyBanner?.count >= 4
      && String(tw.concurrencyBanner?.text ?? '').includes('Ticket Worktree 在办')
      && tw.rebuildBtnText === '新建 Ticket Worktree'
      && tw.rebuildHostCalls?.length === 1
      && String(tw.rebuildHostCalls[0]?.input?.name ?? '').startsWith('ticket-105-'),
    ),
    tw,
  );

  // 12. Issue #22 → UI-fit 2-13d: Narrow-pane & Accessibility Closure Gates（纯函数在 ./ui-fit-gates.mjs）
  const na = out.narrowA11y ?? {};
  const borderGate = controlBorderAuditPass(na.borderAudits);
  gate(
    'control-border-contrast',
    '#22 → UI-fit 2-13d 交互控件边框随宿主：亮/暗主题下被审控件（按钮、输入框、文本域、选择器、单选卡、caret、徽章）的可见边框色等于 --orca-border / --orca-input 的计算值（选中态允许 --orca-ring），不再要求 ≥ 3:1',
    borderGate.pass,
    { audits: borderGate.audits, failing: borderGate.failing },
  );

  const darkLinkGate = darkLinkFgPass(na);
  gate(
    'dark-link-fg',
    `#22 暗色链接与斜杠命令前景：零使用 #1f6feb 作文字色、亮主题 --ms-link-fg ${LIGHT_LINK_FG}、暗主题 ${DARK_LINK_FG} 且对比度 ≥ 4.5:1`,
    darkLinkGate.pass,
    { lightLinkToken: darkLinkGate.lightLinkToken, darkDemand: darkLinkGate.darkDemand, darkQuickSkill: darkLinkGate.darkQuickSkill },
  );

  const sCta = na.skillsCta ?? {};
  gate(
    'skills-responsive-cta',
    'FS-05 QuickSkillFloat 32px 单行与不遮底页：320/380/460px 行高 32px、底层 .orca-tab-host 非 hidden、零禁用字形、零横向溢出',
    Boolean(
      WIDTHS.every((w) => sCta[w]?.height === 32 && sCta[w]?.hostHidden === false && sCta[w]?.hasForbiddenGlyph === false && sCta[w]?.docOverflow === 0 && sCta[w]?.mainOverflow === 0),
    ),
    sCta,
  );

  const kb = na.keyboard ?? {};
  const mo = na.motion ?? {};
  gate(
    'a11y-keyboard-and-motion',
    '#22 全键盘可达与 prefers-reduced-motion：页签方向键切换、Split Control Tab→ArrowDown→Esc 归还焦点、QuickSkillFloat 键盘选择与 Esc 关闭、reduced-motion 停止脉冲动画',
    Boolean(
      kb.tabAfterArrowRight?.activeTab === 'map-v2'
      && kb.tabAfterArrowRight?.focusedTab === 'map-v2'
      && kb.tabAfterHome?.activeTab === 'board'
      && kb.tabAfterHome?.focusedTab === 'board'
      && kb.caretFocusedAfterTab === `ticket-action-caret-${kb.kbTicketKey}`
      && kb.menuFirstFocus?.menuOpen === true && kb.menuFirstFocus?.role === 'menuitem'
      && kb.menuSecondFocus?.role === 'menuitem' && kb.menuSecondFocus?.testid !== kb.menuFirstFocus?.testid
      && kb.splitAfterEsc?.menuGone === true && kb.splitAfterEsc?.focusedTestId === `ticket-action-caret-${kb.kbTicketKey}`
      && kb.qsInitialKb?.focusedTestId === 'quick-skill-filter-input' && Boolean(kb.qsInitialKb?.activeDesc)
      && Boolean(kb.qsAfterArrowDown?.activeDesc) && kb.qsAfterArrowDown?.activeDesc !== kb.qsInitialKb?.activeDesc
      && kb.qsAfterEsc?.floatGone === true
      && mo.normal?.found === true && mo.normal?.animationName === 'ms-pulse' && mo.normal?.animationDuration > 0.1
      && mo.reduced?.found === true && mo.reduced?.matchesQuery === true && mo.reduced?.animationName === 'none' && mo.reduced?.animationDuration <= 0.01,
    ),
    { keyboard: kb, motion: mo },
  );

  const be = na.bootError ?? {};
  const beAudits = Array.isArray(be.audits) ? be.audits : [];
  const beAllOk = beAudits.length === 2 && beAudits.every((a) => (
    a.role === 'alert'
    && a.height > 40
    && a.title === 'Orca MattPocock Deck'
    && a.text.includes('Orca MattPocock Deck')
    && !a.text.includes('MattSkillsDeck')
    && a.text.includes('simulated worker bootstrap failure (#22)')
    && a.retryVisible === true
    && a.retryText === '重试'
    && a.docOverflow === 0
    && (a.textFailing || []).length === 0
    && (a.borderFailing || []).length === 0
  ));
  gate(
    'boot-error-card',
    '#22 品牌与启动失败错误卡：deck.bootstrap 失败时在 320px 亮/暗双模呈现可读错误卡（Orca MattPocock Deck、role=alert、重试按钮、AA 对比度、零溢出）且点重试可恢复',
    beAllOk && be.recovered === true,
    be,
  );

  report.facts.narrowA11y = na;
  report.shots = out.shots;
}

async function main() {
  const args = process.argv.slice(2);
  const verify = args.includes('--verify');
  const browserIndex = args.indexOf('--browser');
  const browser = browserIndex >= 0 ? args[browserIndex + 1] : 'ego-browser';
  await fs.rm(HARNESS_ROOT, { recursive: true, force: true });
  await fs.mkdir(HARNESS_ROOT, { recursive: true });
  const root = await fs.realpath(HARNESS_ROOT);
  let harness;
  try {
    harness = await buildHarness(root);
  } catch (err) {
    await fs.rm(root, { recursive: true, force: true });
    throw err;
  }
  const shotsDir = SHOTS_DIR;
  await fs.mkdir(shotsDir, { recursive: true });
  if (process.env.MPD_STYLE_DUMP_DIR) await fs.mkdir(process.env.MPD_STYLE_DUMP_DIR, { recursive: true });
  // Only this harness's own outputs are replaced; anything else in the folder is left alone.
  for (const file of await fs.readdir(shotsDir)) if (file === 'report.json' || file.endsWith('.png')) await fs.rm(path.join(shotsDir, file), { force: true });
  let browserRun = null;
  try {
    report.facts.fixture = {
      root: harness.root,
      workspaces: harness.ws,
      handlerCount: harness.handlerCount,
      tickets: Object.fromEntries(Object.entries(harness.fixture).map(([name, value]) => [name, Array.isArray(value) ? value.map((one) => one.key) : value.key])),
    };
    browserRun = await runBrowser(
      {
        baseUrl: harness.baseUrl,
        tmpRoot: harness.root,
        realHome: harness.realHome,
        fixture: harness.fixture,
        widths: WIDTHS,
        themes: THEMES,
        height: VIEWPORT_HEIGHT,
        tabs: TABS.map(({ id, ready }) => ({ id, ready })),
        shotsDir,
        styleDumpDir: process.env.MPD_STYLE_DUMP_DIR || null,
        // The task-space name is never rendered, so it keeps a random suffix: two runs never share a space.
        spaceName: `mattpocock-deck D7 verify ${path.basename(harness.root)}-${process.pid}`,
        fakeSource: FAKE_ORCA_SOURCE
          .replace('__LIMIT__', String(FRAME_LIMIT_BYTES))
          .replace('__THEMES__', JSON.stringify(ORCA_THEME_VARS))
          .replace('__FREEZE_CSS__', JSON.stringify(FREEZE_CSS))
          .replace("'__LOCALE__'", "'zh'"),
      },
      browser,
    );
    evaluateGates(harness, browserRun.results);
  } catch (err) {
    gate('harness', 'harness ran without an internal error', false, err instanceof Error ? err.stack : String(err));
  }
  await collectNotes(harness, browserRun);
  await printReport(verify, shotsDir);
}

/** Shutdown and cleanup are recorded as notes: a failure there must not hide the gate results. */
async function collectNotes(harness, browserRun) {
  const browserOut = browserRun?.results;
  report.progress = (await fs.readFile(browserRun?.progressFile ?? '', 'utf8').catch(() => '')).trim().split('\n').slice(-25);
  report.notes.push({ slowestSteps: browserOut?.slowestSteps, diagnostics: browserOut?.diagnostics });
  if (browserRun && browserRun.exitCode !== 0) report.notes.push({ browserExitCode: browserRun.exitCode, stdout: tail(browserRun.stdout), stderr: tail(browserRun.stderr) });
  report.notes.push({
    hostCalls: harness.state.hostCalls.map((call) => call.name),
    posts: harness.state.posts.map((post) => post.event),
    deliverSends: harness.state.deliverSends.length,
  });
  const leftoverFiles = async () => (await harness.listFiles(harness.ws)).map((file) => path.relative(harness.ws, file));
  try {
    await harness.shutdown();
    const workspaceFiles = await leftoverFiles();
    report.notes.push({ workspaceFiles, cacheInWorkspace: workspaceFiles.some((file) => file.includes('.dsh-mattskillsdeck-cache')) });
    // Determinism record (a note, not a gate): which fixture files were rewritten and whether any timestamp
    // other than the fixed one, or any non-fixture idempotency key, is still readable in the workspace.
    const residual = [];
    for (const file of await harness.listFiles(harness.ws)) {
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      for (const line of text.split('\n')) {
        if (!line.includes('DSH-')) continue;
        if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.test(line.replace(FROZEN_STAMP_RE, ''))) residual.push(`${path.relative(harness.ws, file)}: timestamp`);
        if (/DSH-IDEMPOTENCY-KEY:\s*(?!deck-harness-)\S/.test(line)) residual.push(`${path.relative(harness.ws, file)}: idempotency key`);
      }
    }
    report.notes.push({ fixtureFrozen: harness.state.frozenFiles, residualNondeterminism: residual });
  } catch (err) {
    report.notes.push({ shutdownError: String(err && err.message) });
  }
  report.notes.push({ tempDirRemoved: await fs.rm(harness.root, { recursive: true, force: true }).then(() => !existsSync(harness.root), () => false) });
}

const tail = (text, keep = 3000) => (text && text.length > keep ? `…${text.slice(-keep)}` : text || '');

async function printReport(verify, shotsDir) {
  const failed = report.gates.filter((one) => !one.pass);
  for (const note of report.notes.filter((one) => one.browserExitCode !== undefined)) console.error(`[browser] exit ${note.browserExitCode}\n${note.stderr}`);
  console.log(`\n== D7 browser harness ==`);
  for (const one of report.gates) console.log(`${one.pass ? 'PASS' : 'FAIL'}  ${one.id}  ${one.title}`);
  console.log(`\n${report.gates.length - failed.length}/${report.gates.length} gates passed`);
  console.log('\n-- 66,560 B frame limit --');
  console.log(small(report.facts.frames));
  for (const one of report.gates.filter((g) => g.id === 'frame-limit' || g.id === 'big-ticket')) console.log(`${one.id}: ${small(one.detail)}`);
  console.log('\n-- nested scrolling --');
  for (const one of report.gates.filter((g) => g.id === 'nested-scroll')) console.log(small({ audits: one.detail.audits, offenders: one.detail.offenders, notOverflowing: one.detail.notOverflowing }));
  for (const one of report.gates.filter((g) => g.id === 'sticky-bar-seam')) console.log(small({ preview: one.detail.preview, target: one.detail.target, installPanel: one.detail.installPanel, reader: one.detail.reader }));
  console.log('\n-- T3 / T4 / theme drafts --');
  for (const id of ['t3-install', 't3-conflict', 't3-outdated', 't3-lang-switch', 't3-symlink-blocked', 'split-control-geometry', 'quick-dispatch-autofocus', 't4-delivery', 'theme-draft', 'skills-reader']) {
    const one = report.gates.find((g) => g.id === id);
    if (one) console.log(`${id}: ${small(one.detail)}`);
  }
  console.log('\n-- clipped content (measured, not a gate) --');
  console.log(`text cut off by its box: ${small(report.facts.visual?.clippedText)}`);
  console.log(`controls past the right edge: ${small(report.facts.visual?.clippedControls)}`);
  console.log(`page scrolls sideways: ${small(report.facts.visual?.pageScrollsSideways)}`);
  console.log(`shell bars (light, list tab): ${small(report.facts.visual?.bars)}`);
  console.log('\n-- contrast (460 px) --');
  for (const [theme, tokens] of Object.entries(report.facts.contrast?.tokens ?? {})) console.log(`${theme}: ${tokens.map((token) => `${token.name} ${token.ratio}:1`).join(' · ')}`);
  console.log(`under 4.5:1: ${small(report.facts.contrast?.failing ?? [])}`);
  console.log(`exempt but under 4.5:1 (large text or disabled): ${small(report.facts.contrast?.exemptButLow ?? [])}`);
  console.log('\n-- skills reader, notes --');
  console.log(small(report.facts.reader));
  console.log(small(report.notes.filter((note) => Object.keys(note).length > 0).map((note) => note.progress ? { lastSteps: note.progress.slice(-4) } : note)));
  console.log(`\nscreenshots (${report.shots.length}) in ${shotsDir}: ${report.shots.join(' ')}`);
  const reportPath = path.join(shotsDir, 'report.json');
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`report: ${reportPath}`);
  if (failed.length > 0) console.log(`\nfailed gates: ${failed.map((one) => one.id).join(', ')}`);
  process.exit(verify && failed.length > 0 ? 1 : 0);
}

const small = (value) => JSON.stringify(value, (key, item) => (typeof item === 'string' && item.length > 240 ? `${item.slice(0, 240)}…` : item));

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
