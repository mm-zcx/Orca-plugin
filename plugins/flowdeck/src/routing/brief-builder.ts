/**
 * Offline `--spec-file` (`FLOWDECK-META v3`), `plan.json` v3, compact `coordinator-pack.md`,
 * ultra-lean Coordinator startup prompt, Path B standalone Role Brief, and atomic plan
 * directory materialization with 7-day TTL / 200-plan cap GC (ADR-0009 §3, ADR-0010 §4).
 *
 * Strictly ZERO `node:child_process` imports; command builders are pure defaults and
 * injectable so `src/orca-compat/orchestration-templates.ts` can be wired cleanly.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  ActiveLeanCodingLevel,
  CoordinatorHandoffFile,
  CoordinatorHandoffOpenGate,
  CoordinatorHandoffRecord,
  CoordinatorHandoffTaskSummary,
  FidelityAdjustment,
  HostKind,
  LeanCodingLevel,
  OrcaAgentCatalog,
  PlanDependencyEdge,
  PlanPrincipleChecklistResult,
  PlanRunRecord,
  RoutingDecision,
  TicketAssignmentKind,
  TrackId,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { atomicWriteJson, atomicWriteText } from './atomic-fs.ts'
import {
  COORDINATOR_HANDBOOK_MAX_CHARS,
  COORDINATOR_OBJECTIVE_MAX_CHARS,
  COORDINATOR_PROMPT_MAX_BYTES,
  COORDINATOR_PROMPT_MAX_CHARS,
  FLOWDECK_META_MAX_BYTES,
  LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA,
  LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER,
  LEAN_CODING_BRIEF_MAX_BYTES_WRITER,
  PATH_B_ROLE_BRIEF_MAX_BYTES,
  PATH_B_TICKET_CONTEXT_MAX_BYTES,
  ROLE_BRIEF_MAX_PERSONA_BYTES,
  SPEC_FILE_MAX_BYTES,
  SPEC_TICKET_CONTEXT_MAX_BYTES,
  maxCoordinatorPackChars,
  sliceUtf8Prefix,
  sliceUtf8Suffix,
  utf8ByteLength,
} from './budgets.ts'
import { evaluateRouteFidelity, type CompiledFallbackChain } from './fallback-router.ts'
import {
  DECISION_WAIT_TASK_TITLE,
  EDGE_LABEL_ARTIFACT,
  extractDeclaredChecks,
  extractReadonlyWaypoints,
  formatPlanPrinciplesSection,
} from './plan-principles.ts'
import type { WorkspaceManifestResult } from './workspace-manifest.ts'

export const FLOWDECK_META_VERSION = 3 as const
export const SUPPORTED_LEGACY_TAR_META_VERSIONS: readonly number[] = Object.freeze([1, 2])
export const PLAN_SCHEMA_VERSION = 3 as const
export const PLANS_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const PLANS_MAX_COUNT = 200

export const FLOWDECK_META_LINE_RE = /^<!-- FLOWDECK-META: (\{.*\}) -->$/
export const TAR_META_LINE_RE = /^<!-- TAR-META: (\{.*\}) -->$/

/**
 * First instruction line in Worker task specs/briefs telling the Worker to stop immediately
 * and report "归错部门" when the ticket does not belong to it (Spec §4.3, ADR-0015).
 */
export const WRONG_DEPARTMENT_STOP_LINE =
  '这张票不归你（不需要你的成员 skill）时，不要绕，直接回报，原因写归错部门。'

/**
 * Fixed instruction line telling Department Roles and Track Default Agents to invoke
 * the `role-selection` skill before starting work (Spec §2.4, ADR-0016).
 */
export const ROLE_SELECTION_INSTRUCTION_LINE =
  '- 角色选择：开工前先调用 `role-selection` skill（无原生 skill 机制时直接按 `skills-zh/role-selection/SKILL.md` 步骤读取部门索引执行），按任务决定要加载的成员 skill 并在回报里写明用了谁。'

export const READONLY_GUARDRAIL_LINE =
  '- 只读护栏：先用只读工作区地图定位；地图没列到的路径，用检索工具查到再用，禁止凭记忆臆造路径或修改代码。'

/**
 * Embedded 5-Step Failover Iron Rules (`~650 chars`, ADR-0009 §3.3, Q3=A).
 */
export const EMBEDDED_FAILOVER_IRON_RULES: readonly string[] = Object.freeze([
  '1. 双源取证：Worker 失败或 escalation 后先跑 `worker-show --dispatch <id> --json --full` 与 `worker-read --dispatch <id> --json --limit 10`（或读 Mailbox），严禁凭单句报错盲判。',
  '2. uncertain 硬停：命中 `starting`/`outcome_unknown`/`unverifiable`/`providerRetrying`/`modelWait` 严禁 `--retry-of` 与写冷却。',
  '3. 业务失败不冷却：`worker_done --outcome failed`/`contextFull`/`cancelled`/`agentWait` 属业务结果，不切备用、不写冷却。',
  '4. 先报冷却再重试：确认为额度/429/认证/不可用后先调 `flowdeck_routing(action="cooldown_set", ...)`，再执行 `retry-1`（仅 `worker_workspace_gone` 改用 `retry-recreate`；放弃或 `worker-abandon` 时显式 `worker-release`）。',
  '5. 耗尽/3次熔断硬门控(Q3=A)：`retry-1` 失败读 `plan.json`；备用链耗尽或 Orca Task 跨 Agent `failure_count>=3`(`circuit_broken`) 时，严禁切未配置随机 Agent 或新建替代 Task 绕过（协调者备用链用尽同样止损停等，绝不切未配置引擎），须立即止损释放残留终端并通过 Decision Gate 等人工拍板；波间新冷却先查 `flowdeck_routing(action="health")`。',
])

export const COORDINATOR_HANDBOOK_HEADING = '## 4. 协调者手册'

/**
 * Embedded 15-item Coordinator Handbook (one item per line, total section <= 2,400 chars).
 * Spec §6.2 & §6.3, amended by T1 real-launch verification finding #2 (item 7) and
 * acceptance-install command checklist (item 13; plugin never calls `orca plugin install`).
 */
export const COORDINATOR_HANDBOOK_ITEMS: readonly string[] = Object.freeze([
  '1. 先读协调者包的第 1 节；有阻止项就什么都不跑。',
  '2. 所有写入都在子工作树里做，不在已安装插件读取的工作区里写（以 `orca plugin list --json` 的 `source.reference` 为准）。',
  '3. 开工顺序：集成分支和它的工作树、`run-create`、「等待裁决」任务、写 `run.json`，然后才启动第一批就绪票。',
  '4. 每收到 `worker_done` 走六步：重跑声明的检查→通过才 `--no-ff` 合回集成分支并再跑检查→关地图票解锁下游→对照 `frontierOnly` 与 `task-list --ready`→启动无阻塞就绪票至并发上限→停下等唤醒。',
  '5. 检查没过：不合回，不关票；用 `orca orchestration send --to dispatch:<id>` 把输出交回原 Worker，最多两轮；还不行就停下报告让维护者选。',
  '6. 合并冲突：先让原 Worker 把集成分支合进它自己的分支并重跑检查；做不了才停下报告。',
  '7. `orca orchestration run-current --json` 里没有这次运行的 id，就已经不是这次运行的协调者（`run-create` 不会解开会话的其他绑定，不能只看是否为空）；不建任务、不派发、不答决策门。',
  '8. 问决定用选择题，一轮问完，每题带推荐答案；问题和结论放在这一轮最后一段文字里。',
  '9. Worker 在跑时在对话里问维护者，记到「等待裁决」任务上；没有活动 Worker 时用 `gate-create` 再 `gate-resolve`。',
  '10. 维护者做过的决定必须落盘（决策门记录或票的评论），交接后不再重复提问。',
  '11. 新工作树第一步装依赖，命令写在票规格里且带目录（本仓为 `cd packages/flowdeck && npm ci`；根目录无依赖，跑 `npm ci` 会报 `EUSAGE`）；开工前先在一个新工作树里跑通一遍。',
  '12. `AGENTS.md` 的规则块是插件生成的；发现意外改动先 `git status` 和 `git diff` 查来源，不提交也不还原，写进报告。',
  '13. 先安装再请验收（只在内容哈希变化时装，不为改来源路径卸载）：在集成工作区跑 `npm run gen:contract -- --check`、`npm run build:panel`、`npm run test:scripts`、`npm run test:panel`、`npm run check`、`npm run inspect`、`orca plugin test plugins/flowdeck`（不带 `--environment local`）；比对 `orca plugin inspect plugins/flowdeck --json` 的 `result.contentHash` 与 `orca plugin list --json` 的 `source.contentHash`；不同则执行 `orca plugin install <集成工作区绝对路径>/plugins/flowdeck --json`，退出码 3 把 `--approve <指纹>` 原样交给维护者；核对 `status` 为 `running` 且哈希一致（面板未开则重新打开 FlowDeck 面板），确认 `flowdeck_context` 有应答后再发验收报告。',
  '14. 合回 `main`、推送、清理工作树和分支，各自都要维护者明确要求（可合并成一次提问），清理放在合回 `main` 和验收安装之后。',
  '15. 归错部门或 skill 加载不对：归错部门时停下该票并报告，不自己改归属、不自建替代任务，等维护者改归属重派（取消旧任务）；skill 加载不对只给原 Worker 补一句话（`orca orchestration send --to dispatch:<id>`），不新建任务。',
])

export function formatCoordinatorHandbookSection(maxChars?: number): {
  lines: string[]
  trimmed: boolean
} {
  const fullLines = [COORDINATOR_HANDBOOK_HEADING, ...COORDINATOR_HANDBOOK_ITEMS]
  const cap =
    typeof maxChars === 'number' && Number.isFinite(maxChars)
      ? Math.min(COORDINATOR_HANDBOOK_MAX_CHARS, Math.max(0, Math.floor(maxChars)))
      : COORDINATOR_HANDBOOK_MAX_CHARS
  const fullText = fullLines.join('\n')
  if (fullText.length <= cap) {
    return { lines: fullLines, trimmed: false }
  }

  const notice = '> （协调者手册因预算裁剪，完整 15 条见规格 6.2）'
  const kept: string[] = [COORDINATOR_HANDBOOK_HEADING]
  let used = COORDINATOR_HANDBOOK_HEADING.length
  const noticeCost = 1 + notice.length

  for (const item of COORDINATOR_HANDBOOK_ITEMS) {
    const nextUsed = used + 1 + item.length
    if (nextUsed + noticeCost <= cap) {
      kept.push(item)
      used = nextUsed
    } else {
      break
    }
  }

  if (used + noticeCost <= cap) {
    kept.push(notice)
  }
  return { lines: kept, trimmed: true }
}

const BARE_SAFE_ARG_RE = /^[A-Za-z0-9_./:@+=,-]+$/

