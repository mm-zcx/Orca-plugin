// Verifies FlowDeck v1.0 manifest red lines, zero-React/Vite & strict-TS gates,
// panel/core static gates, built core.mjs exports & budget, and 3 built-in Track Default Roles.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  FORBIDDEN_LITERALS,
  MIN_SEMANTIC_TEXT_CONTRAST,
  PANEL_FORBIDDEN_LITERALS,
  REQUIRED_HOST_CSS_VARS,
  SEMANTIC_TEXT_TOKENS,
  assertDefinedFdTokens,
  assertNoForbiddenLiterals,
  assertPanelBundleGates,
  assertSemanticTextContrast,
  assertSingleSourceHostTokens,
} from '../../scripts/lib/gates.mjs'
import { ORCA_HOST_TOKENS, ORCA_HOST_TOKEN_NAMES, ORCA_HOST_TOKENS_VERSION } from '../fixtures/host-tokens.mjs'
import { CORE_EXPORTS, MAX_CORE_BYTES, assertCoreShape } from '../../scripts/build.mjs'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..')
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'flowdeck')

test('packages/flowdeck/package.json enforces zero React and zero Vite (#106 Q1=C)', () => {
  const pkg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
  for (const forbidden of ['react', 'react-dom', '@types/react', '@types/react-dom', 'vite', '@vitejs/plugin-react']) {
    assert.equal(forbidden in allDeps, false, `packages/flowdeck/package.json must not depend on ${forbidden}`)
  }
  assert.ok('esbuild' in (pkg.devDependencies || {}))
  assert.ok('typescript' in (pkg.devDependencies || {}))
})

test('plugins/flowdeck/tsconfig.json enforces strict TypeScript with allowJs forbidden', () => {
  const tsconfig = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'tsconfig.json'), 'utf8'))
  assert.equal(tsconfig.compilerOptions?.strict, true)
  assert.equal(tsconfig.compilerOptions?.noEmit, true)
  assert.notEqual(tsconfig.compilerOptions?.allowJs, true)
})

test('plugins/flowdeck/orca-plugin.json satisfies all manifest zero-increment red lines', () => {
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8'))
  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.pluginApi, 1)
  assert.equal(manifest.id, 'flowdeck')
  assert.equal(manifest.name, 'Orca FlowDeck')
  assert.equal(manifest.version, '1.1.0')
  assert.equal(manifest.engines?.orca, '>=1.4.314')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.main, 'src/worker.ts')

  const caps = manifest.capabilities.map((c) => c.kind)
  assert.deepEqual(caps, [
    'workspace:read',
    'workspace:write',
    'workspace:create',
    'agent:read',
    'agent:launch',
    'terminal:send',
    'settings:own',
    'notifications:show',
  ])
  for (const banned of ['history:read', 'storage:own', 'terminal:read', 'secrets:own', 'automation:read', 'automation:write']) {
    assert.equal(caps.includes(banned), false, `manifest must not declare forbidden capability ${banned}`)
  }

  assert.deepEqual(
    manifest.contributes.events.map((e) => e.on),
    ['workspace.changed', 'workspace.created', 'workspace.removed', 'agent.status.changed'],
  )
  assert.deepEqual(manifest.contributes.hooks, [{ event: 'agent.tool.after', onError: 'pass' }])
  assert.equal(manifest.contributes.panels.length, 1)
  assert.equal(manifest.contributes.panels[0].id, 'flowdeck')
  assert.equal(manifest.contributes.panels[0].ui, 'html')
  assert.equal(manifest.contributes.panels[0].whenHidden, 'keep')

  assert.deepEqual(
    manifest.contributes.statusBarItems.map((s) => s.id),
    ['flowdeck-work', 'flowdeck-env'],
  )
  assert.equal(manifest.contributes.commands.length, 8)
  for (const cmd of manifest.contributes.commands) {
    assert.equal(cmd.when, 'workspace', `command ${cmd.id} must set when="workspace"`)
    assert.ok(cmd.id.startsWith('flowdeck.'), `command ${cmd.id} must use flowdeck.* prefix`)
  }
  assert.deepEqual(
    manifest.contributes.settings.map((s) => s.key),
    ['dataDir', 'notificationsEnabled', 'dispatchAutoFocus', 'deliveryAutoEnter'],
  )
  assert.equal(manifest.contributes.mcpServers.length, 1)
  assert.equal(manifest.contributes.mcpServers[0].name, 'flowdeck')
})

