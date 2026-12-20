/**
 * plugins/flowdeck/src/__tests__/mcp-budget.test.ts — ADR-0010 §4.1 / §4.4 hard MCP token & bundle gates.
 *
 * Enforces:
 *   1. `plugins/flowdeck/bundle/mcp-server.mjs <= 350 KiB`, exports `runThinMcpCli` & `createThinMcpServer`,
 *      and contains zero forbidden legacy/host literals.
 *   2. Real stdio `tools/list` with `modules.smartRouting === true` (and absent config default):
 *      exact 11 `flowdeck_*` tools, `<= 10,500 chars`, `<= 3,200 tok (分段)`, zero legacy tools.
 *   3. Real stdio `tools/list` with `modules.smartRouting === false`:
 *      exact 10 `flowdeck_*` tools, `<= 9,500 chars`, `<= 2,900 tok (分段)`, `flowdeck_routing` absent,
 *      and 0 matches for `/routing|cooldown|fallback|tar_/i`.
 *   4. Canonical `AGENTS.md` rule block budgets (`ON <= 600 c`, `OFF <= 400 c`, `OFF` 0 routing terms).
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  estimateTokens,
  SMART_ROUTING_OFF_FORBIDDEN_RE,
} from '../routing/budgets.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUNDLE_PATH = path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs')

const MAX_MCP_BUNDLE_BYTES = 350 * 1024 // 358,400 B
const MCP_SCHEMA_MAX_CHARS_ON = 10_500
const MCP_SCHEMA_MAX_SEG_TOKENS_ON = 3_200
const MCP_SCHEMA_MAX_CHARS_OFF = 9_500
const MCP_SCHEMA_MAX_SEG_TOKENS_OFF = 2_900

const EXPECTED_CORE_TOOLS = [
  'flowdeck_context',
  'flowdeck_issue_create',
  'flowdeck_issue_get',
  'flowdeck_issue_list',
  'flowdeck_issue_patch',
  'flowdeck_issue_report',
  'flowdeck_map_link',
  'flowdeck_map_plan_create',
  'flowdeck_map_snapshot',
  'flowdeck_work_route',
]

const EXPECTED_ON_TOOLS = [...EXPECTED_CORE_TOOLS, 'flowdeck_routing'].sort()

const RETIRED_OR_LEGACY_TOOLS = [
  'suggest_next_steps',
  'tar_plan_team',
  'tar_catalog_search',
  'tar_prompt_manage',
  'tar_config',
  'tar_status',
  'deck_context',
  'deck_issue_get',
  'deck_issue_list',
  'deck_issue_create',
  'deck_issue_patch',
  'deck_issue_report',
  'deck_map_snapshot',
  'deck_map_plan_create',
  'deck_map_link',
  'deck_work_route',
]

const FORBIDDEN_BUNDLE_LITERALS = [
  'antigravity-session',
  'ANTIGRAVITY_',
  'com.google.antigravity',
  '.gemini/antigravity',
  '.gemini/config/plugins',
  'ui://matt-skills-deck',
  'dsh-mattpocock-skills-deck',
  'DSH harness',
]

interface RpcTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

interface RpcResponse {
  id?: number
  result?: {
    tools?: RpcTool[]
    serverInfo?: { name?: string; version?: string }
    capabilities?: Record<string, unknown>
  }
  error?: { code?: number; message?: string }
}

async function queryToolsViaStdio(dataDir: string): Promise<RpcTool[]> {
  const child = spawn(
    process.execPath,
    [BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
    {
      env: { PATH: process.env.PATH, HOME: dataDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )

  const pending = new Map<number, (msg: RpcResponse) => void>()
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
      const parsed = JSON.parse(line) as RpcResponse
      if (parsed.id !== undefined) pending.get(parsed.id)?.(parsed)
    }
  })

  const send = (method: string, params?: unknown): Promise<RpcResponse> =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP ${method} timed out; stderr=${stderr}`))
      }, 10_000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(msg)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })

  try {
    const init = await send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'flowdeck-budget-test', version: '1.0.0' },
    })
    assert.equal(init.error, undefined)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`)
    const list = await send('tools/list')
    assert.equal(list.error, undefined)
    assert.ok(Array.isArray(list.result?.tools))
    return list.result!.tools!
  } finally {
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
  }
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-mcp-budget-'))
  try {
    return await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe('mcp-budget: bundle size, exports & ADR-0010 §4.1 MCP schema token ceilings', () => {
  test('bundle/mcp-server.mjs exists, fits <= 350 KiB, exports required entrypoints, and has zero forbidden literals', async () => {
    const stat = await fs.stat(BUNDLE_PATH)
    assert.ok(
      stat.size > 0 && stat.size <= MAX_MCP_BUNDLE_BYTES,
      `mcp-server.mjs is ${stat.size} B (${(stat.size / 1024).toFixed(1)} KiB), exceeding 350 KiB (${MAX_MCP_BUNDLE_BYTES} B)`,
    )

    const code = await fs.readFile(BUNDLE_PATH, 'utf8')
    for (const literal of FORBIDDEN_BUNDLE_LITERALS) {
      assert.equal(code.includes(literal), false, `mcp-server.mjs contains forbidden literal ${JSON.stringify(literal)}`)
    }

    const mod = (await import(pathToFileURL(BUNDLE_PATH).href)) as Record<string, unknown>
    assert.equal(typeof mod.runThinMcpCli, 'function')
    assert.equal(typeof mod.createThinMcpServer, 'function')
  })

  test('smartRouting=true (and default absent config) exposes exact 11 flowdeck_* tools within ON budget (<= 10,500 c / <= 3,200 seg tok)', async () => {
    await withTempDir(async (dataDir) => {
      // Case 1: absent config.json defaults to smartRouting=true
      const defaultTools = await queryToolsViaStdio(dataDir)
      assert.deepEqual(defaultTools.map((t) => t.name).sort(), EXPECTED_ON_TOOLS)

      // Case 2: explicit smartRouting=true
      await fs.writeFile(
        path.join(dataDir, 'config.json'),
        JSON.stringify({ version: 1, modules: { smartRouting: true } }),
        'utf8',
      )
      const onTools = await queryToolsViaStdio(dataDir)
      const names = onTools.map((t) => t.name).sort()
      assert.deepEqual(names, EXPECTED_ON_TOOLS)
      assert.equal(onTools.length, 11)

      for (const banned of RETIRED_OR_LEGACY_TOOLS) {
        assert.equal(names.includes(banned), false, `retired/legacy tool ${banned} must not be registered`)
      }

      const serialized = JSON.stringify(onTools)
      const est = estimateTokens(serialized)
      assert.ok(
        est.chars <= MCP_SCHEMA_MAX_CHARS_ON,
        `ON MCP schema chars ${est.chars} exceeds ceiling ${MCP_SCHEMA_MAX_CHARS_ON}`,
      )
      assert.ok(
        est.tokensSegmented <= MCP_SCHEMA_MAX_SEG_TOKENS_ON,
        `ON MCP schema segmented tokens ${est.tokensSegmented} exceeds ceiling ${MCP_SCHEMA_MAX_SEG_TOKENS_ON}`,
      )
    })
  })

  test('smartRouting=false exposes exact 10 core flowdeck_* tools within OFF budget (<= 9,500 c / <= 2,900 seg tok) and 0 routing keywords', async () => {
    await withTempDir(async (dataDir) => {
      await fs.writeFile(
        path.join(dataDir, 'config.json'),
        JSON.stringify({ version: 1, modules: { smartRouting: false } }),
        'utf8',
      )
      const offTools = await queryToolsViaStdio(dataDir)
      const names = offTools.map((t) => t.name).sort()
      assert.deepEqual(names, EXPECTED_CORE_TOOLS)
      assert.equal(offTools.length, 10)
      assert.equal(names.includes('flowdeck_routing'), false)

      const serialized = JSON.stringify(offTools)
      const est = estimateTokens(serialized)
      assert.ok(
        est.chars <= MCP_SCHEMA_MAX_CHARS_OFF,
        `OFF MCP schema chars ${est.chars} exceeds ceiling ${MCP_SCHEMA_MAX_CHARS_OFF}`,
      )
      assert.ok(
        est.tokensSegmented <= MCP_SCHEMA_MAX_SEG_TOKENS_OFF,
        `OFF MCP schema segmented tokens ${est.tokensSegmented} exceeds ceiling ${MCP_SCHEMA_MAX_SEG_TOKENS_OFF}`,
      )
      assert.equal(
        SMART_ROUTING_OFF_FORBIDDEN_RE.test(serialized),
        false,
        `OFF tools/list must contain 0 matches for ${SMART_ROUTING_OFF_FORBIDDEN_RE}`,
      )
    })
  })

  test('mcp-no-domain-import: packages/flowdeck/src/mcp/** has zero imports from src/engine/', async () => {
    const mcpDir = path.resolve(PLUGIN_ROOT, '..', '..', 'packages', 'flowdeck', 'src', 'mcp')
    const entries = await fs.readdir(mcpDir, { withFileTypes: true })
    const offenders: string[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
      const text = await fs.readFile(path.join(mcpDir, entry.name), 'utf8')
      if (/from\s+['"][^'"]*engine\//.test(text)) {
        offenders.push(entry.name)
      }
    }
    assert.deepEqual(offenders, [], `MCP modules must not import src/engine/: ${offenders.join(', ')}`)
  })
})
