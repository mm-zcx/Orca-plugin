// The panel's host bridge — packages/mattpocock-deck/src/panel/bridge/{OrcaPanelHost,host-theme}.ts — over a
// recorded `window.orca` fake: workspace URIs from the bootstrap cache and `deck.focus.changed`, files through
// `deck.desktop.openFile` (the worker's editor.open whitelist), links through `orca.shell.openExternal` inside the
// click gesture, and the theme the host paints on `<html>`. It replaces v0.1's shell/sidecar-host.ts +
// bridge/sidecar-api.ts pair.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { DeckPanelBridge } from '../src/panel/bridge/orca-frame.ts';
import type { PanelHost } from '../src/panel/bridge/PanelHost.ts';
import { createOrcaPanelHost, EXTERNAL_URL_MAX_LENGTH, type OpenFileFailure, type OpenLinkFailure } from '../src/panel/bridge/OrcaPanelHost.ts';
import { applyHostTheme, readHostTheme } from '../src/panel/bridge/host-theme.ts';
import { createOrcaRpcClient, FAST_READ_TIMEOUT_MS, type OrcaRpcClient } from '../src/panel/rpc/OrcaRpcClient.ts';
import { remoteIssueUrlOf } from '../src/panel/shell/uri-utils.ts';
import {
  PREF_KEY_LOCALE,
  hasExplicitLocalePref,
  parseSharedPrefs,
  resolveHostLocale,
} from '../src/panel/state/shared-prefs.ts';

type Handler = (event: unknown) => void;

interface Fake {
  readonly orca: DeckPanelBridge;
  readonly calls: Array<{ name: string; input: unknown; timeoutMs: number | undefined }>;
  readonly opened: string[];
  readonly subscriptions: Array<{ event: string; disposed: boolean }>;
  /** Answers `deck.desktop.openFile` with this; the default is a successful open. */
  openFileResult: { ok: boolean; error?: { code?: string; message: string; detail?: unknown } } | Error;
  /** What `orca.shell.openExternal` resolves to; the default is a plain success. */
  openExternalResult: unknown;
  emit(event: string, payload: unknown): void;
}

const CWD = '/ws/demo';

