#!/usr/bin/env node
// prototype-shots.mjs — PROTOTYPE (throwaway, map #39 / ticket #46). Renders the REAL built panel through the
// baseline harness with an override stylesheet (`fit.css`, appended as the LAST stylesheet) and small scripted
// DOM edits (`variant.js`, re-applied right before each capture), so before (baseline-shots.mjs) and after come
// from the same renderer. No plugin file is touched.
//
//   MPD_BASELINE_DIR=/tmp/orca-deck-ui/prototype node packages/mattpocock-deck/tests/prototype-shots.mjs \
//     [--only list--v1,list--c1] [--widths 320,380] [--themes light,dark] [--variants v1,c1,c2,c12] [--bonus]
//     [--height 1000]            # viewport height (default 760); use with --widths 630 for the in-Orca paste
//
// Cells → MPD_BASELINE_DIR/shots/<surface>--<variant>--w<width>--<theme>[--<flag>].png (2× device scale, 760 tall).
// Manifest rows are merged into MPD_BASELINE_DIR/manifest.json by id across runs.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

process.env.MPD_BASELINE_NO_MAIN = '1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const baseline = await import('./baseline-shots.mjs');
const { buildHarness, FAKE_ORCA_SOURCE, ORCA_THEME_VARS, FRAME_LIMIT_BYTES, FREEZE_CSS } = baseline;

const BASE = process.env.MPD_BASELINE_DIR || '/tmp/orca-deck-ui/prototype';
const PROTO_DIR = '/tmp/orca-deck-ui/prototype';
const SHOTS_DIR = path.join(BASE, 'shots');
const MANIFEST_PATH = path.join(BASE, 'manifest.json');
const HARNESS_ROOT = path.join(BASE, `run-${process.pid}`);   // per-process so two runs can overlap
const WIDTHS = [320, 380, 460, 600];
const THEMES = ['light', 'dark'];
const LOCALE = 'zh';
const LIST_VARIANTS = ['v1', 'c1', 'c2', 'c12'];
const BONUS_SURFACES = ['map', 'skills', 'checks', 'settings.prefs', 'workroute.tickets'];
const TABS = {
  board: { id: 'board', ready: '[data-testid="board-filters"]' },
  'map-v2': { id: 'map-v2', ready: '[data-testid="map-v2-root"]' },
  skills: { id: 'skills', ready: '[data-testid="skills-list-view"]' },
  checks: { id: 'checks', ready: '[data-testid="check-chain-section"]' },
  settings: { id: 'settings', ready: '[data-testid="settings-subtab-bar"]' },
  workroute: { id: 'workroute', ready: '[data-testid="workroute-root"]' },
};

const cell = (surface, variant, width, theme, flag = '') => ({ id: `${surface}--${variant}--w${width}--${theme}${flag ? `--${flag}` : ''}`, surface, variant, width, theme, flag, status: 'not-done', note: '' });

function planCells(widths, includeBonus) {
  const cells = [];
  for (const v of LIST_VARIANTS) for (const w of widths) for (const t of THEMES) cells.push(cell('list', v, w, t));
  for (const w of widths) for (const t of THEMES) cells.push(cell('console', 'v1', w, t));
  for (const t of THEMES) if (widths.includes(320)) cells.push(cell('list', 'v1', 320, t, 'menu'));
  for (const w of widths.filter((n) => n === 380 || n === 600)) cells.push(cell('list', 'v1', w, 'dark', 'ob'));
  if (includeBonus) for (const s of BONUS_SURFACES) for (const w of widths) for (const t of THEMES) cells.push(cell(s, 'v1', w, t));
  return cells;
}

