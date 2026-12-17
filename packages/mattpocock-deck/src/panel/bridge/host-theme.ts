// The panel's light/dark mode is told by the host, never measured: Orca paints the 22 `--orca-*`
// variables and the `light` / `dark` class on `<html>` before the panel script runs, and repeats the
// class change before every `theme` event (`{ colorScheme }`). `data-theme` is the attribute the token
// sheets key on (`:root[data-theme="light" | "dark"]`), so mirroring the class onto it is all it takes.

import type { ThemeMode, WebClientStore } from '../state/store.ts';

/** The mode Orca last painted on `<html>`; anything but `dark` reads as light, as v0.1 did. */
export function readHostTheme(doc: Document = document): ThemeMode {
  return doc.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/** Mirrors `mode` onto `<html data-theme>` (what the CSS follows) and the store (what the views read). */
export function applyHostTheme(mode: ThemeMode, store: WebClientStore | null, doc: Document = document): void {
  doc.documentElement.dataset.theme = mode;
  store?.setTheme(mode);
}
