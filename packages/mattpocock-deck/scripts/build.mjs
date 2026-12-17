// Builds the committed artifacts under plugins/mattpocock-deck/ from this workspace's sources.
// Unified entry (spec §2.4): node packages/mattpocock-deck/scripts/build.mjs [--target core,mcp[,panel]] [--all] [--metafile-dir <dir>]
//
//   core   -> plugins/mattpocock-deck/bundle/core.mjs      (src/engine/index.ts; loaded in-process by the worker)
//   mcp    -> plugins/mattpocock-deck/bundle/mcp-server.mjs (src/mcp/server.ts; thin stdio proxy, minified)
//   panel  -> plugins/mattpocock-deck/panel/*              (scripts/build-panel.mjs; single-file React panel)
//
// Every target ends in the same gates: node --check, the forbidden-literal gate (scripts/lib/gates.mjs),
// target-specific structural assertions and a size budget (spec §2.5). The core and MCP bundles also
// assert their entry exports from the esbuild metafile (CORE_EXPORTS / MCP_SERVER_EXPORTS below).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import * as esbuild from 'esbuild';

import { tsExtensionResolverPlugin } from './lib/web-bundle.mts';
import {
  FORBIDDEN_LITERALS,
  PANEL_FORBIDDEN_LITERALS,
  assertNoForbiddenLiterals,
  formatLiteralCounts,
} from './lib/gates.mjs';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(WORKSPACE_ROOT, '..', '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'mattpocock-deck');
const BUNDLE_DIR = path.join(PLUGIN_ROOT, 'bundle');
const PANEL_DIR = path.join(PLUGIN_ROOT, 'panel');

// Budgets (spec §2.5). Sizes are compared against the budget itself (>= fails).
const MAX_CORE_BYTES = 3.5 * 1024 * 1024; // 3,670,016 B
const MAX_MCP_SERVER_BYTES = 350 * 1024; // 358,400 B
const DEFAULT_TARGETS = ['core', 'mcp'];
const KNOWN_TARGETS = ['core', 'mcp', 'panel'];

// The literal gate (7 forbidden literals + "/assets/chunks/") over panel/app.js.
const PANEL_LITERAL_GATE = true;

// The 10 deck tools whose plain JSON definitions replace the tool modules in the thin MCP bundle
// (the list the plugin contract documents); the 3 deck_status_* tools and suggest_next_steps
// are defined inline in src/mcp/server.ts.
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
];

// Entry exports that must survive bundling, checked against the esbuild metafile right after each
// build. core.mjs is imported dynamically by plugins/mattpocock-deck/src/core-facade.ts
// (loadDeckCoreModule → isDeckCoreModule), which reads WEB_ROUTES and every name in its MODULE_EXPORTS
// tuple (createDeckCoreRuntime, apiOk, apiErr, isApiErrorCode, isWriteDeckTool); createWorkerSessionId is
// the one other export of the engine entry (src/engine/index.ts). An empty or truncated core.mjs passes
// node --check, the shape and literal gates and the size budget, so without this gate the loss only
// shows at plugin activation ("bundle/core.mjs does not export the deck core API").
const CORE_EXPORTS = [
  'WEB_ROUTES',
  'apiErr',
  'apiOk',
  'isApiErrorCode',
  'isWriteDeckTool',
  'createDeckCoreRuntime',
  'createWorkerSessionId',
  'pickMostUrgentTicket',
  'ticketKeyFromWorktreeName',
];

// The manifest starts the proxy as `node -e "...await m.runThinMcpCli([...])"`, so these entry exports
// have to survive bundling and minification.
const MCP_SERVER_EXPORTS = ['runThinMcpCli', 'createThinMcpServer'];

const ESM_BANNER = [
  "import { createRequire as __mpdCreateRequire } from 'node:module';",
  'const require = __mpdCreateRequire(import.meta.url);',
].join('\n');

function rel(absPath) {
  return path.relative(REPO_ROOT, absPath);
}

