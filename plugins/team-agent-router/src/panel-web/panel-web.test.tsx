/** @jsx h */
/** @jsxFrag Fragment */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerMod from '../worker'
import type {
  MemberSummary,
  NavigationIntent,
  OrcaAgentCatalog,
  RouterConfigData,
  RouterStatusSnapshot,
} from '../protocol'
import { h, findByTestId, renderToHtml, textOfVNode } from './ui-runtime'
import {
  applyHostTheme,
  createTarRpcClient,
  isPanelVisibleForNavigation,
  readHostTheme,
  sanitizeRpcInput,
  type Disposable,
  type TarFrameApi,
} from './bridge'
import { createTarPanelController } from './state'
import { TarPanelApp } from './App'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..', '..')

function makeAgentCatalog(): OrcaAgentCatalog {
  return {
    probedAt: Date.now(),
    source: 'orca-cli',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'claude-opus-4-6',
            resolvedModel: 'claude-opus-4-6',
            label: 'Claude Opus 4.6',
            description: 'Deep reasoning model',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'max', label: 'Max' },
            ],
            chatEfforts: [{ value: 'ultracode', label: 'UltraCode' }],
            effortsKnown: true,
          },
          {
            id: 'claude-sonnet-4-6',
            resolvedModel: 'claude-sonnet-4-6',
            label: 'Claude Sonnet 4.6',
            description: 'Fast execution model',
            isDefault: false,
            defaultEffort: 'medium',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'dsh',
        name: 'DeepSeek Harness',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'deepseek-v4',
            resolvedModel: 'deepseek-v4',
            label: 'DeepSeek V4',
            description: 'Chat-only model/effort',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'high', label: 'High' },
            ],
          },
        ],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: false,
        unavailableReason: 'notSignedIn',
        supportsModel: true,
        models: [],
      },
    ],
  }
}

function makeConfig(): RouterConfigData {
  return {
    version: 4,
    defaultWorkspaceIsolation: 'current',
    prompts: {
      fallbackMode: 'always-include',
      sources: [
        {
          id: 'src-custom',
          mode: 'link',
          enabled: true,
          path: '/tmp/custom-prompts',
          namespace: 'custom',
          label: 'Custom Pack',
        },
      ],
    },
    routing: {
      autoInitialized: true,
      defaultAgent: 'claude',
      tracks: {
        deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'max', worktreeMode: 'current' },
        balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high', worktreeMode: 'current' },
        execution: { agent: 'claude', model: 'claude-sonnet-4-6', effort: 'medium', worktreeMode: 'new-child' },
      },
      divisions: { testing: 'balanced' },
      agents: {},
    },
  }
}

function makeMembers(): MemberSummary[] {
  return [
    {
      key: 'builtin/reviewer',
      roleKey: 'builtin/reviewer',
      slug: 'reviewer',
      name: '代码评审专家',
      division: 'builtin',
      description: '专注正确性与安全评审',
      origin: 'builtin',
      layer: 'L0',
      implementation: false,
      recommendedTrack: 'balanced',
      recommendedAgent: 'claude',
      recommendedModel: 'claude-opus-4-6',
      recommendedEffort: 'high',
      workspaceIsolation: 'current',
      worktreeMode: 'current',
      workspaceStrategy: 'inherit',
      writeTools: false,
    },
    {
      key: 'custom/perf-auditor',
      roleKey: 'custom/perf-auditor',
      slug: 'perf-auditor',
      name: '性能优化顾问',
      division: 'custom',
      description: '分析热点与内存分配',
      origin: 'link:src-custom',
      layer: 'L1',
      implementation: false,
      recommendedTrack: 'deep',
      recommendedAgent: 'dsh',
      recommendedModel: 'deepseek-v4',
      recommendedEffort: 'high',
      workspaceIsolation: 'current',
      worktreeMode: 'current',
      workspaceStrategy: 'inherit',
      writeTools: false,
    },
    {
      key: 'builtin/implementer',
      roleKey: 'builtin/implementer',
      slug: 'implementer',
      name: '工程实现专家',
      division: 'builtin',
      description: '专注代码落地与验证',
      origin: 'override',
      layer: 'L2',
      implementation: true,
      recommendedTrack: 'execution',
      recommendedAgent: 'claude',
      recommendedModel: 'claude-sonnet-4-6',
      recommendedEffort: 'medium',
      workspaceIsolation: 'new-child',
      worktreeMode: 'new-child',
      workspaceStrategy: 'worktree',
      writeTools: true,
    },
  ]
}

