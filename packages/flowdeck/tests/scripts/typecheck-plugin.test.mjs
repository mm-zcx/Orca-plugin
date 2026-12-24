// Verifies typecheck-plugin.mjs keeps typings strictly in os.tmpdir(), cleans up
// temp directories on both success and failure, and never leaves plugins/flowdeck/.orca/.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { runPluginTypecheck } from '../../scripts/typecheck-plugin.mjs'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..')
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'flowdeck')

function createTempPluginFixture(tmpBase, srcCode) {
  const pluginDir = path.join(tmpBase, 'fixture-plugin')
  mkdirSync(path.join(pluginDir, 'src'), { recursive: true })
  writeFileSync(
    path.join(pluginDir, 'orca-plugin.json'),
    JSON.stringify({ manifestVersion: 2, id: 'fixture-plugin', name: 'Fixture', version: '0.0.1' }, null, 2),
    'utf8',
  )
  writeFileSync(
    path.join(pluginDir, 'tsconfig.json'),
    JSON.stringify(
      {
        extends: './.orca/types/tsconfig.json',
        compilerOptions: {
          strict: true,
          allowImportingTsExtensions: true,
          noEmit: true,
          typeRoots: ['./.orca/types', path.join(PACKAGE_ROOT, 'node_modules', '@types')],
          types: ['orca', 'orca-host', 'orca-frame', 'orca-worker', 'orca-services', 'orca-testing', 'node'],
        },
        include: ['src'],
      },
      null,
      2,
    ),
    'utf8',
  )
  writeFileSync(path.join(pluginDir, 'src', 'index.ts'), srcCode, 'utf8')
  return pluginDir
}

test('typecheck-plugin cleans temp dir and leaves .orca/ absent on success', async () => {
  const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'fd-tc-test-ok-'))
  const tmpParent = path.join(tmpBase, 'staging')
  mkdirSync(tmpParent, { recursive: true })
  try {
    const pluginDir = createTempPluginFixture(tmpBase, 'export const answer: number = 42\n')
    const res = await runPluginTypecheck({
      root: REPO_ROOT,
      pluginDir,
      tmpParent,
      onStdout: () => {},
      onStderr: () => {},
    })
    assert.equal(res.ok, true)
    assert.equal(res.exitCode, 0)
    assert.equal(res.errorCount, 0)
    assert.equal(existsSync(res.tmpDir), false, 'temp staging dir must be removed after success')
    assert.deepEqual(readdirSync(tmpParent), [], 'no temp staging dirs should remain')
    assert.equal(existsSync(path.join(pluginDir, '.orca')), false, 'fixture pluginDir/.orca must remain absent')
    assert.equal(existsSync(path.join(PLUGIN_ROOT, '.orca')), false, 'plugins/flowdeck/.orca must remain absent')
  } finally {
    rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('typecheck-plugin cleans temp dir and leaves .orca/ absent on tsc failure', async () => {
  const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'fd-tc-test-fail-'))
  const tmpParent = path.join(tmpBase, 'staging')
  mkdirSync(tmpParent, { recursive: true })
  try {
    const pluginDir = createTempPluginFixture(tmpBase, 'export const broken: number = "nope"\n')
    const res = await runPluginTypecheck({
      root: REPO_ROOT,
      pluginDir,
      tmpParent,
      onStdout: () => {},
      onStderr: () => {},
    })
    assert.equal(res.ok, false)
    assert.notEqual(res.exitCode, 0)
    assert.equal(res.errorCount, 1)
    assert.equal(existsSync(res.tmpDir), false, 'temp staging dir must be removed after tsc failure')
    assert.deepEqual(readdirSync(tmpParent), [], 'no temp staging dirs should remain')
    assert.equal(existsSync(path.join(pluginDir, '.orca')), false, 'fixture pluginDir/.orca must remain absent')
  } finally {
    rmSync(tmpBase, { recursive: true, force: true })
  }
})

test('typecheck-plugin rejects pre-existing .orca/ directory', async () => {
  const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'fd-tc-test-dirty-'))
  const tmpParent = path.join(tmpBase, 'staging')
  mkdirSync(tmpParent, { recursive: true })
  try {
    const pluginDir = createTempPluginFixture(tmpBase, 'export const ok = true\n')
    mkdirSync(path.join(pluginDir, '.orca'), { recursive: true })
    await assert.rejects(
      () =>
        runPluginTypecheck({
          root: REPO_ROOT,
          pluginDir,
          tmpParent,
          onStdout: () => {},
          onStderr: () => {},
        }),
      /\.orca must be absent \(before typecheck\)/,
    )
    assert.deepEqual(readdirSync(tmpParent), [], 'must fail before creating staging dir')
  } finally {
    rmSync(tmpBase, { recursive: true, force: true })
  }
})
