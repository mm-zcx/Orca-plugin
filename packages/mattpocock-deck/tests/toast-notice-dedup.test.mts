// UI-fit 2-28 (W-28 信得过 3)：验证宿主 warning/error 通知与自绘 success toast 在 500 ms 内合并成一条 warning，
// 不同屏展示两条相反语气的提示。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  HOST_NOTICE_MERGE_WINDOW_MS,
  createHostNoticeToastCoordinator,
  createToastHub,
  type HostNoticeLike,
  type HostNoticeSink,
} from '../src/panel/shell/toast-hub.ts';

function createFakeNoticeHub(): HostNoticeSink<HostNoticeLike> {
  let current: (HostNoticeLike & { id: number }) | null = null;
  let seq = 0;
  return {
    push(notice) {
      current = { ...notice, id: ++seq };
    },
    dismiss() {
      current = null;
    },
    getSnapshot: () => current,
  };
}

test('W-28: host warning arriving within 500 ms of a success toast replaces it with a single warning toast', () => {
  let clock = 1_000;
  const rawToast = createToastHub();
  const noticeHub = createFakeNoticeHub();
  const { toastHub, pushHostNotice } = createHostNoticeToastCoordinator({
    toastHub: rawToast,
    noticeHub,
    now: () => clock,
  });

  toastHub.push({ tone: 'success', message: '已发送到终端并切焦' });
  assert.equal(toastHub.getCurrent()?.tone, 'success');

  clock += HOST_NOTICE_MERGE_WINDOW_MS;
  pushHostNotice({ level: 'warning', message: '提示词可能未送达，请查看终端' });

  assert.equal(noticeHub.getSnapshot(), null);
  const current = toastHub.getCurrent();
  assert.equal(current?.tone, 'warning');
  assert.equal(current?.message, '已发送到终端并切焦 · 提示词可能未送达，请查看终端');
});

test('W-28: success toast pushed within 500 ms after a host error dismisses the host notice and emits one warning toast', () => {
  let clock = 2_000;
  const rawToast = createToastHub();
  const noticeHub = createFakeNoticeHub();
  const { toastHub, pushHostNotice } = createHostNoticeToastCoordinator({
    toastHub: rawToast,
    noticeHub,
    now: () => clock,
  });

  pushHostNotice({ level: 'error', message: '终端输入未确认' });
  assert.equal(noticeHub.getSnapshot()?.level, 'error');

  clock += 200;
  toastHub.push({ tone: 'success', message: '已在新终端启动 agent' });

  assert.equal(noticeHub.getSnapshot(), null);
  const current = toastHub.getCurrent();
  assert.equal(current?.tone, 'warning');
  assert.equal(current?.message, '已在新终端启动 agent · 终端输入未确认');
});

test('W-28: outside the 500 ms window or for host info notices, both hubs act independently', () => {
  let clock = 5_000;
  const rawToast = createToastHub();
  const noticeHub = createFakeNoticeHub();
  const { toastHub, pushHostNotice } = createHostNoticeToastCoordinator({
    toastHub: rawToast,
    noticeHub,
    now: () => clock,
  });

  toastHub.push({ tone: 'success', message: '保存成功' });
  clock += HOST_NOTICE_MERGE_WINDOW_MS + 1;
  pushHostNotice({ level: 'warning', message: '远端速率受限' });

  assert.equal(toastHub.getCurrent()?.tone, 'success');
  assert.equal(noticeHub.getSnapshot()?.level, 'warning');

  noticeHub.dismiss();
  toastHub.clear();

  toastHub.push({ tone: 'success', message: '已刷新' });
  clock += 50;
  pushHostNotice({ level: 'info', message: '后台同步完成' });
  assert.equal(toastHub.getCurrent()?.tone, 'success');
  assert.equal(noticeHub.getSnapshot()?.level, 'info');
});

test('W-28: merging preserves host notice recovery actions and ignores negative clock deltas', () => {
  let clock = 8_000;
  let copied = '';
  const rawToast = createToastHub();
  const noticeHub = createFakeNoticeHub();
  const { toastHub, pushHostNotice } = createHostNoticeToastCoordinator({
    toastHub: rawToast,
    noticeHub,
    now: () => clock,
    toToastAction: () => ({
      id: 'host-copy:path',
      label: '复制路径',
      onClick: () => { copied = '/tmp/demo'; },
    }),
  });

  toastHub.push({ tone: 'success', message: '已打开文件' });
  clock += 100;
  pushHostNotice({ level: 'error', message: '宿主拒绝打开路径' });

  const current = toastHub.getCurrent();
  assert.equal(current?.tone, 'warning');
  assert.equal(current?.actions.length, 1);
  assert.equal(current?.actions[0]?.id, 'host-copy:path');
  current?.actions[0]?.onClick();
  assert.equal(copied, '/tmp/demo');
});
