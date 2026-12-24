/**
 * plugins/flowdeck/src/__tests__/key-norm-w3-3.test.ts — End-to-end verification of Ticket #183
 * against the rebuilt `plugins/flowdeck/bundle/core.mjs` on a temporary local Markdown workspace:
 *   - Leading `#` normalization on `deck_issue_get`, `deck_issue_patch`, `deck_map_snapshot`, `deck_map_link`
 *     (including `parentKey`, `blockedBy`, and batch `edges`).
 *   - Non-numeric local Markdown slug keys (`"#w3-1"` -> `"w3-1"`) are preserved and resolved.
 *   - Empty-after-strip keys (`"#"`, `"###"`) are rejected as `bad-args`.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadFlowDeckCoreRuntime } from '../core-facade.ts'

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

interface ToolReceipt {
  ok?: boolean
  status: string
  reason?: string
  data?: {
    ticket?: { key?: string; title?: string; state?: string }
    children?: Array<{ key?: string; blockedBy?: string[] }>
    relations?: { parentKey?: string | null; blockedBy?: string[] }
    requested?: number
    done?: number
  }
  items?: Array<{ key?: string; op?: string; target?: string; status?: string }>
}

describe('Ticket #183 core.mjs leading-# normalization on local Markdown backend', () => {
  it('normalizes #176-style numeric keys, preserves #w3-1 slug keys, and rejects bare #', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w3-3-key-norm-'))
    const dataDir = path.join(tmpRoot, 'data')
    const wsDir = path.join(tmpRoot, 'workspace')
    const effortDir = path.join(wsDir, '.scratch', 'demo')
    const issuesDir = path.join(effortDir, 'issues')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.mkdir(issuesDir, { recursive: true })

    await fs.writeFile(
      path.join(effortDir, 'map.md'),
      '# Demo Map\n\n## Destination\nVerify key normalization.\n\n## Notes\n\n## Decisions so far\n\n## Not yet specified\n\n## Out of scope\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(issuesDir, '01-blocker.md'),
      '<!-- DSH-PARENT: 00 -->\n# Blocker Ticket\n\nStatus: open\nLabels: wayfinder:task\n\nBlocker body.\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(issuesDir, 'w3-1.md'),
      '# Slug Ticket W3-1\n\nStatus: open\nLabels: wayfinder:task\n\nSlug body.\n',
      'utf8',
    )

    const runtime = await loadFlowDeckCoreRuntime({
      pluginRoot: PLUGIN_ROOT,
      dataDir,
      pluginVersion: '1.1.2',
      disableIpc: true,
      stderrWrite: () => undefined,
    })

    try {
      const sel = await runtime.services.workspace.selectBackend({
        cwd: wsDir,
        backendId: 'markdown',
      })
      assert.equal(sel.ok, true, JSON.stringify(sel))

      const session = { cwd: wsDir, sessionId: 'w3-3-key-norm-test' }

      // Bare `#` / `###` must be rejected as bad-args
      for (const tool of ['deck_issue_get', 'deck_issue_patch', 'deck_map_snapshot', 'deck_map_link']) {
        const args = tool === 'deck_issue_patch'
          ? { key: '#', comment: 'should fail' }
          : tool === 'deck_map_link'
            ? { key: '###', parentKey: '#00' }
            : { key: '#' }
        const res = (await runtime.assembly.deckTools.exec(tool, args, session)) as ToolReceipt
        assert.equal(res.status, 'unsupported', `${tool} should reject bare #: ${JSON.stringify(res)}`)
        assert.equal(res.reason, 'bad-args', `${tool} reason for bare #: ${JSON.stringify(res)}`)
      }

      // deck_map_snapshot accepts "#00" identically to "00"
      const snapHash = (await runtime.assembly.deckTools.exec(
        'deck_map_snapshot',
        { key: '#00', effort: 'demo' },
        session,
      )) as ToolReceipt
      const snapPlain = (await runtime.assembly.deckTools.exec(
        'deck_map_snapshot',
        { key: '00', effort: 'demo' },
        session,
      )) as ToolReceipt
      assert.equal(snapHash.status, 'ok', JSON.stringify(snapHash))
      assert.equal(snapPlain.status, 'ok', JSON.stringify(snapPlain))
      assert.deepEqual(
        (snapHash.data?.children ?? []).map((c) => c.key).sort(),
        (snapPlain.data?.children ?? []).map((c) => c.key).sort(),
      )

      // deck_issue_get resolves non-numeric slug "#w3-1" -> "demo/w3-1" (or "w3-1") without rejecting it
      const getSlugPlain = (await runtime.assembly.deckTools.exec(
        'deck_issue_get',
        { key: 'demo/w3-1', effort: 'demo' },
        session,
      )) as ToolReceipt
      const getSlugHash = (await runtime.assembly.deckTools.exec(
        'deck_issue_get',
        { key: '#demo/w3-1', effort: 'demo' },
        session,
      )) as ToolReceipt
      assert.equal(getSlugPlain.status, 'ok', JSON.stringify(getSlugPlain))
      assert.equal(getSlugHash.status, 'ok', JSON.stringify(getSlugHash))
      assert.equal(getSlugHash.data?.ticket?.title, 'Slug Ticket W3-1')
      assert.equal(getSlugHash.data?.ticket?.key, getSlugPlain.data?.ticket?.key)

      // Short slug "#w3-1" also resolves inside effort="demo"
      const getShortSlug = (await runtime.assembly.deckTools.exec(
        'deck_issue_get',
        { key: '#w3-1', effort: 'demo' },
        session,
      )) as ToolReceipt
      assert.equal(getShortSlug.status, 'ok', JSON.stringify(getShortSlug))
      assert.equal(getShortSlug.data?.ticket?.title, 'Slug Ticket W3-1')

      // deck_map_link normalizes key, parentKey, and blockedBy in batch edges
      const linked = (await runtime.assembly.deckTools.exec(
        'deck_map_link',
        {
          effort: 'demo',
          edges: [
            { key: '#w3-1', parentKey: '#00', blockedBy: ['#01'] },
          ],
        },
        session,
      )) as ToolReceipt
      assert.equal(linked.status, 'ok', JSON.stringify(linked))
      assert.equal(linked.data?.done, 2)

      // Read back slug ticket via "#w3-1" and confirm parent + blocker landed
      const afterLink = (await runtime.assembly.deckTools.exec(
        'deck_issue_get',
        { key: '#w3-1', effort: 'demo' },
        session,
      )) as ToolReceipt
      assert.equal(afterLink.status, 'ok', JSON.stringify(afterLink))
      assert.equal(afterLink.data?.relations?.parentKey, '00')
      assert.deepEqual(afterLink.data?.relations?.blockedBy, ['01'])

      // deck_issue_patch normalizes "#w3-1" and comments on the slug ticket
      const patched = (await runtime.assembly.deckTools.exec(
        'deck_issue_patch',
        { key: '#w3-1', effort: 'demo', comment: 'Verified leading # stripping on slug key.' },
        session,
      )) as ToolReceipt
      assert.equal(patched.status, 'ok', JSON.stringify(patched))
      assert.equal(patched.data?.ticket?.key, getShortSlug.data?.ticket?.key)

      // Numeric key "#01" works identically to "01"
      const getNumHash = (await runtime.assembly.deckTools.exec(
        'deck_issue_get',
        { key: '#01', effort: 'demo' },
        session,
      )) as ToolReceipt
      assert.equal(getNumHash.status, 'ok', JSON.stringify(getNumHash))
      assert.equal(getNumHash.data?.ticket?.title, 'Blocker Ticket')
    } finally {
      await runtime.dispose()
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
