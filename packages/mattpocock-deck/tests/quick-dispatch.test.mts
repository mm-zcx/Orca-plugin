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
  ) => { top: number; left: number; flipped: boolean; maxHeight: number };
  readonly shortActionLabel: (label: string, locale: 'zh' | 'en') => string;
  readonly SplitDispatchButton: (props: any) => unknown;
  readonly DeliveryModal: (props: any) => unknown;
  readonly AppShell: (props: any) => unknown;
  readonly BoardFilters: (props: any) => unknown;
  readonly BoardList: (props: any) => unknown;
  readonly NewDemandCards: (props: any) => unknown;
  readonly TicketDetail: (props: any) => unknown;
  readonly MapContainerSelector: (props: any) => unknown;
  readonly MapProfileHeader: (props: any) => unknown;
  readonly MapTicketCard: (props: any) => unknown;
  readonly MapTicketDetailDrawer: (props: any) => unknown;
  readonly MapV2Feature: (props: any) => unknown;
  readonly buildContainerPromptPayload: (params: any) => { id: string; label: string; prompt: string; title: string };
  readonly remoteIssueUrlOf: (raw?: unknown) => string | undefined;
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
          export { BoardFilters } from './features/board/BoardFilters.tsx';
          export { BoardList } from './features/board/BoardList.tsx';
          export { NewDemandCards } from './features/board/NewDemandCards.tsx';
          export { TicketDetail } from './features/board/TicketDetail.tsx';
          export { MapContainerSelector } from './features/map-v2/MapContainerSelector.tsx';
          export { MapProfileHeader } from './features/map-v2/MapProfileHeader.tsx';
          export { MapTicketCard } from './features/map-v2/MapTicketCard.tsx';
          export { MapTicketDetailDrawer } from './features/map-v2/MapTicketDetailDrawer.tsx';
          export { MapV2Feature } from './features/map-v2/index.tsx';
          export { buildContainerPromptPayload } from './features/map-v2/map-v2-controller.ts';
          export { remoteIssueUrlOf } from './shell/uri-utils.ts';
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

interface SpyBundle {
  readonly capturedSplitProps: any[];
  readonly capturedHeaderProps: any[];
  readonly BoardList: (props: any) => unknown;
  readonly TicketDetail: (props: any) => unknown;
  readonly MapTicketDetailDrawer: (props: any) => unknown;
  readonly MapV2Feature: (props: any) => unknown;
  readonly createClientStore: (opts?: any) => any;
  readonly createElement: (...args: any[]) => unknown;
  readonly renderToStaticMarkup: (node: unknown) => string;
}

