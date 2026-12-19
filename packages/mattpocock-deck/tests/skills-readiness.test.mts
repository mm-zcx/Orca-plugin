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

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel')

let bundleDir: string | null = null
let bundlePromise: Promise<{
  AgentReadinessCard: React.ComponentType<any>
  readSkillItems: (raw: unknown) => any[]
  mergeReports: (prev: any, next: any) => any
  countReportSyncedActions: (report: any) => number
}> | null = null

async function loadBundle() {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-skills-ready-'))
      const entry = path.join(bundleDir, 'entry.ts')
      const outfile = path.join(bundleDir, 'bundle.mjs')
      await fs.writeFile(
        entry,
        [
          `export { AgentReadinessCard } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/checks/AgentReadinessCard.tsx'))};`,
          `export { readSkillItems, mergeReports, countReportSyncedActions } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/skills/skill-install.tsx'))};`,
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

const CATALOG = {
  available: true,
  agents: [
    { id: 'claude', name: 'Claude Code', isDefault: true },
    { id: 'antigravity', name: 'Antigravity', isDefault: false },
    { id: 'dsh', name: 'DSH', isDefault: false },
    { id: 'hermes', name: 'Hermes', isDefault: false },
  ],
  selectedAgent: 'antigravity',
  models: [],
  defaultAgent: 'antigravity',
  workspaceOverrideAgent: null,
  effectiveAgent: 'antigravity',
  effectiveSource: 'global-default',
}

describe('Agent-Skills-3 panel SSR: AgentReadinessCard 4 states & SkillInstallBar helpers', () => {
  test('AG-06 AgentReadinessCard: renders Ready, Needs-Sync, Dir-Missing, Hermes Manual-Config, and DSH Shadowed states with <wbr> paths', async () => {
    const { AgentReadinessCard } = await loadBundle()
    const baseProps = {
      locale: 'zh',
      agentCatalog: CATALOG,
      loading: false,
      syncing: false,
      error: null,
      onChangeDefaultAgent: async () => true,
      onRefresh: () => {},
      onSyncSkills: async () => {},
      onCopySnippet: async () => {},
    }

    // 1. Ready state (27/27 + <wbr> path wrapping)
    const readyHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'antigravity',
          defaultAgent: 'antigravity',
          workspaceOverrideAgent: null,
          effectiveAgent: 'antigravity',
          effectiveSource: 'global-default',
          strategy: 'symlink',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.gemini/config/skills',
          dirExists: true,
          totalCount: 27,
          canonicalReadyCount: 27,
          readyCount: 27,
          missingCount: 0,
          outdatedCount: 0,
          unmigratedCount: 0,
          conflictCount: 0,
          symlinkBlockedCount: 0,
          missingNames: [],
          outdatedNames: [],
          unmigratedNames: [],
          conflictNames: [],
          symlinkBlockedNames: [],
          needsSync: false,
          status: 'ready',
        },
      }),
    )
    assert.ok(readyHtml.includes('data-readiness-status="ready"'))
    assert.ok(readyHtml.includes('27/27 就绪'))
    assert.ok(readyHtml.includes('data-testid="checks-agent-state-ready"'))
    assert.ok(readyHtml.includes('<wbr/>'), 'paths must insert <wbr> after / separators')

    // 2. Needs-sync state (missing symlinks -> warning Callout + one-click sync button)
    const needsSyncHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'antigravity',
          defaultAgent: 'antigravity',
          workspaceOverrideAgent: null,
          effectiveAgent: 'antigravity',
          effectiveSource: 'global-default',
          strategy: 'symlink',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.gemini/config/skills',
          dirExists: true,
          totalCount: 27,
          canonicalReadyCount: 27,
          readyCount: 0,
          missingCount: 27,
          outdatedCount: 0,
          unmigratedCount: 0,
          conflictCount: 0,
          symlinkBlockedCount: 1,
          missingNames: ['tdd'],
          outdatedNames: [],
          unmigratedNames: [],
          conflictNames: [],
          symlinkBlockedNames: ['wizard'],
          needsSync: true,
          status: 'needs-sync',
        },
      }),
    )
    assert.ok(needsSyncHtml.includes('data-readiness-status="needs-sync"'))
    assert.ok(needsSyncHtml.includes('data-testid="checks-agent-state-needs-sync"'))
    assert.ok(needsSyncHtml.includes('一键补齐 antigravity 软链（27）'))
    assert.ok(needsSyncHtml.includes('软链受阻 1'))

    // 3. Dir-missing state (info Callout + create dir & sync CTA)
    const dirMissingHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'antigravity',
          defaultAgent: 'antigravity',
          workspaceOverrideAgent: null,
          effectiveAgent: 'antigravity',
          effectiveSource: 'global-default',
          strategy: 'symlink',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.gemini/config/skills',
          dirExists: false,
          totalCount: 27,
          canonicalReadyCount: 0,
          readyCount: 0,
          missingCount: 27,
          outdatedCount: 0,
          unmigratedCount: 0,
          conflictCount: 0,
          symlinkBlockedCount: 0,
          missingNames: ['tdd'],
          outdatedNames: [],
          unmigratedNames: [],
          conflictNames: [],
          symlinkBlockedNames: [],
          needsSync: true,
          status: 'dir-missing',
        },
      }),
    )
    assert.ok(dirMissingHtml.includes('data-readiness-status="dir-missing"'))
    assert.ok(dirMissingHtml.includes('data-testid="checks-agent-state-dir-missing"'))
    assert.ok(dirMissingHtml.includes('创建目录并同步 27 个技能'))

    // 4a. Hermes manual-config state (config snippet + copy button)
    const hermesHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'hermes',
          defaultAgent: 'hermes',
          workspaceOverrideAgent: null,
          effectiveAgent: 'hermes',
          effectiveSource: 'global-default',
          strategy: 'manual-config',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.hermes/skills',
          dirExists: true,
          totalCount: 27,
          canonicalReadyCount: 27,
          readyCount: 27,
          missingCount: 0,
          outdatedCount: 0,
          unmigratedCount: 0,
          conflictCount: 0,
          symlinkBlockedCount: 0,
          missingNames: [],
          outdatedNames: [],
          unmigratedNames: [],
          conflictNames: [],
          symlinkBlockedNames: [],
          configHint: '~/.hermes/config.yaml',
          configSnippet: 'skills:\n  external_dirs:\n    - ~/.agents/skills',
          needsSync: false,
          status: 'manual-config',
        },
      }),
    )
    assert.ok(hermesHtml.includes('data-testid="checks-agent-state-manual-config"'))
    assert.ok(hermesHtml.includes('data-testid="checks-agent-hermes-snippet"'))
    assert.ok(hermesHtml.includes('external_dirs'))
    assert.ok(hermesHtml.includes('复制配置片段'))

    // 4b. DSH shadowed state (warning Callout with shadowed path)
    const dshHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'dsh',
          defaultAgent: 'dsh',
          workspaceOverrideAgent: null,
          effectiveAgent: 'dsh',
          effectiveSource: 'global-default',
          strategy: 'reads-canonical',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.agents/skills',
          dirExists: true,
          totalCount: 27,
          canonicalReadyCount: 27,
          readyCount: 27,
          missingCount: 0,
          outdatedCount: 0,
          unmigratedCount: 0,
          conflictCount: 0,
          symlinkBlockedCount: 0,
          missingNames: [],
          outdatedNames: [],
          unmigratedNames: [],
          conflictNames: [],
          symlinkBlockedNames: [],
          shadowedPaths: ['/Users/dev/.dsh/skills/tdd'],
          needsSync: false,
          status: 'shadowed',
        },
      }),
    )
    assert.ok(dshHtml.includes('data-testid="checks-agent-state-shadowed"'))
    assert.ok(dshHtml.includes('data-testid="checks-agent-shadowed-paths"'))
    assert.ok(dshHtml.includes('.dsh'))
  })

  test('AS-06 SkillInstallBar helpers: readSkillItems, countReportSyncedActions & mergeReports handle symlink-only syncs and migrated conflicts', async () => {
    const { readSkillItems, mergeReports, countReportSyncedActions } = await loadBundle()
    const items = readSkillItems({
      skills: [
        { name: 'tdd', installed: true, status: 'ready', needsSync: true, pendingAgents: ['antigravity'] },
        { name: 'wizard', installed: false, status: 'missing', needsSync: true, pendingAgents: ['claude', 'antigravity'] },
      ],
    })
    assert.equal(items.length, 2)
    assert.equal(items[0].needsSync, true)
    assert.deepEqual(items[0].pendingAgents, ['antigravity'])
    assert.equal(items[1].status, 'missing')

    const merged = mergeReports(
      {
        ok: true,
        targetId: 'global-shared',
        targetDir: '/home/.agents/skills',
        lang: 'en',
        copiedSkills: ['tdd'],
        updatedSkills: [],
        overwrittenSkills: [],
        skippedSkills: [],
        conflictSkills: ['retro'],
        symlinkBlockedSkills: [],
        copiedFiles: 1,
        failed: [],
        backupDir: '/home/.agents/.matt-deck-backups/20261219-110000',
        syncedAgents: [{ agentId: 'claude', strategy: 'symlink', targetDir: '/home/.claude/skills', linkedSkills: [], migratedSkills: ['tdd'], skippedSkills: [], conflictSkills: ['retro'], symlinkBlockedSkills: [], failed: [] }],
      },
      {
        ok: true,
        targetId: 'global-shared',
        targetDir: '/home/.agents/skills',
        lang: 'en',
        copiedSkills: [],
        updatedSkills: [],
        overwrittenSkills: [],
        skippedSkills: ['retro'],
        conflictSkills: [],
        symlinkBlockedSkills: [],
        copiedFiles: 0,
        failed: [],
        syncedAgents: [{ agentId: 'claude', strategy: 'symlink', targetDir: '/home/.claude/skills', linkedSkills: [], migratedSkills: ['retro'], skippedSkills: [], conflictSkills: [], symlinkBlockedSkills: [], failed: [] }],
        backupDir: null,
      },
    )
    assert.deepEqual(merged.conflictSkills, [], 'migrated agent conflict must be cleared from conflictSkills')
    assert.deepEqual(merged.syncedAgents?.[0]?.migratedSkills, ['tdd', 'retro'])
    assert.deepEqual(merged.syncedAgents?.[0]?.conflictSkills, [])
    assert.equal(countReportSyncedActions(merged), 2)
    assert.equal(merged.backupDir, '/home/.agents/.matt-deck-backups/20261219-110000')
    assert.equal(merged.syncedAgents?.length, 1)
  })
})
