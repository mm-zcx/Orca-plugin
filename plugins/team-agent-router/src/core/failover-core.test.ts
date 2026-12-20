import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, describe, test } from 'orca/testing';
import {
  CONFIG_VERSION,
  DEFAULT_CONFIG,
  MAX_CONFIGURED_FALLBACKS_PER_LAYER,
  mergeConfigPatch,
  normalizeConfig,
  normalizeFallbackHop,
  normalizeFallbackList,
  validateConfig,
} from './config.js';
import {
  MAX_COMPILED_CHAIN_LENGTH,
  compileFallbackChain,
  evaluateRouteFidelity,
  resolveOrcaRoute,
  suggestDefaultTracksFromCatalog,
} from './routing.js';
import { suggestDefaultTracksFromCatalog as suggestFromCatalogModule } from './orca-catalog.js';
import {
  classifyFailureForCooldown,
  extractStructuredFailureFromTranscript,
  parseResetsAtMs,
} from './failover-classifier.js';
import {
  BACKOFF_LADDERS_MS,
  FIXED_COOLDOWN_TTL_MS,
  MAX_COOLDOWN_TTL_MS,
  PROVIDER_RESETS_AT_JITTER_MS,
  checkHopCooldownFromSnapshot,
  createCooldownStore,
  getCooldownStorePath,
} from './cooldown-store.js';
import {
  DEFAULT_CONCURRENCY_CACHE_TTL_MS,
  allocateWaveConcurrencyAndFailover,
  buildConcurrencyReport,
  collectConcurrencySnapshot,
  createConcurrencyTracker,
  selectHopForSingleTask,
} from './concurrency-tracker.js';

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tar-v05-t2-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const MULTI_AGENT_CATALOG = {
  probedAt: 1_766_200_000_000,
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
          description: 'Heavy reasoning',
          isDefault: true,
          defaultEffort: 'high',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
          chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }],
        },
        {
          id: 'claude-haiku-4-5',
          resolvedModel: 'claude-haiku-4-5',
          label: 'Claude Haiku 4.5',
          description: 'Fast model',
          isDefault: false,
          defaultEffort: 'low',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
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
          description: 'Default coding model',
          isDefault: true,
          defaultEffort: 'high',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'XHigh' },
          ],
          chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }],
        },
        {
          id: 'gpt-5.4-mini',
          resolvedModel: 'gpt-5.4-mini',
          label: 'GPT-5.4 Mini',
          description: 'Fast model',
          isDefault: false,
          defaultEffort: 'low',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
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
          id: 'gemini-4-pro',
          resolvedModel: 'gemini-4-pro',
          label: 'Gemini 4 Pro',
          description: 'Pro model',
          isDefault: true,
          defaultEffort: null,
          effortsKnown: false,
          efforts: [],
          chatEfforts: [],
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
          id: '["deepseek-official","deepseek-v4"]',
          resolvedModel: 'deepseek-v4',
          label: 'DeepSeek V4',
          description: '',
          isDefault: true,
          defaultEffort: 'high',
          effortsKnown: true,
          efforts: [
            { value: 'off', label: 'Off' },
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [],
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
          id: 'anthropic/claude-sonnet-4-6',
          resolvedModel: 'anthropic/claude-sonnet-4-6',
          label: 'Sonnet 4.6',
          description: '',
          isDefault: true,
          defaultEffort: 'medium',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [],
        },
        {
          id: 'openai/gpt-5#thinking',
          resolvedModel: 'openai/gpt-5#thinking',
          label: 'GPT-5 Thinking',
          description: '',
          isDefault: false,
          defaultEffort: null,
          effortsKnown: true,
          efforts: [
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      isDefault: false,
      available: false,
      unavailableReason: 'notSignedIn',
      supportsModel: true,
      models: [],
    },
  ],
};

// ---------------------------------------------------------------------------
// 1. config.json v5 Schema, Normalization & Validation
// ---------------------------------------------------------------------------

