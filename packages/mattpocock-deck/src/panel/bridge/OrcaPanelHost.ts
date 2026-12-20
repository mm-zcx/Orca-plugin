// The Orca implementation of PanelHost: workspaces come from the bootstrap snapshot and every
// `deck.focus.changed`; local files open through `deck.desktop.openFile` (the worker's `editor.open`
// whitelist, v0.2 §7.4), external links through `orca.shell.openExternal` called synchronously
// inside the click gesture (only http(s), at most 4,096 characters), and the clipboard is the browser's.
// Every refusal — the bridge's own or the worker's — reaches the panel as a notice carrying the text
// the person may copy (the link, or the path that was refused).
import type { PanelHost, WorkspaceUriListener } from './PanelHost.ts';
import type { DeckPanelBridge } from './orca-frame.ts';
import { FAST_READ_TIMEOUT_MS, type OrcaRpcClient } from '../rpc/OrcaRpcClient.ts';
import { decodeWorkspaceUri, toFileUri } from '../shell/uri-utils.ts';

/** A file the panel did not open: `message` says why, `path` is what the person may copy. */
export interface OpenFileFailure {
  readonly message: string;
  readonly path: string;
}

/** A link the panel did not open: `message` says why, `url` is what the person may copy. */
export interface OpenLinkFailure {
  readonly message: string;
  readonly url: string;
}

export interface OrcaPanelHostOptions {
  readonly rpc: OrcaRpcClient;
  /** The `deck.bootstrap` answer; its workspaces are the list until the host reports a change. */
  readonly bootstrap: { readonly workspaces?: ReadonlyArray<{ readonly path: string }> };
  /** The panel's active workspace; a file link under it is sent as a workspace-relative path. */
  readonly getActiveCwd?: () => string | null | undefined;
  /** A refused or failed file open, shown by the panel as a notice with a "copy path" action. */
  readonly onOpenFileError?: (failure: OpenFileFailure) => void;
  /** A refused or failed link open, shown by the panel as a notice with a "copy link" action. */
  readonly onOpenLinkError?: (failure: OpenLinkFailure) => void;
  readonly clipboardWrite?: (text: string) => Promise<boolean>;
}

/** v0.2 §7.4: below Orca's own 8,192 limit, so a link the panel accepts never trips the host's. */
export const EXTERNAL_URL_MAX_LENGTH = 4_096;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE = /^[A-Za-z]:/;

/**
 * Why the panel will not hand `raw` to `orca.shell.openExternal`, or null when it will.
 * Spec §7.4: parse with `new URL`, allow only `http:` and `https:`, refuse control characters
 * and anything over 4,096 characters. `javascript:`, `file:`, `data:`, `blob:`, `vbscript:`,
 * `mailto:` are all refused by the protocol rule.
 */
export function externalUrlProblem(raw: string): string | null {
  if (!raw) return '链接为空';
  if (raw.length > EXTERNAL_URL_MAX_LENGTH) return `链接过长（${raw.length} > ${EXTERNAL_URL_MAX_LENGTH} 字符）`;
  if (CONTROL_CHARS.test(raw)) return '链接含控制字符';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return '不是合法的链接';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `仅支持 http(s) 链接，已拦截 ${parsed.protocol.replace(/:$/, '')}: 链接`;
  return null;
}

/**
 * `target` as a path relative to `cwd` when it lies under it (either separator, a Windows drive
 * compared case-insensitively); otherwise `target` unchanged, so the worker refuses it by name.
 */
export function relativeToWorkspace(cwd: string, target: string): string {
  const normalize = (value: string): string => value.replace(/\\/g, '/');
  const base = normalize(cwd).replace(/\/+$/, '') + '/';
  const candidate = normalize(target);
  const fold = (value: string): string => (WINDOWS_DRIVE.test(base) ? value.toLowerCase() : value);
  return fold(candidate).startsWith(fold(base)) ? candidate.slice(base.length) : target;
}

function errorText(err: unknown): string {
  return err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
    ? (err as { message: string }).message
    : String(err);
}

/** The worker stamps the refused path into `error.detail.path`; a non-string is ignored. */
function detailPath(detail: unknown): string | null {
  return detail && typeof detail === 'object' && typeof (detail as { path?: unknown }).path === 'string'
    ? (detail as { path: string }).path
    : null;
}

async function defaultClipboardWrite(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      document.body.removeChild(ta);
      return Boolean(ok);
    }
  } catch {}
  return false;
}

