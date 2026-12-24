/**
 * packages/flowdeck/tests/panel-workbench-u3.test.mts
 *
 * Acceptance tests for #147 [U3]:
 *   1. Subview return stack (B1 & B2): depth-3 cap replace + hint, cycle dedupe truncation,
 *      cached detail + background revalidate, ConfirmDispatch push/pop & busy lock, tab/workspace/intent clear.
 *   2. Card-style Ticket & Child-Ticket Wall (Board + Map V2 .fd-card-grid, zero .fd-wave-box / .mrow),
 *      FD-SC2 structured detail typography (6 elements, zero HTML injection), FD-SC3 recessed segbar,
 *      FD-SC6 separated loading skeleton / empty / error Callout, FD-SC8 single-line meta + max 2 anomaly pills.
 *   3. Zero-fake-state dispatch & NewDemand two-step serial (B3-B5): per-ticket busy, zero optimistic
 *      workroute/concurrency mutation, agentOverride passthrough, missing-draft guard, zero hardcoded '108',
 *      global DispatchBanner across Board/Map V2/TicketDetail, NewDemand create-fail / created-undispatched / retry.
 *   4. Preset unified RPC save/rollback & workspace re-read (B6), Board refresh busy & closed/archived orchestration guard (B7).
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
import { createEmptyLiveState, createFlowDeckStore, createPresetState, previewContextFromState } from '../src/panel/store.ts'
import { createPanelActions, FlowDeckApp } from '../src/panel/App.ts'
import { resolveSingleTicketDispatch } from '../src/panel/domain/routing-preview.ts'
import { FlowDeckRpcError } from '../src/panel/rpc/client.ts'

function renderApp(store: ReturnType<typeof createFlowDeckStore>, actions: ReturnType<typeof createPanelActions>) {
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

// ---------------------------------------------------------------------------
// 1. Subview Return Stack (B1 & B2)
// ---------------------------------------------------------------------------

test('U3-B1/B2: Detail stack enforces depth-3 replace+hint, cycle truncation, cache+revalidate, ConfirmDispatch push/pop, and clear rules', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  const detailCalls: string[] = []
  const confirmGate = deferred<{ ok: boolean; status: string }>()
  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      if (route === 'flowdeck.tickets.detail') {
        const key = String((payload as { key?: string })?.key || '')
        detailCalls.push(key)
        return {
          ok: true,
          data: {
            ticket: {
              key,
              title: `Ticket #${key}`,
              state: 'open',
              body: `Fetched body for #${key}`,
              blockedBy: [],
            },
          },
        }
      }
      return { ok: true, data: {} }
    },
    invoke: async (route: string) => {
      if (route === 'flowdeck.demand.dispatch') return confirmGate.promise
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // #A -> #B -> #C -> #D: hits cap 3, replaces top (#C -> #D) with hint
  actions.openTicketDetail('108', 'board')
  actions.openTicketDetail('109', 'board')
  actions.openTicketDetail('112', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(
    store.getState().ui.subviewStack.map((s) => (s.kind === 'ticket-detail' ? s.ticketKey : s.kind)),
    ['108', '109', '112'],
  )

  actions.openTicketDetail('113', 'board')
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(
    store.getState().ui.subviewStack.map((s) => (s.kind === 'ticket-detail' ? s.ticketKey : s.kind)),
    ['108', '109', '113'],
    '4th detail push must replace stack top at depth cap 3',
  )
  assert.equal(store.getState().ui.subview?.kind, 'ticket-detail')
  assert.ok(
    store.getState().ui.toasts.some((t) => t.message.includes('返回上级可回到上一张')),
    'replacing stack top at depth 3 must display back-navigation hint',
  )

  // #108 -> #109 -> #113 -> #108: cycle dedupe truncates stack back to [#108]
  actions.openTicketDetail('108', 'board')
  assert.deepEqual(
    store.getState().ui.subviewStack.map((s) => (s.kind === 'ticket-detail' ? s.ticketKey : s.kind)),
    ['108'],
    're-opening an existing ticket in stack must truncate to that entry',
  )
  // Cached detail renders immediately while background revalidation fires
  assert.equal(store.getState().ui.ticketDetail?.body, 'Fetched body for #108')
  assert.equal(store.getState().ui.ticketDetail?.loading, false)
  const callsBeforeBack = detailCalls.length

  // Push #109, then enter ConfirmDispatch from #109 -> stack = [detail(108), detail(109), confirm(109)]
  actions.openTicketDetail('109', 'board')
  actions.openConfirmDispatch('109')
  actions.setConfirmDraft({ agentOverride: 'codex' })
  assert.deepEqual(
    store.getState().ui.subviewStack.map((s) => s.kind),
    ['ticket-detail', 'ticket-detail', 'confirm-dispatch'],
  )

  // Cancel ConfirmDispatch -> pops back to #109 detail and discards draft
  actions.closeSubview()
  assert.deepEqual(
    store.getState().ui.subviewStack.map((s) => (s.kind === 'ticket-detail' ? s.ticketKey : s.kind)),
    ['108', '109'],
  )
  assert.equal(store.getState().ui.confirmDraft.agentOverride, '', 'cancel must discard confirmDraft')
  assert.equal(store.getState().ui.ticketDetail?.ticketKey, '109')
  assert.equal(store.getState().ui.ticketDetail?.body, 'Fetched body for #109', 'popping back must render cached detail immediately')
  assert.ok(detailCalls.length > callsBeforeBack, 'returning to cached detail must revalidate in background')

  // Submitting ConfirmDispatch locks back/cancel buttons until RPC resolves
  actions.openConfirmDispatch('109')
  actions.submitConfirmDispatch()
  let tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'subview-back-btn')?.props.disabled, true)
  assert.equal(findByTestId(tree, 'confirm-dispatch-cancel-btn')?.props.disabled, true)
  assert.equal(findByTestId(tree, 'confirm-dispatch-submit-btn')?.props.disabled, true)
  actions.closeSubview()
  assert.equal(store.getState().ui.subview?.kind, 'confirm-dispatch', 'closeSubview must be ignored while submitting')
  confirmGate.resolve({ ok: true, status: 'dispatched' })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.subview?.kind, 'ticket-detail', 'confirm success must pop back to originating detail view')

  // switchTab clears stack
  actions.switchTab('map-v2')
  assert.equal(store.getState().ui.subviewStack.length, 0)
  assert.equal(store.getState().ui.subview, null)

  // selectWorkspace clears stack
  actions.openTicketDetail('108', 'map-v2')
  assert.equal(store.getState().ui.subviewStack.length, 1)
  actions.selectWorkspace('/tmp/other-ws')
  assert.equal(store.getState().ui.subviewStack.length, 0)
  assert.equal(store.getState().ui.subview, null)

  // NavigationIntent clears stack
  actions.openTicketDetail('108', 'board')
  store.applyNavigationIntent({ id: 'nav-1', view: 'board', expiresAt: Date.now() + 10_000 })
  assert.equal(store.getState().ui.subviewStack.length, 0)
  assert.equal(store.getState().ui.subview, null)
})

// ---------------------------------------------------------------------------
// 2. Card-Style Wall, FD-SC2, FD-SC3, FD-SC6, FD-SC8
// ---------------------------------------------------------------------------

test('U3-UI: Board & Map V2 render independent .fd-card-grid cards (zero .fd-wave-box/.mrow), FD-SC3/SC6/SC8, and FD-SC2 safe markdown', () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  store.setSlice('ui', { activeTab: 'board', subviewStack: [], subview: null, dispatchBanner: null })
  const actions = createPanelActions(store, null)

  // Board: recessed segbar (FD-SC3) + responsive card grid + FD-SC8 single-line meta + max 2 anomaly pills
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'board-card-grid'))
  assert.ok(String(findByTestId(tree, 'board-card-grid')?.props.className).includes('fd-card-grid'))
  const boardFilterHtml = renderToHtml(findByTestId(tree, 'board-filter-bar'))
  assert.ok(boardFilterHtml.includes('fd-segbar'), 'Board filter must use recessed .fd-segbar (FD-SC3)')
  assert.ok(boardFilterHtml.includes('fd-seg-paren'), 'Board segbar must wrap counts for <340px paren stripping')
  assert.ok(boardFilterHtml.includes('待派'), 'Board segbar must include <300px compact 待派 label')
  assert.ok(findByTestId(tree, 'ticket-smart-meta-108'))
  assert.ok(String(findByTestId(tree, 'ticket-smart-meta-108')?.props.className).includes('fd-card-meta'))

  // Board loading skeleton (3 .fd-skeleton-card, FD-SC6)
  store.setSlice('board', { tickets: [], loading: true, error: null })
  tree = renderApp(store, actions)
  const skelGrid = findByTestId(tree, 'board-loading-skeleton')
  assert.ok(skelGrid)
  assert.equal(skelGrid!.props['aria-busy'], 'true')
  assert.equal(findAllVNodes(skelGrid!, (n) => String(n.props.className || '').includes('fd-skeleton-card')).length, 3)

  // Board error Callout separated from empty state (FD-SC6)
  store.setSlice('board', { tickets: [], loading: false, error: 'RPC timeout' })
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'board-error-callout'))
  assert.equal(findByTestId(tree, 'board-empty-state'), null)

  // Map V2: independent .fd-card inside .fd-card-grid, ZERO .fd-wave-box & ZERO .mrow, wrapping .fd-pills
  const mapStore = createFlowDeckStore(createPresetState('routing_normal'))
  const mapActions = createPanelActions(mapStore, null)
  mapActions.switchTab('map-v2')
  const mapTree = renderApp(mapStore, mapActions)
  const mapHtml = renderToHtml(mapTree)
  assert.equal(mapHtml.includes('fd-wave-box'), false, 'Map V2 must NOT wrap child cards in .fd-wave-box')
  assert.equal(mapHtml.includes('mrow'), false, 'Map V2 must NOT render flat .mrow list rows')
  assert.ok(mapHtml.includes('fd-wave-heading'), 'Multi-wave Map V2 must separate waves with lightweight .fd-wave-heading')
  assert.ok(mapHtml.includes('fd-card-grid'), 'Map V2 must render child tickets inside .fd-card-grid')
  assert.ok(findByTestId(mapTree, 'map-metrics-pills'))
  assert.ok(String(findByTestId(mapTree, 'map-metrics-pills')?.props.className).includes('fd-pills'))

  // FD-SC2: TicketDetailView structured markdown renders 6 elements & blocks HTML injection
  mapStore.setSlice('ui', {
    subviewStack: [{ kind: 'ticket-detail', ticketKey: '108', sourceTab: 'map-v2' }],
    ticketDetail: {
      ticketKey: '108',
      title: 'Structured Body Test',
      state: 'open',
      body: [
        '# 标题一',
        '## 标题二',
        '普通段落含 `inline_code` 与 [文档](https://example.com/doc) 及 <script>alert(1)</script>',
        '- 无序项一',
        '- 无序项二',
        '1. 有序项一',
        '```ts',
        'const x = 1 < 2',
        '```',
      ].join('\n'),
      labels: [],
      blockedBy: [],
      commentsCount: 0,
      loading: false,
      error: null,
      sourceTab: 'map-v2',
    },
  })
  const detailTree = renderApp(mapStore, mapActions)
  const docHtml = renderToHtml(findByTestId(detailTree, 'ticket-detail-body'))
  assert.ok(docHtml.includes('<h1>标题一</h1>'))
  assert.ok(docHtml.includes('<h2>标题二</h2>'))
  assert.ok(docHtml.includes('<code>inline_code</code>'))
  assert.ok(docHtml.includes('href="https://example.com/doc"'))
  assert.ok(docHtml.includes('<ul><li>无序项一</li><li>无序项二</li></ul>'))
  assert.ok(docHtml.includes('<ol><li>有序项一</li></ol>'))
  assert.ok(docHtml.includes('<pre><code>const x = 1 &lt; 2</code></pre>'))
  assert.equal(docHtml.includes('<script>'), false, 'raw HTML script tag must be escaped, never injected')
  assert.ok(docHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
})

// ---------------------------------------------------------------------------
// 3. Zero-Fake-State Dispatch & NewDemand Two-Step Serial (B3-B5)
// ---------------------------------------------------------------------------

test('U3-B3/B5: quickDispatch & submitConfirmDispatch do zero optimistic writes, pass agentOverride, guard missing draft, and mount DispatchBanner globally', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  const workrouteBefore = store.getState().workroute.tickets.length
  const claudeBefore = store.getState().routing.concurrency.claude!.working
  const dispatchGate = deferred<Record<string, unknown>>()
  const calls: Array<{ route: string; payload: unknown }> = []

  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      return { ok: true, data: {} }
    },
    invoke: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.demand.dispatch') {
        const req = payload as { bypassAutoFailover?: boolean } | undefined
        if (req?.bypassAutoFailover) return { ok: true, status: 'dispatched', executionPath: 'path_b' }
        return dispatchGate.promise
      }
      if (route === 'flowdeck.orchestration.snapshot') return { available: true, runs: [], pendingGates: [], fetchedAt: '' }
      if (route === 'flowdeck.workroute.snapshot') return { tickets: [], updatedAt: Date.now() }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // Start quickDispatch while on Map V2
  actions.switchTab('map-v2')
  actions.quickDispatch('108')
  // Duplicate click while busy must be ignored
  actions.quickDispatch('108')
  assert.equal(calls.filter((c) => c.route === 'flowdeck.demand.dispatch').length, 1, 'busy guard must prevent double dispatch')
  // Zero local optimistic mutation before RPC returns
  assert.equal(store.getState().workroute.tickets.length, workrouteBefore, 'must not inject workroute ticket before RPC returns')
  assert.equal(store.getState().routing.concurrency.claude!.working, claudeBefore, 'must not increment concurrency before RPC returns')

  // Resolve as dispatched (no session yet in snapshot) -> neutral accepted banner, stays on map-v2!
  dispatchGate.resolve({ ok: true, status: 'dispatched' })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().ui.activeTab, 'map-v2', 'Map V2 single-ticket dispatch must stay on Map V2')
  assert.ok(store.getState().ui.dispatchBanner?.title.includes('已受理'))
  assert.ok(store.getState().ui.dispatchBanner?.title.includes('等待会话出现'))

  // Global DispatchBanner is visible on Map V2, Board, AND TicketDetailView
  let tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'dispatch-banner-dispatched'))
  assert.ok(findByTestId(tree, 'dispatch-banner-view-workroute-btn'))
  actions.openTicketDetail('108', 'map-v2')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'dispatch-banner-dispatched'), 'DispatchBanner must be visible inside TicketDetailView')

  // submitConfirmDispatch routes through flowdeck.demand.dispatch with full overrides & bypassAutoFailover
  store.setSlice('routing', (prev) => ({
    ...prev,
    config: { ...prev.config, modules: { ...prev.config.modules, leanCoding: true } },
  }))
  actions.openConfirmDispatch('108')
  actions.setConfirmDraft({
    agentOverride: 'dsh',
    roleKey: 'builtin/architect',
    isolation: 'new-child',
    surface: 'chat',
    leanCodingLevel: 'lite',
  })
  actions.submitConfirmDispatch()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(
    calls.some((c) => c.route === 'flowdeck.deliver.send'),
    false,
    'submitConfirmDispatch must route through flowdeck.demand.dispatch, never raw flowdeck.deliver.send',
  )
  const confirmCall = calls
    .filter((c) => c.route === 'flowdeck.demand.dispatch')
    .find((c) => (c.payload as { bypassAutoFailover?: boolean })?.bypassAutoFailover === true)
  assert.ok(confirmCall, 'submitConfirmDispatch must invoke flowdeck.demand.dispatch with bypassAutoFailover: true')
  const confirmPayload = confirmCall!.payload as {
    objective?: string
    surface?: string
    workspaceIsolation?: string
    leanCodingLevel?: string
    bypassAutoFailover?: boolean
    tickets?: Array<{
      ticketKey?: string
      title?: string
      body?: string
      agent?: string
      roleKey?: string
      workspaceIsolation?: string
    }>
  }
  assert.equal(confirmPayload.bypassAutoFailover, true)
  assert.equal(confirmPayload.surface, 'chat')
  assert.equal(confirmPayload.workspaceIsolation, 'new-child')
  assert.equal(confirmPayload.leanCodingLevel, 'lite')
  assert.equal(confirmPayload.tickets?.[0]?.ticketKey, '108')
  assert.ok(confirmPayload.tickets?.[0]?.title, 'submitConfirmDispatch must always send ticket title')
  assert.equal(confirmPayload.tickets?.[0]?.agent, 'dsh', 'submitConfirmDispatch must forward draft.agentOverride')
  assert.equal(confirmPayload.tickets?.[0]?.roleKey, 'builtin/architect', 'submitConfirmDispatch must forward draft.roleKey')
  assert.equal(confirmPayload.tickets?.[0]?.workspaceIsolation, 'new-child', 'submitConfirmDispatch must forward draft.isolation')

  // submitConfirmDispatch with missing draft ticket must NOT fall back to tickets[0] and must NOT send RPC
  const dispatchCountBefore = calls.filter((c) => c.route === 'flowdeck.demand.dispatch').length
  store.setSlice('ui', {
    confirmDraft: {
      ticketKey: '99999',
      hopIndex: null,
      agentOverride: '',
      surface: 'auto',
      isolation: '',
      roleKey: '',
      leanCodingLevel: '',
    },
  })
  actions.submitConfirmDispatch()
  assert.equal(
    calls.filter((c) => c.route === 'flowdeck.demand.dispatch').length,
    dispatchCountBefore,
    'missing draft ticket must never send RPC or fall back to tickets[0]',
  )

  // All-cooled banner carries triggering ticketKey (never hardcoded '108')
  store.setSlice('routing', (prev) => ({
    ...prev,
    cooldowns: ['claude', 'antigravity', 'codex', 'dsh', 'opencode'].map((id) => ({
      key: `agent:${id}`,
      scope: 'agent' as const,
      agent: id,
      model: null,
      reasonKind: 'rate_limit_429' as const,
      source: 'manual' as const,
      expiresAt: Date.now() + 60_000,
      remainingMs: 60_000,
      message: 'cooled',
    })),
  }))
  actions.quickDispatch('112')
  assert.equal(store.getState().ui.dispatchBanner?.kind, 'all_cooled')
  assert.equal(store.getState().ui.dispatchBanner?.ticketKey, '112')
  tree = renderApp(store, actions)
  triggerEvent(findByTestId(tree, 'dispatch-banner-open-confirm-btn'), 'onClick')
  assert.equal(store.getState().ui.confirmDraft.ticketKey, '112', 'banner confirm CTA must open triggering ticket, never hardcoded 108')
})

test('U3-B3: quickDispatch maps requires_confirmation -> ConfirmDispatch and RPC timeout -> uncertain_halted + snapshot reread', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  let mode: 'confirm' | 'timeout' = 'confirm'
  let snapshotReads = 0

  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string) => {
      if (route === 'flowdeck.demand.dispatch') {
        if (mode === 'confirm') {
          return { ok: false, status: 'requires_confirmation', requiresConfirmation: true, message: '请确认工作区隔离' }
        }
        throw new FlowDeckRpcError('timeout', 'RPC timed out after 60000ms')
      }
      if (route === 'flowdeck.orchestration.snapshot' || route === 'flowdeck.workroute.snapshot') {
        snapshotReads += 1
        return { available: true, runs: [], pendingGates: [], tickets: [], fetchedAt: '' }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.quickDispatch('108')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.subview?.kind, 'confirm-dispatch')
  assert.equal(store.getState().ui.confirmDraft.ticketKey, '108')

  actions.closeSubview()
  mode = 'timeout'
  actions.quickDispatch('108')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().ui.dispatchBanner?.kind, 'uncertain')
  assert.ok(snapshotReads >= 1, 'timeout/uncertain must trigger runtime snapshot re-read')
})

test('U3-B4: NewDemand executes tickets.create -> demand.dispatch serially, never fabricates fake keys, and renders created_undispatched recovery banner', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  const initialBoardCount = store.getState().board.tickets.length
  let createShouldFail = true
  let dispatchShouldFail = true
  const calls: Array<{ route: string; payload: unknown }> = []

  const mockRpc = {
    isConnected: true,
    request: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.tickets.create') {
        if (createShouldFail) {
          return { ok: false, error: { code: 'network', message: 'GitHub 502 Bad Gateway' } }
        }
        return { ok: true, data: { key: '456', ticket: { key: '456', title: '真实工单' } } }
      }
      return { ok: true, data: {} }
    },
    invoke: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.demand.dispatch') {
        if (dispatchShouldFail) {
          return { ok: false, status: 'failed', message: 'Agent quota exceeded' }
        }
        return { ok: true, status: 'dispatched' }
      }
      return { available: true, runs: [], pendingGates: [], tickets: [], fetchedAt: '' }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.openNewDemand()
  actions.setDemandField('title', '真实建票需求')
  actions.setDemandField('body', '正文描述')

  // Case 1: tickets.create fails -> stays on form with inline error, preserves draft, never calls demand.dispatch
  actions.submitDemand()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().ui.subview?.kind, 'new-demand')
  assert.equal(store.getState().ui.demandForm.title, '真实建票需求')
  assert.equal(store.getState().ui.demandFormError, 'GitHub 502 Bad Gateway')
  assert.equal(calls.some((c) => c.route === 'flowdeck.demand.dispatch'), false)
  assert.equal(store.getState().board.tickets.length, initialBoardCount, 'must not insert fake board ticket')

  // Case 2: tickets.create returns #456, demand.dispatch fails -> persistent created_undispatched banner with Retry & View Ticket
  createShouldFail = false
  dispatchShouldFail = true
  actions.submitDemand()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().ui.subview, null)
  assert.equal(store.getState().ui.activeTab, 'board')
  assert.equal(store.getState().ui.dispatchBanner?.kind, 'created_undispatched')
  assert.equal(store.getState().ui.dispatchBanner?.ticketKey, '456')
  const tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'dispatch-banner-retry-dispatch-btn'))
  assert.ok(findByTestId(tree, 'dispatch-banner-view-ticket-btn'))

  // Case 3: Retry dispatch succeeds using real key #456
  dispatchShouldFail = false
  triggerEvent(findByTestId(tree, 'dispatch-banner-retry-dispatch-btn'), 'onClick')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().ui.dispatchBanner?.kind, 'dispatched')
  assert.equal(store.getState().ui.dispatchBanner?.ticketKey, '456')
  const lastDispatch = calls.filter((c) => c.route === 'flowdeck.demand.dispatch').pop()
  assert.equal(
    ((lastDispatch?.payload as { tickets?: Array<{ ticketKey: string }> })?.tickets?.[0])?.ticketKey,
    '456',
  )
})

test('U3-B3: launchMapCoordinator has no offline fake-run fallback when RPC is disconnected', () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  const runsBefore = store.getState().workroute.runs.length
  const actions = createPanelActions(store, null)
  actions.openMapOrchestration()
  actions.launchMapCoordinator()
  assert.equal(store.getState().workroute.runs.length, runsBefore, 'offline launchMapCoordinator must never inject fake runs')
  assert.equal(store.getState().ui.dispatchBanner?.tone, 'danger')
})

// ---------------------------------------------------------------------------
// 4. Preset Honest Save / Rollback / Workspace Re-read (B6) & B7 Guards
// ---------------------------------------------------------------------------

test('U3-B6: TopBar Preset saves via flowdeck.workspace.preset.set, rolls back + danger toast on failure, and re-reads on selectWorkspace', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('workspace', {
    path: '/tmp/ws-a',
    name: 'ws-a',
    preset: { agent: 'claude' },
    workspaces: [
      { id: 'a', name: 'ws-a', path: '/tmp/ws-a', branch: 'main', kind: 'folder', projectId: 'p1' },
      { id: 'b', name: 'ws-b', path: '/tmp/ws-b', branch: 'main', kind: 'folder', projectId: 'p2' },
    ],
  })

  let failNextSet = false
  const calls: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.workspace.preset.set') {
        if (failNextSet) {
          return { ok: false, cwd: '/tmp/ws-a', prefKey: 'k', preset: { agent: 'claude' }, deleted: false, error: 'disk readonly' }
        }
        const patch = (payload as { patch?: Record<string, unknown> })?.patch || {}
        return {
          ok: true,
          cwd: '/tmp/ws-a',
          prefKey: 'k',
          preset: { workspacePath: '/tmp/ws-a', agent: patch.agent ?? 'claude', updatedAt: Date.now() },
          deleted: false,
        }
      }
      if (route === 'flowdeck.workspace.preset.get') {
        const cwd = (payload as { cwd?: string })?.cwd
        if (cwd === '/tmp/ws-b') {
          return {
            ok: true,
            cwd,
            prefKey: 'k-b',
            preset: { workspacePath: '/tmp/ws-b', smartRouting: false, agent: 'codex', updatedAt: Date.now() },
          }
        }
      }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // Save succeeds
  actions.updateWorkspaceAgent('antigravity')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workspace.preset.agent, 'antigravity')
  assert.equal(calls[0]?.route, 'flowdeck.workspace.preset.set')

  // Save fails -> rolls back UI preset and pushes danger toast
  failNextSet = true
  actions.updateWorkspaceAgent('codex')
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().workspace.preset.agent, 'antigravity', 'failed preset save must roll back local preset')
  assert.ok(
    store.getState().ui.toasts.some((t) => t.tone === 'danger' && t.message.includes('disk readonly')),
    'failed preset save must push danger toast',
  )

  // selectWorkspace re-reads target workspace preset
  actions.selectWorkspace('/tmp/ws-b')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(store.getState().workspace.preset.agent, 'codex')
  assert.equal(store.getState().workspace.preset.smartRouting, false)
})

test('U3-B7: Closed-only or archived Map containers disable orchestration with explicit reason, and Board refresh shows busy state', async () => {
  const store = createFlowDeckStore(createEmptyLiveState())
  store.setSlice('workspace', { path: '/tmp/repo', name: 'repo' })
  store.setSlice('board', { tickets: [{ key: '1', title: 'Open', state: 'open', labels: [] }], loading: false, refreshing: false })
  store.setSlice('map', {
    containers: [
      { id: '136', key: '136', kind: 'map', title: '全关闭地图', state: 'open', labels: ['wayfinder:map'] },
      { id: '121', key: '121', kind: 'map', title: '已归档地图', state: 'closed', labels: ['wayfinder:map'] },
    ],
    archiveMode: 'active',
    selectedContainerId: '136',
    mapKey: '136',
    mapTitle: '全关闭地图',
    mapKind: 'map',
    mapState: 'open',
    tickets: [
      { key: '137', title: '子票1', state: 'closed', labels: [], wave: 1 },
      { key: '138', title: '子票2', state: 'closed', labels: [], wave: 1 },
    ],
  })

  const refreshGate = deferred<{ ok: true; data: Record<string, unknown> }>()
  let launchCalled = false
  const mockRpc = {
    isConnected: true,
    request: async (route: string) => {
      if (route === 'flowdeck.snapshot.refresh') return refreshGate.promise
      return { ok: true, data: {} }
    },
    invoke: async (route: string) => {
      if (route === 'flowdeck.orchestration.launch') launchCalled = true
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)

  // Board refresh busy state
  actions.refreshSnapshot()
  let tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'board-refresh-btn')?.props.disabled, true, 'board refresh button must be disabled while refreshing')
  assert.ok(textOfVNode(findByTestId(tree, 'board-refresh-btn')).includes('刷新中'))
  refreshGate.resolve({ ok: true, data: {} })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getState().board.refreshing, false)

  // All-closed open map disables orchestration CTA with reason and blocks launch
  actions.switchTab('map-v2')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'open-map-orch-btn')?.props.disabled, true)
  assert.ok(textOfVNode(findByTestId(tree, 'map-orch-disabled-reason')).includes('已关闭'))

  // MapOrchestrationView shows excluded closed count and disables launch
  actions.openMapOrchestration()
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'map-orch-excluded-closed')).includes('已排除 2 张已关闭子票'))
  assert.equal(findByTestId(tree, 'launch-coordinator-btn')?.props.disabled, true)
  actions.launchMapCoordinator()
  assert.equal(launchCalled, false, 'launchMapCoordinator must refuse when all tickets are closed')

  // Archived container with open ticket still disables orchestration CTA & blocks launch
  store.setSlice('map', {
    mapState: 'closed',
    tickets: [{ key: '140', title: '遗留开放票', state: 'open', labels: [], wave: 1 }],
  })
  actions.switchTab('map-v2')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'open-map-orch-btn')?.props.disabled, true)
  assert.ok(textOfVNode(findByTestId(tree, 'map-orch-disabled-reason')).includes('已归档'))
  actions.launchMapCoordinator()
  assert.equal(launchCalled, false, 'launchMapCoordinator must refuse on archived container')
})

test('W3-1: resolveSingleTicketDispatch & ConfirmDispatch honor track workspaceIsolation and enrich thin-row body from cache', async () => {
  const store = createFlowDeckStore(createPresetState('routing_normal'))
  store.setSlice('routing', (prev) => ({
    ...prev,
    config: {
      ...prev.config,
      dispatch: { ...prev.config.dispatch, workspaceIsolation: 'current' },
      routing: {
        ...prev.config.routing,
        tracks: {
          ...prev.config.routing.tracks,
          execution: { ...prev.config.routing.tracks.execution, workspaceIsolation: 'new-child' },
          balanced: { ...prev.config.routing.tracks.balanced, workspaceIsolation: 'current' },
          deep: { ...prev.config.routing.tracks.deep, workspaceIsolation: 'current' },
        },
      },
    },
  }))
  store.setSlice('workroute', { tickets: [] })
  store.setSlice('workspace', (prev) => ({
    ...prev,
    isGit: true,
    preset: { ...prev.preset, workspaceIsolation: undefined },
  }))

  const ctx = previewContextFromState(store.getState())
  const execTicket = { key: '184', title: 'Implement login fix', body: '', labels: ['wayfinder:impl'], state: 'open' }
  const balancedTicket = { key: '185', title: 'Research cache options', body: '', labels: ['wayfinder:research'], state: 'open' }
  const deepTicket = { key: '186', title: 'Diagnose deadlock architecture', body: '', labels: ['architecture'], state: 'open' }

  // No collision: execution -> new-child, balanced/deep -> current
  assert.equal(resolveSingleTicketDispatch(ctx, execTicket).isolation, 'new-child')
  assert.equal(resolveSingleTicketDispatch(ctx, execTicket).autoEscalateWT, false)
  assert.equal(resolveSingleTicketDispatch(ctx, balancedTicket).isolation, 'current')
  assert.equal(resolveSingleTicketDispatch(ctx, deepTicket).isolation, 'current')

  // Precedence: explicit override and workspace preset win over track isolation
  assert.equal(resolveSingleTicketDispatch(ctx, execTicket, { isolation: 'current' }).isolation, 'current')
  const presetCtx = { ...ctx, workspacePreset: { ...ctx.workspacePreset, workspaceIsolation: 'current' as const } }
  assert.equal(resolveSingleTicketDispatch(presetCtx, execTicket).isolation, 'current')

  // Thin board row + cached detail body/labels + untouched ConfirmDispatch isolation dropdown
  store.setSlice('board', { tickets: [execTicket] })
  store.setSlice('ui', (prev) => ({
    ...prev,
    ticketDetailCache: {
      '184': {
        ticketKey: '184',
        title: 'Implement login fix',
        state: 'open',
        body: 'Cached full specification for ticket 184.',
        labels: ['wayfinder:impl'],
        blockedBy: [],
        url: 'https://github.com/mm-zcx/Orca-plugin/issues/184',
        loading: false,
        error: null,
        sourceTab: 'board',
      },
    },
  }))

  const calls: Array<{ route: string; payload: unknown }> = []
  const mockRpc = {
    isConnected: true,
    request: async () => ({ ok: true, data: {} }),
    invoke: async (route: string, payload?: unknown) => {
      calls.push({ route, payload })
      if (route === 'flowdeck.demand.dispatch') return { ok: true, status: 'dispatched', executionPath: 'path_b' }
      if (route === 'flowdeck.orchestration.snapshot') return { available: true, runs: [], pendingGates: [], fetchedAt: '' }
      if (route === 'flowdeck.workroute.snapshot') return { tickets: [], updatedAt: Date.now() }
      return { ok: true }
    },
  } as unknown as Parameters<typeof createPanelActions>[1]

  const actions = createPanelActions(store, mockRpc)
  actions.openConfirmDispatch('184')
  const tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'confirm-isolation-select')?.props.value, 'new-child')

  actions.submitConfirmDispatch()
  await new Promise((r) => setTimeout(r, 20))
  const dispatchCall = calls.find((c) => c.route === 'flowdeck.demand.dispatch')
  assert.ok(dispatchCall)
  const payload = dispatchCall!.payload as {
    workspaceIsolation?: string
    bypassAutoFailover?: boolean
    tickets?: Array<{ title?: string; body?: string; labels?: string[]; workspaceIsolation?: string; url?: string }>
  }
  assert.equal(payload.bypassAutoFailover, true)
  assert.equal(payload.workspaceIsolation, undefined, 'untouched isolation must not clobber track workspaceIsolation')
  assert.equal(payload.tickets?.[0]?.workspaceIsolation, undefined)
  assert.equal(payload.tickets?.[0]?.title, 'Implement login fix')
  assert.equal(payload.tickets?.[0]?.body, 'Cached full specification for ticket 184.')
  assert.deepEqual(payload.tickets?.[0]?.labels, ['wayfinder:impl'])
  assert.equal(payload.tickets?.[0]?.url, 'https://github.com/mm-zcx/Orca-plugin/issues/184')
})
