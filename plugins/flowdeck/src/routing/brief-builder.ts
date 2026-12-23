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
  FidelityAdjustment,
  HostKind,
  LeanCodingLevel,
  OrcaAgentCatalog,
  RoutingDecision,
  TrackId,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { atomicWriteJson, atomicWriteText } from './atomic-fs.ts'
import {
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
import type { WorkspaceManifestResult } from './workspace-manifest.ts'

export const FLOWDECK_META_VERSION = 3 as const
export const SUPPORTED_LEGACY_TAR_META_VERSIONS: readonly number[] = Object.freeze([1, 2])
export const PLAN_SCHEMA_VERSION = 3 as const
export const PLANS_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const PLANS_MAX_COUNT = 200

export const FLOWDECK_META_LINE_RE = /^<!-- FLOWDECK-META: (\{.*\}) -->$/
export const TAR_META_LINE_RE = /^<!-- TAR-META: (\{.*\}) -->$/

export const READONLY_GUARDRAIL_LINE =
  '- 只读护栏：先用只读工作区地图定位；地图没列到的路径，用检索工具查到再用，禁止凭记忆臆造路径或修改代码。'

/**
 * Fixed instruction line telling Department Roles and Track Default Agents to invoke
 * the `role-selection` skill before starting work (Spec §2.4, ADR-0016).
 */
export const ROLE_SELECTION_INSTRUCTION_LINE =
  '- 角色选择：开工前先调用 `role-selection` skill（无原生 skill 机制时直接按 `skills-zh/role-selection/SKILL.md` 步骤读取部门索引执行），按任务决定要加载的成员 skill 并在回报里写明用了谁。'

/**
 * Embedded 5-Step Failover Iron Rules (`~650 chars`, ADR-0009 §3.3, Q3=A).
 */
export const EMBEDDED_FAILOVER_IRON_RULES: readonly string[] = Object.freeze([
  '1. 双源取证：Worker 失败或 escalation 后先跑 `worker-show --dispatch <id> --json --full` 与 `worker-read --dispatch <id> --json --limit 10`（或读 Mailbox），严禁凭单句报错盲判。',
  '2. uncertain 硬停：命中 `starting`/`outcome_unknown`/`unverifiable`/`providerRetrying`/`modelWait` 严禁 `--retry-of` 与写冷却。',
  '3. 业务失败不冷却：`worker_done --outcome failed`/`contextFull`/`cancelled`/`agentWait` 属业务结果，不切备用、不写冷却。',
  '4. 先报冷却再重试：确认为额度/429/认证/不可用后先调 `flowdeck_routing(action="cooldown_set", ...)`，再执行 `retry-1`（仅 `worker_workspace_gone` 改用 `retry-recreate`；放弃或 `worker-abandon` 时显式 `worker-release`）。',
  '5. 耗尽/3次熔断硬门控(Q3=A)：`retry-1` 失败读 `plan.json`；备用链耗尽或 Orca Task 跨 Agent `failure_count>=3`(`circuit_broken`) 时，严禁切未配置随机 Agent 或新建替代 Task 绕过，须立即止损释放残留终端并通过 Decision Gate 等人工拍板；波间新冷却先查 `flowdeck_routing(action="health")`。',
])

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
  smartRoutingEffective: boolean
  leanCodingLevel?: LeanCodingLevel
  roleKey?: string
  roleName?: string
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

  // Compute remaining byte budget for Ticket Context (never starving guardrails, lean discipline, meta, persona, or manifest)
  const staticBlocks = [headerBlock, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean)
  const separatorOverhead = (staticBlocks.length + 1) * 2 + 2 // '\n\n' joins + trailing '\n'
  const usedStaticBytes =
    staticBlocks.reduce((acc, s) => acc + utf8ByteLength(s), 0) + separatorOverhead
  const availableForContext = Math.min(
    SPEC_TICKET_CONTEXT_MAX_BYTES,
    Math.max(256, SPEC_FILE_MAX_BYTES - usedStaticBytes),
  )

  const ctxMetaLines = ['## 任务上下文与验收要求']
  ctxMetaLines.push(
    input.url ? `- 工单：#${safeKey}（${sanitizeSingleLine(input.url, 200)}）` : `- 工单：#${safeKey}`,
  )
  if (Array.isArray(input.files) && input.files.length > 0) {
    const fileList = input.files
      .slice(0, 20)
      .map((f) => `\`${sanitizeSingleLine(f, 120)}\``)
      .join('、')
    ctxMetaLines.push(`- 范围：${fileList}`)
  }
  const ctxPrefix = `${ctxMetaLines.join('\n')}\n\n`
  const bodyBudget = Math.max(128, availableForContext - utf8ByteLength(ctxPrefix))
  const rawBody = String(input.body ?? '').trim() || conciseTitle
  const bodyTrunc = truncateTicketBodyMiddle(rawBody, safeKey, bodyBudget)
  const contextBlock = `${ctxPrefix}${bodyTrunc.text}`

  const sections = [headerBlock, contextBlock, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean)
  let markdown = `${sections.join('\n\n')}\n`

  // Final defensive hard clamp to guarantee <= SPEC_FILE_MAX_BYTES (12,288 B)
  if (utf8ByteLength(markdown) > SPEC_FILE_MAX_BYTES) {
    const excess = utf8ByteLength(markdown) - SPEC_FILE_MAX_BYTES
    const shrunkBodyBudget = Math.max(64, utf8ByteLength(bodyTrunc.text) - excess - 32)
    const shrunkBody = truncateTicketBodyMiddle(rawBody, safeKey, shrunkBodyBudget)
    const shrunkContext = `${ctxPrefix}${shrunkBody.text}`
    const rebuilt = [headerBlock, shrunkContext, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean)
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

  const staticBlocks = [titleLine, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean)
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

  const sections = [titleLine, contextBlock, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean)
  let markdown = `${sections.join('\n\n')}\n`

  if (utf8ByteLength(markdown) > PATH_B_ROLE_BRIEF_MAX_BYTES) {
    const excess = utf8ByteLength(markdown) - PATH_B_ROLE_BRIEF_MAX_BYTES
    const shrunkBodyBudget = Math.max(64, utf8ByteLength(bodyTrunc.text) - excess - 32)
    const shrunkBody = truncateTicketBodyMiddle(rawBody, safeKey, shrunkBodyBudget)
    const shrunkCtx = `${ctxPrefix}${shrunkBody.text}`
    markdown = `${[titleLine, shrunkCtx, personaBlock, manifestBlock, leanBlock, guardrailsBlock].filter(Boolean).join('\n\n')}\n`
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
    taskIdPlaceholder: string
    retryOfPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
}

export function createDefaultCommandBuilders(cliCommand = 'orca'): CommandTemplateBuilders {
  return {
    buildRunCreateCommand({ objective, environment = 'local' }) {
      const args = ['orchestration', 'run-create', '--objective', objective, '--json']
      if (environment) args.push('--environment', environment)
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
      taskIdPlaceholder,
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
        '--agent',
        agent,
        '--worktree',
        targetServer ? 'new-child' : workspaceIsolation,
        '--json',
      ]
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
  }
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
// 5. Compact `coordinator-pack.md` (`<= min(16,000, 1,500 + 850*N) chars`, 0 Persona Body)
//    & Ultra-Lean Coordinator Startup Prompt (`<= 512 c / 768 B`)
// ---------------------------------------------------------------------------

export interface CoordinatorPackTaskEntry {
  ticketKey: string
  taskTitle: string
  wave: number
  track: TrackId
  roleKey?: string
  roleName?: string
  workspaceIsolation: WorkspaceIsolation
  selectedAgent: string
  selectedModel: string
  selectedEffort: string
  routingDecision: RoutingDecision
  hopIndex: number
  specFilePath: string
  effectiveDependsOn: string[]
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
  runCreateCommand: string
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

function renderCoordinatorPackVariant(
  input: BuildCoordinatorPackInput,
  opts: {
    includeTaskNotes: boolean
    collapseDisclosures: boolean
    inlineRetriesFromWave: 'all' | 'wave0' | 'none'
    compactTaskMeta: boolean
  },
): string {
  const N = Math.max(1, input.tasks.length)
  const cleanObjective = sanitizeSingleLine(input.objective, 100)
  const lines: string[] = [
    `# FlowDeck Coordinator Pack (${input.planId})`,
    `- 目标：${cleanObjective}`,
    `- 工作区：\`${input.workspaceDir}\` · Host: \`${input.hostKind}\` · 票数: ${N}`,
    `- 完整计划：\`${input.planJsonPath}\``,
  ]

  const disclosures = (input.disclosures ?? []).filter(Boolean)
  if (disclosures.length > 0) {
    if (opts.collapseDisclosures) {
      lines.push(`- 预检披露：${disclosures.length} 项（详情见 \`${input.planJsonPath}\`）`)
    } else {
      lines.push(`- 预检披露：${disclosures.slice(0, 4).join('；')}`)
    }
  }

  lines.push('', '## 1. 创建 Run', '```sh', input.runCreateCommand, '```')

  // Group tasks by wave
  const byWave = new Map<number, CoordinatorPackTaskEntry[]>()
  for (const t of input.tasks) {
    const list = byWave.get(t.wave) ?? []
    list.push(t)
    byWave.set(t.wave, list)
  }
  const waveNumbers = [...byWave.keys()].sort((a, b) => a - b)

  lines.push('', '## 2. 分波次执行命令')
  let omittedRetries = false

  for (const w of waveNumbers) {
    const waveTasks = byWave.get(w) ?? []
    lines.push(`### Wave ${w + 1}`)
    for (const t of waveTasks) {
      if (input.smartRoutingEffective) {
        const roleTag = t.roleKey ? `${t.roleKey}` : ''
        if (opts.compactTaskMeta) {
          lines.push(`- **#${t.ticketKey}** (${t.track}|${roleTag}|${t.selectedAgent}|${t.workspaceIsolation})`)
        } else {
          const roleDisp = t.roleName && t.roleKey ? `${t.roleName} (\`${t.roleKey}\`)` : roleTag
          const decisionSuffix = t.hopIndex > 0 ? ` [${t.routingDecision} hop#${t.hopIndex}]` : ''
          lines.push(
            `- **#${t.ticketKey}** · ${t.track} · ${roleDisp} · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\`${decisionSuffix}`,
          )
        }
        if (opts.includeTaskNotes && t.note) {
          lines.push(`  - 注：${sanitizeSingleLine(t.note, 100)}`)
        }
      } else {
        lines.push(`- **#${t.ticketKey}** · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\``)
      }

      lines.push(`  - create: \`${t.taskCreateCommand}\``)
      lines.push(`  - start: \`${t.workerStartCommand}\``)

      if (input.smartRoutingEffective && t.retryRecipes.length > 0) {
        const shouldInline =
          opts.inlineRetriesFromWave === 'all' ||
          (opts.inlineRetriesFromWave === 'wave0' && w === 0)
        if (shouldInline) {
          const retry1 = t.retryRecipes[0]
          lines.push(`  - retry-1 (${retry1.agent}): \`${retry1.retryCommand}\``)
          if (retry1.retryRecreateWorktreeCommand) {
            lines.push(`  - retry-recreate (仅 worker_workspace_gone): \`${retry1.retryRecreateWorktreeCommand}\``)
          }
        } else {
          omittedRetries = true
        }
      }
    }
  }

  if (input.smartRoutingEffective && omittedRetries) {
    lines.push('', `> Retry commands: \`${input.planJsonPath}\``)
  }

  if (input.smartRoutingEffective) {
    lines.push('', '## 3. 容灾 5 步铁律', ...EMBEDDED_FAILOVER_IRON_RULES)
  } else {
    lines.push(
      '',
      '## 3. 执行纪律',
      '1. 按波次依次执行 create 与 start；启动本波后即停止等待 Orca 反应式唤醒。',
      '2. 遇阻塞或失败直接通过 Decision Gate / 对话回报人工拍板，不自造替代任务。',
    )
  }

  return `${lines.join('\n')}\n`
}

/**
 * Compile compact `coordinator-pack.md` with deterministic 3-step budget trimming
 * strictly guaranteeing `chars <= min(16_000, 1_500 + 850 * N)` and 0 bytes of Role Persona body.
 */
export function buildCoordinatorPack(input: BuildCoordinatorPackInput): BuiltCoordinatorPack {
  const maxChars = maxCoordinatorPackChars(input.tasks.length)

  // Stage 0: Full compact layout (inline retry-1 + new-child retry-recreate + notes + disclosures)
  let md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'all',
    compactTaskMeta: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 0 }
  }

  // Stage 1: Compress per-ticket summary notes & compact metadata
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'all',
    compactTaskMeta: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 }
  }

  // Stage 2: Collapse pre-flight disclosure notes to 1-line pointer to plan.json
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'all',
    compactTaskMeta: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 }
  }

  // Stage 3a: Move non-Wave-1 retry-1 lines to plan.json (never truncating run-create, task-create, worker-start, or 5-step rules)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'wave0',
    compactTaskMeta: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
  }

  // Stage 3b: Move all retry-1 lines to plan.json pointer when N is very large (e.g. 20 tickets)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'none',
    compactTaskMeta: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
  }

  // Stage 3c: Shorten task titles inside task-create commands if 20 tickets have huge paths/titles,
  // preserving run-create, spec paths, worker-start, and the 5-Step Failover Iron Rules intact.
  const compactTasks = input.tasks.map((t) => ({
    ...t,
    taskCreateCommand: t.taskCreateCommand.replace(
      /--task-title\s+(?:'[^']*'|\S+)/,
      `--task-title '[#${t.ticketKey}]'`,
    ),
  }))
  md = renderCoordinatorPackVariant(
    { ...input, tasks: compactTasks },
    {
      includeTaskNotes: false,
      collapseDisclosures: true,
      inlineRetriesFromWave: 'none',
      compactTaskMeta: true,
    },
  )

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
      return `Coordinator (${tickets}票/${waves}波): 读取 \`${packPath}\` 并按波次执行预编译命令，启动后停止等待反应式唤醒。`
    }
    return [
      `你是本轮 Orca 编排 Coordinator（共 ${tickets} 票 / ${waves} 波次，目标：${obj}）。`,
      `请先读取 \`${packPath}\`，直接按波次执行其中预编译的 run-create / task-create / worker-start 命令（无需再做路由规划）。`,
      '启动当前就绪波次后立即停止工具调用，等待 Orca 反应式唤醒。',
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
    prompt = `Read \`${packPath}\` (${tickets}t/${waves}w) and run commands.`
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
