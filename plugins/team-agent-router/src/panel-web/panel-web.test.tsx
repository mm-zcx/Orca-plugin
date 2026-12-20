/** @jsx h */
/** @jsxFrag Fragment */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerMod from '../worker'
import type {
  CooldownEntry,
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
  parseNavigationTarget,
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
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gpt-5.4',
            resolvedModel: 'gpt-5.4',
            label: 'GPT-5.4',
            description: 'Coding model',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'xhigh', label: 'XHigh' },
            ],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gemini-3-pro',
            resolvedModel: 'gemini-3-pro',
            label: 'Gemini 3 Pro',
            description: 'Gemini model',
            isDefault: true,
            defaultEffort: null,
            efforts: [],
            effortsKnown: false,
          },
          {
            id: 'gemini-3-flash',
            resolvedModel: 'gemini-3-flash',
            label: 'Gemini 3 Flash',
            description: 'Fast Gemini model',
            isDefault: false,
            defaultEffort: null,
            efforts: [],
            effortsKnown: false,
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
        id: 'opencode',
        name: 'OpenCode',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'openai/gpt-5.4',
            resolvedModel: 'openai/gpt-5.4',
            label: 'openai/gpt-5.4',
            description: 'OpenCode model',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
          },
        ],
      },
    ],
  }
}

