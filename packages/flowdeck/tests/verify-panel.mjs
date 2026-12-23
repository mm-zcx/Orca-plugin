#!/usr/bin/env node
// packages/flowdeck/tests/verify-panel.mjs
//
// Zero-npm-dependency Headless Chrome CDP verification for the REAL compiled
// Orca FlowDeck lightweight panel bundle (`plugins/flowdeck/panel/{index.html,app.js,app.css}`):
//   - Existing v1.0 114 / 114 layout cells + S1, S2, S3 interactive scenarios
//   - New v1.1 Lean Coding 150 / 150 layout cells:
//       2 themes (dark, light) x 3 widths (280, 320, 380) x
//       (4 Lean presets x 6 views/overlays + remote relayed-wsl unobserved variant)
//     + all 5 v1.1 interactive flows (Flow A–E)
//     with overflowFailures = 0, consoleErrors = 0, pageErrors = 0.
//   - Real `plugins/flowdeck/panel/index.html` cold-boot + 300ms `flowdeck.intent.ack` check.
//   - Optional `--shots <dir>` export for production 320px dark/light expanded Code Hygiene + Band Bridge screenshots.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ORCA_HOST_TOKENS_VERSION, renderHostTokensCss } from './fixtures/host-tokens.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const PANEL_DIR = path.join(REPO_ROOT, 'plugins', 'flowdeck', 'panel')

const CHROME_CANDIDATES = [
  process.env.FLOWDECK_CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean)

function resolveChromeBinary() {
  for (const bin of CHROME_CANDIDATES) {
    if (fs.existsSync(bin)) return bin
  }
  throw new Error(`No Chrome/Chromium binary found (checked: ${CHROME_CANDIDATES.join(', ')})`)
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
}

function renderHarnessHtml() {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Orca FlowDeck Panel Verification Harness (Orca ${ORCA_HOST_TOKENS_VERSION})</title>
  <style>
${renderHostTokensCss()}
    body {
      margin: 0;
      padding: 16px;
      display: flex;
      align-items: flex-start;
      justify-content: flex-start;
      background: var(--orca-background);
      overflow: auto;
    }
    .orca-pane-host {
      width: 320px;
      height: 760px;
      border: 1px solid var(--orca-border);
      border-radius: 10px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      position: relative;
    }
    .orca-pane-host #root {
      width: 100%;
      height: 100%;
      flex: 1 1 auto;
      min-height: 0;
    }
  </style>
  <link rel="stylesheet" href="./app.css" />
</head>
<body>
  <div class="orca-pane-host" data-testid="orca-pane">
    <div id="root"></div>
  </div>
  <script>
    window.__FLOWDECK_HARNESS_OPTIONS__ = {
      preset: 'routing_normal',
      showSimulatedStatusBar: true,
    };
    window.__HARNESS_ACKED_INTENTS__ = [];
    window.__HARNESS_LISTENERS__ = new Map();
    window.orca = {
      locale: 'zh-CN',
      plugin: {
        request: async function (route, input) {
          if (route === 'flowdeck.intent.ack') {
            window.__HARNESS_ACKED_INTENTS__.push(input && input.id);
            return { acked: true, id: input && input.id };
          }
          if (route === 'flowdeck.rules.leanCoding.sync') {
            return { ok: true, status: 'present', blockLevel: 'ultra', effectiveLevel: 'ultra', effectiveEnabled: true, changed: true };
          }
          if (route === 'flowdeck.rules.leanCoding.remove') {
            return { ok: true, status: 'absent', removed: true };
          }
          if (route === 'flowdeck.tickets.create') {
            return {
              ok: true,
              data: {
                key: '201',
                ticket: { key: '201', title: (input && input.title) || '新建需求' },
              },
            };
          }
          if (route === 'flowdeck.demand.dispatch') {
            return {
              ok: true,
              status: 'dispatched',
              failoverDisclosure: {
                switched: true,
                from: { agent: 'claude' },
                to: { agent: 'dsh' },
                reasonSummary: 'claude 冷却，自动切备用 dsh',
              },
            };
          }
          if (route === 'flowdeck.deliver.send') {
            return { ok: true, status: 'sent', mode: 'launch' };
          }
          if (route === 'flowdeck.workspace.preset.get') {
            return { ok: true, cwd: (input && input.cwd) || '/workspace/Orca-plugin', prefKey: 'flowdeck:ws:test', preset: null };
          }
          if (route === 'flowdeck.workspace.preset.set') {
            return { ok: true, cwd: (input && input.cwd) || '/workspace/Orca-plugin', prefKey: 'flowdeck:ws:test', preset: (input && input.patch) || null, deleted: false };
          }
          if (route === 'flowdeck.orchestration.launch') {
            return {
              ok: true,
              status: 'launched',
              chatTitle: 'Coordinator · failover_spillover',
              failoverDisclosure: {
                switched: true,
                from: { agent: 'claude' },
                to: { agent: 'codex' },
                reasonSummary: '主领队冷却，自动切备用 (Q4=A)',
              },
            };
          }
          if (route === 'flowdeck.orchestration.steer') {
            return { ok: true, status: 'sent', runId: (input && input.runId) || 'run_105_w3' };
          }
          if (route === 'flowdeck.orchestration.snapshot') {
            return { at: Date.now(), available: true, runs: [], totalActiveWorkers: 0, totalPendingGates: 0 };
          }
          if (route === 'flowdeck.workroute.snapshot') {
            return {
              at: Date.now(),
              workspaceId: 'ws-harness',
              workspaceName: 'Orca-plugin',
              rootKey: 'Orca-plugin',
              liveStatusAvailable: true,
              tickets: [],
              counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
              idleTerminals: [],
            };
          }
          return { ok: true };
        },
        on: function (event, listener) {
          window.__HARNESS_LISTENERS__.set(event, listener);
          return { dispose: function () { window.__HARNESS_LISTENERS__.delete(event); } };
        },
      },
    };
  </script>
  <script defer src="./app.js"></script>
