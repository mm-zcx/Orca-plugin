import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillTargetId, SkillsInstallResult } from '../orca-types.ts';
import {
  MANAGED_MANIFEST_FILE,
  MATT_DECK_BACKUPS_DIR,
  ORCA_RESERVED_SKILL_NAMES,
  SKILL_LANG_PREF_KEY,
  classifyAgentSkillReadinessStatus,
  ensureAgentSkillProjection,
  hashTree,
  inspectAgentSkillReadiness,
  inspectHermesExternalDirsConfig,
  installSkills,
  isValidSkillName,
  listBundledSkillNames,
  listSkillStatuses,
  listSkillTargets,
  locateInstalledSkill,
  pickDefaultTargetId,
  readManagedManifest,
  resolveEffectiveSkillLang,
} from '../skill-installer.ts';
import * as workerMod from '../worker.ts';
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS_SOURCE = path.resolve(PLUGIN_ROOT, '../../packages/mattpocock-deck/skills-source.json');
const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];
const UNKNOWN_SKILL = 'not-a-bundled-skill';
const PLUGIN_VERSION = '0.2.0-test';
const BUNDLED_VERSION = 'v1.3.2';

interface SkillRow {
  name: string;
  installed: boolean;
  source: string | null;
  path: string | null;
  status: string;
  installedLang: string | null;
  installedVersion: string | null;
  bundledVersion: string;
  diffFiles?: string[];
  diffCount?: number;
}

interface SourceManifest {
  version: string;
  expectedSkillCount: number;
  trees: Record<'en' | 'zh', { fileCount: number; treeSha256: string; skills: Record<string, { fileCount: number; sha256: string }> }>;
}

interface InstalledApp {
  worker: TestWorker;
  host: MockHost;
  home: string;
  ws: string;
}

let roots: string[] = [];
let app: InstalledApp | null = null;
let savedEnv: Record<string, string | undefined> = {};

async function makeRoot(label: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `mpd-installer-${label}-`)));
  roots.push(root);
  return root;
}

const pause = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

async function removeRoot(root: string): Promise<void> {
  try {
    await fs.rm(root, { recursive: true, force: true });
  } catch {
    // a write that was still running can refill the directory; it has ended by the next attempt
    await pause(300);
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function putFile(root: string, relative: string, content: string): Promise<string> {
  const target = path.join(root, ...relative.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

async function listTree(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative);
      else files.push(`${relative}${entry.isSymbolicLink() ? ' @link' : ''}`);
    }
  };
  await walk(root, '');
  return files;
}

function optionsFor(root: string): { realHomeDir: string; pluginRoot: string; pluginVersion: string } {
  return { realHomeDir: path.join(root, 'home'), pluginRoot: PLUGIN_ROOT, pluginVersion: PLUGIN_VERSION };
}

async function readSource(): Promise<SourceManifest | null> {
  try {
    return JSON.parse(await fs.readFile(SKILLS_SOURCE, 'utf8')) as SourceManifest;
  } catch {
    return null;
  }
}

const bundledFile = (lang: 'en' | 'zh', skill: string, rel: string): string =>
  path.join(PLUGIN_ROOT, lang === 'en' ? 'skills' : 'skills-zh', skill, ...rel.split('/'));

async function bundledTree(lang: 'en' | 'zh', ...skills: string[]): Promise<string[]> {
  const all = await listTree(path.join(PLUGIN_ROOT, lang === 'en' ? 'skills' : 'skills-zh'));
  return all.filter((rel) => skills.some((skill) => rel.startsWith(`${skill}/`)));
}

// Bundled file paths relative to the skill directory, as the managed manifest and diffFiles report them.
async function bundledSkillFiles(lang: 'en' | 'zh', skill: string): Promise<string[]> {
  return (await bundledTree(lang, skill)).map((rel) => rel.slice(skill.length + 1));
}

const bytesOf = (file: string): Promise<Buffer> => fs.readFile(file);

async function mountInstalledApp(root: string): Promise<InstalledApp> {
  const ws = path.join(root, 'repo');
  const home = path.join(root, 'home');
  await fs.mkdir(ws);
  process.env.ORCA_MPD_DATA_DIR = path.join(root, 'data');
  process.env.ORCA_MPD_REAL_HOME = home;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'repo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws-1', kind: 'folder', name: 'repo', projectId: null, path: ws, branch: null, hostId: 'local' }],
        truncated: false,
      },
    },
  });
  const worker = await mountWorker(workerMod, { host });
  const mounted = { worker, host, home, ws };
  app = mounted;
  return mounted;
}

const call = (worker: TestWorker, name: string, input?: unknown): Promise<unknown> => {
  return worker.request(name as never, input as never, { panel: 'deck' }) as Promise<unknown>;
};

const hostErrorCode = (error: unknown): string | undefined => {
  return (error as { code?: string } | null)?.code;
};

const statuses = async (root: string, lang?: 'en' | 'zh'): Promise<SkillRow[]> => {
  return (await listSkillStatuses({ ...optionsFor(root), lang })).skills as SkillRow[];
};

const rowOf = (rows: SkillRow[], name: string): SkillRow => {
  const row = rows.find((skill) => skill.name === name);
  assert.ok(row, `${name} is listed`);
  return row as SkillRow;
};