interface MockFixtureOptions {
  hostKind?: 'local' | 'paired-server' | 'ssh' | 'wsl'
  pendingNavigationIntent?: NavigationIntent | null
  bootstrapThrows?: string | null
}

function createMockPanelHarness(opts: MockFixtureOptions = {}) {
  const hostKind = opts.hostKind ?? 'local'
  const agentCatalog = makeAgentCatalog()
  let config = makeConfig()
  const members = makeMembers()
  const calls: Array<{ route: string; input: Record<string, unknown> }> = []
  const copied: string[] = []
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const themeListeners = new Set<(payload: { colorScheme: 'light' | 'dark' }) => void>()
  let rulesState: Record<string, unknown> = hostKind === 'local'
    ? {
        ok: true,
        state: 'not-installed',
        filePath: '/tmp/ws/AGENTS.md',
        snippet: '<!-- team-agent-router:rules:start v1 -->\n## Team Agent Router\n<!-- team-agent-router:rules:end -->',
      }
    : {
        ok: true,
        remoteReadOnly: true,
        state: 'remote-readonly',
        hostId: 'ssh:prod',
        snippet: '<!-- team-agent-router:rules:start v1 -->\n## Team Agent Router\n<!-- team-agent-router:rules:end -->',
      }

  const buildStatus = (): RouterStatusSnapshot => ({
    ok: true,
    pluginVersion: '0.5.0',
    dataDir: '/tmp/tar-data',
    ipcPort: 19876,
    focusedWorkspace: {
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      hostId: hostKind === 'local' ? 'local' : `${hostKind}:remote-1`,
      name: 'Orca-plugin',
      branch: 'mm-zcx/tar-v05-t1-99',
      path: '/tmp/ws',
    },
    environmentCapability: {
      hostKind,
      hostId: hostKind === 'local' ? 'local' : `${hostKind}:remote-1`,
      serverName: hostKind === 'paired-server' ? 'gpu-box' : null,
      workspacePath: '/tmp/ws',
      isGitRepo: true,
      quickDispatchAllowed: hostKind === 'local',
      canScanLocalManifest: hostKind === 'local',
      canScanLocalL3Prompts: hostKind === 'local',
      manifestUnavailableReason: hostKind === 'local' ? null : 'remote_environment_unavailable',
      degradedCapabilities: hostKind === 'local' ? [] : ['quickDispatch', 'readonlyManifest', 'localL3Prompts'],
      prohibitedClaims: [],
    },
    defaultWorkspaceIsolation: 'current',
    migrationState: {
      schemaVersion: 5,
      status: 'completed',
      completedAt: '2026-12-20T00:00:00.000Z',
      upgradedFromV03: false,
      showLegacyWeeklyAutomationNotice: false,
    },
    catalogSummary: {
      totalMembers: members.length,
      divisions: [
        { name: 'builtin', label: '内置角色', labelEn: 'Builtin', tagline: null, count: 2 },
        { name: 'custom', label: '自定义', labelEn: 'Custom', tagline: null, count: 1 },
      ],
      sourceCount: config.prompts.sources.length,
    },
    skillProjection: {
      status: 'needs-attention',
      readyCount: 1,
      totalBundledCount: 2,
      issueCount: 1,
      installedAgents: ['claude', 'antigravity', 'dsh', 'hermes'],
      retiredSkillCount: 1,
      dshShadowedCount: 1,
    },
    orchestration: {
      runsOk: true,
      workersOk: true,
      runCount: 1,
      workerCount: 2,
      runs: [{ id: 'run-alpha', status: 'active', objective: 'Implement v0.5 slimming' }],
      workers: [
        { dispatchId: 'ctx_term', agent: 'claude', state: 'working', terminalId: 'term-9', taskTitle: 'Terminal Worker' },
        { dispatchId: 'ctx_chat', agent: 'dsh', state: 'waiting', terminalId: null, workspaceId: 'ws-1', taskTitle: 'Pure Chat Worker' },
      ],
    },
    routing: config.routing,
    agentCatalog,
    manifestCacheSize: 2,
    recentStats: {},
    liveAgents: [
      {
        terminalId: 'term-1',
        title: 'Claude Terminal',
        agent: 'claude',
        state: 'working',
        stateStartedAt: Date.now() - 45_000,
        task: { title: 'Inspect panel CSS' },
      },
      {
        terminalId: null,
        title: 'DSH Pure Chat',
        agent: 'dsh',
        state: 'waiting',
        stateStartedAt: Date.now() - 12_000,
        sessionId: 'chat-sess-1',
      },
    ],
  })

  const skillProjectionFull = {
    canonicalRoot: '/Users/demo/.agents/skills',
    installedAgents: ['claude', 'antigravity', 'dsh', 'hermes'],
    readyCount: 1,
    totalBundledCount: 2,
    issueCount: 1,
    status: 'needs-attention',
    bundledSkills: [
      {
        name: 'team-router',
        ownership: 'bundled',
        evolved: true,
        canonicalStatus: 'evolved',
        agents: [
          { agentId: 'claude', strategy: 'symlink', status: 'synced' },
          { agentId: 'antigravity', strategy: 'symlink', status: 'synced' },
          { agentId: 'dsh', strategy: 'reads-canonical', status: 'reads-canonical' },
          { agentId: 'hermes', strategy: 'manual-config', status: 'manual-config' },
        ],
      },
      {
        name: 'team-role',
        ownership: 'bundled',
        evolved: false,
        canonicalStatus: 'conflict',
        agents: [
          { agentId: 'claude', strategy: 'symlink', status: 'symlink-blocked' },
        ],
      },
    ],
    managedSkills: [],
    retiredSkills: [{ name: 'team-on', status: 'deprecated-modified', path: '/Users/demo/.agents/skills/team-on' }],
    dshShadowedSkills: ['team-router'],
    hermesConfig: {
      targetDir: '~/.hermes',
      configHint: 'Add ~/.agents/skills to ~/.hermes/config.yaml',
      configSnippet: 'skills:\n  paths:\n    - ~/.agents/skills',
    },
  }

  function assertStrictJsonValue(val: unknown): void {
    if (val === null) return
    const t = typeof val
    if (t === 'string' || t === 'boolean') return
    if (t === 'number') {
      if (!Number.isFinite(val)) throw new Error('input: Invalid input')
      return
    }
    if (Array.isArray(val)) {
      for (const item of val) assertStrictJsonValue(item)
      return
    }
    if (t === 'object') {
      for (const v of Object.values(val as Record<string, unknown>)) {
        assertStrictJsonValue(v)
      }
      return
    }
    throw new Error('input: Invalid input')
  }

  let pendingIntentConsumed = false
  const frame: TarFrameApi = {
    plugin: {
      async request<TOutput>(route: string, input: Record<string, unknown> = {}): Promise<TOutput> {
        if (input !== undefined) assertStrictJsonValue(input)
        calls.push({ route, input })
        if (route === 'router.bootstrap') {
          if (opts.bootstrapThrows) throw new Error(opts.bootstrapThrows)
          const intent = !pendingIntentConsumed ? (opts.pendingNavigationIntent ?? null) : null
          pendingIntentConsumed = true
          return {
            ok: true,
            status: buildStatus(),
            catalog: {
              ok: true,
              query: String(input.query || ''),
              division: input.division ? String(input.division) : null,
              totalCatalogMembers: members.length,
              divisions: buildStatus().catalogSummary.divisions,
              members,
            },
            config,
            agentCatalog,
            pendingNavigationIntent: intent,
            skillProjection: skillProjectionFull,
            rulesOptIn: rulesState,
          } as unknown as TOutput
        }
        if (route === 'router.intent.ack') {
          return { ok: true, acknowledged: true } as unknown as TOutput
        }
        if (route === 'router.roster.search') {
          const q = String(input.query || '').trim()
          const div = String(input.division || '').trim()
          const filtered = members.filter(
            (m) => (!q || m.name.includes(q) || m.key.includes(q)) && (!div || m.division === div),
          )
          return {
            ok: true,
            query: q,
            division: div || null,
            totalCatalogMembers: members.length,
            divisions: buildStatus().catalogSummary.divisions,
            members: filtered,
          } as unknown as TOutput
        }
        if (route === 'router.roster.detail') {
          return {
            ok: true,
            member: members.find((m) => m.key === input.agentKey) || members[0],
            personaMarkdown: `# Persona for ${String(input.agentKey)}\nFocus on correctness.`,
          } as unknown as TOutput
        }
        if (route === 'router.roster.manage') {
          return { ok: true, sources: config.prompts.sources, totalMembers: members.length } as unknown as TOutput
        }
        if (route === 'router.roster.reload') {
          return { ok: true, reloaded: true, totalMembers: members.length } as unknown as TOutput
        }
        if (route === 'router.quickDispatch') {
          return {
            ok: true,
            dispatch: {
              id: 'qd-1',
              agent: String(input.agent || 'claude'),
              surface: input.surface ? String(input.surface) : 'chat',
              focusHint: 'Focused new session',
            },
            fidelityAdjustments: [],
          } as unknown as TOutput
        }
        if (route === 'router.routing.probe') {
          return { ok: true, agentCatalog } as unknown as TOutput
        }
        if (route === 'router.routing.autoRecommend') {
          return { ok: true, config, agentCatalog } as unknown as TOutput
        }
        if (route === 'router.routing.set') {
          const patch = (input.patch || {}) as { routing?: Partial<RouterConfigData['routing']> }
          if (patch.routing?.agents) {
            config = {
              ...config,
              routing: {
                ...config.routing,
                agents: { ...config.routing.agents, ...(patch.routing.agents as RouterConfigData['routing']['agents']) },
              },
            }
          }
          return { ok: true, config } as unknown as TOutput
        }
        if (route === 'router.skillsSync') {
          return { ok: true, snapshot: skillProjectionFull } as unknown as TOutput
        }
        if (route === 'router.rulesOptIn') {
          if (input.action === 'write') {
            rulesState = { ...rulesState, ok: true, state: 'installed' }
          } else if (input.action === 'remove') {
            rulesState = { ...rulesState, ok: true, state: 'not-installed' }
          }
          return rulesState as unknown as TOutput
        }
        if (route === 'router.dismissMigrationNotice') {
          return {
            ok: true,
            migrationState: {
              schemaVersion: 5,
              status: 'completed',
              showLegacyWeeklyAutomationNotice: false,
            },
          } as unknown as TOutput
        }
        if (route === 'router.statusRefresh') {
          return buildStatus() as unknown as TOutput
        }
        if (route === 'router.focusSession') {
          if (input.terminalId) {
            return { ok: true, focused: true, mode: 'terminal' } as unknown as TOutput
          }
          return {
            ok: true,
            focused: true,
            mode: 'workspace',
            hint: '已切换到对应工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格',
          } as unknown as TOutput
        }
        return { ok: true } as unknown as TOutput
      },
      on(event: string, listener: (payload: unknown) => void): Disposable {
        const set = listeners.get(event) || new Set()
        set.add(listener)
        listeners.set(event, set)
        return { dispose() { set.delete(listener) } }
      },
    },
    on(_event: 'theme', listener: (payload: { colorScheme: 'light' | 'dark' }) => void): Disposable {
      themeListeners.add(listener)
      return { dispose() { themeListeners.delete(listener) } }
    },
  }

  const rpc = createTarRpcClient(frame, {
    copyText: async (text) => {
      copied.push(text)
      return true
    },
  })
  const controller = createTarPanelController(rpc, { initialTheme: 'light' })

  const emitEvent = (event: string, payload: unknown) => {
    for (const fn of listeners.get(event) || []) fn(payload)
  }
  const emitTheme = (colorScheme: 'light' | 'dark') => {
    for (const fn of themeListeners) fn({ colorScheme })
  }

  return { controller, calls, copied, emitEvent, emitTheme }
}

