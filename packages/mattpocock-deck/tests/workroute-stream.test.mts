import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  buildUnifiedWorkRouteStream,
  countActiveOrchestrationRuns,
  isPendingCoordinatorRun,
  isSettledHistoryRun,
  type UnifiedTicketItem,
} from '../src/panel/features/workroute/unified-stream.ts'

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel')

let bundleDir: string | null = null
let panelBundlePromise: Promise<{
  WorkRouteView: React.ComponentType<any>
  WorkRouteFeature: React.ComponentType<any>
  OrchestrationConsole: React.ComponentType<any>
  createClientStore: (opts?: any) => any
}> | null = null

async function loadWorkRoutePanel() {
  if (!panelBundlePromise) {
    panelBundlePromise = (async () => {
      bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-wr-stream-'))
      const entry = path.join(bundleDir, 'entry.ts')
      const outfile = path.join(bundleDir, 'bundle.mjs')
      await fs.writeFile(
        entry,
        [
          `export { WorkRouteView } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/WorkRouteView.tsx'))};`,
          `export { WorkRouteFeature } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/index.tsx'))};`,
          `export { OrchestrationConsole } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/OrchestrationConsole.tsx'))};`,
          `export { createClientStore } from ${JSON.stringify(path.join(PANEL_ROOT, 'state/store.ts'))};`,
        ].join('\n'),
        'utf8',
      )
      const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'))
      const reactExternals = {
        name: 'react-externals',
        setup(pluginBuild: any): void {
          pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({
            path: requireOfPackage.resolve(args.path),
            external: true,
          }))
        },
      }
      await build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        jsx: 'automatic',
        plugins: [reactExternals],
      })
      return import(pathToFileURL(outfile).href)
    })()
  }
  return panelBundlePromise
}

after(async () => {
  if (bundleDir) await fs.rm(bundleDir, { recursive: true, force: true }).catch(() => {})
})

function makeTicket(overrides: Record<string, unknown> = {}) {
  return {
    ticketKey: '10',
    state: 'working' as const,
    presence: 'live' as const,
    live: true,
    lastActivityAt: 1_700_000_000_000,
    title: 'Sample ticket',
    workspaceIds: ['ws-focus'],
    terminalIds: ['term-10'],
    sessionLabels: ['claude'],
    sources: ['agent-list'],
    correlated: true,
    ...overrides,
  }
}

function makeWorkRouteSnapshot(tickets: any[], workspaceId = 'ws-focus') {
  return {
    at: 1_700_000_000_000,
    workspaceId,
    workspaceName: 'repo',
    rootKey: 'rk',
    liveStatusAvailable: true,
    tickets,
    counts: { blocked: 0, waiting: 0, working: tickets.length, done: 0, stale: 0, activeSessions: tickets.length, idleTerminals: 0 },
    idleTerminals: [],
  }
}

