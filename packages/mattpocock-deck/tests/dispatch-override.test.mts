// Flow-1 shared pure-function tests:
//   - FS-07: dispatch-override 7-field lossless roundtrip, mergeWorkspaceDispatchOverride 3-state semantics & LRU-64
//   - FS-09: settings-logs-service logsExport includeContent sanitization (0 secrets, 0 raw sessionId, 8 MiB cap, suggestedName)
//   - FS-20: workroute-urgency computeWorkRouteUrgencyCounts & normalizeTicketKey
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  applyWorkspaceDispatchOverrideLru,
  DISPATCH_OVERRIDE_LRU_CAP,
  DISPATCH_OVERRIDE_PREF_PREFIX,
  hasManagedDispatchOverrideFields,
  mergeWorkspaceDispatchOverride,
  parseWorkspaceDispatchOverride,
  serializeWorkspaceDispatchOverride,
  type WorkspaceDispatchOverride,
} from '../src/shared/dispatch-override.ts';
import {
  computeWorkRouteUrgencyCounts,
  normalizeTicketKey,
} from '../src/shared/workroute-urgency.ts';
import { createSidecarAssembly } from '../src/engine/assembly.ts';
import {
  buildSafeSuggestedExportName,
  createSettingsLogsService,
  LOGS_EXPORT_CONTENT_MAX_BYTES,
  sanitizeExportLogContent,
} from '../src/engine/services/settings-logs-service.ts';
import { closeSnapshotLibraries } from '../src/engine/refresh/rooms/host/snapshot-library-handles.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('FS-07: dispatch-override round-trips all 7 fields losslessly', () => {
  const full: WorkspaceDispatchOverride = {
    workspacePath: '/work/orca-plugin',
    defaultMode: 'ticket-worktree',
    agent: 'antigravity',
    launchSurface: 'chat',
    autoFocus: false,
    baseBranch: 'release/v0.4',
    model: 'gemini-3-pro',
    effort: 'high',
    updatedAt: 1_700_000_000_123,
  };

  const serialized = serializeWorkspaceDispatchOverride(full);
  const parsed = parseWorkspaceDispatchOverride(serialized);
  assert.deepEqual(parsed, full);
  assert.equal(hasManagedDispatchOverrideFields(parsed), true);

  // Invalid / blank optional fields are dropped cleanly without failing parse
  const messy = parseWorkspaceDispatchOverride(
    JSON.stringify({
      workspacePath: '  /work/orca-plugin  ',
      defaultMode: 'bogus',
      agent: '  codex ',
      launchSurface: 'terminal',
      autoFocus: 'yes',
      baseBranch: '   ',
      model: 'gpt-5',
      effort: '',
      updatedAt: 42,
    }),
  );
  assert.deepEqual(messy, {
    workspacePath: '/work/orca-plugin',
    agent: 'codex',
    launchSurface: 'terminal',
    model: 'gpt-5',
    updatedAt: 42,
  });
});

test('FS-07: mergeWorkspaceDispatchOverride preserves untouched launchSurface on partial update and returns null when all 7 fields are cleared', () => {
  const initial = mergeWorkspaceDispatchOverride(
    null,
    '/work/repo',
    { agent: 'codex', launchSurface: 'chat', defaultMode: 'auto', effort: 'medium' },
    1000,
  );
  assert.deepEqual(initial, {
    workspacePath: '/work/repo',
    agent: 'codex',
    launchSurface: 'chat',
    defaultMode: 'auto',
    effort: 'medium',
    updatedAt: 1000,
  });

  // Partial update changing ONLY defaultMode must NEVER wipe launchSurface / agent / effort
  const updatedMode = mergeWorkspaceDispatchOverride(
    initial,
    '/work/repo',
    { defaultMode: 'ticket-worktree' },
    2000,
  );
  assert.deepEqual(updatedMode, {
    workspacePath: '/work/repo',
    agent: 'codex',
    launchSurface: 'chat',
    defaultMode: 'ticket-worktree',
    effort: 'medium',
    updatedAt: 2000,
  });

  // Explicit null and empty string clear specific fields while preserving others
  const clearedSome = mergeWorkspaceDispatchOverride(
    updatedMode,
    '/work/repo',
    { agent: null, effort: '', defaultMode: undefined },
    3000,
  );
  assert.deepEqual(clearedSome, {
    workspacePath: '/work/repo',
    launchSurface: 'chat',
    defaultMode: 'ticket-worktree',
    updatedAt: 3000,
  });

  // Clearing the remaining managed fields returns null (never an empty shell { workspacePath, updatedAt })
  const clearedAll = mergeWorkspaceDispatchOverride(
    clearedSome,
    '/work/repo',
    { launchSurface: null, defaultMode: '' },
    4000,
  );
  assert.equal(clearedAll, null);

  // Empty patch on null prev also returns null
  assert.equal(mergeWorkspaceDispatchOverride(null, '/work/repo', {}, 5000), null);
});