test('panel and core static gates reject every forbidden pattern and pass clean inputs', () => {
  const validSemanticTokensCss = `
:root {
  --fd-link: #0969da;
  --fd-info-text: var(--fd-link);
  --fd-success-text: #15803d;
  --fd-warning-text: #b45309;
  --fd-danger-text: #b91c1c;
  --fd-purple-text: #7e22ce;
}
:root[data-theme="dark"], :root.dark {
  --fd-link: #4493f8;
  --fd-success-text: #86efac;
  --fd-warning-text: #fbbf24;
  --fd-danger-text: #fca5a5;
  --fd-purple-text: #d8b4fe;
}
`
  const validCss = `${validSemanticTokensCss}\n${REQUIRED_HOST_CSS_VARS.map((v, i) => `.c${i}{color:var(${v});}`).join('\n')}`
  const validHtml = '<!doctype html><html><head><link rel="stylesheet" href="./app.css" /></head><body><script defer src="./app.js"></script></body></html>'
  const validJs = '(() => { const root = document.getElementById("root"); if (root) root.dataset.ready = "1"; })();'

  assert.equal(REQUIRED_HOST_CSS_VARS.length, 10, 'REQUIRED_HOST_CSS_VARS must enforce all 10 host variables')
  for (const fgVar of ['--orca-card-foreground', '--orca-popover-foreground', '--orca-secondary-foreground', '--orca-accent-foreground']) {
    assert.equal(REQUIRED_HOST_CSS_VARS.includes(fgVar), true, `REQUIRED_HOST_CSS_VARS must include ${fgVar}`)
  }

  assert.doesNotThrow(() => assertPanelBundleGates({ html: validHtml, js: validJs, css: validCss }))
  assert.doesNotThrow(() => assertNoForbiddenLiterals(validJs, 'panel/app.js', [...FORBIDDEN_LITERALS, ...PANEL_FORBIDDEN_LITERALS]))
  assert.doesNotThrow(() => assertCoreShape('export const ok = true;'))

  // Gate 1: Undefined --fd-* token reference
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: `${validCss}\n.broken{color:var(--fd-undefined-token);}` }),
    /undefined --fd-\* token/,
  )
  assert.throws(
    () => assertDefinedFdTokens('.a{background:var(--fd-success);color:var(--fd-info);}'),
    /--fd-info, --fd-success/,
  )

  // Gate 2: Missing required host CSS var (including newly added foreground vars)
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: `${validSemanticTokensCss}\n.a{color:var(--orca-background);}` }),
    /must consume Orca host CSS variable/,
  )
  const missingFgCss = `${validSemanticTokensCss}\n${REQUIRED_HOST_CSS_VARS.filter((v) => v !== '--orca-accent-foreground').map((v, i) => `.c${i}{color:var(${v});}`).join('\n')}`
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: missingFgCss }),
    /--orca-accent-foreground/,
  )

  // Gate 3: WCAG 2.1 semantic text contrast < 4.5:1 rejected
  const lowContrastCss = validCss.replace('--fd-warning-text: #b45309;', '--fd-warning-text: #ca8a04;')
  assert.throws(
    () => assertSemanticTextContrast(lowContrastCss, ORCA_HOST_TOKENS),
    /WCAG 2\.1 semantic text contrast gate/,
  )
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: lowContrastCss }),
    /WCAG 2\.1 semantic text contrast gate/,
  )

  // Hardcoded background hex
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: `${validCss}\nbody{background:#ffffff;}` }),
    /hardcoded light\/dark background hex/,
  )
  // External CDN in CSS / HTML / JS
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: validJs, css: `${validCss}\n@import url("https://fonts.googleapis.com/css");` }),
    /external CDN @import/,
  )
  assert.throws(
    () => assertPanelBundleGates({ html: '<script src="https://cdn.example.com/a.js"></script>', js: validJs, css: validCss }),
    /external HTTP\(S\)/,
  )
  // Forbidden glyphs and T1-T4 codes
  for (const glyph of ['▶', '▾', '▸', '■']) {
    assert.throws(
      () => assertPanelBundleGates({ html: validHtml, js: `const s = "${glyph}";`, css: validCss }),
      /forbidden UI glyph/,
    )
  }
  for (const code of ['T1', 'T2', 'T3a', 'T3b', 'T3c', 'T4']) {
    assert.throws(
      () => assertPanelBundleGates({ html: validHtml, js: `const label = "Route ${code}";`, css: validCss }),
      /internal transport code/,
    )
  }
  // ReactDOM & legacy tokens & ESM
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: 'ReactDOM.createRoot(root)', css: validCss }),
    /ReactDOM/,
  )
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: 'const a = approvalToken;', css: validCss }),
    /approvalToken/,
  )
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: 'const a = "Team: ON";', css: validCss }),
    /Team: ON\/OFF/,
  )
  assert.throws(
    () => assertPanelBundleGates({ html: validHtml, js: 'import x from "./x.js";', css: validCss }),
    /top-level ESM/,
  )
  assert.throws(
    () => assertNoForbiddenLiterals('react-dom', 'panel/app.js', [...FORBIDDEN_LITERALS, ...PANEL_FORBIDDEN_LITERALS]),
    /forbidden literal/,
  )
  // Core shape gates
  assert.throws(() => assertCoreShape('import "sidecar_sdk"'), /sidecar_sdk/)
  assert.throws(() => assertCoreShape('process.on("SIGTERM", () => {})'), /signal handler/)
})

