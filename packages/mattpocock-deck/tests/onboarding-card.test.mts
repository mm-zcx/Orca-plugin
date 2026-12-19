// Flow-4 (#89, FS-16 / FS-17 / FS-18): ONBOARDING_STEPS single source of truth + OnboardingCard SSR tests
// covering neutral probing/error states, zero postInstall blocking page, shared PREF_KEY_SKILL_LANG,
// Hermes compact guide + escape token, Stage 2 recommended compact bar & installed badge, Stage 3 core checks
// + Markdown fallback, Stage 4 init, and dismissed/graduated 0px unmount.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { OnboardingStateData } from '../../../plugins/mattpocock-deck/src/orca-types.ts';
import {
  ONBOARDING_STAGE_COUNT,
  ONBOARDING_STEPS,
  onboardingStageOrder,
} from '../src/shared/tracker/guide-steps.ts';
import {
  onboardingPrefKey,
  onboardingProjectPrefKey,
  onboardingWorkspacePrefKey,
} from '../src/shared/pref-keys.ts';
import { PREF_KEY_SKILL_LANG } from '../src/panel/state/shared-prefs.ts';
import { createClientStore } from '../src/panel/state/store.ts';
import { renderPrompt, tr } from '../src/panel/shell/i18n.ts';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(WORKSPACE_ROOT, 'src', 'panel');

interface OnboardingBundle {
  OnboardingCard: React.ComponentType<any>;
  cliBadgeInfo: (status: any, isZh: boolean) => { label: string; tone: string };
  HERMES_MANUAL_CONFIG_ACCEPT_TOKEN: string;
}

let bundlePromise: Promise<OnboardingBundle> | null = null;
async function loadOnboardingBundle(): Promise<OnboardingBundle> {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-onb-ssr-'));
      const outfile = path.join(dir, 'bundle.mjs');
      const requireOfPackage = createRequire(path.join(WORKSPACE_ROOT, 'package.json'));
      const reactExternals = {
        name: 'react-externals',
        setup(pluginBuild: any): void {
          pluginBuild.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args: any) => ({
            path: requireOfPackage.resolve(args.path),
            external: true,
          }));
        },
      };
      await build({
        stdin: {
          contents: `export { OnboardingCard, cliBadgeInfo, HERMES_MANUAL_CONFIG_ACCEPT_TOKEN } from './shell/OnboardingCard.tsx'`,
          resolveDir: WEB_ROOT,
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        jsx: 'automatic',
        loader: { '.css': 'empty' },
        logLevel: 'silent',
        plugins: [reactExternals],
        outfile,
      });
      const mod = await import(pathToFileURL(outfile).href);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      return mod as OnboardingBundle;
    })();
  }
  return bundlePromise;
}

function makeBaseState(overrides: Partial<OnboardingStateData> = {}): OnboardingStateData {
  return {
    cwd: '/tmp/demo-repo',
    projectId: 'proj-demo',
    prefKey: onboardingPrefKey('proj-demo', '/tmp/demo-repo'),
    probing: false,
    stages: [
      { id: 'skills:installed', order: 1, scope: 'machine', status: 'pending', blocksStages: ['tracker:initialized'] },
      { id: 'selection:backendSelected', order: 2, scope: 'project', status: 'pending', blocksStages: ['checks:coreReady', 'tracker:initialized'] },
      { id: 'checks:coreReady', order: 3, scope: 'project', status: 'blocked', blocksStages: ['tracker:initialized'], blockedBy: ['selection:backendSelected'] },
      { id: 'tracker:initialized', order: 4, scope: 'project', status: 'blocked', blocksStages: [], blockedBy: ['skills:installed', 'selection:backendSelected', 'checks:coreReady'] },
    ],
    currentStage: 'skills:installed',
    currentStepOrder: 1,
    passedCount: 0,
    allPassed: false,
    dismissed: false,
    dismissRecord: null,
    failingStageHash: 'skills:installed|selection:backendSelected|checks:coreReady|tracker:initialized',
    regressed: false,
    skills: {
      total: 27,
      readyCount: 0,
      missingCount: 27,
      outdatedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
      installedLang: 'en',
      bundledVersion: 'v1.3.2',
      conflictItems: [],
      symlinkBlockedNames: [],
      missingNames: ['wayfinder'],
      outdatedNames: [],
    },
    backend: {
      selectedBackendId: null,
      selectionSource: 'none',
      recommendedBackendId: null,
      recommendReason: 'ambiguous-remotes',
      candidates: [
        { id: 'github', available: true, cliStatus: 'ready' },
        { id: 'gitlab', available: false, cliStatus: 'not-installed' },
        { id: 'gitea', available: false, cliStatus: 'installed' },
        { id: 'markdown', available: true, cliStatus: 'local' },
      ],
    },
    tracker: {
      issueTrackerExists: false,
      triageLabelsExists: false,
      domainDocExists: false,
      partial: false,
    },
    checks: {
      ipcReady: true,
      sqliteAvailable: true,
      healthOk: true,
      failingItems: [],
      passedCount: 2,
      totalCount: 2,
    },
    ...overrides,
  };
}

function makeCardProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const locale = (overrides.locale as 'zh' | 'en' | undefined) ?? 'zh';
  return {
    state: makeBaseState(),
    loading: false,
    error: null,
    activeCwd: '/tmp/demo-repo',
    locale,
    tr: (k: any, vars?: any) => tr(locale, k, vars),
    renderPrompt: (id: any, vars?: any) => renderPrompt(locale, id, vars),
    rpc: { request: async () => ({ ok: true, data: {} }), invoke: async () => ({}), dispose: () => {} },
    api: { call: async () => ({ ok: true, data: {} }), getSwitchEpoch: () => 1 },
    host: {},
    sync: { refreshCurrent: async () => {}, updatePref: async () => true },
    flashToast: () => {},
    deliverPrompt: async () => ({ ok: true, via: 'new-session' }),
    onRefresh: async () => {},
    onDismiss: async () => {},
    onAcceptConflict: () => {},
    ...overrides,
  };
}

test('ONBOARDING_STEPS exports fixed 1..4 order, scopes, and blocksStages', () => {
  assert.equal(ONBOARDING_STAGE_COUNT, 4);
  assert.deepEqual(
    ONBOARDING_STEPS.map((s) => ({
      id: s.id,
      order: s.order,
      scope: s.scope,
      blocksStages: [...s.blocksStages],
    })),
    [
      { id: 'skills:installed', order: 1, scope: 'machine', blocksStages: ['tracker:initialized'] },
      { id: 'selection:backendSelected', order: 2, scope: 'project', blocksStages: ['checks:coreReady', 'tracker:initialized'] },
      { id: 'checks:coreReady', order: 3, scope: 'project', blocksStages: ['tracker:initialized'] },
      { id: 'tracker:initialized', order: 4, scope: 'project', blocksStages: [] },
    ],
  );
  assert.equal(onboardingStageOrder('skills:installed'), 1);
  assert.equal(onboardingStageOrder('selection:backendSelected'), 2);
  assert.equal(onboardingStageOrder('checks:coreReady'), 3);
  assert.equal(onboardingStageOrder('tracker:initialized'), 4);
  assert.equal(onboardingPrefKey('proj-a', '/tmp/a'), onboardingProjectPrefKey('proj-a'));
  assert.equal(onboardingPrefKey(null, '/tmp/a'), onboardingWorkspacePrefKey('/tmp/a'));
});

