import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  CodeView,
  Collapsible,
  EmptyState,
  Field,
  Heading,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  Textarea,
  type PanelContext,
} from 'orca'
import type {
  DivisionSummary,
  MemberSummary,
  ModelMismatchSuggestion,
  OrcaAgentCatalog,
  RouterConfigData,
  DispatchRecord,
  RouterStatusSnapshot,
  SkillOptHarvestReport,
  SkillOptProposalDetail,
  SkillOptProposalSummary,
  TrackKey,
  WorktreeMode,
} from './protocol'

const loading = atom(true)
const busy = atom(false)
const notice = atom<{ tone: 'neutral' | 'success' | 'warning' | 'danger'; text: string } | null>(null)
const activeTab = atom('activeTab', 'members', { persist: 'plugin' })

const statusSnap = atom<RouterStatusSnapshot | null>(null)
const configData = atom<RouterConfigData | null>(null)
const agentCatalog = atom<OrcaAgentCatalog>({
  probedAt: 0,
  source: 'fallback',
  agents: [
    { id: 'claude', name: 'Claude', isDefault: true, available: true, unavailableReason: null, supportsModel: true, models: [] },
    { id: 'codex', name: 'Codex', isDefault: false, available: true, unavailableReason: null, supportsModel: true, models: [] },
  ],
})

// Tab 1: Members & Dispatch
const searchQuery = atom('')
const selectedDivision = atom('__all__')
const divisions = atom<DivisionSummary[]>([])
const members = atom<MemberSummary[]>([])
const selectedMemberKey = atom<string>('')
const personaPreview = atom<string | null>(null)
const taskDescription = atom('')
const dispatchAgentOverride = atom('auto')
const dispatchModelOverride = atom('auto')
const dispatchEffortOverride = atom('auto')
const dispatchWorktreeMode = atom<WorktreeMode>('current')
const importPath = atom('')
const importNamespace = atom('')
const importMode = atom<'link' | 'snapshot'>('link')
const lastDispatch = atom<DispatchRecord | null>(null)

const DISPATCH_REQUEST_TIMEOUT_MS = 120_000

// Tab 2: 3-Track Routing (agent / model / effort / worktreeMode) & Member Overrides
const draftDeepAgent = atom('claude')
const draftDeepModel = atom('auto')
const draftDeepEffort = atom('high')
const draftDeepWt = atom<WorktreeMode>('current')

const draftBalancedAgent = atom('claude')
const draftBalancedModel = atom('auto')
const draftBalancedEffort = atom('medium')
const draftBalancedWt = atom<WorktreeMode>('current')

const draftExecAgent = atom('claude')
const draftExecModel = atom('auto')
const draftExecEffort = atom('low')
const draftExecWt = atom<WorktreeMode>('new-child')

const overrideTargetKey = atom('')
const overrideTrack = atom<'keep' | TrackKey>('keep')
const overrideAgent = atom('keep')
const overrideModel = atom('auto')
const overrideEffort = atom('auto')
const prefillNotice = atom<string | null>(null)

// Tab 3: SkillOpt Approval & Diagnostics
const harvestReport = atom<SkillOptHarvestReport | null>(null)
const proposals = atom<SkillOptProposalSummary[]>([])
const selectedProposalId = atom<string>('')
const selectedProposalDetail = atom<SkillOptProposalDetail | null>(null)
const pendingForceRollback = atom<{ proposalId: string; runId?: string } | null>(null)
const weeklyCron = atom('0 9 * * 1')
const weeklyAgent = atom('claude')

function syncRoutingDrafts(cfg: RouterConfigData) {
  set(draftDeepAgent, cfg.routing.tracks.deep.agent)
  set(draftDeepModel, cfg.routing.tracks.deep.model || 'auto')
  set(draftDeepEffort, cfg.routing.tracks.deep.effort || 'auto')
  set(draftDeepWt, cfg.routing.tracks.deep.worktreeMode || 'current')

  set(draftBalancedAgent, cfg.routing.tracks.balanced.agent)
  set(draftBalancedModel, cfg.routing.tracks.balanced.model || 'auto')
  set(draftBalancedEffort, cfg.routing.tracks.balanced.effort || 'auto')
  set(draftBalancedWt, cfg.routing.tracks.balanced.worktreeMode || 'current')

  set(draftExecAgent, cfg.routing.tracks.execution.agent)
  set(draftExecModel, cfg.routing.tracks.execution.model || 'auto')
  set(draftExecEffort, cfg.routing.tracks.execution.effort || 'auto')
  set(draftExecWt, cfg.routing.tracks.execution.worktreeMode || 'new-child')
}

function buildAgentOptions(cat: OrcaAgentCatalog, ensureValue?: string) {
  const opts = (cat.agents || []).map((a) => {
    let suffix = ''
    if (!a.available) {
      suffix = a.unavailableReason === 'notSignedIn' ? ' (未登录)' : ' (不可用)'
    } else if (!a.supportsModel) {
      suffix = ' (固定模型)'
    }
    return { value: a.id, label: `${a.name}${suffix}` }
  })
  if (ensureValue && ensureValue !== 'auto' && ensureValue !== 'keep' && !opts.some((o) => o.value === ensureValue)) {
    opts.push({ value: ensureValue, label: ensureValue })
  }
  return opts.length > 0 ? opts : [{ value: 'claude', label: 'Claude' }]
}

function buildModelOptions(cat: OrcaAgentCatalog, agentId: string, ensureValue?: string) {
  const agent = (cat.agents || []).find((a) => a.id === agentId)
  const opts: Array<{ value: string; label: string }> = [
    { value: 'auto', label: agent?.supportsModel === false ? '固定由 Agent 决定' : '自动默认 (auto)' },
  ]
  if (agent && agent.supportsModel) {
    for (const m of agent.models || []) {
      const tag = m.isDefault ? ' ★' : ''
      opts.push({ value: m.id, label: `${m.label || m.id}${tag}` })
    }
  }
  if (ensureValue && ensureValue !== 'auto' && !opts.some((o) => o.value === ensureValue)) {
    opts.push({ value: ensureValue, label: ensureValue })
  }
  return opts
}

function buildEffortOptions(cat: OrcaAgentCatalog, agentId: string, modelId: string, ensureValue?: string) {
  const agent = (cat.agents || []).find((a) => a.id === agentId)
  const opts: Array<{ value: string; label: string }> = [
    { value: 'auto', label: '自动默认 (auto)' },
  ]
  if (agent && agent.supportsModel) {
    const model = modelId !== 'auto'
      ? agent.models.find((m) => m.id === modelId)
      : (agent.models.find((m) => m.isDefault) || agent.models[0])
    const efforts = model?.efforts?.length
      ? model.efforts
      : [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
          { value: 'xhigh', label: 'Extra high' },
        ]
    for (const e of efforts) {
      opts.push({ value: e.value, label: e.label })
    }
  }
  if (ensureValue && ensureValue !== 'auto' && !opts.some((o) => o.value === ensureValue)) {
    opts.push({ value: ensureValue, label: ensureValue })
  }
  return opts
}

