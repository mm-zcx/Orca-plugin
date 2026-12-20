import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, describe, test } from 'orca/testing';
import {
  FAILOVER_PLAYBOOK_LINES,
  TAR_META_MAX_BYTES,
  TAR_META_VERSION,
  buildFallbackCandidateRecipes,
  buildPlanSpecFile,
  formatTarMetaComment,
  parseTarMetaFromSpec,
} from './brief-builder.js';
import {
  buildOrchestrationRetryCommand,
  listLocalActiveAgents,
  readStructuredAgentSession,
} from './orca-dispatcher.js';
import { createRouterService } from './router-service.js';
import { readTarEvents } from './tar-log.js';
import { TOOL_DEFINITIONS, isWriteCall } from '../mcp/mcp-server.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');

const MULTI_AGENT_CATALOG = {
  probedAt: 1_766_196_000_000,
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
          description: 'Deep model',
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
          description: '',
          isDefault: true,
          defaultEffort: 'high',
          effortsKnown: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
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
          label: 'Claude Sonnet 4.6',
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
          label: 'deepseek-v4',
          description: '',
          isDefault: true,
          defaultEffort: 'high',
          effortsKnown: true,
          efforts: [
            { value: 'off', label: 'Off' },
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
          chatEfforts: [],
        },
      ],
    },
  ],
};

