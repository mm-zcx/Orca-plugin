// What the panel needs from its host. The views and the sync controller talk to this object; `main.tsx`
// hands them the Orca implementation (bridge/OrcaPanelHost.ts); there is no HTTP sidecar underneath.
import type { DeckPanelBridge } from './orca-frame.ts';

/** Receives the host's workspaces as the host names them: `file://` URIs. */
export type WorkspaceUriListener = (uris: string[]) => void;

export interface PanelHost {
  /** Host UI language reported by `orca.locale` (e.g. `zh-CN`, `en-US`). */
  readonly locale?: string;
  /** Optional direct plugin settings bridge (`window.orca.settings`, FS-08). */
  readonly settings?: DeckPanelBridge['settings'];
  /** Optional zero-permission native save-as bridge (`window.orca.files`, FS-09). */
  readonly files?: DeckPanelBridge['files'];
  /**
   * The workspaces the host currently reports, as `file://` URIs. Orca answers from the bootstrap
   * snapshot followed by every focus change, so this resolves without a round trip.
   */
  initWorkspaces(): Promise<string[]>;
  /** Calls `listener` whenever the host's workspace list changes; returns the unsubscribe function. */
  subscribeWorkspaceChanges(listener: WorkspaceUriListener): () => void;
  /**
   * Opens a local file (a path or a `file://` URI) of the active workspace in Orca's editor through
   * `deck.desktop.openFile` (worker-side `editor.open` whitelist, v0.2 §7.4). Returns synchronously;
   * a refusal (outside the whitelist, a dotfile, another workspace) is a notice offering the path to copy.
   */
  openFile(pathOrUri: string): boolean;
  /**
   * Opens an http(s) URL in the system browser through `orca.shell.openExternal`. Must be called
   * synchronously inside the click or key handler (no `await` before it); anything but http(s), a
   * control character or over 4,096 characters is refused and reported as a notice offering the link to copy.
   */
  openExternal(url: string): boolean;
  /** Writes to the clipboard; absent when the host has no clipboard. */
  copyText?(text: string): Promise<boolean>;
  dispose(): void;
}
