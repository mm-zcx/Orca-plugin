/// <reference path="./shared/css.d.ts" />
// Entry of the Orca panel bundle. Everything under src/panel is Orca-native: the shell, state and
// features talk to the worker through rpc/OrcaRpcClient and to the host through bridge/PanelHost.
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { OrcaFrameApi } from 'orca/frame';

import type {} from '../../../../plugins/mattpocock-deck/src/protocol.ts';
import type {
  DeckBootstrapData,
  DeckChangedEvent,
  DeckNoticeEvent,
  NavigationIntent,
  NavigationIntentView,
  WorkRouteSnapshotData,
} from '../../../../plugins/mattpocock-deck/src/orca-types.ts';

import './styles/tokens.css';
import './styles/base.css';
import './styles/pixel-cards.css';
import './styles/board.css';
import './styles/map-v2.css';
import './styles/skills.css';
import './styles/checks-settings.css';
import './styles/narrow-pane.css';
import './styles/orca.css';

import { createDeckApiClient, type DeckApiClient } from './rpc/DeckApiClient.ts';
import { createOrcaRpcClient, HOST_BRIDGE_MISSING, type OrcaRpcClient } from './rpc/OrcaRpcClient.ts';
import { createOrcaPanelHost } from './bridge/OrcaPanelHost.ts';
import { applyHostTheme, readHostTheme } from './bridge/host-theme.ts';
import type { PanelHost } from './bridge/PanelHost.ts';
import type { DeckPanelBridge } from './bridge/orca-frame.ts';
import { AppShell } from './shell/AppShell.tsx';
import { createHostNoticeToastCoordinator, createToastHub } from './shell/ToastBar.tsx';
import { Icon, type IconName } from './shared/icons.js';
import {
  canonicalizeWorkspaceCwd,
  createClientStore,
  useClientStore,
  type AppTabId,
  type WebClientStore,
} from './state/store.ts';
import { createSyncController, type SyncController } from './state/sync-controller.ts';

const BOOT_TIMEOUT_MS = 15_000;
const CHANGE_COALESCE_MS = 200;
const NOTICE_LINGER_MS = 5000;

export interface OrcaPanelApp {
  readonly root: Root;
  readonly store: WebClientStore;
  readonly rpc: OrcaRpcClient;
  readonly api: DeckApiClient;
  readonly host: PanelHost;
  readonly sync: SyncController;
  readonly bootstrap: DeckBootstrapData;
  dispose(): void;
}

type MsdWindow = Window & { __MSD_BOOTED__?: boolean };

/** Tells the boot watchdog in index.html that this script owns `#root`, whether or not mounting worked. */
function markBooted(): void {
  (window as MsdWindow).__MSD_BOOTED__ = true;
}

/** A notice the panel itself raises (the worker's `deck.notice` events use only the `switchTab` action). */
type PanelNoticeAction = NonNullable<DeckNoticeEvent['action']> | { readonly kind: 'copy'; readonly what: 'path' | 'link'; readonly text: string };
type PanelNotice = Omit<DeckNoticeEvent, 'action'> & { readonly action?: PanelNoticeAction };

interface ShownNotice extends Omit<DeckNoticeEvent, 'action'> {
  readonly id: number;
  readonly action?: PanelNoticeAction;
}

interface NoticeHub {
  readonly push: (notice: DeckNoticeEvent | PanelNotice) => void;
  readonly dismiss: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ShownNotice | null;
}

function createNoticeHub(): NoticeHub {
  const listeners = new Set<() => void>();
  let current: ShownNotice | null = null;
  let seq = 0;
  return {
    push(notice) {
      current = { ...notice, id: ++seq };
      for (const listener of Array.from(listeners)) listener();
    },
    dismiss() {
      if (current === null) return;
      current = null;
      for (const listener of Array.from(listeners)) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => current,
  };
}

function textOf(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { message?: unknown; code?: unknown };
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
    if (typeof record.code === 'string') return record.code;
  }
  return String(err);
}

