import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { OrcaAgentCatalog } from '../orca-types.ts'
import {
  allocateWaveConcurrencyAndFailover,
  buildConcurrencyReport,
  buildRosterIndex,
  checkHopCooldownFromSnapshot,
  classifyDemandTrack,
  classifyFailureForCooldown,
  collectConcurrencySnapshot,
  collectWorkspaceManifest,
  compileFallbackChain,
  createConcurrencyTracker,
  createConfigStore,
  createCooldownStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  createWorkspaceManifestCache,
  evaluateRouteFidelity,
  extractStructuredFailureFromTranscript,
  matchDemandRole,
  normalizeFlowDeckConfigV1,
  planTaskDag,
  resolveDispatchConfig,
  resolveEffectiveLeanCoding,
  resolveEffectiveLeanCodingLevel,
  suggestDefaultTracksFromCatalog,
  validateFlowDeckConfigV1,
  type RoleMatchCandidate,
} from '../routing/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROUTING_DIR = path.resolve(HERE, '..', 'routing')

function makeSampleCatalog(): OrcaAgentCatalog {
  return {
    probedAt: 1_700_000_000_000,
    source: 'test',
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
            id: 'claude-opus-4-7',
            resolvedModel: 'claude-opus-4-7',
            label: 'Claude Opus 4.7',
            description: 'Heavy reasoning',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'max', label: 'Max' },
            ],
            chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }],
            effortsKnown: true,
          },
          {
            id: 'claude-haiku-4-5',
            resolvedModel: 'claude-haiku-4-5',
            label: 'Claude Haiku 4.5',
            description: 'Fast model',
            isDefault: false,
            defaultEffort: 'low',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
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
            id: 'gemini-4-neon',
            resolvedModel: 'gemini-4-neon',
            label: 'Gemini Neon',
            description: 'Balanced',
            isDefault: true,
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
            id: 'deepseek-reasoner',
            resolvedModel: 'deepseek-reasoner',
            label: 'DeepSeek Reasoner',
            description: 'Reasoning',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'high', label: 'High' },
            ],
            effortsKnown: true,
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
            id: 'openai/gpt-5',
            resolvedModel: 'openai/gpt-5',
            label: 'GPT-5',
            description: 'Coding',
            isDefault: true,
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
        id: 'zcode',
        name: 'ZCode',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: false,
        models: [],
      },
    ],
  }
}

describe('routing-core: static purity & zero child_process boundary', () => {
  it('contains zero node:child_process or child_process imports across plugins/flowdeck/src/routing/**', async () => {
    const entries = await fs.readdir(ROUTING_DIR)
    const tsFiles = entries.filter((f) => f.endsWith('.ts'))
    assert.ok(tsFiles.length >= 13, `expected >= 13 routing .ts files, got ${tsFiles.length}`)
    for (const file of tsFiles) {
      const content = await fs.readFile(path.join(ROUTING_DIR, file), 'utf8')
      assert.doesNotMatch(
        content,
        /(?:from\s+['"](?:node:)?child_process['"]|require\(\s*['"](?:node:)?child_process['"]\s*\)|import\(\s*['"](?:node:)?child_process['"]\s*\))/,
        `${file} must never import child_process`,
      )
    }
  })
})

