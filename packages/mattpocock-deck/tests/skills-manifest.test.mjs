// skills-manifest.mjs --verify / --import / --rehash, each test against its own fixture tree in a temp dir.
// Plain ESM + node:test, no TypeScript hook. Run: node --test packages/mattpocock-deck/tests/skills-manifest.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/skills-manifest.mjs', import.meta.url));
const SKILLS = ['ask-matt', 'grill-me', 'teach', 'wayfinder'];
const MANIFEST_KEYS = ['schemaVersion', 'upstreamRepo', 'version', 'updatedAt', 'expectedSkillCount', 'trees', 'combinedSha256'];

function write(base, rel, content) {
  const abs = path.join(base, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

function mkfifo(abs) {
  execFileSync('mkfifo', [abs]);
}

function remove(abs) {
  rmSync(abs, { recursive: true, force: true });
}

function copyTo(srcAbs, base, rel) {
  const abs = path.join(base, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  copyFileSync(srcAbs, abs);
}

function listRels(dir, base = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listRels(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return base ? out : out.sort();
}

// Second, independent implementation of the documented hash (Buffer.concat instead of streaming updates).
// Takes the file list in the order given, so a test can prove that the order matters.
function independentDigest(baseDir, rels = listRels(baseDir)) {
  const parts = [];
  for (const rel of rels) {
    parts.push(Buffer.from(rel, 'utf8'), Buffer.from([0]), readFileSync(path.join(baseDir, rel)), Buffer.from([0]));
  }
  return createHash('sha256').update(Buffer.concat(parts)).digest('hex');
}

function writeTs(tsPath, names) {
  const header = [
    "// 本文件用 const SKILLS_DATA 命名原始数组，再以 export const SKILLS 导出 (a comment that also spells the name)",
    'export type MattSkillImportance = \'core\' | \'common\' | \'rare\'',
    'type MattSkillEntry = { name: string; importance: MattSkillImportance }',
    '',
    'const SKILLS_DATA: MattSkillEntry[] = [',
  ];
  const rows = names.map((name) => `  { name: '${name}', importance: 'core' },   // 入口`);
  const footer = [']', 'export const SKILLS: MattSkillEntry[] = SKILLS_DATA', 'export const MATT_SKILL_PROBE_NAMES: string[] = SKILLS_DATA.map((s) => s.name)', ''];
  write(path.dirname(tsPath), path.basename(tsPath), `${[...header, ...rows, ...footer].join('\n')}\n`);
}

function buildFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'skills-manifest-'));
  t.after(() => remove(root));
  const pluginDir = path.join(root, 'plugins', 'mattpocock-deck');
  const packageDir = path.join(root, 'packages', 'mattpocock-deck');
  const en = path.join(pluginDir, 'skills');
  const zh = path.join(pluginDir, 'skills-zh');
  const tsPath = path.join(packageDir, 'src', 'shared', 'matt-skills.ts');
  const manifestPath = path.join(packageDir, 'skills-source.json');
  write(en, 'LICENSE', 'MIT\n');
  write(en, 'README.md', '# Matt Pocock skills\n');
  write(en, 'VERSION', 'v1.3.2\n');
  write(zh, 'GLOSSARY.md', '# 术语表\n');
  write(zh, 'README.md', '# 技能套件\n');
  for (const name of SKILLS) {
    write(en, `${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name}\n`);
    write(zh, `${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name}\n`);
  }
  write(en, 'teach/agents/openai.yaml', 'interface:\n  display_name: Teach\n');
  write(zh, 'teach/agents/openai.yaml', 'interface:\n  display_name: 教学\n');
  writeTs(tsPath, SKILLS);
  return {
    root,
    pluginDir,
    packageDir,
    en,
    zh,
    tsPath,
    manifestPath,
    run: (...args) => run(root, args),
    readManifest: () => JSON.parse(readFileSync(manifestPath, 'utf8')),
    rehash: (...args) => run(root, ['--rehash', ...args]),
  };
}

function run(root, args) {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
  assert.equal(result.error, undefined, `spawn failed: ${result.error}`);
  return result;
}

function lines(result) {
  return `${result.stdout}\n${result.stderr}`;
}

test('rehash writes a manifest whose hashes follow the documented definition', async (t) => {
  // Golden vector: sha256("a/c.txt\0CC\0b.txt\0B\0") computed with printf | shasum, independent of this code.
  const root = mkdtempSync(path.join(tmpdir(), 'skills-manifest-golden-'));
  t.after(() => remove(root));
  const tree = path.join(root, 'tree');
  write(tree, 'a/c.txt', 'CC');
  write(tree, 'b.txt', 'B');
  assert.equal(independentDigest(tree), 'fd729645bd881bcc0cb06c736171790033faf16b86904cf405cfd12e94fe60a9');

  const fx = buildFixture(t);
  const result = fx.rehash();
  assert.equal(result.status, 0, lines(result));
  assert.match(result.stdout, /^rehash ok: wrote packages\/mattpocock-deck\/skills-source\.json/m);

  const manifest = fx.readManifest();
  assert.deepEqual(Object.keys(manifest), MANIFEST_KEYS);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.upstreamRepo, 'https://github.com/mattpocock/skills');
  assert.equal(manifest.version, 'v1.3.2');
  assert.equal(manifest.updatedAt, new Date().toISOString().slice(0, 10));
  assert.equal(manifest.expectedSkillCount, SKILLS.length);
  assert.equal(manifest.trees.en.dir, 'plugins/mattpocock-deck/skills');
  assert.deepEqual(manifest.trees.en.metaFiles, ['LICENSE', 'README.md', 'VERSION']);
  assert.equal(manifest.trees.zh.dir, 'plugins/mattpocock-deck/skills-zh');
  assert.deepEqual(manifest.trees.zh.metaFiles, ['GLOSSARY.md', 'README.md']);
  assert.deepEqual(Object.keys(manifest.trees.en.skills), [...SKILLS].sort());

  // treeSha256: every file of the tree, meta files included, paths relative to the tree dir.
  assert.equal(manifest.trees.en.fileCount, 3 + SKILLS.length + 1);
  assert.equal(manifest.trees.zh.fileCount, 2 + SKILLS.length + 1);
  assert.equal(manifest.trees.en.treeSha256, independentDigest(fx.en));
  assert.equal(manifest.trees.zh.treeSha256, independentDigest(fx.zh));
  // per-skill sha256: only that skill directory, paths relative to the skill dir.
  assert.equal(manifest.trees.en.skills.teach.fileCount, 2);
  assert.equal(manifest.trees.en.skills.teach.sha256, independentDigest(path.join(fx.en, 'teach')));
  assert.equal(manifest.trees.zh.skills.teach.sha256, independentDigest(path.join(fx.zh, 'teach')));
  assert.notEqual(manifest.trees.en.skills.teach.sha256, manifest.trees.zh.skills.teach.sha256, 'zh content differs, so the hash must');
  assert.equal(manifest.trees.zh.skills.teach.fileCount, 2);
  assert.equal(manifest.trees.zh.skills['ask-matt'].fileCount, 1);
  // combinedSha256 = sha256("<en>\n<zh>\n").
  assert.equal(manifest.combinedSha256, createHash('sha256').update(`${manifest.trees.en.treeSha256}\n${manifest.trees.zh.treeSha256}\n`, 'utf8').digest('hex'));
  // Sorted order matters: the same bytes under a different path order would hash differently.
  assert.notEqual(manifest.trees.en.treeSha256, independentDigest(fx.en, [...listRels(fx.en)].reverse()));

  // Rehash is deterministic and prints the same summary the manifest holds.
  const again = fx.rehash();
  assert.equal(again.status, 0, lines(again));
  assert.deepEqual(fx.readManifest(), manifest);
});

