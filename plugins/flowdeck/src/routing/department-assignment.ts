/**
 * Default-First Role Structure, Department Index, Department Role Prompt Generator,
 * Deterministic Ticket Assignment & Ticket-Driven Write Permission (ADR-0016, Spec §2.2, §2.5–§2.7).
 *
 * Strictly ZERO Node built-in imports and ZERO LLM calls so both the Worker planner
 * (`demand-planner.ts` / `classifier.ts`) and the browser Panel (`routing-preview.ts`)
 * execute the exact same assignment and permission functions.
 */
import type {
  DepartmentDefinition,
  DepartmentIndex,
  DepartmentMemberEntry,
  MemberSkillSummary,
  TicketAssignmentKind,
  TicketAssignmentSource,
  TrackId,
} from '../orca-types.ts'

export const TRACK_DEFAULT_ROLE_KEYS: Readonly<Record<TrackId, string>> = Object.freeze({
  deep: 'builtin/architect',
  balanced: 'builtin/researcher',
  execution: 'builtin/implementer',
})

export const TRACK_DEFAULT_ROLE_SLUGS: ReadonlySet<string> = new Set([
  'architect',
  'researcher',
  'implementer',
])

export const TRACK_DEFAULT_ROLE_KEY_SET: ReadonlySet<string> = new Set([
  TRACK_DEFAULT_ROLE_KEYS.deep,
  TRACK_DEFAULT_ROLE_KEYS.balanced,
  TRACK_DEFAULT_ROLE_KEYS.execution,
])

export const TRACK_DEFAULT_ROLE_NAMES: Readonly<Record<TrackId, string>> = Object.freeze({
  deep: '系统架构师',
  balanced: '调研取证专员',
  execution: '实现工程师',
})

export function isTrackDefaultRoleKey(key: string): boolean {
  const clean = String(key ?? '').trim().toLowerCase()
  return TRACK_DEFAULT_ROLE_KEY_SET.has(clean)
}

export const EMPTY_DEPARTMENT_INDEX: DepartmentIndex = Object.freeze({
  schemaVersion: 1,
  departments: Object.freeze([]),
  other: Object.freeze([]),
})

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function normalizeMemberEntry(raw: unknown): DepartmentMemberEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const key = isNonEmptyString(r.key) ? r.key.trim() : ''
  if (!key) return null
  const name = isNonEmptyString(r.name) ? r.name.trim() : key
  const scope = isNonEmptyString(r.scope) ? r.scope.trim() : undefined
  const filePath = isNonEmptyString(r.path) ? r.path.trim() : undefined
  return {
    key,
    name,
    ...(scope ? { scope } : {}),
    ...(filePath ? { path: filePath } : {}),
  }
}

export function normalizeDepartmentIndex(raw: unknown): DepartmentIndex {
  if (!raw || typeof raw !== 'object') return EMPTY_DEPARTMENT_INDEX
  const obj = raw as Record<string, unknown>
  const departments: DepartmentDefinition[] = []
  const seenDeptIds = new Set<string>()
  const seenMemberKeys = new Set<string>()

  if (Array.isArray(obj.departments)) {
    for (const item of obj.departments) {
      if (!item || typeof item !== 'object') continue
      const d = item as Record<string, unknown>
      const id = isNonEmptyString(d.id) ? d.id.trim().toLowerCase() : ''
      const name = isNonEmptyString(d.name) ? d.name.trim() : ''
      if (!id || !name || seenDeptIds.has(id)) continue
      seenDeptIds.add(id)

      const roleKey = isNonEmptyString(d.roleKey) ? d.roleKey.trim() : `dept/${id}`
      const scopeTerms: string[] = []
      const seenTerms = new Set<string>()
      if (Array.isArray(d.scopeTerms)) {
        for (const t of d.scopeTerms) {
          if (!isNonEmptyString(t)) continue
          const clean = t.trim()
          const low = clean.toLowerCase()
          if (seenTerms.has(low)) continue
          seenTerms.add(low)
          scopeTerms.push(clean)
        }
      }

      const members: DepartmentMemberEntry[] = []
      if (Array.isArray(d.members)) {
        for (const m of d.members) {
          const entry = normalizeMemberEntry(m)
          if (!entry || seenMemberKeys.has(entry.key)) continue
          seenMemberKeys.add(entry.key)
          members.push(entry)
        }
      }

      departments.push({
        id,
        roleKey,
        name,
        scopeTerms,
        members,
      })
    }
  }

  const other: DepartmentMemberEntry[] = []
  if (Array.isArray(obj.other)) {
    for (const m of obj.other) {
      const entry = normalizeMemberEntry(m)
      if (!entry || seenMemberKeys.has(entry.key)) continue
      seenMemberKeys.add(entry.key)
      other.push(entry)
    }
  }

  return {
    schemaVersion: 1,
    departments,
    other,
  }
}

