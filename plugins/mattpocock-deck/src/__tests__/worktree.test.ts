import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, describe, hostError, mockHost, mountWorker, test } from 'orca/testing';
import type { MockHost, TestWorker } from 'orca/testing';
import type {
  DeliverSendResult,
  DeliverTargetsData,
  LocalOrcaWorkspace,
  WorkRouteSnapshotData,
  WorktreeCreateResult,
  WorktreeOpenResult,
} from '../orca-types.ts';
import { executeDelivery, resolveDeliveryTargets } from '../delivery.ts';
import type { DeliveryHost, DeliveryOptions } from '../delivery.ts';
import {
  TICKET_WORKTREE_RE,
  buildTicketWorktreeName,
  buildTicketWorktreeSlug,
  createTicketWorktree,
  extractTicketKeyFromWorktree,
  inspectProjectWorktrees,
  normalizeTicketWorktreeNumber,
  openTicketWorktree,
  validateBaseBranch,
} from '../worktree.ts';
import type { ExecFileRunner, SendTerminalPromptDeps } from '../orca-cli.ts';
import * as workerMod from '../worker.ts';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ISOLATION_ENV_KEYS: readonly string[] = ['ORCA_MPD_DATA_DIR', 'ORCA_MPD_REAL_HOME', 'ORCA_MPD_DISABLE_OS_OPEN'];

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function makeTempDir(tag: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `mpd-wt-${tag}-`));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function isolateEnv(dataDir: string, realHome: string): void {
  const saved = new Map<string, string | undefined>(ISOLATION_ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.ORCA_MPD_DATA_DIR = dataDir;
  process.env.ORCA_MPD_REAL_HOME = realHome;
  process.env.ORCA_MPD_DISABLE_OS_OPEN = '1';
  cleanups.push(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function fakeHost(
  methods: readonly string[],
  handler?: (method: string, params: unknown) => unknown,
  grantedCapabilities?: readonly string[],
): DeliveryHost & { calls: Array<{ method: string; params: unknown }> } {
  const offered = new Set(methods);
  const calls: Array<{ method: string; params: unknown }> = [];
  return {
    calls,
    ...(grantedCapabilities ? { grantedCapabilities } : {}),
    host: {
      has: (method: string) => offered.has(method),
      call: async (method: string, params?: unknown) => {
        calls.push({ method, params });
        return handler ? await handler(method, params) : {};
      },
    } as DeliveryHost['host'],
  };
}

function gitWorkspace(overrides: Partial<LocalOrcaWorkspace> = {}): LocalOrcaWorkspace {
  return {
    id: 'identity:ws-main',
    name: 'main-repo',
    path: '/tmp/repo-main',
    branch: 'main',
    kind: 'worktree',
    projectId: 'proj-git-1',
    hostId: 'local',
    ...overrides,
  };
}

describe('Ticket Worktree: manifest capabilities (Spec §3.2)', () => {
  test('orca-plugin.json declares exact v0.3 8 capabilities including workspace:create and notifications:show', () => {
    const manifest = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
      version: string;
      capabilities: Array<{ kind: string }>;
    };
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [
        'workspace:read',
        'workspace:write',
        'workspace:create',
        'agent:read',
        'agent:launch',
        'terminal:send',
        'settings:own',
        'notifications:show',
      ],
    );
    assert.equal(manifest.version, '0.3.0');
  });
});

describe('Ticket Worktree: deterministic naming, regex (M6) & baseBranch validation (§4.10)', () => {
  test('numeric & local Markdown keys normalize cleanly and kill M6', () => {
    assert.equal(normalizeTicketWorktreeNumber('#0042'), '42');
    assert.equal(normalizeTicketWorktreeNumber(7), '7');
    assert.equal(normalizeTicketWorktreeNumber('md-04'), 'md04');
    assert.equal(normalizeTicketWorktreeNumber('#FEAT_09-extra-long-key'), 'feat09extral');

    const numericName = buildTicketWorktreeName({ ticketKey: '#0042', title: 'Add Login Flow!' });
    assert.equal(numericName, 'ticket-42-add-login-flow');
    assert.ok(numericName.length <= 40);
    assert.equal(extractTicketKeyFromWorktree(numericName, null), '42');

    // M6: local Markdown non-numeric key strips hyphens so regex ^ticket-([a-z0-9]{1,12})- hits cleanly.
    const mdName = buildTicketWorktreeName({ ticketKey: 'md-04', title: 'Auth Flow' });
    assert.equal(mdName, 'ticket-md04-auth-flow');
    assert.ok(TICKET_WORKTREE_RE.test(mdName));
    assert.equal(extractTicketKeyFromWorktree(mdName, null), 'md04');
    // Also matches via branch when workspace display name does not match
    assert.equal(extractTicketKeyFromWorktree('custom-label', 'ticket-md04-auth-flow'), 'md04');
  });

  test('pure Chinese title falls back to first 6 hex chars of UTF-8 SHA-256', () => {
    const title = '修复登录页面崩溃问题';
    const expectedHash = crypto.createHash('sha256').update(title, 'utf8').digest('hex').slice(0, 6);
    const name = buildTicketWorktreeName({ ticketKey: 6, title });
    assert.equal(name, `ticket-6-${expectedHash}`);
    assert.ok(TICKET_WORKTREE_RE.test(name));
    assert.ok(name.length <= 40);
  });

  test('NFD diacritics, truncation <= 24 / total <= 40, and forbid trailing -c\\d+ in base slug', () => {
    assert.equal(buildTicketWorktreeSlug('Café résumé naïve'), 'cafe-resume-naive');
    assert.equal(buildTicketWorktreeSlug('Fix build-c2'), 'fix-build');
    assert.equal(buildTicketWorktreeSlug('Patch issue-c99-c2'), 'patch-issue');

    const longTitle = 'implement-super-comprehensive-distributed-transaction-coordinator-engine';
    const maxNum = 'abcdefgh1234'; // 12 chars -> prefix is 20 chars -> max slug is 20 chars
    const longName = buildTicketWorktreeName({ ticketKey: maxNum, title: longTitle });
    assert.ok(longName.length <= 40, `expected <=40, got ${longName.length}: ${longName}`);
    assert.ok(!longName.startsWith('-'));
    assert.ok(!/\s/.test(longName));
    assert.ok(TICKET_WORKTREE_RE.test(longName));

    // Short ticket number allows up to 24-char slug
    const slug24 = buildTicketWorktreeSlug(longTitle);
    assert.ok(slug24.length <= 24, `expected <=24, got ${slug24.length}: ${slug24}`);
  });

  test('copy suffix -c2 / -c3 skips existing names/branches and keeps total length <= 40', () => {
    const base = buildTicketWorktreeName({ ticketKey: 19, title: 'Ticket Worktree Parallel Flow' });
    const c2 = buildTicketWorktreeName({
      ticketKey: 19,
      title: 'Ticket Worktree Parallel Flow',
      createCopy: true,
      existingNames: [base],
    });
    assert.ok(c2.endsWith('-c2'), `expected -c2, got ${c2}`);
    assert.ok(c2.length <= 40);

    const c3 = buildTicketWorktreeName({
      ticketKey: 19,
      title: 'Ticket Worktree Parallel Flow',
      createCopy: true,
      existingNames: [base, c2],
    });
    assert.ok(c3.endsWith('-c3'), `expected -c3, got ${c3}`);
    assert.ok(c3.length <= 40);
  });

  test('baseBranch validation omits blank, accepts valid refs, and rejects leading "-" or whitespace', () => {
    assert.deepEqual(validateBaseBranch(undefined), { ok: true, value: undefined });
    assert.deepEqual(validateBaseBranch('   '), { ok: true, value: undefined });
    assert.deepEqual(validateBaseBranch('main'), { ok: true, value: 'main' });
    assert.deepEqual(validateBaseBranch('release/v0.2'), { ok: true, value: 'release/v0.2' });

    assert.equal(validateBaseBranch('-main').ok, false);
    assert.equal(validateBaseBranch('--orphan').ok, false);
    assert.equal(validateBaseBranch('feat branch').ok, false);
    assert.equal(validateBaseBranch('feat\tbranch').ok, false);
  });
});

describe('Ticket Worktree: host call contract, existing jump, setup alertdialog & orphan recovery', () => {
  test('workspace.create receives exact params, omits blank baseBranch, respects autoFocus, and makes ZERO redundant focus/open calls when open:true', async () => {
    const main = gitWorkspace();
    const host = fakeHost(
      ['workspace.create', 'workspace.open', 'terminal.focus', 'workspace.list'],
      (method) => {
        if (method === 'workspace.create') return { workspaceId: 'identity:wt-42', terminalId: 'term-wt-42' };
        return {};
      },
    );

    const res = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '42', title: 'Add OAuth', prompt: 'Implement #42', agent: 'claude' },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true, dispatchAutoFocus: true },
    );

    assert.equal(res.ok, true);
    assert.equal(res.status, 'created');
    assert.equal(res.workspaceId, 'identity:wt-42');
    assert.equal(res.terminalId, 'term-wt-42');
    assert.equal(res.name, 'ticket-42-add-oauth');
    assert.equal(res.focused, true);

    assert.deepEqual(host.calls, [
      {
        method: 'workspace.create',
        params: {
          projectId: 'proj-git-1',
          name: 'ticket-42-add-oauth',
          agent: 'claude',
          prompt: 'Implement #42',
          open: true,
        },
      },
    ]);
    assert.equal(Object.hasOwn(host.calls[0]!.params as Record<string, unknown>, 'baseBranch'), false);
    assert.equal(Object.hasOwn(host.calls[0]!.params as Record<string, unknown>, 'setup'), false);

    // Now test explicit baseBranch & autoFocus: false
    host.calls.length = 0;
    const res2 = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '43', title: 'Custom Base', prompt: 'Go', baseBranch: 'develop', autoFocus: false },
      { workspaces: [main], defaultAgent: 'codex', defaultMode: 'launch', defaultAutoEnter: true, dispatchAutoFocus: true },
    );
    assert.equal(res2.ok, true);
    assert.equal(res2.focused, false);
    assert.deepEqual(host.calls, [
      {
        method: 'workspace.create',
        params: {
          projectId: 'proj-git-1',
          name: 'ticket-43-custom-base',
          baseBranch: 'develop',
          agent: 'codex',
          prompt: 'Go',
          open: false,
        },
      },
    ]);
  });

  test('overflow prompt > 4,096 chars writes 0600 file under <dataDir>/prompts and sends short guidance', async () => {
    const dataDir = await makeTempDir('overflow');
    const main = gitWorkspace();
    const host = fakeHost(['workspace.create'], () => ({ workspaceId: 'identity:wt-50', terminalId: 'term-50' }));
    const bigPrompt = 'X'.repeat(5_000);

    const res = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '50', title: 'Big Prompt', prompt: bigPrompt },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true, dataDir },
    );
    assert.equal(res.ok, true);
    assert.ok(res.promptFile && res.promptFile.startsWith(path.join(dataDir, 'prompts')));
    const stat = await fs.stat(res.promptFile!);
    assert.equal(stat.mode & 0o777, 0o600);
    const sentParams = host.calls[0]!.params as { prompt: string };
    assert.ok(sentParams.prompt.length < 200);
    assert.ok(sentParams.prompt.includes(res.promptFile!));
  });

  test('existing same-ticket worktree jumps via workspace.open + terminal.focus with ZERO workspace.create calls; createCopy:true creates -c2', async () => {
    const main = gitWorkspace();
    const existingWt = gitWorkspace({
      id: 'identity:wt-42',
      name: 'ticket-42-auth-flow',
      branch: 'ticket-42-auth-flow',
      path: '/tmp/repo-wt-42',
    });
    const host = fakeHost(
      ['workspace.create', 'workspace.open', 'terminal.focus', 'agents.list', 'terminal.list'],
      (method) => {
        if (method === 'workspace.open') return { opened: true };
        if (method === 'agents.list') return { agents: [{ terminalId: 'term-live-42', state: 'waiting' }] };
        if (method === 'terminal.list') return { terminals: [{ id: 'term-live-42', title: 'claude' }], truncated: false };
        if (method === 'terminal.focus') return { focused: true };
        if (method === 'workspace.create') return { workspaceId: 'identity:wt-42-c2', terminalId: 'term-c2' };
        return {};
      },
    );

    const jumped = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '42', title: 'Auth Flow', prompt: 'Continue #42' },
      { workspaces: [main, existingWt], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(jumped.ok, true);
    assert.equal(jumped.status, 'jumped_existing');
    assert.equal(jumped.jumpedExisting, true);
    assert.equal(jumped.workspaceId, 'identity:wt-42');
    assert.equal(jumped.terminalId, 'term-live-42');
    assert.equal(jumped.focused, true);
    assert.equal(host.calls.filter((c) => c.method === 'workspace.create').length, 0);
    assert.ok(host.calls.some((c) => c.method === 'workspace.open'));
    assert.ok(host.calls.some((c) => c.method === 'terminal.focus'));

    // createCopy: true creates -c2 skipping existing base name
    host.calls.length = 0;
    const copy = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '42', title: 'Auth Flow', prompt: 'Parallel try', createCopy: true },
      { workspaces: [main, existingWt], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(copy.ok, true);
    assert.equal(copy.status, 'created');
    assert.equal(copy.name, 'ticket-42-auth-flow-c2');
    assert.equal(host.calls.filter((c) => c.method === 'workspace.create').length, 1);
  });

  test('existing worktree with no live terminal launches T1 agent.launch + terminal.focus when prompt is provided', async () => {
    const main = gitWorkspace();
    const existingWt = gitWorkspace({
      id: 'identity:wt-77',
      name: 'ticket-77-retry',
      branch: 'ticket-77-retry',
      path: '/tmp/repo-wt-77',
    });
    const host = fakeHost(
      ['workspace.open', 'agents.list', 'terminal.list', 'agent.launch', 'terminal.focus'],
      (method) => {
        if (method === 'workspace.open') return { opened: true };
        if (method === 'agents.list') return { agents: [] };
        if (method === 'terminal.list') return { terminals: [], truncated: false };
        if (method === 'agent.launch') return { terminalId: 'term-t1-77' };
        if (method === 'terminal.focus') return { focused: true };
        return {};
      },
    );

    const res = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '77', title: 'Retry', prompt: 'Start work on #77' },
      { workspaces: [main, existingWt], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(res.ok, true);
    assert.equal(res.status, 'jumped_existing');
    assert.equal(res.terminalId, 'term-t1-77');
    assert.equal(res.focused, true);
    assert.deepEqual(host.calls.map((c) => c.method), ['workspace.open', 'terminal.list', 'agents.list', 'agent.launch', 'terminal.focus']);
  });

  test('unresolved setup script returns setupDecisionNeeded without silently passing setup:skip; explicit retry passes setup:skip', async () => {
    const main = gitWorkspace();
    const host = fakeHost(['workspace.create'], (_method, params) => {
      const p = params as { setup?: string };
      if (p.setup !== 'skip') {
        throw Object.assign(new Error("this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"), {
          code: 'action_failed',
        });
      }
      return { workspaceId: 'identity:wt-setup-ok', terminalId: 'term-setup-ok' };
    });

    const first = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '15', title: 'Setup Gate', prompt: 'Run #15' },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(first.ok, false);
    assert.equal(first.status, 'setup_decision_needed');
    assert.equal(first.setupDecisionNeeded, true);
    assert.equal(host.calls.length, 1);
    assert.equal(Object.hasOwn(host.calls[0]!.params as Record<string, unknown>, 'setup'), false);

    // Explicit user-confirmed retry with setup: 'skip'
    const retry = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '15', title: 'Setup Gate', prompt: 'Run #15', setup: 'skip' },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(retry.ok, true);
    assert.equal(retry.status, 'created');
    assert.equal(retry.workspaceId, 'identity:wt-setup-ok');
    assert.equal((host.calls[1]!.params as { setup?: string }).setup, 'skip');
  });

  test('orphan partial-success returns orphanWorkspaceId, refreshes workspace.list, and openTicketWorktree opens it', async () => {
    const main = gitWorkspace();
    let refreshed = false;
    const host = fakeHost(['workspace.create', 'workspace.list', 'workspace.open', 'terminal.list', 'agents.list'], (method) => {
      if (method === 'workspace.create') {
        throw Object.assign(new Error('agent launch failed after creating workspace identity:wt-orphan-99'), {
          code: 'action_failed',
        });
      }
      if (method === 'workspace.list') {
        refreshed = true;
        return { workspaces: [main, gitWorkspace({ id: 'identity:wt-orphan-99', name: 'ticket-99-orphan', branch: 'ticket-99-orphan' })], truncated: false };
      }
      if (method === 'workspace.open') return { opened: true };
      if (method === 'terminal.list') return { terminals: [], truncated: false };
      if (method === 'agents.list') return { agents: [] };
      return {};
    });

    const res = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '99', title: 'Orphan Case', prompt: 'Go' },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 'orphan_worktree');
    assert.equal(res.orphanWorkspaceId, 'identity:wt-orphan-99');
    assert.equal(refreshed, true);

    const opened = await openTicketWorktree(
      host,
      { workspaceId: res.orphanWorkspaceId! },
      { workspaces: [main], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.status, 'opened');
    assert.ok(host.calls.some((c) => c.method === 'workspace.open' && (c.params as { workspaceId: string }).workspaceId === 'identity:wt-orphan-99'));
  });

  test('soft concurrency warnings at N >= 4 and N >= 8 NEVER block creation; non-Git folder refuses cleanly', async () => {
    const main = gitWorkspace();
    const makeWts = (n: number): LocalOrcaWorkspace[] => [
      main,
      ...Array.from({ length: n }, (_, i) =>
        gitWorkspace({
          id: `identity:wt-${i + 1}`,
          name: `ticket-${i + 1}-task`,
          branch: `ticket-${i + 1}-task`,
          path: `/tmp/wt-${i + 1}`,
        }),
      ),
    ];

    const host = fakeHost(['workspace.create'], () => ({ workspaceId: 'identity:wt-new', terminalId: 'term-new' }));

    // Existing 3 + new 1 = 4 -> 'warn', still succeeds!
    const at4 = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '40', title: 'Fourth', prompt: 'Run' },
      { workspaces: makeWts(3), defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(at4.ok, true);
    assert.equal(at4.concurrentWorktrees, 4);
    assert.equal(at4.concurrencyLevel, 'warn');
    assert.ok(at4.concurrencyWarning?.includes('当前已有 4 个 Ticket Worktree 在办'));

    // Existing 7 + new 1 = 8 -> 'high', still succeeds!
    const at8 = await createTicketWorktree(
      host,
      { cwd: main.path, ticketKey: '80', title: 'Eighth', prompt: 'Run' },
      { workspaces: makeWts(7), defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(at8.ok, true);
    assert.equal(at8.concurrentWorktrees, 8);
    assert.equal(at8.concurrencyLevel, 'high');
    assert.ok(at8.concurrencyWarning?.includes('并行工作树较多（8 个）'));

    // Non-Git folder refuses cleanly with ZERO workspace.create calls
    host.calls.length = 0;
    const folderWs: LocalOrcaWorkspace = {
      id: 'identity:folder-1',
      name: 'plain-folder',
      path: '/tmp/plain-folder',
      branch: null,
      kind: 'folder',
      projectId: null,
      hostId: 'local',
    };
    const nonGit = await createTicketWorktree(
      host,
      { cwd: folderWs.path, ticketKey: '10', title: 'No Git', prompt: 'Run' },
      { workspaces: [folderWs], defaultAgent: 'claude', defaultMode: 'launch', defaultAutoEnter: true },
    );
    assert.equal(nonGit.ok, false);
    assert.equal(nonGit.status, 'non_git');
    assert.ok(nonGit.message?.includes('仅 Git 仓库支持 Ticket Worktree'));
    assert.equal(host.calls.length, 0);

    // DTR Step 2: defaultDeliveryMode 'ticket-worktree' degrades to T1 on non-Git folder or skill without ticketKey
    const t1Host = fakeHost(['agent.launch', 'terminal.focus'], (m) => (m === 'agent.launch' ? { terminalId: 'term-t1' } : { focused: true }));
    const degraded = await executeDelivery(
      t1Host,
      { strategy: 'quick', cwd: folderWs.path, ticketKey: '10', text: 'Work on #10' },
      { workspaces: [folderWs], defaultAgent: 'claude', defaultMode: 'launch', deliveryMode: 'ticket-worktree', defaultAutoEnter: true, verifyT1: false },
    );
    assert.equal(degraded.ok, true);
    assert.equal(degraded.transport, 'T1');
    assert.equal(t1Host.calls[0]?.method, 'agent.launch');
  });
});