</body>
</html>`
}

function startServer() {
  for (const name of ['index.html', 'app.js', 'app.css']) {
    const full = path.join(PANEL_DIR, name)
    if (!fs.existsSync(full)) {
      throw new Error(`Missing built panel artifact: ${path.relative(REPO_ROOT, full)} (run npm run build:panel first)`)
    }
  }
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0]
      if (clean === '/harness.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderHarnessHtml())
        return
      }
      const rel = clean === '/' ? '/index.html' : clean
      const full = path.join(PANEL_DIR, rel.replace(/^\/+/, ''))
      if (!full.startsWith(PANEL_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' })
      fs.createReadStream(full).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const baseUrl = `http://127.0.0.1:${addr.port}`
      resolve({ server, baseUrl })
    })
  })
}

async function launchChrome() {
  const chromeBin = resolveChromeBinary()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdeck-s7-chrome-'))
  const proc = spawn(chromeBin, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderr}`)), 15_000)
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited early (${code}): ${stderr}`))
    })
  })

  const port = new URL(wsUrl).port
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
  const pageTarget = targets.find((t) => t.type === 'page')
  if (!pageTarget) throw new Error('No Chrome page target found')

  return { proc, userDataDir, pageWsUrl: pageTarget.webSocketDebuggerUrl }
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map()

    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++
        pending.set(id, { res, rej })
        ws.send(JSON.stringify({ id, method, params }))
      })
      resolve({ ws, send })
    })

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString())
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) rej(new Error(`${msg.error.code}: ${msg.error.message}`))
        else res(msg.result)
      }
    })

    ws.addEventListener('error', (err) => reject(err))
  })
}

