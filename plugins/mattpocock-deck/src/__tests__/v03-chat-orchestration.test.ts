import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, assert, describe, test } from 'orca/testing';
import { createChatRegistry, opaqueChatRefForSessionId } from '../chat-registry.ts';
import { executeChatSend, executeDelivery } from '../delivery.ts';
import type { DeliveryHost } from '../delivery.ts';
import { openOrcaChecksPanel } from '../desktop-actions.ts';
import {
  NOTIFICATION_BURST_MAX,
  NOTIFICATION_KEY_COOLDOWN_MS,
  createNotificationController,
} from '../notifications.ts';
import {
  attachReferenceViaCli,
  listAgentModelsViaCli,
  listInstalledAgentsViaCli,
  runVmEnvDoctorViaCli,
} from '../orca-cli.ts';
import type { ExecFileRunner, SendTerminalPromptDeps } from '../orca-cli.ts';
import {
  PENDING_COORDINATOR_RUN_PREFIX,
  PENDING_COORDINATOR_TTL_MS,
  buildOrchestrationBriefMarkdown,
  createOrchestrationService,
  planOrchestrationWaves,
} from '../orchestration.ts';
import type { LocalOrcaWorkspace, OrchestrationSnapshotData } from '../orca-types.ts';
import { createWorkRouteRuntime } from '../work-route-runtime.ts';
import { createOrchestrationBackgroundWatcher } from '../worker.ts';
import { createTicketWorktree } from '../worktree.ts';

const tmpDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeFakeHost(opts: {
  capabilities: readonly string[];
  methods?: readonly string[];
  onCall?: (method: string, params: unknown) => unknown;
}) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const methodSet = new Set(
    opts.methods ?? [
      'workspace.list', 'workspace.open', 'workspace.create', 'agent.launch', 'agent.resume',
      'terminal.list', 'terminal.focus', 'terminal.sendText', 'commands.run', 'notifications.show', 'agents.list',
    ],
  );
  const workerApi: DeliveryHost & { panels: { post: () => void } } = {
    grantedCapabilities: [...opts.capabilities],
    panels: { post: () => {} },
    host: {
      has: (m: string) => methodSet.has(m),
      call: async (method: string, params?: unknown) => {
        calls.push({ method, params });
        if (opts.onCall) {
          const custom = opts.onCall(method, params);
          if (custom !== undefined) return custom;
        }
        if (method === 'agent.launch') return { terminalId: 'term-host-1' };
        if (method === 'agent.resume') return { terminalId: 'term-resumed-1', started: true };
        if (method === 'terminal.focus') return { focused: true };
        if (method === 'workspace.open') return { opened: true };
        if (method === 'commands.run') return { ran: true };
        if (method === 'notifications.show') return { delivered: true };
        return {};
      },
    } as never,
  };
  return {
    workerApi,
    callsOf: (method: string) => calls.filter((c) => c.method === method).map((c) => c.params),
  };
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function fakeCliDeps(handler: (args: readonly string[]) => { stdout?: string; error?: Error }): {
  deps: SendTerminalPromptDeps;
  calls: string[][];
} {
  const calls: string[][] = [];
  const execFile: ExecFileRunner = async (_file, args) => {
    calls.push([...args]);
    const res = handler(args);
    if (res.error) throw res.error;
    return { stdout: res.stdout ?? '{"ok":true,"result":{}}', stderr: '' };
  };
  return {
    calls,
    deps: {
      platform: 'darwin',
      resolveCli: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
      execFile,
    },
  };
}

