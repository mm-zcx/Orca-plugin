import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildCoexistenceBannerData,
  CoexistenceSessionGuard,
  convertLegacyTarConfigToFlowDeckV1,
  detectLegacyCoexistence,
  getFlowDeckMigrationStatus,
  getMigrationStatePath,
  getSkillsLockPath,
  installSkills,
  normalizeLegacyDeckPrefKey,
  resolveLegacyPluginDataDir,
  runLegacyMigration,
  SkillsLockTimeoutError,
  UNINSTALL_LEGACY_DECK_CMD,
  UNINSTALL_LEGACY_TAR_CMD,
  withSkillsWriteLock,
} from '../migration/index.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const MIGRATION_SRC_DIR = path.resolve(__dirname, '..', 'migration')

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

/** Recursively hashes every file/dir/symlink name + raw bytes in a directory tree to prove zero mutation. */
async function snapshotDirectoryBytes(rootDir: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  const walk = async (rel: string): Promise<void> => {
    const abs = rel ? path.join(rootDir, rel) : rootDir
    const entries = (await fs.readdir(abs, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = path.join(abs, entry.name)
      const st = await fs.lstat(childAbs)
      if (st.isSymbolicLink()) {
        const target = await fs.readlink(childAbs)
        hash.update(`L:${childRel}->${target}\0`)
      } else if (st.isDirectory()) {
        hash.update(`D:${childRel}\0`)
        await walk(childRel)
      } else if (st.isFile()) {
        const buf = await fs.readFile(childAbs)
        hash.update(`F:${childRel}:${buf.length}:`)
        hash.update(buf)
        hash.update('\0')
      }
    }
  }
  await walk('')
  return hash.digest('hex')
}

describe('migration: static architecture & pointer safety', () => {
  test('migration modules strictly forbid importing node:child_process', async () => {
    const entries = await fs.readdir(MIGRATION_SRC_DIR)
    assert.ok(entries.length >= 5, 'expected all migration source files to exist')
    for (const file of entries) {
      if (!file.endsWith('.ts')) continue
      const text = await fs.readFile(path.join(MIGRATION_SRC_DIR, file), 'utf8')
      assert.doesNotMatch(
        text,
        /(?:from|import|require)\s*\(?['"](?:node:)?child_process['"]\)?/,
        `${file} must never import node:child_process`,
      )
    }
  })

  test('normalizeLegacyDeckPrefKey converts all 5 canonical Deck keys and passes unknown keys through', () => {
    assert.equal(normalizeLegacyDeckPrefKey('matt-deck:dispatch:ws:0123456789abcdef'), 'flowdeck:ws:0123456789abcdef')
    assert.equal(
      normalizeLegacyDeckPrefKey('matt-deck:onboarding:proj:fedcba9876543210'),
      'flowdeck:onboarding:proj:fedcba9876543210',
    )
    assert.equal(
      normalizeLegacyDeckPrefKey('matt-deck:onboarding:ws:abcdef0123456789'),
      'flowdeck:onboarding:ws:abcdef0123456789',
    )
    assert.equal(normalizeLegacyDeckPrefKey('matt-deck:locale'), 'flowdeck:locale')
    assert.equal(normalizeLegacyDeckPrefKey('matt-deck:skill-lang'), 'flowdeck:skill-lang')
    assert.equal(normalizeLegacyDeckPrefKey('custom:unknown-key'), 'custom:unknown-key')
  })

  test('resolveLegacyPluginDataDir validates data-dir.json against path traversal, symlinks, root, and overlap', async () => {
    const tmp = await makeTempDir('flowdeck-ptr-')
    try {
      const homeDir = path.join(tmp, 'home')
      const defaultDeckDir = path.join(homeDir, '.orca', 'mattpocock-deck')
      const customDeckDir = path.join(tmp, 'custom-deck-data')
      const flowdeckDataDir = path.join(homeDir, '.orca', 'flowdeck')
      await fs.mkdir(defaultDeckDir, { recursive: true })
      await fs.mkdir(customDeckDir, { recursive: true })
      await fs.mkdir(flowdeckDataDir, { recursive: true })

      // 1. Valid custom pointer
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), JSON.stringify({ dataDir: customDeckDir }), 'utf8')
      const valid = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(valid.resolvedDir, customDeckDir)
      assert.equal(valid.fromPointer, true)
      assert.equal(valid.exists, true)

      // 2. Parent traversal `..` rejected -> fallback
      await fs.writeFile(
        path.join(defaultDeckDir, 'data-dir.json'),
        JSON.stringify({ dataDir: `${customDeckDir}/../custom-deck-data` }),
        'utf8',
      )
      const traversal = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(traversal.resolvedDir, defaultDeckDir)
      assert.equal(traversal.fromPointer, false)
      assert.ok(traversal.warnings.length > 0)

      // 3. Relative path rejected -> fallback
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), JSON.stringify({ dataDir: '../../etc' }), 'utf8')
      const relative = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(relative.resolvedDir, defaultDeckDir)
      assert.equal(relative.fromPointer, false)

      // 4. Filesystem root rejected -> fallback
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), JSON.stringify({ dataDir: path.parse(tmp).root }), 'utf8')
      const rootPtr = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(rootPtr.resolvedDir, defaultDeckDir)
      assert.equal(rootPtr.fromPointer, false)

      // 5. Self-overlap with flowdeckDataDir rejected -> fallback
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), JSON.stringify({ dataDir: flowdeckDataDir }), 'utf8')
      const overlap = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(overlap.resolvedDir, defaultDeckDir)
      assert.equal(overlap.fromPointer, false)

      // 6. Symlink target rejected -> fallback
      const symlinkTarget = path.join(tmp, 'symlink-deck-dir')
      await fs.symlink(customDeckDir, symlinkTarget, 'dir')
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), JSON.stringify({ dataDir: symlinkTarget }), 'utf8')
      const symlinkRes = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(symlinkRes.resolvedDir, defaultDeckDir)
      assert.equal(symlinkRes.fromPointer, false)

      // 7. Corrupt JSON -> fallback
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), '{bad json', 'utf8')
      const corrupt = await resolveLegacyPluginDataDir('mattpocock-deck', { homeDir, flowdeckDataDir })
      assert.equal(corrupt.resolvedDir, defaultDeckDir)
      assert.equal(corrupt.fromPointer, false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('migration: zero-loss dual-plugin copy, idempotency & byte-exact immutability', () => {
  test('migrates custom-pointer Deck + TAR fixtures, skips runtime files, keeps legacy dirs 100% byte-identical, and is idempotent on second run', async () => {
    const tmp = await makeTempDir('flowdeck-mig-full-')
    try {
      const homeDir = path.join(tmp, 'home')
      const flowdeckDataDir = path.join(homeDir, '.orca', 'flowdeck')
      const defaultDeckDir = path.join(homeDir, '.orca', 'mattpocock-deck')
      const defaultTarDir = path.join(homeDir, '.orca', 'team-agent-router')
      const customDeckDir = path.join(tmp, 'custom-deck')
      const customTarDir = path.join(tmp, 'custom-tar')
      const externalLinkPack = path.join(tmp, 'external-role-pack')

      await Promise.all([
        fs.mkdir(defaultDeckDir, { recursive: true }),
        fs.mkdir(defaultTarDir, { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'work-route'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'home', '.dsh', 'mattskillsdeck'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'deck-plans'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'snapshots'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'cache'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'orchestration-briefs'), { recursive: true }),
        fs.mkdir(path.join(customTarDir, 'prompts', 'packs', 'team-pack'), { recursive: true }),
        fs.mkdir(path.join(customTarDir, 'plans', 'plan-old'), { recursive: true }),
        fs.mkdir(path.join(customTarDir, 'tmp'), { recursive: true }),
        fs.mkdir(externalLinkPack, { recursive: true }),
      ])

      // Write data-dir.json pointers in default legacy dirs
      await fs.writeFile(path.join(defaultDeckDir, 'data-dir.json'), `${JSON.stringify({ dataDir: customDeckDir })}\n`, 'utf8')
      await fs.writeFile(path.join(defaultTarDir, 'data-dir.json'), `${JSON.stringify({ dataDir: customTarDir })}\n`, 'utf8')

      // Seed Legacy Deck assets
      await fs.writeFile(
        path.join(customDeckDir, 'work-route', 'repo-a.jsonl'),
        '{"ticketKey":"101","state":"working"}\n{"ticketKey":"102","state":"done"}\n{"truncated": true',
        'utf8',
      )
      await fs.writeFile(
        path.join(customDeckDir, 'home', '.dsh', 'mattskillsdeck', 'settings.yaml'),
        'backend: github\n',
        'utf8',
      )
      await fs.writeFile(
        path.join(customDeckDir, 'deck-plans', 'plan-abc.json'),
        JSON.stringify({ planId: 'plan-abc', mapKey: '105' }),
        'utf8',
      )
      const legacyPrefs = {
        'matt-deck:dispatch:ws:1111222233334444': JSON.stringify({
          workspacePath: '/repo/a',
          agent: 'codex',
          model: 'gpt-5',
          effort: 'high',
          launchSurface: 'chat',
          deliveryMode: 'ticket-worktree',
          updatedAt: 2000,
        }),
        'matt-deck:dispatch:ws:5555666677778888': JSON.stringify({
          workspacePath: '/repo/b',
          agent: 'claude',
          updatedAt: 1000,
        }),
        'matt-deck:onboarding:proj:aaaa1111bbbb2222': JSON.stringify({ dismissedAt: 1234, dismissedStageHash: 'h1' }),
        'matt-deck:onboarding:ws:cccc3333dddd4444': JSON.stringify({ dismissedAt: 5678, dismissedStageHash: 'h2' }),
        'matt-deck:locale': 'zh-CN',
        'matt-deck:skill-lang': 'zh',
        'legacy:custom-flag': 'keep-me',
      }
      await fs.writeFile(path.join(customDeckDir, 'ui-prefs.json'), `${JSON.stringify(legacyPrefs, null, 2)}\n`, 'utf8')

      // Seed Legacy Deck runtime / ephemeral files that must be skipped
      await fs.writeFile(path.join(customDeckDir, 'sidecar-ipc.json'), JSON.stringify({ pid: 999999, token: 'secret' }), 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'mcp-server.mjs'), '// old mcp', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'host-workspace.json'), '{"cwd":"/x"}', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'snapshots', 'snap.json'), '{}', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'cache', 'c.json'), '{}', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'orchestration-briefs', 'b.md'), '# brief', 'utf8')

      // Seed Legacy TAR v5 assets
      const legacySnapshotDir = path.join(customTarDir, 'prompts', 'packs', 'team-pack')
      await fs.writeFile(path.join(legacySnapshotDir, 'architect.md'), '# Custom Architect\n', 'utf8')
      await fs.writeFile(path.join(externalLinkPack, 'reviewer.md'), '# External Reviewer\n', 'utf8')
      await fs.writeFile(
        path.join(customTarDir, 'prompts', 'registry.json'),
        JSON.stringify(
          {
            sources: [
              { id: 'pack-snap', mode: 'snapshot', enabled: true, snapshotDir: legacySnapshotDir, namespace: 'team' },
              { id: 'pack-link', mode: 'link', enabled: true, path: externalLinkPack, namespace: 'ext' },
            ],
            snapshotIndex: {
              'pack-snap': legacySnapshotDir,
            },
          },
          null,
          2,
        ),
        'utf8',
      )
      await fs.writeFile(
        path.join(customTarDir, 'config.json'),
        JSON.stringify(
          {
            version: 5,
            defaultWorkspaceIsolation: 'new-child',
            prompts: {
              fallbackMode: 'always-include',
              sources: [
                { id: 'pack-snap', mode: 'snapshot', enabled: true, snapshotDir: legacySnapshotDir, namespace: 'team' },
                { id: 'pack-link', mode: 'link', enabled: true, path: externalLinkPack, namespace: 'ext' },
              ],
            },
            routing: {
              autoInitialized: true,
              defaultAgent: 'antigravity',
              tracks: {
                deep: {
                  agent: 'claude',
                  model: 'opus',
                  effort: 'high',
                  worktreeMode: 'new-child',
                  fallbacks: [{ agent: 'codex', model: 'gpt-5', effort: 'high' }],
                },
                balanced: {
                  agent: 'antigravity',
                  model: 'auto',
                  effort: 'medium',
                  worktreeMode: 'current',
                  fallbacks: [],
                },
                execution: {
                  agent: 'codex',
                  model: 'auto',
                  effort: 'low',
                  worktreeMode: 'new-child',
                  fallbacks: [],
                },
              },
              divisions: { backend: 'deep' },
              agents: {
                'team/architect': { track: 'deep', worktreeMode: 'new-child', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
              },
              agentPolicies: {
                claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'codex', model: 'auto', effort: 'auto' }] },
              },
              concurrency: { overflowPolicy: 'serial', countWaitingAsActive: true },
            },
          },
          null,
          2,
        ),
        'utf8',
      )

      const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0)
      await fs.writeFile(
        path.join(customTarDir, 'cooldowns.json'),
        JSON.stringify(
          {
            schemaVersion: 1,
            updatedAt: nowMs - 1000,
            entries: {
              'agent:claude': {
                key: 'agent:claude',
                scope: 'agent',
                agent: 'claude',
                model: null,
                reasonKind: 'rate_limit_429',
                source: 'auto_structured',
                expiresAt: nowMs + 60_000,
                message: '429 active',
              },
              'agent:codex': {
                key: 'agent:codex',
                scope: 'agent',
                agent: 'codex',
                model: null,
                reasonKind: 'manual',
                source: 'manual',
                expiresAt: null,
                message: 'manual hold',
              },
              'model:dsh:old': {
                key: 'model:dsh:old',
                scope: 'model',
                agent: 'dsh',
                model: 'old',
                reasonKind: 'usage_limit',
                source: 'auto_structured',
                expiresAt: nowMs - 1000,
                message: 'expired',
              },
            },
            backoffHistory: {},
            recentDedup: {},
          },
          null,
          2,
        ),
        'utf8',
      )

      // Seed Legacy TAR runtime/ephemeral files that must be skipped
      await fs.writeFile(path.join(customTarDir, 'worker-ipc.json'), JSON.stringify({ pid: 999999 }), 'utf8')
      await fs.writeFile(path.join(customTarDir, 'mcp-server.mjs'), '// old tar mcp', 'utf8')
      await fs.writeFile(path.join(customTarDir, 'tar.ndjson'), '{}\n', 'utf8')
      await fs.writeFile(path.join(customTarDir, 'plans', 'plan-old', 'plan.json'), '{}', 'utf8')
      await fs.writeFile(path.join(customTarDir, 'tmp', 'temp.txt'), 'tmp', 'utf8')
      await fs.writeFile(path.join(customTarDir, 'sessions.v03.bak.json'), '{}', 'utf8')

      // Capture exact pre-migration byte hashes of ALL legacy dirs
      const beforeDefaultDeckHash = await snapshotDirectoryBytes(defaultDeckDir)
      const beforeDefaultTarHash = await snapshotDirectoryBytes(defaultTarDir)
      const beforeCustomDeckHash = await snapshotDirectoryBytes(customDeckDir)
      const beforeCustomTarHash = await snapshotDirectoryBytes(customTarDir)

      // Run first migration
      const res1 = await runLegacyMigration({
        flowdeckDataDir,
        homeDir,
        pluginVersion: '1.0.0',
        now: () => new Date(nowMs),
      })

      assert.equal(res1.ok, true)
      assert.equal(res1.alreadyMigrated, false)
      assert.equal(res1.state.schemaVersion, 1)
      assert.equal(res1.state.sources.mattpocockDeck.detected, true)
      assert.equal(res1.state.sources.mattpocockDeck.resolvedDir, customDeckDir)
      assert.equal(res1.state.sources.teamAgentRouter.detected, true)
      assert.equal(res1.state.sources.teamAgentRouter.resolvedDir, customTarDir)
      assert.equal(res1.summary.needsPostMigrationConfirmation, true)
      assert.equal(res1.summary.counts.workRouteFiles, 1)
      assert.equal(res1.summary.counts.workspacePresets, 2)
      assert.equal(res1.summary.counts.deckPlanFiles, 1)
      assert.equal(res1.summary.counts.homeFiles, 1)
      assert.equal(res1.summary.counts.activeCooldowns, 2)
      assert.equal(res1.summary.counts.promptPacks, 2)

      // Assert migration-state.json permissions (0600 on POSIX)
      const stateStat = await fs.lstat(getMigrationStatePath(flowdeckDataDir))
      if (process.platform !== 'win32') {
        assert.equal(stateStat.mode & 0o777, 0o600)
      }

      // Assert Deck assets migrated & normalized accurately
      const migratedWorkRoute = await fs.readFile(path.join(flowdeckDataDir, 'work-route', 'repo-a.jsonl'), 'utf8')
      assert.equal(migratedWorkRoute, '{"ticketKey":"101","state":"working"}\n{"ticketKey":"102","state":"done"}\n')
      assert.equal(
        await fs.readFile(path.join(flowdeckDataDir, 'home', '.dsh', 'mattskillsdeck', 'settings.yaml'), 'utf8'),
        'backend: github\n',
      )
      assert.equal(
        JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'deck-plans', 'plan-abc.json'), 'utf8')).mapKey,
        '105',
      )
      const migratedPrefs = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'ui-prefs.json'), 'utf8'))
      assert.ok(migratedPrefs['flowdeck:ws:1111222233334444'])
      assert.ok(migratedPrefs['flowdeck:onboarding:proj:aaaa1111bbbb2222'])
      assert.ok(migratedPrefs['flowdeck:onboarding:ws:cccc3333dddd4444'])
      assert.equal(migratedPrefs['flowdeck:locale'], 'zh-CN')
      assert.equal(migratedPrefs['flowdeck:skill-lang'], 'zh')
      assert.equal(migratedPrefs['legacy:custom-flag'], 'keep-me')
      assert.equal(migratedPrefs['matt-deck:locale'], undefined)

      // Assert TAR config.json v1, prompts snapshotDir rewrite (link untouched), and active-only cooldowns.json (0600)
      const migratedConfig = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'config.json'), 'utf8'))
      assert.equal(migratedConfig.version, 1)
      assert.equal(migratedConfig.modules.smartRouting, true)
      assert.equal(migratedConfig.dispatch.agent, 'antigravity')
      assert.equal(migratedConfig.dispatch.workspaceIsolation, 'new-child')
      assert.equal(migratedConfig.dispatch.launchSurface, 'chat')
      assert.equal(migratedConfig.routing.tracks.deep.workspaceIsolation, 'new-child')
      assert.equal(migratedConfig.routing.tracks.deep.fallbacks.length, 1)
      assert.equal(migratedConfig.routing.agentPolicies.claude.maxConcurrent, 2)
      assert.equal(migratedConfig.routing.concurrency.overflowPolicy, 'serial')
      assert.equal(migratedConfig.routing.concurrency.countWaitingAsActive, true)
      const snapSource = migratedConfig.prompts.sources.find((s: { id: string }) => s.id === 'pack-snap')
      const linkSource = migratedConfig.prompts.sources.find((s: { id: string }) => s.id === 'pack-link')
      assert.equal(snapSource.snapshotDir, path.join(flowdeckDataDir, 'prompts', 'packs', 'team-pack'))
      assert.equal(linkSource.path, externalLinkPack)

      const migratedRegistry = JSON.parse(
        await fs.readFile(path.join(flowdeckDataDir, 'prompts', 'registry.json'), 'utf8'),
      )
      assert.equal(
        migratedRegistry.snapshotIndex['pack-snap'],
        path.join(flowdeckDataDir, 'prompts', 'packs', 'team-pack'),
      )
      assert.equal(
        migratedRegistry.sources.find((s: { id: string }) => s.id === 'pack-link').path,
        externalLinkPack,
      )

      const cooldownsPath = path.join(flowdeckDataDir, 'cooldowns.json')
      const cooldownsStat = await fs.lstat(cooldownsPath)
      if (process.platform !== 'win32') {
        assert.equal(cooldownsStat.mode & 0o777, 0o600)
      }
      const migratedCooldowns = JSON.parse(await fs.readFile(cooldownsPath, 'utf8'))
      assert.deepEqual(Object.keys(migratedCooldowns.entries).sort(), ['agent:claude', 'agent:codex'])

      // Assert runtime / ephemeral files were NEVER copied
      for (const forbidden of [
        'sidecar-ipc.json',
        'worker-ipc.json',
        'mcp-server.mjs',
        'data-dir.json',
        'snapshots',
        'cache',
        'orchestration-briefs',
        'host-workspace.json',
        'plans',
        'tmp',
        'tar.ndjson',
        'sessions.v03.bak.json',
      ]) {
        await assert.rejects(() => fs.lstat(path.join(flowdeckDataDir, forbidden)))
      }

      // Assert legacy directories are 100% BYTE-IDENTICAL after migration
      assert.equal(await snapshotDirectoryBytes(defaultDeckDir), beforeDefaultDeckHash)
      assert.equal(await snapshotDirectoryBytes(defaultTarDir), beforeDefaultTarHash)
      assert.equal(await snapshotDirectoryBytes(customDeckDir), beforeCustomDeckHash)
      assert.equal(await snapshotDirectoryBytes(customTarDir), beforeCustomTarHash)

      // Second activation idempotency check: mutate a migrated file and re-run migration -> must skip
      await fs.writeFile(path.join(flowdeckDataDir, 'ui-prefs.json'), '{"flowdeck:locale":"en"}\n', 'utf8')
      const res2 = await runLegacyMigration({ flowdeckDataDir, homeDir, pluginVersion: '1.0.0' })
      assert.equal(res2.ok, true)
      assert.equal(res2.alreadyMigrated, true)
      const afterSecondRunPrefs = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'ui-prefs.json'), 'utf8'))
      assert.deepEqual(afterSecondRunPrefs, { 'flowdeck:locale': 'en' })
      assert.equal(await snapshotDirectoryBytes(customDeckDir), beforeCustomDeckHash)
      assert.equal(await snapshotDirectoryBytes(customTarDir), beforeCustomTarHash)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('converts TAR v4 config cleanly with zero-surprise empty fallbacks and Deck-only preset bridge', () => {
    const { config } = convertLegacyTarConfigToFlowDeckV1(
      {
        version: 4,
        defaultDispatchMode: 'worktree',
        routing: {
          defaultAgent: 'claude',
          tracks: {
            deep: { agent: 'claude', model: 'opus', effort: 'high', worktreeMode: 'new-child' },
          },
        },
      },
      {
        legacyTarDir: '/legacy/tar',
        flowdeckDataDir: '/new/flowdeck',
      },
    )
    assert.equal(config.version, 1)
    assert.equal(config.modules.smartRouting, true)
    assert.equal(config.dispatch.agent, 'claude')
    assert.equal(config.dispatch.workspaceIsolation, 'new-child')
    assert.deepEqual(config.routing.tracks.deep.fallbacks, [])
    assert.equal(config.routing.tracks.deep.workspaceIsolation, 'new-child')
    assert.equal(config.routing.concurrency.overflowPolicy, 'spillover')
  })
})