export function shellQuoteArg(arg: string): string {
  const text = String(arg ?? '')
  if (text && BARE_SAFE_ARG_RE.test(text)) return text
  return `'${text.replace(/'/g, `'\\''`)}'`
}

export function formatShellCommand(command: string, args: string[] = []): string {
  return [command, ...args].map(shellQuoteArg).join(' ')
}

export function sanitizeSingleLine(raw: unknown, maxLen = 120): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<!--|-->/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : cleaned
}

// ---------------------------------------------------------------------------
// 1. Structured-Boundary Truncation Algorithms (ADR-0010 §4.2)
// ---------------------------------------------------------------------------

/**
 * Truncate Role Persona Markdown cleanly at Markdown heading boundaries (`/^#{1,3}\s+/m`)
 * to `<= maxBytes` (`ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`) with UTF-8 safety and trailing
 * read-only path pointer.
 */
export function truncatePersonaMarkdown(
  personaMarkdown: string,
  personaPath?: string | null,
  maxBytes: number = ROLE_BRIEF_MAX_PERSONA_BYTES,
): { text: string; truncated: boolean } {
  const trimmed = String(personaMarkdown ?? '').trim()
  if (!trimmed) return { text: '', truncated: false }
  if (utf8ByteLength(trimmed) <= maxBytes) {
    return { text: trimmed, truncated: false }
  }

  const pointer = personaPath
    ? `\n\n> _(Role persona truncated to 3 KiB budget; full persona: \`${personaPath}\`)_`
    : '\n\n> _(Role persona truncated to 3 KiB budget)_'
  const pointerBytes = utf8ByteLength(pointer)
  const contentBudget = Math.max(64, maxBytes - pointerBytes)

  // Split at Markdown heading boundaries (`# `, `## `, `### `)
  const sections = trimmed.split(/(?=^#{1,3}\s+)/m).filter((s) => s.length > 0)
  let accumulated = ''

  for (const sec of sections) {
    const candidate = accumulated ? `${accumulated}\n\n${sec.trimEnd()}` : sec.trimEnd()
    if (utf8ByteLength(candidate) <= contentBudget) {
      accumulated = candidate
    } else {
      break
    }
  }

  if (!accumulated) {
    // Even the first section exceeds contentBudget -> UTF-8 safe backtrack to newline or sentence boundary
    let sliced = sliceUtf8Prefix(trimmed, contentBudget)
    const lastNewline = sliced.lastIndexOf('\n')
    const lastCnPeriod = sliced.lastIndexOf('。')
    const lastEnPeriod = sliced.lastIndexOf('. ')
    const cut = Math.max(lastNewline, lastCnPeriod >= 0 ? lastCnPeriod + 1 : -1, lastEnPeriod >= 0 ? lastEnPeriod + 1 : -1)
    if (cut > Math.floor(sliced.length * 0.4)) {
      sliced = sliced.slice(0, cut)
    }
    accumulated = sliced.trimEnd()
  }

  let combined = `${accumulated}${pointer}`
  if (utf8ByteLength(combined) > maxBytes) {
    const safePrefix = sliceUtf8Prefix(accumulated, Math.max(0, maxBytes - pointerBytes)).trimEnd()
    combined = `${safePrefix}${pointer}`
    if (utf8ByteLength(combined) > maxBytes) {
      combined = sliceUtf8Prefix(combined, maxBytes)
    }
  }

  return { text: combined, truncated: true }
}

/**
 * Middle-truncation for Ticket Context bodies (ADR-0010 §4.2):
 * Preserves first 65% + last 25% of remaining byte budget, replacing the middle with
 * a read-only `flowdeck_issue_get(key="<key>", body="full")` pointer.
 */
export function truncateTicketBodyMiddle(
  body: string,
  ticketKey: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const trimmed = String(body ?? '').trim()
  if (!trimmed) return { text: '', truncated: false }
  if (utf8ByteLength(trimmed) <= maxBytes) {
    return { text: trimmed, truncated: false }
  }

  const safeKey = sanitizeSingleLine(ticketKey, 32) || 'unknown'
  const marker = `\n\n… _(正文超出体积预算已省略，完整内容请调用 \`flowdeck_issue_get(key="${safeKey}", body="full")\` 读取)_ …\n\n`
  const markerBytes = utf8ByteLength(marker)
  if (maxBytes <= markerBytes + 16) {
    return { text: sliceUtf8Prefix(trimmed, maxBytes), truncated: true }
  }

  const usable = maxBytes - markerBytes
  const headBudget = Math.floor(usable * 0.65)
  const tailBudget = Math.max(0, Math.floor(usable * 0.25))

  const head = sliceUtf8Prefix(trimmed, headBudget).trimEnd()
  const tail = tailBudget > 0 ? sliceUtf8Suffix(trimmed, tailBudget).trimStart() : ''
  let stitched = `${head}${marker}${tail}`

  if (utf8ByteLength(stitched) > maxBytes) {
    const overflow = utf8ByteLength(stitched) - maxBytes
    const trimmedHead = sliceUtf8Prefix(head, Math.max(0, utf8ByteLength(head) - overflow)).trimEnd()
    stitched = `${trimmedHead}${marker}${tail}`
  }
  return { text: stitched, truncated: true }
}

// ---------------------------------------------------------------------------
// 2. `FLOWDECK-META v3` Formatting & Dual Parser (v3 + Legacy `TAR-META v1|v2`)
// ---------------------------------------------------------------------------

export interface FlowDeckMetaV3 {
  v: 3
  planId: string
  ticketKey: string
  roleKey: string
  track: TrackId | string
  isolation: WorkspaceIsolation
  writeTools: boolean
  plannedPrimary: string
  selectedAgent: string
  selectedModel: string
  selectedEffort: string
  routingDecision: RoutingDecision | string
  hopIndex: number
  leanLevel?: ActiveLeanCodingLevel
}

export interface ParsedSpecMeta {
  format: 'flowdeck' | 'tar'
  v: number
  planId?: string
  ticketKey?: string
  planTaskId?: string
  roleKey?: string
  track?: string
  isolation?: string
  writeTools?: boolean
  plannedPrimary?: string
  plannedPrimaryAgent?: string
  selectedAgent?: string
  selectedModel?: string
  selectedEffort?: string
  routingDecision?: string
  hopIndex?: number
  leanLevel?: ActiveLeanCodingLevel
  raw: Record<string, unknown>
}

function isActiveLeanLevel(value: unknown): value is ActiveLeanCodingLevel {
  return value === 'lite' || value === 'full' || value === 'ultra'
}

export function formatFlowDeckMetaComment(input: {
  planId?: string
  ticketKey: string
  roleKey?: string
  track?: TrackId | string
  isolation?: WorkspaceIsolation
  writeTools?: boolean
  plannedPrimary?: string
  selectedAgent?: string
  selectedModel?: string
  selectedEffort?: string
  routingDecision?: RoutingDecision | string
  hopIndex?: number
  leanLevel?: LeanCodingLevel
}): { payload: FlowDeckMetaV3; line: string } {
  const clean = (v: unknown, max = 160): string => sanitizeSingleLine(v, max)
  const selectedAgent = clean(input.selectedAgent || input.plannedPrimary, 48) || 'claude'
  const plannedPrimary = clean(input.plannedPrimary || selectedAgent, 48) || selectedAgent

  const payload: FlowDeckMetaV3 = {
    v: FLOWDECK_META_VERSION,
    planId: clean(input.planId, 80),
    ticketKey: clean(input.ticketKey, 48),
    roleKey: clean(input.roleKey, 128),
    track: clean(input.track, 32) || 'balanced',
    isolation: input.isolation === 'new-child' ? 'new-child' : 'current',
    writeTools: Boolean(input.writeTools),
    plannedPrimary,
    selectedAgent,
    selectedModel: clean(input.selectedModel, 160) || 'auto',
    selectedEffort: clean(input.selectedEffort, 32) || 'auto',
    routingDecision: clean(input.routingDecision, 32) || 'primary',
    hopIndex: typeof input.hopIndex === 'number' && Number.isInteger(input.hopIndex) && input.hopIndex >= 0
      ? input.hopIndex
      : 0,
    ...(isActiveLeanLevel(input.leanLevel) ? { leanLevel: input.leanLevel } : {}),
  }

  let line = `<!-- FLOWDECK-META: ${JSON.stringify(payload)} -->`
  if (utf8ByteLength(line) > FLOWDECK_META_MAX_BYTES) {
    payload.selectedModel = payload.selectedModel.slice(0, 64)
    payload.roleKey = payload.roleKey.slice(0, 64)
    payload.planId = payload.planId.slice(0, 48)
    line = `<!-- FLOWDECK-META: ${JSON.stringify(payload)} -->`
  }
  if (utf8ByteLength(line) > FLOWDECK_META_MAX_BYTES) {
    payload.selectedModel = payload.selectedModel.slice(0, 32)
    payload.roleKey = payload.roleKey.slice(0, 32)
    payload.planId = payload.planId.slice(0, 24)
    line = `<!-- FLOWDECK-META: ${JSON.stringify(payload)} -->`
  }

  return { payload, line }
}

/**
 * Parses both `<!-- FLOWDECK-META: {"v":3,...} -->` and legacy `<!-- TAR-META: {"v":1|2,...} -->`.
 */
export function parseSpecMeta(markdown: string): ParsedSpecMeta | null {
  if (typeof markdown !== 'string' || !markdown) return null
  const lines = markdown.split(/\r?\n/)
  const limit = Math.min(lines.length, 6)

  for (let i = 0; i < limit; i += 1) {
    const trimmed = lines[i].trim()
    const fdMatch = FLOWDECK_META_LINE_RE.exec(trimmed)
    if (fdMatch) {
      try {
        const parsed = JSON.parse(fdMatch[1]) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.v === FLOWDECK_META_VERSION) {
          return {
            format: 'flowdeck',
            v: FLOWDECK_META_VERSION,
            planId: typeof parsed.planId === 'string' ? parsed.planId : undefined,
            ticketKey: typeof parsed.ticketKey === 'string' ? parsed.ticketKey : undefined,
            roleKey: typeof parsed.roleKey === 'string' ? parsed.roleKey : undefined,
            track: typeof parsed.track === 'string' ? parsed.track : undefined,
            isolation: typeof parsed.isolation === 'string' ? parsed.isolation : undefined,
            writeTools: typeof parsed.writeTools === 'boolean' ? parsed.writeTools : undefined,
            plannedPrimary: typeof parsed.plannedPrimary === 'string' ? parsed.plannedPrimary : undefined,
            selectedAgent: typeof parsed.selectedAgent === 'string' ? parsed.selectedAgent : undefined,
            selectedModel: typeof parsed.selectedModel === 'string' ? parsed.selectedModel : undefined,
            selectedEffort: typeof parsed.selectedEffort === 'string' ? parsed.selectedEffort : undefined,
            routingDecision: typeof parsed.routingDecision === 'string' ? parsed.routingDecision : undefined,
            hopIndex: typeof parsed.hopIndex === 'number' ? parsed.hopIndex : undefined,
            leanLevel: isActiveLeanLevel(parsed.leanLevel) ? parsed.leanLevel : undefined,
            raw: parsed,
          }
        }
      } catch {
        return null
      }
    }

    const tarMatch = TAR_META_LINE_RE.exec(trimmed)
    if (tarMatch) {
      try {
        const parsed = JSON.parse(tarMatch[1]) as Record<string, unknown>
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          typeof parsed.v === 'number' &&
          SUPPORTED_LEGACY_TAR_META_VERSIONS.includes(parsed.v)
        ) {
          return {
            format: 'tar',
            v: parsed.v,
            planId: typeof parsed.planId === 'string' ? parsed.planId : undefined,
            planTaskId: typeof parsed.planTaskId === 'string' ? parsed.planTaskId : undefined,
            roleKey: typeof parsed.roleKey === 'string' ? parsed.roleKey : undefined,
            track: typeof parsed.track === 'string' ? parsed.track : undefined,
            isolation: typeof parsed.isolation === 'string' ? parsed.isolation : undefined,
            writeTools: typeof parsed.writeTools === 'boolean' ? parsed.writeTools : undefined,
            plannedPrimary:
              typeof parsed.plannedPrimaryAgent === 'string'
                ? parsed.plannedPrimaryAgent
                : typeof parsed.plannedAgent === 'string'
                  ? parsed.plannedAgent
                  : undefined,
            plannedPrimaryAgent:
              typeof parsed.plannedPrimaryAgent === 'string' ? parsed.plannedPrimaryAgent : undefined,
            selectedAgent:
              typeof parsed.selectedAgent === 'string'
                ? parsed.selectedAgent
                : typeof parsed.plannedAgent === 'string'
                  ? parsed.plannedAgent
                  : undefined,
            selectedModel:
              typeof parsed.selectedModel === 'string'
                ? parsed.selectedModel
                : typeof parsed.plannedModel === 'string'
                  ? parsed.plannedModel
                  : undefined,
            selectedEffort:
              typeof parsed.selectedEffort === 'string'
                ? parsed.selectedEffort
                : typeof parsed.plannedEffort === 'string'
                  ? parsed.plannedEffort
                  : undefined,
            routingDecision:
              typeof parsed.routingDecision === 'string' ? parsed.routingDecision : undefined,
            hopIndex: typeof parsed.hopIndex === 'number' ? parsed.hopIndex : undefined,
            raw: parsed,
          }
        }
      } catch {
        return null
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 2b. Differential Role Persona Lean Coding Discipline Injection (ADR-0012 §3)
// ---------------------------------------------------------------------------

export type LeanCodingRoleCategory =
  | 'research_docs'
  | 'architect'
  | 'review_diagnosis'
  | 'writer'
  | 'readonly_custom'

export function classifyLeanCodingRoleCategory(
  roleKey: string,
  options?: { writeTools?: boolean },
): LeanCodingRoleCategory {
  const norm = String(roleKey ?? '').trim().toLowerCase()
  if (
    norm === 'researcher' ||
    norm === 'writer' ||
    norm.endsWith('/researcher') ||
    norm.endsWith('/writer')
  ) {
    return 'research_docs'
  }
  if (norm === 'architect' || norm.endsWith('/architect')) {
    return 'architect'
  }
  if (
    norm === 'reviewer' ||
    norm === 'debugger' ||
    norm.endsWith('/reviewer') ||
    norm.endsWith('/debugger')
  ) {
    return 'review_diagnosis'
  }
  if (
    norm === 'implementer' ||
    norm === 'tester' ||
    norm.endsWith('/implementer') ||
    norm.endsWith('/tester')
  ) {
    return 'writer'
  }
  if (options?.writeTools === false) {
    return 'readonly_custom'
  }
  return 'writer'
}

/**
 * Pure helper generating differential Lean Coding discipline prose by role responsibility
 * and active level (ADR-0012 §3):
 * - `'off'` -> `''` (`0 B`)
 * - Research & Docs (`researcher`, `writer`) -> `''` (`0 B`) at all levels
 * - Architecture (`architect`) -> `''` (`0 B`) at `lite`/`full`; `<= 200 B` at `ultra`
 * - Review & Diagnosis (`reviewer`, `debugger`) -> `<= 250 B`
 * - Code & Test Writers (`implementer`, `tester`, custom `writeTools: true` excl. `writer`) -> `<= 600 B`
 */
export function buildLeanCodingDisciplineSection(
  roleKey: string,
  level: LeanCodingLevel,
  options?: { writeTools?: boolean },
): string {
  if (!isActiveLeanLevel(level)) return ''

  const category = classifyLeanCodingRoleCategory(roleKey, options)
  if (category === 'research_docs' || category === 'readonly_custom') {
    return ''
  }

  if (category === 'architect') {
    if (level !== 'ultra') return ''
    const hint = [
      '## Lean Coding (ultra)',
      '- Challenge scope & premature abstractions before adding layers.',
      '- `/codebase-design` deep-module & seam freedom takes precedence over micro-minimalism.',
    ].join('\n')
    return utf8ByteLength(hint) <= LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA
      ? hint
      : sliceUtf8Prefix(hint, LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA)
  }

  if (category === 'review_diagnosis') {
    const checkLine =
      level === 'ultra'
        ? '- Flag bloat, dead code, missing `shortcut:` triggers, and challenge added scope/deps.'
        : level === 'full'
          ? '- Flag over-engineering, dead code, and `shortcut:` comments missing revisit triggers.'
          : '- Flag unnecessary abstractions/bloat and `shortcut:` comments missing revisit triggers.'
    const section = [
      `## Lean Coding (${level})`,
      checkLine,
      '- Never suppress Standards+Spec dual-axis review or root-cause verification.',
    ].join('\n')
    return utf8ByteLength(section) <= LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER
      ? section
      : sliceUtf8Prefix(section, LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER)
  }

  // Code & Test Writers (`<= 600 B`)
  const lines = [`## Lean Coding (${level})`]
  if (level === 'lite') {
    lines.push(
      '- Write minimal necessary code; avoid unrelated refactors. Never cut validations, error handling, or tests.',
    )
  } else if (level === 'full') {
    lines.push(
      '- Write minimal necessary code, reuse existing abstractions, and avoid unrelated refactors. Never cut validations, error handling, or tests.',
      '- Explicitly name skipped scope, uncovered edge cases, and risks.',
    )
  } else {
    lines.push(
      '- Challenge requirement, abstraction, and dependency necessity before coding; write minimal necessary code and reuse existing abstractions. Never cut validations, error handling, or tests.',
      '- Explicitly name skipped scope, uncovered edge cases, and risks.',
    )
  }
  lines.push(
    '- TDD precedence: when TDD is required, red→green test-first takes precedence; apply minimal-code discipline to the green implementation.',
    '- Mark deliberate simplifications verbatim: `shortcut: <compromise> — revisit when <trigger>`.',
  )
  const section = lines.join('\n')
  return utf8ByteLength(section) <= LEAN_CODING_BRIEF_MAX_BYTES_WRITER
    ? section
    : sliceUtf8Prefix(section, LEAN_CODING_BRIEF_MAX_BYTES_WRITER)
}

// ---------------------------------------------------------------------------
// 3. Offline `--spec-file` Builder (`<= 12,288 B`) & Path B Role Brief (`<= 8,192 B`)
// ---------------------------------------------------------------------------

function buildGuardrailsSection(
  ticketKey: string,
  writeTools: boolean,
  standalone: boolean,
  includeRoleSelection = false,
): string {
  const safeKey = sanitizeSingleLine(ticketKey, 32)
  const lines = ['## 工单与编排汇报护栏（必守）']
  lines.push(
    `1. 开工调用 \`flowdeck_context\`、\`flowdeck_issue_get(key="${safeKey}")\`、\`flowdeck_issue_report(key="${safeKey}")\`；`,
    `2. 结单前同步工单结论并再次调用 \`flowdeck_issue_report(key="${safeKey}")\`；`,
  )
  if (!standalone) {
    lines.push(
      '3. 完成后调用 `orca orchestration send --type worker_done --outcome succeeded|failed ...` 回报三句摘要。',
    )
  } else {
    lines.push('3. 完成后提交精炼结论：改动摘要、实测验证命令与结果、遗留风险。')
  }
  if (includeRoleSelection) {
    lines.push(ROLE_SELECTION_INSTRUCTION_LINE)
  }
  if (!writeTools) {
    lines.push(READONLY_GUARDRAIL_LINE)
  } else {
    lines.push('- 涉及代码变更时须实跑验证命令并附真实输出，严禁越界修改无关文件。')
  }
  return lines.join('\n')
}

function buildReadonlyManifestSection(manifest: WorkspaceManifestResult | null | undefined): string {
  if (!manifest || !manifest.injected) return ''
  const isMap =
    manifest.source === 'workspace-map' ||
    (Array.isArray(manifest.mapLines) && manifest.mapLines.length > 0)
  const lines = [isMap ? '## 只读工作区地图' : '## 只读工作区清单']
  if (Array.isArray(manifest.mapLines) && manifest.mapLines.length > 0) {
    lines.push(...manifest.mapLines)
  }
  if (manifest.files.length > 0) {
    lines.push(...manifest.files)
  }
  if (manifest.missingHintFiles.length > 0) {
    lines.push(`- 未命中路径：${manifest.missingHintFiles.map((f) => `\`${f}\``).join('、')}`)
  }
  if (manifest.omissionNotice) {
    lines.push(manifest.omissionNotice)
  } else if (manifest.truncated) {
    lines.push(`按与工单的匹配度选取，已省略其余范围（${manifest.truncatedReason ?? 'budget'}）`)
  }
  return lines.join('\n')
}

export interface BuildPlanSpecFileInput {
  planId: string
  ticketKey: string
  title: string
  body?: string
  url?: string
  files?: string[]
  declaredChecks?: string | readonly string[]
  installDepsCommand?: string | null
  integrationBranch?: string | null
  baseCommit?: string | null
  smartRoutingEffective: boolean
  leanCodingLevel?: LeanCodingLevel
  roleKey?: string
  roleName?: string
  assignmentKind?: TicketAssignmentKind
  departmentName?: string | null
  personaMarkdown?: string
  personaPath?: string | null
  track?: TrackId
  isolation?: WorkspaceIsolation
  writeTools?: boolean
  plannedPrimary?: string
  selectedAgent?: string
  selectedModel?: string
  selectedEffort?: string
  routingDecision?: RoutingDecision
  hopIndex?: number
  workspaceManifest?: WorkspaceManifestResult | null
}

export interface BuiltPlanSpecFile {
  taskTitle: string
  titleLine: string
  meta: FlowDeckMetaV3 | null
  metaLine: string | null
  markdown: string
  bytes: number
  leanDisciplineBytes: number
  personaTruncated: boolean
  bodyTruncated: boolean
  sha256: string
}

/**
 * Compile offline `--spec-file` (`specs/<key>.md`) strictly adhering to `SPEC_FILE_MAX_BYTES = 12,288 B`:
 * - Line 1 retains `[#<ticketKey>]` prefix for WorkRoute binding.
 * - Line 2 carries `FLOWDECK-META v3 <= 1,024 B` when `smartRoutingEffective === true` (omitted when `false`).
 * - Guardrails and differential Lean Coding discipline are reserved first and NEVER truncated.
 * - Role Persona is truncated at Markdown heading boundaries (`<= 3,072 B`).
 * - Ticket body is middle-truncated (`65% head + 25% tail`) with `flowdeck_issue_get(body="full")` pointer.
 */
export function buildPlanSpecFile(input: BuildPlanSpecFileInput): BuiltPlanSpecFile {
  const safeKey = sanitizeSingleLine(input.ticketKey, 32)
  const conciseTitle = sanitizeSingleLine(input.title, 96) || `Ticket #${safeKey}`
  const roleName = sanitizeSingleLine(input.roleName || input.roleKey || '', 48)
  const leanLevel: LeanCodingLevel = input.leanCodingLevel ?? 'off'
  const taskTitle =
    input.smartRoutingEffective && roleName
      ? `[#${safeKey}] [${roleName}] ${conciseTitle}`
      : `[#${safeKey}] ${conciseTitle}`
  const titleLine = `# ${taskTitle}`

  let meta: FlowDeckMetaV3 | null = null
  let metaLine: string | null = null
  if (input.smartRoutingEffective) {
    const formatted = formatFlowDeckMetaComment({
      planId: input.planId,
      ticketKey: safeKey,
      roleKey: input.roleKey ?? '',
      track: input.track ?? 'balanced',
      isolation: input.isolation ?? 'current',
      writeTools: input.writeTools === true,
      plannedPrimary: input.plannedPrimary ?? input.selectedAgent ?? 'claude',
      selectedAgent: input.selectedAgent ?? 'claude',
      selectedModel: input.selectedModel ?? 'auto',
      selectedEffort: input.selectedEffort ?? 'auto',
      routingDecision: input.routingDecision ?? 'primary',
      hopIndex: input.hopIndex ?? 0,
      leanLevel,
    })
    meta = formatted.payload
    metaLine = formatted.line
  }

  const headerBlock = metaLine ? `${titleLine}\n${metaLine}` : titleLine
  const guardrailsBlock = buildGuardrailsSection(
    safeKey,
    input.writeTools === true,
    false,
    input.smartRoutingEffective === true,
  )
  const leanBlock = buildLeanCodingDisciplineSection(input.roleKey ?? '', leanLevel, {
    writeTools: input.writeTools,
  })
  const leanDisciplineBytes = utf8ByteLength(leanBlock)

  // Persona section (strictly omitted when smartRoutingEffective === false)
  let personaBlock = ''
  let personaTruncated = false
  if (input.smartRoutingEffective && input.roleKey) {
    const personaHeader = `## 角色指令（\`${sanitizeSingleLine(input.roleKey, 96)}\`）\n`
    const personaBudget = Math.max(256, ROLE_BRIEF_MAX_PERSONA_BYTES - utf8ByteLength(personaHeader))
    const rawPersona =
      String(input.personaMarkdown ?? '').trim() ||
      `You are acting as ${roleName || input.roleKey} (${input.roleKey}).`
    const trunc = truncatePersonaMarkdown(rawPersona, input.personaPath, personaBudget)
    personaTruncated = trunc.truncated
    personaBlock = `${personaHeader}${trunc.text}`
  }

  // Manifest section (only when injected, already bounded <= 2,048 B)
  const manifestBlock = buildReadonlyManifestSection(input.workspaceManifest)

  // Compute remaining byte budget for Ticket Context (never starving wrong-dept stop line, guardrails, lean discipline, meta, persona, or manifest)
  const staticBlocks = [
    headerBlock,
    WRONG_DEPARTMENT_STOP_LINE,
    personaBlock,
    manifestBlock,
    leanBlock,
    guardrailsBlock,
  ].filter(Boolean)
  const separatorOverhead = (staticBlocks.length + 1) * 2 + 2 // '\n\n' joins + trailing '\n'
  const usedStaticBytes =
    staticBlocks.reduce((acc, s) => acc + utf8ByteLength(s), 0) + separatorOverhead
  const availableForContext = Math.min(
    SPEC_TICKET_CONTEXT_MAX_BYTES,
    Math.max(256, SPEC_FILE_MAX_BYTES - usedStaticBytes),
  )

  const isWritable = input.writeTools === true
  const assignmentDisp =
    input.assignmentKind === 'department'
      ? `部门：${sanitizeSingleLine(input.departmentName || roleName || input.roleKey || '', 48)}`
      : input.assignmentKind === 'member_skill'
        ? `成员 skill：${sanitizeSingleLine(roleName || input.roleKey || '', 48)}`
        : roleName
          ? `默认（${roleName}）`
          : '默认'

  const ctxMetaLines: string[] = [
    '## 目标',
    input.url
      ? `- [#${safeKey}] ${conciseTitle}（${sanitizeSingleLine(input.url, 200)}）`
      : `- [#${safeKey}] ${conciseTitle}`,
    '',
    '## 改动范围',
    Array.isArray(input.files) && input.files.length > 0
      ? `- ${input.files.slice(0, 20).map((f) => `\`${sanitizeSingleLine(f, 120)}\``).join('、')}`
      : '- 见下方工单正文范围说明',
    '',
    '## 归属',
    `- ${assignmentDisp} · 权限：${isWritable ? '可写（改代码）' : '只读'}`,
  ]

  if (isWritable) {
    const checksInfo = extractDeclaredChecks({
      body: input.body,
      declaredChecks: input.declaredChecks,
    })
    const boundedChecksText = checksInfo.valid
      ? utf8ByteLength(checksInfo.text) > 1_024
        ? `${sliceUtf8Prefix(checksInfo.text, 1_000).trimEnd()}…`
        : checksInfo.text
      : '（未声明：开工前须补齐检查命令与预期结果）'
    ctxMetaLines.push(
      '',
      '## 声明的检查',
      boundedChecksText,
      '',
      '## 第一步装依赖',
      input.installDepsCommand && input.installDepsCommand.trim()
        ? `- \`${sanitizeSingleLine(input.installDepsCommand, 160)}\``
        : '- 新工作树先进入对应依赖目录安装依赖后再跑检查。',
      '',
      '## 起点分支',
      input.integrationBranch && input.integrationBranch.trim()
        ? `- \`${sanitizeSingleLine(input.integrationBranch, 120)}\`${
            input.baseCommit && input.baseCommit.trim()
              ? `（起点提交：\`${sanitizeSingleLine(input.baseCommit, 40)}\`）`
              : ''
          }`
        : '- 集成分支（由启动命令 `--base-branch` 指定）',
      '',
      '## 回报格式',
      '- `worker_done` 正文按顺序写：做了什么；声明的检查每条命令真实结果（通过数/总数）；提交号；偏离规格的地方；没有验证的东西；交给协调者的事。',
    )
  } else {
    const wp = extractReadonlyWaypoints({
      title: input.title,
      body: input.body,
      files: input.files,
    })
    ctxMetaLines.push(
      '',
      '## 路标',
      wp.hasWaypoints
        ? `- ${wp.hints.slice(0, 12).map((h) => `\`${sanitizeSingleLine(h, 140)}\``).join('、')}`
        : '- （未提供显式路标，请先参考下方只读工作区地图定位）',
      '',
      '## 回报格式',
      '- `worker_done` 正文按顺序写：做了什么；核实到的事实与路径；未验证项；交给协调者的事。',
    )
  }

  ctxMetaLines.push('', '## 工单正文')
  const ctxPrefix = `${ctxMetaLines.join('\n')}\n\n`
  const bodyBudget = Math.max(128, availableForContext - utf8ByteLength(ctxPrefix))
  const rawBody = String(input.body ?? '').trim() || conciseTitle
  const bodyTrunc = truncateTicketBodyMiddle(rawBody, safeKey, bodyBudget)
  const contextBlock = `${ctxPrefix}${bodyTrunc.text}`

  const sections = [
    headerBlock,
    WRONG_DEPARTMENT_STOP_LINE,
    contextBlock,
    personaBlock,
    manifestBlock,
    leanBlock,
    guardrailsBlock,
  ].filter(Boolean)
  let markdown = `${sections.join('\n\n')}\n`

  // Final defensive hard clamp to guarantee <= SPEC_FILE_MAX_BYTES (12,288 B)
  if (utf8ByteLength(markdown) > SPEC_FILE_MAX_BYTES) {
    const excess = utf8ByteLength(markdown) - SPEC_FILE_MAX_BYTES
    const shrunkBodyBudget = Math.max(64, utf8ByteLength(bodyTrunc.text) - excess - 32)
    const shrunkBody = truncateTicketBodyMiddle(rawBody, safeKey, shrunkBodyBudget)
    const shrunkContext = `${ctxPrefix}${shrunkBody.text}`
    const rebuilt = [
      headerBlock,
      WRONG_DEPARTMENT_STOP_LINE,
      shrunkContext,
      personaBlock,
      manifestBlock,
      leanBlock,
      guardrailsBlock,
    ].filter(Boolean)
    markdown = `${rebuilt.join('\n\n')}\n`
  }

  const bytes = utf8ByteLength(markdown)
  const sha256 = crypto.createHash('sha256').update(markdown, 'utf8').digest('hex')

  return {
    taskTitle,
    titleLine,
    meta,
    metaLine,
    markdown,
    bytes,
    leanDisciplineBytes,
    personaTruncated,
    bodyTruncated: bodyTrunc.truncated,
    sha256,
  }
}

export interface BuildPathBRoleBriefInput {
  ticketKey: string
  title: string
  body?: string
  url?: string
  files?: string[]
  smartRoutingEffective: boolean
  leanCodingLevel?: LeanCodingLevel
  roleKey?: string
  roleName?: string
  personaMarkdown?: string
  personaPath?: string | null
  writeTools?: boolean
  workspaceManifest?: WorkspaceManifestResult | null
}

export interface BuiltPathBRoleBrief {
  markdown: string
  bytes: number
  leanDisciplineBytes: number
  personaTruncated: boolean
  bodyTruncated: boolean
}

/**
 * Compile Path B standalone local single-ticket Role Brief strictly `<= 8,192 B`
 * (`PATH_B_ROLE_BRIEF_MAX_BYTES`, ADR-0010 §4.1 #5).
 * When `smartRoutingEffective === false`, omits Role Persona and all routing keywords.
 */
export function buildPathBRoleBrief(input: BuildPathBRoleBriefInput): BuiltPathBRoleBrief {
  const safeKey = sanitizeSingleLine(input.ticketKey, 32)
  const conciseTitle = sanitizeSingleLine(input.title, 96) || `Ticket #${safeKey}`
  const roleName = sanitizeSingleLine(input.roleName || input.roleKey || '', 48)
  const leanLevel: LeanCodingLevel = input.leanCodingLevel ?? 'off'
  const titleLine =
    input.smartRoutingEffective && roleName
      ? `# [#${safeKey}] [${roleName}] ${conciseTitle}`
      : `# [#${safeKey}] ${conciseTitle}`

  const guardrailsBlock = buildGuardrailsSection(
    safeKey,
    input.writeTools !== false,
    true,
    input.smartRoutingEffective === true,
  )
  const leanBlock = buildLeanCodingDisciplineSection(input.roleKey ?? '', leanLevel, {
    writeTools: input.writeTools !== false,
  })
  const leanDisciplineBytes = utf8ByteLength(leanBlock)

  let personaBlock = ''
  let personaTruncated = false
  if (input.smartRoutingEffective && input.roleKey) {
    const personaHeader = `## 角色指令（\`${sanitizeSingleLine(input.roleKey, 96)}\`）\n`
    const personaBudget = Math.max(256, ROLE_BRIEF_MAX_PERSONA_BYTES - utf8ByteLength(personaHeader))
    const rawPersona =
      String(input.personaMarkdown ?? '').trim() ||
      `You are acting as ${roleName || input.roleKey} (${input.roleKey}).`
    const trunc = truncatePersonaMarkdown(rawPersona, input.personaPath, personaBudget)
    personaTruncated = trunc.truncated
    personaBlock = `${personaHeader}${trunc.text}`
  }

  const manifestBlock = buildReadonlyManifestSection(input.workspaceManifest)

  const staticBlocks = [
    titleLine,
    WRONG_DEPARTMENT_STOP_LINE,
    personaBlock,
    manifestBlock,
    leanBlock,
    guardrailsBlock,
  ].filter(Boolean)
  const overhead = (staticBlocks.length + 1) * 2 + 2
  const usedBytes = staticBlocks.reduce((acc, s) => acc + utf8ByteLength(s), 0) + overhead
  const contextBudget = Math.min(
    PATH_B_TICKET_CONTEXT_MAX_BYTES,
    Math.max(256, PATH_B_ROLE_BRIEF_MAX_BYTES - usedBytes),
  )

  const ctxPrefixLines = ['## 任务上下文']
  ctxPrefixLines.push(
    input.url ? `- 工单：#${safeKey}（${sanitizeSingleLine(input.url, 200)}）` : `- 工单：#${safeKey}`,
  )
  if (Array.isArray(input.files) && input.files.length > 0) {
    ctxPrefixLines.push(`- 范围：${input.files.slice(0, 15).map((f) => `\`${sanitizeSingleLine(f, 100)}\``).join('、')}`)
  }
  const ctxPrefix = `${ctxPrefixLines.join('\n')}\n\n`
  const bodyBudget = Math.max(128, contextBudget - utf8ByteLength(ctxPrefix))
  const rawBody = String(input.body ?? '').trim() || conciseTitle
  const bodyTrunc = truncateTicketBodyMiddle(rawBody, safeKey, bodyBudget)
  const contextBlock = `${ctxPrefix}${bodyTrunc.text}`

  const sections = [
    titleLine,
    WRONG_DEPARTMENT_STOP_LINE,
    contextBlock,
    personaBlock,
    manifestBlock,
    leanBlock,
    guardrailsBlock,
  ].filter(Boolean)
  let markdown = `${sections.join('\n\n')}\n`

  if (utf8ByteLength(markdown) > PATH_B_ROLE_BRIEF_MAX_BYTES) {
    const excess = utf8ByteLength(markdown) - PATH_B_ROLE_BRIEF_MAX_BYTES
    const shrunkBodyBudget = Math.max(64, utf8ByteLength(bodyTrunc.text) - excess - 32)
    const shrunkBody = truncateTicketBodyMiddle(rawBody, safeKey, shrunkBodyBudget)
    const shrunkCtx = `${ctxPrefix}${shrunkBody.text}`
    markdown = `${[
      titleLine,
      WRONG_DEPARTMENT_STOP_LINE,
      shrunkCtx,
      personaBlock,
      manifestBlock,
      leanBlock,
      guardrailsBlock,
    ].filter(Boolean).join('\n\n')}\n`
  }

  return {
    markdown,
    bytes: utf8ByteLength(markdown),
    leanDisciplineBytes,
    personaTruncated,
    bodyTruncated: bodyTrunc.truncated,
  }
}

// ---------------------------------------------------------------------------
// 4. Pure Command Template Builders (Injectable; Zero `node:child_process`)
// ---------------------------------------------------------------------------

export interface CommandTemplateBuilders {
  buildRunCreateCommand(opts: { objective: string; environment?: string; targetServer?: string }): string
  buildDecisionTaskCreateCommand?(opts: {
    title?: string
    environment?: string
    targetServer?: string
  }): string
  buildTaskCreateCommand(opts: {
    taskTitle: string
    specFile: string
    dependsOn?: string[]
    environment?: string
    targetServer?: string
  }): string
  buildWorkerStartCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    workspaceIsolation: WorkspaceIsolation
    baseBranch?: string | null
    taskIdPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
  buildRetryCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    taskIdPlaceholder: string
    retryOfPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
  buildRetryRecreateWorktreeCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    baseBranch?: string | null
    taskIdPlaceholder: string
    retryOfPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
}

export function createDefaultCommandBuilders(cliCommand = 'orca'): CommandTemplateBuilders {
  return {
    buildRunCreateCommand({ objective, environment = 'local' }) {
      const safeObj = sanitizeSingleLine(objective, COORDINATOR_OBJECTIVE_MAX_CHARS) || 'FlowDeck orchestration run'
      const args = ['orchestration', 'run-create', '--objective', safeObj, '--json']
      if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildDecisionTaskCreateCommand({ title = DECISION_WAIT_TASK_TITLE, environment = 'local', targetServer }) {
      const args = [
        'orchestration',
        'task-create',
        '--run',
        '<run_id>',
        '--task-title',
        title,
        '--spec',
        '裁决记录任务，运行开始时创建，永不派发。',
        '--json',
      ]
      if (targetServer) args.push('--on', targetServer)
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildTaskCreateCommand({ taskTitle, specFile, dependsOn = [], environment = 'local', targetServer }) {
      const args = [
        'orchestration',
        'task-create',
        '--run',
        '<run_id>',
        '--task-title',
        taskTitle,
        '--spec-file',
        specFile,
        '--json',
      ]
      if (dependsOn.length > 0) {
        args.push('--deps', JSON.stringify(dependsOn))
      }
      if (targetServer) args.push('--on', targetServer)
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildWorkerStartCommand({
      agent,
      model,
      effort,
      workspaceIsolation,
      baseBranch,
      taskIdPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      const effectiveIsolation = targetServer ? 'new-child' : workspaceIsolation
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--agent',
        agent,
        '--worktree',
        effectiveIsolation,
      ]
      if (effectiveIsolation === 'new-child' && baseBranch && baseBranch.trim()) {
        args.push('--base-branch', baseBranch.trim())
      }
      args.push('--json')
      if (model && model !== 'auto') args.push('--model', model)
      if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
      if (targetServer) args.push('--on', targetServer, '--repo', 'id:<repoId>')
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildRetryCommand({
      agent,
      model,
      effort,
      taskIdPlaceholder,
      retryOfPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      // Same-host `--retry-of` omits `--worktree` to reuse existing worktree; paired-server strips model/effort
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--retry-of',
        retryOfPlaceholder,
        '--agent',
        agent,
        '--json',
      ]
      if (!targetServer) {
        if (model && model !== 'auto') args.push('--model', model)
        if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
        if (environment) args.push('--environment', environment)
      } else {
        args.push('--on', targetServer, '--repo', 'id:<repoId>')
      }
      return formatShellCommand(cliCommand, args)
    },
    buildRetryRecreateWorktreeCommand({
      agent,
      model,
      effort,
      baseBranch,
      taskIdPlaceholder,
      retryOfPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--retry-of',
        retryOfPlaceholder,
        '--worktree',
        'new-child',
      ]
      if (baseBranch && baseBranch.trim()) {
        args.push('--base-branch', baseBranch.trim())
      }
      args.push('--agent', agent, '--json')
      if (!targetServer) {
        if (model && model !== 'auto') args.push('--model', model)
        if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
        if (environment) args.push('--environment', environment)
      } else {
        args.push('--on', targetServer, '--repo', 'id:<repoId>')
      }
      return formatShellCommand(cliCommand, args)
    },
  }
}

/**
 * Pure CLI command builder for cancelling a superseded task on wrong-department re-dispatch
 * (Spec §4.3 & §4.4, ADR-0015). Zero `node:child_process`, zero `--from`.
 */
export function buildCancelTaskCommand(opts: {
  readonly taskId: string
  readonly replacedBy?: string | null
  readonly reason?: string | null
  readonly environment?: string
  readonly targetServer?: string
  readonly cliCommand?: string
}): string {
  const cliCommand = opts.cliCommand || 'orca'
  const taskId = sanitizeSingleLine(opts.taskId, 80) || '<old_task_id>'
  const replaced = opts.replacedBy ? sanitizeSingleLine(opts.replacedBy, 80) : ''
  const customReason = opts.reason ? sanitizeSingleLine(opts.reason, 120) : ''
  const resultText = customReason
    ? `cancelled: ${customReason}${replaced ? ` (replaced by ${replaced})` : ''}`
    : replaced
      ? `cancelled: replaced by ${replaced}`
      : 'cancelled: wrong department re-dispatch'
  const args = [
    'orchestration',
    'task-update',
    '--id',
    taskId,
    '--status',
    'failed',
    '--result',
    resultText,
    '--json',
  ]
  if (opts.targetServer) args.push('--on', opts.targetServer)
  else if (opts.environment) args.push('--environment', opts.environment)
  return formatShellCommand(cliCommand, args)
}

/**
 * Pure CLI command builder for sending a one-line member-skill correction follow-up
 * to the SAME Worker without creating a new task (Spec §4.3, ADR-0015).
 */
export function buildSkillFollowUpCommand(opts: {
  readonly dispatchId: string
  readonly ticketKey?: string | null
  readonly skillKey?: string | null
  readonly text?: string | null
  readonly environment?: string
  readonly targetServer?: string
  readonly cliCommand?: string
}): string {
  const cliCommand = opts.cliCommand || 'orca'
  const dispatchId = sanitizeSingleLine(opts.dispatchId, 80) || '<dispatch_id>'
  const ticketTag = opts.ticketKey ? `[#${sanitizeSingleLine(opts.ticketKey, 32)}] ` : ''
  const skillKey = opts.skillKey ? sanitizeSingleLine(opts.skillKey, 120) : ''
  const customText = opts.text ? sanitizeSingleLine(opts.text, 240) : ''
  const subject = `${ticketTag}补充加载成员 skill`
  const body = customText
    ? (skillKey && !customText.includes(skillKey) ? `请加载成员 skill \`${skillKey}\`：${customText}` : customText)
    : skillKey
      ? `请补充加载成员 skill \`${skillKey}\` 后继续完成当前任务，并在回报里写明使用了该 skill。`
      : '请核对并补充加载任务对应的成员 skill 后继续完成当前任务，并在回报里写明使用了谁。'
  const args = [
    'orchestration',
    'send',
    '--to',
    `dispatch:${dispatchId}`,
    '--subject',
    subject,
    '--body',
    body,
    '--json',
  ]
  if (opts.targetServer) args.push('--on', opts.targetServer)
  else if (opts.environment) args.push('--environment', opts.environment)
  return formatShellCommand(cliCommand, args)
}

export interface CompiledRetryRecipe {
  hopIndex: number
  sourceLayer: string
  agent: string
  model: string
  effort: string
  statusAtPlanTime: string
  statusNote: string | null
  retryCommand: string
  retryRecreateWorktreeCommand: string | null
  fidelityAdjustments: FidelityAdjustment[]
}

export function compileRetryRecipesForTask(input: {
  ticketKey: string
  fallbackCandidates: Array<{
    hopIndex: number
    sourceLayer: string
    agent: string
    model: string
    effort: string
    statusAtPlanTime: string
    statusNote: string | null
  }>
  compiledChain?: CompiledFallbackChain | null
  isolation: WorkspaceIsolation
  baseBranch?: string | null
  hostKind: HostKind
  serverName?: string | null
  agentCatalog?: OrcaAgentCatalog | null
  commandBuilders?: CommandTemplateBuilders
}): CompiledRetryRecipe[] {
  const builders = input.commandBuilders ?? createDefaultCommandBuilders()
  const isPaired = input.hostKind === 'paired-server'
  const targetServer = isPaired ? (input.serverName || '<server>') : undefined
  const environment = isPaired ? undefined : 'local'
  const effectiveIsolation: WorkspaceIsolation = isPaired
    ? 'new-child'
    : input.hostKind === 'ssh'
      ? 'current'
      : input.isolation
  const allowRecreate = effectiveIsolation === 'new-child' && input.hostKind !== 'ssh'
  const taskPlaceholder = `<id_#${input.ticketKey}>`
  const retryOfPlaceholder = '<failed_dispatch_id>'

  const hopsByIndex = new Map(
    (input.compiledChain?.hops ?? []).map((h) => [h.hopIndex, h] as const),
  )

  return input.fallbackCandidates.slice(0, 3).map((cand) => {
    const chainHop = hopsByIndex.get(cand.hopIndex)
    const req = chainHop?.requested ?? {
      agent: cand.agent,
      model: cand.model,
      effort: cand.effort,
    }

    const reuseFidelity = evaluateRouteFidelity({
      agent: req.agent,
      model: req.model,
      effort: req.effort,
      workspaceIsolation: effectiveIsolation,
      executionPath: 'worker-start',
      createsWorktree: false,
      agentCatalog: input.agentCatalog,
      taskId: input.ticketKey,
      hopIndex: cand.hopIndex,
    })

    const retryCommand = builders.buildRetryCommand({
      agent: reuseFidelity.agent,
      model: reuseFidelity.effectiveCliModel,
      effort: reuseFidelity.effectiveCliEffort,
      taskIdPlaceholder: taskPlaceholder,
      retryOfPlaceholder,
      environment,
      targetServer,
    })

    let retryRecreateWorktreeCommand: string | null = null
    if (allowRecreate) {
      const recreateFidelity = evaluateRouteFidelity({
        agent: req.agent,
        model: req.model,
        effort: req.effort,
        workspaceIsolation: 'new-child',
        executionPath: 'worker-start',
        createsWorktree: true,
        agentCatalog: input.agentCatalog,
        taskId: input.ticketKey,
        hopIndex: cand.hopIndex,
      })
      retryRecreateWorktreeCommand = builders.buildRetryRecreateWorktreeCommand({
        agent: recreateFidelity.agent,
        model: recreateFidelity.effectiveCliModel,
        effort: recreateFidelity.effectiveCliEffort,
        baseBranch: input.baseBranch,
        taskIdPlaceholder: taskPlaceholder,
        retryOfPlaceholder,
        environment,
        targetServer,
      })
    }

    return {
      hopIndex: cand.hopIndex,
      sourceLayer: cand.sourceLayer,
      agent: reuseFidelity.agent,
      model: reuseFidelity.effectiveCliModel ?? 'auto',
      effort: reuseFidelity.effectiveCliEffort ?? 'auto',
      statusAtPlanTime: cand.statusAtPlanTime,
      statusNote: cand.statusNote,
      retryCommand,
      retryRecreateWorktreeCommand,
      fidelityAdjustments: reuseFidelity.fidelityAdjustments,
    }
  })
}

// ---------------------------------------------------------------------------
// 5. Compact `coordinator-pack.md` (`<= min(16,000, 4,200 + 850*N) chars`, 0 Persona Body)
//    & Ultra-Lean Coordinator Startup Prompt (`<= 512 c / 768 B`)
// ---------------------------------------------------------------------------

export interface CoordinatorPackTaskEntry {
  ticketKey: string
  taskTitle: string
  wave: number
  track: TrackId
  roleKey?: string
  roleName?: string
  writeTools?: boolean
  workspaceIsolation: WorkspaceIsolation
  selectedAgent: string
  selectedModel: string
  selectedEffort: string
  routingDecision: RoutingDecision
  hopIndex: number
  specFilePath: string
  effectiveDependsOn: string[]
  dependencyEdges?: PlanDependencyEdge[]
  taskCreateCommand: string
  workerStartCommand: string
  retryRecipes: CompiledRetryRecipe[]
  note?: string | null
}

export interface BuildCoordinatorPackInput {
  planId: string
  objective: string
  workspaceDir: string
  hostKind: HostKind
  smartRoutingEffective: boolean
  planJsonPath: string
  runJsonPath?: string
  integrationBranch: string
  baseCommit?: string | null
  concurrencyCeiling: number
  runCreateCommand: string
  decisionTaskTitle?: string
  decisionTaskCreateCommand?: string
  principleChecklist?: PlanPrincipleChecklistResult
  dependencyEdges?: PlanDependencyEdge[]
  tasks: CoordinatorPackTaskEntry[]
  disclosures?: string[]
  writeConflictEdgeCount?: number
  concurrencyEdgeCount?: number
}

export interface BuiltCoordinatorPack {
  markdown: string
  chars: number
  maxChars: number
  trimStageApplied: 0 | 1 | 2 | 3
}

function renderDependencyEdgeSuffix(task: CoordinatorPackTaskEntry): string {
  const edges = Array.isArray(task.dependencyEdges) ? task.dependencyEdges : []
  if (edges.length > 0) {
    return edges.map((e) => `#${e.from}（${e.label}）`).join('、')
  }
  if (Array.isArray(task.effectiveDependsOn) && task.effectiveDependsOn.length > 0) {
    return task.effectiveDependsOn.map((d) => `#${d}（${EDGE_LABEL_ARTIFACT}）`).join('、')
  }
  return ''
}

function renderCoordinatorPackVariant(
  input: BuildCoordinatorPackInput,
  opts: {
    includeTaskNotes: boolean
    collapseDisclosures: boolean
    inlineRetriesFromWave: 'all' | 'wave0' | 'none'
    includeRetryRecreate: boolean
    compactTaskMeta: boolean
    compactChecklist: boolean
    compactSixSteps: boolean
    ultraCompactHeader?: boolean
    handbookMaxChars?: number
    omitHandbook?: boolean
  },
): string {
  const N = Math.max(1, input.tasks.length)
  const cleanObjective = sanitizeSingleLine(input.objective, opts.ultraCompactHeader ? 48 : 100)
  const branch = sanitizeSingleLine(input.integrationBranch, 120) || `integrate/${input.planId}`
  const baseCommitDisp = input.baseCommit ? sanitizeSingleLine(input.baseCommit, 12) : '未记录'
  const ceiling = Number.isInteger(input.concurrencyCeiling) && input.concurrencyCeiling >= 1
    ? input.concurrencyCeiling
    : 1
  const runJsonPath = input.runJsonPath || path.join(path.dirname(input.planJsonPath), 'run.json')
  const decisionTaskTitle = input.decisionTaskTitle || DECISION_WAIT_TASK_TITLE
  const decisionTaskCmd =
    input.decisionTaskCreateCommand ||
    createDefaultCommandBuilders().buildDecisionTaskCreateCommand!({
      title: decisionTaskTitle,
      environment: 'local',
    })

  const lines: string[] = opts.ultraCompactHeader
    ? [
        `# FlowDeck Pack (${input.planId}) · 票:${N} · 并发上限:${ceiling}`,
        `- 计划:\`plan.json\` · 运行记录:\`run.json\``,
      ]
    : [
        `# FlowDeck Coordinator Pack (${input.planId})`,
        `- 目标：${cleanObjective}`,
        `- 工作区：\`${input.workspaceDir}\` · Host: \`${input.hostKind}\` · 票数: ${N} · 并发上限: ${ceiling}`,
        `- 完整计划：\`${input.planJsonPath}\` · 运行记录：\`${runJsonPath}\``,
      ]

  const disclosures = (input.disclosures ?? []).filter(Boolean)
  if (disclosures.length > 0 && !opts.ultraCompactHeader) {
    if (opts.collapseDisclosures) {
      lines.push(`- 预检披露：${disclosures.length} 项（见 \`plan.json\`）`)
    } else {
      lines.push(`- 预检披露：${disclosures.slice(0, 4).join('；')}`)
    }
  }

  // Section 1: 计划自检结果 (Spec §4.2, §6.3)
  lines.push('')
  if (input.principleChecklist) {
    lines.push(
      ...formatPlanPrinciplesSection(input.principleChecklist, {
        compact: opts.compactChecklist,
        ultraCompact: opts.ultraCompactHeader === true,
      }),
    )
  } else {
    lines.push(
      '## 1. 计划自检结果',
      '- 结论：计划自检 7 项通过（包内若含阻止项禁止执行任何启动命令）',
    )
  }

  // Section 2: 集成分支与启动命令 (Spec §4.4, §4.5, §6.3, ADR-0015)
  lines.push(
    '',
    '## 2. 集成分支与启动命令',
    `- 集成分支：\`${branch}\`（起点提交：\`${baseCommitDisp}\`，并发上限：${ceiling}）`,
    opts.ultraCompactHeader
      ? `- Run：\`${input.runCreateCommand}\``
      : `- 创建 Run：\`${input.runCreateCommand}\`（完成后将 \`runId\` 写入 \`${runJsonPath}\`）`,
    `- 「${decisionTaskTitle}」（永不派发）：\`${decisionTaskCmd}\``,
  )

  if (opts.compactSixSteps) {
    lines.push(
      `- 六步（合回一张、解锁一批）：1.重跑声明检查→2.\`--no-ff\`合回\`${branch}\`→3.\`flowdeck_issue_patch(close=true)\`关票解锁下游→4.对照\`frontierOnly\`与\`task-list --ready\`→5.启动就绪票至上限(${ceiling})→6.停下等唤醒（活动时裁决记「${decisionTaskTitle}」）。`,
    )
    if (opts.ultraCompactHeader) {
      lines.push(
        '- 归错部门/skill(4.3)：只停报不自改；换归属=停旧取消+建新任务(`--retry-of`换不了)；skill不对=`send --to dispatch:<id>`补一句。',
      )
    } else {
      lines.push(
        '- 归错部门/skill不对（4.3）：停该票并报告原话，严禁自行改归属；换归属=`worker-stop`+`task-update --status failed --result \'cancelled: ...\'`+新建同票任务（`--retry-of`换不了）；仅skill不对=`orca orchestration send --to dispatch:<id>`补一句话，不新建任务。',
      )
    }
  } else {
    lines.push(
      '### 合回一张、解锁一批（六步走向）',
      '无阻塞就执行、互不阻塞可并行（不再按固定波次）；每收到 `worker_done` 走六步后停下等唤醒：',
      '1. 在票的工作树重跑声明的检查（未过交回原 Worker 最多两轮，不关票）；',
      `2. 通过才 \`--no-ff\` 合回 \`${branch}\`（冲突先让原 Worker 合入集成分支并重跑检查）；`,
      '3. 用 `flowdeck_issue_patch(close=true)` 关闭地图上对应的票（评论写提交与检查结果），被它阻塞的票随之解除阻塞；',
      '4. 读 `flowdeck_map_snapshot(frontierOnly=true)` 对照 `task-list --run <run_id> --ready --json`；',
      `5. 启动所有无阻塞就绪票至并发上限（${ceiling}）；`,
      `6. 停下等唤醒（有活动 Worker 时裁决记在「${decisionTaskTitle}」任务上）。`,
      '### 归错部门或 skill 加载不对（规格 4.3）',
      '- 发现归错部门（Worker 回报或维护者指出）：停下该票，报告违反的原则和 Worker 原话；**禁止协调者自行改归属**；互不依赖的票照常推进。',
      `- 维护者下令改归属重派（同票、正文除归属外不变、不放宽写权限）：角色说明在任务规格里，\`--retry-of\` 换不了，必须取消旧任务并新建任务（\`orca orchestration worker-stop --dispatch <old_dispatch> --json\` + \`orca orchestration task-update --id <old_task> --status failed --result 'cancelled: replaced by <new_task>' --json\` + \`task-create --spec-file <new_spec>\` + \`worker-start --base-branch ${branch}\`），保证同票仅一条活动任务。`,
      '- 仅 skill 加载不对（漏载或载错）：不新建任务，给同一个 Worker 补一句话（`orca orchestration send --to dispatch:<dispatch_id> --subject \'补充加载成员 skill\' --body \'<说明>\'`）。',
    )
  }

  // Order tasks by initial start order (topological wave ascending, preserving batch order within layer)
  const orderedTasks = [...input.tasks].sort((a, b) => a.wave - b.wave)
  if (!opts.ultraCompactHeader) {
    lines.push('### 初始启动顺序与命令（任务与票一一对应，按阻塞边解锁）')
  }
  let omittedRetries = false

  for (const t of orderedTasks) {
    const depStr = renderDependencyEdgeSuffix(t)
    const permTag = t.writeTools === false ? '只读' : '可写'
    if (input.smartRoutingEffective) {
      const roleTag = t.roleKey ? `${t.roleKey}` : ''
      if (opts.compactTaskMeta) {
        lines.push(`- **#${t.ticketKey}** (${t.track}|${roleTag}|${t.selectedAgent}|${t.workspaceIsolation}|${permTag})`)
      } else {
        const roleDisp = t.roleName && t.roleKey ? `${t.roleName} (\`${t.roleKey}\`)` : roleTag
        const decisionSuffix = t.hopIndex > 0 ? ` [${t.routingDecision} hop#${t.hopIndex}]` : ''
        lines.push(
          `- **#${t.ticketKey}** · ${t.track} · ${roleDisp} · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}${decisionSuffix}`,
        )
      }
      if (opts.includeTaskNotes && t.note) {
        lines.push(`  - 注：${sanitizeSingleLine(t.note, 100)}`)
      }
    } else {
      lines.push(`- **#${t.ticketKey}** · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}`)
    }

    if (depStr) {
      lines.push(`  - 依赖边：${depStr}`)
    }
    lines.push(`  - create: \`${t.taskCreateCommand}\``)
    lines.push(`  - start: \`${t.workerStartCommand}\``)

    if (input.smartRoutingEffective && t.retryRecipes.length > 0) {
      const shouldInline =
        opts.inlineRetriesFromWave === 'all' ||
        (opts.inlineRetriesFromWave === 'wave0' && t.wave === 0)
      if (shouldInline) {
        const retry1 = t.retryRecipes[0]
        lines.push(`  - retry-1 (${retry1.agent}): \`${retry1.retryCommand}\``)
        if (retry1.retryRecreateWorktreeCommand) {
          if (opts.includeRetryRecreate) {
            lines.push(`  - retry-recreate (仅 worker_workspace_gone): \`${retry1.retryRecreateWorktreeCommand}\``)
          } else {
            omittedRetries = true
          }
        }
      } else {
        omittedRetries = true
      }
    }
  }

  if (input.smartRoutingEffective && omittedRetries) {
    lines.push('', opts.ultraCompactHeader ? '> Retry: `plan.json`' : `> Retry commands: \`${input.planJsonPath}\``)
  }

  // Section 3: 容灾 5 步铁律 / 执行纪律 (Spec §6.3 — NEVER trimmed)
  if (input.smartRoutingEffective) {
    lines.push('', '## 3. 容灾 5 步铁律', ...EMBEDDED_FAILOVER_IRON_RULES)
  } else {
    lines.push(
      '',
      '## 3. 执行纪律',
      '1. 先建 Run 与「等待裁决」任务，再按无阻塞前沿启动就绪票，启动后停止等待反应式唤醒。',
      '2. 遇阻塞或失败直接通过裁决门或对话回报人工拍板，不自造替代任务。',
    )
  }

  // Section 4: 协调者手册 (Spec §6.2 & §6.3 — fixed 4th section after Section 3; trimmed last if over budget)
  if (!opts.omitHandbook) {
    const handbook = formatCoordinatorHandbookSection(opts.handbookMaxChars)
    lines.push('', ...handbook.lines)
  }

  return `${lines.join('\n')}\n`
}

/**
 * Compile compact `coordinator-pack.md` with deterministic budget trimming
 * strictly guaranteeing `chars <= min(16_000, 4_200 + 850 * N)` and 0 bytes of Role Persona body.
 * Trimming priority (Spec §6.3):
 *   1) Per-ticket fallback chain details (`retry-recreate` / `retry-1`) FIRST
 *   2) Per-ticket notes, metadata, checklist, disclosures, 6-step loop & ultra-compact header/titles
 *   3) Section 4 Coordinator Handbook LAST (keeping `## 4. 协调者手册` in place)
 *   4) Section 3 Iron Rules NEVER trimmed
 */
export function buildCoordinatorPack(input: BuildCoordinatorPackInput): BuiltCoordinatorPack {
  const maxChars = maxCoordinatorPackChars(input.tasks.length)

  // Stage 0: Full 4-section layout (inline retry-1 + retry-recreate + notes + disclosures + full 6 steps + full handbook)
  let md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'all',
    includeRetryRecreate: true,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 0 }
  }

  // Stage 1a: Trim per-ticket fallback chain details FIRST (drop retry-recreate & non-wave-0 retry-1); handbook stays intact
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'wave0',
    includeRetryRecreate: false,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 }
  }

  // Stage 1b: Move ALL per-ticket retry-1 / retry-recreate lines to plan.json; handbook stays intact
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 }
  }

  // Stage 2a: Compress per-ticket summary notes & compact metadata/checklist (handbook stays intact)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 }
  }

  // Stage 2b: Collapse disclosures & use compact 1-line 6-step frontier loop (handbook stays intact)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 }
  }

  // Stage 3a: Shorten task titles & run-create objective & compact header (full handbook & iron rules still intact)
  const compactTasks = input.tasks.map((t) => ({
    ...t,
    taskCreateCommand: t.taskCreateCommand.replace(
      /--task-title\s+(?:'[^']*'|\S+)/,
      `--task-title '[#${t.ticketKey}]'`,
    ),
  }))
  const compactRunCreate = input.runCreateCommand.replace(
    /--objective\s+(?:'[^']*'|\S+)/,
    `--objective ${shellQuoteArg(sanitizeSingleLine(input.objective, 40) || 'FlowDeck run')}`,
  )
  const compactInput: BuildCoordinatorPackInput = {
    ...input,
    runCreateCommand: compactRunCreate,
    tasks: compactTasks,
  }
  const stage3Opts = {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'none' as const,
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: true,
    ultraCompactHeader: true,
  }
  md = renderCoordinatorPackVariant(compactInput, stage3Opts)
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
  }

  // Stage 3b (LAST RESORT): Trim Section 4 Coordinator Handbook while NEVER trimming Section 3 Iron Rules
  const prefixWithoutHandbook = renderCoordinatorPackVariant(compactInput, {
    ...stage3Opts,
    omitHandbook: true,
  })
  // prefixWithoutHandbook ends with `\n`; adding Section 4 inserts `\n` before the handbook lines
  const remainingForHandbook = maxChars - prefixWithoutHandbook.length - 1
  md = renderCoordinatorPackVariant(compactInput, {
    ...stage3Opts,
    handbookMaxChars: Math.max(0, remainingForHandbook),
  })

  return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
}

