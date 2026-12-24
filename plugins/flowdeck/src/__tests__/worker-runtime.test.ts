/**
 * plugins/flowdeck/src/__tests__/worker-runtime.test.ts — Single Worker runtime fusion tests:
 *   - Static zero `node:child_process` boundary across all 15 S6 runtime modules
 *   - Full `activate()` / `deactivate()` lifecycle (96 RPCs, 8 commands, 4 events, 1 hook)
 *   - `flowdeck.bootstrap`, `flowdeck.config.get/set`, `flowdeck.roster.*`, `flowdeck.migration.*`,
 *     `flowdeck.rules.optIn`, `flowdeck.rules.leanCoding.{status,sync,remove}`,
 *     `flowdeck.hygiene.{get,refresh}`, `flowdeck.skills.{list,readDoc}` (27 core + 4 ponytail),
 *     `flowdeck.onboarding.*`, bidirectional chunking (`chunk.*`),
 *     15s TTL / 300ms ACK navigation intent handshake
 *   - `flowdeck-log.ts`: exact 8 low-volume event allowlist, `2 MiB x 3` rotation, strict redaction
 *     of `orcaSessionId`, tokens, and secrets
 *   - `chat-registry.ts`: opaque `chat_<sha256_12>`, resumable session persistence & tombstones
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'

import { createChatRegistry, opaqueChatRefForSessionId } from '../chat-registry.ts'
import {
  readWorkspaceDispatchPreset,
  workspacePresetPrefKeyForPath,
} from '../delivery.ts'
import { createTestStateTracker } from '../hygiene/index.ts'
import {
  appendFlowDeckEvent,
  FLOWDECK_AUDIT_EVENT_TYPES,
  getFlowDeckLogsDir,
  readFlowDeckEvents,
  sanitizeLogRecord,
  summarizeFlowDeckEvents,
} from '../flowdeck-log.ts'
import { createNavigationIntentController } from '../navigation-intent.ts'
import {
  CHUNK_THRESHOLD_BYTES,
  createRpcChunkStore,
  isFlowDeckChunkedEnvelope,
  resolveChunkedInput,
  splitWireSafe,
} from '../rpc-chunk.ts'
import { createInFlightTracker, FLOWDECK_RPC_HANDLER_COUNT, registerFlowDeckRpcHandlers } from '../rpc-router.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/index.ts'
import { DEFAULT_QUOTA_POLL_INTERVAL_MS } from '../usage-quota.ts'
import {
  activate,
  computeOrchestrationSignature,
  createOrchestrationBackgroundWatcher,
  deactivate,
  getActiveTestStateTracker,
} from '../worker.ts'

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const S6_RUNTIME_FILES = [
  'worker.ts',
  'delivery.ts',
  'worktree.ts',
  'orchestration.ts',
  'work-route-runtime.ts',
  'passive-cooldown-probe.ts',
  'notifications.ts',
  'status-bar.ts',
  'navigation-intent.ts',
  'onboarding.ts',
  'rpc-router.ts',
  'rpc-chunk.ts',
  'chat-registry.ts',
  'workspace-sync.ts',
  'flowdeck-log.ts',
]

function createMockOrcaWorker(options: {
  workspacePath: string
  workspaceId?: string
  projectId?: string | null
  settings?: Record<string, unknown>
}) {
  const wsId = options.workspaceId ?? 'ws-local-1'
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>()
  const commands = new Map<string, () => Promise<unknown>>()
  const events = new Map<string, Array<(payload: unknown) => void>>()
  const hooks = new Map<string, (event: unknown, next: (e?: unknown) => unknown) => unknown>()
  const posted: Array<{ event: string; payload: unknown }> = []
  const statusBarUpdates: Array<Record<string, unknown>> = []
  const notifications: Array<Record<string, unknown>> = []
  const logs: string[] = []
  const settings = new Map<string, unknown>(Object.entries(options.settings ?? {}))
  const settingsListeners: Array<(change: { key: string; value: unknown }) => void> = []

  const noopDisposable = (): Disposable => ({ dispose() {} })

  const orca = {
    log: (msg: string) => logs.push(msg),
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
        for (const fn of settingsListeners) fn({ key, value })
      },
      onDidChange: (fn: (change: { key: string; value: unknown }) => void) => {
        settingsListeners.push(fn)
        return noopDisposable()
      },
    },
    panels: {
      handle: (name: string, handler: (input: unknown, ctx: unknown) => Promise<unknown>) => {
        rpcHandlers.set(name, handler)
        return {
          dispose() {
            rpcHandlers.delete(name)
          },
        }
      },
      post: (event: string, payload: unknown) => {
        posted.push({ event, payload })
      },
    },
    commands: {
      register: (id: string, handler: () => Promise<unknown>) => {
        commands.set(id, handler)
        return {
          dispose() {
            commands.delete(id)
          },
        }
      },
    },
    events: {
      on: (name: string, handler: (payload: unknown) => void) => {
        const list = events.get(name) ?? []
        list.push(handler)
        events.set(name, list)
        return noopDisposable()
      },
    },
    hooks: {
      on: (name: string, handler: (event: unknown, next: (e?: unknown) => unknown) => unknown) => {
        hooks.set(name, handler)
        return noopDisposable()
      },
    },
    host: {
      has: (method: string) =>
        [
          'workspace.list',
          'workspace.readContext',
          'workspace.open',
          'agents.list',
          'terminal.list',
          'terminal.focus',
          'statusBar.update',
          'notifications.show',
          'editor.open',
          'commands.run',
        ].includes(method),
      call: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'workspace.list') {
          return {
            workspaces: [
              {
                id: wsId,
                name: path.basename(options.workspacePath),
                path: options.workspacePath,
                branch: 'main',
                kind: 'worktree',
                projectId: options.projectId ?? 'proj-1',
                hostId: 'local',
              },
            ],
          }
        }
        if (method === 'workspace.readContext') {
          return {
            workspaceId: wsId,
            displayName: path.basename(options.workspacePath),
            branch: 'main',
          }
        }
        if (method === 'agents.list') return { agents: [] }
        if (method === 'terminal.list') return { terminals: [] }
        if (method === 'statusBar.update') {
          statusBarUpdates.push(params ?? {})
          return { ok: true }
        }
        if (method === 'notifications.show') {
          notifications.push(params ?? {})
          return { delivered: true }
        }
        if (method === 'commands.run') return { ok: true }
        return { ok: true }
      },
    },
  } as unknown as OrcaWorkerApi

  return {
    orca,
    rpcHandlers,
    commands,
    events,
    hooks,
    posted,
    statusBarUpdates,
    notifications,
    logs,
  }
}

describe('worker-runtime: static boundary, logging, chunking, navigation & chat-registry', () => {
  test('zero node:child_process imports across all 15 S6 runtime modules', async () => {
    const importRe = /(?:import\s+[^'"]*['"](?:node:)?child_process['"]|require\(\s*['"](?:node:)?child_process['"]\s*\))/
    for (const file of S6_RUNTIME_FILES) {
      const content = await fs.readFile(path.join(SRC_DIR, file), 'utf8')
      assert.equal(importRe.test(content), false, `${file} must NEVER import node:child_process`)
    }
  })

  test('flowdeck-log enforces 8-event allowlist, 2 MiB x 3 rotation, and strict secret/orcaSessionId redaction', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-log-'))
    try {
      assert.equal(FLOWDECK_AUDIT_EVENT_TYPES.size, 8)
      // Disallowed noisy event is dropped
      const noisy = await appendFlowDeckEvent(tmpDir, { event: 'tool_after', tool: 'flowdeck_context' })
      assert.equal(noisy, false)

      // Allowed event with forbidden keys + embedded secret strings gets strictly scrubbed
      const ok = await appendFlowDeckEvent(tmpDir, {
        event: 'failover_switched',
        orcaSessionId: 'orca_session_id:secret-uuid-1234',
        token: 'ghp_1234567890abcdef',
        secret: 'top-secret',
        fromAgent: 'claude',
        toAgent: 'codex',
        detail: 'Session orca_session_id:abcd123456 failed with Bearer eyJhbGciOiJIUzI1NiJ9',
      })
      assert.equal(ok, true)

      const raw = await fs.readFile(path.join(getFlowDeckLogsDir(tmpDir), 'flowdeck.ndjson'), 'utf8')
      assert.equal(raw.includes('secret-uuid-1234'), false)
      assert.equal(raw.includes('ghp_1234567890abcdef'), false)
      assert.equal(raw.includes('top-secret'), false)
      assert.equal(raw.includes('abcd123456'), false)
      assert.equal(raw.includes('eyJhbGciOiJIUzI1NiJ9'), false)
      assert.equal(raw.includes('failover_switched'), true)

      const sanitized = sanitizeLogRecord({
        apiKey: 'sk-1234567890abcdef1234',
        safe: 'ok',
        nested: { sessionId: 'hidden', msg: 'token=abcdef123456' },
      })
      assert.equal('apiKey' in sanitized, false)
      assert.equal((sanitized.nested as Record<string, unknown>).sessionId, undefined)
      assert.equal(String((sanitized.nested as Record<string, unknown>).msg).includes('[REDACTED]'), true)

      // Rotation keeps at most 3 archives
      for (let i = 0; i < 12; i += 1) {
        await appendFlowDeckEvent(
          tmpDir,
          { event: 'quick_dispatch', ticketKey: String(i), payload: 'x'.repeat(200) },
          { maxLogBytes: 300, maxArchives: 3 },
        )
      }
      const files = await fs.readdir(getFlowDeckLogsDir(tmpDir))
      const archives = files.filter((f) => f.startsWith('flowdeck.archive.'))
      assert.ok(archives.length <= 3, `expected <= 3 archives, got ${archives.length}`)

      const events = await readFlowDeckEvents(tmpDir, { limit: 20 })
      const stats = summarizeFlowDeckEvents(events)
      assert.ok(stats.quickDispatchCount >= 1)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('rpc-chunk handles >48 KiB responses and bidirectional chunked inputs with UTF-8/surrogate safety', () => {
    const store = createRpcChunkStore({ maxEntries: 8, ttlMs: 10_000 })
    try {
      const emojiPayload = {
        ok: true,
        text: '你好🚀"quoted"\\slash\n'.repeat(3_500),
      }
      const packed = store.packResponse(emojiPayload)
      assert.equal(isFlowDeckChunkedEnvelope(packed), true)
      if (!isFlowDeckChunkedEnvelope(packed)) return
      assert.ok(packed.bytes > CHUNK_THRESHOLD_BYTES)
      assert.ok(packed.chunks >= 2)

      let reassembled = ''
      for (let i = 0; i < packed.chunks; i += 1) {
        const part = store.readChunk({ id: packed.id, index: i })
        assert.equal(part.index, i)
        reassembled += part.text
      }
      assert.deepEqual(JSON.parse(reassembled), emojiPayload)
      assert.equal(store.entryCount(), 0)

      // Input chunking round-trip
      const rawJson = JSON.stringify({ objective: '测试分片输入', body: '🚀中文'.repeat(12_000) })
      const slices = splitWireSafe(rawJson)
      const totalBytes = Buffer.byteLength(rawJson, 'utf8')
      const { id } = store.beginInput({ bytes: totalBytes })
      let lastComplete = false
      for (let i = 0; i < slices.length; i += 1) {
        const ack = store.appendInput({ id, index: i, text: slices[i]! })
        lastComplete = ack.complete
      }
      assert.equal(lastComplete, true)
      const resolved = resolveChunkedInput<{ objective: string; body: string }>(store, {
        __flowdeckChunkedInput: id,
      })
      assert.equal(resolved.objective, '测试分片输入')
      assert.equal(resolved.body.length, '🚀中文'.repeat(12_000).length)
    } finally {
      store.dispose()
    }
  })

  test('navigation-intent enforces 300ms ACK hint activation, ACK clearance, and cold-start bootstrap consumption', async () => {
    const posted: Array<{ event: string; payload: unknown }> = []
    let hintChanges = 0
    const ctrl = createNavigationIntentController({
      orca: {
        panels: {
          post: (event: string, payload: unknown) => {
            posted.push({ event, payload })
          },
        } as unknown as OrcaWorkerApi['panels'],
      },
      onHintChange: () => {
        hintChanges += 1
      },
      ackWindowMs: 25,
      ttlMs: 5_000,
    })
    try {
      const intent = ctrl.dispatch({ view: 'routing#cooldowns', showWorkHint: true })
      assert.equal(posted.length, 1)
      assert.equal(posted[0]!.event, 'flowdeck.navigate')
      assert.equal(ctrl.currentHint('zh'), null)

      // After ackWindowMs without ack, hint activates
      await new Promise((r) => setTimeout(r, 45))
      assert.ok(ctrl.currentHint('zh')?.label.includes('冷却'))
      assert.ok(hintChanges >= 1)

      // Cold-start bootstrap consumes once and clears hint
      const consumed = ctrl.consumeForBootstrap()
      assert.equal(consumed?.id, intent.id)
      assert.equal(ctrl.consumeForBootstrap(), null)
      assert.equal(ctrl.currentHint('zh'), null)

      // Explicit ack clears before hint activates
      const second = ctrl.dispatch({ view: 'workroute#gates', showWorkHint: true })
      assert.equal(ctrl.ack(second.id), true)
      assert.equal(ctrl.ack(second.id), false)
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(ctrl.currentHint('zh'), null)
    } finally {
      ctrl.dispose()
    }
  })

  test('chat-registry produces opaque chat_<12> handles and persists resumable tombstones across restarts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-chatreg-'))
    try {
      const reg1 = createChatRegistry({ dataDir: tmpDir })
      const rec = reg1.registerChat({
        orcaSessionId: 'orca_session_id:uuid-secret-9999',
        title: '#118 S6 Worker',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws-1',
        ticketKey: '118',
      })
      assert.match(rec.chatRef, /^chat_[0-9a-f]{12}$/)
      assert.equal(rec.chatRef, opaqueChatRefForSessionId('uuid-secret-9999'))
      assert.equal(rec.chatRef.includes('uuid-secret-9999'), false)

      reg1.recordResumableSession({
        ticketKey: '118',
        sessionId: 'sess-term-1',
        agent: 'claude',
        workspaceId: 'ws-1',
      })
      assert.equal(reg1.getResumableSession('118')?.sessionId, 'sess-term-1')
      reg1.markSessionUnresumable('118', 'sess-term-1')
      await reg1.flushPersistence()
      if (process.platform !== 'win32') {
        const persistedStat = await fs.stat(path.join(tmpDir, 'work-route', 'resumable-sessions.json'))
        assert.equal(persistedStat.mode & 0o777, 0o600, 'resumable-sessions.json must enforce 0600 permissions')
      }

      // Restart registry from disk: tombstone must prevent resurrection
      const reg2 = createChatRegistry({ dataDir: tmpDir })
      assert.equal(reg2.getResumableSession('118'), null)
      reg2.recordResumableSession({
        ticketKey: '118',
        sessionId: 'sess-term-1',
        agent: 'claude',
        workspaceId: 'ws-1',
      })
      assert.equal(reg2.getResumableSession('118'), null)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('worker-runtime: full activate()/deactivate() lifecycle & 96 flowdeck.* RPCs', () => {
  test('registers all 96 RPCs, 8 commands, 4 events, 1 hook and handles config/roster/rules/hygiene/skills/bootstrap', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-worker-e2e-'))
    const dataDir = path.join(tmpRoot, 'data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsDir = path.join(tmpRoot, 'repo')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(homeDir, { recursive: true })
    await fs.mkdir(wsDir, { recursive: true })

    const prevEnv = {
      ORCA_FLOWDECK_DATA_DIR: process.env.ORCA_FLOWDECK_DATA_DIR,
      ORCA_FLOWDECK_REAL_HOME: process.env.ORCA_FLOWDECK_REAL_HOME,
      ORCA_FLOWDECK_DISABLE_IPC: process.env.ORCA_FLOWDECK_DISABLE_IPC,
      ORCA_FLOWDECK_DISABLE_OS_OPEN: process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN,
      ORCA_FLOWDECK_DISABLE_CLI_POLL: process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL,
      ORCA_FLOWDECK_DISABLE_CLI_LAUNCH: process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH,
    }
    process.env.ORCA_FLOWDECK_DATA_DIR = dataDir
    process.env.ORCA_FLOWDECK_REAL_HOME = homeDir
    process.env.ORCA_FLOWDECK_DISABLE_IPC = '1'
    process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH = '1'

    const mock = createMockOrcaWorker({ workspacePath: wsDir })
    try {
      await activate(mock.orca)

      assert.equal(FLOWDECK_RPC_HANDLER_COUNT, 96)
      assert.equal(mock.rpcHandlers.size, FLOWDECK_RPC_HANDLER_COUNT)
      assert.ok(mock.rpcHandlers.has('flowdeck.workspace.preset.get'))
      assert.ok(mock.rpcHandlers.has('flowdeck.workspace.preset.set'))
      assert.ok(mock.rpcHandlers.has('flowdeck.hygiene.get'))
      assert.ok(mock.rpcHandlers.has('flowdeck.hygiene.refresh'))
      assert.ok(mock.rpcHandlers.has('flowdeck.rules.leanCoding.status'))
      assert.ok(mock.rpcHandlers.has('flowdeck.rules.leanCoding.sync'))
      assert.ok(mock.rpcHandlers.has('flowdeck.rules.leanCoding.remove'))
      assert.equal(mock.commands.size, 8)
      assert.ok(mock.commands.has('flowdeck.open-status-target'))
      assert.ok(mock.commands.has('flowdeck.new-demand'))
      assert.ok(mock.commands.has('flowdeck.refresh-status'))
      assert.ok(mock.commands.has('flowdeck.focus-active-ticket'))
      assert.ok(mock.commands.has('flowdeck.run-skill'))
      assert.ok(mock.commands.has('flowdeck.run-checks'))
      assert.ok(mock.commands.has('flowdeck.sync-skills'))
      assert.ok(mock.commands.has('flowdeck.reload-roster'))
      assert.equal(mock.events.size, 4)
      assert.equal(mock.hooks.size, 1)
      assert.ok(mock.hooks.has('agent.tool.after'))

      // Bootstrap RPC
      const boot = (await mock.rpcHandlers.get('flowdeck.bootstrap')!({ locale: 'zh-CN' }, {})) as {
        pluginVersion: string
        focusedCwd: string
        config: { modules: { smartRouting: boolean; leanCoding?: boolean } }
      }
      assert.equal(boot.pluginVersion, '1.1.3')
      assert.equal(boot.config.modules.smartRouting, true)
      assert.equal(boot.config.modules.leanCoding, false)

      // Roster search & reload
      const roster = (await mock.rpcHandlers.get('flowdeck.roster.search')!({ query: 'architect' }, {})) as {
        ok: boolean
        totalCatalogMembers: number
        members: Array<{ key: string }>
      }
      assert.equal(roster.ok, true)
      assert.equal(roster.totalCatalogMembers, 3)
      assert.ok(roster.members.some((m) => m.key.includes('architect')))

      // Config toggle smartRouting: true -> false -> true (lossless)
      const setOff = (await mock.rpcHandlers.get('flowdeck.config.set')!(
        { patch: { modules: { smartRouting: false } } },
        {},
      )) as { ok: boolean; smartRoutingToggledOff?: boolean; config?: { modules: { smartRouting: boolean } } }
      assert.equal(setOff.ok, true)
      assert.equal(setOff.smartRoutingToggledOff, true)
      assert.equal(setOff.config?.modules.smartRouting, false)

      // Routing health returns structured disabled refusal when smartRouting=false
      const healthOff = (await mock.rpcHandlers.get('flowdeck.routing.health')!({}, {})) as {
        ok: boolean
        disabled?: boolean
        scope?: string
      }
      assert.equal(healthOff.ok, false)
      assert.equal(healthOff.disabled, true)
      assert.equal(healthOff.scope, 'global')

      // Rules opt-in write & status
      const rulesWrite = (await mock.rpcHandlers.get('flowdeck.rules.optIn')!(
        { action: 'write', workspacePath: wsDir },
        {},
      )) as { ok: boolean; status: string; smartRoutingMode?: boolean }
      assert.equal(rulesWrite.ok, true)
      assert.equal(rulesWrite.status, 'written')
      assert.equal(rulesWrite.smartRoutingMode, false)

      const agentsMdPath = path.join(wsDir, 'AGENTS.md')
      const agentsMdAfterFlowdeckRules = await fs.readFile(agentsMdPath, 'utf8')

      // --- v1.1 Lean Coding OFF-state checks ---
      const hygieneOff = (await mock.rpcHandlers.get('flowdeck.hygiene.get')!({ cwd: wsDir }, {})) as {
        ok: boolean
        enabled: boolean
        level: string
        bandDirDetected: boolean
        coexistence: { detected: boolean; bandDirDetected: boolean }
        snapshot: {
          level: string
          coverage: { state: string; reasons: string[]; gitObserved: boolean; testsObserved: boolean }
          reuse: { reusePct: number | null }
          callers: { openCount: number | null }
          tests: { state: string | null }
          debt: { shortcutCount: number | null }
        }
      }
      assert.equal(hygieneOff.ok, true)
      assert.equal(hygieneOff.enabled, false)
      assert.equal(hygieneOff.level, 'off')
      assert.equal(hygieneOff.bandDirDetected, false)
      assert.equal(hygieneOff.coexistence.detected, false)
      assert.equal(hygieneOff.snapshot.coverage.state, 'unobserved')
      assert.deepEqual(hygieneOff.snapshot.coverage.reasons, ['module_disabled'])
      assert.equal(hygieneOff.snapshot.reuse.reusePct, null)
      assert.equal(hygieneOff.snapshot.callers.openCount, null)
      assert.equal(hygieneOff.snapshot.tests.state, null)
      assert.equal(hygieneOff.snapshot.debt.shortcutCount, null)

      const hygieneRefreshOff = (await mock.rpcHandlers.get('flowdeck.hygiene.refresh')!({ cwd: wsDir }, {})) as typeof hygieneOff
      assert.equal(hygieneRefreshOff.ok, true)
      assert.equal(hygieneRefreshOff.enabled, false)
      assert.deepEqual(hygieneRefreshOff.snapshot.coverage.reasons, ['module_disabled'])

      // skills.list in OFF state returns exact 27 core skills (0 Ponytail)
      const skillsOff = (await mock.rpcHandlers.get('flowdeck.skills.list')!({ cwd: wsDir }, {})) as {
        ok: boolean
        data: { skills: Array<{ name: string; packId?: string; optionalPack?: boolean; disableModelInvocation?: boolean }> }
      }
      assert.equal(skillsOff.ok, true)
      assert.equal(skillsOff.data.skills.length, 29)
      assert.equal(skillsOff.data.skills.filter((s) => s.packId === 'ponytail' || s.name.startsWith('ponytail')).length, 0)

      // leanCoding rules status & sync refusal in OFF state (0 silent edits to AGENTS.md)
      const leanRulesOff = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.status')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        effectiveEnabled: boolean
        effectiveLevel: string
      }
      assert.equal(leanRulesOff.ok, true)
      assert.equal(leanRulesOff.status, 'absent')
      assert.equal(leanRulesOff.effectiveEnabled, false)
      assert.equal(leanRulesOff.effectiveLevel, 'off')

      const leanRulesSyncRefused = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.sync')!({ cwd: wsDir }, {})) as {
        ok: boolean
        changed?: boolean
      }
      assert.equal(leanRulesSyncRefused.ok, false)
      assert.equal(leanRulesSyncRefused.changed, false)
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), agentsMdAfterFlowdeckRules)

      // --- v1.1 Enable Lean Coding globally via flowdeck.config.set (lossless, zero silent AGENTS.md write) ---
      const setLeanOn = (await mock.rpcHandlers.get('flowdeck.config.set')!(
        { patch: { modules: { leanCoding: true }, leanCoding: { defaultLevel: 'full', bandBridge: true } } },
        {},
      )) as {
        ok: boolean
        config?: { modules: { leanCoding?: boolean }; leanCoding?: { defaultLevel?: string; bandBridge?: boolean } }
      }
      assert.equal(setLeanOn.ok, true)
      assert.equal(setLeanOn.config?.modules.leanCoding, true)
      assert.equal(setLeanOn.config?.leanCoding?.defaultLevel, 'full')
      assert.equal(setLeanOn.config?.leanCoding?.bandBridge, true)
      // Must NEVER silently edit AGENTS.md
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), agentsMdAfterFlowdeckRules)

      // skills.list in ENABLED state returns 27 core + 4 ponytail optional pack entries
      const skillsOn = (await mock.rpcHandlers.get('flowdeck.skills.list')!({ cwd: wsDir }, {})) as {
        ok: boolean
        data: { skills: Array<{ name: string; installed: boolean; packId?: string; optionalPack?: boolean; disableModelInvocation?: boolean }> }
      }
      assert.equal(skillsOn.ok, true)
      assert.equal(skillsOn.data.skills.length, 33)
      const ponytailEntries = skillsOn.data.skills.filter((s) => s.packId === 'ponytail')
      assert.equal(ponytailEntries.length, 4)
      assert.deepEqual(
        ponytailEntries.map((s) => s.name).sort(),
        ['ponytail', 'ponytail-audit', 'ponytail-debt', 'ponytail-review'],
      )
      for (const entry of ponytailEntries) {
        assert.equal(entry.optionalPack, true)
        assert.equal(entry.disableModelInvocation, true)
        assert.equal(entry.installed, true)
      }

      // skills.readDoc serves bilingual EN & ZH docs for ponytail optional pack AND keeps core 27 lookup intact
      const ponytailDoc = (await mock.rpcHandlers.get('flowdeck.skills.readDoc')!(
        { skillName: 'ponytail', lang: 'both' },
        {},
      )) as { ok: boolean; data: { skillName: string; en?: string; zh?: string } }
      assert.equal(ponytailDoc.ok, true)
      assert.equal(ponytailDoc.data.skillName, 'ponytail')
      assert.ok(ponytailDoc.data.en && ponytailDoc.data.en.includes('disable-model-invocation: true'))
      assert.ok(ponytailDoc.data.zh && ponytailDoc.data.zh.includes('disable-model-invocation: true'))

      const coreSkillName = skillsOff.data.skills[0]!.name
      const coreDoc = (await mock.rpcHandlers.get('flowdeck.skills.readDoc')!(
        { skillName: coreSkillName, lang: 'both' },
        {},
      )) as { ok: boolean; data: { skillName: string; en?: string; zh?: string } }
      assert.equal(coreDoc.ok, true)
      assert.equal(coreDoc.data.skillName, coreSkillName)
      assert.ok(coreDoc.data.en || coreDoc.data.zh)

      // config.set emitted flowdeck.routing.updated immediately and debounced flowdeck.changed (250ms)
      assert.ok(mock.posted.some((p) => p.event === 'flowdeck.routing.updated'))
      await new Promise((r) => setTimeout(r, 300))
      assert.ok(mock.posted.some((p) => p.event === 'flowdeck.changed'))

      // hygiene.get & hygiene.refresh when enabled on non-git wsDir return honest unobserved non_git_workspace
      const hygieneOn = (await mock.rpcHandlers.get('flowdeck.hygiene.get')!({ cwd: wsDir }, {})) as typeof hygieneOff
      assert.equal(hygieneOn.ok, true)
      assert.equal(hygieneOn.enabled, true)
      assert.equal(hygieneOn.level, 'full')
      assert.equal(hygieneOn.snapshot.coverage.state, 'unobserved')
      assert.deepEqual(hygieneOn.snapshot.coverage.reasons, ['non_git_workspace'])

      const hygieneRefreshOn = (await mock.rpcHandlers.get('flowdeck.hygiene.refresh')!({ cwd: wsDir }, {})) as typeof hygieneOff
      assert.equal(hygieneRefreshOn.ok, true)
      assert.equal(hygieneRefreshOn.enabled, true)
      assert.equal(hygieneRefreshOn.level, 'full')

      // demand.plan passes through one-off leanCodingLevel override ('lite' over global 'full')
      const demandPlan = (await mock.rpcHandlers.get('flowdeck.demand.plan')!(
        {
          cwd: wsDir,
          objective: 'Implement feature',
          tickets: [{ ticketKey: '134', title: 'Test lean coding override' }],
          leanCodingLevel: 'lite',
        },
        {},
      )) as { ok: boolean; effectiveLeanLevel?: string }
      assert.equal(demandPlan.ok, true)
      assert.equal(demandPlan.effectiveLeanLevel, 'lite')

      // Explicit flowdeck.rules.leanCoding.sync writes independent block without disturbing flowdeck:rules
      const leanRulesSync = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.sync')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        blockLevel?: string | null
        effectiveLevel: string
        effectiveEnabled: boolean
        changed?: boolean
      }
      assert.equal(leanRulesSync.ok, true)
      assert.equal(leanRulesSync.status, 'present')
      assert.equal(leanRulesSync.blockLevel, 'full')
      assert.equal(leanRulesSync.effectiveLevel, 'full')
      assert.equal(leanRulesSync.effectiveEnabled, true)
      assert.equal(leanRulesSync.changed, true)
      const agentsMdWithBoth = await fs.readFile(agentsMdPath, 'utf8')
      assert.ok(agentsMdWithBoth.includes('<!-- flowdeck:rules:start v1 -->'))
      assert.ok(agentsMdWithBoth.includes('<!-- flowdeck:lean-coding:start v1 level=full -->'))

      // Changing defaultLevel to 'ultra' must NOT silently edit AGENTS.md; status becomes 'outdated'
      await mock.rpcHandlers.get('flowdeck.config.set')!(
        { patch: { leanCoding: { defaultLevel: 'ultra' } } },
        {},
      )
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), agentsMdWithBoth)
      const leanRulesDrift = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.status')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        blockLevel?: string | null
        effectiveLevel: string
      }
      assert.equal(leanRulesDrift.ok, true)
      assert.equal(leanRulesDrift.status, 'outdated')
      assert.equal(leanRulesDrift.blockLevel, 'full')
      assert.equal(leanRulesDrift.effectiveLevel, 'ultra')

      // Lossless toggle off -> on retains defaultLevel='ultra' and bandBridge=true; off yields stale_disabled
      const setLeanOff = (await mock.rpcHandlers.get('flowdeck.config.set')!(
        { patch: { modules: { leanCoding: false } } },
        {},
      )) as typeof setLeanOn
      assert.equal(setLeanOff.ok, true)
      assert.equal(setLeanOff.config?.modules.leanCoding, false)
      assert.equal(setLeanOff.config?.leanCoding?.defaultLevel, 'ultra')
      assert.equal(setLeanOff.config?.leanCoding?.bandBridge, true)
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), agentsMdWithBoth)

      const leanRulesStale = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.status')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        effectiveEnabled: boolean
      }
      assert.equal(leanRulesStale.ok, true)
      assert.equal(leanRulesStale.status, 'stale_disabled')
      assert.equal(leanRulesStale.effectiveEnabled, false)

      // Explicit remove deletes ONLY flowdeck:lean-coding block and preserves flowdeck:rules byte-for-byte
      const leanRulesRemove = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.remove')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        removed?: boolean
      }
      assert.equal(leanRulesRemove.ok, true)
      assert.equal(leanRulesRemove.status, 'absent')
      assert.equal(leanRulesRemove.removed, true)
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), agentsMdAfterFlowdeckRules)

      // After global OFF, skills.list returns 27 core skills again and unmanaged/unmodified ponytail pack is cleaned up
      const skillsOffAgain = (await mock.rpcHandlers.get('flowdeck.skills.list')!({ cwd: wsDir }, {})) as typeof skillsOff
      assert.equal(skillsOffAgain.ok, true)
      assert.equal(skillsOffAgain.data.skills.length, 29)

      // Workspace preset override via flowdeck.prefs.set enables Lean Coding for this workspace while global stays OFF
      const wsPrefKey = workspacePresetPrefKeyForPath(wsDir)
      const prefSetRes = (await mock.rpcHandlers.get('flowdeck.prefs.set')!(
        {
          key: wsPrefKey,
          value: JSON.stringify({
            workspacePath: wsDir,
            leanCoding: true,
            leanCodingLevel: 'lite',
            updatedAt: Date.now(),
          }),
        },
        {},
      )) as { ok: boolean }
      assert.equal(prefSetRes.ok, true)

      const skillsWsOn = (await mock.rpcHandlers.get('flowdeck.skills.list')!({ cwd: wsDir }, {})) as typeof skillsOn
      assert.equal(skillsWsOn.ok, true)
      assert.equal(skillsWsOn.data.skills.length, 33)

      const hygieneWsOn = (await mock.rpcHandlers.get('flowdeck.hygiene.get')!({ cwd: wsDir }, {})) as typeof hygieneOff
      assert.equal(hygieneWsOn.ok, true)
      assert.equal(hygieneWsOn.enabled, true)
      assert.equal(hygieneWsOn.level, 'lite')

      // Active TestStateTracker is exposed and wired to worker runtime
      const activeTracker = getActiveTestStateTracker()
      assert.ok(activeTracker !== null)
      const beforeIngest = activeTracker!.getState(wsDir)
      assert.equal(beforeIngest.state, null)
      const trackerDirect = createTestStateTracker()
      trackerDirect.ingestWorkerReadMessages(wsDir, [
        { tools: ['Bash'], text: 'npm test\n12 passed, 0 failed' },
      ])
      assert.equal(trackerDirect.getState(wsDir).state, 'pass')

      // Malformed flowdeck:lean-coding marker hard-refusal on status/sync/remove (0 bytes modified)
      const malformedAgentsMd = `${agentsMdAfterFlowdeckRules}\n<!-- flowdeck:lean-coding:start v1 level=lite -->\nunclosed\n`
      await fs.writeFile(agentsMdPath, malformedAgentsMd, 'utf8')
      const malformedStatus = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.status')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
      }
      assert.equal(malformedStatus.ok, false)
      assert.equal(malformedStatus.status, 'malformed')
      const malformedSync = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.sync')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        changed?: boolean
      }
      assert.equal(malformedSync.ok, false)
      assert.equal(malformedSync.status, 'malformed')
      assert.equal(malformedSync.changed, false)
      const malformedRemove = (await mock.rpcHandlers.get('flowdeck.rules.leanCoding.remove')!({ cwd: wsDir }, {})) as {
        ok: boolean
        status: string
        removed?: boolean
      }
      assert.equal(malformedRemove.ok, false)
      assert.equal(malformedRemove.status, 'malformed')
      assert.equal(malformedRemove.removed, false)
      assert.equal(await fs.readFile(agentsMdPath, 'utf8'), malformedAgentsMd)

      // Status bar updated with flowdeck-work and flowdeck-env
      const ids = new Set(mock.statusBarUpdates.map((u) => u.id))
      assert.ok(ids.has('flowdeck-work'))
      assert.ok(ids.has('flowdeck-env'))

      await deactivate()
    } finally {
      await deactivate().catch(() => {})
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('workerRead feeds TestStateTracker when Lean Coding is enabled (and skips when disabled); hygiene.refresh calls refresh()', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-rpc-hygiene-'))
    const wsDir = path.join(tmpRoot, 'ws')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const handlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>()
      const chunkStore = createRpcChunkStore()
      const tracker = createTestStateTracker()
      let leanEnabled = false
      let getCalls = 0
      let refreshCalls = 0
      let notifiedTestState = 0

      const baseSnapshot = {
        workspacePath: wsDir,
        computedAt: Date.now(),
        level: 'full' as const,
        coverage: {
          state: 'observed' as const,
          reasons: ['local_git_and_hook' as const],
          gitObserved: true,
          testsObserved: true,
          externalBandObserved: false,
        },
        reuse: { reusePct: 75, reused: 3, created: 1 },
        callers: { openCount: 0, locations: [] },
        tests: { state: 'pass' as const, passed: 10, failed: 0 },
        debt: { shortcutCount: 0, noTriggerCount: 0 },
        externalBand: null,
      }

      const disposables = registerFlowDeckRpcHandlers({
        orca: {
          host: { has: () => false, call: async () => ({}) },
          panels: {
            handle: (name: string, fn: (input: unknown, ctx: unknown) => Promise<unknown>) => {
              handlers.set(name, fn)
              return { dispose() { handlers.delete(name) } }
            },
            post: () => {},
          },
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['orca'],
        inFlight: createInFlightTracker(),
        core: { apiOk: (data: unknown) => ({ ok: true, data }), apiErr: (code: string, message: string) => ({ ok: false, error: { code, message } }) } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['core'],
        runtime: {
          services: {
            settingsLogs: { getPrefs: async () => ({ ok: true, data: { prefs: {} } }) },
          },
          assembly: { skills: { invalidate: () => {} } },
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['runtime'],
        workspaceSync: {
          getFocusedCwd: () => wsDir,
          getWorkspaces: () => [{ id: 'ws-1', name: 'ws', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
          findRemoteWorkspace: () => null,
          notifyChanged: () => {},
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['workspaceSync'],
        workRouteRuntime: { setLeanCodingWorkspaces: () => {} } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['workRouteRuntime'],
        deliveryTracker: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['deliveryTracker'],
        navigationIntent: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['navigationIntent'],
        chunkStore,
        configStore: {
          load: async () => {
            const cfg = createDefaultFlowDeckConfigV1()
            cfg.modules.leanCoding = leanEnabled
            return cfg
          },
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['configStore'],
        cooldownStore: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['cooldownStore'],
        promptRegistry: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['promptRegistry'],
        chatRegistry: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['chatRegistry'],
        orchestration: {
          getCachedSnapshot: () => ({
            at: Date.now(),
            available: true,
            totalActiveWorkers: 1,
            totalPendingGates: 0,
            runs: [
              {
                runId: 'run-1',
                objective: 'obj',
                coordinatorWorkspaceId: 'ws-1',
                tasks: [],
                gates: [],
                counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
                workers: [
                  {
                    dispatchId: 'disp-1',
                    taskId: 't-1',
                    runId: 'run-1',
                    state: 'running',
                    liveness: 'live',
                    terminalState: 'active',
                    isChatWorker: true,
                    workspace: wsDir,
                  },
                ],
              },
            ],
          }),
          workerRead: async () => ({
            ok: true,
            dispatchId: 'disp-1',
            messages: [
              { id: 'm1', role: 'assistant', tools: ['Bash'], text: 'npm test\n8 passed, 0 failed' },
            ],
          }),
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['orchestration'],
        onboardingWatcher: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['onboardingWatcher'],
        dataDir: tmpRoot,
        pluginRoot: path.resolve(SRC_DIR, '..'),
        pluginVersion: '1.0.0',
        coreVersion: 'sha256-test',
        realHomeDir: tmpRoot,
        log: () => {},
        readDeliveryOptions: async () => ({} as never),
        refreshStatusBar: async () => {},
        hygieneService: {
          getSnapshot: async () => {
            getCalls += 1
            return baseSnapshot
          },
          refresh: async () => {
            refreshCalls += 1
            return baseSnapshot
          },
          notifyAgentStatusChanged: () => {},
          notifyTestStateChanged: () => {
            notifiedTestState += 1
          },
          onSnapshotChanged: () => () => {},
          invalidate: () => {},
          dispose: () => {},
        },
        testStateTracker: tracker,
      })

      assert.equal(handlers.size, 96)

      // Disabled: workerRead does NOT ingest into TestStateTracker, hygiene.get/refresh invoke 0 git calls
      await handlers.get('flowdeck.orchestration.workerRead')!({ dispatchId: 'disp-1' }, {})
      assert.equal(tracker.getState(wsDir).state, null)
      assert.equal(notifiedTestState, 0)
      await handlers.get('flowdeck.hygiene.get')!({ cwd: wsDir }, {})
      await handlers.get('flowdeck.hygiene.refresh')!({ cwd: wsDir }, {})
      assert.equal(getCalls, 0)
      assert.equal(refreshCalls, 0)

      // Enabled: workerRead ingests test pass and notifies hygieneService; hygiene.get/refresh route properly
      leanEnabled = true
      await handlers.get('flowdeck.orchestration.workerRead')!({ dispatchId: 'disp-1' }, {})
      assert.equal(tracker.getState(wsDir).state, 'pass')
      assert.equal(tracker.getState(wsDir).passed, 8)
      assert.equal(notifiedTestState, 1)

      const hGet = (await handlers.get('flowdeck.hygiene.get')!({ cwd: wsDir }, {})) as { ok: boolean; enabled: boolean }
      const hRef = (await handlers.get('flowdeck.hygiene.refresh')!({ cwd: wsDir }, {})) as { ok: boolean; enabled: boolean }
      assert.equal(hGet.ok, true)
      assert.equal(hGet.enabled, true)
      assert.equal(hRef.ok, true)
      assert.equal(hRef.enabled, true)
      assert.equal(getCalls, 1)
      assert.equal(refreshCalls, 1)

      for (const d of disposables) d.dispose()
      chunkStore.dispose()
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('orchestration background watcher pushes only on signature change and wakes for external CLI runs after active pull', async () => {
    let activeNeed = false
    let currentSnap = {
      at: 1_000,
      available: true,
      runs: [] as Array<{
        runId: string
        objective: string
        tasks: Array<{ id: string; title: string; status: string }>
        workers: Array<{
          dispatchId: string
          taskId: string
          ticketKey?: string
          runId: string
          state: string
          liveness: string
          terminalState: string
          isChatWorker: boolean
          waitingOnHuman?: string
        }>
        gates: Array<{ id: string; taskId: string; runId: string; status: string; question: string }>
        counts: { totalTasks: number; completedTasks: number; failedTasks: number; activeWorkers: number; pendingGates: number }
      }>,
      totalActiveWorkers: 0,
      totalPendingGates: 0,
    }

    const pushes: number[] = []
    const watcher = createOrchestrationBackgroundWatcher({
      orchestration: {
        snapshot: async () => ({ ...currentSnap }),
        hasBackgroundWatchNeed: () => activeNeed,
        getCachedSnapshot: () => ({ ...currentSnap }),
      },
      isEnabled: () => true,
      onSignatureChanged: (snap) => {
        pushes.push(snap.at)
      },
      intervalMs: 60_000,
      idleSleepLimit: 2,
    })

    try {
      // Same state with newer `at` -> identical signature
      const sig1 = computeOrchestrationSignature(currentSnap)
      const sig2 = computeOrchestrationSignature({ ...currentSnap, at: 2_000 })
      assert.equal(sig1, sig2)

      // Active pull records initial empty snapshot and wakes watcher even when idle
      watcher.recordSnapshot(currentSnap)
      watcher.wake({ force: true })
      assert.equal(watcher.isWatching(), true)

      // Tick 1 with unchanged empty snapshot (only `at` changed) -> 0 pushes
      currentSnap = { ...currentSnap, at: 3_000 }
      await watcher.tick()
      assert.deepEqual(pushes, [])

      // External CLI launches a Run -> Tick 2 detects signature change immediately!
      activeNeed = true
      currentSnap = {
        at: 4_000,
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 0,
        runs: [
          {
            runId: 'cli-run-1',
            objective: 'External CLI run',
            tasks: [{ id: 't1', title: '#146', status: 'in_progress' }],
            workers: [
              { dispatchId: 'd1', taskId: 't1', ticketKey: '146', runId: 'cli-run-1', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: true },
            ],
            gates: [],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
          },
        ],
      }
      await watcher.tick()
      assert.deepEqual(pushes, [4_000])

      // Tick 3 with same run state & newer `at` -> 0 redundant pushes
      currentSnap = { ...currentSnap, at: 5_000 }
      await watcher.tick()
      assert.deepEqual(pushes, [4_000])

      // Gate appears -> signature changes -> immediate push
      currentSnap = {
        ...currentSnap,
        at: 6_000,
        totalPendingGates: 1,
        runs: [
          {
            ...currentSnap.runs[0]!,
            gates: [{ id: 'g1', taskId: 't1', runId: 'cli-run-1', status: 'pending', question: 'Ship?' }],
            counts: { ...currentSnap.runs[0]!.counts, pendingGates: 1 },
          },
        ],
      }
      await watcher.tick()
      assert.deepEqual(pushes, [4_000, 6_000])

      // Worker transitions waitingOnHuman -> signature changes -> immediate push
      currentSnap = {
        ...currentSnap,
        at: 7_000,
        runs: [
          {
            ...currentSnap.runs[0]!,
            workers: [{ ...currentSnap.runs[0]!.workers[0]!, waitingOnHuman: 'blocked' }],
          },
        ],
      }
      await watcher.tick()
      assert.deepEqual(pushes, [4_000, 6_000, 7_000])

      // Run settles and goes idle -> pushes cleared state, then sleeps after idleSleepLimit ticks
      activeNeed = false
      currentSnap = { at: 8_000, available: true, runs: [], totalActiveWorkers: 0, totalPendingGates: 0 }
      await watcher.tick()
      assert.deepEqual(pushes, [4_000, 6_000, 7_000, 8_000])
      assert.equal(watcher.isWatching(), true)
      await watcher.tick()
      assert.equal(watcher.isWatching(), false)
    } finally {
      watcher.dispose()
    }
  })

  test('workspace.preset.{get,set} persists canonical key, merges three-state patches, deletes on clear-all, and broadcasts requested cwd when pinned', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-ws-preset-rpc-'))
    const dataDir = path.join(tmpRoot, 'data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsFocused = path.join(tmpRoot, 'repo-focused')
    const wsPinned = path.join(tmpRoot, 'repo-pinned')
    await Promise.all([
      fs.mkdir(dataDir, { recursive: true }),
      fs.mkdir(homeDir, { recursive: true }),
      fs.mkdir(wsFocused, { recursive: true }),
      fs.mkdir(wsPinned, { recursive: true }),
    ])

    const prevEnv = {
      ORCA_FLOWDECK_DATA_DIR: process.env.ORCA_FLOWDECK_DATA_DIR,
      ORCA_FLOWDECK_REAL_HOME: process.env.ORCA_FLOWDECK_REAL_HOME,
      ORCA_FLOWDECK_DISABLE_IPC: process.env.ORCA_FLOWDECK_DISABLE_IPC,
      ORCA_FLOWDECK_DISABLE_OS_OPEN: process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN,
      ORCA_FLOWDECK_DISABLE_CLI_POLL: process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL,
      ORCA_FLOWDECK_DISABLE_CLI_LAUNCH: process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH,
    }
    process.env.ORCA_FLOWDECK_DATA_DIR = dataDir
    process.env.ORCA_FLOWDECK_REAL_HOME = homeDir
    process.env.ORCA_FLOWDECK_DISABLE_IPC = '1'
    process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH = '1'

    const mock = createMockOrcaWorker({ workspacePath: wsFocused })
    const origHostCall = mock.orca.host.call.bind(mock.orca.host)
    mock.orca.host.call = (async (method: string, params?: Record<string, unknown>) => {
      if (method === 'workspace.list') {
        return {
          workspaces: [
            { id: 'ws-focused', name: 'repo-focused', path: wsFocused, branch: 'main', kind: 'worktree', projectId: 'proj-focused', hostId: 'local' },
            { id: 'ws-pinned', name: 'repo-pinned', path: wsPinned, branch: 'main', kind: 'worktree', projectId: 'proj-pinned', hostId: 'local' },
          ],
        }
      }
      if (method === 'workspace.readContext') {
        return { workspaceId: 'ws-focused', displayName: 'repo-focused', branch: 'main' }
      }
      return origHostCall(method as never, params as never)
    }) as typeof mock.orca.host.call

    try {
      await activate(mock.orca)
      const getPreset = mock.rpcHandlers.get('flowdeck.workspace.preset.get')
      const setPreset = mock.rpcHandlers.get('flowdeck.workspace.preset.set')
      const getPrefs = mock.rpcHandlers.get('flowdeck.prefs.get')
      assert.ok(getPreset, 'flowdeck.workspace.preset.get must be registered')
      assert.ok(setPreset, 'flowdeck.workspace.preset.set must be registered')
      assert.ok(getPrefs)

      const pinnedKey = workspacePresetPrefKeyForPath(wsPinned)
      const focusedKey = workspacePresetPrefKeyForPath(wsFocused)

      // 1. Initial read on pinned non-focused workspace -> null preset + global effective defaults
      const initRes = (await getPreset({ cwd: wsPinned }, {})) as {
        ok: boolean
        cwd: string
        prefKey: string
        preset: Record<string, unknown> | null
        effective: { smartRouting: boolean; leanCoding: boolean; leanCodingLevel: string; agent: string }
      }
      assert.equal(initRes.ok, true)
      assert.equal(initRes.cwd, wsPinned)
      assert.equal(initRes.prefKey, pinnedKey)
      assert.equal(initRes.preset, null)
      assert.equal(initRes.effective.smartRouting, true)
      assert.equal(initRes.effective.leanCoding, false)

      // 2. Write preset for pinned non-focused workspace while host focus is on wsFocused
      mock.posted.length = 0
      const setRes = (await setPreset(
        {
          cwd: wsPinned,
          patch: {
            smartRouting: false,
            agent: 'codex',
            leanCoding: true,
            leanCodingLevel: 'ultra',
          },
        },
        {},
      )) as {
        ok: boolean
        cwd: string
        prefKey: string
        deleted: boolean
        preset: Record<string, unknown> | null
        effective: {
          smartRouting: boolean
          smartRoutingSource: string
          agent: string
          agentSource: string
          leanCoding: boolean
          leanCodingLevel: string
          leanCodingLevelSource: string
        }
      }
      assert.equal(setRes.ok, true)
      assert.equal(setRes.cwd, wsPinned)
      assert.equal(setRes.prefKey, pinnedKey)
      assert.equal(setRes.deleted, false)
      assert.equal(setRes.preset?.smartRouting, false)
      assert.equal(setRes.preset?.agent, 'codex')
      assert.equal(setRes.preset?.leanCoding, true)
      assert.equal(setRes.preset?.leanCodingLevel, 'ultra')
      assert.equal(setRes.effective.smartRouting, false)
      assert.equal(setRes.effective.smartRoutingSource, 'workspace')
      assert.equal(setRes.effective.agent, 'codex')
      assert.equal(setRes.effective.agentSource, 'workspace-override')
      assert.equal(setRes.effective.leanCoding, true)
      assert.equal(setRes.effective.leanCodingLevel, 'ultra')
      assert.equal(setRes.effective.leanCodingLevelSource, 'workspace')

      // Worker reads back identical preset under canonical key; focused workspace remains untouched
      const prefsAfterSet = (await getPrefs(undefined, {})) as { ok: boolean; data: { prefs: Record<string, string> } }
      assert.equal(prefsAfterSet.ok, true)
      assert.equal(typeof prefsAfterSet.data.prefs[pinnedKey], 'string')
      assert.equal(Object.hasOwn(prefsAfterSet.data.prefs, focusedKey), false)
      const workerReadPinned = readWorkspaceDispatchPreset(prefsAfterSet.data.prefs, wsPinned)
      assert.equal(workerReadPinned?.agent, 'codex')
      assert.equal(workerReadPinned?.smartRouting, false)
      assert.equal(workerReadPinned?.leanCoding, true)
      assert.equal(workerReadPinned?.leanCodingLevel, 'ultra')

      // Broadcast uses requested pinned cwd (NOT host focused cwd!)
      await new Promise((r) => setTimeout(r, 320))
      const changedEvents = mock.posted.filter((e) => e.event === 'flowdeck.changed')
      assert.ok(changedEvents.length >= 1, 'must emit flowdeck.changed after preset write')
      assert.ok(
        changedEvents.some((e) => (e.payload as { cwd?: string }).cwd === wsPinned),
        'flowdeck.changed must target requested pinned cwd',
      )
      assert.equal(
        changedEvents.some((e) => (e.payload as { cwd?: string }).cwd === wsFocused),
        false,
        'flowdeck.changed must NOT broadcast host focused cwd when writing pinned workspace preset',
      )

      // 3. Three-state partial clear: clear agent & leanCodingLevel, preserve smartRouting & leanCoding
      const partialRes = (await setPreset(
        { cwd: wsPinned, patch: { agent: null, leanCodingLevel: '' } },
        {},
      )) as {
        ok: boolean
        deleted: boolean
        preset: Record<string, unknown> | null
        effective: { smartRouting: boolean; leanCoding: boolean; agentSource: string }
      }
      assert.equal(partialRes.ok, true)
      assert.equal(partialRes.deleted, false)
      assert.equal(partialRes.preset?.agent, undefined)
      assert.equal(partialRes.preset?.leanCodingLevel, undefined)
      assert.equal(partialRes.preset?.smartRouting, false)
      assert.equal(partialRes.preset?.leanCoding, true)
      assert.equal(partialRes.effective.agentSource, 'fallback')

      // 4. Clear all remaining fields -> deletes key completely from prefs
      const clearAllRes = (await setPreset(
        { cwd: wsPinned, patch: { smartRouting: null, leanCoding: null } },
        {},
      )) as { ok: boolean; deleted: boolean; preset: Record<string, unknown> | null }
      assert.equal(clearAllRes.ok, true)
      assert.equal(clearAllRes.deleted, true)
      assert.equal(clearAllRes.preset, null)

      const prefsAfterClear = (await getPrefs(undefined, {})) as { ok: boolean; data: { prefs: Record<string, string> } }
      assert.equal(Object.hasOwn(prefsAfterClear.data.prefs, pinnedKey), false)
      assert.equal(readWorkspaceDispatchPreset(prefsAfterClear.data.prefs, wsPinned), null)

      const readAfterClear = (await getPreset({ cwd: wsPinned }, {})) as { ok: boolean; preset: unknown }
      assert.equal(readAfterClear.ok, true)
      assert.equal(readAfterClear.preset, null)
    } finally {
      await deactivate()
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('stops usageQuotaPoller 5-minute interval on re-activate and deactivate', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-worker-quota-stop-'))
    const dataDir = path.join(tmpRoot, 'data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsDir = path.join(tmpRoot, 'repo')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(homeDir, { recursive: true })
    await fs.mkdir(wsDir, { recursive: true })

    const prevEnv = {
      ORCA_FLOWDECK_DATA_DIR: process.env.ORCA_FLOWDECK_DATA_DIR,
      ORCA_FLOWDECK_REAL_HOME: process.env.ORCA_FLOWDECK_REAL_HOME,
      ORCA_FLOWDECK_DISABLE_IPC: process.env.ORCA_FLOWDECK_DISABLE_IPC,
      ORCA_FLOWDECK_DISABLE_OS_OPEN: process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN,
      ORCA_FLOWDECK_DISABLE_CLI_POLL: process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL,
      ORCA_FLOWDECK_DISABLE_CLI_LAUNCH: process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH,
    }
    process.env.ORCA_FLOWDECK_DATA_DIR = dataDir
    process.env.ORCA_FLOWDECK_REAL_HOME = homeDir
    process.env.ORCA_FLOWDECK_DISABLE_IPC = '1'
    process.env.ORCA_FLOWDECK_DISABLE_OS_OPEN = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_POLL = '1'
    process.env.ORCA_FLOWDECK_DISABLE_CLI_LAUNCH = '1'

    const origSetInterval = globalThis.setInterval
    const origClearInterval = globalThis.clearInterval
    const quotaHandles: ReturnType<typeof setInterval>[] = []
    const clearedHandles = new Set<ReturnType<typeof setInterval>>()

    globalThis.setInterval = ((handler: Parameters<typeof origSetInterval>[0], timeout?: number, ...args: unknown[]) => {
      const handle = origSetInterval(handler, timeout, ...(args as []))
      if (timeout === DEFAULT_QUOTA_POLL_INTERVAL_MS) quotaHandles.push(handle)
      return handle
    }) as typeof setInterval
    globalThis.clearInterval = ((id?: ReturnType<typeof setInterval>) => {
      if (id !== undefined) clearedHandles.add(id)
      return origClearInterval(id)
    }) as typeof clearInterval

    const mock = createMockOrcaWorker({ workspacePath: wsDir })
    try {
      await activate(mock.orca)
      assert.equal(quotaHandles.length, 1)
      assert.equal(clearedHandles.has(quotaHandles[0]!), false)

      await activate(mock.orca)
      assert.equal(quotaHandles.length, 2)
      assert.equal(clearedHandles.has(quotaHandles[0]!), true)
      assert.equal(clearedHandles.has(quotaHandles[1]!), false)

      await deactivate()
      assert.equal(clearedHandles.has(quotaHandles[1]!), true)
    } finally {
      await deactivate()
      globalThis.setInterval = origSetInterval
      globalThis.clearInterval = origClearInterval
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
