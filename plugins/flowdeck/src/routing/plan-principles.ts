/**
 * Plan Principle Checklist (P1–P8), Integration Branch naming, Declared Checks &
 * Readonly Waypoint extractors (Spec §4.1, §4.2, §4.4, §4.5, §6.4; ADR-0015).
 *
 * Strictly ZERO Node built-in imports and ZERO LLM calls so both the Worker planner
 * (`demand-planner.ts` / `orchestration.ts`) and the browser Panel (`routing-preview.ts` /
 * `MapOrchestrationView.ts`) execute the exact same self-check logic.
 */
import type {
  DepartmentIndex,
  DepartmentMemberEntry,
  PlanPrincipleChecklistResult,
  PlanPrincipleId,
  PlanPrincipleItem,
  TrackId,
} from '../orca-types.ts'
import { maxCoordinatorPackChars } from './budgets.ts'
import {
  buildCoordinatorPack,
  type BuildCoordinatorPackInput,
  type BuiltCoordinatorPack,
} from './coordinator-pack.ts'
import {
  extractTicketBodyForMatching,
  inferTicketWriteTools,
  isShortAsciiScopeTerm,
  matchTicketAssignment,
  scopeTermMatchesText,
  type DefaultRoleCandidateLike,
  type TicketAssignmentResult,
} from './department-assignment.ts'

export const DECISION_WAIT_TASK_TITLE = '等待裁决' as const
export const EDGE_LABEL_ARTIFACT = '要它的成果' as const
export const EDGE_LABEL_CONFLICT = '避免同时改同一处' as const

const WRITABLE_MAP_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:task',
  'wayfinder:prototype',
])

const DECLARED_CHECKS_HEADING_RE =
  /^#{1,4}\s*(?:声明的检查(?:$|[\s:：(\[（【-])|declared\s+checks?\b)/i

const INLINE_DECLARED_CHECKS_RE =
  /^(?:[-*]\s*)?(?:声明的检查|declared\s+checks?)\s*[:：]\s*(.+)$/i

const WAYPOINT_HEADING_RE =
  /^#{1,4}\s*(?:(?:路标|改动范围|范围)(?:$|[\s:：(\[（【-])|(?:waypoints?|scope|files?)\b)/i

const PLACEHOLDER_CHECK_RE =
  /^(?:无|无检查|待定|待补|略|todo|tbd|none|n\/a|-+|（未声明[^）]*）|\(none\))$/i

const COMMAND_IN_CHECKS_RE =
  /`[^`\r\n]+`|\b(?:npm|pnpm|yarn|bun|npx|node|orca|pytest|python3?|cargo|go\s+test|make|sh|bash|zsh|tsc|eslint|vitest|jest|playwright|curl|git|mvn|gradle|dotnet)\b|(?:^|[\s(])\.\/[A-Za-z0-9._/-]+/i

const EXPECTED_RESULT_IN_CHECKS_RE =
  /通过|全部|成功|无错|无报错|零失败|无失败|一致|应答|返回|输出|预期|期望|退出码|正常|不报错|有效|pass(?:es|ed|ing)?|ok\b|green|exit\s*0|0\s*(?:fail|error)|zero\s*(?:fail|error)|succeed(?:s|ed)?|expect(?:ed|s)?|status\s+running|=>|->|>=|<=|==/i

const PATH_LIKE_TOKEN_RE =
  /(?:`[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+(?:-\d+)?)?`|(?:^|[\s（(「【:：'"`])(?:packages|plugins|src|docs|scripts|tests|app|lib|cmd|internal)\/[A-Za-z0-9._/-]+|`[A-Za-z0-9._-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yaml|yml|css|html|py|go|rs)`)/i

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i

const VALID_GIT_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,120}$/

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

/**
 * Generates a deterministic, valid Git integration branch name for a single run
 * (one Integration Branch per run per Spec §4.1 P2 & ADR-0015).
 */
