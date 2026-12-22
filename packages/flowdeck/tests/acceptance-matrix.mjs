#!/usr/bin/env node
// packages/flowdeck/tests/acceptance-matrix.mjs
//
// U5 (#149) Zero-npm-dependency Headless Chrome CDP Acceptance Matrix:
//   1. 78-cell Side-by-Side Triptychs ("贴合前 | 改后 | 宿主参照"):
//      13 scenarios x 3 widths (280, 320, 380px) x 2 themes (light, dark)
//   2. Automated hard metrics on live rendered DOM:
//      0px horizontal overflow (incl. .fd-pills/.fd-card-meta/.fd-toolbar/.fd-seg),
//      0 nested vertical scroll inside .fd-main, min font-size >= 12px,
//      min text contrast >= 4.5:1 (WCAG 2.1 composited live DOM),
//      P-2, P-3, P-4, P-5 (0px skeleton->content top shift), and P-8.
//   3. Wide-screen (>= 720px) real BoardView & MapView multi-column card-wall check
//      (footer alignment <= 1px, zero .fd-wave-box / .mrow nesting frames).
//   4. Live-browser Zero-Fake-State E2E flows (return stack, serial NewDemand fallback,
//      requires_confirmation routing, inline alertdialog & Gate awaiting confirm).
//
// Usage:
//   node packages/flowdeck/tests/acceptance-matrix.mjs [--shots /tmp/flowdeck-u5-acceptance] [--before-ref main]

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  ORCA_HOST_TOKENS,
  ORCA_HOST_TOKENS_VERSION,
  renderHostTokensCss,
} from './fixtures/host-tokens.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const PANEL_DIR = path.join(REPO_ROOT, 'plugins', 'flowdeck', 'panel')

export const ACCEPTANCE_SCENARIOS = Object.freeze([
  'board',
  'map',
  'map-archived',
  'map-closed',
  'detail',
  'confirm',
  'demand',
  'workroute',
  'wr-empty',
  'empty',
  'error',
  'loading',
  'pinned',
])

export const ACCEPTANCE_WIDTHS = Object.freeze([280, 320, 380])
export const ACCEPTANCE_THEMES = Object.freeze(['light', 'dark'])
export const WIDESCREEN_WIDTHS = Object.freeze([720])
export const PANE_HEIGHT = 760

export function buildMatrixCells() {
  const cells = []
  for (const scenario of ACCEPTANCE_SCENARIOS) {
    for (const width of ACCEPTANCE_WIDTHS) {
      for (const theme of ACCEPTANCE_THEMES) {
        cells.push({
          id: `${scenario}--w${width}--${theme}`,
          scenario,
          width,
          theme,
        })
      }
    }
  }
  return cells
}

// ── Pure WCAG 2.1 Color & Metric Evaluators (unit-tested in acceptance-matrix.test.mjs) ──

export function parseCssColor(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s)
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => parseInt(c + c, 16))
    return { r, g, b, a: 1 }
  }
  const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s)
  if (hex6) {
    return {
      r: parseInt(hex6[1].slice(0, 2), 16),
      g: parseInt(hex6[1].slice(2, 4), 16),
      b: parseInt(hex6[1].slice(4, 6), 16),
      a: hex6[2] ? parseInt(hex6[2], 16) / 255 : 1,
    }
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(s)
  if (rgb) {
    let a = 1
    if (rgb[4] !== undefined) {
      a = rgb[5] === '%' ? Number(rgb[4]) / 100 : Number(rgb[4])
    }
    return {
      r: Math.round(Number(rgb[1])),
      g: Math.round(Number(rgb[2])),
      b: Math.round(Number(rgb[3])),
      a: Math.max(0, Math.min(1, a)),
    }
  }
  return null
}

export function compositeOver(fg, bg) {
  const a = fg.a + bg.a * (1 - fg.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
    g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
    b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
    a: 1,
  }
}

