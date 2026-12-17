#!/usr/bin/env node
// verify.mjs — Real headless Google Chrome verification for the Orca MattPocock Deck v0.2
// narrow-pane prototype. Zero dependencies: raw Node http server + raw Node WebSocket + CDP.
//
//   node verify.mjs            # run full matrix (3 widths × 2 themes × N states), write PNGs + JSON
//   node verify.mjs --quick    # only 380-light, no PNGs (smoke)
//
// Gates per cell:
//   consoleErrors / pageErrors / horizontalOverflow / nestedVerticalScrollers /
//   splitButtonGap / targetHeight / splitOverlap / dropdownClamped / onboardingCardHeight /
//   contrastAA / stickyFooterNoBleed

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HEIGHT = 760;
const QUICK = process.argv.includes('--quick');
// --demand-only: skip the full matrix + interactions; run only the New Demand dual-card A/B cells
// (used while iterating on the dual-card layout; the two demand gates still run there).
const DEMAND_ONLY = process.argv.includes('--demand-only');
const WIDTHS = QUICK ? [380] : [320, 380, 460];
const THEMES = QUICK ? ['light'] : ['light', 'dark'];
const SHOTS_DIR = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

// States that get a PNG in the full matrix (4 flows × key cells).
const SHOT_VIEWS = ['onboarding-s1', 'onboarding-s2', 'onboarding-conflict', 'board-quick-dispatch', 'board-dropdown', 'confirm-dispatch', 'new-demand', 'workroute', 'settings-rules'];

// All states measured (every width × theme). Heights of onboarding stages 1–4 are recorded.
const VIEWS = [
  'onboarding-s1', 'onboarding-s2', 'onboarding-s3', 'onboarding-s4', 'onboarding-conflict',
  'board-quick-dispatch', 'board-dropdown', 'confirm-dispatch', 'new-demand', 'workroute', 'settings-rules',
  'map', 'skills', 'settings',
];

