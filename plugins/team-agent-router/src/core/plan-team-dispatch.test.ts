import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, describe, test } from 'orca/testing';
import {
  TAR_META_MAX_BYTES,
  buildPlanSpecFile,
  buildRoleBrief,
  parseTarMetaFromSpec,
} from './brief-builder.js';
import { planTaskDag } from './dag-planner.js';
import {
  buildOrcaQuickDispatchCommand,
  classifyEnvironmentCapability,
  classifyOrcaDispatchFailure,
  dispatchViaOrcaCli,
  getBrief,
  isGitRepository,
  listRuns,
  listWorkers,
  readWorker,
} from './orca-dispatcher.js';
import {
  PLANS_TTL_MS,
  createRouterService,
  gcPlansDir,
} from './router-service.js';
import {
  evaluateRouteFidelity,
  resolveOrcaRoute,
} from './routing.js';
import { readTarEvents } from './tar-log.js';
import { TOOL_DEFINITIONS } from '../mcp/mcp-server.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');

const FULL_FIDELITY_CATALOG = {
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
          chatEfforts: [
            { value: 'ultracode', label: 'Ultracode' },
          ],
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
          efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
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
          efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'pi',
      name: 'Pi Agent',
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
          efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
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
          id: 'gemini-4-neon',
          resolvedModel: 'gemini-4-neon',
          label: 'Gemini 4 Neon',
          description: '',
          isDefault: true,
          defaultEffort: null,
          effortsKnown: false,
          efforts: [],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'hermes',
      name: 'Hermes',
      isDefault: false,
      available: true,
      unavailableReason: null,
      supportsModel: false,
      models: [],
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
};

async function withTempWorkspace(fn: (ctx: { root: string; dataDir: string; repoDir: string; folderDir: string }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-t3-'));
  const dataDir = path.join(root, 'data');
  const repoDir = path.join(root, 'git-repo');
  const folderDir = path.join(root, 'plain-folder');
  await Promise.all([
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(path.join(repoDir, '.git'), { recursive: true }),
    fs.mkdir(path.join(repoDir, 'src'), { recursive: true }),
    fs.mkdir(folderDir, { recursive: true }),
  ]);
  await Promise.all([
    fs.writeFile(path.join(repoDir, 'README.md'), '# Demo\n'),
    fs.writeFile(path.join(repoDir, 'src', 'auth.ts'), 'export const auth = true;\n'),
    fs.writeFile(path.join(folderDir, 'notes.md'), 'plain notes\n'),
  ]);
  try {
    await fn({ root, dataDir, repoDir, folderDir });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 1. 6-Tool MCP Contract & tar_status Native Snapshot
// ---------------------------------------------------------------------------

describe('T3 · 6-tool MCP contract and tar_status native read-only snapshot', () => {
  test('TOOL_DEFINITIONS exposes exactly 6 v0.4 tools with zero legacy tools, aliases, or approvalToken', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    assert.deepEqual(names, [
      'tar_catalog_search',
      'tar_plan_team',
      'tar_prompt_manage',
      'tar_config',
      'tar_status',
      'tar_skillopt',
    ]);

    for (const removed of ['tar_dispatch', 'tar_session_mode', 'tar_skillopt_apply', 'tar_resolve_member']) {
      assert.equal(names.includes(removed), false, `${removed} must be removed from MCP`);
    }

    const planTool = TOOL_DEFINITIONS.find((t) => t.name === 'tar_plan_team');
    const planProps = planTool?.inputSchema?.properties as Record<string, unknown>;
    const taskProps = (planProps?.tasks as { items?: { properties?: Record<string, unknown> } })?.items?.properties;
    assert.ok(planProps?.workspaceIsolation);
    assert.ok(taskProps?.workspaceIsolation);
    for (const legacyAlias of ['workspaceMode', 'worktreeMode', 'dispatchMode', 'workspaceStrategy']) {
      assert.equal(planProps?.[legacyAlias], undefined, `tar_plan_team must drop legacy alias ${legacyAlias}`);
      assert.equal(taskProps?.[legacyAlias], undefined, `tar_plan_team.tasks[] must drop legacy alias ${legacyAlias}`);
    }

    const skilloptTool = TOOL_DEFINITIONS.find((t) => t.name === 'tar_skillopt');
    const skilloptProps = skilloptTool?.inputSchema?.properties as Record<string, { enum?: string[] }>;
    assert.ok(skilloptProps?.action?.enum?.includes('check_drift'));
    assert.equal(skilloptProps?.action?.enum?.includes('adopt'), false);
    assert.equal(skilloptProps?.action?.enum?.includes('rollback'), false);
    assert.equal(skilloptProps?.approvalToken, undefined);
  });

  test('executeTool enforces 6-tool boundary and tar_status uses Orca native run-list/worker-list/agents.list + Skill Projection', async () => {
    await withTempWorkspace(async ({ dataDir, repoDir }) => {
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'proj-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'git-repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => FULL_FIDELITY_CATALOG,
          listAgents: async () => [{ terminalId: 'term-1', agent: 'claude', state: 'working', stateStartedAt: Date.now() }],
          listRuns: async () => ({ ok: true, runs: [{ id: 'run-1', objective: 'Refactor T3', status: 'active' }] }),
          listWorkers: async () => ({ ok: true, workers: [{ dispatchId: 'disp-1', runId: 'run-1', agent: 'claude', state: 'running' }] }),
          getSkillProjectionStatus: async () => ({
            status: 'ready',
            readyCount: 3,
            totalBundledCount: 3,
            issueCount: 0,
            installedAgents: ['claude', 'antigravity'],
            retiredSkills: [],
            dshShadowedSkills: [],
          }),
        },
      });

      for (const removed of ['tar_dispatch', 'tar_session_mode', 'tar_skillopt_apply', 'tar_resolve_member']) {
        const res = await service.executeTool(removed, {});
        assert.equal(res.ok, false);
        assert.equal((res as { code?: string }).code, 'UNKNOWN_TOOL');
      }

      const driftRes = await service.executeTool('tar_skillopt', { action: 'check_drift' });
      assert.equal(driftRes.ok, true);

      const adoptBlocked = await service.executeTool('tar_skillopt', { action: 'adopt', proposalId: 'p1' });
      assert.equal(adoptBlocked.ok, false);
      assert.equal((adoptBlocked as { code?: string }).code, 'PANEL_ONLY_OPERATION');

      const status = await service.executeTool('tar_status', {}) as Record<string, unknown>;
      assert.equal(status.ok, true);
      assert.equal('dispatches' in status, false, 'volatile in-memory dispatches[] must be removed');
      const orch = status.orchestration as { runCount: number; workerCount: number; runs: unknown[]; workers: unknown[] };
      assert.equal(orch.runCount, 1);
      assert.equal(orch.workerCount, 1);
      const proj = status.skillProjection as { status: string; readyCount: number; totalBundledCount: number };
      assert.equal(proj.status, 'ready');
      assert.equal(proj.readyCount, 3);
      assert.equal(proj.totalBundledCount, 3);
      const recentStats = status.recentStats as Record<string, unknown>;
      assert.equal('subagentObservedCount' in recentStats, false, 'deprecated Antigravity counters must be removed');
      assert.equal('subagentDefinedCount' in recentStats, false);
      assert.equal('hostModelDriftCount' in recentStats, false);
    });
  });
});