/**
 * Ultra-lean Coordinator Startup Prompt (`<= 512 chars` AND `<= 768 bytes`, ADR-0010 §4.1 #2).
 * Truncates objective to `<= 120 chars` with `…`; NEVER truncates `coordinatorPackPath`.
 */
export function buildCoordinatorPrompt(input: {
  objective: string
  coordinatorPackPath: string
  ticketCount: number
  waveCount: number
}): { prompt: string; chars: number; bytes: number } {
  const packPath = String(input.coordinatorPackPath ?? '').trim()
  const tickets = Math.max(1, Math.floor(input.ticketCount || 1))
  const waves = Math.max(1, Math.floor(input.waveCount || 1))
  let objective = sanitizeSingleLine(input.objective, COORDINATOR_OBJECTIVE_MAX_CHARS)

  const render = (obj: string, terse: boolean): string => {
    if (terse) {
      return `Coordinator (${tickets}票): 读取 \`${packPath}\`，先看第 1 节自检结果，再按第 2 节集成分支与六步前沿执行，手册在包的第 4 节，启动后停下等唤醒。`
    }
    return [
      `你是本轮 Orca 编排 Coordinator（共 ${tickets} 票，目标：${obj}）。`,
      `请先读取 \`${packPath}\`：确认第 1 节自检无阻止项后，按第 2 节建 Run、「等待裁决」任务并按集成分支与阻塞边启动就绪票；手册在包的第 4 节。`,
      '启动当前无阻塞就绪票后立即停止工具调用，等待 Orca 反应式唤醒。',
    ].join('\n')
  }

  let prompt = render(objective, false)
  while (
    (prompt.length > COORDINATOR_PROMPT_MAX_CHARS || utf8ByteLength(prompt) > COORDINATOR_PROMPT_MAX_BYTES) &&
    objective.length > 16
  ) {
    objective = `${objective.slice(0, Math.max(12, objective.length - 16)).trimEnd()}…`
    prompt = render(objective, false)
  }

  if (prompt.length > COORDINATOR_PROMPT_MAX_CHARS || utf8ByteLength(prompt) > COORDINATOR_PROMPT_MAX_BYTES) {
    prompt = render(objective, true)
  }

  if (prompt.length > COORDINATOR_PROMPT_MAX_CHARS || utf8ByteLength(prompt) > COORDINATOR_PROMPT_MAX_BYTES) {
    // Absolute fallback preserving the full packPath untouched
    prompt = `Read \`${packPath}\` (${tickets}t/${waves}w); 手册在包的第 4 节.`
  }

  return {
    prompt,
    chars: prompt.length,
    bytes: utf8ByteLength(prompt),
  }
}

