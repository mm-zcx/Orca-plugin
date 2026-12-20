/**
 * 0-Token 3-Tier Track Classifier & Unconditional Highest-Score BM25F Role Persona Matcher
 * (`Q1=B`, ADR-0009 §2.1 & §2.2).
 *
 * Strictly zero LLM calls, zero confidence gate (>= 0.55 removed), deterministic 3-level
 * tie-breaking within `1e-6`, and track-mapped built-in zero-score fallbacks.
 */
import type { DemandTicketInput, TrackId } from '../orca-types.ts'
import { normalizeTrack } from './fallback-router.ts'
import { buildRosterIndex, type RosterIndex, type RosterIndexableMember } from './roster-index.ts'

export const ROLE_TIE_EPSILON = 1e-6
export const KEYWORD_BODY_SLICE_CHARS = 1_000
export const TITLE_KEYWORD_WEIGHT = 2.0
export const BODY_KEYWORD_WEIGHT = 1.0

export const TRACK_DEFAULT_BUILTIN_ROLES: Readonly<Record<TrackId, string>> = Object.freeze({
  deep: 'builtin/architect',
  balanced: 'builtin/researcher',
  execution: 'builtin/implementer',
})

export const DEEP_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:grilling',
  'wayfinder:map',
  'adr',
  'architecture',
  'security',
  'incident',
  'perf-regression',
  'diagnosis',
])

export const BALANCED_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:research',
  'wayfinder:prototype',
  'spec',
  'design',
  'review',
  'audit',
  'triage',
  'planning',
])

export const EXECUTION_LABELS: ReadonlySet<string> = new Set([
  'wayfinder:impl',
  'implementation',
  'bug',
  'fix',
  'test',
  'docs',
  'chore',
  'refactor',
  'migration',
])

export const DEEP_PATTERNS: readonly RegExp[] = Object.freeze([
  /\barchitect(?:ure)?\b/i,
  /\bdebug(?:ger|ging)?\b/i,
  /\bdiagnos(?:is|tic|e)\b/i,
  /\bsecurity\b/i,
  /\bincident\b/i,
  /\bperf(?:ormance)?[-_ ]?regression\b/i,
  /\bmath(?:ematic(?:s|al|ian)?)?\b/i,
  /\bscien(?:ce|tific|tist)\b/i,
  /\balgorithm(?:ic|s)?\b/i,
  /\bcryptograph(?:y|ic|er)\b/i,
  /\bformal[-_ ]?verif(?:y|ication)\b/i,
  /\bmajor[-_ ]?refactor(?:ing)?\b/i,
  /架构/,
  /大型重构|架构重构|深度重构/,
  /安全审计|安全漏洞|安全工程师/,
  /诊断|排障|排查|调试|根因/,
  /性能回归|死锁|并发竞态/,
  /科研|数学|算法|密码学|形式化验证/,
])

export const BALANCED_PATTERNS: readonly RegExp[] = Object.freeze([
  /\breview(?:er|ing)?\b/i,
  /\bplan(?:ner|ning)?\b/i,
  /\bstrateg(?:y|ist|ic)\b/i,
  /\bcritic\b/i,
  /\badvis(?:or|er)\b/i,
  /\bevaluat(?:or|ion|e)\b/i,
  /\btriage\b/i,
  /\borchestrator\b/i,
  /\b(?:system[-_ ]design|tech[-_ ]spec|adr|rfc|prototype)\b/i,
  /\bdata[-_ ]?analy(?:sis|st|tics)\b/i,
  /\banalyst\b/i,
  /\bresearch(?:er|ing)?\b/i,
  /\bdeep[-_ ]?research\b/i,
  /\baudit(?:or|ing)?\b/i,
  /审查|评审|审核|裁决|顾问/,
  /规划|策略|战略|方案设计|系统设计|技术选型|决策|原型/,
  /数据分析|商业分析/,
  /文档深研|深研|调研|取证/,
  /规格|需求梳理/,
])

export const EXECUTION_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bimplement(?:er|ation|ing)?\b/i,
  /\bdevelop(?:er|ment|ing)?\b/i,
  /\bengineer\b/i,
  /\bcod(?:er|ing)\b/i,
  /\bprogram(?:mer|ming)?\b/i,
  /\bbuild(?:er|ing)?\b/i,
  /\btest(?:er|ing)?\b/i,
  /\bqa\b/i,
  /\bwrit(?:er|ing)\b/i,
  /\bdoc(?:s|umentation)?\b/i,
  /\bscout\b/i,
  /\brefactor(?:ing)?\b/i,
  /\bfix(?:er|ing)?\b/i,
  /\bmigrat(?:e|ion|ing)?\b/i,
  /\bdeploy(?:er|ment|ing)?\b/i,
  /\bbatch\b/i,
  /\b(?:frontend|backend|fullstack|devops|sre)\b/i,
  /实现|落地|编码|编程/,
  /开发|工程师/,
  /测试|验证|用例|单测/,
  /文档|撰写|摘要/,
  /检索|搜索/,
  /批处理|高并发|并行执行/,
  /修复|部署|构建|运维|迁移/,
  /前端|后端|全栈/,
])

