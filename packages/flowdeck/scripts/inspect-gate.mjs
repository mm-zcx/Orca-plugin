#!/usr/bin/env node
/**
 * inspect-gate.mjs — Size and validity budget gate for the installable plugins/flowdeck package
 * (flowdeck-v1.0.md §1.3). Node built-ins only.
 *
 * Enforced limits:
 *   valid === true, errors empty
 *   fileCount <= 320, totalBytes <= 8,388,608 B (8 MiB)
 *   bundle/core.mjs <= 3,670,016 B (3.5 MiB)
 *   bundle/mcp-server.mjs <= 358,400 B (350 KiB)
 *   panel/app.js <= 786,432 B (768 KiB)
 *   panel/app.css <= 122,880 B (120 KiB)
 *   panel/index.html <= 6,144 B (6 KiB)
 *   skills/ + skills-zh/ together <= 200 files and <= 2,097,152 B (2 MiB, regular files only)
 *   skills-packs/ <= 32 files and <= 524,288 B (512 KiB, regular files only, zero symlinks)
 *   .orca/ absent inside pluginDir (prevents ignored local artifacts from polluting contentHash)
 */
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PLUGIN_REL = 'plugins/flowdeck'
const LIMITS = {
  fileCount: 320,
  totalBytes: 8_388_608, // 8 MiB
  artifacts: {
    'bundle/core.mjs': 3_670_016, // 3.5 MiB
    'bundle/mcp-server.mjs': 358_400, // 350 KiB
    'panel/app.js': 786_432, // 768 KiB
    'panel/app.css': 122_880, // 120 KiB
    'panel/index.html': 6_144, // 6 KiB
  },
  skillsFileCount: 200,
  skillsBytes: 2_097_152, // 2 MiB
  optionalPacksFileCount: 32,
  optionalPacksBytes: 524_288, // 512 KiB
}
const SKILL_DIRS = ['skills', 'skills-zh']
const OPTIONAL_PACKS_DIR = 'skills-packs'

const USAGE = `usage: node packages/flowdeck/scripts/inspect-gate.mjs [--plugin-dir <path>] [--root <repo-root>]
       node packages/flowdeck/scripts/inspect-gate.mjs --json-file <path> --plugin-dir <path>

--plugin-dir defaults to ${PLUGIN_REL} under the --root (default ${DEFAULT_ROOT}).`