/**
 * Generates the task instructions for a Department Role strictly per Spec §2.2:
 * - Only contains: scope, member list (one per line with path), and the instruction
 *   to load fitting members for the task and name who was used in the report.
 * - Carries NO read-only attribute (workspace permission comes from the ticket).
 * - Is a single Worker and spawns NO sub-agents.
 */
export function buildDepartmentRolePrompt(dept: DepartmentDefinition): string {
  const scopeLine = dept.scopeTerms.length > 0 ? dept.scopeTerms.join('、') : dept.name
  const memberLines =
    dept.members.length > 0
      ? dept.members.map((m) => {
          const pathPart = m.path ? `（${m.path}）` : ''
          const scopePart = m.scope ? `：${m.scope}` : ''
          return `- \`${m.key}\` — ${m.name}${pathPart}${scopePart}`
        })
      : ['- （当前部门暂无成员 skill）']

  return [
    `# 部门角色：${dept.name}`,
    '',
    '## 管辖范围',
    scopeLine,
    '',
    '## 成员名单',
    ...memberLines,
    '',
    '## 执行规则',
    '- 你是本任务的单个 Worker，不要向下派发子 Agent。',
    '- 按任务加载对应成员，并在回报里写明用了谁（如未加载任何成员，也请在回报里写明）。',
  ].join('\n')
}

export interface DefaultRoleCandidateLike {
  readonly key: string
  readonly slug?: string
  readonly name: string
  readonly track?: TrackId | null
}

export interface AssignmentTicketInput {
  readonly title: string
  readonly body?: string
  readonly labels?: readonly string[]
  readonly roleKey?: string
  readonly ticketKind?: 'spec' | 'map'
  readonly enableWriteTools?: boolean
}

export interface TicketAssignmentResult {
  readonly kind: TicketAssignmentKind
  readonly source: TicketAssignmentSource
  readonly departmentId: string | null
  readonly departmentName: string | null
  readonly roleKey: string
  readonly roleName: string
  readonly matchedTerms: readonly string[]
  readonly reason: string
  readonly department: DepartmentDefinition | null
  readonly memberSkill: DepartmentMemberEntry | null
}

