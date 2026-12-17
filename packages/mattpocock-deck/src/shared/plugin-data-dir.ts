/**
 * src/shared/plugin-data-dir.ts —— 插件数据目录与 IPC / 偏好文件路径的纯推导
 *
 * 为什么这份推导逻辑必须作为纯共享真源单独收在一处：
 *   1. 宿主启动核心进程时工作目录不固定，按 `process.cwd()` 写缓存与日志会直接污染安装目录和项目根目录；
 *   2. Worker 与薄 MCP 代理运行在不同进程里，必须按完全一致的优先级（v0.2 §8.1：显式参数 →
 *      `ORCA_MPD_DATA_DIR` → 设置 `dataDir` → 默认 `<home>/.orca/mattpocock-deck`）推导出同一个
 *      持久化根目录，才能读写同一份发现文件、活跃工作区记录、偏好文件与统一缓存子目录
 *      （`${dataDir}/cache`）；
 *   3. 保持纯 ES2020 无 Node 内置模块依赖，使 `src/engine/refresh/rooms/host/`、`src/engine/ports/`
 *      与 `src/mcp/` 均可直接静态导入且零 `same-layer-import-shared` 违规。
 *
 * Orca 宿主总是显式传 `dataDir`（见 src/engine/index.ts）；`resolveDeckDataDir` 只在薄 MCP 代理
 * 独立启动（manifest 的 MCP 启动行未传 `--data-dir`）时兜底。MCP 进程读不到宿主设置，
 * 所以设置这一级由 Worker 激活时写下的指针文件 `<home>/.orca/mattpocock-deck/data-dir.json`
 * 代为传递（`readDeckDataDirPointer` / `writeDeckDataDirPointer`）。
 *
 * `resolvePluginDataDir` 是 S1 遗留的旧两级推导（`PLUGIN_DATA` → home），只剩缓存子目录的兜底调用方。
 */

/** 环境变量读取抽象：兼容 `process.env` 普通对象与平台层的 `env.get(name)` 适配器。 */
export type EnvLookup =
  | Record<string, string | undefined>
  | { get(name: string): string | undefined | null }

export interface ResolvePluginDataDirOptions {
  env?: EnvLookup | null
  homeDir?: string | null
  /** 显式指定路径风格（测试跨平台用例用）；省略时按输入路径形态自动判断。 */
  platform?: 'win32' | 'posix'
}

function readEnv(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return ''
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key)
    return typeof val === 'string' ? val.trim() : ''
  }
  const raw = (env as Record<string, string | undefined>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

function isWindowsPathStyle(sample: string, platform?: 'win32' | 'posix'): boolean {
  if (platform === 'win32') return true
  if (platform === 'posix') return false
  return /^[a-zA-Z]:[\\/]/.test(sample) || sample.startsWith('\\\\') || sample.includes('\\')
}

function stripTrailingSeparators(input: string, isWin: boolean): string {
  if (!input) return ''
  if (isWin) {
    // 保留盘符根（如 `C:\`）与 UNC 根，不把根斜杠裁掉
    if (/^[a-zA-Z]:[\\/]+$/.test(input)) return input.slice(0, 2) + '\\'
    return input.replace(/[\\/]+$/, '')
  }
  if (/^\/+$/.test(input)) return '/'
  return input.replace(/\/+$/, '')
}

function normalizePath(input: string, isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const unified = isWin ? input.replace(/\//g, '\\') : input.replace(/\\/g, '/')
  let prefix = ''
  let rest = unified

  if (isWin) {
    const driveMatch = unified.match(/^([a-zA-Z]:)(\\?)(.*)$/)
    if (driveMatch) {
      prefix = driveMatch[1] + (driveMatch[2] ? '\\' : '')
      rest = driveMatch[3]
    } else if (unified.startsWith('\\\\')) {
      prefix = '\\\\'
      rest = unified.slice(2)
    }
  } else if (unified.startsWith('/')) {
    prefix = '/'
    rest = unified.slice(1)
  }

  const stack: string[] = []
  for (const part of rest.split(sep)) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!prefix) {
        stack.push('..')
      }
      continue
    }
    stack.push(part)
  }

  const joined = prefix + stack.join(sep)
  return stripTrailingSeparators(joined || (prefix || '.'), isWin)
}

function joinParts(base: string, segments: readonly string[], isWin: boolean): string {
  const sep = isWin ? '\\' : '/'
  const cleanBase = stripTrailingSeparators(base, isWin)
  const suffix = segments.filter(Boolean).join(sep)
  if (!cleanBase) return normalizePath(suffix, isWin)
  const combined = cleanBase.endsWith(sep) ? cleanBase + suffix : cleanBase + sep + suffix
  return normalizePath(combined, isWin)
}

/**
 * 按固定优先级解析插件持久化数据根目录（`${PLUGIN_DATA}`）。
 *
 * 当环境变量与主目录都缺席（例如测试未提供任何环境变量与主目录）时返回空串，绝不退回 `process.cwd()`。
 */
export function resolvePluginDataDir(options?: ResolvePluginDataDirOptions): string {
  const env = options?.env
  const platform = options?.platform

  // 第 1 级：显式 PLUGIN_DATA
  const explicit = readEnv(env, 'PLUGIN_DATA')
  if (explicit) {
    return normalizePath(explicit, isWindowsPathStyle(explicit, platform))
  }

  // 第 2 级：<homeDir>/.orca/mattpocock-deck
  const home = typeof options?.homeDir === 'string' ? options.homeDir.trim() : ''
  if (home) {
    const isWin = isWindowsPathStyle(home, platform)
    return joinParts(home, ['.orca', 'mattpocock-deck'], isWin)
  }

  return ''
}