describe('v0.3 M1: Chat-first T1-CLI launch, T2-CLI worktree + reference, T3c chat send & agent catalog', () => {
  test('T1-CLI launches Chat via orca agent launch, renames tab, and keeps raw orcaSessionId private (M13)', async () => {
    const dataDir = await makeTempDir('mpd-v03-t1-');
    const wsPath = await makeTempDir('mpd-v03-ws-');
    const rawSessionId = '11111111-2222-3333-4444-555555555555';
    const chatRegistry = createChatRegistry();
    const { deps, calls } = fakeCliDeps((args) => {
      if (args[0] === 'agent' && args[1] === 'launch') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: { kind: 'structured', handle: `orca_session_id:${rawSessionId}` },
                receipt: { detail: 'opened as chat' },
              },
            },
          }),
        };
      }
      if (args[0] === 'chat' && args[1] === 'rename') {
        return { stdout: JSON.stringify({ ok: true, result: { title: args[3] } }) };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const host = makeFakeHost({
      capabilities: ['workspace:read', 'workspace:write', 'agent:launch', 'terminal:send', 'settings:own'],
    });
    const ws: LocalOrcaWorkspace = {
      id: 'ws-1',
      name: 'demo',
      path: wsPath,
      branch: 'main',
      kind: 'worktree',
      projectId: 'proj-1',
      hostId: 'local',
    };

    const res = await executeDelivery(
      host.workerApi,
      {
        strategy: 'new-terminal',
        workspaceId: 'ws-1',
        ticketKey: '42',
        title: 'Add Chat surface',
        text: 'Implement chat surface support',
        surface: 'chat',
        model: 'claude-sonnet',
        effort: 'high',
      },
      {
        workspaces: [ws],
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        dispatchAutoFocus: true,
        dataDir,
        enableCliLaunch: true,
        chatRegistry,
        cliDeps: deps,
      },
    );

    assert.equal(res.ok, true);
    assert.equal(res.status, 'sent');
    assert.equal(res.launchKind, 'chat');
    assert.equal(res.chatRef, opaqueChatRefForSessionId(rawSessionId));
    assert.equal(res.chatTitle, '#42 Add Chat surface');
    assert.equal(JSON.stringify(res).includes(rawSessionId), false, 'raw orcaSessionId must NEVER leak into result');
    assert.equal(host.callsOf('agent.launch').length, 0, 'CLI Chat launch must not fall through to terminal host API');
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.includes('--surface') && calls[0]!.includes('chat'));
    assert.ok(calls[0]!.includes('--model') && calls[0]!.includes('claude-sonnet'));
    assert.ok(calls[0]!.includes('--effort') && calls[0]!.includes('high'));
    assert.ok(calls[0]!.includes('--focus'));
    assert.deepEqual(calls[1], [
      'chat',
      'rename',
      '--session',
      rawSessionId,
      '--name',
      '#42 Add Chat surface',
      '--json',
    ]);
  });

  test('explicit surface:"chat" fails closed on refusal instead of silently opening a terminal; surface:"auto" falls back', async () => {
    const wsPath = await makeTempDir('mpd-v03-fallback-');
    const { deps } = fakeCliDeps(() => ({
      stdout: JSON.stringify({
        ok: false,
        error: { code: 'chat_unsupported', message: 'agent does not support chat surface' },
      }),
    }));
    const host = makeFakeHost({
      capabilities: ['workspace:read', 'workspace:write', 'agent:launch', 'terminal:send', 'settings:own'],
    });
    const ws: LocalOrcaWorkspace = {
      id: 'ws-1',
      name: 'demo',
      path: wsPath,
      branch: 'main',
      kind: 'worktree',
      projectId: 'proj-1',
      hostId: 'local',
    };

    const forcedChat = await executeDelivery(
      host.workerApi,
      { strategy: 'new-terminal', workspaceId: 'ws-1', text: 'hello', surface: 'chat' },
      { workspaces: [ws], defaultAgent: 'codex', defaultMode: 'launch', defaultAutoEnter: true, enableCliLaunch: true, cliDeps: deps },
    );
    assert.equal(forcedChat.ok, false);
    assert.equal(forcedChat.status, 'failed');
    assert.equal(host.callsOf('agent.launch').length, 0, 'forced chat must NOT silently fall back to terminal');

    const autoMode = await executeDelivery(
      host.workerApi,
      { strategy: 'new-terminal', workspaceId: 'ws-1', text: 'hello', surface: 'auto' },
      { workspaces: [ws], defaultAgent: 'codex', defaultMode: 'launch', defaultAutoEnter: true, enableCliLaunch: true, cliDeps: deps },
    );
    assert.equal(autoMode.ok, true);
    assert.equal(host.callsOf('agent.launch').length, 1, 'auto mode falls back cleanly to Host API agent.launch');
  });

  test('T2-CLI creates Ticket Worktree with --surface chat and --reference issueUrl', async () => {
    const wsPath = await makeTempDir('mpd-v03-t2-');
    const rawSessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const chatRegistry = createChatRegistry();
    const { deps, calls } = fakeCliDeps((args) => {
      if (args[0] === 'worktree' && args[1] === 'create') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktree: {
                id: 'proj-1::/tmp/ticket-19-auth',
                name: 'ticket-19-auth',
                branch: 'ticket-19-auth',
                path: '/tmp/ticket-19-auth',
              },
              launch: {
                outcome: { kind: 'chat', handle: `orca_session_id:${rawSessionId}` },
              },
            },
          }),
        };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const host = makeFakeHost({
      capabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'agent:launch'],
    });
    const ws: LocalOrcaWorkspace = {
      id: 'ws-main',
      name: 'main',
      path: wsPath,
      branch: 'main',
      kind: 'worktree',
      projectId: 'proj-1',
      hostId: 'local',
    };

    const res = await createTicketWorktree(
      host.workerApi,
      {
        cwd: wsPath,
        workspaceId: 'ws-main',
        ticketKey: '19',
        title: 'Auth Flow',
        prompt: 'Implement auth flow',
        surface: 'chat',
        issueUrl: 'https://github.com/mm-zcx/Orca-plugin/issues/19',
      },
      {
        workspaces: [ws],
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
        chatRegistry,
        cliDeps: deps,
      },
    );

    assert.equal(res.ok, true);
    assert.equal(res.status, 'created');
    assert.equal(res.launchKind, 'chat');
    assert.equal(res.referenceAttached, true);
    assert.equal(res.chatRef, opaqueChatRefForSessionId(rawSessionId));
    assert.equal(JSON.stringify(res).includes(rawSessionId), false);
    assert.ok(calls[0]!.includes('--reference') && calls[0]!.includes('https://github.com/mm-zcx/Orca-plugin/issues/19'));
    assert.ok(calls[0]!.includes('--activate'));
  });

  test('T3c executeChatSend sends multiline follow-up via orca agent send and overflows >64KiB to 0600 file', async () => {
    const dataDir = await makeTempDir('mpd-v03-t3c-');
    const wsPath = await makeTempDir('mpd-v03-t3c-ws-');
    const rawSessionId = '99999999-8888-7777-6666-555555555555';
    const chatRegistry = createChatRegistry();
    const reg = chatRegistry.registerChat({
      orcaSessionId: rawSessionId,
      title: '#42 Auth',
      agent: 'claude',
      state: 'working',
      workspaceId: 'ws-1',
      ticketKey: '42',
    });

    const { deps, calls } = fakeCliDeps(() => ({
      stdout: JSON.stringify({ ok: true, result: { requestId: 'req-chat-1', accepted: true } }),
    }));
    const ws: LocalOrcaWorkspace = { id: 'ws-1', name: 'demo', path: wsPath, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' };

    const normal = await executeChatSend(
      { chatRef: reg.chatRef, text: 'Line 1\nLine 2', now: true },
      { workspaces: [ws], chatRegistry, dataDir, cliDeps: deps },
    );
    assert.equal(normal.ok, true);
    assert.equal(normal.status, 'sent');
    assert.equal(normal.requestId, 'req-chat-1');
    assert.deepEqual(calls[0], ['agent', 'send', `orca_session_id:${rawSessionId}`, 'Line 1\nLine 2', '--now', '--json']);

    // >64 KiB overflow writes 0600 file and sends short guidance instead of raw huge argv
    const huge = 'x'.repeat(70_000);
    const overflowRes = await executeChatSend(
      { ticketKey: '42', text: huge },
      { workspaces: [ws], chatRegistry, dataDir, cliDeps: deps },
    );
    assert.equal(overflowRes.ok, true);
    assert.ok(overflowRes.promptFile && overflowRes.promptFile.startsWith(path.join(dataDir, 'prompts')));
    assert.ok(calls[1]![3]!.includes(overflowRes.promptFile!));
    assert.ok(calls[1]![3]!.length < 400);
  });

  test('agent installed, models, reference add & vm env doctor CLI wrappers parse structured JSON', async () => {
    const { deps } = fakeCliDeps((args) => {
      if (args[0] === 'agent' && args[1] === 'installed') {
        return { stdout: JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', name: 'Claude', default: true }] } }) };
      }
      if (args[0] === 'agent' && args[1] === 'models') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              origin: 'probe',
              models: [{ id: 'glm-5.4[1m]', label: 'GLM 5.4', isDefault: true, efforts: [{ value: 'high', label: 'High' }] }],
            },
          }),
        };
      }
      if (args[0] === 'reference' && args[1] === 'add') {
        return { stdout: JSON.stringify({ ok: true, result: { added: 1 } }) };
      }
      if (args[0] === 'vm' && args[1] === 'env' && args[2] === 'doctor') {
        return { stdout: JSON.stringify({ ok: true, result: { healthy: true, summary: 'All checks passed' } }) };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const installed = await listInstalledAgentsViaCli({}, deps);
    assert.equal(installed.ok, true);
    if (installed.ok) assert.equal(installed.agents[0]?.id, 'claude');

    const models = await listAgentModelsViaCli({ agent: 'claude' }, deps);
    assert.equal(models.ok, true);
    if (models.ok) assert.equal(models.models[0]?.id, 'glm-5.4[1m]');

    const refRes = await attachReferenceViaCli({ worktreeSelector: 'path:/tmp/ws', url: 'https://github.com/a/b/pull/1' }, deps);
    assert.equal(refRes.ok, true);

    const docRes = await runVmEnvDoctorViaCli({}, deps);
    assert.equal(docRes.ok, true);
  });
});

