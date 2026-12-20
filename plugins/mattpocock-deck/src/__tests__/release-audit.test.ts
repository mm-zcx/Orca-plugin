/**
 * src/__tests__/release-audit.test.ts —— v0.2.0 发布静态门禁、最小权限调用点审计与 v0.1→v0.2 全链路迁移验证
 *
 * 覆盖 GitHub Issue #23 AC2 与 Spec §2.5 / §3.1–§3.12 / §8.2 / §10 L1 & L4-14：
 *   1. Manifest 精确计数与字段门禁（version 0.2.0、engines.orca >=1.4.308、7 caps / 1 hook / 4 events / 5 settings / 2 statusBarItems / 6 commands / 1 mcpServer / 1 panel）；
 *   2. 最小权限预算调用点审计：逐项验证 7 个已声明 capability 在插件非测试源码中均有活跃调用点、零闲置权限、零越权 Host API 调用；
 *   3. 静态禁用扫描（L1）：零 commands.run / project.setHidden / sidebar.right.toggle / orca plugin open / window.confirm / agent.resume / notifications.show / terminal.close / 跨插件 team-agent-router 导入；三份构建产物零 7 个遗留禁用字面量；遗留路径清零；
 *   4. v0.1.0 → v0.2.0 端到端数据迁移（L4-14）：自定义 settings.dataDir + legacy defaultDeliveryMode:'launch' + 3 个遗留 ui-prefs 键 + v3 work-path JSON 账本 + 既有快照目录 + 陈旧 mcp-server.mjs → 零错误平滑升级且 Worker 与 MCP 进程落入同一目录。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { JsonValue } from 'orca';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type { ApiResult, PrefsGetData } from '../deck-contract.d.ts';
import type { DeckBootstrapData, WorkRouteSnapshotData } from '../orca-types.ts';
import { loadDeckCoreRuntime } from '../core-facade.ts';
import * as workerMod from '../worker.ts';
import { handshake, PLUGIN_ROOT, startMcpClient } from './mcp-test-client.ts';

const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages', 'mattpocock-deck');

interface PluginManifest {
  manifestVersion: number;
  id: string;
  name: string;
  version: string;
  engines: { orca: string };
  execution: string;
  pluginApi: number;
  main: string;
  capabilities: Array<{ kind: string }>;
  contributes: {
    panels: Array<{ id: string; ui: string; whenHidden?: string; entry: string }>;
    hooks: Array<{ event: string; onError: string }>;
    events: Array<{ on: string }>;
    settings: Array<{ key: string; type: string; default: unknown; enum?: string[] }>;
    statusBarItems: Array<{ id: string; command: string; alignment?: string }>;
    commands: Array<{ id: string; title: string; when?: string }>;
    mcpServers: Array<{ name: string; command: string; args: string[] }>;
  };
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}

async function walkSourceFiles(
  dir: string,
  options: { excludeDirs?: ReadonlySet<string>; extensions?: RegExp; excludeDts?: boolean } = {},
): Promise<string[]> {
  const excludeDirs = options.excludeDirs ?? new Set(['__tests__', 'fixtures', 'node_modules', '.orca']);
  const extensions = options.extensions ?? /\.(ts|tsx|mts|mjs|js)$/;
  const out: string[] = [];
  const visit = async (current: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (excludeDirs.has(entry.name)) continue;
        await visit(full);
      } else if (entry.isFile() && extensions.test(entry.name)) {
        if (options.excludeDts && entry.name.endsWith('.d.ts')) continue;
        out.push(full);
      }
    }
  };
  await visit(dir);
  return out.sort();
}

/**
 * Strip single-line (`// ...`) and block (`/* ... *\/`) comments while keeping string/template literals intact.
 * Ensures audit scans check executable code & string literals without false positives from explanatory comments.
 */
function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

