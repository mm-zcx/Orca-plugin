import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, describe, test } from 'orca/testing'
import {
  classifyOrcaDispatchFailure,
  classifyPathBPreLaunchFailure,
} from './orca-dispatcher.js'
import { createRouterService } from './router-service.js'
import { readTarEvents } from './tar-log.js'

const PLUGIN_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..')

async function withTempDir(fn: (ctx: { root: string; dataDir: string; workspace: string }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-path-b-test-'))
  const dataDir = path.join(root, 'data')
  const workspace = path.join(root, 'repo')
  await fs.mkdir(path.join(workspace, '.git'), { recursive: true })
  try {
    await fn({ root, dataDir, workspace })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

const MULTI_AGENT_CATALOG = {
  probedAt: Date.now(),
  source: 'orca-cli',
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
          id: 'claude-opus-4-6',
          resolvedModel: 'claude-opus-4-6',
          label: 'Claude Opus 4.6',
          description: 'Deep',
          isDefault: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
          chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }],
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
          id: 'gpt-5.4',
          resolvedModel: 'gpt-5.4',
          label: 'GPT-5.4',
          description: 'Backup',
          isDefault: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
        },
      ],
    },
    {
      id: 'dsh',
      name: 'DeepSeek Harness',
      isDefault: false,
      available: true,
      unavailableReason: null,
      supportsModel: true,
      models: [
        {
          id: 'deepseek-v4',
          resolvedModel: 'deepseek-v4',
          label: 'DeepSeek v4',
          description: 'Chat model',
          isDefault: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
          ],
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
          id: 'openai/gpt-5.4',
          resolvedModel: 'openai/gpt-5.4',
          label: 'OpenCode GPT-5.4',
          description: 'OpenCode',
          isDefault: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
          ],
        },
      ],
    },
  ],
}

type DispatchCall = Record<string, unknown>
type DispatchHandler = (req: DispatchCall) => Promise<Record<string, unknown>> | Record<string, unknown>

function makePathBService(
  ctx: { dataDir: string; workspace: string },
  {
    hostId = 'local',
    catalog = MULTI_AGENT_CATALOG,
    concurrencyByAgent = {} as Record<string, { working: number; starting?: number; waiting?: number }>,
    dispatchHandler = (async (req: DispatchCall) => ({
      ok: true,
      mode: req.workspaceIsolation === 'new-child' ? 'worktree' : 'launch',
      surface: req.surface || null,
      terminalId: `term-${String(req.agent)}`,
      workspaceId: 'ws-local',
      workspacePath: ctx.workspace,
      surfaceKind: req.surface === 'chat' ? 'chat' : 'terminal',
      sessionHandle: req.surface === 'chat' ? `orca_session_id:${String(req.agent)}` : null,
      promptDelivered: true,
    })) as DispatchHandler,
    now = Date.now,
  } = {},
) {
  const calls: DispatchCall[] = []
  const service = createRouterService({
    pluginRoot: PLUGIN_ROOT,
    dataDir: ctx.dataDir,
    hostBridge: {
      now,
      getFocusedWorkspace: async () => ({
        workspaceId: 'ws-local',
        hostId,
        kind: hostId === 'local' ? 'worktree' : 'environment',
        name: 'demo-repo',
        branch: 'main',
        path: ctx.workspace,
      }),
      probeAgentCatalog: async () => catalog,
      getConcurrencySnapshot: async () => ({
        probedAt: now(),
        workingByAgent: Object.fromEntries(
          Object.entries(concurrencyByAgent).map(([k, v]) => [k, v.working || 0]),
        ),
        startingByAgent: Object.fromEntries(
          Object.entries(concurrencyByAgent).map(([k, v]) => [k, v.starting || 0]),
        ),
        waitingByAgent: Object.fromEntries(
          Object.entries(concurrencyByAgent).map(([k, v]) => [k, v.waiting || 0]),
        ),
        omittedHostIds: [],
        sourceErrors: [],
      }),
      dispatch: async (req: DispatchCall) => {
        calls.push(req)
        return dispatchHandler(req)
      },
    } as Record<string, unknown>,
  })
  return { service, calls }
}