function fail(message, code = 2) {
  console.error(`inspect-gate: ${message}`)
  return code
}

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function parseOptions(argv) {
  let opts
  try {
    opts = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        'json-file': { type: 'string' },
        'plugin-dir': { type: 'string' },
        root: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (err) {
    return { usageError: err.message }
  }
  if (opts.values.help) return { help: true }
  if (opts.values['json-file'] && !opts.values['plugin-dir']) {
    return { usageError: '--json-file needs --plugin-dir <path>: the saved JSON cannot say what is on disk now' }
  }
  return { values: opts.values }
}

function obtainInspectResult({ root, pluginArg, pluginDir, jsonFile }) {
  if (jsonFile) {
    const abs = path.resolve(jsonFile)
    let parsed
    try {
      parsed = JSON.parse(readFileSync(abs, 'utf8'))
    } catch (err) {
      throw new Error(`cannot read --json-file ${toPosix(jsonFile)}: ${err.message}`)
    }
    if (!parsed || typeof parsed.result !== 'object' || parsed.result === null) {
      throw new Error(`--json-file ${toPosix(jsonFile)} has no result object`)
    }
    return { result: parsed.result, source: `saved ${toPosix(jsonFile)}` }
  }
  const run = spawnSync('orca', ['plugin', 'inspect', pluginArg, '--json'], { cwd: root, encoding: 'utf8' })
  if (run.error) throw new Error(`cannot run orca: ${run.error.message}`)
  const stdout = run.stdout || ''
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  let parsed = null
  if (start >= 0 && end > start) {
    try {
      parsed = JSON.parse(stdout.slice(start, end + 1))
    } catch {
      parsed = null
    }
  }
  if (run.status !== 0 || !parsed) {
    const detail = (run.stderr || stdout).trim().split('\n')[0] || 'no output'
    throw new Error(`orca plugin inspect ${toPosix(pluginDir)} failed (exit ${run.status}): ${detail}`)
  }
  if (!parsed.result || typeof parsed.result !== 'object') {
    throw new Error('orca plugin inspect printed no result object')
  }
  return { result: parsed.result, source: `orca plugin inspect ${toPosix(pluginDir)}` }
}

function fileSize(abs) {
  let st
  try {
    st = lstatSync(abs)
  } catch (err) {
    return err.code === 'ENOENT' ? { missing: true } : { error: err.code || err.message }
  }
  if (st.isSymbolicLink()) return { error: 'symlink' }
  return st.isFile() ? { size: st.size } : { error: 'not a regular file' }
}

function walkSkills(dirAbs, relBase, out) {
  let entries
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true })
  } catch (err) {
    out.problems.push(err.code === 'ENOENT' ? `missing dir ${relBase}/` : `cannot read ${relBase}/ (${err.code || err.message})`)
    return
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = `${relBase}/${entry.name}`
    const abs = path.join(dirAbs, entry.name)
    if (entry.isDirectory()) {
      walkSkills(abs, rel, out)
    } else if (entry.isFile()) {
      out.files += 1
      out.bytes += lstatSync(abs).size
    } else {
      out.problems.push(`non-regular entry ${rel}`)
    }
  }
}

function check(name, actual, limit, ok, note) {
  return { name, actual, limit, ok: Boolean(ok), note }
}

function buildChecks(result, pluginDir) {
  const checks = []
  const errors = Array.isArray(result.errors) ? result.errors : null
  checks.push(check('valid', result.valid, 'true', result.valid === true))
  checks.push(
    check(
      'errors',
      errors === null ? 'not an array' : `${errors.length}`,
      '0 (empty)',
      errors !== null && errors.length === 0,
      errors && errors.length > 0 ? errors.map((e) => `  ${typeof e === 'string' ? e : JSON.stringify(e)}`).join('\n') : undefined,
    ),
  )
  checks.push(check('fileCount', result.fileCount, `<= ${LIMITS.fileCount}`, Number.isFinite(result.fileCount) && result.fileCount <= LIMITS.fileCount))
  checks.push(check('totalBytes', result.totalBytes, `<= ${LIMITS.totalBytes} B`, Number.isFinite(result.totalBytes) && result.totalBytes <= LIMITS.totalBytes))
  for (const [rel, limit] of Object.entries(LIMITS.artifacts)) {
    const got = fileSize(path.join(pluginDir, rel))
    const actual = got.missing ? 'missing' : got.error ? `error: ${got.error}` : `${got.size} B`
    checks.push(check(rel, actual, `<= ${limit} B`, got.size !== undefined && got.size <= limit))
  }
  const skills = { files: 0, bytes: 0, problems: [] }
  for (const dir of SKILL_DIRS) walkSkills(path.join(pluginDir, dir), dir, skills)
  const plain = skills.problems.length === 0
  const skillsNote = plain ? undefined : skills.problems.map((p) => `  ${p}`).join('\n')
  checks.push(
    check('skills/ + skills-zh/ files', plain ? String(skills.files) : 'unknown', `<= ${LIMITS.skillsFileCount}`, plain && skills.files <= LIMITS.skillsFileCount, skillsNote),
  )
  checks.push(
    check('skills/ + skills-zh/ bytes', plain ? `${skills.bytes} B` : 'unknown', `<= ${LIMITS.skillsBytes} B`, plain && skills.bytes <= LIMITS.skillsBytes, skillsNote),
  )
  const packs = { files: 0, bytes: 0, problems: [] }
  const packsRoot = path.join(pluginDir, OPTIONAL_PACKS_DIR)
  let packsExist = false
  try {
    const st = lstatSync(packsRoot)
    if (st.isSymbolicLink()) {
      packs.problems.push(`non-regular entry ${OPTIONAL_PACKS_DIR}`)
    } else if (st.isDirectory()) {
      packsExist = true
    } else {
      packs.problems.push(`non-regular entry ${OPTIONAL_PACKS_DIR}`)
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      packs.problems.push(`cannot read ${OPTIONAL_PACKS_DIR}/ (${err.code || err.message})`)
    }
  }
  if (packsExist) walkSkills(packsRoot, OPTIONAL_PACKS_DIR, packs)
  const packsPlain = packs.problems.length === 0
  const packsNote = packsPlain ? undefined : packs.problems.map((p) => `  ${p}`).join('\n')
  checks.push(
    check('skills-packs/ files', packsPlain ? String(packs.files) : 'unknown', `<= ${LIMITS.optionalPacksFileCount}`, packsPlain && packs.files <= LIMITS.optionalPacksFileCount, packsNote),
  )
  checks.push(
    check('skills-packs/ bytes', packsPlain ? `${packs.bytes} B` : 'unknown', `<= ${LIMITS.optionalPacksBytes} B`, packsPlain && packs.bytes <= LIMITS.optionalPacksBytes, packsNote),
  )
  const orcaDir = path.join(pluginDir, '.orca')
  let orcaActual = 'absent'
  let orcaOk = true
  let orcaNote
  try {
    const st = lstatSync(orcaDir)
    orcaOk = false
    const kind = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'entry'
    orcaActual = `present (${kind})`
    orcaNote = `  .orca/ pollutes contentHash; run: rm -rf ${toPosix(orcaDir)}`
  } catch (err) {
    if (err.code !== 'ENOENT') {
      orcaOk = false
      orcaActual = `error: ${err.code || err.message}`
      orcaNote = `  cannot inspect ${toPosix(orcaDir)}: ${err.code || err.message}`
    }
  }
  checks.push(check('.orca/ absent', orcaActual, 'absent', orcaOk, orcaNote))
  return checks
}