test('FS-16: OnboardingCard removes postInstall blocking page completely and exports Hermes accept token', async () => {
  const { HERMES_MANUAL_CONFIG_ACCEPT_TOKEN, cliBadgeInfo } = await loadOnboardingBundle();
  assert.equal(HERMES_MANUAL_CONFIG_ACCEPT_TOKEN, '__hermes_manual_config__');

  // Neutral 'installed' badge supported in zh & en (FS-15)
  assert.deepEqual(cliBadgeInfo('installed', true), { label: '已安装', tone: 'is-muted' });
  assert.deepEqual(cliBadgeInfo('installed', false), { label: 'Installed', tone: 'is-muted' });

  // Source audit: postInstall blocking page IDs are completely gone
  const src = await fs.readFile(path.join(WEB_ROOT, 'shell', 'OnboardingCard.tsx'), 'utf8');
  assert.equal(src.includes('onb-post-install'), false, 'onb-post-install blocking page must be removed');
  assert.equal(src.includes('onb-continue-btn'), false, 'onb-continue-btn blocking button must be removed');
  assert.equal(src.includes('PREF_KEY_SKILL_LANG'), true, 'Stage 1 must use shared PREF_KEY_SKILL_LANG');
});

test('OnboardingCard SSR: neutral probing and probe-error bars never falsely claim missing skills', async () => {
  const { OnboardingCard } = await loadOnboardingBundle();
  const probingZh = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: null, loading: true, locale: 'zh' })));
  assert.match(probingZh, /data-testid="onboarding-probing"/);
  assert.match(probingZh, /正在检测工作区环境/);
  assert.doesNotMatch(probingZh, /缺少/);

  const probingEn = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: null, loading: true, locale: 'en' })));
  assert.match(probingEn, /Checking workspace environment/);
  assert.doesNotMatch(probingEn, /missing/i);

  const errZh = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: null, loading: false, error: 'timeout', locale: 'zh' })));
  assert.match(errZh, /data-testid="onboarding-probe-error"/);
  assert.match(errZh, /环境探测暂不可读/);
  assert.match(errZh, /重新检测/);
});

test('OnboardingCard SSR: Stage 1 Hermes unconfigured compact guide & shared SkillLang', async () => {
  const { OnboardingCard } = await loadOnboardingBundle();
  const store = createClientStore({ initialPrefs: { [PREF_KEY_SKILL_LANG]: 'zh' } });

  const hermesState = makeBaseState({
    skills: {
      total: 27,
      readyCount: 27,
      missingCount: 0,
      outdatedCount: 0,
      conflictCount: 0,
      symlinkBlockedCount: 0,
      installedLang: 'en',
      bundledVersion: 'v1.3.2',
      conflictItems: [],
      symlinkBlockedNames: [],
      missingNames: [],
      outdatedNames: [],
      effectiveAgent: 'hermes',
      strategy: 'manual-config',
      hermesConfigState: 'not-configured',
    },
  });

  const html = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: hermesState, store, locale: 'zh' })));
  assert.match(html, /data-testid="onb-hermes-guide"/);
  assert.match(html, /data-hermes-config-state="not-configured"/);
  assert.match(html, /data-testid="onb-hermes-copy-btn"/);
  assert.match(html, /data-testid="onb-hermes-recheck-btn"/);
  assert.match(html, /data-testid="onb-hermes-escape-btn"/);
  assert.match(html, /已自行配置/);
});