describe('T4 · Path B Pre-Launch Failure Classifier (orca-dispatcher.js)', () => {
  test('splits uncertain/timeout, workspace errors, and deterministic Agent-level pre-launch refusals accurately', () => {
    // 1. Uncertain / timeout / replayed / worktreeCreateOutcome=unknown / hasLaunchHandle -> halt_uncertain
    const uncertainReceipts = [
      classifyOrcaDispatchFailure({ parsed: { ok: false, error: { code: 'agent_session_operation_unknown', message: 'unknown op' } } }),
      classifyOrcaDispatchFailure({ parsed: { ok: false, error: { code: 'agent_session_operation_expired', message: 'expired op' } } }),
      classifyOrcaDispatchFailure({ parsed: { ok: false, error: { code: 'invalid_argument', message: 'bad', data: { worktreeCreateOutcome: 'unknown' } } } }),
      classifyOrcaDispatchFailure({ parsed: { ok: false, error: { code: 'not_installed', message: 'missing', data: { replayed: true } } } }),
      classifyOrcaDispatchFailure({ parsed: { ok: false, error: { code: 'not_installed', message: 'missing', data: { terminalId: 'term-leak-1' } } } }),
      classifyOrcaDispatchFailure({ err: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }),
    ]
    for (const c of uncertainReceipts) {
      assert.equal(c.uncertain, true, JSON.stringify(c))
      const split = classifyPathBPreLaunchFailure(c)
      assert.equal(split.action, 'halt_uncertain', JSON.stringify(split))
      assert.equal(split.shouldAdvance, false)
      assert.equal(split.writeCooldown, false)
    }

    // 2. Workspace-level errors -> abort_workspace (no advance, no cooldown)
    for (const wsErr of [
      { errorClass: 'pre-launch', errorCode: 'NOT_A_GIT_REPO', uncertain: false, error: 'not a git repo' },
      { errorClass: 'pre-launch', errorCode: 'LINEAGE_PARENT_AMBIGUOUS', uncertain: false, error: 'ambiguous parent' },
      { errorClass: 'pre-launch', errorCode: 'selector_not_found', uncertain: false, error: 'selector missing' },
      { errorClass: 'pre-launch', errorCode: 'unknown_flag', uncertain: false, error: 'Setup decision required' },
    ]) {
      const split = classifyPathBPreLaunchFailure(wsErr)
      assert.equal(split.action, 'abort_workspace', JSON.stringify(wsErr))
      assert.equal(split.shouldAdvance, false)
      assert.equal(split.writeCooldown, false)
    }

    // 3. Agent-level CLI missing / auth -> advance_next_hop WITH auto_prelaunch cooldown
    for (const code of ['not_installed', 'worker_agent_unavailable', 'ENOENT', 'authentication_required', 'authentication_unconfigured', 'unauthorized']) {
      const parsed = classifyOrcaDispatchFailure({
        parsed: { ok: false, error: { code, message: `${code} error` } },
      })
      assert.equal(parsed.uncertain, false, code)
      assert.equal(parsed.errorClass, 'pre-launch', code)
      const split = classifyPathBPreLaunchFailure(parsed)
      assert.equal(split.action, 'advance_next_hop', code)
      assert.equal(split.shouldAdvance, true, code)
      assert.equal(split.writeCooldown, true, code)
    }

    // 4. Agent-level capability/param mismatch -> advance_next_hop WITHOUT cooldown
    for (const code of ['capability_unsupported', 'incompatible_runtime', 'invalid_argument']) {
      const parsed = classifyOrcaDispatchFailure({
        parsed: { ok: false, error: { code, message: `${code} error` } },
      })
      assert.equal(parsed.uncertain, false, code)
      const split = classifyPathBPreLaunchFailure(parsed)
      assert.equal(split.action, 'advance_next_hop', code)
      assert.equal(split.shouldAdvance, true, code)
      assert.equal(split.writeCooldown, false, code)
    }
  })
})