/** Coalesces `deck.changed` pushes into one refresh of the active workspace. */
function createChangeRefresher(store: WebClientStore, sync: SyncController): { push(event: DeckChangedEvent): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: DeckChangedEvent | null = null;
  let running = false;

  const schedule = (): void => {
    // A refresh already in flight is not re-entered: wait for it, then drain what queued up behind it.
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, running ? CHANGE_COALESCE_MS : 0);
  };

  const flush = async (): Promise<void> => {
    const event = pending;
    if (!event) return;
    pending = null;
    running = true;
    try {
      const activeCwd = store.getState().view.activeCwd;
      if (activeCwd && canonicalizeWorkspaceCwd(activeCwd) === canonicalizeWorkspaceCwd(event.cwd)) {
        const changed = Array.isArray(event.changed) ? event.changed : [];
        if (changed.length === 0 || (changed.length === 1 && changed[0] === 'snapshot')) {
          await sync.pollOnce();
        } else {
          await sync.applyWriteRev(activeCwd);
        }
      }
    } finally {
      running = false;
    }
    if (pending !== null) schedule();
  };

  return {
    push(event) {
      pending = event;
      schedule();
    },
    stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

/** 2-16b：宿主通知按级别取 Lucide 图标（info / alert-triangle / circle-alert），颜色由 `.orca-notice-icon` 按 data-level 落。 */
const NOTICE_LEVEL_ICON: Record<PanelNotice['level'], IconName> = { info: 'info', warning: 'alert-triangle', error: 'circle-alert' };

function NoticeToast({ hub, store, copyText }: { readonly hub: NoticeHub; readonly store: WebClientStore; readonly copyText?: (text: string) => Promise<boolean> }) {
  const notice = React.useSyncExternalStore(hub.subscribe, hub.getSnapshot);
  const locale = useClientStore(store, (state) => state.view.prefs.locale);

  React.useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => hub.dismiss(), NOTICE_LINGER_MS);
    return () => clearTimeout(timer);
  }, [notice, hub]);

  if (!notice) return null;
  const isZh = locale !== 'en';
  const tabAction = notice.action?.kind === 'switchTab' ? notice.action : null;
  const copyAction = notice.action?.kind === 'copy' && copyText ? notice.action : null;
  return (
    <div
      className="ms-toast orca-notice-toast"
      role={notice.level === 'error' ? 'alert' : 'status'}
      data-testid="orca-notice-toast"
      data-level={notice.level}
    >
      <span className="orca-notice-icon" aria-hidden="true">
        <Icon name={NOTICE_LEVEL_ICON[notice.level] ?? 'info'} />
      </span>
      <span className="orca-notice-text">{notice.message}</span>
      {tabAction && (
        <button
          type="button"
          className="ms-btn"
          data-testid="orca-notice-action"
          onClick={() => {
            store.setActiveTab(tabAction.tab);
            hub.dismiss();
          }}
        >
          {isZh ? '查看' : 'View'}
        </button>
      )}
      {copyAction && copyText && (
        <button
          type="button"
          className="ms-btn"
          data-testid="orca-notice-copy"
          data-copy={copyAction.what}
          onClick={() => {
            // A refused open leaves the person the text itself: the path or link goes to the clipboard on request.
            void copyText(copyAction.text).then(() => hub.dismiss(), () => {});
          }}
        >
          {isZh ? (copyAction.what === 'path' ? '复制路径' : '复制链接') : 'Copy'}
        </button>
      )}
      {/* 宿主 IconButton 24：`is-ghost is-icon is-sm`，Lucide x 16 */}
      <button type="button" className="ms-btn is-ghost is-icon is-sm orca-notice-dismiss" data-testid="orca-notice-dismiss" aria-label={isZh ? '关闭提示' : 'Dismiss'} onClick={() => hub.dismiss()}>
        <Icon name="x" />
      </button>
    </div>
  );
}

/** React's own error boundary: a render crash shows a readable card with a retry instead of a blank panel. */
export class RenderBoundary extends React.Component<
  { readonly children: React.ReactNode; readonly store: WebClientStore },
  { readonly errorMessage: string | null }