beforeEach(() => {
  for (const key of ISOLATION_ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
});

afterEach(async () => {
  if (app) {
    const current = app;
    app = null;
    await current.worker.deactivate();
  }
  for (const root of roots.splice(0)) await removeRoot(root);
  for (const key of ISOLATION_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  savedEnv = {};
});

describe('skill installer: targets and detection', () => {
  test('lists the three writable targets (global-shared + 2 workspace targets) with manifest flags and default target', async () => {
    const root = await makeRoot('targets');
    await fs.mkdir(path.join(root, 'repo'));
    const cwd = path.join(root, 'repo');
    const home = path.join(root, 'home');
    const listed = await listSkillTargets({ cwd, ...optionsFor(root), defaultAgent: 'claude', installedAgents: ['claude', 'antigravity'] });
    assert.equal(listed.cwd, cwd);
    assert.equal(listed.defaultTargetId, 'global-shared');
    assert.deepEqual(
      listed.targets.map((t) => [t.id, t.scope, t.path, t.exists, t.installedCount, t.hasManifest, t.pendingCount]),
      [
        ['global-shared', 'global', path.join(home, '.agents', 'skills'), false, 0, false, 27],
        ['workspace-agents', 'workspace', path.join(cwd, '.agents', 'skills'), false, 0, false, 27],
        ['workspace-claude', 'workspace', path.join(cwd, '.claude', 'skills'), false, 0, false, 27],
      ],
    );
    assert.deepEqual(
      listed.targets[0]?.agentStatuses?.map((a) => [a.agentId, a.strategy, a.missingCount]),
      [
        ['claude', 'symlink', 27],
        ['antigravity', 'symlink', 27],
      ],
    );

    await putFile(root, 'repo/.agents/skills/.matt-deck-skills.json', '{}\n');
    const wsManaged = await listSkillTargets({ cwd, ...optionsFor(root), defaultAgent: 'claude' });
    assert.equal(wsManaged.defaultTargetId, 'workspace-agents', 'workspace manifest wins when global-shared has no manifest');

    await putFile(root, 'home/.agents/skills/.matt-deck-skills.json', '{}\n');
    const globalManaged = await listSkillTargets({ cwd, ...optionsFor(root), defaultAgent: 'claude' });
    assert.equal(globalManaged.defaultTargetId, 'global-shared', 'global-shared manifest wins over workspace manifest');
  });

  test('without a workspace the workspace targets are empty', async () => {
    const root = await makeRoot('no-ws');
    const { targets, defaultTargetId } = await listSkillTargets({ ...optionsFor(root) });
    assert.deepEqual(
      targets.map((target) => [target.id, target.path, target.exists, target.installedCount, target.hasManifest]),
      [
        ['global-shared', path.join(root, 'home', '.agents', 'skills'), false, 0, false],
        ['workspace-agents', '', false, 0, false],
        ['workspace-claude', '', false, 0, false],
      ],
    );
    assert.equal(defaultTargetId, 'global-shared');
    assert.equal((await locateInstalledSkill('tdd', { ...optionsFor(root) })), null);
  });

  test('ships the same 27 skills in both bundled languages', async () => {
    const names = await listBundledSkillNames(PLUGIN_ROOT);
    assert.equal(names.length, 27);
    assert.deepEqual(names, [
      'ask-matt', 'code-review', 'codebase-design', 'diagnosing-bugs', 'domain-modeling', 'grill-me', 'grill-with-docs', 'grilling', 'handoff',
      'implement', 'implement-spec', 'improve-codebase-architecture', 'pr', 'prototype', 'research', 'retro', 'setup-matt-pocock-skills', 'tdd',
      'teach', 'to-questionnaire', 'to-spec', 'to-tickets', 'triage', 'wait-what', 'wayfinder', 'wizard', 'writing-for-agents',
    ]);
    assert.deepEqual(await listBundledSkillNames(PLUGIN_ROOT, 'zh'), names);
    for (const name of names) {
      assert.equal(await fs.readFile(bundledFile('en', name, 'SKILL.md'), 'utf8').then((text) => text.length > 0), true, `${name} en`);
      assert.equal(await fs.readFile(bundledFile('zh', name, 'SKILL.md'), 'utf8').then((text) => text.length > 0), true, `${name} zh`);
    }
  });

  test('finds an installed skill in the first of the five probe levels that has it', async () => {
    const root = await makeRoot('probe');
    const cwd = path.join(root, 'repo');
    await fs.mkdir(cwd);
    const levels: Array<[string, string]> = [
      ['.claude/skills', 'workspace-claude'],
      ['.agents/skills', 'workspace-agents'],
      ['.agent/skills', 'workspace-agent'],
    ];
    for (const [relative, source] of levels) {
      const file = await putFile(root, `repo/${relative}/tdd/SKILL.md`, '# tdd\n');
      const located = await locateInstalledSkill('tdd', { cwd, ...optionsFor(root) });
      assert.deepEqual(located, { name: 'tdd', path: file, dir: path.dirname(file), source }, relative);
      await fs.rm(path.dirname(path.dirname(file)), { recursive: true, force: true });
    }
    // The workspace levels win over the global ones even when the global copy was written first.
    await putFile(root, 'home/.agents/skills/tdd/SKILL.md', '# tdd\n');
    const homeLevels: Array<[string, string]> = [
      ['.claude/skills', 'global-claude'],
      ['.agents/skills', 'global-agents'],
    ];
    for (const [relative, source] of homeLevels) {
      const file = await putFile(root, `home/${relative}/tdd/SKILL.md`, '# tdd\n');
      const located = await locateInstalledSkill('tdd', { cwd, ...optionsFor(root) });
      assert.deepEqual(located, { name: 'tdd', path: file, dir: path.dirname(file), source }, `${relative} outranks the lower global level`);
      await fs.rm(path.dirname(path.dirname(file)), { recursive: true, force: true });
    }
    assert.equal(await locateInstalledSkill('wizard', { ...optionsFor(root) }), null);
  });

  test('default target: an existing manifest, then the most skills, then defaultAgent', () => {
    const target = (id: SkillTargetId, installedCount: number, hasManifest = false) => ({
      id,
      scope: id.startsWith('global') ? ('global' as const) : ('workspace' as const),
      label: id,
      path: `/tmp/${id}`,
      exists: true,
      installedCount,
      hasManifest,
    });
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0)], 'claude'), 'global-claude');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0)], undefined), 'global-claude');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0)], null), 'global-claude');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0)], 'codex'), 'global-agents');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 3)], 'claude'), 'global-agents');
    assert.equal(pickDefaultTargetId([target('global-claude', 2), target('global-agents', 2)], 'codex'), 'global-claude', 'ties keep target order');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0), target('workspace-agents', 5)], 'claude'), 'workspace-agents');
    assert.equal(pickDefaultTargetId([target('global-claude', 0, true), target('global-agents', 9)], 'codex'), 'global-claude', 'a manifest wins');
    assert.equal(pickDefaultTargetId([target('global-claude', 0), target('global-agents', 0), target('workspace-claude', 0, true)], 'codex'), 'workspace-claude');
    assert.equal(pickDefaultTargetId([target('global-agents', 0, true), target('workspace-claude', 0, true)], 'codex'), 'global-agents', 'global before workspace');
  });

  test('accepts only bare lowercase skill ids', () => {
    for (const name of ['tdd', 'to-spec', 'a', 'x'.repeat(64)]) assert.equal(isValidSkillName(name), true, name);
    for (const name of ['', 'TDD', '-tdd', 'to_spec', 'to spec', 'a/b', '..', 'x'.repeat(65), 42, null, undefined]) {
      assert.equal(isValidSkillName(name), false, String(name));
    }
  });
});