function makeConfig(): RouterConfigData {
  return {
    version: 5,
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
        deep: {
          agent: 'claude',
          model: 'claude-opus-4-6',
          effort: 'max',
          worktreeMode: 'current',
          fallbacks: [
            { agent: 'codex', model: 'gpt-5.4', effort: 'xhigh' },
            { agent: 'antigravity', model: 'gemini-3-pro', effort: 'auto' },
          ],
        },
        balanced: {
          agent: 'claude',
          model: 'claude-opus-4-6',
          effort: 'high',
          worktreeMode: 'current',
          fallbacks: [
            { agent: 'codex', model: 'gpt-5.4', effort: 'medium' },
          ],
        },
        execution: {
          agent: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'medium',
          worktreeMode: 'new-child',
          fallbacks: [
            { agent: 'opencode', model: 'openai/gpt-5.4', effort: 'low' },
          ],
        },
      },
      divisions: { testing: 'balanced' },
      agents: {},
      agentPolicies: {
        claude: {
          maxConcurrent: 2,
          fallbacks: [{ agent: 'dsh', model: 'deepseek-v4', effort: 'high' }],
        },
        codex: {
          maxConcurrent: 3,
          fallbacks: [],
        },
      },
      concurrency: {
        overflowPolicy: 'spillover',
        countWaitingAsActive: false,
      },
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
  initialCooldowns?: CooldownEntry[]
  quickDispatchHandler?: (input: Record<string, unknown>) => Record<string, unknown>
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
  let cooldownEntries: CooldownEntry[] = opts.initialCooldowns ? [...opts.initialCooldowns] : []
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

  const buildStatus = (): RouterStatusSnapshot => {
    const now = Date.now()
    const activeCooldowns = cooldownEntries.filter((e) => e.expiresAt === null || e.expiresAt > now)
    let earliestExpiresAt: number | null = null
    for (const e of activeCooldowns) {
      if (e.expiresAt !== null && (earliestExpiresAt === null || e.expiresAt < earliestExpiresAt)) {
        earliestExpiresAt = e.expiresAt
      }
    }
    const countWaiting = Boolean(config.routing.concurrency?.countWaitingAsActive)
    const claudeCap = config.routing.agentPolicies?.claude?.maxConcurrent ?? null
    const codexCap = config.routing.agentPolicies?.codex?.maxConcurrent ?? null
    const claudeActive = 2 + (countWaiting ? 1 : 0)
    const codexActive = 1
    return {
      ok: true,
      pluginVersion: '0.5.0',
      dataDir: '/tmp/tar-data',
      ipcPort: 19876,
      focusedWorkspace: {
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        hostId: hostKind === 'local' ? 'local' : `${hostKind}:remote-1`,
        name: 'Orca-plugin',
        branch: 'mm-zcx/tar-v05-t5-103',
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
        runs: [{ id: 'run-alpha', status: 'active', objective: 'Implement v0.5 narrow pane UI' }],
        workers: [
          { dispatchId: 'ctx_term', agent: 'claude', state: 'working', terminalId: 'term-9', taskTitle: 'Terminal Worker' },
          { dispatchId: 'ctx_chat', agent: 'dsh', state: 'waiting', terminalId: null, workspaceId: 'ws-1', taskTitle: 'Pure Chat Worker' },
        ],
      },
      routing: config.routing,
      concurrency: {
        probedAt: now,
        countWaitingAsActive: countWaiting,
        omittedHostIds: ['prod-ssh-01'],
        byAgent: {
          claude: {
            working: 2,
            starting: 0,
            waiting: 1,
            active: claudeActive,
            cap: claudeCap,
            remaining: claudeCap === null ? null : Math.max(0, claudeCap - claudeActive),
          },
          codex: {
            working: 1,
            starting: 0,
            waiting: 0,
            active: codexActive,
            cap: codexCap,
            remaining: codexCap === null ? null : Math.max(0, codexCap - codexActive),
          },
          antigravity: {
            working: 0,
            starting: 1,
            waiting: 0,
            active: 1,
            cap: null,
            remaining: null,
          },
        },
      },
      cooldowns: {
        activeCount: activeCooldowns.length,
        earliestExpiresAt,
        entries: activeCooldowns.map((e) => ({
          ...e,
          remainingMs: e.expiresAt === null ? null : Math.max(0, e.expiresAt - now),
        })),
      },
      agentCatalog,
      manifestCacheSize: 2,
      recentStats: {},
      liveAgents: [
        {
          terminalId: 'term-1',
          title: 'Claude Terminal',
          agent: 'claude',
          state: 'working',
          stateStartedAt: now - 45_000,
          task: { title: 'Inspect panel CSS' },
        },
        {
          terminalId: null,
          title: 'DSH Pure Chat',
          agent: 'dsh',
          state: 'waiting',
          stateStartedAt: now - 12_000,
          sessionId: 'chat-sess-1',
        },
      ],
    }
  }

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
    retiredSkills: [{ name: 'skillopt-review', status: 'deprecated-modified', path: '/Users/demo/.agents/skills/skillopt-review' }],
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
          if (opts.quickDispatchHandler) {
            return opts.quickDispatchHandler(input) as unknown as TOutput
          }
          return {
            ok: true,
            dispatch: {
              id: 'qd-1',
              agent: String(input.agent || 'claude'),
              model: String(input.model || 'auto'),
              effort: String(input.effort || 'auto'),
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
          const patch = (input.patch || {}) as { routing?: Record<string, unknown> }
          const r = patch.routing || {}
          if (r.tracks && typeof r.tracks === 'object') {
            const nextTracks = { ...config.routing.tracks }
            for (const tk of ['deep', 'balanced', 'execution'] as const) {
              const tp = (r.tracks as Record<string, Record<string, unknown>>)[tk]
              if (tp && typeof tp === 'object') {
                nextTracks[tk] = { ...nextTracks[tk], ...tp } as RouterConfigData['routing']['tracks'][typeof tk]
              }
            }
            config = { ...config, routing: { ...config.routing, tracks: nextTracks } }
          }
          if (r.agents && typeof r.agents === 'object') {
            const nextAgents = { ...config.routing.agents }
            for (const [k, v] of Object.entries(r.agents as Record<string, unknown>)) {
              if (v === null) delete nextAgents[k]
              else nextAgents[k] = v as RouterConfigData['routing']['agents'][string]
            }
            config = { ...config, routing: { ...config.routing, agents: nextAgents } }
          }
          if (r.agentPolicies && typeof r.agentPolicies === 'object') {
            const nextPolicies = { ...(config.routing.agentPolicies || {}) }
            for (const [k, v] of Object.entries(r.agentPolicies as Record<string, unknown>)) {
              if (v === null) {
                delete nextPolicies[k]
              } else if (v && typeof v === 'object') {
                const rec = v as Record<string, unknown>
                const cur = nextPolicies[k] || { fallbacks: [], maxConcurrent: null }
                const merged: RouterConfigData['routing']['agentPolicies'] extends Record<string, infer P> | undefined ? P : never = {
                  fallbacks: Array.isArray(rec.fallbacks) ? rec.fallbacks : cur.fallbacks,
                  maxConcurrent: rec.maxConcurrent !== undefined ? (rec.maxConcurrent as number | null) : cur.maxConcurrent,
                  ...(rec.overflowPolicy ? { overflowPolicy: rec.overflowPolicy as 'spillover' | 'serial' } : {}),
                }
                nextPolicies[k] = merged
              }
            }
            config = { ...config, routing: { ...config.routing, agentPolicies: nextPolicies } }
          }
          if (r.concurrency && typeof r.concurrency === 'object') {
            config = {
              ...config,
              routing: {
                ...config.routing,
                concurrency: {
                  overflowPolicy: config.routing.concurrency?.overflowPolicy || 'spillover',
                  countWaitingAsActive: config.routing.concurrency?.countWaitingAsActive || false,
                  ...(r.concurrency as Partial<NonNullable<RouterConfigData['routing']['concurrency']>>),
                },
              },
            }
          }
          return { ok: true, config } as unknown as TOutput
        }
        if (route === 'router.cooldown.set') {
          const agent = String(input.agent || '')
          const scope = input.scope === 'model' ? 'model' : 'agent'
          const model = scope === 'model' ? String(input.model || '') : null
          const key = scope === 'model' ? `model:${agent}:${model}` : `agent:${agent}`
          const preset = String(input.preset || '30m')
          const now = Date.now()
          const ttlMap: Record<string, number | null> = {
            '15m': 15 * 60_000,
            '30m': 30 * 60_000,
            '60m': 60 * 60_000,
            '1h': 60 * 60_000,
            manual: null,
          }
          const ttlMs = Object.prototype.hasOwnProperty.call(ttlMap, preset) ? ttlMap[preset] : 30 * 60_000
          const entry: CooldownEntry = {
            key,
            scope,
            agent,
            model,
            reasonKind: 'manual',
            source: 'manual',
            expiresAt: ttlMs === null ? null : now + ttlMs,
            remainingMs: ttlMs,
            resetsAtSource: 'manual',
            consecutiveHits: 1,
            message: String(input.message || (scope === 'model' ? `手动熔断单模型 ${agent}/${model}` : `手动熔断整 Agent ${agent}`)),
          }
          cooldownEntries = [...cooldownEntries.filter((e) => e.key !== key), entry]
          return { ok: true, applied: true, entry, activeCooldownCount: cooldownEntries.length } as unknown as TOutput
        }
        if (route === 'router.cooldown.clear') {
          let clearedKeys: string[] = []
          if (input.all === true) {
            clearedKeys = cooldownEntries.map((e) => e.key)
            cooldownEntries = []
          } else if (typeof input.key === 'string') {
            clearedKeys = cooldownEntries.filter((e) => e.key === input.key).map((e) => e.key)
            cooldownEntries = cooldownEntries.filter((e) => e.key !== input.key)
          }
          return { ok: true, clearedKeys, remainingCount: cooldownEntries.length } as unknown as TOutput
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

test('panel build artifacts satisfy self-containment, host CSS vars, container query, and zero-legacy gates', async () => {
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
  assert.ok(css.includes('@container'), 'app.css must use @container narrow-width adaptation')

  for (const cssVar of ['--orca-background', '--orca-foreground', '--orca-card', '--orca-border', '--orca-primary', '--orca-destructive']) {
    assert.ok(css.includes(cssVar), `app.css must consume Orca host variable ${cssVar}`)
  }
})

// =========================================================================
// 2. 4-Tab Shell Convergence & Alert Badges
// =========================================================================

test('panel shell converges to 4 tabs with danger/warning/info alert badges', async () => {
  const now = Date.now()
  const { controller } = createMockPanelHarness({
    initialCooldowns: [
      {
        key: 'agent:claude',
        scope: 'agent',
        agent: 'claude',
        model: null,
        reasonKind: 'usage_limit',
        source: 'auto_structured',
        expiresAt: now + 600_000,
        remainingMs: 600_000,
        message: '账号额度耗尽',
      },
    ],
  })
  await controller.bootstrap()
  const tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'tar-tab-roster'))
  assert.ok(findByTestId(tree, 'tar-tab-routing'))
  assert.ok(findByTestId(tree, 'tar-tab-skills'))
  assert.ok(findByTestId(tree, 'tar-tab-status'))
  assert.equal(findByTestId(tree, 'tar-tab-skillopt'), null)

  // Status tab shows danger badge for active cooldown; Routing tab shows impaired tracks badge; Skills shows issue badge
  const statusBadge = findByTestId(tree, 'tar-tab-badge-status')
  const routingBadge = findByTestId(tree, 'tar-tab-badge-routing')
  const skillsBadge = findByTestId(tree, 'tar-tab-badge-skills')
  assert.ok(statusBadge && String(statusBadge.props.className).includes('is-danger'))
  assert.ok(routingBadge && String(routingBadge.props.className).includes('is-danger'))
  assert.ok(skillsBadge && String(skillsBadge.props.className).includes('is-warning'))
})

// =========================================================================
// 3. Honest States (Loading / Error) & Theme Mirroring
// =========================================================================

test('panel distinguishes loading and bootstrap error states honestly without disguising errors as empty', async () => {
  const { controller } = createMockPanelHarness({ bootstrapThrows: 'IPC connection refused' })
  const loadingTree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(loadingTree, 'tar-panel-loading'))

  await controller.bootstrap()
  const errTree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(errTree, 'tar-panel-error'))
  assert.ok(textOfVNode(errTree).includes('IPC connection refused'))
  assert.equal(findByTestId(errTree, 'roster-empty-state'), null)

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
// 4. Navigation Handshake (Anchor Direct Jump + 300ms ACK)
// =========================================================================

test('bootstrap consumes pendingNavigationIntent with anchor and live router.navigate sends router.intent.ack only when visible', async () => {
  assert.deepEqual(parseNavigationTarget('status#cooldowns'), { view: 'status', anchor: 'cooldowns' })
  assert.deepEqual(parseNavigationTarget('status#concurrency'), { view: 'status', anchor: 'concurrency' })
  assert.deepEqual(parseNavigationTarget('status', 'cooldowns'), { view: 'status', anchor: 'cooldowns' })
  assert.deepEqual(parseNavigationTarget('skills'), { view: 'skills', anchor: null })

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
  assert.equal(controller.getState().navigationAnchor?.target, 'cooldowns')

  let visible = true
  const sub = controller.attachHostEvents({ isVisible: () => visible })
  emitEvent('router.navigate', {
    id: 'intent-live-2',
    view: 'status#concurrency',
    createdAt: now,
    expiresAt: now + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(controller.getState().activeView, 'status')
  assert.equal(controller.getState().navigationAnchor?.target, 'concurrency')
  assert.ok(calls.some((c) => c.route === 'router.intent.ack' && c.input.id === 'intent-live-2'))

  emitEvent('router.navigate', {
    id: 'intent-live-skills',
    view: 'skills',
    createdAt: now,
    expiresAt: now + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(controller.getState().activeView, 'skills')

  // Hidden panel must NOT ack so worker enters 15s guide state
  visible = false
  emitEvent('router.navigate', {
    id: 'intent-hidden-3',
    view: 'status#cooldowns',
    createdAt: now,
    expiresAt: now + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(controller.getState().activeView, 'skills')
  assert.equal(calls.some((c) => c.route === 'router.intent.ack' && c.input.id === 'intent-hidden-3'), false)

  assert.equal(isPanelVisibleForNavigation({ hidden: true }, { innerWidth: 400 }), false)
  assert.equal(isPanelVisibleForNavigation({ hidden: false }, { innerWidth: 0 }), false)
  assert.equal(isPanelVisibleForNavigation({ hidden: false }, { innerWidth: 280 }), true)

  sub.dispose()
})

// =========================================================================
// 5. RoutingView: 1-line Q3=B Disclosure, Health Chips, Fallback Chain CRUD & Agent Policies
// =========================================================================

test('routing view supports 1-line Q3=B disclosure, agent health chips, fallback chain add/edit/reorder/remove, and concurrency policies', async () => {
  const { controller, calls } = createMockPanelHarness()
  await controller.bootstrap()
  controller.setView('routing')

  // Default: 1-line Q3=B disclosure collapsed, agent health chips & 3 tracks visible
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'routing-surface-disclosure-btn'))
  assert.equal(findByTestId(tree, 'routing-surface-constraints'), null)
  assert.ok(findByTestId(tree, 'routing-agent-health-strip'))
  assert.ok(findByTestId(tree, 'agent-chip-claude'))
  assert.ok(findByTestId(tree, 'hop-deep-0'))
  assert.ok(findByTestId(tree, 'hop-deep-1'))
  // Contextual Q3=B inline hint rendered for antigravity & opencode hops
  assert.ok(textOfVNode(findByTestId(tree, 'hop-deep-1')).includes('Q3=B'))
  assert.ok(textOfVNode(findByTestId(tree, 'hop-execution-0')).includes('Q3=B'))

  // Expand Q3=B disclosure
  controller.setState({ surfaceDisclosureOpen: true })
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const disclosureText = textOfVNode(findByTestId(tree, 'routing-surface-constraints'))
  assert.ok(disclosureText.includes('dsh'))
  assert.ok(disclosureText.includes('opencode'))
  assert.ok(disclosureText.includes('chatEfforts'))
  assert.ok(disclosureText.includes('ultracode'))
  assert.ok(disclosureText.includes('antigravity'))

  // Add dsh fallback hop to deep track (becomes index 2) -> contextual Q3=B hint appears
  const added = await controller.addTrackFallback('deep', { agent: 'dsh', model: 'deepseek-v4', effort: 'high' })
  assert.equal(added, true)
  assert.equal(controller.getState().config?.routing.tracks.deep.fallbacks?.length, 3)

  // Duplicate / 4th hop rejected
  const blocked4th = await controller.addTrackFallback('deep', { agent: 'opencode', model: 'openai/gpt-5.4', effort: 'low' })
  assert.equal(blocked4th, false)

  // Reorder hop 2 up to hop 1
  await controller.moveTrackFallback('deep', 2, -1)
  assert.equal(controller.getState().config?.routing.tracks.deep.fallbacks?.[1]?.agent, 'dsh')

  // Inline edit hop 1
  const edited = await controller.updateTrackFallback('deep', 1, { agent: 'dsh', model: 'deepseek-v4', effort: 'low' })
  assert.equal(edited, true)
  assert.equal(controller.getState().config?.routing.tracks.deep.fallbacks?.[1]?.effort, 'low')

  // Remove hop 1
  await controller.removeTrackFallback('deep', 1)
  assert.equal(controller.getState().config?.routing.tracks.deep.fallbacks?.length, 2)

  // Click agent health chip -> opens policies section & expands claude card
  controller.jumpToAgentPolicy('claude')
  assert.equal(controller.getState().policiesOpen, true)
  assert.equal(controller.getState().expandedPolicyAgent, 'claude')
  assert.equal(controller.getState().navigationAnchor?.target, 'policy-claude')

  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'cap-claude-null'))
  assert.ok(findByTestId(tree, 'cap-claude-1'))
  assert.ok(findByTestId(tree, 'cap-claude-2'))
  assert.ok(findByTestId(tree, 'cap-claude-3'))
  assert.ok(findByTestId(tree, 'cap-claude-5'))

  // Set concurrency cap, global overflow, countWaitingAsActive, and global fallback (rejecting self-loop)
  await controller.setAgentPolicy('claude', { maxConcurrent: 3, overflowPolicy: 'serial' })
  assert.equal(controller.getState().config?.routing.agentPolicies?.claude?.maxConcurrent, 3)
  assert.equal(controller.getState().config?.routing.agentPolicies?.claude?.overflowPolicy, 'serial')

  await controller.setGlobalConcurrency({ overflowPolicy: 'serial', countWaitingAsActive: true })
  assert.equal(controller.getState().config?.routing.concurrency?.overflowPolicy, 'serial')
  assert.equal(controller.getState().config?.routing.concurrency?.countWaitingAsActive, true)

  const selfLoopBlocked = await controller.addAgentPolicyFallback('claude', { agent: 'claude', model: 'auto', effort: 'auto' })
  assert.equal(selfLoopBlocked, false)
  const policyFbOk = await controller.addAgentPolicyFallback('claude', { agent: 'codex', model: 'gpt-5.4', effort: 'high' })
  assert.equal(policyFbOk, true)
  await controller.removeAgentPolicyFallback('claude', 0)

  // Prefill role override opens role overrides section without immediate save
  const setCallsBefore = calls.filter((c) => c.route === 'router.routing.set').length
  controller.prefillRoleOverride('prompt:builtin/implementer', {
    track: 'balanced',
    agent: 'claude',
    model: 'claude-opus-4-6',
  })
  assert.equal(controller.getState().roleOverridesOpen, true)
  assert.equal(controller.getState().overrideDraft.memberKey, 'builtin/implementer')
  assert.equal(calls.filter((c) => c.route === 'router.routing.set').length, setCallsBefore)

  await controller.probeAgents()
  await controller.autoRecommendTracks()
  await controller.saveTracks()
  await controller.saveRoleOverride()
  assert.ok(calls.some((c) => c.route === 'router.routing.probe'))
  assert.ok(calls.some((c) => c.route === 'router.routing.autoRecommend'))
})

// =========================================================================
// 6. StatusView: Live Concurrency Watermarks, Dual-Granularity Cooldowns & 2-Step Manual Break
// =========================================================================

test('status view renders concurrency watermarks, dual-granularity cooldowns with ticking countdown, 2-step manual break, and recover/clear-all', async () => {
  const baseNow = Date.now()
  const { controller, calls } = createMockPanelHarness({
    initialCooldowns: [
      {
        key: 'agent:claude',
        scope: 'agent',
        agent: 'claude',
        model: null,
        reasonKind: 'usage_limit',
        source: 'auto_structured',
        expiresAt: baseNow + 90_000,
        remainingMs: 90_000,
        message: '5 小时额度耗尽',
      },
      {
        key: 'model:antigravity:gemini-3-pro',
        scope: 'model',
        agent: 'antigravity',
        model: 'gemini-3-pro',
        reasonKind: 'model_unavailable',
        source: 'auto_structured',
        expiresAt: null,
        remainingMs: null,
        message: '单模型暂时不可用',
      },
    ],
  })
  await controller.bootstrap()
  controller.setView('status')
  controller.tickNow(baseNow)

  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  // Concurrency watermarks & remote omittedHostIds disclosure
  assert.ok(findByTestId(tree, 'status-concurrency-card'))
  const claudeWm = textOfVNode(findByTestId(tree, 'watermark-claude'))
  assert.ok(claudeWm.includes('working: 2'))
  assert.ok(claudeWm.includes('waiting: 1'))
  assert.ok(claudeWm.includes('不计入'))
  assert.ok(textOfVNode(findByTestId(tree, 'concurrency-omitted-hosts')).includes('prod-ssh-01'))

  // Dual-granularity cooldown cards: red whole-Agent vs yellow single-model
  const agentCdCard = findByTestId(tree, 'cooldown-item-agent:claude')
  const modelCdCard = findByTestId(tree, 'cooldown-item-model:antigravity:gemini-3-pro')
  assert.ok(agentCdCard && String(agentCdCard.props.className).includes('is-agent-scope'))
  assert.ok(textOfVNode(agentCdCard).includes('覆盖全部模型'))
  assert.ok(modelCdCard && String(modelCdCard.props.className).includes('is-model-scope'))
  assert.ok(textOfVNode(modelCdCard).includes('其他模型仍可用'))
  assert.ok(textOfVNode(modelCdCard).includes('直至手动恢复'))

  // Client-side per-second countdown tick updates text cleanly
  const beforeTick = textOfVNode(findByTestId(tree, 'cooldown-countdown-agent:claude'))
  controller.tickNow(baseNow + 5_000)
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const afterTick = textOfVNode(findByTestId(tree, 'cooldown-countdown-agent:claude'))
  assert.notEqual(beforeTick, afterTick)

  // 2-step anti-misclick manual break form
  controller.openManualBreakForAgent('codex')
  assert.equal(controller.getState().manualBreakOpen, true)
  assert.equal(controller.getState().manualBreakAgent, 'codex')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'manual-break-sheet'))

  // Confirm manual break calls router.cooldown.set
  const setOk = await controller.setCooldown({
    agent: 'codex',
    scope: 'model',
    model: 'gpt-5.4',
    preset: '15m',
    message: '手动测试单模型熔断',
  })
  assert.equal(setOk, true)
  assert.ok(calls.some((c) => c.route === 'router.cooldown.set' && c.input.agent === 'codex' && c.input.scope === 'model' && c.input.preset === '15m'))

  // One-click recover single cooldown
  await controller.clearCooldown({ key: 'agent:claude' })
  assert.ok(calls.some((c) => c.route === 'router.cooldown.clear' && c.input.key === 'agent:claude'))

  // Multi-cooldown clear-all requires 2-step confirm banner
  controller.setState({ confirmClearAllCooldowns: true })
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'confirm-clear-all-banner'))
  await controller.clearCooldown({ all: true })
  assert.ok(calls.some((c) => c.route === 'router.cooldown.clear' && c.input.all === true))
  assert.equal(controller.getState().status?.cooldowns?.activeCount, 0)
})

