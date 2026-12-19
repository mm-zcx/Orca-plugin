#!/usr/bin/env node
// Computed-style measurement of the shell and generic controls (map #39, shell-controls review).
// Boots the real panel in the ego-browser runtime exactly like baseline-shots.mjs (same fake host, gateway and
// core), then reads getComputedStyle() for a fixed list of control selectors at width 380, once per theme.
// Output: <MPD_BASELINE_DIR>/measure/computed.json. Nothing here talks to the real Orca app.
//
//   MPD_BASELINE_DIR=/tmp/orca-deck-ui/shell-controls node packages/mattpocock-deck/tests/measure-controls.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

process.env.MPD_BASELINE_NO_MAIN = '1';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const { buildHarness, FAKE_ORCA_SOURCE, ORCA_THEME_VARS, FRAME_LIMIT_BYTES, FREEZE_CSS } = await import(`${HERE}/baseline-shots.mjs`);

const BASE = process.env.MPD_BASELINE_DIR || '/tmp/orca-deck-ui/shell-controls';
const WIDTH = Number(process.env.MPD_MEASURE_WIDTH) || 380;
const HEIGHT = 760;
const LOCALE = 'zh';

// Runs inside `ego-browser nodejs`.
async function driver() {
  const C = CONFIG;
  const out = { width: C.width, themes: {}, notes: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const task = await taskSpace(C.spaceName);
  const page = (await task.pages())[0];
  const ev = (fn, arg) => (arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg));
  const present = (sel) => ev((s) => Boolean(document.querySelector(s)), sel);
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
  const click = async (selector) => { await page.click(selector, { label: selector }); await settle(300, 60); };
  const setTheme = async (theme) => { await ev((next) => window.__orcaHost.setTheme(next), theme); await sleep(200); };
  const ensureTab = async (id) => {
    if (!(await ev((t) => Boolean(document.querySelector(`[data-tab-id="${t}"][aria-selected="true"]`)), id))) await click(`[data-tab-id="${id}"]`);
    await waitAttached(`[data-tab-id="${id}"][aria-selected="true"]`);
    await settle(300, 60);
  };
  const noticeControl = async (payload) => fetch(`${C.baseUrl}/__harness/notice`, { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json());
  // UI-fit 4-A3: the gateway gate (fail / clear a named RPC route) stages the real error paths for the Callout probe.
  const gate = async (payload) => fetch(`${C.baseUrl}/__harness/gate`, { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json());
  const onboardingControl = async (payload) => fetch(`${C.baseUrl}/__harness/onboarding`, { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json());
  const dismissToasts = async () => {
    for (let i = 0; i < 6; i += 1) {
      const left = await ev(() => { document.querySelectorAll('[data-testid="shell-toast-dismiss"], [data-testid="orca-notice-dismiss"]').forEach((b) => b.click()); return document.querySelectorAll('[data-testid="shell-toast"], [data-testid="orca-notice-toast"]').length; });
      if (!left) return;
      await sleep(200);
    }
  };
  const PROPS = ['height', 'width', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-width', 'border-top-style', 'border-top-color', 'border-bottom-width', 'border-bottom-color', 'border-left-width', 'border-left-color', 'border-radius', 'font-size', 'font-weight', 'line-height', 'font-family', 'color', 'background-color', 'box-shadow', 'outline-style', 'outline-width', 'outline-color', 'outline-offset', 'gap', 'transition-duration', 'transition-timing-function', 'letter-spacing', 'opacity'];
  // spec: { name, selector, index?, all?, parent?, pseudo? }
  const measure = (spec) => ev(({ spec, props }) => {
    const describe = (el, pseudo) => {
      const cs = getComputedStyle(el, pseudo || null);
      const r = el.getBoundingClientRect();
      const o = { rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) } };
      for (const p of props) o[p] = cs.getPropertyValue(p);
      o.text = (el.textContent || '').trim().slice(0, 40);
      o.tag = el.tagName.toLowerCase();
      o.class = typeof el.className === 'string' ? el.className : '';
      return o;
    };
    let nodes;
    try { nodes = Array.from(document.querySelectorAll(spec.selector)); } catch (e) { return { error: `bad selector: ${e.message}` }; }
    if (!nodes.length) return { missing: true };
    if (spec.all) return nodes.slice(0, 8).map((n) => describe(n, spec.pseudo));
    const el = nodes[spec.index ?? 0];
    const result = describe(el, spec.pseudo);
    if (spec.child) { const c = el.querySelector(spec.child); if (c) result.child = describe(c); }
    if (spec.svg) { const s = el.querySelector('svg'); if (s) { result.svg = describe(s); result.svgStroke = getComputedStyle(s).strokeWidth; result.svgViewBox = s.getAttribute('viewBox'); } }
    return result;
  }, { spec, props: PROPS });

  const TOPBAR = [
    { name: 'topbar', selector: '.ms-topbar' },
    { name: 'ws-select', selector: 'select.ms-ws-select' },
    { name: 'follow-toggle', selector: '[data-testid="follow-toggle"]' },
    { name: 'guide-pill', selector: '[data-testid="onboarding-guide-pill"]', child: '.ms-guide-dot' },
    { name: 'sync-badge', selector: '[data-testid="sync-status-badge"]', child: '.ms-sync-dot' },
    { name: 'refresh-btn', selector: '[data-testid="refresh-btn"]' },
    { name: 'quick-skill-trigger', selector: '[data-testid="quick-skill-trigger-btn"]' },
    { name: 'prefs-btn', selector: '[data-testid="prefs-popover-btn"]', svg: true },
    { name: 'tabbar', selector: '.ms-tabbar' },
    { name: 'tab', selector: '.ms-tab', index: 1 },
    { name: 'tab-active', selector: '.ms-tab.is-active' },
    { name: 'tab-count', selector: '.ms-tab-count' },
    { name: 'topbar-more-trigger', selector: '[data-testid="topbar-more-trigger"]' },
    { name: 'topbar-btns', selector: '.ms-topbar .ms-btn', all: true },
  ];
  const LIST = [
    { name: 'search-input', selector: 'input.ms-board-search-input' },
    { name: 'segmented-group', selector: '.ms-board-filters .ms-segmented-group' },
    { name: 'seg-btn', selector: '.ms-board-filters .ms-seg-btn', index: 0 },
    { name: 'seg-btn-active', selector: '.ms-board-filters .ms-seg-btn.is-active' },
    { name: 'btn-primary', selector: '[data-testid="new-demand-toggle-btn"]' },
    // C1 (#50 3-20a): the button row is gone; the secondary is the palette icon button, the caret is the split's second segment.
    { name: 'btn-secondary', selector: '.ms-board-chip-rail .ms-btn.is-icon', index: 0 },
    { name: 'btn-ghost', selector: '.ms-board-new-split .ms-split-caret', index: 0 },
    { name: 'toolbar-split-primary', selector: '.ms-board-new-split .ms-split-primary', index: 0 },
    { name: 'chip-rail', selector: '.ms-board-chip-track', index: 0 },
    { name: 'capsule-chip', selector: '.ms-board-quick-group .ms-capsule-chip', index: 0 },
    { name: 'capsule-chip-active', selector: '.ms-board-quick-group .ms-capsule-chip.is-active' },
    { name: 'pixel-chip', selector: '.ms-board-label-chip', index: 0 },
    { name: 'pixel-chip-active', selector: '.ms-board-label-chip.is-active' },
    { name: 'scope-select', selector: '.ms-board-scope-select' },
    { name: 'ticket-card', selector: '[data-testid^="ticket-card-"]', index: 0 },
    { name: 'ticket-cards-all', selector: '[data-testid^="ticket-card-"]', all: true },
    { name: 'btn-outline', selector: '.ms-board-filter-actions .ms-btn.is-outline' },
    { name: 'btn-sm', selector: '.ms-btn.is-sm' },
    { name: 'card-more-menu', selector: '[data-testid^="ticket-card-"] .ms-more-menu', index: 0 },
    { name: 'ticket-card-title', selector: '[data-testid^="ticket-card-"] .ms-pixel-card-title', index: 0 },
    { name: 'pixel-badge', selector: '[data-testid^="ticket-card-"] .ms-pixel-badge', index: 0 },
    { name: 'split-primary', selector: '[data-testid^="ticket-card-"] .ms-split-primary', index: 0 },
    { name: 'split-caret', selector: '[data-testid^="ticket-card-"] .ms-split-caret', index: 0 },
    { name: 'more-trigger', selector: '[data-testid^="ticket-card-"] .ms-more-trigger', index: 0 },
    { name: 'main', selector: '.ms-main' },
    { name: 'root', selector: '.ms-shell-root' },
  ];
  const SETTINGS = [
    { name: 'subtab-bar', selector: '.ms-subtab-bar' },
    { name: 'subtab', selector: '.ms-subtab', index: 0 },
    { name: 'subtab-active', selector: '.ms-subtab.is-active' },
  ];
  const WORKROUTE = [
    // 3-22a：WorkRoute 子页签改为 segmented（.ms-seg-btn），按 testid 取
    { name: 'wr-subtab-primary', selector: '[data-testid="workroute-tab-tickets"]' },
    { name: 'wr-subtab-other', selector: '[data-testid="workroute-tab-orchestration"]' },
    { name: 'wr-pill', selector: '.ms-wr-pill', all: true },
    { name: 'wr-row', selector: '.ms-wr-row', index: 0 },
    { name: 'wr-row-title', selector: '.ms-wr-title', index: 0 },
    { name: 'wr-row-key', selector: '.ms-wr-key', index: 0 },
    { name: 'wr-row-meta', selector: '.ms-wr-meta', index: 0 },
    { name: 'wr-presence', selector: '.ms-wr-presence', index: 0 },
    { name: 'wr-sessions', selector: '.ms-wr-sessions', index: 0 },
  ];
  const run = async (list, bag) => { for (const spec of list) bag[spec.name] = await measure(spec); };
  let STEP = 'boot';
  const phase = async (name, fn) => {
    STEP = name;
    try { return await fn(); } catch (err) { out.notes.push(`${name}: ${String(err && err.message ? err.message : err).split('\n')[0]}`); return null; }
    finally { await fs.writeFile(C.outFile, JSON.stringify(out, null, 2)).catch(() => {}); }
  };

  try {
    await phase('viewport+inject+goto', async () => {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: C.width, height: C.height, deviceScaleFactor: 1, mobile: false });
      await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: 'none' }).catch(() => {});
      await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: C.fakeSource.replace('__INITIAL_THEME__', 'light') });
      await page.goto(`${C.baseUrl}/panel/index.html`, { timeout: 30000 });
    });
    await phase('boot-wait', async () => {
      await page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
      await fetch(`${C.baseUrl}/__harness/onboarding`, { method: 'POST', body: JSON.stringify({ action: 'setIpcReady', ready: true }) });
      await page.waitForFunction(() => !document.querySelector('[data-testid="onboarding-card"]'), undefined, { timeout: 15000 }).catch(() => {});
      await settle();
      await dismissToasts();
    });
    if (out.notes.length) throw new Error(`boot failed: ${out.notes.join(' | ')}`);

    for (const theme of C.themes) {
      const bag = {};
      out.themes[theme] = bag;
      await phase(`${theme}:theme`, () => setTheme(theme));
      await phase(`${theme}:topbar`, async () => { await ensureTab('board'); await run(TOPBAR, bag); });
      await phase(`${theme}:list`, async () => { await ensureTab('board'); await run(LIST, bag); });
      await phase(`${theme}:prefs-popover`, async () => {
        if (!(await present('[data-testid="prefs-popover"]'))) await click('[data-testid="prefs-popover-btn"]');
        bag['prefs-popover'] = await measure({ selector: '[data-testid="prefs-popover"]' });
        bag['prefs-popover-title'] = await measure({ selector: '.ms-prefs-popover-title' });
        bag['prefs-popover-btn-item'] = await measure({ selector: '[data-testid="prefs-popover"] .ms-btn', index: 0 });
        bag['prefs-popover-ghost'] = await measure({ selector: '[data-testid="prefs-open-settings-btn"]' });
        await click('[data-testid="prefs-popover-btn"]');
      });
      await phase(`${theme}:dropdown-menu`, async () => {
        await click('[data-testid="ticket-action-caret-' + C.bugKey + '"]');
        bag['dropdown-menu'] = await measure({ selector: '.ms-dropdown-menu' });
        bag['dropdown-item'] = await measure({ selector: '.ms-dropdown-item', index: 0 });
        bag['dropdown-items-all'] = await measure({ selector: '.ms-dropdown-item', all: true });
        bag['dropdown-sep'] = await measure({ selector: '.ms-dropdown-sep' });
        bag['dropdown-check'] = await measure({ selector: '.ms-dropdown-check' });
      });
      await phase(`${theme}:confirm-dispatch`, async () => {
        await click('[data-testid="ticket-action-caret-' + C.bugKey + '-confirm"]');
        await waitAttached('[data-testid="orca-delivery-modal"][data-orca-step="confirm"]');
        await settle(300, 60);
        bag['confirm-modal'] = await measure({ selector: '[data-testid="orca-delivery-modal"]' });
        bag['confirm-header'] = await measure({ selector: '.orca-subview-header' });
        bag['confirm-title'] = await measure({ selector: '.orca-subview-title' });
        bag['confirm-back'] = await measure({ selector: '.orca-subview-back' });
        bag['confirm-actions'] = await measure({ selector: '.orca-subview-actions' });
        bag['confirm-actions-btns'] = await measure({ selector: '.orca-subview-actions .ms-btn', all: true });
        bag['confirm-highlight-input'] = await measure({ selector: '.orca-highlight-input' });
        bag['confirm-choice'] = await measure({ selector: '.orca-choice', index: 0 });
        bag['confirm-choice-selected'] = await measure({ selector: '.orca-choice.is-selected' });
        bag['confirm-input'] = await measure({ selector: '.orca-input' });
        bag['confirm-field-label'] = await measure({ selector: '.orca-field-label' });
        bag['confirm-check'] = await measure({ selector: '.orca-check input[type="checkbox"]' });
        await click('[data-testid="orca-delivery-cancel"]');
        await page.waitForSelector('[data-testid="orca-delivery-modal"]', { state: 'detached', timeout: 8000 });
      });
      await phase(`${theme}:quick-skill-float`, async () => {
        await fetch(`${C.baseUrl}/__harness/workroute`, { method: 'POST', body: JSON.stringify({ action: 'commandRunSkill' }) });
        await waitAttached('[data-testid="quick-skill-float"]');
        await settle(300, 60);
        bag['qs-float'] = await measure({ selector: '[data-testid="quick-skill-float"]' });
        bag['qs-header'] = await measure({ selector: '.ms-quick-skill-header' });
        bag['qs-title'] = await measure({ selector: '.ms-quick-skill-title' });
        bag['qs-input'] = await measure({ selector: '[data-testid="quick-skill-filter-input"]' });
        bag['qs-item'] = await measure({ selector: '.ms-quick-skill-item', index: 0 });
        bag['qs-cmd'] = await measure({ selector: '.ms-quick-skill-cmd', index: 0 });
        bag['qs-close'] = await measure({ selector: '[data-testid="quick-skill-close-btn"]' });
        await click('[data-testid="quick-skill-close-btn"]');
      });
      await phase(`${theme}:toast-own`, async () => {
        await dismissToasts();
        await click('[data-testid="ticket-action-auto-' + C.bugKey + '"]');
        await page.waitForSelector('[data-testid="shell-toast"]', { state: 'attached', timeout: 8000 }).catch(() => {});
        bag['toast-own'] = await measure({ selector: '[data-testid="shell-toast"]' });
        bag['toast-own-msg'] = await measure({ selector: '[data-testid="shell-toast"] .ms-toast-msg' });
        bag['toast-own-close'] = await measure({ selector: '[data-testid="shell-toast-dismiss"]' });
        await dismissToasts();
      });
      for (const level of ['info', 'warning', 'error']) {
        await phase(`${theme}:host-notice-${level}`, async () => {
          await noticeControl({ level, message: '量测用宿主通知' });
          await page.waitForSelector(`[data-testid="orca-notice-toast"]`, { state: 'attached', timeout: 5000 }).catch(() => {});
          bag[`host-notice-${level}`] = await measure({ selector: '[data-testid="orca-notice-toast"]' });
          if (level === 'warning') {
            bag['host-notice-text'] = await measure({ selector: '.orca-notice-text' });
            bag['host-notice-dismiss'] = await measure({ selector: '[data-testid="orca-notice-dismiss"]' });
          }
          await dismissToasts();
        });
      }
      await phase(`${theme}:status-capsule`, async () => {
        // UI-fit 2-18 removed the bottom capsule: record that it is gone instead of measuring it.
        await ensureTab('board');
        bag['pane-bar'] = await measure({ selector: '.ms-pane-bar' });
      });
      await phase(`${theme}:settings-subtabs`, async () => { await ensureTab('settings'); await run(SETTINGS, bag); });
      await phase(`${theme}:workroute-subtabs`, async () => { await ensureTab('workroute'); await run(WORKROUTE, bag); });
      // Onboarding card stages 1–4 change the fake environment, so they run once (first theme) like the shot script's last group.
      if (theme === C.themes[0]) await phase(`${theme}:onboarding`, async () => {
        await ensureTab('board');
        await onboardingControl({ action: 'resetStage1' });
        await waitAttached('[data-testid="onboarding-card"][data-stage="1"]', 15000);
        await settle(300, 60);
        bag['onb-card'] = await measure({ selector: '[data-testid="onboarding-card"]' });
        bag['onb-title'] = await measure({ selector: '.ms-onb-title' });
        bag['onb-desc'] = await measure({ selector: '.ms-onb-desc' });
        bag['onb-seg'] = await measure({ selector: '.ms-onb-seg' });
        bag['onb-seg-current'] = await measure({ selector: '.ms-onb-seg.is-current' });
        bag['onb-primary'] = await measure({ selector: '[data-testid="onb-install-all-btn"]' });
        bag['onb-btn'] = await measure({ selector: '.ms-onb-actions .ms-btn:not(.is-primary):not(.is-ghost)' });
        bag['onb-select'] = await measure({ selector: '.ms-onb-select' });
        bag['onb-lang-seg'] = await measure({ selector: '.ms-onb-lang-seg' });
        bag['onb-lang-btn'] = await measure({ selector: '.ms-onb-lang-btn.is-active' });
        await click('[data-testid="onb-install-all-btn"]');
        await waitAttached('[data-testid="onb-post-install"]', 20000);
        await settle(300, 60);
        bag['onb-post-install'] = await measure({ selector: '[data-testid="onb-post-install"]' });
        await click('[data-testid="onb-continue-btn"]');
        await waitAttached('[data-testid="onboarding-card"][data-stage="2"]', 15000);
        bag['onb-badge'] = await measure({ selector: '.ms-onb-badge' });
        bag['onb-backend-card'] = await measure({ selector: '.ms-backend-card' });
        await click('[data-testid="onb-backend-markdown"]');
        await click('[data-testid="onb-confirm-backend-btn"]');
        await waitAttached('[data-testid="onboarding-card"][data-stage="3"]', 15000);
        bag['onb-init-btn'] = await measure({ selector: '[data-testid="onb-init-btn"]' });
        await onboardingControl({ action: 'writeIssueTracker' });
        await waitAttached('[data-testid="onboarding-card"][data-stage="4"]', 15000);
        await settle(300, 60);
        bag['onb-check-row'] = await measure({ selector: '.ms-onb-check-row' });
        bag['onb-check-title'] = await measure({ selector: '.ms-onb-check-title' });
        bag['onb-check-fix-btn'] = await measure({ selector: '[data-testid^="onb-check-fix-"]' });
        bag['onb-hint'] = await measure({ selector: '.ms-onb-hint' });
        await click('[data-testid="onb-dismiss-btn"]');
        await waitAttached('[data-testid="onboarding-guide-pill"]');
      });
      await phase(`${theme}:back-to-board`, () => ensureTab('board'));
      // ---- UI-fit 4-A3 additions (spec 8.3 rows 14–17, 8.2 step 3) -------------------------------------------
      await phase(`${theme}:textarea`, async () => {
        // Two textareas exist: the New-demand prompt (`.ms-demand-textarea`, split primary) and the create-ticket
        // form body (`.ms-textarea`, split caret → board-open-create-btn → create-ticket-form).
        await ensureTab('board');
        await click('[data-testid="new-demand-toggle-btn"]');
        await waitAttached('textarea.ms-demand-textarea');
        await settle(300, 60);
        bag['demand-textarea'] = await measure({ selector: 'textarea.ms-demand-textarea' });
        await click('[data-testid="new-demand-toggle-btn"]');
        await page.waitForSelector('textarea.ms-demand-textarea', { state: 'detached', timeout: 8000 }).catch(() => {});
        await click('[data-testid="board-open-create-btn"]');
        await waitAttached('[data-testid="create-ticket-form"] textarea.ms-textarea');
        await settle(300, 60);
        bag['textarea'] = await measure({ selector: '[data-testid="create-ticket-form"] textarea.ms-textarea' });
        bag['create-title-input'] = await measure({ selector: '[data-testid="create-title-input"]' });
        bag['create-submit'] = await measure({ selector: '[data-testid="create-submit-btn"]' });
        bag['create-cancel'] = await measure({ selector: '[data-testid="create-cancel-btn"]' });
        await click('[data-testid="create-cancel-btn"]');
        await page.waitForSelector('[data-testid="create-ticket-form"]', { state: 'detached', timeout: 8000 }).catch(() => {});
      });
      await phase(`${theme}:focus-ring`, async () => {
        // Chromium shows :focus-visible on programmatic focus when the last user interaction was a key press.
        for (const [name, selector] of [['refresh-btn', '[data-testid="refresh-btn"]'], ['tab', '.ms-tabbar .ms-tab'], ['search-input', 'input.ms-board-search-input'], ['btn-primary', '[data-testid="new-demand-toggle-btn"]'], ['ws-select', 'select.ms-ws-select'], ['seg-btn', '.ms-board-filters .ms-seg-btn'], ['chip', '.ms-board-label-chip']]) {
          await page.keyboard.press('Shift');
          const visible = await ev((sel) => { const el = document.querySelector(sel); if (!el) return false; el.focus(); return el.matches(':focus-visible'); }, selector);
          // getComputedStyle() takes no pseudo-class: the element matches :focus-visible right now, so its plain computed style is the focused one.
          bag[`focus-${name}`] = visible ? await measure({ selector }) : { notFocusVisible: true, present: await present(selector) };
        }
        await ev(() => document.activeElement && document.activeElement.blur());
      });
      await phase(`${theme}:cssom-motion`, async () => {
        // FREEZE_CSS zeroes the computed transition durations, so W-16 (150 ms via --ms-motion, no literal
        // durations) is read from the style sheets themselves.
        bag['cssom-motion'] = await ev(() => {
          const literal = []; const tokenUses = []; let visited = 0;
          const visit = (rule) => {
            const s = rule.style; if (!s) return;
            visited += 1;
            for (const p of ['transition', 'transition-duration', 'animation', 'animation-duration']) {
              const v = s.getPropertyValue(p); if (!v) continue;
              const entry = { selector: String(rule.selectorText || '').slice(0, 120), prop: p, value: v.slice(0, 140) };
              if (/var\(--ms-motion\)/.test(v)) tokenUses.push(entry); else literal.push(entry);
            }
          };
          const walk = (list) => { for (const rule of list) { if (rule.cssRules && !rule.style) walk(rule.cssRules); else visit(rule); } };
          for (const sheet of document.styleSheets) { let list; try { list = sheet.cssRules; } catch { continue; } walk(list); }
          const cs = getComputedStyle(document.documentElement);
          const motion = cs.getPropertyValue('--ms-motion').trim();
          // The harness's own FREEZE_CSS rule (`*, ::before, ::after`) and zero / auto values are not plugin motion.
          const timed = (e) => !/^(0s|none|auto)(\s*,\s*(0s|none|auto))*$/.test(e.value.trim().replace(/^all\s+/, '')) && e.selector !== '*, ::before, ::after';
          const literalTransitions = literal.filter((e) => timed(e) && e.prop.startsWith('transition'));
          const literalAnimations = literal.filter((e) => timed(e) && e.prop.startsWith('animation'));
          return { visited, motion, tokenUses: tokenUses.length, literalTransitions, literalAnimations };
        });
      });
      await phase(`${theme}:host-vars`, async () => {
        bag['host-vars'] = await ev(() => {
          const cs = getComputedStyle(document.documentElement);
          const out = { theme: document.documentElement.getAttribute('data-theme') };
          for (const name of ['--orca-background', '--orca-foreground', '--orca-card', '--orca-popover', '--orca-primary', '--orca-secondary', '--orca-muted', '--orca-muted-foreground', '--orca-accent', '--orca-border', '--orca-input', '--orca-ring', '--orca-radius', '--orca-font-sans', '--ms-bg', '--ms-surface', '--ring', '--ms-ring']) out[name] = cs.getPropertyValue(name).trim();
          const main = document.querySelector('.ms-main');
          out.mainBackground = main ? getComputedStyle(main).backgroundColor : null;
          out.bodyBackground = getComputedStyle(document.body).backgroundColor;
          return out;
        });
      });
      await phase(`${theme}:callout`, async () => {
        // The list's error state is a danger Callout (board/index.tsx → .ms-board-inline-alert, role=alert).
        await gate({ action: 'fail', route: 'deck.snapshot.read', times: 'always' });
        await page.reload({ timeout: 30000 });
        await page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
        await setTheme(theme);
        await ensureTab('board');
        await waitAttached('.ms-board-inline-alert[role="alert"]', 15000);
        await settle(300, 60);
        bag['callout'] = await measure({ selector: '.ms-board-inline-alert' });
        bag['callout-icon'] = await measure({ selector: '.ms-board-inline-alert .ms-callout-icon' });
        bag['callout-title'] = await measure({ selector: '.ms-board-inline-alert .ms-callout-title' });
        bag['callout-text'] = await measure({ selector: '.ms-board-inline-alert .ms-callout-text' });
        bag['callout-action'] = await measure({ selector: '.ms-board-inline-alert .ms-callout-action', index: 0 });
        await gate({ action: 'clear' });
        await page.reload({ timeout: 30000 });
        await page.waitForFunction(() => window.__MSD_BOOTED__ === true && Boolean(document.querySelector('.ms-shell-root')), undefined, { timeout: 30000 });
        await setTheme(theme);
        await ensureTab('board');
        await dismissToasts();
      });
    }
    await phase('icon-audit', async () => {
      out.iconAudit = await ev(() => Array.from(document.querySelectorAll('.ms-topbar svg, .ms-topbar .ms-ico, .ms-tabbar svg')).map((s) => ({ cls: s.getAttribute('class'), viewBox: s.getAttribute('viewBox'), stroke: s.getAttribute('stroke-width'), w: s.getBoundingClientRect().width })));
      out.fontStackResolved = await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--orca-font-sans'));
      out.rootFont = await ev(() => { const cs = getComputedStyle(document.documentElement); return { size: cs.fontSize, family: cs.fontFamily, body: getComputedStyle(document.body).backgroundColor, root: getComputedStyle(document.querySelector('.ms-shell-root')).backgroundColor }; });
    });
  } catch (err) {
    out.error = `${STEP}: ${String(err && err.stack || err)}`;
  }
  await fs.writeFile(C.outFile, JSON.stringify(out, null, 2));
  if (typeof task.close === 'function') await task.close().catch(() => {});
}

