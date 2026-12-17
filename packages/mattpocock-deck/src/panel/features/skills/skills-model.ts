/**
 * src/panel/features/skills/skills-model.ts —— 原生双语技能页签纯状态模型与辅助工具
 *
 * 约定与边界：
 *   1. 严格消费 `src/shared/matt-skills.ts` 作为技能清单、顺序与重要程度（core/common/rare）唯一真源；
 *   2. 严格运行在浏览器侧，零 Node 内置模块、零服务端/领域实现导入，仅使用可剥离 TypeScript；
 *   3. 3 层阅读详情栈采用不可变纯函数操作，栈深上限固定为 `SKILL_STACK_MAX = 3`（超限挤掉最底层）。
 */

import type { ApiResult, SkillInstallStatus, SkillLang } from '../../../shared/api-contract/index.js'
import {
  SKILLS,
  SKILL_IMPORTANCE_STYLES,
  type MattSkillImportance,
} from '../../../shared/matt-skills.js'

/** 详情阅读栈最大层数：超过 3 层时挤掉最底层，保证人类始终能回溯最近 3 篇技能文档。 */
export const SKILL_STACK_MAX = 3

/** 顶部固定推荐的入口技能名（与既有 SkillsTab 保持一致）。 */
export const RECOMMENDED_SKILL_NAME = 'ask-matt'

/** 由单一真源派生的已知技能名集合，用于 Markdown 正文 `/<skill-name>` 交叉引用识别。 */
export const KNOWN_SKILL_NAME_SET: ReadonlySet<string> = new Set(SKILLS.map((item) => item.name))

/** The five install states of `deck.skills.list` (spec §5.5); the panel treats anything else as `missing`. */
export const SKILL_INSTALL_STATUSES: ReadonlySet<string> = new Set<SkillInstallStatus>(['missing', 'ready', 'outdated', 'conflict', 'symlink-blocked'])

export interface SkillCatalogItem {
  readonly name: string
  readonly importance: MattSkillImportance
  readonly recommended: boolean
  readonly installed: boolean
  readonly source: string | null
  readonly path: string | null
  /** missing | ready | outdated | conflict | symlink-blocked (spec §5.5). */
  readonly status: SkillInstallStatus
  /** Language of the installed copy (null when uninstalled or not a bundled copy). */
  readonly installedLang: SkillLang | null
  readonly installedVersion: string | null
  readonly bundledVersion: string | null
  /** At most 5 differing relative paths when status is conflict (spec §5.5). */
  readonly diffFiles: readonly string[]
  readonly diffCount: number
}

/** One parsed `deck.skills.list` row; tolerates the untyped legacy web-route shape. */
export function readSkillState(raw: Record<string, unknown> | null | undefined): Omit<SkillCatalogItem, 'name' | 'importance' | 'recommended'> {
  const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null)
  const lang = raw?.installedLang === 'en' || raw?.installedLang === 'zh' ? raw.installedLang : null
  const status: SkillInstallStatus = typeof raw?.status === 'string' && SKILL_INSTALL_STATUSES.has(raw.status) ? (raw.status as SkillInstallStatus) : raw?.installed === true ? 'ready' : 'missing'
  const diffFiles = Array.isArray(raw?.diffFiles) ? raw.diffFiles.filter((entry): entry is string => typeof entry === 'string').slice(0, 5) : []
  const diffCount = typeof raw?.diffCount === 'number' && Number.isFinite(raw.diffCount) ? raw.diffCount : diffFiles.length
  return {
    installed: raw?.installed === true,
    source: str(raw?.source),
    path: str(raw?.path),
    status,
    installedLang: lang,
    installedVersion: str(raw?.installedVersion),
    bundledVersion: str(raw?.bundledVersion),
    diffFiles,
    diffCount,
  }
}

export interface SkillDocPayload {
  readonly skillName: string
  readonly en: string | null
  readonly zh: string | null
  readonly path: string | null
  readonly pathZh: string | null
}

export interface SkillDetailLayer {
  readonly layerId: number
  readonly skillName: string
  readonly phase: 'loading' | 'ready' | 'error'
  readonly bodyLang: 'en' | 'zh'
  readonly en: string | null
  readonly zh: string | null
  readonly path: string | null
  readonly pathZh: string | null
  readonly errorMessage: string | null
  readonly copied: boolean
}

export interface CopyTextOutcome {
  readonly copied: boolean
  readonly reason: 'clipboard' | 'fallback-needed'
}

/**
 * 判定失败回包是否因切仓代次过期或请求中止产生。
 * 纯结构判定，避免直接引入 api/client 导致 esbuild 跨分包产生共享分片。
 */
export function isStaleOrAborted<T>(res: ApiResult<T> | null | undefined): boolean {
  if (!res || res.ok) return false
  const detail = res.error?.detail
  return Boolean(detail && (detail.stale === true || detail.aborted === true))
}

/**
 * 将服务端 `/api/v1/skills.list` 返回的安装状态与路径合并进 `SKILLS` 单一真源清单，
 * 始终保持真源顺序与全量 27 项技能不丢失。
 */
