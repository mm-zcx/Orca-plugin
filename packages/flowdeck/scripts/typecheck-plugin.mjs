#!/usr/bin/env node
/**
 * typecheck-plugin.mjs — Isolated strict TypeScript check for plugins/flowdeck.
 *
 * Generates Orca plugin typings (`orca plugin types <tmpDir>`) strictly inside an
 * `os.tmpdir()` staging directory, runs `tsc --noEmit` matching
 * `plugins/flowdeck/tsconfig.json`, always cleans up the temp directory (including
 * on failure and SIGINT/SIGTERM), and fails if `plugins/flowdeck/.orca` exists
 * before or after the run.
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PLUGIN_REL = 'plugins/flowdeck'
const DEFAULT_TSC_REL = path.join('packages', 'flowdeck', 'node_modules', 'typescript', 'bin', 'tsc')
const TEMP_PREFIX = 'flowdeck-typecheck-'
const TS_ERROR_RE = /: error TS\d+:/

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function assertDotOrcaAbsent(pluginDir, phase) {
  const orcaPath = path.join(pluginDir, '.orca')
  try {
    const st = lstatSync(orcaPath)
    const kind = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'entry'
    throw new Error(
      `${toPosix(orcaPath)} must be absent (${phase}), found ${kind}. Remove it with: rm -rf ${toPosix(orcaPath)}`,
    )
  } catch (err) {
    if (err && err.code === 'ENOENT') return
    throw err
  }
}

function cleanupTempDir(tmpDir) {
  if (!tmpDir) return
  try {
    rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup; caller verifies absence separately when needed.
  }
}

function runChild(command, args, opts, state) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env ?? process.env,
    })
    state.activeChild = child
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('error', (err) => {
      if (state.activeChild === child) state.activeChild = null
      reject(err)
    })
    child.once('close', (code, signal) => {
      if (state.activeChild === child) state.activeChild = null
      resolve({ status: code ?? (signal ? 1 : 0), signal, stdout, stderr })
    })
  })
}

function resolvePluginTsconfig(pluginDir, typesDir) {
  const tsconfigPath = path.join(pluginDir, 'tsconfig.json')
  const raw = JSON.parse(readFileSync(tsconfigPath, 'utf8'))
  const compilerOptions = { ...(raw.compilerOptions ?? {}) }

  if (compilerOptions.strict !== true) {
    throw new Error(`${toPosix(tsconfigPath)} must set compilerOptions.strict = true`)
  }
  if (compilerOptions.noEmit !== true) {
    throw new Error(`${toPosix(tsconfigPath)} must set compilerOptions.noEmit = true`)
  }
  if (compilerOptions.allowJs === true) {
    throw new Error(`${toPosix(tsconfigPath)} must not set compilerOptions.allowJs = true`)
  }

  const rawTypeRoots = Array.isArray(compilerOptions.typeRoots) ? compilerOptions.typeRoots : ['./.orca/types']
  compilerOptions.typeRoots = rawTypeRoots.map((entry) => {
    const normalized = String(entry).replace(/\\/g, '/').replace(/^\.\//, '')
    if (normalized === '.orca/types' || normalized === '.orca/types/') {
      return typesDir
    }
    return path.resolve(pluginDir, entry)
  })

  const rawInclude = Array.isArray(raw.include) ? raw.include : ['src']
  const include = rawInclude.map((entry) => path.resolve(pluginDir, entry))

  return {
    extends: path.join(typesDir, 'tsconfig.json'),
    compilerOptions,
    include,
  }
}

export async function runPluginTypecheck(options = {}) {
  const root = path.resolve(options.root ?? DEFAULT_ROOT)
  const pluginDir = path.resolve(options.pluginDir ?? path.join(root, PLUGIN_REL))
  const orcaBin = options.orcaBin ?? 'orca'
  const tscBin = path.resolve(options.tscBin ?? path.join(root, DEFAULT_TSC_REL))
  const tmpParent = options.tmpParent ?? os.tmpdir()
  const onStdout = options.onStdout ?? ((text) => process.stdout.write(text))
  const onStderr = options.onStderr ?? ((text) => process.stderr.write(text))

  assertDotOrcaAbsent(pluginDir, 'before typecheck')

  const manifestPath = path.join(pluginDir, 'orca-plugin.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`missing plugin manifest: ${toPosix(manifestPath)}`)
  }
  if (!existsSync(tscBin)) {
    throw new Error(`missing TypeScript compiler: ${toPosix(tscBin)} (run npm ci in packages/flowdeck)`)
  }

  const tmpDir = mkdtempSync(path.join(tmpParent, TEMP_PREFIX))
  const state = { activeChild: null }
  const handleSignal = (sig, code) => {
    if (state.activeChild && !state.activeChild.killed) {
      try {
        state.activeChild.kill(sig)
      } catch {
        // Ignore already-exited child.
      }
    }
    cleanupTempDir(tmpDir)
    process.exit(code)
  }
  const onSigint = () => handleSignal('SIGINT', 130)
  const onSigterm = () => handleSignal('SIGTERM', 143)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)

  try {
    copyFileSync(manifestPath, path.join(tmpDir, 'orca-plugin.json'))

    const typesRun = await runChild(orcaBin, ['plugin', 'types', tmpDir], { cwd: root, env: options.env }, state)
    if (typesRun.status !== 0) {
      const detail = (typesRun.stderr || typesRun.stdout).trim() || `exit ${typesRun.status}`
      throw new Error(`orca plugin types failed (${typesRun.status}): ${detail}`)
    }

    const typesDir = path.join(tmpDir, '.orca', 'types')
    const baseTsconfigPath = path.join(typesDir, 'tsconfig.json')
    if (!existsSync(baseTsconfigPath)) {
      throw new Error(`orca plugin types did not generate ${toPosix(baseTsconfigPath)}`)
    }

    const resolvedTsconfig = resolvePluginTsconfig(pluginDir, typesDir)
    const tmpTsconfigPath = path.join(tmpDir, 'tsconfig.plugin.json')
    writeFileSync(tmpTsconfigPath, `${JSON.stringify(resolvedTsconfig, null, 2)}\n`, 'utf8')

    const tscRun = await runChild(
      process.execPath,
      [tscBin, '-p', tmpTsconfigPath, '--noEmit', '--pretty', 'false'],
      { cwd: root, env: options.env },
      state,
    )
    if (tscRun.stdout) onStdout(tscRun.stdout)
    if (tscRun.stderr) onStderr(tscRun.stderr)

    const combined = `${tscRun.stdout}\n${tscRun.stderr}`
    const errorCount = combined.split(/\r?\n/).filter((line) => TS_ERROR_RE.test(line)).length

    return {
      ok: tscRun.status === 0 && errorCount === 0,
      exitCode: tscRun.status,
      errorCount,
      tmpDir,
      stdout: tscRun.stdout,
      stderr: tscRun.stderr,
    }
  } finally {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
    cleanupTempDir(tmpDir)
    assertDotOrcaAbsent(pluginDir, 'after typecheck')
  }
}

async function main() {
  const { values } = parseArgs({
    allowPositionals: false,
    options: {
      root: { type: 'string' },
      'plugin-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log('usage: node packages/flowdeck/scripts/typecheck-plugin.mjs [--plugin-dir <path>] [--root <repo-root>]')
    return 0
  }
  const result = await runPluginTypecheck({
    root: values.root,
    pluginDir: values['plugin-dir'],
  })
  if (!result.ok) {
    console.error(`typecheck-plugin FAILED: ${result.errorCount} error(s) (exit ${result.exitCode}; temp dir cleaned, .orca/ absent)`)
    return result.exitCode || 1
  }
  console.log('typecheck-plugin ok: 0 errors (temp dir cleaned, .orca/ absent)')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main()
  } catch (err) {
    console.error(`typecheck-plugin: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}