const ASCII_ALNUM_ONLY_RE = /^[A-Za-z0-9_-]+$/

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function scopeTermMatchesText(term: string, text: string, textLower: string): boolean {
  const clean = term.trim()
  if (!clean || !text) return false
  if (ASCII_ALNUM_ONLY_RE.test(clean)) {
    // Enforce ASCII alphanumeric boundary so e.g. "UI" matches "Preset UI 闭环" / "UI设计"
    // and never falsely matches substrings inside English words like "build", "suite", "require".
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(clean)}(?![A-Za-z0-9])`, 'i')
    return re.test(text)
  }
  return textLower.includes(clean.toLowerCase())
}

function extractExplicitRoleLabel(labels: readonly string[] | undefined): string | null {
  if (!Array.isArray(labels)) return null
  for (const raw of labels) {
    if (!isNonEmptyString(raw)) continue
    const trimmed = raw.trim()
    if (trimmed.toLowerCase().startsWith('role:')) {
      const value = trimmed.slice('role:'.length).trim()
      if (value) return value
    }
  }
  return null
}

function resolveDefaultRole(
  track: TrackId,
  defaultRoles?: readonly DefaultRoleCandidateLike[],
): { key: string; name: string } {
  const targetKey = TRACK_DEFAULT_ROLE_KEYS[track]
  const found = defaultRoles?.find(
    (r) => r.key.toLowerCase() === targetKey || r.slug?.toLowerCase() === targetKey.slice('builtin/'.length),
  )
  return {
    key: found?.key || targetKey,
    name: found?.name || TRACK_DEFAULT_ROLE_NAMES[track],
  }
}

function findDepartment(
  departments: readonly DepartmentDefinition[],
  wantedRaw: string,
): DepartmentDefinition | null {
  const wanted = wantedRaw.trim().toLowerCase()
  if (!wanted) return null
  const stripped = wanted.startsWith('dept/') ? wanted.slice('dept/'.length) : wanted
  return (
    departments.find(
      (d) =>
        d.id.toLowerCase() === stripped ||
        d.roleKey.toLowerCase() === wanted ||
        d.name.toLowerCase() === wanted,
    ) ?? null
  )
}

function findMemberSkill(
  departmentIndex: DepartmentIndex,
  extraMemberSkills: readonly DepartmentMemberEntry[] | undefined,
  wantedRaw: string,
): { entry: DepartmentMemberEntry; department: DepartmentDefinition | null } | null {
  const wanted = wantedRaw.trim().toLowerCase()
  if (!wanted) return null
  for (const dept of departmentIndex.departments) {
    const hit = dept.members.find(
      (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`),
    )
    if (hit) return { entry: hit, department: dept }
  }
  const hitOther = departmentIndex.other.find(
    (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`),
  )
  if (hitOther) return { entry: hitOther, department: null }
  if (extraMemberSkills) {
    const hitExtra = extraMemberSkills.find(
      (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`),
    )
    if (hitExtra) return { entry: hitExtra, department: null }
  }
  return null
}

/**
 * Deterministic Default-First Ticket Assignment (ADR-0016, Spec §2.5):
 *   1. Explicit specification (`roleKey` / `role:*` label) -> highest priority
 *      (can pin a department `dept/<id>`, `'default'` / a Track Default Role, or a specific Member Skill)
 *   2. Department scope intersection against ticket text (title + optional body + optional labels):
 *      - At least one scope term must intersect
 *      - Multiple departments hit -> highest distinct matched term count wins (tie-break: `dept.id` ASCII)
 *      - Zero departments -> always default
 *   3. Default -> Track Default Role (`deep -> builtin/architect`, `balanced -> builtin/researcher`, `execution -> builtin/implementer`)
 */