function printChecks(checks) {
  for (const c of checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(26)} actual ${String(c.actual).padEnd(14)} limit ${c.limit}`)
    if (c.note) console.log(c.note)
  }
}

function main() {
  const parsed = parseOptions(process.argv.slice(2))
  if (parsed.help) {
    console.log(USAGE)
    return 0
  }
  if (parsed.usageError) return fail(parsed.usageError)
  const opts = parsed.values
  const root = path.resolve(opts.root || DEFAULT_ROOT)
  const pluginArg = opts['plugin-dir'] || PLUGIN_REL
  const pluginDir = opts['plugin-dir'] ? path.resolve(pluginArg) : path.join(root, PLUGIN_REL)
  let obtained
  try {
    obtained = obtainInspectResult({ root, pluginArg, pluginDir, jsonFile: opts['json-file'] })
  } catch (err) {
    return fail(err.message, 1)
  }
  const checks = buildChecks(obtained.result, pluginDir)
  printChecks(checks)
  const failed = checks.filter((c) => !c.ok).length
  const rel = toPosix(path.relative(root, pluginDir))
  const what = `${rel && !rel.startsWith('..') ? rel : toPosix(pluginDir)} (${obtained.source})`
  if (failed > 0) {
    console.error(`inspect-gate FAILED: ${failed}/${checks.length} checks failed for ${what}`)
    return 1
  }
  console.log(`inspect-gate ok: ${checks.length}/${checks.length} checks passed for ${what}`)
  if (obtained.result.contentHash) console.log(`  contentHash ${obtained.result.contentHash}`)
  return 0
}

try {
  process.exitCode = main()
} catch (err) {
  console.error(`inspect-gate: ${err.message}`)
  process.exitCode = 1
}
