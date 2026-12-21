/**
 * plugins/flowdeck/src/__tests__/release-audit.test.ts —
 * Orca FlowDeck v1.0.0 release static audit, least-privilege call-site verification,
 * sole `orca-compat/` `node:child_process` boundary, zero-React/CDN/hex/T1-T4/glyph gates,
 * and artifact size & file-count budget enforcement (docs/specs/flowdeck-v1.0.md §1.1, §1.3, §1.4, §10.2 A8).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..')
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages', 'flowdeck')

interface FlowDeckManifest {
  manifestVersion: number
  id: string
  name: string
  version: string
  engines: { orca: string }
  execution: string
  pluginApi: number
  main: string
  capabilities: Array<{ kind: string }>
  contributes: {
    panels: Array<{ id: string; title: string; icon: string; entry: string; ui: string; whenHidden?: string }>
    hooks: Array<{ event: string; onError: string }>
    events: Array<{ on: string }>
    settings: Array<{ key: string; type: string; default: unknown; placeholder?: string }>
    statusBarItems: Array<{ id: string; command: string; alignment?: string }>
    commands: Array<{ id: string; title: string; when?: string }>
    mcpServers: Array<{ name: string; command: string; args: string[] }>
  }
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  )
}

async function walkSourceFiles(
  dir: string,
  options: { excludeDirs?: ReadonlySet<string>; extensions?: RegExp; excludeDts?: boolean } = {},
): Promise<string[]> {
  const excludeDirs = options.excludeDirs ?? new Set(['__tests__', 'fixtures', 'node_modules', '.orca'])
  const extensions = options.extensions ?? /\.(ts|tsx|mts|mjs|js)$/
  const out: string[] = []
  const visit = async (current: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (excludeDirs.has(entry.name)) continue
        await visit(full)
      } else if (entry.isFile() && extensions.test(entry.name)) {
        if (options.excludeDts && entry.name.endsWith('.d.ts')) continue
        out.push(full)
      }
    }
  }
  await visit(dir)
  return out.sort()
}

/**
 * Strip single-line (`// ...`) and block (`/* ... *\/`) comments while keeping string/template literals intact.
 */
function stripJsComments(source: string): string {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < n) {
        const c = source[i]
        out += c
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1]
          i += 2
          continue
        }
        i += 1
        if (c === quote) break
      }
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