test('FS-07: LRU-64 eviction preserves 7-field entries and never evicts the newly written key', () => {
  let prefs: Record<string, string> = { 'matt-deck:locale': 'en' };
  for (let i = 0; i < DISPATCH_OVERRIDE_LRU_CAP; i += 1) {
    const key = `${DISPATCH_OVERRIDE_PREF_PREFIX}${String(i).padStart(16, '0')}`;
    const value = serializeWorkspaceDispatchOverride({
      workspacePath: `/work/ws-${i}`,
      launchSurface: 'chat',
      updatedAt: 1000 + i,
    });
    const res = applyWorkspaceDispatchOverrideLru(prefs, key, value);
    prefs = res.next;
    assert.deepEqual(res.evicted, []);
  }
  const newestKey = `${DISPATCH_OVERRIDE_PREF_PREFIX}ffffffffffffffff`;
  const newestVal = serializeWorkspaceDispatchOverride({
    workspacePath: '/work/newest',
    launchSurface: 'terminal',
    model: 'claude-sonnet',
    effort: 'high',
    updatedAt: 500, // even older timestamp must never be evicted on write
  });
  const after = applyWorkspaceDispatchOverrideLru(prefs, newestKey, newestVal);
  assert.deepEqual(after.evicted, [`${DISPATCH_OVERRIDE_PREF_PREFIX}${'0'.repeat(16)}`]);
  assert.equal(after.next['matt-deck:locale'], 'en');
  assert.equal(parseWorkspaceDispatchOverride(after.next[newestKey])?.launchSurface, 'terminal');
  assert.equal(parseWorkspaceDispatchOverride(after.next[newestKey])?.effort, 'high');
});

test('FS-20: normalizeTicketKey and computeWorkRouteUrgencyCounts deduplicate same ticket and always count pending gates', () => {
  assert.equal(normalizeTicketKey(' #84 '), '84');
  assert.equal(normalizeTicketKey('##MD-04'), 'md-04');
  assert.equal(normalizeTicketKey(''), '');
  assert.equal(normalizeTicketKey(null), '');

  const counts = computeWorkRouteUrgencyCounts(
    {
      tickets: [
        { ticketKey: '84', state: 'working', live: true },
        { ticketKey: '#85', state: 'waiting', live: true },
        { ticketKey: '86', state: 'done', live: false },
        { ticketKey: '87', state: 'blocked', live: false }, // not live -> excluded
      ],
    },
    {
      available: true,
      runs: [
        {
          runId: 'run-1',
          gates: [
            { status: 'pending' },
            { status: 'resolved' },
            { status: 'pending' },
          ],
          workers: [
            // Same ticket #84 as WorkRoute working -> upgrades to blocked without double counting!
            { ticketKey: '#84', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'blocked' },
            // Same ticket #85 as WorkRoute waiting -> keeps waiting without double counting!
            { ticketKey: '85', state: 'running', liveness: 'live', terminalState: 'active' },
            // Distinct ticket #88 failed unreleased -> blocked
            { ticketKey: '88', state: 'failed', liveness: 'exited', terminalState: 'active' },
            // Released failed worker -> excluded
            { ticketKey: '89', state: 'failed', liveness: 'exited', terminalState: 'released' },
            // Keyless live worker -> counted in working
            { state: 'running', liveness: 'live', terminalState: 'active' },
          ],
        },
        // Legacy & pending-coordinator runs must be ignored
        {
          runId: 'run-legacy',
          legacy: true,
          gates: [{ status: 'pending' }],
          workers: [{ ticketKey: '90', state: 'running', liveness: 'live', terminalState: 'active' }],
        },
        {
          runId: 'pending-coordinator:abc',
          gates: [{ status: 'pending' }],
          workers: [],
        },
      ],
    },
  );

  assert.deepEqual(counts, {
    pendingGates: 2,
    blocked: 2, // #84 (upgraded from working) + #88 (failed unreleased)
    waiting: 1, // #85 (deduped)
    working: 1, // keyless live worker
    totalAttention: 5, // 2 + 2 + 1
    totalActive: 6, // 5 + 1
  });
});

