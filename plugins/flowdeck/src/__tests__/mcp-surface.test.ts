/**
 * plugins/flowdeck/src/__tests__/mcp-surface.test.ts — Converged FlowDeck MCP surface,
 * manifest launch line, bundle sync, server-side anti-poisoning `flowdeck_routing` IPC round-trip,
 * and write-disconnect anti-duplication verification.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadFlowDeckCoreModule, loadFlowDeckCoreRuntime } from '../core-facade.ts'
import { createRoutingIpcBridge, MCP_SERVER_FILENAME, syncMcpServerBundle } from '../mcp-sync.ts'
import { createConfigStore } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUNDLE_PATH = path.join(PLUGIN_ROOT, 'bundle', MCP_SERVER_FILENAME)

const EXPECTED_SERVER_NAME = 'orca-flowdeck'
const EXPECTED_VERSION = '1.1.3'
const OLD_HOST_RE = /antigravity|mattpocock/i

interface RpcMessage {
  id?: number
  result?: {
    serverInfo?: { name?: string; version?: string }
    capabilities?: Record<string, unknown>
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
    resources?: unknown[]
    content?: Array<{ type?: string; text?: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }
  error?: { code?: number; message?: string }
}

interface McpClientHandle {
  send(method: string, params?: unknown): Promise<RpcMessage>
  notify(method: string, params?: unknown): void
  close(): Promise<void>
}

async function readManifestMcpLaunch(): Promise<{ command: string; args: string[] }> {
  const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
    contributes: { mcpServers: Array<{ name: string; command: string; args: string[] }> }
  }
  const server = manifest.contributes.mcpServers[0]
  assert.ok(server, 'orca-plugin.json must declare flowdeck mcpServers entry')
  assert.equal(server.name, 'flowdeck')
  return { command: server.command, args: [...server.args] }
}

async function startMcp(args: string[], env: NodeJS.ProcessEnv): Promise<McpClientHandle> {
  const child = spawn(process.execPath, args, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const waiting = new Map<number, (msg: RpcMessage) => void>()
  let buf = ''
  let stderr = ''
  let nextId = 0

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (c: string) => { stderr += c.slice(0, 4000) })
  child.stdout.on('data', (chunk: string) => {
    buf += chunk
    for (let idx = buf.indexOf('\n'); idx !== -1; idx = buf.indexOf('\n')) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const parsed = JSON.parse(line) as RpcMessage
      if (parsed.id !== undefined) waiting.get(parsed.id)?.(parsed)
    }
  })

  return {
    send(method, params) {
      return new Promise<RpcMessage>((resolve, reject) => {
        const id = ++nextId
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error(`MCP ${method} timed out; stderr=${stderr}`))
        }, 15_000)
        waiting.set(id, (msg) => {
          clearTimeout(timer)
          waiting.delete(id)
          resolve(msg)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    },
    async close() {
      child.stdin.end()
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          child.kill()
          resolve()
        }, 1500)
        child.once('close', () => {
          clearTimeout(t)
          resolve()
        })
      })
    },
  }
}

async function handshake(mcp: McpClientHandle, clientName = 'flowdeck-surface-test'): Promise<RpcMessage> {
  const init = await mcp.send('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: clientName, version: '1.0.0' },
  })
  assert.equal(init.error, undefined, JSON.stringify(init.error))
  mcp.notify('notifications/initialized', {})
  return init
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-mcp-surface-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe('mcp-surface: handshake, manifest launch, retired tools, sync & IPC routing bridge', () => {
  test('committed bundle and manifest launch line serve identical orca-flowdeck surface with zero resources & zero old-host wording', async () => {
    const manifestLaunch = await readManifestMcpLaunch()

    await withTempDir(async (tmpRoot) => {
      const dataDir = path.join(tmpRoot, 'data')
      const logs: string[] = []

      // syncMcpServerBundle copies bundle/mcp-server.mjs -> <dataDir>/mcp-server.mjs
      const destPath = await syncMcpServerBundle(PLUGIN_ROOT, dataDir, (m) => logs.push(m))
      assert.equal(destPath, path.join(dataDir, MCP_SERVER_FILENAME))
      const stat1 = await fs.stat(destPath)
      assert.ok(stat1.size > 0)

      // Second sync is a no-op (byte-identical)
      const destPath2 = await syncMcpServerBundle(PLUGIN_ROOT, dataDir, (m) => logs.push(m))
      assert.equal(destPath2, destPath)
      assert.ok(logs.some((l) => l.includes('up to date')))

      // 1. Direct bundle launch
      const direct = await startMcp(
        [BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
        { PATH: process.env.PATH, HOME: tmpRoot },
      )
      let directTools: unknown
      try {
        const init = await handshake(direct, 'direct-surface')
        assert.deepEqual(init.result?.serverInfo, { name: EXPECTED_SERVER_NAME, version: EXPECTED_VERSION })
        assert.deepEqual(init.result?.capabilities, { tools: { listChanged: true } })
        assert.equal(Object.hasOwn(init.result?.capabilities ?? {}, 'resources'), false)

        const resources = await direct.send('resources/list')
        assert.equal(resources.error?.code, -32601)

        const list = await direct.send('tools/list')
        assert.equal(list.error, undefined)
        directTools = list.result?.tools
        assert.equal(list.result?.tools?.length, 11)
        assert.equal(OLD_HOST_RE.test(JSON.stringify(list.result?.tools)), false)

        // Calling permanently retired tools must fail with isError: true
        for (const retired of ['suggest_next_steps', 'tar_plan_team', 'tar_catalog_search', 'tar_prompt_manage']) {
          const res = await direct.send('tools/call', { name: retired, arguments: {} })
          assert.equal(res.result?.isError, true, `retired tool ${retired} must be rejected`)
        }
      } finally {
        await direct.close()
      }

      // 2. Manifest inline launch script via ORCA_FLOWDECK_DATA_DIR
      const viaEnv = await startMcp(manifestLaunch.args, {
        PATH: process.env.PATH,
        HOME: tmpRoot,
        ORCA_FLOWDECK_DATA_DIR: dataDir,
      })
      try {
        const init = await handshake(viaEnv, 'manifest-env-surface')
        assert.deepEqual(init.result?.serverInfo, { name: EXPECTED_SERVER_NAME, version: EXPECTED_VERSION })
        const list = await viaEnv.send('tools/list')
        assert.deepEqual(list.result?.tools, directTools)
      } finally {
        await viaEnv.close()
      }

      // 3. Manifest inline launch script via `<realHome>/.orca/flowdeck/data-dir.json` pointer
      const pointerDir = path.join(tmpRoot, '.orca', 'flowdeck')
      await fs.mkdir(pointerDir, { recursive: true })
      await fs.writeFile(path.join(pointerDir, 'data-dir.json'), JSON.stringify({ dataDir }), 'utf8')
      const viaPointer = await startMcp(manifestLaunch.args, {
        PATH: process.env.PATH,
        HOME: path.join(tmpRoot, 'ignored-home'),
        ORCA_FLOWDECK_REAL_HOME: tmpRoot,
      })
      try {
        const init = await handshake(viaPointer, 'manifest-pointer-surface')
        assert.deepEqual(init.result?.serverInfo, { name: EXPECTED_SERVER_NAME, version: EXPECTED_VERSION })
        const list = await viaPointer.send('tools/list')
        assert.deepEqual(list.result?.tools, directTools)
      } finally {
        await viaPointer.close()
      }
    })
  })

  test('isWriteFlowDeckTool classifies flowdeck_routing(health) as read-only and cooldown_set/cooldown_clear as writes', async () => {
    const core = await loadFlowDeckCoreModule()
    assert.equal(core.isWriteFlowDeckTool('flowdeck_routing', { action: 'health' }), false)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_routing', { action: 'cooldown_set' }), true)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_routing', { action: 'cooldown_clear' }), true)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_context'), false)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_issue_create'), true)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_issue_patch'), true)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_map_plan_create'), true)
    assert.equal(core.isWriteFlowDeckTool('flowdeck_map_link'), true)
  })

  test('end-to-end IPC bridge: flowdeck_routing health, anti-poisoning cooldown_set, dispatchId idempotency, cooldown_clear, and flowdeck_context', async () => {
    await withTempDir(async (tmpRoot) => {
      const dataDir = path.join(tmpRoot, 'data')
      const wsDir = path.join(tmpRoot, 'workspace')
      await fs.mkdir(dataDir, { recursive: true })
      await fs.mkdir(wsDir, { recursive: true })

      let nowMs = 1_770_000_000_000
      const mutations: Array<{ action: string; activeCount: number }> = []
      const configStore = createConfigStore({ dataDir })
      const cooldownStore = createCooldownStore({ dataDir, now: () => nowMs })
      const onRoutingExec = createRoutingIpcBridge({
        dataDir,
        configStore,
        cooldownStore,
        getHostKind: () => 'local',
        getConcurrencyReport: () => ({
          probedAt: nowMs,
          countWaitingAsActive: false,
          byAgent: {
            claude: { working: 1, starting: 0, waiting: 0, active: 1, cap: 2, remaining: 1 },
          },
          omittedHostIds: [],
        }),
        getAgentCatalog: () => ({
          probedAt: nowMs,
          source: 'test-stub',
          agents: [
            { id: 'claude', name: 'Claude', isDefault: true, available: true, unavailableReason: null, supportsModel: true, models: [] },
            { id: 'codex', name: 'Codex', isDefault: false, available: true, unavailableReason: null, supportsModel: true, models: [] },
          ],
        }),
        onCooldownMutated: (info) => mutations.push({ action: info.action, activeCount: info.activeCount }),
        now: () => nowMs,
      })

      const runtime = await loadFlowDeckCoreRuntime({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        pluginVersion: EXPECTED_VERSION,
        onRoutingExec,
        stderrWrite: () => undefined,
      })

      const mcp = await startMcp(
        [BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
        { PATH: process.env.PATH, HOME: tmpRoot },
      )

      try {
        await handshake(mcp, 'e2e-routing-bridge')

        // 1. `flowdeck_routing(action="health")`: compact minimal snapshot
        const health1 = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: { action: 'health', cwd: wsDir },
        })
        assert.equal(health1.error, undefined)
        assert.notEqual(health1.result?.isError, true)
        const h1 = health1.result?.structuredContent as Record<string, unknown>
        assert.equal(h1.ok, true)
        assert.equal(h1.hostKind, 'local')
        assert.equal((h1.cooldowns as { activeCount: number }).activeCount, 0)
        assert.equal(Array.isArray(h1.availableAgents), true)
        assert.ok(JSON.stringify(h1).length < 1_000, 'health snapshot must stay minimal without run-list/roster bloat')

        // 2. Anti-poisoning: uncertain, business, terminal, and missing-failureKind attempts MUST be rejected with 0 writes
        const poisonCases = [
          { agent: 'claude', failureKind: 'outcome_unknown', detailText: 'uncertain' },
          { agent: 'claude', failureKind: 'worker_done_failed', detailText: 'unit test failed' },
          { agent: 'claude', failureKind: 'providerResponseFailed', detailText: 'generic crash' },
          { agent: 'claude' }, // attempts to bypass classifier via missing failureKind
        ]
        for (const args of poisonCases) {
          const poisoned = await mcp.send('tools/call', {
            name: 'flowdeck_routing',
            arguments: { action: 'cooldown_set', ...args },
          })
          assert.equal(poisoned.error, undefined)
          const p = poisoned.result?.structuredContent as Record<string, unknown>
          assert.equal(p.applied, false, `poison payload ${JSON.stringify(args)} must be rejected`)
          assert.equal(p.activeCooldownCount, 0)
        }
        assert.equal(mutations.length, 0)

        // 3. Valid `cooldown_set` passes classifyFailureForCooldown() and persists cooldowns.json
        const set1 = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: {
            action: 'cooldown_set',
            agent: 'claude',
            model: 'claude-opus-4-6',
            failureKind: 'modelUnavailable',
            detailText: 'model deprecated',
            dispatchId: 'ctx_dedup_1',
            planId: 'plan_117',
          },
        })
        assert.equal(set1.error, undefined)
        const s1 = set1.result?.structuredContent as Record<string, unknown>
        assert.equal(s1.ok, true)
        assert.equal(s1.applied, true)
        assert.equal(s1.deduplicated, false)
        assert.equal((s1.entry as { key: string }).key, 'model:claude:claude-opus-4-6')
        assert.equal(s1.activeCooldownCount, 1)
        assert.equal(mutations.length, 1)

        // 4. Duplicate `dispatchId` is idempotent (no backoff double-bump)
        const setDup = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: {
            action: 'cooldown_set',
            agent: 'claude',
            model: 'claude-opus-4-6',
            failureKind: 'modelUnavailable',
            dispatchId: 'ctx_dedup_1',
          },
        })
        const sDup = setDup.result?.structuredContent as Record<string, unknown>
        assert.equal(sDup.applied, false)
        assert.equal(sDup.deduplicated, true)
        assert.equal(mutations.length, 1)

        // 5. `health` reflects `partially_cooled` on claude
        const health2 = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: { action: 'health' },
        })
        const h2 = health2.result?.structuredContent as {
          cooldowns: { activeCount: number }
          availableAgents: Array<{ id: string; health: string }>
        }
        assert.equal(h2.cooldowns.activeCount, 1)
        assert.equal(h2.availableAgents.find((a) => a.id === 'claude')?.health, 'partially_cooled')

        // 6. `cooldown_clear` recovers the cooldown cleanly
        const cleared = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: { action: 'cooldown_clear', key: 'model:claude:claude-opus-4-6' },
        })
        const cl = cleared.result?.structuredContent as { ok: boolean; clearedKeys: string[]; remainingCount: number }
        assert.equal(cl.ok, true)
        assert.deepEqual(cl.clearedKeys, ['model:claude:claude-opus-4-6'])
        assert.equal(cl.remainingCount, 0)
        assert.equal(mutations.length, 2)

        // 7. Core tool `flowdeck_context` routes cleanly through `/ipc/v1/deck.exec` -> `deck_context`
        const ctxRes = await mcp.send('tools/call', {
          name: 'flowdeck_context',
          arguments: { cwd: wsDir },
        })
        assert.equal(ctxRes.error, undefined)
        assert.ok(Array.isArray(ctxRes.result?.content) && ctxRes.result!.content!.length > 0)
      } finally {
        await mcp.close()
        await runtime.dispose()
      }
    })
  })

  test('write disconnect after send: flowdeck_routing(cooldown_set) never auto-retries while flowdeck_routing(health) retries safely', async () => {
    await withTempDir(async (dataDir) => {
      const token = crypto.randomBytes(32).toString('hex')
      const instanceId = crypto.randomUUID()
      let cooldownCalls = 0
      let healthCalls = 0

      const server = http.createServer((req, res) => {
        if (req.url === '/ipc/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              ok: true,
              data: {
                pid: process.pid,
                instanceId,
                startedAt: Date.now(),
                pluginVersion: EXPECTED_VERSION,
                runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
              },
            }),
          )
          return
        }
        if (req.url === '/ipc/v1/routing.exec') {
          const chunks: Buffer[] = []
          req.on('data', (c: Buffer) => chunks.push(c))
          req.on('end', () => {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { action?: string }
            if (body.action === 'cooldown_set') {
              cooldownCalls += 1
              // Abruptly destroy connection after request received
              req.socket.destroy()
              return
            }
            if (body.action === 'health') {
              healthCalls += 1
              if (healthCalls === 1) {
                req.socket.destroy()
                return
              }
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(
                JSON.stringify({
                  ok: true,
                  data: {
                    content: [{ type: 'text', text: JSON.stringify({ ok: true, retried: true }) }],
                    structuredContent: { ok: true, retried: true },
                  },
                }),
              )
            }
          })
          return
        }
        res.writeHead(404).end()
      })

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const addr = server.address() as { port: number }
      await fs.writeFile(
        path.join(dataDir, 'flowdeck-ipc.json'),
        JSON.stringify({
          schemaVersion: 1,
          pid: process.pid,
          instanceId,
          startedAt: Date.now(),
          host: '127.0.0.1',
          port: addr.port,
          token,
          pluginVersion: EXPECTED_VERSION,
        }),
        'utf8',
      )

      const mcp = await startMcp(
        [BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
        { PATH: process.env.PATH, HOME: dataDir },
      )
      try {
        await handshake(mcp, 'disconnect-safety-test')

        // Write call: MUST NOT auto-retry on disconnect after send
        const writeRes = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: { action: 'cooldown_set', agent: 'claude', failureKind: 'usageLimitReached' },
        })
        assert.equal(writeRes.result?.isError, true)
        assert.equal(
          (writeRes.result?.structuredContent as { error?: { reason?: string } })?.error?.reason,
          'write_disconnected_after_send',
        )
        assert.equal(cooldownCalls, 1, 'write call must never be auto-retried after send')

        // Read-only `health`: MAY retry safely after transient disconnect
        const readRes = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: { action: 'health' },
        })
        assert.notEqual(readRes.result?.isError, true)
        assert.equal(readRes.result?.structuredContent?.ok, true)
        assert.equal(readRes.result?.structuredContent?.retried, true)
        assert.equal(healthCalls, 2)
      } finally {
        await mcp.close()
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections?.()
        })
      }
    })
  })
})
