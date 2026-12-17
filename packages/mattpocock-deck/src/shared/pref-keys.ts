/**
 * src/shared/pref-keys.ts — ui-prefs.json 里带哈希的新偏好键（v0.2 规格 §8.1）
 *
 * 只产键名，不读写文件、不实现派发或引导行为：那些是后续工单的事，它们从这里 import。
 *
 * 为什么要哈希：settings-logs-service.ts 对偏好键有 256 字符硬校验，工作区绝对路径
 * 可以比它长（嵌套的 Ticket Worktree 尤其）。键里只放 `sha256(规范键).slice(0, 16)`，
 * 长度就固定了，路径再长也越不过去；工作区本身放进键对应的 JSON 值里。
 *
 * 三把键（名字与哈希口径以规格 §8.1 为准，改任何一个都是契约变更）：
 *  - `matt-deck:dispatch:ws:<wsHash16>`        工作区派发覆写（单工作区）
 *  - `matt-deck:onboarding:proj:<projHash16>`  Git 项目按 Orca `projectId`，同仓多个 Ticket Worktree 共享
 *  - `matt-deck:onboarding:ws:<wsHash16>`      非 Git 工作区按规范工作区键
 * 规范工作区键就是 workspaceKey.ts 的 keyOf（同一路径的不同写法落到同一个键）。
 *
 * 纯计算：不碰盘、不引 Node 内建；面板闭包与 Worker 都能 import（SHA-256 用 body-digest.ts 手写的那份）。
 */
import { sha256Hex } from '../engine/deck/shell/body-digest.js';
import { keyOf } from './workspaceKey.js';

/** settings-logs-service.ts 对偏好键的硬上限。 */
export const PREF_KEY_MAX_LENGTH = 256

/** 键里的哈希段长度（固定，所以键总长也固定）。 */
export const PREF_KEY_HASH_LENGTH = 16

const DISPATCH_PREFIX = 'matt-deck:dispatch:ws:'
const ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:'
const ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:'

/** 任意文本 → 16 位十六进制哈希段。空文本返回空串（调用方据此拒绝，而不是造一个空键）。 */
export function prefKeyHash16(text: unknown): string {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) return ''
  return sha256Hex(value).slice(0, PREF_KEY_HASH_LENGTH)
}

/** 规范工作区键的 16 位哈希；空路径返回空串。 */
export function workspaceHash16(workspacePath: unknown, os?: unknown): string {
  return prefKeyHash16(keyOf(workspacePath, os))
}

/** 工作区派发覆写的偏好键；空路径返回空串。 */
export function dispatchOverridePrefKey(workspacePath: unknown, os?: unknown): string {
  const hash = workspaceHash16(workspacePath, os)
  return hash ? DISPATCH_PREFIX + hash : ''
}

/** Git 项目的引导收起键（按 Orca `projectId`）；空 id 返回空串。 */
export function onboardingProjectPrefKey(projectId: unknown): string {
  const hash = prefKeyHash16(projectId)
  return hash ? ONBOARDING_PROJECT_PREFIX + hash : ''
}

/** 非 Git 工作区的引导收起键；空路径返回空串。 */
export function onboardingWorkspacePrefKey(workspacePath: unknown, os?: unknown): string {
  const hash = workspaceHash16(workspacePath, os)
  return hash ? ONBOARDING_WORKSPACE_PREFIX + hash : ''
}

/**
 * 统一的引导收起键（spec §5.3 / §8.1）：
 * Git 项目（`projectId != null`）按 `projectId` 跨同仓工作树共享，非 Git 工作区按规范路径哈希。
 */
export function onboardingPrefKey(projectId: unknown, workspacePath?: unknown, os?: unknown): string {
  const projKey = onboardingProjectPrefKey(projectId)
  if (projKey) return projKey
  return onboardingWorkspacePrefKey(workspacePath, os)
}

/** 一把键是否落在硬上限内：给调用方在写之前自查。 */
export function prefKeyFitsHardLimit(key: string): boolean {
  return key.length > 0 && key.length <= PREF_KEY_MAX_LENGTH
}