describe('FS-19 unified-stream pure merger, 4-tier ranking, deduplication & filters', () => {
  test('merges same-ticket WorkRoute row + active orchestration Worker into single UnifiedTicketItem with high-severity union', () => {
    const workRoute = makeWorkRouteSnapshot([
      makeTicket({ ticketKey: '#42', state: 'working', lastActivityAt: 1000 }),
      makeTicket({ ticketKey: '99', state: 'stale', presence: 'exited', live: false, lastActivityAt: 500 }),
    ])
    const orchestration = {
      at: 2000,
      available: true,
      totalActiveWorkers: 2,
      totalPendingGates: 0,
      tarDetected: false,
      runs: [
        {
          runId: 'run-1',
          objective: 'Wave 3',
          updatedAt: new Date(2000).toISOString(),
          coordinatorChatRef: 'chat_c1',
          coordinatorWorkspaceId: 'ws-focus',
          tasks: [],
          gates: [],
          workers: [
            {
              dispatchId: 'd-42',
              taskId: 't-42',
              taskTitle: 'Implement #42',
              ticketKey: '42',
              runId: 'run-1',
              state: 'failed',
              liveness: 'exited',
              terminalState: 'retained',
              isChatWorker: true,
            },
            {
              dispatchId: 'd-99',
              taskId: 't-99',
              taskTitle: 'Revived #99',
              ticketKey: '#99',
              runId: 'run-1',
              state: 'working',
              liveness: 'live',
              terminalState: 'active',
              isChatWorker: true,
            },
          ],
          counts: { totalTasks: 2, completedTasks: 0, failedTasks: 1, activeWorkers: 1, pendingGates: 0 },
        },
      ],
    }

    const res = buildUnifiedWorkRouteStream({ workRoute, orchestration, filter: 'all' })
    const ticketItems = res.primaryItems.filter((i): i is UnifiedTicketItem => i.kind === 'ticket')
    const standaloneWorkers = res.primaryItems.filter((i) => i.kind === 'worker')

    assert.equal(standaloneWorkers.length, 0, 'workers sharing normalized ticketKey must not emit duplicate standalone cards')
    assert.equal(ticketItems.length, 2, 'both #42 and #99 merged into single ticket cards')
    assert.equal(res.historyItems.length, 0, 'stale #99 elevated to active by live worker must not duplicate into history')

    const item42 = ticketItems.find((t) => t.normalizedTicketKey === '42')!
    assert.equal(item42.rank, 4, 'working ticket + failed unreleased worker takes high-severity union (rank 4 blocked)')
    assert.equal(item42.effectiveState, 'blocked')
    assert.equal(item42.mergedWorker?.dispatchId, 'd-42')
    assert.equal(item42.isOrchestration, true)
    assert.equal(item42.isAttention, true)

    const item99 = ticketItems.find((t) => t.normalizedTicketKey === '99')!
    assert.equal(item99.rank, 2, 'stale ticket + live working worker elevates to rank 2 working')
    assert.equal(item99.effectiveState, 'working')
    assert.equal(item99.mergedWorker?.dispatchId, 'd-99')
  })

  test('enforces deterministic 4-tier sort: rank(desc) -> isInFocusedWorkspace(desc) -> lastActivityAt(desc) -> id(asc)', () => {
    const workRoute = makeWorkRouteSnapshot([
      makeTicket({ ticketKey: '20', state: 'working', workspaceIds: ['ws-other'], lastActivityAt: 9000 }),
      makeTicket({ ticketKey: '21', state: 'working', workspaceIds: ['ws-focus'], lastActivityAt: 5000 }),
      makeTicket({ ticketKey: '22', state: 'working', workspaceIds: ['ws-focus'], lastActivityAt: 5000 }),
      makeTicket({ ticketKey: '30', state: 'waiting', workspaceIds: ['ws-focus'], lastActivityAt: 1000 }),
      makeTicket({ ticketKey: '40', state: 'blocked', workspaceIds: ['ws-other'], lastActivityAt: 1000 }),
      makeTicket({ ticketKey: '50', state: 'done', presence: 'exited', live: false, workspaceIds: ['ws-focus'], lastActivityAt: 4000 }),
      makeTicket({ ticketKey: '60', state: 'stale', presence: 'exited', live: false, workspaceIds: ['ws-focus'], lastActivityAt: 3000 }),
    ], 'ws-focus')

    const orchestration = {
      at: 6000,
      available: true,
      totalActiveWorkers: 1,
      totalPendingGates: 1,
      tarDetected: false,
      runs: [
        {
          runId: 'run-active',
          objective: 'Active Orchestration',
          updatedAt: new Date(7000).toISOString(),
          coordinatorWorkspaceId: 'ws-focus',
          tasks: [{ id: 't1', title: 'Gate task', status: 'in_progress', ticketKey: '77' }],
          gates: [
            { id: 'g-1', taskId: 't1', runId: 'run-active', status: 'pending', question: 'Ship wave?', options: ['Approve', 'Hold'] },
          ],
          workers: [
            {
              dispatchId: 'd-solo',
              taskId: 't2',
              taskTitle: 'Solo waiting worker',
              runId: 'run-active',
              state: 'working',
              liveness: 'live',
              terminalState: 'active',
              isChatWorker: true,
              waitingOnHuman: 'waiting',
              workspace: 'ws-other',
            },
          ],
          counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
        },
        {
          runId: 'run-settled',
          objective: 'Finished Run',
          updatedAt: new Date(2000).toISOString(),
          tasks: [{ id: 'ts1', title: 'Done', status: 'completed' }],
          gates: [],
          workers: [
            {
              dispatchId: 'd-old',
              taskId: 'ts1',
              runId: 'run-settled',
              state: 'succeeded',
              liveness: 'exited',
              terminalState: 'released',
              isChatWorker: true,
            },
          ],
          counts: { totalTasks: 1, completedTasks: 1, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
      ],
    }

    const res = buildUnifiedWorkRouteStream({ workRoute, orchestration, filter: 'all' })
    const primaryIds = res.primaryItems.map((i) => i.id)

    // Tier 1 (rank 5): gate:run-active:g-1
    // Tier 2 (rank 4): ticket:40 (blocked)
    // Tier 2 (rank 3): ticket:30 (waiting, focused) -> worker:d-solo (waitingOnHuman, focused via coordinatorWorkspaceId with higher lastActivityAt!)
    // Wait: d-solo has coordinatorWorkspaceId === ws-focus so it's focused with lastActivityAt 7000 > ticket:30's 1000
    assert.equal(primaryIds[0], 'gate:run-active:g-1', 'Tier 1 pending gate always ranks first')
    assert.equal(primaryIds[1], 'ticket:40', 'Tier 2 blocked (rank 4) ranks before waiting (rank 3)')
    assert.equal(primaryIds[2], 'worker:d-solo', 'Tier 2 waiting worker with newer lastActivityAt ranks ahead of older waiting ticket')
    assert.equal(primaryIds[3], 'ticket:30')

    // Tier 3 (rank 2): focused run-active (7000) -> focused ticket:21 (5000, id asc) -> focused ticket:22 (5000, id asc) -> unfocused ticket:20 (9000)
    assert.deepEqual(primaryIds.slice(4), ['run:run-active', 'ticket:21', 'ticket:22', 'ticket:20'])

    // Tier 4 active done: ticket:50 (1 <= 3 so not collapsed)
    assert.deepEqual(res.doneItems.map((i) => i.id), ['ticket:50'])
    assert.equal(res.collapseDone, false)

    // Tier 4 history: stale ticket:60 + settled run-settled merged
    assert.deepEqual(res.historyItems.map((i) => i.id), ['ticket:60', 'history-run:run-settled'])
  })

  test('folds done items only when Tier 1-3 is non-empty and done > 3', () => {
    const fourDone = ['1', '2', '3', '4'].map((k) => makeTicket({ ticketKey: k, state: 'done', presence: 'exited', live: false }))

    // Only done items (Tier 1-3 empty) -> do NOT collapse
    const onlyDone = buildUnifiedWorkRouteStream({
      workRoute: makeWorkRouteSnapshot(fourDone),
      orchestration: null,
      filter: 'all',
    })
    assert.equal(onlyDone.collapseDone, false)
    assert.equal(onlyDone.doneItems.length, 4)

    // 1 working + 4 done -> collapseDone === true
    const withActive = buildUnifiedWorkRouteStream({
      workRoute: makeWorkRouteSnapshot([makeTicket({ ticketKey: '99', state: 'working' }), ...fourDone]),
      orchestration: null,
      filter: 'all',
    })
    assert.equal(withActive.collapseDone, true)
    assert.equal(withActive.doneItems.length, 4)
  })

  test('filters cleanly across all | attention | orchestration segments', () => {
    const workRoute = makeWorkRouteSnapshot([
      makeTicket({ ticketKey: '1', state: 'blocked' }),
      makeTicket({ ticketKey: '2', state: 'working' }),
      makeTicket({ ticketKey: '3', state: 'stale', presence: 'exited', live: false }),
    ])
    const orchestration = {
      at: 5000,
      available: true,
      totalActiveWorkers: 1,
      totalPendingGates: 1,
      tarDetected: false,
      runs: [
        {
          runId: 'pending-coordinator:chat_xyz',
          objective: 'Starting coordinator',
          tasks: [],
          gates: [],
          workers: [],
          counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
        {
          runId: 'run-2',
          objective: 'Wave run',
          tasks: [],
          gates: [{ id: 'g-2', taskId: 't1', runId: 'run-2', status: 'pending', question: 'Merge?' }],
          workers: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 1 },
        },
      ],
    }

    assert.equal(isPendingCoordinatorRun(orchestration.runs[0] as any), true)
    assert.equal(isSettledHistoryRun(orchestration.runs[0] as any), false)
    assert.equal(countActiveOrchestrationRuns(orchestration as any), 2)

    const attention = buildUnifiedWorkRouteStream({ workRoute, orchestration, filter: 'attention' })
    assert.deepEqual(attention.primaryItems.map((i) => i.id), ['gate:run-2:g-2', 'ticket:1'])
    assert.equal(attention.historyItems.length, 0)
    assert.equal(attention.urgency.totalAttention, 2)

    const orchOnly = buildUnifiedWorkRouteStream({ workRoute, orchestration, filter: 'orchestration' })
    assert.deepEqual(
      orchOnly.primaryItems.map((i) => i.id),
      ['gate:run-2:g-2', 'run:pending-coordinator:chat_xyz', 'run:run-2'],
    )
  })
})

describe('FS-14 / FS-19 / FS-22 WorkRouteView SSR, empty-state branching, accordions & CSS contract', () => {
  test('renders 28px toolbar without subtabs or C6 summary cards, natural Chinese copy, and Gate card with right-aligned more menu', async () => {
    const { WorkRouteView } = await loadWorkRoutePanel()
    const htmlZh = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([
          makeTicket({
            ticketKey: '41',
            state: 'blocked',
            presence: 'live',
            sessionLabels: ['claude'],
            linkedPR: { kind: 'pr', label: 'PR #88', url: 'https://github.com/org/repo/pull/88' },
          }),
          makeTicket({
            ticketKey: '42',
            state: 'working',
            presence: 'worktree-only',
            live: false,
            sessionLabels: [],
          }),
        ]),
        orchestration: {
          at: 1_700_000_000_000,
          available: true,
          totalActiveWorkers: 0,
          totalPendingGates: 1,
          tarDetected: false,
          runs: [
            {
              runId: 'run-1',
              objective: 'Flow 5 Wave',
              coordinatorWorkspaceId: 'ws-coord-1',
              coordinatorChatRef: 'chat_c1',
              tasks: [{ id: 't1', title: 'Gate task', status: 'in_progress', ticketKey: '90' }],
              gates: [
                {
                  id: 'g-1',
                  taskId: 't1',
                  runId: 'run-1',
                  status: 'pending',
                  question: '是否合并波次 3？',
                  options: ['合并', '暂缓'],
                },
              ],
              workers: [],
              counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 1 },
            },
          ],
        },
        locale: 'zh',
        onRefresh: () => {},
        onOpenChecks: () => {},
        onOpenCoordinatorWorkspace: () => {},
        onSteerOrchestration: async () => true,
      }),
    )

    // No subtabs & no C6 summary/counts
    assert.ok(!htmlZh.includes('workroute-subtabs'))
    assert.ok(!htmlZh.includes('ms-wr-summary'))
    assert.ok(!htmlZh.includes('ms-wr-counts'))
    assert.ok(!htmlZh.includes('is-primary ms-wr-btn'), 'zero solid primary buttons inside cards')

    // 28px toolbar filters
    assert.ok(htmlZh.includes('data-testid="workroute-toolbar"'))
    assert.ok(htmlZh.includes('data-testid="workroute-filter-all"'))
    assert.ok(htmlZh.includes('data-testid="workroute-filter-attention"'))
    assert.ok(htmlZh.includes('data-testid="workroute-filter-orchestration"'))
    assert.ok(htmlZh.includes('data-testid="workroute-filter-attention-count">2<'))

    // Tier 1 Gate card top-positioned with options, custom verdict, coordinator workspace & CardMoreMenu
    assert.ok(htmlZh.includes('data-testid="orch-gate-g-1"'))
    assert.ok(htmlZh.includes('data-testid="orch-gate-opt-g-1-0"'))
    assert.ok(htmlZh.includes('data-testid="orch-gate-opt-g-1-1"'))
    assert.ok(htmlZh.includes('data-testid="orch-gate-more-g-1"'))
    assert.ok(htmlZh.includes('data-testid="orch-gate-custom-g-1"'))
    assert.ok(htmlZh.includes('data-testid="orch-gate-open-coord-g-1"'))
    assert.ok(htmlZh.indexOf('data-testid="orch-gate-g-1"') < htmlZh.indexOf('data-testid="wr-row-41"'))

    // Natural Chinese copy (clean of 存活 / live · active / worktree-only / 仅 worktree in visible text)
    const visibleTextZh = htmlZh.replace(/<[^>]+>/g, ' ')
    assert.ok(!visibleTextZh.includes('存活'))
    assert.ok(!visibleTextZh.includes('live · active'))
    assert.ok(!visibleTextZh.includes('worktree-only'))
    assert.ok(!visibleTextZh.includes('仅 worktree'))
    assert.ok(visibleTextZh.includes('终端进行中'))
    assert.ok(visibleTextZh.includes('工作树已就绪'))

    // Reference / Orca Checks in CardMoreMenu
    assert.ok(htmlZh.includes('data-testid="wr-pr-badge-41"'))
    assert.ok(htmlZh.includes('PR #88'))
    assert.ok(htmlZh.includes('data-testid="wr-open-checks-41"'))
    assert.ok(htmlZh.includes('Orca Checks'))

    // English toolbar labels fit 320px: All | Attention | Runs
    const htmlEn = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([]),
        orchestration: null,
        locale: 'en',
        onRefresh: () => {},
      }),
    )
    assert.ok(htmlEn.includes('>All<'))
    assert.ok(htmlEn.includes('>Attention<'))
    assert.ok(htmlEn.includes('>Runs<'))

    // Verify workroute.css implements 微调 4 (Gate ··· margin-left: auto) and 0 nested scroll for worker-read
    const css = await fs.readFile(path.join(PANEL_ROOT, 'styles/workroute.css'), 'utf8')
    assert.ok(css.includes('.ms-wr-gate-card .ms-wr-actions .ms-more-menu'), 'workroute.css aligns Gate more menu')
    assert.ok(css.includes('margin-left: auto;'))
    assert.ok(css.includes('overflow: visible;') && css.includes('max-height: none;'), 'worker-read forbids inner scrollbox')
  })

  test('smart empty state branches by boardOpenCount (>0 -> board dispatch, ===0 -> new demand) and orchestration empty omits V2', async () => {
    const { WorkRouteView } = await loadWorkRoutePanel()

    const htmlHasOpen = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([]),
        orchestration: null,
        locale: 'zh',
        boardOpenCount: 5,
        onGoBoardDispatch: () => {},
        onStartNewDemand: () => {},
      }),
    )
    assert.ok(htmlHasOpen.includes('data-empty-branch="board-dispatch"'))
    assert.ok(htmlHasOpen.includes('去看板派发'))
    assert.ok(!htmlHasOpen.includes('发起新需求'))

    const htmlZeroOpen = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([]),
        orchestration: null,
        locale: 'zh',
        boardOpenCount: 0,
        onGoBoardDispatch: () => {},
        onStartNewDemand: () => {},
      }),
    )
    assert.ok(htmlZeroOpen.includes('data-empty-branch="new-demand"'))
    assert.ok(htmlZeroOpen.includes('发起新需求'))
    assert.ok(!htmlZeroOpen.includes('去看板派发'))

    const htmlOrchEmpty = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([]),
        orchestration: { at: Date.now(), available: true, runs: [], totalActiveWorkers: 0, totalPendingGates: 0, tarDetected: false },
        locale: 'zh',
        filter: 'orchestration',
        onGoMap: () => {},
      }),
    )
    assert.ok(htmlOrchEmpty.includes('data-testid="orch-empty"'))
    assert.ok(htmlOrchEmpty.includes('去地图编排'))
    assert.ok(!htmlOrchEmpty.includes('V2'), 'orchestration empty state must strip V2')
  })

  test('W-27 independent errors do not mask each other, and orchestration.available === false only surfaces on orchestration intent', async () => {
    const { WorkRouteView } = await loadWorkRoutePanel()

    // 1. orchestration.available === false on filter='all' without orchestration intent -> silent!
    const silentHtml = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([makeTicket({ ticketKey: '12', state: 'working' })]),
        orchestration: {
          at: Date.now(),
          available: false,
          runs: [],
          totalActiveWorkers: 0,
          totalPendingGates: 0,
          tarDetected: false,
          detail: 'orca orchestration status ENOENT',
        },
        locale: 'zh',
        filter: 'all',
      }),
    )
    assert.ok(silentHtml.includes('data-testid="wr-row-12"'))
    assert.ok(!silentHtml.includes('data-testid="orch-unavailable"'), 'must stay silent on all filter without orchestration intent')

    // 2. orchestration.available === false on filter='orchestration' -> natural Chinese warning, zero internal API names
    const orchHtml = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([makeTicket({ ticketKey: '12', state: 'working' })]),
        orchestration: {
          at: Date.now(),
          available: false,
          runs: [],
          totalActiveWorkers: 0,
          totalPendingGates: 0,
          tarDetected: false,
          detail: 'deck.orchestration.snapshot failed: ENOENT',
        },
        locale: 'zh',
        filter: 'orchestration',
      }),
    )
    assert.ok(orchHtml.includes('data-testid="orch-unavailable"'))
    assert.ok(orchHtml.includes('编排状态暂不可用'))
    assert.ok(!orchHtml.includes('ENOENT') && !orchHtml.includes('deck.orchestration'), 'no internal API names in visible text')

    // 3. W-27: workroute loadError still renders orchestration run; orchLoadError still renders workroute ticket
    const bothErrorsHtml = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: makeWorkRouteSnapshot([makeTicket({ ticketKey: '12', state: 'working' })]),
        orchestration: {
          at: Date.now(),
          available: true,
          totalActiveWorkers: 0,
          totalPendingGates: 0,
          tarDetected: false,
          runs: [
            {
              runId: 'pending-coordinator:chat_1',
              objective: 'Visible despite workroute error',
              tasks: [],
              gates: [],
              workers: [],
              counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
            },
          ],
        },
        loadError: 'workroute error',
        orchLoadError: 'orch error',
        locale: 'zh',
        filter: 'all',
      }),
    )
    assert.ok(bothErrorsHtml.includes('data-testid="workroute-error"'))
    assert.ok(bothErrorsHtml.includes('data-testid="orch-error"'))
    assert.ok(bothErrorsHtml.includes('data-testid="wr-row-12"'))
    assert.ok(bothErrorsHtml.includes('data-testid="orch-run-pending-coordinator:chat_1"'))
  })

  test('worker-read shows latest 8 messages with +8 pagination button, and confirm-stop renders Callout danger alertdialog', async () => {
    const { WorkRouteView } = await loadWorkRoutePanel()
    const twelveMessages = Array.from({ length: 12 }, (_, idx) => ({
      id: `m-${idx + 1}`,
      role: idx % 2 === 0 ? 'assistant' : 'tool',
      text: `Output line ${idx + 1}`,
    }))
    const orch = {
      at: Date.now(),
      available: true,
      totalActiveWorkers: 1,
      totalPendingGates: 0,
      tarDetected: false,
      runs: [
        {
          runId: 'run-1',
          objective: 'Wave',
          tasks: [],
          gates: [],
          workers: [
            {
              dispatchId: 'd-1',
              taskId: 't-1',
              taskTitle: 'Worker 1',
              runId: 'run-1',
              state: 'working',
              liveness: 'live',
              terminalState: 'active',
              isChatWorker: true,
            },
          ],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 0 },
        },
      ],
    }

    const readHtml = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: null,
        orchestration: orch,
        locale: 'zh',
        initialAccordion: { kind: 'worker-read', dispatchId: 'd-1', visibleCount: 8 },
        initialWorkerReads: {
          'd-1': { ok: true, dispatchId: 'd-1', provider: 'claude', messages: twelveMessages, nextCursor: null },
        },
        onWorkerRead: async () => null,
      }),
    )
    assert.ok(readHtml.includes('data-testid="orch-read-drawer"'))
    assert.ok(readHtml.includes('data-testid="orch-read-more-d-1"'))
    assert.ok(readHtml.includes('加载更早（+8）'))
    // Latest 8 messages (m-5..m-12) rendered; earlier m-1..m-4 hidden until paginated
    assert.ok(!readHtml.includes('data-testid="orch-read-msg-m-4"'))
    assert.ok(readHtml.includes('data-testid="orch-read-msg-m-5"'))
    assert.ok(readHtml.includes('data-testid="orch-read-msg-m-12"'))

    const stopHtml = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: null,
        orchestration: orch,
        locale: 'zh',
        initialAccordion: { kind: 'confirm-stop', dispatchId: 'd-1' },
        onWorkerStop: async () => true,
      }),
    )
    assert.ok(stopHtml.includes('data-testid="orch-confirm-stop-d-1"'))
    assert.ok(stopHtml.includes('role="alertdialog"'))
    assert.ok(stopHtml.includes('ms-callout is-danger'))
    assert.ok(!stopHtml.includes('data-testid="orch-read-drawer"'), 'mutually exclusive accordion renders only one open panel at a time')
  })

  test('WorkRouteFeature reads store.view.orchestration, workRouteFilter & board openCount directly without legacy global hacks', async () => {
    const { WorkRouteFeature, createClientStore } = await loadWorkRoutePanel()
    const store = createClientStore({ initialTab: 'workroute', initialWorkRouteFilter: 'all' })
    store.setActiveWorkspace('/repo', 'follow', 1)
    store.applySnapshotRead('/repo', {
      cwd: '/repo',
      rev: 1,
      backendId: 'github',
      snapshot: {
        issues: [{ id: '1', key: '1', title: 'Open issue', state: 'open', labels: [] }],
        maps: [],
      },
    })
    store.setWorkRoute(makeWorkRouteSnapshot([]))
    store.setOrchestration({
      at: Date.now(),
      available: true,
      runs: [],
      totalActiveWorkers: 0,
      totalPendingGates: 0,
      tarDetected: false,
    })

    const html = renderToStaticMarkup(
      React.createElement(WorkRouteFeature, {
        store,
        rpc: { request: async () => ({ ok: false }), invoke: async () => ({}), dispose: () => {} },
        api: {},
        host: {},
        sync: {},
        locale: 'zh',
        tr: (k: string) => k,
        renderPrompt: () => '',
        activeCwd: '/repo',
        flashToast: () => {},
        deliverPrompt: async () => ({ ok: true, via: 'empty' }),
        navigateTab: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="workroute-toolbar"'))
    assert.ok(html.includes('data-empty-branch="board-dispatch"'), 'WorkRouteFeature passes board openCount > 0 to smart empty state')
    assert.ok(!html.includes('workroute-subtabs'))

    // Verify source files have zero legacy global hack references
    const indexSrc = await fs.readFile(path.join(PANEL_ROOT, 'features/workroute/index.tsx'), 'utf8')
    assert.ok(!indexSrc.includes('__msDeckPendingWorkRouteSubTab'))
    assert.ok(!indexSrc.includes('ms-deck:open-orchestration'))
    assert.ok(!indexSrc.includes('workroute-subtabs'))
  })
})