export function buildDefaultIntegrationBranch(planId: string, objective?: string): string {
  const safePlan = String(planId ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const asciiSlug = String(objective ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '')
  const shortSuffix = safePlan.slice(-12) || 'run'
  if (asciiSlug.length >= 3) {
    return `integrate/${asciiSlug}-${shortSuffix}`
  }
  return `integrate/${safePlan || 'run'}`
}

export interface ExtractedDeclaredChecks {
  readonly present: boolean
  readonly text: string
  readonly hasCommand: boolean
  readonly hasExpectedResult: boolean
  readonly valid: boolean
  readonly missingReason: string | null
}

/**
 * Extracts and validates the "声明的检查" (Declared Checks) section from a ticket's explicit
 * `declaredChecks` field or Markdown `body` (Spec §4.1 P3, §6.4).
 * Requires both an executable command and an expected result description.
 */
export function extractDeclaredChecks(input: {
  readonly body?: string
  readonly declaredChecks?: string | readonly string[]
}): ExtractedDeclaredChecks {
  let rawText = ''

  if (typeof input.declaredChecks === 'string' && input.declaredChecks.trim()) {
    rawText = input.declaredChecks.trim()
  } else if (Array.isArray(input.declaredChecks)) {
    rawText = input.declaredChecks
      .filter(isNonEmptyString)
      .map((s) => s.trim())
      .join('\n')
  }

  if (!rawText && isNonEmptyString(input.body)) {
    const lines = input.body.split(/\r?\n/)
    let inSection = false
    const captured: string[] = []
    for (const line of lines) {
      if (DECLARED_CHECKS_HEADING_RE.test(line.trim())) {
        inSection = true
        continue
      }
      if (inSection) {
        if (/^#{1,4}\s+/.test(line.trim())) {
          break
        }
        captured.push(line)
        continue
      }
      const inlineMatch = INLINE_DECLARED_CHECKS_RE.exec(line.trim())
      if (inlineMatch?.[1]) {
        captured.push(inlineMatch[1].trim())
      }
    }
    rawText = captured.join('\n').trim()
  }

  if (!rawText || PLACEHOLDER_CHECK_RE.test(rawText.replace(/\s+/g, ' ').trim())) {
    return {
      present: false,
      text: '',
      hasCommand: false,
      hasExpectedResult: false,
      valid: false,
      missingReason: '缺少「声明的检查」一节',
    }
  }

  const hasCommand = COMMAND_IN_CHECKS_RE.test(rawText)
  const hasExpectedResult = EXPECTED_RESULT_IN_CHECKS_RE.test(rawText)

  if (!hasCommand && !hasExpectedResult) {
    return {
      present: true,
      text: rawText,
      hasCommand: false,
      hasExpectedResult: false,
      valid: false,
      missingReason: '「声明的检查」缺少可执行命令和预期结果',
    }
  }
  if (!hasCommand) {
    return {
      present: true,
      text: rawText,
      hasCommand: false,
      hasExpectedResult: true,
      valid: false,
      missingReason: '「声明的检查」缺少可执行命令',
    }
  }
  if (!hasExpectedResult) {
    return {
      present: true,
      text: rawText,
      hasCommand: true,
      hasExpectedResult: false,
      valid: false,
      missingReason: '「声明的检查」缺少预期结果说明',
    }
  }

  return {
    present: true,
    text: rawText,
    hasCommand: true,
    hasExpectedResult: true,
    valid: true,
    missingReason: null,
  }
}

export interface ExtractedReadonlyWaypoints {
  readonly hasWaypoints: boolean
  readonly hints: readonly string[]
}

/**
 * Extracts file or scope waypoints for readonly tickets (Spec §4.1 P5, §6.4).
 */
export function extractReadonlyWaypoints(input: {
  readonly title?: string
  readonly body?: string
  readonly files?: readonly string[]
}): ExtractedReadonlyWaypoints {
  const hints: string[] = []
  const seen = new Set<string>()
  const addHint = (h: string) => {
    const clean = h.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    hints.push(clean)
  }

  if (Array.isArray(input.files)) {
    for (const f of input.files) {
      if (isNonEmptyString(f)) addHint(f)
    }
  }

  const body = isNonEmptyString(input.body) ? input.body : ''
  const title = isNonEmptyString(input.title) ? input.title : ''

  if (body) {
    const lines = body.split(/\r?\n/)
    let inWaypointSection = false
    for (const line of lines) {
      const trimmed = line.trim()
      if (WAYPOINT_HEADING_RE.test(trimmed)) {
        inWaypointSection = true
        continue
      }
      if (inWaypointSection) {
        if (/^#{1,4}\s+/.test(trimmed)) {
          inWaypointSection = false
        } else if (trimmed && !PLACEHOLDER_CHECK_RE.test(trimmed)) {
          addHint(trimmed.replace(/^[-*]\s*/, ''))
        }
      }
    }
  }

  const combined = `${title}\n${body}`
  if (hints.length === 0 && PATH_LIKE_TOKEN_RE.test(combined)) {
    const matches = combined.match(
      /`[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+(?:-\d+)?)?`|(?:packages|plugins|src|docs|scripts|tests|app|lib)\/[A-Za-z0-9._/-]+|`[A-Za-z0-9._-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yaml|yml|css|html|py|go|rs)`/g,
    )
    if (matches) {
      for (const m of matches.slice(0, 8)) {
        addHint(m.replace(/^`|`$/g, ''))
      }
    }
  }

  return {
    hasWaypoints: hints.length > 0,
    hints,
  }
}

export interface PlanPrincipleTicketEntry {
  readonly ticketKey: string
  readonly title: string
  readonly body?: string
  readonly labels?: readonly string[]
  readonly files?: readonly string[]
  readonly declaredChecks?: string | readonly string[]
  readonly ticketKind?: 'spec' | 'map'
  readonly roleKey?: string
  readonly track?: TrackId
  readonly enableWriteTools?: boolean
  readonly readOnly?: boolean
  /** Planned workspace write permission (computed for the plan). */
  readonly writeTools: boolean
  /** Planned worker-start CLI command string (for P2 `--base-branch` verification). */
  readonly workerStartCommand?: string
  /** Optional rendered spec markdown (for P3 verification). */
  readonly specMarkdown?: string
  /** Optional precomputed assignment result (otherwise recomputed via `matchTicketAssignment`). */
  readonly assignment?: TicketAssignmentResult | null
  /** Optional observed active task count for this ticket (for P7). */
  readonly activeTaskCount?: number
}

export interface EvaluatePlanPrinciplesInput {
  readonly tickets: readonly PlanPrincipleTicketEntry[]
  readonly integrationBranch?: string | null
  /** Optional list when caller wants to verify uniqueness across multiple branch sources. */
  readonly integrationBranches?: readonly string[]
  readonly baseCommit?: string | null
  /** True only in browser-side preview where `.git/HEAD` cannot be read from disk. */
  readonly skipBaseCommitCheck?: boolean
  readonly isGitRepo?: boolean
  readonly concurrencyCeiling?: number | null
  readonly departmentIndex?: DepartmentIndex | null
  readonly defaultRoles?: readonly DefaultRoleCandidateLike[]
  readonly memberSkills?: readonly DepartmentMemberEntry[]
  /** Active (non-completed/non-failed/non-cancelled) task count per ticket key (for P7). */
  readonly activeTasksByTicket?: Readonly<Record<string, number>>
  /**
   * Prebuilt coordinator-pack material (P8, #179): when present, P8 renders a probe
   * pack with the 7 self-check items above plus P8 passing, so the measured pack is
   * byte-identical to the one launched later. Absent in browser-side preview, where
   * launch gates on the real pack anyway.
   */
  readonly coordinatorPackInput?: BuildCoordinatorPackInput | null
  /** Test seam: override the pack builder for boundary tests. */
  readonly coordinatorPackBuilder?: (input: BuildCoordinatorPackInput) => BuiltCoordinatorPack
}

function extractBaseBranchesFromCommand(command: string): string[] {
  if (!command) return []
  const out: string[] = []
  const re = /--base-branch(?:\s+|=)(?:'([^']+)'|"([^"]+)"|(\S+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(command)) !== null) {
    const val = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (val) out.push(val)
  }
  return out
}