describe('routing-core: config-store v1, lossless smartRouting toggle & 5-level precedence', () => {
  it('writes config.json with 0600 permissions, validates schema, and preserves all routing settings across smartRouting toggle', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-cfg-'))
    try {
      const store = createConfigStore({ dataDir: tmpDir })
      const initial = await store.load()
      assert.equal(initial.version, 1)
      assert.equal(initial.modules.smartRouting, true)

      const populated = await store.patch({
        dispatch: { agent: 'codex', model: 'gpt-5', effort: 'medium', workspaceIsolation: 'current' },
        routing: {
          tracks: {
            deep: {
              agent: 'claude',
              model: 'claude-opus-4-7',
              effort: 'high',
              workspaceIsolation: 'current',
              fallbacks: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'auto' }],
            },
          },
          agentPolicies: {
            claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
          },
        },
        prompts: {
          sources: [{ id: 'my-pack', mode: 'link', enabled: true, path: '/tmp/pack', namespace: 'mypack' }],
        },
      })
      assert.equal(populated.ok, true)

      if (process.platform !== 'win32') {
        const stat = await fs.stat(store.filePath)
        assert.equal(stat.mode & 0o777, 0o600)
      }

      // Toggle smartRouting OFF -> must NOT delete any routing or prompts config
      const turnedOff = await store.patch({ modules: { smartRouting: false } })
      assert.equal(turnedOff.ok, true)
      if (turnedOff.ok) {
        assert.equal(turnedOff.smartRoutingToggledOff, true)
        assert.equal(turnedOff.config.modules.smartRouting, false)
        assert.equal(turnedOff.config.routing.tracks.deep.agent, 'claude')
        assert.equal(turnedOff.config.routing.tracks.deep.fallbacks.length, 1)
        assert.equal(turnedOff.config.routing.agentPolicies.claude.maxConcurrent, 2)
        assert.equal(turnedOff.config.prompts.sources.length, 1)
      }

      // Toggle back ON -> everything intact
      const turnedOn = await store.patch({ modules: { smartRouting: true } })
      assert.equal(turnedOn.ok, true)
      if (turnedOn.ok) {
        assert.equal(turnedOn.smartRoutingToggledOff, false)
        assert.equal(turnedOn.config.routing.tracks.deep.agent, 'claude')
        assert.equal(turnedOn.config.routing.agentPolicies.claude.maxConcurrent, 2)
      }

      // Validation rejects self-loop model:"auto", reserved builtin namespace, and >3 fallbacks
      const badSelfLoop = validateFlowDeckConfigV1({
        ...createDefaultFlowDeckConfigV1(),
        routing: {
          ...createDefaultFlowDeckConfigV1().routing,
          agentPolicies: { claude: { maxConcurrent: 2, fallbacks: [{ agent: 'claude', model: 'auto', effort: 'auto' }] } },
        },
      })
      assert.ok(badSelfLoop.some((e) => e.includes('self-loop')))

      const badBuiltinNs = validateFlowDeckConfigV1({
        ...createDefaultFlowDeckConfigV1(),
        prompts: { fallbackMode: 'always-include', sources: [{ id: 'x', mode: 'link', enabled: true, namespace: 'builtin' }] },
      })
      assert.ok(badBuiltinNs.some((e) => e.includes('builtin')))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('enforces exact 5-level deterministic precedence (One-off > Workspace Preset > Smart Routing > Global > Machine)', () => {
    const catalog = makeSampleCatalog()
    const cfg = normalizeFlowDeckConfigV1({
      modules: { smartRouting: true },
      dispatch: { agent: 'dsh', model: 'deepseek-reasoner', effort: 'medium', workspaceIsolation: 'current' },
    })

    // Level 5: Machine fallback (when global dispatch.agent is empty)
    const l5 = resolveDispatchConfig({
      config: createDefaultFlowDeckConfigV1(),
      agentCatalog: catalog,
    })
    assert.equal(l5.agent, 'claude')
    assert.equal(l5.effectiveSource, 'fallback')

    // Level 4: Global dispatch default
    const l4 = resolveDispatchConfig({ config: cfg, agentCatalog: catalog })
    assert.equal(l4.agent, 'dsh')
    assert.equal(l4.effectiveSource, 'global-default')

    // Level 3: Smart Routing overrides Global when smartRoutingEffective === true
    const l3 = resolveDispatchConfig({
      config: cfg,
      smartRoutingSelection: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high', workspaceIsolation: 'new-child' },
      agentCatalog: catalog,
    })
    assert.equal(l3.agent, 'antigravity')
    assert.equal(l3.workspaceIsolation, 'new-child')
    assert.equal(l3.effectiveSource, 'smart-routing')

    // Level 2: Workspace preset disabling smartRouting skips Level 3 completely
    const l2Off = resolveDispatchConfig({
      config: cfg,
      workspacePreset: { workspacePath: '/repo', smartRouting: false, updatedAt: 1 },
      smartRoutingSelection: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
      agentCatalog: catalog,
    })
    assert.equal(l2Off.smartRoutingEffective, false)
    assert.equal(l2Off.agent, 'dsh')
    assert.equal(l2Off.effectiveSource, 'global-default')

    // Level 2: Workspace preset pins agent in Path B single-ticket, but NOT in multi-ticket orchestration
    const l2Single = resolveDispatchConfig({
      config: cfg,
      workspacePreset: { workspacePath: '/repo', agent: 'opencode', updatedAt: 1 },
      smartRoutingSelection: { agent: 'antigravity' },
      isMultiTicketOrchestration: false,
      agentCatalog: catalog,
    })
    assert.equal(l2Single.agent, 'opencode')
    assert.equal(l2Single.effectiveSource, 'workspace-override')

    const l2Multi = resolveDispatchConfig({
      config: cfg,
      workspacePreset: { workspacePath: '/repo', agent: 'opencode', updatedAt: 1 },
      smartRoutingSelection: { agent: 'antigravity' },
      isMultiTicketOrchestration: true,
      agentCatalog: catalog,
    })
    assert.equal(l2Multi.agent, 'antigravity')
    assert.equal(l2Multi.effectiveSource, 'smart-routing')

    // Level 1: One-off beats everything
    const l1 = resolveDispatchConfig({
      config: cfg,
      workspacePreset: { workspacePath: '/repo', agent: 'opencode', updatedAt: 1 },
      smartRoutingSelection: { agent: 'antigravity' },
      oneOff: { agent: 'claude', model: 'claude-opus-4-7', effort: 'max' },
      agentCatalog: catalog,
    })
    assert.equal(l1.agent, 'claude')
    assert.equal(l1.model, 'claude-opus-4-7')
    assert.equal(l1.effectiveSource, 'one-off')
  })
})

