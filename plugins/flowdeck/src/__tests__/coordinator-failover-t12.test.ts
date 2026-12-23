/**
 * plugins/flowdeck/src/__tests__/coordinator-failover-t12.test.ts —
 *   Spec #173 [T12]: Resend handoff prompt when failover successor's first turn fails to start:
 *   1. First-turn failure with real A4 transcript shape (prompt + `kind: "error"`,
 *      "Antigravity couldn't start. Send your message to try again."):
 *      - Exactly one `agent send <session> <text> --environment local --json`
 *      - Resent text equals handoff prompt verbatim
 *      - `handoff.json` appends a `trigger: "resend"` record (`resendAttempt: 1`)
 *      - Emits one notification
 *      - Writes ZERO cooldown
 *   2. Second failure: resends a second time (`resendAttempt: 2`, total 2 resends).
 *      Third failure:
 *      - When a next hop exists: launches next hop (`dsh`) via existing failover with
 *        `reasonCode: "successor_start_failed"`
 *      - When no next hop exists: stops cleanly, state is `successor_start_failed`
 *        ("接替者没有启动"), notifies once, and does NOT resend on any subsequent failure
 *   3. Successor with an assistant message in transcript: NEVER resends; later failures
 *      follow existing T9 failover/uncertain recognition chain
 *   4. `<planDir>/handoff-prompt.md` is written on handoff and matches the launched prompt
 *      verbatim; manual `steer({ kind: 'resend_coordinator_handoff' })` resends it verbatim
 *   5. Resend uses `agent send <session> <text>` without `--from`; plugin NEVER calls
 *      `orchestration check` or `inbox`
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createChatRegistry } from '../chat-registry.ts'
import { createNotificationController } from '../notifications.ts'
import type { ExecFileRunner } from '../orca-compat/cli-transport.ts'
import type {
  CoordinatorHandoffFile,
  FlowDeckConfigV1,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  PlanRunRecord,
} from '../orca-types.ts'
import { createOrchestrationService, HANDOFF_PROMPT_FILENAME } from '../orchestration.ts'
import { createPassiveCooldownProbeController } from '../passive-cooldown-probe.ts'
import { readPlanHandoffJson, readPlanRunJson } from '../routing/brief-builder.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import { DECISION_WAIT_TASK_TITLE } from '../routing/plan-principles.ts'

const REAL_ANTIGRAVITY_START_ERR = "Antigravity couldn't start. Send your message to try again."
const REAL_ANTIGRAVITY_MODELS_ERR =
  'Antigravity lost track of its models. Send your message again to restart it and continue this chat.'
const REAL_GLM_1308_TEXT =
  'API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-23 18:00:00 重置。][20261223130000abc]'
const BASE_NOW_MS = Date.parse('2026-12-23T17:37:00+08:00')
const FAKE_COMMIT = '0123456789abcdef0123456789abcdef01234567'

function makeCoordinatorConfig(fallbacks?: Array<{ agent: string; model: string; effort: string }>): FlowDeckConfigV1 {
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
          fallbacks: fallbacks ?? [
            { agent: 'antigravity', model: 'claude-opus-5-5', effort: 'medium' },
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
        models: [
          {
            id: 'claude-opus-4-7',
            resolvedModel: 'claude-opus-4-7',
            label: 'Opus',
            description: 'Opus',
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
            id: 'claude-opus-5-5',
            resolvedModel: 'claude-opus-5-5',
            label: 'Opus 5.5',
            description: 'Opus 5.5',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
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
            description: 'DeepSeek',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
            effortsKnown: true,
          },
        ],
      },
    ],
  }
}

interface FakeT12HarnessOptions {
  readonly dataDir: string
  readonly workspaceDir: string
  readonly initialRunId?: string
  readonly fallbacks?: Array<{ agent: string; model: string; effort: string }>
  readonly transcriptEntries: () => readonly Record<string, unknown>[]
  readonly lastAssistantMessage?: () => string | null
}

function createFakeT12Harness(opts: FakeT12HarnessOptions) {
  let clock = BASE_NOW_MS
  const now = () => {
    clock += 100
    return clock
  }
  const advanceClock = (ms: number) => {
    clock += ms
  }

  const cliInvocations: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = []
  const launchedChats: Array<{ agent: string; prompt: string; args: readonly string[]; sessionId: string }> = []
  const agentSends: Array<{ session: string; text: string; args: readonly string[] }> = []
  const sentNotifications: Array<{ title: string; body?: string }> = []
  let launchCounter = 0

  const workspace: LocalOrcaWorkspace = {
    id: 'ws-t12',
    name: 'Orca-plugin',
    path: opts.workspaceDir,
    branch: 'integrate/orchestration-reliability',
    kind: 'folder',
    projectId: 'proj-t12',
    hostId: 'local',
  }

  const chatRegistry = createChatRegistry({ dataDir: opts.dataDir })
  const cooldownStore = createCooldownStore({ dataDir: opts.dataDir, now })

  const notifications = createNotificationController({
    orca: {
      grantedCapabilities: ['notifications:show'],
      host: {
        has: (cap: string) => cap === 'notifications.show',
        call: async (_method: string, payload: unknown) => {
          const rec = payload as { title: string; body?: string }
          sentNotifications.push({ title: rec.title, body: rec.body })
          return { delivered: true }
        },
      } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
    },
    isEnabled: () => true,
    now,
  })

  const activeRunId = opts.initialRunId ?? 'run_t12_a4_001'
  let runExistsInOrca = false
  let currentSessionId = 'sess-coord-gen1-uuid'
  let currentAgent = 'claude'

  const execFile: ExecFileRunner = async (_file, args, execOpts) => {
    cliInvocations.push({ args: [...args], env: execOpts.env })

    // Strict invariants: never pass --from, never call orchestration check / inbox
    assert.equal(args.includes('--from'), false, `plugin must NEVER pass --from: ${args.join(' ')}`)
    assert.equal(
      args[0] === 'orchestration' && (args[1] === 'check' || args[1] === 'inbox'),
      false,
      `plugin must NEVER call orchestration check or inbox: ${args.join(' ')}`,
    )

    if (args[0] === 'agent' && args[1] === 'launch') {
      launchCounter += 1
      const agentIdx = args.indexOf('--agent')
      const promptIdx = args.indexOf('--prompt')
      const agent = agentIdx >= 0 ? args[agentIdx + 1]! : 'claude'
      const prompt = promptIdx >= 0 ? args[promptIdx + 1]! : ''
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

    if (args[0] === 'agent' && args[1] === 'send') {
      const session = args[2] ?? ''
      const text = args[3] ?? ''
      agentSends.push({ session, text, args: [...args] })
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            status: 'accepted',
            delivery: 'admitted_submitted',
            mutation: { requestId: `req_resend_${agentSends.length}` },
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
                title: '编排: T12 Successor Resend',
                updatedAt: now(),
              },
            ],
          },
        }),
        stderr: '',
      }
    }

    if (args[0] === 'agent' && args[1] === 'read') {
      const entries = opts.transcriptEntries()
      const lastAssistantMessage = opts.lastAssistantMessage ? opts.lastAssistantMessage() : ''
      return {
        stdout: JSON.stringify({
          ok: true,
          result: {
            agent: currentAgent,
            orcaSessionId: currentSessionId,
            kind: 'chat',
            state: 'done',
            lastAssistantMessage,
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
              ? [{ id: activeRunId, objective: 'T12 Successor Resend', updated_at: new Date(now()).toISOString() }]
              : [],
          },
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
              id: activeRunId,
              objective: 'T12 Successor Resend',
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
          result: {
            tasks: [
              { id: 'task_wait_gate', title: DECISION_WAIT_TASK_TITLE, status: 'pending' },
              { id: 'task_173', title: '[#173] 接替者补发交接提示词', status: 'in_progress' },
            ],
          },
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
    getConfig: () => makeCoordinatorConfig(opts.fallbacks),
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

  const setupFailoverToGen2 = async () => {
    const launched = await orchestration.launch({
      cwd: workspace.path,
      workspaceId: workspace.id,
      objective: 'T12 Successor Resend',
      integrationBranch: 'integrate/orchestration-reliability',
      baseCommit: FAKE_COMMIT,
      concurrencyCeiling: 2,
      tickets: [
        {
          ticketKey: '173',
          title: '接替者头一轮没启动时补发交接提示词',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          files: ['plugins/flowdeck/src/orchestration.ts'],
        },
      ],
    })
    assert.equal(launched.ok, true, launched.message)
    runExistsInOrca = true
    await orchestration.snapshot({ forceRefresh: true })

    // Hand over to generation 2 (antigravity) via steer (zero cooldown on claude, pure handoff)
    const handover = await orchestration.steer({
      runId: activeRunId,
      kind: 'handover_coordinator_now',
    })
    assert.equal(handover.ok, true, handover.message)
    assert.equal(handover.status, 'handed_over')
    assert.equal(handover.toAgent, 'antigravity')
    assert.equal(handover.generation, 2)

    const planDir = path.join(opts.dataDir, 'plans', launched.planId!)
    const successor = launchedChats[1]!
    assert.ok(successor, 'gen 2 successor chat must be launched')
    // Advance fake clock past 60s notification burst window after gen 1 -> gen 2 handover
    advanceClock(65_000)
    sentNotifications.length = 0
    return { planId: launched.planId!, planDir, successor }
  }

  return {
    orchestration,
    probeController,
    chatRegistry,
    cooldownStore,
    notifications,
    cliInvocations,
    launchedChats,
    agentSends,
    sentNotifications,
    activeRunId,
    advanceClock,
    getCurrentSessionId: () => currentSessionId,
    setupFailoverToGen2,
  }
}

describe('T12 (#173) Successor first-turn startup failure detection & verbatim handoff prompt resend', () => {
  it('writes handoff-prompt.md verbatim on handoff and resends once on real A4 first-turn error with trigger=resend, 1 notification, zero cooldown, and no --from/check/inbox', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-case1-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-ws1-'))
    try {
      let promptForTranscript = ''
      const h = createFakeT12Harness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [
          { kind: 'user', role: 'user', text: promptForTranscript },
          { kind: 'error', text: REAL_ANTIGRAVITY_START_ERR },
        ],
      })

      const { planDir, successor } = await h.setupFailoverToGen2()
      promptForTranscript = successor.prompt

      // Case 4: handoff-prompt.md written on handoff and equals launched prompt verbatim
      const promptFilePath = path.join(planDir, HANDOFF_PROMPT_FILENAME)
      const persistedPrompt = await fs.readFile(promptFilePath, 'utf8')
      assert.equal(persistedPrompt, successor.prompt, 'handoff-prompt.md must match launched prompt verbatim')

      const runGen2 = (await readPlanRunJson(planDir)) as PlanRunRecord
      assert.ok(runGen2.lastFailoverAt, 'run.json must record lastFailoverAt on failover')
      assert.equal(runGen2.coordinatorSessionId, successor.sessionId)

      // Case 1: First-turn failure with real A4 transcript shape -> 1 resend
      const probeRes = await h.probeController.probeNow({
        paneKey: `structured-agent-session-${successor.sessionId}:pane1`,
        sessionId: successor.sessionId,
        mainAgent: { state: 'done', outcome: 'failure' },
      })
      assert.equal(probeRes.applied, false, 'startup failure must not apply cooldown in passive probe')
      assert.equal(probeRes.hasAssistantMessage, false)

      // Exactly 1 `agent send <session> <verbatim prompt>` with --environment local --json and NO --from
      assert.equal(h.agentSends.length, 1, 'must call agent send exactly once')
      const sendCall = h.agentSends[0]!
      assert.equal(sendCall.session, `orca_session_id:${successor.sessionId}`)
      assert.equal(sendCall.text, successor.prompt, 'resent text must match handoff prompt verbatim')
      assert.deepEqual(sendCall.args.slice(0, 2), ['agent', 'send'])
      assert.ok(sendCall.args.includes('--environment') && sendCall.args[sendCall.args.indexOf('--environment') + 1] === 'local')
      assert.ok(sendCall.args.includes('--json'))
      assert.equal(sendCall.args.includes('--from'), false)

      // handoff.json appended a `trigger: "resend"` record with attempt = 1
      const handoff = (await readPlanHandoffJson(planDir)) as CoordinatorHandoffFile
      assert.equal(handoff.handoffs.length, 2)
      const resendRec = handoff.handoffs[1]!
      assert.equal(resendRec.trigger, 'resend')
      assert.equal(resendRec.resendAttempt, 1)
      assert.equal(resendRec.generation, 2)
      assert.equal(resendRec.reasonCode, 'successor_start_failed')
      assert.equal(resendRec.errorDetail, REAL_ANTIGRAVITY_START_ERR)

      // Exactly 1 notification mentioning resend attempt 1
      assert.equal(h.sentNotifications.length, 1)
      assert.ok(h.sentNotifications[0]!.title.includes('接替者没有启动'))
      assert.ok(h.sentNotifications[0]!.title.includes('第 1 次'))

      // ZERO cooldown written
      const coolSnap = await h.cooldownStore.getSnapshot()
      assert.equal(coolSnap.activeCount, 0, 'startup failure must NOT write any cooldown')

      // Never called orchestration check or inbox
      assert.equal(
        h.cliInvocations.some((c) => c.args[0] === 'orchestration' && (c.args[1] === 'check' || c.args[1] === 'inbox')),
        false,
      )
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('resends twice then automatically hands over to next hop (dsh) on 3rd failure with reasonCode=successor_start_failed', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-case2a-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-ws2a-'))
    try {
      const h = createFakeT12Harness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => [
          { kind: 'user', role: 'user', text: '' },
          {
            role: 'system',
            blocks: [{ failure: { kind: 'startFailed', detail: { text: REAL_ANTIGRAVITY_MODELS_ERR } } }],
          },
        ],
      })

      const { planDir, successor } = await h.setupFailoverToGen2()
      const payload = {
        paneKey: `structured-agent-session-${successor.sessionId}:pane1`,
        sessionId: successor.sessionId,
        mainAgent: { state: 'done', outcome: 'failure' },
      }

      // 1st failure -> resend #1
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 1)
      assert.equal(h.launchedChats.length, 2)

      // 2nd failure -> resend #2
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 2)
      assert.equal(h.launchedChats.length, 2)
      const handoffAfter2 = (await readPlanHandoffJson(planDir)) as CoordinatorHandoffFile
      assert.equal(handoffAfter2.handoffs[2]?.trigger, 'resend')
      assert.equal(handoffAfter2.handoffs[2]?.resendAttempt, 2)
      assert.equal(h.sentNotifications.length, 2)
      assert.ok(h.sentNotifications[1]!.title.includes('第 2 次'))

      // 3rd failure -> auto handover to next hop `dsh` (gen 3)
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 2, 'must NOT resend a 3rd time when handing over to next hop')
      assert.equal(h.launchedChats.length, 3, 'must launch next hop dsh on 3rd failure')
      const gen3 = h.launchedChats[2]!
      assert.equal(gen3.agent, 'dsh')

      const runGen3 = (await readPlanRunJson(planDir)) as PlanRunRecord
      assert.equal(runGen3.generation, 3)
      assert.equal(runGen3.coordinatorAgent, 'dsh')
      assert.equal(runGen3.coordinatorSessionId, gen3.sessionId)

      const handoffAfter3 = (await readPlanHandoffJson(planDir)) as CoordinatorHandoffFile
      const failoverRec = handoffAfter3.handoffs[3]!
      assert.equal(failoverRec.trigger, 'auto')
      assert.equal(failoverRec.generation, 3)
      assert.equal(failoverRec.fromAgent, 'antigravity')
      assert.equal(failoverRec.toAgent, 'dsh')
      assert.equal(failoverRec.reasonCode, 'successor_start_failed')

      // handoff-prompt.md updated verbatim to gen 3 prompt
      const persistedGen3Prompt = await fs.readFile(path.join(planDir, HANDOFF_PROMPT_FILENAME), 'utf8')
      assert.equal(persistedGen3Prompt, gen3.prompt)

      // Still ZERO cooldown written
      assert.equal((await h.cooldownStore.getSnapshot()).activeCount, 0)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('stops with state=successor_start_failed, emits 1 notification, stops resending when no next hop exists, and allows manual steer resend', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-case2b-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-ws2b-'))
    try {
      // Only antigravity in fallback chain -> NO next hop after antigravity!
      const h = createFakeT12Harness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        fallbacks: [{ agent: 'antigravity', model: 'claude-opus-5-5', effort: 'medium' }],
        transcriptEntries: () => [
          { kind: 'user', role: 'user', text: 'handoff' },
          { kind: 'error', text: '⚠ failed to construct executor: plan model not found' },
        ],
      })

      const { planDir, successor } = await h.setupFailoverToGen2()
      const payload = {
        paneKey: `structured-agent-session-${successor.sessionId}:pane1`,
        sessionId: successor.sessionId,
        mainAgent: { state: 'done', outcome: 'failure' },
      }

      // 1st & 2nd failures -> 2 resends
      await h.probeController.probeNow(payload)
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 2)
      assert.equal(h.sentNotifications.length, 2)

      // 3rd failure -> no next hop -> stops, state = successor_start_failed, 1 notification
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 2, 'must NOT resend on 3rd failure')
      assert.equal(h.launchedChats.length, 2, 'must NOT launch any unconfigured engine')
      assert.equal(h.sentNotifications.length, 3)
      assert.equal(h.sentNotifications[2]!.title, '接替者没有启动')

      const snapStopped = await h.orchestration.snapshot({ forceRefresh: true })
      const runSummary = snapStopped.runs.find((r) => r.runId === h.activeRunId)
      assert.equal(runSummary?.coordinatorFailover?.state, 'successor_start_failed')
      assert.ok(runSummary?.coordinatorFailover?.message?.includes('接替者没有启动'))

      // 4th failure after stopping -> no more resend, no extra notification
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 2, 'must NOT resend after stopping')
      assert.equal(h.sentNotifications.length, 3, 'must NOT spam notifications after stopping')

      // Still ZERO cooldown written
      assert.equal((await h.cooldownStore.getSnapshot()).activeCount, 0)

      // Manual button click via steer({ kind: 'resend_coordinator_handoff' }) resends verbatim handoff-prompt.md
      const manualResend = await h.orchestration.steer({
        runId: h.activeRunId,
        kind: 'resend_coordinator_handoff',
      })
      assert.equal(manualResend.ok, true, manualResend.message)
      assert.equal(manualResend.status, 'sent')
      assert.equal(manualResend.mode, 'resend_coordinator_handoff')
      assert.equal(manualResend.resendAttempt, 3)
      assert.equal(h.agentSends.length, 3)
      assert.equal(h.agentSends[2]!.text, successor.prompt)
      assert.equal(h.agentSends[2]!.args.includes('--from'), false)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('does NOT resend when successor first turn already produced an assistant message, and routes subsequent failures through existing T9 chain', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-case3-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t12-ws3-'))
    try {
      let currentTranscript: Record<string, unknown>[] = [
        { kind: 'user', role: 'user', text: 'handoff' },
        { kind: 'message', role: 'assistant', text: '已执行 run-use 并接管本次运行。' },
        { kind: 'error', text: REAL_ANTIGRAVITY_START_ERR },
      ]
      const h = createFakeT12Harness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        transcriptEntries: () => currentTranscript,
      })

      const { successor } = await h.setupFailoverToGen2()
      const payload = {
        paneKey: `structured-agent-session-${successor.sessionId}:pane1`,
        sessionId: successor.sessionId,
        mainAgent: { state: 'done', outcome: 'failure' },
      }

      // Transcript has an assistant message -> must NOT resend; unrecognized error goes to T9 uncertain_attention
      const probeRes = await h.probeController.probeNow(payload)
      assert.equal(probeRes.hasAssistantMessage, true)
      assert.equal(h.agentSends.length, 0, 'must NOT resend once assistant message exists')
      assert.equal(h.launchedChats.length, 2, 'unrecognized error after startup must not auto-failover')
      const snapUncertain = await h.orchestration.snapshot({ forceRefresh: true })
      assert.equal(
        snapUncertain.runs.find((r) => r.runId === h.activeRunId)?.coordinatorFailover?.state,
        'uncertain_attention',
      )

      // Later genuine quota error (1308) follows existing T9 cooldown + failover chain
      // (simulate claude already cooled from gen 1 quota limit so next eligible hop is dsh)
      await h.cooldownStore.setCooldown({
        agent: 'claude',
        reasonKind: 'usage_limit',
        preset: '60m',
        message: 'gen 1 quota limit',
      })
      currentTranscript = [
        { kind: 'message', role: 'assistant', text: '正在检查工作树状态。' },
        { kind: 'error', text: REAL_GLM_1308_TEXT },
      ]
      await h.probeController.probeNow(payload)
      assert.equal(h.agentSends.length, 0, 'quota error after startup must NOT resend')
      assert.equal(h.launchedChats.length, 3, 'quota error after startup must failover to dsh via T9')
      assert.equal(h.launchedChats[2]!.agent, 'dsh')
      assert.equal(
        (await h.cooldownStore.getSnapshot()).entries.some((e) => e.key === 'agent:antigravity'),
        true,
        'T9 quota failure must write cooldown for antigravity',
      )
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })
})