// Sample data for the orchestration console (the harness core runs without IPC and reports orchestration
// unavailable, so the content state is unreachable). Shapes follow plugins/mattpocock-deck/src/orca-types.ts.
const ORCH_SNAPSHOT = {
  at: Date.now(),
  available: true,
  tarDetected: true,
  totalActiveWorkers: 3,
  totalPendingGates: 1,
  runs: [
    {
      runId: 'run-2026-12-18-auth',
      objective: '为 Deck 补上 Orca 贴合波：令牌、控件、结构三组改动',
      createdAt: '2026-12-18T13:02:00.000Z',
      updatedAt: '2026-12-18T13:40:00.000Z',
      coordinatorChatRef: 'chat://orca/paired/coordinator-auth',
      coordinatorTitle: '贴合波 · 领队',
      coordinatorState: 'running',
      tasks: [
        { id: 't1', title: 'tokens.css 改值 + orca.css 别名层', status: 'completed', ticketKey: 'MPSD-41' },
        { id: 't2', title: '顶栏六项 / 窄容器 ··· 溢出', status: 'in_progress', ticketKey: 'MPSD-46' },
        { id: 't3', title: '票卡 r14 + 中性徽章', status: 'in_progress', ticketKey: 'MPSD-47' },
        { id: 't4', title: '编排台 Callout 化', status: 'waiting_human', ticketKey: 'MPSD-48' },
        { id: 't5', title: '环境检查页去竖叠', status: 'pending', ticketKey: 'MPSD-49' },
        { id: 't6', title: '菜单 / 浮层阴影', status: 'failed', ticketKey: 'MPSD-50' },
      ],
      workers: [
        { dispatchId: 'w-topbar-01', taskId: 't2', taskTitle: '顶栏六项 / 窄容器 ··· 溢出', ticketKey: 'MPSD-46', runId: 'run-2026-12-18-auth', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: false, workspace: '/tmp/orca-deck-ui/prototype/repo' },
        { dispatchId: 'w-cards-02', taskId: 't3', taskTitle: '票卡 r14 + 中性徽章', ticketKey: 'MPSD-47', runId: 'run-2026-12-18-auth', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: false, workspace: '/tmp/orca-deck-ui/prototype/repo' },
        { dispatchId: 'w-coord-00', taskId: 't0', taskTitle: '贴合波 · 领队', runId: 'run-2026-12-18-auth', state: 'waiting', liveness: 'live', terminalState: 'active', isChatWorker: true, waitingOnHuman: 'gate-g1' },
      ],
      gates: [
        { id: 'gate-g1', taskId: 't4', runId: 'run-2026-12-18-auth', status: 'pending', question: '编排台的 Gate 用 Callout warning 还是普通卡？', options: ['Callout warning', '普通卡 + 徽章', '先不动'] },
      ],
      counts: { totalTasks: 6, completedTasks: 1, failedTasks: 1, activeWorkers: 3, pendingGates: 1 },
    },
    {
      runId: 'run-2026-12-17-baseline',
      objective: '截图基线：920 格矩阵 + 真机截图',
      createdAt: '2026-12-17T09:10:00.000Z',
      updatedAt: '2026-12-17T11:58:00.000Z',
      coordinatorChatRef: 'chat://orca/paired/coordinator-baseline',
      coordinatorTitle: '基线 · 领队',
      coordinatorState: 'done',
      tasks: [
        { id: 'b1', title: 'harness 920 格', status: 'completed' },
        { id: 'b2', title: '真机窗口截图', status: 'completed' },
        { id: 'b3', title: '宿主裁片', status: 'completed' },
      ],
      workers: [
        { dispatchId: 'w-harness-11', taskId: 'b1', taskTitle: 'harness 920 格', runId: 'run-2026-12-17-baseline', state: 'done', liveness: 'exited', terminalState: 'released', isChatWorker: false },
      ],
      gates: [],
      counts: { totalTasks: 3, completedTasks: 3, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
    },
  ],
};
const WORKER_READ = {
  ok: true,
  dispatchId: 'w-topbar-01',
  source: 'terminal',
  provider: 'claude',
  workerState: 'running',
  liveness: 'live',
  nextCursor: null,
  messages: [
    { at: '2026-12-18T13:31:02.000Z', role: 'assistant', text: '先把 tokens.css 的 --ms-control-border 改成 var(--orca-input)，再跑一次 baseline 看差异。' },
    { at: '2026-12-18T13:36:48.000Z', role: 'tool', text: 'node packages/mattpocock-deck/tests/baseline-shots.mjs --only list --widths 380 → cells 4: shot 4' },
    { at: '2026-12-18T13:39:10.000Z', role: 'assistant', text: '窄容器下顶栏还是放不下六项，需要 S-39 的 ··· 折叠。' },
  ],
};
// Runs inside the page before the panel boots (CDP, so CSP does not apply): wraps the fake host bridge so the
// real OrchestrationConsole renders with the sample data above. Everything else still hits the real core.
const MOCK_SOURCE = String.raw`
(() => {
  const wrap = () => {
    const plugin = window.orca && window.orca.plugin;
    if (!plugin || typeof plugin.request !== 'function' || plugin.__mpdMocked) { setTimeout(wrap, 0); return; }
    const original = plugin.request.bind(plugin);
    plugin.request = async (name, input, options) => {
      if (name === 'deck.orchestration.snapshot') return (${JSON.stringify(ORCH_SNAPSHOT)});
      if (name === 'deck.orchestration.workerRead') return { ...${JSON.stringify(WORKER_READ)}, dispatchId: (input && input.dispatchId) || 'w-topbar-01' };
      if (name === 'deck.orchestration.workerStop' || name === 'deck.orchestration.workerRelease' || name === 'deck.orchestration.steer') return { ok: true };
      return original(name, input, options);
    };
    plugin.__mpdMocked = true;
  };
  wrap();
})();
`;

// ---------------------------------------------------------------------------
// Browser driver. Runs inside `ego-browser nodejs` (source is piped to stdin, so it must be self-contained).
// ---------------------------------------------------------------------------
async function browserDriver() {
  const fs = await import('node:fs/promises');
  const C = CONFIG;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const startedAt = Date.now();
  const step = (name) => { void fs.appendFile(C.progressFile, `+${String(Math.round((Date.now() - startedAt) / 1000)).padStart(4)} s ${name}\n`).catch(() => {}); };
  const task = await taskSpace(C.spaceName);
  const page = (await task.pages())[0];
  const ev = (fn, arg) => (arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg));
  const setViewport = (width) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height: C.height, deviceScaleFactor: C.deviceScaleFactor, mobile: false });
  const setTheme = async (theme) => { await ev((next) => window.__orcaHost.setTheme(next), theme); await sleep(150); };
  const post = (route) => async (payload) => (await fetch(`${C.baseUrl}/__harness/${route}`, { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json()));
  const onboardingControl = post('onboarding');
  let lastCalls = -1;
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
  const waitAttached = (selector, timeout = 8000) => page.waitForSelector(selector, { state: 'attached', timeout });
  const present = (selector) => ev((sel) => Boolean(document.querySelector(sel)), selector);
  const clickFast = async (selector, label) => { await page.click(selector, { label }); await settle(450, 20); step(`click ${label}`); };
  const ensureTab = async (one) => {
    if (!(await present(`[data-tab-id="${one.id}"][aria-selected="true"]`))) await clickFast(`[data-tab-id="${one.id}"]`, `open the ${one.id} tab`);
    await waitAttached(`[data-tab-id="${one.id}"][aria-selected="true"]`);
  };
  const bootWait = () => page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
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
  const capture = async (file) => {
    // Same warm-up retry as baseline-shots.mjs: the first capture after ≥1 s idle hangs until its timeout.
    let data = null;
    for (let attempt = 0; attempt < 4 && data === null; attempt += 1) {
      try { data = (await page.cdp('Page.captureScreenshot', { format: 'png', fromSurface: true }, { timeout: attempt === 0 ? 800 : 20000 })).data; } catch { if (attempt === 0) C.out.retries += 1; else await sleep(200); }
    }
    if (data === null) throw new Error('Page.captureScreenshot did not answer');
    await fs.writeFile(file, Buffer.from(data, 'base64'));
  };
  const snapScrollPorts = () => page.evaluate(() => {
    const snap = (el) => { if (el.scrollTop % 1 !== 0) el.scrollTop = Math.round(el.scrollTop); if (el.scrollLeft % 1 !== 0) el.scrollLeft = Math.round(el.scrollLeft); };
    snap(document.scrollingElement || document.documentElement);
    for (const el of document.querySelectorAll('*')) { const s = getComputedStyle(el); if (/(auto|scroll)/.test(s.overflowY + s.overflowX)) snap(el); }
  });
  const inject = async () => {
    // fit.css as the very last stylesheet of the document (after the harness freeze style too).
    await ev((css) => {
      let style = document.getElementById('mpd-fit');
      if (!style) { style = document.createElement('style'); style.id = 'mpd-fit'; document.documentElement.appendChild(style); }
      style.textContent = css;
      document.documentElement.appendChild(style);
    }, C.fitCss);
    await page.cdp('Runtime.evaluate', { expression: C.variantJs });
    const state = await ev(() => ({ sheets: document.styleSheets.length, last: document.styleSheets[document.styleSheets.length - 1]?.ownerNode?.id || document.styleSheets[document.styleSheets.length - 1]?.ownerNode?.nodeName, variant: typeof window.__mpdApply }));
    if (state.variant !== 'function') throw new Error(`variant.js not applied: ${JSON.stringify(state)}`);
    step(`injected ${JSON.stringify(state)}`);
  };
  const selectMap = async () => {
    const options = await ev(() => [...document.querySelectorAll('[data-testid="map-v2-selector"] option')].map((option) => ({ value: option.value, text: option.textContent })));
    const option = options.find((one) => one.text.includes(C.fixture.map.title)) || options[0];
    if (!option) throw new Error('no map options');
    await page.selectOption('[data-testid="map-v2-selector"]', option.value);
    await settle();
  };
  const stage = async (cell) => {
    if (cell.surface === 'list') return ensureTab(C.tabs.board);
    if (cell.surface === 'console') {
      await ensureTab(C.tabs.workroute);
      if (!(await present('[data-testid="orch-run-list"]'))) {
        await clickFast('[data-testid="workroute-tab-orchestration"]', 'open the orchestration sub-tab');
        await waitAttached('[data-testid="orch-run-list"]', 10000);
      }
      return undefined;
    }
    if (cell.surface === 'map') { await ensureTab(C.tabs['map-v2']); if (!(await present('[data-testid="map-v2-wall"]'))) await selectMap(); return undefined; }
    if (cell.surface === 'skills') return ensureTab(C.tabs.skills);
    if (cell.surface === 'checks') return ensureTab(C.tabs.checks);
    if (cell.surface === 'settings.prefs') { await ensureTab(C.tabs.settings); if (!(await present('[data-testid="settings-section-prefs"][aria-selected="true"]'))) await clickFast('[data-testid="settings-section-prefs"]', 'settings sub-tab prefs'); return undefined; }
    if (cell.surface === 'workroute.tickets') { await ensureTab(C.tabs.workroute); if (!(await present('[data-testid="workroute-tab-tickets"][aria-selected="true"]')) && !(await present('[data-testid="workroute-list"]'))) await clickFast('[data-testid="workroute-tab-tickets"]', 'tickets sub-tab'); return undefined; }
    throw new Error(`unknown surface ${cell.surface}`);
  };
  C.out.cells = C.cells;
  try {
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: null }).catch(() => {});
    await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.fakeSource });
    await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.mockSource });
    await setViewport(380);
    await page.goto(`${C.baseUrl}/panel/index.html`, { timeout: 30000 });
    await bootWait();
    await waitAttached(C.tabs.board.ready);
    await settle();
    await onboardingControl({ action: 'setIpcReady', ready: true });
    await waitAttached('[data-testid="onboarding-card"]', 3000).catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="onboarding-card"]'), undefined, { timeout: 10000 }).catch(() => {});
    await dismissToasts();
    await inject();
    if (C.probe) {
      // --probe '<json file>': dump computed styles for PROBE=[{sel,props,all?}] after the list page settles at 380 light.
      await setViewport(380); await setTheme('light'); await settle(300, 60); await ensureTab(C.tabs.board); await settle(300, 60);
      await ev(() => window.__mpdApply('v1', {})); await sleep(200);
      const probe = await ev((list) => list.map((spec) => {
        const nodes = Array.from(document.querySelectorAll(spec.sel));
        const desc = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); const o = { rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }; for (const p of spec.props || []) o[p] = cs.getPropertyValue(p); o.text = (el.textContent || '').trim().slice(0, 30); return o; };
        return { sel: spec.sel, n: nodes.length, values: (spec.all ? nodes.slice(0, 10) : nodes.slice(0, 1)).map(desc) };
      }), C.probe);
      await fs.writeFile(C.probeFile, JSON.stringify(probe, null, 1));
      await ev(() => window.__mpdReset());
    }
    const order = ['list', 'console', 'map', 'skills', 'checks', 'settings.prefs', 'workroute.tickets'];
    const cells = [...C.cells].sort((a, b) => order.indexOf(a.surface) - order.indexOf(b.surface) || a.theme.localeCompare(b.theme) || a.width - b.width);
    for (const cell of cells) {
      try {
        await setViewport(cell.width);
        await setTheme(cell.theme);
        await settle(300, 60);
        await stage(cell);
        await settle(300, 60);
        const applied = await ev((args) => {
          document.documentElement.toggleAttribute('data-mpd-ob', Boolean(args.ob));
          return window.__mpdApply(args.variant, { menu: args.menu });
        }, { variant: cell.variant, menu: cell.flag === 'menu', ob: cell.flag === 'ob' });
        await sleep(250);
        await ev(() => document.fonts?.ready);
        await snapScrollPorts();
        await capture(`${C.shotsDir}/${cell.id}.png`);
        cell.status = 'shot';
        cell.applied = applied;
        await ev(() => window.__mpdReset());
      } catch (err) {
        cell.status = 'not-done';
        cell.note = String(err && err.message ? err.message : err).split('\n')[0].slice(0, 300);
      }
      step(`${cell.status} ${cell.id}${cell.note ? ` — ${cell.note}` : ''}`);
    }
  } catch (err) {
    C.out.error = String(err && err.stack ? err.stack : err).split('\n').slice(0, 4).join(' | ');
  } finally {
    await fs.writeFile(C.outFile, JSON.stringify(C.out, null, 1));
  }
}