test('U1 four new build gates pass on real panel/app.css and single-source host-tokens fixture', () => {
  const builtCssPath = path.join(PLUGIN_ROOT, 'panel', 'app.css')
  assert.equal(existsSync(builtCssPath), true, 'plugins/flowdeck/panel/app.css must exist')
  const builtCss = readFileSync(builtCssPath, 'utf8')

  // Gate 1: Zero undefined --fd-* references
  const fdReport = assertDefinedFdTokens(builtCss)
  assert.ok(fdReport.definedCount > 0 && fdReport.referencedCount > 0)

  // Gate 2: All 10 required --orca-* host vars consumed
  for (const cssVar of REQUIRED_HOST_CSS_VARS) {
    assert.equal(builtCss.includes(cssVar), true, `built panel/app.css missing ${cssVar}`)
  }

  // Gate 3: All 5 semantic text tokens >= 4.5:1 in both light and dark on --orca-secondary
  const contrastReport = assertSemanticTextContrast(builtCss, ORCA_HOST_TOKENS)
  for (const theme of ['light', 'dark']) {
    for (const token of SEMANTIC_TEXT_TOKENS) {
      const entry = contrastReport[theme][token]
      assert.ok(entry && entry.ratio >= MIN_SEMANTIC_TEXT_CONTRAST, `${theme} ${token} contrast below ${MIN_SEMANTIC_TEXT_CONTRAST}`)
    }
  }

  // Gate 4: Single-source host-tokens.mjs fixture (22 tokens, Orca version) + verify-panel.mjs consumer
  assert.equal(ORCA_HOST_TOKEN_NAMES.length, 22)
  assert.match(ORCA_HOST_TOKENS_VERSION, /^\d+\.\d+\.\d+$/)
  const fixtureReport = assertSingleSourceHostTokens()
  assert.equal(fixtureReport.tokenCount, 22)
  assert.ok(fixtureReport.consumersChecked.some((p) => p.endsWith('verify-panel.mjs')))

  // Gate 4 negative tests: reject missing import and inline --orca-* tokens
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'fd-gate4-'))
  try {
    const noImportFile = path.join(tmpDir, 'verify-no-import.mjs')
    writeFileSync(noImportFile, 'export const x = 1;\n')
    assert.throws(
      () => assertSingleSourceHostTokens({ consumerPaths: [noImportFile] }),
      /must import Orca host tokens from fixtures\/host-tokens\.mjs/,
    )

    const inlineTokenFile = path.join(tmpDir, 'verify-inline.mjs')
    writeFileSync(
      inlineTokenFile,
      'import { renderHostTokensCss } from "./fixtures/host-tokens.mjs";\nconst s = ":root { --orca-primary: #0969da; }";\n',
    )
    assert.throws(
      () => assertSingleSourceHostTokens({ consumerPaths: [inlineTokenFile] }),
      /must not inline hardcoded host CSS token/,
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('built plugins/flowdeck/bundle/core.mjs fits <= 3.5 MiB and exports all required symbols', async () => {
  const corePath = path.join(PLUGIN_ROOT, 'bundle', 'core.mjs')
  assert.equal(existsSync(corePath), true, 'bundle/core.mjs must exist (run npm run build:core)')
  const size = statSync(corePath).size
  assert.ok(size > 0 && size <= MAX_CORE_BYTES, `core.mjs size ${size} B exceeds limit ${MAX_CORE_BYTES} B`)
  const mod = await import(pathToFileURL(corePath).href)
  for (const name of CORE_EXPORTS) {
    assert.ok(name in mod, `core.mjs missing required export: ${name}`)
  }
})

test('3 built-in Track Default Roles exist (and retired 4 do not) and each fits within 3,072 B budget', () => {
  const expected = ['architect', 'implementer', 'researcher']
  for (const role of expected) {
    const file = path.join(PLUGIN_ROOT, 'prompts', 'default', `${role}.md`)
    assert.equal(existsSync(file), true, `missing built-in persona ${role}.md`)
    const bytes = statSync(file).size
    assert.ok(bytes > 0 && bytes <= 3_072, `${role}.md is ${bytes} B, exceeding 3,072 B`)
  }
  for (const retired of ['debugger', 'reviewer', 'tester', 'writer']) {
    const file = path.join(PLUGIN_ROOT, 'prompts', 'default', `${retired}.md`)
    assert.equal(existsSync(file), false, `retired built-in persona ${retired}.md must not exist`)
  }
})
