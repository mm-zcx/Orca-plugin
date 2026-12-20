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

function buildFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'flowdeck-skills-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pluginDir = path.join(root, 'plugins', 'flowdeck')
  const packageDir = path.join(root, 'packages', 'flowdeck')
  const en = path.join(pluginDir, 'skills')
  const zh = path.join(pluginDir, 'skills-zh')
  const tsPath = path.join(packageDir, 'src', 'shared', 'matt-skills.ts')
  const manifestPath = path.join(packageDir, 'skills-source.json')
  write(en, 'LICENSE', 'MIT\n')
  write(en, 'README.md', '# Skills\n')
  write(en, 'VERSION', 'v1.3.2\n')
  write(zh, 'GLOSSARY.md', '# 术语表\n')
  write(zh, 'README.md', '# 技能\n')
  for (const name of SKILLS) {
    write(en, `${name}/SKILL.md`, `---\nname: ${name}\n---\n`)
    write(zh, `${name}/SKILL.md`, `---\nname: ${name}\n---\n`)
  }
  writeTs(tsPath, SKILLS)
  return {
    root,
    en,
    zh,
    tsPath,
    manifestPath,
    run: (...args) => spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' }),
    readManifest: () => JSON.parse(readFileSync(manifestPath, 'utf8')),
  }
}

test('real FlowDeck repo skills-manifest --verify passes for all 27 bilingual skills', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--verify', '--root', REPO_ROOT], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /^verify ok: packages\/flowdeck\/skills-source\.json$/m)
  assert.match(res.stdout, /27 skills/)
  assert.match(res.stdout, /expectedSkillCount 27/)
})

test('rehash and verify compute deterministic hashes and catch drift & symlinks', (t) => {
  const fx = buildFixture(t)
  const rehash = fx.run('--rehash')
  assert.equal(rehash.status, 0, rehash.stdout + rehash.stderr)
  const manifest = fx.readManifest()
  assert.equal(manifest.trees.en.dir, 'plugins/flowdeck/skills')
  assert.equal(manifest.trees.zh.dir, 'plugins/flowdeck/skills-zh')
  assert.equal(manifest.trees.en.treeSha256, independentDigest(fx.en))
  assert.equal(manifest.trees.zh.treeSha256, independentDigest(fx.zh))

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
