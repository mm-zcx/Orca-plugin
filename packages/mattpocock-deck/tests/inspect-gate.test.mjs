// Runs packages/mattpocock-deck/scripts/inspect-gate.mjs against fixture JSON and fixture package
// directories only (never the real plugin directory). Plain ESM + node --test, Node built-ins only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(PACKAGE, 'scripts', 'inspect-gate.mjs');
const ARTIFACTS = {
  'bundle/core.mjs': 3_670_016,
  'bundle/mcp-server.mjs': 358_400,
  'panel/app.js': 2_621_440,
  'panel/app.css': 122_880,
  'panel/index.html': 6_144,
};
const CHECKS = ['valid', 'errors', 'fileCount', 'totalBytes', ...Object.keys(ARTIFACTS), 'skills/ + skills-zh/ files', 'skills/ + skills-zh/ bytes'];

// A file of exactly `size` bytes (sparse, so the 3.5 MiB artifacts cost nothing).
function sized(abs, size) {
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, 'x');
  truncateSync(abs, size);
}

function fixture(t, { artifacts = {}, skills = { en: [1000, 1000], zh: [500] }, result = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'inspect-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pluginDir = path.join(dir, 'plugin');
  for (const [rel, limit] of Object.entries(ARTIFACTS)) sized(path.join(pluginDir, rel), rel in artifacts ? artifacts[rel] : limit);
  for (const name of ['skills', 'skills-zh']) {
    const sizes = skills[name === 'skills' ? 'en' : 'zh'] || [];
    sizes.forEach((size, i) => sized(path.join(pluginDir, name, `skill-${i}`, 'SKILL.md'), size));
  }
  const jsonFile = path.join(dir, 'inspect.json');
  const fx = {
    dir,
    pluginDir,
    jsonFile,
    writeJson(overrides = {}) {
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
            plugin: { pluginKey: 'local.fixture', name: 'Fixture', version: '0.0.0' },
            contentHash: 'ab'.repeat(32),
            fileCount: 171,
            totalBytes: 6_031_275,
            ...overrides,
          },
        }),
      );
    },
    run(...args) {
      return spawnSync(process.execPath, [SCRIPT, '--json-file', jsonFile, '--plugin-dir', pluginDir, ...args], { encoding: 'utf8' });
    },
  };
  fx.writeJson();
  return fx;
}

function gate(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

// The status line of one check, e.g. "FAIL  panel/app.js          actual missing       limit <= 2621440 B".
function line(stdout, name) {
  const hit = stdout.split('\n').find((l) => /^(PASS|FAIL)  /.test(l) && l.slice(6, 6 + name.length) === name);
  return hit || `(no line for ${name})`;
}

test('all checks pass when every value sits exactly at its limit', (t) => {
  const fx = fixture(t, { skills: { en: Array(199).fill(1000), zh: [1_898_152] }, result: { fileCount: 300, totalBytes: 10_485_760 } });
  const run = fx.run();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const passLines = run.stdout.split('\n').filter((l) => l.startsWith('PASS  '));
  assert.deepEqual(
    passLines.map((l) => l.slice(6, 6 + 26).trim()),
    CHECKS,
  );
  assert.doesNotMatch(run.stdout, /^FAIL/m);
  assert.match(run.stdout, /^PASS  skills\/ \+ skills-zh\/ files\s+actual 200\s+limit <= 200$/m);
  assert.match(run.stdout, /^PASS  skills\/ \+ skills-zh\/ bytes\s+actual 2097152 B\s+limit <= 2097152 B$/m);
  assert.match(run.stdout, /^inspect-gate ok: 11\/11 checks passed for .*\/plugin \(saved .*inspect\.json\)$/m);
  assert.match(run.stdout, /^  contentHash abababab/m);
  assert.equal(run.stderr, '');
});

test('valid must be strictly true', (t) => {
  const fx = fixture(t);
  for (const valid of [false, 'true', 1, undefined]) {
    fx.writeJson({ valid });
    const run = fx.run();
    assert.equal(run.status, 1, `valid=${valid}: ${run.stdout}`);
    assert.match(line(run.stdout, 'valid'), new RegExp(`^FAIL  valid\\s+actual ${valid}\\s+limit true$`));
    assert.match(run.stderr, /^inspect-gate FAILED: 1\/11 checks failed/m);
  }
});

test('a non-empty errors array fails and lists the errors', (t) => {
  const fx = fixture(t);
  fx.writeJson({ errors: ['manifest: name missing', 'grants: unknown "x"'] });
  const run = fx.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'errors'), /^FAIL  errors\s+actual 2\s+limit 0 \(empty\)$/);
  assert.match(run.stdout, /^  manifest: name missing\n  grants: unknown "x"$/m);
  fx.writeJson({ errors: 'none' });
  assert.match(line(fx.run().stdout, 'errors'), /^FAIL  errors\s+actual not an array\s+limit 0 \(empty\)$/);
});

