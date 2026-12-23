// Verifies packages/flowdeck/scripts/skills-manifest.mjs against isolated fixtures and the real repo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..')
const SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'skills-manifest.mjs')
const SKILLS = ['ask-matt', 'grill-me', 'teach', 'wayfinder']
const PONYTAIL_SKILLS = ['ponytail', 'ponytail-review', 'ponytail-audit', 'ponytail-debt']

function write(base, rel, content) {
  const abs = path.join(base, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

function listRels(dir, base = '') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listRels(path.join(dir, entry.name), rel))
    else out.push(rel)
  }
  return base ? out : out.sort()
}

function independentDigest(baseDir) {
  const parts = []
  for (const rel of listRels(baseDir)) {
    parts.push(Buffer.from(rel, 'utf8'), Buffer.from([0]), readFileSync(path.join(baseDir, rel)), Buffer.from([0]))
  }
  return createHash('sha256').update(Buffer.concat(parts)).digest('hex')
}

function writeTs(tsPath, names) {
  const rows = names.map((name) => `  { name: '${name}', importance: 'core' },`)
  const text = [
    'const SKILLS_DATA = [',
    ...rows,
    ']',
    'export const SKILLS = SKILLS_DATA',
    '',
  ].join('\n')
  write(path.dirname(tsPath), path.basename(tsPath), text)
}

function copyRealPonytailPack(destPackRoot) {
  const realPackRoot = path.join(REPO_ROOT, 'plugins', 'flowdeck', 'skills-packs', 'ponytail')
  for (const lang of ['en', 'zh']) {
    for (const skill of PONYTAIL_SKILLS) {
      const src = path.join(realPackRoot, lang, skill, 'SKILL.md')
      write(destPackRoot, `${lang}/${skill}/SKILL.md`, readFileSync(src, 'utf8'))
    }
  }
}

function buildFixture(t, { withPonytailPack = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'flowdeck-skills-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pluginDir = path.join(root, 'plugins', 'flowdeck')
  const packageDir = path.join(root, 'packages', 'flowdeck')
  const en = path.join(pluginDir, 'skills')
  const zh = path.join(pluginDir, 'skills-zh')
  const packRoot = path.join(pluginDir, 'skills-packs', 'ponytail')
  const tsPath = path.join(packageDir, 'src', 'shared', 'matt-skills.ts')
  const manifestPath = path.join(packageDir, 'skills-source.json')
  write(en, 'LICENSE', 'MIT\n')
  write(en, 'README.md', '# Skills\n')
  write(en, 'VERSION', 'v1.3.2\n')
  write(zh, 'GLOSSARY.md', '# 术语表\n')
  write(zh, 'README.md', '# 技能\n')
  for (const name of SKILLS) {
    const dis = name === 'teach' ? 'disable-model-invocation: true\n' : ''
    write(en, `${name}/SKILL.md`, `---\nname: ${name}\n${dis}---\n`)
    write(zh, `${name}/SKILL.md`, `---\nname: ${name}\n${dis}---\n`)
  }
  writeTs(tsPath, SKILLS)
  if (withPonytailPack) {
    copyRealPonytailPack(packRoot)
  }
  return {
    root,
    en,
    zh,
    packRoot,
    tsPath,
    manifestPath,
    run: (...args) => spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' }),
    readManifest: () => JSON.parse(readFileSync(manifestPath, 'utf8')),
  }
}

test('real FlowDeck repo skills-manifest --verify passes for schemaVersion 2 (core 29/11 visible + ponytail 4/0 visible)', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--verify', '--root', REPO_ROOT], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /^verify ok: packages\/flowdeck\/skills-source\.json$/m)
  assert.match(res.stdout, /expectedSkillCount 29, expectedModelVisibleCount 11/)
  assert.match(res.stdout, /pack ponytail .* expectedSkillCount 4, expectedModelVisibleCount 0/)

  const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'skills-source.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, 2)
  assert.equal(manifest.core.expectedSkillCount, 29)
  assert.equal(manifest.core.expectedModelVisibleCount, 11)
  assert.equal(manifest.optionalPacks.length, 1)
  assert.equal(manifest.optionalPacks[0].id, 'ponytail')
  assert.equal(manifest.optionalPacks[0].expectedSkillCount, 4)
  assert.equal(manifest.optionalPacks[0].expectedModelVisibleCount, 0)
  assert.equal(manifest.optionalPacks[0].version, 'v5.4.0')
  assert.equal(manifest.optionalPacks[0].commitSha, 'c018488')
})