function formatRouteCompact(agent: string, model?: string, effort?: string): string {
  const m = model && model !== 'auto' ? `/${model}` : ''
  const e = effort && effort !== 'auto' ? ` (${effort})` : ''
  return `${agent}${m}${e}`
}

let refreshAllInFlight = false

async function refreshAll(forceReload = false, forceProbe = false): Promise<void> {
  if (refreshAllInFlight) return
  refreshAllInFlight = true
  try {
    const rawDiv = read(selectedDivision)
    const divisionFilter = rawDiv === '__all__' ? '' : rawDiv
    const activePropId = read(selectedProposalId)
    const res = await plugin.request('router.bootstrap', {
      query: read(searchQuery),
      division: divisionFilter,
      limit: 30,
      forceReload,
      forceProbe,
      ...(activePropId ? { selectedProposalId: activePropId } : {}),
    })
    set(statusSnap, res.status)
    set(divisions, res.catalog.divisions || [])
    set(members, res.catalog.members || [])
    if (!read(selectedMemberKey) && res.catalog.members.length > 0) {
      set(selectedMemberKey, res.catalog.members[0].key)
    }
    if (res.agentCatalog) {
      set(agentCatalog, res.agentCatalog)
    }
    if (res.config) {
      set(configData, res.config)
      syncRoutingDrafts(res.config)
    }
    const items = res.proposals || []
    set(proposals, items)
    if (res.activeProposalDetail) {
      set(selectedProposalId, res.activeProposalDetail.proposalId)
      set(selectedProposalDetail, res.activeProposalDetail)
    } else if (items.length === 0) {
      set(selectedProposalId, '')
      set(selectedProposalDetail, null)
    }
  } catch (err) {
    set(notice, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err),
    })
  } finally {
    refreshAllInFlight = false
    set(loading, false)
  }
}

async function runSearch(query: string, division: string): Promise<void> {
  try {
    const catalog = await plugin.request('router.catalogSearch', {
      query,
      division: division === '__all__' ? '' : division,
      limit: 30,
    })
    set(divisions, catalog.divisions || [])
    set(members, catalog.members || [])
  } catch (err) {
    set(notice, {
      tone: 'danger',
      text: err instanceof Error ? err.message : String(err),
    })
  }
}

async function toggleTeamMode(scope: 'workspace' | 'global', nextChecked: boolean): Promise<void> {
  set(busy, true)
  try {
    const snap = read(statusSnap)
    const wsPath = snap?.focusedWorkspace?.path || ''
    const effectiveScope = scope === 'workspace' && !wsPath ? 'global' : scope
    const res = await plugin.request('router.sessionMode', {
      action: nextChecked ? 'on' : 'off',
      scope: effectiveScope,
      workspace: wsPath,
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '切换模式失败' })
    } else {
      set(notice, {
        tone: 'success',
        text: `已${nextChecked ? '开启' : '关闭'}团队模式 (${effectiveScope === 'workspace' ? snap?.focusedWorkspace?.name || '当前仓库' : '全局'})`,
      })
    }
    await refreshAll()
  } finally {
    set(busy, false)
  }
}

async function handleSelectMember(key: string): Promise<void> {
  set(selectedMemberKey, key)
  set(personaPreview, null)
  set(dispatchAgentOverride, 'auto')
  set(dispatchModelOverride, 'auto')
  set(dispatchEffortOverride, 'auto')
  const hit = read(members).find((m) => m.key === key)
  if (hit) {
    set(dispatchWorktreeMode, hit.worktreeMode === 'new-child' && hit.writeTools ? 'new-child' : 'current')
  }
}

async function handleTogglePersona(): Promise<void> {
  if (read(personaPreview) !== null) {
    set(personaPreview, null)
    return
  }
  const key = read(selectedMemberKey)
  if (!key) return
  set(busy, true)
  try {
    const res = await plugin.request('router.persona', { agentKey: key })
    if (res.ok) {
      set(personaPreview, res.personaMarkdown || '（无人设正文）')
    } else {
      set(notice, { tone: 'danger', text: res.error || '读取人设失败' })
    }
  } finally {
    set(busy, false)
  }
}

async function handleDispatch(): Promise<void> {
  const key = read(selectedMemberKey)
  const desc = read(taskDescription).trim()
  if (!key) {
    set(notice, { tone: 'warning', text: '请先选择一名团队成员' })
    return
  }
  if (!desc) {
    set(notice, { tone: 'warning', text: '请输入要派发的子任务描述' })
    return
  }
  set(busy, true)
  try {
    const agentOv = read(dispatchAgentOverride)
    const modelOv = read(dispatchModelOverride)
    const effortOv = read(dispatchEffortOverride)
    const res = await plugin.request('router.dispatch', {
      agentKey: key,
      taskDescription: desc,
      ...(agentOv !== 'auto' ? { agent: agentOv } : {}),
      ...(modelOv !== 'auto' ? { model: modelOv } : {}),
      ...(effortOv !== 'auto' ? { effort: effortOv } : {}),
      worktreeMode: read(dispatchWorktreeMode),
    }, { timeoutMs: DISPATCH_REQUEST_TIMEOUT_MS })
    set(lastDispatch, res.dispatch || null)
    if (!res.ok) {
      set(notice, {
        tone: res.uncertain ? 'warning' : 'danger',
        text: res.uncertain
          ? `派发结果不确定，请先核对状态，勿盲目重复派发${res.error ? `：${res.error}` : ''}`
          : (res.error || '派发失败'),
      })
      await refreshAll()
    } else {
      set(taskDescription, '')
      set(notice, {
        tone: 'success',
        text: `已派发 @${key} → ${formatRouteCompact(res.dispatch?.agent || '', res.dispatch?.model, res.dispatch?.effort)} (${res.dispatch?.mode})`,
      })
      await refreshAll()
    }
  } catch (err) {
    // A timed-out request may still be dispatching in the worker, so it is uncertain, not failed
    const timedOut = (err as { code?: string } | null)?.code === 'timeout'
    set(notice, {
      tone: timedOut ? 'warning' : 'danger',
      text: timedOut
        ? '派发结果不确定，请先核对状态，勿盲目重复派发：面板等待超时，Worker 可能仍在派发'
        : (err instanceof Error ? err.message : String(err)),
    })
  } finally {
    set(busy, false)
  }
}

async function handleImportSource(): Promise<void> {
  const srcPath = read(importPath).trim()
  if (!srcPath) {
    set(notice, { tone: 'warning', text: '请输入本地目录、Markdown、.tar-pack.json 或 .zip 路径' })
    return
  }
  set(busy, true)
  try {
    const ns = read(importNamespace).trim()
    const res = await plugin.request('router.promptManage', {
      action: 'import',
      path: srcPath,
      mode: read(importMode),
      ...(ns ? { namespace: ns } : {}),
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '导入失败' })
    } else {
      set(importPath, '')
      set(importNamespace, '')
      set(notice, { tone: 'success', text: '提示词源导入成功，已刷新名录' })
      await refreshAll(true)
    }
  } finally {
    set(busy, false)
  }
}

