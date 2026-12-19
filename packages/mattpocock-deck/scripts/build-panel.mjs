// Builds the plugin's single-file panel: plugins/mattpocock-deck/panel/{index.html,app.js,app.css}.
// Usage: node packages/mattpocock-deck/scripts/build-panel.mjs
//   or through build.mjs (`--target panel` / `--all`), which runs the generators first.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

import { tsExtensionResolverPlugin } from './lib/web-bundle.mts';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GENERATED_DIR = path.join(WORKSPACE_ROOT, 'src', 'panel', 'generated');
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '..', '..');
const PANEL_DIR = path.resolve(REPO_ROOT, 'plugins', 'mattpocock-deck', 'panel');
const ENTRY_POINT = path.join(WORKSPACE_ROOT, 'src', 'panel', 'main.tsx');

// Budgets (spec §2.5): app.js ≤ 2.5 MiB, app.css ≤ 120 KiB, index.html ≤ 6 KiB.
const MAX_INDEX_HTML_BYTES = 6 * 1024;
const MAX_APP_JS_BYTES = 2.5 * 1024 * 1024;
const MAX_APP_CSS_BYTES = 120 * 1024;
const BOOT_TIMEOUT_SECONDS = 15;

// The panel must stay one classic script: the isolated frame's bridge cannot fetch ES modules or
// lazily injected chunks, so any of these in app.js is a build failure, not a warning.
const FORBIDDEN_IN_JS = [
  [/^\s*(?:import|export)\s/m, 'a top-level ESM import/export'],
  [/\bimport\s*\(/, 'a dynamic import()'],
  [/\/preload\.js/, 'a reference to /preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
  // The classic-chunk switch and its chunk directory left with the lazy tab loader; neither may return.
  [/__MSD_CLASSIC_CHUNKS__/, 'the classic-chunk switch __MSD_CLASSIC_CHUNKS__'],
  [/\/assets\/chunks\//, 'a /assets/chunks/ chunk URL'],
];

const FORBIDDEN_IN_HTML = [
  [/preload\.js/, 'a reference to preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
];

/** Throws when the bundle or the entry page could load anything but themselves as classic scripts. */
export function assertPanelIsSelfContained(js, html) {
  for (const [pattern, problem] of FORBIDDEN_IN_JS) {
    const match = pattern.exec(js);
    if (match) {
      const at = Math.max(0, match.index - 80);
      throw new Error(`app.js contains ${problem}: ${JSON.stringify(js.slice(at, match.index + 80))}`);
    }
  }
  for (const [pattern, problem] of FORBIDDEN_IN_HTML) {
    if (pattern.test(html)) throw new Error(`index.html contains ${problem}`);
  }
}

function rel(absPath) {
  return path.relative(REPO_ROOT, absPath);
}

// Same generator as build.mjs step 1 (scripts/gen-config.mjs); it only (re)writes gitignored
// generated sources. build.mjs always runs it first; standalone runs only need it when the
// generated files are absent.
function ensureGeneratedSources() {
  if (existsSync(path.join(GENERATED_DIR, 'locale-data.ts'))) return;
  const result = spawnSync(process.execPath, ['scripts/gen-config.mjs'], { cwd: WORKSPACE_ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`gen-config failed (exit ${result.status})`);
}

function nodeCheck(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${rel(file)} failed node --check: ${String(result.stderr).trim()}`);
}

function renderIndexHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Orca MattPocock Deck</title>
  <link rel="stylesheet" href="./app.css" />
  <style>
    .deck-boot { box-sizing: border-box; min-height: 100vh; padding: 12px; background: var(--orca-background, #ffffff); color: var(--orca-foreground, #1f2328); font-family: var(--orca-font-sans, system-ui, -apple-system, "Segoe UI", sans-serif); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
    .deck-boot h1 { margin: 0 0 6px; font-size: 14px; }
    .deck-boot p { margin: 0 0 10px; }
    .deck-boot pre { margin: 0 0 12px; padding: 8px; border-radius: 6px; border: 1px solid var(--orca-border, #d0d7de); background: var(--orca-card, #f6f8fa); color: inherit; font-family: var(--orca-font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 11.5px; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
    .deck-boot button { height: 28px; padding: 0 12px; border: 1px solid var(--ms-control-border, #7d8690); border-radius: 6px; background: var(--orca-primary, #0969da); color: var(--orca-primary-foreground, #ffffff); font: inherit; cursor: pointer; }
    html.dark .deck-boot { background: var(--orca-background, #0d1117); color: var(--orca-foreground, #e6edf3); }
    html.dark .deck-boot pre { border-color: var(--orca-border, #30363d); background: var(--orca-card, #161b22); }
    html.dark .deck-boot button { border-color: var(--ms-control-border, #707881); background: var(--orca-primary, #1f6feb); color: var(--orca-primary-foreground, #ffffff); }
  </style>
</head>
<body>
  <div id="root">
    <div class="deck-boot" data-testid="deck-boot-loading">
      <h1>Orca MattPocock Deck</h1>
      <p>正在加载 Orca MattPocock Deck 面板… 首次打开需要启动插件后台，可能需要几秒钟。<br />Loading Orca MattPocock Deck… the first open starts the plugin worker, which can take a few seconds.</p>
    </div>
  </div>
  <script>
    (function () {
      var locale = String((window.orca && window.orca.locale) || 'zh').toLowerCase();
      var en = /^en(?:-|$)/.test(locale);
      function show(kind, detail) {
        if (window.__MSD_BOOTED__) return;
        var root = document.getElementById('root');
        if (!root) return;
        var box = document.createElement('div');
        box.className = 'deck-boot';
        box.setAttribute('role', 'alert');
        box.setAttribute('data-testid', 'boot-error-card');
        box.setAttribute('data-boot-kind', kind === 'timeout' ? 'timeout' : 'error');
        var title = document.createElement('h1');
        title.textContent = kind === 'timeout'
          ? (en ? 'Orca MattPocock Deck did not start in time' : 'Orca MattPocock Deck 面板启动超时')
          : (en ? 'Orca MattPocock Deck failed to load' : 'Orca MattPocock Deck 面板未能加载');
        var hint = document.createElement('p');
        hint.textContent = kind === 'timeout'
          ? (en ? 'The panel did not finish starting within ${BOOT_TIMEOUT_SECONDS} seconds, usually because the plugin worker is not ready. Close and reopen the panel; if it still does not respond, reload the Orca MattPocock Deck plugin in Orca settings.'
                : '面板在 ${BOOT_TIMEOUT_SECONDS} 秒内没有完成启动，通常是插件后台（worker）尚未就绪。请关闭后重新打开面板；若仍无响应，请在 Orca 设置中重新加载 Orca MattPocock Deck 插件。')
          : (en ? 'The panel script did not run. Close and reopen the panel; if it still fails, reload the Orca MattPocock Deck plugin in Orca settings.'
                : '面板脚本没有成功执行。请关闭后重新打开面板；若仍失败，请在 Orca 设置中重新加载 Orca MattPocock Deck 插件。');
        var pre = document.createElement('pre');
        pre.textContent = String(detail || 'unknown');
        var row = document.createElement('p');
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.setAttribute('data-testid', 'orca-boot-retry');
        retry.textContent = en ? 'Retry' : '重试';
        retry.onclick = function () { window.__MSD_BOOTED__ = false; window.location.reload(); };
        row.appendChild(retry);
        box.appendChild(title);
        box.appendChild(hint);
        box.appendChild(pre);
        box.appendChild(row);
        root.replaceChildren(box);
      }
      window.__deckBootFail = show;
      window.addEventListener('error', function (event) { show('error', (event && event.message) || 'script-error'); });
      window.addEventListener('unhandledrejection', function (event) {
        var reason = event && event.reason;
        show('error', (reason && reason.message) || String(reason || 'promise-rejection'));
      });
      window.setTimeout(function () { show('timeout', 'app.js did not boot within ${BOOT_TIMEOUT_SECONDS}s'); }, ${BOOT_TIMEOUT_SECONDS * 1000});
    })();
  </script>
  <script defer src="./app.js" onerror="window.__deckBootFail && window.__deckBootFail('error', 'app.js failed to load')"></script>
</body>
</html>
`;
}

export async function buildPanel() {
  if (!existsSync(ENTRY_POINT)) throw new Error(`panel entry point is missing: ${rel(ENTRY_POINT)}`);
  ensureGeneratedSources();

  const result = await esbuild.build({
    absWorkingDir: REPO_ROOT,
    entryPoints: { app: ENTRY_POINT },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: ['es2020', 'chrome114'],
    jsx: 'automatic',
    splitting: false,
    minify: false,
    sourcemap: false,
    charset: 'utf8',
    outdir: PANEL_DIR,
    // Every tab is imported statically by AppShell: there is no lazy loader and no chunk to fetch.
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [tsExtensionResolverPlugin],
  });

  const outputs = new Map(result.outputFiles.map((file) => [path.basename(file.path), file]));
  const appJs = outputs.get('app.js');
  const appCss = outputs.get('app.css');
  if (!appJs) throw new Error('panel build produced no app.js');
  if (!appCss) throw new Error('panel build produced no app.css');

  // The UI fit pushed the indented output past the budget; only minified does it fit.
  const css = (await esbuild.transform(appCss.text, { loader: 'css', minify: true, target: ['chrome114'] })).code;
  const js = appJs.text;
  const indexHtml = renderIndexHtml();
  assertPanelIsSelfContained(js, indexHtml);

  const sizes = [
    ['index.html', indexHtml, MAX_INDEX_HTML_BYTES],
    ['app.js', js, MAX_APP_JS_BYTES],
    ['app.css', css, MAX_APP_CSS_BYTES],
  ].map(([name, text, limit]) => ({ name, text, limit, bytes: Buffer.byteLength(text, 'utf8') }));
  for (const file of sizes) {
    if (file.bytes >= file.limit) {
      throw new Error(`${file.name} is ${file.bytes} B, over its ${(file.limit / 1024).toFixed(0)} KiB budget`);
    }
  }

  mkdirSync(PANEL_DIR, { recursive: true });
  for (const file of sizes) writeFileSync(path.join(PANEL_DIR, file.name), file.text);
  nodeCheck(path.join(PANEL_DIR, 'app.js'));
  console.log('[build] app.js gates: no top-level ESM import, no dynamic import(), no /preload.js, no type=module, no __MSD_CLASSIC_CHUNKS__, no /assets/chunks/');
  for (const file of sizes) {
    console.log(`[build] ${rel(path.join(PANEL_DIR, file.name))} (${file.bytes} B, ${(file.bytes / 1024).toFixed(1)} KiB, limit ${(file.limit / 1024).toFixed(0)} KiB)`);
  }
}

async function main() {
  await buildPanel();
  console.log('[build] panel ok');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (err) {
    console.error(`[build] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