describe('T4 · Path B Quick/Confirm Dispatch Failover State Machine (router-service.js)', () => {
  test('Quick Dispatch skips cooled/cap_full primary in preflight, discloses failover, enforces per-hop Surface fidelity, and logs failover_switched', async () => {
    await withTempDir(async (ctx) => {
      const { service, calls } = makePathBService(ctx, {
        concurrencyByAgent: { claude: { working: 2 } },
      })
      await service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [
                  { agent: 'dsh', model: 'deepseek-v4', effort: 'high' },
                  { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
                ],
              },
            },
            agentPolicies: {
              claude: { maxConcurrent: 2, overflowPolicy: 'spillover' },
            },
          },
        },
      })

      const res = await service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: '审查登录模块',
      }) as Record<string, unknown>

      assert.equal(res.ok, true, JSON.stringify(res))
      assert.equal(calls.length, 1)
      // Spillover picked hop 1 (`dsh`), and independent per-hop fidelity added `--surface chat`
      assert.equal(calls[0].agent, 'dsh')
      assert.equal(calls[0].model, 'deepseek-v4')
      assert.equal(calls[0].effort, 'high')
      assert.equal(calls[0].surface, 'chat')

      const disclosure = res.failoverDisclosure as Record<string, unknown>
      assert.ok(disclosure)
      assert.equal(disclosure.switched, true)
      assert.equal(disclosure.stage, 'preflight')
      assert.equal((disclosure.from as { agent: string }).agent, 'claude')
      assert.equal((disclosure.to as { agent: string; hopIndex: number; surface: string }).agent, 'dsh')
      assert.equal((disclosure.to as { hopIndex: number }).hopIndex, 1)
      assert.equal((disclosure.to as { surface: string }).surface, 'chat')
      assert.equal(disclosure.reasonCode, 'cap_full')
      assert.match(String(disclosure.reasonSummary), /并发已满/)

      const events = await readTarEvents(ctx.dataDir, { limit: 20 }) as Array<Record<string, unknown>>
      const switchEvents = events.filter((e) => e.event === 'failover_switched')
      assert.equal(switchEvents.length, 1)
      assert.equal(switchEvents[0].path, 'path_b_quick_dispatch')
      assert.equal(switchEvents[0].fromAgent, 'claude')
      assert.equal(switchEvents[0].toAgent, 'dsh')
      assert.equal(switchEvents[0].toHopIndex, 1)
      assert.equal(switchEvents[0].reasonCode, 'cap_full')
    })
  })

  test('Quick Dispatch returns requiresConfirmation on serialized_all_full and degraded_all_cooled without launching silently', async () => {
    await withTempDir(async (ctx) => {
      // Case 1: All candidates at concurrency cap
      const fullSetup = makePathBService(ctx, {
        concurrencyByAgent: { claude: { working: 1 }, codex: { working: 1 } },
      })
      await fullSetup.service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
              },
            },
            agentPolicies: {
              claude: { maxConcurrent: 1, overflowPolicy: 'spillover' },
              codex: { maxConcurrent: 1, overflowPolicy: 'spillover' },
            },
          },
        },
      })

      const fullRes = await fullSetup.service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: '检查并发上限',
      }) as Record<string, unknown>

      assert.equal(fullRes.ok, false)
      assert.equal(fullRes.code, 'ALL_CANDIDATES_AT_CONCURRENCY_CAP')
      assert.equal(fullRes.requiresConfirmation, true)
      assert.equal(fullSetup.calls.length, 0, 'MUST NOT silently launch when all candidates are full')
      assert.equal(Array.isArray(fullRes.candidatesStatus), true)
      assert.equal((fullRes.candidatesStatus as unknown[]).length, 2)

      // Case 2: All candidates cooled
      await fullSetup.service.configAction({
        action: 'cooldown_set',
        agent: 'claude',
        reasonKind: 'manual',
        preset: '15m',
      })
      await fullSetup.service.configAction({
        action: 'cooldown_set',
        agent: 'codex',
        reasonKind: 'manual',
        preset: '30m',
      })

      const cooledRes = await fullSetup.service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: '检查全冷却确认',
      }) as Record<string, unknown>

      assert.equal(cooledRes.ok, false)
      assert.equal(cooledRes.code, 'ALL_CANDIDATES_COOLED')
      assert.equal(cooledRes.requiresConfirmation, true)
      assert.equal(typeof cooledRes.earliestExpiresAt, 'number')
      assert.equal(typeof cooledRes.remainingMs, 'number')
      assert.equal(fullSetup.calls.length, 0, 'MUST NOT silently launch when all candidates are cooled')
    })
  })

  test('Quick Dispatch auto-advances on Agent-level pre-launch refusals (writing auto_prelaunch cooldown for cli_missing/auth, none for invalid_argument) and enforces opencode new-child fidelity', async () => {
    await withTempDir(async (ctx) => {
      const { service, calls } = makePathBService(ctx, {
        dispatchHandler: async (req) => {
          if (req.agent === 'claude') {
            return {
              ok: false,
              code: 'not_installed',
              errorClass: 'pre-launch',
              uncertain: false,
              error: 'claude CLI is not installed',
            }
          }
          if (req.agent === 'codex') {
            return {
              ok: false,
              code: 'invalid_argument',
              errorClass: 'pre-launch',
              uncertain: false,
              error: 'unsupported flag combination',
            }
          }
          return {
            ok: true,
            mode: 'worktree',
            terminalId: 'term-opencode-1',
            workspaceId: 'ws-child-1',
            workspacePath: ctx.workspace,
            surfaceKind: 'terminal',
            promptDelivered: true,
          }
        },
      })

      await service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              execution: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'low',
                worktreeMode: 'new-child',
                fallbacks: [
                  { agent: 'codex', model: 'gpt-5.4', effort: 'low' },
                  { agent: 'opencode', model: 'openai/gpt-5.4', effort: 'high' },
                ],
              },
            },
          },
        },
      })

      const res = await service.quickDispatch({
        roleKey: 'builtin/implementer',
        track: 'execution',
        workspaceIsolation: 'new-child',
        taskDescription: '修复编译错误',
      }) as Record<string, unknown>

      assert.equal(res.ok, true, JSON.stringify(res))
      assert.deepEqual(calls.map((c) => c.agent), ['claude', 'codex', 'opencode'])
      // Independent per-hop fidelity stripped model/effort for opencode on new-child (`createsWorktree: true`)
      assert.equal(calls[2].model, 'auto')
      assert.equal(calls[2].effort, 'auto')
      assert.ok(
        (res.fidelityAdjustments as Array<{ reason: string; hopIndex: number }>).some(
          (a) => a.reason === 'opencode_model_forbidden_on_new_worktree' && a.hopIndex === 2,
        ),
      )

      const disclosure = res.failoverDisclosure as Record<string, unknown>
      assert.equal(disclosure.switched, true)
      assert.equal(disclosure.stage, 'prelaunch')
      assert.equal(disclosure.reasonCode, 'prelaunch_refused')
      assert.equal(disclosure.cooldownKey, 'agent:claude')

      // claude got `auto_prelaunch` cooldown (`cli_missing`), while codex (`invalid_argument`) did NOT
      const snap = await service.cooldownStore.getSnapshot()
      assert.equal(snap.entries.some((e: { key: string; source: string; reasonKind: string }) =>
        e.key === 'agent:claude' && e.source === 'auto_prelaunch' && e.reasonKind === 'cli_missing',
      ), true)
      assert.equal(snap.entries.some((e: { agent: string }) => e.agent === 'codex'), false)
    })
  })

  test('Quick Dispatch aborts immediately on workspace errors and halts immediately on uncertain failures without advancing or cooling', async () => {
    await withTempDir(async (ctx) => {
      // 1. Workspace error (`NOT_A_GIT_REPO`) -> aborts immediately on hop 0
      const wsSetup = makePathBService(ctx, {
        dispatchHandler: async () => ({
          ok: false,
          code: 'NOT_A_GIT_REPO',
          errorClass: 'pre-launch',
          uncertain: false,
          error: 'not a git repository',
        }),
      })
      await wsSetup.service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
              },
            },
          },
        },
      })
      const wsRes = await wsSetup.service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: '检查工作区错误中止',
      }) as Record<string, unknown>

      assert.equal(wsRes.ok, false)
      assert.equal(wsRes.code, 'NOT_A_GIT_REPO')
      assert.equal(wsRes.uncertain, false)
      assert.equal(wsSetup.calls.length, 1, 'must abort immediately on workspace error without trying hop 1')
      assert.equal((await wsSetup.service.cooldownStore.getSnapshot()).activeCount, 0)

      // 2. Uncertain failure (`agent_session_operation_unknown` / `replayed: true` / `hasLaunchHandle`) -> halts immediately
      const uncSetup = makePathBService(ctx, {
        dispatchHandler: async () => ({
          ok: false,
          code: 'agent_session_operation_unknown',
          errorClass: 'uncertain',
          uncertain: true,
          replayed: true,
          hasLaunchHandle: true,
          terminalId: 'term-maybe-1',
          error: 'operation outcome unknown',
        }),
      })
      await uncSetup.service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
              },
            },
          },
        },
      })
      const uncRes = await uncSetup.service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: '检查 uncertain 硬停',
      }) as Record<string, unknown>

      assert.equal(uncRes.ok, false)
      assert.equal(uncRes.uncertain, true)
      assert.equal(uncSetup.calls.length, 1, 'must halt immediately on uncertain without trying hop 1')
      assert.equal((await uncSetup.service.cooldownStore.getSnapshot()).activeCount, 0)
    })
  })

  test('Confirm Dispatch (`bypassAutoFailover: true`) never silently diverts and supports forceBypassConcurrency & clearCooldownBeforeLaunch', async () => {
    await withTempDir(async (ctx) => {
      let shouldRefuseClaude = true
      const { service, calls } = makePathBService(ctx, {
        concurrencyByAgent: { claude: { working: 2 } },
        dispatchHandler: async (req) => {
          if (req.agent === 'claude' && shouldRefuseClaude) {
            return {
              ok: false,
              code: 'not_installed',
              errorClass: 'pre-launch',
              uncertain: false,
              error: 'claude missing',
            }
          }
          return {
            ok: true,
            mode: 'launch',
            terminalId: `term-${String(req.agent)}`,
            workspaceId: 'ws-local',
            surfaceKind: 'terminal',
            promptDelivered: true,
          }
        },
      })
      await service.configAction({
        action: 'set',
        patch: {
          routing: {
            autoInitialized: true,
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
              },
            },
            agentPolicies: {
              claude: { maxConcurrent: 2, overflowPolicy: 'spillover' },
            },
          },
        },
      })

      // 1. Pre-launch failure with bypassAutoFailover: true MUST NOT silently switch to codex
      const refuseRes = await service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: 'Confirm 不静默改道',
        bypassAutoFailover: true,
        forceBypassConcurrency: true,
      }) as Record<string, unknown>
      assert.equal(refuseRes.ok, false)
      assert.equal(refuseRes.code, 'not_installed')
      assert.deepEqual(calls.map((c) => c.agent), ['claude'])
      assert.equal(refuseRes.failoverDisclosure, null)

      // 2. Cooled & cap_full primary + bypassAutoFailover + clearCooldownBeforeLaunch + forceBypassConcurrency
      await service.configAction({
        action: 'cooldown_set',
        agent: 'claude',
        reasonKind: 'manual',
        preset: '30m',
      })
      assert.equal((await service.cooldownStore.getSnapshot()).activeCount, 1)

      shouldRefuseClaude = false
      const launchRes = await service.quickDispatch({
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: 'Confirm 解除冷却并强派',
        bypassAutoFailover: true,
        forceBypassConcurrency: true,
        clearCooldownBeforeLaunch: true,
      }) as Record<string, unknown>

      assert.equal(launchRes.ok, true, JSON.stringify(launchRes))
      assert.equal((launchRes.dispatch as { agent: string }).agent, 'claude')
      assert.equal(launchRes.failoverDisclosure, null)
      assert.equal((await service.cooldownStore.getSnapshot()).activeCount, 0, 'cooldown must be cleared before launch')
    })
  })

  test('Path B keeps only a 64-entry bounded in-memory LRU with zero disk session-index persistence', async () => {
    await withTempDir(async (ctx) => {
      let seq = 0
      const { service } = makePathBService(ctx, {
        dispatchHandler: async () => {
          seq += 1
          return {
            ok: true,
            mode: 'launch',
            terminalId: `term-lru-${seq}`,
            workspaceId: 'ws-local',
            surfaceKind: 'terminal',
            promptDelivered: true,
          }
        },
      })

      for (let i = 1; i <= 70; i += 1) {
        const res = await service.quickDispatch({
          roleKey: 'builtin/reviewer',
          taskDescription: `LRU dispatch #${i}`,
        }) as { ok: boolean }
        assert.equal(res.ok, true)
      }

      const tracked = service.listTrackedDispatches()
      assert.equal(tracked.length, 64, 'in-memory LRU must be strictly bounded at 64 entries')
      assert.equal(tracked[0].terminalId, 'term-lru-70')
      assert.equal(tracked[63].terminalId, 'term-lru-7')
      assert.equal(service.findTrackedDispatch({ terminalId: 'term-lru-1' }), null)
      assert.ok(service.findTrackedDispatch({ terminalId: 'term-lru-70' }))

      // Verify zero skillopt/session-index.json disk persistence
      await assert.rejects(() => fs.stat(path.join(ctx.dataDir, 'skillopt', 'session-index.json')), /ENOENT/)
    })
  })
})