function hasWritableMapLabel(labels: readonly string[] | undefined): boolean {
  if (!Array.isArray(labels)) return false
  return labels.some((l) => isNonEmptyString(l) && WRITABLE_MAP_LABELS.has(l.trim().toLowerCase()))
}

/**
 * Deterministically evaluates all 7 Plan Principles (Spec §4.1 & §4.2) with 0 LLM calls.
 * Reuses `matchTicketAssignment` and `inferTicketWriteTools` from `department-assignment.ts` directly.
 */
export function evaluatePlanPrinciples(
  input: EvaluatePlanPrinciplesInput,
): PlanPrincipleChecklistResult {
  const tickets: readonly PlanPrincipleTicketEntry[] = Array.isArray(input.tickets) ? input.tickets : []
  const items: PlanPrincipleItem[] = []

  // -------------------------------------------------------------------------
  // P1 (blocking): 改代码的票必须拿到可写权限：权限跟着票，不从角色继承
  // -------------------------------------------------------------------------
  {
    const badKeys: string[] = []
    const details: string[] = []
    for (const t of tickets) {
      const expectedWritable = inferTicketWriteTools({
        labels: t.labels,
        ticketKind: t.ticketKind,
        enableWriteTools: t.enableWriteTools,
        readOnly: t.readOnly,
      })
      const explicitCodeLabel = hasWritableMapLabel(t.labels)
      if ((expectedWritable || explicitCodeLabel) && t.writeTools !== true) {
        badKeys.push(t.ticketKey)
        details.push(`#${t.ticketKey} 是改代码票，但计划只给了只读权限（权限必须跟着票，不从角色继承）`)
      }
    }
    items.push({
      id: 'P1',
      name: '改代码的票必须拿到可写权限',
      severity: 'blocking',
      status: badKeys.length > 0 ? 'blocking' : 'pass',
      summary:
        badKeys.length > 0
          ? `${badKeys.length} 张改代码票未拿到可写权限`
          : '所有改代码票均已获得可写权限',
      details,
      ticketKeys: badKeys,
      quickFixHint: badKeys.length > 0 ? '确认票面标签与可写权限一致，不从角色继承只读属性' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P2 (blocking): 依赖票建立在它依赖的票的成果之上：有且只有一条集成分支，
  // 起点提交已记录；每张实现票的启动命令都带 `--base-branch <集成分支>`
  // -------------------------------------------------------------------------
  {
    const branch = isNonEmptyString(input.integrationBranch) ? input.integrationBranch.trim() : ''
    const baseCommit = isNonEmptyString(input.baseCommit) ? input.baseCommit.trim() : ''
    const details: string[] = []
    const badKeys: string[] = []

    const distinctBranches = new Set<string>()
    if (branch) distinctBranches.add(branch)
    if (Array.isArray(input.integrationBranches)) {
      for (const b of input.integrationBranches) {
        if (isNonEmptyString(b)) distinctBranches.add(b.trim())
      }
    }

    if (!branch || !VALID_GIT_BRANCH_RE.test(branch)) {
      details.push('计划未写明有效的集成分支（每次运行必须有且只有一条集成分支）')
    }
    if (distinctBranches.size > 1) {
      details.push(`检测到多条集成分支（${[...distinctBranches].join('、')}），一次运行只能有一条集成分支`)
    }
    if (!input.skipBaseCommitCheck) {
      if (!baseCommit || !COMMIT_SHA_RE.test(baseCommit)) {
        details.push('集成分支的起点提交（baseCommit）未记录')
      }
    }

    const implTickets = tickets.filter((t) => t.writeTools === true)
    const enforceBaseBranch = input.isGitRepo !== false
    if (enforceBaseBranch) {
      for (const t of implTickets) {
        const cmd = isNonEmptyString(t.workerStartCommand) ? t.workerStartCommand : ''
        const foundBranches = extractBaseBranchesFromCommand(cmd)
        if (!cmd || foundBranches.length === 0) {
          badKeys.push(t.ticketKey)
          details.push(`#${t.ticketKey} 启动命令缺少 --base-branch ${branch || '<集成分支>'}`)
        } else if (branch && !foundBranches.every((b) => b === branch)) {
          badKeys.push(t.ticketKey)
          details.push(
            `#${t.ticketKey} 启动命令的 --base-branch（${foundBranches.join('、')}）与计划集成分支（${branch}）不一致`,
          )
        } else if (!/--worktree(?:\s+|=)new-child\b/.test(cmd)) {
          badKeys.push(t.ticketKey)
          details.push(`#${t.ticketKey} 启动命令缺少 --worktree new-child`)
        }
      }
    }

    items.push({
      id: 'P2',
      name: '依赖票建立在集成分支与起点提交之上',
      severity: 'blocking',
      status: details.length > 0 ? 'blocking' : 'pass',
      summary:
        details.length > 0
          ? `集成分支或启动命令缺少 --base-branch（${details.length} 项）`
          : `集成分支 ${branch}${baseCommit ? ` @ ${baseCommit.slice(0, 7)}` : ''}，全部实现票均带 --base-branch`,
      details,
      ticketKeys: badKeys,
      quickFixHint: details.length > 0 ? '确认计划写明唯一集成分支、起点提交与每张实现票的 --base-branch 参数' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P3 (blocking): 每张实现票声明检查：规格里有「声明的检查」一节，写命令和预期结果
  // -------------------------------------------------------------------------
  {
    const badKeys: string[] = []
    const details: string[] = []
    for (const t of tickets) {
      if (t.writeTools !== true) continue
      const extracted = extractDeclaredChecks({
        body: t.body,
        declaredChecks: t.declaredChecks,
      })
      if (!extracted.valid) {
        badKeys.push(t.ticketKey)
        details.push(`#${t.ticketKey}：${extracted.missingReason ?? '缺少「声明的检查」'}`)
      } else if (isNonEmptyString(t.specMarkdown) && !t.specMarkdown.includes('声明的检查')) {
        badKeys.push(t.ticketKey)
        details.push(`#${t.ticketKey}：生成的规格文件缺少「声明的检查」一节`)
      }
    }

    items.push({
      id: 'P3',
      name: '每张实现票声明检查',
      severity: 'blocking',
      status: badKeys.length > 0 ? 'blocking' : 'pass',
      summary:
        badKeys.length > 0
          ? `${badKeys.length} 张实现票缺少有效的「声明的检查」（命令与预期结果）`
          : '所有实现票均已声明检查命令与预期结果',
      details,
      ticketKeys: badKeys,
      quickFixHint: badKeys.length > 0 ? '在票正文补充「## 声明的检查」一节，写明检查命令与预期结果' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P4 (warning): 部门归属与票对得上：显式指定的部门，它的管辖范围和票面没有一个词相交
  // -------------------------------------------------------------------------
  {
    const warnKeys: string[] = []
    const details: string[] = []
    for (const t of tickets) {
      const assignment =
        t.assignment ??
        matchTicketAssignment({
          ticket: {
            title: t.title,
            body: t.body,
            labels: t.labels,
            roleKey: t.roleKey,
            ticketKind: t.ticketKind,
            enableWriteTools: t.enableWriteTools,
          },
          track: t.track ?? 'balanced',
          departmentIndex: input.departmentIndex,
          defaultRoles: input.defaultRoles,
          memberSkills: input.memberSkills,
        })

      if (assignment.source === 'explicit' && assignment.kind === 'department' && assignment.department) {
        const dept = assignment.department
        const titleText = isNonEmptyString(t.title) ? t.title.trim() : ''
        const labelText = Array.isArray(t.labels)
          ? t.labels.filter(isNonEmptyString).map((l) => l.trim()).join(' ')
          : ''
        const titleAndLabels = [titleText, labelText].filter(Boolean).join('\n')
        const titleAndLabelsLower = titleAndLabels.toLowerCase()
        const bodyFocus = extractTicketBodyForMatching(t.body)
        const bodyFocusLower = bodyFocus.toLowerCase()

        const intersects = dept.scopeTerms.some((term) => {
          const hitHead = scopeTermMatchesText(term, titleAndLabels, titleAndLabelsLower)
          const hitBody = !isShortAsciiScopeTerm(term) && scopeTermMatchesText(term, bodyFocus, bodyFocusLower)
          return hitHead || hitBody
        })

        if (!intersects) {
          warnKeys.push(t.ticketKey)
          const scopeDesc = dept.scopeTerms.length > 0 ? dept.scopeTerms.join('、') : '空范围'
          details.push(
            `#${t.ticketKey} 显式指定了「${dept.name}」，但票面与管辖范围（${scopeDesc}）无词项相交`,
          )
        }
      }
    }

    items.push({
      id: 'P4',
      name: '部门归属与票对得上',
      severity: 'warning',
      status: warnKeys.length > 0 ? 'warning' : 'pass',
      summary:
        warnKeys.length > 0
          ? `${warnKeys.length} 张票的显式部门归属与票面词项无交集`
          : '部门归属均与票面相符',
      details,
      ticketKeys: warnKeys,
      quickFixHint: warnKeys.length > 0 ? '可一键改为默认归属，或核对显式指定的部门' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P5 (warning): 只读票带路标：只读票的规格里有文件或范围提示
  // -------------------------------------------------------------------------
  {
    const warnKeys: string[] = []
    const details: string[] = []
    for (const t of tickets) {
      if (t.writeTools !== false) continue
      const wp = extractReadonlyWaypoints({
        title: t.title,
        body: t.body,
        files: t.files,
      })
      if (!wp.hasWaypoints) {
        warnKeys.push(t.ticketKey)
        details.push(`#${t.ticketKey} 是只读票但缺少文件路径或范围路标`)
      }
    }

    items.push({
      id: 'P5',
      name: '只读票带路标',
      severity: 'warning',
      status: warnKeys.length > 0 ? 'warning' : 'pass',
      summary:
        warnKeys.length > 0
          ? `${warnKeys.length} 张只读票缺少文件或范围路标`
          : '只读票均带路标（或本批无只读票）',
      details,
      ticketKeys: warnKeys,
      quickFixHint: warnKeys.length > 0 ? '在只读票中补充 files 或正文文件/目录路径提示' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P6 (blocking): 并发上限写在计划里
  // -------------------------------------------------------------------------
  {
    const cap = input.concurrencyCeiling
    const validCap = typeof cap === 'number' && Number.isInteger(cap) && cap >= 1
    items.push({
      id: 'P6',
      name: '并发上限写在计划里',
      severity: 'blocking',
      status: validCap ? 'pass' : 'blocking',
      summary: validCap ? `计划并发上限：${cap}` : '计划缺少有效的并发上限（需为 >= 1 的整数）',
      details: validCap ? [] : ['计划未写明正整数并发上限（concurrencyCeiling）'],
      ticketKeys: [],
      quickFixHint: validCap ? null : '在计划或路由配置中指定正整数并发上限',
    })
  }

  // -------------------------------------------------------------------------
  // P7 (blocking): 一张票同时只有一条活动任务；重派之后旧任务取消
  // -------------------------------------------------------------------------
  {
    const badKeys: string[] = []
    const details: string[] = []
    const seenCounts = new Map<string, number>()

    for (const t of tickets) {
      const k = t.ticketKey.trim()
      seenCounts.set(k, (seenCounts.get(k) ?? 0) + 1)
    }

    for (const [k, count] of seenCounts.entries()) {
      if (count > 1) {
        badKeys.push(k)
        details.push(`#${k} 在本计划中重复出现 ${count} 次，违反「一张票同时只有一条活动任务」`)
      }
    }

    const checkedLive = new Set<string>()
    for (const t of tickets) {
      const k = t.ticketKey.trim()
      if (checkedLive.has(k)) continue
      checkedLive.add(k)
      const fromMap = input.activeTasksByTicket?.[k] ?? 0
      const fromTicket = typeof t.activeTaskCount === 'number' ? t.activeTaskCount : 0
      const activeCount = Math.max(fromMap, fromTicket)
      if (activeCount >= 1) {
        if (!badKeys.includes(k)) badKeys.push(k)
        details.push(
          `#${k} 已有 ${activeCount} 条未取消的活动任务，请先取消旧任务后再重派或启动`,
        )
      }
    }

    items.push({
      id: 'P7',
      name: '一张票同时只有一条活动任务',
      severity: 'blocking',
      status: badKeys.length > 0 ? 'blocking' : 'pass',
      summary:
        badKeys.length > 0
          ? `${badKeys.length} 张票存在重复或未取消的旧活动任务`
          : '每张票均只对应一条活动任务',
      details,
      ticketKeys: badKeys,
      quickFixHint: badKeys.length > 0 ? '先取消旧任务并去除计划内重复票号' : null,
    })
  }

  // -------------------------------------------------------------------------
  // P8 (blocking, #179): 协调者包必须塞进硬性字数预算：超限包会溢出协调者的
  // 启动上下文。用「P1–P7 结果 + P8 通过」渲染一次探测包来测量——探测包与
  // 启动时真正发出的包逐字节一致，测量才自洽。
  // -------------------------------------------------------------------------
  {
    const packInput = input.coordinatorPackInput
    const maxChars = maxCoordinatorPackChars(
      packInput && Array.isArray(packInput.tasks) ? packInput.tasks.length : tickets.length,
    )
    const builder = input.coordinatorPackBuilder ?? buildCoordinatorPack
    const usable =
      packInput &&
      isNonEmptyString(packInput.planId) &&
      isNonEmptyString(packInput.runCreateCommand)
    if (!usable) {
      // 浏览器侧预览没有真实命令材料，无法渲染探测包；启动时由插件构建后硬校验。
      items.push({
        id: 'P8',
        name: '协调者包在上限内',
        severity: 'blocking',
        status: 'pass',
        summary: `协调者包预算启动时校验（上限约 ${maxChars} 字）`,
        details: [`此处无协调者包材料，仅标注预算；启动时协调者包会按 ${maxChars} 字上限完整校验`],
        ticketKeys: [],
        quickFixHint: null,
      })
    } else {
      const probeItems: PlanPrincipleItem[] = [
        ...items,
        {
          id: 'P8',
          name: '协调者包在上限内',
          severity: 'blocking',
          status: 'pass',
          summary: '',
          details: [],
          ticketKeys: [],
          quickFixHint: null,
        },
      ]
      const probeChecklist: PlanPrincipleChecklistResult = {
        passed: true,
        hasBlocking: false,
        blockingCount: 0,
        warningCount: 0,
        passedCount: probeItems.length,
        summaryLine: `计划自检 ${probeItems.length} 项通过`,
        items: probeItems,
      }
      const built = builder({ ...packInput, principleChecklist: probeChecklist })
      const overflow = built.chars - maxChars
      items.push({
        id: 'P8',
        name: '协调者包在上限内',
        severity: 'blocking',
        status: overflow > 0 ? 'blocking' : 'pass',
        summary:
          overflow > 0
            ? `协调者包超出上限 ${overflow} 字（${built.chars}/${maxChars}）`
            : `协调者包在上限内（${built.chars}/${maxChars}）`,
        details:
          overflow > 0
            ? [`协调者包渲染结果 ${built.chars} 字，超出上限 ${maxChars} 字 ${overflow} 字（裁剪到第 ${built.trimStageApplied} 级仍超）`]
            : [],
        ticketKeys: [],
        quickFixHint: overflow > 0 ? '把地图拆小，或减少票数，再重新自动派发' : null,
      })
    }
  }

  let blockingCount = 0
  let warningCount = 0
  let passedCount = 0
  for (const item of items) {
    if (item.status === 'blocking') blockingCount += 1
    else if (item.status === 'warning') warningCount += 1
    else passedCount += 1
  }

  const hasBlocking = blockingCount > 0
  const passed = !hasBlocking
  const summaryLine = hasBlocking
    ? `计划自检未通过（${blockingCount} 项阻止，${warningCount} 项提示，禁止启动）`
    : warningCount > 0
      ? `计划自检通过（${passedCount}/${items.length} 通过，${warningCount} 项提示）`
      : `计划自检 ${items.length} 项通过`

  return {
    passed,
    hasBlocking,
    blockingCount,
    warningCount,
    passedCount,
    summaryLine,
    items,
  }
}

/**
 * Formats Section 1 ("## 1. 计划自检结果") for `coordinator-pack.md` (Spec §4.2, §6.3).
 */
export function formatPlanPrinciplesSection(
  checklist: PlanPrincipleChecklistResult,
  opts?: { readonly compact?: boolean; readonly ultraCompact?: boolean },
): string[] {
  const lines: string[] = ['## 1. 计划自检结果']
  const badge = (item: PlanPrincipleItem): string =>
    item.status === 'pass' ? `${item.id}:通过` : item.status === 'warning' ? `${item.id}:提示` : `${item.id}:阻止`

  if (opts?.ultraCompact) {
    lines.push(
      `- ${checklist.summaryLine}（${checklist.items.map(badge).join('/')}；有阻止项禁跑）`,
    )
    return lines
  }

  lines.push(`- 结论：${checklist.summaryLine}（包内若含阻止项禁止执行任何启动命令）`)
  lines.push(`- 清单：${checklist.items.map(badge).join(' · ')}`)

  if (!opts?.compact) {
    for (const item of checklist.items) {
      if (item.status === 'pass') continue
      const tag = item.status === 'blocking' ? '阻止' : '提示'
      const detail = item.details.length > 0 ? item.details.slice(0, 3).join('；') : item.summary
      lines.push(`- [${tag}] ${item.id} ${item.name}：${detail}`)
    }
  } else {
    const nonPass = checklist.items.filter((i) => i.status !== 'pass')
    if (nonPass.length > 0) {
      lines.push(
        `- 关注项：${nonPass.map((i) => `${i.id}(${i.status === 'blocking' ? '阻止' : '提示'}) ${i.summary}`).join('；')}`,
      )
    }
  }

  return lines
}

export function getPrincipleItem(
  checklist: PlanPrincipleChecklistResult,
  id: PlanPrincipleId,
): PlanPrincipleItem | undefined {
  return checklist.items.find((i) => i.id === id)
}