async function withTempEnv(fn: (ctx: { root: string; dataDir: string; repoDir: string }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-t3-path-a-'));
  const dataDir = path.join(root, 'data');
  const repoDir = path.join(root, 'repo');
  await Promise.all([
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(path.join(repoDir, '.git'), { recursive: true }),
    fs.mkdir(path.join(repoDir, 'src'), { recursive: true }),
  ]);
  await fs.writeFile(path.join(repoDir, 'src', 'a.ts'), 'export const a = 1;\n');
  await fs.writeFile(path.join(repoDir, 'src', 'b.ts'), 'export const b = 2;\n');
  try {
    await fn({ root, dataDir, repoDir });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 1. Path A tar_plan_team: Spillover, Serial, All-Cooled, plan.json v2, failover_switched
// ---------------------------------------------------------------------------

describe('T3 Path A · tar_plan_team spillover, serialization edges, all-cooled & plan.json v2', () => {
  test('spills over wave tasks when primary reaches concurrency cap, writes TAR-META v2, plan.json v2, and failover_switched audit', async () => {
    await withTempEnv(async ({ dataDir, repoDir }) => {
      const fixedNow = 1_766_200_000_000;
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          now: () => fixedNow,
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'p-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => MULTI_AGENT_CATALOG,
          getConcurrencySnapshot: async () => ({
            probedAt: fixedNow,
            workingByAgent: { claude: 1 },
            startingByAgent: {},
            waitingByAgent: { claude: 2 },
            omittedHostIds: [],
            sourceErrors: [],
          }),
        },
      });

      const cfgRes = await service.executeTool('tar_config', {
        action: 'set',
        patch: {
          routing: {
            tracks: {
              deep: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'high',
                worktreeMode: 'current',
                fallbacks: [
                  { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
                  { agent: 'opencode', model: 'anthropic/claude-sonnet-4-6', effort: 'medium' },
                ],
              },
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'medium',
                worktreeMode: 'current',
                fallbacks: [
                  { agent: 'codex', model: 'gpt-5.4', effort: 'medium' },
                ],
              },
              execution: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'low',
                worktreeMode: 'new-child',
                fallbacks: [
                  { agent: 'codex', model: 'gpt-5.4', effort: 'low' },
                  { agent: 'opencode', model: 'anthropic/claude-sonnet-4-6', effort: 'high' },
                  { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high' },
                ],
              },
            },
            agentPolicies: {
              claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [] },
            },
            concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
          },
        },
      });
      assert.equal(cfgRes.ok, true);

      // Wave 0 has 1 external active claude + cap=2 -> only 1 slot left!
      // Track priority: deep (t_deep) gets claude primary; execution (t_exec) spills over to codex!
      const plan = await service.executeTool('tar_plan_team', {
        workspace: repoDir,
        tasks: [
          {
            id: 't_exec',
            roleKey: 'builtin/implementer',
            track: 'execution',
            taskTitle: 'Implement feature',
            taskDescription: 'Edit src/a.ts',
            files: ['src/a.ts'],
            enableWriteTools: true,
          },
          {
            id: 't_deep',
            roleKey: 'builtin/architect',
            track: 'deep',
            taskTitle: 'Design schema',
            taskDescription: 'Audit architecture',
            files: ['src/b.ts'],
            enableWriteTools: false,
          },
        ],
      }) as Record<string, unknown>;

      assert.equal(plan.ok, true, JSON.stringify(plan));
      assert.deepEqual(plan.concurrencySerializationEdges, []);
      const recipe = plan.orchestrationRecipe as { failoverPlaybook: string[] };
      assert.equal(Array.isArray(recipe.failoverPlaybook), true);
      assert.equal(recipe.failoverPlaybook.length, 5);
      assert.deepEqual(recipe.failoverPlaybook, [...FAILOVER_PLAYBOOK_LINES]);

      const tasks = plan.tasks as Array<Record<string, unknown>>;
      const tDeep = tasks.find((t) => t.planTaskId === 't_deep') as Record<string, unknown>;
      const tExec = tasks.find((t) => t.planTaskId === 't_exec') as Record<string, unknown>;

      // t_deep has deep priority -> stays on primary claude
      assert.equal((tDeep.routing as { agent: string }).agent, 'claude');
      assert.equal((tDeep.failover as { routingDecision: string }).routingDecision, 'primary');
      assert.equal((tDeep.failover as { selectedHopIndex: number }).selectedHopIndex, 0);
      assert.equal((tDeep.orchestrationCommands as { workerStartStandalone: string }).workerStartStandalone.includes('--agent claude'), true);

      // t_exec spilled over to codex (hop 1)
      assert.equal((tExec.routing as { agent: string }).agent, 'codex');
      assert.equal((tExec.routing as { model: string }).model, 'gpt-5.4');
      assert.equal((tExec.orchestrationCommands as { workerStartStandalone: string }).workerStartStandalone.includes('--agent codex'), true);

      const execFailover = tExec.failover as {
        routingDecision: string
        selectedHopIndex: number
        plannedPrimary: { agent: string; model: string; effort: string }
        skipReasons: Array<{ hopIndex: number; agent: string; reason: string }>
        concurrencyDeduction: { waveIndex: number; agent: string; cap: number | null }
        degradedAllCooled: null
        fallbackCandidates: Array<{
          hopIndex: number
          agent: string
          model: string
          effort: string
          retryCommand: string
          retryRecreateWorktreeCommand?: string | null
          fidelityAdjustments: Array<{ reason: string; hopIndex: number; agent: string }>
        }>
      };
      assert.equal(execFailover.routingDecision, 'spilled_over');
      assert.equal(execFailover.selectedHopIndex, 1);
      assert.equal(execFailover.plannedPrimary.agent, 'claude');
      assert.equal(execFailover.skipReasons.length, 1);
      assert.equal(execFailover.skipReasons[0].reason, 'cap_full');
      assert.equal(execFailover.degradedAllCooled, null);
      // Remaining candidates after hop 1: opencode (hop 2), dsh (hop 3)
      assert.equal(execFailover.fallbackCandidates.length, 2);
      assert.equal(execFailover.fallbackCandidates[0].agent, 'opencode');
      assert.equal(execFailover.fallbackCandidates[1].agent, 'dsh');

      // TAR-META v2 in materialized spec-file
      const execSpec = await fs.readFile(String(tExec.specFilePath), 'utf8');
      const execMeta = parseTarMetaFromSpec(execSpec);
      assert.ok(execMeta);
      assert.equal(execMeta?.v, 2);
      assert.equal(execMeta?.plannedPrimaryAgent, 'claude');
      assert.equal(execMeta?.selectedAgent, 'codex');
      assert.equal(execMeta?.selectedModel, 'gpt-5.4');
      assert.equal(execMeta?.routingDecision, 'spilled_over');
      assert.equal(execMeta?.hopIndex, 1);
      assert.equal('personaSha256' in (execMeta || {}), false);

      // plan.json schemaVersion: 2 without personaSha256 / SkillOpt fields
      const planJson = JSON.parse(await fs.readFile(path.join(String(plan.planDir), 'plan.json'), 'utf8')) as {
        schemaVersion: number
        concurrencySerializationEdges: unknown[]
        tasks: Array<Record<string, unknown>>
      };
      assert.equal(planJson.schemaVersion, 2);
      assert.deepEqual(planJson.concurrencySerializationEdges, []);
      for (const lt of planJson.tasks) {
        assert.equal('personaSha256' in lt, false, 'plan.json v2 must drop personaSha256');
      }

      // tar.ndjson records plan_created AND failover_switched for t_exec (hopIndex > 0)
      const events = await readTarEvents(dataDir, { limit: 20 });
      const planEv = events.find((e) => e.event === 'plan_created');
      assert.ok(planEv);
      assert.equal(planEv?.spilloverCount, 1);
      const switchEv = events.find((e) => e.event === 'failover_switched');
      assert.ok(switchEv, 'must record failover_switched when selectedHopIndex > 0');
      assert.equal(switchEv?.path, 'path_a_plan');
      assert.equal(switchEv?.fromAgent, 'claude');
      assert.equal(switchEv?.toAgent, 'codex');
      assert.equal(switchEv?.toHopIndex, 1);
    });
  });

  test('serial overflow injects concurrencySerializationEdges into synthetic --deps without polluting user dependsOn or writeConflictMatrix', async () => {
    await withTempEnv(async ({ dataDir, repoDir }) => {
      const fixedNow = 1_766_200_000_000;
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          now: () => fixedNow,
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'p-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => MULTI_AGENT_CATALOG,
          getConcurrencySnapshot: async () => ({
            probedAt: fixedNow,
            workingByAgent: {},
            startingByAgent: {},
            waitingByAgent: {},
            omittedHostIds: [],
            sourceErrors: [],
          }),
        },
      });

      await service.executeTool('tar_config', {
        action: 'set',
        patch: {
          routing: {
            tracks: {
              balanced: { agent: 'claude', model: 'claude-opus-4-6', effort: 'medium', worktreeMode: 'current', fallbacks: [] },
            },
            agentPolicies: {
              claude: { maxConcurrent: 1, overflowPolicy: 'serial', fallbacks: [] },
            },
            concurrency: { overflowPolicy: 'serial', countWaitingAsActive: false },
          },
        },
      });

      const plan = await service.executeTool('tar_plan_team', {
        workspace: repoDir,
        tasks: [
          { id: 'r1', roleKey: 'builtin/reviewer', track: 'balanced', taskDescription: 'Review a.ts', files: ['src/a.ts'] },
          { id: 'r2', roleKey: 'builtin/reviewer', track: 'balanced', taskDescription: 'Review b.ts', files: ['src/b.ts'] },
        ],
      }) as Record<string, unknown>;

      assert.equal(plan.ok, true);
      // Read-only tasks -> zero write conflicts, yet 1 concurrency serialization edge!
      assert.deepEqual(plan.writeConflictMatrix, []);
      const edges = plan.concurrencySerializationEdges as Array<{ fromTaskId: string; toTaskId: string; agent: string; reason: string }>;
      assert.equal(edges.length, 1);
      assert.equal(edges[0].fromTaskId, 'r1');
      assert.equal(edges[0].toTaskId, 'r2');
      assert.equal(edges[0].agent, 'claude');
      assert.equal(edges[0].reason, 'serialized_policy');

      const tasks = plan.tasks as Array<Record<string, unknown>>;
      const r2 = tasks.find((t) => t.planTaskId === 'r2') as Record<string, unknown>;
      // User dependsOn stays empty; synthetic --deps is injected into commands & concurrencyDependsOn
      assert.deepEqual(r2.dependsOn, []);
      assert.deepEqual(r2.concurrencyDependsOn, ['r1']);
      const cmds = r2.orchestrationCommands as { taskCreate: string; workerStartStandalone: string };
      assert.ok(cmds.taskCreate.includes('--deps'));
      assert.ok(cmds.taskCreate.includes('<task_id_from_r1>'));
      assert.ok(cmds.workerStartStandalone.includes('<task_id_from_r1>'));
      assert.equal((r2.failover as { routingDecision: string }).routingDecision, 'serialized_policy');
    });
  });

  test('degraded_all_cooled picks earliest-expiring hop and discloses earliestExpiresAt / remainingMs', async () => {
    await withTempEnv(async ({ dataDir, repoDir }) => {
      const fixedNow = 1_766_200_000_000;
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          now: () => fixedNow,
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'p-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => MULTI_AGENT_CATALOG,
          getConcurrencySnapshot: async () => ({
            probedAt: fixedNow,
            workingByAgent: {},
            startingByAgent: {},
            waitingByAgent: {},
            omittedHostIds: [],
            sourceErrors: [],
          }),
        },
      });

      await service.executeTool('tar_config', {
        action: 'set',
        patch: {
          routing: {
            tracks: {
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-6',
                effort: 'medium',
                worktreeMode: 'current',
                fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'medium' }],
              },
            },
          },
        },
      });

      // Cool claude for 60m and codex for 15m -> codex unlocks earliest!
      await service.executeTool('tar_config', {
        action: 'cooldown_set',
        agent: 'claude',
        reasonKind: 'manual',
        preset: '60m',
        message: 'claude paused 60m',
      });
      await service.executeTool('tar_config', {
        action: 'cooldown_set',
        agent: 'codex',
        reasonKind: 'manual',
        preset: '15m',
        message: 'codex paused 15m',
      });

      const plan = await service.executeTool('tar_plan_team', {
        workspace: repoDir,
        roleKey: 'builtin/reviewer',
        track: 'balanced',
        taskDescription: 'Check cooled fallback',
      }) as Record<string, unknown>;

      assert.equal(plan.ok, true);
      const task = (plan.tasks as Array<Record<string, unknown>>)[0];
      const failover = task.failover as {
        routingDecision: string
        selectedHopIndex: number
        degradedAllCooled: { earliestExpiresAt: number; remainingMs: number }
        skipReasons: Array<{ agent: string; reason: string }>
      };
      assert.equal(failover.routingDecision, 'degraded_all_cooled');
      assert.equal((task.routing as { agent: string }).agent, 'codex');
      assert.equal(failover.selectedHopIndex, 1);
      assert.equal(failover.degradedAllCooled.earliestExpiresAt, fixedNow + 15 * 60_000);
      assert.equal(failover.degradedAllCooled.remainingMs, 15 * 60_000);
      assert.ok((plan.warnings as Array<{ code: string }>).some((w) => w.code === 'FAILOVER_DEGRADED_ALL_COOLED'));
    });
  });
});