test('rehash and verify compute deterministic v2 hashes and catch drift & symlinks', (t) => {
  const fx = buildFixture(t)
  const rehash = fx.run('--rehash')
  assert.equal(rehash.status, 0, rehash.stdout + rehash.stderr)
  const manifest = fx.readManifest()
  assert.equal(manifest.schemaVersion, 2)
  assert.equal(manifest.core.trees.en.dir, 'plugins/flowdeck/skills')
  assert.equal(manifest.core.trees.zh.dir, 'plugins/flowdeck/skills-zh')
  assert.equal(manifest.core.expectedModelVisibleCount, 3)
  assert.equal(manifest.core.trees.en.treeSha256, independentDigest(fx.en))
  assert.equal(manifest.core.trees.zh.treeSha256, independentDigest(fx.zh))

  const ok = fx.run('--verify')
  assert.equal(ok.status, 0, ok.stdout + ok.stderr)

  // Drift detection
  writeFileSync(path.join(fx.en, 'teach', 'SKILL.md'), 'modified\n')
  const drift = fx.run('--verify')
  assert.equal(drift.status, 1)
  assert.match(drift.stdout, /modified en\/teach/)

  // Symlink refusal
  symlinkSync('/etc/hosts', path.join(fx.zh, 'hosts-link'))
  const sym = fx.run('--verify')
  assert.equal(sym.status, 1)
  assert.match(sym.stdout, /symlink zh\/hosts-link/)
})

test('multi-source verify rejects excluded skills, plugin.json, model-visible >0, and broken refs in ponytail pack', (t) => {
  const fx = buildFixture(t, { withPonytailPack: true })
  const rehash = fx.run('--rehash')
  assert.equal(rehash.status, 0, rehash.stdout + rehash.stderr)
  assert.equal(fx.run('--verify').status, 0)

  const manifest = fx.readManifest()
  assert.equal(manifest.optionalPacks[0].trees.en.treeSha256, independentDigest(path.join(fx.packRoot, 'en')))
  assert.equal(manifest.optionalPacks[0].trees.zh.treeSha256, independentDigest(path.join(fx.packRoot, 'zh')))

  // 1. Excluded skill rejection
  write(fx.packRoot, 'en/ponytail-help/SKILL.md', '---\nname: ponytail-help\ndisable-model-invocation: true\n---\n')
  const excludedRes = fx.run('--verify')
  assert.equal(excludedRes.status, 1)
  assert.match(excludedRes.stdout, /excluded skill present in pack:ponytail\/en\/ponytail-help/)
  rmSync(path.join(fx.packRoot, 'en', 'ponytail-help'), { recursive: true, force: true })

  // 2. Top-level plugin.json rejection
  write(fx.packRoot, 'en/plugin.json', '{"name":"ponytail"}\n')
  const pluginJsonRes = fx.run('--verify')
  assert.equal(pluginJsonRes.status, 1)
  assert.match(pluginJsonRes.stdout, /unexpected file pack:ponytail\/en\/plugin\.json/)
  rmSync(path.join(fx.packRoot, 'en', 'plugin.json'))

  // 3. Model-visible >0 rejection (removing disable-model-invocation: true)
  const debtPath = path.join(fx.packRoot, 'en', 'ponytail-debt', 'SKILL.md')
  const origDebt = readFileSync(debtPath, 'utf8')
  writeFileSync(debtPath, origDebt.replace(/^disable-model-invocation:\s*true\r?\n/m, ''))
  const visibleRes = fx.run('--verify')
  assert.equal(visibleRes.status, 1)
  assert.match(visibleRes.stdout, /expectedModelVisibleCount is 0 but found 1 model-visible skill\(s\): ponytail-debt/)
  writeFileSync(debtPath, origDebt)

  // 4. Broken reference rejection (/ponytail-help or /plugin)
  const mainPath = path.join(fx.packRoot, 'en', 'ponytail', 'SKILL.md')
  const origMain = readFileSync(mainPath, 'utf8')
  writeFileSync(mainPath, `${origMain}\nRun /ponytail-help or /plugin for more.\n`)
  const brokenRefRes = fx.run('--verify')
  assert.equal(brokenRefRes.status, 1)
  assert.match(brokenRefRes.stdout, /forbidden broken reference: \/ponytail-help/)
  assert.match(brokenRefRes.stdout, /forbidden broken reference: \/plugin/)
  writeFileSync(mainPath, origMain)

  // Clean again -> passes
  assert.equal(fx.run('--verify').status, 0)
})

