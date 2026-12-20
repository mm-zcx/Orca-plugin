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
import type { OrcaRpcClient } from '../src/panel/rpc/OrcaRpcClient.ts'

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel')

let bundleDir: string | null = null
let componentsPromise: Promise<{
  WorkRouteView: React.ComponentType<any>
  OrchestrationConsole: React.ComponentType<any>
  countActiveOrchestrationRuns: (snapshot: any) => number
  MapOrchestrationSheet: React.ComponentType<any>
  DeliveryModal: React.ComponentType<any>
}> | null = null

async function loadV03Components() {
  if (!componentsPromise) {
    componentsPromise = (async () => {
      bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-v03-ssr-'))
      const entry = path.join(bundleDir, 'entry.ts')
      const outfile = path.join(bundleDir, 'bundle.mjs')
      await fs.writeFile(
        entry,
        [
          `export { WorkRouteView } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/WorkRouteView.tsx'))};`,
          `export { OrchestrationConsole, countActiveOrchestrationRuns } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/OrchestrationConsole.tsx'))};`,
          `export { MapOrchestrationSheet } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/map-v2/MapOrchestrationSheet.tsx'))};`,
          `export { DeliveryModal } from ${JSON.stringify(path.join(PANEL_ROOT, 'shell/delivery-modal.tsx'))};`,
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
  return componentsPromise
}

after(async () => {
  if (bundleDir) await fs.rm(bundleDir, { recursive: true, force: true }).catch(() => {})
})

const fakeRpc: OrcaRpcClient = {
  request: async () => ({ ok: false, error: { code: 'internal', message: 'unused' } }),
  invoke: async () => ({}) as never,
  dispose: () => {},
}

describe('v0.3 panel SSR: Chat-first WorkRoute, OrchestrationConsole, MapOrchestrationSheet & DeliveryModal', () => {
  test('WorkRouteView renders Chat badge, inline reply CTA, linkedPR + Orca Checks in more menu, and Resume CTA', async () => {
    const { WorkRouteView } = await loadV03Components()
    const html = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: {
          at: Date.now(),
          workspaceId: 'ws-1',
          workspaceName: 'repo',
          rootKey: 'rk',
          liveStatusAvailable: true,
          tickets: [
            {
              ticketKey: '42',
              state: 'working',
              presence: 'live',
              live: true,
              lastActivityAt: Date.now(),
              title: 'Chat session ticket with PR',
              workspaceIds: ['ws-1'],
              terminalIds: [],
              sessionLabels: ['Chat: claude'],
              sources: ['agent-list', 'worktree-ps'],
              correlated: true,
              sessionKind: 'chat',
              chatRef: 'chat_abcdef123456',
              chatTitle: 'Deck #42: Chat session ticket',
              linkedPR: { url: 'https://github.com/org/repo/pull/77', label: 'PR #77', state: 'open' },
            },
            {
              ticketKey: '43',
              state: 'working',
              presence: 'live',
              live: true,
              lastActivityAt: Date.now() - 1000,
              title: 'Pure Chat session ticket',
              workspaceIds: ['ws-1'],
              terminalIds: [],
              sessionLabels: ['claude'],
              sources: ['agent-list'],
              correlated: true,
              sessionKind: 'chat',
              chatRef: 'chat_pure123456',
              chatTitle: 'Deck #43: Pure Chat',
            },
            {
              ticketKey: '55',
              state: 'done',
              presence: 'exited',
              live: false,
              lastActivityAt: Date.now() - 5000,
              title: 'Resumable exited session',
              workspaceIds: ['ws-1'],
              terminalIds: [],
              sessionLabels: ['claude'],
              sources: ['ledger'],
              correlated: true,
              resumable: true,
            },
          ],
          counts: { blocked: 0, waiting: 0, working: 2, done: 1, stale: 0, activeSessions: 2, idleTerminals: 0 },
          idleTerminals: [],
        },
        locale: 'zh',
        onSendChat: async () => true,
        onOpenChecks: () => {},
        onResumeSession: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="wr-pr-badge-42"'))
    assert.ok(html.includes('PR #77'))
    assert.ok(html.includes('data-testid="wr-chat-reply-toggle-42"'))
    assert.ok(html.includes('data-testid="wr-open-checks-42"'))
    assert.ok(html.includes('Orca Checks'))
    assert.ok(html.includes('data-testid="wr-chat-badge-43"'))
    assert.ok(html.includes('data-testid="wr-resume-55"'))
  })

  test('OrchestrationConsole renders flat runs, workers, top-positioned pending gates, and steer actions without C6 summary', async () => {
    const { OrchestrationConsole } = await loadV03Components()
    const html = renderToStaticMarkup(
      React.createElement(OrchestrationConsole, {
        rpc: fakeRpc,
        locale: 'zh',
        snapshot: {
          at: Date.now(),
          available: true,
          totalActiveWorkers: 1,
          totalPendingGates: 1,
          tarDetected: false,
          runs: [
            {
              runId: 'run-1',
              objective: 'v0.3 Wave',
              coordinatorChatRef: 'chat_coord001',
              coordinatorWorkspaceId: 'ws-coord-1',
              coordinatorTitle: 'Deck 编排: v0.3 Wave',
              tasks: [
                { id: 't1', title: '#10 First', status: 'completed' },
                { id: 't2', title: '#11 Second', status: 'in_progress' },
              ],
              workers: [
                {
                  dispatchId: 'd-1',
                  taskId: 't2',
                  taskTitle: '#11 Second',
                  ticketKey: '11',
                  runId: 'run-1',
                  state: 'working',
                  liveness: 'live',
                  terminalState: 'active',
                  isChatWorker: true,
                  waitingOnHuman: 'none',
                },
              ],
              gates: [
                {
                  id: 'g-1',
                  taskId: 't2',
                  runId: 'run-1',
                  question: 'Approve schema migration',
                  options: ['Approve', 'Deny'],
                  status: 'pending',
                },
              ],
              counts: {
                totalTasks: 2,
                completedTasks: 1,
                failedTasks: 0,
                activeWorkers: 1,
                pendingGates: 1,
              },
            },
          ],
        },
        loading: false,
        onRefresh: () => {},
        flashToast: () => {},
      }),
    )
    assert.ok(!html.includes('ms-wr-summary'), 'C6 summary card removed')
    assert.ok(html.includes('data-testid="workroute-list"'))
    assert.ok(html.includes('data-testid="orch-gate-g-1"'))
    assert.ok(html.includes('Approve schema migration'))
    assert.ok(html.includes('data-testid="orch-run-run-1"'))
    assert.ok(html.includes('data-testid="orch-worker-d-1"'))
    assert.ok(html.includes('data-testid="orch-read-d-1"'))
    assert.ok(html.includes('data-testid="orch-stop-d-1"'))
    assert.ok(html.includes('1/2'))
    assert.ok(html.indexOf('data-testid="orch-gate-g-1"') < html.indexOf('data-testid="orch-run-run-1"'), 'pending gate is promoted to Tier 1 above run strip')
  })

  test('Fix-3 O4/O5 + FS-19: OrchestrationConsole surfaces pending coordinator placeholder and merges settled historical runs into workroute-history-section', async () => {
    const { OrchestrationConsole, countActiveOrchestrationRuns } = await loadV03Components()
    const snapshot = {
      at: Date.now(),
      available: true,
      totalActiveWorkers: 0,
      totalPendingGates: 0,
      tarDetected: false,
      runs: [
        {
          runId: 'pending-coordinator:chat_abc123',
          objective: '编排领队已启动：Ship Fix-3',
          coordinatorChatRef: 'chat_abc123',
          coordinatorTitle: '编排: Ship Fix-3',
          coordinatorState: 'working',
          tasks: [
            { id: 'pending-task-1', title: '[#37] 等待领队创建任务', status: 'pending', ticketKey: '37' },
          ],
          workers: [],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
        {
          runId: 'run-unreleased',
          objective: 'Needs release cleanup',
          tasks: [{ id: 'tu1', title: '[#20] Cleanup', status: 'completed', ticketKey: '20' }],
          workers: [
            {
              dispatchId: 'd-reclaim',
              taskId: 'tu1',
              taskTitle: '[#20] Cleanup',
              ticketKey: '20',
              runId: 'run-unreleased',
              state: 'succeeded',
              liveness: 'exited',
              terminalState: 'reclaimable',
              isChatWorker: true,
            },
          ],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 1, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
        {
          runId: 'run-old-1',
          objective: 'Historical finished run 1',
          tasks: [{ id: 'th1', title: '[#1] Old task', status: 'completed', ticketKey: '1' }],
          workers: [
            {
              dispatchId: 'd-old-1',
              taskId: 'th1',
              taskTitle: '[#1] Old task',
              ticketKey: '1',
              runId: 'run-old-1',
              state: 'succeeded',
              liveness: 'exited',
              terminalState: 'released',
              isChatWorker: true,
            },
          ],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 1, failedTasks: 0, activeWorkers: 0, pendingGates: 0 },
        },
        {
          runId: 'run-old-2',
          objective: 'Historical finished run 2',
          tasks: [{ id: 'th2', title: '[#2] Old task 2', status: 'failed', ticketKey: '2' }],
          workers: [
            {
              dispatchId: 'd-old-2',
              taskId: 'th2',
              taskTitle: '[#2] Old task 2',
              ticketKey: '2',
              runId: 'run-old-2',
              state: 'failed',
              liveness: 'exited',
              terminalState: 'released',
              isChatWorker: false,
            },
          ],
          gates: [],
          counts: { totalTasks: 1, completedTasks: 0, failedTasks: 1, activeWorkers: 0, pendingGates: 0 },
        },
      ],
    }

    // Default collapsed view: pending placeholder & unreleased run stay visible; 2 settled history runs are collapsed
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(OrchestrationConsole, {
        rpc: fakeRpc,
        locale: 'zh',
        snapshot,
        loading: false,
        onRefresh: () => {},
        flashToast: () => {},
      }),
    )
    assert.ok(collapsedHtml.includes('data-testid="orch-run-pending-coordinator:chat_abc123"'))
    assert.ok(collapsedHtml.includes('data-testid="orch-pending-pending-coordinator:chat_abc123"'))
    assert.ok(collapsedHtml.includes('领队启动中'))
    assert.ok(collapsedHtml.includes('data-testid="orch-run-run-unreleased"'), 'unreleased worker run must stay top-level')
    assert.ok(collapsedHtml.includes('data-testid="workroute-history-section"'))
    assert.ok(collapsedHtml.includes('data-testid="workroute-history-toggle"'))
    assert.ok(collapsedHtml.includes('历史与陈旧'))
    assert.ok(/class="ms-tab-count">2</.test(collapsedHtml), 'history count is a neutral badge')
    assert.equal(collapsedHtml.includes('data-testid="orch-run-run-old-1"'), false, 'settled historical run must be collapsed by default')
    assert.equal(collapsedHtml.includes('data-testid="orch-worker-d-old-1"'), false, 'released historical workers must not flood narrow pane')

    // Active run count excludes settled/archived historical runs (only pending placeholder + unreleased run = 2)
    assert.equal(countActiveOrchestrationRuns(snapshot), 2)
    assert.equal(
      countActiveOrchestrationRuns({
        ...snapshot,
        runs: snapshot.runs.filter((r) => r.runId.startsWith('run-old-')),
      }),
      0,
    )

    // Expanded history view reveals settled runs inside workroute-history-list
    const expandedHtml = renderToStaticMarkup(
      React.createElement(OrchestrationConsole, {
        rpc: fakeRpc,
        locale: 'zh',
        snapshot,
        loading: false,
        defaultShowHistory: true,
        onRefresh: () => {},
        flashToast: () => {},
      }),
    )
    assert.ok(expandedHtml.includes('data-testid="workroute-history-list"'))
    assert.ok(expandedHtml.includes('data-testid="orch-run-run-old-1"'))
    assert.ok(expandedHtml.includes('data-testid="orch-run-run-old-2"'))
  })

  test('MapOrchestrationSheet renders ticket DAG checkboxes, dependency annotations, and launch CTA', async () => {
    const { MapOrchestrationSheet } = await loadV03Components()
    const html = renderToStaticMarkup(
      React.createElement(MapOrchestrationSheet, {
        rpc: fakeRpc,
        activeCwd: '/repo',
        defaultObjective: 'Ship v0.3',
        tickets: [
          { ticketKey: '10', title: 'Base' },
          { ticketKey: '11', title: 'Follow-up', deps: ['10'] },
        ],
        locale: 'zh',
        onClose: () => {},
        onLaunched: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="map-orchestration-sheet"'))
    assert.ok(html.includes('data-testid="map-orch-launch-btn"'))
    assert.ok(html.includes('#10 Base'))
    assert.ok(html.includes('#11 Follow-up'))
    assert.ok(html.includes('← #10'))
  })

  test('DeliveryModal exposes v0.3 launchSurface selector (auto / chat / terminal)', async () => {
    const { DeliveryModal } = await loadV03Components()
    const html = renderToStaticMarkup(
      React.createElement(DeliveryModal, {
        rpc: fakeRpc,
        locale: 'zh',
        request: {
          text: 'Run task #9',
          title: 'Launch surface check',
          cwd: '/repo',
          ticketKey: '9',
        },
        onDone: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="orca-delivery-surface"'))
    assert.ok(html.includes('跟随 Orca 设置（自动）'))
  })
})