test('verify passes on a good fixture', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const result = fx.run('--verify');
  assert.equal(result.status, 0, lines(result));
  assert.match(result.stdout, /^verify ok: packages\/mattpocock-deck\/skills-source\.json$/m);
  assert.match(result.stdout, /^  en: 8 files, 4 skills, treeSha256 [0-9a-f]{64}$/m);
  assert.match(result.stdout, /^  zh: 7 files, 4 skills, treeSha256 [0-9a-f]{64}$/m);
  assert.match(result.stdout, /^  combinedSha256 [0-9a-f]{64}$/m);
  assert.match(result.stdout, /^  version v1\.3\.2, expectedSkillCount 4$/m);
  assert.match(result.stdout, /matt-skills\.ts .*: 4 names, matches skills\//);
  assert.equal(result.stderr, '');
});

test('verify reports a missing skill directory', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  remove(path.join(fx.en, 'wayfinder'));
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^verify FAILED/m);
  assert.match(result.stdout, /^  missing  en\/wayfinder$/m);
  assert.match(result.stdout, /^  modified en\/tree /m);
  // zh still has it: the set check names it too.
  assert.match(result.stdout, /skill set differs between en and zh\n  only in en: -\n  only in zh: wayfinder/);
  assert.match(result.stdout, /^  expectedSkillCount is 4 but en\/ has 3 skill directories$/m);
});

test('verify reports an extra skill directory', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  write(fx.zh, 'brand-new/SKILL.md', '---\nname: brand-new\n---\n');
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^  extra    zh\/brand-new$/m);
  assert.match(result.stdout, /^  modified zh\/tree /m);
  assert.doesNotMatch(result.stdout, /^  extra    en\//m);
});

