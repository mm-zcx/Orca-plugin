/**
 * plugins/flowdeck/src/__tests__/coordinator-attention-w2-5.test.ts
 *
 * W2-5 (#178) plugin-side verification:
 *   1. computeOrchestrationSignature detects coordinatorFailover & coordinatorPinned transitions.
 *   2. orchestration updates getCachedSnapshot() immediately upon failover & pin mutations
 *      BEFORE onCoordinatorFailoverChanged fires (including W2-6 quota pinned_blocked path).
 *   3. computeWorkRouteUrgencyCounts & computeStatusBarTarget / formatStatusBarItems count the
 *      4 attention states, ignore active/succeeded/legacy/pending-coordinator:*, and elevate to P0a.
 *   4. formatCoordinatorFailoverAttentionNotification includes 「运行态」 for all 3 kinds.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createChatRegistry } from '../chat-registry.ts'
import { formatCoordinatorFailoverAttentionNotification } from '../notifications.ts'
import type { ExecFileRunner } from '../orca-compat/cli-transport.ts'
import type {
  CoordinatorFailoverSummary,
  FlowDeckConfigV1,
  LocalOrcaWorkspace,
  OrchestrationSnapshotData,
} from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import { writePlanRunJson } from '../routing/brief-builder.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import {
  computeStatusBarTarget,
  formatStatusBarItems,
} from '../status-bar.ts'
import {
  computeWorkRouteUrgencyCounts,
  isCoordinatorFailoverAttentionState,
} from '../work-route-urgency.ts'
import { computeOrchestrationSignature } from '../worker.ts'

const BASE_NOW_MS = 1_766_480_000_000

function makeSnap(
  failover?: CoordinatorFailoverSummary,
  pinned = false,
): OrchestrationSnapshotData {
  return {
    at: BASE_NOW_MS,
    available: true,
    totalActiveWorkers: 0,
    totalPendingGates: 0,
    runs: [
      {
        runId: 'run-w2-5',
        objective: 'W2-5 Test',
        coordinatorAgent: 'claude',
        coordinatorGeneration: 1,
        coordinatorPinned: pinned,
        ...(failover ? { coordinatorFailover: failover } : {}),
        tasks: [],
        workers: [],
        gates: [],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
      },
    ],
  }
}

function makeConfig(): FlowDeckConfigV1 {
  const base = createDefaultFlowDeckConfigV1()
  return {
    ...base,
    modules: { ...base.modules, smartRouting: true },
    dispatch: { ...base.dispatch, agent: 'claude', model: 'auto', effort: 'auto', launchSurface: 'chat' },
    routing: {
      ...base.routing,
      tracks: {
        ...base.routing.tracks,
        balanced: {
          agent: 'claude',
          model: 'claude-opus-4-7',
          effort: 'high',
          workspaceIsolation: 'current',
          fallbacks: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }],
        },
      },
    },
  }
}

describe('W2-5 (#178): coordinator attention snapshot freshness, urgency, status bar & notifications', () => {
  it('computeOrchestrationSignature detects coordinatorFailover field changes and coordinatorPinned toggles', () => {
    const baseSig = computeOrchestrationSignature(
      makeSnap({ state: 'active', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }),
    )
    const uncertainSig = computeOrchestrationSignature(
      makeSnap({ state: 'uncertain_attention', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false, reasonCode: 'unconfirmed' }),
    )
    const genSig = computeOrchestrationSignature(
      makeSnap({ state: 'succeeded', generation: 2, coordinatorAgent: 'antigravity', hopIndex: 1, pinned: false, reasonCode: '1308' }),
    )
    const resendSig = computeOrchestrationSignature(
      makeSnap({ state: 'successor_start_failed', generation: 2, coordinatorAgent: 'antigravity', hopIndex: 1, pinned: false, reasonCode: 'successor_start_failed', resendCount: 2 }),
    )
    const pinnedSig = computeOrchestrationSignature(
      makeSnap({ state: 'active', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: true }, true),
    )
    const runPinnedOnlySig = computeOrchestrationSignature(
      makeSnap({ state: 'active', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }, true),
    )

    assert.notEqual(baseSig, uncertainSig)
    assert.notEqual(uncertainSig, genSig)
    assert.notEqual(genSig, resendSig)
    assert.notEqual(baseSig, pinnedSig)
    assert.notEqual(baseSig, runPinnedOnlySig)
  })

  it('orchestration updates getCachedSnapshot() immediately before onCoordinatorFailoverChanged fires on failover, pin, and quota pinned_blocked', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-5-data-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-5-ws-'))
    try {
      let clock = BASE_NOW_MS
      const now = () => {
        clock += 10
        return clock
      }
      const planId = 'plan-w2-5'
      const runId = 'run-w2-5-live'
      const sessionId = 'sess-w2-5-coord'
      const planDir = path.join(tmpData, 'plans', planId)
      await fs.mkdir(planDir, { recursive: true })
      await writePlanRunJson(planDir, {
        schemaVersion: 1,
        planId,
        runId,
        coordinatorSessionId: sessionId,
        coordinatorChatRef: 'chat_w2_5',
        coordinatorAgent: 'claude',
        hopIndex: 0,
        generation: 1,
        integrationBranch: 'integrate/w2-5',
        baseCommit: '0123456789abcdef0123456789abcdef01234567',
        decisionTaskTitle: '等待裁决',
        pinned: false,
        pinnedAgent: null,
        startedAt: new Date(BASE_NOW_MS).toISOString(),
      })

      const workspace: LocalOrcaWorkspace = {
        id: 'ws-w2-5',
        name: 'Orca-plugin',
        path: tmpWs,
        branch: 'main',
        kind: 'folder',
        projectId: 'proj-w2-5',
        hostId: 'local',
      }
      const chatRegistry = createChatRegistry({ dataDir: tmpData })
      const reg = chatRegistry.registerChat({
        orcaSessionId: sessionId,
        title: '编排: W2-5',
        agent: 'claude',
        state: 'done',
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        runId,
        updatedAt: BASE_NOW_MS,
      })
      chatRegistry.bindChatToRun(reg.chatRef, runId)

      const execFile: ExecFileRunner = async (_file, args) => {
        if (args[0] === 'orchestration' && args[1] === 'run-list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { runs: [{ id: runId, objective: 'W2-5 Live', updated_at: new Date(now()).toISOString() }] },
            }),
            stderr: '',
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'run-show') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                run: {
                  id: runId,
                  objective: 'W2-5 Live',
                  coordinator_handle: null,
                  created_at: new Date(BASE_NOW_MS).toISOString(),
                  updated_at: new Date(now()).toISOString(),
                },
              },
            }),
            stderr: '',
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'task-list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { tasks: [{ id: 'task-1', title: '[#178] attention', status: 'in_progress' }] },
            }),
            stderr: '',
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'worker-list') {
          return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
        }
        if (args[0] === 'orchestration' && args[1] === 'gate-list') {
          return { stdout: JSON.stringify({ ok: true, result: { gates: [] } }), stderr: '' }
        }
        return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
      }

      const observed: Array<{ at: number; state?: string; pinned?: boolean; cfPinned?: boolean }> = []
      let serviceRef: ReturnType<typeof createOrchestrationService> | null = null
      serviceRef = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [workspace],
        getFocusedCwd: () => tmpWs,
        chatRegistry,
        getConfig: async () => makeConfig(),
        cooldownStore: createCooldownStore({ dataDir: tmpData, now }),
        cliDeps: { execFile },
        now,
        onCoordinatorFailoverChanged: (changedRunId) => {
          assert.equal(changedRunId, runId)
          const cached = serviceRef!.getCachedSnapshot()
          const run = cached?.runs.find((r) => r.runId === runId)
          observed.push({
            at: cached?.at ?? 0,
            state: run?.coordinatorFailover?.state,
            pinned: run?.coordinatorPinned,
            cfPinned: run?.coordinatorFailover?.pinned,
          })
        },
      })

      const initialSnap = await serviceRef.snapshot({ forceRefresh: true })
      const initialAt = initialSnap.at

      // 1. uncertain_attention updates cachedSnapshot before callback
      const uncRes = await serviceRef.handleCoordinatorUncertainOutcome({
        paneKey: `structured-agent-session-${sessionId}:pane1`,
        sessionId,
        mainAgent: { state: 'settled', outcome: 'unconfirmed' },
      })
      assert.equal(uncRes.action, 'notify_uncertain')
      assert.equal(observed[0]?.state, 'uncertain_attention')
      assert.ok(observed[0]!.at > initialAt, 'cachedSnapshot.at must advance strictly')

      // 2. pin_coordinator_engine updates cachedSnapshot.coordinatorPinned before callback
      const pinRes = await serviceRef.steer({ runId, kind: 'pin_coordinator_engine', pinned: true })
      assert.equal(pinRes.ok, true)
      assert.equal(observed[1]?.pinned, true)
      assert.equal(observed[1]?.cfPinned, true)
      assert.ok(observed[1]!.at > observed[0]!.at, 'cachedSnapshot.at must advance strictly on pin')

      // 3. W2-6 quota handover while pinned updates cachedSnapshot to pinned_blocked before callback
      const quotaRes = await serviceRef.handleQuotaUsageHandoff({
        runId,
        percentage: 85,
        resetsAtMs: now() + 3_600_000,
      })
      assert.equal(quotaRes.action, 'pinned_blocked')
      assert.equal(observed[2]?.state, 'pinned_blocked')
      assert.equal(observed[2]?.pinned, true)
      assert.ok(observed[2]!.at > observed[1]!.at, 'cachedSnapshot.at must advance strictly on quota pinned_blocked')

      // 4. Unpinning from pinned_blocked clears state back to active immediately in cachedSnapshot
      const unpinRes = await serviceRef.steer({ runId, kind: 'pin_coordinator_engine', pinned: false })
      assert.equal(unpinRes.ok, true)
      assert.equal(observed[3]?.state, 'active')
      assert.equal(observed[3]?.pinned, false)
      assert.equal(observed[3]?.cfPinned, false)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('computeWorkRouteUrgencyCounts & status-bar count only the 4 attention states and route to P0a workroute#gates', () => {
    assert.equal(isCoordinatorFailoverAttentionState('uncertain_attention'), true)
    assert.equal(isCoordinatorFailoverAttentionState('chain_exhausted'), true)
    assert.equal(isCoordinatorFailoverAttentionState('pinned_blocked'), true)
    assert.equal(isCoordinatorFailoverAttentionState('successor_start_failed'), true)
    assert.equal(isCoordinatorFailoverAttentionState('active'), false)
    assert.equal(isCoordinatorFailoverAttentionState('succeeded'), false)
    assert.equal(isCoordinatorFailoverAttentionState(null), false)
    assert.equal(isCoordinatorFailoverAttentionState(undefined), false)

    const orch: OrchestrationSnapshotData = {
      at: BASE_NOW_MS,
      available: true,
      totalActiveWorkers: 0,
      totalPendingGates: 0,
      runs: [
        makeSnap({ state: 'uncertain_attention', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }).runs[0]!,
        { ...makeSnap({ state: 'chain_exhausted', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }).runs[0]!, runId: 'r-ex' },
        { ...makeSnap({ state: 'pinned_blocked', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: true }).runs[0]!, runId: 'r-pin' },
        { ...makeSnap({ state: 'successor_start_failed', generation: 2, coordinatorAgent: 'antigravity', hopIndex: 1, pinned: false }).runs[0]!, runId: 'r-ssf' },
        { ...makeSnap({ state: 'active', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }).runs[0]!, runId: 'r-act' },
        { ...makeSnap({ state: 'succeeded', generation: 2, coordinatorAgent: 'antigravity', hopIndex: 1, pinned: false }).runs[0]!, runId: 'r-ok' },
        { ...makeSnap({ state: 'chain_exhausted', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }).runs[0]!, runId: 'r-leg', legacy: true },
        { ...makeSnap({ state: 'uncertain_attention', generation: 1, coordinatorAgent: 'claude', hopIndex: 0, pinned: false }).runs[0]!, runId: 'pending-coordinator:abc' },
      ],
    }

    const urgency = computeWorkRouteUrgencyCounts({ tickets: [] }, orch)
    assert.deepEqual(urgency, {
      pendingGates: 0,
      coordinatorAttention: 4,
      blocked: 0,
      waiting: 0,
      working: 0,
      totalAttention: 4,
      totalActive: 4,
    })

    const target = computeStatusBarTarget({
      hasWorkspace: true,
      orchestration: orch,
      smartRoutingEffective: true,
      activeCooldownCount: 2,
    })
    assert.equal(target.priority, 'P0a')
    assert.equal(target.view, 'workroute#gates')

    const [zhWork] = formatStatusBarItems(
      { cwd: '/tmp/ws', workspaceName: 'ws', backendId: 'github', ready: 1, bugs: 0, diagnostics: 0, checksPassed: 1, checksTotal: 1 },
      'zh',
      { orchestration: orch, smartRoutingEffective: true, activeCooldownCount: 2 },
    )
    assert.equal(zhWork!.priority, 'P0a')
    assert.equal(zhWork!.targetView, 'workroute#gates')
    assert.ok(zhWork!.text.includes('协调者待处理(4)'))
    assert.ok(zhWork!.text.includes('2冷却'))
    assert.ok(zhWork!.tooltip.includes('协调者待处理 4'))

    const [enWork] = formatStatusBarItems(
      { cwd: '/tmp/ws', workspaceName: 'ws', backendId: 'github', ready: 1, bugs: 0, diagnostics: 0, checksPassed: 1, checksTotal: 1 },
      'en',
      { orchestration: orch, smartRoutingEffective: true, activeCooldownCount: 0 },
    )
    assert.equal(enWork!.priority, 'P0a')
    assert.ok(enWork!.text.includes('4 coord attention'))
    assert.ok(enWork!.tooltip.includes('Coordinator attention 4'))

    // When coordinatorAttention === 0, cooldowns stay at P0b untouched
    const cooledTarget = computeStatusBarTarget({
      hasWorkspace: true,
      orchestration: makeSnap({ state: 'succeeded', generation: 2, coordinatorAgent: 'antigravity', hopIndex: 1, pinned: false }),
      smartRoutingEffective: true,
      activeCooldownCount: 1,
    })
    assert.equal(cooledTarget.priority, 'P0b')
    assert.equal(cooledTarget.view, 'routing#cooldowns')
  })

  it('formatCoordinatorFailoverAttentionNotification names 「运行态」 for all 3 kinds', () => {
    for (const kind of ['uncertain', 'pinned_blocked', 'chain_exhausted'] as const) {
      const msg = formatCoordinatorFailoverAttentionNotification({
        kind,
        agent: 'claude',
        reasonCode: '1308',
        objective: 'Wave 2',
      })
      assert.ok(msg.body.includes('「运行态」'), `${kind} notification body must include 「运行态」, got: ${msg.body}`)
    }
  })
})
