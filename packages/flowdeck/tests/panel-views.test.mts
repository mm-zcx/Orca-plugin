/**
 * packages/flowdeck/tests/panel-views.test.mts
 *
 * Pure Node VNode tests covering the complete FlowDeck narrow-sidebar UI:
 *   - 6-slice partitioned store + constant 3-Tab Workbench + adaptive 3/4 Env & Settings segbar
 *   - `modules.smartRouting` lossless OFF <-> ON switch + per-workspace override
 *   - Board, NewDemandView (0-Token + Q1=B Top-1 Role + Q2=A WT collision), ConfirmDispatchView (zero T1-T4)
 *   - MapOrchestrationView (0 路由 MCP, 34.9k -> 4.9k, Q4=A Coordinator failover, write-conflict WT, read-only manifest)
 *   - WorkRouteView (collapsible health strip, P0a > P0b tie-break, 1-click recover, 2-step anti-misclick break)
 *   - RoutingView (auto-recommend, inline 4-hop track editor, Role Roster <=3 KiB)
 *   - CoexistenceBanner & OnboardingCard (post-migration 1-step confirmation + 4-stage onboarding)
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  findAllVNodes,
  findByTestId,
  h,
  renderToHtml,
  textOfVNode,
  triggerEvent,
} from '../src/panel/ui-runtime.ts'
import { createEmptyLiveState, createFlowDeckStore, createPresetState } from '../src/panel/store.ts'
import { createPanelActions, FlowDeckApp } from '../src/panel/App.ts'
import { listMemberSkillsWithDepartment } from '../src/panel/domain/routing-preview.ts'
import { createMapTickets } from '../src/engine/host/mapTickets.ts'
import { renderPlanPrincipleChecklist } from '../src/panel/views/MapOrchestrationView.ts'
import type { PlanPrincipleChecklistResult, PlanPrincipleItem } from '../../../plugins/flowdeck/src/orca-types.ts'
import type { DepartmentIndex } from '../../../plugins/flowdeck/src/orca-types.ts'

const TEST_DEPARTMENT_INDEX: DepartmentIndex = {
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
        { key: 'design/design-brand-guardian', name: '品牌守护者', scope: '品牌视觉一致性、配色与风格规范把关' },
        { key: 'design/design-ui-designer', name: 'UI 设计师', scope: '界面视觉、视觉令牌、组件样式与主题设计' },
        { key: 'design/design-ui-finish-gate-reviewer', name: 'UI 完成度门禁评审', scope: '界面视觉完成度、对比度与表面层级评审' },
        { key: 'design/design-ux-architect', name: 'UX 架构师', scope: '信息架构、布局层级与交互流设计' },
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

function renderApp(store: ReturnType<typeof createFlowDeckStore>, actions: ReturnType<typeof createPanelActions>) {
  return h(FlowDeckApp, { state: store.getState(), actions, showSimulatedStatusBar: true })
}

test('6-slice store and Primary 3-Tab shell enforce lossless smartRouting OFF (3-seg) <-> ON (4-seg)', () => {
  const store = createFlowDeckStore(createPresetState('pure_off'))
  const actions = createPanelActions(store, null)

  // Verify exact 6 top-level store slices
  assert.deepEqual(
    Object.keys(store.getState()).sort(),
    ['board', 'map', 'routing', 'ui', 'workroute', 'workspace'],
  )

  let tree = renderApp(store, actions)
  const tabs = findAllVNodes(tree, (n) => n.props.role === 'tab').map((n) => n.props['data-view'])
  assert.deepEqual(tabs, ['board', 'map-v2', 'workroute'])
  assert.equal(findByTestId(tree, 'ticket-smart-meta-108'), null, 'OFF mode must hide Board routing chips')

  // Switch to WorkRoute -> health strip must be hidden
  triggerEvent(findByTestId(tree, 'tab-workroute'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'wr-routing-health-strip'), null, 'OFF mode must hide WorkRoute health strip')

  // Open Env & Settings -> exact 3 segments
  triggerEvent(findByTestId(tree, 'env-settings-trigger-btn'), 'onClick')
  tree = renderApp(store, actions)
  const offSegs = findAllVNodes(findByTestId(tree, 'env-settings-segbar'), (n) => n.type === 'button')
    .map((n) => n.props['data-section'])
  assert.deepEqual(offSegs, ['env', 'skills', 'settings'])

  // Remember track config before toggle to assert losslessness
  const deepBefore = store.getState().routing.config.routing.tracks.deep

  // Toggle ON from Settings -> expands to 4 segments with all tracks intact
  triggerEvent(findByTestId(tree, 'env-seg-settings'), 'onClick')
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'settings-smart-routing-switch'), 'onClick')
  tree = renderApp(store, actions)
  const onSegs = findAllVNodes(findByTestId(tree, 'env-settings-segbar'), (n) => n.type === 'button')
    .map((n) => n.props['data-section'])
  assert.deepEqual(onSegs, ['env', 'routing', 'skills', 'settings'])
  assert.deepEqual(store.getState().routing.config.routing.tracks.deep, deepBefore)
})

test('NewDemandView, ConfirmDispatchView & MapOrchestrationView satisfy Q1=B, Q2=A, Q4=A, and zero T1-T4', async () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.tickets.create') {
        const req = payload as { title?: string }
        return { ok: true, data: { key: '201', ticket: { key: '201', title: req?.title || '需求' } } }
      }
      return { ok: true, data: {} }
    },
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.demand.dispatch') {
        if ((payload as { bypassAutoFailover?: boolean } | undefined)?.bypassAutoFailover) {
          return { ok: true, status: 'dispatched', executionPath: 'path_b' }
        }
        return {
          ok: true,
          status: 'dispatched',
          failoverDisclosure: {
            switched: true,
            stage: 'preflight',
            from: { agent: 'claude', model: 'claude-sonnet-4-6', effort: 'high' },
            to: { agent: 'dsh', model: 'deepseek-v3', effort: 'medium', hopIndex: 1, surface: 'chat' },
            reasonCode: 'cooled_agent',
            reasonSummary: 'claude 冷却，自动切备用 dsh',
            skippedHops: [],
          },
        }
      }
      if (route === 'flowdeck.orchestration.launch') {
        return {
          ok: true,
          status: 'launched',
          chatTitle: 'Coordinator · Map #105',
          failoverDisclosure: {
            switched: true,
            stage: 'preflight',
            from: { agent: 'claude', model: 'claude-sonnet-4-6', effort: 'high' },
            to: { agent: 'dsh', model: 'deepseek-v3', effort: 'medium', hopIndex: 1, surface: 'chat' },
            reasonCode: 'cooled_agent',
            reasonSummary: '主领队冷却，自动切备用 (Q4=A)',
            skippedHops: [],
          },
        }
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return { available: true, runs: [], pendingGates: [], fetchedAt: new Date().toISOString() }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return { tickets: [], updatedAt: Date.now() }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]
  const actions = createPanelActions(store, mockRpc)

  // NewDemandView (balanced track defaults to current -> Q2=A collision escalation applies)
  actions.openNewDemand()
  actions.setDemandField('trackOverride', 'balanced')
  let tree = renderApp(store, actions)
  const demandPreview = textOfVNode(findByTestId(tree, 'demand-auto-preview'))
  assert.ok(demandPreview.includes('0 LLM Token'))
  assert.ok(demandPreview.includes('Q2=A'))
  assert.ok(demandPreview.includes('Ticket Worktree'))
  triggerEvent(findByTestId(tree, 'submit-demand-btn'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'dispatch-banner-failover'), 'submitting demand under failover must show honest failover banner')

  // ConfirmDispatchView: 4-hop quick-pick (bypassAutoFailover) & zero T1-T4
  actions.openConfirmDispatch('108')
  tree = renderApp(store, actions)
  const fullText = textOfVNode(tree)
  assert.equal(/\bT[1-4][a-c]?\b/.test(fullText), false, 'ConfirmDispatchView must never expose T1-T4')
  triggerEvent(findByTestId(tree, 'confirm-hop-2'), 'onClick')
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'confirm-dispatch-submit-btn'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'dispatch-banner-manual'))
  assert.ok(textOfVNode(findByTestId(tree, 'dispatch-banner-manual')).includes('bypassAutoFailover: true'))

  // MapOrchestrationView: deterministic precompute + Q4=A + write-conflict WT + read-only manifest
  actions.openMapOrchestration()
  tree = renderApp(store, actions)
  const mapText = textOfVNode(findByTestId(tree, 'fd-main'))
  assert.ok(mapText.includes('0 路由 MCP'))
  assert.ok(mapText.includes('34.9k'))
  assert.ok(mapText.includes('Q4=A'))
  assert.ok(mapText.includes('自动升格 Ticket Worktree'))
  assert.ok(mapText.includes('只读清单'))

  // Launch Coordinator -> switches to WorkRoute with Q4=A failover banner
  triggerEvent(findByTestId(tree, 'launch-coordinator-btn'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'fd-panel-shell')?.props['data-active-tab'], 'workroute')
  assert.ok(textOfVNode(findByTestId(tree, 'dispatch-banner-failover')).includes('Q4=A'))
})

test('WorkRoute P0a > P0b tie-break, dual-granularity cooldown recover, 2-step manual break, Role Roster & Onboarding', async () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string) => {
      if (route === 'flowdeck.orchestration.steer') {
        return { ok: true, status: 'sent', runId: 'run_105_w3' }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]
  const actions = createPanelActions(store, mockRpc)

  let tree = renderApp(store, actions)
  const sbWork = findByTestId(tree, 'sb-flowdeck-work')
  assert.ok(String(sbWork?.props.className).includes('is-p0a'), 'Pending Gate must outrank Cooldown (P0a > P0b)')
  assert.ok(String(sbWork?.props.title).includes('Decision Gate'))
  assert.ok(String(sbWork?.props.title).includes('活跃冷却'))

  // Steer returns sent -> Gate stays pending (awaiting Coordinator Chat confirmation), P0a remains until snapshot confirms
  triggerEvent(findByTestId(tree, 'resolve-gate-gate_112-0'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'gate-card-gate_112')).includes('待 Coordinator Chat 确认'))
  assert.ok(String(findByTestId(tree, 'sb-flowdeck-work')?.props.className).includes('is-p0a'))

  // Confirming orchestration snapshot clears Gate -> status bar immediately drops to P0b Cooldown
  store.applyOrchestrationSnapshot({
    at: Date.now() + 1000,
    available: true,
    runs: [{
      runId: 'run_105_w3',
      objective: 'Map #105 合并架构 Wave 3',
      tasks: [],
      workers: [],
      gates: [{ id: 'gate_112', taskId: '112', runId: 'run_105_w3', status: 'resolved', question: 'Resolved' }],
      counts: { totalTasks: 3, completedTasks: 1, failedTasks: 0, activeWorkers: 2, pendingGates: 0 },
    }],
    totalActiveWorkers: 2,
    totalPendingGates: 0,
  })
  tree = renderApp(store, actions)
  const sbWorkAfter = findByTestId(tree, 'sb-flowdeck-work')
  assert.ok(String(sbWorkAfter?.props.className).includes('is-p0b'))

  // Click P0b status bar -> navigates to Env & Settings -> Routing
  triggerEvent(sbWorkAfter, 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'fd-panel-shell')?.props['data-subview'], 'env-settings')

  // Dual-granularity cooldowns + 1-click recover + 2-step anti-misclick manual break
  const cdText = textOfVNode(findByTestId(tree, 'env-cooldown-card'))
  assert.ok(cdText.includes('整 Agent 冷却'))
  assert.ok(cdText.includes('单模型冷却'))
  triggerEvent(findByTestId(tree, 'env-recover-agent:claude'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'env-cd-agent:claude'), null)

  triggerEvent(findByTestId(tree, 'env-open-break-btn'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'env-manual-break-form'), 'step 1 must open inline confirmation form')
  triggerEvent(findByTestId(tree, 'env-confirm-break-btn'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'env-cd-agent:claude'), 'step 2 confirm must create agent:claude cooldown')

  // Inline 4-hop track editor + auto-recommend
  triggerEvent(findByTestId(tree, 'track-edit-btn-deep'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'track-editor-deep'))

  // Role Roster preset: 3 default roles + hydrated fixed index sample (5 设计部 + 1 飞书 in 其他)
  store.replaceState(createPresetState('role_roster_open'))
  store.setSlice('routing', {
    departmentIndex: TEST_DEPARTMENT_INDEX,
    memberSkills: listMemberSkillsWithDepartment(TEST_DEPARTMENT_INDEX),
  })
  tree = renderApp(store, actions)
  const rosterText = textOfVNode(findByTestId(tree, 'role-roster-card'))
  assert.ok(rosterText.includes('角色名录 (3)'))
  assert.ok(rosterText.includes('系统架构师'))
  assert.ok(rosterText.includes('调研取证专员'))
  assert.ok(rosterText.includes('实现工程师'))
  assert.ok(rosterText.includes('成员 skill (6)'))
  assert.ok(rosterText.includes('UI 设计师'))
  assert.ok(rosterText.includes('设计部'))
  assert.ok(rosterText.includes('飞书集成开发工程师'))
  assert.ok(rosterText.includes('其他'))
  assert.ok(rosterText.includes('≤3 KiB'))
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-design-design-ui-designer')), '设计部')
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-custom-feishu-integration-developer')), '其他')

  // Coexistence banner & post-migration onboarding card on Board
  store.replaceState(createPresetState('failover_spillover'))
  actions.switchTab('board')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'coexistence-banner'))
  assert.ok(findByTestId(tree, 'onboarding-migration-card'))
  triggerEvent(findByTestId(tree, 'dismiss-coexistence-btn'), 'onClick')
  triggerEvent(findByTestId(tree, 'onboarding-confirm-btn'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'coexistence-banner'), null)
  assert.equal(findByTestId(tree, 'onboarding-migration-card'), null)

  // Verify inline SVG icons & zero forbidden glyphs in serialized HTML
  const html = renderToHtml(tree)
  assert.ok(html.includes('<svg '))
  assert.equal(/[▶▾▸■]/.test(html), false)
})

test('Role Roster card refreshes via flowdeck.roster.search(forceReload) and renders live global-override roles', async () => {
  const store = createFlowDeckStore(createPresetState('role_roster_open'))
  const calls: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    invoke: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.roster.search') {
        return {
          ok: true,
          query: '',
          division: null,
          totalCatalogMembers: 2,
          divisions: [],
          members: [
            {
              key: 'builtin/architect',
              roleKey: 'builtin/architect',
              slug: 'architect',
              name: '系统架构师',
              division: 'builtin',
              description: '架构边界与接口契约',
              whenToUse: '架构设计时使用',
              origin: 'builtin',
              layer: 'L0',
              implementation: false,
              recommendedTrack: 'deep',
              recommendedAgent: 'claude',
              recommendedModel: 'glm-5.4[1m]',
              recommendedEffort: 'xhigh',
              workspaceIsolation: 'current',
              writeTools: false,
              personaBytes: 640,
            },
            {
              key: 'custom/feishu-integration-developer',
              roleKey: 'custom/feishu-integration-developer',
              slug: 'feishu-integration-developer',
              name: '飞书集成开发工程师',
              division: 'custom',
              description: '专注飞书开放平台全栈集成开发',
              whenToUse: '飞书机器人与多维表格集成',
              origin: 'global-override',
              layer: 'L2',
              implementation: true,
              recommendedTrack: 'balanced',
              recommendedAgent: 'antigravity',
              recommendedModel: 'glm-5.4[1m]',
              recommendedEffort: 'medium',
              workspaceIsolation: 'share',
              writeTools: true,
              personaBytes: 2585,
            },
          ],
        }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  let tree = renderApp(store, actions)

  const refreshBtn = findByTestId(tree, 'refresh-roster-btn')
  assert.ok(refreshBtn, 'Role Roster card must expose refresh-roster-btn')
  triggerEvent(refreshBtn, 'onClick')

  // Flush microtasks for async RPC resolution
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.route, 'flowdeck.roster.search')
  assert.deepEqual(calls[0]!.payload, { limit: 500, forceReload: true })

  tree = renderApp(store, actions)
  const rosterText = textOfVNode(findByTestId(tree, 'role-roster-card'))
  assert.ok(rosterText.includes('角色名录 (2)'))
  assert.ok(rosterText.includes('飞书集成开发工程师'))
  assert.ok(rosterText.includes('global-override'))
  assert.ok(rosterText.includes('2585 B'))
  assert.equal(rosterText.includes('窄侧栏 UI 体验专家'), false, 'live roster must replace static placeholder pack')
})

test('T3: MapOrchestrationView displays Spec 2.7 department/default + basis, allows manual assignment, and EnvSettingsView lists member skills one per line', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('routing', {
    departmentIndex: TEST_DEPARTMENT_INDEX,
    memberSkills: listMemberSkillsWithDepartment(TEST_DEPARTMENT_INDEX),
  })
  let launchedPayload: unknown = null
  const manageCalls: Array<unknown> = []
  const mockRpc = {
    isConnected: true,
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.orchestration.launch') {
        launchedPayload = payload
        return { ok: true, status: 'launched', chatTitle: 'Coordinator' }
      }
      if (route === 'flowdeck.roster.manage') {
        manageCalls.push(payload)
        return { ok: true }
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return { available: true, runs: [], totalActiveWorkers: 0, totalPendingGates: 0, at: Date.now() }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return { tickets: [], updatedAt: Date.now() }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]
  const actions = createPanelActions(store, mockRpc)

  store.setSlice('map', {
    mapKey: '150',
    mapTitle: 'UI 贴合实施',
    mapState: 'open',
    tickets: [
      { key: '145', title: '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁', body: '正文：实现宿主视觉令牌映射', labels: ['ready-for-agent'], state: 'open', wave: 1 },
      { key: '146', title: '[U2] Worker 运行态作用域推送、共享紧急度计数与 Preset 持久化 RPC 底座', body: '正文：实现 RPC 底座', labels: ['ready-for-agent'], state: 'open', wave: 1 },
      { key: '147', title: '[U3] Workbench 导航返回栈、卡片式工单/子票墙、零假状态派发与 Preset UI 闭环', body: '正文：实现 UI 返回栈', labels: ['ready-for-agent'], state: 'open', wave: 1 },
      { key: '148', title: '[U4] WorkRoute 实时同步守卫、跨视图行内 Takeover 与诚实卡片操作闭环', body: '正文：实现同步守卫', labels: ['ready-for-agent'], state: 'open', wave: 1 },
      { key: '149', title: '[U5] 78 格同屏验收矩阵、宽屏卡片网格校验、零假状态 E2E 与真机 Experience Pass', body: '正文：实现验收矩阵', labels: ['ready-for-agent'], state: 'open', wave: 1 },
    ],
    overrides: {},
  })

  actions.openMapOrchestration()
  let tree = renderApp(store, actions)

  // Spec 2.7: #145 & #147 -> 设计部; #146, #148, #149 -> 默认; all 5 writable
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-pill-145')).includes('设计部'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-reason-145')).includes('命中词'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-pill-147')).includes('设计部'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-reason-147')).includes('命中词'))

  for (const key of ['146', '148', '149']) {
    assert.ok(textOfVNode(findByTestId(tree, `map-assignment-pill-${key}`)).includes('默认'), `#${key} must default`)
    assert.ok(textOfVNode(findByTestId(tree, `map-assignment-reason-${key}`)).includes('默认'))
  }
  for (const key of ['145', '146', '147', '148', '149']) {
    assert.equal(textOfVNode(findByTestId(tree, `map-perm-${key}`)), '可写')
  }

  // Manual override on #145 -> 默认, and on #148 -> dept/design
  actions.setMapTicketAssignment('145', 'default')
  actions.setMapTicketAssignment('148', 'dept/design')
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-pill-145')).includes('默认'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-reason-145')).includes('显式指定'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-pill-148')).includes('设计部'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-reason-148')).includes('显式指定'))

  // Launch forwards manual roleKey overrides AND ticket body + labels (Spec §2.6)
  triggerEvent(findByTestId(tree, 'launch-coordinator-btn'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  const sentTickets = (
    launchedPayload as { tickets: Array<{ ticketKey: string; roleKey?: string; body?: string; labels?: string[] }> }
  ).tickets
  assert.equal(sentTickets.find((t) => t.ticketKey === '145')?.roleKey, 'default')
  assert.equal(sentTickets.find((t) => t.ticketKey === '145')?.body, '正文：实现宿主视觉令牌映射')
  assert.deepEqual(sentTickets.find((t) => t.ticketKey === '145')?.labels, ['ready-for-agent'])
  assert.equal(sentTickets.find((t) => t.ticketKey === '148')?.roleKey, 'dept/design')
  assert.equal(sentTickets.find((t) => t.ticketKey === '148')?.body, '正文：实现同步守卫')

  // ConfirmDispatchView displays assignment pill and basis reason accurately
  actions.openConfirmDispatch('145')
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-assignment-pill')).includes('设计部'))
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-assignment-reason')).includes('命中词'))

  // Without departments, every ticket falls back to default in confirmation view
  store.setSlice('map', (prev) => ({ ...prev, overrides: {} }))
  store.setSlice('routing', (prev) => ({
    ...prev,
    departmentIndex: { schemaVersion: 1, departments: [], other: [] },
    memberSkills: [],
  }))
  actions.openMapOrchestration()
  tree = renderApp(store, actions)
  for (const key of ['145', '146', '147', '148', '149']) {
    assert.ok(textOfVNode(findByTestId(tree, `map-assignment-pill-${key}`)).includes('默认'))
    assert.ok(textOfVNode(findByTestId(tree, `map-assignment-reason-${key}`)).includes('默认（无部门）'))
  }

  // Settings page: member skills render one item per line with 设计部 or 其他, and departments support rename / move / dissolve
  store.replaceState(createPresetState('role_roster_open'))
  store.setSlice('routing', {
    departmentIndex: TEST_DEPARTMENT_INDEX,
    memberSkills: listMemberSkillsWithDepartment(TEST_DEPARTMENT_INDEX),
  })
  tree = renderApp(store, actions)
  const designSkillIds = [
    'design-design-brand-guardian',
    'design-design-ui-designer',
    'design-design-ui-finish-gate-reviewer',
    'design-design-ux-architect',
    'design-design-ux-researcher',
  ]
  for (const sid of designSkillIds) {
    assert.ok(findByTestId(tree, `member-skill-row-${sid}`), `missing row for ${sid}`)
    assert.equal(textOfVNode(findByTestId(tree, `member-skill-dept-${sid}`)), '设计部')
  }
  assert.ok(findByTestId(tree, 'member-skill-row-custom-feishu-integration-developer'))
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-custom-feishu-integration-developer')), '其他')

  // Department rename, member move, and dissolve actions in Settings page
  assert.ok(findByTestId(tree, 'departments-manage-list'))
  actions.renameDepartment('design', '体验设计部')
  tree = renderApp(store, actions)
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-design-design-ui-designer')), '体验设计部')

  actions.moveMemberSkill('custom/feishu-integration-developer', 'design')
  tree = renderApp(store, actions)
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-custom-feishu-integration-developer')), '体验设计部')

  actions.dissolveDepartment('design')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'departments-manage-list'), null)
  assert.equal(textOfVNode(findByTestId(tree, 'member-skill-dept-design-design-ui-designer')), '其他')
  assert.ok(manageCalls.some((c) => (c as { action?: string }).action === 'rename_department'))
  assert.ok(manageCalls.some((c) => (c as { action?: string }).action === 'move_member'))
  assert.ok(manageCalls.some((c) => (c as { action?: string }).action === 'dissolve_department'))
})

test('Board & Map hydrate real tickets from flowdeck.snapshot.read and support open/closed state filters', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('board', { tickets: [], query: '', stateFilter: 'open', loading: false, rev: 0, error: null })
  store.setSlice('map', createEmptyLiveState().map)

  const requestCalls: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      requestCalls.push({ route, payload })
      if (route === 'flowdeck.snapshot.refresh') {
        return { ok: true, data: { cwd: '/tmp/repo', accepted: true, rev: 22 } }
      }
      if (route === 'flowdeck.snapshot.read') {
        return {
          ok: true,
          data: {
            cwd: '/tmp/repo',
            backendId: 'github',
            rev: 22,
            updatedAt: Date.now(),
            snapshot: {
              issues: [
                {
                  key: '135',
                  title: '[P6] 验收与发布审计',
                  state: 'closed',
                  labels: [{ name: 'wayfinder:impl' }],
                  parentKey: '121',
                },
                {
                  key: '136',
                  title: '修复看板快照未回填问题',
                  state: 'OPEN',
                  labels: [{ name: 'bug' }],
                  parentKey: '121',
                },
              ],
              maps: [
                {
                  key: '121',
                  title: 'Orca FlowDeck v1.1 规划地图',
                  state: 'open',
                  labels: [{ name: 'wayfinder:map' }],
                },
              ],
            },
          },
        }
      }
      return { ok: true, data: {} }
    },
    invoke: async () => ({ ok: true }),
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'board-empty-state'))

  const refreshBtn = findByTestId(tree, 'board-refresh-btn')
  assert.ok(refreshBtn, 'empty board must expose board-refresh-btn')
  triggerEvent(refreshBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 10))

  assert.ok(requestCalls.some((c) => c.route === 'flowdeck.snapshot.refresh'))
  assert.ok(requestCalls.some((c) => c.route === 'flowdeck.snapshot.read'))

  tree = renderApp(store, actions)
  // Open ticket #136 sorted first and shown by default under stateFilter='open' (closed #135 hidden by default)
  assert.equal(store.getState().board.stateFilter, 'open')
  assert.equal(store.getState().board.tickets[0]?.key, '136')
  assert.ok(findByTestId(tree, 'ticket-card-136'))
  assert.equal(findByTestId(tree, 'ticket-card-135'), null, 'closed ticket must be hidden under default open filter')
  assert.ok(findByTestId(tree, 'board-filter-bar'))

  // Switch filter to all -> shows both open and closed
  triggerEvent(findByTestId(tree, 'board-filter-all'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'ticket-card-136'))
  assert.ok(findByTestId(tree, 'ticket-card-135'))

  // Map slice populated from snapshot
  assert.equal(store.getState().map.mapKey, '121')
  assert.equal(store.getState().map.tickets.length, 2)
})

test('Map V2 restores archive/container selector, two-stage tickets.mapDetail DAG waves, blockers & TicketDetailView', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'Orca-plugin' })

  const requests: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      requests.push({ route, payload })
      if (route === 'flowdeck.tickets.mapDetail') {
        const req = payload as { key?: string; mode?: string }
        if (req.key === '129') {
          return {
            ok: true,
            data: {
              map: { key: '129', type: 'spec', title: 'FlowDeck v1.1 实施规格', state: 'closed', url: 'https://github.com/org/repo/issues/129' },
              children: [
                { key: '130', title: '[P1] 契约底座', state: 'closed', labels: [{ name: 'wayfinder:impl' }], blockedBy: [] },
                { key: '131', title: '[P2] 技能包', state: 'open', labels: [{ name: 'ready-for-agent' }], blockedBy: ['130'] },
                { key: '134', title: '[P5] 面板接线', state: 'open', labels: [{ name: 'ui' }], blockedBy: ['131'] },
              ],
              feedMeta: { source: req.mode === 'live' ? 'live' : 'projection' },
            },
          }
        }
        if (req.key === '121') {
          return {
            ok: true,
            data: {
              map: { key: '121', type: 'map', title: 'FlowDeck v1.1 规划地图', state: 'closed' },
              children: [
                { key: '122', title: '调研架构', state: 'closed', labels: [], blockedBy: [] },
              ],
              feedMeta: { source: req.mode === 'live' ? 'live' : 'projection' },
            },
          }
        }
      }
      if (route === 'flowdeck.tickets.detail') {
        const req = payload as { key?: string }
        return {
          ok: true,
          data: {
            ticket: {
              key: req.key,
              title: '[P5] 面板接线',
              state: 'open',
              body: '完整工单正文内容：接入 tickets.mapDetail 与详情抽屉。',
              url: 'https://github.com/org/repo/issues/134',
              labels: [{ name: 'ui' }],
              blockedBy: [{ key: '131', title: '[P2] 技能包', state: 'open' }],
              comments: [{ id: 1 }],
            },
          },
        }
      }
      return { ok: true, data: {} }
    },
    invoke: async () => ({ ok: true }),
  } as unknown as Parameters<typeof createPanelActions>[1]

  // Apply snapshot containing 2 archived containers (#129 spec + #121 map) and NO embedded children
  store.applySnapshotRead({
    cwd: '/tmp/repo',
    backendId: 'github',
    rev: 22,
    updatedAt: Date.now(),
    snapshot: {
      issues: [
        { key: '129', type: 'spec', title: 'FlowDeck v1.1 实施规格', state: 'closed' },
        { key: '121', type: 'map', title: 'FlowDeck v1.1 规划地图', state: 'closed' },
      ],
      maps: [
        { key: '129', type: 'spec', title: 'FlowDeck v1.1 实施规格', state: 'closed', url: 'https://github.com/org/repo/issues/129' },
        { key: '121', type: 'map', title: 'FlowDeck v1.1 规划地图', state: 'closed' },
      ],
    },
  })

  const actions = createPanelActions(store, mockRpc)
  actions.switchTab('map-v2')
  await new Promise((r) => setTimeout(r, 15))

  // Must stay on default active mode when active=0 & archived=2, showing empty state + one-click button to view archived
  assert.equal(store.getState().map.archiveMode, 'active')
  assert.equal(store.getState().map.mapKey, '')
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'map-v2-selector-bar'))
  assert.ok(findByTestId(tree, 'map-empty-state'))
  const viewArchivedBtn = findByTestId(tree, 'map-view-archived-btn')
  assert.ok(viewArchivedBtn, 'empty active map view must offer map-view-archived-btn')

  // Switch to archived tab -> selects #129 spec and loads real children (NOT board maps!)
  triggerEvent(viewArchivedBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 15))

  assert.equal(store.getState().map.archiveMode, 'archived')
  assert.equal(store.getState().map.mapKey, '129')
  assert.equal(store.getState().map.mapKind, 'spec')
  assert.equal(store.getState().map.tickets.length, 3)

  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'map-v2-selector-bar'))
  assert.ok(findByTestId(tree, 'map-wave-group-1'))
  assert.ok(findByTestId(tree, 'map-wave-group-2'))
  assert.ok(findByTestId(tree, 'map-wave-group-3'))
  assert.ok(findByTestId(tree, 'map-ticket-130'))
  assert.ok(findByTestId(tree, 'map-ticket-131'))
  assert.ok(findByTestId(tree, 'map-ticket-134'))
  assert.equal(findByTestId(tree, 'map-ticket-121'), null, 'must never render other maps as child tickets')
  assert.ok(findByTestId(tree, 'map-blocker-134-131'), 'child ticket #134 must display blocker #131')

  // Status filter: blocked -> only #134 (blocked by open #131; #131's blocker #130 is closed so #131 is ready!)
  triggerEvent(findByTestId(tree, 'map-filter-blocked'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'map-ticket-134'))
  assert.equal(findByTestId(tree, 'map-ticket-131'), null)
  assert.equal(findByTestId(tree, 'map-ticket-130'), null)

  // Open detail drawer for #134
  triggerEvent(findByTestId(tree, 'map-ticket-title-134'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'ticket-detail-view'))
  const bodyText = textOfVNode(findByTestId(tree, 'ticket-detail-body'))
  assert.ok(bodyText.includes('接入 tickets.mapDetail 与详情抽屉'))
  assert.ok(findByTestId(tree, 'ticket-detail-blockers'))

  // Switch container to #121 map
  actions.closeSubview()
  actions.selectMapContainer('121')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().map.mapKey, '121')
  assert.equal(store.getState().map.tickets.length, 1)
  assert.equal(store.getState().map.tickets[0]?.key, '122')
})

test('Board never labels closed or exited/stale workroute tickets as 运行中 or triggers WT 避撞 on closed tickets', () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('board', {
    tickets: [
      { key: '129', title: '已关闭的实施规格', state: 'closed', labels: ['spec'] },
      { key: '121', title: '已关闭的规划地图', state: 'closed', labels: ['wayfinder:map'] },
      { key: '201', title: '进行中的开放工单', state: 'open', labels: ['bug'] },
    ],
    query: '',
    stateFilter: 'all',
    loading: false,
    rev: 1,
    error: null,
  })
  store.setSlice('workroute', (prev) => ({
    ...prev,
    tickets: [
      { key: '129', title: '已关闭的实施规格', state: 'working', live: true, agent: 'claude', surface: 'Chat', branch: 'current', updated: '活跃中' },
      { key: '121', title: '已关闭的规划地图', state: 'done', live: false, agent: 'claude', surface: 'Chat', branch: 'current', updated: '已结束' },
      { key: '201', title: '进行中的开放工单', state: 'stale', live: false, agent: 'claude', surface: 'Chat', branch: 'current', updated: '已结束' },
    ],
  }))

  const actions = createPanelActions(store, null)
  const tree = renderApp(store, actions)

  const card129 = textOfVNode(findByTestId(tree, 'ticket-card-129'))
  const card121 = textOfVNode(findByTestId(tree, 'ticket-card-121'))
  const card201 = textOfVNode(findByTestId(tree, 'ticket-card-201'))

  assert.ok(card129.includes('已关闭'))
  assert.equal(card129.includes('运行中'), false)
  assert.equal(card129.includes('接管'), false)

  assert.ok(card121.includes('已关闭'))
  assert.equal(card121.includes('运行中'), false)
  assert.equal(card121.includes('WT 避撞'), false)

  assert.equal(card201.includes('运行中'), false, 'stale/exited workroute ticket must not display 运行中')
  assert.equal(card201.includes('接管'), false)

  actions.switchTab('workroute')
  const wrTree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(wrTree, 'wr-ticket-121')).includes('已结束'))
  assert.ok(textOfVNode(findByTestId(wrTree, 'wr-ticket-201')).includes('已过期'))
})

test('#143: Map refresh in empty active-container state fetches remote snapshot, reveals new map & loads children', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'Orca-plugin' })

  // Seed stale snapshot with only 1 archived map (#121), so active containers = 0
  store.applySnapshotRead({
    cwd: '/tmp/repo',
    backendId: 'github',
    rev: 1,
    updatedAt: Date.now() - 3600_000,
    snapshot: {
      issues: [{ key: '121', type: 'map', title: '旧地图', state: 'closed' }],
      maps: [{ key: '121', type: 'map', title: '旧地图', state: 'closed' }],
    },
  })

  const calls: Array<{ route: string; payload: unknown }> = []
  let refreshed = false
  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.snapshot.refresh') {
        refreshed = true
        return { ok: true, data: { cwd: '/tmp/repo', accepted: true, rev: 2 } }
      }
      if (route === 'flowdeck.snapshot.read') {
        return {
          ok: true,
          data: {
            cwd: '/tmp/repo',
            backendId: 'github',
            rev: refreshed ? 2 : 1,
            updatedAt: Date.now(),
            snapshot: {
              issues: refreshed
                ? [
                    { key: '136', type: 'map', title: '新规划地图', state: 'open', labels: [{ name: 'wayfinder:map' }] },
                    { key: '138', title: '裁决 Workbench 动线', state: 'open', parentKey: '136' },
                    { key: '121', type: 'map', title: '旧地图', state: 'closed' },
                  ]
                : [{ key: '121', type: 'map', title: '旧地图', state: 'closed' }],
              maps: refreshed
                ? [
                    { key: '136', type: 'map', title: '新规划地图', state: 'open', labels: [{ name: 'wayfinder:map' }] },
                    { key: '121', type: 'map', title: '旧地图', state: 'closed' },
                  ]
                : [{ key: '121', type: 'map', title: '旧地图', state: 'closed' }],
            },
          },
        }
      }
      if (route === 'flowdeck.tickets.mapDetail') {
        return {
          ok: true,
          data: {
            map: { key: '136', type: 'map', title: '新规划地图', state: 'open' },
            children: [
              { key: '138', title: '裁决 Workbench 动线', state: 'open', labels: [{ name: 'wayfinder:grilling' }] },
            ],
            feedMeta: { source: 'live' },
          },
        }
      }
      return { ok: true, data: {} }
    },
    invoke: async () => ({ ok: true }),
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.switchTab('map-v2')
  let tree = renderApp(store, actions)
  assert.equal(store.getState().map.mapKey, '', 'initial active map selection is empty')
  assert.ok(findByTestId(tree, 'map-empty-state'))

  const mapRefreshBtn = findByTestId(tree, 'map-refresh-btn')
  assert.ok(mapRefreshBtn, 'map-refresh-btn must be available even when active containers are empty')
  triggerEvent(mapRefreshBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 25))

  assert.equal(calls[0]?.route, 'flowdeck.snapshot.refresh')
  assert.equal(calls[1]?.route, 'flowdeck.snapshot.read')
  assert.ok(calls.some((c) => c.route === 'flowdeck.tickets.mapDetail'))
  assert.equal(store.getState().map.mapKey, '136')
  assert.equal(store.getState().map.tickets.length, 1)
  assert.equal(store.getState().map.tickets[0]?.key, '138')
  assert.ok(store.getState().board.tickets.some((t) => t.key === '136'))
})

test('#143: Board & Map refresh report real errors honestly and never emit fake success toasts', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'Orca-plugin' })

  const mockRpc = {
    isConnected: true,
    request: async (route: string) => {
      if (route === 'flowdeck.snapshot.refresh') {
        return { ok: false, error: { code: 'network', message: 'GitHub TLS handshake timeout' } }
      }
      return { ok: true, data: {} }
    },
    invoke: async () => ({ ok: true }),
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // Board refresh failure -> no premature success toast, surfaces danger toast & board.error
  actions.refreshSnapshot()
  assert.equal(
    store.getState().ui.toasts.some((t) => t.tone === 'success'),
    false,
    'refreshSnapshot must not emit synchronous fake success toast before RPC finishes',
  )
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().board.error, 'GitHub TLS handshake timeout')
  assert.ok(
    store.getState().ui.toasts.some((t) => t.tone === 'danger' && t.message.includes('GitHub TLS handshake timeout')),
    'board refresh failure must emit danger toast with error reason',
  )

  // Map refresh failure -> surfaces map.error & danger toast, never fake success
  actions.switchTab('map-v2')
  actions.refreshMapDetail()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().map.error, 'GitHub TLS handshake timeout')
  assert.equal(store.getState().map.syncingLive, false)
  assert.equal(
    store.getState().ui.toasts.some((t) => t.message.includes('已刷新地图视图')),
    false,
    'map refresh failure must never emit fake success toast',
  )
})

test('#143: selectWorkspace replays local snapshot and runs stale-while-revalidate background refresh', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', {
    path: '/tmp/old-repo',
    name: 'old-repo',
    workspaces: [
      { id: 'ws-1', name: 'old-repo', path: '/tmp/old-repo', branch: 'main', kind: 'folder', projectId: 'p1' },
      { id: 'ws-2', name: 'Orca-plugin', path: '/tmp/new-repo', branch: 'main', kind: 'folder', projectId: 'p2' },
    ],
  })

  let readCount = 0
  const calls: string[] = []
  const mockRpc = {
    isConnected: true,
    request: async (route: string) => {
      calls.push(route)
      if (route === 'flowdeck.snapshot.read') {
        readCount += 1
        return {
          ok: true,
          data: {
            cwd: '/tmp/new-repo',
            backendId: 'github',
            rev: readCount,
            updatedAt: Date.now(),
            snapshot: {
              issues: readCount === 1
                ? []
                : [{ key: '136', type: 'map', title: '新规划地图', state: 'open' }],
              maps: readCount === 1
                ? []
                : [{ key: '136', type: 'map', title: '新规划地图', state: 'open' }],
            },
          },
        }
      }
      if (route === 'flowdeck.snapshot.refresh') {
        return { ok: true, data: { cwd: '/tmp/new-repo', accepted: true, rev: 2 } }
      }
      return { ok: true, data: {} }
    },
    invoke: async () => ({ ok: true }),
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.selectWorkspace('/tmp/new-repo')
  await new Promise((r) => setTimeout(r, 25))

  assert.ok(calls.includes('flowdeck.snapshot.refresh'), 'selectWorkspace must trigger background remote refresh')
  assert.equal(readCount, 2, 'must replay local snapshot first and then re-read after background refresh')
  assert.equal(store.getState().map.mapKey, '136')
  assert.ok(store.getState().board.tickets.some((t) => t.key === '136'))
})

test('launchMapCoordinator never injects fake run on RPC failure and shows honest danger banner', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'repo' })
  store.setSlice('map', {
    containers: [{ id: '136', key: '136', kind: 'map', title: 'Map #136 规划地图', state: 'open', labels: ['wayfinder:map'] }],
    selectedContainerId: '136',
    mapKey: '136',
    mapTitle: 'Map #136 规划地图',
    tickets: [
      { key: '137', title: '已完成调研', state: 'closed', labels: ['wayfinder:research'], wave: 1, deps: [] },
      { key: '138', title: '待裁决动线', state: 'open', labels: ['wayfinder:grilling'], wave: 1, deps: ['137'] },
    ],
  })
  store.setSlice('ui', { activeTab: 'map-v2', subview: { kind: 'map-orchestration' } })

  const sentPayloads: Array<{ route: string; input: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, input: unknown) => {
      sentPayloads.push({ route, input })
      if (route === 'flowdeck.orchestration.launch') {
        return { ok: false, status: 'relay_failed', message: 'orca agent launch failed: auth expired' }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.launchMapCoordinator()
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(sentPayloads.length, 1)
  const launchInput = sentPayloads[0]!.input as { tickets: Array<Record<string, unknown>> }
  assert.equal(launchInput.tickets.length, 1, 'closed tickets must be excluded from orchestration launch')
  assert.equal(launchInput.tickets[0]!.ticketKey, '138')
  assert.equal('agent' in launchInput.tickets[0]!, false, 'unset agent override must be omitted')
  assert.deepEqual(launchInput.tickets[0]!.deps, [], 'closed blocker deps must be filtered out')

  // Zero fake runs, stays on map-orchestration subview, surfaces honest error
  assert.equal(store.getState().workroute.runs.length, 0, 'failed launch must never inject fake run')
  assert.equal(store.getState().ui.subview?.kind, 'map-orchestration')
  assert.equal(store.getState().ui.busyAction, null)
  assert.equal(store.getState().ui.dispatchBanner?.tone, 'danger')
  assert.ok(store.getState().ui.dispatchBanner?.detail.includes('auth expired'))
})

test('launchMapCoordinator hydrates real orchestration snapshot on success and marks pending-coordinator as running', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'repo' })
  store.setSlice('map', {
    containers: [{ id: '136', key: '136', kind: 'map', title: 'Map #136 规划地图', state: 'open', labels: ['wayfinder:map'] }],
    selectedContainerId: '136',
    mapKey: '136',
    mapTitle: 'Map #136 规划地图',
    tickets: [
      { key: '138', title: '待裁决动线', state: 'open', labels: ['wayfinder:grilling'], wave: 1, deps: [] },
      { key: '139', title: '运行态同步', state: 'open', labels: ['wayfinder:grilling'], wave: 1, deps: [] },
    ],
  })
  store.setSlice('ui', { activeTab: 'map-v2', subview: { kind: 'map-orchestration' } })

  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string) => {
      if (route === 'flowdeck.orchestration.launch') {
        return {
          ok: true,
          status: 'launched',
          planId: 'plan_123',
          chatRef: 'chat-1',
          chatTitle: '编排: Map #136 规划地图',
          message: '已拉起编排领队（1 个波次，共 2 张工单）',
        }
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return {
          at: Date.now(),
          available: true,
          runs: [
            {
              runId: 'pending-coordinator:chat-1',
              objective: 'Map #136 规划地图',
              coordinatorChatRef: 'chat-1',
              coordinatorTitle: '编排: Map #136 规划地图',
              coordinatorState: 'working',
              tasks: [
                { id: 'pending:138', title: '[#138] 等待领队建单', status: 'pending', ticketKey: '138' },
                { id: 'pending:139', title: '[#139] 等待领队建单', status: 'pending', ticketKey: '139' },
              ],
              workers: [],
              gates: [],
              counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
            },
          ],
          totalActiveWorkers: 0,
          totalPendingGates: 0,
        }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.launchMapCoordinator()
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(store.getState().ui.activeTab, 'workroute')
  assert.equal(store.getState().ui.subview, null)
  assert.equal(store.getState().workroute.runs.length, 1)
  assert.equal(store.getState().workroute.runs[0]!.id, 'pending-coordinator:chat-1')
  assert.equal(store.getState().workroute.runs[0]!.status, 'running')
  assert.equal(store.getState().workroute.runs[0]!.activeWorkers, 0)
  assert.equal(store.getState().workroute.runs[0]!.wavesDone, '0/2')
})

test('T5: mapTickets preserves ticket body & labels for planning, and MapOrchestrationView matches department terms from body', async () => {
  const mt = createMapTickets({
    canonicalKey: async (cwd: string) => cwd,
    selectEarly: async () => ({ backendId: 'github' }),
    isComposerSelection: () => false,
    getTrackerRegistry: async () => ({
      get: () => ({
        listSubIssues: async () => ({
          ok: true,
          data: {
            items: [
              {
                key: '501',
                title: '重构侧栏顶栏组件',
                body: '## 目标\n\n按最新视觉令牌调整组件配色与对比度。\n\n## 进度：25%',
                labels: ['wayfinder:task', 'ready-for-agent'],
                state: 'open',
                blockedBy: [],
                comments: [{ body: 'ignored' }],
              },
            ],
            total: 1,
            fetched: 1,
          },
        }),
      }),
      describe: () => ({ backend: 'github', refId: 'mm-zcx/Orca-plugin', name: 'Orca-plugin', url: '' }),
    }),
    getPlatform: async () => null,
    getMapBody: async () => ({
      parseProgress: (body: string) => (body.includes('25%') ? 25 : null),
    }),
  })

  const res = await mt.handleMapTickets({ cwd: '/tmp/repo', key: '150' })
  assert.equal(res.ok, true)
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].progress, 25)
  assert.equal(res.items[0].body, '## 目标\n\n按最新视觉令牌调整组件配色与对比度。\n\n## 进度：25%')
  assert.deepEqual(res.items[0].labels, ['wayfinder:task', 'ready-for-agent'])
  assert.equal(res.items[0].comments, undefined)

  // Body-only visual term matches 设计部 in MapOrchestrationView with accurate basis display
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('routing', {
    departmentIndex: TEST_DEPARTMENT_INDEX,
    memberSkills: listMemberSkillsWithDepartment(TEST_DEPARTMENT_INDEX),
  })
  store.setSlice('map', {
    mapKey: '150',
    mapTitle: 'T5 校验',
    mapState: 'open',
    tickets: [
      {
        key: '501',
        title: '重构侧栏顶栏组件',
        body: res.items[0].body,
        labels: res.items[0].labels,
        state: 'open',
        wave: 1,
      },
    ],
    overrides: {},
  })
  const actions = createPanelActions(store, null)
  actions.openMapOrchestration()
  const tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-pill-501')).includes('设计部'))
  assert.ok(textOfVNode(findByTestId(tree, 'map-assignment-reason-501')).includes('视觉令牌'))
})

test('T6: MapOrchestrationView renders 7-principle self-check (pass, P4 warning + quick-fix, blocking disables launch) & handles plan_blocked RPC', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  let launchedCount = 0
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string) => {
      if (route === 'flowdeck.orchestration.launch') {
        launchedCount += 1
        return {
          ok: false,
          status: 'plan_blocked',
          message: '计划自检未通过（1 项阻止，0 项提示，禁止启动）：P3(#701：缺少「声明的检查」一节)',
        }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]
  const actions = createPanelActions(store, mockRpc)

  store.setSlice('routing', (prev) => ({
    ...prev,
    departmentIndex: {
      schemaVersion: 1,
      departments: [
        {
          id: 'design',
          roleKey: 'dept/design',
          name: '设计部',
          scopeTerms: ['视觉令牌', '对比度'],
          members: [{ key: 'design/ui', name: 'UI 设计师', scope: '视觉令牌', path: '/prompts/ui.md' }],
        },
      ],
      other: [],
    },
  }))
  store.setSlice('workroute', (prev) => ({ ...prev, tickets: [] }))

  // 1) All 7 pass -> green banner, launch button enabled
  store.setSlice('map', {
    mapKey: '161',
    mapTitle: 'T6 自检测试',
    tickets: [
      {
        key: '701',
        title: '实现核心自检',
        body: '完成七条原则自检。\n\n## 声明的检查\n运行 `npm test`，全部通过。',
        labels: ['ready-for-agent'],
        state: 'open',
        wave: 1,
      },
    ],
    overrides: {},
  })
  actions.openMapOrchestration()
  let tree = renderApp(store, actions)
  const passBox = findByTestId(tree, 'plan-principles-checklist')
  assert.ok(passBox)
  assert.equal(passBox?.props['data-status'], 'pass')
  assert.ok(textOfVNode(passBox).includes('计划自检 8 项通过'))
  assert.equal(findByTestId(tree, 'launch-coordinator-btn')?.props.disabled, false)

  // 2) P4 warning (explicit dept/design with zero scope intersection) -> yellow warning + one-click fix, launch stays enabled
  actions.setMapTicketAssignment('701', 'dept/design')
  tree = renderApp(store, actions)
  const warnBox = findByTestId(tree, 'plan-principles-checklist')
  assert.equal(warnBox?.props['data-status'], 'warning')
  assert.ok(textOfVNode(warnBox).includes('P4'))
  assert.equal(findByTestId(tree, 'launch-coordinator-btn')?.props.disabled, false)
  // Click one-click fix -> back to default -> all 7 pass
  triggerEvent(findByTestId(tree, 'plan-principle-fix-p4-701'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'plan-principles-checklist')?.props['data-status'], 'pass')

  // 3) Blocking violation (P3 missing declared checks) -> red danger callout + launch button disabled
  store.setSlice('map', (prev) => ({
    ...prev,
    tickets: [
      {
        key: '701',
        title: '实现核心自检',
        body: '没有写声明的检查。',
        labels: ['ready-for-agent'],
        state: 'open',
        wave: 1,
      },
    ],
  }))
  tree = renderApp(store, actions)
  const blockBox = findByTestId(tree, 'plan-principles-checklist')
  assert.equal(blockBox?.props['data-status'], 'blocking')
  assert.ok(textOfVNode(blockBox).includes('P3'))
  assert.equal(findByTestId(tree, 'launch-coordinator-btn')?.props.disabled, true)

  // 4) Backend plan_blocked response shows danger banner
  actions.launchMapCoordinator()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(launchedCount, 1)
  assert.equal(store.getState().ui.dispatchBanner?.tone, 'danger')
  assert.ok(store.getState().ui.dispatchBanner?.title.includes('计划自检未通过'))
})

test('T8: MapOrchestrationView supports assignment re-dispatch (single roleKey, preserves readonly, reuses renderPlanPrincipleChecklist) & same-Worker skill follow-up', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  const steerCalls: Array<Record<string, unknown>> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.orchestration.steer') {
        const req = (payload ?? {}) as Record<string, unknown>
        steerCalls.push(req)
        if (req.kind === 'redispatch_assignment') {
          return {
            ok: true,
            status: 'sent',
            runId: String(req.runId || 'run_t8_panel'),
            mode: 'redispatch_new_task',
            cancelledTaskId: String(req.taskId || 'task_old_801'),
            stoppedDispatchId: String(req.dispatchId || 'ctx_old_801'),
            principleChecklist: {
              passed: true,
              hasBlocking: false,
              blockingCount: 0,
              warningCount: 0,
              passedCount: 7,
              summaryLine: '计划自检 8 项通过',
              items: [
                { id: 'P1', name: '改代码的票必须拿到可写权限', severity: 'blocking', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P2', name: '依赖票建立在集成分支与起点提交之上', severity: 'blocking', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P3', name: '每张实现票声明检查', severity: 'blocking', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P4', name: '部门归属与票对得上', severity: 'warning', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P5', name: '只读票带路标', severity: 'warning', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P6', name: '并发上限写在计划里', severity: 'blocking', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
                { id: 'P7', name: '一张票同时只有一条活动任务', severity: 'blocking', status: 'pass', summary: '通过', details: [], ticketKeys: [] },
              ],
            },
            message: '已发起 #801 改归属重派（default；旧任务取消，新建任务，计划自检 8 项通过）',
          }
        }
        if (req.kind === 'skill_followup') {
          return {
            ok: true,
            status: 'sent',
            runId: String(req.runId || 'run_t8_panel'),
            mode: 'skill_followup_same_worker',
            followUpCommand: `orca orchestration send --to dispatch:${String(req.dispatchId)} --subject '[#801] 补充加载成员 skill' --body '加载 UI 设计师' --json`,
            message: `已发送同 Worker skill 补充指令（dispatch:${String(req.dispatchId)}，不新建任务）`,
          }
        }
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return {
          at: Date.now() + 2000,
          available: true,
          runs: [
            {
              runId: 'run_t8_panel',
              objective: 'T8 重派验收',
              tasks: [
                { id: 'task_old_801', title: '[#801] [设计部] 修复 RPC 路由', status: 'failed', ticketKey: '801' },
                { id: 'task_new_801', title: '[#801] [实现工程师] 修复 RPC 路由', status: 'dispatched', ticketKey: '801' },
                { id: 'task_old_802', title: '[#802] [设计部] 只读调研视觉令牌', status: 'dispatched', ticketKey: '802' },
              ],
              workers: [
                {
                  dispatchId: 'ctx_new_801',
                  taskId: 'task_new_801',
                  ticketKey: '801',
                  runId: 'run_t8_panel',
                  state: 'working',
                  liveness: 'live',
                  terminalState: 'active',
                  isChatWorker: false,
                },
                {
                  dispatchId: 'ctx_old_802',
                  taskId: 'task_old_802',
                  ticketKey: '802',
                  runId: 'run_t8_panel',
                  state: 'working',
                  liveness: 'live',
                  terminalState: 'active',
                  isChatWorker: false,
                },
              ],
              gates: [],
              counts: { totalTasks: 3, completedTasks: 0, failedTasks: 1, activeWorkers: 2, pendingGates: 0 },
            },
          ],
          totalActiveWorkers: 1,
          totalPendingGates: 0,
        }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]
  const actions = createPanelActions(store, mockRpc)

  store.setSlice('routing', {
    departmentIndex: TEST_DEPARTMENT_INDEX,
    memberSkills: listMemberSkillsWithDepartment(TEST_DEPARTMENT_INDEX),
  })
  store.setSlice('map', {
    mapKey: '169',
    mapTitle: 'T8 改归属重派测试',
    mapState: 'open',
    tickets: [
      {
        key: '801',
        title: '修复 RPC 路由重派',
        body: '完成重派。\n\n## 声明的检查\n运行 `npm test`，全部通过。',
        labels: ['wayfinder:task'],
        state: 'open',
        wave: 1,
      },
      {
        key: '802',
        title: '只读调研视觉令牌',
        body: '只读核查 `packages/flowdeck/src/panel/styles/theme.css`。',
        labels: ['wayfinder:research'],
        readOnly: true,
        state: 'open',
        wave: 1,
      },
    ],
    overrides: {},
  })
  store.applyOrchestrationSnapshot({
    at: Date.now(),
    available: true,
    runs: [
      {
        runId: 'run_t8_panel',
        objective: 'T8 重派验收',
        tasks: [
          { id: 'task_old_801', title: '[#801] [设计部] 修复 RPC 路由重派', status: 'dispatched', ticketKey: '801' },
          { id: 'task_old_802', title: '[#802] [设计部] 只读调研视觉令牌', status: 'dispatched', ticketKey: '802' },
        ],
        workers: [
          {
            dispatchId: 'ctx_old_801',
            taskId: 'task_old_801',
            ticketKey: '801',
            runId: 'run_t8_panel',
            state: 'working',
            liveness: 'live',
            terminalState: 'active',
            isChatWorker: false,
          },
          {
            dispatchId: 'ctx_old_802',
            taskId: 'task_old_802',
            ticketKey: '802',
            runId: 'run_t8_panel',
            state: 'working',
            liveness: 'live',
            terminalState: 'active',
            isChatWorker: false,
          },
        ],
        gates: [],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 2, pendingGates: 0 },
      },
    ],
    totalActiveWorkers: 2,
    totalPendingGates: 0,
  })

  actions.openMapOrchestration()
  let tree = renderApp(store, actions)

  // Active task controls must appear on #801 and #802
  assert.ok(findByTestId(tree, 'map-active-task-801'))
  assert.ok(findByTestId(tree, 'map-redispatch-801'))
  assert.ok(findByTestId(tree, 'map-skill-followup-toggle-801'))

  // 1) Change assignment of #801 to `default` (writes overrides.roleKey) and click re-dispatch
  actions.setMapTicketAssignment('801', 'default')
  assert.equal(store.getState().map.overrides['801']?.roleKey, 'default')
  triggerEvent(findByTestId(tree, 'map-redispatch-801'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  tree = renderApp(store, actions)

  assert.equal(steerCalls.length, 1)
  assert.equal(steerCalls[0]!.kind, 'redispatch_assignment')
  assert.equal(steerCalls[0]!.roleKey, 'default')
  assert.equal(steerCalls[0]!.taskId, 'task_old_801')
  assert.equal(steerCalls[0]!.dispatchId, 'ctx_old_801')
  assert.equal('departmentId' in steerCalls[0]!, false, 'must use single roleKey path only')

  // Post-redispatch checklist rendered via reused renderPlanPrincipleChecklist -> 8/8 pass
  const postChecklist = findByTestId(tree, 'redispatch-principles-checklist')
  assert.ok(postChecklist, 're-dispatch must reuse renderPlanPrincipleChecklist for result display')
  assert.equal(postChecklist?.props['data-status'], 'pass')
  assert.ok(textOfVNode(postChecklist).includes('计划自检 8 项通过'))

  // 2) Readonly ticket #802 re-dispatch must pass enableWriteTools: false (never relax write permission)
  actions.setMapTicketAssignment('802', 'default')
  triggerEvent(findByTestId(tree, 'map-redispatch-802'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  const roCall = steerCalls.find((c) => c.ticketKey === '802')
  assert.ok(roCall)
  assert.equal((roCall.ticket as { enableWriteTools?: boolean }).enableWriteTools, false)

  // 3) Skill follow-up sends ONE line to the same Worker (no new task)
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'map-skill-followup-toggle-801'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'map-skill-followup-form-801'))
  actions.setMapSkillFollowUpDraft({
    skillKey: 'design/design-ui-designer',
    text: '请补充加载 UI 设计师 skill',
  })
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'map-skill-followup-send-801'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  tree = renderApp(store, actions)

  const skillCall = steerCalls.find((c) => c.kind === 'skill_followup')
  assert.ok(skillCall)
  assert.equal(skillCall.dispatchId, 'ctx_new_801')
  assert.equal(skillCall.skillKey, 'design/design-ui-designer')
  const fb = findByTestId(tree, 'map-redispatch-feedback')
  assert.equal(fb?.props['data-mode'], 'skill_followup_same_worker')
  assert.ok(textOfVNode(fb).includes('send --to dispatch:ctx_new_801'))
})
test('P8 (#179): checklist pill is dynamic (N/N) and flagged items render the quick-fix hint line', () => {
  const item = (over: Partial<PlanPrincipleItem>): PlanPrincipleItem => ({
    id: 'P8',
    name: '协调者包在上限内',
    severity: 'blocking',
    status: 'pass',
    summary: '',
    details: [],
    ticketKeys: [],
    quickFixHint: null,
    ...over,
  })

  // All pass -> dynamic pill must say 8/8, never a hardcoded 7/7
  const passChecklist: PlanPrincipleChecklistResult = {
    passed: true,
    hasBlocking: false,
    blockingCount: 0,
    warningCount: 0,
    passedCount: 8,
    summaryLine: '计划自检 8 项通过',
    items: Array.from({ length: 8 }, (_, i) => item({ id: `P${i + 1}` })),
  }
  const passBox = renderPlanPrincipleChecklist(passChecklist)
  assert.equal(passBox.props['data-status'], 'pass')
  assert.ok(textOfVNode(passBox).includes('8/8 通过'))

  // P8 blocking -> danger callout, item testid, and the 拆小 hint line
  const p8Blocking: PlanPrincipleChecklistResult = {
    passed: false,
    hasBlocking: true,
    blockingCount: 1,
    warningCount: 0,
    passedCount: 7,
    summaryLine: '计划自检未通过（1 项阻止，0 项提示，禁止启动）',
    items: [
      ...passChecklist.items.slice(0, 7),
      item({
        status: 'blocking',
        summary: '协调者包超出上限 40 字（16040/16000）',
        details: ['协调者包渲染结果 16040 字，超出上限 16000 字 40 字（裁剪到第 3 级仍超）'],
        quickFixHint: '把地图拆小，或减少票数，再重新自动派发',
      }),
    ],
  }
  const blockBox = renderPlanPrincipleChecklist(p8Blocking)
  assert.equal(blockBox.props['data-status'], 'blocking')
  assert.ok(findByTestId(blockBox, 'plan-principle-item-p8'), 'P8 item must be addressable')
  const text = textOfVNode(blockBox)
  assert.ok(text.includes('P8 [阻止] 协调者包在上限内：'))
  assert.ok(text.includes('建议：把地图拆小，或减少票数，再重新自动派发'))
})
