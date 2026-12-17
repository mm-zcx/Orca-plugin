#!/usr/bin/env node
/**
 * inspect-gate.mjs — size and validity budget gate for the installable plugins/mattpocock-deck package
 * (spec v0.2 §2.5). Node built-ins only.
 *
 * The inspect result comes from one of two places:
 *   default               runs `orca plugin inspect <plugin-dir> --json` (never the network)
 *   --json-file <path>    reads a saved inspect JSON instead (offline tests); needs --plugin-dir
 * The JSON has the shape { ok, result: { valid, errors, fileCount, totalBytes, contentHash, path, plugin, kind, file } }.
 * `valid`, `errors`, `fileCount` and `totalBytes` are checked as reported; the per-artifact and skill-tree
 * budgets are measured on disk under the plugin directory, so a saved JSON cannot vouch for them.
 *
 * Checks (exit 1 on any FAIL, on a missing artifact, and when the inspect result cannot be obtained):
 *   valid === true, errors empty
 *   fileCount <= 300, totalBytes <= 10,485,760
 *   bundle/core.mjs <= 3,670,016 B   bundle/mcp-server.mjs <= 358,400 B   panel/app.js <= 2,621,440 B
 *   panel/app.css <= 122,880 B       panel/index.html <= 6,144 B
 *   skills/ + skills-zh/ together <= 200 files and <= 2,097,152 B (regular files only; anything else fails)
 *
 * Options
 *   --json-file <path>   read a saved inspect JSON instead of running orca (requires --plugin-dir)
 *   --plugin-dir <path>  the package directory to inspect and measure (default: plugins/mattpocock-deck)
 *   --root <repo-root>   default: the repo root resolved from this file's own location
 *   --help
 */
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PLUGIN_REL = 'plugins/mattpocock-deck';
const LIMITS = {
  fileCount: 300,
  totalBytes: 10_485_760,
  artifacts: {
    'bundle/core.mjs': 3_670_016,
    'bundle/mcp-server.mjs': 358_400,
    'panel/app.js': 2_621_440,
    'panel/app.css': 122_880,
    'panel/index.html': 6_144,
  },
  skillsFileCount: 200,
  skillsBytes: 2_097_152,
};
const SKILL_DIRS = ['skills', 'skills-zh'];

const USAGE = `usage: node packages/mattpocock-deck/scripts/inspect-gate.mjs [--plugin-dir <path>] [--root <repo-root>]
       node packages/mattpocock-deck/scripts/inspect-gate.mjs --json-file <path> --plugin-dir <path>

--plugin-dir defaults to ${PLUGIN_REL} under the --root (default ${DEFAULT_ROOT}).`;

function fail(message, code = 2) {
  console.error(`inspect-gate: ${message}`);
  return code;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function parseOptions(argv) {
  let opts;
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
    });
  } catch (err) {
    return { usageError: err.message };
  }
  if (opts.values.help) return { help: true };
  if (opts.values['json-file'] && !opts.values['plugin-dir']) {
    return { usageError: '--json-file needs --plugin-dir <path>: the saved JSON cannot say what is on disk now' };
  }
  return { values: opts.values };
}

// Runs `orca plugin inspect <dir> --json` (or reads the saved JSON) and returns the `result` object.
function obtainInspectResult({ root, pluginArg, pluginDir, jsonFile }) {
  if (jsonFile) {
    const abs = path.resolve(jsonFile);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(abs, 'utf8'));
    } catch (err) {
      throw new Error(`cannot read --json-file ${toPosix(jsonFile)}: ${err.message}`);
    }
    if (!parsed || typeof parsed.result !== 'object' || parsed.result === null) {
      throw new Error(`--json-file ${toPosix(jsonFile)} has no result object`);
    }
    return { result: parsed.result, source: `saved ${toPosix(jsonFile)}` };
  }
  const run = spawnSync('orca', ['plugin', 'inspect', pluginArg, '--json'], { cwd: root, encoding: 'utf8' });
  if (run.error) throw new Error(`cannot run orca: ${run.error.message}`);
  const stdout = run.stdout || '';
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  let parsed = null;
  if (start >= 0 && end > start) {
    try {
      parsed = JSON.parse(stdout.slice(start, end + 1));
    } catch {
      parsed = null;
    }
  }
  if (run.status !== 0 || !parsed) {
    const detail = (run.stderr || stdout).trim().split('\n')[0] || `no output`;
    throw new Error(`orca plugin inspect ${toPosix(pluginDir)} failed (exit ${run.status}): ${detail}`);
  }
  if (!parsed.result || typeof parsed.result !== 'object') {
    throw new Error(`orca plugin inspect printed no result object`);
  }
  return { result: parsed.result, source: `orca plugin inspect ${toPosix(pluginDir)}` };
}