export function matchTicketAssignment(input: {
  readonly ticket: AssignmentTicketInput
  readonly track: TrackId
  readonly departmentIndex?: DepartmentIndex | null
  readonly defaultRoles?: readonly DefaultRoleCandidateLike[]
  readonly memberSkills?: readonly DepartmentMemberEntry[]
}): TicketAssignmentResult {
  const index = input.departmentIndex ?? EMPTY_DEPARTMENT_INDEX
  const departments = index.departments
  const trackDefault = resolveDefaultRole(input.track, input.defaultRoles)

  // Step 1: Explicit assignment (roleKey > role:<val> label)
  const explicitRoleRaw = isNonEmptyString(input.ticket.roleKey)
    ? input.ticket.roleKey.trim()
    : extractExplicitRoleLabel(input.ticket.labels)
  if (explicitRoleRaw) {
    const low = explicitRoleRaw.toLowerCase()
    if (low === 'default') {
      return {
        kind: 'default',
        source: 'explicit',
        departmentId: null,
        departmentName: null,
        roleKey: trackDefault.key,
        roleName: trackDefault.name,
        matchedTerms: [],
        reason: '显式指定：默认',
        department: null,
        memberSkill: null,
      }
    }

    // Check explicit department (`dept/<id>` or department id/name)
    const dept = findDepartment(departments, explicitRoleRaw)
    if (dept) {
      return {
        kind: 'department',
        source: 'explicit',
        departmentId: dept.id,
        departmentName: dept.name,
        roleKey: dept.roleKey,
        roleName: dept.name,
        matchedTerms: [],
        reason: `显式指定：${dept.name}`,
        department: dept,
        memberSkill: null,
      }
    }

    // Check explicit Track Default Role (`builtin/architect|researcher|implementer` or slug)
    const matchedDefault = (input.defaultRoles ?? []).find(
      (r) =>
        isTrackDefaultRoleKey(r.key) &&
        (r.key.toLowerCase() === low || (r.slug && r.slug.toLowerCase() === low)),
    )
    if (matchedDefault) {
      return {
        kind: 'default',
        source: 'explicit',
        departmentId: null,
        departmentName: null,
        roleKey: matchedDefault.key,
        roleName: matchedDefault.name,
        matchedTerms: [],
        reason: `显式指定：默认 (${matchedDefault.name})`,
        department: null,
        memberSkill: null,
      }
    }
    for (const tid of ['deep', 'balanced', 'execution'] as const) {
      const defKey = TRACK_DEFAULT_ROLE_KEYS[tid]
      const defSlug = defKey.slice('builtin/'.length)
      if (low === defKey || low === defSlug) {
        const resolved = resolveDefaultRole(tid, input.defaultRoles)
        return {
          kind: 'default',
          source: 'explicit',
          departmentId: null,
          departmentName: null,
          roleKey: resolved.key,
          roleName: resolved.name,
          matchedTerms: [],
          reason: `显式指定：默认 (${resolved.name})`,
          department: null,
          memberSkill: null,
        }
      }
    }

    // Check explicit Member Skill
    const skillHit = findMemberSkill(index, input.memberSkills, explicitRoleRaw)
    if (skillHit) {
      return {
        kind: 'member_skill',
        source: 'explicit',
        departmentId: skillHit.department?.id ?? null,
        departmentName: skillHit.department?.name ?? null,
        roleKey: skillHit.entry.key,
        roleName: skillHit.entry.name,
        matchedTerms: [],
        reason: `显式指定成员 skill：${skillHit.entry.name}`,
        department: skillHit.department,
        memberSkill: skillHit.entry,
      }
    }
  }

  // Step 2: Department scope intersection (default-first; zero departments -> all default)
  if (departments.length > 0) {
    const title = isNonEmptyString(input.ticket.title) ? input.ticket.title.trim() : ''
    const body = isNonEmptyString(input.ticket.body) ? input.ticket.body.trim() : ''
    const labelText = Array.isArray(input.ticket.labels)
      ? input.ticket.labels
          .filter(isNonEmptyString)
          .map((l) => l.trim())
          .join(' ')
      : ''
    const haystack = [title, body, labelText].filter(Boolean).join('\n')
    const haystackLower = haystack.toLowerCase()

    if (haystack) {
      const hits: Array<{ dept: DepartmentDefinition; matchedTerms: string[] }> = []
      for (const dept of departments) {
        const matchedTerms: string[] = []
        for (const term of dept.scopeTerms) {
          if (scopeTermMatchesText(term, haystack, haystackLower)) {
            matchedTerms.push(term)
          }
        }
        if (matchedTerms.length > 0) {
          hits.push({ dept, matchedTerms })
        }
      }

      if (hits.length > 0) {
        hits.sort((a, b) => {
          if (b.matchedTerms.length !== a.matchedTerms.length) {
            return b.matchedTerms.length - a.matchedTerms.length
          }
          return a.dept.id < b.dept.id ? -1 : a.dept.id > b.dept.id ? 1 : 0
        })
        const winner = hits[0]!
        return {
          kind: 'department',
          source: 'department_scope',
          departmentId: winner.dept.id,
          departmentName: winner.dept.name,
          roleKey: winner.dept.roleKey,
          roleName: winner.dept.name,
          matchedTerms: winner.matchedTerms,
          reason: `命中词：${winner.matchedTerms.join('、')}`,
          department: winner.dept,
          memberSkill: null,
        }
      }
    }
  }

  // Step 3: Default (Track Default Role)
  return {
    kind: 'default',
    source: 'default',
    departmentId: null,
    departmentName: null,
    roleKey: trackDefault.key,
    roleName: trackDefault.name,
    matchedTerms: [],
    reason: departments.length === 0 ? '默认（无部门）' : '默认（未命中部门范围）',
    department: null,
    memberSkill: null,
  }
}