// ---------------------------------------------------------------------------
// 2. tar_plan_team 0600 Materialization, Line-2 TAR-META, Dual-Write & 7d/200 GC
// ---------------------------------------------------------------------------

describe('T3 · tar_plan_team 0600 materialization, TAR-META contract, and 7-day / 200-cap GC', () => {
  test('materializes 0600 spec-file (line 1 clean title, line 2 compact TAR-META <= 1 KiB), plan.json, and plan_created event', async () => {
    await withTempWorkspace(async ({ dataDir, repoDir }) => {
      const service = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-1',
            projectId: 'proj-1',
            hostId: 'local',
            kind: 'worktree',
            name: 'git-repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => FULL_FIDELITY_CATALOG,
        },
      });

      const planned = await service.planTeam({
        roleKey: 'builtin/reviewer',
        taskTitle: '评审认证边界\n注入换行<!--bad-->',
        taskDescription: '检查 src/auth.ts 权限边界',
        files: ['src/auth.ts', 'src/missing.ts'],
        constraints: ['禁止修改业务代码'],
        acceptanceCriteria: ['列出全部发现与行号'],
        manifestMode: 'auto',
      }) as Record<string, unknown>;

      assert.equal(planned.ok, true, JSON.stringify(planned));
      assert.equal(planned.mode, 'single');
      assert.match(String(planned.planId), /^plan_\d+_[0-9a-f]{6}$/);

      const tasks = planned.tasks as Array<{
        planTaskId: string
        taskTitle: string
        specFilePath: string
        briefMarkdown?: string
        briefSummary: { bytes: number; lines: number; sha256: string }
        workspaceManifest: { injected: boolean; fileCount: number }
        orchestrationCommands: { taskCreate: string; workerStartStandalone: string; workerStartFromTask: string }
      }>;
      assert.equal(tasks.length, 1);
      const task = tasks[0];
      assert.equal(task.briefMarkdown, undefined, 'includeInlineBrief defaults to false');
      assert.ok(task.specFilePath.startsWith(path.join(dataDir, 'plans', String(planned.planId))));

      // Verify 0600 permissions on POSIX
      if (process.platform !== 'win32') {
        assert.equal((await fs.stat(task.specFilePath)).mode & 0o777, 0o600);
        assert.equal((await fs.stat(path.join(String(planned.planDir), 'plan.json'))).mode & 0o777, 0o600);
      }

      const specContent = await fs.readFile(task.specFilePath, 'utf8');
      const lines = specContent.split('\n');
      // Line 1: clean single-line title without newlines or HTML comments
      assert.match(lines[0], /^# \[.+\] 评审认证边界 注入换行bad$/);
      assert.equal(lines[0].includes('<!--'), false);
      // Line 2: compact single-line TAR-META <= 1 KiB
      assert.match(lines[1], /^<!-- TAR-META: \{.*\} -->$/);
      assert.ok(Buffer.byteLength(lines[1], 'utf8') <= TAR_META_MAX_BYTES);

      const meta = parseTarMetaFromSpec(specContent);
      assert.ok(meta);
      assert.equal(meta?.v, 1);
      assert.equal(meta?.planId, planned.planId);
      assert.equal(meta?.planTaskId, 't1');
      assert.equal(meta?.roleKey, 'builtin/reviewer');
      assert.equal(meta?.isolation, 'current');
      assert.equal(meta?.writeTools, false);
      assert.equal(meta?.plannedAgent, 'claude');
      assert.match(String(meta?.personaSha256), /^[0-9a-f]{64}$/);

      // Clean v0.4 copy: zero legacy terms, contains worker_done 3-sentence rule & Readonly Workspace Manifest
      assert.equal(specContent.includes('领队'), false);
      assert.equal(specContent.includes('tar_dispatch'), false);
      assert.equal(specContent.includes('subagent'), false);
      assert.ok(specContent.includes('## Role Persona (`builtin/reviewer`)'));
      assert.ok(specContent.includes('## Collaboration Guardrails'));
      assert.ok(specContent.includes('worker_done'));
      assert.ok(specContent.includes('## Readonly Workspace Manifest'));
      assert.ok(specContent.includes('src/auth.ts'));
      assert.equal(task.workspaceManifest.injected, true);

      // Commands reference real materialized specFilePath (no placeholder)
      assert.ok(task.orchestrationCommands.taskCreate.includes(task.specFilePath));
      assert.ok(task.orchestrationCommands.workerStartStandalone.includes('--spec-file'));
      assert.ok(task.orchestrationCommands.workerStartStandalone.includes(task.specFilePath));
      assert.ok(task.orchestrationCommands.workerStartFromTask.includes(`--task '<task_id_from_t1>'`));

      // Dual-written plan.json and tar.ndjson plan_created event
      const ledger = JSON.parse(await fs.readFile(path.join(String(planned.planDir), 'plan.json'), 'utf8')) as {
        planId: string
        tasks: Array<{ roleKey: string; specSha256: string }>
      };
      assert.equal(ledger.planId, planned.planId);
      assert.equal(ledger.tasks[0].roleKey, 'builtin/reviewer');
      assert.equal(ledger.tasks[0].specSha256, task.briefSummary.sha256);

      const events = await readTarEvents(dataDir, { limit: 20 });
      const planEvent = events.find((e) => e.event === 'plan_created');
      assert.ok(planEvent, 'tar.ndjson must receive plan_created event');
      assert.equal(planEvent?.planId, planned.planId);
      assert.equal(planEvent?.taskCount, 1);

      // Path traversal task IDs stay inside planDir & includeInlineBrief: true embeds markdown
      const batch = await service.planTeam({
        includeInlineBrief: true,
        tasks: [
          { id: '../../escape', roleKey: 'builtin/implementer', taskDescription: '改 auth', files: ['src/auth.ts'], enableWriteTools: true },
          { id: 't2', roleKey: 'builtin/tester', taskDescription: '测 auth', files: ['src/auth.ts'], enableWriteTools: true },
        ],
      }) as Record<string, unknown>;
      assert.equal(batch.ok, true);
      assert.equal(batch.mode, 'batch-dag');
      const batchTasks = batch.tasks as Array<{ specFilePath: string; briefMarkdown?: string }>;
      assert.ok(batchTasks[0].specFilePath.startsWith(String(batch.planDir)));
      assert.equal(path.dirname(batchTasks[0].specFilePath), String(batch.planDir));
      assert.ok(typeof batchTasks[0].briefMarkdown === 'string' && batchTasks[0].briefMarkdown.includes('TAR-META'));
      const conflicts = batch.writeConflictMatrix as Array<{ severity: string; recommendation: string }>;
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0].severity, 'high');
      assert.equal(conflicts[0].recommendation, 'serialize_via_deps');
    });
  });

  test('gcPlansDir prunes plans > 7 days and enforces maxPlans cap while protecting watermark and active origin references', async () => {
    await withTempWorkspace(async ({ dataDir }) => {
      const now = Date.now();
      const tenDaysAgo = new Date(now - PLANS_TTL_MS - 3 * 86_400_000).toISOString();
      const twoDaysAgo = new Date(now - 2 * 86_400_000).toISOString();
      const oneDayAgo = new Date(now - 1 * 86_400_000).toISOString();

      const seedPlan = async (planId: string, createdAt: string) => {
        const dir = path.join(dataDir, 'plans', planId);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'plan.json'), JSON.stringify({ planId, createdAt }), 'utf8');
        await fs.writeFile(path.join(dir, 't1.md'), '# test\n', 'utf8');
      };

      await seedPlan('plan_old_unprotected', tenDaysAgo);
      await seedPlan('plan_old_watermark', tenDaysAgo);
      await seedPlan('plan_old_active_origin', tenDaysAgo);
      await seedPlan('plan_old_inactive_origin', tenDaysAgo);
      await seedPlan('plan_recent_oldest', twoDaysAgo);
      await seedPlan('plan_recent_newest', oneDayAgo);

      // Pin plan_old_watermark in watermark.json
      await fs.mkdir(path.join(dataDir, 'skillopt'), { recursive: true });
      await fs.writeFile(
        path.join(dataDir, 'skillopt', 'watermark.json'),
        JSON.stringify({ schemaVersion: 2, referencedPlanIds: ['plan_old_watermark'] }),
      );

      // Pin plan_old_active_origin via active origin; leave plan_old_inactive_origin inactive
      const activeOriginDir = path.join(dataDir, 'skillopt', 'origins', 'run-1', 'prop-active');
      const inactiveOriginDir = path.join(dataDir, 'skillopt', 'origins', 'run-1', 'prop-rolledback');
      await Promise.all([
        fs.mkdir(activeOriginDir, { recursive: true }),
        fs.mkdir(inactiveOriginDir, { recursive: true }),
      ]);
      await Promise.all([
        fs.writeFile(path.join(activeOriginDir, 'origin.json'), JSON.stringify({ active: true, planId: 'plan_old_active_origin' })),
        fs.writeFile(path.join(inactiveOriginDir, 'origin.json'), JSON.stringify({ active: false, planId: 'plan_old_inactive_origin' })),
      ]);

      // Run GC with maxPlans = 3 -> 2 protected plans + 1 newest unprotected survive; old unprotected & rolled-back origin & oldest recent cap-exceeded are pruned
      const gcRes = await gcPlansDir(dataDir, { now, ttlMs: PLANS_TTL_MS, maxPlans: 3 });
      assert.equal(gcRes.protectedCount, 2);
      assert.deepEqual(
        gcRes.deletedPlanIds.sort(),
        ['plan_old_inactive_origin', 'plan_old_unprotected', 'plan_recent_oldest'],
      );

      const remaining = (await fs.readdir(path.join(dataDir, 'plans'))).sort();
      assert.deepEqual(remaining, ['plan_old_active_origin', 'plan_old_watermark', 'plan_recent_newest']);
    });
  });

  test('buildPlanSpecFile enforces <= 1 KiB TAR-META even with oversized fields and dag-planner detects cycles', () => {
    const spec = buildPlanSpecFile({
      planId: 'plan_oversized_'.repeat(30),
      planTaskId: 'task_'.repeat(40),
      member: { key: 'custom/' + 'x'.repeat(300), name: 'Role' },
      plannedModel: 'm'.repeat(500),
      plannedAgent: 'claude',
      plannedEffort: 'high',
    });
    assert.ok(Buffer.byteLength(spec.tarMetaLine, 'utf8') <= TAR_META_MAX_BYTES);
    assert.ok(parseTarMetaFromSpec(spec.markdown));

    const cycle = planTaskDag([
      { id: 'a', dependsOn: ['b'], enableWriteTools: false },
      { id: 'b', dependsOn: ['a'], enableWriteTools: false },
    ]);
    assert.equal(cycle.ok, false);
    assert.equal((cycle as { code?: string }).code, 'DAG_CYCLE_DETECTED');
  });
});

