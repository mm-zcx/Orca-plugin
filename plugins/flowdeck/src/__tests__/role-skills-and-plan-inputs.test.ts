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
  extractTicketBodyForMatching,
  findUnclassifiedMemberSkills,
  matchTicketAssignment,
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
        '视觉设计',
        '视觉令牌',
        '视觉贴合',
        '视觉升级',
        '界面设计',
        '交互设计',
        '交互原型',
        'UI设计',
        'UX设计',
        '设计系统',
        '设计稿',
        '配色',
        '排版',
        '品牌视觉',
        'Surface Tier',
        'UI',
        'UX',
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
        branch: 'main',
        projectId: null,
        hostId: 'local',
        kind: 'worktree',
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
        baseCommit: '0123456789abcdef0123456789abcdef01234567',
        tickets: [
          {
            ticketKey: '501',
            title: '重构侧栏头部组件',
            body: '需要按照最新的视觉令牌与组件样式规范调整顶栏高度和配色对比度。\n\n## 声明的检查\n运行 `npm run test:panel`，全部通过。',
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

  it('calibrates department matching accurately with full realistic ticket bodies, parent spec paths, and UI/UX in acceptance criteria', () => {
    // 1. Spec §2.7 (#145–#149) with realistic full bodies (Parent referencing flowdeck-ux-flow-and-ui-fit.md + Acceptance criteria mentioning UI/UX)
    const specTickets: Array<{
      key: string
      title: string
      body: string
      labels: string[]
      expectedKind: 'department' | 'default'
    }> = [
      {
        key: '145',
        title: '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁',
        body: [
          '## Parent',
          'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 1、4、5 节）。',
          '## What to build',
          '完成 FlowDeck 面板的宿主视觉贴合底座与构建门禁升级，落地五层 Surface Tier 与五组 WCAG AA 语义配色。',
          '## Acceptance criteria',
          '- [ ] UI 面板样式与台架均从唯一宿主变量夹具取值，UX 对比度 >= 4.5:1。',
          '## 进度',
          '- 进度：100%',
        ].join('\n'),
        labels: ['ready-for-agent'],
        expectedKind: 'department',
      },
      {
        key: '146',
        title: '[U2] Worker 运行态作用域推送、共享紧急度计数与 Preset 持久化 RPC 底座',
        body: [
          '## Parent',
          'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 2.2、3.1 节；契约裁决见 #138 与 #139）。',
          '## What to build',
          '完成 Worker 运行态推送作用域隔离、跨端紧急度计数单一真源与 Workspace Dispatch Preset 持久化私有 RPC。',
          '## Acceptance criteria',
          '- [ ] UI 状态栏与面板计数一致，UX 切换工作区无旧条目残留，单测全绿。',
          '## 进度',
          '- 进度：100%',
        ].join('\n'),
        labels: ['ready-for-agent'],
        expectedKind: 'default',
      },
      {
        key: '147',
        title: '[U3] Workbench 导航返回栈、卡片式工单/子票墙、零假状态派发与 Preset UI 闭环',
        body: [
          '## Parent',
          'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 2、4.2 节）。',
          '## What to build',
          '重构 Workbench 日常主路径，落地工单详情轻量结构化排版与卡片式工单墙。',
          '## Acceptance criteria',
          '- [ ] Preset 保存失败时回滚 UI 选中态，UX 提示清晰。',
          '## 进度',
          '- 进度：100%',
        ].join('\n'),
        labels: ['ready-for-agent'],
        expectedKind: 'department',
      },
      {
        key: '148',
        title: '[U4] WorkRoute 实时同步守卫、跨视图行内 Takeover 与诚实卡片操作闭环',
        body: [
          '## Parent',
          'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 3、7.2 节；裁决见 #139）。',
          '## What to build',
          '打通 WorkRoute 运行态实时同步、跨视图行内 Takeover（四视图共用同一运行态视觉映射表）与诚实卡片操作闭环。',
          '## Acceptance criteria',
          '- [ ] 看板/Map/详情页 UI 点击接管分发正确，UX 停机确认走行内 alertdialog。',
          '## 进度',
          '- 进度：100%',
        ].join('\n'),
        labels: ['ready-for-agent'],
        expectedKind: 'default',
      },
      {
        key: '149',
        title: '[U5] 78 格同屏验收矩阵、宽屏卡片网格校验、零假状态 E2E 与真机 Experience Pass',
        body: [
          '## Parent',
          'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 7、8 节）。',
          '## What to build',
          '完成全波端到端自动化验收、78 格同屏验收矩阵生成与维护者真机 Experience Pass 交付。',
          '## Acceptance criteria',
          '- [ ] UI 78 格三联图与 UX 硬指标 100% 通过，全仓单测全绿。',
          '## 进度',
          '- 进度：100%',
        ].join('\n'),
        labels: ['ready-for-agent'],
        expectedKind: 'default',
      },
    ]

    for (const t of specTickets) {
      const res = matchTicketAssignment({
        ticket: { title: t.title, body: t.body, labels: t.labels },
        track: 'execution',
        departmentIndex: FIXED_SAMPLE_INDEX,
      })
      assert.equal(
        res.kind,
        t.expectedKind,
        `#${t.key} expected ${t.expectedKind}, got ${res.kind} (matched: ${res.matchedTerms.join(', ')})`,
      )
      if (t.expectedKind === 'department') {
        assert.equal(res.departmentId, 'design')
      } else {
        assert.equal(res.departmentId, null)
        assert.equal(res.roleKey, 'builtin/implementer')
      }
    }

    // 2. Historical planning map tickets (#138–#142) with full bodies
    const mapTickets: Array<{
      key: string
      title: string
      body: string
      labels: string[]
      expectedKind: 'department' | 'default'
    }> = [
      {
        key: '138',
        title: '裁决 Workbench 导航栈、零假状态派发与 Workspace Dispatch Preset 持久化动线',
        body: '## Question\n\n围绕零假状态硬约束，裁决工作台核心交互动线与状态契约，修正 Preset 持久化键不匹配问题。',
        labels: ['wayfinder:grilling'],
        expectedKind: 'default',
      },
      {
        key: '139',
        title: '裁决 WorkRoute 运行态实时同步、行内接管与会话操作闭环',
        body: '## Question\n\n围绕 WorkRoute 与 Orchestration Run 的实时同步与交互操作，统一 MapView 对 waiting 状态的视觉语义及计数单一真源。\n\n## 进度\n- 进度：100%',
        labels: ['wayfinder:grilling'],
        expectedKind: 'default',
      },
      {
        key: '140',
        title: '裁决 FlowDeck 视觉贴合令牌映射表（Token Map）、柔和化层级与结构候选',
        body: '## Question\n\n裁决 FlowDeck 的视觉升级契约：令牌映射表、柔和配色与边框阴影阶梯。',
        labels: ['wayfinder:grilling'],
        expectedKind: 'department',
      },
      {
        key: '141',
        title: '构建 FlowDeck 动线与宿主贴合视觉窄侧栏交互原型（深浅双色 + 280/320/380px 同屏验收）',
        body: '## Question\n\n将动线契约与视觉令牌落地为高保真可交互原型，验证排版与对比度。',
        labels: ['wayfinder:prototype'],
        expectedKind: 'department',
      },
      {
        key: '142',
        title: '收敛 FlowDeck 工作台动线重构与视觉贴合最终实施 Spec 与验收矩阵',
        body: '## Question\n\n对全部动线决策、视觉令牌映射表与交互原型做一致性审校，落盘 `docs/specs/flowdeck-ux-flow-and-ui-fit.md`。',
        labels: ['wayfinder:grilling'],
        expectedKind: 'department',
      },
    ]

    for (const t of mapTickets) {
      const res = matchTicketAssignment({
        ticket: { title: t.title, body: t.body, labels: t.labels },
        track: 'balanced',
        departmentIndex: FIXED_SAMPLE_INDEX,
      })
      assert.equal(
        res.kind,
        t.expectedKind,
        `#${t.key} expected ${t.expectedKind}, got ${res.kind} (matched: ${res.matchedTerms.join(', ')})`,
      )
    }

    // 3. Engineering / Feishu tickets with UI & UX in Acceptance criteria must stay default
    const defaultCases = [
      {
        title: '给 WorkRoute 表格加一列：同步状态',
        body: [
          '## 目标',
          '在 WorkRoute 表格新增一列展示同步状态字段与最近同步时间戳。',
          '## Acceptance criteria',
          '- [ ] UI 表格正确展示同步状态列，UX 刷新不闪烁。',
        ].join('\n'),
      },
      {
        title: '卡片操作闭环：批量关闭过期工单',
        body: [
          '## 目标',
          '支持对超过 30 天未更新的卡片工单批量关闭并写入操作日志。',
          '## Acceptance criteria',
          '- [ ] UI 批量关闭按钮状态真实，UX 失败时给出明确错误提示。',
        ].join('\n'),
      },
      {
        title: '飞书机器人：审批流同步到多维表格',
        body: [
          '## 目标',
          '将飞书审批流回调事件同步到飞书多维表格，异常进入重试队列。',
          '## Acceptance criteria',
          '- [ ] 飞书消息卡片 UI 字段完整，UX 错误回调可观测。',
        ].join('\n'),
      },
      {
        title: '设置页保存逻辑修复',
        body: [
          '## 目标',
          '修复设置页提交失败时未回滚本地状态的 bug。',
          '## 改动范围',
          '只改 `packages/flowdeck/src/panel/App.ts` 的提交与回滚逻辑，不改动配色与排版。',
          '## 验收标准',
          '- [ ] UI 错误提示与 UX 回滚一致。',
        ].join('\n'),
      },
    ]

    for (const c of defaultCases) {
      const res = matchTicketAssignment({
        ticket: { title: c.title, body: c.body, labels: ['ready-for-agent'] },
        track: 'execution',
        departmentIndex: FIXED_SAMPLE_INDEX,
      })
      assert.equal(
        res.kind,
        'default',
        `"${c.title}" must stay default, got ${res.kind} (matched: ${res.matchedTerms.join(', ')})`,
      )
    }

    // 4. Neutral title + visual design objective under `## 目标` MUST match 设计部
    const bodyDrivenDesign = matchTicketAssignment({
      ticket: {
        title: '设置页改版',
        body: [
          '## 目标',
          '重做设置页的配色与排版，和宿主的 Surface Tier 对齐。',
          '## 验收标准',
          '- [ ] 明暗双色对比度 >= 4.5:1。',
        ].join('\n'),
        labels: ['ready-for-agent'],
      },
      track: 'execution',
      departmentIndex: FIXED_SAMPLE_INDEX,
    })
    assert.equal(bodyDrivenDesign.kind, 'department')
    assert.equal(bodyDrivenDesign.departmentId, 'design')
    assert.equal(bodyDrivenDesign.roleKey, 'dept/design')
    assert.ok(bodyDrivenDesign.matchedTerms.includes('配色'))
    assert.ok(bodyDrivenDesign.matchedTerms.includes('排版'))
    assert.ok(bodyDrivenDesign.matchedTerms.includes('Surface Tier'))

    // 5. Path stripping sanity check
    const stripped = extractTicketBodyForMatching(
      '## Parent\n`docs/specs/flowdeck-ux-flow-and-ui-fit.md`\n## What to build\n调整 `src/ui/panel.ts` 里的状态同步',
    )
    assert.equal(stripped.includes('flowdeck-ux-flow-and-ui-fit'), false)
    assert.equal(stripped.includes('src/ui/panel.ts'), false)
    assert.ok(stripped.includes('状态同步'))
  })
})
