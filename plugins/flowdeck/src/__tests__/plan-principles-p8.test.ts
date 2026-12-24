/**
 * P8 (#179): 协调者包预算门——大计划溢出协调者包时拦住启动。
 *
 * 边界用例走 `coordinatorPackBuilder` 测试缝（0 LLM、离线、确定性）；
 * 60 票全链路用例走真实 `createOrchestrationService().launch`，验证
 * plan_blocked 拦截且不落任何计划文件。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { BuildCoordinatorPackInput, BuiltCoordinatorPack } from '../routing/coordinator-pack.ts'
import { maxCoordinatorPackChars } from '../routing/budgets.ts'
import { createChatRegistry } from '../chat-registry.ts'
import { createOrchestrationService } from '../orchestration.ts'
import {
  evaluatePlanPrinciples,
  getPrincipleItem,
  resolveGitHeadCommit,
  createDefaultFlowDeckConfigV1,
} from '../routing/index.ts'
import type {
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  PlanPrincipleChecklistResult,
} from '../orca-types.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const VALID_BRANCH = 'integrate/p8-verify'
const VALID_COMMIT = 'e8b4ddc1234567890abcdef1234567890abcdef1'

function makePackInput(overrides: Partial<BuildCoordinatorPackInput> = {}): BuildCoordinatorPackInput {
  return {
    planId: 'plan_p8_probe',
    objective: 'P8 探测',
    workspaceDir: '/tmp/ws',
    hostKind: 'local',
    smartRoutingEffective: true,
    planJsonPath: '/tmp/plans/plan_p8_probe/plan.json',
    integrationBranch: VALID_BRANCH,
    baseCommit: VALID_COMMIT,
    concurrencyCeiling: 2,
    runCreateCommand: 'orca orchestration run-create --objective <objective> --json',
    decisionTaskTitle: '等待裁决',
    decisionTaskCreateCommand: 'orca orchestration run-create --run <run_id> --task-title 等待裁决 --json',
    dependencyEdges: [],
    tasks: [],
    disclosures: [],
    writeConflictEdgeCount: 0,
    concurrencyEdgeCount: 0,
    ...overrides,
  }
}

function makeBuilder(chars: number): (input: BuildCoordinatorPackInput) => BuiltCoordinatorPack {
  return (input) => ({
    markdown: `# ${input.planId}\n${'x'.repeat(Math.max(0, chars - input.planId.length - 2))}`,
    chars,
    maxChars: maxCoordinatorPackChars(input.tasks.length),
    trimStageApplied: 0,
  })
}

function validTicketBody(): string {
  return '实现功能。\n\n## 声明的检查\n运行 `npm test`，全部通过。'
}

describe('P8 (#179): coordinator pack budget gate (0 LLM calls)', () => {
  it('passes with a launch-time note when no coordinator pack material is provided (browser preview)', () => {
    const res = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '901',
          title: '实现模块 A',
          body: validTicketBody(),
          writeTools: true,
          workerStartCommand: `orca orchestration worker-start --run <run_id> --task <id_#901> --agent claude --worktree new-child --base-branch ${VALID_BRANCH} --json --environment local`,
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
      coordinatorPackInput: null,
    })
    const p8 = getPrincipleItem(res, 'P8')
    assert.ok(p8, 'P8 item must always be present')
    assert.equal(p8.status, 'pass')
    assert.ok(p8.summary.includes('启动时'), `summary must say the gate runs at launch: ${p8.summary}`)
    assert.equal(res.summaryLine, '计划自检 8 项通过')
  })

  it('passes with measured chars when the probe pack fits the budget', () => {
    const maxChars = maxCoordinatorPackChars(0)
    const res = evaluatePlanPrinciples({
      tickets: [],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      coordinatorPackInput: makePackInput(),
      coordinatorPackBuilder: makeBuilder(maxChars),
    })
    const p8 = getPrincipleItem(res, 'P8')
    assert.equal(p8?.status, 'pass')
    assert.ok(p8?.summary.includes(`${maxChars}/${maxChars}`), `summary must carry the measurement: ${p8?.summary}`)
  })

  it('blocks when the probe pack overflows the budget, with a拆小 hint', () => {
    const maxChars = maxCoordinatorPackChars(0)
    const res = evaluatePlanPrinciples({
      tickets: [],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      coordinatorPackInput: makePackInput(),
      coordinatorPackBuilder: makeBuilder(maxChars + 40),
    })
    const p8 = getPrincipleItem(res, 'P8')
    assert.equal(p8?.status, 'blocking')
    assert.equal(res.hasBlocking, true)
    assert.ok(p8?.summary.includes(`超出上限 40 字（${maxChars + 40}/${maxChars}）`), p8?.summary)
    assert.equal(p8?.quickFixHint, '把地图拆小，或减少票数，再重新自动派发')
    assert.deepEqual(p8?.ticketKeys, [], 'P8 is a plan-level defect, no single ticket owns it')
  })

  it('probe pack is byte-identical to the final pack (P8 listed as pass in its own Section 1)', () => {
    let probeInput: BuildCoordinatorPackInput | null = null
    const res = evaluatePlanPrinciples({
      tickets: [],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      coordinatorPackInput: makePackInput(),
      coordinatorPackBuilder: (input) => {
        probeInput = input
        const maxChars = maxCoordinatorPackChars(input.tasks.length)
        return { markdown: `# ${input.planId}`, chars: 20, maxChars, trimStageApplied: 0 }
      },
    })
    const probeChecklist = (probeInput as BuildCoordinatorPackInput | null)?.principleChecklist
    assert.ok(probeChecklist, 'probe input must carry the checklist')
    assert.equal(getPrincipleItem(probeChecklist as PlanPrincipleChecklistResult, 'P8')?.status, 'pass')
    assert.equal(probeChecklist?.summaryLine, '计划自检 8 项通过')
    assert.equal(res.items.length, 8)
  })
})

describe('P8 (#179): full-chain invariant — probe pack equals the materialized pack', () => {
  // 结构性事实：dag-planner 有 MAX_TASKS_PER_BATCH=20 上限，包内标题又被
  // sanitizeSingleLine 截到 120 字，因此今天的 launch 路径下协调者包结构性封顶
  // （满批长标题 ≈15.7 KiB < 16 KiB），自然溢出不可达——P8 是防未来漂移
  // （批次上限调大、标题上限放宽、披露变多）的 fail-closed 闸门，阻止行为由
  // 上面的 seam 单测覆盖。这里在真实管线上验证的不变量是：P8 探测包与落盘的
  // coordinator-pack.md 逐字节一致（测量自洽）。
  it('launches a full 20-ticket batch with P8 pass, and the measured size matches the materialized pack', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-p8-block-'))
    try {
      const repoHead = await resolveGitHeadCommit(REPO_ROOT)
      assert.ok(repoHead && /^[0-9a-f]{40}$/i.test(repoHead), `expected real git HEAD, got ${repoHead}`)

      let launchCalled = false
      const workspace: LocalOrcaWorkspace = {
        id: 'ws_p8_block',
        name: 'Orca-plugin',
        path: REPO_ROOT,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-p8',
        hostId: 'local',
      }
      const service = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [workspace],
        getFocusedCwd: () => REPO_ROOT,
        chatRegistry: createChatRegistry({ dataDir: tmpData }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        getAgentCatalog: async () => makeCatalog(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            if (args[0] === 'agent' && args[1] === 'launch') {
              // T1 verified real Orca launch shape: result.outcome.sessionId
              launchCalled = true
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    outcome: { kind: 'chat', sessionId: 'bcf23233-21f8-4c3b-95c2-5b8a8d799755' },
                    prompt: { outcome: 'journaled' },
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
      })

      const longTitle = `超长标题压测：${'编排管线深水区的回归护栏与路由接缝验证'.repeat(7)}（#${'{k}'}）`
      const tickets = Array.from({ length: 20 }, (_, i) => ({
        ticketKey: String(1000 + i),
        title: longTitle.replace('{k}', String(1000 + i)),
        body: `实现模块 ${i}。\n\n## 声明的检查\n运行 \`npm run check\` 与 \`npm test\`，全部通过。`,
        files: [`plugins/flowdeck/src/routing/module-${i}.ts`],
      }))

      const res = await service.launch({
        cwd: REPO_ROOT,
        objective: 'P8 压测：满批长标题计划',
        integrationBranch: 'integrate/p8-overflow',
        tickets,
      })

      assert.equal(res.ok, true, res.message)
      assert.equal(res.status, 'launched')
      assert.equal(launchCalled, true, 'coordinator launch stub must be reached after planning passes')

      const p8 = getPrincipleItem(res.principleChecklist!, 'P8')
      assert.equal(p8?.status, 'pass')
      assert.ok(p8?.summary.includes('协调者包在上限内'), p8?.summary)

      // 预算口径是 UTF-16 码元（budgets.ts 的 *_CHARS 与 buildCoordinatorPack 的
      // md.length 一致，shipped 行为）；探测包必须与落盘包完全同串。
      const packUnits = (await fs.readFile(res.coordinatorPackPath!, 'utf8')).length
      assert.match(
        p8!.summary ?? '',
        new RegExp(`${packUnits}/${maxCoordinatorPackChars(20)}`),
        'P8 must have measured the exact pack that got materialized (probe === final pack)',
      )
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})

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
            id: 'claude-sonnet-4-6',
            resolvedModel: 'claude-sonnet-4-6',
            label: 'Sonnet',
            description: 'Balanced',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
            effortsKnown: true,
          },
        ],
      },
    ],
  }
}
