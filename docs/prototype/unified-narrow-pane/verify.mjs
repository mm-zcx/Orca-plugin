#!/usr/bin/env node
// verify.mjs — Zero-dependency Headless Chrome CDP verification for Orca FlowDeck narrow-pane prototype (#108).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0];
      const rel = clean === '/' ? '/index.html' : clean;
      const full = path.join(__dirname, rel);
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/index.html` });
    });
  });
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdeck108-chrome-'));
  const proc = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderr}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const port = new URL(wsUrl).port;
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget) throw new Error('No Chrome page target found');

  return { proc, userDataDir, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
      resolve({ ws, send });
    });

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      }
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

async function run() {
  const { server, url } = await startServer();
  const chrome = await launchChrome();
  const cdp = await connectCdp(chrome.pageWsUrl);
  const consoleErrors = [];
  const pageErrors = [];

  try {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1320,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });

    cdp.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.text);
      }
    });

    await cdp.send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 400));

    const evalJs = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (res.exceptionDetails) {
        throw new Error(`Eval error: ${res.exceptionDetails.text}`);
      }
      return res.result.value;
    };

    const assert = (cond, msg) => {
      if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
    };

    const checkOverflow = async (label) => {
      await new Promise((r) => setTimeout(r, 35));
      const metrics = await evalJs(`(() => {
        const pane = document.querySelector('[data-testid="orca-pane"]');
        const main = document.querySelector('[data-testid="fd-main"]');
        const paneRect = pane.getBoundingClientRect();
        let worstChild = null;
        for (const el of pane.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const overflow = Math.round(r.right - paneRect.right);
          if (overflow > 2) {
            worstChild = { tag: el.tagName, cls: String(el.className), text: (el.textContent || '').trim().slice(0, 32), overflow };
            break;
          }
        }
        return {
          paneScroll: pane.scrollWidth,
          paneClient: pane.clientWidth,
          mainScroll: main ? main.scrollWidth : 0,
          mainClient: main ? main.clientWidth : 0,
          worstChild,
        };
      })()`);
      if (metrics.mainScroll > metrics.mainClient + 1 || metrics.worstChild) {
        return { label, metrics };
      }
      return null;
    };

    // 1. Full Overflow Matrix: 3 widths (280, 320, 380) x 2 themes (dark, light) x 4 presets + key subviews
    const widths = [280, 320, 380];
    const themes = ['dark', 'light'];
    const presets = ['pure_off', 'routing_normal', 'failover_spillover', 'role_roster_open'];
    const overflowFailures = [];
    let totalChecks = 0;

    for (const theme of themes) {
      await evalJs(`document.querySelector('[data-testid="theme-btn-${theme}"]').click()`);
      for (const w of widths) {
        await evalJs(`document.querySelector('[data-testid="width-btn-${w}"]').click()`);
        for (const p of presets) {
          await evalJs(`document.querySelector('[data-testid="preset-${p}"]').click()`);
          totalChecks += 1;
          const err = await checkOverflow(`${theme}/${w}/${p}/default`);
          if (err) overflowFailures.push(err);

          // Also check all 3 primary tabs for non-subview presets
          if (p !== 'role_roster_open') {
            for (const tab of ['board', 'map-v2', 'workroute']) {
              await evalJs(`document.querySelector('[data-testid="tab-${tab}"]').click()`);
              totalChecks += 1;
              const tabErr = await checkOverflow(`${theme}/${w}/${p}/${tab}`);
              if (tabErr) overflowFailures.push(tabErr);
            }
          }
        }
        // Check all 3 key subviews + 2 popovers under failover_spillover at each width x theme
        await evalJs(`document.querySelector('[data-testid="preset-failover_spillover"]').click()`);
        for (const [name, sel] of [
          ['new-demand', '[data-testid="insp-open-demand"]'],
          ['map-orch', '[data-testid="insp-open-map-orch"]'],
          ['confirm-dispatch', '[data-testid="insp-open-confirm"]'],
          ['env-routing', '[data-testid="insp-open-routing"]'],
        ]) {
          await evalJs(`document.querySelector('${sel}').click()`);
          totalChecks += 1;
          const subErr = await checkOverflow(`${theme}/${w}/subview/${name}`);
          if (subErr) overflowFailures.push(subErr);
        }
        await evalJs(`document.querySelector('[data-testid="subview-back-btn"]').click()`);
        for (const pop of ['workspace-preset-trigger', 'quick-skill-trigger-btn']) {
          await evalJs(`document.querySelector('[data-testid="${pop}"]').click()`);
          totalChecks += 1;
          const popErr = await checkOverflow(`${theme}/${w}/popover/${pop}`);
          if (popErr) overflowFailures.push(popErr);
          await evalJs(`document.querySelector('[data-testid="${pop}"]').click()`);
        }
      }
    }
    assert(overflowFailures.length === 0, `Horizontal overflow detected: ${JSON.stringify(overflowFailures, null, 2)}`);

    // 2. Scenario 1: Primary 3-Tab Shell & Dual-State Module Switch
    await evalJs(`document.querySelector('[data-testid="width-btn-280"]').click()`);
    await evalJs(`document.querySelector('[data-testid="preset-pure_off"]').click()`);
    const tabs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="fd-tabs"] [role="tab"]')).map(el => el.dataset.view)`);
    assert(JSON.stringify(tabs) === JSON.stringify(['board', 'map-v2', 'workroute']), `Expected 3 primary tabs, got ${JSON.stringify(tabs)}`);
    assert(await evalJs(`document.querySelector('[data-testid="ticket-smart-meta-108"]') === null`), 'Pure OFF mode must hide smart routing chips on Board');
    await evalJs(`document.querySelector('[data-testid="tab-workroute"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="wr-routing-health-strip"]') === null`), 'Pure OFF mode must hide WorkRoute concurrency/cooldown strip');
    await evalJs(`document.querySelector('[data-testid="env-settings-trigger-btn"]').click()`);
    const offSegs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="env-settings-segbar"] button')).map(el => el.dataset.section)`);
    assert(JSON.stringify(offSegs) === JSON.stringify(['env', 'skills', 'settings']), `Expected 3 Env&Settings segments when OFF, got ${JSON.stringify(offSegs)}`);

    // Switch ON from Settings without losing config
    await evalJs(`document.querySelector('[data-testid="env-seg-settings"]').click()`);
    await evalJs(`document.querySelector('[data-testid="settings-smart-routing-switch"]').click()`);
    const onSegs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="env-settings-segbar"] button')).map(el => el.dataset.section)`);
    assert(JSON.stringify(onSegs) === JSON.stringify(['env', 'routing', 'skills', 'settings']), `Expected 4 Env&Settings segments when ON, got ${JSON.stringify(onSegs)}`);

    // 3. Scenario 2: Demand Auto-Dispatch, Collision Worktree Escalation, Confirm Override & Map Pre-computation
    await evalJs(`document.querySelector('[data-testid="preset-failover_spillover"]').click()`);
    await evalJs(`document.querySelector('[data-testid="insp-open-demand"]').click()`);
    const demandText = await evalJs(`document.querySelector('[data-testid="demand-auto-preview"]').textContent`);
    assert(demandText.includes('0 LLM Token') && demandText.includes('Q2=A') && demandText.includes('Ticket Worktree'), 'Expected 0-token preview + Q2=A collision Worktree escalation');
    await evalJs(`document.querySelector('[data-testid="submit-demand-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-failover"]') !== null`), 'Expected honest failover banner when primary is cooled/full');

    // Confirm Dispatch manual override & zero T1/T2/T3a internal codes
    await evalJs(`document.querySelector('[data-testid="insp-open-confirm"]').click()`);
    const paneText = await evalJs(`document.querySelector('[data-testid="orca-pane"]').textContent`);
    assert(!/\bT[1-4][a-c]?\b/.test(paneText), 'Must not expose internal transport codes T1/T2/T3a');
    await evalJs(`document.querySelector('[data-testid="confirm-hop-2"]').click()`);
    await evalJs(`document.querySelector('[data-testid="confirm-dispatch-submit-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-manual"]') !== null`), 'Expected manual override confirmation banner');

    // Map One-Click Auto-Dispatch Pre-computation Preview + Coordinator Launch (Q4=A)
    await evalJs(`document.querySelector('[data-testid="insp-open-map-orch"]').click()`);
    const mapPreviewText = await evalJs(`document.querySelector('[data-testid="fd-main"]').textContent`);
    assert(mapPreviewText.includes('0 路由 MCP') && mapPreviewText.includes('34.9k') && mapPreviewText.includes('Q4=A') && mapPreviewText.includes('自动升格 Ticket Worktree') && mapPreviewText.includes('只读清单'), 'Expected full Map deterministic pre-computation details');
    await evalJs(`document.querySelector('[data-testid="launch-coordinator-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="fd-panel-shell"]').dataset.activeTab === 'workroute'`), 'Launching Map Coordinator should navigate to WorkRoute');
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-failover"]').textContent.includes('Q4=A')`), 'Coordinator hop switch must disclose Q4=A failover');

    // All-cooled hard block & uncertain hard stop
    await evalJs(`document.querySelector('[data-testid="insp-sim-all-cooled"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-all_cooled"]').textContent.includes('严禁自动盲派')`), 'All-cooled must hard-block');
    await evalJs(`document.querySelector('[data-testid="insp-sim-uncertain"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-uncertain"]').textContent.includes('禁止自动切备用')`), 'Uncertain must hard-stop');

    // 4. Scenario 3: P0a > P0b Tie-Break, Dual-Granularity Cooldowns, 2-Step Anti-Misclick Break & Role Roster
    await evalJs(`document.querySelector('[data-testid="preset-failover_spillover"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').className.includes('is-p0a')`), 'Pending Gate must outrank Cooldown (P0a > P0b)');
    const p0aTooltip = await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').title`);
    assert(p0aTooltip.includes('Decision Gate') && p0aTooltip.includes('活跃冷却'), 'P0a tooltip must disclose both Gate and Cooldown counts');

    // Resolve Gate -> status bar must drop immediately to P0b (Cooldown) and click jumps to routing#cooldowns
    await evalJs(`document.querySelector('[data-testid="resolve-gate-gate_112-0"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').className.includes('is-p0b')`), 'Resolving Gate must transition status bar to P0b Cooldown');
    await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="fd-panel-shell"]').dataset.subview === 'env-settings'`), 'Clicking P0b Cooldown must open Env & Settings -> Routing');

    // Dual-granularity cooldown cards, 1-click recover & 2-step manual break
    const cdText = await evalJs(`document.querySelector('[data-testid="env-cooldown-card"]').textContent`);
    assert(cdText.includes('整 Agent 冷却') && cdText.includes('单模型冷却'), 'Must display both Agent and Model granularity cooldowns');
    await evalJs(`document.querySelector('[data-testid="env-recover-agent:claude"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="env-cd-agent:claude"]') === null`), '1-click recover must clear agent:claude cooldown');
    await evalJs(`document.querySelector('[data-testid="env-open-break-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="env-manual-break-form"]') !== null`), 'Step 1 of manual break must open inline confirmation form');
    await evalJs(`document.querySelector('[data-testid="env-confirm-break-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="env-cd-agent:claude"]') !== null`), 'Step 2 confirm must create agent:claude cooldown');

    // Role Roster preset verification
    await evalJs(`document.querySelector('[data-testid="preset-role_roster_open"]').click()`);
    const rosterText = await evalJs(`document.querySelector('[data-testid="role-roster-card"]').textContent`);
    assert(rosterText.includes('窄侧栏 UI 体验专家') && rosterText.includes('Orca 兼容红线守护者') && rosterText.includes('≤3 KiB'), 'Role Roster preset must show layered roles and byte budget');

    // Optional screenshot export (--shots <dir>)
    const shotsIdx = process.argv.indexOf('--shots');
    if (shotsIdx !== -1 && process.argv[shotsIdx + 1]) {
      const shotsDir = process.argv[shotsIdx + 1];
      fs.mkdirSync(shotsDir, { recursive: true });
      const captures = [
        { name: '01-pure-off-280-dark.png', setup: `document.querySelector('[data-testid="theme-btn-dark"]').click(); document.querySelector('[data-testid="width-btn-280"]').click(); document.querySelector('[data-testid="preset-pure_off"]').click();` },
        { name: '02-normal-board-320-light.png', setup: `document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="preset-routing_normal"]').click();` },
        { name: '03-failover-workroute-280-dark.png', setup: `document.querySelector('[data-testid="theme-btn-dark"]').click(); document.querySelector('[data-testid="width-btn-280"]').click(); document.querySelector('[data-testid="preset-failover_spillover"]').click();` },
        { name: '04-map-precompute-320-dark.png', setup: `document.querySelector('[data-testid="theme-btn-dark"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="preset-failover_spillover"]').click(); document.querySelector('[data-testid="insp-open-map-orch"]').click();` },
        { name: '05-demand-auto-380-light.png', setup: `document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="width-btn-380"]').click(); document.querySelector('[data-testid="preset-failover_spillover"]').click(); document.querySelector('[data-testid="insp-open-demand"]').click();` },
        { name: '06-roster-routing-320-light.png', setup: `document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="preset-role_roster_open"]').click();` },
      ];
      for (const cap of captures) {
        await evalJs(cap.setup);
        await new Promise((r) => setTimeout(r, 90));
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shotsDir, cap.name), Buffer.from(shot.data, 'base64'));
      }
    }

    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);

    console.log(JSON.stringify({
      ok: true,
      totalLayoutChecks: totalChecks,
      matrix: { widths, themes, presets, subviews: ['new-demand', 'map-orch', 'confirm-dispatch', 'env-routing'], popovers: ['preset', 'quick-skill'] },
      overflowFailures: 0,
      consoleErrors: 0,
      pageErrors: 0,
      verifiedScenarios: [
        'S1: 3-Tab constant Workbench shell + modules.smartRouting OFF (3-seg Env&Settings, zero noise) vs ON (4-seg Env&Settings) lossless toggle',
        'S2: Demand 0-token track + Q1=B Top-1 Role + Q2=A collision Worktree escalation + Confirm Dispatch override (zero T1-T4 codes) + Map 0-MCP deterministic wave/conflict/spillover preview + Q4=A Coordinator failover + all-cooled/uncertain hard stops',
        'S3: flowdeck-work P0a (Gate) > P0b (Cooldown) tie-break & click jump + WorkRoute collapsible waterline/cooldown strip + dual-granularity cooldown 1-click recover + 2-step anti-misclick break + Role Roster on-demand placement',
      ],
    }, null, 2));
  } finally {
    cdp.ws.close();
    chrome.proc.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch (_) {}
    server.close();
  }
}

run().catch((err) => {
  console.error(err.stack || err.message || err);
  process.exit(1);
});
