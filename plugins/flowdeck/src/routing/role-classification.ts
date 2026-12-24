/**
 * Role Classification Trigger, 24h Fallback Scheduler & Dispatch Coordinator (Spec §2.3, ADR-0016).
 *
 * Rules:
 *   - Runs ONLY when unclassified Member Skills exist (absent from `<dataDir>/prompts/departments.json`).
 *   - Triggers: immediately after import, once at plugin worker startup, and every 24 hours (provisional constant).
 *   - Zero dispatch when no unclassified roles exist.
 *   - Dispatches via the existing plugin dispatch path (injected by `worker.ts`); notifies panel once per batch.
 *   - Strictly zero `node:child_process` imports.
 */
import path from 'node:path'
import type { DepartmentIndex, FlowDeckConfigV1 } from '../orca-types.ts'
import type { PromptRegistry, RosterMemberRecord } from './prompt-registry.ts'

/** Provisional 24-hour fallback check interval (Spec §2.3). */
export const ROLE_CLASSIFICATION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Minimum distinct-function roles of the same domain required to form a department (Spec §2.3). */
export const ROLE_CLASSIFICATION_MIN_DEPARTMENT_MEMBERS = 3

export const ROLE_CLASSIFICATION_SKILL_NAME = 'role-classification'
export const ROLE_SELECTION_SKILL_NAME = 'role-selection'

export type RoleClassificationTriggerReason = 'import' | 'startup' | 'periodic' | 'manual'

export interface RoleClassificationDispatchInput {
  readonly reason: RoleClassificationTriggerReason
  readonly prompt: string
  readonly skillDocPath: string
  readonly departmentsIndexPath: string
  readonly unclassifiedSkills: readonly RosterMemberRecord[]
}

export interface RoleClassificationDispatchResult {
  readonly ok: boolean
  readonly message?: string
}

export interface RoleClassificationCheckResult {
  readonly dispatched: boolean
  readonly reason:
    | 'dispatched'
    | 'no_unclassified_roles'
    | 'already_in_flight'
    | 'already_dispatched'
    | 'dispatch_unavailable'
    | 'dispatch_failed'
  readonly trigger: RoleClassificationTriggerReason
  readonly unclassifiedKeys: readonly string[]
  readonly message?: string
}

export interface RoleClassificationControllerDeps {
  readonly pluginRoot: string
  readonly promptRegistry: PromptRegistry
  readonly getConfig?: () => Promise<FlowDeckConfigV1> | FlowDeckConfigV1
  readonly getWorkspaceDir?: () => string | null
  readonly isDispatchEnabled?: () => boolean | Promise<boolean>
  readonly dispatchTask?: (input: RoleClassificationDispatchInput) => Promise<RoleClassificationDispatchResult>
  readonly onDispatchedNotice?: (info: {
    readonly trigger: RoleClassificationTriggerReason
    readonly unclassifiedKeys: readonly string[]
    readonly message: string
  }) => void | Promise<void>
  readonly checkIntervalMs?: number
  readonly log?: (message: string) => void
}

export interface RoleClassificationController {
  checkAndDispatch(trigger: RoleClassificationTriggerReason): Promise<RoleClassificationCheckResult>
  startPeriodicCheck(): void
  stopPeriodicCheck(): void
  isPeriodicCheckRunning(): boolean
  resetDedup(): void
  dispose(): void
}

/**
 * Returns Member Skills that are not yet recorded in `<dataDir>/prompts/departments.json`
 * (neither inside any department's `members` nor inside `other`).
 */
export function findUnclassifiedMemberSkills(
  storedIndex: DepartmentIndex | null,
  memberSkills: readonly RosterMemberRecord[],
): RosterMemberRecord[] {
  if (memberSkills.length === 0) return []
  if (!storedIndex) return [...memberSkills]

  const classifiedKeys = new Set<string>()
  for (const dept of storedIndex.departments) {
    for (const member of dept.members) {
      classifiedKeys.add(member.key)
    }
  }
  for (const other of storedIndex.other) {
    classifiedKeys.add(other.key)
  }

  return memberSkills.filter((skill) => !classifiedKeys.has(skill.key))
}

