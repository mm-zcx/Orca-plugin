import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing';
import type { ApiResult, ChecksData, PrefsGetData, WebHealthData } from '../deck-contract.d.ts';
import type { LocalOrcaWorkspace, OnboardingBackendCliStatus } from '../orca-types.ts';
import {
  clearOnboardingCliProbeCache,
  computeFailingStageHash,
  createOnboardingFileWatcher,
  defaultProbeBackendCli,
  deriveCliStatusFromChecks,
  evaluateOnboardingState,
  ONBOARDING_STEPS,
  parseOnboardingDismissRecord,
  resolveOnboardingPrefKey,
  setOnboardingDismissed,
} from '../onboarding.ts';
import type { OnboardingDeps } from '../onboarding.ts';
import {
  inspectAgentSkillReadiness,
  installSkills,
  listBundledSkillNames,
  listSkillTargets,
  SKILL_LANG_PREF_KEY,
} from '../skill-installer.ts';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeOk<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}

function makeErr(code: 'internal' | 'invalid_input', message: string): ApiResult<never> {
  return { ok: false, error: { code, message, retryable: false } };
}

interface HarnessOptions {
  readonly cwd: string;
  readonly workspaces?: LocalOrcaWorkspace[];
  readonly realHomeDir: string;
  readonly prefs?: Record<string, string>;
  readonly ipcReady?: boolean;
  readonly sqliteAvailable?: boolean;
  readonly healthOk?: boolean;
  readonly checksByBackend?: Record<string, ChecksData>;
  readonly checksError?: string;
  readonly cliProbe?: Record<'github' | 'gitlab' | 'gitea', OnboardingBackendCliStatus>;
  readonly detectResult?: {
    backendId: string | null;
    source: string;
    candidates: Array<{ id: string; available: boolean; reason?: string }>;
  };
  readonly listChecksSpy?: (req: { cwd: string }) => void;
}

function createOnboardingHarness(opts: HarnessOptions): { deps: OnboardingDeps; prefs: Record<string, string> } {
  const prefs: Record<string, string> = { ...(opts.prefs ?? {}) };
  const workspaces: LocalOrcaWorkspace[] = opts.workspaces ?? [
    { id: 'ws-1', name: path.basename(opts.cwd), path: opts.cwd, branch: 'main', kind: 'worktree', projectId: null, hostId: 'local' },
  ];

  const defaultChecks = (cwd: string): ChecksData => ({
    cwd,
    backendId: 'markdown',
    items: [
      { id: 'md:workspace', title: '本地工作区可读取', status: 'done' },
      { id: 'md:scratchWritable', title: '本地数据目录可读写', status: 'done' },
      { id: 'md:containersReadable', title: '本地地图与规格可读取', status: 'done' },
    ],
    passed: 3,
    total: 3,
  });

  const runChecks = async (req: { cwd: string }): Promise<ApiResult<ChecksData>> => {
    opts.listChecksSpy?.(req);
    if (opts.checksError) return makeErr('internal', opts.checksError);
    // Pick matching backend checks if provided
    const yamlPath = path.join(req.cwd, 'docs', 'agents', 'workspace.yaml');
    let bid = opts.detectResult?.backendId ?? 'markdown';
    try {
      const raw = await fs.readFile(yamlPath, 'utf8');
      const m = raw.match(/backendId\s*:\s*([a-z]+)/i);
      if (m) bid = m[1].toLowerCase();
    } catch {}
    const data = opts.checksByBackend?.[bid] ?? defaultChecks(req.cwd);
    return makeOk(data);
  };

  const deps: OnboardingDeps = {
    runtime: {
      ipcServer: opts.ipcReady === false ? null : ({ port: 12345, token: 'tok', close: async () => {} } as never),
      assembly: {
        canonicalKey: async (p: string) => path.resolve(p),
        runtime: { sqliteAvailable: opts.sqliteAvailable !== false },
      } as never,
      services: {
        workspace: {
          detect: async ({ cwd }: { cwd: string }) =>
            makeOk(
              opts.detectResult
                ? { cwd, ...opts.detectResult }
                : { cwd, backendId: null, source: 'fallback', candidates: [{ id: 'markdown', available: true }] },
            ),
        },
        health: {
          getHealth: async (): Promise<ApiResult<WebHealthData>> =>
            opts.healthOk === false
              ? makeErr('internal', 'health unavailable')
              : makeOk({ status: 'ok', version: '0.2.0', startedAt: 1, uptimeMs: 1, runtime: { sqliteAvailable: opts.sqliteAvailable !== false } } as never),
        },
        checksSkills: {
          listChecks: runChecks,
          runChecks,
        },
        settingsLogs: {
          getPrefs: async (): Promise<ApiResult<PrefsGetData>> => makeOk({ prefs: { ...prefs } }),
          setPrefs: async ({ key, value }: { key: string; value: string }): Promise<ApiResult<PrefsGetData>> => {
            prefs[key] = value;
            return makeOk({ prefs: { ...prefs } });
          },
          removePrefs: async ({ key }: { key: string }): Promise<ApiResult<PrefsGetData>> => {
            delete prefs[key];
            return makeOk({ prefs: { ...prefs } });
          },
        },
      } as never,
    },
    workspaceSync: {
      getSnapshot: () => ({
        focusedCwd: opts.cwd,
        focusedWorkspaceId: workspaces[0]?.id ?? null,
        workspaces,
        changed: false,
      }),
    },
    realHomeDir: opts.realHomeDir,
    pluginRoot: PLUGIN_ROOT,
    now: () => 1_700_000_000_000,
    isIpcReady: () => opts.ipcReady !== false,
    isSqliteAvailable: () => opts.sqliteAvailable !== false,
    probeBackendCli: async (id) =>
      opts.cliProbe?.[id] ?? { id, available: false, cliStatus: 'not-installed' },
  };
  return { deps, prefs };
}