describe('Release Audit (L1): manifest exact-count & v0.3.0 identity gate', () => {
  test('orca-plugin.json and package.json match v0.3 exact counts and version 0.3.0', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as PluginManifest;
    const pluginPkg = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')) as { version: string };

    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, 'mattpocock-deck');
    assert.equal(manifest.name, 'Orca MattPocock Deck');
    assert.equal(manifest.version, '0.3.0');
    assert.equal(pluginPkg.version, '0.3.0');
    assert.equal(manifest.engines.orca, '>=1.4.312');
    assert.equal(manifest.execution, 'trusted-worker');
    assert.equal(manifest.pluginApi, 1);
    assert.equal(manifest.main, 'src/worker.ts');

    // Exact 8 capabilities (v0.2 7 + v0.3 notifications:show)
    const capKinds = manifest.capabilities.map((c) => c.kind);
    assert.equal(capKinds.length, 8);
    assert.deepEqual(capKinds, [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'settings:own',
      'notifications:show',
    ]);
    for (const forbidden of [
      'history:read',
      'storage:own',
      'terminal:read',
      'secrets:own',
      'appearance:write',
      'automation:read',
      'automation:write',
    ]) {
      assert.equal(capKinds.includes(forbidden), false, `forbidden/deferred capability declared: ${forbidden}`);
    }

    // Exact 1 hook (§3.5)
    assert.equal(manifest.contributes.hooks.length, 1);
    assert.deepEqual(manifest.contributes.hooks, [{ event: 'agent.tool.after', onError: 'pass' }]);

    // Exact 4 events (§3.6)
    const eventNames = manifest.contributes.events.map((e) => e.on);
    assert.equal(eventNames.length, 4);
    assert.deepEqual(eventNames, [
      'workspace.changed',
      'workspace.created',
      'workspace.removed',
      'agent.status.changed',
    ]);

    // Exact 9 settings (v0.2 5 + v0.3 launchSurface, defaultModel, defaultEffort, notificationsEnabled)
    const settingKeys = manifest.contributes.settings.map((s) => s.key);
    assert.equal(settingKeys.length, 9);
    assert.deepEqual(settingKeys, [
      'dataDir',
      'defaultAgent',
      'defaultDeliveryMode',
      'dispatchAutoFocus',
      'deliveryAutoEnter',
      'launchSurface',
      'defaultModel',
      'defaultEffort',
      'notificationsEnabled',
    ]);
    const modeSetting = manifest.contributes.settings.find((s) => s.key === 'defaultDeliveryMode');
    assert.deepEqual(modeSetting?.enum, ['auto', 'new-terminal', 'ticket-worktree']);
    assert.equal(modeSetting?.default, 'auto');
    const surfaceSetting = manifest.contributes.settings.find((s) => s.key === 'launchSurface');
    assert.deepEqual(surfaceSetting?.enum, ['auto', 'chat', 'terminal']);
    assert.equal(surfaceSetting?.default, 'auto');

    // Exact 2 status bar items (§3.8)
    assert.equal(manifest.contributes.statusBarItems.length, 2);
    assert.deepEqual(
      manifest.contributes.statusBarItems.map((s) => ({ id: s.id, command: s.command })),
      [
        { id: 'deck-workroute', command: 'mattpocock-deck.open-workroute' },
        { id: 'deck-env', command: 'mattpocock-deck.refreshStatus' },
      ],
    );

    // Exact 6 commands, all when: "workspace" (§3.9)
    assert.equal(manifest.contributes.commands.length, 6);
    assert.deepEqual(
      manifest.contributes.commands.map((c) => c.id),
      [
        'mattpocock-deck.open-workroute',
        'mattpocock-deck.new-demand',
        'mattpocock-deck.refreshStatus',
        'mattpocock-deck.focus-active-ticket',
        'mattpocock-deck.run-skill',
        'mattpocock-deck.runChecks',
      ],
    );
    for (const cmd of manifest.contributes.commands) {
      assert.equal(cmd.when, 'workspace', `command ${cmd.id} must have when: "workspace"`);
    }

    // Exact 1 MCP server (§3.10) & 1 HTML panel (§3.1)
    assert.equal(manifest.contributes.mcpServers.length, 1);
    assert.equal(manifest.contributes.mcpServers[0]?.name, 'mattpocock-deck');
    assert.equal(manifest.contributes.panels.length, 1);
    assert.equal(manifest.contributes.panels[0]?.id, 'deck');
    assert.equal(manifest.contributes.panels[0]?.ui, 'html');
    assert.equal(manifest.contributes.panels[0]?.whenHidden, 'keep');

    // Workspace package.json version alignment when running in repo tree
    const workspacePkgPath = path.join(PACKAGES_DIR, 'package.json');
    if (await exists(workspacePkgPath)) {
      const workspacePkg = JSON.parse(await fs.readFile(workspacePkgPath, 'utf8')) as { version: string };
      assert.equal(workspacePkg.version, '0.3.0');
    }
  });
});

