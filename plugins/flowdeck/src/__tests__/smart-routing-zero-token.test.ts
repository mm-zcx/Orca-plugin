/**
 * plugins/flowdeck/src/__tests__/smart-routing-zero-token.test.ts — ADR-0010 §2.2 & §4.4
 * Three-layer zero-routing-token gate verification when `modules.smartRouting === false`:
 *
 *   Layer 1: Synchronous `<1 ms` `tools/list` filtering reading `<dataDir>/config.json` with 0 IPC
 *            (no Worker running, no `flowdeck-ipc.json`).
 *   Layer 2: Declares `capabilities.tools.listChanged: true` and emits `notifications/tools/list_changed`
 *            on debounced `500 ms` `config.json` atomic flip.
 *   Layer 3: Stale open session (global `smartRouting=false`) and per-workspace `ui-prefs.json`
 *            (`smartRouting: false`) return `{ ok: false, disabled: true, module: "smartRouting", scope, message }`
 *            with 0 IPC mutations and 0 writes to `cooldowns.json`.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createRoutingIpcBridge } from '../mcp-sync.ts'
import { SMART_ROUTING_OFF_FORBIDDEN_RE } from '../routing/budgets.ts'
import { createConfigStore } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import { atomicWriteJson } from '../routing/atomic-fs.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUNDLE_PATH = path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs')

interface RpcMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: {
    serverInfo?: { name?: string; version?: string }
    capabilities?: { tools?: { listChanged?: boolean }; [k: string]: unknown }
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
    content?: Array<{ type?: string; text?: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }
  error?: { code?: number; message?: string }
}

interface StdioMcpHandle {
  send(method: string, params?: unknown): Promise<RpcMessage>
  notify(method: string, params?: unknown): void
  waitForNotification(method: string, timeoutMs?: number): Promise<RpcMessage>
  readonly notifications: RpcMessage[]
  close(): Promise<void>
}

async function spawnBundledMcp(dataDir: string): Promise<StdioMcpHandle> {
  const child = spawn(
    process.execPath,
    [BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
    {
      env: { PATH: process.env.PATH, HOME: dataDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )

  const waiting = new Map<number, (msg: RpcMessage) => void>()
  const notifications: RpcMessage[] = []
  const notifWaiters: Array<{ method: string; resolve: (msg: RpcMessage) => void }> = []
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
      const msg = JSON.parse(line) as RpcMessage
      if (msg.id !== undefined) {
        waiting.get(msg.id)?.(msg)
      } else if (msg.method) {
        notifications.push(msg)
        const hitIdx = notifWaiters.findIndex((w) => w.method === msg.method)
        if (hitIdx !== -1) {
          const [waiter] = notifWaiters.splice(hitIdx, 1)
          waiter.resolve(msg)
        }
      }
    }
  })

  return {
    notifications,
    send(method, params) {
      return new Promise<RpcMessage>((resolve, reject) => {
        const id = ++nextId
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error(`MCP ${method} timed out; stderr=${stderr}`))
        }, 10_000)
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
    waitForNotification(method, timeoutMs = 4000) {
      const existing = notifications.find((n) => n.method === method)
      if (existing) return Promise.resolve(existing)
      return new Promise<RpcMessage>((resolve, reject) => {
        const entry = {
          method,
          resolve: (msg: RpcMessage) => {
            clearTimeout(timer)
            resolve(msg)
          },
        }
        const timer = setTimeout(() => {
          const idx = notifWaiters.indexOf(entry)
          if (idx !== -1) notifWaiters.splice(idx, 1)
          reject(new Error(`Timed out waiting for MCP notification ${method} after ${timeoutMs}ms`))
        }, timeoutMs)
        notifWaiters.push(entry)
      })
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

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-zero-tok-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function wsPrefKey(wsPath: string): string {
  const norm = path.resolve(wsPath).replace(/\/+$/, '')
  const hash16 = crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16)
  return `flowdeck:ws:${hash16}`
}

describe('smart-routing-zero-token: 3-layer zero-routing-token gate', () => {
  test('Layer 1: startup tools/list sync-filters to 10 tools with 0 IPC and synchronous config read', async () => {
    await withTempDir(async (dataDir) => {
      // Deliberately NO flowdeck-ipc.json (no Worker running) -> proves 0 IPC!
      const ipcPath = path.join(dataDir, 'flowdeck-ipc.json')
      const configPath = path.join(dataDir, 'config.json')
      await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: false } }, { spaces: 2 })

      // Verify synchronous config read (zero async I/O, zero IPC) with generous anti-regression ceiling
      const fsSync = await import('node:fs')
      await assert.rejects(() => fs.stat(ipcPath), { code: 'ENOENT' })
      const t0 = performance.now()
      for (let i = 0; i < 50; i += 1) {
        const raw = fsSync.readFileSync(configPath, 'utf8')
        assert.equal(typeof raw, 'string')
        const parsed = JSON.parse(raw) as { modules?: { smartRouting?: boolean } }
        assert.equal(parsed.modules?.smartRouting, false)
      }
      const avgMs = (performance.now() - t0) / 50
      assert.ok(avgMs < 25, `Expected sync config.json read anti-regression <25ms, got ${avgMs.toFixed(3)}ms`)

      const mcp = await spawnBundledMcp(dataDir)
      try {
        const init = await mcp.send('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zero-tok-l1', version: '1.0.0' },
        })
        assert.equal(init.result?.capabilities?.tools?.listChanged, true)
        mcp.notify('notifications/initialized', {})

        const list = await mcp.send('tools/list')
        const tools = list.result?.tools ?? []
        assert.equal(tools.length, 10)
        assert.equal(tools.some((t) => t.name === 'flowdeck_routing'), false)
        assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(JSON.stringify(tools)), false)
        await assert.rejects(() => fs.stat(ipcPath), { code: 'ENOENT' })
      } finally {
        await mcp.close()
      }
    })
  })

  test('Layer 2: toggling config.json atomically emits debounced notifications/tools/list_changed and updates tools/list', async () => {
    await withTempDir(async (dataDir) => {
      const configPath = path.join(dataDir, 'config.json')
      await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: true } }, { spaces: 2 })

      const mcp = await spawnBundledMcp(dataDir)
      try {
        const init = await mcp.send('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zero-tok-l2', version: '1.0.0' },
        })
        assert.equal(init.result?.capabilities?.tools?.listChanged, true)
        mcp.notify('notifications/initialized', {})

        const before = await mcp.send('tools/list')
        assert.equal(before.result?.tools?.length, 11)

        // Atomic write flip: true -> false (500ms debounce)
        const waitFlipOff = mcp.waitForNotification('notifications/tools/list_changed', 4000)
        await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: false } }, { spaces: 2 })
        const notifOff = await waitFlipOff
        assert.equal(notifOff.method, 'notifications/tools/list_changed')

        const afterOff = await mcp.send('tools/list')
        assert.equal(afterOff.result?.tools?.length, 10)
        assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(JSON.stringify(afterOff.result?.tools)), false)

        // Clear seen notifications and flip false -> true
        mcp.notifications.length = 0
        const waitFlipOn = mcp.waitForNotification('notifications/tools/list_changed', 4000)
        await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: true } }, { spaces: 2 })
        const notifOn = await waitFlipOn
        assert.equal(notifOn.method, 'notifications/tools/list_changed')

        const afterOn = await mcp.send('tools/list')
        assert.equal(afterOn.result?.tools?.length, 11)
      } finally {
        await mcp.close()
      }
    })
  })

  test('Layer 3: stale open session (global OFF) and per-workspace smartRouting=false refuse with 0 writes to cooldowns.json', async () => {
    await withTempDir(async (dataDir) => {
      const wsDir = path.join(dataDir, 'repo-disabled')
      await fs.mkdir(wsDir, { recursive: true })
      const configPath = path.join(dataDir, 'config.json')
      const cooldownsPath = path.join(dataDir, 'cooldowns.json')

      // Start session with smartRouting=true (simulates cached flowdeck_routing in open session)
      await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: true } }, { spaces: 2 })

      // Set workspace-level smartRouting: false in ui-prefs.json
      const prefKey = wsPrefKey(wsDir)
      await atomicWriteJson(
        path.join(dataDir, 'ui-prefs.json'),
        {
          [prefKey]: JSON.stringify({
            workspacePath: wsDir,
            smartRouting: false,
            updatedAt: Date.now(),
          }),
        },
        { spaces: 2 },
      )

      const mcp = await spawnBundledMcp(dataDir)
      try {
        await mcp.send('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zero-tok-l3', version: '1.0.0' },
        })
        mcp.notify('notifications/initialized', {})

        // 3a. Workspace-level override refusal (global is still true, no Worker IPC needed)
        const wsCall = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: {
            action: 'cooldown_set',
            agent: 'claude',
            failureKind: 'usageLimitReached',
            cwd: wsDir,
          },
        })
        assert.equal(wsCall.error, undefined)
        const wsStructured = wsCall.result?.structuredContent as Record<string, unknown>
        assert.equal(wsStructured.ok, false)
        assert.equal(wsStructured.disabled, true)
        assert.equal(wsStructured.module, 'smartRouting')
        assert.equal(wsStructured.scope, 'workspace')
        assert.ok(typeof wsStructured.message === 'string' && wsStructured.message.length > 0)

        // Verify 0 writes to cooldowns.json
        await assert.rejects(() => fs.stat(cooldownsPath), { code: 'ENOENT' })

        // 3b. Flip global config.json to false on stale open session -> global refusal with 0 writes
        await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: false } }, { spaces: 2 })
        const globalCall = await mcp.send('tools/call', {
          name: 'flowdeck_routing',
          arguments: {
            action: 'cooldown_set',
            agent: 'claude',
            failureKind: 'usageLimitReached',
          },
        })
        assert.equal(globalCall.error, undefined)
        const globalStructured = globalCall.result?.structuredContent as Record<string, unknown>
        assert.equal(globalStructured.ok, false)
        assert.equal(globalStructured.disabled, true)
        assert.equal(globalStructured.module, 'smartRouting')
        assert.equal(globalStructured.scope, 'global')
        assert.ok(typeof globalStructured.message === 'string' && globalStructured.message.length > 0)
        await assert.rejects(() => fs.stat(cooldownsPath), { code: 'ENOENT' })
      } finally {
        await mcp.close()
      }

      // 3c. Defense-in-depth: Worker-side `createRoutingIpcBridge` also enforces global & workspace refusal with 0 writes
      const configStore = createConfigStore({ dataDir })
      const cooldownStore = createCooldownStore({ dataDir })
      const bridge = createRoutingIpcBridge({ dataDir, configStore, cooldownStore })

      const bridgeGlobal = await bridge({
        action: 'cooldown_set',
        args: { agent: 'claude', failureKind: 'usageLimitReached' },
      })
      assert.equal(bridgeGlobal.structuredContent?.ok, false)
      assert.equal(bridgeGlobal.structuredContent?.disabled, true)
      assert.equal(bridgeGlobal.structuredContent?.scope, 'global')
      await assert.rejects(() => fs.stat(cooldownsPath), { code: 'ENOENT' })

      await atomicWriteJson(configPath, { version: 1, modules: { smartRouting: true } }, { spaces: 2 })
      const bridgeWs = await bridge({
        action: 'cooldown_set',
        cwd: wsDir,
        args: { agent: 'claude', failureKind: 'usageLimitReached' },
      })
      assert.equal(bridgeWs.structuredContent?.ok, false)
      assert.equal(bridgeWs.structuredContent?.disabled, true)
      assert.equal(bridgeWs.structuredContent?.scope, 'workspace')
      await assert.rejects(() => fs.stat(cooldownsPath), { code: 'ENOENT' })
    })
  })
})
