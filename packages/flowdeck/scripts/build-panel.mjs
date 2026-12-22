#!/usr/bin/env node
// Builds the Orca FlowDeck zero-React lightweight `h()` TSX panel bundle:
//   packages/flowdeck/src/panel/main.tsx
//     -> plugins/flowdeck/panel/{index.html,app.js,app.css}
//
// Usage: node packages/flowdeck/scripts/build-panel.mjs
//   or through build.mjs (`--target panel` / `--all`), which runs gen-config first.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import { tsExtensionResolverPlugin } from './lib/web-bundle.mts'
import {
  FORBIDDEN_LITERALS,
  PANEL_FORBIDDEN_LITERALS,
  assertNoForbiddenLiterals,
  assertPanelBundleGates,
  assertSingleSourceHostTokens,
} from './lib/gates.mjs'

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const GENERATED_DIR = path.join(WORKSPACE_ROOT, 'src', 'panel', 'generated')
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '..', '..')
export const PANEL_DIR = path.resolve(REPO_ROOT, 'plugins', 'flowdeck', 'panel')
export const ENTRY_POINT = path.join(WORKSPACE_ROOT, 'src', 'panel', 'main.tsx')

// Budgets (flowdeck-v1.0.md §1.3): app.js <= 768 KiB, app.css <= 120 KiB, index.html <= 6 KiB.
export const MAX_INDEX_HTML_BYTES = 6 * 1024
export const MAX_APP_JS_BYTES = 768 * 1024
export const MAX_APP_CSS_BYTES = 120 * 1024
const BOOT_TIMEOUT_SECONDS = 15

function rel(absPath) {
  return path.relative(REPO_ROOT, absPath)
}

