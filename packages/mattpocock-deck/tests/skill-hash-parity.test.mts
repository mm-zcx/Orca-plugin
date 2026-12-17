// Hash parity between the plugin's TypeScript tree hash (`skill-installer.ts`) and the frozen
// repository values in `skills-source.json` (written by `scripts/skills-manifest.mjs`). The managed
// manifest written into every install target stores these digests, so both sides must agree bit for bit.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashTree, listBundledSkillNames, loadBundledCatalog } from '../../../plugins/mattpocock-deck/src/skill-installer.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'mattpocock-deck');

interface SourceSkill {
  fileCount: number;
  sha256: string;
}

interface SourceManifest {
  version: string;
  expectedSkillCount: number;
  combinedSha256: string;
  trees: Record<'en' | 'zh', { dir: string; fileCount: number; treeSha256: string; skills: Record<string, SourceSkill> }>;
}

async function readSource(): Promise<SourceManifest> {
  return JSON.parse(await fs.readFile(path.join(PACKAGE_ROOT, 'skills-source.json'), 'utf8')) as SourceManifest;
}

test('both shipped trees hash to the frozen treeSha256 in skills-source.json', async () => {
  const source = await readSource();
  for (const lang of ['en', 'zh'] as const) {
    const tree = source.trees[lang];
    const hashed = await hashTree(path.join(REPO_ROOT, tree.dir));
    assert.equal(hashed.fileCount, tree.fileCount, `${lang} file count`);
    assert.equal(hashed.treeSha256, tree.treeSha256, `${lang} tree sha256`);
  }
  const combined = crypto.createHash('sha256').update(`${source.trees.en.treeSha256}\n${source.trees.zh.treeSha256}\n`).digest('hex');
  assert.equal(combined, source.combinedSha256, 'combinedSha256');
});

test('all 54 skill digests equal the frozen per-skill sha256 in skills-source.json', async () => {
  const source = await readSource();
  let checked = 0;
  for (const lang of ['en', 'zh'] as const) {
    const tree = source.trees[lang];
    const names = Object.keys(tree.skills).sort();
    assert.equal(names.length, source.expectedSkillCount, `${lang} ships ${source.expectedSkillCount} skills in the manifest`);
    assert.deepEqual(await listBundledSkillNames(PLUGIN_ROOT, lang), names, `${lang} bundled directory names`);
    for (const name of names) {
      const hashed = await hashTree(path.join(REPO_ROOT, tree.dir, name));
      assert.equal(hashed.fileCount, tree.skills[name]!.fileCount, `${lang}/${name} file count`);
      assert.equal(hashed.treeSha256, tree.skills[name]!.sha256, `${lang}/${name} sha256`);
      checked += 1;
    }
  }
  assert.equal(checked, source.expectedSkillCount * 2);
});

test('the cached bundled catalog carries the VERSION value and the frozen per-skill digests', async () => {
  const source = await readSource();
  const catalog = await loadBundledCatalog(PLUGIN_ROOT);
  assert.equal(catalog.version, source.version);
  assert.deepEqual(catalog.names, Object.keys(source.trees.en.skills).sort());
  for (const lang of ['en', 'zh'] as const) {
    for (const [name, skill] of Object.entries(source.trees[lang].skills)) {
      assert.equal(catalog.skills[lang][name]?.sha256, skill.sha256, `${lang}/${name} catalog sha256`);
      assert.equal(catalog.skills[lang][name]?.fileCount, skill.fileCount, `${lang}/${name} catalog file count`);
    }
  }
  assert.equal(loadBundledCatalog(PLUGIN_ROOT), loadBundledCatalog(PLUGIN_ROOT), 'the catalog is memoised per plugin root');
});
