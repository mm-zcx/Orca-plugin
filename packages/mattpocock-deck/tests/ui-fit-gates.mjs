// UI-fit 切片 2（2-13d）：browser-harness.mjs 两条 #22 门禁的纯函数部分，便于在 node --test 里用合成结果断言。
// 规格依据：docs/specs/orca-mattpocock-deck-ui-fit.md §2.4 例外 5、§3.1、§4 W-13 2-13d。

/** control-border-contrast：边框不再要求 ≥ 3:1；每份审计的 failing 列出边框色不等于宿主令牌值的控件。 */
export function controlBorderAuditPass(borderAudits) {
  const audits = Array.isArray(borderAudits) ? borderAudits : [];
  const failing = audits.flatMap((a) => (a.failing || []).map((f) => ({ theme: a.theme, surface: a.surface, ...f })));
  const themes = new Set(audits.filter((a) => a.checked > 0).map((a) => a.theme));
  return {
    pass: audits.length >= 10 && themes.has('light') && themes.has('dark') && failing.length === 0,
    failing,
    themes: [...themes],
    audits: audits.map((a) => ({ theme: a.theme, surface: a.surface, checked: a.checked, minRatio: a.minRatio, failingCount: (a.failing || []).length })),
  };
}

export const LIGHT_LINK_FG = '#0969da';
/** UI-fit §3.1：暗色链接色由 #79c0ff 改为 #4493f8。 */
export const DARK_LINK_FG = '#4493f8';

/** dark-link-fg：亮主题 #0969da、暗主题 #4493f8，零使用 #1f6feb，文字对比度 ≥ 4.5:1 的断言不变。 */
export function darkLinkFgPass(narrowA11y) {
  const na = narrowA11y ?? {};
  const dlDemand = na.darkLinkDemand ?? {};
  const dlQs = na.darkLinkQuickSkill ?? {};
  const forbidden = [...(dlDemand.forbidden || []), ...(dlQs.forbidden || [])];
  const low = [...(dlDemand.lowContrast || []), ...(dlQs.lowContrast || [])];
  return {
    pass: Boolean(
      na.lightLinkToken === LIGHT_LINK_FG
      && dlDemand.linkToken === DARK_LINK_FG
      && (dlDemand.count ?? 0) >= 3
      && (dlQs.count ?? 0) >= 27
      && forbidden.length === 0
      && low.length === 0,
    ),
    forbidden,
    low,
    lightLinkToken: na.lightLinkToken,
    darkDemand: dlDemand,
    darkQuickSkill: { linkToken: dlQs.linkToken, count: dlQs.count, forbidden: dlQs.forbidden, lowContrast: dlQs.lowContrast, samples: dlQs.samples },
  };
}
