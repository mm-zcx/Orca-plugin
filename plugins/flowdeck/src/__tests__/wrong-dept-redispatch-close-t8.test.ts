/**
 * T8 (#169): Wrong department or wrong member skill handling, re-dispatch, and map ticket close/unblock.
 *
 * Covers Spec §4.3, §4.4 Step 3, ADR-0015, and all 5 required test cases:
 *   1. Task spec first instruction line is WRONG_DEPARTMENT_STOP_LINE (and fixed 3-line ordering + budget safety).
 *   2. Wrong-department re-dispatch cancels old task (naming successor), creates a NEW task (no --retry-of),
 *      keeps task body identical except assignment, and NEVER relaxes write permission on readonly tickets.
 *   3. Wrong/missing member skill sends ONE follow-up line (`orca orchestration send --to dispatch:<id>`)
 *      to the same Worker without cancelling the task or creating a new task.
 *   4. After re-dispatch, only ONE active task exists for the ticket and P7 passes (whereas an extra
 *      uncancelled active task still blocks P7).
 *   5. Closing an upstream map ticket via `flowdeck_issue_patch(close: true)` unblocks its downstream
 *      dependent ticket so it appears in `flowdeck_map_snapshot(frontierOnly: true)`.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChatRegistry } from '../chat-registry.ts'
import { loadFlowDeckCoreRuntime } from '../core-facade.ts'
import type {
  DepartmentIndex,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
} from '../orca-types.ts'
import { createOrchestrationService } from '../orchestration.ts'
import {
  READONLY_GUARDRAIL_LINE,
  ROLE_SELECTION_INSTRUCTION_LINE,
  SPEC_FILE_MAX_BYTES,
  WRONG_DEPARTMENT_STOP_LINE,
  buildCancelTaskCommand,
  buildCoordinatorPack,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  buildSkillFollowUpCommand,
  createConfigStore,
  createPromptRegistry,
  getPrincipleItem,
  maxCoordinatorPackChars,
  utf8ByteLength,
} from '../routing/index.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '../..')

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
        {
          key: 'design/ux-architect',
          name: 'UX 架构师',
          scope: '信息架构与交互流设计',
          path: '/prompts/design/ux-architect.md',
        },
      ],
    },
  ],
  other: [
    {
      key: 'custom/feishu-integration-developer',
      name: '飞书集成开发工程师',
      scope: '飞书机器人与多维表格集成',
      path: '/prompts/custom/feishu.md',
    },
  ],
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

/**
 * Strips assignment-specific parts (header title/meta, `## 归属`, and `## 角色指令`) so we can
 * verify that every other section of the task spec stays byte-for-byte identical after re-dispatch.
 */