test('verify reports a modified file per skill and a modified meta file as the tree', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const before = fx.readManifest();
  writeFileSync(path.join(fx.en, 'teach', 'SKILL.md'), 'changed\n');
  writeFileSync(path.join(fx.zh, 'teach', 'agents', 'openai.yaml'), 'interface:\n  display_name: 讲解\n');
  writeFileSync(path.join(fx.en, 'LICENSE'), 'MIT License\n');
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, new RegExp(`^  modified en\\/teach \\(fileCount 2 -> 2, sha256 ${before.trees.en.skills.teach.sha256} -> [0-9a-f]{64}\\)$`, 'm'));
  assert.match(result.stdout, /^  modified zh\/teach \(fileCount 2 -> 2, sha256 [0-9a-f]{64} -> [0-9a-f]{64}\)$/m);
  // LICENSE is a meta file: only the whole-tree hash can see it.
  assert.match(result.stdout, /^  modified en\/tree \(fileCount 8 -> 8, treeSha256 [0-9a-f]{64} -> [0-9a-f]{64}\)$/m);
  assert.doesNotMatch(result.stdout, /^  modified en\/ask-matt/m);
  // A nested file that appears inside a skill changes only that skill.
  write(fx.en, 'ask-matt/references/notes.md', 'notes\n');
  const nested = fx.run('--verify');
  assert.match(nested.stdout, /^  modified en\/ask-matt \(fileCount 1 -> 2, sha256 [0-9a-f]{64} -> [0-9a-f]{64}\)$/m);
});

test('verify and rehash refuse symlinks anywhere in a tree', (t) => {
  const fx = buildFixture(t);
  symlinkSync('../../LICENSE', path.join(fx.en, 'teach', 'link.md'));
  symlinkSync(path.join(fx.en, 'ask-matt'), path.join(fx.zh, 'teach', 'linked-dir'));
  symlinkSync('/etc/hosts', path.join(fx.zh, 'hosts'));
  symlinkSync(path.join(fx.en, 'LICENSE'), path.join(fx.en, 'LICENSE-link'));

  // No manifest yet: rehash must refuse and must not create one.
  const refused = fx.rehash();
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /^rehash refused: .* left untouched$/m);
  assert.match(refused.stdout, /^  symlink en\/teach\/link\.md$/m);
  assert.match(refused.stdout, /^  symlink zh\/teach\/linked-dir$/m);
  assert.match(refused.stdout, /^  symlink zh\/hosts$/m);
  assert.match(refused.stdout, /^  symlink en\/LICENSE-link$/m);
  assert.equal(statSync(fx.manifestPath, { throwIfNoEntry: false }), undefined);

  // A tree that was hashed cleanly and later grew a symlink: verify names it and fails.
  remove(path.join(fx.en, 'teach', 'link.md'));
  remove(path.join(fx.zh, 'teach', 'linked-dir'));
  remove(path.join(fx.zh, 'hosts'));
  remove(path.join(fx.en, 'LICENSE-link'));
  assert.equal(fx.rehash().status, 0);
  const before = fx.readManifest();
  symlinkSync('/etc/hosts', path.join(fx.en, 'ask-matt', 'link.md'));
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^  symlink en\/ask-matt\/link\.md$/m);
  assert.doesNotMatch(result.stdout, /^  modified en\/ask-matt/m, 'a tree with a symlink is not hashed at all');
  // rehash after the symlink appeared also refuses and keeps the old manifest.
  const again = fx.rehash();
  assert.equal(again.status, 1);
  assert.deepEqual(fx.readManifest(), before);
});

test('verify and rehash refuse a non-regular file', (t) => {
  const fx = buildFixture(t);
  mkfifo(path.join(fx.en, 'ask-matt', 'pipe'));
  const refused = fx.rehash();
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /^  non-regular en\/ask-matt\/pipe \(fifo\)$/m);
  assert.equal(statSync(fx.manifestPath, { throwIfNoEntry: false }), undefined);

  remove(path.join(fx.en, 'ask-matt', 'pipe'));
  assert.equal(fx.rehash().status, 0);
  mkfifo(path.join(fx.zh, 'README.md.pipe'));
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^  non-regular zh\/README\.md\.pipe \(fifo\)$/m);
});

test('verify reports a VERSION mismatch', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  writeFileSync(path.join(fx.en, 'VERSION'), 'v1.4.0\n');
  const result = fx.run('--verify');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^  version mismatch: skills\/VERSION is "v1\.4\.0", skills-source\.json says "v1\.3\.2"$/m);
  // The other direction: a hand-edited manifest version.
  writeFileSync(path.join(fx.en, 'VERSION'), 'v1.3.2\n');
  const manifest = fx.readManifest();
  manifest.version = 'v1.3.1';
  writeFileSync(fx.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const edited = fx.run('--verify');
  assert.equal(edited.status, 1);
  assert.match(edited.stdout, /skills\/VERSION is "v1\.3\.2", skills-source\.json says "v1\.3\.1"/);
  // Trailing line terminators do not count: CRLF rehashes to the same version and verifies.
  writeFileSync(path.join(fx.en, 'VERSION'), 'v1.3.2\r\n');
  const crlfRehash = fx.rehash();
  assert.equal(crlfRehash.status, 0, lines(crlfRehash));
  assert.equal(fx.readManifest().version, 'v1.3.2');
  const crlf = fx.run('--verify');
  assert.equal(crlf.status, 0, lines(crlf));
});

