import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing';
import type { ApiResult, ChecksData, PrefsGetData, WebHealthData } from '../deck-contract.d.ts';
import type { LocalOrcaWorkspace, OnboardingBackendCliStatus } from '../orca-types.ts';
import {
  computeFailingStageHash,
  evaluateOnboardingState,
  ONBOARDING_STEPS,
  parseOnboardingDismissRecord,
  resolveOnboardingPrefKey,
  setOnboardingDismissed,
} from '../onboarding.ts';
import type { OnboardingDeps } from '../onboarding.ts';
import { installSkills, listBundledSkillNames } from '../skill-installer.ts';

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
    if (opts.checksError) return makeErr('internal', opts.checksError);
    // Pick matching backend checks if provided
    const yamlPath = path.join(req.cwd, 'docs', 'agents', 'workspace.yaml');
    let bid = 'markdown';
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

  test('ONBOARDING_STEPS defines fixed 1..4 order, scopes, and blocksStages', () => {
    assert.deepEqual(
      ONBOARDING_STEPS.map((s) => [s.order, s.id, s.scope, [...s.blocksStages]]),
      [
        [1, 'skills:installed', 'machine', ['tracker:initialized']],
        [2, 'selection:backendSelected', 'project', ['tracker:initialized']],
        [3, 'tracker:initialized', 'project', []],
        [4, 'checks:coreReady', 'project', []],
      ],
    );
  });

  test('Stage 1..4 truth sources: zero repo writes, workspace.yaml alone does NOT pass Stage 3, AGENTS.md never written', async () => {
    const { deps } = createOnboardingHarness({ cwd: wsDir, realHomeDir: realHome });

    // 0. Fresh empty workspace: Stage 1 missing 27 skills, Stage 2 unselected, Stage 3 blocked by ①②, zero files created
    const s0 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s0.allPassed, false);
    assert.equal(s0.currentStage, 'skills:installed');
    assert.equal(s0.currentStepOrder, 1);
    assert.equal(s0.skills.missingCount, 27);
    assert.equal(s0.stages[0].status, 'pending');
    assert.equal(s0.stages[1].status, 'pending');
    assert.equal(s0.stages[2].status, 'blocked');
    assert.deepEqual(s0.stages[2].blockedBy, ['skills:installed', 'selection:backendSelected']);
    assert.equal(s0.stages[3].status, 'pending');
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
    assert.deepEqual(s1.stages[2].blockedBy, ['selection:backendSelected']);
    assert.deepEqual(await fs.readdir(wsDir), [], 'still zero repo writes without explicit click');

    // 2. Write docs/agents/workspace.yaml ONLY → Stage 2 passes, Stage 3 STILL fails (requires issue-tracker.md!)
    await fs.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: markdown\nsource: user\n', 'utf8');

    const s2 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s2.stages[0].status, 'passed');
    assert.equal(s2.stages[1].status, 'passed');
    assert.equal(s2.backend.selectedBackendId, 'markdown');
    assert.equal(s2.backend.selectionSource, 'workspace-yaml');
    assert.equal(s2.stages[2].status, 'pending', 'workspace.yaml alone must NOT pass Stage 3');
    assert.equal(s2.tracker.issueTrackerExists, false);
    assert.equal(s2.currentStage, 'tracker:initialized');
    assert.equal(s2.currentStepOrder, 3);
    // Stage 4 is NOT blocked by Stage 3!
    assert.equal(s2.stages[3].status, 'passed');

    // 3. Partial init (triage-labels.md exists without issue-tracker.md) → Stage 3 is 'partial' AND does NOT block Stage 4!
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'triage-labels.md'), '# Triage labels\n', 'utf8');
    const sPartial = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(sPartial.stages[2].status, 'partial');
    assert.equal(sPartial.tracker.partial, true);
    assert.equal(sPartial.stages[3].status, 'passed', 'partial Stage 3 MUST NOT block Stage 4');

    // 4. Create docs/agents/issue-tracker.md → Stage 3 passes → all 4 stages pass (graduated)!
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: Local Markdown\n', 'utf8');
    const s3 = await evaluateOnboardingState(deps, { cwd: wsDir });
    assert.equal(s3.stages[2].status, 'passed');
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

  test('Stage 4: fails when IPC/SQLite or selected backend core check fails', async () => {
    const allNames = await listBundledSkillNames(PLUGIN_ROOT, 'zh');
    await installSkills(
      { skills: allNames, targetId: 'global-claude', lang: 'zh' },
      { realHomeDir: realHome, pluginRoot: PLUGIN_ROOT, pluginVersion: '0.2.0' },
    );
    await fs.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'version: 2\nbackendId: github\nsource: user\n', 'utf8');
    await fs.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: GitHub\n', 'utf8');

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

    const st = await evaluateOnboardingState(deps, { cwd: wsDir, lang: 'en' });
    assert.equal(st.stages[0].status, 'passed');
    assert.equal(st.stages[1].status, 'passed');
    assert.equal(st.stages[2].status, 'passed');
    assert.equal(st.stages[3].status, 'pending');
    assert.equal(st.currentStage, 'checks:coreReady');
    assert.deepEqual(st.checks.failingItems.map((i) => [i.id, i.fixKind]), [
      ['gh:authed', 'cli-login'],
      ['gh:remote', 'remote-fix'],
      ['runtime:ipc', 'recheck'],
    ]);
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
});