describe('v0.3 M2: Orca Native Orchestration DAG, Launch, Snapshot, Steer & Safe Worker Control', () => {
  test('planOrchestrationWaves computes topological waves and rejects cycles', () => {
    const ok = planOrchestrationWaves([
      { ticketKey: '10', title: 'Base schema' },
      { ticketKey: '11', title: 'API layer', deps: ['10'] },
      { ticketKey: '12', title: 'UI layer', deps: ['10'] },
      { ticketKey: '13', title: 'E2E tests', deps: ['11', '12'] },
    ]);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.waves, [['10'], ['11', '12'], ['13']]);
    }

    const cyclic = planOrchestrationWaves([
      { ticketKey: '1', title: 'A', deps: ['2'] },
      { ticketKey: '2', title: 'B', deps: ['1'] },
    ]);
    assert.equal(cyclic.ok, false);
    if (!cyclic.ok) {
      assert.deepEqual(cyclic.cycleNodes, ['1', '2']);
    }
  });

  test('orchestration launch, snapshot, workerRead, workerStop/Release & steer never forge --from', async () => {
    const dataDir = await makeTempDir('mpd-v03-orch-');
    const wsPath = await makeTempDir('mpd-v03-orch-ws-');
    const coordSessionId = 'cccccccc-dddd-eeee-ffff-111111111111';
    const chatRegistry = createChatRegistry();
    const { deps, calls } = fakeCliDeps((args) => {
      if (args[0] === 'agent' && args[1] === 'launch') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { launch: { outcome: { kind: 'chat', handle: `orca_session_id:${coordSessionId}` } } },
          }),
        };
      }
      if (args[0] === 'chat' && args[1] === 'rename') {
        return { stdout: JSON.stringify({ ok: true, result: { title: args[3] } }) };
      }
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [{
                orcaSessionId: coordSessionId,
                kind: 'chat',
                agent: 'claude',
                state: 'working',
                worktreeId: 'ws-1',
                workspace: 'demo',
                hostId: 'local',
                title: '编排: Ship v0.3',
                updatedAt: Date.now(),
              }],
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'run-list') {
        return { stdout: JSON.stringify({ ok: true, result: { runs: [{ id: 'run_abc', objective: 'Ship v0.3' }] } }) };
      }
      if (args[0] === 'orchestration' && args[1] === 'run-show') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { run: { id: 'run_abc', objective: 'Ship v0.3', coordinator_handle: `orca_session_id:${coordSessionId}` } },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'task-list') {
        return { stdout: JSON.stringify({ ok: true, result: { tasks: [{ id: 'task_1', title: '[#42] Add Chat', status: 'dispatched' }] } }) };
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              workers: [{
                dispatchId: 'ctx_1',
                taskId: 'task_1',
                state: 'working',
                liveness: 'live',
                terminal: 'structworker_abc',
                terminalState: 'active',
                workspace: 'ws-1',
                host: 'local',
              }],
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'gate-list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { gates: [{ id: 'gate_1', taskId: 'task_1', status: 'pending', question: 'Approve migration?', options: ['Yes', 'No'] }] },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-read') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              source: 'transcript',
              provider: 'claude',
              status: { worker: 'working', liveness: 'live' },
              transcript: { messages: [{ id: 'm1', role: 'assistant', blocks: [{ type: 'text', text: 'Working on #42' }] }] },
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && (args[1] === 'worker-stop' || args[1] === 'worker-release')) {
        return { stdout: JSON.stringify({ ok: true, result: { status: args[1] === 'worker-stop' ? 'stopped' : 'released' } }) };
      }
      if (args[0] === 'agent' && args[1] === 'send') {
        return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req-steer-1' } }) };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const ws: LocalOrcaWorkspace = { id: 'ws-1', name: 'demo', path: wsPath, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' };
    const service = createOrchestrationService({
      dataDir,
      getWorkspaces: () => [ws],
      getFocusedCwd: () => wsPath,
      chatRegistry,
      cliDeps: deps,
    });

    const launchRes = await service.launch({
      cwd: wsPath,
      objective: 'Ship v0.3',
      tickets: [
        { ticketKey: '42', title: 'Add Chat' },
        { ticketKey: '43', title: 'Add Orchestration', deps: ['42'] },
      ],
    });
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.status, 'launched');
    assert.deepEqual(launchRes.waves, [['42'], ['43']]);
    assert.ok(launchRes.briefPath);
    const briefText = await fs.readFile(launchRes.briefPath!, 'utf8');
    assert.ok(briefText.includes('[#42] Add Chat'));
    assert.ok(briefText.includes('Wave 2'));

    const snap = await service.snapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.runs.length, 1);
    assert.equal(snap.totalPendingGates, 1);
    assert.equal(snap.runs[0]!.tasks[0]!.ticketKey, '42');
    assert.equal(snap.runs[0]!.workers[0]!.isChatWorker, true);
    assert.equal(snap.runs[0]!.coordinatorChatRef, opaqueChatRefForSessionId(coordSessionId));
    assert.equal(JSON.stringify(snap).includes(coordSessionId), false, 'raw coordinator sessionId must never leak');

    const readRes = await service.workerRead({ dispatchId: 'ctx_1' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.messages[0]?.text, 'Working on #42');

    const steerRes = await service.steer({
      runId: 'run_abc',
      kind: 'gate_resolution',
      gateId: 'gate_1',
      text: 'Yes',
    });
    assert.equal(steerRes.ok, true);
    assert.equal(steerRes.status, 'sent');

    const stopRes = await service.workerStop('ctx_1');
    assert.equal(stopRes.ok, true);
    const releaseRes = await service.workerRelease('ctx_1');
    assert.equal(releaseRes.ok, true);

    for (const argv of calls) {
      assert.equal(argv.includes('--from'), false, `CLI call must NEVER forge --from: ${argv.join(' ')}`);
    }
  });
});

