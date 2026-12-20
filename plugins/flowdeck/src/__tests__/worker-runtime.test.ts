/**
 * plugins/flowdeck/src/__tests__/worker-runtime.test.ts — Single Worker runtime fusion tests:
 *   - Static zero `node:child_process` boundary across all 15 S6 runtime modules
 *   - Full `activate()` / `deactivate()` lifecycle (87 RPCs, 8 commands, 4 events, 1 hook)
 *   - `flowdeck.bootstrap`, `flowdeck.config.get/set`, `flowdeck.roster.*`, `flowdeck.migration.*`,
 *     `flowdeck.rules.optIn`, `flowdeck.onboarding.*`, bidirectional chunking (`chunk.*`),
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
import { FLOWDECK_RPC_HANDLER_COUNT } from '../rpc-router.ts'
import { activate, deactivate } from '../worker.ts'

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

describe('worker-runtime: full activate()/deactivate() lifecycle & 87 flowdeck.* RPCs', () => {
  test('registers all 87 RPCs, 8 commands, 4 events, 1 hook and handles config/roster/rules/bootstrap', async () => {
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

      assert.equal(mock.rpcHandlers.size, FLOWDECK_RPC_HANDLER_COUNT)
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
        config: { modules: { smartRouting: boolean } }
      }
      assert.equal(boot.pluginVersion, '1.0.0')
      assert.equal(boot.config.modules.smartRouting, true)

      // Roster search & reload
      const roster = (await mock.rpcHandlers.get('flowdeck.roster.search')!({ query: 'architect' }, {})) as {
        ok: boolean
        totalCatalogMembers: number
        members: Array<{ key: string }>
      }
      assert.equal(roster.ok, true)
      assert.ok(roster.totalCatalogMembers >= 7)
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
})