const TRACK_RANK: Readonly<Record<TrackId, number>> = Object.freeze({
  deep: 0,
  balanced: 1,
  execution: 2,
})

export type RosterLayerOrigin = 'workspace-override' | 'global-override' | 'user-pack' | 'builtin'

const LAYER_RANK: Readonly<Record<RosterLayerOrigin, number>> = Object.freeze({
  'workspace-override': 0,
  'global-override': 1,
  'user-pack': 2,
  builtin: 3,
})

export interface RoleMatchCandidate extends RosterIndexableMember {
  key: string
  slug: string
  name: string
  division: string
  description: string
  whenToUse?: string
  track?: TrackId | null
  recommendedTrack?: TrackId
  origin: RosterLayerOrigin | string
  writeTools?: boolean
  implementation?: boolean
  personaPath?: string | null
}

export interface TrackClassificationResult {
  track: TrackId
  source: 'explicit' | 'label' | 'keyword' | 'context_default'
  matched?: string
  scores?: Record<TrackId, number>
}

export interface RoleMatchResult<T extends RoleMatchCandidate = RoleMatchCandidate> {
  roleKey: string
  roleName: string
  member: T
  matchSource: 'explicit' | 'bm25f_top1' | 'track_default_fallback'
  score: number
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function scorePatterns(text: string, patterns: readonly RegExp[]): number {
  if (!text) return 0
  let hits = 0
  for (const re of patterns) {
    if (re.test(text)) hits += 1
  }
  return hits
}

function resolveLabelTrack(label: string): TrackId | null {
  const clean = label.trim().toLowerCase()
  if (!clean) return null
  if (clean.startsWith('track:')) {
    return normalizeTrack(clean.slice('track:'.length))
  }
  if (DEEP_LABELS.has(clean)) return 'deep'
  if (BALANCED_LABELS.has(clean)) return 'balanced'
  if (EXECUTION_LABELS.has(clean)) return 'execution'
  return null
}

/**
 * 0-Token 3-Tier Deterministic Track Classification (ADR-0009 §2.1):
 *   0. Explicit `track` input
 *   1. Tier 1: Label priority (`track:*` or canonical workflow labels; highest tier wins: `deep > balanced > execution`)
 *   2. Tier 2: Keyword scoring (`title` * 2.0 + `body.slice(0, 1000)` * 1.0; ties break `deep > balanced > execution`)
 *   3. Tier 3: Context default (has `parentKey` or non-empty `blockedBy`/`deps` -> `execution`, else `balanced`)
 */
export function classifyDemandTrack(
  ticket: Pick<DemandTicketInput, 'title' | 'body' | 'labels' | 'parentKey' | 'blockedBy' | 'deps' | 'track'>,
): TrackClassificationResult {
  // 0. Explicit track pin
  const explicitTrack = normalizeTrack(ticket.track)
  if (explicitTrack) {
    return { track: explicitTrack, source: 'explicit', matched: String(ticket.track) }
  }

  // 1. Tier 1: Label priority (deep > balanced > execution)
  const labels = Array.isArray(ticket.labels) ? ticket.labels : []
  let bestLabelTrack: TrackId | null = null
  let bestLabelName: string | undefined
  for (const rawLabel of labels) {
    if (!isNonEmptyString(rawLabel)) continue
    const t = resolveLabelTrack(rawLabel)
    if (!t) continue
    if (bestLabelTrack === null || TRACK_RANK[t] < TRACK_RANK[bestLabelTrack]) {
      bestLabelTrack = t
      bestLabelName = rawLabel.trim()
    }
  }
  if (bestLabelTrack !== null) {
    return { track: bestLabelTrack, source: 'label', matched: bestLabelName }
  }

  // 2. Tier 2: Deterministic keyword scoring (title 2x + first 1,000 chars of body 1x)
  const title = isNonEmptyString(ticket.title) ? ticket.title.trim() : ''
  const bodySlice = isNonEmptyString(ticket.body) ? ticket.body.slice(0, KEYWORD_BODY_SLICE_CHARS) : ''

  const scores: Record<TrackId, number> = {
    deep:
      scorePatterns(title, DEEP_PATTERNS) * TITLE_KEYWORD_WEIGHT +
      scorePatterns(bodySlice, DEEP_PATTERNS) * BODY_KEYWORD_WEIGHT,
    balanced:
      scorePatterns(title, BALANCED_PATTERNS) * TITLE_KEYWORD_WEIGHT +
      scorePatterns(bodySlice, BALANCED_PATTERNS) * BODY_KEYWORD_WEIGHT,
    execution:
      scorePatterns(title, EXECUTION_PATTERNS) * TITLE_KEYWORD_WEIGHT +
      scorePatterns(bodySlice, EXECUTION_PATTERNS) * BODY_KEYWORD_WEIGHT,
  }

  const maxScore = Math.max(scores.deep, scores.balanced, scores.execution)
  if (maxScore > 0) {
    // Ties break deterministically by deep > balanced > execution
    let winner: TrackId = 'execution'
    if (scores.deep === maxScore) winner = 'deep'
    else if (scores.balanced === maxScore) winner = 'balanced'
    return { track: winner, source: 'keyword', scores }
  }

  // 3. Tier 3: Deterministic context default
  const hasParent = isNonEmptyString(ticket.parentKey)
  const hasDeps =
    (Array.isArray(ticket.blockedBy) && ticket.blockedBy.some(isNonEmptyString)) ||
    (Array.isArray(ticket.deps) && ticket.deps.some(isNonEmptyString))
  if (hasParent || hasDeps) {
    return { track: 'execution', source: 'context_default', matched: hasParent ? 'parentKey' : 'deps' }
  }
  return { track: 'balanced', source: 'context_default', matched: 'standalone' }
}

/**
 * Classify a Role Roster member's default responsibility track.
 */
export function classifyMemberTrack(member: {
  key?: string
  slug?: string
  name?: string
  division?: string
  description?: string
  track?: string | null
  implementation?: boolean
}): TrackId {
  const frontmatterTrack = normalizeTrack(member.track)
  if (frontmatterTrack) return frontmatterTrack

  const haystack = [member.key, member.slug, member.name, member.division, member.description]
    .filter(isNonEmptyString)
    .join(' ')
  if (haystack) {
    if (DEEP_PATTERNS.some((p) => p.test(haystack))) return 'deep'
    if (BALANCED_PATTERNS.some((p) => p.test(haystack))) return 'balanced'
    if (EXECUTION_PATTERNS.some((p) => p.test(haystack))) return 'execution'
  }
  if (member.implementation === true) return 'execution'
  return 'balanced'
}

function getLayerRank(origin: string | undefined): number {
  const norm = String(origin ?? '').trim().toLowerCase()
  if (norm === 'workspace-override' || norm === 'l3') return LAYER_RANK['workspace-override']
  if (norm === 'global-override' || norm === 'l2') return LAYER_RANK['global-override']
  if (norm === 'user-pack' || norm === 'l1' || norm === 'snapshot' || norm === 'link') return LAYER_RANK['user-pack']
  return LAYER_RANK.builtin
}

function getCandidateTrack(member: RoleMatchCandidate): TrackId {
  return normalizeTrack(member.track ?? member.recommendedTrack) ?? classifyMemberTrack(member)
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

function lookupMemberByKeyOrSlug<T extends RoleMatchCandidate>(
  members: readonly T[],
  wantedRaw: string,
): T | null {
  const wanted = wantedRaw.trim().toLowerCase()
  if (!wanted) return null
  // Prefer exact canonical key match first
  const exactKey = members.find((m) => m.key.toLowerCase() === wanted)
  if (exactKey) return exactKey
  // Then exact slug match, breaking ties by layer precedence then ASCII roleKey
  const slugMatches = members.filter((m) => m.slug.toLowerCase() === wanted)
  if (slugMatches.length === 0) return null
  slugMatches.sort((a, b) => {
    const la = getLayerRank(a.origin)
    const lb = getLayerRank(b.origin)
    if (la !== lb) return la - lb
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
  return slugMatches[0] ?? null
}

function synthesizeBuiltinFallback(track: TrackId): RoleMatchCandidate {
  const key = TRACK_DEFAULT_BUILTIN_ROLES[track]
  const slug = key.slice('builtin/'.length)
  const names: Record<TrackId, string> = {
    deep: '系统架构师',
    balanced: '调研取证专员',
    execution: '实现工程师',
  }
  return {
    key,
    slug,
    name: names[track],
    division: 'builtin',
    description: names[track],
    track,
    recommendedTrack: track,
    origin: 'builtin',
    writeTools: track === 'execution',
    implementation: track === 'execution',
    personaPath: null,
  }
}

/**
 * Unconditional Highest-Score Role Persona Matching (`Q1=B`, ADR-0009 §2.2).
 *
 * Strictly zero confidence threshold:
 *   1. Explicit `roleKey` argument or `role:<key|slug>` label -> `explicit`
 *   2. BM25F scoring on `title` (2x) + normalized `labels` + `body.slice(0, 1000)` -> highest strictly positive score (`bm25f_top1`)
 *   3. Within `1e-6` epsilon tie tolerance:
 *        (a) Track alignment with resolved `track`
 *        (b) Layer precedence: `workspace-override > global-override > user-pack > builtin`
 *        (c) Canonical `roleKey` ascending ASCII order
 *   4. All-zero score fallback (`track_default_fallback`):
 *        `deep -> builtin/architect`, `balanced -> builtin/researcher`, `execution -> builtin/implementer`
 *      (resolving through overriding entry if shadowed, or first ASCII roster member, never empty!)
 */
export function matchDemandRole<T extends RoleMatchCandidate>(input: {
  ticket: Pick<DemandTicketInput, 'title' | 'body' | 'labels' | 'roleKey'>
  track: TrackId
  members: readonly T[]
  index?: RosterIndex<T> | null
}): RoleMatchResult<T> {
  const { ticket, track, members } = input

  // Step 1: Explicit role pin (parameter > role:<key> label)
  const explicitWanted = isNonEmptyString(ticket.roleKey)
    ? ticket.roleKey.trim()
    : extractExplicitRoleLabel(ticket.labels)
  if (explicitWanted) {
    const matched = lookupMemberByKeyOrSlug(members, explicitWanted)
    if (matched) {
      return {
        roleKey: matched.key,
        roleName: matched.name || matched.slug,
        member: matched,
        matchSource: 'explicit',
        score: 100,
      }
    }
  }

  // Step 2: BM25F Top-1 scoring (title 2x + labels + first 1,000 chars of body)
  if (members.length > 0) {
    const index = input.index ?? buildRosterIndex(members)
    const title = isNonEmptyString(ticket.title) ? ticket.title.trim() : ''
    const labelTerms = Array.isArray(ticket.labels)
      ? ticket.labels
          .filter(isNonEmptyString)
          .map((l) => l.replace(/^(?:track|role|wayfinder):/i, ' ').trim())
          .filter(Boolean)
          .join(' ')
      : ''
    const bodySlice = isNonEmptyString(ticket.body) ? ticket.body.slice(0, KEYWORD_BODY_SLICE_CHARS) : ''
    const query = [title, title, labelTerms, bodySlice].filter(Boolean).join(' ').trim()

    if (query) {
      const searchRes = index.search(query, { limit: members.length })
      if (searchRes.members.length > 0 && (searchRes.rawScores[0] ?? 0) > 0) {
        const topScore = searchRes.rawScores[0]
        // Collect all candidates within 1e-6 epsilon of topScore
        const tied: Array<{ member: T; score: number }> = []
        for (let i = 0; i < searchRes.members.length; i += 1) {
          const s = searchRes.rawScores[i]
          if (topScore - s <= ROLE_TIE_EPSILON) {
            tied.push({ member: searchRes.members[i], score: s })
          } else {
            break
          }
        }

        // Step 3: Deterministic 3-level tie-breaking
        tied.sort((a, b) => {
          // (a) Track alignment
          const aAligned = getCandidateTrack(a.member) === track ? 0 : 1
          const bAligned = getCandidateTrack(b.member) === track ? 0 : 1
          if (aAligned !== bAligned) return aAligned - bAligned

          // (b) Roster layer precedence
          const aLayer = getLayerRank(a.member.origin)
          const bLayer = getLayerRank(b.member.origin)
          if (aLayer !== bLayer) return aLayer - bLayer

          // (c) Canonical roleKey ASCII lexicographical order
          return a.member.key < b.member.key ? -1 : a.member.key > b.member.key ? 1 : 0
        })

        const winner = tied[0]
        if (winner) {
          return {
            roleKey: winner.member.key,
            roleName: winner.member.name || winner.member.slug,
            member: winner.member,
            matchSource: 'bm25f_top1',
            score: Number(winner.score.toFixed(3)),
          }
        }
      }
    }
  }

  // Step 4: Zero-score deterministic fallback
  const defaultKey = TRACK_DEFAULT_BUILTIN_ROLES[track]
  const defaultSlug = defaultKey.slice('builtin/'.length)
  const fallbackMember =
    lookupMemberByKeyOrSlug(members, defaultKey) ??
    lookupMemberByKeyOrSlug(members, defaultSlug) ??
    (members.length > 0
      ? [...members].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))[0]
      : (synthesizeBuiltinFallback(track) as T))

  return {
    roleKey: fallbackMember.key,
    roleName: fallbackMember.name || fallbackMember.slug,
    member: fallbackMember,
    matchSource: 'track_default_fallback',
    score: 0,
  }
}