async function main() {
  const runRoot = path.join(BASE, 'run');
  const outDir = path.join(BASE, 'measure');
  await fs.rm(runRoot, { recursive: true, force: true });
  await fs.mkdir(runRoot, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });
  const harness = await buildHarness(runRoot);
  const fakeSource = FAKE_ORCA_SOURCE
    .replace('__LIMIT__', String(FRAME_LIMIT_BYTES))
    .replace('__THEMES__', JSON.stringify(ORCA_THEME_VARS))
    .replace('__FREEZE_CSS__', JSON.stringify(FREEZE_CSS))
    .replace("'__LOCALE__'", JSON.stringify(LOCALE));
  const outFile = path.join(runRoot, 'measure.json');
  const config = { baseUrl: harness.baseUrl, width: WIDTH, height: HEIGHT, themes: ['light', 'dark'], spaceName: `mattpocock-deck measure ${process.pid}`, fakeSource, outFile, bugKey: harness.fixture.bug.key };
  const source = `const CONFIG = ${JSON.stringify(config)};\nconst fs = await import('node:fs/promises');\n(${driver.toString()})().catch((err) => { console.error(err); process.exitCode = 1; });`;
  const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; process.stderr.write(c); });
  child.stdin.end(source);
  const timer = setTimeout(() => child.kill('SIGKILL'), 15 * 60 * 1000);
  const code = await new Promise((r) => child.on('close', r));
  clearTimeout(timer);
  let data = null;
  try { data = JSON.parse(await fs.readFile(outFile, 'utf8')); } catch {}
  await fs.writeFile(path.join(outDir, 'computed.json'), JSON.stringify(data, null, 2));
  await fs.writeFile(path.join(outDir, 'driver-stderr.txt'), stderr);
  console.log(`exit ${code}; wrote ${path.join(outDir, 'computed.json')}${data && data.error ? ` ERROR ${data.error}` : ''}`);
  const missing = [];
  for (const [theme, bag] of Object.entries(data?.themes ?? {})) for (const [k, v] of Object.entries(bag)) if (v && (v.missing || v.error)) missing.push(`${theme}:${k}${v.error ? ' ' + v.error : ''}`);
  if (missing.length) console.log(`missing/failed: ${missing.join(', ')}`);
  await harness.shutdown();
  await fs.rm(runRoot, { recursive: true, force: true });
  if (!data || data.error) process.exitCode = 2;
}

main().catch((err) => { console.error(err); process.exit(2); });
