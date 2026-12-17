// Ticket #12 (v0.2 spec §8.1): the worker and the MCP process must resolve the data directory with
// one rule — ORCA_MPD_DATA_DIR → the `dataDir` setting → <home>/.orca/mattpocock-deck. The rule exists
// as hand copies because the installed plugin cannot import the build workspace: the worker's copy
// (plugins/mattpocock-deck/src/data-dir.ts), the engine's copy (src/shared/plugin-data-dir.ts), the MCP
// server's pointer read (src/mcp/data-dir-pointer.ts + resolveThinMcpDataDir) and the manifest's inline
// launch script. This file pins every copy to the same answer for each path of the rule.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  dataDirPointerPath as workerPointerPath,
  defaultDataDir as workerDefaultDataDir,
  expandDataDirSetting as workerExpandSetting,
  resolveDataDirRule,
  resolveRealHomeDir,
  syncDataDirPointer,
} from '../../../plugins/mattpocock-deck/src/data-dir.ts';
import { deckDataDirPointerPath as mcpPointerPath, readDeckDataDirPointer } from '../src/mcp/data-dir-pointer.ts';
import { resolveThinMcpDataDir } from '../src/mcp/server.ts';
import {
  DECK_DATA_DIR_ENV,
  defaultDeckDataDir,
  expandDeckDataDirSetting,
  resolveDeckDataDir,
  resolveDeckDataDirPointerPath,
} from '../src/shared/plugin-data-dir.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MANIFEST = path.join(REPO_ROOT, 'plugins', 'mattpocock-deck', 'orca-plugin.json');

interface Case {
  name: string;
  env: Record<string, string | undefined>;
  setting: string | null | undefined;
  source: 'env' | 'setting' | 'default';
  expected: string;
}

const HOME = '/home/deck-user';

function ruleCases(): Case[] {
  return [
    { name: 'environment variable only', env: { [DECK_DATA_DIR_ENV]: '/srv/deck-data' }, setting: null, source: 'env', expected: '/srv/deck-data' },
    { name: 'environment variable wins over the setting', env: { [DECK_DATA_DIR_ENV]: '/srv/deck-data' }, setting: '/opt/deck-data', source: 'env', expected: '/srv/deck-data' },
    { name: 'a blank environment variable is not set', env: { [DECK_DATA_DIR_ENV]: '   ' }, setting: '/opt/deck-data', source: 'setting', expected: '/opt/deck-data' },
    { name: 'setting only, absolute', env: {}, setting: '/opt/deck-data', source: 'setting', expected: '/opt/deck-data' },
    { name: 'setting is ~', env: {}, setting: '~', source: 'setting', expected: HOME },
    { name: 'setting is ~/deck', env: {}, setting: '~/deck', source: 'setting', expected: path.join(HOME, 'deck') },
    { name: 'setting with surrounding blanks', env: {}, setting: '  /opt/deck-data  ', source: 'setting', expected: '/opt/deck-data' },
    { name: 'empty setting falls through to the default', env: {}, setting: '', source: 'default', expected: path.join(HOME, '.orca', 'mattpocock-deck') },
    { name: 'nothing set: the default', env: {}, setting: undefined, source: 'default', expected: path.join(HOME, '.orca', 'mattpocock-deck') },
    { name: 'a relative setting is resolved, not rejected', env: {}, setting: 'deck-data', source: 'setting', expected: path.resolve('deck-data') },
  ];
}

test('deck data dir: the worker copy and the engine copy agree for every path of the rule', () => {
  assert.equal(DECK_DATA_DIR_ENV, 'ORCA_MPD_DATA_DIR');
  for (const testCase of ruleCases()) {
    const worker = resolveDataDirRule({ env: testCase.env, setting: testCase.setting, homeDir: HOME });
    const engine = resolveDeckDataDir({ env: testCase.env, setting: testCase.setting, homeDir: HOME });
    assert.equal(worker.source, testCase.source, `${testCase.name}: worker source`);
    assert.equal(engine.source, testCase.source, `${testCase.name}: engine source`);
    assert.equal(worker.dataDir, testCase.expected, `${testCase.name}: worker path`);
    assert.equal(path.resolve(engine.dataDir), testCase.expected, `${testCase.name}: engine path (resolved)`);
    assert.equal(worker.dataDir, path.resolve(engine.dataDir), `${testCase.name}: worker and engine`);
  }
});