describe('v0.3 M3/M4/M5: Orca Checks toggle, agent.resume & throttled notifications', () => {
  test('openOrcaChecksPanel switches workspace when unfocused and calls commands.run("sidebar.checks.toggle")', async () => {
    const host = makeFakeHost({
      capabilities: ['workspace:read', 'workspace:write'],
    });
    const ws: LocalOrcaWorkspace = { id: 'ws-target', name: 'ticket-42', path: '/tmp/wt-42', branch: 'ticket-42', kind: 'worktree', projectId: 'p1', hostId: 'local' };
    const res = await openOrcaChecksPanel(
      { orca: host.workerApi, workspaces: [ws], focusedWorkspaceId: 'ws-other' },
      { workspaceId: 'ws-target' },
    );
    assert.equal(res.ok, true);
    assert.equal(res.status, 'opened');
    assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-target' }]);
    assert.deepEqual(host.callsOf('commands.run'), [{ action: 'sidebar.checks.toggle' }]);
  });

  test('WorkRoute 5th source fuses Chat + linkedPR/linkedIssue and resumeTicket invokes agent.resume + terminal.focus', async () => {
    const chatRegistry = createChatRegistry();
    const rawChatId = '77777777-6666-5555-4444-333333333333';
    chatRegistry.recordResumableSession({
      ticketKey: '55',
      sessionId: 'sess-55',
      agent: 'claude',
      workspaceId: 'ws-1',
    });
    const { deps } = fakeCliDeps((args) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [{
                orcaSessionId: rawChatId,
                kind: 'chat',
                agent: 'claude',
                state: 'working',
                worktreeId: 'ws-1',
                workspace: 'demo',
                hostId: 'local',
                title: '#88 Fix login',
                updatedAt: Date.now(),
              }],
            },
          }),
        };
      }
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [{
                worktreeId: 'ws-1',
                hostId: 'local',
                path: '/tmp/ws-1',
                branch: 'feature/login',
                displayName: 'demo',
                linkedIssue: { number: 88, url: 'https://github.com/a/b/issues/88' },
                linkedPR: { number: 101, url: 'https://github.com/a/b/pull/101' },
              }],
            },
          }),
        };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const host = makeFakeHost({
      capabilities: ['workspace:read', 'workspace:write', 'agent:read', 'agent:launch'],
    });
    const fakeEngine = {
      syncWorkspaces: async () => {},
      observeAgents: () => {},
      removeWorkspace: () => {},
      agentEvent: () => {},
      touchDeck: () => {},
      bind: () => {},
      bindFromToolOutput: () => {},
      recordDispatch: () => {},
      flushBindings: async () => {},
      markTerminalExited: () => {},
      getTicketLiveBinding: async () => null,
      listIdleAgentTerminals: () => [],
      dismiss: async () => ({ ok: true, ticketKey: '', dismissed: true }),
      releaseTicket: async () => ({ ok: true, ticketKey: '', released: true }),
      snapshot: async () => ({
        at: Date.now(),
        workspaceId: 'ws-1',
        workspaceName: 'demo',
        rootKey: 'rk',
        liveStatusAvailable: true,
        tickets: [{
          ticketKey: '55',
          state: 'done' as const,
          presence: 'exited' as const,
          live: false,
          lastActivityAt: Date.now(),
          workspaceIds: ['ws-1'],
          terminalIds: [],
          sessionLabels: [],
          sources: ['ledger'],
          correlated: true,
        }],
        counts: { blocked: 0, waiting: 0, working: 0, done: 1, stale: 0, activeSessions: 0, idleTerminals: 0 },
        idleTerminals: [],
      }),
    };

    const ws: LocalOrcaWorkspace = { id: 'ws-1', name: 'demo', path: '/tmp/ws-1', branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' };
    const wr = createWorkRouteRuntime({
      orca: host.workerApi as never,
      engine: fakeEngine as never,
      workspaceSync: {
        getWorkspaces: () => [ws],
        getFocusedCwd: () => '/tmp/ws-1',
        getFocusedWorkspaceId: () => 'ws-1',
      } as never,
      refreshStatusBar: async () => {},
      setEnvHint: () => {},
      chatRegistry,
      cliDeps: deps,
      cliPollEnabled: true,
    });

    await wr.syncCliSources();
    const snap = await wr.getSnapshot();
    const t55 = snap.tickets.find((t) => t.ticketKey === '55');
    assert.equal(t55?.resumable, true);
    assert.equal(t55?.linkedPR?.label, 'PR #101');
    const t88 = snap.tickets.find((t) => t.ticketKey === '88');
    assert.equal(t88?.sessionKind, 'chat');
    assert.equal(t88?.chatRef, opaqueChatRefForSessionId(rawChatId));
    assert.equal(t88?.linkedPR?.label, 'PR #101');

    const resumed = await wr.resumeTicket({ ticketKey: '55' });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.status, 'resumed');
    assert.equal(host.callsOf('agent.resume').length, 1);
    assert.deepEqual(host.callsOf('agent.resume')[0], {
      workspaceId: 'ws-1',
      agent: 'claude',
      sessionId: 'sess-55',
    });
    wr.dispose();
  });

  test('notification controller enforces 30s single-key cooldown, 3/60s burst cap, and baseline suppression', async () => {
    let clock = 1_000_000;
    let enabled = true;
    const host = makeFakeHost({ capabilities: ['notifications:show'] });
    const ctrl = createNotificationController({
      orca: host.workerApi as never,
      isEnabled: () => enabled,
      now: () => clock,
    });

    const baseSnap: OrchestrationSnapshotData = {
      at: clock,
      available: true,
      runs: [{
        runId: 'run_1',
        objective: 'Build feature',
        tasks: [{ id: 't1', title: '[#1] Step 1', status: 'dispatched' }],
        workers: [{ dispatchId: 'd1', taskId: 't1', runId: 'run_1', state: 'working', liveness: 'live', terminalState: 'active', isChatWorker: true }],
        gates: [{ id: 'g_old', taskId: 't1', runId: 'run_1', status: 'pending', question: 'Old gate' }],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 0, activeWorkers: 1, pendingGates: 1 },
      }],
      totalActiveWorkers: 1,
      totalPendingGates: 1,
      tarDetected: false,
    };

    // First observation seeds baseline -> 0 notifications
    assert.equal(await ctrl.observeOrchestrationSnapshot(baseSnap), 0);
    assert.equal(host.callsOf('notifications.show').length, 0);

    // Same key cooldown (30s)
    const first = await ctrl.notify({ kind: 'orchestration_gate', key: 'g1', title: 'Gate 1' });
    assert.equal(first.delivered, true);
    const dup = await ctrl.notify({ kind: 'orchestration_gate', key: 'g1', title: 'Gate 1' });
    assert.equal(dup.delivered, false);
    assert.equal(dup.suppressed, 'cooldown');

    // Burst cap (3 per 60s)
    assert.equal((await ctrl.notify({ kind: 'orchestration_gate', key: 'g2', title: 'Gate 2' })).delivered, true);
    assert.equal((await ctrl.notify({ kind: 'orchestration_gate', key: 'g3', title: 'Gate 3' })).delivered, true);
    const burst = await ctrl.notify({ kind: 'orchestration_gate', key: 'g4', title: 'Gate 4' });
    assert.equal(burst.delivered, false);
    assert.equal(burst.suppressed, 'burst_limit');
    assert.equal(host.callsOf('notifications.show').length, NOTIFICATION_BURST_MAX);

    // Advance past 60s window & cooldown -> succeeds again
    clock += NOTIFICATION_KEY_COOLDOWN_MS * 2 + 1000;
    assert.equal((await ctrl.notify({ kind: 'orchestration_gate', key: 'g1', title: 'Gate 1 again' })).delivered, true);

    // Setting disabled -> suppressed
    enabled = false;
    const muted = await ctrl.notify({ kind: 'orchestration_completed', key: 'run_9', title: 'Done' });
    assert.equal(muted.delivered, false);
    assert.equal(muted.suppressed, 'disabled');
  });

  test('Fix-3 N2: merges run failure with worker exits, deduplicates gate + waitingOnHuman, and retries burst-limited run failure', async () => {
    let clock = 2_000_000;
    const host = makeFakeHost({ capabilities: ['notifications:show'] });
    const ctrl = createNotificationController({
      orca: host.workerApi as never,
      isEnabled: () => true,
      now: () => clock,
    });

    // Baseline: 1 active run
    await ctrl.observeOrchestrationSnapshot({
      at: clock,
      available: true,
      runs: [{
        runId: 'run_merge',
        objective: 'Refactor auth',
        tasks: [
          { id: 't1', title: '[#1] Step 1', status: 'dispatched' },
          { id: 't2', title: '[#2] Step 2', status: 'dispatched' },
        ],
        workers: [
          { dispatchId: 'd1', taskId: 't1', runId: 'run_merge', state: 'working', liveness: 'live', terminalState: 'active', isChatWorker: true },
          { dispatchId: 'd2', taskId: 't2', runId: 'run_merge', state: 'working', liveness: 'live', terminalState: 'active', isChatWorker: true },
        ],
        gates: [],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 2, pendingGates: 0 },
      }],
      totalActiveWorkers: 2,
      totalPendingGates: 0,
      tarDetected: false,
    });

    // Case A: Same worker has both a new pending gate and waitingOnHuman -> only 1 gate notification (no double popup)
    clock += 1000;
    const gateSnap: OrchestrationSnapshotData = {
      at: clock,
      available: true,
      runs: [{
        runId: 'run_merge',
        objective: 'Refactor auth',
        tasks: [
          { id: 't1', title: '[#1] Step 1', status: 'dispatched' },
          { id: 't2', title: '[#2] Step 2', status: 'dispatched' },
        ],
        workers: [
          { dispatchId: 'd1', taskId: 't1', runId: 'run_merge', state: 'working', liveness: 'live', terminalState: 'active', isChatWorker: true, waitingOnHuman: 'waiting' },
          { dispatchId: 'd2', taskId: 't2', runId: 'run_merge', state: 'working', liveness: 'live', terminalState: 'active', isChatWorker: true },
        ],
        gates: [{ id: 'g_new', taskId: 't1', runId: 'run_merge', status: 'pending', question: 'Pick strategy?' }],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 0, activeWorkers: 2, pendingGates: 1 },
      }],
      totalActiveWorkers: 2,
      totalPendingGates: 1,
      tarDetected: false,
    };
    assert.equal(await ctrl.observeOrchestrationSnapshot(gateSnap), 1);
    const firstCall = host.callsOf('notifications.show')[0] as { title: string; body?: string };
    assert.ok(firstCall.title.includes('需要裁决'));
    // Second observation of the same gate + waiting state stays completely silent
    clock += 1000;
    assert.equal(await ctrl.observeOrchestrationSnapshot(gateSnap), 0);

    // Case B: Run enters failed with 2 failed workers in the same round -> 1 consolidated orchestration_failed summary
    clock += 1000;
    const failedSnap: OrchestrationSnapshotData = {
      at: clock,
      available: true,
      runs: [{
        runId: 'run_merge',
        objective: 'Refactor auth',
        tasks: [
          { id: 't1', title: '[#1] Step 1', status: 'failed' },
          { id: 't2', title: '[#2] Step 2', status: 'failed' },
        ],
        workers: [
          { dispatchId: 'd1', taskId: 't1', runId: 'run_merge', state: 'failed', liveness: 'exited', terminalState: 'reclaimable', isChatWorker: true },
          { dispatchId: 'd2', taskId: 't2', runId: 'run_merge', state: 'failed', liveness: 'exited', terminalState: 'reclaimable', isChatWorker: true },
        ],
        gates: [],
        counts: { totalTasks: 2, completedTasks: 0, failedTasks: 2, activeWorkers: 0, pendingGates: 0 },
      }],
      totalActiveWorkers: 0,
      totalPendingGates: 0,
      tarDetected: false,
    };
    assert.equal(await ctrl.observeOrchestrationSnapshot(failedSnap), 1);
    const failNotice = host.callsOf('notifications.show')[1] as { title: string; body?: string };
    assert.ok(failNotice.title.includes('存在失败任务'));
    assert.ok(failNotice.body?.includes('2 项失败'));
    assert.ok(failNotice.body?.includes('0/2 完成'));
    // Next round does NOT leak individual worker_exited notifications for d1/d2
    clock += 1000;
    assert.equal(await ctrl.observeOrchestrationSnapshot(failedSnap), 0);

    // Case C: Burst limit (3/60s) must NOT permanently drop orchestration_failed
    // We already sent 2 in this 60s window; send 1 more to saturate the 3/60s window.
    assert.equal((await ctrl.notify({ kind: 'orchestration_gate', key: 'g_fill', title: 'Fill slot 3' })).delivered, true);
    assert.equal(host.callsOf('notifications.show').length, NOTIFICATION_BURST_MAX);

    const run2FailedSnap: OrchestrationSnapshotData = {
      at: clock,
      available: true,
      runs: [{
        runId: 'run_burst_2',
        objective: 'Deploy fix',
        tasks: [{ id: 'tb1', title: '[#9] Deploy', status: 'failed' }],
        workers: [{ dispatchId: 'db1', taskId: 'tb1', runId: 'run_burst_2', state: 'failed', liveness: 'exited', terminalState: 'reclaimable', isChatWorker: true }],
        gates: [],
        counts: { totalTasks: 1, completedTasks: 0, failedTasks: 1, activeWorkers: 0, pendingGates: 0 },
      }],
      totalActiveWorkers: 0,
      totalPendingGates: 0,
      tarDetected: false,
    };
    // Suppressed by burst_limit now -> 0 delivered, NOT marked known
    assert.equal(await ctrl.observeOrchestrationSnapshot(run2FailedSnap), 0);
    assert.equal(host.callsOf('notifications.show').length, NOTIFICATION_BURST_MAX);

    // Advance past 60s burst window -> next observation retries and delivers the consolidated run failure!
    clock += 65_000;
    assert.equal(await ctrl.observeOrchestrationSnapshot(run2FailedSnap), 1);
    assert.equal(host.callsOf('notifications.show').length, NOTIFICATION_BURST_MAX + 1);
    const retryNotice = host.callsOf('notifications.show')[NOTIFICATION_BURST_MAX] as { title: string; body?: string };
    assert.ok(retryNotice.title.includes('存在失败任务'));
    assert.ok(retryNotice.body?.includes('Deploy fix'));
    assert.ok(retryNotice.body?.includes('1 项失败'));
    // Subsequent observation after successful delivery stays quiet (no duplicate worker_exited)
    clock += 1000;
    assert.equal(await ctrl.observeOrchestrationSnapshot(run2FailedSnap), 0);
  });

  test('Fix-3 O1/O4/O5: pending coordinator placeholder merges with UUID-bound run, and settled run cache avoids redundant 4-CLI polls', async () => {
    const dataDir = await makeTempDir('mpd-v03-fix3-orch-');
    const wsPath = await makeTempDir('mpd-v03-fix3-ws-');
    const coordUuid = '22222222-3333-4444-5555-666666666666';
    const chatRegistry = createChatRegistry();
    let clock = 5_000_000;
    let phase: 'before_run' | 'run_live' | 'run_settled' | 'new_run_added' = 'before_run';
    let launchedCallbacks = 0;

    const { deps, calls } = fakeCliDeps((args) => {
      if (args[0] === 'agent' && args[1] === 'launch') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { launch: { outcome: { kind: 'structured', handle: `orca_session_id:structured-agent-session-${coordUuid}` } } },
          }),
        };
      }
      if (args[0] === 'chat' && args[1] === 'rename') {
        // Simulate rename failing so binding must rely on normalized UUID / pending launch, not tab title!
        return { stdout: JSON.stringify({ ok: false, error: { code: 'rename_failed', message: 'rename failed' } }) };
      }
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [{
                orcaSessionId: coordUuid,
                kind: 'chat',
                agent: 'claude',
                state: 'working',
                worktreeId: 'ws-1',
                workspace: 'demo',
                hostId: 'local',
                title: 'Untitled Chat',
                updatedAt: clock,
              }],
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'run-list') {
        if (phase === 'before_run') {
          return { stdout: JSON.stringify({ ok: true, result: { runs: [] } }) };
        }
        if (phase === 'new_run_added') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                runs: [
                  { id: 'run_second', objective: 'Second wave' },
                  { id: 'run_real', objective: 'Ship Fix-3' },
                ],
              },
            }),
          };
        }
        return { stdout: JSON.stringify({ ok: true, result: { runs: [{ id: 'run_real', objective: 'Ship Fix-3' }] } }) };
      }
      if (args[0] === 'orchestration' && args[1] === 'run-show') {
        const idIdx = args.indexOf('--id');
        const id = idIdx >= 0 ? args[idIdx + 1] : '';
        if (id === 'run_second') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { run: { id: 'run_second', objective: 'Second wave', created_at: new Date(clock).toISOString() } },
            }),
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              run: {
                id: 'run_real',
                objective: 'Ship Fix-3',
                // Deliberately pass prefixed handle with pane suffix to verify O1 UUID normalization fallback
                coordinator_handle: `structured-agent-session-${coordUuid}:pane-99`,
                created_at: new Date(clock).toISOString(),
                updated_at: new Date(clock).toISOString(),
              },
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'task-list') {
        const runIdx = args.indexOf('--run');
        const id = runIdx >= 0 ? args[runIdx + 1] : '';
        if (id === 'run_second') {
          return { stdout: JSON.stringify({ ok: true, result: { tasks: [{ id: 't_s1', title: '[#99] Wave 2', status: 'dispatched' }] } }) };
        }
        const status = phase === 'run_live' ? 'dispatched' : 'completed';
        return { stdout: JSON.stringify({ ok: true, result: { tasks: [{ id: 't1', title: '[#37] Fix-3', status }] } }) };
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        const runIdx = args.indexOf('--run');
        const id = runIdx >= 0 ? args[runIdx + 1] : '';
        if (id === 'run_second') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                workers: [{ dispatchId: 'd_s1', taskId: 't_s1', state: 'working', liveness: 'live', terminal: 'structworker_2', terminalState: 'active' }],
              },
            }),
          };
        }
        if (phase === 'run_live') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                workers: [{ dispatchId: 'd1', taskId: 't1', state: 'working', liveness: 'live', terminal: 'structworker_1', terminalState: 'active' }],
              },
            }),
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              workers: [{ dispatchId: 'd1', taskId: 't1', state: 'succeeded', liveness: 'exited', terminal: 'structworker_1', terminalState: 'released' }],
            },
          }),
        };
      }
      if (args[0] === 'orchestration' && args[1] === 'gate-list') {
        return { stdout: JSON.stringify({ ok: true, result: { gates: [] } }) };
      }
      if (args[0] === 'agent' && args[1] === 'send') {
        return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req-o1' } }) };
      }
      return { stdout: '{"ok":true,"result":{}}' };
    });

    const ws: LocalOrcaWorkspace = { id: 'ws-1', name: 'demo', path: wsPath, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' };
    const service = createOrchestrationService({
      dataDir,
      getWorkspaces: () => [ws],
      getFocusedCwd: () => wsPath,
      chatRegistry,
      cliDeps: deps,
      now: () => clock,
      onLaunched: () => { launchedCallbacks += 1; },
    });

    assert.equal(service.hasBackgroundWatchNeed(), false);

    // 1. Launch -> records pending coordinator placeholder & wakes watcher
    const launched = await service.launch({
      cwd: wsPath,
      objective: 'Ship Fix-3',
      tickets: [{ ticketKey: '37', title: 'Background watch' }],
    });
    assert.equal(launched.ok, true);
    assert.equal(launchedCallbacks, 1);
    assert.equal(service.hasBackgroundWatchNeed(), true);

    // 2. Before run-create appears -> snapshot shows pending placeholder at runs[0]
    const snapPending = await service.snapshot();
    assert.equal(snapPending.available, true);
    assert.equal(snapPending.runs.length, 1);
    assert.ok(snapPending.runs[0]!.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX));
    assert.equal(snapPending.runs[0]!.objective, '编排领队已启动：Ship Fix-3');
    assert.equal(snapPending.runs[0]!.coordinatorChatRef, opaqueChatRefForSessionId(coordUuid));
    assert.equal(JSON.stringify(snapPending).includes(coordUuid), false, 'raw session UUID must never leak');

    // 3. Real run appears -> placeholder merges away & coordinatorChatRef binds accurately despite rename failure
    phase = 'run_live';
    const snapLive = await service.snapshot();
    assert.equal(snapLive.runs.length, 1);
    assert.equal(snapLive.runs[0]!.runId, 'run_real');
    assert.equal(snapLive.runs[0]!.coordinatorChatRef, opaqueChatRefForSessionId(coordUuid));
    assert.equal(service.hasBackgroundWatchNeed(), true);

    const steerRes = await service.steer({ runId: 'run_real', kind: 'coordinator_note', text: 'Proceed' });
    assert.equal(steerRes.ok, true);
    assert.equal(steerRes.chatRef, opaqueChatRefForSessionId(coordUuid));

    // 4. Run settles (all tasks completed, all workers exited + released) -> first poll fetches 4 CLIs & caches
    phase = 'run_settled';
    calls.length = 0;
    const snapSettled1 = await service.snapshot();
    assert.equal(snapSettled1.runs.length, 1);
    assert.equal(snapSettled1.totalActiveWorkers, 0);
    assert.equal(service.hasBackgroundWatchNeed(), false);
    const detailCalls1 = calls.filter(
      (c) => c[0] === 'orchestration' && ['run-show', 'task-list', 'worker-list', 'gate-list'].includes(c[1] ?? ''),
    );
    assert.equal(detailCalls1.length, 4, 'first settled snapshot fetches 4 detail CLIs');

    // 5. Subsequent poll skips the 4 detail CLIs for cached settled run!
    calls.length = 0;
    const snapSettled2 = await service.snapshot();
    assert.equal(snapSettled2.runs.length, 1);
    assert.equal(snapSettled2.runs[0]!.runId, 'run_real');
    const detailCalls2 = calls.filter(
      (c) => c[0] === 'orchestration' && ['run-show', 'task-list', 'worker-list', 'gate-list'].includes(c[1] ?? ''),
    );
    assert.equal(detailCalls2.length, 0, 'cached settled historical run must skip 4 redundant detail CLIs');

    // 6. New run appears in run-list -> fetches 4 CLIs ONLY for the new run, keeping settled run cached
    phase = 'new_run_added';
    calls.length = 0;
    const snapNew = await service.snapshot();
    assert.equal(snapNew.runs.length, 2);
    assert.equal(snapNew.runs[0]!.runId, 'run_second', 'active run is surfaced above settled historical run');
    const detailCallsNew = calls.filter(
      (c) => c[0] === 'orchestration' && ['run-show', 'task-list', 'worker-list', 'gate-list'].includes(c[1] ?? ''),
    );
    assert.equal(detailCallsNew.length, 4, 'only the newly appeared run triggers 4 detail CLIs');
    assert.ok(detailCallsNew.every((c) => c.includes('run_second')));

    // 7. Explicit forceRefresh re-fetches even settled cached runs
    calls.length = 0;
    await service.snapshot({ forceRefresh: true });
    const detailCallsForce = calls.filter(
      (c) => c[0] === 'orchestration' && ['run-show', 'task-list', 'worker-list', 'gate-list'].includes(c[1] ?? ''),
    );
    assert.equal(detailCallsForce.length, 8, 'forceRefresh re-fetches all runs including settled cache');

    // 8. Expired pending placeholder drops after 15 min TTL
    phase = 'before_run';
    await service.launch({
      cwd: wsPath,
      objective: 'Stale launch',
      tickets: [{ ticketKey: '38', title: 'Expiring launch' }],
    });
    const snapStalePending = await service.snapshot();
    assert.equal(snapStalePending.runs.length, 1);
    assert.ok(snapStalePending.runs[0]!.runId.startsWith(PENDING_COORDINATOR_RUN_PREFIX));
    assert.equal(service.hasBackgroundWatchNeed(), true);
    clock += PENDING_COORDINATOR_TTL_MS + 1000;
    assert.equal(service.hasBackgroundWatchNeed(), false);
    const snapExpired = await service.snapshot();
    assert.equal(snapExpired.runs.length, 0);
  });

  test('Fix-3 N1: background orchestration watcher wakes on launch, delivers notifications, auto-sleeps after 2 idle ticks, and cleans up on dispose', async () => {
    let enabled = true;
    let watchNeed = false;
    let snapshotCount = 0;
    const snapshots: OrchestrationSnapshotData[] = [
      // Tick 1: active run
      {
        at: 1,
        available: true,
        runs: [],
        totalActiveWorkers: 1,
        totalPendingGates: 0,
        tarDetected: false,
      },
      // Tick 2: run just finished (idle #1)
      {
        at: 2,
        available: true,
        runs: [],
        totalActiveWorkers: 0,
        totalPendingGates: 0,
        tarDetected: false,
      },
      // Tick 3: still idle (idle #2 -> auto-sleep!)
      {
        at: 3,
        available: true,
        runs: [],
        totalActiveWorkers: 0,
        totalPendingGates: 0,
        tarDetected: false,
      },
    ];

    const watcher = createOrchestrationBackgroundWatcher({
      intervalMs: 25,
      idleSleepLimit: 2,
      isEnabled: () => enabled,
      orchestration: {
        hasBackgroundWatchNeed: () => watchNeed,
        snapshot: async () => {
          const next = snapshots[Math.min(snapshotCount, snapshots.length - 1)]!;
          snapshotCount += 1;
          watchNeed = next.totalActiveWorkers > 0 || next.totalPendingGates > 0;
          return next;
        },
      },
    });

    try {
      // probeOnce when nothing active -> stays asleep without starting interval
      watchNeed = false;
      const idleProbe = createOrchestrationBackgroundWatcher({
        intervalMs: 25,
        isEnabled: () => true,
        orchestration: {
          hasBackgroundWatchNeed: () => false,
          snapshot: async () => ({ at: 0, available: true, runs: [], totalActiveWorkers: 0, totalPendingGates: 0, tarDetected: false }),
        },
      });
      await idleProbe.probeOnce();
      assert.equal(idleProbe.isWatching(), false, 'idle probeOnce must not start background timer');
      idleProbe.dispose();

      // Wake when launch happens -> starts watching
      watchNeed = true;
      watcher.wake();
      assert.equal(watcher.isWatching(), true, 'wake() starts background watcher when watch is needed');

      // Wait until auto-sleep triggers after active -> idle #1 -> idle #2
      const deadline = Date.now() + 2000;
      while (watcher.isWatching() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      assert.equal(watcher.isWatching(), false, 'watcher must auto-sleep after 2 consecutive idle observations');
      assert.equal(snapshotCount, 3, 'should poll active (1) + idle #1 (2) + idle #2 (3) then stop');

      // Confirm no extra polling happens after sleeping
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(snapshotCount, 3, 'sleeping watcher must not burn CLI calls');

      // Wake again and verify notificationsEnabled=false stops polling immediately
      watchNeed = true;
      enabled = false;
      watcher.wake();
      assert.equal(watcher.isWatching(), false, 'wake() must not start timer when notifications are disabled');

      // Wake with enabled=true, then dispose() immediately clears timer
      enabled = true;
      watchNeed = true;
      watcher.wake();
      assert.equal(watcher.isWatching(), true);
      watcher.dispose();
      assert.equal(watcher.isWatching(), false, 'dispose() must immediately clear background interval');
    } finally {
      watcher.dispose();
    }
  });

  test('AG-05: planOrchestrationWaves and buildOrchestrationBriefMarkdown preserve optional per-ticket Worker Agent', () => {
    const plan = planOrchestrationWaves([
      { ticketKey: '#60', title: 'Panel Agent switching', agent: 'antigravity' },
      { ticketKey: '#61', title: 'Panel skills readiness', deps: ['#60'], agent: '  ' },
      { ticketKey: '#62', title: 'Verify & audit', deps: ['#61'], agent: 'dsh' },
    ]);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(
      plan.normalized.map((n) => [n.ticketKey, n.agent]),
      [
        ['60', 'antigravity'],
        ['61', undefined],
        ['62', 'dsh'],
      ],
    );
    const md = buildOrchestrationBriefMarkdown({
      objective: 'Ship #58',
      workspacePath: '/tmp/repo',
      worktreeMode: 'new-child',
      agent: 'claude',
      waves: plan.waves,
      tickets: plan.normalized,
    });
    assert.ok(md.includes('[#60] Panel Agent switching** · 指定 Worker Agent：`antigravity`'));
    assert.equal(md.includes('[#61] Panel skills readiness** · 指定 Worker Agent'), false);
    assert.ok(md.includes('[#62] Verify & audit** · 指定 Worker Agent：`dsh`'));
    assert.ok(md.includes('--agent <指定值>'));
  });

  test('FS-20 / FS-22 / FS-08: orchestration.getCachedSnapshot(), coordinatorWorkspaceId, onSnapshotChanged & watcher.stop()', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-orch-cache-'));
    try {
      const chatRegistry = createChatRegistry();
      const wsPath = path.join(tmpDir, 'repo');
      await fs.mkdir(wsPath, { recursive: true });
      const coordUuid = '88888888-4444-4444-8444-888888888888';
      let snapshotChangeCount = 0;

      const { deps: cliDeps } = fakeCliDeps((args) => {
        if (args[0] === 'agent' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                agents: [
                  {
                    kind: 'chat',
                    orcaSessionId: coordUuid,
                    title: '编排: Flow-1',
                    agent: 'claude',
                    state: 'working',
                    worktreeId: 'ws-coord-1',
                    workspace: 'repo',
                    hostId: 'local',
                    updatedAt: Date.now(),
                  },
                ],
              },
            }),
          };
        }
        if (args[0] === 'orchestration' && args[1] === 'run-list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { runs: [{ id: 'run_cache', objective: 'Flow-1', updated_at: '2026-12-19T12:00:00Z' }] },
            }),
          };
        }
        if (args[0] === 'orchestration' && args[1] === 'run-show') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                run: { id: 'run_cache', objective: 'Flow-1', coordinator_handle: `orca_session_id:${coordUuid}` },
              },
            }),
          };
        }
        if (args[0] === 'orchestration' && args[1] === 'task-list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { tasks: [{ id: 't1', title: '[#84] Flow-1', status: 'in_progress' }] },
            }),
          };
        }
        if (args[0] === 'orchestration' && args[1] === 'worker-list') {
          return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }) };
        }
        if (args[0] === 'orchestration' && args[1] === 'gate-list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { gates: [{ id: 'g1', taskId: 't1', status: 'pending', question: 'Ship?' }] },
            }),
          };
        }
        return { stdout: JSON.stringify({ ok: true, result: {} }) };
      });

      const service = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [{ id: 'ws-coord-1', name: 'repo', path: wsPath, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
        getFocusedCwd: () => wsPath,
        chatRegistry,
        cliDeps,
        onSnapshotChanged: () => {
          snapshotChangeCount += 1;
        },
      });

      assert.equal(service.getCachedSnapshot(), null, 'before first poll cached snapshot is null');
      const snap = await service.snapshot();
      assert.equal(service.getCachedSnapshot(), snap, 'getCachedSnapshot returns latest snapshot without extra CLI calls');
      assert.equal(snap.runs[0]?.coordinatorWorkspaceId, 'ws-coord-1');
      assert.equal(snapshotChangeCount, 1);

      // Watcher stop() pauses cleanly and allows wake() later
      const watcher = createOrchestrationBackgroundWatcher({
        intervalMs: 100,
        isEnabled: () => true,
        orchestration: {
          hasBackgroundWatchNeed: () => true,
          snapshot: async () => snap,
        },
      });
      watcher.wake();
      assert.equal(watcher.isWatching(), true);
      watcher.stop();
      assert.equal(watcher.isWatching(), false);
      watcher.wake();
      assert.equal(watcher.isWatching(), true);
      watcher.dispose();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
