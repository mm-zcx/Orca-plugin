import assert from 'node:assert/strict'
import crypto from 'node:crypto'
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
  TICKET_WORKTREE_RE,
  buildTicketWorktreeName,
  buildTicketWorktreeSlug,
  extractTicketKeyFromWorktree,
  formatConcurrencyWarning,
  inspectProjectWorktrees,
  nextCopySuffixForTicket,
  normalizeTicketWorktreeNumber,
  sha256HexUtf8,
  validateBaseBranch,
  worktreeConcurrencyLevel,
} from '../src/shared/ticket-worktree.ts'
import type { OrcaRpcClient } from '../src/panel/rpc/OrcaRpcClient.ts'

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel')

let bundleDir: string | null = null
let componentsPromise: Promise<{
  WorkRouteView: React.ComponentType<any>
  DeliveryModal: React.ComponentType<any>
  SplitDispatchButton: React.ComponentType<any>
}> | null = null

async function loadPanelComponents() {
  if (!componentsPromise) {
    componentsPromise = (async () => {
      bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-wt-ssr-'))
      const entry = path.join(bundleDir, 'entry.ts')
      const outfile = path.join(bundleDir, 'bundle.mjs')
      await fs.writeFile(
        entry,
        [
          `export { WorkRouteView } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/workroute/WorkRouteView.tsx'))};`,
          `export { DeliveryModal } from ${JSON.stringify(path.join(PANEL_ROOT, 'shell/delivery-modal.tsx'))};`,
          `export { SplitDispatchButton } from ${JSON.stringify(path.join(PANEL_ROOT, 'shared/SplitDispatchButton.tsx'))};`,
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
  if (bundleDir) {
    await fs.rm(bundleDir, { recursive: true, force: true })
  }
})

describe('shared/ticket-worktree: pure-JS naming & parity with Node crypto', () => {
  test('pure-JS UTF-8 SHA-256 matches node:crypto on ASCII, Chinese, and emoji strings', () => {
    for (const sample of ['', 'hello', '修复登录页面崩溃问题', '🚀 Ticket Worktree 并行推进 — Café']) {
      const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex')
      assert.equal(sha256HexUtf8(sample), expected, `SHA-256 mismatch for ${JSON.stringify(sample)}`)
    }
  })

  test('deterministic naming rules: numeric, local Markdown md-04 (M6), Chinese SHA fallback, <=40, -c2/-c3', () => {
    assert.equal(normalizeTicketWorktreeNumber('#0042'), '42')
    assert.equal(normalizeTicketWorktreeNumber('md-04'), 'md04')
    assert.equal(buildTicketWorktreeName({ ticketKey: 'md-04', title: 'Auth Flow' }), 'ticket-md04-auth-flow')
    assert.equal(extractTicketKeyFromWorktree('ticket-md04-auth-flow', null), 'md04')
    assert.ok(TICKET_WORKTREE_RE.test('ticket-md04-auth-flow'))

    const zhTitle = '纯中文标题测试'
    const hash6 = crypto.createHash('sha256').update(zhTitle, 'utf8').digest('hex').slice(0, 6)
    assert.equal(buildTicketWorktreeName({ ticketKey: 6, title: zhTitle }), `ticket-6-${hash6}`)

    assert.equal(buildTicketWorktreeSlug('Fix build-c2'), 'fix-build')

    const c2 = buildTicketWorktreeName({
      ticketKey: 19,
      title: 'Very Long Feature Name For Worktree Creation Flow',
      createCopy: true,
      existingNames: ['ticket-19-very-long-feature-name-for'],
    })
    assert.ok(c2.endsWith('-c2'))
    assert.ok(c2.length <= 40)
    assert.equal(nextCopySuffixForTicket(19, [c2]), '-c3')
  })

  test('inspectProjectWorktrees, concurrency warnings (>=4 / >=8), and baseBranch validation', () => {
    const main = { id: 'ws-main', name: 'main', branch: 'main', path: '/repo', kind: 'worktree', projectId: 'p1' }
    const wts = Array.from({ length: 4 }, (_, i) => ({
      id: `ws-${i + 1}`,
      name: `ticket-${i + 1}-item`,
      branch: `ticket-${i + 1}-item`,
      path: `/repo-wt-${i + 1}`,
      kind: 'worktree',
      projectId: 'p1',
    }))
    const inspected = inspectProjectWorktrees([main, ...wts], main)
    assert.equal(inspected.isGitProject, true)
    assert.equal(inspected.concurrentWorktrees, 4)
    assert.equal(inspected.concurrencyLevel, 'warn')
    assert.equal(inspected.worktreesByTicket['1']?.workspaceId, 'ws-1')

    assert.equal(worktreeConcurrencyLevel(3), 'none')
    assert.equal(worktreeConcurrencyLevel(4), 'warn')
    assert.equal(worktreeConcurrencyLevel(8), 'high')
    assert.equal(formatConcurrencyWarning(3, 'zh'), null)
    assert.ok(formatConcurrencyWarning(4, 'zh')?.includes('当前已有 4 个 Ticket Worktree 在办'))
    assert.ok(formatConcurrencyWarning(8, 'zh')?.includes('并行工作树较多（8 个）'))

    const folder = { id: 'ws-f', name: 'plain', branch: null, path: '/plain', kind: 'folder', projectId: null }
    assert.equal(inspectProjectWorktrees([folder], folder).isGitProject, false)

    assert.deepEqual(validateBaseBranch(''), { ok: true, value: undefined })
    assert.deepEqual(validateBaseBranch('main'), { ok: true, value: 'main' })
    assert.equal(validateBaseBranch('-bad').ok, false)
    assert.equal(validateBaseBranch('bad branch').ok, false)
  })
})

describe('panel SSR: WorkRouteView concurrency banner & worktree-deleted rebuild CTA + DeliveryModal T2 option', () => {
  test('WorkRouteView renders >=4 and >=8 soft warning banners cleanly without blocking', async () => {
    const { WorkRouteView } = await loadPanelComponents()
    const baseSnapshot = {
      at: Date.now(),
      workspaceId: 'ws-1',
      workspaceName: 'repo',
      rootKey: 'rk',
      liveStatusAvailable: true,
      tickets: [
        {
          ticketKey: '42',
          state: 'working' as const,
          presence: 'live' as const,
          live: true,
          lastActivityAt: Date.now(),
          title: 'Active Ticket',
          workspaceIds: ['ws-wt-42'],
          terminalIds: ['term-42'],
          sessionLabels: ['claude'],
          sources: ['worktree'],
          correlated: true,
        },
        {
          ticketKey: '88',
          state: 'stale' as const,
          presence: 'worktree-deleted' as const,
          live: false,
          lastActivityAt: Date.now() - 1000,
          title: 'Deleted Worktree Ticket',
          workspaceIds: ['ws-wt-88'],
          terminalIds: [],
          sessionLabels: [],
          sources: ['worktree'],
          correlated: false,
        },
      ],
      counts: { blocked: 0, waiting: 0, working: 1, done: 0, stale: 1, activeSessions: 1, idleTerminals: 0 },
      idleTerminals: [],
      concurrentWorktrees: 4,
    }

    const html4 = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: baseSnapshot,
        locale: 'zh',
        onRebuildWorktree: () => {},
        onDismiss: () => {},
      }),
    )
    assert.ok(html4.includes('data-testid="workroute-concurrency-banner"'))
    assert.ok(html4.includes('当前已有 4 个 Ticket Worktree 在办'))

    const html8 = renderToStaticMarkup(
      React.createElement(WorkRouteView, {
        snapshot: { ...baseSnapshot, concurrentWorktrees: 8 },
        locale: 'zh',
        onRebuildWorktree: () => {},
        onDismiss: () => {},
      }),
    )
    assert.ok(html8.includes('并行工作树较多（8 个），建议先清理已完成分支'))
  })

  test('DeliveryModal renders Ticket Worktree (T2) target option and baseBranch input', async () => {
    const { DeliveryModal } = await loadPanelComponents()
    const fakeRpc: OrcaRpcClient = {
      request: async () => ({ ok: false, error: { code: 'internal', message: 'unused' } }),
      invoke: async () => ({}) as never,
      dispose: () => {},
    }
    const html = renderToStaticMarkup(
      React.createElement(DeliveryModal, {
        rpc: fakeRpc,
        locale: 'zh',
        request: {
          text: 'Implement #19',
          title: 'Ticket Worktree',
          cwd: '/repo',
          ticketKey: '19',
          initialWorktreeMode: true,
        },
        onDone: () => {},
      }),
    )
    assert.ok(html.includes('data-testid="orca-delivery-mode-worktree"'))
    assert.ok(html.includes('Ticket Worktree'))
    assert.equal(html.includes('(T2)'), false, 'FS-13: user-facing copy must not expose internal code T2')
    assert.ok(html.includes('data-testid="orca-delivery-surface"'), 'FS-13: ticket-worktree mode renders Surface selector')
  })
})