/** 解析统一宿主缓存目录（`${PLUGIN_DATA}/cache`），永久替代旧相对工作目录缓存落点。 */
export function resolvePluginCacheDir(options?: ResolvePluginDataDirOptions): string {
  const dataDir = resolvePluginDataDir(options)
  if (!dataDir) return ''
  return joinParts(dataDir, ['cache'], isWindowsPathStyle(dataDir, options?.platform))
}

/** 解析 Sidecar 内部 IPC 发现文件绝对路径（`${PLUGIN_DATA}/sidecar-ipc.json`）。 */
export function resolveDiscoveryFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['sidecar-ipc.json'], isWindowsPathStyle(clean, platform))
}

/** 解析活跃工作区同步文件绝对路径（`${PLUGIN_DATA}/host-workspace.json`）。 */
export function resolveHostWorkspaceFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['host-workspace.json'], isWindowsPathStyle(clean, platform))
}

/** 解析面板与内联状态条共享的偏好文件绝对路径（`${PLUGIN_DATA}/ui-prefs.json`）。 */
export function resolveUiPrefsFilePath(dataDir: string, platform?: 'win32' | 'posix'): string {
  const clean = String(dataDir || '').trim()
  if (!clean) return ''
  return joinParts(clean, ['ui-prefs.json'], isWindowsPathStyle(clean, platform))
}

// ---------------------------------------------------------------------------
// v0.2 §8.1 数据目录：显式参数 → ORCA_MPD_DATA_DIR → 设置 dataDir → 默认
// ---------------------------------------------------------------------------

/** Worker 与 MCP 代理共用的数据目录环境变量（spec §8.1）。 */
export const DECK_DATA_DIR_ENV = 'ORCA_MPD_DATA_DIR'
/** manifest `contributes.settings` 里的数据目录设置键。 */
export const DECK_DATA_DIR_SETTING_KEY = 'dataDir'
/** Worker 在默认目录下写下的指针文件名，供读不到宿主设置的 MCP 启动行跟随。 */
export const DECK_DATA_DIR_POINTER_FILE = 'data-dir.json'

export type DeckDataDirSource = 'env' | 'setting' | 'default'

export interface DeckDataDirResolution {
  /** 规范化后的目录（纯路径规范；调用方按需再 `path.resolve`）。 */
  dataDir: string
  source: DeckDataDirSource
}

export interface ResolveDeckDataDirOptions {
  env?: EnvLookup | null
  /** 宿主设置 `dataDir` 的原始值（或 Worker 写下的指针值）；空串 / null / 非字符串视为未设置。 */
  setting?: string | null
  /** 主目录（调用方先决定「真实主目录」的来源）。 */
  homeDir?: string | null
  platform?: 'win32' | 'posix'
}

/** 默认数据目录 `<homeDir>/.orca/mattpocock-deck`；主目录缺席时返回空串。 */
export function defaultDeckDataDir(homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (!home) return ''
  return joinParts(home, ['.orca', 'mattpocock-deck'], isWindowsPathStyle(home, platform))
}

/** 指针文件绝对路径 `<homeDir>/.orca/mattpocock-deck/data-dir.json`。 */
export function resolveDeckDataDirPointerPath(homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const base = defaultDeckDataDir(homeDir, platform)
  if (!base) return ''
  return joinParts(base, [DECK_DATA_DIR_POINTER_FILE], isWindowsPathStyle(base, platform))
}

/** 设置值展开：`~` → 主目录，`~/x` → `<homeDir>/x`，其余按路径规范；空值返回空串。 */
export function expandDeckDataDirSetting(setting: string | null | undefined, homeDir: string | null | undefined, platform?: 'win32' | 'posix'): string {
  const raw = typeof setting === 'string' ? setting.trim() : ''
  if (!raw) return ''
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (raw === '~') return home ? normalizePath(home, isWindowsPathStyle(home, platform)) : ''
  if (raw === '~/' || raw === '~\\') return home ? normalizePath(home, isWindowsPathStyle(home, platform)) : ''
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    if (!home) return ''
    return joinParts(home, [raw.slice(2)], isWindowsPathStyle(home, platform))
  }
  return normalizePath(raw, isWindowsPathStyle(raw, platform))
}

/**
 * v0.2 §8.1 的唯一解析规则：`ORCA_MPD_DATA_DIR` → 设置 `dataDir` → `<homeDir>/.orca/mattpocock-deck`。
 * Worker（`plugins/mattpocock-deck/src/data-dir.ts` 持有同一规则的可安装副本）、manifest 的 MCP 启动行
 * 与本模块必须逐步一致，由 `tests/deck-data-dir.test.mts` 的对照用例守住。
 */
export function resolveDeckDataDir(options?: ResolveDeckDataDirOptions): DeckDataDirResolution {
  const envValue = readEnv(options?.env, DECK_DATA_DIR_ENV)
  if (envValue) {
    return { dataDir: normalizePath(envValue, isWindowsPathStyle(envValue, options?.platform)), source: 'env' }
  }
  const fromSetting = expandDeckDataDirSetting(options?.setting, options?.homeDir, options?.platform)
  if (fromSetting) return { dataDir: fromSetting, source: 'setting' }
  const fallback = defaultDeckDataDir(options?.homeDir, options?.platform)
  return { dataDir: fallback, source: 'default' }
}