test('verify cross-checks the skill names in matt-skills.ts 1:1', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);

  // A renamed name: one extra in ts, one missing.
  writeTs(fx.tsPath, ['ask-matt', 'grill-me', 'teach', 'wayfinder-pro']);
  const renamed = fx.run('--verify');
  assert.equal(renamed.status, 1);
  assert.match(renamed.stdout, /^  matt-skills\.ts mismatch: packages\/mattpocock-deck\/src\/shared\/matt-skills\.ts lists 4 names, skills\/ has 4 skill directories$/m);
  assert.match(renamed.stdout, /^  only in matt-skills\.ts: wayfinder-pro$/m);
  assert.match(renamed.stdout, /^  only in skills\/: wayfinder$/m);
  assert.match(renamed.stdout, /^  sync SKILLS_DATA in packages\/mattpocock-deck\/src\/shared\/matt-skills\.ts with the skill directories$/m);

  // A duplicated name counts as a mismatch even when every skill is covered.
  writeTs(fx.tsPath, ['ask-matt', 'grill-me', 'teach', 'wayfinder', 'teach']);
  const dup = fx.run('--verify');
  assert.equal(dup.status, 1);
  assert.match(dup.stdout, /^  duplicate names: teach$/m);

  // Order and importance do not matter; the probe list line (`s.name`) is not read as an entry.
  writeTs(fx.tsPath, [...SKILLS].reverse());
  assert.equal(fx.run('--verify').status, 0);

  // Missing file: fail, naming the canonical path and the way out. --skills-ts overrides that location.
  remove(fx.tsPath);
  const missing = fx.run('--verify');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /^  missing matt-skills\.ts \(packages\/mattpocock-deck\/src\/shared\/matt-skills\.ts\); pass --skills-ts <path>$/m);
  const elsewhere = path.join(fx.root, 'elsewhere', 'matt-skills.ts');
  writeTs(elsewhere, SKILLS);
  writeTs(fx.tsPath, ['nope']);
  const override = fx.run('--verify', '--skills-ts', elsewhere);
  assert.equal(override.status, 0, lines(override));
  assert.match(override.stdout, /matt-skills\.ts elsewhere\/matt-skills\.ts: 4 names, matches skills\//);
  // The deleted vendor/upstream tree is not a fallback: a copy there is ignored and the canonical path is still required.
  remove(fx.tsPath);
  const vendorTs = path.join(fx.packageDir, 'vendor', 'upstream', 'src', 'shared', 'matt-skills.ts');
  writeTs(vendorTs, SKILLS);
  const ignored = fx.run('--verify');
  assert.equal(ignored.status, 1);
  assert.match(ignored.stdout, /^  missing matt-skills\.ts \(packages\/mattpocock-deck\/src\/shared\/matt-skills\.ts\); pass --skills-ts <path>$/m);
});

test('verify reports structural problems', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);

  write(fx.en, 'Bad_Name/SKILL.md', '---\nname: Bad_Name\n---\n');
  const illegal = fx.run('--verify');
  assert.equal(illegal.status, 1);
  assert.match(illegal.stdout, /^  illegal name en\/Bad_Name \(must match \/\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$\/\)$/m);
  assert.match(illegal.stdout, /^  extra    en\/Bad_Name$/m);
  remove(path.join(fx.en, 'Bad_Name'));

  remove(path.join(fx.en, 'teach', 'SKILL.md'));
  const noSkillMd = fx.run('--verify');
  assert.equal(noSkillMd.status, 1);
  assert.match(noSkillMd.stdout, /^  missing en\/teach\/SKILL\.md$/m);
  write(fx.en, 'teach/SKILL.md', `---\nname: teach\n---\n# teach\n`);

  // A directory called SKILL.md is not a regular file.
  remove(path.join(fx.en, 'teach', 'SKILL.md'));
  write(fx.en, 'teach/SKILL.md/README', 'x\n');
  assert.match(fx.run('--verify').stdout, /^  missing en\/teach\/SKILL\.md$/m);
  remove(path.join(fx.en, 'teach', 'SKILL.md'));
  write(fx.en, 'teach/SKILL.md', `---\nname: teach\n---\n# teach\n`);

  write(fx.en, '.DS_Store', 'x');
  const stray = fx.run('--verify');
  assert.equal(stray.status, 1);
  assert.match(stray.stdout, /^  unexpected file en\/\.DS_Store \(meta files: LICENSE, README\.md, VERSION\)$/m);
  remove(path.join(fx.en, '.DS_Store'));

  remove(path.join(fx.zh, 'GLOSSARY.md'));
  assert.match(fx.run('--verify').stdout, /^  missing zh\/GLOSSARY\.md$/m);
  write(fx.zh, 'GLOSSARY.md', '# 术语表\n');
  assert.equal(fx.run('--verify').status, 0);

  // en/zh sets differ while every per-skill hash still matches: the set check alone catches it.
  remove(path.join(fx.zh, 'wayfinder'));
  const manifest = fx.readManifest();
  delete manifest.trees.zh.skills.wayfinder;
  manifest.trees.zh = { ...manifest.trees.zh, ...JSON.parse(JSON.stringify(manifest.trees.zh)) };
  const zhRel = listRels(fx.zh);
  const parts = [];
  for (const rel of zhRel) parts.push(Buffer.from(rel, 'utf8'), Buffer.from([0]), readFileSync(path.join(fx.zh, rel)), Buffer.from([0]));
  manifest.trees.zh.fileCount = zhRel.length;
  manifest.trees.zh.treeSha256 = createHash('sha256').update(Buffer.concat(parts)).digest('hex');
  manifest.combinedSha256 = createHash('sha256').update(`${manifest.trees.en.treeSha256}\n${manifest.trees.zh.treeSha256}\n`).digest('hex');
  writeFileSync(fx.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const sets = fx.run('--verify');
  assert.equal(sets.status, 1);
  assert.match(sets.stdout, /skill set differs between en and zh\n  only in en: wayfinder\n  only in zh: -/);
  assert.doesNotMatch(sets.stdout, /^  (missing|extra|modified) /m);

  // expectedSkillCount is enforced independently of the manifest's own skill table.
  write(fx.zh, 'wayfinder/SKILL.md', `---\nname: wayfinder\n---\n# wayfinder\n`);
  assert.equal(fx.rehash().status, 0);
  const bumped = fx.readManifest();
  bumped.expectedSkillCount = 27;
  writeFileSync(fx.manifestPath, `${JSON.stringify(bumped, null, 2)}\n`);
  const count = fx.run('--verify');
  assert.equal(count.status, 1);
  assert.match(count.stdout, /^  expectedSkillCount is 27 but en\/ has 4 skill directories$/m);
  assert.match(count.stdout, /^  expectedSkillCount is 27 but zh\/ has 4 skill directories$/m);
});

