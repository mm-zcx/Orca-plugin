/**
 * plugins/flowdeck/src/__tests__/work-route.test.ts — 5-Source WorkRoute Fusion & M7 Hook Benchmark:
 *   - Observe-only `agent.tool.after` M7 purity: 200-iteration benchmark asserting avg < 5ms & P95 < 5ms,
 *     0 synchronous host/disk/panel calls, and dual normalization for `flowdeck_*` & legacy `deck_*`
 *   - 5-source correlation (JSONL ledger + host agents + hook + ticket worktree + CLI `agent list` / `worktree ps`)
 *   - `agent.resume` (`resumeTicket`) + unresumable tombstone marking
 *   - `pickMostUrgentRuntimeTarget` (`Gate > blocked > waiting > working`)
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, test } from 'node:test'

import { fileURLToPath } from 'node:url'

import { createChatRegistry } from '../chat-registry.ts'
import { loadFlowDeckCoreRuntime, type DeckWorkRouteEngine } from '../core-facade.ts'
import { createNavigationIntentController } from '../navigation-intent.ts'
import type { LocalOrcaWorkspace, OrchestrationSnapshotData, WorkRouteSnapshotData } from '../orca-types.ts'
import {
  createWorkRouteRuntime,
  normalizeHookToolName,
  pickMostUrgentRuntimeTarget,
  resolveWorkRouteHookWriteTool,
} from '../work-route-runtime.ts'
import type { WorkspaceSyncController } from '../workspace-sync.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function createFakeWorkRouteEngine(): {
  engine: DeckWorkRouteEngine
  boundCalls: Array<Record<string, unknown>>
  flushedCount: number
  setSnapshot: (snap: WorkRouteSnapshotData) => void
} {
  const boundCalls: Array<Record<string, unknown>> = []
  let flushedCount = 0
  let currentSnapshot: WorkRouteSnapshotData = {
    at: Date.now(),
    workspaceId: 'ws-1',
    workspaceName: 'repo',
    rootKey: 'repo',
    liveStatusAvailable: true,
    tickets: [],
    counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
    idleTerminals: [],
  }

  const engine = {
    note: async () => ({ ok: true }),
    recordDispatch: async () => ({ ok: true, recorded: true }),
    release: async () => ({ ok: true }),
    dismiss: async ({ ticketKey }: { ticketKey: string }) => ({ ok: true, ticketKey, dismissed: true }),
    releaseTicket: async ({ ticketKey }: { ticketKey: string }) => ({ ok: true, ticketKey, released: true, releasedCount: 1 }),
    markTerminalExited: () => true,
    read: async () => ({}),
    runningLabels: async () => [],
    resolveSessionKey: () => ({ sessionKey: 's', level: 1 as const, terminalId: null, workspaceId: null, paneKey: null, reason: 'ok' }),
    bindSession: () => 1,
    bind: (input: Record<string, unknown>) => {
      boundCalls.push(input)
      return true
    },
    bindReport: () => true,
    bindFromToolOutput: (input: Record<string, unknown>) => {
      boundCalls.push(input)
      return 1
    },
    flushBindings: async () => {
      flushedCount += 1
      return 1
    },
    observeAgents: () => {},
    agentEvent: () => {},
    syncWorkspaces: async () => {},
    removeWorkspace: () => {},
    touchDeck: () => {},
    liveAvailable: () => true,
    agentsOf: () => [],
    snapshot: async () => currentSnapshot,
    getTicketLiveBinding: async () => null,
    listIdleAgentTerminals: () => [],
    dispose: () => {},
  } as unknown as DeckWorkRouteEngine

  return {
    engine,
    boundCalls,
    get flushedCount() {
      return flushedCount
    },
    setSnapshot(snap: WorkRouteSnapshotData) {
      currentSnapshot = snap
    },
  }
}

function createFakeWorkspaceSync(workspaces: LocalOrcaWorkspace[], dataDir: string): WorkspaceSyncController {
  return {
    filePath: path.join(dataDir, 'host-workspace.json'),
    getSnapshot: () => ({ workspaces, focusedCwd: workspaces[0]?.path ?? null, changed: false }),
    refreshFromHost: async () => ({ workspaces, focusedCwd: workspaces[0]?.path ?? null, changed: false }),
    getWorkspaces: () => workspaces,
    getRemoteWorkspaces: () => [],
    findRemoteWorkspace: () => null,
    getFocusedRemoteWorkspace: () => null,
    getFocusedCwd: () => workspaces[0]?.path ?? null,
    getFocusedWorkspaceId: () => workspaces[0]?.id ?? null,
    resolveHostIdForWorkspace: () => 'local',
    resolveHostKindForWorkspace: () => 'local',
    notifyChanged: () => {},
    dispose: () => {},
  }
}

describe('work-route: M7 observe-only Hook normalization & 200-iteration < 5ms benchmark', () => {
  test('normalizes both flowdeck_* and legacy deck_* write tools and ignores read-only tools', () => {
    assert.equal(normalizeHookToolName('mcp__flowdeck__flowdeck_issue_report'), 'flowdeck_issue_report')
    assert.equal(normalizeHookToolName('mcp__mattpocock-deck__deck_issue_patch'), 'deck_issue_patch')
    assert.equal(resolveWorkRouteHookWriteTool('flowdeck_issue_report'), 'deck_issue_report')
    assert.equal(resolveWorkRouteHookWriteTool('mcp__flowdeck__flowdeck_issue_create'), 'deck_issue_create')
    assert.equal(resolveWorkRouteHookWriteTool('flowdeck_map_plan_create'), 'deck_map_plan_create')
    assert.equal(resolveWorkRouteHookWriteTool('flowdeck_map_link'), 'deck_map_link')
    assert.equal(resolveWorkRouteHookWriteTool('deck_issue_report'), 'deck_issue_report')
    assert.equal(resolveWorkRouteHookWriteTool('deck_issue_patch'), 'deck_issue_patch')
    assert.equal(resolveWorkRouteHookWriteTool('flowdeck_context'), null)
    assert.equal(resolveWorkRouteHookWriteTool('flowdeck_routing'), null)
  })

  test('200-iteration agent.tool.after benchmark: avg < 5ms, P95 < 5ms, 0 sync host/panel calls', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-hook-bench-'))
    try {
      const fakeEngine = createFakeWorkRouteEngine()
      let syncHostCalls = 0
      let syncPanelPosts = 0
      let inHookSyncStack = false

      const runtime = createWorkRouteRuntime({
        orca: {
          host: {
            has: () => {
              if (inHookSyncStack) syncHostCalls += 1
              return true
            },
            call: async () => {
              if (inHookSyncStack) syncHostCalls += 1
              return { ok: true }
            },
          },
          panels: {
            post: () => {
              if (inHookSyncStack) syncPanelPosts += 1
            },
          },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine: fakeEngine.engine,
        workspaceSync: createFakeWorkspaceSync(
          [{ id: 'ws-1', name: 'repo', path: tmpDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
          tmpDir,
        ),
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        hookDebounceMs: 50,
      })

      const tools = [
        'mcp__flowdeck__flowdeck_issue_report',
        'flowdeck_issue_create',
        'deck_issue_report',
        'mcp__mattpocock-deck__deck_issue_patch',
        'flowdeck_context',
      ]
      const durationsMs: number[] = []

      for (let i = 0; i < 200; i += 1) {
        const toolName = tools[i % tools.length]!
        const event = {
          toolName,
          input: { key: String(100 + i) },
          output: { key: String(100 + i), state: 'open' },
          terminalId: `term-${i % 4}`,
          workspaceId: 'ws-1',
          agent: 'claude',
        }
        inHookSyncStack = true
        const t0 = performance.now()
        const res = runtime.handleToolAfterHook(
          event as unknown as Parameters<typeof runtime.handleToolAfterHook>[0],
          (e) => ({ action: 'continue', event: e }) as unknown as ReturnType<typeof runtime.handleToolAfterHook>,
        )
        const elapsed = performance.now() - t0
        inHookSyncStack = false
        durationsMs.push(elapsed)
        assert.ok(res)
      }

      assert.equal(syncHostCalls, 0, 'hook must make ZERO synchronous host calls')
      assert.equal(syncPanelPosts, 0, 'hook must make ZERO synchronous panel posts')

      const sorted = [...durationsMs].sort((a, b) => a - b)
      const avgMs = durationsMs.reduce((s, v) => s + v, 0) / durationsMs.length
      const p95Ms = sorted[Math.floor(sorted.length * 0.95)]!
      // Emit metrics cleanly to test log for release/ticket verification
      console.log(`[bench] agent.tool.after 200x: avg=${avgMs.toFixed(4)}ms p95=${p95Ms.toFixed(4)}ms max=${sorted[sorted.length - 1]!.toFixed(4)}ms`)
      assert.ok(avgMs < 5, `avg ${avgMs.toFixed(4)}ms exceeded 5ms ceiling`)
      assert.ok(p95Ms < 5, `P95 ${p95Ms.toFixed(4)}ms exceeded 5ms ceiling`)

      // Wait for microtask drain and verify both flowdeck_* and deck_* write tools bound (4 out of every 5 = 160)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(fakeEngine.boundCalls.length, 160)
      runtime.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('work-route: 5-source fusion, agent.resume & urgency ranking', () => {
  test('fuses ChatRegistry, worktree ps linked PR/Issue, orchestrationRunId, and supports agent.resume + tombstones', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-wr-5src-'))
    try {
      const wsDir = path.join(tmpDir, 'ticket-118-worker')
      await fs.mkdir(wsDir, { recursive: true })
      const fakeEngine = createFakeWorkRouteEngine()
      fakeEngine.setSnapshot({
        at: Date.now(),
        workspaceId: 'ws-118',
        workspaceName: 'ticket-118-worker',
        rootKey: 'repo',
        liveStatusAvailable: true,
        tickets: [
          {
            ticketKey: '118',
            state: 'done',
            presence: 'exited',
            live: false,
            lastActivityAt: 1_000,
            title: 'S6 Runtime',
            workspaceIds: ['ws-118'],
            terminalIds: [],
            sessionLabels: [],
            sources: ['ledger'],
            correlated: true,
          },
          {
            ticketKey: '119',
            state: 'working',
            presence: 'live',
            live: true,
            lastActivityAt: 2_000,
            title: 'S7 Panel',
            workspaceIds: ['ws-118'],
            terminalIds: ['term-119'],
            sessionLabels: ['claude'],
            sources: ['ledger'],
            correlated: true,
          },
        ],
        counts: { blocked: 0, waiting: 0, working: 1, done: 1, stale: 0, activeSessions: 1, idleTerminals: 0 },
        idleTerminals: [],
      })

      const chatRegistry = createChatRegistry({ dataDir: tmpDir })
      chatRegistry.recordResumableSession({
        ticketKey: '118',
        sessionId: 'sess-118-exited',
        agent: 'claude',
        workspaceId: 'ws-118',
      })

      let resumeShouldFail = false
      const resumedPayloads: Array<Record<string, unknown>> = []
      const orchSnapshot: OrchestrationSnapshotData = {
        at: Date.now(),
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 0,
        runs: [
          {
            runId: 'run-42',
            objective: 'Wave 3',
            tasks: [{ id: 't1', title: '[#118] S6', status: 'in_progress', ticketKey: '118' }],
            workers: [],
            gates: [],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
          },
        ],
      }

      const runtime = createWorkRouteRuntime({
        orca: {
          host: {
            has: (m: string) => ['agents.list', 'agent.resume', 'terminal.focus', 'workspace.open'].includes(m),
            call: async (m: string, p?: Record<string, unknown>) => {
              if (m === 'agents.list') return { agents: [] }
              if (m === 'agent.resume') {
                if (resumeShouldFail) throw Object.assign(new Error('session expired'), { code: 'action_failed' })
                resumedPayloads.push(p ?? {})
                return { terminalId: 'term-resumed-118' }
              }
              if (m === 'terminal.focus') return { focused: true }
              return { ok: true }
            },
          },
          panels: { post: () => {} },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine: fakeEngine.engine,
        workspaceSync: createFakeWorkspaceSync(
          [{ id: 'ws-118', name: 'ticket-118-worker', path: wsDir, branch: 'ticket-118-worker', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
          tmpDir,
        ),
        chatRegistry,
        cliPollEnabled: true,
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            if (args[0] === 'agent' && args[1] === 'list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    agents: [
                      {
                        kind: 'chat',
                        hostId: 'local',
                        worktreeId: `repo::${wsDir}`,
                        workspacePath: wsDir,
                        workspace: 'ticket-118-worker',
                        orcaSessionId: 'chat-sid-120',
                        title: '#120 Live Chat',
                        agent: 'codex',
                        state: 'working',
                      },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'worktree' && args[1] === 'ps') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    worktrees: [
                      {
                        worktreeId: 'ws-118',
                        displayName: 'ticket-118-worker',
                        branch: 'ticket-118-worker',
                        path: wsDir,
                        linkedPR: { number: 201, url: 'https://github.com/mm-zcx/Orca-plugin/pull/201' },
                        linkedIssue: { number: 118, url: 'https://github.com/mm-zcx/Orca-plugin/issues/118' },
                      },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
        getOrchestrationSnapshot: () => orchSnapshot,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
      })

      await runtime.syncCliSources()
      const snap = await runtime.getSnapshot(wsDir)

      const t118 = snap.tickets.find((t) => t.ticketKey === '118')
      assert.ok(t118)
      assert.equal(t118.resumable, true)
      assert.equal(t118.linkedPR?.label, 'PR #201')
      assert.equal(t118.linkedIssue?.label, '#118')
      assert.equal(t118.orchestrationRunId, 'run-42')

      // Live Chat from CLI 5th source correlated as ticket #120
      const t120 = snap.tickets.find((t) => t.ticketKey === '120')
      assert.ok(t120)
      assert.equal(t120.sessionKind, 'chat')
      assert.match(t120.chatRef ?? '', /^chat_[0-9a-f]{12}$/)

      // Active working tickets in workspace for Q2=A collision escalation
      const working = await runtime.getActiveWorkingTicketsInWorkspace('ws-118')
      assert.ok(working.includes('119'))
      assert.ok(working.includes('120'))

      // agent.resume succeeds
      const resumed = await runtime.resumeTicket({ ticketKey: '118' })
      assert.equal(resumed.ok, true)
      assert.equal(resumed.status, 'resumed')
      assert.equal(resumed.terminalId, 'term-resumed-118')
      assert.equal(resumedPayloads[0]?.sessionId, 'sess-118-exited')

      // agent.resume failure tombstones the session permanently
      resumeShouldFail = true
      const failed = await runtime.resumeTicket({ ticketKey: '118' })
      assert.equal(failed.ok, false)
      assert.equal(failed.status, 'unresumable')
      assert.equal(chatRegistry.getResumableSession('118'), null)

      runtime.dispose()
      await chatRegistry.flushPersistence()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('pickMostUrgentRuntimeTarget prioritizes Pending Gate > blocked > waiting > working', () => {
    const snap: WorkRouteSnapshotData = {
      at: Date.now(),
      workspaceId: 'ws-1',
      workspaceName: 'repo',
      rootKey: 'repo',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey: '10',
          state: 'working',
          presence: 'live',
          live: true,
          lastActivityAt: 100,
          workspaceIds: ['ws-1'],
          terminalIds: ['term-10'],
          sessionLabels: [],
          sources: [],
          correlated: true,
        },
        {
          ticketKey: '11',
          state: 'blocked',
          presence: 'live',
          live: true,
          lastActivityAt: 90,
          workspaceIds: ['ws-1'],
          terminalIds: ['term-11'],
          sessionLabels: [],
          sources: [],
          correlated: true,
        },
      ],
      counts: { blocked: 1, waiting: 0, working: 1, done: 0, stale: 0, activeSessions: 2, idleTerminals: 0 },
      idleTerminals: [],
    }

    const withGate: OrchestrationSnapshotData = {
      at: Date.now(),
      available: true,
      totalActiveWorkers: 1,
      totalPendingGates: 1,
      runs: [
        {
          runId: 'run-1',
          objective: 'Ship',
          coordinatorWorkspaceId: 'ws-1',
          tasks: [{ id: 'task-1', title: '[#99] Gate Task', status: 'in_progress', ticketKey: '99' }],
          workers: [],
          gates: [{ id: 'gate-1', taskId: 'task-1', runId: 'run-1', status: 'pending', question: 'Approve?' }],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
        },
      ],
    }

    const t1 = pickMostUrgentRuntimeTarget(snap, withGate, 'ws-1')
    assert.equal(t1?.kind, 'gate')
    assert.equal(t1?.kind === 'gate' ? t1.gateId : '', 'gate-1')

    const t2 = pickMostUrgentRuntimeTarget(snap, null, 'ws-1')
    assert.equal(t2?.kind, 'terminal')
    assert.equal(t2?.kind === 'terminal' ? t2.ticketKey : '', '11')

    // Ensure NavigationIntentController integrates cleanly with workroute#gates
    const nav = createNavigationIntentController({
      orca: { panels: { post: () => {} } as unknown as Parameters<typeof createNavigationIntentController>[0]['orca']['panels'] },
      onHintChange: () => {},
    })
    const intent = nav.openTargetOrConsumePending('workroute#gates')
    assert.equal(intent.view, 'workroute#gates')
    nav.dispose()
  })

  test('strictly filters CLI live Chats by target snapshot scope and attaches scope + orchestration on push', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-wr-scope-'))
    try {
      const wsADir = path.join(tmpDir, 'repo-a')
      const wsAWtDir = path.join(tmpDir, 'repo-a-wt')
      const wsBDir = path.join(tmpDir, 'repo-b')
      await Promise.all([
        fs.mkdir(wsADir, { recursive: true }),
        fs.mkdir(wsAWtDir, { recursive: true }),
        fs.mkdir(wsBDir, { recursive: true }),
      ])

      const workspaces: LocalOrcaWorkspace[] = [
        { id: 'ws-a', name: 'repo-a', path: wsADir, branch: 'main', kind: 'worktree', projectId: 'proj-a', hostId: 'local' },
        { id: 'ws-a-wt', name: 'ticket-202-sib', path: wsAWtDir, branch: 'ticket-202-sib', kind: 'worktree', projectId: 'proj-a', hostId: 'local' },
        { id: 'ws-b', name: 'repo-b', path: wsBDir, branch: 'main', kind: 'worktree', projectId: 'proj-b', hostId: 'local' },
      ]

      const engine = {
        ...createFakeWorkRouteEngine().engine,
        snapshot: async (input: { cwd?: string | null; focusedWorkspaceId?: string | null }): Promise<WorkRouteSnapshotData> => {
          const isB = input.focusedWorkspaceId === 'ws-b' || input.cwd === wsBDir
          return {
            at: 10_000,
            workspaceId: isB ? 'ws-b' : 'ws-a',
            workspaceName: isB ? 'repo-b' : 'repo-a',
            rootKey: isB ? 'root-b' : 'root-a',
            liveStatusAvailable: true,
            tickets: isB
              ? []
              : [
                  {
                    ticketKey: '10',
                    state: 'done',
                    presence: 'exited',
                    live: false,
                    lastActivityAt: 1_000,
                    title: 'Repo A ticket #10',
                    workspaceIds: ['ws-a'],
                    terminalIds: [],
                    sessionLabels: [],
                    sources: ['ledger'],
                    correlated: true,
                  },
                ],
            counts: { blocked: 0, waiting: 0, working: 0, done: isB ? 0 : 1, stale: 0, activeSessions: 0, idleTerminals: 0 },
            idleTerminals: [],
          }
        },
      } as unknown as DeckWorkRouteEngine

      const chatRegistry = createChatRegistry({ dataDir: tmpDir })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-a-201',
        title: '#201 Repo A chat',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws-a',
        ticketKey: '201',
        updatedAt: 5_000,
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-a-wt-202',
        title: '#202 Repo A sibling worktree chat',
        agent: 'codex',
        state: 'waiting',
        workspaceId: 'ws-a-wt',
        ticketKey: '202',
        updatedAt: 5_100,
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-b-203',
        title: '#203 Repo B chat (must not leak into A)',
        agent: 'claude',
        state: 'blocked',
        workspaceId: 'ws-b',
        ticketKey: '203',
        updatedAt: 5_200,
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-b-10',
        title: '#10 Repo B chat colliding ticketKey',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws-b',
        ticketKey: '10',
        updatedAt: 5_300,
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-unscoped-204',
        title: '#204 Unscoped chat',
        agent: 'claude',
        state: 'working',
        workspaceId: '',
        ticketKey: '204',
        updatedAt: 5_400,
      })

      const posted: Array<{ event: string; payload: unknown }> = []
      let currentOrch: OrchestrationSnapshotData | null = null

      const runtime = createWorkRouteRuntime({
        orca: {
          host: { has: () => false, call: async () => ({}) },
          panels: {
            post: (event: string, payload: unknown) => {
              posted.push({ event, payload })
            },
          },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine,
        workspaceSync: createFakeWorkspaceSync(workspaces, tmpDir),
        chatRegistry,
        getOrchestrationSnapshot: () => currentOrch,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        statusDebounceMs: 5,
      })

      const snapA = await runtime.getSnapshot(wsADir)
      const keysA = snapA.tickets.map((t) => t.ticketKey).sort()
      assert.deepEqual(keysA, ['10', '201', '202'], 'Repo A snapshot must include only same-project Chats and exclude Repo B / unscoped Chats')
      const ticket10A = snapA.tickets.find((t) => t.ticketKey === '10')
      assert.equal(ticket10A?.live, false, 'Repo B Chat for #10 must not hijack Repo A #10')
      assert.equal(ticket10A?.chatRef, undefined)

      const snapB = await runtime.getSnapshot(wsBDir)
      const keysB = snapB.tickets.map((t) => t.ticketKey).sort()
      assert.deepEqual(keysB, ['10', '203'], 'Repo B snapshot must include only Repo B Chats')

      // Push with null orchestration omits `orchestration` and attaches `scope`
      runtime.notifyOrchestrationChanged()
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(posted.length, 1)
      assert.equal(posted[0]!.event, 'flowdeck.workroute.changed')
      const firstPayload = posted[0]!.payload as WorkRouteSnapshotData
      assert.deepEqual(firstPayload.scope, { cwd: wsADir, workspaceId: 'ws-a' })
      assert.equal('orchestration' in firstPayload, false)

      // Push with cached orchestration includes both `scope` and `orchestration` (with monotonic `at`)
      currentOrch = {
        at: 20_000,
        available: true,
        totalActiveWorkers: 1,
        totalPendingGates: 1,
        runs: [
          {
            runId: 'run-cli-1',
            objective: 'CLI Run',
            tasks: [],
            workers: [
              { dispatchId: 'd1', taskId: 't1', ticketKey: '201', runId: 'run-cli-1', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: true },
            ],
            gates: [
              { id: 'g1', taskId: 't1', runId: 'run-cli-1', status: 'pending', question: 'Proceed?' },
            ],
            counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
          },
        ],
      }
      runtime.notifyOrchestrationChanged()
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(posted.length, 2)
      const secondPayload = posted[1]!.payload as WorkRouteSnapshotData
      assert.deepEqual(secondPayload.scope, { cwd: wsADir, workspaceId: 'ws-a' })
      assert.equal(secondPayload.orchestration?.at, 20_000)
      assert.equal(secondPayload.orchestration?.totalPendingGates, 1)

      runtime.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('work-route: W3-2 Chat Session canonical sessionKey, title merge & Q2=A immediacy', () => {
  test('Chat dispatch + flowdeck_issue_report from same orcaSessionId merge into 1 session group with real title; defensive prefixes & Terminal regression hold', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w3-2-wr-'))
    const dataDir = path.join(tmpDir, 'data')
    const wsDir = path.join(tmpDir, 'repo')
    await Promise.all([fs.mkdir(dataDir, { recursive: true }), fs.mkdir(wsDir, { recursive: true })])

    const runtime = await loadFlowDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '1.1.2',
      disableIpc: true,
      stderrWrite: () => undefined,
    })

    try {
      await runtime.workRoute.syncWorkspaces([
        { id: 'ws-1', name: 'repo', path: wsDir, branch: 'main', projectId: 'proj-1', hostId: 'local', kind: 'worktree' },
      ])
      const rootKey = (await runtime.workRoute.snapshot({ cwd: wsDir, focusedWorkspaceId: 'ws-1' })).rootKey
      assert.ok(rootKey)
      const wrDir = path.join(dataDir, 'work-route')
      const baseAt = Date.now() - 5_000

      // 1) Chat Session dispatch with explicit orcaSessionId (no terminalId)
      const chatDispatch = await runtime.workRoute.recordDispatch({
        cwd: wsDir,
        workspaceId: 'ws-1',
        orcaSessionId: 'orca_session_id:sid-chat-182',
        ticketKey: '182',
        agent: 'claude',
        title: '统一 Chat Session 派发会话键',
        action: 'dispatch',
        at: baseAt,
      })
      assert.equal(chatDispatch.ok, true)
      assert.equal(chatDispatch.recorded, true)

      // 2) MCP flowdeck_issue_report from the same ORCA_AGENT_SESSION_ID (without title)
      const resolved = runtime.workRoute.resolveSessionKey({
        processSessionId: 'orca-mcp:999-abcd1234',
        callerMeta: { orcaAgentSessionId: 'sid-chat-182', workspaceId: 'ws-1' },
        rootKey,
      })
      assert.equal(resolved.sessionKey, 'orca-session:sid-chat-182')
      assert.equal(resolved.level, 1)

      const noteRes = await runtime.workRoute.note({
        rootKey,
        sessionId: resolved.sessionKey,
        ticketKey: '182',
        action: 'report',
        source: 'reported',
        backend: 'github',
      })
      assert.equal(noteRes.ok, true)

      // Readout must contain EXACTLY 1 group (no ghost orca-term:, no self-collision) with real title
      const readRes = (await runtime.workRoute.read({
        rootKey,
        sessionId: 'orca-session:sid-chat-182',
        detail: 'standard',
      })) as {
        ok: boolean
        readout?: { total: number; entries: Array<{ ticketKey: string; title: string; currentSession: boolean }>; collisions?: unknown[] }
      }
      assert.equal(readRes.ok, true)
      assert.equal(readRes.readout?.total, 1)
      assert.equal(readRes.readout?.entries.length, 1)
      assert.equal(readRes.readout?.entries[0]?.ticketKey, '182')
      assert.equal(readRes.readout?.entries[0]?.title, '统一 Chat Session 派发会话键')
      assert.equal(readRes.readout?.entries[0]?.currentSession, true)
      assert.equal(readRes.readout?.collisions, undefined)

      // Snapshot must have 1 ticket with empty terminalIds and real title
      const snapAfterChat = await runtime.workRoute.snapshot({ rootKey, focusedWorkspaceId: 'ws-1' })
      const t182 = snapAfterChat.tickets.filter((t) => t.ticketKey === '182')
      assert.equal(t182.length, 1)
      assert.equal(t182[0]?.title, '统一 Chat Session 派发会话键')
      assert.deepEqual(t182[0]?.terminalIds, [])

      // 3) Defensive prefix recognition on terminalId (`orca-session:` & `chat:`)
      const def1 = await runtime.workRoute.recordDispatch({
        rootKey,
        cwd: wsDir,
        workspaceId: 'ws-1',
        terminalId: 'orca-session:sid-def-1',
        ticketKey: '201',
        title: 'Defensive orca-session prefix',
        action: 'dispatch',
        at: baseAt + 1_000,
      })
      const def2 = await runtime.workRoute.recordDispatch({
        rootKey,
        cwd: wsDir,
        workspaceId: 'ws-1',
        terminalId: 'chat:sid-def-2',
        ticketKey: '202',
        title: 'Defensive chat prefix',
        action: 'dispatch',
        at: baseAt + 2_000,
      })
      assert.equal(def1.recorded, true)
      assert.equal(def2.recorded, true)

      // 4) Terminal Session dispatch regression: MUST keep `orca-term:<terminalId>`
      const termDispatch = await runtime.workRoute.recordDispatch({
        rootKey,
        cwd: wsDir,
        workspaceId: 'ws-1',
        terminalId: 'term-reg-9',
        ticketKey: '189',
        agent: 'codex',
        title: 'Terminal regression ticket',
        action: 'dispatch',
        at: baseAt + 3_000,
      })
      assert.equal(termDispatch.ok, true)
      assert.equal(termDispatch.recorded, true)

      const snapAll = await runtime.workRoute.snapshot({ rootKey, focusedWorkspaceId: 'ws-1' })
      const t201 = snapAll.tickets.find((t) => t.ticketKey === '201')
      const t202 = snapAll.tickets.find((t) => t.ticketKey === '202')
      const t189 = snapAll.tickets.find((t) => t.ticketKey === '189')
      assert.deepEqual(t201?.terminalIds, [])
      assert.deepEqual(t202?.terminalIds, [])
      assert.deepEqual(t189?.terminalIds, ['term-reg-9'])
      assert.equal(t189?.title, 'Terminal regression ticket')

      // Inspect persisted JSONL v4 ledger: canonical sessionKeys and ZERO leaked `orcaSessionId` field
      const files = (await fs.readdir(wrDir)).filter((f) => f.endsWith('.jsonl'))
      assert.equal(files.length, 1)
      const lines = (await fs.readFile(path.join(wrDir, files[0]!), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>)

      const t182Lines = lines.filter((r) => r.ticketKey === '182')
      assert.equal(t182Lines.length, 2)
      for (const line of t182Lines) {
        assert.equal(line.sessionKey, 'orca-session:sid-chat-182')
        assert.equal('terminalId' in line, false)
        assert.equal('orcaSessionId' in line, false)
      }
      assert.equal(t182Lines[1]?.title, '统一 Chat Session 派发会话键')

      const t201Line = lines.find((r) => r.ticketKey === '201')
      const t202Line = lines.find((r) => r.ticketKey === '202')
      const t189Line = lines.find((r) => r.ticketKey === '189')
      assert.equal(t201Line?.sessionKey, 'orca-session:sid-def-1')
      assert.equal('terminalId' in (t201Line ?? {}), false)
      assert.equal(t202Line?.sessionKey, 'orca-session:sid-def-2')
      assert.equal('terminalId' in (t202Line ?? {}), false)
      assert.equal(t189Line?.sessionKey, 'orca-term:term-reg-9')
      assert.equal(t189Line?.terminalId, 'term-reg-9')

      // Dispatch has hasWork=true (so releaseTicket blocks), then dismiss + re-report must NOT resurrect prior title
      const blockedRelease = await runtime.workRoute.releaseTicket({ rootKey, focusedWorkspaceId: 'ws-1', ticketKey: '182' })
      assert.equal(blockedRelease.blocked, 'has-work')
      await runtime.workRoute.dismiss({ rootKey, focusedWorkspaceId: 'ws-1', ticketKey: '182' })
      await runtime.workRoute.note({
        rootKey,
        sessionId: 'orca-session:sid-chat-182',
        ticketKey: '182',
        action: 'report',
        source: 'reported',
        backend: 'github',
      })
      const readAfterReset = (await runtime.workRoute.read({
        rootKey,
        sessionId: 'orca-session:sid-chat-182',
        detail: 'standard',
      })) as {
        ok: boolean
        readout?: { entries: Array<{ ticketKey: string; title: string }> }
      }
      const reset182 = readAfterReset.readout?.entries.find((e) => e.ticketKey === '182')
      assert.equal(reset182?.title, '')
    } finally {
      await runtime.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('getActiveWorkingTicketsInWorkspace immediately includes freshly registered working Chat even if snapshot throws', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w3-2-active-'))
    try {
      const wsADir = path.join(tmpDir, 'repo-a')
      const wsBDir = path.join(tmpDir, 'repo-b')
      await Promise.all([fs.mkdir(wsADir, { recursive: true }), fs.mkdir(wsBDir, { recursive: true })])

      const workspaces: LocalOrcaWorkspace[] = [
        { id: 'ws-a', name: 'repo-a', path: wsADir, branch: 'main', kind: 'worktree', projectId: 'proj-a', hostId: 'local' },
        { id: 'ws-b', name: 'repo-b', path: wsBDir, branch: 'main', kind: 'worktree', projectId: 'proj-b', hostId: 'local' },
      ]
      const chatRegistry = createChatRegistry({ dataDir: tmpDir })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-fresh-a',
        title: '#182 Fresh chat',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws-a',
        ticketKey: '182',
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-done-a',
        title: '#180 Done chat',
        agent: 'claude',
        state: 'done',
        workspaceId: 'ws-a',
        ticketKey: '180',
      })
      chatRegistry.registerChat({
        orcaSessionId: 'sid-other-b',
        title: '#199 Other ws chat',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws-b',
        ticketKey: '199',
      })

      const failingEngine = {
        ...createFakeWorkRouteEngine().engine,
        snapshot: async () => {
          throw new Error('snapshot unavailable')
        },
      } as unknown as DeckWorkRouteEngine

      const runtime = createWorkRouteRuntime({
        orca: {
          host: { has: () => false, call: async () => ({}) },
          panels: { post: () => {} },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine: failingEngine,
        workspaceSync: createFakeWorkspaceSync(workspaces, tmpDir),
        chatRegistry,
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
      })

      const activeA = await runtime.getActiveWorkingTicketsInWorkspace('ws-a')
      assert.deepEqual(activeA, ['182'])
      const activeB = await runtime.getActiveWorkingTicketsInWorkspace('ws-b')
      assert.deepEqual(activeB, ['199'])

      runtime.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
