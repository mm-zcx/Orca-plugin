/**
 * packages/flowdeck/tests/panel-coordinator-attention-w2-5.test.mts
 *
 * W2-5 (#178): Coordinator failover attention cards on Board & WorkRoute,
 * shared urgency counting, P0a status bar routing, exact heading parity with
 * renderCoordinatorFailoverBanner, and one-click locateCoordinatorRun highlight.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  findByTestId,
  h,
  textOfVNode,
  triggerEvent,
} from '../src/panel/ui-runtime.ts'
import { createEmptyLiveState, createFlowDeckStore } from '../src/panel/store.ts'
import { createPanelActions, FlowDeckApp } from '../src/panel/App.ts'
import { computeStatusBarSummary } from '../src/panel/domain/routing-preview.ts'
import { formatCoordinatorFailoverHeading } from '../src/panel/domain/work-route-takeover.ts'
import type {
  CoordinatorFailoverState,
  CoordinatorFailoverSummary,
  OrchestrationRunSummary,
  OrchestrationSnapshotData,
  WorkRouteSnapshotData,
} from '../../../plugins/flowdeck/src/orca-types.ts'

function renderApp(
  store: ReturnType<typeof createFlowDeckStore>,
  actions: ReturnType<typeof createPanelActions>,
) {
  return h(FlowDeckApp, { state: store.getState(), actions, showSimulatedStatusBar: true })
}

function makeWrSnap(overrides: Partial<WorkRouteSnapshotData> = {}): WorkRouteSnapshotData {
  return {
    at: 100_000,
    workspaceId: 'ws-w2-5',
    workspaceName: 'repo-w2-5',
    rootKey: 'repo-w2-5',
    liveStatusAvailable: true,
    tickets: [],
    counts: {
      blocked: 0,
      waiting: 0,
      working: 0,
      done: 0,
      stale: 0,
      activeSessions: 0,
      idleTerminals: 0,
    },
    idleTerminals: [],
    ...overrides,
  }
}

function makeRun(
  runId: string,
  state: CoordinatorFailoverState | null,
  overrides: Partial<OrchestrationRunSummary> = {},
): OrchestrationRunSummary {
  const cf: CoordinatorFailoverSummary | undefined = state
    ? {
        state,
        generation: state === 'succeeded' || state === 'successor_start_failed' ? 2 : 1,
        coordinatorAgent: state === 'succeeded' ? 'antigravity' : 'claude',
        hopIndex: state === 'succeeded' ? 1 : 0,
        pinned: state === 'pinned_blocked',
        reasonCode: state === 'successor_start_failed' ? 'successor_start_failed' : '1308',
        ...(state === 'succeeded' ? { fromAgent: 'claude', toAgent: 'antigravity' } : {}),
        availableEngines: ['claude', 'antigravity'],
      }
    : undefined
  return {
    runId,
    objective: `编排运行 ${runId}`,
    coordinatorChatRef: `chat_${runId}`,
    coordinatorTitle: `编排: ${runId}`,
    coordinatorState: 'done',
    coordinatorAgent: cf?.coordinatorAgent ?? 'claude',
    coordinatorGeneration: cf?.generation ?? 1,
    coordinatorPinned: cf?.pinned ?? false,
    ...(cf ? { coordinatorFailover: cf } : {}),
    tasks: [],
    workers: [],
    gates: [],
    counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
    ...overrides,
  }
}

function makeOrchSnap(runs: OrchestrationRunSummary[], at = 100_000): OrchestrationSnapshotData {
  return {
    at,
    available: true,
    runs,
    totalActiveWorkers: 0,
    totalPendingGates: 0,
  }
}

function computeSummaryForStore(store: ReturnType<typeof createFlowDeckStore>) {
  const st = store.getState()
  return computeStatusBarSummary({
    smart: true,
    gates: st.workroute.gates,
    cooldowns: st.routing.cooldowns,
    workRouteTickets: st.workroute.tickets,
    runs: st.workroute.runs,
    coexistenceDetected: false,
    now: st.ui.now,
  })
}

test('W2-5 #1: uncertain_attention renders attention card on BoardView, increments totalAttention, and clicking 查看 jumps to & highlights wr-run-<runId>', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-w2-5', name: 'repo-w2-5' })
  store.setSlice('ui', { activeTab: 'board', booted: true })
  store.setSlice('board', {
    tickets: [{ key: '178', title: '看板可见性', labels: [] }],
    loading: false,
    error: null,
  })
  const actions = createPanelActions(store, null)

  store.applyWorkRouteSnapshot(makeWrSnap())
  store.applyOrchestrationSnapshot(makeOrchSnap([makeRun('run-uncertain', 'uncertain_attention')]))

  const summary = computeSummaryForStore(store)
  assert.equal(summary.counts.coordinatorAttention, 1)
  assert.equal(summary.counts.totalAttention, 1)

  const boardTree = renderApp(store, actions)
  const card = findByTestId(boardTree, 'coord-attention-card-run-uncertain')
  assert.ok(card, 'BoardView must render coordinator attention card')
  assert.equal(card!.props['data-failover-state'], 'uncertain_attention')
  const cardText = textOfVNode(card)
  assert.ok(cardText.includes('协调者需要处理'))
  assert.ok(cardText.includes('编排运行 run-uncertain'))
  assert.ok(
    cardText.includes(
      formatCoordinatorFailoverHeading(store.getState().workroute.runs[0]!.coordinatorFailover!),
    ),
  )

  const badge = findByTestId(boardTree, 'workroute-tab-badge')
  assert.ok(badge, 'Tab badge must be visible')
  assert.equal(textOfVNode(badge), '1')
  assert.ok(String(badge!.props.className).includes('is-danger'))

  const viewBtn = findByTestId(boardTree, 'coord-attention-view-run-uncertain')
  assert.ok(viewBtn, 'attention card must render 查看 button')
  assert.equal(textOfVNode(viewBtn), '查看')
  triggerEvent(viewBtn, 'onClick')

  const after = store.getState()
  assert.equal(after.ui.activeTab, 'workroute')
  assert.equal(after.workroute.filter, 'orchestration')
  assert.equal(after.workroute.locatedTarget?.kind, 'run')
  assert.equal(after.workroute.locatedTarget?.key, 'run-uncertain')

  const wrTree = renderApp(store, actions)
  const runCard = findByTestId(wrTree, 'wr-run-run-uncertain')
  assert.ok(runCard, 'WorkRouteView must render target run card')
  assert.ok(String(runCard!.props.className).includes('fd-is-located'))
  assert.equal(runCard!.props['data-located'], 'true')
})

test('W2-5 #2: all 4 attention states match renderCoordinatorFailoverBanner heading identically and use expected tone', () => {
  const states: Array<{ state: CoordinatorFailoverState; tone: 'is-danger' | 'is-warning' }> = [
    { state: 'uncertain_attention', tone: 'is-warning' },
    { state: 'pinned_blocked', tone: 'is-warning' },
    { state: 'chain_exhausted', tone: 'is-danger' },
    { state: 'successor_start_failed', tone: 'is-danger' },
  ]

  for (const { state, tone } of states) {
    const store = createFlowDeckStore(createEmptyLiveState())
    store.setSlice('workspace', { path: '/tmp/repo-w2-5', name: 'repo-w2-5' })
    store.setSlice('ui', { activeTab: 'workroute', booted: true })
    const actions = createPanelActions(store, null)

    const run = makeRun(`run-${state}`, state)
    store.applyWorkRouteSnapshot(makeWrSnap())
    store.applyOrchestrationSnapshot(makeOrchSnap([run]))
    actions.setWorkRouteFilter('orchestration')

    const wrTree = renderApp(store, actions)
    const attnCard = findByTestId(wrTree, `coord-attention-card-run-${state}`)
    const runBanner = findByTestId(wrTree, `wr-run-failover-banner-run-${state}`)
    assert.ok(attnCard, `attention card must render for ${state}`)
    assert.ok(runBanner, `run banner must render for ${state}`)
    assert.ok(String(attnCard!.props.className).includes(tone), `${state} must use ${tone}`)

    const expectedHeading = formatCoordinatorFailoverHeading(run.coordinatorFailover!)
    assert.ok(textOfVNode(attnCard).includes(expectedHeading), `attention card missing heading for ${state}`)
    assert.ok(textOfVNode(runBanner).includes(expectedHeading), `run banner missing heading for ${state}`)
  }
})

test('W2-5 #3: active, succeeded, or missing coordinatorFailover render no card and do not increment totalAttention', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-w2-5', name: 'repo-w2-5' })
  store.setSlice('ui', { activeTab: 'board', booted: true })
  const actions = createPanelActions(store, null)

  store.applyWorkRouteSnapshot(makeWrSnap())
  store.applyOrchestrationSnapshot(
    makeOrchSnap([
      makeRun('run-active', 'active'),
      makeRun('run-succeeded', 'succeeded'),
      makeRun('run-none', null),
    ]),
  )

  const summary = computeSummaryForStore(store)
  assert.equal(summary.counts.coordinatorAttention, 0)
  assert.equal(summary.counts.totalAttention, 0)

  const boardTree = renderApp(store, actions)
  assert.equal(findByTestId(boardTree, 'coord-attention-card-run-active'), null)
  assert.equal(findByTestId(boardTree, 'coord-attention-card-run-succeeded'), null)
  assert.equal(findByTestId(boardTree, 'coord-attention-card-run-none'), null)
  assert.equal(findByTestId(boardTree, 'workroute-tab-badge'), null)
})

test('W2-5 #4: legacy runs and pending-coordinator placeholder runs render no card and do not increment totalAttention', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-w2-5', name: 'repo-w2-5' })
  store.setSlice('ui', { activeTab: 'board', booted: true })
  const actions = createPanelActions(store, null)

  store.applyWorkRouteSnapshot(makeWrSnap())
  store.applyOrchestrationSnapshot(
    makeOrchSnap([
      makeRun('run-legacy', 'chain_exhausted', { legacy: true }),
      makeRun('pending-coordinator:xyz', 'uncertain_attention'),
    ]),
  )

  const summary = computeSummaryForStore(store)
  assert.equal(summary.counts.coordinatorAttention, 0)
  assert.equal(summary.counts.totalAttention, 0)

  const boardTree = renderApp(store, actions)
  assert.equal(findByTestId(boardTree, 'coord-attention-card-run-legacy'), null)
  assert.equal(findByTestId(boardTree, 'coord-attention-card-pending-coordinator:xyz'), null)
})

test('W2-5 #5: WorkRoute all/attention/orchestration show attention card (no wr-empty-attention) and BoardView shows card with 0 tickets', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-w2-5', name: 'repo-w2-5' })
  store.setSlice('board', { tickets: [], loading: false, error: null })
  store.setSlice('ui', { activeTab: 'board', booted: true })
  const actions = createPanelActions(store, null)

  store.applyWorkRouteSnapshot(makeWrSnap())
  store.applyOrchestrationSnapshot(makeOrchSnap([makeRun('run-exhausted', 'chain_exhausted')]))

  const boardTree = renderApp(store, actions)
  assert.ok(findByTestId(boardTree, 'board-empty-state'), 'BoardView empty state still renders')
  assert.ok(findByTestId(boardTree, 'coord-attention-card-run-exhausted'), 'attention card visible even with 0 tickets')

  actions.switchTab('workroute')
  for (const filter of ['all', 'attention', 'orchestration'] as const) {
    actions.setWorkRouteFilter(filter)
    const tree = renderApp(store, actions)
    assert.ok(
      findByTestId(tree, 'coord-attention-card-run-exhausted'),
      `WorkRoute filter=${filter} must show attention card`,
    )
    assert.equal(findByTestId(tree, 'wr-empty-attention'), null, 'must never show false wr-empty-attention')
  }
})

test('W2-5 #6: computeStatusBarSummary elevates coordinatorAttention to P0a ahead of cooldowns and preserves existing priority when 0', () => {
  const now = 50_000
  const cooldown = {
    key: 'agent:claude',
    scope: 'agent' as const,
    agent: 'claude',
    model: null,
    reasonKind: 'usage_limit' as const,
    source: 'auto_structured' as const,
    expiresAt: now + 60_000,
    remainingMs: 60_000,
    message: 'limit',
  }

  const withCoordAttn = computeStatusBarSummary({
    smart: true,
    gates: [],
    cooldowns: [cooldown],
    workRouteTickets: [],
    runs: [
      {
        id: 'run-p0a',
        title: 'Run P0a',
        status: 'running',
        coordinator: 'claude',
        coordinatorFailover: {
          state: 'pinned_blocked',
          generation: 1,
          coordinatorAgent: 'claude',
          hopIndex: 0,
          pinned: true,
        },
        wavesDone: '0/1',
        activeWorkers: 0,
      },
    ],
    coexistenceDetected: false,
    now,
  })
  assert.equal(withCoordAttn.work.priority, 'P0a')
  assert.equal(withCoordAttn.work.target, 'workroute#gates')
  assert.equal(withCoordAttn.work.label, '协调者待处理(1)')
  assert.ok(withCoordAttn.work.tooltip.includes('活跃冷却: 1'))
  assert.equal(withCoordAttn.counts.coordinatorAttention, 1)
  assert.equal(withCoordAttn.counts.totalAttention, 1)

  const withoutCoordAttnCooldown = computeStatusBarSummary({
    smart: true,
    gates: [],
    cooldowns: [cooldown],
    workRouteTickets: [],
    runs: [],
    coexistenceDetected: false,
    now,
  })
  assert.equal(withoutCoordAttnCooldown.work.priority, 'P0b')
  assert.equal(withoutCoordAttnCooldown.work.target, 'routing#cooldowns')
  assert.equal(withoutCoordAttnCooldown.counts.coordinatorAttention, 0)

  const withGateAndCoordAttn = computeStatusBarSummary({
    smart: true,
    gates: [
      {
        id: 'gate-1',
        ticketKey: '178',
        runId: 'run-p0a',
        title: 'Gate',
        detail: 'Need decision',
        options: ['A'],
        status: 'pending',
      },
    ],
    cooldowns: [cooldown],
    workRouteTickets: [],
    runs: [
      {
        id: 'run-p0a',
        title: 'Run P0a',
        status: 'running',
        coordinator: 'claude',
        coordinatorFailover: {
          state: 'chain_exhausted',
          generation: 1,
          coordinatorAgent: 'claude',
          hopIndex: 0,
          pinned: false,
        },
        wavesDone: '0/1',
        activeWorkers: 0,
      },
    ],
    coexistenceDetected: false,
    now,
  })
  assert.equal(withGateAndCoordAttn.work.priority, 'P0a')
  assert.equal(withGateAndCoordAttn.work.label, '待裁决(1)')
  assert.equal(withGateAndCoordAttn.counts.pendingGates, 1)
  assert.equal(withGateAndCoordAttn.counts.coordinatorAttention, 1)
  assert.equal(withGateAndCoordAttn.counts.totalAttention, 2)

  const ready = computeStatusBarSummary({
    smart: true,
    gates: [],
    cooldowns: [],
    workRouteTickets: [],
    runs: [],
    coexistenceDetected: false,
    now,
  })
  assert.equal(ready.work.priority, 'P3')
  assert.equal(ready.work.target, 'board')
})