> {
  override state: { readonly errorMessage: string | null } = { errorMessage: null };

  static getDerivedStateFromError(error: unknown): { readonly errorMessage: string } {
    return { errorMessage: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[deck] panel render failed', error, info.componentStack);
  }

  override render(): React.ReactNode {
    if (this.state.errorMessage === null) return this.props.children;
    const isZh = this.props.store.getState().view.prefs.locale !== 'en';
    return (
      <div className="ms-error-card orca-boot-state" role="alert" data-testid="render-error-card">
        <div style={{ fontWeight: 600, marginBottom: '6px' }}>{isZh ? 'Orca MattPocock Deck 渲染异常' : 'Orca MattPocock Deck failed to render'}</div>
        <pre>{this.state.errorMessage}</pre>
        <div className="ms-action-row">
          <button type="button" className="ms-btn is-primary" data-testid="render-error-retry" onClick={() => this.setState({ errorMessage: null })}>
            {isZh ? '重试渲染' : 'Retry rendering'}
          </button>
        </div>
      </div>
    );
  }
}

/** Spec §7.2: maps a navigation intent's view to the panel tab it opens. */
export function resolveNavigationIntentTab(view: NavigationIntentView): AppTabId {
  switch (view) {
    case 'workroute': return 'workroute';
    case 'checks': return 'checks';
    case 'map-v2': return 'map-v2';
    case 'skills':
    case 'skill-quick-pick':
      return 'skills';
    case 'settings': return 'settings';
    case 'board':
    case 'new-demand':
    default:
      return 'board';
  }
}

/** Spec §7.2: only a visible, non-zero-width panel acknowledges `deck.navigate` within the 300 ms window. */
function isPanelVisibleForNavigation(): boolean {
  if (typeof document !== 'undefined' && document.hidden) return false;
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 0) return false;
  return true;
}

function applyNavigationIntent(store: WebClientStore, intent: NavigationIntent): void {
  if (intent.view === 'new-demand') {
    store.setActiveTab('board');
    store.setQuickSkillOpen(false);
    store.setNewDemandOpen(true);
    const cwd = store.getState().view.activeCwd;
    if (cwd) store.updateWorkspaceDraft(cwd, { selectedTicketKey: null });
    return;
  }
  if (intent.view === 'skill-quick-pick') {
    store.setQuickSkillOpen(true);
    return;
  }
  store.setQuickSkillOpen(false);
  store.setActiveTab(resolveNavigationIntentTab(intent.view));
  if (typeof intent.ticketKey === 'string' && intent.ticketKey.trim() !== '') {
    const cwd = store.getState().view.activeCwd;
    if (cwd) store.updateWorkspaceDraft(cwd, { selectedTicketKey: intent.ticketKey.trim() });
  }
}