describe('skill installer: managed manifest and the five states', () => {
  test('a fresh target reports every bundled skill as missing', async () => {
    const root = await makeRoot('fresh');
    const rows = await statuses(root);
    assert.equal(rows.length, 27);
    for (const row of rows) {
      assert.deepEqual(row, {
        name: row.name, installed: false, source: null, path: null, status: 'missing', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION,
      });
    }
    assert.equal((await listSkillStatuses({ ...optionsFor(root) })).lang, 'en');
  });

  test('copies missing skills, writes the managed manifest and reports them ready', async () => {
    const root = await makeRoot('install');
    const result = await installSkills({ skills: ['domain-modeling', 'wizard'], targetId: 'global-agents' }, optionsFor(root));
    const globalDir = path.join(root, 'home', '.agents', 'skills');
    assert.deepEqual(result, {
      ok: true,
      targetId: 'global-agents',
      targetDir: globalDir,
      lang: 'en',
      copiedSkills: ['domain-modeling', 'wizard'],
      updatedSkills: [],
      overwrittenSkills: [],
      skippedSkills: [],
      conflictSkills: [],
      symlinkBlockedSkills: [],
      copiedFiles: 7,
      failed: [],
    });
    assert.deepEqual(await listTree(globalDir), [MANAGED_MANIFEST_FILE, ...(await bundledTree('en', 'domain-modeling', 'wizard'))]);
    assert.deepEqual(await bytesOf(path.join(globalDir, 'domain-modeling', 'SKILL.md')), await bytesOf(bundledFile('en', 'domain-modeling', 'SKILL.md')));

    const manifest = await readManagedManifest(globalDir);
    assert.ok(manifest);
    assert.equal(manifest?.schemaVersion, 1);
    assert.equal(manifest?.pluginVersion, PLUGIN_VERSION);
    assert.equal(manifest?.skillsVersion, BUNDLED_VERSION);
    assert.equal(manifest?.lang, 'en');
    assert.ok(manifest?.updatedAt && !Number.isNaN(Date.parse(manifest.updatedAt)), 'updatedAt is an ISO timestamp');
    assert.deepEqual(Object.keys(manifest?.skills ?? {}), ['domain-modeling', 'wizard']);
    for (const name of ['domain-modeling', 'wizard']) {
      const hashed = await hashTree(path.join(PLUGIN_ROOT, 'skills', name));
      assert.deepEqual(manifest?.skills[name], { treeSha256: hashed.treeSha256, fileCount: hashed.fileCount }, `${name} manifest entry`);
    }
    const source = await readSource();
    if (source) {
      assert.equal(manifest?.skills['domain-modeling']?.treeSha256, source.trees.en.skills['domain-modeling']?.sha256, 'equals skills-source.json');
      assert.equal(manifest?.skills['wizard']?.treeSha256, source.trees.en.skills['wizard']?.sha256, 'equals skills-source.json');
    }

    const rows = await statuses(root);
    for (const name of ['domain-modeling', 'wizard']) {
      assert.deepEqual(rowOf(rows, name), {
        name, installed: true, source: 'global-agents', path: path.join(globalDir, name, 'SKILL.md'),
        status: 'ready', installedLang: 'en', installedVersion: BUNDLED_VERSION, bundledVersion: BUNDLED_VERSION,
      });
    }
    assert.equal(rowOf(rows, 'tdd').status, 'missing');
  });

  test('a workspace target needs an existing workspace directory', async () => {
    const root = await makeRoot('ws');
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'workspace-agents' }, optionsFor(root)), /cwd must be an existing directory for a workspace skill target/);
    await fs.mkdir(path.join(root, 'repo'));
    const result = await installSkills({ skills: ['tdd'], targetId: 'workspace-agents', cwd: path.join(root, 'repo') }, optionsFor(root));
    assert.equal(result.targetDir, path.join(root, 'repo', '.agents', 'skills'));
    assert.equal(result.copiedFiles, (await bundledSkillFiles('en', 'tdd')).length);
    assert.deepEqual(await listTree(result.targetDir), ['.matt-deck-skills.json', ...(await bundledTree('en', 'tdd'))]);
    assert.ok(await readManagedManifest(result.targetDir));
  });

  test('a clean managed skill becomes outdated only when the user switches the skill language', async () => {
    const root = await makeRoot('lang');
    const opts = optionsFor(root);
    await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    assert.equal(rowOf(await statuses(root), 'tdd').status, 'ready');
    assert.equal(rowOf(await statuses(root, 'en'), 'tdd').status, 'ready');
    const switched = rowOf(await statuses(root, 'zh'), 'tdd');
    assert.deepEqual(switched, {
      name: 'tdd', installed: true, source: 'global-agents', path: path.join(dir, 'tdd', 'SKILL.md'),
      status: 'outdated', installedLang: 'en', installedVersion: BUNDLED_VERSION, bundledVersion: BUNDLED_VERSION,
    });
    assert.equal((await listSkillStatuses({ ...opts, lang: 'zh' })).lang, 'zh');

    const kept = await installSkills({ skills: ['tdd'], targetId: 'global-agents', lang: 'zh', updateOutdated: false }, opts);
    assert.deepEqual(kept.skippedSkills, ['tdd']);
    assert.equal(kept.copiedFiles, 0);
    assert.equal((await readManagedManifest(dir))?.lang, 'en');

    const updated = await installSkills({ skills: ['tdd'], targetId: 'global-agents', lang: 'zh' }, opts);
    assert.deepEqual(updated, {
      ok: true, targetId: 'global-agents', targetDir: dir, lang: 'zh', copiedSkills: [], updatedSkills: ['tdd'], overwrittenSkills: [], skippedSkills: [],
      conflictSkills: [], symlinkBlockedSkills: [], copiedFiles: 3, failed: [],
    });
    assert.deepEqual(await listTree(dir), [MANAGED_MANIFEST_FILE, ...(await bundledTree('zh', 'tdd'))]);
    assert.deepEqual(await bytesOf(path.join(dir, 'tdd', 'SKILL.md')), await bytesOf(bundledFile('zh', 'tdd', 'SKILL.md')));
    const manifest = await readManagedManifest(dir);
    assert.equal(manifest?.lang, 'zh');
    assert.equal(manifest?.skills['tdd']?.treeSha256, (await hashTree(path.join(PLUGIN_ROOT, 'skills-zh', 'tdd'))).treeSha256);
    assert.equal(rowOf(await statuses(root), 'tdd').installedLang, 'zh');
    assert.equal(rowOf(await statuses(root), 'tdd').status, 'ready', 'judged against its own language');
    assert.equal(rowOf(await statuses(root, 'zh'), 'tdd').status, 'ready');
    assert.equal(rowOf(await statuses(root, 'en'), 'tdd').status, 'outdated');
  });

  test('a skill that lags behind the bundled version updates silently and atomically', async () => {
    const root = await makeRoot('lag');
    const opts = { ...optionsFor(root) };
    await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    // a tree an older bundle (v1.3.1) could have written: clean per manifest, different from today's bundle
    await putFile(root, 'home/.agents/skills/tdd/SKILL.md', '# tdd (v1.3.1)\n');
    const oldHash = await hashTree(path.join(dir, 'tdd'));
    const previous = await readManagedManifest(dir);
    assert.ok(previous);
    await fs.writeFile(path.join(dir, MANAGED_MANIFEST_FILE), `${JSON.stringify({ ...previous, skillsVersion: 'v1.3.1', skills: { tdd: { treeSha256: oldHash.treeSha256, fileCount: oldHash.fileCount } } }, null, 2)}\n`);
    const lagging = rowOf(await statuses(root), 'tdd');
    assert.equal(lagging.status, 'outdated');
    assert.equal(lagging.installedLang, 'en');
    assert.equal(lagging.installedVersion, 'v1.3.1');

    const updated = await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    assert.deepEqual(updated.updatedSkills, ['tdd']);
    assert.equal(updated.lang, 'en');
    assert.deepEqual(await bytesOf(path.join(dir, 'tdd', 'SKILL.md')), await bytesOf(bundledFile('en', 'tdd', 'SKILL.md')));
    const manifest = await readManagedManifest(dir);
    assert.equal(manifest?.skillsVersion, BUNDLED_VERSION);
    assert.equal(manifest?.skills['tdd']?.treeSha256, (await hashTree(path.join(PLUGIN_ROOT, 'skills', 'tdd'))).treeSha256);
    assert.equal(rowOf(await statuses(root), 'tdd').status, 'ready');
    assert.equal(rowOf(await statuses(root), 'tdd').installedVersion, BUNDLED_VERSION);

    // the swap fails after the live directory was moved aside: the old tree comes back, nothing else leaks
    const before = await listTree(dir);
    const failed = await installSkills({ skills: ['tdd'], targetId: 'global-agents', lang: 'zh' }, { ...opts, faultInjection: { failAfterBackup: true } });
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.failed, [{ skill: 'tdd', reason: 'injected failure after the backup swap' }]);
    assert.deepEqual(failed.updatedSkills, []);
    assert.deepEqual(await listTree(dir), before, 'no half-written skill, no backup or staging leftovers');
    assert.equal((await readManagedManifest(dir))?.lang, 'en');
  });

  test('a locally modified skill is a conflict: kept unless overwrite is asked for', async () => {
    const root = await makeRoot('conflict');
    const opts = optionsFor(root);
    await installSkills({ skills: ['wizard'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    await putFile(root, 'home/.agents/skills/wizard/SKILL.md', '# local edit\n');
    const modified = rowOf(await statuses(root), 'wizard');
    assert.deepEqual(modified, {
      name: 'wizard', installed: true, source: 'global-agents', path: path.join(dir, 'wizard', 'SKILL.md'),
      status: 'conflict', installedLang: 'en', installedVersion: BUNDLED_VERSION, bundledVersion: BUNDLED_VERSION, diffFiles: ['SKILL.md'], diffCount: 1,
    });

    const kept = await installSkills({ skills: ['wizard', 'tdd'], targetId: 'global-agents' }, opts);
    assert.deepEqual(kept.copiedSkills, ['tdd']);
    assert.deepEqual(kept.conflictSkills, ['wizard']);
    assert.equal(kept.copiedFiles, (await bundledSkillFiles('en', 'tdd')).length);
    assert.equal(await fs.readFile(path.join(dir, 'wizard', 'SKILL.md'), 'utf8'), '# local edit\n');

    const forced = await installSkills({ skills: ['wizard'], targetId: 'global-agents', overwrite: true }, opts);
    assert.deepEqual(forced.overwrittenSkills, ['wizard']);
    assert.deepEqual(forced.copiedSkills, []);
    assert.deepEqual(await bytesOf(path.join(dir, 'wizard', 'SKILL.md')), await bytesOf(bundledFile('en', 'wizard', 'SKILL.md')));
    assert.equal((await readManagedManifest(dir))?.skills['wizard']?.treeSha256, (await hashTree(path.join(PLUGIN_ROOT, 'skills', 'wizard'))).treeSha256);
    assert.equal(rowOf(await statuses(root), 'wizard').status, 'ready');

    // more than five differing paths are summarised
    for (let index = 0; index < 7; index += 1) await putFile(root, `home/.agents/skills/wizard/extra-${index}.md`, `local ${index}\n`);
    const many = rowOf(await statuses(root), 'wizard');
    assert.equal(many.status, 'conflict');
    assert.equal(many.diffCount, 7);
    assert.deepEqual(many.diffFiles, ['extra-0.md', 'extra-1.md', 'extra-2.md', 'extra-3.md', 'extra-4.md']);
  });

  test('a v0.1 install without a manifest is a conflict and is never silently overwritten', async () => {
    const root = await makeRoot('v01');
    const opts = optionsFor(root);
    const dir = path.join(root, 'home', '.claude', 'skills');
    await putFile(root, 'home/.claude/skills/tdd/SKILL.md', '# placed by hand\n');
    await putFile(root, 'home/.claude/skills/tdd/local-notes.md', 'notes\n');
    const legacy = rowOf(await statuses(root), 'tdd');
    assert.deepEqual(legacy, {
      name: 'tdd', installed: true, source: 'global-claude', path: path.join(dir, 'tdd', 'SKILL.md'),
      status: 'conflict', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION,
      diffFiles: [...(await bundledSkillFiles('en', 'tdd')), 'local-notes.md'].sort(), diffCount: (await bundledSkillFiles('en', 'tdd')).length + 1,
    });
    const kept = await installSkills({ skills: ['tdd', 'pr'], targetId: 'global-claude' }, opts);
    assert.deepEqual(kept.copiedSkills, ['pr']);
    assert.deepEqual(kept.conflictSkills, ['tdd']);
    assert.deepEqual(await listTree(path.join(dir, 'tdd')), ['SKILL.md', 'local-notes.md']);
    assert.equal(await fs.readFile(path.join(dir, 'tdd', 'SKILL.md'), 'utf8'), '# placed by hand\n');

    const forced = await installSkills({ skills: ['tdd'], targetId: 'global-claude', overwrite: true }, opts);
    assert.deepEqual(forced.overwrittenSkills, ['tdd']);
    assert.deepEqual(await listTree(path.join(dir, 'tdd')), await bundledSkillFiles('en', 'tdd'));
    const manifest = await readManagedManifest(dir);
    assert.deepEqual(Object.keys(manifest?.skills ?? {}), ['pr', 'tdd']);
  });

  test('a directory without SKILL.md counts as a conflict', async () => {
    const root = await makeRoot('hollow');
    const opts = optionsFor(root);
    await putFile(root, 'home/.agents/skills/tdd/README.md', 'not a skill\n');
    const hollow = rowOf(await statuses(root), 'tdd');
    assert.deepEqual([hollow.status, hollow.installedLang, hollow.diffFiles, hollow.diffCount], ['conflict', null, ['SKILL.md'], 1]);
    const kept = await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    assert.deepEqual(kept.conflictSkills, ['tdd']);
    assert.deepEqual(await listTree(path.join(root, 'home', '.agents', 'skills')), ['tdd/README.md']);
    const forced = await installSkills({ skills: ['tdd'], targetId: 'global-agents', overwrite: true }, opts);
    assert.deepEqual(forced.overwrittenSkills, ['tdd']);
    assert.deepEqual(await listTree(path.join(root, 'home', '.agents', 'skills')), [MANAGED_MANIFEST_FILE, ...(await bundledTree('en', 'tdd'))]);
  });

  test('symlinks block a skill even with overwrite: true', async () => {
    const root = await makeRoot('symlink-blocked');
    const opts = optionsFor(root);
    await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    const secret = await putFile(root, 'secret.txt', 'do not touch\n');
    await fs.symlink(secret, path.join(dir, 'tdd', 'linked.md'));
    let rows = await statuses(root);
    assert.deepEqual(rowOf(rows, 'tdd'), {
      name: 'tdd', installed: true, source: 'global-agents', path: path.join(dir, 'tdd', 'SKILL.md'),
      status: 'symlink-blocked', installedLang: null, installedVersion: null, bundledVersion: BUNDLED_VERSION,
    });
    const refused = await installSkills({ skills: ['tdd'], targetId: 'global-agents', overwrite: true, lang: 'zh' }, opts);
    assert.deepEqual([refused.ok, refused.symlinkBlockedSkills, refused.failed, refused.updatedSkills, refused.overwrittenSkills], [true, ['tdd'], [], [], []]);
    assert.equal(await fs.readlink(path.join(dir, 'tdd', 'linked.md')), secret);
    assert.equal(await fs.readFile(secret, 'utf8'), 'do not touch\n');
    assert.equal(await fs.readFile(path.join(dir, 'tdd', 'SKILL.md'), 'utf8'), await fs.readFile(bundledFile('en', 'tdd', 'SKILL.md'), 'utf8'));

    // a symlinked skill directory is blocked too
    const outside = await putFile(root, 'outside/pr/SKILL.md', '# elsewhere\n');
    await fs.symlink(path.dirname(outside), path.join(dir, 'pr'));
    rows = await statuses(root);
    assert.deepEqual([rowOf(rows, 'pr').status, rowOf(rows, 'pr').source], ['symlink-blocked', 'global-agents']);
    const refusedToo = await installSkills({ skills: ['pr'], targetId: 'global-agents', overwrite: true }, opts);
    assert.deepEqual(refusedToo.symlinkBlockedSkills, ['pr']);
    assert.equal(await fs.readFile(outside, 'utf8'), '# elsewhere\n');
    assert.equal((await fs.lstat(path.join(dir, 'pr'))).isSymbolicLink(), true);
  });

  test('the manifest is written only after a successful write and keeps untouched entries', async () => {
    const root = await makeRoot('manifest');
    const opts = optionsFor(root);
    await installSkills({ skills: ['tdd', 'wizard'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    await fs.rm(path.join(dir, 'wizard'), { recursive: true });
    await installSkills({ skills: ['pr'], targetId: 'global-agents' }, opts);
    assert.deepEqual(Object.keys((await readManagedManifest(dir))?.skills ?? {}), ['pr', 'tdd'], 'a deleted skill drops out, an untouched one stays');

    const empty = path.join(root, 'home', '.claude', 'skills');
    await installSkills({ skills: [UNKNOWN_SKILL], targetId: 'global-claude' }, opts);
    assert.deepEqual(await listTree(empty), [], 'nothing installed, no manifest');
    assert.equal((await readManagedManifest(empty)), null);
  });

  test('a corrupt manifest counts as absent', async () => {
    const root = await makeRoot('corrupt');
    const opts = optionsFor(root);
    await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts);
    const dir = path.join(root, 'home', '.agents', 'skills');
    await fs.writeFile(path.join(dir, MANAGED_MANIFEST_FILE), '{ not json\n');
    assert.equal(await readManagedManifest(dir), null);
    assert.equal(rowOf(await statuses(root), 'tdd').status, 'ready', 'a tree identical to the bundle is recognised by hash');
    await putFile(root, 'home/.agents/skills/tdd/SKILL.md', '# edited\n');
    assert.equal(rowOf(await statuses(root), 'tdd').status, 'conflict');
    await fs.writeFile(path.join(dir, MANAGED_MANIFEST_FILE), JSON.stringify({ schemaVersion: 99 }));
    assert.equal(await readManagedManifest(dir), null, 'a foreign schema version is not ours');
  });
});

describe('skill installer: refusals', () => {
  test('refuses malformed skill lists before touching the disk', async () => {
    const root = await makeRoot('bad-names');
    for (const skills of [['Bad Name'], ['tdd/..'], [''], [UNKNOWN_SKILL, 'ok', 42]]) {
      await assert.rejects(installSkills({ skills, targetId: 'global-agents' } as never, optionsFor(root)), /invalid skill name/);
    }
    await assert.rejects(installSkills({ skills: [], targetId: 'global-agents' }, optionsFor(root)), /skills must be an array of 1\.\.64 skill names/);
    await assert.rejects(installSkills({ skills: new Array(65).fill('tdd'), targetId: 'global-agents' }, optionsFor(root)), /skills must be an array of 1\.\.64 skill names/);
    await assert.rejects(listSkillStatuses({ ...optionsFor(root), lang: 'fr' as 'en' }), /lang must be "en" or "zh"/);
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'global-agents', lang: 'fr' as 'en' }, optionsFor(root)), /lang must be "en" or "zh"/);
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'global-agents', overwrite: 'yes' as unknown as boolean }, optionsFor(root)), /overwrite must be a boolean/);
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'global-agents', updateOutdated: 'yes' as unknown as boolean }, optionsFor(root)), /updateOutdated must be a boolean/);
    await assert.rejects(fs.stat(path.join(root, 'home')), /ENOENT/);
  });

  test('refuses an unknown skill or target without writing anything', async () => {
    const root = await makeRoot('unknown');
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'global-claude/..' } as never, optionsFor(root)), /unknown skill target/);
    await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'workspace-agent' } as never, optionsFor(root)), /unknown skill target/);
    const result = await installSkills({ skills: ['tdd', UNKNOWN_SKILL, 'pr'], targetId: 'global-agents' }, optionsFor(root));
    assert.equal(result.ok, false);
    assert.deepEqual(result.failed.map((failure) => failure.skill), [UNKNOWN_SKILL]);
    assert.match(result.failed[0]?.reason ?? '', /skill is not bundled as a real directory/);
    assert.deepEqual(result.copiedSkills, ['tdd', 'pr']);
    const targetDir = path.join(root, 'home', '.agents', 'skills');
    assert.deepEqual((await listTree(targetDir)).filter((rel) => rel.startsWith(UNKNOWN_SKILL)), []);
    assert.deepEqual(Object.keys((await readManagedManifest(targetDir))?.skills ?? {}), ['pr', 'tdd'], 'the manifest lists what was written');
  });

  test('refuses to copy a bundled tree that contains a symbolic link', async () => {
    const root = await makeRoot('link-source');
    const pluginRoot = path.join(root, 'plugin');
    await fs.cp(path.join(PLUGIN_ROOT, 'skills'), path.join(pluginRoot, 'skills'), { recursive: true, dereference: false });
    await fs.symlink(path.join(root, 'VERSION'), path.join(pluginRoot, 'skills', 'tdd', 'linked.md'));
    const result = await installSkills({ skills: ['tdd'], targetId: 'global-agents' }, { realHomeDir: path.join(root, 'home'), pluginRoot });
    assert.equal(result.ok, false);
    assert.match(result.failed[0]?.reason ?? '', /refusing to copy a symbolic link: .*\/skills\/tdd\/linked\.md$/);
    assert.deepEqual(await fs.readdir(path.join(root, 'home', '.agents', 'skills')), []);
  });

  test('refuses to write through a symlinked target component', async () => {
    const root = await makeRoot('link-target');
    const outside = await fs.mkdtemp(path.join(root, 'outside-'));
    await fs.mkdir(path.join(root, 'home'));
    await fs.symlink(outside, path.join(root, 'home', '.claude'));
    const result = await installSkills({ skills: ['tdd'], targetId: 'global-claude' }, optionsFor(root));
    assert.equal(result.ok, false);
    assert.deepEqual(result.failed, [{ skill: 'tdd', reason: `refusing to write through a symbolic link: ${path.join(root, 'home', '.claude')}` }]);
    assert.deepEqual(await fs.readdir(outside), []);
    assert.equal((await fs.lstat(path.join(root, 'home', '.claude'))).isSymbolicLink(), true);
  });

  test('refuses a symlinked skill directory even with overwrite: true', async () => {
    const root = await makeRoot('link-dest');
    const opts = optionsFor(root);
    const dir = path.join(root, 'home', '.agents', 'skills');
    const victim = await putFile(root, 'victim/tdd/SKILL.md', '# victim\n');
    await fs.mkdir(dir, { recursive: true });
    await fs.symlink(path.dirname(victim), path.join(dir, 'tdd'));
    const result = await installSkills({ skills: ['tdd'], targetId: 'global-agents', overwrite: true }, opts);
    assert.deepEqual(result.symlinkBlockedSkills, ['tdd']);
    assert.deepEqual(result.failed, []);
    assert.equal(await fs.readFile(victim, 'utf8'), '# victim\n');
    assert.equal((await fs.lstat(path.join(dir, 'tdd'))).isSymbolicLink(), true);
  });

  test('validates its options', async () => {
    const root = await makeRoot('options');
    for (const opts of [{}, { realHomeDir: '' }, { realHomeDir: 42 }, { pluginRoot: '' }, { realHomeDir: path.join(root, 'home') }]) {
      await assert.rejects(installSkills({ skills: ['tdd'], targetId: 'global-agents' }, opts as never), /must be a non-empty string/);
      await assert.rejects(listSkillTargets(opts as never), /must be a non-empty string/);
      await assert.rejects(listSkillStatuses(opts as never), /must be a non-empty string/);
    }
  });
});