export function mergeSkillCatalog(
  apiSkills: ReadonlyArray<Record<string, unknown>> | null | undefined,
): SkillCatalogItem[] {
  const byName = new Map<string, Omit<SkillCatalogItem, 'name' | 'importance' | 'recommended'>>()
  if (Array.isArray(apiSkills)) {
    for (const raw of apiSkills) {
      if (!raw || typeof raw !== 'object') continue
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name || byName.has(name)) continue
      byName.set(name, readSkillState(raw))
    }
  }

  return SKILLS.map((entry) => {
    const meta = byName.get(entry.name) ?? readSkillState(null)
    return {
      name: entry.name,
      importance: entry.importance,
      recommended: entry.name === RECOMMENDED_SKILL_NAME,
      ...meta,
    }
  })
}

/**
 * 计算重要程度色点在原生主题下的样式（回落到 `--ms-*` 语义令牌，避免旧 `--pixel-*` 缺失时失色）。
 */
export function getImportanceDotPresentation(importance: MattSkillImportance): {
  readonly backgroundColor: string
  readonly borderColor: string
  readonly hollow: boolean
} {
  const spec = SKILL_IMPORTANCE_STYLES[importance] ?? SKILL_IMPORTANCE_STYLES.common
  if (spec.hollow) {
    return {
      backgroundColor: 'transparent',
      borderColor: 'var(--ms-card-border)',
      hollow: true,
    }
  }
  const color = importance === 'core'
    ? 'var(--pixel-warn, var(--ms-warning))'
    : 'var(--pixel-ok, var(--ms-success))'
  return {
    backgroundColor: color,
    borderColor: color,
    hollow: false,
  }
}

/** 压入一层新技能详情；超过 `maxDepth`（默认 3）时从栈底挤出最旧一层。 */
export function pushSkillLayer(
  stack: ReadonlyArray<SkillDetailLayer>,
  layer: SkillDetailLayer,
  maxDepth: number = SKILL_STACK_MAX,
): SkillDetailLayer[] {
  const limit = Math.max(1, maxDepth)
  const next = [...stack, layer]
  return next.length > limit ? next.slice(next.length - limit) : next
}

/** 弹出栈顶一层；栈空后自动回到列表视图。 */
export function popSkillLayer(stack: ReadonlyArray<SkillDetailLayer>): SkillDetailLayer[] {
  if (stack.length === 0) return []
  return stack.slice(0, -1)
}

/** 按稳定 `layerId` 更新仍存在于栈中的层（已弹出或被挤出栈的晚到响应直接忽略）。 */
export function updateSkillLayerById(
  stack: ReadonlyArray<SkillDetailLayer>,
  layerId: number,
  updater: (current: SkillDetailLayer) => SkillDetailLayer,
): SkillDetailLayer[] {
  let changed = false
  const next = stack.map((item) => {
    if (item.layerId !== layerId) return item
    changed = true
    return updater(item)
  })
  return changed ? next : [...stack]
}

/** 获取当前层在当前阅读语种下应复制的文档路径（中文态优先 `pathZh`，回落 `path`）。 */
export function resolveActiveCopyPath(layer: SkillDetailLayer | null): string | null {
  if (!layer || layer.phase !== 'ready') return null
  if (layer.bodyLang === 'zh' && layer.zh) {
    return layer.pathZh || layer.path || null
  }
  return layer.path || null
}

/** 工作区内技能文档的工作区相对形态，与 worker 的 `editor.open` 白名单（desktop-actions.ts）同款。 */
const WORKSPACE_SKILL_DOC = /^\.(?:claude|agents|agent)\/skills\/[^/]+\/SKILL\.md$/

/**
 * `docPath` 是 `cwd` 下的工作区内技能文档时返回其工作区相对路径（供 `deck.desktop.openFile`），否则 null。
 * 用户级技能（`~/.claude/skills/…`）与捆绑技能不在工作区内，一律 null：它们的文档只在面板内置
 * 阅读器里看（`deck.skills.readDoc`），绝不送进 `editor.open`（v0.2 §7.4 第 ④ 条）。
 */
export function workspaceSkillDocRelativePath(cwd: string | null | undefined, docPath: string | null | undefined): string | null {
  if (!cwd || !docPath) return null
  const normalize = (value: string): string => value.replace(/\\/g, '/')
  const base = normalize(cwd).replace(/\/+$/, '') + '/'
  const candidate = normalize(docPath)
  const fold = (value: string): string => (/^[A-Za-z]:/.test(base) ? value.toLowerCase() : value)
  if (!fold(candidate).startsWith(fold(base))) return null
  const relative = candidate.slice(base.length)
  return WORKSPACE_SKILL_DOC.test(relative) ? relative : null
}

/** 在浏览器/受限沙箱环境下安全写入剪贴板。 */
export async function copyTextSafely(text: string): Promise<CopyTextOutcome> {
  try {
    if (
      typeof navigator !== 'undefined'
      && navigator.clipboard
      && typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text)
      return { copied: true, reason: 'clipboard' }
    }
  } catch {
    // 沙箱或测试环境下剪贴板不可用时静默回落，不抛出未捕获异常
  }
  return { copied: false, reason: 'fallback-needed' }
}