/**
 * Resolves the bundled `role-classification` SKILL.md path inside the plugin tree.
 */
export function resolveRoleClassificationSkillPath(pluginRoot: string, lang: 'zh' | 'en' = 'zh'): string {
  const dir = lang === 'en' ? 'skills' : 'skills-zh'
  return path.join(path.resolve(pluginRoot), dir, ROLE_CLASSIFICATION_SKILL_NAME, 'SKILL.md')
}

/**
 * Resolves the bundled `role-selection` SKILL.md path inside the plugin tree.
 */
export function resolveRoleSelectionSkillPath(pluginRoot: string, lang: 'zh' | 'en' = 'zh'): string {
  const dir = lang === 'en' ? 'skills' : 'skills-zh'
  return path.join(path.resolve(pluginRoot), dir, ROLE_SELECTION_SKILL_NAME, 'SKILL.md')
}

/**
 * Builds the task prompt for the independent Role Classification task (Spec §2.3).
 * Pure Markdown + file paths — works even when the target engine has no native skill mechanism.
 */
export function buildRoleClassificationTaskPrompt(input: {
  readonly skillDocPath: string
  readonly departmentsIndexPath: string
  readonly unclassifiedSkills: readonly RosterMemberRecord[]
  readonly existingIndex: DepartmentIndex | null
}): string {
  const skillLines = input.unclassifiedSkills.map((s) => {
    const desc = s.description ? ` — ${s.description}` : ''
    return `- \`${s.key}\` (${s.name})：\`${s.personaPath}\`${desc}`
  })
  const existingDeptSummary =
    input.existingIndex && input.existingIndex.departments.length > 0
      ? input.existingIndex.departments
          .map((d) => `${d.name} (${d.id}, ${d.members.length} 成员)`)
          .join('、')
      : '无'

  return [
    `# FlowDeck 角色分类任务（${ROLE_CLASSIFICATION_SKILL_NAME}）`,
    '',
    `请严格按 \`${input.skillDocPath}\` 的步骤执行角色分类（即使当前引擎无原生 skill 机制，也请直接读取该 Markdown 文件并照步骤执行）。`,
    '',
    '## 索引与硬性规则',
    `- 部门索引文件：\`${input.departmentsIndexPath}\``,
    `- 现有部门：${existingDeptSummary}`,
    `- 成部门槛：${ROLE_CLASSIFICATION_MIN_DEPARTMENT_MEMBERS} 个以上同类且功能不同的角色成一个部门，其余留在 \`other\`（「其他」）。`,
    '- 每个部门须同时产出中文 `scopeTerms` 与英文 `scopeTermsEn`（英文用 3–8 个领域复合词，禁用 build/test/fix 等工程泛词；详见技能文档）。',
    '- 红线：绝不修改、重命名或删除任何用户角色 `.md` 文件，只写部门索引 JSON。',
    '',
    `## 本次未归类角色（共 ${input.unclassifiedSkills.length} 个）`,
    ...skillLines,
    '',
    '完成后请原子更新部门索引文件，并输出简短归类结果汇总。',
  ].join('\n')
}