async function runBrowser(config) {
  const outFile = path.join(config.tmpRoot, 'browser-results.json');
  const progressFile = `${outFile}.progress`;
  const source = `const CONFIG = ${JSON.stringify({ ...config, outFile, progressFile })};\n(${browserDriver.toString()})().catch((err) => { console.error(err); process.exitCode = 1; });`;
  const child = spawn(config.browser, ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => { stderr += chunk; process.stderr.write(chunk); });
  child.stdin.end(source);
  const timer = setTimeout(() => child.kill('SIGKILL'), 60 * 60 * 1000);
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  let results = null;
  try { results = JSON.parse(await fs.readFile(outFile, 'utf8')); } catch {}
  return { exitCode, stderr, results };
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
  const only = option('--only', '').split(',').filter(Boolean);
  const widths = option('--widths', '').split(',').filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const themes = option('--themes', '').split(',').filter(Boolean).filter((t) => THEMES.includes(t));
  const variants = option('--variants', '').split(',').filter(Boolean);
  const height = Number(option('--height', '760'));
  const probeFile = option('--probe', '');
  let probe = null;
  if (probeFile) probe = JSON.parse(await fs.readFile(probeFile, 'utf8'));
  const includeBonus = args.includes('--bonus');
  const command = `MPD_BASELINE_DIR=${BASE} node packages/mattpocock-deck/tests/prototype-shots.mjs${args.length ? ` ${args.join(' ')}` : ''}`;
  const startedAt = new Date().toISOString();
  const planned = planCells(widths.length ? widths : WIDTHS, includeBonus)
    .filter((row) => (!only.length || only.some((prefix) => row.id.startsWith(prefix) || row.surface === prefix || `${row.surface}--${row.variant}` === prefix))
      && (!themes.length || themes.includes(row.theme))
      && (!variants.length || variants.includes(row.variant)));
  if (!planned.length) { console.error('no cells selected'); process.exit(2); }
  await fs.rm(HARNESS_ROOT, { recursive: true, force: true });
  await fs.mkdir(HARNESS_ROOT, { recursive: true });
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  const harness = await buildHarness(HARNESS_ROOT);
  const fakeSource = FAKE_ORCA_SOURCE
    .replace('__LIMIT__', String(FRAME_LIMIT_BYTES))
    .replace('__THEMES__', JSON.stringify(ORCA_THEME_VARS))
    .replace('__FREEZE_CSS__', JSON.stringify(FREEZE_CSS))
    .replace("'__LOCALE__'", JSON.stringify(LOCALE))
    .replace('__INITIAL_THEME__', 'light');
  const fitCss = await fs.readFile(path.join(PROTO_DIR, 'fit.css'), 'utf8');
  const variantJs = await fs.readFile(path.join(PROTO_DIR, 'variant.js'), 'utf8');
  const config = {
    baseUrl: harness.baseUrl, tmpRoot: harness.root, fixture: harness.fixture, ws: harness.ws, browser: option('--browser', 'ego-browser'),
    height, deviceScaleFactor: 2, tabs: TABS, shotsDir: SHOTS_DIR, spaceName: `mattpocock-deck prototype ${process.pid}`,
    fakeSource, mockSource: MOCK_SOURCE, fitCss, variantJs, locale: LOCALE, probe, probeFile: probeFile ? path.join(PROTO_DIR, 'measure', 'probe-out.json') : null,
    cells: planned, out: { retries: 0, error: null },
  };
  console.log(`cells ${planned.length} → ${SHOTS_DIR}`);
  const run = await runBrowser(config);
  const results = run.results ?? {};
  const git = (...gitArgs) => { try { return execFileSync('git', ['-C', REPO_ROOT, ...gitArgs], 'utf8').trim(); } catch { return ''; } };
  let manifest = { rows: [], runs: [] };
  try { manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8')); } catch {}
  const byId = new Map((manifest.rows || []).map((row) => [row.id, row]));
  for (const row of planned) {
    const previous = byId.get(row.id);
    const shot = results.cells?.find((one) => one.id === row.id);
    const file = path.join(SHOTS_DIR, `${row.id}.png`);
    if (shot && shot.status === 'shot' && existsSync(file)) {
      byId.set(row.id, { ...row, status: 'shot', file, note: shot.applied && Object.keys(shot.applied).length ? `applied ${JSON.stringify(shot.applied)}` : row.note, run: startedAt });
    } else if (!previous || previous.status !== 'shot' || !existsSync(previous.file || '')) {
      byId.set(row.id, { ...row, status: 'not-done', file, note: shot?.note || results.error || (run.exitCode ? `driver exit ${run.exitCode}` : 'not selected in this run'), run: startedAt });
    }
  }
  manifest.rows = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  manifest.runs = [...(manifest.runs || []), { command, startedAt, finishedAt: new Date().toISOString(), repoHead: git('rev-parse', 'HEAD'), height, cells: planned.length, driverError: results.error || null, captureRetries: results.retries ?? null }];
  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  const count = (status) => manifest.rows.filter((row) => row.status === status).length;
  console.log(`rows ${manifest.rows.length}: shot ${count('shot')}, not-done ${count('not-done')} → ${MANIFEST_PATH}`);
  for (const row of manifest.rows.filter((one) => one.status !== 'shot')) console.log(`  ${row.status} ${row.id}: ${row.note}`);
  await harness.shutdown();
  await fs.rm(harness.root, { recursive: true, force: true });
  if (results.error || !results.cells?.some((row) => row.status === 'shot')) process.exitCode = 2;
}

main().catch((err) => { console.error(err); process.exit(2); });