async function handleToggleSource(sourceId: string, enabled: boolean): Promise<void> {
  set(busy, true)
  try {
    await plugin.request('router.promptManage', { action: 'toggle', sourceId, enabled })
    await refreshAll(true)
  } finally {
    set(busy, false)
  }
}

async function handleRemoveSource(sourceId: string): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.promptManage', { action: 'remove', sourceId })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '删除失败' })
    } else {
      set(notice, { tone: 'neutral', text: '已移除提示词源' })
      await refreshAll(true)
    }
  } finally {
    set(busy, false)
  }
}

async function handleSaveRouting(): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.configSet', {
      patch: {
        routing: {
          tracks: {
            deep: {
              agent: read(draftDeepAgent),
              model: read(draftDeepModel),
              effort: read(draftDeepEffort),
              worktreeMode: read(draftDeepWt),
            },
            balanced: {
              agent: read(draftBalancedAgent),
              model: read(draftBalancedModel),
              effort: read(draftBalancedEffort),
              worktreeMode: read(draftBalancedWt),
            },
            execution: {
              agent: read(draftExecAgent),
              model: read(draftExecModel),
              effort: read(draftExecEffort),
              worktreeMode: read(draftExecWt),
            },
          },
        },
      },
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '保存路由配置失败' })
    } else {
      set(notice, { tone: 'success', text: '三轨 (Agent / Model / Effort) 路由配置已保存' })
      await refreshAll()
    }
  } finally {
    set(busy, false)
  }
}

async function handleAutoRecommendRouting(): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.configAutoRecommend', { forceRefresh: true })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '自动推荐失败' })
    } else {
      set(notice, { tone: 'success', text: '已根据本机实时就绪模型重新生成三轨路由' })
      await refreshAll()
    }
  } finally {
    set(busy, false)
  }
}

async function handleSaveMemberOverride(): Promise<void> {
  const key = read(overrideTargetKey).trim().replace(/^prompt:/, '')
  if (!key) {
    set(notice, { tone: 'warning', text: '请输入目标成员键（如 builtin/implementer）' })
    return
  }
  const trackVal = read(overrideTrack)
  const agentVal = read(overrideAgent)
  const modelVal = read(overrideModel)
  const effortVal = read(overrideEffort)
  if (trackVal === 'keep' && agentVal === 'keep' && modelVal === 'auto' && effortVal === 'auto') {
    set(notice, { tone: 'warning', text: '请至少指定一项覆写（轨道 / Agent / Model / Effort）' })
    return
  }
  set(busy, true)
  try {
    const entry: Record<string, string> = {}
    if (trackVal !== 'keep') entry.track = trackVal
    if (agentVal !== 'keep') entry.agent = agentVal
    if (modelVal !== 'auto') entry.model = modelVal
    if (effortVal !== 'auto') entry.effort = effortVal
    const res = await plugin.request('router.configSet', {
      patch: { routing: { agents: { [key]: entry } } },
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '保存成员覆写失败' })
    } else {
      set(overrideTargetKey, '')
      set(overrideTrack, 'keep')
      set(overrideAgent, 'keep')
      set(overrideModel, 'auto')
      set(overrideEffort, 'auto')
      set(prefillNotice, null)
      set(notice, { tone: 'success', text: `已保存成员 ${key} 的路由覆写` })
      await refreshAll()
    }
  } finally {
    set(busy, false)
  }
}

async function handleDeleteMemberOverride(memberKey: string): Promise<void> {
  set(busy, true)
  try {
    await plugin.request('router.configSet', {
      patch: { routing: { agents: { [memberKey]: null } } },
    })
    set(notice, { tone: 'neutral', text: `已清除 ${memberKey} 的路由覆写` })
    await refreshAll()
  } finally {
    set(busy, false)
  }
}

function handlePrefillUpgrade(suggestion: ModelMismatchSuggestion): void {
  const memberKey = suggestion.targetKey.replace(/^prompt:/, '')
  set(overrideTargetKey, memberKey)
  set(overrideTrack, suggestion.recommendedTrack)
  set(overrideAgent, suggestion.recommendedAgent)
  set(overrideModel, 'auto')
  set(overrideEffort, 'high')
  set(prefillNotice, `已由 SkillOpt P2 模型错配建议预填 ${memberKey} 升轨配置，请核对后手动点击「保存成员覆写」（绝不静默写盘）。`)
  set(activeTab, 'routing')
}

async function handleRunHarvest(): Promise<void> {
  set(busy, true)
  try {
    const report = await plugin.request('router.skillopt', {
      action: 'harvest',
      windowDays: 7,
      minTriggers: 3,
      maxTargets: 2,
    }) as unknown as SkillOptHarvestReport
    set(harvestReport, report)
    set(notice, {
      tone: report.diagnostics?.regressionAlerts?.length ? 'danger' : 'success',
      text: `SkillLens $0 诊断完成 (${report.status})：有效会话 ${report.validSessions}，回归 ${report.diagnostics?.regressionAlerts?.length ?? 0}，错配 ${report.diagnostics?.modelMismatchSuggestions?.length ?? 0}，候选缺陷 ${report.diagnostics?.selectedTargets?.length ?? 0}`,
    })
    await refreshAll()
  } finally {
    set(busy, false)
  }
}

async function handleSelectProposal(item: SkillOptProposalSummary): Promise<void> {
  set(selectedProposalId, item.proposalId)
  set(busy, true)
  try {
    const res = await plugin.request('router.skillopt', {
      action: 'get_proposal',
      proposalId: item.proposalId,
      runId: item.runId,
    })
    if (res.ok && res.proposal) {
      set(selectedProposalDetail, res.proposal as SkillOptProposalDetail)
    }
  } finally {
    set(busy, false)
  }
}

async function handleAdoptProposal(proposalId: string, runId?: string): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.skilloptApply', {
      action: 'adopt',
      proposalId,
      ...(runId ? { runId } : {}),
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: String(res.error || '采纳落盘失败') })
    } else {
      set(notice, { tone: 'success', text: `提案 ${proposalId} 已按安全层采纳落盘并记录基线` })
      await refreshAll(true)
    }
  } finally {
    set(busy, false)
  }
}

async function handleRollbackProposal(proposalId: string, runId?: string, force = false): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.skilloptApply', {
      action: 'rollback',
      proposalId,
      ...(runId ? { runId } : {}),
      ...(force ? { force: true } : {}),
    })
    if (res.code === 'TARGET_MODIFIED_SINCE_ADOPT') {
      set(pendingForceRollback, force ? null : { proposalId, ...(runId ? { runId } : {}) })
      set(notice, { tone: 'warning', text: `提案 ${proposalId} 回滚已中止：目标文件在采纳后已被手工修改，未覆盖` })
      return
    }
    set(pendingForceRollback, null)
    if (!res.ok) {
      set(notice, { tone: 'danger', text: String(res.error || '回滚失败') })
    } else {
      set(notice, { tone: 'success', text: `提案 ${proposalId} 已逐字节无损回滚` })
      await refreshAll(true)
    }
  } finally {
    set(busy, false)
  }
}

