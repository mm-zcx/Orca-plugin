/**
 * packages/flowdeck/tests/panel-lean-coding.test.mts
 *
 * Pure Node VNode & RPC tests for FlowDeck v1.1 Lean Coding Module UI surfaces
 * (ADR-0011, ADR-0012, ADR-0013, spec §5):
 *   1. Off-state zero-DOM & zero-Ponytail-skill invariant + lossless off -> on -> off -> on
 *   2. WorkRoute collapsible L4 Code Hygiene strip (collapsed/expanded, openCount>0 warning pill,
 *      honest partial & unobserved degradation with — never 0% / 0 issues / pass / $0.00)
 *   3. Conditional read-only External Band Bridge explicitly labeled Claude Code only
 *   4. Quick Skill Float (27 core + isolated 4 /ponytail* when ON, search, bilingual doc preview, Quick Dispatch)
 *   5. Workspace Dispatch Preset Popover & Confirm Dispatch one-off level override + differential Role Persona budgets
 *   6. Environment & Settings (global toggle, defaultLevel, independent AGENTS.md 5-state card,
 *      dual-channel coverage, external Ponytail coexistence warning, bandBridge + passive bandDir hint, per-signal coverage)
 *   7. Worker RPC wiring (`flowdeck.hygiene.{get,refresh}`, `flowdeck.rules.leanCoding.{status,sync,remove}`, `flowdeck.hygiene.changed`)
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
import { createFlowDeckRpcClient } from '../src/panel/rpc/client.ts'

function renderApp(store: ReturnType<typeof createFlowDeckStore>, actions: ReturnType<typeof createPanelActions>) {
  return h(FlowDeckApp, { state: store.getState(), actions, showSimulatedStatusBar: true })
}

test('v1.1 lean_off enforces 0 WorkRoute hygiene DOM, 0 /ponytail* skills, hidden level selectors, and lossless toggle', () => {
  const store = createFlowDeckStore(createPresetState('lean_off'))
  const actions = createPanelActions(store, null)

  let tree = renderApp(store, actions)

  // Constant shell invariants: 3 tabs, 4 topbar buttons, 2 status bar items
  const tabs = findAllVNodes(tree, (n) => n.props.role === 'tab').map((n) => n.props['data-view'])
  assert.deepEqual(tabs, ['board', 'map-v2', 'workroute'])
  const topbar = findByTestId(tree, 'fd-topbar')
  assert.equal(findAllVNodes(topbar, (n) => n.type === 'button').length, 4)
  const statusbar = findByTestId(tree, 'orca-statusbar')
  assert.equal(findAllVNodes(statusbar, (n) => n.type === 'button').length, 2)

  // WorkRoute: 0 Lean Coding DOM
  assert.equal(findByTestId(tree, 'wr-code-hygiene-strip'), null)
  assert.equal(findAllVNodes(tree, (n) => n.props['data-lean-coding-dom'] === 'true').length, 0)

  // Quick Skill Float: 27 core skills, 0 Ponytail entries
  actions.togglePopover('skills')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'quick-skill-ponytail-section'), null)
  assert.equal(findAllVNodes(tree, (n) => n.props['data-ponytail-skill'] === 'true').length, 0)
  assert.ok(findByTestId(tree, 'quick-skill-tdd'), 'Core 27 skills must still be present')

  // Preset Popover: shows module selector, hides level selector when OFF
  actions.togglePopover('preset')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'ws-preset-lean-select'))
  assert.equal(findByTestId(tree, 'ws-preset-lean-level-select'), null)

  // Confirm Dispatch: completely hides Lean Coding card when OFF
  actions.openConfirmDispatch('108')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'confirm-lean-coding-card'), null)

  // Env & Settings -> Settings: lossless toggle off -> on (ultra + bandBridge) -> off -> on
  actions.openEnvSection('settings')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'settings-lean-coding-switch')?.props['aria-checked'], 'false')
  assert.equal(findByTestId(tree, 'settings-lean-level-select'), null)

  triggerEvent(findByTestId(tree, 'settings-lean-coding-switch'), 'onClick')
  actions.setGlobalLeanCodingLevel('ultra')
  actions.toggleBandBridge()
  assert.equal(store.getState().routing.config.leanCoding?.defaultLevel, 'ultra')
  assert.equal(store.getState().routing.config.leanCoding?.bandBridge, true)

  // Toggle OFF -> 0 hygiene DOM in WorkRoute
  actions.toggleLeanCodingModule()
  actions.switchTab('workroute')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'wr-code-hygiene-strip'), null)

  // Toggle back ON -> ultra & bandBridge restored losslessly
  actions.openEnvSection('settings')
  actions.toggleLeanCodingModule()
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'settings-lean-level-select')?.props.value, 'ultra')
  assert.equal(findByTestId(tree, 'settings-band-bridge-switch')?.props['aria-checked'], 'true')
})

test('v1.1 lean_observed renders 1-line collapsed & expanded CodeHygieneStrip, openCount>0 pill, and 4 /ponytail* skills with doc preview', () => {
  const store = createFlowDeckStore(createPresetState('lean_observed'))
  const actions = createPanelActions(store, null)

  let tree = renderApp(store, actions)
  const collapsed = textOfVNode(findByTestId(tree, 'hygiene-collapsed-summary'))
  assert.ok(collapsed.includes('精简: full'))
  assert.ok(collapsed.includes('复用 74%'))
  assert.ok(collapsed.includes('测试 pass (18)'))
  assert.ok(collapsed.includes('悬空 2'))
  assert.ok(collapsed.includes('debt 3'))
  assert.ok(findByTestId(tree, 'hygiene-chip-callers'), 'callers_open warning pill must render when openCount > 0')

  // Expand strip
  triggerEvent(findByTestId(tree, 'toggle-hygiene-strip-btn'), 'onClick')
  tree = renderApp(store, actions)
  const expanded = textOfVNode(findByTestId(tree, 'wr-code-hygiene-strip'))
  assert.ok(expanded.includes('14 reused / 5 created'))
  assert.ok(expanded.includes('src/routing/classifier.ts:142'))
  assert.ok(expanded.includes('src/delivery.ts:88'))
  assert.ok(expanded.includes('3 total · 1 no-trigger'))
  assert.ok(expanded.includes('observed · 已实测'))
  assert.equal(findByTestId(tree, 'band-bridge-summary'), null, 'Band Bridge must stay hidden when bandBridge=false')

  // Copy caller file:line & manual refresh
  triggerEvent(findByTestId(tree, 'hygiene-caller-0'), 'onClick')
  triggerEvent(findByTestId(tree, 'hygiene-refresh-btn'), 'onClick')
  assert.ok(store.getState().ui.toasts.some((t) => t.message.includes('src/routing/classifier.ts:142')))

  // Quick Skill Float: 4 isolated Ponytail skills + search + bilingual doc view
  actions.togglePopover('skills')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'quick-skill-ponytail-section'))
  assert.equal(findAllVNodes(tree, (n) => n.props['data-ponytail-skill'] === 'true').length, 4)

  actions.setQuickSkillQuery('ponytail-debt')
  tree = renderApp(store, actions)
  assert.equal(findAllVNodes(tree, (n) => n.props['data-ponytail-skill'] === 'true').length, 1)
  assert.ok(findByTestId(tree, 'quick-skill-ponytail-debt'))

  triggerEvent(findByTestId(tree, 'quick-skill-doc-ponytail-debt'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'quick-skill-doc-preview'))
  assert.ok(textOfVNode(findByTestId(tree, 'quick-skill-doc-body')).includes('shortcut:'))
  triggerEvent(findByTestId(tree, 'quick-skill-doc-lang-en'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'quick-skill-doc-body')).includes('Scan shortcut:'))
})

test('v1.1 lean_partial_drift & unobserved remote enforce honest — rendering (never 0% / 0 issues / pass / $0.00) and non-silent AGENTS.md drift sync', () => {
  const store = createFlowDeckStore(createPresetState('lean_partial_drift'))
  const actions = createPanelActions(store, null)

  // Partial local (<3 symbols, no test hook, openCount = 0)
  let tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'hygiene-chip-callers'), null, 'callers_open warning pill must be omitted when openCount === 0')
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-reuse-value')).trim(), '—')
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-tests-value')).trim(), '测试 —')
  const partialText = textOfVNode(findByTestId(tree, 'wr-code-hygiene-strip'))
  assert.ok(partialText.includes('partial · 部分观测'))
  assert.equal(partialText.includes('0%'), false, 'Must NEVER render <3 symbols as 0%')
  assert.equal(partialText.includes('测试 pass'), false, 'Must NEVER render unobserved tests as pass')

  // Unobserved remote (relayed-wsl)
  store.setSlice('workspace', { hostKind: 'relayed-wsl' })
  store.setSlice('workroute', {
    hygieneSnapshot: {
      workspacePath: '/workspace/Orca-plugin',
      computedAt: Date.now(),
      level: 'ultra',
      coverage: {
        state: 'unobserved',
        reasons: ['remote_host_skipped'],
        gitObserved: false,
        testsObserved: false,
        externalBandObserved: false,
      },
      reuse: { reusePct: null, reused: null, created: null },
      callers: { openCount: null, locations: [] },
      tests: { state: null },
      debt: { shortcutCount: null, noTriggerCount: null },
      externalBand: null,
    },
  })
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'hygiene-chip-callers'), null)
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-reuse-value')).trim(), '—')
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-callers-count')).trim(), '—')
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-tests-value')).trim(), '测试 —')
  const remoteBanner = textOfVNode(findByTestId(tree, 'hygiene-unobserved-banner'))
  assert.ok(remoteBanner.includes('relayed-wsl:Ubuntu') && remoteBanner.includes('零 WSL 唤醒'))
  assert.equal(textOfVNode(findByTestId(tree, 'hygiene-debt-summary')).includes('—'), true)

  // Settings: non-silent AGENTS.md drift sync + external Ponytail coexistence + dual-channel coverage + malformed guard
  actions.openEnvSection('settings')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'agents-md-drift-callout'))
  assert.ok(findByTestId(tree, 'external-ponytail-callout'))
  assert.ok(findByTestId(tree, 'dual-channel-coverage-card'))
  assert.ok(findByTestId(tree, 'settings-observation-coverage-card'))
  assert.ok(textOfVNode(findByTestId(tree, 'settings-band-dir-hint')).includes('~/.config/ponytail/band/'))

  triggerEvent(findByTestId(tree, 'sync-agents-lean-btn'), 'onClick')
  tree = renderApp(store, actions)
  assert.equal(findByTestId(tree, 'agents-md-drift-callout'), null)
  assert.ok(findByTestId(tree, 'agents-md-synced-callout'))

  triggerEvent(findByTestId(tree, 'remove-agents-lean-btn'), 'onClick')
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'agents-md-absent-callout'))

  // Malformed AGENTS.md disables both sync & remove buttons
  store.applyLeanRulesStatus({
    ok: false,
    status: 'malformed',
    effectiveEnabled: true,
    effectiveLevel: 'ultra',
    message: 'Unclosed flowdeck:lean-coding start marker',
  })
  tree = renderApp(store, actions)
  assert.ok(findByTestId(tree, 'agents-md-malformed-callout'))
  assert.equal(findByTestId(tree, 'sync-agents-lean-btn')?.props.disabled, true)
  assert.equal(findByTestId(tree, 'remove-agents-lean-btn')?.props.disabled, true)
})

test('v1.1 lean_band_bridge renders explicit Claude-only read-only Band Bridge and Confirm Dispatch differential role budgets', () => {
  const store = createFlowDeckStore(createPresetState('lean_band_bridge'))
  const actions = createPanelActions(store, null)

  let tree = renderApp(store, actions)
  const bandBox = findByTestId(tree, 'band-bridge-summary')
  assert.ok(bandBox)
  const bandText = textOfVNode(bandBox)
  assert.ok(bandText.includes('外部 Ponytail 账本（仅 Claude Code）'))
  assert.ok(bandText.includes('External Ponytail Ledger (Claude Code only)'))
  assert.ok(bandText.includes('$12.40 · 1.8M tok · 42m'))
  assert.ok(bandText.includes('复制 board.html 路径'))
  assert.ok(bandText.includes('绝不写入 CSV'))

  // Confirm Dispatch: differential Role Persona injection hints + one-off level does not mutate preset/config
  actions.openConfirmDispatch('108')
  actions.setConfirmDraft({ roleKey: 'builtin/implementer' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('implementer <=600B (TDD 优先)'))

  actions.setConfirmDraft({ roleKey: 'builtin/tester' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('tester <=600B (TDD 优先)'))

  actions.setConfirmDraft({ roleKey: 'builtin/reviewer' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('reviewer <=250B'))

  actions.setConfirmDraft({ roleKey: 'builtin/debugger' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('debugger <=250B'))

  actions.setConfirmDraft({ roleKey: 'builtin/architect' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('architect 0B'))

  // One-off override to ultra -> architect <=200B, without mutating config or preset
  actions.setConfirmDraft({ leanCodingLevel: 'ultra' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('architect <=200B'))
  assert.equal(store.getState().routing.config.leanCoding?.defaultLevel, 'full')
  assert.equal(store.getState().workspace.preset.leanCodingLevel, undefined)

  actions.setConfirmDraft({ roleKey: 'builtin/researcher' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('researcher 0B'))

  actions.setConfirmDraft({ roleKey: 'builtin/writer' })
  tree = renderApp(store, actions)
  assert.ok(textOfVNode(findByTestId(tree, 'confirm-lean-budget-label')).includes('writer 0B'))

  // Verify zero forbidden glyphs & zero T1-T4 in serialized HTML
  const html = renderToHtml(tree)
  assert.equal(/[▶▾▸■]/.test(html), false)
  assert.equal(/\b(?:T1|T2|T3a|T3b|T3c|T4)\b/.test(html), false)
})

test('v1.1 Worker RPC wiring invokes hygiene.{get,refresh}, rules.leanCoding.{sync,remove}, deliver.send leanCodingLevel & receives hygiene.changed', async () => {
  const calls: Array<{ route: string; input: unknown }> = []
  const listeners = new Map<string, (payload: unknown) => void>()

  const rpc = createFlowDeckRpcClient({
    async request(route, input) {
      calls.push({ route, input })
      if (route === 'flowdeck.hygiene.refresh' || route === 'flowdeck.hygiene.get') {
        return {
          ok: true,
          enabled: true,
          level: 'full',
          bandDirDetected: true,
          coexistence: { detected: false, unmanagedSkills: [], claudeHooksDetected: false, bandDirDetected: true, bandDirPath: '~/.config/ponytail/band', checkedAt: 100 },
          snapshot: {
            workspacePath: '/workspace/Orca-plugin',
            computedAt: 200,
            level: 'full',
            coverage: { state: 'observed', reasons: ['local_git_and_hook'], gitObserved: true, testsObserved: true, externalBandObserved: false },
            reuse: { reusePct: 80, reused: 8, created: 2 },
            callers: { openCount: 0, locations: [] },
            tests: { state: 'stale' },
            debt: { shortcutCount: 1, noTriggerCount: 0 },
            externalBand: null,
          },
        }
      }
      if (route === 'flowdeck.rules.leanCoding.sync') {
        return { ok: true, status: 'present', blockLevel: 'full', effectiveLevel: 'full', effectiveEnabled: true, changed: true }
      }
      if (route === 'flowdeck.rules.leanCoding.remove') {
        return { ok: true, status: 'absent', removed: true }
      }
      return { ok: true }
    },
    on(event, listener) {
      listeners.set(event, listener)
      return { dispose() { listeners.delete(event) } }
    },
  })

  const store = createFlowDeckStore(createPresetState('lean_observed'))
  const actions = createPanelActions(store, rpc)
  rpc.on('flowdeck.hygiene.changed', (ev) => store.applyHygieneChanged(ev))

  actions.refreshHygiene()
  actions.syncLeanCodingRules()
  actions.removeLeanCodingRules()
  actions.openConfirmDispatch('108')
  actions.setConfirmDraft({ leanCodingLevel: 'ultra' })
  actions.submitConfirmDispatch()

  await new Promise((r) => setTimeout(r, 20))

  const routes = calls.map((c) => c.route)
  assert.ok(routes.includes('flowdeck.hygiene.refresh'))
  assert.ok(routes.includes('flowdeck.rules.leanCoding.sync'))
  assert.ok(routes.includes('flowdeck.rules.leanCoding.remove'))
  const dispatchCall = calls.find((c) => c.route === 'flowdeck.demand.dispatch')
  assert.ok(dispatchCall)
  assert.equal((dispatchCall.input as { leanCodingLevel?: string }).leanCodingLevel, 'ultra')
  assert.equal((dispatchCall.input as { bypassAutoFailover?: boolean }).bypassAutoFailover, true)

  // Verify live push event flowdeck.hygiene.changed updates store
  listeners.get('flowdeck.hygiene.changed')?.({
    workspacePath: '/workspace/Orca-plugin',
    snapshot: {
      workspacePath: '/workspace/Orca-plugin',
      computedAt: 300,
      level: 'full',
      coverage: { state: 'observed', reasons: ['local_git_and_hook'], gitObserved: true, testsObserved: true, externalBandObserved: false },
      reuse: { reusePct: 91, reused: 10, created: 1 },
      callers: { openCount: 0, locations: [] },
      tests: { state: 'pass', passed: 24, failed: 0 },
      debt: { shortcutCount: 0, noTriggerCount: 0 },
      externalBand: null,
    },
  })
  assert.equal(store.getState().workroute.hygieneSnapshot?.reuse.reusePct, 91)
  assert.equal(store.getState().workroute.hygieneSnapshot?.tests.passed, 24)

  rpc.dispose()
})