// ---------------------------------------------------------------------------
// 6. Atomic Plan Materialization (`<dataDir>/plans/<planId>/`, 0700/0600) & Lazy TTL GC
// ---------------------------------------------------------------------------

export function generatePlanId(nowMs = Date.now()): string {
  const stamp = new Date(nowMs).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const rand = crypto.randomBytes(4).toString('hex')
  return `plan_${stamp}_${rand}`
}

export function sanitizeSpecFilename(ticketKey: string): string {
  const clean = String(ticketKey ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
  return `${clean || 'ticket'}.md`
}

export interface MaterializePlanInput {
  dataDir: string
  planId: string
  specs: Array<{ ticketKey: string; markdown: string }>
  planJson: Record<string, unknown>
  coordinatorPackMarkdown: string
  now?: number
  ttlMs?: number
  maxPlans?: number
}

export interface MaterializedPlanPaths {
  planDir: string
  specsDir: string
  specPathsByTicketKey: Record<string, string>
  planJsonPath: string
  coordinatorPackPath: string
  gcRemovedCount: number
}

/**
 * Pure lazy GC over `<dataDir>/plans/`: removes plan directories older than 7 days (`ttlMs`)
 * and enforces the `200`-plan cap (`maxPlans`, oldest evicted first).
 */
export async function gcOldPlans(options: {
  dataDir: string
  now?: number
  ttlMs?: number
  maxPlans?: number
  keepPlanId?: string
}): Promise<number> {
  const plansRoot = path.join(path.resolve(options.dataDir), 'plans')
  const currentNow = options.now ?? Date.now()
  const ttlMs = options.ttlMs ?? PLANS_TTL_MS
  const maxPlans = options.maxPlans ?? PLANS_MAX_COUNT

  let entries
  try {
    entries = await fs.readdir(plansRoot, { withFileTypes: true })
  } catch {
    return 0
  }

  const dirs: Array<{ name: string; fullPath: string; mtimeMs: number }> = []
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue
    const fullPath = path.join(plansRoot, ent.name)
    try {
      const st = await fs.stat(fullPath)
      dirs.push({ name: ent.name, fullPath, mtimeMs: st.mtimeMs })
    } catch {
      continue
    }
  }

  let removed = 0
  const surviving: Array<{ name: string; fullPath: string; mtimeMs: number }> = []

  for (const d of dirs) {
    if (d.name === options.keepPlanId) {
      surviving.push(d)
      continue
    }
    if (currentNow - d.mtimeMs > ttlMs) {
      await fs.rm(d.fullPath, { recursive: true, force: true }).catch(() => undefined)
      removed += 1
    } else {
      surviving.push(d)
    }
  }

  if (surviving.length > maxPlans) {
    surviving.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const excess = surviving.length - maxPlans
    let deleted = 0
    for (const d of surviving) {
      if (deleted >= excess) break
      if (d.name === options.keepPlanId) continue
      await fs.rm(d.fullPath, { recursive: true, force: true }).catch(() => undefined)
      deleted += 1
      removed += 1
    }
  }

  return removed
}