/** Builds and renders the panel; rejects when `deck.bootstrap` fails, before anything is mounted. */
export async function mountOrcaPanel(orca: OrcaFrameApi, root: Root): Promise<OrcaPanelApp> {
  const frame = orca as DeckPanelBridge;
  // Refuse before the first request: a frame without the plugin bridge would only fail with a TypeError.
  if (typeof frame?.plugin?.request !== 'function') throw new Error(HOST_BRIDGE_MISSING);
  const bootstrap = await orca.plugin.request('deck.bootstrap', { locale: orca.locale }, { timeoutMs: BOOT_TIMEOUT_MS });

  applyHostTheme(readHostTheme(), null);
  const pendingIntent = bootstrap.pendingNavigationIntent ?? null;
  const store = createClientStore({
    initialTheme: readHostTheme(),
    ...(pendingIntent ? { initialTab: resolveNavigationIntentTab(pendingIntent.view) } : {}),
    ...(pendingIntent?.view === 'new-demand' ? { initialNewDemandOpen: true } : {}),
    ...(pendingIntent?.view === 'skill-quick-pick' ? { initialQuickSkillOpen: true } : {}),
  });
  if (pendingIntent?.ticketKey && bootstrap.focusedCwd) {
    store.updateWorkspaceDraft(bootstrap.focusedCwd, { selectedTicketKey: pendingIntent.ticketKey });
  }
  const rpc = createOrcaRpcClient(frame.plugin);
  const api = createDeckApiClient({ rpc });
  const noticeHub = createNoticeHub();
  let hostRef: PanelHost | null = null;
  const { toastHub, pushHostNotice } = createHostNoticeToastCoordinator<PanelNotice>({
    toastHub: createToastHub(),
    noticeHub,
    toToastAction: (notice) => {
      const isZh = store.getState().view.prefs.locale !== 'en';
      if (notice.action?.kind === 'switchTab') {
        const targetTab = notice.action.tab;
        return {
          id: `host-switch-tab:${targetTab}`,
          label: isZh ? '查看' : 'View',
          testId: 'orca-notice-action',
          onClick: () => store.setActiveTab(targetTab),
        };
      }
      if (notice.action?.kind === 'copy' && hostRef?.copyText) {
        const { what, text } = notice.action;
        return {
          id: `host-copy:${what}`,
          label: isZh ? (what === 'path' ? '复制路径' : '复制链接') : 'Copy',
          testId: 'orca-notice-copy',
          onClick: () => { void hostRef?.copyText?.(text); },
        };
      }
      return null;
    },
  });
  const host = createOrcaPanelHost(frame, {
    rpc,
    bootstrap,
    getActiveCwd: () => store.getState().view.activeCwd,
    // A refused file or link is an error notice that keeps the text one click away (v0.2 §7.4 的「复制路径 / 复制链接」).
    onOpenFileError: ({ message, path }) => pushHostNotice({ level: 'error', message, action: { kind: 'copy', what: 'path', text: path } }),
    onOpenLinkError: ({ message, url }) => pushHostNotice({ level: 'error', message, action: { kind: 'copy', what: 'link', text: url } }),
  });
  hostRef = host;
  const sync = createSyncController({ api, store, host });

  const disposables: Array<{ dispose(): void }> = [];
  // A host without one of these events keeps the rest of the panel working.
  const subscribe = (register: () => { dispose(): void }): void => {
    try {
      disposables.push(register());
    } catch {}
  };
  subscribe(() => orca.on('theme', ({ colorScheme }) => applyHostTheme(colorScheme, store)));
  subscribe(() => orca.plugin.on('deck.notice', (notice) => pushHostNotice(notice)));
  subscribe(() => orca.plugin.on('deck.workroute.changed', (snapshot: WorkRouteSnapshotData) => {
    store.setWorkRoute(snapshot);
  }));
  subscribe(() => orca.plugin.on('deck.navigate', (intent: NavigationIntent) => {
    if (!intent || typeof intent.id !== 'string' || intent.id === '') return;
    if (!isPanelVisibleForNavigation()) return;
    applyNavigationIntent(store, intent);
    void rpc.invoke('deck.intent.ack', { id: intent.id }).catch(() => {});
  }));
  const changeRefresher = createChangeRefresher(store, sync);
  subscribe(() => orca.plugin.on('deck.changed', changeRefresher.push));

  root.render(
    <React.StrictMode>
      <RenderBoundary store={store}>
        <NoticeToast hub={noticeHub} store={store} copyText={host.copyText?.bind(host)} />
        <AppShell store={store} api={api} rpc={rpc} host={host} sync={sync} toastHub={toastHub} />
      </RenderBoundary>
    </React.StrictMode>,
  );
  void sync.start();

  return {
    root,
    store,
    rpc,
    api,
    host,
    sync,
    bootstrap,
    dispose() {
      changeRefresher.stop();
      sync.stop();
      host.dispose();
      api.dispose();
      rpc.dispose();
      for (const disposable of disposables.splice(0).reverse()) {
        try {
          disposable.dispose();
        } catch {}
      }
      root.unmount();
    },
  };
}

