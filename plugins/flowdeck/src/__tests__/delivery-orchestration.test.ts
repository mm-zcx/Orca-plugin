/**
 * plugins/flowdeck/src/__tests__/delivery-orchestration.test.ts — Path B Failover + Q2=A Collision
 * Escalation + Path A 7-Stage Pre-Computation & Q4=A Coordinator Failover + Steering.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import { fileURLToPath } from 'node:url'

import { createChatRegistry } from '../chat-registry.ts'
import { loadFlowDeckCoreRuntime } from '../core-facade.ts'
import { executeChatSend, executeDelivery, type DeliveryHost, type DeliveryOptions, type DispatchLedgerRecordInput } from '../delivery.ts'
import { createNotificationController } from '../notifications.ts'
import type { FlowDeckConfigV1, LocalOrcaWorkspace, OrcaAgentCatalog } from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import { createPromptRegistry } from '../routing/prompt-registry.ts'
import { createRpcChunkStore } from '../rpc-chunk.ts'
import { createInFlightTracker, registerFlowDeckRpcHandlers } from '../rpc-router.ts'
import { createWorkRouteRuntime } from '../work-route-runtime.ts'
import type { WorkspaceSyncController } from '../workspace-sync.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function createMockHost(notificationsOut: Array<Record<string, unknown>> = []): DeliveryHost {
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
        if (method === 'agent.launch') return { terminalId: 'term-host-1' }
        if (method === 'workspace.create') return { workspaceId: 'ws-wt-host-1', terminalId: 'term-wt-1' }
        return { ok: true }
      },
    } as unknown as DeliveryHost['host'],
  }
}

function makeCatalog(): OrcaAgentCatalog {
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
        models: [{ id: 'sonnet', resolvedModel: 'sonnet', label: 'Sonnet', description: '', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high', label: 'High' }] }],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [{ id: 'gpt-5', resolvedModel: 'gpt-5', label: 'GPT-5', description: '', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high', label: 'High' }] }],
      },
      {
        id: 'gemini',
        name: 'Gemini',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [{ id: 'gemini-2.5', resolvedModel: 'gemini-2.5', label: 'Gemini', description: '', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high', label: 'High' }] }],
      },
    ],
  }
}

function makeFailoverConfig(): FlowDeckConfigV1 {
  const cfg = createDefaultFlowDeckConfigV1()
  cfg.modules.smartRouting = true
  cfg.dispatch.agent = 'claude'
  cfg.routing.tracks.balanced = {
    agent: 'claude',
    model: 'sonnet',
    effort: 'high',
    workspaceIsolation: 'current',
    fallbacks: [
      { agent: 'codex', model: 'gpt-5', effort: 'high' },
      { agent: 'gemini', model: 'gemini-2.5', effort: 'high' },
    ],
  }
  cfg.routing.tracks.execution = {
    agent: 'claude',
    model: 'sonnet',
    effort: 'high',
    workspaceIsolation: 'current',
    fallbacks: [
      { agent: 'codex', model: 'gpt-5', effort: 'high' },
    ],
  }
  return cfg
}

describe('delivery: Path B failover state machine, Q2=A collision escalation, uncertain halt & Confirm bypass', () => {
  test('Q2=A auto-escalates local Git active-ticket collision to new-child Ticket Worktree with --reference', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-deliv-q2a-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const cliCalls: Array<string[]> = []
      const ws: LocalOrcaWorkspace = {
        id: 'ws-main',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-git',
        hostId: 'local',
      }
      const res = await executeDelivery(
        createMockHost(),
        {
          cwd: wsDir,
          ticketKey: '118',
          title: 'Single Worker Runtime',
          text: 'Implement S6 single worker runtime',
          issueUrl: 'https://github.com/mm-zcx/Orca-plugin/issues/118',
        },
        {
          workspaces: [ws],
          config: makeFailoverConfig(),
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          chatRegistry: createChatRegistry({ dataDir: tmpDir }),
          getActiveWorkingTicketsInWorkspace: () => ['117'],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              cliCalls.push([...args])
              if (args[0] === 'worktree' && args[1] === 'create') {
                return {
                  stdout: JSON.stringify({
                    ok: true,
                    result: {
                      worktreeId: 'ws-wt-118',
                      worktreePath: path.join(tmpDir, 'ticket-118-single-worker'),
                      branch: 'ticket-118-single-worker',
                      referencesAttached: true,
                      launch: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-wt-118' } },
                    },
                  }),
                  stderr: '',
                }
              }
              return { stdout: JSON.stringify({ ok: true, result: { title: '#118 Single Worker' } }), stderr: '' }
            },
          },
        },
      )

      assert.equal(res.ok, true)
      assert.equal(res.transport, 'T2')
      assert.equal(res.workspaceId, 'ws-wt-118')
      assert.ok(res.escalatedWorktreeNotice?.includes('#117'))
      const wtCreateCall = cliCalls.find((c) => c[0] === 'worktree' && c[1] === 'create')
      assert.ok(wtCreateCall, 'must invoke orca worktree create')
      assert.ok(wtCreateCall.includes('--reference'))
      assert.ok(wtCreateCall.includes('https://github.com/mm-zcx/Orca-plugin/issues/118'))

      // Non-Git folder retains `current` with non-blocking notice
      const nonGitWs: LocalOrcaWorkspace = {
        id: 'ws-folder',
        name: 'notes',
        path: wsDir,
        branch: null,
        kind: 'folder',
        projectId: null,
        hostId: 'local',
      }
      const nonGitRes = await executeDelivery(
        createMockHost(),
        { cwd: wsDir, ticketKey: '118', title: 'Notes', text: 'Work in non-git folder' },
        {
          workspaces: [nonGitWs],
          config: makeFailoverConfig(),
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          getActiveWorkingTicketsInWorkspace: () => ['117'],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async () => ({
              stdout: JSON.stringify({
                ok: true,
                result: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-folder-118' } },
              }),
              stderr: '',
            }),
          },
        },
      )
      assert.equal(nonGitRes.ok, true)
      assert.equal(nonGitRes.transport, 'T1')
      assert.ok(nonGitRes.escalatedWorktreeNotice?.includes('非 Git'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('Path B pre-launch refusal advances hop, writes auto_prelaunch cooldown, discloses failover, and sends 1 notification', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-deliv-failover-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const shownNotifs: Array<Record<string, unknown>> = []
      const host = createMockHost(shownNotifs)
      const cooldownStore = createCooldownStore({ dataDir: tmpDir })
      const notifications = createNotificationController({ orca: host, isEnabled: () => true })
      const attemptedAgents: string[] = []

      const res = await executeDelivery(
        host,
        { cwd: wsDir, ticketKey: '118', title: 'Fix bug', text: 'Fix bug in worker' },
        {
          workspaces: [{ id: 'ws-1', name: 'repo', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
          config: makeFailoverConfig(),
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          cooldownStore,
          notifications,
          chatRegistry: createChatRegistry({ dataDir: tmpDir }),
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              if (args[0] === 'agent' && args[1] === 'launch') {
                const agentIdx = args.indexOf('--agent')
                const agent = agentIdx >= 0 ? args[agentIdx + 1]! : ''
                attemptedAgents.push(agent)
                if (agent === 'claude') {
                  return {
                    stdout: JSON.stringify({
                      ok: false,
                      error: { code: 'WORKER_AGENT_UNAVAILABLE', message: 'claude CLI not installed' },
                    }),
                    stderr: '',
                  }
                }
                return {
                  stdout: JSON.stringify({
                    ok: true,
                    result: { outcome: { kind: 'chat', handle: 'orca_session_id:codex-chat-1' } },
                  }),
                  stderr: '',
                }
              }
              return { stdout: JSON.stringify({ ok: true, result: { title: '#118 Fix bug' } }), stderr: '' }
            },
          },
        },
      )

      assert.equal(res.ok, true)
      assert.deepEqual(attemptedAgents, ['claude', 'codex'])
      assert.equal(res.failoverDisclosure?.switched, true)
      assert.equal(res.failoverDisclosure?.from.agent, 'claude')
      assert.equal(res.failoverDisclosure?.to.agent, 'codex')
      assert.equal(res.failoverDisclosure?.to.hopIndex, 1)
      assert.equal(shownNotifs.length, 1, 'must fire exactly 1 throttled failover notification')
      const coolSnap = await cooldownStore.getSnapshot()
      assert.equal(coolSnap.activeCount, 1)
      assert.equal(coolSnap.entries[0]?.agent, 'claude')
      assert.equal(coolSnap.entries[0]?.source, 'auto_prelaunch')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('uncertain launch HARD HALTS with 0 retries & 0 cooldown writes; Confirm bypassAutoFailover skips auto-failover; all-cooled requires confirmation', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-deliv-halt-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const host = createMockHost()
      const cooldownStore = createCooldownStore({ dataDir: tmpDir })
      const baseOpts: DeliveryOptions = {
        workspaces: [{ id: 'ws-1', name: 'repo', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
        config: makeFailoverConfig(),
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
        dataDir: tmpDir,
        agentCatalog: makeCatalog(),
        cooldownStore,
      }

      // 1. Uncertain hard halt
      let launchCalls = 0
      const uncertainRes = await executeDelivery(
        host,
        { cwd: wsDir, ticketKey: '118', title: 'Fix', text: 'Run fix' },
        {
          ...baseOpts,
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async () => {
              launchCalls += 1
              return {
                stdout: JSON.stringify({
                  ok: false,
                  replayed: true,
                  error: { code: 'AGENT_SESSION_OPERATION_UNKNOWN', message: 'operation outcome unknown' },
                }),
                stderr: '',
              }
            },
          },
        },
      )
      assert.equal(uncertainRes.ok, false)
      assert.equal(uncertainRes.status, 'uncertain_halted')
      assert.equal(uncertainRes.uncertain, true)
      assert.equal(launchCalls, 1, 'uncertain must NEVER retry next hop')
      assert.equal((await cooldownStore.getSnapshot()).activeCount, 0, 'uncertain must NEVER write cooldown')

      // 2. Confirm Dispatch (`bypassAutoFailover: true`) does not advance to hop 1
      let confirmCalls = 0
      const confirmRes = await executeDelivery(
        host,
        { cwd: wsDir, ticketKey: '118', title: 'Fix', text: 'Run fix', bypassAutoFailover: true },
        {
          ...baseOpts,
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async () => {
              confirmCalls += 1
              return {
                stdout: JSON.stringify({
                  ok: false,
                  error: { code: 'WORKER_AGENT_UNAVAILABLE', message: 'claude missing' },
                }),
                stderr: '',
              }
            },
          },
        },
      )
      assert.equal(confirmRes.ok, false)
      assert.equal(confirmCalls, 1, 'bypassAutoFailover must NOT advance to fallback hop')

      // 3. All hops cooled -> returns confirm_required (all_hops_cooled), 0 launches
      await cooldownStore.setCooldown({ agent: 'claude', reasonKind: 'manual', preset: '30m', source: 'manual' })
      await cooldownStore.setCooldown({ agent: 'codex', reasonKind: 'manual', preset: '30m', source: 'manual' })
      let allCooledCalls = 0
      const allCooledRes = await executeDelivery(
        host,
        { cwd: wsDir, ticketKey: '118', title: 'Fix', text: 'Run fix' },
        {
          ...baseOpts,
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async () => {
              allCooledCalls += 1
              return { stdout: '{}', stderr: '' }
            },
          },
        },
      )
      assert.equal(allCooledRes.ok, false)
      assert.equal(allCooledRes.status, 'confirm_required')
      assert.equal(allCooledRes.confirmReason, 'all_hops_cooled')
      assert.equal(allCooledCalls, 0)

      // 4. Fail-closed on relayed-wsl remote workspace
      const remoteRes = await executeDelivery(
        host,
        { cwd: '/home/ubuntu/repo', text: 'Run on WSL' },
        {
          ...baseOpts,
          workspaces: [],
          remoteWorkspaces: [{ id: 'ws-wsl', name: 'repo', path: '/home/ubuntu/repo', hostId: 'relayed-wsl:Ubuntu', hostKind: 'relayed-wsl' }],
        },
      )
      assert.equal(remoteRes.ok, false)
      assert.ok(remoteRes.detail?.includes('relayed-wsl'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('T3c executeChatSend resolves opaque chatRef without exposing raw orcaSessionId', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-chat-send-'))
    try {
      const reg = createChatRegistry({ dataDir: tmpDir })
      const rec = reg.registerChat({
        orcaSessionId: 'raw-sid-42',
        title: '#118 Chat',
        agent: 'claude',
        state: 'waiting',
        workspaceId: 'ws-1',
        ticketKey: '118',
      })
      let receivedArg = ''
      const res = await executeChatSend(
        { chatRef: rec.chatRef, text: 'Continue with tests', now: true },
        {
          chatRegistry: reg,
          dataDir: tmpDir,
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              receivedArg = args.join(' ')
              return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req-99' } }), stderr: '' }
            },
          },
        },
      )
      assert.equal(res.ok, true)
      assert.equal(res.chatRef, rec.chatRef)
      assert.equal(res.requestId, 'req-99')
      assert.ok(receivedArg.includes('orca_session_id:raw-sid-42'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('orchestration: Path A 7-stage pre-computation, Q4=A Coordinator failover & steering', () => {
  test('launches Path A with pre-computed plan artifacts, Q4=A balanced failover disclosure, ChatRegistry binding & steering', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-orch-q4a-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const shownNotifs: Array<Record<string, unknown>> = []
      const host = createMockHost(shownNotifs)
      const notifications = createNotificationController({ orca: host, isEnabled: () => true })
      const cooldownStore = createCooldownStore({ dataDir: tmpDir })
      // Cool primary `claude` so Q4=A Coordinator balanced track switches to hop 1 (`codex`)
      await cooldownStore.setCooldown({ agent: 'claude', reasonKind: 'manual', preset: '30m', source: 'manual' })

      const chatRegistry = createChatRegistry({ dataDir: tmpDir })
      const launchedAgents: string[] = []
      let sentSteerText = ''

      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [
          { id: 'ws-1', name: 'repo', path: wsDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' },
        ],
        getFocusedCwd: () => wsDir,
        chatRegistry,
        notifications,
        getConfig: () => makeFailoverConfig(),
        getAgentCatalog: async () => makeCatalog(),
        cooldownStore,
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            if (args[0] === 'agent' && args[1] === 'launch') {
              const idx = args.indexOf('--agent')
              launchedAgents.push(idx >= 0 ? args[idx + 1]! : '')
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { outcome: { kind: 'chat', handle: 'orca_session_id:coord-chat-uuid-77' } },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'chat' && args[1] === 'rename') {
              return { stdout: JSON.stringify({ ok: true, result: { title: '编排: Wave 3' } }), stderr: '' }
            }
            if (args[0] === 'agent' && args[1] === 'send') {
              sentSteerText = args[3] ?? ''
              return { stdout: JSON.stringify({ ok: true, result: { requestId: 'steer-1' } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { runs: [{ id: 'run-real-1', objective: 'Wave 3' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { run: { id: 'run-real-1', coordinator_handle: 'orca_session_id:coord-chat-uuid-77' } },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { tasks: [{ id: 'task-1', title: '[#117] S5', status: 'in_progress' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { gates: [{ id: 'gate-1', taskId: 'task-1', status: 'pending', question: 'Proceed?' }] },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: { agents: [] } }), stderr: '' }
          },
        },
      })

      const launched = await orch.launch({
        cwd: wsDir,
        objective: 'Wave 3',
        baseCommit: 'abcdef1234567890abcdef1234567890abcdef12',
        tickets: [
          {
            ticketKey: '117',
            title: 'S5 MCP convergence',
            body: '## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。',
          },
          {
            ticketKey: '118',
            title: 'S6 Worker runtime',
            deps: ['117'],
            body: '## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。',
          },
        ],
      })

      assert.equal(launched.ok, true)
      assert.equal(launched.status, 'launched')
      assert.deepEqual(launchedAgents, ['codex'], 'Q4=A must skip cooled primary claude and launch codex hop 1')
      assert.equal(launched.failoverDisclosure?.switched, true)
      assert.equal(launched.failoverDisclosure?.from.agent, 'claude')
      assert.equal(launched.failoverDisclosure?.to.agent, 'codex')
      assert.equal(launched.failoverDisclosure?.to.hopIndex, 1)
      assert.equal(shownNotifs.length, 1, 'Q4=A failover must emit 1 throttled notification')
      assert.ok(launched.coordinatorPackPath)
      const packStat = await fs.stat(launched.coordinatorPackPath!)
      assert.ok(packStat.isFile(), 'coordinator-pack.md must be materialized on disk')
      assert.equal(orch.hasBackgroundWatchNeed(), true)

      // Read-only snapshot reconciles pending launch -> real run & binds coordinator chat
      const snap = await orch.snapshot({ forceRefresh: true })
      assert.equal(snap.available, true)
      assert.equal(snap.totalPendingGates, 1)
      assert.equal(snap.runs[0]?.runId, 'run-real-1')
      assert.equal(snap.runs[0]?.coordinatorChatRef, launched.chatRef)

      // Steer gate resolution routes through Coordinator Chat (zero --from spoofing)
      const steerRes = await orch.steer({
        runId: 'run-real-1',
        kind: 'gate_resolution',
        gateId: 'gate-1',
        text: 'Approved, continue Wave 2.',
      })
      assert.equal(steerRes.ok, true)
      assert.equal(steerRes.status, 'sent')
      assert.ok(sentSteerText.includes('gateId=gate-1'))
      assert.ok(sentSteerText.includes('Approved, continue Wave 2.'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('track workspaceIsolation=new-child applies on Path B planDemand and executeDelivery without collision; balanced/deep stay current', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-track-iso-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const cfg = makeFailoverConfig()
      cfg.dispatch.workspaceIsolation = 'current'
      cfg.routing.tracks.execution.workspaceIsolation = 'new-child'
      cfg.routing.tracks.balanced.workspaceIsolation = 'current'
      cfg.routing.tracks.deep.workspaceIsolation = 'current'

      const ws: LocalOrcaWorkspace = {
        id: 'ws-main',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-git',
        hostId: 'local',
      }
      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [ws],
        getFocusedCwd: () => wsDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => cfg,
        getAgentCatalog: async () => makeCatalog(),
        promptRegistry: createPromptRegistry({ dataDir: tmpDir }),
      })

      // 1. execution track with new-child, dispatch=current, zero collision -> planDemand & executeDelivery both use new-child
      const execPlan = await orch.planDemand(
        {
          cwd: wsDir,
          objective: 'Fix login regression',
          tickets: [{
            ticketKey: '184',
            title: 'Implement login fix',
            body: 'Implement the login validation fix in auth module.',
            labels: ['wayfinder:impl'],
          }],
        },
        { materialize: false },
      )
      assert.equal(execPlan.ok, true)
      assert.equal(execPlan.executionPath, 'path_b')
      assert.equal(execPlan.tasks?.[0]?.track, 'execution')
      assert.equal(execPlan.tasks?.[0]?.workspaceIsolation, 'new-child')

      const execCliCalls: Array<string[]> = []
      const execDeliv = await executeDelivery(
        createMockHost(),
        {
          cwd: wsDir,
          ticketKey: '184',
          title: 'Implement login fix',
          text: execPlan.pathBBrief?.markdown || 'Implement the login validation fix.',
        },
        {
          workspaces: [ws],
          config: cfg,
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          chatRegistry: createChatRegistry({ dataDir: tmpDir }),
          getActiveWorkingTicketsInWorkspace: () => [],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              execCliCalls.push([...args])
              if (args[0] === 'worktree' && args[1] === 'create') {
                return {
                  stdout: JSON.stringify({
                    ok: true,
                    result: {
                      worktreeId: 'ws-wt-184',
                      worktreePath: path.join(tmpDir, 'ticket-184-login-fix'),
                      branch: 'ticket-184-login-fix',
                      launch: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-wt-184' } },
                    },
                  }),
                  stderr: '',
                }
              }
              return { stdout: JSON.stringify({ ok: true, result: { title: '#184' } }), stderr: '' }
            },
          },
        },
      )
      assert.equal(execDeliv.ok, true)
      assert.equal(execDeliv.transport, 'T2')
      assert.ok(execCliCalls.some((c) => c[0] === 'worktree' && c[1] === 'create'))

      // Explicit one-off workspaceIsolation='current' still overrides track 'new-child'
      const overrideDeliv = await executeDelivery(
        createMockHost(),
        {
          cwd: wsDir,
          ticketKey: '184',
          title: 'Implement login fix',
          text: 'Override to current workspace',
          track: 'execution',
          workspaceIsolation: 'current',
        },
        {
          workspaces: [ws],
          config: cfg,
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          chatRegistry: createChatRegistry({ dataDir: tmpDir }),
          getActiveWorkingTicketsInWorkspace: () => [],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async () => ({
              stdout: JSON.stringify({
                ok: true,
                result: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-cur-184' } },
              }),
              stderr: '',
            }),
          },
        },
      )
      assert.equal(overrideDeliv.ok, true)
      assert.equal(overrideDeliv.transport, 'T1')

      // 2. balanced & deep tracks with workspaceIsolation='current', zero collision -> stay current
      for (const tc of [
        { key: '185', title: 'Research caching strategy', label: 'wayfinder:research', track: 'balanced' as const },
        { key: '186', title: 'Diagnose deadlock architecture', label: 'architecture', track: 'deep' as const },
      ]) {
        const plan = await orch.planDemand(
          {
            cwd: wsDir,
            objective: tc.title,
            tickets: [{ ticketKey: tc.key, title: tc.title, body: tc.title, labels: [tc.label] }],
          },
          { materialize: false },
        )
        assert.equal(plan.ok, true)
        assert.equal(plan.tasks?.[0]?.track, tc.track)
        assert.equal(plan.tasks?.[0]?.workspaceIsolation, 'current')

        const deliv = await executeDelivery(
          createMockHost(),
          {
            cwd: wsDir,
            ticketKey: tc.key,
            title: tc.title,
            text: plan.pathBBrief?.markdown || tc.title,
            track: tc.track,
          },
          {
            workspaces: [ws],
            config: cfg,
            defaultAgent: 'claude',
            defaultMode: 'launch',
            defaultAutoEnter: true,
            enableCliLaunch: true,
            dataDir: tmpDir,
            agentCatalog: makeCatalog(),
            chatRegistry: createChatRegistry({ dataDir: tmpDir }),
            getActiveWorkingTicketsInWorkspace: () => [],
            cliDeps: {
              resolveCli: async () => '/usr/local/bin/orca',
              execFile: async () => ({
                stdout: JSON.stringify({
                  ok: true,
                  result: { outcome: { kind: 'chat', handle: `orca_session_id:chat-${tc.key}` } },
                }),
                stderr: '',
              }),
            },
          },
        )
        assert.equal(deliv.ok, true)
        assert.equal(deliv.transport, 'T1')
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('flowdeck.demand.dispatch hydrates empty thin-row body into full Path B brief and threads confirm overrides', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-rpc-hydrate-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const cfg = makeFailoverConfig()
      cfg.dispatch.workspaceIsolation = 'current'
      cfg.routing.tracks.execution.workspaceIsolation = 'new-child'
      cfg.modules.leanCoding = true
      cfg.leanCoding = { defaultLevel: 'full', bandBridge: false }

      const ws: LocalOrcaWorkspace = {
        id: 'ws-main',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-git',
        hostId: 'local',
      }
      const cooldownStore = createCooldownStore({ dataDir: tmpDir })
      await cooldownStore.setCooldown({
        agent: 'codex',
        model: null,
        failureKind: 'rate_limit_429',
        detailText: '429',
        source: 'manual',
      })

      const cliCalls: Array<string[]> = []
      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [ws],
        getFocusedCwd: () => wsDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => cfg,
        getAgentCatalog: async () => makeCatalog(),
        cooldownStore,
        promptRegistry: createPromptRegistry({ dataDir: tmpDir }),
      })

      const handlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>()
      const chunkStore = createRpcChunkStore()
      const detailCalls: Array<Record<string, unknown>> = []
      const hydratedBody = 'Full hydrated specification: audit RPC payload threading and guardrails across Path B.'
      const disposables = registerFlowDeckRpcHandlers({
        orca: {
          grantedCapabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'agent:launch'],
          host: {
            has: () => true,
            call: async () => ({ ok: true, focused: true }),
          },
          panels: {
            handle: (name: string, fn: (input: unknown, ctx: unknown) => Promise<unknown>) => {
              handlers.set(name, fn)
              return { dispose() { handlers.delete(name) } }
            },
            post: () => {},
          },
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['orca'],
        inFlight: createInFlightTracker(),
        core: {
          apiOk: (data: unknown) => ({ ok: true, data }),
          apiErr: (code: string, message: string) => ({ ok: false, error: { code, message } }),
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['core'],
        runtime: {
          services: {
            settingsLogs: { getPrefs: async () => ({ ok: true, data: { prefs: {} } }) },
            tickets: {
              detail: async (req: Record<string, unknown>) => {
                detailCalls.push(req)
                return {
                  ok: true,
                  data: {
                    ticket: {
                      key: '184',
                      title: 'Hydrated thin board row',
                      body: hydratedBody,
                      labels: ['wayfinder:impl'],
                      url: 'https://github.com/mm-zcx/Orca-plugin/issues/184',
                    },
                  },
                }
              },
            },
          },
          assembly: { skills: { invalidate: () => {} } },
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['runtime'],
        workspaceSync: {
          getFocusedCwd: () => wsDir,
          getWorkspaces: () => [ws],
          findRemoteWorkspace: () => null,
          notifyChanged: () => {},
        } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['workspaceSync'],
        workRouteRuntime: { setLeanCodingWorkspaces: () => {} } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['workRouteRuntime'],
        deliveryTracker: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['deliveryTracker'],
        navigationIntent: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['navigationIntent'],
        chunkStore,
        configStore: { load: async () => cfg } as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['configStore'],
        cooldownStore,
        promptRegistry: createPromptRegistry({ dataDir: tmpDir }),
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        orchestration: orch,
        onboardingWatcher: {} as unknown as Parameters<typeof registerFlowDeckRpcHandlers>[0]['onboardingWatcher'],
        dataDir: tmpDir,
        pluginRoot: tmpDir,
        pluginVersion: '1.1.2',
        coreVersion: 'test',
        realHomeDir: tmpDir,
        log: () => {},
        readDeliveryOptions: async () => ({
          workspaces: [ws],
          config: cfg,
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: true,
          dataDir: tmpDir,
          agentCatalog: makeCatalog(),
          cooldownStore,
          chatRegistry: createChatRegistry({ dataDir: tmpDir }),
          getActiveWorkingTicketsInWorkspace: () => [],
          cliDeps: {
            resolveCli: async () => '/usr/local/bin/orca',
            execFile: async (_cmd, args) => {
              cliCalls.push([...args])
              if (args[0] === 'worktree' && args[1] === 'create') {
                return {
                  stdout: JSON.stringify({
                    ok: true,
                    result: {
                      worktreeId: 'ws-wt-184',
                      worktreePath: path.join(tmpDir, 'ticket-184-hydrated'),
                      branch: 'ticket-184-hydrated',
                      launch: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-184' } },
                    },
                  }),
                  stderr: '',
                }
              }
              return { stdout: JSON.stringify({ ok: true, result: { title: '#184 Hydrated thin board row' } }), stderr: '' }
            },
          },
        }),
        refreshStatusBar: async () => {},
      })

      const handler = handlers.get('flowdeck.demand.dispatch')!
      const res = (await handler(
        {
          cwd: wsDir,
          objective: 'Hydrated thin board row',
          tickets: [{
            ticketKey: '184',
            title: 'Hydrated thin board row',
            body: '',
            agent: 'codex',
            roleKey: 'builtin/architect',
            workspaceIsolation: 'new-child',
          }],
          surface: 'chat',
          workspaceIsolation: 'new-child',
          leanCodingLevel: 'ultra',
          bypassAutoFailover: true,
          clearCooldownBeforeLaunch: true,
        },
        {},
      )) as { ok: boolean; status: string; executionPath: string }

      assert.equal(res.ok, true)
      assert.equal(res.executionPath, 'path_b')
      assert.equal(detailCalls.length, 1)
      assert.equal(detailCalls[0]?.key, '184')
      assert.equal(detailCalls[0]?.includeComments, false)

      const wtCall = cliCalls.find((c) => c[0] === 'worktree' && c[1] === 'create')
      assert.ok(wtCall, 'expected Ticket Worktree T2 creation')
      assert.ok(wtCall.includes('codex'), 'agent override codex must be preserved')
      assert.ok(wtCall.includes('--surface') && wtCall.includes('chat'), 'surface override chat must be preserved')
      assert.ok(wtCall.includes('https://github.com/mm-zcx/Orca-plugin/issues/184'), 'hydrated url must flow through')

      const promptIdx = wtCall.indexOf('--prompt')
      const promptFileIdx = wtCall.indexOf('--prompt-file')
      let deliveredPrompt = ''
      if (promptIdx !== -1 && wtCall[promptIdx + 1]) {
        deliveredPrompt = wtCall[promptIdx + 1]!
      } else if (promptFileIdx !== -1 && wtCall[promptFileIdx + 1]) {
        deliveredPrompt = await fs.readFile(wtCall[promptFileIdx + 1]!, 'utf8')
      }
      assert.ok(deliveredPrompt.includes('#184'), 'Path B brief must include #ticketKey')
      assert.ok(deliveredPrompt.includes('Hydrated thin board row'), 'Path B brief must include title')
      assert.ok(deliveredPrompt.includes(hydratedBody), 'Path B brief must include hydrated ticket body')
      assert.ok(deliveredPrompt.includes('## 工单与编排汇报护栏'), 'Path B brief must include guardrails')
      assert.ok(deliveredPrompt.includes('## Lean Coding (ultra)'), 'leanCodingLevel=ultra override must be honored')
      assert.ok(deliveredPrompt.includes('builtin/architect') || deliveredPrompt.includes('架构'), 'roleKey override must be honored')

      // Cooldown for codex must have been cleared by clearCooldownBeforeLaunch
      const snapAfter = await cooldownStore.getSnapshot()
      assert.equal(snapAfter.activeCount, 0)

      for (const d of disposables) d.dispose()
      chunkStore.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('W3-2: back-to-back current Chat dispatches within 1s trigger Q2=A escalation, emit canonical orca-session keys (never chatRef), and merge with MCP report', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w3-2-deliv-'))
    const dataDir = path.join(tmpDir, 'data')
    const wsDir = path.join(tmpDir, 'repo')
    await Promise.all([fs.mkdir(dataDir, { recursive: true }), fs.mkdir(wsDir, { recursive: true })])

    const coreRuntime = await loadFlowDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '1.1.2',
      disableIpc: true,
      stderrWrite: () => undefined,
    })

    try {
      const ws: LocalOrcaWorkspace = {
        id: 'ws-main',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-git',
        hostId: 'local',
      }
      await coreRuntime.workRoute.syncWorkspaces([ws])
      const chatRegistry = createChatRegistry({ dataDir })
      const fakeSync: WorkspaceSyncController = {
        filePath: path.join(dataDir, 'host-workspace.json'),
        getSnapshot: () => ({ workspaces: [ws], focusedCwd: wsDir, changed: false }),
        refreshFromHost: async () => ({ workspaces: [ws], focusedCwd: wsDir, changed: false }),
        getWorkspaces: () => [ws],
        getRemoteWorkspaces: () => [],
        findRemoteWorkspace: () => null,
        getFocusedRemoteWorkspace: () => null,
        getFocusedCwd: () => wsDir,
        getFocusedWorkspaceId: () => ws.id,
        resolveHostIdForWorkspace: () => 'local',
        resolveHostKindForWorkspace: () => 'local',
        notifyChanged: () => {},
        dispose: () => {},
      }
      const workRouteRuntime = createWorkRouteRuntime({
        orca: {
          host: { has: () => false, call: async () => ({}) },
          panels: { post: () => {} },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine: coreRuntime.workRoute,
        workspaceSync: fakeSync,
        chatRegistry,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
      })

      const recordedInputs: DispatchLedgerRecordInput[] = []
      const cliCalls: Array<string[]> = []
      const opts: DeliveryOptions = {
        workspaces: [ws],
        config: makeFailoverConfig(),
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
        dataDir,
        agentCatalog: makeCatalog(),
        chatRegistry,
        getActiveWorkingTicketsInWorkspace: (wsId) => workRouteRuntime.getActiveWorkingTicketsInWorkspace(wsId),
        recordDispatch: async (input) => {
          recordedInputs.push(input)
          await coreRuntime.workRoute.recordDispatch({
            cwd: input.cwd,
            workspaceId: input.workspaceId,
            ...(input.terminalId ? { terminalId: input.terminalId } : {}),
            ...(input.orcaSessionId ? { orcaSessionId: input.orcaSessionId } : {}),
            ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
            ticketKey: input.ticketKey,
            agent: input.agent,
            title: input.title,
            action: input.action,
          })
        },
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            cliCalls.push([...args])
            if (args[0] === 'agent' && args[1] === 'launch') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-182-first' } },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'worktree' && args[1] === 'create') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    worktreeId: 'ws-wt-183',
                    worktreePath: path.join(tmpDir, 'ticket-183-second'),
                    branch: 'ticket-183-second',
                    launch: { outcome: { kind: 'chat', handle: 'orca_session_id:chat-183-wt' } },
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: { title: 'tab' } }), stderr: '' }
          },
        },
      }

      // First dispatch (#182, isolation: "current") launches Chat Session; NO flowdeck_issue_report yet
      const r1 = await executeDelivery(
        createMockHost(),
        {
          cwd: wsDir,
          ticketKey: '182',
          title: 'First chat ticket',
          text: 'Start #182 in current workspace',
          surface: 'chat',
          workspaceIsolation: 'current',
        },
        opts,
      )
      assert.equal(r1.ok, true)
      assert.equal(r1.transport, 'T1')
      assert.equal(r1.launchKind, 'chat')
      assert.ok(r1.chatRef?.startsWith('chat_'))

      // Second dispatch (#183, isolation: "current") immediately within 1s MUST trigger Q2=A escalation to T2 Ticket Worktree
      const r2 = await executeDelivery(
        createMockHost(),
        {
          cwd: wsDir,
          ticketKey: '183',
          title: 'Second chat ticket',
          text: 'Start #183 in current workspace',
          surface: 'chat',
          workspaceIsolation: 'current',
        },
        opts,
      )
      assert.equal(r2.ok, true)
      assert.equal(r2.transport, 'T2', 'second back-to-back current dispatch must auto-escalate to T2 Ticket Worktree')
      assert.equal(r2.workspaceId, 'ws-wt-183')
      assert.ok(r2.escalatedWorktreeNotice?.includes('#182'))
      assert.ok(cliCalls.some((c) => c[0] === 'worktree' && c[1] === 'create'))

      // Both T1 (current) and T2 (worktree) Chat dispatches MUST pass orcaSessionId/sessionKey and NEVER stuff chatRef into terminalId
      assert.equal(recordedInputs.length, 2)
      assert.equal(recordedInputs[0]?.terminalId, undefined)
      assert.equal(recordedInputs[0]?.orcaSessionId, 'chat-182-first')
      assert.equal(recordedInputs[0]?.sessionKey, 'orca-session:chat-182-first')
      assert.equal(recordedInputs[0]?.title, 'First chat ticket')
      assert.equal(recordedInputs[1]?.terminalId, undefined)
      assert.equal(recordedInputs[1]?.orcaSessionId, 'chat-183-wt')
      assert.equal(recordedInputs[1]?.sessionKey, 'orca-session:chat-183-wt')
      assert.equal(recordedInputs[1]?.title, 'Second chat ticket')

      // Now #182 reports via MCP flowdeck_issue_report from the same orcaSessionId (with no title)
      const rootKey = (await coreRuntime.workRoute.snapshot({ cwd: wsDir, focusedWorkspaceId: ws.id })).rootKey
      assert.ok(rootKey)
      const resolved = coreRuntime.workRoute.resolveSessionKey({
        processSessionId: 'orca-mcp:123-deadbeef',
        callerMeta: { orcaAgentSessionId: 'chat-182-first', workspaceId: ws.id },
        rootKey,
      })
      assert.equal(resolved.sessionKey, 'orca-session:chat-182-first')
      await coreRuntime.workRoute.note({
        rootKey,
        sessionId: resolved.sessionKey,
        ticketKey: '182',
        action: 'report',
        source: 'reported',
        backend: 'github',
      })

      const readoutRes = (await coreRuntime.workRoute.read({
        rootKey,
        sessionId: 'orca-session:chat-182-first',
        detail: 'standard',
      })) as {
        ok: boolean
        readout?: {
          entries: Array<{ ticketKey: string; title: string; currentSession: boolean }>
          collisions?: unknown[]
        }
      }
      assert.equal(readoutRes.ok, true)
      const entries182 = (readoutRes.readout?.entries ?? []).filter((e) => e.ticketKey === '182')
      assert.equal(entries182.length, 1, 'Chat dispatch + MCP report must merge into exactly 1 WorkRoute session group')
      assert.equal(entries182[0]?.title, 'First chat ticket')
      assert.equal(entries182[0]?.currentSession, true)
      assert.equal(readoutRes.readout?.collisions, undefined)

      workRouteRuntime.dispose()
    } finally {
      await coreRuntime.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