// ── Tiny static file server ────────────────────────────────────────────────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };
function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.normalize(path.join(__dirname, urlPath === '/' ? '/index.html' : urlPath));
      if (!file.startsWith(__dirname) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// ── Launch Chrome & locate the DevTools websocket ─────────────────────────────────────────────
function launchChrome() {
  return new Promise((resolve, reject) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-proto-chrome-'));
    const proc = spawn(CHROME, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=380,760',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { proc.stderr.off('data', onData); proc.stdout.off('data', onData); resolve({ proc, wsUrl: m[1], userDataDir }); }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('error', reject);
    setTimeout(() => reject(new Error('Chrome did not report DevTools endpoint in 15s')), 15000);
  });
}

// ── Minimal CDP client over raw WebSocket ──────────────────────────────────────────────────────
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); this.sessionId = null;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`)); else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
      }
    });
  }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
    return new Cdp(ws);
  }
  send(method, params = {}, sessionId = this.sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  close() { this.ws.close(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── In-page measurement script (serialized via toString) ───────────────────────────────────────
function PAGE_MEASURE(opts) {
  const main = document.querySelector('[data-testid="ms-main"]');
  const docEl = document.documentElement;
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, left: r.left, top: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const overlaps = (a, b) => a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5;

  // 1. Horizontal overflow
  const docOverflow = Math.max(0, docEl.scrollWidth - window.innerWidth);
  const mainOverflow = main ? Math.max(0, main.scrollWidth - main.clientWidth) : 0;
  // Also find any element whose box sticks out of the viewport horizontally (excluding fixed layers)
  let overflowers = [];
  if (main) {
    for (const el of main.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > window.innerWidth + 0.5 || r.left < -0.5) {
        // ignore if inside a horizontally clipped ancestor (overflow hidden) and not contributing to scrollWidth
        const cs = getComputedStyle(el);
        overflowers.push(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]} right=${r.right.toFixed(1)}`);
      }
    }
  }

  // 2. Nested vertical scrollers inside .ms-main (excluding .ms-main itself)
  let nested = [];
  if (main) {
    for (const el of main.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const oy = cs.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el !== main) {
        if (el.scrollHeight > el.clientHeight + 2) nested.push(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]} sh=${el.scrollHeight} ch=${el.clientHeight}`);
      }
      // Elements with overflow hidden but real clipped content vertically count as "hidden overflow" (information loss)
      if (oy === 'hidden' && el.scrollHeight > el.clientHeight + 2 && !el.classList.contains('ms-card-title')) {
        // textareas are auto-sized; allow 2px slack only
        nested.push(`HIDDEN ${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]} sh=${el.scrollHeight} ch=${el.clientHeight}`);
      }
    }
  }

  // 3. Split buttons
  const splits = [];
  for (const sp of document.querySelectorAll('[data-testid^="split-"], .ms-split-actions')) {
    const p = sp.querySelector('[data-split-role="primary"], .ms-split-primary');
    const c = sp.querySelector('[data-split-role="caret"], .ms-split-caret');
    if (!p || !c) continue;
    const pr = rectOf(p); const cr = rectOf(c);
    splits.push({ testid: sp.dataset.testid || '(anon)', gap: Math.abs(cr.x - pr.right), h: pr.h, caretH: cr.h, caretW: cr.w, overlap: overlaps(pr, cr), primaryW: pr.w });
  }

  // 4. Dropdown clamp
  const dd = document.querySelector('[data-testid="split-dropdown-menu"]');
  let dropdown = null;
  if (dd) {
    const r = rectOf(dd);
    dropdown = { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.w, h: r.h, clamped: r.x >= 0 && r.right <= window.innerWidth && r.y >= 0 && r.bottom <= window.innerHeight, inner: [window.innerWidth, window.innerHeight] };
  }

  // 5. Onboarding card height
  const ob = document.querySelector('[data-testid="onboarding-card"]');
  const onboarding = ob ? { height: rectOf(ob).h, stage: ob.dataset.stage } : null;

  // 6. Sticky footer seal
  const footer = document.querySelector('[data-testid="sticky-footer"]');
  let stickyFooter = null;
  if (footer && main) {
    const fr = rectOf(footer); const mr = rectOf(main);
    const cs = getComputedStyle(footer);
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return [0,0,0,1]; const p = m[1].split(',').map((s) => parseFloat(s)); return p.length === 3 ? [...p, 1] : p; };
    const [r, g, b, a] = parse(cs.backgroundColor);
    const isVarBg = cs.backgroundColor === getComputedStyle(document.querySelector('.ms-main')).backgroundColor;
    stickyFooter = {
      opaque: a >= 0.999 && !(r === 0 && g === 0 && b === 0 && a === 0),
      borderTop: cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none',
      flushBottom: Math.abs(fr.bottom - (mr.bottom)) <= 0.5,
      flushLeft: Math.abs(fr.left - mr.left) <= 0.5,
      flushRight: Math.abs(fr.right - mr.right) <= 0.5,
      position: cs.position, bg: cs.backgroundColor, sameAsMain: isVarBg,
      // Content directly above footer must not be visible through it: sample by checking footer z-index > content
      z: cs.zIndex,
      footerBottom: fr.bottom, mainBottom: mr.bottom, footerLeft: fr.left, mainLeft: mr.left, footerRight: fr.right, mainRight: mr.right,
    };
  }

  // 7. Contrast (WCAG 2.1) for text/UI elements — canvas-resolved sRGB parsing handles rgb/rgba/color-mix/oklab.
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const parseColor = (c) => {
    if (!c || c === 'transparent') return [0, 0, 0, 0];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const toSrgb = (v) => Math.round(v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) * 255 - 0.055);
  const effectiveBg = (el) => {
    // walk up collecting alpha-composited backgrounds until opaque
    let acc = null;
    let node = el;
    while (node && node !== document) {
      const c = parseColor(getComputedStyle(node).backgroundColor);
      if (c && c[3] > 0) {
        if (!acc) acc = [...c];
        else { // acc over c
          const a = acc[3] + c[3] * (1 - acc[3]);
          acc = [ (acc[0]*acc[3] + c[0]*c[3]*(1-acc[3])) / a, (acc[1]*acc[3] + c[1]*c[3]*(1-acc[3])) / a, (acc[2]*acc[3] + c[2]*c[3]*(1-acc[3])) / a, a ];
        }
        if (acc[3] >= 0.999) break;
      }
      node = node.parentElement;
    }
    if (!acc || acc[3] < 0.999) {
      const base = parseColor(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
      if (!acc) acc = base; else { const a = acc[3]; acc = [ acc[0]*a + base[0]*(1-a), acc[1]*a + base[1]*(1-a), acc[2]*a + base[2]*(1-a), 1 ]; }
    }
    return acc;
  };
  const fgColor = (el) => { const c = parseColor(getComputedStyle(el).color); return c || [0, 0, 0, 1]; };
  const contrast = (el) => {
    const fg = fgColor(el); const bg = effectiveBg(el);
    let f = fg; if (fg[3] < 0.999) { f = [ fg[0]*fg[3] + bg[0]*(1-fg[3]), fg[1]*fg[3] + bg[1]*(1-fg[3]), fg[2]*fg[3] + bg[2]*(1-fg[3]), 1 ]; }
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize); const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    return { ratio: Math.round(ratio(f, bg) * 100) / 100, fg: getComputedStyle(el).color, bg: `rgb(${bg.map(Math.round).join(',')})`, size, min: large ? 3 : 4.5 };
  };

  const samples = [];
  const seen = new Set();
  const sample = (sel, label, kind) => {
    for (const el of document.querySelectorAll(sel)) {
      if (seen.has(el)) continue;
      const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
      // Skip if invisible / opacity disabled
      if (getComputedStyle(el).opacity === '0') continue;
      seen.add(el);
      const txt = (el.textContent || '').trim().slice(0, 24);
      if (!txt && kind !== 'border') continue;
      samples.push({ label, kind, text: txt, ...contrast(el) });
      break; // first instance of each selector is enough
    }
  };
  // Primary text / muted / buttons / badges / links
  sample('.ms-onb-title', 'primary-title', 'text');
  sample('.ms-card-title', 'card-title', 'text');
  sample('.orca-subview-title', 'subview-title', 'text');
  sample('.ms-wr-title', 'wr-title', 'text');
  sample('.ms-backend-name', 'backend-name', 'text');
  sample('.ms-tab.is-active', 'tab-active', 'text');
  sample('.ms-tab:not(.is-active)', 'tab-inactive', 'text');
  sample('.ms-muted', 'muted', 'text');
  sample('.ms-suggest-label', 'suggest-label', 'text');
  sample('.ms-demand-desc', 'demand-desc', 'text');
  sample('.ms-diff-add', 'diff-add', 'text');
  sample('.orca-confirm-desc', 'alert-desc', 'text');
  sample('.ms-callout-success', 'callout-success', 'text');
  sample('.ms-toast-msg', 'toast-msg', 'text');
  sample('.ms-btn.is-primary', 'btn-primary', 'text');
  sample('.ms-btn.is-primary.is-sm', 'btn-primary-sm', 'text');
  sample('.ms-split-caret', 'btn-caret', 'text');
  sample('.ms-btn:not(.is-primary):not(.is-ghost):not(.is-icon):not(.ms-split-caret):not(.is-sm)', 'btn-secondary', 'text');
  sample('.ms-btn.is-sm:not(.is-primary):not(.is-ghost)', 'btn-secondary-sm', 'text');
  sample('.ms-btn.is-ghost', 'btn-ghost', 'text');
  sample('.ms-btn.is-danger', 'btn-danger', 'text');
  sample('.ms-btn.is-danger-solid', 'btn-danger-solid', 'text');
  sample('.ms-btn.is-primary:disabled', 'btn-primary-disabled', 'text');
  sample('.ms-badge.is-success', 'badge-success', 'text');
  sample('.ms-badge.is-warning', 'badge-warning', 'text');
  sample('.ms-badge.is-danger', 'badge-danger', 'text');
  sample('.ms-badge.is-info', 'badge-info', 'text');
  sample('.ms-badge.is-working', 'badge-working', 'text');
  sample('.ms-badge.is-map', 'badge-map', 'text');
  sample('.ms-badge.is-muted', 'badge-muted', 'text');
  sample('.ms-tab-count', 'tab-count', 'text');
  sample('.ms-guide-pill', 'guide-pill', 'text');
  sample('.ms-capsule-score', 'capsule-score', 'text');
  // Command accent: the title-row badge (.ms-demand-cmd) or, when the badge is dropped, the lead chain token
  sample('.ms-demand-cmd, .ms-chain-token.is-lead', 'demand-cmd', 'text');
  sample('.ms-chain-arrow', 'chain-arrow', 'text');
  sample('.ms-wr-warn', 'wr-warn', 'text');
  sample('.ms-placeholder-banner', 'placeholder-banner', 'text');
  sample('.ms-lang-btn:not(.is-active)', 'lang-inactive', 'text');
  sample('.ms-demand-chain', 'demand-chain', 'text');
  sample('.ms-check-label', 'check-label', 'text');
  sample('.ms-diff-paths', 'diff-paths', 'text');
  sample('.ms-target-chip', 'target-chip', 'text');
  sample('.ms-ws-chip', 'ws-chip', 'text');
  sample('.ms-decision-card dt', 'decision-dt', 'text');
  sample('.ms-decision-card dd', 'decision-dd', 'text');
  sample('.ms-dropdown-item', 'dropdown-item', 'text');
  sample('.ms-radio-card.is-selected', 'radio-selected', 'text');
  sample('.ms-textarea', 'textarea', 'text');

  // Interactive UI control borders (WCAG 2.1 SC 1.4.11 >= 3.0:1)
  const borderSamples = [];
  const borderOf = (sel, label, edge = 'top') => {
    const el = document.querySelector(sel); if (!el) return;
    const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return;
    const cs = getComputedStyle(el);
    const bcStr = edge === 'bottom' ? cs.borderBottomColor : cs.borderTopColor;
    const bc = parseColor(bcStr); if (!bc || bc[3] === 0) return;
    const bg = effectiveBg(el.parentElement || el);
    let f = bc; if (bc[3] < 0.999) f = [ bc[0]*bc[3] + bg[0]*(1-bc[3]), bc[1]*bc[3] + bg[1]*(1-bc[3]), bc[2]*bc[3] + bg[2]*(1-bc[3]), 1 ];
    borderSamples.push({ label, ratio: Math.round(ratio(f, bg) * 100) / 100, min: 3, border: bcStr, bg: `rgb(${bg.map(Math.round).join(',')})` });
  };
  borderOf('.ms-textarea', 'textarea-border');
  borderOf('.ms-badge.is-muted', 'badge-muted-border');
  borderOf('.ms-btn:not(.is-primary):not(.is-ghost):not(.is-icon):not(.is-sm):not(.ms-split-caret)', 'btn-secondary-border');
  borderOf('.ms-btn.is-sm:not(.is-primary):not(.is-ghost)', 'btn-sm-border');
  borderOf('.ms-split-caret', 'caret-border');
  borderOf('.ms-backend-card', 'backend-card-border');
  borderOf('.ms-demand-card', 'demand-card-border');
  borderOf('.ms-capsule-wrap', 'capsule-border');
  borderOf('.ms-radio-card.is-selected', 'radio-selected-border');
  borderOf('.ms-tab.is-active', 'tab-active-underline', 'bottom');
  borderOf('.ms-target-chip', 'chip-border');

  // ── New Demand dual-card integrity ──────────────────────────────────────────────────────────
  // A title / chain token is "one line" when the Range over its contents yields client rects on a single top.
  const lineTops = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return [...rg.getClientRects()].map((r) => Math.round(r.top)); };
  const measureCtx = document.createElement('canvas').getContext('2d');
  const demandTitles = [...document.querySelectorAll('.ms-demand-name')].map((el) => ({ text: el.textContent, lines: new Set(lineTops(el)).size, w: Math.round(el.getBoundingClientRect().width * 10) / 10 }));
  // Each chain token must be one unbroken inline box as wide as its own single-line text (no mid-token wrap like "/to-" | "spec").
  const demandChain = [...document.querySelectorAll('.ms-demand-chain')].map((ch) => ({
    text: ch.textContent,
    lines: new Set(lineTops(ch)).size,
    tokens: [...ch.querySelectorAll('.ms-chain-token')].map((t) => {
      const r = t.getBoundingClientRect();
      const cs = getComputedStyle(t);
      measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const tw = measureCtx.measureText(t.textContent).width;
      return { text: t.textContent, w: Math.round(r.width * 10) / 10, textW: Math.round(tw * 10) / 10, rects: lineTops(t).length };
    }),
  }));

  return {
    inner: [window.innerWidth, window.innerHeight],
    docOverflow, mainOverflow, overflowers: overflowers.slice(0, 8), nested,
    splits, dropdown, onboarding, stickyFooter,
    contrast: samples, borders: borderSamples,
    demandTitles, demandChain,
    demandGridCols: (() => { const g = document.querySelector('[data-testid="demand-dual-grid"]'); return g ? getComputedStyle(g).gridTemplateColumns : null; })(),
    demandCardHeights: [...document.querySelectorAll('.ms-demand-card')].map((c) => Math.round(c.getBoundingClientRect().height)),
    wrRowCount: document.querySelectorAll('.ms-wr-row').length,
    wrRowHeights: [...document.querySelectorAll('.ms-wr-row')].map((c) => Math.round(c.getBoundingClientRect().height)),
    capsuleCount: document.querySelectorAll('.ms-capsule-wrap').length,
    capsuleRows: (() => { const cs = [...document.querySelectorAll('.ms-capsule-wrap')]; const tops = new Set(cs.map((c) => Math.round(c.getBoundingClientRect().top))); return tops.size; })(),
    primaryCopyWidths: [...document.querySelectorAll('.ms-split-primary')].map((b) => Math.round(b.getBoundingClientRect().width)),
    mainScroll: main ? { sh: main.scrollHeight, ch: main.clientHeight } : null,
  };
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const { server, port } = await serve();
  const { proc, wsUrl, userDataDir } = await launchChrome();
  const cdp = await Cdp.connect(wsUrl);
  const results = [];
  const consoleLog = [];
  let pass = 0; let fail = 0; const failures = [];

  const { targetInfos } = await cdp.send('Target.getTargets');
  const page = targetInfos.find((t) => t.type === 'page');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  cdp.sessionId = sessionId;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable', {});
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  let errors = [];
  cdp.on('Runtime.consoleAPICalled', (p, sid) => { if (sid !== sessionId) return; if (p.type === 'error' || p.type === 'warning') errors.push(`console.${p.type}: ${p.args.map((a) => a.value ?? a.description ?? '').join(' ')}`); });
  cdp.on('Runtime.exceptionThrown', (p, sid) => { if (sid !== sessionId) return; errors.push(`exception: ${p.exceptionDetails.text} ${p.exceptionDetails.exception?.description || ''}`); });
  cdp.on('Log.entryAdded', (p, sid) => { if (sid !== sessionId) return; if (p.entry.level === 'error') errors.push(`log: ${p.entry.text} ${p.entry.url || ''}`); });
  await cdp.send('Log.enable');

  const measure = async () => {
    const r = await cdp.send('Runtime.evaluate', { expression: `(${PAGE_MEASURE.toString()})()`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('measure failed: ' + r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };

  const navigate = async (url) => {
    errors = [];
    const loaded = new Promise((res) => cdp.on('Page.loadEventFired', (p, sid) => { if (sid === sessionId) res(); }));
    await cdp.send('Page.navigate', { url });
    await loaded;
    await sleep(120);
  };

  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
    const file = path.join(SHOTS_DIR, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };

  const check = (cell, gate, ok, detail) => {
    if (ok) pass++; else { fail++; failures.push({ cell, gate, detail }); }
    return { gate, ok, detail };
  };

  // New Demand dual-card gates (errata 2026-12-14, long lead command /grill-with-docs):
  //   (a) demandTitleSingleLine — both card titles render on exactly one line (asserted at every width; the 320 px
  //       stacked cards are full-width so they must pass too; the rule is "single-line at >= 360 px");
  //   (b) demandChainNoMidTokenBreak — every chain token is one client rect and its box is as wide as its own
  //       single-line text (±1.5 px), i.e. the chain wraps only at arrow boundaries, never inside a token.
  const demandGates = (cell, m, width) => {
    const out = [];
    const badTitles = m.demandTitles.filter((t) => t.lines !== 1);
    out.push(check(cell, 'demandTitleSingleLine', m.demandTitles.length === 2 && badTitles.length === 0, { width, titles: m.demandTitles, cols: m.demandGridCols, heights: m.demandCardHeights }));
    const broken = m.demandChain.flatMap((c) => c.tokens.filter((t) => !(t.rects === 1 && Math.abs(t.w - t.textW) <= 1.5)).map((t) => ({ ...t, chain: c.text })));
    const tokenized = m.demandChain.length === 2 && m.demandChain.every((c) => c.tokens.length >= 2);
    out.push(check(cell, 'demandChainNoMidTokenBreak', tokenized && broken.length === 0, { width, chains: m.demandChain }));
    return out;
  };

  for (const width of DEMAND_ONLY ? [] : WIDTHS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    for (const theme of THEMES) {
      for (const view of VIEWS) {
        const cell = `${width}-${theme}-${view}`;
        await navigate(`http://127.0.0.1:${port}/index.html?theme=${theme}&view=${view}`);
        const m = await measure();
        const gates = [];
        gates.push(check(cell, 'consoleErrors', errors.filter((e) => !e.startsWith('console.warning')).length === 0, errors));
        gates.push(check(cell, 'horizontalOverflow', m.docOverflow === 0 && m.mainOverflow === 0, { docOverflow: m.docOverflow, mainOverflow: m.mainOverflow, overflowers: m.overflowers }));
        gates.push(check(cell, 'nestedVerticalScrollers', m.nested.length === 0, m.nested));
        if (m.splits.length) {
          const bad = m.splits.filter((s) => !(s.gap >= 4 && s.h >= 28 && s.caretH >= 28 && !s.overlap));
          gates.push(check(cell, 'splitButton', bad.length === 0, bad.length ? bad : m.splits.map((s) => ({ gap: s.gap, h: s.h, w: s.primaryW }))));
        }
        if (view === 'board-dropdown') {
          gates.push(check(cell, 'dropdownClamped', Boolean(m.dropdown && m.dropdown.clamped), m.dropdown));
        }
        if (m.onboarding) {
          const maxH = view === 'onboarding-conflict' ? 420 : (width >= 380 ? 220 : 250);
          const ok = m.onboarding.height >= 110 && m.onboarding.height <= maxH + 1;
          gates.push(check(cell, 'onboardingCardHeight', ok, m.onboarding));
        }
        const badC = m.contrast.filter((s) => s.ratio < s.min);
        const badB = m.borders.filter((s) => s.ratio < s.min);
        gates.push(check(cell, 'contrastAA', badC.length === 0 && badB.length === 0, [...badC, ...badB]));
        if (view === 'confirm-dispatch' || view === 'new-demand') {
          const sf = m.stickyFooter;
          let scrolledOk = true;
          let scrolledInfo = null;
          if (view === 'confirm-dispatch') {
            // Expand prompt so .ms-main genuinely overflows, scroll mid-way, and verify opaque sticky footer pins flush with zero bleed
            scrolledInfo = (await cdp.send('Runtime.evaluate', {
              expression: `(() => {
                const ta = document.querySelector('[data-testid="confirm-prompt-textarea"]');
                if (ta) {
                  ta.value = ta.value + '\\n' + Array.from({ length: 12 }, (_, i) => (i + 5) + '. 验证滚动期间底部 Sticky 操作栏不透明贴底且无透字。').join('\\n');
                  ta.dispatchEvent(new Event('input', { bubbles: true }));
                }
                const main = document.querySelector('[data-testid="ms-main"]');
                const footer = document.querySelector('[data-testid="sticky-footer"]');
                const scrollable = main.scrollHeight > main.clientHeight + 40;
                main.scrollTop = Math.min(100, main.scrollHeight - main.clientHeight);
                const fr = footer.getBoundingClientRect();
                const mr = main.getBoundingClientRect();
                const hit = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2);
                const occluded = Boolean(hit && (hit === footer || footer.contains(hit)));
                const taNested = ta ? (ta.scrollHeight > ta.clientHeight + 2) : false;
                return { scrollable, scrollTop: main.scrollTop, sh: main.scrollHeight, ch: main.clientHeight, flushBottom: Math.abs(fr.bottom - mr.bottom) <= 0.5, occluded, taNested };
              })()`,
              returnByValue: true,
            })).result.value;
            scrolledOk = Boolean(scrolledInfo && scrolledInfo.scrollable && scrolledInfo.scrollTop > 0 && scrolledInfo.flushBottom && scrolledInfo.occluded && !scrolledInfo.taNested);
          }
          const ok = sf && sf.opaque && sf.borderTop && sf.flushBottom && sf.flushLeft && sf.flushRight && sf.position === 'sticky' && scrolledOk;
          gates.push(check(cell, 'stickyFooterNoBleed', Boolean(ok), { ...sf, scrolledInfo }));
        }
        if (view === 'new-demand') gates.push(...demandGates(cell, m, width));
        results.push({ cell, gates, m: { onboarding: m.onboarding, demandGridCols: m.demandGridCols, demandCardHeights: m.demandCardHeights, wrRowHeights: m.wrRowHeights, capsuleRows: m.capsuleRows, primaryCopyWidths: m.primaryCopyWidths, mainScroll: m.mainScroll, contrast: view === 'settings-rules' || view === 'board-quick-dispatch' ? m.contrast : undefined, borders: m.borders } });
        if (!QUICK && SHOT_VIEWS.includes(view) && ((width === 320) || (width === 380 && theme === 'light') || (width === 460 && theme === 'dark'))) {
          results[results.length - 1].shot = await shot(`${width}-${theme}-${view}`);
        }
      }
    }
  }

  // Extra: New Demand dual-card A/B cells — 320 both forced layouts (both themes) for the stacking decision,
  // plus 380-dark / 460-light / 460-dark auto cells so every width can be eyeballed in both themes.
  // Every A/B cell also runs the two demand gates and a horizontal-overflow check.
  const demandAB = [];
  if (!QUICK) {
    const abRecord = async (width, theme, layout, url, shotName) => {
      await navigate(url);
      const m = await measure();
      const cell = `${width}-${theme}-new-demand-${layout}`;
      const gates = demandGates(cell, m, width);
      gates.push(check(cell, 'horizontalOverflow', m.docOverflow === 0 && m.mainOverflow === 0, { docOverflow: m.docOverflow, mainOverflow: m.mainOverflow }));
      demandAB.push({ layout, theme, width, cols: m.demandGridCols, cardHeights: m.demandCardHeights, overflow: m.docOverflow + m.mainOverflow, nested: m.nested, titles: m.demandTitles, chain: m.demandChain, contrast: m.contrast.filter((s) => ['demand-cmd', 'chain-arrow', 'demand-chain', 'demand-desc'].includes(s.label)), gates });
      if (shotName) await shot(shotName);
    };
    for (const layout of ['side-by-side', 'stacked']) {
      for (const theme of ['light', 'dark']) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
        await abRecord(320, theme, layout, `http://127.0.0.1:${port}/index.html?theme=${theme}&view=new-demand&demandLayout=${layout}`, theme === 'light' ? `320-light-new-demand-${layout}` : null);
      }
    }
    for (const [w, theme] of [[380, 'dark'], [460, 'light'], [460, 'dark']]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
      await abRecord(w, theme, 'auto', `http://127.0.0.1:${port}/index.html?theme=${theme}&view=new-demand`, `${w}-${theme}-new-demand`);
    }
    // 380 forced stacked for reference (what it would look like if stacked everywhere)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 380, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await abRecord(380, 'light', 'stacked', `http://127.0.0.1:${port}/index.html?theme=light&view=new-demand&demandLayout=stacked`, null);
  }

  // Interaction assertions (380-light): Quick Dispatch toast, working-terminal persistent toast, dropdown item → Confirm Dispatch, dismiss pill, resume.
  const interactions = [];
  if (!QUICK && !DEMAND_ONLY) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 380, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    const click = async (sel) => {
      const r = await cdp.send('Runtime.evaluate', { expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({block:'center'}); const b = el.getBoundingClientRect(); return { x: b.x + b.width/2, y: b.y + b.height/2 }; })()`, returnByValue: true });
      const p = r.result.value; if (!p) throw new Error('no element ' + sel);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await sleep(60);
    };
    const toastState = async () => (await cdp.send('Runtime.evaluate', { expression: `(() => { const t = document.querySelector('[data-testid="deck-toast"]'); return t ? { tone: t.dataset.tone, persist: t.dataset.persist, text: t.textContent.trim(), actions: [...t.querySelectorAll('.ms-toast-actions button')].map(b => b.textContent) } : null; })()`, returnByValue: true })).result.value;

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=board-dropdown`);
    await click('[data-testid="ticket-primary-42"]');
    let t = await toastState();
    interactions.push(check('interactions', 'quickDispatchSuccessToast', Boolean(t && t.tone === 'success' && t.persist === 'false' && t.text.includes('已快发至 claude 终端并切焦')), t));
    await sleep(3700);
    t = await toastState();
    interactions.push(check('interactions', 'quickDispatchToastAutoDismiss3.5s', t === null, t));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=board-quick-dispatch`);
    await click('[data-testid="ticket-primary-45"]');
    t = await toastState();
    interactions.push(check('interactions', 'workingTerminalPersistentToast', Boolean(t && t.tone === 'warning' && t.persist === 'true' && t.actions.includes('另开终端派发') && t.actions.includes('新建 Ticket Worktree')), t));
    await sleep(3700);
    t = await toastState();
    interactions.push(check('interactions', 'workingToastStillVisibleAfter3.5s', t !== null, t));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=board-dropdown`);
    await click('[data-testid="split-dropdown-menu"] .ms-dropdown-item:nth-child(2)');
    let st = (await cdp.send('Runtime.evaluate', { expression: `window.__proto.getState()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'dropdownEditThenSendOpensConfirmDispatch', st.subview === 'confirm-dispatch', st));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=board-quick-dispatch`);
    await click('[data-testid="ticket-primary-47"]');
    st = (await cdp.send('Runtime.evaluate', { expression: `window.__proto.getState()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'placeholderTicketOpensConfirmDispatch', st.subview === 'confirm-dispatch', st));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=onboarding-s1`);
    await click('[data-testid="onb-dismiss-btn"]');
    st = (await cdp.send('Runtime.evaluate', { expression: `window.__proto.getState()`, returnByValue: true })).result.value;
    const pill = (await cdp.send('Runtime.evaluate', { expression: `(() => { const p = document.querySelector('[data-testid="topbar-guide-pill"]'); return p ? { text: p.textContent.trim(), h: p.getBoundingClientRect().height, bg: getComputedStyle(p).backgroundColor, color: getComputedStyle(p).color } : null; })()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'dismissShowsAmberGuidePill', st.dismissed === true && Boolean(pill && pill.text === '引导 0/4'), { st, pill }));
    await click('[data-testid="topbar-guide-pill"]');
    st = (await cdp.send('Runtime.evaluate', { expression: `window.__proto.getState()`, returnByValue: true })).result.value;
    const obAgain = (await cdp.send('Runtime.evaluate', { expression: `!!document.querySelector('[data-testid="onboarding-card"]')`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'guidePillReopensOnboardingCard', st.dismissed === false && obAgain, st));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=onboarding-s1`);
    await click('[data-testid="onb-install-all-btn"]');
    const post = (await cdp.send('Runtime.evaluate', { expression: `(() => { const p = document.querySelector('[data-testid="onb-post-install"]'); return p ? { text: p.textContent.trim().slice(0, 40), hasNewSession: !!p.querySelector('[data-testid="onb-new-session-btn"]') } : null; })()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'oneClickInstallShowsPostInstallCallout', Boolean(post && post.hasNewSession && post.text.startsWith('已安装 27 个技能')), post));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=workroute`);
    await click('[data-testid="wr-resume-wr-39"]');
    t = await toastState();
    interactions.push(check('interactions', 'resumeSessionTriggersAgentResumeToast', Boolean(t && t.text.includes('agent.resume')), t));
    await click('[data-testid="wr-row-wr-42"]');
    t = await toastState();
    interactions.push(check('interactions', 'liveRowClickTerminalFocusToast', Boolean(t && t.text.includes('terminal.focus')), t));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=settings`);
    await click('[data-testid="rules-apply-btn"]');
    const rules = (await cdp.send('Runtime.evaluate', { expression: `(() => ({ status: document.querySelector('[data-testid="rules-status-badge"]').textContent.trim(), preview: !!document.querySelector('[data-testid="rules-diff-preview"]'), text: document.querySelector('[data-testid="rules-diff-preview"]')?.textContent || '' }))()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'explicitRuleOptInPreviewApply', rules.status === '已启用 (v1)' && rules.preview && rules.text.includes('<!-- orca-mattpocock-deck:rules:start v1 -->') && rules.text.includes('deck_issue_report') && rules.text.includes('originalWords') && rules.text.includes('backtick'), { status: rules.status, len: rules.text.length }));
    await click('[data-testid="rules-remove-btn"]');
    const rm = (await cdp.send('Runtime.evaluate', { expression: `(() => { const d = document.querySelector('[data-testid="rules-remove-confirm"]'); return d ? { role: d.getAttribute('role'), buttons: [...d.querySelectorAll('button')].map(b => b.textContent) } : null; })()`, returnByValue: true })).result.value;
    interactions.push(check('interactions', 'explicitRuleOptInUndoAlertdialog', Boolean(rm && rm.role === 'alertdialog' && rm.buttons.includes('删除空白 AGENTS.md') && rm.buttons.includes('保留空文件')), rm));

    await navigate(`http://127.0.0.1:${port}/index.html?theme=light&view=new-demand`);
    await click('[data-testid="demand-card-implement"]');
    const nd = (await cdp.send('Runtime.evaluate', { expression: `(() => ({ sel: document.querySelector('[data-testid="demand-card-implement"]').getAttribute('aria-checked'), cta: document.querySelector('[data-testid="demand-dispatch-btn"]').textContent }))()`, returnByValue: true })).result.value;
    await click('[data-testid="demand-dispatch-btn"]');
    t = await toastState();
    interactions.push(check('interactions', 'newDemandImplementFlowDispatch', nd.sel === 'true' && nd.cta.includes('实施') && Boolean(t && t.text.includes('/grill-with-docs')), { nd, t }));
    results.push({ cell: 'interactions', gates: interactions });
  }

  cdp.close(); proc.kill('SIGKILL'); server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}

  const summary = { pass, fail, cells: WIDTHS.length * THEMES.length * VIEWS.length, shots: fs.readdirSync(SHOTS_DIR).filter((f) => f.endsWith('.png')).sort(), demandAB, failures, results };
  fs.writeFileSync(path.join(__dirname, 'verify-results.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${QUICK ? 'QUICK ' : ''}MATRIX ${WIDTHS.length}×${THEMES.length}×${VIEWS.length} cells · gates PASS ${pass} / FAIL ${fail}`);
  for (const f of failures) console.log(`  ✗ ${f.cell} · ${f.gate} · ${JSON.stringify(f.detail).slice(0, 600)}`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(2); });
