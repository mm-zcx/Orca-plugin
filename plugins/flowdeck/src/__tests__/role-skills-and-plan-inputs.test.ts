import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChatRegistry } from '../chat-registry.ts'
import { createOrchestrationService } from '../orchestration.ts'
import type { DepartmentIndex, LocalOrcaWorkspace, OrcaAgentCatalog } from '../orca-types.ts'
import {
  EMPTY_DEPARTMENT_INDEX,
  ROLE_CLASSIFICATION_CHECK_INTERVAL_MS,
  ROLE_CLASSIFICATION_MIN_DEPARTMENT_MEMBERS,
  ROLE_SELECTION_INSTRUCTION_LINE,
  TRACK_DEFAULT_BUILTIN_ROLES,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  createConfigStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  createRoleClassificationController,
  findUnclassifiedMemberSkills,
  planDemandExecution,
  resolveRoleClassificationSkillPath,
  resolveRoleSelectionSkillPath,
} from '../routing/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..', '..')

const FIXED_SAMPLE_INDEX: DepartmentIndex = {
  schemaVersion: 1,
  departments: [
    {
      id: 'design',
      roleKey: 'dept/design',
      name: '设计部',
      scopeTerms: [
        '视觉',
        '视觉令牌',
        'UI',
        'UX',
        '界面设计',
        '视觉设计',
        '交互设计',
        '设计系统',
        '样式',
        '主题',
        '布局',
        '交互',
        '品牌',
        '配色',
        '排版',
        '原型',
      ],
      members: [
        {
          key: 'design/design-brand-guardian',
          name: '品牌守护者',
          scope: '品牌视觉一致性、配色与风格规范把关',
        },
        {
          key: 'design/design-ui-designer',
          name: 'UI 设计师',
          scope: '界面视觉、视觉令牌、组件样式与主题设计',
        },
        {
          key: 'design/design-ux-architect',
          name: 'UX 架构师',
          scope: '信息架构、布局层级与交互流设计',
        },
      ],
    },
  ],
  other: [
    {
      key: 'custom/feishu-integration-developer',
      name: '飞书集成开发工程师',
      scope: '飞书开放平台、机器人、消息卡片与多维表格集成开发',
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
            label: 'Sonnet 4.6',
            description: 'Default',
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

describe('T5 Role Classification & Role Selection Skills + Plan Input Completion (Spec §2.3, §2.4, §2.6)', () => {
  it('ships bilingual role-classification and role-selection skills as pure Markdown with disable-model-invocation: true', async () => {
    for (const lang of ['en', 'zh'] as const) {
      const clsPath = resolveRoleClassificationSkillPath(PLUGIN_ROOT, lang)
      const selPath = resolveRoleSelectionSkillPath(PLUGIN_ROOT, lang)
      const clsMd = await fs.readFile(clsPath, 'utf8')
      const selMd = await fs.readFile(selPath, 'utf8')

      assert.match(clsMd, /^---\r?\n[\s\S]*name:\s*role-classification[\s\S]*disable-model-invocation:\s*true[\s\S]*---/m)
      assert.match(clsMd, /departments\.json/)
      assert.match(clsMd, /other/)

      assert.match(selMd, /^---\r?\n[\s\S]*name:\s*role-selection[\s\S]*disable-model-invocation:\s*true[\s\S]*---/m)
      assert.match(selMd, /departments\.json/)
      assert.match(selMd, /other/)
    }

    assert.equal(ROLE_CLASSIFICATION_CHECK_INTERVAL_MS, 24 * 60 * 60 * 1000)
    assert.equal(ROLE_CLASSIFICATION_MIN_DEPARTMENT_MEMBERS, 3)
  })

  it('produces zero departments and routes ALL tasks to default when departments.json is absent', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-no-dept-json-'))
    const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-pack-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-ws-'))
    try {
      const designDir = path.join(tmpPack, 'design')
      await fs.mkdir(designDir, { recursive: true })
      for (const file of ['design-ui-designer.md', 'design-ux-architect.md', 'design-brand-guardian.md']) {
        await fs.writeFile(
          path.join(designDir, file),
          `---\nname: ${file}\ndescription: UI 视觉与设计系统\n---\n# ${file}\n`,
          'utf8',
        )
      }

      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      const imported = await registry.importSource({
        sourcePath: designDir,
        mode: 'link',
        namespace: 'design',
      })
      assert.equal(imported.ok, true)

      // No departments.json on disk -> roster has 0 departments
      const loaded = await registry.loadRoster()
      assert.equal(loaded.departmentIndex.departments.length, 0)
      assert.equal(loaded.departmentIndex.other.length, 3)
      assert.deepEqual(
        loaded.members.map((m) => m.key),
        ['builtin/architect', 'builtin/implementer', 'builtin/researcher'],
      )

      // Plan routes ALL tasks (even explicit UI/visual titles) to default roles
      const plan = await planDemandExecution(
        {
          cwd: tmpWs,
          objective: 'No departments.json',
          tickets: [
            { ticketKey: '145', title: '[U1] 宿主视觉令牌与界面设计' },
            { ticketKey: '147', title: '[U3] Preset UI 闭环与布局' },
          ],
        },
        {
          dataDir: tmpData,
          config: await configStore.load(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          promptRegistry: registry,
          materialize: false,
        },
      )

      assert.equal(plan.ok, true)
      for (const task of plan.tasks ?? []) {
        assert.equal(task.assignmentKind, 'default')
        assert.equal(task.departmentId, null)
        assert.equal(task.roleKey, TRACK_DEFAULT_BUILTIN_ROLES[task.track])
      }
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpPack, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('dispatches role classification once when unclassified roles exist, and zero times when none exist', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-cls-'))
    const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-cls-pack-'))
    try {
      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      const dispatches: Array<{ trigger: string; count: number; prompt: string }> = []
      const notices: string[] = []

      const controller = createRoleClassificationController({
        pluginRoot: PLUGIN_ROOT,
        promptRegistry: registry,
        getConfig: () => configStore.load(),
        dispatchTask: async (input) => {
          dispatches.push({
            trigger: input.reason,
            count: input.unclassifiedSkills.length,
            prompt: input.prompt,
          })
          return { ok: true }
        },
        onDispatchedNotice: ({ message }) => {
          notices.push(message)
        },
        checkIntervalMs: 60_000,
      })

      try {
        // 1. No imported roles -> 0 dispatches
        const emptyRes = await controller.checkAndDispatch('startup')
        assert.equal(emptyRes.dispatched, false)
        assert.equal(emptyRes.reason, 'no_unclassified_roles')
        assert.equal(dispatches.length, 0)
        assert.equal(notices.length, 0)

        // 2. Import 3 new roles -> triggers dispatch ONCE + notifies panel ONCE
        const designDir = path.join(tmpPack, 'design')
        await fs.mkdir(designDir, { recursive: true })
        await fs.writeFile(path.join(designDir, 'design-ui-designer.md'), '---\nname: UI 设计师\ndescription: 视觉令牌\n---\n# UI\n', 'utf8')
        await fs.writeFile(path.join(designDir, 'design-ux-architect.md'), '---\nname: UX 架构师\ndescription: 布局交互\n---\n# UX\n', 'utf8')
        await fs.writeFile(path.join(designDir, 'design-brand-guardian.md'), '---\nname: 品牌守护者\ndescription: 品牌配色\n---\n# Brand\n', 'utf8')

        const imp = await registry.importSource({
          sourcePath: designDir,
          mode: 'link',
          namespace: 'design',
        })
        assert.equal(imp.ok, true)

        const first = await controller.checkAndDispatch('import')
        assert.equal(first.dispatched, true)
        assert.equal(first.unclassifiedKeys.length, 3)
        assert.equal(dispatches.length, 1)
        assert.equal(notices.length, 1)
        assert.ok(dispatches[0]!.prompt.includes('role-classification'))
        assert.ok(dispatches[0]!.prompt.includes(registry.departmentsIndexPath))

        // 3. Repeated check for the same unclassified set does NOT double-dispatch
        const duplicate = await controller.checkAndDispatch('periodic')
        assert.equal(duplicate.dispatched, false)
        assert.equal(duplicate.reason, 'already_dispatched')
        assert.equal(dispatches.length, 1)

        // 4. Once departments.json records all 3 roles -> 0 unclassified, 0 dispatches
        await registry.writeDepartmentIndex({
          schemaVersion: 1,
          departments: FIXED_SAMPLE_INDEX.departments,
          other: [],
        })
        const afterClassified = await controller.checkAndDispatch('periodic')
        assert.equal(afterClassified.dispatched, false)
        assert.equal(afterClassified.reason, 'no_unclassified_roles')
        assert.equal(dispatches.length, 1)

        // 5. Periodic scheduler starts and stops cleanly
        controller.startPeriodicCheck()
        assert.equal(controller.isPeriodicCheckRunning(), true)
        controller.stopPeriodicCheck()
        assert.equal(controller.isPeriodicCheckRunning(), false)
      } finally {
        controller.dispose()
      }
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpPack, { recursive: true, force: true })
    }
  })

  it('injects the fixed role-selection skill instruction line into Worker task specs and Path B briefs', () => {
    const specOn = buildPlanSpecFile({
      planId: 'plan_t5',
      ticketKey: '145',
      title: '[U1] 宿主视觉令牌',
      body: '更新颜色变量与 Surface 层级',
      smartRoutingEffective: true,
      roleKey: 'dept/design',
      roleName: '设计部',
      writeTools: true,
    })
    assert.ok(specOn.markdown.includes(ROLE_SELECTION_INSTRUCTION_LINE))
    assert.ok(specOn.markdown.includes('role-selection'))

    const briefOn = buildPathBRoleBrief({
      ticketKey: '146',
      title: '[U2] RPC 底座',
      body: '实现作用域推送',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: '实现工程师',
      writeTools: true,
    })
    assert.ok(briefOn.markdown.includes(ROLE_SELECTION_INSTRUCTION_LINE))

    // Pure mode (smartRoutingEffective === false) omits routing/skill instruction
    const specOff = buildPlanSpecFile({
      planId: 'plan_t5_off',
      ticketKey: '146',
      title: '纯默认任务',
      smartRoutingEffective: false,
      writeTools: true,
    })
    assert.equal(specOff.markdown.includes(ROLE_SELECTION_INSTRUCTION_LINE), false)
  })

  it('passes body and labels through orchestration.launch into planning, department matching, permissions, and spec files', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-launch-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-launch-ws-'))
    try {
      await fs.writeFile(path.join(tmpWs, 'README.md'), '# Repo\n', 'utf8')
      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      await registry.writeDepartmentIndex(FIXED_SAMPLE_INDEX)

      const workspace: LocalOrcaWorkspace = {
        id: 'ws_local_1',
        name: 'Orca-plugin',
        path: tmpWs,
        hostId: 'local',
        kind: 'git',
      }
      const chatRegistry = createChatRegistry({ dataDir: tmpData })
      const service = createOrchestrationService({
        dataDir: tmpData,
        getWorkspaces: () => [workspace],
        getFocusedCwd: () => tmpWs,
        chatRegistry,
        getConfig: () => configStore.load(),
        getAgentCatalog: async () => makeCatalog(),
        promptRegistry: registry,
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          execFile: async (_cmd, args) => {
            if (args[0] === 'agent' && args[1] === 'launch') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    launch: {
                      outcome: { kind: 'chat', handle: 'orca_session_id:sess-t5-1' },
                      prompt: { outcome: 'delivered' },
                    },
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
          },
        },
      })

      // Ticket 501 has a neutral title, but its BODY mentions "视觉令牌" -> must match 设计部!
      // Ticket 502 has label "wayfinder:research" + ticketKind "map" -> must be readonly (writeTools: false)!
      const launched = await service.launch({
        cwd: tmpWs,
        objective: '验证正文与标签进入编排计划',
        tickets: [
          {
            ticketKey: '501',
            title: '重构侧栏头部组件',
            body: '需要按照最新的视觉令牌与组件样式规范调整顶栏高度和配色对比度。',
            labels: ['ready-for-agent', 'wayfinder:task'],
            ticketKind: 'map',
          },
          {
            ticketKey: '502',
            title: '梳理 Worker 同步机制',
            body: '阅读 RPC 路由并输出事实报告，不修改生产代码。',
            labels: ['wayfinder:research'],
            ticketKind: 'map',
          },
        ],
      })

      assert.equal(launched.ok, true, launched.message)
      assert.ok(launched.planId)

      const planJsonPath = path.join(tmpData, 'plans', launched.planId!, 'plan.json')
      const planJson = JSON.parse(await fs.readFile(planJsonPath, 'utf8')) as {
        tasks: Array<{
          ticketKey: string
          roleKey: string
          assignmentKind: string
          departmentId: string | null
          matchedScopeTerms: string[]
          writeTools: boolean
          specPath: string
        }>
      }

      const t501 = planJson.tasks.find((t) => t.ticketKey === '501')!
      const t502 = planJson.tasks.find((t) => t.ticketKey === '502')!

      // #501 matched 设计部 purely from BODY terms, and got writeTools: true from wayfinder:task
      assert.equal(t501.assignmentKind, 'department')
      assert.equal(t501.departmentId, 'design')
      assert.equal(t501.roleKey, 'dept/design')
      assert.ok(t501.matchedScopeTerms.includes('视觉令牌'))
      assert.equal(t501.writeTools, true)

      const spec501 = await fs.readFile(t501.specPath, 'utf8')
      assert.ok(spec501.includes('按照最新的视觉令牌与组件样式规范'))
      assert.ok(spec501.includes(ROLE_SELECTION_INSTRUCTION_LINE))

      // #502 stayed default and got writeTools: false from wayfinder:research label
      assert.equal(t502.assignmentKind, 'default')
      assert.equal(t502.departmentId, null)
      assert.equal(t502.writeTools, false)

      const spec502 = await fs.readFile(t502.specPath, 'utf8')
      assert.ok(spec502.includes('阅读 RPC 路由并输出事实报告'))
      assert.ok(spec502.includes(ROLE_SELECTION_INSTRUCTION_LINE))
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('supports renaming, moving members, and dissolving departments in departments.json without touching user role files', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t5-dept-mgmt-'))
    const overridesDir = path.join(tmpData, 'prompts', 'overrides')
    try {
      await fs.mkdir(overridesDir, { recursive: true })
      const feishuPath = path.join(overridesDir, 'feishu-integration-developer.md')
      const feishuRaw = '---\nname: 飞书集成开发工程师\ndescription: 飞书集成\n---\n# Feishu\n'
      await fs.writeFile(feishuPath, feishuRaw, 'utf8')

      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      await registry.writeDepartmentIndex(FIXED_SAMPLE_INDEX)

      // 1. Rename 设计部 -> 体验设计部
      const renamed = await registry.renameDepartment({ departmentId: 'design', name: '体验设计部' })
      assert.equal(renamed.ok, true)
      assert.equal(renamed.departmentIndex?.departments[0]?.name, '体验设计部')

      // 2. Move feishu into design, then back to 其他 (null)
      const movedIn = await registry.moveMemberSkill({
        memberKey: 'custom/feishu-integration-developer',
        targetDepartmentId: 'design',
      })
      assert.equal(movedIn.ok, true)
      assert.equal(movedIn.departmentIndex?.departments[0]?.members.some((m) => m.key === 'custom/feishu-integration-developer'), true)
      assert.equal(movedIn.departmentIndex?.other.length, 0)

      const movedOut = await registry.moveMemberSkill({
        memberKey: 'custom/feishu-integration-developer',
        targetDepartmentId: null,
      })
      assert.equal(movedOut.ok, true)
      assert.equal(movedOut.departmentIndex?.other.some((m) => m.key === 'custom/feishu-integration-developer'), true)

      // 3. Dissolve design -> 0 departments, all members moved into other
      const dissolved = await registry.dissolveDepartment({ departmentId: 'design' })
      assert.equal(dissolved.ok, true)
      assert.equal(dissolved.departmentIndex?.departments.length, 0)
      assert.equal(dissolved.departmentIndex?.other.length, 4)

      // 4. Verify unclassified detection & user file immutability
      const loaded = await registry.loadRoster({ forceReload: true })
      const stored = await registry.readStoredDepartmentIndex()
      assert.equal(findUnclassifiedMemberSkills(stored, loaded.memberSkills).length, 0)
      assert.equal(await fs.readFile(feishuPath, 'utf8'), feishuRaw)
      assert.equal(EMPTY_DEPARTMENT_INDEX.departments.length, 0)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })
})