const READONLY_MAP_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:research',
  'wayfinder:grilling',
])

const WRITABLE_MAP_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:task',
  'wayfinder:prototype',
])

/**
 * Ticket-Driven Workspace Write Permission (Spec §2.5, ADR-0016):
 * NEVER inherits `writeTools` from the assigned role.
 * - Explicit `enableWriteTools` boolean always wins.
 * - Map ticket labels: `wayfinder:research` / `wayfinder:grilling` -> readonly (`false`);
 *   `wayfinder:task` / `wayfinder:prototype` -> writable (`true`).
 * - If explicitly marked `ticketKind === 'map'` with none of the writable labels -> readonly (`false`).
 * - Spec tickets (default) -> writable (`true`).
 */
export function inferTicketWriteTools(
  ticket: Pick<AssignmentTicketInput, 'labels' | 'ticketKind' | 'enableWriteTools'> & {
    readonly readOnly?: boolean
  },
): boolean {
  if (typeof ticket.enableWriteTools === 'boolean') return ticket.enableWriteTools
  if (ticket.readOnly === true) return false

  const labels = Array.isArray(ticket.labels)
    ? ticket.labels
        .filter(isNonEmptyString)
        .map((l) => l.trim().toLowerCase())
    : []

  if (labels.some((l) => READONLY_MAP_LABELS.has(l))) return false
  if (labels.some((l) => WRITABLE_MAP_LABELS.has(l))) return true

  if (ticket.ticketKind === 'map') return false
  return true
}

/**
 * Flattens a DepartmentIndex (plus any extra discovered member skills) into one row per member skill,
 * annotated with its owning department name or `'其他'`, for Settings & manual pickers.
 */
export function listMemberSkillsWithDepartment(
  departmentIndex: DepartmentIndex | null | undefined,
  extraSkills?: readonly MemberSkillSummary[],
): MemberSkillSummary[] {
  const index = departmentIndex ?? EMPTY_DEPARTMENT_INDEX
  const extraByKey = new Map<string, MemberSkillSummary>()
  for (const s of extraSkills ?? []) {
    extraByKey.set(s.key, s)
  }

  const out: MemberSkillSummary[] = []
  const seen = new Set<string>()

  for (const dept of index.departments) {
    for (const m of dept.members) {
      if (seen.has(m.key)) continue
      seen.add(m.key)
      const extra = extraByKey.get(m.key)
      out.push({
        key: m.key,
        name: extra?.name || m.name,
        departmentId: dept.id,
        departmentName: dept.name,
        scope: m.scope || extra?.scope || '',
        path: m.path || extra?.path || '',
        origin: extra?.origin || 'user-pack',
        personaBytes: extra?.personaBytes ?? 0,
      })
    }
  }

  for (const m of index.other) {
    if (seen.has(m.key)) continue
    seen.add(m.key)
    const extra = extraByKey.get(m.key)
    out.push({
      key: m.key,
      name: extra?.name || m.name,
      departmentId: null,
      departmentName: '其他',
      scope: m.scope || extra?.scope || '',
      path: m.path || extra?.path || '',
      origin: extra?.origin || 'global-override',
      personaBytes: extra?.personaBytes ?? 0,
    })
  }

  for (const s of extraSkills ?? []) {
    if (seen.has(s.key)) continue
    seen.add(s.key)
    out.push({
      ...s,
      departmentId: s.departmentId ?? null,
      departmentName: s.departmentName || '其他',
    })
  }

  return out
}

export type DepartmentIndexMutationResult =
  | { readonly ok: true; readonly index: DepartmentIndex }
  | { readonly ok: false; readonly error: string }

/**
 * Rename an existing department in `departments.json` without modifying any user role files.
 */
