/**
 * plugins/flowdeck/src/__tests__/coordinator-failover-t9.test.ts —
 *   Spec #161 T9 (#170): Coordinator Failover (§5, ADR-0014, T1 findings):
 *   1. Registered coordinator last turn fails with Zhipu 1308:
 *      - Writes `agent:claude` cooldown FIRST (before launching successor)
 *      - Launches successor chat along coordinator fallback chain (`orca agent launch --agent antigravity --surface chat --prompt ... --environment local --json`)
 *      - Reads new session ID from `result.outcome.sessionId`
 *      - Handoff prompt starts with `orca orchestration run-use --id <runId> --json` as its FIRST command
 *      - `check --json` appears EXACTLY ONCE in handoff prompt; plugin NEVER calls `check` or `inbox`
 *      - Appends record to `<planDir>/handoff.json` & updates `<planDir>/run.json`
 *      - Marks old coordinator chat as 「已故障转移」 without stopping/deleting it
 *      - Emits throttled `coordinator_succeeded` notification
 *   2. T6 boundary: `run.json` with `runId: null` does NOT trigger failover; after snapshot reconciliation writes real `runId`, failover triggers cleanly
 *   3. Zhipu 1302 writes short `rate_limit_429` cooldown ONLY and NEVER triggers failover
 *   4. Uncertain signals (`unconfirmed`, `interruption`, `cancellation`, unrecognized error) NEVER write cooldown, NEVER failover, emit ONE notification, and expose `uncertain_attention` banner state
 *   5. Chain exhausted stops cleanly, keeps Run untouched, never launches unconfigured engine, emits ONE notification, exposes `chain_exhausted` + configured `availableEngines`
 *   6. `flowdeck.orchestration.steer` supports `pin_coordinator_engine` & `handover_coordinator_now` with ZERO `--from` spoofing and rejects unconfigured `targetAgent`
 *   7. Other §5.1 triggers (Antigravity spent, dsh `QUOTA:`, login invalid) & completed Run (`no_open_work` when only `等待裁决` task remains)
 *   8. T1 host CLI contract: `orca agent send` reads `result.mutation.requestId`, followed by `orca agent wait` with 6 `ORCA_*` vars stripped and `--environment local`
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createChatRegistry } from '../chat-registry.ts'
import { createNotificationController } from '../notifications.ts'
import type { ExecFileRunner } from '../orca-compat/cli-transport.ts'
import { sendAndWaitChatMessage, sendChatMessage } from '../orca-compat/session-actions.ts'
import type {
  CoordinatorHandoffFile,
  FlowDeckConfigV1,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  PlanRunRecord,
} from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import { createPassiveCooldownProbeController } from '../passive-cooldown-probe.ts'
import {
  buildCoordinatorHandoffPrompt,
  readPlanHandoffJson,
  readPlanRunJson,
} from '../routing/brief-builder.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import { DECISION_WAIT_TASK_TITLE } from '../routing/plan-principles.ts'

const REAL_GLM_1308_TEXT =
  'API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-23 18:00:00 重置。][20261223130000abc]'
const EXPECTED_1308_RESET_MS = Date.parse('2026-12-23T18:00:00+08:00')
const BASE_NOW_MS = EXPECTED_1308_RESET_MS - 3 * 60 * 60 * 1000
const FAKE_COMMIT = '0123456789abcdef0123456789abcdef01234567'

function makeCoordinatorConfig(): FlowDeckConfigV1 {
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
          fallbacks: [
            { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
            { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
          ],
        },
      },
    },
  }
}

function makeCatalog(): OrcaAgentCatalog {
  return {
    probedAt: BASE_NOW_MS,
    source: 'test',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [{ id: 'claude-opus-4-7', resolvedModel: 'claude-opus-4-7', label: 'Opus', description: '', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high', label: 'High' }], effortsKnown: true }],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [{ id: 'gemini-4-neon', resolvedModel: 'gemini-4-neon', label: 'Neon', description: '', isDefault: true, defaultEffort: 'high', efforts: [{ value: 'high', label: 'High' }], effortsKnown: true }],
      },
      {
        id: 'dsh',
        name: 'DSH',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [{ id: 'deepseek-chat', resolvedModel: 'deepseek-chat', label: 'DeepSeek', description: '', isDefault: true, defaultEffort: 'medium', efforts: [{ value: 'medium', label: 'Medium' }], effortsKnown: true }],
      },
    ],
  }
}

interface FakeHarnessOptions {
  readonly dataDir: string
  readonly workspaceDir: string
  readonly initialRunId?: string
  readonly transcriptEntries?: () => readonly Record<string, unknown>[]
  readonly tasks?: () => readonly Record<string, unknown>[]
  readonly workers?: () => readonly Record<string, unknown>[]
  readonly gates?: () => readonly Record<string, unknown>[]
  readonly onLaunchAgent?: (args: readonly string[], agent: string) => Record<string, unknown>
}

function createFakeFailoverHarness(opts: FakeHarnessOptions) {
  let clock = BASE_NOW_MS
  const now = () => {
    clock += 100
    return clock
  }
  const eventTimeline: string[] = []
  const cliInvocations: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = []
  const launchedChats: Array<{ agent: string; prompt: string; args: readonly string[]; sessionId: string }> = []
  const sentNotifications: Array<{ title: string; body?: string }> = []
  let launchCounter = 0

  const workspace: LocalOrcaWorkspace = {
    id: 'ws-t9',
    name: 'Orca-plugin',
    path: opts.workspaceDir,
    branch: 'integrate/t9',
    kind: 'folder',
    projectId: 'proj-t9',
    hostId: 'local',
  }

  const chatRegistry = createChatRegistry({ dataDir: opts.dataDir })
  const rawCooldownStore = createCooldownStore({ dataDir: opts.dataDir, now })
  const cooldownStore = {
    ...rawCooldownStore,
    setCooldown: async (...args: Parameters<typeof rawCooldownStore.setCooldown>) => {
      const res = await rawCooldownStore.setCooldown(...args)
      if (res.applied && res.entry) {
        eventTimeline.push(`cooldown_set:${res.entry.key}`)
      }
      return res
    },
  }

  const notifications = createNotificationController({
    orca: {
      grantedCapabilities: ['notifications:show'],
      host: {
        has: (cap: string) => cap === 'notifications.show',
        call: async (_method: string, payload: unknown) => {
          const rec = payload as { title: string; body?: string }
          sentNotifications.push({ title: rec.title, body: rec.body })
          eventTimeline.push(`notify:${rec.title}`)
          return { delivered: true }
        },
      } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
    },
    isEnabled: () => true,
    now,
  })

  const activeRunId = opts.initialRunId ?? 'run_t9_live_001'
  let runExistsInOrca = false
  let currentSessionId = 'sess-coord-gen1-uuid'
  let currentAgent = 'claude'

  const execFile: ExecFileRunner = async (_file, args, execOpts) => {
    cliInvocations.push({ args: [...args], env: execOpts.env })

    // Strict invariant: plugin NEVER calls `check`, `inbox`, or `--from`!
    assert.equal(args.includes('--from'), false, `plugin must NEVER pass --from: ${args.join(' ')}`)
    assert.equal(
      args[0] === 'orchestration' && (args[1] === 'check' || args[1] === 'inbox'),
      false,
      `plugin must NEVER read Run mailbox before successor run-use: ${args.join(' ')}`,
    )

    if (args[0] === 'agent' && args[1] === 'launch') {
      launchCounter += 1
      const agentIdx = args.indexOf('--agent')
      const promptIdx = args.indexOf('--prompt')
      const agent = agentIdx >= 0 ? args[agentIdx + 1]! : 'claude'
      const prompt = promptIdx >= 0 ? args[promptIdx + 1]! : ''
      eventTimeline.push(`agent_launch:${agent}`)
      if (opts.onLaunchAgent) {
        const custom = opts.onLaunchAgent(args, agent)
        const sid =
          ((custom.result as Record<string, unknown>)?.outcome as Record<string, unknown>)?.sessionId as string | undefined
        if (sid) {
          currentSessionId = sid
          currentAgent = agent
          launchedChats.push({ agent, prompt, args: [...args], sessionId: sid })
        }
        return { stdout: JSON.stringify(custom), stderr: '' }
      }
      const sid = launchCounter === 1 ? 'sess-coord-gen1-uuid' : `sess-coord-gen${launchCounter}-uuid`
      currentSessionId = sid
      currentAgent = agent
      launchedChats.push({ agent, prompt, args: [...args], sessionId: sid })
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            outcome: { kind: 'chat', sessionId: sid },
            prompt: { outcome: 'journaled' },
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'chat' && args[1] === 'rename') {
      return { stdout: JSON.stringify({ ok: true, result: { renamed: true } }), stderr: '' }
    }

    if (args[0] === 'agent' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agents: [
              {
                hostId: 'local',
                kind: 'chat',
                paneKey: `structured-agent-session-${currentSessionId}:pane1`,
                orcaSessionId: currentSessionId,
                agent: currentAgent,
                state: 'done',
                worktreeId: workspace.id,
                workspace: workspace.name,
                title: '编排: T9 Failover Test',
                updatedAt: now(),
              },
            ],
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'agent' && args[1] === 'read') {
      const entries = opts.transcriptEntries ? opts.transcriptEntries() : []
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agent: currentAgent,
            orcaSessionId: currentSessionId,
            kind: 'chat',
            entries,
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'orchestration' && args[1] === 'run-list') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            runs: runExistsInOrca
              ? [{ id: activeRunId, objective: 'T9 Failover Test', updated_at: new Date(now()).toISOString() }]
              : [],
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'orchestration' && args[1] === 'run-show') {
      // T1 finding #1: `coordinator_handle` is null for structured chat coordinators!
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            run: {
              id: activeRunId,
              objective: 'T9 Failover Test',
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
      const tasks = opts.tasks
        ? opts.tasks()
        : [
            { id: 'task_wait_gate', title: DECISION_WAIT_TASK_TITLE, status: 'pending' },
            { id: 'task_101', title: '[#101] 实现核心逻辑', status: 'in_progress' },
            { id: 'task_102', title: '[#102] 补充测试', status: 'completed' },
          ]
      return { stdout: JSON.stringify({ ok: true, result: { tasks } }), stderr: '' }
    }

    if (args[0] === 'orchestration' && args[1] === 'worker-list') {
      const workers = opts.workers ? opts.workers() : []
      return { stdout: JSON.stringify({ ok: true, result: { workers } }), stderr: '' }
    }

    if (args[0] === 'orchestration' && args[1] === 'gate-list') {
      const gates = opts.gates
        ? opts.gates()
        : [{ id: 'gate_1', taskId: 'task_wait_gate', status: 'pending', question: '确认继续？', options: ['继续', '暂停'] }]
      return { stdout: JSON.stringify({ ok: true, result: { gates } }), stderr: '' }
    }

    if (args[0] === 'agent' && args[1] === 'send') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            status: 'accepted',
            delivery: 'admitted_submitted',
            mutation: { requestId: 'req_t1_verified_999' },
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'agent' && args[1] === 'wait') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { status: 'done', turn: 'own', outcome: 'success' },
        }),
        stderr: '',
      }
    }

    return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
  }

  const cliDeps = {
    execFile,
    resolveCli: async () => '/usr/local/bin/orca',
    bypassCache: true,
    now,
  }

  const orchestration = createOrchestrationService({
    dataDir: opts.dataDir,
    getWorkspaces: () => [workspace],
    getFocusedCwd: () => workspace.path,
    chatRegistry,
    notifications,
    cliDeps,
    getConfig: () => makeCoordinatorConfig(),
    getAgentCatalog: async () => makeCatalog(),
    cooldownStore,
    now,
  })

  const probeController = createPassiveCooldownProbeController({
    cooldownStore,
    cliDeps,
    cliPollEnabled: true,
    debounceMs: 0,
    isSmartRoutingEffective: () => true,
    onProbeCompleted: async (probeRes, payload) => {
      await orchestration.handleCoordinatorProbeResult(probeRes, payload)
    },
  })

  const launchInitialCoordinator = async () => {
    const res = await orchestration.launch({
      cwd: workspace.path,
      workspaceId: workspace.id,
      objective: 'T9 Failover Test',
      integrationBranch: 'integrate/t9',
      baseCommit: FAKE_COMMIT,
      concurrencyCeiling: 2,
      tickets: [
        {
          ticketKey: '101',
          title: '实现核心逻辑',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          files: ['plugins/flowdeck/src/orchestration.ts'],
        },
      ],
    })
    assert.equal(res.ok, true, res.message)
    return res
  }

  const reconcileRun = async () => {
    runExistsInOrca = true
    return orchestration.snapshot({ forceRefresh: true })
  }

  return {
    orchestration,
    probeController,
    chatRegistry,
    cooldownStore,
    notifications,
    eventTimeline,
    cliInvocations,
    launchedChats,
    sentNotifications,
    activeRunId,
    workspace,
    getCurrentSessionId: () => currentSessionId,
    setCurrentSession: (sid: string, agent: string) => {
      currentSessionId = sid
      currentAgent = agent
    },
    launchInitialCoordinator,
    reconcileRun,
  }
}

describe('T9 (#170) Coordinator Failover: trigger matrix, run.json null boundary, cooldown-first, handoff.json, steer & T1 CLI', () => {
  it('writes agent:claude cooldown FIRST on 1308, launches successor with run-use first & single check --json, appends handoff.json, marks old chat 已故障转移, and emits coordinator_succeeded', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-1308-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-'))
    try {
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [
          { kind: 'message', role: 'assistant', text: REAL_GLM_1308_TEXT },
          { kind: 'error', text: REAL_GLM_1308_TEXT },
        ],
      })

      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      const runBefore = await readPlanRunJson(planDir)
      assert.equal(runBefore?.runId, h.activeRunId)
      assert.equal(runBefore?.coordinatorSessionId, 'sess-coord-gen1-uuid')
      assert.equal(runBefore?.coordinatorAgent, 'claude')
      assert.equal(runBefore?.generation, 1)

      // Clear timeline after initial launch so we can assert strict ordering during failover
      h.eventTimeline.length = 0

      // Trigger passive probe on registered coordinator's settled failure turn carrying 1308
      const probeRes = await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(probeRes.applied, true)
      assert.equal(probeRes.entry?.key, 'agent:claude')
      assert.equal(probeRes.entry?.reasonKind, 'usage_limit')

      // 1. Strict action ordering: cooldown written BEFORE launching successor chat!
      const coolIdx = h.eventTimeline.indexOf('cooldown_set:agent:claude')
      const launchIdx = h.eventTimeline.indexOf('agent_launch:antigravity')
      assert.ok(coolIdx >= 0, `expected cooldown_set:agent:claude in ${JSON.stringify(h.eventTimeline)}`)
      assert.ok(launchIdx > coolIdx, `cooldown must be written BEFORE successor launch: ${JSON.stringify(h.eventTimeline)}`)

      // 2. Verify cooldown is recorded for `agent:claude` until reset time + 30s
      const coolSnap = await h.cooldownStore.getSnapshot()
      const claudeCool = coolSnap.entries.find((e) => e.key === 'agent:claude')
      assert.ok(claudeCool, 'agent:claude must be cooled')
      assert.equal(claudeCool!.expiresAt, EXPECTED_1308_RESET_MS + 30_000)

      // 3. Verify successor chat launch args (T1 contract) & handoff prompt invariants
      assert.equal(h.launchedChats.length, 2)
      const successor = h.launchedChats[1]!
      assert.equal(successor.agent, 'antigravity')
      assert.ok(successor.args.includes('--surface') && successor.args[successor.args.indexOf('--surface') + 1] === 'chat')
      assert.ok(successor.args.includes('--environment') && successor.args[successor.args.indexOf('--environment') + 1] === 'local')
      assert.ok(successor.args.includes('--json'))

      // First `orca ...` command in handoff prompt MUST be `orca orchestration run-use --id <runId> --json`
      const allOrcaCmds = successor.prompt.match(/orca [^\n`]+/g) ?? []
      assert.ok(allOrcaCmds.length >= 4, `expected orchestration commands in handoff prompt: ${successor.prompt}`)
      assert.equal(
        allOrcaCmds[0],
        `orca orchestration run-use --id ${h.activeRunId} --json`,
        `first command must be run-use, got: ${allOrcaCmds[0]}`,
      )
      // `check --json` MUST appear EXACTLY ONCE (T1 finding #3)
      const checkOccurrences = successor.prompt.match(/check --json/g) ?? []
      assert.equal(checkOccurrences.length, 1, `check --json must appear exactly once, got ${checkOccurrences.length}`)

      // 4. Verify `<planDir>/handoff.json` appended 1 record with all §5.2 fields
      const handoff = (await readPlanHandoffJson(planDir)) as CoordinatorHandoffFile
      assert.ok(handoff, 'handoff.json must be written')
      assert.equal(handoff.handoffs.length, 1)
      const rec = handoff.handoffs[0]!
      assert.equal(rec.runId, h.activeRunId)
      assert.equal(rec.planId, launched.planId)
      assert.equal(rec.generation, 2)
      assert.equal(rec.fromAgent, 'claude')
      assert.equal(rec.toAgent, 'antigravity')
      assert.equal(rec.reasonCode, '1308')
      assert.equal(rec.resetsAt, new Date(EXPECTED_1308_RESET_MS).toISOString())
      assert.equal(rec.tasksSummary.total, 2)
      assert.equal(rec.tasksSummary.open, 1)
      assert.equal(rec.openGates.length, 1)

      // 5. Verify `<planDir>/run.json` updated to generation 2 & new sessionId from `result.outcome.sessionId`
      const runAfter = (await readPlanRunJson(planDir)) as PlanRunRecord
      assert.equal(runAfter.runId, h.activeRunId)
      assert.equal(runAfter.coordinatorSessionId, successor.sessionId)
      assert.equal(runAfter.coordinatorAgent, 'antigravity')
      assert.equal(runAfter.generation, 2)

      // 6. Verify old coordinator is NOT deleted, is marked `failedOver` (「已故障转移」), and snapshot reflects both
      const oldChat = h.chatRegistry.resolveChatByHandle('sess-coord-gen1-uuid')
      assert.ok(oldChat, 'old coordinator chat must remain in registry (never auto-closed)')
      assert.equal(oldChat!.failedOver, true)
      assert.equal(oldChat!.runId, undefined)
      assert.ok(
        h.chatRegistry.listLiveChats().some((c) => c.chatRef === oldChat!.chatRef && c.failedOverLabel === '已故障转移'),
      )

      const snapAfter = await h.orchestration.snapshot({ forceRefresh: true })
      const runSummary = snapAfter.runs.find((r) => r.runId === h.activeRunId)
      assert.ok(runSummary)
      assert.equal(runSummary!.coordinatorAgent, 'antigravity')
      assert.equal(runSummary!.coordinatorGeneration, 2)
      assert.equal(runSummary!.coordinatorFailover?.state, 'succeeded')
      assert.equal(runSummary!.coordinatorFailover?.failedOverChats?.length, 1)
      assert.equal(runSummary!.coordinatorFailover?.failedOverChats?.[0]?.statusLabel, '已故障转移')

      // 7. Verify `coordinator_succeeded` notification delivered once
      assert.equal(h.sentNotifications.length, 1)
      assert.ok(h.sentNotifications[0]!.title.includes('故障转移'))
      assert.ok(h.sentNotifications[0]!.body?.includes('claude → antigravity'))
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('T6 boundary: does NOT trigger failover while run.json has runId: null; triggers after snapshot reconciles real runId', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-null-runid-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-null-'))
    try {
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [{ kind: 'error', text: REAL_GLM_1308_TEXT }],
      })

      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)

      // Before reconciliation: run.json has runId: null
      const runBefore = await readPlanRunJson(planDir)
      assert.equal(runBefore?.runId, null)

      const resWhileNull = await h.orchestration.handleCoordinatorProbeResult(
        {
          probed: true,
          applied: true,
          skippedReason: null,
          source: 'agent-read',
          entry: null,
          sessionId: 'sess-coord-gen1-uuid',
          agent: 'claude',
          reasonKind: 'usage_limit',
          glmCode: '1308',
          resetsAtMs: EXPECTED_1308_RESET_MS,
          detailText: REAL_GLM_1308_TEXT,
          classificationScope: 'agent',
        },
        {
          paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
          sessionId: 'sess-coord-gen1-uuid',
          mainAgent: { state: 'settled', outcome: 'failure' },
        },
      )
      assert.equal(resWhileNull.handled, false)
      assert.equal(resWhileNull.action, 'skipped')
      assert.equal(resWhileNull.skippedReason, 'run_id_unreconciled')
      assert.equal(h.launchedChats.length, 1, 'must NOT launch successor while runId is null')
      assert.equal(await readPlanHandoffJson(planDir), null, 'must NOT create handoff.json while runId is null')

      // Now snapshot reconciles the real runId into run.json
      await h.reconcileRun()
      const runReconciled = await readPlanRunJson(planDir)
      assert.equal(runReconciled?.runId, h.activeRunId)

      // Now 1308 triggers failover cleanly!
      await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(h.launchedChats.length, 2, 'must launch successor after runId is reconciled')
      assert.equal(h.launchedChats[1]!.agent, 'antigravity')
      const handoff = await readPlanHandoffJson(planDir)
      assert.equal(handoff?.handoffs.length, 1)
      assert.equal(handoff?.handoffs[0]?.runId, h.activeRunId)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('Zhipu 1302 writes short rate_limit_429 cooldown ONLY and NEVER triggers failover or uncertain notification', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-1302-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-1302-'))
    try {
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [
          {
            kind: 'error',
            text: 'API Error: Request rejected (429) · [1302][您的账户已达到速率限制，请您控制请求频率][req_1302]',
          },
        ],
      })

      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      const probeRes = await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(probeRes.applied, true)
      assert.equal(probeRes.entry?.reasonKind, 'rate_limit_429')
      assert.equal(h.launchedChats.length, 1, '1302 must NOT trigger coordinator failover')
      assert.equal(await readPlanHandoffJson(planDir), null)
      assert.equal(h.sentNotifications.length, 0, '1302 must NOT emit failover or uncertain notification')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('uncertain errors (unconfirmed, interruption, cancellation, unrecognized) NEVER cool or failover, emit ONE notification, and expose uncertain_attention banner', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-uncertain-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-uncertain-'))
    try {
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [
          { kind: 'message', role: 'assistant', text: 'Something unexpected happened without structured code' },
        ],
      })

      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      // 1. Unrecognized error on failure turn
      await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(h.launchedChats.length, 1, 'unrecognized error must NOT failover')
      assert.equal((await h.cooldownStore.getSnapshot()).activeCount, 0, 'unrecognized error must NOT write cooldown')
      assert.equal(await readPlanHandoffJson(planDir), null)
      assert.equal(h.sentNotifications.length, 1, 'unrecognized error must send ONE notification')

      // 2. Direct uncertain outcomes: unconfirmed, interruption, cancellation
      for (const outcome of ['unconfirmed', 'interruption', 'cancellation'] as const) {
        const res = await h.orchestration.handleCoordinatorUncertainOutcome({
          paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
          sessionId: 'sess-coord-gen1-uuid',
          mainAgent: { state: 'settled', outcome },
        })
        assert.equal(res.handled, true)
        assert.equal(res.action, 'notify_uncertain')
        assert.equal(res.reasonCode, outcome)
      }
      assert.equal(h.launchedChats.length, 1, 'uncertain outcomes must NEVER trigger failover')
      assert.equal((await h.cooldownStore.getSnapshot()).activeCount, 0)

      const snap = await h.orchestration.snapshot({ forceRefresh: true })
      const runSummary = snap.runs.find((r) => r.runId === h.activeRunId)
      assert.equal(runSummary?.coordinatorFailover?.state, 'uncertain_attention')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('handles chain exhaustion cleanly (no unconfigured engine, Run kept, 1 notification) and supports pin_coordinator_engine & handover_coordinator_now via steer', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-exhaust-pin-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-ep-'))
    try {
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [{ kind: 'error', text: REAL_GLM_1308_TEXT }],
      })

      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      // Pin current engine via steer (zero `--from`)
      const pinnedRes = await h.orchestration.steer({
        runId: h.activeRunId,
        kind: 'pin_coordinator_engine',
        pinned: true,
      })
      assert.equal(pinnedRes.ok, true)
      assert.equal(pinnedRes.status, 'pinned')
      assert.equal(pinnedRes.pinned, true)
      assert.equal((await readPlanRunJson(planDir))?.pinned, true)

      // 1308 while pinned -> cooldown written, NO auto-failover, state = pinned_blocked
      await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(h.launchedChats.length, 1, 'pinned engine must NOT auto-failover')
      assert.equal((await h.cooldownStore.getSnapshot()).entries.some((e) => e.key === 'agent:claude'), true)
      const snapPinned = await h.orchestration.snapshot({ forceRefresh: true })
      assert.equal(snapPinned.runs.find((r) => r.runId === h.activeRunId)?.coordinatorFailover?.state, 'pinned_blocked')

      // Cool all backup hops (antigravity + dsh) so chain is exhausted
      await h.cooldownStore.setCooldown({ agent: 'antigravity', reasonKind: 'manual', preset: '30m', message: 'test' })
      await h.cooldownStore.setCooldown({ agent: 'dsh', reasonKind: 'manual', preset: '30m', message: 'test' })

      // Unpin & try manual handover without explicit target -> chain_exhausted, NEVER unconfigured engine
      await h.orchestration.steer({ runId: h.activeRunId, kind: 'pin_coordinator_engine', pinned: false })
      const exhaustedRes = await h.orchestration.steer({
        runId: h.activeRunId,
        kind: 'handover_coordinator_now',
      })
      assert.equal(exhaustedRes.ok, false)
      assert.equal(exhaustedRes.status, 'chain_exhausted')
      assert.deepEqual(exhaustedRes.availableEngines, ['claude', 'antigravity', 'dsh'])
      assert.equal(h.launchedChats.length, 1, 'exhausted chain must NOT launch any unconfigured engine')

      // Attempting to hand over to an unconfigured engine is rejected
      const unconfRes = await h.orchestration.steer({
        runId: h.activeRunId,
        kind: 'handover_coordinator_now',
        targetAgent: 'random-unconfigured-engine',
      })
      assert.equal(unconfRes.ok, false)
      assert.equal(unconfRes.status, 'invalid_input')
      assert.equal(h.launchedChats.length, 1)

      // Maintainer explicitly selects configured engine `dsh` from 「选一个引擎接替」 -> succeeds!
      const manualPick = await h.orchestration.steer({
        runId: h.activeRunId,
        kind: 'handover_coordinator_now',
        targetAgent: 'dsh',
      })
      assert.equal(manualPick.ok, true)
      assert.equal(manualPick.status, 'handed_over')
      assert.equal(manualPick.toAgent, 'dsh')
      assert.equal(manualPick.generation, 2)
      assert.equal(h.launchedChats.length, 2)
      assert.equal(h.launchedChats[1]!.agent, 'dsh')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('triggers failover on dsh QUOTA: / Antigravity spent, and skips failover when Run has no open work (only 等待裁决 pending)', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-other-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t9-ws-other-'))
    try {
      let allDone = true
      let currentTranscript: Record<string, unknown>[] = [
        { kind: 'error', text: 'dsh: QUOTA: daily account quota exceeded' },
      ]
      const h = createFakeFailoverHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => currentTranscript,
        tasks: () =>
          allDone
            ? [
                { id: 'task_wait_gate', title: DECISION_WAIT_TASK_TITLE, status: 'pending' },
                { id: 'task_101', title: '[#101] 实现核心逻辑', status: 'completed' },
              ]
            : [
                { id: 'task_wait_gate', title: DECISION_WAIT_TASK_TITLE, status: 'pending' },
                { id: 'task_101', title: '[#101] 实现核心逻辑', status: 'in_progress' },
              ],
        gates: () => [],
      })

      await h.launchInitialCoordinator()
      await h.reconcileRun()

      // 1. All real tasks completed (only 等待裁决 pending) -> NO failover
      const skipRes = await h.orchestration.handleCoordinatorProbeResult(
        {
          probed: true,
          applied: true,
          skippedReason: null,
          source: 'agent-read',
          entry: null,
          sessionId: 'sess-coord-gen1-uuid',
          agent: 'claude',
          reasonKind: 'usage_limit',
          glmCode: '1308',
          resetsAtMs: EXPECTED_1308_RESET_MS,
          detailText: REAL_GLM_1308_TEXT,
          classificationScope: 'agent',
        },
        {
          paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
          sessionId: 'sess-coord-gen1-uuid',
          mainAgent: { state: 'settled', outcome: 'failure' },
        },
      )
      assert.equal(skipRes.action, 'skipped')
      assert.equal(skipRes.skippedReason, 'no_open_work')
      assert.equal(h.launchedChats.length, 1)

      // 2. Open work exists + Antigravity spent -> failover to dsh
      allDone = false
      currentTranscript = [
        { kind: 'error', text: 'all available accounts have exhausted a shared session or weekly usage limit' },
      ]
      const probeRes = await h.probeController.probeNow({
        paneKey: 'structured-agent-session-sess-coord-gen1-uuid:pane1',
        sessionId: 'sess-coord-gen1-uuid',
        mainAgent: { state: 'settled', outcome: 'failure' },
      })
      assert.equal(probeRes.applied, true)
      assert.equal(probeRes.reasonKind, 'usage_limit')
      assert.equal(h.launchedChats.length, 2)
      assert.equal(h.launchedChats[1]!.agent, 'antigravity')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('T1 CLI contract: sendChatMessage extracts result.mutation.requestId and sendAndWaitChatMessage chains orca agent wait in sanitized local env', async () => {
    const calls: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = []
    const execFile: ExecFileRunner = async (_file, args, opts) => {
      calls.push({ args: [...args], env: opts.env })
      if (args[0] === 'agent' && args[1] === 'send') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              status: 'accepted',
              delivery: 'admitted_submitted',
              mutation: { requestId: 'req_mutation_12345' },
            },
          }),
          stderr: '',
        }
      }
      if (args[0] === 'agent' && args[1] === 'wait') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { status: 'done', turn: 'own', outcome: 'success' },
          }),
          stderr: '',
        }
      }
      return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
    }

    const cliDeps = {
      execFile,
      resolveCli: async () => '/usr/local/bin/orca',
      env: {
        HOME: '/tmp/home',
        PATH: '/usr/bin',
        ORCA_AGENT_SESSION_ID: 'ambient-leak',
        ORCA_TERMINAL_HANDLE: 'term-leak',
        ORCA_ENVIRONMENT: 'remote',
      },
    }

    const sentOnly = await sendChatMessage(
      { orcaSessionId: 'sess-antigravity-1', text: '继续执行下一步' },
      cliDeps,
    )
    assert.equal(sentOnly.ok, true)
    if (sentOnly.ok) {
      assert.equal(sentOnly.requestId, 'req_mutation_12345')
    }

    calls.length = 0
    const sentAndWaited = await sendAndWaitChatMessage(
      { orcaSessionId: 'sess-antigravity-1', text: '核对 run-current', waitTimeoutSeconds: 60 },
      cliDeps,
    )
    assert.equal(sentAndWaited.ok, true)
    if (sentAndWaited.ok) {
      assert.equal(sentAndWaited.requestId, 'req_mutation_12345')
      assert.equal(sentAndWaited.waitResult?.status, 'done')
      assert.equal(sentAndWaited.waitResult?.outcome, 'success')
    }
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0]!.args.slice(0, 3), ['agent', 'send', 'orca_session_id:sess-antigravity-1'])
    assert.deepEqual(calls[1]!.args, ['agent', 'wait', 'req_mutation_12345', '--timeout', '60', '--environment', 'local', '--json'])
    // Ambient ORCA_* variables are stripped (empty env + --environment local)
    assert.equal(calls[0]!.env.ORCA_AGENT_SESSION_ID, undefined)
    assert.equal(calls[0]!.env.ORCA_TERMINAL_HANDLE, undefined)
    assert.equal(calls[1]!.env.ORCA_AGENT_SESSION_ID, undefined)

    // Direct check on buildCoordinatorHandoffPrompt invariant
    const prompt = buildCoordinatorHandoffPrompt({
      runId: 'run_xyz',
      planId: 'plan_xyz',
      planDir: '/tmp/plans/plan_xyz',
      objective: 'Test handoff',
      generation: 2,
      fromAgent: 'claude',
      toAgent: 'antigravity',
      reasonCode: '1308',
    })
    const cmds = prompt.match(/orca [^\n`]+/g) ?? []
    assert.equal(cmds[0], 'orca orchestration run-use --id run_xyz --json')
    assert.equal((prompt.match(/check --json/g) ?? []).length, 1)
  })
})
