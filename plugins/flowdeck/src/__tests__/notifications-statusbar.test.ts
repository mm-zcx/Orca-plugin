/**
 * plugins/flowdeck/src/__tests__/notifications-statusbar.test.ts —
 *   - 6-Gate Passive Structured Chat Cooldown Probe (ZERO Terminal PTY reading, ZERO desktop popups)
 *   - Dual Status Bars (`flowdeck-work` `P0a Gate > P0b Cooldown > P1 > P2 > P3` + dual-count tooltip
 *     + instant P0a->P0b drop + `smartRouting=false` cooldown ignore + `flowdeck-env`)
 *   - Single `NotificationController` (`30s/key`, `60s <= 3`, 8 event kinds, orchestration anti-double-popup)
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import {
  createNotificationController,
  isTicketCoveredByOrchestration,
  NOTIFICATION_KEY_COOLDOWN_MS,
} from '../notifications.ts'
import type { OrchestrationSnapshotData, WorkRouteSnapshotData } from '../orca-types.ts'
import { runPassiveStructuredChatProbe } from '../passive-cooldown-probe.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import {
  computeStatusBarTarget,
  computeWorkRouteUrgencyCounts as statusBarComputeUrgencyCounts,
  createEnvHintController,
  formatStatusBarItems,
  isActiveWorkRouteTicket as statusBarIsActiveWorkRouteTicket,
  type StatusBarCountsSnapshot,
} from '../status-bar.ts'
import {
  computeWorkRouteUrgencyCounts as sharedComputeUrgencyCounts,
  isActiveWorkRouteTicket as sharedIsActiveWorkRouteTicket,
} from '../work-route-urgency.ts'

describe('passive-cooldown-probe: 6-gate Structured Chat probe (0 PTY reads, 0 desktop popups)', () => {
  test('enforces all 6 gates: ignores non-failure/smartRouting=false/remote/terminal; cools local Structured Chat silently', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-probe-'))
    try {
      const cooldownStore = createCooldownStore({ dataDir: tmpDir })
      let listAgentsCalls = 0
      let readChatCalls = 0
      let readWorkerCalls = 0

      // Gate 1a: outcome !== 'failure' -> 0 CLI calls
      const g1a = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'p1', mainAgent: { outcome: 'success' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => {
          listAgentsCalls += 1
          return { ok: true, agents: [] }
        },
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => ({ ok: true, messages: [] }),
        recordCooldown: (a) => cooldownStore.setCooldown(a),
      })
      assert.equal(g1a.probed, false)
      assert.equal(g1a.skippedReason, 'outcome_not_failure')
      assert.equal(listAgentsCalls, 0)

      // Gate 1b: smartRouting=false -> 0 CLI calls
      const g1b = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'p1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => false,
        listLocalAgents: async () => {
          listAgentsCalls += 1
          return { ok: true, agents: [] }
        },
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => ({ ok: true, messages: [] }),
        recordCooldown: (a) => cooldownStore.setCooldown(a),
      })
      assert.equal(g1b.probed, false)
      assert.equal(g1b.skippedReason, 'smart_routing_disabled')
      assert.equal(listAgentsCalls, 0)

      // Gate 2: non-local hosts (relayed-wsl / wsl / ssh / paired-server) -> 0 CLI calls
      for (const hostId of ['relayed-wsl:Ubuntu', 'wsl:Debian', 'ssh:prod', 'paired:mac-studio']) {
        const g2 = await runPassiveStructuredChatProbe({
          payload: { paneKey: 'p1', hostId, mainAgent: { outcome: 'failure' } },
          isSmartRoutingEffective: () => true,
          listLocalAgents: async () => {
            listAgentsCalls += 1
            return { ok: true, agents: [] }
          },
          listActiveWorkers: async () => ({ ok: true, workers: [] }),
          readWorkerTranscript: async () => ({ ok: true, entries: [] }),
          readChatTranscript: async () => ({ ok: true, messages: [] }),
          recordCooldown: (a) => cooldownStore.setCooldown(a),
        })
        assert.equal(g2.probed, false)
        assert.equal(g2.skippedReason, 'non_local_host')
      }
      assert.equal(listAgentsCalls, 0)

      // Gate 3: Terminal pane (`kind: 'terminal'`) -> NEVER reads Terminal PTY text!
      const g3 = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'term-pane-1', terminalId: 'term-1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => ({
          ok: true,
          agents: [{ hostId: 'local', kind: 'terminal', paneKey: 'term-pane-1', terminalId: 'term-1', agent: 'claude' }],
        }),
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => {
          readWorkerCalls += 1
          return { ok: true, entries: [] }
        },
        readChatTranscript: async () => {
          readChatCalls += 1
          return { ok: true, messages: [] }
        },
        recordCooldown: (a) => cooldownStore.setCooldown(a),
      })
      assert.equal(g3.probed, false)
      assert.equal(g3.skippedReason, 'non_chat_surface')
      assert.equal(readWorkerCalls, 0)
      assert.equal(readChatCalls, 0)

      // Gate 4-6: Local Structured Chat with structured 429 rate-limit failure -> writes cooldown idempotently
      const chatFailureMessages = [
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
                detail: { text: 'Too many requests for claude/sonnet' },
              },
            },
          ],
        },
      ]
      const g6 = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'structured-agent-session-sid99:pane1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => ({
          ok: true,
          agents: [
            {
              hostId: 'local',
              kind: 'chat',
              paneKey: 'structured-agent-session-sid99:pane1',
              orcaSessionId: 'sid99',
              agent: 'claude',
              model: 'sonnet',
            },
          ],
        }),
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => {
          readChatCalls += 1
          return { ok: true, messages: chatFailureMessages }
        },
        recordCooldown: (a) => cooldownStore.setCooldown(a),
      })
      assert.equal(g6.probed, true)
      assert.equal(g6.applied, true)
      assert.equal(g6.source, 'agent-read')
      assert.equal(g6.entry?.agent, 'claude')
      assert.equal(g6.entry?.source, 'auto_structured')
      assert.equal(readChatCalls, 1)

      // Re-probing the same session within 15s deduplicates cleanly
      const g6Dup = await runPassiveStructuredChatProbe({
        payload: { paneKey: 'structured-agent-session-sid99:pane1', mainAgent: { outcome: 'failure' } },
        isSmartRoutingEffective: () => true,
        listLocalAgents: async () => ({
          ok: true,
          agents: [
            {
              hostId: 'local',
              kind: 'chat',
              paneKey: 'structured-agent-session-sid99:pane1',
              orcaSessionId: 'sid99',
              agent: 'claude',
              model: 'sonnet',
            },
          ],
        }),
        listActiveWorkers: async () => ({ ok: true, workers: [] }),
        readWorkerTranscript: async () => ({ ok: true, entries: [] }),
        readChatTranscript: async () => ({ ok: true, messages: chatFailureMessages }),
        recordCooldown: (a) => cooldownStore.setCooldown(a),
      })
      assert.equal(g6Dup.probed, true)
      assert.equal(g6Dup.deduplicated, true)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('status-bar: flowdeck-work (P0a Gate > P0b Cooldown > P1 > P2 > P3) & flowdeck-env', () => {
  const baseCounts: StatusBarCountsSnapshot = {
    cwd: '/repo',
    workspaceName: 'Orca-plugin',
    backendId: 'github',
    ready: 4,
    bugs: 0,
    diagnostics: 0,
    checksPassed: 3,
    checksTotal: 3,
    degraded: false,
  }

  const orchWithGate: OrchestrationSnapshotData = {
    at: Date.now(),
    available: true,
    totalActiveWorkers: 1,
    totalPendingGates: 2,
    runs: [
      {
        runId: 'run-1',
        objective: 'Wave 3',
        tasks: [],
        workers: [],
        gates: [
          { id: 'g1', taskId: 't1', runId: 'run-1', status: 'pending', question: 'Q1?' },
          { id: 'g2', taskId: 't2', runId: 'run-1', status: 'pending', question: 'Q2?' },
        ],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 2 },
      },
    ],
  }

  const wrBlocked: WorkRouteSnapshotData = {
    at: Date.now(),
    workspaceId: 'ws-1',
    workspaceName: 'Orca-plugin',
    rootKey: 'repo',
    liveStatusAvailable: true,
    tickets: [
      {
        ticketKey: '118',
        state: 'blocked',
        presence: 'live',
        live: true,
        lastActivityAt: Date.now(),
        workspaceIds: ['ws-1'],
        terminalIds: ['term-1'],
        sessionLabels: [],
        sources: [],
        correlated: true,
      },
    ],
    counts: { blocked: 1, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 1, idleTerminals: 0 },
    idleTerminals: [],
  }

  test('P0a Gate wins over P0b Cooldown with dual-count tooltip, and instantaneously drops to P0b when Gate clears', () => {
    const both = formatStatusBarItems(baseCounts, 'zh', {
      orchestration: orchWithGate,
      workRoute: wrBlocked,
      smartRoutingEffective: true,
      activeCooldownCount: 3,
    })
    const workBoth = both[0]!
    assert.equal(workBoth.id, 'flowdeck-work')
    assert.equal(workBoth.priority, 'P0a')
    assert.equal(workBoth.tone, 'danger')
    assert.equal(workBoth.targetView, 'workroute#gates')
    assert.ok(workBoth.tooltip.includes('待裁决 2'), `tooltip missing gate count: ${workBoth.tooltip}`)
    assert.ok(workBoth.tooltip.includes('冷却 3'), `tooltip missing cooldown count: ${workBoth.tooltip}`)

    // Gate drops to 0 -> instant transition to P0b (Cooldown) even when blocked ticket exists (P0b > P1)
    const noGate = formatStatusBarItems(baseCounts, 'zh', {
      orchestration: null,
      workRoute: wrBlocked,
      smartRoutingEffective: true,
      activeCooldownCount: 3,
    })
    const workCool = noGate[0]!
    assert.equal(workCool.priority, 'P0b')
    assert.equal(workCool.tone, 'warning')
    assert.equal(workCool.targetView, 'routing#cooldowns')
    assert.ok(workCool.text.includes('冷却(3)'))

    // smartRouting=false ignores cooldowns completely -> falls to P1 (blocked)
    const offItems = formatStatusBarItems(baseCounts, 'zh', {
      orchestration: null,
      workRoute: wrBlocked,
      smartRoutingEffective: false,
      activeCooldownCount: 3,
    })
    assert.equal(offItems[0]!.priority, 'P1')
    assert.equal(offItems[0]!.targetView, 'workroute#active')

    // Ready state -> P3 -> board
    const readyTarget = computeStatusBarTarget({
      hasWorkspace: true,
      workRoute: null,
      orchestration: null,
      smartRoutingEffective: true,
      activeCooldownCount: 0,
    })
    assert.equal(readyTarget.priority, 'P3')
    assert.equal(readyTarget.view, 'board')
  })

  test('flowdeck-env reports backend health, degraded, skills pending, and 15s TTL EnvHintController', async () => {
    let expired = false
    const hint = createEnvHintController(() => {
      expired = true
    }, 25)
    hint.set({ zh: '网络超时', en: 'Timeout' })
    const withHint = formatStatusBarItems(baseCounts, 'zh', { envHint: hint.current('zh') })
    assert.equal(withHint[1]!.id, 'flowdeck-env')
    assert.equal(withHint[1]!.tone, 'danger')
    assert.ok(withHint[1]!.text.includes('网络超时'))

    await new Promise((r) => setTimeout(r, 40))
    assert.equal(expired, true)
    assert.equal(hint.current('zh'), null)

    const healthy = formatStatusBarItems(baseCounts, 'zh')
    assert.equal(healthy[1]!.text, 'GitHub')
    assert.equal(healthy[1]!.tone, 'neutral')

    const skillsPending = formatStatusBarItems({ ...baseCounts, skillsIssueCount: 2, skillsReady: 25, skillsTotal: 27 }, 'zh')
    assert.equal(skillsPending[1]!.tone, 'warning')
    assert.ok(skillsPending[1]!.text.includes('技能待同步'))
    hint.dispose()
  })
})

describe('notifications: single NotificationController throttling, failover & anti-double-popup', () => {
  test('enforces 30s/(kind,key) cooldown, 60s <= 3 burst cap, and hopIndex > 0 failover notification rule', async () => {
    let clock = 100_000
    const shown: Array<{ title: string; body?: string }> = []
    const ctrl = createNotificationController({
      orca: {
        grantedCapabilities: ['notifications:show'],
        host: {
          has: () => true,
          call: async (_m: string, p: Record<string, unknown>) => {
            shown.push({ title: String(p.title), body: p.body ? String(p.body) : undefined })
            return { delivered: true }
          },
        } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
      },
      isEnabled: () => true,
      now: () => clock,
    })

    // Same (kind, key) within 30s is suppressed
    const r1 = await ctrl.notify({ kind: 'ticket_blocked', key: '118', title: 'Blocked 118' })
    const r2 = await ctrl.notify({ kind: 'ticket_blocked', key: '118', title: 'Blocked 118 again' })
    assert.equal(r1.delivered, true)
    assert.equal(r2.delivered, false)
    assert.equal(r2.suppressed, 'cooldown')

    // Distinct keys hit global 60s <= 3 burst cap
    const r3 = await ctrl.notify({ kind: 'ticket_waiting', key: '119', title: 'Waiting 119' })
    const r4 = await ctrl.notifyFailoverSwitched({
      key: '120',
      scopeLabel: '工单 #120',
      disclosure: {
        switched: true,
        stage: 'preflight',
        from: { agent: 'claude', model: 'sonnet', effort: 'high' },
        to: { agent: 'codex', model: 'gpt-5', effort: 'high', hopIndex: 1, surface: 'chat' },
        reasonCode: 'cooled_agent',
        reasonSummary: 'claude 冷却中',
        skippedHops: [],
      },
    })
    const r5 = await ctrl.notify({ kind: 'orchestration_completed', key: 'run-9', title: 'Done' })
    assert.equal(r3.delivered, true)
    assert.equal(r4.delivered, true)
    assert.equal(r5.delivered, false)
    assert.equal(r5.suppressed, 'burst_limit')
    assert.equal(shown.length, 3)

    // hopIndex === 0 failover disclosure is never delivered
    clock += NOTIFICATION_KEY_COOLDOWN_MS * 3
    const r0 = await ctrl.notifyFailoverSwitched({
      key: '121',
      disclosure: {
        switched: true,
        stage: 'preflight',
        from: { agent: 'claude', model: 'sonnet', effort: 'high' },
        to: { agent: 'claude', model: 'sonnet', effort: 'high', hopIndex: 0, surface: 'chat' },
        reasonCode: 'unavailable',
        reasonSummary: 'none',
        skippedHops: [],
      },
    })
    assert.equal(r0.delivered, false)
    assert.equal(r0.suppressed, 'not_switched')
  })

  test('anti-double-popup: suppresses single-ticket dwell when covered by orchestration & merges gate/run-failed popups', async () => {
    const shown: Array<{ title: string; body?: string }> = []
    const ctrl = createNotificationController({
      orca: {
        grantedCapabilities: ['notifications:show'],
        host: {
          has: () => true,
          call: async (_m: string, p: Record<string, unknown>) => {
            shown.push({ title: String(p.title), body: p.body ? String(p.body) : undefined })
            return { delivered: true }
          },
        } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
      },
      isEnabled: () => true,
    })

    const baseline: OrchestrationSnapshotData = {
      at: 1,
      available: true,
      totalActiveWorkers: 1,
      totalPendingGates: 0,
      runs: [
        {
          runId: 'run-1',
          objective: 'Wave 3',
          tasks: [{ id: 'task-118', title: '[#118] S6', status: 'in_progress', ticketKey: '118' }],
          workers: [
            { dispatchId: 'd-1', taskId: 'task-118', ticketKey: '118', runId: 'run-1', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: true },
          ],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
        },
      ],
    }
    assert.equal(await ctrl.observeOrchestrationSnapshot(baseline), 0)

    // Both Pending Gate AND waitingOnHuman appear on same task -> ONLY 1 gate popup, NOT 2!
    const withGateAndWait: OrchestrationSnapshotData = {
      ...baseline,
      at: 2,
      totalPendingGates: 1,
      runs: [
        {
          ...baseline.runs[0]!,
          workers: [{ ...baseline.runs[0]!.workers[0]!, waitingOnHuman: 'waiting' }],
          gates: [{ id: 'gate-1', taskId: 'task-118', runId: 'run-1', status: 'pending', question: 'Confirm?' }],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
        },
      ],
    }
    assert.equal(isTicketCoveredByOrchestration('118', withGateAndWait), true)
    assert.equal(isTicketCoveredByOrchestration('999', withGateAndWait), false)
    const sent1 = await ctrl.observeOrchestrationSnapshot(withGateAndWait)
    assert.equal(sent1, 1, 'Pending Gate + waitingOnHuman on same task must emit only 1 notification')
    assert.equal(shown[0]!.title, '编排需要裁决')

    // Run settles failed + worker failed in same tick -> ONLY 1 consolidated run_failed popup, NOT 2!
    const runFailed: OrchestrationSnapshotData = {
      ...baseline,
      at: 3,
      totalActiveWorkers: 0,
      runs: [
        {
          ...baseline.runs[0]!,
          workers: [{ ...baseline.runs[0]!.workers[0]!, state: 'failed', liveness: 'exited', terminalState: 'released' }],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 1, activeWorkers: 0, pendingGates: 0 },
        },
      ],
    }
    const sent2 = await ctrl.observeOrchestrationSnapshot(runFailed)
    assert.equal(sent2, 1, 'Run settled failed + worker failed must emit only 1 consolidated notification')
    assert.equal(shown[1]!.title, '编排存在失败任务')

    // Disabled setting suppresses all notifications
    const disabledCtrl = createNotificationController({
      orca: {
        grantedCapabilities: ['notifications:show'],
        host: {
          has: () => true,
          call: async () => ({ delivered: true }),
        } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
      },
      isEnabled: () => false,
    })
    const resDisabled = await disabledCtrl.notify({ kind: 'ticket_blocked', key: '1', title: 'Should not show' })
    assert.equal(resDisabled.delivered, false)
    assert.equal(resDisabled.suppressed, 'disabled')
  })
})

describe('work-route-urgency: shared single source of truth for Worker status-bar', () => {
  test('status-bar re-exports the exact shared computeWorkRouteUrgencyCounts and strict live===true predicate', () => {
    assert.strictEqual(statusBarComputeUrgencyCounts, sharedComputeUrgencyCounts)
    assert.strictEqual(statusBarIsActiveWorkRouteTicket, sharedIsActiveWorkRouteTicket)

    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'working', live: true }), true)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'blocked', live: true }), true)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'waiting', live: true }), true)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'working', live: false }), false)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'working' }), false)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'done', live: true }), false)
    assert.equal(sharedIsActiveWorkRouteTicket({ ticketKey: '10', state: 'stale', live: true }), false)

    const counts = sharedComputeUrgencyCounts(
      {
        tickets: [
          { ticketKey: '#101', state: 'working', live: true },
          { ticketKey: '102', state: 'blocked', live: false },
          { ticketKey: '103', state: 'waiting' },
        ],
      },
      {
        available: true,
        runs: [
          {
            runId: 'run-real',
            gates: [
              { status: 'pending' },
              { status: 'resolved' },
            ],
            workers: [
              { ticketKey: '101', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'blocked' },
              { ticketKey: '104', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'waiting' },
              { ticketKey: '105', state: 'failed', liveness: 'exited', terminalState: 'active' },
              { ticketKey: '106', state: 'failed', liveness: 'exited', terminalState: 'released' },
              { ticketKey: '107', state: 'running', liveness: 'live', terminalState: 'active' },
            ],
          },
          {
            runId: 'run-legacy',
            legacy: true,
            gates: [{ status: 'pending' }],
            workers: [{ ticketKey: '999', state: 'failed', liveness: 'exited', terminalState: 'active' }],
          },
          {
            runId: 'pending-coordinator:abc',
            gates: [{ status: 'pending' }],
            workers: [{ ticketKey: '998', state: 'running', liveness: 'live', terminalState: 'active' }],
          },
        ],
      },
    )
    assert.deepEqual(counts, {
      pendingGates: 1,
      coordinatorAttention: 0,
      blocked: 2, // #101 escalated to blocked + #105 failed unreleased
      waiting: 1, // #104 waitingOnHuman
      working: 1, // #107 live worker
      totalAttention: 4,
      totalActive: 5,
    })
  })
})
