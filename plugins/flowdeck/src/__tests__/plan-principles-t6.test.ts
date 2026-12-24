/**
 * T6 (#167): Plan Principle Checklist (P1–P7), Integration Branch, Blocking Edges,
 * Coordinator Pack Sections 1 & 2, Waiting-for-Decision Task, `run.json` (T1 sessionId),
 * Spec §6.4 Template, and T4/T5 Readonly Workspace Map Wiring.
 *
 * Strictly zero LLM calls (100% deterministic offline verification).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChatRegistry } from '../chat-registry.ts'
import type {
  DepartmentIndex,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
  PlanRunRecord,
} from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import {
  DECISION_WAIT_TASK_TITLE,
  EDGE_LABEL_ARTIFACT,
  EDGE_LABEL_CONFLICT,
  READONLY_GUARDRAIL_LINE,
  ROLE_SELECTION_INSTRUCTION_LINE,
  createConfigStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  evaluatePlanPrinciples,
  getPrincipleItem,
  planDemandExecution,
  resolveGitHeadCommit,
} from '../routing/index.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const ISSUE_145_TITLE = '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁'
const ISSUE_145_BODY = `## Parent

Part of #144（规格：\`docs/specs/flowdeck-ux-flow-and-ui-fit.md\` 第 1、4、5、7.1 节；映射表与根因见 #140）。

## What to build

完成 FlowDeck 面板的宿主视觉贴合底座与构建门禁升级，彻底消除 12 项硬质感根因，为后续视图切片提供统一的令牌、表面层级与响应式卡片网格能力。`

const SAMPLE_DEPT_INDEX: DepartmentIndex = {
  schemaVersion: 1,
  departments: [
    {
      id: 'design',
      roleKey: 'dept/design',
      name: '设计部',
      scopeTerms: ['视觉令牌', '设计系统', '卡片网格', '配色', '对比度'],
      members: [
        {
          key: 'design/ui-designer',
          name: 'UI 设计师',
          scope: '视觉令牌、配色对比度与组件规范',
          path: '/prompts/design/ui-designer.md',
        },
      ],
    },
  ],
  other: [],
}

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
            label: 'Neon',
            description: 'Fallback',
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

const VALID_BRANCH = 'integrate/t6-verify'
const VALID_COMMIT = 'e8b4ddc1234567890abcdef1234567890abcdef1'

function makeValidStartCmd(ticketKey: string, branch = VALID_BRANCH): string {
  return `orca orchestration worker-start --run <run_id> --task <id_#${ticketKey}> --agent claude --worktree new-child --base-branch ${branch} --json --environment local`
}

describe('T6 (#167): 7 Plan Principles self-check (0 LLM calls)', () => {
  it('passes all 7 principles when every invariant holds', () => {
    const res = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '实现计划自检与集成分支',
          body: '## 目标\n完成自检。\n\n## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。',
          labels: ['wayfinder:task'],
          ticketKind: 'map',
          files: ['plugins/flowdeck/src/orchestration.ts'],
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
        {
          ticketKey: '168',
          title: '调研只读工作区地图范围根',
          body: '只读核查 `plugins/flowdeck/src/routing/workspace-manifest.ts` 的范围根排序。',
          labels: ['wayfinder:research'],
          ticketKind: 'map',
          files: ['plugins/flowdeck/src/routing/workspace-manifest.ts'],
          writeTools: false,
          workerStartCommand:
            'orca orchestration worker-start --run <run_id> --task <id_#168> --agent claude --worktree current --json --environment local',
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      isGitRepo: true,
      concurrencyCeiling: 2,
      departmentIndex: SAMPLE_DEPT_INDEX,
      activeTasksByTicket: {},
    })

    assert.equal(res.passed, true)
    assert.equal(res.hasBlocking, false)
    assert.equal(res.blockingCount, 0)
    assert.equal(res.warningCount, 0)
    assert.equal(res.passedCount, 8)
    assert.equal(res.summaryLine, '计划自检 8 项通过')
    for (const id of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'] as const) {
      assert.equal(getPrincipleItem(res, id)?.status, 'pass', `${id} must pass`)
    }
  })

  it('P1: blocks when a code-changing ticket is given readonly permission, passes when writable', () => {
    const blocked = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '145',
          title: '更新视觉令牌',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          labels: ['wayfinder:task'],
          ticketKind: 'map',
          writeTools: false, // violates P1
          workerStartCommand: makeValidStartCmd('145'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(blocked.hasBlocking, true)
    assert.equal(getPrincipleItem(blocked, 'P1')?.status, 'blocking')
    assert.deepEqual(getPrincipleItem(blocked, 'P1')?.ticketKeys, ['145'])

    const passed = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '145',
          title: '更新视觉令牌',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          labels: ['wayfinder:task'],
          ticketKind: 'map',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('145'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(passed, 'P1')?.status, 'pass')
  })

  it('P2: blocks when integrationBranch/baseCommit/--base-branch is missing or multiple branches exist, passes when aligned', () => {
    const missingBase = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '146',
          title: '实现卡片网格',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand:
            'orca orchestration worker-start --run <run_id> --task <id_#146> --agent claude --worktree new-child --json',
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: null,
      concurrencyCeiling: 2,
    })
    assert.equal(missingBase.hasBlocking, true)
    const p2 = getPrincipleItem(missingBase, 'P2')!
    assert.equal(p2.status, 'blocking')
    assert.ok(p2.details.some((d) => d.includes('起点提交')))
    assert.ok(p2.details.some((d) => d.includes('--base-branch')))

    const multiBranch = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '146',
          title: '实现卡片网格',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('146', 'integrate/other-branch'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      integrationBranches: [VALID_BRANCH, 'integrate/other-branch'],
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(multiBranch, 'P2')?.status, 'blocking')

    const ok = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '146',
          title: '实现卡片网格',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('146', VALID_BRANCH),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(ok, 'P2')?.status, 'pass')
  })

  it('P3: blocks implementation tickets missing declared checks, command, or expected result, passes when complete', () => {
    const noSection = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '148',
          title: '同步守卫实现',
          body: '修改同步逻辑，没有声明检查。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('148'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(noSection, 'P3')?.status, 'blocking')

    const commandOnly = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '148',
          title: '同步守卫实现',
          body: '## 声明的检查\n`npm test`',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('148'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(commandOnly, 'P3')?.status, 'blocking')
    assert.ok(getPrincipleItem(commandOnly, 'P3')?.details[0]?.includes('预期结果'))

    const proseOnly = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '148',
          title: '同步守卫实现',
          body: '## 声明的检查\n人工确认全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('148'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(proseOnly, 'P3')?.status, 'blocking')
    assert.ok(getPrincipleItem(proseOnly, 'P3')?.details[0]?.includes('命令'))

    const complete = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '148',
          title: '同步守卫实现',
          body: '## 声明的检查\n运行 `npm run test:panel`，全部通过（exit 0）。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('148'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(complete, 'P3')?.status, 'pass')
  })

  it('P4: emits non-blocking warning when an explicitly pinned department has zero scope intersection, passes when matching or default', () => {
    const warned = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '148',
          title: '修复 RPC 路由日志格式化',
          body: '优化后台 RPC 路由日志。\n\n## 声明的检查\n运行 `npm test`，全部通过。',
          roleKey: 'dept/design', // explicitly pinned to 设计部, zero scope intersection
          writeTools: true,
          workerStartCommand: makeValidStartCmd('148'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
      departmentIndex: SAMPLE_DEPT_INDEX,
    })
    assert.equal(warned.hasBlocking, false, 'P4 is a warning, never blocking')
    assert.equal(warned.passed, true)
    assert.equal(getPrincipleItem(warned, 'P4')?.status, 'warning')
    assert.deepEqual(getPrincipleItem(warned, 'P4')?.ticketKeys, ['148'])

    const matched = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '145',
          title: '升级视觉令牌与对比度',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          roleKey: 'dept/design',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('145'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
      departmentIndex: SAMPLE_DEPT_INDEX,
    })
    assert.equal(getPrincipleItem(matched, 'P4')?.status, 'pass')
  })

  it('P5: emits non-blocking warning when a readonly ticket lacks waypoints, passes when files or path hints exist', () => {
    const warned = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '155',
          title: '调研只读清单截断原因',
          body: '请帮我查一下为什么截断了。',
          labels: ['wayfinder:research'],
          ticketKind: 'map',
          writeTools: false,
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(warned.hasBlocking, false, 'P5 is a warning, never blocking')
    assert.equal(getPrincipleItem(warned, 'P5')?.status, 'warning')
    assert.deepEqual(getPrincipleItem(warned, 'P5')?.ticketKeys, ['155'])

    const passed = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '155',
          title: '调研只读清单截断原因',
          body: '核查 `plugins/flowdeck/src/routing/workspace-manifest.ts` 的截断逻辑。',
          labels: ['wayfinder:research'],
          ticketKind: 'map',
          writeTools: false,
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(getPrincipleItem(passed, 'P5')?.status, 'pass')
  })

  it('P6: blocks when concurrencyCeiling is missing or invalid (<1), passes when positive integer', () => {
    const blocked = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '实现自检',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 0,
    })
    assert.equal(blocked.hasBlocking, true)
    assert.equal(getPrincipleItem(blocked, 'P6')?.status, 'blocking')

    const passed = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '实现自检',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 3,
    })
    assert.equal(getPrincipleItem(passed, 'P6')?.status, 'pass')
  })

  it('P7: blocks on duplicate ticket in batch or uncancelled active task for the same ticket, passes when unique', () => {
    const dupBatch = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '任务 A',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
        {
          ticketKey: '167',
          title: '任务 A 重复',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
    })
    assert.equal(dupBatch.hasBlocking, true)
    assert.equal(getPrincipleItem(dupBatch, 'P7')?.status, 'blocking')

    const uncancelledOldTask = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '任务 A 重派',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
      activeTasksByTicket: { '167': 1 },
    })
    assert.equal(uncancelledOldTask.hasBlocking, true)
    assert.equal(getPrincipleItem(uncancelledOldTask, 'P7')?.status, 'blocking')
    assert.deepEqual(getPrincipleItem(uncancelledOldTask, 'P7')?.ticketKeys, ['167'])

    const ok = evaluatePlanPrinciples({
      tickets: [
        {
          ticketKey: '167',
          title: '任务 A',
          body: '## 声明的检查\n运行 `npm test`，全部通过。',
          writeTools: true,
          workerStartCommand: makeValidStartCmd('167'),
        },
      ],
      integrationBranch: VALID_BRANCH,
      baseCommit: VALID_COMMIT,
      concurrencyCeiling: 2,
      activeTasksByTicket: {},
    })
    assert.equal(getPrincipleItem(ok, 'P7')?.status, 'pass')
  })
})

describe('T6 (#167): launch gate, pack sections 1 & 2, blocking edges, run.json & readonly map wiring', () => {
  it('refuses to write coordinator-pack.md or launch Coordinator when any blocking principle fails', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t6-block-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t6-block-ws-'))
    try {
      let launchCalled = false
      const workspace: LocalOrcaWorkspace = {
        id: 'ws_t6_block',
        name: 'Orca-plugin',
        path: tmpWs,
        branch: 'main',
        kind: 'worktree',
        projectId: 'proj-1',
        hostId: 'local',
      }
      const service = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [workspace],
        getFocusedCwd: () => tmpWs,
        chatRegistry: createChatRegistry({ dataDir: tmpData }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        getAgentCatalog: async () => makeCatalog(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async () => {
            launchCalled = true
            return { stdout: JSON.stringify({ ok: true }), stderr: '' }
          },
        },
      })

      // Missing Declared Checks (P3) & missing git baseCommit (P2)
      const res = await service.launch({
        cwd: tmpWs,
        objective: 'Should be blocked by P2/P3',
        tickets: [
          {
            ticketKey: '201',
            title: '实现模块 A',
            body: '实现功能 A，但没写声明的检查。',
          },
        ],
      })

      assert.equal(res.ok, false)
      assert.equal(res.status, 'plan_blocked')
      assert.equal(res.principleChecklist?.hasBlocking, true)
      assert.equal(getPrincipleItem(res.principleChecklist!, 'P2')?.status, 'blocking')
      assert.equal(getPrincipleItem(res.principleChecklist!, 'P3')?.status, 'blocking')
      assert.equal(launchCalled, false, 'Coordinator must NOT be launched when blocked')

      // Verify ZERO plan directory or coordinator-pack.md written on disk
      const plansDir = path.join(tmpData, 'plans')
      const exists = await fs.access(plansDir).then(() => true).catch(() => false)
      assert.equal(exists, false, 'must NOT materialize plans/ or coordinator-pack.md when blocked')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('materializes pack Section 1 (计划自检结果) & Section 2 (集成分支, --base-branch, 6 steps, 等待裁决, edge labels), spec template §6.4, and run.json with result.outcome.sessionId', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t6-launch-'))
    try {
      const repoHead = await resolveGitHeadCommit(REPO_ROOT)
      assert.ok(repoHead && /^[0-9a-f]{40}$/i.test(repoHead), `expected real git HEAD from REPO_ROOT, got ${repoHead}`)

      let runShowCalled = false
      const workspace: LocalOrcaWorkspace = {
        id: 'ws_t6_repo',
        name: 'Orca-plugin',
        path: REPO_ROOT,
        branch: 'integrate/orchestration-reliability',
        kind: 'worktree',
        projectId: 'proj-repo',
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
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              runShowCalled = true
            }
            if (args[0] === 'agent' && args[1] === 'launch') {
              // T1 verified real Orca launch shape: result.outcome.sessionId (no outcome.handle!)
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
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { runs: [{ id: 'run_t6_verified_1', objective: 'T6 集成分支演练' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return { stdout: JSON.stringify({ ok: true, result: { tasks: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return { stdout: JSON.stringify({ ok: true, result: { gates: [] } }), stderr: '' }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
      })

      const integrationBranch = 'integrate/t6-demo-run'
      const launched = await service.launch({
        cwd: REPO_ROOT,
        objective: 'T6 集成分支演练',
        integrationBranch,
        tickets: [
          {
            ticketKey: '301',
            title: '实现核心自检模块',
            body: '实现七条原则自检。\n\n## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。',
            files: ['plugins/flowdeck/src/routing/plan-principles.ts'],
          },
          {
            ticketKey: '302',
            title: '接入协调者包前两节',
            deps: ['301'],
            body: '依赖 #301 的自检结果。\n\n## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。',
            files: ['plugins/flowdeck/src/routing/brief-builder.ts'],
          },
        ],
      })

      assert.equal(launched.ok, true, launched.message)
      assert.equal(launched.status, 'launched')
      assert.equal(launched.integrationBranch, integrationBranch)
      assert.equal(launched.baseCommit, repoHead)
      assert.equal(launched.principleChecklist?.passed, true)
      assert.equal(launched.principleChecklist?.summaryLine, '计划自检 8 项通过')
      assert.equal(runShowCalled, false, 'launch must NOT call run-show --full to find coordinatorSessionId')

      // Check run.json written immediately with coordinatorSessionId from result.outcome.sessionId
      assert.ok(launched.runJsonPath)
      const runJsonBefore = JSON.parse(await fs.readFile(launched.runJsonPath!, 'utf8')) as PlanRunRecord
      assert.equal(runJsonBefore.planId, launched.planId)
      assert.equal(runJsonBefore.runId, null)
      assert.equal(runJsonBefore.coordinatorSessionId, 'bcf23233-21f8-4c3b-95c2-5b8a8d799755')
      assert.equal(runJsonBefore.integrationBranch, integrationBranch)
      assert.equal(runJsonBefore.baseCommit, repoHead)
      assert.equal(runJsonBefore.decisionTaskTitle, DECISION_WAIT_TASK_TITLE)

      // Check coordinator-pack.md Sections 1, 2, 3
      const packMd = await fs.readFile(launched.coordinatorPackPath!, 'utf8')
      const idx1 = packMd.indexOf('## 1. 计划自检结果')
      const idx2 = packMd.indexOf('## 2. 集成分支与启动命令')
      const idx3 = packMd.indexOf('## 3. 容灾 5 步铁律')
      assert.ok(idx1 >= 0, 'Section 1 must be ## 1. 计划自检结果')
      assert.ok(idx2 > idx1, 'Section 2 must be ## 2. 集成分支与启动命令 after Section 1')
      assert.ok(idx3 > idx2, 'Section 3 must be ## 3. 容灾 5 步铁律 after Section 2')

      const sec2 = packMd.slice(idx2, idx3)
      assert.ok(sec2.includes(integrationBranch), 'Section 2 must include integration branch name')
      assert.ok(sec2.includes(DECISION_WAIT_TASK_TITLE), 'Section 2 must include 等待裁决 task')
      assert.ok(sec2.includes('合回一张、解锁一批'), 'Section 2 must describe 6-step frontier loop')
      assert.ok(sec2.includes(EDGE_LABEL_ARTIFACT), 'Section 2 must label explicit dep as 要它的成果')

      // Every ticket start command in Section 2 carries `--base-branch <integrationBranch>`
      const startLines = sec2.split('\n').filter((l) => l.includes('worker-start') && !l.includes('--retry-of'))
      assert.equal(startLines.length, 2, 'must have one worker-start command per implementation ticket')
      for (const line of startLines) {
        assert.ok(line.includes('--worktree new-child'), `expected --worktree new-child in: ${line}`)
        assert.ok(
          line.includes(`--base-branch ${integrationBranch}`),
          `expected --base-branch ${integrationBranch} in: ${line}`,
        )
      }

      // Check plan.json has 1 task per ticket, blocking edges in task-create --deps, and dependencyEdges
      const planJsonPath = path.join(tmpData, 'plans', launched.planId!, 'plan.json')
      const planJson = JSON.parse(await fs.readFile(planJsonPath, 'utf8')) as {
        integrationBranch: string
        baseCommit: string
        concurrencyCeiling: number
        decisionTaskTitle: string
        decisionTaskCreateCommand: string
        dependencyEdges: Array<{ from: string; to: string; label: string }>
        tasks: Array<{
          ticketKey: string
          blockedBy: string[]
          taskCreateCommand: string
          workerStartCommand: string
          specPath: string
        }>
      }
      assert.equal(planJson.tasks.length, 2)
      assert.equal(planJson.integrationBranch, integrationBranch)
      assert.equal(planJson.baseCommit, repoHead)
      assert.ok(planJson.concurrencyCeiling >= 1)
      assert.equal(planJson.decisionTaskTitle, DECISION_WAIT_TASK_TITLE)
      assert.ok(planJson.decisionTaskCreateCommand.includes(DECISION_WAIT_TASK_TITLE))
      const task302 = planJson.tasks.find((t) => t.ticketKey === '302')!
      assert.deepEqual(task302.blockedBy, ['301'])
      assert.ok(task302.taskCreateCommand.includes('--deps'))
      assert.ok(task302.taskCreateCommand.includes('<id_#301>'))
      assert.ok(
        planJson.dependencyEdges.some(
          (e) => e.from === '301' && e.to === '302' && e.label === EDGE_LABEL_ARTIFACT,
        ),
      )

      // Check Spec §6.4 template sections on implementation spec
      const spec301 = await fs.readFile(planJson.tasks[0]!.specPath, 'utf8')
      assert.ok(spec301.startsWith('# [#301]'))
      assert.ok(spec301.includes('## 目标'))
      assert.ok(spec301.includes('## 改动范围'))
      assert.ok(spec301.includes('## 归属'))
      assert.ok(spec301.includes('## 声明的检查'))
      assert.ok(spec301.includes('## 第一步装依赖'))
      assert.ok(spec301.includes('cd packages/flowdeck && npm ci'))
      assert.ok(spec301.includes('## 起点分支'))
      assert.ok(spec301.includes(integrationBranch))
      assert.ok(spec301.includes('## 回报格式'))
      assert.ok(spec301.includes(ROLE_SELECTION_INSTRUCTION_LINE))

      // Reconciling snapshot writes real runId into run.json while preserving coordinatorSessionId
      await service.snapshot({ forceRefresh: true })
      const runJsonAfter = JSON.parse(await fs.readFile(launched.runJsonPath!, 'utf8')) as PlanRunRecord
      assert.equal(runJsonAfter.runId, 'run_t6_verified_1')
      assert.equal(runJsonAfter.coordinatorSessionId, 'bcf23233-21f8-4c3b-95c2-5b8a8d799755')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('labels write-conflict serialization edges as 避免同时改同一处 and real dependencies as 要它的成果', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t6-edges-'))
    try {
      const res = await planDemandExecution(
        {
          cwd: REPO_ROOT,
          objective: '验证防冲突边与真实依赖边标注',
          integrationBranch: 'integrate/t6-edges',
          baseCommit: VALID_COMMIT,
          tickets: [
            {
              ticketKey: '401',
              title: '编辑共享路由文件 A',
              body: '## 声明的检查\n运行 `npm test`，全部通过。',
              files: ['plugins/flowdeck/src/rpc-router.ts'],
              workspaceIsolation: 'current',
            },
            {
              ticketKey: '402',
              title: '编辑共享路由文件 B',
              body: '## 声明的检查\n运行 `npm test`，全部通过。',
              files: ['plugins/flowdeck/src/rpc-router.ts'],
              workspaceIsolation: 'current',
            },
            {
              ticketKey: '403',
              title: '依赖 401 的下游验证',
              deps: ['401'],
              body: '## 声明的检查\n运行 `npm test`，全部通过。',
              files: ['plugins/flowdeck/src/__tests__/plan-principles-t6.test.ts'],
            },
          ],
        },
        {
          dataDir: tmpData,
          config: createDefaultFlowDeckConfigV1(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
        },
      )

      assert.equal(res.ok, true)
      assert.ok(
        res.dependencyEdges?.some(
          (e) => e.from === '401' && e.to === '402' && e.label === EDGE_LABEL_CONFLICT,
        ),
        'write-conflict serialization edge 401->402 must be labeled 避免同时改同一处',
      )
      assert.ok(
        res.dependencyEdges?.some(
          (e) => e.from === '401' && e.to === '403' && e.label === EDGE_LABEL_ARTIFACT,
        ),
        'explicit dependency 401->403 must be labeled 要它的成果',
      )

      const packMd = await fs.readFile(res.coordinatorPackPath!, 'utf8')
      assert.ok(packMd.includes('#401（避免同时改同一处）'))
      assert.ok(packMd.includes('#401（要它的成果）'))
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('T4/T5 wiring: passes raw title, body, and labels into manifestCache.getOrCollect so readonly #145 hits scope roots (not 未命中特定包根)', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t6-map-145-'))
    try {
      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      const res = await planDemandExecution(
        {
          cwd: REPO_ROOT,
          objective: '验证只读票 #145 接入工作区地图范围根',
          integrationBranch: 'integrate/t6-readonly-145',
          baseCommit: VALID_COMMIT,
          forceOrchestration: true,
          tickets: [
            {
              ticketKey: '145',
              title: ISSUE_145_TITLE,
              body: ISSUE_145_BODY,
              labels: ['ready-for-agent', 'wayfinder:research'],
              ticketKind: 'map',
            },
          ],
        },
        {
          dataDir: tmpData,
          config: await configStore.load(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          promptRegistry: registry,
        },
      )

      assert.equal(res.ok, true)
      const task145 = res.tasks?.[0]
      assert.ok(task145)
      assert.equal(task145.writeTools, false)
      assert.equal(task145.manifestSummary?.injected, true)
      assert.equal(task145.manifestSummary?.source, 'workspace-map')
      assert.ok(
        task145.manifestSummary?.reason && !task145.manifestSummary.reason.includes('未命中特定包根'),
        `expected scoped workspace map reason, got: ${task145.manifestSummary?.reason}`,
      )

      const spec145 = await fs.readFile(task145.specPath!, 'utf8')
      assert.ok(spec145.includes('## 路标'))
      assert.ok(spec145.includes('## 只读工作区地图'))
      assert.ok(spec145.includes('packages/flowdeck/src/'))
      assert.ok(spec145.includes('plugins/flowdeck/src/'))
      assert.ok(spec145.includes('docs/specs/flowdeck-ux-flow-and-ui-fit.md'))
      assert.ok(spec145.includes(READONLY_GUARDRAIL_LINE))
      assert.ok(spec145.includes(ROLE_SELECTION_INSTRUCTION_LINE))
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})