function stripAssignmentSections(markdown: string): string {
  const lines = markdown.split('\n')
  // Drop line 0 (`# [#key] [roleName] title`) and optional line 1 (`<!-- FLOWDECK-META: ... -->`)
  let startIdx = 1
  if (lines[1]?.startsWith('<!-- FLOWDECK-META:')) startIdx = 2
  const body = lines.slice(startIdx).join('\n').trim()
  return body
    .replace(/## 归属\n[\s\S]*?(?=\n\n## )/g, '## 归属\n<ASSIGNMENT>')
    .replace(
      /## 角色指令[\s\S]*?(?=\n\n## (?:只读工作区|Lean Coding|工单与编排汇报护栏))/g,
      '## 角色指令\n<PERSONA>',
    )
}

describe('T8 (#169): Wrong department stop line, re-dispatch, skill follow-up & map close unblock', () => {
  it('places WRONG_DEPARTMENT_STOP_LINE as the first instruction line in task specs & Path B briefs, ahead of role-selection and readonly guardrail', () => {
    const specReadonly = buildPlanSpecFile({
      planId: 'plan_t8_line1',
      ticketKey: '169',
      title: '[T8] 归错部门或 skill 加载不对',
      body: '核查 `plugins/flowdeck/src/routing/brief-builder.ts` 任务说明第一行。',
      files: ['plugins/flowdeck/src/routing/brief-builder.ts'],
      smartRoutingEffective: true,
      roleKey: 'dept/design',
      roleName: '设计部',
      assignmentKind: 'department',
      departmentName: '设计部',
      writeTools: false,
    })

    const nonEmptyLines = specReadonly.markdown
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    assert.ok(nonEmptyLines[0]?.startsWith('# [#169]'), 'line 0 must keep [#169] association invariant')
    assert.ok(nonEmptyLines[1]?.startsWith('<!-- FLOWDECK-META:'), 'line 1 must keep FLOWDECK-META')
    assert.equal(
      nonEmptyLines[2],
      WRONG_DEPARTMENT_STOP_LINE,
      'first task instruction line immediately after header/meta must be WRONG_DEPARTMENT_STOP_LINE',
    )
    assert.ok(
      WRONG_DEPARTMENT_STOP_LINE.includes(
        '这张票不归你（不需要你的成员 skill）时，不要绕，直接回报，原因写归错部门',
      ),
    )

    // Verify exact ordering of the 3 fixed Worker instruction lines
    const idxWrongDept = specReadonly.markdown.indexOf(WRONG_DEPARTMENT_STOP_LINE)
    const idxRoleSel = specReadonly.markdown.indexOf(ROLE_SELECTION_INSTRUCTION_LINE)
    const idxReadonly = specReadonly.markdown.indexOf(READONLY_GUARDRAIL_LINE)
    assert.ok(idxWrongDept > 0 && idxRoleSel > idxWrongDept && idxReadonly > idxRoleSel)

    // Path B standalone brief also carries WRONG_DEPARTMENT_STOP_LINE right after title
    const brief = buildPathBRoleBrief({
      ticketKey: '169',
      title: '单票直跑检查',
      body: '检查第一行指令',
      smartRoutingEffective: true,
      roleKey: 'dept/design',
      roleName: '设计部',
      writeTools: false,
    })
    const briefLines = brief.markdown
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    assert.equal(briefLines[1], WRONG_DEPARTMENT_STOP_LINE)

    // Budget stress test: 15 KiB persona + 20 KiB body still preserves WRONG_DEPARTMENT_STOP_LINE <= SPEC_FILE_MAX_BYTES
    const stressed = buildPlanSpecFile({
      planId: 'plan_t8_stress',
      ticketKey: '169',
      title: '超长正文与超长角色预算压力测试',
      body: `## 声明的检查\n运行 \`npm test\`，全部通过。\n\n${'长正文段落内容。'.repeat(1800)}`,
      smartRoutingEffective: true,
      roleKey: 'dept/design',
      roleName: '设计部',
      personaMarkdown: `# Persona\n${'超长角色说明正文。'.repeat(1200)}`,
      writeTools: true,
    })
    assert.ok(utf8ByteLength(stressed.markdown) <= SPEC_FILE_MAX_BYTES)
    assert.ok(stressed.markdown.includes(WRONG_DEPARTMENT_STOP_LINE))
  })

  it('includes Spec §4.3 handling, re-dispatch vs skill follow-up commands, and flowdeck_issue_patch(close) in Coordinator Pack Section 2 within budget', () => {
    const pack = buildCoordinatorPack({
      planId: 'plan_t8_pack',
      objective: 'T8 协调者包第 2 节校验',
      workspaceDir: REPO_ROOT,
      hostKind: 'local',
      smartRoutingEffective: true,
      planJsonPath: '/tmp/plan/plan.json',
      integrationBranch: 'integrate/orchestration-reliability',
      baseCommit: '6dfe9fc',
      concurrencyCeiling: 2,
      runCreateCommand: "orca orchestration run-create --objective 'T8' --json --environment local",
      tasks: [
        {
          ticketKey: '169',
          taskTitle: '[#169] [实现工程师] T8',
          wave: 0,
          track: 'execution',
          roleKey: 'builtin/implementer',
          roleName: '实现工程师',
          writeTools: true,
          workspaceIsolation: 'new-child',
          selectedAgent: 'claude',
          selectedModel: 'claude-sonnet-4-6',
          selectedEffort: 'high',
          routingDecision: 'primary',
          hopIndex: 0,
          specFilePath: '/tmp/plan/specs/169.md',
          effectiveDependsOn: [],
          taskCreateCommand:
            "orca orchestration task-create --run <run_id> --task-title '[#169]' --spec-file /tmp/plan/specs/169.md --json --environment local",
          workerStartCommand:
            'orca orchestration worker-start --run <run_id> --task <id_#169> --agent claude --worktree new-child --base-branch integrate/orchestration-reliability --json --environment local',
          retryRecipes: [],
        },
      ],
    })

    assert.ok(pack.chars <= maxCoordinatorPackChars(1), `pack ${pack.chars} > ${maxCoordinatorPackChars(1)}`)
    assert.ok(pack.markdown.includes('flowdeck_issue_patch(close=true)'))
    assert.ok(pack.markdown.includes('frontierOnly'))
    assert.ok(pack.markdown.includes('--retry-of'))
    assert.ok(pack.markdown.includes('send --to dispatch:'))
    assert.ok(pack.markdown.includes('归错部门'))

    // Pure command builders emit exact safe shell commands
    const cancelCmd = buildCancelTaskCommand({
      taskId: 'task_old_169',
      replacedBy: 'task_new_169',
      environment: 'local',
    })
    assert.ok(cancelCmd.includes('task-update'))
    assert.ok(cancelCmd.includes('--id task_old_169'))
    assert.ok(cancelCmd.includes('--status failed'))
    assert.ok(cancelCmd.includes('cancelled:'))
    assert.ok(cancelCmd.includes('task_new_169'))
    assert.equal(cancelCmd.includes('--from'), false)

    const followUpCmd = buildSkillFollowUpCommand({
      dispatchId: 'ctx_worker_169',
      ticketKey: '169',
      skillKey: 'design/ui-designer',
      text: '请加载 UI 设计师 skill 检查配色令牌',
      environment: 'local',
    })
    assert.ok(followUpCmd.includes('orchestration send --to dispatch:ctx_worker_169'))
    assert.ok(followUpCmd.includes('design/ui-designer'))
    assert.equal(followUpCmd.includes('task-create'), false)
    assert.equal(followUpCmd.includes('--from'), false)
  })

  it('re-dispatches wrong-department ticket: cancels old task, creates new task (no --retry-of), preserves body except assignment, never relaxes writeTools, and passes P7', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t8-redispatch-'))
    try {
      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      await registry.writeDepartmentIndex(SAMPLE_DEPT_INDEX)
      const chatRegistry = createChatRegistry()
      const coord = chatRegistry.registerChat({
        orcaSessionId: 'coord-session-t8',
        title: '编排: T8',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws_1',
        workspaceName: 'repo',
        updatedAt: Date.now(),
      })
      chatRegistry.bindChatToRun(coord.chatRef, 'run_t8_1')

      const cliCalls: string[][] = []
      const ws: LocalOrcaWorkspace = {
        id: 'ws_1',
        name: 'Orca-plugin',
        path: REPO_ROOT,
        branch: 'integrate/orchestration-reliability',
        kind: 'worktree',
        projectId: 'proj_1',
        hostId: 'local',
      }

      const service = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [ws],
        getFocusedCwd: () => REPO_ROOT,
        chatRegistry,
        getConfig: () => configStore.load(),
        getAgentCatalog: async () => makeCatalog(),
        promptRegistry: registry,
        cliDeps: {
          execFile: async (_cmd, args) => {
            cliCalls.push([...args])
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return { stdout: JSON.stringify({ ok: true, result: { runs: [{ id: 'run_t8_1', objective: 'T8 Run' }] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              return { stdout: JSON.stringify({ ok: true, result: { run: { id: 'run_t8_1', coordinator_handle: 'coord-session-t8' } } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    tasks: [
                      { id: 'task_old_169', title: '[#169] [设计部] 修复 RPC 路由重派', status: 'dispatched' },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    workers: [
                      {
                        dispatchId: 'ctx_old_169',
                        taskId: 'task_old_169',
                        state: 'working',
                        liveness: 'live',
                        terminalState: 'active',
                      },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return { stdout: JSON.stringify({ ok: true, result: { gates: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-stop') {
              return { stdout: JSON.stringify({ ok: true, result: { stopped: true } }), stderr: '' }
            }
            if (args[0] === 'agent' && args[1] === 'send') {
              return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req_t8_1' } }), stderr: '' }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
      })

      // Hydrate live snapshot so `cachedSnapshot` sees 1 active task `task_old_169` on ticket #169
      await service.snapshot({ forceRefresh: true })

      const ticketBody =
        '## 目标\n修复 RPC 路由重派与关票解锁。\n\n## 声明的检查\n运行 `npm run check` 与 `npm test`，全部通过。'

      // Baseline spec as originally assigned to `dept/design`
      const origSpec = buildPlanSpecFile({
        planId: 'plan_orig',
        ticketKey: '169',
        title: '修复 RPC 路由重派',
        body: ticketBody,
        files: ['plugins/flowdeck/src/orchestration.ts'],
        integrationBranch: 'integrate/orchestration-reliability',
        baseCommit: '6dfe9fc1234567890abcdef1234567890abcdef1',
        smartRoutingEffective: true,
        roleKey: 'dept/design',
        roleName: '设计部',
        assignmentKind: 'department',
        departmentName: '设计部',
        writeTools: true,
      })

      // Re-dispatch to `default` (single roleKey path)
      const res = await service.steer({
        runId: 'run_t8_1',
        kind: 'redispatch_assignment',
        ticketKey: '169',
        taskId: 'task_old_169',
        dispatchId: 'ctx_old_169',
        roleKey: 'default',
        cwd: REPO_ROOT,
        integrationBranch: 'integrate/orchestration-reliability',
        baseCommit: '6dfe9fc1234567890abcdef1234567890abcdef1',
        concurrencyCeiling: 2,
        ticket: {
          ticketKey: '169',
          title: '修复 RPC 路由重派',
          body: ticketBody,
          labels: ['wayfinder:task'],
          files: ['plugins/flowdeck/src/orchestration.ts'],
        },
        text: '归错部门，改归默认重派',
      })

      assert.equal(res.ok, true, res.message)
      assert.equal(res.status, 'sent')
      assert.equal(res.mode, 'redispatch_new_task')
      assert.equal(res.cancelledTaskId, 'task_old_169')
      assert.equal(res.stoppedDispatchId, 'ctx_old_169')
      assert.ok(res.newSpecPath && res.newSpecMarkdown)

      // 1) Old worker was stopped (safe `--from`-free CLI) & old task cancel command emitted
      const stopCall = cliCalls.find((a) => a[0] === 'orchestration' && a[1] === 'worker-stop')
      assert.ok(stopCall && stopCall.includes('ctx_old_169'))
      assert.equal(stopCall.includes('--from'), false)
      assert.ok(res.cancelTaskCommand?.includes('task-update'))
      assert.ok(res.cancelTaskCommand?.includes('--id task_old_169'))
      assert.ok(res.cancelTaskCommand?.includes('--status failed'))
      assert.ok(res.cancelTaskCommand?.includes('cancelled:'))

      // 2) New task created with --spec-file and started with --base-branch (NEVER --retry-of)
      assert.ok(res.taskCreateCommand?.includes('task-create'))
      assert.ok(res.taskCreateCommand?.includes(res.newSpecPath))
      assert.ok(res.workerStartCommand?.includes('worker-start'))
      assert.ok(res.workerStartCommand?.includes('--base-branch integrate/orchestration-reliability'))
      assert.equal(res.workerStartCommand?.includes('--retry-of'), false)

      // 3) New spec on disk matches body byte-for-byte except assignment sections
      const diskSpec = await fs.readFile(res.newSpecPath, 'utf8')
      assert.equal(diskSpec, res.newSpecMarkdown)
      assert.ok(diskSpec.includes(WRONG_DEPARTMENT_STOP_LINE))
      assert.equal(
        stripAssignmentSections(diskSpec),
        stripAssignmentSections(origSpec.markdown),
        're-dispatched task spec body must remain identical except assignment',
      )
      assert.ok(diskSpec.includes('默认（实现工程师）') || diskSpec.includes('builtin/implementer'))
      assert.equal(diskSpec.includes('部门：设计部'), false)

      // 4) Post-redispatch self-check passes P7 (single active task per ticket after old task cancelled)
      assert.ok(res.principleChecklist)
      assert.equal(res.principleChecklist.hasBlocking, false)
      assert.equal(getPrincipleItem(res.principleChecklist, 'P7')?.status, 'pass')

      // 5) Readonly ticket re-dispatch NEVER relaxes write permission even when reassigned to default/implementer
      const readonlyRes = await service.steer({
        runId: 'run_t8_1',
        kind: 'redispatch_assignment',
        ticketKey: '170',
        taskId: 'task_old_170',
        roleKey: 'default',
        cwd: REPO_ROOT,
        integrationBranch: 'integrate/orchestration-reliability',
        baseCommit: '6dfe9fc1234567890abcdef1234567890abcdef1',
        concurrencyCeiling: 2,
        ticket: {
          ticketKey: '170',
          title: '只读调研工作区地图',
          body: '只读核查 `plugins/flowdeck/src/routing/workspace-manifest.ts`。',
          labels: ['wayfinder:research'],
          ticketKind: 'map',
          files: ['plugins/flowdeck/src/routing/workspace-manifest.ts'],
        },
        text: '改默认重派',
      })
      assert.equal(readonlyRes.ok, true, readonlyRes.message)
      assert.ok(readonlyRes.newSpecMarkdown?.includes('权限：只读'))
      assert.ok(readonlyRes.newSpecMarkdown?.includes(READONLY_GUARDRAIL_LINE))
      assert.equal(readonlyRes.newSpecMarkdown?.includes('权限：可写'), false)

      // 6) P7 still blocks when 2 active tasks exist on the same ticket and only 1 is cancelled
      const blockedP7 = await service.steer({
        runId: 'run_t8_1',
        kind: 'redispatch_assignment',
        ticketKey: '169',
        taskId: 'task_old_169',
        roleKey: 'default',
        cwd: REPO_ROOT,
        integrationBranch: 'integrate/orchestration-reliability',
        baseCommit: '6dfe9fc1234567890abcdef1234567890abcdef1',
        concurrencyCeiling: 2,
        ticket: {
          ticketKey: '169',
          title: '修复 RPC 路由重派',
          body: ticketBody,
          labels: ['wayfinder:task'],
          activeTaskCount: 2, // 2 active tasks -> cancelling 1 leaves 1 uncancelled -> P7 MUST block
        },
        text: '存在多余未取消任务时重派应被 P7 拦住',
      })
      assert.equal(blockedP7.ok, false)
      assert.equal(blockedP7.status, 'plan_blocked')
      assert.equal(getPrincipleItem(blockedP7.principleChecklist!, 'P7')?.status, 'blocking')
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('sends ONE follow-up line to the SAME Worker when member skill loading is wrong, without stopping or creating a new task', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t8-skill-followup-'))
    try {
      const chatRegistry = createChatRegistry()
      const coord = chatRegistry.registerChat({
        orcaSessionId: 'coord-session-skill',
        title: '编排: T8 skill',
        agent: 'claude',
        state: 'working',
        workspaceId: 'ws_1',
        workspaceName: 'repo',
        updatedAt: Date.now(),
      })
      chatRegistry.bindChatToRun(coord.chatRef, 'run_t8_skill')

      const cliCalls: string[][] = []
      const sentTexts: string[] = []
      const service = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [],
        getFocusedCwd: () => null,
        chatRegistry,
        cliDeps: {
          execFile: async (_cmd, args) => {
            cliCalls.push([...args])
            if (args[0] === 'agent' && args[1] === 'send') {
              const bodyIdx = args.indexOf('--message')
              if (bodyIdx >= 0 && args[bodyIdx + 1]) sentTexts.push(args[bodyIdx + 1]!)
              else sentTexts.push(args.join(' '))
              return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req_skill_1' } }), stderr: '' }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
      })

      const res = await service.steer({
        runId: 'run_t8_skill',
        kind: 'skill_followup',
        ticketKey: '145',
        dispatchId: 'ctx_design_145',
        skillKey: 'design/ui-designer',
        text: '请补充加载 design/ui-designer 成员 skill 并核对视觉令牌',
      })

      assert.equal(res.ok, true, res.message)
      assert.equal(res.status, 'sent')
      assert.equal(res.mode, 'skill_followup_same_worker')
      assert.ok(res.followUpCommand?.includes('orca orchestration send --to dispatch:ctx_design_145'))
      assert.ok(res.followUpCommand?.includes('design/ui-designer'))

      // Strictly NO worker-stop, NO cancelled task, NO new spec file, NO task-create/worker-start
      assert.equal(
        cliCalls.some((a) => a[0] === 'orchestration' && a[1] === 'worker-stop'),
        false,
        'skill follow-up must NEVER stop the Worker',
      )
      assert.equal(res.cancelledTaskId, undefined)
      assert.equal(res.newSpecPath, undefined)
      assert.equal(res.taskCreateCommand, undefined)
      assert.equal(res.workerStartCommand, undefined)
      assert.ok(
        sentTexts.some((t) => t.includes('dispatch:ctx_design_145') && t.includes('不要新建任务')),
      )
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('unblocks downstream ticket into flowdeck_map_snapshot(frontierOnly=true) after closing upstream via flowdeck_issue_patch(close=true)', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t8-close-unblock-'))
    const dataDir = path.join(tmpRoot, 'data')
    const wsDir = path.join(tmpRoot, 'workspace')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(wsDir, { recursive: true })

    const runtime = await loadFlowDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '1.1.0',
      disableIpc: true,
      stderrWrite: () => undefined,
    })

    try {
      // Configure temporary workspace to use local Markdown tracker backend
      const sel = await runtime.services.workspace.selectBackend({
        cwd: wsDir,
        backendId: 'markdown',
      })
      assert.equal(sel.ok, true, JSON.stringify(sel))

      const session = { cwd: wsDir, sessionId: 't8-close-unblock-test' }

      // Create a map with 2 tickets: A (unblocked) and B (blocked by A)
      const created = (await runtime.assembly.deckTools.exec(
        'deck_map_plan_create',
        {
          title: 'T8 关票解锁前沿验证地图',
          body: '验证上游关票后下游出现在 frontierOnly 可接票中。',
          children: [
            {
              key: 'upstream-a',
              title: '上游票 A：实现接口',
              body: '完成接口与检查。',
              kind: 'map-ticket',
              label: 'wayfinder:task',
            },
            {
              key: 'downstream-b',
              title: '下游票 B：依赖 A 的集成测试',
              body: '依赖 A 合回后开工。',
              kind: 'map-ticket',
              label: 'wayfinder:task',
            },
          ],
          edges: [
            { from: 'downstream-b', to: 'upstream-a', type: 'blocked-by' },
          ],
        },
        session,
      )) as {
        status: string
        data?: { map?: { key?: string }; mapKey?: string; created?: Array<{ id?: string; key?: string }> }
      }
      assert.equal(created.status, 'ok', JSON.stringify(created))
      const mapKey = String(created.data?.map?.key ?? created.data?.mapKey ?? '')
      assert.ok(mapKey, `expected mapKey from deck_map_plan_create: ${JSON.stringify(created)}`)

      // Mark both tickets as unclaimed (Assignees: empty) so frontierOnly reflects open + unclaimed + unblocked
      const scratchDir = path.join(wsDir, '.scratch')
      const walkMd = async (dir: string): Promise<string[]> => {
        const out: string[] = []
        for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name)
          if (ent.isDirectory()) out.push(...(await walkMd(full)))
          else if (ent.isFile() && ent.name.endsWith('.md') && ent.name !== 'map.md') out.push(full)
        }
        return out
      }
      for (const mdFile of await walkMd(scratchDir)) {
        const raw = await fs.readFile(mdFile, 'utf8')
        await fs.writeFile(mdFile, raw.replace('Status: claimed', 'Status: open\nAssignees:'), 'utf8')
      }

      // Read full snapshot to locate A and B keys
      const fullSnap = (await runtime.assembly.deckTools.exec(
        'deck_map_snapshot',
        { key: mapKey, frontierOnly: false },
        session,
      )) as {
        status: string
        data?: { children?: Array<{ key: string; title: string; state: string; blockedBy?: string[] }> }
      }
      assert.equal(fullSnap.status, 'ok', JSON.stringify(fullSnap))
      const children = fullSnap.data?.children ?? []
      const ticketA = children.find((c) => c.title.includes('上游票 A'))
      const ticketB = children.find((c) => c.title.includes('下游票 B'))
      assert.ok(ticketA && ticketB, `expected both A and B in children: ${JSON.stringify(children)}`)

      // Before closing A: frontierOnly contains ONLY A, NOT B
      const frontierBefore = (await runtime.assembly.deckTools.exec(
        'deck_map_snapshot',
        { key: mapKey, frontierOnly: true },
        session,
      )) as {
        status: string
        data?: { children?: Array<{ key: string }> }
      }
      assert.equal(frontierBefore.status, 'ok', JSON.stringify(frontierBefore))
      const keysBefore = (frontierBefore.data?.children ?? []).map((c) => c.key)
      assert.deepEqual(keysBefore, [ticketA.key], 'before closing A, only A should be in frontierOnly')

      // Close A via flowdeck_issue_patch(close=true) with commit & check comment
      const patched = (await runtime.assembly.deckTools.exec(
        'deck_issue_patch',
        {
          key: ticketA.key,
          close: true,
          comment: '已合回集成分支（commit abc1234），声明的检查全部通过。',
        },
        session,
      )) as { status: string; data?: { ticket?: { state?: string } } }
      assert.equal(patched.status, 'ok', JSON.stringify(patched))
      assert.equal(patched.data?.ticket?.state, 'closed')

      // After closing A: B is now unblocked and appears in frontierOnly!
      const frontierAfter = (await runtime.assembly.deckTools.exec(
        'deck_map_snapshot',
        { key: mapKey, frontierOnly: true },
        session,
      )) as {
        status: string
        data?: { children?: Array<{ key: string }> }
      }
      assert.equal(frontierAfter.status, 'ok', JSON.stringify(frontierAfter))
      const keysAfter = (frontierAfter.data?.children ?? []).map((c) => c.key)
      assert.deepEqual(keysAfter, [ticketB.key], 'after closing A, downstream B must appear in frontierOnly')
    } finally {
      await runtime.dispose()
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
