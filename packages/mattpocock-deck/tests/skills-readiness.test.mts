// Flow-4 (#89): AgentReadinessCard deduplication & 4-state + unified Hermes, SkillInstallBar helpers,
// EnvSettingsView 3-section contraction (env/skills/settings), PrefsSection 5-setting direct write &
// read-only fallback, TemplatesSection collapsible & 3-way filter, and FS-09 saveAs one-step log export
// + 60s gesture-expiry degradation + headless / >8 MiB fallback.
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
  ChecksFeature: React.ComponentType<any>
  EnvSettingsView: React.ComponentType<any>
  SettingsFeature: React.ComponentType<any>
  PrefsSection: React.ComponentType<any>
  TemplatesSection: React.ComponentType<any>
  LogsSection: React.ComponentType<any>
  createClientStore: (opts?: any) => any
  tr: (locale: 'zh' | 'en', key: string, vars?: any) => string
  renderPrompt: (locale: 'zh' | 'en', id: string, vars?: any) => string
  readSkillItems: (raw: unknown) => any[]
  mergeReports: (prev: any, next: any) => any
  countReportSyncedActions: (report: any) => number
  formatAgentStatusBadge: (agent: any, isZh: boolean) => { text: string; tone: string }
  executeLogsSaveAsExport: (opts: any) => Promise<any>
  triggerPendingLogSaveSync: (opts: any) => Promise<any>
  parseHostPluginSettings: (raw: any) => any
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
          `export { ChecksFeature } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/checks/index.tsx'))};`,
          `export { EnvSettingsView } from ${JSON.stringify(path.join(PANEL_ROOT, 'shell/EnvSettingsView.tsx'))};`,
          `export { SettingsFeature } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/index.tsx'))};`,
          `export { PrefsSection } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/PrefsSection.tsx'))};`,
          `export { TemplatesSection } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/TemplatesSection.tsx'))};`,
          `export { LogsSection } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/LogsSection.tsx'))};`,
          `export { createClientStore } from ${JSON.stringify(path.join(PANEL_ROOT, 'state/store.ts'))};`,
          `export { tr, renderPrompt } from ${JSON.stringify(path.join(PANEL_ROOT, 'shell/i18n.ts'))};`,
          `export { readSkillItems, mergeReports, countReportSyncedActions, formatAgentStatusBadge } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/skills/skill-install.tsx'))};`,
          `export { executeLogsSaveAsExport, triggerPendingLogSaveSync, parseHostPluginSettings } from ${JSON.stringify(path.join(PANEL_ROOT, 'features/settings/settings-utils.ts'))};`,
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
        loader: { '.css': 'empty' },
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

