/**
 * tests/quick-dispatch.test.mts —— #16 Quick Dispatch 面板侧纯逻辑与 SSR 单测
 *
 * 覆盖：
 *   1. `classifyPrompt` 与 `findFirstPlaceholderRange`（M1 3000 字单行 false、M2 【…】 false、`[在此填写`、结尾冒号、控制字符、>4096）
 *   2. `createDispatchDraftStore` 草稿持久化、sessionStorage 恢复、成功清空、按 exact `canonicalWorkspaceKey` 严格隔离（`/repo/a` vs `/repo/a-2`）
 *   3. `applyWorkspaceDispatchOverrideLru` 单工作区覆写 LRU-64 淘汰（保留最新 64 个、不碰非覆写键）
 *   4. `clampDropdownPosition` 视口钳制（6px 留白 + 空间不足自动向上翻转）与 `shortActionLabel`（<=4 汉字）
 *   5. `SplitDispatchButton` SSR 契约（双独立 `<button>`、`aria-haspopup="menu"`、`aria-expanded`、短/长文案、存活态动态文案）
 *   6. `ToastHub` 纪律（最多 1 条可见、队列上限 3、持久化/错误 Toast 立即顶替成功 Toast）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import {
  classifyPrompt,
  findFirstPlaceholderRange,
} from '../src/shared/prompt-classifier.ts';
import {
  applyWorkspaceDispatchOverrideLru,
  DISPATCH_OVERRIDE_LRU_CAP,
  parseWorkspaceDispatchOverride,
  serializeWorkspaceDispatchOverride,
} from '../src/shared/dispatch-override.ts';
import { dispatchOverridePrefKey } from '../src/shared/pref-keys.ts';
import {
  createDispatchDraftStore,
  type StorageLike,
} from '../src/panel/shell/dispatch-drafts.ts';

interface UiBundle {
  readonly clampDropdownPosition: (
    anchor: { top: number; bottom: number; left: number; right: number; width: number; height: number },
    menu: { width: number; height: number },
    viewport: { width: number; height: number },
  ) => { top: number; left: number; flipped: boolean };
  readonly shortActionLabel: (label: string, locale: 'zh' | 'en') => string;
  readonly SplitDispatchButton: (props: any) => unknown;
  readonly DeliveryModal: (props: any) => unknown;
  readonly AppShell: (props: any) => unknown;
  readonly createClientStore: (opts?: any) => any;
  readonly createToastHub: () => {
    push: (item: any) => number;
    dismiss: (id: number) => void;
    getCurrent: () => any;
  };
  readonly createElement: (...args: any[]) => unknown;
  readonly renderToStaticMarkup: (node: unknown) => string;
}

let cachedUiBundle: Promise<UiBundle> | null = null;
async function loadUiBundle(): Promise<UiBundle> {
  if (cachedUiBundle) return cachedUiBundle;
  cachedUiBundle = (async () => {
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const panelRoot = path.join(pkgRoot, 'src', 'panel');
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-qd-test-'));
    const outfile = path.join(outDir, 'ui.mjs');
    await build({
      stdin: {
        contents: `
          export { clampDropdownPosition, shortActionLabel, SplitDispatchButton } from './shared/SplitDispatchButton.tsx';
          export { DeliveryModal } from './shell/delivery-modal.tsx';
          export { AppShell } from './shell/AppShell.tsx';
          export { createClientStore } from './state/store.ts';
          export { createToastHub } from './shell/ToastBar.tsx';
          export { createElement } from 'react';
          export { renderToStaticMarkup } from 'react-dom/server';
        `,
        resolveDir: panelRoot,
        loader: 'tsx',
      },
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      banner: {
        js: `import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);`,
      },
      outfile,
    });
    const mod = (await import(pathToFileURL(outfile).href)) as UiBundle;
    await fs.rm(outDir, { recursive: true, force: true });
    return mod;
  })();
  return cachedUiBundle;
}

function memoryStorage(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (k) => raw.get(k) ?? null,
    setItem: (k, v) => { raw.set(k, v); },
    removeItem: (k) => { raw.delete(k); },
  };
}

test('classifyPrompt kills M1 (3000-char single-line) and M2 (【…】 placeholder) and detects all §4.1 flags', () => {
  const simple = classifyPrompt('/code-review');
  assert.deepEqual(simple, {
    singleLine: true,
    length: 12,
    hasPlaceholder: false,
    needsInput: false,
    hasControlChars: false,
    overHostCap: false,
    safeForSendText: true,
  });

  // M1: 3,000-char single-line MUST be safeForSendText === false (cap is 2,048, not 4,096)
  const m1 = classifyPrompt('a'.repeat(3_000));
  assert.equal(m1.singleLine, true);
  assert.equal(m1.length, 3_000);
  assert.equal(m1.overHostCap, false);
  assert.equal(m1.safeForSendText, false, 'M1: 3,000-char single-line must not use terminal.sendText');

  // Exact boundary 2,048 vs 2,049
  assert.equal(classifyPrompt('x'.repeat(2_048)).safeForSendText, true);
  assert.equal(classifyPrompt('x'.repeat(2_049)).safeForSendText, false);

  // M2: 【…】 single-line MUST have hasPlaceholder === true, needsInput === true, safeForSendText === false
  const m2 = classifyPrompt('请修复 【这里填问题】');
  assert.equal(m2.singleLine, true);
  assert.equal(m2.hasPlaceholder, true);
  assert.equal(m2.needsInput, true);
  assert.equal(m2.safeForSendText, false, 'M2: placeholder prompt must never be safeForSendText');

  // [在此填写 placeholder
  const fill = classifyPrompt('需求：[在此填写目标]');
  assert.equal(fill.hasPlaceholder, true);
  assert.equal(fill.needsInput, true);
  assert.equal(fill.safeForSendText, false);

  // Trailing colon (zh & en) triggers needsInput
  assert.equal(classifyPrompt('请补充复现步骤：  ').needsInput, true);
  assert.equal(classifyPrompt('Steps to reproduce:').needsInput, true);

  // Control characters
  assert.equal(classifyPrompt('hello\x1b[31mworld').hasControlChars, true);
  assert.equal(classifyPrompt('hello\x1b[31mworld').safeForSendText, false);

  // Multiline
  const multi = classifyPrompt('line 1\nline 2');
  assert.equal(multi.singleLine, false);
  assert.equal(multi.safeForSendText, false);

  // Over host cap (> 4,096)
  assert.equal(classifyPrompt('y'.repeat(4_096)).overHostCap, false);
  assert.equal(classifyPrompt('y'.repeat(4_097)).overHostCap, true);
});

test('findFirstPlaceholderRange locates the first 【…】 or [在此填写…] span accurately', () => {
  const s1 = '请分析 【第一个占位符】 和 【第二个】';
  const r1 = findFirstPlaceholderRange(s1);
  assert.deepEqual(r1, { start: 4, end: 12, text: '【第一个占位符】' });
  assert.equal(s1.slice(r1!.start, r1!.end), '【第一个占位符】');

  const s2 = '目标：[在此填写背景] 以及 【详情】';
  const r2 = findFirstPlaceholderRange(s2);
  assert.deepEqual(r2, { start: 3, end: 11, text: '[在此填写背景]' });

  assert.equal(findFirstPlaceholderRange('没有占位符'), null);
});

test('dispatchDraftStore persists to sessionStorage and strictly isolates workspaces by exact canonicalWorkspaceKey', () => {
  const storage = memoryStorage();
  const store = createDispatchDraftStore(storage);

  store.set('/repo/a', 'ticket:42:implement', {
    text: 'Draft for /repo/a',
    mode: 'launch',
    agent: 'claude',
    terminalId: '',
    autoEnter: true,
    autoFocus: true,
    updatedAt: 1000,
  });
  store.set('/repo/a-2', 'ticket:42:implement', {
    text: 'Draft for /repo/a-2',
    mode: 'launch',
    agent: 'codex',
    terminalId: '',
    autoEnter: true,
    autoFocus: false,
    updatedAt: 2000,
  });

  // Exact isolation: /repo/a must NEVER see /repo/a-2 and vice versa (no prefix matching!)
  assert.equal(store.get('/repo/a', 'ticket:42:implement')?.text, 'Draft for /repo/a');
  assert.equal(store.get('/repo/a-2', 'ticket:42:implement')?.text, 'Draft for /repo/a-2');
  assert.equal(store.listForWorkspace('/repo/a').length, 1);
  assert.equal(store.listForWorkspace('/repo/a')[0]?.draft.text, 'Draft for /repo/a');
  assert.equal(store.listForWorkspace('/repo/a-2').length, 1);
  assert.equal(store.listForWorkspace('/repo/a-2')[0]?.draft.text, 'Draft for /repo/a-2');

  // Survives reload (new store reading same sessionStorage)
  const reloaded = createDispatchDraftStore(storage);
  assert.equal(reloaded.get('/repo/a/', 'ticket:42:implement')?.text, 'Draft for /repo/a', 'trailing slash normalizes to same canonical key');
  assert.equal(reloaded.get('/repo/a-2', 'ticket:42:implement')?.text, 'Draft for /repo/a-2');

  // Cleared immediately on successful dispatch without affecting other workspace
  reloaded.delete('/repo/a', 'ticket:42:implement');
  assert.equal(reloaded.get('/repo/a', 'ticket:42:implement'), null);
  assert.equal(reloaded.get('/repo/a-2', 'ticket:42:implement')?.text, 'Draft for /repo/a-2');
});

test('applyWorkspaceDispatchOverrideLru enforces 64-workspace cap by evicting oldest updatedAt', () => {
  let prefs: Record<string, string> = { 'matt-deck:locale': 'zh' };
  const keys: string[] = [];
  for (let i = 0; i < DISPATCH_OVERRIDE_LRU_CAP + 3; i += 1) {
    const wsPath = `/workspaces/project-${String(i).padStart(3, '0')}`;
    const key = dispatchOverridePrefKey(wsPath);
    keys.push(key);
    const val = serializeWorkspaceDispatchOverride({
      workspacePath: wsPath,
      defaultMode: i % 2 === 0 ? 'auto' : 'new-terminal',
      agent: 'claude',
      autoFocus: i % 3 !== 0,
      updatedAt: 1_000 + i * 10,
    });
    const res = applyWorkspaceDispatchOverrideLru(prefs, key, val);
    prefs = res.next;
  }

  const overrideKeys = Object.keys(prefs).filter((k) => k.startsWith('matt-deck:dispatch:ws:'));
  assert.equal(overrideKeys.length, DISPATCH_OVERRIDE_LRU_CAP, 'exactly 64 workspace overrides retained');
  assert.equal(prefs['matt-deck:locale'], 'zh', 'non-override prefs are never evicted');
  // Oldest 3 (indices 0, 1, 2) evicted; indices 3..66 retained
  for (let i = 0; i < 3; i += 1) {
    assert.equal(prefs[keys[i]!], undefined, `oldest entry ${i} evicted`);
  }
  for (let i = 3; i < keys.length; i += 1) {
    const parsed = parseWorkspaceDispatchOverride(prefs[keys[i]!]);
    assert.ok(parsed && parsed.workspacePath.endsWith(`project-${String(i).padStart(3, '0')}`), `newer entry ${i} kept`);
  }
});

test('clampDropdownPosition keeps 6px viewport margin and flips upward when space below is insufficient', async () => {
  const { clampDropdownPosition } = await loadUiBundle();
  // Normal below placement
  const below = clampDropdownPosition(
    { top: 100, bottom: 128, left: 260, right: 288, width: 28, height: 28 },
    { width: 220, height: 140 },
    { width: 320, height: 760 },
  );
  assert.equal(below.flipped, false);
  assert.equal(below.top, 132);
  assert.ok(below.left >= 6 && below.left + 220 <= 320 - 6);

  // Near bottom: flips upward cleanly
  const above = clampDropdownPosition(
    { top: 680, bottom: 708, left: 260, right: 288, width: 28, height: 28 },
    { width: 220, height: 140 },
    { width: 320, height: 760 },
  );
  assert.equal(above.flipped, true);
  assert.equal(above.top, 680 - 140 - 4);
  assert.ok(above.top >= 6 && above.top + 140 <= 760 - 6);

  // Near left edge: clamped to 6px
  const leftClamp = clampDropdownPosition(
    { top: 100, bottom: 128, left: 10, right: 38, width: 28, height: 28 },
    { width: 220, height: 100 },
    { width: 320, height: 760 },
  );
  assert.equal(leftClamp.left, 6);
});

test('shortActionLabel keeps <=4 CJK chars and SplitDispatchButton SSR emits two separate buttons with ARIA', async () => {
  const { shortActionLabel, SplitDispatchButton, createElement, renderToStaticMarkup } = await loadUiBundle();
  for (const label of ['推进工单', '分诊讨论', '故障排查', '接手确认', '补充信息', '查看终端', '继续处理', '拆票', '核对完成']) {
    const short = shortActionLabel(label, 'zh');
    assert.ok(short.length > 0 && short.length <= 4, `${label} -> ${short}`);
  }

  const normalHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    primaryTestId: 'ticket-action-auto-42',
    caretTestId: 'ticket-action-caret-42',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  const buttons = normalHtml.match(/<button\b/g) ?? [];
  assert.equal(buttons.length, 2, 'two physically separate <button> elements');
  assert.ok(normalHtml.includes('data-split-control="true"'));
  assert.ok(normalHtml.includes('data-testid="ticket-action-auto-42"'));
  assert.ok(normalHtml.includes('data-testid="ticket-action-caret-42"'));
  assert.ok(normalHtml.includes('aria-haspopup="menu"') && normalHtml.includes('aria-expanded="false"'));
  assert.ok(normalHtml.includes('ms-long-cta">推进工单</span>') && normalHtml.includes('ms-short-cta">推进</span>'));

  // Live waiting/done state switches label to 继续处理 / 继续
  const idleHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'waiting',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(!idleHtml.includes('ms-dot is-pulse'));
  assert.ok(idleHtml.includes('继续处理') && idleHtml.includes('>继续<'));

  // Live working state switches label to 查看终端 / 查看 with pulsing dot
  const busyHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'working',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(busyHtml.includes('ms-dot is-pulse'));
  assert.ok(busyHtml.includes('查看终端') && busyHtml.includes('>查看<'));
});

test('AppShell feeds live view.workRoute.tickets into Board cards (继续处理 / 查看终端) and DeliveryModal renders relay_failed recovery without unsafe bare multiline sendText', async () => {
  const { AppShell, DeliveryModal, createClientStore, createElement, renderToStaticMarkup } = await loadUiBundle();

  // 1. AppShell SSR with view.workRoute live tickets -> Board cards reflect live button labels
  const store = createClientStore({ initialTab: 'board', initialPrefs: { 'matt-deck:locale': 'zh' } });
  const cwd = '/ws/live-demo';
  store.setWorkspaces([{ cwd, name: 'live-demo', backendId: 'markdown', active: true }], cwd);
  store.setActiveWorkspace(cwd, 'follow', 1);
  store.applySnapshotRead(cwd, {
    cwd,
    rev: 1,
    backendId: 'markdown',
    snapshot: {
      issues: [
        { id: 'i-10', key: '10', number: 10, title: 'Idle ticket', state: 'open', labels: ['ready-for-agent'], assignees: [], commentCount: 0 },
        { id: 'i-11', key: '11', number: 11, title: 'Busy ticket', state: 'open', labels: ['ready-for-agent'], assignees: [], commentCount: 0 },
      ],
      maps: [],
    },
  });
  store.setWorkRoute({
    at: Date.now(),
    workspaceId: 'ws-1',
    workspaceName: 'live-demo',
    rootKey: 'root-1',
    liveStatusAvailable: true,
    tickets: [
      {
        ticketKey: '10',
        state: 'waiting',
        presence: 'live',
        live: true,
        lastActivityAt: Date.now(),
        workspaceIds: ['ws-1'],
        terminalIds: ['term-10'],
        sessionLabels: ['claude'],
        sources: ['runtime-bind'],
        correlated: true,
      },
      {
        ticketKey: '11',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: Date.now(),
        workspaceIds: ['ws-1'],
        terminalIds: ['term-11'],
        sessionLabels: ['claude'],
        sources: ['runtime-bind'],
        correlated: true,
      },
    ],
    counts: { blocked: 0, waiting: 1, working: 1, done: 0, stale: 0, activeSessions: 2, idleTerminals: 1 },
    idleTerminals: [],
  });

  const noopAsync = async () => ({ ok: true, data: {} });
  const shellHtml = renderToStaticMarkup(createElement(AppShell, {
    store,
    api: { call: noopAsync, abortDomain: () => {}, getSwitchEpoch: () => 1, advanceSwitchEpoch: () => 2, subscribeConnection: () => () => {}, subscribeRecovered: () => () => {}, snapshotChanges: noopAsync },
    rpc: { invoke: noopAsync, request: noopAsync, dispose: () => {} },
    host: { initWorkspaces: async () => [], subscribeWorkspaceChanges: () => () => {}, openExternal: async () => true, copyText: async () => true },
    sync: { start: async () => {}, stop: () => {}, isVisible: () => true, isActive: () => true, recheckVisibility: () => true, setContainerElement: () => {}, switchWorkspace: async () => {}, syncToHostWorkspace: async () => {}, refreshCurrent: async () => {}, applyWriteRev: async () => {}, pollOnce: async () => {}, updatePref: async () => true, addManualWorkspace: async () => {} },
  }));
  assert.ok(shellHtml.includes('data-testid="ticket-action-auto-10"'));
  assert.ok(shellHtml.includes('data-live-state="waiting"'));
  assert.ok(shellHtml.includes('继续处理'));
  assert.ok(shellHtml.includes('data-testid="ticket-action-auto-11"'));
  assert.ok(shellHtml.includes('data-live-state="working"'));
  assert.ok(shellHtml.includes('查看终端'));
  assert.ok(shellHtml.includes('ms-dot is-pulse'));

  // 2. DeliveryModal with relay_failed -> displays clear reason + [新开终端发送] / [复制提示词] / [重试] and keeps multiline T3a disabled
  const modalHtml = renderToStaticMarkup(createElement(DeliveryModal, {
    rpc: { invoke: noopAsync, request: noopAsync, dispose: () => {} },
    request: {
      text: 'Line 1\nLine 2\n多行续写内容',
      title: '[#10] 推进工单',
      cwd,
      ticketKey: '10',
      confirmReason: 'relay_failed',
      relayFailed: true,
      relayDetail: '未找到 Orca CLI（/usr/local/bin/orca）',
      suggestedTerminalId: 'term-10',
    },
    locale: 'zh',
    onDone: () => {},
  }));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-reason"'));
  assert.ok(modalHtml.includes('未找到 Orca CLI'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-recovery"'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-new-terminal"') && modalHtml.includes('新开终端发送'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-copy"') && modalHtml.includes('复制提示词'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-retry"') && modalHtml.includes('重试'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-mode-type" data-available="false"'), 'multiline prompt must never enable bare terminal.sendText');
});

test('ToastHub shows max 1 visible, preempts success with persistent error/busy, and caps queue at 3', async () => {
  const { createToastHub } = await loadUiBundle();
  const hub = createToastHub();
  hub.push({ tone: 'success', message: '已派发' });
  assert.equal(hub.getCurrent()?.message, '已派发');
  assert.equal(hub.getCurrent()?.persist, false);

  // Busy warning (persist: true) preempts active success immediately
  const busyId = hub.push({ tone: 'warning', persist: true, message: '#42 正在终端处理中，已跳转未派发' });
  assert.equal(hub.getCurrent()?.id, busyId);
  assert.equal(hub.getCurrent()?.persist, true);

  // Subsequent success toasts queue behind persistent toast up to cap 3
  hub.push({ tone: 'success', message: 's1' });
  hub.push({ tone: 'success', message: 's2' });
  hub.push({ tone: 'success', message: 's3' });
  hub.push({ tone: 'success', message: 's4' });
  assert.equal(hub.getCurrent()?.id, busyId, 'persistent toast stays visible');

  hub.dismiss(busyId);
  assert.equal(hub.getCurrent()?.message, 's2', 'oldest queued item dropped past cap 3');
});