let cachedSpyBundle: Promise<SpyBundle> | null = null;
async function loadDispatchSpyBundle(): Promise<SpyBundle> {
  if (cachedSpyBundle) return cachedSpyBundle;
  cachedSpyBundle = (async () => {
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const panelRoot = path.join(pkgRoot, 'src', 'panel');
    const outDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-qd-spy-')));
    const outfile = path.join(outDir, 'spy.mjs');
    const spySplitPath = path.join(outDir, 'spy-split.tsx');
    const spyHeaderPath = path.join(outDir, 'spy-header.tsx');
    const realSplitPath = path.join(panelRoot, 'shared', 'SplitDispatchButton.tsx');
    const realHeaderPath = path.join(panelRoot, 'features', 'map-v2', 'MapProfileHeader.tsx');

    await fs.writeFile(spySplitPath, `
      import * as Real from ${JSON.stringify(realSplitPath)};
      export const capturedSplitProps = [];
      export const clampDropdownPosition = Real.clampDropdownPosition;
      export const shortActionLabel = Real.shortActionLabel;
      export const DROPDOWN_MAX_HEIGHT = Real.DROPDOWN_MAX_HEIGHT;
      export const DROPDOWN_OFFSET = Real.DROPDOWN_OFFSET;
      export const DROPDOWN_VIEWPORT_PAD = Real.DROPDOWN_VIEWPORT_PAD;
      export function SplitDispatchButton(props) {
        capturedSplitProps.push(props);
        return Real.SplitDispatchButton(props);
      }
    `, 'utf8');

    await fs.writeFile(spyHeaderPath, `
      import * as Real from ${JSON.stringify(realHeaderPath)};
      export const capturedHeaderProps = [];
      export function MapProfileHeader(props) {
        capturedHeaderProps.push(props);
        return Real.MapProfileHeader(props);
      }
    `, 'utf8');

    await build({
      stdin: {
        contents: `
          export { capturedSplitProps } from ${JSON.stringify(spySplitPath)};
          export { capturedHeaderProps } from ${JSON.stringify(spyHeaderPath)};
          export { BoardList } from './features/board/BoardList.tsx';
          export { TicketDetail } from './features/board/TicketDetail.tsx';
          export { MapTicketDetailDrawer } from './features/map-v2/MapTicketDetailDrawer.tsx';
          export { MapV2Feature } from './features/map-v2/index.tsx';
          export { createClientStore } from './state/store.ts';
          export { createElement } from 'react';
          export { renderToStaticMarkup } from 'react-dom/server';
        `,
        resolveDir: panelRoot,
        loader: 'tsx',
      },
      plugins: [{
        name: 'spy-dispatch-wrappers',
        setup(b) {
          b.onResolve({ filter: /SplitDispatchButton\.js$/ }, (args) => {
            if (args.importer === spySplitPath) return null;
            return { path: spySplitPath };
          });
          b.onResolve({ filter: /MapProfileHeader\.js$/ }, (args) => {
            if (args.importer === spyHeaderPath) return null;
            return { path: spyHeaderPath };
          });
        },
      }],
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      banner: {
        js: `import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);`,
      },
      outfile,
    });
    const mod = (await import(pathToFileURL(outfile).href)) as SpyBundle;
    await fs.rm(outDir, { recursive: true, force: true });
    return mod;
  })();
  return cachedSpyBundle;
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

test('clampDropdownPosition keeps 6px viewport margin, returns dynamic maxHeight <=360, and flips upward when space below is insufficient', async () => {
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
  assert.ok(below.maxHeight <= 360 && below.maxHeight >= 140);

  // Near bottom: flips upward cleanly
  const above = clampDropdownPosition(
    { top: 680, bottom: 708, left: 260, right: 288, width: 28, height: 28 },
    { width: 220, height: 140 },
    { width: 320, height: 760 },
  );
  assert.equal(above.flipped, true);
  assert.equal(above.top, 680 - 140 - 4);
  assert.ok(above.top >= 6 && above.top + 140 <= 760 - 6);
  assert.ok(above.maxHeight <= 360 && above.maxHeight >= 140);

  // Short viewport: maxHeight dynamically constrained to available space
  const tight = clampDropdownPosition(
    { top: 180, bottom: 208, left: 260, right: 288, width: 28, height: 28 },
    { width: 220, height: 500 },
    { width: 320, height: 340 },
  );
  assert.ok(tight.maxHeight <= 340 - 12 && tight.maxHeight >= 80);
  assert.ok(tight.top >= 6);

  // Near left edge: clamped to 6px
  const leftClamp = clampDropdownPosition(
    { top: 100, bottom: 128, left: 10, right: 38, width: 28, height: 28 },
    { width: 220, height: 100 },
    { width: 320, height: 760 },
  );
  assert.equal(leftClamp.left, 6);
});

test('shortActionLabel keeps <=4 CJK chars and SplitDispatchButton SSR maps 4 runtime states cleanly while restoring done to natural dispatch', async () => {
  const { shortActionLabel, SplitDispatchButton, createElement, renderToStaticMarkup } = await loadUiBundle();
  for (const label of ['推进工单', '分诊讨论', '故障排查', '接手确认', '补充信息', '处理裁决', '处理阻塞', '行内回复', '打开工作区', '查看终端', '继续处理', '拆票', '核对完成']) {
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

  // FS-22: 4 exact runtime states (gate / blocked / waiting / working)
  const gateHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    runtimeInfo: { state: 'gate', ticketKey: '42', sessionKind: 'chat', runId: 'r1', gateId: 'g1' },
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(gateHtml.includes('data-runtime-state="gate"'));
  assert.ok(gateHtml.includes('ms-dot is-pulse is-runtime-gate'));
  assert.ok(gateHtml.includes('处理裁决') && gateHtml.includes('>裁决<'));

  const blockedHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'blocked',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(blockedHtml.includes('data-runtime-state="blocked"'));
  assert.ok(!blockedHtml.includes('is-pulse'), 'blocked uses static destructive dot');
  assert.ok(blockedHtml.includes('处理阻塞') && blockedHtml.includes('>阻塞<'));

  const waitingHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'waiting',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(waitingHtml.includes('data-runtime-state="waiting"'));
  assert.ok(!waitingHtml.includes('is-pulse'));
  assert.ok(waitingHtml.includes('继续处理') && waitingHtml.includes('>继续<'));

  const workingHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'working',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(workingHtml.includes('data-runtime-state="working"'));
  assert.ok(workingHtml.includes('ms-dot is-pulse'));
  assert.ok(workingHtml.includes('查看终端') && workingHtml.includes('>查看<'));

  // FS-22: done restores natural dispatch label instead of merging with waiting
  const doneHtml = renderToStaticMarkup(createElement(SplitDispatchButton, {
    label: '推进工单',
    locale: 'zh',
    liveState: 'done',
    onQuickDispatch: () => {},
    onForceNewTerminal: () => {},
    onConfirmDispatch: () => {},
  }));
  assert.ok(!doneHtml.includes('data-runtime-state='));
  assert.ok(doneHtml.includes('ms-long-cta">推进工单</span>'), 'done restores natural card dispatch label');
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
  assert.ok(shellHtml.includes('data-testid="ticket-runtime-10"') && shellHtml.includes('data-runtime-state="waiting"'));
  assert.ok(shellHtml.includes('data-testid="ticket-runtime-11"') && shellHtml.includes('data-runtime-state="working"'));
  assert.ok(shellHtml.includes('data-testid="ticket-action-auto-10"'));
  assert.ok(shellHtml.includes('data-live-state="waiting"'));
  assert.ok(shellHtml.includes('继续处理'));
  assert.ok(shellHtml.includes('data-testid="ticket-action-auto-11"'));
  assert.ok(shellHtml.includes('data-live-state="working"'));
  assert.ok(shellHtml.includes('查看终端'));
  assert.ok(shellHtml.includes('ms-dot is-pulse'));

  // 2. DeliveryModal with relay_failed -> displays clear reason + recovery actions, hides multiline single-line terminal, zero T1-T4 codes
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
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-new-terminal"') && modalHtml.includes('新开会话发送'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-copy"') && modalHtml.includes('复制提示词'));
  assert.ok(modalHtml.includes('data-testid="orca-delivery-relay-retry"') && modalHtml.includes('重试'));
  assert.equal(modalHtml.includes('data-testid="orca-delivery-mode-type"'), false, 'FS-13 G3: multiline prompt must NOT render orca-delivery-mode-type');
  assert.equal(/\bT[1-4][a-c]?\b/.test(modalHtml), false, 'FS-13: zero T1-T4 visible literals in Confirm Dispatch');
  assert.ok(modalHtml.indexOf('data-testid="orca-delivery-decision"') < modalHtml.indexOf('data-testid="orca-delivery-prompt-section"'), 'FS-13: core decision area renders above prompt preview');
  assert.ok(modalHtml.includes('data-testid="orca-delivery-prompt-preview"'), 'FS-13: normal prompt defaults to 3-line collapsed preview');
  assert.equal(modalHtml.includes('data-testid="orca-delivery-text"'), false, 'FS-13: collapsed preview does not render textarea until expanded');

  // 3. Single-line safe prompt renders orca-delivery-mode-type, while needs_input auto-expands textarea
  const singleLineHtml = renderToStaticMarkup(createElement(DeliveryModal, {
    rpc: { invoke: noopAsync, request: noopAsync, dispose: () => {} },
    request: { text: '/code-review', title: 'Review', cwd },
    locale: 'en',
    onDone: () => {},
  }));
  assert.ok(singleLineHtml.includes('data-testid="orca-delivery-mode-type"'), 'single-line safe prompt renders existing terminal option');
  assert.equal(/\bT[1-4][a-c]?\b/.test(singleLineHtml), false, 'FS-13: zero T1-T4 visible literals in EN Confirm Dispatch');

  const needsInputHtml = renderToStaticMarkup(createElement(DeliveryModal, {
    rpc: { invoke: noopAsync, request: noopAsync, dispose: () => {} },
    request: { text: '请分析 【这里填需求】', title: 'Needs input', cwd, confirmReason: 'needs_input' },
    locale: 'zh',
    onDone: () => {},
  }));
  assert.ok(needsInputHtml.includes('data-testid="orca-delivery-text"'), 'FS-13 G1: needs_input auto-expands prompt editor');
  assert.equal(needsInputHtml.includes('data-testid="orca-delivery-prompt-preview"'), false);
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

test('FS-11: all 5 dispatch entry points propagate ticketKey/actionKey/issueUrl (remote HTTPS only, never local paths) and forceNewTerminal', async () => {
  const spy = await loadDispatchSpyBundle();
  const ui = await loadUiBundle();

  assert.equal(ui.remoteIssueUrlOf('https://github.com/org/repo/issues/42'), 'https://github.com/org/repo/issues/42');
  assert.equal(ui.remoteIssueUrlOf('http://gitea.local/org/repo/issues/7'), 'http://gitea.local/org/repo/issues/7');
  assert.equal(ui.remoteIssueUrlOf('/Users/dev/repo/.scratch/foo/01.md'), undefined);
  assert.equal(ui.remoteIssueUrlOf('C:\\repo\\.scratch\\01.md'), undefined);
  assert.equal(ui.remoteIssueUrlOf('file:///tmp/01.md'), undefined);
  assert.equal(ui.remoteIssueUrlOf(''), undefined);

  const renderPrompt = (id: string, vars: Record<string, unknown> = {}) => `PROMPT(${id}:${String(vars.url ?? '')})`;
  const tr = (k: string) => k;
  const noopApi = { call: async () => ({ ok: true, data: {} }), abortDomain: () => {}, getSwitchEpoch: () => 1 };
  const noopRpc = { invoke: async () => ({ ok: true }), request: async () => ({ ok: true }), dispose: () => {} };
  const noopHost = { openExternal: () => {}, openFile: () => {}, copyText: async () => true };
  const noopSync = { applyWriteRev: async () => {}, refreshCurrent: async () => {} };

  const makeBoardItem = (key: string, url: string) => ({
    id: `:${key}`,
    key,
    effortId: '',
    kind: 'issue' as const,
    title: `Ticket ${key}`,
    state: 'open' as const,
    labels: [{ name: 'ready-for-agent', color: '22c55e' }],
    labelNamesLower: ['ready-for-agent'],
    assignees: [],
    parentKey: null,
    blockedBy: [],
    isBlocked: false,
    isTakeable: true,
    isBug: false,
    isDiagnostic: false,
    url,
    updatedAt: '',
    commentCount: 0,
    progressPercent: null,
    childTotal: 0,
    childClosed: 0,
  });

  // Entry 1: BoardList (remote HTTPS vs local path)
  const boardDeliveries: any[] = [];
  const boardWorktrees: any[] = [];
  spy.capturedSplitProps.length = 0;
  spy.renderToStaticMarkup(spy.createElement(spy.BoardList, {
    items: [
      makeBoardItem('101', 'https://github.com/org/repo/issues/101'),
      makeBoardItem('102', '/repo/.scratch/feat/102.md'),
    ],
    hasSnapshot: true,
    totalWorkspaceItems: 2,
    loading: false,
    locale: 'zh',
    tr,
    renderPrompt,
    activeCwd: '/repo',
    onSelectTicket: () => {},
    onDeliverPrompt: async (text: string, opts: any) => { boardDeliveries.push({ text, opts }); return { ok: true, via: 'new-session' }; },
    onTicketWorktree: async (input: any) => { boardWorktrees.push(input); return { ok: true, via: 'new-session' }; },
    onOpenCreate: () => {},
    onClearFilters: () => {},
  }));
  assert.equal(spy.capturedSplitProps.length, 2);
  spy.capturedSplitProps[0].onQuickDispatch();
  spy.capturedSplitProps[0].onForceNewTerminal();
  spy.capturedSplitProps[0].onTicketWorktree({ createCopy: false });
  spy.capturedSplitProps[1].onQuickDispatch();
  spy.capturedSplitProps[1].onTicketWorktree({ createCopy: false });
  assert.equal(boardDeliveries[0].opts.ticketKey, '101');
  assert.equal(boardDeliveries[0].opts.actionKey, 'ticket:101:implement');
  assert.equal(boardDeliveries[0].opts.issueUrl, 'https://github.com/org/repo/issues/101');
  assert.equal(boardDeliveries[1].opts.forceNewTerminal, true);
  assert.equal(boardWorktrees[0].issueUrl, 'https://github.com/org/repo/issues/101');
  assert.equal(boardDeliveries[2].opts.ticketKey, '102');
  assert.equal(boardDeliveries[2].opts.actionKey, 'ticket:102:implement');
  assert.equal('issueUrl' in boardDeliveries[2].opts, false, 'local path must NOT pass issueUrl');
  assert.equal('issueUrl' in boardWorktrees[1], false, 'local path worktree must NOT pass issueUrl');

  // Entry 2: TicketDetail (footer SplitDispatchButton + zero .ms-detail-actions-bar / context + linkedPR/Orca Checks)
  const detailDeliveries: any[] = [];
  const detailWorktrees: any[] = [];
  spy.capturedSplitProps.length = 0;
  const detailHtml = spy.renderToStaticMarkup(spy.createElement(spy.TicketDetail, {
    item: makeBoardItem('201', 'https://github.com/org/repo/issues/201'),
    activeCwd: '/repo',
    api: noopApi,
    sync: noopSync,
    host: noopHost,
    locale: 'zh',
    tr,
    renderPrompt,
    commentDraft: '',
    colorByLabelLower: {},
    onUpdateCommentDraft: () => {},
    onCloseDetail: () => {},
    onDeliverPrompt: async (text: string, opts: any) => { detailDeliveries.push({ text, opts }); return { ok: true, via: 'new-session' }; },
    onTicketWorktree: async (input: any) => { detailWorktrees.push(input); return { ok: true, via: 'new-session' }; },
    flashToast: () => {},
    linkedPR: { label: 'PR #77', url: 'https://github.com/org/repo/pull/77' },
    onOpenOrcaChecks: () => {},
  }));
  assert.equal(detailHtml.includes('ms-detail-actions-bar'), false, 'FS-11: legacy 3-button bar removed');
  assert.equal(detailHtml.includes('detail-action-context'), false, 'FS-11: no-op context button removed');
  assert.ok(detailHtml.includes('class="ms-detail-footer"'), 'FS-11: DetailShell footer rendered');
  assert.ok(detailHtml.includes('data-testid="detail-linked-pr"') && detailHtml.includes('PR #77'));
  assert.ok(detailHtml.includes('data-testid="detail-orca-checks-btn"') && detailHtml.includes('Orca Checks'));
  assert.equal(spy.capturedSplitProps.length, 1);
  assert.equal(spy.capturedSplitProps[0].variant, 'primary');
  spy.capturedSplitProps[0].onQuickDispatch();
  spy.capturedSplitProps[0].onForceNewTerminal();
  spy.capturedSplitProps[0].onConfirmDispatch();
  spy.capturedSplitProps[0].onDispatchWithAgent('codex');
  spy.capturedSplitProps[0].onTicketWorktree({ createCopy: true });
  spy.capturedSplitProps[0].extraItems[0].onClick();
  for (const call of detailDeliveries) {
    assert.equal(call.opts.ticketKey, '201');
    assert.ok(call.opts.actionKey.startsWith('ticket:201:'));
    assert.equal(call.opts.issueUrl, 'https://github.com/org/repo/issues/201');
  }
  assert.equal(detailDeliveries[1].opts.forceNewTerminal, true);
  assert.equal(detailDeliveries[3].opts.forceNewTerminal, true);
  assert.equal(detailWorktrees[0].ticketKey, '201');
  assert.equal(detailWorktrees[0].actionKey, 'ticket:201:implement');
  assert.equal(detailWorktrees[0].issueUrl, 'https://github.com/org/repo/issues/201');
  assert.equal(detailWorktrees[0].createCopy, true);

  // Entry 3: MapTicketDetailDrawer (all 5 callbacks + archived empty prompt omits footer + local path omits issueUrl)
  const drawerDeliveries: any[] = [];
  const drawerWorktrees: any[] = [];
  spy.capturedSplitProps.length = 0;
  const drawerHtml = spy.renderToStaticMarkup(spy.createElement(spy.MapTicketDetailDrawer, {
    activeCwd: '/repo',
    ticketKey: '301',
    fallbackTitle: 'Map child 301',
    fallbackUrl: 'https://github.com/org/repo/issues/301',
    scope: {},
    containerKind: 'map',
    api: noopApi,
    sync: noopSync,
    host: noopHost,
    locale: 'zh',
    tr,
    renderPrompt,
    promptText: 'Do map task 301',
    actionId: 'research',
    actionLabel: '调研推进',
    actionDisabled: false,
    onClose: () => {},
    onDeliverPrompt: async (text: string, opts: any) => { drawerDeliveries.push({ text, opts }); return { ok: true, via: 'new-session' }; },
    onTicketWorktree: async (input: any) => { drawerWorktrees.push(input); return { ok: true, via: 'new-session' }; },
    flashToast: () => {},
    linkedPR: { label: 'PR #88', url: 'https://github.com/org/repo/pull/88' },
    onOpenOrcaChecks: () => {},
  }));
  assert.equal(drawerHtml.includes('ms-detail-actions-bar'), false);
  assert.equal(drawerHtml.includes('map-v2-detail-action-context'), false);
  assert.ok(drawerHtml.includes('class="ms-detail-footer"'));
  assert.ok(drawerHtml.includes('data-testid="map-v2-detail-linked-pr"') && drawerHtml.includes('PR #88'));
  assert.ok(drawerHtml.includes('data-testid="map-v2-detail-orca-checks-btn"'));
  assert.equal(spy.capturedSplitProps.length, 1);
  spy.capturedSplitProps[0].onQuickDispatch();
  spy.capturedSplitProps[0].onForceNewTerminal();
  spy.capturedSplitProps[0].onConfirmDispatch();
  spy.capturedSplitProps[0].onDispatchWithAgent('claude');
  spy.capturedSplitProps[0].onTicketWorktree({ createCopy: false });
  assert.equal(drawerDeliveries.length, 4);
  for (const call of drawerDeliveries) {
    assert.equal(call.opts.ticketKey, '301');
    assert.equal(call.opts.actionKey, 'map:301:research');
    assert.equal(call.opts.issueUrl, 'https://github.com/org/repo/issues/301');
  }
  assert.equal(drawerDeliveries[1].opts.forceNewTerminal, true);
  assert.equal(drawerDeliveries[3].opts.forceNewTerminal, true);
  assert.equal(drawerWorktrees[0].ticketKey, '301');
  assert.equal(drawerWorktrees[0].actionKey, 'map:301:research');
  assert.equal(drawerWorktrees[0].issueUrl, 'https://github.com/org/repo/issues/301');

  // Archived map drawer with empty prompt omits DetailShell.footer
  const archivedDrawerHtml = spy.renderToStaticMarkup(spy.createElement(spy.MapTicketDetailDrawer, {
    activeCwd: '/repo',
    ticketKey: '302',
    fallbackTitle: 'Archived map',
    fallbackUrl: '/repo/.scratch/m1/map.md',
    scope: {},
    archived: true,
    isContainerSelf: true,
    api: noopApi,
    sync: noopSync,
    host: noopHost,
    locale: 'zh',
    tr,
    promptText: '',
    actionLabel: '推进地图',
    actionDisabled: true,
    onClose: () => {},
    onDeliverPrompt: async () => ({ ok: true, via: 'new-session' }),
    flashToast: () => {},
  }));
  assert.equal(archivedDrawerHtml.includes('class="ms-detail-footer"'), false, 'FS-11: archived drawer without prompt renders no footer');

  // Entries 4 & 5: MapProfileHeader (container action + stable id) & MapTicketCard (all 5 handlers) inside MapV2Feature
  const mapStore = spy.createClientStore({ initialTab: 'map-v2', initialPrefs: { 'matt-deck:locale': 'zh' } });
  const cwd = '/repo';
  mapStore.setWorkspaces([{ cwd, name: 'repo', backendId: 'github', active: true }], cwd);
  mapStore.setActiveWorkspace(cwd, 'follow', 1);
  mapStore.applySnapshotRead(cwd, {
    cwd,
    rev: 1,
    backendId: 'github',
    snapshot: {
      issues: [],
      maps: [{
        key: '500',
        number: 500,
        type: 'map',
        title: 'Remote Map 500',
        state: 'OPEN',
        url: 'https://github.com/org/repo/issues/500',
        tickets: [
          { key: '501', number: 501, title: 'Remote child', state: 'OPEN', labels: ['ready-for-agent'], url: 'https://github.com/org/repo/issues/501' },
          { key: '502', number: 502, title: 'Local child', state: 'OPEN', labels: ['ready-for-agent'], url: '/repo/.scratch/m500/502.md' },
        ],
        stats: { total: 2, open: 2, closed: 0 },
      }],
    },
  });
  const mapDeliveries: any[] = [];
  const mapWorktrees: any[] = [];
  spy.capturedSplitProps.length = 0;
  spy.capturedHeaderProps.length = 0;
  const mapHtml = spy.renderToStaticMarkup(spy.createElement(spy.MapV2Feature, {
    store: mapStore,
    api: noopApi,
    rpc: noopRpc,
    host: noopHost,
    sync: noopSync,
    locale: 'zh',
    tr,
    renderPrompt,
    activeCwd: cwd,
    flashToast: () => {},
    deliverPrompt: async (text: string, opts: any) => { mapDeliveries.push({ text, opts }); return { ok: true, via: 'new-session' }; },
    navigateTab: () => {},
    onTicketWorktree: async (input: any) => { mapWorktrees.push(input); return { ok: true, via: 'new-session' }; },
  }));
  assert.equal(mapHtml.includes('map-v2-refresh-btn'), false, 'FS-14: redundant map refresh button removed');
  assert.equal(mapHtml.includes('map-v2-card-detail-501'), false, 'FS-14: redundant map card detail button removed');
  assert.ok(mapHtml.includes('data-testid="map-v2-card-open-501"'), 'FS-14: map card title button preserved');
  assert.ok(mapHtml.includes('data-testid="map-v2-header-more"'), 'FS-14 C5: archive/source collapsed into ··· menu');

  // Entry 4: MapProfileHeader.onTriggerContainerAction
  assert.equal(spy.capturedHeaderProps.length, 1);
  spy.capturedHeaderProps[0].onTriggerContainerAction();
  assert.equal(mapDeliveries[0].opts.ticketKey, '500');
  assert.equal(mapDeliveries[0].opts.actionKey, 'map-container:500:map-execute');
  assert.equal(mapDeliveries[0].opts.issueUrl, 'https://github.com/org/repo/issues/500');

  // Entry 5: MapTicketCard all 5 handlers (remote 501 vs local 502)
  assert.equal(spy.capturedSplitProps.length, 2);
  mapDeliveries.length = 0;
  mapWorktrees.length = 0;
  spy.capturedSplitProps[0].onQuickDispatch();
  spy.capturedSplitProps[0].onForceNewTerminal();
  spy.capturedSplitProps[0].onConfirmDispatch();
  spy.capturedSplitProps[0].onDispatchWithAgent('codex');
  spy.capturedSplitProps[0].onTicketWorktree({ createCopy: false });
  assert.equal(mapDeliveries.length, 4);
  for (const call of mapDeliveries) {
    assert.equal(call.opts.ticketKey, '501');
    assert.equal(call.opts.actionKey, 'map:501:implement');
    assert.equal(call.opts.issueUrl, 'https://github.com/org/repo/issues/501');
  }
  assert.equal(mapDeliveries[1].opts.forceNewTerminal, true);
  assert.equal(mapDeliveries[3].opts.forceNewTerminal, true);
  assert.equal(mapWorktrees[0].ticketKey, '501');
  assert.equal(mapWorktrees[0].actionKey, 'map:501:implement');
  assert.equal(mapWorktrees[0].issueUrl, 'https://github.com/org/repo/issues/501');

  // Local child 502 must omit issueUrl
  mapDeliveries.length = 0;
  mapWorktrees.length = 0;
  spy.capturedSplitProps[1].onQuickDispatch();
  spy.capturedSplitProps[1].onTicketWorktree({ createCopy: false });
  assert.equal(mapDeliveries[0].opts.ticketKey, '502');
  assert.equal('issueUrl' in mapDeliveries[0].opts, false);
  assert.equal('issueUrl' in mapWorktrees[0], false);

  // buildContainerPromptPayload emits all 5 stable action ids
  const mkContainer = (kind: 'map' | 'spec') => ({
    id: ':1', key: '1', effortId: '', kind, title: 'T', destination: '', state: 'open', url: '', stats: null, row: {},
  });
  assert.equal(ui.buildContainerPromptPayload({ container: mkContainer('spec'), total: 0, closed: 0, locale: 'zh', renderPrompt }).id, 'spec-split');
  assert.equal(ui.buildContainerPromptPayload({ container: mkContainer('spec'), total: 3, closed: 3, locale: 'zh', renderPrompt }).id, 'spec-complete');
  assert.equal(ui.buildContainerPromptPayload({ container: mkContainer('spec'), total: 3, closed: 1, locale: 'zh', renderPrompt }).id, 'spec-execute');
  assert.equal(ui.buildContainerPromptPayload({ container: mkContainer('map'), total: 2, closed: 2, locale: 'zh', renderPrompt }).id, 'map-complete');
  assert.equal(ui.buildContainerPromptPayload({ container: mkContainer('map'), total: 2, closed: 0, locale: 'zh', renderPrompt }).id, 'map-execute');
});

test('FS-12 / FS-13 / FS-14 static & SSR contract: slim SplitDispatch menu, single Board + 新建, NewDemand header, CSS anti-bleed, zero global hack', async () => {
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const panelRoot = path.join(pkgRoot, 'src', 'panel');
  const ui = await loadUiBundle();

  // 1. SplitDispatchButton source: zero persistent workspace settings, zero ticket-worktree-more, menu scroll guard present
  const splitSrc = await fs.readFile(path.join(panelRoot, 'shared', 'SplitDispatchButton.tsx'), 'utf8');
  assert.equal(splitSrc.includes("'ws-mode'"), false, 'FS-12: ws-mode stripped from SplitDispatchButton');
  assert.equal(splitSrc.includes("'ws-autofocus'"), false, 'FS-12: ws-autofocus stripped from SplitDispatchButton');
  assert.equal(splitSrc.includes("'ws-reset'"), false, 'FS-12: ws-reset stripped from SplitDispatchButton');
  assert.equal(splitSrc.includes("'ticket-worktree-more'"), false, 'FS-12: ticket-worktree-more flattened');
  assert.equal(splitSrc.includes('ms-dropdown-footer-reset'), false, 'FS-12: writable footer reset button removed');
  assert.ok(splitSrc.includes('menuRef.current?.contains(target)'), 'FS-12: scroll listener allows scrolling inside dropdown menu');
  assert.ok(splitSrc.includes('installedAgents.length >= 2'), 'FS-12: agent section only renders when >=2 installed agents');

  // 2. delivery-modal.css: #69 micro-adjustment #2 (margin not padding on clamped preview + overflow: hidden on auto-grow textarea)
  const deliveryCss = await fs.readFile(path.join(panelRoot, 'styles', 'delivery-modal.css'), 'utf8');
  assert.ok(deliveryCss.includes('-webkit-line-clamp: 3'));
  assert.ok(deliveryCss.includes('padding: 0;') && deliveryCss.includes('margin: var(--ms-space-8) var(--ms-space-10);'));
  assert.ok(deliveryCss.includes('overflow: hidden;'));

  // 3. map-v2/index.tsx: zero legacy global WorkRoute subtab hack
  const mapIndexSrc = await fs.readFile(path.join(panelRoot, 'features', 'map-v2', 'index.tsx'), 'utf8');
  assert.equal(mapIndexSrc.includes('__msDeckPendingWorkRouteSubTab'), false, 'FS-14: global subtab hack removed');
  assert.equal(mapIndexSrc.includes('ms-deck:open-orchestration'), false, 'FS-14: custom event hack removed');

  // 4. BoardFilters: single "+ 新建" button, no fake split
  const filtersHtml = ui.renderToStaticMarkup(ui.createElement(ui.BoardFilters, {
    locale: 'zh',
    tr: (k: string) => k,
    backendId: 'github',
    rev: 1,
    refreshing: false,
    draft: { searchQuery: '', filterState: 'open', quickFilter: 'all', filterLabels: [], selectedTicketKey: null, commentDraft: '' },
    counts: { total: 1, open: 1, closed: 0, all: 1, ready: 1, bug: 0, triage: 0 },
    availableLabels: [],
    colorByLabelLower: {},
    onUpdateDraft: () => {},
    onRefresh: () => {},
    onOpenCreate: () => {},
    onOpenLabelColors: () => {},
    newDemandOpen: false,
    onToggleNewDemand: () => {},
  }));
  assert.equal(filtersHtml.includes('ms-board-new-split'), false, 'FS-14: fake split removed from BoardFilters');
  assert.ok(filtersHtml.includes('data-testid="new-demand-toggle-btn"'));
  assert.ok(filtersHtml.includes('ms-long-cta">+ 新建</span>') && filtersHtml.includes('ms-short-cta">新建</span>'));

  // 5. NewDemandCards: header contains manual ticket CTA (board-open-create-btn) + 24px Lucide x close button
  const demandHtml = ui.renderToStaticMarkup(ui.createElement(ui.NewDemandCards, {
    locale: 'zh',
    activeCwd: '/repo',
    renderPrompt: (id: string) => id,
    onDeliverPrompt: async () => ({ ok: true, via: 'new-session' }),
    onClose: () => {},
    onOpenCreate: () => {},
  }));
  assert.ok(demandHtml.includes('data-testid="board-open-create-btn"') && demandHtml.includes('手动建票'));
  assert.ok(demandHtml.includes('data-testid="new-demand-close-btn"') && demandHtml.includes('<svg'));
});