test('deck data dir: the ~ expansion, the default directory and the pointer path are the same in both copies', () => {
  for (const setting of ['~', '~/', '~/deck', '~/a/b', '/abs/path', 'rel/path']) {
    assert.equal(workerExpandSetting(setting, HOME), path.resolve(expandDeckDataDirSetting(setting, HOME)), setting);
  }
  assert.equal(workerExpandSetting('', HOME), '');
  assert.equal(workerExpandSetting(null, HOME), '');
  assert.equal(workerDefaultDataDir(HOME), path.resolve(defaultDeckDataDir(HOME)));
  assert.equal(workerDefaultDataDir(HOME), '/home/deck-user/.orca/mattpocock-deck');
  assert.equal(workerPointerPath(HOME), path.resolve(resolveDeckDataDirPointerPath(HOME)));
  assert.equal(workerPointerPath(HOME), mcpPointerPath(HOME));
  assert.equal(workerPointerPath(HOME), '/home/deck-user/.orca/mattpocock-deck/data-dir.json');
  // No home: the engine copy has no answer rather than inventing one.
  assert.equal(defaultDeckDataDir(''), '');
  assert.equal(resolveDeckDataDirPointerPath(null), '');
  assert.equal(resolveDeckDataDir({ env: {}, homeDir: '' }).dataDir, '');
});

test('deck data dir: the real home is ORCA_MPD_REAL_HOME when set, else the system home', () => {
  assert.equal(resolveRealHomeDir({ ORCA_MPD_REAL_HOME: '/tmp/injected-home' }), '/tmp/injected-home');
  assert.equal(resolveRealHomeDir({ ORCA_MPD_REAL_HOME: '  ' }), os.homedir());
  assert.equal(resolveRealHomeDir({}), os.homedir());
});

test('deck data dir: the MCP server follows the pointer the worker writes, and ignores a broken one', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-data-dir-home-'));
  const custom = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-data-dir-custom-'));
  try {
    // Nothing written yet: the MCP side lands on the default directory.
    assert.equal(resolveThinMcpDataDir({}, home), path.join(home, '.orca', 'mattpocock-deck'));
    assert.equal(readDeckDataDirPointer(home), null);

    // The setting level in effect: the worker writes the pointer, the MCP side reads it back.
    const written = await syncDataDirPointer({ dataDir: custom, source: 'setting' }, home);
    assert.equal(written, 'written');
    assert.deepEqual(readDeckDataDirPointer(home), { dataDir: custom });
    assert.equal(resolveThinMcpDataDir({}, home), custom);
    const saved = JSON.parse(await fs.readFile(workerPointerPath(home), 'utf8')) as { dataDir: string };
    assert.deepEqual(saved, { dataDir: custom });
    const leftovers = (await fs.readdir(path.dirname(workerPointerPath(home)))).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'the pointer is written through a temp file and renamed');

    // The environment variable outranks the pointer on the MCP side too.
    assert.equal(resolveThinMcpDataDir({ [DECK_DATA_DIR_ENV]: '/srv/env-wins' }, home), '/srv/env-wins');

    // Back to the default: the pointer is removed and the MCP side follows.
    const removed = await syncDataDirPointer({ dataDir: path.join(home, '.orca', 'mattpocock-deck'), source: 'default' }, home);
    assert.equal(removed, 'removed');
    assert.equal(readDeckDataDirPointer(home), null);
    assert.equal(resolveThinMcpDataDir({}, home), path.join(home, '.orca', 'mattpocock-deck'));

    // The setting names the default directory itself: still no pointer to diverge on.
    await syncDataDirPointer({ dataDir: custom, source: 'setting' }, home);
    const normalised = await syncDataDirPointer({ dataDir: path.join(home, '.orca', 'mattpocock-deck'), source: 'setting' }, home);
    assert.equal(normalised, 'removed');
    assert.equal(readDeckDataDirPointer(home), null);

    // The environment level never touches the pointer.
    await syncDataDirPointer({ dataDir: custom, source: 'setting' }, home);
    assert.equal(await syncDataDirPointer({ dataDir: '/srv/env-wins', source: 'env' }, home), 'untouched');
    assert.deepEqual(readDeckDataDirPointer(home), { dataDir: custom });

    // A broken pointer (bad JSON, wrong shape, empty value) is "no pointer", never an error.
    for (const raw of ['{not json', '{"other":"/x"}', '{"dataDir":""}', '{"dataDir":42}', 'null']) {
      await fs.writeFile(workerPointerPath(home), raw, 'utf8');
      assert.equal(readDeckDataDirPointer(home), null, raw);
      assert.equal(resolveThinMcpDataDir({}, home), path.join(home, '.orca', 'mattpocock-deck'), raw);
    }
    // A pointer to a relative directory is resolved, and one that is only blanks is ignored.
    await fs.writeFile(workerPointerPath(home), JSON.stringify({ dataDir: '  /abs/pointer  ' }), 'utf8');
    assert.deepEqual(readDeckDataDirPointer(home), { dataDir: '/abs/pointer' });

    // No home at all: the MCP side has no answer rather than a guess.
    assert.equal(resolveThinMcpDataDir({}, ''), '');
    assert.equal(resolveThinMcpDataDir(null, null), '');
  } finally {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(custom, { recursive: true, force: true });
  }
});