async function handleRejectProposal(proposalId: string, runId?: string): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.skillopt', {
      action: 'reject_proposal',
      proposalId,
      ...(runId ? { runId } : {}),
      reason: 'Rejected in Orca panel review',
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: String(res.error || '拒绝提案失败') })
    } else {
      set(notice, { tone: 'neutral', text: `已拒绝提案 ${proposalId}` })
      await refreshAll()
    }
  } finally {
    set(busy, false)
  }
}

async function handleCreateWeeklyAutomation(): Promise<void> {
  set(busy, true)
  try {
    const res = await plugin.request('router.automations', {
      action: 'create_weekly',
      agent: read(weeklyAgent),
      schedule: read(weeklyCron).trim() || '0 9 * * 1',
    })
    if (!res.ok) {
      set(notice, { tone: 'danger', text: res.error || '创建定时任务失败' })
    } else {
      set(notice, {
        tone: 'success',
        text: `已创建未启用态每周体检任务 (${res.automationId})，请前往 Orca Automations 页面核对后手动开启。`,
      })
    }
  } finally {
    set(busy, false)
  }
}

let statusRefreshInFlight = false

async function refreshStatusOnly(): Promise<void> {
  if (statusRefreshInFlight) return
  statusRefreshInFlight = true
  try {
    const snap = await plugin.request('router.status', {})
    set(statusSnap, snap)
  } catch {
    // Keep last snapshot on throttled background updates
  } finally {
    statusRefreshInFlight = false
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('router.updated', (ev) => {
      if (ev.reason === 'event:agent.status.changed') {
        void refreshStatusOnly()
      } else {
        void refreshAll()
      }
    }),
  )
  void refreshAll()
}

function trackTone(track: TrackKey): 'accent' | 'neutral' | 'success' {
  if (track === 'deep') return 'accent'
  if (track === 'execution') return 'success'
  return 'neutral'
}

function proposalStatusTone(status: string): 'accent' | 'success' | 'neutral' | 'warning' | 'danger' {
  if (status === 'staged') return 'accent'
  if (status === 'adopted') return 'success'
  if (status === 'rolled_back') return 'warning'
  if (status === 'rejected') return 'danger'
  return 'neutral'
}

