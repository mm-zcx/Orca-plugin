// FS-10 & W-28：验证单通道 ToastHub + pushNoticeToToast + ToastBar：
//   1. 宿主 warning/error 通知与面板 success toast 在 500 ms 内自动合并成单条 warning（保留双方按钮）；
//   2. `pushNoticeToToast` 映射 info(3.5s) / warning(5s) / error(persist: true) 与 switchTab/copy 动作；
//   3. `ToastBar` 渲染 16px Lucide 语义图标与 data-tone/data-source/data-persist 属性。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import {
  HOST_NOTICE_MERGE_WINDOW_MS,
  TOAST_SUCCESS_MS,
  TOAST_WARNING_MS,
  createToastHub,
  pushNoticeToToast,
} from '../src/panel/shell/toast-hub.ts';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel');

interface ToastBarBundle {
  readonly ToastBar: (props: any) => unknown;
  readonly createElement: (...args: any[]) => unknown;
  readonly renderToStaticMarkup: (node: unknown) => string;
}

let cachedBundle: Promise<ToastBarBundle> | null = null;
function loadToastBarBundle(t: TestContext): Promise<ToastBarBundle> {
  cachedBundle ??= (async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-toast-'));
    const outfile = path.join(tmpDir, 'toast-bar.mjs');
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'));
    const reactExternals = {
      name: 'react-externals',
      setup(pluginBuild: any): void {
        pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({
          path: requireOfPackage.resolve(args.path),
          external: true,
        }));
      },
    };
    await build({
      stdin: {
        contents: `
          export { ToastBar } from './shell/ToastBar.tsx';
          export { createElement } from 'react';
          export { renderToStaticMarkup } from 'react-dom/server';
        `,
        resolveDir: PANEL_ROOT,
        loader: 'tsx',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
      plugins: [reactExternals],
    });
    return (await import(pathToFileURL(outfile).href)) as ToastBarBundle;
  })();
  return cachedBundle;
}

test('W-28 (FS-10): host warning arriving within 500 ms of a panel success toast merges into one warning toast', () => {
  let clock = 1_000;
  const hub = createToastHub({ now: () => clock });

  hub.push({ tone: 'success', source: 'panel', message: '已发送到终端并切焦' });
  assert.equal(hub.getCurrent()?.tone, 'success');
  assert.equal(hub.getCurrent()?.source, 'panel');

  clock += HOST_NOTICE_MERGE_WINDOW_MS;
  pushNoticeToToast(hub, { level: 'warning', message: '提示词可能未送达，请查看终端' });

  const current = hub.getCurrent();
  assert.equal(current?.tone, 'warning');
  assert.equal(current?.message, '已发送到终端并切焦 · 提示词可能未送达，请查看终端');
  assert.equal(current?.durationMs, TOAST_WARNING_MS);
});

test('W-28 (FS-10): panel success pushed within 500 ms after a host error merges into one warning toast and preserves actions', () => {
  let clock = 2_000;
  let copied = '';
  let panelClicked = false;
  const hub = createToastHub({ now: () => clock });

  pushNoticeToToast(
    hub,
    { level: 'error', message: '终端输入未确认', action: { kind: 'copy', what: 'path', text: '/tmp/demo' } },
    { isZh: true, copyText: async (text) => { copied = text; return true; } },
  );
  assert.equal(hub.getCurrent()?.tone, 'danger');
  assert.equal(hub.getCurrent()?.persist, true);

  clock += 200;
  hub.push({
    tone: 'success',
    source: 'panel',
    message: '已在新终端启动 agent',
    actions: [{ id: 'panel-focus', label: '查看', onClick: () => { panelClicked = true; } }],
  });

  const current = hub.getCurrent();
  assert.equal(current?.tone, 'warning');
  assert.equal(current?.persist, true);
  assert.equal(current?.message, '已在新终端启动 agent · 终端输入未确认');
  assert.equal(current?.actions.length, 2);
  current?.actions.find((a) => a.id === 'panel-focus')?.onClick();
  current?.actions.find((a) => a.id === 'host-copy:path')?.onClick();
  assert.equal(panelClicked, true);
  assert.equal(copied, '/tmp/demo');
});

test('W-28 (FS-10): outside 500 ms window or for host info notices, no opposite-tone merge occurs', () => {
  let clock = 5_000;
  const hub = createToastHub({ now: () => clock });

  hub.push({ tone: 'success', source: 'panel', message: '保存成功' });
  clock += HOST_NOTICE_MERGE_WINDOW_MS + 1;
  pushNoticeToToast(hub, { level: 'warning', message: '远端速率受限' });

  assert.equal(hub.getCurrent()?.tone, 'warning');
  assert.equal(hub.getCurrent()?.message, '远端速率受限', 'outside 500 ms window replaces rather than concatenating');

  hub.clear();
  hub.push({ tone: 'success', source: 'panel', message: '已刷新' });
  clock += 50;
  pushNoticeToToast(hub, { level: 'info', message: '后台同步完成' });
  assert.equal(hub.getCurrent()?.tone, 'info');
  assert.equal(hub.getCurrent()?.durationMs, TOAST_SUCCESS_MS);
  assert.equal(hub.getCurrent()?.message, '后台同步完成');
});

test('FS-10: pushNoticeToToast routes switchTab actions and sets level durations (info 3.5s, warning 5s, error persist)', () => {
  const hub = createToastHub();
  const switched: string[] = [];

  pushNoticeToToast(
    hub,
    { level: 'info', message: '快照已更新', action: { kind: 'switchTab', tab: 'checks' } },
    { isZh: true, onSwitchTab: (tab) => switched.push(tab) },
  );
  const infoToast = hub.getCurrent();
  assert.equal(infoToast?.tone, 'info');
  assert.equal(infoToast?.persist, false);
  assert.equal(infoToast?.durationMs, TOAST_SUCCESS_MS);
  assert.equal(infoToast?.actions[0]?.testId, 'orca-notice-action');
  infoToast?.actions[0]?.onClick();
  assert.deepEqual(switched, ['checks']);

  pushNoticeToToast(hub, { level: 'warning', message: '即将限流' });
  assert.equal(hub.getCurrent()?.tone, 'warning');
  assert.equal(hub.getCurrent()?.persist, false);
  assert.equal(hub.getCurrent()?.durationMs, TOAST_WARNING_MS);

  pushNoticeToToast(hub, { level: 'error', message: '连接失败' });
  assert.equal(hub.getCurrent()?.tone, 'danger');
  assert.equal(hub.getCurrent()?.persist, true);
});

test('FS-10: ToastBar SSR renders semantic Lucide icon and single-channel testids', async (t) => {
  const b = await loadToastBarBundle(t);
  const hub = createToastHub();
  pushNoticeToToast(hub, { level: 'warning', message: '发现未同步技能' });
  const html = b.renderToStaticMarkup(b.createElement(b.ToastBar, { hub, locale: 'zh' }));
  assert.ok(html.includes('data-testid="shell-toast-layer"'));
  assert.ok(html.includes('data-testid="shell-toast"'));
  assert.ok(html.includes('data-tone="warning"'));
  assert.ok(html.includes('data-source="host"'));
  assert.ok(html.includes('class="ms-toast-icon is-warning"'));
  assert.ok(html.includes('<svg'), 'renders 16px Lucide semantic icon');
  assert.ok(!html.includes('orca-notice-toast'), 'legacy dual-channel NoticeToast markup is gone');
});