// ---------------------------------------------------------------------------
// 2. --retry-of Command Templates & Fidelity Matrix (opencode / dsh / SSH / paired-server)
// ---------------------------------------------------------------------------

describe('T3 Path A · retryCommand vs retryRecreateWorktreeCommand across opencode / dsh / SSH / paired-server', () => {
  test('opencode preserves --model/--effort on reuse (createsWorktree=false) and strips them on recreate (createsWorktree=true); dsh strips on both', () => {
    const compiledChain = {
      hops: [
        { hopIndex: 0, requested: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high' } },
        { hopIndex: 1, requested: { agent: 'opencode', model: 'anthropic/claude-sonnet-4-6', effort: 'high' } },
        { hopIndex: 2, requested: { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high' } },
      ],
    };

    const candidates = buildFallbackCandidateRecipes({
      planTaskId: 't1',
      fallbackCandidates: [
        { hopIndex: 1, sourceLayer: 'track', agent: 'opencode', model: 'auto', effort: 'auto', statusAtPlanTime: 'eligible', statusNote: null },
        { hopIndex: 2, sourceLayer: 'track', agent: 'dsh', model: 'auto', effort: 'auto', statusAtPlanTime: 'eligible', statusNote: null },
      ],
      compiledChain,
      isolation: 'new-child',
      runId: 'run_123',
      environmentCapability: { hostKind: 'local', hostId: 'local' },
      agentCatalog: MULTI_AGENT_CATALOG,
      cliCommand: 'orca',
    });

    assert.equal(candidates.length, 2);

    // opencode candidate:
    const oc = candidates[0];
    assert.equal(oc.agent, 'opencode');
    assert.equal(oc.model, 'anthropic/claude-sonnet-4-6');
    assert.equal(oc.effort, 'high');
    // retryCommand: omits --worktree / --terminal / --spec*, preserves --model & --effort
    assert.ok(oc.retryCommand.includes('--retry-of'));
    assert.ok(oc.retryCommand.includes('--agent opencode'));
    assert.ok(oc.retryCommand.includes('--model anthropic/claude-sonnet-4-6'));
    assert.ok(oc.retryCommand.includes('--effort high'));
    assert.equal(oc.retryCommand.includes('--worktree'), false);
    assert.equal(oc.retryCommand.includes('--terminal'), false);
    assert.equal(oc.retryCommand.includes('--spec'), false);
    // retryRecreateWorktreeCommand: adds --worktree new-child and STRIPS --model & --effort!
    assert.ok(oc.retryRecreateWorktreeCommand);
    assert.ok(oc.retryRecreateWorktreeCommand.includes('--worktree new-child'));
    assert.equal(oc.retryRecreateWorktreeCommand.includes('--model'), false);
    assert.equal(oc.retryRecreateWorktreeCommand.includes('--effort'), false);
    assert.ok(String(oc.retryRecreateWorktreeNote).includes('worker_workspace_gone'));

    // dsh candidate: strips --model & --effort on BOTH commands
    const dsh = candidates[1];
    assert.equal(dsh.agent, 'dsh');
    assert.equal(dsh.model, 'auto');
    assert.equal(dsh.effort, 'auto');
    assert.equal(dsh.retryCommand.includes('--model'), false);
    assert.equal(dsh.retryCommand.includes('--effort'), false);
    assert.equal(dsh.retryCommand.includes('--worktree'), false);
    assert.ok(dsh.retryRecreateWorktreeCommand);
    assert.ok(dsh.retryRecreateWorktreeCommand.includes('--worktree new-child'));
    assert.equal(dsh.retryRecreateWorktreeCommand.includes('--model'), false);
    assert.equal(dsh.retryRecreateWorktreeCommand.includes('--effort'), false);
    assert.ok(dsh.fidelityAdjustments.some((a) => a.reason === 'dsh_model_effort_chat_only_stripped_on_worker_start' && a.hopIndex === 2 && a.agent === 'dsh'));
  });

  test('paired-server retains --on <server> (omits --worktree on reuse, adds --worktree new-child --repo on recreate) and SSH omits retryRecreateWorktreeCommand', () => {
    const compiledChain = {
      hops: [
        { hopIndex: 0, requested: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high' } },
        { hopIndex: 1, requested: { agent: 'codex', model: 'gpt-5.4', effort: 'high' } },
      ],
    };

    const paired = buildFallbackCandidateRecipes({
      planTaskId: 't2',
      fallbackCandidates: [
        { hopIndex: 1, sourceLayer: 'track', agent: 'codex', model: 'gpt-5.4', effort: 'high', statusAtPlanTime: 'eligible', statusNote: null },
      ],
      compiledChain,
      isolation: 'current', // paired-server auto-upgrades to new-child
      environmentCapability: { hostKind: 'paired-server', hostId: 'paired:gpu-box', serverName: 'gpu-box' },
      agentCatalog: MULTI_AGENT_CATALOG,
      cliCommand: 'orca',
    });

    assert.ok(paired[0].retryCommand.includes('--on gpu-box'));
    assert.equal(paired[0].retryCommand.includes('--worktree'), false);
    assert.equal(paired[0].retryCommand.includes('--repo'), false);
    assert.ok(paired[0].retryRecreateWorktreeCommand);
    assert.ok(paired[0].retryRecreateWorktreeCommand.includes('--on gpu-box'));
    assert.ok(paired[0].retryRecreateWorktreeCommand.includes('--worktree new-child'));
    assert.ok(paired[0].retryRecreateWorktreeCommand.includes('--repo'));

    const ssh = buildFallbackCandidateRecipes({
      planTaskId: 't3',
      fallbackCandidates: [
        { hopIndex: 1, sourceLayer: 'track', agent: 'codex', model: 'gpt-5.4', effort: 'high', statusAtPlanTime: 'eligible', statusNote: null },
      ],
      compiledChain,
      isolation: 'new-child',
      environmentCapability: { hostKind: 'ssh', hostId: 'ssh:prod-1' },
      agentCatalog: MULTI_AGENT_CATALOG,
      cliCommand: 'orca',
    });

    assert.ok(ssh[0].retryCommand.includes('--environment ssh:prod-1'));
    assert.equal(ssh[0].retryCommand.includes('--worktree'), false);
    assert.equal(ssh[0].retryRecreateWorktreeCommand, null, 'SSH must never emit retryRecreateWorktreeCommand');

    // Direct helper check for buildOrchestrationRetryCommand
    const direct = buildOrchestrationRetryCommand({
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      taskId: 'task_1',
      retryOf: 'disp_1',
      cliCommand: 'orca',
    });
    assert.equal(direct.args.includes('--worktree'), false);
    assert.equal(direct.args.includes('--terminal'), false);
    assert.equal(direct.args.includes('--spec-file'), false);
    assert.equal(direct.args.includes('--retry-of'), true);
  });
});

// ---------------------------------------------------------------------------
// 3. TAR-META v1 / v2 Backward Compatibility
// ---------------------------------------------------------------------------

describe('T3 Path A · TAR-META v2 formatting and v1/v2 backward-compatible parsing', () => {
  test('emits TAR-META v2 <= 1 KiB without personaSha256 and parses both v1 and v2', () => {
    assert.equal(TAR_META_VERSION, 2);
    const { payload, line } = formatTarMetaComment({
      planId: 'plan_1766200000000_a1b2c3',
      planTaskId: 't1',
      roleKey: 'builtin/reviewer',
      track: 'balanced',
      isolation: 'current',
      writeTools: false,
      plannedPrimaryAgent: 'claude',
      selectedAgent: 'codex',
      selectedModel: 'gpt-5.4',
      selectedEffort: 'high',
      routingDecision: 'spilled_over',
      hopIndex: 1,
    });
    assert.equal(payload.v, 2);
    assert.equal('personaSha256' in payload, false);
    assert.ok(Buffer.byteLength(line, 'utf8') <= TAR_META_MAX_BYTES);

    const parsedV2 = parseTarMetaFromSpec(`# [Reviewer] Check\n${line}\nBody`);
    assert.deepEqual(parsedV2, payload);

    // Legacy v1 spec-file parses cleanly
    const legacyV1Line = '<!-- TAR-META: {"v":1,"planId":"plan_old_1","planTaskId":"t1","roleKey":"builtin/reviewer","track":"balanced","personaSha256":"abc123","isolation":"current","writeTools":false,"plannedAgent":"claude","plannedModel":"claude-opus-4-6","plannedEffort":"high"} -->';
    const parsedV1 = parseTarMetaFromSpec(`# [Reviewer] Old\n${legacyV1Line}\nBody`);
    assert.ok(parsedV1);
    assert.equal(parsedV1?.v, 1);
    assert.equal(parsedV1?.plannedAgent, 'claude');

    // Unsupported version rejected
    const invalidVersion = '<!-- TAR-META: {"v":99,"planId":"p"} -->';
    assert.equal(parseTarMetaFromSpec(`# Title\n${invalidVersion}\n`), null);

    // Oversized fields stay <= 1 KiB
    const oversized = buildPlanSpecFile({
      planId: 'plan_' + 'a'.repeat(300),
      planTaskId: 'task_' + 'b'.repeat(300),
      member: { key: 'custom/' + 'c'.repeat(400), name: 'Role' },
      plannedPrimaryAgent: 'claude',
      selectedAgent: 'codex',
      selectedModel: 'm'.repeat(500),
      selectedEffort: 'high',
      routingDecision: 'spilled_over',
      hopIndex: 1,
    });
    assert.ok(Buffer.byteLength(oversized.tarMetaLine, 'utf8') <= TAR_META_MAX_BYTES);
    assert.equal(parseTarMetaFromSpec(oversized.markdown)?.v, 2);
  });
});

// ---------------------------------------------------------------------------
// 4. 5-Tool MCP Contract: tar_config(cooldown_set/clear) & tar_status(view="routing_health")
// ---------------------------------------------------------------------------

describe('T3 Path A · 5-tool MCP tar_config(cooldown_set/clear) & tar_status(view="routing_health")', () => {
  test('MCP retains strictly 5 tools, protects cooldown_set/cooldown_clear under isWriteCall, and exposes routing_health view', () => {
    assert.deepEqual(
      TOOL_DEFINITIONS.map((t) => t.name),
      ['tar_catalog_search', 'tar_plan_team', 'tar_prompt_manage', 'tar_config', 'tar_status'],
    );
    const configTool = TOOL_DEFINITIONS.find((t) => t.name === 'tar_config');
    const actions = (configTool?.inputSchema?.properties as { action?: { enum?: string[] } })?.action?.enum || [];
    assert.ok(actions.includes('cooldown_set'));
    assert.ok(actions.includes('cooldown_clear'));

    const statusTool = TOOL_DEFINITIONS.find((t) => t.name === 'tar_status');
    const viewEnum = (statusTool?.inputSchema?.properties as { view?: { enum?: string[] } })?.view?.enum || [];
    assert.deepEqual(viewEnum, ['full', 'routing_health']);

    assert.equal(isWriteCall('tar_config', { action: 'cooldown_set' }), true);
    assert.equal(isWriteCall('tar_config', { action: 'cooldown_clear' }), true);
    assert.equal(isWriteCall('tar_config', { action: 'set' }), true);
    assert.equal(isWriteCall('tar_config', { action: 'get' }), false);
    assert.equal(isWriteCall('tar_config', { action: 'discover' }), false);
  });

  test('tar_config(cooldown_set) rejects uncertain/business failures, deduplicates by dispatchId, updates get.cooldownsSummary & clears cleanly', async () => {
    await withTempEnv(async ({ dataDir, repoDir }) => {
      const fixedNow = 1_766_200_000_000;
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          now: () => fixedNow,
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'p-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => MULTI_AGENT_CATALOG,
        },
      });

      // 1. Rejects uncertain signals
      for (const signal of [
        { agent: 'claude', failureKind: 'outcome_unknown' },
        { agent: 'claude', failureKind: 'providerRetrying', detailText: 'retrying 429' },
        { agent: 'claude', failureKind: 'usageLimitReached', workerState: 'starting' },
        { agent: 'claude', failureKind: 'usageLimitReached', livenessVerdict: 'unverifiable' },
        { agent: 'claude', failureKind: 'usageLimitReached', replayed: true },
      ]) {
        const res = await service.executeTool('tar_config', { action: 'cooldown_set', ...signal }) as Record<string, unknown>;
        assert.equal(res.ok, true);
        assert.equal(res.applied, false);
        assert.equal(res.skippedReason, 'uncertain_signal_rejected');
        assert.equal(res.entry, null);
      }

      // 2. Rejects business failures
      for (const signal of [
        { agent: 'claude', failureKind: 'worker_done_failed', detailText: 'tests failed' },
        { agent: 'claude', failureKind: 'contextFull' },
        { agent: 'claude', failureKind: 'cancelled' },
      ]) {
        const res = await service.executeTool('tar_config', { action: 'cooldown_set', ...signal }) as Record<string, unknown>;
        assert.equal(res.ok, true);
        assert.equal(res.applied, false);
        assert.equal(res.skippedReason, 'business_failure_not_cooldownable');
      }

      // 3. Accepts structured 429 & deduplicates by dispatchId
      const first = await service.executeTool('tar_config', {
        action: 'cooldown_set',
        agent: 'claude',
        failureKind: 'providerResponseFailed',
        httpStatus: 429,
        detailText: 'rate_limit_error: 429 Too Many Requests',
        dispatchId: 'disp_dup_1',
        planId: 'plan_1',
      }) as Record<string, unknown>;
      assert.equal(first.ok, true);
      assert.equal(first.applied, true);
      assert.equal(first.deduplicated, false);
      assert.equal((first.entry as { key: string; consecutiveHits: number }).key, 'agent:claude');
      assert.equal((first.entry as { consecutiveHits: number }).consecutiveHits, 1);

      const second = await service.executeTool('tar_config', {
        action: 'cooldown_set',
        agent: 'claude',
        failureKind: 'providerResponseFailed',
        httpStatus: 429,
        detailText: 'rate_limit_error: 429 Too Many Requests',
        dispatchId: 'disp_dup_1',
      }) as Record<string, unknown>;
      assert.equal(second.ok, true);
      assert.equal(second.applied, false);
      assert.equal(second.deduplicated, true);
      assert.equal((second.entry as { consecutiveHits: number }).consecutiveHits, 1, 'must NOT double-increment consecutiveHits');

      // 4. tar_config(get) includes compact cooldownsSummary
      const got = await service.executeTool('tar_config', { action: 'get' }) as Record<string, unknown>;
      assert.equal(got.ok, true);
      const summary = got.cooldownsSummary as { activeCount: number; entries: Array<{ key: string }> };
      assert.equal(summary.activeCount, 1);
      assert.equal(summary.entries[0].key, 'agent:claude');

      // 5. tar_config(cooldown_clear) removes cooldown and writes audit event
      const cleared = await service.executeTool('tar_config', {
        action: 'cooldown_clear',
        agent: 'claude',
      }) as Record<string, unknown>;
      assert.equal(cleared.ok, true);
      assert.deepEqual(cleared.clearedKeys, ['agent:claude']);
      assert.equal(cleared.remainingCount, 0);

      const events = await readTarEvents(dataDir, { limit: 20 });
      assert.ok(events.some((e) => e.event === 'cooldown_set' && e.key === 'agent:claude'));
      assert.ok(events.some((e) => e.event === 'cooldown_cleared'));
    });
  });

  test('tar_status(view="routing_health") returns minimal concurrency/cooldowns/availableAgents health snapshot', async () => {
    await withTempEnv(async ({ dataDir, repoDir }) => {
      const fixedNow = 1_766_200_000_000;
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          now: () => fixedNow,
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'p-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => MULTI_AGENT_CATALOG,
          getConcurrencySnapshot: async () => ({
            probedAt: fixedNow,
            workingByAgent: { codex: 2 },
            startingByAgent: {},
            waitingByAgent: { codex: 1 },
            omittedHostIds: ['wsl:ubuntu'],
            sourceErrors: [],
          }),
        },
      });

      await service.executeTool('tar_config', {
        action: 'set',
        patch: {
          routing: {
            agentPolicies: { codex: { maxConcurrent: 2, fallbacks: [] } },
          },
        },
      });
      await service.executeTool('tar_config', {
        action: 'cooldown_set',
        agent: 'claude',
        reasonKind: 'manual',
        preset: '30m',
        message: 'maintenance',
      });

      const health = await service.executeTool('tar_status', {
        view: 'routing_health',
      }) as Record<string, unknown>;

      assert.equal(health.ok, true);
      assert.equal(health.view, 'routing_health');
      assert.equal(health.probedAt, fixedNow);
      assert.equal(health.hostKind, 'local');
      assert.equal('orchestration' in health, false, 'routing_health must omit heavy orchestration payload');
      assert.equal('catalogSummary' in health, false, 'routing_health must omit catalogSummary');
      assert.equal('skillProjection' in health, false, 'routing_health must omit skillProjection');

      const conc = health.concurrency as { byAgent: Record<string, { working: number; cap: number | null; remaining: number | null }>; omittedHostIds: string[] };
      assert.equal(conc.byAgent.codex.working, 2);
      assert.equal(conc.byAgent.codex.cap, 2);
      assert.equal(conc.byAgent.codex.remaining, 0);
      assert.deepEqual(conc.omittedHostIds, ['wsl:ubuntu']);

      const cd = health.cooldowns as { activeCount: number; entries: Array<{ key: string }> };
      assert.equal(cd.activeCount, 1);
      assert.equal(cd.entries[0].key, 'agent:claude');

      const avail = health.availableAgents as Array<{ id: string; available: boolean; health: string }>;
      assert.equal(avail.find((a) => a.id === 'claude')?.health, 'cooled');
      assert.equal(avail.find((a) => a.id === 'codex')?.health, 'cap_full');
      assert.equal(avail.find((a) => a.id === 'dsh')?.health, 'ready');
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Read-Only CLI Helpers & Bundled Skills 5-Step Failover Iron Rules
// ---------------------------------------------------------------------------

describe('T3 Path A · read-only CLI helpers and bundled skills 5-step failover rules', () => {
  test('listLocalActiveAgents and readStructuredAgentSession invoke read-only CLI commands cleanly without WSL wakeup', async () => {
    const calls: string[][] = [];
    const mockExecFile = async (_cmd: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [
                { paneKey: 'local-1', agent: 'claude', state: 'working', hostId: 'local' },
                { paneKey: 'wsl-1', agent: 'codex', state: 'working', hostId: 'wsl:ubuntu' },
              ],
              hostScope: { omittedHostIds: ['wsl:stopped-distro'] },
            },
          }),
          stderr: '',
        };
      }
      if (args[0] === 'agent' && args[1] === 'read') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              messages: [
                { role: 'system', blocks: [{ failure: { kind: 'usageLimitReached', detail: { text: 'limit reached' } } }] },
              ],
            },
          }),
          stderr: '',
        };
      }
      return { stdout: '{}', stderr: '' };
    };

    const listRes = await listLocalActiveAgents({
      cliCommand: 'orca',
      execFileImpl: mockExecFile as never,
    });
    assert.equal(listRes.ok, true);
    assert.deepEqual(calls[0], ['agent', 'list', '--json']);
    assert.equal(listRes.agents.length, 1, 'filters strictly to local host');
    assert.equal(listRes.agents[0].agent, 'claude');
    assert.deepEqual(listRes.omittedHostIds, ['wsl:stopped-distro']);

    const readRes = await readStructuredAgentSession({
      sessionId: 'orca_session_id:abc-123',
      cliCommand: 'orca',
      execFileImpl: mockExecFile as never,
    });
    assert.equal(readRes.ok, true);
    assert.deepEqual(calls[1], ['agent', 'read', 'orca_session_id:abc-123', '--json', '--limit', '5']);
    assert.equal(readRes.messages.length, 1);

    const invalidRead = await readStructuredAgentSession({ sessionId: '' });
    assert.equal(invalidRead.ok, false);
    assert.equal(invalidRead.code, 'INVALID_ARGUMENT');
  });

  test('bundled /team-router and /team-role skills embed 5-step failover iron rules with zero SkillLens/SkillOpt residue', async () => {
    for (const skillName of ['team-router', 'team-role']) {
      const text = await fs.readFile(path.join(PLUGIN_ROOT, 'skills', skillName, 'SKILL.md'), 'utf8');
      assert.equal(/skilllens|skillopt|skillopt-review|tar_skillopt/i.test(text), false, `${skillName} must contain zero SkillLens/SkillOpt residue`);
      assert.match(text, /worker-show/);
      assert.match(text, /worker-read/);
      assert.match(text, /uncertain/);
      assert.match(text, /worker_done --outcome failed/);
      assert.match(text, /cooldown_set/);
      assert.match(text, /--retry-of/);
      assert.match(text, /worker_workspace_gone/);
      assert.match(text, /retryRecreateWorktreeCommand/);
      assert.match(text, /U0/);
      assert.match(text, /worker-abandon/);
      assert.match(text, /worker-release/);
      assert.match(text, /circuit_broken/);
      assert.match(text, /task-create/);
      assert.match(text, /routing_health/);
    }
  });
});
