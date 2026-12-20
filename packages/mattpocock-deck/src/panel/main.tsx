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
import './styles/delivery-modal.css';
import './styles/workroute.css';

import { createDeckApiClient, type DeckApiClient } from './rpc/DeckApiClient.ts';
import { createOrcaRpcClient, HOST_BRIDGE_MISSING, type OrcaRpcClient } from './rpc/OrcaRpcClient.ts';
import { createOrcaPanelHost } from './bridge/OrcaPanelHost.ts';
import { applyHostTheme, readHostTheme } from './bridge/host-theme.ts';
import type { PanelHost } from './bridge/PanelHost.ts';
import type { DeckPanelBridge } from './bridge/orca-frame.ts';
import { AppShell } from './shell/AppShell.tsx';
import { createToastHub, pushNoticeToToast, type PanelNoticeInput, type ToastHub } from './shell/ToastBar.tsx';
import { resolveHostLocale } from './state/shared-prefs.ts';
import {
  applyNavigationTarget,
  canonicalizeWorkspaceCwd,
  createClientStore,
  type NavigationTarget,
  type WebClientStore,
  type WorkbenchTabId,
} from './state/store.ts';
import { createSyncController, type SyncController } from './state/sync-controller.ts';

export { applyNavigationTarget, type NavigationTarget };

const BOOT_TIMEOUT_MS = 15_000;
const CHANGE_COALESCE_MS = 200;

export interface OrcaPanelApp {
  readonly root: Root;
  readonly store: WebClientStore;
  readonly rpc: OrcaRpcClient;
  readonly api: DeckApiClient;
  readonly host: PanelHost;
  readonly sync: SyncController;
  readonly toastHub: ToastHub;
  readonly bootstrap: DeckBootstrapData;
  dispose(): void;
}

type MsdWindow = Window & { __MSD_BOOTED__?: boolean };

/** Tells the boot watchdog in index.html that this script owns `#root`, whether or not mounting worked. */
function markBooted(): void {
  (window as MsdWindow).__MSD_BOOTED__ = true;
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

/** FS-04：保留兼容导出，将任意 `NavigationIntentView` 映射到其底层一级工作台 Tab（冷启动默认 `'board'`）。 */
export function resolveNavigationIntentTab(view: NavigationIntentView): WorkbenchTabId {
  switch (view) {
    case 'workroute':
      return 'workroute';
    case 'map-v2':
      return 'map-v2';
    case 'board':
    case 'new-demand':
    case 'checks':
    case 'skills':
    case 'skill-quick-pick':
    case 'settings':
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

/** Builds and renders the panel; rejects when `deck.bootstrap` fails, before anything is mounted. */
export async function mountOrcaPanel(orca: OrcaFrameApi, root: Root): Promise<OrcaPanelApp> {
  const frame = orca as DeckPanelBridge;
  if (typeof frame?.plugin?.request !== 'function') throw new Error(HOST_BRIDGE_MISSING);
  const bootstrap = await orca.plugin.request('deck.bootstrap', { locale: orca.locale }, { timeoutMs: BOOT_TIMEOUT_MS });

  applyHostTheme(readHostTheme(), null);
  const hostLocale = resolveHostLocale(orca.locale, 'zh');
  const pendingIntent = bootstrap.pendingNavigationIntent ?? null;
  const store = createClientStore({
    initialTheme: readHostTheme(),
    initialHostLocale: hostLocale,
  });
  if (pendingIntent) {
    applyNavigationTarget(store, pendingIntent, { fallbackCwd: bootstrap.focusedCwd });
  }

  const rpc = createOrcaRpcClient(frame.plugin);
  const api = createDeckApiClient({ rpc });
  const toastHub = createToastHub();
  let hostRef: PanelHost | null = null;

  const pushHostNotice = (notice: DeckNoticeEvent | PanelNoticeInput): void => {
    const isZh = store.getState().view.prefs.locale !== 'en';
    pushNoticeToToast(toastHub, notice, {
      isZh,
      onSwitchTab: (tab) => applyNavigationTarget(store, { view: tab }),
      copyText: hostRef?.copyText?.bind(hostRef),
    });
  };

  const host = createOrcaPanelHost(frame, {
    rpc,
    bootstrap,
    getActiveCwd: () => store.getState().view.activeCwd,
    onOpenFileError: ({ message, path }) => pushHostNotice({ level: 'error', message, action: { kind: 'copy', what: 'path', text: path } }),
    onOpenLinkError: ({ message, url }) => pushHostNotice({ level: 'error', message, action: { kind: 'copy', what: 'link', text: url } }),
  });
  hostRef = host;
  const sync = createSyncController({ api, store, host });

  const disposables: Array<{ dispose(): void }> = [];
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
    applyNavigationTarget(store, intent);
    void rpc.invoke('deck.intent.ack', { id: intent.id }).catch(() => {});
  }));
  const changeRefresher = createChangeRefresher(store, sync);
  subscribe(() => orca.plugin.on('deck.changed', changeRefresher.push));

  root.render(
    <React.StrictMode>
      <RenderBoundary store={store}>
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
    toastHub,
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
  const isZh = resolveHostLocale(orca?.locale, 'zh') !== 'en';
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