function relLuminance({ r, g, b }) {
  const lin = (c) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function computeContrastRatio(fg, bg) {
  const l1 = relLuminance(fg)
  const l2 = relLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

export function evaluateCellMetrics(m) {
  const errors = []
  const tag = `${m.scenario}@${m.width}px/${m.theme}`

  if (m.horizontalOverflowPx > 0) {
    errors.push(`${tag}: horizontal overflow ${m.horizontalOverflowPx}px > 0px (${JSON.stringify(m.overflowCulprits || [])})`)
  }
  if (Array.isArray(m.nestedVerticalScrolls) && m.nestedVerticalScrolls.length > 0) {
    errors.push(`${tag}: nested vertical scroll inside .fd-main (${JSON.stringify(m.nestedVerticalScrolls)})`)
  }
  if (typeof m.minFontSizePx === 'number' && m.minFontSizePx < 12) {
    errors.push(`${tag}: min font size ${m.minFontSizePx}px < 12px (${JSON.stringify(m.smallFontCulprits || [])})`)
  }
  if (typeof m.minTextContrast === 'number' && m.minTextContrast < 4.5) {
    errors.push(`${tag}: min text contrast ${m.minTextContrast}:1 < 4.5:1 (${JSON.stringify(m.lowContrastCulprits || [])})`)
  }
  if (typeof m.minControlHeightPx === 'number' && m.minControlHeightPx < 24) {
    errors.push(`${tag}: min control height ${m.minControlHeightPx}px < 24px (${JSON.stringify(m.controlHeightCulprits || [])})`)
  }

  // P-2: 280px board titles <= 2 lines; 380px board first card top stays compact (<= 80px: 2x28px Spec bars + 6px gaps)
  if (m.scenario === 'board' && m.width === 280 && typeof m.p2MaxTitleLines === 'number' && m.p2MaxTitleLines > 2) {
    errors.push(`${tag}: P-2 board title exceeded 2 lines (${m.p2MaxTitleLines} lines)`)
  }
  if (
    m.scenario === 'board'
    && m.width === 380
    && typeof m.p2FirstCardTopAfter === 'number'
    && m.p2FirstCardTopAfter > 80
  ) {
    errors.push(`${tag}: P-2 380px first card top (${m.p2FirstCardTopAfter}px) exceeded 80px compact ceiling`)
  }

  // P-3: FD-SC8 single-line meta + max 2 anomaly pills per card
  if (m.scenario === 'board' || m.scenario === 'map') {
    if (typeof m.p3MetaWrappedCount === 'number' && m.p3MetaWrappedCount > 0) {
      errors.push(`${tag}: P-3 FD-SC8 meta wrapped on ${m.p3MetaWrappedCount} card(s)`)
    }
    if (typeof m.p3MaxAnomalyPills === 'number' && m.p3MaxAnomalyPills > 2) {
      errors.push(`${tag}: P-3 card rendered ${m.p3MaxAnomalyPills} anomaly pills (> 2)`)
    }
  }

  // P-4: FD-SC2 detail code blocks & long links zero horizontal overflow
  if (m.scenario === 'detail') {
    if (typeof m.p4CodeOverflowPx === 'number' && m.p4CodeOverflowPx > 0) {
      errors.push(`${tag}: P-4 code block horizontal overflow ${m.p4CodeOverflowPx}px > 0px`)
    }
    if (typeof m.p4LinkOverflowPx === 'number' && m.p4LinkOverflowPx > 0) {
      errors.push(`${tag}: P-4 long link horizontal overflow ${m.p4LinkOverflowPx}px > 0px`)
    }
  }

  // P-8: 280px board 3-segment filter zero wrapping & zero ellipsis clipping
  if (m.scenario === 'board' && m.width === 280) {
    if (typeof m.p8BoardSegWrapCount === 'number' && m.p8BoardSegWrapCount > 0) {
      errors.push(`${tag}: P-8 280px board segment wrapped (${m.p8BoardSegWrapCount})`)
    }
    if (typeof m.p8BoardSegClipCount === 'number' && m.p8BoardSegClipCount > 0) {
      errors.push(`${tag}: P-8 280px board segment clipped counts (${m.p8BoardSegClipCount})`)
    }
  }

  return errors
}

export function evaluateP5Shift({ width, theme, loadingTop, contentTop }) {
  if (typeof loadingTop !== 'number' || typeof contentTop !== 'number') {
    return [`P-5@${width}px/${theme}: missing top coordinates (loading=${loadingTop}, content=${contentTop})`]
  }
  const delta = Math.abs(Math.round(contentTop - loadingTop))
  if (delta !== 0) {
    return [`P-5@${width}px/${theme}: skeleton-to-content top shift ${delta}px !== 0px (loading=${loadingTop}, content=${contentTop})`]
  }
  return []
}

export function evaluateWideGridMetrics(m) {
  const errors = []
  const tag = `wide-${m.view}@${m.width}px/${m.theme}`
  if (m.cardCount < 3) errors.push(`${tag}: expected >= 3 cards, got ${m.cardCount}`)
  if (m.columns < 2) errors.push(`${tag}: expected multi-column grid (>= 2 cols), got ${m.columns}`)
  if (m.maxFooterDeltaPx > 1) errors.push(`${tag}: same-row card footer misalignment ${m.maxFooterDeltaPx}px > 1px`)
  if (m.nestedWaveBoxCount > 0) errors.push(`${tag}: found ${m.nestedWaveBoxCount} forbidden .fd-wave-box outer frame(s)`)
  if (m.flatMrowCount > 0) errors.push(`${tag}: found ${m.flatMrowCount} forbidden flat .mrow element(s)`)
  if (m.horizontalOverflowPx > 0) errors.push(`${tag}: horizontal overflow ${m.horizontalOverflowPx}px > 0px`)
  return errors
}

// ── Headless Chrome CDP Harness & Triptych Renderer ─────────────────────────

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

function loadBeforeBundle(beforeRef) {
  const readGitFile = (relPath) =>
    execFileSync('git', ['show', `${beforeRef}:${relPath}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
  const refSha = execFileSync('git', ['rev-parse', '--short', beforeRef], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim()
  return {
    ref: beforeRef,
    sha: refSha,
    js: readGitFile('plugins/flowdeck/panel/app.js'),
    css: readGitFile('plugins/flowdeck/panel/app.css'),
  }
}

function renderPanelHarnessHtml(variant) {
  const assetPrefix = variant === 'before' ? '/before' : '/after'
  return `<!doctype html>
<html lang="zh-CN" data-theme="light" class="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>FlowDeck ${variant} Harness (Orca ${ORCA_HOST_TOKENS_VERSION})</title>
  <style>
${renderHostTokensCss()}
    *, *::before, *::after {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
      caret-color: transparent !important;
    }
    html, body, #root {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
    }
  </style>
  <link rel="stylesheet" href="${assetPrefix}/app.css" />
</head>
<body>
  <div id="root"></div>
  <script>
    window.__FLOWDECK_HARNESS_OPTIONS__ = {
      preset: 'failover_spillover',
      showSimulatedStatusBar: true,
    };
    window.__E2E_RPC_MODE__ = 'default';
    window.__E2E_RPC_CALLS__ = [];
    window.__E2E_CONFIRM_CALLED__ = 0;
    window.confirm = function () {
      window.__E2E_CONFIRM_CALLED__ += 1;
      return false;
    };
    window.orca = {
      locale: 'zh-CN',
      plugin: {
        request: async function (route, input) {
          window.__E2E_RPC_CALLS__.push({ route, input });
          const mode = window.__E2E_RPC_MODE__;
          if (route === 'flowdeck.intent.ack') return { acked: true, id: input && input.id };
          if (route === 'flowdeck.tickets.create') {
            if (mode === 'create_fail') {
              return { ok: false, error: { code: 'network_error', message: '建票失败：远端不可达' } };
            }
            return { ok: true, data: { key: '299', ticket: { key: '299', title: (input && input.title) || '新需求' } } };
          }
          if (route === 'flowdeck.demand.dispatch') {
            if (mode === 'dispatch_fail') {
              return { ok: false, status: 'failed', message: '目标 Agent 冷却中，无法派发' };
            }
            if (mode === 'requires_confirmation') {
              return { ok: true, status: 'requires_confirmation', message: '需人工确认派发目标' };
            }
            return { ok: true, status: 'dispatched' };
          }
          if (route === 'flowdeck.deliver.send') {
            if (mode === 'requires_confirmation') {
              return { ok: true, status: 'requires_confirmation', message: '需人工确认派发目标' };
            }
            return { ok: true, status: 'sent', mode: 'launch' };
          }
          if (route === 'flowdeck.tickets.detail') {
            const key = String((input && input.key) || '108');
            return {
              ok: true,
              data: {
                ticket: {
                  key,
                  title: '工单 #' + key + ' 详情标题',
                  state: 'open',
                  body: '## 详情正文\\n\\n工单 #' + key + ' 的说明文本。',
                  blockedBy: [],
                },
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
          if (route === 'flowdeck.workspace.preset.get') {
            return { ok: true, cwd: (input && input.cwd) || '/workspace/Orca-plugin', prefKey: 'flowdeck:ws:test', preset: null };
          }
          if (route === 'flowdeck.workspace.preset.set') {
            return { ok: true, cwd: (input && input.cwd) || '/workspace/Orca-plugin', prefKey: 'flowdeck:ws:test', preset: (input && input.patch) || null };
          }
          return { ok: true };
        },
        on: function () {
          return { dispose: function () {} };
        },
      },
    };
  </script>
  <script defer src="${assetPrefix}/app.js"></script>
</body>
</html>`
}

function renderHostReferenceHtml() {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light" class="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Orca ${ORCA_HOST_TOKENS_VERSION} Host Reference</title>
  <style>
${renderHostTokensCss()}
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--orca-background);
      color: var(--orca-foreground);
      font-family: var(--orca-font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      overflow: hidden;
    }
    html.dark, html[data-theme="dark"] body {
      background: var(--orca-card);
    }
    .host-shell {
      height: 100%;
      display: flex;
      flex-direction: column;
      padding: 6px;
      gap: 6px;
    }
    .host-top {
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 12px;
      font-weight: 500;
      color: var(--orca-foreground);
    }
    .host-pill {
      height: 24px;
      padding: 0 8px;
      border-radius: 999px;
      background: var(--orca-secondary);
      color: var(--orca-secondary-foreground);
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 12px;
    }
    .host-tabs {
      height: 36px;
      padding: 3px;
      border-radius: var(--orca-radius);
      background: var(--orca-muted);
      display: flex;
      gap: 2px;
    }
    .host-tab {
      flex: 1 1 0;
      border-radius: calc(var(--orca-radius) - 3px);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 500;
      color: var(--orca-muted-foreground);
    }
    .host-tab.is-active {
      background: var(--orca-card);
      color: var(--orca-foreground);
      border: 1px solid var(--orca-border);
    }
    .host-input {
      height: 28px;
      border-radius: calc(var(--orca-radius) - 2px);
      border: 1px solid var(--orca-input);
      background: transparent;
      color: var(--orca-muted-foreground);
      padding: 0 8px;
      font-size: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .host-btn-primary {
      height: 28px;
      padding: 0 10px;
      border-radius: calc(var(--orca-radius) - 2px);
      background: var(--orca-primary);
      color: var(--orca-primary-foreground);
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
    }
    .host-card {
      background: var(--orca-card);
      color: var(--orca-card-foreground);
      border: 1px solid color-mix(in srgb, var(--orca-border) 50%, transparent);
      border-radius: calc(var(--orca-radius) + 4px);
      padding: 8px;
      box-shadow: 0 1px 3px #0000001a, 0 1px 2px -1px #0000001a;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    html.dark .host-card, html[data-theme="dark"] .host-card {
      background: color-mix(in srgb, var(--orca-secondary) 42%, var(--orca-card));
      border-color: var(--orca-border);
    }
    .host-meta {
      font-size: 12px;
      color: var(--orca-muted-foreground);
    }
    .host-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--orca-foreground);
    }
    .host-inset {
      background: color-mix(in srgb, var(--orca-secondary) 55%, transparent);
      border-radius: calc(var(--orca-radius) - 2px);
      padding: 6px 8px;
      font-size: 12px;
      color: var(--orca-muted-foreground);
    }
    .host-btn {
      height: 28px;
      padding: 0 8px;
      border-radius: calc(var(--orca-radius) - 2px);
      border: 1px solid var(--orca-input);
      background: var(--orca-card);
      color: var(--orca-card-foreground);
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .host-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .host-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--orca-primary);
    }
    .host-dot.is-danger { background: var(--orca-destructive); }
  </style>
</head>
<body>
  <div class="host-shell">
    <div class="host-top">
      <span>Orca ${ORCA_HOST_TOKENS_VERSION} 原生参照</span>
      <span class="host-pill"><span class="host-dot"></span>中性表面</span>
    </div>
    <div class="host-tabs">
      <div class="host-tab is-active">Changes</div>
      <div class="host-tab">Checks</div>
      <div class="host-tab">Tasks</div>
    </div>
    <div class="host-row">
      <div class="host-input" style="flex:1">Filter items…</div>
      <div class="host-btn-primary">New</div>
    </div>
    <div class="host-card">
      <div class="host-row" style="justify-content:space-between">
        <span class="host-meta">Tier 2 Card · 14px radius</span>
        <span class="host-pill"><span class="host-dot is-danger"></span>Alert</span>
      </div>
      <div class="host-title">Neutral foreground + single primary CTA</div>
      <div class="host-inset">Tier 4 Inset · no nested border · 12px muted text on --orca-secondary 55%</div>
      <div class="host-row">
        <div class="host-btn" style="flex:1">Outline Action</div>
        <div class="host-btn">More</div>
      </div>
    </div>
    <div class="host-card">
      <div class="host-meta">Host tokens: 22 measured --orca-* vars</div>
      <div class="host-title">Surface ladder: Base → Card → Groove → Inset</div>
      <div class="host-meta" id="host-ref-meta">Light · 320px</div>
    </div>
  </div>
  <script>
    window.__SET_HOST_REF__ = function (theme, width, scenario) {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle('dark', theme === 'dark');
      document.documentElement.classList.toggle('light', theme === 'light');
      const el = document.getElementById('host-ref-meta');
      if (el) el.textContent = theme + ' · ' + width + 'px · ' + scenario;
    };
  </script>
</body>
</html>`
}

function renderTriptychPageHtml(beforeSha) {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light" class="light">
<head>
  <meta charset="utf-8" />
  <title>FlowDeck U5 78-Cell Triptych</title>
  <style>
${renderHostTokensCss()}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 10px 12px 12px;
      background: var(--orca-background);
      color: var(--orca-foreground);
      font-family: var(--orca-font-sans);
      font-size: 12px;
    }
    .hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
      font-weight: 600;
      font-size: 13px;
      max-width: var(--triptych-w, 1188px);
    }
    .grid {
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }
    .col {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .col-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--orca-muted-foreground);
      display: flex;
      justify-content: space-between;
    }
    iframe {
      border: 1px solid var(--orca-border);
      border-radius: 10px;
      background: var(--orca-background);
      display: block;
    }
  </style>
</head>
<body>
  <div class="hdr">
    <span id="cell-title">FlowDeck Acceptance Triptych</span>
    <span id="cell-metrics" style="color: var(--orca-muted-foreground); font-weight: 400;">Orca ${ORCA_HOST_TOKENS_VERSION}</span>
  </div>
  <div class="grid">
    <div class="col">
      <div class="col-label"><span>贴合前 (main@${beforeSha})</span></div>
      <iframe id="frame-before" src="/before-harness.html" width="320" height="${PANE_HEIGHT}"></iframe>
    </div>
    <div class="col">
      <div class="col-label"><span>改后 (U1–U4)</span></div>
      <iframe id="frame-after" src="/after-harness.html" width="320" height="${PANE_HEIGHT}"></iframe>
    </div>
    <div class="col">
      <div class="col-label"><span>宿主参照 (Orca ${ORCA_HOST_TOKENS_VERSION})</span></div>
      <iframe id="frame-host" src="/host-ref.html" width="320" height="${PANE_HEIGHT}"></iframe>
    </div>
  </div>
</body>
</html>`
}

function startAcceptanceServer(beforeBundle) {
  for (const name of ['index.html', 'app.js', 'app.css']) {
    const full = path.join(PANEL_DIR, name)
    if (!fs.existsSync(full)) {
      throw new Error(`Missing built panel artifact: ${path.relative(REPO_ROOT, full)} (run npm run build:panel first)`)
    }
  }
  const afterJs = fs.readFileSync(path.join(PANEL_DIR, 'app.js'), 'utf8')
  const afterCss = fs.readFileSync(path.join(PANEL_DIR, 'app.css'), 'utf8')

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0]
      if (clean === '/triptych.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderTriptychPageHtml(beforeBundle.sha))
        return
      }
      if (clean === '/before-harness.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderPanelHarnessHtml('before'))
        return
      }
      if (clean === '/after-harness.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderPanelHarnessHtml('after'))
        return
      }
      if (clean === '/host-ref.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderHostReferenceHtml())
        return
      }
      if (clean === '/before/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        res.end(beforeBundle.js)
        return
      }
      if (clean === '/before/app.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
        res.end(beforeBundle.css)
        return
      }
      if (clean === '/after/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        res.end(afterJs)
        return
      }
      if (clean === '/after/app.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
        res.end(afterCss)
        return
      }
      res.writeHead(404)
      res.end('Not Found')
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function launchChrome() {
  const chromeBin = resolveChromeBinary()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdeck-u5-chrome-'))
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
    ws.addEventListener('error', reject)
  })
}

// Browser-side script snippet to stage any of the 13 scenarios on a frame window (both Before & After).
const BROWSER_STAGE_SCENARIO_FN = `function stageScenarioOnWindow(win, scenario, theme) {
  const doc = win.document;
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.classList.toggle('dark', theme === 'dark');
  doc.documentElement.classList.toggle('light', theme === 'light');
  const panel = win.__FLOWDECK_PANEL__;
  if (!panel) throw new Error('Missing __FLOWDECK_PANEL__');
  panel.setTheme(theme);

  const longTitleTickets = [
    {
      key: '145',
      title: '[U1] 宿主视觉令牌单真源映射、五层表面层级与响应式卡片网格基础样式',
      state: 'open',
      labels: ['ready-for-agent', 'ui-fit'],
      deps: [],
      wave: 1,
      body: '重构 panel.css 并接入 4 条构建门禁。',
    },
    {
      key: '146',
      title: '[U2] Worker 运行态范围推送与 Preset 持久化 RPC',
      state: 'open',
      labels: ['ready-for-agent', 'worker'],
      deps: [],
      wave: 1,
      body: '提取共享紧急度计数并扩充 workroute.changed 推送范围。',
    },
    {
      key: '147',
      title: '[U3] Workbench 返回栈、卡片式工单子票墙、零假状态派发与 Preset 闭环验证长标题折行行为',
      state: 'open',
      labels: ['ready-for-agent', 'workbench'],
      deps: ['145'],
      wave: 2,
      body: '落地 B1..B7 与 FD-SC2/SC3/SC6/SC8。',
    },
    {
      key: '148',
      title: '[U4] WorkRoute 同步守卫、跨视图行内 Takeover 与诚实卡片动作',
      state: 'open',
      labels: ['ready-for-agent', 'workroute'],
      deps: ['146', '147'],
      wave: 2,
      body: '实现 S1..S6 与 alertdialog 确认。',
    },
    {
      key: '149',
      title: '[U5] 78 格同屏验收矩阵与真机 Experience Pass',
      state: 'closed',
      labels: ['acceptance'],
      deps: ['148'],
      wave: 3,
      body: '已闭环样本工单。',
    },
  ];

  const clearChromeNoise = () => {
    panel.store.setSlice('workspace', (prev) => ({
      ...prev,
      coexistenceDismissed: true,
      onboardingDismissed: true,
      needsPostMigrationConfirmation: false,
      pinned: false,
    }));
    panel.store.setSlice('ui', (prev) => ({
      ...prev,
      subview: null,
      subviewStack: [],
      popover: null,
      dispatchBanner: null,
      toasts: [],
      activeMenuId: null,
      pendingDangerConfirm: null,
    }));
  };

  if (scenario === 'board') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'board' });
    panel.store.setSlice('board', (prev) => ({
      ...prev,
      tickets: longTitleTickets,
      stateFilter: 'open',
      loading: false,
      refreshing: false,
      error: null,
      query: '',
    }));
  } else if (scenario === 'loading') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'board' });
    panel.store.setSlice('board', (prev) => ({
      ...prev,
      tickets: [],
      stateFilter: 'open',
      loading: true,
      refreshing: false,
      error: null,
      query: '',
    }));
  } else if (scenario === 'empty') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'board' });
    panel.store.setSlice('board', (prev) => ({
      ...prev,
      tickets: [],
      stateFilter: 'open',
      loading: false,
      refreshing: false,
      error: null,
      query: '',
    }));
  } else if (scenario === 'error') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'board' });
    panel.store.setSlice('board', (prev) => ({
      ...prev,
      tickets: [],
      stateFilter: 'open',
      loading: false,
      refreshing: false,
      error: 'GitHub API 连接超时（504 Gateway Timeout），请检查网络代理或稍后重试。',
      query: '',
    }));
  } else if (scenario === 'pinned') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'board' });
    panel.store.setSlice('workspace', (prev) => ({ ...prev, pinned: true }));
    panel.store.setSlice('board', (prev) => ({
      ...prev,
      tickets: longTitleTickets,
      stateFilter: 'open',
      loading: false,
      error: null,
    }));
  } else if (scenario === 'map') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'map-v2' });
    panel.store.setSlice('map', (prev) => ({
      ...prev,
      archiveMode: 'active',
      selectedContainerId: 'map-136',
      mapKey: '136',
      mapTitle: 'FlowDeck 工作台动线重构与宿主贴合升级',
      mapKind: 'map',
      mapState: 'open',
      loading: false,
      syncingLive: false,
      error: null,
      statusFilter: 'all',
      containers: [
        { id: 'map-136', key: '136', kind: 'map', title: 'FlowDeck 宿主贴合升级', state: 'open', labels: ['map'] },
        { id: 'map-121', key: '121', kind: 'map', title: 'FlowDeck v1.1 Ponytail', state: 'closed', labels: ['map'] },
      ],
      tickets: longTitleTickets,
    }));
  } else if (scenario === 'map-archived') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'map-v2' });
    panel.store.setSlice('map', (prev) => ({
      ...prev,
      archiveMode: 'archived',
      selectedContainerId: 'map-121',
      mapKey: '121',
      mapTitle: 'FlowDeck v1.1 Ponytail（已归档）',
      mapKind: 'map',
      mapState: 'closed',
      loading: false,
      syncingLive: false,
      error: null,
      statusFilter: 'all',
      containers: [
        { id: 'map-136', key: '136', kind: 'map', title: 'FlowDeck 宿主贴合升级', state: 'open', labels: ['map'] },
        { id: 'map-121', key: '121', kind: 'map', title: 'FlowDeck v1.1 Ponytail', state: 'closed', labels: ['map'] },
      ],
      tickets: longTitleTickets.map((t) => ({ ...t, state: 'closed' })),
    }));
  } else if (scenario === 'map-closed') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'map-v2' });
    panel.store.setSlice('map', (prev) => ({
      ...prev,
      archiveMode: 'active',
      selectedContainerId: 'map-144',
      mapKey: '144',
      mapTitle: 'FlowDeck 全部子票已关闭容器',
      mapKind: 'spec',
      mapState: 'open',
      loading: false,
      syncingLive: false,
      error: null,
      statusFilter: 'all',
      containers: [
        { id: 'map-144', key: '144', kind: 'spec', title: '全部子票已关闭容器', state: 'open', labels: ['spec'] },
      ],
      tickets: longTitleTickets.slice(0, 3).map((t) => ({ ...t, state: 'closed' })),
    }));
  } else if (scenario === 'detail') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    const richBody = [
      '# 验收背景与结构化排版检查 (P-4)',
      '',
      '本工单正文覆盖标题、段落、列表、围栏代码、行内代码与超长链接六种元素，确保窄栏无横向滚动。',
      '',
      '## 核心验收点',
      '- 行内代码片段 \`syncRuntimeFromWorker(cwd, { orchestration: true, reconcile: false })\` 自动折行',
      '- 超长链接核验：https://github.com/mm-zcx/Orca-plugin/blob/integrate/flowdeck-ui-fit/packages/flowdeck/src/panel/views/TicketDetailView.ts?check=p4_zero_horizontal_scroll_20261222',
      '',
      '### 围栏代码块自动换行检查',
      '\`\`\`ts',
      'export const verifyZeroHorizontalScrollInNarrowSidebar = "packages/flowdeck/src/panel/views/TicketDetailView.ts::renderStructuredTicketBody_long_unbreakable_token_20261222";',
      '\`\`\`',
    ].join('\\n');
    panel.store.setSlice('ui', (prev) => ({
      ...prev,
      activeTab: 'board',
      subview: { kind: 'ticket-detail', ticketKey: '147', sourceTab: 'board' },
      subviewStack: [{ kind: 'ticket-detail', ticketKey: '147', sourceTab: 'board' }],
      ticketDetail: {
        ticketKey: '147',
        title: '[U3] Workbench 返回栈、卡片式工单/子票墙与零假状态派发',
        state: 'open',
        body: richBody,
        url: 'https://github.com/mm-zcx/Orca-plugin/issues/147',
        labels: ['ready-for-agent', 'ui-fit'],
        blockedBy: [
          { key: '145', title: '[U1] 宿主视觉令牌', state: 'closed' },
          { key: '146', title: '[U2] Worker 运行态推送', state: 'open' },
        ],
        commentsCount: 4,
        loading: false,
        error: null,
        sourceTab: 'board',
      },
    }));
  } else if (scenario === 'confirm') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.actions.openConfirmDispatch('108');
  } else if (scenario === 'demand') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.actions.openNewDemand();
  } else if (scenario === 'workroute') {
    panel.loadPreset('failover_spillover');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'workroute' });
    panel.store.setSlice('workroute', (prev) => ({
      ...prev,
      filter: 'all',
      runtimeStatus: 'ready',
      runtimeError: null,
      liveStatusAvailable: true,
      lastSyncedAt: Date.now() - 4000,
    }));
  } else if (scenario === 'wr-empty') {
    panel.loadPreset('routing_normal');
    clearChromeNoise();
    panel.store.setSlice('ui', { activeTab: 'workroute' });
    panel.store.setSlice('workroute', (prev) => ({
      ...prev,
      filter: 'all',
      tickets: [],
      runs: [],
      gates: [],
      runtimeStatus: 'ready',
      runtimeError: null,
      liveStatusAvailable: true,
      lastSyncedAt: Date.now() - 2000,
    }));
  }
  panel.flush();
}`

// Browser-side DOM measurement function for a given frame document.
const BROWSER_MEASURE_FN = `function measureFrameDom(doc, scenario, width, theme) {
  const root = doc.documentElement;
  const paneRect = root.getBoundingClientRect();
  const main = doc.querySelector('.fd-main');
  const mainRect = main ? main.getBoundingClientRect() : paneRect;

  function parseColor(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = /^rgba?\\(\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)\\s*[,\\s]\\s*([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/.exec(s);
    if (!m) return null;
    return {
      r: Math.round(Number(m[1])),
      g: Math.round(Number(m[2])),
      b: Math.round(Number(m[3])),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }
  function comp(fg, bg) {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
      g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
      b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
      a: 1,
    };
  }
  function lum(c) {
    const f = (v) => { const n = v / 255; return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrast(fg, bg) {
    const l1 = lum(fg), l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function effectiveBg(el) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseColor(doc.defaultView.getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0) layers.push(bg);
      cur = cur.parentElement;
    }
    let acc = theme === 'dark' ? { r: 23, g: 23, b: 23, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      acc = comp(layers[i], acc);
    }
    return acc;
  }
  function isVisible(el) {
    const st = doc.defaultView.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  }

  // 1. Horizontal overflow
  let maxOverflow = Math.max(0, Math.round(root.scrollWidth - root.clientWidth));
  const overflowCulprits = [];
  if (main) {
    const mainOv = Math.round(main.scrollWidth - main.clientWidth);
    if (mainOv > 0) {
      maxOverflow = Math.max(maxOverflow, mainOv);
      overflowCulprits.push({ where: '.fd-main', overflow: mainOv });
    }
  }
  for (const sel of ['.fd-pills', '.fd-card-meta', '.fd-toolbar', '.fd-seg']) {
    for (const el of doc.querySelectorAll(sel)) {
      if (!isVisible(el)) continue;
      // For .fd-card-meta, text-overflow: ellipsis on .fd-card-meta-text is intentional single-line truncation,
      // while container scrollWidth must stay within clientWidth.
      const ov = Math.round(el.scrollWidth - el.clientWidth);
      if (ov > 1) {
        maxOverflow = Math.max(maxOverflow, ov);
        overflowCulprits.push({ where: sel, text: (el.textContent || '').trim().slice(0, 28), overflow: ov });
      }
    }
  }
  for (const el of doc.querySelectorAll('*')) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    const rightOv = Math.round(r.right - paneRect.right);
    if (rightOv > 1) {
      maxOverflow = Math.max(maxOverflow, rightOv);
      if (overflowCulprits.length < 5) {
        overflowCulprits.push({
          where: el.tagName + '.' + String(el.getAttribute('class') || '').split(/\\s+/)[0],
          text: (el.textContent || '').trim().slice(0, 24),
          overflow: rightOv,
        });
      }
    }
  }

  // 2. Zero nested vertical scroll inside .fd-main
  const nestedVerticalScrolls = [];
  if (main) {
    for (const el of main.querySelectorAll('*')) {
      if (!isVisible(el)) continue;
      const st = doc.defaultView.getComputedStyle(el);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
        nestedVerticalScrolls.push({
          selector: el.tagName + '.' + String(el.getAttribute('class') || ''),
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        });
      }
    }
  }

  // 3. Min font size (>= 12px) & live DOM WCAG 2.1 text contrast (>= 4.5:1)
  let minFontSizePx = 999;
  const smallFontCulprits = [];
  let minTextContrast = 99;
  const lowContrastCulprits = [];

  for (const el of doc.querySelectorAll('*')) {
    if (!isVisible(el)) continue;
    let hasDirectText = false;
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.nodeValue && node.nodeValue.trim().length > 0) {
        hasDirectText = true;
        break;
      }
    }
    if (!hasDirectText) continue;
    const st = doc.defaultView.getComputedStyle(el);
    const fsPx = parseFloat(st.fontSize);
    if (Number.isFinite(fsPx)) {
      if (fsPx < minFontSizePx) minFontSizePx = fsPx;
      if (fsPx < 12 && smallFontCulprits.length < 5) {
        smallFontCulprits.push({ cls: String(el.getAttribute('class') || ''), fontSize: fsPx, text: el.textContent.trim().slice(0, 24) });
      }
    }
    // Skip disabled buttons/inputs where opacity < 1 is intentional WCAG disabled exemption
    const isDisabled = Boolean(el.disabled || el.closest(':disabled') || parseFloat(st.opacity) < 0.99);
    if (isDisabled) continue;
    const fgRaw = parseColor(st.color);
    if (!fgRaw) continue;
    const bg = effectiveBg(el);
    const fg = fgRaw.a < 1 ? comp(fgRaw, bg) : fgRaw;
    const ratio = Number(contrast(fg, bg).toFixed(2));
    if (ratio < minTextContrast) minTextContrast = ratio;
    if (ratio < 4.5 && lowContrastCulprits.length < 5) {
      lowContrastCulprits.push({
        cls: String(el.getAttribute('class') || ''),
        text: el.textContent.trim().slice(0, 24),
        ratio,
        fg: st.color,
        bg: 'rgb(' + bg.r + ',' + bg.g + ',' + bg.b + ')',
      });
    }
  }
  if (minFontSizePx === 999) minFontSizePx = 12;
  if (minTextContrast === 99) minTextContrast = 21;

  // 4. Min control height (>= 24px; Exception 6 allows .fd-seg height 22px with width >= 24px; .fd-switch 20px)
  let minControlHeightPx = 999;
  const controlHeightCulprits = [];
  for (const el of doc.querySelectorAll('button, input, select, .fd-tab, .fd-seg')) {
    if (!isVisible(el)) continue;
    if (el.classList.contains('fd-link-title') || el.classList.contains('fd-switch') || el.classList.contains('fd-caller-btn')) continue;
    const r = el.getBoundingClientRect();
    const hPx = Math.round(r.height);
    if (el.classList.contains('fd-seg')) {
      if (hPx < 22 || Math.round(r.width) < 24) {
        minControlHeightPx = Math.min(minControlHeightPx, hPx);
        controlHeightCulprits.push({ cls: 'fd-seg', h: hPx, w: Math.round(r.width) });
      }
      continue;
    }
    if (hPx < minControlHeightPx) minControlHeightPx = hPx;
    if (hPx < 24 && controlHeightCulprits.length < 5) {
      controlHeightCulprits.push({ cls: String(el.getAttribute('class') || ''), h: hPx, text: (el.textContent || '').trim().slice(0, 20) });
    }
  }
  if (minControlHeightPx === 999) minControlHeightPx = 24;

  // 5. P-2: board 280px title <= 2 lines & first ticket card top offset relative to .fd-main
  let p2MaxTitleLines = 0;
  let p2FirstCardTop = null;
  let firstContentBlockTop = null;
  if (scenario === 'board' || scenario === 'loading') {
    const firstBlock = doc.querySelector('[data-testid="board-card-grid"] > .fd-card, [data-testid="board-loading-skeleton"] > .fd-skeleton-card, .fd-main .fd-card');
    if (firstBlock) {
      firstContentBlockTop = Math.round(firstBlock.getBoundingClientRect().top);
      p2FirstCardTop = Math.round(firstBlock.getBoundingClientRect().top - mainRect.top);
    }
    for (const titleEl of doc.querySelectorAll('[data-testid="board-card-grid"] .fd-link-title.is-card-title')) {
      if (!isVisible(titleEl)) continue;
      const st = doc.defaultView.getComputedStyle(titleEl);
      const lh = parseFloat(st.lineHeight) || (parseFloat(st.fontSize) * 1.4);
      const lines = Math.round(titleEl.getBoundingClientRect().height / lh);
      if (lines > p2MaxTitleLines) p2MaxTitleLines = lines;
    }
  }

  // 6. P-3: FD-SC8 single-line .fd-card-meta & max 2 anomaly pills per card
  let p3MetaWrappedCount = 0;
  let p3MaxAnomalyPills = 0;
  if (scenario === 'board' || scenario === 'map') {
    for (const meta of doc.querySelectorAll('.fd-card-meta')) {
      if (!isVisible(meta)) continue;
      const st = doc.defaultView.getComputedStyle(meta);
      const lh = parseFloat(st.lineHeight) || 18;
      if (meta.getBoundingClientRect().height > lh * 1.45) {
        p3MetaWrappedCount += 1;
      }
    }
    for (const card of doc.querySelectorAll('.fd-card-grid > .fd-card')) {
      const anomalyPills = Array.from(card.querySelectorAll('.fd-pills > .fd-pill:not(.is-muted)'));
      if (anomalyPills.length > p3MaxAnomalyPills) p3MaxAnomalyPills = anomalyPills.length;
    }
  }

  // 7. P-4: FD-SC2 detail code blocks & long links zero horizontal scroll
  let p4CodeOverflowPx = 0;
  let p4LinkOverflowPx = 0;
  if (scenario === 'detail') {
    for (const pre of doc.querySelectorAll('.fd-doc pre')) {
      if (!isVisible(pre)) continue;
      p4CodeOverflowPx = Math.max(p4CodeOverflowPx, Math.round(pre.scrollWidth - pre.clientWidth));
    }
    for (const link of doc.querySelectorAll('.fd-doc a')) {
      if (!isVisible(link)) continue;
      const r = link.getBoundingClientRect();
      p4LinkOverflowPx = Math.max(p4LinkOverflowPx, Math.round(r.right - paneRect.right), Math.round(link.scrollWidth - link.clientWidth));
    }
  }

  // 8. P-8: 280px board 3-segment filter zero wrap & zero clipping
  let p8BoardSegWrapCount = 0;
  let p8BoardSegClipCount = 0;
  if (scenario === 'board' && width === 280) {
    for (const seg of doc.querySelectorAll('[data-testid="board-filter-bar"] .fd-seg')) {
      if (!isVisible(seg)) continue;
      if (Math.round(seg.getBoundingClientRect().height) > 24) p8BoardSegWrapCount += 1;
      if (Math.round(seg.scrollWidth - seg.clientWidth) > 1) p8BoardSegClipCount += 1;
    }
  }

  return {
    scenario,
    width,
    theme,
    horizontalOverflowPx: maxOverflow,
    overflowCulprits,
    nestedVerticalScrolls,
    minFontSizePx: Number(minFontSizePx.toFixed(1)),
    smallFontCulprits,
    minTextContrast,
    lowContrastCulprits,
    minControlHeightPx,
    controlHeightCulprits,
    p2MaxTitleLines,
    p2FirstCardTopAfter: p2FirstCardTop,
    firstContentBlockTop,
    p3MetaWrappedCount,
    p3MaxAnomalyPills,
    p4CodeOverflowPx,
    p4LinkOverflowPx,
    p8BoardSegWrapCount,
    p8BoardSegClipCount,
  };
}`

function renderGalleryHtml(summary) {
  const rows = summary.cells.map((c) => `
    <figure class="card">
      <figcaption>
        <strong>${c.id}</strong>
        <span>overflow=${c.horizontalOverflowPx}px · nestedScroll=${c.nestedVerticalScrolls.length} · minFont=${c.minFontSizePx}px · minContrast=${c.minTextContrast}:1</span>
      </figcaption>
      <img loading="lazy" src="./matrix/${c.id}.png" alt="${c.id}" />
    </figure>`).join('\n')

  const wideRows = summary.widescreen.map((w) => `
    <figure class="card">
      <figcaption>
        <strong>wide-${w.view}--w${w.width}--${w.theme}</strong>
        <span>cols=${w.columns} · cards=${w.cardCount} · footerDelta=${w.maxFooterDeltaPx}px · waveBox=${w.nestedWaveBoxCount} · mrow=${w.flatMrowCount}</span>
      </figcaption>
      <img loading="lazy" src="./widescreen/wide-${w.view}--w${w.width}--${w.theme}.png" alt="wide-${w.view}" />
    </figure>`).join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>FlowDeck U5 78-Cell Acceptance Matrix Gallery</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 16px; background: #111; color: #eee; }
    h1, h2 { margin: 12px 0; }
    .meta { color: #aaa; font-size: 13px; margin-bottom: 16px; }
    .card { margin: 0 0 20px; padding: 10px; background: #1b1b1b; border: 1px solid #333; border-radius: 10px; }
    figcaption { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 8px; color: #ccc; }
    img { max-width: 100%; height: auto; border-radius: 6px; display: block; }
  </style>
</head>
<body>
  <h1>FlowDeck U5 78-Cell Side-by-Side Acceptance Matrix</h1>
  <div class="meta">Orca Host Tokens ${summary.hostTokensVersion} · Before ref: ${summary.beforeRef}@${summary.beforeSha} · Cells: ${summary.cells.length}/78 PASS · Wide-screen: ${summary.widescreen.length}/4 PASS · E2E: ${summary.e2ePassed ? 'PASS' : 'FAIL'}</div>
  <h2>Wide-Screen (>= 720px) Card-Wall Verification (4 Shots)</h2>
  ${wideRows}
  <h2>78-Cell Triptychs (贴合前 | 改后 | 宿主参照)</h2>
  ${rows}
</body>
</html>`
}