export function createRoleClassificationController(
  deps: RoleClassificationControllerDeps,
): RoleClassificationController {
  const intervalMs =
    typeof deps.checkIntervalMs === 'number' &&
    Number.isFinite(deps.checkIntervalMs) &&
    deps.checkIntervalMs > 0
      ? Math.floor(deps.checkIntervalMs)
      : ROLE_CLASSIFICATION_CHECK_INTERVAL_MS

  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight = false
  let disposed = false
  let lastDispatchedSignature: string | null = null

  async function checkAndDispatch(
    trigger: RoleClassificationTriggerReason,
  ): Promise<RoleClassificationCheckResult> {
    if (disposed) {
      return {
        dispatched: false,
        reason: 'dispatch_unavailable',
        trigger,
        unclassifiedKeys: [],
      }
    }

    if (inFlight) {
      return {
        dispatched: false,
        reason: 'already_in_flight',
        trigger,
        unclassifiedKeys: [],
      }
    }

    inFlight = true
    try {
      const config = deps.getConfig ? await Promise.resolve(deps.getConfig()) : null
      const workspaceDir = deps.getWorkspaceDir ? deps.getWorkspaceDir() : null
      const [storedIndex, roster] = await Promise.all([
        deps.promptRegistry.readStoredDepartmentIndex(),
        deps.promptRegistry.loadRoster({
          config,
          workspaceDir,
          forceReload: true,
        }),
      ])

      const unclassified = findUnclassifiedMemberSkills(storedIndex, roster.memberSkills)
      const unclassifiedKeys = unclassified.map((u) => u.key).sort()

      if (unclassified.length === 0) {
        lastDispatchedSignature = null
        return {
          dispatched: false,
          reason: 'no_unclassified_roles',
          trigger,
          unclassifiedKeys: [],
        }
      }

      const signature = unclassifiedKeys.join(',')
      if (trigger !== 'manual' && lastDispatchedSignature === signature) {
        return {
          dispatched: false,
          reason: 'already_dispatched',
          trigger,
          unclassifiedKeys,
        }
      }

      const enabled = deps.isDispatchEnabled
        ? await Promise.resolve(deps.isDispatchEnabled()).catch(() => false)
        : true
      if (!enabled || !deps.dispatchTask) {
        return {
          dispatched: false,
          reason: 'dispatch_unavailable',
          trigger,
          unclassifiedKeys,
        }
      }

      const skillDocPath = resolveRoleClassificationSkillPath(deps.pluginRoot, 'zh')
      const prompt = buildRoleClassificationTaskPrompt({
        skillDocPath,
        departmentsIndexPath: deps.promptRegistry.departmentsIndexPath,
        unclassifiedSkills: unclassified,
        existingIndex: storedIndex,
      })

      const res = await deps.dispatchTask({
        reason: trigger,
        prompt,
        skillDocPath,
        departmentsIndexPath: deps.promptRegistry.departmentsIndexPath,
        unclassifiedSkills: unclassified,
      })

      if (!res.ok) {
        deps.log?.(`[flowdeck] role-classification dispatch failed (${trigger}): ${res.message ?? 'unknown'}`)
        return {
          dispatched: false,
          reason: 'dispatch_failed',
          trigger,
          unclassifiedKeys,
          message: res.message,
        }
      }

      lastDispatchedSignature = signature
      const noticeMessage = `发现 ${unclassified.length} 个未归类角色，已自动派发角色分类任务；完成后可在设置页改名、解散或挪动成员`
      await Promise.resolve(
        deps.onDispatchedNotice?.({
          trigger,
          unclassifiedKeys,
          message: noticeMessage,
        }),
      ).catch(() => {})

      return {
        dispatched: true,
        reason: 'dispatched',
        trigger,
        unclassifiedKeys,
        message: noticeMessage,
      }
    } finally {
      inFlight = false
    }
  }

  function stopPeriodicCheck(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  function startPeriodicCheck(): void {
    if (disposed || timer !== null) return
    timer = setInterval(() => {
      void checkAndDispatch('periodic').catch(() => {})
    }, intervalMs)
    timer.unref?.()
  }

  return {
    checkAndDispatch,
    startPeriodicCheck,
    stopPeriodicCheck,
    isPeriodicCheckRunning: () => timer !== null,
    resetDedup: () => {
      lastDispatchedSignature = null
    },
    dispose(): void {
      disposed = true
      stopPeriodicCheck()
    },
  }
}