async function run() {
  const { server, baseUrl } = await startServer()
  const chrome = await launchChrome()
  const cdp = await connectCdp(chrome.pageWsUrl)
  const consoleErrors = []
  const pageErrors = []

  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 820,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    })

    cdp.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString())
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '))
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.text)
      }
    })

    const evalJs = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (res.exceptionDetails) {
        throw new Error(`Eval error: ${res.exceptionDetails.text}`)
      }
      return res.result.value
    }

    const assert = (cond, msg) => {
      if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`)
    }

    // 0. Cold-boot check on the real plugins/flowdeck/panel/index.html
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html` })
    await new Promise((r) => setTimeout(r, 350))
    const realIndexBoot = await evalJs(`({
      booted: Boolean(window.__FD_BOOTED__),
      hasErrorCard: Boolean(document.querySelector('[data-testid="boot-error-card"]')),
      hasShell: Boolean(document.querySelector('[data-testid="fd-panel-shell"]')),
    })`)
    assert(realIndexBoot.booted === true, 'plugins/flowdeck/panel/index.html must set window.__FD_BOOTED__ = true')
    assert(realIndexBoot.hasErrorCard === false, 'plugins/flowdeck/panel/index.html must not show boot-error-card')
    assert(realIndexBoot.hasShell === true, 'plugins/flowdeck/panel/index.html must mount fd-panel-shell')

    // Navigate to the 114-cell narrow-pane harness loading the exact built app.js + app.css
    await cdp.send('Page.navigate', { url: `${baseUrl}/harness.html` })
    await new Promise((r) => setTimeout(r, 350))
    assert(await evalJs(`Boolean(window.__FD_BOOTED__ && window.__FLOWDECK_PANEL__)`), 'Harness must boot production app.js')

    const checkOverflow = async (label) => {
      await new Promise((r) => setTimeout(r, 25))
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
            worstChild = {
              tag: el.tagName,
              cls: String(el.getAttribute('class') || ''),
              text: (el.textContent || '').trim().slice(0, 32),
              overflow,
            };
            break;
          }
        }
        return {
          paneScroll: pane.scrollWidth,
          paneClient: pane.clientWidth,
          mainScroll: main ? main.scrollWidth : 0,
          mainClient: main ? main.clientWidth : 0,
          worstChild,
          hasForbiddenGlyph: /[▶▾▸■]/.test(pane.textContent || ''),
          hasInternalCode: /\bT[1-4][a-c]?\b/.test(pane.textContent || ''),
          topbarBtnCount: pane.querySelector('[data-testid="fd-topbar"]')
            ? pane.querySelectorAll('[data-testid="fd-topbar"] > button').length
            : null,
          tabCount: pane.querySelector('[data-testid="fd-tabs"]')
            ? pane.querySelectorAll('[data-testid="fd-tabs"] [role="tab"]').length
            : null,
          statusItemCount: pane.querySelector('[data-testid="orca-statusbar"]')
            ? pane.querySelectorAll('[data-testid="orca-statusbar"] > button').length
            : null,
        };
      })()`)
      if (
        metrics.mainScroll > metrics.mainClient + 1
        || metrics.paneScroll > metrics.paneClient + 1
        || metrics.worstChild
        || metrics.hasForbiddenGlyph
        || metrics.hasInternalCode
        || (metrics.topbarBtnCount !== null && metrics.topbarBtnCount !== 4)
        || (metrics.tabCount !== null && metrics.tabCount !== 3)
        || (metrics.statusItemCount !== null && metrics.statusItemCount !== 2)
      ) {
        return { label, metrics }
      }
      return null
    }

    const setTheme = (theme) => evalJs(`(() => {
      document.documentElement.dataset.theme = ${JSON.stringify(theme)};
      document.documentElement.classList.toggle('dark', ${JSON.stringify(theme === 'dark')});
      document.documentElement.classList.toggle('light', ${JSON.stringify(theme === 'light')});
      window.__FLOWDECK_PANEL__.setTheme(${JSON.stringify(theme)});
    })()`)

    const setWidth = (w) => evalJs(`(() => {
      const pane = document.querySelector('[data-testid="orca-pane"]');
      pane.style.width = '${w}px';
      window.__FLOWDECK_PANEL__.flush();
    })()`)

    const loadPreset = (p) => evalJs(`window.__FLOWDECK_PANEL__.loadPreset(${JSON.stringify(p)})`)

    // 1. Full 114-Cell Layout Matrix:
    //    2 themes x 3 widths x (4 presets default + 3 presets x 3 tabs + 4 subviews + 2 popovers) = 114
    const widths = [280, 320, 380]
    const themes = ['dark', 'light']
    const presets = ['pure_off', 'routing_normal', 'failover_spillover', 'role_roster_open']
    const overflowFailures = []
    let totalChecks = 0

    for (const theme of themes) {
      await setTheme(theme)
      for (const w of widths) {
        await setWidth(w)
        for (const p of presets) {
          await loadPreset(p)
          totalChecks += 1
          const err = await checkOverflow(`${theme}/${w}/${p}/default`)
          if (err) overflowFailures.push(err)

          if (p !== 'role_roster_open') {
            for (const tab of ['board', 'map-v2', 'workroute']) {
              await evalJs(`document.querySelector('[data-testid="tab-${tab}"]').click(); window.__FLOWDECK_PANEL__.flush();`)
              totalChecks += 1
              const tabErr = await checkOverflow(`${theme}/${w}/${p}/${tab}`)
              if (tabErr) overflowFailures.push(tabErr)
            }
          }
        }

        // 4 key subviews + 2 floating popovers under failover_spillover at each width x theme
        await loadPreset('failover_spillover')
        for (const [name, fn] of [
          ['new-demand', 'window.__FLOWDECK_PANEL__.actions.openNewDemand()'],
          ['map-orch', 'window.__FLOWDECK_PANEL__.actions.openMapOrchestration()'],
          ['confirm-dispatch', 'window.__FLOWDECK_PANEL__.actions.openConfirmDispatch("108")'],
          ['env-routing', 'window.__FLOWDECK_PANEL__.actions.openEnvSection("routing")'],
        ]) {
          await evalJs(`${fn}; window.__FLOWDECK_PANEL__.flush();`)
          totalChecks += 1
          const subErr = await checkOverflow(`${theme}/${w}/subview/${name}`)
          if (subErr) overflowFailures.push(subErr)
        }

        await evalJs(`document.querySelector('[data-testid="subview-back-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
        for (const pop of ['workspace-preset-trigger', 'quick-skill-trigger-btn']) {
          await evalJs(`document.querySelector('[data-testid="${pop}"]').click(); window.__FLOWDECK_PANEL__.flush();`)
          totalChecks += 1
          const popErr = await checkOverflow(`${theme}/${w}/popover/${pop}`)
          if (popErr) overflowFailures.push(popErr)
          await evalJs(`document.querySelector('[data-testid="${pop}"]').click(); window.__FLOWDECK_PANEL__.flush();`)
        }
      }
    }

    assert(totalChecks === 114, `Expected exactly 114 v1.0 layout checks, got ${totalChecks}`)
    assert(overflowFailures.length === 0, `Horizontal overflow or shell failure detected in v1.0 matrix: ${JSON.stringify(overflowFailures, null, 2)}`)

    // 1b. New v1.1 Lean Coding 150-Cell Layout Matrix:
    //     2 themes x 3 widths x (4 Lean presets x 6 views/overlays + 1 remote relayed-wsl check) = 150
    const leanPresets = ['lean_off', 'lean_observed', 'lean_partial_drift', 'lean_band_bridge']
    const leanViews = [
      { id: 'workroute-collapsed', open: `window.__FLOWDECK_PANEL__.actions.switchTab('workroute'); window.__FLOWDECK_PANEL__.store.setSlice('workroute', { hygieneExpanded: false }); window.__FLOWDECK_PANEL__.flush();` },
      { id: 'workroute-expanded', open: `window.__FLOWDECK_PANEL__.actions.switchTab('workroute'); window.__FLOWDECK_PANEL__.store.setSlice('workroute', { hygieneExpanded: true }); window.__FLOWDECK_PANEL__.flush();` },
      { id: 'quick-skill-float', open: `window.__FLOWDECK_PANEL__.actions.switchTab('workroute'); window.__FLOWDECK_PANEL__.actions.togglePopover('skills'); window.__FLOWDECK_PANEL__.flush();` },
      { id: 'preset-popover', open: `window.__FLOWDECK_PANEL__.actions.closePopover(); window.__FLOWDECK_PANEL__.actions.togglePopover('preset'); window.__FLOWDECK_PANEL__.flush();` },
      { id: 'confirm-dispatch', open: `window.__FLOWDECK_PANEL__.actions.openConfirmDispatch('108'); window.__FLOWDECK_PANEL__.flush();` },
      { id: 'env-settings', open: `window.__FLOWDECK_PANEL__.actions.openEnvSection('settings'); window.__FLOWDECK_PANEL__.flush();` },
    ]
    let v11Checks = 0

    for (const theme of themes) {
      await setTheme(theme)
      for (const w of widths) {
        await setWidth(w)
        for (const lp of leanPresets) {
          await loadPreset(lp)
          for (const v of leanViews) {
            await evalJs(v.open)
            v11Checks += 1
            const err = await checkOverflow(`${theme}/${w}/${lp}/${v.id}`)
            if (err) overflowFailures.push(err)
          }
          if (lp === 'lean_partial_drift') {
            await evalJs(`window.__FLOWDECK_PANEL__.actions.switchTab('workroute'); window.__FLOWDECK_PANEL__.simulateRemoteHost(true);`)
            v11Checks += 1
            const err = await checkOverflow(`${theme}/${w}/${lp}/workroute-remote-unobserved`)
            if (err) overflowFailures.push(err)
          }
        }
      }
    }

    assert(v11Checks === 150, `Expected exactly 150 v1.1 layout checks, got ${v11Checks}`)
    assert(overflowFailures.length === 0, `Horizontal overflow or shell failure detected in v1.1 matrix: ${JSON.stringify(overflowFailures, null, 2)}`)

    // 2. Verify real SVG createElementNS & keyed input focus preservation & 300ms flowdeck.intent.ack
    await setWidth(280)
    await setTheme('dark')
    await loadPreset('routing_normal')

    const svgCheck = await evalJs(`(() => {
      const svgs = Array.from(document.querySelectorAll('svg'));
      const badNs = svgs.filter((el) => el.namespaceURI !== 'http://www.w3.org/2000/svg');
      return { count: svgs.length, badNs: badNs.length };
    })()`)
    assert(svgCheck.count > 0 && svgCheck.badNs === 0, `All inline Lucide SVGs must use SVG namespace: ${JSON.stringify(svgCheck)}`)

    // Verify 300ms flowdeck.intent.ack handshake on live flowdeck.navigate event
    const ackResult = await evalJs(`(async () => {
      const fn = window.__HARNESS_LISTENERS__.get('flowdeck.navigate');
      fn({ id: 'cdp-intent-1', view: 'routing#cooldowns', expiresAt: Date.now() + 15000 });
      await new Promise((r) => setTimeout(r, 30));
      window.__FLOWDECK_PANEL__.flush();
      return {
        acked: window.__HARNESS_ACKED_INTENTS__.includes('cdp-intent-1'),
        subview: document.querySelector('[data-testid="fd-panel-shell"]').dataset.subview,
      };
    })()`)
    assert(ackResult.acked === true && ackResult.subview === 'env-settings', `Expected flowdeck.intent.ack & navigation: ${JSON.stringify(ackResult)}`)

    // Verify keyed input focus preservation during live typing on Board search
    await loadPreset('routing_normal')
    const focusPreserved = await evalJs(`(() => {
      const inp = document.querySelector('[data-testid="board-search-input"]');
      inp.focus();
      inp.value = 'MCP';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      window.__FLOWDECK_PANEL__.flush();
      return document.activeElement === inp && inp.value === 'MCP';
    })()`)
    assert(focusPreserved === true, 'Keyed reconciler must preserve input DOM node & focus across live filtering')

    // 3. Scenario 1: Primary 3-Tab Shell & Dual-State Module Switch
    await loadPreset('pure_off')
    const tabs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="fd-tabs"] [role="tab"]')).map(el => el.dataset.view)`)
    assert(JSON.stringify(tabs) === JSON.stringify(['board', 'map-v2', 'workroute']), `Expected 3 primary tabs, got ${JSON.stringify(tabs)}`)
    assert(await evalJs(`document.querySelector('[data-testid="ticket-smart-meta-108"]') === null`), 'Pure OFF mode must hide smart routing chips on Board')
    await evalJs(`document.querySelector('[data-testid="tab-workroute"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="wr-routing-health-strip"]') === null`), 'Pure OFF mode must hide WorkRoute health strip')
    await evalJs(`document.querySelector('[data-testid="env-settings-trigger-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    const offSegs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="env-settings-segbar"] button')).map(el => el.dataset.section)`)
    assert(JSON.stringify(offSegs) === JSON.stringify(['env', 'skills', 'settings']), `Expected 3 Env&Settings segments when OFF, got ${JSON.stringify(offSegs)}`)

    await evalJs(`document.querySelector('[data-testid="env-seg-settings"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`document.querySelector('[data-testid="settings-smart-routing-switch"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    const onSegs = await evalJs(`Array.from(document.querySelectorAll('[data-testid="env-settings-segbar"] button')).map(el => el.dataset.section)`)
    assert(JSON.stringify(onSegs) === JSON.stringify(['env', 'routing', 'skills', 'settings']), `Expected 4 Env&Settings segments when ON, got ${JSON.stringify(onSegs)}`)

    // 4. Scenario 2: Demand Auto-Dispatch, Collision Worktree Escalation, Confirm Override & Map Pre-computation
    await loadPreset('failover_spillover')
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openNewDemand(); window.__FLOWDECK_PANEL__.flush();`)
    const demandText = await evalJs(`document.querySelector('[data-testid="demand-auto-preview"]').textContent`)
    assert(demandText.includes('0 LLM Token') && demandText.includes('Q2=A') && demandText.includes('Ticket Worktree'), 'Expected 0-token preview + Q2=A collision Worktree escalation')
    await evalJs(`(async () => { document.querySelector('[data-testid="submit-demand-btn"]').click(); await new Promise((r) => setTimeout(r, 40)); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-failover"]') !== null`), 'Expected honest failover banner')

    await evalJs(`window.__FLOWDECK_PANEL__.actions.openConfirmDispatch('108'); window.__FLOWDECK_PANEL__.flush();`)
    const paneText = await evalJs(`document.querySelector('[data-testid="orca-pane"]').textContent`)
    assert(!/\bT[1-4][a-c]?\b/.test(paneText), 'Must not expose internal transport codes')
    await evalJs(`document.querySelector('[data-testid="confirm-hop-2"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`(async () => { document.querySelector('[data-testid="confirm-dispatch-submit-btn"]').click(); await new Promise((r) => setTimeout(r, 40)); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-manual"]') !== null`), 'Expected manual override confirmation banner')

    await evalJs(`window.__FLOWDECK_PANEL__.actions.openMapOrchestration(); window.__FLOWDECK_PANEL__.flush();`)
    const mapPreviewText = await evalJs(`document.querySelector('[data-testid="fd-main"]').textContent`)
    assert(
      mapPreviewText.includes('0 路由 MCP')
      && mapPreviewText.includes('34.9k')
      && mapPreviewText.includes('Q4=A')
      && mapPreviewText.includes('自动升格 Ticket Worktree')
      && mapPreviewText.includes('只读清单'),
      'Expected full Map deterministic pre-computation details',
    )
    await evalJs(`(async () => { document.querySelector('[data-testid="launch-coordinator-btn"]').click(); await new Promise((r) => setTimeout(r, 40)); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="fd-panel-shell"]').dataset.activeTab === 'workroute'`), 'Launching Coordinator must navigate to WorkRoute')
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-failover"]').textContent.includes('Q4=A')`), 'Coordinator hop switch must disclose Q4=A failover')

    await evalJs(`window.__FLOWDECK_PANEL__.simulateAllCooled();`)
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-all_cooled"]').textContent.includes('严禁自动盲派')`), 'All-cooled must hard-block')
    await evalJs(`window.__FLOWDECK_PANEL__.simulateUncertain();`)
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-uncertain"]').textContent.includes('禁止自动切备用')`), 'Uncertain must hard-stop')

    // 5. Scenario 3: P0a > P0b Tie-Break, Dual-Granularity Cooldowns, 2-Step Anti-Misclick Break & Role Roster
    await loadPreset('failover_spillover')
    assert(await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').className.includes('is-p0a')`), 'Pending Gate must outrank Cooldown (P0a > P0b)')
    const p0aTooltip = await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').title`)
    assert(p0aTooltip.includes('Decision Gate') && p0aTooltip.includes('活跃冷却'), 'P0a tooltip must disclose both Gate and Cooldown counts')

    await evalJs(`(async () => { document.querySelector('[data-testid="resolve-gate-gate_112-0"]').click(); await new Promise((r) => setTimeout(r, 30)); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="gate-card-gate_112"]').textContent.includes('待 Coordinator Chat 确认')`), 'Steer sent must show awaiting Coordinator Chat confirmation without fake resolution')
    await evalJs(`window.__FLOWDECK_PANEL__.store.applyOrchestrationSnapshot({ at: Date.now() + 1000, available: true, runs: [{ runId: 'run_105_w3', objective: 'Map #105', tasks: [], workers: [], gates: [{ id: 'gate_112', taskId: '112', runId: 'run_105_w3', status: 'resolved', question: 'Resolved' }], counts: { totalTasks: 3, completedTasks: 1, failedTasks: 0, activeWorkers: 2, pendingGates: 0 } }], totalActiveWorkers: 2, totalPendingGates: 0 }); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').className.includes('is-p0b')`), 'Confirming snapshot must transition status bar to P0b Cooldown')
    await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="fd-panel-shell"]').dataset.subview === 'env-settings'`), 'Clicking P0b Cooldown must open Env & Settings -> Routing')

    const cdText = await evalJs(`document.querySelector('[data-testid="env-cooldown-card"]').textContent`)
    assert(cdText.includes('整 Agent 冷却') && cdText.includes('单模型冷却'), 'Must display both Agent and Model granularity cooldowns')
    await evalJs(`document.querySelector('[data-testid="env-recover-agent:claude"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="env-cd-agent:claude"]') === null`), '1-click recover must clear agent:claude cooldown')
    await evalJs(`document.querySelector('[data-testid="env-open-break-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="env-manual-break-form"]') !== null`), 'Step 1 of manual break must open inline confirmation form')
    await evalJs(`document.querySelector('[data-testid="env-confirm-break-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="env-cd-agent:claude"]') !== null`), 'Step 2 confirm must create agent:claude cooldown')

    await loadPreset('role_roster_open')
    const rosterText = await evalJs(`document.querySelector('[data-testid="role-roster-card"]').textContent`)
    assert(rosterText.includes('角色名录 (3)') && rosterText.includes('UI 设计师') && rosterText.includes('设计部') && rosterText.includes('飞书集成开发工程师') && rosterText.includes('其他') && rosterText.includes('≤3 KiB'), 'Role Roster preset must show 3 default roles, member skills with department/其他, and byte budget')

    // 6. v1.1 Lean Coding Interactive Flows (Flow A – Flow E)
    await setWidth(320)
    await setTheme('dark')

    // Flow A: lean_off zero-UI invariant
    await loadPreset('lean_off')
    assert(await evalJs(`document.querySelectorAll('[data-lean-coding-dom="true"]').length === 0`), 'lean_off must mount 0 Lean Coding DOM in WorkRoute')
    assert(await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]') === null`), 'lean_off must omit hygiene strip')
    await evalJs(`document.querySelector('[data-testid="quick-skill-trigger-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelectorAll('[data-ponytail-skill="true"]').length === 0`), 'lean_off Quick Skill Float must render 0 /ponytail* entries')
    await evalJs(`document.querySelector('[data-testid="workspace-preset-trigger"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="ws-preset-lean-level-select"]') === null`), 'lean_off Preset Popover must hide leanCodingLevel selector')
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openConfirmDispatch('108'); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-coding-card"]') === null`), 'lean_off Confirm Dispatch must hide lean coding card')

    // Flow B: Lossless toggle off -> on -> off -> on
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openEnvSection('settings'); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`document.querySelector('[data-testid="settings-lean-coding-switch"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-level-select"]').value === 'full'`), 'Expected default level full')
    await evalJs(`(() => { const s = document.querySelector('[data-testid="settings-lean-level-select"]'); s.value = 'ultra'; s.dispatchEvent(new Event('change', { bubbles: true })); window.__FLOWDECK_PANEL__.flush(); })()`)
    await evalJs(`document.querySelector('[data-testid="settings-band-bridge-switch"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`document.querySelector('[data-testid="settings-lean-coding-switch"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`window.__FLOWDECK_PANEL__.actions.switchTab('workroute'); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]') === null`), 'Toggling OFF must remove WorkRoute hygiene strip')
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openEnvSection('settings'); window.__FLOWDECK_PANEL__.flush(); document.querySelector('[data-testid="settings-lean-coding-switch"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="settings-lean-level-select"]').value === 'ultra'`), 'Toggling back ON must preserve saved level ultra')
    assert(await evalJs(`document.querySelector('[data-testid="settings-band-bridge-switch"]').getAttribute('aria-checked') === 'true'`), 'Toggling back ON must preserve bandBridge=true')

    // Flow C: lean_observed collapsed/expanded, test states, 4 /ponytail* skills, Confirm Dispatch differential Role Persona budgets
    await loadPreset('lean_observed')
    const obsCollapsed = await evalJs(`document.querySelector('[data-testid="hygiene-collapsed-summary"]').textContent`)
    assert(obsCollapsed.includes('精简: full') && obsCollapsed.includes('复用 74%') && obsCollapsed.includes('测试 pass (18)') && obsCollapsed.includes('悬空 2') && obsCollapsed.includes('debt 3'), `Unexpected collapsed strip: ${obsCollapsed}`)
    await evalJs(`document.querySelector('[data-testid="toggle-hygiene-strip-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    const obsExpanded = await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent`)
    assert(obsExpanded.includes('14 reused / 5 created') && obsExpanded.includes('src/routing/classifier.ts:142') && obsExpanded.includes('3 total · 1 no-trigger') && obsExpanded.includes('observed · 已实测'), 'Missing expanded hygiene fields')
    await evalJs(`window.__FLOWDECK_PANEL__.setHygieneTestState('stale');`)
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-chip-tests"]').textContent.includes('stale')`), 'Expected stale test chip')
    await evalJs(`document.querySelector('[data-testid="quick-skill-trigger-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelectorAll('[data-ponytail-skill="true"]').length === 4`), 'lean_observed Quick Skill Float must render 4 /ponytail* skills')
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openConfirmDispatch('108'); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`(() => { const s = document.querySelector('[data-testid="confirm-role-select"]'); s.value = 'builtin/implementer'; s.dispatchEvent(new Event('change', { bubbles: true })); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('implementer <=600B (TDD 优先)')`), 'Expected implementer <=600B (TDD 优先)')
    await evalJs(`(() => { const s = document.querySelector('[data-testid="confirm-role-select"]'); s.value = 'builtin/researcher'; s.dispatchEvent(new Event('change', { bubbles: true })); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('researcher 0B')`), 'Expected researcher 0B')
    await evalJs(`(() => { const s = document.querySelector('[data-testid="confirm-role-select"]'); s.value = 'builtin/architect'; s.dispatchEvent(new Event('change', { bubbles: true })); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="confirm-lean-budget-label"]').textContent.includes('architect 0B')`), 'Expected architect 0B at full')

    // Flow D: lean_partial_drift honest degradation (partial + remote relayed-wsl) + non-silent AGENTS.md drift sync + external coexistence
    await loadPreset('lean_partial_drift')
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-chip-callers"]') === null`), 'openCount=0 must omit callers warning pill')
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-reuse-value"]').textContent.trim() === '—'`), 'Partial <3 symbols must render —')
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-tests-value"]').textContent.trim() === '测试 —'`), 'No test hook must render 测试 —')
    assert(await evalJs(`!document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent.includes('0%')`), 'Partial must never render 0%')
    await evalJs(`window.__FLOWDECK_PANEL__.simulateRemoteHost(true);`)
    const remoteText = await evalJs(`document.querySelector('[data-testid="wr-code-hygiene-strip"]').textContent`)
    assert(remoteText.includes('relayed-wsl:Ubuntu') && remoteText.includes('零 WSL 唤醒'), 'Remote host must show relayed-wsl zero-WSL-wakeup banner')
    assert(await evalJs(`document.querySelector('[data-testid="hygiene-callers-count"]').textContent.trim() === '—'`), 'Remote callers must render —')
    assert(!remoteText.includes('$0.00'), 'Remote must never render $0.00')
    await evalJs(`window.__FLOWDECK_PANEL__.actions.openEnvSection('settings'); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="agents-md-drift-callout"]') !== null`), 'Expected non-silent AGENTS.md drift callout')
    assert(await evalJs(`document.querySelector('[data-testid="external-ponytail-callout"]') !== null`), 'Expected external Ponytail coexistence warning')
    await evalJs(`(async () => { document.querySelector('[data-testid="sync-agents-lean-btn"]').click(); await new Promise(r => setTimeout(r, 30)); window.__FLOWDECK_PANEL__.flush(); })()`)
    assert(await evalJs(`document.querySelector('[data-testid="agents-md-synced-callout"]') !== null`), 'Clicking sync must mark AGENTS.md synced')

    // Flow E: lean_band_bridge explicit Claude-only read-only label & non-write caveat
    await loadPreset('lean_band_bridge')
    const bandText = await evalJs(`document.querySelector('[data-testid="band-bridge-summary"]').textContent`)
    assert(bandText.includes('外部 Ponytail 账本（仅 Claude Code）') && bandText.includes('External Ponytail Ledger (Claude Code only)'), 'Expected explicit Claude-only Band Bridge label')
    assert(bandText.includes('$12.40 · 1.8M tok · 42m') && bandText.includes('复制 board.html 路径') && bandText.includes('绝不写入 CSV'), 'Expected Band metrics, copy button, and non-write caveat')

    // 7. U1 Responsive Card Grid (.fd-card-grid) verification:
    //    - 280 / 320 / 380px: strictly 1 column & 0px horizontal overflow
    //    - >= 720px: multi-column card wall & same-row bottom action bar alignment
    const cardGridResults = {}
    await evalJs(`(() => {
      const main = document.querySelector('[data-testid="fd-main"]');
      const probe = document.createElement('div');
      probe.className = 'fd-card-grid';
      probe.setAttribute('data-testid', 'u1-card-grid-probe');
      probe.innerHTML = [
        '<div class="fd-card"><div class="fd-card-head"><span class="fd-key">#145</span><span class="fd-pill is-info">进行中</span></div><div class="fd-card-title fd-ws-normal">短标题</div><div class="fd-card-actions"><button class="fd-btn">详情</button></div></div>',
        '<div class="fd-card"><div class="fd-card-head"><span class="fd-key">#146</span><span class="fd-pill is-warning">待处理</span></div><div class="fd-card-title fd-ws-normal">这是一条故意写得很长的多行工单标题用来检验同行卡片底栏是否严格对齐</div><div class="fd-card-actions"><button class="fd-btn">详情</button></div></div>',
        '<div class="fd-card"><div class="fd-card-head"><span class="fd-key">#147</span><span class="fd-pill is-success">已完成</span></div><div class="fd-card-title fd-ws-normal">中等长度标题测试第三列排布</div><div class="fd-card-actions"><button class="fd-btn">详情</button></div></div>',
      ].join('');
      main.prepend(probe);
    })()`)

    for (const w of [280, 320, 380, 720]) {
      await evalJs(`document.querySelector('[data-testid="orca-pane"]').style.width = '${w}px';`)
      await new Promise((r) => setTimeout(r, 25))
      const res = await evalJs(`(() => {
        const pane = document.querySelector('[data-testid="orca-pane"]');
        const grid = document.querySelector('[data-testid="u1-card-grid-probe"]');
        const cards = Array.from(grid.querySelectorAll(':scope > .fd-card'));
        const rects = cards.map((c) => {
          const cr = c.getBoundingClientRect();
          const ar = c.querySelector('.fd-card-actions').getBoundingClientRect();
          return { left: Math.round(cr.left), top: Math.round(cr.top), right: Math.round(cr.right), actionBottom: Math.round(ar.bottom) };
        });
        const uniqueLefts = new Set(rects.map((r) => r.left)).size;
        const row0 = rects.filter((r) => Math.abs(r.top - rects[0].top) <= 2);
        const maxFooterDelta = row0.length > 1
          ? Math.max(...row0.map((r) => r.actionBottom)) - Math.min(...row0.map((r) => r.actionBottom))
          : 0;
        const paneRect = pane.getBoundingClientRect();
        const overflow = Math.max(0, Math.round(grid.scrollWidth - grid.clientWidth), ...rects.map((r) => Math.round(r.right - paneRect.right)));
        return { width: ${w}, cardCount: cards.length, columns: uniqueLefts, row0Count: row0.length, maxFooterDelta, overflow };
      })()`)
      cardGridResults[w] = res
      assert(res.cardCount === 3, `Expected 3 probe cards at ${w}px: ${JSON.stringify(res)}`)
      assert(res.overflow <= 1, `Card grid horizontal overflow at ${w}px: ${JSON.stringify(res)}`)
      if (w <= 380) {
        assert(res.columns === 1, `Card grid must be single-column at ${w}px: ${JSON.stringify(res)}`)
      } else {
        assert(res.columns >= 2, `Card grid must be multi-column at ${w}px: ${JSON.stringify(res)}`)
        assert(res.maxFooterDelta <= 1, `Card grid row action footers must align at ${w}px: ${JSON.stringify(res)}`)
      }
    }
    await evalJs(`document.querySelector('[data-testid="u1-card-grid-probe"]')?.remove();`)
    await setWidth(320)

    // Optional screenshot export (--shots <dir>) for 320px dark & 320px light expanded WorkRoute Code Hygiene + Band Bridge
    const shotsIdx = process.argv.indexOf('--shots')
    const capturedScreenshots = []
    if (shotsIdx !== -1 && process.argv[shotsIdx + 1]) {
      const shotsDir = process.argv[shotsIdx + 1]
      fs.mkdirSync(shotsDir, { recursive: true })
      for (const theme of ['dark', 'light']) {
        await setTheme(theme)
        await setWidth(320)
        await loadPreset('lean_band_bridge')
        await evalJs(`window.__FLOWDECK_PANEL__.store.setSlice('ui', { toasts: [] }); window.__FLOWDECK_PANEL__.flush();`)
        await new Promise((r) => setTimeout(r, 120))
        const clip = await evalJs(`(() => {
          const r = document.querySelector('[data-testid="orca-pane"]').getBoundingClientRect();
          return { x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8), width: r.width + 16, height: r.height + 16, scale: 2 };
        })()`)
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip })
        const outPath = path.join(shotsDir, `flowdeck-v1.1-panel-320-${theme}.png`)
        fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
        capturedScreenshots.push(outPath)
      }
    }

    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`)
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`)

    console.log(JSON.stringify({
      ok: true,
      totalLayoutChecks: totalChecks + v11Checks,
      v10LayoutChecks: totalChecks,
      v11LayoutChecks: v11Checks,
      matrix: {
        widths,
        themes,
        v10Presets: presets,
        v11Presets: leanPresets,
        subviews: ['new-demand', 'map-orch', 'confirm-dispatch', 'env-routing', 'env-settings'],
        popovers: ['workspace-preset-trigger', 'quick-skill-trigger-btn'],
      },
      overflowFailures: 0,
      consoleErrors: 0,
      pageErrors: 0,
      runtimeChecks: {
        hostTokensVersion: ORCA_HOST_TOKENS_VERSION,
        realIndexBooted: true,
        svgNamespaceVerified: svgCheck.count,
        intentAckWithin300ms: true,
        keyedFocusPreserved: true,
        cardGridResults,
      },
      screenshots: capturedScreenshots,
    }, null, 2))
  } finally {
    cdp.ws.close()
    chrome.proc.kill('SIGKILL')
    await new Promise((r) => setTimeout(r, 150))
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {}
    server.close()
  }
}

run().catch((err) => {
  console.error(err.stack || err.message || err)
  process.exit(1)
})