test('verify reports a stale combinedSha256 and a broken manifest', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const manifest = fx.readManifest();
  manifest.combinedSha256 = '0'.repeat(64);
  writeFileSync(fx.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const stale = fx.run('--verify');
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /^verify FAILED: combinedSha256 does not match the two treeSha256 values \([0-9a-f]{64}\)$/m);

  manifest.schemaVersion = 2;
  writeFileSync(fx.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const schema = fx.run('--verify');
  assert.equal(schema.status, 1);
  assert.match(schema.stderr, /^skills-manifest: packages\/mattpocock-deck\/skills-source\.json is not a schemaVersion 1 manifest: schemaVersion 2 \(expected 1\)/m);

  remove(fx.manifestPath);
  const none = fx.run('--verify');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^skills-manifest: missing packages\/mattpocock-deck\/skills-source\.json; run --rehash first$/m);
  writeFileSync(fx.manifestPath, '{ not json');
  assert.match(fx.run('--verify').stderr, /^skills-manifest: packages\/mattpocock-deck\/skills-source\.json is not valid JSON: /m);
});

test('import --lang en adds, updates, removes and prunes, then rewrites the summary and version', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const before = fx.readManifest();

  const source = path.join(fx.root, 'reviewed-upstream');
  const src = path.join(source, 'skills');
  write(src, 'LICENSE', 'MIT\n');
  write(src, 'README.md', '# Matt Pocock skills\n');
  write(src, 'VERSION', 'v1.4.0\n');
  write(src, 'ask-matt/SKILL.md', readFileSync(path.join(fx.en, 'ask-matt', 'SKILL.md')));
  write(src, 'grill-me/SKILL.md', '---\nname: grill-me\n---\n# grill-me, revised\n');
  write(src, 'teach/SKILL.md', readFileSync(path.join(fx.en, 'teach', 'SKILL.md')));
  write(src, 'teach/extra/notes.md', 'new nested file\n');
  write(src, 'brand-new/SKILL.md', '---\nname: brand-new\n---\n# brand new\n');
  // wayfinder/ and teach/agents/ are gone upstream.

  const result = fx.run('--import', source, '--lang', 'en');
  assert.equal(result.status, 0, lines(result));
  assert.match(result.stdout, /^en: 8 files -> plugins\/mattpocock-deck\/skills: copied 4, removed 2, pruned 2 empty dir\(s\)$/m);
  assert.match(result.stdout, /^import ok: wrote packages\/mattpocock-deck\/skills-source\.json \(version v1\.4\.0, updatedAt \d{4}-\d{2}-\d{2}\)$/m);
  assert.match(result.stdout, /warning: skill set differs between en and zh\n  only in en: brand-new\n  only in zh: wayfinder/);

  assert.equal(readFileSync(path.join(fx.en, 'VERSION'), 'utf8'), 'v1.4.0\n');
  assert.equal(readFileSync(path.join(fx.en, 'grill-me', 'SKILL.md'), 'utf8'), '---\nname: grill-me\n---\n# grill-me, revised\n');
  assert.equal(readFileSync(path.join(fx.en, 'teach', 'extra', 'notes.md'), 'utf8'), 'new nested file\n');
  assert.equal(statSync(path.join(fx.en, 'teach', 'agents'), { throwIfNoEntry: false }), undefined, 'emptied agents/ is pruned');
  assert.equal(statSync(path.join(fx.en, 'wayfinder'), { throwIfNoEntry: false }), undefined, 'removed upstream = removed here');
  assert.equal(statSync(path.join(fx.en, 'brand-new', 'SKILL.md')).isFile(), true);
  assert.deepEqual(listRels(fx.en), ['LICENSE', 'README.md', 'VERSION', 'ask-matt/SKILL.md', 'brand-new/SKILL.md', 'grill-me/SKILL.md', 'teach/SKILL.md', 'teach/extra/notes.md']);

  const after = fx.readManifest();
  assert.equal(after.version, 'v1.4.0');
  assert.equal(after.expectedSkillCount, 4);
  assert.equal(after.trees.en.fileCount, 8);
  assert.equal(after.trees.en.treeSha256, independentDigest(fx.en));
  assert.deepEqual(Object.keys(after.trees.en.skills), ['ask-matt', 'brand-new', 'grill-me', 'teach']);
  assert.equal(after.trees.en.skills.teach.fileCount, 2);
  assert.equal(after.trees.en.skills.teach.sha256, independentDigest(path.join(fx.en, 'teach')));
  assert.equal(after.trees.en.skills['ask-matt'].sha256, before.trees.en.skills['ask-matt'].sha256, 'untouched skill keeps its hash');
  assert.equal(after.trees.zh.treeSha256, before.trees.zh.treeSha256, 'zh was not imported');
  assert.equal(after.combinedSha256, createHash('sha256').update(`${after.trees.en.treeSha256}\n${after.trees.zh.treeSha256}\n`).digest('hex'));

  // --verify fails until zh and matt-skills.ts catch up; then passes. The zh half of the
  // manifest still describes the untouched zh tree, so there is no per-skill drift, only the set check.
  const drift = fx.run('--verify');
  assert.equal(drift.status, 1);
  assert.doesNotMatch(drift.stdout, /^  (missing|extra|modified) /m);
  assert.match(drift.stdout, /only in matt-skills\.ts: wayfinder/);
  assert.match(drift.stdout, /only in skills\/: brand-new/);

  const zhSource = path.join(fx.root, 'reviewed-translation');
  const zhDst = path.join(zhSource, 'skills-zh');
  copyTo(path.join(fx.zh, 'GLOSSARY.md'), zhDst, 'GLOSSARY.md');
  copyTo(path.join(fx.zh, 'README.md'), zhDst, 'README.md');
  for (const name of ['ask-matt', 'grill-me', 'teach']) copyTo(path.join(fx.zh, name, 'SKILL.md'), zhDst, `${name}/SKILL.md`);
  copyTo(path.join(fx.zh, 'teach', 'agents', 'openai.yaml'), zhDst, 'teach/agents/openai.yaml');
  write(zhDst, 'brand-new/SKILL.md', '---\nname: brand-new\n---\n# 全新\n');
  const zhImport = fx.run('--import', zhSource, '--lang', 'zh');
  assert.equal(zhImport.status, 0, lines(zhImport));
  assert.match(zhImport.stdout, /^zh: 7 files -> plugins\/mattpocock-deck\/skills-zh: copied 1, removed 1, pruned 1 empty dir\(s\)$/m);
  assert.doesNotMatch(zhImport.stdout, /warning: skill set differs/);
  assert.equal(readFileSync(path.join(fx.en, 'VERSION'), 'utf8'), 'v1.4.0\n', 'en untouched by a zh import');
  assert.deepEqual(listRels(fx.zh), ['GLOSSARY.md', 'README.md', 'ask-matt/SKILL.md', 'brand-new/SKILL.md', 'grill-me/SKILL.md', 'teach/SKILL.md', 'teach/agents/openai.yaml']);

  writeTs(fx.tsPath, ['ask-matt', 'brand-new', 'grill-me', 'teach']);
  const ok = fx.run('--verify');
  assert.equal(ok.status, 0, lines(ok));
});