test('--import --pack ponytail filters includedSkills, strips excluded/plugin.json, replays deterministic overlay; core --import preserves skills-packs/', (t) => {
  const fx = buildFixture(t, { withPonytailPack: true })
  assert.equal(fx.run('--rehash').status, 0)

  // Stage an upstream ponytail checkout containing excluded skills, plugin.json, missing disable-model-invocation, and broken refs
  const upstreamPack = mkdtempSync(path.join(tmpdir(), 'flowdeck-upstream-ponytail-'))
  t.after(() => rmSync(upstreamPack, { recursive: true, force: true }))
  write(upstreamPack, 'en/plugin.json', '{"name":"ponytail"}\n')
  write(upstreamPack, 'en/ponytail-help/SKILL.md', '---\nname: ponytail-help\n---\nHelp\n')
  write(upstreamPack, 'en/ponytail-gain/SKILL.md', '---\nname: ponytail-gain\n---\nGain\n')
  write(upstreamPack, 'en/ponytail-task-to-pr/SKILL.md', '---\nname: ponytail-task-to-pr\n---\nPR\n')
  write(upstreamPack, 'en/ponytail/SKILL.md', '---\nname: ponytail\n---\n# Ponytail\nRun /ponytail-help or /plugin.\n')
  write(upstreamPack, 'en/ponytail-review/SKILL.md', '---\nname: ponytail-review\n---\n# Review\n')
  write(upstreamPack, 'en/ponytail-audit/SKILL.md', '---\nname: ponytail-audit\n---\n# Audit\n')
  write(upstreamPack, 'en/ponytail-debt/SKILL.md', '---\nname: ponytail-debt\n---\n# Debt\n')

  const impPack = fx.run('--import', upstreamPack, '--pack', 'ponytail', '--lang', 'en', '--version', 'v5.4.1', '--commit', 'abc1234')
  assert.equal(impPack.status, 0, impPack.stdout + impPack.stderr)
  assert.equal(fx.run('--verify').status, 0)

  // Excluded skills and plugin.json were NOT imported
  const enPackEntries = readdirSync(path.join(fx.packRoot, 'en')).sort()
  assert.deepEqual(enPackEntries, [...PONYTAIL_SKILLS].sort())
  const importedMain = readFileSync(path.join(fx.packRoot, 'en', 'ponytail', 'SKILL.md'), 'utf8')
  assert.match(importedMain, /disable-model-invocation: true/)
  assert.match(importedMain, /FlowDeck Priority/)
  assert.doesNotMatch(importedMain, /\/ponytail-help/)
  assert.doesNotMatch(importedMain, /\/plugin/)

  const manifestAfterPack = fx.readManifest()
  assert.equal(manifestAfterPack.optionalPacks[0].version, 'v5.4.1')
  assert.equal(manifestAfterPack.optionalPacks[0].commitSha, 'abc1234')
  const packShaBeforeCoreImport = manifestAfterPack.optionalPacks[0].combinedSha256

  // Stage a core upstream checkout and run core --import (without --pack) -> MUST preserve skills-packs/ untouched!
  const upstreamCore = mkdtempSync(path.join(tmpdir(), 'flowdeck-upstream-core-'))
  t.after(() => rmSync(upstreamCore, { recursive: true, force: true }))
  write(upstreamCore, 'skills/LICENSE', 'MIT\n')
  write(upstreamCore, 'skills/README.md', '# Core Skills v1.3.3\n')
  write(upstreamCore, 'skills/VERSION', 'v1.3.3\n')
  write(upstreamCore, 'skills-zh/GLOSSARY.md', '# 术语表\n')
  write(upstreamCore, 'skills-zh/README.md', '# 核心技能 v1.3.3\n')
  for (const name of SKILLS) {
    const dis = name === 'teach' ? 'disable-model-invocation: true\n' : ''
    write(upstreamCore, `skills/${name}/SKILL.md`, `---\nname: ${name}\n${dis}---\n# Updated ${name}\n`)
    write(upstreamCore, `skills-zh/${name}/SKILL.md`, `---\nname: ${name}\n${dis}---\n# 更新 ${name}\n`)
  }

  const impCore = fx.run('--import', upstreamCore, '--version', 'v1.3.3')
  assert.equal(impCore.status, 0, impCore.stdout + impCore.stderr)
  assert.equal(fx.run('--verify').status, 0)

  const manifestAfterCore = fx.readManifest()
  assert.equal(manifestAfterCore.core.version, 'v1.3.3')
  assert.equal(manifestAfterCore.optionalPacks.length, 1)
  assert.equal(manifestAfterCore.optionalPacks[0].combinedSha256, packShaBeforeCoreImport)
  assert.deepEqual(readdirSync(path.join(fx.packRoot, 'en')).sort(), [...PONYTAIL_SKILLS].sort())
})