export function createOrcaPanelHost(orca: DeckPanelBridge, options: OrcaPanelHostOptions): PanelHost {
  const { rpc } = options;
  const writeClipboard = options.clipboardWrite ?? defaultClipboardWrite;
  let workspacePaths: readonly string[] = (options.bootstrap.workspaces ?? []).map((workspace) => workspace.path);
  const listeners = new Set<WorkspaceUriListener>();
  let offFocusEvent: { dispose(): void } | null = null;
  let disposed = false;

  // A blank path would encode as `file:///`, the filesystem root, so it is dropped instead.
  const toWorkspaceUris = (paths: readonly string[]): string[] =>
    paths.filter((cwd): cwd is string => typeof cwd === 'string' && cwd.trim() !== '').map((cwd) => toFileUri(cwd.trim()));

  const notify = (): void => {
    const uris = toWorkspaceUris(workspacePaths);
    for (const listener of Array.from(listeners)) {
      try {
        listener(uris);
      } catch {}
    }
  };

  // The Orca event is subscribed only while someone listens, so `dispose()` releases it too.
  const syncSubscription = (): void => {
    if (listeners.size > 0 && offFocusEvent === null) {
      try {
        offFocusEvent = orca.plugin.on('deck.focus.changed', (event) => {
          workspacePaths = Array.isArray(event?.workspaces)
            ? event.workspaces.filter((cwd): cwd is string => typeof cwd === 'string' && cwd.trim() !== '')
            : [];
          notify();
        });
      } catch {
        offFocusEvent = null;
      }
    } else if (listeners.size === 0 && offFocusEvent !== null) {
      const off = offFocusEvent;
      offFocusEvent = null;
      try {
        off.dispose();
      } catch {}
    }
  };

  return {
    locale: orca.locale,
    ...(orca.settings ? { settings: orca.settings } : {}),
    ...(orca.files ? { files: orca.files } : {}),
    initWorkspaces: async () => toWorkspaceUris(workspacePaths),
    subscribeWorkspaceChanges(listener) {
      listeners.add(listener);
      syncSubscription();
      return () => {
        listeners.delete(listener);
        syncSubscription();
      };
    },
    openFile(pathOrUri) {
      const clean = String(pathOrUri || '').trim();
      if (!clean || disposed) return false;
      const localPath = decodeWorkspaceUri(clean);
      if (!localPath) return false;
      const cwd = options.getActiveCwd?.();
      const activeCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null;
      if (!activeCwd) {
        options.onOpenFileError?.({ message: '没有活动工作区，无法在编辑器中打开文件', path: localPath });
        return false;
      }
      // Under the active workspace the path goes as workspace-relative; the worker's `editor.open`
      // whitelist (desktop-actions.ts) decides, and a refusal comes back as a notice with the path to copy.
      const path = relativeToWorkspace(activeCwd, localPath);
      void rpc.request('deck.desktop.openFile', { cwd: activeCwd, path }, { timeoutMs: FAST_READ_TIMEOUT_MS }).then((result) => {
        if (!result.ok) options.onOpenFileError?.({ message: result.error.message, path: detailPath(result.error.detail) ?? path });
      }, (err: unknown) => {
        options.onOpenFileError?.({ message: errorText(err), path });
      });
      return true;
    },
    openExternal(url) {
      const clean = String(url || '').trim();
      if (disposed) return false;
      const problem = externalUrlProblem(clean);
      if (problem !== null) {
        options.onOpenLinkError?.({ message: problem, url: clean });
        return false;
      }
      // Synchronous on purpose: Orca only honours the request inside the click gesture.
      const open = orca.shell?.openExternal;
      if (typeof open !== 'function') {
        options.onOpenLinkError?.({ message: '当前宿主不支持在浏览器中打开链接', url: clean });
        return false;
      }
      try {
        void Promise.resolve(open.call(orca.shell, clean)).then(
          (result) => {
            if (result?.opened !== false) return;
            // A person who declined the host's consent prompt ends the gesture silently; anything else is a notice with the link.
            if (result.reason === 'cancelled') return;
            options.onOpenLinkError?.({
              message: result.reason === 'consent-unavailable' ? '宿主未能确认打开授权，链接没有打开' : '宿主没有打开这个链接',
              url: clean,
            });
          },
          (err: unknown) => {
            options.onOpenLinkError?.({ message: errorText(err), url: clean });
          },
        );
        return true;
      } catch (err) {
        options.onOpenLinkError?.({ message: errorText(err), url: clean });
        return false;
      }
    },
    copyText: async (text) => {
      const clean = String(text || '');
      if (!clean.trim()) return false;
      return writeClipboard(clean);
    },
    dispose() {
      disposed = true;
      listeners.clear();
      syncSubscription();
    },
  };
}
