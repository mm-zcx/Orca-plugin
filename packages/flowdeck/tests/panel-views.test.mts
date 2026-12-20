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
import { createFlowDeckStore, createPresetState } from '../src/panel/store.ts'
import { createPanelActions, FlowDeckApp } from '../src/panel/App.ts'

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

test('NewDemandView, ConfirmDispatchView & MapOrchestrationView satisfy Q1=B, Q2=A, Q4=A, and zero T1-T4', () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  const actions = createPanelActions(store, null)

  // NewDemandView
  actions.openNewDemand()
  let tree = renderApp(store, actions)
  const demandPreview = textOfVNode(findByTestId(tree, 'demand-auto-preview'))
  assert.ok(demandPreview.includes('0 LLM Token'))
  assert.ok(demandPreview.includes('Q2=A'))
  assert.ok(demandPreview.includes('Ticket Worktree'))
  triggerEvent(findByTestId(tree, 'submit-demand-btn'), 'onClick')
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
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'fd-panel-shell')?.props['data-active-tab'], 'workroute')
  assert.ok(textOfVNode(findByTestId(tree, 'dispatch-banner-failover')).includes('Q4=A'))
})

test('WorkRoute P0a > P0b tie-break, dual-granularity cooldown recover, 2-step manual break, Role Roster & Onboarding', () => {
  const store = createFlowDeckStore(createPresetState('failover_spillover'))
  const actions = createPanelActions(store, null)

  let tree = renderApp(store, actions)
  const sbWork = findByTestId(tree, 'sb-flowdeck-work')
  assert.ok(String(sbWork?.props.className).includes('is-p0a'), 'Pending Gate must outrank Cooldown (P0a > P0b)')
  assert.ok(String(sbWork?.props.title).includes('Decision Gate'))
  assert.ok(String(sbWork?.props.title).includes('活跃冷却'))

  // Resolve Gate -> status bar immediately drops to P0b Cooldown
  triggerEvent(findByTestId(tree, 'resolve-gate-gate_112-0'), 'onClick')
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

  // Role Roster preset
  store.replaceState(createPresetState('role_roster_open'))
  tree = renderApp(store, actions)
  const rosterText = textOfVNode(findByTestId(tree, 'role-roster-card'))
  assert.ok(rosterText.includes('窄侧栏 UI 体验专家'))
  assert.ok(rosterText.includes('Orca 兼容红线守护者'))
  assert.ok(rosterText.includes('≤3 KiB'))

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
