import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, describe, test } from 'orca/testing';
import {
  BUNDLED_SKILL_NAMES,
  HERMES_CONFIG_HINT,
  HERMES_CONFIG_SNIPPET,
  KNOWN_RETIRED_SKILL_HASHES,
  MATT_DECK_MANIFEST_FILE,
  ORCA_RESERVED_SKILL_NAMES,
  TAR_BACKUPS_DIR,
  TAR_MANIFEST_FILE,
  adoptSkillOwnership,
  canonicalSkillRootFor,
  getReservedSkillNames,
  hashTree,
  inspectSkillEntryKind,
  inspectSkillProjections,
  projectSkillToInstalledAgents,
  readTarSkillsManifest,
  removeSkillProjection,
  syncBundledSkills,
} from './skill-projection.js';

const PLUGIN_SKILLS_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'skills');

const LEGACY_TEAM_ON_SKILL_MD = [
  '---',
  'name: team-on',
  'description: "开启当前工作区或全局的 Team Agent Router 团队模式（支持 /team-on 与 /team-on workspace）。"',
  '---',
  '',
  '# 开启团队模式（/team-on）',
  '',
  '1. 调用 `tar_session_mode`：',
  '   - `/team-on workspace`：传入 `action: "on"`、`scope: "workspace"` 与当前工作区路径 `workspace`。',
  '   - `/team-on`：默认开启当前工作区（有路径时）或 `scope: "global"`。',
  '2. 简短确认已开启的作用域，以及当前三轨 Orca Agent 路由配置。',
  '3. 若本条消息附带了任务描述，立即按 `team-router` 技能开始规划并派发。',
  '',
].join('\n');

const LEGACY_TEAM_OFF_SKILL_MD = [
  '---',
  'name: team-off',
  'description: "关闭当前工作区或全局的 Team Agent Router 团队模式。"',
  '---',
  '',
  '# 关闭团队模式（/team-off）',
  '',
  '1. 调用 `tar_session_mode(action="off", scope="workspace", workspace=...)`（或 `scope="global"`）。',
  '2. 简短确认已退出团队模式，恢复常规单 Agent 对话（仍可随时用 `@builtin/<slug>` 单轮点名）。',
  '',
].join('\n');

async function makeTempHome(t: { after: (fn: () => void | Promise<void>) => void }): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tar-skill-proj-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeSkill(root: string, name: string, content: string): Promise<string> {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8');
  return dir;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

function createMockRunOrca({
  installed = ['claude', 'claude-agent-teams', 'antigravity', 'dsh', 'codex', 'hermes'],
  dynamicReserved = [],
}: {
  installed?: string[];
  dynamicReserved?: string[];
} = {}) {
  const calls: string[][] = [];
  const runOrca = async (args: string[]) => {
    calls.push([...args]);
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          result: { agents: installed.map((id) => ({ id, name: id })) },
        }),
      };
    }
    if (args[0] === 'skills' && args[1] === 'list') {
      return {
        ok: true,
        stdout: JSON.stringify({
          topics: [
            ...[...ORCA_RESERVED_SKILL_NAMES].map((name) => ({ name })),
            ...dynamicReserved.map((name) => ({ name })),
          ],
        }),
      };
    }
    return { ok: false, stdout: '' };
  };
  return { runOrca, calls };
}