test('import --lang both reads both trees and --version must agree with the source VERSION', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const source = path.join(fx.root, 'both');
  write(source, 'skills/VERSION', 'v1.3.2\n');
  write(source, 'skills/LICENSE', 'MIT\n');
  write(source, 'skills/README.md', '# skills\n');
  write(source, 'skills-zh/GLOSSARY.md', '# 术语表\n');
  write(source, 'skills-zh/README.md', '# 技能套件\n');
  for (const name of SKILLS) {
    write(source, `skills/${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name} v2\n`);
    write(source, `skills-zh/${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name} 第二版\n`);
  }
  const conflict = fx.run('--import', source, '--version', 'v9.9.9');
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /^skills-manifest: --version v9\.9\.9 but skills\/VERSION in the source says v1\.3\.2$/m);
  assert.match(readFileSync(path.join(fx.en, 'teach', 'SKILL.md'), 'utf8'), /# teach\n$/, 'nothing written on a version conflict');

  const result = fx.run('--import', source, '--lang', 'both', '--version', 'v1.3.2');
  assert.equal(result.status, 0, lines(result));
  assert.match(result.stdout, /^en: 7 files -> plugins\/mattpocock-deck\/skills: copied 5, removed 1, pruned 1 empty dir\(s\)$/m);
  assert.match(result.stdout, /^zh: 6 files -> plugins\/mattpocock-deck\/skills-zh: copied 4, removed 1, pruned 1 empty dir\(s\)$/m);
  assert.equal(readFileSync(path.join(fx.en, 'teach', 'SKILL.md'), 'utf8'), '---\nname: teach\n---\n# teach v2\n');
  assert.match(readFileSync(path.join(fx.zh, 'teach', 'SKILL.md'), 'utf8'), /第二版/);
  assert.equal(fx.readManifest().version, 'v1.3.2');
  assert.equal(fx.run('--verify').status, 0);

  // --lang both insists on the same skill set in both source trees before writing anything.
  remove(path.join(source, 'skills-zh', 'wayfinder'));
  const mismatch = fx.run('--import', source);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /^skills-manifest: the source trees do not carry the same skill set:\n  skill set differs between en and zh\n  only in en: wayfinder\n  only in zh: -$/m);
  assert.equal(statSync(path.join(fx.zh, 'wayfinder', 'SKILL.md')).isFile(), true);
});