export async function materializePlanArtifacts(
  input: MaterializePlanInput,
): Promise<MaterializedPlanPaths> {
  const plansRoot = path.join(path.resolve(input.dataDir), 'plans')
  const planDir = path.join(plansRoot, input.planId)
  const specsDir = path.join(planDir, 'specs')
  const dirMode = process.platform !== 'win32' ? 0o700 : undefined

  await fs.mkdir(specsDir, { recursive: true, mode: dirMode })
  if (dirMode !== undefined) {
    await fs.chmod(plansRoot, dirMode).catch(() => undefined)
    await fs.chmod(planDir, dirMode).catch(() => undefined)
    await fs.chmod(specsDir, dirMode).catch(() => undefined)
  }

  const specPathsByTicketKey: Record<string, string> = {}
  for (const spec of input.specs) {
    const filePath = path.join(specsDir, sanitizeSpecFilename(spec.ticketKey))
    await atomicWriteText(filePath, spec.markdown, { mode: 0o600, dirMode: 0o700 })
    specPathsByTicketKey[spec.ticketKey] = filePath
  }

  const planJsonPath = path.join(planDir, 'plan.json')
  await atomicWriteJson(planJsonPath, input.planJson, { spaces: 2, mode: 0o600, dirMode: 0o700 })

  const coordinatorPackPath = path.join(planDir, 'coordinator-pack.md')
  await atomicWriteText(coordinatorPackPath, input.coordinatorPackMarkdown, {
    mode: 0o600,
    dirMode: 0o700,
  })

  const gcRemovedCount = await gcOldPlans({
    dataDir: input.dataDir,
    now: input.now,
    ttlMs: input.ttlMs,
    maxPlans: input.maxPlans,
    keepPlanId: input.planId,
  })

  return {
    planDir,
    specsDir,
    specPathsByTicketKey,
    planJsonPath,
    coordinatorPackPath,
    gcRemovedCount,
  }
}