describe('Release Audit: FlowDeck v1.1.0 manifest exact counts & toolchain contract', () => {
  test('orca-plugin.json, package.json, and tsconfig.json match v1.1.0 locked identity and exact counts', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as FlowDeckManifest
    const pluginPkg = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')) as {
      version: string
      type?: string
    }
    const tsconfig = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { strict?: boolean; allowJs?: boolean; noEmit?: boolean }
    }

    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.id, 'flowdeck')
    assert.equal(manifest.name, 'Orca FlowDeck')
    assert.equal(manifest.version, '1.1.0')
    assert.equal(pluginPkg.version, '1.1.0')
    assert.equal(pluginPkg.type, 'module')
    assert.equal(manifest.engines.orca, '>=1.4.314')
    assert.equal(manifest.execution, 'trusted-worker')
    assert.equal(manifest.pluginApi, 1)
    assert.equal(manifest.main, 'src/worker.ts')

    // Strict TypeScript with allowJs forbidden (#106 Q1=C)
    assert.equal(tsconfig.compilerOptions?.strict, true)
    assert.notEqual(tsconfig.compilerOptions?.allowJs, true, 'allowJs must never be enabled in plugins/flowdeck/tsconfig.json')

    // Exact 8 capabilities (zero increment red line)
    const capKinds = manifest.capabilities.map((c) => c.kind)
    assert.equal(capKinds.length, 8)
    assert.deepEqual(capKinds, [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'settings:own',
      'notifications:show',
    ])
    for (const forbidden of [
      'history:read',
      'storage:own',
      'terminal:read',
      'secrets:own',
      'appearance:write',
      'automation:read',
      'automation:write',
    ]) {
      assert.equal(capKinds.includes(forbidden), false, `forbidden capability declared: ${forbidden}`)
    }

    // Exact 4 events
    const eventNames = manifest.contributes.events.map((e) => e.on)
    assert.equal(eventNames.length, 4)
    assert.deepEqual(eventNames, [
      'workspace.changed',
      'workspace.created',
      'workspace.removed',
      'agent.status.changed',
    ])

    // Exact 1 observe-only hook (agent.prompt.before strictly forbidden)
    assert.equal(manifest.contributes.hooks.length, 1)
    assert.deepEqual(manifest.contributes.hooks, [{ event: 'agent.tool.after', onError: 'pass' }])
    assert.equal(
      manifest.contributes.hooks.some((h) => h.event === 'agent.prompt.before'),
      false,
      'agent.prompt.before hook is strictly forbidden',
    )

    // Exact 4 host infrastructure settings (zero Agent/Model/Effort/Surface/Isolation keys)
    const settingKeys = manifest.contributes.settings.map((s) => s.key)
    assert.equal(settingKeys.length, 4)
    assert.deepEqual(settingKeys, [
      'dataDir',
      'notificationsEnabled',
      'dispatchAutoFocus',
      'deliveryAutoEnter',
    ])
    const dataDirSetting = manifest.contributes.settings.find((s) => s.key === 'dataDir')
    assert.equal(dataDirSetting?.default, '')
    assert.equal(dataDirSetting?.placeholder, '~/.orca/flowdeck')

    // Exact 8 commands, all with when: "workspace"
    assert.equal(manifest.contributes.commands.length, 8)
    assert.deepEqual(
      manifest.contributes.commands.map((c) => c.id),
      [
        'flowdeck.open-status-target',
        'flowdeck.new-demand',
        'flowdeck.refresh-status',
        'flowdeck.focus-active-ticket',
        'flowdeck.run-skill',
        'flowdeck.run-checks',
        'flowdeck.sync-skills',
        'flowdeck.reload-roster',
      ],
    )
    for (const cmd of manifest.contributes.commands) {
      assert.equal(cmd.when, 'workspace', `command ${cmd.id} must declare when: "workspace"`)
    }

    // Exact 2 right-aligned status bar items
    assert.equal(manifest.contributes.statusBarItems.length, 2)
    assert.deepEqual(
      manifest.contributes.statusBarItems.map((s) => ({ id: s.id, command: s.command, alignment: s.alignment })),
      [
        { id: 'flowdeck-work', command: 'flowdeck.open-status-target', alignment: 'right' },
        { id: 'flowdeck-env', command: 'flowdeck.refresh-status', alignment: 'right' },
      ],
    )

    // Exact 1 HTML panel
    assert.equal(manifest.contributes.panels.length, 1)
    assert.deepEqual(manifest.contributes.panels[0], {
      id: 'flowdeck',
      title: 'FlowDeck',
      icon: 'layers',
      entry: 'panel/index.html',
      ui: 'html',
      whenHidden: 'keep',
    })

    // Exact 1 MCP server
    assert.equal(manifest.contributes.mcpServers.length, 1)
    const mcp = manifest.contributes.mcpServers[0]!
    assert.equal(mcp.name, 'flowdeck')
    assert.equal(mcp.command, 'node')
    assert.equal(mcp.args[0], '-e')
    const launcher = mcp.args[1] ?? ''
    assert.ok(launcher.includes('ORCA_FLOWDECK_DATA_DIR'), 'MCP launcher must honor ORCA_FLOWDECK_DATA_DIR')
    assert.ok(launcher.includes('ORCA_FLOWDECK_REAL_HOME'), 'MCP launcher must honor ORCA_FLOWDECK_REAL_HOME')
    assert.ok(launcher.includes('data-dir.json'), 'MCP launcher must resolve data-dir.json')
    assert.ok(launcher.includes('mcp-server.mjs'), 'MCP launcher must load mcp-server.mjs')
    assert.ok(launcher.includes('runThinMcpCli'), 'MCP launcher must invoke runThinMcpCli')

    // packages/flowdeck/package.json alignment & zero React/Vite
    const workspacePkgPath = path.join(PACKAGES_DIR, 'package.json')
    if (await exists(workspacePkgPath)) {
      const workspacePkg = JSON.parse(await fs.readFile(workspacePkgPath, 'utf8')) as {
        version: string
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
      }
      assert.equal(workspacePkg.version, '1.1.0')
      const allDeps = { ...workspacePkg.dependencies, ...workspacePkg.devDependencies }
      for (const banned of ['react', 'react-dom', '@types/react', '@types/react-dom', 'vite', '@vitejs/plugin-react']) {
        assert.equal(Object.hasOwn(allDeps, banned), false, `packages/flowdeck/package.json must not depend on ${banned}`)
      }
    }
  })
})