test('import refuses symlinks and non-regular files in the source and writes nothing', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const manifestBefore = readFileSync(fx.manifestPath);
  const enBefore = independentDigest(fx.en);
  const source = path.join(fx.root, 'bad-source');
  write(source, 'skills/VERSION', 'v1.4.0\n');
  write(source, 'skills/LICENSE', 'MIT\n');
  write(source, 'skills/README.md', '# skills\n');
  for (const name of SKILLS) write(source, `skills/${name}/SKILL.md`, 'changed\n');
  symlinkSync('../LICENSE', path.join(source, 'skills', 'teach', 'link.md'));
  const linked = fx.run('--import', source, '--lang', 'en');
  assert.equal(linked.status, 1);
  assert.match(linked.stderr, /^skills-manifest: the skills\/ source tree is not importable:\n  symlink en\/teach\/link\.md$/m);
  remove(path.join(source, 'skills', 'teach', 'link.md'));
  symlinkSync(path.join(source, 'skills', 'ask-matt'), path.join(source, 'skills', 'teach', 'dir-link'));
  assert.match(fx.run('--import', source, '--lang', 'en').stderr, /^skills-manifest: the skills\/ source tree is not importable:\n  symlink en\/teach\/dir-link$/m);
  remove(path.join(source, 'skills', 'teach', 'dir-link'));
  mkfifo(path.join(source, 'skills', 'teach', 'pipe'));
  assert.match(fx.run('--import', source, '--lang', 'en').stderr, /^skills-manifest: the skills\/ source tree is not importable:\n  non-regular en\/teach\/pipe \(fifo\)$/m);
  remove(path.join(source, 'skills', 'teach', 'pipe'));
  remove(path.join(source, 'skills', 'teach', 'SKILL.md'));
  assert.match(fx.run('--import', source, '--lang', 'en').stderr, /^skills-manifest: the skills\/ source tree is not importable:\n  missing en\/teach\/SKILL\.md$/m);

  assert.equal(independentDigest(fx.en), enBefore, 'destination untouched after every refusal');
  assert.deepEqual(readFileSync(fx.manifestPath), manifestBefore);

  // A symlinked destination tree is refused too (the copy would write through it).
  write(source, 'skills/teach/SKILL.md', 'changed\n');
  symlinkSync(path.join(fx.en, 'teach'), path.join(fx.en, 'wayfinder', 'link'));
  const destLink = fx.run('--import', source, '--lang', 'en');
  assert.equal(destLink.status, 1);
  assert.match(destLink.stderr, /^skills-manifest: destination tree en\/ is not plain:\n  symlink en\/wayfinder\/link$/m);
  assert.deepEqual(readFileSync(fx.manifestPath), manifestBefore);
});

test('import guards: overlap, missing source dirs, a zh-only import needs VERSION on disk', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  const manifestBefore = readFileSync(fx.manifestPath);

  const overlap = fx.run('--import', fx.pluginDir, '--lang', 'en');
  assert.equal(overlap.status, 1);
  assert.match(overlap.stderr, /^skills-manifest: --import and the destination overlap: .*\/plugins\/mattpocock-deck\/skills -> plugins\/mattpocock-deck\/skills$/m);

  const noTree = fx.run('--import', fx.root, '--lang', 'zh');
  assert.equal(noTree.status, 1);
  assert.match(noTree.stderr, /^skills-manifest: --import is missing the skills-zh\/ directory: /m);

  assert.match(fx.run('--import', path.join(fx.root, 'nope')).stderr, /^skills-manifest: --import is not a directory: /m);

  const zhSource = path.join(fx.root, 'zh-only');
  write(zhSource, 'skills-zh/GLOSSARY.md', '# 术语表\n');
  write(zhSource, 'skills-zh/README.md', '# 技能套件\n');
  for (const name of SKILLS) write(zhSource, `skills-zh/${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name} 修订\n`);
  // zh-only: --version is checked against the VERSION already on disk.
  const conflict = fx.run('--import', zhSource, '--lang', 'zh', '--version', 'v2.0.0');
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /^skills-manifest: --version v2\.0\.0 but skills\/VERSION on disk says v1\.3\.2$/m);
  const zh = fx.run('--import', zhSource, '--lang', 'zh');
  assert.equal(zh.status, 0, lines(zh));
  assert.equal(fx.readManifest().version, 'v1.3.2');
  assert.equal(fx.run('--verify').status, 0);

  // A tree that is not imported must be complete: with zh gone, an en import refuses.
  remove(fx.zh);
  remove(path.join(fx.en, 'brand-new'));
  const enSource = path.join(fx.root, 'en-only');
  write(enSource, 'skills/VERSION', 'v1.4.0\n');
  write(enSource, 'skills/LICENSE', 'MIT\n');
  write(enSource, 'skills/README.md', '# skills\n');
  for (const name of SKILLS) write(enSource, `skills/${name}/SKILL.md`, 'x\n');
  const noZh = fx.run('--import', enSource, '--lang', 'en');
  assert.equal(noZh.status, 1);
  assert.match(noZh.stderr, /^skills-manifest: destination tree zh\/ is not imported and not complete:\n  missing zh\/GLOSSARY\.md/m);
  // Importing both into a root with no zh yet works and creates the manifest.
  write(enSource, 'skills-zh/GLOSSARY.md', '# 术语表\n');
  write(enSource, 'skills-zh/README.md', '# 技能套件\n');
  for (const name of SKILLS) write(enSource, `skills-zh/${name}/SKILL.md`, 'y\n');
  const both = fx.run('--import', enSource, '--lang', 'both');
  assert.equal(both.status, 0, lines(both));
  assert.equal(fx.readManifest().version, 'v1.4.0');
  assert.equal(fx.run('--verify').status, 0);
});

