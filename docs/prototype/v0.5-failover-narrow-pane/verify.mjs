#!/usr/bin/env node
// verify.mjs — Headless Chrome CDP verification for TAR v0.5 narrow-pane prototype (#96).
// Zero npm dependencies: raw Node http server + Node 24 built-in WebSocket + Chrome DevTools Protocol.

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tar96-chrome-'));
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
    const events = [];

    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
      resolve({ ws, send, events });
    });

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
        events.push(msg);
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
      width: 1280,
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
    await new Promise((r) => setTimeout(r, 500));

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

    // 1. Check 4-tab shell (SkillOptView removed)
    const tabs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="tar-tabs"] [role="tab"]')).map(el => el.dataset.view)`);
    assert(JSON.stringify(tabs) === JSON.stringify(['roster', 'routing', 'skills', 'status']), `Expected 4 tabs, got ${JSON.stringify(tabs)}`);

    // 2. Overflow matrix: 3 widths (280, 320, 380) x 2 themes (light, dark) x 4 views
    const widths = [280, 320, 380];
    const themes = ['light', 'dark'];
    const views = ['routing', 'status', 'roster', 'skills'];
    const overflowFailures = [];

    for (const theme of themes) {
      await evalJs(`document.querySelector('[data-testid="theme-btn-${theme}"]').click()`);
      for (const w of widths) {
        await evalJs(`document.querySelector('[data-testid="width-btn-${w}"]').click()`);
        for (const v of views) {
          await evalJs(`document.querySelector('[data-testid="tab-${v}"]').click()`);
          await new Promise((r) => setTimeout(r, 40));
          const metrics = await evalJs(`(() => {
            const pane = document.querySelector('[data-testid="orca-pane"]');
            const main = document.querySelector('[data-testid="tar-main"]');
            const paneRect = pane.getBoundingClientRect();
            let worstChild = null;
            for (const el of pane.querySelectorAll('*')) {
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) continue;
              const overflow = Math.round(r.right - paneRect.right);
              if (overflow > 2) {
                worstChild = { tag: el.tagName, cls: el.className, overflow };
                break;
              }
            }
            return {
              paneScroll: pane.scrollWidth,
              paneClient: pane.clientWidth,
              mainScroll: main.scrollWidth,
              mainClient: main.clientWidth,
              worstChild,
            };
          })()`);
          if (metrics.mainScroll > metrics.mainClient + 1 || metrics.worstChild) {
            overflowFailures.push({ theme, w, v, metrics });
          }
        }
      }
    }
    assert(overflowFailures.length === 0, `Horizontal overflow detected: ${JSON.stringify(overflowFailures)}`);

    // 3. Test 280px Confirm Dispatch Drawer + Manual Cooldown + Overflow
    await evalJs(`document.querySelector('[data-testid="width-btn-280"]').click()`);
    await evalJs(`document.querySelector('[data-testid="theme-btn-light"]').click()`);
    await evalJs(`document.querySelector('[data-testid="tab-roster"]').click()`);
    await evalJs(`document.querySelector('[data-testid="open-confirm-drawer-btn"]').click()`);
    const drawerOverflow = await evalJs(`(() => {
      const body = document.querySelector('.tar-drawer-body');
      return body.scrollWidth - body.clientWidth;
    })()`);
    assert(drawerOverflow <= 1, `Drawer horizontal overflow at 280px: ${drawerOverflow}px`);
    await evalJs(`document.querySelector('[data-testid="drawer-hop-1"]').click()`);
    await evalJs(`document.querySelector('[data-testid="close-drawer-btn"]').click()`);

    // 4. Test 4-Level Status Bar Priority (P0 -> P1 -> P2 -> P3) and click jump
    await evalJs(`document.querySelector('[data-testid="scenario-cooldown_p0"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').className`)).includes('is-p0'), 'Expected P0 status bar');
    await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="tar-panel-shell"]').dataset.activeView`)) === 'status', 'P0 click should jump to status');

    await evalJs(`document.querySelector('[data-testid="scenario-skill_p1"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').className`)).includes('is-p1'), 'Expected P1 status bar');
    await evalJs(`document.querySelector('[data-testid="tab-routing"]').click()`);
    await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="tar-panel-shell"]').dataset.activeView`)) === 'skills', 'P1 click should jump to skills');

    await evalJs(`document.querySelector('[data-testid="scenario-spillover_p2"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').className`)).includes('is-p2'), 'Expected P2 status bar');

    await evalJs(`document.querySelector('[data-testid="scenario-ready_p3"]').click()`);
    assert((await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').className`)).includes('is-p3'), 'Expected P3 status bar');

    // 5. Test RoutingView: Auto-Recommend + Add dsh Fallback (Q3=B inline hint) + Reorder + Concurrency Cap
    await evalJs(`document.querySelector('[data-testid="scenario-cooldown_p0"]').click()`);
    await evalJs(`document.querySelector('[data-testid="tab-routing"]').click()`);
    await evalJs(`document.querySelector('[data-testid="auto-recommend-btn"]').click()`);
    await evalJs(`document.querySelector('[data-testid="add-hop-btn-deep"]').click()`);
    await evalJs(`document.querySelector('[data-testid="confirm-add-hop-deep"]').click()`);
    const deepText = await evalJs(`document.querySelector('[data-testid="track-card-deep"]').textContent`);
    assert(deepText.includes('dsh') && deepText.includes('Q3=B'), 'Expected added dsh hop with Q3=B inline hint');
    // Reorder hop 2 up to hop 1
    await evalJs(`document.querySelector('[data-testid="hop-deep-2"] [data-action="move-hop"][data-dir="-1"]').click()`);
    const hop1TextAfterMove = await evalJs(`document.querySelector('[data-testid="hop-deep-1"]').textContent`);
    assert(hop1TextAfterMove.includes('dsh'), 'Expected dsh hop moved up to index 1');
    await evalJs(`document.querySelector('[data-testid="cap-claude-3"]').click()`);
    const capActive = await evalJs(`document.querySelector('[data-testid="cap-claude-3"]').className.includes('is-active')`);
    assert(capActive, 'Expected claude cap preset 3 active');

    // 6. Test StatusView: Dual-Granularity Cooldowns, Recovery, and Anti-Misclick Manual Break
    await evalJs(`document.querySelector('[data-testid="tab-status"]').click()`);
    const statusText = await evalJs(`document.querySelector('[data-testid="status-cooldown-card"]').textContent`);
    assert(statusText.includes('整 Agent 冷却') && statusText.includes('单模型冷却'), 'Expected both agent and model cooldown badges');
    await evalJs(`document.querySelector('[data-testid="recover-btn-agent:claude"]').click()`);
    const afterRecover = await evalJs(`document.querySelector('[data-testid="cooldown-item-agent:claude"]') === null`);
    assert(afterRecover, 'Expected agent:claude cooldown cleared immediately');
    await evalJs(`document.querySelector('[data-testid="open-manual-break-btn"]').click()`);
    await evalJs(`document.querySelector('[data-testid="confirm-manual-break-btn"]').click()`);
    const afterBreak = await evalJs(`document.querySelector('[data-testid="cooldown-item-agent:claude"]') !== null`);
    assert(afterBreak, 'Expected agent:claude cooldown re-created via 2-step manual break');

    // 7. Test Dispatch Feedback: Quick Dispatch Auto-Failover (cooldown + pre-launch), All-Cooled Hard Block, Uncertain Hard Stop, Drawer Cooldown
    await evalJs(`document.querySelector('[data-testid="tab-roster"]').click()`);
    await evalJs(`document.querySelector('[data-testid="quick-dispatch-btn"]').click()`);
    const failoverText = await evalJs(`document.querySelector('[data-testid="dispatch-failover-banner"]')?.textContent || ''`);
    assert(failoverText.includes('已自动切换备用'), `Expected honest failover banner, got: ${failoverText}`);

    await evalJs(`document.querySelector('[data-testid="scenario-ready_p3"]').click()`);
    await evalJs(`document.querySelector('[data-testid="tab-roster"]').click()`);
    await evalJs(`document.querySelector('[data-action="set-sim-mode"][data-mode="prelaunch_fail"]').click()`);
    await evalJs(`document.querySelector('[data-testid="quick-dispatch-btn"]').click()`);
    const prelaunchText = await evalJs(`document.querySelector('[data-testid="dispatch-failover-banner"]')?.textContent || ''`);
    assert(prelaunchText.includes('pre-launch 失败'), `Expected pre-launch failover banner, got: ${prelaunchText}`);

    await evalJs(`document.querySelector('[data-testid="open-confirm-drawer-btn"]').click()`);
    await evalJs(`document.querySelector('[data-action="toggle-drawer-cooldown"]').click()`);
    await evalJs(`document.querySelector('[data-testid="drawer-submit-cooldown-btn"]').click()`);
    const drawerP0 = await evalJs(`document.querySelector('[data-testid="statusbar-tar-item"]').className.includes('is-p0')`);
    assert(drawerP0, 'Expected drawer manual cooldown report to activate P0 status bar');
    await evalJs(`document.querySelector('[data-testid="close-drawer-btn"]').click()`);

    await evalJs(`document.querySelector('[data-testid="scenario-all_exhausted"]').click()`);
    const allCooledText = await evalJs(`document.querySelector('[data-testid="dispatch-all-cooled-banner"]')?.textContent || ''`);
    assert(allCooledText.includes('严禁自动盲派'), `Expected all-cooled hard gate banner`);

    await evalJs(`document.querySelector('[data-testid="scenario-uncertain_stop"]').click()`);
    const uncertainText = await evalJs(`document.querySelector('[data-testid="dispatch-uncertain-banner"]')?.textContent || ''`);
    assert(uncertainText.includes('禁止自动切备用') && uncertainText.includes('禁止写入冷却'), `Expected uncertain hard-stop banner`);

    // Optional screenshot export when --shots <dir> is passed
    const shotsIdx = process.argv.indexOf('--shots');
    if (shotsIdx !== -1 && process.argv[shotsIdx + 1]) {
      const shotsDir = process.argv[shotsIdx + 1];
      fs.mkdirSync(shotsDir, { recursive: true });
      const captures = [
        { name: '01-routing-280-light.png', setup: `document.querySelector('[data-testid="scenario-cooldown_p0"]').click(); document.querySelector('[data-testid="width-btn-280"]').click(); document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="tab-routing"]').click();` },
        { name: '02-status-320-dark.png', setup: `document.querySelector('[data-testid="scenario-cooldown_p0"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="theme-btn-dark"]').click(); document.querySelector('[data-testid="tab-status"]').click();` },
        { name: '03-roster-drawer-280-light.png', setup: `document.querySelector('[data-testid="scenario-cooldown_p0"]').click(); document.querySelector('[data-testid="width-btn-280"]').click(); document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="tab-roster"]').click(); document.querySelector('[data-testid="open-confirm-drawer-btn"]').click();` },
        { name: '04-uncertain-320-dark.png', setup: `document.querySelector('[data-testid="scenario-uncertain_stop"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="theme-btn-dark"]').click();` },
      ];
      for (const cap of captures) {
        await evalJs(cap.setup);
        await new Promise((r) => setTimeout(r, 80));
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shotsDir, cap.name), Buffer.from(shot.data, 'base64'));
      }
    }

    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);

    console.log(JSON.stringify({
      ok: true,
      checkedMatrix: { widths, themes, views, totalCells: widths.length * themes.length * views.length },
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      drawerOverflowAt280px: drawerOverflow,
      verifiedFlows: [
        '4-tab slimmed shell (SkillOptView removed)',
        '4-level status bar P0/P1/P2/P3 & click jump',
        'RoutingView fallback add/reorder, Q3=B dsh inline hint, auto-recommend, Concurrency Cap',
        'StatusView dual-granularity cooldowns, 1-click recover, 2-step anti-misclick manual break',
        'RosterView Quick Dispatch failover (cooldown + pre-launch), all-cooled hard block, uncertain hard-stop, Confirm Dispatch drawer + inline cooldown report',
      ],
    }, null, 2));
  } finally {
    cdp.ws.close();
    chrome.proc.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch (_) {
      // Ignore transient temp dir lock on exit
    }
    server.close();
  }
}

run().catch((err) => {
  console.error(err.stack || err.message || err);
  process.exit(1);
});
