import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaAgentCatalog } from '../orca-types.ts'
import { maxCoordinatorPackChars } from '../routing/budgets.ts'
import {
  SMART_ROUTING_OFF_FORBIDDEN_RE,
  createDefaultFlowDeckConfigV1,
  decideExecutionPath,
  evaluateWorktreeCollision,
  gcOldPlans,
  normalizeFlowDeckConfigV1,
  parseSpecMeta,
  planDemandExecution,
} from '../routing/index.ts'

function makeCatalog(): OrcaAgentCatalog {
  return {
    probedAt: 1_700_000_000_000,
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
            description: 'Heavy',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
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
            description: 'Balanced',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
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
    ],
  }
}

describe('demand-planner: Path A/B decision, Q2=A collision escalation & fail-closed hosts', () => {
  it('routes single local tickets to Path B, multi-ticket/map/paired-server to Path A, and ssh/wsl/relayed-wsl to fail-closed', () => {
    const single = [{ ticketKey: '101', title: 'Fix button spacing' }]
    assert.equal(decideExecutionPath({ tickets: single, hostKind: 'local' }).executionPath, 'path_b')
    assert.equal(decideExecutionPath({ tickets: single, hostKind: 'local', forceOrchestration: true }).executionPath, 'path_a')
    assert.equal(decideExecutionPath({ tickets: single, hostKind: 'local', openChildCount: 2 }).executionPath, 'path_a')
    assert.equal(
      decideExecutionPath({
        tickets: [{ ticketKey: '105', title: 'Map', labels: ['wayfinder:map'] }],
        hostKind: 'local',
      }).executionPath,
      'path_a',
    )
    assert.equal(decideExecutionPath({ tickets: single, hostKind: 'paired-server' }).executionPath, 'path_a')

    for (const remoteHost of ['ssh', 'wsl', 'relayed-wsl'] as const) {
      const dec = decideExecutionPath({ tickets: single, hostKind: remoteHost })
      assert.equal(dec.failClosedRemote, true, `${remoteHost} must fail-closed`)
    }
  })

  it('auto-escalates Path B single ticket to new-child on local Git collision (Q2=A) and warns on non-Git', async () => {
    const gitCol = evaluateWorktreeCollision({
      ticketKey: '202',
      activeTicketKeysInWorkspace: ['201'],
      workspaceIsolation: 'current',
      hostKind: 'local',
      isGitRepo: true,
    })
    assert.equal(gitCol.escalated, true)
    assert.equal(gitCol.workspaceIsolation, 'new-child')
    assert.ok(gitCol.notice?.includes('#201'))

    const nonGitCol = evaluateWorktreeCollision({
      ticketKey: '202',
      activeTicketKeysInWorkspace: ['201'],
      workspaceIsolation: 'current',
      hostKind: 'local',
      isGitRepo: false,
    })
    assert.equal(nonGitCol.escalated, false)
    assert.equal(nonGitCol.workspaceIsolation, 'current')
    assert.ok(nonGitCol.nonGitWarning?.includes('#201'))

    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-pathb-'))
    try {
      const res = await planDemandExecution(
        {
          cwd: tmpData,
          objective: 'Fix single bug',
          tickets: [{ ticketKey: '202', title: '修复登录按钮样式', labels: ['bug'] }],
        },
        {
          dataDir: tmpData,
          config: createDefaultFlowDeckConfigV1(),
          hostKind: 'local',
          isGitRepo: true,
          activeTicketKeysInWorkspace: ['201'],
          agentCatalog: makeCatalog(),
        },
      )
      assert.equal(res.ok, true)
      assert.equal(res.executionPath, 'path_b')
      assert.equal(res.tasks?.[0].workspaceIsolation, 'new-child')
      assert.equal(res.tasks?.[0].escalatedWorktreeCollision, true)
      assert.ok(res.tasks?.[0].roleKey) // Q1=B guaranteed non-empty role
      assert.ok(res.pathBBrief && res.pathBBrief.bytes <= 8_192)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})

describe('demand-planner: 7-stage Path A pre-computation, Q4=A Coordinator failover & smartRouting=false isolation', () => {
  it('materializes 5-ticket 3-wave DAG plan (0700/0600), Q4=A Coordinator failover, and FLOWDECK-META v3', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-plan5-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-ws5-'))
    const nowMs = 1_700_000_000_000
    try {
      await fs.writeFile(path.join(tmpWs, 'README.md'), '# Sample repo\n', 'utf8')
      const cfg = normalizeFlowDeckConfigV1({
        routing: {
          tracks: {
            deep: {
              agent: 'claude',
              model: 'claude-opus-4-7',
              effort: 'high',
              workspaceIsolation: 'current',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
              ],
            },
            balanced: {
              agent: 'claude',
              model: 'claude-opus-4-7',
              effort: 'medium',
              workspaceIsolation: 'current',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
              ],
            },
            execution: {
              agent: 'claude',
              model: 'claude-opus-4-7',
              effort: 'low',
              workspaceIsolation: 'new-child',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
              ],
            },
          },
        },
      })

      // Cool down primary `claude` -> both Coordinator (Q4=A) and Workers should failover to `antigravity`
      const cooldownSnapshot = {
        activeCount: 1,
        earliestExpiresAt: nowMs + 600_000,
        entries: [
          {
            key: 'agent:claude',
            scope: 'agent' as const,
            agent: 'claude',
            model: null,
            reasonKind: 'rate_limit_429' as const,
            source: 'auto_structured' as const,
            expiresAt: nowMs + 600_000,
            remainingMs: 600_000,
            message: '429 rate limited',
          },
        ],
      }

      const res = await planDemandExecution(
        {
          cwd: tmpWs,
          objective: 'Deliver unified FlowDeck v1.0 milestone',
          tickets: [
            { ticketKey: '113', title: '架构设计与共享契约定义', labels: ['architecture'], enableWriteTools: false },
            { ticketKey: '114', title: '实现统一兼容层', labels: ['implementation'], deps: ['113'], files: ['src/compat/index.ts'] },
            { ticketKey: '115', title: '实现路由纯核', labels: ['implementation'], deps: ['113'], files: ['src/routing/index.ts'] },
            { ticketKey: '116', title: '实现双旧插件迁移', labels: ['migration'], deps: ['113'], files: ['src/routing/index.ts'] },
            { ticketKey: '117', title: '验收测试与报告', labels: ['test'], deps: ['114', '115', '116'] },
          ],
        },
        {
          dataDir: tmpData,
          config: cfg,
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          cooldownSnapshot,
          now: () => nowMs,
        },
      )

      assert.equal(res.ok, true)
      assert.equal(res.status, 'planned')
      assert.equal(res.executionPath, 'path_a')
      assert.equal(res.waves?.length, 3)
      assert.deepEqual(res.waves, [['113'], ['114', '115', '116'], ['117']])

      // Q4=A Coordinator failover to antigravity with honest disclosure
      assert.equal(res.coordinatorCandidate?.agent, 'antigravity')
      assert.equal(res.coordinatorCandidate?.hopIndex, 1)
      assert.equal(res.coordinatorCandidate?.failoverDisclosure?.switched, true)
      assert.equal(res.coordinatorCandidate?.failoverDisclosure?.from.agent, 'claude')

      // All 5 tickets have non-empty Q1=B roles and materialized spec files
      assert.equal(res.tasks?.length, 5)
      for (const t of res.tasks ?? []) {
        assert.ok(t.roleKey.length > 0, `ticket ${t.ticketKey} must have non-empty roleKey`)
        assert.equal(t.selectedAgent, 'antigravity')
        assert.ok(t.specPath)
      }

      // Check 115 & 116 overlapping write target escalated to new-child
      const t115 = res.tasks?.find((t) => t.ticketKey === '115')
      const t116 = res.tasks?.find((t) => t.ticketKey === '116')
      assert.equal(t115?.workspaceIsolation, 'new-child')
      assert.equal(t116?.workspaceIsolation, 'new-child')
      assert.equal(t115?.escalatedWriteConflict, true)

      // Check on-disk artifacts & permissions
      const planJsonText = await fs.readFile(res.planJsonPath!, 'utf8')
      const planJson = JSON.parse(planJsonText)
      assert.equal(planJson.schemaVersion, 3)
      assert.equal(planJson.tasks.length, 5)

      const spec113 = await fs.readFile(res.tasks![0].specPath!, 'utf8')
      const parsedMeta = parseSpecMeta(spec113)
      assert.equal(parsedMeta?.format, 'flowdeck')
      assert.equal(parsedMeta?.v, 3)
      assert.equal(parsedMeta?.ticketKey, '113')
      assert.ok(spec113.startsWith('# [#113]'))
      assert.ok(spec113.includes('flowdeck_context'))
      assert.ok(spec113.includes('README.md')) // Readonly manifest injected for readonly ticket 113!

      const packText = await fs.readFile(res.coordinatorPackPath!, 'utf8')
      const maxPackChars5 = maxCoordinatorPackChars(5)
      assert.ok(packText.length <= maxPackChars5, `5-ticket coordinator-pack.md ${packText.length} > ${maxPackChars5}`)
      assert.ok(packText.includes('retry-1'))
      assert.ok(packText.includes('retry-recreate'))
      assert.ok(packText.includes('flowdeck_routing(action="cooldown_set"'))
      assert.ok(packText.includes('circuit_broken'))

      if (process.platform !== 'win32') {
        assert.equal((await fs.stat(res.planDir!)).mode & 0o777, 0o700)
        assert.equal((await fs.stat(res.coordinatorPackPath!)).mode & 0o777, 0o600)
      }
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('rejects cycles immediately without touching disk and keeps smartRouting=false outputs 100% routing-token-free', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-off-'))
    try {
      // 1. Cycle rejection
      const cyc = await planDemandExecution(
        {
          cwd: tmpData,
          objective: 'Broken cycle',
          tickets: [
            { ticketKey: '1', title: 'A', deps: ['2'] },
            { ticketKey: '2', title: 'B', deps: ['1'] },
          ],
        },
        { dataDir: tmpData, config: createDefaultFlowDeckConfigV1() },
      )
      assert.equal(cyc.ok, false)
      assert.equal(cyc.status, 'cycle_detected')
      assert.deepEqual(cyc.cycleNodes?.sort(), ['1', '2'])

      // 2. modules.smartRouting === false -> 0 role persona, 0 FLOWDECK-META, 0 routing keywords
      const cfgOff = normalizeFlowDeckConfigV1({
        modules: { smartRouting: false },
        dispatch: { agent: 'claude', model: 'claude-opus-4-7', effort: 'medium', workspaceIsolation: 'current' },
      })
      const offPathB = await planDemandExecution(
        {
          cwd: tmpData,
          objective: 'Simple single ticket',
          tickets: [{ ticketKey: '301', title: '更新按钮颜色', body: '改成主色即可' }],
        },
        { dataDir: tmpData, config: cfgOff, agentCatalog: makeCatalog() },
      )
      assert.equal(offPathB.ok, true)
      assert.equal(offPathB.smartRoutingEffective, false)
      assert.equal(offPathB.tasks?.[0].roleKey, '')
      assert.doesNotMatch(offPathB.pathBBrief!.markdown, SMART_ROUTING_OFF_FORBIDDEN_RE)
      assert.ok(!offPathB.pathBBrief!.markdown.includes('FLOWDECK-META'))

      const offPathA = await planDemandExecution(
        {
          cwd: tmpData,
          objective: 'Two plain tickets',
          tickets: [
            { ticketKey: '302', title: '整理文档' },
            { ticketKey: '303', title: '补充测试', deps: ['302'] },
          ],
        },
        { dataDir: tmpData, config: cfgOff, agentCatalog: makeCatalog() },
      )
      assert.equal(offPathA.ok, true)
      const packOff = await fs.readFile(offPathA.coordinatorPackPath!, 'utf8')
      const specOff = await fs.readFile(offPathA.tasks![0].specPath!, 'utf8')
      assert.doesNotMatch(packOff, SMART_ROUTING_OFF_FORBIDDEN_RE)
      assert.doesNotMatch(specOff, SMART_ROUTING_OFF_FORBIDDEN_RE)
      assert.ok(!specOff.includes('FLOWDECK-META'))
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('evicts plans older than 7 days and enforces 200-plan cap via pure lazy GC', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-gc-'))
    const plansRoot = path.join(tmpData, 'plans')
    const nowMs = 1_700_000_000_000
    try {
      await fs.mkdir(plansRoot, { recursive: true })
      // Create 1 expired plan (8 days old) + 4 recent plans, test maxPlans = 3
      const oldDir = path.join(plansRoot, 'plan_expired')
      await fs.mkdir(oldDir)
      const oldSec = (nowMs - 8 * 24 * 60 * 60 * 1000) / 1000
      await fs.utimes(oldDir, oldSec, oldSec)

      for (let i = 1; i <= 4; i += 1) {
        const d = path.join(plansRoot, `plan_recent_${i}`)
        await fs.mkdir(d)
        const sec = (nowMs - (5 - i) * 60_000) / 1000
        await fs.utimes(d, sec, sec)
      }

      const removed = await gcOldPlans({
        dataDir: tmpData,
        now: nowMs,
        maxPlans: 3,
        keepPlanId: 'plan_recent_4',
      })
      assert.equal(removed, 2) // plan_expired + oldest recent (plan_recent_1)
      const remaining = (await fs.readdir(plansRoot)).sort()
      assert.deepEqual(remaining, ['plan_recent_2', 'plan_recent_3', 'plan_recent_4'])
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})
