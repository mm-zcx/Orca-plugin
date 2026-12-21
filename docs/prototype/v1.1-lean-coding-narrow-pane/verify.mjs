#!/usr/bin/env node
// verify.mjs — Zero-dependency Headless Chrome CDP verification for Orca FlowDeck v1.1 Lean Coding prototype (#128).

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdeck128-chrome-'));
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
    await new Promise((r) => setTimeout(r, 350));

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

    const checkPaneIntegrity = async (label) => {
      await new Promise((r) => setTimeout(r, 25));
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
            worstChild = { tag: el.tagName, cls: String(el.className), text: (el.textContent || '').trim().slice(0, 40), overflow };
            break;
          }
        }
        const text = pane.textContent || '';
        const hasForbiddenGlyph = /[▶▾▸■]/.test(text);
        const hasInternalCode = /\\bT[1-4][a-c]?\\b/.test(text);
        const topbar = pane.querySelector('[data-testid="fd-topbar"]');
        const tabbar = pane.querySelector('[data-testid="fd-tabs"]');
        const statusbar = pane.querySelector('[data-testid="orca-statusbar"]');
        return {
          paneScroll: pane.scrollWidth,
          paneClient: pane.clientWidth,
          mainScroll: main ? main.scrollWidth : 0,
          mainClient: main ? main.clientWidth : 0,
          worstChild,
          hasForbiddenGlyph,
          hasInternalCode,
          topbarBtnCount: topbar ? topbar.querySelectorAll(':scope > button').length : null,
          tabCount: tabbar ? tabbar.querySelectorAll('[role="tab"]').length : null,
          statusItemCount: statusbar ? statusbar.querySelectorAll(':scope > button').length : null,
        };
      })()`);

      if (metrics.mainScroll > metrics.mainClient + 1 || metrics.paneScroll > metrics.paneClient + 1 || metrics.worstChild) {
        return { label, reason: 'overflow', metrics };
      }
      if (metrics.hasForbiddenGlyph) {
        return { label, reason: 'forbidden_glyph', metrics };
      }
      if (metrics.hasInternalCode) {
        return { label, reason: 'internal_T1_T4_code', metrics };
      }
      if (metrics.topbarBtnCount !== null && metrics.topbarBtnCount !== 4) {
        return { label, reason: `topbar_btn_count_${metrics.topbarBtnCount}`, metrics };
      }
      if (metrics.tabCount !== null && metrics.tabCount !== 3) {
        return { label, reason: `tab_count_${metrics.tabCount}`, metrics };
      }
      if (metrics.statusItemCount !== 2) {
        return { label, reason: `status_item_count_${metrics.statusItemCount}`, metrics };
      }
      return null;
    };

    // 1. Full Layout Matrix: 3 widths (280, 320, 380) x 2 themes (dark, light) x 4 scenarios x 6 views/overlays = 144 + 6 remote variant = 150 checks
    const widths = [280, 320, 380];
    const themes = ['dark', 'light'];
    const presets = ['lean_off', 'lean_observed', 'lean_partial_drift', 'lean_band_bridge'];
    const views = [
      { id: 'workroute-collapsed', open: `document.querySelector('[data-testid="insp-open-wr-collapsed"]').click()` },
      { id: 'workroute-expanded', open: `document.querySelector('[data-testid="insp-open-wr-expanded"]').click()` },
      { id: 'quick-skill-float', open: `document.querySelector('[data-testid="insp-open-skills"]').click()` },
      { id: 'preset-popover', open: `document.querySelector('[data-testid="insp-open-preset"]').click()` },
      { id: 'confirm-dispatch', open: `document.querySelector('[data-testid="insp-open-confirm"]').click()` },
      { id: 'env-settings', open: `document.querySelector('[data-testid="insp-open-settings"]').click()` },
    ];

    const failures = [];
    let totalChecks = 0;

    for (const theme of themes) {
      await evalJs(`document.querySelector('[data-testid="theme-btn-${theme}"]').click()`);
      for (const w of widths) {
        await evalJs(`document.querySelector('[data-testid="width-btn-${w}"]').click()`);
        for (const p of presets) {
          await evalJs(`document.querySelector('[data-testid="preset-${p}"]').click()`);
          for (const v of views) {
            await evalJs(v.open);
            totalChecks += 1;
            const err = await checkPaneIntegrity(`${theme}/${w}/${p}/${v.id}`);
            if (err) failures.push(err);
          }
          // Also verify Variant B (remote relayed-wsl) inside lean_partial_drift expanded WorkRoute
          if (p === 'lean_partial_drift') {
            await evalJs(`document.querySelector('[data-testid="insp-open-wr-expanded"]').click(); document.querySelector('[data-testid="variant-remote-btn"]').click();`);
            totalChecks += 1;
            const err = await checkPaneIntegrity(`${theme}/${w}/${p}/workroute-remote-unobserved`);
            if (err) failures.push(err);
          }
        }
      }
    }

    assert(failures.length === 0, `Layout/integrity matrix failures (${failures.length}): ${JSON.stringify(failures, null, 2)}`);

    // 2. End-to-End Interactive Flow Assertions
    await evalJs(`document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="theme-btn-dark"]').click();`);

    // Flow A: lean_off — 0 Lean Coding DOM in WorkRoute, 0 /ponytail* in Quick Skill Float, no level selectors
    await evalJs(`document.querySelector('[data-testid="preset-lean_off"]').click()`);
    const offWrDomCount = await evalJs(`document.querySelectorAll('[data-testid="fd-main"] [data-lean-coding-dom="true"]').length`);
    assert(offWrDomCount === 0, `lean_off must have 0 Lean Coding DOM in WorkRoute, got ${offWrDomCount}`);
    assert(await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]') === null`), 'lean_off must omit hygiene strip');

    await evalJs(`document.querySelector('[data-testid="quick-skill-trigger-btn"]').click()`);
    const offPonytailSkills = await evalJs(`document.querySelectorAll('[data-ponytail-skill="true"]').length`);
    assert(offPonytailSkills === 0, `lean_off Quick Skill Float must have 0 /ponytail* items, got ${offPonytailSkills}`);

    await evalJs(`document.querySelector('[data-testid="workspace-preset-trigger"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="ws-preset-lean-level-select"]') === null`), 'lean_off Preset Popover must hide leanCodingLevel selector');

    await evalJs(`document.querySelector('[data-testid="insp-open-confirm"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-coding-card"]') === null`), 'lean_off Confirm Dispatch must hide leanCodingLevel override');

    await evalJs(`document.querySelector('[data-testid="insp-open-settings"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-coding-switch"]').getAttribute('aria-checked') === 'false'`), 'lean_off switch must be OFF');
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-level-select"]') === null`), 'lean_off settings must have 0 extra clutter');

    // Flow B: Toggle leanCoding off -> on -> off -> on (verify lossless state restoration)
    await evalJs(`document.querySelector('[data-testid="settings-lean-coding-switch"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-level-select"]').value === 'full'`), 'Expected initial level full after turning ON');
    await evalJs(`(() => { const s = document.querySelector('[data-testid="settings-lean-level-select"]'); s.value = 'ultra'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await evalJs(`document.querySelector('[data-testid="settings-band-bridge-switch"]').click()`);
    // Toggle OFF
    await evalJs(`document.querySelector('[data-testid="settings-lean-coding-switch"]').click()`);
    await evalJs(`document.querySelector('[data-testid="insp-open-wr-expanded"]').click()`);
    assert(await evalJs(`document.querySelectorAll('[data-testid="fd-main"] [data-lean-coding-dom="true"]').length === 0`), 'Toggling OFF must restore 0 WorkRoute Lean DOM');
    // Toggle back ON -> verify ultra & bandBridge restored losslessly
    await evalJs(`document.querySelector('[data-testid="insp-open-settings"]').click(); document.querySelector('[data-testid="settings-lean-coding-switch"]').click();`);
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-level-select"]').value === 'ultra'`), 'Toggling back ON must preserve saved level ultra');
    assert(await evalJs(`document.querySelector('[data-testid="settings-band-bridge-switch"]').getAttribute('aria-checked') === 'true'`), 'Toggling back ON must preserve bandBridge=true');

    // Flow C: lean_observed — collapsed summary, expanded metrics, test toggle, 4 /ponytail* skills, Confirm Dispatch differential Role Persona budget
    await evalJs(`document.querySelector('[data-testid="preset-lean_observed"]').click()`);
    const collapsedText = await evalJs(`document.querySelector('[data-testid="hygiene-collapsed-summary"]').textContent`);
    assert(collapsedText.includes('精简: full') && collapsedText.includes('复用 74%') && collapsedText.includes('测试 ✓ 18') && collapsedText.includes('⚠ 悬空 2') && collapsedText.includes('debt 3'), `Unexpected collapsed strip: ${collapsedText}`);

    await evalJs(`document.querySelector('[data-testid="toggle-hygiene-strip-btn"]').click()`);
    const expandedText = await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent`);
    assert(expandedText.includes('14 reused / 5 new') && expandedText.includes('src/routing/classifier.ts:142') && expandedText.includes('src/delivery.ts:88') && expandedText.includes('3 total · 1 missing trigger') && expandedText.includes('已实测 (本地 Git + Hook)'), 'Missing expanded hygiene fields');

    await evalJs(`document.querySelector('[data-testid="hygiene-test-fail"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-chip-tests"]').textContent.includes('失败')`), 'Test toggle fail did not update chip');
    await evalJs(`document.querySelector('[data-testid="hygiene-test-stale"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-chip-tests"]').textContent.includes('过期')`), 'Test toggle stale did not update chip');
    await evalJs(`document.querySelector('[data-testid="hygiene-test-pass"]').click()`);

    await evalJs(`document.querySelector('[data-testid="quick-skill-trigger-btn"]').click()`);
    const onPonytailSkills = await evalJs(`document.querySelectorAll('[data-ponytail-skill="true"]').length`);
    assert(onPonytailSkills === 4, `lean_observed Quick Skill Float must have 4 /ponytail* skills, got ${onPonytailSkills}`);

    await evalJs(`document.querySelector('[data-testid="insp-open-confirm"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('implementer <=600B (TDD 优先)')`), 'Expected implementer <=600B (TDD 优先)');
    await evalJs(`(() => { const s = document.querySelector('[data-testid="confirm-role-select"]'); s.value = 'builtin/reviewer'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('reviewer <=250B')`), 'Expected reviewer <=250B');
    await evalJs(`(() => { const s = document.querySelector('[data-testid="confirm-role-select"]'); s.value = 'builtin/architect'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('architect 0B')`), 'Expected architect 0B in full level');

    // Flow D: lean_partial_drift — honest degradation (— never 0% / ✓ / $0.00) + non-silent AGENTS.md drift sync + external coexistence
    await evalJs(`document.querySelector('[data-testid="preset-lean_partial_drift"]').click()`);
    const partialText = await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent`);
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-reuse-value"]').textContent.trim() === '—'`), 'Partial local (<3 defs) reuse_pct must render —');
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-tests-value"]').textContent.trim() === '测试 —'`), 'Partial local tests must render 测试 —');
    assert(!partialText.includes('0%'), 'Partial local must never render 0%');

    await evalJs(`document.querySelector('[data-testid="variant-remote-btn"]').click()`);
    const remoteText = await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent`);
    assert(remoteText.includes('relayed-wsl:Ubuntu') && remoteText.includes('零 WSL 唤醒'), 'Remote variant must show relayed-wsl zero-WSL-wakeup banner');
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-reuse-value"]').textContent.trim() === '—'`), 'Remote reuse must render —');
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-callers-count"]').textContent.trim() === '—'`), 'Remote callers must render —');
    assert(!remoteText.includes('$0.00'), 'Remote variant must never render $0.00');

    await evalJs(`document.querySelector('[data-testid="insp-open-settings"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="agents-md-drift-callout"]') !== null`), 'Expected non-silent AGENTS.md drift callout');
    assert(await evalJs(`document.querySelector('[data-testid="external-ponytail-callout"]') !== null`), 'Expected external Ponytail coexistence warning');
    const dualText = await evalJs(`document.querySelector('[data-testid="dual-channel-coverage-card"]').textContent`);
    assert(dualText.includes('派发链: 全 Agent 100%') && dualText.includes('自由对话: AGENTS.md 独立块'), 'Expected dual-channel delivery coverage breakdown');

    await evalJs(`document.querySelector('[data-testid="sync-agents-lean-btn"]').click()`);
    assert(await evalJs(`document.querySelector('[data-testid="agents-md-drift-callout"]') === null`), 'Clicking sync must clear AGENTS.md drift callout');
    assert(await evalJs(`document.querySelector('[data-testid="agents-md-synced-callout"]').textContent.includes('已同步 (ultra')`), 'Synced callout must confirm ultra');

    // Flow E: lean_band_bridge — explicit read-only Claude Code ledger label & honest caveat
    await evalJs(`document.querySelector('[data-testid="preset-lean_band_bridge"]').click()`);
    const bandText = await evalJs(`document.querySelector('[data-testid="band-bridge-summary"]').textContent`);
    assert(bandText.includes('$12.40 · 1.8M tok · 42m'), 'Expected Band metrics readout');
    assert(bandText.includes('仅外部 Claude Code 账本 (只读)'), 'Expected explicit read-only Claude Code coverage label');
    assert(bandText.includes('复制 board.html 路径') && bandText.includes('绝不写入 CSV'), 'Expected copy board.html button and non-write caveat');

    // Optional screenshot export (--shots <dir>)
    const shotsIdx = process.argv.indexOf('--shots');
    if (shotsIdx !== -1 && process.argv[shotsIdx + 1]) {
      const shotsDir = process.argv[shotsIdx + 1];
      fs.mkdirSync(shotsDir, { recursive: true });
      const captures = [
        {
          name: 'v1.1-lean-coding-320-dark.png',
          setup: `document.querySelector('[data-testid="theme-btn-dark"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="preset-lean_band_bridge"]').click();`,
        },
        {
          name: 'v1.1-lean-coding-320-light.png',
          setup: `document.querySelector('[data-testid="theme-btn-light"]').click(); document.querySelector('[data-testid="width-btn-320"]').click(); document.querySelector('[data-testid="preset-lean_band_bridge"]').click();`,
        },
      ];
      for (const cap of captures) {
        await evalJs(`document.getElementById('toast-layer').innerHTML = ''; ${cap.setup}`);
        await new Promise((r) => setTimeout(r, 120));
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shotsDir, cap.name), Buffer.from(shot.data, 'base64'));
      }
    }

    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);

    console.log(JSON.stringify({
      ok: true,
      totalLayoutChecks: totalChecks,
      matrix: {
        widths,
        themes,
        presets,
        views: views.map((v) => v.id),
        extraChecks: ['lean_partial_drift/workroute-remote-unobserved (3 widths x 2 themes)'],
      },
      overflowFailures: 0,
      consoleErrors: 0,
      pageErrors: 0,
      verifiedFlows: [
        'Flow A: lean_off zero-UI invariant (0 WorkRoute hygiene DOM, 0 /ponytail* Quick Skills, no level selectors)',
        'Flow B: modules.leanCoding off -> on -> off -> on lossless state restoration',
        'Flow C: lean_observed collapsed/expanded hygiene strip, test state pass/fail/stale, 4 /ponytail* user-only skills, Confirm Dispatch differential Role Persona budgets (600B/250B/0B)',
        'Flow D: lean_partial_drift honest Observation Coverage degradation (Variant A <3 defs / no hook & Variant B relayed-wsl zero-WSL-wakeup), non-silent AGENTS.md drift sync, external Ponytail coexistence & dual-channel coverage',
        'Flow E: lean_band_bridge read-only external Claude Code ledger label, metrics ($12.40 · 1.8M tok · 42m), copy board.html path & non-write caveat',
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