test('fileCount and totalBytes over budget each fail once', (t) => {
  const fx = fixture(t);
  fx.writeJson({ fileCount: 301 });
  let run = fx.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'fileCount'), /^FAIL  fileCount\s+actual 301\s+limit <= 300$/);
  assert.equal(run.stdout.split('\n').filter((l) => l.startsWith('FAIL')).length, 1);
  fx.writeJson({ totalBytes: 10_485_761 });
  run = fx.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'totalBytes'), /^FAIL  totalBytes\s+actual 10485761\s+limit <= 10485760 B$/);
  assert.equal(run.stdout.split('\n').filter((l) => l.startsWith('FAIL')).length, 1);
  fx.writeJson({ fileCount: '171' });
  assert.match(line(fx.run().stdout, 'fileCount'), /^FAIL  fileCount\s+actual 171\s+limit <= 300$/, 'a string is not a number');
});

for (const [rel, limit] of Object.entries(ARTIFACTS)) {
  test(`${rel} one byte over its budget fails that check only`, (t) => {
    const fx = fixture(t, { artifacts: { [rel]: limit + 1 } });
    const run = fx.run();
    assert.equal(run.status, 1, run.stdout);
    assert.match(line(run.stdout, rel), new RegExp(`^FAIL  ${rel.replace(/[./]/g, '\\$&')}\\s+actual ${limit + 1} B\\s+limit <= ${limit} B$`));
    assert.equal(run.stdout.split('\n').filter((l) => l.startsWith('FAIL')).length, 1, 'only this check fails');
    assert.match(run.stderr, /^inspect-gate FAILED: 1\/11 checks failed for .*\/plugin \(saved /m);
  });
}

test('a missing artifact fails with "missing"', (t) => {
  const fx = fixture(t);
  rmSync(path.join(fx.pluginDir, 'bundle', 'mcp-server.mjs'));
  const run = fx.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'bundle/mcp-server.mjs'), /^FAIL  bundle\/mcp-server\.mjs\s+actual missing\s+limit <= 358400 B$/);
  assert.equal(run.stdout.split('\n').filter((l) => l.startsWith('FAIL')).length, 1);
});

test('skills/ + skills-zh/: 201 files, too many bytes, a non-regular entry and a missing dir each fail', (t) => {
  const over = fixture(t, { skills: { en: Array(101).fill(1000), zh: Array(100).fill(1000) } });
  let run = over.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'skills/ + skills-zh/ files'), /^FAIL  skills\/ \+ skills-zh\/ files\s+actual 201\s+limit <= 200$/);
  assert.match(line(run.stdout, 'skills/ + skills-zh/ bytes'), /^PASS/);

  const heavy = fixture(t, { skills: { en: Array(4).fill(524_288), zh: [1] } });
  run = heavy.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'skills/ + skills-zh/ bytes'), /^FAIL  skills\/ \+ skills-zh\/ bytes\s+actual 2097153 B\s+limit <= 2097152 B$/);
  assert.match(line(run.stdout, 'skills/ + skills-zh/ files'), /^PASS/);

  const linked = fixture(t);
  symlinkSync(path.join(linked.pluginDir, 'skills', 'skill-0'), path.join(linked.pluginDir, 'skills-zh', 'link'));
  run = linked.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(line(run.stdout, 'skills/ + skills-zh/ files'), /^FAIL  skills\/ \+ skills-zh\/ files\s+actual unknown\s+limit <= 200$/);
  assert.match(run.stdout, /^  non-regular entry skills-zh\/link$/m);

  const gone = fixture(t);
  rmSync(path.join(gone.pluginDir, 'skills-zh'), { recursive: true });
  run = gone.run();
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stdout, /^  missing dir skills-zh\/$/m);
  assert.equal(run.stdout.split('\n').filter((l) => l.startsWith('FAIL')).length, 2);
});