// =========================================================================
// 1. Build Artifacts & Host-Fit Hygiene Gates
// =========================================================================

test('panel build artifacts satisfy self-containment, host CSS vars, and zero-legacy gates', async () => {
  const panelDir = path.join(PLUGIN_ROOT, 'panel')
  const [html, js, css] = await Promise.all([
    fs.readFile(path.join(panelDir, 'index.html'), 'utf8'),
    fs.readFile(path.join(panelDir, 'app.js'), 'utf8'),
    fs.readFile(path.join(panelDir, 'app.css'), 'utf8'),
  ])

  assert.ok(html.includes('./app.js') && html.includes('./app.css'))
  assert.ok(!/type\s*=\s*["']?module/i.test(html), 'index.html must not use type=module')
  assert.ok(!/https?:\/\//i.test(html), 'index.html must not load external CDN resources')
  assert.ok(!/https?:\/\//i.test(css), 'app.css must not load external CDN fonts or stylesheets')
  assert.ok(!/\bapprovalToken\b/.test(js), 'app.js must not contain legacy approvalToken')
  assert.ok(!/Team:\s*(?:ON|OFF)\b/.test(js), 'app.js must not contain legacy Team: ON/OFF toggle')

  for (const cssVar of ['--orca-background', '--orca-foreground', '--orca-card', '--orca-border', '--orca-primary', '--orca-destructive']) {
    assert.ok(css.includes(cssVar), `app.css must consume Orca host variable ${cssVar}`)
  }
})

// =========================================================================
// 2. 4-Tab Shell Convergence (roster / routing / skills / status)
// =========================================================================

test('panel shell converges to 4 tabs (roster, routing, skills, status)', async () => {
  const { controller } = createMockPanelHarness()
  await controller.bootstrap()
  const tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'tar-tab-roster'))
  assert.ok(findByTestId(tree, 'tar-tab-routing'))
  assert.ok(findByTestId(tree, 'tar-tab-skills'))
  assert.ok(findByTestId(tree, 'tar-tab-status'))
  assert.equal(findByTestId(tree, 'tar-tab-skillopt'), null)
})

// =========================================================================
// 3. Honest States (Loading / Error) & Theme Mirroring
// =========================================================================

test('panel distinguishes loading and bootstrap error states honestly without disguising errors as empty', async () => {
  const { controller } = createMockPanelHarness({ bootstrapThrows: 'IPC connection refused' })
  // Initial loading state
  const loadingTree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(loadingTree, 'tar-panel-loading'))

  // After failed bootstrap -> explicit error state, never empty roster
  await controller.bootstrap()
  const errTree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(errTree, 'tar-panel-error'))
  assert.ok(textOfVNode(errTree).includes('IPC connection refused'))
  assert.equal(findByTestId(errTree, 'roster-empty-state'), null)

  // Host theme helpers mirror html.dark -> html[data-theme]
  const fakeDoc = {
    documentElement: {
      classList: { contains: (c: string) => c === 'dark' },
      dataset: {} as Record<string, string>,
    },
  } as unknown as Document
  assert.equal(readHostTheme(fakeDoc), 'dark')
  applyHostTheme('dark', fakeDoc)
  assert.equal(fakeDoc.documentElement.dataset.theme, 'dark')
})