function fileSize(abs) {
  let st;
  try {
    st = lstatSync(abs);
  } catch (err) {
    return err.code === 'ENOENT' ? { missing: true } : { error: err.code || err.message };
  }
  if (st.isSymbolicLink()) return { error: 'symlink' };
  return st.isFile() ? { size: st.size } : { error: 'not a regular file' };
}

function walkSkills(dirAbs, relBase, out) {
  let entries;
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true });
  } catch (err) {
    out.problems.push(err.code === 'ENOENT' ? `missing dir ${relBase}/` : `cannot read ${relBase}/ (${err.code || err.message})`);
    return;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = `${relBase}/${entry.name}`;
    const abs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walkSkills(abs, rel, out);
    } else if (entry.isFile()) {
      out.files += 1;
      out.bytes += lstatSync(abs).size;
    } else {
      out.problems.push(`non-regular entry ${rel}`);
    }
  }
}

function check(name, actual, limit, ok, note) {
  return { name, actual, limit, ok: Boolean(ok), note };
}

function buildChecks(result, pluginDir) {
  const checks = [];
  const errors = Array.isArray(result.errors) ? result.errors : null;
  checks.push(check('valid', result.valid, 'true', result.valid === true));
  checks.push(
    check(
      'errors',
      errors === null ? 'not an array' : `${errors.length}`,
      '0 (empty)',
      errors !== null && errors.length === 0,
      errors && errors.length > 0 ? errors.map((e) => `  ${typeof e === 'string' ? e : JSON.stringify(e)}`).join('\n') : undefined,
    ),
  );
  checks.push(check('fileCount', result.fileCount, `<= ${LIMITS.fileCount}`, Number.isFinite(result.fileCount) && result.fileCount <= LIMITS.fileCount));
  checks.push(check('totalBytes', result.totalBytes, `<= ${LIMITS.totalBytes} B`, Number.isFinite(result.totalBytes) && result.totalBytes <= LIMITS.totalBytes));
  for (const [rel, limit] of Object.entries(LIMITS.artifacts)) {
    const got = fileSize(path.join(pluginDir, rel));
    const actual = got.missing ? 'missing' : got.error ? `error: ${got.error}` : `${got.size} B`;
    checks.push(check(rel, actual, `<= ${limit} B`, got.size !== undefined && got.size <= limit));
  }
  const skills = { files: 0, bytes: 0, problems: [] };
  for (const dir of SKILL_DIRS) walkSkills(path.join(pluginDir, dir), dir, skills);
  const plain = skills.problems.length === 0;
  const skillsNote = plain ? undefined : skills.problems.map((p) => `  ${p}`).join('\n');
  checks.push(
    check('skills/ + skills-zh/ files', plain ? String(skills.files) : 'unknown', `<= ${LIMITS.skillsFileCount}`, plain && skills.files <= LIMITS.skillsFileCount, skillsNote),
  );
  checks.push(
    check('skills/ + skills-zh/ bytes', plain ? `${skills.bytes} B` : 'unknown', `<= ${LIMITS.skillsBytes} B`, plain && skills.bytes <= LIMITS.skillsBytes, skillsNote),
  );
  return checks;
}

function printChecks(checks) {
  for (const c of checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(26)} actual ${String(c.actual).padEnd(14)} limit ${c.limit}`);
    if (c.note) console.log(c.note);
  }
}

function main() {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.usageError) return fail(parsed.usageError);
  const opts = parsed.values;
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  // orca is run from --root with the default relative path (same call as the old root inspect:deck script);
  // an explicit --plugin-dir goes to orca as given and is measured relative to the current directory.
  const pluginArg = opts['plugin-dir'] || PLUGIN_REL;
  const pluginDir = opts['plugin-dir'] ? path.resolve(pluginArg) : path.join(root, PLUGIN_REL);
  let obtained;
  try {
    obtained = obtainInspectResult({ root, pluginArg, pluginDir, jsonFile: opts['json-file'] });
  } catch (err) {
    return fail(err.message, 1);
  }
  const checks = buildChecks(obtained.result, pluginDir);
  printChecks(checks);
  const failed = checks.filter((c) => !c.ok).length;
  const rel = toPosix(path.relative(root, pluginDir));
  const what = `${rel && !rel.startsWith('..') ? rel : toPosix(pluginDir)} (${obtained.source})`;
  if (failed > 0) {
    console.error(`inspect-gate FAILED: ${failed}/${checks.length} checks failed for ${what}`);
    return 1;
  }
  console.log(`inspect-gate ok: ${checks.length}/${checks.length} checks passed for ${what}`);
  if (obtained.result.contentHash) console.log(`  contentHash ${obtained.result.contentHash}`);
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`inspect-gate: ${err.message}`);
  process.exitCode = 1;
}
