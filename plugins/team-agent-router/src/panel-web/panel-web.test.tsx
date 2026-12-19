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
  RegressionAlert,
  RouterConfigData,
  RouterStatusSnapshot,
  SkillOptProposalDetail,
} from '../protocol'
import { h, findByTestId, renderToHtml, textOfVNode } from './ui-runtime'
import { parseUnifiedDiff } from './diff'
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
  regression?: RegressionAlert | null
  rollbackModified?: boolean
  showLegacyWeeklyNotice?: boolean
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
  let themeListeners = new Set<(payload: { colorScheme: 'light' | 'dark' }) => void>()
  let proposalStatus = 'staged'
  let legacyNoticeVisible = opts.showLegacyWeeklyNotice ?? true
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

  const proposalDetail: SkillOptProposalDetail = {
    proposalId: 'prop-1',
    runId: 'run-1',
    status: proposalStatus,
    proposalKind: 'refinement',
    targetType: 'skill',
    assetClass: 'A',
    targetName: 'team-router',
    ownershipCategory: 'tar-managed',
    scope: 'global',
    mode: 'global-tar-managed',
    evalJudge: {
      rubricVersion: 'skilllens-3dim-v1',
      baselineScores: { failureMechanismEncoding: 2, actionableSpecificity: 2, highRiskBlacklist: 3 },
      candidateScores: { failureMechanismEncoding: 5, actionableSpecificity: 4, highRiskBlacklist: 5 },
      abOrderWinner: 'candidate_better',
      baOrderWinner: 'candidate_better',
      summary: 'Candidate fixes repeated file path hallucination with concrete guardrails.',
    },
    gate: { passed: true, reasons: [] },
    diff: [
      '--- a/team-router/SKILL.md',
      '+++ b/team-router/SKILL.md',
      '@@ -1,3 +1,4 @@',
      ' # Team Router',
      '-Run arbitrary command.',
      '+Verify files with tar_plan_team before orchestration.',
      ' End.',
    ].join('\n'),
  }

  const buildStatus = (): RouterStatusSnapshot => ({
    ok: true,
    pluginVersion: '0.4.0',
    dataDir: '/tmp/tar-data',
    ipcPort: 19876,
    focusedWorkspace: {
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      hostId: hostKind === 'local' ? 'local' : `${hostKind}:remote-1`,
      name: 'Orca-plugin',
      branch: 'mm-zcx/tar-t5-85',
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
      schemaVersion: 4,
      status: 'completed',
      completedAt: '2026-12-19T00:00:00.000Z',
      upgradedFromV03: true,
      showLegacyWeeklyAutomationNotice: legacyNoticeVisible,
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
      readyCount: 2,
      totalBundledCount: 3,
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
      runs: [{ id: 'run-alpha', status: 'active', objective: 'Implement T5 HTML panel' }],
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
    skilloptSummary: {
      stagedCount: proposalStatus === 'staged' ? 1 : 0,
      adoptedCount: proposalStatus === 'adopted' ? 1 : 0,
      totalProposals: 1,
      driftCount: 1,
      drifts: [
        {
          runId: 'run-1',
          proposalId: 'prop-1',
          targetKey: 'skill:team-router',
          targetType: 'skill',
          targetName: 'team-router',
          targetPath: '/tmp/skills/team-router/SKILL.md',
          upstreamDrifted: true,
          targetModifiedSinceAdopt: false,
          reason: 'Upstream bundled SKILL.md changed',
        },
      ],
      regressionAlerts: opts.regression ? [opts.regression] : [],
      modelMismatchSuggestions: [
        {
          priority: 'P2',
          code: 'TARGET_MODEL_MISMATCH',
          targetKey: 'prompt:builtin/implementer',
          recommendedTrack: 'balanced',
          recommendedAgent: 'claude',
          recommendedModel: 'claude-opus-4-6',
          triggers: 5,
          healthScore: 0.42,
          recommendation: '建议将 builtin/implementer 升轨至 balanced',
        },
      ],
      selectedTargets: [
        {
          targetKey: 'skill:team-router',
          triggers: 4,
          successCount: 1,
          failureCount: 3,
          healthScore: 0.31,
          sObs: 0.31,
          failureExcerpts: ['ENOENT: spec file path missing'],
        },
      ],
      lastHarvestAt: '2026-12-19T12:00:00.000Z',
      coverageReport: {
        orchestrationWorkers: { level: 'full', scannedDispatches: 4, note: 'Full worker-read coverage' },
        localHookedTools: { level: 'partial', hookedAgents: ['claude'], observedEvents: 18, note: 'Local hook' },
        sessionTokenMetadata: { level: 'partial', scannedSessions: 6, enrichedSessions: 5, note: 'history:read' },
        freeSessionsSummary: { level: 'summary_only', scannedSessions: 2, note: 'Summary only' },
        explicitBlindSpots: ['SSH/WSL 远端会话无法触发本机 agent.tool.after Hook'],
      },
    },
  })

  const skillProjectionFull = {
    canonicalRoot: '/Users/demo/.agents/skills',
    installedAgents: ['claude', 'antigravity', 'dsh', 'hermes'],
    readyCount: 2,
    totalBundledCount: 3,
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
      {
        name: 'skillopt-review',
        ownership: 'bundled',
        evolved: false,
        canonicalStatus: 'synced',
        agents: [
          { agentId: 'claude', strategy: 'symlink', status: 'synced' },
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
            proposals: [{ ...proposalDetail, status: proposalStatus }],
            activeProposalDetail: { ...proposalDetail, status: proposalStatus },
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
        if (route === 'router.skilloptHarvest') {
          return {
            ok: true,
            status: 'ok',
            windowDays: 7,
            scannedEvents: 12,
            scannedOrcaSessions: 4,
            validSessions: 4,
            coverageReport: buildStatus().skilloptSummary.coverageReport,
            watermark: { lastRunAt: '2026-12-19T12:30:00.000Z', lastEventCount: 12 },
            diagnostics: {
              triageDecisions: [],
              regressionAlerts: opts.regression ? [opts.regression] : [],
              modelMismatchSuggestions: buildStatus().skilloptSummary.modelMismatchSuggestions,
              selectedTargets: buildStatus().skilloptSummary.selectedTargets || [],
            },
          } as unknown as TOutput
        }
        if (route === 'router.skillopt') {
          return { ok: true, proposal: { ...proposalDetail, status: proposalStatus } } as unknown as TOutput
        }
        if (route === 'router.skilloptApply') {
          const action = String(input.action)
          if (action === 'adopt') {
            proposalStatus = 'adopted'
            return { ok: true, adopted: true, mode: 'global-tar-managed', targetPath: '/tmp/skills/team-router/SKILL.md' } as unknown as TOutput
          }
          if (action === 'reject') {
            proposalStatus = 'rejected'
            return { ok: true, rejected: true } as unknown as TOutput
          }
          if (action === 'rollback') {
            if (opts.rollbackModified && !input.force) {
              return {
                ok: false,
                rolledBack: false,
                code: 'TARGET_MODIFIED_SINCE_ADOPT',
                error: 'Target file was manually modified after adoption',
                runId: String(input.runId || 'run-1'),
                proposalId: String(input.proposalId || 'prop-1'),
                targetPath: '/tmp/skills/team-router/SKILL.md',
                diff: '--- a/team-router/SKILL.md\n+++ b/team-router/SKILL.md\n@@ -1 +1,2 @@\n # Adopted\n+User manual edit',
              } as unknown as TOutput
            }
            proposalStatus = 'rolled_back'
            return { ok: true, rolledBack: true, targetPath: '/tmp/skills/team-router/SKILL.md' } as unknown as TOutput
          }
          if (action === 'check_drift') {
            return { ok: true, driftCount: 1, drifts: buildStatus().skilloptSummary.drifts } as unknown as TOutput
          }
          return { ok: true } as unknown as TOutput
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
          legacyNoticeVisible = false
          return {
            ok: true,
            migrationState: {
              schemaVersion: 4,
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
// 2. Unified Diff Parser & Colored DiffViewer
// =========================================================================

test('parseUnifiedDiff accurately classifies meta, hunk, additions, deletions, and context lines', () => {
  const diff = [
    '--- a/SKILL.md',
    '+++ b/SKILL.md',
    '@@ -1,3 +1,4 @@',
    ' line 1',
    '-old line',
    '+new line 1',
    '+new line 2',
  ].join('\n')

  const parsed = parseUnifiedDiff(diff)
  assert.equal(parsed.empty, false)
  assert.equal(parsed.additions, 2)
  assert.equal(parsed.deletions, 1)
  assert.equal(parsed.hunks, 1)
  assert.equal(parsed.lines[0].kind, 'meta')
  assert.equal(parsed.lines[2].kind, 'hunk')
  assert.equal(parsed.lines[4].kind, 'del')
  assert.equal(parsed.lines[5].kind, 'add')
  assert.equal(parseUnifiedDiff('').empty, true)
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
      view: 'skillopt',
      filter: 'regressions',
      createdAt: now,
      expiresAt: now + 15_000,
    },
  })

  await controller.bootstrap()
  assert.equal(controller.getState().activeView, 'skillopt')
  assert.equal(controller.getState().skillOptFilter, 'regressions')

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
// 7. SkillOpt View: P1 Regression + TARGET_MODIFIED_SINCE_ADOPT + Diff + P2/P3
// =========================================================================

test('skillopt view handles P1 regression comparison, TARGET_MODIFIED_SINCE_ADOPT secondary force rollback, Diff/Gate, and P3 review', async () => {
  const regression: RegressionAlert = {
    priority: 'P1',
    code: 'POST_ADOPT_REGRESSION',
    targetKey: 'skill:team-router',
    runId: 'run-1',
    proposalId: 'prop-1',
    model: 'claude-opus-4-6',
    preSObs: 0.88,
    postSObs: 0.51,
    preFailureRate: 0.08,
    postFailureRate: 0.45,
    preAvgMarginalTokens: 1200,
    postAvgMarginalTokens: 2100,
    tokenGrowthRatio: 1.75,
    preValidSessions: 5,
    postValidSessions: 4,
    baselineHealth: 0.88,
    currentHealth: 0.51,
    failureRate: 0.45,
    recommendation: '采纳后指标显著回退，建议一键无损回滚。',
  }

  const { controller, calls } = createMockPanelHarness({
    regression,
    rollbackModified: true,
    showLegacyWeeklyNotice: true,
  })
  await controller.bootstrap()
  controller.setView('skillopt')

  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'legacy-weekly-automation-banner'))
  assert.ok(findByTestId(tree, 'coverage-banner'))
  assert.ok(findByTestId(tree, 'coverage-blindspots'))
  assert.ok(findByTestId(tree, 'p1-regression-card-prop-1'))
  assert.ok(findByTestId(tree, 'proposal-diff-viewer'))
  assert.ok(findByTestId(tree, 'proposal-gate-card'))
  assert.ok(findByTestId(tree, 'proposal-ownership-badge'))
  assert.ok(findByTestId(tree, 'p2-mismatch-section'))
  assert.ok(findByTestId(tree, 'p3-defects-section'))

  // Dismiss one-time legacy skillopt-weekly notice
  await controller.dismissMigrationNotice()
  assert.ok(calls.some((c) => c.route === 'router.dismissMigrationNotice'))
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.equal(findByTestId(tree, 'legacy-weekly-automation-banner'), null)

  // First rollback attempt hits TARGET_MODIFIED_SINCE_ADOPT -> shows secondary force-confirm Diff card
  await controller.rollbackProposal('prop-1', 'run-1', false)
  assert.ok(controller.getState().forceRollback)
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'force-rollback-confirm-card'))
  assert.ok(findByTestId(tree, 'force-rollback-diff'))
  assert.ok(textOfVNode(findByTestId(tree, 'force-rollback-diff')!).includes('User manual edit'))

  // Explicit secondary force confirmation sends force: true and clears modal
  await controller.rollbackProposal('prop-1', 'run-1', true)
  assert.equal(controller.getState().forceRollback, null)
  assert.ok(
    calls.some((c) => c.route === 'router.skilloptApply' && c.input.action === 'rollback' && c.input.force === true),
  )

  // Adopt, Reject, $0 Harvest, and local P3 1-Click /skillopt-review
  await controller.runSkillOptHarvest()
  await controller.adoptProposal('prop-1', 'run-1')
  await controller.launchSkillOptReview('skill:team-router')
  assert.ok(calls.some((c) => c.route === 'router.skilloptHarvest'))
  assert.ok(calls.some((c) => c.route === 'router.skilloptApply' && c.input.action === 'adopt'))
  assert.ok(
    calls.some(
      (c) => c.route === 'router.quickDispatch' && String(c.input.taskDescription || '').includes('/skillopt-review'),
    ),
  )

  // Remote workspace shows copyable /skillopt-review command instead of local launch
  const remote = createMockPanelHarness({ hostKind: 'ssh' })
  await remote.controller.bootstrap()
  remote.controller.setView('skillopt')
  const remoteTree = <TarPanelApp state={remote.controller.getState()} controller={remote.controller} />
  assert.ok(findByTestId(remoteTree, 'p3-remote-cmd-0'))
  await remote.controller.launchSkillOptReview('skill:team-router')
  assert.ok(remote.copied.some((c) => c.includes('/skillopt-review')))
})

// =========================================================================
// 8. Skills & Status Views: 4-Agent Projection, Adopt Ownership, AGENTS.md, Focus
// =========================================================================

test('skills and status views wire projection sync, adoptOwnership, AGENTS.md opt-in, and terminal vs chat focus', async () => {
  const { controller, calls } = createMockPanelHarness({ hostKind: 'local' })
  await controller.bootstrap()

  // Skills view
  controller.setView('skills')
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'skill-row-team-router'))
  assert.ok(findByTestId(tree, 'skill-row-team-role'))
  assert.ok(findByTestId(tree, 'skill-row-skillopt-review'))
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
    ORCA_TAR_DISABLE_BG_HARVEST: process.env.ORCA_TAR_DISABLE_BG_HARVEST,
    ORCA_TAR_DISABLE_SKILL_SYNC: process.env.ORCA_TAR_DISABLE_SKILL_SYNC,
  }
  process.env.ORCA_TAR_DATA_DIR = dataDir
  process.env.ORCA_TAR_SKILLS_DIR = skillsDir
  process.env.ORCA_TAR_REAL_HOME = tmpRoot
  process.env.ORCA_TAR_DISABLE_IPC = '1'
  process.env.ORCA_TAR_DISABLE_CLI_PROBE = '1'
  process.env.ORCA_TAR_DISABLE_CLI_DISPATCH = '1'
  process.env.ORCA_TAR_DISABLE_BG_HARVEST = '1'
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
      'agent.listSessions': { sessions: [] },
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
    assert.equal(controller.getState().status?.pluginVersion, '0.4.0')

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