describe('Release Audit: 8-capability active call-site & least-privilege audit', () => {
  test('every declared capability has >= 1 active non-test call site and zero unapproved host.call methods exist', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as FlowDeckManifest
    const srcDir = path.join(PLUGIN_ROOT, 'src')
    const sourceFiles = await walkSourceFiles(srcDir, { excludeDts: true })
    assert.ok(sourceFiles.length >= 25, `expected >= 25 FlowDeck worker source files, got ${sourceFiles.length}`)

    const strippedByFile = new Map<string, string>()
    for (const file of sourceFiles) {
      const raw = await fs.readFile(file, 'utf8')
      strippedByFile.set(path.relative(PLUGIN_ROOT, file), stripJsComments(raw))
    }

    const CAPABILITY_CALL_SITES: Record<string, RegExp[]> = {
      'workspace:read': [
        /host\.call\(\s*['"]workspace\.list['"]/,
        /host\.call\(\s*['"]workspace\.readContext['"]/,
        /host\.call\(\s*['"]terminal\.list['"]/,
        /events\.on\(\s*['"]workspace\.(?:changed|created|removed)['"]/,
      ],
      'workspace:write': [
        /host\.call\(\s*['"]terminal\.focus['"]/,
        /host\.call\(\s*['"]workspace\.open['"]/,
        /host\.call\(\s*['"]editor\.open['"]/,
        /host\.call\(\s*['"]commands\.run['"]/,
      ],
      'workspace:create': [/host\.call\(\s*['"]workspace\.create['"]/],
      'agent:read': [
        /host\.call\(\s*['"]agents\.list['"]/,
        /events\.on\(\s*['"]agent\.status\.changed['"]/,
      ],
      'agent:launch': [
        /host\.call\(\s*['"]agent\.launch['"]/,
        /host\.call\(\s*['"]agent\.resume['"]/,
      ],
      'terminal:send': [/host\.call\(\s*['"]terminal\.sendText['"]/],
      'settings:own': [/settings\.(?:get|set|onDidChange)\(/],
      'notifications:show': [/host\.call\(\s*['"]notifications\.show['"]/],
    }

    const declared = manifest.capabilities.map((c) => c.kind)
    assert.deepEqual([...declared].sort(), Object.keys(CAPABILITY_CALL_SITES).sort())

    for (const cap of declared) {
      const patterns = CAPABILITY_CALL_SITES[cap]!
      const matchedFiles: string[] = []
      for (const [rel, code] of strippedByFile) {
        if (patterns.some((re) => re.test(code))) matchedFiles.push(rel)
      }
      assert.ok(
        matchedFiles.length > 0,
        `declared capability "${cap}" has ZERO active non-test call sites in plugins/flowdeck/src/`,
      )
    }

    const ALLOWED_HOST_METHODS = new Set([
      'workspace.list',
      'workspace.readContext',
      'terminal.list',
      'terminal.focus',
      'workspace.open',
      'editor.open',
      'commands.run',
      'workspace.create',
      'agents.list',
      'agent.launch',
      'agent.resume',
      'terminal.sendText',
      'statusBar.update',
      'notifications.show',
    ])

    const calledMethods = new Set<string>()
    const hostCallRe = /host\.call\(\s*['"]([^'"]+)['"]/g
    for (const [rel, code] of strippedByFile) {
      for (const match of code.matchAll(hostCallRe)) {
        const method = match[1]!
        calledMethods.add(method)
        assert.ok(ALLOWED_HOST_METHODS.has(method), `unapproved host.call("${method}") found in ${rel}`)
      }
    }
    assert.ok(calledMethods.size >= 12, `expected >= 12 distinct audited host.call methods, got ${calledMethods.size}`)
    assert.equal(calledMethods.has('agent.listSessions'), false, 'agent.listSessions (history:read) is strictly forbidden')
  })
})

describe('Release Audit: sole orca-compat child_process gate & forbidden static patterns', () => {
  test('node:child_process is strictly confined to plugins/flowdeck/src/orca-compat/ (and never in panel/shared/mcp)', async () => {
    const pluginFiles = await walkSourceFiles(path.join(PLUGIN_ROOT, 'src'), { excludeDts: true })
    const cpViolations: string[] = []
    let compatImportCount = 0

    for (const file of pluginFiles) {
      const rel = path.relative(PLUGIN_ROOT, file).split(path.sep).join('/')
      const code = stripJsComments(await fs.readFile(file, 'utf8'))
      const importsChildProcess =
        /(?:from|import|require|getBuiltinModule)\s*\(?\s*['"](?:node:)?child_process['"]/.test(code)
      if (importsChildProcess) {
        if (rel.startsWith('src/orca-compat/')) {
          compatImportCount += 1
        } else {
          cpViolations.push(rel)
        }
      }
    }

    assert.equal(compatImportCount, 1, 'exactly one module in src/orca-compat/ (cli-transport.ts) should import node:child_process')
    assert.deepEqual(
      cpViolations,
      [],
      `node:child_process is strictly restricted to src/orca-compat/; violations: ${cpViolations.join(', ')}`,
    )

    // Ensure packages/flowdeck/src/{panel,shared,mcp} also have ZERO node:child_process imports
    for (const sub of ['panel', 'shared', 'mcp']) {
      const dir = path.join(PACKAGES_DIR, 'src', sub)
      if (!(await exists(dir))) continue
      const files = await walkSourceFiles(dir, { excludeDts: true })
      const pkgCpViolations: string[] = []
      for (const file of files) {
        const code = stripJsComments(await fs.readFile(file, 'utf8'))
        if (/(?:from|import|require|getBuiltinModule)\s*\(?\s*['"](?:node:)?child_process['"]/.test(code)) {
          pkgCpViolations.push(path.relative(REPO_ROOT, file))
        }
      }
      assert.deepEqual(pkgCpViolations, [], `packages/flowdeck/src/${sub} must not import child_process`)
    }
  })

  test('zero forbidden host APIs, zero agent.listSessions, zero cross-plugin imports in production sources', async () => {
    const scanDirs = [path.join(PLUGIN_ROOT, 'src')]
    for (const sub of ['panel', 'shared', 'mcp', 'engine']) {
      const dir = path.join(PACKAGES_DIR, 'src', sub)
      if (await exists(dir)) scanDirs.push(dir)
    }

    const files: string[] = []
    for (const dir of scanDirs) {
      files.push(...(await walkSourceFiles(dir, { excludeDts: true })))
    }
    assert.ok(files.length >= 40, `expected >= 40 production source files scanned, got ${files.length}`)

    const FORBIDDEN_PATTERNS: Array<{ label: string; re: RegExp }> = [
      { label: 'agent.listSessions', re: /\bagent\.listSessions\b/ },
      { label: 'project.setHidden', re: /\bproject\.setHidden\b/ },
      { label: 'sidebar.right.toggle', re: /sidebar\.right\.toggle/ },
      { label: 'orca plugin open', re: /orca\s+plugin\s+open/ },
      { label: 'window.confirm', re: /\bwindow\.confirm\b/ },
      { label: 'terminal.close', re: /\bterminal\.close\b/ },
      { label: 'cross-plugin import from plugins/mattpocock-deck', re: /from\s+['"][^'"]*plugins\/mattpocock-deck/ },
      { label: 'cross-plugin import from plugins/team-agent-router', re: /from\s+['"][^'"]*plugins\/team-agent-router/ },
      { label: 'cross-package import from packages/mattpocock-deck', re: /from\s+['"][^'"]*packages\/mattpocock-deck/ },
      { label: 'ponytail CSV writer lock (.ponytail-writer)', re: /\.ponytail-writer/ },
      { label: 'ponytail band lock (.agy-band.lock)', re: /\.agy-band\.lock/ },
      { label: 'external .ponytail-active flag file', re: /\.ponytail-active/ },
      { label: 'SkillLens 30-day watermark.json ledger', re: /\bwatermark\.json\b/ },
      { label: 'SkillLens session-index.json ledger', re: /\bsession-index\.json\b/ },
    ]

    const violations: string[] = []
    for (const file of files) {
      const code = stripJsComments(await fs.readFile(file, 'utf8'))
      const rel = path.relative(REPO_ROOT, file)
      for (const { label, re } of FORBIDDEN_PATTERNS) {
        if (re.test(code)) violations.push(`${rel}: matched forbidden pattern "${label}"`)
      }
    }
    assert.deepEqual(violations, [], `static forbidden scan violations:\n${violations.join('\n')}`)
  })

  test('panel sources & built bundles enforce zero React/CDN/hardcoded-hex/localStorage/node:*/T1-T4/forbidden-glyphs', async () => {
    const panelSrcDir = path.join(PACKAGES_DIR, 'src', 'panel')
    if (await exists(panelSrcDir)) {
      const panelFiles = await walkSourceFiles(panelSrcDir, { excludeDts: true, extensions: /\.(ts|tsx|css)$/ })
      assert.ok(panelFiles.length >= 10, `expected >= 10 panel source files, got ${panelFiles.length}`)
      const srcViolations: string[] = []
      for (const file of panelFiles) {
        const rel = path.relative(REPO_ROOT, file)
        const raw = await fs.readFile(file, 'utf8')
        const code = file.endsWith('.css') ? raw.replace(/\/\*[\s\S]*?\*\//g, '') : stripJsComments(raw)
        if (/\b(?:window\.)?localStorage\b/.test(code)) srcViolations.push(`${rel}: localStorage forbidden`)
        if (/from\s+['"]node:/.test(code) || /require\(\s*['"]node:/.test(code)) {
          srcViolations.push(`${rel}: node:* built-in import forbidden`)
        }
        if (/from\s+['"]react(?:-dom)?(?:\/[^'"]*)?['"]/.test(code)) {
          srcViolations.push(`${rel}: React import forbidden`)
        }
        if (/[▶▾▸■]/.test(code)) srcViolations.push(`${rel}: forbidden glyph (▶/▾/▸/■)`)
        if (!file.endsWith(path.join('generated', 'prompt-data.ts')) && /\b(?:T1|T2|T3a|T3b|T3c|T4)\b/.test(code)) {
          srcViolations.push(`${rel}: internal transport code T1-T4 forbidden`)
        }
      }
      assert.deepEqual(srcViolations, [], `panel source violations:\n${srcViolations.join('\n')}`)
    }

    // Built artifacts gate
    const coreJs = await fs.readFile(path.join(PLUGIN_ROOT, 'bundle', 'core.mjs'), 'utf8')
    const mcpJs = await fs.readFile(path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs'), 'utf8')
    const panelJs = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.js'), 'utf8')
    const panelCss = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.css'), 'utf8')
    const panelHtml = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'index.html'), 'utf8')

    const FORBIDDEN_BUNDLE_LITERALS = [
      'antigravity-session',
      'ANTIGRAVITY_',
      'com.google.antigravity',
      '.gemini/antigravity',
      '.gemini/config/plugins',
      'ui://matt-skills-deck',
      'dsh-mattpocock-skills-deck',
      'DSH harness',
    ]
    for (const [label, text] of [
      ['bundle/core.mjs', coreJs],
      ['bundle/mcp-server.mjs', mcpJs],
      ['panel/app.js', panelJs],
    ] as const) {
      for (const lit of FORBIDDEN_BUNDLE_LITERALS) {
        assert.equal(text.includes(lit), false, `${label} contains forbidden literal "${lit}"`)
      }
    }

    // Zero React / chunk loaders / CDN / approvalToken / Team: ON|OFF / T1-T4 / forbidden glyphs in panel/app.js
    const PANEL_JS_CHECKS: Array<[RegExp, string]> = [
      [/^\s*(?:import|export)\s/m, 'top-level ESM import/export'],
      [/\bimport\s*\(/, 'dynamic import()'],
      [/\/preload\.js/, '/preload.js reference'],
      [/\btype\s*=\s*["']?module\b/i, 'type=module'],
      [/__MSD_CLASSIC_CHUNKS__/, '__MSD_CLASSIC_CHUNKS__'],
      [/\/assets\/chunks\//, '/assets/chunks/'],
      [/__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED/, 'React internal runtime'],
      [/react\.transitional\.element/, 'React 19 element symbol'],
      [/\bReactDOM\b/, 'ReactDOM symbol'],
      [/\bapprovalToken\b/, 'legacy approvalToken'],
      [/Team:\s*(?:ON|OFF)\b/, 'legacy Team: ON/OFF'],
      [/https?:\/\/(?:fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare)/i, 'external CDN URL'],
      [/[▶▾▸■]/, 'forbidden glyph (▶/▾/▸/■)'],
      [/\b(?:T1|T2|T3a|T3b|T3c|T4)\b/, 'internal transport code T1-T4'],
    ]
    for (const [re, reason] of PANEL_JS_CHECKS) {
      assert.equal(re.test(panelJs), false, `panel/app.js violated gate: ${reason}`)
    }

    // panel/index.html checks
    assert.equal(/preload\.js/i.test(panelHtml), false, 'panel/index.html must not reference preload.js')
    assert.equal(/\btype\s*=\s*["']?module\b/i.test(panelHtml), false, 'panel/index.html must not use type=module')
    assert.equal(/https?:\/\//i.test(panelHtml), false, 'panel/index.html must not load external HTTP(S) resources')
    assert.equal(/[▶▾▸■]/.test(panelHtml), false, 'panel/index.html must not contain forbidden glyphs')

    // panel/app.css checks: 6 required --orca-* vars, zero CDN, zero hardcoded light/dark background hex
    for (const cssVar of [
      '--orca-background',
      '--orca-foreground',
      '--orca-card',
      '--orca-border',
      '--orca-primary',
      '--orca-destructive',
    ]) {
      assert.ok(panelCss.includes(cssVar), `panel/app.css must consume Orca host CSS variable ${cssVar}`)
    }
    assert.equal(/@import\s+url\s*\(\s*["']?https?:\/\//i.test(panelCss), false, 'panel/app.css forbids CDN @import')
    assert.equal(/url\s*\(\s*["']?https?:\/\//i.test(panelCss), false, 'panel/app.css forbids external url()')
    assert.equal(
      /(?:background|background-color)\s*:\s*#(?:fff|ffffff|000|000000|0d1117|161b22|f6f8fa|151517|1c1e24)\b/i.test(panelCss),
      false,
      'panel/app.css forbids hardcoded light/dark background hex colors',
    )
    assert.equal(/[▶▾▸■]/.test(panelCss), false, 'panel/app.css must not contain forbidden glyphs')
  })
})

describe('Release Audit: bundle sizes, file count, skills tree & 7 built-in personas gate', () => {
  test('all built artifacts, skills trees, skills-packs, 7 personas, and package totals sit strictly within v1.1.0 hard limits', async () => {
    const ARTIFACT_LIMITS: Record<string, number> = {
      'bundle/core.mjs': 3_670_016, // 3.5 MiB
      'bundle/mcp-server.mjs': 358_400, // 350 KiB
      'panel/app.js': 786_432, // 768 KiB
      'panel/app.css': 122_880, // 120 KiB
      'panel/index.html': 6_144, // 6 KiB
    }
    for (const [rel, maxBytes] of Object.entries(ARTIFACT_LIMITS)) {
      const st = await fs.lstat(path.join(PLUGIN_ROOT, rel))
      assert.equal(st.isSymbolicLink(), false, `${rel} must not be a symlink`)
      assert.equal(st.isFile(), true, `${rel} must be a regular file`)
      assert.ok(st.size > 0 && st.size <= maxBytes, `${rel} size ${st.size} B exceeds limit ${maxBytes} B`)
    }

    // skills/ + skills-zh/ regular-file count <= 200 and bytes <= 2 MiB, zero symlinks
    let skillFiles = 0
    let skillBytes = 0
    const walkRegularOnly = async (dir: string, relBase: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const abs = path.join(dir, entry.name)
        const rel = `${relBase}/${entry.name}`
        const st = await fs.lstat(abs)
        assert.equal(st.isSymbolicLink(), false, `symlink forbidden in skills tree: ${rel}`)
        if (st.isDirectory()) {
          await walkRegularOnly(abs, rel)
        } else if (st.isFile()) {
          skillFiles += 1
          skillBytes += st.size
        }
      }
    }
    await walkRegularOnly(path.join(PLUGIN_ROOT, 'skills'), 'skills')
    await walkRegularOnly(path.join(PLUGIN_ROOT, 'skills-zh'), 'skills-zh')
    assert.ok(skillFiles <= 200, `skills/ + skills-zh/ file count ${skillFiles} exceeds 200`)
    assert.ok(skillBytes <= 2_097_152, `skills/ + skills-zh/ bytes ${skillBytes} exceeds 2 MiB`)

    // skills-packs/ optional pack sub-gate: <= 32 regular files, <= 512 KiB, zero symlinks
    let packFiles = 0
    let packBytes = 0
    const walkPackRegularOnly = async (dir: string, relBase: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const abs = path.join(dir, entry.name)
        const rel = `${relBase}/${entry.name}`
        const st = await fs.lstat(abs)
        assert.equal(st.isSymbolicLink(), false, `symlink forbidden in skills-packs tree: ${rel}`)
        if (st.isDirectory()) {
          await walkPackRegularOnly(abs, rel)
        } else if (st.isFile()) {
          packFiles += 1
          packBytes += st.size
        }
      }
    }
    await walkPackRegularOnly(path.join(PLUGIN_ROOT, 'skills-packs'), 'skills-packs')
    assert.ok(packFiles > 0 && packFiles <= 32, `skills-packs/ file count ${packFiles} must be in 1..32`)
    assert.ok(packBytes > 0 && packBytes <= 524_288, `skills-packs/ bytes ${packBytes} exceeds 512 KiB`)

    // 7 built-in fallback Role Personas exist and fit <= 3,072 B each
    const expectedPersonas = [
      'architect.md',
      'debugger.md',
      'implementer.md',
      'researcher.md',
      'reviewer.md',
      'tester.md',
      'writer.md',
    ]
    const personasDir = path.join(PLUGIN_ROOT, 'prompts', 'default')
    const actualPersonas = (await fs.readdir(personasDir)).filter((n) => n.endsWith('.md')).sort()
    assert.deepEqual(actualPersonas, expectedPersonas)
    for (const file of expectedPersonas) {
      const st = await fs.stat(path.join(personasDir, file))
      assert.ok(st.size > 0 && st.size <= 3_072, `persona ${file} size ${st.size} B exceeds 3,072 B budget`)
    }

    // Total inspectable files & bytes in plugins/flowdeck (excluding .orca & node_modules)
    let totalFiles = 0
    let totalBytes = 0
    const walkPlugin = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.name === '.orca' || entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        const abs = path.join(dir, entry.name)
        const st = await fs.lstat(abs)
        if (st.isDirectory()) {
          await walkPlugin(abs)
        } else if (st.isFile()) {
          totalFiles += 1
          totalBytes += st.size
        }
      }
    }
    await walkPlugin(PLUGIN_ROOT)
    assert.ok(totalFiles <= 320, `plugins/flowdeck file count ${totalFiles} exceeds 320`)
    assert.ok(totalBytes <= 8_388_608, `plugins/flowdeck total bytes ${totalBytes} exceeds 8 MiB`)
  })
})