// =========================================================================
// 7. RosterView Failover Banner, All-Full/All-Cooled/Uncertain & ConfirmDispatchDrawer
// =========================================================================

test('roster view handles failover banner, ALL_CANDIDATES_AT_CONCURRENCY_CAP, ALL_CANDIDATES_COOLED, uncertain hard-stop, and ConfirmDispatchDrawer 4-hop picker', async () => {
  let dispatchMode: 'failover' | 'all_full' | 'all_cooled' | 'uncertain' | 'ok' = 'failover'
  const now = Date.now()
  const { controller, calls } = createMockPanelHarness({
    hostKind: 'local',
    initialCooldowns: [
      {
        key: 'agent:claude',
        scope: 'agent',
        agent: 'claude',
        model: null,
        reasonKind: 'usage_limit',
        source: 'auto_structured',
        expiresAt: now + 300_000,
        remainingMs: 300_000,
        message: '额度耗尽',
      },
    ],
    quickDispatchHandler: (input) => {
      if (input.bypassAutoFailover === true) {
        return {
          ok: true,
          dispatch: { id: 'qd-manual', agent: String(input.agent), model: String(input.model), effort: String(input.effort), focusHint: 'Manual OK' },
          fidelityAdjustments: [],
        }
      }
      if (dispatchMode === 'failover') {
        return {
          ok: true,
          dispatch: { id: 'qd-fb', agent: 'codex', model: 'gpt-5.4', effort: 'medium', focusHint: 'Switched' },
          failoverDisclosure: {
            switched: true,
            stage: 'preflight',
            from: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high' },
            to: { agent: 'codex', model: 'gpt-5.4', effort: 'medium', hopIndex: 1, surface: 'chat' },
            reasonCode: 'cooled_agent',
            reasonSummary: 'claude 整 Agent 冷却中',
            skippedHops: [{ hopIndex: 0, agent: 'claude', model: 'claude-opus-4-6', effort: 'high', reason: 'cooled_agent', detail: '冷却中' }],
            cooldownKey: 'agent:claude',
          },
          fidelityAdjustments: [],
        }
      }
      if (dispatchMode === 'all_full') {
        return {
          ok: false,
          code: 'ALL_CANDIDATES_AT_CONCURRENCY_CAP',
          requiresConfirmation: true,
          routingDecision: 'serialized_all_full',
          error: '全部候选已达并发上限',
          uncertain: false,
          skipReasons: [{ hopIndex: 0, agent: 'claude', model: 'claude-opus-4-6', effort: 'high', reason: 'cap_full', detail: '2/2' }],
          candidatesStatus: [],
        }
      }
      if (dispatchMode === 'all_cooled') {
        return {
          ok: false,
          code: 'ALL_CANDIDATES_COOLED',
          requiresConfirmation: true,
          routingDecision: 'degraded_all_cooled',
          earliestExpiresAt: now + 180_000,
          remainingMs: 180_000,
          error: '全部候选均在冷却中',
          uncertain: false,
          skipReasons: [{ hopIndex: 0, agent: 'claude', model: 'claude-opus-4-6', effort: 'high', reason: 'cooled_agent', detail: '冷却中' }],
          candidatesStatus: [
            {
              hopIndex: 0,
              sourceLayer: 'primary',
              agent: 'claude',
              model: 'claude-opus-4-6',
              effort: 'high',
              effectiveCliModel: 'claude-opus-4-6',
              effectiveCliEffort: 'high',
              surface: 'chat',
              status: 'cooled_agent',
              cap: 2,
              usedAtCheck: 2,
              cooldownRemainingMs: 180_000,
              cooldownKey: 'agent:claude',
              cooldownExpiresAt: now + 180_000,
            },
          ],
        }
      }
      if (dispatchMode === 'uncertain') {
        return {
          ok: false,
          code: 'agent_session_operation_unknown',
          uncertain: true,
          error: '宿主返回状态未知，可能已创建会话',
        }
      }
      return { ok: true, dispatch: { id: 'qd-ok', agent: 'claude', model: 'claude-opus-4-6', effort: 'high' }, fidelityAdjustments: [] }
    },
  })

  await controller.bootstrap()
  const reviewer = makeMembers()[0]

  // 1) Quick Dispatch failover switch -> yellow honest banner with status & clear-cooldown buttons
  dispatchMode = 'failover'
  await controller.runQuickDispatch(reviewer, '审查容灾状态机')
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const fbBanner = findByTestId(tree, 'dispatch-failover-banner')
  assert.ok(fbBanner)
  assert.ok(textOfVNode(fbBanner).includes('已从 claude 切至 codex'))
  assert.ok(findByTestId(tree, 'failover-goto-status-btn'))
  assert.ok(findByTestId(tree, 'failover-clear-cooldown-btn'))

  // 2) ALL_CANDIDATES_AT_CONCURRENCY_CAP -> Wait / Force buttons; force passes bypassAutoFailover + forceBypassConcurrency
  dispatchMode = 'all_full'
  await controller.runQuickDispatch(reviewer, '并发满载测试')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'dispatch-all-full-banner'))
  assert.ok(findByTestId(tree, 'all-full-wait-btn'))
  assert.ok(findByTestId(tree, 'all-full-force-btn'))
  await controller.forceQuickDispatchFromFeedback()
  const forceCall = calls.filter((c) => c.route === 'router.quickDispatch').at(-1)
  assert.equal(forceCall?.input.bypassAutoFailover, true)
  assert.equal(forceCall?.input.forceBypassConcurrency, true)

  // 3) ALL_CANDIDATES_COOLED -> earliest unlock countdown & recover/drawer guidance (zero silent retry)
  dispatchMode = 'all_cooled'
  const countBeforeCooled = calls.filter((c) => c.route === 'router.quickDispatch').length
  await controller.runQuickDispatch(reviewer, '全冷却测试')
  assert.equal(calls.filter((c) => c.route === 'router.quickDispatch').length, countBeforeCooled + 1)
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const cooledBanner = findByTestId(tree, 'dispatch-all-cooled-banner')
  assert.ok(cooledBanner)
  assert.ok(findByTestId(tree, 'all-cooled-countdown'))
  assert.ok(findByTestId(tree, 'all-cooled-recover-btn'))
  assert.ok(findByTestId(tree, 'all-cooled-open-drawer-btn'))

  // 4) uncertain -> red hard-stop card explicitly forbidding auto failover & cooldown write
  dispatchMode = 'uncertain'
  await controller.runQuickDispatch(reviewer, '不确定态测试')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  const uncBanner = findByTestId(tree, 'dispatch-uncertain-banner')
  assert.ok(uncBanner)
  const uncText = textOfVNode(uncBanner)
  assert.ok(uncText.includes('禁止自动切备用'))
  assert.ok(uncText.includes('禁止写入冷却'))
  assert.ok(findByTestId(tree, 'uncertain-check-status-btn'))
  assert.ok(findByTestId(tree, 'uncertain-open-drawer-btn'))

  // 5) ConfirmDispatchDrawer: 4-hop candidate picker, bypassAutoFailover: true, inline cooldown report
  controller.openConfirmDrawer(reviewer)
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'drawer-candidate-list'))
  assert.ok(findByTestId(tree, 'drawer-hop-0'))
  assert.ok(findByTestId(tree, 'drawer-hop-1'))
  assert.ok(findByTestId(tree, 'drawer-manual-cooldown'))

  // Pick hop 1 (codex) -> fills parameters below
  controller.pickConfirmDrawerHop(1)
  assert.equal(controller.getState().confirmDrawer.agent, 'codex')
  assert.equal(controller.getState().confirmDrawer.model, 'gpt-5.4')

  // Inline cooldown report inside drawer calls router.cooldown.set
  controller.updateConfirmDrawer({
    manualCooldownOpen: true,
    manualCooldownAgent: 'antigravity',
    manualCooldownScope: 'model',
    manualCooldownModel: 'gemini-3-pro',
    manualCooldownPreset: '30m',
  })
  await controller.submitDrawerCooldown()
  assert.ok(calls.some((c) => c.route === 'router.cooldown.set' && c.input.agent === 'antigravity' && c.input.model === 'gemini-3-pro'))

  // Submit Confirm Dispatch -> ALWAYS passes bypassAutoFailover: true
  controller.updateConfirmDrawer({ taskDescription: '人工选路确认执行' })
  await controller.submitConfirmDispatch()
  const confirmCall = calls.filter((c) => c.route === 'router.quickDispatch').at(-1)
  assert.equal(confirmCall?.input.bypassAutoFailover, true)
  assert.equal(confirmCall?.input.agent, 'codex')

  // Remote Q4=B lock still hard-disables Quick & Confirm Dispatch
  const remote = createMockPanelHarness({ hostKind: 'paired-server' })
  await remote.controller.bootstrap()
  const remoteTree = <TarPanelApp state={remote.controller.getState()} controller={remote.controller} />
  assert.ok(findByTestId(remoteTree, 'remote-degraded-banner'))
  assert.equal(findByTestId(remoteTree, 'quick-dispatch-btn')?.props.disabled, true)
  assert.equal(findByTestId(remoteTree, 'confirm-dispatch-open-btn')?.props.disabled, true)
})