describe('T2.1 · config.json v5 schema, normalization, validation & patch', () => {
  test('CONFIG_VERSION is 5 and v4 config normalizes cleanly with zero-surprise defaults', () => {
    assert.equal(CONFIG_VERSION, 5);
    assert.equal(DEFAULT_CONFIG.version, 5);

    const v4Raw = {
      version: 4,
      defaultWorkspaceIsolation: 'new-child',
      prompts: { fallbackMode: 'always-include', sources: [] },
      routing: {
        autoInitialized: true,
        defaultAgent: 'claude',
        tracks: {
          deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high', worktreeMode: 'current' },
          balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current' },
          execution: { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low', worktreeMode: 'new-child' },
        },
        divisions: { security: 'claude' },
        agents: { 'builtin/reviewer': { agent: 'codex', model: 'gpt-5.4' } },
      },
    };

    const norm = normalizeConfig(v4Raw);
    assert.equal(norm.version, 5);
    assert.equal(norm.defaultWorkspaceIsolation, 'new-child');
    assert.deepEqual(norm.routing.tracks.deep.fallbacks, []);
    assert.deepEqual(norm.routing.tracks.balanced.fallbacks, []);
    assert.deepEqual(norm.routing.tracks.execution.fallbacks, []);
    assert.deepEqual(norm.routing.agentPolicies, {});
    assert.deepEqual(norm.routing.concurrency, {
      overflowPolicy: 'spillover',
      countWaitingAsActive: false,
    });
  });

  test('normalizes FallbackHop shorthand/object, dedups, strips primary duplicate & self-loop, caps at 3', () => {
    assert.deepEqual(normalizeFallbackHop('codex'), { agent: 'codex', model: 'auto', effort: 'auto' });
    assert.deepEqual(normalizeFallbackHop({ agent: 'claude-code', model: 'claude-haiku-4-5', effort: 'low' }), {
      agent: 'claude',
      model: 'claude-haiku-4-5',
      effort: 'low',
    });
    assert.equal(normalizeFallbackHop('invalid agent!'), null);

    const list = normalizeFallbackList(
      [
        { agent: 'claude', model: 'claude-opus-4-6', effort: 'high' }, // duplicates primary -> dropped
        'codex',
        { agent: 'codex', model: 'auto', effort: 'auto' }, // dup -> dropped
        { agent: 'dsh', model: 'deepseek-v4', effort: 'high' },
        'antigravity',
        'opencode', // 4th distinct -> truncated to 3
      ],
      { primaryHop: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high' } },
    );
    assert.equal(list.length, MAX_CONFIGURED_FALLBACKS_PER_LAYER);
    assert.deepEqual(list.map((h) => h.agent), ['codex', 'dsh', 'antigravity']);

    // agentPolicies supports singular `fallback` alias, strips same-agent model:'auto' self-loop,
    // allows same-agent concrete distinct model, and prunes empty policies
    const cfg = normalizeConfig({
      routing: {
        agentPolicies: {
          claude: {
            fallback: 'codex',
            fallbacks: [
              { agent: 'claude', model: 'auto', effort: 'auto' }, // self-loop -> stripped on load
              { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' }, // concrete model -> kept
            ],
            maxConcurrent: 2,
            overflowPolicy: 'serial',
          },
          codex: {
            fallbacks: [],
            maxConcurrent: null,
          },
        },
        concurrency: {
          overflowPolicy: 'serial',
          countWaitingAsActive: true,
        },
      },
    });

    assert.deepEqual(cfg.routing.agentPolicies.claude, {
      fallbacks: [
        { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' },
        { agent: 'codex', model: 'auto', effort: 'auto' },
      ],
      maxConcurrent: 2,
      overflowPolicy: 'serial',
    });
    assert.equal('codex' in cfg.routing.agentPolicies, false, 'empty agent policy must be pruned');
    assert.deepEqual(cfg.routing.concurrency, {
      overflowPolicy: 'serial',
      countWaitingAsActive: true,
    });
  });

  test('validateConfig enforces >3 layer cap, self-loop ban, maxConcurrent >= 1, and concurrency types', () => {
    const valid = validateConfig({
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: ['codex', { agent: 'dsh', model: 'deepseek-v4', effort: 'high' }],
          },
        },
        agents: {
          'builtin/architect': {
            fallbacks: ['antigravity'],
          },
        },
        agentPolicies: {
          claude: {
            fallbacks: [{ agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' }, 'codex'],
            maxConcurrent: 3,
            overflowPolicy: 'spillover',
          },
        },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
      },
    });
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));

    const tooManyTrack = validateConfig({
      routing: {
        tracks: {
          deep: { fallbacks: ['codex', 'dsh', 'antigravity', 'opencode'] },
        },
      },
    });
    assert.equal(tooManyTrack.ok, false);
    assert.match(tooManyTrack.errors.join(' '), /maximum of 3/);

    const selfLoop = validateConfig({
      routing: {
        agentPolicies: {
          claude: {
            fallbacks: [{ agent: 'claude', model: 'auto', effort: 'high' }],
          },
        },
      },
    });
    assert.equal(selfLoop.ok, false);
    assert.match(selfLoop.errors.join(' '), /self-loop/);

    for (const badMax of [0, -2, 1.5, Number.NaN, '2']) {
      const res = validateConfig({
        routing: {
          agentPolicies: {
            claude: { maxConcurrent: badMax },
          },
        },
      });
      assert.equal(res.ok, false, `maxConcurrent=${String(badMax)} must be rejected`);
    }

    const badConcurrency = validateConfig({
      routing: {
        concurrency: { overflowPolicy: 'round-robin', countWaitingAsActive: 'yes' },
      },
    });
    assert.equal(badConcurrency.ok, false);
    assert.equal(badConcurrency.errors.length, 2);
  });

  test('mergeConfigPatch updates tracks without wiping agents/agentPolicies/concurrency and rejects invalid patches', () => {
    const base = normalizeConfig({
      routing: {
        agents: { 'builtin/reviewer': { agent: 'codex', fallbacks: ['dsh'] } },
        agentPolicies: { claude: { fallbacks: ['codex'], maxConcurrent: 2, overflowPolicy: 'serial' } },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: true },
      },
    });

    const suggested = suggestDefaultTracksFromCatalog(MULTI_AGENT_CATALOG);
    const merged = mergeConfigPatch(base, {
      routing: {
        autoInitialized: true,
        defaultAgent: suggested.balanced.agent,
        tracks: suggested,
      },
    });

    assert.equal(merged.routing.tracks.deep.fallbacks.length, 2);
    assert.deepEqual(merged.routing.agents, base.routing.agents);
    assert.deepEqual(merged.routing.agentPolicies, base.routing.agentPolicies);
    assert.deepEqual(merged.routing.concurrency, base.routing.concurrency);

    assert.throws(
      () => mergeConfigPatch(base, { routing: { agentPolicies: { claude: { maxConcurrent: 0 } } } }),
      /maxConcurrent/,
    );
    assert.throws(
      () => mergeConfigPatch(base, { routing: { agentPolicies: { claude: { fallbacks: ['claude'] } } } }),
      /self-loop/,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Three-Layer Fallback Chain, Auto-Recommend & Cross-Hop Surface Fidelity
// ---------------------------------------------------------------------------

describe('T2.2 · 3-layer fallback chain compiler, auto_recommend & cross-hop fidelity', () => {
  test('compiles Primary -> Role -> Track -> Agent Global BFS with first-wins dedup and 4-hop cap', () => {
    const config = normalizeConfig({
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [
              { agent: 'codex', model: 'gpt-5.4', effort: 'high' }, // duplicates Role hop -> deduped
              { agent: 'antigravity', model: 'gemini-4-pro', effort: 'auto' },
              { agent: 'opencode', model: 'anthropic/claude-sonnet-4-6', effort: 'medium' },
            ],
          },
        },
        agents: {
          'builtin/architect': {
            track: 'deep',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
          },
        },
        agentPolicies: {
          claude: { fallbacks: ['dsh'] },
          codex: { fallbacks: ['pi'] },
        },
      },
    });

    const compiled = compileFallbackChain({
      member: { key: 'builtin/architect', slug: 'architect' },
      config,
      agentCatalog: MULTI_AGENT_CATALOG,
      executionPath: 'worker-start',
    });

    assert.equal(compiled.hops.length, MAX_COMPILED_CHAIN_LENGTH);
    assert.deepEqual(
      compiled.hops.map((h) => [h.hopIndex, h.sourceLayer, h.agent]),
      [
        [0, 'primary', 'claude'],
        [1, 'role-override', 'codex'],
        [2, 'track', 'antigravity'],
        [3, 'track', 'opencode'],
      ],
    );
  });

  test('BFS agent-policy expansion breaks cross-agent cycles (claude -> codex -> claude) and respects depth <= 3', () => {
    const cycleConfig = normalizeConfig({
      routing: {
        tracks: {
          balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current' },
        },
        agentPolicies: {
          claude: {
            fallbacks: [
              { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' },
              'codex',
            ],
          },
          codex: {
            fallbacks: [
              'claude', // cycle back to primary agent -> MUST be broken!
              'dsh',
            ],
          },
          dsh: { fallbacks: ['opencode'] },
        },
      },
    });

    const compiled = compileFallbackChain({
      track: 'balanced',
      config: cycleConfig,
      agentCatalog: MULTI_AGENT_CATALOG,
      executionPath: 'worker-start',
    });

    assert.equal(compiled.hops.length, 4);
    assert.deepEqual(
      compiled.hops.map((h) => `${h.agent}:${h.model}`),
      [
        'claude:claude-opus-4-6',
        'claude:claude-haiku-4-5',
        'codex:auto',
        'dsh:auto',
      ],
    );

    // Explicitly verify depth guard when maxTransitiveDepth = 2
    const depthConfig = normalizeConfig({
      routing: {
        tracks: { balanced: { agent: 'claude', model: 'auto', effort: 'auto', worktreeMode: 'current' } },
        agentPolicies: {
          claude: { fallbacks: ['codex'] },
          codex: { fallbacks: ['dsh'] },
          dsh: { fallbacks: ['opencode'] },
        },
      },
    });
    const depth2 = compileFallbackChain({
      track: 'balanced',
      config: depthConfig,
      maxTransitiveDepth: 2,
    });
    assert.deepEqual(depth2.hops.map((h) => h.agent), ['claude', 'codex', 'dsh']);
  });

  test('explicit agentOverride different from inherited agent resets model/effort to auto unless overridden', () => {
    const config = normalizeConfig({
      routing: {
        tracks: {
          deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high', worktreeMode: 'current' },
        },
      },
    });
    const routed = resolveOrcaRoute({
      track: 'deep',
      agentOverride: 'codex',
      config,
      agentCatalog: MULTI_AGENT_CATALOG,
    });
    assert.equal(routed.agent, 'codex');
    assert.equal(routed.model, 'auto');
    assert.equal(routed.effort, 'auto');
  });

  test('suggestDefaultTracksFromCatalog fills 1..2 cross-Agent terminal-safe backups, or 1 same-Agent alt model if ready < 2', () => {
    assert.equal(suggestDefaultTracksFromCatalog, suggestFromCatalogModule, 'orca-catalog re-exports routing implementation');

    const multi = suggestDefaultTracksFromCatalog(MULTI_AGENT_CATALOG);
    assert.equal(multi.deep.agent, 'claude');
    assert.equal(multi.deep.fallbacks.length, 2);
    // Preferred order: codex > antigravity (gemini is unavailable, skipped!)
    assert.deepEqual(multi.deep.fallbacks.map((h) => h.agent), ['codex', 'antigravity']);
    // Terminal-safe efforts only: codex gets 'xhigh' (not chatEffort 'ultracode'), antigravity (effortsKnown:false) gets 'auto'
    assert.equal(multi.deep.fallbacks[0].effort, 'xhigh');
    assert.equal(multi.deep.fallbacks[1].effort, 'auto');
    // Execution uses fast model on codex
    assert.equal(multi.execution.fallbacks[0].agent, 'codex');
    assert.equal(multi.execution.fallbacks[0].model, 'gpt-5.4-mini');
    assert.equal(multi.execution.fallbacks[0].effort, 'low');

    // Single ready agent -> fallback to 1 same-Agent alternative concrete model
    const singleAgentCatalog = {
      probedAt: Date.now(),
      source: 'orca-cli',
      agents: [MULTI_AGENT_CATALOG.agents[0], MULTI_AGENT_CATALOG.agents[5]], // claude ready, gemini unavailable
    };
    const single = suggestDefaultTracksFromCatalog(singleAgentCatalog);
    assert.equal(single.deep.fallbacks.length, 1);
    assert.equal(single.deep.fallbacks[0].agent, 'claude');
    assert.equal(single.deep.fallbacks[0].model, 'claude-haiku-4-5');
    assert.equal(single.execution.fallbacks.length, 1);
    assert.equal(single.execution.fallbacks[0].agent, 'claude');
    assert.equal(single.execution.fallbacks[0].model, 'claude-opus-4-6');
  });

  test('cross-hop evaluateRouteFidelity enforces dsh Path A/B, opencode createsWorktree reuse vs recreate, and unavailable skip', () => {
    // 1. opencode: createsWorktree=true strips model/effort; createsWorktree=false (--retry-of reuse) preserves model/effort
    const ocNew = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-6',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: true,
      executionPath: 'worker-start',
      agentCatalog: MULTI_AGENT_CATALOG,
      hopIndex: 2,
      taskId: 't-oc',
    });
    assert.equal(ocNew.effectiveCliModel, null);
    assert.equal(ocNew.effectiveCliEffort, null);
    assert.equal(ocNew.fidelityAdjustments.length, 2);
    assert.equal(ocNew.fidelityAdjustments[0].hopIndex, 2);
    assert.equal(ocNew.fidelityAdjustments[0].agent, 'opencode');
    assert.equal(ocNew.fidelityAdjustments[0].reason, 'opencode_model_forbidden_on_new_worktree');

    const ocReuse = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-6',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: MULTI_AGENT_CATALOG,
      hopIndex: 2,
    });
    assert.equal(ocReuse.effectiveCliModel, 'anthropic/claude-sonnet-4-6');
    assert.equal(ocReuse.effectiveCliEffort, 'high');
    assert.equal(ocReuse.fidelityAdjustments.length, 0);
    assert.match(String(ocReuse.worktreeReuseHint), /worker_workspace_gone/);

    // opencode #variant still strips --effort even when createsWorktree=false
    const ocReuseVariant = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'openai/gpt-5#thinking',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: MULTI_AGENT_CATALOG,
      hopIndex: 1,
    });
    assert.equal(ocReuseVariant.effectiveCliModel, 'openai/gpt-5#thinking');
    assert.equal(ocReuseVariant.effectiveCliEffort, null);
    assert.equal(ocReuseVariant.fidelityAdjustments[0].hopIndex, 1);
    assert.equal(ocReuseVariant.fidelityAdjustments[0].reason, 'opencode_effort_incompatible_with_variant');

    // 2. dsh Path A strips & tags hopIndex/agent; Path B preserves with --surface chat
    const dshWorker = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      executionPath: 'worker-start',
      agentCatalog: MULTI_AGENT_CATALOG,
      hopIndex: 1,
    });
    assert.equal(dshWorker.effectiveCliModel, null);
    assert.equal(dshWorker.effectiveCliEffort, null);
    assert.ok(dshWorker.fidelityAdjustments.every((a) => a.hopIndex === 1 && a.agent === 'dsh'));

    const dshQuick = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      executionPath: 'quick-dispatch',
      agentCatalog: MULTI_AGENT_CATALOG,
      hopIndex: 1,
    });
    assert.equal(dshQuick.effectiveCliModel, '["deepseek-official","deepseek-v4"]');
    assert.equal(dshQuick.recommendedSurface, 'chat');

    // 3. Unavailable hop marked skipped_unavailable without mutating config
    const cfg = normalizeConfig({
      routing: {
        tracks: {
          balanced: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'medium',
            worktreeMode: 'current',
            fallbacks: ['gemini', 'codex'],
          },
        },
      },
    });
    const beforeSnapshot = structuredClone(cfg);
    const chain = compileFallbackChain({
      track: 'balanced',
      config: cfg,
      agentCatalog: MULTI_AGENT_CATALOG,
    });
    assert.equal(chain.hops[1].agent, 'gemini');
    assert.equal(chain.hops[1].available, false);
    assert.equal(chain.hops[1].eligibility, 'skipped_unavailable');
    assert.deepEqual(cfg, beforeSnapshot, 'config must never be mutated');
  });
});