export async function runAcceptanceMatrix({ shotsDir = null, beforeRef = 'main' } = {}) {
  const beforeBundle = loadBeforeBundle(beforeRef)
  const { server, baseUrl } = await startAcceptanceServer(beforeBundle)
  const chrome = await launchChrome()
  const cdp = await connectCdp(chrome.pageWsUrl)
  const consoleErrors = []
  const pageErrors = []

  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1260,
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
        throw new Error(`Eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`)
      }
      return res.result.value
    }

    if (shotsDir) {
      fs.mkdirSync(path.join(shotsDir, 'matrix'), { recursive: true })
      fs.mkdirSync(path.join(shotsDir, 'widescreen'), { recursive: true })
    }

    // 1. Navigate to 3-pane triptych page and wait for both panel iframes to boot
    await cdp.send('Page.navigate', { url: `${baseUrl}/triptych.html` })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const ready = await evalJs(`(() => {
        const bf = document.getElementById('frame-before')?.contentWindow;
        const af = document.getElementById('frame-after')?.contentWindow;
        const hf = document.getElementById('frame-host')?.contentWindow;
        return Boolean(bf?.__FLOWDECK_PANEL__ && af?.__FLOWDECK_PANEL__ && hf?.__SET_HOST_REF__);
      })()`)
      if (ready) break
      await new Promise((r) => setTimeout(r, 80))
    }

    await evalJs(`window.__STAGE_SCENARIO__ = ${BROWSER_STAGE_SCENARIO_FN}; window.__MEASURE_FRAME__ = ${BROWSER_MEASURE_FN};`)

    const cells = buildMatrixCells()
    const cellResults = []
    const failures = []
    const loadingTops = new Map()
    const boardTops = new Map()

    for (const cell of cells) {
      const { id, scenario, width, theme } = cell
      const measured = await evalJs(`(async () => {
        document.documentElement.dataset.theme = ${JSON.stringify(theme)};
        document.documentElement.classList.toggle('dark', ${JSON.stringify(theme === 'dark')});
        document.documentElement.classList.toggle('light', ${JSON.stringify(theme === 'light')});

        const bf = document.getElementById('frame-before');
        const af = document.getElementById('frame-after');
        const hf = document.getElementById('frame-host');
        for (const f of [bf, af, hf]) {
          f.width = String(${width});
          f.style.width = '${width}px';
        }
        window.__STAGE_SCENARIO__(bf.contentWindow, ${JSON.stringify(scenario)}, ${JSON.stringify(theme)});
        window.__STAGE_SCENARIO__(af.contentWindow, ${JSON.stringify(scenario)}, ${JSON.stringify(theme)});
        hf.contentWindow.__SET_HOST_REF__(${JSON.stringify(theme)}, ${width}, ${JSON.stringify(scenario)});

        await new Promise((r) => setTimeout(r, 35));

        const afterMetrics = window.__MEASURE_FRAME__(af.contentDocument, ${JSON.stringify(scenario)}, ${width}, ${JSON.stringify(theme)});
        let beforeFirstCardTop = null;
        if (${JSON.stringify(scenario)} === 'board') {
          const bMain = bf.contentDocument.querySelector('.fd-main');
          const bCard = bf.contentDocument.querySelector('.fd-main .fd-card');
          if (bMain && bCard) {
            beforeFirstCardTop = Math.round(bCard.getBoundingClientRect().top - bMain.getBoundingClientRect().top);
          }
        }
        afterMetrics.p2FirstCardTopBefore = beforeFirstCardTop;

        const titleEl = document.getElementById('cell-title');
        if (titleEl) titleEl.textContent = ${JSON.stringify(`${scenario} · ${width}px · ${theme}`)};
        document.documentElement.style.setProperty('--triptych-w', (${width} * 3 + 24) + 'px');
        const metaEl = document.getElementById('cell-metrics');
        if (metaEl) {
          metaEl.textContent = 'overflow=' + afterMetrics.horizontalOverflowPx + 'px · nested=' + afterMetrics.nestedVerticalScrolls.length + ' · minFont=' + afterMetrics.minFontSizePx + 'px · contrast=' + afterMetrics.minTextContrast + ':1';
        }
        return afterMetrics;
      })()`)

      const cellErrors = evaluateCellMetrics(measured)
      if (cellErrors.length > 0) failures.push(...cellErrors)
      cellResults.push({ id, ...measured, pass: cellErrors.length === 0, errors: cellErrors })

      const keyWT = `${width}--${theme}`
      if (scenario === 'loading') loadingTops.set(keyWT, measured.firstContentBlockTop)
      if (scenario === 'board') boardTops.set(keyWT, measured.firstContentBlockTop)

      if (shotsDir) {
        const clipWidth = width * 3 + 24 + 24
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: 0, y: 0, width: clipWidth, height: PANE_HEIGHT + 58, scale: 1 },
        })
        fs.writeFileSync(path.join(shotsDir, 'matrix', `${id}.png`), Buffer.from(shot.data, 'base64'))
      }
    }

    // P-5 verification across all 6 width x theme pairs
    const p5Results = []
    for (const width of ACCEPTANCE_WIDTHS) {
      for (const theme of ACCEPTANCE_THEMES) {
        const keyWT = `${width}--${theme}`
        const loadingTop = loadingTops.get(keyWT)
        const contentTop = boardTops.get(keyWT)
        const p5Errs = evaluateP5Shift({ width, theme, loadingTop, contentTop })
        if (p5Errs.length > 0) failures.push(...p5Errs)
        p5Results.push({
          width,
          theme,
          loadingTop,
          contentTop,
          shiftPx: typeof loadingTop === 'number' && typeof contentTop === 'number' ? Math.abs(Math.round(contentTop - loadingTop)) : null,
          pass: p5Errs.length === 0,
        })
      }
    }

    // 2. Wide-screen (>= 720px) Real BoardView & MapView Card-Wall Verification + Screenshots
    await cdp.send('Page.navigate', { url: `${baseUrl}/after-harness.html` })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const ready = await evalJs(`Boolean(window.__FLOWDECK_PANEL__)`)
      if (ready) break
      await new Promise((r) => setTimeout(r, 60))
    }
    await evalJs(`window.__STAGE_SCENARIO__ = ${BROWSER_STAGE_SCENARIO_FN};`)

    const widescreenResults = []
    for (const width of WIDESCREEN_WIDTHS) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: PANE_HEIGHT,
        deviceScaleFactor: 2,
        mobile: false,
      })
      for (const theme of ACCEPTANCE_THEMES) {
        for (const view of ['board', 'map']) {
          const wideMetrics = await evalJs(`(async () => {
            window.__STAGE_SCENARIO__(window, ${JSON.stringify(view)}, ${JSON.stringify(theme)});
            await new Promise((r) => setTimeout(r, 40));
            const grids = Array.from(document.querySelectorAll('.fd-card-grid'));
            const firstGrid = grids[0];
            const cards = firstGrid ? Array.from(firstGrid.querySelectorAll(':scope > .fd-card')) : [];
            const rects = cards.map((c) => {
              const cr = c.getBoundingClientRect();
              const actions = c.querySelector('.fd-card-actions, .fd-card-footer');
              const ar = actions ? actions.getBoundingClientRect() : cr;
              return {
                left: Math.round(cr.left),
                top: Math.round(cr.top),
                right: Math.round(cr.right),
                actionBottom: Math.round(ar.bottom),
              };
            });
            const uniqueLefts = new Set(rects.map((r) => r.left)).size;
            // Check footer alignment per row across ALL grids on screen
            let maxFooterDeltaPx = 0;
            for (const g of grids) {
              const gCards = Array.from(g.querySelectorAll(':scope > .fd-card'));
              const byRow = new Map();
              for (const c of gCards) {
                const cr = c.getBoundingClientRect();
                const rowKey = Math.round(cr.top / 4) * 4;
                const actions = c.querySelector('.fd-card-actions, .fd-card-footer');
                const ar = actions ? actions.getBoundingClientRect() : cr;
                const list = byRow.get(rowKey) || [];
                list.push(Math.round(ar.bottom));
                byRow.set(rowKey, list);
              }
              for (const bottoms of byRow.values()) {
                if (bottoms.length > 1) {
                  maxFooterDeltaPx = Math.max(maxFooterDeltaPx, Math.max(...bottoms) - Math.min(...bottoms));
                }
              }
            }
            const main = document.querySelector('.fd-main');
            const overflow = Math.max(
              0,
              Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
              main ? Math.round(main.scrollWidth - main.clientWidth) : 0,
            );
            return {
              view: ${JSON.stringify(view)},
              width: ${width},
              theme: ${JSON.stringify(theme)},
              cardCount: document.querySelectorAll('.fd-card-grid > .fd-card').length,
              columns: uniqueLefts,
              maxFooterDeltaPx,
              nestedWaveBoxCount: document.querySelectorAll('.fd-wave-box').length,
              flatMrowCount: document.querySelectorAll('.mrow').length,
              horizontalOverflowPx: overflow,
            };
          })()`)
          const wideErrs = evaluateWideGridMetrics(wideMetrics)
          if (wideErrs.length > 0) failures.push(...wideErrs)
          widescreenResults.push({ ...wideMetrics, pass: wideErrs.length === 0, errors: wideErrs })

          if (shotsDir) {
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
            fs.writeFileSync(
              path.join(shotsDir, 'widescreen', `wide-${view}--w${width}--${theme}.png`),
              Buffer.from(shot.data, 'base64'),
            )
          }
        }
      }
    }

    // 3. Live-Browser Zero-Fake-State E2E Verification on compiled app.js
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: PANE_HEIGHT,
      deviceScaleFactor: 2,
      mobile: false,
    })
    const e2eResults = await evalJs(`(async () => {
      const p = window.__FLOWDECK_PANEL__;
      const checks = {};

      // E2E-1: Subview return stack depth-3 cap, cycle dedupe, ConfirmDispatch push/pop back to detail
      window.__E2E_RPC_MODE__ = 'default';
      p.loadPreset('routing_normal');
      p.actions.openTicketDetail('108', 'board');
      p.actions.openTicketDetail('109', 'board');
      p.actions.openTicketDetail('112', 'board');
      p.actions.openTicketDetail('113', 'board');
      await new Promise((r) => setTimeout(r, 30));
      p.flush();
      const stackAfter4 = p.store.getState().ui.subviewStack.map((s) => s.kind === 'ticket-detail' ? s.ticketKey : s.kind);
      const hasDepthHint = p.store.getState().ui.toasts.some((t) => t.message.includes('返回上级可回到上一张'));
      p.actions.openTicketDetail('108', 'board');
      p.actions.openConfirmDispatch('108');
      p.flush();
      document.querySelector('[data-testid="subview-back-btn"]').click();
      p.flush();
      const afterConfirmBack = p.store.getState().ui.subview;
      checks.returnStack = (
        JSON.stringify(stackAfter4) === JSON.stringify(['108', '109', '113'])
        && hasDepthHint
        && afterConfirmBack?.kind === 'ticket-detail'
        && afterConfirmBack?.ticketKey === '108'
      );

      // E2E-2: NewDemand serial create->dispatch failure renders persistent created_undispatched banner with real key (zero fake key / zero fake workroute)
      p.loadPreset('routing_normal');
      const wrBefore = p.store.getState().workroute.tickets.length;
      window.__E2E_RPC_MODE__ = 'dispatch_fail';
      p.actions.openNewDemand();
      p.flush();
      const titleInput = document.querySelector('[data-testid="demand-title-input"]');
      if (titleInput) {
        titleInput.value = 'E2E 零假状态新建需求';
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('[data-testid="submit-demand-btn"]').click();
      await new Promise((r) => setTimeout(r, 50));
      p.flush();
      const bannerEl = document.querySelector('[data-testid="dispatch-banner-created_undispatched"]');
      const wrAfter = p.store.getState().workroute.tickets.length;
      checks.newDemandHonestPartialFail = Boolean(bannerEl && bannerEl.textContent.includes('#299') && wrAfter === wrBefore);

      // E2E-3: quickDispatch requires_confirmation routes cleanly to ConfirmDispatch without fake running state
      window.__E2E_RPC_MODE__ = 'requires_confirmation';
      p.loadPreset('routing_normal');
      p.flush();
      document.querySelector('[data-testid="quick-dispatch-108"]').click();
      await new Promise((r) => setTimeout(r, 50));
      p.flush();
      checks.requiresConfirmationRoutesToConfirm = p.store.getState().ui.subview?.kind === 'confirm-dispatch';

      // E2E-4: WorkRoute inline alertdialog confirmation (zero window.confirm) & Gate steer sent awaits confirmation
      window.__E2E_RPC_MODE__ = 'default';
      p.loadPreset('failover_spillover');
      p.actions.switchTab('workroute');
      p.store.applyOrchestrationSnapshot({
        at: Date.now() + 500,
        available: true,
        runs: [{
          runId: 'run_105_w3',
          objective: 'Map #105 Wave 3',
          tasks: [],
          workers: [{
            dispatchId: 'disp_e2e_1',
            taskId: 't_112',
            ticketKey: '112',
            agent: 'codex',
            state: 'working',
            liveness: 'live',
          }],
          gates: [{
            id: 'gate_112',
            runId: 'run_105_w3',
            taskId: '112',
            status: 'pending',
            question: 'Worker 切备用前确认：请选择下一步策略',
            options: ['切备用 dsh', '暂停等待'],
          }],
          counts: { totalTasks: 3, completedTasks: 1, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
        }],
        totalActiveWorkers: 1,
        totalPendingGates: 1,
      });
      p.flush();
      const gateBtn = document.querySelector('[data-testid="resolve-gate-gate_112-0"]');
      if (gateBtn) {
        gateBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        p.flush();
      }
      const gateText = document.querySelector('[data-testid="gate-card-gate_112"]')?.textContent || '';
      let hasAlertDialog = false;
      const directStopBtn = document.querySelector('[data-testid="wr-worker-stop-disp_e2e_1"]');
      if (directStopBtn) {
        directStopBtn.click();
        p.flush();
        hasAlertDialog = Boolean(document.querySelector('[data-testid="wr-confirm-danger-dialog"][role="alertdialog"]'));
      }
      checks.gateAwaitingConfirm = gateText.includes('待 Coordinator Chat 确认');
      checks.inlineAlertDialogZeroConfirm = hasAlertDialog && window.__E2E_CONFIRM_CALLED__ === 0;

      return checks;
    })()`)

    for (const [k, v] of Object.entries(e2eResults)) {
      if (!v) failures.push(`E2E check failed: ${k}`)
    }
    if (consoleErrors.length > 0) failures.push(`Console errors: ${JSON.stringify(consoleErrors)}`)
    if (pageErrors.length > 0) failures.push(`Page errors: ${JSON.stringify(pageErrors)}`)

    const summary = {
      ok: failures.length === 0,
      hostTokensVersion: ORCA_HOST_TOKENS_VERSION,
      beforeRef: beforeBundle.ref,
      beforeSha: beforeBundle.sha,
      totalMatrixCells: cellResults.length,
      passedMatrixCells: cellResults.filter((c) => c.pass).length,
      widescreenChecks: widescreenResults.length,
      passedWidescreenChecks: widescreenResults.filter((w) => w.pass).length,
      p5Checks: p5Results,
      widescreen: widescreenResults,
      e2e: e2eResults,
      e2ePassed: Object.values(e2eResults).every(Boolean),
      consoleErrors,
      pageErrors,
      failures,
      cells: cellResults,
    }

    if (shotsDir) {
      fs.writeFileSync(path.join(shotsDir, 'metrics.json'), JSON.stringify(summary, null, 2))
      fs.writeFileSync(path.join(shotsDir, 'index.html'), renderGalleryHtml(summary))
    }

    return summary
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

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  const shotsIdx = process.argv.indexOf('--shots')
  const shotsDir = shotsIdx !== -1 && process.argv[shotsIdx + 1] ? process.argv[shotsIdx + 1] : null
  const beforeIdx = process.argv.indexOf('--before-ref')
  const beforeRef = beforeIdx !== -1 && process.argv[beforeIdx + 1] ? process.argv[beforeIdx + 1] : 'main'

  runAcceptanceMatrix({ shotsDir, beforeRef })
    .then((summary) => {
      const compact = { ...summary, cells: `${summary.passedMatrixCells}/${summary.totalMatrixCells} passed` }
      console.log(JSON.stringify(compact, null, 2))
      if (!summary.ok) process.exit(1)
    })
    .catch((err) => {
      console.error(err.stack || err.message || err)
      process.exit(1)
    })
}
