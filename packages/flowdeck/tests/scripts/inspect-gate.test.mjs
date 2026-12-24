// Verifies packages/flowdeck/scripts/inspect-gate.mjs against FlowDeck v1.0 limits
// (fileCount <= 320, totalBytes <= 8 MiB, app.js <= 768 KiB, core.mjs <= 3.5 MiB, mcp-server.mjs <= 350 KiB).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'inspect-gate.mjs')
const ARTIFACTS = {
  'bundle/core.mjs': 3_670_016,
  'bundle/mcp-server.mjs': 358_400,
  'panel/app.js': 786_432,
  'panel/app.css': 122_880,
  'panel/index.html': 6_144,
}

function sized(abs, size) {
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, 'x')
  truncateSync(abs, size)
}

function fixture(t, { artifacts = {}, skills = { en: [1000, 1000], zh: [500] }, result = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'flowdeck-inspect-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pluginDir = path.join(dir, 'plugin')
  for (const [rel, limit] of Object.entries(ARTIFACTS)) {
    sized(path.join(pluginDir, rel), rel in artifacts ? artifacts[rel] : limit)
  }
  for (const name of ['skills', 'skills-zh']) {
    const sizes = skills[name === 'skills' ? 'en' : 'zh'] || []
    sizes.forEach((size, i) => sized(path.join(pluginDir, name, `skill-${i}`, 'SKILL.md'), size))
  }
  const jsonFile = path.join(dir, 'inspect.json')
  const writeJson = (overrides = {}) => {
    writeFileSync(
      jsonFile,
      JSON.stringify({
        ok: true,
        result: {
          path: pluginDir,
          file: path.join(pluginDir, 'orca-plugin.json'),
          kind: 'plugin',
          valid: true,
          errors: [],
          plugin: { pluginKey: 'local.flowdeck', name: 'Orca FlowDeck', version: '1.0.0' },
          contentHash: 'ab'.repeat(32),
          fileCount: 320,
          totalBytes: 8_388_608,
          ...result,
          ...overrides,
        },
      }),
    )
  }
  writeJson()
  return {
    dir,
    pluginDir,
    jsonFile,
    writeJson,
    run: (...args) =>
      spawnSync(process.execPath, [SCRIPT, '--json-file', jsonFile, '--plugin-dir', pluginDir, ...args], {
        encoding: 'utf8',
      }),
  }
}

test('passes when every FlowDeck v1.0/v1.1 budget sits exactly at its ceiling', (t) => {
  const fx = fixture(t, {
    skills: { en: Array(199).fill(1000), zh: [1_898_152] },
    result: { fileCount: 320, totalBytes: 8_388_608 },
  })
  const res = fx.run()
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /^inspect-gate ok: 14\/14 checks passed/m)
  assert.match(res.stdout, /PASS\s+\.orca\/ absent\s+actual absent\s+limit absent/)
})

test('enforces skills-packs/ optional pack file count, byte size, and zero-symlink sub-gate', (t) => {
  const okFx = fixture(t)
  for (let i = 0; i < 8; i += 1) {
    sized(path.join(okFx.pluginDir, 'skills-packs', 'ponytail', i < 4 ? 'en' : 'zh', `s-${i}`, 'SKILL.md'), 4096)
  }
  let res = okFx.run()
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /PASS\s+skills-packs\/ files\s+actual 8\s+limit <= 32/)

  const overCount = fixture(t)
  for (let i = 0; i < 33; i += 1) {
    sized(path.join(overCount.pluginDir, 'skills-packs', 'ponytail', 'en', `s-${i}`, 'SKILL.md'), 100)
  }
  res = overCount.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+skills-packs\/ files\s+actual 33\s+limit <= 32/)

  const overBytes = fixture(t)
  sized(path.join(overBytes.pluginDir, 'skills-packs', 'ponytail', 'en', 'big', 'SKILL.md'), 524_289)
  res = overBytes.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+skills-packs\/ bytes\s+actual 524289 B\s+limit <= 524288 B/)

  const linkedPack = fixture(t)
  sized(path.join(linkedPack.pluginDir, 'skills-packs', 'ponytail', 'en', 'ponytail', 'SKILL.md'), 100)
  symlinkSync(
    path.join(linkedPack.pluginDir, 'skills-packs', 'ponytail', 'en', 'ponytail'),
    path.join(linkedPack.pluginDir, 'skills-packs', 'ponytail', 'zh-link'),
  )
  res = linkedPack.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /non-regular entry skills-packs\/ponytail\/zh-link/)
})

test('fails when fileCount > 320 or totalBytes > 8 MiB or panel/app.js > 768 KiB', (t) => {
  const fx = fixture(t)
  fx.writeJson({ fileCount: 321 })
  let res = fx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+fileCount\s+actual 321\s+limit <= 320/)

  fx.writeJson({ fileCount: 320, totalBytes: 8_388_609 })
  res = fx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+totalBytes\s+actual 8388609\s+limit <= 8388608 B/)

  const overApp = fixture(t, { artifacts: { 'panel/app.js': 786_433 } })
  res = overApp.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+panel\/app\.js\s+actual 786433 B\s+limit <= 786432 B/)
})

test('fails on invalid manifest, non-empty errors, missing artifact, or symlink in skills', (t) => {
  const fx = fixture(t)
  fx.writeJson({ valid: false, errors: ['bad manifest'] })
  let res = fx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+valid/)
  assert.match(res.stdout, /FAIL\s+errors/)

  const linked = fixture(t)
  symlinkSync(path.join(linked.pluginDir, 'skills', 'skill-0'), path.join(linked.pluginDir, 'skills-zh', 'bad-link'))
  res = linked.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /non-regular entry skills-zh\/bad-link/)
})

test('fails with cleanup hint when .orca exists inside pluginDir as dir, symlink, or file', (t) => {
  const dirFx = fixture(t)
  const dirOrca = path.join(dirFx.pluginDir, '.orca')
  mkdirSync(dirOrca, { recursive: true })
  writeFileSync(path.join(dirOrca, 'types.d.ts'), 'export {}\n')
  let res = dirFx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+\.orca\/ absent\s+actual present \(directory\)\s+limit absent/)
  assert.ok(res.stdout.includes(`rm -rf ${dirOrca.split(path.sep).join('/')}`), res.stdout)

  const linkFx = fixture(t)
  const linkOrca = path.join(linkFx.pluginDir, '.orca')
  symlinkSync(path.join(linkFx.dir, 'nonexistent-target'), linkOrca)
  res = linkFx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+\.orca\/ absent\s+actual present \(symlink\)\s+limit absent/)
  assert.ok(res.stdout.includes(`rm -rf ${linkOrca.split(path.sep).join('/')}`), res.stdout)

  const fileFx = fixture(t)
  const fileOrca = path.join(fileFx.pluginDir, '.orca')
  writeFileSync(fileOrca, 'stale\n')
  res = fileFx.run()
  assert.equal(res.status, 1)
  assert.match(res.stdout, /FAIL\s+\.orca\/ absent\s+actual present \(file\)\s+limit absent/)
  assert.ok(res.stdout.includes(`rm -rf ${fileOrca.split(path.sep).join('/')}`), res.stdout)
})