/**
 * Atomically writes `<planDir>/run.json` (`0600` / `0700`) recording the run identity,
 * coordinator session ID (from `result.outcome.sessionId`), integration branch, and base commit.
 */
export async function writePlanRunJson(planDir: string, record: PlanRunRecord): Promise<string> {
  const runJsonPath = path.join(path.resolve(planDir), 'run.json')
  await atomicWriteJson(runJsonPath, record, { spaces: 2, mode: 0o600, dirMode: 0o700 })
  return runJsonPath
}

export async function readPlanRunJson(planDir: string): Promise<PlanRunRecord | null> {
  const runJsonPath = path.join(path.resolve(planDir), 'run.json')
  try {
    const raw = await fs.readFile(runJsonPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    if (rec.schemaVersion !== 1 || typeof rec.planId !== 'string') return null
    return {
      schemaVersion: 1,
      runId: typeof rec.runId === 'string' && rec.runId.trim() ? rec.runId.trim() : null,
      planId: rec.planId.trim(),
      coordinatorSessionId:
        typeof rec.coordinatorSessionId === 'string' && rec.coordinatorSessionId.trim()
          ? rec.coordinatorSessionId.trim()
          : null,
      coordinatorChatRef:
        typeof rec.coordinatorChatRef === 'string' && rec.coordinatorChatRef.trim()
          ? rec.coordinatorChatRef.trim()
          : null,
      coordinatorAgent: typeof rec.coordinatorAgent === 'string' && rec.coordinatorAgent.trim() ? rec.coordinatorAgent.trim() : 'claude',
      hopIndex: typeof rec.hopIndex === 'number' && Number.isInteger(rec.hopIndex) ? rec.hopIndex : 0,
      generation: typeof rec.generation === 'number' && Number.isInteger(rec.generation) && rec.generation >= 1 ? rec.generation : 1,
      integrationBranch: typeof rec.integrationBranch === 'string' ? rec.integrationBranch : '',
      baseCommit: typeof rec.baseCommit === 'string' && rec.baseCommit.trim() ? rec.baseCommit.trim() : null,
      decisionTaskTitle:
        typeof rec.decisionTaskTitle === 'string' && rec.decisionTaskTitle.trim()
          ? rec.decisionTaskTitle.trim()
          : DECISION_WAIT_TASK_TITLE,
      startedAt: typeof rec.startedAt === 'string' ? rec.startedAt : '',
      ...(typeof rec.pinned === 'boolean' ? { pinned: rec.pinned } : {}),
      ...(typeof rec.pinnedAgent === 'string' || rec.pinnedAgent === null ? { pinnedAgent: rec.pinnedAgent } : {}),
      ...(typeof rec.lastFailoverAt === 'string' || rec.lastFailoverAt === null ? { lastFailoverAt: rec.lastFailoverAt } : {}),
    }
  } catch {
    return null
  }
}

export async function readPlanHandoffJson(planDir: string): Promise<CoordinatorHandoffFile | null> {
  const handoffPath = path.join(path.resolve(planDir), 'handoff.json')
  try {
    const raw = await fs.readFile(handoffPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    const handoffs = Array.isArray(rec.handoffs) ? (rec.handoffs as CoordinatorHandoffRecord[]) : []
    return {
      schemaVersion: 1,
      runId: typeof rec.runId === 'string' ? rec.runId : '',
      planId: typeof rec.planId === 'string' ? rec.planId : '',
      handoffs,
    }
  } catch {
    return null
  }
}

/**
 * Atomically appends a Coordinator Failover generation record to `<planDir>/handoff.json` (`0600` / `0700`)
 * per Spec §5.2 & ADR-0014 #4.
 */
export async function appendPlanHandoffJson(
  planDir: string,
  record: CoordinatorHandoffRecord,
): Promise<{ readonly handoffPath: string; readonly file: CoordinatorHandoffFile }> {
  const handoffPath = path.join(path.resolve(planDir), 'handoff.json')
  const existing = await readPlanHandoffJson(planDir)
  const file: CoordinatorHandoffFile = {
    schemaVersion: 1,
    runId: record.runId,
    planId: record.planId,
    handoffs: [...(existing?.handoffs ?? []), record],
  }
  await atomicWriteJson(handoffPath, file, { spaces: 2, mode: 0o600, dirMode: 0o700 })
  return { handoffPath, file }
}

/**
 * Builds the Coordinator Failover handoff prompt (Spec §5.3, ADR-0014 #3, T1 finding #3).
 * Invariants:
 *   1. First command is strictly `orca orchestration run-use --id <runId> --json`.
 *   2. `check --json` appears EXACTLY ONCE (because `check --json` acknowledges messages on delivery).
 *   3. Directs the successor to read plan directory files, inspect `--run` lists, and never re-ask resolved gates.
 */
export function buildCoordinatorHandoffPrompt(input: {
  readonly runId: string
  readonly planId: string
  readonly planDir: string
  readonly objective?: string
  readonly generation: number
  readonly fromAgent: string
  readonly toAgent: string
  readonly reasonCode: string
  readonly tasksSummary?: CoordinatorHandoffTaskSummary
  readonly openGates?: readonly CoordinatorHandoffOpenGate[]
}): string {
  const runId = String(input.runId ?? '').trim()
  const planDir = path.resolve(input.planDir)
  const packPath = path.join(planDir, 'coordinator-pack.md')
  const planJsonPath = path.join(planDir, 'plan.json')
  const runJsonPath = path.join(planDir, 'run.json')
  const handoffJsonPath = path.join(planDir, 'handoff.json')
  const objective = sanitizeSingleLine(input.objective ?? '', 100)
  const summary = input.tasksSummary
  const summaryLine = summary
    ? `任务概况：共 ${summary.total} 项（完成 ${summary.completed}、失败 ${summary.failed}、未完成 ${summary.open}）`
    : ''
  const openGateCount = Array.isArray(input.openGates) ? input.openGates.length : 0

  return [
    `你是接替本次 Orca 编排的新协调者（第 ${input.generation} 代 · ${input.fromAgent} → ${input.toAgent} · 原因：${input.reasonCode}${objective ? ` · 目标：${objective}` : ''}）。`,
    '请严格按以下顺序接过同一个运行，不要跳过第一步：',
    `1. 先绑定本次运行（头一条命令）：\`orca orchestration run-use --id ${runId} --json\``,
    `2. 读取计划目录文件：\`${packPath}\`（含第 1 节自检、第 2 节集成分支与六步前沿、第 4 节手册）、\`${planJsonPath}\`、\`${runJsonPath}\`、\`${handoffJsonPath}\`。`,
    `3. 读取当前运行状态：\`orca orchestration task-list --run ${runId} --json\`、\`orca orchestration worker-list --run ${runId} --json\`、\`orca orchestration gate-list --run ${runId} --json\`。`,
    '4. 读取并一次性处理运行邮箱里的全部未读消息（取出即确认，不要重复拉取收件箱）：`orca orchestration check --json`',
    ...(summaryLine ? [`- 交接快照：${summaryLine}；待裁决门 ${openGateCount} 项。`] : []),
    '- 已答过的决策门不再重复提问（先核对 `gate-list` 与 `handoff.json`）；确认本会话仍在运行绑定中后，按第 2 节六步前沿继续推进，启动就绪票后立即停下等唤醒。',
  ].join('\n')
}