test('FS-09: logsExport sanitizes secrets & raw sessionIds, validates suggestedName, and enforces 8 MiB content cap', async () => {
  const dirty = [
    'token=ghp-1234567890abcdef',
    'Authorization: Bearer super_secret_token_999',
    '"sessionId": "orca_session_id:588efafc-1a6f-44e2-b3ec-bf980fe3aefe"',
    'worker handle orca-term:structworker_c51f061f-077a-4538-9085-e3813028e78f failed',
    'normal line ok',
  ].join('\n');
  const cleaned = sanitizeExportLogContent(dirty);
  assert.doesNotMatch(cleaned, /ghp-1234567890abcdef/);
  assert.doesNotMatch(cleaned, /super_secret_token_999/);
  assert.doesNotMatch(cleaned, /588efafc-1a6f-44e2-b3ec-bf980fe3aefe/);
  assert.doesNotMatch(cleaned, /structworker_c51f061f/);
  assert.match(cleaned, /normal line ok/);

  const name = buildSafeSuggestedExportName('/tmp/dir/my log (1).txt');
  assert.match(name, /^[a-zA-Z0-9._-]+$/);
  assert.equal(name.includes('/'), false);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-logs-export-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(root, 'home'), { recursive: true });
  const assembly = await createSidecarAssembly({
    pluginRoot: PACKAGE_ROOT,
    dataDir,
    homeDir: path.join(root, 'home'),
    pluginVersion: '0.3.0',
    stderrWrite: () => {},
  });
  const service = createSettingsLogsService(assembly);
  try {
    // 1. Default call without includeContent omits inline content
    const plain = await service.logsExport({});
    assert.equal(plain.ok, true);
    if (plain.ok) {
      assert.equal(plain.data.content, undefined);
      assert.match(plain.data.suggestedName ?? '', /^[a-zA-Z0-9._-]+$/);
    }

    // 2. Seed a real log entry (with sensitive value & session handle) and verify includeContent: true returns non-empty sanitized UTF-8 content
    await service.logsSwitchSet({ enabled: true });
    await service.logsBatch({
      entries: [
        {
          level: 'info',
          event: 'diagnostic.smoke',
          fields: { note: 'hello export', token: 'ghp-secret1234567890', handle: 'orca_session_id:588efafc-1a6f-44e2-b3ec-bf980fe3aefe' },
        },
      ],
    });
    const withContent = await service.logsExport({ includeContent: true });
    assert.equal(withContent.ok, true);
    if (withContent.ok) {
      assert.equal(typeof withContent.data.content, 'string');
      assert.ok((withContent.data.content?.length ?? 0) > 0);
      assert.doesNotMatch(withContent.data.content ?? '', /ghp-secret1234567890|588efafc-1a6f-44e2-b3ec-bf980fe3aefe/);
      assert.equal(withContent.data.contentOmitted, false);
      assert.match(withContent.data.suggestedName ?? '', /^[a-zA-Z0-9._-]+$/);
    }

    // 3. Over 8 MiB sets contentOmitted: true and omits content
    const origExport = assembly.logger.handleLogExport;
    const hugePath = path.join(assembly.ports.env.cacheDir, 'logs', 'huge-export.txt');
    await fs.mkdir(path.dirname(hugePath), { recursive: true });
    await fs.writeFile(hugePath, 'x'.repeat(16), 'utf8');
    assembly.logger.handleLogExport = async () => ({
      ok: true,
      path: hugePath,
      bytes: LOGS_EXPORT_CONTENT_MAX_BYTES + 1,
    });
    try {
      const omitted = await service.logsExport({ includeContent: true });
      assert.equal(omitted.ok, true);
      if (omitted.ok) {
        assert.equal(omitted.data.content, undefined);
        assert.equal(omitted.data.contentOmitted, true);
      }
    } finally {
      assembly.logger.handleLogExport = origExport;
    }
  } finally {
    closeSnapshotLibraries();
    await assembly.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