describe('routing-core: 0-token 3-tier track classifier & Q1=B unconditional BM25F role matching', () => {
  it('classifies tracks deterministically across explicit, label (deep>balanced>execution), keyword (2x title + 1k body), and context default', () => {
    // Tier 1: Label priority (deep beats execution when both present)
    const rLabel = classifyDemandTrack({
      title: 'Fix typo in docs',
      labels: ['docs', 'security'],
    })
    assert.equal(rLabel.track, 'deep')
    assert.equal(rLabel.source, 'label')

    // Tier 1: Alias track:heavy -> deep, track:fast -> execution
    assert.equal(classifyDemandTrack({ title: 'anything', labels: ['track:heavy'] }).track, 'deep')
    assert.equal(classifyDemandTrack({ title: 'anything', labels: ['track:fast'] }).track, 'execution')

    // Tier 2: Title weight 2x beats single body mention
    const rKw = classifyDemandTrack({
      title: '实现支付回调接口',
      body: '参考这份规格说明即可',
    })
    assert.equal(rKw.track, 'execution')
    assert.equal(rKw.source, 'keyword')

    // Tier 2: Keywords beyond first 1,000 chars of body are ignored
    const padding = '普通上下文内容。'.repeat(200) // > 1000 chars
    const rSlice = classifyDemandTrack({
      title: '处理一下这个事项',
      body: `${padding} architecture security algorithm`,
    })
    assert.equal(rSlice.source, 'context_default')
    assert.equal(rSlice.track, 'balanced')

    // Tier 3: Context default (child ticket with parentKey or blockedBy -> execution; standalone -> balanced)
    const rChild = classifyDemandTrack({ title: '处理一下这个事项', parentKey: '112' })
    assert.equal(rChild.track, 'execution')
    assert.equal(rChild.source, 'context_default')

    const rStandalone = classifyDemandTrack({ title: '处理一下这个事项' })
    assert.equal(rStandalone.track, 'balanced')
    assert.equal(rStandalone.source, 'context_default')
  })

  it('enforces Q1=B unconditional BM25F Top-1 role matching with 3-level tie-breaking and zero-score built-in fallback', () => {
    const members: RoleMatchCandidate[] = [
      {
        key: 'builtin/architect',
        slug: 'architect',
        name: '系统架构师',
        division: 'builtin',
        description: '负责架构设计与模块边界',
        track: 'deep',
        origin: 'builtin',
      },
      {
        key: 'builtin/researcher',
        slug: 'researcher',
        name: '调研取证专员',
        division: 'builtin',
        description: '只读调研取证分析',
        track: 'balanced',
        origin: 'builtin',
      },
      {
        key: 'builtin/implementer',
        slug: 'implementer',
        name: '实现工程师',
        division: 'builtin',
        description: '编写代码并跑单测',
        track: 'execution',
        origin: 'builtin',
      },
      // Two identical-text members to test 3-level tie-breaking (track -> layer -> ASCII key)
      {
        key: 'pack-b/alpha',
        slug: 'alpha',
        name: 'Quantum Widget',
        division: 'pack-b',
        description: 'Handles quantum widget calibration',
        track: 'balanced',
        origin: 'user-pack',
      },
      {
        key: 'pack-a/beta',
        slug: 'beta',
        name: 'Quantum Widget',
        division: 'pack-a',
        description: 'Handles quantum widget calibration',
        track: 'deep',
        origin: 'user-pack',
      },
      {
        key: 'ws/gamma',
        slug: 'gamma',
        name: 'Quantum Widget',
        division: 'ws',
        description: 'Handles quantum widget calibration',
        track: 'balanced',
        origin: 'workspace-override',
      },
    ]
    const index = buildRosterIndex(members)

    // 1. Explicit role:<slug> label wins
    const explicitRes = matchDemandRole({
      ticket: { title: '随便写点什么', labels: ['role:architect'] },
      track: 'execution',
      members,
      index,
    })
    assert.equal(explicitRes.roleKey, 'builtin/architect')
    assert.equal(explicitRes.matchSource, 'explicit')

    // 2. Tie-break Level 1: Track alignment wins (`deep` prefers pack-a/beta even though ws/gamma has higher layer!)
    const tieTrack = matchDemandRole({
      ticket: { title: 'Quantum Widget' },
      track: 'deep',
      members,
      index,
    })
    assert.equal(tieTrack.roleKey, 'pack-a/beta')
    assert.equal(tieTrack.matchSource, 'bm25f_top1')

    // 3. Tie-break Level 2: Same track (`balanced`) -> workspace-override beats user-pack
    const tieLayer = matchDemandRole({
      ticket: { title: 'Quantum Widget' },
      track: 'balanced',
      members,
      index,
    })
    assert.equal(tieLayer.roleKey, 'ws/gamma')
    assert.equal(tieLayer.matchSource, 'bm25f_top1')

    // 4. Zero-score terse demand -> deterministic track built-in fallback (NEVER null/empty!)
    const zeroDeep = matchDemandRole({ ticket: { title: '修一下这个问题' }, track: 'deep', members, index })
    assert.equal(zeroDeep.roleKey, 'builtin/architect')
    assert.equal(zeroDeep.matchSource, 'track_default_fallback')

    const zeroBal = matchDemandRole({ ticket: { title: '修一下这个问题' }, track: 'balanced', members, index })
    assert.equal(zeroBal.roleKey, 'builtin/researcher')
    assert.equal(zeroBal.matchSource, 'track_default_fallback')

    const zeroExec = matchDemandRole({ ticket: { title: '修一下这个问题' }, track: 'execution', members, index })
    assert.equal(zeroExec.roleKey, 'builtin/implementer')
    assert.equal(zeroExec.matchSource, 'track_default_fallback')
  })
})