describe('v0.2 §5 Onboarding Card worker evaluation & dismiss persistence', () => {
  let tmpRoot: string;
  let realHome: string;
  let wsDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-onboarding-test-'));
    realHome = path.join(tmpRoot, 'home');
    wsDir = path.join(tmpRoot, 'repo-main');
    await fs.mkdir(realHome, { recursive: true });
    await fs.mkdir(wsDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  test('ONBOARDING_STEPS defines fixed 1..4 order, scopes, and blocksStages (FS-16: Order 3 checks precedes Order 4 tracker)', () => {
    assert.deepEqual(
      ONBOARDING_STEPS.map((s) => [s.order, s.id, s.scope, [...s.blocksStages]]),
      [
        [1, 'skills:installed', 'machine', ['tracker:initialized']],
        [2, 'selection:backendSelected', 'project', ['checks:coreReady', 'tracker:initialized']],
        [3, 'checks:coreReady', 'project', ['tracker:initialized']],
        [4, 'tracker:initialized', 'project', []],
      ],
    );
  });

  test('Stage 1..4 truth sources: zero repo writes, Order 3 blocks Order 4, workspace.yaml alone does NOT pass Stage 4, AGENTS.md never written', async () => {
    const { deps } = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome });

    // 0. Fresh empty workspace: Stage 1 missing 27 skills, Stage 2 unselected, Stage 3 blocked by ②, Stage 4 blocked by ①②③, zero files created
    const s0 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s0.allPassed, false);
    assert.equal(s0.currentStage, 'skills:installed');
    assert.equal(s0.currentStepOrder, 1);
    assert.equal(s0.skills.missingCount, 27);
    assert.equal(s0.stages[0].status, 'pending');
    assert.equal(s0.stages[1].status, 'pending');
    assert.equal(s0.stages[2].id, 'checks:coreReady');
    assert.equal(s0.stages[2].status, 'blocked');
    assert.deepEqual(s0.stages[2].blockedBy, ['selection:backendSelected']);
    assert.equal(s0.stages[3].id, 'tracker:initialized');
    assert.equal(s0.stages[3].status, 'blocked');
    assert.deepEqual(s0.stages[3].blockedBy, ['skills:installed', 'selection:backendSelected', 'checks:coreReady']);
    // MUST NEVER write workspace.yaml or AGENTS.md or any file inside wsDir
    assert.deepEqual(await fs.readdir(wsDir), []);

    // 1. Install all 27 bundled skills (en) → Stage 1 passes; advances to Stage 2
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');
    assert.equal(allNames.length, 27);
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'en' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0' },
    );

    const s1 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s1.stages[0].status, 'passed');
    assert.equal(s1.currentStage, 'selection:backendSelected');
    assert.equal(s1.currentStepOrder, 2);
    assert.equal(s1.stages[2].status, 'blocked');
    assert.equal(s1.stages[3].status, 'blocked');
    assert.deepEqual(s1.stages[3].blockedBy, ['selection:backendSelected', 'checks:coreReady']);
    assert.deepEqual(await fs.readdir(wsDir), [], 'still zero repo writes without explicit click');

    // 2. Write docs/agents/workspace.yaml (markdown) ONLY → Stage 2 & Stage 3 pass, Stage 4 STILL fails (requires issue-tracker.md!)
    await fs.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: markdown\nsource: user\n', 'utf8');

    const s2 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s2.stages[0].status, 'passed');
    assert.equal(s2.stages[1].status, 'passed');
    assert.equal(s2.backend.selectedBackendId, 'markdown');
    assert.equal(s2.backend.selectionSource, 'workspace-yaml');
    assert.equal(s2.stages[2].status, 'passed', 'markdown backend passes Order 3 checks:coreReady immediately');
    assert.equal(s2.stages[3].status, 'pending', 'workspace.yaml alone must NOT pass Order 4 tracker:initialized');
    assert.equal(s2.tracker.issueTrackerExists, false);
    assert.equal(s2.currentStage, 'tracker:initialized');
    assert.equal(s2.currentStepOrder, 4);

    // 3. Partial init (triage-labels.md exists without issue-tracker.md) → Stage 4 is 'partial'
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'triage-labels.md'), '# Triage labels\n', 'utf8');
    const sPartial = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(sPartial.stages[2].status, 'passed');
    assert.equal(sPartial.stages[3].status, 'partial');
    assert.equal(sPartial.tracker.partial, true);

    // 4. Create docs/agents/issue-tracker.md → Stage 4 passes → all 4 stages pass (graduated)!
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: Local Markdown\n', 'utf8');
    const s3 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s3.stages[3].status, 'passed');
    assert.equal(s3.allPassed, true);
    assert.equal(s3.passedCount, 4);
    assert.equal(s3.currentStage, null);
    assert.equal(s3.failingStageHash, '');
    // Verify AGENTS.md was NEVER written
    await assert.rejects(fs.stat(path.join(wsDir, 'AGENTS.md')));
  });

  test('Stage 1: UI locale switch (zh <-> en) NEVER regresses Stage 1; locally accepted conflict does not block', async () => {
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'en' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0' },
    );
    const { deps } = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome });

    // Switching UI locale to zh or en keeps Stage 1 passed
    const zhState = await evaluateOnboardingState(deps, { cwd: wsDir, lang: 'zh' });
    const enState = await evaluateOnboardingState(deps, { cwd: wsDir, lang: 'en' });
    assert.equal(zhState.stages[0].status, 'passed');
    assert.equal(enState.stages[0].status, 'passed');
    assert.equal(zhState.skills.installedLang, 'en');

    // Modify one skill locally → conflict blocks Stage 1 until accepted
    const wayfinderFile = path.join(realHome, '.claude', 'skills', 'wayfinder', 'SKILL.md');
    await fs.appendFile(wayfinderFile, '\n<!-- local user edit -->\n', 'utf8');
    const withConflict = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(withConflict.stages[0].status, 'pending');
    assert.equal(withConflict.skills.conflictCount, 1);
    assert.equal(withConflict.skills.conflictItems[0].name, 'wayfinder');

    // Locally accepted conflict no longer blocks Stage 1
    const accepted = await evaluateOnboardingState(deps, { cwd: wsDir, acceptedConflicts: ['wayfinder'] });
    assert.equal(accepted.stages[0].status, 'passed');
    assert.equal(accepted.skills.conflictCount, 0);
  });

  test('Order 3 (checks:coreReady): fails when IPC/SQLite or backend check fails, blocks Order 4 when uninitialized, while legacy issue-tracker.md still reports passed', async () => {
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'zh');
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'zh' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0' },
    );
    await fs.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: github\nsource: user\n', 'utf8');

    const { deps } = createOnboardingHarness({
      cwd: wsDir,
      realHomeDir: realHome,
      ipcReady: false,
      checksByBackend: {
        github: {
          cwd: wsDir,
          backendId: 'github',
          items: [
            { id: 'gh:installed', title: 'gh CLI', status: 'done' },
            { id: 'gh:authed', title: 'gh logged in', status: 'fail', detail: 'not logged in' },
            { id: 'gh:remote', title: 'GitHub remote', status: 'fail', detail: 'no origin' },
          ],
          passed: 1,
          total: 3,
        },
      },
    });

    // Without issue-tracker.md: Order 3 pending blocks Order 4!
    const stBlocked = await evaluateOnboardingState(deps, { cwd: wsDir, lang: 'en' });
    assert.equal(stBlocked.stages[0].status, 'passed');
    assert.equal(stBlocked.stages[1].status, 'passed');
    assert.equal(stBlocked.stages[2].id, 'checks:coreReady');
    assert.equal(stBlocked.stages[2].status, 'pending');
    assert.equal(stBlocked.stages[3].id, 'tracker:initialized');
    assert.equal(stBlocked.stages[3].status, 'blocked');
    assert.deepEqual(stBlocked.stages[3].blockedBy, ['checks:coreReady']);
    assert.equal(stBlocked.currentStage, 'checks:coreReady');
    assert.equal(stBlocked.currentStepOrder, 3);
    assert.deepEqual(stBlocked.checks.failingItems.map((i) => [i.id, i.fixKind]), [
      ['gh:authed', 'cli-login'],
      ['gh:remote', 'remote-fix'],
      ['runtime:ipc', 'recheck'],
    ]);

    // Legacy repo with existing issue-tracker.md STILL honestly reports Order 4 'passed' even when Order 3 fails!
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: GitHub\n', 'utf8');
    const stLegacy = await evaluateOnboardingState(deps, { cwd: wsDir, lang: 'en' });
    assert.equal(stLegacy.stages[2].status, 'pending');
    assert.equal(stLegacy.stages[3].status, 'passed');
    assert.equal(stLegacy.currentStage, 'checks:coreReady');
    assert.equal(stLegacy.currentStepOrder, 3);
  });

  test('Project-scoped dismiss shared across worktrees of the same Git repo, regression detection without force-reopen, reopen & auto-graduation', async () => {
    const wt1 = path.join(tmpRoot, 'wt-ticket-1');
    const wt2 = path.join(tmpRoot, 'wt-ticket-2');
    await fs.mkdir(path.join(wt1, 'docs', 'agents'), { recursive: true });
    await fs.mkdir(path.join(wt2, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(wt1, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: markdown\nsource: user\n', 'utf8');
    await fs.writeFile(path.join(wt2, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: markdown\nsource: user\n', 'utf8');

    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'en' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0' },
    );

    const sharedWorkspaces: LocalOrcaWorkspace[] = [
      { id: 'ws-wt1', name: 'wt-ticket-1', path: wt1, branch: 'ticket-1-a', kind: 'worktree', projectId: 'proj-shared-git', hostId: 'local' },
      { id: 'ws-wt2', name: 'wt-ticket-2', path: wt2, branch: 'ticket-2-b', kind: 'worktree', projectId: 'proj-shared-git', hostId: 'local' },
    ];
    const { deps, prefs } = createOnboardingHarness({ cwd: wt1, workspaces: sharedWorkspaces, realHomeDir: realHome });

    // Key is project-scoped (proj:<hash16>), identical for wt1 and wt2!
    const key1 = resolveOnboardingPrefKey('proj-shared-git', wt1);
    const key2 = resolveOnboardingPrefKey('proj-shared-git', wt2);
    assert.ok(key1 && key1.startsWith('matt-deck:onboarding:proj:'));
    assert.equal(key1, key2);

    // Non-Git folder gets workspace-scoped key (ws:<hash16>)
    const wsOnlyKey = resolveOnboardingPrefKey(null, wt1);
    assert.ok(wsOnlyKey && wsOnlyKey.startsWith('matt-deck:onboarding:ws:'));
    assert.notEqual(wsOnlyKey, key1);

    // Dismiss on wt1 (failing Stage 3: tracker:initialized)
    const dismissed = await setOnboardingDismissed(deps, { cwd: wt1, dismiss: true });
    assert.equal(dismissed.ok, true);
    assert.equal(dismissed.prefKey, key1);
    assert.equal(dismissed.dismissed, true);
    assert.equal(dismissed.dismissRecord?.dismissedStageHash, 'tracker:initialized');
    assert.ok(parseOnboardingDismissRecord(prefs[key1!]) !== null);

    // Check from wt2 (another worktree of the same project) → ALSO dismissed, NOT regressed!
    const stateWt2 = await evaluateOnboardingState(deps, { cwd: wt2 });
    assert.equal(stateWt2.dismissed, true);
    assert.equal(stateWt2.regressed, false);
    assert.equal(stateWt2.prefKey, key1);

    // Regression: remove workspace.yaml in wt2 so failingStageHash changes ("selection:backendSelected|tracker:initialized|checks:coreReady")
    await fs.rm(path.join(wt2, 'docs', 'agents', 'workspace.yaml'));
    const regressed = await evaluateOnboardingState(deps, { cwd: wt2 });
    assert.equal(regressed.dismissed, true, 'regression MUST NOT force-reopen the card');
    assert.equal(regressed.regressed, true, 'topbar capsule switches to amber indicator dot');
    assert.notEqual(regressed.failingStageHash, regressed.dismissRecord?.dismissedStageHash);
    assert.equal(computeFailingStageHash(regressed.stages), regressed.failingStageHash);

    // Reopen (`dismiss: false`) removes the stored preference key
    const reopened = await setOnboardingDismissed(deps, { cwd: wt2, dismiss: false });
    assert.equal(reopened.ok, true);
    assert.equal(reopened.dismissed, false);
    assert.equal(prefs[key1!], undefined);

    // Dismiss again on wt1, then graduate (create docs/agents/issue-tracker.md) → auto-clears dismiss record!
    await setOnboardingDismissed(deps, { cwd: wt1, dismiss: true });
    assert.ok(prefs[key1!] !== undefined);
    await fs.writeFile(path.join(wt1, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: Local Markdown\n', 'utf8');
    const graduated = await evaluateOnboardingState(deps, { cwd: wt1 });
    assert.equal(graduated.allPassed, true);
    assert.equal(graduated.dismissed, false);
    assert.equal(graduated.dismissRecord, null);
    assert.equal(prefs[key1!], undefined, 'auto-graduation MUST clear dismiss record');
  });

  test('AS-07: Stage 1 evaluates against effective Agent readable skills (claude vs antigravity vs dsh)', async () => {
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'en');
    // Install ONLY to legacy ~/.claude/skills
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'en' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.3.0' },
    );

    // Effective agent = claude -> Stage 1 passes
    const claudeHarness = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome });
    const claudeState = await evaluateOnboardingState(
      { ...claudeHarness.deps, resolveEffectiveAgent: async () => 'claude' },
      { cwd: wsDir },
    );
    assert.equal(claudeState.stages[0].status, 'passed');
    assert.equal(claudeState.skills.effectiveAgent, 'claude');

    // Switch effective agent = antigravity -> Stage 1 fails because ~/.gemini/config/skills has 0 symlinks
    const agyStateBefore = await evaluateOnboardingState(
      { ...claudeHarness.deps, resolveEffectiveAgent: async () => 'antigravity' },
      { cwd: wsDir },
    );
    assert.equal(agyStateBefore.stages[0].status, 'pending');
    assert.equal(agyStateBefore.skills.missingCount, 27);
    assert.equal(agyStateBefore.skills.effectiveAgent, 'antigravity');

    // Sync via global-shared for claude + antigravity -> BOTH claude, antigravity, and dsh pass Stage 1!
    const syncRes = await installSkills(
      { skills: allNames, targetId: 'global-shared', lang: 'en' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.3.0', installedAgents: ['claude', 'antigravity', 'dsh'] },
    );
    assert.equal(syncRes.ok, true);

    for (const agent of ['claude', 'antigravity', 'dsh'] as const) {
      const st = await evaluateOnboardingState(
        { ...claudeHarness.deps, resolveEffectiveAgent: async () => agent },
        { cwd: wsDir },
      );
      assert.equal(st.stages[0].status, 'passed', `Stage 1 should pass for ${agent} after global-shared sync`);
      assert.equal(st.skills.readyCount, 27);
    }
  });

  test('Legacy probe path cleanup (S5 DoD): .gemini/config/plugins count === 0 in built bundles', () => {
    const bundleFiles = [
      path.join(PLUGIN_ROOT, 'bundle', 'core.mjs'),
      path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs'),
      path.join(PLUGIN_ROOT, 'panel', 'app.js'),
    ];
    for (const file of bundleFiles) {
      const content = readFileSync(file, 'utf8');
      assert.equal(
        content.includes('.gemini/config/plugins'),
        false,
        `${path.relative(PLUGIN_ROOT, file)} must contain 0 occurrences of .gemini/config/plugins`,
      );
    }
  });

  test('FS-15 / FS-16: unselected backend has ZERO false needs-login, pending check yields installed, single-remote triggers real check & recommendation', async () => {
    // 1. defaultProbeBackendCli returns 'installed' (never 'needs-login') when binary exists on PATH
    const fakeBinDir = path.join(tmpRoot, 'fake-bin');
    await fs.mkdir(fakeBinDir, { recursive: true });
    const fakeGh = path.join(fakeBinDir, process.platform === 'win32' ? 'gh.exe' : 'gh');
    await fs.writeFile(fakeGh, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const origPath = process.env.PATH;
    clearOnboardingCliProbeCache();
    try {
      process.env.PATH = fakeBinDir;
      const ghProbe = await defaultProbeBackendCli('gh' === 'gh' ? 'github' : 'github');
      assert.equal(ghProbe.cliStatus, 'installed');
      assert.equal(ghProbe.available, true);
      const glabProbe = await defaultProbeBackendCli('gitlab');
      assert.equal(glabProbe.cliStatus, 'not-installed');
    } finally {
      process.env.PATH = origPath;
      clearOnboardingCliProbeCache();
    }

    // 2. deriveCliStatusFromChecks: pending -> 'installed', fail/error/current -> 'needs-login', done -> 'ready'
    assert.equal(
      deriveCliStatusFromChecks('github', {
        cwd: wsDir,
        backendId: 'github',
        items: [
          { id: 'gh:installed', status: 'done' },
          { id: 'gh:authed', status: 'pending' },
        ],
        passed: 1,
        total: 2,
      })?.cliStatus,
      'installed',
    );
    assert.equal(
      deriveCliStatusFromChecks('github', {
        cwd: wsDir,
        backendId: 'github',
        items: [
          { id: 'gh:installed', status: 'done' },
          { id: 'gh:authed', status: 'fail' },
        ],
        passed: 1,
        total: 2,
      })?.cliStatus,
      'needs-login',
    );
    assert.equal(
      deriveCliStatusFromChecks('github', {
        cwd: wsDir,
        backendId: 'github',
        items: [
          { id: 'gh:installed', status: 'done' },
          { id: 'gh:authed', status: 'done' },
        ],
        passed: 2,
        total: 2,
      })?.cliStatus,
      'ready',
    );

    // 3. Single remote detected -> recommends that remote and reuses engine listChecks ONCE to populate real 'ready'
    let listChecksCalls = 0;
    const singleHarness = createOnboardingHarness({
      cwd: wsDir,
      realHomeDir: realHome,
      detectResult: {
        backendId: 'github',
        source: 'remote',
        candidates: [
          { id: 'github', available: true, reason: 'github.com/mm-zcx/Orca-plugin' },
          { id: 'markdown', available: true },
        ],
      },
      cliProbe: {
        github: { id: 'github', available: true, cliStatus: 'installed' },
        gitlab: { id: 'gitlab', available: true, cliStatus: 'installed' },
        gitea: { id: 'gitea', available: false, cliStatus: 'not-installed' },
      },
      checksByBackend: {
        github: {
          cwd: wsDir,
          backendId: 'github',
          items: [
            { id: 'gh:installed', status: 'done' },
            { id: 'gh:authed', status: 'done' },
            { id: 'gh:remote', status: 'done' },
          ],
          passed: 3,
          total: 3,
        },
      },
      listChecksSpy: () => {
        listChecksCalls += 1;
      },
    });
    const singleState = await evaluateOnboardingState(singleHarness.deps, { cwd: wsDir });
    assert.equal(singleState.backend.recommendedBackendId, 'github');
    assert.equal(singleState.backend.recommendReason, 'single-remote');
    assert.equal(singleState.backend.remoteHostHint, 'github.com/mm-zcx/Orca-plugin');
    assert.equal(listChecksCalls, 1, 'should reuse engine listChecks once for the single remote');
    assert.equal(singleState.backend.candidates.find((c) => c.id === 'github')?.cliStatus, 'ready');
    assert.equal(singleState.backend.candidates.find((c) => c.id === 'gitlab')?.cliStatus, 'installed');

    // 4. Ambiguous remotes -> recommendedBackendId = null, no engine check scan
    let ambiguousCalls = 0;
    const ambHarness = createOnboardingHarness({
      cwd: wsDir,
      realHomeDir: realHome,
      detectResult: {
        backendId: null,
        source: 'ambiguous',
        candidates: [
          { id: 'github', available: true },
          { id: 'gitlab', available: true },
          { id: 'markdown', available: true },
        ],
      },
      listChecksSpy: () => {
        ambiguousCalls += 1;
      },
    });
    const ambState = await evaluateOnboardingState(ambHarness.deps, { cwd: wsDir });
    assert.equal(ambState.backend.recommendedBackendId, null);
    assert.equal(ambState.backend.recommendReason, 'ambiguous-remotes');
    assert.equal(ambiguousCalls, 0);

    // 5. No remotes -> recommends 'markdown'
    const localHarness = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome });
    const localState = await evaluateOnboardingState(localHarness.deps, { cwd: wsDir });
    assert.equal(localState.backend.recommendedBackendId, 'markdown');
    assert.equal(localState.backend.recommendReason, 'no-remote');
  });

  test('FS-17: OnboardingFileWatcher tracks deepest ancestor (FD <= 1), auto-graduates on issue-tracker.md, handles ENOSPC/M7/timeout & disposes cleanly', async () => {
    const changedCwds: string[] = [];
    let openHandles = 0;
    let peakHandles = 0;
    const mockWatcherCallbacks: Array<() => void> = [];

    const watcher = createOnboardingFileWatcher({
      debounceMs: 15,
      toolProbeThrottleMs: 25,
      maxDurationMs: 5_000,
      onArtifactChanged: (cwd) => {
        changedCwds.push(cwd);
      },
      watchFs: (dir, listener) => {
        openHandles += 1;
        peakHandles = Math.max(peakHandles, openHandles);
        let closed = false;
        const cb = () => {
          if (!closed) listener('rename', 'issue-tracker.md');
        };
        mockWatcherCallbacks.push(cb);
        return {
          on: () => ({} as never),
          close: () => {
            if (!closed) {
              closed = true;
              openHandles -= 1;
            }
          },
        } as never;
      },
    });

    try {
      // Inactive during Stage 1/2
      await watcher.syncWithOnboardingState({
        cwd: wsDir,
        allPassed: false,
        dismissed: false,
        currentStage: 'selection:backendSelected',
      });
      assert.equal(watcher.isActive(), false);
      assert.equal(openHandles, 0);

      // Activates on Stage 4 (tracker:initialized), watching deepest existing ancestor (wsDir)
      await watcher.syncWithOnboardingState({
        cwd: wsDir,
        allPassed: false,
        dismissed: false,
        currentStage: 'tracker:initialized',
      });
      assert.equal(watcher.isActive(), true);
      assert.equal(watcher.hasFsWatcher(), true);
      assert.equal(watcher.watchedDir(), path.resolve(wsDir));
      assert.equal(openHandles, 1);

      // Create docs/agents/issue-tracker.md and fire Layer 1 event -> drills down to docs/agents while keeping FD <= 1, notifies change!
      await fs.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true });
      await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: Local Markdown\n', 'utf8');
      mockWatcherCallbacks[mockWatcherCallbacks.length - 1]!();
      await new Promise((r) => setTimeout(r, 60));

      assert.equal(peakHandles, 1, 'FD count must never exceed 1 even when drilling down');
      assert.equal(openHandles, 1);
      assert.equal(watcher.watchedDir(), path.join(path.resolve(wsDir), 'docs', 'agents'));
      assert.deepEqual(changedCwds, [path.resolve(wsDir)]);

      // Layer 2: M7-pure dirty flag + agent.status.changed working -> done wakeup
      await fs.appendFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), 'updated\n', 'utf8');
      watcher.markToolAfterDirty();
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(changedCwds.length, 2);

      await fs.appendFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), 'updated-2\n', 'utf8');
      watcher.handleAgentStatusChanged({ state: 'working', terminalId: 't-1' } as never);
      watcher.handleAgentStatusChanged({ state: 'done', terminalId: 't-1' } as never);
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(changedCwds.length, 3);

      // Graduation immediately disposes handle (FD -> 0)
      await watcher.syncWithOnboardingState({
        cwd: wsDir,
        allPassed: true,
        dismissed: false,
        currentStage: null,
      });
      assert.equal(watcher.isActive(), false);
      assert.equal(openHandles, 0);

      // Reactivate then test workspace switch & dismiss dispose
      await watcher.syncWithOnboardingState({
        cwd: wsDir,
        allPassed: false,
        dismissed: false,
        currentStage: 'checks:coreReady',
      });
      assert.equal(openHandles, 1);
      watcher.switchWorkspace(path.join(tmpRoot, 'other-ws'));
      assert.equal(openHandles, 0);

      await watcher.syncWithOnboardingState({
        cwd: wsDir,
        allPassed: false,
        dismissed: false,
        currentStage: 'tracker:initialized',
      });
      assert.equal(openHandles, 1);
      watcher.handleDismissed(wsDir);
      assert.equal(openHandles, 0);
    } finally {
      watcher.dispose();
    }

    // ENOSPC fallback + hard timeout test
    const fallbackChanges: string[] = [];
    const fallbackWatcher = createOnboardingFileWatcher({
      debounceMs: 10,
      toolProbeThrottleMs: 15,
      maxDurationMs: 60,
      onArtifactChanged: (cwd) => {
        fallbackChanges.push(cwd);
      },
      watchFs: () => {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      },
    });
    await fallbackWatcher.syncWithOnboardingState({
      cwd: wsDir,
      allPassed: false,
      dismissed: false,
      currentStage: 'tracker:initialized',
    });
    assert.equal(fallbackWatcher.isActive(), true, 'Layer 2 stays active after ENOSPC');
    assert.equal(fallbackWatcher.hasFsWatcher(), false);
    await fs.appendFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), 'layer2\n', 'utf8');
    fallbackWatcher.markToolAfterDirty();
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(fallbackChanges.length, 1);
    // Hard timeout stops watcher automatically
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fallbackWatcher.isActive(), false);
    fallbackWatcher.dispose();
  });

  test('FS-18: Hermes readiness and SkillLang stay 100% consistent across Onboarding, Skills, and Checks', async () => {
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'zh');
    await installSkills(
      { skills: allNames, targetId: 'global-shared', lang: 'zh' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.3.0', installedAgents: ['hermes'] },
    );
    const prefs = { [SKILL_LANG_PREF_KEY]: 'zh' };

    // 1. Before configuring ~/.hermes/config.yaml: all 3 agree on 'not-configured' / 'manual-config' / Stage 1 pending
    const { deps } = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome, prefs });
    const onbUnconfigured = await evaluateOnboardingState(
      { ...deps, resolveEffectiveAgent: async () => 'hermes' },
      { cwd: wsDir },
    );
    const readinessUnconfigured = await inspectAgentSkillReadiness({
      agent: 'hermes',
      cwd: wsDir,
      realHomeDir: realHome,
      pluginRoot: PLUGIN_ROOT,
      lang: 'zh',
    });
    const targetsUnconfigured = await listSkillTargets({
      cwd: wsDir,
      realHomeDir: realHome,
      pluginRoot: PLUGIN_ROOT,
      installedAgents: ['hermes'],
      lang: 'zh',
    });
    const summaryUnconfigured = targetsUnconfigured.targets
      .find((t) => t.id === 'global-shared')
      ?.agentStatuses?.find((a) => a.agentId === 'hermes');

    assert.equal(onbUnconfigured.skills.hermesConfigState, 'not-configured');
    assert.equal(onbUnconfigured.stages[0].status, 'pending');
    assert.equal(onbUnconfigured.skills.installedLang, 'zh');
    assert.equal(readinessUnconfigured.hermesConfigState, 'not-configured');
    assert.equal(readinessUnconfigured.status, 'manual-config');
    assert.equal(summaryUnconfigured?.hermesConfigState, 'not-configured');

    // 2. Write ~/.hermes/config.yaml with external_dirs pointing to ~/.agents/skills -> all 3 agree on 'configured' & 'ready' / passed!
    await fs.mkdir(path.join(realHome, '.hermes'), { recursive: true });
    await fs.writeFile(
      path.join(realHome, '.hermes', 'config.yaml'),
      '# comment\nskills:\n  external_dirs:\n    - ~/.agents/skills\n',
      'utf8',
    );

    const onbConfigured = await evaluateOnboardingState(
      { ...deps, resolveEffectiveAgent: async () => 'hermes' },
      { cwd: wsDir },
    );
    const readinessConfigured = await inspectAgentSkillReadiness({
      agent: 'hermes',
      cwd: wsDir,
      realHomeDir: realHome,
      pluginRoot: PLUGIN_ROOT,
      lang: 'zh',
    });
    const targetsConfigured = await listSkillTargets({
      cwd: wsDir,
      realHomeDir: realHome,
      pluginRoot: PLUGIN_ROOT,
      installedAgents: ['hermes'],
      lang: 'zh',
    });
    const summaryConfigured = targetsConfigured.targets
      .find((t) => t.id === 'global-shared')
      ?.agentStatuses?.find((a) => a.agentId === 'hermes');

    assert.equal(onbConfigured.skills.hermesConfigState, 'configured');
    assert.equal(onbConfigured.stages[0].status, 'passed');
    assert.equal(readinessConfigured.hermesConfigState, 'configured');
    assert.equal(readinessConfigured.status, 'ready');
    assert.equal(readinessConfigured.readyCount, 27);
    assert.equal(summaryConfigured?.hermesConfigState, 'configured');
    assert.equal(summaryConfigured?.readyCount, 27);
  });
});
