/**
 * plugins/flowdeck/src/__tests__/usage-quota.test.ts —
 *   W2-6 (#180): GLM 用量主动轮询与提前交接（全离线，fetch 注入，绝不访问公网）：
 *   1. parseUsageQuotaResponse：仅 TOKENS_LIMIT 条目参与判定；>= 80 触发并透传 nextResetTime；
 *      < 80 / 非 200 / 非 JSON / limits 空 / 无 TOKENS_LIMIT 条目一律不触发。
 *   2. usage-key.json 存取：0600 权限；空值清除即删文件。
 *   3. Poller 门控：未配置密钥、无在 watch 名单中的运行时不发请求；触发时对每个 run 回调。
 *   4. handleQuotaUsageHandoff：先写 agent:claude 冷却（resetsAt=nextResetTime），再走既有交接流程，
 *      接替者落在反重力备用跳；handoff.json 带 reasonCode=glm_quota_80；旧协调者被标记已故障转移。
 *   5. 边界：未登记 run、运行已完成、钉住引擎均不交接。
 *   6. listQuotaWatchRuns：只保留 claude/GLM 协调者 + 有未完成工作的运行；钉住的被排除。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createChatRegistry } from '../chat-registry.ts'
import { createNotificationController } from '../notifications.ts'
import type { ExecFileRunner } from '../orca-compat/cli-transport.ts'
import type { FlowDeckConfigV1, LocalOrcaWorkspace, OrcaAgentCatalog, PlanRunRecord } from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import { readPlanHandoffJson, readPlanRunJson, writePlanRunJson } from '../routing/brief-builder.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'
import { createCooldownStore } from '../routing/cooldown-store.ts'
import { DECISION_WAIT_TASK_TITLE } from '../routing/plan-principles.ts'
import {
  GLM_USAGE_QUOTA_URL,
  createUsageQuotaPoller,
  parseUsageQuotaResponse,
  readUsageKey,
  resolveUsageKeyPath,
  writeUsageKey,
  type UsageQuotaPollOutcome,
} from '../usage-quota.ts'

const FAKE_COMMIT = '0123456789abcdef0123456789abcdef01234567'
const BASE_NOW_MS = Date.parse('2026-12-24T12:00:00+08:00')

function quotaBody(percentage: number, nextResetTime?: number): string {
  return JSON.stringify({
    code: 200,
    success: true,
    data: {
      level: 'pro',
      limits: [
        { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 42, nextResetTime: BASE_NOW_MS + 3600_000 },
        {
          type: 'TOKENS_LIMIT',
          unit: 3,
          number: 5,
          percentage,
          ...(nextResetTime !== undefined ? { nextResetTime } : {}),
        },
      ],
    },
  })
}

describe('W2-6 (#180) parseUsageQuotaResponse', () => {
  it('triggers only on TOKENS_LIMIT >= 80 and passes nextResetTime through', () => {
    const resets = BASE_NOW_MS + 5 * 3600_000
    const hit = parseUsageQuotaResponse(200, quotaBody(80, resets))
    assert.equal(hit.ok, true)
    assert.equal(hit.triggered, true)
    assert.equal(hit.maxPercentage, 80)
    assert.equal(hit.resetsAtMs, resets)
  })

  it('does not trigger below 80, or on non-200 / invalid JSON / empty limits / missing TOKENS_LIMIT', () => {
    assert.equal(parseUsageQuotaResponse(200, quotaBody(79, BASE_NOW_MS)).triggered, false)
    assert.equal(parseUsageQuotaResponse(429, quotaBody(95)).ok, false)
    assert.equal(parseUsageQuotaResponse(200, 'not json').ok, false)
    assert.equal(parseUsageQuotaResponse(200, JSON.stringify({ code: 200, data: { limits: [] } })).ok, false)
    const noTokens = parseUsageQuotaResponse(
      200,
      JSON.stringify({ code: 200, data: { limits: [{ type: 'TIME_LIMIT', percentage: 99 }] } }),
    )
    assert.equal(noTokens.ok, false)
    assert.equal(noTokens.reason, 'no_token_limit_entries')
  })

  it('ignores invalid nextResetTime', () => {
    const hit = parseUsageQuotaResponse(200, quotaBody(90, Number.NaN))
    assert.equal(hit.ok, true)
    assert.equal(hit.triggered, true)
    assert.equal(hit.resetsAtMs, null)
  })
})

describe('W2-6 (#180) usage key store', () => {
  it('writes 0600, reads back, and clears by deleting the file', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-key-'))
    try {
      assert.equal(await readUsageKey(tmp), '')
      await writeUsageKey(tmp, '  sk-test-key-123  ')
      const stat = await fs.stat(resolveUsageKeyPath(tmp))
      assert.equal(stat.mode & 0o777, 0o600)
      assert.equal(await readUsageKey(tmp), 'sk-test-key-123')
      await writeUsageKey(tmp, null)
      await assert.rejects(() => fs.access(resolveUsageKeyPath(tmp)))
      assert.equal(await readUsageKey(tmp), '')
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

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

interface QuotaHarnessOptions {
  readonly dataDir: string
  readonly workspaceDir: string
  readonly tasks?: () => readonly Record<string, unknown>[]
  readonly workers?: () => readonly Record<string, unknown>[]
  readonly gates?: () => readonly Record<string, unknown>[]
}

function createQuotaHarness(opts: QuotaHarnessOptions) {
  let clock = BASE_NOW_MS
  const now = () => {
    clock += 100
    return clock
  }
  const eventTimeline: string[] = []
  const launchedChats: Array<{ agent: string; prompt: string }> = []
  let launchCounter = 0
  let runExistsInOrca = false
  const activeRunId = 'run_w26_live_001'
  let currentSessionId = 'sess-coord-gen1-uuid'
  let currentAgent = 'claude'

  const workspace: LocalOrcaWorkspace = {
    id: 'ws-w26',
    name: 'Orca-plugin',
    path: opts.workspaceDir,
    branch: 'integrate/orchestration-reliability-wave2',
    kind: 'folder',
    projectId: 'proj-w26',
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
        call: async () => ({ delivered: true }),
      } as unknown as Parameters<typeof createNotificationController>[0]['orca']['host'],
    },
    isEnabled: () => true,
    now,
  })

  const execFile: ExecFileRunner = async (_file, args, _execOpts) => {
    if (args[0] === 'agent' && args[1] === 'launch') {
      launchCounter += 1
      const agentIdx = args.indexOf('--agent')
      const promptIdx = args.indexOf('--prompt')
      const agent = agentIdx >= 0 ? args[agentIdx + 1]! : 'claude'
      const prompt = promptIdx >= 0 ? args[promptIdx + 1]! : ''
      const sid = launchCounter === 1 ? currentSessionId : `sess-coord-gen${launchCounter}-uuid`
      currentSessionId = sid
      currentAgent = agent
      launchedChats.push({ agent, prompt })
      eventTimeline.push(`agent_launch:${agent}`)
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { outcome: { kind: 'chat', sessionId: sid }, prompt: { outcome: 'journaled' } },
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
                title: '编排: W2-6 Quota Handover Test',
                updatedAt: now(),
              },
            ],
          },
        }),
        stderr: '',
      }
    }
    if (args[0] === 'agent' && args[1] === 'read') {
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { agent: currentAgent, orcaSessionId: currentSessionId, kind: 'chat', entries: [] },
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
              ? [{ id: activeRunId, objective: 'W2-6 Quota Handover Test', updated_at: new Date(now()).toISOString() }]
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
              objective: 'W2-6 Quota Handover Test',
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
          result: { status: 'accepted', delivery: 'admitted_submitted', mutation: { requestId: 'req_w26_001' } },
        }),
        stderr: '',
      }
    }
    if (args[0] === 'agent' && args[1] === 'wait') {
      return { stdout: JSON.stringify({ ok: true, result: { status: 'done', turn: 'own', outcome: 'success' } }), stderr: '' }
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

  const launchInitialCoordinator = async () => {
    const res = await orchestration.launch({
      cwd: workspace.path,
      workspaceId: workspace.id,
      objective: 'W2-6 Quota Handover Test',
      integrationBranch: 'integrate/orchestration-reliability-wave2',
      baseCommit: FAKE_COMMIT,
      concurrencyCeiling: 2,
      tickets: [
        {
          ticketKey: '101',
          title: '实现核心逻辑',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          files: ['plugins/flowdeck/src/usage-quota.ts'],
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
    chatRegistry,
    cooldownStore,
    eventTimeline,
    launchedChats,
    activeRunId,
    workspace,
    launchInitialCoordinator,
    reconcileRun,
  }
}

describe('W2-6 (#180) poller gating & trigger', () => {
  it('does not fetch without a key or without watch runs; fetches once per tick when both exist', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-poll-'))
    try {
      let fetchCalls = 0
      let seenUrl = ''
      const poller = createUsageQuotaPoller({
        dataDir: tmpData,
        listWatchRuns: async () => [{ runId: 'run_1', coordinatorAgent: 'claude' }],
        onQuotaExceeded: async () => {},
        fetchFn: (async (url: unknown) => {
          fetchCalls += 1
          seenUrl = String(url)
          return new Response(quotaBody(50), { status: 200 })
        }) as typeof fetch,
      })

      const noKey = await poller.tick()
      assert.deepEqual(noKey, { fetched: false, reason: 'no_api_key' })
      assert.equal(fetchCalls, 0)

      await writeUsageKey(tmpData, 'sk-test-key-123')
      const below = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(below.ok, true)
      assert.equal(below.triggered, false)
      assert.equal(fetchCalls, 1)
      assert.equal(seenUrl, GLM_USAGE_QUOTA_URL)

      const noRuns = createUsageQuotaPoller({
        dataDir: tmpData,
        listWatchRuns: async () => [],
        onQuotaExceeded: async () => {},
        fetchFn: (async () => {
          fetchCalls += 1
          return new Response(quotaBody(95), { status: 200 })
        }) as typeof fetch,
      })
      const skipped = await noRuns.tick()
      assert.deepEqual(skipped, { fetched: false, reason: 'no_watch_runs' })
      assert.equal(fetchCalls, 1)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('triggers onQuotaExceeded for each watch run only when a TOKENS_LIMIT entry hits 80', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-trig-'))
    try {
      await writeUsageKey(tmpData, 'sk-test-key-123')
      const exceeded: Array<{ runId: string; percentage: number; resetsAtMs: number | null }> = []
      const resets = BASE_NOW_MS + 3600_000
      let body = quotaBody(95, resets)
      let status = 200
      const poller = createUsageQuotaPoller({
        dataDir: tmpData,
        listWatchRuns: async () => [
          { runId: 'run_1', coordinatorAgent: 'claude' },
          { runId: 'run_2', coordinatorAgent: 'claude' },
        ],
        onQuotaExceeded: async (run, args) => {
          exceeded.push({ runId: run.runId, percentage: args.percentage, resetsAtMs: args.resetsAtMs })
        },
        fetchFn: (async () => new Response(body, { status })) as typeof fetch,
      })

      status = 502
      body = quotaBody(95, resets)
      const bad = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(bad.ok, false)
      assert.equal(exceeded.length, 0)

      status = 200
      body = quotaBody(79, resets)
      const below = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(below.triggered, false)
      assert.equal(exceeded.length, 0)

      body = JSON.stringify({ code: 200, data: { limits: [] } })
      const empty = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(empty.ok, false)
      assert.equal(exceeded.length, 0)

      body = quotaBody(88, resets)
      const hit = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(hit.triggered, true)
      assert.deepEqual(exceeded, [
        { runId: 'run_1', percentage: 88, resetsAtMs: resets },
        { runId: 'run_2', percentage: 88, resetsAtMs: resets },
      ])
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('treats a rejecting fetch (network error / abort timeout) as no-trigger', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-err-'))
    try {
      await writeUsageKey(tmpData, 'sk-test-key-123')
      const poller = createUsageQuotaPoller({
        dataDir: tmpData,
        listWatchRuns: async () => [{ runId: 'run_1', coordinatorAgent: 'claude' }],
        onQuotaExceeded: async () => {
          throw new Error('must not be called')
        },
        fetchFn: (async () => {
          throw new Error('network down')
        }) as typeof fetch,
      })
      const res = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(res.ok, false)
      assert.equal(res.reason, 'fetch_error')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})

describe('W2-6 (#180) handleQuotaUsageHandoff end-to-end (fake CLI, offline)', () => {
  it('writes agent:claude cooldown with nextResetTime FIRST, hands over to the antigravity fallback hop, records glm_quota_80', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-hand-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-ws-'))
    try {
      const h = createQuotaHarness({ dataDir: tmpData, workspaceDir: tmpWs })
      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      const resetsAtMs = BASE_NOW_MS + 5 * 3600_000
      h.eventTimeline.length = 0
      const res = await h.orchestration.handleQuotaUsageHandoff({
        runId: h.activeRunId,
        percentage: 85,
        resetsAtMs,
      })
      assert.equal(res.handled, true, `action=${res.action} reason=${res.skippedReason ?? res.message}`)
      assert.equal(res.action, 'handed_over')
      assert.equal(res.toAgent, 'antigravity')

      // 冷却先于交接，resetsAt 以接口 nextResetTime 为准（窗口内不受 24h 截断影响；store 加 30s 抖动）
      assert.ok(h.eventTimeline[0]?.startsWith('cooldown_set:agent:claude'), h.eventTimeline.join(' | '))
      assert.ok(h.eventTimeline.indexOf(h.eventTimeline.find((e) => e.startsWith('agent_launch')) ?? '') > 0)
      const snap = await h.cooldownStore.getSnapshot()
      const claudeCooldown = snap.entries.find((e) => e.key === 'agent:claude')
      assert.ok(claudeCooldown, 'expected agent:claude cooldown')
      assert.equal(claudeCooldown.expiresAt, resetsAtMs + 30_000)
      assert.equal(claudeCooldown.resetsAtSource, 'provider')

      // 接替者落在反重力备用跳；旧协调者被标记已故障转移；handoff.json 带 glm_quota_80
      // launchedChats[0] 是初始协调者启动，接替者是 [1]
      assert.equal(h.launchedChats[1]?.agent, 'antigravity')
      const runAfter = await readPlanRunJson(planDir)
      assert.equal(runAfter?.coordinatorAgent, 'antigravity')
      assert.equal(runAfter?.generation, 2)
      const oldChat = h.chatRegistry.resolveChatByHandle('sess-coord-gen1-uuid')
      assert.equal(oldChat?.failedOver, true)
      const handoff = await readPlanHandoffJson(planDir)
      assert.ok(handoff && handoff.handoffs.length === 1)
      assert.equal(handoff.handoffs[0]?.reasonCode, 'glm_quota_80')
      assert.equal(handoff.handoffs[0]?.trigger, 'auto')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('skips unregistered runs and completed runs without cooldown or handoff', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-edge-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-ws2-'))
    try {
      const h = createQuotaHarness({
        dataDir: tmpData,
        workspaceDir: tmpWs,
        tasks: () => [{ id: 'task_101', title: '[#101] 已完成', status: 'completed' }],
        gates: () => [],
      })
      await h.launchInitialCoordinator()
      await h.reconcileRun()

      const unregistered = await h.orchestration.handleQuotaUsageHandoff({
        runId: 'run_missing',
        percentage: 90,
        resetsAtMs: null,
      })
      assert.equal(unregistered.action, 'skipped')
      assert.equal(unregistered.skippedReason, 'not_registered_coordinator')

      const completed = await h.orchestration.handleQuotaUsageHandoff({
        runId: h.activeRunId,
        percentage: 90,
        resetsAtMs: null,
      })
      assert.equal(completed.action, 'skipped')
      assert.equal(completed.skippedReason, 'no_open_work')
      assert.equal(h.launchedChats.length, 1, 'must not launch a successor')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('pinned coordinators get pinned_blocked, never a successor launch', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-pin-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-ws5-'))
    try {
      const h = createQuotaHarness({ dataDir: tmpData, workspaceDir: tmpWs })
      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      const record = await readPlanRunJson(planDir)
      assert.ok(record)
      await writePlanRunJson(planDir, { ...record, pinned: true } as PlanRunRecord)
      const pinnedRes = await h.orchestration.handleQuotaUsageHandoff({
        runId: h.activeRunId,
        percentage: 90,
        resetsAtMs: null,
      })
      assert.equal(pinnedRes.action, 'pinned_blocked')
      assert.equal(h.launchedChats.length, 1, 'must not launch a successor')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('listQuotaWatchRuns keeps only claude-coordinated runs with open work and excludes pinned runs', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-list-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-ws3-'))
    try {
      const h = createQuotaHarness({ dataDir: tmpData, workspaceDir: tmpWs })
      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()

      const watch = await h.orchestration.listQuotaWatchRuns()
      assert.deepEqual(watch, [{ runId: h.activeRunId, coordinatorAgent: 'claude' }])

      const record = await readPlanRunJson(planDir)
      assert.ok(record)
      await writePlanRunJson(planDir, { ...record, pinned: true } as PlanRunRecord)
      const afterPin = await h.orchestration.listQuotaWatchRuns()
      assert.deepEqual(afterPin, [])
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('full offline chain: poller tick with mocked 80% response drives the real handoff to antigravity', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-e2e-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w2-6-ws4-'))
    try {
      const h = createQuotaHarness({ dataDir: tmpData, workspaceDir: tmpWs })
      const launched = await h.launchInitialCoordinator()
      const planDir = path.join(tmpData, 'plans', launched.planId!)
      await h.reconcileRun()
      await writeUsageKey(tmpData, 'sk-test-key-123')

      const resets = BASE_NOW_MS + 5 * 3600_000
      const poller = createUsageQuotaPoller({
        dataDir: tmpData,
        listWatchRuns: () => h.orchestration.listQuotaWatchRuns(),
        onQuotaExceeded: async (run, args) => {
          await h.orchestration.handleQuotaUsageHandoff({ runId: run.runId, percentage: args.percentage, resetsAtMs: args.resetsAtMs })
        },
        fetchFn: (async () => new Response(quotaBody(81, resets), { status: 200 })) as typeof fetch,
      })
      const outcome = (await poller.tick()) as UsageQuotaPollOutcome
      assert.equal(outcome.triggered, true)

      const runAfter = await readPlanRunJson(planDir)
      assert.equal(runAfter?.coordinatorAgent, 'antigravity')
      assert.equal(h.launchedChats[1]?.agent, 'antigravity')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })
})
