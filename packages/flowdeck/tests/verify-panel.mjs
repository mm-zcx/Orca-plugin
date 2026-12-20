#!/usr/bin/env node
// packages/flowdeck/tests/verify-panel.mjs
//
// Zero-npm-dependency Headless Chrome CDP verification for the REAL compiled
// Orca FlowDeck lightweight panel bundle (`plugins/flowdeck/panel/{index.html,app.js,app.css}`):
//   - 114 / 114 layout cells:
//       2 themes (dark, light) x 3 widths (280, 320, 380) x
//       (4 presets default + 3 non-subview presets x 3 tabs + 4 key subviews + 2 floating popovers)
//     with overflowFailures = 0, consoleErrors = 0, pageErrors = 0.
//   - Real `plugins/flowdeck/panel/index.html` cold-boot + 300ms `flowdeck.intent.ack` check.
//   - All 3 end-to-end interactive scenarios (S1, S2, S3) + SVG namespace & focus preservation checks.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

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
  <title>Orca FlowDeck Panel 114-Cell Verification Harness</title>
  <style>
    :root, :root[data-theme="light"] {
      color-scheme: light;
      --orca-background: #ffffff;
      --orca-foreground: #1f2328;
      --orca-card: #f6f8fa;
      --orca-card-foreground: #1f2328;
      --orca-popover: #ffffff;
      --orca-popover-foreground: #1f2328;
      --orca-primary: #0969da;
      --orca-primary-foreground: #ffffff;
      --orca-secondary: #eef1f4;
      --orca-secondary-foreground: #1f2328;
      --orca-muted: #f3f4f6;
      --orca-muted-foreground: #59636e;
      --orca-accent: #e7ebef;
      --orca-accent-foreground: #1f2328;
      --orca-destructive: #cf222e;
      --orca-destructive-foreground: #ffffff;
      --orca-border: #d0d7de;
      --orca-input: #d0d7de;
      --orca-ring: #0969da;
      --orca-radius: 8px;
      --orca-font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --orca-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --orca-background: #0d1117;
      --orca-foreground: #e6edf3;
      --orca-card: #161b22;
      --orca-card-foreground: #e6edf3;
      --orca-popover: #1c2128;
      --orca-popover-foreground: #e6edf3;
      --orca-primary: #2f81f7;
      --orca-primary-foreground: #ffffff;
      --orca-secondary: #21262d;
      --orca-secondary-foreground: #e6edf3;
      --orca-muted: #161b22;
      --orca-muted-foreground: #8b949e;
      --orca-accent: #262c36;
      --orca-accent-foreground: #e6edf3;
      --orca-destructive: #f85149;
      --orca-destructive-foreground: #ffffff;
      --orca-border: #30363d;
      --orca-input: #30363d;
      --orca-ring: #2f81f7;
      --orca-radius: 8px;
      --orca-font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --orca-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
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
      width: 600,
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
        };
      })()`)
      if (metrics.mainScroll > metrics.mainClient + 1 || metrics.worstChild) {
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

    assert(totalChecks === 114, `Expected exactly 114 layout checks, got ${totalChecks}`)
    assert(overflowFailures.length === 0, `Horizontal overflow detected: ${JSON.stringify(overflowFailures, null, 2)}`)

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
    await evalJs(`document.querySelector('[data-testid="submit-demand-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="dispatch-banner-failover"]') !== null`), 'Expected honest failover banner')

    await evalJs(`window.__FLOWDECK_PANEL__.actions.openConfirmDispatch('108'); window.__FLOWDECK_PANEL__.flush();`)
    const paneText = await evalJs(`document.querySelector('[data-testid="orca-pane"]').textContent`)
    assert(!/\bT[1-4][a-c]?\b/.test(paneText), 'Must not expose internal transport codes')
    await evalJs(`document.querySelector('[data-testid="confirm-hop-2"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    await evalJs(`document.querySelector('[data-testid="confirm-dispatch-submit-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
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
    await evalJs(`document.querySelector('[data-testid="launch-coordinator-btn"]').click(); window.__FLOWDECK_PANEL__.flush();`)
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

    await evalJs(`document.querySelector('[data-testid="resolve-gate-gate_112-0"]').click(); window.__FLOWDECK_PANEL__.flush();`)
    assert(await evalJs(`document.querySelector('[data-testid="sb-flowdeck-work"]').className.includes('is-p0b')`), 'Resolving Gate must transition status bar to P0b Cooldown')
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
    assert(rosterText.includes('窄侧栏 UI 体验专家') && rosterText.includes('Orca 兼容红线守护者') && rosterText.includes('≤3 KiB'), 'Role Roster preset must show layered roles and byte budget')

    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`)
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`)

    console.log(JSON.stringify({
      ok: true,
      totalLayoutChecks: totalChecks,
      matrix: {
        widths,
        themes,
        presets,
        subviews: ['new-demand', 'map-orch', 'confirm-dispatch', 'env-routing'],
        popovers: ['workspace-preset-trigger', 'quick-skill-trigger-btn'],
      },
      overflowFailures: 0,
      consoleErrors: 0,
      pageErrors: 0,
      runtimeChecks: {
        realIndexBooted: true,
        svgNamespaceVerified: svgCheck.count,
        intentAckWithin300ms: true,
        keyedFocusPreserved: true,
      },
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
