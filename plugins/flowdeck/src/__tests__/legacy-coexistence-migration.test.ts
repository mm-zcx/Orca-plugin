/**
 * plugins/flowdeck/src/__tests__/legacy-coexistence-migration.test.ts —
 * End-to-end verification of FlowDeck v1.0.0 local coexistence with frozen legacy
 * `mattpocock-deck` (v0.3.0) & `team-agent-router` (v0.5.0), skills write-lock
 * serialization, and custom `data-dir.json` dual-legacy zero-loss idempotent migration
 * (docs/specs/flowdeck-v1.0.md §1.4, §7.1–§7.3, §10.2 A6).
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'

import {
  buildCoexistenceBannerData,
  cleanLegacySkillManifests,
  CoexistenceSessionGuard,
  detectLegacyCoexistence,
  FLOWDECK_RULES_START_MARKER,
  FLOWDECK_SKILLS_LOCK_FILE,
  FLOWDECK_SKILLS_MANIFEST_FILE,
  getMigrationStatePath,
  LEGACY_DECK_SKILLS_MANIFEST_FILE,
  LEGACY_TAR_RULES_END_MARKER,
  LEGACY_TAR_RULES_START_MARKER,
  LEGACY_TAR_SKILLS_MANIFEST_FILE,
  retireLegacySkills,
  runLegacyMigration,
  SkillsLockTimeoutError,
  UNINSTALL_LEGACY_DECK_CMD,
  UNINSTALL_LEGACY_TAR_CMD,
  withSkillsWriteLock,
  writeRules,
} from '../migration/index.ts'
import type { FlowDeckConfigV1, FlowDeckMigrationStatusData } from '../orca-types.ts'
import { activate, deactivate } from '../worker.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..')
const LEGACY_DECK_ROOT = path.join(REPO_ROOT, 'plugins', 'mattpocock-deck')
const LEGACY_TAR_ROOT = path.join(REPO_ROOT, 'plugins', 'team-agent-router')

interface ManifestSubset {
  id: string
  version: string
  contributes: {
    panels: Array<{ id: string }>
    commands: Array<{ id: string }>
    statusBarItems: Array<{ id: string }>
    hooks?: Array<{ event: string; onError?: string }>
    mcpServers: Array<{ name: string }>
    settings: Array<{ key: string; placeholder?: string }>
  }
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(
    () => true,
    () => false,
  )
}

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
        hash.update(`L:${childRel}->${await fs.readlink(childAbs)}\0`)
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

function createCoexistenceMockOrca(workspacePath: string) {
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>()
  const settings = new Map<string, unknown>()
  const noopDisposable = (): Disposable => ({ dispose() {} })

  const orca = {
    log: () => undefined,
    grantedCapabilities: [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'settings:own',
      'notifications:show',
    ],
    settings: {
      get: async (key: string) => settings.get(key),
      set: async (key: string, value: unknown) => {
        settings.set(key, value)
      },
      onDidChange: () => noopDisposable(),
    },
    panels: {
      handle: (name: string, handler: (input: unknown, ctx: unknown) => Promise<unknown>) => {
        rpcHandlers.set(name, handler)
        return { dispose: () => { rpcHandlers.delete(name) } }
      },
      post: () => undefined,
    },
    commands: { register: () => noopDisposable() },
    events: { on: () => noopDisposable() },
    hooks: { on: () => noopDisposable() },
    host: {
      has: () => true,
      call: async (method: string) => {
        if (method === 'workspace.list') {
          return {
            workspaces: [
              {
                id: 'ws-coex-1',
                name: path.basename(workspacePath),
                path: workspacePath,
                branch: 'main',
                kind: 'worktree',
                projectId: 'proj-coex',
                hostId: 'local',
              },
            ],
          }
        }
        if (method === 'workspace.readContext') {
          return { workspaceId: 'ws-coex-1', displayName: path.basename(workspacePath), branch: 'main' }
        }
        if (method === 'agents.list') return { agents: [] }
        if (method === 'terminal.list') return { terminals: [] }
        return { ok: true }
      },
    },
  } as unknown as OrcaWorkerApi

  return { orca, rpcHandlers }
}

describe('Legacy Coexistence: 100% disjoint namespaces vs frozen Deck v0.3 & TAR v0.5', () => {
  test('plugin IDs, panels, commands, statusBarItems, MCP servers, hooks & dataDirs have zero collisions', async () => {
    const flowdeck = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as ManifestSubset
    const legacyDeck = JSON.parse(await fs.readFile(path.join(LEGACY_DECK_ROOT, 'orca-plugin.json'), 'utf8')) as ManifestSubset
    const legacyTar = JSON.parse(await fs.readFile(path.join(LEGACY_TAR_ROOT, 'orca-plugin.json'), 'utf8')) as ManifestSubset

    // Distinct plugin IDs
    assert.equal(new Set([flowdeck.id, legacyDeck.id, legacyTar.id]).size, 3)

    // Disjoint panel IDs
    const fdPanels = new Set(flowdeck.contributes.panels.map((p) => p.id))
    for (const other of [legacyDeck, legacyTar]) {
      for (const p of other.contributes.panels) {
        assert.equal(fdPanels.has(p.id), false, `panel ID collision with ${other.id}: ${p.id}`)
      }
    }

    // Disjoint command IDs
    const fdCommands = new Set(flowdeck.contributes.commands.map((c) => c.id))
    for (const other of [legacyDeck, legacyTar]) {
      for (const c of other.contributes.commands) {
        assert.equal(fdCommands.has(c.id), false, `command ID collision with ${other.id}: ${c.id}`)
      }
    }

    // Disjoint status bar IDs
    const fdStatus = new Set(flowdeck.contributes.statusBarItems.map((s) => s.id))
    for (const other of [legacyDeck, legacyTar]) {
      for (const s of other.contributes.statusBarItems) {
        assert.equal(fdStatus.has(s.id), false, `statusBarItem collision with ${other.id}: ${s.id}`)
      }
    }

    // Disjoint MCP server names
    const mcpNames = [
      ...flowdeck.contributes.mcpServers.map((m) => m.name),
      ...legacyDeck.contributes.mcpServers.map((m) => m.name),
      ...legacyTar.contributes.mcpServers.map((m) => m.name),
    ]
    assert.deepEqual(mcpNames, ['flowdeck', 'mattpocock-deck', 'team-agent-router'])

    // Disjoint default dataDir placeholders
    const placeholders = [flowdeck, legacyDeck, legacyTar].map(
      (m) => m.contributes.settings.find((s) => s.key === 'dataDir')?.placeholder,
    )
    assert.deepEqual(placeholders, ['~/.orca/flowdeck', '~/.orca/mattpocock-deck', '~/.orca/team-agent-router'])

    // Zero agent.prompt.before hook conflict (FlowDeck & TAR v0.5 & Deck v0.3 all omit agent.prompt.before)
    for (const m of [flowdeck, legacyDeck, legacyTar]) {
      const hooks = m.contributes.hooks ?? []
      assert.equal(
        hooks.some((h) => h.event === 'agent.prompt.before'),
        false,
        `${m.id} must not register deprecated agent.prompt.before hook`,
      )
    }
  })
})

describe('Legacy Coexistence: non-blocking banner, session dismiss & live Worker activation', () => {
  test('detects both legacy plugins read-only, renders non-blocking banner with uninstall commands, and never blocks Worker activation', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-coex-banner-'))
    const savedEnv = {
      ORCA_FLOWDECK_DATA_DIR: process.env.ORCA_FLOWDECK_DATA_DIR,
      ORCA_FLOWDECK_REAL_HOME: process.env.ORCA_FLOWDECK_REAL_HOME,
      ORCA_FLOWDECK_DISABLE_IPC: process.env.ORCA_FLOWDECK_DISABLE_IPC,
      ORCA_APP_DATA_DIR: process.env.ORCA_APP_DATA_DIR,
    }
    try {
      const homeDir = path.join(tmp, 'home')
      const appDataDir = path.join(tmp, 'orca-app-data')
      const flowdeckDataDir = path.join(tmp, 'flowdeck-data')
      const wsDir = path.join(tmp, 'repo')
      await Promise.all([
        fs.mkdir(path.join(appDataDir, 'plugins'), { recursive: true }),
        fs.mkdir(homeDir, { recursive: true }),
        fs.mkdir(flowdeckDataDir, { recursive: true }),
        fs.mkdir(wsDir, { recursive: true }),
      ])

      const lockPath = path.join(appDataDir, 'plugins', 'plugins.lock.json')
      const lockJson = JSON.stringify(
        {
          plugins: {
            'mm-zcx.mattpocock-deck': { id: 'mattpocock-deck', version: '0.3.0', enabled: true },
            'mm-zcx.team-agent-router': { id: 'team-agent-router', version: '0.5.0', enabled: true },
          },
        },
        null,
        2,
      )
      await fs.writeFile(lockPath, lockJson, 'utf8')

      const status = await detectLegacyCoexistence({
        homeDir,
        orcaAppDataDir: appDataDir,
        flowdeckDataDir,
      })
      assert.equal(status.legacyDeckInstalled, true)
      assert.equal(status.legacyTarInstalled, true)
      assert.equal(status.detectedPlugins.length, 2)
      assert.ok(status.uninstallCommands.includes(UNINSTALL_LEGACY_DECK_CMD))
      assert.ok(status.uninstallCommands.includes(UNINSTALL_LEGACY_TAR_CMD))

      const banner = buildCoexistenceBannerData(status)
      assert.equal(banner.show, true)
      assert.equal(banner.blocking, false)
      assert.equal(banner.pauseBackgroundSkillSync, true)
      assert.equal(banner.pauseRetiredTarSkillCleanup, true)
      assert.ok(banner.uninstallCommands.includes(UNINSTALL_LEGACY_DECK_CMD))
      assert.ok(banner.uninstallCommands.includes(UNINSTALL_LEGACY_TAR_CMD))

      // Session dismiss hides banner only for the current session without touching plugins.lock.json
      const guard = new CoexistenceSessionGuard()
      guard.dismiss()
      assert.equal(guard.isDismissed(), true)
      const dismissedStatus = await detectLegacyCoexistence({
        homeDir,
        orcaAppDataDir: appDataDir,
        flowdeckDataDir,
        dismissedForSession: guard.isDismissed(),
      })
      const dismissedBanner = buildCoexistenceBannerData(dismissedStatus)
      assert.equal(dismissedBanner.show, false)
      assert.equal(await fs.readFile(lockPath, 'utf8'), lockJson, 'plugins.lock.json must remain strictly read-only')

      // Live Worker activation succeeds cleanly (non-blocking) under active coexistence
      process.env.ORCA_FLOWDECK_DATA_DIR = flowdeckDataDir
      process.env.ORCA_FLOWDECK_REAL_HOME = homeDir
      process.env.ORCA_FLOWDECK_DISABLE_IPC = '1'
      process.env.ORCA_APP_DATA_DIR = appDataDir

      const { orca, rpcHandlers } = createCoexistenceMockOrca(wsDir)
      await activate(orca)
      try {
        const statusHandler = rpcHandlers.get('flowdeck.migration.status')
        assert.ok(statusHandler, 'flowdeck.migration.status RPC must be registered')
        const migStatus = (await statusHandler(undefined, {})) as FlowDeckMigrationStatusData
        assert.equal(migStatus.coexistence.legacyDeckInstalled, true)
        assert.equal(migStatus.coexistence.legacyTarInstalled, true)
      } finally {
        await deactivate()
      }
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('Legacy Coexistence: .flowdeck-skills.lock write-lock serialization', () => {
  test('serializes concurrent skill writers, recovers stale dead-PID lock, and times out on live holder', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-skills-lock-'))
    try {
      const skillsRoot = path.join(tmp, 'skills')
      await fs.mkdir(skillsRoot, { recursive: true })

      // 1. Mutual exclusion across 4 concurrent writers
      let inFlight = 0
      let maxObservedInFlight = 0
      const order: string[] = []
      await Promise.all(
        ['w1', 'w2', 'w3', 'w4'].map((label) =>
          withSkillsWriteLock(
            skillsRoot,
            async () => {
              inFlight += 1
              maxObservedInFlight = Math.max(maxObservedInFlight, inFlight)
              order.push(`start:${label}`)
              await new Promise((r) => setTimeout(r, 15))
              order.push(`end:${label}`)
              inFlight -= 1
            },
            { timeoutMs: 3000, retryDelayMs: 5 },
          ),
        ),
      )
      assert.equal(maxObservedInFlight, 1, 'critical sections must never overlap under .flowdeck-skills.lock')
      assert.equal(order.length, 8)
      assert.equal(await exists(path.join(skillsRoot, FLOWDECK_SKILLS_LOCK_FILE)), false, 'lock file cleaned after release')

      // 2. Stale lock (dead PID) is automatically reclaimed
      const lockFile = path.join(skillsRoot, FLOWDECK_SKILLS_LOCK_FILE)
      await fs.writeFile(
        lockFile,
        JSON.stringify({ pid: 99999999, acquiredAt: Date.now() - 60_000 }),
        'utf8',
      )
      let reclaimed = false
      await withSkillsWriteLock(
        skillsRoot,
        async () => {
          reclaimed = true
        },
        { staleMs: 1000, timeoutMs: 1500, retryDelayMs: 5, isPidAlive: () => false },
      )
      assert.equal(reclaimed, true)

      // 3. Active lock held by live PID throws SkillsLockTimeoutError
      await fs.writeFile(lockFile, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }), 'utf8')
      await assert.rejects(
        () =>
          withSkillsWriteLock(skillsRoot, async () => undefined, {
            staleMs: 60_000,
            timeoutMs: 80,
            retryDelayMs: 10,
            isPidAlive: () => true,
          }),
        (err: unknown) => err instanceof SkillsLockTimeoutError && err.code === 'SKILLS_LOCK_TIMEOUT',
      )
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('Legacy Migration: custom data-dir.json dual-plugin zero-loss idempotent migration', () => {
  test('migrates full custom-pointer Deck + TAR assets with 0 legacy byte mutations, idempotent re-run, manifest merge, retired cleanup & AGENTS.md migration', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-dual-mig-'))
    try {
      const homeDir = path.join(tmp, 'home')
      const appDataDir = path.join(tmp, 'orca-app-data')
      const deckDefaultDir = path.join(homeDir, '.orca', 'mattpocock-deck')
      const tarDefaultDir = path.join(homeDir, '.orca', 'team-agent-router')
      const customDeckDir = path.join(tmp, 'custom-legacy-deck')
      const customTarDir = path.join(tmp, 'custom-legacy-tar')
      const externalLinkPack = path.join(tmp, 'external-link-pack')
      const flowdeckDataDir = path.join(tmp, 'flowdeck-data')
      const skillsRoot = path.join(homeDir, '.agents', 'skills')
      const workspaceDir = path.join(tmp, 'project-repo')

      await Promise.all([
        fs.mkdir(path.join(appDataDir, 'plugins'), { recursive: true }),
        fs.mkdir(deckDefaultDir, { recursive: true }),
        fs.mkdir(tarDefaultDir, { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'work-route'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'home', '.dsh'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'deck-plans'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'snapshots'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'cache'), { recursive: true }),
        fs.mkdir(path.join(customDeckDir, 'tmp'), { recursive: true }),
        fs.mkdir(path.join(customTarDir, 'prompts', 'packs', 'alpha'), { recursive: true }),
        fs.mkdir(path.join(customTarDir, 'plans', 'old-plan'), { recursive: true }),
        fs.mkdir(externalLinkPack, { recursive: true }),
        fs.mkdir(flowdeckDataDir, { recursive: true }),
        fs.mkdir(skillsRoot, { recursive: true }),
        fs.mkdir(workspaceDir, { recursive: true }),
      ])

      // Custom data-dir.json pointers for BOTH legacy plugins
      await fs.writeFile(path.join(deckDefaultDir, 'data-dir.json'), JSON.stringify({ dataDir: customDeckDir }), 'utf8')
      await fs.writeFile(path.join(tarDefaultDir, 'data-dir.json'), JSON.stringify({ dataDir: customTarDir }), 'utf8')

      // Seed Legacy Deck assets + forbidden runtime files
      await fs.writeFile(
        path.join(customDeckDir, 'work-route', 'ws-001.jsonl'),
        `${JSON.stringify({ v: 4, ticketKey: '120', action: 'edit', at: 1700000000 })}\n`,
        'utf8',
      )
      await fs.writeFile(path.join(customDeckDir, 'home', '.dsh', 'settings.yaml'), 'backend: github\n', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'deck-plans', 'map-105.json'), JSON.stringify({ mapKey: '105' }), 'utf8')
      await fs.writeFile(
        path.join(customDeckDir, 'ui-prefs.json'),
        JSON.stringify({
          'matt-deck:dispatch:ws:abcdef0123456789': JSON.stringify({
            workspacePath: workspaceDir,
            agent: 'codex',
            model: 'gpt-5',
            effort: 'high',
            updatedAt: 5000,
          }),
          'matt-deck:onboarding:proj:1111222233334444': JSON.stringify({ dismissedAt: 100 }),
          'matt-deck:onboarding:ws:5555666677778888': JSON.stringify({ dismissedAt: 200 }),
          'matt-deck:locale': 'zh',
          'matt-deck:skill-lang': 'zh',
          'user:custom-pref': 'preserve-me',
        }),
        'utf8',
      )
      await fs.writeFile(path.join(customDeckDir, 'sidecar-ipc.json'), '{"token":"secret"}', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'mcp-server.mjs'), '// stale deck mcp', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'snapshots', 's.sqlite'), 'sqlite', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'cache', 'c.bin'), 'cache', 'utf8')
      await fs.writeFile(path.join(customDeckDir, 'tmp', 't.tmp'), 'tmp', 'utf8')

      // Seed Legacy TAR v5 assets + active/manual/expired cooldowns + forbidden runtime files
      const legacySnapDir = path.join(customTarDir, 'prompts', 'packs', 'alpha')
      await fs.writeFile(path.join(legacySnapDir, 'architect.md'), '# Alpha Architect\n', 'utf8')
      await fs.writeFile(path.join(externalLinkPack, 'reviewer.md'), '# External Reviewer\n', 'utf8')
      await fs.writeFile(
        path.join(customTarDir, 'config.json'),
        JSON.stringify({
          version: 5,
          defaultWorkspaceIsolation: 'new-child',
          prompts: {
            fallbackMode: 'always-include',
            sources: [
              { id: 'alpha', mode: 'snapshot', enabled: true, snapshotDir: legacySnapDir, namespace: 'alpha' },
              { id: 'ext', mode: 'link', enabled: true, path: externalLinkPack, namespace: 'ext' },
            ],
          },
          routing: {
            autoInitialized: true,
            defaultAgent: 'claude',
            tracks: {
              deep: {
                agent: 'claude',
                model: 'opus',
                effort: 'high',
                worktreeMode: 'new-child',
                fallbacks: [{ agent: 'codex', model: 'gpt-5', effort: 'high' }],
              },
              balanced: { agent: 'antigravity', model: 'auto', effort: 'high', worktreeMode: 'current', fallbacks: [] },
              execution: { agent: 'codex', model: 'auto', effort: 'medium', worktreeMode: 'new-child', fallbacks: [] },
            },
            divisions: { core: 'deep' },
            agents: { 'alpha/architect': { track: 'deep', worktreeMode: 'new-child', fallbacks: [] } },
            agentPolicies: { claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [] } },
            concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
          },
        }),
        'utf8',
      )
      const nowMs = Date.now()
      await fs.writeFile(
        path.join(customTarDir, 'cooldowns.json'),
        JSON.stringify({
          version: 1,
          entries: {
            'agent:codex': {
              key: 'agent:codex',
              scope: 'agent',
              agent: 'codex',
              reasonKind: 'rate_limit',
              source: 'auto',
              createdAt: nowMs - 10_000,
              expiresAt: nowMs + 600_000,
            },
            'model:claude:opus': {
              key: 'model:claude:opus',
              scope: 'model',
              agent: 'claude',
              model: 'opus',
              reasonKind: 'manual',
              source: 'manual',
              createdAt: nowMs - 20_000,
              expiresAt: nowMs + 900_000,
            },
            'agent:expired-agent': {
              key: 'agent:expired-agent',
              scope: 'agent',
              agent: 'expired-agent',
              reasonKind: 'rate_limit',
              source: 'auto',
              createdAt: nowMs - 120_000,
              expiresAt: nowMs - 1_000,
            },
          },
        }),
        'utf8',
      )
      await fs.writeFile(path.join(customTarDir, 'worker-ipc.json'), '{"pid":1}', 'utf8')
      await fs.writeFile(path.join(customTarDir, 'plans', 'old-plan', 'plan.json'), '{}', 'utf8')

      // Seed heterogeneous legacy skill manifests (Object for Deck, Array for TAR)
      const deckManifestContent = JSON.stringify(
        {
          schemaVersion: 1,
          lang: 'zh',
          skills: {
            tdd: { treeSha256: 'aaaa1111', lang: 'zh', installedAt: '2026-12-01T00:00:00Z' },
          },
        },
        null,
        2,
      )
      const tarManifestContent = JSON.stringify(
        [
          { name: 'team-router', treeSha256: '7f559a409c8f2cfb5826931f9e524c69e64eb3e9a59d72e4b6fe33b8dfb89d73' },
          { name: 'team-role', treeSha256: '9df6edb5c81fa68ee40d49ed284aa145509e1f09077ac7502742eb014a8734a1' },
        ],
        null,
        2,
      )
      await fs.writeFile(path.join(skillsRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE), deckManifestContent, 'utf8')
      await fs.writeFile(path.join(skillsRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE), tarManifestContent, 'utf8')

      // Snapshot raw bytes of BOTH legacy directories + pointers BEFORE migration
      const deckBeforeHash = await snapshotDirectoryBytes(customDeckDir)
      const tarBeforeHash = await snapshotDirectoryBytes(customTarDir)
      const deckPtrBeforeHash = await snapshotDirectoryBytes(deckDefaultDir)
      const tarPtrBeforeHash = await snapshotDirectoryBytes(tarDefaultDir)

      // 1. Run first migration
      const first = await runLegacyMigration({
        flowdeckDataDir,
        homeDir,
        now: () => new Date(nowMs),
      })
      assert.equal(first.ok, true)
      assert.equal(first.alreadyMigrated, false)
      assert.equal(first.state.schemaVersion, 1)
      assert.equal(first.state.sources.mattpocockDeck.detected, true)
      assert.equal(first.state.sources.mattpocockDeck.resolvedDir, customDeckDir)
      assert.equal(first.state.sources.teamAgentRouter.detected, true)
      assert.equal(first.state.sources.teamAgentRouter.resolvedDir, customTarDir)

      // Verify migration-state.json exists with 0600 permissions (POSIX)
      const statePath = getMigrationStatePath(flowdeckDataDir)
      const stateStat = await fs.stat(statePath)
      if (process.platform !== 'win32') {
        assert.equal(stateStat.mode & 0o777, 0o600, 'migration-state.json must have 0600 mode')
      }

      // Verify Deck assets copied & ui-prefs.json normalized
      assert.equal(await exists(path.join(flowdeckDataDir, 'work-route', 'ws-001.jsonl')), true)
      assert.equal(await exists(path.join(flowdeckDataDir, 'home', '.dsh', 'settings.yaml')), true)
      assert.equal(await exists(path.join(flowdeckDataDir, 'deck-plans', 'map-105.json')), true)
      const migratedPrefs = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'ui-prefs.json'), 'utf8')) as Record<string, string>
      assert.ok(Object.hasOwn(migratedPrefs, 'flowdeck:ws:abcdef0123456789'))
      assert.ok(Object.hasOwn(migratedPrefs, 'flowdeck:onboarding:proj:1111222233334444'))
      assert.ok(Object.hasOwn(migratedPrefs, 'flowdeck:onboarding:ws:5555666677778888'))
      assert.equal(migratedPrefs['flowdeck:locale'], 'zh')
      assert.equal(migratedPrefs['flowdeck:skill-lang'], 'zh')
      assert.equal(migratedPrefs['user:custom-pref'], 'preserve-me')

      // Verify TAR config.json v1, snapshotDir rewrite (link untouched), active-only cooldowns
      const migratedCfg = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'config.json'), 'utf8')) as FlowDeckConfigV1
      assert.equal(migratedCfg.version, 1)
      assert.equal(migratedCfg.dispatch.agent, 'claude')
      assert.equal(migratedCfg.dispatch.workspaceIsolation, 'new-child')
      assert.equal(migratedCfg.routing.tracks.deep.agent, 'claude')
      assert.equal(migratedCfg.routing.tracks.deep.fallbacks.length, 1)
      assert.equal(migratedCfg.routing.agentPolicies.claude?.maxConcurrent, 2)
      const snapSrc = migratedCfg.prompts.sources.find((s) => s.id === 'alpha')
      const linkSrc = migratedCfg.prompts.sources.find((s) => s.id === 'ext')
      assert.ok(snapSrc?.snapshotDir?.startsWith(path.join(flowdeckDataDir, 'prompts')), 'snapshotDir rewritten to flowdeck prompts')
      assert.equal(linkSrc?.path, externalLinkPack, 'external mode:link path must stay untouched')
      assert.equal(await exists(path.join(flowdeckDataDir, 'prompts', 'packs', 'alpha', 'architect.md')), true)

      const migratedCooldowns = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'cooldowns.json'), 'utf8')) as {
        entries: Record<string, unknown>
      }
      assert.ok(Object.hasOwn(migratedCooldowns.entries, 'agent:codex'), 'active cooldown migrated')
      assert.ok(Object.hasOwn(migratedCooldowns.entries, 'model:claude:opus'), 'manual cooldown migrated')
      assert.equal(Object.hasOwn(migratedCooldowns.entries, 'agent:expired-agent'), false, 'expired cooldown filtered out')

      // Verify forbidden runtime files were NEVER copied
      for (const skipped of ['sidecar-ipc.json', 'worker-ipc.json', 'mcp-server.mjs', 'snapshots', 'cache', 'tmp', 'plans']) {
        assert.equal(await exists(path.join(flowdeckDataDir, skipped)), false, `ephemeral "${skipped}" must not migrate`)
      }

      // Verify heterogeneous skill manifests merged into Object-shaped .flowdeck-skills.json without modifying legacy manifests
      const mergedManifest = JSON.parse(
        await fs.readFile(path.join(skillsRoot, FLOWDECK_SKILLS_MANIFEST_FILE), 'utf8'),
      ) as { skills: Record<string, unknown> }
      assert.equal(typeof mergedManifest.skills, 'object')
      assert.equal(Array.isArray(mergedManifest.skills), false)
      assert.ok(Object.hasOwn(mergedManifest.skills, 'tdd'))
      assert.equal(await fs.readFile(path.join(skillsRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE), 'utf8'), deckManifestContent)
      assert.equal(await fs.readFile(path.join(skillsRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE), 'utf8'), tarManifestContent)

      // 2. Byte-exact immutability proof for BOTH legacy directories & pointer directories
      assert.equal(await snapshotDirectoryBytes(customDeckDir), deckBeforeHash, 'legacy Deck dir bytes must be 100% untouched')
      assert.equal(await snapshotDirectoryBytes(customTarDir), tarBeforeHash, 'legacy TAR dir bytes must be 100% untouched')
      assert.equal(await snapshotDirectoryBytes(deckDefaultDir), deckPtrBeforeHash, 'Deck pointer dir bytes must be 100% untouched')
      assert.equal(await snapshotDirectoryBytes(tarDefaultDir), tarPtrBeforeHash, 'TAR pointer dir bytes must be 100% untouched')

      // 3. Idempotent re-run skips cleanly and preserves post-migration user edits
      migratedCfg.dispatch.agent = 'gemini'
      await fs.writeFile(path.join(flowdeckDataDir, 'config.json'), JSON.stringify(migratedCfg, null, 2), 'utf8')
      const second = await runLegacyMigration({
        flowdeckDataDir,
        homeDir,
        now: () => new Date(nowMs + 5000),
      })
      assert.equal(second.ok, true)
      assert.equal(second.alreadyMigrated, true)
      const afterSecondCfg = JSON.parse(await fs.readFile(path.join(flowdeckDataDir, 'config.json'), 'utf8')) as FlowDeckConfigV1
      assert.equal(afterSecondCfg.dispatch.agent, 'gemini', 'second activation must not overwrite user edits')

      // 4. Retired skill cleanup: paused during TAR coexistence, executes cleanly after TAR uninstall
      const tarRouterSkillSrc = await fs.readFile(path.join(LEGACY_TAR_ROOT, 'skills', 'team-router', 'SKILL.md'), 'utf8')
      await fs.mkdir(path.join(skillsRoot, 'team-router'), { recursive: true })
      await fs.writeFile(path.join(skillsRoot, 'team-router', 'SKILL.md'), tarRouterSkillSrc.replace(/\r\n/g, '\n'), 'utf8')
      await fs.mkdir(path.join(skillsRoot, 'team-role'), { recursive: true })
      await fs.writeFile(path.join(skillsRoot, 'team-role', 'SKILL.md'), '# User customized team-role\n', 'utf8')

      const pausedRetire = await retireLegacySkills({
        realHomeDir: homeDir,
        installedAgents: ['claude'],
        coexistence: {
          legacyDeckInstalled: false,
          legacyTarInstalled: true,
          detectedPlugins: [{ id: 'team-agent-router', source: 'plugins-lock' }],
          uninstallCommands: [UNINSTALL_LEGACY_TAR_CMD],
          dismissedForSession: false,
          canCleanLegacySkillManifests: false,
          legacySkillManifestPaths: [],
        },
      })
      assert.equal(pausedRetire.pausedForTarCoexistence, true)
      assert.equal(await exists(path.join(skillsRoot, 'team-router', 'SKILL.md')), true)

      const unpausedRetire = await retireLegacySkills({
        realHomeDir: homeDir,
        installedAgents: ['claude'],
        coexistence: {
          legacyDeckInstalled: false,
          legacyTarInstalled: false,
          detectedPlugins: [],
          uninstallCommands: [],
          dismissedForSession: false,
          canCleanLegacySkillManifests: true,
          legacySkillManifestPaths: [
            path.join(skillsRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE),
            path.join(skillsRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE),
          ],
        },
      })
      assert.equal(unpausedRetire.pausedForTarCoexistence, false)
      assert.deepEqual(unpausedRetire.retiredCleaned, ['team-router'])
      assert.deepEqual(unpausedRetire.preservedUserEdits, ['team-role'])
      assert.equal(await exists(path.join(skillsRoot, 'team-router')), false)
      assert.equal(
        await fs.readFile(path.join(skillsRoot, 'team-role', 'SKILL.md'), 'utf8'),
        '# User customized team-role\n',
      )

      // Cleanup legacy skill manifests succeeds once both legacy plugins are uninstalled
      const cleaned = await cleanLegacySkillManifests({
        realHomeDir: homeDir,
        coexistence: {
          legacyDeckInstalled: false,
          legacyTarInstalled: false,
          detectedPlugins: [],
          uninstallCommands: [],
          dismissedForSession: false,
          canCleanLegacySkillManifests: true,
          legacySkillManifestPaths: [
            path.join(skillsRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE),
            path.join(skillsRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE),
          ],
        },
      })
      assert.equal(cleaned.ok, true)
      assert.equal(cleaned.removedPaths.length, 2)

      // 5. AGENTS.md legacy TAR rule block migrates atomically to FlowDeck v1 preserving surrounding content
      const agentsMdPath = path.join(workspaceDir, 'AGENTS.md')
      await fs.writeFile(
        agentsMdPath,
        `# Project Rules\n\n${LEGACY_TAR_RULES_START_MARKER}\nlegacy tar text\n${LEGACY_TAR_RULES_END_MARKER}\n\nKeep this footer.\n`,
        'utf8',
      )
      const rulesRes = await writeRules(workspaceDir, { smartRouting: true })
      assert.equal(rulesRes.ok, true)
      assert.equal(rulesRes.action, 'migrated-legacy')
      const updatedAgents = await fs.readFile(agentsMdPath, 'utf8')
      assert.ok(updatedAgents.includes('# Project Rules'))
      assert.ok(updatedAgents.includes('Keep this footer.'))
      assert.ok(updatedAgents.includes(FLOWDECK_RULES_START_MARKER))
      assert.equal(updatedAgents.includes(LEGACY_TAR_RULES_START_MARKER), false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