// =========================================================================
// 8. Roster Search, Layer Filter, L1 Prompt Sources & Skills/Status Focus
// =========================================================================

test('roster filters, L1 sources, skills projection, AGENTS.md opt-in, and terminal vs chat focus remain intact', async () => {
  const { controller, calls } = createMockPanelHarness({ hostKind: 'local' })
  await controller.bootstrap()

  controller.setState({ rosterLayerFilter: 'L1' })
  let tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'roster-item-custom/perf-auditor'))
  assert.equal(findByTestId(tree, 'roster-item-builtin/reviewer'), null)

  controller.setState({ rosterLayerFilter: 'all' })
  await controller.searchRoster('评审')
  assert.ok(calls.some((c) => c.route === 'router.roster.search' && c.input.query === '评审'))
  await controller.selectRole('builtin/reviewer')
  assert.ok(controller.getState().personaMarkdown?.includes('builtin/reviewer'))

  // dsh role opens confirm drawer with chat surface auto-selected
  const perfMember = makeMembers()[1]
  controller.openConfirmDrawer(perfMember)
  assert.equal(controller.getState().confirmDrawer.surface, 'chat')
  controller.closeConfirmDrawer()

  // L1 prompt sources
  controller.setState({ sourceImportPath: '/tmp/new-pack', sourceImportMode: 'snapshot', sourceImportNamespace: 'ops' })
  await controller.importPromptSource()
  await controller.togglePromptSource('src-custom', false)
  await controller.removePromptSource('src-custom')
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'import'))
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'toggle'))
  assert.ok(calls.some((c) => c.route === 'router.roster.manage' && c.input.action === 'remove'))

  // Skills view
  controller.setView('skills')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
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

  // Remote AGENTS.md opt-in disables write/remove and keeps read-only copy
  const remote = createMockPanelHarness({ hostKind: 'ssh' })
  await remote.controller.bootstrap()
  remote.controller.setView('skills')
  const remoteSkillsTree = <TarPanelApp state={remote.controller.getState()} controller={remote.controller} />
  assert.ok(findByTestId(remoteSkillsTree, 'agents-md-remote-banner'))
  assert.equal(findByTestId(remoteSkillsTree, 'agents-md-write-btn')?.props.disabled, true)
  assert.equal(findByTestId(remoteSkillsTree, 'agents-md-remove-btn')?.props.disabled, true)
  assert.ok(findByTestId(remoteSkillsTree, 'agents-md-copy-btn'))

  // Status focus session (Terminal vs pure Chat)
  controller.setView('status')
  tree = <TarPanelApp state={controller.getState()} controller={controller} />
  assert.ok(findByTestId(tree, 'run-row-run-alpha'))
  assert.ok(findByTestId(tree, 'worker-row-ctx_term'))
  assert.ok(findByTestId(tree, 'worker-row-ctx_chat'))
  assert.ok(findByTestId(tree, 'status-diagnostics-card'))
  assert.ok(renderToHtml(tree).includes('tar-anchor-cooldowns'))
  assert.ok(renderToHtml(tree).includes('tar-anchor-concurrency'))

  await controller.focusSession({ terminalId: 'term-9', workspaceId: 'ws-1' })
  assert.equal(controller.getState().lastFocusHint, null)
  await controller.focusSession({ terminalId: null, workspaceId: 'ws-1' })
  assert.ok(controller.getState().lastFocusHint?.includes('纯 Chat'))
})