export function BootState({ isZh }: { readonly isZh: boolean }): React.ReactElement {
  return (
    <div className="orca-boot-state" role="status" data-testid="orca-boot-state">
      {isZh ? '正在启动 Orca MattPocock Deck…' : 'Starting Orca MattPocock Deck…'}
    </div>
  );
}

export function BootFailure({
  message,
  isZh,
  onRetry,
}: {
  readonly message: string;
  readonly isZh?: boolean;
  readonly onRetry: () => void;
}): React.ReactElement {
  const resolvedZh = isZh ?? (typeof document === 'undefined' || !String(document.documentElement?.lang || 'zh').toLowerCase().startsWith('en'));
  return (
    <div className="ms-error-card orca-boot-state" role="alert" data-testid="boot-error-card">
      <div style={{ fontWeight: 600, marginBottom: '6px' }}>
        {resolvedZh ? 'Orca MattPocock Deck 面板未能启动' : 'Orca MattPocock Deck panel failed to start'}
      </div>
      <p className="ms-muted-text">
        {resolvedZh
          ? '请确认插件已启用，然后重试；若仍失败，重新打开面板或重新加载插件。'
          : 'Check that the plugin is enabled, then retry; if it still fails, reopen the panel or reload the plugin.'}
      </p>
      <pre>{message}</pre>
      <div className="ms-action-row">
        <button type="button" className="ms-btn is-primary" data-testid="orca-boot-retry" onClick={onRetry}>
          {resolvedZh ? '重试' : 'Retry'}
        </button>
      </div>
    </div>
  );
}

export function createPanelBootController(
  orca: OrcaFrameApi | undefined,
  root: Root,
  options?: { readonly timeoutMs?: number },
): { readonly boot: () => Promise<OrcaPanelApp | null>; readonly dispose: () => void } {
  const timeoutMs = options?.timeoutMs ?? BOOT_TIMEOUT_MS;
  const isZh = !(orca?.locale ?? 'zh').toLowerCase().startsWith('en');
  let app: OrcaPanelApp | null = null;
  let themeSub: { dispose(): void } | null = null;

  if (typeof document !== 'undefined') {
    applyHostTheme(readHostTheme(), null);
  }
  try {
    if (orca && typeof orca.on === 'function') {
      themeSub = orca.on('theme', ({ colorScheme }) => {
        if (typeof document !== 'undefined') applyHostTheme(colorScheme, null);
      });
    }
  } catch {}

  const fail = (message: string): void => {
    root.render(<BootFailure message={message} isZh={isZh} onRetry={() => void boot()} />);
  };

  const boot = async (): Promise<OrcaPanelApp | null> => {
    app?.dispose();
    app = null;
    if (typeof document !== 'undefined') applyHostTheme(readHostTheme(), null);
    root.render(<BootState isZh={isZh} />);
    if (!orca) {
      fail(isZh ? '面板宿主桥（window.orca）不可用。' : 'The panel host bridge (window.orca) is unavailable.');
      return null;
    }
    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      fail(isZh ? `面板在 ${timeoutMs / 1000} 秒内未完成启动（deck.bootstrap 无应答）。` : `The panel did not start within ${timeoutMs / 1000} s (no answer to deck.bootstrap).`);
    }, timeoutMs);
    try {
      app = await mountOrcaPanel(orca, root);
      settled = true;
      return app;
    } catch (err) {
      settled = true;
      fail(`${isZh ? '启动失败：' : 'Startup failed: '}${textOf(err)}`);
      return null;
    } finally {
      clearTimeout(watchdog);
    }
  };

  return {
    boot,
    dispose() {
      app?.dispose();
      app = null;
      try {
        themeSub?.dispose();
      } catch {}
      themeSub = null;
    },
  };
}

function startPanel(): void {
  const container = document.getElementById('root');
  if (!container) return;
  markBooted();
  const root = createRoot(container);
  const orca = (window as Window & { orca?: OrcaFrameApi }).orca;
  const controller = createPanelBootController(orca, root);
  void controller.boot();
  window.addEventListener('pagehide', () => {
    controller.dispose();
  });
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startPanel, { once: true });
  } else {
    startPanel();
  }
}
