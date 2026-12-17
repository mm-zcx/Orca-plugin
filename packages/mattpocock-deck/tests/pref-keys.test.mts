// Ticket #12 (v0.2 spec §8.1): the hashed ui-prefs keys. The hash must equal Node's own SHA-256 (the
// helper is shared with the browser panel, so it cannot import node:crypto), a path longer than the
// service's 256-character hard limit must still yield a key that the real settings-logs service accepts,
// and the three key shapes are frozen by name.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createSidecarAssembly } from '../src/engine/assembly.ts';
import { createSettingsLogsService } from '../src/engine/services/settings-logs-service.ts';
import { SharedUiPrefsStore } from '../src/engine/services/shared.ts';
import { closeSnapshotLibraries } from '../src/engine/refresh/rooms/host/snapshot-library-handles.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import {
  dispatchOverridePrefKey,
  onboardingProjectPrefKey,
  onboardingWorkspacePrefKey,
  PREF_KEY_HASH_LENGTH,
  prefKeyFitsHardLimit,
  PREF_KEY_MAX_LENGTH,
  prefKeyHash16,
  workspaceHash16,
} from '../src/shared/pref-keys.ts';
import { keyOf } from '../src/shared/workspaceKey.ts';

const nodeHash16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

test('pref-keys: the hash segment is Node SHA-256 over the trimmed text, cut to 16 hex characters', () => {
  for (const text of ['repo-a', '/Users/me/Deck', 'C:\\work\\Deck', '中文/路径', 'a'.repeat(300), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(65)]) {
    assert.equal(prefKeyHash16(text), nodeHash16(text), text.slice(0, 20));
  }
  assert.equal(prefKeyHash16('  spaced  '), nodeHash16('spaced'));
  assert.equal(prefKeyHash16(''), '');
  assert.equal(prefKeyHash16('   '), '');
  assert.equal(prefKeyHash16(null), '');
  assert.equal(prefKeyHash16(undefined), '');
  assert.equal(prefKeyHash16(42), '');
});

test('pref-keys: the workspace hash follows the canonical workspace key, so spellings of one workspace share a key', () => {
  const hash = workspaceHash16('/work/deck/', 'linux');
  assert.equal(hash, nodeHash16(keyOf('/work/deck/', 'linux')));
  assert.equal(workspaceHash16('/work//deck', 'linux'), hash);
  // keyOf does not resolve dot segments or symlinks (documented boundary): that spelling is another workspace.
  assert.notEqual(workspaceHash16('/work/other/deck/..', 'linux'), hash);
  assert.notEqual(workspaceHash16('/work/other', 'linux'), hash);
  // Windows spellings fold case and separators, exactly as keyOf does.
  assert.equal(workspaceHash16('C:\\Work\\Deck\\', 'win32'), workspaceHash16('c:/work/deck', 'win32'));
  assert.notEqual(workspaceHash16('/Work/Deck', 'linux'), workspaceHash16('/work/deck', 'linux'), 'POSIX keeps case');
  assert.equal(workspaceHash16('', 'linux'), '');
  assert.equal(workspaceHash16(undefined, 'linux'), '');
});

test('pref-keys: three key shapes, fixed length, and a 300-character path stays under the 256-character hard limit', () => {
  const longPath = path.join('/', ...Array.from({ length: 30 }, (_, index) => `ticket-${index}-${'x'.repeat(6)}`));
  assert.ok(longPath.length > 256, `the sample path must exceed the limit (${longPath.length})`);

  const dispatch = dispatchOverridePrefKey(longPath, 'linux');
  const onboardingWs = onboardingWorkspacePrefKey(longPath, 'linux');
  const onboardingProject = onboardingProjectPrefKey('proj-123');
  assert.equal(dispatch, `matt-deck:dispatch:ws:${nodeHash16(keyOf(longPath, 'linux'))}`);
  assert.equal(onboardingWs, `matt-deck:onboarding:ws:${nodeHash16(keyOf(longPath, 'linux'))}`);
  assert.equal(onboardingProject, `matt-deck:onboarding:proj:${nodeHash16('proj-123')}`);
  for (const key of [dispatch, onboardingWs, onboardingProject]) {
    assert.equal(key.split(':').at(-1)!.length, PREF_KEY_HASH_LENGTH);
    assert.ok(key.length <= PREF_KEY_MAX_LENGTH, `${key.length} > ${PREF_KEY_MAX_LENGTH}`);
    assert.ok(prefKeyFitsHardLimit(key));
  }
  // The three keys for one workspace differ from each other.
  assert.equal(new Set([dispatch, onboardingWs]).size, 2);
  // Empty input yields an empty key, never a key built from the hash of nothing.
  assert.equal(dispatchOverridePrefKey('', 'linux'), '');
  assert.equal(onboardingWorkspacePrefKey('   ', 'linux'), '');
  assert.equal(onboardingProjectPrefKey(undefined), '');
  assert.equal(prefKeyFitsHardLimit(''), false);
});

test('pref-keys: the real settings-logs service accepts a key built from a path longer than its own limit', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-pref-keys-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(root, 'home'), { recursive: true });
  const assembly = await createSidecarAssembly({ pluginRoot: PACKAGE_ROOT, dataDir, homeDir: path.join(root, 'home'), pluginVersion: '0.2.0', stderrWrite: () => {} });
  const service = createSettingsLogsService(assembly);
  try {
    const longPath = path.join('/', ...Array.from({ length: 30 }, (_, index) => `ticket-${index}-${'y'.repeat(6)}`));
    // The service's own hard limit is what the spec cites: a raw path as key is refused...
    const raw = await service.setPrefs({ key: longPath, value: '{}' });
    assert.equal(raw.ok, false);
    assert.equal(raw.error?.code, 'invalid_input');
    assert.equal(raw.error?.message, 'prefs.key 必须是非空且不超过 256 字符的字符串');
    // ...while the hashed key for the same path goes through and reads back.
    const key = dispatchOverridePrefKey(longPath, 'linux');
    const written = await service.setPrefs({ key, value: JSON.stringify({ workspacePath: longPath, defaultMode: 'auto', updatedAt: 1 }) });
    assert.equal(written.ok, true);
    assert.equal(written.data?.prefs[key], JSON.stringify({ workspacePath: longPath, defaultMode: 'auto', updatedAt: 1 }));
    const removed = await service.removePrefs({ key });
    assert.equal(removed.ok, true);
    assert.equal(removed.data?.prefs[key], undefined);
  } finally {
    closeSnapshotLibraries();
    await assembly.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('pref-keys: the ui-prefs store keeps whatever keys it is given; it does not interpret them', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-pref-store-'));
  try {
    const store = new SharedUiPrefsStore(dataDir);
    await store.set('matt-deck:antigravity-send-mode', 'top');
    await store.set('matt-deck:locale', 'en');
    const all = await store.getAll();
    assert.deepEqual(all, { 'matt-deck:antigravity-send-mode': 'top', 'matt-deck:locale': 'en' });
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