describe('Ticket Worktree: mounted worker RPCs (deck.worktree.create / open) & WorkRoute lifecycle', () => {
  test('deck.deliver.targets metadata, deck.worktree.create/open RPCs, WorkRoute ledger & worktree-only -> worktree-deleted lifecycle', async () => {
    const tmp = await makeTempDir('worker');
    const dataDir = path.join(tmp, 'data');
    const realHome = path.join(tmp, 'home');
    const wsMain = path.join(tmp, 'repo-main');
    const wsMd04 = path.join(tmp, 'repo-md04');
    const wsNew = path.join(tmp, 'repo-new');
    await Promise.all([
      fs.mkdir(dataDir, { recursive: true }),
      fs.mkdir(realHome, { recursive: true }),
      fs.mkdir(wsMain, { recursive: true }),
      fs.mkdir(wsMd04, { recursive: true }),
      fs.mkdir(wsNew, { recursive: true }),
    ]);
    isolateEnv(dataDir, realHome);

    let hostWorkspaces: Array<{
      id: string;
      kind: 'worktree' | 'folder';
      name: string;
      projectId: string | null;
      path: string;
      branch: string | null;
      hostId: string;
    }> = [
      { id: 'identity:ws-main', kind: 'worktree', name: 'main', projectId: 'proj-e', path: wsMain, branch: 'main', hostId: 'local' },
      { id: 'identity:ws-md04', kind: 'worktree', name: 'ticket-md04-auth-flow', projectId: 'proj-e', path: wsMd04, branch: 'ticket-md04-auth-flow', hostId: 'local' },
    ];

    const host: MockHost = mockHost({
      settings: { defaultAgent: 'claude', defaultDeliveryMode: 'auto', dispatchAutoFocus: true },
      results: {
        'workspace.readContext': () => ({ workspaceId: 'identity:ws-main', branch: 'main', displayName: 'main', terminals: [] }),
        'workspace.list': () => ({ workspaces: hostWorkspaces, truncated: false }),
        'terminal.list': () => ({ terminals: [], truncated: false }),
        'agents.list': () => ({ agents: [] }),
        'workspace.create': (params: unknown) => {
          const p = params as { name?: string };
          const created = {
            id: 'identity:ws-91',
            kind: 'worktree' as const,
            name: p.name ?? 'ticket-91-demo',
            projectId: 'proj-e',
            path: wsNew,
            branch: p.name ?? 'ticket-91-demo',
            hostId: 'local',
          };
          hostWorkspaces = [...hostWorkspaces, created];
          return { workspaceId: created.id, terminalId: 'term-wt-91' };
        },
        'workspace.open': () => ({ opened: true }),
        'terminal.focus': () => ({ focused: true }),
        'statusBar.update': { ok: true },
      },
    });

    const worker: TestWorker = await mountWorker(workerMod, { host });
    cleanups.push(() => worker.deactivate());

    // 1. deck.deliver.targets exposes Git worktree metadata including md04
    const targets = (await worker.request('deck.deliver.targets', { cwd: wsMain })) as DeliverTargetsData;
    assert.equal(targets.isGitProject, true);
    assert.equal(targets.projectId, 'proj-e');
    assert.equal(targets.concurrentWorktrees, 1);
    assert.equal(targets.worktreesByTicket?.md04?.workspaceId, 'identity:ws-md04');

    // 2. WorkRoute shows md04 as worktree-only BEFORE any MCP write!
    const wrBefore = (await worker.request('deck.workroute.snapshot', { cwd: wsMain, reconcile: true })) as WorkRouteSnapshotData;
    const md04Before = wrBefore.tickets.find((t) => t.ticketKey === 'md04');
    assert.ok(md04Before, 'md04 must appear in WorkRoute via worktree naming');
    assert.equal(md04Before?.presence, 'worktree-only');
    assert.equal(wrBefore.concurrentWorktrees, 1);

    // 3. deck.worktree.create creates #91 and records action:'worktree' in ledger + updates targets
    const created = (await worker.request('deck.worktree.create', {
      cwd: wsMain,
      ticketKey: '91',
      title: 'Parallel Worker',
      prompt: 'Implement #91',
    })) as WorktreeCreateResult;
    assert.equal(created.ok, true);
    assert.equal(created.status, 'created');
    assert.equal(created.workspaceId, 'identity:ws-91');
    assert.equal(created.name, 'ticket-91-parallel-worker');
    assert.equal(created.concurrentWorktrees, 2);
    assert.equal(host.callsOf('workspace.create').length, 1);
    // open:true -> zero redundant workspace.open / terminal.focus
    assert.equal(host.callsOf('workspace.open').length, 0);
    assert.equal(host.callsOf('terminal.focus').length, 0);

    // 4. deck.worktree.open opens an existing worktree cleanly
    const opened = (await worker.request('deck.worktree.open', {
      workspaceId: 'identity:ws-91',
    })) as WorktreeOpenResult;
    assert.equal(opened.ok, true);
    assert.equal(host.callsOf('workspace.open').length, 1);

    // 5. Removing md04 worktree flips WorkRoute row to stale + worktree-deleted!
    hostWorkspaces = hostWorkspaces.filter((w) => w.id !== 'identity:ws-md04');
    worker.emit('workspace.removed', { workspaceId: 'identity:ws-md04', workspaceListId: 'identity:ws-md04', kind: 'worktree', path: wsMd04 } as never);
    const wrAfter = (await worker.request('deck.workroute.snapshot', { cwd: wsMain, reconcile: true })) as WorkRouteSnapshotData;
    const md04After = wrAfter.tickets.find((t) => t.ticketKey === 'md04');
    assert.equal(md04After?.state, 'stale');
    assert.equal(md04After?.presence, 'worktree-deleted');
    assert.equal(host.refusals.length, 0);
    assert.equal(worker.refusals.length, 0);
  });

  test('deck.deliver.send with strategy:"ticket-worktree" routes through T2 and surfaces setupDecisionNeeded', async () => {
    const tmp = await makeTempDir('deliver-t2');
    const dataDir = path.join(tmp, 'data');
    const realHome = path.join(tmp, 'home');
    const wsMain = path.join(tmp, 'repo-main');
    await Promise.all([
      fs.mkdir(dataDir, { recursive: true }),
      fs.mkdir(realHome, { recursive: true }),
      fs.mkdir(wsMain, { recursive: true }),
    ]);
    isolateEnv(dataDir, realHome);

    const host: MockHost = mockHost({
      results: {
        'workspace.readContext': () => ({ workspaceId: 'identity:ws-main', branch: 'main', displayName: 'main', terminals: [] }),
        'workspace.list': () => ({
          workspaces: [{ id: 'identity:ws-main', kind: 'worktree', name: 'main', projectId: 'proj-t2', path: wsMain, branch: 'main', hostId: 'local' }],
          truncated: false,
        }),
        'terminal.list': () => ({ terminals: [], truncated: false }),
        'agents.list': () => ({ agents: [] }),
        'workspace.create': (params: unknown) => {
          const p = params as { setup?: string };
          if (p.setup !== 'skip') {
            throw hostError('action_failed', "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca");
          }
          return { workspaceId: 'identity:ws-t2', terminalId: 'term-t2' };
        },
        'statusBar.update': { ok: true },
      },
    });

    const worker: TestWorker = await mountWorker(workerMod, { host });
    cleanups.push(() => worker.deactivate());

    const first = (await worker.request('deck.deliver.send', {
      strategy: 'ticket-worktree',
      cwd: wsMain,
      ticketKey: '19',
      title: 'T2 Flow',
      text: 'Work on #19',
    })) as DeliverSendResult;
    assert.equal(first.ok, false);
    assert.equal(first.status, 'setup_decision_needed');
    assert.equal(first.setupDecisionNeeded, true);

    const second = (await worker.request('deck.deliver.send', {
      strategy: 'ticket-worktree',
      cwd: wsMain,
      ticketKey: '19',
      title: 'T2 Flow',
      text: 'Work on #19',
      setup: 'skip',
    })) as DeliverSendResult;
    assert.equal(second.ok, true);
    assert.equal(second.transport, 'T2');
    assert.equal(second.workspaceId, 'identity:ws-t2');
    assert.equal(second.worktreeName, 'ticket-19-t2-flow');
  });
});