// =========================================================================
// 4. Navigation Handshake (bootstrap pendingNavigationIntent + live 300ms ACK)
// =========================================================================

test('bootstrap consumes pendingNavigationIntent and live router.navigate sends router.intent.ack only when visible', async () => {
  const now = Date.now()
  const { controller, calls, emitEvent } = createMockPanelHarness({
    pendingNavigationIntent: {
      id: 'intent-cold-1',
      view: 'status',
      filter: 'cooldowns',
      createdAt: now,
      expiresAt: now + 15_000,
    },
  })

  await controller.bootstrap()
  assert.equal(controller.getState().activeView, 'status')

  // Live navigate when visible -> switches view & immediately sends router.intent.ack
  let visible = true
  const sub = controller.attachHostEvents({ isVisible: () => visible })
  emitEvent('router.navigate', {
    id: 'intent-live-2',
    view: 'skills',
    createdAt: now,
    expiresAt: now + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(controller.getState().activeView, 'skills')
  assert.ok(calls.some((c) => c.route === 'router.intent.ack' && c.input.id === 'intent-live-2'))

  // Live navigate when hidden -> does NOT ack so worker can enter 15s guide state
  visible = false
  emitEvent('router.navigate', {
    id: 'intent-hidden-3',
    view: 'status',
    createdAt: now,
    expiresAt: now + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(controller.getState().activeView, 'skills')
  assert.equal(calls.some((c) => c.route === 'router.intent.ack' && c.input.id === 'intent-hidden-3'), false)

  // Visibility guard helper checks hidden document and zero-width window
  assert.equal(isPanelVisibleForNavigation({ hidden: true }, { innerWidth: 400 }), false)
  assert.equal(isPanelVisibleForNavigation({ hidden: false }, { innerWidth: 0 }), false)
  assert.equal(isPanelVisibleForNavigation({ hidden: false }, { innerWidth: 360 }), true)

  sub.dispose()
})

// =========================================================================
// 5. Roster View: Search, Layers, L1 Sources, Quick & Confirm Dispatch, Q4=B
// =========================================================================

test('roster view supports CJK search, layer filter, L1 source management, Quick/Confirm Dispatch, and Q4=B remote lock', async () => {
  // Local workspace flow
  const { controller, calls } = createMockPanelHarness({ hostKind: 'local' })
  await controller.bootstrap()

  // Layer filter L1 shows only custom/perf-auditor
  controller.setState({ rosterLayerFilter: 'L1' })
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'roster-item-custom/perf-auditor'))
  assert.equal(findByTestId(tree, 'roster-item-builtin/reviewer'), null)

  // Role detail preview & CJK search
  controller.setState({ rosterLayerFilter: 'all' })
  await controller.searchRoster('评审')
  assert.ok(calls.some((c) => c.route === 'router.roster.search' && c.input.query === '评审'))
  await controller.selectRole('builtin/reviewer')
  assert.ok(controller.getState().personaMarkdown?.includes('builtin/reviewer'))

  // Confirm Dispatch drawer with dsh -> automatically suggests chat surface
  const perfMember = makeMembers()[1]
  controller.openConfirmDrawer(perfMember)
  assert.equal(controller.getState().confirmDrawer.open, true)
  assert.equal(controller.getState().confirmDrawer.surface, 'chat')
  controller.updateConfirmDrawer({ taskDescription: '分析慢查询路径', workspaceIsolation: 'new-child' })
  await controller.submitConfirmDispatch()
  const qdCall = calls.find((c) => c.route === 'router.quickDispatch')
  assert.ok(qdCall)
  assert.equal(qdCall.input.surface, 'chat')
  assert.equal(qdCall.input.workspaceIsolation, 'new-child')

  // L1 prompt source import / toggle / remove
  controller.setState({ sourceImportPath: '/tmp/new-pack', sourceImportMode: 'snapshot', sourceImportNamespace: 'ops' })
  await controller.importPromptSource()
  await controller.togglePromptSource('src-custom', false)
  await controller.removePromptSource('src-custom')
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'import'))
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'toggle'))
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'remove'))

  // Remote workspace Q4=B hard-disables Quick & Confirm Dispatch
  const remote = createMockPanelHarness({ hostKind: 'paired-server' })
  await remote.controller.bootstrap()
  tree = <TarPanelApp state={remote.controller.getState()} controller={remote.controller} />
  assert.ok(findByTestId(tree, 'remote-degraded-banner'))
  const quickBtn = findByTestId(tree, 'quick-dispatch-btn')
  const confirmBtn = findByTestId(tree, 'confirm-dispatch-open-btn')
  assert.equal(quickBtn?.props.disabled, true)
  assert.equal(confirmBtn?.props.disabled, true)
})