describe('migration: coexistence detection, banner & .flowdeck-skills.lock write guard', () => {
  test('detects legacy plugins via plugins.lock.json and live IPC probe, builds non-blocking banner, and pauses background skill sync', async () => {
    const tmp = await makeTempDir('flowdeck-coexist-')
    try {
      const homeDir = path.join(tmp, 'home')
      const orcaAppDataDir = path.join(tmp, 'orca-app-data')
      const pluginsLockPath = path.join(orcaAppDataDir, 'plugins', 'plugins.lock.json')
      const legacyTarDir = path.join(homeDir, '.orca', 'team-agent-router')
      const flowdeckDataDir = path.join(homeDir, '.orca', 'flowdeck')

      await fs.mkdir(path.dirname(pluginsLockPath), { recursive: true })
      await fs.mkdir(legacyTarDir, { recursive: true })
      await fs.mkdir(flowdeckDataDir, { recursive: true })

      // Deck present in plugins.lock.json; TAR alive via worker-ipc.json probe
      await fs.writeFile(
        pluginsLockPath,
        JSON.stringify({
          version: 1,
          plugins: {
            'local.mattpocock-deck': { pluginKey: 'local.mattpocock-deck', version: '0.3.0' },
          },
        }),
        'utf8',
      )
      await fs.writeFile(path.join(legacyTarDir, 'worker-ipc.json'), JSON.stringify({ pid: process.pid }), 'utf8')

      const guard = new CoexistenceSessionGuard()
      const status = await guard.detect({ homeDir, orcaAppDataDir, flowdeckDataDir })
      assert.equal(status.legacyDeckInstalled, true)
      assert.equal(status.legacyTarInstalled, true)
      assert.deepEqual(status.detectedPlugins, [
        { id: 'mattpocock-deck', source: 'plugins-lock' },
        { id: 'team-agent-router', source: 'ipc-probe' },
      ])
      assert.deepEqual(status.uninstallCommands, [UNINSTALL_LEGACY_DECK_CMD, UNINSTALL_LEGACY_TAR_CMD])
      assert.equal(status.canCleanLegacySkillManifests, false)

      const banner = buildCoexistenceBannerData(status)
      assert.equal(banner.show, true)
      assert.equal(banner.blocking, false)
      assert.equal(banner.pauseBackgroundSkillSync, true)
      assert.equal(banner.pauseRetiredTarSkillCleanup, true)

      // Dismissing for session hides banner without mutating disk
      guard.dismiss()
      const dismissedStatus = await guard.detect({ homeDir, orcaAppDataDir, flowdeckDataDir })
      assert.equal(buildCoexistenceBannerData(dismissedStatus).show, false)

      // Background skill sync is paused during coexistence (zero writes to ~/.agents/skills)
      const bgInstall = await installSkills(
        { skills: ['tdd'], targetId: 'global-shared', lang: 'en' },
        {
          realHomeDir: homeDir,
          pluginRoot: PLUGIN_ROOT,
          background: true,
          coexistence: status,
        },
      )
      assert.equal(bgInstall.ok, true)
      assert.equal(bgInstall.skippedDueToCoexistence, true)
      assert.equal(bgInstall.copiedSkills.length, 0)
      await assert.rejects(() => fs.lstat(path.join(homeDir, '.agents', 'skills', 'tdd')))

      // Combined status helper aligns with FlowDeckMigrationStatusData
      const migStatus = await getFlowDeckMigrationStatus({
        flowdeckDataDir,
        homeDir,
        coexistenceOptions: { orcaAppDataDir },
      })
      assert.equal(migStatus.coexistence.legacyDeckInstalled, true)
      assert.equal(migStatus.coexistence.legacyTarInstalled, true)
      assert.equal(migStatus.needsPostMigrationConfirmation, false)

      // Injected coexistence & confirmationDismissed short-circuit live probing and toggle confirmation banner
      await fs.writeFile(
        path.join(flowdeckDataDir, 'migration-state.json'),
        JSON.stringify({
          schemaVersion: 1,
          completedAt: '2026-12-24T00:00:00.000Z',
          sources: {
            mattpocockDeck: { detected: true },
            teamAgentRouter: { detected: false },
            skillsManifest: { mergedFromDeck: false, mergedFromTar: false, preservedUserEdits: [] },
          },
        }),
        'utf8',
      )
      const injectedCoex = {
        legacyDeckInstalled: false,
        legacyTarInstalled: false,
        detectedPlugins: [],
        uninstallCommands: [],
        dismissedForSession: false,
        canCleanLegacySkillManifests: false,
        legacySkillManifestPaths: [],
      }
      const pendingConfirmStatus = await getFlowDeckMigrationStatus({
        flowdeckDataDir,
        homeDir,
        coexistence: injectedCoex,
        confirmationDismissed: false,
      })
      assert.deepEqual(pendingConfirmStatus.coexistence, injectedCoex)
      assert.equal(pendingConfirmStatus.needsPostMigrationConfirmation, true)

      const injectedMigStatus = await getFlowDeckMigrationStatus({
        flowdeckDataDir,
        homeDir,
        coexistence: injectedCoex,
        confirmationDismissed: true,
      })
      assert.deepEqual(injectedMigStatus.coexistence, injectedCoex)
      assert.equal(injectedMigStatus.needsPostMigrationConfirmation, false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('withSkillsWriteLock serializes concurrent writers, recovers stale dead-PID lock, and times out on live foreign lock', async () => {
    const tmp = await makeTempDir('flowdeck-lock-')
    try {
      const skillsRoot = path.join(tmp, '.agents', 'skills')
      const lockPath = getSkillsLockPath(skillsRoot)
      const events: string[] = []

      // 1. Concurrent in-process calls must serialize strictly
      await Promise.all([
        withSkillsWriteLock(skillsRoot, async () => {
          events.push('enter-1')
          await new Promise((r) => setTimeout(r, 35))
          events.push('exit-1')
        }),
        withSkillsWriteLock(skillsRoot, async () => {
          events.push('enter-2')
          events.push('exit-2')
        }),
      ])
      assert.deepEqual(events, ['enter-1', 'exit-1', 'enter-2', 'exit-2'])
      await assert.rejects(() => fs.lstat(lockPath), 'lock file must be removed after release')

      // 2. Stale lock from dead PID is recovered automatically
      await fs.writeFile(
        lockPath,
        JSON.stringify({ pid: 999999, token: 'dead-holder', acquiredAt: Date.now() }),
        'utf8',
      )
      const recovered = await withSkillsWriteLock(
        skillsRoot,
        async () => 'recovered-ok',
        { isPidAlive: () => false },
      )
      assert.equal(recovered, 'recovered-ok')
      await assert.rejects(() => fs.lstat(lockPath))

      // 3. Active foreign lock times out cleanly with SkillsLockTimeoutError
      await fs.writeFile(
        lockPath,
        JSON.stringify({ pid: process.pid + 12345, token: 'live-holder', acquiredAt: Date.now() }),
        'utf8',
      )
      await assert.rejects(
        () =>
          withSkillsWriteLock(skillsRoot, async () => 'unreachable', {
            timeoutMs: 60,
            retryDelayMs: 15,
            staleMs: 60_000,
            isPidAlive: () => true,
          }),
        (err: unknown) => err instanceof SkillsLockTimeoutError && err.code === 'SKILLS_LOCK_TIMEOUT',
      )
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