function ensureGeneratedSources() {
  if (existsSync(path.join(GENERATED_DIR, 'locale-data.ts'))) return
  const result = spawnSync(process.execPath, ['scripts/gen-config.mjs'], { cwd: WORKSPACE_ROOT, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`gen-config failed (exit ${result.status})`)
}

function nodeCheck(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${rel(file)} failed node --check: ${String(result.stderr).trim()}`)
}

export function renderIndexHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Orca FlowDeck</title>
  <link rel="stylesheet" href="./app.css" />
  <style>
    .fd-boot {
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
    .fd-boot-card {
      border: 1px solid var(--orca-border, currentColor);
      border-radius: calc(var(--orca-radius, 10px) + 2px);
      background: var(--orca-card, Canvas);
      color: var(--orca-card-foreground, CanvasText);
      padding: 12px;
    }
    .fd-boot h1 { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
    .fd-boot p { margin: 0 0 10px; color: var(--orca-muted-foreground, inherit); font-size: 12px; }
    .fd-boot pre {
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
    .fd-boot button {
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
    <div class="fd-boot" data-testid="fd-boot-loading">
      <div class="fd-boot-card">
        <h1>Orca FlowDeck</h1>
        <p>正在连接插件后台并加载工作区快照…</p>
      </div>
    </div>
  </div>
  <script>
    (function () {
      var locale = String((window.orca && window.orca.locale) || 'zh').toLowerCase();
      var en = /^en(?:-|$)/.test(locale);
      function showBootError(kind, detail) {
        if (window.__FD_BOOTED__) return;
        var root = document.getElementById('root');
        if (!root) return;
        var wrap = document.createElement('div');
        wrap.className = 'fd-boot';
        wrap.setAttribute('role', 'alert');
        wrap.setAttribute('data-testid', 'boot-error-card');
        wrap.setAttribute('data-boot-kind', kind === 'timeout' ? 'timeout' : 'error');
        var card = document.createElement('div');
        card.className = 'fd-boot-card';
        var h1 = document.createElement('h1');
        h1.textContent = kind === 'timeout'
          ? (en ? 'Orca FlowDeck did not start in time' : 'Orca FlowDeck 面板启动超时')
          : (en ? 'Orca FlowDeck failed to load' : 'Orca FlowDeck 面板加载失败');
        var p = document.createElement('p');
        p.textContent = kind === 'timeout'
          ? (en ? 'The panel did not receive a worker response within ${BOOT_TIMEOUT_SECONDS}s. Close and reopen the panel or reload Orca FlowDeck in Orca settings.'
                : '面板在 ${BOOT_TIMEOUT_SECONDS} 秒内未收到插件后台响应，请关闭并重新打开面板，或在 Orca 设置中重载 Orca FlowDeck 插件。')
          : (en ? 'The panel script failed to initialize. Retry or reload Orca FlowDeck in Orca settings.'
                : '面板脚本未能正常初始化，请重试或在 Orca 设置中重载 Orca FlowDeck 插件。');
        var pre = document.createElement('pre');
        pre.textContent = String(detail || 'unknown');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-testid', 'orca-boot-retry');
        btn.textContent = en ? 'Retry' : '重试加载';
        btn.onclick = function () { window.__FD_BOOTED__ = false; window.location.reload(); };
        card.appendChild(h1);
        card.appendChild(p);
        card.appendChild(pre);
        card.appendChild(btn);
        wrap.appendChild(card);
        root.replaceChildren(wrap);
      }
      window.__fdBootFail = showBootError;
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
  <script defer src="./app.js" onerror="window.__fdBootFail && window.__fdBootFail('error', 'app.js failed to load')"></script>
</body>
</html>
`
}

export async function buildPanel() {
  if (!existsSync(ENTRY_POINT)) {
    throw new Error(`panel entry point is missing: ${rel(ENTRY_POINT)}`)
  }
  ensureGeneratedSources()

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
    plugins: [tsExtensionResolverPlugin],
  })

  const outputs = new Map(result.outputFiles.map((file) => [path.basename(file.path), file]))
  const appJs = outputs.get('app.js')
  const appCss = outputs.get('app.css')
  if (!appJs) throw new Error('panel build produced no app.js')
  if (!appCss) throw new Error('panel build produced no app.css')

  const css = (await esbuild.transform(appCss.text, { loader: 'css', minify: true, target: ['chrome114'] })).code
  const js = appJs.text
  const indexHtml = renderIndexHtml()

  const gateReport = assertPanelBundleGates({ html: indexHtml, js, css })
  const fixtureReport = assertSingleSourceHostTokens()
  assertNoForbiddenLiterals(js, 'panel/app.js', [...FORBIDDEN_LITERALS, ...PANEL_FORBIDDEN_LITERALS])

  const sizes = [
    ['index.html', indexHtml, MAX_INDEX_HTML_BYTES],
    ['app.js', js, MAX_APP_JS_BYTES],
    ['app.css', css, MAX_APP_CSS_BYTES],
  ].map(([name, text, limit]) => ({ name, text, limit, bytes: Buffer.byteLength(text, 'utf8') }))

  for (const file of sizes) {
    if (file.bytes > file.limit) {
      throw new Error(`panel/${file.name} is ${file.bytes} B, exceeding its ${(file.limit / 1024).toFixed(0)} KiB budget`)
    }
  }

  mkdirSync(PANEL_DIR, { recursive: true })
  for (const file of sizes) writeFileSync(path.join(PANEL_DIR, file.name), file.text)
  nodeCheck(path.join(PANEL_DIR, 'app.js'))

  console.log(
    `[build:panel] gates passed: node --check, classic IIFE, zero React, ${gateReport.requiredHostVars} required --orca-* vars, `
    + `${gateReport.fdTokens.referencedCount} defined --fd-* refs, WCAG AA semantic contrast (>=4.5:1 light/dark), `
    + `host-tokens@${fixtureReport.version} (${fixtureReport.tokenCount} vars, ${fixtureReport.consumersChecked.length} harness), `
    + 'zero CDN/hardcoded hex/T1-T4/forbidden glyphs',
  )
  for (const file of sizes) {
    console.log(`[build:panel] ${rel(path.join(PANEL_DIR, file.name))} (${file.bytes} B, ${(file.bytes / 1024).toFixed(1)} KiB / ${(file.limit / 1024).toFixed(0)} KiB)`)
  }
  return sizes
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await buildPanel()
    console.log('[build:panel] ok')
  } catch (err) {
    console.error(`[build:panel] FAILED: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
