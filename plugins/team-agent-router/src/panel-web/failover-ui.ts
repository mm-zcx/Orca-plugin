/**
 * Pure client-side failover, concurrency, cooldown, and Q3=B surface fidelity helpers
 * for Team Agent Router v0.5 narrow-pane HTML panel.
 *
 * Zero Node.js imports (strictly browser-safe for esbuild IIFE bundling).
 */

import type {
  CooldownEntry,
  FallbackHop,
  MemberSummary,
  OrcaAgentCatalog,
  OrcaAgentInfo,
  OrcaModelInfo,
  RouterConfigData,
  RouterStatusSnapshot,
  RoutingDecision,
  TrackKey,
  WorkspaceIsolation,
} from '../protocol'

export const COOLDOWN_REASON_LABELS: Record<string, string> = {
  usage_limit: '额度耗尽 (usage_limit)',
  rate_limit_429: '限流 429 (rate_limit_429)',
  model_unavailable: '模型不可用 (model_unavailable)',
  auth_or_billing: '鉴权/余额异常 (auth_or_billing)',
  cli_missing: 'CLI 缺失 (cli_missing)',
  manual: '手动熔断 (manual)',
}

export const TRACK_META: ReadonlyArray<{ key: TrackKey; title: string; subtitle: string }> = [
  { key: 'deep', title: 'Deep 深度轨', subtitle: '架构设计、疑难诊断与高风险审查' },
  { key: 'balanced', title: 'Balanced 均衡轨', subtitle: '常规评审、规格拆解与中等复杂度任务' },
  { key: 'execution', title: 'Execution 执行轨', subtitle: '高频实现、测试补齐与并行写任务' },
]

export const CAP_PRESETS: ReadonlyArray<{ val: number | null; label: string }> = [
  { val: null, label: '不限' },
  { val: 1, label: '1' },
  { val: 2, label: '2' },
  { val: 3, label: '3' },
  { val: 5, label: '5' },
]

export const COOLDOWN_PRESETS: ReadonlyArray<{ id: '15m' | '30m' | '60m' | 'manual'; label: string; shortLabel: string }> = [
  { id: '15m', label: '15m', shortLabel: '15m' },
  { id: '30m', label: '30m 默认', shortLabel: '30m' },
  { id: '60m', label: '1h', shortLabel: '1h' },
  { id: 'manual', label: '直至手动恢复', shortLabel: '手动' },
]

export function hopKey(hop: { agent: string; model?: string; effort?: string }): string {
  return `${hop.agent}::${hop.model || 'auto'}::${hop.effort || 'auto'}`
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '直至手动恢复'
  const sec = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (h > 0) return `${h}h ${pad(m)}m`
  return `${pad(m)}m ${pad(s)}s`
}