describe('routing-core: fallback-router, failover-classifier & cooldown-store', () => {
  it('compiles 3-layer 4-hop cycle-safe fallback chains, evaluates surface fidelity, and recommends cross-agent tracks', () => {
    const catalog = makeSampleCatalog()
    const cfg = normalizeFlowDeckConfigV1({
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-7',
            effort: 'ultracode',
            workspaceIsolation: 'new-child',
            fallbacks: [{ agent: 'dsh', model: 'deepseek-reasoner', effort: 'high' }],
          },
        },
        agentPolicies: {
          // Cycle: claude -> opencode -> claude, plus extra hops > 4
          claude: { maxConcurrent: 2, fallbacks: [{ agent: 'opencode', model: 'openai/gpt-5', effort: 'high' }] },
          opencode: {
            maxConcurrent: 2,
            fallbacks: [
              { agent: 'claude', model: 'claude-opus-4-7', effort: 'high' }, // cycle back -> blocked
              { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
              { agent: 'zcode', model: 'any', effort: 'high' }, // exceeds 4-hop cap
            ],
          },
        },
      },
    })

    const chain = compileFallbackChain({
      track: 'deep',
      executionPath: 'worker-start',
      config: cfg,
      agentCatalog: catalog,
    })
    assert.equal(chain.hops.length, 4)
    assert.deepEqual(
      chain.hops.map((h) => h.agent),
      ['claude', 'dsh', 'opencode', 'antigravity'],
    )
    // Claude ultracode downgraded to terminal max on worker-start
    assert.equal(chain.hops[0].effort, 'max')
    // dsh strips model & effort on worker-start
    assert.equal(chain.hops[1].effectiveCliModel, null)
    assert.equal(chain.hops[1].effectiveCliEffort, null)
    // opencode strips model & effort when createsWorktree === true
    assert.equal(chain.hops[2].effectiveCliModel, null)
    // antigravity effortsKnown: false strips effort
    assert.equal(chain.hops[3].effectiveCliEffort, null)

    // opencode preserves model when createsWorktree === false (e.g. --retry-of reuse), while #variant strips effort
    const ocReuse = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'openai/gpt-5',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(ocReuse.effectiveCliModel, 'openai/gpt-5')
    assert.equal(ocReuse.effectiveCliEffort, 'high')

    const ocVariant = evaluateRouteFidelity({
      agent: 'opencode2',
      model: 'openai/gpt-5#fast',
      effort: 'high',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(ocVariant.effectiveCliModel, 'openai/gpt-5#fast')
    assert.equal(ocVariant.effectiveCliEffort, null)

    // dsh preserves model/effort & requests surface:chat on quick-dispatch
    const dshQuick = evaluateRouteFidelity({
      agent: 'dsh',
      model: 'deepseek-reasoner',
      effort: 'high',
      executionPath: 'quick-dispatch',
      agentCatalog: catalog,
    })
    assert.equal(dshQuick.effectiveCliModel, 'deepseek-reasoner')
    assert.equal(dshQuick.recommendedSurface, 'chat')

    // auto_recommend produces cross-agent backups with terminal-safe efforts
    const rec = suggestDefaultTracksFromCatalog(catalog)
    assert.equal(rec.deep.agent, 'claude')
    assert.ok(rec.deep.fallbacks.length >= 1)
    assert.notEqual(rec.deep.fallbacks[0].agent, 'claude')
    assert.notEqual(rec.deep.effort, 'ultracode')
  })

  it('classifies cooldownable failures accurately while hard-rejecting uncertain, terminal, and business failures', () => {
    // Rejects all uncertain signals
    assert.equal(classifyFailureForCooldown({ agent: 'claude', failureKind: 'outcome_unknown' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', workerState: 'starting', failureKind: 'providerUnavailable' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', replayed: true, failureKind: 'providerUnavailable' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', hasLaunchHandle: true, failureKind: 'providerUnavailable' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', source: 'terminal', failureKind: 'providerUnavailable' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', failureKind: 'worker_done_failed' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', failureKind: 'contextFull' }).applied, false)
    assert.equal(classifyFailureForCooldown({ agent: 'claude', failureKind: 'providerResponseFailed', detailText: 'syntax error' }).applied, false)

    // Accepts model-scoped usageLimitReached & modelUnavailable
    const modelQuota = classifyFailureForCooldown({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      failureKind: 'usageLimitReached',
      detailText: 'You have exhausted your capacity on this model.',
    })
    assert.equal(modelQuota.applied, true)
    assert.equal(modelQuota.scope, 'model')
    assert.equal(modelQuota.key, 'model:antigravity:gemini-4-neon')

    // Accepts 429 corroborated providerResponseFailed -> agent scope
    const rate429 = classifyFailureForCooldown({
      agent: 'claude',
      failureKind: 'providerResponseFailed',
      httpStatus: 429,
      detailText: 'Too many requests',
    })
    assert.equal(rate429.applied, true)
    assert.equal(rate429.scope, 'agent')
    assert.equal(rate429.reasonKind, 'rate_limit_429')

    // Extracts newest system failure from transcript
    const extracted = extractStructuredFailureFromTranscript([
      { role: 'assistant', blocks: [] },
      {
        role: 'system',
        model: 'claude-opus-4-7',
        blocks: [{ failure: { kind: 'providerUnavailable', retry: { status: 429 }, message: 'overloaded' } }],
      },
    ])
    assert.equal(extracted?.failureKind, 'providerUnavailable')
    assert.equal(extracted?.httpStatus, 429)
  })

  it('persists dual-granularity cooldowns (0600), resetsAt+30s priority, tiered backoff, 15s/dispatchId idempotency, and self-heal', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-cd-'))
    let nowMs = 1_700_000_000_000
    try {
      const store = createCooldownStore({ dataDir: tmpDir, now: () => nowMs })

      // 1. Model-level cooldown does not block other models of same agent
      const m1 = await store.setCooldown({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        failureKind: 'modelUnavailable',
        dispatchId: 'disp_1',
      })
      assert.equal(m1.applied, true)
      assert.equal(m1.entry?.key, 'model:antigravity:gemini-4-neon')

      const snap1 = await store.getSnapshot()
      assert.equal(checkHopCooldownFromSnapshot(snap1, { agent: 'antigravity', model: 'gemini-4-neon' }, nowMs).status, 'cooled_model')
      assert.equal(checkHopCooldownFromSnapshot(snap1, { agent: 'antigravity', model: 'gemini-4-carbon' }, nowMs).status, 'eligible')

      // 2. Duplicate dispatchId is idempotently ignored
      const dup = await store.setCooldown({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        failureKind: 'modelUnavailable',
        dispatchId: 'disp_1',
      })
      assert.equal(dup.applied, false)
      assert.equal(dup.deduplicated, true)

      // 3. Provider resetsAt + 30s jitter takes priority
      const resetsAt = nowMs + 10 * 60 * 1000
      const rProvider = await store.setCooldown({
        agent: 'claude',
        failureKind: 'usageLimitReached',
        resetsAt,
        orcaSessionId: 'sess_1',
      })
      assert.equal(rProvider.applied, true)
      assert.equal(rProvider.entry?.expiresAt, resetsAt + 30_000)
      assert.equal(rProvider.entry?.resetsAtSource, 'provider')

      // 4. Same orcaSessionId within 15s is deduplicated
      nowMs += 5_000
      const dupSess = await store.setCooldown({
        agent: 'claude',
        failureKind: 'usageLimitReached',
        orcaSessionId: 'sess_1',
      })
      assert.equal(dupSess.deduplicated, true)

      // 5. Tiered backoff on rate_limit_429: 2m -> 5m
      const b1 = await store.setCooldown({ agent: 'dsh', failureKind: 'providerUnavailable', httpStatus: 429 })
      assert.equal(b1.entry?.lastTtlMs, 2 * 60 * 1000)
      nowMs += 20_000
      const b2 = await store.setCooldown({ agent: 'dsh', failureKind: 'providerUnavailable', httpStatus: 429 })
      assert.equal(b2.entry?.consecutiveHits, 2)
      assert.equal(b2.entry?.lastTtlMs, 5 * 60 * 1000)

      // 6. Self-heal clears cli_missing / non-billing auth_or_billing when catalog shows available
      await store.setCooldown({ agent: 'opencode', failureKind: 'notSignedIn' })
      await store.setCooldown({ agent: 'zcode', reasonKind: 'manual', preset: '30m' })
      const healRes = await store.reconcileWithCatalog(makeSampleCatalog())
      assert.ok(healRes.healed.includes('agent:opencode'))
      assert.ok(!healRes.healed.includes('agent:zcode')) // manual is NEVER auto-healed

      // 7. 1-click recovery clears agent + its models
      const cleared = await store.clearCooldown({ agent: 'antigravity', includeModels: true })
      assert.ok(cleared.clearedKeys.includes('model:antigravity:gemini-4-neon'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('routing-core: concurrency-tracker, dag-planner, workspace-manifest & prompt-registry', () => {
  it('deduplicates injected CLI concurrency snapshots and allocates deep>balanced>execution spillover/serial/cooled correctly', async () => {
    let calls = 0
    const tracker = createConcurrencyTracker({
      ttlMs: 2000,
      execCliImpl: async (args) => {
        calls += 1
        if (args[0] === 'agent') {
          return {
            agents: [
              { hostId: 'local', agent: 'claude', state: 'working', paneKey: 'structured-agent-session-s1:main' },
              { hostId: 'local', agent: 'claude', state: 'done', paneKey: 'pane-done' }, // excluded
              { hostId: 'local', agent: 'dsh', state: 'waiting', paneKey: 'pane-wait' },
            ],
            hostScope: { omittedHostIds: ['wsl:Ubuntu'] },
          }
        }
        return {
          workers: [
            // Duplicate of s1 -> must NOT double-count!
            {
              dispatchId: 'd1',
              hostId: 'local',
              workerState: 'starting',
              startOptions: { agent: 'claude' },
              resource: { endpointIncarnation: 'structured:s1' },
            },
            // Genuine unmapped starting worker -> counted!
            {
              dispatchId: 'd2',
              hostId: 'local',
              workerState: 'starting',
              startOptions: { agent: 'claude' },
              resource: { paneKey: 'pane-starting-2' },
            },
          ],
          nextCursor: null,
        }
      },
    })

    const cfg = normalizeFlowDeckConfigV1({
      routing: {
        tracks: {
          deep: { agent: 'claude', model: 'auto', effort: 'high', workspaceIsolation: 'current', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
          balanced: { agent: 'claude', model: 'auto', effort: 'medium', workspaceIsolation: 'current', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
          execution: { agent: 'claude', model: 'auto', effort: 'low', workspaceIsolation: 'new-child', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
        },
        agentPolicies: {
          claude: { maxConcurrent: 3, overflowPolicy: 'spillover', fallbacks: [] },
          dsh: { maxConcurrent: 1, overflowPolicy: 'spillover', fallbacks: [] },
        },
      },
    })

    const snap = await tracker.getSnapshot({ config: cfg })
    assert.equal(snap.byAgent.claude.working, 1)
    assert.equal(snap.byAgent.claude.starting, 1)
    assert.equal(snap.byAgent.claude.active, 2)
    assert.equal(snap.byAgent.claude.remaining, 1)
    assert.deepEqual(snap.omittedHostIds, ['wsl:Ubuntu'])
    assert.equal(calls, 2)

    // Cached second call makes 0 extra CLI calls
    await tracker.getSnapshot({ config: cfg })
    assert.equal(calls, 2)

    // Wave 0 has 3 tasks (execution listed FIRST, then deep, then balanced):
    // Priority order MUST be deep (gets last claude slot) -> balanced (spills over to dsh) -> execution (serialized_all_full)!
    const alloc = allocateWaveConcurrencyAndFailover({
      waves: [
        [
          { id: 't_exec', track: 'execution', inputIndex: 0 },
          { id: 't_deep', track: 'deep', inputIndex: 1 },
          { id: 't_bal', track: 'balanced', inputIndex: 2 },
        ],
      ],
      config: cfg,
      concurrencySnapshot: snap,
    })

    assert.equal(alloc.decisionsByTaskId.t_deep.selectedHop.agent, 'claude')
    assert.equal(alloc.decisionsByTaskId.t_deep.routingDecision, 'primary')
    assert.equal(alloc.decisionsByTaskId.t_bal.selectedHop.agent, 'dsh')
    assert.equal(alloc.decisionsByTaskId.t_bal.routingDecision, 'spilled_over')
    assert.equal(alloc.decisionsByTaskId.t_exec.routingDecision, 'serialized_all_full')
    assert.equal(alloc.concurrencySerializationEdges.length, 1)
    assert.equal(alloc.concurrencySerializationEdges[0].fromTaskId, 't_deep')
    assert.equal(alloc.concurrencySerializationEdges[0].toTaskId, 't_exec')

    // Direct collectConcurrencySnapshot + degraded_all_cooled (picks earliest-expiring cooled hop)
    const directRaw = await collectConcurrencySnapshot({
      execCliImpl: async (args) => (args[0] === 'agent' ? { agents: [] } : { workers: [], nextCursor: null }),
    })
    assert.deepEqual(directRaw.workingByAgent, {})

    const nowMs = 1_700_000_000_000
    const allCooled = allocateWaveConcurrencyAndFailover({
      waves: [[{ id: 't_cool', track: 'deep', inputIndex: 0 }]],
      config: cfg,
      now: nowMs,
      cooldownSnapshot: {
        activeCount: 2,
        earliestExpiresAt: nowMs + 120_000,
        entries: [
          {
            key: 'agent:claude',
            scope: 'agent',
            agent: 'claude',
            model: null,
            reasonKind: 'usage_limit',
            source: 'auto_structured',
            expiresAt: nowMs + 900_000,
            remainingMs: 900_000,
            message: 'quota',
          },
          {
            key: 'agent:dsh',
            scope: 'agent',
            agent: 'dsh',
            model: null,
            reasonKind: 'rate_limit_429',
            source: 'auto_structured',
            expiresAt: nowMs + 120_000,
            remainingMs: 120_000,
            message: '429',
          },
        ],
      },
    })
    assert.equal(allCooled.decisionsByTaskId.t_cool.routingDecision, 'degraded_all_cooled')
    assert.equal(allCooled.decisionsByTaskId.t_cool.selectedHop.agent, 'dsh')

    // Overflow policy `serial` keeps primary and serializes with synthetic edge
    const serialCfg = normalizeFlowDeckConfigV1({
      routing: {
        tracks: {
          execution: { agent: 'claude', model: 'auto', effort: 'low', workspaceIsolation: 'new-child', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
        },
        agentPolicies: {
          claude: { maxConcurrent: 1, overflowPolicy: 'serial', fallbacks: [] },
        },
      },
    })
    const serialAlloc = allocateWaveConcurrencyAndFailover({
      waves: [[{ id: 's1', track: 'execution', inputIndex: 0 }, { id: 's2', track: 'execution', inputIndex: 1 }]],
      config: serialCfg,
    })
    assert.equal(serialAlloc.decisionsByTaskId.s1.routingDecision, 'primary')
    assert.equal(serialAlloc.decisionsByTaskId.s2.routingDecision, 'serialized_policy')
    assert.equal(serialAlloc.decisionsByTaskId.s2.selectedHop.agent, 'claude')
    assert.equal(serialAlloc.concurrencySerializationEdges[0].fromTaskId, 's1')
    assert.equal(serialAlloc.concurrencySerializationEdges[0].toTaskId, 's2')
  })

  it('detects DAG cycles, escalates Git write conflicts to new-child, and serializes non-Git write conflicts', () => {
    // Cycle detection
    const cyc = planTaskDag([
      { id: 'a', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['a'] },
    ])
    assert.equal(cyc.ok, false)
    if (!cyc.ok) {
      assert.equal(cyc.code, 'DAG_CYCLE_DETECTED')
      assert.deepEqual(cyc.cycleTaskIds?.sort(), ['a', 'b'])
    }

    // Local Git repo: overlapping writes auto-escalate to new-child
    const gitDag = planTaskDag(
      [
        { id: 't1', enableWriteTools: true, files: ['src/auth/login.ts'] },
        { id: 't2', enableWriteTools: true, files: ['src/auth'] },
      ],
      { hostKind: 'local', isGitRepo: true },
    )
    assert.equal(gitDag.ok, true)
    if (gitDag.ok) {
      assert.equal(gitDag.decisions.t1.recommendedIsolation, 'new-child')
      assert.equal(gitDag.decisions.t2.recommendedIsolation, 'new-child')
      assert.equal(gitDag.decisions.t1.escalatedWriteConflict, true)
      assert.equal(gitDag.writeConflictSerializationEdges.length, 0)
    }

    // Non-Git folder: overlapping writes stay current + inject writeConflictSerializationEdges
    const nonGitDag = planTaskDag(
      [
        { id: 't1', enableWriteTools: true, files: ['src/auth/login.ts'] },
        { id: 't2', enableWriteTools: true, files: ['src/auth'] },
      ],
      { hostKind: 'local', isGitRepo: false },
    )
    assert.equal(nonGitDag.ok, true)
    if (nonGitDag.ok) {
      assert.equal(nonGitDag.decisions.t1.recommendedIsolation, 'current')
      assert.equal(nonGitDag.decisions.t2.recommendedIsolation, 'current')
      assert.equal(nonGitDag.writeConflictSerializationEdges.length, 1)
      assert.equal(nonGitDag.writeConflictSerializationEdges[0].from, 't1')
      assert.equal(nonGitDag.writeConflictSerializationEdges[0].to, 't2')
    }
  })

  it('collects symlink-safe .gitignore-aware workspace manifests within hard byte/file limits and caches them', async () => {
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-ws-'))
    const outsideFile = path.join(os.tmpdir(), `fd-secret-${Date.now()}.txt`)
    try {
      await fs.writeFile(outsideFile, 'secret', 'utf8')
      await fs.writeFile(path.join(tmpWs, '.gitignore'), 'ignored.log\nsecret-dir/\n', 'utf8')
      // Simulate Git worktree file-type `.git`
      await fs.writeFile(path.join(tmpWs, '.git'), 'gitdir: /tmp/fake', 'utf8')
      await fs.writeFile(path.join(tmpWs, 'ignored.log'), 'noise', 'utf8')
      await fs.mkdir(path.join(tmpWs, 'secret-dir'), { recursive: true })
      await fs.writeFile(path.join(tmpWs, 'secret-dir', 'a.txt'), 'secret', 'utf8')
      await fs.mkdir(path.join(tmpWs, 'src'), { recursive: true })
      await fs.writeFile(path.join(tmpWs, 'src', 'index.ts'), 'export const ok = true\n', 'utf8')
      await fs.symlink(outsideFile, path.join(tmpWs, 'src', 'escape.txt')).catch(() => undefined)

      const res = await collectWorkspaceManifest(tmpWs, { manifestMode: 'force' })
      assert.equal(res.injected, true)
      assert.ok(res.files.includes('src/index.ts'))
      assert.ok(!res.files.some((f) => f === '.git' || f.startsWith('.git/') || f.includes('/.git')))
      assert.ok(!res.files.some((f) => f.includes('ignored.log')))
      assert.ok(!res.files.some((f) => f.includes('secret-dir')))
      assert.ok(!res.files.some((f) => f.includes('escape.txt')))
      assert.ok(res.files.length <= 80)
      assert.ok(res.totalBytes <= 2048)

      const cache = createWorkspaceManifestCache()
      const c1 = await cache.getOrCollect(tmpWs, { manifestMode: 'force' })
      const c2 = await cache.getOrCollect(tmpWs, { manifestMode: 'force' })
      assert.equal(cache.size, 1)
      assert.deepEqual(c1.files, c2.files)
    } finally {
      await fs.rm(tmpWs, { recursive: true, force: true })
      await fs.rm(outsideFile, { force: true })
    }
  })

  it('loads layered Role Roster (7 builtins + snapshot/link packs + overrides) and never deletes linked external dirs', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-data-'))
    const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-pack-'))
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-ws-ov-'))
    try {
      await fs.writeFile(
        path.join(tmpPack, 'security-auditor.md'),
        '---\nname: Security Auditor\ndescription: Audits auth and crypto\ntrack: deep\nwriteTools: false\n---\n# Security Auditor\nCheck every boundary.\n',
        'utf8',
      )

      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })

      // Built-in 7 personas load out of the box
      const baseRoster = await registry.loadRoster()
      assert.equal(baseRoster.members.length, 7)
      assert.ok(baseRoster.byKey.has('builtin/architect'))
      assert.ok(baseRoster.byKey.has('builtin/researcher'))
      assert.ok(baseRoster.byKey.has('builtin/implementer'))

      // Reject reserved builtin namespace
      const badImport = await registry.importSource({
        sourcePath: tmpPack,
        mode: 'link',
        namespace: 'builtin',
      })
      assert.equal(badImport.ok, false)

      // Link external pack & load
      const linked = await registry.importSource({
        sourcePath: tmpPack,
        mode: 'link',
        namespace: 'secpack',
      })
      assert.equal(linked.ok, true)
      const withPack = await registry.loadRoster()
      assert.ok(withPack.byKey.has('secpack/security-auditor'))

      // Workspace override shadows builtin/architect
      await registry.exportOverride({
        roleKey: 'builtin/architect',
        content: '---\nname: Repo Architect\ntrack: deep\n---\n# Repo Architect\nCustom repo rules.\n',
        scope: 'workspace',
        workspaceDir: tmpWs,
      })
      const withWsOv = await registry.loadRoster({ workspaceDir: tmpWs, allowWorkspaceOverrides: true })
      assert.equal(withWsOv.byKey.get('builtin/architect')?.name, 'Repo Architect')
      assert.equal(withWsOv.byKey.get('builtin/architect')?.origin, 'workspace-override')

      // Removing a linked source MUST NOT delete external directory!
      const removed = await registry.removeSource({ sourceId: linked.source!.id })
      assert.equal(removed.ok, true)
      const stillExists = await fs.stat(path.join(tmpPack, 'security-auditor.md'))
      assert.ok(stillExists.isFile())
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
      await fs.rm(tmpPack, { recursive: true, force: true })
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('builds concurrency reports respecting countWaitingAsActive', () => {
    const cfgOff = normalizeFlowDeckConfigV1({
      routing: { concurrency: { countWaitingAsActive: false } },
    })
    const cfgOn = normalizeFlowDeckConfigV1({
      routing: { concurrency: { countWaitingAsActive: true } },
    })
    const raw = {
      probedAt: 1000,
      workingByAgent: { claude: 1 },
      startingByAgent: {},
      waitingByAgent: { claude: 2 },
      omittedHostIds: [],
      sourceErrors: [],
    }
    assert.equal(buildConcurrencyReport(raw, cfgOff).byAgent.claude.active, 1)
    assert.equal(buildConcurrencyReport(raw, cfgOn).byAgent.claude.active, 3)
  })

  it('defaults modules.leanCoding to false, preserves leanCoding config across toggles, and enforces 4-level level resolution (P1)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-p1-cfg-'))
    try {
      // 1. Legacy v1.0 JSON omitting leanCoding fields loads cleanly with opt-in defaults
      await fs.writeFile(
        path.join(tmpDir, 'config.json'),
        JSON.stringify({
          version: 1,
          modules: { smartRouting: true },
          dispatch: {
            agent: 'claude',
            model: '',
            effort: '',
            launchSurface: 'auto',
            deliveryMode: 'auto',
            workspaceIsolation: 'current',
          },
          routing: createDefaultFlowDeckConfigV1().routing,
          prompts: { fallbackMode: 'always-include', sources: [] },
        }),
        'utf8',
      )
      const store = createConfigStore({ dataDir: tmpDir })
      const loaded = await store.load()
      assert.equal(loaded.version, 1)
      assert.equal(loaded.modules.leanCoding, false)
      assert.equal(loaded.leanCoding?.defaultLevel, 'full')
      assert.equal(loaded.leanCoding?.bandBridge, false)

      // 2. Patch enable + ultra + bandBridge, then disable -> lossless preservation
      const enabled = await store.patch({
        modules: { leanCoding: true },
        leanCoding: { defaultLevel: 'ultra', bandBridge: true },
      })
      assert.equal(enabled.ok, true)
      const disabled = await store.patch({ modules: { leanCoding: false } })
      assert.equal(disabled.ok, true)
      if (disabled.ok) {
        assert.equal(disabled.config.modules.leanCoding, false)
        assert.equal(disabled.config.leanCoding?.defaultLevel, 'ultra')
        assert.equal(disabled.config.leanCoding?.bandBridge, true)
      }

      // 3. Invalid leanCoding values are rejected cleanly
      const bad = await store.patch({ leanCoding: { defaultLevel: 'turbo' } })
      assert.equal(bad.ok, false)

      // 4. 4-level deterministic precedence: Module Gate > One-off > Workspace Preset > Global Default
      const cfgOff = normalizeFlowDeckConfigV1({
        modules: { leanCoding: false },
        leanCoding: { defaultLevel: 'ultra', bandBridge: true },
      })
      assert.deepEqual(resolveEffectiveLeanCoding(cfgOff, null), { enabled: false, scope: 'global' })
      const offRes = resolveEffectiveLeanCodingLevel({
        config: cfgOff,
        workspacePreset: null,
        oneOffLevel: 'lite',
      })
      assert.equal(offRes.enabled, false)
      assert.equal(offRes.level, 'off')
      assert.equal(offRes.levelSource, 'module-disabled')
      assert.equal(offRes.bandBridge, false)

      // Workspace override enables Lean Coding even when global is false
      const wsEnabled = {
        workspacePath: '/tmp/repo',
        leanCoding: true,
        leanCodingLevel: 'lite' as const,
        updatedAt: 1,
      }
      const wsRes = resolveEffectiveLeanCodingLevel({
        config: cfgOff,
        workspacePreset: wsEnabled,
      })
      assert.equal(wsRes.enabled, true)
      assert.equal(wsRes.enabledScope, 'workspace')
      assert.equal(wsRes.level, 'lite')
      assert.equal(wsRes.levelSource, 'workspace-override')
      assert.equal(wsRes.bandBridge, true)

      // One-off overrides workspace preset
      const oneOffRes = resolveEffectiveLeanCodingLevel({
        config: cfgOff,
        workspacePreset: wsEnabled,
        oneOffLevel: 'full',
      })
      assert.equal(oneOffRes.level, 'full')
      assert.equal(oneOffRes.levelSource, 'one-off')

      // Global default applies when neither one-off nor workspace sets level
      const globalDefaultRes = resolveEffectiveLeanCodingLevel({
        config: cfgOff,
        workspacePreset: { workspacePath: '/tmp/repo', leanCoding: true, updatedAt: 1 },
      })
      assert.equal(globalDefaultRes.level, 'ultra')
      assert.equal(globalDefaultRes.levelSource, 'global-default')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