test('OnboardingCard SSR: Stage 2 renders 2-row compact recommendation bar when recommendedBackendId is hit, or 2x2 grid when ambiguous', async () => {
  const { OnboardingCard } = await loadOnboardingBundle();

  // Hit unique recommendation -> compact 2-row bar (NO 2x2 grid by default)
  const recState = makeBaseState({
    stages: [
      { id: 'skills:installed', order: 1, scope: 'machine', status: 'passed', blocksStages: ['tracker:initialized'] },
      { id: 'selection:backendSelected', order: 2, scope: 'project', status: 'pending', blocksStages: ['checks:coreReady', 'tracker:initialized'] },
      { id: 'checks:coreReady', order: 3, scope: 'project', status: 'blocked', blocksStages: ['tracker:initialized'] },
      { id: 'tracker:initialized', order: 4, scope: 'project', status: 'blocked', blocksStages: [] },
    ],
    currentStage: 'selection:backendSelected',
    currentStepOrder: 2,
    passedCount: 1,
    backend: {
      selectedBackendId: null,
      selectionSource: 'none',
      recommendedBackendId: 'github',
      recommendReason: 'single-remote',
      remoteHostHint: 'github.com',
      candidates: [
        { id: 'github', available: true, cliStatus: 'installed' },
        { id: 'gitlab', available: false, cliStatus: 'not-installed' },
        { id: 'gitea', available: false, cliStatus: 'not-installed' },
        { id: 'markdown', available: true, cliStatus: 'local' },
      ],
    },
  });
  const recHtml = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: recState, locale: 'zh' })));
  assert.match(recHtml, /data-stage="2"/);
  assert.match(recHtml, /data-testid="onb-backend-recommended"/);
  assert.match(recHtml, /data-testid="onb-confirm-recommended-btn"/);
  assert.match(recHtml, /使用 GitHub/);
  assert.match(recHtml, /data-testid="onb-change-backend-btn"/);
  assert.match(recHtml, /更换后端/);
  assert.match(recHtml, /已安装/);
  assert.doesNotMatch(recHtml, /data-testid="onb-backend-gitlab"/, '2x2 grid stays collapsed when recommendation is hit');

  // Ambiguous remotes (recommendedBackendId: null) -> 2x2 grid directly
  const gridState = makeBaseState({
    stages: recState.stages,
    currentStage: 'selection:backendSelected',
    currentStepOrder: 2,
    passedCount: 1,
    backend: {
      selectedBackendId: null,
      selectionSource: 'none',
      recommendedBackendId: null,
      recommendReason: 'ambiguous-remotes',
      candidates: [
        { id: 'github', available: true, cliStatus: 'ready' },
        { id: 'gitlab', available: false, cliStatus: 'not-installed' },
        { id: 'gitea', available: false, cliStatus: 'installed' },
        { id: 'markdown', available: true, cliStatus: 'local' },
      ],
    },
  });
  const gridHtml = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: gridState, locale: 'zh' })));
  assert.match(gridHtml, /data-testid="onb-backend-github"/);
  assert.match(gridHtml, /data-testid="onb-backend-gitlab"/);
  assert.match(gridHtml, /data-testid="onb-backend-gitea"/);
  assert.match(gridHtml, /data-testid="onb-backend-markdown"/);
  assert.match(gridHtml, /已就绪/);
  assert.match(gridHtml, /已安装/);
  assert.match(gridHtml, /未安装/);
});