test('default mode runs orca plugin inspect <plugin-dir> --json and accepts its JSON', (t) => {
  const fx = fixture(t);
  const dir = fx.dir;
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const log = path.join(dir, 'orca-log.json');
  const fakeOut = path.join(dir, 'orca-stdout.txt');
  writeFileSync(
    path.join(bin, 'orca'),
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "fs.writeFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));",
      "process.stdout.write(fs.readFileSync(process.env.FAKE_ORCA_STDOUT, 'utf8'));",
      "if (process.env.FAKE_ORCA_STDERR) process.stderr.write(process.env.FAKE_ORCA_STDERR);",
      'process.exitCode = Number(process.env.FAKE_ORCA_EXIT || 0);',
      '',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'orca'), 0o755);
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_ORCA_LOG: log, FAKE_ORCA_STDOUT: fakeOut };
  const repo = realpathSync(mkdtempSync(path.join(dir, 'repo')));

  // Without --plugin-dir the call is the old root script's: orca plugin inspect plugins/mattpocock-deck --json.
  writeFileSync(fakeOut, '{}');
  let run = gate(['--root', repo], env);
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), { argv: ['plugin', 'inspect', 'plugins/mattpocock-deck', '--json'], cwd: repo });

  // With --plugin-dir orca receives it as given; orca's stdout may carry leading noise.
  writeFileSync(fakeOut, `loading plugin\n${readFileSync(fx.jsonFile, 'utf8')}\n`);
  run = gate(['--root', repo, '--plugin-dir', fx.pluginDir], env);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), { argv: ['plugin', 'inspect', fx.pluginDir, '--json'], cwd: repo });
  assert.match(run.stdout, /^inspect-gate ok: 11\/11 checks passed for .*inspect-gate-.*\/plugin \(orca plugin inspect .*\/plugin\)$/m);

  // Non-zero exit or unparseable output from orca is a failure with the reason on stderr.
  writeFileSync(fakeOut, 'plugin: manifest is not valid JSON');
  run = gate(['--root', repo, '--plugin-dir', fx.pluginDir], { ...env, FAKE_ORCA_EXIT: '3' });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '', 'no checks printed without an inspect result');
  assert.match(run.stderr, /^inspect-gate: orca plugin inspect .*\/plugin failed \(exit 3\): plugin: manifest is not valid JSON$/m);
  writeFileSync(fakeOut, 'all good');
  run = gate(['--root', repo, '--plugin-dir', fx.pluginDir], env);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^inspect-gate: orca plugin inspect .*\/plugin failed \(exit 0\): all good$/m);
});

test('usage: --json-file needs --plugin-dir, --help exits 0, unknown options are rejected', (t) => {
  let run = gate(['--json-file', '/tmp/orca-mattpocock-s1/baseline/inspect-v0.1.json']);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /^inspect-gate: --json-file needs --plugin-dir <path>/m);
  run = gate(['--help']);
  assert.equal(run.status, 0);
  assert.match(run.stdout, /^usage: node packages\/mattpocock-deck\/scripts\/inspect-gate\.mjs/m);
  run = gate(['--bogus']);
  assert.equal(run.status, 2);
  run = gate(['--json-file', '/nonexistent/inspect.json', '--plugin-dir', '/tmp']);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^inspect-gate: cannot read --json-file \/nonexistent\/inspect\.json: ENOENT/m);
  const dir = mkdtempSync(path.join(tmpdir(), 'inspect-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const noResult = path.join(dir, 'no-result.json');
  writeFileSync(noResult, '{"ok":true}');
  run = gate(['--json-file', noResult, '--plugin-dir', '/tmp']);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^inspect-gate: --json-file .* has no result object$/m);
});
