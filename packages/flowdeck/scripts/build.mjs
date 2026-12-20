#!/usr/bin/env node
// Unified single-chain esbuild entry for Orca FlowDeck v1.0 (spec §1.3):
//   node packages/flowdeck/scripts/build.mjs [--target core,mcp[,panel]] [--all] [--metafile-dir <dir>]
//
//   core  -> plugins/flowdeck/bundle/core.mjs        (<= 3.5 MiB)
//   mcp   -> plugins/flowdeck/bundle/mcp-server.mjs  (<= 350 KiB)
//   panel -> plugins/flowdeck/panel/*                (app.js <= 768 KiB, app.css <= 120 KiB, index.html <= 6 KiB)
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import * as esbuild from 'esbuild'

import { tsExtensionResolverPlugin } from './lib/web-bundle.mts'
import {
  FORBIDDEN_LITERALS,
  PANEL_FORBIDDEN_LITERALS,
  assertNoForbiddenLiterals,
  formatLiteralCounts,
} from './lib/gates.mjs'

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '..', '..')
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'flowdeck')
const BUNDLE_DIR = path.join(PLUGIN_ROOT, 'bundle')
const PANEL_DIR = path.join(PLUGIN_ROOT, 'panel')

// Budgets (flowdeck-v1.0.md §1.3)
export const MAX_CORE_BYTES = 3.5 * 1024 * 1024 // 3,670,016 B
export const MAX_MCP_SERVER_BYTES = 350 * 1024 // 358,400 B
const DEFAULT_TARGETS = ['core', 'mcp']
const KNOWN_TARGETS = ['core', 'mcp', 'panel']

const THIN_MCP_DECK_TOOL_FILES = [
  'context',
  'issue-get',
  'map-snapshot',
  'issue-list',
  'issue-create',
  'map-plan-create',
  'map-link',
  'issue-patch',
  'issue-report',
  'work-route',
]

export const CORE_EXPORTS = [
  'WEB_ROUTES',
  'IPC_FLOWDECK_CORE_TOOLS',
  'IPC_FLOWDECK_ROUTING_TOOL',
  'IPC_FLOWDECK_TOOLS',
  'apiErr',
  'apiOk',
  'isApiErrorCode',
  'isWriteDeckTool',
  'isWriteFlowDeckTool',
  'normalizeFlowDeckToolName',
  'toEngineDeckToolName',
  'createDeckCoreRuntime',
  'createWorkerSessionId',
  'pickMostUrgentTicket',
  'ticketKeyFromWorktreeName',
]

export const MCP_SERVER_EXPORTS = ['runThinMcpCli', 'createThinMcpServer']

const ESM_BANNER = [
  "import { createRequire as __fdCreateRequire } from 'node:module';",
  'const require = __fdCreateRequire(import.meta.url);',
].join('\n')

function rel(absPath) {
  return path.relative(REPO_ROOT, absPath)
}