// scripts/gen-config.mjs (cwd = workspace) produces the gitignored sources the bundles import:
// time-config values, prompt/locale data and the markdown format table (paths in its OUTPUTS table).
function runGenerators() {
  const result = spawnSync(process.execPath, ['scripts/gen-config.mjs'], { cwd: WORKSPACE_ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`gen-config failed (exit ${result.status})`);
}

// The thin MCP bundle must not pull the tool modules in (they need the whole host); a child process
// imports each tool module with the ts-hook and prints its `definition`, which is then compiled as a
// plain constant in place of the module.
function createThinMcpToolDefPlugin() {
  const targetPaths = THIN_MCP_DECK_TOOL_FILES.map((name) => path.join(WORKSPACE_ROOT, 'src', 'engine', 'deck', 'tools', `${name}.ts`));
  const script = `
    const files = JSON.parse(process.argv[1]);
    const out = {};
    for (const f of files) {
      const mod = await import(f.url);
      out[f.abs] = mod.definition;
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const payload = JSON.stringify(targetPaths.map((abs) => ({ abs, url: pathToFileURL(abs).href })));
  const raw = execFileSync(
    process.execPath,
    ['--import', pathToFileURL(path.join(WORKSPACE_ROOT, 'scripts', 'ts-hook.mts')).href, '--input-type=module', '-e', script, payload],
    { cwd: WORKSPACE_ROOT, encoding: 'utf8' },
  );
  const definitions = JSON.parse(raw);
  const contentsByPath = new Map();
  for (const [abs, definition] of Object.entries(definitions)) {
    contentsByPath.set(path.resolve(abs), `export const definition = ${JSON.stringify(definition)};\n`);
  }
  if (contentsByPath.size !== targetPaths.length) {
    throw new Error(`thin MCP: expected ${targetPaths.length} tool definitions, got ${contentsByPath.size}`);
  }
  return {
    name: 'thin-mcp-tool-definitions',
    setup(build) {
      build.onLoad({ filter: /[/\\]src[/\\]engine[/\\]deck[/\\]tools[/\\].*\.ts$/ }, (args) => {
        const contents = contentsByPath.get(path.resolve(args.path));
        return contents === undefined ? null : { contents, loader: 'js' };
      });
    },
  };
}

function nodeCheck(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${rel(file)} failed node --check: ${String(result.stderr).trim()}`);
}

// Reads the entry exports esbuild recorded for `outfile` and fails naming every required name that is
// missing (all of them, so an empty bundle reads as such instead of as one lost export).
function assertEntryExports(metafile, outfile, required) {
  const exported = metafile.outputs[rel(outfile)]?.exports ?? [];
  const missing = required.filter((name) => !exported.includes(name));
  if (missing.length > 0) throw new Error(`${path.basename(outfile)} does not export ${missing.join(', ')}`);
}

function writeMetafile(metafileDir, target, metafile) {
  if (!metafileDir) return;
  mkdirSync(metafileDir, { recursive: true });
  const file = path.join(metafileDir, `${target}.metafile.json`);
  writeFileSync(file, JSON.stringify(metafile, null, 2));
  console.log(`[build] metafile written: ${rel(file)}`);
}

