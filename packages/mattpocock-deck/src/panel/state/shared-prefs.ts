/**
 * src/panel/state/shared-prefs.ts —— 面板各特性共享的偏好键常量与纯解析辅助函数
 *
 * 本模块运行在浏览器侧，严格保持零 Node、零后端依赖，
 * 作为面板各特性之间偏好键名与值解析的唯一契约。
 * 底层持久化统一由 worker 读写插件数据目录下的 `ui-prefs.json` 完成。
 *
 * FS-02 / FS-08：
 *   - 彻底清理废弃的 `PaneBarPos` / `PANE_BAR_POS` 死代码；
 *   - `parseSharedPrefs` 保持对 v0.1 三个历史遗留偏好键的静默忽略兼容（零报错、不迁移）；
 *   - `matt-deck:locale` 缺失时默认跟随宿主 `orca.locale`（`resolveHostLocale`），
 *     不再硬回退 `'zh'`。
 */

/** 界面显示语言（'zh' | 'en'）；缺省或删除时跟随 Orca 宿主语言（`orca.locale`）。 */
export const PREF_KEY_LOCALE = 'matt-deck:locale' as const

/**
 * 技能安装语言（'en' | 'zh'），与界面语言 `PREF_KEY_LOCALE` 严格解耦（spec §5.6 / FS-18）：
 * 切换界面语言不会让已安装技能变成“待更新”，只有在这里显式切换才会。
 */
export const PREF_KEY_SKILL_LANG = 'matt-deck:skill-lang' as const

export type LocaleCode = 'zh' | 'en'

export interface SharedPrefsSnapshot {
  locale: LocaleCode
}

/** 将 Orca 宿主 BCP-47 locale（如 `zh-CN`、`en-US`）归一为面板语言，与 Worker `normalizeHostLocale` 同口径。 */
export function resolveHostLocale(raw: unknown, fallback: LocaleCode = 'zh'): LocaleCode {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return fallback
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) return 'en'
  if (trimmed === 'zh' || trimmed.startsWith('zh-') || trimmed.startsWith('zh_')) return 'zh'
  return 'en'
}

export function parseLocale(raw: unknown, fallback: LocaleCode = 'zh'): LocaleCode {
  if (raw === 'zh' || raw === 'en') {
    return raw
  }
  return fallback
}

/** 是否在 `ui-prefs.json` 中显式固定了界面语言（否则为「跟随 Orca」）。 */
export function hasExplicitLocalePref(entries: Record<string, unknown> | null | undefined): boolean {
  if (!entries || typeof entries !== 'object') return false
  const raw = entries[PREF_KEY_LOCALE]
  return raw === 'zh' || raw === 'en'
}

/** 读取技能安装语言偏好；未设置或非法时返回 null（由调用方决定推断规则）。 */
export function parseSkillLangPref(raw: unknown): 'en' | 'zh' | null {
  if (raw === 'en' || raw === 'zh') {
    return raw
  }
  return null
}

/**
 * 只认界面语言一键；其余条目（含三个历史遗留键）一律静默忽略、不抛错。
 * 当 `matt-deck:locale` 未设置时，使用 `fallbackLocale`（默认跟随 `orca.locale`）。
 */
export function parseSharedPrefs(
  entries: Record<string, unknown> | null | undefined,
  fallbackLocale: LocaleCode = 'zh',
): SharedPrefsSnapshot {
  const src = entries && typeof entries === 'object' ? entries : {}
  return {
    locale: parseLocale(src[PREF_KEY_LOCALE], fallbackLocale),
  }
}
