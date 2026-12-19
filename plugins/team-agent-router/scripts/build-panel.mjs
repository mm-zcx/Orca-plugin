#!/usr/bin/env node
// Builds the Team Agent Router host-fit `ui: "html"` panel bundle:
//   plugins/team-agent-router/src/panel-web/index.tsx
//     -> plugins/team-agent-router/panel/{index.html,app.js,app.css}
//
// Usage: node plugins/team-agent-router/scripts/build-panel.mjs
// Gates:
//   1. `node --check` syntax verification on panel/app.js
//   2. Self-contained classic IIFE assertions (no ESM import/export, no dynamic import(), no type=module)
//   3. Zero legacy / zero external CDN / zero hardcoded theme-surface assertions
//   4. Artifact size budgets: index.html <= 6 KiB, app.js <= 512 KiB, app.css <= 64 KiB

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..');
export const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
export const ENTRY_POINT = path.join(PLUGIN_ROOT, 'src', 'panel-web', 'index.tsx');
export const PANEL_DIR = path.join(PLUGIN_ROOT, 'panel');

export const MAX_INDEX_HTML_BYTES = 6 * 1024;
export const MAX_APP_JS_BYTES = 512 * 1024;
export const MAX_APP_CSS_BYTES = 64 * 1024;
const BOOT_TIMEOUT_SECONDS = 15;

