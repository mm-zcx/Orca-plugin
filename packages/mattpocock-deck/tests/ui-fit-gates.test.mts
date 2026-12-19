// UI-fit 切片 2（2-13d）：browser-harness 的两条 #22 门禁改为纯函数后，这里用合成的 narrowA11y 结果证明：
// 边框门禁只看「边框色是否等于宿主令牌值」而不再看 3:1；暗色链接色按 §3.1 是 #4493f8；其余断言保持不变。
// `orca plugin test` 不能在本仓库的单元测试里跑，所以门禁逻辑单独抽出（tests/ui-fit-gates.mjs）在此断言。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DARK_LINK_FG, LIGHT_LINK_FG, controlBorderAuditPass, darkLinkFgPass } from './ui-fit-gates.mjs';

const SURFACES = ['board-new-demand', 'confirm-dispatch', 'skills', 'workroute', 'settings'];

function auditsWith(failingBySurface: Record<string, unknown[]> = {}, themes = ['light', 'dark']) {
  return themes.flatMap((theme) => SURFACES.map((surface) => ({
    theme,
    surface,
    checked: 12,
    minRatio: 1.26,
    hostBorders: theme === 'light' ? ['rgb(229, 229, 229)', 'rgb(229, 229, 229)'] : ['rgb(64, 64, 64)', 'rgba(255, 255, 255, 0.15)'],
    failing: failingBySurface[`${theme}:${surface}`] ?? [],
  })));
}

function narrowA11y(overrides: Record<string, unknown> = {}) {
  return {
    lightLinkToken: LIGHT_LINK_FG,
    darkLinkDemand: { linkToken: DARK_LINK_FG, count: 4, forbidden: [], lowContrast: [] },
    darkLinkQuickSkill: { linkToken: DARK_LINK_FG, count: 27, forbidden: [], lowContrast: [] },
    ...overrides,
  };
}

test('controlBorderAuditPass: 1.26:1 host borders pass when every visible border equals a host token (2-13d dropped the 3:1 rule)', () => {
  const result = controlBorderAuditPass(auditsWith());
  assert.equal(result.pass, true);
  assert.deepEqual(result.themes.sort(), ['dark', 'light']);
  assert.equal(result.audits.length, 10);
});

test('controlBorderAuditPass: a border in any other colour fails the gate and carries its theme and surface', () => {
  const specBlue = [{ element: 'button.ms-pixel-badge.is-spec', border: 'rgb(29, 78, 216)', bg: '#ffffff', ratio: 5.1, expected: ['rgb(229, 229, 229)'] }];
  const result = controlBorderAuditPass(auditsWith({ 'dark:skills': specBlue }));
  assert.equal(result.pass, false);
  assert.deepEqual(result.failing, [{ theme: 'dark', surface: 'skills', ...specBlue[0] }]);
});

test('controlBorderAuditPass: needs at least 10 audits covering both themes', () => {
  assert.equal(controlBorderAuditPass(auditsWith({}, ['light'])).pass, false);
  assert.equal(controlBorderAuditPass(auditsWith().slice(0, 8)).pass, false);
  assert.equal(controlBorderAuditPass(undefined).pass, false);
});

test('darkLinkFgPass: light #0969da + dark #4493f8 pass; the old #79c0ff, forbidden #1f6feb and low contrast still fail', () => {
  assert.equal(darkLinkFgPass(narrowA11y()).pass, true);
  const oldBlue = narrowA11y({ darkLinkDemand: { linkToken: '#79c0ff', count: 4, forbidden: [], lowContrast: [] } });
  assert.equal(darkLinkFgPass(oldBlue).pass, false);
  const forbidden = narrowA11y({ darkLinkQuickSkill: { linkToken: DARK_LINK_FG, count: 27, forbidden: [{ text: '/ask-matt', fg: '#1f6feb' }], lowContrast: [] } });
  const forbiddenResult = darkLinkFgPass(forbidden);
  assert.equal(forbiddenResult.pass, false);
  assert.equal(forbiddenResult.forbidden.length, 1);
  const low = narrowA11y({ darkLinkDemand: { linkToken: DARK_LINK_FG, count: 4, forbidden: [], lowContrast: [{ text: 'docs', ratio: 3.9 }] } });
  const lowResult = darkLinkFgPass(low);
  assert.equal(lowResult.pass, false);
  assert.equal(lowResult.low.length, 1);
  assert.equal(darkLinkFgPass({ ...narrowA11y(), lightLinkToken: '#1f6feb' }).pass, false);
});
