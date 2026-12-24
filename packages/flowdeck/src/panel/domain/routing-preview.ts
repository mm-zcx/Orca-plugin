/**
 * packages/flowdeck/src/panel/domain/routing-preview.ts
 *
 * Pure deterministic panel-side preview engine (zero DOM, zero Node built-ins, zero browser storage):
 *   - 0-Token 3-tier track classification (`deep` / `balanced` / `execution`)
 *   - Default-First role & department assignment via shared `matchTicketAssignment` (ADR-0016)
 *   - 3-layer 4-hop fallback chain compilation + cross-hop fidelity notes (Q3=B)
 *   - Dual-granularity cooldown filtering (`agent:<id>` & `model:<id>:<m>`) + concurrency waterline
 *   - Path B single-ticket dispatch preview with active-workspace collision Ticket Worktree escalation (Q2=A)
 *   - Map deterministic wave/conflict/spillover precomputation preview + Coordinator failover (Q4=A)
 *   - Dual status bar tie-break summary (`P0a Pending Gate > P0b Active Cooldown > P1 > P2 > P3`, Q5=A)
 */
import type {
  AgentConcurrencyStats,
  CooldownEntry,
  CoordinatorFailoverSummary,
  DepartmentIndex,
  FlowDeckConfigV1,
  MemberSkillSummary,
  MemberSummary,
  OrcaAgentCatalog,
  PlanPrincipleChecklistResult,
  RosterSearchResult,
  TrackId,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../../../../../plugins/flowdeck/src/orca-types.ts'
import {
  EMPTY_DEPARTMENT_INDEX,
  dissolveDepartmentInIndex,
  inferTicketWriteTools,
  listMemberSkillsWithDepartment,
  matchTicketAssignment,
  moveMemberInDepartmentIndex,
  renameDepartmentInIndex,
  setDepartmentScopeInIndex,
  type TicketAssignmentResult,
} from '../../../../../plugins/flowdeck/src/routing/department-assignment.ts'
import {
  buildDefaultIntegrationBranch,
  evaluatePlanPrinciples,
} from '../../../../../plugins/flowdeck/src/routing/plan-principles.ts'
import {
  computeWorkRouteUrgencyCounts,
  isActiveWorkRouteTicket,
  type OrchestrationUrgencyRunLike,
} from '../../shared/work-route-urgency.ts'

export {
  EMPTY_DEPARTMENT_INDEX,
  buildDefaultIntegrationBranch,
  dissolveDepartmentInIndex,
  evaluatePlanPrinciples,
  inferTicketWriteTools,
  isActiveWorkRouteTicket,
  listMemberSkillsWithDepartment,
  matchTicketAssignment,
  moveMemberInDepartmentIndex,
  renameDepartmentInIndex,
  setDepartmentScopeInIndex,
  type PlanPrincipleChecklistResult,
  type TicketAssignmentResult,
}

export interface PanelAgentDescriptor {
  readonly id: string
  readonly name: string
  readonly models: readonly string[]
  readonly efforts: readonly string[]
  readonly chatEfforts?: readonly string[]
  readonly supportsModel: boolean
  readonly chatOnlyModel?: boolean
  readonly noModelOnNewWorktree?: boolean
}

export const DEFAULT_AGENTS: Readonly<Record<string, PanelAgentDescriptor>> = Object.freeze({
  claude: {
    id: 'claude',
    name: 'Claude',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
    efforts: ['low', 'medium', 'high', 'max'],
    chatEfforts: ['ultracode'],
    supportsModel: true,
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    models: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-helium'],
    efforts: ['low', 'medium', 'high', 'xhigh'],
    chatEfforts: [],
    supportsModel: true,
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    models: ['gpt-5.4', 'gpt-5.4-mini'],
    efforts: ['low', 'medium', 'high'],
    chatEfforts: [],
    supportsModel: true,
  },
  dsh: {
    id: 'dsh',
    name: 'DSH',
    models: ['deepseek-r1', 'deepseek-v3'],
    efforts: ['medium', 'high'],
    chatEfforts: [],
    supportsModel: true,
    chatOnlyModel: true,
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    models: ['claude-sonnet-4-6', 'gpt-5.4'],
    efforts: ['medium', 'high'],
    chatEfforts: [],
    supportsModel: true,
    noModelOnNewWorktree: true,
  },
})

export interface TrackMetaInfo {
  readonly id: TrackId
  readonly label: string
  readonly short: string
  readonly tone: 'purple' | 'info' | 'success'
  readonly fallbackRole: string
}

export const TRACK_META: Readonly<Record<TrackId, TrackMetaInfo>> = Object.freeze({
  deep: { id: 'deep', label: '深度推理', short: 'Deep', tone: 'purple', fallbackRole: 'builtin/architect' },
  balanced: { id: 'balanced', label: '均衡综合', short: 'Balanced', tone: 'info', fallbackRole: 'builtin/researcher' },
  execution: { id: 'execution', label: '高频执行', short: 'Exec', tone: 'success', fallbackRole: 'builtin/implementer' },
})

export interface PanelRoleItem {
  readonly roleKey: string
  readonly name: string
  readonly layer: 'workspace-override' | 'global-override' | 'user-pack' | 'builtin'
  readonly packName?: string
  readonly track: TrackId
  readonly keywords: readonly string[]
  readonly summary: string
  readonly personaBytes: number
}

export const BUILTIN_ROSTER: readonly PanelRoleItem[] = Object.freeze([
  {
    roleKey: 'builtin/architect',
    name: '系统架构师',
    layer: 'builtin',
    track: 'deep',
    keywords: ['架构', 'adr', '兼容', '协议', '设计', '并发', '容灾', '安全', 'schema', 'contract', 'migration', '迁移'],
    summary: '负责高复杂度架构裁决、接口契约与风险隔离',
    personaBytes: 888,
  },
  {
    roleKey: 'builtin/researcher',
    name: '调研取证专员',
    layer: 'builtin',
    track: 'balanced',
    keywords: ['调研', '实测', '原型', '信息架构', '窄侧栏', 'ui', '交互', 'spec', 'review', '预算', 'token', 'mcp'],
    summary: '只读检索代码库、文档与日志，提炼带文件路径与行号的一手事实证据',
    personaBytes: 817,
  },
  {
    roleKey: 'builtin/implementer',
    name: '实现工程师',
    layer: 'builtin',
    track: 'execution',
    keywords: ['实现', '修复', '测试', '重构', '脚本', '构建', 'bug', 'fix', 'test', 'cli', '编译', '切片', '实施'],
    summary: '按 TDD 与既定接口契约编写高质量生产代码并完成本地构建与测试验证',
    personaBytes: 826,
  },
])

/**
 * Legacy placeholder pack kept empty under ADR-0016: imported role files are Member Skills
 * indexed by department (not injected into the Role Roster).
 */
export const EXTRA_PACK_ROSTER: readonly PanelRoleItem[] = Object.freeze([])

export interface PanelTicket {
  readonly key: string
  readonly title: string
  readonly body?: string
  readonly labels?: readonly string[]
  readonly state?: string
  readonly parentKey?: string | null
  readonly deps?: readonly string[]
  readonly wave?: number
  readonly writeTargets?: readonly string[]
  readonly readOnly?: boolean
  readonly defaultIsolation?: WorkspaceIsolation
  readonly url?: string
}

export interface PanelWorkRouteItem {
  readonly key: string
  readonly title: string
  readonly state: 'working' | 'blocked' | 'waiting' | 'done' | 'stale'
  readonly live?: boolean
  readonly agent: string
  readonly surface: 'Chat' | 'Terminal'
  readonly branch: string
  readonly pr?: string | null
  readonly updated: string
  readonly terminalId?: string
  readonly workspaceId?: string
  readonly chatRef?: string
  readonly chatTitle?: string
  readonly resumable?: boolean
  readonly releasable?: boolean
  readonly orchestrationRunId?: string
  readonly presence?: 'live' | 'exited' | 'worktree-only' | 'worktree-deleted'
}

export interface PanelGateItem {
  readonly id: string
  readonly ticketKey: string
  readonly runId: string
  readonly title: string
  readonly detail: string
  readonly options: readonly string[]
  readonly status: 'pending' | 'resolved'
}

export interface PanelRunItem {
  readonly id: string
  readonly title: string
  readonly status: 'running' | 'completed' | 'failed'
  readonly legacy?: boolean
  readonly coordinator: string
  readonly coordinatorAgent?: string
  readonly coordinatorGeneration?: number
  readonly coordinatorPinned?: boolean
  readonly coordinatorFailover?: CoordinatorFailoverSummary | null
  readonly wavesDone: string
  readonly activeWorkers: number
  readonly tasks?: readonly {
    readonly id: string
    readonly title: string
    readonly status: string
    readonly ticketKey?: string
  }[]
  readonly workers?: readonly {
    readonly dispatchId: string
    readonly taskId?: string
    readonly ticketKey?: string
    readonly state: string
    readonly liveness: string
    readonly terminalState: string
    readonly waitingOnHuman?: string
  }[]
}

export interface TrackClassification {
  readonly track: TrackId
  readonly tier: string
  readonly reason: string
}

export interface RoleMatchResult {
  readonly role: PanelRoleItem
  readonly score: number
  readonly matchSource: string
  readonly assignment: TicketAssignmentResult
}

export interface HopFidelityEvaluation {
  readonly effectiveModel: string
  readonly effectiveEffort: string
  readonly forcedSurface: 'chat' | null
  readonly notes: readonly string[]
}

export interface CompiledHop {
  readonly hopIndex: number
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly source: string
  readonly health: 'ready' | 'agent_cooled' | 'model_cooled' | 'cap_full'
  readonly healthLabel: string
  readonly cooldown: { readonly scope: 'agent' | 'model'; readonly entry: CooldownEntry } | null
  readonly load: {
    readonly active: number
    readonly working: number
    readonly starting: number
    readonly waiting: number
    readonly cap: number | null
    readonly isFull: boolean
    readonly overflowPolicy: 'spillover' | 'serial'
  }
  readonly fidelity: HopFidelityEvaluation
}

export interface CompiledChain {
  readonly hops: readonly CompiledHop[]
  readonly selected: CompiledHop | null
  readonly decision: 'primary' | 'cooldown_avoided' | 'spilled_over' | 'fallback_used' | 'degraded_all_cooled' | 'serialized_all_full'
  readonly reason: string
}

export interface SingleTicketPlan {
  readonly smart: boolean
  readonly path: 'path-b'
  readonly pathLabel: string
  readonly precedence: string
  readonly bypassAutoFailover: boolean
  readonly trackInfo: TrackClassification | null
  readonly roleMatch: RoleMatchResult | null
  readonly chain: CompiledChain | null
  readonly selectedAgent: string
  readonly selectedModel: string
  readonly selectedEffort: string
  readonly surface: 'auto' | 'chat' | 'terminal'
  readonly isolation: WorkspaceIsolation
  readonly autoEscalateWT: boolean
  readonly collisionTicket: string | null
  readonly hopIndex: number
  readonly decision: string
  readonly reason: string
}

export interface MapPlannedItem {
  readonly ticket: PanelTicket
  readonly trackInfo: TrackClassification
  readonly roleMatch: RoleMatchResult | null
  readonly assignment: TicketAssignmentResult | null
  readonly writeTools: boolean
  readonly isolation: WorkspaceIsolation
  readonly writeConflictNote: string | null
  readonly syntheticSerialFrom: string | null
  readonly concEdgeNote: string | null
  readonly chain: CompiledChain | null
  readonly selectedAgent: string
  readonly selectedModel: string
  readonly selectedEffort: string
  readonly hopIndex: number
  readonly decision: string
  readonly retry1: CompiledHop | null
  readonly fidelityNotes: readonly string[]
}

export interface MapOrchestrationPreview {
  readonly smart: boolean
  readonly integrationBranch: string
  readonly concurrencyCeiling: number
  readonly checklist: PlanPrincipleChecklistResult
  readonly coordinator: {
    readonly hop: { readonly hopIndex: number; readonly agent: string; readonly model: string; readonly effort: string; readonly health: string }
    readonly chain: CompiledChain | null
    readonly switched: boolean
    readonly reason: string
  }
  readonly waves: readonly { readonly waveNum: number; readonly items: readonly MapPlannedItem[] }[]
  readonly metrics: {
    readonly ticketCount: number
    readonly waveCount: number
    readonly legacyChars: number
    readonly unifiedChars: number
    readonly savedPct: number
    readonly savedTokens: number
    readonly routingMcpRoundTrips: number
    readonly spilloverCount: number
    readonly cooldownAvoidCount: number
    readonly conflictEscalateCount: number
    readonly serialEdgeCount: number
  }
}

export interface RoutingPreviewContext {
  readonly config: FlowDeckConfigV1
  readonly workspacePreset: Partial<WorkspaceDispatchPresetV1>
  readonly isGit: boolean
  readonly cooldowns: readonly CooldownEntry[]
  readonly concurrency: Readonly<Record<string, Pick<AgentConcurrencyStats, 'working' | 'starting' | 'waiting'>>>
  readonly workRouteTickets: readonly PanelWorkRouteItem[]
  readonly runs?: readonly PanelRunItem[]
  readonly rosterExtra?: readonly PanelRoleItem[]
  readonly rosterLive?: readonly PanelRoleItem[] | null
  readonly departmentIndex?: DepartmentIndex | null
  readonly memberSkills?: readonly MemberSkillSummary[]
  readonly now: number
}

const DEEP_RE = /架构|adr|兼容|容灾|并发|安全|性能退化|诊断|schema|migration|迁移|熔断/i
const BALANCED_RE = /调研|原型|信息架构|规格|预算|mcp|token|评审|审查|ui|交互|设计|spec|prototype|research/i
const EXEC_RE = /实现|修复|单测|重构|构建|打包|清理|fix|bug|test|refactor|chore|impl/i

export function formatRemaining(expiresAt: number | null | undefined, now: number): string {
  if (expiresAt === null || expiresAt === undefined) return '手动恢复'
  const sec = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  if (sec === 0) return '已到期'
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`
  if (m > 0) return `${m}m${String(s).padStart(2, '0')}s`
  return `${s}s`
}

export function getEffectiveSmartRouting(
  config: FlowDeckConfigV1,
  workspacePreset: Partial<WorkspaceDispatchPresetV1> | null | undefined,
): boolean {
  if (workspacePreset && typeof workspacePreset.smartRouting === 'boolean') {
    return workspacePreset.smartRouting
  }
  return Boolean(config.modules.smartRouting)
}

export function getAgentDescriptors(catalog: OrcaAgentCatalog | null | undefined): Record<string, PanelAgentDescriptor> {
  const out: Record<string, PanelAgentDescriptor> = { ...DEFAULT_AGENTS }
  if (catalog && Array.isArray(catalog.agents)) {
    for (const a of catalog.agents) {
      if (!a || !a.id) continue
      const existing = out[a.id]
      out[a.id] = {
        id: a.id,
        name: a.name || existing?.name || a.id,
        models: a.models?.length ? a.models.map((m) => m.id) : (existing?.models || ['auto']),
        efforts: existing?.efforts || ['low', 'medium', 'high'],
        chatEfforts: existing?.chatEfforts || [],
        supportsModel: a.supportsModel !== false,
        chatOnlyModel: existing?.chatOnlyModel,
        noModelOnNewWorktree: existing?.noModelOnNewWorktree,
      }
    }
  }
  return out
}

function normalizeRosterLayer(member: MemberSummary): PanelRoleItem['layer'] {
  if (member.origin === 'workspace-override' || member.layer === 'L3') return 'workspace-override'
  if (member.origin === 'global-override' || member.layer === 'L2') return 'global-override'
  if (member.origin === 'user-pack' || member.layer === 'L1') return 'user-pack'
  return 'builtin'
}

export function mapRosterSearchToPanelItems(res: RosterSearchResult | null | undefined): PanelRoleItem[] {
  if (!res || !Array.isArray(res.members)) return []
  return res.members.map((m) => {
    const roleKey = (m.roleKey || m.key || '').trim()
    const rawKeywords = [m.slug, m.division, m.whenToUse || '', m.description || '']
      .join(' ')
      .split(/[\s,，、/;:()（）【】[\]·]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2)
    const keywords = Array.from(new Set(rawKeywords)).slice(0, 16)
    return {
      roleKey,
      name: m.name || roleKey,
      layer: normalizeRosterLayer(m),
      packName: m.division || undefined,
      track: m.recommendedTrack || 'balanced',
      keywords,
      summary: m.description || m.whenToUse || roleKey,
      personaBytes: typeof m.personaBytes === 'number' && m.personaBytes >= 0 ? m.personaBytes : 0,
    }
  })
}

export function getActiveRoster(
  config: FlowDeckConfigV1,
  extra?: readonly PanelRoleItem[],
  liveRoster?: readonly PanelRoleItem[] | null,
): PanelRoleItem[] {
  if (Array.isArray(liveRoster)) {
    return liveRoster.map((r) => {
      const ov = config.routing.agents[r.roleKey]
      return ov && ov.track ? { ...r, track: ov.track } : r
    })
  }
  const base: PanelRoleItem[] = [...BUILTIN_ROSTER]
  if (extra && extra.length > 0) {
    for (const item of extra) {
      if (!base.some((b) => b.roleKey === item.roleKey)) {
        base.push(item)
      }
    }
  }
  return base.map((r) => {
    const ov = config.routing.agents[r.roleKey]
    return ov && ov.track ? { ...r, track: ov.track } : r
  })
}

export function classifyTrack(ticket: Pick<PanelTicket, 'title' | 'body' | 'labels' | 'parentKey' | 'deps'>): TrackClassification {
  const labels = (ticket.labels || []).map((l) => l.toLowerCase())
  if (labels.includes('track:deep') || labels.some((l) => ['wayfinder:grilling', 'wayfinder:map', 'adr', 'architecture', 'security', 'incident', 'perf-regression', 'diagnosis'].includes(l))) {
    return {
      track: 'deep',
      tier: 'Tier 1 · 标签命中',
      reason: labels.find((l) => l.includes('deep') || l.includes('adr') || l.includes('grilling') || l.includes('map')) || '标签',
    }
  }
  if (labels.includes('track:balanced') || labels.some((l) => ['wayfinder:research', 'wayfinder:prototype', 'spec', 'design', 'review', 'audit', 'triage', 'planning'].includes(l))) {
    return {
      track: 'balanced',
      tier: 'Tier 1 · 标签命中',
      reason: labels.find((l) => l.includes('balanced') || l.includes('prototype') || l.includes('research') || l.includes('spec')) || '标签',
    }
  }
  if (labels.includes('track:execution') || labels.some((l) => ['wayfinder:impl', 'implementation', 'bug', 'fix', 'test', 'docs', 'chore', 'refactor', 'migration'].includes(l))) {
    return {
      track: 'execution',
      tier: 'Tier 1 · 标签命中',
      reason: labels.find((l) => l.includes('exec') || l.includes('impl') || l.includes('fix') || l.includes('bug')) || '标签',
    }
  }

  const title = String(ticket.title || '')
  const body = String(ticket.body || '').slice(0, 1000)
  const scores: Record<TrackId, number> = {
    deep: (DEEP_RE.test(title) ? 2 : 0) + (DEEP_RE.test(body) ? 1 : 0),
    balanced: (BALANCED_RE.test(title) ? 2 : 0) + (BALANCED_RE.test(body) ? 1 : 0),
    execution: (EXEC_RE.test(title) ? 2 : 0) + (EXEC_RE.test(body) ? 1 : 0),
  }
  const maxScore = Math.max(scores.deep, scores.balanced, scores.execution)
  if (maxScore > 0) {
    const winner: TrackId = scores.deep === maxScore ? 'deep' : (scores.balanced === maxScore ? 'balanced' : 'execution')
    return { track: winner, tier: 'Tier 2 · 关键词打分', reason: `title+body 命中 ${winner} (${maxScore}分)` }
  }

  if (ticket.parentKey || (ticket.deps && ticket.deps.length > 0)) {
    return { track: 'execution', tier: 'Tier 3 · 子票默认', reason: '含父票/依赖，默认执行轨' }
  }
  return { track: 'balanced', tier: 'Tier 3 · 独立默认', reason: '无显著信号，默认均衡轨' }
}

export function matchRolePersona(
  ticket: Pick<PanelTicket, 'title' | 'body' | 'labels'>,
  track: TrackId,
  roster: readonly PanelRoleItem[],
  explicitRoleKey?: string,
  departmentIndex?: DepartmentIndex | null,
  memberSkills?: readonly MemberSkillSummary[],
): RoleMatchResult {
  const defaultRoleCandidates = roster.map((r) => ({
    key: r.roleKey,
    slug: r.roleKey.includes('/') ? r.roleKey.split('/').pop() : r.roleKey,
    name: r.name,
    track: r.track,
  }))
  const extraSkillEntries = memberSkills?.map((s) => ({
    key: s.key,
    name: s.name,
    ...(s.scope ? { scope: s.scope } : {}),
    ...(s.path ? { path: s.path } : {}),
  }))

  const assignment = matchTicketAssignment({
    ticket: {
      title: ticket.title,
      body: ticket.body,
      labels: ticket.labels,
      ...(explicitRoleKey ? { roleKey: explicitRoleKey } : {}),
    },
    track,
    departmentIndex: departmentIndex ?? EMPTY_DEPARTMENT_INDEX,
    defaultRoles: defaultRoleCandidates,
    memberSkills: extraSkillEntries,
  })

  if (assignment.kind === 'department' && assignment.department) {
    const deptRole: PanelRoleItem = {
      roleKey: assignment.roleKey,
      name: assignment.department.name,
      layer: 'builtin',
      packName: assignment.department.id,
      track,
      keywords: assignment.department.scopeTerms,
      summary: `部门管辖：${assignment.department.scopeTerms.join('、')}`,
      personaBytes: 0,
    }
    return {
      role: deptRole,
      score: assignment.source === 'explicit' ? 100 : assignment.matchedTerms.length,
      matchSource: assignment.reason,
      assignment,
    }
  }

  if (assignment.kind === 'member_skill') {
    const skillRole: PanelRoleItem = {
      roleKey: assignment.roleKey,
      name: assignment.roleName,
      layer: 'user-pack',
      packName: assignment.departmentName || '其他',
      track,
      keywords: [],
      summary: assignment.memberSkill?.scope || assignment.roleName,
      personaBytes: 0,
    }
    return {
      role: skillRole,
      score: 100,
      matchSource: assignment.reason,
      assignment,
    }
  }

  const fallbackKey = assignment.roleKey || TRACK_META[track]?.fallbackRole || 'builtin/researcher'
  const fb = roster.find((r) => r.roleKey === fallbackKey) || roster[0] || BUILTIN_ROSTER[1]!
  return {
    role: fb,
    score: assignment.source === 'explicit' ? 100 : 0,
    matchSource: assignment.reason,
    assignment,
  }
}

export function evaluateRouteFidelity(
  hop: { agent: string; model: string; effort: string },
  execPath: 'path-a' | 'path-b',
  isolation: WorkspaceIsolation,
): HopFidelityEvaluation {
  const notes: string[] = []
  let effModel = hop.model
  let effEffort = hop.effort
  let forcedSurface: 'chat' | null = null

  if (hop.agent === 'dsh') {
    if (execPath === 'path-a') {
      effModel = ''
      effEffort = ''
      notes.push('Q3=B: Path A worker-start 无 --surface，自动剥离 dsh 模型/强度')
    } else {
      forcedSurface = 'chat'
      notes.push('Q3=B: dsh 模型仅支持 Chat，自动锁定 --surface chat')
    }
  } else if (hop.agent === 'opencode' || hop.agent === 'opencode2') {
    if (isolation === 'new-child') {
      effModel = ''
      effEffort = ''
      notes.push('Q3=B: opencode 新建 worktree 剥离模型（--retry-of 复用时保留）')
    }
  } else if (hop.agent === 'claude' && hop.effort === 'ultracode') {
    if (execPath === 'path-a') {
      effEffort = 'high'
      notes.push('Q3=B: claude ultracode 仅限 Chat，Path A 降档至 high')
    } else {
      forcedSurface = 'chat'
      notes.push('Q3=B: claude ultracode 自动锁定 --surface chat')
    }
  }
  return { effectiveModel: effModel, effectiveEffort: effEffort, forcedSurface, notes }
}

export function getActiveCooldownForHop(
  cooldowns: readonly CooldownEntry[],
  hop: { agent: string; model: string },
  now: number,
): { scope: 'agent' | 'model'; entry: CooldownEntry } | null {
  const agentKey = `agent:${hop.agent}`
  const agentCd = cooldowns.find((c) => c.key === agentKey && (c.expiresAt === null || c.expiresAt > now))
  if (agentCd) return { scope: 'agent', entry: agentCd }
  if (hop.model && hop.model !== 'auto') {
    const modelKey = `model:${hop.agent}:${hop.model}`
    const modelCd = cooldowns.find((c) => c.key === modelKey && (c.expiresAt === null || c.expiresAt > now))
    if (modelCd) return { scope: 'model', entry: modelCd }
  }
  return null
}

export function getAgentLoad(
  ctx: Pick<RoutingPreviewContext, 'config' | 'concurrency'>,
  agentId: string,
): {
  active: number
  working: number
  starting: number
  waiting: number
  cap: number | null
  isFull: boolean
  overflowPolicy: 'spillover' | 'serial'
} {
  const live = ctx.concurrency[agentId] || { working: 0, starting: 0, waiting: 0 }
  const countWaiting = ctx.config.routing.concurrency.countWaitingAsActive
  const active = live.working + live.starting + (countWaiting ? live.waiting : 0)
  const policy = ctx.config.routing.agentPolicies[agentId]
  const cap = policy ? policy.maxConcurrent : null
  const overflowPolicy = policy?.overflowPolicy || ctx.config.routing.concurrency.overflowPolicy || 'spillover'
  return {
    active,
    working: live.working,
    starting: live.starting,
    waiting: live.waiting,
    cap,
    isFull: cap !== null && active >= cap,
    overflowPolicy,
  }
}

export function compileFallbackChain(
  ctx: RoutingPreviewContext,
  trackId: TrackId,
  roleKey: string | null,
  execPath: 'path-a' | 'path-b' = 'path-b',
  isolation: WorkspaceIsolation = 'current',
  reservedCounts: Readonly<Record<string, number>> = {},
): CompiledChain {
  const track = ctx.config.routing.tracks[trackId] || ctx.config.routing.tracks.balanced
  const roleOv = roleKey ? ctx.config.routing.agents[roleKey] : undefined
  const primary = {
    agent: roleOv?.agent || (track.agent === 'inherit' ? (ctx.config.dispatch.agent || 'claude') : track.agent),
    model: roleOv?.model || (track.model === 'inherit' ? (ctx.config.dispatch.model || 'auto') : track.model),
    effort: roleOv?.effort || (track.effort === 'inherit' ? (ctx.config.dispatch.effort || 'high') : track.effort),
    source: roleOv?.agent ? '角色覆写' : `轨道主路由 (${TRACK_META[trackId].short})`,
  }

  const raw: Array<{ agent: string; model: string; effort: string; source: string }> = [primary]
  if (roleOv && Array.isArray(roleOv.fallbacks)) {
    for (const h of roleOv.fallbacks) raw.push({ ...h, source: '角色备用' })
  }
  for (const h of track.fallbacks || []) raw.push({ ...h, source: '轨道备用' })
  const agentPolicy = ctx.config.routing.agentPolicies[primary.agent]
  if (agentPolicy && Array.isArray(agentPolicy.fallbacks)) {
    for (const h of agentPolicy.fallbacks) raw.push({ ...h, source: 'Agent 兜底' })
  }

  const seen = new Set<string>()
  const hops: CompiledHop[] = []
  for (const h of raw) {
    const sig = `${h.agent}::${h.model}::${h.effort}`
    if (seen.has(sig)) continue
    seen.add(sig)
    const cd = getActiveCooldownForHop(ctx.cooldowns, h, ctx.now)
    const load = getAgentLoad(ctx, h.agent)
    const effActive = load.active + (reservedCounts[h.agent] || 0)
    const isFull = load.cap !== null && effActive >= load.cap
    const fidelity = evaluateRouteFidelity(h, execPath, isolation)

    let health: CompiledHop['health'] = 'ready'
    let healthLabel = '就绪'
    if (cd) {
      health = cd.scope === 'agent' ? 'agent_cooled' : 'model_cooled'
      healthLabel = cd.scope === 'agent'
        ? `整 Agent 冷却 (${formatRemaining(cd.entry.expiresAt, ctx.now)})`
        : `单模型冷却 (${formatRemaining(cd.entry.expiresAt, ctx.now)})`
    } else if (isFull) {
      health = 'cap_full'
      healthLabel = load.overflowPolicy === 'spillover'
        ? `满并发 ${effActive}/${load.cap} · 溢出`
        : `满并发 ${effActive}/${load.cap} · 串行`
    }

    hops.push({
      hopIndex: hops.length,
      agent: h.agent,
      model: h.model,
      effort: h.effort,
      source: h.source,
      health,
      healthLabel,
      cooldown: cd,
      load: { ...load, active: effActive, isFull },
      fidelity,
    })
    if (hops.length >= 4) break
  }

  let selected = hops.find((h) => h.health === 'ready') || null
  let decision: CompiledChain['decision'] = 'primary'
  let reason = '主路由健康，直接命中'

  if (selected && selected.hopIndex > 0) {
    const skipped = hops.slice(0, selected.hopIndex)
    const hadCooldown = skipped.some((s) => s.health === 'agent_cooled' || s.health === 'model_cooled')
    const hadCapFull = skipped.some((s) => s.health === 'cap_full')
    decision = hadCooldown ? 'cooldown_avoided' : (hadCapFull ? 'spilled_over' : 'fallback_used')
    reason = skipped.map((s) => `${s.agent}: ${s.healthLabel}`).join('；')
  } else if (!selected) {
    const allCooled = hops.every((h) => h.health === 'agent_cooled' || h.health === 'model_cooled')
    if (allCooled) {
      decision = 'degraded_all_cooled'
      reason = '全部 4 跳均处于冷却，严禁自动盲派'
    } else {
      decision = 'serialized_all_full'
      selected = hops.find((h) => h.health === 'cap_full') || hops[0] || null
      reason = '可用候选全部满并发，需确认等待空闲或串行排队'
    }
  }

  return { hops, selected, decision, reason }
}

export function resolveSingleTicketDispatch(
  ctx: RoutingPreviewContext,
  ticket: PanelTicket,
  overrides: {
    track?: TrackId
    roleKey?: string
    hopIndex?: number
    agent?: string
    model?: string
    effort?: string
    surface?: 'auto' | 'chat' | 'terminal'
    isolation?: WorkspaceIsolation
  } = {},
): SingleTicketPlan {
  const smart = getEffectiveSmartRouting(ctx.config, ctx.workspacePreset)
  const roster = getActiveRoster(ctx.config, ctx.rosterExtra, ctx.rosterLive)
  const otherWorking = ticket.state === 'closed'
    ? undefined
    : ctx.workRouteTickets.find((t) => isActiveWorkRouteTicket(t) && t.state === 'working' && t.key !== ticket.key)
  const trackInfo: TrackClassification | null = smart
    ? (overrides.track
        ? { track: overrides.track, tier: 'Level 1 · 手动指定', reason: '用户覆盖轨道' }
        : classifyTrack(ticket))
    : null
  const rawTrackIso = smart && trackInfo
    ? ctx.config.routing.tracks[trackInfo.track]?.workspaceIsolation
    : undefined
  const trackIso: WorkspaceIsolation | undefined =
    rawTrackIso === 'current' || rawTrackIso === 'new-child'
      ? rawTrackIso
      : undefined
  const configuredIso: WorkspaceIsolation =
    overrides.isolation
    || ctx.workspacePreset.workspaceIsolation
    || trackIso
    || ctx.config.dispatch.workspaceIsolation
    || 'current'
  const autoEscalateWT = Boolean(otherWorking && configuredIso === 'current' && ctx.isGit)
  const finalIso: WorkspaceIsolation = autoEscalateWT ? 'new-child' : configuredIso

  if (!smart || !trackInfo) {
    const wsAgent = ctx.workspacePreset.agent
    const globalAgent = ctx.config.dispatch.agent || 'claude'
    const agent = overrides.agent || wsAgent || globalAgent
    const precedence = overrides.agent
      ? 'Level 1 · 单次派发'
      : (wsAgent ? 'Level 2 · 工作区预设' : 'Level 4 · 全局默认 (纯净态)')
    return {
      smart: false,
      path: 'path-b',
      pathLabel: '单票直跑 (纯净态)',
      precedence,
      bypassAutoFailover: Boolean(overrides.agent),
      trackInfo: null,
      roleMatch: null,
      chain: null,
      selectedAgent: agent,
      selectedModel: overrides.model || ctx.config.dispatch.model || 'auto',
      selectedEffort: overrides.effort || ctx.config.dispatch.effort || 'high',
      surface: overrides.surface || ctx.workspacePreset.launchSurface || ctx.config.dispatch.launchSurface || 'auto',
      isolation: finalIso,
      autoEscalateWT,
      collisionTicket: otherWorking ? otherWorking.key : null,
      hopIndex: 0,
      decision: 'pure_default',
      reason: '智能路由已关闭，按单一默认 Agent 直跑',
    }
  }

  const roleMatch = matchRolePersona(
    ticket,
    trackInfo.track,
    roster,
    overrides.roleKey,
    ctx.departmentIndex,
    ctx.memberSkills,
  )
  const chain = compileFallbackChain(ctx, trackInfo.track, roleMatch.role.roleKey, 'path-b', finalIso)

  let chosenHop = chain.selected
  let precedence = 'Level 3 · 智能路由生效跳'
  let bypassAutoFailover = false

  if (typeof overrides.hopIndex === 'number' && chain.hops[overrides.hopIndex]) {
    chosenHop = chain.hops[overrides.hopIndex]!
    precedence = 'Level 1 · 确认派发手动选跳 (bypassAutoFailover)'
    bypassAutoFailover = true
  } else if (overrides.agent) {
    precedence = 'Level 1 · 单次指定 Agent (bypassAutoFailover)'
    bypassAutoFailover = true
  }

  const surface: 'auto' | 'chat' | 'terminal' =
    overrides.surface
    || (chosenHop?.fidelity.forcedSurface ?? undefined)
    || ctx.workspacePreset.launchSurface
    || ctx.config.dispatch.launchSurface
    || 'auto'

  return {
    smart: true,
    path: 'path-b',
    pathLabel: '单票直跑 Path B (0 领队开销)',
    precedence,
    bypassAutoFailover,
    trackInfo,
    roleMatch,
    chain,
    selectedAgent: overrides.agent || chosenHop?.agent || 'claude',
    selectedModel: overrides.model || chosenHop?.model || 'auto',
    selectedEffort: overrides.effort || chosenHop?.effort || 'high',
    surface,
    isolation: finalIso,
    autoEscalateWT,
    collisionTicket: otherWorking ? otherWorking.key : null,
    hopIndex: chosenHop ? chosenHop.hopIndex : 0,
    decision: bypassAutoFailover ? 'manual_override' : chain.decision,
    reason: bypassAutoFailover ? '用户手动确认覆盖，不自动跳链' : chain.reason,
  }
}

export function precomputeMapOrchestration(
  ctx: RoutingPreviewContext,
  mapTickets: readonly PanelTicket[],
  ticketOverrides: Readonly<Record<string, { agent?: string; track?: TrackId; roleKey?: string }>> = {},
): MapOrchestrationPreview {
  const smart = getEffectiveSmartRouting(ctx.config, ctx.workspacePreset)
  const roster = getActiveRoster(ctx.config, ctx.rosterExtra, ctx.rosterLive)
  const coordChain = smart
    ? compileFallbackChain(ctx, 'balanced', 'builtin/researcher', 'path-b', 'current')
    : null
  const coordHop = coordChain
    ? (coordChain.selected || coordChain.hops[0]!)
    : {
        hopIndex: 0,
        agent: ctx.workspacePreset.agent || ctx.config.dispatch.agent || 'claude',
        model: ctx.config.dispatch.model || 'auto',
        effort: ctx.config.dispatch.effort || 'high',
        health: 'ready',
      }

  const waveMap = new Map<number, PanelTicket[]>()
  for (const t of mapTickets) {
    const w = t.wave || 1
    const bucket = waveMap.get(w) || []
    bucket.push(t)
    waveMap.set(w, bucket)
  }

  const trackOrder: Record<TrackId, number> = { deep: 0, balanced: 1, execution: 2 }
  const waves: Array<{ waveNum: number; items: MapPlannedItem[] }> = []
  let spilloverCount = 0
  let cooldownAvoidCount = 0
  let conflictEscalateCount = 0
  let serialEdgeCount = 0

  for (const waveNum of Array.from(waveMap.keys()).sort((a, b) => a - b)) {
    const items = (waveMap.get(waveNum) || []).map((t) => {
      const ov = ticketOverrides[t.key] || {}
      const trackInfo: TrackClassification = smart
        ? (ov.track ? { track: ov.track, tier: '手动', reason: '覆盖' } : classifyTrack(t))
        : { track: 'balanced', tier: '纯净态', reason: '单 Agent 默认' }
      const roleMatch = smart
        ? matchRolePersona(
            t,
            trackInfo.track,
            roster,
            ov.roleKey,
            ctx.departmentIndex,
            ctx.memberSkills,
          )
        : null
      const writeTools = inferTicketWriteTools({
        labels: t.labels,
        readOnly: t.readOnly,
      })
      return { ticket: t, ov, trackInfo, roleMatch, writeTools }
    })

    items.sort((a, b) => (trackOrder[a.trackInfo.track] ?? 9) - (trackOrder[b.trackInfo.track] ?? 9))

    const writePathOwners = new Map<string, string>()
    const reserved: Record<string, number> = {}
    const planned: MapPlannedItem[] = []

    for (const item of items) {
      const t = item.ticket
      let isolation: WorkspaceIsolation = t.defaultIsolation || 'current'
      let writeConflictNote: string | null = null
      let syntheticSerialFrom: string | null = null

      if (t.writeTargets && t.writeTargets.length > 0) {
        for (const wp of t.writeTargets) {
          if (writePathOwners.has(wp)) {
            const ownerKey = writePathOwners.get(wp)!
            if (ctx.isGit && isolation === 'current') {
              isolation = 'new-child'
              conflictEscalateCount += 1
              writeConflictNote = `与 #${ownerKey} 写目标重叠 (${wp}) → 自动升格 Ticket Worktree`
            } else if (!ctx.isGit) {
              serialEdgeCount += 1
              syntheticSerialFrom = ownerKey
              writeConflictNote = `非 Git 仓与 #${ownerKey} 写冲突 → 注入串行边 --deps #${ownerKey}`
            }
          } else {
            writePathOwners.set(wp, t.key)
          }
        }
      }

      if (!smart) {
        planned.push({
          ticket: t,
          trackInfo: item.trackInfo,
          roleMatch: null,
          assignment: null,
          writeTools: item.writeTools,
          isolation,
          writeConflictNote,
          syntheticSerialFrom,
          concEdgeNote: null,
          chain: null,
          selectedAgent: item.ov.agent || ctx.workspacePreset.agent || ctx.config.dispatch.agent || 'claude',
          selectedModel: ctx.config.dispatch.model || 'auto',
          selectedEffort: ctx.config.dispatch.effort || 'high',
          hopIndex: 0,
          decision: 'pure_default',
          retry1: null,
          fidelityNotes: [],
        })
        continue
      }

      const chain = compileFallbackChain(ctx, item.trackInfo.track, item.roleMatch?.role.roleKey || null, 'path-a', isolation, reserved)
      const chosen: CompiledHop = item.ov.agent
        ? (chain.hops.find((h) => h.agent === item.ov.agent) || {
            hopIndex: 0,
            agent: item.ov.agent,
            model: 'auto',
            effort: 'high',
            source: '手动覆盖',
            health: 'ready',
            healthLabel: '就绪',
            cooldown: null,
            load: { active: 0, working: 0, starting: 0, waiting: 0, cap: null, isFull: false, overflowPolicy: 'spillover' },
            fidelity: evaluateRouteFidelity({ agent: item.ov.agent, model: 'auto', effort: 'high' }, 'path-a', isolation),
          })
        : (chain.selected || chain.hops[0]!)

      reserved[chosen.agent] = (reserved[chosen.agent] || 0) + 1

      let concEdgeNote: string | null = null
      if (!item.ov.agent && chain.decision === 'spilled_over') {
        spilloverCount += 1
        concEdgeNote = `满并发溢出：${chain.hops[0]!.agent} → ${chosen.agent} (备${chosen.hopIndex})`
      } else if (!item.ov.agent && chain.decision === 'cooldown_avoided') {
        cooldownAvoidCount += 1
        concEdgeNote = `冷却避险：${chain.hops[0]!.agent} → ${chosen.agent} (备${chosen.hopIndex})`
      } else if (!item.ov.agent && chain.decision === 'serialized_all_full') {
        serialEdgeCount += 1
        concEdgeNote = '全员满并发 → 注入并发串行边'
      }

      const retry1 = chain.hops.find((h) => h.hopIndex > chosen.hopIndex && h.health === 'ready')
        || chain.hops[chosen.hopIndex + 1]
        || null

      planned.push({
        ticket: t,
        trackInfo: item.trackInfo,
        roleMatch: item.roleMatch,
        assignment: item.roleMatch?.assignment ?? null,
        writeTools: item.writeTools,
        isolation,
        writeConflictNote,
        syntheticSerialFrom,
        concEdgeNote,
        chain,
        selectedAgent: chosen.agent,
        selectedModel: chosen.fidelity.effectiveModel || '(剥离)',
        selectedEffort: chosen.fidelity.effectiveEffort || '(剥离)',
        hopIndex: chosen.hopIndex,
        decision: item.ov.agent ? 'manual_override' : chain.decision,
        retry1,
        fidelityNotes: chosen.fidelity.notes,
      })
    }

    waves.push({ waveNum, items: planned })
  }

  const allPlannedItems = waves.flatMap((w) => w.items)
  const parentHint = mapTickets[0]?.parentKey ? `map-${mapTickets[0].parentKey}` : 'plan'
  const integrationBranch = buildDefaultIntegrationBranch(parentHint, mapTickets[0]?.title)
  const maxWaveParallelism = waves.reduce((m, w) => Math.max(m, w.items.length), 1)
  const uniqueAgents = [...new Set(allPlannedItems.map((it) => it.selectedAgent).filter(Boolean))]
  const explicitCaps = uniqueAgents
    .map((a) => ctx.config.routing.agentPolicies[a]?.maxConcurrent)
    .filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 1)
  const concurrencyCeiling =
    explicitCaps.length > 0 && explicitCaps.length === uniqueAgents.length
      ? Math.max(1, Math.min(explicitCaps.reduce((a, b) => a + b, 0), Math.max(1, mapTickets.length)))
      : Math.min(4, Math.max(1, maxWaveParallelism))

  const activeFromWorkRoute: Record<string, number> = {}
  for (const wt of ctx.workRouteTickets) {
    if (isActiveWorkRouteTicket(wt)) {
      activeFromWorkRoute[wt.key] = (activeFromWorkRoute[wt.key] ?? 0) + 1
    }
  }
  const settledStatuses = new Set(['completed', 'failed', 'cancelled', 'canceled'])
  const activeFromRuns: Record<string, number> = {}
  for (const run of ctx.runs ?? []) {
    if (run.legacy === true || run.id.startsWith('pending-coordinator:')) continue
    for (const task of run.tasks ?? []) {
      if (!task.ticketKey) continue
      if (task.title.trim() === '等待裁决') continue
      if (settledStatuses.has(String(task.status ?? '').trim().toLowerCase())) continue
      activeFromRuns[task.ticketKey] = (activeFromRuns[task.ticketKey] ?? 0) + 1
    }
  }
  const activeTasksByTicket: Record<string, number> = {}
  for (const k of new Set([...Object.keys(activeFromWorkRoute), ...Object.keys(activeFromRuns)])) {
    activeTasksByTicket[k] = Math.max(activeFromWorkRoute[k] ?? 0, activeFromRuns[k] ?? 0)
  }

  const checklist = evaluatePlanPrinciples({
    tickets: allPlannedItems.map((it) => {
      const implWorktree = it.writeTools && ctx.isGit
      const workerStartCommand = implWorktree
        ? `orca orchestration worker-start --run <run_id> --task <id_#${it.ticket.key}> --agent ${it.selectedAgent} --worktree new-child --base-branch ${integrationBranch} --json`
        : `orca orchestration worker-start --run <run_id> --task <id_#${it.ticket.key}> --agent ${it.selectedAgent} --worktree ${it.isolation} --json`
      return {
        ticketKey: it.ticket.key,
        title: it.ticket.title,
        body: it.ticket.body,
        labels: it.ticket.labels,
        files: it.ticket.writeTargets,
        roleKey: ticketOverrides[it.ticket.key]?.roleKey,
        track: it.trackInfo.track,
        readOnly: it.ticket.readOnly,
        writeTools: it.writeTools,
        workerStartCommand,
        assignment: it.assignment,
      }
    }),
    integrationBranch,
    skipBaseCommitCheck: true,
    isGitRepo: ctx.isGit,
    concurrencyCeiling,
    departmentIndex: ctx.departmentIndex,
    activeTasksByTicket,
  })

  return {
    smart,
    integrationBranch,
    concurrencyCeiling,
    checklist,
    coordinator: {
      hop: coordHop,
      chain: coordChain,
      switched: Boolean(smart && coordHop && coordHop.hopIndex > 0),
      reason: coordChain ? coordChain.reason : '单 Agent 默认领队',
    },
    waves,
    metrics: {
      ticketCount: mapTickets.length,
      waveCount: waves.length,
      legacyChars: 34879,
      unifiedChars: smart ? 4920 : 3850,
      savedPct: smart ? 85.9 : 89.0,
      savedTokens: smart ? 8540 : 8850,
      routingMcpRoundTrips: 0,
      spilloverCount,
      cooldownAvoidCount,
      conflictEscalateCount,
      serialEdgeCount,
    },
  }
}