describe('Fix-2: Ticket Worktree F2 --reference forwarding & F4 remote workspace guard', () => {
  test('F2: passes --reference for remote http(s) issueUrl and omits --reference for local Markdown tickets', async () => {
    const wsMain = await makeTempDir('f2-ref');
    const cliCalls: string[][] = [];
    const execFile: ExecFileRunner = async (_file, args) => {
      cliCalls.push([...args]);
      if (args[0] === 'worktree' && args[1] === 'create') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktree: {
                id: `proj-f2::${path.join(wsMain, 'wt-1')}`,
                name: args[args.indexOf('--name') + 1],
                branch: args[args.indexOf('--name') + 1],
                path: path.join(wsMain, 'wt-1'),
              },
              launch: { outcome: { kind: 'terminal', handle: 'term-cli-1' } },
            },
          }),
          stderr: '',
        };
      }
      return { stdout: '{"ok":true,"result":{}}', stderr: '' };
    };
    const cliDeps: SendTerminalPromptDeps = {
      platform: 'darwin',
      resolveCli: async () => '/Applications/Orca.app/Contents/Resources/bin/orca',
      execFile,
    };

    const orca: DeliveryHost = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'agent:launch'],
      host: {
        has: () => true,
        call: async () => ({}),
      } as never,
    };
    const ws: LocalOrcaWorkspace = {
      id: 'ws-main',
      name: 'main',
      path: wsMain,
      branch: 'main',
      kind: 'worktree',
      projectId: 'proj-f2',
      hostId: 'local',
    };

    // 1. Remote GitHub issue URL -> passes --reference
    const remoteRes = await createTicketWorktree(
      orca,
      {
        cwd: wsMain,
        workspaceId: 'ws-main',
        ticketKey: '42',
        title: 'Add Reference',
        prompt: 'Implement #42',
        surface: 'auto',
        model: 'claude-sonnet',
        effort: 'high',
        issueUrl: 'https://github.com/mm-zcx/Orca-plugin/issues/42',
      },
      {
        workspaces: [ws],
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
        cliDeps,
      },
    );
    assert.equal(remoteRes.ok, true);
    assert.equal(remoteRes.referenceAttached, true);
    assert.ok(cliCalls[0]?.includes('--reference'));
    assert.ok(cliCalls[0]?.includes('https://github.com/mm-zcx/Orca-plugin/issues/42'));
    assert.ok(cliCalls[0]?.includes('--model') && cliCalls[0]?.includes('claude-sonnet'));
    assert.ok(cliCalls[0]?.includes('--effort') && cliCalls[0]?.includes('high'));

    // 2. Local Markdown path (not http(s)) -> does NOT pass --reference
    const localRes = await createTicketWorktree(
      orca,
      {
        cwd: wsMain,
        workspaceId: 'ws-main',
        ticketKey: 'md-07',
        title: 'Local Markdown Task',
        prompt: 'Implement md-07',
        issueUrl: '/Users/dev/repo/docs/tickets/md-07.md',
      },
      {
        workspaces: [ws],
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
        cliDeps,
      },
    );
    assert.equal(localRes.ok, true);
    assert.equal(localRes.referenceAttached, undefined);
    assert.equal(cliCalls[1]?.includes('--reference'), false, 'local Markdown ticket must NOT pass --reference');
  });

  test('F4: remote workspace returns honest remote error instead of misleading non_git refusal', async () => {
    const orcaCalls: string[] = [];
    const orca: DeliveryHost = {
      grantedCapabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'agent:launch'],
      host: {
        has: () => true,
        call: async (method: string) => {
          orcaCalls.push(method);
          return {};
        },
      } as never,
    };

    const res = await createTicketWorktree(
      orca,
      {
        cwd: '/srv/remote/repo',
        ticketKey: '88',
        title: 'Remote work',
      },
      {
        workspaces: [],
        remoteWorkspaces: [{ id: 'ws-ssh-1', name: 'remote-repo', path: '/srv/remote/repo', hostId: 'ssh:prod-box' }],
        defaultAgent: 'claude',
        defaultMode: 'launch',
        defaultAutoEnter: true,
        enableCliLaunch: true,
      },
    );

    assert.equal(res.ok, false);
    assert.equal(res.status, 'failed');
    assert.ok(res.message?.includes('ssh:prod-box'), 'must surface remote hostId honestly');
    assert.equal(orcaCalls.length, 0, 'must NOT call workspace.create on local host for remote workspace');
  });
});