function assertCoreShape(code) {
  const forbidden = [
    [/\bstartSidecarDaemon\b|\bresolveSidecarPluginRoot\b/, 'imports the sidecar daemon entry'],
    [/(?:from|import|require)\(?\s*["']sidecar_sdk["']/, 'has a runtime sidecar_sdk reference'],
    [/\bsidecar_sdk\b/, 'mentions sidecar_sdk'],
    [/process\.(?:once|on)\(\s*["']SIG(?:INT|TERM|HUP|USR[12])["']/, 'registers a process signal handler'],
    [/@modelcontextprotocol\/ext-apps/, 'pulls in @modelcontextprotocol/ext-apps'],
  ];
  for (const [pattern, problem] of forbidden) {
    if (pattern.test(code)) throw new Error(`core.mjs ${problem}`);
  }
}

async function buildCore(metafileDir) {
  const outfile = path.join(BUNDLE_DIR, 'core.mjs');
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
  });
  writeMetafile(metafileDir, 'core', result.metafile);
  assertEntryExports(result.metafile, outfile, CORE_EXPORTS);

  const code = result.outputFiles[0].text;
  const bytes = Buffer.byteLength(code, 'utf8');
  assertCoreShape(code);
  const literalCounts = assertNoForbiddenLiterals(code, 'core.mjs');
  if (bytes >= MAX_CORE_BYTES) throw new Error(`core.mjs is ${bytes} B, over the 3.5 MiB budget (3,670,016 B)`);
  writeFileSync(outfile, code);
  nodeCheck(outfile);
  console.log(`[build] ${rel(outfile)} (${bytes} B, ${(bytes / 1024 / 1024).toFixed(2)} MiB, limit 3.5 MiB)`);
  console.log(`[build] core.mjs forbidden literals: ${formatLiteralCounts('core.mjs', literalCounts)}`);
}

async function buildMcpServer(metafileDir) {
  const outfile = path.join(BUNDLE_DIR, 'mcp-server.mjs');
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
  });
  writeMetafile(metafileDir, 'mcp', result.metafile);
  assertEntryExports(result.metafile, outfile, MCP_SERVER_EXPORTS);

  const code = result.outputFiles[0].text;
  const bytes = Buffer.byteLength(code, 'utf8');
  const literalCounts = assertNoForbiddenLiterals(code, 'mcp-server.mjs');
  if (bytes >= MAX_MCP_SERVER_BYTES) throw new Error(`mcp-server.mjs is ${bytes} B, over the 350 KiB budget (358,400 B)`);
  writeFileSync(outfile, code);
  nodeCheck(outfile);
  console.log(`[build] ${rel(outfile)} (${bytes} B, ${(bytes / 1024).toFixed(1)} KiB, limit 350 KiB)`);
  console.log(`[build] mcp-server.mjs forbidden literals: ${formatLiteralCounts('mcp-server.mjs', literalCounts)}`);
}

async function buildPanel() {
  let panel;
  try {
    panel = await import('./build-panel.mjs');
  } catch (err) {
    throw new Error(`panel target requested but ./build-panel.mjs could not be loaded: ${err.message}`);
  }
  const build = panel.buildPanel ?? panel.default;
  if (typeof build !== 'function') throw new Error('./build-panel.mjs exports neither buildPanel nor a default function');
  await build();
  if (PANEL_LITERAL_GATE) {
    const appJs = readFileSync(path.join(PANEL_DIR, 'app.js'), 'utf8');
    const counts = assertNoForbiddenLiterals(appJs, 'panel/app.js', [...FORBIDDEN_LITERALS, ...PANEL_FORBIDDEN_LITERALS]);
    console.log(`[build] panel/app.js forbidden literals: ${formatLiteralCounts('panel/app.js', counts)}`);
  }
}

function parseTargets(values) {
  if (values.all) return ['core', 'mcp', 'panel'];
  if (values.target === undefined || String(values.target).trim() === '') return DEFAULT_TARGETS;
  const targets = String(values.target).split(',').map((item) => item.trim()).filter(Boolean);
  const unknown = targets.filter((target) => !KNOWN_TARGETS.includes(target));
  if (unknown.length > 0 || targets.length === 0) {
    throw new Error(`unknown --target value(s): ${unknown.join(', ') || '(empty)'}; expected ${KNOWN_TARGETS.join('|')}`);
  }
  return targets;
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: 'string' }, all: { type: 'boolean' }, 'metafile-dir': { type: 'string' } } });
  const targets = parseTargets(values);
  const metafileDir = values['metafile-dir'] ? path.resolve(String(values['metafile-dir'])) : null;
  mkdirSync(BUNDLE_DIR, { recursive: true });
  runGenerators();
  for (const target of targets) {
    if (target === 'core') await buildCore(metafileDir);
    else if (target === 'mcp') await buildMcpServer(metafileDir);
    else await buildPanel();
  }
}

try {
  await main();
} catch (err) {
  console.error(`[build] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