export interface StatusBarSummary {
  readonly work: {
    readonly priority: 'P0a' | 'P0b' | 'P1' | 'P2' | 'P3'
    readonly tone: 'is-p0a' | 'is-p0b' | 'is-p1' | 'is-p2' | 'is-p3'
    readonly label: string
    readonly tooltip: string
    readonly target: 'workroute#gates' | 'routing#cooldowns' | 'workroute#active' | 'board'
  }
  readonly env: {
    readonly tone: 'is-p1' | 'is-p3'
    readonly label: string
    readonly tooltip: string
    readonly target: 'env'
  }
  readonly counts: {
    readonly pendingGates: number
    readonly coordinatorAttention: number
    readonly activeCooldowns: number
    readonly blocked: number
    readonly waiting: number
    readonly working: number
    readonly totalAttention: number
    readonly totalActive: number
  }
}

export function computeStatusBarSummary(input: {
  readonly smart: boolean
  readonly gates: readonly PanelGateItem[]
  readonly cooldowns: readonly CooldownEntry[]
  readonly workRouteTickets: readonly PanelWorkRouteItem[]
  readonly runs: readonly PanelRunItem[]
  readonly coexistenceDetected: boolean
  readonly now: number
}): StatusBarSummary {
  const gatesByRunId = new Map<string, Array<{ status: string }>>()
  for (const gate of input.gates) {
    const key = gate.runId || ''
    const bucket = gatesByRunId.get(key)
    if (bucket) bucket.push({ status: gate.status })
    else gatesByRunId.set(key, [{ status: gate.status }])
  }

  const urgencyRuns: OrchestrationUrgencyRunLike[] = []
  const seenRunIds = new Set<string>()
  for (const run of input.runs) {
    seenRunIds.add(run.id)
    urgencyRuns.push({
      runId: run.id,
      legacy: run.legacy,
      coordinatorFailover: run.coordinatorFailover,
      gates: gatesByRunId.get(run.id) ?? [],
      workers: run.workers ?? [],
    })
  }
  for (const [runId, gates] of gatesByRunId) {
    if (seenRunIds.has(runId)) continue
    urgencyRuns.push({
      runId,
      gates,
      workers: [],
    })
  }

  const urgency = computeWorkRouteUrgencyCounts(
    {
      tickets: input.workRouteTickets.map((t) => ({
        ticketKey: t.key,
        state: t.state,
        live: t.live,
      })),
    },
    {
      available: true,
      runs: urgencyRuns,
    },
  )

  const activeCooldowns = input.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > input.now)
  const activeRuns = input.runs.filter((r) => r.status === 'running' && r.legacy !== true)
  const blockedTicket = input.workRouteTickets.find((t) => isActiveWorkRouteTicket(t) && t.state === 'blocked')

  const minCd = activeCooldowns.reduce<number | null>((acc, c) => {
    if (c.expiresAt === null) return acc
    return acc === null || c.expiresAt < acc ? c.expiresAt : acc
  }, null)
  const minRemain = activeCooldowns.length > 0 ? formatRemaining(minCd, input.now) : ''

  let work: StatusBarSummary['work']
  if (urgency.pendingGates > 0) {
    const extra = input.smart && activeCooldowns.length > 0
      ? ` · 活跃冷却: ${activeCooldowns.length} (${activeCooldowns[0]!.agent} 剩余 ${minRemain})`
      : ''
    work = {
      priority: 'P0a',
      tone: 'is-p0a',
      label: `待裁决(${urgency.pendingGates})`,
      tooltip: `待裁决 Decision Gate: ${urgency.pendingGates}${extra}（点击直达 workroute#gates）`,
      target: 'workroute#gates',
    }
  } else if (urgency.coordinatorAttention > 0) {
    const extra = input.smart && activeCooldowns.length > 0
      ? ` · 活跃冷却: ${activeCooldowns.length} (${activeCooldowns[0]!.agent} 剩余 ${minRemain})`
      : ''
    work = {
      priority: 'P0a',
      tone: 'is-p0a',
      label: `协调者待处理(${urgency.coordinatorAttention})`,
      tooltip: `协调者需人工处理: ${urgency.coordinatorAttention}${extra}（点击直达 workroute#gates）`,
      target: 'workroute#gates',
    }
  } else if (input.smart && activeCooldowns.length > 0) {
    work = {
      priority: 'P0b',
      tone: 'is-p0b',
      label: `冷却中(${activeCooldowns.length}·${minRemain})`,
      tooltip: `活跃冷却 ${activeCooldowns.length} 项（最早恢复 ${minRemain}），点击直达 routing#cooldowns`,
      target: 'routing#cooldowns',
    }
  } else if (urgency.blocked > 0 || urgency.waiting > 0) {
    work = {
      priority: 'P1',
      tone: 'is-p1',
      label: blockedTicket ? `阻塞 #${blockedTicket.key}` : `待输入(${urgency.waiting})`,
      tooltip: `需人工关注：阻塞 ${urgency.blocked} · 待输入 ${urgency.waiting}`,
      target: 'workroute#active',
    }
  } else if (activeRuns.length > 0 || urgency.working > 0) {
    work = {
      priority: 'P2',
      tone: 'is-p2',
      label: activeRuns.length > 0 ? `编排中(${activeRuns.length}) · 活跃 ${urgency.working}` : `运行中(${urgency.working})`,
      tooltip: `活跃会话 ${urgency.working} · 运行中编排 ${activeRuns.length}`,
      target: 'workroute#active',
    }
  } else {
    work = {
      priority: 'P3',
      tone: 'is-p3',
      label: 'FlowDeck 就绪',
      tooltip: '无待处理项，点击打开看板',
      target: 'board',
    }
  }

  const env: StatusBarSummary['env'] = input.coexistenceDetected
    ? { tone: 'is-p1', label: '旧插件共存', tooltip: '检测到旧版插件仍安装，点击查看卸载指引', target: 'env' }
    : { tone: 'is-p3', label: '环境 OK', tooltip: '后端与 .flowdeck-skills.json 已就绪', target: 'env' }

  return {
    work,
    env,
    counts: {
      pendingGates: urgency.pendingGates,
      coordinatorAttention: urgency.coordinatorAttention,
      activeCooldowns: activeCooldowns.length,
      blocked: urgency.blocked,
      waiting: urgency.waiting,
      working: urgency.working,
      totalAttention: urgency.totalAttention,
      totalActive: urgency.totalActive,
    },
  }
}