// =========================================================================
// 6. Routing View: 3-Track Config, Live Probe, chatEfforts/dsh, P2 Prefill
// =========================================================================

test('routing view renders surface constraints, probes agents, auto-recommends, and handles P2 prefill', async () => {
  const { controller, calls } = createMockPanelHarness()
  await controller.bootstrap()

  // Prefill from P2 switches to routing view without saving immediately
  controller.prefillRoleOverride('prompt:builtin/implementer', {
    track: 'balanced',
    agent: 'claude',
    model: 'claude-opus-4-6',
  })
  assert.equal(controller.getState().activeView, 'routing')
  assert.equal(controller.getState().overrideDraft.memberKey, 'builtin/implementer')
  assert.equal(calls.some((c) => c.route === 'router.routing.set'), false)

  const tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const html = renderToHtml(tree)
  assert.ok(html.includes('chatEfforts'))
  assert.ok(html.includes('dsh'))
  assert.ok(html.includes('ultracode'))

  await controller.probeAgents()
  await controller.autoRecommendTracks()
  await controller.saveTracks()
  await controller.saveRoleOverride()
  assert.ok(calls.some((c) => c.route === 'router.routing.probe'))
  assert.ok(calls.some((c) => c.route === 'router.routing.autoRecommend'))
  assert.ok(calls.some((c) => c.route === 'router.routing.set'))
})