describe('skill installer: through the worker', () => {
  test('deck.skills.list reports the five states per skill', async () => {
    const root = await makeRoot('worker');
    const { worker, home, ws } = await mountInstalledApp(root);
    let listed = (await call(worker, 'deck.skills.list', { cwd: ws })) as { ok: boolean; data: { lang: string; skills: SkillRow[] } };
    assert.equal(listed.ok, true);
    assert.equal(listed.data.lang, 'en');
    assert.equal(listed.data.skills.length, 27);
    for (const row of listed.data.skills) {
      assert.deepEqual([row.installed, row.source, row.path, row.status, row.installedLang, row.installedVersion, row.bundledVersion], [false, null, null, 'missing', null, null, BUNDLED_VERSION], row.name);
    }

    const installed = (await call(worker, 'deck.skills.install', { skills: ['tdd', 'wizard'], targetId: 'global-agents', cwd: ws })) as SkillsInstallResult;
    assert.deepEqual(
      [installed.ok, installed.targetId, installed.copiedSkills, installed.copiedFiles, installed.failed, installed.lang],
      [true, 'global-agents', ['tdd', 'wizard'], 7, [], 'en'],
    );
    const dir = path.join(home, '.agents', 'skills');
    const manifest = await readManagedManifest(dir);
    assert.equal(manifest?.pluginVersion, JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')).version, 'the manifest records the plugin version');
    assert.equal(manifest?.skillsVersion, BUNDLED_VERSION);

    listed = (await call(worker, 'deck.skills.list', { cwd: ws })) as typeof listed;
    assert.equal(listed.data.lang, 'en');
    assert.deepEqual(
      listed.data.skills.filter((row) => row.installed).map((row) => [row.name, row.source, row.path, row.status, row.installedLang]),
      [['tdd', 'global-agents', path.join(dir, 'tdd', 'SKILL.md'), 'ready', 'en'], ['wizard', 'global-agents', path.join(dir, 'wizard', 'SKILL.md'), 'ready', 'en']],
    );

    await putFile(root, 'home/.agents/skills/tdd/SKILL.md', '# edited\n');
    listed = (await call(worker, 'deck.skills.list', { cwd: ws })) as typeof listed;
    const conflict = listed.data.skills.find((row) => row.name === 'tdd');
    assert.deepEqual([conflict?.status, conflict?.diffFiles, conflict?.diffCount], ['conflict', ['SKILL.md'], 1]);
    listed = (await call(worker, 'deck.skills.list', { cwd: ws, lang: 'zh' })) as typeof listed;
    assert.equal(listed.data.lang, 'zh');
    assert.equal(listed.data.skills.find((row) => row.name === 'wizard')?.status, 'outdated', 'an explicit skill language marks clean skills outdated');
    const invalid = (await call(worker, 'deck.skills.list', { cwd: ws, lang: 'fr' })) as { ok: boolean; error: { code: string; message: string } };
    assert.deepEqual([invalid.ok, invalid.error.code, invalid.error.message], [false, 'invalid_input', 'lang must be "en" or "zh"']);
  });

  test('deck.skills.targets carries manifest flags and the default target', async () => {
    const root = await makeRoot('worker-targets');
    const { worker, home, ws } = await mountInstalledApp(root);
    await call(worker, 'deck.skills.install', { skills: ['tdd'], targetId: 'global-shared', cwd: ws });
    const targets = (await call(worker, 'deck.skills.targets', { cwd: ws })) as { cwd: string; defaultTargetId: string; targets: Array<{ id: string; exists: boolean; installedCount: number; hasManifest: boolean }> };
    assert.equal(targets.cwd, ws);
    assert.equal(targets.defaultTargetId, 'global-shared');
    assert.deepEqual(
      targets.targets.map((target) => [target.id, target.exists, target.installedCount, target.hasManifest]),
      [['global-shared', true, 1, true], ['workspace-agents', false, 0, false], ['workspace-claude', false, 0, false]],
    );
    assert.equal(home.length > 0, true);
  });

  test('deck.skills.install notifies the workspace once and uses only the allowed host methods', async () => {
    const root = await makeRoot('worker-notify');
    const { worker, host, home, ws } = await mountInstalledApp(root);
    const result = (await call(worker, 'deck.skills.install', { skills: ['tdd'], targetId: 'workspace-agents', cwd: ws, lang: 'zh' })) as SkillsInstallResult;
    assert.deepEqual([result.ok, result.lang, result.copiedSkills, result.copiedFiles], [true, 'zh', ['tdd'], (await bundledSkillFiles('zh', 'tdd')).length]);
    await pause(400); // workspace-sync coalesces a notify into one deck.changed 250 ms after the first
    const posts = worker.posts.filter((post) => post.event === 'deck.changed').map((post) => post.payload as { cwd: string; rev: number; changed: string[]; at: string });
    assert.equal(posts.length, 1);
    assert.deepEqual({ cwd: posts[0]?.cwd, rev: posts[0]?.rev, changed: posts[0]?.changed }, { cwd: ws, rev: 0, changed: ['skills'] });
    assert.ok(typeof posts[0]?.at === 'number');
    assert.deepEqual([...new Set(host.calls.map((call_) => call_.method))].sort(), ['agents.list', 'settings.get', 'statusBar.update', 'workspace.list', 'workspace.readContext']);
    assert.equal(home.length > 0, true);
    assert.equal(worker.refusals.length, 0);
  });

  test('deck.skills.install maps refusals to invalid_params and leaves the disk untouched', async () => {
    const root = await makeRoot('worker-refuse');
    const { worker, home, ws } = await mountInstalledApp(root);
    for (const input of [
      { skills: ['Not A Skill'], targetId: 'global-agents' },
      { skills: ['tdd'], targetId: 'nowhere' },
      { skills: ['tdd'], targetId: 'global-agents', overwrite: 'yes' as unknown as boolean },
      { skills: ['tdd'], targetId: 'global-agents', lang: 'fr' },
    ]) {
      await assert.rejects(call(worker, 'deck.skills.install', { ...input, cwd: ws }), (error: unknown) => hostErrorCode(error) === 'invalid_params');
    }
    const failed = (await call(worker, 'deck.skills.install', { skills: [UNKNOWN_SKILL], targetId: 'global-agents', cwd: ws })) as SkillsInstallResult;
    assert.equal(failed.ok, false);
    assert.deepEqual(await listTree(home), [], 'no file was written under the isolated home');
  });
});

describe('Agent-Skills-1 (AS-01..AS-06): global-shared sync matrix, managed symlinks, atomic migration & reserved guard', () => {
  test('AS-01/AS-02: 4-class Agent sync matrix creates relative POSIX symlinks, dedups Claude family, skips DSH/Hermes, and is idempotent', async () => {
    const root = await makeRoot('sync-matrix');
    const home = path.join(root, 'home');
    const installedAgents = ['claude', 'claude-agent-teams', 'antigravity', 'dsh', 'hermes'];

    const res = await installSkills(
      { skills: ['tdd', 'wayfinder'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents },
    );
    assert.equal(res.ok, true);
    assert.equal(res.targetDir, path.join(home, '.agents', 'skills'));
    assert.deepEqual(res.copiedSkills, ['tdd', 'wayfinder']);

    // Deduplication: claude + claude-agent-teams -> 1 claude entry; total 4 unique sync groups
    assert.deepEqual(
      res.syncedAgents?.map((a) => [a.agentId, a.strategy]),
      [
        ['claude', 'symlink'],
        ['antigravity', 'symlink'],
        ['dsh', 'reads-canonical'],
        ['hermes', 'manual-config'],
      ],
    );

    // Verify relative symlink targets on POSIX
    const claudeLink = path.join(home, '.claude', 'skills', 'tdd');
    const agyLink = path.join(home, '.gemini', 'config', 'skills', 'tdd');
    assert.equal((await fs.lstat(claudeLink)).isSymbolicLink(), true);
    assert.equal((await fs.lstat(agyLink)).isSymbolicLink(), true);
    if (process.platform !== 'win32') {
      assert.equal(await fs.readlink(claudeLink), '../../.agents/skills/tdd');
      assert.equal(await fs.readlink(agyLink), '../../../.agents/skills/tdd');
    }

    // DSH & Hermes directories were NEVER created or mutated
    await assert.rejects(fs.lstat(path.join(home, '.dsh')));
    await assert.rejects(fs.lstat(path.join(home, '.hermes')));

    // Manifest records projections
    const manifest = await readManagedManifest(path.join(home, '.agents', 'skills'));
    assert.deepEqual(manifest?.projections?.claude?.skills, ['tdd', 'wayfinder']);
    assert.deepEqual(manifest?.projections?.antigravity?.skills, ['tdd', 'wayfinder']);
    assert.equal(manifest?.projections?.claude?.mode, 'link');

    // Second run is 100% idempotent no-op
    const second = await installSkills(
      { skills: ['tdd', 'wayfinder'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents },
    );
    assert.equal(second.ok, true);
    assert.deepEqual(second.copiedSkills, []);
    assert.deepEqual(second.skippedSkills, ['tdd', 'wayfinder']);
    assert.deepEqual(second.syncedAgents?.find((a) => a.agentId === 'claude')?.linkedSkills, []);
    assert.deepEqual(second.syncedAgents?.find((a) => a.agentId === 'claude')?.skippedSkills, ['tdd', 'wayfinder']);

    // Follow-up single-skill sync must preserve existing projections (never shrink from 2 skills to 1)
    const subset = await installSkills(
      { skills: ['tdd'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents },
    );
    assert.equal(subset.ok, true);
    const manifestAfterSubset = await readManagedManifest(path.join(home, '.agents', 'skills'));
    assert.deepEqual(manifestAfterSubset?.projections?.claude?.skills, ['tdd', 'wayfinder']);
    assert.deepEqual(manifestAfterSubset?.projections?.antigravity?.skills, ['tdd', 'wayfinder']);
  });

  test('AS-03: managed symlinks resolve as ready (not symlink-blocked), while external/dangling symlinks stay symlink-blocked', async () => {
    const root = await makeRoot('managed-symlink');
    const home = path.join(root, 'home');
    await installSkills(
      { skills: ['tdd'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents: ['claude', 'antigravity'] },
    );

    // Managed symlink in ~/.claude/skills/tdd and ~/.gemini/config/skills/tdd -> status 'ready'!
    const claudeRows = (await listSkillStatuses({ ...optionsFor(root), agent: 'claude' })).skills;
    assert.equal(claudeRows.find((r) => r.name === 'tdd')?.status, 'ready');
    const agyRows = (await listSkillStatuses({ ...optionsFor(root), agent: 'antigravity' })).skills;
    assert.equal(agyRows.find((r) => r.name === 'tdd')?.status, 'ready');

    // External symlink (e.g. ego-browser-like external path) stays symlink-blocked and untouched
    const externalDir = path.join(root, 'external-skill');
    await putFile(root, 'external-skill/SKILL.md', '# external\n');
    await fs.symlink(externalDir, path.join(home, '.claude', 'skills', 'wizard'), 'dir');
    // Dangling symlink also stays symlink-blocked
    await fs.symlink(path.join(root, 'does-not-exist'), path.join(home, '.claude', 'skills', 'retro'), 'dir');

    const syncRes = await installSkills(
      { skills: ['wizard', 'retro'], targetId: 'global-shared', lang: 'en', overwrite: true },
      { ...optionsFor(root), installedAgents: ['claude'] },
    );
    assert.deepEqual(syncRes.syncedAgents?.[0]?.symlinkBlockedSkills.sort(), ['retro', 'wizard']);
    assert.equal(await fs.readlink(path.join(home, '.claude', 'skills', 'wizard')), externalDir);
  });

  test('AS-04: atomic migration backs up unmodified legacy copies to .matt-deck-backups, preserves local edits as conflict, rolls back on failure, and refuses EXDEV', async () => {
    const root = await makeRoot('migration');
    const home = path.join(root, 'home');

    // Seed legacy ~/.claude/skills/ with 2 unmodified skills + 1 locally edited skill (no manifest)
    await installSkills({ skills: ['tdd', 'wizard', 'retro'], targetId: 'global-claude', lang: 'en' }, optionsFor(root));
    await fs.rm(path.join(home, '.claude', 'skills', MANAGED_MANIFEST_FILE));
    await fs.appendFile(path.join(home, '.claude', 'skills', 'retro', 'SKILL.md'), '\n<!-- user edit -->\n', 'utf8');

    // 1. Fault injection: migration backup fails before symlink -> original real dir is rolled back intact
    const rollbackRes = await installSkills(
      { skills: ['tdd'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents: ['claude'], faultInjection: { failAfterMigrationBackup: true } },
    );
    assert.equal(rollbackRes.ok, false);
    const rolledBackStat = await fs.lstat(path.join(home, '.claude', 'skills', 'tdd'));
    assert.equal(rolledBackStat.isDirectory() && !rolledBackStat.isSymbolicLink(), true, 'original real dir must be restored on rollback');

    // 2. EXDEV refusal: original real dir stays intact
    const exdevRes = await installSkills(
      { skills: ['wizard'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents: ['claude'], faultInjection: { failMigrationWithExdev: true } },
    );
    assert.equal(exdevRes.ok, false);
    assert.ok(exdevRes.failed.some((f) => f.reason.includes('EXDEV')));
    const exdevStat = await fs.lstat(path.join(home, '.claude', 'skills', 'wizard'));
    assert.equal(exdevStat.isDirectory() && !exdevStat.isSymbolicLink(), true);

    // 3. Normal migration: tdd & wizard backed up to ~/.agents/.matt-deck-backups/<ts>/ and replaced with symlinks; retro preserved as conflict!
    const migrated = await installSkills(
      { skills: ['tdd', 'wizard', 'retro'], targetId: 'global-shared', lang: 'en' },
      { ...optionsFor(root), installedAgents: ['claude', 'antigravity'] },
    );
    assert.equal(migrated.ok, true);
    assert.ok(migrated.backupDir && migrated.backupDir.includes(MATT_DECK_BACKUPS_DIR));
    const claudeReport = migrated.syncedAgents?.find((a) => a.agentId === 'claude');
    assert.deepEqual(claudeReport?.migratedSkills.sort(), ['tdd', 'wizard']);
    assert.deepEqual(claudeReport?.conflictSkills, ['retro']);
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'tdd'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'retro'))).isSymbolicLink(), false);
    assert.ok((await fs.readFile(path.join(home, '.claude', 'skills', 'retro', 'SKILL.md'), 'utf8')).includes('user edit'));
    assert.equal((await fs.lstat(path.join(migrated.backupDir!, 'tdd', 'SKILL.md'))).isFile(), true);
    assert.equal((await fs.lstat(path.join(home, '.gemini', 'config', 'skills', 'tdd'))).isSymbolicLink(), true);

    // Post-migration global-shared list surfaces agent-level conflict cleanly instead of keeping it stuck in needsSync
    const postList = await listSkillStatuses({
      ...optionsFor(root),
      targetId: 'global-shared',
      installedAgents: ['claude', 'antigravity'],
    });
    const postTdd = postList.skills.find((s) => s.name === 'tdd');
    const postRetro = postList.skills.find((s) => s.name === 'retro');
    assert.equal(postTdd?.status, 'ready');
    assert.equal(postTdd?.needsSync, false);
    assert.equal(postRetro?.status, 'conflict');
    assert.equal(postRetro?.needsSync, false);
  });

  test('AS-05: hard-refuses all 11 Orca reserved skill names and never touches .orca-skill-*', async () => {
    const root = await makeRoot('reserved');
    const home = path.join(root, 'home');
    await putFile(root, 'home/.agents/.orca-skill-digests', 'untouched-digests\n');
    await putFile(root, 'home/.agents/.orca-skill-backups/keep.txt', 'untouched-backups\n');

    assert.equal(ORCA_RESERVED_SKILL_NAMES.size, 11);
    const res = await installSkills(
      { skills: [...ORCA_RESERVED_SKILL_NAMES], targetId: 'global-shared' },
      { ...optionsFor(root), installedAgents: ['claude', 'antigravity'] },
    );
    assert.equal(res.ok, false);
    assert.equal(res.failed.length, 11);
    assert.equal(res.copiedSkills.length, 0);
    assert.equal(await fs.readFile(path.join(home, '.agents', '.orca-skill-digests'), 'utf8'), 'untouched-digests\n');
    assert.equal(await fs.readFile(path.join(home, '.agents', '.orca-skill-backups', 'keep.txt'), 'utf8'), 'untouched-backups\n');
  });

  test('AS-06: per-target listSkillStatuses is never shadowed by ~/.claude/skills and flags pending agent syncs', async () => {
    const root = await makeRoot('per-target');
    const cwd = path.join(root, 'repo');
    await fs.mkdir(cwd, { recursive: true });
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');

    // Fill legacy ~/.claude/skills with all 27 real dirs
    await installSkills({ skills: allNames, targetId: 'global-claude', lang: 'en' }, optionsFor(root));

    // Workspace target sees all 27 as missing (NOT masked by ~/.claude/skills!)
    const wsList = await listSkillStatuses({ cwd, ...optionsFor(root), targetId: 'workspace-agents' });
    assert.equal(wsList.skills.filter((s) => s.status === 'missing').length, 27);

    // global-shared sees all 27 missing in canonical root AND needsSync=true for claude & antigravity
    const sharedList = await listSkillStatuses({
      cwd,
      ...optionsFor(root),
      targetId: 'global-shared',
      installedAgents: ['claude', 'antigravity'],
    });
    assert.equal(sharedList.skills.filter((s) => s.status === 'missing').length, 27);
    assert.equal(sharedList.skills.filter((s) => s.needsSync === true).length, 27);

    // Workspace install NEVER creates cross-directory symlinks
    const wsInstall = await installSkills({ skills: ['tdd'], targetId: 'workspace-agents', cwd }, optionsFor(root));
    assert.equal(wsInstall.ok, true);
    assert.equal(wsInstall.syncedAgents, undefined);
    await assert.rejects(fs.lstat(path.join(cwd, '.claude', 'skills', 'tdd')));
  });

  test('DSH read-only shadow detection & Hermes manual-config readiness report', async () => {
    const root = await makeRoot('special-agents');
    const home = path.join(root, 'home');
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');
    await installSkills({ skills: allNames, targetId: 'global-shared', lang: 'en' }, { ...optionsFor(root), installedAgents: ['dsh', 'hermes'] });

    // Seed a legacy DSH shadow copy
    await putFile(root, 'home/.dsh/skills/tdd/SKILL.md', '# old dsh copy\n');
    const dshReadiness = await inspectAgentSkillReadiness({ ...optionsFor(root), agent: 'dsh' });
    assert.equal(dshReadiness.strategy, 'reads-canonical');
    assert.equal(dshReadiness.status, 'shadowed');
    assert.ok(dshReadiness.shadowedPaths?.some((p) => p.endsWith(path.join('.dsh', 'skills', 'tdd'))));

    // Hermes returns manual-config with config snippet and untouched ~/.hermes
    const hermesReadiness = await inspectAgentSkillReadiness({ ...optionsFor(root), agent: 'hermes' });
    assert.equal(hermesReadiness.strategy, 'manual-config');
    assert.equal(hermesReadiness.status, 'manual-config');
    assert.equal(hermesReadiness.hermesConfigState, 'not-configured');
    assert.equal(hermesReadiness.canonicalReadyCount, 27);
    assert.ok(hermesReadiness.configSnippet?.includes('external_dirs'));
    await assert.rejects(fs.lstat(path.join(home, '.hermes')));
  });
});

describe('FS-18: auto silent Skill Projection, single SkillLang truth & Hermes external_dirs parser', () => {
  test('ensureAgentSkillProjection skips remote & empty canonical, auto-links missing symlinks, preserves conflicts/unmanaged, and serializes concurrent groupKey calls', async () => {
    const root = await makeRoot('auto-projection');
    const home = path.join(root, 'home');

    // 1. Remote workspace -> skipped-remote without touching disk
    const remoteRes = await ensureAgentSkillProjection({
      ...optionsFor(root),
      agent: 'antigravity',
      isRemoteWorkspace: true,
    });
    assert.equal(remoteRes.status, 'skipped-remote');
    assert.equal(remoteRes.linkedCount, 0);

    // 2. Empty canonical root -> skipped-empty-canonical (never fresh-installs)
    const emptyRes = await ensureAgentSkillProjection({
      ...optionsFor(root),
      agent: 'antigravity',
    });
    assert.equal(emptyRes.status, 'skipped-empty-canonical');
    await assert.rejects(fs.lstat(path.join(home, '.gemini', 'config', 'skills')));

    // 3. Populate canonical root with 3 skills (no antigravity projection yet)
    await installSkills(
      { skills: ['tdd', 'wayfinder', 'grilling'], targetId: 'global-shared', lang: 'en', syncAgents: ['dsh'] },
      optionsFor(root),
    );
    // Pre-seed a real-dir conflict on `wayfinder` and an unmanaged symlink on `grilling` under antigravity
    await putFile(root, 'home/.gemini/config/skills/wayfinder/SKILL.md', '# user custom real dir\n');
    const externalDir = path.join(root, 'external-skill');
    await fs.mkdir(externalDir, { recursive: true });
    await fs.writeFile(path.join(externalDir, 'SKILL.md'), '# external\n', 'utf8');
    await fs.symlink(externalDir, path.join(home, '.gemini', 'config', 'skills', 'grilling'), 'dir');

    const projRes = await ensureAgentSkillProjection({
      ...optionsFor(root),
      agent: 'antigravity',
    });
    assert.equal(projRes.status, 'symlink-blocked');
    assert.equal(projRes.linkedCount, 1, 'tdd should be auto-linked');
    assert.equal(projRes.conflictCount, 1, 'wayfinder real-dir must be preserved untouched');
    assert.equal(projRes.symlinkBlockedCount, 1, 'grilling unmanaged symlink must be preserved untouched');
    assert.equal((await fs.lstat(path.join(home, '.gemini', 'config', 'skills', 'tdd'))).isSymbolicLink(), true);
    assert.equal(
      await fs.readFile(path.join(home, '.gemini', 'config', 'skills', 'wayfinder', 'SKILL.md'), 'utf8'),
      '# user custom real dir\n',
    );
    assert.equal(
      await fs.realpath(path.join(home, '.gemini', 'config', 'skills', 'grilling')),
      await fs.realpath(externalDir),
    );

    // 4. Concurrent single-flight mutex safety for claude + claude-agent-teams (same groupKey 'claude')
    const [r1, r2, r3] = await Promise.all([
      ensureAgentSkillProjection({ ...optionsFor(root), agent: 'claude' }),
      ensureAgentSkillProjection({ ...optionsFor(root), agent: 'claude-agent-teams' }),
      ensureAgentSkillProjection({ ...optionsFor(root), agent: 'claude' }),
    ]);
    const totalLinked = r1.linkedCount + r2.linkedCount + r3.linkedCount;
    assert.equal(totalLinked, 3, 'concurrent calls on shared groupKey must serialize cleanly without race errors');
    assert.ok([r1, r2, r3].every((r) => r.status === 'projected' || r.status === 'up-to-date'));

    // 5. Hermes & DSH: zero disk writes
    const hermesRes = await ensureAgentSkillProjection({ ...optionsFor(root), agent: 'hermes' });
    assert.equal(hermesRes.status, 'manual-config');
    assert.equal(hermesRes.hermesConfigState, 'not-configured');
    await assert.rejects(fs.lstat(path.join(home, '.hermes')));

    await putFile(root, 'home/.dsh/skills/tdd/SKILL.md', '# old dsh\n');
    const dshRes = await ensureAgentSkillProjection({ ...optionsFor(root), agent: 'dsh' });
    assert.equal(dshRes.status, 'shadowed');
    assert.equal(dshRes.shadowedCount, 1);
  });

  test('resolveEffectiveSkillLang enforces explicit > pref > manifest > en and keeps evaluationLang undefined when unspecified', () => {
    assert.deepEqual(
      resolveEffectiveSkillLang({ explicitLang: 'zh', prefs: { [SKILL_LANG_PREF_KEY]: 'en' }, manifestLang: 'en' }),
      { effectiveLang: 'zh', evaluationLang: 'zh', source: 'explicit' },
    );
    assert.deepEqual(
      resolveEffectiveSkillLang({ prefs: { [SKILL_LANG_PREF_KEY]: 'zh' }, manifestLang: 'en' }),
      { effectiveLang: 'zh', evaluationLang: 'zh', source: 'pref' },
    );
    assert.deepEqual(
      resolveEffectiveSkillLang({ prefs: {}, manifestLang: 'zh' }),
      { effectiveLang: 'zh', evaluationLang: undefined, source: 'manifest' },
    );
    assert.deepEqual(
      resolveEffectiveSkillLang({ prefs: {}, manifestLang: undefined }),
      { effectiveLang: 'en', evaluationLang: undefined, source: 'default' },
    );
  });

  test('inspectHermesExternalDirsConfig parses block & flow YAML, comments, ~/$HOME, unreadable, and classifyAgentSkillReadinessStatus aligns all states', async () => {
    const root = await makeRoot('hermes-config');
    const home = path.join(root, 'home');
    await fs.mkdir(path.join(home, '.agents', 'skills'), { recursive: true });

    // Missing config.yaml -> not-configured
    assert.equal((await inspectHermesExternalDirsConfig(home)).state, 'not-configured');

    // Commented out line must NOT count as configured
    await putFile(root, 'home/.hermes/config.yaml', 'skills:\n  external_dirs:\n    # - ~/.agents/skills\n    - /other/path\n');
    assert.equal((await inspectHermesExternalDirsConfig(home)).state, 'not-configured');

    // Flow array with $HOME expansion -> configured
    await putFile(root, 'home/.hermes/config.yaml', 'skills:\n  external_dirs: ["/other", "$HOME/.agents/skills"] # trailing\n');
    assert.equal((await inspectHermesExternalDirsConfig(home)).state, 'configured');

    // Block list with ~ expansion -> configured
    await putFile(root, 'home/.hermes/config.yaml', 'skills:\n  external_dirs:\n    - ~/.agents/skills\n');
    assert.equal((await inspectHermesExternalDirsConfig(home)).state, 'configured');

    // Unreadable (directory at config.yaml path) -> unreadable
    await fs.rm(path.join(home, '.hermes', 'config.yaml'));
    await fs.mkdir(path.join(home, '.hermes', 'config.yaml'), { recursive: true });
    assert.equal((await inspectHermesExternalDirsConfig(home)).state, 'unreadable');

    // classifyAgentSkillReadinessStatus matrix
    assert.equal(
      classifyAgentSkillReadinessStatus({
        strategy: 'manual-config',
        dirExists: false,
        totalCount: 27,
        readyCount: 27,
        missingCount: 0,
        outdatedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
        shadowedCount: 0,
        hermesConfigState: 'configured',
      }),
      'ready',
    );
    assert.equal(
      classifyAgentSkillReadinessStatus({
        strategy: 'manual-config',
        dirExists: false,
        totalCount: 27,
        readyCount: 20,
        missingCount: 7,
        outdatedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
        shadowedCount: 0,
        hermesConfigState: 'configured',
      }),
      'needs-sync',
    );
    assert.equal(
      classifyAgentSkillReadinessStatus({
        strategy: 'manual-config',
        dirExists: false,
        totalCount: 27,
        readyCount: 0,
        missingCount: 27,
        outdatedCount: 0,
        conflictCount: 0,
        symlinkBlockedCount: 0,
        shadowedCount: 0,
        hermesConfigState: 'not-configured',
      }),
      'manual-config',
    );
  });
});