// =========================================================================
// 9. End-to-End Integration Smoke Test with Real Worker (`src/worker.ts`)
// =========================================================================

test('panel controller integrates end-to-end with real worker RPC handlers, cooldowns, and navigation handshake', async () => {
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

    // Real cooldown set + clear via worker RPC + P0 navigation target
    const cdOk = await controller.setCooldown({
      agent: 'claude',
      scope: 'agent',
      preset: '30m',
      message: 'E2E 手动熔断测试',
    })
    assert.equal(cdOk, true)
    assert.equal(controller.getState().status?.cooldowns?.activeCount, 1)

    await worker.command('team-router.openStatusTarget')
    const postedNav = worker.posts.filter((m) => m.event === 'router.navigate').at(-1)
    assert.ok(postedNav?.payload, 'openStatusTarget must post router.navigate intent')
    for (const fn of panelListeners.get('router.navigate') || []) fn(postedNav!.payload)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(controller.getState().activeView, 'status')
    assert.equal(controller.getState().navigationAnchor?.target, 'cooldowns')

    const clearOk = await controller.clearCooldown({ key: 'agent:claude' })
    assert.equal(clearOk, true)
    assert.equal(controller.getState().status?.cooldowns?.activeCount, 0)

    // Real v5 routing policy + fallback chain save
    await controller.setAgentPolicy('claude', { maxConcurrent: 2 })
    assert.equal(controller.getState().config?.routing.agentPolicies?.claude?.maxConcurrent, 2)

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