// =========================================================================
// 7. Skills & Status Views: 4-Agent Projection, Adopt Ownership, AGENTS.md, Focus
// =========================================================================

test('skills and status views wire projection sync, adoptOwnership, AGENTS.md opt-in, and terminal vs chat focus', async () => {
  const { controller, calls } = createMockPanelHarness({ hostKind: 'local' })
  await controller.bootstrap()

  // Skills view
  controller.setView('skills')
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'skill-row-team-router'))
  assert.ok(findByTestId(tree, 'skill-row-team-role'))
  assert.ok(findByTestId(tree, 'dsh-shadow-warning'))
  assert.ok(findByTestId(tree, 'hermes-config-card'))
  assert.ok(findByTestId(tree, 'retired-skills-card'))
  assert.ok(findByTestId(tree, 'agents-md-optin-card'))

  await controller.syncSkills(true)
  await controller.adoptSkillOwnership('my-custom-skill')
  await controller.writeAgentsRules()
  await controller.removeAgentsRules()
  assert.ok(calls.some((c) => c.route === 'router.skillsSync' && c.input.action === 'sync' && c.input.overwriteConflicts === true))
  assert.ok(calls.some((c) => c.route === 'router.skillsSync' && c.input.action === 'adoptOwnership' && c.input.skillName === 'my-custom-skill'))
  assert.ok(calls.some((c) => c.route === 'router.rulesOptIn' && c.input.action === 'write'))
  assert.ok(calls.some((c) => c.route === 'router.rulesOptIn' && c.input.action === 'remove'))

  // Remote AGENTS.md opt-in disables write/remove and preserves read-only copy
  const remote = createMockPanelHarness({ hostKind: 'ssh' })
  await remote.controller.bootstrap()
  remote.controller.setView('skills')
  const remoteSkillsTree = <TarPanelApp state={remote.controller.getState()} controller={remote.controller} />
  assert.ok(findByTestId(remoteSkillsTree, 'agents-md-remote-banner'))
  assert.equal(findByTestId(remoteSkillsTree, 'agents-md-write-btn')?.props.disabled, true)
  assert.equal(findByTestId(remoteSkillsTree, 'agents-md-remove-btn')?.props.disabled, true)
  assert.ok(findByTestId(remoteSkillsTree, 'agents-md-copy-btn'))

  // Status view: Orchestration Run, Workers, Live Agents, Terminal vs Chat focus
  controller.setView('status')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'run-row-run-alpha'))
  assert.ok(findByTestId(tree, 'worker-row-ctx_term'))
  assert.ok(findByTestId(tree, 'worker-row-ctx_chat'))
  assert.ok(findByTestId(tree, 'status-diagnostics-card'))

  await controller.focusSession({ terminalId: 'term-9', workspaceId: 'ws-1' })
  assert.equal(controller.getState().lastFocusHint, null)
  await controller.focusSession({ terminalId: null, workspaceId: 'ws-1' })
  assert.ok(controller.getState().lastFocusHint?.includes('纯 Chat'))
})