export function renameDepartmentInIndex(
  index: DepartmentIndex,
  departmentId: string,
  newName: string,
): DepartmentIndexMutationResult {
  const cleanId = String(departmentId ?? '').trim().toLowerCase()
  const cleanName = String(newName ?? '').trim()
  if (!cleanId) return { ok: false, error: 'departmentId is required' }
  if (!cleanName) return { ok: false, error: '部门名称不能为空' }

  const normalized = normalizeDepartmentIndex(index)
  const found = normalized.departments.some((d) => d.id.toLowerCase() === cleanId)
  if (!found) return { ok: false, error: `未找到部门：${cleanId}` }

  return {
    ok: true,
    index: {
      schemaVersion: 1,
      departments: normalized.departments.map((d) =>
        d.id.toLowerCase() === cleanId ? { ...d, name: cleanName } : d,
      ),
      other: [...normalized.other],
    },
  }
}

/**
 * Dissolve an existing department in `departments.json`: removes the department and
 * moves all of its member skills into 「其他」 (`other`).
 */
export function dissolveDepartmentInIndex(
  index: DepartmentIndex,
  departmentId: string,
): DepartmentIndexMutationResult {
  const cleanId = String(departmentId ?? '').trim().toLowerCase()
  if (!cleanId) return { ok: false, error: 'departmentId is required' }

  const normalized = normalizeDepartmentIndex(index)
  const target = normalized.departments.find((d) => d.id.toLowerCase() === cleanId)
  if (!target) return { ok: false, error: `未找到部门：${cleanId}` }

  const remainingDepts = normalized.departments.filter((d) => d.id.toLowerCase() !== cleanId)
  const otherKeys = new Set(normalized.other.map((m) => m.key))
  const nextOther: DepartmentMemberEntry[] = [...normalized.other]
  for (const member of target.members) {
    if (!otherKeys.has(member.key)) {
      otherKeys.add(member.key)
      nextOther.push(member)
    }
  }

  return {
    ok: true,
    index: {
      schemaVersion: 1,
      departments: remainingDepts,
      other: nextOther,
    },
  }
}

/**
 * Move a member skill between departments or into 「其他」 (`targetDepartmentId === null | '' | 'other'`).
 */
export function moveMemberInDepartmentIndex(
  index: DepartmentIndex,
  memberKey: string,
  targetDepartmentId: string | null | undefined,
  fallbackMember?: DepartmentMemberEntry | null,
): DepartmentIndexMutationResult {
  const cleanKey = String(memberKey ?? '').trim()
  if (!cleanKey) return { ok: false, error: 'memberKey is required' }

  const rawTarget = typeof targetDepartmentId === 'string' ? targetDepartmentId.trim().toLowerCase() : ''
  const targetId =
    !rawTarget || rawTarget === 'other' || rawTarget === '其他'
      ? null
      : rawTarget.startsWith('dept/')
        ? rawTarget.slice('dept/'.length)
        : rawTarget

  const normalized = normalizeDepartmentIndex(index)
  if (targetId && !normalized.departments.some((d) => d.id.toLowerCase() === targetId)) {
    return { ok: false, error: `目标部门不存在：${targetId}` }
  }

  let movedEntry: DepartmentMemberEntry | null = null
  const strippedDepts = normalized.departments.map((d) => {
    const kept: DepartmentMemberEntry[] = []
    for (const m of d.members) {
      if (m.key === cleanKey) {
        movedEntry = m
      } else {
        kept.push(m)
      }
    }
    return { ...d, members: kept }
  })

  const strippedOther: DepartmentMemberEntry[] = []
  for (const m of normalized.other) {
    if (m.key === cleanKey) {
      movedEntry = movedEntry ?? m
    } else {
      strippedOther.push(m)
    }
  }

  if (!movedEntry && fallbackMember && fallbackMember.key === cleanKey) {
    movedEntry = fallbackMember
  }
  if (!movedEntry) {
    return { ok: false, error: `未找到成员 skill：${cleanKey}` }
  }

  const finalDepts = strippedDepts.map((d) =>
    targetId && d.id.toLowerCase() === targetId ? { ...d, members: [...d.members, movedEntry!] } : d,
  )
  const finalOther = targetId ? strippedOther : [...strippedOther, movedEntry]

  return {
    ok: true,
    index: {
      schemaVersion: 1,
      departments: finalDepts,
      other: finalOther,
    },
  }
}