export function formatShortCountdown(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '手动'
  const sec = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`
  return `${m}:${String(s).padStart(2, '0')}`
}

export function findAgentInfo(agentCatalog: OrcaAgentCatalog | null, agentId: string): OrcaAgentInfo | undefined {
  return (agentCatalog?.agents || []).find((a) => a.id === agentId)
}

export function findModelInfo(
  agentCatalog: OrcaAgentCatalog | null,
  agentId: string,
  modelId: string,
): OrcaModelInfo | undefined {
  const ag = findAgentInfo(agentCatalog, agentId)
  if (!ag) return undefined
  return (ag.models || []).find((m) => m.id === modelId || m.resolvedModel === modelId)
}

export function getKnownAgents(
  agentCatalog: OrcaAgentCatalog | null,
  config: RouterConfigData | null,
  status: RouterStatusSnapshot | null,
): OrcaAgentInfo[] {
  const map = new Map<string, OrcaAgentInfo>()
  for (const ag of agentCatalog?.agents || []) {
    map.set(ag.id, ag)
  }
  const extraIds = new Set<string>()
  if (config?.routing?.tracks) {
    for (const t of Object.values(config.routing.tracks)) {
      if (t?.agent) extraIds.add(t.agent)
      for (const fb of t?.fallbacks || []) {
        if (fb?.agent) extraIds.add(fb.agent)
      }
    }
  }
  if (config?.routing?.agentPolicies) {
    for (const id of Object.keys(config.routing.agentPolicies)) extraIds.add(id)
  }
  if (status?.concurrency?.byAgent) {
    for (const id of Object.keys(status.concurrency.byAgent)) extraIds.add(id)
  }
  if (status?.cooldowns?.entries) {
    for (const entry of status.cooldowns.entries) {
      if (entry?.agent) extraIds.add(entry.agent)
    }
  }
  for (const id of extraIds) {
    if (!map.has(id)) {
      map.set(id, {
        id,
        name: id,
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [],
      })
    }
  }
  return Array.from(map.values())
}

export function computeRemainingMs(entry: CooldownEntry, nowMs: number): number | null {
  if (entry.expiresAt === null || entry.expiresAt === undefined) return null
  if (!Number.isFinite(entry.expiresAt)) return null
  return Math.max(0, entry.expiresAt - nowMs)
}

export function getActiveCooldownEntries(
  status: RouterStatusSnapshot | null,
  nowMs: number,
): CooldownEntry[] {
  const raw = status?.cooldowns?.entries || []
  return raw
    .filter((e) => e && (e.expiresAt === null || e.expiresAt === undefined || e.expiresAt > nowMs))
    .slice()
    .sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === 'agent' ? -1 : 1
      const ea = a.expiresAt === null || a.expiresAt === undefined ? Infinity : a.expiresAt
      const eb = b.expiresAt === null || b.expiresAt === undefined ? Infinity : b.expiresAt
      return ea - eb || a.key.localeCompare(b.key)
    })
}

export function getActiveCooldownForHop(
  status: RouterStatusSnapshot | null,
  agent: string,
  model: string,
  nowMs: number,
): { kind: 'cooled_agent' | 'cooled_model'; entry: CooldownEntry } | null {
  const entries = getActiveCooldownEntries(status, nowMs)
  const agentEntry = entries.find((e) => e.scope === 'agent' && e.agent === agent)
  if (agentEntry) return { kind: 'cooled_agent', entry: agentEntry }
  if (model && model !== 'auto') {
    const modelEntry = entries.find((e) => e.scope === 'model' && e.agent === agent && e.model === model)
    if (modelEntry) return { kind: 'cooled_model', entry: modelEntry }
  }
  return null
}

export interface UiAgentConcurrency {
  readonly working: number
  readonly starting: number
  readonly waiting: number
  readonly active: number
  readonly cap: number | null
  readonly remaining: number | null
  readonly isFull: boolean
  readonly pct: number
}

export function getAgentConcurrencyStats(
  status: RouterStatusSnapshot | null,
  config: RouterConfigData | null,
  agentId: string,
): UiAgentConcurrency {
  const live = status?.concurrency?.byAgent?.[agentId]
  const countWaiting = Boolean(
    config?.routing?.concurrency?.countWaitingAsActive ?? status?.concurrency?.countWaitingAsActive ?? false,
  )
  const working = Number(live?.working ?? 0)
  const starting = Number(live?.starting ?? 0)
  const waiting = Number(live?.waiting ?? 0)
  const active = working + starting + (countWaiting ? waiting : 0)

  const policy = config?.routing?.agentPolicies?.[agentId]
  const rawCap = policy && typeof policy.maxConcurrent === 'number'
    ? policy.maxConcurrent
    : (typeof live?.cap === 'number' ? live.cap : null)
  const cap = rawCap !== null && rawCap >= 1 ? rawCap : null
  const isFull = cap !== null && active >= cap
  const remaining = cap === null ? null : Math.max(0, cap - active)
  const pct = cap === null
    ? Math.min(100, active * 20)
    : Math.min(100, Math.round((active / cap) * 100))

  return { working, starting, waiting, active, cap, remaining, isFull, pct }
}

export function getTotalActiveConcurrency(
  status: RouterStatusSnapshot | null,
  config: RouterConfigData | null,
  agentCatalog: OrcaAgentCatalog | null,
): number {
  const agents = getKnownAgents(agentCatalog, config, status)
  if (agents.length === 0) {
    return (status?.liveAgents || []).filter(
      (a) => a.state === 'working' || a.state === 'blocked',
    ).length + (status?.orchestration?.workerCount ?? 0)
  }
  let sum = 0
  for (const ag of agents) {
    sum += getAgentConcurrencyStats(status, config, ag.id).active
  }
  if (sum > 0) return sum
  return (status?.liveAgents || []).filter(
    (a) => a.state === 'working' || a.state === 'blocked',
  ).length + (status?.orchestration?.workerCount ?? 0)
}

export interface InlineSurfaceHint {
  readonly tone: 'info' | 'warning'
  readonly text: string
}

export function getInlineSurfaceHint(
  hop: { agent: string; model?: string; effort?: string } | null | undefined,
  worktreeMode: WorkspaceIsolation,
  agentCatalog: OrcaAgentCatalog | null,
): InlineSurfaceHint | null {
  if (!hop || !hop.agent) return null
  const model = hop.model || 'auto'
  const effort = hop.effort || 'auto'
  const mod = findModelInfo(agentCatalog, hop.agent, model)

  if (hop.agent === 'dsh') {
    return {
      tone: 'info',
      text: 'Q3=B · dsh：Terminal/worker-start 不可设模型（自动剥离）；面板 Quick Dispatch 自动补 --surface chat 保真',
    }
  }
  if (hop.agent === 'opencode' && worktreeMode === 'new-child' && model !== 'auto') {
    return {
      tone: 'warning',
      text: 'Q3=B · opencode：新建 new-child 剥离 model/effort；--retry-of 复用 worktree 时保留',
    }
  }
  if (hop.agent === 'opencode' && model.includes('#') && effort !== 'auto') {
    return {
      tone: 'warning',
      text: 'Q3=B · opencode：模型含 #variant 时自动剥离 --effort',
    }
  }
  if (mod && (mod.chatEfforts || []).some((ce) => ce.value === effort)) {
    return {
      tone: 'info',
      text: `Q3=B · ${effort} 仅 Chat 面生效；worker-start 自动降档，面板派发自动 --surface chat`,
    }
  }
  if (hop.agent === 'antigravity' && (mod?.effortsKnown === false || !mod)) {
    return {
      tone: 'info',
      text: 'Q3=B · antigravity 模型 effortsKnown=false，派发时自动省略 --effort',
    }
  }
  if (mod && mod.effortsKnown === false) {
    return {
      tone: 'info',
      text: `Q3=B · ${hop.agent} 模型 effortsKnown=false，派发时自动省略 --effort`,
    }
  }
  return null
}

export interface CompiledUiHop {
  readonly hopIndex: number
  readonly sourceLayer: 'primary' | 'role-override' | 'track' | 'agent-policy'
  readonly agent: string
  readonly model: string
  readonly effort: string
  readonly worktreeMode: WorkspaceIsolation
}

export function compileCandidateHops(
  config: RouterConfigData | null,
  memberOrTrack: MemberSummary | TrackKey,
): { trackKey: TrackKey; worktreeMode: WorkspaceIsolation; hops: CompiledUiHop[] } {
  const isMember = typeof memberOrTrack === 'object' && memberOrTrack !== null
  const roleOverride = isMember ? config?.routing?.agents?.[memberOrTrack.key] || null : null
  const trackKey: TrackKey = isMember
    ? (roleOverride?.track || memberOrTrack.recommendedTrack || 'balanced')
    : memberOrTrack
  const trackCfg = config?.routing?.tracks?.[trackKey]

  const primaryAgent = roleOverride?.agent
    || (isMember ? memberOrTrack.recommendedAgent : '')
    || trackCfg?.agent
    || 'claude'
  const primaryModel = roleOverride?.model
    || (roleOverride?.agent && trackCfg && roleOverride.agent !== trackCfg.agent
      ? 'auto'
      : (isMember ? memberOrTrack.recommendedModel : trackCfg?.model) || 'auto')
  const primaryEffort = roleOverride?.effort
    || (roleOverride?.agent && trackCfg && roleOverride.agent !== trackCfg.agent
      ? 'auto'
      : (isMember ? memberOrTrack.recommendedEffort : trackCfg?.effort) || 'auto')
  const worktreeMode: WorkspaceIsolation = roleOverride?.worktreeMode
    || (isMember ? (memberOrTrack.workspaceIsolation || memberOrTrack.worktreeMode) : trackCfg?.worktreeMode)
    || 'current'

  const compiled: CompiledUiHop[] = []
  const seen = new Set<string>()

  const pushHop = (
    hop: FallbackHop | null | undefined,
    sourceLayer: CompiledUiHop['sourceLayer'],
  ) => {
    if (compiled.length >= 4 || !hop || !hop.agent) return
    const norm = {
      agent: hop.agent,
      model: hop.model || 'auto',
      effort: hop.effort || 'auto',
    }
    const k = hopKey(norm)
    if (seen.has(k)) return
    seen.add(k)
    compiled.push({
      hopIndex: compiled.length,
      sourceLayer,
      agent: norm.agent,
      model: norm.model,
      effort: norm.effort,
      worktreeMode,
    })
  }

  // Hop 0: Primary
  pushHop({ agent: primaryAgent, model: primaryModel, effort: primaryEffort }, 'primary')

  // Layer 1: Role override fallbacks
  if (Array.isArray(roleOverride?.fallbacks)) {
    for (const fb of roleOverride!.fallbacks.slice(0, 3)) {
      pushHop(fb, 'role-override')
    }
  }

  // Layer 2: Track fallbacks
  if (Array.isArray(trackCfg?.fallbacks)) {
    for (const fb of trackCfg!.fallbacks.slice(0, 3)) {
      pushHop(fb, 'track')
    }
  }

  // Layer 3: Agent global fallbacks (BFS cycle guard, depth <= 3)
  const agentPolicies = config?.routing?.agentPolicies || {}
  const queue: Array<{ agent: string; depth: number }> = []
  const visitedAgents = new Set<string>()
  for (const h of compiled) {
    if (!visitedAgents.has(h.agent)) {
      visitedAgents.add(h.agent)
      queue.push({ agent: h.agent, depth: 0 })
    }
  }
  while (queue.length > 0 && compiled.length < 4) {
    const cur = queue.shift()!
    if (cur.depth >= 3) continue
    const policy = agentPolicies[cur.agent]
    if (!policy || !Array.isArray(policy.fallbacks)) continue
    for (const fb of policy.fallbacks.slice(0, 3)) {
      if (compiled.length >= 4) break
      pushHop(fb, 'agent-policy')
      if (fb?.agent && !visitedAgents.has(fb.agent)) {
        visitedAgents.add(fb.agent)
        queue.push({ agent: fb.agent, depth: cur.depth + 1 })
      }
    }
  }

  return { trackKey, worktreeMode, hops: compiled }
}

export interface UiHopHealth {
  readonly status: 'eligible' | 'unavailable' | 'cooled_agent' | 'cooled_model' | 'cap_full'
  readonly label: string
  readonly detail: string
  readonly entry?: CooldownEntry
  readonly stats?: UiAgentConcurrency
}

export function evaluateHopHealth(
  status: RouterStatusSnapshot | null,
  config: RouterConfigData | null,
  agentCatalog: OrcaAgentCatalog | null,
  hop: { agent: string; model?: string; effort?: string },
  nowMs: number,
): UiHopHealth {
  const ag = findAgentInfo(agentCatalog, hop.agent)
  if (ag && !ag.available) {
    return {
      status: 'unavailable',
      label: '不可用',
      detail: ag.unavailableReason || '未安装或未登录',
    }
  }
  const cd = getActiveCooldownForHop(status, hop.agent, hop.model || 'auto', nowMs)
  if (cd) {
    const rem = computeRemainingMs(cd.entry, nowMs)
    return {
      status: cd.kind,
      label: cd.kind === 'cooled_agent'
        ? `整 Agent 冷却 ${formatShortCountdown(rem)}`
        : `单模型冷却 ${formatShortCountdown(rem)}`,
      detail: cd.entry.message || COOLDOWN_REASON_LABELS[cd.entry.reasonKind] || cd.entry.reasonKind,
      entry: cd.entry,
    }
  }
  const stats = getAgentConcurrencyStats(status, config, hop.agent)
  if (stats.isFull) {
    return {
      status: 'cap_full',
      label: `满载 ${stats.active}/${stats.cap}`,
      detail: `${hop.agent} 已达并发上限`,
      stats,
    }
  }
  return {
    status: 'eligible',
    label: stats.cap === null ? `空闲 ${stats.active}/∞` : `空闲 ${stats.active}/${stats.cap}`,
    detail: '健康可用',
    stats,
  }
}

export interface EvaluatedUiHop extends CompiledUiHop {
  readonly health: UiHopHealth
  readonly surfaceHint: InlineSurfaceHint | null
}

export interface ResolvedRoutePreview {
  readonly decision: RoutingDecision
  readonly selected: EvaluatedUiHop
  readonly hops: EvaluatedUiHop[]
  readonly skipReasons: string[]
  readonly trackKey: TrackKey
  readonly worktreeMode: WorkspaceIsolation
}

export function resolveEffectiveRoutePreview(
  status: RouterStatusSnapshot | null,
  config: RouterConfigData | null,
  agentCatalog: OrcaAgentCatalog | null,
  memberOrTrack: MemberSummary | TrackKey,
  nowMs: number,
): ResolvedRoutePreview {
  const compiled = compileCandidateHops(config, memberOrTrack)
  const evaluated: EvaluatedUiHop[] = compiled.hops.map((hop) => ({
    ...hop,
    health: evaluateHopHealth(status, config, agentCatalog, hop, nowMs),
    surfaceHint: getInlineSurfaceHint(hop, compiled.worktreeMode, agentCatalog),
  }))

  const primary = evaluated[0]
  const primaryPolicy = config?.routing?.agentPolicies?.[primary.agent]?.overflowPolicy
    || config?.routing?.concurrency?.overflowPolicy
    || 'spillover'

  if (primary.health.status === 'eligible') {
    return {
      decision: 'primary',
      selected: primary,
      hops: evaluated,
      skipReasons: [],
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode,
    }
  }

  if (primary.health.status === 'cap_full' && primaryPolicy === 'serial') {
    return {
      decision: 'serialized_policy',
      selected: primary,
      hops: evaluated,
      skipReasons: [`${primary.agent} 已满载（${primary.health.label}），当前策略为「保守串行」不切备用`],
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode,
    }
  }

  const skipReasons: string[] = []
  for (let i = 0; i < evaluated.length; i += 1) {
    const h = evaluated[i]
    if (h.health.status === 'eligible') {
      return {
        decision: primary.health.status === 'cap_full' ? 'spilled_over' : 'failover_prelaunch',
        selected: h,
        hops: evaluated,
        skipReasons,
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode,
      }
    }
    skipReasons.push(`#${i === 0 ? '主' : '备' + i} ${h.agent}(${h.model}): ${h.health.label}`)
  }

  const firstFull = evaluated.find((h) => h.health.status === 'cap_full')
  if (firstFull) {
    return {
      decision: 'serialized_all_full',
      selected: firstFull,
      hops: evaluated,
      skipReasons,
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode,
    }
  }

  const cooledHops = evaluated.filter(
    (h) => h.health.status === 'cooled_agent' || h.health.status === 'cooled_model',
  )
  if (cooledHops.length > 0) {
    cooledHops.sort((a, b) => {
      const ea = a.health.entry?.expiresAt ?? Infinity
      const eb = b.health.entry?.expiresAt ?? Infinity
      return ea - eb || a.hopIndex - b.hopIndex
    })
    return {
      decision: 'degraded_all_cooled',
      selected: cooledHops[0],
      hops: evaluated,
      skipReasons,
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode,
    }
  }

  return {
    decision: 'unavailable_all',
    selected: primary,
    hops: evaluated,
    skipReasons,
    trackKey: compiled.trackKey,
    worktreeMode: compiled.worktreeMode,
  }
}

export function defaultHopForAgent(agentCatalog: OrcaAgentCatalog | null, agentId: string): FallbackHop {
  const ag = findAgentInfo(agentCatalog, agentId)
  const defModel = ag?.models?.find((m) => m.isDefault) || ag?.models?.[0]
  return {
    agent: agentId,
    model: defModel?.id || 'auto',
    effort: defModel?.effortsKnown === false ? 'auto' : (defModel?.defaultEffort || 'auto'),
  }
}

export function isChatOnlySelection(
  agentCatalog: OrcaAgentCatalog | null,
  agentId: string,
  modelId: string,
  effort: string,
): boolean {
  if (agentId === 'dsh') return true
  const mod = findModelInfo(agentCatalog, agentId, modelId)
  return Boolean(mod?.chatEfforts?.some((ce) => ce.value === effort))
}