function runGenerators() {
  const result = spawnSync(process.execPath, ['scripts/gen-config.mjs'], { cwd: WORKSPACE_ROOT, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`gen-config failed (exit ${result.status})`)
}

function createThinMcpToolDefPlugin() {
  const targetPaths = THIN_MCP_DECK_TOOL_FILES.map((name) => path.join(WORKSPACE_ROOT, 'src', 'engine', 'deck', 'tools', `${name}.ts`))
  const script = `
    const files = JSON.parse(process.argv[1]);
    const out = {};
    for (const f of files) {
      const mod = await import(f.url);
      out[f.abs] = mod.definition;
    }
    process.stdout.write(JSON.stringify(out));
  `
  const payload = JSON.stringify(targetPaths.map((abs) => ({ abs, url: pathToFileURL(abs).href })))
  const raw = execFileSync(
    process.execPath,
    ['--import', pathToFileURL(path.join(WORKSPACE_ROOT, 'scripts', 'ts-hook.mts')).href, '--input-type=module', '-e', script, payload],
    { cwd: WORKSPACE_ROOT, encoding: 'utf8' },
  )
  const definitions = JSON.parse(raw)
  const contentsByPath = new Map()
  for (const [abs, definition] of Object.entries(definitions)) {
    contentsByPath.set(path.resolve(abs), `export const definition = ${JSON.stringify(definition)};\n`)
  }
  if (contentsByPath.size !== targetPaths.length) {
    throw new Error(`thin MCP: expected ${targetPaths.length} tool definitions, got ${contentsByPath.size}`)
  }
  return {
    name: 'thin-mcp-tool-definitions',
    setup(build) {
      build.onLoad({ filter: /[/\\]src[/\\]engine[/\\]deck[/\\]tools[/\\].*\.ts$/ }, (args) => {
        const contents = contentsByPath.get(path.resolve(args.path))
        return contents === undefined ? null : { contents, loader: 'js' }
      })
    },
  }
}

function nodeCheck(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${rel(file)} failed node --check: ${String(result.stderr).trim()}`)
}

function assertEntryExports(metafile, outfile, required) {
  const exported = metafile.outputs[rel(outfile)]?.exports ?? []
  const missing = required.filter((name) => !exported.includes(name))
  if (missing.length > 0) throw new Error(`${path.basename(outfile)} does not export ${missing.join(', ')}`)
}

function writeMetafile(metafileDir, target, metafile) {
  if (!metafileDir) return
  mkdirSync(metafileDir, { recursive: true })
  const file = path.join(metafileDir, `${target}.metafile.json`)
  writeFileSync(file, JSON.stringify(metafile, null, 2))
  console.log(`[build] metafile written: ${rel(file)}`)
}

export function assertCoreShape(code) {
  const forbidden = [
    [/\bstartSidecarDaemon\b|\bresolveSidecarPluginRoot\b/, 'imports the sidecar daemon entry'],
    [/(?:from|import|require)\(?\s*["']sidecar_sdk["']/, 'has a runtime sidecar_sdk reference'],
    [/\bsidecar_sdk\b/, 'mentions sidecar_sdk'],
    [/process\.(?:once|on)\(\s*["']SIG(?:INT|TERM|HUP|USR[12])["']/, 'registers a process signal handler'],
    [/@modelcontextprotocol\/ext-apps/, 'pulls in @modelcontextprotocol/ext-apps'],
  ]
  for (const [pattern, problem] of forbidden) {
    if (pattern.test(code)) throw new Error(`core.mjs ${problem}`)
  }
}

async function buildCore(metafileDir) {
  const outfile = path.join(BUNDLE_DIR, 'core.mjs')
  const result = await esbuild.build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [path.join(WORKSPACE_ROOT, 'src', 'engine', 'index.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    minify: false,
    sourcemap: false,
    metafile: true,
    external: ['node:*', 'electron'],
    plugins: [tsExtensionResolverPlugin],
    banner: { js: ESM_BANNER },
  })
  writeMetafile(metafileDir, 'core', result.metafile)
  assertEntryExports(result.metafile, outfile, CORE_EXPORTS)

  const code = result.outputFiles[0].text
  const bytes = Buffer.byteLength(code, 'utf8')
  assertCoreShape(code)
  const literalCounts = assertNoForbiddenLiterals(code, 'core.mjs')
  if (bytes > MAX_CORE_BYTES) throw new Error(`core.mjs is ${bytes} B, over the 3.5 MiB budget (${MAX_CORE_BYTES} B)`)
  writeFileSync(outfile, code)
  nodeCheck(outfile)
  console.log(`[build] ${rel(outfile)} (${bytes} B, ${(bytes / 1024 / 1024).toFixed(2)} MiB, limit 3.5 MiB)`)
  console.log(`[build] core.mjs forbidden literals: ${formatLiteralCounts('core.mjs', literalCounts)}`)
}

async function buildMcpServer(metafileDir) {
  const outfile = path.join(BUNDLE_DIR, 'mcp-server.mjs')
  const result = await esbuild.build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [path.join(WORKSPACE_ROOT, 'src', 'mcp', 'server.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    minify: true,
    sourcemap: false,
    metafile: true,
    external: ['node:*'],
    plugins: [tsExtensionResolverPlugin, createThinMcpToolDefPlugin()],
    banner: { js: ESM_BANNER },
  })
  writeMetafile(metafileDir, 'mcp', result.metafile)
  assertEntryExports(result.metafile, outfile, MCP_SERVER_EXPORTS)

  const code = result.outputFiles[0].text
  const bytes = Buffer.byteLength(code, 'utf8')
  const literalCounts = assertNoForbiddenLiterals(code, 'mcp-server.mjs')
  if (bytes > MAX_MCP_SERVER_BYTES) throw new Error(`mcp-server.mjs is ${bytes} B, over the 350 KiB budget (${MAX_MCP_SERVER_BYTES} B)`)
  writeFileSync(outfile, code)
  nodeCheck(outfile)
  console.log(`[build] ${rel(outfile)} (${bytes} B, ${(bytes / 1024).toFixed(1)} KiB, limit 350 KiB)`)
  console.log(`[build] mcp-server.mjs forbidden literals: ${formatLiteralCounts('mcp-server.mjs', literalCounts)}`)
}

async function buildPanel() {
  const panel = await import('./build-panel.mjs')
  const build = panel.buildPanel ?? panel.default
  if (typeof build !== 'function') throw new Error('./build-panel.mjs exports neither buildPanel nor a default function')
  await build()
  const appJs = readFileSync(path.join(PANEL_DIR, 'app.js'), 'utf8')
  const counts = assertNoForbiddenLiterals(appJs, 'panel/app.js', [...FORBIDDEN_LITERALS, ...PANEL_FORBIDDEN_LITERALS])
  console.log(`[build] panel/app.js forbidden literals: ${formatLiteralCounts('panel/app.js', counts)}`)
}

function parseTargets(values) {
  if (values.all) return ['core', 'mcp', 'panel']
  if (values.target === undefined || String(values.target).trim() === '') return DEFAULT_TARGETS
  const targets = String(values.target).split(',').map((item) => item.trim()).filter(Boolean)
  const unknown = targets.filter((target) => !KNOWN_TARGETS.includes(target))
  if (unknown.length > 0 || targets.length === 0) {
    throw new Error(`unknown --target value(s): ${unknown.join(', ') || '(empty)'}; expected ${KNOWN_TARGETS.join('|')}`)
  }
  return targets
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: 'string' }, all: { type: 'boolean' }, 'metafile-dir': { type: 'string' } } })
  const targets = parseTargets(values)
  const metafileDir = values['metafile-dir'] ? path.resolve(String(values['metafile-dir'])) : null
  mkdirSync(BUNDLE_DIR, { recursive: true })
  runGenerators()
  for (const target of targets) {
    if (target === 'core') await buildCore(metafileDir)
    else if (target === 'mcp') await buildMcpServer(metafileDir)
    else await buildPanel()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await main()
  } catch (err) {
    console.error(`[build] FAILED: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