// =========================================================================
// 9. End-to-End Integration Smoke Test with Real Worker (`src/worker.ts`)
// =========================================================================

test('panel controller integrates end-to-end with real worker RPC handlers and navigation handshake', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tar-panel-e2e-'))
  const dataDir = path.join(tmpRoot, 'data')
  const skillsDir = path.join(tmpRoot, 'skills')
  const wsDir = path.join(tmpRoot, 'workspace')
  await fs.mkdir(wsDir, { recursive: true })

  const prevEnv = {
    ORCA_TAR_DATA_DIR: process.env.ORCA_TAR_DATA_DIR,
    ORCA_TAR_SKILLS_DIR: process.env.ORCA_TAR_SKILLS_DIR,
    ORCA_TAR_REAL_HOME: process.env.ORCA_TAR_REAL_HOME,
    ORCA_TAR_DISABLE_IPC: process.env.ORCA_TAR_DISABLE_IPC,
    ORCA_TAR_DISABLE_CLI_PROBE: process.env.ORCA_TAR_DISABLE_CLI_PROBE,
    ORCA_TAR_DISABLE_CLI_DISPATCH: process.env.ORCA_TAR_DISABLE_CLI_DISPATCH,
    ORCA_TAR_DISABLE_SKILL_SYNC: process.env.ORCA_TAR_DISABLE_SKILL_SYNC,
  }
  process.env.ORCA_TAR_DATA_DIR = dataDir
  process.env.ORCA_TAR_SKILLS_DIR = skillsDir
  process.env.ORCA_TAR_REAL_HOME = tmpRoot
  process.env.ORCA_TAR_DISABLE_IPC = '1'
  process.env.ORCA_TAR_DISABLE_CLI_PROBE = '1'
  process.env.ORCA_TAR_DISABLE_CLI_DISPATCH = '1'
  process.env.ORCA_TAR_DISABLE_SKILL_SYNC = '1'

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-e2e',
        branch: 'main',
        displayName: 'E2E-Repo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-e2e',
            kind: 'worktree',
            name: 'E2E-Repo',
            projectId: 'proj-e2e',
            path: wsDir,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true },
    },
  })

  const worker = await mountWorker(workerMod, { host })
  try {
    const panelListeners = new Map<string, Set<(payload: unknown) => void>>()
    const frame: TarFrameApi = {
      plugin: {
        request: async <TOutput>(route: string, input: Record<string, unknown> = {}): Promise<TOutput> => {
          return (await worker.request(route as never, input as never)) as unknown as TOutput
        },
        on: (event: string, listener: (payload: unknown) => void) => {
          const set = panelListeners.get(event) || new Set()
          set.add(listener)
          panelListeners.set(event, set)
          return { dispose() { set.delete(listener) } }
        },
      },
    }

    const controller = createTarPanelController(createTarRpcClient(frame))
    const sub = controller.attachHostEvents({ isVisible: () => true })

    await controller.bootstrap()
    assert.equal(controller.getState().bootstrapError, null)
    assert.ok(controller.getState().members.length >= 1)
    assert.equal(controller.getState().status?.pluginVersion, '0.5.0')

    // Trigger real status bar command -> deliver posted router.navigate -> real router.intent.ack
    await worker.command('team-router.openStatusTarget')
    const postedNav = (host.calls.filter((c) => c.method === 'panels.post' || c.method === 'panel.post')
      .map((c) => c.params as { event?: string; payload?: unknown })
      .find((p) => p?.event === 'router.navigate'))
    if (postedNav?.payload) {
      for (const fn of panelListeners.get('router.navigate') || []) fn(postedNav.payload)
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.equal(controller.getState().activeView, 'roster')

    // Real AGENTS.md opt-in write + remove through worker RPC
    await controller.writeAgentsRules()
    assert.equal(controller.getState().rulesOptIn?.state, 'installed')
    const written = await fs.readFile(path.join(wsDir, 'AGENTS.md'), 'utf8')
    assert.ok(written.includes('team-agent-router:rules:start v1'))

    await controller.removeAgentsRules()
    assert.equal(controller.getState().rulesOptIn?.state, 'absent')

    assert.deepEqual(worker.refusals, [])
    sub.dispose()
  } finally {
    await worker.deactivate()
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  }
})

test('sanitizeRpcInput strips undefined properties and non-finite numbers for Orca JsonValue IPC schema', () => {
  const cleaned = sanitizeRpcInput({
    query: undefined,
    division: undefined,
    limit: 50,
    nested: { keep: 'ok', drop: undefined, nan: Number.NaN, inf: Number.POSITIVE_INFINITY },
    list: ['a', undefined, 1],
  })
  assert.deepEqual(cleaned, {
    limit: 50,
    nested: { keep: 'ok', nan: null, inf: null },
    list: ['a', null, 1],
  })
  assert.equal('query' in cleaned, false)
  assert.equal('division' in cleaned, false)
})