// ---------------------------------------------------------------------------
// 3. Shared Pure Failure Classifier
// ---------------------------------------------------------------------------

describe('T2.3 · failover-classifier.js #94 §2 & ADR-0006 §4.2 matrix', () => {
  test('classifies model-scoped vs agent-scoped failures accurately', () => {
    const modelUnavail = classifyFailureForCooldown({
      agent: 'claude',
      model: 'claude-opus-4-6',
      failureKind: 'modelUnavailable',
      detailText: 'Model claude-opus-4-6 is temporarily unavailable',
    });
    assert.equal(modelUnavail.applied, true);
    assert.equal(modelUnavail.scope, 'model');
    assert.equal(modelUnavail.key, 'model:claude:claude-opus-4-6');
    assert.equal(modelUnavail.reasonKind, 'model_unavailable');

    const modelUnavailUnknownModel = classifyFailureForCooldown({
      agent: 'claude',
      failureKind: 'modelUnavailable',
    });
    assert.equal(modelUnavailUnknownModel.applied, true);
    assert.equal(modelUnavailUnknownModel.scope, 'agent');
    assert.equal(modelUnavailUnknownModel.key, 'agent:claude');

    const modelScopedQuota = classifyFailureForCooldown({
      agent: 'antigravity',
      model: 'gemini-4-pro',
      failureKind: 'usageLimitReached',
      detailText: 'You have exhausted your capacity on this model. Try another model.',
      resetsAt: '2026-12-20T12:00:00Z',
    });
    assert.equal(modelScopedQuota.applied, true);
    assert.equal(modelScopedQuota.scope, 'model');
    assert.equal(modelScopedQuota.key, 'model:antigravity:gemini-4-pro');
    assert.equal(modelScopedQuota.reasonKind, 'usage_limit');
    assert.equal(modelScopedQuota.resetsAtMs, Date.parse('2026-12-20T12:00:00Z'));

    const acctQuota = classifyFailureForCooldown({
      agent: 'claude',
      model: 'claude-opus-4-6',
      failureKind: 'usageLimitReached',
      detailText: '5-hour usage limit reached',
    });
    assert.equal(acctQuota.applied, true);
    assert.equal(acctQuota.scope, 'agent');
    assert.equal(acctQuota.key, 'agent:claude');
    assert.equal(acctQuota.reasonKind, 'usage_limit');

    const provUnavail = classifyFailureForCooldown({
      agent: 'codex',
      failureKind: 'providerUnavailable',
      detailText: 'Server overloaded',
    });
    assert.equal(provUnavail.applied, true);
    assert.equal(provUnavail.scope, 'agent');
    assert.equal(provUnavail.reasonKind, 'rate_limit_429');

    const corroborated429 = classifyFailureForCooldown({
      agent: 'claude',
      failureKind: 'providerResponseFailed',
      detailText: 'rate_limit_error: too many requests',
    });
    assert.equal(corroborated429.applied, true);
    assert.equal(corroborated429.reasonKind, 'rate_limit_429');

    const uncorroboratedProv = classifyFailureForCooldown({
      agent: 'claude',
      failureKind: 'providerResponseFailed',
      detailText: 'Unexpected EOF from upstream',
    });
    assert.equal(uncorroboratedProv.applied, false);
    assert.equal(uncorroboratedProv.skippedReason, 'uncorroborated_provider_error');

    const dshBilling = classifyFailureForCooldown({
      agent: 'dsh',
      stopReason: 'error',
      detailText: 'Insufficient balance in DeepSeek account (x-ratelimit-limit-requests: 0)',
    });
    assert.equal(dshBilling.applied, true);
    assert.equal(dshBilling.scope, 'agent');
    assert.equal(dshBilling.reasonKind, 'auth_or_billing');
    assert.equal(dshBilling.isBillingExhaustion, true);

    const notSignedIn = classifyFailureForCooldown({
      agent: 'gemini',
      failureKind: 'notSignedIn',
    });
    assert.equal(notSignedIn.applied, true);
    assert.equal(notSignedIn.reasonKind, 'auth_or_billing');
    assert.equal(notSignedIn.isBillingExhaustion, false);

    const cliMissing = classifyFailureForCooldown({
      agent: 'codex',
      failureKind: 'cliMissing',
    });
    assert.equal(cliMissing.applied, true);
    assert.equal(cliMissing.reasonKind, 'cli_missing');
  });

  test('hard-rejects ALL #94 uncertain states, live Terminal text, bare status events, and business failures', () => {
    const uncertainCases = [
      { agent: 'claude', failureKind: 'outcome_unknown' },
      { agent: 'claude', failureKind: 'agent_session_operation_unknown' },
      { agent: 'claude', failureKind: 'agent_session_operation_expired' },
      { agent: 'claude', failureKind: 'usageLimitReached', worktreeCreateOutcome: 'unknown' },
      { agent: 'claude', failureKind: 'usageLimitReached', workerState: 'starting' },
      { agent: 'claude', failureKind: 'usageLimitReached', receiptState: 'outcome_unknown' },
      { agent: 'claude', failureKind: 'usageLimitReached', livenessVerdict: 'unverifiable' },
      { agent: 'claude', failureKind: 'usageLimitReached', replayed: true },
      { agent: 'claude', failureKind: 'providerRetrying', httpStatus: 429 },
      { agent: 'claude', failureKind: 'modelWait' },
      { agent: 'claude', failureKind: 'usageLimitReached', stageActivity: 'modelWait' },
      { agent: 'claude', failureKind: 'usageLimitReached', uncertain: true },
    ];
    for (const c of uncertainCases) {
      const res = classifyFailureForCooldown(c);
      assert.equal(res.applied, false, `Expected uncertain rejection for ${JSON.stringify(c)}`);
      assert.equal(res.skippedReason, 'uncertain_signal_rejected');
    }

    const terminalText = classifyFailureForCooldown({
      agent: 'claude',
      source: 'terminal',
      failureKind: 'providerResponseFailed',
      detailText: '429 rate_limit_error',
    });
    assert.equal(terminalText.applied, false);
    assert.equal(terminalText.skippedReason, 'live_terminal_text_rejected');

    const bareStatus = classifyFailureForCooldown({
      agent: 'claude',
      source: 'agent_status_changed',
      message: 'outcome=failure',
    });
    assert.equal(bareStatus.applied, false);
    assert.equal(bareStatus.skippedReason, 'uncorroborated_status_event');

    const businessCases = [
      { agent: 'claude', failureKind: 'worker_done_failed' },
      { agent: 'claude', failureKind: 'contextFull' },
      { agent: 'claude', failureKind: 'providerSafetyStopped' },
      { agent: 'claude', failureKind: 'cancelled' },
      { agent: 'claude', failureKind: 'attachmentInvalid' },
      { agent: 'claude', failureKind: 'commandRefused' },
      { agent: 'claude', observationKind: 'agentWait' },
      { agent: 'claude', failureKind: 'invalid_argument' },
      { agent: 'claude', failureKind: 'capability_unsupported' },
    ];
    for (const c of businessCases) {
      const res = classifyFailureForCooldown(c);
      assert.equal(res.applied, false, `Expected business rejection for ${JSON.stringify(c)}`);
      assert.equal(res.skippedReason, 'business_failure_not_cooldownable');
    }

    // Transcript extraction + parseResetsAtMs helper
    const extracted = extractStructuredFailureFromTranscript([
      { role: 'assistant', blocks: [{ text: 'working...' }] },
      {
        role: 'system',
        blocks: [
          {
            failure: {
              kind: 'usageLimitReached',
              detail: { text: '5-hour usage limit reached' },
              usageLimit: { resetsAt: '2026-12-20T15:00:00Z' },
            },
          },
        ],
      },
    ]);
    assert.ok(extracted);
    assert.equal(extracted?.failureKind, 'usageLimitReached');
    assert.equal(parseResetsAtMs('1766200000'), 1_766_200_000_000);
  });
});