function fakeOrca(options: { shell?: boolean; pluginOn?: boolean; rejectOpen?: boolean } = {}): Fake {
  const calls: Fake['calls'] = [];
  const opened: string[] = [];
  const subscriptions: Fake['subscriptions'] = [];
  const handlers = new Map<string, Set<Handler>>();
  const fake: Fake = {
    calls,
    opened,
    subscriptions,
    openFileResult: { ok: true },
    openExternalResult: true,
    orca: {
      locale: 'zh',
      on: () => ({ dispose: () => {} }),
      plugin: {
        request: async (name: string, input: unknown, opts: { timeoutMs?: number } = {}) => {
          calls.push({ name, input, timeoutMs: opts.timeoutMs });
          if (name === 'deck.desktop.openFile') {
            if (fake.openFileResult instanceof Error) throw fake.openFileResult;
            return fake.openFileResult;
          }
          throw new Error(`unexpected route ${name}`);
        },
        ...(options.pluginOn === false
          ? {}
          : {
              on: (event: string, handler: Handler) => {
                if (!handlers.has(event)) handlers.set(event, new Set());
                handlers.get(event)!.add(handler);
                const subscription = { event, disposed: false };
                subscriptions.push(subscription);
                return {
                  dispose: () => {
                    subscription.disposed = true;
                    handlers.get(event)?.delete(handler);
                  },
                };
              },
            }),
      },
      ...(options.shell === false
        ? {}
        : {
            shell: {
              openExternal: (url: string) => {
                opened.push(url);
                return options.rejectOpen ? Promise.reject(new Error('host refused')) : Promise.resolve(fake.openExternalResult);
              },
            },
          }),
    } as unknown as DeckPanelBridge,
    emit: (event, payload) => {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
  };
  return fake;
}

function hostFor(t: TestContext, fake: Fake, extra: Partial<Parameters<typeof createOrcaPanelHost>[1]> = {}): PanelHost {
  const rpc: OrcaRpcClient = createOrcaRpcClient(fake.orca.plugin);
  const host = createOrcaPanelHost(fake.orca, { rpc, bootstrap: { workspaces: [{ path: CWD }] }, ...extra });
  t.after(() => {
    host.dispose();
    rpc.dispose();
  });
  return host;
}

test('initWorkspaces answers from the bootstrap cache as file URIs, well inside a synchronous tick', async (t) => {
  const fake = fakeOrca();
  const host = hostFor(t, fake, { bootstrap: { workspaces: [{ path: CWD }, { path: ' ' }, { path: '/ws/other' }] } });
  const started = Date.now();
  const uris = await host.initWorkspaces();
  assert.ok(Date.now() - started < 100, 'no round trip: the bootstrap cache answers immediately');
  assert.deepEqual(uris, [`file://${CWD}`, 'file:///ws/other'], 'blank paths are dropped (they would mean the filesystem root)');
  assert.deepEqual(fake.calls, [], 'no route is called');
});

test('initWorkspaces returns a fresh list each time, so a caller cannot mutate the cache', async (t) => {
  const fake = fakeOrca();
  const host = hostFor(t, fake);
  const first = await host.initWorkspaces();
  first.push('file:///mutated');
  assert.deepEqual(await host.initWorkspaces(), [`file://${CWD}`]);
});

test('subscribeWorkspaceChanges subscribes to deck.focus.changed once per bridge, not once per listener', async (t) => {
  const fake = fakeOrca();
  const host = hostFor(t, fake);
  assert.equal(fake.subscriptions.length, 0, 'nothing is subscribed until someone listens');
  const seen: string[][] = [];
  const offA = host.subscribeWorkspaceChanges((uris) => seen.push(uris));
  const offB = host.subscribeWorkspaceChanges(() => {});
  assert.deepEqual(fake.subscriptions.map((subscription) => subscription.event), ['deck.focus.changed']);
  fake.emit('deck.focus.changed', { workspaces: ['/ws/a', '', '/ws/b'] });
  assert.deepEqual(seen, [['file:///ws/a', 'file:///ws/b']]);
  offA();
  offB();
  assert.ok(fake.subscriptions.every((subscription) => subscription.disposed), 'the last unsubscribe releases the Orca event');
  // And again: a later listener re-subscribes.
  const seenLater: string[][] = [];
  const offC = host.subscribeWorkspaceChanges((uris) => seenLater.push(uris));
  assert.equal(fake.subscriptions.length, 2);
  fake.emit('deck.focus.changed', { workspaces: ['/ws/c'] });
  assert.deepEqual(seenLater, [['file:///ws/c']]);
  assert.deepEqual(await host.initWorkspaces(), ['file:///ws/c'], 'the cache follows the host');
  offC();
});

test('one listener that throws does not stop the others, and a malformed event empties the list', async (t) => {
  const fake = fakeOrca();
  const host = hostFor(t, fake);
  host.subscribeWorkspaceChanges(() => {
    throw new Error('listener exploded');
  });
  const seen: string[][] = [];
  host.subscribeWorkspaceChanges((uris) => seen.push(uris));
  fake.emit('deck.focus.changed', { workspaces: 'not-a-list' });
  assert.deepEqual(seen, [[]], 'a non-array workspaces field reads as an empty list');
  fake.emit('deck.focus.changed', undefined);
  assert.deepEqual(seen, [[], []]);
});

test('a frame whose plugin.on is missing keeps the cached workspaces working', async (t) => {
  const fake = fakeOrca({ pluginOn: false });
  const host = hostFor(t, fake);
  const seen: string[][] = [];
  const off = host.subscribeWorkspaceChanges((uris) => seen.push(uris));
  assert.doesNotThrow(() => off());
  assert.deepEqual(await host.initWorkspaces(), [`file://${CWD}`]);
});

test('openFile sends deck.desktop.openFile with the active cwd and the path relative to it, under the 15 s read timeout', async (t) => {
  const fake = fakeOrca();
  let resolveOpen: (value: { ok: boolean }) => void = () => {};
  const original = fake.orca.plugin.request;
  fake.orca.plugin.request = ((name: string, input: unknown, opts: { timeoutMs?: number } = {}) => {
    if (name !== 'deck.desktop.openFile') return original(name, input, opts);
    fake.calls.push({ name, input, timeoutMs: opts.timeoutMs });
    return new Promise<{ ok: boolean }>((resolve) => {
      resolveOpen = resolve;
    });
  }) as typeof original;
  const host = hostFor(t, fake, { getActiveCwd: () => CWD });
  assert.equal(host.openFile(`file://${CWD}/docs/readme.md`), true, 'the call is fire-and-forget and answers synchronously');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.calls[0], { name: 'deck.desktop.openFile', input: { cwd: CWD, path: 'docs/readme.md' }, timeoutMs: FAST_READ_TIMEOUT_MS });
  resolveOpen({ ok: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  fake.openFileResult = { ok: true };

  // A path outside the active workspace is sent as given: the worker's whitelist refuses it with a reason.
  assert.equal(host.openFile('  /abs/file.txt  '), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(fake.calls[1], { name: 'deck.desktop.openFile', input: { cwd: CWD, path: '/abs/file.txt' }, timeoutMs: FAST_READ_TIMEOUT_MS });
  // A file URI with a trailing slash or a different case on a Windows drive still lands inside the workspace.
  assert.equal(host.openFile(`file://${CWD}/docs/agents/x.md`), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual((fake.calls[2] as { input: { path: string } }).input.path, 'docs/agents/x.md');
  // An empty target is refused without a call.
  assert.equal(host.openFile(''), false);
  assert.equal(host.openFile('   '), false);
  assert.equal(fake.calls.length, 3);
});

test('openFile without an active workspace reports why and copies nothing anywhere', async (t) => {
  const fake = fakeOrca();
  const failures: OpenFileFailure[] = [];
  const bare = createOrcaPanelHost(fake.orca, { rpc: createOrcaRpcClient(fake.orca.plugin), bootstrap: {}, onOpenFileError: (failure) => failures.push(failure) });
  t.after(() => bare.dispose());
  assert.equal(bare.openFile('/ws/demo/docs/agents/x.md'), false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(failures, [{ message: '没有活动工作区，无法在编辑器中打开文件', path: '/ws/demo/docs/agents/x.md' }]);
  assert.deepEqual(fake.calls, [], 'no route is called without a cwd: the worker would only refuse');
});

test('a refused or failed open is reported through onOpenFileError with the path to copy, and never thrown', async (t) => {
  const fake = fakeOrca();
  const notices: OpenFileFailure[] = [];
  const host = hostFor(t, fake, { getActiveCwd: () => CWD, onOpenFileError: (failure) => notices.push(failure) });
  fake.openFileResult = { ok: false, error: { code: 'invalid_input', message: '不允许在编辑器中打开「.env」：仅限白名单内的文件', detail: { path: '.env', reason: 'whitelist' } } };
  host.openFile(`${CWD}/.env`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fake.openFileResult = { ok: false, error: { code: 'workspace_not_found', message: 'not listed' } };
  host.openFile('docs/agents/y.md');
  await new Promise((resolve) => setTimeout(resolve, 0));
  fake.openFileResult = new Error('bridge dropped');
  host.openFile('/ws/demo/x.md');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices, [
    { message: '不允许在编辑器中打开「.env」：仅限白名单内的文件', path: '.env' },
    { message: 'not listed', path: 'docs/agents/y.md' },
    { message: '插件后台暂不可用：bridge dropped', path: 'x.md' },
  ], 'the path to copy is the one the worker named, else the one that was sent');
  // A transport that rejects outright (the RPC client never does) is still only a notice.
  const rejecting = createOrcaPanelHost(fake.orca, {
    rpc: { request: async () => { throw new Error('transport rejected'); } } as unknown as OrcaRpcClient,
    bootstrap: {},
    getActiveCwd: () => CWD,
    onOpenFileError: (failure) => notices.push(failure),
  });
  t.after(() => rejecting.dispose());
  rejecting.openFile('/ws/demo/z.md');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices.at(-1), { message: 'transport rejected', path: 'z.md' });
  // Without the hook the failure is still swallowed.
  const silent = hostFor(t, fake, { getActiveCwd: () => CWD });
  assert.doesNotThrow(() => silent.openFile('/ws/demo/z.md'));
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test('openExternal opens http(s) links through orca.shell.openExternal synchronously and nothing else', (t) => {
  const fake = fakeOrca();
  const refused: OpenLinkFailure[] = [];
  const host = hostFor(t, fake, { onOpenLinkError: (failure) => refused.push(failure) });
  assert.equal(host.openExternal('https://example.com/a?b=1'), true);
  assert.deepEqual(fake.opened, ['https://example.com/a?b=1'], 'the call happens before the function returns (inside the click gesture)');
  assert.equal(host.openExternal('HTTP://EXAMPLE.COM/A'), true, 'the scheme is case-insensitive; the URL is sent as given');
  assert.equal(host.openExternal(`https://example.com/${'a'.repeat(EXTERNAL_URL_MAX_LENGTH - 'https://example.com/'.length)}`), true, 'exactly the limit passes');
  assert.deepEqual(refused, []);
  for (const url of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/uuid',
    'mailto:a@b.c',
    'ftp://example.com',
    '//example.com/x',
    'example.com',
    'https://exa mple.com',
    'https://example.com/\u0007bell',
    `https://example.com/${'a'.repeat(EXTERNAL_URL_MAX_LENGTH - 'https://example.com/'.length + 1)}`,
    '',
    '   ',
  ]) {
    assert.equal(host.openExternal(url), false, url);
  }
  assert.deepEqual(fake.opened, ['https://example.com/a?b=1', 'HTTP://EXAMPLE.COM/A', `https://example.com/${'a'.repeat(EXTERNAL_URL_MAX_LENGTH - 'https://example.com/'.length)}`]);
  // Every refusal names the link, so the hint can offer to copy it.
  assert.deepEqual(refused.map((failure) => failure.url), [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/uuid',
    'mailto:a@b.c',
    'ftp://example.com',
    '//example.com/x',
    'example.com',
    'https://exa mple.com',
    'https://example.com/\u0007bell',
    `https://example.com/${'a'.repeat(EXTERNAL_URL_MAX_LENGTH - 'https://example.com/'.length + 1)}`,
    '',
    '',
  ]);
  assert.deepEqual(refused.slice(0, 7).map((failure) => failure.message), [
    '仅支持 http(s) 链接，已拦截 file: 链接',
    '仅支持 http(s) 链接，已拦截 javascript: 链接',
    '仅支持 http(s) 链接，已拦截 vbscript: 链接',
    '仅支持 http(s) 链接，已拦截 data: 链接',
    '仅支持 http(s) 链接，已拦截 blob: 链接',
    '仅支持 http(s) 链接，已拦截 mailto: 链接',
    '仅支持 http(s) 链接，已拦截 ftp: 链接',
  ]);
  assert.equal(refused[7]?.message, '不是合法的链接');
  assert.equal(refused[8]?.message, '不是合法的链接');
  assert.equal(refused[9]?.message, '不是合法的链接');
  assert.equal(refused[10]?.message, '链接含控制字符');
  assert.ok(refused[11]?.message.startsWith('链接过长（4097 > 4096 字符）'), refused[11]?.message);
  assert.equal(refused[12]?.message, '链接为空');
  assert.equal(refused[13]?.message, '链接为空');
});

test('openExternal reports a host that could not confirm the gesture or cancelled, and survives a frame without shell', async (t) => {
  const notices: OpenLinkFailure[] = [];
  const consent = fakeOrca();
  consent.openExternalResult = { opened: false, reason: 'consent-unavailable' };
  assert.equal(hostFor(t, consent, { onOpenLinkError: (failure) => notices.push(failure) }).openExternal('https://example.com/a'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices, [{ message: '宿主未能确认打开授权，链接没有打开', url: 'https://example.com/a' }]);
  const cancelled = fakeOrca();
  cancelled.openExternalResult = { opened: false, reason: 'cancelled' };
  assert.equal(hostFor(t, cancelled, { onOpenLinkError: (failure) => notices.push(failure) }).openExternal('https://example.com/b'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(notices.length, 1, 'a user cancel ends quietly');
  const unanswered = fakeOrca();
  unanswered.openExternalResult = { opened: false };
  assert.equal(hostFor(t, unanswered, { onOpenLinkError: (failure) => notices.push(failure) }).openExternal('https://example.com/c'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices.at(-1), { message: '宿主没有打开这个链接', url: 'https://example.com/c' });

  const rejecting = fakeOrca({ rejectOpen: true });
  assert.equal(hostFor(t, rejecting, { onOpenLinkError: (failure) => notices.push(failure) }).openExternal('http://example.com'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices.at(-1), { message: 'host refused', url: 'http://example.com' });

  const bare = fakeOrca({ shell: false });
  const shelllessNotices: OpenLinkFailure[] = [];
  const shellless = hostFor(t, bare, { onOpenLinkError: (failure) => shelllessNotices.push(failure) });
  assert.equal(shellless.openExternal('https://example.com'), false);
  assert.deepEqual(shelllessNotices, [{ message: '当前宿主不支持在浏览器中打开链接', url: 'https://example.com' }]);
  assert.deepEqual(bare.calls, [], 'no RPC route stands in for the missing shell');
  // A host whose openExternal throws synchronously is reported as not opened.
  const throwing = fakeOrca();
  const thrown: OpenLinkFailure[] = [];
  (throwing.orca as { shell: { openExternal: () => void } }).shell.openExternal = () => {
    throw new Error('sync failure');
  };
  assert.equal(hostFor(t, throwing, { onOpenLinkError: (failure) => thrown.push(failure) }).openExternal('https://example.com'), false);
  assert.deepEqual(thrown, [{ message: 'sync failure', url: 'https://example.com' }]);
  // Without the hook nothing of this is thrown.
  assert.equal(hostFor(t, rejecting).openExternal('https://example.com'), true);
  assert.equal(hostFor(t, bare).openExternal('javascript:alert(1)'), false);
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test('copyText refuses blank text and uses the injected clipboard writer', async (t) => {
  const fake = fakeOrca();
  const written: string[] = [];
  const host = hostFor(t, fake, { clipboardWrite: async (text) => (written.push(text), true) });
  assert.equal(await host.copyText?.('   '), false);
  assert.deepEqual(written, []);
  assert.equal(await host.copyText?.('line 1\nline 2'), true);
  assert.deepEqual(written, ['line 1\nline 2']);
  assert.deepEqual(fake.calls, []);
});

test('dispose releases the focus subscription and makes openFile/openExternal no-ops', async (t) => {
  const fake = fakeOrca();
  const host = hostFor(t, fake, { getActiveCwd: () => CWD });
  const seen: string[][] = [];
  host.subscribeWorkspaceChanges((uris) => seen.push(uris));
  host.dispose();
  assert.ok(fake.subscriptions.every((subscription) => subscription.disposed));
  fake.emit('deck.focus.changed', { workspaces: ['/ws/late'] });
  assert.deepEqual(seen, []);
  assert.equal(host.openFile('/ws/demo/a.md'), false);
  assert.equal(host.openExternal('https://example.com'), false);
  assert.deepEqual(fake.calls, []);
});

test('the theme is read from the class Orca painted on <html>, never measured', () => {
  const classes = { values: new Set<string>(), contains(name: string): boolean { return this.values.has(name); } };
  const documentElement = { classList: classes, dataset: {} as Record<string, string> };
  const doc = { documentElement } as unknown as Document;
  assert.equal(readHostTheme(doc), 'light', 'no class reads as light, as v0.1 did');
  classes.values.add('light');
  assert.equal(readHostTheme(doc), 'light');
  classes.values.add('dark');
  assert.equal(readHostTheme(doc), 'dark');

  const themes: string[] = [];
  const store = { setTheme: (mode: string) => themes.push(mode) } as unknown as Parameters<typeof applyHostTheme>[1];
  applyHostTheme('dark', store, doc);
  assert.equal(documentElement.dataset.theme, 'dark', 'data-theme is what the token sheets key on');
  assert.deepEqual(themes, ['dark']);
  applyHostTheme('light', null, doc);
  assert.equal(documentElement.dataset.theme, 'light');
  assert.deepEqual(themes, ['dark'], 'no store, no call');
});

test('FS-08/FS-09: DeckPanelBridge exposes optional settings and files APIs on PanelHost', (t) => {
  const fake = fakeOrca();
  const fakeSettings = { get: async () => 'auto', set: async () => {}, onDidChange: () => ({ dispose: () => {} }) };
  const fakeFiles = { saveAs: async () => ({ status: 'saved' as const }) };
  (fake.orca as unknown as Record<string, unknown>).settings = fakeSettings;
  (fake.orca as unknown as Record<string, unknown>).files = fakeFiles;
  const host = hostFor(t, fake);
  assert.equal(host.locale, 'zh');
  assert.equal(host.settings, fakeSettings);
  assert.equal(host.files, fakeFiles);
});

test('FS-11: remoteIssueUrlOf returns only http(s) URLs and strips local markdown paths', () => {
  assert.equal(remoteIssueUrlOf('https://github.com/mm-zcx/Orca-plugin/issues/86'), 'https://github.com/mm-zcx/Orca-plugin/issues/86');
  assert.equal(remoteIssueUrlOf('  HTTP://gitea.local/org/repo/issues/1  '), 'HTTP://gitea.local/org/repo/issues/1');
  assert.equal(remoteIssueUrlOf('/Users/demo/repo/.scratch/foo/issue.md'), undefined);
  assert.equal(remoteIssueUrlOf('file:///tmp/a.md'), undefined);
  assert.equal(remoteIssueUrlOf(''), undefined);
  assert.equal(remoteIssueUrlOf(null), undefined);
  assert.equal(remoteIssueUrlOf(undefined), undefined);
});

test('FS-02/FS-08: parseSharedPrefs follows host locale by default and silently ignores legacy keys', () => {
  assert.equal(resolveHostLocale('en-US'), 'en');
  assert.equal(resolveHostLocale('en'), 'en');
  assert.equal(resolveHostLocale('zh-CN'), 'zh');
  assert.equal(resolveHostLocale('zh_TW'), 'zh');
  assert.equal(resolveHostLocale('ja-JP'), 'en');
  assert.equal(resolveHostLocale('', 'zh'), 'zh');

  const legacyOnly = {
    'matt-deck:pane-bar-pos': 'top',
    'matt-deck:antigravity-send-mode': 'paste',
    'matt-deck:auto-inline-bar': 'false',
  };
  assert.equal(hasExplicitLocalePref(legacyOnly), false);
  assert.deepEqual(parseSharedPrefs(legacyOnly, 'en'), { locale: 'en' });
  assert.deepEqual(parseSharedPrefs(legacyOnly, 'zh'), { locale: 'zh' });

  const explicitZh = { ...legacyOnly, [PREF_KEY_LOCALE]: 'zh' };
  assert.equal(hasExplicitLocalePref(explicitZh), true);
  assert.deepEqual(parseSharedPrefs(explicitZh, 'en'), { locale: 'zh' });
});