test('OnboardingCard SSR: Stage 1, Stage 3 (checks:coreReady + Markdown switch), Stage 4 (tracker:initialized) render in zh and en', async () => {
  const { OnboardingCard } = await loadOnboardingBundle();

  // Stage 1 (zh + en)
  const s1Zh = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ locale: 'zh' })));
  assert.match(s1Zh, /data-testid="onboarding-card"/);
  assert.match(s1Zh, /data-stage="1"/);
  assert.match(s1Zh, /缺少 27 个/);
  assert.match(s1Zh, /一键安装 27 个技能/);
  assert.doesNotMatch(s1Zh, /data-testid="onb-stage-2"/);

  const s1En = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ locale: 'en' })));
  assert.match(s1En, /27 missing/);
  assert.match(s1En, /Install 27 skills/);

  // Stage 3 (FS-16: checks:coreReady — <= 3 rows + remote backend "Use Local Markdown" light link)
  const s3State = makeBaseState({
    stages: [
      { id: 'skills:installed', order: 1, scope: 'machine', status: 'passed', blocksStages: ['tracker:initialized'] },
      { id: 'selection:backendSelected', order: 2, scope: 'project', status: 'passed', blocksStages: ['checks:coreReady', 'tracker:initialized'] },
      { id: 'checks:coreReady', order: 3, scope: 'project', status: 'pending', blocksStages: ['tracker:initialized'] },
      { id: 'tracker:initialized', order: 4, scope: 'project', status: 'blocked', blocksStages: [] },
    ],
    currentStage: 'checks:coreReady',
    currentStepOrder: 3,
    passedCount: 2,
    backend: {
      selectedBackendId: 'github',
      selectionSource: 'workspace-yaml',
      candidates: [],
    },
    checks: {
      ipcReady: false,
      sqliteAvailable: true,
      healthOk: true,
      failingItems: [
        { id: 'gh:authed', title: '已登录 GitHub', status: 'fail', blocking: true, fixKind: 'cli-login' },
        { id: 'gh:remote', title: '已关联 GitHub 仓库', status: 'fail', blocking: true, fixKind: 'remote-fix' },
        { id: 'runtime:ipc', title: 'Deck 内部 IPC 服务就绪', status: 'fail', blocking: true, fixKind: 'recheck' },
        { id: 'extra:hidden', title: 'Hidden 4th row', status: 'fail', blocking: true, fixKind: 'recheck' },
      ],
      passedCount: 1,
      totalCount: 5,
    },
  });
  const s3Zh = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: s3State, locale: 'zh' })));
  assert.match(s3Zh, /data-stage="3"/);
  assert.match(s3Zh, /data-testid="onb-stage-3"/);
  assert.match(s3Zh, /去登录 gh/);
  assert.match(s3Zh, /修复远端/);
  assert.match(s3Zh, /重新检测/);
  assert.match(s3Zh, /data-testid="onb-switch-markdown-btn"/);
  assert.match(s3Zh, /改用本地 Markdown/);
  assert.doesNotMatch(s3Zh, /extra:hidden/, 'Stage 3 (checks:coreReady) must cap failing rows at 3');

  // Stage 3 when already on markdown -> no "Use Local Markdown" button
  const s3Md = renderToStaticMarkup(
    React.createElement(
      OnboardingCard,
      makeCardProps({
        state: { ...s3State, backend: { selectedBackendId: 'markdown', selectionSource: 'workspace-yaml', candidates: [] } },
        locale: 'zh',
      }),
    ),
  );
  assert.doesNotMatch(s3Md, /data-testid="onb-switch-markdown-btn"/);

  // Stage 4 (FS-16: tracker:initialized — pending and partial)
  const s4State = makeBaseState({
    stages: [
      { id: 'skills:installed', order: 1, scope: 'machine', status: 'passed', blocksStages: ['tracker:initialized'] },
      { id: 'selection:backendSelected', order: 2, scope: 'project', status: 'passed', blocksStages: ['checks:coreReady', 'tracker:initialized'] },
      { id: 'checks:coreReady', order: 3, scope: 'project', status: 'passed', blocksStages: ['tracker:initialized'] },
      { id: 'tracker:initialized', order: 4, scope: 'project', status: 'pending', blocksStages: [] },
    ],
    currentStage: 'tracker:initialized',
    currentStepOrder: 4,
    passedCount: 3,
  });
  const s4Zh = renderToStaticMarkup(React.createElement(OnboardingCard, makeCardProps({ state: s4State, locale: 'zh' })));
  assert.match(s4Zh, /data-stage="4"/);
  assert.match(s4Zh, /data-testid="onb-stage-4"/);
  assert.match(s4Zh, /一键初始化工作区/);
  assert.match(s4Zh, /我已完成，重新检测/);

  const s4Partial = renderToStaticMarkup(
    React.createElement(
      OnboardingCard,
      makeCardProps({
        state: {
          ...s4State,
          tracker: { issueTrackerExists: false, triageLabelsExists: true, domainDocExists: false, partial: true },
        },
        locale: 'zh',
      }),
    ),
  );
  assert.match(s4Partial, /补齐工作区配置/);
});

test('OnboardingCard SSR: dismissed and allPassed unmount completely (0px)', async () => {
  const { OnboardingCard } = await loadOnboardingBundle();
  const dismissedHtml = renderToStaticMarkup(
    React.createElement(OnboardingCard, makeCardProps({ state: makeBaseState({ dismissed: true }) })),
  );
  assert.equal(dismissedHtml, '');

  const graduatedHtml = renderToStaticMarkup(
    React.createElement(OnboardingCard, makeCardProps({ state: makeBaseState({ allPassed: true, currentStage: null, passedCount: 4 }) })),
  );
  assert.equal(graduatedHtml, '');
});