describe('Flow-4 panel SSR & helpers: AgentReadinessCard, EnvSettingsView, Settings & saveAs log export', () => {
  test('FS-03/FS-18 AgentReadinessCard: removes duplicate global Agent dropdown, keeps read-only summary + settings/reset links + 4 states & unified Hermes', async () => {
    const { AgentReadinessCard } = await loadBundle()
    const baseProps = {
      locale: 'zh',
      agentCatalog: CATALOG,
      loading: false,
      syncing: false,
      error: null,
      onOpenSettings: () => {},
      onResetWorkspaceOverride: async () => {},
      onRefresh: () => {},
      onSyncSkills: async () => {},
      onCopySnippet: async () => {},
    }

    // 1. Ready state (27/27 + <wbr> path wrapping + NO duplicate global Agent select)
    const readyHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        workspaceOverride: { workspacePath: '/ws/demo', agent: 'codex', updatedAt: 1 },
        readiness: {
          agent: 'codex',
          defaultAgent: 'antigravity',
          workspaceOverrideAgent: 'codex',
          effectiveAgent: 'codex',
          effectiveSource: 'workspace-override',
          strategy: 'symlink',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.codex/skills',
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
    assert.ok(readyHtml.includes('data-testid="skills-open-settings-agent-link"'))
    assert.ok(readyHtml.includes('data-testid="checks-agent-override-reset"'))
    assert.ok(readyHtml.includes('<wbr/>'), 'paths must insert <wbr> after / separators')
    assert.equal(readyHtml.includes('checks-agent-selector'), false, 'duplicate global Agent dropdown must be removed')
    assert.equal(readyHtml.includes('<select'), false, 'AgentReadinessCard must not render a global Agent <select>')

    // 2. Needs-sync state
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

    // 3. Dir-missing state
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

    // 4a. Hermes not-configured manual-config state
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
          hermesConfigState: 'not-configured',
          canonicalDir: '/Users/dev/.agents/skills',
          targetDir: '/Users/dev/.hermes/skills',
          dirExists: true,
          totalCount: 27,
          canonicalReadyCount: 27,
          readyCount: 0,
          missingCount: 27,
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
    assert.ok(hermesHtml.includes('data-hermes-config-state="not-configured"'))
    assert.ok(hermesHtml.includes('data-testid="checks-agent-hermes-snippet"'))
    assert.ok(hermesHtml.includes('复制配置片段'))

    // 4b. Hermes configured + 27/27 ready state
    const hermesReadyHtml = renderToStaticMarkup(
      React.createElement(AgentReadinessCard, {
        ...baseProps,
        readiness: {
          agent: 'hermes',
          defaultAgent: 'hermes',
          workspaceOverrideAgent: null,
          effectiveAgent: 'hermes',
          effectiveSource: 'global-default',
          strategy: 'manual-config',
          hermesConfigState: 'configured',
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
          needsSync: false,
          status: 'ready',
        },
      }),
    )
    assert.ok(hermesReadyHtml.includes('data-readiness-status="ready"'))
    assert.ok(hermesReadyHtml.includes('data-hermes-config-state="configured"'))
    assert.ok(hermesReadyHtml.includes('Hermes 已配置 external_dirs'))

    // 4c. DSH shadowed state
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

  test('FS-18 SkillInstallBar helpers: unified Hermes configured/not-configured badge, readSkillItems & mergeReports', async () => {
    const { readSkillItems, mergeReports, countReportSyncedActions, formatAgentStatusBadge } = await loadBundle()

    assert.deepEqual(
      formatAgentStatusBadge(
        { agentId: 'hermes', strategy: 'manual-config', hermesConfigState: 'configured', readyCount: 27, missingCount: 0, totalCount: 27, unmigratedCount: 0, conflictCount: 0, symlinkBlockedCount: 0 },
        true,
      ),
      { text: 'hermes · 27/27', tone: 'is-ready' },
    )
    assert.deepEqual(
      formatAgentStatusBadge(
        { agentId: 'hermes', strategy: 'manual-config', hermesConfigState: 'configured', readyCount: 20, missingCount: 7, totalCount: 27, unmigratedCount: 0, conflictCount: 0, symlinkBlockedCount: 0 },
        true,
      ),
      { text: 'hermes · 待同步 7', tone: 'is-pending' },
    )
    assert.deepEqual(
      formatAgentStatusBadge(
        { agentId: 'hermes', strategy: 'manual-config', hermesConfigState: 'not-configured', readyCount: 0, missingCount: 27, totalCount: 27, unmigratedCount: 0, conflictCount: 0, symlinkBlockedCount: 0 },
        true,
      ),
      { text: 'hermes · 需手动配置', tone: 'is-info' },
    )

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
    assert.equal(countReportSyncedActions(merged), 2)
  })

  test('FS-03/FS-08/FS-09 EnvSettingsView: 3 clean sections, zero All tab / LocalSettingsCard / PR Checks / duplicate onboarding / duplicate Agent dropdown', async () => {
    const { EnvSettingsView, createClientStore, tr, renderPrompt } = await loadBundle()
    const store = createClientStore({ initialEnvSettingsSection: 'env', initialHostLocale: 'zh' })
    store.setActiveWorkspace('/ws/demo', 'follow', 1)

    const stubApi = { call: async () => ({ ok: true, data: {} }), exportLogs: async () => ({ ok: true, data: {} }), getSwitchEpoch: () => 1 }
    const stubRpc = { invoke: async () => ({}), request: async () => ({ ok: true, data: {} }), dispose: () => {} }
    const makeFeatureProps = (extra: Record<string, unknown> = {}) => ({
      store,
      api: stubApi,
      rpc: stubRpc,
      host: {
        locale: 'zh-CN',
        settings: { get: async () => ({}), set: async () => {}, onDidChange: () => ({ dispose: () => {} }) },
        files: { saveAs: async () => ({ status: 'saved' as const }) },
        initWorkspaces: async () => [],
        subscribeWorkspaceChanges: () => () => {},
        openFile: () => false,
        openExternal: () => false,
        dispose: () => {},
      },
      sync: { refreshCurrent: async () => {}, updatePref: async () => true, removePref: async () => true },
      locale: 'zh' as const,
      tr: (k: string, vars?: any) => tr('zh', k, vars),
      renderPrompt: (id: string, vars?: any) => renderPrompt('zh', id, vars),
      activeCwd: '/ws/demo',
      flashToast: () => {},
      deliverPrompt: async () => ({ ok: true, via: 'new-session' }),
      navigateTab: () => {},
      agentCatalog: CATALOG,
      onSetDefaultAgent: async () => true,
      onOpenWorkspacePreset: () => {},
      onResetWorkspaceOverride: async () => {},
      onReopenOnboarding: async () => {},
      onboardingState: { passedCount: 2, regressed: false },
      ...extra,
    })

    const html = renderToStaticMarkup(
      React.createElement(EnvSettingsView, {
        section: 'settings',
        anchor: null,
        skillsListEpoch: 0,
        featureProps: makeFeatureProps(),
        onSelectSection: () => {},
        onBack: () => {},
        onRefreshAll: () => {},
        onSkillsInstalled: () => {},
      }),
    )

    // 3 sections only, zero "All" subtab, zero LocalSettingsCard / DSH raw json, zero PR Checks button
    assert.ok(html.includes('data-testid="env-settings-tab-env"'))
    assert.ok(html.includes('data-testid="env-settings-tab-skills"'))
    assert.ok(html.includes('data-testid="env-settings-tab-settings"'))
    for (const dead of [
      'settings-subtab-bar',
      'settings-section-all',
      'local-settings-card',
      'local-settings-raw-json',
      'prefs-refresh-btn',
      'logs-refresh-btn',
      'checks-open-orca-pr-checks-btn',
      'checks-agent-selector',
      'settings-reopen-onboarding-btn',
    ]) {
      assert.equal(html.includes(`data-testid="${dead}"`), false, `dead testid "${dead}" must not exist`)
    }

    // Exactly ONE onboarding reentry across all 3 sections
    assert.equal((html.match(/data-testid="env-onboarding-reentry"/g) ?? []).length, 1, 'exactly one onboarding reentry')
    assert.ok(html.includes('data-testid="backend-switch-toggle"'), 'backend defaults to collapsed single-row toggle')
    assert.ok(html.includes('data-testid="checks-run-vm-doctor-btn"'), 'vmDoctor button retained')

    // Settings 3 groups: Prefs (3-state locale + 5 high-freq settings + advanced summary), Templates (collapsed), Logs
    for (const id of [
      'pref-locale-follow',
      'pref-locale-zh',
      'pref-locale-en',
      'pref-default-agent-select',
      'pref-setting-launchSurface',
      'pref-setting-defaultDeliveryMode',
      'pref-setting-dispatchAutoFocus',
      'pref-setting-notificationsEnabled',
      'pref-host-advanced-summary',
      'templates-group-toggle',
      'logs-group-toggle',
    ]) {
      assert.ok(html.includes(`data-testid="${id}"`), `missing settings control ${id}`)
    }
    assert.ok(html.includes('data-testid="prompt-templates-section" data-open="false"'), 'Templates collapsed by default')

    // Regressed onboarding floats to TOP of env section as warning Callout
    const regressedHtml = renderToStaticMarkup(
      React.createElement(EnvSettingsView, {
        section: 'env',
        anchor: null,
        skillsListEpoch: 0,
        featureProps: makeFeatureProps({ onboardingState: { passedCount: 1, regressed: true } }),
        onSelectSection: () => {},
        onBack: () => {},
        onRefreshAll: () => {},
        onSkillsInstalled: () => {},
      }),
    )
    const reentryIdx = regressedHtml.indexOf('data-testid="env-onboarding-reentry"')
    const backendIdx = regressedHtml.indexOf('data-testid="backend-selector-section"')
    assert.ok(reentryIdx > 0 && backendIdx > reentryIdx, 'regressed onboarding Callout must float above BackendSelectorSection')
    assert.ok(regressedHtml.includes('ms-env-onb-regressed'))

    // Deep-link filter='templates' auto-expands TemplatesSection
    const deepStore = createClientStore({ initialEnvSettingsSection: 'settings', initialEnvSettingsAnchor: 'templates' })
    deepStore.setActiveWorkspace('/ws/demo', 'follow', 1)
    const tplDeepHtml = renderToStaticMarkup(
      React.createElement(EnvSettingsView, {
        section: 'settings',
        anchor: 'templates',
        skillsListEpoch: 0,
        featureProps: makeFeatureProps({ store: deepStore }),
        onSelectSection: () => {},
        onBack: () => {},
        onRefreshAll: () => {},
        onSkillsInstalled: () => {},
      }),
    )
    assert.ok(tplDeepHtml.includes('data-testid="prompt-templates-section" data-open="true"'))
    assert.ok(tplDeepHtml.includes('data-testid="tpl-filter-overridden"'))
    assert.ok(tplDeepHtml.includes('data-testid="tpl-filter-actions"'))
    assert.ok(tplDeepHtml.includes('data-testid="tpl-filter-all"'))
  })

  test('FS-08 PrefsSection: gracefully degrades to read-only when host.settings bridge is absent & parses all 9 host settings', async () => {
    const { PrefsSection, parseHostPluginSettings } = await loadBundle()
    const parsed = parseHostPluginSettings({
      defaultAgent: 'codex',
      launchSurface: 'chat',
      defaultDeliveryMode: 'ticket-worktree',
      dispatchAutoFocus: false,
      notificationsEnabled: false,
      dataDir: '/custom/deck',
      defaultModel: 'o3',
      defaultEffort: 'high',
      deliveryAutoEnter: false,
    })
    assert.deepEqual(parsed, {
      defaultAgent: 'codex',
      launchSurface: 'chat',
      defaultDeliveryMode: 'ticket-worktree',
      dispatchAutoFocus: false,
      notificationsEnabled: false,
      dataDir: '/custom/deck',
      defaultModel: 'o3',
      defaultEffort: 'high',
      deliveryAutoEnter: false,
    })

    const readonlyHtml = renderToStaticMarkup(
      React.createElement(PrefsSection, {
        locale: 'zh',
        tr: (k: string) => k,
        prefs: { locale: 'zh' },
        prefsEntries: {},
        hostLocale: 'zh',
        busyKey: null,
        hostSettings: parsed,
        hostSettingsEditable: false,
        onUpdatePref: async () => {},
        onRemovePref: async () => {},
      }),
    )
    assert.ok(readonlyHtml.includes('data-testid="pref-host-settings-readonly"'))
    assert.ok(/data-testid="pref-locale-follow"[^>]*aria-pressed="true"/.test(readonlyHtml), 'missing locale pref selects Follow Orca')
    assert.ok(readonlyHtml.includes('/custom/deck'))
    assert.ok(readonlyHtml.includes('o3'))
    assert.ok(readonlyHtml.includes('high'))
  })

  test('FS-09 saveAs log export: one-step saved, cancelled 60s retry, gesture-expiry sync save, 60s expiry, headless & >8 MiB fallback', async () => {
    const { executeLogsSaveAsExport, triggerPendingLogSaveSync } = await loadBundle()
    const baseData = {
      exportPath: '/tmp/deck/cache/logs/diag-2026.log',
      sizeBytes: 2048,
      content: 'sanitized diagnostic log body',
      suggestedName: 'deck-diag-2026.log',
    }

    // 1. One-step saveAs -> saved
    let savedArgs: any = null
    const resSaved = await executeLogsSaveAsExport({
      data: baseData,
      filesBridge: {
        saveAs: async (opts: any) => {
          savedArgs = opts
          return { status: 'saved' }
        },
      },
      hasUserActivation: true,
    })
    assert.equal(resSaved.kind, 'saved')
    assert.equal(savedArgs.suggestedName, 'deck-diag-2026.log')
    assert.equal(savedArgs.data, 'sanitized diagnostic log body')

    // 2. User cancels native dialog -> stages 60s retry buffer
    const resCancelled = await executeLogsSaveAsExport({
      data: baseData,
      filesBridge: { saveAs: async () => ({ status: 'cancelled' }) },
      hasUserActivation: true,
      now: () => 10_000,
    })
    assert.equal(resCancelled.kind, 'cancelled')
    assert.equal(resCancelled.pending.expiresAt, 70_000)

    // 3a. Gesture expired via userActivation === false -> stages 60s buffer without calling saveAs
    let calledOnExpired = 0
    const resExpiredUA = await executeLogsSaveAsExport({
      data: baseData,
      filesBridge: {
        saveAs: async () => {
          calledOnExpired += 1
          return { status: 'saved' }
        },
      },
      hasUserActivation: false,
      now: () => 20_000,
    })
    assert.equal(resExpiredUA.kind, 'gesture-expired')
    assert.equal(calledOnExpired, 0)
    assert.equal(resExpiredUA.pending.expiresAt, 80_000)

    // 3b. Gesture expired via host rejection code='not_permitted' -> stages 60s buffer
    const resNotPermitted = await executeLogsSaveAsExport({
      data: baseData,
      filesBridge: {
        saveAs: async () => {
          const err = Object.assign(new Error('User gesture required'), { code: 'not_permitted' })
          throw err
        },
      },
      hasUserActivation: true,
      now: () => 30_000,
    })
    assert.equal(resNotPermitted.kind, 'gesture-expired')

    // 3c. Second click triggers saveAs SYNCHRONOUSLY (0 await before saveAs call!)
    let syncCalled = false
    const pendingPromise = triggerPendingLogSaveSync({
      pending: resExpiredUA.pending,
      filesBridge: {
        saveAs: () => {
          syncCalled = true
          return Promise.resolve({ status: 'saved' })
        },
      },
      now: () => 50_000,
    })
    assert.equal(syncCalled, true, 'saveAs must be invoked synchronously before any await')
    const secondOutcome = await pendingPromise
    assert.equal(secondOutcome.kind, 'saved')

    // 3d. Pending buffer expired past 60s -> degrades cleanly to fallback exportPath
    const expiredOutcome = await triggerPendingLogSaveSync({
      pending: resExpiredUA.pending,
      filesBridge: { saveAs: async () => ({ status: 'saved' }) },
      now: () => 90_000,
    })
    assert.equal(expiredOutcome.kind, 'fallback')
    assert.equal(expiredOutcome.data.exportPath, baseData.exportPath)

    // 4a. Headless (no files.saveAs) -> degrades to exportPath
    const headlessOutcome = await executeLogsSaveAsExport({
      data: baseData,
      filesBridge: null,
    })
    assert.equal(headlessOutcome.kind, 'fallback')
    assert.equal(headlessOutcome.reason, 'no-bridge')
    assert.equal(headlessOutcome.data.exportPath, baseData.exportPath)

    // 4b. Over 8 MiB (contentOmitted: true) -> degrades to exportPath
    const hugeOutcome = await executeLogsSaveAsExport({
      data: { exportPath: baseData.exportPath, sizeBytes: 10 * 1024 * 1024, contentOmitted: true },
      filesBridge: { saveAs: async () => ({ status: 'saved' }) },
    })
    assert.equal(hugeOutcome.kind, 'fallback')
    assert.equal(hugeOutcome.reason, 'content-omitted')
  })
})
