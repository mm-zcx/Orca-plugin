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
let bundlePromise: Promise<{
  AgentSelector: React.ComponentType<any>
  renderPathWithWbr: (p: string) => React.ReactNode
  PrefsSection: React.ComponentType<any>
  SplitDispatchButton: React.ComponentType<any>
  DeliveryModal: React.ComponentType<any>
  MapOrchestrationSheet: React.ComponentType<any>
}> | null = null

async function loadBundle() {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-agent-switch-'))
      const entry = path.join(bundleDir, 'entry.ts')
      const outfile = path.join(bundleDir, 'bundle.mjs')
      await fs.writeFile(
        entry,
        [
          `export { AgentSelector, renderPathWithWbr } from ${JSON.stringify(path.join(PANEL_ROOT, 'shared/AgentSelector.tsx'))};`,
          `export { PrefsSection } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/PrefsSection.tsx'))};`,
          `export { SplitDispatchButton } from ${JSON.stringify(path.join(PANEL_ROOT, 'shared/SplitDispatchButton.tsx'))};`,
          `export { DeliveryModal } from ${JSON.stringify(path.join(PANEL_ROOT, 'shell/delivery-modal.tsx'))};`,
          `export { MapOrchestrationSheet } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/map-v2/MapOrchestrationSheet.tsx'))};`,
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
  return bundlePromise
}

after(async () => {
  if (bundleDir) await fs.rm(bundleDir, { recursive: true, force: true }).catch(() => {})
})

const fakeRpc: OrcaRpcClient = {
  request: async () => ({ ok: false, error: { code: 'internal', message: 'unused' } }),
  invoke: async () => ({}) as never,
  dispose: () => {},
}

const INSTALLED_AGENTS = [
  { id: 'claude', name: 'Claude Code', isDefault: true },
  { id: 'antigravity', name: 'Antigravity', isDefault: false },
  { id: 'dsh', name: 'DSH', isDefault: false },
  { id: 'hermes', name: 'Hermes', isDefault: false },
]

describe('Agent-Skills-2 panel SSR: AgentSelector, PrefsSection, SplitDispatchButton, DeliveryModal & MapOrchestrationSheet', () => {
  test('AG-03 AgentSelector: renders <select> with full catalog, preserves unknown saved value, and falls back to <input> when unavailable', async () => {
    const { AgentSelector } = await loadBundle()

    const selectHtml = renderToStaticMarkup(
      React.createElement(AgentSelector, {
        id: 'ag-sel',
        testId: 'ag-sel',
        value: 'antigravity',
        agents: INSTALLED_AGENTS,
        available: true,
        locale: 'zh',
        onChange: () => {},
      }),
    )
    assert.ok(selectHtml.includes('data-agent-selector-mode="select"'))
    assert.ok(selectHtml.includes('<select'))
    assert.ok(selectHtml.includes('Claude Code (claude)'))
    assert.ok(selectHtml.includes('>Antigravity</option>'))
    assert.ok(selectHtml.includes('>Hermes</option>'))
    assert.equal(selectHtml.includes('未检测到'), false)

    // Unknown saved value preserved (never silently reset to claude)
    const unknownHtml = renderToStaticMarkup(
      React.createElement(AgentSelector, {
        value: 'my-custom-agent',
        agents: INSTALLED_AGENTS,
        available: true,
        locale: 'zh',
        onChange: () => {},
      }),
    )
    assert.ok(unknownHtml.includes('data-unknown-agent="true"'))
    assert.ok(unknownHtml.includes('my-custom-agent（未检测到）'))

    const unknownEn = renderToStaticMarkup(
      React.createElement(AgentSelector, {
        value: 'my-custom-agent',
        agents: INSTALLED_AGENTS,
        available: true,
        locale: 'en',
        onChange: () => {},
      }),
    )
    assert.ok(unknownEn.includes('my-custom-agent (not detected)'))

    // Unavailable / remote fallback -> 32px <input> + explanatory hint
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(AgentSelector, {
        testId: 'ag-fallback',
        value: 'antigravity',
        agents: [],
        available: false,
        locale: 'zh',
        fallbackHint: '远端工作区暂不支持探测',
        onChange: () => {},
      }),
    )
    assert.ok(fallbackHtml.includes('data-agent-selector-mode="input"'))
    assert.ok(fallbackHtml.includes('<input'))
    assert.ok(fallbackHtml.includes('value="antigravity"'))
    assert.ok(fallbackHtml.includes('远端工作区暂不支持探测'))

    // renderPathWithWbr must NOT orphan leading / at line end, while still breaking on internal /
    const { renderPathWithWbr } = await loadBundle()
    const pathHtml = renderToStaticMarkup(React.createElement('code', null, renderPathWithWbr('/Users/dev/.agents/skills')))
    assert.equal(pathHtml.startsWith('<code>/<wbr/>'), false, 'must not insert <wbr> right after leading /')
    assert.ok(pathHtml.includes('Users/<wbr/>dev/<wbr/>.agents/<wbr/>skills'))
  })

  test('AG-04a PrefsSection: renders Default Launch Agent row and workspace override warning Callout with reset button', async () => {
    const { PrefsSection } = await loadBundle()
    const html = renderToStaticMarkup(
      React.createElement(PrefsSection, {
        locale: 'zh',
        tr: (k: string) => k,
        prefs: { locale: 'zh' },
        busyKey: null,
        refreshing: false,
        agentCatalog: {
          available: true,
          agents: INSTALLED_AGENTS,
          selectedAgent: 'dsh',
          models: [],
          defaultAgent: 'antigravity',
          workspaceOverrideAgent: 'dsh',
          effectiveAgent: 'dsh',
          effectiveSource: 'workspace-override',
        },
        onSetDefaultAgent: async () => true,
        workspaceOverride: { workspacePath: '/tmp/repo', agent: 'dsh', updatedAt: 1 },
        onResetWorkspaceOverride: async () => {},
        onUpdatePref: async () => {},
        onRefreshPrefs: async () => {},
      }),
    )
    assert.ok(html.includes('data-testid="pref-default-agent-row"'))
    assert.ok(html.includes('默认启动 Agent'))
    assert.ok(html.includes('data-testid="pref-default-agent-select"'))
    assert.ok(html.includes('data-testid="pref-agent-override-callout"'))
    assert.ok(html.includes('当前工作区覆写为 dsh（优先于全局默认 antigravity）'))
    assert.ok(html.includes('data-testid="pref-agent-override-reset"'))
    assert.ok(html.includes('恢复跟随全局'))
  })

  test('AG-04b SplitDispatchButton: uses clean SVG icons (0 forbidden ▶/▾/▸ glyphs) and preserves split ARIA contract', async () => {
    const { SplitDispatchButton } = await loadBundle()
    const html = renderToStaticMarkup(
      React.createElement(SplitDispatchButton, {
        label: '推进工单',
        locale: 'zh',
        primaryTestId: 'btn-primary',
        caretTestId: 'btn-caret',
        installedAgents: INSTALLED_AGENTS,
        defaultAgent: 'claude',
        effectiveAgent: 'antigravity',
        effectiveSource: 'workspace-override',
        onDispatchWithAgent: () => {},
        onQuickDispatch: () => {},
        onForceNewTerminal: () => {},
        onConfirmDispatch: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="btn-primary"'))
    assert.ok(html.includes('data-testid="btn-caret"'))
    assert.ok(html.includes('<svg'))
    assert.equal(html.includes('▶'), false, 'must not emit forbidden ▶ text glyph')
    assert.equal(html.includes('▾'), false, 'must not emit forbidden ▾ text glyph')
    assert.equal(html.includes('▸'), false, 'must not emit forbidden ▸ text glyph')
  })

  test('AG-05 / FS-13 / FS-14 DeliveryModal & MapOrchestrationSheet: render AgentSelector, Surface in worktree, collapsed per-ticket matrix & sticky footer', async () => {
    const { DeliveryModal, MapOrchestrationSheet } = await loadBundle()

    const modalLaunch = renderToStaticMarkup(
      React.createElement(DeliveryModal, {
        rpc: fakeRpc,
        request: { text: 'Implement #60', cwd: '/tmp/repo', preferredMode: 'new-session' },
        locale: 'zh',
        onDone: () => {},
      }),
    )
    assert.ok(modalLaunch.includes('data-testid="orca-delivery-agent"'))
    assert.ok(modalLaunch.includes('data-testid="orca-delivery-surface"'))
    assert.ok(modalLaunch.includes('data-agent-selector-mode='))
    assert.equal(modalLaunch.includes('datalist'), false, 'legacy datalist must be removed in favor of AgentSelector')
    assert.equal(/\bT[1-4][a-c]?\b/.test(modalLaunch), false, 'FS-13: zero internal transport codes in DeliveryModal')

    const modalWorktree = renderToStaticMarkup(
      React.createElement(DeliveryModal, {
        rpc: fakeRpc,
        request: { text: 'Implement #60', cwd: '/tmp/repo', initialWorktreeMode: true },
        locale: 'zh',
        onDone: () => {},
      }),
    )
    assert.ok(modalWorktree.includes('data-testid="orca-delivery-surface"'), 'FS-13: ticket-worktree mode renders Surface selector')
    assert.ok(modalWorktree.includes('data-testid="orca-delivery-base-branch"'))
    assert.equal(/\bT[1-4][a-c]?\b/.test(modalWorktree), false)

    const sheetHtml = renderToStaticMarkup(
      React.createElement(MapOrchestrationSheet, {
        rpc: fakeRpc,
        activeCwd: '/tmp/repo',
        defaultObjective: 'Ship #58',
        tickets: [
          { ticketKey: '60', title: 'Panel Agent switching' },
          { ticketKey: '61', title: 'Panel skills readiness', deps: ['60'] },
        ],
        locale: 'zh',
        onClose: () => {},
        onLaunched: () => {},
      }),
    )
    assert.ok(sheetHtml.includes('ms-detail-shell'), 'FS-14: MapOrchestrationSheet uses DetailShell')
    assert.ok(sheetHtml.includes('ms-detail-footer'), 'FS-14: MapOrchestrationSheet has sticky submit footer')
    assert.ok(sheetHtml.includes('data-testid="map-orch-tickets-toggle"'))
    assert.ok(sheetHtml.includes('data-testid="map-orch-tickets-heading"'))
    assert.ok(sheetHtml.includes('纳入工单：已选 2/2 张 · 全部跟随主控'))
    assert.ok(!/<details[^>]*data-testid="map-orch-tickets-details"[^>]*\sopen\b/.test(sheetHtml), 'FS-14: per-ticket matrix collapsed by default')
    assert.ok(sheetHtml.includes('data-testid="map-orch-ticket-agent-60"'))
    assert.ok(sheetHtml.includes('data-testid="map-orch-ticket-agent-61"'))
    assert.ok(sheetHtml.includes('跟随领队'))
    assert.ok(sheetHtml.includes('data-testid="map-orch-agent"'))
    assert.ok(sheetHtml.includes('启动编排（2 张）'))
  })
})