test('rehash repairs drift, takes the version from skills/VERSION, and refuses broken trees', (t) => {
  const fx = buildFixture(t);
  assert.equal(fx.rehash().status, 0);
  write(fx.zh, 'teach/RESOURCES-FORMAT.md', '# 资源格式\n');
  writeFileSync(path.join(fx.en, 'VERSION'), 'v1.3.3\n');
  assert.equal(fx.run('--verify').status, 1);

  const wrongAssertion = fx.rehash('--version', 'v1.3.2');
  assert.equal(wrongAssertion.status, 1);
  assert.match(wrongAssertion.stdout, /^rehash refused: --version v1\.3\.2 but skills\/VERSION says v1\.3\.3$/m);

  const repaired = fx.rehash('--version', 'v1.3.3');
  assert.equal(repaired.status, 0, lines(repaired));
  assert.match(repaired.stdout, /^rehash ok: wrote packages\/mattpocock-deck\/skills-source\.json \(version v1\.3\.3, from skills\/VERSION\)$/m);
  const manifest = fx.readManifest();
  assert.equal(manifest.version, 'v1.3.3');
  assert.equal(manifest.trees.zh.skills.teach.fileCount, 3);
  assert.equal(manifest.trees.zh.skills.teach.sha256, independentDigest(path.join(fx.zh, 'teach')));
  assert.equal(manifest.trees.zh.treeSha256, independentDigest(fx.zh));
  assert.equal(fx.run('--verify').status, 0);

  // Structure checks gate the rehash: the manifest is left untouched.
  const bytes = readFileSync(fx.manifestPath);
  remove(path.join(fx.en, 'grill-me', 'SKILL.md'));
  const broken = fx.rehash();
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /^rehash refused: packages\/mattpocock-deck\/skills-source\.json left untouched\n  missing en\/grill-me\/SKILL\.md$/m);
  assert.deepEqual(readFileSync(fx.manifestPath), bytes);
  write(fx.en, 'grill-me/SKILL.md', '---\nname: grill-me\n---\n# grill-me\n');

  remove(path.join(fx.zh, 'grill-me'));
  assert.match(fx.rehash().stdout, /^rehash refused.*\n  skill set differs between en and zh\n  only in en: grill-me\n  only in zh: -$/m);
  assert.deepEqual(readFileSync(fx.manifestPath), bytes);

  remove(fx.zh);
  const gone = fx.rehash();
  assert.equal(gone.status, 1);
  assert.match(gone.stdout, /^  missing tree zh\/ \(/m);
  assert.deepEqual(readFileSync(fx.manifestPath), bytes);
});

test('usage: exactly one mode, --lang only with --import, --help exits 0', (t) => {
  const fx = buildFixture(t);
  const none = fx.run();
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^skills-manifest: pass exactly one of --verify, --import <dir>, --rehash\nusage: /m);
  assert.equal(fx.run('--verify', '--rehash').status, 1);
  assert.match(fx.run('--verify', '--lang', 'en').stderr, /^skills-manifest: --lang is only valid with --import$/m);
  assert.match(fx.run('--verify', '--version', 'v1').stderr, /^skills-manifest: --version is only valid with --import or --rehash$/m);
  assert.match(fx.run('--import', fx.root, '--lang', 'fr').stderr, /^skills-manifest: --lang must be en, zh or both, got: fr$/m);
  assert.match(fx.run('--rehash', '--version', 'a b').stderr, /^skills-manifest: --version must be a single token without whitespace$/m);
  assert.match(fx.run('--bogus').stderr, /Unknown option '--bogus'/);
  const help = fx.run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^usage: node packages\/mattpocock-deck\/scripts\/skills-manifest\.mjs --verify/m);
});