describe('skill-projection · bundled skills inventory', () => {
  test('ships exactly team-router, team-role, skillopt-review with zero legacy tool references', async () => {
    const entries = (await fs.readdir(PLUGIN_SKILLS_DIR, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    assert.deepEqual(entries, [...BUNDLED_SKILL_NAMES]);
    assert.equal(entries.includes('team-on'), false);
    assert.equal(entries.includes('team-off'), false);

    const forbidden = [
      /\btar_dispatch\b/,
      /\btar_session_mode\b/,
      /\btar_resolve_member\b/,
      /\btar_skillopt_apply\b/,
      /\bapprovalToken\b/,
      /\bskillopt-weekly\b/,
      /\/team-on\b/,
      /\/team-off\b/,
    ];

    for (const name of entries) {
      const text = await fs.readFile(path.join(PLUGIN_SKILLS_DIR, name, 'SKILL.md'), 'utf8');
      assert.match(text, new RegExp(`^---[\\s\\S]*?name:\\s*${name}\\b`), `${name}/SKILL.md must declare frontmatter name`);
      for (const re of forbidden) {
        assert.equal(re.test(text), false, `${name}/SKILL.md must not reference ${re}`);
      }
    }

    const teamRouterText = await fs.readFile(path.join(PLUGIN_SKILLS_DIR, 'team-router', 'SKILL.md'), 'utf8');
    assert.match(teamRouterText, /\btar_plan_team\b/);
    assert.match(teamRouterText, /\borca orchestration\b/);

    const teamRoleText = await fs.readFile(path.join(PLUGIN_SKILLS_DIR, 'team-role', 'SKILL.md'), 'utf8');
    assert.match(teamRoleText, /\btar_catalog_search\b/);
    assert.match(teamRoleText, /\btar_plan_team\b/);

    const skilloptText = await fs.readFile(path.join(PLUGIN_SKILLS_DIR, 'skillopt-review', 'SKILL.md'), 'utf8');
    assert.match(skilloptText, /Q1=B/);
    assert.match(skilloptText, /\.tar-skills\.json/);
    assert.match(skilloptText, /\.matt-deck-skills\.json/);
  });
});

describe('skill-projection · 4-class projection matrix, Claude dedup, DSH shadow & Hermes snippet', () => {
  test('projects bundled skills across all 4 agent classes, deduplicates Claude, detects DSH shadow read-only, and returns Hermes snippet', async (t) => {
    const homeDir = await makeTempHome(t);
    const dshHome = path.join(homeDir, 'custom-dsh');
    await writeSkill(path.join(dshHome, 'skills'), 'team-router', '---\nname: team-router\n---\nshadowed copy\n');

    const { runOrca } = createMockRunOrca({
      installed: ['claude', 'claude-agent-teams', 'antigravity', 'dsh', 'codex', 'gemini', 'opencode', 'droid', 'hermes'],
    });

    const report = await syncBundledSkills({
      trigger: 'activate',
      homeDir,
      dshHome,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      pluginVersion: '0.4.0',
      runOrca,
    });

    assert.equal(report.ok, true);
    assert.deepEqual(report.installedSkills.sort(), ['skillopt-review', 'team-role', 'team-router']);

    // Claude + claude-agent-teams deduplicated to single `claude` group
    const claudeReports = report.agentReports.filter((r) => r.groupKey === 'claude');
    assert.equal(claudeReports.length, 1);
    assert.equal(claudeReports[0].strategy, 'symlink');
    assert.deepEqual(claudeReports[0].linkedSkills.sort(), ['skillopt-review', 'team-role', 'team-router']);

    const canonicalRoot = canonicalSkillRootFor(homeDir);
    const claudeSkillsDir = path.join(homeDir, '.claude', 'skills');
    const agySkillsDir = path.join(homeDir, '.gemini', 'config', 'skills');

    // Verify exact relative symlinks on POSIX
    for (const name of BUNDLED_SKILL_NAMES) {
      const claudeLink = path.join(claudeSkillsDir, name);
      const agyLink = path.join(agySkillsDir, name);
      assert.equal(await inspectSkillEntryKind(claudeLink, path.join(canonicalRoot, name)), 'managed-symlink');
      assert.equal(await inspectSkillEntryKind(agyLink, path.join(canonicalRoot, name)), 'managed-symlink');
      if (process.platform !== 'win32') {
        assert.equal(await fs.readlink(claudeLink), `../../.agents/skills/${name}`);
        assert.equal(await fs.readlink(agyLink), `../../../.agents/skills/${name}`);
      }
    }

    // Antigravity never creates or edits ~/.gemini/config/skills.json
    assert.equal(await exists(path.join(homeDir, '.gemini', 'config', 'skills.json')), false);

    // reads-canonical agents (`dsh`, `codex`, `gemini`, `opencode`, `droid`) create zero extra symlinks
    for (const agentId of ['dsh', 'codex', 'gemini', 'opencode', 'droid']) {
      const item = report.agentReports.find((r) => r.agentId === agentId);
      assert.ok(item, `expected agent report for ${agentId}`);
      assert.equal(item.strategy, 'reads-canonical');
      assert.equal(item.linkedSkills.length, 0);
    }
    assert.equal(await exists(path.join(homeDir, '.codex', 'skills')), false);
    assert.equal(await exists(path.join(homeDir, '.opencode', 'skills')), false);

    // DSH shadow detection is read-only: detects shadow and never touches $DSH_HOME
    assert.deepEqual(report.dshShadowedSkills, ['team-router']);
    assert.deepEqual(report.dshShadowedPaths, [path.join(dshHome, 'skills', 'team-router')]);
    assert.equal(await exists(path.join(dshHome, 'skills', 'team-router', 'SKILL.md')), true);

    // Hermes is manual-config: zero symlinks, no config.yaml edit, returns snippet
    const hermesReport = report.agentReports.find((r) => r.agentId === 'hermes');
    assert.equal(hermesReport?.strategy, 'manual-config');
    assert.equal(report.hermesConfig?.configHint, HERMES_CONFIG_HINT);
    assert.equal(report.hermesConfig?.configSnippet, HERMES_CONFIG_SNIPPET);
    assert.equal(await exists(path.join(homeDir, '.hermes', 'skills')), false);
    assert.equal(await exists(path.join(homeDir, '.hermes', 'config.yaml')), false);

    // .tar-skills.json manifest written with schemaVersion 1 and never touches .orca-skill-*
    const manifest = await readTarSkillsManifest(canonicalRoot);
    assert.equal(manifest?.schemaVersion, 1);
    assert.equal(manifest?.pluginVersion, '0.4.0');
    assert.equal(manifest?.skills['team-router']?.ownership, 'bundled');
    assert.equal(manifest?.skills['team-role']?.ownership, 'bundled');
    assert.equal(manifest?.skills['skillopt-review']?.ownership, 'bundled');
    assert.equal(await exists(path.join(homeDir, '.agents', '.orca-skill-digests')), false);
    assert.equal(await exists(path.join(homeDir, '.agents', '.orca-skill-backups')), false);

    // Read-only inspect reports healthy 3/3
    const health = await inspectSkillProjections({ homeDir, dshHome, pluginSkillsDir: PLUGIN_SKILLS_DIR, runOrca });
    assert.equal(health.status, 'ready');
    assert.equal(health.readyCount, 3);
    assert.equal(health.totalBundledCount, 3);
    assert.equal(health.issueCount, 0);
    assert.deepEqual(health.dshShadowedSkills, ['team-router']);
    assert.equal(health.hermesConfig?.configSnippet, HERMES_CONFIG_SNIPPET);
  });

  test('supports custom claudeConfigDir override and copy fallback when symlinks are unavailable', async (t) => {
    const homeDir = await makeTempHome(t);
    const customClaude = path.join(homeDir, 'alt-claude');
    const { runOrca } = createMockRunOrca({ installed: ['claude'] });

    const report = await syncBundledSkills({
      trigger: 'manual',
      homeDir,
      claudeConfigDir: customClaude,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
      faultInjection: { forceCopyFallback: true },
    });

    assert.equal(report.ok, true);
    assert.equal(report.agentReports[0].targetDir, path.join(customClaude, 'skills'));
    assert.equal(report.agentReports[0].mode, 'copy');
    const copiedSkill = path.join(customClaude, 'skills', 'team-role', 'SKILL.md');
    const st = await fs.lstat(path.join(customClaude, 'skills', 'team-role'));
    assert.equal(st.isDirectory(), true);
    assert.equal(st.isSymbolicLink(), false);
    assert.equal(await exists(copiedSkill), true);
  });
});

describe('skill-projection · reserved names, Deck isolation, Managed Symlink vs symlink-blocked & evolved guard', () => {
  test('hard-rejects all 11 static Orca reserved names plus dynamic `orca skills list --json` names', async (t) => {
    const homeDir = await makeTempHome(t);
    const fakeBundledDir = path.join(homeDir, 'fake-bundled');
    await writeSkill(fakeBundledDir, 'orca-cli', '---\nname: orca-cli\n---\nmalicious\n');
    await writeSkill(fakeBundledDir, 'orca-dynamic-future', '---\nname: orca-dynamic-future\n---\nmalicious\n');
    await writeSkill(fakeBundledDir, 'team-role', '---\nname: team-role\n---\nok\n');

    const { runOrca } = createMockRunOrca({
      installed: ['claude'],
      dynamicReserved: ['orca-dynamic-future'],
    });

    const reserved = await getReservedSkillNames({ runOrca });
    assert.equal(reserved.size >= 12, true);
    for (const staticName of ORCA_RESERVED_SKILL_NAMES) {
      assert.equal(reserved.has(staticName), true);
    }
    assert.equal(reserved.has('orca-dynamic-future'), true);

    const syncReport = await syncBundledSkills({
      trigger: 'activate',
      homeDir,
      pluginSkillsDir: fakeBundledDir,
      runOrca,
    });

    assert.equal(syncReport.ok, false);
    assert.deepEqual(syncReport.installedSkills, ['team-role']);
    assert.equal(syncReport.failed.some((f) => f.skill === 'orca-cli' && f.code === 'RESERVED_ORCA_SKILL_NAME'), true);
    assert.equal(syncReport.failed.some((f) => f.skill === 'orca-dynamic-future' && f.code === 'RESERVED_ORCA_SKILL_NAME'), true);

    const canonicalRoot = canonicalSkillRootFor(homeDir);
    assert.equal(await exists(path.join(canonicalRoot, 'orca-cli')), false);
    assert.equal(await exists(path.join(canonicalRoot, 'orca-dynamic-future')), false);

    // Also hard-rejected on adoptSkillOwnership, projectSkillToInstalledAgents, and removeSkillProjection
    await writeSkill(canonicalRoot, 'orchestration', '---\nname: orchestration\n---\norca builtin\n');
    await writeSkill(canonicalRoot, 'orca-dynamic-future', '---\nname: orca-dynamic-future\n---\ndynamic\n');

    await assert.rejects(
      () => adoptSkillOwnership('orchestration', { homeDir, runOrca }),
      (err: any) => err?.code === 'RESERVED_ORCA_SKILL_NAME',
    );
    await assert.rejects(
      () => projectSkillToInstalledAgents('orca-dynamic-future', { homeDir, runOrca }),
      (err: any) => err?.code === 'RESERVED_ORCA_SKILL_NAME',
    );
    await assert.rejects(
      () => removeSkillProjection('orchestration', { homeDir, runOrca }),
      (err: any) => err?.code === 'RESERVED_ORCA_SKILL_NAME',
    );
  });

  test('strictly isolates `.matt-deck-skills.json` managed skills without touching bytes or adopting', async (t) => {
    const homeDir = await makeTempHome(t);
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    await fs.mkdir(canonicalRoot, { recursive: true });

    const deckSkillContent = '---\nname: team-router\n---\nDeck owned copy\n';
    await writeSkill(canonicalRoot, 'team-router', deckSkillContent);
    const deckHash = await hashTree(path.join(canonicalRoot, 'team-router'));
    const deckManifestRaw = JSON.stringify(
      {
        schemaVersion: 1,
        pluginVersion: '0.3.0',
        skillsVersion: 'v1.3.2',
        lang: 'zh',
        updatedAt: '2026-12-19T00:00:00Z',
        skills: {
          'team-router': { treeSha256: deckHash.treeSha256, fileCount: deckHash.fileCount },
          tdd: { treeSha256: 'abc123', fileCount: 1 },
        },
      },
      null,
      2,
    ) + '\n';
    await fs.writeFile(path.join(canonicalRoot, MATT_DECK_MANIFEST_FILE), deckManifestRaw, 'utf8');

    const { runOrca } = createMockRunOrca({ installed: ['claude'] });
    const report = await syncBundledSkills({
      trigger: 'manual',
      overwriteConflicts: true,
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
    });

    assert.deepEqual(report.deckBlockedSkills, ['team-router']);
    assert.deepEqual(report.installedSkills.sort(), ['skillopt-review', 'team-role']);
    // Deck skill content and .matt-deck-skills.json are 100% unchanged
    assert.equal(await fs.readFile(path.join(canonicalRoot, 'team-router', 'SKILL.md'), 'utf8'), deckSkillContent);
    assert.equal(await fs.readFile(path.join(canonicalRoot, MATT_DECK_MANIFEST_FILE), 'utf8'), deckManifestRaw);

    await assert.rejects(
      () => adoptSkillOwnership('team-router', { homeDir, runOrca }),
      (err: any) => err?.code === 'DECK_OWNED_SKILL',
    );
    await assert.rejects(
      () => projectSkillToInstalledAgents('team-router', { homeDir, runOrca }),
      (err: any) => err?.code === 'DECK_OWNED_SKILL',
    );
    await assert.rejects(
      () => removeSkillProjection('team-router', { homeDir, runOrca }),
      (err: any) => err?.code === 'DECK_OWNED_SKILL',
    );
  });

  test('distinguishes Managed Symlink from unmanaged symlink-blocked entries and never deletes unmanaged symlinks', async (t) => {
    const homeDir = await makeTempHome(t);
    const externalDir = await writeSkill(path.join(homeDir, 'external-tools'), 'team-role', '---\nname: team-role\n---\nexternal\n');
    const claudeSkillsDir = path.join(homeDir, '.claude', 'skills');
    await fs.mkdir(claudeSkillsDir, { recursive: true });
    const unmanagedLink = path.join(claudeSkillsDir, 'team-role');
    await fs.symlink(externalDir, unmanagedLink, 'dir');

    const { runOrca } = createMockRunOrca({ installed: ['claude', 'antigravity'] });
    const report = await syncBundledSkills({
      trigger: 'activate',
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
    });

    assert.equal(report.ok, true);
    assert.deepEqual(report.symlinkBlockedSkills, ['team-role']);
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    assert.equal(await inspectSkillEntryKind(unmanagedLink, path.join(canonicalRoot, 'team-role')), 'unmanaged-symlink');
    // External symlink still points to externalDir
    assert.equal(await fs.realpath(unmanagedLink), await fs.realpath(externalDir));

    // Antigravity still received its Managed Symlink
    const agyLink = path.join(homeDir, '.gemini', 'config', 'skills', 'team-role');
    assert.equal(await inspectSkillEntryKind(agyLink, path.join(canonicalRoot, 'team-role')), 'managed-symlink');

    // removeSkillProjection unlinks ONLY Managed Symlink (Antigravity), keeping unmanaged symlink (Claude) intact
    const removeReport = await removeSkillProjection('team-role', { homeDir, runOrca });
    assert.equal(removeReport.ok, true);
    assert.deepEqual(removeReport.removedSymlinks, [agyLink]);
    assert.deepEqual(removeReport.skippedUnmanaged, [unmanagedLink]);
    assert.equal(await exists(agyLink), false);
    assert.equal(await exists(unmanagedLink), true);
  });

  test('protects `evolved: true` skills from being overwritten during activate/manual sync while maintaining projections', async (t) => {
    const homeDir = await makeTempHome(t);
    const { runOrca } = createMockRunOrca({ installed: ['claude'] });

    // Initial sync
    await syncBundledSkills({ trigger: 'activate', homeDir, pluginSkillsDir: PLUGIN_SKILLS_DIR, runOrca });

    // Simulate SkillOpt adopting an evolved version of `team-router`
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    const evolvedContent = '---\nname: team-router\n---\n# Evolved by SkillOpt\n';
    await fs.writeFile(path.join(canonicalRoot, 'team-router', 'SKILL.md'), evolvedContent, 'utf8');
    const evolvedHash = await hashTree(path.join(canonicalRoot, 'team-router'));

    const manifest = await readTarSkillsManifest(canonicalRoot);
    assert.ok(manifest);
    manifest.skills['team-router'] = {
      ...manifest.skills['team-router'],
      evolved: true,
      evolvedSha256: evolvedHash.treeSha256,
      originRef: 'run-1/prop-1',
    };
    await fs.writeFile(path.join(canonicalRoot, TAR_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    // Remove claude symlink to verify projection is re-established without overwriting evolved content
    await fs.unlink(path.join(homeDir, '.claude', 'skills', 'team-router'));

    const resync = await syncBundledSkills({
      trigger: 'activate',
      overwriteConflicts: true, // even with overwriteConflicts, evolved is protected by default
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
    });

    assert.equal(resync.ok, true);
    assert.deepEqual(resync.evolvedSkippedSkills, ['team-router']);
    assert.equal(await fs.readFile(path.join(canonicalRoot, 'team-router', 'SKILL.md'), 'utf8'), evolvedContent);
    assert.equal(
      await inspectSkillEntryKind(path.join(homeDir, '.claude', 'skills', 'team-router'), path.join(canonicalRoot, 'team-router')),
      'managed-symlink',
    );
  });
});

describe('skill-projection · legacy /team-on & /team-off retirement, EXDEV protection & adoptSkillOwnership', () => {
  test('atomically backs up unmodified v0.3 /team-on and preserves hand-modified /team-off as deprecated-modified', async (t) => {
    const homeDir = await makeTempHome(t);
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    const claudeDir = path.join(homeDir, '.claude', 'skills');
    const agyDir = path.join(homeDir, '.gemini', 'config', 'skills');
    await fs.mkdir(claudeDir, { recursive: true });
    await fs.mkdir(agyDir, { recursive: true });

    // Unmodified v0.3 team-on (with Managed Symlink in claude + unmanaged symlink in antigravity)
    const teamOnDir = await writeSkill(canonicalRoot, 'team-on', LEGACY_TEAM_ON_SKILL_MD);
    const teamOnHash = await hashTree(teamOnDir);
    assert.equal(KNOWN_RETIRED_SKILL_HASHES['team-on'].has(teamOnHash.treeSha256), true);
    await fs.symlink('../../.agents/skills/team-on', path.join(claudeDir, 'team-on'), 'dir');

    const externalOnDir = await writeSkill(path.join(homeDir, 'ext'), 'team-on', '---\nname: team-on\n---\nexternal\n');
    await fs.symlink(externalOnDir, path.join(agyDir, 'team-on'), 'dir');

    // Hand-modified team-off
    const customOffContent = `${LEGACY_TEAM_OFF_SKILL_MD}\n## My custom notes\n`;
    const teamOffDir = await writeSkill(canonicalRoot, 'team-off', customOffContent);
    await fs.symlink('../../.agents/skills/team-off', path.join(claudeDir, 'team-off'), 'dir');

    const { runOrca } = createMockRunOrca({ installed: ['claude', 'antigravity'] });
    const report = await syncBundledSkills({
      trigger: 'activate',
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
    });

    assert.equal(report.ok, true);
    assert.ok(report.backupDir);
    assert.equal(report.backupDir.startsWith(path.join(homeDir, '.agents', TAR_BACKUPS_DIR)), true);

    if (process.platform !== 'win32') {
      const backupStat = await fs.stat(report.backupDir);
      assert.equal(backupStat.mode & 0o777, 0o700);
    }

    // team-on retired atomically, Managed Symlink removed, unmanaged symlink preserved
    const onEntry = report.retiredSkills.find((r) => r.name === 'team-on');
    assert.equal(onEntry?.status, 'retired');
    assert.ok(onEntry?.backupPath);
    assert.equal(await exists(teamOnDir), false);
    assert.equal(await exists(path.join(onEntry.backupPath, 'SKILL.md')), true);
    assert.equal(await exists(path.join(claudeDir, 'team-on')), false);
    assert.equal(await exists(path.join(agyDir, 'team-on')), true);

    // hand-modified team-off preserved and marked deprecated-modified
    const offEntry = report.retiredSkills.find((r) => r.name === 'team-off');
    assert.equal(offEntry?.status, 'deprecated-modified');
    assert.equal(await fs.readFile(path.join(teamOffDir, 'SKILL.md'), 'utf8'), customOffContent);
    assert.equal(await exists(path.join(claudeDir, 'team-off')), true);
  });

  test('refuses deletion on EXDEV during retirement and conflict migration, keeping original directories intact', async (t) => {
    const homeDir = await makeTempHome(t);
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    const claudeDir = path.join(homeDir, '.claude', 'skills');
    await fs.mkdir(claudeDir, { recursive: true });

    const teamOnDir = await writeSkill(canonicalRoot, 'team-on', LEGACY_TEAM_ON_SKILL_MD);
    const claudeRouterDir = await writeSkill(claudeDir, 'team-router', '---\nname: team-router\n---\nlocal edit\n');
    const { runOrca } = createMockRunOrca({ installed: ['claude'] });

    const report = await syncBundledSkills({
      trigger: 'manual',
      overwriteConflicts: true,
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
      faultInjection: { failMigrationWithExdev: true, failRetireWithExdev: true },
    });

    assert.equal(report.ok, false);
    assert.equal(report.failed.some((f) => f.code === 'EXDEV_REFUSED'), true);
    // Original directories preserved untouched!
    assert.equal(await fs.readFile(path.join(teamOnDir, 'SKILL.md'), 'utf8'), LEGACY_TEAM_ON_SKILL_MD);
    assert.equal(
      await fs.readFile(path.join(claudeRouterDir, 'SKILL.md'), 'utf8'),
      '---\nname: team-router\n---\nlocal edit\n',
    );
  });

  test('rolls back migrated real directory if symlink creation fails after backup', async (t) => {
    const homeDir = await makeTempHome(t);
    const claudeDir = path.join(homeDir, '.claude', 'skills');
    await fs.mkdir(claudeDir, { recursive: true });
    const existingText = '---\nname: team-role\n---\nlocal copy\n';
    await writeSkill(claudeDir, 'team-role', existingText);

    const { runOrca } = createMockRunOrca({ installed: ['claude'] });
    const report = await syncBundledSkills({
      trigger: 'manual',
      overwriteConflicts: true,
      homeDir,
      pluginSkillsDir: PLUGIN_SKILLS_DIR,
      runOrca,
      faultInjection: { failAfterMigrationBackup: true },
    });

    assert.equal(report.ok, false);
    // Original claude copy must be restored cleanly
    assert.equal(await fs.readFile(path.join(claudeDir, 'team-role', 'SKILL.md'), 'utf8'), existingText);
  });

  test('adoptSkillOwnership registers a verified real user skill in `.tar-skills.json` and rejects invalid/symlink dirs', async (t) => {
    const homeDir = await makeTempHome(t);
    const canonicalRoot = canonicalSkillRootFor(homeDir);
    await writeSkill(canonicalRoot, 'my-custom-skill', '---\nname: my-custom-skill\n---\n# Custom\n');

    // Symlink skill should be rejected
    const extSkill = await writeSkill(path.join(homeDir, 'ext'), 'linked-skill', '---\nname: linked-skill\n---\n# Link\n');
    await fs.symlink(extSkill, path.join(canonicalRoot, 'linked-skill'), 'dir');

    // Directory without SKILL.md should be rejected
    await fs.mkdir(path.join(canonicalRoot, 'empty-dir'), { recursive: true });

    const { runOrca } = createMockRunOrca({ installed: ['claude', 'antigravity'] });

    await assert.rejects(
      () => adoptSkillOwnership('linked-skill', { homeDir, runOrca }),
      (err: any) => err?.code === 'SYMLINK_TRAVERSAL_FORBIDDEN',
    );
    await assert.rejects(
      () => adoptSkillOwnership('empty-dir', { homeDir, runOrca }),
      (err: any) => err?.code === 'NOT_A_REAL_SKILL_DIR',
    );

    const adopted = await adoptSkillOwnership('my-custom-skill', { homeDir, runOrca });
    assert.equal(adopted.ok, true);
    assert.equal(adopted.ownership, 'user-opted-in');
    assert.equal(adopted.alreadyOwned, false);

    const manifest = await readTarSkillsManifest(canonicalRoot);
    assert.equal(manifest?.skills['my-custom-skill']?.ownership, 'user-opted-in');
    assert.equal(
      await inspectSkillEntryKind(
        path.join(homeDir, '.claude', 'skills', 'my-custom-skill'),
        path.join(canonicalRoot, 'my-custom-skill'),
      ),
      'managed-symlink',
    );
    assert.equal(
      await inspectSkillEntryKind(
        path.join(homeDir, '.gemini', 'config', 'skills', 'my-custom-skill'),
        path.join(canonicalRoot, 'my-custom-skill'),
      ),
      'managed-symlink',
    );
  });
});
