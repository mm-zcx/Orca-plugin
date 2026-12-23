import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { DepartmentIndex, DemandTicketInput, OrcaAgentCatalog } from '../orca-types.ts'
import {
  EMPTY_DEPARTMENT_INDEX,
  TRACK_DEFAULT_BUILTIN_ROLES,
  buildDepartmentRolePrompt,
  createConfigStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  inferTicketWriteTools,
  matchTicketAssignment,
  planDemandExecution,
} from '../routing/index.ts'

const TEST_SAMPLE_DEPARTMENT_INDEX: DepartmentIndex = {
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
        'UI设计',
        'UX设计',
        '设计系统',
        '设计稿',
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
        { key: 'design/design-brand-guardian', name: '品牌守护者', scope: '品牌视觉一致性、配色与风格规范把关' },
        { key: 'design/design-ui-designer', name: 'UI 设计师', scope: '界面视觉、视觉令牌、组件样式与主题设计' },
        { key: 'design/design-ui-finish-gate-reviewer', name: 'UI 完成度门禁评审', scope: '界面视觉完成度、对比度与表面层级评审' },
        { key: 'design/design-ux-architect', name: 'UX 架构师', scope: '信息架构、导航结构、布局层级与交互流设计' },
        { key: 'design/design-ux-researcher', name: 'UX 研究员', scope: '用户旅程、可用性评估与交互体验调研' },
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

const SPEC_27_TICKETS: readonly DemandTicketInput[] = [
  {
    ticketKey: '145',
    title: '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁',
    labels: ['ready-for-agent'],
  },
  {
    ticketKey: '146',
    title: '[U2] Worker 运行态作用域推送、共享紧急度计数与 Preset 持久化 RPC 底座',
    labels: ['ready-for-agent'],
  },
  {
    ticketKey: '147',
    title: '[U3] Workbench 导航返回栈、卡片式工单/子票墙、零假状态派发与 Preset UI 闭环',
    labels: ['ready-for-agent'],
  },
  {
    ticketKey: '148',
    title: '[U4] WorkRoute 实时同步守卫、跨视图行内 Takeover 与诚实卡片操作闭环',
    labels: ['ready-for-agent'],
  },
  {
    ticketKey: '149',
    title: '[U5] 78 格同屏验收矩阵、宽屏卡片网格校验、零假状态 E2E 与真机 Experience Pass',
    labels: ['ready-for-agent'],
  },
]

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

describe('T3 Default-First Roles (ADR-0016, Spec §2.2, §2.5–§2.7)', () => {
  it('produces exact Spec 2.7 assignments on #145–#149: #145/#147 -> 设计部, #146/#148/#149 -> 默认, all 5 writable', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-spec27-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-ws27-'))
    try {
      const res = await planDemandExecution(
        {
          cwd: tmpWs,
          objective: 'Replay #145–#149 with Spec 2.7 department index',
          tickets: [...SPEC_27_TICKETS],
        },
        {
          dataDir: tmpData,
          config: createDefaultFlowDeckConfigV1(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
        },
      )

      assert.equal(res.ok, true)
      assert.equal(res.tasks?.length, 5)

      const byKey = new Map(res.tasks!.map((t) => [t.ticketKey, t]))

      // #145 and #147 -> 设计部
      assert.equal(byKey.get('145')?.assignmentKind, 'department')
      assert.equal(byKey.get('145')?.departmentId, 'design')
      assert.equal(byKey.get('145')?.departmentName, '设计部')
      assert.equal(byKey.get('145')?.roleKey, 'dept/design')
      assert.equal(byKey.get('145')?.assignmentSource, 'department_scope')
      assert.ok((byKey.get('145')?.matchedScopeTerms?.length ?? 0) > 0)

      assert.equal(byKey.get('147')?.assignmentKind, 'department')
      assert.equal(byKey.get('147')?.departmentId, 'design')
      assert.equal(byKey.get('147')?.departmentName, '设计部')
      assert.equal(byKey.get('147')?.roleKey, 'dept/design')

      // #146, #148, #149 -> 默认 (Track Default Role, NOT feishu, NOT reviewer/writer)
      for (const key of ['146', '148', '149']) {
        const task = byKey.get(key)!
        assert.equal(task.assignmentKind, 'default', `#${key} must use default`)
        assert.equal(task.departmentId, null)
        assert.equal(task.assignmentSource, 'default')
        assert.equal(task.roleKey, TRACK_DEFAULT_BUILTIN_ROLES[task.track])
      }

      // All 5 are spec tickets -> all 5 get writeTools: true (even #145/#147 in 设计部!)
      const planJson = JSON.parse(await fs.readFile(res.planJsonPath!, 'utf8'))
      for (const key of ['145', '146', '147', '148', '149']) {
        assert.equal(byKey.get(key)?.writeTools, true, `#${key} spec ticket must be writable`)
        const jsonTask = planJson.tasks.find((t: { ticketKey: string }) => t.ticketKey === key)
        assert.equal(jsonTask.writeTools, true, `plan.json #${key} must have writeTools: true`)
      }

      // #145 spec file uses generated Department Role prompt (scope + members + load/report rule, no sub-agents, not readonly)
      const spec145 = await fs.readFile(byKey.get('145')!.specPath!, 'utf8')
      assert.ok(spec145.includes('# 部门角色：设计部'))
      assert.ok(spec145.includes('## 管辖范围'))
      assert.ok(spec145.includes('## 成员名单'))
      assert.ok(spec145.includes('design/design-ui-designer'))
      assert.ok(spec145.includes('按任务加载对应成员，并在回报里写明用了谁'))
      assert.ok(spec145.includes('不要向下派发子 Agent'))
      assert.equal(spec145.includes('只读工作区文件清单'), false)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('assigns ALL tickets to default when there are no departments', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-nodept-'))
    try {
      const res = await planDemandExecution(
        {
          cwd: tmpData,
          objective: 'No departments configured',
          tickets: [...SPEC_27_TICKETS],
        },
        {
          dataDir: tmpData,
          config: createDefaultFlowDeckConfigV1(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          departmentIndex: EMPTY_DEPARTMENT_INDEX,
          materialize: false,
        },
      )

      assert.equal(res.ok, true)
      for (const t of res.tasks ?? []) {
        assert.equal(t.assignmentKind, 'default', `#${t.ticketKey} must default when no departments exist`)
        assert.equal(t.departmentId, null)
        assert.equal(t.roleKey, TRACK_DEFAULT_BUILTIN_ROLES[t.track])
        assert.equal(t.assignmentReason, '默认（无部门）')
      }
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('gives explicit assignment highest precedence (department, default override, member skill) and picks department with most matched terms', () => {
    // Explicit default overrides a title that would hit 设计部
    const overrideToDefault = matchTicketAssignment({
      ticket: { title: '宿主视觉令牌与 UI 样式', roleKey: 'default' },
      track: 'execution',
      departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
    })
    assert.equal(overrideToDefault.kind, 'default')
    assert.equal(overrideToDefault.source, 'explicit')
    assert.equal(overrideToDefault.roleKey, 'builtin/implementer')

    // Explicit department via roleKey overrides a title that would default
    const overrideToDept = matchTicketAssignment({
      ticket: { title: 'Worker RPC 底座改造', roleKey: 'dept/design' },
      track: 'execution',
      departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
    })
    assert.equal(overrideToDept.kind, 'department')
    assert.equal(overrideToDept.source, 'explicit')
    assert.equal(overrideToDept.departmentId, 'design')

    // Explicit member skill overrides both department and default
    const overrideToSkill = matchTicketAssignment({
      ticket: { title: '同步飞书多维表格', roleKey: 'custom/feishu-integration-developer' },
      track: 'execution',
      departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
    })
    assert.equal(overrideToSkill.kind, 'member_skill')
    assert.equal(overrideToSkill.source, 'explicit')
    assert.equal(overrideToSkill.roleKey, 'custom/feishu-integration-developer')

    // ASCII word-boundary: "build" / "suite" / "require" must NOT falsely match "UI"
    const noFalseUi = matchTicketAssignment({
      ticket: { title: 'Fix build suite and require check' },
      track: 'execution',
      departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
    })
    assert.equal(noFalseUi.kind, 'default')

    // Multi-department intersection picks the department with more matched scope terms
    const multiDeptIndex: DepartmentIndex = {
      schemaVersion: 1,
      departments: [
        {
          id: 'design',
          roleKey: 'dept/design',
          name: '设计部',
          scopeTerms: ['视觉', 'UI'],
          members: [],
        },
        {
          id: 'mobile',
          roleKey: 'dept/mobile',
          name: '移动端部',
          scopeTerms: ['iOS', 'Android', 'UI'],
          members: [],
        },
      ],
      other: [],
    }
    const multiHit = matchTicketAssignment({
      ticket: { title: 'iOS 与 Android 端 UI 适配' },
      track: 'execution',
      departmentIndex: multiDeptIndex,
    })
    assert.equal(multiHit.kind, 'department')
    assert.equal(multiHit.departmentId, 'mobile')
    assert.deepEqual(multiHit.matchedTerms, ['iOS', 'Android', 'UI'])
  })

  it('derives write permission strictly from the ticket (never inherited from role writeTools)', async () => {
    // Spec tickets default to writable even when assigned to builtin/architect or builtin/researcher (whose frontmatter has writeTools: false)
    assert.equal(inferTicketWriteTools({ labels: ['ready-for-agent'] }), true)
    assert.equal(inferTicketWriteTools({ labels: ['architecture'], ticketKind: 'spec' }), true)

    // Map tickets follow labels: wayfinder:task & wayfinder:prototype -> writable; wayfinder:research & wayfinder:grilling -> readonly
    assert.equal(inferTicketWriteTools({ labels: ['wayfinder:task'], ticketKind: 'map' }), true)
    assert.equal(inferTicketWriteTools({ labels: ['wayfinder:prototype'], ticketKind: 'map' }), true)
    assert.equal(inferTicketWriteTools({ labels: ['wayfinder:research'], ticketKind: 'map' }), false)
    assert.equal(inferTicketWriteTools({ labels: ['wayfinder:grilling'], ticketKind: 'map' }), false)
    assert.equal(inferTicketWriteTools({ labels: [], ticketKind: 'map' }), false)

    // End-to-end via demand-planner:
    // 1) Architecture spec ticket gets builtin/architect (deep), yet still receives writeTools: true
    // 2) Research map ticket gets wayfinder:research (balanced -> builtin/researcher) or even explicit builtin/implementer, yet receives writeTools: false
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-perm-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-perm-ws-'))
    try {
      await fs.writeFile(path.join(tmpWs, 'README.md'), '# Repo\n', 'utf8')
      const res = await planDemandExecution(
        {
          cwd: tmpWs,
          objective: 'Verify ticket-driven permissions',
          tickets: [
            { ticketKey: '201', title: '架构重构实施', labels: ['architecture', 'ready-for-agent'], ticketKind: 'spec' },
            { ticketKey: '202', title: '调研接口行为', labels: ['wayfinder:research'], ticketKind: 'map', roleKey: 'builtin/implementer' },
            { ticketKey: '203', title: '方案追问评审', labels: ['wayfinder:grilling'], ticketKind: 'map', roleKey: 'dept/design' },
            { ticketKey: '204', title: '搭建原型验证', labels: ['wayfinder:prototype'], ticketKind: 'map' },
            { ticketKey: '205', title: '视觉组件实现任务', labels: ['wayfinder:task'], ticketKind: 'map' },
          ],
        },
        {
          dataDir: tmpData,
          config: createDefaultFlowDeckConfigV1(),
          hostKind: 'local',
          isGitRepo: true,
          agentCatalog: makeCatalog(),
          departmentIndex: TEST_SAMPLE_DEPARTMENT_INDEX,
        },
      )

      assert.equal(res.ok, true)
      const byKey = new Map(res.tasks!.map((t) => [t.ticketKey, t]))
      assert.equal(byKey.get('201')?.roleKey, 'builtin/architect')
      assert.equal(byKey.get('201')?.writeTools, true)

      assert.equal(byKey.get('202')?.roleKey, 'builtin/implementer')
      assert.equal(byKey.get('202')?.writeTools, false)

      assert.equal(byKey.get('203')?.roleKey, 'dept/design')
      assert.equal(byKey.get('203')?.writeTools, false)

      assert.equal(byKey.get('204')?.writeTools, true)
      assert.equal(byKey.get('205')?.writeTools, true)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('keeps Role Roster strictly to the 3 Track Default Roles (no retired 4, no department roles, no member skills) and leaves imported files untouched', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-roster-'))
    const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t3-pack-'))
    try {
      const designDir = path.join(tmpPack, 'design')
      await fs.mkdir(designDir, { recursive: true })
      const designFiles: Array<[string, string]> = [
        ['design-brand-guardian.md', '---\nname: 品牌守护者\ndescription: 品牌规范\n---\n# Brand\n'],
        ['design-ui-designer.md', '---\nname: UI 设计师\ndescription: 界面视觉\n---\n# UI\n'],
        ['design-ui-finish-gate-reviewer.md', '---\nname: UI 完成度门禁评审\nwriteTools: false\n---\n# Gate\n'],
        ['design-ux-architect.md', '---\nname: UX 架构师\ndescription: 信息架构\n---\n# UX Arch\n'],
        ['design-ux-researcher.md', '---\nname: UX 研究员\ndescription: 用户研究\n---\n# UX Res\n'],
      ]
      for (const [name, content] of designFiles) {
        await fs.writeFile(path.join(designDir, name), content, 'utf8')
      }

      const overridesDir = path.join(tmpData, 'prompts', 'overrides')
      await fs.mkdir(overridesDir, { recursive: true })
      const feishuContent =
        '---\nname: 飞书集成开发工程师\ndescription: 飞书卡片与机器人集成\nwhenToUse: 飞书卡片集成\n---\n# Feishu\n'
      const feishuPath = path.join(overridesDir, 'feishu-integration-developer.md')
      await fs.writeFile(feishuPath, feishuContent, 'utf8')

      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      const imported = await registry.importSource({
        sourcePath: designDir,
        mode: 'link',
        namespace: 'design',
      })
      assert.equal(imported.ok, true)

      // Without departments.json: ZERO departments appear, all 6 discovered member skills sit in 其他
      const loadedWithoutJson = await registry.loadRoster()
      assert.deepEqual(
        loadedWithoutJson.members.map((m) => m.key),
        ['builtin/architect', 'builtin/implementer', 'builtin/researcher'],
      )
      assert.equal(loadedWithoutJson.departmentIndex.departments.length, 0)
      assert.equal(loadedWithoutJson.departmentIndex.other.length, 6)

      // Once role classification writes departments.json, 设计部 appears with real file paths
      await registry.writeDepartmentIndex(TEST_SAMPLE_DEPARTMENT_INDEX)
      const loaded = await registry.loadRoster({ forceReload: true })

      // Roster strictly has ONLY the 3 Track Default Roles
      assert.deepEqual(
        loaded.members.map((m) => m.key),
        ['builtin/architect', 'builtin/implementer', 'builtin/researcher'],
      )
      assert.equal(loaded.byKey.has('dept/design'), false)
      assert.equal(loaded.byKey.has('design/design-ui-designer'), false)
      assert.equal(loaded.byKey.has('custom/feishu-integration-developer'), false)
      for (const retired of ['builtin/debugger', 'builtin/reviewer', 'builtin/tester', 'builtin/writer']) {
        assert.equal(loaded.byKey.has(retired), false)
      }

      // Member skills are loaded separately; department index puts 5 design skills in 设计部 and feishu in 其他
      assert.equal(loaded.memberSkills.length, 6)
      assert.equal(loaded.departmentIndex.departments.length, 1)
      assert.equal(loaded.departmentIndex.departments[0]!.id, 'design')
      assert.equal(loaded.departmentIndex.departments[0]!.members.length, 5)
      assert.ok(loaded.departmentIndex.departments[0]!.members.every((m) => Boolean(m.path)))
      assert.equal(loaded.departmentIndex.other.length, 1)
      assert.equal(loaded.departmentIndex.other[0]!.key, 'custom/feishu-integration-developer')

      // Department prompt includes real member paths, no read-only attribute, no sub-agents
      const deptPrompt = buildDepartmentRolePrompt(loaded.departmentIndex.departments[0]!)
      assert.ok(deptPrompt.includes('design-ui-designer.md'))
      assert.ok(deptPrompt.includes('按任务加载对应成员，并在回报里写明用了谁'))
      assert.ok(deptPrompt.includes('不要向下派发子 Agent'))
      assert.equal(/writeTools:\s*false|只读/.test(deptPrompt), false)

      // Member skill summaries list 6 items with 设计部 or 其他
      const summaries = registry.toMemberSkillSummaries(loaded)
      assert.equal(summaries.length, 6)
      assert.equal(summaries.filter((s) => s.departmentName === '设计部').length, 5)
      assert.equal(summaries.filter((s) => s.departmentName === '其他').length, 1)

      // Original imported role files remain byte-for-byte unchanged
      for (const [name, content] of designFiles) {
        assert.equal(await fs.readFile(path.join(designDir, name), 'utf8'), content)
      }
      assert.equal(await fs.readFile(feishuPath, 'utf8'), feishuContent)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpPack, { recursive: true, force: true })
    }
  })
})
