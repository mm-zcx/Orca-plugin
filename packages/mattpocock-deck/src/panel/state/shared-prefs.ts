/**
 * src/panel/state/shared-prefs.ts —— 面板各特性共享的偏好键常量与纯解析辅助函数
 *
 * 本模块运行在浏览器侧，严格保持零 Node、零后端依赖，
 * 作为面板各特性之间偏好键名与值解析的唯一契约。
 * 底层持久化统一由 worker 读写插件数据目录下的 `ui-prefs.json` 完成。
 *
 * v0.2（规格 §3.12 / §8.2）：v0.1 遗留的三个旧宿主内联状态条偏好键
 * （发送模式、自动中间条、状态条位置）已停止读写——升级后旧值静默留在 `ui-prefs.json` 里，
 * 零报错、不迁移。面板不再为它们提供开关，`ui-prefs.json` 里面板侧只剩界面语言与技能安装语言两键。
 */

/** 界面显示语言（'zh' | 'en'） */
export const PREF_KEY_LOCALE = 'matt-deck:locale' as const

/**
 * 技能安装语言（'en' | 'zh'），与界面语言 `PREF_KEY_LOCALE` 严格解耦（spec §5.6）：
 * 切换界面语言不会让已安装技能变成“待更新”，只有在这里显式切换才会。
 */
export const PREF_KEY_SKILL_LANG = 'matt-deck:skill-lang' as const

/** 面板内状态条的停靠位置：v0.2 起固定为 v0.1 的默认值，不再从偏好读取。 */
export type PaneBarPos = 'bottom'
export const PANE_BAR_POS: PaneBarPos = 'bottom'

export type LocaleCode = 'zh' | 'en'

export interface SharedPrefsSnapshot {
  locale: LocaleCode
}

export function parseLocale(raw: unknown, fallback: LocaleCode = 'zh'): LocaleCode {
  if (raw === 'zh' || raw === 'en') {
    return raw
  }
  return fallback
}

/** 读取技能安装语言偏好；未设置或非法时返回 null（由调用方决定推断规则）。 */
export function parseSkillLangPref(raw: unknown): 'en' | 'zh' | null {
  if (raw === 'en' || raw === 'zh') {
    return raw
  }
  return null
}

/**
 * 只认界面语言一键；其余条目（含三个遗留键）一律忽略，不抛错。
 * 返回值里不再带遗留键的派生值，所以它们没有机会流回任何读写路径。
 */
export function parseSharedPrefs(
  entries: Record<string, unknown> | null | undefined,
): SharedPrefsSnapshot {
  const src = entries && typeof entries === 'object' ? entries : {}
  return {
    locale: parseLocale(src[PREF_KEY_LOCALE], 'zh'),
  }
}