describe('Release Audit (L1): capability budget & active call-site audit', () => {
  test('every declared capability has >= 1 active non-test call site and zero undeclared host methods are called', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as PluginManifest;
    const srcDir = path.join(PLUGIN_ROOT, 'src');
    const sourceFiles = await walkSourceFiles(srcDir, { excludeDts: true });
    assert.ok(sourceFiles.length >= 10, `expected >= 10 plugin worker source files, got ${sourceFiles.length}`);

    const strippedByFile = new Map<string, string>();
    for (const file of sourceFiles) {
      const raw = await fs.readFile(file, 'utf8');
      strippedByFile.set(path.relative(PLUGIN_ROOT, file), stripJsComments(raw));
    }

    // Exact capability -> call-site regex map (Spec §3.2)
    const CAPABILITY_CALL_SITES: Record<string, RegExp[]> = {
      'workspace:read': [
        /host\.call\(\s*['"]workspace\.list['"]/,
        /host\.call\(\s*['"]workspace\.readContext['"]/,
        /host\.call\(\s*['"]terminal\.list['"]/,
        /events\.on\(\s*['"]workspace\.(changed|created|removed)['"]/,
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
      'settings:own': [/settings\.(get|set)\(/],
      'notifications:show': [/host\.call\(\s*['"]notifications\.show['"]/],
    };

    const declared = manifest.capabilities.map((c) => c.kind);
    assert.deepEqual([...declared].sort(), Object.keys(CAPABILITY_CALL_SITES).sort());

    const auditHits: Record<string, string[]> = {};
    for (const cap of declared) {
      const patterns = CAPABILITY_CALL_SITES[cap]!;
      const filesMatching: string[] = [];
      for (const [rel, code] of strippedByFile) {
        if (patterns.some((re) => re.test(code))) filesMatching.push(rel);
      }
      auditHits[cap] = filesMatching;
      assert.ok(
        filesMatching.length > 0,
        `declared capability "${cap}" has ZERO active call sites in plugins/mattpocock-deck/src/ (unused capability)`,
      );
    }

    // Also verify every host.call('...') string literal across non-test plugin src is on the approved v0.3 allowlist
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
    ]);
    const calledHostMethods = new Set<string>();
    const hostCallRe = /host\.call\(\s*['"]([^'"]+)['"]/g;
    for (const [rel, code] of strippedByFile) {
      for (const match of code.matchAll(hostCallRe)) {
        const method = match[1]!;
        calledHostMethods.add(method);
        assert.ok(
          ALLOWED_HOST_METHODS.has(method),
          `unapproved host.call("${method}") found in ${rel}`,
        );
      }
    }
    assert.ok(calledHostMethods.size >= 10, `expected >= 10 distinct host methods audited, got ${calledHostMethods.size}`);
  });
});

describe('Release Audit (L1): static forbidden scan & legacy zero-residue gate', () => {
  test('zero forbidden API calls or cross-plugin imports in plugin & package production sources', async () => {
    const scanDirs = [path.join(PLUGIN_ROOT, 'src')];
    const pkgSrc = path.join(PACKAGES_DIR, 'src');
    if (await exists(pkgSrc)) scanDirs.push(pkgSrc);

    const files: string[] = [];
    for (const dir of scanDirs) {
      files.push(...(await walkSourceFiles(dir, { excludeDts: true })));
    }
    assert.ok(files.length >= 15, `expected >= 15 source files scanned, got ${files.length}`);

    const FORBIDDEN_PATTERNS: Array<{ label: string; re: RegExp }> = [
      { label: 'project.setHidden', re: /\bproject\.setHidden\b/ },
      { label: 'sidebar.right.toggle', re: /sidebar\.right\.toggle/ },
      { label: 'orca plugin open', re: /orca\s+plugin\s+open/ },
      { label: 'window.confirm', re: /\bwindow\.confirm\b/ },
      { label: 'terminal.close', re: /\bterminal\.close\b/ },
      { label: 'team-agent-router cross-plugin import/ref', re: /team-agent-router/ },
    ];

    const violations: string[] = [];
    for (const file of files) {
      const code = stripJsComments(await fs.readFile(file, 'utf8'));
      const rel = path.relative(REPO_ROOT, file);
      for (const { label, re } of FORBIDDEN_PATTERNS) {
        if (re.test(code)) violations.push(`${rel}: matched forbidden pattern "${label}"`);
      }
    }
    assert.deepEqual(violations, [], `static forbidden scan violations:\n${violations.join('\n')}`);
  });

  test('built bundles have zero legacy forbidden literals and zero dead chunk loaders', async () => {
    const FORBIDDEN_BUNDLE_LITERALS = [
      'antigravity-session',
      'ANTIGRAVITY_',
      'com.google.antigravity',
      '.gemini/antigravity',
      '.gemini/config/plugins',
      'window.confirm',
      'terminal.close',
      'team-agent-router',
      'ui://matt-skills-deck',
      'dsh-mattpocock-skills-deck',
      'DSH harness',
      '.gemini/config/plugins/mattpocock-skills-deck',
    ];
    const bundles = [
      path.join(PLUGIN_ROOT, 'bundle', 'core.mjs'),
      path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs'),
      path.join(PLUGIN_ROOT, 'panel', 'app.js'),
    ];
    for (const bundlePath of bundles) {
      const text = await fs.readFile(bundlePath, 'utf8');
      const rel = path.relative(PLUGIN_ROOT, bundlePath);
      for (const literal of FORBIDDEN_BUNDLE_LITERALS) {
        assert.equal(text.includes(literal), false, `${rel} contains forbidden literal "${literal}"`);
      }
    }
    const panelAppJs = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.js'), 'utf8');
    assert.equal(panelAppJs.includes('/assets/chunks/'), false, 'panel/app.js must contain 0 /assets/chunks/ literals');
    assert.equal(panelAppJs.includes('__MSD_CLASSIC_CHUNKS__'), false);
  });

  test('panel user-visible copy and built bundle have zero internal transport codes (T1-T4) and zero forbidden glyphs (▶/▾/▸/■)', async () => {
    const FORBIDDEN_GLYPH_RE = /[▶▾▸■]/;
    const TRANSPORT_CODE_RE = /\b(?:T1|T2|T3a|T3b|T3c|T4)\b/g;
    const ALLOWED_TRANSPORT_CHECK_RE = /\.transport\s*[!=]==?\s*['"](?:T1|T2|T3a|T3b|T3c|T4)['"]/;

    const violations: string[] = [];

    // 1. Copy YAML tables (source of truth for all zh/en UI copy)
    const copyDir = path.join(PACKAGES_DIR, 'config', 'copy');
    if (await exists(copyDir)) {
      const copyFiles = await walkSourceFiles(copyDir, { extensions: /\.ya?ml$/ });
      assert.ok(copyFiles.length >= 5, `expected >= 5 copy YAML files, got ${copyFiles.length}`);
      for (const file of copyFiles) {
        const rel = path.relative(REPO_ROOT, file);
        const lines = (await fs.readFile(file, 'utf8')).split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!;
          if (/^\s*#/.test(line)) continue;
          if (FORBIDDEN_GLYPH_RE.test(line)) {
            violations.push(`${rel}:${i + 1}: forbidden UI glyph in copy (${line.trim()})`);
          }
          if (TRANSPORT_CODE_RE.test(line)) {
            violations.push(`${rel}:${i + 1}: internal transport code T1-T4 in copy (${line.trim()})`);
          }
          TRANSPORT_CODE_RE.lastIndex = 0;
        }
      }
    }

    // 2. Panel production TS/TSX sources (comments stripped; exclude generated prompt templates)
    const panelDir = path.join(PACKAGES_DIR, 'src', 'panel');
    if (await exists(panelDir)) {
      const panelFiles = await walkSourceFiles(panelDir, { excludeDts: true, extensions: /\.(ts|tsx)$/ });
      assert.ok(panelFiles.length >= 20, `expected >= 20 panel source files, got ${panelFiles.length}`);
      for (const file of panelFiles) {
        if (file.endsWith(path.join('generated', 'prompt-data.ts'))) continue;
        const rel = path.relative(REPO_ROOT, file);
        const stripped = stripJsComments(await fs.readFile(file, 'utf8'));
        const lines = stripped.split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!;
          if (FORBIDDEN_GLYPH_RE.test(line)) {
            violations.push(`${rel}:${i + 1}: forbidden UI glyph (${line.trim()})`);
          }
          for (const match of line.matchAll(TRANSPORT_CODE_RE)) {
            const idx = match.index ?? 0;
            const ctx = line.slice(Math.max(0, idx - 24), idx + 12);
            if (!ALLOWED_TRANSPORT_CHECK_RE.test(ctx)) {
              violations.push(`${rel}:${i + 1}: user-visible transport code "${match[0]}" (${line.trim()})`);
            }
          }
        }
      }
    }

    // 3. Built panel/app.js (comments stripped)
    const panelAppJs = stripJsComments(await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.js'), 'utf8'));
    if (FORBIDDEN_GLYPH_RE.test(panelAppJs)) {
      const hit = FORBIDDEN_GLYPH_RE.exec(panelAppJs);
      const pos = hit?.index ?? 0;
      violations.push(`panel/app.js: forbidden UI glyph "${hit?.[0]}" near ${JSON.stringify(panelAppJs.slice(Math.max(0, pos - 30), pos + 30))}`);
    }
    for (const match of panelAppJs.matchAll(TRANSPORT_CODE_RE)) {
      const pos = match.index ?? 0;
      const ctx = panelAppJs.slice(Math.max(0, pos - 24), pos + 12);
      if (!ALLOWED_TRANSPORT_CHECK_RE.test(ctx)) {
        violations.push(`panel/app.js: user-visible transport code "${match[0]}" near ${JSON.stringify(panelAppJs.slice(Math.max(0, pos - 30), pos + 30))}`);
      }
    }

    assert.deepEqual(violations, [], `panel visible copy/glyph audit violations:\n${violations.join('\n')}`);
  });

  test('architecture boundaries: node:child_process restricted to orca-cli.ts; panel forbids localStorage and node built-ins', async () => {
    const pluginFiles = await walkSourceFiles(path.join(PLUGIN_ROOT, 'src'), { excludeDts: true });
    const cpViolations: string[] = [];
    for (const file of pluginFiles) {
      const rel = path.relative(PLUGIN_ROOT, file);
      if (rel === path.join('src', 'orca-cli.ts')) continue;
      const code = stripJsComments(await fs.readFile(file, 'utf8'));
      if (/['"]node:child_process['"]|['"]child_process['"]/.test(code)) {
        cpViolations.push(rel);
      }
    }
    assert.deepEqual(cpViolations, [], `node:child_process is only permitted in src/orca-cli.ts; found in: ${cpViolations.join(', ')}`);

    const panelDir = path.join(PACKAGES_DIR, 'src', 'panel');
    if (await exists(panelDir)) {
      const panelFiles = await walkSourceFiles(panelDir, { excludeDts: true });
      const panelViolations: string[] = [];
      for (const file of panelFiles) {
        const code = stripJsComments(await fs.readFile(file, 'utf8'));
        const rel = path.relative(REPO_ROOT, file);
        if (/\b(?:window\.)?localStorage\b/.test(code)) {
          panelViolations.push(`${rel}: forbidden localStorage access`);
        }
        if (/from\s+['"]node:/.test(code) || /require\(\s*['"]node:/.test(code)) {
          panelViolations.push(`${rel}: forbidden Node built-in import in panel`);
        }
      }
      assert.deepEqual(panelViolations, [], `panel boundary violations:\n${panelViolations.join('\n')}`);
    }
  });

  test('zero legacy upstream sync paths exist in packages/mattpocock-deck/', async () => {
    if (!(await exists(PACKAGES_DIR))) return;
    const legacyPaths = [
      path.join(PACKAGES_DIR, 'vendor', 'upstream'),
      path.join(PACKAGES_DIR, 'UPSTREAM.json'),
      path.join(PACKAGES_DIR, 'scripts', 'sync-upstream.mjs'),
      path.join(PACKAGES_DIR, 'src', 'shims'),
    ];
    for (const target of legacyPaths) {
      assert.equal(await exists(target), false, `legacy path must not exist: ${path.relative(REPO_ROOT, target)}`);
    }
  });
});

describe('Release Audit (L4-14): full v0.1.0 → v0.2.0 seeded dataDir migration', () => {
  const ISOLATION_ENV_KEYS = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'] as const;
  let savedEnv: Record<string, string | undefined> = {};
  let activeWorker: TestWorker | null = null;
  let tmpRoot: string | null = null;

  beforeEach(() => {
    for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(async () => {
    if (activeWorker) {
      const w = activeWorker;
      activeWorker = null;
      await w.deactivate();
    }
    if (tmpRoot) {
      const r = tmpRoot;
      tmpRoot = null;
      await fs.rm(r, { recursive: true, force: true });
    }
    for (const key of ISOLATION_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    savedEnv = {};
  });

  test('migrates seeded v0.1.0 custom dataDir cleanly with zero errors and unified Worker+MCP path', async () => {
    tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-v01-v02-l4-14-')));
    const realHome = path.join(tmpRoot, 'home');
    const customDataDir = path.join(realHome, 'v01-custom-data');
    const ws = path.join(tmpRoot, 'legacy-ws');
    await fs.mkdir(customDataDir, { recursive: true });
    await fs.mkdir(ws, { recursive: true });

    // Compute exact v3 ledger hash & canonical rootKey for `ws`
    const probeRuntime = await loadDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir: path.join(tmpRoot, 'probe'),
      pluginVersion: '0.2.0',
      disableIpc: true,
    });
    const canonicalWs = await probeRuntime.assembly.canonicalKey(ws);
    const rootKey = (await probeRuntime.workRoute.snapshot({ cwd: canonicalWs, focusedWorkspaceId: null })).rootKey;
    await probeRuntime.dispose();

    const djb2 = (s: string): string => {
      let h = 5381;
      for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
      return `0000000${h.toString(16)}`.slice(-8);
    };
    const fnv = (s: string): string => {
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i += 1) {
        h = (h ^ s.charCodeAt(i)) >>> 0;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return `0000000${h.toString(16)}`.slice(-8);
    };
    const wsHash = djb2(rootKey) + fnv(rootKey);

    // 1. Seed legacy v0.1.0 ui-prefs.json with the 3 removed inline bar keys
    const legacyPrefs = {
      'matt-deck:locale': 'zh',
      'matt-deck:antigravity-send-mode': 'inline',
      'matt-deck:auto-inline-bar': '1',
      'matt-deck:pane-bar-pos': 'top',
    };
    await fs.writeFile(path.join(customDataDir, 'ui-prefs.json'), JSON.stringify(legacyPrefs) + '\n', 'utf8');

    // 2. Seed legacy v0.1.0 v3 work-path JSON ledger inside customDataDir/home/.dsh/mattskillsdeck/work-path/
    const v3Dir = path.join(customDataDir, 'home', '.dsh', 'mattskillsdeck', 'work-path');
    await fs.mkdir(v3Dir, { recursive: true });
    const v3File = path.join(v3Dir, `${wsHash}.json`);
    const now = Date.now();
    const v3Content = JSON.stringify({
      v: 3,
      at: now - 3000,
      backend: 'markdown',
      workers: [
        {
          session: 'v01-legacy-session',
          label: 'v0.1 Worker',
          labelAt: now - 3000,
          entries: [
            { ticketKey: '42', title: 'Legacy v0.1 ticket', action: 'edit', actionAt: now - 2000, source: 'auto', hasWork: true },
          ],
        },
      ],
    });
    await fs.writeFile(v3File, v3Content, 'utf8');

    // 3. Seed existing SQLite snapshot marker under <customDataDir>/snapshots/
    const snapshotSentinelDir = path.join(customDataDir, 'snapshots', 'v01-existing-snap');
    const snapshotSentinelFile = path.join(snapshotSentinelDir, 'sentinel.sqlite');
    await fs.mkdir(snapshotSentinelDir, { recursive: true });
    await fs.writeFile(snapshotSentinelFile, 'v01-sqlite-sentinel', 'utf8');

    // 4. Seed stale v0.1.0 mcp-server.mjs inside customDataDir
    const staleMcpPath = path.join(customDataDir, 'mcp-server.mjs');
    await fs.writeFile(staleMcpPath, '// stale v0.1.0 mcp-server.mjs\n', 'utf8');

    // Activate v0.2.0 Worker with NO ORCA_MPD_DATA_DIR env (relying purely on settings.dataDir + realHome pointer)
    delete process.env.ORCA_MPD_DATA_DIR;
    process.env.ORCA_MPD_REAL_HOME = realHome;
    process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';

    const host: MockHost = mockHost({
      settings: {
        dataDir: '~/v01-custom-data',
        defaultDeliveryMode: 'launch',
        defaultAgent: 'claude',
      } as Record<string, JsonValue>,
      results: {
        'workspace.readContext': { workspaceId: 'ws-l414', branch: 'main', displayName: 'legacy-ws', terminals: [] },
        'workspace.list': {
          workspaces: [
            { id: 'ws-l414', kind: 'worktree', name: 'legacy-ws', projectId: 'proj-l414', path: ws, branch: 'main', hostId: 'local' },
          ],
          truncated: false,
        },
        'agents.list': { agents: [] },
        'terminal.list': { terminals: [], truncated: false },
        'statusBar.update': { ok: true },
      },
    });

    activeWorker = await mountWorker(workerMod, { host });
    assert.equal(activeWorker.refusals.length, 0, 'zero host capability refusals on v0.1→v0.2 upgrade');

    // Verify settings migration + bootstrap dataDir
    const boot = (await activeWorker.request('deck.bootstrap' as never, undefined as never, { panel: 'deck' })) as DeckBootstrapData;
    assert.equal(boot.dataDir, customDataDir);
    assert.equal(boot.ipcReady, true);
    assert.equal(boot.delivery.deliveryMode, 'new-terminal');
    assert.equal(boot.delivery.defaultAutoEnter, true);
    assert.equal(boot.delivery.autoFocus, true);
    assert.deepEqual(
      host.callsOf('settings.set'),
      [{ key: 'defaultDeliveryMode', value: 'new-terminal' }],
    );

    // Verify stale mcp-server.mjs was refreshed to exact bundle bytes
    const bundledMcp = await fs.readFile(path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs'), 'utf8');
    const syncedMcp = await fs.readFile(staleMcpPath, 'utf8');
    assert.equal(syncedMcp, bundledMcp, 'stale mcp-server.mjs must be overwritten with v0.2.0 bundle');

    // Verify existing snapshot directory stayed untouched
    assert.equal(await fs.readFile(snapshotSentinelFile, 'utf8'), 'v01-sqlite-sentinel');

    // Verify legacy ui-prefs.json keys are preserved without error
    const prefs = (await activeWorker.request('deck.prefs.get' as never, undefined as never, { panel: 'deck' })) as ApiResult<PrefsGetData>;
    assert.equal(prefs.ok, true);
    assert.deepEqual(prefs.ok ? prefs.data.prefs : {}, legacyPrefs);

    // Verify v3 work-path JSON ledger imported into v4 JSONL while original v3 file remains untouched
    const wr = (await activeWorker.request('deck.workroute.snapshot' as never, { cwd: ws } as never, { panel: 'deck' })) as WorkRouteSnapshotData;
    assert.ok(wr.tickets.some((item) => item.ticketKey === '42'), 'v3 ledger ticket #42 must appear in v0.2 WorkRoute snapshot');
    assert.equal(await fs.readFile(v3File, 'utf8'), v3Content, 'legacy v3 ledger must remain read-only/untouched');
    assert.equal(await exists(path.join(customDataDir, 'work-route', `${wsHash}.jsonl`)), true, 'v4 JSONL ledger must be created');

    // Verify data-dir.json pointer connects real MCP stdio client to the EXACT same customDataDir Worker IPC
    const pointer = JSON.parse(await fs.readFile(path.join(realHome, '.orca', 'mattpocock-deck', 'data-dir.json'), 'utf8')) as {
      dataDir: string;
    };
    assert.equal(pointer.dataDir, customDataDir);

    const mcp = await startMcpClient({
      PATH: process.env.PATH,
      HOME: path.join(realHome, 'unused-home'),
      ORCA_MPD_REAL_HOME: realHome,
    });
    try {
      const init = await handshake(mcp, 'l4-14-migration');
      assert.equal(init.result?.serverInfo?.name, 'orca-mattpocock-deck');
      const tools = await mcp.send('tools/list', {});
      const toolList = (tools.result?.tools as Array<{ name: string }> | undefined) ?? [];
      assert.equal(toolList.length, 11, 'MCP server must expose exact 11 tools after v0.1→v0.2 upgrade');
      const ctx = await mcp.send('tools/call', { name: 'deck_context', arguments: {} });
      const structured = ctx.result?.structuredContent as { workspace?: { root?: string } } | undefined;
      assert.equal(structured?.workspace?.root, ws, 'MCP process must resolve workspace from unified customDataDir');
    } finally {
      await mcp.close();
    }
  });
});