// ---------------------------------------------------------------------------
// 3. Q3=B 3-Track x Surface Fidelity Matrix
// ---------------------------------------------------------------------------

describe('T3 · Q3=B 3-track x Surface fidelity matrix', () => {
  test('dsh strips --model/--effort on worker-start with explicit fidelityAdjustments, preserves full fidelity with --surface chat on quick-dispatch', () => {
    const workerPath = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
      taskId: 't-dsh',
    });
    assert.equal(workerPath.effectiveCliModel, null);
    assert.equal(workerPath.effectiveCliEffort, null);
    assert.equal(workerPath.fidelityAdjustments.length, 2);
    assert.ok(workerPath.fidelityAdjustments.every((a) => a.reason === 'dsh_model_effort_chat_only_stripped_on_worker_start'));
    assert.equal(workerPath.fidelityAdjustments[0].taskId, 't-dsh');

    const quickPath = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'quick-dispatch',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(quickPath.effectiveCliModel, '["deepseek-official","deepseek-v4"]');
    assert.equal(quickPath.effectiveCliEffort, 'high');
    assert.equal(quickPath.recommendedSurface, 'chat');
    assert.equal(quickPath.fidelityAdjustments.length, 0);
  });

  test('Claude chatEfforts (ultracode) steps down to highest cross-surface effort on worker-start and stays full-fidelity with --surface chat on quick-dispatch', () => {
    const workerPath = evaluateRouteFidelity({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'ultracode',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
      taskId: 't-claude',
    });
    assert.equal(workerPath.effectiveCliModel, 'claude-opus-4-6');
    assert.equal(workerPath.effectiveCliEffort, 'max');
    assert.equal(workerPath.fidelityAdjustments.length, 1);
    assert.equal(workerPath.fidelityAdjustments[0].reason, 'chat_only_effort_downgraded_on_worker_start');
    assert.equal(workerPath.fidelityAdjustments[0].requested, 'ultracode');
    assert.equal(workerPath.fidelityAdjustments[0].effective, 'max');

    const quickPath = evaluateRouteFidelity({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'ultracode',
      workspaceIsolation: 'current',
      executionPath: 'quick-dispatch',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(quickPath.effectiveCliEffort, 'ultracode');
    assert.equal(quickPath.effortSurface, 'chat');
    assert.equal(quickPath.recommendedSurface, 'chat');
    assert.equal(quickPath.fidelityAdjustments.length, 0);
  });

  test('handles opencode (new-child & #variant), pi (provider/id), antigravity (effortsKnown: false), !supportsModel, default model fill, and unavailable agent', () => {
    // opencode new-child forbids model & effort
    const ocNewChild = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-6',
      effort: 'high',
      workspaceIsolation: 'new-child',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(ocNewChild.effectiveCliModel, null);
    assert.equal(ocNewChild.effectiveCliEffort, null);
    assert.ok(ocNewChild.fidelityAdjustments.every((a) => a.reason === 'opencode_model_forbidden_on_new_worktree'));

    // opencode #variant forbids effort but keeps model
    const ocVariant = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'openai/gpt-5#thinking',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(ocVariant.effectiveCliModel, 'openai/gpt-5#thinking');
    assert.equal(ocVariant.effectiveCliEffort, null);
    assert.equal(ocVariant.fidelityAdjustments[0].reason, 'opencode_effort_incompatible_with_variant');

    // pi requires provider/id format and catalog match
    const piInvalid = evaluateRouteFidelity({
      agent: 'pi',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(piInvalid.effectiveCliModel, null);
    assert.equal(piInvalid.effectiveCliEffort, null);
    assert.ok(piInvalid.fidelityAdjustments.every((a) => a.reason === 'invalid_model_format'));

    const piValid = evaluateRouteFidelity({
      agent: 'pi',
      model: 'anthropic/claude-sonnet-4-6',
      effort: 'medium',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(piValid.effectiveCliModel, 'anthropic/claude-sonnet-4-6');
    assert.equal(piValid.effectiveCliEffort, 'medium');
    assert.equal(piValid.fidelityAdjustments.length, 0);

    // antigravity effortsKnown: false omits --effort
    const agy = evaluateRouteFidelity({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(agy.effectiveCliModel, 'gemini-4-neon');
    assert.equal(agy.effectiveCliEffort, null);
    assert.equal(agy.fidelityAdjustments[0].reason, 'model_efforts_unknown');

    // Universal --effort requires --model fills default model automatically
    const fillDefault = evaluateRouteFidelity({
      agent: 'claude',
      model: 'auto',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(fillDefault.effectiveCliModel, 'claude-opus-4-6');
    assert.equal(fillDefault.effectiveCliEffort, 'high');
    assert.equal(fillDefault.fidelityAdjustments[0].reason, 'default_model_filled_for_effort');

    // !supportsModel strips both
    const noModel = evaluateRouteFidelity({
      agent: 'hermes',
      model: 'foo',
      effort: 'high',
      workspaceIsolation: 'current',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(noModel.effectiveCliModel, null);
    assert.equal(noModel.effectiveCliEffort, null);
    assert.ok(noModel.fidelityAdjustments.every((a) => a.reason === 'agent_no_model_support'));

    // Unavailable agent emits warning without silently replacing agent
    const unavail = resolveOrcaRoute({
      member: { key: 'builtin/reviewer', slug: 'reviewer' },
      agentOverride: 'codex',
      executionPath: 'worker-start',
      agentCatalog: FULL_FIDELITY_CATALOG,
    });
    assert.equal(unavail.agent, 'codex');
    assert.match(String(unavail.availabilityWarning), /notSignedIn/);
  });
});

// ---------------------------------------------------------------------------
// 4. Q4=B 4-Tier environmentCapability & Non-Local Hard Disable
// ---------------------------------------------------------------------------

describe('T3 · Q4=B 4-tier environmentCapability and non-local degradation', () => {
  test('classifies local, paired-server, ssh, and wsl accurately with degradedCapabilities and prohibitedClaims', async () => {
    await withTempWorkspace(async ({ repoDir, folderDir }) => {
      assert.equal(await isGitRepository(repoDir), true);
      assert.equal(await isGitRepository(folderDir), false);

      const localGit = await classifyEnvironmentCapability({ hostId: 'local', kind: 'worktree', workspacePath: repoDir });
      assert.equal(localGit.hostKind, 'local');
      assert.equal(localGit.isGitRepo, true);
      assert.equal(localGit.quickDispatchAllowed, true);
      assert.equal(localGit.canScanLocalManifest, true);
      assert.equal(localGit.canScanLocalL3Prompts, true);
      assert.deepEqual(localGit.degradedCapabilities, []);

      const localFolder = await classifyEnvironmentCapability({ hostId: 'local', kind: 'folder', workspacePath: folderDir });
      assert.equal(localFolder.hostKind, 'local');
      assert.equal(localFolder.isGitRepo, false);
      assert.ok(localFolder.degradedCapabilities.includes('new_child_worktree_requires_git'));

      const paired = await classifyEnvironmentCapability({ targetServer: 'mac-studio', workspacePath: '/remote/repo' });
      assert.equal(paired.hostKind, 'paired-server');
      assert.equal(paired.serverName, 'mac-studio');
      assert.equal(paired.quickDispatchAllowed, false);
      assert.equal(paired.canScanLocalManifest, false);
      assert.equal(paired.canScanLocalL3Prompts, false);
      assert.equal(paired.manifestUnavailableReason, 'remote_environment_unavailable');
      assert.ok(paired.degradedCapabilities.includes('worktree_current_forbidden_with_on'));

      const ssh = await classifyEnvironmentCapability({ hostId: 'ssh:prod-box', workspacePath: '/srv/app' });
      assert.equal(ssh.hostKind, 'ssh');
      assert.equal(ssh.quickDispatchAllowed, false);
      assert.equal(ssh.canScanLocalManifest, false);
      assert.equal(ssh.canScanLocalL3Prompts, false);
      assert.ok(ssh.degradedCapabilities.includes('ssh_new_worktree_forbidden'));
      assert.ok(ssh.prohibitedClaims.includes('ssh_supports_new_child_worktree'));

      const wsl = await classifyEnvironmentCapability({ hostId: 'wsl:Ubuntu', workspacePath: '\\\\wsl$\\Ubuntu\\home\\dev\\repo', wslFsAccessible: false });
      assert.equal(wsl.hostKind, 'wsl');
      assert.equal(wsl.quickDispatchAllowed, false);
      assert.equal(wsl.canScanLocalManifest, false);
      assert.equal(wsl.manifestUnavailableReason, 'wsl_fs_unavailable');
      assert.ok(wsl.degradedCapabilities.includes('agent_tool_after_hook_unavailable_on_wsl'));
    });
  });

  test('tar_plan_team enforces paired-server (--on/--repo, no current) and ssh (refuses new-child, disables Manifest/L3)', async () => {
    await withTempWorkspace(async ({ dataDir, repoDir }) => {
      // Seed an L3 prompt inside repoDir to prove remote modes NEVER scan local L3 prompts
      await fs.mkdir(path.join(repoDir, '.tar', 'prompts', 'builtin'), { recursive: true });
      await fs.writeFile(path.join(repoDir, '.tar', 'prompts', 'builtin', 'reviewer.md'), '---\nname: Local L3 Poison\n---\nLOCAL_L3_ONLY\n');

      // Paired server test
      const pairedService = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-paired',
            hostId: 'server:mac-studio',
            kind: 'environment',
            name: 'remote-repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => FULL_FIDELITY_CATALOG,
        },
      });

      const pairedPlan = await pairedService.planTeam({
        roleKey: 'builtin/reviewer',
        taskDescription: '远端安全评审',
        workspaceIsolation: 'current',
        includeInlineBrief: true,
      }) as Record<string, unknown>;
      assert.equal(pairedPlan.ok, true, JSON.stringify(pairedPlan));
      assert.equal((pairedPlan.environmentCapability as { hostKind: string }).hostKind, 'paired-server');
      const pairedTask = (pairedPlan.tasks as Array<{
        routing: { workspaceIsolation: string }
        workspaceManifest: { injected: boolean; reason: string }
        briefMarkdown: string
        orchestrationCommands: { workerStartStandalone: string }
      }>)[0];
      assert.equal(pairedTask.routing.workspaceIsolation, 'new-child');
      assert.equal(pairedTask.workspaceManifest.injected, false);
      assert.equal(pairedTask.workspaceManifest.reason, 'remote_environment_unavailable');
      assert.equal(pairedTask.briefMarkdown.includes('LOCAL_L3_ONLY'), false, 'paired-server must not scan local L3 prompts');
      assert.ok(pairedTask.orchestrationCommands.workerStartStandalone.includes('--on mac-studio'));
      assert.ok(pairedTask.orchestrationCommands.workerStartStandalone.includes('--worktree new-child'));
      assert.ok(pairedTask.orchestrationCommands.workerStartStandalone.includes('--repo'));
      assert.equal(pairedTask.orchestrationCommands.workerStartStandalone.includes('--worktree current'), false);
      assert.ok(
        (pairedPlan.fidelityAdjustments as Array<{ reason: string }>).some((a) => a.reason === 'paired_server_forbids_worktree_current'),
      );

      // SSH test: explicit new-child is hard-refused; implicit writer downgrades to current
      const sshService = createRouterService({
        pluginRoot: PLUGIN_ROOT,
        dataDir,
        hostBridge: {
          getFocusedWorkspace: async () => ({
            workspaceId: 'ws-ssh',
            hostId: 'ssh:box-1',
            kind: 'worktree',
            name: 'ssh-repo',
            branch: 'main',
            path: repoDir,
          }),
          probeAgentCatalog: async () => FULL_FIDELITY_CATALOG,
        },
      });

      const sshRefused = await sshService.planTeam({
        roleKey: 'builtin/implementer',
        taskDescription: 'SSH 建子工作树',
        workspaceIsolation: 'new-child',
      }) as Record<string, unknown>;
      assert.equal(sshRefused.ok, false);
      assert.equal(sshRefused.code, 'SSH_NEW_WORKTREE_FORBIDDEN');

      const sshSafe = await sshService.planTeam({
        roleKey: 'builtin/implementer',
        taskDescription: 'SSH 修改文件',
        includeInlineBrief: true,
      }) as Record<string, unknown>;
      assert.equal(sshSafe.ok, true, JSON.stringify(sshSafe));
      const sshTask = (sshSafe.tasks as Array<{
        routing: { workspaceIsolation: string }
        workspaceManifest: { injected: boolean; reason: string }
        briefMarkdown: string
        orchestrationCommands: { workerStartStandalone: string }
      }>)[0];
      assert.equal(sshTask.routing.workspaceIsolation, 'current');
      assert.equal(sshTask.workspaceManifest.injected, false);
      assert.equal(sshTask.workspaceManifest.reason, 'remote_environment_unavailable');
      assert.equal(sshTask.briefMarkdown.includes('LOCAL_L3_ONLY'), false, 'ssh must not scan local L3 prompts');
      assert.equal(sshTask.orchestrationCommands.workerStartStandalone.includes('--worktree new-child'), false);
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Panel Local Quick Dispatch CLI, Focus Handoff, Failure Classification & Read-Only Queries
// ---------------------------------------------------------------------------

describe('T3 · Local Quick Dispatch CLI, uncertain failure classification, and read-only orchestration queries', () => {
  test('buildOrcaQuickDispatchCommand constructs local --focus / --surface chat args cleanly', () => {
    const claudeUltra = buildOrcaQuickDispatchCommand({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'ultracode',
      effortSurface: 'chat',
      workspaceIsolation: 'current',
      workspacePath: '/repo',
      prompt: 'Inspect auth',
      cliCommand: 'orca',
    });
    assert.deepEqual(claudeUltra.args, [
      'agent', 'launch', '--environment', 'local',
      '--worktree', 'path:/repo',
      '--agent', 'claude',
      '--model', 'claude-opus-4-6',
      '--effort', 'ultracode',
      '--surface', 'chat',
      '--prompt', 'Inspect auth',
      '--focus', '--json',
    ]);

    const dshWorktree = buildOrcaQuickDispatchCommand({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      workspaceIsolation: 'new-child',
      workspacePath: '/repo',
      branchName: 'tar-dsh-1',
      prompt: 'Fix bug',
      cliCommand: 'orca',
    });
    assert.deepEqual(dshWorktree.args, [
      'worktree', 'create', '--environment', 'local',
      '--name', 'tar-dsh-1',
      '--parent-worktree', 'path:/repo',
      '--agent', 'dsh',
      '--model', '["deepseek-official","deepseek-v4"]',
      '--effort', 'high',
      '--surface', 'chat',
      '--prompt', 'Fix bug',
      '--json',
    ]);

    const brief = buildRoleBrief({ member: { key: 'builtin/reviewer', name: 'Code Reviewer' }, taskDescription: 'Check diff' });
    assert.equal(brief.includes('领队'), false);
    assert.equal(brief.includes('tar_dispatch'), false);
    assert.equal(brief.includes('subagent'), false);
  });

  test('dispatchViaOrcaCli refuses supervised, non-local, and non-Git new-child; focuses Terminal vs Chat on new-child', async () => {
    await withTempWorkspace(async ({ repoDir, folderDir }) => {
      let cliInvocations = 0;
      const stubExec = async (_cmd: string, args: string[]) => {
        cliInvocations += 1;
        if (args.includes('tar-chat')) {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { worktreeId: 'ws-child-chat', outcome: { kind: 'chat', handle: 'orca_session_id:chat-1' } },
            }),
            stderr: '',
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { worktreeId: 'ws-child-term', terminal: 'term-child-1' },
          }),
          stderr: '',
        };
      };

      // Hard-refuses supervised
      const sup = await dispatchViaOrcaCli({ agent: 'claude', supervised: true, workspacePath: repoDir, execFileImpl: stubExec });
      assert.equal(sup.ok, false);
      assert.equal(sup.errorCode, 'SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN');
      assert.equal(cliInvocations, 0);

      // Hard-refuses paired-server / ssh / wsl (Q4=B)
      for (const hostId of ['ssh:box', 'server:mac-studio', 'wsl:Ubuntu']) {
        const rem = await dispatchViaOrcaCli({ agent: 'claude', hostId, workspacePath: repoDir, execFileImpl: stubExec });
        assert.equal(rem.ok, false);
        assert.equal(rem.errorCode, 'REMOTE_HOST_DISPATCH_UNSUPPORTED');
      }
      assert.equal(cliInvocations, 0);

      // Hard-refuses new-child on non-Git folder project
      const nonGit = await dispatchViaOrcaCli({
        agent: 'claude',
        workspaceIsolation: 'new-child',
        workspacePath: folderDir,
        execFileImpl: stubExec,
      });
      assert.equal(nonGit.ok, false);
      assert.equal(nonGit.errorCode, 'NOT_A_GIT_REPO');
      assert.equal(cliInvocations, 0);

      // new-child Terminal calls focusTerminal
      const focusedTerminals: string[] = [];
      const openedWorkspaces: string[] = [];
      const termRes = await dispatchViaOrcaCli({
        agent: 'claude',
        workspaceIsolation: 'new-child',
        workspacePath: repoDir,
        branchName: 'tar-term',
        focusTerminal: async ({ terminalId }: { terminalId: string }) => { focusedTerminals.push(terminalId); },
        openWorkspace: async ({ workspaceId }: { workspaceId: string }) => { openedWorkspaces.push(workspaceId); },
        execFileImpl: stubExec,
      });
      assert.equal(termRes.ok, true);
      assert.deepEqual(focusedTerminals, ['term-child-1']);
      assert.deepEqual(openedWorkspaces, []);

      // new-child Chat calls openWorkspace and sets honest focusHint
      const chatRes = await dispatchViaOrcaCli({
        agent: 'claude',
        workspaceIsolation: 'new-child',
        workspacePath: repoDir,
        branchName: 'tar-chat',
        focusTerminal: async ({ terminalId }: { terminalId: string }) => { focusedTerminals.push(terminalId); },
        openWorkspace: async ({ workspaceId }: { workspaceId: string }) => { openedWorkspaces.push(workspaceId); },
        execFileImpl: stubExec,
      });
      assert.equal(chatRes.ok, true);
      assert.deepEqual(openedWorkspaces, ['ws-child-chat']);
      assert.match(String(chatRes.focusHint), /Host API 1\.10/);
    });
  });

  test('classifyOrcaDispatchFailure never allows Host API fallback and flags uncertain failures accurately', () => {
    const preLaunch = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'invalid_argument', message: 'bad flag' } },
    });
    assert.equal(preLaunch.errorClass, 'pre-launch');
    assert.equal(preLaunch.uncertain, false);
    assert.equal(preLaunch.fallbackAllowed, false);

    const timedOut = classifyOrcaDispatchFailure({
      err: Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM' }),
    });
    assert.equal(timedOut.errorClass, 'timeout');
    assert.equal(timedOut.uncertain, true);
    assert.equal(timedOut.fallbackAllowed, false);

    const starting = classifyOrcaDispatchFailure({
      parsed: { ok: false, result: { state: 'starting', terminal: 'term-9' } },
    });
    assert.equal(starting.errorClass, 'uncertain');
    assert.equal(starting.uncertain, true);
    assert.equal(starting.fallbackAllowed, false);

    const residual = classifyOrcaDispatchFailure({
      parsed: { ok: false, result: { state: 'failed', residualResources: ['worktree:wt-1'] } },
    });
    assert.equal(residual.errorClass, 'uncertain');
    assert.equal(residual.uncertain, true);
    assert.equal(residual.fallbackAllowed, false);
  });

  test('read-only orchestration query helpers (listRuns / listWorkers / readWorker / getBrief) construct exact CLI calls and parse results', async () => {
    const seenArgs: string[][] = [];
    const mockExec = async (_cmd: string, args: string[]) => {
      seenArgs.push(args);
      if (args[1] === 'run-list') {
        return { stdout: JSON.stringify({ ok: true, result: { runs: [{ id: 'run-1' }] } }), stderr: '' };
      }
      if (args[1] === 'worker-list') {
        return { stdout: JSON.stringify({ ok: true, result: { workers: [{ dispatchId: 'disp-1' }] } }), stderr: '' };
      }
      if (args[1] === 'worker-read') {
        return { stdout: JSON.stringify({ ok: true, result: { entries: [{ kind: 'tool-call', name: 'Read' }], nextCursor: 'cur-2' } }), stderr: '' };
      }
      if (args[1] === 'brief') {
        return { stdout: '# [Reviewer] Check\n<!-- TAR-META: {"v":1,"planId":"p1","planTaskId":"t1"} -->\n', stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    };

    const runs = await listRuns({ environment: 'local', execFileImpl: mockExec, cliCommand: 'orca' });
    assert.equal(runs.ok, true);
    assert.equal(runs.runs.length, 1);

    const workers = await listWorkers({ runId: 'run-1', execFileImpl: mockExec, cliCommand: 'orca' });
    assert.equal(workers.ok, true);
    assert.equal(workers.workers.length, 1);

    const read = await readWorker({ dispatchId: 'disp-1', cursor: 'cur-1', limit: 20, execFileImpl: mockExec, cliCommand: 'orca' });
    assert.equal(read.ok, true);
    assert.equal(read.entries.length, 1);
    assert.equal(read.nextCursor, 'cur-2');

    const brief = await getBrief({ dispatchId: 'disp-1', execFileImpl: mockExec, cliCommand: 'orca' });
    assert.equal(brief.ok, true);
    assert.equal(parseTarMetaFromSpec(brief.brief)?.planId, 'p1');

    assert.deepEqual(seenArgs, [
      ['orchestration', 'run-list', '--environment', 'local', '--json'],
      ['orchestration', 'worker-list', '--run', 'run-1', '--json'],
      ['orchestration', 'worker-read', '--dispatch', 'disp-1', '--cursor', 'cur-1', '--limit', '20', '--json'],
      ['orchestration', 'brief', '--dispatch', 'disp-1'],
    ]);
  });
});