// ---------------------------------------------------------------------------
// 4. Dual-Granularity Persistent Cooldown Store
// ---------------------------------------------------------------------------

describe('T2.4 · cooldown-store.js 0600 lazy persistence, TTL backoff, dedup & self-heal', () => {
  test('lazy creation (no empty file on read), atomic 0600 write, and agent > model lookup precedence', async () => {
    await withTempDir(async (dataDir) => {
      let clock = 1_766_200_000_000;
      const store = createCooldownStore({ dataDir, now: () => clock });
      const filePath = getCooldownStorePath(dataDir);

      // Reading/clearing before any write MUST NOT create cooldowns.json
      const emptySnap = await store.getSnapshot();
      assert.equal(emptySnap.activeCount, 0);
      assert.equal(await store.getEarliestExpiresAt(), null);
      await assert.rejects(() => fs.stat(filePath), /ENOENT/);

      // Set model-level cooldown first
      const mRes = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-6',
        failureKind: 'modelUnavailable',
      });
      assert.equal(mRes.applied, true);
      assert.equal(mRes.entry?.key, 'model:claude:claude-opus-4-6');
      assert.equal(mRes.entry?.expiresAt, clock + FIXED_COOLDOWN_TTL_MS.model_unavailable);

      if (process.platform !== 'win32') {
        assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
      }

      // Opus cooled, Haiku eligible
      assert.equal((await store.checkHop({ agent: 'claude', model: 'claude-opus-4-6' })).status, 'cooled_model');
      assert.equal((await store.checkHop({ agent: 'claude', model: 'claude-haiku-4-5' })).status, 'eligible');

      // Agent-level cooldown supersedes model-level cooldown for ALL models
      const aRes = await store.setCooldown({
        agent: 'claude',
        failureKind: 'usageLimitReached',
        detailText: '5-hour quota exceeded',
      });
      assert.equal(aRes.applied, true);
      assert.equal(aRes.entry?.key, 'agent:claude');

      assert.equal((await store.checkHop({ agent: 'claude', model: 'claude-opus-4-6' })).status, 'cooled_agent');
      assert.equal((await store.checkHop({ agent: 'claude', model: 'claude-haiku-4-5' })).status, 'cooled_agent');
    });
  });

  test('provider resetsAt (+30s jitter, cap 24h), tiered backoff ladders, lazy expiry & quiet-window reset', async () => {
    await withTempDir(async (dataDir) => {
      let clock = 1_766_200_000_000;
      const store = createCooldownStore({ dataDir, now: () => clock });

      // 1. Provider resetsAt + 30s jitter
      const r1 = await store.setCooldown({
        agent: 'claude',
        failureKind: 'usageLimitReached',
        resetsAt: clock + 10 * 60_000,
      });
      assert.equal(r1.entry?.resetsAtSource, 'provider');
      assert.equal(r1.entry?.expiresAt, clock + 10 * 60_000 + PROVIDER_RESETS_AT_JITTER_MS);

      // Far-future resetsAt clamped to 24h
      const rFar = await store.setCooldown({
        agent: 'codex',
        failureKind: 'usageLimitReached',
        resetsAt: clock + 72 * 60 * 60_000,
      });
      assert.equal(rFar.entry?.expiresAt, clock + MAX_COOLDOWN_TTL_MS);

      // 2. 429 tiered backoff ladder: 2m -> 5m -> 15m -> 15m
      const b1 = await store.setCooldown({
        agent: 'dsh',
        failureKind: 'providerUnavailable',
        detailText: '429 rate_limit_error',
      });
      assert.equal(b1.entry?.consecutiveHits, 1);
      assert.equal(b1.entry?.lastTtlMs, BACKOFF_LADDERS_MS.rate_limit_429[0]); // 2m

      // Expire after 2m and hit again -> escalates to 5m via backoffHistory
      clock += BACKOFF_LADDERS_MS.rate_limit_429[0] + 1000;
      const b2 = await store.setCooldown({
        agent: 'dsh',
        failureKind: 'providerUnavailable',
        detailText: '429 rate_limit_error',
      });
      assert.equal(b2.entry?.consecutiveHits, 2);
      assert.equal(b2.entry?.lastTtlMs, BACKOFF_LADDERS_MS.rate_limit_429[1]); // 5m

      // Expire after 5m and hit again -> escalates to 15m
      clock += BACKOFF_LADDERS_MS.rate_limit_429[1] + 1000;
      const b3 = await store.setCooldown({
        agent: 'dsh',
        failureKind: 'providerUnavailable',
        detailText: '429 rate_limit_error',
      });
      assert.equal(b3.entry?.consecutiveHits, 3);
      assert.equal(b3.entry?.lastTtlMs, BACKOFF_LADDERS_MS.rate_limit_429[2]); // 15m

      // Expire after 15m, wait full quiet window max(2 * 15m, 30m) = 30m -> resets to step 1 (2m)!
      clock += BACKOFF_LADDERS_MS.rate_limit_429[2] + 30 * 60_000 + 1000;
      const bReset = await store.setCooldown({
        agent: 'dsh',
        failureKind: 'providerUnavailable',
        detailText: '429 rate_limit_error',
      });
      assert.equal(bReset.entry?.consecutiveHits, 1);
      assert.equal(bReset.entry?.lastTtlMs, BACKOFF_LADDERS_MS.rate_limit_429[0]); // back to 2m

      // Usage limit ladder without resetsAt: 15m -> 30m -> 60m
      const u1 = await store.setCooldown({ agent: 'opencode', failureKind: 'usageLimitReached' });
      assert.equal(u1.entry?.lastTtlMs, BACKOFF_LADDERS_MS.usage_limit[0]);
      clock += BACKOFF_LADDERS_MS.usage_limit[0] + 1000;
      const u2 = await store.setCooldown({ agent: 'opencode', failureKind: 'usageLimitReached' });
      assert.equal(u2.entry?.lastTtlMs, BACKOFF_LADDERS_MS.usage_limit[1]);
      // Healthy completion resets backoffHistory after expiry
      clock += BACKOFF_LADDERS_MS.usage_limit[1] + 1000;
      await store.getSnapshot(); // trigger lazy expiry into backoffHistory
      await store.recordHealthyCompletion({ agent: 'opencode' });
      const uReset = await store.setCooldown({ agent: 'opencode', failureKind: 'usageLimitReached' });
      assert.equal(uReset.entry?.consecutiveHits, 1);
      assert.equal(uReset.entry?.lastTtlMs, BACKOFF_LADDERS_MS.usage_limit[0]);
    });
  });

  test('dispatchId & 15s (key, reasonKind) idempotent dedup, manual presets, self-heal, clear & earliestExpiresAt', async () => {
    await withTempDir(async (dataDir) => {
      let clock = 1_766_200_000_000;
      const store = createCooldownStore({ dataDir, now: () => clock });

      // 1. dispatchId dedup does not double-increment consecutiveHits, but refines resetsAt in place
      const first = await store.setCooldown({
        agent: 'claude',
        failureKind: 'providerUnavailable',
        dispatchId: 'ctx_abc123',
      });
      assert.equal(first.applied, true);
      assert.equal(first.entry?.consecutiveHits, 1);

      clock += 20_000; // even past 15s window, same dispatchId is deduplicated!
      const dupDispatch = await store.setCooldown({
        agent: 'claude',
        failureKind: 'providerUnavailable',
        dispatchId: 'ctx_abc123',
        resetsAt: clock + 5 * 60_000,
      });
      assert.equal(dupDispatch.applied, false);
      assert.equal(dupDispatch.deduplicated, true);
      assert.equal(dupDispatch.entry?.consecutiveHits, 1);
      assert.equal(dupDispatch.entry?.resetsAtSource, 'provider');

      // 2. Same (key, reasonKind) within 15s window without dispatchId is deduplicated
      const w1 = await store.setCooldown({ agent: 'codex', failureKind: 'providerUnavailable' });
      assert.equal(w1.applied, true);
      clock += 5_000;
      const w2 = await store.setCooldown({ agent: 'codex', failureKind: 'providerUnavailable' });
      assert.equal(w2.applied, false);
      assert.equal(w2.deduplicated, true);
      assert.equal(w2.entry?.consecutiveHits, 1);

      // 3. Manual presets (default 30m, 15m, sticky manual)
      const manualSticky = await store.setCooldown({
        agent: 'antigravity',
        reasonKind: 'manual',
        preset: 'manual',
        message: '手动暂停',
      });
      assert.equal(manualSticky.applied, true);
      assert.equal(manualSticky.entry?.expiresAt, null);

      const manual15 = await store.setCooldown({
        agent: 'dsh',
        reasonKind: 'manual',
        preset: '15m',
      });
      assert.equal(manual15.entry?.lastTtlMs, 15 * 60_000);

      // getEarliestExpiresAt ignores null sticky entry and finds earliest timed entry
      const earliest = await store.getEarliestExpiresAt();
      assert.equal(earliest, w1.entry?.expiresAt);

      // 4. Catalog probe self-heal clears cli_missing & notSignedIn, preserves billing & manual
      await store.setCooldown({ agent: 'opencode', failureKind: 'cliMissing' });
      await store.setCooldown({ agent: 'pi', failureKind: 'notSignedIn' });
      await store.setCooldown({
        agent: 'cursor',
        stopReason: 'error',
        detailText: 'Insufficient balance',
      });

      const healed = await store.reconcileWithCatalog({
        agents: [
          { id: 'opencode', available: true },
          { id: 'pi', available: true },
          { id: 'cursor', available: true },
          { id: 'antigravity', available: true },
        ],
      });
      assert.deepEqual(healed.healed.map((e) => e.agent).sort(), ['opencode', 'pi']);
      assert.equal((await store.checkHop({ agent: 'opencode' })).cooled, false);
      assert.equal((await store.checkHop({ agent: 'pi' })).cooled, false);
      assert.equal((await store.checkHop({ agent: 'cursor' })).cooled, true, 'billing exhaustion must not auto-heal');
      assert.equal((await store.checkHop({ agent: 'antigravity' })).cooled, true, 'manual sticky must not auto-heal');

      // 5. Clear with includeModels & clear all
      await store.setCooldown({ agent: 'claude', model: 'claude-opus-4-6', failureKind: 'modelUnavailable' });
      const clearedClaude = await store.clearCooldown({ agent: 'claude', includeModels: true });
      assert.deepEqual(clearedClaude.clearedKeys.sort(), ['agent:claude', 'model:claude:claude-opus-4-6']);

      const clearedAll = await store.clearCooldown({ all: true });
      assert.equal(clearedAll.remainingCount, 0);
      assert.ok(clearedAll.clearedKeys.length >= 3);
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Cross-Workspace Concurrency Tracker & Same-Wave Spillover Engine
// ---------------------------------------------------------------------------

describe('T2.5 · concurrency-tracker.js snapshot dedup, cache & ADR-0006 §3.3 wave spillover', () => {
  test('counts working + unmapped starting, dedups Structured Chat & Terminal panes, excludes done/waiting by default, passes omittedHostIds', async () => {
    const cliCalls: string[][] = [];
    const execCliImpl = async (args: string[]) => {
      cliCalls.push(args);
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              hostScope: { omittedHostIds: ['wsl:Ubuntu', 'ssh:prod-box'] },
              agents: [
                // Local working chat session
                {
                  hostId: 'local',
                  paneKey: 'structured-agent-session-sess_chat_1:main',
                  orcaSessionId: 'sess_chat_1',
                  agent: 'claude',
                  state: 'working',
                },
                // Duplicate paneKey in primary source -> deduped
                {
                  hostId: 'local',
                  paneKey: 'structured-agent-session-sess_chat_1:main',
                  orcaSessionId: 'sess_chat_1',
                  agent: 'claude',
                  state: 'working',
                },
                // Local working terminal session
                {
                  hostId: 'local',
                  paneKey: 'term-pane-2',
                  agent: 'claude',
                  state: 'working',
                },
                // Waiting session (excluded by default, included when countWaitingAsActive=true)
                {
                  hostId: 'local',
                  paneKey: 'term-pane-wait',
                  agent: 'claude',
                  state: 'waiting',
                },
                // Done / 2m reclaimable grace session -> strictly excluded
                {
                  hostId: 'local',
                  paneKey: 'term-pane-done',
                  agent: 'claude',
                  state: 'done',
                },
                // Remote host session -> strictly excluded from local count
                {
                  hostId: 'paired:mac-studio',
                  paneKey: 'remote-pane-1',
                  agent: 'claude',
                  state: 'working',
                },
              ],
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        const cursorIdx = args.indexOf('--cursor');
        if (cursorIdx === -1) {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                nextCursor: 'page2',
                workers: [
                  // Structured Chat worker ALREADY present in agent list -> MUST dedup via structured:<orcaSessionId>
                  {
                    dispatchId: 'ctx_already_chat',
                    hostId: 'local',
                    workerState: 'starting',
                    projection: { provider: { id: 'claude' }, liveness: { verdict: 'live' }, stage: { activity: 'working' } },
                    resource: { endpointIncarnation: 'structured:sess_chat_1' },
                  },
                  // Terminal worker ALREADY present in agent list -> MUST dedup via paneKey
                  {
                    dispatchId: 'ctx_already_term',
                    hostId: 'local',
                    workerState: 'starting',
                    projection: { provider: { id: 'claude' } },
                    resource: { paneKey: 'term-pane-2' },
                  },
                  // Unmapped starting worker (blind-spot patch) -> +1 starting
                  {
                    dispatchId: 'ctx_new_starting',
                    hostId: 'local',
                    workerState: 'starting',
                    startOptions: { agent: 'codex' },
                    resource: {},
                  },
                ],
              },
            }),
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              nextCursor: null,
              workers: [
                // Page 2 unmapped structured starting worker -> +1 starting for claude
                {
                  dispatchId: 'ctx_new_chat_starting',
                  hostId: 'local',
                  workerState: 'starting',
                  projection: { provider: { id: 'claude' } },
                  resource: { endpointIncarnation: 'structured:sess_brand_new' },
                },
              ],
            },
          }),
        };
      }
      throw new Error(`Unexpected CLI call: ${args.join(' ')}`);
    };

    const raw = await collectConcurrencySnapshot({ execCliImpl, now: () => 1000 });
    // Strictly zero agent.listSessions / agent read calls
    assert.deepEqual(cliCalls, [
      ['agent', 'list', '--json'],
      ['orchestration', 'worker-list', '--terminal-state', 'active', '--json', '--full'],
      ['orchestration', 'worker-list', '--terminal-state', 'active', '--json', '--full', '--cursor', 'page2'],
    ]);
    assert.deepEqual(raw.omittedHostIds, ['wsl:Ubuntu', 'ssh:prod-box']);

    const cfgDefault = normalizeConfig({
      routing: {
        agentPolicies: { claude: { maxConcurrent: 4 } },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
      },
    });
    const reportDefault = buildConcurrencyReport(raw, cfgDefault);
    assert.deepEqual(reportDefault.byAgent.claude, {
      working: 2,
      starting: 1,
      waiting: 1,
      active: 3,
      cap: 4,
      remaining: 1,
    });
    assert.deepEqual(reportDefault.byAgent.codex, {
      working: 0,
      starting: 1,
      waiting: 0,
      active: 1,
      cap: null,
      remaining: null,
    });

    const cfgCountWaiting = normalizeConfig({
      routing: {
        agentPolicies: { claude: { maxConcurrent: 4 } },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: true },
      },
    });
    const reportWithWaiting = buildConcurrencyReport(raw, cfgCountWaiting);
    assert.equal(reportWithWaiting.byAgent.claude.active, 4);
    assert.equal(reportWithWaiting.byAgent.claude.remaining, 0);
  });

  test('createConcurrencyTracker clamps TTL <= 2s and coalesces reads within cache window', async () => {
    let clock = 10_000;
    let calls = 0;
    const tracker = createConcurrencyTracker({
      ttlMs: 10_000, // clamped to 2000ms
      now: () => clock,
      execCliImpl: async (args) => {
        if (args[0] === 'agent') calls += 1;
        return { stdout: JSON.stringify({ ok: true, result: { agents: [], workers: [] } }) };
      },
    });
    assert.equal(tracker.ttlMs, DEFAULT_CONCURRENCY_CACHE_TTL_MS);

    await tracker.getSnapshot();
    assert.equal(calls, 1);

    clock += 1_500;
    await tracker.getSnapshot();
    assert.equal(calls, 1, 'cached within 2s TTL');

    clock += 600; // total 2100ms > 2000ms
    await tracker.getSnapshot();
    assert.equal(calls, 2, 'refreshed after 2s TTL');

    tracker.invalidate();
    await tracker.getSnapshot();
    assert.equal(calls, 3);
  });

  test('same-wave quota deduction prioritizes deep > balanced > execution + inputIndex, spills over on Wave 0, resets live baseline on Wave 1', () => {
    const config = normalizeConfig({
      routing: {
        tracks: {
          deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high', worktreeMode: 'current', fallbacks: ['codex'] },
          balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current', fallbacks: ['codex'] },
          execution: { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low', worktreeMode: 'new-child', fallbacks: ['codex'] },
        },
        agentPolicies: {
          claude: { maxConcurrent: 2, overflowPolicy: 'spillover' },
        },
      },
    });

    // Live active = 1 on claude -> only 1 slot left on Wave 0!
    const concurrencySnapshot = {
      workingByAgent: { claude: 1 },
      startingByAgent: {},
      waitingByAgent: {},
    };

    const result = allocateWaveConcurrencyAndFailover({
      waves: [
        [
          { id: 't-exec', inputIndex: 0, track: 'execution' },
          { id: 't-bal', inputIndex: 1, track: 'balanced' },
          { id: 't-deep', inputIndex: 2, track: 'deep' }, // highest track priority -> wins the last claude slot!
        ],
        [
          // Wave 1 starts with live baseline 0 -> gets full cap=2 on claude, 3rd task spills over to codex
          { id: 'w1-a', inputIndex: 0, track: 'balanced' },
          { id: 'w1-b', inputIndex: 1, track: 'balanced' },
          { id: 'w1-c', inputIndex: 2, track: 'execution' },
        ],
      ],
      config,
      agentCatalog: MULTI_AGENT_CATALOG,
      concurrencySnapshot,
    });

    // Wave 0: deep gets primary claude (1 live + 1 reserved = 2/2); balanced & execution spill over to codex
    assert.equal(result.decisionsByTaskId['t-deep'].routingDecision, 'primary');
    assert.equal(result.decisionsByTaskId['t-deep'].selectedHop.agent, 'claude');
    assert.equal(result.decisionsByTaskId['t-deep'].concurrencyDeduction.remainingAfter, 0);

    assert.equal(result.decisionsByTaskId['t-bal'].routingDecision, 'spilled_over');
    assert.equal(result.decisionsByTaskId['t-bal'].selectedHop.agent, 'codex');
    assert.equal(result.decisionsByTaskId['t-bal'].skipReasons[0].reason, 'cap_full');

    assert.equal(result.decisionsByTaskId['t-exec'].routingDecision, 'spilled_over');
    assert.equal(result.decisionsByTaskId['t-exec'].selectedHop.agent, 'codex');

    // Wave 1: baseline 0 -> w1-a & w1-b get claude, w1-c spills to codex
    assert.equal(result.decisionsByTaskId['w1-a'].routingDecision, 'primary');
    assert.equal(result.decisionsByTaskId['w1-b'].routingDecision, 'primary');
    assert.equal(result.decisionsByTaskId['w1-c'].routingDecision, 'spilled_over');
    assert.equal(result.decisionsByTaskId['w1-c'].selectedHop.agent, 'codex');
  });

  test('serial policy & all-exhausted fallbacks (serialized_all_full, degraded_all_cooled, unavailable_all)', () => {
    const now = 1_766_200_000_000;

    // 1. serial policy emits concurrencySerializationEdges
    const serialCfg = normalizeConfig({
      routing: {
        tracks: {
          balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current', fallbacks: ['codex'] },
        },
        agentPolicies: {
          claude: { maxConcurrent: 1, overflowPolicy: 'serial' },
        },
      },
    });
    const serialRes = allocateWaveConcurrencyAndFailover({
      waves: [[
        { id: 's1', inputIndex: 0, track: 'balanced' },
        { id: 's2', inputIndex: 1, track: 'balanced' },
        { id: 's3', inputIndex: 2, track: 'balanced' },
      ]],
      config: serialCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      now,
    });
    assert.equal(serialRes.decisionsByTaskId.s1.routingDecision, 'primary');
    assert.equal(serialRes.decisionsByTaskId.s2.routingDecision, 'serialized_policy');
    assert.equal(serialRes.decisionsByTaskId.s2.selectedHop.agent, 'claude');
    assert.equal(serialRes.decisionsByTaskId.s3.routingDecision, 'serialized_policy');
    assert.deepEqual(serialRes.concurrencySerializationEdges, [
      { fromTaskId: 's1', toTaskId: 's2', agent: 'claude', waveIndex: 0, reason: 'serialized_policy' },
      { fromTaskId: 's2', toTaskId: 's3', agent: 'claude', waveIndex: 0, reason: 'serialized_policy' },
    ]);

    // 2. serialized_all_full: both claude (cap 1) and codex (cap 1) saturate -> 3rd task serializes on claude
    const allFullCfg = normalizeConfig({
      routing: {
        tracks: {
          balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current', fallbacks: ['codex'] },
        },
        agentPolicies: {
          claude: { maxConcurrent: 1, overflowPolicy: 'spillover' },
          codex: { maxConcurrent: 1, overflowPolicy: 'spillover' },
        },
      },
    });
    const allFullRes = allocateWaveConcurrencyAndFailover({
      waves: [[
        { id: 'f1', inputIndex: 0, track: 'balanced' },
        { id: 'f2', inputIndex: 1, track: 'balanced' },
        { id: 'f3', inputIndex: 2, track: 'balanced' },
      ]],
      config: allFullCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      now,
    });
    assert.equal(allFullRes.decisionsByTaskId.f1.routingDecision, 'primary');
    assert.equal(allFullRes.decisionsByTaskId.f2.routingDecision, 'spilled_over');
    assert.equal(allFullRes.decisionsByTaskId.f3.routingDecision, 'serialized_all_full');
    assert.equal(allFullRes.decisionsByTaskId.f3.selectedHop.agent, 'claude');
    assert.deepEqual(allFullRes.concurrencySerializationEdges, [
      { fromTaskId: 'f1', toTaskId: 'f3', agent: 'claude', waveIndex: 0, reason: 'serialized_all_full' },
    ]);

    // 3. degraded_all_cooled: selects earliest expiresAt hop (ignoring sticky null -> +Infinity)
    const cooledCfg = normalizeConfig({
      routing: {
        tracks: {
          balanced: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'medium',
            worktreeMode: 'current',
            fallbacks: ['codex', 'dsh'],
          },
        },
      },
    });
    const cooledSnap = {
      entries: {
        'agent:claude': { key: 'agent:claude', agent: 'claude', expiresAt: null }, // sticky -> +Infinity
        'agent:codex': { key: 'agent:codex', agent: 'codex', expiresAt: now + 30 * 60_000 },
        'agent:dsh': { key: 'agent:dsh', agent: 'dsh', expiresAt: now + 5 * 60_000 }, // earliest!
      },
    };
    const degraded = selectHopForSingleTask({
      task: { id: 'c1', track: 'balanced' },
      config: cooledCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      cooldownSnapshot: cooledSnap,
      now,
    });
    assert.equal(degraded.routingDecision, 'degraded_all_cooled');
    assert.equal(degraded.selectedHop.agent, 'dsh');
    assert.equal(degraded.degradedAllCooled?.earliestExpiresAt, now + 5 * 60_000);
    assert.equal(degraded.degradedAllCooled?.remainingMs, 5 * 60_000);

    // 4. unavailable_all: all hops unavailable -> keeps primary with warning
    const unavailCfg = normalizeConfig({
      routing: {
        tracks: {
          balanced: { agent: 'gemini', model: 'auto', effort: 'auto', worktreeMode: 'current' },
        },
      },
    });
    const unavail = selectHopForSingleTask({
      task: { id: 'u1', track: 'balanced' },
      config: unavailCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      now,
    });
    assert.equal(unavail.routingDecision, 'unavailable_all');
    assert.equal(unavail.selectedHop.agent, 'gemini');
    assert.ok(unavail.warning);

    // 5. failover_prelaunch: model-level cooldown on Opus switches cleanly to same-Agent Haiku alt model
    const modelCoolCfg = normalizeConfig({
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [
              { agent: 'claude', model: 'claude-haiku-4-5', effort: 'low' },
              'codex',
            ],
          },
        },
      },
    });
    const modelCooledSnap = {
      entries: {
        'model:claude:claude-opus-4-6': {
          key: 'model:claude:claude-opus-4-6',
          agent: 'claude',
          model: 'claude-opus-4-6',
          expiresAt: now + 20 * 60_000,
        },
      },
    };
    const prelaunchRes = selectHopForSingleTask({
      task: { id: 'p1', track: 'deep' },
      config: modelCoolCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      cooldownSnapshot: modelCooledSnap,
      now,
    });
    assert.equal(prelaunchRes.routingDecision, 'failover_prelaunch');
    assert.equal(prelaunchRes.selectedHopIndex, 1);
    assert.equal(prelaunchRes.selectedHop.agent, 'claude');
    assert.equal(prelaunchRes.selectedHop.model, 'claude-haiku-4-5');
    assert.equal(prelaunchRes.skipReasons[0].reason, 'cooled_model');

    // 6. Remote paired-server task discloses remoteConcurrencyUncounted and does not enforce local cap
    const remoteRes = selectHopForSingleTask({
      task: { id: 'r1', track: 'balanced', hostKind: 'paired-server' },
      config: allFullCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      concurrencySnapshot: { workingByAgent: { claude: 5 }, startingByAgent: {}, waitingByAgent: {} },
      now,
    });
    assert.equal(remoteRes.routingDecision, 'primary');
    assert.equal(remoteRes.concurrencyDeduction.remoteConcurrencyUncounted, true);
  });
});
