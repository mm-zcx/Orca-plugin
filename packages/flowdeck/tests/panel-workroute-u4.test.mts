/**
 * packages/flowdeck/tests/panel-workroute-u4.test.mts
 *
 * TDD acceptance tests for #148 [U4]:
 *   1. Single sync entry `syncRuntimeFromWorker` (S1–S6) + scoped `flowdeck.workroute.changed` push
 *      (W2 scope match / legacy compat + W3 monotonic orchestration `at`) + "更新于 N 秒前".
 *   2. Shared urgency counts consistency across Tab badge, WorkRoute `需处理`, and Worker status bar.
 *   3. Cross-view inline `Takeover` (`resolveTakeoverTarget` + `takeOverTicket`) & shared visual state
 *      mapping across Board, Map V2, TicketDetailView, and WorkRouteView.
 *   4. Honest card actions, 3-segment filters (`编排` includes Gates), max 2 explicit buttons + `···` menu,
 *      inline `role="alertdialog"` confirmation (zero `window.confirm`), Gate `sent` awaiting confirm / 15s
 *      unconfirmed, honest `resume`/`dismiss`/`release`/`workerStop`, and all empty/error/degraded states.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  findAllVNodes,
  findByTestId,
  h,
  textOfVNode,
  triggerEvent,
} from '../src/panel/ui-runtime.ts'
import { createEmptyLiveState, createFlowDeckStore, createPresetState } from '../src/panel/store.ts'
import { createPanelActions, FlowDeckApp } from '../src/panel/App.ts'
import { computeWorkRouteUrgencyCounts } from '../src/shared/work-route-urgency.ts'
import {
  getRuntimeVisualState,
  resolveTakeoverTarget,
  shouldAcceptWorkRouteScope,
} from '../src/panel/domain/work-route-takeover.ts'
import type {
  OrchestrationSnapshotData,
  WorkRouteSnapshotData,
} from '../../../plugins/flowdeck/src/orca-types.ts'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const PANEL_SRC_DIR = path.resolve(TESTS_DIR, '..', 'src', 'panel')

function renderApp(
  store: ReturnType<typeof createFlowDeckStore>,
  actions: ReturnType<typeof createPanelActions>,
) {
  return h(FlowDeckApp, { state: store.getState(), actions, showSimulatedStatusBar: true })
}

function deferred<T>() {
  let resolve!: (val: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeWrSnap(overrides: Partial<WorkRouteSnapshotData> = {}): WorkRouteSnapshotData {
  return {
    at: Date.now(),
    workspaceId: 'ws-a',
    workspaceName: 'repo-a',
    rootKey: 'repo-a',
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

function makeOrchSnap(overrides: Partial<OrchestrationSnapshotData> = {}): OrchestrationSnapshotData {
  return {
    at: Date.now(),
    available: true,
    runs: [],
    totalActiveWorkers: 0,
    totalPendingGates: 0,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. WorkRoute Sync Guard (S1–S6) & Scoped Push (W2, W3)
// ---------------------------------------------------------------------------

test('U4-S1..S5: syncRuntimeFromWorker drops late old-scope responses, clears immediately on scope switch, single-flights same scope, and shows danger error Callout', async () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  store.setSlice('workspace', {
    path: '/tmp/repo-a',
    name: 'repo-a',
    pinned: false,
    workspaces: [
      { id: 'ws-a', name: 'repo-a', path: '/tmp/repo-a', branch: 'main', kind: 'folder', projectId: 'p-a' },
      { id: 'ws-b', name: 'repo-b', path: '/tmp/repo-b', branch: 'main', kind: 'folder', projectId: 'p-b' },
    ],
  })

  const gateA = deferred<WorkRouteSnapshotData>()
  const gateB = deferred<WorkRouteSnapshotData>()
  const orchA = deferred<OrchestrationSnapshotData>()
  const orchB = deferred<OrchestrationSnapshotData>()
  const wrCalls: Array<{ cwd?: string; reconcile?: boolean }> = []
  let failNextB = false

  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      const req = (payload || {}) as { cwd?: string; reconcile?: boolean }
      if (route === 'flowdeck.workroute.snapshot') {
        wrCalls.push(req)
        if (req.cwd === '/tmp/repo-a') return gateA.promise
        if (req.cwd === '/tmp/repo-b') {
          if (failNextB) throw new Error('IPC socket closed')
          return gateB.promise
        }
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        if (req.cwd === '/tmp/repo-a') return orchA.promise
        if (req.cwd === '/tmp/repo-b') return orchB.promise
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // S4: Two concurrent syncs for same scope coalesce into 1 RPC flight
  const p1 = actions.syncRuntimeFromWorker('/tmp/repo-a', { orchestration: true, reason: 'test-1' })
  const p2 = actions.syncRuntimeFromWorker('/tmp/repo-a', { orchestration: true, reason: 'test-2' })
  assert.equal(wrCalls.filter((c) => c.cwd === '/tmp/repo-a').length, 1, 'same-scope concurrent syncs must single-flight')

  // S3: Switching workspace to repo-b immediately zeroes old tickets/runs/gates, sets loading, and zeroes Tab badge
  actions.selectWorkspace('/tmp/repo-b')
  assert.equal(store.getState().workroute.tickets.length, 0, 'scope switch must clear old workroute tickets immediately')
  assert.equal(store.getState().workroute.runs.length, 0, 'scope switch must clear old runs immediately')
  assert.equal(store.getState().workroute.gates.length, 0, 'scope switch must clear old gates immediately')
  assert.equal(store.getState().workroute.runtimeStatus, 'loading')
  let tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'workroute-tab-badge'), null, 'Tab badge must drop to 0 immediately on scope switch')

  // S2: Late response from repo-a arrives AFTER switching to repo-b -> must be discarded completely!
  gateA.resolve(makeWrSnap({
    at: 2000,
    scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
    tickets: [{
      ticketKey: '901',
      title: 'Stale Repo A ticket',
      state: 'blocked',
      presence: 'live',
      live: true,
      lastActivityAt: 2000,
      workspaceIds: ['ws-a'],
      terminalIds: ['term-a'],
      sessionLabels: ['claude'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
  }))
  orchA.resolve(makeOrchSnap({ at: 2000 }))
  await Promise.all([p1, p2])
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workroute.tickets.length, 0, 'late repo-a response must be discarded')
  assert.equal(store.getState().workroute.runtimeStatus, 'loading', 'late repo-a response must not flip repo-b loading state')

  // Repo-b resolves -> applied cleanly
  const now = Date.now()
  gateB.resolve(makeWrSnap({
    at: now - 5000,
    workspaceId: 'ws-b',
    workspaceName: 'repo-b',
    scope: { cwd: '/tmp/repo-b', workspaceId: 'ws-b' },
    tickets: [{
      ticketKey: '202',
      title: 'Active Repo B ticket',
      state: 'working',
      presence: 'live',
      live: true,
      lastActivityAt: now - 5000,
      workspaceIds: ['ws-b'],
      terminalIds: ['term-b'],
      sessionLabels: ['codex'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
  }))
  orchB.resolve(makeOrchSnap({ at: now - 5000 }))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().workroute.runtimeStatus, 'ready')
  assert.equal(store.getState().workroute.tickets.length, 1)
  assert.equal(store.getState().workroute.tickets[0]?.key, '202')

  // Freshness header renders "更新于 N 秒前"
  store.setSlice('ui', { activeTab: 'workroute', now })
  tree = renderApp(store, actions)
  assert.match(textOfVNode(findByTestId(tree, 'wr-sync-header')), /更新于 \d+ 秒前/)

  // S5: Sync error transitions to error state with danger Callout + retry button, never falls back to stale data
  failNextB = true
  await actions.syncRuntimeFromWorker('/tmp/repo-b', { orchestration: true, clearFirst: true, reason: 'manual-retry' })
  assert.equal(store.getState().workroute.runtimeStatus, 'error')
  assert.equal(store.getState().workroute.tickets.length, 0)
  tree = renderApp(store, actions)
  const errCallout = findByTestId(tree, 'wr-error-callout')
  assert.ok(errCallout, 'sync failure must render wr-error-callout')
  assert.ok(String(errCallout!.props.className).includes('is-danger'))
  assert.ok(textOfVNode(errCallout).includes('IPC socket closed'))
  assert.ok(findByTestId(tree, 'wr-retry-btn'), 'error Callout must provide retry button')
})

test('U4-W2/W3: Pinned panel ignores mismatched-scope push, accepts legacy scopeless push, and applies orchestration monotonically by `at`', () => {
  assert.equal(shouldAcceptWorkRouteScope('/tmp/repo-a', { cwd: '/tmp/repo-a/', workspaceId: 'a' }), true)
  assert.equal(shouldAcceptWorkRouteScope('/tmp/repo-a', { cwd: '/tmp/repo-b', workspaceId: 'b' }), false)
  assert.equal(shouldAcceptWorkRouteScope('/tmp/repo-a', undefined), true, 'must stay compatible with legacy Worker without scope')

  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-a', name: 'repo-a', pinned: true })

  // Apply fresh snapshot for repo-a at t=5000
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 5000,
    scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
    tickets: [{
      ticketKey: '101',
      title: 'Repo A task',
      state: 'working',
      presence: 'live',
      live: true,
      lastActivityAt: 5000,
      workspaceIds: ['ws-a'],
      terminalIds: ['t-a'],
      sessionLabels: ['claude'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
    orchestration: makeOrchSnap({
      at: 5000,
      runs: [{
        runId: 'run-a-fresh',
        objective: 'Fresh Run',
        tasks: [],
        workers: [],
        gates: [],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
      }],
    }),
  }), { fromPush: true })
  assert.equal(store.getState().workroute.tickets[0]?.key, '101')
  assert.equal(store.getState().workroute.runs[0]?.id, 'run-a-fresh')

  // Push from repo-b while pinned to repo-a -> MUST BE IGNORED
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 6000,
    scope: { cwd: '/tmp/repo-b', workspaceId: 'ws-b' },
    tickets: [{
      ticketKey: '999',
      title: 'Repo B intruder',
      state: 'blocked',
      presence: 'live',
      live: true,
      lastActivityAt: 6000,
      workspaceIds: ['ws-b'],
      terminalIds: ['t-b'],
      sessionLabels: ['codex'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
    orchestration: makeOrchSnap({ at: 6000, runs: [] }),
  }), { fromPush: true })
  assert.equal(store.getState().workroute.tickets.length, 1)
  assert.equal(store.getState().workroute.tickets[0]?.key, '101', 'pinned panel on A must ignore push from B')
  assert.equal(store.getState().workroute.runs[0]?.id, 'run-a-fresh')

  // Push for repo-a with STALE cached orchestration (at: 4000 < 5000) -> tickets update, stale orchestration ignored!
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 6100,
    scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
    tickets: [{
      ticketKey: '101',
      title: 'Repo A task updated',
      state: 'waiting',
      presence: 'live',
      live: true,
      lastActivityAt: 6100,
      workspaceIds: ['ws-a'],
      terminalIds: ['t-a'],
      sessionLabels: ['claude'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
    orchestration: makeOrchSnap({
      at: 4000,
      runs: [{
        runId: 'run-stale-old',
        objective: 'Old cached run',
        tasks: [],
        workers: [],
        gates: [],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
      }],
    }),
  }), { fromPush: true })
  assert.equal(store.getState().workroute.tickets[0]?.state, 'waiting')
  assert.equal(store.getState().workroute.runs[0]?.id, 'run-a-fresh', 'older orchestration snapshot at=4000 must not overwrite at=5000')

  // Legacy push without `scope` -> still accepted for backward compatibility
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 7000,
    tickets: [{
      ticketKey: '102',
      title: 'Legacy worker ticket',
      state: 'working',
      presence: 'live',
      live: true,
      lastActivityAt: 7000,
      workspaceIds: ['ws-a'],
      terminalIds: ['t-a2'],
      sessionLabels: ['claude'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
  }), { fromPush: true })
  assert.equal(store.getState().workroute.tickets[0]?.key, '102')
})

// ---------------------------------------------------------------------------
// 2. Tab Badge, `需处理` Filter Count & Worker Status Bar Parity
// ---------------------------------------------------------------------------

test('U4-Counts: Panel Tab badge, WorkRoute 需处理 filter count, and Worker status bar share identical totalAttention across all scenarios', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-a', name: 'repo-a' })
  store.setSlice('ui', { activeTab: 'workroute', booted: true })

  // Scenario A: 1 pending gate + 1 blocked ticket + 1 waiting worker + 1 working ticket + 1 legacy run (excluded) + 1 exited ticket (excluded)
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 10_000,
    tickets: [
      {
        ticketKey: '10',
        title: 'Blocked ticket',
        state: 'blocked',
        presence: 'live',
        live: true,
        lastActivityAt: 10_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['t1'],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '11',
        title: 'Working ticket',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: 10_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['t2'],
        sessionLabels: ['codex'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '12',
        title: 'Exited ticket',
        state: 'blocked',
        presence: 'exited',
        live: false,
        lastActivityAt: 9_000,
        workspaceIds: ['ws-a'],
        terminalIds: [],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
    ],
  }))
  store.applyOrchestrationSnapshot(makeOrchSnap({
    at: 10_000,
    runs: [
      {
        runId: 'run-live',
        objective: 'Wave 1',
        tasks: [{ id: 'task-10', title: 'Blocked ticket', status: 'in_progress', ticketKey: '10' }],
        workers: [
          // overlaps ticket 10 -> deduped!
          { dispatchId: 'd-10', taskId: 'task-10', ticketKey: '10', runId: 'run-live', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: false, waitingOnHuman: 'blocked' },
          // distinct ticket 13 waiting -> adds 1 waiting!
          { dispatchId: 'd-13', taskId: 'task-13', ticketKey: '13', runId: 'run-live', state: 'running', liveness: 'live', terminalState: 'active', isChatWorker: false, waitingOnHuman: 'waiting' },
        ],
        gates: [
          { id: 'g-1', taskId: 'task-10', runId: 'run-live', status: 'pending', question: 'Approve?', options: ['Approve', 'Hold'] },
        ],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 2, pendingGates: 1 },
      },
      {
        runId: 'run-legacy',
        objective: 'Old run',
        legacy: true,
        tasks: [],
        workers: [{ dispatchId: 'd-old', taskId: 'task-old', ticketKey: '99', runId: 'run-legacy', state: 'failed', liveness: 'exited', terminalState: 'active', isChatWorker: false }],
        gates: [{ id: 'g-old', taskId: 'task-old', runId: 'run-legacy', status: 'pending', question: 'Legacy gate?' }],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 1, activeWorkers: 0, pendingGates: 1 },
      },
    ],
    totalActiveWorkers: 2,
    totalPendingGates: 1,
  }))

  const workerUrgency = computeWorkRouteUrgencyCounts(
    {
      tickets: [
        { ticketKey: '10', state: 'blocked', live: true },
        { ticketKey: '11', state: 'working', live: true },
        { ticketKey: '12', state: 'blocked', live: false },
      ],
    },
    {
      available: true,
      runs: [
        {
          runId: 'run-live',
          gates: [{ status: 'pending' }],
          workers: [
            { ticketKey: '10', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'blocked' },
            { ticketKey: '13', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'waiting' },
          ],
        },
        {
          runId: 'run-legacy',
          legacy: true,
          gates: [{ status: 'pending' }],
          workers: [{ ticketKey: '99', state: 'failed', liveness: 'exited', terminalState: 'active' }],
        },
      ],
    },
  )
  assert.equal(workerUrgency.totalAttention, 3)

  const actions = createPanelActions(store, null)
  let tree = renderApp(store, actions)
  assert.equal(textOfVNode(findByTestId(tree, 'workroute-tab-badge')), '3')
  assert.equal(textOfVNode(findByTestId(tree, 'wr-filter-attention')), '需处理 3')

  // Scenario B: Working-only (0 attention) -> Tab badge absent (0) === 需处理 (no count / 0) === workerUrgency.totalAttention (0)
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 11_000,
    tickets: [{
      ticketKey: '11',
      title: 'Working ticket',
      state: 'working',
      presence: 'live',
      live: true,
      lastActivityAt: 11_000,
      workspaceIds: ['ws-a'],
      terminalIds: ['t2'],
      sessionLabels: ['codex'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
  }))
  store.applyOrchestrationSnapshot(makeOrchSnap({ at: 11_000, runs: [] }))
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'workroute-tab-badge'), null)
  assert.equal(textOfVNode(findByTestId(tree, 'wr-filter-attention')), '需处理')
})

// ---------------------------------------------------------------------------
// 3. Cross-View Inline Takeover & Shared Visual Mapping
// ---------------------------------------------------------------------------

test('U4-Takeover: resolveTakeoverTarget follows Gate > Terminal > Chat > Resumable priority and shares visual mapping across Board/Map V2/Detail', async () => {
  // Visual mapping checks (including waiting = 待输入 warning, never 运行中)
  assert.equal(getRuntimeVisualState('gate').label, '待裁决')
  assert.equal(getRuntimeVisualState('gate').pulse, true)
  assert.equal(getRuntimeVisualState('blocked').label, '阻塞')
  assert.equal(getRuntimeVisualState('blocked').pulse, false)
  assert.equal(getRuntimeVisualState('waiting').label, '待输入')
  assert.equal(getRuntimeVisualState('waiting').tone, 'warning')
  assert.equal(getRuntimeVisualState('waiting').takeoverVerb, '去回复')
  assert.equal(getRuntimeVisualState('working', { surface: 'Terminal' }).takeoverVerb, '切到终端')
  assert.equal(getRuntimeVisualState('working', { surface: 'Chat' }).takeoverVerb, '打开会话')

  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', {
    path: '/tmp/repo-a',
    name: 'Repo A',
    pinned: false,
    workspaces: [
      { id: 'ws-a', name: 'Repo A', path: '/tmp/repo-a', branch: 'main', kind: 'folder', projectId: 'p-a' },
      { id: 'ws-b', name: 'Repo B', path: '/tmp/repo-b', branch: 'main', kind: 'folder', projectId: 'p-b' },
    ],
  })
  store.setSlice('board', {
    tickets: [
      { key: '1', title: 'Gate ticket', state: 'open', labels: [] },
      { key: '2', title: 'Terminal waiting ticket', state: 'open', labels: [] },
      { key: '3', title: 'Chat other-repo ticket', state: 'open', labels: [] },
      { key: '4', title: 'Resumable exited ticket', state: 'open', labels: [] },
    ],
    loading: false,
    error: null,
  })
  store.setSlice('map', {
    containers: [{ id: '100', key: '100', kind: 'map', title: 'Map', state: 'open', labels: [] }],
    selectedContainerId: '100',
    mapKey: '100',
    mapTitle: 'Map',
    mapState: 'open',
    tickets: [
      { key: '1', title: 'Gate ticket', state: 'open', wave: 1, labels: [] },
      { key: '2', title: 'Terminal waiting ticket', state: 'open', wave: 1, labels: [] },
      { key: '3', title: 'Chat other-repo ticket', state: 'open', wave: 1, labels: [] },
      { key: '4', title: 'Resumable exited ticket', state: 'open', wave: 1, labels: [] },
    ],
    loading: false,
  })
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 20_000,
    tickets: [
      {
        ticketKey: '1',
        title: 'Gate ticket',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: 20_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['term-1'],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '2',
        title: 'Terminal waiting ticket',
        state: 'waiting',
        presence: 'live',
        live: true,
        lastActivityAt: 20_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['term-2'],
        sessionLabels: ['codex'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '3',
        title: 'Chat other-repo ticket',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: 20_000,
        workspaceIds: ['ws-b'],
        terminalIds: [],
        sessionLabels: ['claude'],
        sources: ['chat'],
        correlated: true,
        sessionKind: 'chat',
        chatRef: 'chat-3',
        chatTitle: 'Repo B Chat #3',
      },
      {
        ticketKey: '4',
        title: 'Resumable exited ticket',
        state: 'done',
        presence: 'exited',
        live: false,
        resumable: true,
        lastActivityAt: 18_000,
        workspaceIds: ['ws-a'],
        terminalIds: [],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
    ],
  }))
  store.applyOrchestrationSnapshot(makeOrchSnap({
    at: 20_000,
    runs: [{
      runId: 'run-1',
      objective: 'Test',
      tasks: [{ id: 'task-1', title: 'Gate ticket', status: 'in_progress', ticketKey: '1' }],
      workers: [],
      gates: [{ id: 'gate-1', taskId: 'task-1', runId: 'run-1', status: 'pending', question: 'Confirm?', options: ['OK'] }],
      counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
    }],
  }))

  // Priority checks
  assert.equal(resolveTakeoverTarget('1', store.getState().workroute)?.kind, 'gate')
  assert.equal(resolveTakeoverTarget('2', store.getState().workroute)?.kind, 'terminal')
  assert.equal(resolveTakeoverTarget('3', store.getState().workroute)?.kind, 'chat')
  assert.equal(resolveTakeoverTarget('4', store.getState().workroute)?.kind, 'resumable')
  assert.equal(resolveTakeoverTarget('999', store.getState().workroute), null)

  let focusStatus: 'focused' | 'preempted' | 'exited' | 'failed' = 'focused'
  const rpcCalls: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      rpcCalls.push({ route, payload })
      if (route === 'flowdeck.workroute.focus') {
        return {
          ok: focusStatus === 'focused',
          focused: focusStatus === 'focused',
          terminalId: 'term-2',
          status: focusStatus,
          message: focusStatus === 'failed' ? 'terminal vanished' : undefined,
        }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return makeWrSnap({
          at: 21_000,
          scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
          tickets: [
            {
              ticketKey: '2',
              title: 'Terminal waiting ticket',
              state: 'waiting',
              presence: 'live',
              live: true,
              lastActivityAt: 21_000,
              workspaceIds: ['ws-a'],
              terminalIds: ['term-2'],
              sessionLabels: ['codex'],
              sources: ['live'],
              correlated: true,
              sessionKind: 'terminal',
            },
            {
              ticketKey: '3',
              title: 'Chat other-repo ticket',
              state: 'working',
              presence: 'live',
              live: true,
              lastActivityAt: 21_000,
              workspaceIds: ['ws-b'],
              terminalIds: [],
              sessionLabels: ['claude'],
              sources: ['chat'],
              correlated: true,
              sessionKind: 'chat',
              chatRef: 'chat-3',
              chatTitle: 'Repo B Chat #3',
            },
            {
              ticketKey: '4',
              title: 'Resumable exited ticket',
              state: 'done',
              presence: 'exited',
              live: false,
              resumable: true,
              lastActivityAt: 18_000,
              workspaceIds: ['ws-a'],
              terminalIds: [],
              sessionLabels: ['claude'],
              sources: ['live'],
              correlated: true,
              sessionKind: 'terminal',
            },
          ],
        })
      }
      if (route === 'flowdeck.workroute.reopen') {
        return { ok: true, action: 'openWorkspace', ticketKey: '3', workspaceId: 'ws-b', status: 'opened' }
      }
      if (route === 'flowdeck.workroute.resume') {
        return { ok: true, ticketKey: '4', status: 'resumed', focused: false }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // Map V2 must show `待输入` (not `运行中`) for ticket #2 and `待裁决` for ticket #1
  actions.switchTab('map-v2')
  let tree = renderApp(store, actions)
  const mapCard2 = textOfVNode(findByTestId(tree, 'map-ticket-2'))
  assert.ok(mapCard2.includes('待输入'), 'Map V2 must render waiting state as 待输入')
  assert.equal(mapCard2.includes('运行中'), false)
  assert.ok(mapCard2.includes('去回复'))
  const mapCard1 = textOfVNode(findByTestId(tree, 'map-ticket-1'))
  assert.ok(mapCard1.includes('待裁决'))
  assert.ok(mapCard1.includes('去裁决'))

  // 1) Gate takeover from Map V2 -> switches to WorkRoute attention filter + highlights gate-card-gate-1 with is-located
  actions.takeOverTicket('1', 'map-v2')
  assert.equal(store.getState().ui.activeTab, 'workroute')
  assert.equal(store.getState().workroute.filter, 'attention')
  assert.equal(store.getState().workroute.locatedTarget?.kind, 'gate')
  assert.equal(store.getState().workroute.locatedTarget?.key, 'gate-1')
  tree = renderApp(store, actions)
  assert.ok(String(findByTestId(tree, 'gate-card-gate-1')?.props.className).includes('is-located'))

  // 2) Terminal takeover from Board: focused -> stays on Board, zero toast, calls focus without prompt injection
  actions.switchTab('board')
  store.setSlice('ui', { toasts: [] })
  focusStatus = 'focused'
  actions.takeOverTicket('2', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.activeTab, 'board', 'focused terminal takeover must not force tab switch')
  assert.equal(store.getState().ui.toasts.length, 0, 'focused terminal takeover must emit no extra toast')
  const focusCall = rpcCalls.find((c) => c.route === 'flowdeck.workroute.focus')
  assert.ok(focusCall)
  assert.equal('text' in (focusCall!.payload as Record<string, unknown>), false, 'M12: must never inject prompt on focus')

  // Terminal preempted -> switches to WorkRoute, locates ticket, warning toast
  focusStatus = 'preempted'
  actions.takeOverTicket('2', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.activeTab, 'workroute')
  assert.equal(store.getState().workroute.locatedTarget?.key, '2')
  assert.ok(store.getState().ui.toasts.some((t) => t.message.includes('抢占')))

  // Terminal exited -> warns & locates
  actions.switchTab('board')
  store.setSlice('ui', { toasts: [] })
  focusStatus = 'exited'
  actions.takeOverTicket('2', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(store.getState().ui.toasts.some((t) => t.message.includes('退出')))

  // Terminal failed -> danger toast with Worker message & locates
  actions.switchTab('board')
  store.setSlice('ui', { toasts: [] })
  focusStatus = 'failed'
  actions.takeOverTicket('2', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'danger' && t.message.includes('terminal vanished')))

  // 3) Chat takeover when panel is PINNED to Repo A while chat is in Repo B -> does NOT change workspace scope, gives explicit unpin hint
  store.setSlice('workspace', { path: '/tmp/repo-a', name: 'Repo A', pinned: true })
  store.setSlice('ui', { activeTab: 'board', toasts: [] })
  actions.takeOverTicket('3', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workspace.path, '/tmp/repo-a', 'pinned panel must never silently change workspace scope')
  assert.ok(
    store.getState().ui.toasts.some((t) => t.message.includes('固定在「Repo A」') && t.message.includes('取消固定')),
    'pinned Chat takeover must inform user how to unpin',
  )

  // 4) Resumable exited ticket takeover -> invokes flowdeck.workroute.resume
  store.setSlice('ui', { activeTab: 'board', toasts: [] })
  actions.takeOverTicket('4', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(rpcCalls.some((c) => c.route === 'flowdeck.workroute.resume'))
  assert.ok(store.getState().ui.toasts.some((t) => t.message.includes('已恢复') && t.message.includes('工作区查看')))
})

// ---------------------------------------------------------------------------
// 4. Honest Card Actions, 3-Segment Filter, AlertDialog & All Empty/Error States
// ---------------------------------------------------------------------------

test('U4-Cards: 编排 shows Gates+Runs, alertdialog confirms stop/dismiss, steer sent stays pending awaiting confirm, resume/dismiss failures stay honest', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-a', name: 'repo-a' })
  store.setSlice('ui', { activeTab: 'workroute', booted: true, now: 50_000 })

  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 50_000,
    tickets: [
      {
        ticketKey: '301',
        title: 'Live terminal task',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: 50_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['term-301'],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '302',
        title: 'Exited resumable task',
        state: 'done',
        presence: 'exited',
        live: false,
        resumable: true,
        releasable: true,
        lastActivityAt: 49_000,
        workspaceIds: ['ws-a'],
        terminalIds: [],
        sessionLabels: ['opencode'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
    ],
  }))
  store.applyOrchestrationSnapshot(makeOrchSnap({
    at: 50_000,
    runs: [{
      runId: 'run-301',
      objective: 'Orchestration Wave',
      tasks: [{ id: 'task-301', title: 'Live terminal task', status: 'in_progress', ticketKey: '301' }],
      workers: [{
        dispatchId: 'disp-301',
        taskId: 'task-301',
        ticketKey: '301',
        runId: 'run-301',
        state: 'running',
        liveness: 'live',
        terminalState: 'active',
        isChatWorker: false,
      }],
      gates: [{
        id: 'gate-301',
        taskId: 'task-301',
        runId: 'run-301',
        status: 'pending',
        question: 'Switch to fallback?',
        options: ['Approve', 'Cancel'],
      }],
      counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
    }],
  }))

  let dismissShouldFail = true
  let steerStatus: 'sent' | 'relay_failed' = 'sent'
  const rpcCalls: Array<{ route: string; payload: unknown }> = []

  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      rpcCalls.push({ route, payload })
      if (route === 'flowdeck.orchestration.steer') {
        return {
          ok: steerStatus === 'sent',
          status: steerStatus,
          runId: 'run-301',
          message: steerStatus === 'relay_failed' ? 'Coordinator offline' : undefined,
        }
      }
      if (route === 'flowdeck.workroute.resume') {
        return { ok: false, ticketKey: '302', status: 'unresumable', message: 'Agent opencode 不支持会话恢复' }
      }
      if (route === 'flowdeck.workroute.dismiss') {
        if (dismissShouldFail) {
          return { ok: false, ticketKey: '302', dismissed: false, message: 'ledger locked' }
        }
        return {
          ok: true,
          ticketKey: '302',
          dismissed: true,
          snapshot: makeWrSnap({
            at: 55_000,
            scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
            tickets: [{
              ticketKey: '301',
              title: 'Live terminal task',
              state: 'working',
              presence: 'live',
              live: true,
              lastActivityAt: 55_000,
              workspaceIds: ['ws-a'],
              terminalIds: ['term-301'],
              sessionLabels: ['claude'],
              sources: ['live'],
              correlated: true,
              sessionKind: 'terminal',
            }],
          }),
        }
      }
      if (route === 'flowdeck.orchestration.workerStop') {
        return { ok: true, dispatchId: 'disp-301', action: 'stop', status: 'stop_requested', message: '已向 Worker disp-301 发送 SIGTERM' }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return makeWrSnap({ at: 56_000, scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' } })
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return makeOrchSnap({ at: 56_000, runs: [] })
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // 1) `编排` filter must display BOTH Pending Decision Gate AND Run
  actions.setWorkRouteFilter('orchestration')
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'gate-card-gate-301'), '编排 filter must show pending Decision Gate')
  assert.ok(findByTestId(tree, 'wr-run-run-301'), '编排 filter must show Orchestration Run')

  // 2) Gate steer `sent` -> Gate stays pending, shows "待 Coordinator Chat 确认", buttons disabled
  triggerEvent(findByTestId(tree, 'resolve-gate-gate-301-0'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workroute.gates[0]?.status, 'pending', 'steer sent must NOT mark Gate resolved locally')
  tree = renderApp(store, actions)
  const gateCard = findByTestId(tree, 'gate-card-gate-301')
  assert.ok(textOfVNode(gateCard).includes('待 Coordinator Chat 确认'))
  assert.equal(findByTestId(tree, 'resolve-gate-gate-301-0')?.props.disabled, true)

  // After 15s with no confirming snapshot -> transitions to "未确认" with retry + refresh
  store.tickCountdowns(store.getState().workroute.gateConfirmations['gate-301']!.sentAt + 16_000)
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'gate-card-gate-301')).includes('未确认'))
  assert.ok(findByTestId(tree, 'gate-retry-gate-301'))
  assert.ok(findByTestId(tree, 'gate-refresh-gate-301'))

  // Steer failure -> danger toast with message, buttons re-enabled, gate still pending
  steerStatus = 'relay_failed'
  triggerEvent(findByTestId(tree, 'gate-retry-gate-301'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workroute.gates[0]?.status, 'pending')
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'danger' && t.message.includes('Coordinator offline')))

  // 3) Worker Stop requires inline role="alertdialog" two-step confirmation
  const stopBtn = findByTestId(tree, 'wr-worker-stop-disp-301')
  assert.ok(stopBtn)
  triggerEvent(stopBtn, 'onClick')
  assert.equal(rpcCalls.some((c) => c.route === 'flowdeck.orchestration.workerStop'), false, 'first click must NOT immediately stop worker')
  tree = renderApp(store, actions)
  const stopDialog = findAllVNodes(tree, (n) => n.props.role === 'alertdialog')[0]
  assert.ok(stopDialog, 'stop confirmation must render role="alertdialog"')
  triggerEvent(findByTestId(tree, 'wr-confirm-danger-submit'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(rpcCalls.filter((c) => c.route === 'flowdeck.orchestration.workerStop').length, 1)
  assert.ok(store.getState().ui.toasts.some((t) => t.message.includes('SIGTERM')), 'stop toast must use honest RPC message')

  // 4) Switch back to `all`, verify card action row has max 2 explicit buttons + `···` menu
  actions.setWorkRouteFilter('all')
  // Re-seed tickets because workerStop triggered snapshot refresh
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 60_000,
    scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
    tickets: [
      {
        ticketKey: '301',
        title: 'Live terminal task',
        state: 'working',
        presence: 'live',
        live: true,
        lastActivityAt: 60_000,
        workspaceIds: ['ws-a'],
        terminalIds: ['term-301'],
        sessionLabels: ['claude'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
      {
        ticketKey: '302',
        title: 'Exited resumable task',
        state: 'done',
        presence: 'exited',
        live: false,
        resumable: true,
        releasable: true,
        lastActivityAt: 59_000,
        workspaceIds: ['ws-a'],
        terminalIds: [],
        sessionLabels: ['opencode'],
        sources: ['live'],
        correlated: true,
        sessionKind: 'terminal',
      },
    ],
  }))
  tree = renderApp(store, actions)
  // Active card #301 must NOT show resume button or dismiss menu item
  assert.equal(findByTestId(tree, 'wr-resume-301'), null)
  const card301Actions = findByTestId(tree, 'wr-actions-301')
  assert.ok(card301Actions)
  const explicitButtons301 = findAllVNodes(card301Actions!, (n) => n.type === 'button' && n.props['data-testid'] !== 'wr-more-301')
  assert.ok(explicitButtons301.length <= 2, `card action row must have <= 2 explicit buttons, got ${explicitButtons301.length}`)
  assert.ok(findByTestId(tree, 'wr-more-301'), 'card action row must provide ··· overflow menu trigger')

  // Open `···` on active #301 -> no dismiss item
  triggerEvent(findByTestId(tree, 'wr-more-301'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'wr-menu-dismiss-301'), null, 'dismiss must not appear for active ticket')

  // 5) Exited resumable #302: resume returns `unresumable` -> warning toast, NEVER reports restored
  store.setSlice('ui', { toasts: [] })
  triggerEvent(findByTestId(tree, 'wr-resume-302'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.toasts.some((t) => t.message.includes('已恢复')), false, 'unresumable must never claim restored')
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'warning' && t.message.includes('不支持会话恢复')))

  // 6) Dismiss #302 via `···` -> alertdialog -> failure retains record & warns; success removes record from snapshot
  triggerEvent(findByTestId(tree, 'wr-more-302'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'wr-menu-dismiss-302'))
  triggerEvent(findByTestId(tree, 'wr-menu-dismiss-302'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findAllVNodes(tree, (n) => n.props.role === 'alertdialog').length, 1)

  dismissShouldFail = true
  triggerEvent(findByTestId(tree, 'wr-confirm-danger-submit'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(store.getState().workroute.tickets.some((t) => t.key === '302'), 'failed dismiss must keep record in list')
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'warning' && t.message.includes('ledger locked')))

  // Retry dismiss with success -> removed via returned snapshot
  dismissShouldFail = false
  triggerEvent(findByTestId(tree, 'wr-more-302'), 'onClick')
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'wr-menu-dismiss-302'), 'onClick')
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'wr-confirm-danger-submit'), 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workroute.tickets.some((t) => t.key === '302'), false, 'successful dismiss must update from returned snapshot')
})

test('U4-States: WorkRoute renders distinct loading, 3 empty filters, liveStatusAvailable=false, orchestration.available=false, and zero window.confirm', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-a', name: 'repo-a' })
  store.setSlice('ui', { activeTab: 'workroute', booted: true })
  const actions = createPanelActions(store, null)

  // Loading skeleton
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'wr-loading-skeleton'))
  assert.equal(findByTestId(tree, 'wr-empty-all'), null)

  // Ready & empty across 3 filters + degraded liveStatusAvailable=false & orchestration.available=false
  store.applyWorkRouteSnapshot(makeWrSnap({ at: 70_000, liveStatusAvailable: false, tickets: [] }))
  store.applyOrchestrationSnapshot(makeOrchSnap({ at: 70_000, available: false, detail: 'CLI unavailable', runs: [] }))

  // All empty + liveStatusAvailable warning (orchestration unavailable NOT shown on `all` per #139 §4.4)
  actions.setWorkRouteFilter('all')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'wr-live-unavailable-callout'))
  assert.equal(findByTestId(tree, 'wr-orch-unavailable-callout'), null)
  assert.ok(findByTestId(tree, 'wr-empty-all'))
  assert.ok(textOfVNode(findByTestId(tree, 'wr-empty-all')).includes('当前没有在办会话'))
  assert.ok(findByTestId(tree, 'wr-empty-go-board-btn'))

  // Attention empty + orchestration unavailable warning
  actions.setWorkRouteFilter('attention')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'wr-orch-unavailable-callout'))
  assert.ok(textOfVNode(findByTestId(tree, 'wr-orch-unavailable-callout')).includes('CLI unavailable'))
  assert.ok(findByTestId(tree, 'wr-empty-attention'))
  assert.ok(textOfVNode(findByTestId(tree, 'wr-empty-attention')).includes('没有需要你处理的事项'))

  // Orchestration empty + 去 Map V2 button + orchestration unavailable warning
  actions.setWorkRouteFilter('orchestration')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'wr-orch-unavailable-callout'))
  assert.ok(findByTestId(tree, 'wr-empty-orchestration'))
  assert.ok(textOfVNode(findByTestId(tree, 'wr-empty-orchestration')).includes('暂无 Orchestration Run'))
  assert.ok(findByTestId(tree, 'wr-empty-go-map-btn'))

  // Static audit: ZERO window.confirm anywhere in packages/flowdeck/src/panel/**
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'generated') continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) walk(full, out)
      else if (/\.(?:ts|tsx)$/.test(entry)) out.push(full)
    }
    return out
  }
  for (const file of walk(PANEL_SRC_DIR)) {
    const content = readFileSync(file, 'utf8')
    const rel = path.relative(PANEL_SRC_DIR, file)
    assert.equal(/\bwindow\.confirm\b|\bglobalThis\.confirm\b/.test(content), false, `${rel} must never call window.confirm`)
  }
})

test('U4-Edges: Unpinning follows hostFocusedCwd with zero old-scope residue, DetailView uses shared takeover, and release reports honest status', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', {
    path: '/tmp/repo-a',
    name: 'Repo A',
    hostFocusedCwd: '/tmp/repo-b',
    pinned: true,
    workspaces: [
      { id: 'ws-a', name: 'Repo A', path: '/tmp/repo-a', branch: 'main', kind: 'folder', projectId: 'p-a' },
      { id: 'ws-b', name: 'Repo B', path: '/tmp/repo-b', branch: 'main', kind: 'folder', projectId: 'p-b' },
    ],
  })
  store.applyWorkRouteSnapshot(makeWrSnap({
    at: 80_000,
    scope: { cwd: '/tmp/repo-a', workspaceId: 'ws-a' },
    tickets: [{
      ticketKey: '501',
      title: 'Repo A task',
      state: 'waiting',
      presence: 'live',
      live: true,
      lastActivityAt: 80_000,
      workspaceIds: ['ws-a'],
      terminalIds: ['term-501'],
      sessionLabels: ['claude'],
      sources: ['live'],
      correlated: true,
      sessionKind: 'terminal',
    }],
  }))

  let releaseMode: 'has-work' | 'released' = 'has-work'
  const syncCwds: string[] = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.workroute.snapshot') {
        const cwd = String((payload as { cwd?: string })?.cwd || '')
        syncCwds.push(cwd)
        return makeWrSnap({
          at: 81_000,
          workspaceId: 'ws-b',
          workspaceName: 'Repo B',
          scope: { cwd, workspaceId: 'ws-b' },
          tickets: [{
            ticketKey: '601',
            title: 'Repo B task',
            state: 'working',
            presence: 'live',
            live: true,
            lastActivityAt: 81_000,
            workspaceIds: ['ws-b'],
            terminalIds: ['term-601'],
            sessionLabels: ['codex'],
            sources: ['live'],
            correlated: true,
            sessionKind: 'terminal',
          }],
        })
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return makeOrchSnap({ at: 81_000, runs: [] })
      }
      if (route === 'flowdeck.workroute.release') {
        if (releaseMode === 'has-work') {
          return { ok: false, ticketKey: '501', released: false, blocked: 'has-work' }
        }
        return { ok: true, ticketKey: '501', released: true }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // DetailView displays shared visual state (`待输入`) and Takeover verb (`去回复`)
  store.setSlice('ui', {
    subviewStack: [{ kind: 'ticket-detail', ticketKey: '501', sourceTab: 'board' }],
    ticketDetail: {
      ticketKey: '501',
      title: 'Repo A task',
      state: 'open',
      body: 'Detail body',
      labels: [],
      blockedBy: [],
      commentsCount: 0,
      loading: false,
      error: null,
      sourceTab: 'board',
    },
  })
  const detailTree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(detailTree, 'ticket-detail-view')).includes('待输入'))
  assert.equal(textOfVNode(findByTestId(detailTree, 'ticket-detail-takeover-btn')), '去回复')

  // Release blocked by has-work -> honest warning toast; released: true -> success toast
  actions.releaseTicketRecord('501')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'warning' && t.message.includes('未释放')))
  releaseMode = 'released'
  actions.releaseTicketRecord('501')
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(store.getState().ui.toasts.some((t) => t.tone === 'success' && t.message.includes('已释放')))

  // Unpinning switches to hostFocusedCwd (/tmp/repo-b), clears Repo A immediately, and syncs Repo B
  actions.toggleWorkspacePin()
  assert.equal(store.getState().workspace.pinned, false)
  assert.equal(store.getState().workspace.path, '/tmp/repo-b')
  assert.equal(store.getState().workroute.tickets.length, 0, 'unpinning to new host repo must clear old repo-a tickets immediately')
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(syncCwds, ['/tmp/repo-b'])
  assert.equal(store.getState().workroute.tickets.length, 1)
  assert.equal(store.getState().workroute.tickets[0]?.key, '601')
})

test('T9 (#170): WorkRoute renders coordinator failover banners, old coordinator 已故障转移 badge, and 钉住当前引擎 / 立即接替 / 选一个引擎接替 buttons via steer', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-t9', name: 'repo-t9' })
  store.setSlice('ui', { activeTab: 'workroute', booted: true })

  const steerCalls: Array<Record<string, unknown>> = []
  let pinnedState = false
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.orchestration.steer') {
        const req = payload as Record<string, unknown>
        steerCalls.push(req)
        if (req.kind === 'pin_coordinator_engine') {
          pinnedState = Boolean(req.pinned)
          return {
            ok: true,
            status: 'pinned',
            runId: req.runId,
            mode: 'pin_coordinator_engine',
            pinned: pinnedState,
            message: pinnedState ? '已钉住当前协调者引擎（antigravity）' : '已取消钉住',
          }
        }
        if (req.kind === 'handover_coordinator_now') {
          return {
            ok: true,
            status: 'handed_over',
            runId: req.runId,
            mode: 'handover_coordinator_now',
            generation: 3,
            fromAgent: 'antigravity',
            toAgent: String(req.targetAgent || 'dsh'),
            message: `协调者已故障转移：antigravity → ${String(req.targetAgent || 'dsh')}（第 3 代）`,
          }
        }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return makeWrSnap({ at: 91_000, scope: { cwd: '/tmp/repo-t9', workspaceId: 'ws-t9' }, tickets: [] })
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return makeOrchSnap({ at: 91_000, runs: [] })
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  store.applyWorkRouteSnapshot(makeWrSnap({ at: 90_000, scope: { cwd: '/tmp/repo-t9', workspaceId: 'ws-t9' }, tickets: [] }))
  store.applyOrchestrationSnapshot(
    makeOrchSnap({
      at: 90_000,
      runs: [
        {
          runId: 'run-t9-ok',
          objective: 'T9 Failover Succeeded',
          coordinatorChatRef: 'chat_new_gen2',
          coordinatorTitle: '编排(接替 #2): T9',
          coordinatorState: 'working',
          coordinatorAgent: 'antigravity',
          coordinatorGeneration: 2,
          coordinatorPinned: false,
          coordinatorFailover: {
            state: 'succeeded',
            generation: 2,
            coordinatorAgent: 'antigravity',
            hopIndex: 1,
            pinned: false,
            reasonCode: '1308',
            fromAgent: 'claude',
            toAgent: 'antigravity',
            fromChatRef: 'chat_old_gen1',
            toChatRef: 'chat_new_gen2',
            message: '已由 claude 故障转移至 antigravity（第 2 代）',
            availableEngines: ['claude', 'antigravity', 'dsh'],
            failedOverChats: [
              {
                chatRef: 'chat_old_gen1',
                agent: 'claude',
                title: '编排: T9',
                statusLabel: '已故障转移',
              },
            ],
          },
          tasks: [{ id: 't1', title: '[#170] T9', status: 'in_progress', ticketKey: '170' }],
          workers: [],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
        {
          runId: 'run-t9-exhausted',
          objective: 'T9 Chain Exhausted',
          coordinatorChatRef: 'chat_ex_1',
          coordinatorTitle: '编排: Exhausted',
          coordinatorState: 'done',
          coordinatorAgent: 'claude',
          coordinatorGeneration: 1,
          coordinatorPinned: false,
          coordinatorFailover: {
            state: 'chain_exhausted',
            generation: 1,
            coordinatorAgent: 'claude',
            hopIndex: 0,
            pinned: false,
            reasonCode: '1308',
            message: '协调者备用链已用尽，运行保持原样，请选一个引擎接替',
            availableEngines: ['claude', 'antigravity', 'dsh'],
          },
          tasks: [{ id: 't2', title: '[#171] T10', status: 'pending', ticketKey: '171' }],
          workers: [],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
      ],
    }),
  )

  actions.setWorkRouteFilter('orchestration')
  const tree = renderApp(store, actions)

  // 1. Succeeded failover banner, old coordinator 「已故障转移」 badge, and the two buttons
  const okBanner = findByTestId(tree, 'wr-run-failover-banner-run-t9-ok')
  assert.ok(okBanner, 'must render succeeded coordinator failover banner')
  assert.ok(textOfVNode(okBanner).includes('故障转移'))
  assert.ok(textOfVNode(okBanner).includes('claude → antigravity'))

  const oldCoordRow = findByTestId(tree, 'wr-run-old-coord-chat_old_gen1')
  assert.ok(oldCoordRow, 'must render old coordinator entry')
  assert.ok(textOfVNode(oldCoordRow).includes('已故障转移'))

  const pinBtn = findByTestId(tree, 'wr-coord-pin-run-t9-ok')
  const handoverBtn = findByTestId(tree, 'wr-coord-handover-run-t9-ok')
  assert.ok(pinBtn, 'must render 钉住当前引擎 button')
  assert.ok(handoverBtn, 'must render 立即接替 button')
  assert.equal(textOfVNode(pinBtn), '钉住当前引擎')
  assert.equal(textOfVNode(handoverBtn), '立即接替')

  // 2. Chain exhausted banner + 「选一个引擎接替」 buttons
  const exBanner = findByTestId(tree, 'wr-run-failover-banner-run-t9-exhausted')
  assert.ok(exBanner, 'must render chain_exhausted banner')
  assert.ok(textOfVNode(exBanner).includes('备用链已用尽'))
  const pickDshBtn = findByTestId(tree, 'wr-coord-handover-engine-run-t9-exhausted-dsh')
  assert.ok(pickDshBtn, 'must render per-engine handover button for configured engine')

  // 3. Clicking 「钉住当前引擎」, 「立即接替」, and 「用 dsh 接替」 invokes flowdeck.orchestration.steer
  triggerEvent(pinBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(steerCalls[0]?.kind, 'pin_coordinator_engine')
  assert.equal(steerCalls[0]?.runId, 'run-t9-ok')
  assert.equal(steerCalls[0]?.pinned, true)

  triggerEvent(handoverBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(steerCalls[1]?.kind, 'handover_coordinator_now')
  assert.equal(steerCalls[1]?.runId, 'run-t9-ok')

  triggerEvent(pickDshBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(steerCalls[2]?.kind, 'handover_coordinator_now')
  assert.equal(steerCalls[2]?.runId, 'run-t9-exhausted')
  assert.equal(steerCalls[2]?.targetAgent, 'dsh')
})

test('T11 (#172): store.applyOrchestrationSnapshot preserves mapped gate options ["A", "B"] and falls back when options are undefined', () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  const applied = store.applyOrchestrationSnapshot(
    makeOrchSnap({
      at: 9200,
      totalPendingGates: 2,
      runs: [
        {
          runId: 'run_a4',
          objective: 'fd-a4 drill',
          tasks: [
            { id: 'task_71ba3415bf51', title: '[#172] fd-a4 drill', status: 'in_progress', ticketKey: '172' },
          ],
          workers: [],
          gates: [
            {
              id: 'gate_f9fd0b4c34b8',
              taskId: 'task_71ba3415bf51',
              runId: 'run_a4',
              status: 'pending',
              question: 'fd-a4 drill: answer A',
              options: ['A', 'B'],
            },
            {
              id: 'gate_fallback',
              taskId: 'task_71ba3415bf51',
              runId: 'run_a4',
              status: 'pending',
              question: 'fallback gate',
            },
          ],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 2 },
        },
      ],
    }),
  )

  assert.equal(applied, true)
  const gates = store.getState().workroute.gates
  const realGate = gates.find((g) => g.id === 'gate_f9fd0b4c34b8')
  const fallbackGate = gates.find((g) => g.id === 'gate_fallback')
  assert.ok(realGate, 'mapped gate must exist in store.workroute.gates')
  assert.deepEqual(realGate.options, ['A', 'B'])
  assert.ok(fallbackGate, 'fallback gate must exist in store.workroute.gates')
  assert.deepEqual(fallbackGate.options, ['批准继续', '暂缓处理'])
})

test('T12 (#173): WorkRoute renders 接替者没有启动 banner and 补发交接提示词 button that invokes steer resend_coordinator_handoff', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo-t12', name: 'repo-t12' })
  store.setSlice('ui', { activeTab: 'workroute', booted: true })

  const steerCalls: Array<Record<string, unknown>> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.orchestration.steer') {
        const req = payload as Record<string, unknown>
        steerCalls.push(req)
        if (req.kind === 'resend_coordinator_handoff') {
          return {
            ok: true,
            status: 'sent',
            runId: req.runId,
            mode: 'resend_coordinator_handoff',
            generation: 2,
            resendAttempt: 3,
            message: '已补发交接提示词（第 3 次）',
          }
        }
      }
      if (route === 'flowdeck.workroute.snapshot') {
        return makeWrSnap({ at: 96_000, scope: { cwd: '/tmp/repo-t12', workspaceId: 'ws-t12' }, tickets: [] })
      }
      if (route === 'flowdeck.orchestration.snapshot') {
        return makeOrchSnap({ at: 96_000, runs: [] })
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  store.applyWorkRouteSnapshot(makeWrSnap({ at: 95_000, scope: { cwd: '/tmp/repo-t12', workspaceId: 'ws-t12' }, tickets: [] }))
  store.applyOrchestrationSnapshot(
    makeOrchSnap({
      at: 95_000,
      runs: [
        {
          runId: 'run-t12-stuck',
          objective: 'T12 Successor Stuck',
          coordinatorChatRef: 'chat_t12_gen2',
          coordinatorTitle: '编排(接替 #2): T12',
          coordinatorState: 'done',
          coordinatorAgent: 'antigravity',
          coordinatorGeneration: 2,
          coordinatorPinned: false,
          coordinatorFailover: {
            state: 'successor_start_failed',
            generation: 2,
            coordinatorAgent: 'antigravity',
            hopIndex: 1,
            pinned: false,
            reasonCode: 'successor_start_failed',
            resendCount: 2,
            message: '接替者没有启动：antigravity 补发 2 次后头一轮仍未启动，可点击「补发交接提示词」重试',
            availableEngines: ['claude', 'antigravity'],
          },
          tasks: [{ id: 't173', title: '[#173] T12', status: 'in_progress', ticketKey: '173' }],
          workers: [],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
      ],
    }),
  )

  actions.setWorkRouteFilter('orchestration')
  const tree = renderApp(store, actions)

  const banner = findByTestId(tree, 'wr-run-failover-banner-run-t12-stuck')
  assert.ok(banner, 'must render successor_start_failed banner')
  assert.equal(banner!.props['data-failover-state'], 'successor_start_failed')
  assert.ok(textOfVNode(banner).includes('接替者没有启动'))

  const resendBtn = findByTestId(tree, 'wr-coord-resend-handoff-run-t12-stuck')
  assert.ok(resendBtn, 'must render 补发交接提示词 button')
  assert.equal(textOfVNode(resendBtn), '补发交接提示词')

  triggerEvent(resendBtn, 'onClick')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(steerCalls.length, 1)
  assert.equal(steerCalls[0]?.kind, 'resend_coordinator_handoff')
  assert.equal(steerCalls[0]?.runId, 'run-t12-stuck')
})



