/**
 * plugins/flowdeck/src/__tests__/acceptance-v10.test.ts —
 * End-to-end acceptance matrix covering ALL 10 criteria A1–A10 from
 * `docs/specs/flowdeck-v1.0.md` §10.2.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { HookContinue, OrcaWorkerApi } from 'orca/worker'

import { createChatRegistry } from '../chat-registry.ts'
import type { DeckWorkRouteEngine } from '../core-facade.ts'
import { executeDelivery, type DeliveryHost } from '../delivery.ts'
import {
  AGENTS_RULES_MAX_CHARS_OFF,
  AGENTS_RULES_MAX_CHARS_ON,
  buildCoexistenceBannerData,
  detectLegacyCoexistence,
  getRulesSnippet,
  runLegacyMigration,
} from '../migration/index.ts'
import {
  createNotificationController,
  isTicketCoveredByOrchestration,
} from '../notifications.ts'
import {
  buildRetryCommand,
  buildRunCreateCommand,
  buildTaskCreateCommand,
  buildWorkerStartCommand,
  classifyEnvironmentCapability,
  classifyHostKind,
  evaluateRouteFidelity,
  getAgentCatalog,
  invalidateAgentCatalog,
  invalidateRuntimeCapabilitiesCache,
  isOrcaVersionSupported,
  probeRuntimeCapabilities,
  runOrcaCliJson,
  sanitizeChildEnv,
  STRIPPED_ORCA_ENV_VARS,
} from '../orca-compat/index.ts'
import type {
  FlowDeckConfigV1,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  OrchestrationSnapshotData,
  WorkRouteSnapshotData,
} from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import { runPassiveStructuredChatProbe } from '../passive-cooldown-probe.ts'
import { maxCoordinatorPackChars } from '../routing/budgets.ts'
import {
  classifyDemandTrack,
  classifyFailureForCooldown,
  createConfigStore,
  createCooldownStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  estimateTokens,
  matchDemandRole,
  parseSpecMeta,
  planDemandExecution,
  resolveDispatchConfig,
  SMART_ROUTING_OFF_FORBIDDEN_RE,
  TRACK_DEFAULT_BUILTIN_ROLES,
} from '../routing/index.ts'
import { computeStatusBarTarget, formatStatusBarItems } from '../status-bar.ts'
import { createWorkRouteRuntime } from '../work-route-runtime.ts'
import type { WorkspaceSyncController } from '../workspace-sync.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..')
const MCP_BUNDLE_PATH = path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs')

function makeSampleCatalog(): OrcaAgentCatalog {
  return {
    probedAt: Date.now(),
    source: 'test',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'claude-opus-4-7',
            resolvedModel: 'claude-opus-4-7',
            label: 'Opus 4.7',
            description: 'Deep reasoning',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            chatEfforts: [{ value: 'max', label: 'Max' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gpt-5',
            resolvedModel: 'gpt-5',
            label: 'GPT-5',
            description: 'Balanced/Execution',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'dsh',
        name: 'DSH',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'deepseek-chat',
            resolvedModel: 'deepseek-chat',
            label: 'DeepSeek',
            description: 'Fast',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'opencode',
        name: 'OpenCode',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'anthropic/claude-sonnet-4-5',
            resolvedModel: 'anthropic/claude-sonnet-4-5',
            label: 'Sonnet',
            description: '',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gemini-4-neon',
            resolvedModel: 'gemini-4-neon',
            label: 'Gemini Neon',
            description: '',
            isDefault: true,
            defaultEffort: '',
            efforts: [],
            effortsKnown: false,
          },
        ],
      },
    ],
  }
}

function makeRichRoutingConfig(): FlowDeckConfigV1 {
  const cfg = createDefaultFlowDeckConfigV1()
  cfg.modules.smartRouting = true
  cfg.dispatch.agent = 'claude'
  cfg.routing.tracks.deep = {
    agent: 'claude',
    model: 'claude-opus-4-7',
    effort: 'high',
    workspaceIsolation: 'new-child',
    fallbacks: [{ agent: 'codex', model: 'gpt-5', effort: 'high' }],
  }
  cfg.routing.tracks.balanced = {
    agent: 'claude',
    model: 'claude-opus-4-7',
    effort: 'high',
    workspaceIsolation: 'current',
    fallbacks: [
      { agent: 'codex', model: 'gpt-5', effort: 'high' },
      { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
    ],
  }
  cfg.routing.tracks.execution = {
    agent: 'codex',
    model: 'gpt-5',
    effort: 'high',
    workspaceIsolation: 'current',
    fallbacks: [{ agent: 'dsh', model: 'deepseek-chat', effort: 'medium' }],
  }
  cfg.routing.agentPolicies.claude = { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [] }
  cfg.routing.agentPolicies.codex = { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [] }
  return cfg
}

function makeMockDeliveryHost(notificationsOut: Array<Record<string, unknown>> = []): DeliveryHost {
  return {
    grantedCapabilities: [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'notifications:show',
    ],
    host: {
      has: () => true,
      call: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'notifications.show') {
          notificationsOut.push(params ?? {})
          return { delivered: true }
        }
        if (method === 'terminal.focus') return { focused: true }
        if (method === 'agent.launch') return { terminalId: 'term-a-1' }
        if (method === 'workspace.create') return { workspaceId: 'ws-a-wt', terminalId: 'term-a-wt' }
        return { ok: true }
      },
    } as unknown as DeliveryHost['host'],
  }
}

interface StdioRpcMessage {
  id?: number
  result?: {
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
    structuredContent?: Record<string, unknown>
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
  }
  error?: { code?: number; message?: string }
}

async function queryMcpStdio(
  dataDir: string,
  calls: Array<{ method: string; params?: unknown }>,
): Promise<StdioRpcMessage[]> {
  const child = spawn(
    process.execPath,
    [MCP_BUNDLE_PATH, '--plugin-root', dataDir, '--data-dir', dataDir],
    { env: { PATH: process.env.PATH, HOME: dataDir }, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  const pending = new Map<number, (msg: StdioRpcMessage) => void>()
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
      const parsed = JSON.parse(line) as StdioRpcMessage
      if (parsed.id !== undefined) pending.get(parsed.id)?.(parsed)
    }
  })

  const send = (method: string, params?: unknown): Promise<StdioRpcMessage> =>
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
      clientInfo: { name: 'flowdeck-a7-acceptance', version: '1.0.0' },
    })
    assert.equal(init.error, undefined)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`)
    const results: StdioRpcMessage[] = []
    for (const c of calls) {
      results.push(await send(c.method, c.params))
    }
    return results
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

describe('Acceptance v1.0 Matrix (A1–A10)', () => {
  test('A1: Orca >=1.4.314/1.4.315 compat, 6 ORCA_* env strip, --environment local, fail-open probe, cross-hop fidelity & zero --from spoofing', async () => {
    // 1. Strip exact 6 ORCA_* env vars
    assert.equal(STRIPPED_ORCA_ENV_VARS.length, 6)
    const dirtyEnv: Record<string, string | undefined> = { PATH: '/usr/bin' }
    for (const key of STRIPPED_ORCA_ENV_VARS) dirtyEnv[key] = 'poison'
    const cleanEnv = sanitizeChildEnv(dirtyEnv)
    for (const key of STRIPPED_ORCA_ENV_VARS) {
      assert.equal(cleanEnv[key], undefined, `${key} must be stripped`)
    }

    // 2. runOrcaCliJson forces --environment local & shell: false
    const seenArgs: string[][] = []
    let seenShell: boolean | undefined
    const jsonRes = await runOrcaCliJson(
      { args: ['status'] },
      {
        resolveCli: async () => '/usr/local/bin/orca',
        execFile: async (_cmd, args, opts) => {
          seenArgs.push([...args])
          seenShell = opts.shell
          return { stdout: JSON.stringify({ ok: true, version: '1.4.315' }), stderr: '' }
        },
      },
    )
    assert.equal(jsonRes.ok, true)
    assert.equal(seenShell, false)
    assert.ok(seenArgs[0]!.includes('--environment') && seenArgs[0]!.includes('local'))

    // 3. probeRuntimeCapabilities recognizes 1.4.315 and fails open on transient error
    invalidateRuntimeCapabilitiesCache()
    const okCaps = await probeRuntimeCapabilities({
      resolveCli: async () => '/usr/local/bin/orca',
      execFile: async () => ({
        stdout: JSON.stringify({
          ok: true,
          result: {
            version: '1.4.315',
            capabilities: ['orchestration.v1', 'orchestration.chat-lineage.v1', 'agent.launch.surface.v1'],
          },
        }),
        stderr: '',
      }),
    })
    assert.equal(okCaps.probeSucceeded, true)
    assert.equal(okCaps.orcaVersion, '1.4.315')
    assert.equal(isOrcaVersionSupported(okCaps.orcaVersion), true)

    invalidateRuntimeCapabilitiesCache()
    const failOpenCaps = await probeRuntimeCapabilities({
      resolveCli: async () => '/usr/local/bin/orca',
      execFile: async () => {
        throw new Error('ETIMEDOUT transient')
      },
    })
    assert.equal(failOpenCaps.probeSucceeded, false)
    assert.ok(failOpenCaps.capabilities.size >= 1, 'transient probe failure must fail-open to >=1.4.314 baseline capabilities')

    // 4. Cross-hop route fidelity across dsh / opencode / claude / antigravity
    const catalog = makeSampleCatalog()
    const dshPathA = evaluateRouteFidelity({
      agent: 'dsh',
      model: 'deepseek-chat',
      effort: 'medium',
      executionPath: 'worker-start',
      createsWorktree: false,
      agentCatalog: catalog,
    })
    assert.equal(dshPathA.effectiveCliModel, null, 'dsh Path A strips --model')
    assert.equal(dshPathA.effectiveCliEffort, null, 'dsh Path A strips --effort')

    const opencodeNewWt = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: true,
      agentCatalog: catalog,
    })
    assert.equal(opencodeNewWt.effectiveCliModel, null, 'opencode createsWorktree=true strips --model')

    const opencodeRetryReuse = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: false,
      agentCatalog: catalog,
    })
    assert.equal(opencodeRetryReuse.effectiveCliModel, 'anthropic/claude-sonnet-4-5', 'opencode retry reuse preserves --model')

    const claudeChatEffortPathA = evaluateRouteFidelity({
      agent: 'claude',
      model: 'claude-opus-4-7',
      effort: 'max',
      executionPath: 'worker-start',
      createsWorktree: false,
      agentCatalog: catalog,
    })
    assert.equal(claudeChatEffortPathA.effectiveCliEffort, 'high', 'claude chatEffort downgrades to terminal-safe effort in Path A')

    const agyUnknownEffort = evaluateRouteFidelity({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: false,
      agentCatalog: catalog,
    })
    assert.equal(agyUnknownEffort.effectiveCliEffort, null, 'antigravity effortsKnown=false strips --effort')

    // 5. Orchestration command templates NEVER forge --from with a hardcoded session ID
    const cmds = [
      buildRunCreateCommand({ objective: 'Test' }).commandLine,
      buildTaskCreateCommand({ runId: '<runId>', taskTitle: 'T1', specFile: '/tmp/spec.md' }).commandLine,
      buildWorkerStartCommand({ taskId: '<taskId>', agent: 'claude', workspaceIsolation: 'new-child' }).commandLine,
      buildRetryCommand({ retryOf: '<taskId>', agent: 'codex' }).commandLine,
    ]
    for (const cmd of cmds) {
      assert.equal(/--from\s+orca_session_id:/.test(cmd), false, `template must never spoof --from: ${cmd}`)
    }
  })

  test('A2: 5-level host classification (relayed-wsl fail-closed) & zero WSL wakeup / zero history:read', async () => {
    assert.equal(classifyHostKind(''), 'local')
    assert.equal(classifyHostKind('local'), 'local')
    assert.equal(classifyHostKind('relayed-wsl:Ubuntu'), 'relayed-wsl')
    assert.equal(classifyHostKind('wsl:Debian'), 'wsl')
    assert.equal(classifyHostKind('paired:mac-studio'), 'paired-server')
    assert.equal(classifyHostKind('ssh:prod-box'), 'ssh')

    const relayed = await classifyEnvironmentCapability({ hostId: 'relayed-wsl:Ubuntu' })
    assert.equal(relayed.hostKind, 'relayed-wsl')
    assert.equal(relayed.quickDispatchAllowed, false)
    assert.equal(relayed.canScanLocalManifest, false)
    assert.equal(relayed.canScanLocalL3Prompts, false)
    assert.ok(relayed.prohibitedClaims.includes('wsl_wakeup_allowed'))

    for (const forbiddenHost of ['wsl:Ubuntu', 'ssh:dev']) {
      const cap = await classifyEnvironmentCapability({ hostId: forbiddenHost })
      assert.equal(cap.quickDispatchAllowed, false)
      assert.equal(cap.canScanLocalManifest, false)
      assert.equal(cap.canScanLocalL3Prompts, false)
    }

    const paired = await classifyEnvironmentCapability({ hostId: 'paired:mac-studio' })
    assert.equal(paired.hostKind, 'paired-server')
    assert.equal(paired.quickDispatchAllowed, false)
    assert.ok(paired.degradedCapabilities.includes('worktree_current_forbidden_with_on'))

    // Non-local host triggers 0 CLI calls in getAgentCatalog (zero WSL wakeup)
    invalidateAgentCatalog()
    let cliExecs = 0
    const wslCatalog = await getAgentCatalog(
      { hostId: 'relayed-wsl:Ubuntu' },
      {
        resolveCli: async () => '/usr/local/bin/orca',
        execFile: async () => {
          cliExecs += 1
          return { stdout: '{}', stderr: '' }
        },
      },
    )
    assert.equal(cliExecs, 0, 'relayed-wsl must never invoke local CLI probe')
    assert.equal(wslCatalog.agents.length, 0)
  })

  test('A3: modules.smartRouting lossless ON->OFF->ON toggle & strict 5-level dispatch resolution', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a3-'))
    try {
      const store = createConfigStore({ dataDir: tmp })
      const cooldowns = createCooldownStore({ dataDir: tmp })
      const initial = makeRichRoutingConfig()
      initial.prompts.sources = [{ id: 'pack1', mode: 'link', enabled: true, path: '/tmp/pack1', namespace: 'pack1' }]
      const saved = await store.save(initial)
      assert.equal(saved.ok, true)

      await cooldowns.setCooldown({
        agent: 'codex',
        reasonKind: 'manual',
        source: 'manual',
        preset: '30m',
      })

      // Flip OFF -> verify routing config & cooldowns stay intact on disk, probe makes 0 calls, status bar ignores cooldown
      const offRes = await store.patch({ modules: { smartRouting: false } })
      assert.equal(offRes.ok, true)
      const offCfg = await store.load()
      assert.equal(offCfg.modules.smartRouting, false)
      assert.equal(offCfg.routing.tracks.deep.fallbacks.length, 1)
      assert.equal(offCfg.routing.agentPolicies.claude?.maxConcurrent, 2)
      assert.equal(offCfg.prompts.sources.length, 1)
      assert.equal((await cooldowns.getSnapshot()).entries.length, 1)

      let probeCliCalls = 0
      const probeRes = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'p-off', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => false,
        listLocalAgents: async () => {
          probeCliCalls += 1
          return { ok: true, agents: [] }
        },
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => ({ ok: true, messages: [] }),
        recordCooldown: (a) => cooldowns.setCooldown(a),
      })
      assert.equal(probeRes.probed, false)
      assert.equal(probeCliCalls, 0)

      const sbOff = computeStatusBarTarget({
        hasWorkspace: true,
        smartRoutingEffective: false,
        activeCooldownCount: 2,
      })
      assert.equal(sbOff.priority, 'P3', 'smartRouting=false ignores active cooldowns on flowdeck-work')

      // Flip back ON -> all routing config & cooldowns restored losslessly
      await store.patch({ modules: { smartRouting: true } })
      const restored = await store.load()
      assert.equal(restored.modules.smartRouting, true)
      assert.equal(restored.routing.tracks.deep.fallbacks.length, 1)
      assert.equal(restored.prompts.sources.length, 1)
      assert.equal((await cooldowns.getSnapshot()).entries.length, 1)

      // Strict 5-level dispatch precedence: One-off > Workspace Preset > Smart Routing > Global > Machine Fallback
      const catalog = makeSampleCatalog()
      const baseCfg = createDefaultFlowDeckConfigV1()
      baseCfg.dispatch.agent = ''
      const l5 = resolveDispatchConfig({ config: baseCfg, agentCatalog: catalog })
      assert.equal(l5.agent, 'claude') // Level 5 Machine Fallback

      baseCfg.dispatch.agent = 'dsh'
      const l4 = resolveDispatchConfig({ config: baseCfg, agentCatalog: catalog })
      assert.equal(l4.agent, 'dsh') // Level 4 Global Dispatch

      const l3 = resolveDispatchConfig({
        config: baseCfg,
        smartRoutingSelection: { agent: 'codex', model: 'gpt-5', effort: 'high' },
        agentCatalog: catalog,
      })
      assert.equal(l3.agent, 'codex') // Level 3 Smart Routing

      const l2 = resolveDispatchConfig({
        config: baseCfg,
        workspacePreset: { workspacePath: '/tmp/ws', agent: 'antigravity', updatedAt: Date.now() },
        smartRoutingSelection: { agent: 'codex', model: 'gpt-5', effort: 'high' },
        agentCatalog: catalog,
      })
      assert.equal(l2.agent, 'antigravity') // Level 2 Workspace Preset

      const l1 = resolveDispatchConfig({
        config: baseCfg,
        workspacePreset: { workspacePath: '/tmp/ws', agent: 'antigravity', updatedAt: Date.now() },
        smartRoutingSelection: { agent: 'codex', model: 'gpt-5', effort: 'high' },
        oneOff: { agent: 'opencode' },
        agentCatalog: catalog,
      })
      assert.equal(l1.agent, 'opencode') // Level 1 One-off
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A4: 0-Token 3-tier track, Q1=B thresholdless role match, Q2=A collision WT escalation & Q4=A Coordinator failover', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a4-'))
    const wsDir = path.join(tmp, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      // 1. 3-tier track classification & Q1=B thresholdless BM25F Top-1 + 0-score track default fallback
      assert.equal(classifyDemandTrack({ title: 'ADR design', labels: ['adr'] }).track, 'deep')
      assert.equal(classifyDemandTrack({ title: 'Fix typo', parentKey: '112' }).track, 'execution')
      assert.equal(classifyDemandTrack({ title: 'Standalone evaluation' }).track, 'balanced')

      const registry = createPromptRegistry({
        dataDir: tmp,
        builtinDir: path.join(PLUGIN_ROOT, 'prompts', 'default'),
      })
      const roster = await registry.loadRoster()
      assert.equal(roster.members.length, 3)

      const zeroScoreRole = matchDemandRole({
        ticket: { title: 'zzzzz qqqqq xxxxx' },
        track: 'deep',
        members: roster.members,
      })
      assert.equal(zeroScoreRole.roleKey, TRACK_DEFAULT_BUILTIN_ROLES.deep)
      assert.equal(zeroScoreRole.matchSource, 'default')

      // 2. Q2=A Path B local Git collision auto-escalates to new-child Ticket Worktree with --reference
      const cliArgs: string[][] = []
      const ws: LocalOrcaWorkspace = {
        id: 'ws-a4',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-a4',
        hostId: 'local',
      }
      const delivRes = await executeDelivery(
        makeMockDeliveryHost(),
        {
          cwd: wsDir,
          ticketKey: '120',
          title: 'Acceptance release',
          text: 'Execute A1-A10 acceptance',
          issueUrl: 'https://github.com/mm-zcx/Orca-plugin/issues/120',
        },
        {
          workspaces: [ws],
          config: makeRichRoutingConfig(),
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmp,
          agentCatalog: makeSampleCatalog(),
          chatRegistry: createChatRegistry({ dataDir: tmp }),
          getActiveWorkingTicketsInWorkspace: () => ['119'],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              cliArgs.push([...args])
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    worktreeId: 'ws-wt-120',
                    worktreePath: path.join(tmp, 'ticket-120-acceptance'),
                    branch: 'ticket-120-acceptance',
                    referencesAttached: true,
                    launch: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-wt-120' } },
                  },
                }),
                stderr: '',
              }
            },
          },
        },
      )
      assert.equal(delivRes.ok, true)
      assert.ok(cliArgs.some((a) => a[0] === 'worktree' && a[1] === 'create' && a.includes('--reference')))
      assert.ok(delivRes.escalatedWorktreeNotice, 'Q2=A escalation must disclose worktree escalation')

      // 3. Q4=A Coordinator failover on balanced track when primary is cooled
      const cooldowns = createCooldownStore({ dataDir: tmp })
      await cooldowns.setCooldown({
        agent: 'claude',
        reasonKind: 'manual',
        preset: '30m',
        source: 'manual',
      })
      const notifications: Array<Record<string, unknown>> = []
      const orch = createOrchestrationService({
        dataDir: tmp,
        getWorkspaces: () => [ws],
        getFocusedCwd: () => wsDir,
        chatRegistry: createChatRegistry({ dataDir: tmp }),
        notifications: createNotificationController({
          orca: makeMockDeliveryHost(notifications) as unknown as OrcaWorkerApi,
          isEnabled: () => true,
        }),
        getConfig: () => makeRichRoutingConfig(),
        getAgentCatalog: async () => makeSampleCatalog(),
        cooldownStore: cooldowns,
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            if (args[0] === 'agent' && args[1] === 'launch') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { outcome: { kind: 'chat', handle: 'orca_session_id:coord-hop1' } },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true }), stderr: '' }
          },
        },
      })
      const launchRes = await orch.launch({
        cwd: wsDir,
        objective: 'Run 2-ticket wave',
        baseCommit: '1234567890abcdef1234567890abcdef12345678',
        tickets: [
          {
            ticketKey: '121',
            title: 'Task A',
            body: 'Implement A\n\n## 声明的检查\n运行 `npm test`，全部通过。',
          },
          {
            ticketKey: '122',
            title: 'Task B',
            body: 'Implement B\n\n## 声明的检查\n运行 `npm test`，全部通过。',
          },
        ],
      })
      assert.equal(launchRes.ok, true)
      assert.equal(launchRes.failoverDisclosure?.switched, true)
      assert.equal(launchRes.failoverDisclosure?.to.agent, 'codex', 'Q4=A must fail over Coordinator to hop 1 (codex)')
      assert.equal(launchRes.failoverDisclosure?.to.hopIndex, 1)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A5: 5-ticket 3-wave precompute budgets, FLOWDECK-META/TAR-META compat, spillover/cooldown & Q3=A Gate rule', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a5-'))
    const wsDir = path.join(tmp, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const cfg = makeRichRoutingConfig()
      const planRes = await planDemandExecution(
        {
          cwd: wsDir,
          objective: '5-ticket 3-wave acceptance map',
          tickets: [
            { ticketKey: '201', title: 'Core scaffold', body: 'Architecture setup', labels: ['adr'], files: ['src/core.ts'] },
            { ticketKey: '202', title: 'Compat module', body: 'Implement compat', blockedBy: ['201'], files: ['src/compat.ts'] },
            { ticketKey: '203', title: 'Routing module', body: 'Implement routing', blockedBy: ['201'], files: ['src/compat.ts'] },
            { ticketKey: '204', title: 'Worker fuse', body: 'Fuse worker', blockedBy: ['202', '203'], files: ['src/worker.ts'] },
            { ticketKey: '205', title: 'Acceptance suite', body: 'Run audit', blockedBy: ['204'], files: ['src/audit.ts'] },
          ],
        },
        {
          dataDir: tmp,
          hostKind: 'local',
          isGitRepo: true,
          config: cfg,
          agentCatalog: makeSampleCatalog(),
          concurrencySnapshot: {
            probedAt: Date.now(),
            workingByAgent: { claude: 1, codex: 1 },
            startingByAgent: {},
            waitingByAgent: {},
            omittedHostIds: [],
            sourceErrors: [],
          },
        },
      )

      assert.equal(planRes.ok, true)
      if (!planRes.ok) throw new Error('expected ok plan')
      assert.equal(planRes.executionPath, 'path_a')
      assert.ok(planRes.coordinatorPackPath, 'Path A must materialize plan artifacts')

      const packText = await fs.readFile(planRes.coordinatorPackPath, 'utf8')
      const maxPackChars5 = maxCoordinatorPackChars(5)
      assert.ok(
        packText.length <= maxPackChars5,
        `5-ticket coordinator-pack.md ${packText.length} c exceeds ${maxPackChars5} c`,
      )
      assert.ok(packText.includes('circuit_broken') || packText.includes('Decision Gate'), 'pack must embed Q3=A Gate rule')
      assert.ok(packText.includes('flowdeck_routing'), 'pack must reference flowdeck_routing failover commands')
      assert.ok((planRes.coordinatorPrompt ?? '').length <= 512, 'coordinator startup prompt <= 512 chars')

      // Check every spec file <= 12,288 B and FLOWDECK-META v3 parsing + legacy TAR-META v2 compat
      const specEntries = Object.values(planRes.specFilesByTicketKey ?? {})
      assert.equal(specEntries.length, 5)
      for (const specEntry of specEntries) {
        if (!specEntry.path) throw new Error('expected materialized spec path')
        const specBuf = await fs.readFile(specEntry.path)
        assert.ok(specBuf.byteLength <= 12_288, `${specEntry.path} exceeds 12,288 B`)
        const meta = parseSpecMeta(specBuf.toString('utf8'))
        assert.ok(meta && meta.v === 3, 'spec file must carry valid FLOWDECK-META v3')
      }
      const legacyMeta = parseSpecMeta('# [#99] Legacy\n<!-- TAR-META: {"v":2,"taskId":"t1","roleKey":"builtin/reviewer"} -->\n')
      assert.ok(legacyMeta && legacyMeta.v === 2, 'parseSpecMeta must retain backward compat for TAR-META v2')

      // Failover classifier: structured rate_limit cools; uncertain & business failures are HARD REJECTED
      const rateLimit = classifyFailureForCooldown({
        failureKind: 'providerResponseFailed',
        message: 'HTTP 429 rate limit exceeded',
        httpStatus: 429,
        agent: 'claude',
      })
      assert.equal(rateLimit.eligible, true)
      const uncertain = classifyFailureForCooldown({
        failureKind: 'providerResponseFailed',
        message: 'HTTP 429',
        httpStatus: 429,
        agent: 'claude',
        uncertain: true,
      })
      assert.equal(uncertain.eligible, false, 'uncertain must NEVER write cooldown')
      const bizFail = classifyFailureForCooldown({
        failureKind: 'toolError',
        message: 'TypeError: Cannot read properties of undefined',
        agent: 'claude',
      })
      assert.equal(bizFail.eligible, false, 'business test/code error must NEVER write cooldown')

      // Cooldown store: 15s dispatchId idempotency
      const store = createCooldownStore({ dataDir: tmp })
      const c1 = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        reasonKind: 'rate_limit',
        source: 'auto',
        failureKind: 'providerResponseFailed',
        httpStatus: 429,
        message: 'HTTP 429 rate limit exceeded',
        dispatchId: 'ctx_dedup_1',
      })
      const c2 = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        reasonKind: 'rate_limit',
        source: 'auto',
        failureKind: 'providerResponseFailed',
        httpStatus: 429,
        message: 'HTTP 429 rate limit exceeded',
        dispatchId: 'ctx_dedup_1',
      })
      assert.equal(c1.applied, true)
      assert.equal(c1.entry?.consecutiveHits, 1)
      assert.equal(c2.deduplicated, true, 'duplicate dispatchId within 15s must be idempotent')
      assert.equal(c2.entry?.consecutiveHits, 1)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A6: dual-legacy migration pointer discovery, byte immutability & non-blocking coexistence guard', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a6-'))
    try {
      const homeDir = path.join(tmp, 'home')
      const appDataDir = path.join(tmp, 'orca-app')
      const deckDir = path.join(homeDir, '.orca', 'mattpocock-deck')
      const tarDir = path.join(homeDir, '.orca', 'team-agent-router')
      const flowdeckDir = path.join(tmp, 'flowdeck')
      await Promise.all([
        fs.mkdir(path.join(appDataDir, 'plugins'), { recursive: true }),
        fs.mkdir(deckDir, { recursive: true }),
        fs.mkdir(tarDir, { recursive: true }),
        fs.mkdir(flowdeckDir, { recursive: true }),
      ])
      await fs.writeFile(path.join(deckDir, 'ui-prefs.json'), JSON.stringify({ 'matt-deck:locale': 'en' }), 'utf8')
      await fs.writeFile(path.join(tarDir, 'config.json'), JSON.stringify({ version: 5, routing: { defaultAgent: 'codex' } }), 'utf8')
      await fs.writeFile(
        path.join(appDataDir, 'plugins', 'plugins.lock.json'),
        JSON.stringify({ plugins: { 'mm-zcx.mattpocock-deck': { enabled: true } } }),
        'utf8',
      )

      const mig = await runLegacyMigration({ flowdeckDataDir: flowdeckDir, homeDir })
      assert.equal(mig.ok, true)
      assert.equal(mig.alreadyMigrated, false)
      const mig2 = await runLegacyMigration({ flowdeckDataDir: flowdeckDir, homeDir })
      assert.equal(mig2.alreadyMigrated, true)

      const coex = await detectLegacyCoexistence({ homeDir, orcaAppDataDir: appDataDir, flowdeckDataDir: flowdeckDir })
      const banner = buildCoexistenceBannerData(coex)
      assert.equal(banner.show, true)
      assert.equal(banner.blocking, false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A7: MCP 11/10 convergence, startup zero-token filtering, stale refusal & AGENTS.md budgets', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a7-'))
    try {
      const onDir = path.join(tmp, 'on')
      const offDir = path.join(tmp, 'off')
      await Promise.all([fs.mkdir(onDir, { recursive: true }), fs.mkdir(offDir, { recursive: true })])

      const onCfg = createDefaultFlowDeckConfigV1()
      onCfg.modules.smartRouting = true
      await fs.writeFile(path.join(onDir, 'config.json'), JSON.stringify(onCfg), 'utf8')

      const offCfg = createDefaultFlowDeckConfigV1()
      offCfg.modules.smartRouting = false
      await fs.writeFile(path.join(offDir, 'config.json'), JSON.stringify(offCfg), 'utf8')

      const [onList] = await queryMcpStdio(onDir, [{ method: 'tools/list' }])
      const onTools = onList!.result!.tools!
      assert.equal(onTools.length, 11)
      const onJson = JSON.stringify(onTools)
      const onEst = estimateTokens(onJson)
      assert.ok(onJson.length <= 10_500, `MCP ON schema ${onJson.length} c exceeds 10,500 c`)
      assert.ok(onEst.tokensSegmented <= 3_200, `MCP ON schema ${onEst.tokensSegmented} tok exceeds 3,200 tok`)

      const [offList, staleCall] = await queryMcpStdio(offDir, [
        { method: 'tools/list' },
        { method: 'tools/call', params: { name: 'flowdeck_routing', arguments: { action: 'health' } } },
      ])
      const offTools = offList!.result!.tools!
      assert.equal(offTools.length, 10)
      assert.equal(offTools.some((t) => t.name === 'flowdeck_routing'), false)
      const offJson = JSON.stringify(offTools)
      const offEst = estimateTokens(offJson)
      assert.ok(offJson.length <= 9_500, `MCP OFF schema ${offJson.length} c exceeds 9,500 c`)
      assert.ok(offEst.tokensSegmented <= 2_900, `MCP OFF schema ${offEst.tokensSegmented} tok exceeds 2,900 tok`)
      assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(offJson), false, 'MCP OFF schema must have 0 routing terms')

      const sc = staleCall!.result?.structuredContent as { ok?: boolean; disabled?: boolean; module?: string } | undefined
      assert.equal(sc?.ok, false)
      assert.equal(sc?.disabled, true)
      assert.equal(sc?.module, 'smartRouting')

      // AGENTS.md rule snippet budgets
      const rulesOn = getRulesSnippet({ smartRouting: true })
      const rulesOff = getRulesSnippet({ smartRouting: false })
      assert.ok(rulesOn.length <= AGENTS_RULES_MAX_CHARS_ON)
      assert.ok(rulesOff.length <= AGENTS_RULES_MAX_CHARS_OFF)
      assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(rulesOff), false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A8: 8 capabilities, 1 observe-only hook (<5ms avg & P95, 0 sync host/panel calls) & artifact budgets', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
      capabilities: unknown[]
      contributes: { hooks: unknown[]; events: unknown[]; settings: unknown[]; commands: unknown[]; statusBarItems: unknown[] }
    }
    assert.equal(manifest.capabilities.length, 8)
    assert.equal(manifest.contributes.hooks.length, 1)
    assert.equal(manifest.contributes.events.length, 4)
    assert.equal(manifest.contributes.settings.length, 4)
    assert.equal(manifest.contributes.commands.length, 8)
    assert.equal(manifest.contributes.statusBarItems.length, 2)

    let syncCalls = 0
    const rt = createWorkRouteRuntime({
      orca: {
        host: { has: () => true, call: () => { syncCalls += 1; return Promise.resolve({}) } },
        panels: { post: () => { syncCalls += 1 } },
        log: () => undefined,
      } as unknown as OrcaWorkerApi,
      engine: {
        bind: () => true,
        bindFromToolOutput: () => 1,
        flushBindings: async () => 1,
        snapshot: async () => ({
          at: Date.now(),
          workspaceId: 'w',
          workspaceName: 'w',
          rootKey: 'w',
          liveStatusAvailable: true,
          tickets: [],
          counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
          idleTerminals: [],
        }),
      } as unknown as DeckWorkRouteEngine,
      workspaceSync: {
        getSnapshot: () => ({ workspaces: [], focusedCwd: '/tmp/bench', changed: false }),
      } as unknown as WorkspaceSyncController,
      chatRegistry: createChatRegistry({ dataDir: os.tmpdir() }),
      refreshStatusBar: async () => { syncCalls += 1 },
      setEnvHint: () => undefined,
    })

    const durations: number[] = []
    const noopNext = (): HookContinue => ({ kind: 'continue' }) as unknown as HookContinue
    try {
      for (let i = 0; i < 200; i += 1) {
        const before = syncCalls
        const t0 = performance.now()
        rt.handleToolAfterHook(
          {
            workspaceId: 'ws-1',
            terminalId: 't-1',
            tool: i % 2 === 0 ? 'mcp__flowdeck__flowdeck_issue_report' : 'mcp__mattpocock-deck__deck_issue_report',
            input: { key: '120' },
          } as never,
          noopNext as never,
        )
        durations.push(performance.now() - t0)
        assert.equal(syncCalls, before, 'agent.tool.after must perform 0 synchronous host/panel calls')
      }
    } finally {
      rt.dispose()
    }
    const sorted = [...durations].sort((a, b) => a - b)
    const avg = durations.reduce((a, b) => a + b, 0) / durations.length
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!
    assert.ok(avg < 5, `avg hook latency ${avg.toFixed(3)}ms >= 5ms`)
    assert.ok(p95 < 5, `P95 hook latency ${p95.toFixed(3)}ms >= 5ms`)

    assert.ok((await fs.stat(path.join(PLUGIN_ROOT, 'panel', 'app.js'))).size <= 786_432)
    assert.ok((await fs.stat(path.join(PLUGIN_ROOT, 'bundle', 'core.mjs'))).size <= 3_670_016)
    assert.ok((await fs.stat(path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs'))).size <= 358_400)
  })

  test('A9: 6-gate passive Structured Chat probe (0 PTY/0 popup), P0a>P0b status bar & anti-double-popup notifications', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-a9-'))
    try {
      const cooldowns = createCooldownStore({ dataDir: tmp })
      const popups: Array<Record<string, unknown>> = []

      // Terminal pane ignored (0 PTY reads)
      let ptyReadAttempted = false
      const termSkip = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'pty-1', terminalId: 'term-1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => ({
          ok: true,
          agents: [{ hostId: 'local', kind: 'terminal', paneKey: 'pty-1', terminalId: 'term-1', agent: 'claude' }],
        }),
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => { ptyReadAttempted = true; return { ok: true, entries: [] } },
        readChatTranscript: async () => { ptyReadAttempted = true; return { ok: true, messages: [] } },
        recordCooldown: (a) => cooldowns.setCooldown(a),
      })
      assert.equal(termSkip.probed, false)
      assert.equal(ptyReadAttempted, false)

      // Local Structured Chat failure silently sets cooldown with 0 desktop popups
      const chatHit = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'structured-agent-session-sid-a9:pane1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => ({
          ok: true,
          agents: [
            {
              hostId: 'local',
              kind: 'chat',
              paneKey: 'structured-agent-session-sid-a9:pane1',
              orcaSessionId: 'sid-a9',
              agent: 'claude',
              model: 'claude-opus-4-7',
            },
          ],
        }),
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => ({
          ok: true,
          messages: [
            { role: 'user', blocks: [{ type: 'text', text: 'Run tests' }] },
            {
              role: 'system',
              blocks: [
                {
                  failure: {
                    kind: 'providerResponseFailed',
                    httpStatus: 429,
                    retry: { status: 429 },
                    message: 'HTTP 429 rate limit exceeded',
                    detail: { text: 'Too many requests for claude' },
                  },
                },
              ],
            },
          ],
        }),
        recordCooldown: (a) => cooldowns.setCooldown(a),
      })
      assert.equal(chatHit.probed, true)
      assert.equal(chatHit.applied, true)
      assert.equal(popups.length, 0)

      // Status bar P0a (Gate) > P0b (Cooldown) with dual-count tooltip & instant drop when gates clear
      const orchWithGate: OrchestrationSnapshotData = {
        at: Date.now(),
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 1,
        runs: [
          {
            runId: 'run-g1',
            objective: 'Gate check',
            tasks: [],
            workers: [],
            gates: [{ id: 'gate-1', taskId: 't-1', runId: 'run-g1', status: 'pending', question: 'Circuit broken?' }],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
          },
        ],
      }
      const orchNoGate: OrchestrationSnapshotData = {
        at: Date.now(),
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 0,
        runs: [
          {
            runId: 'run-g1',
            objective: 'Gate check',
            tasks: [],
            workers: [],
            gates: [],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
          },
        ],
      }
      const bothTarget = computeStatusBarTarget({
        hasWorkspace: true,
        orchestration: orchWithGate,
        smartRoutingEffective: true,
        activeCooldownCount: 2,
      })
      assert.equal(bothTarget.priority, 'P0a')
      const bothItems = formatStatusBarItems(
        { cwd: '/tmp/repo', workspaceName: 'repo', backendId: 'github', ready: 3, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
        'zh',
        { orchestration: orchWithGate, smartRoutingEffective: true, activeCooldownCount: 2 },
      )
      const workItem = bothItems.find((i) => i.id === 'flowdeck-work')!
      assert.ok(workItem.tooltip.includes('1') && workItem.tooltip.includes('2'), 'tooltip must show dual Gate & Cooldown counts')

      const droppedTarget = computeStatusBarTarget({
        hasWorkspace: true,
        orchestration: orchNoGate,
        smartRoutingEffective: true,
        activeCooldownCount: 2,
      })
      assert.equal(droppedTarget.priority, 'P0b', 'clearing Gates must drop immediately to P0b Cooldown')

      // NotificationController: 30s/key throttle, 60s <= 3 burst cap, and orchestration anti-double-popup
      const fakeNow = 1_700_000_000_000
      const notifCtrl = createNotificationController({
        orca: makeMockDeliveryHost(popups) as unknown as OrcaWorkerApi,
        isEnabled: () => true,
        now: () => fakeNow,
      })
      const r1 = await notifCtrl.notify({ kind: 'routing_failover_switched', key: 'hop:120', title: 'Failover', body: 'Switched to codex' })
      const r2 = await notifCtrl.notify({ kind: 'routing_failover_switched', key: 'hop:120', title: 'Failover', body: 'Duplicate within 30s' })
      assert.equal(r1.delivered, true)
      assert.equal(r2.delivered, false)
      assert.equal(r2.suppressed, 'cooldown')

      // Burst cap <= 3 per 60s
      await notifCtrl.notify({ kind: 'orchestration_gate', key: 'g1', title: 'G1', body: 'B' })
      await notifCtrl.notify({ kind: 'orchestration_gate', key: 'g2', title: 'G2', body: 'B' })
      const burstBlocked = await notifCtrl.notify({ kind: 'orchestration_gate', key: 'g3', title: 'G3', body: 'B' })
      assert.equal(burstBlocked.delivered, false)
      assert.equal(burstBlocked.suppressed, 'burst_limit')

      // Orchestration coverage suppresses single-ticket dwell notifications
      const orchSnap: OrchestrationSnapshotData = {
        at: fakeNow,
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 0,
        runs: [
          {
            runId: 'run-1',
            objective: 'Test',
            tasks: [{ id: 't1', title: '[#120] Acceptance', status: 'in_progress', ticketKey: '120' }],
            workers: [{ dispatchId: 'd1', taskId: 't1', runId: 'run-1', state: 'working', liveness: 'alive', terminalState: 'active', isChatWorker: true, waitingOnHuman: 'blocked' }],
            gates: [],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
          },
        ],
      }
      assert.equal(isTicketCoveredByOrchestration('120', orchSnap), true)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('A10: narrow-pane 280-380px dark/light built panel assets & 114-cell CDP verification harness present', async () => {
    const css = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.css'), 'utf8')
    const html = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'index.html'), 'utf8')
    const js = await fs.readFile(path.join(PLUGIN_ROOT, 'panel', 'app.js'), 'utf8')
    const harness = await fs.readFile(path.join(REPO_ROOT, 'packages', 'flowdeck', 'tests', 'verify-panel.mjs'), 'utf8')

    assert.ok(css.includes('@container'), 'panel/app.css must use @container narrow-pane responsive rules')
    assert.ok(html.includes('app.js') && html.includes('app.css'), 'panel/index.html must load local app.js & app.css')
    assert.ok(js.length > 10_000 && js.length <= 786_432, 'panel/app.js must be built and within 768 KiB')
    assert.ok(harness.includes('280') && harness.includes('320') && harness.includes('380'), 'verify-panel.mjs must cover 280/320/380px')
    assert.ok(harness.includes('dark') && harness.includes('light'), 'verify-panel.mjs must cover dark & light themes')
  })
})