test('deck data dir: the manifest launch script resolves the same directory the worker resolved', async () => {
  const manifest = JSON.parse(await fs.readFile(MANIFEST, 'utf8')) as { contributes: { mcpServers: Array<{ command: string; args: string[] }> } };
  const server = manifest.contributes.mcpServers[0];
  assert.equal(server.command, 'node');
  assert.equal(server.args[0], '-e');
  const script = server.args[1];
  assert.ok(script.includes('ORCA_MPD_DATA_DIR'), 'the launch script reads ORCA_MPD_DATA_DIR');
  assert.ok(script.includes('data-dir.json'), 'the launch script reads the worker pointer');
  assert.ok(script.includes("'.orca'", 'the launch script defaults to <home>/.orca/mattpocock-deck') || script.includes("'.orca','mattpocock-deck'"));

  // A stand-in server module records the argv the launch script hands it, so the script's answer is observed, not inferred.
  const recorder = [
    "import { writeFileSync } from 'node:fs';",
    "export async function runThinMcpCli(argv) {",
    "  writeFileSync(process.env.MPD_RECORD_FILE, JSON.stringify({ argv, cwd: process.cwd() }));",
    "}",
  ].join('\n');
  const launch = async (dirs: string[], env: Record<string, string | undefined>): Promise<string[]> => {
    const record = path.join(dirs[0], `record-${dirs.length}-${Object.keys(env).length}-${Math.random().toString(16).slice(2)}.json`);
    for (const dir of dirs) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'mcp-server.mjs'), recorder, 'utf8');
    }
    try {
      await execFileAsync(process.execPath, [server.args[0], script], { env: { PATH: process.env.PATH, MPD_RECORD_FILE: record, ...env }, timeout: 20_000 });
      const parsed = JSON.parse(await fs.readFile(record, 'utf8')) as { argv: string[] };
      return parsed.argv;
    } finally {
      await fs.rm(record, { force: true });
    }
  };

  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-launch-home-'));
  const defaultDir = path.join(home, '.orca', 'mattpocock-deck');
  const custom = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-launch-custom-'));
  const byEnv = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-launch-env-'));
  try {
    // Default: nothing set.
    const byDefault = await launch([defaultDir], { ORCA_MPD_REAL_HOME: home });
    assert.equal(byDefault[byDefault.indexOf('--data-dir') + 1], defaultDir);
    assert.equal(byDefault[byDefault.indexOf('--plugin-root') + 1], defaultDir);

    // Setting level: the worker wrote the pointer under the real home.
    await syncDataDirPointer({ dataDir: custom, source: 'setting' }, home);
    const byPointer = await launch([defaultDir, custom], { ORCA_MPD_REAL_HOME: home });
    assert.equal(byPointer[byPointer.indexOf('--data-dir') + 1], custom);

    // Environment level outranks the pointer.
    const byEnvironment = await launch([defaultDir, custom, byEnv], { ORCA_MPD_REAL_HOME: home, ORCA_MPD_DATA_DIR: byEnv });
    assert.equal(byEnvironment[byEnvironment.indexOf('--data-dir') + 1], byEnv);

    // A broken pointer falls back to the default directory.
    await fs.writeFile(workerPointerPath(home), '{not json', 'utf8');
    const afterCorruption = await launch([defaultDir, custom], { ORCA_MPD_REAL_HOME: home });
    assert.equal(afterCorruption[afterCorruption.indexOf('--data-dir') + 1], defaultDir);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(custom, { recursive: true, force: true });
    await fs.rm(byEnv, { recursive: true, force: true });
  }
});