const FORBIDDEN_IN_JS = [
  [/^\s*(?:import|export)\s/m, 'a top-level ESM import/export'],
  [/\bimport\s*\(/, 'a dynamic import()'],
  [/\/preload\.js/, 'a reference to /preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
  [/\bapprovalToken\b/, 'legacy approvalToken reference'],
  [/Team:\s*(?:ON|OFF)\b/, 'legacy Team: ON/OFF toggle text'],
  [/https?:\/\/(?:fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare)/i, 'external CDN URL'],
];

const FORBIDDEN_IN_HTML = [
  [/preload\.js/i, 'a reference to preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
  [/https?:\/\//i, 'external HTTP(S) resource URL in index.html'],
];

const FORBIDDEN_IN_CSS = [
  [/@import\s+url\s*\(\s*["']?https?:\/\//i, 'external CDN @import in app.css'],
  [/url\s*\(\s*["']?https?:\/\//i, 'external HTTP(S) url() in app.css'],
  [/(?:background|background-color)\s*:\s*#(?:fff|ffffff|000|000000|0d1117|161b22|f6f8fa|151517|1c1e24)\b/i, 'hardcoded light/dark background hex in app.css'],
];

const REQUIRED_HOST_CSS_VARS = [
  '--orca-background',
  '--orca-foreground',
  '--orca-card',
  '--orca-border',
  '--orca-primary',
  '--orca-destructive',
];

function rel(absPath) {
  return path.relative(REPO_ROOT, absPath);
}

function candidateEsbuildEntries() {
  const candidates = [];
  const envPath = String(process.env.ESBUILD_PATH || '').trim();
  if (envPath) candidates.push(path.resolve(envPath));

  const localRoots = [
    PLUGIN_ROOT,
    REPO_ROOT,
    path.join(REPO_ROOT, 'packages', 'mattpocock-deck'),
  ];

  // Discover sibling git worktrees (e.g., main checkout or another worktree with installed node_modules)
  try {
    const raw = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith('worktree ')) continue;
      const wt = line.slice('worktree '.length).trim();
      if (!wt) continue;
      localRoots.push(wt);
      localRoots.push(path.join(wt, 'packages', 'mattpocock-deck'));
      localRoots.push(path.join(wt, 'plugins', 'team-agent-router'));
    }
  } catch {
    // Ignore when git is unavailable
  }

  for (const root of localRoots) {
    candidates.push(path.join(root, 'node_modules', 'esbuild', 'lib', 'main.js'));
  }

  // Fallback: npx cache
  const npxDir = path.join(os.homedir(), '.npm', '_npx');
  if (existsSync(npxDir)) {
    try {
      for (const ent of readdirSync(npxDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        candidates.push(path.join(npxDir, ent.name, 'node_modules', 'esbuild', 'lib', 'main.js'));
      }
    } catch {
      // Ignore unreadable cache dirs
    }
  }

  return [...new Set(candidates)];
}

export async function loadEsbuild() {
  // Prefer direct Node resolution first (respects local node_modules & NODE_PATH)
  try {
    return await import('esbuild');
  } catch {
    // Fall through to workspace/worktree lookup
  }

  for (const entry of candidateEsbuildEntries()) {
    if (!existsSync(entry)) continue;
    try {
      const mod = await import(pathToFileURL(entry).href);
      if (typeof mod?.build === 'function' || typeof mod?.default?.build === 'function') {
        return typeof mod.build === 'function' ? mod : mod.default;
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    'Unable to locate esbuild. Install esbuild (or set ESBUILD_PATH=/path/to/esbuild/lib/main.js) and retry.',
  );
}

/**
 * Verifies the compiled panel artifacts satisfy all self-containment, zero-CDN,
 * host-CSS-variable, and zero-legacy gates.
 */
export function assertPanelBundleGates({ html, js, css }) {
  for (const [pattern, problem] of FORBIDDEN_IN_JS) {
    const match = pattern.exec(js);
    if (match) {
      const start = Math.max(0, match.index - 60);
      throw new Error(`panel/app.js contains ${problem}: ${JSON.stringify(js.slice(start, match.index + 60))}`);
    }
  }

  for (const [pattern, problem] of FORBIDDEN_IN_HTML) {
    if (pattern.test(html)) {
      throw new Error(`panel/index.html contains ${problem}`);
    }
  }

  for (const [pattern, problem] of FORBIDDEN_IN_CSS) {
    const match = pattern.exec(css);
    if (match) {
      const start = Math.max(0, match.index - 60);
      throw new Error(`panel/app.css contains ${problem}: ${JSON.stringify(css.slice(start, match.index + 60))}`);
    }
  }

  for (const cssVar of REQUIRED_HOST_CSS_VARS) {
    if (!css.includes(cssVar)) {
      throw new Error(`panel/app.css must consume Orca host CSS variable ${cssVar}`);
    }
  }
}

function runNodeSyntaxCheck(filePath) {
  const res = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`${rel(filePath)} failed node --check: ${String(res.stderr || res.stdout).trim()}`);
  }
}

export function renderIndexHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Team Agent Router</title>
  <link rel="stylesheet" href="./app.css" />
  <style>
    .tar-boot {
      box-sizing: border-box;
      min-height: 100vh;
      padding: 12px;
      background: var(--orca-background, Canvas);
      color: var(--orca-foreground, CanvasText);
      font-family: var(--orca-font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: 13px;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    .tar-boot-card {
      border: 1px solid var(--orca-border, currentColor);
      border-radius: calc(var(--orca-radius, 10px) + 2px);
      background: var(--orca-card, Canvas);
      color: var(--orca-card-foreground, CanvasText);
      padding: 12px;
    }
    .tar-boot h1 { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
    .tar-boot p { margin: 0 0 10px; color: var(--orca-muted-foreground, inherit); font-size: 12px; }
    .tar-boot pre {
      margin: 0 0 10px;
      padding: 8px;
      border-radius: calc(var(--orca-radius, 10px) - 2px);
      border: 1px solid var(--orca-border, currentColor);
      background: var(--orca-muted, Canvas);
      color: inherit;
      font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      font-size: 11px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .tar-boot button {
      height: 30px;
      padding: 0 12px;
      border: 1px solid var(--orca-border, transparent);
      border-radius: calc(var(--orca-radius, 10px) - 2px);
      background: var(--orca-primary, ButtonFace);
      color: var(--orca-primary-foreground, ButtonText);
      font: inherit;
      font-weight: 500;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="tar-boot" data-testid="tar-boot-loading">
      <div class="tar-boot-card">
        <h1>Team Agent Router</h1>
        <p>正在连接插件后台并加载工作区快照…</p>
      </div>
    </div>
  </div>
  <script>
    (function () {
      function showBootError(kind, detail) {
        if (window.__TAR_PANEL_BOOTED__) return;
        var root = document.getElementById('root');
        if (!root) return;
        var wrap = document.createElement('div');
        wrap.className = 'tar-boot';
        wrap.setAttribute('role', 'alert');
        wrap.setAttribute('data-testid', 'tar-boot-error');
        wrap.setAttribute('data-boot-kind', kind === 'timeout' ? 'timeout' : 'error');
        var card = document.createElement('div');
        card.className = 'tar-boot-card';
        var h1 = document.createElement('h1');
        h1.textContent = kind === 'timeout'
          ? 'Team Agent Router 启动超时'
          : 'Team Agent Router 面板加载失败';
        var p = document.createElement('p');
        p.textContent = kind === 'timeout'
          ? '面板在 ${BOOT_TIMEOUT_SECONDS} 秒内未收到插件 Worker 响应，请关闭并重新打开面板，或在 Orca 设置中重载插件。'
          : '面板脚本未能正常初始化，请重试或在 Orca 设置中重载 Team Agent Router 插件。';
        var pre = document.createElement('pre');
        pre.textContent = String(detail || 'unknown');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '重试加载';
        btn.onclick = function () { window.__TAR_PANEL_BOOTED__ = false; window.location.reload(); };
        card.appendChild(h1);
        card.appendChild(p);
        card.appendChild(pre);
        card.appendChild(btn);
        wrap.appendChild(card);
        root.replaceChildren(wrap);
      }
      window.__tarBootFail = showBootError;
      window.addEventListener('error', function (ev) {
        showBootError('error', (ev && ev.message) || 'script-error');
      });
      window.addEventListener('unhandledrejection', function (ev) {
        var r = ev && ev.reason;
        showBootError('error', (r && r.message) || String(r || 'promise-rejection'));
      });
      window.setTimeout(function () {
        showBootError('timeout', 'app.js did not finish booting within ${BOOT_TIMEOUT_SECONDS}s');
      }, ${BOOT_TIMEOUT_SECONDS * 1000});
    })();
  </script>
  <script defer src="./app.js" onerror="window.__tarBootFail && window.__tarBootFail('error', 'app.js failed to load')"></script>
</body>
</html>
`;
}

export async function buildPanel() {
  if (!existsSync(ENTRY_POINT)) {
    throw new Error(`TAR panel entry point is missing: ${rel(ENTRY_POINT)}`);
  }

  const esbuild = await loadEsbuild();
  const result = await esbuild.build({
    absWorkingDir: REPO_ROOT,
    entryPoints: { app: ENTRY_POINT },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: ['es2020', 'chrome114'],
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    tsconfigRaw: JSON.stringify({
      compilerOptions: {
        jsx: 'react',
        jsxFactory: 'h',
        jsxFragmentFactory: 'Fragment',
        target: 'ES2020',
      },
    }),
    splitting: false,
    minify: false,
    sourcemap: false,
    charset: 'utf8',
    outdir: PANEL_DIR,
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const outputs = new Map(result.outputFiles.map((file) => [path.basename(file.path), file]));
  const appJsFile = outputs.get('app.js');
  const appCssFile = outputs.get('app.css');
  if (!appJsFile) throw new Error('esbuild produced no app.js');
  if (!appCssFile) throw new Error('esbuild produced no app.css');

  const css = (await esbuild.transform(appCssFile.text, {
    loader: 'css',
    minify: true,
    target: ['chrome114'],
  })).code;
  const js = appJsFile.text;
  const html = renderIndexHtml();

  assertPanelBundleGates({ html, js, css });

  const artifacts = [
    ['index.html', html, MAX_INDEX_HTML_BYTES],
    ['app.js', js, MAX_APP_JS_BYTES],
    ['app.css', css, MAX_APP_CSS_BYTES],
  ].map(([name, text, limit]) => ({
    name,
    text,
    limit,
    bytes: Buffer.byteLength(text, 'utf8'),
  }));

  for (const item of artifacts) {
    if (item.bytes > item.limit) {
      throw new Error(
        `panel/${item.name} is ${item.bytes} B, exceeding its ${(item.limit / 1024).toFixed(0)} KiB budget`,
      );
    }
  }

  mkdirSync(PANEL_DIR, { recursive: true });
  for (const item of artifacts) {
    writeFileSync(path.join(PANEL_DIR, item.name), item.text, 'utf8');
  }

  runNodeSyntaxCheck(path.join(PANEL_DIR, 'app.js'));

  for (const item of artifacts) {
    console.log(
      `[build:tar] ${rel(path.join(PANEL_DIR, item.name))} (${item.bytes} B, ${(item.bytes / 1024).toFixed(1)} KiB / ${(item.limit / 1024).toFixed(0)} KiB)`,
    );
  }
  console.log('[build:tar] gates passed: node --check, self-contained IIFE, host CSS vars, zero legacy/CDN');
  return artifacts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await buildPanel();
  } catch (err) {
    console.error(`[build:tar] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