export default function Panel() {
  const isLoading = read(loading)
  const isBusy = read(busy)
  const snap = read(statusSnap)
  const cfg = read(configData)
  const cat = read(agentCatalog)
  const banner = read(notice)
  const memberList = read(members)
  const divList = read(divisions)
  const activeKey = read(selectedMemberKey)
  const selectedMember = memberList.find((m) => m.key === activeKey) || null
  const persona = read(personaPreview)
  const report = read(harvestReport)
  const proposalItems = read(proposals)
  const activeProposal = read(selectedProposalDetail)
  const pendingForce = read(pendingForceRollback)
  const lastDispatchRecord = read(lastDispatch)
  const lastDispatchFacts = [
    ...(lastDispatchRecord?.dispatchId ? [{ label: 'Dispatch ID', value: lastDispatchRecord.dispatchId, code: true }] : []),
    ...(lastDispatchRecord?.surfaceKind ? [{ label: '派发面', value: lastDispatchRecord.surfaceKind }] : []),
    ...(lastDispatchRecord?.remoteHost ? [{ label: '目标主机', value: lastDispatchRecord.remoteHost, code: true }] : []),
  ]
  const flaggedDispatches = (snap?.dispatches || []).filter((d) => d.promptWarning || d.uncertain)

  if (isLoading && !snap) {
    return (
      <Stack gap="md">
        <Row gap="sm" align="center">
          <Spinner label="Loading Team Agent Router" />
          <Text muted>正在探测本机 Orca 模型目录与成员名录…</Text>
        </Row>
      </Stack>
    )
  }

  const modeEnabled = Boolean(snap?.mode?.enabled)
  const wsName = snap?.focusedWorkspace?.name || '未聚焦工作区'
  const wsHasPath = Boolean(snap?.focusedWorkspace?.path)
  const regressions = report?.diagnostics?.regressionAlerts?.length
    ? report.diagnostics.regressionAlerts
    : (snap?.skilloptSummary?.regressionAlerts || [])
  const mismatches = report?.diagnostics?.modelMismatchSuggestions?.length
    ? report.diagnostics.modelMismatchSuggestions
    : (snap?.skilloptSummary?.modelMismatchSuggestions || [])

  const divisionOptions = [
    { value: '__all__', label: `全部部门 (${snap?.catalogSummary?.totalMembers ?? memberList.length})` },
    ...divList.map((d) => ({ value: d.name, label: `${d.label || d.name} (${d.count})` })),
  ]

  const readyAgentCount = (cat.agents || []).filter((a) => a.available).length
  const totalAgentCount = (cat.agents || []).length

  const effectiveDispatchAgent = read(dispatchAgentOverride) === 'auto'
    ? (selectedMember?.recommendedAgent || 'claude')
    : read(dispatchAgentOverride)

  const dispatchAgentOptions = [
    {
      value: 'auto',
      label: selectedMember ? `自动按轨 (${selectedMember.recommendedAgent})` : '自动按轨',
    },
    ...buildAgentOptions(cat, read(dispatchAgentOverride)),
  ]
  const dispatchModelOptions = buildModelOptions(cat, effectiveDispatchAgent, read(dispatchModelOverride))
  const dispatchEffortOptions = buildEffortOptions(cat, effectiveDispatchAgent, read(dispatchModelOverride), read(dispatchEffortOverride))

  const worktreeModeOptions = [
    { value: 'current', label: '当前工作区 (current)' },
    { value: 'new-child', label: '隔离 Worktree (new-child)' },
  ]

  const memberOverrides = Object.entries(cfg?.routing?.agents || {})
  const effectiveOvAgent = read(overrideAgent) === 'keep' ? read(draftBalancedAgent) : read(overrideAgent)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Team Agent Router</Heading>
          <Badge tone={modeEnabled ? 'success' : 'neutral'}>
            {modeEnabled ? 'ON' : 'OFF'}
          </Badge>
          {regressions.length > 0 && (
            <Badge tone="danger">回归 {regressions.length}</Badge>
          )}
        </Row>
        <IconButton
          icon="refresh"
          label="刷新状态与名录"
          variant="ghost"
          size="sm"
          disabled={isBusy}
          onPress={() => void refreshAll(true, true)}
        />
      </Row>

      {regressions.length > 0 && (
        <Callout tone="danger" icon="warning" title={`检测到 ${regressions.length} 项 SkillOpt 采纳后回归`}>
          <Row gap="xs" align="center">
            <Text size="xs">请停止继续改写，前往 SkillOpt 审批页执行一键无损回滚。</Text>
            <Button size="xs" tone="danger" onPress={() => set(activeTab, 'skillopt')}>
              去回滚
            </Button>
          </Row>
        </Callout>
      )}

      <Card
        title={wsName}
        description={snap?.focusedWorkspace?.branch ? `分支: ${snap.focusedWorkspace.branch}` : '团队模式开启后，Orca 触发或派发的 prompt 可用 @namespace/slug 单轮点名'}
      >
        <Stack gap="sm">
          <Switch
            label={wsHasPath ? '本仓库常开团队模式' : '全局开启团队模式'}
            checked={modeEnabled}
            disabled={isBusy}
            onChange={(checked) => void toggleTeamMode(wsHasPath ? 'workspace' : 'global', checked)}
          />
          {wsHasPath && (
            <Switch
              label="全局默认开启"
              checked={Boolean(snap?.globalDefaultEnabled)}
              disabled={isBusy}
              onChange={(checked) => void toggleTeamMode('global', checked)}
            />
          )}
        </Stack>
        <Text size="xs" muted>
          团队模式门控作用于 Orca 触发或提交的 prompt（如工作区启动与路由派发），不拦截人工在终端内直接键入的 prompt。
        </Text>
      </Card>

      {banner && <Callout tone={banner.tone} title={banner.text} />}

      <Tabs
        label="Team Agent Router Tabs"
        value={read(activeTab)}
        onChange={(v) => set(activeTab, v)}
      >
        <Tab value="members" label="成员与派发" icon="bot">
          <Stack gap="md">
            <Row gap="xs" align="center">
              <Box grow>
                <Input
                  label="检索成员"
                  labelHidden
                  type="search"
                  placeholder="搜索角色（中/英文）…"
                  value={read(searchQuery)}
                  onChange={(val) => {
                    set(searchQuery, val)
                    void runSearch(val, read(selectedDivision))
                  }}
                />
              </Box>
              <Select
                label="部门筛选"
                labelHidden
                value={read(selectedDivision)}
                options={divisionOptions}
                onChange={(val) => {
                  set(selectedDivision, val)
                  void runSearch(read(searchQuery), val)
                }}
              />
            </Row>

            {memberList.length === 0 ? (
              <EmptyState
                title="未找到匹配角色"
                description="尝试清空搜索词，或在下方导入你的自定义提示词包。"
                icon="search"
              />
            ) : (
              <List label="成员名录">
                {memberList.map((m) => (
                  <ListItem
                    key={m.key}
                    title={`${m.name} (@${m.key})`}
                    description={`${m.recommendedTrack} → ${formatRouteCompact(m.recommendedAgent, m.recommendedModel, m.recommendedEffort)} · ${m.description}`}
                    icon={m.writeTools ? 'code' : 'book'}
                    current={m.key === activeKey}
                    onPress={() => void handleSelectMember(m.key)}
                  />
                ))}
              </List>
            )}

            {selectedMember && (
              <Card
                title={`派发：${selectedMember.name}`}
                description={`@${selectedMember.key} · ${selectedMember.writeTools ? '读写成员' : '只读成员 (自动注入 File Manifest)'}`}
              >
                <Stack gap="sm">
                  <Row gap="xs" wrap>
                    <Badge tone={trackTone(selectedMember.recommendedTrack)}>
                      {selectedMember.recommendedTrack}
                    </Badge>
                    <Badge tone="neutral">{selectedMember.recommendedAgent}</Badge>
                    {selectedMember.recommendedModel !== 'auto' && (
                      <Badge tone="neutral">{selectedMember.recommendedModel}</Badge>
                    )}
                    {selectedMember.recommendedEffort !== 'auto' && (
                      <Badge tone="neutral">effort: {selectedMember.recommendedEffort}</Badge>
                    )}
                  </Row>

                  {selectedMember.availabilityWarning && (
                    <Callout tone="warning" icon="warning" title={selectedMember.availabilityWarning} />
                  )}

                  <Textarea
                    label="子任务描述"
                    placeholder="描述需要该角色完成的具体目标、涉及文件或验收标准…"
                    rows={3}
                    value={read(taskDescription)}
                    onChange={(v) => set(taskDescription, v)}
                    onSubmit={() => void handleDispatch()}
                  />

                  <Row gap="xs">
                    <Select
                      label="执行 Agent"
                      value={read(dispatchAgentOverride)}
                      options={dispatchAgentOptions}
                      onChange={(v) => {
                        set(dispatchAgentOverride, v)
                        set(dispatchModelOverride, 'auto')
                        set(dispatchEffortOverride, 'auto')
                      }}
                    />
                    <Select
                      label="工作区"
                      value={read(dispatchWorktreeMode)}
                      options={worktreeModeOptions}
                      onChange={(v) => set(dispatchWorktreeMode, v as WorktreeMode)}
                    />
                  </Row>

                  <Row gap="xs">
                    <Select
                      label="Model 覆写"
                      value={read(dispatchModelOverride)}
                      options={dispatchModelOptions}
                      onChange={(v) => {
                        set(dispatchModelOverride, v)
                        set(dispatchEffortOverride, 'auto')
                      }}
                    />
                    <Select
                      label="Effort 推理深度"
                      value={read(dispatchEffortOverride)}
                      options={dispatchEffortOptions}
                      onChange={(v) => set(dispatchEffortOverride, v)}
                    />
                  </Row>

                  <Row gap="xs">
                    <Button
                      icon="rocket"
                      tone="accent"
                      disabled={isBusy}
                      onPress={() => void handleDispatch()}
                    >
                      立即派发
                    </Button>
                    <Button
                      variant="outline"
                      icon="file-text"
                      disabled={isBusy}
                      onPress={() => void handleTogglePersona()}
                    >
                      {persona !== null ? '收起人设' : '预览人设'}
                    </Button>
                  </Row>

                  {persona !== null && (
                    <Stack gap="xs">
                      <Separator />
                      <Markdown content={persona} />
                    </Stack>
                  )}

                  {lastDispatchRecord && (
                    lastDispatchRecord.uncertain
                    || lastDispatchRecord.promptWarning
                    || lastDispatchRecord.readOnlyEnforced === false
                    || lastDispatchRecord.dispatchId
                    || lastDispatchRecord.surfaceKind
                  ) && (
                    <Stack gap="xs">
                      <Separator />
                      <Text weight="semibold" size="sm">最近一次派发结果</Text>
                      {lastDispatchRecord.uncertain && (
                        <Callout tone="danger" icon="warning" title="派发结果不确定，请先核对状态，勿盲目重复派发" />
                      )}
                      {lastDispatchRecord.promptWarning && (
                        <Callout tone="warning" icon="warning" title="Prompt 提示词警告">
                          <Text size="xs">{lastDispatchRecord.promptWarning}</Text>
                        </Callout>
                      )}
                      {lastDispatchRecord.readOnlyEnforced === false && (
                        <Text size="xs" tone="warning">只读为提示词护栏（非宿主强制禁写）</Text>
                      )}
                      {lastDispatchFacts.length > 0 && <KeyValue items={lastDispatchFacts} />}
                    </Stack>
                  )}
                </Stack>
              </Card>
            )}

            <Collapsible title="自定义提示词源管理" description={`已接入 ${cfg?.prompts.sources.length ?? 0} 个外部源`}>
              <Stack gap="sm">
                <Field label="本地路径" description="支持目录、单 .md 文件、.tar-pack.json 或 .zip">
                  <Input
                    label="提示词路径"
                    labelHidden
                    placeholder="/path/to/prompts 或 pack.zip"
                    value={read(importPath)}
                    onChange={(v) => set(importPath, v)}
                  />
                </Field>
                <Row gap="xs">
                  <Box grow>
                    <Input
                      label="命名空间 (可选)"
                      placeholder="如 team / custom"
                      value={read(importNamespace)}
                      onChange={(v) => set(importNamespace, v)}
                    />
                  </Box>
                  <Select
                    label="接入方式"
                    value={read(importMode)}
                    options={[
                      { value: 'link', label: '本地链接 (link)' },
                      { value: 'snapshot', label: '快照复制 (snapshot)' },
                    ]}
                    onChange={(v) => set(importMode, v as 'link' | 'snapshot')}
                  />
                </Row>
                <Button
                  icon="upload"
                  variant="outline"
                  disabled={isBusy}
                  onPress={() => void handleImportSource()}
                >
                  导入提示词源
                </Button>

                {cfg && cfg.prompts.sources.length > 0 && (
                  <Stack gap="xs">
                    <Separator />
                    {cfg.prompts.sources.map((src) => (
                      <Row key={src.id} justify="between" align="center">
                        <Text size="xs" truncate>
                          {src.label || src.namespace || src.id} ({src.mode})
                        </Text>
                        <Row gap="xs">
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={isBusy}
                            onPress={() => void handleToggleSource(src.id, !src.enabled)}
                          >
                            {src.enabled ? '停用' : '启用'}
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            tone="danger"
                            disabled={isBusy}
                            onPress={() => void handleRemoveSource(src.id)}
                          >
                            移除
                          </Button>
                        </Row>
                      </Row>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Collapsible>
          </Stack>
        </Tab>

        <Tab value="routing" label="三轨路由" icon="layers">
          <Stack gap="md">
            <Card
              title="本机 Orca 模型目录探针"
              description={`已探测 ${totalAgentCount} 个 Agent（${readyAgentCount} 个就绪）· 来源: ${cat.source}`}
            >
              <Row gap="xs" wrap>
                <Button
                  size="sm"
                  variant="outline"
                  icon="refresh"
                  disabled={isBusy}
                  onPress={() => void refreshAll(false, true)}
                >
                  刷新本机模型目录
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon="zap"
                  disabled={isBusy}
                  onPress={() => void handleAutoRecommendRouting()}
                >
                  按本机模型自动推荐
                </Button>
              </Row>
            </Card>

            <Card title="深度推理轨 (deep)" description="架构设计、大型重构、深层排障、安全审计">
              <Stack gap="sm">
                <Row gap="xs">
                  <Select
                    label="Agent"
                    value={read(draftDeepAgent)}
                    options={buildAgentOptions(cat, read(draftDeepAgent))}
                    onChange={(v) => {
                      set(draftDeepAgent, v)
                      set(draftDeepModel, 'auto')
                      set(draftDeepEffort, 'auto')
                    }}
                  />
                  <Select
                    label="工作区策略"
                    value={read(draftDeepWt)}
                    options={worktreeModeOptions}
                    onChange={(v) => set(draftDeepWt, v as WorktreeMode)}
                  />
                </Row>
                <Row gap="xs">
                  <Select
                    label="Model"
                    value={read(draftDeepModel)}
                    options={buildModelOptions(cat, read(draftDeepAgent), read(draftDeepModel))}
                    onChange={(v) => {
                      set(draftDeepModel, v)
                      set(draftDeepEffort, 'auto')
                    }}
                  />
                  <Select
                    label="Effort"
                    value={read(draftDeepEffort)}
                    options={buildEffortOptions(cat, read(draftDeepAgent), read(draftDeepModel), read(draftDeepEffort))}
                    onChange={(v) => set(draftDeepEffort, v)}
                  />
                </Row>
              </Stack>
            </Card>

            <Card title="平衡主力轨 (balanced)" description="代码评审、方案规划、调研取证与数据分析">
              <Stack gap="sm">
                <Row gap="xs">
                  <Select
                    label="Agent"
                    value={read(draftBalancedAgent)}
                    options={buildAgentOptions(cat, read(draftBalancedAgent))}
                    onChange={(v) => {
                      set(draftBalancedAgent, v)
                      set(draftBalancedModel, 'auto')
                      set(draftBalancedEffort, 'auto')
                    }}
                  />
                  <Select
                    label="工作区策略"
                    value={read(draftBalancedWt)}
                    options={worktreeModeOptions}
                    onChange={(v) => set(draftBalancedWt, v as WorktreeMode)}
                  />
                </Row>
                <Row gap="xs">
                  <Select
                    label="Model"
                    value={read(draftBalancedModel)}
                    options={buildModelOptions(cat, read(draftBalancedAgent), read(draftBalancedModel))}
                    onChange={(v) => {
                      set(draftBalancedModel, v)
                      set(draftBalancedEffort, 'auto')
                    }}
                  />
                  <Select
                    label="Effort"
                    value={read(draftBalancedEffort)}
                    options={buildEffortOptions(cat, read(draftBalancedAgent), read(draftBalancedModel), read(draftBalancedEffort))}
                    onChange={(v) => set(draftBalancedEffort, v)}
                  />
                </Row>
              </Stack>
            </Card>

            <Card title="高速执行轨 (execution)" description="功能实现、单测补齐、文档撰写与并发子任务">
              <Stack gap="sm">
                <Row gap="xs">
                  <Select
                    label="Agent"
                    value={read(draftExecAgent)}
                    options={buildAgentOptions(cat, read(draftExecAgent))}
                    onChange={(v) => {
                      set(draftExecAgent, v)
                      set(draftExecModel, 'auto')
                      set(draftExecEffort, 'auto')
                    }}
                  />
                  <Select
                    label="工作区策略"
                    value={read(draftExecWt)}
                    options={worktreeModeOptions}
                    onChange={(v) => set(draftExecWt, v as WorktreeMode)}
                  />
                </Row>
                <Row gap="xs">
                  <Select
                    label="Model"
                    value={read(draftExecModel)}
                    options={buildModelOptions(cat, read(draftExecAgent), read(draftExecModel))}
                    onChange={(v) => {
                      set(draftExecModel, v)
                      set(draftExecEffort, 'auto')
                    }}
                  />
                  <Select
                    label="Effort"
                    value={read(draftExecEffort)}
                    options={buildEffortOptions(cat, read(draftExecAgent), read(draftExecModel), read(draftExecEffort))}
                    onChange={(v) => set(draftExecEffort, v)}
                  />
                </Row>
              </Stack>
            </Card>

            <Button tone="accent" icon="check" disabled={isBusy} onPress={() => void handleSaveRouting()}>
              保存三轨路由配置
            </Button>

            <Card title="成员级独立覆写" description="为特定成员固定轨道 / Agent / Model / Effort（优先级高于默认轨道）">
              <Stack gap="sm">
                {read(prefillNotice) && (
                  <Callout tone="warning" icon="lightbulb" title={read(prefillNotice) || ''} />
                )}
                <Input
                  label="成员键"
                  placeholder="如 builtin/implementer"
                  value={read(overrideTargetKey)}
                  onChange={(v) => set(overrideTargetKey, v)}
                />
                <Row gap="xs">
                  <Select
                    label="轨道覆写"
                    value={read(overrideTrack)}
                    options={[
                      { value: 'keep', label: '保持默认' },
                      { value: 'deep', label: 'deep (深度)' },
                      { value: 'balanced', label: 'balanced (平衡)' },
                      { value: 'execution', label: 'execution (执行)' },
                    ]}
                    onChange={(v) => set(overrideTrack, v as 'keep' | TrackKey)}
                  />
                  <Select
                    label="Agent 覆写"
                    value={read(overrideAgent)}
                    options={[{ value: 'keep', label: '跟随轨道' }, ...buildAgentOptions(cat, read(overrideAgent))]}
                    onChange={(v) => {
                      set(overrideAgent, v)
                      set(overrideModel, 'auto')
                      set(overrideEffort, 'auto')
                    }}
                  />
                </Row>
                <Row gap="xs">
                  <Select
                    label="Model 覆写"
                    value={read(overrideModel)}
                    options={buildModelOptions(cat, effectiveOvAgent, read(overrideModel))}
                    onChange={(v) => set(overrideModel, v)}
                  />
                  <Select
                    label="Effort 覆写"
                    value={read(overrideEffort)}
                    options={buildEffortOptions(cat, effectiveOvAgent, read(overrideModel), read(overrideEffort))}
                    onChange={(v) => set(overrideEffort, v)}
                  />
                </Row>
                <Button variant="outline" icon="add" disabled={isBusy} onPress={() => void handleSaveMemberOverride()}>
                  保存成员覆写
                </Button>

                {memberOverrides.length > 0 && (
                  <Stack gap="xs">
                    <Separator />
                    {memberOverrides.map(([key, ov]) => (
                      <Row key={key} justify="between" align="center">
                        <Text size="xs">
                          @{key} → {ov.track ? `[${ov.track}] ` : ''}{formatRouteCompact(ov.agent || 'track', ov.model, ov.effort)}
                        </Text>
                        <Button
                          size="xs"
                          variant="ghost"
                          tone="danger"
                          disabled={isBusy}
                          onPress={() => void handleDeleteMemberOverride(key)}
                        >
                          清除
                        </Button>
                      </Row>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Card>
          </Stack>
        </Tab>

        <Tab value="skillopt" label="SkillOpt 审批" icon="gauge">
          <Stack gap="md">
            {pendingForce && (
              <Callout tone="warning" icon="warning" title={`提案 ${pendingForce.proposalId}：目标文件在采纳后已被手工修改，未覆盖`}>
                <Stack gap="xs">
                  <Text size="xs">
                    强制回滚会用采纳前的内容覆盖这些手工修改，且无法撤销。
                  </Text>
                  <Row gap="xs">
                    <Button
                      size="sm"
                      tone="danger"
                      icon="refresh"
                      disabled={isBusy}
                      onPress={() => void handleRollbackProposal(pendingForce.proposalId, pendingForce.runId, true)}
                    >
                      强制回滚（覆盖手工修改）
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onPress={() => set(pendingForceRollback, null)}
                    >
                      取消
                    </Button>
                  </Row>
                </Stack>
              </Callout>
            )}

            <Card
              title="SkillLens $0 前置诊断与四路分流"
              description={snap?.skilloptSummary?.lastHarvestAt ? `上次采集: ${snap.skilloptSummary.lastHarvestAt}` : '仅扫描 Orca 观测事件与会话摘要，消耗 0 Token'}
            >
              <Stack gap="sm">
                <Row gap="xs" wrap>
                  <Badge tone="accent">待审提案 {snap?.skilloptSummary?.stagedCount ?? 0}</Badge>
                  <Badge tone="success">已采纳 {snap?.skilloptSummary?.adoptedCount ?? 0}</Badge>
                  <Badge tone={regressions.length > 0 ? 'danger' : 'neutral'}>P1 回归 {regressions.length}</Badge>
                  <Badge tone={mismatches.length > 0 ? 'warning' : 'neutral'}>P2 错配 {mismatches.length}</Badge>
                </Row>
                <Button
                  icon="zap"
                  tone="accent"
                  disabled={isBusy}
                  onPress={() => void handleRunHarvest()}
                >
                  运行 $0 SkillLens 增量诊断
                </Button>
              </Stack>
            </Card>

            {regressions.map((alert, idx) => (
              <Card key={`reg-${idx}`} title={`P1 采纳后回归：${alert.targetKey}`} description={alert.recommendation}>
                <Stack gap="sm">
                  <KeyValue
                    items={[
                      { label: '基线健康度', value: String(alert.baselineHealth) },
                      { label: '当前健康度', value: String(alert.currentHealth), tone: 'danger' },
                      { label: '提案 ID', value: alert.proposalId || '-', code: true },
                    ]}
                  />
                  {alert.proposalId && (
                    <Button
                      tone="danger"
                      icon="refresh"
                      disabled={isBusy}
                      onPress={() => void handleRollbackProposal(alert.proposalId || '', alert.runId || undefined)}
                    >
                      一键逐字节无损回滚
                    </Button>
                  )}
                </Stack>
              </Card>
            ))}

            {mismatches.map((sug, idx) => (
              <Card key={`mis-${idx}`} title={`P2 模型错配建议：${sug.targetKey}`} description={sug.recommendation}>
                <Stack gap="sm">
                  <Text size="xs" muted>
                    推荐升轨至 {sug.recommendedTrack} → {sug.recommendedAgent}（不改写提示词正文）
                  </Text>
                  <Button
                    variant="outline"
                    icon="layers"
                    disabled={isBusy}
                    onPress={() => handlePrefillUpgrade(sug)}
                  >
                    去路由页预填升轨
                  </Button>
                </Stack>
              </Card>
            ))}

            <Card title={`提案审批队列 (${proposalItems.length})`} description="所有落盘与回滚仅限人工点击触发，严禁自动化代写">
              <Stack gap="sm">
                {proposalItems.length === 0 ? (
                  <EmptyState
                    title="暂无 SkillOpt 提案"
                    description="运行诊断，或由已安装的 skillopt-review 技能暂存通过三维双盲 Gate 3 的候选提案后，会在此展示；请在当前 SkillOpt 面板查看并人工审批或回滚提案。"
                    icon="file-text"
                  />
                ) : (
                  <List label="SkillOpt 提案列表">
                    {proposalItems.map((p) => (
                      <ListItem
                        key={p.proposalId}
                        title={`${p.memberKey || p.targetName || p.proposalId}`}
                        description={`${p.status} · ${p.proposalKind || 'refinement'} · ${p.runId}`}
                        icon="file-text"
                        current={p.proposalId === read(selectedProposalId)}
                        onPress={() => void handleSelectProposal(p)}
                      />
                    ))}
                  </List>
                )}

                {activeProposal && (
                  <Stack gap="sm">
                    <Separator />
                    <Row justify="between" align="center">
                      <Text weight="semibold">
                        {activeProposal.memberKey || activeProposal.targetName || activeProposal.proposalId}
                      </Text>
                      <Badge tone={proposalStatusTone(activeProposal.status)}>
                        {activeProposal.status}
                      </Badge>
                    </Row>

                    {activeProposal.evalJudge && (
                      <KeyValue
                        label="三维双盲 Gate 3 评审"
                        items={[
                          { label: '评分规范', value: activeProposal.evalJudge.rubricVersion || 'skilllens-3dim-v1', code: true },
                          { label: 'AB 盲测', value: activeProposal.evalJudge.abOrderWinner || '-' },
                          { label: 'BA 盲测', value: activeProposal.evalJudge.baOrderWinner || '-' },
                          {
                            label: '失败机制编码',
                            value: `${activeProposal.evalJudge.baselineScores?.failureMechanismEncoding ?? '-'} → ${activeProposal.evalJudge.candidateScores?.failureMechanismEncoding ?? '-'}`,
                          },
                          {
                            label: '可执行具体性',
                            value: `${activeProposal.evalJudge.baselineScores?.actionableSpecificity ?? '-'} → ${activeProposal.evalJudge.candidateScores?.actionableSpecificity ?? '-'}`,
                          },
                          {
                            label: '高危黑名单',
                            value: `${activeProposal.evalJudge.baselineScores?.highRiskBlacklist ?? '-'} → ${activeProposal.evalJudge.candidateScores?.highRiskBlacklist ?? '-'}`,
                          },
                        ]}
                      />
                    )}

                    {activeProposal.diff && (
                      <CodeView
                        label="Unified Diff"
                        language="diff"
                        code={activeProposal.diff}
                        maxHeight="sm"
                      />
                    )}

                    <Row gap="xs" wrap>
                      {activeProposal.status === 'staged' && (
                        <>
                          <Button
                            tone="success"
                            icon="check"
                            disabled={isBusy}
                            onPress={() => void handleAdoptProposal(activeProposal.proposalId, activeProposal.runId)}
                          >
                            采纳落盘 (Adopt)
                          </Button>
                          <Button
                            variant="outline"
                            tone="danger"
                            icon="close"
                            disabled={isBusy}
                            onPress={() => void handleRejectProposal(activeProposal.proposalId, activeProposal.runId)}
                          >
                            拒绝
                          </Button>
                        </>
                      )}
                      {activeProposal.status === 'adopted' && (
                        <Button
                          tone="warning"
                          icon="refresh"
                          disabled={isBusy}
                          onPress={() => void handleRollbackProposal(activeProposal.proposalId, activeProposal.runId)}
                        >
                          无损回滚 (Rollback)
                        </Button>
                      )}
                    </Row>
                  </Stack>
                )}
              </Stack>
            </Card>

            <Collapsible title="每周定时体检模板（Orca Automation）" description="默认停用态创建，人工审核后手动开启">
              <Stack gap="sm">
                <Row gap="xs">
                  <Box grow>
                    <Input
                      label="Cron 表达式"
                      value={read(weeklyCron)}
                      onChange={(v) => set(weeklyCron, v)}
                    />
                  </Box>
                  <Select
                    label="执行 Agent"
                    value={read(weeklyAgent)}
                    options={buildAgentOptions(cat, read(weeklyAgent))}
                    onChange={(v) => set(weeklyAgent, v)}
                  />
                </Row>
                <Button
                  variant="outline"
                  icon="calendar"
                  disabled={isBusy}
                  onPress={() => void handleCreateWeeklyAutomation()}
                >
                  创建停用态每周体检任务
                </Button>
              </Stack>
            </Collapsible>
          </Stack>
        </Tab>

        <Tab value="observe" label="状态与观测" icon="activity">
          <Stack gap="md">
            <Card title="Worker 与 9 工具 MCP 运行态">
              <KeyValue
                items={[
                  { label: '插件版本', value: snap?.pluginVersion || '0.3.0' },
                  { label: '团队模式', value: modeEnabled ? '已开启' : '未开启', tone: modeEnabled ? 'success' : 'neutral' },
                  { label: '活跃角色数', value: snap?.catalogSummary?.totalMembers ?? 0 },
                  { label: '就绪 Agent', value: `${readyAgentCount} / ${totalAgentCount}` },
                  { label: 'Loopback IPC', value: snap?.ipcPort ? `127.0.0.1:${snap.ipcPort}` : '未启动', code: true },
                  { label: 'Manifest 缓存', value: snap?.manifestCacheSize ?? 0 },
                  { label: '待审提案', value: snap?.skilloptSummary?.stagedCount ?? 0 },
                  { label: '数据目录', value: snap?.dataDir || '-', code: true },
                ]}
              />
            </Card>

            <Card title={`当前工作区活跃 Agent (${snap?.liveAgents?.length ?? 0})`}>
              <Table
                label="当前工作区 Agent"
                emptyText="当前工作区暂无运行中的 Agent"
                maxHeight="sm"
                columns={[
                  { key: 'agent', label: 'Agent', width: 'sm' },
                  { key: 'state', label: '状态', width: 'xs' },
                  { key: 'title', label: '终端标题', width: 'auto' },
                  { key: 'since', label: '开始', width: 'xs' },
                ]}
                rows={(snap?.liveAgents || []).map((a, idx) => ({
                  key: a.terminalId || `agent-${idx}`,
                  cells: {
                    agent: a.agent || '-',
                    state: a.state,
                    title: a.title || a.task?.title || '-',
                    since: { type: 'relative', at: a.stateStartedAt, format: 'short' },
                  },
                }))}
              />
            </Card>

            <Card title={`已派发任务 (${snap?.dispatches?.length ?? 0})`}>
              <Table
                label="已派发任务记录"
                emptyText="尚未通过路由器派发任务"
                maxHeight="sm"
                columns={[
                  { key: 'member', label: '成员', width: 'sm' },
                  { key: 'route', label: 'Agent / Model', width: 'sm' },
                  { key: 'mode', label: '模式', width: 'xs' },
                  { key: 'state', label: '状态', width: 'xs' },
                  { key: 'task', label: '任务摘要', width: 'auto' },
                ]}
                rows={(snap?.dispatches || []).map((d) => ({
                  key: d.id,
                  cells: {
                    member: d.memberName,
                    route: formatRouteCompact(d.agent, d.model, d.effort),
                    mode: d.mode,
                    state: d.liveState || d.status,
                    task: d.taskSummary || '-',
                  },
                }))}
              />
              {flaggedDispatches.map((d) => (
                <Callout
                  key={d.id}
                  tone={d.uncertain ? 'danger' : 'warning'}
                  icon="warning"
                  title={d.uncertain ? `${d.memberName}：派发结果不确定，请先核对状态，勿盲目重复派发` : `${d.memberName}：Prompt 提示词警告`}
                >
                  <Text size="xs">{d.promptWarning || d.taskSummary || '-'}</Text>
                </Callout>
              ))}
            </Card>
          </Stack>
        </Tab>
      </Tabs>
    </Stack>
  )
}
